// Drydock 桌面端命令：与 scripts/dev-server.mjs 的 /api 一一对应。
// 所有 path 参数都是 vault 内相对路径（正斜杠），写入前统一做越界检查。
use base64::Engine;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

struct AppState {
    vault: Mutex<Option<PathBuf>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
}

// ---------- 仓库注册表（应用级配置，独立于任何 vault） ----------

/// vaults.json 里的一条仓库记录（serde camelCase 与前端 VaultInfo 对齐）
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultEntry {
    id: String,
    name: String,
    path: String,
    last_opened_at: u64,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct VaultRegistryFile {
    version: u8,
    vaults: Vec<VaultEntry>,
}

/// 返回给前端的仓库信息（多一个 exists，缺失的目录在 UI 上标灰）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultInfo {
    id: String,
    name: String,
    path: String,
    last_opened_at: u64,
    exists: bool,
}

impl From<&VaultEntry> for VaultInfo {
    fn from(e: &VaultEntry) -> Self {
        VaultInfo {
            id: e.id.clone(),
            name: e.name.clone(),
            path: e.path.clone(),
            last_opened_at: e.last_opened_at,
            exists: Path::new(&e.path).is_dir(),
        }
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 生成仓库稳定 id：时间戳 + 路径的 FNV 哈希（无 uuid 依赖，碰撞概率可忽略）
fn gen_vault_id(path: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in format!("{}{}", nanos, path).as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("v{:016x}", h)
}

/// 路径等价比较：统一分隔符、去尾斜杠、Windows 下不区分大小写
fn same_path(a: &str, b: &str) -> bool {
    #[cfg(windows)]
    let norm = |s: &str| s.replace('\\', "/").trim_end_matches('/').to_lowercase();
    #[cfg(not(windows))]
    let norm = |s: &str| s.replace('\\', "/").trim_end_matches('/').to_string();
    norm(a) == norm(b)
}

fn read_registry(app: &AppHandle) -> VaultRegistryFile {
    let Ok(cfg) = app.path().app_config_dir() else {
        return Default::default();
    };
    match fs::read_to_string(cfg.join("vaults.json")) {
        Ok(txt) => serde_json::from_str(&txt).unwrap_or_default(),
        Err(_) => Default::default(),
    }
}

fn write_registry(app: &AppHandle, reg: &VaultRegistryFile) -> Result<(), String> {
    let cfg = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&cfg).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec_pretty(reg).map_err(|e| e.to_string())?;
    fs::write(cfg.join("vaults.json"), bytes).map_err(|e| e.to_string())
}

/// vault 内清单 .drydock/vault.json：身份（id/name）随文件夹走，
/// 同一文件夹在另一台机器打开仍解析到同一 id（为将来同步认亲预留）。
fn read_manifest(vault: &Path) -> Option<Value> {
    let txt = fs::read_to_string(vault.join(".drydock").join("vault.json")).ok()?;
    serde_json::from_str(&txt).ok()
}

fn write_manifest(vault: &Path, id: &str, name: &str) {
    // 只读文件系统等失败静默忽略：清单缺失时退化用注册表里的身份
    let _ = fs::create_dir_all(vault.join(".drydock"));
    if let Ok(bytes) = serde_json::to_vec(&json!({"id": id, "name": name})) {
        let _ = fs::write(vault.join(".drydock").join("vault.json"), bytes);
    }
}

/// 注册（或刷新）一条仓库并激活：身份优先取 vault 清单，其次注册表旧值，最后新建
fn upsert_and_activate(
    app: &AppHandle,
    state: &State<AppState>,
    path: &str,
    fallback_name: Option<String>,
) -> Result<VaultInfo, String> {
    let p = PathBuf::from(path);
    if !p.is_dir() {
        return Err("文件夹不存在".into());
    }
    let manifest = read_manifest(&p);
    let mut reg = read_registry(app);
    let old = reg.vaults.iter().find(|v| same_path(&v.path, path)).cloned();

    let id = manifest
        .as_ref()
        .and_then(|m| m["id"].as_str().map(String::from))
        .or_else(|| old.as_ref().map(|e| e.id.clone()))
        .unwrap_or_else(|| gen_vault_id(path));
    let name = manifest
        .as_ref()
        .and_then(|m| m["name"].as_str().map(String::from))
        .or(fallback_name)
        .or_else(|| old.as_ref().map(|e| e.name.clone()))
        .or_else(|| {
            p.file_name()
                .and_then(|s| s.to_str())
                .map(String::from)
        })
        .unwrap_or_else(|| "笔记库".to_string());

    if manifest.is_none() {
        write_manifest(&p, &id, &name);
    }

    let now = unix_now();
    let entry = VaultEntry {
        id,
        name,
        path: path.to_string(),
        last_opened_at: now,
    };
    match reg.vaults.iter_mut().find(|v| same_path(&v.path, path)) {
        Some(e) => *e = entry.clone(),
        None => reg.vaults.push(entry.clone()),
    }
    write_registry(app, &reg)?;
    let vault_path = p.clone();
    *state.vault.lock().unwrap() = Some(p);
    restart_watcher(app, state, &vault_path);
    Ok(VaultInfo {
        exists: true,
        ..VaultInfo::from(&entry)
    })
}

/// 监听 vault 目录的外部变化（资源管理器增删/重命名），结构变化时通知前端刷新。
/// 事件驱动（无轮询）：只关心 Create/Remove/重命名（Modify(Name)），忽略内容写入
/// （Modify(Data)），避免应用自身保存时也触发整树重载；前端收到后防抖合并。
fn restart_watcher(app: &AppHandle, state: &State<AppState>, vault: &Path) {
    let app_handle = app.clone();
    let mut watcher = match notify::recommended_watcher(
        move |res: notify::Result<notify::Event>| {
            if let Ok(event) = res {
                let structural = match event.kind {
                    notify::EventKind::Create(_) | notify::EventKind::Remove(_) => true,
                    notify::EventKind::Modify(kind) => {
                        matches!(kind, notify::event::ModifyKind::Name(_))
                    }
                    _ => false,
                };
                if structural {
                    let _ = app_handle.emit("vault-changed", ());
                }
            }
        },
    ) {
        Ok(w) => w,
        Err(_) => return, // 平台不支持/资源受限：放弃监听，前端仍有窗口聚焦兑底
    };
    if watcher.watch(vault, RecursiveMode::Recursive).is_ok() {
        *state.watcher.lock().unwrap() = Some(watcher);
    }
}

/// 启动路由到热更资源只做一次（setup 直接导航 / on_page_load 兜底，二者互斥）
static HOTRES_NAVIGATED: AtomicBool = AtomicBool::new(false);

fn navigate_to_hotres(win: &tauri::WebviewWindow) {
    let url = hotres_index_url();
    let ok = tauri::Url::parse(url)
        .map_err(|e| e.to_string())
        .and_then(|u| win.navigate(u).map_err(|e| e.to_string()));
    if ok.is_err() {
        // navigate 不可用时兜底：脚本跳转
        let _ = win.eval(&format!("location.replace('{}')", url));
    }
}

/// WebView2 对没有设置结果的 PermissionRequested 不报错也不返回：请求一直挂着，
/// 页面等读取结果的代码就停在那里了。需要的权限要在这里放行（仅 Windows 桌面端）：
/// - 麦克风：语音块的 getUserMedia
/// - 读剪贴板：编辑器右键菜单的「粘贴」走 navigator.clipboard.read()（Ctrl+V 是按键，不需要权限）。
///   剪贴板里什么都有，只放行应用自己的页面（请求方与顶层页面同源），嵌进来的第三方页面读不到
#[cfg(target_os = "windows")]
fn grant_webview_permissions(app: &tauri::App) {
    for (_, window) in app.webview_windows() {
        let _ = window.with_webview(|webview| unsafe {
            use webview2_com::{
                Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler, take_pwstr,
            };
            let Ok(core) = webview.controller().CoreWebView2() else {
                return;
            };
            let handler = PermissionRequestedEventHandler::create(Box::new(|sender, args| {
                let (Some(core), Some(args)) = (sender, args) else {
                    return Ok(());
                };
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                let allowed = match kind {
                    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => true,
                    COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ => {
                        let (mut uri, mut source) = (Default::default(), Default::default());
                        args.Uri(&mut uri).is_ok()
                            && core.Source(&mut source).is_ok()
                            && same_origin(&take_pwstr(uri), &take_pwstr(source))
                    }
                    _ => false,
                };
                if allowed {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                }
                Ok(())
            }));
            let mut token = Default::default();
            let _ = core.add_PermissionRequested(&handler, &mut token);
        });
    }
}

/// 两个地址是否同源（协议 + 主机 + 端口都相同）；解析不了的地址按不同源处理
#[cfg(any(target_os = "windows", test))]
fn same_origin(a: &str, b: &str) -> bool {
    match (tauri::Url::parse(a), tauri::Url::parse(b)) {
        (Ok(x), Ok(y)) => x.origin() == y.origin(),
        _ => false,
    }
}

// ---------- 热更新（前端资源即时生效，不重装不重启） ----------

/// 热更清单：服务器端 hotupdate.json 与本地 hotupdate/manifest.json 共用
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HotManifest {
    version: String,
    #[serde(default)]
    url: Option<String>,
}

/// 返回给前端的可用热更信息
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HotUpdateInfo {
    version: String,
    url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HotUpdateState {
    installed: Option<String>,
}

/// 热更清单固定指向最新已发布 Release（草稿 Release 不可见 = 天然人工审核门）；
/// 本地联调可用环境变量 DRYDOCK_HOTUPDATE_URL 指向自建服务
fn hotupdate_manifest_url() -> String {
    std::env::var("DRYDOCK_HOTUPDATE_URL").unwrap_or_else(|_| {
        "https://github.com/wyc7758775/drydock/releases/latest/download/hotupdate.json".into()
    })
}

/// 点分数字逐段比较版本（容忍 v 前缀；非数字段按字符串比较兜底）
fn cmp_version(a: &str, b: &str) -> std::cmp::Ordering {
    let seg = |s: &str| -> Vec<String> {
        s.trim_start_matches('v')
            .split('.')
            .map(|p| p.to_string())
            .collect()
    };
    let (pa, pb) = (seg(a), seg(b));
    for i in 0..pa.len().max(pb.len()) {
        let x = pa.get(i).cloned().unwrap_or_else(|| "0".into());
        let y = pb.get(i).cloned().unwrap_or_else(|| "0".into());
        let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(m), Ok(n)) => m.cmp(&n),
            _ => x.cmp(&y),
        };
        if ord != std::cmp::Ordering::Equal {
            return ord;
        }
    }
    std::cmp::Ordering::Equal
}

