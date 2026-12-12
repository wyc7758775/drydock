// 组合根：全应用唯一一处"谁依赖谁"的装配。从 domain/provider.tsx 搬来——领域层不该 import 应用层。
// 每打开一个仓库建一份 Domain；切换仓库 = 整份丢弃重建（key remount 让仓库内状态全部归零）。
import { AssetService } from "../application/asset-service";
import { FolderService } from "../application/folder-service";
import { NoteService } from "../application/note-service";
import { PropertyService } from "../application/property-service";
import { NoteDirectory } from "../domain/directory";
import { EventBus } from "../domain/events";
import { ReadingPositions, SessionBook } from "../domain/session";
import { Workspace } from "../domain/workspace";
import { OutlineStore, HOME_PATH } from "../outline/store";
import { appContext } from "./app-context";
import type { Plugin } from "./api";
import { PluginBridge } from "./bridge";
import { setCurrentDomain } from "./current-domain";
import { PluginHost } from "./plugin-host";
import { UiRegistries } from "./registries";

export interface Domain {
  bus: EventBus;
  directory: NoteDirectory;
  notes: NoteService;
  /** 笔记属性（frontmatter）的唯一读写路径：界面经它改属性、换正文 */
  properties: PropertyService;
  /** 附件（图片/画板/白板）的唯一写路径 */
  assets: AssetService;
  /** 文件夹（建/改名/回收）的唯一写路径：整体改名时替用户迁移其内标签与引用 */
  files: FolderService;
  positions: ReadingPositions;
  sessions: SessionBook;
  workspace: Workspace;
  /** Home 大纲（Home.md 的内存权威/搜索索引） */
  outline: OutlineStore;
  /** 插件宿主（随仓库会话启停） */
  plugins: PluginHost;
  /** 切换仓库时释放（退订事件、停用插件）；容器本身随 session 丢弃 */
  dispose(): void;
}

export interface DomainOptions {
  /** 内置插件清单。由应用入口传入：内核不认识任何插件（D3） */
  plugins?: readonly Plugin[];
}

export function createDomain(opts: DomainOptions = {}): Domain {
  const bus = new EventBus();
  const positions = new ReadingPositions(bus);
  const directory = new NoteDirectory(bus);
  const notes = new NoteService(bus);
  const properties = new PropertyService(notes, bus);
  const assets = new AssetService(bus, notes);
  const files = new FolderService(bus, notes);
  const workspace = new Workspace(bus);
  // 大纲只负责内存权威与解析，落盘交给笔记服务（唯一写路径）
  const outline = new OutlineStore((raw) => notes.saveContent(HOME_PATH, raw));

  const ui = new UiRegistries();
  const plugins = new PluginHost(
    new PluginBridge({ bus, directory, notes, properties, assets, files, workspace, prefs: appContext.prefs }, ui),
    ui
  );
  for (const plugin of opts.plugins ?? []) plugins.register(plugin);
  plugins.activateAll();

  const domain: Domain = {
    bus,
    directory,
    notes,
    properties,
    assets,
    files,
    positions,
    sessions: new SessionBook(bus, positions),
    workspace,
    outline,
    plugins,
    dispose: () => {
      plugins.deactivateAll();
      directory.dispose();
      outline.dispose();
    },
  };
  setCurrentDomain(domain);
  return domain;
}
