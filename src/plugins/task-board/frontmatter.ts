// 看板实体（项目 / 需求 / 任务）在 Markdown 里的形状：解析 + 新建模板。纯函数，零 IO。
// 属性区的拆分与写回不在插件里：拆分用桥接层转出的 splitFrontmatter，写回走 ctx.notes.patchProperties（无损）。
// 数据约定（AGENTS.md「笔记属性约定」）：
//   type: linear   归属——这篇笔记归本插件管
//   kind           本插件自己的分类：project / requirement / task
//   hidden: true   不进文件树、搜索、[[ 候选（Linear 的笔记只在这里看）
import { splitFrontmatter } from "../../kernel/api";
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

/** 本插件认领的笔记类型（写在属性区的 type 里） */
export const LINEAR_TYPE = "linear";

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

/** 从一篇笔记原文解析看板实体；不是本插件的笔记（type 不是 linear）或 kind 不认识则返回 null */
export function parseEntityMarkdown(path: string, raw: string): BoardEntity | null {
  const s = splitFrontmatter(raw);
  if (!s.data) return null;
  const data = s.data;
  if (str(data.type).toLowerCase() !== LINEAR_TYPE) return null;
  const kind = str(data.kind).toLowerCase();
  const stem = fileStem(path);
  const created = str(data.created);
  const updated = str(data.updated) || created;
  // 正文整段留在投影里：Linear 里不开笔记，抽屉 / 详情页直接看、直接改
  const body = s.body;

  if (kind === "project") {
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
      body,
    };
    return item;
  }

  if (kind === "requirement") {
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
      body,
    };
    return item;
  }

  if (kind === "task") {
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
      body,
    };
    return item;
  }

  return null;
}

/** 新建笔记的首版内容 */
export interface NoteDraft {
  properties: Record<string, unknown>;
  body: string;
}

// 标题、下一步只存属性区一处（权威唯一）：正文只放执行记录，不再重复写一遍
export function buildTaskDraft(input: {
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
}): NoteDraft {
  const today = todayDateStr();
  const properties: Record<string, unknown> = {
    type: LINEAR_TYPE,
    kind: "task",
    hidden: true,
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
    properties.mr = {
      ...(input.mrBranch ? { branch: input.mrBranch } : {}),
      ...(input.mrUrl ? { url: input.mrUrl } : {}),
      state: "open",
    };
  }
  if (input.linkUrl) {
    properties.links = [{ kind: "link", title: input.linkUrl, url: input.linkUrl }];
  }
  return { properties, body: `## 执行记录\n\n- ${today}：创建任务\n` };
}

export function buildRequirementDraft(input: {
  id: string;
  title: string;
  project: string;
  priority: Priority;
  status?: EntityStatus;
  linkUrl?: string;
}): NoteDraft {
  const today = todayDateStr();
  return {
    properties: {
      type: LINEAR_TYPE,
      kind: "requirement",
      hidden: true,
      id: input.id,
      title: input.title,
      project: input.project || "",
      status: input.status ?? "in_progress",
      priority: input.priority,
      ...(input.linkUrl ? { links: [{ kind: "doc", title: input.linkUrl, url: input.linkUrl }] } : {}),
      created: today,
      updated: today,
    },
    body: "## 背景与目标\n\n## 已定结论\n\n## 验收口径\n",
  };
}

export function buildProjectDraft(input: {
  id: string;
  name: string;
  summary: string;
  repoPath?: string;
  checkCmd?: string;
}): NoteDraft {
  const today = todayDateStr();
  return {
    properties: {
      type: LINEAR_TYPE,
      kind: "project",
      hidden: true,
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
    },
    body: `## 模块职责与边界\n\n${input.summary || ""}\n\n## 关键约定与踩坑记录\n`,
  };
}
