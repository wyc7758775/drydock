// Linear 风格语义微图标。遵循 docs/icon-theme.md：16×16 网格、线条图标、只用 currentColor、只有小圆点可以填充。
// 语义色不写死在图标里：由样式类（.tb-st-* / .tb-prio-*）经主题 token 给出，自定义主题对看板图标同样生效。
import type { ReactNode } from "react";
import { projectDotColor, type EntityStatus, type Priority } from "./model";

/** 外环：半径 5.6、描边 1.4 */
function Ring({ dash }: { dash?: string }) {
  return <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeWidth="1.4" strokeDasharray={dash} />;
}

/** 内圈进度弧：粗描边圆弧（规范不允许实心块），从 12 点方向顺时针扫 sweep 圈（0.5 / 0.66 / 0.75） */
function arcPath(sweep: number): string {
  const R = 3;
  const rad = sweep * Math.PI * 2;
  const x = +(8 + R * Math.sin(rad)).toFixed(2);
  const y = +(8 - R * Math.cos(rad)).toFixed(2);
  return `M8 5A${R} ${R} 0 ${sweep > 0.5 ? 1 : 0} 1 ${x} ${y}`;
}

function ProgressArc({ sweep }: { sweep: number }) {
  return <path d={arcPath(sweep)} stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />;
}

/** 侧栏顶部入口与标签图标：几何三列看板 */
export function BoardLogoIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden>
      <rect x="2" y="2.5" width="3.2" height="11" rx="1" stroke="currentColor" strokeWidth="1.4" />
      <rect x="6.4" y="2.5" width="3.2" height="7.5" rx="1" stroke="currentColor" strokeWidth="1.4" />
      <rect x="10.8" y="2.5" width="3.2" height="9.5" rx="1" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

/**
 * 任务阶段图标（Linear 状态图形语言）：
 * 讨论中 = 虚线圆；待开始 = 空心圆；执行中 / 待部署 / 待测试 = ½、⅔、¾ 进度弧；测试中 = 圆 + 圆点；
 * 完成 = 圆 + 对勾；已取消 = 圆 + 叉；未归类 = 圆 + 圆点。
 */
export function PhaseIcon({ phase, size = 14 }: { phase: string; size?: number }) {
  switch (phase) {
    case "discussing":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-st-backlog">
          <Ring dash="1.6 2.2" />
        </svg>
      );
    case "todo":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-st-todo">
          <Ring />
        </svg>
      );
    case "in_progress":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-st-progress">
          <Ring />
          <ProgressArc sweep={0.5} />
        </svg>
      );
    case "to_deploy":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-st-deploy">
          <Ring />
          <ProgressArc sweep={0.66} />
        </svg>
      );
    case "to_test":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-st-test">
          <Ring />
          <ProgressArc sweep={0.75} />
        </svg>
      );
    case "testing":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-st-testing">
          <Ring />
          <circle cx="8" cy="8" r="1.9" fill="currentColor" />
        </svg>
      );
    case "done":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-st-done">
          <Ring />
          <path
            d="M5.3 8.2 7.1 10l3.6-3.9"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "canceled":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-st-canceled">
          <Ring />
          <path d="M6.2 6.2l3.6 3.6M9.8 6.2l-3.6 3.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-st-backlog">
          <Ring />
          <circle cx="8" cy="8" r="1.3" fill="currentColor" />
        </svg>
      );
  }
}

/** 需求 / 项目状态图标：复用阶段图形语言，已暂停 = 圆 + 双竖线 */
export function EntityStatusIcon({ status, size = 14 }: { status: EntityStatus; size?: number }) {
  if (status === "planned") return <PhaseIcon phase="todo" size={size} />;
  if (status === "in_progress") return <PhaseIcon phase="in_progress" size={size} />;
  if (status === "completed") return <PhaseIcon phase="done" size={size} />;
  if (status === "canceled") return <PhaseIcon phase="canceled" size={size} />;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-st-backlog">
      <Ring />
      <path d="M6.7 6.2v3.6M9.3 6.2v3.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/**
 * 优先级图标（Linear 语义）：紧急 = 圆角方框 + 叹号；高 / 中 / 低 = 三根信号条点亮 3 / 2 / 1 根；无 = 三短横。
 */
export function PriorityIcon({ priority, size = 14 }: { priority: Priority; size?: number }) {
  if (priority === "urgent") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-prio-urgent">
        <rect x="2.6" y="2.6" width="10.8" height="10.8" rx="2.8" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 5.2v3.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="8" cy="11" r="0.9" fill="currentColor" />
      </svg>
    );
  }
  if (priority === "none") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-prio-none">
        <path d="M2.4 8h2.2M6.9 8h2.2M11.4 8h2.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  const lit = priority === "high" ? 3 : priority === "medium" ? 2 : 1;
  const bar = (d: string, on: boolean) => (
    <path d={d} stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeOpacity={on ? 1 : 0.24} />
  );
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-prio-bar">
      {bar("M3.4 13V9.8", lit >= 1)}
      {bar("M8 13V6.6", lit >= 2)}
      {bar("M12.6 13V3", lit >= 3)}
    </svg>
  );
}

