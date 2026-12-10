// 任务拖拽引擎 + FLIP 位移动画（纯指针事件，零依赖）。
// 不用原生 HTML5 拖拽的原因：它在内嵌 WebView 里起拖即被中止（实测 dragstart 后没有 drop 就 dragend），
// 而且浏览器拖影不可控、没有过程动效。这里的流程：
//   pointerdown → 位移超过阈值才起拖（不影响点击）→ 浮层跟手（rAF 插值 + 速度倾斜）
//   → elementFromPoint 命中可落分组 → 分组内按排序规则预占一个落点 → 松手写回
// FLIP：条目换位时先量旧位置、提交后再量新位置，差值做补间，看起来是从原位平滑滑过去。
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

export type DragKind = "row" | "card";

/** 落点占位：groupKey 分组里第 index 个位置 */
export interface DragSlot {
  key: string;
  index: number;
}

export interface DragViewState {
  taskPath: string;
  /** 浮层挂载点（.tb-root）：起拖时记下，渲染期间不必读 ref */
  host: HTMLElement | null;
  w: number;
  h: number;
  ghost: ReactNode;
  /** 松手后：浮层正在归位 / 淡出 */
  returning: boolean;
}

interface Session {
  path: string;
  el: HTMLElement;
  pointerId: number;
  /** 抓取点相对浮层左上角的偏移 */
  dx: number;
  dy: number;
  /** 指针目标位置 (tx, ty) 与浮层当前位置 (px, py) */
  tx: number;
  ty: number;
  px: number;
  py: number;
  tilt: number;
  loop: FrameLoop | null;
  last: number;
  reduced: boolean;
  ghost: HTMLDivElement | null;
  overKey: string | null;
  ending: boolean;
}

interface Pending {
  path: string;
  kind: DragKind;
  x: number;
  y: number;
  el: HTMLElement;
  pointerId: number;
}

/** 起拖阈值（px）：小于它一律当点击 */
const THRESHOLD = 5;
/** 距滚动容器边缘多近开始自动滚动（px） */
const EDGE = 56;

interface FrameLoop {
  raf: number;
}

/** 启动逐帧循环：step 返回 false 即停。自递归放在组件外，回调里就不必引用自身 */
function startFrames(step: (now: number) => boolean): FrameLoop {
  const loop: FrameLoop = { raf: 0 };
  const tick = (now: number) => {
    if (step(now)) loop.raf = requestAnimationFrame(tick);
  };
  loop.raf = requestAnimationFrame(tick);
  return loop;
}

const reducedMotion = () =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 指针下方最近的滚动容器（列表是画布本身，看板是横向滚动的列容器） */
function scrollableUnder(x: number, y: number, root: HTMLElement): HTMLElement | null {
  let node = (document.elementFromPoint(x, y) as HTMLElement | null)?.parentElement ?? null;
  while (node && node !== root) {
    if (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1) return node;
    node = node.parentElement;
  }
  return null;
}

