// 笔记属性面板：frontmatter 的唯一界面入口。编辑器「⋯」菜单、文件树右键、插件（ctx.ui.openProperties）
// 打开的都是这一个。表单模式逐键编辑——只动被改的那个键，其余字节不变；源码模式整段编辑，YAML 写坏不落盘。
// 加属性时属性名是「下拉选已有的 + 敲新名字回车新建」，已有的来自全库索引；
// 值按类型给组件：开关、日期（日期组件，存 YYYY-MM-DD）、标签（多选下拉）、其余文本或 YAML 多行框。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import yaml from "js-yaml";
import type { FrontmatterView } from "../application/property-service";
import { isDateText, isoDate, localDateOf, parseFrontmatterText } from "../lib/frontmatter";
import { useSettings } from "../i18n";
import { useDomain } from "../kernel";
import { WfDatePicker } from "./home/WfDatePicker";
import { I } from "./icons";

type TFunc = ReturnType<typeof useSettings>["t"];

const NO_TAGS: string[] = [];
const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** 文本 → YAML 值；日期样的字符串保持为字符串（用户输入的 "2026-12-11" 不该被当成时间戳） */
function parseValue(text: string): unknown {
  const v = yaml.load(text);
  return v instanceof Date ? text : v;
}

/** 手敲的日期一律存成 YYYY-MM-DD：完整 ISO 时间串换算成本地日期；
 *  月、日没补零的写法（2026-12-3 / 2026/12/3）补零。不是真实存在的日子返回 "" */
function typedDay(text: string): string {
  const bare = text.trim().replace(/^["']|["']$/g, "");
  const full = isDateText(bare) ? localDateOf(bare) : "";
  const m = full
    ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(full)
    : /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(bare);
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // 2 月 30 日这种不存在的日子不认
  const real =
    d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]);
  return real ? isoDate(d) : "";
}

/** 解析一个键当前的值：显示用文本、是不是布尔 / 日期 / 标签清单、是否多行、是否带引号的字符串 */
function describe(key: string, valueText: string) {
  let parsed: unknown;
  let failed = false;
  try {
    parsed = yaml.load(valueText);
  } catch {
    // 解析不了的值按原文交给多行框，不让一个坏值拖垮整个面板
    failed = true;
    parsed = valueText;
  }
  const isBool = parsed === true || parsed === false;
  // 裸日期被 YAML 读成时间戳；带引号的 ISO 日期是字符串，两种都当日期
  const isDate = parsed instanceof Date || (typeof parsed === "string" && isDateText(valueText));
  // tags 是纯文本清单时用多选下拉；写成了别的东西（对象、嵌套结构）退回多行框
  const isTags = key === "tags" && (parsed == null || (Array.isArray(parsed) && parsed.every((x) => typeof x === "string")));
  const block =
    !isBool && !isDate && !isTags && (failed || Array.isArray(parsed) || (parsed !== null && typeof parsed === "object"));
  // 带引号的字符串再敲值仍按文本存。新建的属性初值是 ""，不算：否则之后敲 true / 3 都会存成字符串
  const quotedString = typeof parsed === "string" && parsed !== "" && /^["']/.test(valueText.trim());
  return {
    parsed,
    isBool,
    isDate,
    isTags,
    block,
    asString: quotedString,
    // 日期只显示到日：完整的 ISO 时间串人看不懂，时区也容易差一天
    display: isDate ? localDateOf(valueText) : typeof parsed === "string" ? parsed : block ? valueText : valueText.trim(),
  };
}

/** 挂在 body 上的浮层（属性名下拉 / 日期选择器）：面板本体在滚动容器里，就地展开会被裁掉。
 *  位置在挂载后量着写：先出现在锚点下方，下方放不下再翻到上方 */
function FloatBox({
  anchor,
  width,
  bare = false,
  children,
}: {
  anchor: DOMRect;
  width: number;
  /** 里面自带边框和底色的组件（日期选择器）不再套一层 */
  bare?: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
    let top = anchor.bottom + 4;
    if (top + h > window.innerHeight - 8) top = Math.max(8, anchor.top - h - 4);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.visibility = "visible";
  }, [anchor, width]);
  return createPortal(
    <div
      ref={ref}
      className={`props-pop${bare ? " is-bare" : ""}`}
      style={{ width, visibility: "hidden" }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body
  );
}

/** 值输入框：文本 + 可选的日历按钮（点开是日期组件） */
function ValueInput({
  value,
  onChange,
  calendar,
  placeholder,
  t,
  onBlur,
  onEnter,
  onPick,
  inputRef,
}: {
  value: string;
  onChange: (text: string) => void;
  calendar: boolean;
  placeholder?: string;
  t: TFunc;
  onBlur?: () => void;
  onEnter?: () => void;
  /** 在日期组件里选了一天：给出去由调用方决定是立即提交还是只回填 */
  onPick?: (day: string) => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const ownRef = useRef<HTMLInputElement | null>(null);
  const inputRefUsed = inputRef ?? ownRef;
  return (
    <div className="props-value">
      <input
        ref={inputRefUsed}
        className="props-input"
        value={value}
        spellCheck={false}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            if (onEnter) onEnter();
            else e.currentTarget.blur();
          }
        }}
      />
      {calendar && (
        <>
          <button
            type="button"
            className="top-icon-btn props-cal"
            aria-label={t("propsPickDate")}
            title={t("propsPickDate")}
            // 不抢输入框焦点：失焦会触发提交
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
          >
            {I.calendar}
          </button>
          {anchor && (
            <FloatBox anchor={anchor} width={252} bare>
              <WfDatePicker
                today={new Date()}
                initial={dateOf(value)}
                onPick={(d) => {
                  const day = isoDate(d);
                  onChange(day);
                  setAnchor(null);
                  onPick?.(day);
                  // 日历收起后焦点会掉到页面上：还回输入框，接着按回车就能添加
                  inputRefUsed.current?.focus();
                }}
                onClose={() => setAnchor(null)}
              />
            </FloatBox>
          )}
        </>
      )}
    </div>
  );
}

