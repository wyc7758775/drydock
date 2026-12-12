// 任务看板投影 Store（纯内存投影，权威永远是磁盘上的 .md 文件）：
//   - 启动全量扫描 vault 里 type: linear 的笔记，按 kind 构建 projects / requirements / tasks 投影
//   - 订阅 noteCreated / noteContentSaved / noteRenamed / noteMoved / noteTrashed / vault.onChange 自动收敛
//   - 写操作全部经 ctx.notes.create / patchProperties / saveBody（无损），乐观更新 UI、失败自动回滚
import type { PluginContext, TreeNode } from "../../kernel/api";
import {
  LINEAR_TYPE,
  buildProjectDraft,
  buildRequirementDraft,
  buildTaskDraft,
  parseEntityMarkdown,
} from "./frontmatter";
import {
  todayDateStr,
  type BoardEntity,
  type EntityStatus,
  type Priority,
  type ProjectContextItem,
  type ProjectItem,
  type ProjectRepoItem,
  type RequirementItem,
  type TaskItem,
} from "./model";

export interface BoardSnapshot {
  projects: readonly ProjectItem[];
  requirements: readonly RequirementItem[];
  tasks: readonly TaskItem[];
  loading: boolean;
  error: string | null;
}

/** 树里是否有任何节点带 meta（= 后端支持属性标记）。没有任何节点带时退回全库读 */
function treeHasMeta(nodes: readonly TreeNode[]): boolean {
  return nodes.some((n) => (n.kind === "folder" ? treeHasMeta(n.children ?? []) : n.kind === "note" && n.meta !== undefined));
}

/** 要读的笔记。后端标了 meta 时只读 type: linear 的，不再全库读文件 */
function collectMarkdownPaths(nodes: readonly TreeNode[], typedOnly: boolean, out: string[] = []): string[] {
  for (const n of nodes) {
    if (n.kind === "folder") {
      if (n.name === ".trash" || n.name === ".obsidian") continue;
      if (n.children) collectMarkdownPaths(n.children, typedOnly, out);
    } else if (n.kind === "note" && n.path !== "Home.md") {
      if (typedOnly && n.meta?.type?.toLowerCase() !== LINEAR_TYPE) continue;
      out.push(n.path);
    }
  }
  return out;
}

export class BoardStore {
  private byPath = new Map<string, BoardEntity>();
  private loading = true;
  private error: string | null = null;
  private version = 0;
  private listeners = new Set<() => void>();
  private disposed = false;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private snapshotCache: BoardSnapshot | null = null;
  /** 上次全量重扫的时间：窗口聚焦 / 切回看板时据此判断索引是否过期 */
  private lastFullAt = 0;
  private rebuilding: Promise<void> | null = null;

  constructor(private ctx: PluginContext) {}

  start(): () => void {
    void this.rebuild();
    const offEvents = this.ctx.events.on(
      [
        "noteCreated",
        "noteContentSaved",
        "noteRenamed",
        "noteMoved",
        "noteTrashed",
        "folderRenamed",
        "folderTrashed",
      ],
      (e) => {
        if (this.disposed) return;
        if (e.type === "noteCreated" || e.type === "noteContentSaved") {
          void this.refreshOne(e.path);
        } else if (e.type === "noteTrashed") {
          if (this.byPath.delete(e.path)) this.bump();
        } else if (e.type === "noteRenamed" || e.type === "noteMoved") {
          const prev = this.byPath.get(e.from);
          this.byPath.delete(e.from);
          if (prev) {
            this.byPath.set(e.to, { ...prev, path: e.to });
            this.bump();
          }
          void this.refreshOne(e.to);
        } else {
          this.scheduleRebuild();
        }
      }
    );
    const offVault = this.ctx.vault.onChange(() => {
      if (!this.disposed) this.scheduleRebuild();
    });
    // 外部写者（Codex Skill / Obsidian）改了已有文件的内容时没有事件可听：
    // 用户切回应用窗口时若索引已过期就重扫一次，保证看到的是磁盘现状
    const onFocus = () => void this.ensureFresh(2000);
    window.addEventListener("focus", onFocus);
    return () => {
      this.disposed = true;
      if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
      window.removeEventListener("focus", onFocus);
      offEvents();
      offVault();
    };
  }

