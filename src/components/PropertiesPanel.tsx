// 笔记属性面板：frontmatter 的唯一界面入口。编辑器「⋯」菜单、文件树右键、插件（ctx.ui.openProperties）
// 打开的都是这一个。表单模式逐键编辑——只动被改的那个键，其余字节不变；源码模式整段编辑，YAML 写坏不落盘。
// 视觉语言对齐看板抽屉：淡色键名 + 幽灵输入框，没有逐行分隔线；删除收在悬停菜单里。
// 值按类型呈现：文本 / 数字是幽灵输入框，日期点开日期组件，开关是拨杆，标签是多选下拉，
// 数组 / 对象默认收起成一行摘要；加属性走底部那一行「添加属性」。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import yaml from "js-yaml";
import type { FrontmatterView } from "../application/property-service";
import { isDateText, isoDate, localDateOf, parseFrontmatterText } from "../lib/frontmatter";
import { useSettings } from "../i18n";
import { useDomain } from "../kernel";
import { showContextMenu } from "./ContextMenu";
import { WfDatePicker, type WfPickerLabels } from "./home/WfDatePicker";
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
    failed,
    isBool,
    isDate,
    isTags,
    block,
    asString: quotedString,
    // 日期只显示到日：完整的 ISO 时间串人看不懂，时区也容易差一天
    display: isDate ? localDateOf(valueText) : typeof parsed === "string" ? parsed : block ? valueText : valueText.trim(),
  };
}

/** 数组 / 对象收起时的一句摘要：纯标量列表列出前几项，其余写有几项 / 几个键 */
function blockSummary(parsed: unknown, failed: boolean, t: TFunc): string {
  if (failed) return t("propsBlockRaw");
  if (Array.isArray(parsed)) {
    const scalars = parsed.filter((x) => x === null || ["string", "number", "boolean"].includes(typeof x));
    if (scalars.length !== parsed.length || scalars.length === 0) return t("propsListItems", { n: parsed.length });
    const shown = scalars.slice(0, 3).map((x) => String(x));
    return shown.join("、") + (parsed.length > 3 ? "…" : "");
  }
  return t("propsObjKeys", { n: Object.keys(parsed as object).length });
}

function dateOf(text: string): Date | undefined {
  const day = localDateOf(text);
  if (!day) return undefined;
  return new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
}

const pickerLabels = (t: TFunc): WfPickerLabels => ({
  placeholder: t("propsPickTypePh"),
  weekdays: t("propsWdShort").split(" "),
  months: t("propsMonthsShort").split(" "),
  quick: [
    { label: t("propsPickToday"), days: 0 },
    { label: t("propsPickTomorrow"), days: 1 },
    { label: t("propsPickNextWeek"), days: 7 },
  ],
  prev: t("propsPickPrev"),
  next: t("propsPickNext"),
});

/** 挂在 body 上的浮层（属性名下拉 / 标签下拉 / 日期选择器）：面板本体在滚动容器里，就地展开会被裁掉。
 *  位置挂载后量着写：先出现在锚点下方，下方放不下再翻到上方。
 *  每次渲染、窗口缩放、页面滚动后都重量一遍：锚点自己会动
 *  （加了一个标签后标签框长高一行，不跟着动的话下拉会盖住输入框） */
function FloatBox({
  anchorEl,
  width,
  minWidth = 0,
  bare = false,
  focusInside = false,
  children,
}: {
  anchorEl: HTMLElement;
  /** 不传就用锚点自己的宽度 */
  width?: number;
  minWidth?: number;
  /** 里面自带边框和底色的组件（日期选择器）不再套一层 */
  bare?: boolean;
  /** 浮层定位好之后把焦点交给里面的输入框（焦点已经不在里面时才交）。
   *  浮层在定位前是 visibility: hidden，这时里面的 autoFocus 聚不上焦，只能等它可见了再聚 */
  focusInside?: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      if (!anchorEl.isConnected) return;
      const a = anchorEl.getBoundingClientRect();
      const w = width ?? Math.max(a.width, minWidth);
      const h = el.offsetHeight;
      const left = Math.max(8, Math.min(a.left, window.innerWidth - w - 8));
      let top = a.bottom + 4;
      if (top + h > window.innerHeight - 8) top = Math.max(8, a.top - h - 4);
      el.style.width = `${w}px`;
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      el.style.visibility = "visible";
    };
    place();
    if (focusInside && !el.contains(document.activeElement)) el.querySelector<HTMLElement>("input")?.focus();
    document.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  });
  return createPortal(
    <div ref={ref} className={`props-pop${bare ? " is-bare" : ""}`} style={{ visibility: "hidden" }} onMouseDown={(e) => e.stopPropagation()}>
      {children}
    </div>,
    document.body
  );
}

