# Drydock 插件化：核心边界（决策文档）

> 状态：**M0、M1、M2 与首个主区插件（`task-board`）已落地**（M0 2026-11-05；M1 2026-12-07；M2 + `task-board` 2026-12-08）。D1 有效；同步插件顺延至下一刀。
> 本文件是"内核 / 桥接层 / 插件"三层的唯一口径。与代码冲突时，以本文件为准，代码改动需说明。
> 关联：`AGENTS.md`（DDD 纪律 + 文档地图）、`docs/plans/PLAN.md`（任务）、
> 产品权威：`D:/ProgramData/NoteShare/note-share产品日记/note-share产品方向与架构.md`（产品方向与架构）、
> 同目录 `产品TODO.md`（进度与勾选）。

---

## 0. 要解决的问题

Drydock 现在是"一个会做很多事的应用"。要变成"一个**宿主** + 一堆插件"，必须先回答：

> **哪些东西一旦移出内核，插件化就不成立了？**

答案就是内核。剩下的全部是插件候选。**边界的价值不在于列全插件，而在于把内核定得足够小、足够硬**——内核每多一行业务代码，未来每个插件都要背着它。

---

## 1. 结论：三层

```
┌──────────────────────────────────────────────────────────┐
│ 插件层  editor / scene / canvas / pdf / mermaid /        │
│         publish / outline-home / sync（第一个）/ …        │
│         只 import 桥接层。零 IO，零直接 import 内核模块。 │
└──────────────────────────┬───────────────────────────────┘
                           │  唯一契约面（带版本号）
┌──────────────────────────┴───────────────────────────────┐
│ 桥接层  PluginContext：vault / notes / events / workspace │
│         / ui(入口注册) / commands / settings / i18n / proc │
│         内核里唯一"为插件而存在"的模块。                 │
└──────────────────────────┬───────────────────────────────┘
                           │  只能向下依赖，永不知道插件存在
┌──────────────────────────┴───────────────────────────────┐
│ 内核    K1 vault+IO  K2 笔记权威  K3 事件总线             │
│         K4 布局外壳  K5 插件生命周期  K6 偏好  K7 平台壳  │
└──────────────────────────────────────────────────────────┘
```

**依赖方向单向**：插件 → 桥接层 → 内核。内核**一行都不 import 插件**（这条由 eslint 机器闸门保证，见 D3）。

> M1 落地后的实际位置（2026-12-07）：`src/kernel/`（`api.ts` 契约 / `plugin-host` 宿主 / `bridge` 桥接实现 / `registry` 注册表 /
> `composition` 组合根）与 `src/plugins/`（`index.ts` 清单 + 各插件目录）。**已实现的契约见第 7 节末**；下面的草案保持原样作设计意图。

---

## 2. 判定内核的两条测试（全部要过）

一个东西进内核，必须**同时**通过：

1. **底座测试**：删掉它，是否**所有**插件都失效？
   - 通过 → 内核候选。只让**某个**插件失效 → 它是那个插件的内部实现。
2. **事实测试**：它是**事实**，还是**功能**？
   - 事实（磁盘上真实存在、删掉会丢信息）→ 内核（AGENTS.md 第 1 条：权威唯一）。
   - 功能（看待事实的一种方式）→ 插件。

推论，用来砍掉常见的误判：

| 常见误判 | 测试结果 | 结论 |
|---|---|---|
| "编辑器很基础，得在内核" | 是功能，不是事实；删掉它 `.md` 还在 | **插件** |
| "文件树很重要，得在内核" | 功能（`.md` 是权威，树是投影） | **插件**（默认视图，仍随包发布） |
| "Excalidraw 是核心功能" | 功能（.excalidraw 只是一个文件） | **插件** |
| "设置面板要在内核" | 功能（偏好**数据**在内核，设置**界面**是插件） | 界面→插件 |
| "主题在内核" | 偏好数据在内核；token 与渲染 | 内置插件（暂缓搬） |
| "标签/分栏要在内核" | 底座：所有插件都靠它落位 | **内核** |

---

## 3. 内核清单（K1–K7）

每条写三件事：**为什么必须在**、**在内核里长什么样**、**向插件暴露什么**。

