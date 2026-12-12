// 可见性推导：笔记属性里的 hidden 决定它在应用的导航界面（文件树 / [[ 候选）里出不出现。
// 这是投影不是事实——事实是磁盘上的 frontmatter；后端读文件头把结果标到树节点上，这里只做过滤。
import type { TreeNode } from "../backend/types";

export function isHiddenNode(n: TreeNode): boolean {
  return n.kind === "note" && n.meta?.hidden === true;
}

/**
 * 文件树里显示的部分：去掉隐藏笔记；原本有内容、去掉隐藏项后变空的文件夹也不显示
 * （由笔记推导，不另存状态）。本来就空的文件夹照常显示。
 */
export function visibleTree(nodes: readonly TreeNode[]): TreeNode[] {
  const out: TreeNode[] = [];
  for (const n of nodes) {
    if (isHiddenNode(n)) continue;
    if (n.kind === "folder") {
      const children = n.children ?? [];
      if (children.length === 0) {
        out.push(n);
        continue;
      }
      const visible = visibleTree(children);
      if (visible.length > 0) out.push({ ...n, children: visible });
    } else {
      out.push(n);
    }
  }
  return out;
}
