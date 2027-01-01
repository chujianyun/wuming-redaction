import { RestoreKeyBar, RestoreKeyTools } from "./RestoreKeyBar";
import type { RestoreBatch } from "../hooks/useRestoreBatch";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sourceIndexAt, useLinkedScroll } from "../hooks/useLinkedScroll";
import {
  BatchOperationProgress,
  DropEffectStyle,
  RestoreDoc,
  exportExt,
  formatFidelityBadgeInfo,
  isLegacyOfficeExt,
  isOfficeExt,
  resolveDocFormatFidelity,
} from "../types";
import { ConversionDiagPopover } from "./ConversionDiagPopover";
import { RestoreSourceBackdrop } from "./RestoreSourceBackdrop";
import { legacyBarText } from "../utils/legacyImportPolicy";
import { computeRestoredFilenamePreview } from "../utils/exportFilename";
import { restorePieces } from "../utils/linkedPieces";
import { restoreDocLabel, restoreLegend } from "../utils/restoreStatus";

interface RestoreViewProps {
  restoreDocs: RestoreDoc[];
  activeRestoreId: string | null;
  highlightRestored: boolean;
  isDraggingFile?: boolean;
  dropEffectStyle?: DropEffectStyle | "none";
  batch: RestoreBatch;
  onSelectRestoreDoc: (id: string) => void;
  onAddRestoreFiles: () => void;
  onAddRestoreFolder: () => void;
  onDropRestoreLocalFiles: (
    files: FileList,
    fromFolder?: boolean,
    dropPoint?: { x: number; y: number }
  ) => void;
  onAddBlankRestoreDoc: (initialText?: string) => void;
  onPasteRestoreFromClipboard?: () => void;
  onRemoveRestoreDoc: (id: string) => void;
  onClearRestoreDocs?: () => void;
  onUpdateAiText: (id: string, text: string) => void;
  onConvertRestoreOfficeToPlainText?: (id: string) => void;
  onRestoreRestoreOfficeFormat?: (id: string) => void;
  onConfirmCurrentFuzzy: () => void;
  onConfirmAllFuzzy: () => void;
  onLoadDemo: () => void;
  onImportKey: () => void;
  onExportKey: () => void;
  onToggleHighlightRestored: (checked: boolean) => void;
  onCopyRestored: () => void;
  onSaveCurrentRestored?: () => void;
  onBatchRestoreExport: () => void;
  onOpenSourceFile?: (path: string) => void;
  onRevealSourceFile?: (path: string) => void;
  loadProgress?: BatchOperationProgress | null;
  onCancelLoadFiles?: () => void;
  exportingRestored?: boolean;
  exportCancelling?: boolean;
  exportProgress?: BatchOperationProgress | null;
  onCancelExport?: () => void;
}

