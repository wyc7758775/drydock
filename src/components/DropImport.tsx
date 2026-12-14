// OS 文件拖放导入：window 级监听（Files-only），拖入时全窗覆盖层提示，
// 松开导入到"活动栏当前标签所在文件夹"（无则 vault 根）。
// 拖到编辑器正文的图片仍由 Editor 消费（插图），这里只接未被内部处理的 drop；
// 拖到文件树的文件夹行会定向导入（FileTree 自己处理并 stopPropagation）。
import { useEffect, useRef, useState } from "react";
import { useSettings } from "../i18n";
import { useDomain } from "../kernel";
import { importDroppedFiles, type ImportResult } from "../lib/dropImport";

type Phase = "idle" | "over" | "busy" | "done" | "fail";

/** 提示层亮着之后，这么久没有新的拖动事件就当作拖拽已经结束（拖拽源进程没了、被别的窗口接走这类收不到结束事件的情况） */
const DRAG_IDLE_MS = 2000;

export default function DropImport() {
  const { t } = useSettings();
  const { notes: noteService, workspace } = useDomain();
  const [phase, setPhase] = useState<Phase>("idle");
  const [result, setResult] = useState<ImportResult | null>(null);
  const depthRef = useRef(0); // dragenter/leave 嵌套计数
  const timerRef = useRef<number>(0);
  const idleTimerRef = useRef<number>(0);
  // 应用内拖动 <img> 时，Chromium 把这张图当成一个文件（types 里带 Files）——那不是「从外部拖文件进来」。
  // 外部文件的拖拽不会在本页触发 dragstart，所以本页自己 dragstart 且带 Files，整段就按应用内拖拽忽略
  const innerFileDragRef = useRef(false);

  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes("Files");

    const reset = () => {
      window.clearTimeout(idleTimerRef.current);
      depthRef.current = 0;
      setPhase((p) => (p === "over" ? "idle" : p));
    };
    // 拖动事件只要还在来，提示层就一直亮着；停了就收（被中止的拖拽只有 dragend，没有 dragleave / drop）
    const touch = () => {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = window.setTimeout(reset, DRAG_IDLE_MS);
    };

    const onDragStart = (e: DragEvent) => {
      if (hasFiles(e)) innerFileDragRef.current = true;
    };
    // 捕获阶段：内部组件的 stopPropagation 截不住「拖拽结束」，提示层才不会卡死
    const onDragEnd = () => {
      innerFileDragRef.current = false;
      reset();
    };
    const onDropCapture = () => {
      innerFileDragRef.current = false;
      reset();
    };

    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e) || innerFileDragRef.current) return; // 内部标签/树拖拽、应用内拖图片不掺和
      depthRef.current += 1;
      setPhase("over");
      touch();
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e) || innerFileDragRef.current) return;
      e.preventDefault(); // 必须：否则 drop 落到浏览器变成打开文件
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      touch();
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e) || innerFileDragRef.current) return;
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) setPhase((p) => (p === "over" ? "idle" : p));
    };
    const onBlur = () => {
      innerFileDragRef.current = false;
      reset();
    };
    const onDrop = async (e: DragEvent) => {
      if (!hasFiles(e) || innerFileDragRef.current) return;
      e.preventDefault();
      depthRef.current = 0;
      // 能冒泡到 window 的都是内部没消费的 drop（编辑器插图已 stopPropagation）
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.length) return;
      // 目标：活动栏当前标签所在文件夹（Home/根 = ""）
      const active = workspace.activePath ?? "";
      const folder = active.split("/").slice(0, -1).join("/");
      setPhase("busy");
      try {
        const r = await importDroppedFiles(files, folder, noteService);
        setResult(r);
        setPhase(r.failed.length && !r.notes.length && !r.assets.length ? "fail" : "done");
        if (r.notes[0]) workspace.open(r.notes[0], "newTab"); // 首个笔记直接打开
      } catch (err) {
        console.error("拖放导入失败", err);
        setPhase("fail");
      }
    };

    window.addEventListener("dragstart", onDragStart, true);
    window.addEventListener("dragend", onDragEnd, true);
    window.addEventListener("drop", onDropCapture, true);
    window.addEventListener("dragover", onOver, true);
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("dragstart", onDragStart, true);
      window.removeEventListener("dragend", onDragEnd, true);
      window.removeEventListener("drop", onDropCapture, true);
      window.removeEventListener("dragover", onOver, true);
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("blur", onBlur);
      window.clearTimeout(timerRef.current);
      window.clearTimeout(idleTimerRef.current);
    };
  }, [noteService, workspace]);

  // done/fail 短暂展示后淡出
  useEffect(() => {
    if (phase !== "done" && phase !== "fail") return;
    timerRef.current = window.setTimeout(() => setPhase("idle"), 2600);
    return () => window.clearTimeout(timerRef.current);
  }, [phase]);

  if (phase === "idle") return null;

  const n = (result?.notes.length ?? 0) + (result?.assets.length ?? 0);
  const folderLabel = (() => {
    const active = workspace.activePath ?? "";
    return active.split("/").slice(0, -1).join("/") || "/";
  })();

  return (
    <div className="drop-import-overlay" data-phase={phase}>
      {phase === "busy" ? (
        <div className="drop-import-card">{t("dropImporting")}</div>
      ) : phase === "done" ? (
        <div className="drop-import-card drop-import-done">
          {t("dropImportDone", { n })}
          {result && result.notes.length > 0 && (
            <span className="drop-import-sub">{result.notes.map((p) => p.split("/").pop()).join("、")}</span>
          )}
        </div>
      ) : phase === "fail" ? (
        <div className="drop-import-card drop-import-fail">{t("dropImportFail")}</div>
      ) : (
        <div className="drop-import-card">
          <div className="drop-import-icon">⤓</div>
          <div>{t("dropImportHint", { folder: folderLabel })}</div>
          <div className="drop-import-sub">{t("dropImportFolderTip")}</div>
        </div>
      )}
    </div>
  );
}