### K1 · Vault 与文件 IO
- **为什么**：没有磁盘就没有笔记。这是产品身份（本地优先、Obsidian 兼容）。
- **长什么样**：`src/backend/types.ts` 的 `Backend` 接口 + `tauri.ts` / `web.ts` 两个实现。**保持现状不动**。
- **暴露给插件**：读侧全开（`tree` / `readNote` / `readAssetBase64` / `search` / `listenVaultChanged`）；
  写侧**分级**——见 D4，笔记内容写走 `notes`，资产写走 `assets`，**不暴露裸 `writeNote`**。
- 路径语言固定：vault 相对路径 + 正斜杠。插件不得自己拼绝对路径。

### K2 · 笔记权威（Note 聚合 + NoteService）
- **为什么**：`.md` + frontmatter 是唯一权威（AGENTS.md 第 1 条）。若允许插件各自写文件，就出现双份权威 → 事件缺失 → 投影漂移。
- **长什么样**：`src/domain/note.ts`（规则与事件构造）+ `src/application/note-service.ts`（唯一写路径）。
- **边界细化（本文件最重要的划分）**：

  | 关于一篇笔记 | 归属 | 理由 |
  |---|---|---|
  | 它存在、叫什么名字、在哪个目录 | 内核 | 文件事实 |
  | 它进回收站 / 被重命名 / 被移动 | 内核 | 生命周期，必须发事件 |
  | 它的**内容**如何编辑、如何渲染 | **插件** | 看待方式 |
  | 它的发布状态（slug/publishedAt） | 内核（frontmatter 字段） | 跨插件共享的事实 |

- **一句话**：**内核管"这篇笔记还在不在、叫什么"，插件管"它长什么样、怎么改"。**
- **暴露给插件**：`notes.create / rename / trash / move / saveContent(path, raw) / importMarkdown / publish`；`directory.all() / resolve(name)`。

### K3 · 事件总线与领域事件契约
- **为什么**：跨边界唯一通道（AGENTS.md 第 3 条）。插件之间也必须靠它解耦。
- **长什么样**：`src/domain/events.ts`（13 个事件 + `EventBus`）。
- **暴露给插件**：`events.on(types, fn)`；`events.emit` 只允许发**自己命名空间**的事件（`plugin:<id>:<name>`），避免插件伪造内核事实。
- 内核事件可以加字段，禁止改名/删除（AGENTS.md 第 4 条）。桥接层对插件承诺 **`hostApi: 1`**。

### K4 · 布局外壳（Workspace：栏 / 标签 / 拆分树）
- **为什么**：底座测试通过——**所有插件的界面都靠它落位**。它是"插座"，不是"电器"。
- **长什么样**：`src/domain/workspace.ts`（451 行，布局树 + 标签）。
- **暴露给插件**：只暴露**语义方法**，不暴露 `Workspace` 实例：
  `openTab(path, {mode})` / `activateTab(paneId, tabId)` / `splitPane(paneId, side)` / `closeTab` / `activePath` / `subscribe`。
- **不进插件的部分**：拖拽落区判定、尺寸记忆、右上角窗口按钮。这些是壳的细节。
- ⚠️ 当前 `Tab.path: string` 把"标签内容 = 文件路径"写死。插件化后需要 `Tab.content: { kind, ref }`（见 M2）。

### K5 · 插件生命周期与注册表
- **为什么**：元能力，不解释。
- **长什么样**：**新模块** `src/kernel/plugin-host.ts`（本轮新增）。
- **职责**：注册/依赖顺序/去重/启用停用/崩溃隔离（单插件 throw 不拖垮宿主）/`dispose` 逆序清理。
- **注意**：生命周期属于内核；**加载来源**（内置 or 运行时）不属于内核（见第 10 节阶段化）。

### K6 · 偏好（数据，不是界面）
- **为什么**：跨插件共享的公共设施（语言、字号、主题、主题色）。`Preferences` 聚合 + `history` 已在 `src/domain/preferences.ts`。
- **暴露**：`settings.get(scopeKey)` / `settings.set` / `settings.onChange`；插件配置落在 `preferences.plugins.<id>` 命名空间下，**不许写别人的 key**。
- **不在内核**：设置面板 UI、主题预设的视觉实现。

