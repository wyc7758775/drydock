// PropertyService：笔记属性（frontmatter）的唯一读写路径（AGENTS.md「笔记属性约定」）。
// 读走 backend；写一律经 NoteService.saveContent（发 noteContentSaved）；
// hidden 变化另发 noteVisibilityChanged，文件树 / 名录据此后退或恢复显示。
// 编辑器只拥有正文：它的保存走 saveBody，不缓存、不回写属性区。

import { backend, type FrontmatterIndex } from "../backend";
import type { EventBus } from "../domain/events";
import {
  isHiddenValue,
  isoDate,
  listFrontmatterKeys,
  parseFrontmatterText,
  patchFrontmatter,
  replaceBody,
  replaceFrontmatterText,
  splitFrontmatter,
} from "../lib/frontmatter";
import type { NoteService } from "./note-service";

export interface FrontmatterView {
  /** 属性区原文（不含首尾分隔线）；没有属性区时为 "" */
  text: string;
  /** 属性区能被解析成键值表 */
  valid: boolean;
  /** 按磁盘顺序的顶层键与各自的值文本（值文本是 YAML 源码） */
  keys: { key: string; valueText: string }[];
}

/** { 名字: 用到的笔记数 } → 按笔记数从多到少的清单 */
function ranked(counts: Record<string, number>): Array<{ name: string; count: number }> {
  return Object.entries(counts)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export class PropertyService {
  constructor(
    private notes: NoteService,
    private bus: EventBus
  ) {}

  /** 读属性：没有属性区、或属性区不合法时返回 {} */
  async read(path: string): Promise<Record<string, unknown>> {
    const { raw } = await backend.readNote(path);
    return splitFrontmatter(raw).data ?? {};
  }

  /** 属性面板用：原文 + 顶层键清单 */
  async readText(path: string): Promise<FrontmatterView> {
    const { raw } = await backend.readNote(path);
    const s = splitFrontmatter(raw);
    return { text: s.text, valid: s.valid, keys: listFrontmatterKeys(s.text) };
  }

  /** 无损改顶层键：只动被点名的键，其余字节不变；值为 undefined = 删除该键 */
  async patch(path: string, patch: Record<string, unknown>): Promise<void> {
    const { raw } = await backend.readNote(path);
    const before = splitFrontmatter(raw);
    const next = patchFrontmatter(raw, patch);
    if (next === raw) return;
    await this.notes.saveContent(path, next);
    this.indexRequest = null;
    this.announceVisibility(path, before.data?.hidden, splitFrontmatter(next).data?.hidden);
  }

  /** 源码模式：整段替换属性区文本，正文不动；不合法的 YAML 不落盘 */
  async replaceText(path: string, text: string): Promise<void> {
    const trimmed = text.trim();
    if (trimmed && parseFrontmatterText(trimmed) === null) {
      throw new Error("frontmatter is not a valid mapping");
    }
    const { raw } = await backend.readNote(path);
    const before = splitFrontmatter(raw);
    const next = replaceFrontmatterText(raw, text);
    if (next === raw) return;
    await this.notes.saveContent(path, next);
    this.indexRequest = null;
    this.announceVisibility(path, before.data?.hidden, splitFrontmatter(next).data?.hidden);
  }

  /**
   * 只换正文：属性区原样保留，仅刷新 updated（缺 created 时补上）。
   * 没有属性区的笔记会补一块；属性区本身不合法时原样留着不碰（宁可不刷新 updated，也不毁掉用户的内容）。
   * updated 默认写当天的 ISO 日期（YYYY-MM-DD）；插件对自己管的笔记可以指定别的写法。
   */
  async saveBody(path: string, body: string, updated: string = isoDate()): Promise<void> {
    const { raw } = await backend.readNote(path);
    const s = splitFrontmatter(raw);
    let next: string;
    if (!s.hasFrontmatter) {
      next = replaceBody(patchFrontmatter(raw, { created: updated, updated }), body);
    } else if (!s.valid) {
      next = replaceBody(raw, body);
    } else {
      next = replaceBody(raw, body, { ...(s.data?.created ? {} : { created: updated }), updated });
    }
    if (next !== raw) await this.notes.saveContent(path, next);
  }

  /** 全库正在用的属性名（不含隐藏笔记），按用到的笔记数从多到少：给「加属性」的下拉用 */
  async knownKeys(): Promise<Array<{ key: string; count: number }>> {
    const { keys } = await this.vaultIndex();
    return ranked(keys).map(({ name, count }) => ({ key: name, count }));
  }

  /** 全库正在用的标签（不含隐藏笔记），按用到的笔记数从多到少：给标签多选的下拉用 */
  async knownTags(): Promise<Array<{ tag: string; count: number }>> {
    const { tags } = await this.vaultIndex();
    return ranked(tags).map(({ name, count }) => ({ tag: name, count }));
  }

  /** 全库属性索引（属性名 + 标签各用到多少篇笔记）。面板里两个下拉各要一次：
   *  片刻内的重复请求共用同一次全库扫描，过后作废重取，不留会过期的常驻副本。
   *  自己刚落过盘就立刻作废：否则刚加 / 刚删的标签，清单里的篇数会按旧的一份再显示一小会儿 */
  private indexRequest: { at: number; promise: Promise<FrontmatterIndex> } | null = null;

  private vaultIndex(): Promise<FrontmatterIndex> {
    const now = Date.now();
    if (!this.indexRequest || now - this.indexRequest.at > 1500) {
      const request = { at: now, promise: backend.frontmatterIndex() };
      this.indexRequest = request;
      void request.promise.catch(() => {
        if (this.indexRequest === request) this.indexRequest = null;
      });
    }
    return this.indexRequest.promise;
  }

  private announceVisibility(path: string, before: unknown, after: unknown): void {
    const was = isHiddenValue(before);
    const now = isHiddenValue(after);
    if (was !== now) this.bus.emit({ type: "noteVisibilityChanged", path, hidden: now });
  }
}
