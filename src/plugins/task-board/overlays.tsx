// Linear 风格浮层与交互组件：自定义下拉（零原生 select）、Linear 开关、Display 面板、Filter 面板、
// Issue Composer 快速新建弹窗、键盘优先状态/优先级命令面板、右侧 Properties 检查器。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PluginContext } from "../../kernel/api";
import {
  CheckIcon,
  ChevronDownIcon,
  ComposeIcon,
  EntityStatusIcon,
  GitBranchIcon,
  KanbanIcon,
  ListIcon,
  PhaseIcon,
  PriorityIcon,
} from "./icons";
import {
  PHASES,
  PRIORITIES,
  matchProject,
  matchRequirement,
  nextSequentialId,
  phaseDefOf,
  projectDotColor,
  type DisplayConfig,
  type FilterState,
  type GroupBy,
  type Priority,
  type ProjectContextItem,
  type ProjectItem,
  type ProjectRepoItem,
  type RequirementItem,
  type SortBy,
  type TaskItem,
  type VisibleFields,
} from "./model";
import type { BoardStore } from "./store";

type TFunc = (key: string, vars?: Record<string, string | number>) => string;

/* ---------- Linear 基础控件：Toggle Switch & Custom Select ---------- */

export function LinearSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`tb-switch ${checked ? "on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="tb-switch-thumb" />
    </button>
  );
}

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  icon?: ReactNode;
  meta?: string;
}

export function LinearSelect<T extends string>({
  value,
  options,
  onChange,
  placeholder,
  variant = "compact",
  align = "left",
  ariaLabel,
}: {
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (next: T) => void;
  placeholder?: string;
  variant?: "pill" | "ghost" | "compact";
  align?: "left" | "right";
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const current = options.find((o) => o.value === value);

  return (
    <div ref={wrapRef} className={`tb-sel-wrap tb-sel-${variant}`}>
      <button
        type="button"
        className={`tb-sel-trigger ${open ? "open" : ""} ${!current ? "is-placeholder" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
      >
        {current?.icon && <span className="tb-sel-ico">{current.icon}</span>}
        <span className="tb-sel-label">{current?.label ?? placeholder ?? ""}</span>
        <span className="tb-sel-caret">
          <ChevronDownIcon />
        </span>
      </button>

      {open && (
        <div className={`tb-menu tb-menu-${align}`} role="listbox">
          {options.map((o) => {
            const active = o.value === value;
            return (
              <button
                key={o.value || "__empty__"}
                type="button"
                role="option"
                aria-selected={active}
                className={`tb-menu-item ${active ? "on" : ""}`}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
              >
                {o.icon && <span className="tb-menu-ico">{o.icon}</span>}
                <span className="tb-menu-text">{o.label}</span>
                {o.meta && <span className="tb-menu-meta">{o.meta}</span>}
                <span className="tb-menu-check">{active ? <CheckIcon /> : null}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** 项目彩色小圆点（Linear label dot 风格） */
export function ProjectDot({ id }: { id: string }) {
  return <span className="tb-dot" style={{ background: projectDotColor(id) }} aria-hidden />;
}

/* ---------- Display 显示偏好控件（顶栏浮层与设置弹窗共用同一份） ---------- */

/**
 * variant = "popover"：顶栏「显示」浮层（Linear 的视图级快捷开关），分组 / 排序用下拉。
 * variant = "panel"：设置弹窗的插件分区。那里正文自身可滚动，下拉会被裁掉，改用平铺的选项胶囊。
 */
export function DisplayControls({
  display,
  onChange,
  t,
  variant = "popover",
}: {
  display: DisplayConfig;
  onChange: (next: DisplayConfig) => void;
  t: TFunc;
  variant?: "popover" | "panel";
}) {
  const patch = (p: Partial<DisplayConfig>) => onChange({ ...display, ...p });
  const toggleField = (k: keyof VisibleFields) => patch({ fields: { ...display.fields, [k]: !display.fields[k] } });

  const fields: { key: keyof VisibleFields; label: string }[] = [
    { key: "id", label: t("fieldId") },
    { key: "priority", label: t("fieldPriority") },
    { key: "project", label: t("fieldProject") },
    { key: "requirement", label: t("fieldRequirement") },
    { key: "mr", label: t("fieldMr") },
    { key: "nextStep", label: t("fieldNextStep") },
    { key: "updated", label: t("fieldUpdated") },
  ];

  const groupOpts: SelectOption<GroupBy>[] = [
    { value: "phase", label: t("groupPhase") },
    { value: "requirement", label: t("groupRequirement") },
    { value: "project", label: t("groupProject") },
    { value: "priority", label: t("groupPriority") },
    { value: "none", label: t("groupNone") },
  ];

  const sortOpts: SelectOption<SortBy>[] = [
    { value: "priority", label: t("sortPriority") },
    { value: "updated", label: t("sortUpdated") },
    { value: "created", label: t("sortCreated") },
    { value: "phase", label: t("sortPhase") },
  ];

  const chipRow = (
    key: "groupBy" | "sortBy",
    label: string,
    current: string,
    options: readonly SelectOption[]
  ) => (
    <div className="tb-set-row" role="radiogroup" aria-label={label}>
      <span className="tb-set-label">{label}</span>
      <div className="tb-opt-chips">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === current}
            className={`tb-opt-chip ${o.value === current ? "on" : ""}`}
            onClick={() => patch({ [key]: o.value } as Partial<DisplayConfig>)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <>
      <div className={`tb-layout-cards ${variant === "panel" ? "tb-layout-cards-panel" : ""}`}>
        <button
          type="button"
          className={`tb-layout-card ${display.layout === "list" ? "on" : ""}`}
          aria-pressed={display.layout === "list"}
          onClick={() => patch({ layout: "list" })}
        >
          <ListIcon />
          <span>{t("layoutList")}</span>
        </button>
        <button
          type="button"
          className={`tb-layout-card ${display.layout === "board" ? "on" : ""}`}
          aria-pressed={display.layout === "board"}
          onClick={() => patch({ layout: "board" })}
        >
          <KanbanIcon />
          <span>{t("layoutBoard")}</span>
        </button>
      </div>

      {variant === "popover" ? (
        <>
          <div className="tb-pop-sep" />
          <div className="tb-pop-row">
            <span className="tb-pop-label">{t("groupBy")}</span>
            <LinearSelect
              value={display.groupBy}
              options={groupOpts}
              onChange={(groupBy) => patch({ groupBy })}
              variant="compact"
              align="right"
              ariaLabel={t("groupBy")}
            />
          </div>
          <div className="tb-pop-row">
            <span className="tb-pop-label">{t("sortBy")}</span>
            <LinearSelect
              value={display.sortBy}
              options={sortOpts}
              onChange={(sortBy) => patch({ sortBy })}
              variant="compact"
              align="right"
              ariaLabel={t("sortBy")}
            />
          </div>
        </>
      ) : (
        <>
          <div className="tb-pop-sep" />
          {chipRow("groupBy", t("groupBy"), display.groupBy, groupOpts)}
          {chipRow("sortBy", t("sortBy"), display.sortBy, sortOpts)}
        </>
      )}

      <div className="tb-pop-sep" />

      <div className="tb-pop-row">
        <span className="tb-pop-label">{t("showEmptyGroups")}</span>
        <LinearSwitch
          checked={display.showEmptyGroups}
          onChange={(showEmptyGroups) => patch({ showEmptyGroups })}
          label={t("showEmptyGroups")}
        />
      </div>

      <div className="tb-pop-row">
        <span className="tb-pop-label">{t("showCanceled")}</span>
        <LinearSwitch
          checked={display.showCanceled}
          onChange={(showCanceled) => patch({ showCanceled })}
          label={t("showCanceled")}
        />
      </div>

      <div className="tb-pop-sep" />
      <div className="tb-pop-subhead">{t("visibleFields")}</div>
      <div className="tb-chip-grid">
        {fields.map((f) => (
          <button
            key={f.key}
            type="button"
            aria-pressed={display.fields[f.key]}
            className={`tb-toggle-chip ${display.fields[f.key] ? "on" : ""}`}
            onClick={() => toggleField(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>
    </>
  );
}

export function DisplayPopover({
  display,
  onChange,
  onClose,
  t,
}: {
  display: DisplayConfig;
  onChange: (next: DisplayConfig) => void;
  onClose: () => void;
  t: TFunc;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [onClose]);

  return (
    <div ref={ref} className="tb-popover tb-popover-right" role="dialog" aria-label={t("btnDisplay")}>
      <DisplayControls display={display} onChange={onChange} t={t} variant="popover" />
    </div>
  );
}

/* ---------- 键盘快捷键浮层（?） ---------- */

export function ShortcutsPopover({ onClose, t }: { onClose: () => void; t: TFunc }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [onClose]);

  const rows: [string, string][] = [
    ["C", t("scNew")],
    ["Ctrl B", t("scLayout")],
    ["F", t("scFilter")],
    ["Shift V", t("scDisplay")],
    ["/", t("scSearch")],
    ["J K", t("scMove")],
    ["Space", t("scPeek")],
    ["Enter", t("scEnter")],
    ["S", t("scPhase")],
    ["P", t("scPriority")],
  ];

  return (
    <div ref={ref} className="tb-popover tb-popover-right tb-help" role="dialog" aria-label={t("shortcutsTitle")}>
      <div className="tb-pop-subhead">{t("shortcutsTitle")}</div>
      {rows.map(([keys, label]) => (
        <div key={label} className="tb-help-row">
          <span>{label}</span>
          <span className="tb-help-keys">
            {keys.split(" ").map((k) => (
              <kbd key={k} className="tb-kbd">
                {k}
              </kbd>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

/* ---------- Filter 筛选面板（F） ---------- */

export function FilterPopover({
  filter,
  projects,
  requirements,
  onChange,
  onClose,
  t,
}: {
  filter: FilterState;
  projects: readonly ProjectItem[];
  requirements: readonly RequirementItem[];
  onChange: (next: FilterState) => void;
  onClose: () => void;
  t: TFunc;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [onClose]);

  const projOpts: SelectOption[] = [
    { value: "", label: t("filterAll") },
    ...projects.map((p) => ({
      value: p.id,
      label: p.name,
      icon: <ProjectDot id={p.id} />,
      meta: p.id,
    })),
  ];

  const reqOpts: SelectOption[] = [
    { value: "", label: t("filterAll") },
    ...requirements.map((r) => ({
      value: r.id,
      label: r.title,
      icon: <EntityStatusIcon status={r.status} size={13} />,
      meta: r.id,
    })),
  ];

  const phaseOpts: SelectOption[] = [
    { value: "", label: t("filterAll") },
    ...PHASES.map((p) => ({
      value: p.id,
      label: t(p.labelKey),
      icon: <PhaseIcon phase={p.id} size={13} />,
    })),
  ];

  const prioOpts: SelectOption[] = [
    { value: "", label: t("filterAll") },
    ...PRIORITIES.map((p) => ({
      value: p.id,
      label: t(p.labelKey),
      icon: <PriorityIcon priority={p.id} size={13} />,
    })),
  ];

  return (
    <div ref={ref} className="tb-popover tb-popover-left" role="dialog" aria-label={t("btnFilter")}>
      <div className="tb-pop-row">
        <span className="tb-pop-label">{t("filterProject")}</span>
        <LinearSelect
          value={filter.project}
          options={projOpts}
          onChange={(project) => onChange({ ...filter, project })}
          variant="compact"
          align="right"
        />
      </div>

      <div className="tb-pop-row">
        <span className="tb-pop-label">{t("filterRequirement")}</span>
        <LinearSelect
          value={filter.requirement}
          options={reqOpts}
          onChange={(requirement) => onChange({ ...filter, requirement })}
          variant="compact"
          align="right"
        />
      </div>

      <div className="tb-pop-row">
        <span className="tb-pop-label">{t("filterPhase")}</span>
        <LinearSelect
          value={filter.phase}
          options={phaseOpts}
          onChange={(phase) => onChange({ ...filter, phase })}
          variant="compact"
          align="right"
        />
      </div>

      <div className="tb-pop-row">
        <span className="tb-pop-label">{t("filterPriority")}</span>
        <LinearSelect
          value={filter.priority}
          options={prioOpts}
          onChange={(priority) => onChange({ ...filter, priority })}
          variant="compact"
          align="right"
        />
      </div>

      <div className="tb-pop-sep" />

      <div className="tb-pop-row">
        <span className="tb-pop-label">{t("filterBlockedOnly")}</span>
        <LinearSwitch
          checked={filter.blockedOnly}
          onChange={(blockedOnly) => onChange({ ...filter, blockedOnly })}
          label={t("filterBlockedOnly")}
        />
      </div>
    </div>
  );
}

/* ---------- Linear Issue Composer 快速新建弹窗（C / ✎） ---------- */

export type CreateKind = "task" | "requirement" | "project";

export interface CreateDefaults {
  kind: CreateKind;
  project?: string;
  requirement?: string;
  phase?: string;
}

export function QuickCreateModal({
  defaults,
  projects,
  requirements,
  tasks,
  store,
  onClose,
  t,
}: {
  defaults: CreateDefaults;
  projects: readonly ProjectItem[];
  requirements: readonly RequirementItem[];
  tasks: readonly TaskItem[];
  store: BoardStore;
  onClose: () => void;
  t: TFunc;
}) {
  const [kind, setKind] = useState<CreateKind>(defaults.kind);
  const [project, setProject] = useState(defaults.project ?? "");
  const [requirement, setRequirement] = useState(defaults.requirement ?? "");
  const [phase, setPhase] = useState(defaults.phase ?? "todo");
  const [priority, setPriority] = useState<Priority>("medium");
  const [customId, setCustomId] = useState("");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [nextStep, setNextStep] = useState("");
  const [mrBranch, setMrBranch] = useState("");
  const [mrUrl, setMrUrl] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [checkCmd, setCheckCmd] = useState("");
  const [showExtras, setShowExtras] = useState(false);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    titleRef.current?.focus();
  }, [kind]);

  const suggestedId =
    kind === "task"
      ? nextSequentialId(project || "TASK", tasks.map((x) => x.id))
      : kind === "requirement"
        ? nextSequentialId("REQ", requirements.map((x) => x.id))
        : "";

  const filteredReqs = project
    ? requirements.filter((r) => !r.project || r.project.toLowerCase() === project.toLowerCase())
    : requirements;

  const phaseOpts: SelectOption[] = PHASES.map((p) => ({
    value: p.id,
    label: t(p.labelKey),
    icon: <PhaseIcon phase={p.id} size={13} />,
  }));

  const prioOpts: SelectOption<Priority>[] = PRIORITIES.map((p) => ({
    value: p.id,
    label: t(p.labelKey),
    icon: <PriorityIcon priority={p.id} size={13} />,
  }));

  const projOpts: SelectOption[] = [
    { value: "", label: t("noProjectOption") },
    ...projects.map((p) => ({
      value: p.id,
      label: p.name,
      icon: <ProjectDot id={p.id} />,
      meta: p.id,
    })),
  ];

  const reqOpts: SelectOption[] = [
    { value: "", label: t("noReqOption") },
    ...filteredReqs.map((r) => ({
      value: r.id,
      label: r.title,
      icon: <EntityStatusIcon status={r.status} size={13} />,
      meta: r.id,
    })),
  ];

  const submit = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle || busy) return;
    setBusy(true);
    try {
      if (kind === "task") {
        await store.createTask({
          id: customId.trim() || suggestedId,
          title: cleanTitle,
          project,
          requirement,
          phase,
          priority,
          nextStep: nextStep.trim(),
          mrBranch: mrBranch.trim() || undefined,
          mrUrl: mrUrl.trim() || undefined,
          linkUrl: linkUrl.trim() || undefined,
        });
      } else if (kind === "requirement") {
        await store.createRequirement({
          id: customId.trim() || suggestedId,
          title: cleanTitle,
          project,
          priority,
          linkUrl: linkUrl.trim() || undefined,
        });
      } else {
        const pid =
          customId.trim().toUpperCase() ||
          cleanTitle.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase() ||
          nextSequentialId("PRJ", projects.map((p) => p.id));
        await store.createProject({
          id: pid,
          name: cleanTitle,
          summary: summary.trim(),
          repoPath: repoPath.trim() || undefined,
          checkCmd: checkCmd.trim() || undefined,
        });
      }
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="tb-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="tb-modal"
        role="dialog"
        aria-label={
          kind === "task"
            ? t("createTaskTitle")
            : kind === "requirement"
              ? t("createReqTitle")
              : t("createProjTitle")
        }
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            void submit();
          }
        }}
      >
        {/* Linear 极简顶部面包屑栏：实体类型切换 + 可编辑编号徽章 */}
        <div className="tb-modal-head">
          <div className="tb-modal-head-l">
            <div className="tb-kind-tabs">
              <button
                type="button"
                className={`tb-kind-tab ${kind === "task" ? "on" : ""}`}
                onClick={() => setKind("task")}
              >
                {t("createKindTask")}
              </button>
              <button
                type="button"
                className={`tb-kind-tab ${kind === "requirement" ? "on" : ""}`}
                onClick={() => setKind("requirement")}
              >
                {t("createKindReq")}
              </button>
              <button
                type="button"
                className={`tb-kind-tab ${kind === "project" ? "on" : ""}`}
                onClick={() => setKind("project")}
              >
                {t("createKindProj")}
              </button>
            </div>
            <span className="tb-crumb-sep">›</span>
            <input
              className="tb-id-inline-input"
              aria-label={t("formId")}
              placeholder={kind === "project" ? "BLE / IM" : suggestedId || "TASK-001"}
              value={customId}
              onChange={(e) => setCustomId(e.target.value)}
            />
          </div>
          <button type="button" className="tb-icon-btn" onClick={onClose} title={t("btnClose")}>
            ✕
          </button>
        </div>

        {/* Linear 无边框大标题 + 副行描述 */}
        <div className="tb-modal-body">
          <input
            ref={titleRef}
            className="tb-title-input"
            placeholder={kind === "project" ? t("formProjNamePh") : t("formTitlePh")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
          />

          {kind === "task" && (
            <input
              className="tb-desc-input"
              placeholder={t("formNextStepPh")}
              value={nextStep}
              onChange={(e) => setNextStep(e.target.value)}
            />
          )}

          {kind === "project" && (
            <input
              className="tb-desc-input"
              placeholder={t("formSummaryPh")}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
            />
          )}

          {/* Linear 属性胶囊条：阶段 / 优先级 / 项目 / 需求 */}
          {kind !== "project" && (
            <div className="tb-compose-pills">
              {kind === "task" && (
                <LinearSelect
                  value={phase}
                  options={phaseOpts}
                  onChange={setPhase}
                  variant="pill"
                  ariaLabel={t("formPhase")}
                />
              )}
              <LinearSelect
                value={priority}
                options={prioOpts}
                onChange={setPriority}
                variant="pill"
                ariaLabel={t("formPriority")}
              />
              <LinearSelect
                value={project}
                options={projOpts}
                onChange={setProject}
                variant="pill"
                ariaLabel={t("formProject")}
              />
              {kind === "task" && (
                <LinearSelect
                  value={requirement}
                  options={reqOpts}
                  onChange={setRequirement}
                  variant="pill"
                  ariaLabel={t("formRequirement")}
                />
              )}
              <button
                type="button"
                className={`tb-extra-toggle ${showExtras ? "on" : ""}`}
                onClick={() => setShowExtras((v) => !v)}
              >
                <GitBranchIcon />
                <span>{t("moreOptions")}</span>
              </button>
            </div>
          )}

          {kind === "task" && showExtras && (
            <div className="tb-compose-extras">
              <input
                className="tb-input"
                placeholder={t("formMrBranchPh")}
                value={mrBranch}
                onChange={(e) => setMrBranch(e.target.value)}
              />
              <input
                className="tb-input"
                placeholder={t("formMrUrlPh")}
                value={mrUrl}
                onChange={(e) => setMrUrl(e.target.value)}
              />
              <input
                className="tb-input tb-span-full"
                placeholder={t("formLinkUrlPh")}
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
              />
            </div>
          )}

          {kind === "requirement" && showExtras && (
            <div className="tb-compose-extras">
              <input
                className="tb-input tb-span-full"
                placeholder={t("formLinkUrlPh")}
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
              />
            </div>
          )}

          {kind === "project" && (
            <div className="tb-compose-extras">
              <input
                className="tb-input"
                placeholder={t("contextRepoPathPh")}
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
              />
              <input
                className="tb-input"
                placeholder={t("contextCheckCmdPh")}
                value={checkCmd}
                onChange={(e) => setCheckCmd(e.target.value)}
              />
            </div>
          )}
        </div>

        <div className="tb-modal-foot">
          <div className="tb-modal-actions">
            <button type="button" className="tb-btn-subtle" onClick={onClose}>
              {t("btnCancel")}
            </button>
            <button
              type="button"
              className="tb-btn-brand"
              disabled={!title.trim() || busy}
              onClick={() => void submit()}
            >
              {t("btnCreate")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Linear 命令面板式快捷状态 / 优先级选择器（S / P 或点击图标） ---------- */

export function QuickPickerModal({
  mode,
  task,
  onPickPhase,
  onPickPriority,
  onClose,
  t,
}: {
  mode: "phase" | "priority";
  task: TaskItem;
  onPickPhase: (phase: string) => void;
  onPickPriority: (priority: Priority) => void;
  onClose: () => void;
  t: TFunc;
}) {
  const items =
    mode === "phase"
      ? PHASES.map((p) => ({
          id: p.id,
          label: t(p.labelKey),
          icon: <PhaseIcon phase={p.id} size={14} />,
          current: task.phase === p.id,
        }))
      : PRIORITIES.map((p) => ({
          id: p.id,
          label: t(p.labelKey),
          icon: <PriorityIcon priority={p.id} size={14} />,
          current: task.priority === p.id,
        }));

  const initialIdx = Math.max(0, items.findIndex((i) => i.current));
  const [focusIdx, setFocusIdx] = useState(initialIdx);

  const pick = (id: string) => {
    if (mode === "phase") onPickPhase(id);
    else onPickPriority(id as Priority);
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        setFocusIdx((i) => (i + 1) % items.length);
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        setFocusIdx((i) => (i <= 0 ? items.length - 1 : i - 1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        const item = items[focusIdx];
        if (item) pick(item.id);
      } else if (/^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (items[idx]) {
          e.preventDefault();
          pick(items[idx].id);
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  return (
    <div
      className="tb-mask tb-mask-soft"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="tb-picker" role="menu">
        <div className="tb-picker-head">
          <span className="tb-picker-title">
            {mode === "phase" ? t("pickPhaseTitle") : t("pickPriorityTitle")}
          </span>
          <span className="tb-id">{task.id}</span>
        </div>
        <div className="tb-picker-list">
          {items.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              className={`tb-picker-item ${idx === focusIdx ? "focused" : ""} ${item.current ? "on" : ""}`}
              onMouseEnter={() => setFocusIdx(idx)}
              onClick={() => pick(item.id)}
            >
              {item.icon}
              <span className="tb-picker-label">{item.label}</span>
              <span className="tb-picker-check">{item.current ? <CheckIcon /> : null}</span>
              <kbd className="tb-kbd">{idx + 1}</kbd>
            </button>
          ))}
        </div>
        <div className="tb-picker-foot">{t("pickerHint")}</div>
      </div>
    </div>
  );
}

/* ---------- 笔记正文：Linear 里不开笔记，正文就在这里看、在这里改 ---------- */

export function NoteBody({
  ctx,
  body,
  onSave,
  t,
  compact = false,
}: {
  ctx: PluginContext;
  body: string;
  onSave: (body: string) => Promise<void>;
  t: TFunc;
  /** 窄容器（项目上下文侧栏）：默认收起，点开才展开 */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(!compact);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const hostRef = useRef<HTMLDivElement>(null);
  const html = useMemo(() => (body.trim() ? ctx.ui.markdownToHtml(body) : ""), [body, ctx]);

  // 渲染器输出的是占位符：挂进 DOM 后把 vault 图片 / 语音换成真实资源
  useEffect(() => {
    if (hostRef.current && html) void ctx.ui.hydrateMarkdown(hostRef.current);
  }, [html, ctx]);

  const save = async () => {
    if (draft !== body) await onSave(draft);
    setEditing(false);
  };

  return (
    <div className={`tb-note-body${compact ? " is-compact" : ""}${open ? " is-open" : ""}`}>
      <div className="tb-drawer-sec-head tb-note-body-head">
        <button type="button" className="tb-note-body-toggle" onClick={() => setOpen((v) => !v)}>
          <span>{t("bodyLabel")}</span>
          <ChevronDownIcon />
        </button>
        {open && !editing && body.trim() !== "" && (
          <button
            type="button"
            className="tb-icon-btn"
            title={t("bodyEdit")}
            onClick={() => {
              setDraft(body);
              setEditing(true);
            }}
          >
            <ComposeIcon />
          </button>
        )}
      </div>
      {open &&
        (editing ? (
          <div className="tb-note-body-edit">
            <textarea
              className="tb-input tb-body-textarea"
              value={draft}
              spellCheck={false}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setEditing(false);
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void save();
              }}
            />
            <div className="tb-note-body-actions">
              <button type="button" className="tb-btn-brand tb-btn-xs" onClick={() => void save()}>
                {t("bodySave")}
              </button>
              <button type="button" className="tb-btn-subtle tb-btn-xs" onClick={() => setEditing(false)}>
                {t("btnCancel")}
              </button>
              <span className="tb-note-body-hint">{t("bodySaveHint")}</span>
            </div>
          </div>
        ) : body.trim() ? (
          <div ref={hostRef} className="tb-md" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <button
            type="button"
            className="tb-body-empty"
            onClick={() => {
              setDraft(body);
              setEditing(true);
            }}
          >
            {t("bodyEmpty")}
          </button>
        ))}
    </div>
  );
}

/* ---------- Linear 右侧 Properties 属性检查器（Space / ⋯） ---------- */

export function PeekDrawer({
  task,
  projects,
  requirements,
  store,
  ctx,
  onClose,
  closing = false,
  onClosed,
  t,
}: {
  task: TaskItem;
  projects: readonly ProjectItem[];
  requirements: readonly RequirementItem[];
  store: BoardStore;
  ctx: PluginContext;
  onClose: () => void;
  /** 正在收起：宽度过渡到 0 后由 onClosed 卸载 */
  closing?: boolean;
  onClosed?: () => void;
  t: TFunc;
}) {
  const [blockedDraft, setBlockedDraft] = useState(task.blocked);
  const [nextDraft, setNextDraft] = useState(task.nextStep);
  const [copiedId, setCopiedId] = useState(false);
  // 标题就地改名（Linear：点标题直接改）；改的是属性区的 title，卡片立刻跟随
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [prevPath, setPrevPath] = useState(task.path);
  if (prevPath !== task.path) {
    setPrevPath(task.path);
    setBlockedDraft(task.blocked);
    setNextDraft(task.nextStep);
    setCopiedId(false);
    setEditingTitle(false);
  }

  const commitTitle = () => {
    setEditingTitle(false);
    const next = titleDraft.trim();
    if (next && next !== task.title) void store.updateTask(task.path, { title: next });
  };

  const proj = matchProject(task.project, projects);
  const req = matchRequirement(task.requirement, requirements);

  const phaseOpts: SelectOption[] = [
    ...(phaseDefOf(task.phase).id === "unclassified"
      ? [{ value: task.phase, label: t("phaseUnclassified"), icon: <PhaseIcon phase="unclassified" size={13} /> }]
      : []),
    ...PHASES.map((p) => ({
      value: p.id,
      label: t(p.labelKey),
      icon: <PhaseIcon phase={p.id} size={13} />,
    })),
  ];

  const prioOpts: SelectOption<Priority>[] = PRIORITIES.map((p) => ({
    value: p.id,
    label: t(p.labelKey),
    icon: <PriorityIcon priority={p.id} size={13} />,
  }));

  const projOpts: SelectOption[] = [
    { value: "", label: t("noProjectOption") },
    ...projects.map((p) => ({
      value: p.id,
      label: p.name,
      icon: <ProjectDot id={p.id} />,
      meta: p.id,
    })),
  ];

  const reqOpts: SelectOption[] = [
    { value: "", label: t("noReqOption") },
    ...requirements.map((r) => ({
      value: r.id,
      label: r.title,
      icon: <EntityStatusIcon status={r.status} size={13} />,
      meta: r.id,
    })),
  ];

  return (
    <aside
      className={`tb-drawer ${closing ? "is-closing" : ""}`}
      aria-label={task.title}
      onAnimationEnd={(e) => {
        if (closing && e.target === e.currentTarget) onClosed?.();
      }}
    >
      <div className="tb-drawer-head">
        <button
          type="button"
          className="tb-id-copy"
          title={t("copyId")}
          onClick={() => {
            void navigator.clipboard.writeText(task.id).then(() => {
              setCopiedId(true);
              window.setTimeout(() => setCopiedId(false), 1400);
            });
          }}
        >
          <span className="tb-id">{copiedId ? t("btnCopied") : task.id}</span>
        </button>
        <div className="tb-drawer-actions">
          <button type="button" className="tb-icon-btn" onClick={onClose} title={t("btnClose")}>
            ✕
          </button>
        </div>
      </div>

      <div className="tb-drawer-body">
        {editingTitle ? (
          <input
            className="tb-drawer-title-input"
            value={titleDraft}
            autoFocus
            spellCheck={false}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") {
                e.stopPropagation();
                setEditingTitle(false);
              }
            }}
          />
        ) : (
          <h3
            className="tb-drawer-title is-editable"
            title={t("titleEditTip")}
            onClick={() => {
              setTitleDraft(task.title);
              setEditingTitle(true);
            }}
          >
            {task.title}
          </h3>
        )}

        {/* 正文：Linear 的 issue 描述位。默认渲染只读，点「编辑」直接改源码 */}
        <NoteBody ctx={ctx} body={task.body} onSave={(next) => store.updateBody(task.path, next)} t={t} />

        {/* Linear 原生无框双列属性列表 */}
        <div className="tb-prop-section">
          <div className="tb-drawer-sec-head">{t("propertiesTitle")}</div>
          <div className="tb-prop-list">
            <div className="tb-prop-row">
              <span className="tb-prop-k">{t("filterPhase")}</span>
              <LinearSelect
                value={task.phase}
                options={phaseOpts}
                onChange={(phase) => void store.updateTask(task.path, { phase })}
                variant="ghost"
                align="left"
              />
            </div>

            <div className="tb-prop-row">
              <span className="tb-prop-k">{t("filterPriority")}</span>
              <LinearSelect
                value={task.priority}
                options={prioOpts}
                onChange={(priority) => void store.updateTask(task.path, { priority })}
                variant="ghost"
                align="left"
              />
            </div>

            <div className="tb-prop-row">
              <span className="tb-prop-k">{t("formProject")}</span>
              <LinearSelect
                value={proj?.id ?? task.project}
                options={projOpts}
                onChange={(project) => void store.updateTask(task.path, { project })}
                variant="ghost"
                align="left"
              />
            </div>

            <div className="tb-prop-row">
              <span className="tb-prop-k">{t("formRequirement")}</span>
              <LinearSelect
                value={req?.id ?? task.requirement}
                options={reqOpts}
                onChange={(requirement) => void store.updateTask(task.path, { requirement })}
                variant="ghost"
                align="left"
              />
            </div>
          </div>
        </div>

        <div className="tb-drawer-sep" />

        <div className="tb-drawer-sec">
          <div className="tb-drawer-sec-head">{t("blockedBadge")}</div>
          <input
            className="tb-ghost-input"
            placeholder={t("blockedPh")}
            value={blockedDraft}
            onChange={(e) => setBlockedDraft(e.target.value)}
            onBlur={() => {
              if (blockedDraft.trim() !== task.blocked) {
                void store.updateTask(task.path, { blocked: blockedDraft.trim() });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
          />
        </div>

        <div className="tb-drawer-sec">
          <div className="tb-drawer-sec-head">{t("nextStepLabel")}</div>
          <input
            className="tb-ghost-input"
            placeholder={t("formNextStepPh")}
            value={nextDraft}
            onChange={(e) => setNextDraft(e.target.value)}
            onBlur={() => {
              if (nextDraft.trim() !== task.nextStep) {
                void store.updateTask(task.path, { next_step: nextDraft.trim() });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
          />
        </div>

        {task.lastProgress && (
          <div className="tb-drawer-sec">
            <div className="tb-drawer-sec-head">{t("lastProgressLabel")}</div>
            <div className="tb-drawer-text">{task.lastProgress}</div>
          </div>
        )}

        {task.mr && (
          <div className="tb-drawer-sec">
            <div className="tb-drawer-sec-head">{t("mrLabel")}</div>
            <div className="tb-mr-box">
              {task.mr.branch && (
                <span className="tb-pill tb-pill-mr">
                  <GitBranchIcon />
                  <span>{task.mr.branch}</span>
                </span>
              )}
              {task.mr.url && (
                <a className="tb-link" href={task.mr.url} target="_blank" rel="noreferrer">
                  {task.mr.url}
                </a>
              )}
            </div>
          </div>
        )}

        {task.links.length > 0 && (
          <div className="tb-drawer-sec">
            <div className="tb-drawer-sec-head">{t("linksLabel")}</div>
            <div className="tb-link-list">
              {task.links.map((lk, idx) => (
                <a key={idx} className="tb-link-item" href={lk.url} target="_blank" rel="noreferrer">
                  <span className="tb-pill">{lk.key ?? lk.kind}</span>
                  <span className="truncate">{lk.title ?? lk.url}</span>
                </a>
              ))}
            </div>
          </div>
        )}

        {task.codexSessions.length > 0 && (
          <div className="tb-drawer-sec">
            <div className="tb-drawer-sec-head">{t("sessionsLabel")}</div>
            <div className="tb-chip-grid">
              {task.codexSessions.map((s) => (
                <code key={s} className="tb-code">
                  {s}
                </code>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

/* ---------- Project 详情页：行内添加上下文表单 ---------- */

export function AddContextForm({
  project,
  store,
  onClose,
  t,
}: {
  project: ProjectItem;
  store: BoardStore;
  onClose: () => void;
  t: TFunc;
}) {
  const [kind, setKind] = useState<"note" | "link" | "repo">("note");
  const [target, setTarget] = useState("");
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [purpose, setPurpose] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [checkCmd, setCheckCmd] = useState("");

  const save = async () => {
    if (kind === "repo") {
      if (!repoPath.trim() && !title.trim()) return;
      const nextRepos: ProjectRepoItem[] = [
        ...project.repos,
        {
          name: title.trim() || repoPath.trim().split(/[/\\]/).pop() || "repo",
          path: repoPath.trim() || undefined,
          check_cmd: checkCmd.trim() || undefined,
        },
      ];
      await store.updateProject(project.path, { repos: nextRepos });
    } else if (kind === "note") {
      const clean = target.trim();
      if (!clean) return;
      const formatted = clean.startsWith("[[") ? clean : `[[${clean}]]`;
      const nextCtx: ProjectContextItem[] = [
        ...project.contexts,
        { kind: "note", target: formatted, purpose: purpose.trim() || undefined },
      ];
      await store.updateProject(project.path, { contexts: nextCtx });
    } else {
      if (!url.trim()) return;
      const nextCtx: ProjectContextItem[] = [
        ...project.contexts,
        {
          kind: "link",
          title: title.trim() || url.trim(),
          url: url.trim(),
          purpose: purpose.trim() || undefined,
        },
      ];
      await store.updateProject(project.path, { contexts: nextCtx });
    }
    onClose();
  };

  return (
    <div className="tb-ctx-form">
      <div className="tb-kind-tabs">
        <button type="button" className={`tb-kind-tab ${kind === "note" ? "on" : ""}`} onClick={() => setKind("note")}>
          {t("contextKindNote")}
        </button>
        <button type="button" className={`tb-kind-tab ${kind === "repo" ? "on" : ""}`} onClick={() => setKind("repo")}>
          {t("contextKindRepo")}
        </button>
        <button type="button" className={`tb-kind-tab ${kind === "link" ? "on" : ""}`} onClick={() => setKind("link")}>
          {t("contextKindLink")}
        </button>
      </div>

      {kind === "note" && (
        <div className="tb-ctx-form-fields">
          <input
            className="tb-input"
            placeholder={t("contextTargetPh")}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
          <input
            className="tb-input"
            placeholder={t("contextPurposePh")}
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </div>
      )}

      {kind === "repo" && (
        <div className="tb-ctx-form-fields">
          <input
            className="tb-input"
            placeholder={t("contextTitlePh")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <input
            className="tb-input"
            placeholder={t("contextRepoPathPh")}
            value={repoPath}
            onChange={(e) => setRepoPath(e.target.value)}
          />
          <input
            className="tb-input"
            placeholder={t("contextCheckCmdPh")}
            value={checkCmd}
            onChange={(e) => setCheckCmd(e.target.value)}
          />
        </div>
      )}

      {kind === "link" && (
        <div className="tb-ctx-form-fields">
          <input
            className="tb-input"
            placeholder={t("contextTitlePh")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <input
            className="tb-input"
            placeholder={t("contextUrlPh")}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <input
            className="tb-input"
            placeholder={t("contextPurposePh")}
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </div>
      )}

      <div className="tb-modal-actions">
        <button type="button" className="tb-btn-subtle tb-btn-xs" onClick={onClose}>
          {t("btnCancel")}
        </button>
        <button type="button" className="tb-btn-brand tb-btn-xs" onClick={() => void save()}>
          {t("btnSave")}
        </button>
      </div>
    </div>
  );
}

/** 需求与项目状态下拉（使用 LinearSelect，零原生 select） */
export function StatusSelect({
  status,
  options,
  onChange,
}: {
  status: ProjectItem["status"];
  options: readonly { id: ProjectItem["status"]; label: string }[];
  onChange: (next: ProjectItem["status"]) => void;
}) {
  const opts: SelectOption<ProjectItem["status"]>[] = options.map((o) => ({
    value: o.id,
    label: o.label,
    icon: <EntityStatusIcon status={o.id} size={13} />,
  }));
  return <LinearSelect value={status} options={opts} onChange={onChange} variant="pill" align="right" />;
}
