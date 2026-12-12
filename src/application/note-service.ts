// NoteService（应用服务）：笔记用例的唯一写路径——创建/重命名/回收/发布。
// 只有这里调用 backend 写接口；完成后发领域事件，投影（名录/文件树/阅读位置）自行订阅更新。

import { backend, type TreeNode } from "../backend";
import type { EventBus } from "../domain/events";
import { Note, noteName } from "../domain/note";
import { sanitizeFileName } from "../lib/files";
import { buildNoteRaw, isHiddenValue } from "../lib/frontmatter";
import { HOME_PATH } from "../outline/store";

export class NoteService {
  constructor(private bus: EventBus) {}

  /** 创建笔记（默认在当前笔记的同级目录），发 noteCreated。
   *  给了 init 就按「属性 + 正文」写好首版内容（插件建带属性的笔记走这里，别建完再整篇覆盖）；
   *  属性里写了 hidden 的再发 noteVisibilityChanged，文件树据此不列出它 */
  async create(
    name: string,
    folder = "",
    init?: { properties?: Record<string, unknown>; body?: string }
  ): Promise<string | null> {
    const safe = sanitizeFileName(name);
    if (!safe) return null;
    const path = await backend.createNote(folder, safe);
    if (init?.properties || init?.body) {
      await backend.writeNote(path, buildNoteRaw(init.properties ?? {}, init.body ?? ""));
    }
    this.bus.emit(Note.created(safe, path));
    if (init?.properties && isHiddenValue(init.properties.hidden)) {
      this.bus.emit({ type: "noteVisibilityChanged", path, hidden: true });
    }
    return path;
  }

  /** 导入 Markdown 文本（PDF 转换等场景）：落在来源文件同级目录，撞名自动加序号，发 noteCreated */
  async importMarkdown(fromPath: string, raw: string): Promise<string | null> {
    const stem = sanitizeFileName(fromPath.split("/").pop()?.replace(/\.[^.]+$/, "") ?? "");
    if (!stem) return null;
    const folder = fromPath.split("/").slice(0, -1).join("/");
    const path = await backend.createNote(folder, stem); // createNote 负责撞名加序号
    await backend.writeNote(path, raw);
    this.bus.emit(Note.created(stem, path));
    return path;
  }

  /** 导入外部文件（OS 拖放）：保留原扩展名落 vault 指定文件夹，md 发 noteCreated、其余发 assetCreated */
  async importFile(folder: string, name: string, base64: string): Promise<string | null> {
    if (!name.trim()) return null;
    const path = await backend.importFile(folder, name, base64);
    if (/\.md$/i.test(path)) {
      this.bus.emit(Note.created(noteName(path), path));
    } else {
      this.bus.emit({ type: "assetCreated", path });
    }
    return path;
  }

  /** 重命名（标题即文件名），发 noteRenamed；返回新路径。Home.md 是固定入口，拒绝改名 */
  async rename(oldPath: string, newTitle: string): Promise<string | null> {
    if (oldPath === HOME_PATH) return oldPath;
    const safe = sanitizeFileName(newTitle);
    if (!safe) return null;
    const newPath = await backend.renamePath(oldPath, `${safe}.md`);
    this.bus.emit({
      type: "noteRenamed",
      from: oldPath,
      to: newPath,
      name: safe,
    });
    return newPath;
  }

  /**
   * 保存笔记正文（编辑 / 自动保存 / Home 大纲 / 插件无损写回），落盘后发 noteContentSaved。
   * 载荷只有 path，供看板、同步等投影按需重读。
   */
  async saveContent(path: string, raw: string): Promise<void> {
    await backend.writeNote(path, raw);
    this.bus.emit({ type: "noteContentSaved", path });
  }

  /** 移入回收站，发 noteTrashed。Home.md 是固定入口，拒绝回收 */
  async trash(path: string): Promise<void> {
    if (path === HOME_PATH) return;
    await backend.deletePath(path);
    this.bus.emit({ type: "noteTrashed", path });
  }

  /** 新建手绘场景文件（空白画板），落在指定文件夹，发 assetCreated */
  async createScene(folder: string): Promise<string | null> {
    const empty = JSON.stringify({
      type: "excalidraw",
      version: 2,
      source: "drydock",
      elements: [],
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    });
    const saved = await backend.saveScene(null, empty, null, folder || undefined);
    this.bus.emit({ type: "assetCreated", path: saved.scenePath });
    return saved.scenePath;
  }