/** 环形进度（需求 / 项目行）：颜色由父级 .tb-prog-ring 给出 */
export function ProgressRing({ pct, size = 14 }: { pct: number; size?: number }) {
  const clamped = Math.max(0, Math.min(100, pct));
  const r = 5.2;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden className="tb-ico tb-prog-ring">
      <circle cx="8" cy="8" r={r} stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.6" />
      {clamped > 0 && (
        <circle
          cx="8"
          cy="8"
          r={r}
          stroke="currentColor"
          strokeWidth="1.7"
          strokeDasharray={`${(clamped / 100) * c} ${c}`}
          strokeLinecap="round"
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
}

/** 项目图形：颜色由这一层的行内 color 给出（按项目 id 取稳定的标签色） */
export function ProjectGlyph({ id, children }: { id: string; children?: ReactNode }) {
  return (
    <span className="tb-glyph" style={{ color: projectDotColor(id) }}>
      {children ?? <CubeIcon />}
    </span>
  );
}

export function CubeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 2.2 13.2 5.1v5.8L8 13.8 2.8 10.9V5.1L8 2.2Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      <path d="M2.8 5.1 8 8l5.2-2.9M8 8v5.8" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

export function InboxActiveIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M2.6 9.2 4 3.8A1.2 1.2 0 0 1 5.16 3h5.68A1.2 1.2 0 0 1 12 3.8l1.4 5.4v3a1.2 1.2 0 0 1-1.2 1.2H3.8a1.2 1.2 0 0 1-1.2-1.2v-3Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      <path d="M2.8 9.2h2.7l1 1.6h3l1-1.6h2.7" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
    </svg>
  );
}

export function IssuesIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 2.4 13.6 5.4 8 8.4 2.4 5.4 8 2.4Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      <path d="M2.4 8.2 8 11.2l5.6-3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.4 10.9 8 13.9l5.6-3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ReqIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="8" cy="8" r="2.6" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="8" r="0.9" fill="currentColor" />
    </svg>
  );
}

export function ComposeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M8.5 3H3.8A1.3 1.3 0 0 0 2.5 4.3v7.9a1.3 1.3 0 0 0 1.3 1.3h7.9a1.3 1.3 0 0 0 1.3-1.3V7.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
      <path
        d="M11.6 2.5a1.1 1.1 0 0 1 1.56 1.56L7.6 9.6 5.4 10.2l.6-2.2 5.6-5.5Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SearchIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="7.2" cy="7.2" r="4.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="m10.7 10.7 2.8 2.8" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

export function GitBranchIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="5" cy="3.8" r="1.6" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="11" cy="5.5" r="1.6" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="5" cy="12.2" r="1.6" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5 5.4v5.2M11 7.1c0 2-1.8 2.6-6 3.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function SidebarToggleIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.8" stroke="currentColor" strokeWidth="1.35" />
      <path d="M6.2 2.8v10.4" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

export function ContextPanelIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.8" stroke="currentColor" strokeWidth="1.35" />
      <path d="M9.8 2.8v10.4" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

export function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M3.5 8.3 6.5 11.3 12.6 4.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ChevronDownIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M4.5 6.2 8 9.8l3.5-3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden
      className="tb-chev"
      style={{ transform: open ? "rotate(90deg)" : "none" }}
    >
      <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ExternalIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M9.5 3H13v3.5M13 3 7.5 8.5" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M11.5 9.2v2.6a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 11.8V5.7a1.2 1.2 0 0 1 1.2-1.2h2.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

export function DocIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M4 2.5h5.2L12.5 5.8v7.7H4V2.5Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      <path d="M9 2.5v3.5h3.5M6 8.5h4M6 10.8h2.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

export function RepoIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="m5.5 5.2-2.7 2.8 2.7 2.8M10.5 5.2l2.7 2.8-2.7 2.8M8.8 3.6 7.2 12.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function LinkIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M6.6 9.4 9.4 6.6M5.2 7.2 3.8 8.6a2.3 2.3 0 1 0 3.2 3.2l1.4-1.4M10.8 8.8l1.4-1.4A2.3 2.3 0 1 0 9 4.2L7.6 5.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

export function ListIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M2.8 4.4h10.4M2.8 8h10.4M2.8 11.6h10.4" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

export function KanbanIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="2.2" y="2.8" width="3.1" height="10.4" rx="0.8" stroke="currentColor" strokeWidth="1.35" />
      <rect x="6.5" y="2.8" width="3.1" height="6.8" rx="0.8" stroke="currentColor" strokeWidth="1.35" />
      <rect x="10.8" y="2.8" width="3.1" height="8.8" rx="0.8" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

export function FilterIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M2.5 4h11M4.5 8h7M6.5 12h3" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

/** 显示选项：两条滑杆（滑块两侧留缺口，不需要底色遮挡） */
export function SlidersIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M2.6 4.6h1.6M7.6 4.6h5.8M2.6 11.4h5.8M11.6 11.4h1.8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <circle cx="5.9" cy="4.6" r="1.7" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="9.9" cy="11.4" r="1.7" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

export function PlusIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 3.2v9.6M3.2 8h9.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function CollapseIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden
      className="tb-chev"
      style={{ transform: collapsed ? "rotate(180deg)" : "none" }}
    >
      <path d="M10 4 6 8l4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function NavBackIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M9.8 3.6 5.4 8l4.4 4.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function NavForwardIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M6.2 3.6 10.6 8l-4.4 4.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function RefreshIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M13 8a5 5 0 1 1-1.4-3.5M13 3v2.5h-2.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
