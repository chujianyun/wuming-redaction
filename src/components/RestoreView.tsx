import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLinkedScroll } from "../hooks/useLinkedScroll";
import {
  BatchOperationProgress,
  DocRestoreResult,
  DropEffectStyle,
  MappingEntry,
  RestoreDoc,
  WmapCandidate,
  exportExt,
  formatFidelityBadgeInfo,
  isLegacyOfficeExt,
  isOfficeExt,
  resolveDocFormatFidelity,
} from "../types";
import { prefersReducedMotion } from "../utils/dropEffects";
import { ConversionDiagPopover } from "./ConversionDiagPopover";
import { legacyBarText } from "../utils/legacyImportPolicy";
import { computeRestoredFilenamePreview } from "../utils/exportFilename";
import { restorePieces } from "../utils/linkedPieces";
import { RestoreStatus, restoreDocLabel } from "../utils/restoreStatus";

interface RestoreViewProps {
  restoreDocs: RestoreDoc[];
  activeRestoreId: string | null;
  restoreResultsMap: Record<string, DocRestoreResult>;
  status: RestoreStatus;
  mappings?: MappingEntry[];
  globalMappingCount: number;
  highlightRestored: boolean;
  isDraggingFile?: boolean;
  dropEffectStyle?: DropEffectStyle | "none";
  matchedWmaps?: WmapCandidate[];
  activeLoadedWmapPath?: string | null;
  onUnlockMatchedWmap?: (candidate: WmapCandidate) => void;
  onDismissMatchedWmaps?: () => void;
  onSelectRestoreDoc: (id: string) => void;
  onAddRestoreFiles: () => void;
  onAddRestoreFolder: () => void;
  onDropRestoreLocalFiles: (
    files: FileList,
    fromFolder?: boolean,
    dropPoint?: { x: number; y: number }
  ) => void;
  onAddBlankRestoreDoc: (initialText?: string) => void;
  onRemoveRestoreDoc: (id: string) => void;
  onUpdateAiText: (id: string, text: string) => void;
  onConvertRestoreOfficeToPlainText?: (id: string) => void;
  onRestoreRestoreOfficeFormat?: (id: string) => void;
  onConfirmCurrentFuzzy: () => void;
  onConfirmAllFuzzy: () => void;
  onResetDemoDocs: () => void;
  onImportKey: () => void;
  onExportKey: () => void;
  onToggleHighlightRestored: (checked: boolean) => void;
  onCopyRestored: () => void;
  onBatchRestoreExport: () => void;
  onOpenSourceFile?: (path: string) => void;
  onRevealSourceFile?: (path: string) => void;
  loadProgress?: BatchOperationProgress | null;
  onCancelLoadFiles?: () => void;
  exportingRestored?: boolean;
  exportCancelling?: boolean;
  exportProgress?: BatchOperationProgress | null;
  onCancelExport?: () => void;
  restoreRevealTick?: number;
}

