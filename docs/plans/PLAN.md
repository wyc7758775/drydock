# Plan

## 轮次 2026-12-07：插件系统（插件化 M1）· 当务之急第一刀

### 目标

让 Drydock 有一个真的能插东西的内核：插件只认桥接层，入口从注册表渲染，边界由 lint 机器守。
对应产品日记 `产品TODO.md` 第一节 M1.1–M1.4；口径 `docs/plugin-architecture.md`（7.1 节是实际契约）。

### 约束

- 本人 12-07 拍板的顺序：插件系统 → 同步插件 → 任务看板；第一个插件是同步插件（不在本轮）。
- M2（`Tab.content`）继续冻结；内置功能一个都不搬（新功能先吃狗粮，老功能后搬家）。
- 范围按 M0 PRD「下一步」：`src/kernel/` + 组合根搬出 `domain/` + lint 闸门扩到 domain → application。
- 事件契约只加不改。本轮成果在分支 `feat/plugin-kernel-m1` 上（2026-12-08 推到远程），main 未合，等本人点头。

### 方案

| 取舍 | 选择 | 没选的两条路 |
| --- | --- | --- |
| 闸门实现 | ESLint 内置 `no-restricted-imports`（分组 + 正则白名单） | 装 `eslint-plugin-import`（多一套依赖）；继续靠人肉 |
| 插件配置存放 | 并进偏好 `plugins.<id>`（走现有持久化与事件） | 另开一个 localStorage key（第二份事实）；单独的配置文件 |
| 插件生命周期 | 跟仓库会话走（开仓库激活，换仓库逆序释放） | 应用级常驻（插件拿不到仓库上下文）；随 React 树挂载（StrictMode 会重复激活） |
| 验收手段 | Node 冒烟测试（假后端）+ web 模式浏览器烟测 | 只靠浏览器（慢，且本机截图通道不稳） |

### Tasks

- [x] K1 契约 `src/kernel/api.ts`（`HOST_API = 1`；manifest / vault / notes / assets / files / directory / events / workspace / settings / i18n / log / ui）· evidence: typecheck 0；插件目录只 import 它（lint 闸门）
- [x] K2 宿主与注册表：`plugin-host`（注册 / 启停 / 崩溃隔离 / 逆序释放）、`registry`、`registries`、`bridge` · evidence: `npm run check:kernel` → 53 条断言；抓出并修掉 2 个 bug（激活途中被停用后迟到的登记泄漏；同 id 顶替后被顶替者的释放函数误删顶替者）
- [x] K3 组合根上移：`createDomain` → `kernel/composition.ts`，React 绑定 → `kernel/domain-ctx.tsx`，`domain/provider.tsx` 删除，15 个文件的 import 改指向 `kernel` · evidence: `grep -rn "domain/provider" src` → 0；`src/domain` 对 backend / application / kernel 只剩 `import type`
- [x] K4 领域层去 IO：`NoteDirectory.init(loadTree)`，读树函数由调用方注入 · evidence: lint 的 domain 闸门通过
- [x] K5 事件与偏好扩字段：`PluginEvent`（`plugin:<id>:<name>`，`EventBus.onPlugin / emitPlugin`）；偏好新增 `plugins` 表（进领域时校验可往返 JSON）· evidence: check:kernel 第 1 组（自有事件被另一个插件收到）、第 8 组（配置校验）
- [x] U1 入口注册表接进界面：设置分区（`SettingsModal`）/ 侧栏页签与底栏按钮（`Sidebar`）/ 标题栏右端按钮（`PaneTabs`）+ 设置里的「插件」管理页 · evidence: web 模式烟测——样例插件的入口全部出现；停用后全部消失、选中的页签退回文件页；启用后恢复
- [x] U2 崩溃隔离 `PluginBoundary`（单插件界面 throw 不拖垮宿主）· evidence: 样例面板点「让这个面板崩一次」→ 只显示兜底文案，设置窗口其余分区照常可切
- [x] S1 开发期样例插件 `src/plugins/dev-sample`（生产构建不注册）· evidence: `grep -l "dev-sample" dist/assets/*.js` → 无命中
- [x] G1 lint 分层闸门（内核 / 插件 / 领域 / 界面四组）· evidence: 注入 9 处违规 → 9 errors；撤掉 → 0 errors / 79 warnings（与基线相同）
- [x] G2 i18n 门禁扩展到插件词典 · evidence: 注入 `t("crashTypo")` 与删掉 en 的 `crash` → 各报 1 处；还原 → ✓ 407 key + 1 份插件词典
- [x] G3 第四道门禁 `check:kernel` 进 package.json 与 `check.yml`；`esbuild` 声明为 devDependency · evidence: `npm run check:kernel` ✓；lockfile 记 esbuild 0.25.12
- [x] R1 全量回归 · evidence: typecheck 0；lint 0 error / 79 warning；check:i18n ✓；check:theme ✓；vite build ✓

