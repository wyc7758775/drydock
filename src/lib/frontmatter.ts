// 笔记属性（YAML frontmatter）的全项目唯一实现：拆分 / 解析 / 无损写回。纯函数，无 IO。
// 铁律：patchFrontmatter / replaceBody 只动被点名的部分，其余字节（注释、引号风格、键序、换行符、BOM）原样保留。
import yaml from "js-yaml";

export interface FrontmatterSplit {
  /** 顶层键值；没有属性区、或 YAML 不合法 / 顶层不是键值表时为 null */
  data: Record<string, unknown> | null;
  /** 属性区原文（不含首尾分隔线）；没有属性区时为 "" */
  text: string;
  eol: string;
  bom: string;
  /** 闭合分隔线所在行号（lines 里）；没有属性区时为 -1 */
  end: number;
  /** 去掉 BOM 后按 eol 拆开的全部行 */
  lines: string[];
  hasFrontmatter: boolean;
  /** 属性区能被解析成键值表 */
  valid: boolean;
  /** 正文：闭合分隔线之后的内容，紧跟分隔线的一个空行属于分隔，不算正文 */
  body: string;
}

export interface ParsedNote {
  fm: Record<string, unknown>;
  body: string;
}

const OPEN_RE = /^---\s*$/;
const CLOSE_RE = /^(?:---|\.\.\.)\s*$/;
// 列 0 的键行：带引号的键优先匹配，其余取到第一个冒号为止
const KEY_RE = /^("[^"]*"|'[^']*'|[^'"\s#?-][^:]*?)\s*:(\s|$)/;

/** 属性区文本 → 键值表；不是键值表（标量 / 数组 / 语法错误）返回 null；空白返回空表 */
export function parseFrontmatterText(text: string): Record<string, unknown> | null {
  if (!text.trim()) return {};
  try {
    const v = yaml.load(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function splitFrontmatter(raw: string): FrontmatterSplit {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = bom ? raw.slice(1) : raw;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(eol);
  let end = -1;
  if (lines.length > 0 && OPEN_RE.test(lines[0])) {
    for (let i = 1; i < lines.length; i++) {
      if (CLOSE_RE.test(lines[i])) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) {
    return { data: null, text: "", eol, bom, end, lines, hasFrontmatter: false, valid: false, body: text };
  }
  const fmText = lines.slice(1, end).join(eol);
  const data = parseFrontmatterText(fmText);
  const rest = lines.slice(end + 1);
  const body = (rest.length > 0 && rest[0] === "" ? rest.slice(1) : rest).join(eol);
  return { data, text: fmText, eol, bom, end, lines, hasFrontmatter: true, valid: data !== null, body };
}

/** 兼容既有调用（编辑器 / 画板 / 双链预览）：拆出键值表与正文；日期统一转回 ISO 字符串 */
export function parseNote(raw: string): ParsedNote {
  const s = splitFrontmatter(raw);
  const fm: Record<string, unknown> = { ...(s.data ?? {}) };
  // js-yaml 会把日期解析成 Date 对象；统一转回 ISO 字符串，避免显示成 "Thu Oct 08"
  for (const k of Object.keys(fm)) {
    const v = fm[k];
    if (v instanceof Date && !Number.isNaN(v.getTime())) fm[k] = v.toISOString();
  }
  return { fm, body: s.body };
}

/** 能安全地裸写（不带引号）的字符串：其余一律按 YAML 双引号写出，避免被解析成数字 / 日期 / 布尔 */
function isPlainScalar(s: string): boolean {
  if (!s || s !== s.trim() || /[\r\n\t]/.test(s)) return false;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(s)) return false;
  if (/:\s|\s#|:$/.test(s)) return false;
  if (/^(?:true|false|null|~|yes|no|on|off)$/i.test(s)) return false;
  if (/^[-+]?[\d_]+$/.test(s)) return false;
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(s)) return false;
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(s)) return false;
  return true;
}

function yamlScalar(s: string): string {
  return isPlainScalar(s) ? s : JSON.stringify(s);
}

/** 单个键值 → 一行或多行（嵌套结构用块风格，缩进 2 格） */
function renderValueLines(key: string, value: unknown): string[] {
  if (value === undefined) return [];
  if (value === null) return [`${key}: ""`];
  if (typeof value === "string") return [`${key}: ${yamlScalar(value)}`];
  if (typeof value === "number" || typeof value === "boolean") return [`${key}: ${String(value)}`];
  if (Array.isArray(value) && value.length === 0) return [`${key}: []`];
  if (!Array.isArray(value) && Object.keys(value as object).length === 0) return [`${key}: {}`];
  const dumped = yaml
    .dump(value, { lineWidth: -1, noRefs: true, quotingType: '"' })
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => `  ${line}`);
  return [`${key}:`, ...dumped];
}

function unquoteKey(k: string): string {
  return k.length >= 2 && ((k.startsWith('"') && k.endsWith('"')) || (k.startsWith("'") && k.endsWith("'")))
    ? k.slice(1, -1)
    : k;
}

export interface KeySpan {
  key: string;
  /** [from, to)：键行 + 全部续行（嵌套 / 块标量 / 列表） */
  from: number;
  to: number;
}

/** [start, end) 行内每个顶层键的行段；列 0 的非缩进续行不属于前一个键 */
function topLevelSpans(lines: string[], start: number, end: number): KeySpan[] {
  const out: KeySpan[] = [];
  for (let i = start; i < end; ) {
    const m = KEY_RE.exec(lines[i]);
    if (!m) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < end) {
      const cur = lines[j];
      if (cur.trim() === "") {
        // 空行：后面若还有缩进续行则属于本键，否则本键到此为止
        let k = j;
        while (k < end && lines[k].trim() === "") k++;
        if (k < end && /^\s/.test(lines[k])) {
          j = k + 1;
          continue;
        }
        break;
      }
      if (/^\s/.test(cur)) {
        j++;
        continue;
      }
      break;
    }
    out.push({ key: unquoteKey(m[1]), from: i, to: j });
    i = j;
  }
  return out;
}