export function useTaskDrag({
  rootRef,
  renderGhost,
  isTarget,
  predictIndex,
  onDrop,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  /** 浮层内容：列表行给紧凑胶囊，看板卡片给卡片本体 */
  renderGhost: (taskPath: string, kind: DragKind) => ReactNode;
  /** 分组键能否作为落点 */
  isTarget: (groupKey: string) => boolean;
  /** 落进该分组后会排在第几位 */
  predictIndex: (groupKey: string, taskPath: string) => number;
  /** 松手写回；返回 false 表示等价于原地不动（按取消处理） */
  onDrop: (taskPath: string, groupKey: string) => boolean;
}) {
  // 回调经 ref 取最新一份：事件里读到的永远是本次渲染的闭包，又不在渲染期间读写 ref
  const latest = useRef({ renderGhost, isTarget, predictIndex, onDrop });
  useLayoutEffect(() => {
    latest.current = { renderGhost, isTarget, predictIndex, onDrop };
  });

  const [drag, setDrag] = useState<DragViewState | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [slot, setSlot] = useState<DragSlot | null>(null);
  const [closing, setClosing] = useState<DragSlot | null>(null);

  const pending = useRef<Pending | null>(null);
  const session = useRef<Session | null>(null);
  const slotRef = useRef<DragSlot | null>(null);
  const endedAt = useRef(0);
  const cleanupTimer = useRef(0);
  const detachRef = useRef<(() => void) | null>(null);

  /** 换目标分组：旧落点收起（走收起动画），新落点展开 */
  const setTarget = useCallback((key: string | null, path: string) => {
    const prev = slotRef.current;
    if (prev && prev.key === key) return;
    if (prev) setClosing(prev);
    const next = key ? { key, index: latest.current.predictIndex(key, path) } : null;
    slotRef.current = next;
    setSlot(next);
  }, []);

  const autoScroll = useCallback(
    (s: Session, dt: number) => {
      const sc = scrollableUnder(s.tx, s.ty, rootRef.current!);
      if (!sc) return;
      const r = sc.getBoundingClientRect();
      const speed = (d: number) => (d < EDGE ? ((EDGE - Math.max(0, d)) / EDGE) ** 2 * 16 : 0);
      const vy = s.ty - r.top < EDGE ? -speed(s.ty - r.top) : r.bottom - s.ty < EDGE ? speed(r.bottom - s.ty) : 0;
      const vx = s.tx - r.left < EDGE ? -speed(s.tx - r.left) : r.right - s.tx < EDGE ? speed(r.right - s.tx) : 0;
      if (vy) sc.scrollTop += vy * dt;
      if (vx) sc.scrollLeft += vx * dt;
    },
    [rootRef]
  );

  const hitTest = useCallback(
    (s: Session) => {
      const hit = (document.elementFromPoint(s.tx, s.ty) as HTMLElement | null)?.closest<HTMLElement>("[data-drop-key]");
      const key = hit?.dataset.dropKey;
      const next = key && latest.current.isTarget(key) ? key : null;
      if (next === s.overKey) return;
      s.overKey = next;
      setOverKey(next);
      setTarget(next, s.path);
    },
    [setTarget]
  );

  // 逐帧推进：返回 false 即停。依赖的 autoScroll / hitTest 身份稳定，所以本函数在一次拖拽期间不变
  const step = useCallback(
    (now: number): boolean => {
      const s = session.current;
      if (!s || s.ending) return false;
      const dt = Math.min(48, now - s.last) / 16.67; // 以 60fps 的一帧为 1
      s.last = now;
      if (s.reduced) {
        s.px = s.tx;
        s.py = s.ty;
      } else {
        // 帧率无关的指数趋近；横向滞后量顺带决定倾斜角，快甩时倾斜更明显
        const k = 1 - Math.pow(0.7, dt);
        const lag = s.tx - s.px;
        s.px += lag * k;
        s.py += (s.ty - s.py) * k;
        s.tilt += (Math.max(-4, Math.min(4, lag * 0.22)) - s.tilt) * k;
      }
      if (s.ghost) {
        s.ghost.style.transform = `translate3d(${(s.px - s.dx).toFixed(1)}px, ${(s.py - s.dy).toFixed(1)}px, 0) rotate(${s.tilt.toFixed(2)}deg)`;
      }
      autoScroll(s, dt);
      hitTest(s);
      return true;
    },
    [autoScroll, hitTest]
  );

  const start = useCallback(
    (p: Pending, e: PointerEvent) => {
      const root = rootRef.current;
      if (!root) return;
      const r = p.el.getBoundingClientRect();
      const compact = p.kind === "row";
      const w = compact ? Math.min(r.width, 340) : r.width;
      const h = compact ? 32 : r.height;
      session.current = {
        path: p.path,
        el: p.el,
        pointerId: p.pointerId,
        // 列表行整行拖太笨：浮层是紧凑胶囊，抓取点靠左并垂直居中
        dx: compact ? Math.min(Math.max(e.clientX - r.left, 12), w - 24) : e.clientX - r.left,
        dy: compact ? h / 2 : e.clientY - r.top,
        tx: e.clientX,
        ty: e.clientY,
        px: e.clientX,
        py: e.clientY,
        tilt: 0,
        loop: null,
        last: performance.now(),
        reduced: reducedMotion(),
        ghost: null,
        overKey: null,
        ending: false,
      };
      pending.current = null; // 会话接管后清掉按下记录，否则下一次按下会被当成"还没结束"
      try {
        p.el.setPointerCapture(p.pointerId);
      } catch {
        /* 宿主不支持指针捕获时退回 window 监听，不影响拖拽 */
      }
      window.getSelection()?.removeAllRanges();
      setDrag({ taskPath: p.path, host: root, w, h, ghost: latest.current.renderGhost(p.path, p.kind), returning: false });
      session.current.loop = startFrames(step);
    },
    [rootRef, step]
  );
  /** 收尾：解除捕获、清状态。由 end 在浮层退场动画结束后调用 */
  const settle = useCallback(() => {
    window.clearTimeout(cleanupTimer.current);
    const s = session.current;
    if (s) {
      try {
        s.el.releasePointerCapture(s.pointerId);
      } catch {
        /* 未捕获时忽略 */
      }
    }
    session.current = null;
    slotRef.current = null;
    endedAt.current = performance.now();
    setDrag(null);
    detachRef.current?.();
  }, []);

  const end = useCallback(
    (commit: boolean) => {
      const s = session.current;
      if (!s) {
        pending.current = null;
        detachRef.current?.();
        return;
      }
      if (s.ending) return;
      s.ending = true;
      if (s.loop) cancelAnimationFrame(s.loop.raf);
      // 浏览器在松手后立刻补发 click，而 settle 要等退场动画结束才跑：时间戳必须在这里打
      endedAt.current = performance.now();
      // 快速甩动时松手前可能一帧都没跑，按最终指针位置同步判定一次落点
      if (commit) hitTest(s);
      const applied = commit && !!s.overKey && latest.current.onDrop(s.path, s.overKey as string);
      slotRef.current = null;
      setSlot(null);
      setClosing(null);
      setOverKey(null);

      if (s.reduced || !s.ghost) {
        settle();
        return;
      }
      const g = s.ghost;
      setDrag((d) => (d ? { ...d, returning: true } : d));
      void g.offsetWidth; // 先让"升起"状态生效，再起退场过渡
      if (applied) {
        // 落位：浮层在落点缩回并淡出，真条目同时在落点入场
        g.style.transition = "transform .14s cubic-bezier(.2,.8,.2,1), opacity .12s ease";
        g.style.opacity = "0";
      } else {
        // 取消：飞回原位后淡出
        const r = s.el.getBoundingClientRect();
        g.style.transition = "transform .2s cubic-bezier(.2,.8,.2,1), opacity .1s ease .1s";
        g.style.transform = `translate3d(${r.left}px, ${r.top + (r.height - g.offsetHeight) / 2}px, 0)`;
        g.style.opacity = "0";
      }
      cleanupTimer.current = window.setTimeout(settle, 240);
    },
    [settle, hitTest]
  );

  const onPointerMove = useCallback(
    (e: PointerEvent) => {
      const p = pending.current;
      if (p && !session.current) {
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < THRESHOLD) return;
        start(p, e);
      }
      const s = session.current;
      if (!s || s.ending) return;
      // 鼠标在窗口外松开时收不到 pointerup：按键状态已空就按取消收尾，不让拖拽卡住
      if (e.buttons === 0) {
        end(false);
        return;
      }
      s.tx = e.clientX;
      s.ty = e.clientY;
    },
    [start, end]
  );
  const onPointerUp = useCallback(() => end(true), [end]);
  const onPointerCancel = useCallback(() => end(false), [end]);
  const onKey = useCallback((e: KeyboardEvent) => e.key === "Escape" && end(false), [end]);

  const detach = useCallback(() => {
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("keydown", onKey, true);
  }, [onPointerMove, onPointerUp, onPointerCancel, onKey]);
  useLayoutEffect(() => {
    detachRef.current = detach;
  }, [detach]);

  useEffect(
    () => () => {
      const loop = session.current?.loop;
      if (loop) cancelAnimationFrame(loop.raf);
      window.clearTimeout(cleanupTimer.current);
      detach();
    },
    [detach]
  );

  /** 绑在任务行 / 卡片上。按钮、链接上按下不起拖，交给它们自己的点击 */
  const onItemPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>, taskPath: string, kind: DragKind) => {
      if (e.button !== 0 || !e.isPrimary || session.current || pending.current) return;
      if ((e.target as HTMLElement).closest("button, a, input, textarea, select, [data-no-drag]")) return;
      pending.current = { path: taskPath, kind, x: e.clientX, y: e.clientY, el: e.currentTarget, pointerId: e.pointerId };
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
      window.addEventListener("keydown", onKey, true);
    },
    [onPointerMove, onPointerUp, onPointerCancel, onKey]
  );

  /** 浮层节点挂上时立刻摆到指针处，避免闪到左上角 */
  const setGhostRef = useCallback((el: HTMLDivElement | null) => {
    const s = session.current;
    if (!s) return;
    s.ghost = el;
    if (el) el.style.transform = `translate3d(${s.px - s.dx}px, ${s.py - s.dy}px, 0)`;
  }, []);

  /** 拖拽刚结束时浏览器还会补发一次 click，行上的点击 / 双击要据此忽略 */
  const wasDragging = useCallback(() => performance.now() - endedAt.current < 280, []);

  /** 由视图渲染到 .tb-root 里（ fixed 定位，不受列 / 分组的 overflow 裁剪） */
  const ghostNode = drag?.host
    ? createPortal(
        <div ref={setGhostRef} className="tb-ghost-wrap" style={{ width: drag.w, height: drag.h }}>
          <div className={`tb-ghost-inner ${drag.returning ? "is-returning" : ""}`}>{drag.ghost}</div>
        </div>,
        drag.host
      )
    : null;

  return {
    drag,
    overKey,
    slot,
    closing,
    ghostNode,
    onItemPointerDown,
    wasDragging,
    onSlotClosed: useCallback(() => setClosing(null), []),
  };
}

