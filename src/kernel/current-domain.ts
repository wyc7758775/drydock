// 当前领域容器单例：tiptap 节点视图渲染在独立 React root 里，拿不到主树 context，
// useDomain 在 context 缺失时回退到它（领域容器本就是"当前仓库唯一实例"）。
import type { Domain } from "./composition";

let singleton: Domain | null = null;

/** createDomain 每建一份新容器就登记一次（切换仓库 = 换成新的那份） */
export function setCurrentDomain(domain: Domain): void {
  singleton = domain;
}

export function currentDomain(): Domain {
  return singleton!;
}
