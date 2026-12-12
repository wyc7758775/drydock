// 领域事件与类型化事件总线：替代散落的 window CustomEvent，
// UI 与投影（名录/文件树/阅读位置）只订阅事件，不互相调用。

export interface NoteCreated {
  type: "noteCreated";
  name: string; // 不含 .md
  path: string;
}
export interface NoteRenamed {
  type: "noteRenamed";
  from: string;
  to: string;
  name: string; // 新标题（不含 .md）
}
export interface NoteMoved {
  type: "noteMoved";
  from: string;
  to: string;
  name: string; // 标题不变（不含 .md）
}
export interface AssetMoved {
  type: "assetMoved";
  from: string;
  to: string; // 附件（图片/画板）移动，引用它的笔记已同步改写
}
export interface AssetCreated {
  type: "assetCreated";
  path: string; // 新建的附件（如手绘场景文件）
}
export interface AssetTrashed {
  type: "assetTrashed";
  path: string; // 附件已移入回收站（.trash/）
}
/** 文件夹新建 / 改名 / 回收：让目录树刷新（空文件夹也有事实可订阅） */
export interface FolderCreated {
  type: "folderCreated";
  path: string;
}
export interface FolderRenamed {
  type: "folderRenamed";
  from: string;
  to: string; // 其内每个笔记/附件的 noteMoved / assetMoved 另发，订阅方按事件迁移即可
}
export interface FolderTrashed {
  type: "folderTrashed";
  path: string;
}
export interface NoteTrashed {
  type: "noteTrashed";
  path: string;
}
/** 笔记正文（含 frontmatter）已落盘：载荷只放路径，供看板 / 反向链接 / 同步等投影按需重读 */
export interface NoteContentSaved {
  type: "noteContentSaved";
  path: string;
}
/** 笔记的 hidden 属性变了：文件树 / 搜索 / [[ 候选据此后退或恢复显示这篇笔记 */
export interface NoteVisibilityChanged {
  type: "noteVisibilityChanged";
  path: string;
  hidden: boolean;
}
export interface NotePublished {
  type: "notePublished";
  path: string;
  slug: string;
}
/** 请求当前编辑器立即保存（发布面板等用） */
export interface SaveRequested {
  type: "saveRequested";
}
export interface PaneOpened {
  type: "paneOpened";
  paneId: number;
  path: string;
}
export interface PaneClosed {
  type: "paneClosed";
  paneId: number;
}
/** 画板场景已保存（PNG 预览已导出）；编辑器里的画板卡片据此刷新预览 */
export interface SceneSaved {
  type: "sceneSaved";
  path: string;
}
/** 笔记会话锁定状态切换（SessionBook.toggle 广播） */
export interface LockToggled {
  type: "lockToggled";
  path: string;
  mode: "editing" | "locked";
}
/** 偏好（语言/字号/主题/主题色）变更；载荷为完整 config（订阅方无需回查聚合） */
export interface PreferencesChanged {
  type: "preferencesChanged";
  config: import("./preferences").PreferencesConfig;
}

export type DomainEvent =
  | NoteCreated
  | NoteRenamed
  | NoteMoved
  | AssetMoved
  | AssetCreated
  | AssetTrashed
  | FolderCreated
  | FolderRenamed
  | FolderTrashed
  | NoteTrashed
  | NoteContentSaved
  | NoteVisibilityChanged
  | NotePublished
  | SaveRequested
  | PaneOpened
  | PaneClosed
  | SceneSaved
  | LockToggled
  | PreferencesChanged;
export type DomainEventType = DomainEvent["type"];

/**
 * 插件自有事件：类型固定带 plugin:<id>: 前缀。
 * 除发布它的插件外，内核、领域层与其它插件都不认识其语义（plugin-architecture 的 K3）。
 * 内核领域事件与它共用一条总线：跨上下文只走事件（AGENTS.md 第 3 条）对插件同样成立。
 */
export interface PluginEvent {
  type: `plugin:${string}:${string}`;
  payload: unknown;
}
export type BusEvent = DomainEvent | PluginEvent;

type AnyHandler = (e: BusEvent) => void;

export class EventBus {
  private handlers = new Map<string, Set<AnyHandler>>();

  /** 订阅内核领域事件 */
  on(types: DomainEventType | DomainEventType[], fn: (e: DomainEvent) => void): () => void {
    return this.subscribe(types, fn as AnyHandler);
  }

  /** 订阅插件自有事件。领域层与内核不订阅它，只有桥接层转给插件 */
  onPlugin(types: string | string[], fn: (e: PluginEvent) => void): () => void {
    return this.subscribe(types, fn as AnyHandler);
  }

  emit(e: DomainEvent) {
    this.dispatch(e);
  }

  /** 只有桥接层调用：类型前缀由它按插件 id 拼好 */
  emitPlugin(e: PluginEvent) {
    this.dispatch(e);
  }

  private subscribe(
    types: DomainEventType | DomainEventType[] | string | string[],
    fn: AnyHandler
  ): () => void {
    const list = Array.isArray(types) ? types : [types];
    const offs = list.map((t) => {
      let set = this.handlers.get(t);
      if (!set) this.handlers.set(t, (set = new Set()));
      set.add(fn);
      return () => set!.delete(fn);
    });
    return () => offs.forEach((off) => off());
  }

  private dispatch(e: BusEvent) {
    this.handlers.get(e.type)?.forEach((fn) => fn(e));
  }
}
