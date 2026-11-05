// 领域容器：EventBus / NoteDirectory / NoteService / ReadingPositions / SessionBook 全局单例 + React 绑定。
// 组件通过 useDomain() 取服务；名录变化通过 useSyncExternalStore 订阅。
import { createContext, useContext, useSyncExternalStore } from "react";
import { EventBus } from "./events";
import { NoteDirectory } from "./directory";
import { NoteService } from "../application/note-service";
import { AssetService } from "../application/asset-service";
import { FolderService } from "../application/folder-service";
import { ReadingPositions, SessionBook } from "./session";
import { Workspace } from "./workspace";
import { OutlineStore, HOME_PATH } from "../outline/store";

export interface Domain {
  bus: EventBus;
  directory: NoteDirectory;
  notes: NoteService;
  /** 附件（图片/画板/白板）的唯一写路径 */
  assets: AssetService;
  /** 文件夹（建/改名/回收）的唯一写路径：整体改名时替用户迁移其内标签与引用 */
  files: FolderService;
  positions: ReadingPositions;
  sessions: SessionBook;
  workspace: Workspace;
  /** Home 大纲（Home.md 的内存权威/搜索索引） */
  outline: OutlineStore;
  /** 切换仓库时释放（退订事件）；容器本身随 session 丢弃 */
  dispose(): void;
}

const Ctx = createContext<Domain>(null!);

// 组合根单例：tiptap 节点视图渲染在独立 React root 里，拿不到主树 context，
// useDomain 在 context 缺失时回退到该单例（领域容器本就是应用级唯一实例）
let singleton: Domain | null = null;

export function createDomain(): Domain {
  const bus = new EventBus();
  const positions = new ReadingPositions(bus);
  const directory = new NoteDirectory(bus);
  const notes = new NoteService(bus);
  const assets = new AssetService(bus, notes);
  const files = new FolderService(bus, notes);
  // 大纲只负责内存权威与解析，落盘交给笔记服务（唯一写路径）
  const outline = new OutlineStore((raw) => notes.saveContent(HOME_PATH, raw));
  singleton = {
    bus,
    directory,
    notes,
    assets,
    files,
    positions,
    sessions: new SessionBook(bus, positions),
    workspace: new Workspace(bus),
    outline,
    dispose: () => {
      directory.dispose();
      outline.dispose();
    },
  };
  return singleton;
}

export function DomainProvider({ domain, children }: { domain: Domain; children: React.ReactNode }) {
  return <Ctx.Provider value={domain}>{children}</Ctx.Provider>;
}

export function useDomain(): Domain {
  const d = useContext(Ctx);
  return d ?? singleton!;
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
