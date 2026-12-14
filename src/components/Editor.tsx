import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor as TiptapEditor } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import NoteToc from "./NoteToc";
import { subtreeMarkdown } from "../outline/parse";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { common, createLowlight } from "lowlight";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "tiptap-markdown";
import { backend } from "../backend";
import { useCustomCaret } from "./editorCaret";
import { useSettings, translate, currentLang } from "../i18n";
import type { SlashItem } from "./SlashMenu";
import { parseNote } from "../lib/frontmatter";
import { forEditor, forSave } from "../lib/markdown";
import { useDomain, useDirectoryVersion } from "../kernel";
import { sanitizeFileName } from "../lib/files";
import {
  CustomImage,
  EditorStateContext,
  EMPTY_SCENE_JSON,
  emitEditScene,
  VIEW_IMAGE_EVENT,
} from "./ExcalidrawBlock";
import { SmartTaskInput } from "./SmartTaskInput";
import { Wikilink, WikiPreviewCard, emitOpenNote } from "./WikiLink";
import { HomeEmbed } from "./HomeNodeEmbed";
import { AudioBlock } from "./AudioBlock";
import { NODE_MIME } from "./home/outlineKit";
import { requestOpenHome, requestZoomHome } from "../outline/home-bus";
import { createWikiLinkMenu } from "./WikiLinkMenu";
import PublishPanel from "./PublishPanel";
import ImageViewer, { type ViewerImage } from "./ImageViewer";
import { showContextMenu } from "./ContextMenu";
import { createSlashMenu } from "./SlashMenu";
import { MermaidCodeBlock } from "./MermaidCodeBlock";
import {
  caretAfterNode,
  dropEmptyParagraphsAroundImages,
  imageFiles,
  isExternalHtml,
  markExternalImages,
} from "./imagePaste";
import { I } from "./icons";

type SaveState = "saved" | "dirty" | "saving" | "error";
type View = "note" | "publish";

/** 插入图片，并把光标放到图后面的一段文字里。编辑器自带的 setImage 插完会让整张图留在「选中」状态，
 *  接着打字就把图替换掉了。at 不给就插在当前选区 */
function insertImage(editor: TiptapEditor, src: string, at?: number) {
  const image = editor.schema.nodes.image.create({ src });
  const sel = editor.state.selection;
  let from = at ?? sel.from;
  let to = at ?? sel.to;
  // 落点的两条规则与编辑器自带的插入一致，不留多余的空行：
  // 光标在空段落里 = 整段换成图；在一段文字的开头 = 图插在这一段前面
  const $from = editor.state.doc.resolve(from);
  if (from === to && $from.parent.isTextblock && !$from.parent.type.spec.code) {
    if (!$from.parent.childCount) {
      from -= 1;
      to += 1;
    } else if ($from.parentOffset === 0) {
      from = Math.max(0, from - 1);
    }
  }
  const tr = editor.state.tr.replaceWith(from, to, image);
  let end = from;
  tr.mapping.maps[tr.mapping.maps.length - 1]?.forEach((_s, _e, _newStart, newEnd) => {
    end = Math.max(end, newEnd);
  });
  caretAfterNode(tr, end - image.nodeSize, image.nodeSize);
  editor.view.dispatch(tr.scrollIntoView());
}