function keySpan(lines: string[], start: number, end: number, key: string): KeySpan | null {
  return topLevelSpans(lines, start, end).find((s) => s.key === key) ?? null;
}

/** 属性面板用：按磁盘顺序列出属性区的顶层键与各自的值文本（值文本是 YAML 源码） */
export function listFrontmatterKeys(text: string): { key: string; valueText: string }[] {
  const lines = text.split(/\r?\n/);
  return topLevelSpans(lines, 0, lines.length).map((s) => {
    // 匹配串吃掉了冒号后的一个空白，值文本从它之后开始；键行后面没有内容时（纯块风格）不留一个空首行
    const parts = [lines[s.from].slice(KEY_RE.exec(lines[s.from])![0].length), ...lines.slice(s.from + 1, s.to)];
    const valueText = parts.length > 1 && parts[0] === "" ? parts.slice(1).join("\n") : parts.join("\n");
    return { key: s.key, valueText };
  });
}

/**
 * 无损更新 YAML frontmatter 的部分键（逐行外科手术，不重排、不改引号、不丢注释）：
 * - 只替换被点名的顶层键所在的行段；其余 frontmatter（键顺序、引号风格、注释、空格）逐字节保留
 * - Markdown 正文逐字节原样拼回，绝不触碰手写内容；换行符风格（LF / CRLF）与 BOM 一并保留
 * - 值为 undefined 表示删除该键；文件没有属性区时在顶部补一块
 */
export function patchFrontmatter(raw: string, patch: Record<string, unknown>): string {
  const s = splitFrontmatter(raw);
  const { eol, lines } = s;
  let end = s.end;

  if (end < 0) {
    const block: string[] = ["---"];
    for (const [k, v] of Object.entries(patch)) block.push(...renderValueLines(k, v));
    block.push("---");
    const bodyStartsWithBlank = lines.length === 0 || lines[0].trim() === "";
    const body = bodyStartsWithBlank ? lines : ["", ...lines];
    return s.bom + [...block, ...body].join(eol);
  }

  for (const [key, value] of Object.entries(patch)) {
    const span = keySpan(lines, 1, end, key);
    const rendered = renderValueLines(key, value);
    if (span) {
      lines.splice(span.from, span.to - span.from, ...rendered);
      end += rendered.length - (span.to - span.from);
    } else {
      lines.splice(end, 0, ...rendered);
      end += rendered.length;
    }
  }
  return s.bom + lines.join(eol);
}

