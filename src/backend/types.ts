// 后端契约：前端所有文件操作都走这套接口。
// 同一套契约有两个实现：
//   - tauri.ts  ：打包成桌面应用后，通过 Tauri invoke 调 Rust
//   - web.ts    ：浏览器开发/测试模式下，走 /api 调 scripts/dev-server.mjs
// 路径一律使用 vault 相对路径、正斜杠分隔。

export type NodeKind = "folder" | "note" | "asset" | "other";

/** 笔记的属性标记：后端读文件头得到，只看顶层的 type 与 hidden 两个键 */
export interface NoteMeta {
  /** 归属：哪个插件管这篇笔记 */
  type?: string;
  /** 不在文件树、搜索、[[ 候选里出现 */
  hidden?: boolean;
}

export interface TreeNode {
  name: string;
  path: string;
  kind: NodeKind;
  children?: TreeNode[];
  /** 仅笔记节点有 */
  meta?: NoteMeta;
}

export interface NoteRaw {
  path: string;
  raw: string; // 完整文件内容，含 frontmatter
}

export interface SearchHit {
  path: string;
  title: string;
  snippet: string;
}

export interface SavedScene {
  scenePath: string;
  pngPath: string;
}

export interface AssetData {
  base64: string;
  mime: string;
}

/** 注册表里的一个仓库（exists = 目录仍可访问，缺失的 UI 上标灰） */
export interface VaultInfo {
  id: string;
  name: string;
  path: string; // 绝对路径；web 模式为 VAULT_DIR
  lastOpenedAt: number; // unix 秒
  exists: boolean;
}

export interface VaultList {
  vaults: VaultInfo[];
  active: string | null; // 上次打开的仓库路径（列表按 lastOpenedAt 取最新）
}

/** 目录浏览结果（web 模式自绘选目录弹窗）；dir 为空串 = 虚拟根（盘符/根目录级） */
export interface BrowseDir {
  dir: string;
  parent: string | null; // 上一级路径；虚拟根没有上一级
  folders: { name: string; path: string }[]; // path 为后端拼好的绝对路径
}

/** 全库笔记（不含隐藏笔记）的属性索引：属性名 / 标签 → 用到的笔记数 */
export interface FrontmatterIndex {
  keys: Record<string, number>;
  tags: Record<string, number>;
}

/** 下载回来的一张网络图片；mime 是服务器声明的 Content-Type，服务器没说是空串 */
export interface RemoteImage {
  base64: string;
  mime: string;
}

export interface Backend {
  mode: "tauri" | "web";
  /** 仓库注册表（桌面端权威在应用配置目录 vaults.json；web 模式恒为 VAULT_DIR 单条） */
  listVaults(): Promise<VaultList>;
  /** 打开（登记并激活）一个仓库文件夹，返回最新引用；目录不存在时报错 */
  openVault(path: string): Promise<VaultInfo>;
  /** 在 parent 下新建仓库文件夹（含 .drydock 清单）并激活 */
  createVault(parent: string, name: string): Promise<VaultInfo>;
  /** 仅从注册表移除，不碰磁盘 */
  removeVault(path: string): Promise<void>;
  /** 弹系统对话框选一个文件夹（只选路径不打开；web 模式返回 null） */
  pickFolder(): Promise<string | null>;
  /** 列出目录下的子文件夹（只 web 模式实现，供自绘选目录弹窗；桌面端走 pickFolder） */
  browse?(path: string): Promise<BrowseDir>;
  tree(): Promise<TreeNode[]>;
  /** 全库笔记（不含隐藏笔记）的属性名与标签各用到多少篇；只读文件头，按 mtime + 大小缓存 */
  frontmatterIndex(): Promise<FrontmatterIndex>;
  /** 订阅 vault 目录外部变化（桌面端为文件系统监听；web 模式空实现），返回取消函数 */
  listenVaultChanged(cb: () => void): Promise<() => void>;
  readNote(path: string): Promise<NoteRaw>;
  writeNote(path: string, raw: string): Promise<void>;
  /** 在指定文件夹下新建笔记，返回最终路径（重名自动加序号） */
  createNote(folder: string, title: string): Promise<string>;
  createFolder(parent: string, name: string): Promise<string>;
  /** 同一文件夹内重命名（含改标题） */
  renamePath(from: string, newName: string): Promise<string>;
  /** 移动到指定文件夹（目录树拖拽）；撞名自动加序号 */
  movePath(from: string, toFolder: string): Promise<string>;
  /** 移入 vault 内 .trash/（Obsidian 同款回收站约定） */
  deletePath(path: string): Promise<void>;
  /** 在系统文件管理器中显示该文件（Windows 资源管理器选中；macOS Finder reveal） */
  revealPath(path: string): Promise<void>;
  search(q: string): Promise<SearchHit[]>;
  readScene(path: string): Promise<string>; // excalidraw 场景 JSON 原文
  saveScene(
    name: string | null,
    sceneJson: string,
    pngBase64: string | null,
    folder?: string
  ): Promise<SavedScene>;
  /** 新建空白白板（Obsidian 式 .canvas JSON），返回最终路径；folder 为空 = vault 根 */
  createCanvas(folder?: string, name?: string): Promise<string>;
  saveAsset(name: string, base64: string): Promise<{ path: string }>;
  readAssetBase64(path: string): Promise<AssetData>;
  /** 下载一张网络图片（粘贴进来的外链图落本地用）：只接受公网的 http/https，限时限大小，
   *  内容类型明确不是图片就报错。由后端去下，不受页面跨域与防盗链 Referer 的限制 */
  fetchRemoteImage(url: string): Promise<RemoteImage>;
  /** 导入外部文件（OS 拖放）：落 vault 指定文件夹、保留原扩展名、撞名加序号，返回最终路径 */
  importFile(folder: string, name: string, base64: string): Promise<string>;
  /** 保存导出文件到用户选择的位置（桌面模式弹对话框；web 模式返回 null 由前端自行下载） */
  saveTextFile(defaultName: string, content: string): Promise<string | null>;
  /** 下载二进制（图片等）到本地：桌面模式弹保存对话框，web 模式由前端自行下载后返回 null */
  saveBinaryFile(defaultName: string, base64: string): Promise<string | null>;
}
