import React, { useEffect, useRef, useState } from "react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import {
  ActiveModelBackendInfo,
  BatchOperationProgress,
  ComputePreference,
  CustomTag,
  SESSION_TEMP_CODE,
  isReservedCustomTagCode,
  DiscoveredTerm,
  DocRedactionResult,
  DocRestoreResult,
  DocumentMetadataSummary,
  DropEffectStyle,
  EntityCategory,
  ExecutionProviderKind,
  ExportAuditSummary,
  ExportDirInfo,
  ExportStorageStats,
  HardwareAccelerationInfo,
  LegacyImportPromptMode,
  MAX_CUSTOM_TAGS,
  MappingHistoryStats,
  MappingHistoryStorage,
  ModelDownloadProgress,
  OfflineModelInfo,
  PlaceholderColorMode,
  PlaceholderStyle,
  QueueDoc,
  RedactionMode,
  ThemeMode,
  UpdateStatus,
  exportExt,
  formatFidelityBadgeInfo,
  isOfficeExt,
  isValidCustomTagCode,
  resolveDocFormatFidelity,
} from "../types";
import { buildReleaseNotesUrl } from "../api";
import {
  createDropEffectEngine,
  DropEffectEngine,
  FEATURED_DROP_EFFECT_OPTIONS,
  getDropEffectOption,
  isMoreDropEffectStyle,
  MORE_DROP_EFFECT_OPTIONS,
  playDropEffectSound,
  prefersReducedMotion,
} from "../utils/dropEffects";
import { countSuspects } from "../utils/review";
import { computeEffectiveExportStem, splitFilenameStem } from "../utils/exportFilename";
import { AmountScaleControl } from "./AmountScaleControl";
import { fixedToScaleFactor } from "../utils/synthetic";
import {
  MIN_SYSTEM_HEADROOM_MB,
  evaluateModelFit,
  formatDeviceProfileSummary,
  modelFitRank,
} from "../modelFit";

