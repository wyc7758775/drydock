# Plan

## 轮次 2026-12-14：图片路径桌面端补齐（右键粘贴权限 + 白板选图 + 桌面实测）

### 目标

本人对上一轮列的遗留回「做啊」。三件事：桌面端放行读剪贴板（右键菜单「粘贴」没反应的根因）、白板「选图片」走和粘贴同一条路并配失败提示、
在真实桌面窗口里把 Ctrl+V 补验。实测中又查出上一轮一个漏网的 bug 和一处原有的 Esc 问题，一并修掉。
产品口径（根因更正、验收表、默认值、遗留）在产品日记 `PRD-图片粘贴导入.md` 第六节与 `产品TODO.md` 的 W5.9，
工程约束在 `AGENTS.md`「图片导入约定」「桌面端权限」。没有新增领域事件，没有动内核契约。

### Tasks

- [x] T11 桌面基线（改之前的代码）：独立应用身份的桌面实例里真实 Ctrl+V 位图 → 图进笔记、落盘；右键「粘贴」→ 读取请求一直挂着（`read()` / `readText()` 3 秒都没有结果，不是被拒绝） · evidence: `.zcode/tmp/img-desk-menu-paste-before.png`；基线脚本输出见 PRD 第六节表 1–2
- [x] T12 Rust `lib.rs`：权限回调改名 `grant_webview_permissions`，放行 `CLIPBOARD_READ` 且只给与顶层页面同源的请求方（`same_origin`，字符串用 webview2-com 的 `take_pwstr` 取并释放）；单测 `clipboard_permission_only_same_origin` · evidence: `cargo test --lib` 10 passed；桌面实测右键「粘贴」400 毫秒内出图（位图）、纯文本照贴；`getUserMedia` 仍立即返回
- [x] T13 前端 `Editor.tsx`：右键「粘贴」抽成 `pasteFromClipboard`，配看门狗 `CLIPBOARD_READ_TIMEOUT = 2000`，读取挂起或明确被拒 → 提示条「读不到剪贴板，请直接按 Ctrl+V 粘贴」，结果晚到照常贴；`i18n.tsx` 加 `clipboardReadFail` · evidence: 权限未放行时桌面实测约 2 秒出提示；`check:i18n` ✓ 451 key
- [x] T14 白板选图 `CanvasPanel.tsx`：`upload` 改走 `assets.importImage`，失败提示 `.cv-picker-fail` 放在滚动区之外（搜索框下方），重新选文件时先收起；「Esc 逐级退出」不再把选择器的搜索框当成卡片编辑（图片、笔记两个选择器都受益） · evidence: 两块白板各走一遍——bmp 落成 PNG、png 原样保留、`fake.png` 连续两次被拦且提示在框内可见、一次 Esc 关掉选择器、重开无残留提示、再选好文件照常成功；笔记选择器 Esc 同样一次关掉；浅色 / 深色 / 纸张三张截图（`.zcode/tmp/img-desk-wb-fail-*.png`）
- [x] T15 修上一轮的 bug `lib/imageBlob.ts`：`normalizeImage` 在文件头认不出时不再让声明的 MIME 类型走「原样保留」，声明类型只用来决定「交给解码试试」；新增 `scripts/image-blob.test.mjs`（esbuild 打包后在 Node 里跑，解码用桩）与 `npm run test:image-blob`，CI 的单元测试步骤改成同时跑两个文件 · evidence: 注入测试——把旧逻辑放回去，「自称图片…不许原样放行」那条报 `Missing expected rejection`，还原后 4 条全绿且文件哈希一致；桌面实测 `fake.png` 在白板和编辑器都被拦下、不落盘
- [x] T16 `asset-service.ts`：「没信息量的文件名」收窄为 `image` / `img` / `download` / 纯数字（上一轮实现把 `photo`、`screenshot`、`截图` 也算进去，和说好的「有名字沿用」不一致） · evidence: 白板选 `photo.bmp` → `attachments/photo.png`（收窄前是 `image-<时间>.png`）；剪贴板位图仍是 `image-<时间>.png`
- [x] T17 门禁（最终代码） · evidence: `npm run typecheck` 0；`npm run lint` 0 error（79 warnings = 基线）；`check:i18n` ✓ 451 key + 1 插件词典；`check:theme` ✓；`check:kernel` ✓ 116 条；`node --test scripts/remote-image.test.mjs scripts/image-blob.test.mjs` ✓ 6 条；`npx vite build` ✓；`cargo test --lib` 10 passed
- [ ] T18 并入 `main` —— 代码已提交并推到远程分支 `feat/plugin-kernel-m1`（2026-12-14，W5.7、M1.5、W5.8、W5.9 在同一个提交里）；并入 `main` 等本人发话

