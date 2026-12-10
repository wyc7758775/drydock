// 纯无 IO 的 Markdown Frontmatter 解析与无损写回器（依赖 js-yaml）。
// 铁律：patchFrontmatter 只修改 frontmatter 中的目标字段，Markdown 正文与换行符逐字节保留。
import yaml from "js-yaml";
import {
  fileStem,
  normEntityStatus,
  normPriority,
  todayDateStr,
  type BoardEntity,
  type EntityStatus,
  type Priority,
  type ProjectContextItem,
  type ProjectItem,
  type ProjectRepoItem,
  type RequirementItem,
  type TaskItem,
  type TaskLink,
  type TaskMr,
} from "./model";

const FM_RE = /^---(\r?\n)([\s\S]*?)\r?\n---(\r?\n|$)/;

function str(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  return "";
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(str).filter(Boolean);
}

function parseLinks(v: unknown): TaskLink[] {
  if (!Array.isArray(v)) return [];
  const out: TaskLink[] = [];
  for (const item of v) {
    if (typeof item === "string" && item.trim()) {
      out.push({ kind: "link", title: item.trim(), url: item.trim() });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const url = str(o.url);
    if (!url) continue;
    out.push({
      kind: str(o.kind) || "link",
      key: str(o.key) || undefined,
      title: str(o.title) || undefined,
      url,
    });
  }
  return out;
}

function parseRepos(v: unknown): ProjectRepoItem[] {
  if (!Array.isArray(v)) return [];
  const out: ProjectRepoItem[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const name = str(o.name) || str(o.path);
    if (!name) continue;
    out.push({
      name,
      path: str(o.path) || undefined,
      check_cmd: str(o.check_cmd) || undefined,
    });
  }
  return out;
}

function parseContexts(v: unknown): ProjectContextItem[] {
  if (!Array.isArray(v)) return [];
  const out: ProjectContextItem[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const kind = str(o.kind) === "link" ? "link" : "note";
    const target = str(o.target) || undefined;
    const url = str(o.url) || undefined;
    if (kind === "note" && !target) continue;
    if (kind === "link" && !url) continue;
    out.push({
      kind,
      target,
      url,
      title: str(o.title) || undefined,
      purpose: str(o.purpose) || undefined,
    });
  }
  return out;
}

function parseMr(v: unknown): TaskMr | undefined {
  if (!v) return undefined;
  if (typeof v === "string" && v.trim()) {
    const s = v.trim();
    return s.startsWith("http") ? { url: s } : { branch: s };
  }
  if (typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const branch = str(o.branch) || undefined;
  const url = str(o.url) || undefined;
  const state = str(o.state) || undefined;
  if (!branch && !url && !state) return undefined;
  return { branch, url, state };
}

function makePreview(body: string): string {
  const cleaned = body.trim();
  if (!cleaned) return "";
  return cleaned.length > 420 ? `${cleaned.slice(0, 420)}…` : cleaned;
}

export function splitFrontmatter(raw: string): {
  data: Record<string, unknown> | null;
  eol: string;
  bodyWithSep: string;
  hasFrontmatter: boolean;
} {
  const m = raw.match(FM_RE);
  if (!m) {
    return { data: null, eol: raw.includes("\r\n") ? "\r\n" : "\n", bodyWithSep: raw, hasFrontmatter: false };
  }
  const eol = m[1];
  const yamlText = m[2];
  const bodyWithSep = raw.slice(m[0].length);
  try {
    const loaded = yaml.load(yamlText);
    const data =
      loaded && typeof loaded === "object" && !Array.isArray(loaded)
        ? (loaded as Record<string, unknown>)
        : {};
    return { data, eol, bodyWithSep, hasFrontmatter: true };
  } catch {
    return { data: null, eol, bodyWithSep, hasFrontmatter: true };
  }
}

/** 从一篇笔记原文解析看板实体；不是 project / requirement / task 则返回 null */
export function parseEntityMarkdown(path: string, raw: string): BoardEntity | null {
  const { data, bodyWithSep } = splitFrontmatter(raw);
  if (!data) return null;
  const type = str(data.type).toLowerCase();
  const stem = fileStem(path);
  const created = str(data.created);
  const updated = str(data.updated) || created;
  const bodyPreview = makePreview(bodyWithSep);

  if (type === "project") {
    const name = str(data.name) || str(data.title) || stem;
    const item: ProjectItem = {
      kind: "project",
      path,
      id: str(data.id) || name,
      name,
      status: normEntityStatus(data.status),
      summary: str(data.summary),
      repos: parseRepos(data.repos),
      contexts: parseContexts(data.contexts),
      created,
      updated,
      bodyPreview,
    };
    return item;
  }

  if (type === "requirement") {
    const item: RequirementItem = {
      kind: "requirement",
      path,
      id: str(data.id) || stem,
      title: str(data.title) || stem,
      project: str(data.project) || str(data.module),
      status: normEntityStatus(data.status),
      priority: normPriority(data.priority),
      links: parseLinks(data.links),
      created,
      updated,
      bodyPreview,
    };
    return item;
  }

  if (type === "task") {
    const mirror = data.mirror && typeof data.mirror === "object" ? (data.mirror as Record<string, unknown>) : null;
    const item: TaskItem = {
      kind: "task",
      path,
      id: str(data.id) || stem,
      title: str(data.title) || stem,
      project: str(data.project) || str(data.module),
      requirement: str(data.requirement),
      parent: str(data.parent),
      phase: str(data.phase) || str(data.status) || "todo",
      priority: normPriority(data.priority),
      blocked: str(data.blocked),
      mr: parseMr(data.mr),
      lastProgress: str(data.last_progress),
      nextStep: str(data.next_step),
      codexSessions: strArray(data.codex_sessions),
      links: parseLinks(data.links),
      mirrorStatus: mirror ? str(mirror.status) || undefined : undefined,
      created,
      updated,
      bodyPreview,
    };
    return item;
  }

  return null;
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

/** 从 start 起找 key 的整段（列 0 的键行 + 全部续行：嵌套 / 块标量 / 列表）；返回 [起, 止) */
function keySpan(lines: string[], start: number, end: number, key: string): [number, number] | null {
  const re = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:(\\s|$)`);
  for (let i = start; i < end; i++) {
    if (!re.test(lines[i])) continue;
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
    return [i, j];
  }
  return null;
}

/**
 * 无损更新 YAML frontmatter 的部分键（逐行外科手术，不重排、不重排引号、不丢注释）：
 * - 只替换被点名的顶层键所在的行段；其余 frontmatter（键顺序、引号风格、注释、空格）逐字节保留
 * - Markdown 正文逐字节原样拼回，绝不触碰手写内容；换行符风格（LF / CRLF）与 BOM 一并保留
 * - 值为 undefined 表示删除该键；文件没有 frontmatter 时在顶部补一块
 */
export function patchFrontmatter(raw: string, patch: Record<string, unknown>): string {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = bom ? raw.slice(1) : raw;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(eol);

  let end = -1;
  if (lines.length > 0 && /^---\s*$/.test(lines[0])) {
    for (let i = 1; i < lines.length; i++) {
      if (/^---\s*$/.test(lines[i])) {
        end = i;
        break;
      }
    }
  }

  if (end < 0) {
    const block: string[] = ["---"];
    for (const [k, v] of Object.entries(patch)) block.push(...renderValueLines(k, v));
    block.push("---");
    const bodyStartsWithBlank = lines.length === 0 || lines[0].trim() === "";
    const body = bodyStartsWithBlank ? lines : ["", ...lines];
    return bom + [...block, ...body].join(eol);
  }

  for (const [key, value] of Object.entries(patch)) {
    const span = keySpan(lines, 1, end, key);
    const rendered = renderValueLines(key, value);
    if (span) {
      lines.splice(span[0], span[1] - span[0], ...rendered);
      end += rendered.length - (span[1] - span[0]);
    } else {
      lines.splice(end, 0, ...rendered);
      end += rendered.length;
    }
  }
  return bom + lines.join(eol);
}

export function buildTaskMarkdown(input: {
  id: string;
  title: string;
  project: string;
  requirement: string;
  phase: string;
  priority: Priority;
  nextStep: string;
  mrBranch?: string;
  mrUrl?: string;
  linkUrl?: string;
}): string {
  const today = todayDateStr();
  const fm: Record<string, unknown> = {
    type: "task",
    id: input.id,
    title: input.title,
    project: input.project || "",
    requirement: input.requirement || "",
    phase: input.phase,
    priority: input.priority,
    blocked: "",
    last_progress: "",
    next_step: input.nextStep || "",
    created: today,
    updated: today,
  };
  if (input.mrBranch || input.mrUrl) {
    fm.mr = {
      ...(input.mrBranch ? { branch: input.mrBranch } : {}),
      ...(input.mrUrl ? { url: input.mrUrl } : {}),
      state: "open",
    };
  }
  if (input.linkUrl) {
    fm.links = [{ kind: "link", title: input.linkUrl, url: input.linkUrl }];
  }
  const dumped = yaml.dump(fm, { lineWidth: -1, noRefs: true, quotingType: '"' }).trimEnd();
  return `---\n${dumped}\n---\n\n# ${input.title}\n\n## 当前进度\n\n- 下一步：${input.nextStep || "待补充"}\n\n## 执行记录\n\n- ${today}：创建任务\n`;
}

export function buildRequirementMarkdown(input: {
  id: string;
  title: string;
  project: string;
  priority: Priority;
  status?: EntityStatus;
  linkUrl?: string;
}): string {
  const today = todayDateStr();
  const fm: Record<string, unknown> = {
    type: "requirement",
    id: input.id,
    title: input.title,
    project: input.project || "",
    status: input.status ?? "in_progress",
    priority: input.priority,
    ...(input.linkUrl ? { links: [{ kind: "doc", title: input.linkUrl, url: input.linkUrl }] } : {}),
    created: today,
    updated: today,
  };
  const dumped = yaml.dump(fm, { lineWidth: -1, noRefs: true, quotingType: '"' }).trimEnd();
  return `---\n${dumped}\n---\n\n# ${input.title}\n\n## 背景与目标\n\n## 已定结论\n\n## 验收口径\n`;
}

export function buildProjectMarkdown(input: {
  id: string;
  name: string;
  summary: string;
  repoPath?: string;
  checkCmd?: string;
}): string {
  const today = todayDateStr();
  const fm: Record<string, unknown> = {
    type: "project",
    id: input.id,
    name: input.name,
    status: "in_progress",
    summary: input.summary || "",
    repos: input.repoPath
      ? [{ name: input.name, path: input.repoPath, ...(input.checkCmd ? { check_cmd: input.checkCmd } : {}) }]
      : [],
    contexts: [],
    created: today,
    updated: today,
  };
  const dumped = yaml.dump(fm, { lineWidth: -1, noRefs: true, quotingType: '"' }).trimEnd();
  return `---\n${dumped}\n---\n\n# ${input.name}\n\n## 模块职责与边界\n\n${input.summary || ""}\n\n## 关键约定与踩坑记录\n`;
}
