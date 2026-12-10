// 需求任务看板领域模型（纯类型与纯函数，零 IO、零 React）：
//   三层实体：Project（模块 + 上下文容器） ← Requirement（需求，可选） ← Task（单次 MR）
//   两层状态：固定 5 大类（算进度 / 筛选） + 可映射的具体研发阶段

export type StatusCategory =
  | "backlog"
  | "unstarted"
  | "started"
  | "completed"
  | "canceled"
  | "unknown";

export interface PhaseDef {
  id: string;
  category: StatusCategory;
  labelKey: string;
  order: number;
}

/** 默认 8 档研发阶段（直接贴合个人工作流 + Linear 大类体系） */
export const PHASES: readonly PhaseDef[] = [
  { id: "discussing", category: "backlog", labelKey: "phaseDiscussing", order: 0 },
  { id: "todo", category: "unstarted", labelKey: "phaseTodo", order: 1 },
  { id: "in_progress", category: "started", labelKey: "phaseInProgress", order: 2 },
  { id: "to_deploy", category: "started", labelKey: "phaseToDeploy", order: 3 },
  { id: "to_test", category: "started", labelKey: "phaseToTest", order: 4 },
  { id: "testing", category: "started", labelKey: "phaseTesting", order: 5 },
  { id: "done", category: "completed", labelKey: "phaseDone", order: 6 },
  { id: "canceled", category: "canceled", labelKey: "phaseCanceled", order: 7 },
] as const;

export const UNCLASSIFIED_PHASE: PhaseDef = {
  id: "unclassified",
  category: "unknown",
  labelKey: "phaseUnclassified",
  order: 99,
};

const PHASE_MAP = new Map<string, PhaseDef>(PHASES.map((p) => [p.id, p]));

export function phaseDefOf(phase: string): PhaseDef {
  return PHASE_MAP.get(phase) ?? UNCLASSIFIED_PHASE;
}

export function categoryOfPhase(phase: string): StatusCategory {
  return phaseDefOf(phase).category;
}

export type EntityStatus = "planned" | "in_progress" | "paused" | "completed" | "canceled";

export const ENTITY_STATUSES: readonly { id: EntityStatus; labelKey: string }[] = [
  { id: "planned", labelKey: "statusPlanned" },
  { id: "in_progress", labelKey: "statusInProgress" },
  { id: "paused", labelKey: "statusPaused" },
  { id: "completed", labelKey: "statusCompleted" },
  { id: "canceled", labelKey: "statusCanceled" },
];

export type Priority = "urgent" | "high" | "medium" | "low" | "none";

export const PRIORITIES: readonly { id: Priority; labelKey: string; rank: number }[] = [
  { id: "urgent", labelKey: "prioUrgent", rank: 0 },
  { id: "high", labelKey: "prioHigh", rank: 1 },
  { id: "medium", labelKey: "prioMedium", rank: 2 },
  { id: "low", labelKey: "prioLow", rank: 3 },
  { id: "none", labelKey: "prioNone", rank: 4 },
];

const PRIO_RANK = new Map<Priority, number>(PRIORITIES.map((p) => [p.id, p.rank]));

export function priorityRank(p: Priority): number {
  return PRIO_RANK.get(p) ?? 4;
}

export function normPriority(raw: unknown): Priority {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "urgent" || s === "high" || s === "medium" || s === "low" || s === "none") return s;
  return "none";
}

export function normEntityStatus(raw: unknown): EntityStatus {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "planned" || s === "in_progress" || s === "paused" || s === "completed" || s === "canceled") {
    return s;
  }
  return "in_progress";
}

export interface ProjectRepoItem {
  name: string;
  path?: string;
  check_cmd?: string;
}

export interface ProjectContextItem {
  kind: "note" | "link";
  target?: string;
  title?: string;
  url?: string;
  purpose?: string;
}

export interface TaskLink {
  kind: string;
  key?: string;
  title?: string;
  url: string;
}

export interface TaskMr {
  branch?: string;
  url?: string;
  state?: string;
}

export interface ProjectItem {
  kind: "project";
  path: string;
  id: string;
  name: string;
  status: EntityStatus;
  summary: string;
  repos: ProjectRepoItem[];
  contexts: ProjectContextItem[];
  created: string;
  updated: string;
  bodyPreview: string;
}

export interface RequirementItem {
  kind: "requirement";
  path: string;
  id: string;
  title: string;
  project: string;
  status: EntityStatus;
  priority: Priority;
  links: TaskLink[];
  created: string;
  updated: string;
  bodyPreview: string;
}

export interface TaskItem {
  kind: "task";
  path: string;
  id: string;
  title: string;
  project: string;
  requirement: string;
  parent: string;
  phase: string;
  priority: Priority;
  blocked: string;
  mr?: TaskMr;
  lastProgress: string;
  nextStep: string;
  codexSessions: string[];
  links: TaskLink[];
  mirrorStatus?: string;
  created: string;
  updated: string;
  bodyPreview: string;
}

