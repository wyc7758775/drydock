// 图片字节的识别与整理（纯浏览器能力，不碰磁盘）：粘贴、拖放、下载来的图片在落盘前先在这里认格式——
// 剪贴板位图的 MIME 不可靠，网络图片的 Content-Type 可能缺失或说谎。

/** 后端存得下的图片格式（与 save_asset 的白名单一致）；其余格式导入时转成 PNG */
const KEPT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

const ascii = (b: Uint8Array, at: number, s: string): boolean => {
  for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
  return true;
};

/** 按文件头认图片格式（传入开头 1KB 左右即可）；认不出返回 null */
export function sniffImageMime(head: Uint8Array): string | null {
  if (head.length >= 8 && ascii(head, 0, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.length >= 6 && (ascii(head, 0, "GIF87a") || ascii(head, 0, "GIF89a"))) return "image/gif";
  if (head.length >= 12 && ascii(head, 0, "RIFF") && ascii(head, 8, "WEBP")) return "image/webp";
  if (head.length >= 2 && ascii(head, 0, "BM")) return "image/bmp";
  if (head.length >= 12 && ascii(head, 4, "ftyp")) {
    if (ascii(head, 8, "avif")) return "image/avif";
    if (ascii(head, 8, "heic") || ascii(head, 8, "heix")) return "image/heic";
  }
  if (head.length >= 4 && head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0) return "image/x-icon";
  // SVG 是文本：去掉 BOM 与空白后以 < 开头，并且开头一段里确实有 <svg
  const text = new TextDecoder().decode(head).replace(/^\uFEFF/, "").trimStart();
  if (text.startsWith("<") && /<svg[\s>]/i.test(text)) return "image/svg+xml";
  return null;
}

/** 解码后重新编码成 PNG（存不下的 bmp / avif / ico 用）；浏览器解不了（heic、没有尺寸的 svg）就抛错 */
async function decodeToPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法解码图片");
    ctx.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("无法解码图片");
    return png;
  } finally {
    bitmap.close();
  }
}

export interface NormalizedImage {
  blob: Blob;
  ext: string;
}

/** 把一张图片整理成后端存得下的格式；不是图片就抛错。
 *  原样保留只看文件头。声明的 MIME 类型不可信：按扩展名选进来的文件都会自称 image/png（内容却可能什么都不是），
 *  所以它最多用来决定「交给你解码试试」，解码不过就是不是图片 */
export async function normalizeImage(blob: Blob): Promise<NormalizedImage> {
  const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
  const sniffed = sniffImageMime(head);
  const kept = sniffed ? KEPT[sniffed] : undefined;
  if (kept) return { blob, ext: kept };
  const declared = blob.type.split(";")[0].trim().toLowerCase();
  if (sniffed || declared.startsWith("image/")) return { blob: await decodeToPng(blob), ext: "png" };
  throw new Error("不是图片");
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    // split 取逗号后段；dataURL 的 base64 部分不含逗号，安全
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error ?? new Error("读取失败"));
    r.readAsDataURL(blob);
  });
}

// 返回类型写明 ArrayBuffer：Blob 构造器不收可能是 SharedArrayBuffer 的视图
export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** data: URL → Blob；不是 data: 地址抛错 */
export function dataUrlToBlob(url: string): Blob {
  const m = /^data:([^,]*),([\s\S]*)$/.exec(url);
  if (!m) throw new Error("不是内联图片");
  const isBase64 = /;base64$/i.test(m[1]);
  const type = m[1].replace(/;base64$/i, "");
  const bytes = isBase64 ? base64ToBytes(m[2]) : new TextEncoder().encode(decodeURIComponent(m[2]));
  return new Blob([bytes], { type });
}
