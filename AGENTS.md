# Drydock 架构纪律（DDD）

本文件是与未来 AI 会话的协议：会话无跨次记忆。**产品记忆在产品日记目录，架构纪律在本文件。**
改代码前先读这里；与这里冲突的旧代码，报告给用户，不要悄悄沿用。

## 文档地图（谁是权威）

| 路径 | 角色 | 权威性 |
| --- | --- | --- |
| `D:/ProgramData/NoteShare/note-share产品日记/` | **产品日记目录**：方向、思考、进度、PRD、复盘 | **产品权威** |
| └ `note-share产品方向与架构.md` | 定位 / 5 层框架 / 产品闭环 / WorkflowAdapter 草案 | 是（产品层） |
| └ `产品TODO.md` | 功能待办与勾选，**全项目唯一打勾处** | 是（进度） |
| └ `PRD-<功能名>.md` | 单功能落地需求（背景/验收/实现要点/遗留） | 是（单功能） |
| └ `YYYY-MM-DD-<主题>.md` | 迭代日志 / 复盘 / 思考碎片 | 是（过程） |
| `AGENTS.md` | 架构纪律 + 本索引 | 是（工程边界） |
| `docs/plugin-architecture.md` | 插件化决策（产品文档的架构投影） | 否，服从产品日记 |
| `docs/branding.md` / `docs/theme-tokens.md` / `docs/icon-theme.md` | 品牌 / 主题 / 图标规范 | 是（各自领域） |
| `docs/plans/PLAN.md` | 本轮施工任务 + evidence | 否，执行层 |

> 产品日记目录在仓库外（`D:/ProgramData/NoteShare/`，即 NoteShare vault 内），**不进 git**。
> 不要因为"不在仓库里"就另起一份产品文档；也不要把它复制进 `docs/`。

## 产品日记协议（每个功能都要走）

1. **开工对齐**：接需求前先读 `产品TODO.md`，确认属于哪一条、是否已在列；不在列就先登记
   `- [ ] <功能> · 验收：<可跑的命令或可看的现象>`。
2. **收工打勾**：功能验收通过后**必须**把对应条目改成 `- [x]`，行尾补 `· evidence: <实际跑过的命令 + 结果>`。
   没跑过验证不许打勾。
3. **补 PRD**：同一轮在该目录写 `PRD-<功能名>.md`——背景与目标、验收标准、实现要点（碰了哪些层 / 哪些事件）、遗留与风险。
   读者是"下一次会话"，不是本次提交。
4. **AI 产出落产品日记**：任何产品向文档（PRD、方案对比、路线图、功能说明、复盘）一律写进产品日记目录，
   **不要**写进仓库 `docs/`；`docs/` 只放工程规范（分层、主题、品牌、插件边界）。
5. **禁止双份事实**：同一件事不许在产品日记和 `docs/` 各写一份；要引用就写路径。
6. **frontmatter**：新文档带 `tags` / `created` / `updated`，保持 Obsidian 兼容（该目录是 NoteShare vault 的一部分）。
7. **边界变更同步**：功能如果改动了架构边界，先改本文件，再回写 PRD 与 TODO。

## 分层现状