/// 热更资源目录（app_config_dir/hotupdate）：由 hotres 协议优先返回
fn hotupdate_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|c| c.join("hotupdate"))
}

/// 本地已安装热更的版本（无则 None）
fn installed_hot_version(app: &AppHandle) -> Option<String> {
    let txt = fs::read_to_string(hotupdate_dir(app)?.join("manifest.json")).ok()?;
    serde_json::from_str::<HotManifest>(&txt)
        .ok()
        .map(|m| m.version)
}

/// 热更是否值得启用：已安装且比内置版本新（完整更新装到 ≥ 该版本后自动失效）
fn hotupdate_effective(app: &AppHandle) -> bool {
    let app_ver = app.package_info().version.to_string();
    installed_hot_version(app)
        .map(|v| cmp_version(&v, &app_ver) == std::cmp::Ordering::Greater)
        .unwrap_or(false)
}

fn http_client(timeout_secs: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn check_hot_update(app: AppHandle) -> Result<Option<HotUpdateInfo>, String> {
    let client = http_client(15)?;
    let manifest: HotManifest = client
        .get(hotupdate_manifest_url())
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.json())
        .map_err(|e| format!("获取热更清单失败: {e}"))?;
    let url = manifest.url.clone().ok_or("热更清单缺少 url")?;
    // 不比内置版本新：说明完整更新已覆盖（或清单未升版），无需热更
    if cmp_version(&manifest.version, &app.package_info().version.to_string())
        != std::cmp::Ordering::Greater
    {
        return Ok(None);
    }
    if installed_hot_version(&app).as_deref() == Some(manifest.version.as_str()) {
        return Ok(None); // 已安装同版本
    }
    Ok(Some(HotUpdateInfo {
        version: manifest.version,
        url,
    }))
}

#[tauri::command]
fn apply_hot_update(app: AppHandle, url: String, version: String) -> Result<(), String> {
    // 下载地址白名单：仅允许 https（dev 联调放行 127.0.0.1），防止被诱导覆盖前端资源
    let is_local = url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost");
    if !url.starts_with("https://") && !(cfg!(debug_assertions) && is_local) {
        return Err("非法的热更下载地址".into());
    }
    let client = http_client(120)?;
    let bytes = client
        .get(&url)
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.bytes())
        .map_err(|e| format!("下载热更包失败: {e}"))?
        .to_vec();

    let cfg = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let dir = cfg.join("hotupdate");
    let new_dir = cfg.join("hotupdate-new");
    let old_dir = cfg.join("hotupdate-old");
    let _ = fs::remove_dir_all(&new_dir);
    fs::create_dir_all(&new_dir).map_err(|e| e.to_string())?;
    let extract = (|| -> Result<(), String> {
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(&bytes[..]))
            .map_err(|e| format!("热更包不是有效 zip: {e}"))?;
        // zip 2.x 的 extract 拒绝含 .. 的条目（防 zip slip）
        archive
            .extract(&new_dir)
            .map_err(|e| format!("解压热更包失败: {e}"))?;
        if !new_dir.join("index.html").is_file() {
            return Err("热更包缺少 index.html".into());
        }
        Ok(())
    })();
    if let Err(e) = extract {
        let _ = fs::remove_dir_all(&new_dir);
        return Err(e);
    }
    // 版本标记：manifest.json 是热更目录是否生效的判断依据
    let manifest = HotManifest { version, url: None };
    fs::write(
        new_dir.join("manifest.json"),
        serde_json::to_vec(&manifest).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    // 同卷换名近似原子：旧目录→hotupdate-old、新目录→hotupdate，最后清理
    let _ = fs::remove_dir_all(&old_dir);
    if dir.exists() {
        fs::rename(&dir, &old_dir).map_err(|e| format!("切换热更目录失败: {e}"))?;
    }
    fs::rename(&new_dir, &dir).map_err(|e| format!("启用热更目录失败: {e}"))?;
    let _ = fs::remove_dir_all(&old_dir);
    Ok(())
}

