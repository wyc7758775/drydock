// 桥接层的实现：把内核的真实服务包成 PluginContext（api.ts）。
// 给插件的只有方法——服务实例、Backend、EventBus 本身都不出内核（D4：桥接层不暴露裸写接口）。
// 插件登记的一切（订阅、入口、词典）都挂在该次激活的 scope 上，停用时由宿主逆序释放。
import { useSyncExternalStore } from "react";
import { backend } from "../backend";
import type { AssetService } from "../application/asset-service";
import type { FolderService } from "../application/folder-service";
import type { NoteService } from "../application/note-service";
import type { PropertyService } from "../application/property-service";
import type { NoteDirectory } from "../domain/directory";
import type { EventBus } from "../domain/events";
import type { Lang, Preferences } from "../domain/preferences";
import type { Workspace } from "../domain/workspace";
import { hydrateCardImages, renderCardMarkdown } from "../lib/mdRender";
import {
  CONTRIBUTION_ID_RE,
  type ChromeZone,
  type I18nApi,
  type PluginContext,
  type PluginManifest,
} from "./api";
import type { ActivationScope, HostBackend } from "./plugin-host";
import type { UiRegistries } from "./registries";
import { openInWorkspace, openViewInWorkspace } from "./workspace-open";

export interface BridgeServices {
  bus: EventBus;
  directory: NoteDirectory;
  notes: NoteService;
  assets: AssetService;
  files: FolderService;
  /** 笔记属性的唯一读写路径 */
  properties: PropertyService;
  workspace: Workspace;
  /** 应用级偏好（跨仓库同一个），插件配置落在它的 plugins.<id> 下 */
  prefs: Preferences;
}

/** 宿主保留键：插件不能经 settings.set 改自己的开关 */
const RESERVED_SETTINGS = new Set(["enabled"]);

const CHROME_ZONES = new Set<ChromeZone>(["sidebar-bottom", "title-right"]);

function keyOf(
  pluginId: string,
  what: string,
  c: { id?: unknown; title?: unknown; component?: unknown }
): string {
  if (typeof c?.id !== "string" || !CONTRIBUTION_ID_RE.test(c.id)) {
    throw new Error(`[kernel] 插件 ${pluginId} 的${what} id 不合法：${String(c?.id)}`);
  }
  if (typeof c.title !== "function") {
    throw new Error(`[kernel] 插件 ${pluginId} 的${what} ${c.id} 缺少 title()`);
  }
  if (typeof c.component !== "function") {
    throw new Error(`[kernel] 插件 ${pluginId} 的${what} ${c.id} 缺少 component`);
  }
  return `${pluginId}:${c.id}`;
}

export class PluginBridge implements HostBackend {
  constructor(
    private s: BridgeServices,
    private ui: UiRegistries
  ) {}

  isEnabled(id: string): boolean {
    return this.bag(id).enabled !== false;
  }

  setEnabled(id: string, enabled: boolean): void {
    this.write(id, "enabled", enabled);
  }

