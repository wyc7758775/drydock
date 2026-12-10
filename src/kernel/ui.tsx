// 宿主渲染插件入口时用的两样东西：崩溃隔离（单插件 throw 不拖垮宿主）与图标尺寸对齐。
// 这里的 React 只用于"把插件给的组件安全地画出来"，不含任何业务。
import { Component, isValidElement, useSyncExternalStore, type ErrorInfo, type ReactNode } from "react";

interface BoundaryProps {
  /** 插件组件抛错时画什么；不传则什么都不画 */
  fallback?: ReactNode;
  children: ReactNode;
}

/** 元素的稳定身份：组件函数本身（父组件重渲染会生成新元素对象，但 type 不变） */
const identityOf = (node: ReactNode): unknown =>
  isValidElement(node) ? node.type : node;

export class PluginBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("[kernel] 插件界面出错", error, info.componentStack);
  }

  componentDidUpdate(prev: BoundaryProps) {
    // 崩溃态保持到插件组件换人为止（停用后重新激活会生成新的组件函数）。
    // 不能直接比较 children：父组件每次重渲染都是新元素，那样任何重渲染都会清掉崩溃态，
    // 一渲染就抛错的视图会跟着宿主的每次重渲染反复崩。
    if (this.state.failed && identityOf(prev.children) !== identityOf(this.props.children)) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}

/** 订阅注册表版本：登记 / 释放时重渲染 */
export function useRegistryVersion(registry: {
  subscribe: (fn: () => void) => () => void;
  getVersion: () => number;
}): void {
  useSyncExternalStore(registry.subscribe, registry.getVersion, registry.getVersion);
}

/** 插件给的文案函数可能抛错：抛了就当空串，不让一个插件弄坏宿主界面 */
export function safeText(fn: () => string, fallback = ""): string {
  try {
    const s = fn();
    return typeof s === "string" ? s : fallback;
  } catch {
    return fallback;
  }
}

// 写死三个字面量而不是拼字符串：主题门禁（check-theme）按文本核对 var() 引用
const ICON_SIZE_VAR = {
  sm: "var(--icon-size-sm)",
  md: "var(--icon-size-md)",
  lg: "var(--icon-size-lg)",
} as const;

/** 插件给的图标节点按内核图标尺寸对齐（--icon-size-*），和内置图标并排时不忽大忽小 */
export function PluginIcon({
  children,
  size = "md",
  className = "",
}: {
  children: ReactNode;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  return (
    <span
      className={className ? `app-icon ${className}` : "app-icon"}
      style={{
        width: ICON_SIZE_VAR[size],
        height: ICON_SIZE_VAR[size],
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
      }}
      aria-hidden
    >
      {children}
    </span>
  );
}
