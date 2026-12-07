// 插件宿主（K5）：注册 / 启用停用 / 激活时序 / 崩溃隔离 / 逆序释放。
// 宿主不认识任何具体插件（D3）：插件清单由应用入口经 createDomain({ plugins }) 传入。
// 生命周期跟着仓库会话走：打开仓库 → activateAll；切换或关闭仓库 → deactivateAll。
// 开关状态是应用级事实（跨仓库一致），落在偏好 plugins.<id>.enabled。
import {
  HOST_API,
  PLUGIN_ID_RE,
  type Disposable,
  type Plugin,
  type PluginContext,
  type PluginManifest,
} from "./api";
import type { UiRegistries } from "./registries";

export type PluginStatus = "active" | "inactive" | "disabled" | "error";

export interface PluginState {
  id: string;
  name: string;
  version: string;
  /** 用户开关 */
  enabled: boolean;
  status: PluginStatus;
  /** status === "error" 时的原因 */
  error?: string;
  /** 关不掉的内置插件 */
  core: boolean;
}

/** 一次激活里插件经 ctx 登记的全部资源；停用时逆序释放（后登记的先释放） */
export class ActivationScope {
  private disposables: Disposable[] = [];
  private disposed = false;

  track = (d: Disposable): Disposable => {
    // activate 是异步的：停用之后才回来的登记（ awaited 之后才 registerXxx）当场释放，
    // 否则它会挂在一个再也不会被释放的 scope 上，变成没人认领的入口
    if (this.disposed) {
      this.safeDispose(d);
      return d;
    }
    this.disposables.push(d);
    return d;
  };

  dispose(): void {
    this.disposed = true;
    for (let i = this.disposables.length - 1; i >= 0; i--) this.safeDispose(this.disposables[i]);
    this.disposables = [];
  }

  private safeDispose(d: Disposable) {
    try {
      d();
    } catch (e) {
      console.error("[kernel] 释放插件资源失败", e);
    }
  }
}

/** 宿主依赖的外部能力，由桥接层（bridge.ts）提供；宿主只管生命周期 */
export interface HostBackend {
  createContext(manifest: PluginManifest, scope: ActivationScope): PluginContext;
  isEnabled(id: string): boolean;
  setEnabled(id: string, enabled: boolean): void;
}

interface Entry {
  plugin: Plugin;
  status: PluginStatus;
  error?: string;
  /** 每次启停 +1。activate 是异步的，用它识别"激活途中被停用" */
  gen: number;
  cleanup: (() => void) | null;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class PluginHost {
  private entries = new Map<string, Entry>();
  private running = false;
  private version = 0;
  private listeners = new Set<() => void>();

  constructor(
    private backend: HostBackend,
    readonly ui: UiRegistries
  ) {}

  /** 登记一个插件。宿主已在运行时（仓库已打开）会立即激活它 */
  register(plugin: Plugin): void {
    const m = plugin?.manifest;
    if (!m || typeof m.id !== "string" || !PLUGIN_ID_RE.test(m.id)) {
      console.error("[kernel] 插件 manifest 不合法，已忽略", m);
      return;
    }
    if (m.hostApi !== HOST_API) {
      console.error(`[kernel] 插件 ${m.id} 要求 hostApi ${String(m.hostApi)}，宿主是 ${HOST_API}，已忽略`);
      return;
    }
    if (typeof plugin.activate !== "function") {
      console.error(`[kernel] 插件 ${m.id} 没有 activate，已忽略`);
      return;
    }
    if (this.entries.has(m.id)) {
      console.warn(`[kernel] 插件 ${m.id} 已注册，后到的被忽略`);
      return;
    }
    const entry: Entry = {
      plugin,
      status: this.backend.isEnabled(m.id) ? "inactive" : "disabled",
      gen: 0,
      cleanup: null,
    };
    this.entries.set(m.id, entry);
    if (this.running && entry.status !== "disabled") void this.start(entry);
    this.notify();
  }

  /** 用户开关：停用立即生效（入口从界面消失）；启用时若仓库已打开则马上激活 */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`[kernel] 未注册的插件：${id}`);
    if (entry.plugin.manifest.core) throw new Error(`[kernel] 内核插件不能停用：${id}`);
    this.backend.setEnabled(id, enabled);
    if (enabled) {
      if (this.running) await this.start(entry);
      else {
        entry.status = "inactive";
        entry.error = undefined;
      }
    } else {
      this.stop(entry);
      entry.status = "disabled";
      entry.error = undefined;
    }
    this.notify();
  }

  /** 仓库打开：按登记顺序启动所有开着的插件。一个插件卡住或抛错不影响其它插件 */
  activateAll(): void {
    this.running = true;
    for (const entry of this.entries.values()) {
      if (this.backend.isEnabled(entry.plugin.manifest.id) && entry.status !== "active") {
        void this.start(entry);
      }
    }
  }

  /** 仓库关闭或切换：逆序停用（后登记的先停，依赖方通常后登记） */
  deactivateAll(): void {
    this.running = false;
    for (const entry of [...this.entries.values()].reverse()) {
      this.stop(entry);
      if (entry.status !== "disabled") entry.status = "inactive";
      entry.error = undefined;
    }
    this.notify();
  }

  states(): PluginState[] {
    return [...this.entries.values()].map((e) => ({
      id: e.plugin.manifest.id,
      name: e.plugin.manifest.name,
      version: e.plugin.manifest.version,
      enabled: this.backend.isEnabled(e.plugin.manifest.id),
      status: e.status,
      error: e.error,
      core: !!e.plugin.manifest.core,
    }));
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;

  private async start(entry: Entry): Promise<void> {
    const gen = ++entry.gen;
    const scope = new ActivationScope();
    // 收尾顺序：先让插件自己 deactivate，再逆序释放它经 ctx 登记的资源
    entry.cleanup = () => {
      try {
        void Promise.resolve(entry.plugin.deactivate?.()).catch((e) => this.logDeactivateError(entry, e));
      } catch (e) {
        this.logDeactivateError(entry, e);
      }
      scope.dispose();
    };
    try {
      const ctx = this.backend.createContext(entry.plugin.manifest, scope);
      await entry.plugin.activate(ctx);
    } catch (e) {
      console.error(`[kernel] 插件 ${entry.plugin.manifest.id} 激活失败`, e);
      if (gen !== entry.gen) return; // 途中已被停用，收尾已由 stop 做过
      this.release(entry);
      entry.status = "error";
      entry.error = errText(e);
      this.notify();
      return;
    }
    if (gen !== entry.gen) return; // 途中已被停用
    entry.status = "active";
    entry.error = undefined;
    this.notify();
  }

  private stop(entry: Entry): void {
    entry.gen++;
    this.release(entry);
  }

  private release(entry: Entry): void {
    const cleanup = entry.cleanup;
    entry.cleanup = null;
    cleanup?.();
  }

  private logDeactivateError(entry: Entry, e: unknown) {
    console.error(`[kernel] 插件 ${entry.plugin.manifest.id} 的 deactivate 出错`, e);
  }

  private notify() {
    this.version++;
    this.listeners.forEach((fn) => fn());
  }
}
