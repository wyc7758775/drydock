// 宿主界面能力：界面层启动时把实现登记进来，内核经 ctx 转给插件。
// 内核不 import 界面（D3），所以凡是"由界面画、给插件用"的东西都走这里登记，不直接引用。
export class HostUi {
  private openProperties: ((path: string) => void) | null = null;

  /** 界面层登记「打开属性面板」；返回取消登记函数 */
  registerOpenProperties(fn: (path: string) => void): () => void {
    this.openProperties = fn;
    return () => {
      if (this.openProperties === fn) this.openProperties = null;
    };
  }

  /** 打开属性面板；界面还没登记时返回 false，调用方据此给提示 */
  showProperties(path: string): boolean {
    const fn = this.openProperties;
    if (!fn) return false;
    fn(path);
    return true;
  }
}