  /** 新建空白白板（Obsidian 式 .canvas，可命名），发 assetCreated；路径跟随语义与附件一致 */
  async createCanvas(folder: string, name?: string): Promise<string | null> {
    const path = await backend.createCanvas(folder || undefined, name || undefined);
    this.bus.emit({ type: "assetCreated", path });
    return path;
  }

  /** 移动笔记到指定文件夹（目录树拖拽）；标题不变，发 noteMoved（名录/阅读位置自动迁移）。
   *  Home.md 是固定入口，拒绝移动 */
  async moveNote(path: string, toFolder: string): Promise<string | null> {
    if (path === HOME_PATH) return path;
    const name = path.split("/").pop()?.replace(/\.md$/i, "") ?? "";
    const to = await backend.movePath(path, toFolder);
    this.bus.emit({ type: "noteMoved", from: path, to, name });
    return to;
  }

  /**
   * 移动附件（图片/画板）到指定文件夹：
   * - 画板（.excalidraw）的预览 PNG 成对跟随
   * - 扫描所有笔记，把引用该附件的路径（![[x]] 与 ![alt|w](x) 两种写法）同步改写为新路径
   * - 发 assetMoved
   */
  async moveAsset(path: string, toFolder: string): Promise<string | null> {
    const to = await backend.movePath(path, toFolder);
    const pairs = [{ from: path, to }];
    // 画板预览 PNG 成对移动（引用极少但顺手同步）
    if (/\.excalidraw$/i.test(path)) {
      const pngFrom = path.replace(/\.excalidraw$/i, ".png");
      try {
        const movedPng = await backend.movePath(pngFrom, toFolder);
        pairs.push({ from: pngFrom, to: movedPng });
      } catch {
        /* 没有预览 PNG 就跳过 */
      }
    }
    await this.rewriteReferences(pairs);
    this.bus.emit({ type: "assetMoved", from: path, to });
    return to;
  }

  /** 批量把 vault 中所有笔记里 pairs 的引用（![[x]] 与 ![alt|w](x)）改写为新路径。
   *  只扫一遍树、只回写真改过的笔记；附件改名、文件夹改名共用此入口。 */
  async rewriteReferences(pairs: { from: string; to: string }[]): Promise<void> {
    const valid = pairs.filter((p) => p.from && p.to && p.from !== p.to);
    if (!valid.length) return;
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rules = valid.flatMap(({ from, to }) => [
      { re: new RegExp(`(!\\[\\[)${esc(from)}(\\]\\])`, "g"), to },
      { re: new RegExp(`(\\]\\()${esc(from)}(\\s+"[^"]*"\\)|\\))`, "g"), to },
    ]);
    const notePaths: string[] = [];
    const collect = (ns: TreeNode[]) => {
      for (const n of ns) {
        if (n.kind === "note") notePaths.push(n.path);
        else if (n.kind === "folder" && n.children) collect(n.children);
      }
    };
    collect(await backend.tree());
    for (const notePath of notePaths) {
      try {
        const { raw } = await backend.readNote(notePath);
        let next = raw;
        for (const { re, to } of rules) next = next.replace(re, `$1${to}$2`);
        if (next !== raw) await backend.writeNote(notePath, next);
      } catch {
        /* 读不了的跳过 */
      }
    }
  }

  /** 请求当前编辑器立即保存（发布前等场景） */
  requestSave() {
    this.bus.emit({ type: "saveRequested" });
  }

  /** 发布到服务器：上传文章 HTML，成功后发 notePublished */
  async publish(args: {
    path: string;
    base: string;
    token: string;
    slug: string;
    title: string;
    html: string;
    tags: string[];
    date: string;
  }): Promise<{ url: string }> {
    const res = await fetch(`${args.base}/api/publish`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${args.token}`,
      },
      body: JSON.stringify({
        slug: args.slug,
        title: args.title,
        html: args.html,
        tags: args.tags,
        date: args.date,
      }),
    });
    if (!res.ok) {
      throw new Error(`${res.status} ${(await res.text()).slice(0, 120)}`);
    }
    const data = (await res.json()) as { url: string };
    this.bus.emit({ type: "notePublished", path: args.path, slug: args.slug });
    return data;
  }
}