function dateOf(text: string): Date | undefined {
  const day = localDateOf(text);
  if (!day) return undefined;
  return new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
}

function ValueEditor({
  initial,
  block,
  calendar,
  t,
  onCommit,
  inputRef,
}: {
  initial: string;
  block: boolean;
  calendar: boolean;
  t: TFunc;
  onCommit: (text: string) => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const [text, setText] = useState(initial);
  const [synced, setSynced] = useState(initial);
  // 值被换掉时（比如刚在日期组件里选了一天）跟着换成新值。
  // 不靠父级换 key 重建：重建会让输入框丢焦点
  if (synced !== initial) {
    setSynced(initial);
    setText(initial);
  }
  const commit = () => {
    if (text !== initial) onCommit(text);
  };
  if (block) {
    return (
      <textarea
        className="props-input"
        value={text}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
      />
    );
  }
  // 选中日期立即提交（和开关一样是点一下就生效）；手敲的失焦才提交
  return (
    <ValueInput
      value={text}
      onChange={(v) => setText(v)}
      calendar={calendar}
      t={t}
      onBlur={commit}
      onPick={onCommit}
      inputRef={inputRef}
    />
  );
}

/** 属性名输入：聚焦就列出全库在用的属性名（按用的笔记数排序），敲字过滤；
 *  ↑↓ 选中一项回车 = 选它并跳到值输入框；没有高亮项时回车 = 用敲的名字新建 */
function KeyCombo({
  value,
  onChange,
  known,
  taken,
  placeholder,
  t,
  onChosen,
  onSubmit,
  onOpen,
}: {
  value: string;
  onChange: (text: string) => void;
  known: Array<{ key: string; count: number }>;
  /** 这篇笔记已有的属性名：不重复列 */
  taken: Set<string>;
  placeholder: string;
  t: TFunc;
  onChosen: () => void;
  onSubmit: () => void;
  /** 聚焦时通知外层去拉全库属性名 */
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const typed = value.trim();
  const query = typed.toLowerCase();
  const options = known.filter((k) => !taken.has(k.key) && (query === "" || k.key.toLowerCase().includes(query)));
  // 敲了一个清单里没有的名字：清单顶上放一行「回车新建」，它是第 0 项
  const canCreate = typed !== "" && !taken.has(typed) && !known.some((k) => k.key === typed);
  const total = options.length + (canCreate ? 1 : 0);

  // 聚焦和点击都开清单：加完一个属性后输入框还留着焦点，再点一下要能重新展开
  const showList = (el: HTMLInputElement) => {
    setAnchor(el.getBoundingClientRect());
    setOpen(true);
    setHi(-1);
    onOpen();
  };

  const choose = (i: number) => {
    setOpen(false);
    // 没有高亮项时回车 = 用敲进去的名字直接新建
    if (i < 0) return onSubmit();
    if (canCreate && i === 0) return onSubmit();
    const opt = options[i - (canCreate ? 1 : 0)];
    if (!opt) return;
    onChange(opt.key);
    onChosen();
  };

  return (
    <div className="props-combo">
      <input
        className="props-input"
        placeholder={placeholder}
        value={value}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          onChange(e.target.value);
          setHi(-1);
        }}
        onFocus={(e) => showList(e.currentTarget)}
        onClick={(e) => showList(e.currentTarget)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && open) {
            e.stopPropagation();
            setOpen(false);
          } else if (e.key === "ArrowDown" && total > 0) {
            e.preventDefault();
            setHi((h) => (h + 1) % total);
          } else if (e.key === "ArrowUp" && total > 0) {
            e.preventDefault();
            setHi((h) => (h - 1 + total) % total);
          } else if (e.key === "Enter") {
            choose(hi);
          }
        }}
      />
      {open && total > 0 && anchor && (
        <FloatBox anchor={anchor} width={Math.max(anchor.width, 200)}>
          <div className="props-combo-list" role="listbox">
            {canCreate && (
              <button
                type="button"
                className={`props-combo-item props-combo-create${hi === 0 ? " is-hi" : ""}`}
                onMouseEnter={() => setHi(0)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(0)}
              >
                <span className="props-combo-key">{t("propsKeyCreate", { key: typed })}</span>
              </button>
            )}
            {options.map((k, i) => {
              const at = i + (canCreate ? 1 : 0);
              return (
                <button
                  type="button"
                  key={k.key}
                  className={`props-combo-item${hi === at ? " is-hi" : ""}`}
                  onMouseEnter={() => setHi(at)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(at)}
                >
                  <span className="props-combo-key">{k.key}</span>
                  <span className="props-combo-count">{t("propsKeyUsage", { n: k.count })}</span>
                </button>
              );
            })}
          </div>
        </FloatBox>
      )}
    </div>
  );
}

