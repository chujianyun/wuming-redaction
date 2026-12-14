import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActiveModelBackendInfo,
  CATEGORY_CODE,
  DiscoveredTerm,
  DocRedactionResult,
  EntityCategory,
  ExecutionProviderKind,
  MappingEntry,
  MatchSource,
  OfflineModelInfo,
  QueueDoc,
  RedactionProfileSummary,
  RuleConfig,
} from "../types";
import { ProfileSwitcher } from "./ProfileSwitcher";
import { useLinkedScroll } from "../hooks/useLinkedScroll";
import { validatePreviewSelectionText } from "../utils/dictUpsert";
import { redactionPieces } from "../utils/linkedPieces";

function formatProviderName(kind: ExecutionProviderKind): string {
  switch (kind) {
    case "coreml":
      return "CoreML";
    case "metal":
      return "Metal";
    case "directml":
      return "DirectML";
    case "cuda":
      return "CUDA";
    default:
      return "CPU";
  }
}

interface RedactViewProps {
  docs: QueueDoc[];
  activeDocId: string | null;
  resultsMap: Record<string, DocRedactionResult>;
  rules: RuleConfig;
  offlineModelEnabled: boolean;
  models: OfflineModelInfo[];
  activeInferenceBackends: ActiveModelBackendInfo[];
  modelWarnings: string[];
  dismissedSecrets: Record<string, boolean>;
  selectedMapping: MappingEntry | null;
  discoveredTerms: DiscoveredTerm[];
  autoAddModelTerms: boolean;
  appendGuardPrompt: boolean;
  isDraggingFile?: boolean;
  profiles: RedactionProfileSummary[];
  activeProfileId: string;
  onSelectProfile: (profileId: string) => void;
  onOpenCreateProfile: () => void;
  onOpenManageProfile: () => void;
  onToggleRule: (key: "orgPerson" | "contact" | "amount" | "date" | "tech" | "sharedMapping") => void;
  onOpenModelSettings: () => void;
  onSelectDoc: (id: string) => void;
  onToggleDocSelected: (id: string) => void;
  onToggleSelectAll: () => void;
  onAddBlankDoc: () => void;
  onPasteQuickRedact: () => void;
  onLoadSampleDocs: () => void;
  onAddFiles: () => void;
  onDropLocalFiles: (files: FileList) => void;
  onRemoveDoc: (id: string) => void;
  onClearQueue: () => void;
  onUpdateDocContent: (id: string, content: string) => void;
  onConvertOfficeToPlainText: (id: string) => void;
  onDismissSecret: (id: string) => void;
  onSelectToken: (entry: MappingEntry | null) => void;
  onAddToWhitelist: (term: string) => void;
  onSaveModelTermToDict: (term: string, catCode: string) => void;
  onQuickAddSelectionTerm: (term: string, catCode: string) => void;
  onQuickSessionRedactTerm: (term: string) => void;
  onOpenDiscoverSheet: () => void;
  onAddAllDiscovered: () => void;
  onToggleAppendGuard: (checked: boolean) => void;
  onCopyOriginal: () => void;
  onCopyRedacted: () => void;
  onOpenBatchExport: () => void;
}

const SOURCE_LABEL: Record<string, string> = {
  dict: "自定义词库",
  regex: "确定性正则",
  model: "本地模型建议",
};

const QUICK_DICT_CATS: Array<{ code: string; label: string; title: string }> = [
  { code: "企", label: "单位", title: "单位 / 企业" },
  { code: "人", label: "人名", title: "人名" },
  { code: "项", label: "项目", title: "项目 / 产品" },
  { code: "词", label: "专词", title: "专有词 / 代号" },
];