### 遗留

- 看门狗提示只在 Windows 上验过；macOS 上如果系统询问框点了「允许」才返回，提示会先出现再消失。
- 桌面实测用的脚本在 `.zcode/tmp/desk-*.mjs`（不进 git），环境做法记在 PRD 第五节「桌面实例」。
- 内网拦截只认主机名字面量；导入期间切走笔记会留下没人引用的附件（沿用上一轮）。

---

## 轮次 2026-12-13：图片粘贴导入 + 拖放提示层卡死

### 目标

本人两条：小红书复制的图 Ctrl+V 没进笔记；点图片会弹出一个关不掉的「松开…」层。
根因两个：剪贴板里的纯位图此前没有任何代码处理；拖放提示层被应用内拖图片触发之后收不到结束事件。
产品口径（根因、验收表、默认值、遗留）在产品日记 `产品TODO.md` 的 W5.8 与 `PRD-图片粘贴导入.md`，
工程约束在 `AGENTS.md`「图片导入约定」。这一轮没有新增领域事件，也没有动内核契约。

### Tasks

- [x] T1 后端契约 `backend.fetchRemoteImage(url)` → `{ base64, mime }`，桌面与开发后端各一份、同一套规则：Rust 命令 `fetch_remote_image`（阻塞下载放线程池、显式关掉自动跟随重定向、逐跳校验）；`scripts/remote-image.mjs` + dev-server 端点 `remote-image`。只放行公网 http/https，25 MB / 20 秒 / 5 跳 · evidence: `cargo test --lib` 9 passed（新增 `remote_url_only_public_http`、`download_remote_image_rules`），`--ignored` 的真实公网下载 1 条通过；`npm run test:remote-image` 2 条
- [x] T2 应用层 `asset-service`：`importImage(blob, name)`（`lib/imageBlob.ts` 按文件头认格式，bmp / ico / avif 转 PNG，不是图片就抛错）、`localizeImage(url)`（同地址并发只下载一次）；`lib/stamp.ts` 给没信息量的文件名配时间戳 · evidence: 隔离仓库里位图落 `attachments/image-20261213-HHmmss.png`，ico / bmp 落盘后文件头是 PNG、后缀 `.png`
- [x] T3 编辑器 `Editor.tsx` + 新 `components/imagePaste.ts`：`handlePaste` 认出图片文件并排队导入；滚动区 `onDrop` 按坐标落到插入点；右键菜单「粘贴」支持图片；`insertImage` + `caretAfterNode` 把光标放到图后面；失败提示条（重试 / 关闭） · evidence: PRD 第二节验收表 1–4、9–11、16、18
- [x] T4 网页内容里的图片：`transformPastedHTML` 给外链 / 内联图打「待导入」标记（懒加载的 `data-src` 提前），图片节点加 `pending` 属性，节点视图调 `localizeImage` 后由 `settlePending` 换成库内路径；导入中 / 加载中 / 加载失败三种占位 · evidence: PRD 验收表 5–8、17、19
- [x] T5 拖放提示层 `DropImport.tsx`：应用内拖图片整段忽略；`dragend` / `drop` 在 window 捕获阶段复位；2 秒没有新的拖动事件自动收起；图片节点视图在捕获阶段取消 `dragstart`，`ImageViewer` 的大图 `draggable={false}` · evidence: PRD 验收表 12–15
- [x] T6 文案与样式：`i18n.tsx` 加 3 个词条；`styles.css` 加 `.img-ph*` 与主题变量 `--danger`（亮暗各一） · evidence: `check:i18n` ✓ 450 key；`check:theme` ✓
- [x] T7 `remote-image` 测试接进 CI（`.github/workflows/check.yml` 的 review 作业），照例做注入测试 · evidence: 去掉内网拦截那半句 → `node --test scripts/remote-image.test.mjs` 两条全红；还原后两条全绿，`cmp` 与备份逐字节一致
- [x] T8 文档：`AGENTS.md`（分层现状里的 asset-service、「图片导入约定」、配套门禁）、本文件；产品日记的 PRD 与 TODO 打勾 · evidence: 三处已改
- [x] T9 门禁（在最终代码上重跑） · evidence: `npm run typecheck` 0；`npm run lint` 0 error（79 warnings = 基线）；`check:i18n` ✓ 450 key + 1 插件词典；`check:theme` ✓；`check:kernel` ✓ 116 条；`test:remote-image` ✓ 2 条；`npx vite build` ✓；`cargo test --lib` 9 passed
- [ ] T10 并入 `main` —— 代码已在 2026-12-14 的提交里推到远程分支 `feat/plugin-kernel-m1`；并入 `main` 等本人发话

