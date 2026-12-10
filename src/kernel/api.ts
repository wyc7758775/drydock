// 桥接层契约（hostApi: 1）——插件唯一允许 import 的模块。
// 本文件只有类型、契约版本号与命名规则，没有任何实现；实现在同目录的 plugin-host / bridge / registry。
// 三条纪律（docs/plugin-architecture.md 第 3、7 节）：
//   1. 只出现"面向插件的语义方法"，不出现 Workspace / EventBus / Backend 的类实例
//   2. 写入口只有 notes.* / assets.* / files.*，每条写路径对应一个领域事件（D4）
//   3. 契约和领域事件一样是签过字的：可以加方法、加字段，禁止改名、删除、改语义
import type { ComponentType, ReactNode } from "react";
import type { AssetData, NoteRaw, SavedScene, SearchHit, TreeNode } from "../backend/types";
import type { DirEntry, RefResolution } from "../domain/directory";
import type { DomainEvent, DomainEventType, PluginEvent } from "../domain/events";

/** 数据形状随契约一起给插件：插件不需要（也不允许）import backend / domain */
export type { AssetData, NoteRaw, SavedScene, SearchHit, TreeNode };
export type { DirEntry, RefResolution };
export type { DomainEvent, DomainEventType, PluginEvent };

/** 契约版本：破坏性变更时 +1；宿主拒绝 hostApi 不匹配的插件 */
export const HOST_API = 1;

export type Disposable = () => void;

/** 插件 id：小写字母或数字开头，1–64 位。不含冒号——冒号用来拼注册表键 */
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** 插件内入口 id：字母或数字开头，1–64 位 */
export const CONTRIBUTION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  hostApi: typeof HOST_API;
  description?: string;
  /** 关不掉的内置插件：管理页不显示开关 */
  core?: boolean;
}

export interface Plugin {
  manifest: PluginManifest;
  /** 仓库打开后调用（每个仓库会话一次）。经 ctx 登记的资源在停用时由宿主逆序释放 */
  activate(ctx: PluginContext): void | Promise<void>;
  /** 停用前调用（用户关掉插件，或切换仓库）；随后宿主释放 ctx 上登记的全部入口 */
  deactivate?(): void | Promise<void>;
}

export interface OpenOptions {
  newTab?: boolean;
  newPane?: boolean;
}

export interface VaultApi {
  tree(): Promise<TreeNode[]>;
  readNote(path: string): Promise<NoteRaw>;
  readAsset(path: string): Promise<AssetData>;
  search(q: string): Promise<SearchHit[]>;
  /** 仓库被外部改动（资源管理器 / Obsidian / 其它进程增删改名）时回调 */
  onChange(cb: () => void): Disposable;
}

export interface NotesApi {
  /** 新建笔记，发 noteCreated；返回路径（名字非法时为 null） */
  create(name: string, folder?: string): Promise<string | null>;
  /** 改标题 = 重命名文件，发 noteRenamed；返回新路径 */
  rename(path: string, newTitle: string): Promise<string | null>;
  /** 移入回收站，发 noteTrashed */
  trash(path: string): Promise<void>;
  /** 移动到指定文件夹，发 noteMoved；返回新路径 */
  move(path: string, toFolder: string): Promise<string | null>;
  /** 保存正文（整体回写，含 frontmatter） */
  saveContent(path: string, raw: string): Promise<void>;
  /** 导入 Markdown 文本：落在来源文件同级，发 noteCreated */
  importMarkdown(fromPath: string, raw: string): Promise<string | null>;
}

export interface AssetsApi {
  /** 新建空白手绘场景，发 assetCreated */
  createScene(folder: string): Promise<string | null>;
  /** 新建空白白板，发 assetCreated */
  createCanvas(folder: string, name?: string): Promise<string | null>;
  saveScene(
    name: string | null,
    sceneJson: string,
    pngBase64: string | null,
    folder?: string
  ): Promise<SavedScene>;
  /** 图片等附件存入 attachments/，发 assetCreated */
  saveImage(name: string, base64: string): Promise<string>;
  /** 附件改名：预览成对跟随，引用它的笔记同步改写，发 assetMoved */
  rename(path: string, newStem: string): Promise<string>;
  /** 附件移动到指定文件夹，引用同步改写，发 assetMoved */
  move(path: string, toFolder: string): Promise<string | null>;
  /** 附件移入回收站，发 assetTrashed */
  trash(path: string): Promise<void>;
}

export interface FilesApi {
  /** 新建文件夹，发 folderCreated */
  create(parent: string, name: string): Promise<string>;
  /** 文件夹改名（整体迁移子树），逐项发 noteMoved / assetMoved，再发 folderRenamed */
  rename(path: string, newName: string): Promise<string>;
  /** 回收整个文件夹，逐项发 noteTrashed / assetTrashed，再发 folderTrashed */
  trash(path: string): Promise<void>;
}

export interface DirectoryApi {
  /** 笔记名录（name → path 的投影） */
  all(): readonly DirEntry[];
  /** wikilink 名字解析：存在则给路径，不存在则为 dangling */
  resolve(name: string): RefResolution;
}

