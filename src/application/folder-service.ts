// FolderService（应用服务）：文件夹是磁盘事实，不是笔记聚合——但"被建 / 被改名 / 被回收"同样是业务事实。
// 不广播的后果（真实 bug）：侧栏把 notes/ 改名后，已打开的标签还指旧路径，点进去空白；
// 删掉文件夹后，里面笔记的标签照旧开着、名录里还留着旧路径。
import { backend, type TreeNode } from "../backend";
import type { EventBus } from "../domain/events";
import type { NoteService } from "./note-service";

/** 文件夹子树里的单个文件（不含文件夹自身） */
interface Entry {
  path: string;
  kind: "note" | "asset";
  name: string;
}

function collectFiles(nodes: TreeNode[], out: Entry[] = []): Entry[] {
  for (const n of nodes) {
    if (n.kind === "folder") collectFiles(n.children ?? [], out);
    else if (n.kind === "note") out.push({ path: n.path, kind: "note", name: n.name.replace(/\.md$/i, "") });
    else out.push({ path: n.path, kind: "asset", name: n.name });
  }
  return out;
}

const under = (all: Entry[], folder: string) =>
  all.filter((e) => e.path.startsWith(`${folder}/`));

export class FolderService {
  constructor(
    private bus: EventBus,
    private notes: NoteService
  ) {}

  /** 新建文件夹，发 folderCreated */
  async create(parent: string, name: string): Promise<string> {
    const path = await backend.createFolder(parent, name);
    this.bus.emit({ type: "folderCreated", path });
    return path;
  }

  /**
   * 重命名文件夹（含整体移动其子树）。
   * 逐个子项发 noteMoved / assetMoved（标签、名录、阅读位置靠这些自行迁移），
   * 再发一条 folderRenamed 让目录树刷新（空文件夹也要刷）。
   * 同时改写所有笔记里指向该子树内附件的引用（![[notes/a.png]]），否则链接全断。
   */
  async rename(path: string, newName: string): Promise<string> {
    const inner = under(collectFiles(await backend.tree()), path);
    const to = await backend.renamePath(path, newName);
    const moved = inner.map((e) => ({ ...e, to: to + e.path.slice(path.length) }));
    await this.notes.rewriteReferences(moved.map((m) => ({ from: m.path, to: m.to })));
    for (const m of moved) {
      if (m.kind === "note") {
        this.bus.emit({ type: "noteMoved", from: m.path, to: m.to, name: m.name });
      } else {
        this.bus.emit({ type: "assetMoved", from: m.path, to: m.to });
      }
    }
    this.bus.emit({ type: "folderRenamed", from: path, to });
    return to;
  }

  /**
   * 回收整个文件夹（移入 .trash/）。
   * 先记下子树里有什么，删完后逐项发 noteTrashed / assetTrashed（标签据此关闭），
   * 再发 folderTrashed 刷新目录树。
   */
  async trash(path: string): Promise<void> {
    const inner = under(collectFiles(await backend.tree()), path);
    await backend.deletePath(path);
    for (const e of inner) {
      if (e.kind === "note") this.bus.emit({ type: "noteTrashed", path: e.path });
      else this.bus.emit({ type: "assetTrashed", path: e.path });
    }
    this.bus.emit({ type: "folderTrashed", path });
  }
}