### 遗留

- ~~没有在真实桌面窗口里按过 Ctrl+V~~（2026-12-14 已在真实桌面窗口里验过，见上一轮 T11–T13）当时只有浏览器模式端到端、Rust 单测和一次真实公网下载。
- ~~右键菜单「粘贴」依赖 `navigator.clipboard.read()` 的读取权限，桌面端可能静默无效~~（2026-12-14 已修，见上一轮 T12–T13）实测根因是请求一直挂着，不是被拒绝。
- ~~白板里「选图片」的上传仍走 `assets.saveImage`~~（2026-12-14 已改走 `importImage` 并配失败提示，见上一轮 T14）。
- 内网拦截只认主机名字面量，域名解析后才落到内网的拦不住。
- 导入期间切走笔记或关栏：文件已进附件但不插入，留下一个没人引用的附件。

---

## 轮次 2026-12-13：删样板插件 + 侧栏的主区视图入口带名字

### 目标

本人三条：左下角的插件入口删掉（图标后面还跟着一个「0」）；所有测试用的样板插件全部删除；
分不清侧栏顶部哪个是 Linear、哪个是 Workflowy。产品口径在产品日记 `产品TODO.md` 的 M1.5 与 `PRD-插件系统内核.md`。

### Tasks

- [x] V1 删除 `src/plugins/dev-sample/`，清单只剩 `task-board`（开发构建与生产构建同一个清单） · evidence: `ls src/plugins` → `index.ts` + `task-board/`；`grep -rn "dev-sample\|devSample" src scripts eslint.config.js` → 0；`vite build` 后 `grep -l "dev-sample" dist/assets/*.js` → 无；`check:i18n` → 插件词典 1 份
- [x] V2 侧栏顶部：主区视图入口从那一条带里挪到带的下方，图标 + 名字（`Workflowy` / `任务看板`）。原因：提示气泡早已按需求全局去掉，带里只剩三个没名字的图标 · evidence: 隔离 `devvault` 真实鼠标：点两行各开对应标签、激活态跟着走；从搜索按钮 Tab 三下到「任务看板」按回车能开；设置里停用看板插件 → 这一行动态消失、启用 → 回来；浅色 / 深色 / 纸张三张截图逐张看过
- [x] V3 左下角没有插件入口、设置里没有样板插件 · evidence: `.vault-bar button` 只剩仓库菜单与设置齿轮；设置「插件」页只列「需求任务看板 · task-board · 0.2.0 · 运行中」，页内搜不到「样例」「dev-sample」
- [x] V4 文档同步：`AGENTS.md`（插件层只放正式插件、底栏不给插件放按钮）、`docs/plugin-architecture.md`（插件层现状） · evidence: 两处已改
- [x] V5 门禁 · evidence: `npm run typecheck` 0；`npm run lint` 0 error（79 warnings = 基线）；`check:i18n` ✓ 447 key + 1 插件词典；`check:theme` ✓；`check:kernel` ✓ 116 条；`npx vite build` ✓
- [ ] V6 并入 `main` —— 代码已在 2026-12-14 的提交里推到远程分支 `feat/plugin-kernel-m1`；并入 `main` 等本人发话