export type BoardEntity = ProjectItem | RequirementItem | TaskItem;

export type TopTab = "today" | "all" | "requirements" | "projects";
export type LayoutMode = "list" | "board";
export type GroupBy = "phase" | "requirement" | "project" | "priority" | "none";
export type SortBy = "priority" | "updated" | "created" | "phase";

export interface VisibleFields {
  id: boolean;
  priority: boolean;
  project: boolean;
  requirement: boolean;
  mr: boolean;
  nextStep: boolean;
  updated: boolean;
}

export interface DisplayConfig {
  layout: LayoutMode;
  groupBy: GroupBy;
  sortBy: SortBy;
  showEmptyGroups: boolean;
  showCanceled: boolean;
  fields: VisibleFields;
}

export const DEFAULT_DISPLAY: DisplayConfig = {
  layout: "list",
  groupBy: "phase",
  sortBy: "priority",
  showEmptyGroups: false,
  showCanceled: false,
  fields: {
    id: true,
    priority: true,
    project: true,
    requirement: true,
    mr: true,
    nextStep: false,
    updated: true,
  },
};

const PROJECT_DOT_VARS = [
  "var(--tb-dot-0)",
  "var(--tb-dot-1)",
  "var(--tb-dot-2)",
  "var(--tb-dot-3)",
  "var(--tb-dot-4)",
  "var(--tb-dot-5)",
] as const;

/** 按项目 ID 派生稳定的 Linear 标签圆点色（零随机闪烁） */
export function projectDotColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return PROJECT_DOT_VARS[h % PROJECT_DOT_VARS.length];
}

export interface FilterState {
  query: string;
  project: string;
  requirement: string;
  phase: string;
  priority: string;
  blockedOnly: boolean;
}

export const EMPTY_FILTER: FilterState = {
  query: "",
  project: "",
  requirement: "",
  phase: "",
  priority: "",
  blockedOnly: false,
};

/** 剥掉 wikilink 外壳（"[[蓝牙配网]]" / "[[蓝牙配网|别名]]" → "蓝牙配网"），方便指针双向容错 */
export function stripWikiLink(ref: string): string {
  const s = ref.trim();
  const m = s.match(/^\[\[([^|\]]+)(?:\|[^\]]+)?\]\]$/);
  return (m ? m[1] : s).trim();
}

export function fileStem(path: string): string {
  return path.split("/").pop()?.replace(/\.md$/i, "") ?? path;
}

/** 把任务/需求里的 project 引用（可以是 id、name、文件名或 [[wikilink]]）解析到 ProjectItem */
export function matchProject(ref: string, projects: readonly ProjectItem[]): ProjectItem | undefined {
  const key = stripWikiLink(ref).toLowerCase();
  if (!key) return undefined;
  return projects.find(
    (p) =>
      p.id.toLowerCase() === key ||
      p.name.toLowerCase() === key ||
      fileStem(p.path).toLowerCase() === key
  );
}

/** 把任务里的 requirement 引用（可以是 id、title、文件名或 [[wikilink]]）解析到 RequirementItem */
export function matchRequirement(
  ref: string,
  requirements: readonly RequirementItem[]
): RequirementItem | undefined {
  const key = stripWikiLink(ref).toLowerCase();
  if (!key) return undefined;
  return requirements.find(
    (r) =>
      r.id.toLowerCase() === key ||
      r.title.toLowerCase() === key ||
      fileStem(r.path).toLowerCase() === key
  );
}

/** 任务的实际归属项目（支持从所属需求继承 project，避免重复手填） */
export function resolvedProjectRef(
  task: TaskItem,
  projects: readonly ProjectItem[],
  requirements: readonly RequirementItem[]
): string {
  const direct = task.project.trim();
  if (direct) {
    const p = matchProject(direct, projects);
    return p ? p.id : stripWikiLink(direct);
  }
  if (task.requirement.trim()) {
    const req = matchRequirement(task.requirement, requirements);
    if (req?.project) {
      const p = matchProject(req.project, projects);
      return p ? p.id : stripWikiLink(req.project);
    }
  }
  return "";
}

export function resolvedRequirementRef(
  task: TaskItem,
  requirements: readonly RequirementItem[]
): string {
  const raw = task.requirement.trim();
  if (!raw) return "";
  const req = matchRequirement(raw, requirements);
  return req ? req.id : stripWikiLink(raw);
}

/** 进度统计：按底层大类算完成率，canceled 不计入有效总数（对齐 Linear） */
export function taskProgress(tasks: readonly TaskItem[]): {
  total: number;
  done: number;
  active: number;
  blocked: number;
} {
  let total = 0;
  let done = 0;
  let active = 0;
  let blocked = 0;
  for (const t of tasks) {
    const cat = categoryOfPhase(t.phase);
    if (cat === "canceled") continue;
    total++;
    if (cat === "completed") done++;
    else {
      if (cat === "started") active++;
      if (t.blocked) blocked++;
    }
  }
  return { total, done, active, blocked };
}

