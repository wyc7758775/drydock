// NoteDirectory（笔记名录）：name → path 的单一事实来源。
// 订阅领域事件自动维护索引；wikilink 的存在性检测（resolved/dangling）、
// "[[" 菜单的候选列表、双链点击跳转，全部问它，不再各自维护名单。

import type { TreeNode } from "../backend/types";
import type { EventBus } from "./events";

export type RefResolution =
  | { kind: "resolved"; path: string }
  | { kind: "dangling" };

export interface DirEntry {
  name: string; // 不含 .md
  path: string;
  /** 属性里写了 hidden: true：不进 "[[" 候选，但 [[链接]] 仍然解析得到 */
  hidden?: boolean;
}

export class NoteDirectory {
  private entries: DirEntry[] = [];
  private version = 0;
  private listeners = new Set<() => void>();
  private off: (() => void) | null = null;
  /** visible() 的缓存，名录任何变化时清空 */
  private hiddenFree: DirEntry[] | null = null;

  constructor(private bus: EventBus) {}

  /** 订阅领域事件，并用调用方给的读树函数初始化（App 顶层调用一次）。领域层不自己读盘 */
  async init(loadTree: () => Promise<TreeNode[]>) {
    if (this.off) return;
    this.off = this.bus.on(
      ["noteCreated", "noteRenamed", "noteMoved", "noteTrashed", "noteVisibilityChanged"],
      (e) => {
        if (e.type === "noteCreated") {
          this.entries.push({ name: e.name, path: e.path });
        } else if (e.type === "noteRenamed" || e.type === "noteMoved") {
          const hit = this.entries.find((n) => n.path === e.from);
          if (hit) {
            hit.path = e.to;
            hit.name = e.name;
          } else {
            this.entries.push({ name: e.name, path: e.to });
          }
        } else if (e.type === "noteTrashed") {
          this.entries = this.entries.filter((n) => n.path !== e.path);
        } else if (e.type === "noteVisibilityChanged") {
          const hit = this.entries.find((n) => n.path === e.path);
          if (!hit) return;
          hit.hidden = e.hidden || undefined;
        }
        this.bump();
      }
    );
    await this.reload(loadTree);
  }

  /** 从文件树全量重建（启动 / 切仓库时）；树由调用方提供 */
  async reload(loadTree: () => Promise<TreeNode[]>) {
    const flat: DirEntry[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === "note") {
          flat.push({ name: n.name.replace(/\.md$/i, ""), path: n.path, hidden: n.meta?.hidden || undefined });
        } else if (n.kind === "folder") walk(n.children ?? []);
      }
    };
    walk(await loadTree());
    this.entries = flat;
    this.bump();
  }

  /**
   * 用一棵完整的树对账（外部工具改过文件后调用）：同步 hidden 标记、补上名录里还没有的新笔记。
   * 不删条目——外部删除的笔记由标签关闭逻辑处理。
   */
  syncFromTree(tree: readonly TreeNode[]): boolean {
    let changed = false;
    const walk = (nodes: readonly TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === "note") {
          const hidden = n.meta?.hidden || undefined;
          const hit = this.entries.find((x) => x.path === n.path);
          if (hit) {
            if (!!hit.hidden !== !!hidden) {
              hit.hidden = hidden;
              changed = true;
            }
          } else {
            this.entries.push({ name: n.name.replace(/\.md$/i, ""), path: n.path, hidden });
            changed = true;
          }
        } else if (n.kind === "folder") walk(n.children ?? []);
      }
    };
    walk(tree);
    if (changed) this.bump();
    return changed;
  }

  /** wikilink 名字解析：存在则给路径，不存在则待创建 */
  resolve(name: string): RefResolution {
    const hit = this.entries.find((n) => n.name === name);
    return hit ? { kind: "resolved", path: hit.path } : { kind: "dangling" };
  }

  all(): DirEntry[] {
    return this.entries;
  }

  /** 进 "[[" 候选的笔记：不含隐藏的 */
  visible(): DirEntry[] {
    this.hiddenFree ??= this.entries.filter((n) => !n.hidden);
    return this.hiddenFree;
  }

  /** React 订阅（useSyncExternalStore） */
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;

  private bump() {
    this.hiddenFree = null;
    this.version++;
    this.listeners.forEach((fn) => fn());
  }

  dispose() {
    this.off?.();
    this.off = null;
  }
}
