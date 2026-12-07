// 打开笔记的统一入口：界面（App 的 openNote）与插件（ctx.workspace.openTab）共用同一份规则，
// 免得"Home 全局唯一"这类约束出现两种写法。
import { HOME_PATH } from "../outline/store";
import type { OpenOptions } from "./api";
import type { Workspace } from "../domain/workspace";

export function openInWorkspace(ws: Workspace, path: string, opts?: OpenOptions): void {
  // Home 是固定入口且全局唯一：已开则激活所在栏（不再开第二个）
  if (path === HOME_PATH) {
    for (const pane of ws.paneList) {
      const hit = pane.tabs.find((tb) => tb.path === HOME_PATH);
      if (hit) {
        ws.activateTab(pane.id, hit.id);
        return;
      }
    }
  }
  ws.open(path, opts?.newPane ? "newPane" : opts?.newTab ? "newTab" : "replace");
}