export function todayDateStr(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 今日活跃视图判据：推进中（Started 大类）或阻塞中，或今天更新过（含今天刚完成的项） */
export function isActiveOrToday(task: TaskItem, today = todayDateStr()): boolean {
  const cat = categoryOfPhase(task.phase);
  if (cat === "canceled") return false;
  if (cat === "started") return true;
  if (task.blocked && cat !== "completed") return true;
  return task.updated.slice(0, 10) === today;
}

/** 排序比较器（升序 = 靠前）。单独导出是给拖拽预判落点用：不排整表也能算出条目会插在第几位 */
export function taskComparator(sortBy: SortBy): (a: TaskItem, b: TaskItem) => number {
  if (sortBy === "priority") {
    return (a, b) => {
      const d = priorityRank(a.priority) - priorityRank(b.priority);
      return d !== 0 ? d : b.updated.localeCompare(a.updated);
    };
  }
  if (sortBy === "phase") {
    return (a, b) => {
      const d = phaseDefOf(a.phase).order - phaseDefOf(b.phase).order;
      return d !== 0 ? d : priorityRank(a.priority) - priorityRank(b.priority);
    };
  }
  if (sortBy === "created") return (a, b) => b.created.localeCompare(a.created);
  return (a, b) => b.updated.localeCompare(a.updated);
}

export function sortTasks(tasks: readonly TaskItem[], sortBy: SortBy): TaskItem[] {
  const out = [...tasks];
  out.sort(taskComparator(sortBy));
  return out;
}

/**
 * 拖拽落点预判：把 task 打上补丁后放进目标分组，会稳定排序在第几位。
 * 稳定排序下"后到的同序条目排在后面"，所以数一下有多少条不排在它之后即可。
 */
export function predictDropIndex(
  groupTasks: readonly TaskItem[],
  task: TaskItem,
  patch: Partial<Pick<TaskItem, "phase" | "priority" | "project" | "requirement">>,
  sortBy: SortBy
): number {
  const cmp = taskComparator(sortBy);
  const patched: TaskItem = { ...task, ...patch, updated: todayDateStr() };
  let index = 0;
  for (const other of groupTasks) if (cmp(patched, other) >= 0) index++;
  return index;
}

export function filterTasks(
  tasks: readonly TaskItem[],
  filter: FilterState,
  projects: readonly ProjectItem[],
  requirements: readonly RequirementItem[],
  opts: { showCanceled: boolean; todayOnly?: boolean }
): TaskItem[] {
  const q = filter.query.trim().toLowerCase();
  const today = todayDateStr();
  return tasks.filter((t) => {
    if (!opts.showCanceled && categoryOfPhase(t.phase) === "canceled") return false;
    if (opts.todayOnly && !isActiveOrToday(t, today)) return false;
    if (filter.blockedOnly && !t.blocked) return false;
    if (filter.phase && t.phase !== filter.phase) return false;
    if (filter.priority && t.priority !== filter.priority) return false;
    if (filter.project) {
      const pRef = resolvedProjectRef(t, projects, requirements);
      if (pRef.toLowerCase() !== filter.project.toLowerCase()) return false;
    }
    if (filter.requirement) {
      const rRef = resolvedRequirementRef(t, requirements);
      if (rRef.toLowerCase() !== filter.requirement.toLowerCase()) return false;
    }
    if (q) {
      const hay = `${t.id} ${t.title} ${t.nextStep} ${t.lastProgress} ${t.blocked} ${t.mr?.branch ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function formatRelativeDate(
  iso: string,
  t: (key: string, vars?: Record<string, string | number>) => string
): string {
  const day = iso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
  const today = todayDateStr();
  if (day === today) return t("timeToday");
  const d1 = new Date(`${today}T00:00:00`).getTime();
  const d2 = new Date(`${day}T00:00:00`).getTime();
  const diff = Math.round((d1 - d2) / 86400000);
  if (diff === 1) return t("timeYesterday");
  if (diff > 1 && diff < 30) return t("timeDaysAgo", { n: diff });
  return day.slice(5);
}

/** 自动生成下一个不冲突的编号（如 BLE-001 / REQ-001） */
export function nextSequentialId(prefix: string, existingIds: readonly string[]): string {
  const clean = prefix.replace(/[^A-Za-z0-9]/g, "").toUpperCase() || "TASK";
  const re = new RegExp(`^${clean}-(\\d+)$`, "i");
  let max = 0;
  for (const id of existingIds) {
    const m = id.match(re);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${clean}-${String(max + 1).padStart(3, "0")}`;
}
