// Linear 风格需求任务看板主界面：
//   - 骨架：可收起内侧栏（视图导航 + 项目直达）+ 两级极简顶栏（40px 视图栏 + 36px 筛选条）
//   - 同源 List / Board 一键切换（Ctrl/Cmd+B）；拖拽走自研指针引擎（drag.tsx），松手无损写回 frontmatter
//   - Project 详情页分栏：左主工作区 + 右侧可收起 Project Context 面板
//   - 键盘优先（C / F / Shift+V / J / K / S / P / Space / Enter / Esc），零直连 IO
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type { PluginContext, ViewComponentProps } from "../../kernel/api";
import {
  CubeIcon,
  ChevronIcon,
  CollapseIcon,
  ComposeIcon,
  ContextPanelIcon,
  DocIcon,
  EntityStatusIcon,
  ExternalIcon,
  FilterIcon,
  GitBranchIcon,
  InboxActiveIcon,
  IssuesIcon,
  KanbanIcon,
  LinkIcon,
  ListIcon,
  NavBackIcon,
  NavForwardIcon,
  PhaseIcon,
  PlusIcon,
  PriorityIcon,
  ProjectGlyph,
  ProgressRing,
  RefreshIcon,
  RepoIcon,
  ReqIcon,
  SearchIcon,
  SidebarToggleIcon,
  SlidersIcon,
} from "./icons";
import {
  DEFAULT_DISPLAY,
  EMPTY_FILTER,
  ENTITY_STATUSES,
  PHASES,
  PRIORITIES,
  UNCLASSIFIED_PHASE,
  categoryOfPhase,
  filterTasks,
  formatRelativeDate,
  isActiveOrToday,
  matchProject,
  matchRequirement,
  phaseDefOf,
  predictDropIndex,
  resolvedProjectRef,
  resolvedRequirementRef,
  sortTasks,
  stripWikiLink,
  taskProgress,
  type DisplayConfig,
  type FilterState,
  type Priority,
  type ProjectItem,
  type RequirementItem,
  type TaskItem,
  type TopTab,
} from "./model";
import {
  AddContextForm,
  DisplayPopover,
  FilterPopover,
  PeekDrawer,
  ProjectDot,
  QuickCreateModal,
  QuickPickerModal,
  ShortcutsPopover,
  StatusSelect,
  type CreateDefaults,
} from "./overlays";
import { useFlip, useTaskDrag, type DragKind } from "./drag";
import type { BoardStore } from "./store";

interface TaskGroup {
  key: string;
  label: string;
  icon?: ReactNode;
  tasks: TaskItem[];
  /** 拖拽落入该分组时要写回 frontmatter 的补丁；没有补丁的分组不可作为落点 */
  dropPatch?: { phase?: string; project?: string; requirement?: string; priority?: Priority };
  createPreset?: { project?: string; requirement?: string; phase?: string };
  /** 空分组且未开启"显示空分组"：看板上收成最右侧的窄列，列表里只在拖拽时出现 */
  hidden?: boolean;
}

function isEditableTarget(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null;
  if (!node) return false;
  const tag = node.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || node.isContentEditable;
}

/** 读显示偏好：只认白名单取值，存坏的键逐项退回默认，不让一条坏配置拖垮整个看板 */
export function loadDisplay(ctx: PluginContext): DisplayConfig {
  const saved = ctx.settings.get<Partial<DisplayConfig> | null>("display", null);
  if (!saved || typeof saved !== "object") return DEFAULT_DISPLAY;
  return {
    layout: saved.layout === "board" ? "board" : "list",
    groupBy:
      saved.groupBy === "phase" ||
      saved.groupBy === "requirement" ||
      saved.groupBy === "project" ||
      saved.groupBy === "priority" ||
      saved.groupBy === "none"
        ? saved.groupBy
        : DEFAULT_DISPLAY.groupBy,
    sortBy:
      saved.sortBy === "priority" ||
      saved.sortBy === "updated" ||
      saved.sortBy === "created" ||
      saved.sortBy === "phase"
        ? saved.sortBy
        : DEFAULT_DISPLAY.sortBy,
    showEmptyGroups: saved.showEmptyGroups === true,
    showCanceled: saved.showCanceled === true,
    fields: { ...DEFAULT_DISPLAY.fields, ...(saved.fields ?? {}) },
  };
}