### K7 · 平台壳（窗口 / 对话框 / 进程原语）
- **为什么**：插件不该各自去 invoke Tauri。否则每加一个插件，`src-tauri` 就多一组命令。
- **暴露**：`dialog.pickFolder / saveTextFile / saveBinaryFile`、`proc.spawn(cmd, args, {cwd, onStdout})`、`shell.reveal`、`notify`。
- ⚠️ `proc.spawn` 是**高危能力**：阶段 1 只给内置插件；阶段 2 必须走 manifest 权限声明。

---

## 4. 明确**不在**内核（现状 → 归宿）

| 功能 | 现在在哪 | 归宿 | 搬的难度 |
|---|---|---|---|
| Excalidraw 手绘 | `ExcalidrawPanel.tsx` + `ExcalidrawBlock.tsx` | 插件 `scene` | 中（依赖最重，~0.18 包） |
| Canvas 白板 | `canvas/CanvasPanel.tsx`（1200+ 行） | 插件 `canvas` | 高（复用可编辑场景存储） |
| PDF 阅读 + 转 MD | `PdfViewer.tsx` + `lib/pdfToMarkdown.ts` | 插件 `pdf` | 中 |
| Mermaid 渲染 | `components/MermaidCodeBlock.tsx` + `lib/mermaid.ts` | 插件 `mermaid` | **低（首选试点之一）** |
| 发布 / 导出 HTML·PDF | `PublishPanel.tsx` + `lib/exportHtml.ts` + `mdToPdf.ts` | 插件 `publish` | 中 |
| 块式编辑器（tiptap） | `Editor.tsx`（~700 行） | 插件 `editor`（**随包发布的默认插件**） | **高，最后搬** |
| Home 大纲视图 | `components/home/*` + `outline/*` | 插件 `outline-home` | 中（`outline/store.ts` 是 Home.md 的内存投影，重建路径已有） |
| 语音 / 音频 | `AudioBlock.tsx` + `voice-service.ts` | 插件 `voice` | 低 |
| 文件树 + 搜索 | `Sidebar.tsx` + `FileTree.tsx` | 插件 `explorer`（默认开） | 中偏难（承载大量入口） |
| 设置界面 | `SettingsModal.tsx` | 插件 `settings-ui` | 低 |
| 主题预设 / 配色 | `domain/theme-tokens.ts` | 内置插件（延后） | 低 |
| agent 工作流 | **还没有** | 插件 `agent-workflow` | — （2026-12-07：首个插件改为 `sync`，agent-workflow 随聊天面板降级） |
| 库同步 | **还没有** | 插件 `sync`（第一个正式插件） | — |
| Markdown 解析/导出 | `lib/markdown.ts` / `mdRender.ts` | 暂留内核（被 editor 与 publish 共用 → 属于共享设施，见第 12 节风险） |

> 注意最后一行：`lib/markdown.ts` 这类**被两个插件共用的纯函数**，放内核会虚胖，放某个插件会被另一个插件 import（跨插件依赖）。
> 处置方式：**先放内核 `kernel/shared/`，第二次出现第三个使用者时再抽成 `packages/`**。这是唯一推迟判断的地方，需要记账。

---

## 5. 五条不可退让的边界决策

### D1 · 笔记三权分立（最核心的一条）

| 权 | 归属 | 当前代码 | 目标 |
|---|---|---|---|
| **权威**：这篇笔记是哪个文件、哪些 frontmatter 字段 | **内核** | `.md` 文件 + `NoteService` | 不变 |
| **编辑**：内容怎么被改（tiptap / 纯文本 / 未来 Vim 模式） | **插件** | `Editor.tsx` 内联 | 认领注册表决定 |
| **呈现**：这篇笔记在标签里怎么显示 | **插件** | `PaneView.tsx` 的 if/else 链 | 认领注册表决定 |

**推论（必须写进插件纪律）**：插件**不持有事实**，只持有"未提交的编辑"。任何插件都必须在一个可枚举的时机把内容交回内核：
`notes.saveContent(path, raw)` → 内核落盘 → 发 `noteContentSaved` → 投影（目录/搜索/标题）更新。

