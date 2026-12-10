// 栏视图：标签条 + 内容（笔记/画板/图片/欢迎页）+ 拖拽落区。
// 拖标签悬停到栏上时按鼠标位置判定落区（四边 25% 条带 = 拆分新栏，中央 = 加入
// 标签列表），半透明高亮预览——与 Obsidian 的拖拽分栏一致；拖到标签条上则由
// 标签条自己处理（插入到指定位置），不进入这里的判定。
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import type { Pane, DropZone } from "../domain/workspace";
import { PluginBoundary, useDomain, useRegistryVersion } from "../kernel";
import { useSettings } from "../i18n";
import { backend } from "../backend";
import PaneTabs, { TAB_MIME } from "./PaneTabs";
import Editor from "./Editor";
import EmptyState from "./EmptyState";
import { emitViewImage } from "./ExcalidrawBlock";

const ScenePanel = lazy(() => import("./ExcalidrawPanel"));
const CanvasPanel = lazy(() => import("./canvas/CanvasPanel"));
const PdfViewer = lazy(() => import("./PdfViewer"));

/** 标签可承载的图片附件 */
const IMG_RE = /\.(png|jpe?g|gif|webp|svg)$/i;

/** 靠边多宽的比例内算"边缘落区"（拆分），其余为中央（加入标签） */
const EDGE = 0.25;

interface Props {
  pane: Pane;
  active: boolean;
  /** 视觉右上角的栏：标签条右端挂自绘窗口按钮 */
  titleEdge?: boolean;
  vaultName: string | null;
  /** 欢迎页/标签条 ＋ "新建笔记"（paneId = 目标栏，folder = 落点文件夹，空 = 库根目录） */
  onNewNote: (paneId: number, folder?: string) => void;
  /** 欢迎页打开主区视图（Workflowy / 插件视图等，统一走视图注册表） */
  onOpenView: (viewId: string) => void;
  /** 欢迎页"新建白板"（命名回车后） */
  onNewCanvas: (name: string) => void;
  /** 欢迎页"新建手绘" */
  onNewScene: () => void;
  /** 画板保存后刷新文件树 */
  onSceneSaved: () => void;
  /** 阅读历史导航（悬浮在笔记左上角） */
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
}

function zoneOf(clientX: number, clientY: number, rect: DOMRect): DropZone {
  const x = (clientX - rect.left) / rect.width;
  const y = (clientY - rect.top) / rect.height;
  if (y < EDGE) return "top";
  if (y > 1 - EDGE) return "bottom";
  if (x < EDGE) return "left";
  if (x > 1 - EDGE) return "right";
  return "center";
}

/** 落区高亮块的几何（相对落区层的百分比） */
function zoneRect(zone: DropZone): React.CSSProperties {
  switch (zone) {
    case "left":
      return { left: 0, top: 0, bottom: 0, width: "33%" };
    case "right":
      return { right: 0, top: 0, bottom: 0, width: "33%" };
    case "top":
      return { left: 0, right: 0, top: 0, height: "33%" };
    case "bottom":
      return { left: 0, right: 0, bottom: 0, height: "33%" };
    default:
      return { left: "25%", top: "25%", width: "50%", height: "50%" };
  }
}