/** 新加属性那行的值输入框：文本 + 日历按钮（点开是日期组件） */
function ValueInput({
  value,
  onChange,
  placeholder,
  t,
  onEnter,
  inputRef,
}: {
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  t: TFunc;
  onEnter: () => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  // 开着时记着日历按钮：浮层拿它定位
  const [calBtn, setCalBtn] = useState<HTMLButtonElement | null>(null);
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
        onKeyDown={(e) => {
          if (e.key === "Enter") onEnter();
        }}
      />
      <button
        type="button"
        className="props-icon-btn props-cal"
        aria-label={t("propsPickDate")}
        title={t("propsPickDate")}
        // 不抢输入框焦点
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => setCalBtn(e.currentTarget)}
      >
        {I.calendar}
      </button>
      {calBtn && (
        <FloatBox anchorEl={calBtn} width={252} bare>
          <WfDatePicker
            today={new Date()}
            initial={dateOf(value)}
            labels={pickerLabels(t)}
            onPick={(d) => {
              const day = isoDate(d);
              onChange(day);
              setCalBtn(null);
              // 日历收起后焦点会掉到页面上：还回输入框，接着按回车就能添加
              inputRefUsed.current?.focus();
            }}
            onClose={() => setCalBtn(null)}
          />
        </FloatBox>
      )}
    </div>
  );
}

/** 日期值：一行触发器，点开是日期组件，选中即提交 */
function DateTrigger({ value, t, onPick }: { value: string; t: TFunc; onPick: (day: string) => void }) {
  // 开着时记着触发按钮：浮层拿它定位，收起后焦点还给它
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  // 日历因为点到外面而收起的记下时刻：同一次点击的后半段（click）落在触发按钮上，不算再点开
  const closedAt = useRef(0);
  // 日历被 Esc 收起时焦点同样会掉到页面上：还回这一行。
  // 聚焦要等这次按键事件走完再做，所以推到下一个任务里
  useEffect(() => {
    if (!btn) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTimeout(() => btn.focus(), 0);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [btn]);
  return (
    <>
      <button
        type="button"
        className={`props-trigger${value ? "" : " is-empty"}`}
        onClick={(e) => {
          if (performance.now() - closedAt.current < 250) return;
          setBtn(e.currentTarget);
        }}
      >
        <span className="props-ico">{I.calendar}</span>
        <span className="props-trigger-text">{value || t("propsPickDate")}</span>
      </button>
      {btn && (
        <FloatBox anchorEl={btn} width={252} bare focusInside>
          <WfDatePicker
            today={new Date()}
            initial={dateOf(value)}
            labels={pickerLabels(t)}
            onPick={(d) => {
              setBtn(null);
              // 日期组件收起后焦点会掉到页面上：还回这一行，接着按 Tab 能往下走
              btn.focus();
              onPick(isoDate(d));
            }}
            onClose={() => {
              closedAt.current = performance.now();
              setBtn(null);
            }}
          />
        </FloatBox>
      )}
    </>
  );
}

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`props-switch${on ? " is-on" : ""}`}
      onClick={() => onChange(!on)}
    >
      <span className="props-switch-knob" />
    </button>
  );
}

/** 文本 / 数字值：幽灵输入框，失焦或回车提交 */
function TextValue({ initial, placeholder, onCommit }: { initial: string; placeholder: string; onCommit: (text: string) => void }) {
  const [text, setText] = useState(initial);
  const [synced, setSynced] = useState(initial);
  // 值被换掉时（提交后磁盘回了规范写法、或别处改了这篇笔记）跟着换成新值。
  // 不靠父级换 key 重建：重建会让输入框丢焦点
  if (synced !== initial) {
    setSynced(initial);
    setText(initial);
  }
  return (
    <input
      className="props-input"
      value={text}
      spellCheck={false}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text !== initial) onCommit(text);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    />
  );
}