```
src/domain/        领域层：聚合（note.ts / directory.ts / session.ts / vault.ts / workspace.ts / preferences.ts）
                   + 事件契约（events.ts，类型化 EventBus）
                   + 可见性推导（visibility.ts：由笔记的 hidden 属性算出文件树显示什么，纯函数）
                   规则：无 IO——不 import backend / application / kernel / UI（lint 闸门）；
                   需要外部数据时由调用方注入（如 NoteDirectory.init(loadTree)）
src/application/   应用层：note-service / asset-service / folder-service / vault-service
                   / preferences-service / voice-service / property-service
                   property-service = 笔记属性（frontmatter）的唯一读写路径：
                   patch 只改点名的键（无损）、saveBody 只换正文、knownKeys / knownTags 给全库属性索引
                   asset-service = 图片进仓库的唯一路径：importImage 认格式 / 转 PNG / 落 attachments/，
                   localizeImage 把外链图拉回本地；两者都发 assetCreated
                   编排 IO（磁盘/Tauri IPC），调领域层改状态、发事件
src/kernel/        内核：组合根 composition.ts（全应用唯一装配点）
                   + 插件宿主 plugin-host（注册 / 启用停用 / 崩溃隔离 / 逆序释放）
                   + 桥接层契约 api.ts（插件唯一允许 import 的模块，带 hostApi 版本号）
                   + 入口注册表（设置分区 / 侧栏页签 / 常驻按钮 / 主区视图）
                   + 宿主能力出口：ctx.notes.getProperties / patchProperties / saveBody / propertyKeys / tags、
                     ctx.ui.openProperties、ctx.ui.markdownToHtml
                   规则：不 import src/plugins、不 import UI（components / i18n / App）——内核不认识任何插件
src/plugins/       插件层：只 import 桥接层 api.ts；零 IO，读写一律经 ctx.vault / notes / assets / files
                   插件配置落 preferences.plugins.<id>，不写别人的 key
                   只放正式插件：开发期样板插件已按本人要求全部删除（2026-12-13），不要再加；
                   契约验收走 `npm run check:kernel`（脚本里自带假插件，不进界面）
src/components/ 等 UI 层 = 投影消费方：订阅事件、渲染，不持有事实；
                   插件入口从注册表渲染，不再加硬编码 if；
                   主区视图入口在侧栏顶部那一条带的下方，带图标和名字（提示气泡全局去掉了，只放图标认不出）；
                   侧栏底栏不给插件放按钮（本人明确不要，尤其不要「0」角标）——契约里的落点还在，用之前先问
```

## 核心规则

1. **权威唯一**。一份业务事实全项目只存一处（权威状态），其余全部是投影（缓存/索引）。
   判据：删掉它会不会丢信息——会丢=权威，不丢=投影。笔记的 tags 在笔记权威里，
   "标签 → 笔记列表"永远是投影。
2. **投影必须可重建**。任何投影都要能从权威全量重算（启动时或怀疑不一致时）。
   没有重建路径的投影不允许存在。
3. **跨上下文只走事件**（`domain/events.ts` 的 EventBus）。订阅方向事件契约依赖，
   发布方不知道订阅者。禁止任何形式的"我通知你"：A 拿到 B 的引用去调 B 的方法。
4. **事件是已签字的 API**。可以加字段，禁止改名、删字段、改语义。
   订阅方（UI、投影）依赖它们，动事件前先全局搜订阅点。
5. **只广播业务事实，不广播实现细节**。事件名是业务语言里的句子
   （笔记被重命名了 ✓）；loading、选中态、光标位置不发事件。
6. **事件载荷只放必要字段**，优先 id/路径，不吐整个对象。字段越多，订阅方依赖越深。
7. **上下文内部直接调用**，不用事件。事件只用于跨边界、不想认识对方的场景。
8. **聚合 = 一致性边界**。改动必须同生共死的放同一聚合（domain/ 里的一个模块）；
   只需最终一致的（如标签索引）拆出去做投影。
9. **UI 不回写权威**。UI 只能发命令给 application 层，由它调领域层。
10. **插件只认桥接层**（`src/kernel/api.ts`，带 `hostApi` 版本号）。插件不 import 领域 / 应用 / 后端 / 界面，
    读写一律经 `ctx`；内核不认识任何具体插件——插件清单由应用入口交给 `createDomain({ plugins })`。
    契约和事件一样是签过字的：可以加方法、加字段，禁止改名、删除、改语义。

## 笔记属性约定（内核级，任何笔记和插件都能用）

- **属性的唯一权威是笔记开头的 frontmatter。** 改属性一律走 `property-service`
  （界面经 `useDomain().properties`，插件经 `ctx.notes.patchProperties`），
  不许各自把整块 YAML 重新 dump 回写——那会丢注释、引号和日期格式。
- **编辑器只拥有正文。** 编辑器保存走 `saveBody`，属性区逐字节保留（只刷新 `updated`）。
  属性的修改来自属性面板、看板插件或外部工具，编辑器不缓存、不回写。
  没有未保存的改动就不写盘（`Editor.tsx` 的 `dirtyRef`）：菜单动作常拿「先保存一下」当保险，
  无条件写会把没动过的笔记的 `updated` 刷成今天。
- **内核只认识两个键：** `type`（归属：哪个插件管这篇笔记）与 `hidden`
  （不在文件树、搜索、`[[` 候选里出现）。其余键（如看板的 `kind`）归插件自己，内核不看。