> 为什么必须收口：现在 `Editor.tsx:370`、`CanvasPanel.tsx:1248`、`OutlineItemView.tsx:184`、`outline/store.ts:65/126/192`、`Sidebar.tsx:250/253/260/269` **共 9 处直接调用 `backend.writeNote/renamePath/deletePath`**，绕过了 `NoteService`，因此**不发领域事件**。
> 结果就是：你在 Home 大纲里改一条节点、或重命名一个文件夹，`NoteDirectory` 与文件树不会更新——**这不是插件化才有的问题，是现在就存在的投影漂移**。收口 `notes.saveContent` 是插件化给现有代码带来的第一笔真实收益。

### D2 · 内核不认识扩展名

`PaneView.tsx` 现在是一条 if/else 链：`.excalidraw` → `.canvas` → `.pdf` → 图片/音频 → 兜底 `Editor`。
这条链必须变成**认领注册表**：

```ts
ctx.ui.registerView({
  id: "editor",
  match: (ref) => ref.kind === "file" && /\.md$/i.test(ref.path),
  priority: 100,          // 冲突时小者优先
  component: EditorView,  // React 组件（内置插件）或 lazy(() => import(...))
});
```

**三条硬规则**：
1. **必须有兜底**：无人认领时落到内核自带的 `fallback` 视图（纯文本 / 二进制提示）。没有兜底，插件化就等于"插件一崩就打不开文件"。
2. **认领必须幂等可撤销**：`registerView` 返回 `dispose`，插件停用时视图退回兜底。
3. **认领不得依赖内核字段**：插件拿到的只有 `{ kind, path }` 这类最小引用，内核不告诉它"这是笔记"还是"这是资产"之外的信息。

### D3 · 单向依赖 + 机器闸门

- 内核 `src/kernel/**` **禁止** import `src/plugins/**`。
- 插件 `src/plugins/**` **禁止** import `src/kernel/**` 内部模块（只能 `import type` 桥接层的公共类型）。
- **eslint `import/no-restricted-paths`** 现在就配（`AGENTS.md` 第 "待办：机器闸门" 一节一直欠着）。边界靠文档管不住，靠编译器管得住。

### D4 · 写权分级（最容易破的口子）

桥接层**不暴露**裸 `writeNote`，只暴露四个语义化的写入口：

| API | 谁能用 | 发什么事件 |
|---|---|---|
| `notes.saveContent(path, raw)` | 编辑类插件 | `noteContentSaved` |
| `notes.create / rename / trash / move` | 任何插件（受策略约束） | `noteCreated` / `noteRenamed` / `noteTrashed` / `noteMoved` |
| `assets.save(name, base64)` / `assets.saveScene(...)` | 资产类插件 | `assetCreated` |
| `assets.rename / trash` | 资产类插件 | `assetMoved` |

原则：**任何一条写路径都必须对应一个领域事件**。"只写盘、不吭声"的 API 不允许出现在桥接层。

### D5 · 入口注册表 > 硬编码 if

用户要的"比 Obsidian 更多入口"，落地形态就是**一组注册表**，而不是一组 prop 传递（现状是 `PaneView` 收 9 个 `on*` prop，`App.tsx` 逐一接线——每加一个入口，`App.tsx` 就长一截）。完整清单见第 6 节。

---

## 6. 入口清单（现状硬编码 → 注册 API）

这是"比 Obsidian 提供更多落点"的具体答案。左列全部在现有代码里**已经存在**，只是硬编码。

