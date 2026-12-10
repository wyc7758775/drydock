// 打开文件与主区视图的统一入口：界面（App / Sidebar）与插件（ctx.workspace）共用同一份规则。
// 内核不认识任何具体文件名或视图名——singleton（全局唯一）与 onReopen 全部由视图注册表声明。
import type { OpenOptions } from "./api";
import type { Workspace } from "../domain/workspace";
import type { Registry } from "./registry";
import type { ViewEntry } from "./registries";

export function openInWorkspace(ws: Workspace, path: string, opts?: OpenOptions): void {
  ws.open(path, opts?.newPane ? "newPane" : opts?.newTab ? "newTab" : "replace");
}

export function openViewInWorkspace(
  ws: Workspace,
  views: Registry<ViewEntry>,
  viewId: string,
  opts?: OpenOptions
): void {
  const entry = views.get(viewId);
  // singleton 默认 true：全局只开一个标签，已开则聚焦所在栏并通知 onReopen
  if (entry?.singleton !== false) {
    const hit = ws.findView(viewId);
    if (hit) {
      ws.activateTab(hit.paneId, hit.tabId);
      try {
        entry?.onReopen?.();
      } catch (e) {
        console.error(`[kernel] 视图 ${viewId} 的 onReopen 出错`, e);
      }
      return;
    }
  }
  ws.openView(viewId, opts?.newPane ? "newPane" : opts?.newTab ? "newTab" : "replace");
}
