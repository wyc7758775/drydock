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
}

export class NoteDirectory {
  private entries: DirEntry[] = [];
  private version = 0;
  private listeners = new Set<() => void>();
  private off: (() => void) | null = null;

  constructor(private bus: EventBus) {}

  /** 订阅领域事件，并用调用方给的读树函数初始化（App 顶层调用一次）。领域层不自己读盘 */
  async init(loadTree: () => Promise<TreeNode[]>) {
    if (this.off) return;
    this.off = this.bus.on(["noteCreated", "noteRenamed", "noteMoved", "noteTrashed"], (e) => {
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
      }
      this.bump();
    });
    await this.reload(loadTree);
  }

  /** 从文件树全量重建（启动 / 切仓库时）；树由调用方提供 */
  async reload(loadTree: () => Promise<TreeNode[]>) {
    const flat: DirEntry[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === "note") flat.push({ name: n.name.replace(/\.md$/i, ""), path: n.path });
        else if (n.kind === "folder") walk(n.children ?? []);
      }
    };
    walk(await loadTree());
    this.entries = flat;
    this.bump();
  }

  /** wikilink 名字解析：存在则给路径，不存在则待创建 */
  resolve(name: string): RefResolution {
    const hit = this.entries.find((n) => n.name === name);
    return hit ? { kind: "resolved", path: hit.path } : { kind: "dangling" };
  }

  all(): DirEntry[] {
    return this.entries;
  }

  /** React 订阅（useSyncExternalStore） */
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;

  private bump() {
    this.version++;
    this.listeners.forEach((fn) => fn());
  }

  dispose() {
    this.off?.();
    this.off = null;
  }
}