| # | 入口 | Obsidian 对应 | 现在写死在哪 | 注册 API |
|---|---|---|---|---|
| 1 | 标签内容视图 | view type | `PaneView.tsx` if/else 链 | `ui.registerView({match, priority, component})` |
| 2 | 侧栏页签 | sidebar view | `Sidebar.tsx` tabFiles/tabSearch | `ui.registerSidebarTab` |
| 3 | 文件树右键菜单 | file-menu | `FileTree.tsx` 7 处菜单 | `menus.register({scope, match, items})` |
| 4 | 编辑器右键 / 选区菜单 | editor-menu | `Editor.tsx` showContextMenu | `menus.register({scope:"editor"})` |
| 5 | 斜杠命令 | editor suggest | `SlashMenu.tsx` | `slash.register` |
| 6 | 编辑器扩展 / 节点视图 | editor extension | `Editor.tsx` 内联 StarterKit + 自定义节点 | `editor.registerExtension` / `registerNodeView` |
| 7 | 代码块渲染器 | code block processor | `MermaidCodeBlock.tsx`（写死 lang="mermaid"） | `codeblocks.register(lang, render)` |
| 8 | 全局命令 + 快捷键 | commands / hotkeys | `App.tsx` keydown（Ctrl+N/O/Shift+H） | `commands.register({id, title, run, hotkey})` |
| 9 | 设置页分区 | settings tab | `SettingsModal.tsx`（appearance/caret/scheme/about 写死） | `settings.registerSection` |
| 10 | 首页模块 | （Obsidian 没有） | `home/HomeBoard.tsx` | `home.registerWidget` |
| 11 | 标题栏 / 状态栏按钮 | ribbon / status bar | `PaneTabs.tsx` 右端窗口按钮区 | `chrome.registerButton({zone})` |
| 12 | 编辑器工具栏按钮 | toolbar | `Editor.tsx` 工具栏 | `toolbar.register` |
| 13 | 导出 / 发布目标 | export | `PublishPanel.tsx` | `exporters.register({id, title, run})` |
| 14 | agent 工作流 | （Obsidian 没有） | **无（产品文档第五节已定义契约）** | `workflows.register(WorkflowAdapter)` |
| 15 | 文件类型图标 / 角标 | （Obsidian 部分有） | `FileTree.tsx` 图标映射 | `decorators.register` |
| 16 | 命令面板结果源 | （Obsidian 有，本项目**缺**） | 无 | `palette.registerSource` |

**先建 6 个（1/3/5/8/9/13），覆盖 90% 实际需求**；其余按插件迁移时按需加，不要一次全建——空注册表是负债。

---

## 7. 桥接层 API 草案（`src/kernel/api.ts`）

不求完整，求**把形状钉死**。每个命名空间都对应第 6 节的某个入口或第 3 节的某个内核能力。

```ts
export interface PluginManifest {
  id: string;            // "editor" | "scene" | "codex-workflow"
  name: string;
  version: string;
  hostApi: 1;            // 兼容版本：与内核的契约版本
  core?: boolean;        // 关不掉的内置插件（editor/explorer）
}

export interface PluginContext {
  manifest: PluginManifest;
  vault: {
    tree(): Promise<TreeNode[]>;
    readNote(path: string): Promise<NoteRaw>;
    readAsset(path: string): Promise<AssetData>;
    search(q: string): Promise<SearchHit[]>;
    onChange(cb: () => void): () => void;
  };
  notes: NoteServiceApi;      // K2 + D4：唯一笔记写路径
  assets: AssetServiceApi;    // 资产写路径（都发事件）
  events: {
    on(types, fn): () => void;
    emitOwn(name: string, payload: unknown): void;   // 命名空间受限
  };
  workspace: {                // 语义方法，不暴露 Workspace 实例
    openTab(path, opts?): void;
    activePath(): string | null;
    subscribe(fn): () => void;
  };
  ui: {
    registerView(v: ViewClaim): Disposable;
    registerSidebarTab(v: SidebarTab): Disposable;
    registerButton(v: ChromeButton): Disposable;
  };
  menus:    { register(m: MenuContribution): Disposable };
  slash:    { register(item: SlashItem): Disposable };
  commands: { register(c: Command): Disposable; execute(id: string, args?): Promise<void> };
  settings: { get<T>(key: string, fallback: T): T; set(key: string, v: unknown): void;
              onSection(...): Disposable };
  i18n:     { register(scope: string, dict: {zh: Dict; en: Dict}): Disposable; t(key: string): string };
  proc:     { spawn(cmd, args, opts): ProcHandle };   // 高危，仅内置
  log:      { info/warn/error };
}

export interface Plugin {
  manifest: PluginManifest;
  activate(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
```

**两条纪律**：
- `ctx` 里的东西**全部**是"面向插件的语义 API"，任何 `ctx.xxx` 都能在文档里查到一句业务语言描述。查不到的，说明它不该在桥接层。
- 桥接层不许出现 `Workspace` / `EventBus` / `Backend` 的**类实例**。只出现方法。

### 7.1 M1 实际落地的契约（2026-12-07，`src/kernel/api.ts`，`HOST_API = 1`）