const MORE_DICT_CATS: Array<{ code: string; label: string }> = [
  { code: "址", label: "地址" },
  { code: "日", label: "日期" },
  { code: "文", label: "公文文号" },
  { code: "密", label: "密钥/密级" },
  { code: "号", label: "电话号码" },
  { code: "证", label: "证件号" },
  { code: "卡", label: "银行卡号" },
  { code: "码", label: "信用代码" },
  { code: "邮", label: "邮箱" },
  { code: "金", label: "金额" },
  { code: "网", label: "内网IP" },
  { code: "域", label: "域名" },
];

interface SelectionPopoverState {
  term: string;
  left: number;
  top: number;
  placement: "above" | "below";
}

function defaultDictCodeForCategory(category: EntityCategory): string {
  return CATEGORY_CODE[category] ?? "词";
}

export const RedactView: React.FC<RedactViewProps> = ({
  docs,
  activeDocId,
  resultsMap,
  rules,
  offlineModelEnabled,
  models,
  activeInferenceBackends,
  modelWarnings,
  dismissedSecrets,
  selectedMapping,
  discoveredTerms,
  autoAddModelTerms,
  appendGuardPrompt,
  isDraggingFile = false,
  profiles,
  activeProfileId,
  onSelectProfile,
  onOpenCreateProfile,
  onOpenManageProfile,
  onToggleRule,
  onOpenModelSettings,
  onSelectDoc,
  onToggleDocSelected,
  onToggleSelectAll,
  onAddBlankDoc,
  onPasteQuickRedact,
  onLoadSampleDocs,
  onAddFiles,
  onDropLocalFiles,
  onRemoveDoc,
  onClearQueue,
  onUpdateDocContent,
  onConvertOfficeToPlainText,
  onDismissSecret,
  onSelectToken,
  onAddToWhitelist,
  onSaveModelTermToDict,
  onQuickAddSelectionTerm,
  onQuickSessionRedactTerm,
  onOpenDiscoverSheet,
  onAddAllDiscovered,
  onToggleAppendGuard,
  onCopyOriginal,
  onCopyRedacted,
  onOpenBatchExport,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewPaneRef = useRef<HTMLElement>(null);
  const previewSurfaceRef = useRef<HTMLDivElement>(null);
  const previewScrollerRef = useRef<HTMLDivElement>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [sourceFilter, setSourceFilter] = useState<MatchSource | null>(null);
  const [selectionPopover, setSelectionPopover] = useState<SelectionPopoverState | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [inspectorCatCode, setInspectorCatCode] = useState<string>("人");
  const [lowConfCursor, setLowConfCursor] = useState<number>(-1);

  const activeDoc = docs.find((d) => d.id === activeDocId) ?? null;
  const activeRes = activeDoc ? resultsMap[activeDoc.id] : undefined;
  const isReadOnlyOffice = Boolean(
    activeDoc?.sourcePath && (activeDoc.ext === "docx" || activeDoc.ext === "xlsx")
  );
  const selectedCount = docs.filter((d) => d.selected).length;
  const enabledModels = models.filter((m) => m.installed && m.enabled && m.engineReady);

  const linkedPieces = useMemo(
    () => (activeRes ? redactionPieces(activeRes.segments) : null),
    [activeRes]
  );
  useLinkedScroll({
    textareaRef: sourceTextareaRef,
    scrollerRef: previewScrollerRef,
    surfaceRef: previewSurfaceRef,
    pieces: linkedPieces,
    docKey: activeDocId,
  });

  const closeSelectionPopover = useCallback(() => {
    setSelectionPopover(null);
    setMoreMenuOpen(false);
  }, []);

  useEffect(() => {
    closeSelectionPopover();
    setSourceFilter(null);
    setLowConfCursor(-1);
  }, [activeDocId, closeSelectionPopover]);

  useEffect(() => {
    if (selectedMapping) {
      closeSelectionPopover();
      setInspectorCatCode(defaultDictCodeForCategory(selectedMapping.category));
    }
  }, [selectedMapping, closeSelectionPopover]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeSelectionPopover();
      }
    };
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        closeSelectionPopover();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [closeSelectionPopover]);

  const sourceCounts = (() => {
    if (activeRes?.layerStats) {
      return {
        dict: activeRes.layerStats.dictCount,
        regex: activeRes.layerStats.regexCount,
        model: activeRes.layerStats.modelCount,
      };
    }
    const counts = { dict: 0, regex: 0, model: 0 };
    if (!activeRes) return counts;
    for (const m of activeRes.mappings) {
      counts[m.source] += 1;
    }
    return counts;
  })();

  const lowConfidenceTokens = (() => {
    if (!activeRes) return [] as Array<{ segIdx: number; entry: MappingEntry }>;
    const list: Array<{ segIdx: number; entry: MappingEntry }> = [];
    activeRes.segments.forEach((seg, idx) => {
      if (
        seg.kind === "token" &&
        seg.source === "model" &&
        typeof seg.confidence === "number" &&
        seg.confidence < 0.85
      ) {
        list.push({
          segIdx: idx,
          entry: {
            token: seg.token,
            orig: seg.orig,
            category: seg.category,
            source: seg.source,
            confidence: seg.confidence,
          },
        });
      }
    });
    return list;
  })();

  const jumpToLowConfidence = useCallback(
    (delta: 1 | -1) => {
      if (lowConfidenceTokens.length === 0) return;
      const nextIdx =
        lowConfCursor < 0
          ? delta > 0
            ? 0
            : lowConfidenceTokens.length - 1
          : (lowConfCursor + delta + lowConfidenceTokens.length) % lowConfidenceTokens.length;
      setLowConfCursor(nextIdx);
      const target = lowConfidenceTokens[nextIdx];
      onSelectToken(target.entry);
      const el = previewSurfaceRef.current?.querySelector(
        `[data-seg-idx="${target.segIdx}"]`
      );
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    },
    [lowConfCursor, lowConfidenceTokens, onSelectToken]
  );

  useEffect(() => {
    if (lowConfidenceTokens.length === 0) return;
    const onArrowKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      jumpToLowConfidence(e.key === "ArrowDown" ? 1 : -1);
    };
    window.addEventListener("keydown", onArrowKey);
    return () => window.removeEventListener("keydown", onArrowKey);
  }, [jumpToLowConfidence, lowConfidenceTokens.length]);

  const handlePreviewSelection = useCallback(() => {
    const surface = previewSurfaceRef.current;
    const pane = previewPaneRef.current;
    if (!surface || !pane) {
      closeSelectionPopover();
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      closeSelectionPopover();
      return;
    }

    const range = sel.getRangeAt(0);
    if (!surface.contains(range.startContainer) || !surface.contains(range.endContainer)) {
      closeSelectionPopover();
      return;
    }

    const startEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as Element)
        : range.startContainer.parentElement;
    const endEl =
      range.endContainer.nodeType === Node.ELEMENT_NODE
        ? (range.endContainer as Element)
        : range.endContainer.parentElement;

    if (startEl?.closest(".tok") || endEl?.closest(".tok")) {
      closeSelectionPopover();
      return;
    }

    const tokenNodes = surface.querySelectorAll(".tok");
    for (let i = 0; i < tokenNodes.length; i += 1) {
      if (range.intersectsNode(tokenNodes[i])) {
        closeSelectionPopover();
        return;
      }
    }

    const validTerm = validatePreviewSelectionText(range.toString());
    if (!validTerm) {
      closeSelectionPopover();
      return;
    }

    const rect = range.getBoundingClientRect();
    const paneRect = pane.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      closeSelectionPopover();
      return;
    }

    const estimatedHalfWidth = 148;
    const rawLeft = rect.left - paneRect.left + rect.width / 2;
    const clampedLeft = Math.max(
      estimatedHalfWidth + 10,
      Math.min(paneRect.width - estimatedHalfWidth - 10, rawLeft)
    );
    const spaceAbove = rect.top - paneRect.top;
    const placement: "above" | "below" = spaceAbove >= 88 ? "above" : "below";
    const top =
      placement === "above"
        ? rect.top - paneRect.top - 8
        : rect.bottom - paneRect.top + 8;

    onSelectToken(null);
    setMoreMenuOpen(false);
    setSelectionPopover({
      term: validTerm,
      left: clampedLeft,
      top,
      placement,
    });
  }, [closeSelectionPopover, onSelectToken]);

  const handlePickSelectionCategory = (catCode: string) => {
    if (!selectionPopover) return;
    const term = selectionPopover.term;
    closeSelectionPopover();
    window.getSelection()?.removeAllRanges();
    onQuickAddSelectionTerm(term, catCode);
  };

  const handlePickSelectionSessionOnly = () => {
    if (!selectionPopover) return;
    const term = selectionPopover.term;
    closeSelectionPopover();
    window.getSelection()?.removeAllRanges();
    onQuickSessionRedactTerm(term);
  };

  const neuralBackendSummary = (() => {
    if (activeInferenceBackends.length === 0) return null;
    const labels = Array.from(
      new Set(
        activeInferenceBackends.map((b) =>
          b.fellBackToCpu ? "已回退 CPU" : formatProviderName(b.activeProvider)
        )
      )
    );
    const hasFallback = activeInferenceBackends.some((b) => b.fellBackToCpu);
    const tooltipLines = activeInferenceBackends.map((b) => {
      const name = models.find((m) => m.id === b.modelId)?.name ?? b.modelId;
      const provider = b.fellBackToCpu
        ? `已回退 CPU（${b.fallbackReason ?? "GPU 加速不可用"}）`
        : formatProviderName(b.activeProvider);
      return `${name}：${provider}`;
    });
    return {
      text: `ONNX · ${labels.join(" / ")}`,
      hasFallback,
      tooltip: tooltipLines.join("\n"),
    };
  })();

  const modelPillText = !offlineModelEnabled
    ? "离线模型：已关闭（仅词库+正则）"
    : enabledModels.length > 1
    ? `本地模型：已融合 ${enabledModels.length} 个模型`
    : enabledModels.length === 1
    ? `本地模型：${enabledModels[0].name} (${enabledModels[0].size})`
    : "离线模型：未启用模型";

  const showSecretBanner =
    activeDoc &&
    activeRes &&
    activeRes.secretHits.length > 0 &&
    !dismissedSecrets[activeDoc.id];

  return (
    <div className="main-area">
      <div className="rule-bar" data-tour="rules-model">
        <div className="rule-switches">
          <label className="rule-chip">
            <input
              type="checkbox"
              checked={rules.orgPerson}
              onChange={() => onToggleRule("orgPerson")}
            />
            <span>人名与单位</span>
            <span className="rule-sub">词库 + 本地模型</span>
          </label>
          <label className="rule-chip">
            <input
              type="checkbox"
              checked={rules.contact}
              onChange={() => onToggleRule("contact")}
            />
            <span>证件与联系</span>
            <span className="rule-sub">手机/身份证/账号</span>
          </label>
          <label className="rule-chip">
            <input
              type="checkbox"
              checked={rules.amount}
              onChange={() => onToggleRule("amount")}
            />
            <span>金额与文号</span>
            <span className="rule-sub">合同价/发文字号</span>
          </label>
          <label className="rule-chip">
            <input
              type="checkbox"
              checked={rules.date}
              onChange={() => onToggleRule("date")}
            />
            <span>日期</span>
            <span className="rule-sub">年月日/起止期</span>
          </label>
          <label className="rule-chip">
            <input
              type="checkbox"
              checked={rules.tech}
              onChange={() => onToggleRule("tech")}
            />
            <span>技术与内网</span>
            <span className="rule-sub">Key/内网IP</span>
          </label>
        </div>

        <div className="rule-bar-right">
          <ProfileSwitcher
            profiles={profiles}
            activeProfileId={activeProfileId}
            onSelectProfile={onSelectProfile}
            onOpenCreate={onOpenCreateProfile}
            onOpenManage={onOpenManageProfile}
            testIdPrefix="profile"
          />
          <button className="model-pill" onClick={onOpenModelSettings} title="管理本地离线模型">
            <span className={`status-dot ${offlineModelEnabled && enabledModels.length > 0 ? "" : "off"}`} />
            <span>{modelPillText}</span>
          </button>
        </div>
      </div>

      {showSecretBanner && activeDoc && activeRes && (
        <div className="secret-banner">
          <span>
            当前文档含密级标识（{activeRes.secretHits.join("、")}）：已默认移出批量导出勾选，此类资料不推荐使用本工具，按规定不应发送至外部 AI。
          </span>
          <button className="btn btn-sm" onClick={() => onDismissSecret(activeDoc.id)}>
            知道了
          </button>
        </div>
      )}

      <div className="batch-shell">
        <aside className="pane queue-pane">
          <div className="pane-header">
            <span className="pane-title">待处理队列 ({docs.length})</span>
            <div className="queue-header-actions">
              <button
                className="btn btn-sm btn-ghost"
                disabled={docs.length === 0}
                onClick={onToggleSelectAll}
              >
                全选
              </button>
              {docs.length > 0 && (
                <button
                  className="btn btn-sm btn-ghost"
                  data-testid="queue-clear-btn"
                  title="清空待处理队列（保留会话还原映射）"
                  onClick={onClearQueue}
                >
                  清空
                </button>
              )}
              <button className="btn btn-sm" onClick={onAddBlankDoc}>
                + 空白
              </button>
            </div>
          </div>

          <div className="pane-body">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".docx,.xlsx,.csv,.pdf,.md,.markdown,.txt"
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onDropLocalFiles(e.target.files);
                  e.target.value = "";
                }
              }}
            />
            <div
              className={`dropzone ${docs.length === 0 ? "dropzone-empty" : ""} ${
                isDraggingFile ? "drag-over" : ""
              }`}
              data-tour="import"
              onClick={() => {
                if ("__TAURI_INTERNALS__" in window) {
                  onAddFiles();
                } else {
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!("__TAURI_INTERNALS__" in window) && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                  onDropLocalFiles(e.dataTransfer.files);
                }
              }}
            >
              {isDraggingFile
                ? "松开即可导入至待脱敏队列"
                : "拖入或点此添加：.docx / .xlsx / 文字版 .pdf / .md / .txt"}
            </div>

            {docs.length === 0 && (
              <div className="queue-empty-actions" data-testid="queue-empty-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-testid="quick-paste-redact-btn"
                  onClick={onPasteQuickRedact}
                >
                  从剪贴板新建速脱
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="load-sample-docs-btn"
                  onClick={onLoadSampleDocs}
                >
                  加载示例文档
                </button>
              </div>
            )}

            <div className="queue-list">
              {docs.map((doc) => {
                const res = resultsMap[doc.id];
                const hitCount = res ? res.mappings.length : 0;
                const hasSecret = res && res.secretHits.length > 0;
                return (
                  <div
                    key={doc.id}
                    className={`queue-item ${doc.id === activeDocId ? "active" : ""}`}
                    onClick={() => onSelectDoc(doc.id)}
                  >
                    <input
                      type="checkbox"
                      checked={doc.selected}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => onToggleDocSelected(doc.id)}
                    />
                    <div className="queue-item-main">
                      <div className="queue-item-name" title={doc.name}>
                        {doc.name}
                      </div>
                      <div className="queue-item-sub">
                        <span className={`ext-badge ext-${doc.ext}`}>{doc.ext}</span>
                        <span>{hitCount} 处</span>
                        {hasSecret && <span className="pill-secret">含密级</span>}
                      </div>
                    </div>
                    <button
                      className="queue-remove"
                      title="移出队列"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveDoc(doc.id);
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="queue-footer-stack" data-tour="export">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={rules.sharedMapping}
                onChange={() => onToggleRule("sharedMapping")}
              />
              <span>跨文档统一编号（共享映射表）</span>
            </label>
            <button
              className="btn btn-primary"
              disabled={selectedCount === 0}
              onClick={onOpenBatchExport}
            >
              批量脱敏导出 ({selectedCount} 份)
            </button>
          </div>
        </aside>

        <section className="pane">
          <div className="pane-header">
            <span className="pane-title">
              原文 · {activeDoc ? activeDoc.name : "未选择文档"}
            </span>
            <span className="pane-meta">
              {activeDoc ? `${activeDoc.content.length} 字` : ""}
            </span>
          </div>
          {isReadOnlyOffice && activeDoc && (
            <div className="office-readonly-bar" data-testid="office-readonly-bar">
              <span>原格式文件默认只读，导出时直接按原 XML 结构安全替换</span>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="convert-office-to-text-btn"
                onClick={() => onConvertOfficeToPlainText(activeDoc.id)}
              >
                转为纯文本副本编辑
              </button>
            </div>
          )}
          <div className="pane-body">
            <textarea
              ref={sourceTextareaRef}
              className={`editor-textarea ${isReadOnlyOffice ? "readonly" : ""}`}
              data-testid="redact-source-textarea"
              placeholder={
                docs.length === 0
                  ? "拖入文档至左侧，或点击「从剪贴板新建速脱」立即开始..."
                  : "编辑或粘贴当前文档内容..."
              }
              value={activeDoc?.content ?? ""}
              disabled={!activeDoc}
              readOnly={isReadOnlyOffice}
              onChange={(e) => {
                if (activeDoc && !isReadOnlyOffice) {
                  onUpdateDocContent(activeDoc.id, e.target.value);
                }
              }}
            />
          </div>
          <div className="pane-footer">
            <span className="pane-meta">
              {isReadOnlyOffice
                ? "导出按原文件 XML 上下文安全替换（保留公式、批注、样式并清理作者元数据）"
                : "纯文本 / Markdown 导出将输出您当前编辑后的脱敏文本"}
            </span>
            <button className="btn btn-sm" disabled={!activeDoc} onClick={onCopyOriginal}>
              复制原文
            </button>
          </div>
        </section>

        <section className="pane" data-tour="preview" ref={previewPaneRef}>
          <div className="pane-header">
            <span className="pane-title">脱敏预览（点击标记核对 · 划选漏词入库）</span>
            <div className="preview-header-right">
              {neuralBackendSummary && (
                <span
                  className={`preview-neural-badge ${
                    neuralBackendSummary.hasFallback ? "fallback" : ""
                  }`}
                  data-testid="preview-neural-backend"
                  title={neuralBackendSummary.tooltip}
                >
                  {neuralBackendSummary.text}
                </span>
              )}
              {lowConfidenceTokens.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm low-conf-nav-btn tabular-nums"
                  data-testid="next-low-conf-btn"
                  title="逐条核对低置信度模型识别项（支持 ↑/↓ 键跳转）"
                  onClick={() => jumpToLowConfidence(1)}
                >
                  下一处待核对 ({lowConfCursor >= 0 ? `${lowConfCursor + 1}/` : ""}
                  {lowConfidenceTokens.length})
                </button>
              )}
              {activeRes && activeRes.mappings.length > 0 && (
                <div className="source-breakdown tabular-nums" data-testid="source-breakdown">
                  {(["dict", "regex", "model"] as MatchSource[]).map((src) => {
                    const count = sourceCounts[src];
                    if (count === 0) return null;
                    const label = src === "dict" ? "词库" : src === "regex" ? "正则" : "模型";
                    const active = sourceFilter === src;
                    return (
                      <button
                        key={src}
                        type="button"
                        className={`source-count-chip source-${src} ${active ? "active" : ""}`}
                        title={`点击仅高亮${SOURCE_LABEL[src]}（再次点击取消）`}
                        onClick={() => setSourceFilter((prev) => (prev === src ? null : src))}
                      >
                        {label} {count}
                      </button>
                    );
                  })}
                </div>
              )}
              <span className="pane-meta tabular-nums">
                本份识别 {activeRes ? activeRes.mappings.length : 0} 处
              </span>
            </div>
          </div>

          {modelWarnings.length > 0 && (
            <div
              className="model-warning-banner"
              data-testid="model-warning-banner"
              role="alert"
            >
              <div className="model-warning-content">
                <div className="model-warning-title">
                  离线模型推理已降级 · 请人工复核脱敏结果
                </div>
                {modelWarnings.map((w, idx) => (
                  <div key={idx} className="model-warning-item">
                    {w}
                  </div>
                ))}
              </div>
              <button
                className="btn btn-sm model-warning-btn"
                data-testid="model-warning-open-settings"
                onClick={onOpenModelSettings}
              >
                前往设置检查模型
              </button>
            </div>
          )}

          <div
            className="pane-body"
            ref={previewScrollerRef}
            onClick={() => {
              onSelectToken(null);
              const sel = window.getSelection();
              if (!sel || sel.isCollapsed) {
                closeSelectionPopover();
              }
            }}
            onScroll={closeSelectionPopover}
          >
            <div
              className="preview-surface"
              ref={previewSurfaceRef}
              onMouseUp={handlePreviewSelection}
              onKeyUp={handlePreviewSelection}
            >
              {activeRes ? (
                activeRes.segments.map((seg, idx) => {
                  if (seg.kind === "plain") {
                    return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
                  }
                  const isSelected = selectedMapping?.token === seg.token;
                  const isDimmed = sourceFilter !== null && seg.source !== sourceFilter;
                  const isLowConf =
                    seg.source === "model" &&
                    typeof seg.confidence === "number" &&
                    seg.confidence < 0.85;
                  return (
                    <span
                      key={idx}
                      data-seg-idx={idx}
                      title={
                        isLowConf && typeof seg.confidence === "number"
                          ? `低置信度模型识别（${Math.round(seg.confidence * 100)}%），建议点击核对`
                          : undefined
                      }
                      className={`tok source-${seg.source} ${isSelected ? "selected" : ""} ${
                        isDimmed ? "dimmed" : ""
                      } ${isLowConf ? "low-confidence" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectToken({
                          token: seg.token,
                          orig: seg.orig,
                          category: seg.category,
                          source: seg.source,
                          confidence: seg.confidence,
                        });
                      }}
                    >
                      {seg.token}
                    </span>
                  );
                })
              ) : (
                <span style={{ color: "var(--ink-muted)" }}>请在左侧选择、拖入或粘贴文档。</span>
              )}
            </div>
          </div>

          {selectionPopover && (
            <div
              className={`selection-popover placement-${selectionPopover.placement}`}
              data-testid="preview-selection-popover"
              style={{
                left: `${selectionPopover.left}px`,
                top: `${selectionPopover.top}px`,
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => e.stopPropagation()}
            >
              <span className="selection-popover-label" title={selectionPopover.term}>
                设为脱敏词
              </span>
              <div className="selection-popover-cats">
                {QUICK_DICT_CATS.map((c) => (
                  <button
                    key={c.code}
                    type="button"
                    className="selection-cat-btn"
                    data-testid={`selection-cat-${c.code}`}
                    title={`按「${c.title}」加入必脱词库`}
                    onClick={() => handlePickSelectionCategory(c.code)}
                  >
                    {c.code}
                  </button>
                ))}
                <button
                  type="button"
                  className="selection-cat-btn selection-session-btn"
                  data-testid="selection-session-only-btn"
                  title="仅在当前会话脱敏该词，不写入永久词库"
                  onClick={handlePickSelectionSessionOnly}
                >
                  仅本次
                </button>
                <div className="selection-more-wrap">
                  <button
                    type="button"
                    className={`selection-cat-btn selection-more-btn ${moreMenuOpen ? "active" : ""}`}
                    data-testid="selection-cat-more"
                    title="更多实体分类"
                    aria-expanded={moreMenuOpen}
                    onClick={() => setMoreMenuOpen((prev) => !prev)}
                  >
                    更多 ▾
                  </button>
                  {moreMenuOpen && (
                    <div
                      className="selection-more-menu"
                      data-testid="selection-more-menu"
                    >
                      {MORE_DICT_CATS.map((c) => (
                        <button
                          key={c.code}
                          type="button"
                          className="selection-more-item"
                          data-testid={`selection-cat-${c.code}`}
                          onClick={() => handlePickSelectionCategory(c.code)}
                        >
                          <span className="selection-more-code">{c.code}</span>
                          <span className="selection-more-name">{c.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {selectedMapping && (
            <div className="token-inspector" onClick={(e) => e.stopPropagation()}>
              <div className="inspector-head">
                <span className={`tok source-${selectedMapping.source}`}>
                  {selectedMapping.token}
                </span>
                <span className="pane-meta">
                  {SOURCE_LABEL[selectedMapping.source]}
                  {typeof selectedMapping.confidence === "number"
                    ? ` · 置信度 ${Math.round(selectedMapping.confidence * 100)}%`
                    : ""}
                </span>
              </div>
              <div className="inspector-orig">{selectedMapping.orig}</div>
              <div className="inspector-meta">
                作用域：{rules.sharedMapping ? "跨文档共享映射" : "当前文档独立映射"}
              </div>
              <div className="inspector-actions">
                <button
                  className="btn btn-sm"
                  onClick={() => onAddToWhitelist(selectedMapping.orig)}
                >
                  加入白名单
                </button>
                {selectedMapping.source === "model" && (
                  <>
                    <select
                      className="select select-sm"
                      aria-label="词库分类"
                      data-testid="inspector-cat-select"
                      value={inspectorCatCode}
                      onChange={(e) => setInspectorCatCode(e.target.value)}
                    >
                      {QUICK_DICT_CATS.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.label}（{c.code}）
                        </option>
                      ))}
                      {MORE_DICT_CATS.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.label}（{c.code}）
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn btn-sm btn-primary"
                      data-testid="inspector-save-dict-btn"
                      onClick={() => onSaveModelTermToDict(selectedMapping.orig, inspectorCatCode)}
                    >
                      存为词库
                    </button>
                  </>
                )}
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => onSelectToken(null)}
                >
                  关闭
                </button>
              </div>
            </div>
          )}

          {discoveredTerms.length > 0 && !autoAddModelTerms && (
            <div className="model-discover-bar">
              <span>
                本地模型新发现 {discoveredTerms.length} 个词（
                {discoveredTerms
                  .slice(0, 3)
                  .map((t) => t.text)
                  .join("、")}
                {discoveredTerms.length > 3 ? " 等" : ""}），尚未入库
              </span>
              <div style={{ display: "flex", gap: 6 }}>
                <button className="btn btn-sm" onClick={onOpenDiscoverSheet}>
                  勾选收纳
                </button>
                <button className="btn btn-sm btn-primary" onClick={onAddAllDiscovered}>
                  全部收入词库
                </button>
              </div>
            </div>
          )}

          <div className="pane-footer">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={appendGuardPrompt}
                onChange={(e) => onToggleAppendGuard(e.target.checked)}
              />
              <span>复制附带防改写提示</span>
            </label>
            <button
              className="btn btn-sm btn-primary"
              disabled={!activeRes}
              onClick={onCopyRedacted}
            >
              复制当前份
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
