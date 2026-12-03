# Plan

> **2026-12-03 主线调整**：产品定向改为"个人记录库 + 进度看板 + 聊天面板"（Drydock 不做 agent 循环；pi 经 RPC 模式接入）。
> 下面的 P0 / M1–M3 降级为 **backlog**（不是否决，是不急），不再阻塞主线；M0 及之前的结果不受影响。
> 新主线的需求清单与验收在产品日记 `产品TODO.md` 第一节（产品向内容不进仓库，见 `AGENTS.md` 文档地图）；
> 第一个施工任务是聊天面板（R1），开工时在这里重写本轮的目标 / 约束 / 方案 / Tasks。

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
> 2026-12-03：以下 P0 / M1–M3 已降级为 backlog，见顶部说明。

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