以代码为准；与上面草案的差异在此登记，不回改草案。

| 命名空间 | 已实现 | 与草案的差异 / 说明 |
|---|---|---|
| `manifest` | `id / name / version / hostApi / description? / core?` | id 规则 `^[a-z0-9][a-z0-9._-]{0,63}$`；`hostApi` 不匹配的插件被宿主拒绝 |
| `vault` | `tree / readNote / readAsset / search / onChange` | `onChange` 只报**外部**改动；应用内写入经 `events` 订阅 |
| `notes` | `create / rename / trash / move / saveContent / importMarkdown`；属性三件套 `getProperties / patchProperties / saveBody`；全库索引 `propertyKeys / tags` | 草案里的 `publish` 没进桥接层（对外动作，等发布插件化时再定权限档）。属性三件套见下方「属性补充」 |
| `assets` | `createScene / createCanvas / saveScene / saveImage / rename / move / trash` | 草案没有这一组；写入口 D4 表的要求照旧 |
| `files` | `create / rename / trash` | 草案没有；对应 `FolderService` |
| `directory` | `all / resolve / visible` | 草案放在 K2 的暴露清单里，这里补成命名空间；`visible` = 不含隐藏笔记的候选（`[[` 菜单用） |
| `events` | `on / onOwn / emitOwn` | 新增 `onOwn`：插件之间靠 `plugin:<id>:<name>` 事件解耦（K3） |
| `workspace` | `openTab / openView / activePath / activeViewId / subscribe` | M2 升级 `Tab.content`（文件与视图两种内容），`openView` 统一处理全局唯一（`singleton`）与 `onReopen` |
| `settings` | `get / set / onChange` | 落在偏好 `plugins.<id>.<key>`；`enabled` 是宿主保留键；应用偏好新增 `homeView`（默认主页 id） |
| `i18n` | `register / t / useT` | 新增 `useT`：组件里切语言才重渲染 |
| `log` | `info / warn / error` | 带插件 id 前缀 |
| `ui` | `registerSettingsSection / registerSidebarTab / registerButton / registerView`；宿主界面能力 `openProperties / markdownToHtml / hydrateMarkdown` | 常驻按钮落点：`sidebar-bottom`、`title-right`；`registerView` 支持 `singleton / navEntry / canBeHome / order / onReopen`，停用时自动释放并关闭其打开的标签页。`openProperties(path)` 开宿主的属性面板，返回是否开成（界面没登记时为 false） |

**还没建**（空注册表是负债，等有使用者再加）：按文件扩展名认领的 `match` 视图、`menus`、`slash`、`commands`、
`exporters`、`workflows`、`proc.spawn`、`dialog / shell / notify`。

> 插件层现状（2026-12-13）：
> - `src/plugins/` 只有正式插件（`task-board`）。开发期样例插件 `dev-sample` 已按本人要求删除——它在界面上留下了
>   底栏的「图标 + 0」按钮、顶部带里的第三个图标和一页设置，本人认不出哪个是 Workflowy、哪个是看板。**不要再加样板插件**；
>   契约验收走 `npm run check:kernel`，脚本里的假插件不进界面。
> - 常驻按钮的两个落点（`sidebar-bottom`、`title-right`）现在没有使用者。契约没动，但**往底栏加按钮之前先问本人**。
> - 主区视图入口（`navEntry`）由 `Sidebar` 画在顶部那一条带的下方，图标 + 名字；提示气泡已全局去掉，所以名字必须可见。

> 事件补充（2026-12-08）：`domain/events.ts` 新增 `noteContentSaved`（载荷仅 `{ path }`），由 `NoteService.saveContent` 发出，供任务看板与未来的同步插件订阅。

> 属性补充（2026-12-11，`HOST_API` 仍是 1，只加不改）：
> - `notes.create(name, folder, init?)` 的 `init = { properties, body }`：带属性的笔记由宿主写好首版内容，`hidden` 也才会被文件树认到。
> - `patchProperties(path, patch)` 无损：只动被点名的顶层键，其余字节不变；`undefined` = 删键；改了 `hidden` 发 `noteVisibilityChanged`。
> - `saveBody(path, body, updated?)` 只换正文、属性区原样保留；`updated` 省略时写当天日期，插件可指定写法。
> - `propertyKeys()` / `tags()` 是全库属性索引（属性名 / 标签 → 用到的笔记数，不含隐藏笔记）；它随每次请求重算，不是事实。
> - 桥接层另转出 `splitFrontmatter / isoDate / localDateOf`，插件与宿主用同一套拆分与日期算法。
> - 内核只认两个属性键 `type`（归属）与 `hidden`；其余键归插件。约定全文见 `AGENTS.md`「笔记属性约定」。