export interface EventsApi {
  /** 订阅内核领域事件（契约见 domain/events.ts） */
  on(types: DomainEventType | DomainEventType[], fn: (e: DomainEvent) => void): Disposable;
  /** 订阅插件自有事件（类型形如 plugin:<id>:<name>），插件之间靠它解耦 */
  onOwn(types: string | string[], fn: (e: PluginEvent) => void): Disposable;
  /** 发插件自己的事件：类型自动加 plugin:<id>: 前缀，内核与其它插件不认识其语义 */
  emitOwn(name: string, payload?: unknown): void;
}

export interface WorkspaceApi {
  /** 打开笔记或画板 */
  openTab(path: string, opts?: OpenOptions): void;
  /** 打开已注册的主区视图（支持传本插件短 id 如 "main"，或完整键 "<pluginId>:<id>"） */
  openView(viewId: string, opts?: OpenOptions): void;
  /** 当前活动标签若是文件，返回路径；若是视图，返回 null */
  activePath(): string | null;
  /** 当前活动标签若是视图，返回视图 id；若是文件，返回 null */
  activeViewId(): string | null;
  /** 布局 / 活动标签任何变化时回调 */
  subscribe(fn: () => void): Disposable;
}

export interface SettingsApi {
  /** 读本插件的一个配置项；没有则返回 fallback */
  get<T>(key: string, fallback: T): T;
  /** 写本插件的一个配置项（落在偏好 plugins.<id>.<key>，持久化并发 preferencesChanged） */
  set<T>(key: string, value: T): void;
  /** 偏好任何变化时回调（含界面语言切换） */
  onChange(cb: () => void): Disposable;
}

export interface I18nApi {
  /** 登记本插件的词典（中英两侧）；释放后词条失效 */
  register(dict: { zh: Record<string, string>; en: Record<string, string> }): Disposable;
  /** 按当前界面语言取词条（组件里改用 useT，语言切换才会重渲染） */
  t(key: string, vars?: Record<string, string | number>): string;
  /** 组件里用的 t：订阅偏好版本，切语言即重渲染 */
  useT(): (key: string, vars?: Record<string, string | number>) => string;
}

export interface LogApi {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface PluginContext {
  manifest: PluginManifest;
  vault: VaultApi;
  notes: NotesApi;
  assets: AssetsApi;
  files: FilesApi;
  directory: DirectoryApi;
  events: EventsApi;
  workspace: WorkspaceApi;
  settings: SettingsApi;
  ui: UiApi;
  i18n: I18nApi;
  log: LogApi;
}

/* ---------- 入口（D5：入口注册表 > 硬编码 if）。只建眼下有使用者的，其余按需再加 ---------- */

export interface SettingsSectionContribution {
  id: string;
  /** 渲染时求值，语言切换后标题跟着变 */
  title: () => string;
  description?: () => string;
  icon?: ReactNode;
  component: ComponentType;
}

export interface SidebarTabContribution {
  id: string;
  title: () => string;
  icon: ReactNode;
  component: ComponentType;
}

/** 常驻按钮的落点 */
export type ChromeZone = "sidebar-bottom" | "title-right";

export interface ChromeButtonContribution {
  id: string;
  zone: ChromeZone;
  /** 无障碍名称 */
  title: () => string;
  /** 整个按钮由插件自己画（状态灯、角标都由它决定） */
  component: ComponentType;
}

/** 宿主传给主区视图组件的导航能力（按需使用） */
export interface ViewNav {
  canBack: boolean;
  canForward: boolean;
  back(): void;
  forward(): void;
}

export interface ViewComponentProps {
  /** 该标签页当前是否可见且处于活动栏 */
  active: boolean;
  nav?: ViewNav;
}

export interface ViewContribution {
  id: string;
  /** 标签页与侧栏入口显示名（渲染时求值，随语言切换） */
  title: () => string;
  /** 悬停提示文案；缺省回退 title() */
  tooltip?: () => string;
  /** 标签页与侧栏入口图标 */
  icon: ReactNode;
  /** 工作台内是否全局唯一（已开则聚焦原标签，不开第二个）；默认 true */
  singleton?: boolean;
  /** 是否在左侧栏顶部图标条显示固定入口（与 Workflowy 并排） */
  navEntry?: boolean;
  /** 是否允许用户在设置里将其设为启动默认主页 */
  canBeHome?: boolean;
  /** 排序权重（小者靠前；内置入口排在最前，插件默认 100） */
  order?: number;
  /** 已打开时再次点击入口或标签的回调（例如重置缩放/回到顶层） */
  onReopen?: () => void;
  component: ComponentType<ViewComponentProps>;
}

export interface UiApi {
  /** 设置窗口左侧多一个分区 */
  registerSettingsSection(contribution: SettingsSectionContribution): Disposable;
  /** 侧栏顶部图标条多一个页签（与 文件 / 搜索 并列） */
  registerSidebarTab(contribution: SidebarTabContribution): Disposable;
  /** 常驻小按钮：状态灯、快捷动作 */
  registerButton(contribution: ChromeButtonContribution): Disposable;
  /** 主区标签页视图（可选挂侧栏顶部固定入口、可选作为启动默认主页） */
  registerView(contribution: ViewContribution): Disposable;
}