### 遗留

- `ui.registerButton` 的两个落点（`sidebar-bottom`、`title-right`）还在契约里，没有删，只是现在没有插件使用；本人明确不要底栏上出现插件入口，以后要用先问。
- 只在浏览器模式验过，没在打包后的桌面应用里点。

---

## 轮次 2026-12-12：属性面板视觉重做（本人：「毫无审美」）

### 目标

属性面板并进 `main` 之后本人评价「毫无审美」。没有点名哪里，按时间点当作属性面板处理：沿用本人认可过的看板抽屉的视觉语言整块重做，
再把每个交互用真实鼠标键盘走一遍、三套主题逐个状态看截图。产品侧的取舍、对比图说明和完整证据在产品日记
`PRD-笔记属性与类型.md` 第八节与 5.5、`产品TODO.md` 的 W5.7。这一轮没有改分层、事件和内核契约。

### Tasks

- [x] Q1 面板与属性行：`styles.css` 的 `.props-*` 整块重写（浮起的圆角卡片 + 遮罩 + 进出场动效；头部「属性 / 文件名 / 表单-源码分段开关 / ×」；行去横线，幽灵输入框，「⋯」悬停才出现） · evidence: `check:theme` ✓（只用既有变量）；浅色 / 深色 / 纸张各 5 个状态截图逐张看过
- [x] Q2 值组件换样子：拨杆开关、整行可点的日期触发器、悬停才出 × 的标签块、收起成摘要的数组 / 对象（行下展开）、「添加属性」幽灵按钮（点开「名字 | 值 | ＋」）、源码模式圆角框 + 取消 / 保存 + 报错条 + 「已保存」提示 · evidence: 隔离 `devvault` 真实鼠标键盘 20 组，见 PRD 5.5
- [x] Q3 日期组件中文化：`WfDatePicker` 加可选的 `labels`（不传是英文，Home 大纲行为不变）；`i18n.tsx` 加 13 个键 · evidence: `check:i18n` ✓ 447 key + 2 插件词典；组件里敲 `今天` 回车 → 磁盘 `"2026-12-12"`
- [x] Q4 回归查出并修掉的 11 处：日期组件点开后拿不到焦点（`visibility: hidden` 里的 `autoFocus` 无效）；在组件里回车选完又被点开（浏览器按回车的默认行为点了刚拿到焦点的按钮 → 输入框里回车 `preventDefault`）；下拉盖住输入框（`FloatBox` 从存矩形改成认锚点元素、每次渲染重量）；标签折行时键名和「⋯」错位；清单没画出来时 Esc 要多按一次；属性名清单把「回车新建」排在第一项；标签篇数滞后（`property-service` 落盘后作废共用的索引，标签写完再拉一次）；提示条被旧计时器收走；源码没保存时按 Esc 丢草稿；源码框与保存 / 取消之后的焦点；取消不清报错 · evidence: 每一处修后单独重测，见 PRD 5.5 的表
- [x] Q5 门禁 · evidence: `npm run typecheck` 0；`npm run lint` 0 error（79 warnings = 基线）；`check:i18n` ✓ 447 key + 2 插件词典；`check:theme` ✓；`check:kernel` ✓ 116 条；`npx vite build` ✓（没动 Rust，`cargo` 没重跑）
- [ ] Q6 并入 `main` —— 代码已在 2026-12-14 的提交里推到远程分支 `feat/plugin-kernel-m1`；并入 `main` 等本人发话

