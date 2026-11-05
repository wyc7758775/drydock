// AssetService（应用服务）：附件（图片 / 手绘场景 / 白板 / 其他文件）的唯一写路径。
// UI 只发命令；"写完之后要通知谁"只在这里写一遍——以前散在 6 个组件里，谁记得谁写。
import { backend } from "../backend";
import type { SavedScene } from "../backend/types";
import type { EventBus } from "../domain/events";
import type { NoteService } from "./note-service";

export class AssetService {
  constructor(
    private bus: EventBus,
    private notes: NoteService
  ) {}

  /**
   * 保存画板场景。
   * - `name === null`：新建场景文件 → 发 assetCreated
   * - `pngBase64` 非空：预览 PNG 已重出 → 发 sceneSaved（笔记里的画板卡片据此刷新）
   * - 其余（自动保存场景 JSON）：内容变化，无订阅者，不发事件
   */
  async saveScene(
    name: string | null,
    sceneJson: string,
    pngBase64: string | null,
    folder?: string
  ): Promise<SavedScene> {
    const saved = await backend.saveScene(name, sceneJson, pngBase64, folder);
    if (name === null) {
      this.bus.emit({ type: "assetCreated", path: saved.scenePath });
    } else if (pngBase64) {
      this.bus.emit({ type: "sceneSaved", path: saved.scenePath });
    }
    return saved;
  }

  /** 写入非笔记文本附件（如 .canvas 白板 JSON）：覆盖已有内容，不产生新事实、不发事件 */
  async saveRaw(path: string, raw: string): Promise<void> {
    await backend.writeNote(path, raw);
  }

  /** 图片等附件存入 attachments/（撞名自动加序号），发 assetCreated */
  async saveImage(name: string, base64: string): Promise<string> {
    const { path } = await backend.saveAsset(name, base64);
    this.bus.emit({ type: "assetCreated", path });
    return path;
  }

  /**
   * 重命名附件：后缀随原文件（不让人手敲改后缀）。.excalidraw 的预览 .png 成对改名，
   * 所有笔记里指向它的引用同步改写，最后发 assetMoved（标签/树/画板卡片自己跟上）。
   */
  async rename(path: string, newStem: string): Promise<string> {
    const ext = path.match(/\.([^.]+)$/)?.[1] ?? "";
    const to = await backend.renamePath(path, ext ? `${newStem}.${ext}` : newStem);
    const pairs = [{ from: path, to }];
    if (/\.excalidraw$/i.test(path)) {
      const pngFrom = path.replace(/\.excalidraw$/i, ".png");
      try {
        pairs.push({ from: pngFrom, to: await backend.renamePath(pngFrom, `${newStem}.png`) });
      } catch {
        /* 没有预览 PNG 就跳过 */
      }
    }
    await this.notes.rewriteReferences(pairs);
    this.bus.emit({ type: "assetMoved", from: path, to });
    return to;
  }

  /** 附件移入回收站，发 assetTrashed（持有它的标签自行关闭） */
  async trash(path: string): Promise<void> {
    await backend.deletePath(path);
    this.bus.emit({ type: "assetTrashed", path });
  }
}