export const RestoreView: React.FC<RestoreViewProps> = ({
  restoreDocs,
  activeRestoreId,
  restoreResultsMap,
  status,
  mappings = [],
  globalMappingCount,
  highlightRestored,
  isDraggingFile = false,
  dropEffectStyle = "redact-swipe",
  matchedWmaps = [],
  activeLoadedWmapPath = null,
  onUnlockMatchedWmap,
  onDismissMatchedWmaps,
  onSelectRestoreDoc,
  onAddRestoreFiles,
  onAddRestoreFolder,
  onDropRestoreLocalFiles,
  onAddBlankRestoreDoc,
  onRemoveRestoreDoc,
  onUpdateAiText,
  onConvertRestoreOfficeToPlainText,
  onRestoreRestoreOfficeFormat,
  onConfirmCurrentFuzzy,
  onConfirmAllFuzzy,
  onResetDemoDocs,
  onImportKey,
  onExportKey,
  onToggleHighlightRestored,
  onCopyRestored,
  onBatchRestoreExport,
  onOpenSourceFile,
  onRevealSourceFile,
  loadProgress = null,
  onCancelLoadFiles,
  exportingRestored = false,
  exportCancelling = false,
  exportProgress = null,
  onCancelExport,
  restoreRevealTick = 0,
}) => {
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
  const prevExactCountRef = useRef<{ docId: string | null; exactCount: number }>({
    docId: null,
    exactCount: 0,
  });
  const lastRevealTickRef = useRef<number>(restoreRevealTick);
  const [revealPulse, setRevealPulse] = useState(0);

  // Trigger lightweight reveal when restored terms increase on the active doc or on explicit reveal tick.
  useEffect(() => {
    const exactCount = activeRes?.exactCount ?? 0;
    const prev = prevExactCountRef.current;
    const sameDoc = prev.docId === activeRestoreId;
    const grew = sameDoc && exactCount > prev.exactCount;
    const externalTick = restoreRevealTick !== lastRevealTickRef.current;
    prevExactCountRef.current = { docId: activeRestoreId, exactCount };
    lastRevealTickRef.current = restoreRevealTick;
    if ((grew || externalTick) && exactCount > 0) {
      setRevealPulse((v) => v + 1);
    }
  }, [activeRestoreId, activeRes?.exactCount, restoreRevealTick]);

  // Animate ONLY currently visible restored nodes inside viewport (capped to keep long docs 60fps).
  useLayoutEffect(() => {
    if (revealPulse === 0 || !highlightRestored || prefersReducedMotion()) return;
    const scroller = restoredScrollerRef.current;
    const surface = restoredSurfaceRef.current;
    if (!scroller || !surface) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const nodes = surface.querySelectorAll<HTMLElement>(".tok-restored");
    const animated: HTMLElement[] = [];
    const MAX_REVEAL_NODES = 48;
    for (let i = 0; i < nodes.length && animated.length < MAX_REVEAL_NODES; i += 1) {
      const el = nodes[i];
      const rect = el.getBoundingClientRect();
      if (rect.bottom < scrollerRect.top || rect.top > scrollerRect.bottom) continue;
      const delayMs = Math.min(55, animated.length * 6);
      el.style.setProperty("--reveal-delay", `${delayMs}ms`);
      el.classList.remove("tok-restored-reveal");
      // Force reflow only on first batch element would stall; queue class add on next frame instead.
      animated.push(el);
    }
    if (animated.length === 0) return;
    const raf = window.requestAnimationFrame(() => {
      for (const el of animated) {
        el.classList.add("tok-restored-reveal");
      }
    });
    const timer = window.setTimeout(() => {
      for (const el of animated) {
        el.classList.remove("tok-restored-reveal");
        el.style.removeProperty("--reveal-delay");
      }
    }, 340);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [revealPulse, highlightRestored]);

  const aiText = activeDoc?.aiText ?? "";
  const linkedPieces = useMemo(
    () => (activeRes ? restorePieces(activeRes.segments, aiText) : null),
    // Highlighting pads each keyword and can re-wrap lines, so positions must be measured again.
    [activeRes, aiText, highlightRestored]
  );
  useLinkedScroll({
    textareaRef: aiTextareaRef,
    scrollerRef: restoredScrollerRef,
    surfaceRef: restoredSurfaceRef,
    pieces: linkedPieces,
    docKey: activeRestoreId,
  });

  const activeFuzzyItems = useMemo(() => {
    if (!activeRes) return [];
    return activeRes.segments.filter(
      (s): s is Extract<typeof s, { kind: "fuzzy" }> => s.kind === "fuzzy"
    );
  }, [activeRes]);
  const missingTitle =
    status.missing.length > 0
      ? `没找到：${status.missing.slice(0, 10).join("、")}${status.missing.length > 10 ? " 等" : ""}`
      : undefined;

  return (
    <div className="main-area">
      <div className={`gate-bar ${status.tone}`} data-testid="restore-status">
        <span title={missingTitle}>{status.text}</span>
        <div className="gate-actions">
          {status.kind === "fuzzy" && (
            <>
              {activeRes && activeRes.fuzzyCount > 0 && (
                <button className="btn btn-sm" onClick={onConfirmCurrentFuzzy}>
                  确认当前文档疑似项
                </button>
              )}
              <button className="btn btn-sm btn-primary" onClick={onConfirmAllFuzzy}>
                全部文档一键确认
              </button>
            </>
          )}
          {["no_key", "no_key_marks", "unmatched", "wrong_key"].includes(status.kind) && (
            <button
              className={`btn btn-sm ${status.tone === "warn" ? "btn-primary" : ""}`}
              onClick={onImportKey}
            >
              导入钥匙
            </button>
          )}
          {globalMappingCount > 0 && status.kind !== "wrong_key" && (
            <button
              className="btn btn-sm"
              onClick={onExportKey}
              title="批量导出脱敏稿时已自动附带还原钥匙；仅在剪贴板脱敏或需要单独备份时使用"
            >
              单独备份还原钥匙 (.wmap)
            </button>
          )}
        </div>
      </div>

      {matchedWmaps.length > 0 && matchedWmaps[0].path !== activeLoadedWmapPath && (
        <div className="wmap-match-bar" data-testid="restore-auto-wmap-bar">
          <div className="wmap-match-info">
            <span className="wmap-match-badge">
              {matchedWmaps[0].isStrongMatch ? "自动匹配钥匙" : "候选钥匙"}
            </span>
            <span className="wmap-match-text" title={matchedWmaps[0].path}>
              {matchedWmaps[0].fileName}
              <span className="wmap-match-meta">
                （{matchedWmaps[0].relationLabel}
                {matchedWmaps[0].totalDocTokens > 0
                  ? ` · 命中 ${matchedWmaps[0].matchedTokens}/${matchedWmaps[0].totalDocTokens} 处标记`
                  : ""}
                ）
              </span>
            </span>
          </div>
          <div className="wmap-match-actions">
            {matchedWmaps.slice(0, 3).map((cand, idx) => (
              <button
                key={cand.path}
                type="button"
                className={`btn btn-sm ${idx === 0 ? "btn-primary" : ""}`}
                data-testid={idx === 0 ? "restore-auto-wmap-unlock-btn" : `restore-auto-wmap-alt-${idx}`}
                title={cand.path}
                onClick={() => onUnlockMatchedWmap?.(cand)}
              >
                {idx === 0
                  ? "输入口令载入"
                  : `${cand.relationLabel}${
                      cand.totalDocTokens > 0 ? ` (${cand.matchedTokens}/${cand.totalDocTokens})` : ""
                    }`}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              data-testid="restore-auto-wmap-dismiss-btn"
              onClick={() => onDismissMatchedWmaps?.()}
            >
              忽略
            </button>
          </div>
        </div>
      )}

      <div className="batch-shell">
        <aside className="pane queue-pane" data-tour="restore-queue">
          <div className="pane-header">
            <span className="pane-title">待还原队列 ({restoreDocs.length})</span>
            <div className="queue-header-actions">
              <button
                className="btn btn-sm"
                data-testid="restore-import-key-btn"
                onClick={onImportKey}
              >
                导入钥匙
              </button>
            </div>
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
                  onClick={onResetDemoDocs}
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
                const label = restoreDocLabel(res, globalMappingCount > 0);
                const namePreview = computeRestoredFilenamePreview(doc.name, doc.ext, mappings);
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
                        <span className="nowrap">还原 {res?.exactCount ?? 0} 处</span>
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
            <span className="pane-meta" title={activeLoadedWmapPath ?? undefined}>
              {activeLoadedWmapPath
                ? `已载入钥匙：${activeLoadedWmapPath.split(/[\\/]/).pop()}（${globalMappingCount} 条）`
                : globalMappingCount > 0
                  ? `使用本次脱敏的对照表（${globalMappingCount} 条）`
                  : "还没载入钥匙"}
            </span>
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
            <button
              className="btn btn-primary"
              data-tour="restore-export"
              data-testid="restore-batch-export-btn"
              disabled={restoreDocs.length === 0 || exportingRestored}
              onClick={onBatchRestoreExport}
            >
              {exportingRestored
                ? exportCancelling
                  ? "正在取消…"
                  : "导出还原终稿中…"
                : `批量导出还原终稿 (${restoreDocs.length} 份)`}
            </button>
          </div>
        </aside>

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
            <textarea
              ref={aiTextareaRef}
              className={`editor-textarea ${isReadOnlyOffice ? "readonly" : ""}`}
              data-testid="restore-ai-textarea"
              placeholder="直接粘贴外部 AI 修改后的文本（空队列时粘贴将自动新建待还原稿），或在左侧拖入 AI 返回文档..."
              value={aiText}
              readOnly={isReadOnlyOffice}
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
          <div className="pane-footer">
            <span className="pane-meta">尝试把任意 〔企01〕 改成 [企01] 查看自动召回</span>
            <button className="btn btn-sm" onClick={onResetDemoDocs}>
              重置演示稿
            </button>
          </div>
        </section>

        <section className="pane" data-tour="restore-result">
          <div className="pane-header">
            <span className="pane-title">
              还原终稿（绿色为已回填原词）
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
                  <span key={i} className="restore-fuzzy-chip" data-testid="restore-fuzzy-chip">
                    <code>{item.raw}</code>
                    {item.reason && <span className="restore-fuzzy-reason">{item.reason}</span>}
                    <span className="restore-fuzzy-arrow">→</span>
                    <strong>{item.orig}</strong>
                  </span>
                ))}
                {activeFuzzyItems.length > 8 && (
                  <span className="pane-meta">另有 {activeFuzzyItems.length - 8} 处…</span>
                )}
              </div>
            </div>
          )}
          <div className="pane-body" ref={restoredScrollerRef}>
            <div className="preview-surface" ref={restoredSurfaceRef}>
              {activeRes ? (
                activeRes.segments.map((seg, idx) => {
                  if (seg.kind === "plain") {
                    return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
                  }
                  if (seg.kind === "restored") {
                    return highlightRestored ? (
                      <span
                        key={idx}
                        className="tok-restored"
                        title={`由 ${seg.token} 精准还原`}
                      >
                        {seg.orig}
                      </span>
                    ) : (
                      <React.Fragment key={idx}>{seg.orig}</React.Fragment>
                    );
                  }
                  if (seg.kind === "fuzzy") {
                    return (
                      <span
                        key={idx}
                        className="tok-fuzzy"
                        data-testid="restore-tok-fuzzy"
                        title={`${seg.reason ? `[${seg.reason}] ` : ""}疑似原标记 ${seg.expectedToken} → ${seg.orig}，请确认`}
                      >
                        {seg.raw}
                      </span>
                    );
                  }
                  return (
                    <span
                      key={idx}
                      className="tok-unmatched"
                      title={`未在当前映射表中找到 ${seg.raw}，请导入对应的 .wmap 还原钥匙`}
                    >
                      {seg.raw}
                    </span>
                  );
                })
              ) : (
                <span style={{ color: "var(--ink-muted)" }}>请先在「批量脱敏」中处理文档或导入 .wmap 钥匙。</span>
              )}
            </div>
          </div>
          <div className="pane-footer">
            <div style={{ display: "flex", gap: 10, fontSize: 12.5 }}>
              <span className="tok-restored">已精准还原</span>
              <span className="tok-fuzzy">疑似被 AI 改写</span>
              {(activeRes?.unmatchedCount ?? 0) > 0 && <span className="tok-unmatched">未匹配标记</span>}
            </div>
            <button
              className="btn btn-sm btn-primary"
              disabled={!activeRes}
              onClick={onCopyRestored}
            >
              复制当前终稿
            </button>
          </div>
        </section>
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