### 遗留

- 只在浏览器模式（web 后端）里验过，没在打包后的桌面应用里点。
- 添加属性那一行的日历按钮点开后焦点留在名字框，想在组件里敲日期要先点它的输入框。
- 面板滚动时浮层跟着走：代码里监听了滚动，驱动的工具没有滚轮指令，没有自动化验证。
- 浏览器通道（IAB）当时连不上，这一轮是用自己起的无头 Chrome 经调试协议测的；临时驱动脚本测完已删，下次要重新写（做法记在 PRD 第七节）。

---

## 轮次 2026-12-11：笔记属性原子化 + 隐藏 + Linear 不开笔记不露属性 + 属性面板三组件

### 目标

本人提三条 + 看实测后追加四条：有编辑文件属性的入口；`type` 与「是否隐藏」做成任何插件都能用的内核数据、Linear 的笔记和文件夹都不展示；
Linear 里任何地方都不要打开笔记的入口、也不露属性；属性名用「下拉选择 + 自动添加」；时间用日期组件、存人看得懂的 ISO 日期；`tags` 用多选下拉。
对应产品日记 `产品TODO.md` 的 W5.2–W5.6、`PRD-笔记属性与类型.md`、`PRD-需求任务看板.md` 第九节。边界纪律见 `AGENTS.md`「笔记属性约定」。

### Tasks