function formatProviderLabel(kind: ExecutionProviderKind): string {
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

function formatProviderChain(chain: ExecutionProviderKind[]): string {
  return chain.map(formatProviderLabel).join(" → ");
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatSpeed(bytesPerSec: number): string {
  if (bytesPerSec <= 0) return "";
  return `${formatBytes(bytesPerSec)}/s`;
}

function stageLabel(stage: ModelDownloadProgress["stage"]): string {
  switch (stage) {
    case "downloading":
      return "正在下载...";
    case "verifying":
      return "正在校验 SHA-256...";
    case "extracting":
      return "正在解压安装...";
    case "done":
      return "安装完成";
    case "cancelled":
      return "已取消";
    case "error":
      return "下载失败";
  }
}

function originLabel(origin: OfflineModelInfo["installOrigin"]): string | null {
  switch (origin) {
    case "downloaded":
      return "在线下载";
    case "manual_import":
      return "手动导入";
    case "local_scan":
      return "目录扫描";
    default:
      return null;
  }
}

interface DropEffectSettingsSectionProps {
  enabled: boolean;
  style: DropEffectStyle;
  soundEnabled: boolean;
  onToggleEnabled: (enabled: boolean) => void;
  onChangeStyle: (style: DropEffectStyle) => void;
  onToggleSound: (enabled: boolean) => void;
}

const DropEffectSettingsSection: React.FC<DropEffectSettingsSectionProps> = ({
  enabled,
  style,
  soundEnabled,
  onToggleEnabled,
  onChangeStyle,
  onToggleSound,
}) => {
  const stripRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<DropEffectEngine | null>(null);
  const activeOption = getDropEffectOption(style);
  const selectedInMore = isMoreDropEffectStyle(style);
  const [moreExpanded, setMoreExpanded] = useState<boolean>(selectedInMore);

  useEffect(() => {
    if (selectedInMore) {
      setMoreExpanded(true);
    }
  }, [selectedInMore]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = createDropEffectEngine(canvas, () => stripRef.current?.getBoundingClientRect() ?? null);
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  const playPreview = (targetStyle: DropEffectStyle, count: number) => {
    if (prefersReducedMotion()) return;
    const strip = stripRef.current;
    const engine = engineRef.current;
    if (!strip || !engine) return;
    const rect = strip.getBoundingClientRect();
    engine.resize();
    engine.trigger(targetStyle, rect.width * 0.74, rect.height * 0.5, count);
    playDropEffectSound(targetStyle, count, soundEnabled);
  };

  const renderStyleCard = (opt: (typeof FEATURED_DROP_EFFECT_OPTIONS)[number]) => {
    const active = enabled && style === opt.id;
    return (
      <button
        key={opt.id}
        type="button"
        role="radio"
        aria-checked={active}
        data-testid={`drop-effect-style-${opt.id}`}
        className={`drop-effect-style-opt ${active ? "active" : ""}`}
        onClick={() => {
          if (!enabled) onToggleEnabled(true);
          onChangeStyle(opt.id);
          playPreview(opt.id, 1);
        }}
      >
        <span className="drop-effect-style-opt-head">
          <span>{opt.name}</span>
          {opt.recommended && <span className="drop-effect-rec-badge">推荐</span>}
        </span>
        <span className="drop-effect-style-opt-sub">
          {opt.mood} · {opt.duration}
        </span>
      </button>
    );
  };

  return (
    <div className="drop-effect-settings" data-testid="drop-effect-settings">
      <div className="setting-row drop-effect-head-row">
        <div>
          <div className="setting-title">文件拖入特效</div>
          <div className="setting-desc">
            拖拽文件或文件夹进窗口时播放轻量动效，松手即止、不阻塞操作；自动遵循系统「减弱动态效果」。
          </div>
        </div>
        <input
          type="checkbox"
          data-testid="drop-effect-enabled-toggle"
          checked={enabled}
          onChange={(e) => onToggleEnabled(e.target.checked)}
        />
      </div>

      <div className="drop-effect-body">
        <div className="drop-effect-toolbar">
          <span className="drop-effect-label">精选主题风格</span>
          <div className="drop-effect-preview-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-testid="drop-effect-preview-btn"
              disabled={!enabled}
              onClick={() => playPreview(style, 1)}
            >
              试播当前样式
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="drop-effect-preview-batch-btn"
              disabled={!enabled}
              onClick={() => playPreview(style, 5)}
            >
              批量 5 份
            </button>
          </div>
        </div>

        <div
          className="drop-effect-style-grid drop-effect-featured-grid"
          data-testid="drop-effect-style-grid"
          role="radiogroup"
          aria-label="拖入特效样式"
        >
          {FEATURED_DROP_EFFECT_OPTIONS.map(renderStyleCard)}
          <button
            type="button"
            role="radio"
            aria-checked={!enabled}
            data-testid="drop-effect-style-off"
            className={`drop-effect-style-opt drop-effect-style-off ${!enabled ? "active" : ""}`}
            onClick={() => onToggleEnabled(false)}
          >
            <span className="drop-effect-style-opt-head">
              <span>关闭</span>
            </span>
            <span className="drop-effect-style-opt-sub">零动效 · 极致静默</span>
          </button>
        </div>

        <div className="drop-effect-more-wrap" data-testid="drop-effect-more-section">
          <button
            type="button"
            className="drop-effect-more-toggle"
            data-testid="drop-effect-more-toggle"
            aria-expanded={moreExpanded}
            onClick={() => setMoreExpanded((v) => !v)}
          >
            <span>
              更多趣味风格（{MORE_DROP_EFFECT_OPTIONS.length} 套）
              {enabled && selectedInMore && !moreExpanded && (
                <span className="drop-effect-more-current" data-testid="drop-effect-more-current">
                  当前已选：{activeOption.name}
                </span>
              )}
            </span>
            <span className="drop-effect-more-chevron" aria-hidden="true">
              {moreExpanded ? "收起 ▴" : "展开 ▾"}
            </span>
          </button>
          {moreExpanded && (
            <div
              className="drop-effect-style-grid drop-effect-more-grid"
              data-testid="drop-effect-more-grid"
              role="radiogroup"
              aria-label="更多趣味拖入特效样式"
            >
              {MORE_DROP_EFFECT_OPTIONS.map(renderStyleCard)}
            </div>
          )}
        </div>

        <div
          ref={stripRef}
          className={`drop-effect-preview-strip${enabled ? "" : " is-disabled"}`}
          data-testid="drop-effect-preview-strip"
        >
          <canvas ref={canvasRef} className="drop-effect-preview-canvas" aria-hidden="true" />
          <div className="drop-effect-preview-meta">
            <div className="drop-effect-preview-title">
              {enabled ? `实时预览：${activeOption.name}` : "文件拖入特效已关闭"}
            </div>
            <div className="drop-effect-preview-sub">
              {enabled ? activeOption.desc : "点上方任意风格即可重新开启并实时试播。"}
            </div>
          </div>
        </div>

        <div className="setting-row drop-effect-sound-row">
          <div>
            <div className="setting-title">微音效反馈</div>
            <div className="setting-desc">
              拖入松手时播放本地轻音效，默认静音。
            </div>
          </div>
          <input
            type="checkbox"
            data-testid="drop-effect-sound-toggle"
            checked={soundEnabled}
            onChange={(e) => onToggleSound(e.target.checked)}
          />
        </div>
      </div>
    </div>
  );
};

interface SettingsSheetProps {
  open: boolean;
  initialTab?: "models" | "rules" | "security" | "general";
  strictOfflineMode: boolean;
  customModelSourceUrl: string | null;
  offlineModelEnabled: boolean;
  modelSelectMode: "single" | "multi";
  computePreference: ComputePreference;
  hardwareInfo: HardwareAccelerationInfo | null;
  models: OfflineModelInfo[];
  activeInferenceBackends: ActiveModelBackendInfo[];
  downloadProgressMap: Record<string, ModelDownloadProgress>;
  placeholderStyle: PlaceholderStyle;
  redactionMode: RedactionMode;
  amountProportionalScale: boolean;
  amountScaleFactor: number | null;
  amountScaleCustomFactor: number | null;
  keepEntitySuffix: boolean;
  linkAliasTokens: boolean;
  regionMergeAdjacent: boolean;
  regionMergeOrgSuffix: boolean;
  orgRuleEnabled: boolean;
  customTags: CustomTag[];
  autoAddModelTerms: boolean;
  appendGuardPrompt: boolean;
  autoOpenFolder: boolean;
  exportDirInfo: ExportDirInfo;
  exportStorageStats: ExportStorageStats | null;
  cleaningOldBatches: boolean;
  themeMode: ThemeMode;
  placeholderColorMode: PlaceholderColorMode;
  dropEffectEnabled: boolean;
  dropEffectStyle: DropEffectStyle;
  dropEffectSoundEnabled: boolean;
  appVersion: string;
  autoCheckUpdates: boolean;
  updateStatus: UpdateStatus;
  installingUpdate: boolean;
  onClose: () => void;
  onToggleStrictOffline: (enabled: boolean) => void;
  onOpenDisclaimer: () => void;
  onToggleAutoCheckUpdates: (enabled: boolean) => void;
  onCheckForUpdate: () => void;
  onInstallReadyUpdate: () => void;
  onOpenReleaseNotes: (version: string) => void;
  onSaveCustomModelSource: (url: string | null) => void;
  onRescanModels: () => void;
  onToggleOfflineModel: (enabled: boolean) => void;
  onChangeModelSelectMode: (mode: "single" | "multi") => void;
  onChangeComputePreference: (pref: ComputePreference) => void;
  onToggleModelEnabled: (id: string) => void;
  onDownloadModel: (id: string) => void;
  onCancelModelDownload: (id: string) => void;
  onInstallModelOffline: (id: string) => void;
  onUninstallModel: (id: string) => void;
  onChangePlaceholderStyle: (style: PlaceholderStyle) => void;
  onChangeRedactionMode: (mode: RedactionMode) => void;
  onToggleAmountProportionalScale: (enabled: boolean) => void;
  onChangeAmountScaleCustomFactor: (fixed: number | null) => void;
  onRerollAmountScaleFactor: () => void;
  onToggleKeepEntitySuffix: (enabled: boolean) => void;
  onToggleLinkAliasTokens: (enabled: boolean) => void;
  onToggleRegionMergeAdjacent: (enabled: boolean) => void;
  onToggleRegionMergeOrgSuffix: (enabled: boolean) => void;
  onChangeCustomTags: (next: CustomTag[]) => void;
  onToggleAutoAddModelTerms: (enabled: boolean) => void;
  onToggleAppendGuard: (enabled: boolean) => void;
  onToggleAutoOpenFolder: (enabled: boolean) => void;
  globalShortcutEnabled: boolean;
  globalShortcut: string;
  onToggleGlobalShortcut: (enabled: boolean) => void;
  onOpenExportDir: () => void;
  onChangeExportDir: () => void;
  onResetExportDir: () => void;
  onCleanupOldBatches: () => void;
  onChangeThemeMode: (mode: ThemeMode) => void;
  onChangePlaceholderColorMode: (mode: PlaceholderColorMode) => void;
  onToggleDropEffectEnabled: (enabled: boolean) => void;
  onChangeDropEffectStyle: (style: DropEffectStyle) => void;
  onToggleDropEffectSound: (enabled: boolean) => void;
  onOpenModelsDir: () => void;
  onOpenOfflineModelsPage: () => void;
  onCopyOfflineModelsUrl: () => void;
  onExportDepartmentToml: () => void;
  mappingHistoryStorage: MappingHistoryStorage;
  postExportAuditEnabled: boolean;
  legacyImportPromptMode: LegacyImportPromptMode;
  mappingHistoryStats: MappingHistoryStats | null;
  onChangeMappingHistoryStorage: (mode: MappingHistoryStorage) => void;
  onTogglePostExportAudit: (enabled: boolean) => void;
  onChangeLegacyImportPromptMode: (mode: LegacyImportPromptMode) => void;
  onClearMappingHistory: () => void;
}

export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  open,
  initialTab = "models",
  strictOfflineMode,
  customModelSourceUrl,
  offlineModelEnabled,
  modelSelectMode,
  computePreference,
  hardwareInfo,
  models,
  activeInferenceBackends,
  downloadProgressMap,
  placeholderStyle,
  redactionMode,
  amountProportionalScale,
  amountScaleFactor,
  amountScaleCustomFactor,
  keepEntitySuffix,
  linkAliasTokens,
  regionMergeAdjacent,
  regionMergeOrgSuffix,
  orgRuleEnabled: _orgRuleEnabled,
  customTags,
  autoAddModelTerms,
  appendGuardPrompt,
  autoOpenFolder,
  exportDirInfo,
  exportStorageStats,
  cleaningOldBatches,
  themeMode,
  placeholderColorMode,
  dropEffectEnabled,
  dropEffectStyle,
  dropEffectSoundEnabled,
  appVersion,
  autoCheckUpdates,
  updateStatus,
  installingUpdate,
  onClose,
  onToggleStrictOffline,
  onOpenDisclaimer,
  onToggleAutoCheckUpdates,
  onCheckForUpdate,
  onInstallReadyUpdate,
  onOpenReleaseNotes,
  onSaveCustomModelSource,
  onRescanModels,
  onToggleOfflineModel,
  onChangeModelSelectMode,
  onChangeComputePreference,
  onToggleModelEnabled,
  onDownloadModel,
  onCancelModelDownload,
  onInstallModelOffline,
  onUninstallModel,
  onChangePlaceholderStyle,
  onChangeRedactionMode,
  onToggleAmountProportionalScale,
  onChangeAmountScaleCustomFactor,
  onRerollAmountScaleFactor,
  onToggleKeepEntitySuffix,
  onToggleLinkAliasTokens,
  onToggleRegionMergeAdjacent,
  onToggleRegionMergeOrgSuffix,
  onChangeCustomTags,
  onToggleAutoAddModelTerms,
  onToggleAppendGuard,
  onToggleAutoOpenFolder,
  globalShortcutEnabled,
  globalShortcut,
  onToggleGlobalShortcut,
  onOpenExportDir,
  onChangeExportDir,
  onResetExportDir,
  onCleanupOldBatches,
  onChangeThemeMode,
  onChangePlaceholderColorMode,
  onToggleDropEffectEnabled,
  onChangeDropEffectStyle,
  onToggleDropEffectSound,
  onOpenModelsDir,
  onOpenOfflineModelsPage,
  onCopyOfflineModelsUrl,
  onExportDepartmentToml,
  mappingHistoryStorage,
  postExportAuditEnabled,
  legacyImportPromptMode,
  mappingHistoryStats,
  onChangeMappingHistoryStorage,
  onTogglePostExportAudit,
  onChangeLegacyImportPromptMode,
  onClearMappingHistory,
}) => {
  const [tab, setTab] = useState<"models" | "rules" | "security" | "general">(initialTab);
  const [sourcePanelOpen, setSourcePanelOpen] = useState(false);
  const [sourceDraft, setSourceDraft] = useState(customModelSourceUrl ?? "");
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null);
  const [confirmDownloadId, setConfirmDownloadId] = useState<string | null>(null);
  const [newTagCode, setNewTagCode] = useState("");
  const [newTagLabel, setNewTagLabel] = useState("");
  const [customTagError, setCustomTagError] = useState<string | null>(null);

  const handleAddCustomTag = () => {
    const code = newTagCode.trim();
    const label = newTagLabel.trim();
    if (!isValidCustomTagCode(code)) {
      setCustomTagError("代号需为单个中文汉字（如：合、客、标）");
      return;
    }
    if (code === SESSION_TEMP_CODE) {
      setCustomTagError("「临」为「仅本次」临时脱敏保留代号，请换一个汉字");
      return;
    }
    if (isReservedCustomTagCode(code)) {
      setCustomTagError(`「${code}」已是内置保留标签代号，请换一个汉字`);
      return;
    }
    if (customTags.some((t) => t.code === code)) {
      setCustomTagError(`「${code}」已存在，请勿重复添加`);
      return;
    }
    if (!label) {
      setCustomTagError("请填写标签名称（如：合同号、客户代号）");
      return;
    }
    if (customTags.length >= MAX_CUSTOM_TAGS) {
      setCustomTagError(`最多支持 ${MAX_CUSTOM_TAGS} 个自定义标签`);
      return;
    }
    onChangeCustomTags([...customTags, { code, label: label.slice(0, 10) }]);
    setNewTagCode("");
    setNewTagLabel("");
    setCustomTagError(null);
  };

  const handleRemoveCustomTag = (code: string) => {
    onChangeCustomTags(customTags.filter((t) => t.code !== code));
    setCustomTagError(null);
  };

  useEffect(() => {
    setTab(initialTab);
    if (open) {
      setSourceDraft(customModelSourceUrl ?? "");
      setSourceError(null);
      setConfirmUninstallId(null);
      setConfirmDownloadId(null);
    }
  }, [open, initialTab, customModelSourceUrl]);

  useEffect(() => {
    if (strictOfflineMode) {
      setSourcePanelOpen(false);
    }
  }, [strictOfflineMode]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, onClose]);

  const backdropDismiss = useBackdropDismiss(onClose);

  if (!open) return null;

  const activeModels = offlineModelEnabled ? models.filter((m) => m.installed && m.enabled) : [];
  const activeRamMb = activeModels.reduce((acc, m) => acc + m.ramMb, 0);
  const activeHeavyModelCount = activeModels.filter((m) => m.ramMb > 0).length;
  const deviceProfileSummary = formatDeviceProfileSummary(hardwareInfo);
  const isMemoryBudgetTight =
    activeRamMb > 0 &&
    typeof hardwareInfo?.availableRamMb === "number" &&
    hardwareInfo.availableRamMb >= 0 &&
    hardwareInfo.availableRamMb < activeRamMb + MIN_SYSTEM_HEADROOM_MB;
  const memoryBudgetWarning =
    activeHeavyModelCount >= 2
      ? "同时开启多个神经网络模型会占用更多内存并拖慢处理速度，普通办公电脑建议只保留 1 个主力模型。"
      : isMemoryBudgetTight
        ? "当前本机可用内存偏紧，启用中的模型可能影响其他办公软件流畅度。"
        : null;

  const handleSaveSource = () => {
    const trimmed = sourceDraft.trim();
    if (!trimmed) {
      setSourceError(null);
      onSaveCustomModelSource(null);
      return;
    }
    if (!/^https?:\/\/[^/\s]+/i.test(trimmed)) {
      setSourceError("自定义下载源地址必须以 http:// 或 https:// 开头并包含有效主机名");
      return;
    }
    setSourceError(null);
    onSaveCustomModelSource(trimmed.replace(/\/+$/, ""));
  };

  const handleResetSource = () => {
    setSourceDraft("");
    setSourceError(null);
    onSaveCustomModelSource(null);
  };

  return (
    <div className="sheet-backdrop" {...backdropDismiss}>
      <div className="sheet settings-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <span>偏好设置</span>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-nav">
            <button
              className={`settings-nav-btn ${tab === "models" ? "active" : ""}`}
              data-testid="settings-nav-models"
              onClick={() => setTab("models")}
            >
              离线模型
            </button>
            <button
              className={`settings-nav-btn ${tab === "rules" ? "active" : ""}`}
              data-testid="settings-nav-rules"
              onClick={() => setTab("rules")}
            >
              脱敏与还原
            </button>
            <button
              className={`settings-nav-btn ${tab === "security" ? "active" : ""}`}
              data-testid="settings-nav-security"
              onClick={() => setTab("security")}
            >
              安全与数据
            </button>
            <button
              className={`settings-nav-btn ${tab === "general" ? "active" : ""}`}
              data-testid="settings-nav-general"
              onClick={() => setTab("general")}
            >
              通用与关于
            </button>
          </nav>

          <div className="settings-content">
            {tab === "models" && (
              <>
                <div className="setting-row">
                  <div>
                    <div className="setting-title">启用本地离线模型补漏（L3）</div>
                    <div className="setting-desc">
                      关闭后退化为纯词库 + 确定性正则 0 延迟模式，不占用额外内存。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={offlineModelEnabled}
                    onChange={(e) => onToggleOfflineModel(e.target.checked)}
                  />
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">运行策略与内存预算</div>
                    <div className="setting-desc">
                      当前预计模型内存占用：{activeRamMb} MB（支持 GPU / CPU 自动加速，零 Python/CUDA 依赖）
                    </div>
                    {memoryBudgetWarning && (
                      <div className="memory-budget-warning" data-testid="memory-budget-warning">
                        {memoryBudgetWarning}
                      </div>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 10, fontSize: 13.5 }}>
                    <label className="checkbox-row">
                      <input
                        type="radio"
                        checked={modelSelectMode === "single"}
                        onChange={() => onChangeModelSelectMode("single")}
                      />
                      <span>单选（省内存）</span>
                    </label>
                    <label className="checkbox-row">
                      <input
                        type="radio"
                        checked={modelSelectMode === "multi"}
                        onChange={() => onChangeModelSelectMode("multi")}
                      />
                      <span>多选融合（高召回）</span>
                    </label>
                  </div>
                </div>

                <div className="setting-row" data-testid="gpu-acceleration-row">
                  <div>
                    <div className="setting-title">推理加速策略（GPU / CPU）</div>
                    <div className="setting-desc" data-testid="hardware-summary">
                      {hardwareInfo
                        ? `${hardwareInfo.activeSummary} · ONNX: ${formatProviderChain(
                            hardwareInfo.onnxProviderChain
                          )} / GGUF: ${formatProviderChain(hardwareInfo.ggufProviderChain)}`
                        : "正在检测本机 GPU / CPU 硬件加速能力…"}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 10, fontSize: 13.5 }}>
                    <label className="checkbox-row">
                      <input
                        type="radio"
                        data-testid="compute-auto-radio"
                        checked={computePreference === "auto"}
                        onChange={() => onChangeComputePreference("auto")}
                      />
                      <span>自动（优先 GPU）</span>
                    </label>
                    <label className="checkbox-row">
                      <input
                        type="radio"
                        data-testid="compute-cpu-radio"
                        checked={computePreference === "cpu_only"}
                        onChange={() => onChangeComputePreference("cpu_only")}
                      />
                      <span>仅 CPU</span>
                    </label>
                  </div>
                </div>

                <div className="models-toolbar">
                  <div className="models-toolbar-left">
                    <span className="models-toolbar-title">本地离线模型目录</span>
                    {strictOfflineMode ? (
                      <span className="pill-strict">严格纯离线 · 仅支持手动导入</span>
                    ) : customModelSourceUrl ? (
                      <span className="pill-source" title={customModelSourceUrl}>
                        已配置自定义源
                      </span>
                    ) : null}
                  </div>
                  <div className="models-toolbar-actions">
                    <button
                      className="btn btn-sm"
                      data-testid="rescan-models-btn"
                      onClick={onRescanModels}
                    >
                      刷新目录
                    </button>
                    {!strictOfflineMode && (
                      <button
                        className={`btn btn-sm ${sourcePanelOpen ? "btn-active" : ""}`}
                        data-testid="toggle-source-panel-btn"
                        onClick={() => setSourcePanelOpen((v) => !v)}
                      >
                        下载源设置 {sourcePanelOpen ? "▴" : "▾"}
                      </button>
                    )}
                  </div>
                </div>

                {deviceProfileSummary && (
                  <div className="device-profile-summary" data-testid="device-profile-summary">
                    {deviceProfileSummary}
                  </div>
                )}

                {strictOfflineMode && (
                  <div className="strict-offline-guide" data-testid="strict-offline-model-guide">
                    <div className="strict-offline-guide-title">离线模型包获取地址（跨机下载）</div>
                    <div className="setting-desc" style={{ marginBottom: 8 }}>
                      严格纯离线模式下应用内禁止联网。可在其他联网电脑打开下方页面下载离线包（提供阿里云 OSS 完整 ZIP 包与 HF-Mirror 仓库双源），拷回后点击「手动导入」即可。
                    </div>
                    <div className="strict-offline-guide-row">
                      <code className="strict-offline-url" data-testid="offline-models-page-url">
                        https://redaction.wumingai.xyz/docs/models/
                      </code>
                      <button
                        className="btn btn-sm"
                        data-testid="open-offline-models-page-btn"
                        title="在系统浏览器中打开离线模型下载页"
                        onClick={onOpenOfflineModelsPage}
                      >
                        打开下载页
                      </button>
                      <button
                        className="btn btn-sm"
                        data-testid="copy-offline-models-url-btn"
                        title="复制链接到剪贴板，方便在其他电脑打开"
                        onClick={onCopyOfflineModelsUrl}
                      >
                        复制链接
                      </button>
                    </div>
                  </div>
                )}

                {!strictOfflineMode && sourcePanelOpen && (
                  <div className="source-config-panel" data-testid="source-config-panel">
                    <div className="source-config-title">自定义模型下载源（内网 / 镜像源）</div>
                    <div className="setting-desc" style={{ marginBottom: 8 }}>
                      填写基础目录 URL：优先读取 <code>&lt;URL&gt;/manifest.json</code>，若无则按{" "}
                      <code>&lt;URL&gt;/&lt;model_id&gt;/&lt;文件名&gt;</code> 自动拉取；也可直接{" "}
                      <button
                        type="button"
                        className="btn-link-inline"
                        onClick={onOpenOfflineModelsPage}
                      >
                        打开官网离线模型下载页 ↗
                      </button>
                      。
                    </div>
                    <div className="source-config-row">
                      <input
                        className="input"
                        data-testid="custom-source-url-input"
                        style={{ flex: 1 }}
                        placeholder="例如：https://models.internal.corp/wredaction"
                        value={sourceDraft}
                        onChange={(e) => {
                          setSourceDraft(e.target.value);
                          if (sourceError) setSourceError(null);
                        }}
                      />
                      <button
                        className="btn btn-sm btn-primary"
                        data-testid="save-source-url-btn"
                        onClick={handleSaveSource}
                      >
                        保存
                      </button>
                      <button
                        className="btn btn-sm"
                        data-testid="reset-source-url-btn"
                        onClick={handleResetSource}
                      >
                        重置
                      </button>
                    </div>
                    {sourceError && <div className="source-config-error">{sourceError}</div>}
                  </div>
                )}

                {(() => {
                  const visible = models
                    .filter((m) => m.engineReady || m.installed)
                    .map((m, idx) => {
                      const otherActiveRam =
                        modelSelectMode === "multi" && offlineModelEnabled
                          ? models
                              .filter((item) => item.id !== m.id && item.installed && item.enabled)
                              .reduce((acc, item) => acc + item.ramMb, 0)
                          : 0;
                      return {
                        model: m,
                        idx,
                        fit: evaluateModelFit(hardwareInfo, m, otherActiveRam),
                      };
                    });
                  visible.sort((a, b) => {
                    if (a.model.id === "astrlink") return -1;
                    if (b.model.id === "astrlink") return 1;
                    const rankDiff = modelFitRank(a.fit.level) - modelFitRank(b.fit.level);
                    return rankDiff !== 0 ? rankDiff : a.idx - b.idx;
                  });
                  return visible;
                })().map(({ model: m, fit }) => {
                  const progress = downloadProgressMap[m.id];
                  const isActiveDownload =
                    progress &&
                    (progress.stage === "downloading" ||
                      progress.stage === "verifying" ||
                      progress.stage === "extracting");
                  const isDownloadError = progress?.stage === "error";
                  const canDownload = m.downloadAvailable || Boolean(customModelSourceUrl);
                  const isDiskBlocked = !m.installed && fit.level === "insufficient_disk";
                  const needsDownloadConfirm = !m.installed && fit.level === "not_recommended";
                  const fitPillClass =
                    fit.level === "recommended"
                      ? "pill-fit-recommended"
                      : fit.level === "compatible"
                        ? "pill-fit-compatible"
                        : fit.level === "not_recommended"
                          ? "pill-fit-warn"
                          : "pill-fit-danger";
                  const pct =
                    progress && progress.totalBytes && progress.totalBytes > 0
                      ? Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100))
                      : null;
                  const originText = originLabel(m.installOrigin);
                  const backendInfo = activeInferenceBackends.find((b) => b.modelId === m.id);

                  return (
                    <div
                      key={m.id}
                      data-testid={`model-card-${m.id}`}
                      className={`model-card ${m.enabled && m.installed && m.engineReady ? "enabled" : ""}`}
                    >
                      <div className="model-card-head">
                        <div className="model-card-title-group">
                          <input
                            type={modelSelectMode === "single" ? "radio" : "checkbox"}
                            data-testid={`model-enable-${m.id}`}
                            disabled={!offlineModelEnabled || !m.installed || !m.engineReady}
                            title={
                              !m.engineReady
                                ? m.engineNote ?? "当前推理引擎尚未就绪"
                                : undefined
                            }
                            checked={m.installed && m.enabled && m.engineReady}
                            onChange={() => onToggleModelEnabled(m.id)}
                          />
                          <strong style={{ fontSize: 14.5 }}>{m.name}</strong>
                          {m.id === "astrlink" ? (
                            <span className="pill-engine-pending">{m.badge}</span>
                          ) : (
                            <>
                              <span
                                className={fitPillClass}
                                data-testid={`model-fit-badge-${m.id}`}
                                title={fit.reason}
                              >
                                {fit.label}
                              </span>
                              <span className="pill-engine-pending">{m.badge}</span>
                            </>
                          )}
                          {!m.engineReady && (
                            <span
                              className="pill-engine-pending"
                              data-testid={`model-engine-pending-${m.id}`}
                              title={m.engineNote ?? "该推理引擎将在后续版本支持"}
                            >
                              {m.runtime.toUpperCase().includes("GGUF")
                                ? "GGUF 引擎即将支持"
                                : "引擎即将支持"}
                            </span>
                          )}
                          {m.installed && m.verificationStatus === "verified" && (
                            <span
                              className="pill-verified"
                              data-testid={`model-verify-badge-${m.id}`}
                            >
                              已验证{originText ? ` · ${originText}` : ""}
                            </span>
                          )}
                          {m.installed && m.verificationStatus === "unverified_custom" && (
                            <span
                              className="pill-unverified"
                              data-testid={`model-verify-badge-${m.id}`}
                            >
                              自定义导入·未验证
                            </span>
                          )}
                          {m.installed &&
                            m.enabled &&
                            m.engineReady &&
                            m.id !== "astrlink" &&
                            backendInfo && (
                              <span
                                className={
                                  backendInfo.fellBackToCpu
                                    ? "pill-backend-fallback"
                                    : "pill-backend-active"
                                }
                                data-testid={`model-backend-badge-${m.id}`}
                                title={
                                  backendInfo.fellBackToCpu
                                    ? backendInfo.fallbackReason ??
                                      "GPU 加速不可用，已自动回退 CPU"
                                    : `当前实际生效的计算后端：${formatProviderLabel(
                                        backendInfo.activeProvider
                                      )}`
                                }
                              >
                                {backendInfo.fellBackToCpu
                                  ? "已回退 CPU"
                                  : `推理后端：${formatProviderLabel(
                                      backendInfo.activeProvider
                                    )}`}
                              </span>
                            )}
                        </div>
                        <div className="model-card-actions">
                          <span className="pane-meta">
                            {m.size} · {m.runtime}
                          </span>
                          {isActiveDownload ? (
                            <button
                              className="btn btn-sm btn-danger-ghost"
                              data-testid={`model-cancel-btn-${m.id}`}
                              onClick={() => onCancelModelDownload(m.id)}
                            >
                              取消
                            </button>
                          ) : !m.installed ? (
                            <>
                              {!strictOfflineMode ? (
                                <button
                                  className={`btn btn-sm ${fit.level === "recommended" ? "btn-primary" : ""}`}
                                  data-testid={`model-download-btn-${m.id}`}
                                  disabled={!canDownload || isDiskBlocked}
                                  title={
                                    isDiskBlocked
                                      ? fit.reason
                                      : canDownload
                                        ? needsDownloadConfirm
                                          ? "当前配置运行可能较卡顿，点击后可确认是否仍要下载"
                                          : "点击按需下载模型包"
                                        : "暂无内置公开直链，请手动导入或配置自定义下载源"
                                  }
                                  onClick={() => {
                                    if (needsDownloadConfirm) {
                                      setConfirmDownloadId(m.id);
                                      return;
                                    }
                                    onDownloadModel(m.id);
                                  }}
                                >
                                  {isDiskBlocked ? "空间不足" : "下载"}
                                </button>
                              ) : (
                                m.downloadAvailable && (
                                  <button
                                    className="btn btn-sm"
                                    data-testid={`model-offline-page-btn-${m.id}`}
                                    title="打开官网离线模型下载页（OSS 完整包 / HF-Mirror 双源）"
                                    onClick={onOpenOfflineModelsPage}
                                  >
                                    获取离线包
                                  </button>
                                )
                              )}
                              <button
                                className="btn btn-sm"
                                data-testid={`model-import-btn-${m.id}`}
                                onClick={() => onInstallModelOffline(m.id)}
                              >
                                手动导入
                              </button>
                            </>
                          ) : (
                            m.id !== "astrlink" && (
                              <>
                                <button
                                  className="btn btn-sm"
                                  data-testid={`model-reimport-btn-${m.id}`}
                                  onClick={() => onInstallModelOffline(m.id)}
                                >
                                  重新导入
                                </button>
                                <button
                                  className="btn btn-sm btn-danger-ghost"
                                  data-testid={`model-uninstall-btn-${m.id}`}
                                  onClick={() => setConfirmUninstallId(m.id)}
                                >
                                  卸载
                                </button>
                              </>
                            )
                          )}
                        </div>
                      </div>

                      <div className="setting-desc">{m.desc}</div>

                      {m.id !== "astrlink" && fit.level !== "recommended" && (
                        <div
                          className={`model-hint ${
                            fit.level === "insufficient_disk"
                              ? "model-hint-danger"
                              : fit.level === "not_recommended"
                                ? "model-hint-warn"
                                : ""
                          }`}
                          data-testid={`model-fit-hint-${m.id}`}
                        >
                          {fit.reason}
                        </div>
                      )}

                      {!m.engineReady && m.installed && m.engineNote && (
                        <div className="model-hint" data-testid={`model-engine-note-${m.id}`}>
                          {m.engineNote}
                        </div>
                      )}

                      {!m.installed && !strictOfflineMode && !canDownload && !isActiveDownload && !isDownloadError && (
                        <div className="model-hint" data-testid={`model-unavailable-hint-${m.id}`}>
                          暂无内置公开直链，请使用「手动导入」离线包，或展开上方「下载源设置」配置内网/镜像源。
                        </div>
                      )}

                      {isActiveDownload && progress && (
                        <div className="download-progress-box" data-testid={`model-progress-${m.id}`}>
                          <div className="download-progress-track">
                            <div
                              className="download-progress-fill"
                              style={{ width: `${pct ?? 100}%` }}
                            />
                          </div>
                          <div className="download-progress-meta">
                            <span>
                              {stageLabel(progress.stage)}
                              {pct !== null ? ` ${pct}%` : ""}
                            </span>
                            <span>
                              {progress.totalBytes
                                ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`
                                : formatBytes(progress.downloadedBytes)}
                              {progress.speedBytesPerSec > 0
                                ? ` · ${formatSpeed(progress.speedBytesPerSec)}`
                                : ""}
                            </span>
                          </div>
                        </div>
                      )}

                      {isDownloadError && progress && (
                        <div className="download-error-box" data-testid={`model-error-${m.id}`}>
                          <span className="download-error-text">
                            {progress.error ?? "模型下载失败，请稍后重试"}
                          </span>
                          {!strictOfflineMode && canDownload && (
                            <button
                              className="btn btn-sm"
                              data-testid={`model-retry-btn-${m.id}`}
                              onClick={() => onDownloadModel(m.id)}
                            >
                              重试
                            </button>
                          )}
                        </div>
                      )}

                      {confirmDownloadId === m.id && !m.installed && (
                        <div
                          className="uninstall-confirm-box"
                          data-testid={`model-download-confirm-${m.id}`}
                        >
                          <span>
                            {fit.reason}，仍要继续下载「{m.name}」吗？
                          </span>
                          <div className="uninstall-confirm-actions">
                            <button
                              className="btn btn-sm"
                              onClick={() => setConfirmDownloadId(null)}
                            >
                              取消
                            </button>
                            <button
                              className="btn btn-sm btn-primary"
                              data-testid={`model-download-confirm-btn-${m.id}`}
                              onClick={() => {
                                setConfirmDownloadId(null);
                                onDownloadModel(m.id);
                              }}
                            >
                              仍要下载
                            </button>
                          </div>
                        </div>
                      )}

                      {confirmUninstallId === m.id && (
                        <div
                          className="uninstall-confirm-box"
                          data-testid={`model-uninstall-confirm-${m.id}`}
                        >
                          <span>
                            确认卸载「{m.name}」？将删除本地模型包及下载缓存文件。
                          </span>
                          <div className="uninstall-confirm-actions">
                            <button
                              className="btn btn-sm"
                              onClick={() => setConfirmUninstallId(null)}
                            >
                              取消
                            </button>
                            <button
                              className="btn btn-sm btn-danger"
                              data-testid={`model-uninstall-confirm-btn-${m.id}`}
                              onClick={() => {
                                setConfirmUninstallId(null);
                                onUninstallModel(m.id);
                              }}
                            >
                              确认卸载
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}

            {tab === "rules" && (
              <>
                <div
                  className="setting-row setting-row-stacked"
                  data-testid="redaction-mode-setting"
                >
                  <div className="setting-row-head setting-row-head-center">
                    <div className="setting-title">脱敏输出模式</div>
                    <span
                      className={redactionMode === "mask" ? "pill-warn" : "pill-ok"}
                      data-testid="redaction-mode-reversibility-badge"
                    >
                      {redactionMode === "mask"
                        ? "不可逆 · 不生成 .wmap"
                        : "支持 100% 无损还原"}
                    </span>
                  </div>

                  <div
                    className="redaction-mode-grid"
                    role="radiogroup"
                    aria-label="脱敏输出模式"
                    data-testid="settings-redaction-mode-cards"
                  >
                    <label
                      className={`redaction-mode-card mode-synthetic ${
                        redactionMode === "synthetic" ? "selected" : ""
                      }`}
                      data-testid="settings-redaction-mode-card-synthetic"
                    >
                      <div className="redaction-mode-card-head">
                        <span className="redaction-mode-card-title">
                          <input
                            type="radio"
                            name="settingsRedactionMode"
                            checked={redactionMode === "synthetic"}
                            onChange={() => onChangeRedactionMode("synthetic")}
                          />
                          <span>仿真替换</span>
                        </span>
                        <span className="redaction-mode-rec-badge">推荐</span>
                      </div>
                      <div className="redaction-mode-card-desc">
                        离线零冲突替身，保留自然语境并可无损还原。
                      </div>
                      <div className="redaction-mode-card-scene">适合：AI 润色 / 总结</div>
                    </label>

                    <label
                      className={`redaction-mode-card ${
                        redactionMode === "placeholder" ? "selected" : ""
                      }`}
                      data-testid="settings-redaction-mode-card-placeholder"
                    >
                      <div className="redaction-mode-card-head">
                        <span className="redaction-mode-card-title">
                          <input
                            type="radio"
                            name="settingsRedactionMode"
                            checked={redactionMode === "placeholder"}
                            onChange={() => onChangeRedactionMode("placeholder")}
                          />
                          <span>占位符</span>
                        </span>
                      </div>
                      <div className="redaction-mode-card-desc">
                        标准编号标记，抗 AI 改写最强，精准无损还原。
                      </div>
                      <div className="redaction-mode-card-scene">适合：严格核对 / 防改写</div>
                    </label>

                    <label
                      className={`redaction-mode-card mode-mask ${
                        redactionMode === "mask" ? "selected" : ""
                      }`}
                      data-testid="settings-redaction-mode-card-mask"
                    >
                      <div className="redaction-mode-card-head">
                        <span className="redaction-mode-card-title">
                          <input
                            type="radio"
                            name="settingsRedactionMode"
                            checked={redactionMode === "mask"}
                            onChange={() => onChangeRedactionMode("mask")}
                          />
                          <span>不可逆掩码</span>
                        </span>
                      </div>
                      <div className="redaction-mode-card-desc">
                        星号遮蔽原文，不生成 .wmap 还原钥匙。
                      </div>
                      <div className="redaction-mode-card-scene">适合：对外公示 / 截图</div>
                    </label>
                  </div>

                  <div
                    className="setting-whitebox-example"
                    data-testid="redaction-mode-whitebox-example"
                  >
                    <span>示例：张伟明 · 星河科技有限公司 · 13812345678 →</span>
                    {redactionMode === "synthetic" ? (
                      <>
                        <span className="setting-whitebox-tok setting-whitebox-tok-syn">林致远</span>
                        <span className="setting-whitebox-tok setting-whitebox-tok-syn">
                          {keepEntitySuffix ? "启明科技有限公司" : "启明单位"}
                        </span>
                        <span className="setting-whitebox-tok setting-whitebox-tok-syn">13987654210</span>
                        <span>（离线零冲突替身 · 100% 无损还原）</span>
                      </>
                    ) : redactionMode === "placeholder" ? (
                      <>
                        <span className="setting-whitebox-tok">
                          {placeholderStyle === "lenticular" ? "【人01】" : "〔人01〕"}
                        </span>
                        <span className="setting-whitebox-tok">
                          {placeholderStyle === "lenticular" ? "【企01】" : "〔企01〕"}
                          {keepEntitySuffix ? "公司" : ""}
                        </span>
                        <span className="setting-whitebox-tok">
                          {placeholderStyle === "lenticular" ? "【号01】" : "〔号01〕"}
                        </span>
                        <span>（编号强锚定 · 抗 AI 改写最强）</span>
                      </>
                    ) : (
                      <>
                        <span className="setting-whitebox-tok setting-whitebox-tok-mask">张*明</span>
                        <span className="setting-whitebox-tok setting-whitebox-tok-mask">星河****公司</span>
                        <span className="setting-whitebox-tok setting-whitebox-tok-mask">138****5678</span>
                        <span>（不可逆星号遮蔽 · 不生成 .wmap 钥匙）</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="setting-row" data-testid="amount-scale-setting">
                  <div>
                    <div className="setting-title">金额缩放</div>
                    <div className="setting-desc">
                      脱敏文中的金额均显示为乘以倍率后的值，还原时自动换回原值。修改倍率不影响旧 .wmap 还原。
                    </div>
                    {amountProportionalScale && redactionMode !== "mask" ? (
                      <div data-testid="settings-amount-scale-controls">
                        <AmountScaleControl
                          variant="settings"
                          activeFactor={
                            fixedToScaleFactor(amountScaleCustomFactor) ??
                            amountScaleFactor ??
                            0.63
                          }
                          customFactorFixed={amountScaleCustomFactor}
                          sampleOrig="4850.5万元"
                          sampleLabel="示例："
                          onChangeCustomFactor={onChangeAmountScaleCustomFactor}
                          onReroll={onRerollAmountScaleFactor}
                          testIds={{
                            modeAuto: "settings-scale-auto-btn",
                            modeCustom: "settings-scale-custom-btn",
                            reroll: "settings-scale-reroll-btn",
                            input: "settings-scale-custom-input",
                            apply: "settings-scale-apply-btn",
                            error: "settings-scale-error",
                            warning: "settings-scale-warning",
                            whitebox: "settings-scale-whitebox",
                          }}
                        />
                      </div>
                    ) : (
                      <div className="setting-whitebox-example">
                        <span>示例：4850.5万元 →</span>
                        <span className="setting-whitebox-tok">
                          {placeholderStyle === "lenticular" ? "【金01】" : "〔金01〕"}万元
                        </span>
                        <span>（常规金额占位）</span>
                      </div>
                    )}
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-amount-scale-toggle"
                    disabled={redactionMode === "mask"}
                    checked={amountProportionalScale && redactionMode !== "mask"}
                    onChange={(e) => onToggleAmountProportionalScale(e.target.checked)}
                  />
                </div>

                <div className="setting-row" data-testid="link-alias-tokens-setting">
                  <div>
                    <div className="setting-title">词库别名组语义关联编号</div>
                    <div className="setting-desc">
                      同一词组的全称与简称共享主编号并用字母后缀区分，帮助 AI 明确识别为同一主体，同时还原时严格区分全称与简称。
                    </div>
                    <div className="setting-whitebox-example">
                      <span>示例：星河科技有限公司 | 星河科技 →</span>
                      {linkAliasTokens ? (
                        <>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【企01】" : "〔企01〕"}
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【企01a】" : "〔企01a〕"}
                          </span>
                          <span>（共指同一实体）</span>
                        </>
                      ) : (
                        <>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【企01】" : "〔企01〕"}
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【企02】" : "〔企02〕"}
                          </span>
                          <span>（独立递增编号）</span>
                        </>
                      )}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-link-alias-toggle"
                    checked={linkAliasTokens}
                    onChange={(e) => onToggleLinkAliasTokens(e.target.checked)}
                  />
                </div>

                <div className="setting-row" data-testid="keep-entity-suffix-setting">
                  <div>
                    <div className="setting-title">保留前后缀（通用前后缀不脱）</div>
                    <div className="setting-desc">
                      默认开启，同时作用于「占位符」与「仿真替换」两种可逆模式（「不可逆掩码」下禁用）。开启后，仿真模式保留法定机构前缀（如「中国共产党」）以及行业、机构、行政级别、小区/楼宇、日期量词、文号「号」与职务称谓等通用后缀，占位符模式保留通用类型后缀，便于外部 AI 准确理解语境；关闭后切入强隐匿全脱。人名姓氏、地名、证件、电话、银行卡、密钥与网址绝不保留任何原字符。
                    </div>
                    <div
                      className="setting-whitebox-example"
                      data-testid="keep-entity-suffix-whitebox"
                    >
                      <span>示例：中国共产党清河市委办公室 · 星河健康保险股份有限公司东岚分公司 · 龙和小区 · 陈局长 →</span>
                      {redactionMode === "mask" ? (
                        <>
                          <span className="setting-whitebox-tok">中国****公室</span>
                          <span className="setting-whitebox-tok">星河****公司</span>
                          <span className="setting-whitebox-tok">龙和****小区</span>
                          <span className="setting-whitebox-tok">陈*长</span>
                          <span>（不可逆掩码模式下自动禁用）</span>
                        </>
                      ) : redactionMode === "synthetic" ? (
                        keepEntitySuffix ? (
                          <>
                            <span className="setting-whitebox-tok">中国共产党明湖市委办公室</span>
                            <span className="setting-whitebox-tok">启明健康保险股份有限公司晨露分公司</span>
                            <span className="setting-whitebox-tok">云溪小区</span>
                            <span className="setting-whitebox-tok">陶局长</span>
                            <span>（仿真保留通用前后缀且 100% 可逆）</span>
                          </>
                        ) : (
                          <>
                            <span className="setting-whitebox-tok">雪松单位</span>
                            <span className="setting-whitebox-tok">启明单位</span>
                            <span className="setting-whitebox-tok">青松路101号</span>
                            <span className="setting-whitebox-tok">陶安澜</span>
                            <span>（仿真强隐匿，不暴露机构/行业/职务类型）</span>
                          </>
                        )
                      ) : keepEntitySuffix ? (
                        <>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【企01】" : "〔企01〕"}市委办公室
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【企02】" : "〔企02〕"}健康保险股份有限公司分公司
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【址01】" : "〔址01〕"}小区
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【人01】" : "〔人01〕"}局长
                          </span>
                          <span>（语义完整且 100% 可逆）</span>
                        </>
                      ) : (
                        <>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【企01】" : "〔企01〕"}
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【企02】" : "〔企02〕"}
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【址01】" : "〔址01〕"}
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【人01】" : "〔人01〕"}
                          </span>
                          <span>（强隐匿全脱）</span>
                        </>
                      )}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-keep-suffix-toggle"
                    disabled={redactionMode === "mask"}
                    checked={keepEntitySuffix && redactionMode !== "mask"}
                    onChange={(e) => onToggleKeepEntitySuffix(e.target.checked)}
                  />
                </div>

                <div
                  className={`setting-row ${
                    redactionMode !== "placeholder" ? "setting-row-context-muted" : ""
                  }`}
                  data-testid="placeholder-style-setting"
                >
                  <div>
                    <div className="setting-title setting-title-inline">
                      <span>占位符括号样式</span>
                      {redactionMode !== "placeholder" && (
                        <span
                          className="setting-context-pill"
                          data-testid="placeholder-style-context-hint"
                        >
                          仅占位符模式生效
                        </span>
                      )}
                    </div>
                    <div className="setting-desc">
                      默认六角括号抗 AI 改写能力更强，可按使用习惯切换方头括号。
                    </div>
                  </div>
                  <select
                    className="select"
                    value={placeholderStyle}
                    onChange={(e) => onChangePlaceholderStyle(e.target.value as PlaceholderStyle)}
                  >
                    <option value="hex">〔企01〕（推荐）</option>
                    <option value="lenticular">【企01】</option>
                  </select>
                </div>

                <div className="setting-row setting-row-stacked" data-testid="custom-tags-section">
                  <div>
                    <div className="setting-title">自定义脱敏标签</div>
                    <div className="setting-desc">
                      新增单个中文汉字代号（如「合 · 合同号」），脱敏时生成{" "}
                      <code>{placeholderStyle === "lenticular" ? "【合01】" : "〔合01〕"}</code>
                      ，并同步显示在划词浮层「更多」与词库分类中。删除标签不会影响已入库词条与历史还原。
                    </div>
                  </div>
                  <div className="custom-tags-form">
                    <input
                      className="input custom-tag-code-input"
                      data-testid="custom-tag-code-input"
                      placeholder="单字"
                      maxLength={2}
                      value={newTagCode}
                      onChange={(e) => {
                        setNewTagCode(e.target.value);
                        if (customTagError) setCustomTagError(null);
                      }}
                      onKeyDown={(e) => e.key === "Enter" && handleAddCustomTag()}
                    />
                    <input
                      className="input custom-tag-label-input"
                      data-testid="custom-tag-label-input"
                      placeholder="标签名称（如：合同号）"
                      maxLength={10}
                      value={newTagLabel}
                      onChange={(e) => {
                        setNewTagLabel(e.target.value);
                        if (customTagError) setCustomTagError(null);
                      }}
                      onKeyDown={(e) => e.key === "Enter" && handleAddCustomTag()}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-testid="custom-tag-add-btn"
                      onClick={handleAddCustomTag}
                    >
                      添加
                    </button>
                  </div>
                  {customTagError && (
                    <div className="custom-tag-error" data-testid="custom-tag-error">
                      {customTagError}
                    </div>
                  )}
                  {customTags.length > 0 && (
                    <div className="custom-tags-list" data-testid="custom-tags-list">
                      {customTags.map((t) => (
                        <span
                          key={t.code}
                          className="custom-tag-chip"
                          data-testid={`custom-tag-chip-${t.code}`}
                        >
                          <span className="custom-tag-chip-code">{t.code}</span>
                          <span className="custom-tag-chip-label">{t.label}</span>
                          <span className="custom-tag-chip-preview">
                            {placeholderStyle === "lenticular" ? `【${t.code}01】` : `〔${t.code}01〕`}
                          </span>
                          <button
                            type="button"
                            className="custom-tag-chip-remove"
                            data-testid={`custom-tag-remove-${t.code}`}
                            aria-label={`删除自定义标签 ${t.label}`}
                            onClick={() => handleRemoveCustomTag(t.code)}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">金额仅脱数字、保留“万元/亿元”量词</div>
                    <div className="setting-desc">
                      防止 AI 改写后还原出现“4850万元万元”叠词，默认强制开启。
                    </div>
                  </div>
                  <input type="checkbox" checked disabled />
                </div>

                <div className="setting-row" data-testid="region-merge-adjacent-setting">
                  <div>
                    <div className="setting-title">合并连续多级地域名</div>
                    <div className="setting-desc">
                      将紧邻且行政层级严格递降的地域（含词库与内置规则，省 → 市/州 → 区/县 → 乡/镇/街道 → 村/社区）合并为单个标记，减少相邻占位符被外部 AI 改写；关闭后按行政级别独立编号以保留父子地名共指。
                    </div>
                    <div className="setting-whitebox-example" data-testid="region-merge-whitebox-example">
                      <span>示例：清澜省明湖市青松县晨曦镇 →</span>
                      {regionMergeAdjacent ? (
                        <>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【区01】" : "〔区01〕"}
                          </span>
                          <span>（词库与内置规则统一合并为完整地名）</span>
                        </>
                      ) : (
                        <>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【区01】" : "〔区01〕"}
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【区02】" : "〔区02〕"}
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【区03】" : "〔区03〕"}
                          </span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【区04】" : "〔区04〕"}
                          </span>
                          <span>（按层级独立编号）</span>
                        </>
                      )}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="region-merge-adjacent-toggle"
                    checked={regionMergeAdjacent}
                    onChange={(e) => onToggleRegionMergeAdjacent(e.target.checked)}
                  />
                </div>

                <div className="setting-row" data-testid="region-merge-org-suffix-setting">
                  <div>
                    <div className="setting-title">党政与公共机构整词识别</div>
                    <div className="setting-desc">
                      默认开启，并与顶部「单位 → 党政与公共机构」双向同步。统一识别党委、政府、人大、政协、纪检监察、司法、民主党派与群团、垂管及议事协调机构（覆盖全称、简称与乡镇街道），整词脱敏为单位标记；即使关闭顶部「地域」也不影响公共机构识别，且不会误脱散落裸地名。关闭后保留「地域标记 + 明文后缀」，便于外部 AI 识别机构角色。泛化前缀或泛化后缀白名单（如中国共产党、发改委、宣传部）仅保护单独出现；如需放行特定具体机关，请将完整名称加入白名单。
                    </div>
                    <div
                      className="setting-whitebox-example"
                      data-testid="region-merge-org-whitebox-example"
                    >
                      <span>示例：中共明湖市委宣传部、明湖市人民政府 →</span>
                      {regionMergeOrgSuffix ? (
                        <>
                          <span className="setting-whitebox-tok setting-whitebox-tok-org">
                            {placeholderStyle === "lenticular" ? "【企01】" : "〔企01〕"}
                          </span>
                          <span>、</span>
                          <span className="setting-whitebox-tok setting-whitebox-tok-org">
                            {placeholderStyle === "lenticular" ? "【企02】" : "〔企02〕"}
                          </span>
                          <span>（整词升级为单位标记）</span>
                        </>
                      ) : (
                        <>
                          <span>中共</span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【区01】" : "〔区01〕"}
                          </span>
                          <span>委宣传部、</span>
                          <span className="setting-whitebox-tok">
                            {placeholderStyle === "lenticular" ? "【区01】" : "〔区01〕"}
                          </span>
                          <span>人民政府（保留机构后缀与地域关联）</span>
                        </>
                      )}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="region-merge-org-suffix-toggle"
                    checked={regionMergeOrgSuffix}
                    onChange={(e) => onToggleRegionMergeOrgSuffix(e.target.checked)}
                  />
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">将本地模型新发现词自动加入词库</div>
                    <div className="setting-desc">
                      默认关闭（推荐在预览区底部人工勾选收纳）。开启后自动词条将带“模型自动”标签。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoAddModelTerms}
                    onChange={(e) => onToggleAutoAddModelTerms(e.target.checked)}
                  />
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">复制时默认附带防改写提示</div>
                    <div className="setting-desc">
                      在复制脱敏文本末尾追加一行提示，告知外部 AI 原样保留占位标记。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={appendGuardPrompt}
                    onChange={(e) => onToggleAppendGuard(e.target.checked)}
                  />
                </div>

                <div
                  className="setting-row setting-row-stacked"
                  data-testid="legacy-import-prompt-setting"
                >
                  <div>
                    <div className="setting-title">导入老版文件（.doc / .xls / .ppt 等）</div>
                  </div>
                  <div
                    className="legacy-policy-radio-list"
                    role="radiogroup"
                    aria-label="导入老版文件时的提醒"
                  >
                    {(
                      [
                        {
                          value: "ask_on_degraded",
                          title: "排版可能有变化时提醒（推荐）",
                        },
                        { value: "always_ask", title: "每次都提醒" },
                        { value: "never", title: "不提醒", desc: "读不了的文件仍会提示" },
                      ] as const
                    ).map((opt) => (
                      <label
                        key={opt.value}
                        className={`legacy-policy-card ${
                          legacyImportPromptMode === opt.value ? "selected" : ""
                        }`}
                        data-testid={`legacy-prompt-mode-${opt.value}`}
                      >
                        <input
                          type="radio"
                          name="legacyImportPromptMode"
                          checked={legacyImportPromptMode === opt.value}
                          onChange={() => onChangeLegacyImportPromptMode(opt.value)}
                        />
                        <div className="legacy-policy-card-body">
                          <div className="legacy-policy-card-title">{opt.title}</div>
                          {"desc" in opt && (
                            <div className="legacy-policy-card-desc">{opt.desc}</div>
                          )}
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">
                      全局快捷键唤起「剪贴板速脱」（
                      {navigator.userAgent.toLowerCase().includes("windows")
                        ? globalShortcut
                        : globalShortcut.replace("Alt+", "Option+")}
                      ）
                    </div>
                    <div className="setting-desc">
                      在任意软件复制文本后，按全局快捷键或点击系统托盘图标即可极速脱敏并写回剪贴板。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="global-shortcut-toggle"
                    checked={globalShortcutEnabled}
                    onChange={(e) => onToggleGlobalShortcut(e.target.checked)}
                  />
                </div>
              </>
            )}

            {tab === "security" && (
              <>
                <div className="setting-row">
                  <div>
                    <div className="setting-title">严格纯离线模式</div>
                    <div className="setting-desc">
                      开启后不能在线下载模型、自动更新和提交问题反馈，软件零网络请求；扩展模型仅支持通过「手动导入」安装。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="strict-offline-toggle"
                    checked={strictOfflineMode}
                    onChange={(e) => onToggleStrictOffline(e.target.checked)}
                  />
                </div>

                <div className="setting-row setting-row-stacked" data-testid="mapping-history-storage-setting">
                  <div className="setting-row-head">
                    <div>
                      <div className="setting-title">会话映射与剪贴板历史存储策略</div>
                      <div className="setting-desc">
                        文档批量脱敏的对照表永不写入本地历史文件（仅按需导出加密 <code>.wmap</code>）。剪贴板速脱历史可按需选择：
                      </div>
                    </div>
                    <span
                      className={mappingHistoryStorage === "memory_only" ? "pill-ok" : "pill-warn"}
                      data-testid="mapping-history-mode-badge"
                    >
                      {mappingHistoryStorage === "memory_only" ? "纯内存 · 零落盘" : "AES-256-GCM 加密留存"}
                    </span>
                  </div>

                  <div className="security-mode-grid">
                    <label
                      className={`security-mode-card ${mappingHistoryStorage === "memory_only" ? "selected" : ""}`}
                      data-testid="history-mode-memory-only"
                    >
                      <div className="security-mode-card-head">
                        <input
                          type="radio"
                          name="mappingHistoryStorage"
                          checked={mappingHistoryStorage === "memory_only"}
                          onChange={() => onChangeMappingHistoryStorage("memory_only")}
                        />
                        <span>纯内存模式（推荐 · 默认）</span>
                      </div>
                      <div className="security-mode-card-desc">
                        所有对照映射仅驻留当前会话内存，退出或点击「阅后即焚」即销毁，磁盘 0 明文历史残留。
                      </div>
                    </label>
                    <label
                      className={`security-mode-card ${mappingHistoryStorage === "encrypted_local" ? "selected" : ""}`}
                      data-testid="history-mode-encrypted-local"
                    >
                      <div className="security-mode-card-head">
                        <input
                          type="radio"
                          name="mappingHistoryStorage"
                          checked={mappingHistoryStorage === "encrypted_local"}
                          onChange={() => onChangeMappingHistoryStorage("encrypted_local")}
                        />
                        <span>本地加密留存剪贴板历史</span>
                      </div>
                      <div className="security-mode-card-desc">
                        仅对「剪贴板速脱」使用本机密钥 + AES-256-GCM 加密保存（最近 30 条 / 7 天，权限 0600）。
                      </div>
                    </label>
                  </div>

                  <div className="export-storage-row" data-testid="mapping-history-status-row">
                    <span className="export-storage-meta">
                      {mappingHistoryStorage === "memory_only"
                        ? `当前磁盘明文历史：0 条 · 会话内存缓存 ${mappingHistoryStats?.memoryEntries ?? 0} 条`
                        : `当前加密留存 ${mappingHistoryStats?.encryptedDiskEntries ?? 0} 条（0 明文落盘）· 会话内存 ${mappingHistoryStats?.memoryEntries ?? 0} 条`}
                    </span>
                    <button
                      className="btn btn-sm"
                      type="button"
                      data-testid="clear-mapping-history-btn"
                      onClick={onClearMappingHistory}
                    >
                      立即清空历史
                    </button>
                  </div>
                </div>

                <div className="setting-row" data-testid="post-export-audit-setting">
                  <div>
                    <div className="setting-title">导出后自动执行「零残留反向自检」</div>
                    <div className="setting-desc">
                      批量脱敏导出落盘后，自动解压复核 Office 全部内部 XML、关系表及嵌套图表源表，校验本次脱敏原文 0 残留。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="post-export-audit-toggle"
                    checked={postExportAuditEnabled}
                    onChange={(e) => onTogglePostExportAudit(e.target.checked)}
                  />
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">本地离线模型目录</div>
                    <div className="setting-desc">
                      ~/.wredaction/models（可将内网 U 盘离线包放入该目录）
                    </div>
                  </div>
                  <button className="btn btn-sm" onClick={onOpenModelsDir}>
                    打开目录
                  </button>
                </div>

                <div className="setting-row setting-row-stacked" data-testid="export-folder-setting">
                  <div className="setting-row-head">
                    <div>
                      <div className="setting-title">导出后自动打开所在文件夹</div>
                      <div className="setting-desc">
                        在 macOS Finder 或 Windows 资源管理器中高亮选中导出文件，方便直接拖拽分享。
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoOpenFolder}
                      onChange={(e) => onToggleAutoOpenFolder(e.target.checked)}
                    />
                  </div>

                  <div className="export-dir-panel">
                    <div className="export-dir-top">
                      <div className="export-dir-label-row">
                        <span className="export-dir-label">默认导出目录</span>
                        {exportDirInfo.isCustom && (
                          <span className="export-dir-badge" data-testid="export-dir-custom-badge">
                            已自定义
                          </span>
                        )}
                      </div>
                      <div className="export-dir-actions">
                        <button
                          className="btn btn-sm"
                          type="button"
                          onClick={onOpenExportDir}
                          data-testid="open-export-dir-btn"
                        >
                          打开目录
                        </button>
                        <button
                          className="btn btn-sm"
                          type="button"
                          onClick={onChangeExportDir}
                          data-testid="change-export-dir-btn"
                        >
                          更换目录
                        </button>
                        {exportDirInfo.isCustom && (
                          <button
                            className="btn btn-sm btn-ghost"
                            type="button"
                            onClick={onResetExportDir}
                            data-testid="reset-export-dir-btn"
                          >
                            恢复默认
                          </button>
                        )}
                      </div>
                    </div>
                    <div
                      className="export-dir-path"
                      title={exportDirInfo.effectiveDir}
                      data-testid="export-dir-path"
                    >
                      {exportDirInfo.effectiveDir}
                    </div>
                    <div className="export-dir-subdirs">
                      本目录仅存放每次脱敏生成的独立任务文件夹（含 <code>脱敏稿</code>、
                      <code>已还原</code>、<code>还原钥匙.wmap</code>
                      ），可放心全选清空或整包删除；自定义词库自动保存在软件内。
                    </div>
                    <div className="export-storage-row" data-testid="export-storage-row">
                      <span className="export-storage-meta">
                        {exportStorageStats
                          ? `当前共 ${exportStorageStats.batchCount} 个任务文件夹（${
                              exportStorageStats.totalBytes >= 1024 * 1024
                                ? `${(exportStorageStats.totalBytes / (1024 * 1024)).toFixed(1)} MB`
                                : `${Math.max(1, Math.round(exportStorageStats.totalBytes / 1024))} KB`
                            }）`
                          : "任务文件夹可随时整包删除，不影响本机词库"}
                        {exportStorageStats && exportStorageStats.oldBatchCount > 0
                          ? ` · 其中 ${exportStorageStats.oldBatchCount} 个超过 ${exportStorageStats.olderThanDays} 天`
                          : ""}
                      </span>
                      <button
                        className="btn btn-sm"
                        type="button"
                        disabled={
                          cleaningOldBatches ||
                          !exportStorageStats ||
                          exportStorageStats.oldBatchCount === 0
                        }
                        onClick={onCleanupOldBatches}
                        data-testid="cleanup-old-batches-btn"
                        title="将超过 30 天的旧任务文件夹移入系统回收站，绝不影响自定义词库与配置"
                      >
                        {cleaningOldBatches
                          ? "清理中…"
                          : exportStorageStats && exportStorageStats.oldBatchCount > 0
                            ? `清理 ${exportStorageStats.olderThanDays} 天前任务（移入回收站）`
                            : "暂无 30 天前旧任务"}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">导出自定义词库 (.toml)</div>
                    <div className="setting-desc">
                      软件内自定义必脱词库与白名单修改已自动保存，无需日常导出；仅在换电脑备份或发给同事时点击另存为。
                    </div>
                  </div>
                  <button className="btn btn-sm" type="button" onClick={onExportDepartmentToml}>
                    另存为自定义词库 (.toml)
                  </button>
                </div>
              </>
            )}

            {tab === "general" && (
              <>
                <div className="setting-row" data-testid="theme-mode-setting">
                  <div>
                    <div className="setting-title">外观主题</div>
                    <div className="setting-desc">
                      默认跟随系统深浅色，支持无闪烁即时切换。
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 10, fontSize: 13.5 }}>
                    {(
                      [
                        { value: "system", label: "跟随系统" },
                        { value: "light", label: "浅色" },
                        { value: "dark", label: "深色" },
                      ] as const
                    ).map((opt) => (
                      <label key={opt.value} className="checkbox-row">
                        <input
                          type="radio"
                          data-testid={`theme-mode-${opt.value}`}
                          checked={themeMode === opt.value}
                          onChange={() => onChangeThemeMode(opt.value)}
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="setting-row" data-testid="placeholder-color-setting">
                  <div>
                    <div className="setting-title">占位符着色方式</div>
                    <div className="setting-desc">
                      默认按识别来源着色（词库 / 正则 / 模型），也可切换为按实体类别着色。
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 10, fontSize: 13.5 }}>
                    {(
                      [
                        { value: "source", label: "按来源（默认）" },
                        { value: "category", label: "按类别" },
                      ] as const
                    ).map((opt) => (
                      <label key={opt.value} className="checkbox-row">
                        <input
                          type="radio"
                          data-testid={`placeholder-color-${opt.value}`}
                          checked={placeholderColorMode === opt.value}
                          onChange={() => onChangePlaceholderColorMode(opt.value)}
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <DropEffectSettingsSection
                  enabled={dropEffectEnabled}
                  style={dropEffectStyle}
                  soundEnabled={dropEffectSoundEnabled}
                  onToggleEnabled={onToggleDropEffectEnabled}
                  onChangeStyle={onChangeDropEffectStyle}
                  onToggleSound={onToggleDropEffectSound}
                />

                <div className="update-section" data-testid="software-update-section">
                  <div className="update-section-head">
                    <div className="update-section-title-group">
                      <span className="setting-title" style={{ marginBottom: 0 }}>
                        软件更新
                      </span>
                      <span className="pill-version" data-testid="app-version-label">
                        当前版本 v{appVersion}
                      </span>
                      {strictOfflineMode && (
                        <span className="pill-strict">严格纯离线 · 已禁用联网更新</span>
                      )}
                    </div>
                    <button
                      className="btn btn-sm"
                      data-testid="check-update-btn"
                      disabled={
                        strictOfflineMode ||
                        updateStatus.kind === "checking" ||
                        updateStatus.kind === "downloading"
                      }
                      title={
                        strictOfflineMode
                          ? "已由严格纯离线模式禁用，关闭后可手动检查更新"
                          : "向官方更新清单检查新版本"
                      }
                      onClick={onCheckForUpdate}
                    >
                      {updateStatus.kind === "checking"
                        ? "检查中…"
                        : updateStatus.kind === "downloading"
                        ? "下载中…"
                        : "检查更新"}
                    </button>
                  </div>

                  <div className="setting-row update-toggle-row">
                    <div>
                      <div className="setting-title">启动时自动检测更新</div>
                      <div className="setting-desc">
                        {strictOfflineMode ? (
                          <span className="update-offline-hint" data-testid="update-offline-hint">
                            当前已开启严格纯离线模式，软件自动更新已禁用（零外网请求）。关闭严格纯离线模式后可恢复自动检测。
                          </span>
                        ) : (
                          "启动后静默检查并后台下载经 Ed25519 签名校验的新版本，就绪后顶部轻量提示，不打断当前脱敏会话。"
                        )}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      data-testid="auto-check-updates-toggle"
                      checked={autoCheckUpdates}
                      disabled={strictOfflineMode}
                      onChange={(e) => onToggleAutoCheckUpdates(e.target.checked)}
                    />
                  </div>

                  {updateStatus.kind === "checking" && (
                    <div className="update-status-note" data-testid="update-status-checking">
                      正在检查新版本…
                    </div>
                  )}

                  {updateStatus.kind === "downloading" && (() => {
                    const pct =
                      updateStatus.totalBytes && updateStatus.totalBytes > 0
                        ? Math.min(
                            100,
                            Math.round((updateStatus.downloadedBytes / updateStatus.totalBytes) * 100)
                          )
                        : null;
                    return (
                      <div className="download-progress-box" data-testid="update-progress-box">
                        <div className="download-progress-track">
                          <div
                            className="download-progress-fill"
                            style={{ width: `${pct ?? 100}%` }}
                          />
                        </div>
                        <div className="download-progress-meta">
                          <span>
                            正在下载新版本 v{updateStatus.version}…
                            {pct !== null ? ` ${pct}%` : ""}
                          </span>
                          <span>
                            {updateStatus.totalBytes
                              ? `${formatBytes(updateStatus.downloadedBytes)} / ${formatBytes(
                                  updateStatus.totalBytes
                                )}`
                              : formatBytes(updateStatus.downloadedBytes)}
                          </span>
                        </div>
                      </div>
                    );
                  })()}

                  {updateStatus.kind === "ready_to_install" && (
                    <div className="update-ready-box" data-testid="update-ready-box">
                      <div className="update-ready-head">
                        <div>
                          <div className="update-ready-title">
                            <span>发现新版本 v{updateStatus.version} 并已下载就绪</span>
                            <button
                              type="button"
                              className="update-release-link"
                              data-testid="settings-update-release-notes-btn"
                              data-release-url={buildReleaseNotesUrl(updateStatus.version)}
                              title={`在浏览器查看 v${updateStatus.version} 发行说明（${buildReleaseNotesUrl(updateStatus.version)}）`}
                              onClick={() => onOpenReleaseNotes(updateStatus.version)}
                            >
                              <span>查看发行说明</span>
                              <svg
                                viewBox="0 0 12 12"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.4"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M4.5 2.5h5v5" />
                                <path d="M9.5 2.5L3 9" />
                              </svg>
                            </button>
                          </div>
                          <div className="setting-desc">
                            已完成 Ed25519 签名校验，重启应用即可完成覆盖安装。
                          </div>
                        </div>
                        <button
                          className="btn btn-sm btn-primary"
                          data-testid="settings-install-update-btn"
                          disabled={installingUpdate}
                          onClick={onInstallReadyUpdate}
                        >
                          {installingUpdate ? "正在重启更新…" : "立即重启更新"}
                        </button>
                      </div>
                      {updateStatus.notes && updateStatus.notes.trim() && (
                        <div className="update-release-notes" data-testid="update-release-notes">
                          {updateStatus.notes.trim()}
                        </div>
                      )}
                    </div>
                  )}

                  {updateStatus.kind === "up_to_date" && (
                    <div className="update-status-ok" data-testid="update-status-uptodate">
                      当前已是最新版本（v{appVersion}）
                    </div>
                  )}

                  {updateStatus.kind === "blocked_by_offline_mode" && (
                    <div className="update-status-note" data-testid="update-status-blocked">
                      已开启严格纯离线模式，自动更新检查已拦截。
                    </div>
                  )}

                  {updateStatus.kind === "error" && (
                    <div className="download-error-box" data-testid="update-status-error">
                      <span className="download-error-text">{updateStatus.message}</span>
                      {!strictOfflineMode && (
                        <button className="btn btn-sm" onClick={onCheckForUpdate}>
                          重试
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="setting-row" data-testid="settings-disclaimer-row">
                  <div>
                    <div className="setting-title">安全合规与免责声明</div>
                    <div className="setting-desc">
                      仅首次使用或声明条款更新时需确认，日常启动与常规更新不再重复弹出；可随时在此或主界面右下角点击查看。
                    </div>
                  </div>
                  <button
                    className="btn btn-sm"
                    type="button"
                    data-testid="settings-view-disclaimer-btn"
                    onClick={onOpenDisclaimer}
                  >
                    查看免责声明
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="sheet-footer">
          <button className="btn btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
};

interface ExportSheetProps {
  open: boolean;
  docs: QueueDoc[];
  resultsMap: Record<string, DocRedactionResult>;
  reviewedTerms: ReadonlySet<string>;
  onReviewDoc: (docId: string) => void;
  scrubOfficeMetadata: boolean;
  redactExportFilename: boolean;
  redactionMode?: RedactionMode;
  metadataSummaries: DocumentMetadataSummary[];
  exporting?: boolean;
  exportCancelling?: boolean;
  exportProgress?: BatchOperationProgress | null;
  exportStageNote?: string | null;
  sessionPassphrase?: string;
  onClearSessionPassphrase?: () => void;
  onCancelExport?: () => void;
  onToggleScrubOfficeMetadata: (checked: boolean) => void;
  onToggleRedactExportFilename: (checked: boolean) => void;
  onClose: () => void;
  onConfirmExport: (
    alsoExportWmap: boolean,
    passphrase: string,
    customStems: Record<string, string>
  ) => void;
  onGoToRestoreDemo: () => void;
}

function renderTokenizedStem(stem: string): React.ReactNode {
  const parts = stem.split(/(〔[^〕]+〕|【[^】]+】)/g);
  return parts.map((part, idx) =>
    /^(?:〔[^〕]+〕|【[^】]+】)$/.test(part) ? (
      <span key={idx} className="export-file-tok">
        {part}
      </span>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const ExportSheet: React.FC<ExportSheetProps> = ({
  open,
  docs,
  resultsMap,
  reviewedTerms,
  onReviewDoc,
  scrubOfficeMetadata,
  redactExportFilename,
  redactionMode = "placeholder",
  metadataSummaries,
  exporting = false,
  exportCancelling = false,
  exportProgress = null,
  exportStageNote = null,
  sessionPassphrase = "",
  onClearSessionPassphrase,
  onCancelExport,
  onToggleScrubOfficeMetadata,
  onToggleRedactExportFilename,
  onClose,
  onConfirmExport,
  onGoToRestoreDemo,
}) => {
  const [alsoWmap, setAlsoWmap] = useState(true);
  const [passphrase, setPassphrase] = useState("");
  const [passphraseFromSession, setPassphraseFromSession] = useState(false);
  const [customStems, setCustomStems] = useState<Record<string, string>>({});
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [showMetaDetail, setShowMetaDetail] = useState(false);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setPassphrase("");
      setPassphraseFromSession(false);
      setEditingDocId(null);
      setEditingValue("");
      setCustomStems({});
      setShowMetaDetail(false);
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      if (sessionPassphrase) {
        setPassphrase(sessionPassphrase);
        setPassphraseFromSession(true);
      } else {
        setPassphrase("");
        setPassphraseFromSession(false);
      }
    }
  }, [open, sessionPassphrase]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (exporting) {
          e.preventDefault();
          return;
        }
        if (editingDocId) {
          e.preventDefault();
          setEditingDocId(null);
          return;
        }
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, editingDocId, exporting, onClose]);

  const backdropDismiss = useBackdropDismiss(() => {
    if (!exporting) onClose();
  });

  if (!open) return null;

  const selected = docs.filter((d) => d.selected);
  const skippedSecret = docs.filter(
    (d) => !d.selected && (resultsMap[d.id]?.secretHits.length ?? 0) > 0
  );
  const pending = selected.map((d) => ({
    id: d.id,
    count: countSuspects(resultsMap[d.id]?.segments, reviewedTerms),
  }));
  const pendingTotal = pending.reduce((sum, p) => sum + p.count, 0);

  const selectedFilenameState = selected.map((d) => {
    const origStem = splitFilenameStem(d.name) || "文档";
    const autoRedactedStem = resultsMap[d.id]?.redactedNameStem?.trim() || origStem;
    const hasSensitiveInName = autoRedactedStem !== origStem;
    const customStem = customStems[d.id];
    const effectiveStem = computeEffectiveExportStem(
      d.name,
      autoRedactedStem,
      redactExportFilename,
      customStem
    );
    return {
      doc: d,
      origStem,
      autoRedactedStem,
      hasSensitiveInName,
      isCustom: customStem !== undefined,
      effectiveStem,
      isChanged: effectiveStem !== origStem,
      targetExt: exportExt(d.ext),
    };
  });

  const sensitiveUnredactedCount = !redactExportFilename
    ? selectedFilenameState.filter((s) => s.hasSensitiveInName && !s.isCustom).length
    : 0;
  const hasManualRename = selectedFilenameState.some((s) => s.isCustom);

  const allMetaItems = metadataSummaries.flatMap((s) => s.items);
  const totalEmbeddedImages = metadataSummaries.reduce(
    (sum, s) => sum + (s.imageCount ?? 0),
    0
  );
  const previewMetaDetails = Array.from(new Set(allMetaItems.map((i) => i.detail))).slice(0, 4);

  const groupedMetaDetails: Array<{ label: string; value: string }> = [];
  if (allMetaItems.length > 0) {
    const docPropItems = allMetaItems.filter((i) =>
      ["author", "last_modified_by", "title", "subject", "keywords", "company", "manager", "custom_prop"].includes(
        i.kind
      )
    );
    const reviewItems = allMetaItems.filter((i) =>
      ["comments", "revisions", "annotation_author", "notes"].includes(i.kind)
    );
    const hiddenCarrierItems = allMetaItems.filter((i) =>
      ["sheet_names", "pivot_cache", "embedded_xlsx", "custom_xml", "charts_diagrams", "slide_masters", "header_footer"].includes(
        i.kind
      )
    );
    const noteItems = allMetaItems.filter((i) =>
      ["footnotes", "endnotes"].includes(i.kind)
    );
    const thumbItems = allMetaItems.filter((i) => i.kind === "thumbnail");
    const otherItems = allMetaItems.filter(
      (i) =>
        !docPropItems.includes(i) &&
        !reviewItems.includes(i) &&
        !hiddenCarrierItems.includes(i) &&
        !noteItems.includes(i) &&
        !thumbItems.includes(i)
    );
    if (docPropItems.length > 0) {
      groupedMetaDetails.push({
        label: "文档属性",
        value: Array.from(new Set(docPropItems.map((i) => i.detail))).join("、"),
      });
    }
    if (hiddenCarrierItems.length > 0) {
      groupedMetaDetails.push({
        label: "隐形载体与表源",
        value: Array.from(new Set(hiddenCarrierItems.map((i) => i.detail))).join("、"),
      });
    }
    if (reviewItems.length > 0) {
      groupedMetaDetails.push({
        label: "批注与修订",
        value: Array.from(new Set(reviewItems.map((i) => i.detail))).join("、"),
      });
    }
    if (noteItems.length > 0) {
      groupedMetaDetails.push({
        label: "脚注 / 尾注",
        value: Array.from(new Set(noteItems.map((i) => i.detail))).join("、"),
      });
    }
    if (thumbItems.length > 0) {
      groupedMetaDetails.push({
        label: "缩略图",
        value: "文档预览缩略图（导出时移除）",
      });
    }
    if (otherItems.length > 0) {
      groupedMetaDetails.push({
        label: "其他隐藏项",
        value: Array.from(new Set(otherItems.map((i) => i.detail))).join("、"),
      });
    }
  }

  const firstEffective = selectedFilenameState[0]?.effectiveStem ?? "批量任务";
  const firstExt = selectedFilenameState[0]?.targetExt ?? "docx";
  const folderStemPreview = Array.from(firstEffective).slice(0, 28).join("");
  const batchFolderPreview =
    selectedFilenameState.length > 1
      ? `YYYYMMDD_HHMM_${folderStemPreview}等${selectedFilenameState.length}份`
      : `YYYYMMDD_HHMM_${folderStemPreview}`;

  const commitInlineRename = (docId: string) => {
    const trimmed = editingValue.trim();
    if (trimmed) {
      setCustomStems((prev) => ({ ...prev, [docId]: trimmed }));
    }
    setEditingDocId(null);
    setEditingValue("");
  };

  return (
    <div className="sheet-backdrop" {...backdropDismiss}>
      <div className="sheet export-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <span>批量脱敏导出 ({selected.length} 份)</span>
          <button
            className="btn btn-sm btn-ghost"
            disabled={exporting}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <div className="sheet-body">
          {skippedSecret.length > 0 && (
            <div className="secret-banner" style={{ borderRadius: 6, marginBottom: 12 }}>
              已自动跳过 {skippedSecret.length} 份含密级标识文档（
              {skippedSecret.map((d) => d.name).join("、")}）。
            </div>
          )}
          {pendingTotal > 0 && (
            <div className="suspect-notice" data-testid="export-suspect-notice">
              <span>还有 {pendingTotal} 处待确认，直接导出会保留原文。</span>
            </div>
          )}

          <div className="filename-opt-bar" data-testid="filename-redact-box">
            <label className="checkbox-row">
              <input
                type="checkbox"
                data-testid="redact-filename-toggle"
                checked={redactExportFilename}
                onChange={(e) => onToggleRedactExportFilename(e.target.checked)}
              />
              <span>同步脱敏导出文件名（按同一规则替换敏感词，无敏感词则保留原名）</span>
            </label>
            {sensitiveUnredactedCount > 0 && (
              <div className="export-warn-inline" data-testid="filename-sensitive-warning">
                已保留原文件名：其中 {sensitiveUnredactedCount} 个文件名含敏感词，发送外部 AI 前请留意。
              </div>
            )}
          </div>

          <div
            style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: hasManualRename ? 6 : 14 }}
            data-testid="export-file-list"
          >
            {selectedFilenameState.map((row) => {
              const isEditing = editingDocId === row.doc.id;
              const fidelityBadge = formatFidelityBadgeInfo(
                resolveDocFormatFidelity(row.doc),
                row.doc.ext
              );
              return (
                <div key={row.doc.id} className="dict-row" data-testid={`export-file-row-${row.doc.id}`}>
                  {isEditing ? (
                    <div className="export-rename-inline">
                      <input
                        className="input"
                        data-testid={`export-rename-input-${row.doc.id}`}
                        value={editingValue}
                        autoFocus
                        aria-label="自定义导出文件名"
                        onChange={(e) => setEditingValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitInlineRename(row.doc.id);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setEditingDocId(null);
                          }
                        }}
                      />
                      <span className="pane-meta">_已脱敏.{row.targetExt}</span>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        data-testid={`export-rename-save-${row.doc.id}`}
                        onClick={() => commitInlineRename(row.doc.id)}
                      >
                        确定
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setEditingDocId(null)}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="export-file-main">
                        <div className="export-file-name-line" data-testid={`export-output-name-${row.doc.id}`}>
                          <span>
                            {renderTokenizedStem(row.effectiveStem)}_已脱敏.{row.targetExt}
                          </span>
                          <span
                            className={`fidelity-badge fidelity-${fidelityBadge.tone}`}
                            data-testid={`export-fidelity-badge-${row.doc.id}`}
                            title={fidelityBadge.title}
                          >
                            {fidelityBadge.label}
                          </span>
                          {row.isCustom && <span className="export-custom-badge">已手动改名</span>}
                        </div>
                        {row.isChanged && (
                          <div className="export-file-orig-line" data-testid={`export-orig-name-${row.doc.id}`}>
                            原名：<del>{row.origStem}</del>.{row.doc.ext}
                          </div>
                        )}
                      </div>
                      <div className="export-row-actions">
                        <span className="pane-meta">
                          {resultsMap[row.doc.id]?.mappings.length ?? 0} 处脱敏
                        </span>
                        {row.isCustom ? (
                          <button
                            type="button"
                            className="export-link-btn"
                            data-testid={`export-rename-reset-${row.doc.id}`}
                            onClick={() =>
                              setCustomStems((prev) => {
                                const next = { ...prev };
                                delete next[row.doc.id];
                                return next;
                              })
                            }
                          >
                            恢复
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="export-link-btn"
                            data-testid={`export-rename-btn-${row.doc.id}`}
                            onClick={() => {
                              setEditingDocId(row.doc.id);
                              setEditingValue(row.effectiveStem);
                            }}
                          >
                            重命名
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          {hasManualRename && (
            <div className="metadata-honest-note" style={{ marginBottom: 12 }}>
              注：手动改写的非标记文件名在还原阶段不会自动恢复为原名。
            </div>
          )}

          {selected.some((d) => isOfficeExt(d.ext)) && (
            <div className="metadata-scrub-box" data-testid="metadata-scrub-box">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  data-testid="scrub-metadata-toggle"
                  checked={scrubOfficeMetadata}
                  onChange={(e) => onToggleScrubOfficeMetadata(e.target.checked)}
                />
                <span>同步脱敏隐形载体（表名/透视表/内嵌源表/批注修订），并清空作者、缩略图与图片 EXIF</span>
              </label>
              <div className="metadata-summary-line" data-testid="metadata-summary-bar">
                {allMetaItems.length > 0
                  ? `已发现 ${allMetaItems.length} 项隐形内容：${previewMetaDetails.join("、")}${
                      allMetaItems.length > previewMetaDetails.length ? " 等" : ""
                    }，导出时${scrubOfficeMetadata ? "自动清理/脱敏" : "已保留（未清理）"}`
                  : "未检出作者、批注、修订等隐形属性，导出时将自动保护文档结构。"}
                {groupedMetaDetails.length > 0 && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="export-link-btn"
                      data-testid="metadata-detail-toggle"
                      onClick={() => setShowMetaDetail((v) => !v)}
                    >
                      {showMetaDetail ? "收起明细" : "展开明细"}
                    </button>
                  </>
                )}
              </div>
              {showMetaDetail && groupedMetaDetails.length > 0 && (
                <div className="metadata-detail-panel" data-testid="metadata-detail-panel">
                  {groupedMetaDetails.map((group) => (
                    <div key={group.label} className="meta-group-row">
                      <strong>{group.label}</strong>
                      <span>{group.value}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="metadata-honest-note">
                注：清空的文档属性、批注/修订作者及缩略图在还原阶段不会回填；修订记录保留结构，仅脱敏文字并清空作者。
              </div>
            </div>
          )}

          {totalEmbeddedImages > 0 && (
            <div className="unhandled-image-bar" data-testid="export-image-warning">
              <span>
                未处理画面文字：共含 <strong>{totalEmbeddedImages}</strong>{" "}
                张嵌入图片（已无损剥离图片 EXIF，但暂不支持图片画面 OCR 打码），发给外部 AI 前请自行确认。
              </span>
            </div>
          )}

          {redactionMode === "mask" ? (
            <div className="export-mask-notice" data-testid="export-mask-irreversible-notice">
              <strong>不可逆掩码</strong>：导出后无法还原，也不生成还原钥匙。请留好原文件。
            </div>
          ) : (
            <>
              <label className="checkbox-row" style={{ marginBottom: 6 }}>
                <input
                  type="checkbox"
                  checked={alsoWmap}
                  onChange={(e) => setAlsoWmap(e.target.checked)}
                />
                <span>
                  同时导出 AES-256-GCM 加密统一还原钥匙 (.wmap)
                  {redactionMode === "synthetic" ? "（支持仿真替换无损还原）" : ""}
                </span>
              </label>
              <div className="metadata-honest-note" style={{ marginBottom: 8 }}>
                每次导出将创建独立批次文件夹（目录名同步跟随首份导出名）：脱敏稿放入「脱敏稿/」，还原钥匙保存在同批次根目录，后续还原可自动匹配。
              </div>
              <div className="export-batch-dir-preview" data-testid="export-batch-dir-preview">
                <div>{batchFolderPreview}/</div>
                <div>
                  ├─ 脱敏稿/{firstEffective}_已脱敏.{firstExt}
                  {selectedFilenameState.length > 1 ? " …" : ""}
                </div>
                {alsoWmap && <div>└─ 【勿发AI】还原钥匙.wmap</div>}
              </div>
              {alsoWmap && (
                <div className="export-passphrase-wrap">
                  <div className="export-passphrase-row">
                    <input
                      className="input"
                      type="password"
                      data-testid="export-passphrase-input"
                      style={{ flex: 1 }}
                      disabled={exporting}
                      placeholder="设置 .wmap 还原口令（跨天还原时需输入此口令）"
                      value={passphrase}
                      onChange={(e) => {
                        setPassphrase(e.target.value);
                        setPassphraseFromSession(false);
                      }}
                    />
                    {passphrase.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid="export-passphrase-clear-btn"
                        disabled={exporting}
                        onClick={() => {
                          setPassphrase("");
                          setPassphraseFromSession(false);
                          onClearSessionPassphrase?.();
                        }}
                      >
                        清空
                      </button>
                    )}
                  </div>
                  {passphraseFromSession && passphrase.length > 0 && (
                    <div
                      className="export-passphrase-session-hint"
                      data-testid="export-passphrase-session-hint"
                    >
                      已沿用本次口令，关闭或阅后即焚后自动清除
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {exporting && (
          <div
            className="export-progress-panel export-progress-pinned"
            data-testid="export-progress-panel"
            role="status"
            aria-live="polite"
          >
            <div className="export-progress-head">
              <span className="export-progress-stage" data-testid="export-progress-stage">
                {exportCancelling
                  ? "正在取消并清理临时文件…"
                  : exportStageNote
                  ? exportStageNote
                  : exportProgress && exportProgress.total > 0
                  ? exportProgress.stage === "auditing"
                    ? `正在写入脱敏稿 ${exportProgress.current}/${exportProgress.total} → 零残留反向自检中…`
                    : `正在写入脱敏稿 ${exportProgress.current}/${exportProgress.total}${
                        exportProgress.fileName ? `：${exportProgress.fileName}` : ""
                      }`
                  : `正在准备导出 ${selected.length} 份脱敏稿…`}
              </span>
              {onCancelExport && (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="export-cancel-btn"
                  disabled={exportCancelling}
                  onClick={onCancelExport}
                >
                  {exportCancelling ? "取消中…" : "取消导出"}
                </button>
              )}
            </div>
            <div className="export-progress-track">
              <div
                className="export-progress-fill"
                style={{
                  width:
                    exportProgress && exportProgress.total > 0
                      ? `${Math.max(
                          8,
                          Math.min(
                            100,
                            Math.round(
                              ((exportProgress.current - (exportProgress.stage === "writing" ? 0.5 : 0)) /
                                exportProgress.total) *
                                100
                            )
                          )
                        )}%`
                      : "24%",
                }}
              />
            </div>
          </div>
        )}

        <div className="sheet-footer">
          <button className="btn" disabled={exporting} onClick={onGoToRestoreDemo}>
            去批量还原演示
          </button>
          <button
            className={`btn${pendingTotal > 0 ? "" : " btn-primary"}`}
            data-testid="export-confirm-btn"
            disabled={
              exporting ||
              (redactionMode !== "mask" && alsoWmap && passphrase.trim().length === 0)
            }
            onClick={() => {
              if (exporting) return;
              onConfirmExport(
                redactionMode !== "mask" && alsoWmap,
                redactionMode !== "mask" ? passphrase.trim() : "",
                customStems
              );
            }}
          >
            {exporting
              ? exportCancelling
                ? "正在取消…"
                : "导出中…"
              : pendingTotal > 0
              ? "保留原文并导出"
              : "立即导出"}
          </button>
          {pendingTotal > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="export-review-btn"
              disabled={exporting}
              onClick={() => onReviewDoc(pending.find((p) => p.count > 0)!.id)}
            >
              去确认
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

interface DiscoverSheetProps {
  open: boolean;
  terms: DiscoveredTerm[];
  onClose: () => void;
  onConfirmAdd: (selected: DiscoveredTerm[]) => void;
}

export const DiscoverSheet: React.FC<DiscoverSheetProps> = ({
  open,
  terms,
  onClose,
  onConfirmAdd,
}) => {
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) {
      setChecked({});
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, onClose]);

  const backdropDismiss = useBackdropDismiss(onClose);

  if (!open) return null;

  const isSelected = (text: string) => checked[text] ?? true;

  return (
    <div className="sheet-backdrop" {...backdropDismiss}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <span>收纳本地模型新发现词 ({terms.length})</span>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="sheet-body">
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {terms.map((t) => (
              <label key={t.text} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={isSelected(t.text)}
                  onChange={(e) => setChecked((prev) => ({ ...prev, [t.text]: e.target.checked }))}
                />
                <span>{t.text}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="sheet-footer">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            onClick={() => onConfirmAdd(terms.filter((t) => isSelected(t.text)))}
          >
            收入词库
          </button>
        </div>
      </div>
    </div>
  );
};

export const PassphraseSheet: React.FC<{
  open: boolean;
  mode: "export" | "import";
  targetWmap?: {
    path: string;
    fileName: string;
    relationLabel?: string;
    matchedTokens?: number;
    totalDocTokens?: number;
  } | null;
  onClose: () => void;
  onConfirm: (passphrase: string) => void | Promise<void>;
}> = ({ open, mode, targetWmap, onClose, onConfirm }) => {
  const [passphrase, setPassphrase] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setPassphrase("");
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open, mode]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, onClose]);

  const backdropDismiss = useBackdropDismiss(onClose);

  if (!open) return null;

  const isExport = mode === "export";
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = passphrase.trim();
    if (!trimmed) return;
    void onConfirm(trimmed);
  };

  return (
    <div className="sheet-backdrop" {...backdropDismiss}>
      <div
        className="sheet"
        style={{ maxWidth: 440 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="passphrase-sheet-title"
        data-testid="passphrase-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <span id="passphrase-sheet-title">
            {isExport
              ? "设置 .wmap 还原钥匙口令"
              : targetWmap
              ? "解锁已匹配的还原钥匙"
              : "输入 .wmap 还原钥匙口令"}
          </span>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="sheet-body">
            <p className="setting-desc" style={{ marginTop: 0, marginBottom: 12 }}>
              {isExport
                ? "使用 Argon2id + AES-256-GCM 本地加密当前会话映射表，跨天还原时需输入相同口令。"
                : targetWmap
                ? `已定位钥匙：${targetWmap.fileName}${
                    targetWmap.relationLabel ? `（${targetWmap.relationLabel}）` : ""
                  }${
                    targetWmap.totalDocTokens && targetWmap.totalDocTokens > 0
                      ? ` · 命中 ${targetWmap.matchedTokens ?? 0}/${targetWmap.totalDocTokens} 处标记`
                      : ""
                  }，输入口令即可直接解密载入。`
                : "请输入导出该 .wmap 文件时设置的本地加密口令，随后选择本地 .wmap 文件解密载入。"}
            </p>
            <input
              ref={inputRef}
              className="input"
              type="password"
              data-testid="passphrase-input"
              style={{ width: "100%" }}
              placeholder={isExport ? "输入本地加密口令..." : "输入还原钥匙口令..."}
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
            />
          </div>
          <div className="sheet-footer">
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              data-testid="passphrase-confirm-btn"
              disabled={passphrase.trim().length === 0}
            >
              {isExport ? "加密导出" : targetWmap ? "解密载入" : "继续选择文件"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export type DisclaimerSheetMode = "gate" | "view";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const DisclaimerSheet: React.FC<{
  open: boolean;
  mode?: DisclaimerSheetMode;
  onClose: () => void;
  onAccept?: () => void | Promise<void>;
  onDisagree?: () => boolean | Promise<boolean>;
}> = ({
  open,
  mode = "view",
  onClose,
  onAccept,
  onDisagree,
}) => {
  const [checked, setChecked] = useState(false);
  const [disagreeNotice, setDisagreeNotice] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const checkboxRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setChecked(false);
      setDisagreeNotice(false);
      setSubmitting(false);
    }
  }, [open, mode]);

  useEffect(() => {
    if (!open || mode !== "gate") return;
    if (checkboxRef.current) {
      checkboxRef.current.focus();
    } else {
      dialogRef.current?.focus();
    }
  }, [open, mode]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (mode === "gate") {
          e.preventDefault();
          e.stopPropagation();
        } else {
          onClose();
        }
        return;
      }

      if (e.key === "Tab" && mode === "gate") {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) {
          e.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (!active || !dialog.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, mode, onClose]);

  const isGate = mode === "gate";
  const backdropDismiss = useBackdropDismiss(onClose, isGate);

  if (!open) return null;

  const handleAcceptClick = async () => {
    if (!checked || submitting) return;
    setSubmitting(true);
    try {
      await onAccept?.();
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisagreeClick = async () => {
    const exited = await onDisagree?.();
    if (!exited) {
      setDisagreeNotice(true);
    }
  };

  return (
    <div
      className={`sheet-backdrop${isGate ? " disclaimer-gate-backdrop" : ""}`}
      {...backdropDismiss}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="sheet disclaimer-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="disclaimer-sheet-title"
        data-testid="disclaimer-sheet"
        data-mode={mode}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <span id="disclaimer-sheet-title">安全合规与免责声明</span>
          {!isGate && (
            <button
              className="btn btn-sm btn-ghost"
              data-testid="disclaimer-close-btn"
              onClick={onClose}
            >
              ✕
            </button>
          )}
        </div>
        <div className="sheet-body">
          <div className="disclaimer-offline-note">
            <strong>纯本机离线说明：</strong>
            本软件所有文档脱敏与还原均在本机离线完成，不会向任何外部服务器上传您的文档内容。
          </div>
          <ol
            style={{
              paddingLeft: 18,
              margin: 0,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <li>
              <strong>辅助脱敏定位：</strong>
              本软件为纯本机离线运行的辅助脱敏工具，受自然语言歧义、文档排版及复杂上下文影响，无法保证 100% 识别所有敏感信息。
            </li>
            <li>
              <strong>人工复核义务：</strong>
              用户在将脱敏结果外发或提交至外部 AI 平台前，必须逐项人工复核确认，并对最终外发内容承担全部安全与合规责任。
            </li>
            <li>
              <strong>涉密红线禁区：</strong>
              凡涉及国家秘密（绝密、机密、秘密）、工作秘密、内部资料及单位规定禁止出网的敏感文件，<strong>不推荐使用本工具</strong>，严禁上传至任何外部网络或第三方 AI 服务。
            </li>
            <li data-testid="disclaimer-filename-clause">
              <strong>文件名与非文本内容核对：</strong>
              导出时虽支持同步脱敏文件名，但若手动关闭该选项，或文件名中含未被规则与词库命中的敏感字样，<strong>导出文件名可能仍保留未脱敏信息</strong>；同时文档中的图片、截图与扫描件内文字不会自动打码。外发前请一并核对文件名与图片内容。
            </li>
          </ol>

          <p className="disclaimer-final-warning">
            <strong>特别提醒：任何文件，无论是脱敏还是还原，使用、提交或外发前，均须由使用者自行逐项核对并确认处理结果。</strong>
            因使用本软件或其处理结果产生的任何问题及后果，由使用者自行承担，软件开发者不承担任何责任。
          </p>

          {isGate && (
            <label className="disclaimer-checkbox-row">
              <input
                ref={checkboxRef}
                type="checkbox"
                checked={checked}
                data-testid="disclaimer-accept-checkbox"
                onChange={(e) => {
                  setChecked(e.target.checked);
                  if (e.target.checked) setDisagreeNotice(false);
                }}
              />
              <span>我已阅读并同意上述免责声明</span>
            </label>
          )}

          {isGate && disagreeNotice && (
            <div
              className="disclaimer-disagree-notice"
              role="alert"
              data-testid="disclaimer-disagree-notice"
            >
              您未同意免责声明，无法进入主工作区。桌面客户端将直接退出；浏览器预览模式下请直接关闭当前标签页，或勾选同意后继续使用。
            </div>
          )}
        </div>
        <div className="sheet-footer">
          {isGate ? (
            <>
              <button
                className="btn"
                data-testid="disclaimer-disagree-btn"
                onClick={handleDisagreeClick}
              >
                不同意并退出
              </button>
              <button
                className="btn btn-primary"
                data-testid="disclaimer-accept-btn"
                disabled={!checked || submitting}
                onClick={handleAcceptClick}
              >
                同意并开始使用
              </button>
            </>
          ) : (
            <button
              className="btn btn-primary"
              data-testid="disclaimer-ok-btn"
              onClick={onClose}
            >
              我已知晓
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

const WECHAT_QR_URL = new URL("../assets/wechat-qr.jpg", import.meta.url).href;
const OFFICIAL_ACCOUNT_QR_URL = new URL(
  "../assets/official-account-qr.jpg",
  import.meta.url
).href;
const USER_GROUP_QR_URL = new URL(
  "../assets/user-group-qr.png",
  import.meta.url
).href;

export const ContactSheet: React.FC<{
  open: boolean;
  onOpenWebsite: () => void;
  onClose: () => void;
}> = ({ open, onOpenWebsite, onClose }) => {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, onClose]);

  const backdropDismiss = useBackdropDismiss(onClose);

  if (!open) return null;

  return (
    <div
      className="sheet-backdrop"
      data-testid="contact-backdrop"
      {...backdropDismiss}
    >
      <div
        className="sheet contact-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="contact-sheet-title"
        data-testid="contact-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <span id="contact-sheet-title">加入用户群与联系我们</span>
          <button
            className="btn btn-sm btn-ghost"
            data-testid="contact-close-btn"
            aria-label="关闭用户群与联系我们弹窗"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <div className="sheet-body">
          <p className="contact-intro">
            欢迎扫码加入悟鸣文档脱敏专家用户交流群，交流使用技巧、反馈建议，或关注公众号获取最新动态。
          </p>
          <div className="contact-qr-grid contact-qr-grid-3">
            <div className="contact-qr-card contact-qr-card-primary" data-testid="user-group-qr-card">
              <span className="contact-qr-badge contact-qr-badge-wechat">用户交流群</span>
              <div className="contact-qr-frame">
                <img
                  className="contact-qr-img"
                  src={USER_GROUP_QR_URL}
                  alt="脱敏用户交流群二维码"
                />
              </div>
              <div className="contact-qr-title">脱敏用户交流群</div>
              <div className="contact-qr-desc">
                微信扫一扫直接加入用户交流群，与作者和其他用户一起讨论
              </div>
            </div>

            <div className="contact-qr-card" data-testid="contact-wechat-card">
              <span className="contact-qr-badge contact-qr-badge-wechat">作者个人微信</span>
              <div className="contact-qr-frame">
                <img
                  className="contact-qr-img"
                  src={WECHAT_QR_URL}
                  alt="作者个人微信二维码"
                />
              </div>
              <div className="contact-qr-title">添加作者个人微信</div>
              <div className="contact-qr-desc">
                扫码添加好友并备注「脱敏」，拉你进入脱敏用户交流群或反馈建议
              </div>
            </div>

            <div className="contact-qr-card" data-testid="contact-official-card">
              <span className="contact-qr-badge contact-qr-badge-official">微信公众号</span>
              <div className="contact-qr-frame">
                <img
                  className="contact-qr-img"
                  src={OFFICIAL_ACCOUNT_QR_URL}
                  alt="微信公众号二维码"
                />
              </div>
              <div className="contact-qr-title">关注我的公众号</div>
              <div className="contact-qr-desc">
                获取最新 AI 资讯、工具和实战经验
              </div>
            </div>
          </div>

          <div className="user-group-expire-note" data-testid="user-group-expire-note">
            温馨提示：如果群二维码已过期，可扫描中间的作者个人微信，拉你进入脱敏用户交流群。
          </div>
        </div>
        <div className="sheet-footer contact-footer">
          <div className="contact-website" data-testid="contact-website">
            <span>
              官网 <span className="contact-website-url">redaction.wumingai.xyz</span>
            </span>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="contact-website-btn"
              title="在浏览器中打开官网，下载新版本、查看使用说明"
              onClick={onOpenWebsite}
            >
              打开官网
            </button>
          </div>
          <button className="btn btn-primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};

interface QuickClipboardSheetProps {
  open: boolean;
  mode: "redact" | "restore";
  inputText: string;
  redactResult: DocRedactionResult | null;
  restoreResult: DocRestoreResult | null;
  reviewedTerms: ReadonlySet<string>;
  onRedactSuspect: (term: string, category: EntityCategory) => void;
  cachedMappingCount: number;
  shortcutLabel: string;
  onChangeMode: (mode: "redact" | "restore") => void;
  onChangeInput: (text: string) => void;
  onReadClipboard: () => void;
  onWriteBack: () => void;
  onClose: () => void;
}

export const QuickClipboardSheet: React.FC<QuickClipboardSheetProps> = ({
  open,
  mode,
  inputText,
  redactResult,
  restoreResult,
  reviewedTerms,
  onRedactSuspect,
  cachedMappingCount,
  shortcutLabel,
  onChangeMode,
  onChangeInput,
  onReadClipboard,
  onWriteBack,
  onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        const ready = mode === "redact" ? Boolean(redactResult) : Boolean(restoreResult);
        if (inputText.trim().length > 0 && ready) {
          e.preventDefault();
          onWriteBack();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, mode, inputText, redactResult, restoreResult, onWriteBack, onClose]);

  const backdropDismiss = useBackdropDismiss(onClose);

  if (!open) return null;

  const hitCount =
    mode === "redact"
      ? redactResult?.mappings.length ?? 0
      : (restoreResult?.exactCount ?? 0) + (restoreResult?.fuzzyCount ?? 0);
  const pendingCount = countSuspects(redactResult?.segments, reviewedTerms);

  return (
    <div className="sheet-backdrop" data-testid="quick-clipboard-backdrop" {...backdropDismiss}>
      <div
        className="sheet quick-clipboard-sheet"
        data-testid="quick-clipboard-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span>剪贴板速脱 / 速还</span>
            <span className="pane-meta">{shortcutLabel}</span>
          </div>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="sheet-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div className="segmented" style={{ margin: 0 }}>
              <button
                type="button"
                className={`seg-btn ${mode === "redact" ? "active" : ""}`}
                data-testid="quick-mode-redact"
                onClick={() => onChangeMode("redact")}
              >
                剪贴板速脱
              </button>
              <button
                type="button"
                className={`seg-btn ${mode === "restore" ? "active" : ""}`}
                data-testid="quick-mode-restore"
                onClick={() => onChangeMode("restore")}
              >
                剪贴板速还 ({cachedMappingCount} 条映射)
              </button>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="quick-read-clipboard-btn"
              onClick={onReadClipboard}
            >
              重新读取剪贴板
            </button>
          </div>

          <div className="quick-clip-grid">
            <div className="quick-clip-col">
              <div className="quick-clip-label">
                {mode === "redact" ? "剪贴板原文（可直接粘贴修改）" : "剪贴板 AI 返回稿"}
              </div>
              <textarea
                className="quick-clip-textarea"
                data-testid="quick-clip-input"
                placeholder={
                  mode === "redact"
                    ? "粘贴或自动读取剪贴板中的敏感文本..."
                    : "粘贴或自动读取外部 AI 返回的含占位符文本..."
                }
                value={inputText}
                onChange={(e) => onChangeInput(e.target.value)}
              />
            </div>

            <div className="quick-clip-col">
              <div className="quick-clip-label">
                <span>{mode === "redact" ? "脱敏结果预览" : "无损还原预览"}</span>
                <span className="pane-meta tabular-nums">
                  {mode === "redact"
                    ? `命中 ${hitCount} 处${
                        pendingCount > 0 ? ` · ${pendingCount} 处待确认，点击即可脱敏` : ""
                      }`
                    : `还原 ${restoreResult?.exactCount ?? 0} 处${
                        restoreResult && restoreResult.fuzzyCount > 0
                          ? ` · ${restoreResult.fuzzyCount} 疑似`
                          : ""
                      }${
                        restoreResult && restoreResult.unmatchedCount > 0
                          ? ` · ${restoreResult.unmatchedCount} 未匹配`
                          : ""
                      }`}
                </span>
              </div>
              <div className="quick-clip-preview" data-testid="quick-clip-preview">
                {mode === "redact" ? (
                  redactResult && inputText ? (
                    redactResult.segments.map((seg, idx) =>
                      seg.kind === "plain" ? (
                        <React.Fragment key={idx}>{seg.text}</React.Fragment>
                      ) : seg.kind === "suspect" ? (
                        <span
                          key={idx}
                          className={reviewedTerms.has(seg.text) ? undefined : "suspect"}
                          title={`${seg.reason}，点击脱敏`}
                          onClick={() => onRedactSuspect(seg.text, seg.category)}
                        >
                          {seg.text}
                        </span>
                      ) : (
                        <span
                          key={idx}
                          className={`tok source-${seg.source}`}
                          title={`原文：${seg.orig}`}
                        >
                          {seg.token}
                        </span>
                      )
                    )
                  ) : (
                    <span style={{ color: "var(--ink-muted)" }}>等待剪贴板文本…</span>
                  )
                ) : restoreResult && inputText ? (
                  restoreResult.segments.map((seg, idx) =>
                    seg.kind === "plain" ? (
                      <React.Fragment key={idx}>{seg.text}</React.Fragment>
                    ) : seg.kind === "restored" ? (
                      <span key={idx} className="tok-restored" title={`由 ${seg.token} 还原`}>
                        {seg.orig}
                      </span>
                    ) : seg.kind === "fuzzy" ? (
                      <span key={idx} className="tok-fuzzy" title={`疑似 ${seg.expectedToken}`}>
                        {seg.raw}
                      </span>
                    ) : (
                      <span
                        key={idx}
                        className="tok-unmatched"
                        title={`未在当前映射表中找到 ${seg.raw}，请先导入对应的 .wmap 钥匙`}
                      >
                        {seg.raw}
                      </span>
                    )
                  )
                ) : (
                  <span style={{ color: "var(--ink-muted)" }}>
                    {cachedMappingCount === 0
                      ? "暂无速脱映射缓存，请先执行一次「剪贴板速脱」或批量脱敏。"
                      : "等待粘贴 AI 返回稿…"}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="sheet-footer">
          <span className="pane-meta">
            {mode === "redact"
              ? "写回剪贴板后会自动缓存本次映射，供 AI 回复后一键速还"
              : "单遍无损还原，不污染正文"}
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" onClick={onClose}>
              关闭 (Esc)
            </button>
            <button
              className="btn btn-primary"
              data-testid="quick-write-clipboard-btn"
              disabled={
                !inputText.trim() ||
                (mode === "redact" ? !redactResult : !restoreResult)
              }
              onClick={onWriteBack}
            >
              写回剪贴板 (⌘/Ctrl+Enter)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const DemoResetConfirm: React.FC<{
  open: boolean;
  queueCount: number;
  /** False when no document is selected for redaction, so there is nothing to build a demo from. */
  hasDemo: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ open, queueCount, hasDemo, onCancel, onConfirm }) => {
  const backdropDismiss = useBackdropDismiss(onCancel);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div className="sheet-backdrop" {...backdropDismiss}>
      <div className="sheet confirm-format-sheet" role="alertdialog" data-testid="demo-reset-confirm">
        <div className="sheet-header">
          <span>{hasDemo ? "换成演示稿？" : "清空待还原队列？"}</span>
        </div>
        <div className="sheet-body">
          <p className="confirm-format-desc" style={{ margin: 0 }}>
            {hasDemo
              ? `待还原队列里的 ${queueCount} 份稿件会被移除，换成演示稿。`
              : `「批量脱敏」里没有勾选文件，生成不了演示稿。继续会清空队列里的 ${queueCount} 份稿件。`}
            粘贴的内容无法找回，电脑里的原文件不受影响。
          </p>
        </div>
        <div className="sheet-footer">
          <button type="button" className="btn" autoFocus data-testid="demo-reset-cancel-btn" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn btn-primary" data-testid="demo-reset-confirm-btn" onClick={onConfirm}>
            {hasDemo ? "换成演示稿" : "清空队列"}
          </button>
        </div>
      </div>
    </div>
  );
};

interface ExportAuditModalProps {
  open: boolean;
  audit: ExportAuditSummary | null;
  batchDir: string | null;
  onClose: () => void;
  onExportReport: () => void;
  onOpenBatchDir: () => void;
}

export const ExportAuditModal: React.FC<ExportAuditModalProps> = ({
  open,
  audit,
  batchDir,
  onClose,
  onExportReport,
  onOpenBatchDir,
}) => {
  const backdropDismiss = useBackdropDismiss(onClose);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open || !audit) return null;

  const allResiduals = audit.files.flatMap((f) => f.residuals);

  return (
    <div className="sheet-backdrop" {...backdropDismiss}>
      <div
        className="sheet audit-sheet"
        data-testid="export-audit-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <span>导出零残留反向自检报告</span>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="sheet-body">
          <div
            className={`audit-summary-banner ${audit.passed ? "pass" : "fail"}`}
            data-testid="audit-summary-banner"
          >
            <div className="audit-summary-title">
              {audit.passed
                ? "零残留反向自检通过 · 可放心交给外部 AI"
                : `检测到 ${audit.totalResidualHits} 处敏感原文残留 · 请核查后再外发`}
            </div>
            <div className="audit-summary-desc">
              {audit.passed
                ? `已对落盘的 ${audit.totalFiles} 份脱敏文件（共扫描 ${audit.totalScannedParts} 个内部 XML / 关系 / 嵌入式表格部件）执行独立反向扫描，未发现任何本次映射原文残留。`
                : `已扫描 ${audit.totalScannedParts} 个内部部件，在以下非标准或只读对象中检出原文残留，已暂停自动打开文件夹。`}
            </div>
            <div className="audit-stat-grid">
              <div className="audit-stat-card">
                <span className="audit-stat-label">反向校验残留</span>
                <strong
                  className="audit-stat-val"
                  data-testid="audit-residual-count"
                  style={{ color: audit.passed ? "var(--green-ink)" : "var(--red-ink)" }}
                >
                  {audit.totalResidualHits}
                </strong>
              </div>
              <div className="audit-stat-card">
                <span className="audit-stat-label">扫描内部部件</span>
                <strong className="audit-stat-val">{audit.totalScannedParts}</strong>
              </div>
              <div className="audit-stat-card">
                <span className="audit-stat-label">净化隐形项</span>
                <strong className="audit-stat-val">{audit.totalScrubbedMetadata}</strong>
              </div>
              <div className="audit-stat-card">
                <span className="audit-stat-label">剥离图片 EXIF</span>
                <strong className="audit-stat-val">{audit.totalStrippedExif} 张</strong>
              </div>
            </div>
          </div>

          {!audit.passed && allResiduals.length > 0 && (
            <div className="audit-residual-box" data-testid="audit-residual-list">
              <div className="audit-residual-head">残留明细定位（请处理原件对应部件后再导出）：</div>
              <ul>
                {allResiduals.slice(0, 12).map((r, idx) => (
                  <li key={`${r.fileName}-${r.partPath}-${idx}`}>
                    <code>{r.fileName}</code> → <code>{r.partPath}</code>：命中 <strong>{r.token}</strong> 对应原文 {r.count} 次
                  </li>
                ))}
              </ul>
            </div>
          )}

          <table className="audit-detail-table" data-testid="audit-file-table">
            <thead>
              <tr>
                <th>导出文件</th>
                <th>扫描部件</th>
                <th>净化隐形项</th>
                <th>图片 EXIF / 画面提醒</th>
                <th>结论</th>
              </tr>
            </thead>
            <tbody>
              {audit.files.map((f) => {
                const hits = f.residuals.reduce((s, r) => s + r.count, 0);
                return (
                  <tr key={f.outputPath}>
                    <td>{f.fileName}</td>
                    <td className="mono">{f.scannedParts}</td>
                    <td className="mono">{f.scrubbedMetadataCount}</td>
                    <td>
                      {f.unhandledImageCount > 0
                        ? `剥离 ${f.strippedExifCount} 张 EXIF（${f.unhandledImageCount} 张图请人工确认画面）`
                        : "无内嵌图片"}
                    </td>
                    <td>
                      <span className={hits === 0 ? "pill-ok" : "pill-err"}>
                        {hits === 0 ? "0 残留" : `残留 ${hits} 处`}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="sheet-footer">
          <div style={{ display: "flex", gap: 8 }}>
            <button
              className="btn btn-sm"
              type="button"
              data-testid="audit-export-md-btn"
              onClick={onExportReport}
            >
              导出自检凭证 (.md)
            </button>
            {batchDir && (
              <button
                className="btn btn-sm"
                type="button"
                data-testid="audit-open-dir-btn"
                onClick={onOpenBatchDir}
              >
                打开批次目录
              </button>
            )}
          </div>
          <button className="btn btn-primary" type="button" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
