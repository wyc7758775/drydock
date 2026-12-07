// 通用注册表：内核"入口注册表 > 硬编码 if"（D5）的最小实现。
// 只做三件事：登记（返回释放函数）、按登记顺序列出、版本号驱动 React 重渲染。
// 条目 id 由桥接层带上插件前缀（<插件 id>:<入口 id>），所以跨插件不会撞键。

export class Registry<T extends { id: string }> {
  private items: T[] = [];
  private version = 0;
  private listeners = new Set<() => void>();

  /**
   * 登记一项，返回释放函数（幂等，按身份释放：只移除这一项本身）。
   * 同 id 再次登记时后来者顶替先来者（同一插件重新激活的场景）；
   * 被顶替的那项手里的释放函数此后是空操作——不会反过来把顶替者摘掉。
   */
  add(item: T): () => void {
    const i = this.items.findIndex((it) => it.id === item.id);
    if (i >= 0) this.items.splice(i, 1);
    this.items.push(item);
    this.bump();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.remove(item);
    };
  }

  /** 按 id 或按条目本身移除；返回是否真的移除了 */
  remove(target: string | T): boolean {
    const i = this.items.findIndex((it) => it === target || it.id === target);
    if (i < 0) return false;
    this.items.splice(i, 1);
    this.bump();
    return true;
  }

  get(id: string): T | undefined {
    return this.items.find((it) => it.id === id);
  }

  /** 按登记顺序 */
  all(): readonly T[] {
    return this.items;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;

  private bump() {
    this.version++;
    this.listeners.forEach((fn) => fn());
  }
}