export default function PaneView({
  pane,
  active,
  titleEdge,
  vaultName,
  onNewNote,
  onOpenView,
  onNewCanvas,
  onNewScene,
  onSceneSaved,
  canBack,
  canForward,
  onBack,
  onForward,
}: Props) {
  const { t } = useSettings();
  const { workspace, plugins } = useDomain();
  useRegistryVersion(plugins.ui.views);
  const [zone, setZone] = useState<DropZone | null>(null);
  /** 各标签的视图重试计数：用户点「重试」时给对应 PluginBoundary 换 key 重挂载 */
  const [retries, setRetries] = useState<Record<number, number>>({});
  const hostRef = useRef<HTMLDivElement>(null);

  const activeTab =
    pane.tabs.find((tb) => tb.id === pane.activeTabId) ?? pane.tabs[pane.tabs.length - 1] ?? null;
  const activeId = activeTab?.id ?? null;

  /** 事件目标在标签条内（那儿的插入逻辑由标签条自己处理，不进落区判定） */
  const inTabBar = (e: React.DragEvent) =>
    !!(e.target as HTMLElement).closest?.(".tab-bar");

  // 拖拽判定走捕获阶段：先于子元素（Excalidraw 画布会 stopPropagation 吞掉
  // 冒泡的 dragover/drop，否则画板栏上高亮和拆分全部失效）
  const handleDragOverZone = (e: React.DragEvent) => {
    if (inTabBar(e)) {
      setZone(null); // 悬停到标签条上：清掉内容区高亮，由标签条显示插入线
      return;
    }
    if (!e.dataTransfer.types.includes(TAB_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const host = hostRef.current;
    if (host) setZone(zoneOf(e.clientX, e.clientY, host.getBoundingClientRect()));
  };

  const handleDropZone = (e: React.DragEvent) => {
    if (inTabBar(e)) return; // 标签条上的 drop 交给标签条（插入到指定位置）
    if (!e.dataTransfer.types.includes(TAB_MIME)) return;
    // 只有标签拖拽才截停：其他 drop（文件导入、Workflowy 节点放置）必须继续
    // 传播，否则 PM/窗口层全收不到
    e.preventDefault();
    e.stopPropagation();
    const z = zone ?? "center";
    setZone(null);
    const raw = e.dataTransfer.getData(TAB_MIME);
    try {
      const { paneId: fromPane, tabId } = JSON.parse(raw) as { paneId: number; tabId: number };
      if (z === "center") {
        workspace.moveTab(fromPane, tabId, pane.id, pane.tabs.length);
      } else {
        const newPaneId = workspace.splitPane(pane.id, z);
        workspace.moveTab(fromPane, tabId, newPaneId, 0);
      }
    } catch {
      /* 非法数据忽略 */
    }
  };

  return (
    <div
      ref={hostRef}
      className={`pane-col ${active ? "pane-col-active" : ""}`}
      onPointerDown={() => workspace.focus(pane.id)}
      onDragOverCapture={handleDragOverZone}
      onDragLeave={(e) => {
        if (!hostRef.current?.contains(e.relatedTarget as Node)) setZone(null);
      }}
      onDropCapture={handleDropZone}
    >
      <PaneTabs
        pane={pane}
        active={active}
        titleEdge={titleEdge}
        onNewNote={(folder) => onNewNote(pane.id, folder)}
      />

      {pane.tabs.length === 0 ? (
        <div className="relative min-h-0 flex-1">
          <EmptyState
            vaultName={vaultName ?? ""}
            onNewNote={() => onNewNote(pane.id)}
            onOpenView={onOpenView}
            onNewCanvas={onNewCanvas}
            onNewScene={onNewScene}
          />
        </div>
      ) : (
        /* 标签内容常驻：切标签只切显示、不卸载——编辑中的草稿、阅读位置、画板缩放
           全部原地保留，杜绝"从顶部跳到底部"的重挂闪动（Obsidian 同款叶子保活） */
        pane.tabs.map((tab) => {
          const on = tab.id === activeId;
          const nav = { canBack, canForward, back: onBack, forward: onForward };
          if (tab.content.kind === "view") {
            const viewEntry = plugins.ui.views.get(tab.content.viewId);
            const closeThis = () => workspace.closeTab(pane.id, tab.id);
            return (
              <div key={tab.id} className={`min-h-0 flex-1 ${on ? "" : "hidden"}`}>
                {viewEntry ? (
                  /* key 含重试计数：用户点「重试」时整块重挂载（边界与插件组件一起重来） */
                  <PluginBoundary
                    key={`${tab.id}:${retries[tab.id] ?? 0}`}
                    fallback={
                      <ViewFallback
                        message={t("pluginUiCrashed")}
                        onClose={closeThis}
                        onRetry={() => setRetries((r) => ({ ...r, [tab.id]: (r[tab.id] ?? 0) + 1 }))}
                      />
                    }
                  >
                    <viewEntry.component active={active && on} nav={nav} />
                  </PluginBoundary>
                ) : (
                  <ViewFallback message={t("viewUnavailable")} onClose={closeThis} />
                )}
              </div>
            );
          }
          const filePath = tab.content.path;
          return (
            <div key={tab.id} className={`min-h-0 flex-1 ${on ? "" : "hidden"}`}>
              {/\.excalidraw$/i.test(filePath) ? (
                <Suspense
                  fallback={
                    <div className="flex h-full items-center justify-center text-sm text-faint">
                      {t("sceneLoading")}
                    </div>
                  }
                >
                  <ScenePanel
                    src={filePath}
                    active={active && on}
                    onSaved={onSceneSaved}
                    onClose={() => workspace.closeTab(pane.id, tab.id)}
                  />
                </Suspense>
              ) : /\.canvas$/i.test(filePath) ? (
                <Suspense
                  fallback={
                    <div className="flex h-full items-center justify-center text-sm text-faint">
                      {t("wbLoading")}
                    </div>
                  }
                >
                  <CanvasPanel
                    src={filePath}
                    active={active && on}
                    onClose={() => workspace.closeTab(pane.id, tab.id)}
                  />
                </Suspense>
              ) : /\.pdf$/i.test(filePath) ? (
                <Suspense
                  fallback={
                    <div className="flex h-full items-center justify-center text-sm text-faint">
                      {t("pdfLoading")}
                    </div>
                  }
                >
                  <PdfViewer
                    key={filePath}
                    src={filePath}
                    active={active && on}
                  />
                </Suspense>
              ) : IMG_RE.test(filePath) ? (
                <ImagePane src={filePath} />
              ) : (
                /* key 含路径：文件改名时重建（pathRef 语义），平时切标签不卸载 */
                <Editor
                  key={filePath}
                  initialPath={filePath}
                  active={active && on}
                  canBack={canBack}
                  canForward={canForward}
                  onBack={onBack}
                  onForward={onForward}
                />
              )}
            </div>
          );
        })
      )}

      {/* 拖拽落区高亮（覆盖标签条下方的内容区，半透明色块不拦截事件） */}
      {zone && (
        <div className="pane-drop-layer">
          <div className="pane-drop-hint" style={zoneRect(zone)} />
        </div>
      )}
    </div>
  );
}

/** 视图崩溃或插件停用后的兜底卡片（D2：单个视图出事不能让整个栏死掉） */
function ViewFallback({
  message,
  onClose,
  onRetry,
}: {
  message: string;
  onClose: () => void;
  onRetry?: () => void;
}) {
  const { t } = useSettings();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="m-0 max-w-md text-sm text-soft">{message}</p>
      <div className="flex items-center gap-2">
        {onRetry && (
          <button className="btn-primary text-xs" onClick={onRetry}>
            {t("viewRetry")}
          </button>
        )}
        <button className="btn-outline text-xs" onClick={onClose}>
          {t("closeTab")}
        </button>
      </div>
    </div>
  );
}

/** 图片标签视图：附件以标签打开时的居中预览，双击用阅览器看大图 */
function ImagePane({ src }: { src: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let dead = false;
    void (async () => {
      try {
        const { base64, mime } = await backend.readAssetBase64(src);
        if (!dead) setUrl(`data:${mime};base64,${base64}`);
      } catch {
        if (!dead) setUrl(src); // 外链等读不到就退回原始路径
      }
    })();
    return () => {
      dead = true;
    };
  }, [src]);
  return (
    <div className="img-tab">
      {url ? (
        /\.(webm|mp3|m4a|ogg|wav|aac|flac)$/i.test(src) ? (
          <audio controls src={url} style={{ width: "min(480px, 90vw)" }} />
        ) : (
          <img
            src={url}
            alt={src.split("/").pop() ?? ""}
            onClick={() => emitViewImage(url)}
          />
        )
      ) : (
        <span className="text-sm text-faint">…</span>
      )}
    </div>
  );
}