- [x] P1 `src/lib/frontmatter.ts`：frontmatter 全项目唯一实现（无损写回从看板插件搬来）；`isoDate` / `localDateOf` / `isDateText` · evidence: `check:kernel` 断言注释、引号、裸日期、CRLF、BOM 逐字节保留
- [x] P2 领域：`events.ts` 加 `noteVisibilityChanged`；`domain/visibility.ts` 的 `visibleTree`；`NoteDirectory` 带 `hidden`、`visible()`、`syncFromTree` · evidence: `check:kernel` 断言「文件夹内全隐藏则文件夹隐藏、原本空的文件夹保留」
- [x] P3 应用：`property-service`（`read / readText / patch / replaceText / saveBody / knownKeys / knownTags`）；`NoteService.create(name, folder, init?)` · evidence: `saveBody` 后属性区只有 `updated` 变
- [x] P4 后端（Rust + web 两份）：读文件头标 `meta { type, hidden }`、搜索跳过隐藏笔记、`frontmatter_index` 出全库属性索引，按 mtime + 大小缓存 · evidence: `cargo test --lib note_meta` 6 条；`GET /api/frontmatter-index` 不含隐藏任务的 `phase / kind`
- [x] P5 内核契约（只加不改，`HOST_API` 仍是 1）：`notes.getProperties / patchProperties / saveBody / propertyKeys / tags`、`directory.visible`、`ui.openProperties / markdownToHtml / hydrateMarkdown`、转出 `splitFrontmatter / isoDate / localDateOf`；`host-ui.ts` 让内核不 import 界面 · evidence: `check:kernel` 116 条断言（85 → 116）
- [x] P6 属性面板 `PropertiesPanel.tsx`：表单 / 源码；值按类型给组件（开关 / 日期组件 / 标签多选 / YAML 多行 / 文本）；属性名组合框；入口 = 编辑器「⋯」菜单 + 文件树右键 · evidence: 隔离 `devvault` 真实鼠标键盘逐项，见 PRD 第五节
- [x] P7 编辑器只拥有正文：保存改走 `saveBody`，`buildRaw` / `fmRef` 删除；发布面板改读属性服务；`[[` 候选用 `directory.visible()`；文件树显示 `visibleTree` · evidence: 笔记开着时面板加 `reviewer` → 回编辑器敲字 → 磁盘只多那一行；`[[` 候选只有 6 篇可见笔记
- [x] P8 看板插件：`type: linear` + `kind` + `hidden: true`；去掉 11 处「打开笔记」与 5 处「属性」入口；回车开抽屉；点标题改名；抽屉正文可看可改；日期按本地日期 · evidence: 看板里按钮文本与 `title` 搜不到「属性」「打开笔记」；新建任务文件格式正确
- [x] P9 日期统一 `YYYY-MM-DD`：`saveBody`、新建笔记模板（Rust + web）、PDF 导入 · evidence: 编辑器保存后磁盘 `updated: "2026-12-11"`
- [x] P10 修门禁自身的坑：`check-kernel.mjs` 用 `console.error` 报失败，而 `entry.ts` 把 `console.error` 静音了 → 失败时一个字都不打印。改成直接写 `process.stderr` · evidence: 故意写错一条断言，失败原因可见
- [x] P11 门禁 · evidence: `npm run typecheck` 0；`npm run lint -- --quiet` 0 error（79 warnings = 基线）；`check:i18n` ✓ 434 key + 2 插件词典；`check:theme` ✓；`check:kernel` ✓ 116 条；`npm run build` ✓；`cargo check --lib` ✓；`cargo test --lib note_meta` 6 条 ✓
- [x] P12 第二遍实测（每个交互真实鼠标再做一遍）修掉 6 处：日历选完日期焦点丢失（新加行加不上属性 / 已有行也掉）；敲新名字回车后焦点留在名字框（接着敲的字变成第二个属性名）；标签行高 6px；手敲 `2026-12-3` 落盘后不算日期；编辑器 `saveNow()` 不看有没有改动就写盘，没改的笔记点「⋯ → 属性」`updated` 就变今天；新建的空值属性里敲 `false` / `true` / `3` 被存成字符串 · evidence: 修后 P11 全部重跑数字不变；交互重做见 `PRD-笔记属性与类型.md` 5.3 与 5.4（不改内容点「属性」/ `Ctrl+S` / 锁再解锁，磁盘 `updated` 不变；敲字后照常落盘；12-12 补做隐藏 / 源码模式 / 右键入口 / Linear / 搜索的第二遍）

### 遗留

- 抽屉里「阶段 / 优先级……」上方那行「属性」小标题留不留，等本人看后定。
- 老笔记的 `created` 还是长时间戳：不主动迁移，面板里显示成日期，一改就变成 `YYYY-MM-DD`。
- 桌面端（Rust 后端）的搜索跳过隐藏笔记、属性索引、新建笔记模板只过了单元测试，没在打包后的应用里用真实鼠标点过。
- 正文被外部改写时编辑器 / 抽屉不跟着刷新（S1）。
- 关掉属性面板后焦点不回到编辑器，要再点一下正文才能接着敲字。
- 属性名可以起成数字样（`2026-12-3: ""`），面板没拦。

---

## 轮次 2026-12-10：任务看板打磨——真实拖拽、动效、主题同步、设置归位

### 目标

本人实测 W5 后的反馈：logo 不要 / 无法拖动 / 没有动效（拖拽、展开收起）/ 主题没同步 / 写回 500 / 插件配置放设置弹窗。
本轮逐项收口，并把自测方式从合成事件换成**真实鼠标**（合成事件只验证了"第一次能拖"，漏掉了之后全拖不动的 bug）。
对应产品日记 `产品TODO.md` 第一节 W5.1 与 `PRD-需求任务看板.md` 第八节。

### Tasks