#[tauri::command]
fn clear_hot_update(app: AppHandle) -> Result<(), String> {
    if let Some(dir) = hotupdate_dir(&app) {
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
fn hot_update_state(app: AppHandle) -> HotUpdateState {
    HotUpdateState {
        installed: installed_hot_version(&app),
    }
}

/// 自定义协议 hotres 的静态资源 Content-Type（按扩展名）
fn content_type(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "txt" => "text/plain; charset=utf-8",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// hotres 协议入口 URL：Windows(WebView2) 自定义协议映射为 http://<scheme>.localhost
fn hotres_index_url() -> &'static str {
    if cfg!(windows) {
        "http://hotres.localhost/index.html"
    } else {
        "hotres://localhost/index.html"
    }
}

/// hotres 协议：热更目录优先，未命中回退安装包内置资源（dev 未内嵌时 404，
/// dev 本就不导航到 hotres）
fn serve_hotres(app: &AppHandle, request_path: &str) -> tauri::http::Response<Cow<'static, [u8]>> {
    let not_found = |msg: &str| {
        tauri::http::Response::builder()
            .status(404)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(Cow::Owned(msg.as_bytes().to_vec()))
            .unwrap()
    };
    let rel = request_path.split('?').next().unwrap_or("");
    let rel = rel.trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };
    if rel
        .split('/')
        .any(|seg| seg == ".." || seg.contains('\\') || seg.is_empty())
    {
        return not_found("bad path");
    }
    // 1) 热更目录优先
    if let Some(p) = hotupdate_dir(app).map(|d| d.join(rel)) {
        if p.is_file() {
            if let Ok(bytes) = fs::read(&p) {
                return tauri::http::Response::builder()
                    .header("Content-Type", content_type(rel))
                    .body(Cow::Owned(bytes))
                    .unwrap();
            }
        }
    }
    // 2) 回退内置资源
    match app.asset_resolver().get(rel.to_string()) {
        Some(asset) => {
            let ct = if asset.mime_type.is_empty() {
                content_type(rel).to_string()
            } else {
                asset.mime_type
            };
            tauri::http::Response::builder()
                .header("Content-Type", ct)
                .body(Cow::Owned(asset.bytes))
                .unwrap()
        }
        None => not_found("not found"),
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // 客户端完整更新（安装包级）+ 装完重启
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // 热更新资源协议：hotres://（Windows 为 http://hotres.localhost）
        .register_uri_scheme_protocol("hotres", |ctx, request| {
            serve_hotres(ctx.app_handle(), request.uri().path())
        })
        .manage(AppState {
            vault: Mutex::new(None),
            watcher: Mutex::new(None),
        })
        .setup(|app| {
            // Windows/Linux 去原生标题栏：标签条即顶栏（空白处拖动/双击最大化/窗口
            // 按钮全在前端）。macOS 不走这里：titleBarStyle=overlay 保留系统红绿灯。
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_decorations(false);
            }
            #[cfg(target_os = "windows")]
            grant_webview_permissions(app);
            if let Ok(cfg) = app.path().app_config_dir() {
                let reg_file = cfg.join("vaults.json");
                if !reg_file.exists() {
                    // 旧版单 vault 配置（vault.json 存一个路径）迁移为注册表首条
                    let old = cfg.join("vault.json");
                    if let Ok(txt) = fs::read_to_string(&old) {
                        if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                            if let Some(dir) = v["vault"].as_str() {
                                let p = PathBuf::from(dir);
                                if p.is_dir() {
                                    let mtime = fs::metadata(&old)
                                        .and_then(|m| m.modified())
                                        .ok()
                                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                        .map(|d| d.as_secs())
                                        .unwrap_or(0);
                                    let reg = VaultRegistryFile {
                                        version: 1,
                                        vaults: vec![VaultEntry {
                                            id: gen_vault_id(dir),
                                            name: p
                                                .file_name()
                                                .and_then(|s| s.to_str())
                                                .unwrap_or("笔记库")
                                                .to_string(),
                                            path: dir.to_string(),
                                            last_opened_at: mtime,
                                        }],
                                    };
                                    let _ = fs::create_dir_all(&cfg);
                                    let _ = fs::write(
                                        &reg_file,
                                        serde_json::to_vec_pretty(&reg).unwrap_or_default(),
                                    );
                                }
                            }
                        }
                    }
                }
                // 启动恢复：上次打开（lastOpenedAt 最新）且目录仍存在的仓库
                let reg = read_registry(app.handle());
                if let Some(v) = reg
                    .vaults
                    .iter()
                    .filter(|v| Path::new(&v.path).is_dir())
                    .max_by_key(|v| v.last_opened_at)
                {
                    let st = app.state::<AppState>();
                    let vault_path = PathBuf::from(&v.path);
                    *st.vault.lock().unwrap() = Some(vault_path.clone());
                    restart_watcher(app.handle(), &st, &vault_path);
                }
            }
            // 热更资源有效 → 主窗口改由 hotres 协议加载（仅 release；dev 走 vite devUrl）。
            // 若此时窗口尚未创建，由下方 on_page_load 的首次 Started 事件兜底导航。
            if !cfg!(debug_assertions) && hotupdate_effective(app.handle()) {
                if let Some(win) = app.get_webview_window("main") {
                    HOTRES_NAVIGATED.store(true, Ordering::SeqCst);
                    navigate_to_hotres(&win);
                }
            }
            Ok(())
        })
        // setup 与窗口创建的先后在不同版本有差异：首次页面加载 Started 时
        // 若热更有效且尚未导航，立即切到 hotres（在内置页任何脚本执行前拦截）
        .on_page_load(|webview, payload| {
            if cfg!(debug_assertions)
                || payload.event() != tauri::webview::PageLoadEvent::Started
                || webview.label() != "main"
                || HOTRES_NAVIGATED.swap(true, Ordering::SeqCst)
                || !hotupdate_effective(webview.app_handle())
            {
                return;
            }
            if let Ok(u) = tauri::Url::parse(hotres_index_url()) {
                let _ = webview.navigate(u);
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_vaults, open_vault, create_vault, remove_vault, tree, read_note, write_note,
            create_note, create_folder, rename_path, move_path, delete_path, reveal_path, search,
            frontmatter_index,
            read_scene, save_scene, save_asset, import_file, read_asset, save_text_file,
            save_binary_file, create_canvas, check_hot_update, apply_hot_update, clear_hot_update,
            hot_update_state, fetch_remote_image
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

// ---------- 基础工具 ----------

fn to_posix(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn sanitize_name(name: &str, keep_ext: bool) -> String {
    let mut n: String = name
        .chars()
        .filter(|c| !r#"\/:*?"<>|#^[]"#.contains(*c))
        .collect();
    n = n.trim().to_string();
    if !keep_ext {
        if let Some(stripped) = n.strip_suffix(".md") {
            n = stripped.to_string();
        }
    }
    n
}

fn vault_of(state: &State<AppState>) -> Result<PathBuf, String> {
    state
        .vault
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "尚未选择笔记库文件夹".to_string())
}

/// 把 vault 相对路径解析为绝对路径，拒绝越界（.. 等）
fn resolve_inside(vault: &Path, rel: &str) -> Result<PathBuf, String> {
    if rel.split(['/', '\\']).any(|seg| seg == "..") {
        return Err("非法路径".into());
    }
    let abs = vault.join(rel.trim_start_matches("./"));
    if abs == *vault || abs.starts_with(vault) {
        Ok(abs)
    } else {
        Err("非法路径".into())
    }
}

fn unique_abs(abs: &Path) -> PathBuf {
    if !abs.exists() {
        return abs.to_path_buf();
    }
    let ext = abs.extension().and_then(|e| e.to_str()).unwrap_or("");
    let stem = abs.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let dir = abs.parent().unwrap_or(Path::new("."));
    for i in 2..1000 {
        let name = if ext.is_empty() {
            format!("{stem}-{i}")
        } else {
            format!("{stem}-{i}.{ext}")
        };
        let cand = dir.join(name);
        if !cand.exists() {
            return cand;
        }
    }
    abs.with_extension("overflow")
}

fn kind_of(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if lower.ends_with(".md") {
        "note"
    } else if matches!(
        lower.rsplit('.').next(),
        Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "excalidraw" | "canvas" | "mp4" | "webm" | "pdf")
    ) {
        "asset"
    } else {
        "other"
    }
}

// ---------- 笔记属性（frontmatter）：读文件头，不解析整篇 YAML ----------

/// 笔记文件头的摘要：列 0 的顶层键值 + `tags:` 下面的标签
#[derive(Clone, Default)]
struct NoteHead {
    /// 键去了引号，值去了首尾空白与引号
    entries: Vec<(String, String)>,
    /// 块序列或行内 `[a, b]` 里的标签，去了引号
    tags: Vec<String>,
}
/// 文件头缓存：绝对路径 → (mtime 纳秒, 大小, 文件头摘要)。只有改动过的文件才重读文件头
type HeadCache = HashMap<PathBuf, (u64, u64, NoteHead)>;
static NOTE_HEADS: Mutex<Option<HeadCache>> = Mutex::new(None);
/// 读取文件头的字节数：属性区在文件最前面，超出这个长度还没闭合的极罕见
const HEAD_BYTES: usize = 32 * 1024;

/// `tags: [a, "b"]` 的行内写法 → 标签清单
fn inline_tags(val: &str) -> Vec<String> {
    let inner = val.trim_start_matches('[').trim_end_matches(']');
    inner
        .split(',')
        .map(|s| s.trim().trim_matches(|c| c == '"' || c == '\'').to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// 从笔记开头的内容里取属性区摘要，遇到闭合分隔线就停。
/// 顶层键只认列 0 的 `key: value` 行：缩进的续行、注释行、序列项都不看（tags 的块序列另算）
fn note_head_from_text(text: &str) -> NoteHead {
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let mut opener = text.lines();
    if !opener.next().map(str::trim_end).is_some_and(|l| l == "---") {
        return NoteHead::default();
    }
    let lines: Vec<&str> = opener.collect();
    let mut head = NoteHead::default();
    let mut i = 0;
    while i < lines.len() {
        let l = lines[i].trim_end();
        i += 1;
        if l == "---" || l == "..." {
            break;
        }
        if l.starts_with(char::is_whitespace) || l.starts_with('#') || l.starts_with('-') {
            continue;
        }
        let Some((k, v)) = l.split_once(':') else { continue };
        let key = k.trim().trim_matches(|c| c == '"' || c == '\'').to_string();
        let val = v.trim().trim_matches(|c| c == '"' || c == '\'').to_string();
        head.entries.push((key.clone(), val.clone()));
        if key != "tags" {
            continue;
        }
        if !val.is_empty() {
            head.tags = inline_tags(&val);
            continue;
        }
        // 值是块序列：吃掉紧跟着的缩进行，只收 `- 标签` 这种纯文本项（对象项里带冒号，不算标签）
        while i < lines.len() {
            let item = lines[i].trim_end();
            if item.trim().is_empty() {
                i += 1;
                continue;
            }
            if !item.starts_with(char::is_whitespace) {
                break;
            }
            i += 1;
            if let Some(rest) = item.trim().strip_prefix("- ") {
                let tag = rest.trim().trim_matches(|c| c == '"' || c == '\'');
                if !tag.is_empty() && !tag.contains(':') {
                    head.tags.push(tag.to_string());
                }
            }
        }
    }
    head
}

/// 顶层键值里的 type / hidden：内核只认这两个键
fn meta_of_entries(entries: &[(String, String)]) -> (Option<String>, bool) {
    let mut note_type = None;
    let mut hidden = false;
    for (k, v) in entries {
        let val = v.to_ascii_lowercase();
        if k == "type" {
            if !val.is_empty() {
                note_type = Some(val);
            }
        } else if k == "hidden" && val == "true" {
            hidden = true;
        }
    }
    (note_type, hidden)
}

/// 笔记开头的内容 → type / hidden（搜索也用它判断要不要跳过隐藏笔记）
fn note_meta_from_head(text: &str) -> (Option<String>, bool) {
    meta_of_entries(&note_head_from_text(text).entries)
}

fn read_head(abs: &Path) -> NoteHead {
    let mut buf = vec![0u8; HEAD_BYTES];
    let Ok(mut f) = fs::File::open(abs) else {
        return NoteHead::default();
    };
    let n = std::io::Read::read(&mut f, &mut buf).unwrap_or(0);
    buf.truncate(n);
    note_head_from_text(&String::from_utf8_lossy(&buf))
}

/// 一篇笔记的文件头摘要，带缓存：文件的 mtime 与大小都没变就不重读文件头
fn note_head_of(abs: &Path) -> NoteHead {
    let Ok(md) = fs::metadata(abs) else {
        return NoteHead::default();
    };
    let stamp = md
        .modified()
        .ok()
        .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as u64);
    let len = md.len();
    if let Some(mtime) = stamp {
        if let Ok(guard) = NOTE_HEADS.lock() {
            if let Some((t, l, head)) = guard.as_ref().and_then(|m| m.get(abs)) {
                if *t == mtime && *l == len {
                    return head.clone();
                }
            }
        }
    }
    let got = read_head(abs);
    if let (Some(mtime), Ok(mut guard)) = (stamp, NOTE_HEADS.lock()) {
        guard
            .get_or_insert_with(HashMap::new)
            .insert(abs.to_path_buf(), (mtime, len, got.clone()));
    }
    got
}

/// 一篇笔记的 type / hidden（文件树节点用）
fn note_meta(abs: &Path) -> (Option<String>, bool) {
    meta_of_entries(&note_head_of(abs).entries)
}

#[cfg(test)]
mod note_meta_tests {
    use super::{NoteHead, note_head_from_text, note_meta_from_head};

    #[test]
    fn reads_top_level_type_and_hidden() {
        let md = "---\ntype: linear\nkind: task\nhidden: true\n---\n正文";
        assert_eq!(note_meta_from_head(md), (Some("linear".to_string()), true));
        assert_eq!(
            note_meta_from_head("\u{FEFF}---\r\ntype: Linear\r\nhidden: \"TRUE\"\r\n...\r\n"),
            (Some("linear".to_string()), true)
        );
    }

    #[test]
    fn ignores_nested_indented_and_unrelated_lines() {
        let md = "---\n# hidden: true\nmr:\n  hidden: true\nowner:\n  type: task\nhidden: false\nurl: https://x/?type=a\n---\n";
        assert_eq!(note_meta_from_head(md), (None, false));
    }

    #[test]
    fn stops_at_closing_delimiter_and_handles_no_frontmatter() {
        let md = "---\nhidden: true\n---\ntype: task\nhidden: true\n";
        assert_eq!(note_meta_from_head(md), (None, true));
        assert_eq!(note_meta_from_head("# 标题\n---\ntype: linear\n"), (None, false));
        assert_eq!(note_meta_from_head(""), (None, false));
    }

    #[test]
    fn lists_every_top_level_key_in_order() {
        let md = "---\ntags:\n\"due date\": '2026-12-11'\n- a: b\nnested:\n  k: v\n---\n";
        let keys: Vec<String> = note_head_from_text(md).entries.into_iter().map(|(k, _)| k).collect();
        assert_eq!(keys, vec!["tags", "due date", "nested"]);
        assert!(note_head_from_text("no frontmatter\nkey: v\n").entries.is_empty());
    }

    #[test]
    fn collects_tags_from_block_and_inline_lists() {
        let block = "---\ntags:\n  - mermaid\n  - \"前端 DDD\"\n  # 注释\nother: 1\n---\n";
        assert_eq!(note_head_from_text(block).tags, vec!["mermaid", "前端 DDD"]);
        let inline = "---\ntags: [a, 'b c', \"d\"]\n---\n";
        assert_eq!(note_head_from_text(inline).tags, vec!["a", "b c", "d"]);
        // 对象项、空列表都不产生标签；块序列到下一个顶层键为止
        let objects = "---\ntags:\n  - kind: doc\n  - x\nlinks:\n  - 不算\n---\n";
        assert_eq!(note_head_from_text(objects).tags, vec!["x"]);
        assert!(note_head_from_text("---\ntags: []\n---\n").tags.is_empty());
    }

    #[test]
    fn index_counts_notes_per_name_and_skips_hidden_ones() {
        use super::index_heads;
        let heads: Vec<NoteHead> = [
            "---\ntags:\n  - a\n  - a\nstatus: todo\n",
            "---\ntags: [a, b]\nstatus: doing\ndup: 1\ndup: 2\n",
            "---\ntags: [secret]\nphase: x\nhidden: true\n",
            "正文，没有属性区",
        ]
        .into_iter()
        .map(note_head_from_text)
        .collect();
        let (keys, tags) = index_heads(&heads);
        assert_eq!(keys.get("status"), Some(&2));
        assert_eq!(keys.get("dup"), Some(&1));
        assert!(!keys.contains_key("phase"), "隐藏笔记的属性名不进索引");
        assert_eq!(tags.get("a"), Some(&2));
        assert_eq!(tags.get("b"), Some(&1));
        assert!(!tags.contains_key("secret"), "隐藏笔记的标签不进索引");
    }
}

fn build_tree(dir: &Path, rel: &str, out: &mut Vec<Value>) {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    let mut folders: Vec<Value> = vec![];
    let mut notes: Vec<Value> = vec![];
    let mut assets: Vec<Value> = vec![];
    let mut others: Vec<Value> = vec![];
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let child_rel = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        let ft = match e.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if ft.is_dir() {
            let mut children = vec![];
            build_tree(&e.path(), &child_rel, &mut children);
            folders.push(json!({"name": name, "path": child_rel, "kind": "folder", "children": children}));
        } else {
            let node_kind = kind_of(&name);
            let mut node = json!({"name": name, "path": child_rel, "kind": node_kind});
            if node_kind == "note" {
                let (note_type, hidden) = note_meta(&e.path());
                let mut meta = json!({});
                if let Some(t) = note_type {
                    meta["type"] = json!(t);
                }
                if hidden {
                    meta["hidden"] = json!(true);
                }
                if meta.as_object().is_some_and(|m| !m.is_empty()) {
                    node["meta"] = meta;
                }
            }
            match node_kind {
                "note" => notes.push(node),
                "asset" => assets.push(node),
                _ => others.push(node),
            }
        }
    }
    let cmp = |a: &Value, b: &Value| {
        a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or(""))
    };
    folders.sort_by(cmp);
    notes.sort_by(cmp);
    assets.sort_by(cmp);
    others.sort_by(cmp);
    out.extend(folders);
    out.extend(notes);
    out.extend(assets);
    out.extend(others);
}

fn walk_notes(dir: &Path, rel: &str, out: &mut Vec<(PathBuf, String)>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let child_rel = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                walk_notes(&e.path(), &child_rel, out);
            } else if name.to_lowercase().ends_with(".md") {
                out.push((e.path(), child_rel));
            }
        }
    }
}