/**
 * FLIP：capture() 在状态提交"之前"量一遍所有 [data-flip-id] / [data-flip-col] 的位置，
 * 紧随其后的提交里同组条目从旧位置补间到新位置；换了组的条目做入场（淡入 + 轻微放大）。
 * 看板的列本身也参与：邻居列增减时平移，空列收成窄列 / 窄列恢复整列时补间宽窄。
 * suppressFor() 给全量重扫 / 切回视图这类"整表都变"的场合关掉动画。
 */
const FLIP_MS = 240;
const FLIP_EASE = "cubic-bezier(.2,.8,.2,1)";

/**
 * 在"在途动画都已到终态"的布局下测量，量完把动画拨回原处继续播。
 * 带着半截位移的坐标不可加：一次落子可能通知两轮（乐观更新 + 外部重读），第二轮恰好落在
 * 第一轮动画中途，直接量会让卡片得到一个与所在列相反的位移，看着像原地不动。
 * keep 里的动画除外——它们需要停在起始帧上参与测量。
 */
function settledMeasure<T>(root: HTMLElement, keep: Set<Animation> | undefined, measure: () => T): T {
  const held: { a: Animation; t: CSSNumberish | null }[] = [];
  for (const a of root.getAnimations({ subtree: true })) {
    if (keep?.has(a) || a.playState !== "running") continue;
    const end = a.effect?.getComputedTiming().endTime;
    if (typeof end !== "number" || !Number.isFinite(end)) continue;
    held.push({ a, t: a.currentTime });
    a.pause();
    a.currentTime = end;
  }
  try {
    return measure();
  } finally {
    for (const h of held) {
      h.a.currentTime = h.t;
      h.a.play();
    }
  }
}

