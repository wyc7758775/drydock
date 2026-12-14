// 浏览器开发模式的"假 Tauri 后端"：
// 与 src-tauri/src/lib.rs 的命令一一对应，直接用 Node fs 操作 vault 文件夹。
// 正式桌面版走 Rust，本文件只用于 `npm run dev` 的开发与测试。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fetchRemoteImage } from "./remote-image.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DEFAULT_VAULT = path.resolve(process.env.VAULT_DIR || path.join(ROOT, "devvault"));
const REGISTRY_FILE = path.join(ROOT, ".dev-vaults.json");
const PORT = Number(process.env.PORT || 8787);

const ASSET_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".excalidraw", ".canvas", ".mp4", ".webm", ".pdf",
]);
const MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".webm": "video/webm",
  ".pdf": "application/pdf",
};

const toPosix = (p) => p.split(path.sep).join("/");

// --- 目录浏览（web 模式自绘"选文件夹"弹窗的数据源，只读）---
// 虚拟根 dir=""：Windows 列盘符，其余平台列根目录一级；
// 子项绝对路径由服务端拼好返回，前端不做拼接（避免 win/unix 分隔符差异）。
function listDrives() {
  if (process.platform === "win32") {
    const drives = [];
    for (let c = 90; c >= 65; c--) {
      // Z→A：数据盘（D/E…）排在系统盘 C 前面更顺手
      const letter = `${String.fromCharCode(c)}:\\`;
      if (fs.existsSync(letter)) drives.push({ name: letter, path: letter });
    }
    return drives;
  }
  try {
    return fs
      .readdirSync("/", { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => ({ name: e.name, path: `/${e.name}` }));
  } catch {
    return [];
  }
}

function browseDir(p) {
  if (!p) return { dir: "", parent: null, folders: listDrives() };
  const dir = path.resolve(String(p));
  let st;
  try {
    st = fs.statSync(dir);
  } catch {
    throw new Error("文件夹不存在或不可访问");
  }
  if (!st.isDirectory()) throw new Error("不是文件夹");
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    throw new Error("无法读取该文件夹（可能没有权限）");
  }
  const folders = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !e.name.startsWith("$"))
    .map((e) => ({ name: e.name, path: path.join(dir, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh"));
  const parent = path.dirname(dir);
  return { dir, parent: parent === dir ? "" : parent, folders };
}

function resolveInside(rel) {
  if (!rel || rel.includes("..")) throw new Error("非法路径");
  const abs = path.resolve(VAULT, rel);
  if (abs !== VAULT && !abs.startsWith(VAULT + path.sep)) throw new Error("非法路径");
  return abs;
}

function uniqueAbs(abs) {
  if (!fs.existsSync(abs)) return abs;
  const dir = path.dirname(abs);
  const ext = path.extname(abs);
  const base = path.basename(abs, ext);
  for (let i = 2; i < 1000; i++) {
    const cand = path.join(dir, `${base}-${i}${ext}`);
    if (!fs.existsSync(cand)) return cand;
  }
  throw new Error("重名文件太多");
}

// ---------- 笔记属性（frontmatter）：读文件头，与桌面端 lib.rs 的规则一致 ----------
const HEAD_BYTES = 32 * 1024;
const noteHeadCache = new Map(); // 绝对路径 → { mtimeMs, size, head }：改动过的文件才重读文件头

const unquote = (s) => s.trim().replace(/^["']+|["']+$/g, "");
/** 本地日期的 ISO 写法（YYYY-MM-DD） */
const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** 笔记开头的内容 → { entries, tags }：顶层键只认列 0 的 `key: value` 行，遇到闭合分隔线就停；
 *  缩进的续行、注释行、序列项都不看（tags 的块序列另算） */
function noteHeadFromText(text) {
  const empty = { entries: [], tags: [] };
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text.split("\n");
  if ((lines[0] ?? "").trimEnd() !== "---") return empty;
  const head = { entries: [], tags: [] };
  let i = 1;
  while (i < lines.length) {
    const l = lines[i].replace(/\r$/, "").trimEnd();
    i += 1;
    if (l === "---" || l === "...") break;
    if (/^\s/.test(l) || l.startsWith("#") || l.startsWith("-")) continue;
    const ci = l.indexOf(":");
    if (ci < 0) continue;
    const key = unquote(l.slice(0, ci));
    const val = unquote(l.slice(ci + 1));
    head.entries.push([key, val]);
    if (key !== "tags") continue;
    if (val !== "") {
      head.tags = val.replace(/^\[|\]$/g, "").split(",").map(unquote).filter(Boolean);
      continue;
    }
    // 值是块序列：吃掉紧跟着的缩进行，只收 `- 标签` 这种纯文本项（对象项里带冒号，不算标签）
    while (i < lines.length) {
      const item = lines[i].replace(/\r$/, "").trimEnd();
      if (item.trim() === "") {
        i += 1;
        continue;
      }
      if (!/^\s/.test(item)) break;
      i += 1;
      const m = /^\s*-\s+(.*)$/.exec(item);
      const tag = m ? unquote(m[1]) : "";
      if (tag && !tag.includes(":")) head.tags.push(tag);
    }
  }
  return head;
}

/** 顶层键值里的 type / hidden：内核只认这两个键 */
function metaOfEntries(entries) {
  let type;
  let hidden = false;
  for (const [k, v] of entries) {
    const val = v.toLowerCase();
    if (k === "type") {
      if (val) type = val;
    } else if (k === "hidden" && val === "true") {
      hidden = true;
    }
  }
  return { ...(type ? { type } : {}), ...(hidden ? { hidden: true } : {}) };
}

/** 笔记开头的内容 → type / hidden（搜索也用它判断要不要跳过隐藏笔记） */
function noteMetaFromHead(text) {
  return metaOfEntries(noteHeadFromText(text).entries);
}

function noteHeadOf(abs) {
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    return { entries: [], tags: [] };
  }
  const hit = noteHeadCache.get(abs);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.head;
  let head = { entries: [], tags: [] };
  try {
    const fd = fs.openSync(abs, "r");
    try {
      const buf = Buffer.alloc(HEAD_BYTES);
      head = noteHeadFromText(buf.subarray(0, fs.readSync(fd, buf, 0, HEAD_BYTES, 0)).toString("utf8"));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    head = { entries: [], tags: [] };
  }
  noteHeadCache.set(abs, { mtimeMs: st.mtimeMs, size: st.size, head });
  return head;
}

function noteMeta(abs) {
  return metaOfEntries(noteHeadOf(abs).entries);
}

function buildTree(dir, rel) {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  const folders = [], notes = [], assets = [], others = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      folders.push({ name: e.name, path: childRel, kind: "folder", children: buildTree(path.join(dir, e.name), childRel) });
    } else {
      const ext = path.extname(e.name).toLowerCase();
      const kind = ext === ".md" ? "note" : ASSET_EXTS.has(ext) ? "asset" : "other";
      const node = { name: e.name, path: childRel, kind };
      if (kind === "note") {
        const { type, hidden } = noteMeta(path.join(dir, e.name));
        if (type || hidden) node.meta = { ...(type ? { type } : {}), ...(hidden ? { hidden: true } : {}) };
      }
      if (kind === "note") notes.push(node);
      else if (kind === "asset") assets.push(node);
      else others.push(node);
    }
  }
  const byName = (a, b) => a.name.localeCompare(b.name, "zh");
  folders.sort(byName); notes.sort(byName); assets.sort(byName); others.sort(byName);
  return [...folders, ...notes, ...assets, ...others];
}

function sanitizeName(name, { keepExt = true } = {}) {
  let n = String(name).replace(/[\\/:*?"<>|#^\[\]]/g, "").trim();
  if (!keepExt) n = n.replace(/\.(md)?$/i, "");
  return n;
}

function* walkNotes(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) yield* walkNotes(path.join(dir, e.name), childRel);
    else if (e.name.toLowerCase().endsWith(".md")) yield { abs: path.join(dir, e.name), rel: childRel };
  }
}

// web 模式多仓库：注册表持久化到 ROOT/.dev-vaults.json，当前仓库可切换
// （与桌面端语义对齐：清单 .drydock/vault.json 随文件夹走，注册表只记身份与最近打开）
let VAULT = DEFAULT_VAULT;

const readRegistry = () => {
  try {
    return JSON.parse(fs.readFileSync(REGISTRY_FILE, "utf8"));
  } catch {
    return null;
  }
};
const writeRegistry = (reg) => fs.writeFileSync(REGISTRY_FILE, JSON.stringify(reg, null, 2), "utf8");

/** 注册表全量（含默认 devvault；按最近打开倒序，与桌面端 list_vaults 一致） */
function listVaults() {
  const out = new Map();
  const put = (v) => out.set(path.resolve(v.path), { ...v, exists: fs.existsSync(v.path) });
  put({ id: "web-vault", name: path.basename(DEFAULT_VAULT), path: toPosix(DEFAULT_VAULT), lastOpenedAt: 0 });
  for (const v of readRegistry()?.vaults ?? []) put(v);
  return [...out.values()].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
}

/** 注册（或刷新）一条仓库并激活：身份优先 vault 清单，其次注册表旧值，最后新建 */
function upsertAndActivate(p, fallbackName) {
  const abs = path.resolve(p);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error("文件夹不存在");
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(abs, ".drydock", "vault.json"), "utf8"));
  } catch {
    /* 无清单：下面补写 */
  }
  const reg = readRegistry() ?? { vaults: [] };
  const old = reg.vaults.find((v) => path.resolve(v.path) === abs);
  const id = manifest?.id ?? old?.id ?? `wv-${crypto.randomBytes(6).toString("hex")}`;
  const name = manifest?.name ?? fallbackName ?? old?.name ?? path.basename(abs);
  fs.mkdirSync(path.join(abs, ".drydock"), { recursive: true });
  fs.writeFileSync(path.join(abs, ".drydock", "vault.json"), JSON.stringify({ id, name }), "utf8");
  const now = Math.floor(Date.now() / 1000);
  reg.vaults = reg.vaults.filter((v) => path.resolve(v.path) !== abs);
  reg.vaults.push({ id, name, path: toPosix(abs), lastOpenedAt: now });
  writeRegistry(reg);
  VAULT = abs;
  return { id, name, path: toPosix(abs), lastOpenedAt: now, exists: true };
}