export const RestoreView: React.FC<RestoreViewProps> = ({
  restoreDocs,
  activeRestoreId,
  highlightRestored,
  isDraggingFile = false,
  dropEffectStyle = "redact-swipe",
  batch,
  onSelectRestoreDoc,
  onAddRestoreFiles,
  onAddRestoreFolder,
  onDropRestoreLocalFiles,
  onAddBlankRestoreDoc,
  onPasteRestoreFromClipboard,
  onRemoveRestoreDoc,
  onClearRestoreDocs,
  onUpdateAiText,
  onConvertRestoreOfficeToPlainText,
  onRestoreRestoreOfficeFormat,
  onConfirmCurrentFuzzy,
  onConfirmAllFuzzy,
  onLoadDemo,
  onImportKey,
  onExportKey,
  onToggleHighlightRestored,
  onCopyRestored,
  onSaveCurrentRestored,
  onBatchRestoreExport,
  onOpenSourceFile,
  onRevealSourceFile,
  loadProgress = null,
  onCancelLoadFiles,
  exportingRestored = false,
  exportCancelling = false,
  exportProgress = null,
  onCancelExport,
}) => {
  const { rows: restoreResultsMap, status, mappings } = batch;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute("webkitdirectory", "");
      folderInputRef.current.setAttribute("directory", "");
    }
  }, []);
  const activeDoc = restoreDocs.find((d) => d.id === activeRestoreId) ?? null;
  const activeRes = activeDoc ? restoreResultsMap[activeDoc.id] : undefined;
  const isReadOnlyOffice = Boolean(activeDoc?.sourcePath && isOfficeExt(activeDoc.ext));
  const [pendingPlainTextDocId, setPendingPlainTextDocId] = useState<string | null>(null);
  const [conversionDiagOpen, setConversionDiagOpen] = useState(false);
  useEffect(() => {
    setConversionDiagOpen(false);
  }, [activeRestoreId]);
  const pendingPlainTextDoc = pendingPlainTextDocId
    ? restoreDocs.find((d) => d.id === pendingPlainTextDocId) ?? null
    : null;
  const officeRestoreDocs = restoreDocs.filter((d) => Boolean(d.sourcePath && isOfficeExt(d.ext)));
  const officeRestoreCount = officeRestoreDocs.length;
  const degradedOfficeRestoreCount = officeRestoreDocs.filter((d) => {
    const f = resolveDocFormatFidelity(d);
    return f === "structured_builtin" || f === "degraded_table_only";
  }).length;

  const aiTextareaRef = useRef<HTMLTextAreaElement>(null);
  const restoredScrollerRef = useRef<HTMLDivElement>(null);
  const restoredSurfaceRef = useRef<HTMLDivElement>(null);
  const unrestoredPopRef = useRef<HTMLDivElement>(null);
  const unrestoredBtnRef = useRef<HTMLButtonElement>(null);

  const [focusedSegIdx, setFocusedSegIdx] = useState<number | null>(null);
  const [activeStepKind, setActiveStepKind] = useState<"restored" | "fuzzy" | "unmatched" | null>(null);
  const [stepCursor, setStepCursor] = useState<Record<"restored" | "fuzzy" | "unmatched", number>>({
    restored: -1,
    fuzzy: -1,
    unmatched: -1,
  });
  const [unrestoredOpen, setUnrestoredOpen] = useState(false);
  const [unrestoredTab, setUnrestoredTab] = useState<"all" | "fuzzy" | "unmatched" | "missing">("all");

  useEffect(() => {
    setFocusedSegIdx(null);
    setActiveStepKind(null);
    setStepCursor({ restored: -1, fuzzy: -1, unmatched: -1 });
    setUnrestoredOpen(false);
    setUnrestoredTab("all");
  }, [activeRestoreId]);

  const aiText = activeDoc?.aiText ?? "";
  const linkedPieces = useMemo(
    () => (activeRes ? restorePieces(activeRes.segments, aiText) : null),
    // Highlighting pads each keyword and can re-wrap lines, so positions must be measured again.
    [activeRes, aiText, highlightRestored]
  );
  const { backdropRef, alignPair } = useLinkedScroll({
    textareaRef: aiTextareaRef,
    scrollerRef: restoredScrollerRef,
    surfaceRef: restoredSurfaceRef,
    pieces: linkedPieces,
    docKey: activeRestoreId,
  });

  const hasKey = !!batch.key;
  const legend = restoreLegend(activeRes, highlightRestored);
  const showMidBackdrop = Boolean(activeDoc && activeRes && aiText.length > 0);

  const segIndicesByKind = useMemo(() => {
    const map: Record<"restored" | "fuzzy" | "unmatched", number[]> = {
      restored: [],
      fuzzy: [],
      unmatched: [],
    };
    if (!activeRes) return map;
    activeRes.segments.forEach((seg, idx) => {
      if (seg.kind !== "plain") map[seg.kind].push(idx);
    });
    return map;
  }, [activeRes]);

  const activeFuzzyItems = useMemo(() => {
    if (!activeRes) return [];
    const list: Array<{
      segIdx: number;
      raw: string;
      expectedToken: string;
      orig: string;
      reason?: string;
    }> = [];
    activeRes.segments.forEach((s, idx) => {
      if (s.kind === "fuzzy") {
        list.push({
          segIdx: idx,
          raw: s.raw,
          expectedToken: s.expectedToken,
          orig: s.orig,
          reason: s.reason,
        });
      }
    });
    return list;
  }, [activeRes]);

  const unrestoredItems = useMemo(() => {
    if (!activeRes) return [];
    const items: Array<{
      segIdx: number;
      kind: "fuzzy" | "unmatched";
      raw: string;
      orig?: string;
      reason?: string;
      context: string;
    }> = [];
    const segs = activeRes.segments;
    for (let i = 0; i < segs.length; i += 1) {
      const s = segs[i];
      if (s.kind !== "fuzzy" && s.kind !== "unmatched") continue;
      const prevText = segs[i - 1]?.kind === "plain" ? (segs[i - 1] as { text: string }).text : "";
      const nextText = segs[i + 1]?.kind === "plain" ? (segs[i + 1] as { text: string }).text : "";
      const before = prevText.replace(/\s+/g, " ").slice(-10);
      const after = nextText.replace(/\s+/g, " ").slice(0, 10);
      items.push({
        segIdx: i,
        kind: s.kind,
        raw: s.raw,
        orig: s.kind === "fuzzy" ? s.orig : undefined,
        reason: s.kind === "fuzzy" ? s.reason : undefined,
        context: `${before}${s.raw}${after}`,
      });
    }
    return items;
  }, [activeRes]);

  const missingItems = status.missing;
  const totalUnrestored = (activeRes?.fuzzyCount ?? 0) + (activeRes?.unmatchedCount ?? 0);
  const hasUnrestoredDrawer = Boolean(activeRes && (totalUnrestored > 0 || missingItems.length > 0));

  useEffect(() => {
    if (!hasUnrestoredDrawer) {
      setUnrestoredOpen(false);
      return;
    }
    if (unrestoredTab === "fuzzy" && (activeRes?.fuzzyCount ?? 0) === 0) {
      setUnrestoredTab(totalUnrestored > 0 ? "all" : "missing");
    } else if (unrestoredTab === "unmatched" && (activeRes?.unmatchedCount ?? 0) === 0) {
      setUnrestoredTab(totalUnrestored > 0 ? "all" : "missing");
    } else if (unrestoredTab === "all" && totalUnrestored === 0 && missingItems.length > 0) {
      setUnrestoredTab("missing");
    } else if (unrestoredTab === "missing" && missingItems.length === 0 && totalUnrestored > 0) {
      setUnrestoredTab("all");
    }
  }, [hasUnrestoredDrawer, unrestoredTab, activeRes?.fuzzyCount, activeRes?.unmatchedCount, totalUnrestored, missingItems.length]);

  useEffect(() => {
    if (!unrestoredOpen) return;
    const onPointerDown = (e: Event) => {
      const target = e.target as Node | null;
      if (unrestoredPopRef.current?.contains(target) || unrestoredBtnRef.current?.contains(target)) {
        return;
      }
      setUnrestoredOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setUnrestoredOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [unrestoredOpen]);

  useEffect(() => {
    if (focusedSegIdx === null) return;
    const seg = activeRes?.segments[focusedSegIdx];
    if (!seg || seg.kind === "plain") {
      setFocusedSegIdx(null);
    }
  }, [activeRes, focusedSegIdx, highlightRestored]);

  const focusSegment = useCallback(
    (segIdx: number, origin: "right" | "middle" | "nav" = "nav") => {
      setFocusedSegIdx(segIdx);
      alignPair(segIdx, origin === "middle" ? "left" : origin);
    },
    [alignPair]
  );

  const handleStepLegendKind = useCallback(
    (kind: "restored" | "fuzzy" | "unmatched") => {
      const list = segIndicesByKind[kind];
      if (list.length === 0) return;
      const next = (stepCursor[kind] + 1) % list.length;
      setStepCursor((prev) => ({ ...prev, [kind]: next }));
      setActiveStepKind(kind);
      setUnrestoredOpen(false);
      focusSegment(list[next], "nav");
    },
    [segIndicesByKind, stepCursor, focusSegment]
  );

  const handleMiddleClick = (e: React.MouseEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    if (ta.selectionStart !== ta.selectionEnd) return;
    const idx = sourceIndexAt(backdropRef.current, e.clientX, e.clientY);
    if (idx === null) setFocusedSegIdx(null);
    else focusSegment(idx, "middle");
  };

  const missingTitle =
    status.missing.length > 0
      ? `没找到：${status.missing.slice(0, 10).join("、")}${status.missing.length > 10 ? " 等" : ""}`
      : undefined;

  const isEmptyQueue = restoreDocs.length === 0;

  // Preserve zero-friction Ctrl+V / Cmd+V pasting when the merged empty workspace is displayed (#134).
  useEffect(() => {
    if (!isEmptyQueue) return;
    const onWindowPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (document.querySelector(".sheet-backdrop")) return;
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!text.trim()) return;
      e.preventDefault();
      onAddBlankRestoreDoc(text);
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [isEmptyQueue, onAddBlankRestoreDoc]);

  return (
    <div className="main-area">
      <RestoreKeyBar
        batch={batch}
        count={restoreDocs.length}
        onPick={onImportKey}
        onSave={onExportKey}
        onClearDocs={onClearRestoreDocs}
      />
      {batch.failed && !batch.blocked && (
        <div className="gate-bar" role="alert">
          还原失败，暂时无法统计。
          <button className="btn btn-sm" onClick={batch.retry}>重试</button>
        </div>
      )}
      {hasKey && !batch.blocked && !batch.failed && status.kind !== "done" && (
        <div className={`gate-bar ${status.tone}`} data-testid="restore-status">
          <span title={missingTitle}>{restoreDocs.length > 1 && "整批 · "}{status.text}</span>
          <div className="gate-actions">
            {status.missing.length > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                data-testid="restore-view-missing-btn"
                onClick={() => {
                  setUnrestoredTab("missing");
                  setUnrestoredOpen(true);
                }}
              >
                查看未出现项
              </button>
            )}
            {restoreDocs.length > 1 && status.tone === "warn" && (
              <button className="btn btn-sm" onClick={() => {
                const i = restoreDocs.findIndex(d => d.id === activeRestoreId);
                const doc = [...restoreDocs.slice(i+1), ...restoreDocs.slice(0,i+1)].find(d => {
                  const r = restoreResultsMap[d.id];
                  return !r?.exactCount || r.unmatchedCount || r.fuzzyCount || r.syntheticMode;
                });
                if (doc) onSelectRestoreDoc(doc.id);
                else { setUnrestoredTab("missing"); setUnrestoredOpen(true); }
              }}>查看待处理稿</button>
            )}
            {status.kind === "fuzzy" && restoreDocs.length > 1 &&
              <button className="btn btn-sm" onClick={onConfirmAllFuzzy}>全部文档一键确认</button>}
          </div>
        </div>
      )}

      <div className={`batch-shell${isEmptyQueue ? " batch-shell-empty-merged" : ""}`}>
        <aside className="pane queue-pane" data-tour="restore-queue">
          <div className="pane-header">
            <span className="pane-title">待还原队列 ({restoreDocs.length})</span>
          </div>
          <div className="pane-body">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".docx,.doc,.wps,.xlsx,.xls,.et,.pptx,.ppt,.dps,.csv,.pdf,.md,.markdown,.txt,.wmap"
              data-testid="restore-file-input"
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onDropRestoreLocalFiles(e.target.files);
                  e.target.value = "";
                }
              }}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              data-testid="restore-folder-input"
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onDropRestoreLocalFiles(e.target.files, true);
                  e.target.value = "";
                }
              }}
            />
            <div
              className={`dropzone ${restoreDocs.length === 0 ? "dropzone-empty" : ""} ${
                isDraggingFile ? "drag-over" : ""
              }`}
              data-testid="restore-dropzone"
              data-drop-style={dropEffectStyle}
              onClick={() => {
                if ("__TAURI_INTERNALS__" in window) {
                  onAddRestoreFiles();
                } else {
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!("__TAURI_INTERNALS__" in window) && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                  onDropRestoreLocalFiles(e.dataTransfer.files, false, {
                    x: e.clientX,
                    y: e.clientY,
                  });
                }
              }}
            >
              {isDraggingFile
                ? "松开即可导入 AI 返回稿或还原钥匙 (.wmap)"
                : "拖入 AI 返回稿或文件夹（Word / Excel / PPT / .csv / .md / .txt，自动匹配钥匙，也可一并选入 .wmap）"}
            </div>
            <div className="queue-top-actions">
              <button
                type="button"
                className="btn btn-sm"
                data-testid="restore-import-files-btn"
                title="选择 AI 返回稿（可同时多选 .wmap 还原钥匙一起载入）"
                onClick={() => {
                  if ("__TAURI_INTERNALS__" in window) {
                    onAddRestoreFiles();
                  } else {
                    fileInputRef.current?.click();
                  }
                }}
              >
                导入文件
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="restore-import-folder-btn"
                title="选择整个文件夹批量导入（Windows 选文件夹时列表不显示文件，进入目录直接点「选择文件夹」即可）"
                onClick={() => {
                  if ("__TAURI_INTERNALS__" in window) {
                    onAddRestoreFolder();
                  } else {
                    folderInputRef.current?.click();
                  }
                }}
              >
                导入文件夹
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="restore-add-blank-btn"
                onClick={() => onAddBlankRestoreDoc("")}
              >
                + 粘贴
              </button>
            </div>
            {restoreDocs.length === 0 && (
              <div className="queue-empty-actions" data-testid="restore-empty-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  data-testid="restore-load-demo-btn"
                  onClick={onLoadDemo}
                >
                  加载演示稿
                </button>
              </div>
            )}
            {loadProgress && !loadProgress.done && (
              <div className="batch-load-progress" data-testid="restore-load-progress" role="status">
                <div className="batch-load-progress-row">
                  <span className="batch-load-progress-text">
                    正在导入 {loadProgress.current}/{Math.max(loadProgress.total, 1)}
                    {loadProgress.fileName ? `：${loadProgress.fileName}` : ""}
                  </span>
                  {onCancelLoadFiles && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost batch-load-cancel-btn"
                      data-testid="restore-load-cancel-btn"
                      onClick={onCancelLoadFiles}
                    >
                      取消
                    </button>
                  )}
                </div>
                <div className="batch-load-progress-track">
                  <div
                    className="batch-load-progress-fill"
                    style={{
                      width: `${
                        loadProgress.total > 0
                          ? Math.max(8, Math.min(100, Math.round((loadProgress.current / loadProgress.total) * 100)))
                          : 20
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}
            <div className="queue-list">
              {restoreDocs.map((doc) => {
                const res = restoreResultsMap[doc.id];
                const label = restoreDocLabel(res, hasKey);
                const namePreview = computeRestoredFilenamePreview(doc.name, doc.ext, res ? mappings : []);
                const showFidelity =
                  Boolean(doc.sourcePath && isOfficeExt(doc.ext)) || Boolean(doc.originalOfficeSnapshot);
                const fidelityBadge = showFidelity
                  ? formatFidelityBadgeInfo(resolveDocFormatFidelity(doc), doc.ext)
                  : null;
                return (
                  <div
                    key={doc.id}
                    className={`queue-item ${doc.id === activeRestoreId ? "active" : ""}`}
                    onClick={() => onSelectRestoreDoc(doc.id)}
                  >
                    <div className="queue-item-main">
                      <div className="queue-item-name" title={doc.name}>
                        {doc.name}
                      </div>
                      {namePreview.restored && (
                        <div
                          className="queue-item-restore-name"
                          data-testid={`restore-filename-preview-${doc.id}`}
                          title={`导出将还原为：${namePreview.outputName}`}
                        >
                          还原为：{namePreview.outputName}
                        </div>
                      )}
                      <div className="queue-item-sub">
                        <span className={`ext-badge ext-${doc.ext}`}>{doc.ext}</span>
                        {hasKey && !!res?.exactCount && <span className="nowrap">还原 {res.exactCount} 处</span>}
                        {fidelityBadge && (
                          <span
                            className={`fidelity-badge fidelity-${fidelityBadge.tone}`}
                            data-testid={`restore-fidelity-badge-${doc.id}`}
                            title={fidelityBadge.title}
                          >
                            {fidelityBadge.label}
                          </span>
                        )}
                        {res && res.fuzzyCount > 0 && (
                          <span className="pill-fuzzy">{res.fuzzyCount} 疑似</span>
                        )}
                        {res && res.unmatchedCount > 0 && (
                          <span className="pill-unmatched">{res.unmatchedCount} 未匹配</span>
                        )}
                        {label && (
                          <span className={label.ok ? "pill-ok" : "pill-neutral"}>{label.text}</span>
                        )}
                      </div>
                    </div>
                    <button
                      className="queue-remove"
                      title="移出待还原队列"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveRestoreDoc(doc.id);
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="queue-footer-stack">
            {status.kind === "done" && restoreDocs.length > 1 && (
              <span className="pane-meta">整批 {restoreDocs.length} 份 · 已还原 {restoreDocs.reduce((n,d) => n + restoreResultsMap[d.id].exactCount, 0)} 处</span>
            )}
            <RestoreKeyTools batch={batch} onSave={onExportKey} />
            {officeRestoreCount > 0 && (
              <div className="restore-format-summary" data-testid="restore-format-summary">
                {degradedOfficeRestoreCount > 0 ? (
                  <>
                    <span className="fidelity-badge fidelity-warn">老版文件</span>
                    <span>{degradedOfficeRestoreCount} 份会存成新格式，排版可能有变化</span>
                  </>
                ) : (
                  <>
                    <span className="fidelity-badge fidelity-exact">原格式保真</span>
                    <span>{officeRestoreCount} 份 Office 稿将按原 XML 保留表格与排版导出</span>
                  </>
                )}
              </div>
            )}
            {exportingRestored && (
              <div className="batch-load-progress" data-testid="restore-export-progress" role="status">
                <div className="batch-load-progress-row">
                  <span className="batch-load-progress-text">
                    {exportCancelling
                      ? "正在取消并清理临时文件…"
                      : exportProgress && exportProgress.total > 0
                      ? `正在导出 ${exportProgress.current}/${exportProgress.total}${
                          exportProgress.fileName ? `：${exportProgress.fileName}` : ""
                        }`
                      : `正在导出 ${restoreDocs.length} 份还原终稿…`}
                  </span>
                  {onCancelExport && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost batch-load-cancel-btn"
                      data-testid="restore-export-cancel-btn"
                      disabled={exportCancelling}
                      onClick={onCancelExport}
                    >
                      取消
                    </button>
                  )}
                </div>
                <div className="batch-load-progress-track">
                  <div
                    className="batch-load-progress-fill"
                    style={{
                      width: `${
                        exportProgress && exportProgress.total > 0
                          ? Math.max(
                              10,
                              Math.min(100, Math.round((exportProgress.current / exportProgress.total) * 100))
                            )
                          : 24
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}
            {!batch.canExport && batch.exportBlockedReason && restoreDocs.length > 0 && (
              <span className="pane-meta" data-testid="restore-export-blocked-reason" title={batch.exportBlockedReason}>
                {batch.exportBlockedReason}
              </span>
            )}
            <button
              className="btn btn-primary"
              data-tour="restore-export"
              data-testid="restore-batch-export-btn"
              title={!batch.canExport && batch.exportBlockedReason ? batch.exportBlockedReason : undefined}
              disabled={exportingRestored || !batch.canExport}
              onClick={onBatchRestoreExport}
            >
              {exportingRestored
                ? exportCancelling
                  ? "正在取消…"
                  : "导出还原终稿中…"
                : restoreDocs.length <= 1
                ? "导出还原终稿"
                : `批量导出还原终稿 (${restoreDocs.length} 份)`}
            </button>
          </div>
        </aside>

        {isEmptyQueue ? (
          <section
            className={`pane empty-workspace-pane${isDraggingFile ? " drag-over" : ""}`}
            data-testid="restore-empty-workspace-pane"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (
                !("__TAURI_INTERNALS__" in window) &&
                e.dataTransfer.files &&
                e.dataTransfer.files.length > 0
              ) {
                onDropRestoreLocalFiles(e.dataTransfer.files, false, {
                  x: e.clientX,
                  y: e.clientY,
                });
              }
            }}
          >
            <div className="empty-workspace-stage">
              <div
                className="empty-workspace-box"
                data-testid="restore-empty-workspace-box"
              >
                <div className="empty-workspace-icon" aria-hidden="true">
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <path d="M9 15l2 2 4-4" />
                  </svg>
                </div>
                <div className="empty-workspace-title">
                  {isDraggingFile ? "松开即可导入 AI 返回稿" : "拖入 AI 返回稿即可开始还原"}
                </div>
                <p className="empty-workspace-desc">
                  支持 Word、Excel、PPT、WPS、PDF 与纯文本
                  <br />
                  放入文件后自动匹配本机钥匙，也可直接粘贴文本
                </p>
                <div className="empty-workspace-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid="restore-empty-add-files-btn"
                    onClick={() => {
                      if ("__TAURI_INTERNALS__" in window) {
                        onAddRestoreFiles();
                      } else {
                        fileInputRef.current?.click();
                      }
                    }}
                  >
                    选择返回稿
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="restore-empty-paste-btn"
                    onClick={() => {
                      if (onPasteRestoreFromClipboard) {
                        onPasteRestoreFromClipboard();
                      } else {
                        onAddBlankRestoreDoc("");
                      }
                    }}
                  >
                    粘贴文本
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-testid="restore-empty-load-demo-btn"
                    onClick={onLoadDemo}
                  >
                    加载演示稿
                  </button>
                </div>
              </div>
            </div>
          </section>
        ) : (
          <>
        <section className="pane">
          <div className="pane-header">
            <span className="pane-title">
              AI 返回稿 · {activeDoc ? activeDoc.name : "可直接粘贴文本"}
            </span>
            <span className="pane-meta">
              {isReadOnlyOffice ? "原格式只读 · 导出保留表格与排版" : "支持粘贴或拖入还原"}
            </span>
          </div>
          {activeDoc && isReadOnlyOffice && (() => {
            const fidelity = resolveDocFormatFidelity(activeDoc);
            const badge = formatFidelityBadgeInfo(fidelity, activeDoc.ext);
            const showDiagTrigger = Boolean(
              activeDoc.conversionDiag || isLegacyOfficeExt(activeDoc.ext)
            );
            const barToneClass =
              fidelity === "converted_full"
                ? "is-com-exact"
                : fidelity === "structured_builtin"
                ? "is-struct-rebuilt"
                : fidelity === "degraded_table_only"
                ? "is-degraded-legacy"
                : "";
            const barText =
              isLegacyOfficeExt(activeDoc.ext)
                ? legacyBarText(activeDoc.ext, fidelity, activeDoc.conversionDiag?.converter)
                : activeDoc.warning ??
                  "原格式文件默认只读，导出还原终稿时按原 XML 保留表格与排版回填原词（如需手改文本请先转为纯文本副本）";
            return (
              <>
                <div
                  className={`office-readonly-bar ${barToneClass}`}
                  data-testid="restore-office-readonly-bar"
                >
                  <span className="office-readonly-bar-main">
                    <span
                      className={`fidelity-badge fidelity-${badge.tone}`}
                      data-testid="restore-active-fidelity-badge"
                      title={badge.title}
                    >
                      {badge.label}
                    </span>
                    <span className="office-readonly-bar-text" title={activeDoc.warning ?? barText}>
                      {barText}
                    </span>
                    {showDiagTrigger && (
                      <button
                        type="button"
                        className="conversion-diag-trigger"
                        data-testid="restore-conversion-diag-toggle-btn"
                        aria-expanded={conversionDiagOpen}
                        onClick={() => setConversionDiagOpen((v) => !v)}
                      >
                        详情
                      </button>
                    )}
                  </span>
                  {onConvertRestoreOfficeToPlainText && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="restore-convert-office-to-text-btn"
                      title="仅当必须手改文本时使用；转换后将导出为 .txt（可随时恢复原格式）"
                      onClick={() => setPendingPlainTextDocId(activeDoc.id)}
                    >
                      转为纯文本副本编辑
                    </button>
                  )}
                </div>
                {showDiagTrigger && (
                  <ConversionDiagPopover
                    open={conversionDiagOpen}
                    ext={activeDoc.ext}
                    fidelity={fidelity}
                    diag={activeDoc.conversionDiag}
                    sourcePath={activeDoc.sourcePath}
                    onOpenSourceFile={onOpenSourceFile}
                    onRevealSourceFile={onRevealSourceFile}
                    onClose={() => setConversionDiagOpen(false)}
                  />
                )}
              </>
            );
          })()}
          {activeDoc && !isReadOnlyOffice && activeDoc.originalOfficeSnapshot && (
            <div
              className="office-readonly-bar is-plaintext-converted"
              data-testid="restore-office-converted-plaintext-bar"
            >
              <span className="office-readonly-bar-main">
                <span className="fidelity-badge fidelity-plain">已转纯文本 (.txt)</span>
                <span>
                  当前为纯文本可编辑副本，导出还原稿将为 .txt 且不保留原 .{activeDoc.originalOfficeSnapshot.ext} 表格与排版。
                </span>
              </span>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="restore-office-format-btn"
                onClick={() => onRestoreRestoreOfficeFormat?.(activeDoc.id)}
              >
                恢复原格式 (.{activeDoc.originalOfficeSnapshot.ext})
              </button>
            </div>
          )}
          <div className="pane-body">
            {showMidBackdrop && activeRes && (
              <RestoreSourceBackdrop
                innerRef={backdropRef}
                aiText={aiText}
                segments={activeRes.segments}
                readOnly={isReadOnlyOffice}
                highlightRestored={highlightRestored}
                selectedSegIdx={focusedSegIdx}
              />
            )}
            <textarea
              ref={aiTextareaRef}
              className={`editor-textarea ${isReadOnlyOffice ? "readonly" : ""} ${
                showMidBackdrop ? "over-backdrop" : ""
              }`}
              data-testid="restore-ai-textarea"
              placeholder="直接粘贴外部 AI 修改后的文本（空队列时粘贴将自动新建待还原稿），或在左侧拖入 AI 返回文档..."
              value={aiText}
              readOnly={isReadOnlyOffice}
              onClick={handleMiddleClick}
              onChange={(e) => {
                if (activeDoc) {
                  if (!isReadOnlyOffice) {
                    onUpdateAiText(activeDoc.id, e.target.value);
                  }
                } else if (e.target.value.length > 0) {
                  onAddBlankRestoreDoc(e.target.value);
                }
              }}
            />
          </div>
        </section>

        <section className="pane" data-tour="restore-result">
          <div className="pane-header">
            <span className="pane-title">
              还原终稿
              {activeRes?.syntheticMode && (
                <span className="restore-synthetic-pill" data-testid="restore-synthetic-badge">
                  仿真还原模式
                </span>
              )}
            </span>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={highlightRestored}
                onChange={(e) => onToggleHighlightRestored(e.target.checked)}
              />
              <span>高亮原词</span>
            </label>
          </div>
          {activeFuzzyItems.length > 0 && (
            <div className="restore-fuzzy-summary" data-testid="restore-fuzzy-summary">
              <div className="restore-fuzzy-summary-head">
                <span>AI 改写智能识别（{activeFuzzyItems.length} 处待确认）</span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-testid="restore-fuzzy-summary-confirm-btn"
                  onClick={onConfirmCurrentFuzzy}
                >
                  确认本份改写
                </button>
              </div>
              <div className="restore-fuzzy-chips">
                {activeFuzzyItems.slice(0, 8).map((item, i) => (
                  <button
                    key={i}
                    type="button"
                    className="restore-fuzzy-chip clickable"
                    data-testid="restore-fuzzy-chip"
                    title="点击定位到正文对应处"
                    onClick={() => focusSegment(item.segIdx, "nav")}
                  >
                    <code>{item.raw}</code>
                    {item.reason && <span className="restore-fuzzy-reason">{item.reason}</span>}
                    <span className="restore-fuzzy-arrow">→</span>
                    <strong>{item.orig}</strong>
                  </button>
                ))}
                {activeFuzzyItems.length > 8 && (
                  <span className="pane-meta">另有 {activeFuzzyItems.length - 8} 处…</span>
                )}
              </div>
            </div>
          )}
          <div
            className="pane-body"
            ref={restoredScrollerRef}
            onClick={() => {
              if (!window.getSelection()?.isCollapsed) return;
              setFocusedSegIdx(null);
            }}
          >
            <div className="preview-surface" ref={restoredSurfaceRef}>
              {activeRes ? (
                activeRes.segments.map((seg, idx) => {
                  if (seg.kind === "plain") {
                    return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
                  }
                  const isFocused = focusedSegIdx === idx;
                  if (seg.kind === "restored") {
                    return highlightRestored ? (
                      <span
                        key={idx}
                        data-seg-idx={idx}
                        className={`tok-restored${isFocused ? " selected" : ""}`}
                        title={`由 ${seg.raw ?? seg.token} 精准还原（点击对照左侧）`}
                        onClick={(e) => {
                          if (!window.getSelection()?.isCollapsed) return;
                          e.stopPropagation();
                          focusSegment(idx, "right");
                        }}
                      >
                        {seg.orig}
                      </span>
                    ) : (
                      <span data-seg-idx={idx} key={idx} className={isFocused ? "restore-focus" : undefined}>{seg.orig}</span>
                    );
                  }
                  if (seg.kind === "fuzzy") {
                    return (
                      <span
                        key={idx}
                        data-seg-idx={idx}
                        className={`tok-fuzzy${isFocused ? " selected" : ""}`}
                        data-testid="restore-tok-fuzzy"
                        title={`${seg.reason ? `[${seg.reason}] ` : ""}疑似原标记 ${seg.expectedToken} → ${seg.orig}，请确认`}
                        onClick={(e) => {
                          if (!window.getSelection()?.isCollapsed) return;
                          e.stopPropagation();
                          focusSegment(idx, "right");
                        }}
                      >
                        {seg.raw}
                      </span>
                    );
                  }
                  return (
                    <span
                      key={idx}
                      data-seg-idx={idx}
                      className={`tok-unmatched${isFocused ? " selected" : ""}`}
                      title={`未在当前映射表中找到 ${seg.raw}，请导入对应的 .wmap 还原钥匙`}
                      onClick={(e) => {
                        if (!window.getSelection()?.isCollapsed) return;
                        e.stopPropagation();
                        focusSegment(idx, "right");
                      }}
                    >
                      {seg.raw}
                    </span>
                  );
                })
              ) : (
                <span style={{ color: "var(--ink-muted)" }}>
                  {batch.lost || batch.conflict ? "核对钥匙后再显示本批结果。" :
                    batch.failed ? "还原失败，请重试。" : aiText ? "正在还原…" : "导入 AI 返回稿后，这里显示还原结果。"}
                </span>
              )}
            </div>
          </div>
          {unrestoredOpen && hasUnrestoredDrawer && activeRes && (
            <div
              ref={unrestoredPopRef}
              className="restore-unrestored-popover"
              data-testid="restore-unrestored-popover"
              role="dialog"
              aria-label="未还原项清单"
            >
              <div className="restore-unrestored-head">
                <div className="restore-unrestored-tabs" role="tablist">
                  {totalUnrestored > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={unrestoredTab === "all"}
                      className={`restore-unrestored-tab${unrestoredTab === "all" ? " active" : ""}`}
                      data-testid="restore-unrestored-tab-all"
                      onClick={() => setUnrestoredTab("all")}
                    >
                      全部 {totalUnrestored}
                    </button>
                  )}
                  {activeRes.fuzzyCount > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={unrestoredTab === "fuzzy"}
                      className={`restore-unrestored-tab${unrestoredTab === "fuzzy" ? " active" : ""}`}
                      data-testid="restore-unrestored-tab-fuzzy"
                      onClick={() => setUnrestoredTab("fuzzy")}
                    >
                      疑似 {activeRes.fuzzyCount}
                    </button>
                  )}
                  {activeRes.unmatchedCount > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={unrestoredTab === "unmatched"}
                      className={`restore-unrestored-tab${unrestoredTab === "unmatched" ? " active" : ""}`}
                      data-testid="restore-unrestored-tab-unmatched"
                      onClick={() => setUnrestoredTab("unmatched")}
                    >
                      未匹配 {activeRes.unmatchedCount}
                    </button>
                  )}
                  {missingItems.length > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={unrestoredTab === "missing"}
                      className={`restore-unrestored-tab${unrestoredTab === "missing" ? " active" : ""}`}
                      data-testid="restore-unrestored-tab-missing"
                      onClick={() => setUnrestoredTab("missing")}
                    >
                      整批钥匙未出现 {missingItems.length} 项
                    </button>
                  )}
                </div>
                <div className="restore-unrestored-actions">
                  {activeRes.fuzzyCount > 0 ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-testid="restore-unrestored-confirm-fuzzy-btn"
                      onClick={onConfirmCurrentFuzzy}
                    >
                      确认本份改写
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-label="关闭清单"
                    onClick={() => setUnrestoredOpen(false)}
                  >
                    ✕
                  </button>
                </div>
              </div>
              <div className="restore-unrestored-list">
                {unrestoredTab === "missing" ? (
                  missingItems.map((orig, i) => (
                    <div key={i} className="restore-unrestored-row is-static">
                      <span className="pill-neutral">钥匙未出现</span>
                      <strong className="restore-unrestored-orig">{orig}</strong>
                      <span className="restore-unrestored-ctx">
                        正文未找到，可能被改写、删除，或在其他稿件里
                      </span>
                    </div>
                  ))
                ) : (
                  unrestoredItems
                    .filter((item) => unrestoredTab === "all" || item.kind === unrestoredTab)
                    .map((item) => (
                      <button
                        key={item.segIdx}
                        type="button"
                        className={`restore-unrestored-row${
                          focusedSegIdx === item.segIdx ? " active" : ""
                        }`}
                        data-testid="restore-unrestored-row"
                        onClick={() => focusSegment(item.segIdx, "nav")}
                      >
                        <span className={item.kind === "fuzzy" ? "pill-fuzzy" : "pill-unmatched"}>
                          {item.kind === "fuzzy" ? "疑似" : "未匹配"}
                        </span>
                        <code className="restore-unrestored-raw">{item.raw}</code>
                        {item.kind === "fuzzy" && item.orig && (
                          <>
                            <span className="restore-fuzzy-arrow">→</span>
                            <strong className="restore-unrestored-orig">{item.orig}</strong>
                          </>
                        )}
                        <span className="restore-unrestored-ctx">{item.context}</span>
                        <span className="restore-unrestored-jump">定位</span>
                      </button>
                    ))
                )}
              </div>
            </div>
          )}
          <div className="pane-footer">
            <div className="restore-legend" data-testid="restore-legend" title={totalUnrestored ? `本份发现 ${totalUnrestored} 处未还原` : undefined}>
              {activeRes && hasKey && <span className="restore-scope">本份</span>}
              {activeRes && hasKey && !highlightRestored && activeRes.exactCount > 0 &&
                <button className="restore-legend-chip" onClick={() => handleStepLegendKind("restored")}>已还原 {activeRes.exactCount}</button>}
              {legend.map((item) => {
                const isActive = activeStepKind === item.kind && stepCursor[item.kind] >= 0;
                const prefix =
                  item.kind === "restored"
                    ? "已还原"
                    : item.kind === "fuzzy"
                    ? "疑似"
                    : "未匹配";
                const label = isActive
                  ? `${prefix} ${Math.min(stepCursor[item.kind] + 1, item.count)}/${item.count}`
                  : item.text;
                const tip =
                  item.kind === "restored"
                    ? `共 ${item.count} 处已还原，点击逐处核对`
                    : item.kind === "fuzzy"
                    ? `共 ${item.count} 处疑似被 AI 改写，点击逐处定位`
                    : `共 ${item.count} 处没有匹配，点击逐处定位`;
                return (
                  <button
                    key={item.kind}
                    type="button"
                    data-testid={`restore-legend-${item.kind}`}
                    className={`restore-legend-chip tok-${item.kind}${isActive ? " active" : ""}`}
                    title={tip}
                    onClick={() => handleStepLegendKind(item.kind)}
                  >
                    {label}
                  </button>
                );
              })}
              {hasKey && activeRes && !totalUnrestored && (
                <span className="restore-scope">
                  {!activeRes.exactCount
                    ? "未命中"
                    : missingItems.length > 0
                    ? `钥匙另有 ${missingItems.length} 项未出现`
                    : activeRes.syntheticMode
                    ? `钥匙 ${mappings.length}/${mappings.length} 项全命中`
                    : "未发现残留标记"}
                </span>
              )}
              {hasUnrestoredDrawer && (
                <button
                  ref={unrestoredBtnRef}
                  type="button"
                  className={`restore-legend-chip restore-unrestored-trigger${
                    unrestoredOpen ? " open" : ""
                  }`}
                  data-testid="restore-unrestored-list-btn"
                  aria-expanded={unrestoredOpen}
                  title="查看全部未还原项（疑似改写、未匹配与钥匙未出现项）"
                  onClick={() => setUnrestoredOpen((v) => !v)}
                >
                  清单 {unrestoredOpen ? "▾" : "▴"}
                </button>
              )}
            </div>
            <div className="pane-footer-actions">
              <button
                className="btn btn-sm"
                disabled={!batch.canCopy}
                onClick={onCopyRestored}
              >
                复制当前终稿
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="restore-save-as-btn"
                title={
                  !batch.canSaveCurrent && batch.exportBlockedReason
                    ? batch.exportBlockedReason
                    : "将当前还原终稿另存到指定位置"
                }
                disabled={exportingRestored || !batch.canSaveCurrent}
                onClick={() => (onSaveCurrentRestored ? onSaveCurrentRestored() : onBatchRestoreExport())}
              >
                另存为…
              </button>
            </div>
          </div>
        </section>
          </>
        )}
      </div>

      {pendingPlainTextDoc && (
        <div
          className="sheet-backdrop"
          onClick={() => setPendingPlainTextDocId(null)}
        >
          <div
            className="sheet confirm-format-sheet"
            data-testid="restore-convert-office-confirm-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-header">
              <span>转为纯文本副本编辑？</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setPendingPlainTextDocId(null)}
              >
                ✕
              </button>
            </div>
            <div className="sheet-body">
              <p className="confirm-format-desc">
                文档 <strong>{pendingPlainTextDoc.name}</strong> 当前为原格式 Office 文档，直接导出将保留原有表格与排版（.{exportExt(pendingPlainTextDoc.ext)}）。
              </p>
              <p className="confirm-format-warn">
                转为纯文本副本后，可以自由编辑左侧内容，但导出格式会变为 <strong>.txt 纯文本</strong>，原有的 Word 表格、字体和样式将不会保留。转换后可随时点击「恢复原格式」撤回。
              </p>
            </div>
            <div className="sheet-footer">
              <button
                type="button"
                className="btn btn-primary"
                data-testid="restore-convert-office-cancel-btn"
                onClick={() => setPendingPlainTextDocId(null)}
              >
                保持原格式（推荐）
              </button>
              <button
                type="button"
                className="btn"
                data-testid="restore-convert-office-confirm-btn"
                onClick={() => {
                  const id = pendingPlainTextDoc.id;
                  setPendingPlainTextDocId(null);
                  onConvertRestoreOfficeToPlainText?.(id);
                }}
              >
                确认转为纯文本 (.txt)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