fn mime_of(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

/// 把索引对齐到 UTF-8 字符边界（防止中文搜索摘要切出乱码）
fn char_floor(s: &str, i: usize) -> usize {
    let mut i = i.min(s.len());
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn char_ceil(s: &str, i: usize) -> usize {
    let mut i = i.min(s.len());
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

// ---------- 命令 ----------

#[tauri::command]
fn list_vaults(app: AppHandle) -> Result<Value, String> {
    let reg = read_registry(&app);
    let vaults: Vec<VaultInfo> = reg.vaults.iter().map(VaultInfo::from).collect();
    let active = reg
        .vaults
        .iter()
        .max_by_key(|v| v.last_opened_at)
        .map(|v| v.path.clone());
    Ok(json!({ "vaults": vaults, "active": active }))
}

#[tauri::command]
fn open_vault(
    app: AppHandle,
    state: State<AppState>,
    path: String,
) -> Result<Value, String> {
    let info = upsert_and_activate(&app, &state, &path, None)?;
    Ok(serde_json::to_value(info).map_err(|e| e.to_string())?)
}

#[tauri::command]
fn create_vault(
    app: AppHandle,
    state: State<AppState>,
    parent: String,
    name: String,
) -> Result<Value, String> {
    let n = sanitize_name(&name, false);
    if n.is_empty() {
        return Err("仓库名称不能为空".into());
    }
    let parent_p = PathBuf::from(&parent);
    if !parent_p.is_dir() {
        return Err("位置不是有效文件夹".into());
    }
    // 父目录下已有同名文件夹时自动加序号（不覆盖用户数据）
    let dir = unique_abs(&parent_p.join(&n));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = to_posix(&dir);
    let id = gen_vault_id(&path);
    write_manifest(&dir, &id, &n);
    let info = upsert_and_activate(&app, &state, &path, Some(n))?;
    Ok(serde_json::to_value(info).map_err(|e| e.to_string())?)
}

/// 仅从注册表移除（列表里不再显示），绝不碰磁盘上的仓库文件夹
#[tauri::command]
fn remove_vault(app: AppHandle, path: String) -> Result<(), String> {
    let mut reg = read_registry(&app);
    reg.vaults.retain(|v| !same_path(&v.path, &path));
    write_registry(&app, &reg)
}

#[tauri::command]
fn tree(state: State<AppState>) -> Result<Value, String> {
    let v = vault_of(&state)?;
    let mut out = vec![];
    build_tree(&v, "", &mut out);
    Ok(Value::Array(out))
}

#[tauri::command]
fn read_note(state: State<AppState>, path: String) -> Result<Value, String> {
    let v = vault_of(&state)?;
    let abs = resolve_inside(&v, &path)?;
    let raw = fs::read_to_string(&abs).map_err(|e| e.to_string())?;
    Ok(json!({"path": path, "raw": raw}))
}

#[tauri::command]
fn write_note(state: State<AppState>, path: String, raw: String) -> Result<(), String> {
    let v = vault_of(&state)?;
    let abs = resolve_inside(&v, &path)?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(abs, raw).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_note(state: State<AppState>, folder: String, title: String) -> Result<String, String> {
    let v = vault_of(&state)?;
    let dir = if folder.is_empty() {
        v.clone()
    } else {
        resolve_inside(&v, &folder)?
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem = {
        let s = sanitize_name(&title, false);
        if s.is_empty() { "未命名笔记".to_string() } else { s }
    };
    let abs = unique_abs(&dir.join(format!("{stem}.md")));
    // 属性里的日期统一写本地日期的 ISO 写法 "YYYY-MM-DD"（带引号存成字符串）：
    // 不带引号会被 YAML 读成 UTC 零点的时间戳，负时区里差一天
    let now = chrono::Local::now().date_naive().to_string();
    let template = format!("---\ntags: []\ncreated: \"{now}\"\nupdated: \"{now}\"\n---\n\n");
    fs::write(&abs, template).map_err(|e| e.to_string())?;
    Ok(to_posix(&abs.strip_prefix(&v).map_err(|e| e.to_string())?))
}

#[tauri::command]
fn move_path(state: State<AppState>, from: String, to_folder: String) -> Result<String, String> {
    let v = vault_of(&state)?;
    let abs = resolve_inside(&v, &from)?;
    let dest_dir = if to_folder.is_empty() {
        v.clone()
    } else {
        resolve_inside(&v, &to_folder)?
    };
    if !dest_dir.is_dir() {
        return Err("目标不是文件夹".into());
    }
    fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let target = unique_abs(&dest_dir.join(abs.file_name().unwrap_or_default()));
    fs::rename(&abs, &target).map_err(|e| e.to_string())?;
    Ok(to_posix(&target.strip_prefix(&v).map_err(|e| e.to_string())?))
}

#[tauri::command]
fn create_folder(state: State<AppState>, parent: String, name: String) -> Result<String, String> {
    let v = vault_of(&state)?;
    let dir = if parent.is_empty() {
        v.clone()
    } else {
        resolve_inside(&v, &parent)?
    };
    let n = {
        let s = sanitize_name(&name, true);
        if s.is_empty() { "新文件夹".to_string() } else { s }
    };
    let mut abs = dir.join(&n);
    let mut i = 2;
    while abs.exists() {
        abs = dir.join(format!("{n}-{i}"));
        i += 1;
    }
    fs::create_dir_all(&abs).map_err(|e| e.to_string())?;
    Ok(to_posix(&abs.strip_prefix(&v).map_err(|e| e.to_string())?))
}

#[tauri::command]
fn rename_path(state: State<AppState>, from: String, new_name: String) -> Result<String, String> {
    let v = vault_of(&state)?;
    let abs = resolve_inside(&v, &from)?;
    let is_note = from.to_lowercase().ends_with(".md");
    let mut n = sanitize_name(&new_name, false);
    if n.is_empty() {
        return Err("名称不能为空".into());
    }
    if is_note {
        n.push_str(".md");
    }
    let mut target = abs
        .parent()
        .unwrap_or(Path::new("."))
        .join(&n);
    if target != abs && target.exists() {
        // 撞名时自动加序号（与新建一致），保证自动保存不中断
        let ext = target.extension().and_then(|e| e.to_str()).unwrap_or("").to_string();
        let stem = target.file_stem().and_then(|s| s.to_str()).unwrap_or("file").to_string();
        let dir = target.parent().unwrap_or(Path::new("."));
        for i in 2..1000 {
            let name = if ext.is_empty() {
                format!("{stem}-{i}")
            } else {
                format!("{stem}-{i}.{ext}")
            };
            let cand = dir.join(name);
            if !cand.exists() {
                target = cand;
                break;
            }
        }
    }
    fs::rename(&abs, &target).map_err(|e| e.to_string())?;
    Ok(to_posix(&target.strip_prefix(&v).map_err(|e| e.to_string())?))
}

#[tauri::command]
fn delete_path(state: State<AppState>, path: String) -> Result<(), String> {
    let v = vault_of(&state)?;
    let abs = resolve_inside(&v, &path)?;
    let trash = v.join(".trash");
    fs::create_dir_all(&trash).map_err(|e| e.to_string())?;
    let stamp = chrono::Utc::now().timestamp();
    let base = abs
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("item")
        .to_string();
    fs::rename(&abs, trash.join(format!("{stamp}-{base}"))).map_err(|e| e.to_string())
}

/// 在系统文件管理器中显示文件：Windows 资源管理器打开并选中，macOS Finder reveal
#[tauri::command]
fn reveal_path(state: State<AppState>, path: String) -> Result<(), String> {
    let v = vault_of(&state)?;
    let abs = resolve_inside(&v, &path)?;
    if !abs.exists() {
        return Err("文件不存在".into());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // explorer 的命令行不是标准解析：/select, 后的带引号路径要原样传（raw_arg），
        // 常规 arg 会把整段含空格路径再包一层引号导致选中失败
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", abs.display()))
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&abs)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        // 其余平台退而求其次：打开所在文件夹
        std::process::Command::new("xdg-open")
            .arg(abs.parent().unwrap_or(&abs))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn search(state: State<AppState>, q: String) -> Result<Value, String> {
    let v = vault_of(&state)?;
    let needle = q.to_lowercase();
    let mut files = vec![];
    walk_notes(&v, "", &mut files);
    let mut hits = vec![];
    for (abs, rel) in files {
        let text = match fs::read_to_string(&abs) {
            Ok(t) => t,
            Err(_) => continue,
        };
        // 属性里写了 hidden 的笔记不进搜索结果（与文件树的显隐规则同源）
        if note_meta_from_head(&text).1 {
            continue;
        }
        let low = text.to_lowercase();
        let title = rel
            .rsplit('/')
            .next()
            .unwrap_or(&rel)
            .trim_end_matches(".md")
            .to_string();
        let idx = low.find(&needle);
        let in_title = title.to_lowercase().contains(&needle);
        let idx = match idx {
            Some(i) => Some(i),
            None if in_title => None,
            None => continue,
        };
        let snippet = idx
            .map(|i| {
                let start = char_floor(&text, i.saturating_sub(40));
                let end = char_ceil(&text, (i + 60).min(text.len()));
                text[start..end].split_whitespace().collect::<Vec<_>>().join(" ")
            })
            .unwrap_or_default();
        hits.push(json!({"path": rel, "title": title, "snippet": snippet}));
        if hits.len() >= 50 {
            break;
        }
    }
    Ok(Value::Array(hits))
}

/// 一批笔记的文件头 → (属性名 → 笔记数, 标签 → 笔记数)。
/// 隐藏笔记是插件自己管的，整篇不计（与搜索跳过隐藏笔记的规则同源）；同一篇里的重复项只计一次
fn index_heads(heads: &[NoteHead]) -> (HashMap<String, usize>, HashMap<String, usize>) {
    let (mut keys, mut tags): (HashMap<String, usize>, HashMap<String, usize>) = (HashMap::new(), HashMap::new());
    for head in heads {
        if meta_of_entries(&head.entries).1 {
            continue;
        }
        let key_set: HashSet<String> = head.entries.iter().map(|(k, _)| k.clone()).collect();
        for k in key_set {
            *keys.entry(k).or_insert(0) += 1;
        }
        let tag_set: HashSet<String> = head.tags.iter().cloned().collect();
        for t in tag_set {
            *tags.entry(t).or_insert(0) += 1;
        }
    }
    (keys, tags)
}

/// 全库笔记的属性索引：属性面板的「加属性」下拉和标签多选共用。只读文件头且带缓存
#[tauri::command]
fn frontmatter_index(state: State<AppState>) -> Result<Value, String> {
    let v = vault_of(&state)?;
    let mut files = vec![];
    walk_notes(&v, "", &mut files);
    let heads: Vec<NoteHead> = files.iter().map(|(abs, _)| note_head_of(abs)).collect();
    let (keys, tags) = index_heads(&heads);
    Ok(json!({ "keys": keys, "tags": tags }))
}

#[tauri::command]
fn read_scene(state: State<AppState>, path: String) -> Result<String, String> {
    let v = vault_of(&state)?;
    // 空画板（新建）或引用的文件已被删：返回空场景，进入后重画会保存回原路径自愈
    let empty = r#"{"type":"excalidraw","version":2,"source":"drydock","elements":[]}"#.to_string();
    match resolve_inside(&v, &path) {
        Ok(abs) => fs::read_to_string(&abs).or(Ok(empty)),
        Err(_) => Ok(empty),
    }
}

#[tauri::command]
fn save_scene(
    state: State<AppState>,
    name: Option<String>,
    scene_json: String,
    png_base64: Option<String>,
    folder: Option<String>,
) -> Result<Value, String> {
    let v = vault_of(&state)?;
    let dir = match &folder {
        Some(f) if !f.is_empty() => resolve_inside(&v, f)?,
        _ => v.join("attachments"),
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let scene_abs = match name {
        Some(n) => {
            let n = if n.to_lowercase().ends_with(".excalidraw") { n } else { format!("{n}.excalidraw") };
            resolve_inside(&v, &n)?
        }
        None => {
            let stamp = chrono::Utc::now().timestamp();
            unique_abs(&dir.join(format!("drawing-{stamp}.excalidraw")))
        }
    };
    fs::write(&scene_abs, scene_json).map_err(|e| e.to_string())?;
    let png_path = match &png_base64 {
        Some(b64) => {
            let png_abs = scene_abs.with_extension("png");
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|e| e.to_string())?;
            fs::write(&png_abs, bytes).map_err(|e| e.to_string())?;
            Some(to_posix(&png_abs.strip_prefix(&v).map_err(|e| e.to_string())?))
        }
        None => None,
    };
    Ok(json!({
        "scenePath": to_posix(&scene_abs.strip_prefix(&v).map_err(|e| e.to_string())?),
        "pngPath": png_path,
    }))
}

/// 新建空白白板（Obsidian 式 canvas，JSON 存 nodes/edges），返回 vault 相对路径。
/// folder 为空 = vault 根目录；name 可选（缺省 canvas-<时间戳>，自动补 .canvas 后缀）
#[tauri::command]
fn create_canvas(
    state: State<AppState>,
    folder: Option<String>,
    name: Option<String>,
) -> Result<String, String> {
    let v = vault_of(&state)?;
    let dir = match &folder {
        Some(f) if !f.is_empty() => resolve_inside(&v, f)?,
        _ => v.clone(),
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = chrono::Utc::now().timestamp();
    let file_name = match &name {
        Some(n) => {
            let mut s = sanitize_name(n, true);
            if s.is_empty() {
                s = format!("canvas-{stamp}");
            }
            if !s.to_lowercase().ends_with(".canvas") {
                s.push_str(".canvas");
            }
            s
        }
        None => format!("canvas-{stamp}.canvas"),
    };
    let abs = unique_abs(&dir.join(file_name));
    fs::write(&abs, r#"{"nodes":[],"edges":[]}"#).map_err(|e| e.to_string())?;
    Ok(to_posix(&abs.strip_prefix(&v).map_err(|e| e.to_string())?))
}

// 参数名 base64 与前端 invoke 键一致；函数内用 ::base64 引用 crate 避免遮蔽
#[tauri::command]
fn save_asset(state: State<AppState>, name: String, base64: String) -> Result<Value, String> {
    let v = vault_of(&state)?;
    let dir = v.join("attachments");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ext = Path::new(&name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    let stem_raw = Path::new(&name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("asset");
    let stem = sanitize_name(stem_raw, true);
    let stem = if stem.is_empty() { "asset".to_string() } else { stem };
    let stem: String = stem.chars().take(40).collect();
    let ext_ok = matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "mp4" | "webm" | "pdf"
    );
    let file_ext = if ext_ok { ext.clone() } else { "png".to_string() };
    let abs = unique_abs(&dir.join(format!("{stem}.{file_ext}")));
    let bytes = ::base64::engine::general_purpose::STANDARD
        .decode(&base64)
        .map_err(|e| e.to_string())?;
    fs::write(&abs, bytes).map_err(|e| e.to_string())?;
    Ok(json!({"path": to_posix(&abs.strip_prefix(&v).map_err(|e| e.to_string())?)}))
}

/// OS 拖放导入：落 vault 指定文件夹，保留原扩展名（白名单外的后缀也原样保留，
/// 只过滤危险字符），撞名自动加序号——与 save_asset 的"强转 png"语义不同。
#[tauri::command]
fn import_file(state: State<AppState>, folder: Option<String>, name: String, base64: String) -> Result<String, String> {
    let v = vault_of(&state)?;
    let dir = match folder.as_deref() {
        None | Some("") => v.clone(),
        Some(f) => resolve_inside(&v, f)?,
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem_raw = Path::new(&name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("导入文件");
    let mut stem = sanitize_name(stem_raw, true);
    if stem.is_empty() {
        stem = "导入文件".to_string();
    }
    let stem: String = stem.chars().take(80).collect();
    // 扩展名只放行字母数字（1-10 位），防路径注入；无扩展名就只写 stem
    let ext: String = Path::new(&name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(10)
        .collect();
    let file_name = if ext.is_empty() { stem } else { format!("{stem}.{ext}") };
    let abs = unique_abs(&dir.join(&file_name));
    let bytes = ::base64::engine::general_purpose::STANDARD
        .decode(&base64)
        .map_err(|e| e.to_string())?;
    fs::write(&abs, bytes).map_err(|e| e.to_string())?;
    Ok(to_posix(&abs.strip_prefix(&v).map_err(|e| e.to_string())?))
}

#[tauri::command]
fn read_asset(state: State<AppState>, path: String) -> Result<Value, String> {
    let v = vault_of(&state)?;
    let abs = resolve_inside(&v, &path)?;
    let bytes = fs::read(&abs).map_err(|e| e.to_string())?;
    let ext = abs
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    Ok(json!({
        "base64": base64::engine::general_purpose::STANDARD.encode(bytes),
        "mime": mime_of(&ext),
    }))
}

/// 导出文件用：保存到用户通过对话框选择的绝对路径
#[tauri::command]
fn save_text_file(target: String, content: String) -> Result<(), String> {
    fs::write(&target, content).map_err(|e| e.to_string())
}

/// 下载图片等二进制：写入用户通过对话框选择的路径
#[tauri::command]
fn save_binary_file(target: String, base64: String) -> Result<(), String> {
    let bytes = ::base64::engine::general_purpose::STANDARD
        .decode(&base64)
        .map_err(|e| e.to_string())?;
    fs::write(&target, bytes).map_err(|e| e.to_string())
}

// ---------- 网络图片下载（粘贴进来的外链图落本地） ----------
// 与 scripts/remote-image.mjs 是同一套规则的两个实现，改一边要改另一边。

/// 下载上限：放得下最大的截图，也挡住把视频之类的东西当图片拖进来
const REMOTE_IMAGE_MAX_BYTES: u64 = 25 * 1024 * 1024;
const REMOTE_IMAGE_MAX_REDIRECTS: usize = 5;
/// 图床普遍认浏览器 UA；reqwest 默认不带，不少 CDN 直接回 403
const REMOTE_IMAGE_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

fn is_private_ipv4(v4: std::net::Ipv4Addr) -> bool {
    let o = v4.octets();
    v4.is_private()
        || v4.is_loopback()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_documentation()
        || v4.is_unspecified()
        || o[0] >= 224 // 组播与保留段
        || (o[0] == 100 && (o[1] & 0xc0) == 64) // 100.64/10 运营商内网
        || (o[0] == 192 && o[1] == 0 && o[2] == 0) // 192.0.0/24
        || (o[0] == 198 && (o[1] & 0xfe) == 18) // 198.18/15 基准测试
}

fn is_private_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => is_private_ipv4(v4),
        std::net::IpAddr::V6(v6) => {
            let s = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || (s[0] & 0xfe00) == 0xfc00 // fc00::/7 唯一本地
                || (s[0] & 0xffc0) == 0xfe80 // fe80::/10 链路本地
                || (s[0] & 0xff00) == 0xff00 // 组播
                || v6.to_ipv4_mapped().map_or(false, is_private_ipv4)
        }
    }
}

/// 本机、内网、链路本地、组播保留段的 IP 字面量。域名只认 localhost：解析后才落到内网的地址这里拦不住
/// （走系统代理时也没法靠对端地址判断，对端是代理本身）。拉回来的东西只有是图片才会落进附件，
/// 页面拿不到响应内容，所以这条路的顶多是「盲发一个 GET」
fn is_private_host(host: &str) -> bool {
    let h = host
        .trim_matches(|c| c == '[' || c == ']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    h == "localhost" || h.ends_with(".localhost") || h.parse().map_or(false, is_private_ip)
}

/// 校验一个图片地址，通过返回解析后的 URL。allow_private 只有本机测试用
fn check_remote_url(raw: &str, allow_private: bool) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw).map_err(|_| "图片地址无效".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("只支持 http / https 图片".into());
    }
    let private = url.host_str().map_or(true, is_private_host);
    if private && !allow_private {
        return Err("不允许访问本机或内网地址".into());
    }
    Ok(url)
}

/// 下载用的客户端。必须关掉自动跟随重定向：每一跳都要先过 check_remote_url，
/// 交给 reqwest 自己跟的话，跳到内网地址这一步就没人拦了
fn remote_image_client() -> reqwest::blocking::ClientBuilder {
    reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(REMOTE_IMAGE_UA)
}

/// 下载一张图片，返回（内容，Content-Type）。Content-Type 没声明是空串——
/// 是不是图片、是哪种图片，最终由前端按文件头判断（src/lib/imageBlob.ts）。
/// 跟着系统代理走（与本机其他网络请求一致）；allow_private 与 max_bytes 只有本机测试用
fn download_remote_image(raw: &str, allow_private: bool, max_bytes: u64) -> Result<(Vec<u8>, String), String> {
    let client = remote_image_client().build().map_err(|e| e.to_string())?;
    download_with(&client, raw, allow_private, max_bytes)
}

/// 错误连同它的来源链拼成一句话（reqwest 的顶层信息只有「发送请求失败」，原因在 source 里）
fn err_chain(e: &dyn std::error::Error) -> String {
    let mut out = e.to_string();
    let mut src = e.source();
    while let Some(s) = src {
        out.push_str(": ");
        out.push_str(&s.to_string());
        src = s.source();
    }
    out
}

fn download_with(
    client: &reqwest::blocking::Client,
    raw: &str,
    allow_private: bool,
    max_bytes: u64,
) -> Result<(Vec<u8>, String), String> {
    use std::io::Read as _;
    let mut current = check_remote_url(raw, allow_private)?;
    for _ in 0..=REMOTE_IMAGE_MAX_REDIRECTS {
        let res = client
            .get(current.clone())
            .send()
            .map_err(|e| format!("下载失败: {}", err_chain(&e)))?;
        if res.status().is_redirection() {
            let location = res
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or("重定向缺少地址")?;
            current = current.join(location).map_err(|_| "重定向地址无效".to_string())?;
            current = check_remote_url(current.as_str(), allow_private)?;
            continue;
        }
        if !res.status().is_success() {
            return Err(format!("下载失败: HTTP {}", res.status().as_u16()));
        }
        let mime = res
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        // 二进制流也算：不少图床不给 Content-Type。页面之类明确不是图片的直接拒绝
        if !mime.is_empty() && !mime.starts_with("image/") && mime != "application/octet-stream" {
            return Err(format!("不是图片: {mime}"));
        }
        let mut bytes = Vec::new();
        std::io::Read::take(res, max_bytes + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("下载失败: {}", err_chain(&e)))?;
        if bytes.len() as u64 > max_bytes {
            return Err("图片超过大小上限".into());
        }
        return Ok((bytes, mime));
    }
    Err("重定向次数过多".into())
}

/// 粘贴进来的外链图落本地。阻塞下载放进线程池，命令不占主线程
#[tauri::command]
async fn fetch_remote_image(url: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, mime) = download_remote_image(&url, false, REMOTE_IMAGE_MAX_BYTES)?;
        Ok(json!({
            "base64": ::base64::engine::general_purpose::STANDARD.encode(bytes),
            "mime": mime,
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::{check_remote_url, cmp_version, download_with, same_origin};
    use std::cmp::Ordering::*;

    // 版本号约定为纯 x.y.z（来自 git tag），不含预发布段
    #[test]
    fn version_compare() {
        assert_eq!(cmp_version("0.2.0", "0.1.0"), Greater);
        assert_eq!(cmp_version("v0.2.0", "0.1.0"), Greater);
        assert_eq!(cmp_version("0.10.0", "0.9.3"), Greater);
        assert_eq!(cmp_version("0.1.0", "0.1.0"), Equal);
        assert_eq!(cmp_version("0.1.0", "0.1"), Equal);
        assert_eq!(cmp_version("0.1.1", "0.1"), Greater);
        assert_eq!(cmp_version("0.1.0", "0.1.1"), Less);
    }

    // 读剪贴板的权限只给应用自己的页面：开发地址、打包后的 tauri.localhost 各自同源才放行
    #[test]
    fn clipboard_permission_only_same_origin() {
        assert!(same_origin("http://localhost:5188/", "http://localhost:5188/"));
        assert!(same_origin("http://localhost:5188", "http://localhost:5188/index.html"));
        assert!(same_origin("http://tauri.localhost/", "http://tauri.localhost"));
        assert!(!same_origin("http://localhost:5188/", "http://localhost:5189/"));
        assert!(!same_origin("http://tauri.localhost/", "http://hotres.localhost/"));
        assert!(!same_origin("https://example.com/", "http://localhost:5188/"));
        assert!(!same_origin("http://localhost.evil.test/", "http://localhost:5188/"));
        assert!(!same_origin("not a url", "http://localhost:5188/"));
        assert!(!same_origin("", ""));
    }

    // ---- 网络图片下载：只起本机回环服务，不出网 ----

    /// 最小 HTTP 服务：按路径回固定响应，一次一条连接
    fn tiny_http(
        handler: impl Fn(&str) -> (u16, &'static str, Option<String>, Vec<u8>) + Send + 'static,
    ) -> (std::net::SocketAddr, std::thread::JoinHandle<()>) {
        use std::io::{Read as _, Write as _};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut raw = Vec::new();
                let mut buf = [0u8; 1024];
                while !raw.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = stream.read(&mut buf).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                }
                let req = String::from_utf8_lossy(&raw);
                let path = req.split_whitespace().nth(1).unwrap_or("/").to_string();
                let (status, ctype, location, body) = handler(&path);
                let reason = match status {
                    200 => "OK",
                    302 => "Found",
                    403 => "Forbidden",
                    _ => "",
                };
                let mut head = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n",
                    body.len()
                );
                if let Some(to) = location {
                    head.push_str(&format!("Location: {to}\r\n"));
                }
                head.push_str("\r\n");
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        (addr, handle)
    }

    #[test]
    fn remote_url_only_public_http() {
        for bad in ["", "not a url", "ftp://example.com/a.png", "file:///C:/a.png"] {
            assert!(check_remote_url(bad, true).is_err(), "{bad}");
        }
        let private = [
            "http://localhost/a.png",
            "http://a.localhost/a.png",
            "http://127.0.0.1/a.png",
            "http://127.1/a.png",
            "http://2130706433/a.png",
            "http://0x7f.0.0.1/a.png",
            "http://0.0.0.0/a.png",
            "http://10.1.2.3/a.png",
            "http://172.16.0.1/a.png",
            "http://192.168.1.1/a.png",
            "http://169.254.169.254/latest",
            "http://100.64.0.1/a.png",
            "http://[::1]/a.png",
            "http://[::ffff:127.0.0.1]/a.png",
            "http://[fd00::1]/a.png",
            "http://[fe80::1]/a.png",
        ];
        for bad in private {
            assert!(check_remote_url(bad, false).is_err(), "{bad}");
            assert!(check_remote_url(bad, true).is_ok(), "{bad}");
        }
        for ok in ["http://8.8.8.8/a.png", "https://example.com/a.png", "http://172.32.0.1/a.png"] {
            assert!(check_remote_url(ok, false).is_ok(), "{ok}");
        }
    }

    #[test]
    fn download_remote_image_rules() {
        const PNG: &[u8] = b"\x89PNG\r\n\x1a\nfake";
        let (addr, _thread) = tiny_http(|path| match path {
            "/img.png" => (200, "image/png", None, PNG.to_vec()),
            "/octet" => (200, "application/octet-stream", None, PNG.to_vec()),
            "/html" => (200, "text/html; charset=utf-8", None, b"<html>".to_vec()),
            "/redirect" => (302, "text/plain", Some("/img.png".into()), Vec::new()),
            "/bad-redirect" => (302, "text/plain", Some("ftp://example.com/a.png".into()), Vec::new()),
            "/loop" => (302, "text/plain", Some("/loop".into()), Vec::new()),
            _ => (403, "text/plain", None, b"forbidden".to_vec()),
        });
        let base = format!("http://{addr}");
        let limit = 1 << 20;
        // 本机开着系统代理时，回环地址也会被转给代理；测试在与生产同一份客户端配置上关掉代理
        let client = super::remote_image_client().no_proxy().build().unwrap();
        let get = |path: &str, allow_private: bool, max: u64| {
            download_with(&client, &format!("{base}{path}"), allow_private, max)
        };

        let (bytes, mime) = get("/img.png", true, limit).unwrap();
        assert_eq!(bytes, PNG);
        assert_eq!(mime, "image/png");
        assert_eq!(get("/octet", true, limit).unwrap().1, "application/octet-stream");
        assert_eq!(get("/redirect", true, limit).unwrap().0, PNG);

        let err = |path: &str, allow_private: bool, max: u64| get(path, allow_private, max).unwrap_err();
        assert!(err("/img.png", false, limit).contains("本机或内网"));
        // 每一跳都重新校验：重定向目标换了协议也照样拒绝
        assert!(err("/bad-redirect", true, limit).contains("只支持"));
        assert!(err("/html", true, limit).contains("不是图片"));
        assert!(err("/missing", true, limit).contains("403"));
        assert!(err("/loop", true, limit).contains("重定向次数过多"));
        assert!(err("/img.png", true, 4).contains("大小上限"));
    }

    /// 真实公网下载（出网、走系统代理）：平时不跑，`cargo test --lib -- --ignored` 手动验一次。
    /// 桌面端外链图落本地靠的就是这条路径
    #[test]
    #[ignore]
    fn download_remote_image_from_internet() {
        let (bytes, mime) = super::download_remote_image(
            "https://www.baidu.com/img/flexible/logo/pc/result.png",
            false,
            1 << 20,
        )
        .unwrap();
        assert_eq!(mime, "image/png");
        assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    }
}