- [x] B1 写回 500：根因是 web 模式的开发后端（8787）没起，Vite 代理把 ECONNREFUSED 包成 500；重启隔离 dev-server 恢复，非插件 bug · evidence: `curl -s -o /dev/null -w "%{http_code}" http://localhost:5188/api/health` → 200；真实拖拽后 `devvault/tasks/*.md` 的 `phase` 改写
- [x] B2 去掉内侧栏 logo；插件配置归位到设置弹窗「任务看板」分区（默认创建目录 + 看板显示），与看板「显示」浮层共用 `DisplayControls`，经 `ctx.settings.onChange` 双向同步 · evidence: 设置里点「列表 / 按项目」→ 背后看板实时切换；浮层改回「按阶段」→ 设置面板同步；`localStorage` 的 `drydock.prefs.plugins["task-board"].display` 落盘
- [x] B3 主题同步：`--tb-*` 中性色全部由应用语义 token（`--paper / --surface / --ink / --line / --accent / --font-ui` …）用 `color-mix` 派生，字号用 rem、图标随界面字号缩放；图标按 `docs/icon-theme.md` 重画为线性 `currentColor` · evidence: 切「明亮」→ 画布 `rgb(255,255,255)`、`--tb-brand` = `#b45309`；切「纸张」预设 → 画布 `rgb(244,239,228)`；根字号 15→18px 时卡片标题 13.005→15.606px；`npm run check:theme` ✓
- [x] B4 拖拽引擎重写为纯指针事件（`drag.tsx`）：原生 HTML5 拖拽在内嵌 WebView 里起拖即被中止（实测 `dragstart` 后没有 `drop` 就 `dragend`）· evidence: 真实鼠标（`cua.drag`）看板跨列、列表行跨组连拖均落位；`phase` 改写、其余字段与正文逐字节保留
- [x] B5 真实输入暴露的三个 bug：起拖后 `pending` 未清导致"只有第一次能拖"；松手补发的 click 早于 `settle`（守卫时间戳打晚了会误开抽屉）；极速甩动时松手前一帧未跑（落点改为同步判定）· evidence: 修前事件日志显示第二次 `pointerdown` 后引擎未挂窗口监听；修后连拖两次均落位且不误开抽屉
- [x] B6 空分组照 Linear：空分组默认不占整列，但在看板上收成最右侧的窄列、仍是落点，拖进去即恢复整列；列表视图拖拽时底部浮出「拖入空分组」托盘；点击窄列 = 开启「显示空分组」 · evidence: 真实鼠标把 IM-001 拖进「待部署」窄列 → 该列恢复 312px 回到原位，`IM-001.md` `phase: to_deploy`
- [x] B7 位移动画（FLIP）扩到列：条目换位、邻列平移、空列收窄 / 窄列展开；测量期间把在途动画拨到终态（落子会通知两轮，第二轮落在第一轮动画中途时直接量会让卡片得到与所在列相反的位移）· evidence: 按帧采样：被拖空的列 `translateX(-1620px)→none` 且宽 312→40，邻列 `translateX(324px)→none`，列内卡片无独立位移
- [x] B8 其余动效：分组 / 列的 `grid-template-rows` 与宽度过渡、内侧栏与上下文侧栏宽度过渡、抽屉滑入滑出、浮层 / 弹窗 / 菜单入场、状态图标切换、`prefers-reduced-motion` 兜底 · evidence: 真实点击逐项核对：分组折叠后高 37px 且内容 `inert`；抽屉 Esc 后带 `is-closing` 动画再卸载
- [x] B9 单击任务行 / 卡片即选中并打开详情抽屉（Linear 的 Peek 是默认行为），去掉行尾「⋯」悬停按钮 · evidence: 单击 BLE-001 行 → 抽屉出现（332px）；再点同一行保持打开；点别的行切换内容
- [x] B10 门禁 · evidence: `npm run typecheck` 0；`npm run lint -- --quiet` 0 error（79 warnings = 基线，`src/plugins/task-board` 0 warning）；`check:i18n` ✓；`check:theme` ✓（色板 36 / 暗色覆盖 62 / 预设 2）；`check:kernel` ✓ 85 条断言；`npm run build` ✓

### 遗留