  /** 索引超过 maxAgeMs 没全量重扫过就重扫（窗口聚焦 / 视图重新可见时调用） */
  ensureFresh(maxAgeMs = 3000): Promise<void> {
    if (Date.now() - this.lastFullAt < maxAgeMs) return Promise.resolve();
    return this.rebuild();
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = () => this.version;

  getSnapshot(): BoardSnapshot {
    if (this.snapshotCache) return this.snapshotCache;
    const projects: ProjectItem[] = [];
    const requirements: RequirementItem[] = [];
    const tasks: TaskItem[] = [];
    for (const item of this.byPath.values()) {
      if (item.kind === "project") projects.push(item);
      else if (item.kind === "requirement") requirements.push(item);
      else tasks.push(item);
    }
    projects.sort((a, b) => a.name.localeCompare(b.name, "zh"));
    requirements.sort((a, b) => b.updated.localeCompare(a.updated));
    tasks.sort((a, b) => b.updated.localeCompare(a.updated));
    this.snapshotCache = { projects, requirements, tasks, loading: this.loading, error: this.error };
    return this.snapshotCache;
  }

  clearError() {
    if (!this.error) return;
    this.error = null;
    this.bump();
  }

  private scheduleRebuild() {
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null;
      void this.rebuild();
    }, 180);
  }

  /** 从磁盘全量重建投影（AGENTS.md 第 2 条：投影必须可重建）；并发调用共用同一次重扫 */
  async rebuild(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.rebuilding) return this.rebuilding;
    this.rebuilding = this.doRebuild().finally(() => {
      this.rebuilding = null;
      this.lastFullAt = Date.now();
    });
    return this.rebuilding;
  }

  private async doRebuild(): Promise<void> {
    try {
      const tree = await this.ctx.vault.tree();
      if (this.disposed) return;
      const paths = collectMarkdownPaths(tree, treeHasMeta(tree));
      const next = new Map<string, BoardEntity>();
      const CONCURRENCY = 12;
      let cursor = 0;
      const worker = async () => {
        while (cursor < paths.length && !this.disposed) {
          const p = paths[cursor++];
          try {
            const { raw } = await this.ctx.vault.readNote(p);
            const entity = parseEntityMarkdown(p, raw);
            if (entity) next.set(p, entity);
          } catch {
            /* 单篇不可读跳过，不拖垮全库投影 */
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, paths.length || 1) }, worker));
      if (this.disposed) return;
      this.byPath = next;
      this.loading = false;
      this.error = null;
      this.bump();
    } catch (e) {
      if (this.disposed) return;
      this.loading = false;
      this.error = e instanceof Error ? e.message : String(e);
      this.bump();
    }
  }

  private async refreshOne(path: string): Promise<void> {
    if (this.disposed || path === "Home.md") return;
    try {
      const { raw } = await this.ctx.vault.readNote(path);
      if (this.disposed) return;
      const entity = parseEntityMarkdown(path, raw);
      // 重读结果与索引一致就不再通知：保存成功后的事件会让每次落子多出一轮重渲染，正好打断落位动画
      if (JSON.stringify(entity) === JSON.stringify(this.byPath.get(path))) return;
      if (entity) this.byPath.set(path, entity);
      else this.byPath.delete(path);
      this.bump();
    } catch {
      if (this.byPath.delete(path)) this.bump();
    }
  }

  /** 乐观更新任务属性并无损写盘，失败自动回滚 */
  async updateTask(
    path: string,
    patch: {
      title?: string;
      phase?: string;
      priority?: Priority;
      project?: string;
      requirement?: string;
      blocked?: string;
      next_step?: string;
      last_progress?: string;
    }
  ): Promise<void> {
    const prev = this.byPath.get(path);
    if (!prev || prev.kind !== "task") return;
    const today = todayDateStr();
    const optimistic: TaskItem = {
      ...prev,
      title: patch.title ?? prev.title,
      phase: patch.phase ?? prev.phase,
      priority: patch.priority ?? prev.priority,
      project: patch.project ?? prev.project,
      requirement: patch.requirement ?? prev.requirement,
      blocked: patch.blocked ?? prev.blocked,
      nextStep: patch.next_step ?? prev.nextStep,
      lastProgress: patch.last_progress ?? prev.lastProgress,
      updated: today,
    };
    this.byPath.set(path, optimistic);
    this.error = null;
    this.bump();

    try {
      await this.ctx.notes.patchProperties(path, { ...patch, updated: today });
    } catch (e) {
      this.byPath.set(path, prev);
      this.error = e instanceof Error ? e.message : String(e);
      this.bump();
    }
  }

  /** 改笔记正文（抽屉 / 详情页里的「编辑」）：只换正文，属性区原样保留；
   *  updated 与其它字段同一个写法（只到日），字段改动和正文改动不在文件里换来换去 */
  async updateBody(path: string, body: string): Promise<void> {
    const prev = this.byPath.get(path);
    if (!prev) return;
    const today = todayDateStr();
    this.byPath.set(path, { ...prev, body, updated: today });
    this.error = null;
    this.bump();
    try {
      await this.ctx.notes.saveBody(path, body, today);
    } catch (e) {
      this.byPath.set(path, prev);
      this.error = e instanceof Error ? e.message : String(e);
      this.bump();
    }
  }

  async updateRequirement(
    path: string,
    patch: { status?: EntityStatus; priority?: Priority; project?: string }
  ): Promise<void> {
    const prev = this.byPath.get(path);
    if (!prev || prev.kind !== "requirement") return;
    const today = todayDateStr();
    this.byPath.set(path, {
      ...prev,
      status: patch.status ?? prev.status,
      priority: patch.priority ?? prev.priority,
      project: patch.project ?? prev.project,
      updated: today,
    });
    this.error = null;
    this.bump();
    try {
      await this.ctx.notes.patchProperties(path, { ...patch, updated: today });
    } catch (e) {
      this.byPath.set(path, prev);
      this.error = e instanceof Error ? e.message : String(e);
      this.bump();
    }
  }

  async updateProject(
    path: string,
    patch: {
      status?: EntityStatus;
      summary?: string;
      contexts?: ProjectContextItem[];
      repos?: ProjectRepoItem[];
    }
  ): Promise<void> {
    const prev = this.byPath.get(path);
    if (!prev || prev.kind !== "project") return;
    const today = todayDateStr();
    this.byPath.set(path, {
      ...prev,
      status: patch.status ?? prev.status,
      summary: patch.summary ?? prev.summary,
      contexts: patch.contexts ?? prev.contexts,
      repos: patch.repos ?? prev.repos,
      updated: today,
    });
    this.error = null;
    this.bump();
    try {
      await this.ctx.notes.patchProperties(path, { ...patch, updated: today });
    } catch (e) {
      this.byPath.set(path, prev);
      this.error = e instanceof Error ? e.message : String(e);
      this.bump();
    }
  }

  async createTask(input: {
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
  }): Promise<string | null> {
    const folder = this.ctx.settings.get("folderTasks", "tasks").trim();
    const stem = `${input.id}-${input.title}`.slice(0, 72);
    const path = await this.ctx.notes.create(stem, folder, buildTaskDraft(input));
    if (!path) return null;
    await this.refreshOne(path);
    return path;
  }

  async createRequirement(input: {
    id: string;
    title: string;
    project: string;
    priority: Priority;
    linkUrl?: string;
  }): Promise<string | null> {
    const folder = this.ctx.settings.get("folderReqs", "requirements").trim();
    const stem = `${input.id}-${input.title}`.slice(0, 72);
    const path = await this.ctx.notes.create(stem, folder, buildRequirementDraft(input));
    if (!path) return null;
    await this.refreshOne(path);
    return path;
  }

  async createProject(input: {
    id: string;
    name: string;
    summary: string;
    repoPath?: string;
    checkCmd?: string;
  }): Promise<string | null> {
    const folder = this.ctx.settings.get("folderProjs", "projects").trim();
    const path = await this.ctx.notes.create(input.name, folder, buildProjectDraft(input));
    if (!path) return null;
    await this.refreshOne(path);
    return path;
  }

  private bump() {
    this.snapshotCache = null;
    this.version++;
    this.listeners.forEach((fn) => fn());
  }
}