export function useFlip(rootRef: RefObject<HTMLDivElement | null>) {
  const before = useRef(new Map<string, { left: number; top: number; group: string }>());
  const colsBefore = useRef(new Map<string, { left: number; width: number }>());
  const pending = useRef(false);
  const suppressUntil = useRef(0);

  const capture = useCallback(() => {
    const root = rootRef.current;
    if (!root || reducedMotion()) return;
    const map = new Map<string, { left: number; top: number; group: string }>();
    const cols = new Map<string, { left: number; width: number }>();
    settledMeasure(root, undefined, () => {
      root.querySelectorAll<HTMLElement>("[data-flip-id]").forEach((el) => {
        const r = el.getBoundingClientRect();
        map.set(el.dataset.flipId as string, {
          left: r.left,
          top: r.top,
          group: el.closest<HTMLElement>("[data-drop-key]")?.dataset.dropKey ?? "",
        });
      });
      root.querySelectorAll<HTMLElement>("[data-flip-col]").forEach((el) => {
        const r = el.getBoundingClientRect();
        cols.set(el.dataset.flipCol as string, { left: r.left, width: r.width });
      });
    });
    before.current = map;
    colsBefore.current = cols;
    pending.current = true;
  }, [rootRef]);

  const suppressFor = useCallback((ms: number) => {
    suppressUntil.current = performance.now() + ms;
  }, []);

  // 无依赖数组：每次提交后都比对一遍（capture 没被调用时直接返回）
  useLayoutEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    const root = rootRef.current;
    if (!root || performance.now() < suppressUntil.current) return;
    const prev = before.current;
    const prevCols = colsBefore.current;
    if (prev.size === 0) return;

    // ① 终点：所有动画拨到终态后量，得到"这一轮结束时的布局"，并找出宽窄要变的列
    const grow: { el: HTMLElement; key: string; from: number; to: number; dx: number }[] = [];
    const entries: HTMLElement[] = [];
    settledMeasure(root, undefined, () => {
      root.querySelectorAll<HTMLElement>("[data-flip-col]").forEach((el) => {
        const key = el.dataset.flipCol as string;
        const old = prevCols.get(key);
        if (!old) {
          entries.push(el);
          return;
        }
        const r = el.getBoundingClientRect();
        if (Math.abs(old.width - r.width) < 1) return;
        grow.push({ el, key, from: old.width, to: r.width, dx: old.left - r.left });
      });
    });

    // ② 宽窄变化的列先按起始宽度钉住（fill 让它立刻生效），邻居量到的才是它们让位之前的布局
    const pinned = new Set<Animation>();
    for (const g of grow) {
      const a = g.el.animate(
        [
          { width: `${g.from}px`, flexBasis: `${g.from}px` },
          { width: `${g.to}px`, flexBasis: `${g.to}px` },
        ],
        { duration: FLIP_MS, easing: FLIP_EASE, fill: "both" }
      );
      a.onfinish = () => a.cancel(); // 终值与样式表一致，撤掉填充，免得盖住之后的折叠过渡
      pinned.add(a);
    }

    // ③ 起点：此刻的布局。条目只补间相对所在列的差值，免得跟着列动一遍、自己再动一遍
    const colShift = new Map<string, number>();
    const slides: { el: HTMLElement; keyframes: Keyframe[] }[] = [];
    const growKeys = new Set(grow.map((g) => g.key));
    settledMeasure(root, pinned, () => {
      root.querySelectorAll<HTMLElement>("[data-flip-col]").forEach((el) => {
        const key = el.dataset.flipCol as string;
        const old = prevCols.get(key);
        if (!old) return;
        const dx = old.left - el.getBoundingClientRect().left;
        colShift.set(key, dx);
        if (!growKeys.has(key) && Math.abs(dx) >= 1) {
          slides.push({ el, keyframes: [{ transform: `translateX(${dx}px)` }, { transform: "none" }] });
        }
      });
      root.querySelectorAll<HTMLElement>("[data-flip-id]").forEach((el) => {
        const old = prev.get(el.dataset.flipId as string);
        const r = el.getBoundingClientRect();
        const group = el.closest<HTMLElement>("[data-drop-key]")?.dataset.dropKey ?? "";
        if (!old || old.group !== group) {
          entries.push(el);
          return;
        }
        const colKey = el.closest<HTMLElement>("[data-flip-col]")?.dataset.flipCol;
        const dx = old.left - r.left - (colKey ? (colShift.get(colKey) ?? 0) : 0);
        const dy = old.top - r.top;
        if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
          slides.push({ el, keyframes: [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }] });
        }
      });
    });

    // ④ 启动位移。到这里还没渲染过帧，所以不会先闪一下终点布局
    for (const g of grow) {
      if (Math.abs(g.dx) >= 1) {
        slides.unshift({ el: g.el, keyframes: [{ transform: `translateX(${g.dx}px)` }, { transform: "none" }] });
      }
    }
    for (const s of slides) s.el.animate(s.keyframes, { duration: FLIP_MS, easing: FLIP_EASE });
    for (const el of entries) {
      el.animate(
        [
          { opacity: 0, transform: "scale(.96)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 180, easing: "ease-out" }
      );
    }
  });

  return { capture, suppressFor };
}