// 快捷键修饰键的显示名（苹果设备是 Command）
const MOD_KEY = /mac|iphone|ipad|ipod/i.test(
  (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ?? ""
)
  ? "⌘"
  : "Ctrl+";

/** 右键菜单「粘贴」等剪贴板读多久算读不到（毫秒）。到点只是先提示，读取结果晚到了照常贴 */
const CLIPBOARD_READ_TIMEOUT = 2000;

interface Props {
  initialPath: string;
  /** 是否为活动栏：Ctrl+S/E 快捷键只在活动栏生效 */
  active: boolean;
  /** 顶部左上角悬浮的阅读历史导航（作用于活动栏） */
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
}

export default function Editor({
  initialPath,
  active,
  canBack,
  canForward,
  onBack,
  onForward,
}: Props) {
  const { t } = useSettings();
  const { directory, notes: noteService, properties, assets: assetService, positions, sessions, bus, outline, plugins } = useDomain();
  useDirectoryVersion(); // 名录变化触发重渲染（双链存在性等）

  // 编辑会话：锁定模式 + 待落盘快照 + 阅读位置（领域登记簿按路径全局持有，
  // 多栏打开同一笔记共享锁定状态；见 domain/session.ts）
  const session = sessions.get(initialPath);
  const pathRef = useRef(initialPath);
  const titleRef = useRef("");
  const loadingRef = useRef(true);
  const savingRef = useRef(false);
  // 有没落盘的改动（权威在 dirtyRef，saveState 只是给界面看的镜像）
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [loaded, setLoaded] = useState(false);
  const [locked, setLocked] = useState(() => sessions.mode(initialPath) === "locked"); // 视图镜像（权威在 SessionBook）
  const [view, setView] = useState<View>("note");
  const [sceneRev, setSceneRev] = useState(0);
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; index: number } | null>(null);

  // wikilink 悬停预览（100ms 防抖后弹出，跟随链接下方；missing 表示目标不存在）
  const [wikiPreview, setWikiPreview] = useState<
    { name: string; path: string | null; top: number; left: number; missing?: boolean } | null
  >(null);
  const hoverWiki = useRef<{ el: Element | null; timer: number | undefined }>({
    el: null,
    timer: undefined,
  });
  const hideWikiPreview = () => {
    window.clearTimeout(hoverWiki.current.timer);
    hoverWiki.current.el = null;
    setWikiPreview(null);
  };

  // 名录（directory）由领域层事件驱动维护，这里不再自建名单；
  // "[[" 菜单候选、双链解析、缺失检测全部问它。

  /** 在当前笔记的同级目录创建笔记（服务发事件，名录/文件树自动更新） */
  const createNoteByName = useCallback(
    async (name: string): Promise<string | null> => {
      const dir = pathRef.current.split("/").slice(0, -1).join("/");
      return noteService.create(name, dir);
    },
    [noteService]
  );

  const wikiLinkExtension = useMemo(
    () =>
      createWikiLinkMenu(
        () => directory.visible(),
        (ed, item) => {
          if (item.kind === "note") {
            ed
              .chain()
              .focus()
              .insertContent({ type: "wikilink", attrs: { name: item.name } })
              .run();
            return;
          }
          void (async () => {
            const path = await createNoteByName(item.name);
            if (!path) return;
            ed
              .chain()
              .focus()
              .insertContent({ type: "wikilink", attrs: { name: sanitizeFileName(item.name) } })
              .run();
          })();
        }
      ),
    []
  );

  // 斜杠菜单里"图片/画板"两项的落点（延迟绑定到本组件的方法）
  const slashActionsRef = useRef<{ insertImage: () => void; insertScene: () => void } | null>(null);
  // 粘贴 / 拖放处理是编辑器创建时登记的，拿不到后续渲染里的方法：经这个中转取最新的
  const importRef = useRef<((blob: Blob, name: string, at?: number) => void) | null>(null);
  // 这一次粘贴的内容是不是外部应用复制来的（见 imagePaste.ts 的 isExternalHtml）
  const externalPasteRef = useRef(false);
  // 这一篇笔记的编辑器是否还在（落盘期间切走笔记、关栏时为 true）
  const goneRef = useRef(false);
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
    };
  }, []);

  titleRef.current = title;

  // 词条惰性求值：每次呼出菜单时读当前语言，切换语言即时生效且不重建编辑器
  const slashExtension = useMemo(
    () =>
      createSlashMenu((): SlashItem[] => {
        const s = (k: string) => translate(currentLang(), k);
        return [
          {
            title: s("slImage"),
            desc: s("slImageDesc"),
            icon: "🖼",
            keywords: "image tupian photo",
            onSelect: ({ editor, range }) => {
              editor.chain().focus().deleteRange(range).run();
              slashActionsRef.current?.insertImage();
            },
          },
          {
            title: s("slCanvas"),
            desc: s("slCanvasDesc"),
            icon: "✏",
            keywords: "huaban draw excalidraw shouhui",
            onSelect: ({ editor, range }) => {
              editor.chain().focus().deleteRange(range).run();
              slashActionsRef.current?.insertScene();
            },
          },
          {
            title: s("slVoice"),
            desc: s("slVoiceDesc"),
            icon: "🎙",
            keywords: "yuyin voice audio record luzhi mic luyin",
            onSelect: ({ editor, range }) =>
              editor
                .chain()
                .focus()
                .deleteRange(range)
                .insertContent({ type: "audioBlock", attrs: { src: null } })
                .run(),
          },
          {
            title: s("slTask"),
            desc: s("slTaskDesc"),
            icon: "☑",
            keywords: "todo task daiban",
            onSelect: ({ editor, range }) =>
              editor.chain().focus().deleteRange(range).toggleTaskList().run(),
          },
          {
            title: s("slCode"),
            desc: s("slCodeDesc"),
            icon: "{ }",
            keywords: "code daima",
            onSelect: ({ editor, range }) =>
              editor.chain().focus().deleteRange(range).toggleCodeBlock().run(),
          },
          {
            title: s("slMermaid"),
            desc: s("slMermaidDesc"),
            icon: "◇",
            keywords: "mermaid diagram liuchengtu shixutu chart tu",
            onSelect: ({ editor, range }) => {
              editor
                .chain()
                .focus()
                .deleteRange(range)
                .insertContent({
                  type: "codeBlock",
                  attrs: { language: "mermaid" },
                  content: [{ type: "text", text: s("slMermaidTemplate") }],
                })
                .run();
            },
          },
          {
            title: s("slQuote"),
            desc: s("slQuoteDesc"),
            icon: "❝",
            keywords: "quote yinyong",
            onSelect: ({ editor, range }) =>
              editor.chain().focus().deleteRange(range).toggleBlockquote().run(),
          },
          {
            title: s("slHr"),
            desc: s("slHrDesc"),
            icon: "―",
            keywords: "hr fengexian",
            onSelect: ({ editor, range }) =>
              editor.chain().focus().deleteRange(range).setHorizontalRule().run(),
          },
          {
            title: s("slH1"),
            desc: s("slH1Desc"),
            icon: "H1",
            keywords: "heading biaoti",
            onSelect: ({ editor, range }) =>
              editor.chain().focus().deleteRange(range).toggleHeading({ level: 1 }).run(),
          },
          {
            title: s("slH2"),
            desc: s("slH2Desc"),
            icon: "H2",
            keywords: "heading biaoti",
            onSelect: ({ editor, range }) =>
              editor.chain().focus().deleteRange(range).toggleHeading({ level: 2 }).run(),
          },
        ];
      }),
    []
  );

  const editor = useEditor({
    extensions: [
      SmartTaskInput,
      slashExtension,
      wikiLinkExtension,
      Wikilink,
      StarterKit.configure({ codeBlock: false }),
      MermaidCodeBlock.configure({
        lowlight: createLowlight(common),
        defaultLanguage: "plaintext",
      }),
      CustomImage,
      HomeEmbed,
      AudioBlock,
      TaskList,
      TaskItem.configure({ nested: true }),
      // 占位符用函数式读取当前语言（切换语言后无需重建编辑器）
      Placeholder.configure({
        placeholder: () => translate(currentLang(), "editorPlaceholder"),
      }),
      Markdown.configure({ html: false, breaks: false, linkify: false }),
    ],
    content: "",
    editorProps: {
      attributes: { class: "prose-note focus:outline-none", spellcheck: "false" },
      // 剪贴板里的位图（截图、右键「复制图片」）和图片文件：存进附件后在光标处插入。
      // 其余粘贴（含网页 HTML 里带的外链图，见 transformPastedHTML）交回编辑器默认行为
      handlePaste: (_view, event) => {
        const files = imageFiles(event.clipboardData);
        if (!files.length) return false;
        event.preventDefault();
        for (const f of files) importRef.current?.(f, f.name);
        return true;
      },
      // 图片文件落在正文：由滚动区的 onDrop 负责导入。这里只拦下编辑器的默认插入——
      // 拖拽自带的 text/html 会被它当成一张外链图再插一次
      handleDrop: (_view, event) => {
        if (!imageFiles(event.dataTransfer).length) return false;
        event.preventDefault();
        return true;
      },
      transformPastedHTML: (html) => {
        externalPasteRef.current = isExternalHtml(html);
        return markExternalImages(html);
      },
      // 只整理外部内容：自己复制出来的片段里，图片旁的空段落可能是用户有意留的
      transformPasted: (slice) => (externalPasteRef.current ? dropEmptyParagraphsAroundImages(slice) : slice),
      handleDOMEvents: {
        // 点击双链：目标存在则跳转（Ctrl/⌘+点击当前栏新标签，Ctrl+Shift+点击新栏）；已被删则当场重建并跳转
        click: (_view, event) => {
          const el = (event.target as HTMLElement).closest?.(".wikilink");
          const name = el?.getAttribute("data-name");
          if (!name) return false;
          const ctrl = (event as MouseEvent).ctrlKey || (event as MouseEvent).metaKey;
          const opts = { newTab: ctrl, newPane: ctrl && (event as MouseEvent).shiftKey };
          // Home 节点引用：打开 Home 并缩放到该节点
          const homeRef = /^Home#\^([\w-]+)$/.exec(name);
          if (homeRef) {
            requestOpenHome(opts);
            requestZoomHome({ blockId: homeRef[1] });
            return true;
          }
          const hit = directory.resolve(name);
          if (hit.kind === "resolved") {
            emitOpenNote(hit.path, opts);
            return true;
          }
          if (el?.hasAttribute("data-missing")) {
            void (async () => {
              const path = await createNoteByName(name);
              if (path) emitOpenNote(path, opts);
            })();
            return true;
          }
          return false;
        },
        // 悬停双链 100ms 后弹预览卡（在链接下方）；缺失的弹"点击创建"提示
        mouseover: (_view, event) => {
          const el = (event.target as HTMLElement).closest?.(".wikilink");
          const h = hoverWiki.current;
          if (el === h.el) return false; // 仍在同一个链接内
          h.el = el;
          window.clearTimeout(h.timer);
          if (!el) {
            setWikiPreview(null);
            return false;
          }
          const name = el.getAttribute("data-name");
          if (!name) return false;
          const r = el.getBoundingClientRect();
          const hit = directory.resolve(name);
          h.timer = window.setTimeout(() => {
            setWikiPreview({
              name,
              path: hit.kind === "resolved" ? hit.path : null,
              top: r.bottom + 8,
              left: r.left,
              missing: hit.kind === "dangling",
            });
          }, 100);
          return false;
        },
      },
    },
  });

  /** 落盘的唯一路径：标题≠文件名时先走应用服务改名（发 noteRenamed，名录/文件树/
   *  栏内标签路径全靠事件局部刷新），再写正文。防抖保存与卸载兜底共用，
   *  保证标题改动在任何出口（包括防抖窗口内切走笔记）都不丢。
   *  编辑器只拥有正文：属性区由属性服务原样保留（AGENTS.md「笔记属性约定」），
   *  属性面板 / 插件 / 外部工具改过的属性不会在这里被旧快照盖回去。 */
  const persist = useCallback(
    async (md: string) => {
      const fileTitle = decodeURIComponent(pathRef.current.split("/").pop() ?? "").replace(
        /\.md$/i,
        ""
      );
      const wanted = titleRef.current.trim();
      if (wanted && wanted !== fileTitle) {
        const safe = sanitizeFileName(wanted);
        if (safe) {
          const newPath = await noteService.rename(pathRef.current, safe);
          if (newPath) {
            pathRef.current = newPath;
          }
        }
      }
      await properties.saveBody(pathRef.current, md);
    },
    [noteService, properties]
  );

  const saveNow = useCallback(async () => {
    // 没有未保存的改动就不写盘：菜单里的「属性」「发布」、切阅读锁、Ctrl+S 都会先调这里，
    // 无条件写会把没动过的笔记的 updated 刷成今天
    if (!editor || !dirtyRef.current || savingRef.current || loadingRef.current || locked) return;
    savingRef.current = true;
    setSaveState("saving");
    try {
      const md = forSave((editor.storage as any).markdown.getMarkdown() as string);
      session.pendingMarkdown = null; // 已落盘，清掉快照
      await persist(md);
      dirtyRef.current = false;
      setSaveState("saved");
    } catch (err) {
      console.error(err);
      setSaveState("error");
    } finally {
      savingRef.current = false;
    }
  }, [editor, locked, persist]);

  // 待保存内容快照：编辑事件发生时（编辑器必然存活）立即留存 markdown 文本到会话对象，
  // 卸载兜底直接写快照——销毁中的编辑器再取内容会拿到旧文档。
  const editorRefLive = useRef<any>(null);
  editorRefLive.current = editor;

  const scheduleSave = useCallback(() => {
    if (loadingRef.current || locked) return;
    dirtyRef.current = true;
    setSaveState("dirty");
    try {
      session.pendingMarkdown = editorRefLive.current?.storage?.markdown?.getMarkdown();
    } catch {
      /* 快照失败则留给防抖保存 */
    }
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => void saveNow(), 1200);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveNow, locked]);

  // 载入笔记
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const { raw } = await backend.readNote(initialPath);
      if (cancelled) return;
      const { body } = parseNote(raw);
      loadingRef.current = true;
      setTitle(initialPath.split("/").pop()?.replace(/\.md$/i, "") ?? "");
      editor?.commands.setContent(forEditor(body));
      // 阅读位置恢复：setContent 同步完成后、浏览器绘制之前直接设置——
      // 首帧就在正确位置，不会出现"先顶部再跳下来"的闪动。
      // 图片/画板预览等异步资源会继续撑高内容，300ms / 1200ms 各静默校正一次
      if (scrollRef.current) {
        const target = positions.recall(initialPath);
        scrollRef.current.scrollTop = target;
        for (const delay of [300, 1200]) {
          window.setTimeout(() => {
            if (!cancelled && scrollRef.current) scrollRef.current.scrollTop = target;
            updateCaret(); // 异步资源撑高后光标坐标同步校正
          }, delay);
        }
      }
      // 把 alt 里的 Obsidian 宽度标记（![alt|300](src)）拆成 width 属性
      if (editor) {
        const tr = editor.state.tr;
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "image") {
            const m = String(node.attrs.alt || "").match(/^(.*)\|(\d+)$/);
            if (m) {
              tr.setNodeMarkup(pos, undefined, {
                ...node.attrs,
                alt: m[1],
                width: parseInt(m[2], 10),
              });
            }
          }
          return true;
        });
        if (tr.docChanged) {
          editor.view.dispatch(tr.setMeta("addToHistory", false));
        }
      }
      loadingRef.current = false;
      setLoaded(true);
    })().catch((e) => console.error("读取笔记失败", e));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath, editor]);

  // 自定义光标（3px 圆角短条，替代系统细光标）：见 editorCaret.ts
  const { caret, wrapRef: caretWrapRef, updateCaret, solid } = useCustomCaret(editor, locked);

  // 阅读位置记忆：滚动时实时写入内存 Map（不依赖卸载时序），刷新页面自然清空

  // 锁定 / 解锁
  useEffect(() => {
    editor?.setEditable(!locked);
  }, [editor, locked]);

  // 编辑事件 → 自动保存
  useEffect(() => {
    if (!editor) return;
    const cb = () => scheduleSave();
    editor.on("update", cb);
    return () => {
      editor.off("update", cb);
    };
  }, [editor, scheduleSave]);

  // 卸载兜底：防抖窗口内切走笔记时，把会话里编辑时刻的快照直接落盘（不碰已销毁的编辑器）。
  // 走 persist 而非裸 writeNote：标题/标签改动在防抖未到点时也一并生效，不会随切换丢失
  useEffect(() => {
    return () => {
      const md = session.pendingMarkdown;
      if (md === null) return;
      session.pendingMarkdown = null;
      void persist(forSave(md)).catch((e) => console.error("卸载兜底保存失败", e));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Workflowy 节点拖入（侧栏搜索行 / 大纲圆点跨视图）：**直接复制成正文**——
  // 取节点子树的 markdown 经 tiptap-markdown 解析后插入落点（非嵌入引用）。
  // drop 可能被 ProseMirror 在编辑器层截停（冒泡到不了 React onDrop），也可能被
  // 注入类通道跳层派发——统一挂在 window 捕获层（所有 drop 必经的第一站），
  // 按坐标判定落点归属本文档
  useEffect(() => {
    if (!editor) return;
    (window as unknown as { __ne?: unknown }).__ne = editor; // 调试：E2E 断言用，发布无影响
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes(NODE_MIME)) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      const dt = e.dataTransfer;
      if (!dt?.types.includes(NODE_MIME) || locked) return;
      const el = scrollRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const inside =
        e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) return; // 落点不在本文档滚动区：让别的实例/区域处理
      e.preventDefault();
      e.stopPropagation();
      let payload: { source?: string; address?: number[] };
      try {
        payload = JSON.parse(dt.getData(NODE_MIME));
      } catch {
        return;
      }
      const known =
        (payload.source === "search" || payload.source === "home") &&
        Array.isArray(payload.address);
      if (!known) return;
      const coords = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
      void (async () => {
        await outline.flush();
        const sub = outline.subtreeAt(payload.address!);
        if (!sub) return;
        const md = subtreeMarkdown(sub)
          // 插入的是正文内容而非待办：剥块引用锚、去掉 [] 复选框标记；
          // 完成态降级为 ~~删除线~~ 文字（信息保留，不带方框）
          .replace(/ \^[\w-]+$/gm, "")
          .replace(/^(\s*)- \[ \] /gm, "$1- ")
          .replace(/^(\s*)- \[x\] (.+)$/gm, "$1- ~~$2~~");
        const parser = (
          editor.storage as unknown as {
            markdown?: { parser?: { parse: (content: string) => string } };
          }
        ).markdown?.parser;
        const html = parser ? parser.parse(md) : md;
        // 不能走 insertContentAt(字符串)：tiptap-markdown 会把字符串再当 markdown
        // 转义成纯文本。解析成文档节点后直接插入事务
        const host = document.createElement("div");
        host.innerHTML = html;
        const parsed = PMDOMParser.fromSchema(editor.state.schema).parse(host);
        const at = coords?.pos ?? editor.state.selection.from;
        editor.view.dispatch(editor.state.tr.insert(at, parsed.content));
        editor.commands.focus();
        scheduleSave();
      })();
    };
    window.addEventListener("dragover", onDragOver, true);
    window.addEventListener("drop", onDrop, true);
    return () => {
      window.removeEventListener("dragover", onDragOver, true);
      window.removeEventListener("drop", onDrop, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, outline, locked]);

  // Ctrl/Cmd + S 立即保存；Ctrl/Cmd + E 锁定/解锁（与 Obsidian 一致）；
  // 锁定切换经 SessionBook 广播（下方镜像由 lockToggled 驱动，菜单/快捷键同一路径）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!active) return; // 多栏时快捷键只作用于活动栏
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "s") {
        e.preventDefault();
        void saveNow();
      } else if (k === "e") {
        e.preventDefault();
        void saveNow();
        sessions.toggle(pathRef.current); // lockToggled 事件驱动下方镜像更新
      }
    };
    const onLock = (ev: { type: string; path?: string; mode?: "editing" | "locked" }) => {
      if (ev.type !== "lockToggled" || ev.path !== pathRef.current) return;
      setLocked(ev.mode === "locked");
    };
    window.addEventListener("keydown", onKey);
    const offLock = bus.on("lockToggled", onLock as (e: import("../domain/events").DomainEvent) => void);
    return () => {
      window.removeEventListener("keydown", onKey);
      offLock();
    };
  }, [saveNow, active, sessions, bus]);

  // 图片请求查看 / 发布面板请求保存 / 画板保存后刷新笔记内预览
  useEffect(() => {
    const onViewImg = (e: Event) => {
      const clicked = (e as CustomEvent<string>).detail;
      // 收集当前笔记里的所有普通图片（不含画板预览）组成图片廊
      const imgs = [...document.querySelectorAll(".ProseMirror img")].filter(
        (im) => !(im.parentElement && (im.parentElement as HTMLElement).closest(".excalidraw-fig"))
      );
      const images: ViewerImage[] = imgs.map((im) => ({
        src: (im as HTMLImageElement).src,
        name: (im as HTMLImageElement).alt || undefined,
      }));
      const index = Math.max(0, images.findIndex((x) => x.src === clicked));
      if (images.length) setViewer({ images, index });
    };
    const onSave = () => void saveNow();
    const onSceneSaved = () => setSceneRev((v) => v + 1);
    window.addEventListener(VIEW_IMAGE_EVENT, onViewImg);
    const offSave = bus.on("saveRequested", onSave);
    const offScene = bus.on("sceneSaved", onSceneSaved);
    return () => {
      window.removeEventListener(VIEW_IMAGE_EVENT, onViewImg);
      offSave();
      offScene();
    };
  }, [saveNow, bus]);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const insertExcalidraw = useCallback(async () => {
    if (!editor || locked) return;
    const saved = await assetService.saveScene(null, EMPTY_SCENE_JSON, null);
    editor.chain().focus().setImage({ src: saved.scenePath }).run();
    // 新标签打开画板（保留当前笔记标签），关闭标签即回到笔记
    emitEditScene(saved.scenePath);
  }, [editor, locked, assetService]);

  // 斜杠菜单的两类特殊插入
  useEffect(() => {
    slashActionsRef.current = {
      insertImage: () => fileInputRef.current?.click(),
      insertScene: () => void insertExcalidraw(),
    };
  }, [insertExcalidraw]);

  // 图片导入排队：多张按来的顺序落盘、按顺序插入（并发时后完成的会插到前面）。
  // at 是落点（拖放时按坐标算）；不给就插在当前光标。
  // 落盘期间切走笔记或关掉这一栏就不再插入——文件已经在附件里，不往别的笔记里插
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const failedRef = useRef<{ blob: Blob; name: string; at?: number } | null>(null);
  // clipboard = 右键「粘贴」读不到剪贴板（没有读取权限），这时提示直接按 Ctrl+V
  const [importError, setImportError] = useState<"import" | "clipboard" | null>(null);

  const enqueueImage = useCallback(
    (blob: Blob, name: string, at?: number) => {
      if (!editor || locked) return;
      queueRef.current = queueRef.current.then(async () => {
        try {
          const path = await assetService.importImage(blob, name);
          if (goneRef.current) return;
          // 只插图、不抢焦点：用户还在这一栏，光标会跟着落到图后面；已经去别处了，这一栏的选区照样更新
          insertImage(editor, path, at);
          setImportError(null);
        } catch (err) {
          console.error("图片导入失败", err);
          failedRef.current = { blob, name, at };
          setImportError("import");
        }
      });
    },
    [editor, locked, assetService]
  );
  useEffect(() => {
    importRef.current = enqueueImage;
  }, [enqueueImage]);

  // 右键菜单的「粘贴」靠 navigator.clipboard 读剪贴板，要过权限这一关；Ctrl+V 走按键，不受影响。
  // 桌面 WebView2 没放行时，读取不报错也不返回（一直挂着），所以配一个看门狗：到点先提示，读到了再照常贴
  const pasteFromClipboard = useCallback(async () => {
    if (!editor) return;
    let settled = false;
    const watchdog = window.setTimeout(() => {
      if (!settled) setImportError("clipboard");
    }, CLIPBOARD_READ_TIMEOUT);
    try {
      let denied = false;
      let items: ClipboardItems = [];
      try {
        items = typeof navigator.clipboard?.read === "function" ? await navigator.clipboard.read() : [];
      } catch {
        denied = true; // 明确被拒；有的环境不给 read() 只给 readText()，下面接着试
      }
      for (const item of items) {
        // 先按类型读：剪贴板里是图片位图（截图、复制的图片）时 readText 什么都拿不到
        const imageType = item.types.find((ty) => ty.startsWith("image/"));
        if (imageType) {
          enqueueImage(await item.getType(imageType), "");
          setImportError(null);
          return;
        }
        if (item.types.includes("text/plain")) {
          const text = await (await item.getType("text/plain")).text();
          if (text) {
            editor.chain().focus().insertContent(text).run();
            setImportError(null);
            return;
          }
        }
      }
      const text = await navigator.clipboard.readText().catch(() => {
        denied = true;
        return "";
      });
      if (text) {
        editor.chain().focus().insertContent(text).run();
        setImportError(null);
      } else if (denied) {
        setImportError("clipboard");
      }
    } finally {
      settled = true;
      window.clearTimeout(watchdog);
    }
  }, [editor, enqueueImage]);

  if (!editor) return null;

  // ---- 视图切换：发布（整区推入，返回回到笔记） ----
  if (view === "publish") {
    return (
      <div className="view-swap h-full">
        <PublishPanel
          editor={editor}
          pathRef={pathRef}
          title={titleRef}
          onBack={() => setView("note")}
        />
      </div>
    );
  }

  // ---- 笔记视图 ----
  return (
    <EditorStateContext.Provider value={{ rev: sceneRev, locked }}>
      <div className="relative flex h-full flex-col">
        {/* 顶部左上角悬浮：返回 / 前进 / 更多操作（作用于本栏当前笔记） */}
        <div className="editor-nav-float">
          <button className="top-icon-btn" data-tip={t("navBack")} disabled={!canBack} onClick={onBack}>
            {I.back}
          </button>
          <button className="top-icon-btn" data-tip={t("navForward")} disabled={!canForward} onClick={onForward}>
            {I.forward}
          </button>
          <button
            className="top-icon-btn"
            data-tip={t("more")}
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              showContextMenu(Math.round(r.left), Math.round(r.bottom + 6), [
                {
                  label: locked
                    ? t("unlockEdit", { mod: `${MOD_KEY}E` })
                    : t("lockReading", { mod: `${MOD_KEY}E` }),
                  icon: locked ? I.unlock : I.lock,
                  onClick: () => {
                    void saveNow();
                    sessions.toggle(pathRef.current);
                  },
                },
                {
                  label: t("noteProperties"),
                  onClick: () => {
                    // 先把未落盘的改动写下去，面板读到的才是磁盘现状
                    void (async () => {
                      await saveNow();
                      plugins.ui.host.showProperties(pathRef.current);
                    })();
                  },
                },
                { separator: true },
                {
                  label: t("publishExportMenu"),
                  onClick: () => {
                    void (async () => {
                      await saveNow();
                      setView("publish");
                    })();
                  },
                },
                { separator: true },
                {
                  label: t("deleteNote"),
                  danger: true,
                  disabled: locked,
                  onClick: () => {
                    // 二级确认菜单（与第一级同位置弹出）
                    showContextMenu(Math.round(r.left), Math.round(r.bottom + 6), [
                      {
                        label: t("confirmTrash"),
                        danger: true,
                        onClick: () => {
                          // 事件驱动：名录/树/阅读位置/分栏（Workspace.clearPath）自动清理
                          void noteService.trash(pathRef.current);
                        },
                      },
                      { label: t("cancel") },
                    ]);
                  },
                },
              ]);
            }}
          >
            {I.more}
          </button>
        </div>

        {/* 右缘悬浮目录（浅色隐身，hover 点亮；可收起；窄区自动隐藏） */}
        <NoteToc editor={editor} scrollRef={scrollRef} />

        {/* 正文滚动区 */}
        {/* 正文滚动区 */}
        <div
          ref={scrollRef}
          className="relative min-h-0 flex-1 overflow-y-auto"
          onScroll={(e) => {
            positions.remember(pathRef.current, e.currentTarget.scrollTop);
            setWikiPreview(null); // 滚动时预览卡不再跟随，直接关
          }}
          onMouseLeave={hideWikiPreview}
          onContextMenu={(e) => {
            // 画板块有自己的菜单
            if ((e.target as HTMLElement).closest(".excalidraw-fig")) return;
            e.preventDefault();
            const { from, to, empty } = editor.state.selection;
            const selText = empty ? "" : editor.state.doc.textBetween(from, to, " ");
            if (locked) {
              showContextMenu(e.clientX, e.clientY, [
                { label: t("copy"), disabled: !selText, onClick: () => void navigator.clipboard.writeText(selText) },
                { label: t("selectAll"), onClick: () => editor.chain().focus().selectAll().run() },
              ]);
              return;
            }
            showContextMenu(e.clientX, e.clientY, [
              { label: t("undo"), disabled: !editor.can().undo(), onClick: () => editor.chain().focus().undo().run() },
              { label: t("redo"), disabled: !editor.can().redo(), onClick: () => editor.chain().focus().redo().run() },
              { separator: true },
              {
                label: t("cut"),
                disabled: !selText,
                onClick: async () => {
                  await navigator.clipboard.writeText(selText);
                  editor.chain().focus().deleteSelection().run();
                },
              },
              { label: t("copy"), disabled: !selText, onClick: () => void navigator.clipboard.writeText(selText) },
              {
                label: t("paste"),
                onClick: () => void pasteFromClipboard().catch((err) => console.error("粘贴失败", err)),
              },
              { separator: true },
              { label: t("bold"), checked: editor.isActive("bold"), onClick: () => editor.chain().focus().toggleBold().run() },
              { label: t("italic"), checked: editor.isActive("italic"), onClick: () => editor.chain().focus().toggleItalic().run() },
              { label: t("strike"), checked: editor.isActive("strike"), onClick: () => editor.chain().focus().toggleStrike().run() },
              { label: t("inlineCode"), checked: editor.isActive("code"), onClick: () => editor.chain().focus().toggleCode().run() },
              { separator: true },
              { label: t("selectAll"), onClick: () => editor.chain().focus().selectAll().run() },
            ]);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            // 注：Workflowy 节点拖入走上方捕获阶段的原生监听（PM 会截停编辑器内的
            // drop，React onDrop 收不到）；这里只处理图片文件
            const files = imageFiles(e.dataTransfer);
            if (!files.length || locked) return; // 锁定时不消费：照旧冒泡给全局拖放，按文件导入到文件夹
            // 已被编辑器消费（插图）：阻断冒泡，免得全局拖放再导一份进 vault
            e.stopPropagation();
            // 落在正文里就插在落点；后面的几张跟着插在上一张之后（不抢焦点、位置不传）
            const inDoc = (e.target as HTMLElement).closest?.(".ProseMirror");
            const at = inDoc ? editor.view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos : undefined;
            enqueueImage(files[0], files[0].name, at);
            for (const f of files.slice(1)) enqueueImage(f, f.name);
          }}
        >
          {/* 保存失败悬浮条（无顶栏设计；贴内容顶部居中） */}
          {saveState === "error" && (
            <div className="sticky top-0 z-20 mx-auto w-fit rounded-b-lg border border-red-300/50 bg-[var(--danger-bg)] px-3 py-1 text-xs text-red-600 dark:text-red-400">
              {t("saveErrorHint", { mod: MOD_KEY })}
              <button
                className="ml-2 underline underline-offset-2"
                onClick={() => void saveNow()}
              >
                {t("retry")}
              </button>
            </div>
          )}
          {importError && (
            <div className="sticky top-7 z-20 mx-auto w-fit rounded-b-lg border border-red-300/50 bg-[var(--danger-bg)] px-3 py-1 text-xs text-[var(--danger)]">
              {importError === "clipboard" ? t("clipboardReadFail", { mod: MOD_KEY }) : t("imageImportFail")}
              {importError === "import" && (
                <button
                  className="ml-2 underline underline-offset-2"
                  onClick={() => {
                    const failed = failedRef.current;
                    if (failed) enqueueImage(failed.blob, failed.name, failed.at);
                  }}
                >
                  {t("retry")}
                </button>
              )}
              <button className="ml-2 underline underline-offset-2" onClick={() => setImportError(null)}>
                {t("close")}
              </button>
            </div>
          )}
          <div ref={caretWrapRef} className={`relative mx-auto max-w-3xl px-8 py-10 ${locked ? "read-mode" : ""}`}>
            {caret && (
              <div
                className="caret-custom"
                style={{
                  top: caret.top,
                  left: caret.left,
                  width: caret.width,
                  height: caret.height,
                  background: caret.color,
                  transition: caret.transition || undefined,
                  animation: solid ? "none" : undefined,
                }}
              />
            )}
            <input
              className="serif w-full border-none bg-transparent py-1 text-3xl font-bold outline-none placeholder:text-faint"
              placeholder={t("untitled")}
              readOnly={locked}
              value={loaded ? title : ""}
              onChange={(e) => {
                setTitle(e.target.value);
                scheduleSave();
              }}
              // 失焦/回车立即落盘：改名即时生效（树/标签靠事件局部刷新），不等 1.2s 防抖
              onBlur={() => void saveNow()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
            <div className="mt-4">
              <EditorContent editor={editor} />
            </div>
          </div>
        </div>

        {/* 双链悬停预览卡 */}
        {wikiPreview && (
          <WikiPreviewCard
            key={wikiPreview.path ?? wikiPreview.name}
            name={wikiPreview.name}
            path={wikiPreview.path}
            top={wikiPreview.top}
            left={wikiPreview.left}
            missing={wikiPreview.missing}
          />
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            for (const f of Array.from(e.target.files ?? [])) enqueueImage(f, f.name);
            e.target.value = "";
          }}
        />
      </div>

      {/* 共用图片阅览器（图片廊） */}
      {viewer && (
        <ImageViewer
          images={viewer.images}
          index={viewer.index}
          onClose={() => setViewer(null)}
        />
      )}
    </EditorStateContext.Provider>
  );
}