/**
 * 只换正文，属性区原样保留（属性区的改动由 patch 另行叠加，比如刷新 updated）。
 * 属性区分隔线后保持一个空行；正文沿用文件的换行符，原来以换行结尾的保持以换行结尾。
 */
export function replaceBody(raw: string, body: string, patch: Record<string, unknown> = {}): string {
  const withProps = Object.keys(patch).length > 0 ? patchFrontmatter(raw, patch) : raw;
  const s = splitFrontmatter(withProps);
  const eol = s.eol;
  const nextBody = body.replace(/\r?\n/g, eol);
  if (s.end < 0) return nextBody;
  const oldBody = s.body;
  if (nextBody === oldBody) return withProps;
  const keepFinalEol = oldBody.endsWith(eol) && nextBody !== "" && !nextBody.endsWith(eol);
  const finalBody = keepFinalEol ? nextBody + eol : nextBody;
  const head = s.lines.slice(0, s.end + 1);
  const out = finalBody === "" ? [...head, ""] : [...head, "", ...finalBody.split(eol)];
  return s.bom + out.join(eol);
}

/** 新建笔记的完整内容：属性块 + 空行 + 正文 */
export function buildNoteRaw(properties: Record<string, unknown>, body = ""): string {
  return Object.keys(properties).length === 0 ? body : replaceBody(patchFrontmatter("", properties), body);
}

/** 属性里写日期的统一格式：本地日期的 ISO 写法（YYYY-MM-DD），人一眼能看懂。
 *  按本地时区取日：UTC 的「今天」在北京时间凌晨还是昨天 */
export function isoDate(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// ISO 日期，可带时间和时区：2026-12-11 / 2026-12-11T02:30:00.000Z / 2026-12-11T02:30:00+08:00
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** 值文本是不是日期：裸日期（YAML 时间戳，含空格分隔的写法）或带引号的 ISO 日期 / 时间串 */
export function isDateText(text: string): boolean {
  const bare = text.trim().replace(/^["']|["']$/g, "");
  return ISO_DATE_RE.test(bare) || !Number.isNaN(new Date(bare).getTime()) && /^\d{4}-\d{2}-\d{2}[T ]/.test(bare);
}

/** ISO 日期或时间串 → 本地日期（YYYY-MM-DD）。只有日期的串原样用；带时间的先换算到本地时区，
 *  否则北京时间凌晨写的 updated（UTC 还是昨天）会被算成昨天。不是日期返回 "" */
export function localDateOf(iso: string): string {
  const bare = iso.trim().replace(/^["']|["']$/g, "");
  const day = bare.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
  if (bare.length <= 10) return day;
  const d = new Date(bare);
  return Number.isNaN(d.getTime()) ? day : isoDate(d);
}

/** hidden 的取值规则（后端读文件头时按同一规则判断）：布尔 true 或字符串 "true" */
export function isHiddenValue(v: unknown): boolean {
  return v === true || (typeof v === "string" && v.trim().toLowerCase() === "true");
}

/** 整段替换属性区文本（属性面板的源码模式）；正文逐字节不动 */
export function replaceFrontmatterText(raw: string, text: string): string {
  const s = splitFrontmatter(raw);
  const next = text.replace(/\r?\n/g, s.eol).replace(/\s+$/, "");
  if (s.end < 0) {
    if (next === "") return raw;
    const bodyStartsWithBlank = s.lines.length === 0 || s.lines[0].trim() === "";
    const body = bodyStartsWithBlank ? s.lines : ["", ...s.lines];
    return s.bom + ["---", ...next.split(s.eol), "---", ...body].join(s.eol);
  }
  if (next === "") {
    // 清空属性区 = 整块去掉（连同分隔线后的那个空行）
    const rest = s.lines.slice(s.end + 1);
    return s.bom + (rest.length > 0 && rest[0] === "" ? rest.slice(1) : rest).join(s.eol);
  }
  return s.bom + [...s.lines.slice(0, 1), ...next.split(s.eol), ...s.lines.slice(s.end)].join(s.eol);
}

export function tagsOf(fm: Record<string, unknown>): string[] {
  const t = fm["tags"];
  if (Array.isArray(t)) return t.map(String);
  if (typeof t === "string") return t.split(/[,\s]+/).filter(Boolean);
  return [];
}

export function setTags(fm: Record<string, unknown>, tags: string[]): void {
  if (tags.length === 0) delete fm["tags"];
  else fm["tags"] = tags;
}