/** 标签多选：已选的是可删的标签块；输入框敲字过滤全库标签，↑↓ 选中回车或直接回车添加（新标签也能加）。
 *  增删当场调 onSave 落盘；本地先按新清单显示，不等磁盘，写失败了再退回磁盘现状 */
function TagsInput({
  selected,
  known,
  onSave,
  placeholder,
  t,
  onOpen,
  inputRef,
}: {
  selected: string[];
  known: Array<{ tag: string; count: number }>;
  /** 写不进去要抛出来：组件据此把本地清单退回去 */
  onSave: (tags: string[]) => Promise<void>;
  placeholder: string;
  t: TFunc;
  /** 聚焦时通知外层去拉全库标签 */
  onOpen: () => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const [tags, setTags] = useState(selected);
  const [prev, setPrev] = useState(selected);
  // 磁盘现状变了（别处改了这篇笔记）才跟着走；自己写入途中本地清单是超前的，不拿旧值去比
  if (!sameTags(prev, selected)) {
    setPrev(selected);
    setTags(selected);
  }
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const typed = text.trim();
  const query = typed.toLowerCase();
  const options = known.filter((k) => !tags.includes(k.tag) && (query === "" || k.tag.toLowerCase().includes(query)));
  const canCreate = typed !== "" && !tags.includes(typed) && !known.some((k) => k.tag === typed);
  const total = options.length + (canCreate ? 1 : 0);

  const apply = (next: string[]) => {
    setTags(next);
    void onSave(next).catch(() => setTags(selected));
  };
  const add = (tag: string) => {
    const v = tag.trim();
    if (!v || tags.includes(v)) return;
    apply([...tags, v]);
    setText("");
    setHi(-1);
  };
  const pick = (i: number) => {
    if (i < 0 || (canCreate && i === 0)) return add(typed);
    const opt = options[i - (canCreate ? 1 : 0)];
    if (opt) add(opt.tag);
  };
  // 聚焦和点击都开清单；下拉对齐整行标签框，而不是行尾那一小截输入框
  const showTags = (el: HTMLInputElement) => {
    setAnchor((box.current ?? el).getBoundingClientRect());
    setOpen(true);
    setHi(-1);
    onOpen();
  };

  return (
    <div className="props-tags" ref={box}>
      {tags.map((tag) => (
        <span className="props-tag" key={tag}>
          {tag}
          <button
            type="button"
            className="props-tag-x"
            aria-label={t("propsTagRemove", { tag })}
            onClick={() => apply(tags.filter((x) => x !== tag))}
          >
            {I.close}
          </button>
        </span>
      ))}
      <div className="props-combo">
        <input
          ref={inputRef}
          className="props-input props-tag-input"
          value={text}
          spellCheck={false}
          autoComplete="off"
          placeholder={placeholder}
          onChange={(e) => {
            setText(e.target.value);
            setHi(-1);
          }}
          onFocus={(e) => showTags(e.currentTarget)}
          onClick={(e) => showTags(e.currentTarget)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && open) {
              e.stopPropagation();
              setOpen(false);
            } else if (e.key === "ArrowDown" && total > 0) {
              e.preventDefault();
              setHi((h) => (h + 1) % total);
            } else if (e.key === "ArrowUp" && total > 0) {
              e.preventDefault();
              setHi((h) => (h - 1 + total) % total);
            } else if (e.key === "Enter") {
              pick(hi);
            } else if (e.key === "Backspace" && text === "" && tags.length > 0) {
              apply(tags.slice(0, -1));
            }
          }}
        />
      </div>
      {open && total > 0 && anchor && (
        <FloatBox anchor={anchor} width={anchor.width}>
          <div className="props-combo-list" role="listbox">
            {canCreate && (
              <button
                type="button"
                className={`props-combo-item props-combo-create${hi === 0 ? " is-hi" : ""}`}
                onMouseEnter={() => setHi(0)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(0)}
              >
                <span className="props-combo-key">{t("propsKeyCreate", { key: typed })}</span>
              </button>
            )}
            {options.map((k, i) => {
              const at = i + (canCreate ? 1 : 0);
              return (
                <button
                  type="button"
                  key={k.tag}
                  className={`props-combo-item${hi === at ? " is-hi" : ""}`}
                  onMouseEnter={() => setHi(at)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(at)}
                >
                  <span className="props-combo-key">{k.tag}</span>
                  <span className="props-combo-count">{t("propsKeyUsage", { n: k.count })}</span>
                </button>
              );
            })}
          </div>
        </FloatBox>
      )}
    </div>
  );
}