**生命周期**：插件随**仓库会话**启停——打开仓库 → `activate(ctx)`；切换或关闭仓库 → `deactivate()` + 逆序释放 ctx 上登记的一切。
开关是应用级事实（跨仓库一致），落在偏好 `plugins.<id>.enabled`。`activate` 是异步的：途中被停用时，它迟到的登记会被当场释放。

---

## 8. 现有代码的边界违规（2026-12-07 更新：#1–#3 已修，#4 进行中）

| # | 位置 | 违规 | 处置 | 状态 |
|---|---|---|---|---|
| 1 | `Editor` / `CanvasPanel` / `OutlineItemView` / `outline/store` / `Sidebar` 直调 `backend.writeNote` 等 | UI 绕过 `NoteService`，不发事件 | 全部改走 `notes.saveContent` / `assets.*` / `files.*` | **已修（M0）**，lint 闸门守着 |
| 2 | `src/domain/directory.ts` | 领域层直接 import backend 读树 | 读树函数由调用方注入：`NoteDirectory.init(loadTree)` | **已修（M1）**；领域层现在只剩 `import type` |
| 3 | `src/domain/provider.tsx` | 组合根放在领域层（domain 反向 import application） | 搬到 `src/kernel/composition.ts`；React 绑定搬到 `src/kernel/domain-ctx.tsx`；原文件删除 | **已修（M1）** |
| 4 | `PaneView` 9 个 `on*` prop 由 `App.tsx` 逐一接线；设置 / 侧栏入口写死 | 新入口 = 改宿主组件 | 第 6 节注册表：M1 建了 2（侧栏页签）/ 9（设置分区）/ 11（标题栏与底栏按钮）三个，宿主组件已从注册表渲染；内置入口还没搬上去 | **进行中** |

> 另有两处闸门暂未覆盖的存量：`App.tsx` 仍装配应用级服务并直接读 `backend`；`src/domain/vault.ts` 用了 `useSyncExternalStore`（领域层里的 React 钩子）。
> `AudioBlock` 直接值导入 `application/voice-service`，在 lint 闸门里是显式例外，等语音搬成插件时收口。

---

## 9. 迁移顺序（strangler：每步都能发布、能回滚）

原则：**新功能先吃狗粮，老功能后搬家。** 每一步的验收都有一条 grep 门禁——比"感觉拆干净了"可靠。

