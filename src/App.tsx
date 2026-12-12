import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { backend } from "./backend";
import { preferences, useSettings } from "./i18n";
import {
  createDomain,
  DomainProvider,
  openInWorkspace,
  openViewInWorkspace,
  useDomain,
  useWorkspaceVersion,
  type Domain,
  type OpenOptions,
} from "./kernel";
import { builtinPlugins } from "./plugins";
import { VaultRegistry, type VaultRef } from "./domain/vault";
import { VaultService } from "./application/vault-service";
import { setMainWindowSize, trackMainWindowSize } from "./backend/window-size";
import { sameTabContent, topRightPaneId, type LayoutNode, type TabContent } from "./domain/workspace";
import Sidebar, { FOCUS_SEARCH_EVENT } from "./components/Sidebar";
import PaneView from "./components/PaneView";
import DropImport from "./components/DropImport";
import SettingsModal from "./components/SettingsModal";
import { PropertiesHost } from "./components/PropertiesPanel";
import VaultSwitcher from "./components/VaultSwitcher";
import { BUILTIN_HOME_VIEW_ID, registerBuiltinViews } from "./components/registerBuiltinViews";
import { OPEN_NOTE_EVENT } from "./components/WikiLink";
import { EDIT_SCENE_EVENT, emitEditScene } from "./components/ExcalidrawBlock";
import { DrydockMark, I } from "./components/icons";
import { HOME_PATH } from "./outline/store";
import { OPEN_HOME_EVENT, NAV_BACK_EVENT, NAV_FORWARD_EVENT } from "./outline/home-bus";
import { visibleTree } from "./domain/visibility";

/** 一次"打开的仓库"会话：领域容器 + 仓库引用。切换仓库 = 整个 session 换新 */
interface NavSnapshot {
  content: TabContent;
  paneId: number;
  tabId: number | null;
}
interface NavHistory {
  stack: NavSnapshot[];
  index: number;
}
interface VaultSession {
  domain: Domain;
  vault: VaultRef;
}

function createSessionDomain(): Domain {
  const domain = createDomain({ plugins: builtinPlugins });
  registerBuiltinViews(domain);
  return domain;
}

export default function App() {
  const [registry] = useState(() => new VaultRegistry());
  const [service] = useState(() => new VaultService(registry));
  const [session, setSession] = useState<VaultSession | null>(null);
  const [managing, setManaging] = useState(false);
  const [booted, setBooted] = useState(false);
  const sessionRef = useRef<VaultSession | null>(null);

  // 工作区窗口尺寸记忆：拖拽 resize 防抖落盘，下次进工作区按记忆恢复
  useEffect(() => trackMainWindowSize(), []);

  // 启动：拉注册表，有"上次打开且目录仍在"的仓库直接进，否则落启动页
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await service.refresh();
        const last = registry.lastOpened();
        if (last) {
          const ref = await service.open(last.path);
          if (!alive) return;
          const next = { domain: createSessionDomain(), vault: ref };
          sessionRef.current = next;
          setSession(next);
          void setMainWindowSize(); // 冷启动直接进工作区：也要按记忆尺寸恢复
        }
      } catch {
        /* 拉取/打开失败也进启动页，在那里能重试 */
      } finally {
        if (alive) setBooted(true);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 打开/切换仓库：重建领域容器，key remount 让布局/名录/历史等 vault 内状态全部归零
  const openVault = useCallback(
    async (path: string) => {
      const ref = await service.open(path);
      const next = { domain: createSessionDomain(), vault: ref };
      sessionRef.current?.domain.dispose();
      sessionRef.current = next;
      setSession(next);
      setManaging(false);
      void setMainWindowSize(); // 桌面端：从启动小窗回到工作区大窗（Obsidian 式）
    },
    [service]
  );

  if (!booted) {
    return (
      <div className="vault-boot">
        <DrydockMark size={72} className="text-ink" />
      </div>
    );
  }
  if (managing || !session) {
    return (
      <VaultSwitcher
        service={service}
        onOpen={openVault}
        onBack={session ? () => setManaging(false) : undefined}
      />
    );
  }
  return (
    <DomainProvider key={session.vault.id} domain={session.domain}>
      <VaultApp
        vault={session.vault}
        vaultService={service}
        onOpenVault={openVault}
        onManageVaults={() => setManaging(true)}
      />
    </DomainProvider>
  );
}