// 启动时回到最近打开的仓库（与前端 lastOpened 引导一致，重启 dev-server 不丢上下文）
{
  const last = listVaults().find((v) => v.exists);
  if (last && path.resolve(last.path) !== DEFAULT_VAULT) VAULT = path.resolve(last.path);
}

const handlers = {
  "vault-list": async () => ({ vaults: listVaults(), active: toPosix(VAULT) }),
  "vault-open": async ({ path: p }) => {
    if (!p || typeof p !== "string") throw new Error("缺少路径");
    return upsertAndActivate(p);
  },
  "vault-create": async ({ parent, name }) => {
    const n = sanitizeName(name, { keepExt: false });
    if (!n) throw new Error("仓库名称不能为空");
    const parentP = path.resolve(String(parent || "."));
    if (!fs.existsSync(parentP) || !fs.statSync(parentP).isDirectory()) {
      throw new Error("位置不是有效文件夹");
    }
    // 父目录下已有同名文件夹时自动加序号（不覆盖用户数据），与桌面端一致
    let dir = path.join(parentP, n);
    for (let i = 2; fs.existsSync(dir); i++) dir = path.join(parentP, `${n}-${i}`);
    fs.mkdirSync(dir, { recursive: true });
    return upsertAndActivate(dir, n);
  },
  "vault-remove": async ({ path: p }) => {
    // 仅从注册表移除，不碰磁盘（与桌面端 remove_vault 一致）
    const abs = path.resolve(String(p || ""));
    const reg = readRegistry() ?? { vaults: [] };
    reg.vaults = reg.vaults.filter((v) => path.resolve(v.path) !== abs);
    writeRegistry(reg);
    return null;
  },
  // web 模式自绘选目录弹窗：列出子文件夹（只读，不碰仓库状态）
  "fs-browse": async ({ path: p }) => browseDir(p),
  "tree": async () => buildTree(VAULT, ""),
  "note": async ({ path: rel }) => {
    const abs = resolveInside(rel);
    return { path: toPosix(rel), raw: fs.readFileSync(abs, "utf8") };
  },
  "note-save": async ({ path: rel, raw }) => {
    const abs = resolveInside(rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, raw, "utf8");
  },
  "note-create": async ({ folder, title }) => {
    const name = `${sanitizeName(title, { keepExt: false }) || "未命名笔记"}.md`;
    const dir = folder ? resolveInside(folder) : VAULT;
    fs.mkdirSync(dir, { recursive: true });
    const abs = uniqueAbs(path.join(dir, name));
    // 属性里的日期统一写本地日期的 ISO 写法 "YYYY-MM-DD"（带引号存成字符串），与桌面端一致
    const created = localDate();
    fs.writeFileSync(
      abs,
      `---\ntags: []\ncreated: "${created}"\nupdated: "${created}"\n---\n\n`,
      "utf8"
    );
    return toPosix(path.relative(VAULT, abs));
  },
  "folder-create": async ({ parent, name }) => {
    const n = sanitizeName(name) || "新文件夹";
    const dir = parent ? resolveInside(parent) : VAULT;
    let abs = path.join(dir, n);
    for (let i = 2; fs.existsSync(abs); i++) abs = path.join(dir, `${n}-${i}`);
    fs.mkdirSync(abs, { recursive: true });
    return toPosix(path.relative(VAULT, abs));
  },
  // 把文件/笔记移动到指定文件夹（拖拽用）；撞名自动加序号
  "move": async ({ from, toFolder }) => {
    const abs = resolveInside(from);
    const destDir = toFolder ? resolveInside(toFolder) : VAULT;
    if (!fs.statSync(destDir).isDirectory()) throw new Error("目标不是文件夹");
    fs.mkdirSync(destDir, { recursive: true });
    const target = uniqueAbs(path.join(destDir, path.basename(abs)));
    fs.renameSync(abs, target);
    return toPosix(path.relative(VAULT, target));
  },
  "rename": async ({ from, newName }) => {
    const abs = resolveInside(from);
    const isNote = from.toLowerCase().endsWith(".md");
    let n = sanitizeName(newName, { keepExt: false });
    if (!n) throw new Error("名称不能为空");
    if (isNote) n += ".md";
    let target = path.join(path.dirname(abs), n);
    if (target !== abs && fs.existsSync(target)) {
      // 撞名时自动加序号（与新建一致），保证自动保存不中断
      const ext = path.extname(target);
      const stem = path.basename(target, ext);
      for (let i = 2; i < 1000; i++) {
        const cand = path.join(path.dirname(abs), `${stem}-${i}${ext}`);
        if (!fs.existsSync(cand)) {
          target = cand;
          break;
        }
      }
    }
    fs.renameSync(abs, target);
    return toPosix(path.relative(VAULT, target));
  },
  "delete": async ({ path: rel }) => {
    const abs = resolveInside(rel);
    const trash = path.join(VAULT, ".trash");
    fs.mkdirSync(trash, { recursive: true });
    const stamp = Date.now().toString(36);
    const target = path.join(trash, `${stamp}-${path.basename(abs)}`);
    fs.renameSync(abs, target);
  },
  // 在系统文件管理器中显示文件（与 Rust reveal_path 同语义）
  "reveal": async ({ path: rel }) => {
    const abs = resolveInside(rel);
    if (!fs.existsSync(abs)) throw new Error("文件不存在");
    const opts = { detached: true, stdio: "ignore" };
    if (process.platform === "win32") {
      // explorer 的命令行非标准解析：须原样传 /select,"路径"，禁止 Node 的默认加引号
      spawn("explorer", [`/select,"${abs}"`], { ...opts, windowsVerbatimArguments: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", ["-R", abs], opts).unref();
    } else {
      spawn("xdg-open", [path.dirname(abs)], opts).unref();
    }
  },
  "search": async ({ q }) => {
    const needle = q.toLowerCase();
    const hits = [];
    for (const { abs, rel } of walkNotes(VAULT, "")) {
      let text = "";
      try {
        text = fs.readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      // 属性里写了 hidden 的笔记不进搜索结果（与文件树的显隐规则同源）
      if (noteMetaFromHead(text).hidden) continue;
      const idx = text.toLowerCase().indexOf(needle);
      const title = path.basename(rel, ".md");
      if (idx === -1 && !title.toLowerCase().includes(needle)) continue;
      let snippet = "";
      if (idx !== -1) {
        snippet = text
          .slice(Math.max(0, idx - 40), idx + 60)
          .replace(/\s+/g, " ")
          .trim();
      }
      hits.push({ path: rel, title, snippet });
      if (hits.length >= 50) break;
    }
    return hits;
  },
  "frontmatter-index": async () => {
    // 全库（不含隐藏笔记）的属性索引：属性名 / 标签 → 用到的笔记数。属性面板的两个下拉共用
    const keys = {};
    const tags = {};
    for (const { abs } of walkNotes(VAULT, "")) {
      const head = noteHeadOf(abs);
      if (metaOfEntries(head.entries).hidden) continue;
      for (const k of new Set(head.entries.map(([k]) => k))) keys[k] = (keys[k] ?? 0) + 1;
      for (const t of new Set(head.tags)) tags[t] = (tags[t] ?? 0) + 1;
    }
    return { keys, tags };
  },
  "scene": async ({ path: rel }) => {
    try {
      return fs.readFileSync(resolveInside(rel), "utf8");
    } catch {
      // 空画板（新建）或引用的文件已被删：返回空场景，进入后重画会保存回原路径自愈
      return JSON.stringify({ type: "excalidraw", version: 2, source: "drydock", elements: [] });
    }
  },
  "scene-save": async ({ name, sceneJson, pngBase64, folder }) => {
    const dir = folder ? resolveInside(folder) : path.join(VAULT, "attachments");
    fs.mkdirSync(dir, { recursive: true });
    let sceneAbs;
    if (name) {
      sceneAbs = resolveInside(name.endsWith(".excalidraw") ? name : `${name}.excalidraw`);
    } else {
      sceneAbs = uniqueAbs(path.join(dir, `drawing-${Date.now().toString(36)}.excalidraw`));
    }
    fs.writeFileSync(sceneAbs, sceneJson, "utf8");
    let pngPath = null;
    if (pngBase64) {
      const pngAbs = sceneAbs.replace(/\.excalidraw$/, ".png");
      fs.writeFileSync(pngAbs, Buffer.from(pngBase64, "base64"));
      pngPath = toPosix(path.relative(VAULT, pngAbs));
    }
    return { scenePath: toPosix(path.relative(VAULT, sceneAbs)), pngPath };
  },
  // 新建空白白板（Obsidian 式 canvas JSON）；folder 为空 = vault 根；name 可选
  "canvas-create": async ({ folder, name }) => {
    const dir = folder ? resolveInside(folder) : VAULT;
    fs.mkdirSync(dir, { recursive: true });
    const sanitize = (s) => String(s).replace(/[\\/:*?"<>|#^\[\]]/g, "").trim();
    let fileName;
    if (name && sanitize(name)) {
      fileName = sanitize(name);
      if (!fileName.toLowerCase().endsWith(".canvas")) fileName += ".canvas";
    } else {
      fileName = `canvas-${Date.now().toString(36)}.canvas`;
    }
    const abs = uniqueAbs(path.join(dir, fileName));
    fs.writeFileSync(abs, '{"nodes":[],"edges":[]}', "utf8");
    return toPosix(path.relative(VAULT, abs));
  },
  "asset-save": async ({ name, base64 }) => {
    const dir = path.join(VAULT, "attachments");
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(name).toLowerCase();
    const base = sanitizeName(path.basename(name, ext)).slice(0, 40) || "asset";
    const abs = uniqueAbs(path.join(dir, base + (ASSET_EXTS.has(ext) ? ext : ".png")));
    fs.writeFileSync(abs, Buffer.from(base64, "base64"));
    return { path: toPosix(path.relative(VAULT, abs)) };
  },
  // OS 拖放导入：落指定文件夹、保留原扩展名（与 asset-save 的"强转 png"语义不同）
  "import-file": async ({ folder, name, base64 }) => {
    const dir = folder ? resolveInside(folder) : VAULT;
    fs.mkdirSync(dir, { recursive: true });
    const extMatch = /\.([A-Za-z0-9]{1,10})$/.exec(String(name));
    const ext = extMatch ? extMatch[1].toLowerCase() : "";
    const stem = sanitizeName(path.basename(String(name), extMatch ? extMatch[0] : "")).slice(0, 80) || "导入文件";
    const abs = uniqueAbs(path.join(dir, stem + (ext ? `.${ext}` : "")));
    fs.writeFileSync(abs, Buffer.from(base64, "base64"));
    return toPosix(path.relative(VAULT, abs));
  },
  "asset": async ({ path: rel }) => {
    const abs = resolveInside(rel);
    const ext = path.extname(abs).toLowerCase();
    return {
      base64: fs.readFileSync(abs).toString("base64"),
      mime: MIME[ext] || "application/octet-stream",
    };
  },
  // 粘贴进来的外链图落本地：后端去下，规则与桌面端 fetch_remote_image 一致（见 remote-image.mjs）
  "remote-image": async ({ url }) => fetchRemoteImage(url),
  "health": async () => "ok",
};

const server = http.createServer(async (req, res) => {
  // CORS 只放行本机开发页面（vite 的 localhost/127.0.0.1 任意端口）。
  // 此前的 "*" 把这套能读写磁盘仓库的 API 开给了浏览器里任何网页。
  const origin = req.headers.origin;
  if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "origin not allowed" }));
    return;
  }
  res.setHeader("Access-Control-Allow-Origin", origin || "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(204).end();
    return;
  }
  const url = new URL(req.url, "http://x");
  const key = url.pathname.replace(/^\/api\//, "");
  const handler = handlers[key];
  if (!handler) {
    res.writeHead(404).end(JSON.stringify({ error: "unknown api" }));
    return;
  }
  try {
    let args = null;
    if (req.method === "POST") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      args = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    } else {
      args = Object.fromEntries(url.searchParams);
    }
    const result = await handler(args || {});
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(result ?? null));
  } catch (e) {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: String(e?.message || e) }));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[dev-server] vault = ${VAULT}`);
  console.log(`[dev-server] http://127.0.0.1:${PORT}/api/health`);
});
