// 编辑器粘贴 / 拖放时的图片识别与 HTML 改写（纯函数，只用 DOM 解析，不做 IO）。
// 落盘在应用层 AssetService.importImage / localizeImage，这里只负责认出来和打标记。
import { Fragment, Slice, type Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";

/** 图片节点上「刚粘进来、还没落到本地附件」的标记：节点属性 pending 的 DOM 形式（见 CustomImage） */
export const PENDING_ATTR = "data-drydock-pending";

/** 值得落到本地的图片来源：http(s) 外链与内联 data: 图 */
function isImportable(src: string): boolean {
  return /^(https?:|data:image\/)/i.test(src);
}

/** 剪贴板 / 拖放数据里的图片文件：截图、右键「复制图片」给的位图（名字都是 image.png，认 MIME 就行） */
export function imageFiles(dt: DataTransfer | null | undefined): File[] {
  if (!dt?.files) return [];
  return Array.from(dt.files).filter(
    (f) => f.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(f.name)
  );
}

/** 这段 HTML 是不是外部应用复制来的：本编辑器自己序列化的片段带 data-pm-slice */
export function isExternalHtml(html: string): boolean {
  return !html.includes("data-pm-slice");
}

/**
 * 外部网页复制来的 HTML：把要落到本地的 `<img>`（外链 / 内联）标上待导入标记，
 * 懒加载的真实地址（data-src）提前到 src。自己复制出来的片段原样放行。
 */
export function markExternalImages(html: string): string {
  if (!/<img[\s>]/i.test(html) || !isExternalHtml(html)) return html;
  const host = document.createElement("div");
  host.innerHTML = html;
  let changed = false;
  for (const el of Array.from(host.querySelectorAll("img"))) {
    // 懒加载的图：真地址在 data-src 里，src 往往是一张 1×1 的占位小图，所以网络地址优先
    const lazy = el.getAttribute("data-src") ?? el.getAttribute("data-original") ?? "";
    let src = el.getAttribute("src") ?? "";
    if (/^https?:/i.test(lazy)) src = lazy;
    if (!isImportable(src)) src = lazy;
    // 图片节点的解析规则优先读 data-src（保护节点视图里的 dataUrl）：外部网页的懒加载属性会顶掉 src
    if (el.hasAttribute("data-src")) {
      el.removeAttribute("data-src");
      changed = true;
    }
    if (isImportable(src)) {
      el.setAttribute("src", src);
      el.setAttribute(PENDING_ATTR, "1");
      changed = true;
    }
  }
  return changed ? host.innerHTML : html;
}

/**
 * 外部内容里图片前后常裹着空段落：网页把图片单独放在 `<p><img></p>` 里，解析出来是「空段落 + 图」，
 * 粘进来就成了图片上方的一段空白（markdown 存不下这种空段落，重载后它也会消失）。
 * 去掉紧挨着图片的空文字块，只看片段的顶层。
 */
export function dropEmptyParagraphsAroundImages(slice: Slice): Slice {
  const children: PMNode[] = [];
  const all = slice.content.content;
  let changed = false;
  for (let i = 0; i < all.length; i++) {
    const node = all[i];
    const besideImage =
      (all[i - 1]?.type.name === "image" || all[i + 1]?.type.name === "image") &&
      node.isTextblock &&
      node.content.size === 0;
    if (besideImage) changed = true;
    else children.push(node);
  }
  return changed ? Slice.maxOpen(Fragment.fromArray(children), true) : slice;
}

/**
 * 把光标放到 pos 处这个节点的后面：后面没有能落光标的段落（节点在文档末尾、或后面紧跟另一张图）
 * 就补一个空段落。图片插进文档后都要走这一步——留在「整张图选中」的状态，接着打字会把图替换掉
 */
export function caretAfterNode(tr: Transaction, pos: number, size: number) {
  const paragraph = tr.doc.type.schema.nodes.paragraph;
  if (!paragraph) return;
  const end = pos + size;
  const $end = tr.doc.resolve(end);
  if (!$end.nodeAfter?.isTextblock && $end.parent.canReplaceWith($end.index(), $end.index(), paragraph)) {
    tr.insert(end, paragraph.create());
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(end), 1));
}

/** 粘贴的内容以图片结尾时，编辑器会让这张图整张选中（见 caretAfterNode）。只认「粘贴」这一个来源，
 *  用户自己点选图片、或拖动图片后的选中状态不归它管 */
export function pasteEndsWithImage(trs: readonly Transaction[], state: EditorState) {
  const sel = state.selection;
  if (!trs.some((tr) => tr.getMeta("paste")) || !(sel instanceof NodeSelection)) return null;
  return sel.node.type.name === "image" ? sel : null;
}