/** 主界面：一个已打开仓库的全部工作区 UI（随 session 整树 remount，不做跨仓库状态保留） */
function VaultApp({
  vault,
  vaultService,
  onOpenVault,
  onManageVaults,
}: {
  vault: VaultRef;
  vaultService: VaultService;
  onOpenVault: (path: string) => Promise<void>;
  onManageVaults: () => void;
}) {
  const { t } = useSettings();
  const { workspace, bus, directory, notes: noteService, outline, plugins } = useDomain();
  useWorkspaceVersion(); // 分栏/标签布局变化触发重渲染（版本号在下方"最后一篇"记忆 effect 里另取）
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tree, setTree] = useState<import("./backend").TreeNode[]>([]);

  // 侧栏宽度与收起（记忆到本地）
  const [sideWidth, setSideWidth] = useState(() => {
    const v = Number(localStorage.getItem("drydock.sideWidth"));
    return Number.isFinite(v) && v >= 190 && v <= 480 ? v : 256;
  });
  const [sideCollapsed, setSideCollapsed] = useState(
    () => localStorage.getItem("drydock.sideCollapsed") === "1"
  );
  useEffect(() => {
    localStorage.setItem("drydock.sideWidth", String(sideWidth));
  }, [sideWidth]);
  useEffect(() => {
    localStorage.setItem("drydock.sideCollapsed", sideCollapsed ? "1" : "0");
  }, [sideCollapsed]);

  // 应用导航历史（时间线）：每一次路由变化（树/搜索/双链/切标签/换栏）都记一步。
  // 记录不靠各入口自己调用，而是订阅 Workspace 的活动标签变化——入口再多也不会漏。
  const [history, setHistory] = useState<NavHistory>({ stack: [], index: -1 });
  const historyRef = useRef<NavHistory>({ stack: [], index: -1 });
  const navApplyingRef = useRef(false);

  // 打开笔记/画板与主区视图：统一走内核入口（与插件 ctx.workspace 共用同一份规则）
  const openNote = useCallback(
    (path: string, opts?: OpenOptions) => openInWorkspace(workspace, path, opts),
    [workspace]
  );
  const openView = useCallback(
    (viewId: string, opts?: OpenOptions) =>
      openViewInWorkspace(workspace, plugins.ui.views, viewId, opts),
    [workspace, plugins]
  );

  const captureNav = useCallback((): NavSnapshot | null => {
    const content = workspace.activeContent;
    if (!content) return null;
    return { content, paneId: workspace.active.id, tabId: workspace.active.activeTabId ?? null };
  }, [workspace]);

  const commitHistory = useCallback((next: NavHistory) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  const pushNav = useCallback(
    (snap: NavSnapshot) => {
      if (navApplyingRef.current) return;
      const h = historyRef.current;
      const top = h.stack[h.index];
      if (
        top &&
        sameTabContent(top.content, snap.content) &&
        top.paneId === snap.paneId &&
        top.tabId === snap.tabId
      ) {
        return; // 尺寸/焦点等变化不产生新步骤
      }
      if (h.stack.length === 0) {
        commitHistory({ stack: [snap], index: 0 });
        return;
      }
      const stack = [...h.stack.slice(0, h.index + 1), snap]; // 回退后再操作：截断前进分支
      commitHistory({ stack, index: stack.length - 1 });
    },
    [commitHistory]
  );

  const applyNav = useCallback(
    (snap: NavSnapshot) => {
      navApplyingRef.current = true;
      try {
        const pane = workspace.paneOf(snap.paneId);
        if (pane) {
          const exact = pane.tabs.find(
            (t) => t.id === snap.tabId && sameTabContent(t.content, snap.content)
          );
          const byContent = pane.tabs.find((t) => sameTabContent(t.content, snap.content));
          workspace.focus(snap.paneId);
          if (exact) workspace.activateTab(snap.paneId, exact.id);
          else if (byContent) workspace.activateTab(snap.paneId, byContent.id);
          else {
            // 原标签还在但内容已被替换：先切回原标签，再在它上面恢复内容
            const original = pane.tabs.find((t) => t.id === snap.tabId);
            if (original) workspace.activateTab(snap.paneId, original.id);
            workspace.openContent(snap.content);
          }
        } else {
          const hit = workspace.paneList
            .flatMap((p) => p.tabs.map((tab) => ({ pane: p, tab })))
            .find((x) => sameTabContent(x.tab.content, snap.content));
          if (hit) workspace.activateTab(hit.pane.id, hit.tab.id);
          else workspace.openContent(snap.content);
        }
      } finally {
        navApplyingRef.current = false;
      }
      // 恢复后校准实际 tab（目标标签已关/内容已被替换时可能是新标签）
      const actual = captureNav();
      if (actual) {
        const cur = historyRef.current;
        const top = cur.stack[cur.index];
        if (
          top &&
          (!sameTabContent(top.content, actual.content) ||
            top.paneId !== actual.paneId ||
            top.tabId !== actual.tabId)
        ) {
          const stack = [...cur.stack];
          stack[cur.index] = actual;
          commitHistory({ ...cur, stack });
        }
      }
    },
    [workspace, captureNav, commitHistory]
  );

  const jumpHistory = useCallback(
    (delta: 1 | -1) => {
      const h = historyRef.current;
      const i = h.index + delta;
      if (i < 0 || i >= h.stack.length) return;
      const target = h.stack[i];
      commitHistory({ ...h, index: i });
      applyNav(target);
    },
    [applyNav, commitHistory]
  );

  // 鼠标侧键 / 浏览器后退的统一入口：Home 的 zoom 先处理，未处理再走 App 路由历史。
  // 同一物理按键可能同时触发 DOM 事件与原生 history 后退，180ms 内去重。
  const navAtRef = useRef(0);
  const performNav = useCallback(
    (dir: 1 | -1) => {
      const now = performance.now();
      if (now - navAtRef.current < 180) return;
      navAtRef.current = now;
      const ev = new CustomEvent(dir === -1 ? NAV_BACK_EVENT : NAV_FORWARD_EVENT, {
        cancelable: true,
      });
      window.dispatchEvent(ev);
      if (!ev.defaultPrevented) jumpHistory(dir);
    },
    [jumpHistory]
  );

  // Workspace 任何活动路由变化都同步进历史（初始化落地的那一步作为基线）
  useEffect(() => {
    const sync = () => {
      const snap = captureNav();
      if (snap) pushNav(snap);
    };
    sync();
    const off = workspace.subscribe(sync);
    return () => {
      off();
    };
  }, [workspace, captureNav, pushNav]);

  const refreshTree = useCallback(async () => {
    // 文件树只显示可见部分：属性里写了 hidden 的笔记、以及因此变空的文件夹不列出
    setTree(visibleTree(await backend.tree()));
  }, []);

  // 一批事件（如改名一个含 50 篇笔记的文件夹）只刷一次树，避免逐条事件各拉一次目录
  const treeTimer = useRef<number | null>(null);
  const scheduleRefreshTree = useCallback(() => {
    if (treeTimer.current !== null) return;
    treeTimer.current = window.setTimeout(() => {
      treeTimer.current = null;
      void refreshTree();
    }, 16);
  }, [refreshTree]);

  /** 外部文件变化（资源管理器增删/重命名）：刷新文件树，并关闭已不存在文件的标签 */
  const syncExternalChanges = useCallback(async () => {
    const next = await backend.tree();
    directory.syncFromTree(next); // 外部改过 hidden / 新建过的笔记：名录的隐藏标记与缺的条目对齐
    setTree(visibleTree(next));
    const valid = new Set<string>();
    const walk = (nodes: import("./backend").TreeNode[]) => {
      for (const n of nodes) {
        valid.add(n.path);
        if (n.children) walk(n.children);
      }
    };
    walk(next);
      for (const pane of workspace.paneList) {
        for (const tab of [...pane.tabs]) {
          if (tab.content.kind === "file" && tab.content.path !== HOME_PATH && !valid.has(tab.content.path)) {
            workspace.clearPath(tab.content.path);
          }
        }
      }
    },
    [workspace, directory]
  );

  // 文件系统监听：外部增删/重命名后（防抖）同步文件树与标签
  useEffect(() => {
    let timer = 0;
    let off: (() => void) | null = null;
    let disposed = false;
    const onChanged = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void syncExternalChanges(), 300);
    };
    void backend.listenVaultChanged(onChanged).then((cleanup) => {
      if (disposed) cleanup();
      else off = cleanup;
    });
    return () => {
      disposed = true;
      off?.();
      window.clearTimeout(timer);
    };
  }, [syncExternalChanges]);

  // 窗口重新聚焦时同步一次（监听缺失/被系统挂起的兑底，成本仅一次树读取）
  useEffect(() => {
    const sync = () => void syncExternalChanges();
    const onVis = () => {
      if (document.visibilityState === "visible") sync();
    };
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [syncExternalChanges]);

  // 领域装配：名录初始化；文件树/分栏跟随领域事件自动更新。
  // 启动落地：优先恢复上次关闭前打开的标签（文件或视图）；否则按偏好的默认主页打开，
  // 所选主页插件停用或选了空白页则自动留在欢迎页兜底。
  const lastNoteKey = `drydock.lastNote.${vault.id}`;
  useEffect(() => {
    void directory.init(() => backend.tree()); // 领域层不读盘：读树函数由这里注入
    void outline.init().then(async () => {
      if (workspace.activeContent) return;
      const last = localStorage.getItem(lastNoteKey);
      if (last) {
        if (last.startsWith("view:")) {
          const viewId = last.slice(5);
          if (plugins.ui.views.get(viewId)) {
            openView(viewId);
            return;
          }
        } else if (last === HOME_PATH) {
          if (plugins.ui.views.get(BUILTIN_HOME_VIEW_ID)) {
            openView(BUILTIN_HOME_VIEW_ID);
            return;
          }
        } else {
          try {
            await backend.readNote(last); // 校验还在（防删除/重命名后复活）
            workspace.open(last);
            return;
          } catch {
            /* 不在了：走默认主页 */
          }
        }
      }
      const hv = preferences.get().homeView;
      if (hv && plugins.ui.views.get(hv)) openView(hv);
    });
  }, [directory, outline, workspace, plugins, openView, lastNoteKey]);
  // "最后一篇"记忆：活动标签变化即记录（全部标签关闭的空档保留上一个值）
  const wv = useWorkspaceVersion();
  useEffect(() => {
    const cur = workspace.activeContent;
    if (!cur) return;
    localStorage.setItem(lastNoteKey, cur.kind === "view" ? `view:${cur.viewId}` : cur.path);
  }, [workspace, lastNoteKey, wv]);
  useEffect(() => {
    const off = bus.on(
      [
        "noteCreated",
        "noteRenamed",
        "noteMoved",
        "assetMoved",
        "assetCreated",
        "assetTrashed",
        "noteTrashed",
        "folderCreated",
        "folderRenamed",
        "folderTrashed",
        "noteVisibilityChanged",
      ],
      (e) => {
        scheduleRefreshTree();
        if (e.type === "noteRenamed" || e.type === "noteMoved") {
          workspace.relocate(e.from, e.to); // 所有栏的标签路径跟随
          const h = historyRef.current;
          commitHistory({
            ...h,
            stack: h.stack.map((s) =>
              s.content.kind === "file" && s.content.path === e.from
                ? { ...s, content: { kind: "file", path: e.to } }
                : s
            ),
          });
        } else if (e.type === "assetMoved") {
          workspace.relocate(e.from, e.to); // 白板/手绘重命名或移动：标签路径跟随（面板按新 src 重载）
        } else if (e.type === "noteTrashed" || e.type === "assetTrashed") {
          workspace.clearPath(e.path); // 持有它的标签关闭（相邻顶上）
        }
      }
    );
    return off;
  }, [bus, scheduleRefreshTree, workspace, commitHistory]);

  useEffect(() => {
    void refreshTree();
  }, [refreshTree]);

  // 屏蔽原生右键菜单（各区域用 showContextMenu 弹自绘菜单；Excalidraw 面板自带菜单，交给它）
  useEffect(() => {
    const onCtx = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.(".excalidraw")) return;
      e.preventDefault();
    };
    document.addEventListener("contextmenu", onCtx);
    return () => document.removeEventListener("contextmenu", onCtx);
  }, []);

  // 打开画板编辑：统一进标签（detail = { path, newTab }），不进阅读历史
  useEffect(() => {
    const onEdit = (e: Event) => {
      const d = (e as CustomEvent<{ path: string; newTab?: boolean }>).detail;
      workspace.open(d.path, d.newTab ? "newTab" : "replace");
    };
    window.addEventListener(EDIT_SCENE_EVENT, onEdit);
    return () => window.removeEventListener(EDIT_SCENE_EVENT, onEdit);
  }, [workspace]);

  // 双链点击跳转（阅读链路，进历史；Ctrl+点击当前栏新标签，Ctrl+Shift+点击新栏）
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ path: string; newTab?: boolean; newPane?: boolean }>).detail;
      openNote(d.path, { newTab: d.newTab, newPane: d.newPane });
    };
    window.addEventListener(OPEN_NOTE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_NOTE_EVENT, onOpen);
  }, [openNote]);

  // 鼠标侧键（X1/X2）驱动完整导航历史：先让当前 Home 视图处理自己的 zoom 返回，
  // 未处理再落 App 路由历史（树/搜索/双链/切标签都在内）。
  useEffect(() => {
    const onAux = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      performNav(e.button === 3 ? -1 : 1);
    };
    window.addEventListener("mousedown", onAux, true);
    window.addEventListener("auxclick", onAux, true);
    return () => {
      window.removeEventListener("mousedown", onAux, true);
      window.removeEventListener("auxclick", onAux, true);
    };
  }, [performNav]);

  // 原生后退劫持：鼠标侧键/Alt+←/浏览器后退在 WebView 里会直接触发 history 后退，
  // DOM mousedown 不一定收得到（实测 Chrome 会直接离开文档）。在当前位置上方
  // 常备一层同文档 guard，后退先落到 guard，再走 App 自己的历史；每次后退后补回。
  useEffect(() => {
    const key = "__drydockGuard";
    const run = Math.random().toString(36).slice(2);
    const carry =
      window.history.state && typeof window.history.state === "object"
        ? (window.history.state as Record<string, unknown>)
        : {};
    try {
      window.history.replaceState({ ...carry, [key]: { run, level: 1 } }, "");
      window.history.pushState({ ...carry, [key]: { run, level: 2 } }, "");
    } catch {
      return; // 非 http(s) 自定义协议等不支持 History API：仍可退回鼠标 DOM 事件
    }
    const onPop = (e: PopStateEvent) => {
      const s =
        e.state && typeof e.state === "object" ? (e.state as Record<string, unknown>) : null;
      const g = s?.[key] as { run?: string; level?: number } | undefined;
      if (g?.run === run) {
        if (g.level === 1) performNav(-1);
        else if (g.level === 2) performNav(1);
      }
      // 补 guard：保证下一次后退仍落在同文档，而不是退出应用/回到上一个网站
      try {
        window.history.pushState({ ...(s ?? {}), [key]: { run, level: 2 } }, "");
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [performNav]);

  // 全局快捷键：Ctrl+N 新建笔记（活动栏新标签）、Ctrl+O 打开文件（聚焦侧栏搜索）、
  // Ctrl+Shift+H 回 Home 大纲（固定入口）
  // （Ctrl+N 在浏览器里是保留键拦不住，桌面端有效；面板上的提示以此为准）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "n") {
        e.preventDefault();
        void backend.createNote("", t("untitledNote")).then((p) => openNote(p, { newTab: true }));
      } else if (k === "o") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(FOCUS_SEARCH_EVENT));
      } else if (k === "h" && e.shiftKey) {
        e.preventDefault();
        openView(BUILTIN_HOME_VIEW_ID, { newTab: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openNote, openView, t]);

  // 打开 Home 请求（侧栏按钮之外的调用方：双链锚点/嵌入卡片/搜索行）
  useEffect(() => {
    const onOpenHome = (e: Event) => {
      const d = (e as CustomEvent<{ newTab?: boolean; newPane?: boolean }>).detail;
      openView(BUILTIN_HOME_VIEW_ID, { newTab: d?.newTab, newPane: d?.newPane });
    };
    window.addEventListener(OPEN_HOME_EVENT, onOpenHome);
    return () => window.removeEventListener(OPEN_HOME_EVENT, onOpenHome);
  }, [openView]);

  // 侧栏收起时请求搜索：先展开再聚焦（Sidebar 自己监听同一事件切搜索页）
  useEffect(() => {
    const onFocusSearch = () => setSideCollapsed(false);
    window.addEventListener(FOCUS_SEARCH_EVENT, onFocusSearch);
    return () => window.removeEventListener(FOCUS_SEARCH_EVENT, onFocusSearch);
  }, []);

  const canBack = history.index > 0;
  const canForward = history.index < history.stack.length - 1;

  // ---- 布局树递归渲染：row = 左右并排，col = 上下堆叠，叶子是栏（标签组） ----
  const activePaneId = workspace.active.id;
  // 右上角栏：无原生标题栏后，它的标签条右端挂窗口按钮
  const titlePaneId = topRightPaneId(workspace.layout);

  const renderLayout = (node: LayoutNode): ReactNode => {
    if (node.kind === "pane") {
      const pane = workspace.paneOf(node.paneId);
      if (!pane) return null;
      return (
        <PaneView
          key={pane.id}
          pane={pane}
          active={pane.id === activePaneId}
          titleEdge={pane.id === titlePaneId}
          vaultName={vault.name}
          onNewNote={async (paneId: number, folder?: string) => {
            const path = await noteService.create(t("untitledNote"), folder ?? "");
            if (path) workspace.openInPane(paneId, path, "newTab");
          }}
          onOpenView={(viewId) => openView(viewId)}
          onNewCanvas={async (name) => {
            const path = await noteService.createCanvas("", name);
            if (path) openNote(path, { newTab: true });
          }}
          onNewScene={async () => {
            const path = await noteService.createScene("");
            if (path) emitEditScene(path); // 新标签打开新手绘
          }}
          onSceneSaved={() => void refreshTree()}
          canBack={canBack}
          canForward={canForward}
          onBack={() => jumpHistory(-1)}
          onForward={() => jumpHistory(1)}
        />
      );
    }
    const row = node.kind === "row";
    return (
      <div key={node.id} className={row ? "layout-row" : "layout-col"}>
        {node.children.map((child, i) => (
          <Fragment key={child.id}>
            {i > 0 && (
              <div
                className={`layout-resizer ${row ? "layout-resizer-col" : "layout-resizer-row"}`}
                onPointerDown={(e) => {
                  e.preventDefault();
                  const leftEl = (e.currentTarget as HTMLElement)
                    .previousElementSibling as HTMLElement;
                  const rightEl = (e.currentTarget as HTMLElement)
                    .nextElementSibling as HTMLElement;
                  const startA = row
                    ? leftEl.getBoundingClientRect().width
                    : leftEl.getBoundingClientRect().height;
                  const startB = row
                    ? rightEl.getBoundingClientRect().width
                    : rightEl.getBoundingClientRect().height;
                  document.body.classList.add("resizing");
                  const move = (ev: PointerEvent) => {
                    const axis = row ? "clientX" : "clientY";
                    const total = startA + startB;
                    const delta = ev[axis] - e[axis];
                    // 按像素比实时分配（flex-grow 归一化）
                    workspace.resize(node.id, i - 1, (startA + delta) / total);
                  };
                  const up = () => {
                    window.removeEventListener("pointermove", move);
                    window.removeEventListener("pointerup", up);
                    window.removeEventListener("pointercancel", up);
                    document.body.classList.remove("resizing");
                  };
                  window.addEventListener("pointermove", move);
                  window.addEventListener("pointerup", up);
                  window.addEventListener("pointercancel", up);
                }}
              />
            )}
            <div className="layout-child" style={{ flexGrow: child.size, flexBasis: 0 }}>
              {renderLayout(child)}
            </div>
          </Fragment>
        ))}
      </div>
    );
  };

  return (
    <div className="flex h-full">
        {/* 侧栏外层做收起/展开的宽度动画；收起后隐藏内容防焦点进入 */}
        <div
          className="side-anim"
          style={{
            width: sideCollapsed ? 0 : sideWidth,
            visibility: sideCollapsed ? "hidden" : "visible",
          }}
          aria-hidden={sideCollapsed}
        >
          <Sidebar
            tree={tree}
            currentPath={workspace.activePath}
            activeViewId={workspace.activeViewId}
            width={sideWidth}
            onOpenNote={(path, opts) => openNote(path, opts)}
            onOpenView={(viewId, opts) => openView(viewId, opts)}
            vaultService={vaultService}
            currentVault={vault}
            onSwitchVault={onOpenVault}
            onManageVaults={onManageVaults}
            onResize={setSideWidth}
            onOpenSettings={() => setSettingsOpen(true)}
            onToggleSidebar={() => setSideCollapsed((v) => !v)}
          />
        </div>
        <main className={`relative flex min-w-0 flex-1 overflow-hidden ${sideCollapsed ? "sidebar-collapsed" : ""}`}>
          {sideCollapsed && (
            <button
              className="side-toggle-float"
              data-tip={t("expandSidebar")}
              onClick={() => setSideCollapsed(false)}
            >
              {I.panelLeft}
            </button>
          )}
          <div className="flex h-full min-h-0 w-full flex-1">
            {renderLayout(workspace.layout)}
          </div>
        </main>

      {/* OS 文件拖放导入（覆盖层 + 全局 drop） */}
      <DropImport />

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
      <PropertiesHost />
    </div>
  );
}