export function createBoardComponent(ctx: PluginContext, store: BoardStore) {
  return function TaskBoardView({ active, nav }: ViewComponentProps) {
    const t = ctx.i18n.useT();
    const rootRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const flip = useFlip(rootRef);
    const flipRef = useRef(flip);
    flipRef.current = flip;

    // 索引每次通知之前先量一遍条目位置，提交后再量一次做位移动画（drag.tsx 的 useFlip）
    // ctx / store 来自工厂闭包，每个视图实例固定一份，不需要进依赖数组
    const subscribe = useMemo(
      () => (fn: () => void) =>
        store.subscribe(() => {
          flipRef.current.capture();
          fn();
        }),
      []
    );
    useSyncExternalStore(subscribe, store.getVersion, store.getVersion);
    const snap = store.getSnapshot();

    const rescan = useCallback(() => {
      flipRef.current.suppressFor(1500);
      void store.rebuild();
    }, []);

    // 切回看板标签页时若索引已过期（外部写者改过文件）自动重扫
    useEffect(() => {
      if (!active) return;
      flipRef.current.suppressFor(1500);
      void store.ensureFresh();
    }, [active]);

    // 全量重扫是"整表都变"，不做位移动画（窗口聚焦会触发一次过期重扫）
    useEffect(() => {
      flipRef.current.suppressFor(1500);
      const onFocus = () => flipRef.current.suppressFor(1500);
      window.addEventListener("focus", onFocus);
      return () => window.removeEventListener("focus", onFocus);
    }, []);

    // 显示偏好落 preferences.plugins.<id>.display：设置弹窗的插件分区也能改它，两处经 settings.onChange 保持同一份
    const [display, setDisplayState] = useState<DisplayConfig>(() => loadDisplay(ctx));
    const displayRef = useRef(display);
    const setDisplay = useCallback((next: DisplayConfig | ((prev: DisplayConfig) => DisplayConfig)) => {
      const resolved = typeof next === "function" ? next(displayRef.current) : next;
      displayRef.current = resolved;
      setDisplayState(resolved);
      ctx.settings.set("display", resolved);
    }, []);
    useEffect(() => {
      const off = ctx.settings.onChange(() => {
        const next = loadDisplay(ctx);
        if (JSON.stringify(next) !== JSON.stringify(displayRef.current)) {
          displayRef.current = next;
          setDisplayState(next);
        }
      });
      return off;
    }, []);

    const [topTab, setTopTab] = useState<TopTab>("today");
    const [drillProjectId, setDrillProjectId] = useState<string | null>(null);
    const [drillReqId, setDrillReqId] = useState<string | null>(null);
    const [projectSubTab, setProjectSubTab] = useState<"tasks" | "reqs">("tasks");
    const [sideOpen, setSideOpen] = useState(true);
    const [ctxOpen, setCtxOpen] = useState(true);
    const [filter, setFilter] = useState<FilterState>(EMPTY_FILTER);
    const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
    const [collapsedCols, setCollapsedCols] = useState<Record<string, boolean>>({});
    const [selectedPath, setSelectedPath] = useState<string | null>(null);
    const [peekPath, setPeekPath] = useState<string | null>(null);
    const [openPop, setOpenPop] = useState<"display" | "filter" | "help" | null>(null);
    const [createModal, setCreateModal] = useState<CreateDefaults | null>(null);
    const [picker, setPicker] = useState<{ mode: "phase" | "priority"; task: TaskItem } | null>(null);
    const [addingCtx, setAddingCtx] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);

    const flashNotice = (msg: string) => {
      setNotice(msg);
      window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 2600);
    };

    const activeProject = useMemo(
      () => (drillProjectId ? snap.projects.find((p) => p.id === drillProjectId) ?? null : null),
      [drillProjectId, snap.projects]
    );
    const activeReq = useMemo(
      () => (drillReqId ? snap.requirements.find((r) => r.id === drillReqId) ?? null : null),
      [drillReqId, snap.requirements]
    );

    const effectiveFilter = useMemo<FilterState>(
      () => ({
        ...filter,
        project: activeProject ? activeProject.id : filter.project,
        requirement: activeReq ? activeReq.id : filter.requirement,
      }),
      [filter, activeProject, activeReq]
    );

    const showingTasks =
      topTab === "today" ||
      topTab === "all" ||
      (topTab === "requirements" && !!activeReq) ||
      (topTab === "projects" && !!activeProject && projectSubTab === "tasks");

    const visibleTasks = useMemo(() => {
      const filtered = filterTasks(snap.tasks, effectiveFilter, snap.projects, snap.requirements, {
        showCanceled: display.showCanceled,
        todayOnly: topTab === "today" && !activeProject && !activeReq,
      });
      return sortTasks(filtered, display.sortBy);
    }, [
      snap.tasks,
      snap.projects,
      snap.requirements,
      effectiveFilter,
      display.showCanceled,
      display.sortBy,
      topTab,
      activeProject,
      activeReq,
    ]);

    const todayCount = useMemo(() => snap.tasks.filter((x) => isActiveOrToday(x)).length, [snap.tasks]);

    // 全部分组（含空分组）；哪些算"隐藏"由下面的拆分统一决定
    const allGroups = useMemo<TaskGroup[]>(() => {
      if (display.groupBy === "none") {
        return [{ key: "all", label: t("tabAll"), tasks: visibleTasks }];
      }

      if (display.groupBy === "phase") {
        const list: TaskGroup[] = [];
        const known = new Set(PHASES.map((p) => p.id));
        for (const p of PHASES) {
          const items = visibleTasks.filter((x) => x.phase === p.id);
          // 与 Linear 一致：空分组默认不占整列；已取消列只在显式开启时出现
          if (!items.length && p.category === "canceled" && !display.showEmptyGroups) continue;
          list.push({
            key: `phase:${p.id}`,
            label: t(p.labelKey),
            icon: <PhaseIcon phase={p.id} />,
            tasks: items,
            dropPatch: { phase: p.id },
            createPreset: {
              phase: p.id,
              project: activeProject?.id ?? (filter.project || undefined),
              requirement: activeReq?.id ?? (filter.requirement || undefined),
            },
          });
        }
        const unknown = visibleTasks.filter((x) => !known.has(x.phase));
        if (unknown.length) {
          list.push({
            key: "phase:unclassified",
            label: t(UNCLASSIFIED_PHASE.labelKey),
            icon: <PhaseIcon phase="unclassified" />,
            tasks: unknown,
          });
        }
        return list;
      }

      if (display.groupBy === "project") {
        const map = new Map<string, TaskItem[]>();
        for (const p of snap.projects) map.set(p.id, []);
        const unassigned: TaskItem[] = [];
        for (const task of visibleTasks) {
          const ref = resolvedProjectRef(task, snap.projects, snap.requirements);
          if (!ref) unassigned.push(task);
          else {
            const arr = map.get(ref);
            if (arr) arr.push(task);
            else map.set(ref, [task]);
          }
        }
        const list: TaskGroup[] = [];
        for (const [key, items] of map) {
          const p = snap.projects.find((x) => x.id === key);
          list.push({
            key: `project:${key}`,
            label: p ? p.name : key,
            icon: p ? <ProjectGlyph id={p.id} /> : undefined,
            tasks: items,
            dropPatch: { project: key },
            createPreset: { project: key, requirement: activeReq?.id },
          });
        }
        list.push({
          key: "project:__none__",
          label: t("unassignedProject"),
          tasks: unassigned,
          dropPatch: { project: "" },
        });
        return list;
      }

      if (display.groupBy === "requirement") {
        const map = new Map<string, TaskItem[]>();
        for (const r of snap.requirements) {
          if (activeProject && matchProject(r.project, snap.projects)?.id !== activeProject.id) continue;
          map.set(r.id, []);
        }
        const standalone: TaskItem[] = [];
        for (const task of visibleTasks) {
          const ref = resolvedRequirementRef(task, snap.requirements);
          if (!ref) standalone.push(task);
          else {
            const arr = map.get(ref);
            if (arr) arr.push(task);
            else map.set(ref, [task]);
          }
        }
        const list: TaskGroup[] = [];
        for (const [key, items] of map) {
          const r = snap.requirements.find((x) => x.id === key);
          list.push({
            key: `req:${key}`,
            label: r ? `${r.id} · ${r.title}` : key,
            icon: r ? <EntityStatusIcon status={r.status} /> : undefined,
            tasks: items,
            dropPatch: { requirement: key },
            createPreset: { requirement: key, project: r?.project || activeProject?.id },
          });
        }
        list.push({
          key: "req:__none__",
          label: t("unassignedRequirement"),
          tasks: standalone,
          dropPatch: { requirement: "" },
          createPreset: { project: activeProject?.id },
        });
        return list;
      }

      const list: TaskGroup[] = [];
      for (const pr of PRIORITIES) {
        const items = visibleTasks.filter((x) => x.priority === pr.id);
        list.push({
          key: `prio:${pr.id}`,
          label: t(pr.labelKey),
          icon: <PriorityIcon priority={pr.id} />,
          tasks: items,
          dropPatch: { priority: pr.id },
          createPreset: { project: activeProject?.id, requirement: activeReq?.id },
        });
      }
      return list;
    }, [display, visibleTasks, snap.projects, snap.requirements, activeProject, activeReq, filter.project, filter.requirement, t]);

    // 空分组默认不占位，但不是删除：看板上收成最右侧的窄列、列表里拖拽时出现在底部托盘，都仍是落点。
    // 否则一列被拖空就再也拖不回去。
    const { groups, hiddenGroups } = useMemo(() => {
      if (display.showEmptyGroups || display.groupBy === "none") return { groups: allGroups, hiddenGroups: [] };
      return {
        groups: allGroups.filter((g) => g.tasks.length > 0),
        hiddenGroups: allGroups
          .filter((g) => g.tasks.length === 0)
          .map((g) => ({ ...g, hidden: true })),
      };
    }, [allGroups, display.showEmptyGroups, display.groupBy]);

    const groupMap = useMemo(() => new Map(allGroups.map((g) => [g.key, g])), [allGroups]);

    const flatOrder = useMemo(() => groups.flatMap((g) => g.tasks), [groups]);
    const selectedTask = useMemo(
      () => (selectedPath ? snap.tasks.find((x) => x.path === selectedPath) ?? null : null),
      [selectedPath, snap.tasks]
    );

    // 快览抽屉的退场：关掉后留最后一帧，宽度过渡到 0 再卸载
    const shownPeek = useMemo(
      () => (peekPath ? snap.tasks.find((x) => x.path === peekPath) ?? null : null),
      [peekPath, snap.tasks]
    );
    const [drawerExit, setDrawerExit] = useState<TaskItem | null>(null);
    const prevPeek = useRef<TaskItem | null>(null);
    useEffect(() => {
      if (!shownPeek && prevPeek.current) setDrawerExit(prevPeek.current);
      prevPeek.current = shownPeek;
    }, [shownPeek]);
    const drawerTask = shownPeek ?? drawerExit;

    // 新建任务的默认归属：需求下新建自动继承需求所属项目，供 Agent Skill 直接从 Task.md 寻址上下文
    const inheritedProject = activeReq
      ? (matchProject(activeReq.project, snap.projects)?.id ?? (stripWikiLink(activeReq.project) || undefined))
      : undefined;
    const baseProject = filter.project || inheritedProject || undefined;
    const baseRequirement = activeReq?.id ?? (filter.requirement || undefined);

    // 新建弹窗的默认类型与归属由当前所在视图决定
    const openNewModal = useCallback(
      (preset?: Partial<CreateDefaults>) => {
        setCreateModal({
          kind:
            preset?.kind ??
            (topTab === "projects" && !activeProject
              ? "project"
              : topTab === "requirements" && !activeReq
                ? "requirement"
                : "task"),
          project: preset?.project ?? activeProject?.id ?? baseProject,
          requirement: preset?.requirement ?? baseRequirement,
          phase: preset?.phase,
        });
      },
      [topTab, activeProject, activeReq, baseProject, baseRequirement]
    );

    // 键盘流：仅在当前视图可见且不在输入框里时响应
    useEffect(() => {
      if (!active) return;
      const onKey = (e: KeyboardEvent) => {
        if (createModal || picker) return;
        if (e.key === "Escape") {
          if (openPop) {
            setOpenPop(null);
            return;
          }
          if (peekPath) {
            setPeekPath(null);
            return;
          }
          return;
        }
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "b") {
          if (showingTasks) {
            e.preventDefault();
            setDisplay((prev) => ({ ...prev, layout: prev.layout === "list" ? "board" : "list" }));
          }
          return;
        }
        if (isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
        const k = e.key.toLowerCase();
        if (k === "c") {
          e.preventDefault();
          openNewModal({
            project: activeProject?.id ?? baseProject,
            requirement: baseRequirement,
          });
        } else if (k === "/") {
          if (showingTasks) {
            e.preventDefault();
            searchRef.current?.focus();
          }
        } else if (k === "f" && showingTasks) {
          e.preventDefault();
          setOpenPop((p) => (p === "filter" ? null : "filter"));
        } else if (e.shiftKey && k === "v" && showingTasks) {
          e.preventDefault();
          setOpenPop((p) => (p === "display" ? null : "display"));
        } else if ((k === "j" || e.key === "ArrowDown") && showingTasks && flatOrder.length > 0) {
          e.preventDefault();
          const idx = flatOrder.findIndex((x) => x.path === selectedPath);
          const next = flatOrder[(idx + 1) % flatOrder.length];
          setSelectedPath(next.path);
          if (peekPath) setPeekPath(next.path);
        } else if ((k === "k" || e.key === "ArrowUp") && showingTasks && flatOrder.length > 0) {
          e.preventDefault();
          const idx = flatOrder.findIndex((x) => x.path === selectedPath);
          const next = flatOrder[idx <= 0 ? flatOrder.length - 1 : idx - 1];
          setSelectedPath(next.path);
          if (peekPath) setPeekPath(next.path);
        } else if (e.key === "Enter" && selectedTask && showingTasks) {
          e.preventDefault();
          ctx.workspace.openTab(selectedTask.path, { newTab: true });
        } else if (e.key === " " && selectedTask && showingTasks) {
          e.preventDefault();
          setPeekPath((p) => (p === selectedTask.path ? null : selectedTask.path));
        } else if (k === "s" && selectedTask && showingTasks) {
          e.preventDefault();
          setPicker({ mode: "phase", task: selectedTask });
        } else if (k === "p" && selectedTask && showingTasks) {
          e.preventDefault();
          setPicker({ mode: "priority", task: selectedTask });
        }
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [
      active,
      createModal,
      picker,
      openPop,
      peekPath,
      showingTasks,
      setDisplay,
      topTab,
      activeProject,
      activeReq,
      filter.project,
      filter.requirement,
      flatOrder,
      selectedPath,
      selectedTask,
      baseProject,
      baseRequirement,
      openNewModal,
    ]);

    const openLinkedNote = (target: string) => {
      const clean = stripWikiLink(target);
      if (!clean) return;
      if (/\.md$/i.test(clean)) {
        ctx.workspace.openTab(clean, { newTab: true });
        return;
      }
      const res = ctx.directory.resolve(clean);
      if (res.kind === "resolved") {
        ctx.workspace.openTab(res.path, { newTab: true });
      } else {
        flashNotice(t("noteNotFound", { name: clean }));
      }
    };

    const copyText = (key: string, text: string) => {
      void navigator.clipboard.writeText(text).then(() => {
        setCopiedKey(key);
        window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1500);
      });
    };

    const hasChipFilters =
      (!activeProject && !!filter.project) ||
      (!activeReq && !!filter.requirement) ||
      !!filter.phase ||
      !!filter.priority ||
      filter.blockedOnly;
    const hasActiveFilter = hasChipFilters || !!filter.query.trim();

    const switchTop = (tab: TopTab) => {
      setTopTab(tab);
      setDrillProjectId(null);
      setDrillReqId(null);
      setAddingCtx(false);
    };

    const jumpProject = (projId: string) => {
      setTopTab("projects");
      setDrillReqId(null);
      setDrillProjectId(projId);
      setProjectSubTab("tasks");
      setAddingCtx(false);
    };

    const jumpRequirement = (reqId: string) => {
      setTopTab("requirements");
      setDrillProjectId(null);
      setDrillReqId(reqId);
      setAddingCtx(false);
    };

    const pickWith = (e: ReactMouseEvent, task: TaskItem, mode: "phase" | "priority") => {
      e.stopPropagation();
      setSelectedPath(task.path);
      setPicker({ mode, task });
    };
    /** 单击即选中并在右侧打开详情（Linear 的 Peek 是默认行为）；拖拽刚结束时浏览器补发的 click 不算 */
    const openPeek = (task: TaskItem) => {
      if (drag.wasDragging()) return;
      setSelectedPath(task.path);
      setPeekPath(task.path);
    };

    /** 任务行与卡片的共用内容；拖拽浮层也用它，拖起来看到的就是松手后的样子 */
    const taskContent = (task: TaskItem, kind: DragKind): ReactNode => {
      const proj = matchProject(resolvedProjectRef(task, snap.projects, snap.requirements), snap.projects);
      const req = matchRequirement(resolvedRequirementRef(task, snap.requirements), snap.requirements);

      if (kind === "row") {
        return (
          <>
            {display.fields.priority && (
              <button
                type="button"
                className="tb-cell-btn"
                title={t("pickPriorityTitle")}
                onClick={(e) => pickWith(e, task, "priority")}
              >
                <span className="tb-ico-pop" key={task.priority}>
                  <PriorityIcon priority={task.priority} />
                </span>
              </button>
            )}
            {display.fields.id && <span className="tb-id tb-row-id">{task.id}</span>}
            <button
              type="button"
              className="tb-cell-btn"
              title={t(phaseDefOf(task.phase).labelKey)}
              onClick={(e) => pickWith(e, task, "phase")}
            >
              <span className="tb-ico-pop" key={task.phase}>
                <PhaseIcon phase={task.phase} />
              </span>
            </button>
            <div className="tb-row-main">
              <span className="tb-row-title">{task.title}</span>
              {display.fields.nextStep && task.nextStep && !task.blocked && (
                <span className="tb-row-sub">{task.nextStep}</span>
              )}
            </div>
            <div className="tb-row-meta">
              {task.blocked && (
                <span className="tb-pill tb-pill-blocked" title={task.blocked}>
                  <span className="tb-dot tb-dot-danger" />
                  <span>
                    {t("blockedBadge")}: {task.blocked}
                  </span>
                </span>
              )}
              {display.fields.mr && task.mr?.branch && (
                <span className="tb-pill tb-pill-mr" title={task.mr.url ?? task.mr.branch}>
                  <GitBranchIcon />
                  <span>{task.mr.branch}</span>
                </span>
              )}
              {display.fields.requirement && req && !activeReq && (
                <button
                  type="button"
                  className="tb-pill tb-pill-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    jumpRequirement(req.id);
                  }}
                >
                  {req.id}
                </button>
              )}
              {display.fields.project && proj && !activeProject && (
                <button
                  type="button"
                  className="tb-pill tb-pill-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    jumpProject(proj.id);
                  }}
                >
                  <ProjectDot id={proj.id} />
                  <span>{proj.name}</span>
                </button>
              )}
              {display.fields.updated && (
                <span className="tb-date tb-row-date">{formatRelativeDate(task.updated, t)}</span>
              )}
            </div>
          </>
        );
      }

      return (
        <>
          <div className="tb-card-top">
            {display.fields.id ? <span className="tb-id">{task.id}</span> : <span />}
          </div>
          <div className="tb-card-head">
            <button
              type="button"
              className="tb-card-status-btn"
              title={t(phaseDefOf(task.phase).labelKey)}
              onClick={(e) => pickWith(e, task, "phase")}
            >
              <span className="tb-ico-pop" key={task.phase}>
                <PhaseIcon phase={task.phase} />
              </span>
            </button>
            <div className="tb-card-title">{task.title}</div>
          </div>
          {task.blocked ? (
            <div className="tb-card-blocked" title={task.blocked}>
              <span className="tb-dot tb-dot-danger" />
              <span>
                {t("blockedBadge")}: {task.blocked}
              </span>
            </div>
          ) : (
            display.fields.nextStep && task.nextStep && <div className="tb-card-next">{task.nextStep}</div>
          )}
          <div className="tb-card-foot">
            {display.fields.priority && (
              <button
                type="button"
                className="tb-prio-chip"
                title={t("pickPriorityTitle")}
                onClick={(e) => pickWith(e, task, "priority")}
              >
                <span className="tb-ico-pop" key={task.priority}>
                  <PriorityIcon priority={task.priority} size={13} />
                </span>
              </button>
            )}
            {display.fields.project && proj && !activeProject && (
              <button
                type="button"
                className="tb-pill tb-pill-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  jumpProject(proj.id);
                }}
              >
                <ProjectDot id={proj.id} />
                <span>{proj.name}</span>
              </button>
            )}
            {display.fields.requirement && req && !activeReq && (
              <button
                type="button"
                className="tb-pill tb-pill-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  jumpRequirement(req.id);
                }}
              >
                {req.id}
              </button>
            )}
            {display.fields.mr && task.mr?.branch && (
              <span className="tb-pill tb-pill-mr" title={task.mr.branch}>
                <GitBranchIcon />
                <span>MR</span>
              </span>
            )}
            {display.fields.updated && (
              <span className="tb-date tb-card-date">{formatRelativeDate(task.updated, t)}</span>
            )}
          </div>
        </>
      );
    };

    const drag = useTaskDrag({
      rootRef,
      isTarget: (key) => !!groupMap.get(key)?.dropPatch,
      predictIndex: (key, path) => {
        const g = groupMap.get(key);
        const task = snap.tasks.find((x) => x.path === path);
        return g && task && g.dropPatch ? predictDropIndex(g.tasks, task, g.dropPatch, display.sortBy) : (g?.tasks.length ?? 0);
      },
      onDrop: (path, key) => {
        const g = groupMap.get(key);
        const task = snap.tasks.find((x) => x.path === path);
        const patch = g?.dropPatch;
        if (!task || !patch) return false;
        const changed = (Object.keys(patch) as (keyof typeof patch)[]).some(
          (k) => patch[k] !== undefined && task[k] !== patch[k]
        );
        if (changed) void store.updateTask(path, patch);
        return changed;
      },
      renderGhost: (path, kind) => {
        const task = snap.tasks.find((x) => x.path === path);
        if (!task) return null;
        return kind === "row" ? (
          <div className="tb-ghost-chip">
            <PhaseIcon phase={task.phase} />
            <span>{task.title}</span>
          </div>
        ) : (
          <div className="tb-card tb-ghost-item">{taskContent(task, "card")}</div>
        );
      },
    });
    const dragSource = drag.drag?.taskPath;

    /** 在分组条目之间插入落点占位（正在展开的与正在收起的各一个） */
    const withSlots = (nodes: ReactNode[], groupKey: string, kind: DragKind): ReactNode[] => {
      const open = drag.slot?.key === groupKey ? drag.slot.index : -1;
      const close = drag.closing?.key === groupKey ? drag.closing.index : -1;
      if (open < 0 && close < 0) return nodes;
      const slotAt = (index: number, opening: boolean) =>
        opening ? (
          <div key={`slot-in-${index}`} className={`tb-slot tb-slot-${kind} is-open`} />
        ) : (
          <div
            key={`slot-out-${index}`}
            className={`tb-slot tb-slot-${kind} is-closing`}
            onAnimationEnd={drag.onSlotClosed}
          />
        );
      const out: ReactNode[] = [];
      nodes.forEach((node, i) => {
        if (close === i) out.push(slotAt(i, false));
        if (open === i) out.push(slotAt(i, true));
        out.push(node);
      });
      if (close >= nodes.length) out.push(slotAt(nodes.length, false));
      if (open >= nodes.length) out.push(slotAt(nodes.length, true));
      return out;
    };

    const renderTaskRow = (task: TaskItem) => {
      const isSelected = selectedPath === task.path;
      const isDone = categoryOfPhase(task.phase) === "completed";
      return (
        <div
          key={task.path}
          data-flip-id={task.path}
          className={`tb-row${isSelected ? " selected" : ""}${isDone ? " is-done" : ""}${
            dragSource === task.path ? " is-drag-source" : ""
          }`}
          onPointerDown={(e) => drag.onItemPointerDown(e, task.path, "row")}
          onClick={() => openPeek(task)}
          onDoubleClick={() => {
            if (drag.wasDragging()) return;
            ctx.workspace.openTab(task.path, { newTab: true });
          }}
        >
          {taskContent(task, "row")}
        </div>
      );
    };

    const renderTaskCard = (task: TaskItem) => {
      const isSelected = selectedPath === task.path;
      const isDone = categoryOfPhase(task.phase) === "completed";
      return (
        <div
          key={task.path}
          data-flip-id={task.path}
          className={`tb-card${isSelected ? " selected" : ""}${isDone ? " is-done" : ""}${
            dragSource === task.path ? " is-drag-source" : ""
          }`}
          onPointerDown={(e) => drag.onItemPointerDown(e, task.path, "card")}
          onClick={() => openPeek(task)}
          onDoubleClick={() => {
            if (drag.wasDragging()) return;
            ctx.workspace.openTab(task.path, { newTab: true });
          }}
        >
          {taskContent(task, "card")}
        </div>
      );
    };

    const renderTasksWorkspace = () => {
      if (snap.loading) {
        return <div className="tb-empty">{t("loadingText")}</div>;
      }
      if (visibleTasks.length === 0 && !display.showEmptyGroups) {
        return (
          <div className="tb-empty">
            <div className="tb-empty-title">{t("emptyTasksTitle")}</div>
            <p className="tb-empty-hint">{t("emptyTasksHint")}</p>
            <div className="tb-empty-actions">
              <button type="button" className="tb-btn-brand" onClick={() => openNewModal({ kind: "task" })}>
                <PlusIcon />
                <span>{t("createTaskTitle")}</span>
              </button>
              {!activeProject && !activeReq && (
                <button type="button" className="tb-btn-subtle" onClick={() => openNewModal({ kind: "project" })}>
                  <PlusIcon />
                  <span>{t("createProjTitle")}</span>
                </button>
              )}
            </div>
          </div>
        );
      }

      if (display.layout === "board") {
        // 可见列在前、隐藏的空分组收尾。放进同一个数组，分组在两种形态间切换时才会复用同一节点，FLIP 才接得上
        const cols = hiddenGroups.length ? [...groups, ...hiddenGroups] : groups;
        return (
          <div className="tb-board">
            {cols.map((g) => {
              const over = drag.overKey === g.key ? " is-over" : "";
              if (g.hidden) {
                return (
                  <section
                    key={g.key}
                    data-group-key={g.key}
                    data-drop-key={g.dropPatch ? g.key : undefined}
                    data-flip-col={g.key}
                    className={`tb-col is-collapsed is-hidden${over}`}
                  >
                    <button
                      type="button"
                      className="tb-col-hidden-head"
                      title={t("showEmptyGroups")}
                      onClick={() => setDisplay((prev) => ({ ...prev, showEmptyGroups: true }))}
                    >
                      {g.icon}
                      <span className="tb-col-title">{g.label}</span>
                    </button>
                  </section>
                );
              }
              const colClosed = !!collapsedCols[g.key];
              return (
                <section
                  key={g.key}
                  data-group-key={g.key}
                  data-drop-key={g.dropPatch ? g.key : undefined}
                  data-flip-col={g.key}
                  className={`tb-col${colClosed ? " is-collapsed" : ""}${over}`}
                >
                  <div className="tb-col-head">
                    <div className="tb-col-head-l">
                      {g.icon}
                      <span className="tb-col-title">{g.label}</span>
                      <span className="tb-count">{g.tasks.length}</span>
                    </div>
                    <div className="tb-col-head-r">
                      {g.createPreset && (
                        <button
                          type="button"
                          className="tb-icon-btn tb-col-add"
                          title={t("addTaskInGroup")}
                          onClick={() => openNewModal({ kind: "task", ...g.createPreset })}
                        >
                          <PlusIcon />
                        </button>
                      )}
                      <button
                        type="button"
                        className="tb-icon-btn tb-col-collapse"
                        title={colClosed ? t("expandCol") : t("collapseCol")}
                        aria-pressed={colClosed}
                        onClick={() => setCollapsedCols((c) => ({ ...c, [g.key]: !c[g.key] }))}
                      >
                        <CollapseIcon collapsed={colClosed} />
                      </button>
                    </div>
                  </div>
                  <div className="tb-col-clip" inert={colClosed}>
                    <div className="tb-col-body">
                      {withSlots(
                        g.tasks.map(renderTaskCard),
                        g.key,
                        "card"
                      )}
                      {g.createPreset && (
                        <button
                          type="button"
                          className="tb-col-foot-add"
                          onClick={() => openNewModal({ kind: "task", ...g.createPreset })}
                        >
                          <PlusIcon />
                          <span>{t("addIssueQuick")}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </section>
              );
            })}
          </div>
        );
      }

      return (
        <div className="tb-list">
          {groups.map((g) => {
            const isClosed = !!collapsed[g.key];
            return (
              <section
                key={g.key}
                data-group-key={g.key}
                data-drop-key={g.dropPatch ? g.key : undefined}
                className={`tb-group${isClosed ? " is-closed" : ""}${drag.overKey === g.key ? " is-over" : ""}`}
              >
                <div
                  className="tb-group-head"
                  onClick={() => setCollapsed((c) => ({ ...c, [g.key]: !c[g.key] }))}
                >
                  <div className="tb-group-head-l">
                    <span className="tb-group-chev">
                      <ChevronIcon open={!isClosed} />
                    </span>
                    {g.icon}
                    <span className="tb-group-title">{g.label}</span>
                    <span className="tb-count">{g.tasks.length}</span>
                  </div>
                  {g.createPreset && (
                    <button
                      type="button"
                      className="tb-icon-btn tb-group-add"
                      title={t("addTaskInGroup")}
                      onClick={(e) => {
                        e.stopPropagation();
                        openNewModal({ kind: "task", ...g.createPreset });
                      }}
                    >
                      <PlusIcon />
                    </button>
                  )}
                </div>
                <div className="tb-group-clip" inert={isClosed}>
                  <div className="tb-group-rows">{withSlots(g.tasks.map(renderTaskRow), g.key, "row")}</div>
                </div>
              </section>
            );
          })}
          {/* 列表里空分组平时不占位；拖拽时在底部浮出一排落点，免得空组成了拖不进去的死路 */}
          {drag.drag && hiddenGroups.length > 0 && (
            <div className="tb-hidden-tray">
              <span className="tb-hidden-tray-label">{t("hiddenGroupsTray")}</span>
              {hiddenGroups.map((g) => (
                <section
                  key={g.key}
                  data-drop-key={g.dropPatch ? g.key : undefined}
                  className={`tb-hidden-chip${drag.overKey === g.key ? " is-over" : ""}`}
                >
                  {g.icon}
                  <span>{g.label}</span>
                </section>
              ))}
            </div>
          )}
        </div>
      );
    };

    const renderRequirementsList = (items: readonly RequirementItem[]) => {
      if (items.length === 0) {
        return (
          <div className="tb-empty">
            <div className="tb-empty-title">{t("emptyReqsTitle")}</div>
            <p className="tb-empty-hint">{t("emptyReqsHint")}</p>
            <button
              type="button"
              className="tb-btn-brand"
              onClick={() => openNewModal({ kind: "requirement", project: activeProject?.id })}
            >
              <PlusIcon />
              <span>{t("createReqTitle")}</span>
            </button>
          </div>
        );
      }
      return (
        <div className="tb-table">
          <div className="tb-table-head tb-req-grid">
            <span>{t("colHeaderName")}</span>
            <span>{t("filterProject")}</span>
            <span>{t("colHeaderProgress")}</span>
            <span>{t("colHeaderStatus")}</span>
            <span className="tb-ta-r">{t("colHeaderUpdated")}</span>
          </div>
          {items.map((req) => {
            const proj = matchProject(req.project, snap.projects);
            const childTasks = snap.tasks.filter(
              (x) => resolvedRequirementRef(x, snap.requirements).toLowerCase() === req.id.toLowerCase()
            );
            const prog = taskProgress(childTasks);
            const pct = prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;
            const stDef = ENTITY_STATUSES.find((s) => s.id === req.status);
            return (
              <div key={req.path} className="tb-table-row tb-req-grid" onClick={() => jumpRequirement(req.id)}>
                <div className="tb-table-name">
                  <PriorityIcon priority={req.priority} />
                  <span className="tb-id">{req.id}</span>
                  <span className="tb-row-title">{req.title}</span>
                  {prog.blocked > 0 && (
                    <span className="tb-pill tb-pill-blocked">
                      <span className="tb-dot tb-dot-danger" />
                      <span>{t("reqBlockedCount", { n: prog.blocked })}</span>
                    </span>
                  )}
                </div>
                <div className="tb-table-cell">
                  {proj ? (
                    <span className="tb-pill">
                      <ProjectDot id={proj.id} />
                      <span>{proj.name}</span>
                    </span>
                  ) : (
                    <span className="tb-muted">—</span>
                  )}
                </div>
                <div className="tb-table-cell">
                  <div className="tb-prog">
                    <ProgressRing pct={pct} />
                    <span className="tb-prog-num">{t("reqProgress", { done: prog.done, total: prog.total })}</span>
                  </div>
                </div>
                <div className="tb-table-cell">
                  <EntityStatusIcon status={req.status} />
                  <span className="tb-cell-text">{stDef ? t(stDef.labelKey) : req.status}</span>
                </div>
                <div className="tb-table-cell tb-cell-r">
                  <span className="tb-date">{formatRelativeDate(req.updated, t)}</span>
                  <button
                    type="button"
                    className="tb-icon-btn tb-row-open"
                    title={t("btnOpenNote")}
                    onClick={(e) => {
                      e.stopPropagation();
                      ctx.workspace.openTab(req.path, { newTab: true });
                    }}
                  >
                    <ExternalIcon />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      );
    };

    const renderRequirementDetail = (req: RequirementItem) => {
      const proj = matchProject(req.project, snap.projects);
      const childTasks = snap.tasks.filter(
        (x) => resolvedRequirementRef(x, snap.requirements).toLowerCase() === req.id.toLowerCase()
      );
      const prog = taskProgress(childTasks);
      const pct = prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;

      return (
        <div className="tb-detail-wrap">
          <div className="tb-req-strip">
            <div className="tb-req-strip-l">
              {proj && (
                <button type="button" className="tb-pill tb-pill-btn" onClick={() => jumpProject(proj.id)}>
                  <ProjectDot id={proj.id} />
                  <span>{proj.name}</span>
                </button>
              )}
              <div className="tb-prog">
                <ProgressRing pct={pct} />
                <span className="tb-prog-num">{t("reqProgress", { done: prog.done, total: prog.total })}</span>
              </div>
              {req.links.map((lk, idx) => (
                <a key={idx} className="tb-link-chip" href={lk.url} target="_blank" rel="noreferrer">
                  <LinkIcon />
                  <span>{lk.title ?? lk.key ?? lk.url}</span>
                </a>
              ))}
            </div>
            <StatusSelect
              status={req.status}
              options={ENTITY_STATUSES.map((s) => ({ id: s.id, label: t(s.labelKey) }))}
              onChange={(status) => void store.updateRequirement(req.path, { status })}
            />
          </div>
          <div className="tb-detail-body">{renderTasksWorkspace()}</div>
        </div>
      );
    };

    const renderProjectsList = () => {
      if (snap.projects.length === 0) {
        return (
          <div className="tb-empty">
            <div className="tb-empty-title">{t("emptyProjsTitle")}</div>
            <p className="tb-empty-hint">{t("emptyProjsHint")}</p>
            <button type="button" className="tb-btn-brand" onClick={() => openNewModal({ kind: "project" })}>
              <PlusIcon />
              <span>{t("createProjTitle")}</span>
            </button>
          </div>
        );
      }
      return (
        <div className="tb-table">
          <div className="tb-table-head tb-proj-grid-row">
            <span>{t("colHeaderName")}</span>
            <span>{t("colHeaderStatus")}</span>
            <span>{t("colHeaderContext")}</span>
            <span>{t("colHeaderProgress")}</span>
            <span className="tb-ta-r">{t("colHeaderUpdated")}</span>
          </div>
          {snap.projects.map((p) => {
            const pTasks = snap.tasks.filter(
              (x) => resolvedProjectRef(x, snap.projects, snap.requirements).toLowerCase() === p.id.toLowerCase()
            );
            const prog = taskProgress(pTasks);
            const pct = prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;
            const ctxCount = p.contexts.length + p.repos.length;
            const stDef = ENTITY_STATUSES.find((s) => s.id === p.status);
            return (
              <div key={p.path} className="tb-table-row tb-proj-grid-row" onClick={() => jumpProject(p.id)}>
                <div className="tb-table-name tb-proj-name-cell">
                  <span className="tb-proj-ico-box">
                    <ProjectGlyph id={p.id} />
                  </span>
                  <div className="tb-proj-name-stack">
                    <div className="tb-proj-name-line">
                      <span className="tb-row-title">{p.name}</span>
                      <span className="tb-id">{p.id}</span>
                      {prog.blocked > 0 && (
                        <span className="tb-pill tb-pill-blocked">
                          <span className="tb-dot tb-dot-danger" />
                          <span>{t("reqBlockedCount", { n: prog.blocked })}</span>
                        </span>
                      )}
                    </div>
                    {p.summary && <span className="tb-proj-sub">{p.summary}</span>}
                  </div>
                </div>
                <div className="tb-table-cell">
                  <EntityStatusIcon status={p.status} />
                  <span className="tb-cell-text">{stDef ? t(stDef.labelKey) : p.status}</span>
                </div>
                <div className="tb-table-cell">
                  <span className="tb-pill">{t("projectContextCount", { n: ctxCount })}</span>
                </div>
                <div className="tb-table-cell">
                  <div className="tb-prog">
                    <ProgressRing pct={pct} />
                    <span className="tb-prog-num">{t("reqProgress", { done: prog.done, total: prog.total })}</span>
                  </div>
                </div>
                <div className="tb-table-cell tb-cell-r">
                  <span className="tb-date">{formatRelativeDate(p.updated, t)}</span>
                  <button
                    type="button"
                    className="tb-icon-btn tb-row-open"
                    title={t("btnOpenNote")}
                    onClick={(e) => {
                      e.stopPropagation();
                      ctx.workspace.openTab(p.path, { newTab: true });
                    }}
                  >
                    <ExternalIcon />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      );
    };

    /** Project 右侧属性与上下文侧栏（Linear Project Overview 同款） */
    const renderProjectContextAside = (proj: ProjectItem) => {
      const noteCtxs = proj.contexts.filter((c) => c.kind === "note");
      const linkCtxs = proj.contexts.filter((c) => c.kind === "link");
      const hasCtx = noteCtxs.length > 0 || linkCtxs.length > 0 || proj.repos.length > 0;

      return (
        <aside
          className={`tb-ctx-aside${ctxOpen ? "" : " is-closed"}`}
          inert={!ctxOpen}
          aria-label={t("contextTitle")}
        >
          <div className="tb-ctx-aside-inner">
            <div className="tb-ctx-aside-head">
              <div className="tb-ctx-aside-id">
                <ProjectGlyph id={proj.id} />
                <span className="tb-ctx-aside-name">{proj.name}</span>
                <span className="tb-id">{proj.id}</span>
              </div>
              <button
                type="button"
                className="tb-icon-btn"
                title={t("btnOpenNote")}
                onClick={() => ctx.workspace.openTab(proj.path, { newTab: true })}
              >
                <ExternalIcon />
              </button>
            </div>

            {proj.summary && <p className="tb-ctx-summary">{proj.summary}</p>}

            <div className="tb-prop-list tb-ctx-props">
              <div className="tb-prop-row">
                <span className="tb-prop-k">{t("colHeaderStatus")}</span>
                <StatusSelect
                  status={proj.status}
                  options={ENTITY_STATUSES.map((s) => ({ id: s.id, label: t(s.labelKey) }))}
                  onChange={(status) => void store.updateProject(proj.path, { status })}
                />
              </div>
            </div>

            <div className="tb-drawer-sep" />

            <div className="tb-ctx-head">
              <span className="tb-drawer-sec-head">{t("contextTitle")}</span>
              <button type="button" className="tb-ghost-btn" onClick={() => setAddingCtx((v) => !v)}>
                + {t("btnAddContext")}
              </button>
            </div>

            {addingCtx && <AddContextForm project={proj} store={store} onClose={() => setAddingCtx(false)} t={t} />}

            {!hasCtx && !addingCtx ? (
              <div className="tb-ctx-empty">{t("contextEmpty")}</div>
            ) : (
              <div className="tb-ctx-sections">
                {noteCtxs.length > 0 && (
                  <div className="tb-ctx-group">
                    <div className="tb-ctx-group-title">{t("contextNotes")}</div>
                    {noteCtxs.map((c, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className="tb-ctx-row"
                        onClick={() => c.target && openLinkedNote(c.target)}
                      >
                        <span className="tb-ctx-row-ico">
                          <DocIcon />
                        </span>
                        <span className="tb-ctx-row-body">
                          <span className="tb-ctx-item-name">{stripWikiLink(c.target ?? "")}</span>
                          {c.purpose && <span className="tb-ctx-item-sub">{c.purpose}</span>}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {proj.repos.length > 0 && (
                  <div className="tb-ctx-group">
                    <div className="tb-ctx-group-title">{t("contextRepos")}</div>
                    {proj.repos.map((r, idx) => (
                      <div key={idx} className="tb-ctx-repo">
                        <div className="tb-ctx-repo-title">
                          <RepoIcon />
                          <span>{r.name}</span>
                        </div>
                        {r.path && (
                          <div className="tb-ctx-cmd-row">
                            <code className="tb-code" title={r.path}>
                              {r.path}
                            </code>
                            <button
                              type="button"
                              className="tb-copy-btn"
                              onClick={() => copyText(`path:${idx}`, r.path as string)}
                            >
                              {copiedKey === `path:${idx}` ? t("btnCopied") : t("btnCopy")}
                            </button>
                          </div>
                        )}
                        {r.check_cmd && (
                          <div className="tb-ctx-cmd-row">
                            <code className="tb-code" title={r.check_cmd}>
                              {r.check_cmd}
                            </code>
                            <button
                              type="button"
                              className="tb-copy-btn"
                              onClick={() => copyText(`cmd:${idx}`, r.check_cmd as string)}
                            >
                              {copiedKey === `cmd:${idx}` ? t("btnCopied") : t("btnCopy")}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {linkCtxs.length > 0 && (
                  <div className="tb-ctx-group">
                    <div className="tb-ctx-group-title">{t("contextLinks")}</div>
                    {linkCtxs.map((c, idx) => (
                      <a key={idx} className="tb-ctx-row" href={c.url} target="_blank" rel="noreferrer">
                        <span className="tb-ctx-row-ico">
                          <LinkIcon />
                        </span>
                        <span className="tb-ctx-row-body">
                          <span className="tb-ctx-item-name">{c.title ?? c.url}</span>
                          {c.purpose && <span className="tb-ctx-item-sub">{c.purpose}</span>}
                        </span>
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      );
    };

    const activeProjectCtxCount = activeProject ? activeProject.contexts.length + activeProject.repos.length : 0;
    const activeProjectReqsCount = activeProject
      ? snap.requirements.filter((r) => matchProject(r.project, snap.projects)?.id === activeProject.id).length
      : 0;
    const pReqsOfActive = activeProject
      ? snap.requirements.filter((r) => matchProject(r.project, snap.projects)?.id === activeProject.id)
      : [];

    // 切视图 / 切下钻目标时内容淡入；同一视图内的数据变化不走这条
    const viewKey = `${display.layout}|${topTab}|${activeProject?.id ?? ""}|${activeReq?.id ?? ""}|${projectSubTab}`;

    return (
      <div ref={rootRef} className={`tb-root${drag.drag ? " is-dragging" : ""}`} tabIndex={-1}>
        {/* 可收起内侧栏：视图导航 + 项目直达 + 顶部快捷新建 */}
        <aside className={`tb-side${sideOpen ? "" : " is-closed"}`} inert={!sideOpen} aria-label={t("viewTitle")}>
          <div className="tb-side-inner">
            <div className="tb-side-head">
              <span className="tb-side-brand">{t("sidebarWorkspace")}</span>
              <div className="tb-side-head-r">
                <button
                  type="button"
                  className="tb-icon-btn"
                  title={t("searchPh")}
                  onClick={() => {
                    if (!showingTasks) switchTop("all");
                    window.setTimeout(() => searchRef.current?.focus(), 0);
                  }}
                >
                  <SearchIcon />
                </button>
                <button
                  type="button"
                  className="tb-compose-btn"
                  title={`${t("btnNew")} (C)`}
                  onClick={() => openNewModal()}
                >
                  <ComposeIcon />
                </button>
              </div>
            </div>

            <nav className="tb-side-nav">
              <button
                type="button"
                className={`tb-side-item${topTab === "today" && !activeProject && !activeReq ? " on" : ""}`}
                onClick={() => switchTop("today")}
              >
                <InboxActiveIcon />
                <span className="tb-side-label">{t("tabToday")}</span>
                <span className="tb-side-count">{todayCount}</span>
              </button>
              <button
                type="button"
                className={`tb-side-item${topTab === "all" && !activeProject && !activeReq ? " on" : ""}`}
                onClick={() => switchTop("all")}
              >
                <IssuesIcon />
                <span className="tb-side-label">{t("tabAll")}</span>
                <span className="tb-side-count">{snap.tasks.length}</span>
              </button>
              <button
                type="button"
                className={`tb-side-item${topTab === "requirements" && !activeReq ? " on" : ""}`}
                onClick={() => switchTop("requirements")}
              >
                <ReqIcon />
                <span className="tb-side-label">{t("tabRequirements")}</span>
                <span className="tb-side-count">{snap.requirements.length}</span>
              </button>
              <button
                type="button"
                className={`tb-side-item${topTab === "projects" && !activeProject ? " on" : ""}`}
                onClick={() => switchTop("projects")}
              >
                <CubeIcon />
                <span className="tb-side-label">{t("tabProjects")}</span>
                <span className="tb-side-count">{snap.projects.length}</span>
              </button>
            </nav>

            <div className="tb-side-sec">
              <div className="tb-side-sec-head">
                <span>{t("sidebarProjects")}</span>
                <button
                  type="button"
                  className="tb-icon-btn tb-side-sec-add"
                  title={t("createProjTitle")}
                  onClick={() => openNewModal({ kind: "project" })}
                >
                  <PlusIcon />
                </button>
              </div>
              <div className="tb-side-proj-list">
                {snap.projects.map((p) => {
                  const pCount = snap.tasks.filter(
                    (x) =>
                      categoryOfPhase(x.phase) !== "canceled" &&
                      categoryOfPhase(x.phase) !== "completed" &&
                      resolvedProjectRef(x, snap.projects, snap.requirements).toLowerCase() === p.id.toLowerCase()
                  ).length;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`tb-side-item${activeProject?.id === p.id ? " on" : ""}`}
                      onClick={() => jumpProject(p.id)}
                    >
                      <ProjectDot id={p.id} />
                      <span className="tb-side-label">{p.name}</span>
                      {pCount > 0 && <span className="tb-side-count">{pCount}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </aside>

        {/* 右侧主工作区 */}
        <div className="tb-workspace">
          {/* 第 1 级顶栏：40px 视图标题 / 面包屑 + 显示 */}
          <header className="tb-header">
            <div className="tb-header-l">
              <button
                type="button"
                className="tb-icon-btn"
                title={t("toggleSidebar")}
                aria-pressed={sideOpen}
                onClick={() => setSideOpen((v) => !v)}
              >
                <SidebarToggleIcon />
              </button>

              {nav && (
                <div className="tb-nav">
                  <button
                    type="button"
                    className="tb-icon-btn"
                    title={t("navBack")}
                    disabled={!nav.canBack}
                    onClick={() => nav.back()}
                  >
                    <NavBackIcon />
                  </button>
                  <button
                    type="button"
                    className="tb-icon-btn"
                    title={t("navForward")}
                    disabled={!nav.canForward}
                    onClick={() => nav.forward()}
                  >
                    <NavForwardIcon />
                  </button>
                </div>
              )}

              <div className="tb-header-crumb">
                {activeProject ? (
                  <>
                    <button type="button" className="tb-crumb-btn" onClick={() => switchTop("projects")}>
                      {t("tabProjects")}
                    </button>
                    <span className="tb-crumb-sep">›</span>
                    <ProjectGlyph id={activeProject.id} />
                    <span className="tb-header-title">{activeProject.name}</span>
                    <div className="tb-inline-tabs">
                      <button
                        type="button"
                        className={`tb-inline-tab${projectSubTab === "tasks" ? " on" : ""}`}
                        aria-pressed={projectSubTab === "tasks"}
                        onClick={() => setProjectSubTab("tasks")}
                      >
                        {t("projectTasksTab")}
                      </button>
                      <button
                        type="button"
                        className={`tb-inline-tab${projectSubTab === "reqs" ? " on" : ""}`}
                        aria-pressed={projectSubTab === "reqs"}
                        onClick={() => setProjectSubTab("reqs")}
                      >
                        {t("projectReqsTab")} <span className="tb-count">{activeProjectReqsCount}</span>
                      </button>
                    </div>
                  </>
                ) : activeReq ? (
                  <>
                    <button type="button" className="tb-crumb-btn" onClick={() => switchTop("requirements")}>
                      {t("tabRequirements")}
                    </button>
                    <span className="tb-crumb-sep">›</span>
                    <span className="tb-id">{activeReq.id}</span>
                    <span className="tb-header-title">{activeReq.title}</span>
                  </>
                ) : (
                  <>
                    {topTab === "today" && <InboxActiveIcon />}
                    {topTab === "all" && <IssuesIcon />}
                    {topTab === "requirements" && <ReqIcon />}
                    {topTab === "projects" && <CubeIcon />}
                    <span className="tb-header-title">
                      {topTab === "today"
                        ? t("tabToday")
                        : topTab === "all"
                          ? t("tabAll")
                          : topTab === "requirements"
                            ? t("tabRequirements")
                            : t("tabProjects")}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="tb-header-r">
              {showingTasks && (
                <>
                  <div className="tb-view-switch" role="group" aria-label={t("btnDisplay")}>
                    <button
                      type="button"
                      className={`tb-view-sw-btn${display.layout === "list" ? " on" : ""}`}
                      aria-pressed={display.layout === "list"}
                      title={`${t("layoutList")} (Ctrl+B)`}
                      onClick={() => setDisplay((prev) => ({ ...prev, layout: "list" }))}
                    >
                      <ListIcon />
                    </button>
                    <button
                      type="button"
                      className={`tb-view-sw-btn${display.layout === "board" ? " on" : ""}`}
                      aria-pressed={display.layout === "board"}
                      title={`${t("layoutBoard")} (Ctrl+B)`}
                      onClick={() => setDisplay((prev) => ({ ...prev, layout: "board" }))}
                    >
                      <KanbanIcon />
                    </button>
                  </div>

                  <div className="tb-pop-anchor">
                    <button
                      type="button"
                      className={`tb-tool-btn${openPop === "display" ? " on" : ""}`}
                      aria-expanded={openPop === "display"}
                      onClick={() => setOpenPop((p) => (p === "display" ? null : "display"))}
                      title={`${t("btnDisplay")} (Shift+V)`}
                    >
                      <SlidersIcon />
                      <span>{t("btnDisplay")}</span>
                    </button>
                    {openPop === "display" && (
                      <DisplayPopover display={display} onChange={(next) => setDisplay(next)} onClose={() => setOpenPop(null)} t={t} />
                    )}
                  </div>
                </>
              )}

              {activeProject && (
                <button
                  type="button"
                  className={`tb-tool-btn${ctxOpen ? " on" : ""}`}
                  aria-pressed={ctxOpen}
                  onClick={() => setCtxOpen((v) => !v)}
                  title={t("contextTitle")}
                >
                  <ContextPanelIcon />
                  <span>{t("toggleContext")}</span>
                  {activeProjectCtxCount > 0 && <span className="tb-count">{activeProjectCtxCount}</span>}
                </button>
              )}

              {activeReq && (
                <button
                  type="button"
                  className="tb-tool-btn"
                  onClick={() => ctx.workspace.openTab(activeReq.path, { newTab: true })}
                >
                  <span>{t("btnOpenNote")}</span>
                  <ExternalIcon />
                </button>
              )}

              {(!sideOpen || !showingTasks) && (
                <button type="button" className="tb-tool-btn" title={`${t("btnNew")} (C)`} onClick={() => openNewModal()}>
                  <PlusIcon />
                  <span>{t("btnNew")}</span>
                </button>
              )}
            </div>
          </header>

          {/* 第 2 级筛选子栏（36px，Linear 标志性双栏结构；仅任务视图显示） */}
          {showingTasks && (
            <div className="tb-subbar">
              <div className="tb-subbar-l">
                <div className="tb-pop-anchor">
                  <button
                    type="button"
                    className={`tb-filter-trigger${hasChipFilters ? " on" : ""}`}
                    aria-expanded={openPop === "filter"}
                    onClick={() => setOpenPop((p) => (p === "filter" ? null : "filter"))}
                    title={`${t("btnFilter")} (F)`}
                  >
                    <FilterIcon />
                    <span>{t("btnFilter")}</span>
                  </button>
                  {openPop === "filter" && (
                    <FilterPopover
                      filter={filter}
                      projects={snap.projects}
                      requirements={snap.requirements}
                      onChange={setFilter}
                      onClose={() => setOpenPop(null)}
                      t={t}
                    />
                  )}
                </div>

                {/* Linear 分段式筛选胶囊：[字段 | 是 | 取值 | ×] */}
                {!activeProject && filter.project && (
                  <span className="tb-filter-chip">
                    <span className="tb-fc-k">{t("filterProject")}</span>
                    <span className="tb-fc-op">{t("filterIs")}</span>
                    <span className="tb-fc-v">
                      <ProjectDot id={filter.project} />
                      {matchProject(filter.project, snap.projects)?.name ?? filter.project}
                    </span>
                    <button type="button" aria-label={t("btnClearFilters")} onClick={() => setFilter({ ...filter, project: "" })}>
                      ×
                    </button>
                  </span>
                )}
                {!activeReq && filter.requirement && (
                  <span className="tb-filter-chip">
                    <span className="tb-fc-k">{t("filterRequirement")}</span>
                    <span className="tb-fc-op">{t("filterIs")}</span>
                    <span className="tb-fc-v">{filter.requirement}</span>
                    <button type="button" aria-label={t("btnClearFilters")} onClick={() => setFilter({ ...filter, requirement: "" })}>
                      ×
                    </button>
                  </span>
                )}
                {filter.phase && (
                  <span className="tb-filter-chip">
                    <span className="tb-fc-k">{t("filterPhase")}</span>
                    <span className="tb-fc-op">{t("filterIs")}</span>
                    <span className="tb-fc-v">
                      <PhaseIcon phase={filter.phase} size={12} />
                      {t(phaseDefOf(filter.phase).labelKey)}
                    </span>
                    <button type="button" aria-label={t("btnClearFilters")} onClick={() => setFilter({ ...filter, phase: "" })}>
                      ×
                    </button>
                  </span>
                )}
                {filter.priority && (
                  <span className="tb-filter-chip">
                    <span className="tb-fc-k">{t("filterPriority")}</span>
                    <span className="tb-fc-op">{t("filterIs")}</span>
                    <span className="tb-fc-v">
                      <PriorityIcon priority={filter.priority as Priority} size={12} />
                      {t(PRIORITIES.find((p) => p.id === filter.priority)?.labelKey ?? "prioNone")}
                    </span>
                    <button type="button" aria-label={t("btnClearFilters")} onClick={() => setFilter({ ...filter, priority: "" })}>
                      ×
                    </button>
                  </span>
                )}
                {filter.blockedOnly && (
                  <span className="tb-filter-chip">
                    <span className="tb-fc-v">
                      <span className="tb-dot tb-dot-danger" />
                      {t("filterBlockedOnly")}
                    </span>
                    <button type="button" aria-label={t("btnClearFilters")} onClick={() => setFilter({ ...filter, blockedOnly: false })}>
                      ×
                    </button>
                  </span>
                )}
                {hasActiveFilter && (
                  <button type="button" className="tb-ghost-btn" onClick={() => setFilter(EMPTY_FILTER)}>
                    {t("btnClearFilters")}
                  </button>
                )}

                <label className="tb-search-inline">
                  <SearchIcon />
                  <input
                    ref={searchRef}
                    className="tb-search"
                    placeholder={t("searchPh")}
                    value={filter.query}
                    onChange={(e) => setFilter({ ...filter, query: e.target.value })}
                  />
                </label>
              </div>

              <div className="tb-subbar-r">
                <span className="tb-subbar-count">{t("taskCount", { n: visibleTasks.length })}</span>
                <button type="button" className="tb-icon-btn" title={t("refreshBoard")} onClick={rescan}>
                  <RefreshIcon />
                </button>
                <div className="tb-pop-anchor">
                  <button
                    type="button"
                    className={`tb-kbd-trigger${openPop === "help" ? " on" : ""}`}
                    title={t("shortcutsTitle")}
                    aria-label={t("shortcutsTitle")}
                    aria-expanded={openPop === "help"}
                    onClick={() => setOpenPop((p) => (p === "help" ? null : "help"))}
                  >
                    ?
                  </button>
                  {openPop === "help" && <ShortcutsPopover onClose={() => setOpenPop(null)} t={t} />}
                </div>
              </div>
            </div>
          )}

          {/* 错误或轻提示条 */}
          {(snap.error || notice) && (
            <div className="tb-banner" role="status">
              <span>{notice ?? t("writeFailed", { err: snap.error ?? "" })}</span>
              <button
                type="button"
                className="tb-ghost-btn"
                onClick={() => {
                  setNotice(null);
                  store.clearError();
                }}
              >
                ✕
              </button>
            </div>
          )}

          {/* 主画布 + 右侧检查器（任务快览抽屉打开时占着右侧，收起后才轮到 Project Context 面板） */}
          <div className="tb-main">
            <div className="tb-canvas">
              <div key={viewKey} className="tb-view-fade">
                {topTab === "projects"
                  ? activeProject
                    ? projectSubTab === "tasks"
                      ? renderTasksWorkspace()
                      : renderRequirementsList(pReqsOfActive)
                    : renderProjectsList()
                  : topTab === "requirements"
                    ? activeReq
                      ? renderRequirementDetail(activeReq)
                      : renderRequirementsList(snap.requirements)
                    : renderTasksWorkspace()}
              </div>
            </div>

            {drawerTask && showingTasks ? (
              <PeekDrawer
                task={drawerTask}
                projects={snap.projects}
                requirements={snap.requirements}
                store={store}
                onOpenNote={(p) => ctx.workspace.openTab(p, { newTab: true })}
                onClose={() => setPeekPath(null)}
                closing={!shownPeek}
                onClosed={() => setDrawerExit(null)}
                t={t}
              />
            ) : (
              // 上下文面板常驻挂载，开合只切宽度（有过渡）；被抽屉顶掉时才卸载
              activeProject && renderProjectContextAside(activeProject)
            )}
          </div>
        </div>

        {drag.ghostNode}

        {createModal && (
          <QuickCreateModal
            defaults={createModal}
            projects={snap.projects}
            requirements={snap.requirements}
            tasks={snap.tasks}
            store={store}
            ctx={ctx}
            onClose={() => setCreateModal(null)}
            t={t}
          />
        )}

        {picker && (
          <QuickPickerModal
            mode={picker.mode}
            task={picker.task}
            onPickPhase={(phase) => void store.updateTask(picker.task.path, { phase })}
            onPickPriority={(priority) => void store.updateTask(picker.task.path, { priority })}
            onClose={() => setPicker(null)}
            t={t}
          />
        )}
      </div>
    );
  };
}