| 步 | 内容 | 验收 |
|---|---|---|
| **M0** | 修违规 #1（写权收口）+ `assets.*` API | `grep -rn "backend.writeNote" src/components src/outline` → 0；手改 Home 节点后文件树/目录同步更新 |
| **M1** | ✅ 2026-12-07 落地。建 `src/kernel/`：`plugin-host` + `api` + 注册表 + `bridge` + 组合根（从 `domain/provider.tsx` 搬来）；首批三个入口注册表接进界面；eslint 分层闸门 | typecheck 0；lint 0 error；内核不出现任何插件名（`grep -rniE "dev-sample\|devSample\|builtinPlugins" src/kernel` → 0）；`npm run check:kernel` 53 条断言 |
| **M2** | `Tab.path` → `Tab.content = {kind, ref}`；`PaneView` if/else 链换 `registerView`，**内置视图仍写在内核侧注册**（先不改文件位置，只改接线方式） | 16 种打开方式（md/图片/音频/pdf/手绘/白板/Home）全部可用；未认领文件落 fallback |
| **M3** | **第一个真插件：`sync`（同步插件）**。纯新增，验证契约（尤其 `settings` 与三个入口注册表） | 见产品日记 `产品TODO.md` 第一节 S 系列（S0 PRD 起） |
| **M4** | 搬 Mermaid（最小、无状态，验证 codeblock 注册表） | 卸载插件后 ```mermaid 块退化为普通代码块 |
| **M5** | 搬 PDF；搬 Excalidraw + Canvas（同一族，共享资产存储） | 插件目录外 grep `excalidraw`/`pdfjs` → 0；`package.json` 依赖是否可移出待观察（Vite 仍会打包） |
| **M6** | 搬发布/导出；搬 Home 大纲；搬文件树/搜索 | 每步单独 PR，单独回滚 |
| **M7** | 最后搬 tiptap 编辑器（默认插件，`core: true` 不可卸载） | 卸载=不可能；但换成"纯文本编辑器"演示可替换性 |

**M2 是最危险的一步**（改动所有标签打开路径）。建议它在 M1 之后单独做，且**不夹带任何功能改动**。

---

## 10. 阶段化（别一头扎进 loader）

| 阶段 | 插件从哪来 | 是否做 | 理由 |
|---|---|---|---|
| **P1 编译期注册** | `src/plugins/*` 静态 import，宿主按 manifest 排序激活 | **现在做** | 契约对不对，只有写插件才知道；此时改契约成本 = 改几个文件 |
| **P2 运行时加载** | 外部目录动态 `import()`，manifest.json + 权限声明 + hostApi 版本检查 | 契约稳定后再做 | 沙箱/权限/安全/版本兼容是另一个工程。**先证明有第二个作者（你自己写第二个插件）再投入** |
| **P3 第三方生态** | 用户安装第三方插件 | 可能永远不做 | 与"个人 Software Factory"定位未必需要 |

**P1 阶段插件仍然"都在代码里"，但必须遵守同一份契约**——否则 P2 时全部重写。这就是为什么 M1 的验收是"内核不认识任何插件名"，而不是"插件被拆成独立包"。

---

## 11. 三个问题（2026-12-07 的答案）

1. **D1 三权分立认不认？** —— 认（产品日记 12-03 记为"仍然有效"）。
   （代价：编辑器迁移是 M7，工作量最大的一步。）

2. **M3 的第一个插件选 agent-workflow（codex）还是 Mermaid？** —— 都不是。**本人 12-07 指定：同步插件**
   （同步到本人的 NAS，希望 P2P、分布式数据结构、实时）。codex 那条线随聊天面板（R1）一起降级。

3. **P1 允许"内核暂时还认识几个插件"吗？** —— 暂时不用答：M2 继续冻结。M1 的入口注册表只建了有使用者的三个
   （侧栏页签 / 设置分区 / 常驻按钮），内置入口一个都没搬，文件位置不动。等第一个需要"标签内容视图"的插件出现时再答。

---

## 12. 风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| **契约过早固化** | 第 6 节的注册表一旦有插件依赖，改名成本高（AGENTS.md 第 4 条同样适用于 API） | P1 阶段 `api.ts` 显式标 `@experimental`，只对 M3 一个插件负责；hostApi 版本号升到 1 再固化 |
| **共享代码的归属争夺** | `lib/markdown.ts`、`mdRender.ts` 被 editor 与 publish 共用；`outline/store` 被 Home 与 Editor 共用 | 先放 `kernel/shared/`，见第 4 节末；**记录"第三个使用者出现就抽包"** |
| **性能劣化** | 插件化后 lazy 边界变多、事件订阅变多 | 每个插件 `deactivate` 必须真正退订；宿主在 dev 模式打印订阅计数 |
| **bundler 假象** | Vite 静态 import 会把 excalidraw/pdfjs 全打进主包，"拆插件"不等于"拆体积" | 允许的收益口径写清：**拆的是耦合与认知负担，不是包体积**。体积留给 P2 动态 import |
| **越拆越慢** | 7 步迁移，每步都要回归 | 每步独立 PR + 一条 grep 门禁；M2/M7 两个高危步各留可回滚 tag |
| **兜底缺失** | 插件崩了 → 文件打不开 | D2 的 fallback 视图是**强制项**，M2 验收里含"故意让插件 throw" |

---

## 13. 一句话记忆

> **内核 = 插座 + 电线 + 电表。插件 = 插在上面的电器。**
> 插座不认识电器型号（D2），电表记录谁用了多少电（D4），停电保护是插座自己的责任（D2 fallback），没人可以把电表拆了改接线（D3）。