### 验收

- `npm run typecheck && npm run lint && npm run check:i18n && npm run check:theme && npm run check:kernel && npm run build`
- `grep -rniE "dev-sample|devSample|builtinPlugins" src/kernel | wc -l` → 0（内核不认识任何插件）

### 风险

- 回滚：main 仍在 df6d67f，没并入之前删掉分支 `feat/plugin-kernel-m1` 即可；并入之后用 `git revert`。
- 偏好里新增 `plugins` 字段：旧数据没有它 → 归一化为空表；回滚到旧版后这个多出来的字段会被旧版 `normalize` 丢弃。
- 插件住在 webview 里，关窗即停。同步插件若要后台常驻，需要另做无头宿主（产品日记 12-03 盘点第 4 节已记）。
- 本机浏览器烟测的截图通道不可用（面板不在前台时不出图），布局改用量取尺寸核对。
  测试时把开发注册表指向 devvault、测完还原，真实仓库没有被触碰。

---

# 归档：2026-12-03 轮（改名 / 品牌 / 窗口 / 复制路径 / 写权收口 / 文档地图）

## 目标

（一句话：这次要解决什么）

## 约束

- （不能动的东西 / 必须遵守的既有规则）

## 方案

（关键取舍，以及为什么不选另外两条路）

## Tasks

> 分组：R 改名 · K 图标/品牌 · W 窗口/标识 · C 复制路径 · P/M 插件化 · DOC 文档地图/产品日记