- 设置分区副标题写着「扫描范围」，但当前只有"默认创建目录"可配，扫描仍是全库：要么补扫描范围配置，要么改文案。
- 应用外壳（左侧栏 / 标签条）与看板的视觉语言差距较大（本人 12-10 观察：看板更好看）——是否让外壳向看板靠拢，或加一套 Linear 风格主题预设，待本人定。
- 列表视图的「拖入空分组」托盘是 Linear 之外的补充（Linear 列表没有跨组拖拽）；隐藏窄列遵循 Linear 官方看板文档（hidden columns show up as the last column，可直接拖入）。

---

## 轮次 2026-12-08：M2 主区视图与主页插槽 + Linear 风格需求任务看板插件（`task-board`）

### 目标

解冻 M2，把工作台标签页从写死 `path: string` 升级成通用视图插槽，让插件能像 Workflowy 一样挂在侧栏顶部、全局唯一打开并设为默认主页；同时落地第一个正式主区插件 `src/plugins/task-board/`（Linear 风格，三层模型 `Project(模块+上下文) ← Requirement ← Task(MR)`）。
对应产品日记 `产品TODO.md` 第一节 M2 / W5 与 `PRD-需求任务看板.md`。

### Tasks

- [x] M2.1 领域与事件：`Workspace` 的 `Tab` 升级为 `TabContent`（file / view）；`Preferences` 新增 `homeView`；`events.ts` + `NoteService.saveContent` 新增 `noteContentSaved` · evidence: `npm run check:kernel` 85 条断言全过
- [x] M2.2 内核视图注册表与桥接：`api.ts` / `registries.ts` / `bridge.ts` / `workspace-open.ts` 新增 `ui.registerView` 与 `workspace.openView`，停用时自动释放并关闭打开的视图标签；修复 `PluginBoundary` 崩溃态在父组件重渲染时被清掉的 M1 遗留 bug（改为按组件函数身份 `element.type` 比较）· evidence: `grep -rniE "task-board|taskBoard|dev-sample|devSample|builtinPlugins" src/kernel` → 0
- [x] M2.3 界面去特权接线：`registerBuiltinViews.tsx` 把 Workflowy 挂到 `views` 注册表，`PaneView / PaneTabs / Sidebar / EmptyState / App` 去除 `HOME_PATH` 特权硬编码；`SettingsModal` 新增「启动默认主页」选择器 · evidence: `grep -rn "HOME_PATH" src/components/PaneView.tsx src/components/PaneTabs.tsx src/components/Sidebar.tsx src/kernel/workspace-open.ts` → 0
- [x] W5.1 `src/plugins/task-board/` 落地：三层实体 + 两层状态模型（`model.ts`）、逐行外科手术无损 frontmatter 写回器（`frontmatter.ts`）、投影 Store + 聚焦重扫兜底（`store.ts`）、遵循 `docs/icon-theme.md` 的 `currentColor` 线性图标（`icons.tsx`）、四视图 + List/Board 切换 + 拖拽写回 + Display/Filter/QuickCreate/PeekDrawer/键盘流（`views.tsx`、`overlays.tsx`、`i18n.ts`、`styles.css`）· evidence: `npm run typecheck` 0、`npm run lint -- --quiet` 0 error、`npm run check:i18n` ✓（412 key + 2 插件词典）、`npm run check:theme` ✓、`npm run check:kernel` ✓（85 条断言）、`npm run build` ✓
- [x] E2E 隔离 `devvault` 实测（`.dev-vaults.json` 测前备份测后还原）：今日活跃 / 全部任务 / 需求进度与新建自动继承 `project` / 项目 Context 三栏面板与内链直开 / Board 拖拽跨列保留手写注释与正文 / Space 快览与 S 改阶段 / 设默认主页冷启动直达 / 切英文跟随 / 停用退回欢迎页 / 视图崩溃态保持与「重试」恢复 · evidence: 全项通过

---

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
