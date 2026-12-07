// 领域容器的 React 绑定（原 domain/provider.tsx，随组合根一起搬到内核）。
// 组件通过 useDomain() 取服务；名录变化通过 useSyncExternalStore 订阅。
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { Domain } from "./composition";
import { currentDomain } from "./current-domain";

const Ctx = createContext<Domain>(null!);

export function DomainProvider({ domain, children }: { domain: Domain; children: ReactNode }) {
  return <Ctx.Provider value={domain}>{children}</Ctx.Provider>;
}

/** context 缺失时回退到当前容器单例（见 current-domain.ts） */
export function useDomain(): Domain {
  return useContext(Ctx) ?? currentDomain();
}

/** 订阅名录版本（名录任何变化触发重渲染） */
export function useDirectoryVersion(): number {
  const { directory } = useDomain();
  return useSyncExternalStore(directory.subscribe, directory.getVersion, directory.getVersion);
}

/** 订阅工作台版本（分栏布局任何变化触发重渲染） */
export function useWorkspaceVersion(): number {
  const { workspace } = useDomain();
  return useSyncExternalStore(workspace.subscribe, workspace.getVersion, workspace.getVersion);
}

/** 订阅 Home 大纲版本（内容任何变化触发重渲染：搜索分区/嵌入卡片跟随） */
export function useOutlineVersion(): number {
  const { outline } = useDomain();
  return useSyncExternalStore(outline.subscribe, outline.getVersion, outline.getVersion);
}