/** 数组 / 对象值：默认收起成一行摘要，点开才在行下展开 YAML 编辑框；失焦提交，Esc 放弃 */
function BlockValue({
  initial,
  summary,
  onCommit,
}: {
  initial: string;
  summary: string;
  onCommit: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(initial);
  const [synced, setSynced] = useState(initial);
  // Esc 收起后把焦点还给这一行的触发器：编辑框一收起，焦点会掉到页面上
  const trigger = useRef<HTMLButtonElement | null>(null);
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    trigger.current?.focus();
  });
  if (synced !== initial) {
    setSynced(initial);
    setText(initial);
  }
  if (!open) {
    return (
      <button type="button" ref={trigger} className="props-trigger" onClick={() => setOpen(true)}>
        <span className="props-ico">{I.listTree}</span>
        <span className="props-trigger-text">{summary}</span>
      </button>
    );
  }
  return (
    <>
      <span className="props-static">{summary}</span>
      <textarea
        className="props-block"
        autoFocus
        value={text}
        spellCheck={false}
        rows={Math.min(14, Math.max(3, text.split("\n").length))}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          setOpen(false);
          if (text !== initial) onCommit(text);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            setText(initial);
            refocus.current = true;
            setOpen(false);
          }
        }}
      />
    </>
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
  onCancel,
  onBlurEmpty,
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
  /** 清单没开时按 Esc：整行取消，不再往外冒（外层的 Esc 是关面板） */
  onCancel?: () => void;
  /** 名字还空着就失焦：整行收回「添加属性」 */
  onBlurEmpty?: () => void;
  /** 聚焦时通知外层去拉全库属性名 */
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const [anchorEl, setAnchorEl] = useState<HTMLInputElement | null>(null);
  const typed = value.trim();
  const query = typed.toLowerCase();
  const options = known.filter((k) => !taken.has(k.key) && (query === "" || k.key.toLowerCase().includes(query)));
  // 敲了一个清单里没有的名字：清单末尾放一行「回车新建」。
  // 已有的名字排在前面：↓ + 回车选中的是清单里第一个已有名字，要新建得回车（不按 ↓）或者按到最后
  const canCreate = typed !== "" && !taken.has(typed) && !known.some((k) => k.key === typed);
  const createAt = options.length;
  const total = options.length + (canCreate ? 1 : 0);

  // 聚焦和点击都开清单
  const showList = (el: HTMLInputElement) => {
    setAnchorEl(el);
    setOpen(true);
    setHi(-1);
    onOpen();
  };

  const choose = (i: number) => {
    setOpen(false);
    // 没有高亮项时回车 = 用敲进去的名字直接新建
    if (i < 0) return onSubmit();
    if (canCreate && i === createAt) return onSubmit();
    const opt = options[i];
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
        autoFocus
        onChange={(e) => {
          onChange(e.target.value);
          setHi(-1);
        }}
        onFocus={(e) => showList(e.currentTarget)}
        onClick={(e) => showList(e.currentTarget)}
        onBlur={() => {
          setOpen(false);
          if (typed === "") onBlurEmpty?.();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            // 清单实际没画出来（没有可列的）时，这个 Esc 直接算取消整行
            const shown = open && total > 0;
            if (!shown && !onCancel) return;
            e.stopPropagation();
            if (shown) setOpen(false);
            else onCancel?.();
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
      {open && total > 0 && anchorEl && (
        <FloatBox anchorEl={anchorEl} minWidth={200}>
          <div className="props-combo-list" role="listbox">
            {options.map((k, i) => (
              <button
                type="button"
                key={k.key}
                className={`props-combo-item${hi === i ? " is-hi" : ""}`}
                onMouseEnter={() => setHi(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
              >
                <span className="props-combo-key">{k.key}</span>
                <span className="props-combo-count">{t("propsKeyUsage", { n: k.count })}</span>
              </button>
            ))}
            {canCreate && (
              <button
                type="button"
                className={`props-combo-item props-combo-create${hi === createAt ? " is-hi" : ""}`}
                onMouseEnter={() => setHi(createAt)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(createAt)}
              >
                <span className="props-ico">{I.plus}</span>
                <span className="props-combo-key">{t("propsKeyCreate", { key: typed })}</span>
              </button>
            )}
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
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const ownRef = useRef<HTMLInputElement | null>(null);
  const inputRefUsed = inputRef ?? ownRef;
  const typed = text.trim();
  const query = typed.toLowerCase();
  const options = known.filter((k) => !tags.includes(k.tag) && (query === "" || k.tag.toLowerCase().includes(query)));
  const canCreate = typed !== "" && !tags.includes(typed) && !known.some((k) => k.tag === typed);
  const total = options.length + (canCreate ? 1 : 0);

  const apply = (next: string[]) => {
    setTags(next);
    // 写完再拉一次全库标签：刚加 / 刚删的那一个，清单里的篇数要按新的算
    void onSave(next).then(
      () => onOpen(),
      () => setTags(selected),
    );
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
    setAnchorEl(box.current ?? el);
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
            onClick={() => {
              apply(tags.filter((x) => x !== tag));
              // 点掉的标签块连带焦点一起消失：交给输入框，接着删下一个或继续敲
              inputRefUsed.current?.focus();
            }}
          >
            {I.close}
          </button>
        </span>
      ))}
      <div className="props-combo">
        <input
          ref={inputRefUsed}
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
            // 清单没画出来时不拦 Esc：交给面板去关面板
            if (e.key === "Escape" && open && total > 0) {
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
      {open && total > 0 && anchorEl && (
        <FloatBox anchorEl={anchorEl}>
          <div className="props-combo-list" role="listbox">
            {canCreate && (
              <button
                type="button"
                className={`props-combo-item props-combo-create${hi === 0 ? " is-hi" : ""}`}
                onMouseEnter={() => setHi(0)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(0)}
              >
                <span className="props-ico">{I.plus}</span>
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
  // 底部那行是不是点开了「添加属性」
  const [adding, setAdding] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  // 全库在用的属性名 / 标签：对应的输入框聚焦时拉一次（后端只读文件头且带缓存）
  const [known, setKnown] = useState<Array<{ key: string; count: number }>>([]);
  const [knownTags, setKnownTags] = useState<Array<{ tag: string; count: number }>>([]);
  // 新加的那行属性名敲的是 tags：值一格直接换成标签多选，选第一个标签时就建好这个属性
  const addingTags = newKey.trim() === "tags" && !view?.keys.some((x) => x.key === "tags");
  const valueInput = useRef<HTMLInputElement | null>(null);
  const tagsInput = useRef<HTMLInputElement | null>(null);
  // 点选了已有的属性名之后要把焦点交给值输入框，但值那一格要等名字非空的那次渲染才出现：
  // 渲染后再聚焦
  const pendingValueFocus = useRef(false);
  useLayoutEffect(() => {
    if (!pendingValueFocus.current) return;
    pendingValueFocus.current = false;
    (addingTags ? tagsInput : valueInput).current?.focus();
  }, [newKey, addingTags]);
  // 刚新建的属性：它那一行出现时把焦点交给它的值
  const wantFocus = useRef<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const k = wantFocus.current;
    if (!k) return;
    wantFocus.current = null;
    const row = bodyRef.current?.querySelector(`.props-row[data-key="${CSS.escape(k)}"]`);
    (row?.querySelector("input") ?? row?.querySelector(".props-trigger"))?.focus();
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

  // Esc 监听只在挂载时注册一次（必须排在各浮层的监听前面），关面板的逻辑经 ref 取最新的
  const closeRef = useRef(() => {});
  useEffect(() => {
    // Esc 的层级：属性名下拉 / 日期组件 / 行菜单开着时，这个 Esc 只关它们，不关面板。
    // 它们自己的监听在捕获阶段先跑，并且同步把自己关掉——等事件冒泡回来 DOM 里已经没有它们了，
    // 所以在捕获阶段先记一笔「按下那一刻有没有浮层开着」。这里的捕获监听注册得最早，一定排在它们前面
    let popAtKeyDown = false;
    const capture = (e: KeyboardEvent) => {
      if (e.key === "Escape") popAtKeyDown = !!document.querySelector(".props-pop, .ctx-menu");
    };
    const bubble = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || popAtKeyDown) return;
      closeRef.current();
    };
    window.addEventListener("keydown", capture, true);
    window.addEventListener("keydown", bubble);
    return () => {
      window.removeEventListener("keydown", capture, true);
      window.removeEventListener("keydown", bubble);
    };
  }, []);

  // 提示条的计时器：同一句话连着弹两次时，前一次的计时不能把后一次的提前收走
  const noticeTimer = useRef(0);
  const flash = (msg: string) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(msg);
    noticeTimer.current = window.setTimeout(() => setNotice((n) => (n === msg ? null : n)), 1500);
  };

  // 源码模式里有没保存的改动时不直接关面板：提示先保存或取消，
  // 免得敲了半天的 YAML 按一下 Esc 就没了
  const requestClose = () => {
    const cur = latest.current;
    if (cur.mode === "source" && cur.draft !== cur.view?.text) return flash(t("propsUnsaved"));
    onClose();
  };
  useEffect(() => {
    closeRef.current = requestClose;
  });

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

  const commit = (key: string, text: string, kind: "date" | "block" | "text", asString: boolean) => {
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

  const cancelAdd = () => {
    setAdding(false);
    setNewKey("");
    setNewValue("");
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
      cancelAdd();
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
  const saveNewTags = (tags: string[]) =>
    run(async () => {
      wantFocus.current = "tags";
      await properties.patch(path, { tags });
      cancelAdd();
    }, true);

  // 源码模式的编辑框：保存 / 取消之后焦点还给它，接着改不用再点回框里
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const saveSource = async () => {
    // 先在面板里验一遍：写坏了给中文提示，不让服务层的英文异常直接上屏
    const trimmed = draft.trim();
    if (trimmed && parseFrontmatterText(trimmed) === null) {
      setError(t("propsInvalid"));
      sourceRef.current?.focus();
      return;
    }
    await run(async () => {
      await properties.replaceText(path, draft);
      flash(t("propsSaved"));
    });
    sourceRef.current?.focus();
  };
  const resetSource = () => {
    setDraft(view?.text ?? "");
    setError(null);
    sourceRef.current?.focus();
  };

  const sourceDirty = mode === "source" && draft !== view?.text;
  const exists = view !== null && (view.keys.length > 0 || view.text.trim() !== "");
  const removeRow = (e: React.MouseEvent<HTMLButtonElement>, key: string) => {
    const r = e.currentTarget.getBoundingClientRect();
    showContextMenu(r.right - 4, r.bottom + 4, [
      {
        label: t("propsDelete"),
        danger: true,
        onClick: () => void run(() => properties.patch(path, { [key]: undefined })),
      },
    ]);
  };

  return createPortal(
    <div className={`props-mask${closing ? " is-closing" : ""}`} onMouseDown={requestClose}>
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
          <span className="props-path" title={noteName}>
            {noteName}
          </span>
          <div className="props-seg" role="group">
            <button
              type="button"
              className={`props-seg-btn${mode === "form" ? " on" : ""}`}
              disabled={sourceDirty}
              onClick={() => setMode("form")}
            >
              {t("propsModeForm")}
            </button>
            <button
              type="button"
              className={`props-seg-btn${mode === "source" ? " on" : ""}`}
              onClick={() => {
                setDraft(view?.text ?? "");
                setMode("source");
              }}
            >
              {t("propsModeSource")}
            </button>
          </div>
          <button type="button" className="props-icon-btn" onClick={requestClose} aria-label={t("closeEsc")}>
            {I.close}
          </button>
        </div>

        {error && <div className="props-error">{error}</div>}

        {mode === "source" ? (
          <div className="props-source-wrap">
            <textarea
              ref={sourceRef}
              className="props-source"
              autoFocus
              value={draft}
              spellCheck={false}
              placeholder={t("propsSourcePh")}
              onChange={(e) => {
                setDraft(e.target.value);
                setError(null);
              }}
            />
            <div className="props-source-actions">
              <button type="button" className="btn-ghost" disabled={!sourceDirty} onClick={resetSource}>
                {t("cancel")}
              </button>
              <button type="button" className="btn-primary" disabled={!sourceDirty} onClick={() => void saveSource()}>
                {t("propsSave")}
              </button>
            </div>
          </div>
        ) : (
          <div className="props-body" ref={bodyRef}>
            {view && !exists && <div className="props-empty">{t("propsEmpty")}</div>}
            <div className="props-list">
              {view?.keys.map((item) => {
                const d = describe(item.key, item.valueText);
                const hint =
                  item.key === "hidden" ? t("propsHiddenHint") : item.key === "type" ? t("propsTypeHint") : null;
                return (
                  <div className="props-row" key={item.key} data-key={item.key}>
                    <span className="props-key" title={item.key}>
                      {item.key}
                    </span>
                    {d.isTags ? (
                      <div className="props-val">
                        <TagsInput
                          selected={(d.parsed as string[] | null) ?? NO_TAGS}
                          known={knownTags}
                          onSave={(tags) => run(() => properties.patch(path, { tags }), true)}
                          placeholder={t("propsTagPh")}
                          t={t}
                          onOpen={loadTags}
                        />
                      </div>
                    ) : d.isBool ? (
                      <div className="props-val">
                        <Switch
                          on={d.parsed === true}
                          label={item.key}
                          onChange={(on) => void run(() => properties.patch(path, { [item.key]: on }))}
                        />
                      </div>
                    ) : d.isDate ? (
                      <div className="props-val">
                        <DateTrigger value={d.display} t={t} onPick={(day) => commit(item.key, day, "date", d.asString)} />
                      </div>
                    ) : d.block ? (
                      <BlockValue
                        summary={blockSummary(d.parsed, d.failed, t)}
                        initial={d.display}
                        onCommit={(text) => commit(item.key, text, "block", false)}
                      />
                    ) : (
                      <div className="props-val">
                        <TextValue
                          initial={d.display}
                          placeholder={t("propsValueEmpty")}
                          onCommit={(text) => commit(item.key, text, "text", d.asString)}
                        />
                      </div>
                    )}
                    <button
                      type="button"
                      className="props-more"
                      aria-label={t("more")}
                      title={t("more")}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => removeRow(e, item.key)}
                    >
                      {I.more}
                    </button>
                    {hint && <div className="props-hint">{hint}</div>}
                  </div>
                );
              })}

              {adding ? (
                <div className={`props-row props-row-new${newKey.trim() !== "" ? " has-name" : ""}`}>
                  <KeyCombo
                    value={newKey}
                    onChange={setNewKey}
                    known={known}
                    taken={new Set(view?.keys.map((x) => x.key))}
                    placeholder={t("propsKeyPh")}
                    t={t}
                    onCancel={cancelAdd}
                    onBlurEmpty={cancelAdd}
                    onChosen={() => void (pendingValueFocus.current = true)}
                    onSubmit={() => void (addingTags ? tagsInput.current?.focus() : add())}
                    onOpen={loadKeys}
                  />
                  {newKey.trim() !== "" &&
                    (addingTags ? (
                      <div className="props-new-value">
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
                        <div className="props-new-value">
                          <ValueInput
                            value={newValue}
                            onChange={setNewValue}
                            placeholder={t("propsValuePh")}
                            t={t}
                            onEnter={add}
                            inputRef={valueInput}
                          />
                        </div>
                        <button
                          type="button"
                          className="props-more is-add"
                          aria-label={t("propsAdd")}
                          title={t("propsAdd")}
                          onClick={add}
                        >
                          {I.plus}
                        </button>
                      </>
                    ))}
                </div>
              ) : (
                <button type="button" className="props-add" onClick={() => setAdding(true)}>
                  <span className="props-ico">{I.plus}</span>
                  {t("propsAdd")}
                </button>
              )}
            </div>
          </div>
        )}
        {notice && <div className="props-toast">{notice}</div>}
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