function PropertiesDrawer({
  path,
  closing,
  onClose,
  onClosed,
}: {
  path: string;
  closing: boolean;
  /** 请求关闭（由持有者把 path 置空） */
  onClose: () => void;
  /** 退场动画播完，可以卸载了 */
  onClosed: () => void;
}) {
  const { t } = useSettings();
  const { properties, bus } = useDomain();
  const [view, setView] = useState<FrontmatterView | null>(null);
  const [mode, setMode] = useState<"form" | "source">("form");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  // 全库在用的属性名 / 标签：对应的输入框聚焦时拉一次（后端只读文件头且带缓存）
  const [known, setKnown] = useState<Array<{ key: string; count: number }>>([]);
  const [knownTags, setKnownTags] = useState<Array<{ tag: string; count: number }>>([]);
  const valueInput = useRef<HTMLInputElement | null>(null);
  const tagsInput = useRef<HTMLInputElement | null>(null);
  // 刚新建的属性：它那一行出现时把焦点交给它的值输入框
  const wantFocus = useRef<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const k = wantFocus.current;
    if (!k) return;
    wantFocus.current = null;
    bodyRef.current
      ?.querySelector<HTMLInputElement>(`.props-row[data-key="${CSS.escape(k)}"] .props-value input`)
      ?.focus();
  }, [view]);
  const writing = useRef(false);
  // 外部保存到达时用来判断「用户正在编辑的源码有没有未保存改动」的快照；提交后再同步，不在渲染期读写 ref
  const latest = useRef({ view, draft, mode });
  useEffect(() => {
    latest.current = { view, draft, mode };
  });
  const noteName = path.split("/").pop() ?? path;

  const load = async () => {
    const v = await properties.readText(path);
    setView(v);
    setDraft(v.text);
    return v;
  };

  // 抽屉按 path 作 key，换笔记即重挂载：这里的初态就是每个笔记的初态，只需发起首次读取；
  // 读不到（笔记刚被删等）按空属性区显示
  useEffect(() => {
    let alive = true;
    void properties.readText(path).then(
      (v) => {
        if (!alive) return;
        setView(v);
        setDraft(v.text);
      },
      () => {
        if (alive) setView({ text: "", valid: false, keys: [] });
      }
    );
    return () => {
      alive = false;
    };
  }, [properties, path]);

  // 别处（看板 / 外部工具）改了这篇笔记：自己写的那次不重读，其余重读以对齐磁盘；
  // 源码模式里有未保存的改动时不覆盖用户正在编辑的内容
  useEffect(() => {
    const off = bus.on("noteContentSaved", (e) => {
      if (e.type !== "noteContentSaved" || e.path !== path || writing.current) return;
      void properties.readText(path).then((v) => {
        const cur = latest.current;
        setView(v);
        if (cur.mode === "source" && cur.draft === cur.view?.text) setDraft(v.text);
      });
    });
    return off;
  }, [bus, properties, path]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 属性名下拉 / 日期选择器开着时，Esc 只关它们（它们自己处理），不关整个面板
      if (e.key === "Escape" && !document.querySelector(".props-pop")) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((n) => (n === msg ? null : n)), 1500);
  };

  /** rethrow：调用方要自己知道写失败了（比如标签多选要把本地显示退回去） */
  const run = async (job: () => Promise<void>, rethrow = false) => {
    writing.current = true;
    try {
      await job();
      setError(null);
      await load();
    } catch (e) {
      setError(e instanceof Error && e.message ? t("propsSaveFailed", { err: e.message }) : t("propsInvalid"));
      // 没写进去就让表单回到磁盘现状；源码模式除外，用户的草稿要留着
      if (latest.current.mode === "form") void load().catch(() => {});
      if (rethrow) throw e;
    } finally {
      writing.current = false;
    }
  };

  const commit = (key: string, text: string, kind: "bool" | "date" | "block" | "text", asString: boolean) => {
    // 多行值只去尾部空白：首行的缩进是 YAML 结构的一部分（"  - a\n  - b" 一旦 trim 就并成一项）
    const raw = kind === "block" ? text.trimEnd() : text.trim();
    if (raw === "") return void run(() => properties.patch(path, { [key]: undefined }));
    let value: unknown;
    // 敲的是日期（多行框除外）一律存成 YYYY-MM-DD 的字符串，那一行也就成了日期行；其余按原文的 YAML 存
    const day = kind === "block" ? "" : typedDay(raw);
    if (day) value = day;
    else {
      try {
        value = asString ? raw.replace(/^["']|["']$/g, "") : parseValue(raw);
      } catch {
        setError(t("propsInvalid"));
        return;
      }
    }
    return void run(() => properties.patch(path, { [key]: value }));
  };

  const add = () => {
    const k = newKey.trim();
    if (!k) return;
    if (view?.keys.some((x) => x.key === k)) return setError(t("propsKeyExists"));
    if (!/^[^'"\s#?-][^:]*$/.test(k)) return setError(t("propsKeyInvalid"));
    const raw = newValue.trim();
    let value: unknown = "";
    if (raw) {
      // 敲的是日期就按日期存（新加的属性也能用日期组件）
      const day = typedDay(raw);
      try {
        value = day || parseValue(raw);
      } catch {
        return setError(t("propsInvalid"));
      }
    }
    // 焦点接着落到新那一行的值上：敲完名字回车，直接敲值
    wantFocus.current = k;
    void run(async () => {
      await properties.patch(path, { [k]: value });
      setNewKey("");
      setNewValue("");
    }, true).catch(() => {
      wantFocus.current = null;
    });
  };

  const loadKeys = () => {
    void properties.knownKeys().then(setKnown, () => {});
  };
  const loadTags = () => {
    void properties.knownTags().then(setKnownTags, () => {});
  };
  // 新加的那行属性名敲的是 tags：值一格直接换成标签多选，选第一个标签时就建好这个属性
  const addingTags = newKey.trim() === "tags" && !view?.keys.some((x) => x.key === "tags");
  const saveNewTags = (tags: string[]) =>
    run(async () => {
      await properties.patch(path, { tags });
      setNewKey("");
      setNewValue("");
    }, true);

  const saveSource = async () => {
    // 先在面板里验一遍：写坏了给中文提示，不让服务层的英文异常直接上屏
    const trimmed = draft.trim();
    if (trimmed && parseFrontmatterText(trimmed) === null) return setError(t("propsInvalid"));
    await run(async () => {
      await properties.replaceText(path, draft);
      flash(t("propsSaved"));
    });
  };

  const sourceDirty = mode === "source" && draft !== view?.text;
  const exists = view !== null && (view.keys.length > 0 || view.text.trim() !== "");

  return createPortal(
    <div className={`props-mask${closing ? " is-closing" : ""}`} onMouseDown={onClose}>
      <aside
        className={`props-drawer${closing ? " is-closing" : ""}`}
        role="dialog"
        aria-label={t("noteProperties")}
        onMouseDown={(e) => e.stopPropagation()}
        onAnimationEnd={(e) => {
          if (closing && e.target === e.currentTarget) onClosed();
        }}
      >
        <div className="props-head">
          <span className="props-title">{t("noteProperties")}</span>
          <span className="props-path">{noteName}</span>
          <button className="top-icon-btn" onClick={onClose} aria-label={t("closeEsc")}>
            {I.close}
          </button>
        </div>

        <div className="props-bar">
          <div className="seg">
            <button
              className={`seg-item${mode === "form" ? " active" : ""}`}
              disabled={sourceDirty}
              onClick={() => setMode("form")}
            >
              {t("propsModeForm")}
            </button>
            <button
              className={`seg-item${mode === "source" ? " active" : ""}`}
              onClick={() => {
                setDraft(view?.text ?? "");
                setMode("source");
              }}
            >
              {t("propsModeSource")}
            </button>
          </div>
          <span className="flex-1" />
          {notice && <span className="text-xs text-faint">{notice}</span>}
        </div>

        {error && <div className="props-error">{error}</div>}

        {mode === "source" ? (
          <div className="props-body">
            <textarea
              className="props-input props-source"
              value={draft}
              spellCheck={false}
              placeholder={t("propsSourcePh")}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className="mt-3 flex gap-2">
              <button className="btn-primary" disabled={!sourceDirty} onClick={() => void saveSource()}>
                {t("propsSave")}
              </button>
              <button className="btn-ghost" disabled={!sourceDirty} onClick={() => setDraft(view?.text ?? "")}>
                {t("cancel")}
              </button>
            </div>
          </div>
        ) : (
          <div className="props-body" ref={bodyRef}>
            {view && !exists && <div className="props-empty text-sm text-faint">{t("propsEmpty")}</div>}
            {view?.keys.map((item) => {
              const d = describe(item.key, item.valueText);
              return (
                <div className="props-row" key={item.key} data-key={item.key}>
                  <span className="props-key">{item.key}</span>
                  {d.isTags ? (
                    <TagsInput
                      key={item.key}
                      selected={(d.parsed as string[] | null) ?? NO_TAGS}
                      known={knownTags}
                      onSave={(tags) => run(() => properties.patch(path, { tags }), true)}
                      placeholder={t("propsTagPh")}
                      t={t}
                      onOpen={loadTags}
                    />
                  ) : d.isBool ? (
                    <label className="props-check">
                      <input
                        type="checkbox"
                        checked={d.parsed === true}
                        onChange={(e) =>
                          void run(() => properties.patch(path, { [item.key]: e.target.checked }))
                        }
                      />
                      <span>{d.parsed === true ? "true" : "false"}</span>
                    </label>
                  ) : (
                    <ValueEditor
                      key={item.key}
                      initial={d.display}
                      block={d.block}
                      calendar={d.isDate}
                      t={t}
                      onCommit={(text) =>
                        commit(item.key, text, d.isDate ? "date" : d.block ? "block" : "text", d.asString)
                      }
                    />
                  )}
                  <button
                    className="top-icon-btn props-del"
                    aria-label={t("propsDelete")}
                    onClick={() => void run(() => properties.patch(path, { [item.key]: undefined }))}
                  >
                    {I.close}
                  </button>
                  {item.key === "hidden" && <div className="props-hint">{t("propsHiddenHint")}</div>}
                  {item.key === "type" && <div className="props-hint">{t("propsTypeHint")}</div>}
                </div>
              );
            })}

            <div className="props-row props-row-new">
              <KeyCombo
                value={newKey}
                onChange={setNewKey}
                known={known}
                taken={new Set(view?.keys.map((x) => x.key))}
                placeholder={t("propsKeyPh")}
                t={t}
                onChosen={() => void (addingTags ? tagsInput.current?.focus() : valueInput.current?.focus())}
                onSubmit={() => void (addingTags ? tagsInput.current?.focus() : add())}
                onOpen={loadKeys}
              />
              {addingTags ? (
                <div className="props-row-tags">
                  <TagsInput
                    selected={NO_TAGS}
                    known={knownTags}
                    onSave={saveNewTags}
                    placeholder={t("propsTagPh")}
                    t={t}
                    onOpen={loadTags}
                    inputRef={tagsInput}
                  />
                </div>
              ) : (
                <>
                  <ValueInput
                    value={newValue}
                    onChange={setNewValue}
                    calendar
                    placeholder={t("propsValuePh")}
                    t={t}
                    onEnter={add}
                    inputRef={valueInput}
                  />
                  <button className="top-icon-btn props-del" aria-label={t("propsAdd")} onClick={add}>
                    {I.plus}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </aside>
    </div>,
    document.body
  );
}

export default function PropertiesPanel({ path, onClose }: { path: string | null; onClose: () => void }) {
  // path 变 null 时先播退场动画，动画结束再卸载
  const [shown, setShown] = useState<string | null>(path);
  const [closing, setClosing] = useState(false);
  if (path) {
    if (shown !== path || closing) {
      setShown(path);
      setClosing(false);
    }
  } else if (shown && !closing) {
    setClosing(true);
  }
  if (!shown) return null;
  return (
    <PropertiesDrawer
      key={shown}
      path={shown}
      closing={closing}
      onClose={onClose}
      onClosed={() => {
        setShown(null);
        setClosing(false);
      }}
    />
  );
}

/** 挂在应用根部：把「打开属性面板」登记进内核，插件经 ctx.ui.openProperties 也能开这一个面板 */
export function PropertiesHost() {
  const { plugins } = useDomain();
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => plugins.ui.host.registerOpenProperties((p) => setPath(p)), [plugins]);
  return <PropertiesPanel path={path} onClose={() => setPath(null)} />;
}