- **隐藏是推导不是存储。** 后端读文件头给树节点标 `meta: { type, hidden }`，
  `domain/visibility.ts` 据此过滤；文件夹里所有内容都隐藏时，文件夹本身也隐藏。
  改了 `hidden` 必须让树重读：写入走 `saveContent` → `noteContentSaved` → 树刷新，链路既有。
- **全库属性索引是投影。** 后端读各篇文件头算出「属性名 / 标签 → 用到的笔记数」
  （`backend.frontmatterIndex`，按 mtime + 大小缓存，隐藏笔记不计）。
  属性面板的「加属性」下拉和标签多选吃它，插件经 `ctx.notes.propertyKeys` / `ctx.notes.tags`。
  它随时能从全库文件头重算，所以不留常驻副本（属性服务只共用片刻内的同一次请求）。
- **日期统一写本地日期的 ISO 写法 `YYYY-MM-DD`**（`lib/frontmatter.ts` 的 `isoDate`，带引号存成字符串）。
  不带引号会被 YAML 读成 UTC 零点的时间戳，负时区里差一天。应用自己写的 `created` / `updated` 也用它；
  老笔记里的长时间戳不主动改，面板里按本地日期显示、一改就变成这个写法。
- **`tags` 是纯文本标签清单。** 面板里用多选下拉编辑（候选来自全库标签索引），存成 YAML 块序列。
- **属性面板只有两处界面入口**：编辑器「⋯」菜单、文件树右键；插件经 `ctx.ui.openProperties` 开同一个面板。
  Linear 看板不露属性入口（用户定的：看板里不看属性、不开笔记，看板自己的字段在抽屉里改）。

## 图片导入约定（编辑器的图片路径）

- **图片进仓库只走 `asset-service`。** 界面经 `useDomain().assets.importImage(blob, name)`：
  按文件头认格式，后端白名单存不下的格式（bmp / ico / avif…）先转成 PNG，不是图片就抛错；
  落 `attachments/`、发 `assetCreated`（文件树刷新是既有链路）。编辑器的粘贴 / 拖放 / 选文件、白板选图都走它。
  界面不许自己拼 base64 去调 `backend.saveAsset`——那一层不检查内容，白名单外的后缀会被强行改成 `.png`。
  手里已经是 base64 的（插件经 `ctx.assets.saveImage`）走 `saveImage`，不做格式转换。
- **「是不是图片」只看文件头**（`lib/imageBlob.ts` 的 `normalizeImage`）。原样保留只认认得出的文件头；
  文件声明的 MIME 类型不可信——按扩展名选进来的文件都按后缀自称 `image/png`，它最多用来决定「交给解码试试」。
  文件名同理：只有 `image` / `img` / `download` / 纯数字这类自动起的名字按导入时间重命名，用户自己起的名字原样沿用。
  回归测试 `npm run test:image-blob`。
- **外链图落本地走 `assets.localizeImage(url)`，下载在后端**（`backend.fetchRemoteImage`；
  桌面端 `lib.rs` 的 `fetch_remote_image` 与开发后端 `scripts/remote-image.mjs` 是同一套规则的两份实现，
  改一边必须改另一边）：只放行公网 http/https，重定向逐跳校验，上限 25 MB / 20 秒 / 5 跳。
  界面不自己 `fetch` 外站图片，规则只在这两处维护。
  内网拦截只看主机名字面量，域名解析后才落到内网的拦不住。
- **「待导入」是图片节点的属性，不是另一份状态。** 粘贴进来的外链图带 `pending` 属性
  （`components/imagePaste.ts` 的 `PENDING_ATTR`），图片节点视图自己调 `localizeImage`，
  完成后按 `src` 找到节点把地址换成库内路径（`ExcalidrawBlock.tsx` 的 `settlePending`，不进撤销历史）；
  失败就清掉 `pending`、地址留原样。在途时存盘，磁盘上是原地址或 `data:`，重载后照常显示，不丢图。
- **图没到位也要看得见。** 图片节点视图有导入中、加载中、加载失败（带地址）三种占位，不许留一块空白；
  外链显示一律带 `referrerPolicy="no-referrer"`。
- **插入图片后光标落在图后面**（`imagePaste.ts` 的 `caretAfterNode`；粘贴路径由 `imagePasteCaret` 插件兜底）。
  编辑器自带的 `setImage` 会让整张图留在选中状态，接着打字就把图替换掉。
