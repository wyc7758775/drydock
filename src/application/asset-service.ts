// AssetService（应用服务）：附件（图片 / 手绘场景 / 白板 / 其他文件）的唯一写路径。
// UI 只发命令；"写完之后要通知谁"只在这里写一遍——以前散在 6 个组件里，谁记得谁写。
import { backend } from "../backend";
import type { SavedScene } from "../backend/types";
import type { EventBus } from "../domain/events";
import type { NoteService } from "./note-service";
import { base64ToBytes, blobToBase64, dataUrlToBlob, normalizeImage } from "../lib/imageBlob";
import { fileStamp } from "../lib/stamp";

/** 没有信息量的文件名：浏览器给剪贴板位图、拖进来的网页图片自动起的名字（image.png），以及没有名字的下载。
 *  只收这些——用户自己起的 photo、截图 都算有名字，原样沿用 */
const GENERIC_NAME = /^(image|img|download|\d+)$/i;

/** 原名没信息量（或没有原名）时按导入时间起名；扩展名跟整理后的真实格式走 */
function imageFileName(name: string, ext: string): string {
  const stem = name.replace(/\.[^.]+$/, "").trim();
  return stem && !GENERIC_NAME.test(stem) ? `${stem}.${ext}` : `image-${fileStamp()}.${ext}`;
}

/** 地址最后一段是带图片扩展名的文件名时用它（落盘前后端会清洗字符），否则当作没有原名 */
function nameFromUrl(url: string): string {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
    return /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(last) ? last : "";
  } catch {
    return "";
  }
}

export class AssetService {
  /** 正在落到本地的外链 / 内联图：同一地址并发只下一次、只落一份 */
  private readonly localizing = new Map<string, Promise<string>>();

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

  /** 导入一张图片到 attachments/：剪贴板位图、粘贴或拖放的图片文件、网页内联图。
   *  先按文件头认格式，后端存不下的（bmp / avif…）转成 PNG；不是图片就抛错。发 assetCreated */
  async importImage(blob: Blob, name: string): Promise<string> {
    const { blob: out, ext } = await normalizeImage(blob);
    return this.saveImage(imageFileName(name, ext), await blobToBase64(out));
  }

  /** 把一张不在库里的图片落成本地附件，返回库内路径：内联 data: 图直接解码，
   *  外链交给后端下载（不受页面跨域与防盗链 Referer 限制）。拉不回来就抛错，由调用方决定去留 */
  localizeImage(url: string): Promise<string> {
    const inflight = this.localizing.get(url);
    if (inflight) return inflight;
    const done = this.pullImage(url).finally(() => this.localizing.delete(url));
    this.localizing.set(url, done);
    return done;
  }

  private async pullImage(url: string): Promise<string> {
    if (/^data:/i.test(url)) return this.importImage(dataUrlToBlob(url), "");
    const { base64, mime } = await backend.fetchRemoteImage(url);
    return this.importImage(new Blob([base64ToBytes(base64)], { type: mime }), nameFromUrl(url));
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
