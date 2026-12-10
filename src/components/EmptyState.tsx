// 默认界面（空栏时）：品牌标志（干船坞里的船）+ 新建入口。
// 新建笔记 / 新建白板（行内命名） / 新建手绘；标签条的 ＋ 已移除，这里是主入口。
import { useEffect, useRef, useState } from "react";
import { useSettings } from "../i18n";
import { PluginIcon, safeText, useDomain, useRegistryVersion } from "../kernel";
import { DrydockMark, I } from "./icons";

interface Props {
  vaultName: string;
  onNewNote: () => void;
  /** 打开主区视图（Workflowy / 任务看板等，来自内核视图注册表） */
  onOpenView: (viewId: string) => void;
  /** 白板命名回车后创建（建在库根目录）并打开 */
  onNewCanvas: (name: string) => void;
  /** 新建手绘画板（自动命名）并打开 */
  onNewScene: () => void;
}

export default function EmptyState({ vaultName, onNewNote, onOpenView, onNewCanvas, onNewScene }: Props) {
  const { t } = useSettings();
  const { plugins } = useDomain();
  useRegistryVersion(plugins.ui.views);
  const navViews = plugins.ui.navViews();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (naming) inputRef.current?.focus();
  }, [naming]);

  const commitCanvas = () => {
    setNaming(false);
    const n = name.trim();
    setName("");
    if (n) onNewCanvas(n);
  };

  return (
    <div className="flex h-full flex-col items-center justify-center gap-6">
      <DrydockMark size={104} className="text-ink" />
      <div className="serif text-xl text-soft">{vaultName}</div>

      {/* 入口等宽（快捷键角标只占右端，不撑宽差异） */}
      <div className="flex w-[248px] flex-col gap-2">
        {navViews.map((v) => (
          <button key={v.id} className="empty-action" onClick={() => onOpenView(v.id)}>
            <span className="empty-action-ico">
              <PluginIcon>{v.icon}</PluginIcon>
            </span>
            <span>{safeText(v.title, v.id)}</span>
            {v.id === "builtin:home" && <span className="empty-kbd">Ctrl+Shift+H</span>}
          </button>
        ))}

        <button className="empty-action" onClick={onNewNote}>
          <span className="empty-action-ico">{I.note}</span>
          <span>{t("newNote")}</span>
          <span className="empty-kbd">Ctrl+N</span>
        </button>

        {naming ? (
          <input
            ref={inputRef}
            className="empty-input"
            placeholder={t("newCanvasPh")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitCanvas();
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setNaming(false);
                setName("");
              }
              e.stopPropagation();
            }}
            onBlur={commitCanvas}
          />
        ) : (
          <button className="empty-action" onClick={() => setNaming(true)}>
            <span className="empty-action-ico">{I.canvas}</span>
            <span>{t("newCanvas")}</span>
          </button>
        )}

        <button className="empty-action" onClick={onNewScene}>
          <span className="empty-action-ico">{I.pen}</span>
          <span>{t("newScene")}</span>
        </button>
      </div>
    </div>
  );
}