- **编辑器里的图片不参与原生拖拽**：图片节点视图在捕获阶段取消 `dragstart`，`<img>` 一律 `draggable={false}`。
  浏览器把被拖的 `<img>` 当成一个文件（`dataTransfer.types` 带 `Files`），全局拖放导入（`DropImport`）
  会把它误认成外部拖文件进来；而内嵌 WebView 里这种拖拽一起动就被中止、没有 drop。
  往 `DropImport` 加逻辑时记住：它必须监听 `dragend`，并且有自己的超时复位。
- **改「什么算图片」改 `components/imagePaste.ts`**（纯函数，不碰 IO）：`imageFiles` 认剪贴板 / 拖拽里的图片文件，
  `markExternalImages` 改写粘贴进来的 HTML。应用内复制粘贴的内容带 `data-pm-slice`，不算外部内容、不改写。

## 桌面端权限（仅 Windows WebView2）

- **WebView2 对没有设置结果的权限请求不报错也不返回**：页面的 `await` 一直挂着（查权限状态是 `prompt`，
  但 WebView2 没有询问界面）。所以「被拒绝时兜底」的代码永远执行不到；需要权限的能力必须在
  `lib.rs` 的 `grant_webview_permissions` 里明确放行，页面上等它返回的地方要配看门狗。
- 现在放行两类：麦克风（语音块，无条件）；读剪贴板（编辑器右键菜单的「粘贴」，**只给与顶层页面同源的请求方**，
  `same_origin`）。Ctrl+V 是按键，不经过权限回调。再加权限前先想清楚第三方内容能不能拿到。
- 桌面端实测不必碰真实配置：`npx tauri dev --config <临时配置>` 把 `identifier` 改掉，配置目录和 WebView2
  数据目录就跟着分开；调试口用环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…`。
  完整做法记在产品日记 `PRD-图片粘贴导入.md` 第五节「桌面实例」。

## AI 会话纪律（防止边界被"就这一次"啃掉）

- 想跨层/跨模块直接 import 时（比如 UI 想直接读服务层内部、投影想绕过事件直接拉数据），
  停下：这是破口。走事件或走 application 层的公开接口。
- 接手新需求先分类：**这是权威的变化，还是投影的变化？**
  权威变了必须发事件；投影变了必须能被既有事件推导。
- 发现既有代码违反本文件（跨层 import、双份事实、无事件直调）：
  **报告并给出修复方向，不要扩大违规面**。重构要用户点头。
- 修 bug 时不许顺手抄近路。工期压力下的捷径，用书面声明换取：
  在代码处留 `// TODO(boundary): 违反 AGENTS.md 第 N 条，待恢复` 并告知用户。

## 机器闸门（在 `eslint.config.js` 里，CI 的 review 作业跑）

分层不靠人肉：`npm run lint` 用 ESLint 内置 `no-restricted-imports` 拦四类越界 import
（零新依赖，作用等价于 `import/no-restricted-paths`）。

| 方向 | 拦什么 |
| --- | --- |
| 内核 → | 不 import `plugins/`，也不 import 界面（`components/`、`i18n`、`updater/`、`App`、`main`） |
| 插件 → | 只允许 `kernel/api`、`react`、第三方包、自己目录内的 `./` 文件（零 IO，读写一律经 ctx） |
| 领域 → | 不值导入 `backend/`、`application/`、`kernel/`、界面（`import type` 可以） |
| 界面 → | 不 import `plugins/`；不值导入 `application/`（`voice-service` 是存量例外，见 `eslint.config.js`） |

配套门禁：`npm run check:kernel`（插件宿主生命周期冒烟测试，抓过两个真 bug）、
`npm run check:i18n`（含各插件词典 `src/plugins/<id>/i18n.ts`）、
`npm run test:remote-image` 与 `npm run test:image-blob`（外链图下载的拒绝规则、图片字节识别；
CI 的 review 作业里跑的是 `node --test` 这两个文件）。

闸门还没覆盖的存量：`App.tsx` 仍在装配应用级服务并直接读 `backend`；`domain/vault.ts` 用了 React 钩子。
新增闸门时照例做注入测试：塞一行违规代码，lint 必须报错，撤掉必须回到 0 error。