  createContext(manifest: PluginManifest, scope: ActivationScope): PluginContext {
    const id = manifest.id;
    const { s } = this;
    const tag = `[plugin ${id}]`;

    const bag = () => this.bag(id);
    const settings = {
      get: <T,>(key: string, fallback: T): T => {
        const v = bag()[key];
        return v === undefined ? fallback : (v as T);
      },
      set: <T,>(key: string, value: T): void => {
        if (RESERVED_SETTINGS.has(key)) {
          throw new Error(`[kernel] 插件 ${id}：settings.set("${key}") 是宿主保留键`);
        }
        this.write(id, key, value);
      },
      onChange: (cb: () => void) => scope.track(s.prefs.subscribe(cb)),
    };

    const dicts: Record<Lang, Record<string, string>> = { zh: {}, en: {} };
    const translate = (key: string, vars?: Record<string, string | number>): string => {
      const lang = s.prefs.get().lang;
      let out = dicts[lang][key] ?? dicts.zh[key] ?? key;
      if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
      return out;
    };
    const i18n: I18nApi = {
      register(dict) {
        if (!dict || typeof dict.zh !== "object" || typeof dict.en !== "object") {
          throw new Error(`[kernel] 插件 ${id}：i18n.register 需要 { zh, en } 两份词典`);
        }
        const added: [Lang, string][] = [];
        (["zh", "en"] as Lang[]).forEach((lang) => {
          for (const [k, v] of Object.entries(dict[lang] ?? {})) {
            if (typeof v !== "string") continue;
            dicts[lang][k] = v;
            added.push([lang, k]);
          }
        });
        return scope.track(() => {
          for (const [lang, k] of added) delete dicts[lang][k];
        });
      },
      t: translate,
      useT: () => {
        useSyncExternalStore(s.prefs.subscribe, s.prefs.getVersion, s.prefs.getVersion);
        return translate;
      },
    };

    return {
      manifest,
      vault: {
        tree: () => backend.tree(),
        readNote: (path) => backend.readNote(path),
        readAsset: (path) => backend.readAssetBase64(path),
        search: (q) => backend.search(q),
        onChange: (cb) => {
          // 订阅是异步建立的：建立前就被释放，要等它建立后立刻取消
          let off: (() => void) | null = null;
          let disposed = false;
          void backend.listenVaultChanged(cb).then((cleanup) => {
            if (disposed) cleanup();
            else off = cleanup;
          });
          return scope.track(() => {
            disposed = true;
            off?.();
            off = null;
          });
        },
      },
      notes: {
        create: (name, folder, init) => s.notes.create(name, folder, init),
        rename: (path, newTitle) => s.notes.rename(path, newTitle),
        trash: (path) => s.notes.trash(path),
        move: (path, toFolder) => s.notes.moveNote(path, toFolder),
        saveContent: (path, raw) => s.notes.saveContent(path, raw),
        importMarkdown: (fromPath, raw) => s.notes.importMarkdown(fromPath, raw),
        getProperties: (path) => s.properties.read(path),
        patchProperties: (path, patch) => s.properties.patch(path, patch),
        saveBody: (path, body, updated) => s.properties.saveBody(path, body, updated),
        propertyKeys: () => s.properties.knownKeys(),
        tags: () => s.properties.knownTags(),
      },
      assets: {
        createScene: (folder) => s.notes.createScene(folder),
        createCanvas: (folder, name) => s.notes.createCanvas(folder, name),
        saveScene: (name, sceneJson, pngBase64, folder) =>
          s.assets.saveScene(name, sceneJson, pngBase64, folder),
        saveImage: (name, base64) => s.assets.saveImage(name, base64),
        rename: (path, newStem) => s.assets.rename(path, newStem),
        move: (path, toFolder) => s.notes.moveAsset(path, toFolder),
        trash: (path) => s.assets.trash(path),
      },
      files: {
        create: (parent, name) => s.files.create(parent, name),
        rename: (path, newName) => s.files.rename(path, newName),
        trash: (path) => s.files.trash(path),
      },
      directory: {
        all: () => s.directory.all(),
        visible: () => s.directory.visible(),
        resolve: (name) => s.directory.resolve(name),
      },
      events: {
        on: (types, fn) => scope.track(s.bus.on(types, fn)),
        onOwn: (types, fn) => scope.track(s.bus.onPlugin(types, fn)),
        emitOwn: (name, payload) => s.bus.emitPlugin({ type: `plugin:${id}:${name}`, payload }),
      },
      workspace: {
        openTab: (path, opts) => openInWorkspace(s.workspace, path, opts),
        openView: (viewId, opts) => {
          const full = viewId.includes(":") ? viewId : `${id}:${viewId}`;
          openViewInWorkspace(s.workspace, this.ui.views, full, opts);
        },
        activePath: () => s.workspace.activePath,
        activeViewId: () => s.workspace.activeViewId,
        subscribe: (fn) => scope.track(s.workspace.subscribe(fn)),
      },
      settings,
      ui: {
        registerSettingsSection: (c) =>
          scope.track(this.ui.settings.add({ ...c, id: keyOf(id, "设置分区", c), pluginId: id })),
        registerSidebarTab: (c) =>
          scope.track(this.ui.sidebarTabs.add({ ...c, id: keyOf(id, "侧栏页签", c), pluginId: id })),
        registerButton: (c) => {
          const key = keyOf(id, "常驻按钮", c);
          if (!CHROME_ZONES.has(c.zone)) {
            throw new Error(`[kernel] 插件 ${id} 的常驻按钮 ${c.id} 落点不合法：${String(c.zone)}`);
          }
          return scope.track(this.ui.buttons.add({ ...c, id: key, pluginId: id }));
        },
        registerView: (c) => {
          const key = keyOf(id, "视图", c);
          const off = this.ui.views.add({ ...c, id: key, pluginId: id });
          return scope.track(() => {
            off();
            // 仅当确实移除了当前条目（不是被同 id 新登记顶替）时才关闭其标签
            if (!this.ui.views.get(key)) s.workspace.clearView(key);
          });
        },
        openProperties: (path) => this.ui.host.showProperties(path),
        markdownToHtml: (body) => renderCardMarkdown(body),
        hydrateMarkdown: (el) => hydrateCardImages(el),
      },
      i18n,
      log: {
        info: (...args) => console.info(tag, ...args),
        warn: (...args) => console.warn(tag, ...args),
        error: (...args) => console.error(tag, ...args),
      },
    };
  }

  /** 插件 id 非法时偏好里不会有它的条目，这里也取不到任何键 */
  private bag(id: string): Record<string, unknown> {
    return this.s.prefs.get().plugins[id] ?? {};
  }

  private write(id: string, key: string, value: unknown): void {
    const all = this.s.prefs.get().plugins;
    this.s.prefs.set({ plugins: { ...all, [id]: { ...(all[id] ?? {}), [key]: value } } });
  }
}