- [x] R1 前端源码内部标识全量改名 · evidence: sed 全量替换 38 个文件；grep -rn -i -E "noteshare|note-share" src src-tauri/src → 0 行；typecheck exit 0
- [x] R2 Tauri 配置改名 · evidence: productName=Drydock、identifier=com.yoran.drydock、window title、updater endpoints → github.com/wyc7758775/drydock
- [x] R3 磁盘清单目录 .noteshare → .drydock · evidence: lib.rs vault.join(".drydock")；dev-server.mjs 同步；cargo check exit=0
- [x] R4 包名改名 · evidence: package.json/Cargo.toml name=drydock + [lib] drydock_lib；产物 drydock.exe
- [x] R5 可见文案改名 · evidence: index.html / VaultSwitcher / README / AGENTS.md 均已是 Drydock
- [x] R6 发布与脚本链路改名 · evidence: release.yml / 启动.bat / start-*.cmd / server / docker-compose
- [x] R7 残留扫描门禁 · evidence: grep -rn -i -E "noteshare|note_share|note-share" → wc -l = 0
- [x] R8 改名后回归全绿 · evidence: check:i18n ✓392；check:theme ✓；typecheck 0；lint 79 warnings 0 errors；vite build ✓；cargo check 0；tauri build ✓
- [x] R9 GitHub 仓库改名 note-share → drydock + remote 改写 · evidence: curl PATCH API → HTTP 200 full_name=wyc7758775/drydock；remote 已改写；旧 URL 301 → 新 URL 200
- [~] R10 本地目录重命名（守护进程等待 pi 退出） · evidence: 已杀 tauri dev/vite/esbuild/drydock.exe；pi 自身 cwd 占用无法重命名；后台守护进程每 3s 重试、上限 30 分钟，pi 退出即改名并写 %TEMP%\drydock-rename.log
- [x] K1 应用图标：直接使用提供的 船舶.svg · evidence: assets/brand/drydock-icon.svg = 用户提供的 船舶.svg（原封不动）；public/favicon.svg 同步
- [x] K2 图标生成走 tauri icon，删除 make-icons.mjs · evidence: package.json "icons": "tauri icon assets/brand/drydock-icon.svg"；rm scripts/make-icons.mjs；icns/ico/Square*/android/ios 全套重生
- [x] K3 图标多尺寸目检 + exe 内嵌图标验证 · evidence: tauri build --no-bundle → drydock.exe；PowerShell ExtractAssociatedIcon 抽 exe 内嵌图标 → 已目检为船图标；16/32/512 逐档看过
- [x] K4 品牌文档 docs/branding.md · evidence: docs/branding.md：名字由来、图标来源与授权风险提示、三色表、小尺寸说明、生成与目检清单、改名范围与回滚
- [x] W1 皮卡丘图标全局替换为 DrydockMark（含删除 PikachuLogo 组件） · evidence: grep -rn "Pikachu|皮卡丘" src/ index.html README.md AGENTS.md docs/ → 0 行；icons.tsx 删除 PikachuLogo；App.tsx 启动屏 72px、EmptyState 104px 改用 DrydockMark；typecheck exit 0；lint 79 warnings 0 errors
- [x] W2 窗口尺寸记忆：拖拽后落盘，下次打开恢复 · evidence: backend/window-size.ts：readSaved/writeSaved/trackMainWindowSize（400ms 防抖、最大化不覆盖、clamp、picker 不记录）。CDP 实测 1000x700 → saved={w:986,h:692}；最大化不变；冷启动恢复 1001x701（inner 986x692）
- [x] C1 新增 vault 绝对路径拼接 helper + 中英词条 copyRelativePath/copyAbsolutePath · evidence: src/lib/files.ts joinVaultPath（去根尾分隔符、rel 统一正斜杠）；node 实测 D:\notes + a/b.md → D:\notes\a\b.md，/Users/me/notes 同；check:i18n ✓394
- [x] C2 目录树全部行类型右键菜单接入复制相对/绝对路径，vaultRoot 贯穿递归树 · evidence: FileTree 7 处菜单全部接 pathMenuItems，grep 计数 7；vaultRoot 由 Sidebar.currentVault.path 贯穿；typecheck exit 0
- [x] C3 回归验证：i18n/typecheck/lint/build + helper 实测 + 浏览器右键菜单烟测 · evidence: check:i18n ✓394；typecheck 0；lint 0 errors/79 warnings；vite build ✓；CDP 烟测 rel/abs 路径正确，输出 UI_SMOKE_OK
- [ ] P0 插件化：拍板三个边界决策（D1 三权分立 / M3 首个插件选型 / M2 是否折中）
- [x] M0 插件化：写权收口，UI 直写 backend 全部改走 notes.saveContent / assets.* / files.*，补齐领域事件 + lint 闸门 · evidence: 直写点 14 → 0（grep backend.(writeNote|renamePath|deletePath|createFolder|saveScene|saveAsset) src/components src/outline → 0 行）；新增 asset-service.ts / folder-service.ts + 4 事件（folderCreated/Renamed/Trashed、assetTrashed）；OutlineStore 改为注入 writer；App 订阅 10 种事件 + refreshTree 16ms 合并；lint 闸门注入测试 2 errors → 撤掉 0 errors/79 warnings；无头 Chrome 端到端：文件夹改名后编辑不断、自动保存写入新路径（旧目录没复活）、![[旧路径]] 引用自动改写；typecheck 0 / build ✓ / i18n ✓394 / theme ✓；详见产品日记 PRD-写权收口.md
- [ ] M1 插件化：建 src/kernel 骨架（plugin-host + api + 空注册表）+ eslint import/no-restricted-paths 闸门
- [ ] M2 插件化：Tab.path → Tab.content{kind,ref}，PaneView if/else 链换 registerView + 强制 fallback
- [ ] M3 插件化：首个真插件 agent-workflow（codex）workflows.register + proc.spawn + 流式输出
- [x] DOC1 建产品日记 TODO 权威文档 产品TODO.md（现状/插件化/闭环/待讨论/已完成/索引） · evidence: ls "D:/ProgramData/NoteShare/note-share产品日记/" → 产品TODO.md 6081B（另有 产品方向与架构.md / 标签页设计草图.md）；grep -n "^## " 产品TODO.md → 7 节；任务计数 grep -c "^- \[x\]" = 20、"^- \[ \]" = 14
- [x] DOC2 AGENTS.md 增加文档地图 + 产品日记约定（新增功能登记、完成打勾、AI 产出落该目录），并修掉幽灵 MEMORY.md 引用 · evidence: grep -n "^## " AGENTS.md → 「文档地图」（6-22 行）与「产品日记协议」（23-36 行）已插入；grep -rn "MEMORY.md" AGENTS.md docs/ README.md → 0 处幽灵引用（仅 PLAN.md 本任务行）；文档地图里的 docs/* 路径 node 存在性检查 passed
- [x] DOC3 docs/plugin-architecture.md 里《note-share 产品方向与架构》补成带绝对路径的引用 · evidence: sed -n '5,7p' docs/plugin-architecture.md → 关联行已指向 D:/ProgramData/NoteShare/note-share产品日记/note-share产品方向与架构.md 与 产品TODO.md
- [x] DOC4 M0 收尾：写产品日记 PRD-写权收口.md，并在产品TODO.md 勾掉 M0 · evidence: 产品日记新增 PRD-写权收口.md（背景/方案/改动清单/验收证据/遗留 5 条）；产品TODO.md 的 M0 改 [x] 并附 evidence，文档索引补 PRD 行；ls 该目录 → 4 个文件

## 验收

- （可执行的验证命令，以及期望结果）

## 风险

- （回滚方式 / 可能出问题的地方）
