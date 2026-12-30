import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  APP_FALLBACK_VERSION,
  batchConvertLegacyApi,
  bootstrapProfilesApi,
  bracketsForStyle,
  burnSessionApi,
  cancelExportApi,
  cancelLegacyConvertApi,
  cancelLoadFilesApi,
  cancelModelDownloadApi,
  checkForUpdateApi,
  clearMappingHistoryApi,
  createProfileApi,
  DEFAULT_APP_SETTINGS,
  DEFAULT_PROFILE_ID,
  DEFAULT_PROFILE_NAME,
  deleteProfileApi,
  downloadModelApi,
  emitBrowserFileLoadProgress,
  exitAppApi,
  cleanupOldTaskBatchesApi,
  exportAuditReportApi,
  exportDepartmentTomlApi,
  exportProfileJsonApi,
  exportRedactedApi,
  exportRestoredApi,
  exportWmapApi,
  findMatchingWmapsApi,
  findWmapsInDirsApi,
  getAppVersionApi,
  getExportDirInfoApi,
  getLatestBatchDirApi,
  getExportStorageStatsApi,
  getHardwareInfoApi,
  getMappingHistoryStatsApi,
  getProfileApi,
  getSecurityStatusApi,
  STRICT_OFFLINE_FEEDBACK_ERROR,
  submitFeedbackApi,
  getSettingsApi,
  getUpdateStatusApi,
  importDepartmentTomlApi,
  importOfflineModelPackageApi,
  importProfileJsonApi,
  importWmapApi,
  importWmapFromPathApi,
  inspectDocumentsMetadataApi,
  installReadyUpdateApi,
  isBrowserFileLoadCancelled,
  isWmapFilePath,
  listenAppUpdateStatus,
  listenExportProgress,
  listenFileLoadProgress,
  listenLegacyConvertProgress,
  listenModelDownloadProgress,
  listenOpenedFiles,
  listenQuickClipboardAction,
  listenTauriFileDrop,
  listDictBackupsApi,
  listModelsApi,
  listProfilesApi,
  loadFilesByPathsApi,
  mergeImportedDepartmentConfig,
  OFFLINE_MODELS_PAGE_URL,
  openDictDirApi,
  openExportDirApi,
  recordMappingHistoryApi,
  matchMappingHistoryApi,
  openModelsDirApi,
  openOfflineModelsPageApi,
  openReleaseNotesApi,
  openSourceDocumentApi,
  openWebsiteApi,
  buildReleaseNotesUrl,
  openRedactedDirApi,
  pickAndLoadDocuments,
  pickAndLoadFolders,
  pickDocumentPaths,
  pickExportDirApi,
  pickFolderPaths,
  probeLegacyConvertersApi,
  readClipboardTextApi,
  redactBatchApi,
  renameProfileApi,
  rescanModelsApi,
  resetBrowserFileLoadCancel,
  restoreBatchApi,
  restoreDictBackupApi,
  revealPathApi,
  saveProfileApi,
  saveSettingsApi,
  switchProfileApi,
  uninstallModelApi,
  writeClipboardTextApi,
} from "./api";
import { restoreStatus } from "./utils/restoreStatus";
import { AddToDictConfirmPayload } from "./components/AddToDictModal";
import { BurnHoldButton } from "./components/BurnHoldButton";
import { DictView } from "./components/DictView";
import { DropEffectOverlay, DropEffectOverlayHandle } from "./components/DropEffectOverlay";
import { FeedbackModal } from "./components/FeedbackModal";
import { LegacyImportSheet } from "./components/LegacyImportSheet";
import { ShortcutCheatSheetModal } from "./components/ShortcutCheatSheetModal";
import { playAuditPassSound } from "./utils/dropEffects";
import {
  LegacyDecisionItem,
  partitionLoadedLegacyBatch,
} from "./utils/legacyImportPolicy";

const EMPTY_FEEDBACK_SCREENSHOTS: string[] = [];
import { ProfileModal } from "./components/ProfileSwitcher";
import { SecurityWhiteboxPopover } from "./components/SecurityWhiteboxPopover";
import { WalkthroughModal } from "./components/WalkthroughModal";
import {
  removeDictRawEntry,
  replaceDictRawEntry,
  upsertDictRawTerm,
} from "./utils/dictUpsert";
import { countSuspects } from "./utils/review";
import { DEFAULT_RULE_CONFIG, dictSwitch, normalizeRules } from "./utils/ruleSwitches";
import {
  ContactSheet,
  DisclaimerSheet,
  DiscoverSheet,
  ExportAuditModal,
  ExportSheet,
  PassphraseSheet,
  QuickClipboardSheet,
  SettingsSheet,
} from "./components/Modals";
import { OnboardingTour, TourStep } from "./components/OnboardingTour";
import { RedactView } from "./components/RedactView";
import { RestoreView } from "./components/RestoreView";
import {
  DEFAULT_DICT_RAW,
  DEFAULT_MODELS,
  DEFAULT_WHITELIST,
  INITIAL_DOCS,
} from "./seedData";
import {
  FeedbackSubmission,
  summarizeLegacyDiagnosticsForFeedback,
  ActiveModelBackendInfo,
  AppSettings,
  AppTab,
  BatchOperationProgress,
  CATEGORY_CODE,
  CODE_TO_CATEGORY,
  CUSTOM_DICT_CODE,
  ExportAuditSummary,
  MappingHistoryStats,
  MappingHistoryStorage,
  ComputePreference,
  CustomTag,
  DictGroup,
  DictSaveStatus,
  DiscoveredTerm,
  DocRedactionResult,
  DocRestoreResult,
  DropEffectStyle,
  EntityCategory,
  DocumentMetadataSummary,
  ExportDirInfo,
  ExportStorageStats,
  HardwareAccelerationInfo,
  LegacyConverterCapability,
  LegacyConvertProgress,
  LegacyImportPromptMode,
  LoadedFile,
  exportExt,
  isOfficeExt,
  MappingEntry,
  ModelDownloadProgress,
  ModelSelectMode,
  OfflineModelInfo,
  PlaceholderColorMode,
  QueueDoc,
  RedactionProfileSummary,
  RestoreDoc,
  RuleConfig,
  SecurityStatus,
  ThemeMode,
  UpdateStatus,
  WmapCandidate,
} from "./types";
import { computeEffectiveExportStem } from "./utils/exportFilename";
import { detectSelectionSessionHint } from "./utils/dictCategories";

function isEphemeralAmountOrDateTerm(term: DiscoveredTerm): boolean {
  return (
    term.category === "amount" ||
    term.category === "date" ||
    detectSelectionSessionHint(term.text) !== null
  );
}

const CLOSE_FLUSH_TIMEOUT_MS = 3000;

const BINARY_OFFICE_EXTS = new Set(["docx", "doc", "wps", "xlsx", "xls", "et", "pptx", "ppt", "dps", "pdf"]);

const SECRET_RE = /(绝密|机密|秘密|内部资料|工作秘密)/;
export const CURRENT_DISCLAIMER_VERSION = 1;
const IS_MAC_TAURI =
  typeof window !== "undefined" &&
  "__TAURI_INTERNALS__" in window &&
  /Mac/i.test(navigator.platform || navigator.userAgent);

const IS_WIN_TAURI =
  typeof window !== "undefined" &&
  "__TAURI_INTERNALS__" in window &&
  /Win/i.test(navigator.platform || navigator.userAgent);

const IS_WIN_UI =
  IS_WIN_TAURI ||
  (typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("os") === "win");

type AppTourStep = TourStep & { tab: "redact" | "restore" };

const ONBOARDING_STEPS: AppTourStep[] = [
  {
    id: "import",
    chapter: "redact",
    tab: "redact",
    targetSelector: '[data-tour="import"]',
    title: "导入待脱敏文档",
    description:
      "拖入或点此添加 Word（.docx/.doc）、Excel（.xlsx/.xls）、PPT（.pptx/.ppt）、WPS（.wps/.et/.dps）、CSV、文字版 PDF、Markdown 或纯文本，也支持直接选择或拖入文件夹，或在文件/文件夹上右键选「加入悟鸣脱敏队列」。",
    preferredPlacement: "right",
  },
  {
    id: "rules-model",
    chapter: "redact",
    tab: "redact",
    targetSelector: '[data-tour="rules-model"]',
    title: "逐项规则、项目配置与离线模型",
    description:
      "人名、单位、金额、文号、日期可直接勾选，「证件联系」等可展开逐项开关；右侧支持按项目切换独立配置（Profile）与管理本机离线模型，全程离线运行。",
    preferredPlacement: "bottom",
  },
  {
    id: "preview",
    chapter: "redact",
    tab: "redact",
    targetSelector: '[data-tour="preview"]',
    title: "同色对照、划词补脱与待确认核对",
    description:
      "左右两栏同步滚动且同色标记对照。点击占位符可核对原文并一键放行或存为词库；划选漏词可即时补脱，黄底「待确认」项由你决定是否脱敏，外发前务必人工复核。",
    preferredPlacement: "left",
  },
  {
    id: "export",
    chapter: "redact",
    tab: "redact",
    targetSelector: '[data-tour="export"]',
    title: "导出脱敏稿，自动附带还原钥匙",
    description:
      "勾选后点「批量脱敏导出」保留原格式输出，同一文件夹会自动生成加密的 .wmap「还原钥匙」，请记住导出时设置的口令，AI 改完后靠它还原。也可点右侧「复制当前份」直接发给外部 AI。",
    preferredPlacement: "right",
  },
  {
    id: "nav-tabs",
    chapter: "restore",
    tab: "restore",
    targetSelector: '[data-tour="nav-tabs"]',
    title: "AI 改完了？切到「批量还原」",
    description:
      "把脱敏稿交给外部 AI 处理后，回到软件点「批量还原」，把 AI 返回的内容换回原词。还原全程在本机完成，原词不会离开电脑。",
    preferredPlacement: "bottom",
  },
  {
    id: "restore-queue",
    chapter: "restore",
    tab: "restore",
    targetSelector: '[data-tour="restore-queue"]',
    title: "导入 AI 返回稿与还原钥匙",
    description:
      "拖入 AI 改好的文档，或直接把 AI 回复粘贴到中间栏。当天没关软件可直接还原；跨天还原时，同目录的 .wmap 钥匙会自动匹配，输入导出时设置的口令即可载入。",
    preferredPlacement: "right",
  },
  {
    id: "restore-result",
    chapter: "restore",
    tab: "restore",
    targetSelector: '[data-tour="restore-result"]',
    title: "核对还原结果，AI 改写也能认出",
    description:
      "绿色为已回填的原词。AI 把〔人01〕改写成 [人01]、人01 等形式时会被智能召回并标黄，逐个确认或一键全部确认即可。",
    preferredPlacement: "left",
  },
  {
    id: "restore-export",
    chapter: "restore",
    tab: "restore",
    targetSelector: '[data-tour="restore-export"]',
    title: "核对提示，再导出终稿",
    description:
      "顶部会显示还原了多少处、还有哪些没找到。核对后按原格式批量导出。",
    preferredPlacement: "right",
  },
  {
    id: "titlebar-tools",
    chapter: "more",
    tab: "redact",
    targetSelector: '[data-tour="titlebar-tools"]',
    title: "剪贴板速脱 / 速还、词库与帮助",
    description:
      "零散文字点「剪贴板速脱」，AI 回复贴回来切到「速还」一键还原；「词库」管理自定义词库与白名单；随时点「?」重看完整引导或只看还原部分。",
    preferredPlacement: "bottom",
  },
];

const RESTORE_ONBOARDING_STEPS: AppTourStep[] = ONBOARDING_STEPS.filter(
  (step) => step.chapter === "restore"
);

/** Per-device hint flag: shows a one-time dot on the help button after the restore tour shipped. */
const RESTORE_TOUR_HINT_KEY = "wuming_redaction_restore_tour_seen_v1";

function readRestoreTourHintSeen(): boolean {
  try {
    return window.localStorage.getItem(RESTORE_TOUR_HINT_KEY) === "1";
  } catch {
    return true;
  }
}

function markRestoreTourHintSeen() {
  try {
    window.localStorage.setItem(RESTORE_TOUR_HINT_KEY, "1");
  } catch {
    // Storage unavailable: the hint simply shows again next launch.
  }
}

function mergeModelsWithEnabled(
  catalog: OfflineModelInfo[],
  enabledModelIds: string[],
  selectMode: ModelSelectMode
): OfflineModelInfo[] {
  const enabledSet = new Set(enabledModelIds);
  let keptSingle = false;
  return catalog.map((m) => {
    const wantsEnabled = m.installed && m.engineReady && enabledSet.has(m.id);
    if (selectMode === "single") {
      if (wantsEnabled && !keptSingle) {
        keptSingle = true;
        return { ...m, enabled: true };
      }
      return { ...m, enabled: false };
    }
    return { ...m, enabled: wantsEnabled };
  });
}

export const App: React.FC = () => {
  const [tab, setTab] = useState<AppTab>("redact");
  const [docs, setDocs] = useState<QueueDoc[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);

  const [rules, setRules] = useState<RuleConfig>(() => ({ ...DEFAULT_RULE_CONFIG }));

  const [whitelist, setWhitelist] = useState<string[]>(DEFAULT_WHITELIST);
  const [dictRaw, setDictRaw] = useState<string>(DEFAULT_DICT_RAW);
  const [defaultWhitelist, setDefaultWhitelist] = useState<string[]>(DEFAULT_WHITELIST);
  const [defaultDictRaw, setDefaultDictRaw] = useState<string>(DEFAULT_DICT_RAW);
  const [profiles, setProfiles] = useState<RedactionProfileSummary[]>([
    {
      id: DEFAULT_PROFILE_ID,
      name: DEFAULT_PROFILE_NAME,
      isDefault: true,
      dictCount: 0,
      whitelistCount: DEFAULT_WHITELIST.length,
      updatedAt: "",
    },
  ]);
  const [activeProfileId, setActiveProfileId] = useState<string>(DEFAULT_PROFILE_ID);
  const [dictSaveStatus, setDictSaveStatus] = useState<DictSaveStatus>("idle");
  const [dictSaveError, setDictSaveError] = useState<string | null>(null);
  const [dictRecoveryNotice, setDictRecoveryNotice] = useState<string | null>(null);
  const [dictStorageError, setDictStorageError] = useState<string | null>(null);
  const [dictDataDir, setDictDataDir] = useState<string>("~/.wredaction");
  const [profileModalMode, setProfileModalMode] = useState<"create" | "manage" | null>(null);
  const [isWindowMaximized, setIsWindowMaximized] = useState<boolean>(false);
  const [walkthroughOpen, setWalkthroughOpen] = useState<boolean>(false);
  const [securityStatus, setSecurityStatus] = useState<SecurityStatus>({
    outboundRequestCount: 0,
    recentOutboundRequests: [],
    activeModelName: "",
    activeBackend: "",
    lastRedactDurationMs: null,
    lastLayerCounts: {
      dictCount: 0,
      regexCount: 0,
      modelCount: 0,
      lowConfidenceCount: 0,
    },
  });
  const [autoDictTerms, setAutoDictTerms] = useState<Set<string>>(() => new Set());
  const [autoAddModelTerms, setAutoAddModelTerms] = useState(
    DEFAULT_APP_SETTINGS.autoAddModelTerms
  );
  const [customTags, setCustomTags] = useState<CustomTag[]>(
    DEFAULT_APP_SETTINGS.customTags
  );

  const [strictOfflineMode, setStrictOfflineMode] = useState(
    DEFAULT_APP_SETTINGS.strictOfflineMode
  );
  const [customModelSourceUrl, setCustomModelSourceUrl] = useState<string | null>(
    DEFAULT_APP_SETTINGS.customModelSourceUrl
  );
  const [offlineModelEnabled, setOfflineModelEnabled] = useState(
    DEFAULT_APP_SETTINGS.offlineModelEnabled
  );
  const [modelSelectMode, setModelSelectMode] = useState<ModelSelectMode>(
    DEFAULT_APP_SETTINGS.modelSelectMode
  );
  const [computePreference, setComputePreference] = useState<ComputePreference>(
    DEFAULT_APP_SETTINGS.computePreference
  );
  const [themeMode, setThemeMode] = useState<ThemeMode>(DEFAULT_APP_SETTINGS.themeMode);
  const [dropEffectEnabled, setDropEffectEnabled] = useState<boolean>(
    DEFAULT_APP_SETTINGS.dropEffectEnabled
  );
  const [dropEffectStyle, setDropEffectStyle] = useState<DropEffectStyle>(
    DEFAULT_APP_SETTINGS.dropEffectStyle
  );
  const [dropEffectSoundEnabled, setDropEffectSoundEnabled] = useState<boolean>(
    DEFAULT_APP_SETTINGS.dropEffectSoundEnabled
  );
  const dropEffectOverlayRef = useRef<DropEffectOverlayHandle>(null);
  const [acceptedDisclaimerVersion, setAcceptedDisclaimerVersion] = useState<number>(
    DEFAULT_APP_SETTINGS.acceptedDisclaimerVersion
  );
  const [onboardingCompleted, setOnboardingCompleted] = useState<boolean>(
    DEFAULT_APP_SETTINGS.onboardingCompleted
  );
  const [autoOpenFolder, setAutoOpenFolder] = useState<boolean>(
    DEFAULT_APP_SETTINGS.autoOpenFolder
  );
  const [customExportDir, setCustomExportDir] = useState<string | null>(
    DEFAULT_APP_SETTINGS.customExportDir
  );
  const [scrubOfficeMetadata, setScrubOfficeMetadata] = useState<boolean>(
    DEFAULT_APP_SETTINGS.scrubOfficeMetadata
  );
  const [redactExportFilename, setRedactExportFilename] = useState<boolean>(
    DEFAULT_APP_SETTINGS.redactExportFilename
  );
  const [mappingHistoryStorage, setMappingHistoryStorage] = useState<MappingHistoryStorage>(
    DEFAULT_APP_SETTINGS.mappingHistoryStorage
  );
  const [postExportAuditEnabled, setPostExportAuditEnabled] = useState<boolean>(
    DEFAULT_APP_SETTINGS.postExportAuditEnabled
  );
  const [legacyImportPromptMode, setLegacyImportPromptMode] = useState<LegacyImportPromptMode>(
    DEFAULT_APP_SETTINGS.legacyImportPromptMode
  );
  const [placeholderColorMode, setPlaceholderColorMode] = useState<PlaceholderColorMode>(
    DEFAULT_APP_SETTINGS.placeholderColorMode ?? "source"
  );
  const [sessionWmapPassphrase, setSessionWmapPassphrase] = useState<string>("");
  const [isRedactingSlow, setIsRedactingSlow] = useState<boolean>(false);
  const [loadProgress, setLoadProgress] = useState<BatchOperationProgress | null>(null);
  const [exportProgress, setExportProgress] = useState<BatchOperationProgress | null>(null);
  const [exportingRedacted, setExportingRedacted] = useState<boolean>(false);
  const [exportingRestored, setExportingRestored] = useState<boolean>(false);
  const [exportCancelling, setExportCancelling] = useState<boolean>(false);
  const [exportStageNote, setExportStageNote] = useState<string | null>(null);
  const [auditPassStampPulse, setAuditPassStampPulse] = useState<boolean>(false);
  const [restoreRevealTick, setRestoreRevealTick] = useState<number>(0);
  const [inDocSearchOpen, setInDocSearchOpen] = useState<boolean>(false);
  const [inDocSearchFocusTick, setInDocSearchFocusTick] = useState<number>(0);
  const [shortcutSheetOpen, setShortcutSheetOpen] = useState<boolean>(false);
  const exportingRedactedRef = useRef<boolean>(false);
  const exportingRestoredRef = useRef<boolean>(false);
  const auditStampTimerRef = useRef<number | null>(null);
  const [pendingLegacyImport, setPendingLegacyImport] = useState<{
    workspace: "redact" | "restore";
    confirmItems: LegacyDecisionItem[];
    blockedItems: LegacyDecisionItem[];
    immediateCount: number;
  } | null>(null);
  const [legacyConverterCap, setLegacyConverterCap] = useState<LegacyConverterCapability | null>(
    null
  );
  const [legacyConvertProgress, setLegacyConvertProgress] = useState<LegacyConvertProgress | null>(
    null
  );

  useEffect(() => {
    if (!pendingLegacyImport) {
      setLegacyConvertProgress(null);
      return;
    }
    let active = true;
    void probeLegacyConvertersApi()
      .then((cap) => {
        if (active) setLegacyConverterCap(cap);
      })
      .catch(() => {
        if (active) setLegacyConverterCap(null);
      });
    let unlisten: (() => void) | undefined;
    void listenLegacyConvertProgress((prog) => {
      if (!active) return;
      if (prog.done) {
        setLegacyConvertProgress(null);
      } else {
        setLegacyConvertProgress(prog);
      }
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [pendingLegacyImport]);
  const [mappingHistoryStats, setMappingHistoryStats] = useState<MappingHistoryStats | null>(null);
  const [lastExportAudit, setLastExportAudit] = useState<ExportAuditSummary | null>(null);
  const [auditModalOpen, setAuditModalOpen] = useState(false);
  const [globalShortcutEnabled, setGlobalShortcutEnabled] = useState<boolean>(
    DEFAULT_APP_SETTINGS.globalShortcutEnabled
  );
  const [globalShortcut, setGlobalShortcut] = useState<string>(
    DEFAULT_APP_SETTINGS.globalShortcut
  );
  const [metadataSummaries, setMetadataSummaries] = useState<DocumentMetadataSummary[]>([]);
  const [sessionOnlyTerms, setSessionOnlyTerms] = useState<DictGroup[]>([]);
  const [sessionIgnoredTerms, setSessionIgnoredTerms] = useState<ReadonlySet<string>>(new Set());
  const [openingRedactedDir, setOpeningRedactedDir] = useState(false);
  const openingRedactedDirRef = useRef(false);

  // Suspects the user chose to leave alone, and low-confidence hits they confirmed. Session only.
  const [reviewedTerms, setReviewedTerms] = useState<ReadonlySet<string>>(new Set());
  const [reviewSignal, setReviewSignal] = useState(0);
  const [quickClipOpen, setQuickClipOpen] = useState(false);
  const [quickClipMode, setQuickClipMode] = useState<"redact" | "restore">("redact");
  const [quickClipInput, setQuickClipInput] = useState("");
  const [quickClipRedactResult, setQuickClipRedactResult] = useState<DocRedactionResult | null>(
    null
  );
  const [quickClipRestoreResult, setQuickClipRestoreResult] = useState<DocRestoreResult | null>(
    null
  );
  const [lastQuickMappings, setLastQuickMappings] = useState<MappingEntry[]>([]);
  const [exportDirInfo, setExportDirInfo] = useState<ExportDirInfo>({
    defaultDir: "~/Documents/悟鸣文档脱敏专家/导出",
    effectiveDir: "~/Documents/悟鸣文档脱敏专家/导出",
    sharedDir: "~/Desktop",
    isCustom: false,
  });
  const [exportStorageStats, setExportStorageStats] = useState<ExportStorageStats | null>(null);
  const [cleaningOldBatches, setCleaningOldBatches] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [autoCheckUpdates, setAutoCheckUpdates] = useState<boolean>(
    DEFAULT_APP_SETTINGS.autoCheckUpdates
  );
  const [appVersion, setAppVersion] = useState<string>(APP_FALLBACK_VERSION);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ kind: "idle" });
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState<boolean>(false);
  const [installingUpdate, setInstallingUpdate] = useState<boolean>(false);
  const lastReadyVersionRef = useRef<string | null>(null);
  const [hardwareInfo, setHardwareInfo] = useState<HardwareAccelerationInfo | null>(null);
  const [models, setModels] = useState<OfflineModelInfo[]>(DEFAULT_MODELS);
  const [downloadProgressMap, setDownloadProgressMap] = useState<
    Record<string, ModelDownloadProgress>
  >({});

  const [appendGuardPrompt, setAppendGuardPrompt] = useState(
    DEFAULT_APP_SETTINGS.appendGuardPrompt
  );
  const [highlightRestored, setHighlightRestored] = useState(
    DEFAULT_APP_SETTINGS.highlightRestored
  );

  const settingsRef = useRef<AppSettings>(DEFAULT_APP_SETTINGS);
  const settingsSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const dictRawRef = useRef<string>(DEFAULT_DICT_RAW);
  const whitelistRef = useRef<string[]>(DEFAULT_WHITELIST);
  const defaultDictRawRef = useRef<string>(DEFAULT_DICT_RAW);
  defaultDictRawRef.current = defaultDictRaw;
  const defaultWhitelistRef = useRef<string[]>(DEFAULT_WHITELIST);
  defaultWhitelistRef.current = defaultWhitelist;
  const activeProfileIdRef = useRef<string>(DEFAULT_PROFILE_ID);
  const profilesRef = useRef<RedactionProfileSummary[]>(profiles);
  profilesRef.current = profiles;
  const dictSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const dictDebounceTimerRef = useRef<number | null>(null);
  const dictHydratedRef = useRef<boolean>(false);
  const dictStorageErrorRef = useRef<string | null>(null);
  dictStorageErrorRef.current = dictStorageError;
  const dictSaveFlashTimerRef = useRef<number | null>(null);
  const pendingFailedDictSaveRef = useRef<{
    profileId: string;
    name: string;
    dictRaw: string;
    whitelist: string[];
  } | null>(null);
  const profileSwitchSeqRef = useRef<number>(0);
  const downloadProgressMapRef = useRef<Record<string, ModelDownloadProgress>>({});
  const tabRef = useRef<AppTab>(tab);
  tabRef.current = tab;
  useEffect(() => {
    downloadProgressMapRef.current = downloadProgressMap;
  }, [downloadProgressMap]);
  useEffect(() => {
    settingsRef.current = {
      version: 1,
      strictOfflineMode,
      customModelSourceUrl,
      offlineModelEnabled,
      modelSelectMode,
      enabledModelIds: models.filter((m) => m.installed && m.enabled).map((m) => m.id),
      computePreference,
      autoCheckUpdates,
      acceptedDisclaimerVersion,
      showDisclaimerOnStartup: false,
      onboardingCompleted,
      rules,
      appendGuardPrompt,
      highlightRestored,
      autoOpenFolder,
      autoAddModelTerms,
      themeMode,
      dropEffectEnabled,
      dropEffectStyle,
      dropEffectSoundEnabled,
      customExportDir,
      scrubOfficeMetadata,
      redactExportFilename,
      globalShortcutEnabled,
      globalShortcut,
      activeProfileId,
      customTags,
      mappingHistoryStorage,
      postExportAuditEnabled,
      legacyImportPromptMode,
      placeholderColorMode,
    };
  }, [
    strictOfflineMode,
    customModelSourceUrl,
    offlineModelEnabled,
    modelSelectMode,
    computePreference,
    autoCheckUpdates,
    models,
    acceptedDisclaimerVersion,
    onboardingCompleted,
    rules,
    appendGuardPrompt,
    highlightRestored,
    autoOpenFolder,
    autoAddModelTerms,
    themeMode,
    dropEffectEnabled,
    dropEffectStyle,
    dropEffectSoundEnabled,
    customExportDir,
    scrubOfficeMetadata,
    redactExportFilename,
    globalShortcutEnabled,
    globalShortcut,
    activeProfileId,
    customTags,
    mappingHistoryStorage,
    postExportAuditEnabled,
    legacyImportPromptMode,
    placeholderColorMode,
  ]);
  const [resultsMap, setResultsMap] = useState<Record<string, DocRedactionResult>>({});
  const [globalMappings, setGlobalMappings] = useState<MappingEntry[]>([]);
  const [amountScaleFactor, setAmountScaleFactor] = useState<number | null>(null);
  const [discoveredTerms, setDiscoveredTerms] = useState<DiscoveredTerm[]>([]);
  const [activeInferenceBackends, setActiveInferenceBackends] = useState<
    ActiveModelBackendInfo[]
  >([]);
  const [modelWarnings, setModelWarnings] = useState<string[]>([]);
  const [selectedMapping, setSelectedMapping] = useState<MappingEntry | null>(null);
  const [dismissedSecrets, setDismissedSecrets] = useState<Record<string, boolean>>({});

  const [restoreDocs, setRestoreDocs] = useState<RestoreDoc[]>([]);
  const [activeRestoreId, setActiveRestoreId] = useState<string | null>(null);
  const [restoreResultsMap, setRestoreResultsMap] = useState<Record<string, DocRestoreResult>>({});
  const [matchedWmaps, setMatchedWmaps] = useState<WmapCandidate[]>([]);
  const [dismissedWmapKeys, setDismissedWmapKeys] = useState<Record<string, boolean>>({});
  const [activeLoadedWmapPath, setActiveLoadedWmapPath] = useState<string | null>(null);
  const [activeRestoreBatchDir, setActiveRestoreBatchDir] = useState<string | null>(null);
  const [lastExportBatchDir, setLastExportBatchDir] = useState<string | null>(null);
  const [pendingWmapTarget, setPendingWmapTarget] = useState<WmapCandidate | null>(null);
  const sessionPassphraseRef = useRef<string | null>(null);
  const autoUnlockAttemptedRef = useRef<Set<string>>(new Set());

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"models" | "rules" | "security" | "general">("models");

  useEffect(() => {
    if (!settingsOpen) return;
    void getExportStorageStatsApi(30)
      .then(setExportStorageStats)
      .catch(() => undefined);
    void getHardwareInfoApi(settingsRef.current.computePreference)
      .then(setHardwareInfo)
      .catch(() => undefined);
    void getMappingHistoryStatsApi()
      .then(setMappingHistoryStats)
      .catch(() => undefined);
  }, [settingsOpen]);
  const [exportOpen, setExportOpen] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [passphraseMode, setPassphraseMode] = useState<"export" | "import" | null>(null);
  const [contactOpen, setContactOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const feedbackOpenRef = useRef(false);
  feedbackOpenRef.current = feedbackOpen;
  const feedbackNativeDropRef = useRef<((paths: string[]) => void) | null>(null);
  const handleRegisterFeedbackNativeDrop = useCallback(
    (handler: ((paths: string[]) => void) | null) => {
      feedbackNativeDropRef.current = handler;
    },
    []
  );
  const [helpMenuOpen, setHelpMenuOpen] = useState(false);
  const helpMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!helpMenuOpen) return;
    const onPointerDown = (e: Event) => {
      if (!helpMenuRef.current?.contains(e.target as Node)) setHelpMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHelpMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [helpMenuOpen]);

  const handleOpenFeedback = useCallback(() => {
    setFeedbackOpen(true);
  }, []);

  const handleSubmitFeedback = useCallback(async (submission: FeedbackSubmission) => {
    // 等设置落盘后再发，避免刚打开的纯离线模式还没生效；后端会再检查一次
    await settingsSaveQueueRef.current;
    if (settingsRef.current.strictOfflineMode) {
      throw new Error(STRICT_OFFLINE_FEEDBACK_ERROR);
    }
    return submitFeedbackApi(submission);
  }, []);
  const [disclaimerOpen, setDisclaimerOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingStep, setOnboardingStep] = useState(0);
  const [onboardingMode, setOnboardingMode] = useState<"full" | "restore">("full");
  const [restoreTourHintVisible, setRestoreTourHintVisible] = useState(false);
  const activeOnboardingSteps =
    onboardingMode === "restore" ? RESTORE_ONBOARDING_STEPS : ONBOARDING_STEPS;
  const [trustOpen, setTrustOpen] = useState(false);
  const trustDismissArmedRef = useRef(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [toast, setToast] = useState<{
    id: number;
    message: string;
    actionLabel?: string;
    onAction?: () => void;
    durationMs?: number;
  } | null>(null);
  const toastSeqRef = useRef(0);
  const docsRef = useRef<QueueDoc[]>(docs);
  docsRef.current = docs;
  const activeDocIdRef = useRef<string | null>(activeDocId);
  activeDocIdRef.current = activeDocId;
  const dismissedSecretsRef = useRef<Record<string, boolean>>(dismissedSecrets);
  dismissedSecretsRef.current = dismissedSecrets;
  const clearUndoSnapshotRef = useRef<{
    docs: QueueDoc[];
    activeDocId: string | null;
    dismissedSecrets: Record<string, boolean>;
  } | null>(null);

  const showToast = useCallback(
    (
      msg: string,
      options?: {
        actionLabel?: string;
        onAction?: () => void;
        durationMs?: number;
      }
    ) => {
      toastSeqRef.current += 1;
      setToast({
        id: toastSeqRef.current,
        message: msg,
        actionLabel: options?.actionLabel,
        onAction: options?.onAction,
        durationMs: options?.durationMs ?? (options?.actionLabel ? 5000 : 2200),
      });
    },
    []
  );

  const persistSettings = useCallback(
    (overrides: Partial<AppSettings>): Promise<void> => {
      const next: AppSettings = {
        ...settingsRef.current,
        ...overrides,
        version: 1,
      };
      settingsRef.current = next;
      const queued = settingsSaveQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          try {
            await saveSettingsApi(next);
          } catch (e) {
            showToast(`保存偏好设置失败：${String(e)}`);
          }
        });
      settingsSaveQueueRef.current = queued;
      return queued;
    },
    [showToast]
  );

  const refreshProfilesList = useCallback(async () => {
    try {
      const list = await listProfilesApi();
      if (list.length > 0) {
        setProfiles(list);
      }
    } catch {
      // Keep previous list on transient read error.
    }
  }, []);

  const persistDictionaryImmediate = useCallback(
    (nextDictRaw: string, nextWhitelist: string[], explicitProfileId?: string): Promise<void> => {
      // Write gate: never overwrite disk before initial profile hydration finishes, or while in corrupt-file protection lock.
      if (!dictHydratedRef.current) {
        return Promise.resolve();
      }
      if (dictStorageErrorRef.current) {
        showToast("当前词库文件处于异常保护锁定状态，请先恢复历史备份后再保存");
        return Promise.resolve();
      }
      const targetId = explicitProfileId ?? activeProfileIdRef.current;
      const isCurrentActive = targetId === activeProfileIdRef.current;
      if (isCurrentActive) {
        if (dictDebounceTimerRef.current !== null) {
          window.clearTimeout(dictDebounceTimerRef.current);
          dictDebounceTimerRef.current = null;
        }
        dictRawRef.current = nextDictRaw;
        whitelistRef.current = nextWhitelist;
      }
      if (targetId === DEFAULT_PROFILE_ID) {
        defaultDictRawRef.current = nextDictRaw;
        defaultWhitelistRef.current = nextWhitelist;
        setDefaultDictRaw(nextDictRaw);
        setDefaultWhitelist(nextWhitelist);
      }
      const targetMeta = profilesRef.current.find((p) => p.id === targetId);
      const targetName =
        targetId === DEFAULT_PROFILE_ID
          ? DEFAULT_PROFILE_NAME
          : targetMeta?.name ?? targetId;
      if (dictSaveFlashTimerRef.current !== null) {
        window.clearTimeout(dictSaveFlashTimerRef.current);
        dictSaveFlashTimerRef.current = null;
      }
      setDictSaveStatus("saving");
      setDictSaveError(null);
      const queued = dictSaveQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          try {
            await saveProfileApi({
              version: 1,
              id: targetId,
              name: targetName,
              dictRaw: nextDictRaw,
              whitelist: nextWhitelist,
              updatedAt: "",
            });
            pendingFailedDictSaveRef.current = null;
            setDictSaveError(null);
            setDictSaveStatus("saved");
            dictSaveFlashTimerRef.current = window.setTimeout(() => {
              setDictSaveStatus((cur) => (cur === "saved" ? "idle" : cur));
              dictSaveFlashTimerRef.current = null;
            }, 2600);
            await refreshProfilesList();
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            pendingFailedDictSaveRef.current = {
              profileId: targetId,
              name: targetName,
              dictRaw: nextDictRaw,
              whitelist: nextWhitelist,
            };
            setDictSaveStatus("error");
            setDictSaveError(msg);
            showToast(`保存本机词库配置失败：${msg}`, { durationMs: 5000 });
          }
        });
      dictSaveQueueRef.current = queued;
      return queued;
    },
    [refreshProfilesList, showToast]
  );

  const retryPendingDictSave = useCallback(() => {
    const failed = pendingFailedDictSaveRef.current;
    if (failed) {
      void persistDictionaryImmediate(failed.dictRaw, failed.whitelist, failed.profileId);
    } else {
      void persistDictionaryImmediate(
        dictRawRef.current,
        whitelistRef.current,
        activeProfileIdRef.current
      );
    }
  }, [persistDictionaryImmediate]);

  const flushPendingDictionarySave = useCallback((): Promise<void> => {
    if (!dictHydratedRef.current || dictStorageErrorRef.current) {
      return dictSaveQueueRef.current;
    }
    if (dictDebounceTimerRef.current !== null) {
      window.clearTimeout(dictDebounceTimerRef.current);
      dictDebounceTimerRef.current = null;
      return persistDictionaryImmediate(
        dictRawRef.current,
        whitelistRef.current,
        activeProfileIdRef.current
      );
    }
    return dictSaveQueueRef.current;
  }, [persistDictionaryImmediate]);

  const persistDefaultProfileImmediate = useCallback(
    (nextDictRaw: string, nextWhitelist: string[]): Promise<void> => {
      if (!dictHydratedRef.current) {
        return Promise.resolve();
      }
      if (dictStorageErrorRef.current) {
        showToast("当前词库文件处于异常保护锁定状态，请先恢复历史备份后再保存");
        return Promise.resolve();
      }
      defaultDictRawRef.current = nextDictRaw;
      defaultWhitelistRef.current = nextWhitelist;
      setDefaultDictRaw(nextDictRaw);
      setDefaultWhitelist(nextWhitelist);
      if (activeProfileIdRef.current === DEFAULT_PROFILE_ID) {
        dictRawRef.current = nextDictRaw;
        whitelistRef.current = nextWhitelist;
        setDictRaw(nextDictRaw);
        setWhitelist(nextWhitelist);
      }
      if (dictSaveFlashTimerRef.current !== null) {
        window.clearTimeout(dictSaveFlashTimerRef.current);
        dictSaveFlashTimerRef.current = null;
      }
      setDictSaveStatus("saving");
      setDictSaveError(null);
      const queued = dictSaveQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          try {
            await saveProfileApi({
              version: 1,
              id: DEFAULT_PROFILE_ID,
              name: DEFAULT_PROFILE_NAME,
              dictRaw: nextDictRaw,
              whitelist: nextWhitelist,
              updatedAt: "",
            });
            pendingFailedDictSaveRef.current = null;
            setDictSaveError(null);
            setDictSaveStatus("saved");
            dictSaveFlashTimerRef.current = window.setTimeout(() => {
              setDictSaveStatus((cur) => (cur === "saved" ? "idle" : cur));
              dictSaveFlashTimerRef.current = null;
            }, 2600);
            await refreshProfilesList();
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            pendingFailedDictSaveRef.current = {
              profileId: DEFAULT_PROFILE_ID,
              name: DEFAULT_PROFILE_NAME,
              dictRaw: nextDictRaw,
              whitelist: nextWhitelist,
            };
            setDictSaveStatus("error");
            setDictSaveError(msg);
            showToast(`保存通用词库配置失败：${msg}`, { durationMs: 5000 });
          }
        });
      dictSaveQueueRef.current = queued;
      return queued;
    },
    [refreshProfilesList, showToast]
  );

  const handleSelectProfile = useCallback(
    async (profileId: string) => {
      const seq = ++profileSwitchSeqRef.current;
      try {
        await flushPendingDictionarySave().catch(() => undefined);
        const switched = await switchProfileApi(profileId);
        if (seq !== profileSwitchSeqRef.current) return;
        activeProfileIdRef.current = switched.id;
        setActiveProfileId(switched.id);
        dictRawRef.current = switched.dictRaw;
        whitelistRef.current = switched.whitelist;
        setDictRaw(switched.dictRaw);
        setWhitelist(switched.whitelist);
        if (switched.id === DEFAULT_PROFILE_ID) {
          setDefaultDictRaw(switched.dictRaw);
          setDefaultWhitelist(switched.whitelist);
        }
        setSelectedMapping(null);
        await refreshProfilesList();
        showToast(
          switched.id === DEFAULT_PROFILE_ID
            ? "已切换至「通用」基础词库包"
            : `已切换至项目词库「${switched.name}」（叠加「通用」基础词库）`
        );
      } catch (e) {
        showToast(`切换词库包失败：${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [flushPendingDictionarySave, refreshProfilesList, showToast]
  );

  const handleCreateProfile = useCallback(
    async (name: string) => {
      await flushPendingDictionarySave().catch(() => undefined);
      const created = await createProfileApi(name, "", []);
      const switched = await switchProfileApi(created.id);
      activeProfileIdRef.current = switched.id;
      setActiveProfileId(switched.id);
      dictRawRef.current = switched.dictRaw;
      whitelistRef.current = switched.whitelist;
      setDictRaw(switched.dictRaw);
      setWhitelist(switched.whitelist);
      setSelectedMapping(null);
      await refreshProfilesList();
      showToast(`已创建并切换至项目词库「${switched.name}」`);
    },
    [flushPendingDictionarySave, refreshProfilesList, showToast]
  );

  const handleRenameProfile = useCallback(
    async (profileId: string, newName: string) => {
      const updated = await renameProfileApi(profileId, newName);
      await refreshProfilesList();
      showToast(`已将词库包重命名为「${updated.name}」`);
    },
    [refreshProfilesList, showToast]
  );

  const handleDeleteProfile = useCallback(
    async (profileId: string) => {
      await flushPendingDictionarySave().catch(() => undefined);
      await deleteProfileApi(profileId);
      const def = await switchProfileApi(DEFAULT_PROFILE_ID);
      activeProfileIdRef.current = DEFAULT_PROFILE_ID;
      setActiveProfileId(DEFAULT_PROFILE_ID);
      const nextDict = def.updatedAt ? def.dictRaw : defaultDictRaw;
      const nextWl = def.updatedAt ? def.whitelist : defaultWhitelist;
      dictRawRef.current = nextDict;
      whitelistRef.current = nextWl;
      setDictRaw(nextDict);
      setWhitelist(nextWl);
      setDefaultDictRaw(nextDict);
      setDefaultWhitelist(nextWl);
      await refreshProfilesList();
      showToast("已删除项目词库包并切回「通用」");
    },
    [defaultDictRaw, defaultWhitelist, refreshProfilesList, showToast]
  );

  const handleExportProfileJson = useCallback(
    async (profileId: string) => {
      await flushPendingDictionarySave().catch(() => undefined);
      const targetProfile = profiles.find((p) => p.id === profileId);
      const path = await exportProfileJsonApi(profileId, autoOpenFolder, targetProfile?.name);
      if (!path) return;
      showToast(`已导出词库包（发给同事后可随时删除，不影响本机词库）：${path}`);
    },
    [autoOpenFolder, flushPendingDictionarySave, profiles, showToast]
  );

  const handleImportProfileJson = useCallback(async (): Promise<boolean> => {
    await flushPendingDictionarySave().catch(() => undefined);
    const imported = await importProfileJsonApi();
    if (!imported) return false;
    const switched = await switchProfileApi(imported.id);
    activeProfileIdRef.current = switched.id;
    setActiveProfileId(switched.id);
    dictRawRef.current = switched.dictRaw;
    whitelistRef.current = switched.whitelist;
    setDictRaw(switched.dictRaw);
    setWhitelist(switched.whitelist);
    await refreshProfilesList();
    showToast(`已导入并切换至词库包「${switched.name}」`);
    return true;
  }, [flushPendingDictionarySave, refreshProfilesList, showToast]);

  const persistDictionaryDebounced = useCallback(
    (nextDictRaw: string, nextWhitelist: string[]) => {
      dictRawRef.current = nextDictRaw;
      whitelistRef.current = nextWhitelist;
      if (dictDebounceTimerRef.current !== null) {
        window.clearTimeout(dictDebounceTimerRef.current);
      }
      dictDebounceTimerRef.current = window.setTimeout(() => {
        dictDebounceTimerRef.current = null;
        void persistDictionaryImmediate(dictRawRef.current, whitelistRef.current);
      }, 300);
    },
    [persistDictionaryImmediate]
  );

  const applyDictRawChange = useCallback(
    (nextRaw: string, debounced = false) => {
      dictRawRef.current = nextRaw;
      setDictRaw(nextRaw);
      if (debounced) {
        persistDictionaryDebounced(nextRaw, whitelistRef.current);
      } else {
        void persistDictionaryImmediate(nextRaw, whitelistRef.current);
      }
    },
    [persistDictionaryDebounced, persistDictionaryImmediate]
  );

  const applyWhitelistChange = useCallback(
    (nextWhitelist: string[]) => {
      whitelistRef.current = nextWhitelist;
      setWhitelist(nextWhitelist);
      void persistDictionaryImmediate(dictRawRef.current, nextWhitelist);
    },
    [persistDictionaryImmediate]
  );

  const handleQuickAddSelectionTerm = useCallback(
    (rawTerm: string, catCode: string) => {
      const term = rawTerm.trim();
      if (!term) return;

      const capturedProfileId = activeProfileIdRef.current;
      const prevDictRaw = dictRawRef.current;
      const prevWhitelist = [...whitelistRef.current];
      const prevDefaultDictRaw = defaultDictRawRef.current;
      const prevDefaultWhitelist = [...defaultWhitelistRef.current];
      const switchKey = dictSwitch(CODE_TO_CATEGORY[catCode] ?? "term");
      const reEnabled = switchKey !== null && !rules[switchKey] ? switchKey : null;

      setSessionIgnoredTerms((prev) => {
        if (!prev.has(term)) return prev;
        const next = new Set(prev);
        next.delete(term);
        return next;
      });
      const { nextDictRaw, action } = upsertDictRawTerm(prevDictRaw, term, catCode);
      const wasInWhitelist = prevWhitelist.includes(term);
      const wasInDefaultWhitelist =
        capturedProfileId !== DEFAULT_PROFILE_ID && prevDefaultWhitelist.includes(term);
      const nextWhitelist = wasInWhitelist
        ? prevWhitelist.filter((w) => w !== term)
        : prevWhitelist;

      dictRawRef.current = nextDictRaw;
      whitelistRef.current = nextWhitelist;
      setDictRaw(nextDictRaw);
      if (wasInWhitelist) {
        setWhitelist(nextWhitelist);
      }
      void persistDictionaryImmediate(nextDictRaw, nextWhitelist, capturedProfileId);
      if (wasInDefaultWhitelist) {
        void persistDefaultProfileImmediate(
          prevDefaultDictRaw,
          prevDefaultWhitelist.filter((w) => w !== term)
        );
      }

      if (reEnabled) {
        setRules((prev) => {
          const next = { ...prev, [reEnabled]: true };
          void persistSettings({ rules: next });
          return next;
        });
      }

      setSelectedMapping(null);

      let message: string;
      if (wasInWhitelist || wasInDefaultWhitelist) {
        message = `已将「${term}」从白名单移出，按 [${catCode}] 加入必脱词库`;
      } else if (action === "updated") {
        message = `已将「${term}」分类更新为 [${catCode}]`;
      } else {
        message = `已将「${term}」按 [${catCode}] 加入必脱词库`;
      }
      if (reEnabled) {
        message += `（已自动开启「${reEnabled === "person" ? "人名" : "单位"}」）`;
      }

      showToast(message, {
        actionLabel: "撤销",
        durationMs: 5000,
        onAction: () => {
          if (activeProfileIdRef.current === capturedProfileId) {
            dictRawRef.current = prevDictRaw;
            whitelistRef.current = prevWhitelist;
            setDictRaw(prevDictRaw);
            setWhitelist(prevWhitelist);
          }
          void persistDictionaryImmediate(prevDictRaw, prevWhitelist, capturedProfileId);
          if (wasInDefaultWhitelist) {
            void persistDefaultProfileImmediate(prevDefaultDictRaw, prevDefaultWhitelist);
          }
          if (reEnabled) {
            setRules((prev) => {
              const next = { ...prev, [reEnabled]: false };
              void persistSettings({ rules: next });
              return next;
            });
          }
          showToast(`已撤销「${term}」的划词入库`);
        },
      });
    },
    [persistDefaultProfileImmediate, persistDictionaryImmediate, persistSettings, rules, showToast]
  );

  const handleAddEntryToDict = useCallback(
    (payload: AddToDictConfirmPayload) => {
      const term = payload.primary.trim();
      if (!term) return;
      const aliases = payload.aliases;
      const catCode = payload.catCode;
      const allTerms = [term, ...aliases];
      const allTermSet = new Set(allTerms);

      const isWritingDefaultWhileCustomActive =
        payload.targetProfileId === DEFAULT_PROFILE_ID &&
        activeProfileIdRef.current !== DEFAULT_PROFILE_ID;

      const prevActiveDictRaw = dictRawRef.current;
      const prevActiveWhitelist = [...whitelistRef.current];
      const prevDefaultDictRaw = defaultDictRawRef.current;
      const prevDefaultWhitelist = [...defaultWhitelistRef.current];
      const prevSessionOnlyTerms = [...sessionOnlyTerms];

      const switchKey = dictSwitch(CODE_TO_CATEGORY[catCode] ?? "term");
      const reEnabled = switchKey !== null && !rules[switchKey] ? switchKey : null;

      setSessionIgnoredTerms((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const t of allTerms) {
          if (next.delete(t)) changed = true;
        }
        return changed ? next : prev;
      });
      setSessionOnlyTerms((prev) => {
        const next = prev.filter((g) => !allTermSet.has(g.primary));
        return next.length === prev.length ? prev : next;
      });

      const baseDictRaw = isWritingDefaultWhileCustomActive
        ? prevDefaultDictRaw
        : prevActiveDictRaw;
      const { nextDictRaw, action } = upsertDictRawTerm(
        baseDictRaw,
        term,
        catCode,
        aliases,
        payload.customReplacement
      );

      const nextActiveWhitelist = prevActiveWhitelist.filter((w) => !allTermSet.has(w));
      const activeWlChanged = nextActiveWhitelist.length !== prevActiveWhitelist.length;
      const nextDefaultWhitelist = prevDefaultWhitelist.filter((w) => !allTermSet.has(w));
      const defaultWlChanged = nextDefaultWhitelist.length !== prevDefaultWhitelist.length;
      const removedFromWhitelist = activeWlChanged || defaultWlChanged;

      if (isWritingDefaultWhileCustomActive) {
        void persistDefaultProfileImmediate(nextDictRaw, nextDefaultWhitelist);
        if (activeWlChanged) {
          whitelistRef.current = nextActiveWhitelist;
          setWhitelist(nextActiveWhitelist);
          void persistDictionaryImmediate(prevActiveDictRaw, nextActiveWhitelist);
        }
      } else {
        dictRawRef.current = nextDictRaw;
        whitelistRef.current = nextActiveWhitelist;
        setDictRaw(nextDictRaw);
        if (activeWlChanged) {
          setWhitelist(nextActiveWhitelist);
        }
        void persistDictionaryImmediate(nextDictRaw, nextActiveWhitelist);
        if (activeProfileIdRef.current !== DEFAULT_PROFILE_ID && defaultWlChanged) {
          void persistDefaultProfileImmediate(prevDefaultDictRaw, nextDefaultWhitelist);
        }
      }

      if (reEnabled) {
        setRules((prev) => {
          const next = { ...prev, [reEnabled]: true };
          void persistSettings({ rules: next });
          return next;
        });
      }

      setSelectedMapping(null);

      const targetProfileName = isWritingDefaultWhileCustomActive
        ? DEFAULT_PROFILE_NAME
        : profilesRef.current.find((p) => p.id === activeProfileIdRef.current)?.name ??
          DEFAULT_PROFILE_NAME;
      const profileSuffix =
        profilesRef.current.length > 1 ? `「${targetProfileName}」` : "";
      const aliasSuffix = aliases.length > 0 ? `（含 ${aliases.length} 个简称）` : "";

      let message: string;
      if (removedFromWhitelist) {
        message = `已将「${term}」${aliasSuffix}从白名单移出，按 [${catCode}] 加入${profileSuffix}词库`;
      } else if (action === "updated") {
        message = `已更新${profileSuffix}词库中的「${term}」${aliasSuffix}为 [${catCode}]`;
      } else {
        message = `已将「${term}」${aliasSuffix}按 [${catCode}] 加入${profileSuffix}词库`;
      }
      if (reEnabled) {
        message += `（已自动开启「${reEnabled === "person" ? "人名" : "单位"}」）`;
      }

      const capturedProfileId = activeProfileIdRef.current;
      showToast(message, {
        actionLabel: "撤销",
        durationMs: 5000,
        onAction: () => {
          setSessionOnlyTerms(prevSessionOnlyTerms);
          if (isWritingDefaultWhileCustomActive) {
            void persistDefaultProfileImmediate(prevDefaultDictRaw, prevDefaultWhitelist);
            if (activeWlChanged) {
              if (activeProfileIdRef.current === capturedProfileId) {
                whitelistRef.current = prevActiveWhitelist;
                setWhitelist(prevActiveWhitelist);
              }
              void persistDictionaryImmediate(prevActiveDictRaw, prevActiveWhitelist, capturedProfileId);
            }
          } else {
            if (activeProfileIdRef.current === capturedProfileId) {
              dictRawRef.current = prevActiveDictRaw;
              whitelistRef.current = prevActiveWhitelist;
              setDictRaw(prevActiveDictRaw);
              setWhitelist(prevActiveWhitelist);
            }
            void persistDictionaryImmediate(prevActiveDictRaw, prevActiveWhitelist, capturedProfileId);
            if (capturedProfileId !== DEFAULT_PROFILE_ID && defaultWlChanged) {
              void persistDefaultProfileImmediate(prevDefaultDictRaw, prevDefaultWhitelist);
            }
          }
          if (reEnabled) {
            setRules((prev) => {
              const next = { ...prev, [reEnabled]: false };
              void persistSettings({ rules: next });
              return next;
            });
          }
          showToast(`已撤销「${term}」加入词库`);
        },
      });
    },
    [
      persistDefaultProfileImmediate,
      persistDictionaryImmediate,
      persistSettings,
      rules,
      sessionOnlyTerms,
      showToast,
    ]
  );

  const handleEditEntryInDict = useCallback(
    (originalTerm: string, payload: AddToDictConfirmPayload) => {
      const nextPrimary = payload.primary.trim();
      if (!nextPrimary) return;
      const aliases = payload.aliases;
      const catCode = payload.catCode;
      const allTerms = [nextPrimary, ...aliases];
      const allTermSet = new Set(allTerms);

      const isEditingDefaultWhileCustomActive =
        payload.targetProfileId === DEFAULT_PROFILE_ID &&
        activeProfileIdRef.current !== DEFAULT_PROFILE_ID;

      const prevActiveDictRaw = dictRawRef.current;
      const prevActiveWhitelist = [...whitelistRef.current];
      const prevDefaultDictRaw = defaultDictRawRef.current;
      const prevDefaultWhitelist = [...defaultWhitelistRef.current];

      const baseDictRaw = isEditingDefaultWhileCustomActive
        ? prevDefaultDictRaw
        : prevActiveDictRaw;
      const { nextDictRaw, changed } = replaceDictRawEntry(
        baseDictRaw,
        originalTerm,
        nextPrimary,
        catCode,
        aliases,
        payload.customReplacement
      );

      setSelectedMapping(null);
      if (!changed) {
        showToast("词库词条未发生变化");
        return;
      }

      const nextActiveWhitelist = prevActiveWhitelist.filter((w) => !allTermSet.has(w));
      const activeWlChanged = nextActiveWhitelist.length !== prevActiveWhitelist.length;
      const nextDefaultWhitelist = prevDefaultWhitelist.filter((w) => !allTermSet.has(w));
      const defaultWlChanged = nextDefaultWhitelist.length !== prevDefaultWhitelist.length;

      if (isEditingDefaultWhileCustomActive) {
        void persistDefaultProfileImmediate(nextDictRaw, nextDefaultWhitelist);
        if (activeWlChanged) {
          whitelistRef.current = nextActiveWhitelist;
          setWhitelist(nextActiveWhitelist);
          void persistDictionaryImmediate(prevActiveDictRaw, nextActiveWhitelist);
        }
      } else {
        dictRawRef.current = nextDictRaw;
        whitelistRef.current = nextActiveWhitelist;
        setDictRaw(nextDictRaw);
        if (activeWlChanged) {
          setWhitelist(nextActiveWhitelist);
        }
        void persistDictionaryImmediate(nextDictRaw, nextActiveWhitelist);
        if (activeProfileIdRef.current !== DEFAULT_PROFILE_ID && defaultWlChanged) {
          void persistDefaultProfileImmediate(prevDefaultDictRaw, nextDefaultWhitelist);
        }
      }

      const msg =
        originalTerm === nextPrimary
          ? `已更新词库词条「${nextPrimary}」（[${catCode}]）`
          : `已修改词库词条：「${originalTerm}」→「${nextPrimary}」（[${catCode}]）`;

      const capturedProfileId = activeProfileIdRef.current;
      showToast(msg, {
        actionLabel: "撤销",
        durationMs: 5000,
        onAction: () => {
          if (isEditingDefaultWhileCustomActive) {
            void persistDefaultProfileImmediate(prevDefaultDictRaw, prevDefaultWhitelist);
            if (activeWlChanged) {
              if (activeProfileIdRef.current === capturedProfileId) {
                whitelistRef.current = prevActiveWhitelist;
                setWhitelist(prevActiveWhitelist);
              }
              void persistDictionaryImmediate(prevActiveDictRaw, prevActiveWhitelist, capturedProfileId);
            }
          } else {
            if (activeProfileIdRef.current === capturedProfileId) {
              dictRawRef.current = prevActiveDictRaw;
              whitelistRef.current = prevActiveWhitelist;
              setDictRaw(prevActiveDictRaw);
              setWhitelist(prevActiveWhitelist);
            }
            void persistDictionaryImmediate(prevActiveDictRaw, prevActiveWhitelist, capturedProfileId);
            if (capturedProfileId !== DEFAULT_PROFILE_ID && defaultWlChanged) {
              void persistDefaultProfileImmediate(prevDefaultDictRaw, prevDefaultWhitelist);
            }
          }
          showToast(`已撤销对「${originalTerm}」的词库修改`);
        },
      });
    },
    [persistDefaultProfileImmediate, persistDictionaryImmediate, showToast]
  );

  const handleRemoveEntryFromDict = useCallback(
    (originalTerm: string, targetProfileId: string) => {
      const isEditingDefaultWhileCustomActive =
        targetProfileId === DEFAULT_PROFILE_ID &&
        activeProfileIdRef.current !== DEFAULT_PROFILE_ID;

      const prevActiveDictRaw = dictRawRef.current;
      const prevActiveWhitelist = [...whitelistRef.current];
      const prevDefaultDictRaw = defaultDictRawRef.current;
      const prevDefaultWhitelist = [...defaultWhitelistRef.current];

      const baseDictRaw = isEditingDefaultWhileCustomActive
        ? prevDefaultDictRaw
        : prevActiveDictRaw;
      const { nextDictRaw, removed, removedPrimary } = removeDictRawEntry(baseDictRaw, originalTerm);

      setSelectedMapping(null);
      if (!removed) {
        showToast(`未在词库中找到「${originalTerm}」`);
        return;
      }

      if (isEditingDefaultWhileCustomActive) {
        void persistDefaultProfileImmediate(nextDictRaw, prevDefaultWhitelist);
      } else {
        dictRawRef.current = nextDictRaw;
        setDictRaw(nextDictRaw);
        void persistDictionaryImmediate(nextDictRaw, prevActiveWhitelist);
      }

      const capturedProfileId = activeProfileIdRef.current;
      const displayTerm = removedPrimary ?? originalTerm;
      showToast(`已将「${displayTerm}」移出自定义词库`, {
        actionLabel: "撤销",
        durationMs: 5000,
        onAction: () => {
          if (isEditingDefaultWhileCustomActive) {
            void persistDefaultProfileImmediate(prevDefaultDictRaw, prevDefaultWhitelist);
          } else {
            if (activeProfileIdRef.current === capturedProfileId) {
              dictRawRef.current = prevActiveDictRaw;
              setDictRaw(prevActiveDictRaw);
            }
            void persistDictionaryImmediate(prevActiveDictRaw, prevActiveWhitelist, capturedProfileId);
          }
          showToast(`已恢复词库词条「${displayTerm}」`);
        },
      });
    },
    [persistDefaultProfileImmediate, persistDictionaryImmediate, showToast]
  );

  useEffect(() => {
    const onBeforeUnload = () => {
      void flushPendingDictionarySave();
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    let unlistenClose: (() => void) | null = null;
    let disposed = false;
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      void (async () => {
        try {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          const win = getCurrentWindow();
          // After this handler Tauri calls win.destroy(), which needs core:window:allow-destroy.
          const unlisten = await win.onCloseRequested(async () => {
            const flushed = (async () => {
              await flushPendingDictionarySave().catch(() => undefined);
              await settingsSaveQueueRef.current.catch(() => undefined);
            })();
            // A stuck disk write must never keep the window from closing.
            await Promise.race([
              flushed,
              new Promise<void>((resolve) => window.setTimeout(resolve, CLOSE_FLUSH_TIMEOUT_MS)),
            ]);
          });
          if (disposed) {
            unlisten();
          } else {
            unlistenClose = unlisten;
          }
        } catch {
          // Ignore outside Tauri runtime.
        }
      })();
    }

    return () => {
      disposed = true;
      window.removeEventListener("beforeunload", onBeforeUnload);
      unlistenClose?.();
      if (dictSaveFlashTimerRef.current !== null) {
        window.clearTimeout(dictSaveFlashTimerRef.current);
        dictSaveFlashTimerRef.current = null;
      }
      if (dictDebounceTimerRef.current !== null) {
        void flushPendingDictionarySave();
      }
    };
  }, [flushPendingDictionarySave]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), toast.durationMs ?? 2200);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Apply light/dark theme to <html data-theme> without flicker.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = themeMode === "system" ? (mq.matches ? "dark" : "light") : themeMode;
      document.documentElement.dataset.theme = resolved;
      try {
        if (themeMode === "system") {
          window.localStorage.removeItem("wuming_theme_mode");
        } else {
          window.localStorage.setItem("wuming_theme_mode", themeMode);
        }
      } catch {
        // Ignore storage errors.
      }
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [themeMode]);

  // Detect Windows vs macOS styling tokens once on mount, and load persisted settings + models.
  useEffect(() => {
    const forceWin = new URLSearchParams(window.location.search).get("os") === "win";
    const isWin = forceWin || navigator.userAgent.toLowerCase().includes("windows");
    document.body.setAttribute("data-os", isWin ? "win" : "mac");

    let cancelled = false;
    let unlistenResize: (() => void) | null = null;
    if (IS_WIN_TAURI) {
      void (async () => {
        try {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          const win = getCurrentWindow();
          if (!cancelled) {
            setIsWindowMaximized(await win.isMaximized());
          }
          const unlisten = await win.onResized(async () => {
            try {
              if (!cancelled) {
                setIsWindowMaximized(await win.isMaximized());
              }
            } catch {
              // Ignore transient resize query errors.
            }
          });
          if (cancelled) {
            unlisten();
          } else {
            unlistenResize = unlisten;
          }
        } catch {
          // Ignore when running outside Tauri window context.
        }
      })();
    }

    let silentCheckTimer: number | null = null;
    Promise.allSettled([
      getSettingsApi(),
      listModelsApi(),
      bootstrapProfilesApi(),
      getAppVersionApi().catch(() => APP_FALLBACK_VERSION),
      getUpdateStatusApi().catch((): UpdateStatus => ({ kind: "idle" })),
      getExportDirInfoApi().catch(
        (): ExportDirInfo => ({
          defaultDir: "~/Documents/悟鸣文档脱敏专家/导出",
          effectiveDir: "~/Documents/悟鸣文档脱敏专家/导出",
          sharedDir: "~/Desktop",
          isCustom: false,
        })
      ),
      getSecurityStatusApi().catch(() => null),
    ])
      .then(async ([settingsRes, modelsRes, bootstrapRes, versionRes, updateRes, exportDirRes, secRes]) => {
        if (cancelled) return;
        const loadedSettings =
          settingsRes.status === "fulfilled" ? settingsRes.value : DEFAULT_APP_SETTINGS;
        const loadedVersion =
          versionRes.status === "fulfilled" ? versionRes.value : APP_FALLBACK_VERSION;
        const initialUpdateStatus: UpdateStatus =
          updateRes.status === "fulfilled" ? updateRes.value : { kind: "idle" };
        if (secRes.status === "fulfilled" && secRes.value) {
          setSecurityStatus(secRes.value);
        }

        setStrictOfflineMode(loadedSettings.strictOfflineMode);
        setCustomModelSourceUrl(loadedSettings.customModelSourceUrl);
        setOfflineModelEnabled(loadedSettings.offlineModelEnabled);
        setModelSelectMode(loadedSettings.modelSelectMode);
        setComputePreference(loadedSettings.computePreference);
        setAutoCheckUpdates(loadedSettings.autoCheckUpdates);
        setAcceptedDisclaimerVersion(loadedSettings.acceptedDisclaimerVersion);
        setOnboardingCompleted(loadedSettings.onboardingCompleted);
        if (loadedSettings.onboardingCompleted && !readRestoreTourHintSeen()) {
          setRestoreTourHintVisible(true);
        }
        if (!loadedSettings.onboardingCompleted) {
          setDocs((prev) => {
            if (prev.length > 0) return prev;
            return INITIAL_DOCS.map((d) => ({ ...d }));
          });
          setActiveDocId((prev) => prev ?? INITIAL_DOCS[0].id);
        }
        if (loadedSettings.rules) {
          setRules(normalizeRules(loadedSettings.rules));
        }
        setAppendGuardPrompt(loadedSettings.appendGuardPrompt ?? true);
        setHighlightRestored(loadedSettings.highlightRestored ?? true);
        setAutoOpenFolder(loadedSettings.autoOpenFolder ?? true);
        setAutoAddModelTerms(Boolean(loadedSettings.autoAddModelTerms));
        setThemeMode(loadedSettings.themeMode ?? "system");
        setDropEffectEnabled(loadedSettings.dropEffectEnabled ?? true);
        setDropEffectStyle(loadedSettings.dropEffectStyle ?? "redact-swipe");
        setDropEffectSoundEnabled(Boolean(loadedSettings.dropEffectSoundEnabled));
        setCustomExportDir(loadedSettings.customExportDir);
        setScrubOfficeMetadata(loadedSettings.scrubOfficeMetadata ?? true);
        setRedactExportFilename(loadedSettings.redactExportFilename ?? true);
        setMappingHistoryStorage(loadedSettings.mappingHistoryStorage ?? "memory_only");
        setPostExportAuditEnabled(loadedSettings.postExportAuditEnabled ?? true);
        const normalizedLegacyPromptMode: LegacyImportPromptMode =
          loadedSettings.legacyImportPromptMode === "always_ask" ||
          loadedSettings.legacyImportPromptMode === "never"
            ? loadedSettings.legacyImportPromptMode
            : "ask_on_degraded";
        setLegacyImportPromptMode(normalizedLegacyPromptMode);
        setPlaceholderColorMode(
          loadedSettings.placeholderColorMode === "category" ? "category" : "source"
        );
        setGlobalShortcutEnabled(loadedSettings.globalShortcutEnabled ?? true);
        setGlobalShortcut(loadedSettings.globalShortcut ?? "Alt+Shift+R");
        setCustomTags(
          Array.isArray(loadedSettings.customTags)
            ? loadedSettings.customTags.filter((t) => !CODE_TO_CATEGORY[t.code])
            : []
        );
        if (exportDirRes.status === "fulfilled") {
          setExportDirInfo(exportDirRes.value);
        }
        setAppVersion(loadedVersion);
        setUpdateStatus(initialUpdateStatus);
        if (initialUpdateStatus.kind === "ready_to_install") {
          lastReadyVersionRef.current = initialUpdateStatus.version;
        }
        settingsRef.current = {
          ...DEFAULT_APP_SETTINGS,
          ...loadedSettings,
          legacyImportPromptMode: normalizedLegacyPromptMode,
        };

        getHardwareInfoApi(loadedSettings.computePreference)
          .then((hw) => {
            if (!cancelled) setHardwareInfo(hw);
          })
          .catch(() => undefined);

        if (modelsRes.status === "fulfilled" && modelsRes.value && modelsRes.value.length > 0) {
          setModels(
            mergeModelsWithEnabled(
              modelsRes.value,
              loadedSettings.enabledModelIds,
              loadedSettings.modelSelectMode
            )
          );
        }

        let baseDict = DEFAULT_DICT_RAW;
        let baseWl = DEFAULT_WHITELIST;
        let loadedProfiles: RedactionProfileSummary[] = [
          {
            id: DEFAULT_PROFILE_ID,
            name: DEFAULT_PROFILE_NAME,
            isDefault: true,
            dictCount: 0,
            whitelistCount: baseWl.length,
            updatedAt: "",
          },
        ];

        if (bootstrapRes.status === "fulfilled") {
          const boot = bootstrapRes.value;
          setDictDataDir(boot.dataDir || "~/.wredaction");
          if (boot.recoveryNotice) {
            setDictRecoveryNotice(boot.recoveryNotice);
          }
          if (boot.storageError) {
            setDictStorageError(boot.storageError);
          }
          if (boot.defaultExistsOnDisk) {
            baseDict = boot.defaultProfile.dictRaw;
            baseWl = boot.defaultProfile.whitelist;
          }
          if (boot.profiles.length > 0) {
            loadedProfiles = boot.profiles;
          }
        } else {
          setDictStorageError(
            `读取本机词库失败（已暂停自动覆写以防丢失）：${String(bootstrapRes.reason)}`
          );
        }

        if (!cancelled) {
          setDefaultDictRaw(baseDict);
          setDefaultWhitelist(baseWl);
          setProfiles(loadedProfiles);
        }

        const desiredProfileId = loadedSettings.activeProfileId || DEFAULT_PROFILE_ID;
        if (
          desiredProfileId !== DEFAULT_PROFILE_ID &&
          loadedProfiles.some((p) => p.id === desiredProfileId)
        ) {
          try {
            const activeProf = await getProfileApi(desiredProfileId);
            if (!cancelled) {
              activeProfileIdRef.current = activeProf.id;
              setActiveProfileId(activeProf.id);
              dictRawRef.current = activeProf.dictRaw;
              whitelistRef.current = activeProf.whitelist;
              setDictRaw(activeProf.dictRaw);
              setWhitelist(activeProf.whitelist);
            }
          } catch {
            if (!cancelled) {
              activeProfileIdRef.current = DEFAULT_PROFILE_ID;
              setActiveProfileId(DEFAULT_PROFILE_ID);
              dictRawRef.current = baseDict;
              whitelistRef.current = baseWl;
              setDictRaw(baseDict);
              setWhitelist(baseWl);
            }
          }
        } else if (!cancelled) {
          activeProfileIdRef.current = DEFAULT_PROFILE_ID;
          setActiveProfileId(DEFAULT_PROFILE_ID);
          dictRawRef.current = baseDict;
          whitelistRef.current = baseWl;
          setDictRaw(baseDict);
          setWhitelist(baseWl);
        }
        if (!cancelled) {
          dictHydratedRef.current = true;
        }

        silentCheckTimer = window.setTimeout(() => {
          if (
            cancelled ||
            settingsRef.current.strictOfflineMode ||
            !settingsRef.current.autoCheckUpdates
          ) {
            return;
          }
          void checkForUpdateApi(true).catch(() => undefined);
        }, 2000);
      })
      .finally(() => {
        if (!cancelled) setSettingsLoaded(true);
      });

    return () => {
      cancelled = true;
      unlistenResize?.();
      if (silentCheckTimer !== null) {
        window.clearTimeout(silentCheckTimer);
      }
    };
  }, []);

  // Subscribe to backend/browser app update status events.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listenAppUpdateStatus((status) => {
      if (disposed) return;
      setUpdateStatus(status);
      if (status.kind === "ready_to_install" && lastReadyVersionRef.current !== status.version) {
        lastReadyVersionRef.current = status.version;
        setUpdateBannerDismissed(false);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, []);

  // Subscribe to backend/browser model download progress events.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listenModelDownloadProgress((progress) => {
      if (disposed) return;
      if (progress.stage === "done") {
        setDownloadProgressMap((prev) => {
          const next = { ...prev };
          delete next[progress.modelId];
          return next;
        });
        listModelsApi().then((list) => {
          if (disposed || !list || list.length === 0) return;
          // Preserve current enabledModelIds so newly installed model stays unchecked by default.
          setModels(
            mergeModelsWithEnabled(
              list,
              settingsRef.current.enabledModelIds,
              settingsRef.current.modelSelectMode
            )
          );
        });
        showToast("安装完成，可按需勾选启用");
        return;
      }

      if (progress.stage === "cancelled") {
        setDownloadProgressMap((prev) => {
          const next = { ...prev };
          delete next[progress.modelId];
          return next;
        });
        showToast("已取消模型下载");
        return;
      }

      setDownloadProgressMap((prev) => ({
        ...prev,
        [progress.modelId]: progress,
      }));
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [showToast]);

  const enabledModelIds = useMemo(
    () => models.filter((m) => m.installed && m.enabled && m.engineReady).map((m) => m.id),
    [models]
  );
  const enabledModelsSignature = useMemo(
    () =>
      models
        .filter((m) => m.installed && m.enabled && m.engineReady)
        .map((m) => `${m.id}:${m.localPath ?? ""}:${m.installedAt ?? ""}`)
        .join("|"),
    [models]
  );

  const hasEnabledModel = useMemo(
    () => offlineModelEnabled && enabledModelIds.length > 0,
    [offlineModelEnabled, enabledModelIds]
  );

  const sessionOnlyTermSet = useMemo(
    () => new Set(sessionOnlyTerms.map((g) => g.primary)),
    [sessionOnlyTerms]
  );

  const effectiveDictRaw = useMemo(() => {
    if (activeProfileId === DEFAULT_PROFILE_ID) {
      return dictRaw;
    }
    return [dictRaw.trim(), defaultDictRaw.trim()].filter(Boolean).join("\n");
  }, [activeProfileId, dictRaw, defaultDictRaw]);

  const effectiveWhitelist = useMemo(() => {
    if (activeProfileId === DEFAULT_PROFILE_ID) {
      return whitelist;
    }
    return Array.from(new Set([...defaultWhitelist, ...whitelist]));
  }, [activeProfileId, whitelist, defaultWhitelist]);

  const effectiveWhitelistWithSession = useMemo(() => {
    if (sessionIgnoredTerms.size === 0) return effectiveWhitelist;
    return Array.from(new Set([...effectiveWhitelist, ...sessionIgnoredTerms]));
  }, [effectiveWhitelist, sessionIgnoredTerms]);

  const activeProfileSummary = useMemo(
    () =>
      profiles.find((p) => p.id === activeProfileId) ??
      profiles[0] ?? {
        id: DEFAULT_PROFILE_ID,
        name: DEFAULT_PROFILE_NAME,
        isDefault: true,
        dictCount: 0,
        whitelistCount: whitelist.length,
        updatedAt: "",
      },
    [profiles, activeProfileId, whitelist.length]
  );

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    listenFileLoadProgress((progress) => {
      if (disposed) return;
      if (progress.done) {
        setLoadProgress(null);
      } else {
        setLoadProgress(progress);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    listenExportProgress((progress) => {
      if (disposed) return;
      if (progress.done) {
        setExportProgress(null);
      } else {
        setExportProgress(progress);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (auditStampTimerRef.current !== null) {
        window.clearTimeout(auditStampTimerRef.current);
      }
    };
  }, []);

  // Re-run redaction whenever inputs, dictionary, whitelist, rules, or model state change.
  useEffect(() => {
    if (docs.length === 0) {
      setIsRedactingSlow(false);
      setResultsMap({});
      setDiscoveredTerms([]);
      setActiveInferenceBackends([]);
      setModelWarnings([]);
      return;
    }
    let cancelled = false;
    let slowTimer: number | null = null;
    const timer = window.setTimeout(() => {
      slowTimer = window.setTimeout(() => {
        if (!cancelled) setIsRedactingSlow(true);
      }, 300);
      redactBatchApi({
      docs: docs.map((d) => ({
        id: d.id,
        name: d.name,
        content: d.content,
        tableFields: d.tableFields,
      })),
      whitelist: effectiveWhitelistWithSession,
      dictRaw: effectiveDictRaw,
      autoDictTerms: Array.from(autoDictTerms),
      rules,
      offlineModelEnabled: hasEnabledModel,
      enabledModelIds,
      computePreference,
      sessionTerms: sessionOnlyTerms,
    }).then((out) => {
      if (slowTimer !== null) {
        window.clearTimeout(slowTimer);
        slowTimer = null;
      }
      if (cancelled) return;
      setIsRedactingSlow(false);
      const map: Record<string, DocRedactionResult> = {};
      for (const r of out.results) {
        map[r.docId] = r;
      }
      setResultsMap(map);
      setGlobalMappings(out.globalMappings);
      setAmountScaleFactor(out.amountScaleFactor ?? null);
      const eligibleDiscovered = out.discoveredTerms.filter(
        (t) => !isEphemeralAmountOrDateTerm(t)
      );
      setDiscoveredTerms(eligibleDiscovered);
      setActiveInferenceBackends(out.activeInferenceBackends ?? []);
      setModelWarnings(out.modelWarnings ?? []);
      void getSecurityStatusApi()
        .then((status) => {
          if (!cancelled) setSecurityStatus(status);
        })
        .catch(() => undefined);

      if (autoAddModelTerms && eligibleDiscovered.length > 0) {
        const linesToAdd = eligibleDiscovered.map(
          (t) => `${t.text} => ${CATEGORY_CODE[t.category]}`
        );
        setAutoDictTerms((prev) => {
          const next = new Set(prev);
          eligibleDiscovered.forEach((t) => next.add(t.text));
          return next;
        });
        const nextRaw = dictRawRef.current
          ? `${linesToAdd.join("\n")}\n${dictRawRef.current}`
          : linesToAdd.join("\n");
        applyDictRawChange(nextRaw);
      }
      }).catch((e) => {
        if (slowTimer !== null) {
          window.clearTimeout(slowTimer);
          slowTimer = null;
        }
        if (!cancelled) {
          setIsRedactingSlow(false);
          showToast(`脱敏计算失败：${e instanceof Error ? e.message : String(e)}`);
        }
      });
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (slowTimer !== null) window.clearTimeout(slowTimer);
      setIsRedactingSlow(false);
    };
  }, [
    docs,
    effectiveWhitelistWithSession,
    effectiveDictRaw,
    autoDictTerms,
    rules,
    hasEnabledModel,
    enabledModelsSignature,
    computePreference,
    autoAddModelTerms,
    applyDictRawChange,
    sessionOnlyTerms,
  ]);

  // Main RestoreView shares session mappings from batch redaction / imported .wmap,
  // with quick-clipboard mappings as fallback so users can restore quick-redacted text here too.
  const effectiveRestoreMappings = useMemo(() => {
    if (lastQuickMappings.length === 0) return globalMappings;
    if (globalMappings.length === 0) return lastQuickMappings;
    const map = new Map<string, MappingEntry>();
    for (const m of lastQuickMappings) map.set(m.token, m);
    for (const m of globalMappings) map.set(m.token, m);
    return Array.from(map.values());
  }, [globalMappings, lastQuickMappings]);

  // Re-run restore whenever restoreDocs or effectiveRestoreMappings change.
  useEffect(() => {
    let cancelled = false;
    if (restoreDocs.length === 0) {
      setRestoreResultsMap({});
      return;
    }
    restoreBatchApi(
      restoreDocs.map((d) => ({
        docId: d.id,
        aiText: d.aiText,
        mappings: effectiveRestoreMappings,
        fuzzyConfirmed: d.fuzzyConfirmed,
      }))
    ).then((resList) => {
      if (cancelled) return;
      const map: Record<string, DocRestoreResult> = {};
      for (const r of resList) {
        map[r.docId] = r;
      }
      setRestoreResultsMap(map);
    }).catch((e) => {
      if (!cancelled) {
        showToast(`还原计算失败：${e instanceof Error ? e.message : String(e)}`);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [restoreDocs, effectiveRestoreMappings]);

  const buildRestoreDemoFromSelected = useCallback(() => {
    const selectedDocs = docs.filter((d) => d.selected);
    const [lb, rb] = bracketsForStyle(rules.placeholderStyle);
    const firstTokenRe = new RegExp(`\\${lb}([^\\${rb}]+)\\${rb}`);

    const built: RestoreDoc[] = selectedDocs.map((d, idx) => {
      const base = resultsMap[d.id]?.redactedText ?? d.content;
      const aiText = idx === 0 ? base.replace(firstTokenRe, "[$1]") : base;
      const demoStem = computeEffectiveExportStem(
        d.name,
        resultsMap[d.id]?.redactedNameStem,
        redactExportFilename
      );
      return {
        id: `r_${d.id}`,
        name: `${demoStem}_已脱敏.${exportExt(d.ext)}`,
        ext: d.ext,
        sourcePath: d.sourcePath,
        warning: d.warning,
        formatFidelity: d.formatFidelity,
        conversionDiag: d.conversionDiag,
        aiText,
        fuzzyConfirmed: false,
      };
    });
    setRestoreDocs(built);
    setActiveRestoreId(built[0]?.id ?? null);
  }, [docs, resultsMap, rules.placeholderStyle, redactExportFilename]);

  const handleSwitchTab = (next: AppTab) => {
    setTab(next);
    if (next === "restore" && restoreDocs.length === 0 && docs.some((d) => d.selected)) {
      buildRestoreDemoFromSelected();
    }
  };

  const commitFilesToRedactQueue = useCallback((files: LoadedFile[]): QueueDoc[] => {
    const added: QueueDoc[] = files.map((item) => {
      const hasSecret = SECRET_RE.test(item.content);
      return {
        id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: item.name,
        ext: item.ext,
        sourcePath: item.path,
        selected: !hasSecret,
        content: item.content,
        tableFields: item.tableFields ?? undefined,
        warning: item.warning ?? undefined,
        formatFidelity: item.formatFidelity ?? undefined,
        conversionDiag: item.conversionDiag ?? undefined,
      };
    });
    if (added.length > 0) {
      clearUndoSnapshotRef.current = null;
      setDocs((prev) => [...added, ...prev]);
      setActiveDocId(added[0].id);
    }
    return added;
  }, []);

  const commitFilesToRestoreQueue = useCallback((files: LoadedFile[]): RestoreDoc[] => {
    const added: RestoreDoc[] = files.map((item) => ({
      id: `r_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: item.name,
      ext: item.ext,
      sourcePath: item.path,
      warning: item.warning ?? undefined,
      formatFidelity: item.formatFidelity ?? undefined,
      conversionDiag: item.conversionDiag ?? undefined,
      aiText: item.content,
      fuzzyConfirmed: false,
    }));
    if (added.length > 0) {
      setRestoreDocs((prev) => [...added, ...prev]);
      setActiveRestoreId(added[0].id);
    }
    return added;
  }, []);

  const handleOpenSourceDocument = useCallback(
    async (filePath: string, hintExt?: string) => {
      try {
        await openSourceDocumentApi(filePath);
        const fileName = filePath.split(/[\\/]/).pop() || filePath;
        const targetExt = exportExt((hintExt || fileName.split(".").pop() || "doc").toLowerCase());
        showToast(
          `已打开原文件「${fileName}」· 请点「文件 → 另存为 .${targetExt}」后再拖回窗口`,
          { durationMs: 5500 }
        );
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      }
    },
    [showToast]
  );

  const handleRevealSourceDocument = useCallback(
    async (filePath: string) => {
      try {
        await revealPathApi(filePath);
        const fileName = filePath.split(/[\\/]/).pop() || filePath;
        showToast(`已在文件夹中定位「${fileName}」`);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      }
    },
    [showToast]
  );

  const ingestLoadedFilesToRedact = useCallback(
    (
      loaded: Array<{
        ok?: LoadedFile;
        err?: string;
      }>
    ) => {
      const mode = settingsRef.current.legacyImportPromptMode ?? "ask_on_degraded";
      const { immediateFiles, otherErrors, confirmItems, blockedItems } =
        partitionLoadedLegacyBatch(loaded, mode);

      const added = commitFilesToRedactQueue(immediateFiles);

      if (confirmItems.length > 0 || blockedItems.length > 0) {
        setPendingLegacyImport({
          workspace: "redact",
          confirmItems,
          blockedItems,
          immediateCount: added.length,
        });
        if (otherErrors.length > 0) {
          showToast(`${otherErrors.length} 份未导入：${otherErrors.join("；")}`, { durationMs: 6000 });
        }
        return;
      }

      // One message for the whole batch, so a failed file is not hidden by the success message.
      const notes: string[] = [];
      if (added.length > 0) notes.push(`已导入 ${added.length} 份文档`);
      if (otherErrors.length > 0) notes.push(`${otherErrors.length} 份未导入：${otherErrors.join("；")}`);
      const warning = added.find((d) => d.warning)?.warning;
      if (otherErrors.length === 0 && warning) notes.push(warning);
      if (notes.length > 0) {
        showToast(notes.join("，"), notes.length > 1 || otherErrors.length > 0 ? { durationMs: 6000 } : undefined);
      }
    },
    [commitFilesToRedactQueue, showToast]
  );

  const ingestLoadedFilesToRestore = useCallback(
    (
      loaded: Array<{
        ok?: LoadedFile;
        err?: string;
      }>
    ) => {
      const mode = settingsRef.current.legacyImportPromptMode ?? "ask_on_degraded";
      const { immediateFiles, otherErrors, confirmItems, blockedItems } =
        partitionLoadedLegacyBatch(loaded, mode);

      const added = commitFilesToRestoreQueue(immediateFiles);

      if (confirmItems.length > 0 || blockedItems.length > 0) {
        setPendingLegacyImport({
          workspace: "restore",
          confirmItems,
          blockedItems,
          immediateCount: added.length,
        });
        if (otherErrors.length > 0) {
          showToast(`${otherErrors.length} 份未导入：${otherErrors.join("；")}`, { durationMs: 6000 });
        }
        return;
      }

      const notes: string[] = [];
      if (added.length > 0) notes.push(`已导入 ${added.length} 份待还原文档`);
      if (otherErrors.length > 0) notes.push(`${otherErrors.length} 份未导入：${otherErrors.join("；")}`);
      if (notes.length > 0) {
        showToast(notes.join("，"), otherErrors.length > 0 ? { durationMs: 6000 } : undefined);
      }
    },
    [commitFilesToRestoreQueue, showToast]
  );

  const resolveRestoreDefaultDir = useCallback(async (): Promise<string | undefined> => {
    const usable = (raw?: string | null) => {
      const dir = raw?.trim();
      return dir && !dir.startsWith("~") ? dir : undefined;
    };
    const known = usable(activeRestoreBatchDir) ?? usable(lastExportBatchDir);
    if (known) return known;
    // The folder may be waiting for a permission prompt; choosing files must not wait for it.
    const latest = await Promise.race([
      getLatestBatchDirApi().catch(() => null),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
    ]);
    return usable(latest) ?? usable(exportDirInfo.effectiveDir);
  }, [activeRestoreBatchDir, lastExportBatchDir, exportDirInfo.effectiveDir]);

  const buildDirectWmapCandidate = useCallback(
    (wmapPath: string, relationLabel = "手动选入"): WmapCandidate => {
      const fileName = wmapPath.split(/[\\/]/).pop() || "还原钥匙.wmap";
      const parentDir = wmapPath.includes("/") || wmapPath.includes("\\")
        ? wmapPath.replace(/[\\/][^\\/]+$/, "")
        : "";
      const parentBase = parentDir.split(/[\\/]/).pop() ?? "";
      const isReservedSharedDir = [
        "共用词库与配置",
        "映射与词库",
        "映射",
        "keys",
        "已脱敏",
        "脱敏稿",
        "已还原",
      ].includes(parentBase);
      return {
        path: wmapPath,
        fileName,
        batchDir: !parentDir || isReservedSharedDir ? null : parentDir,
        relation: "same_dir",
        relationLabel,
        version: 2,
        matchedTokens: 0,
        totalDocTokens: 0,
        coverage: 0,
        score: 100,
        totalWmapTokens: null,
        modifiedAtMs: Date.now(),
        isStrongMatch: true,
      };
    },
    []
  );

  const unlockDirectWmapPath = useCallback(
    async (wmapPath: string, relationLabel = "手动选入") => {
      const candidate = buildDirectWmapCandidate(wmapPath, relationLabel);
      const savedPass = sessionPassphraseRef.current;
      if (savedPass) {
        try {
          const loaded = await importWmapFromPathApi(candidate.path, savedPass);
          setGlobalMappings(loaded);
          setActiveLoadedWmapPath(candidate.path);
          setActiveRestoreBatchDir(candidate.batchDir);
          showToast(`已载入还原钥匙：${candidate.fileName}（${loaded.length} 条）`);
          return;
        } catch {
          // Saved passphrase didn't match; fall back to prompting passphrase for this key.
        }
      }
      setPendingWmapTarget(candidate);
      setPassphraseMode("import");
    },
    [buildDirectWmapCandidate, showToast]
  );

  const ingestRestorePaths = useCallback(
    async (paths: string[], fromFolder = false) => {
      if (paths.length === 0) return;
      const wmapPaths = paths.filter((p) => isWmapFilePath(p));
      const otherPaths = paths.filter((p) => !isWmapFilePath(p));

      if (otherPaths.length > 0) {
        const batch = await loadFilesByPathsApi(otherPaths, { skipRestoredSubdir: true });
        if (batch.cancelled) {
          showToast("已取消批量导入，已保持当前队列不变");
          return;
        }
        const loaded = batch.items;
        const hasOk = loaded.some((item) => Boolean(item.ok));
        if (hasOk) {
          ingestLoadedFilesToRestore(loaded);
        } else {
          const folderWmaps = await findWmapsInDirsApi(otherPaths).catch(() => []);
          if (folderWmaps.length > 0) {
            const firstWmap = folderWmaps[0];
            const keyName = firstWmap.split(/[\\/]/).pop() || "还原钥匙.wmap";
            showToast(
              `该文件夹中暂无待还原文档，已发现还原钥匙「${keyName}」，可先输入口令载入后再导入 AI 返回稿`,
              { durationMs: 6000 }
            );
            await unlockDirectWmapPath(firstWmap, fromFolder ? "所选文件夹" : "拖入文件夹");
            return;
          }
          if (loaded.length > 0) {
            ingestLoadedFilesToRestore(loaded);
          }
        }
      }

      if (wmapPaths.length > 0) {
        await unlockDirectWmapPath(wmapPaths[0], "手动选入");
      }
    },
    [ingestLoadedFilesToRestore, showToast, unlockDirectWmapPath]
  );

  // Subscribe to Tauri native drag-and-drop so Office/PDF files load via Rust with full sourcePath.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listenTauriFileDrop((ev) => {
      if (disposed) return;
      if (feedbackOpenRef.current) {
        setIsDraggingFile(false);
        dropEffectOverlayRef.current?.setHover(false);
        if (ev.type === "drop" && ev.paths.length > 0) {
          feedbackNativeDropRef.current?.(ev.paths);
        }
        return;
      }
      if (ev.type === "over") {
        setIsDraggingFile(true);
        dropEffectOverlayRef.current?.setHover(true, ev.position);
      } else if (ev.type === "leave") {
        setIsDraggingFile(false);
        dropEffectOverlayRef.current?.setHover(false);
      } else if (ev.type === "drop") {
        setIsDraggingFile(false);
        dropEffectOverlayRef.current?.setHover(false);
        if (ev.paths.length === 0) return;
        dropEffectOverlayRef.current?.trigger(ev.paths.length, ev.position);
        if (tabRef.current === "restore") {
          void ingestRestorePaths(ev.paths, false);
        } else {
          void loadFilesByPathsApi(ev.paths).then((batch) => {
            if (disposed) return;
            if (batch.cancelled) {
              showToast("已取消批量导入，已保持当前队列不变");
              return;
            }
            if (batch.items.length === 0) return;
            if (tabRef.current !== "redact") setTab("redact");
            ingestLoadedFilesToRedact(batch.items);
          });
        }
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [ingestLoadedFilesToRedact, ingestRestorePaths]);

  // Track HTML5 file drag hover in non-Tauri browser environments for consistent preview & E2E testing.
  useEffect(() => {
    if ("__TAURI_INTERNALS__" in window) return;
    let dragDepth = 0;
    const isFileDrag = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes("Files");

    const onDragEnter = (e: DragEvent) => {
      if (!isFileDrag(e) || feedbackOpenRef.current) return;
      e.preventDefault();
      dragDepth += 1;
      setIsDraggingFile(true);
      dropEffectOverlayRef.current?.setHover(true, { x: e.clientX, y: e.clientY });
    };
    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e) || feedbackOpenRef.current) return;
      e.preventDefault();
      dropEffectOverlayRef.current?.setHover(true, { x: e.clientX, y: e.clientY });
    };
    const onDragLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        setIsDraggingFile(false);
        dropEffectOverlayRef.current?.setHover(false);
      }
    };
    const onDrop = () => {
      dragDepth = 0;
      setIsDraggingFile(false);
      dropEffectOverlayRef.current?.setHover(false);
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    listenOpenedFiles((paths) => {
      if (disposed) return;
      setTab("redact");
      void loadFilesByPathsApi(paths).then((batch) => {
        if (disposed) return;
        if (batch.cancelled) {
          showToast("已取消批量导入，已保持当前队列不变");
          return;
        }
        ingestLoadedFilesToRedact(batch.items);
      });
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [ingestLoadedFilesToRedact]);

  const handleAddFiles = useCallback(async () => {
    const batch = await pickAndLoadDocuments({ mode: "redact" });
    if (batch.cancelled) {
      showToast("已取消批量导入，已保持当前队列不变");
      return;
    }
    if (batch.items.length === 0) return;
    ingestLoadedFilesToRedact(batch.items);
  }, [ingestLoadedFilesToRedact, showToast]);

  const handleAddFolder = useCallback(async () => {
    const batch = await pickAndLoadFolders({ mode: "redact" });
    if (batch.cancelled) {
      showToast("已取消批量导入，已保持当前队列不变");
      return;
    }
    if (batch.items.length === 0) return;
    ingestLoadedFilesToRedact(batch.items);
  }, [ingestLoadedFilesToRedact, showToast]);

  const handleCancelLoadFiles = useCallback(() => {
    void cancelLoadFilesApi();
  }, []);

  const handleOpenRedactedDir = async () => {
    if (openingRedactedDirRef.current) return;
    openingRedactedDirRef.current = true;
    setOpeningRedactedDir(true);
    try {
      const dir = await openRedactedDirApi();
      showToast(`已打开脱敏文件保存位置：${dir}`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      window.setTimeout(() => {
        openingRedactedDirRef.current = false;
        setOpeningRedactedDir(false);
      }, 600);
    }
  };

  const handleAddRestoreFiles = useCallback(async () => {
    const paths = await pickDocumentPaths({
      mode: "restore",
      defaultPath: await resolveRestoreDefaultDir(),
    });
    if (paths.length === 0) return;
    await ingestRestorePaths(paths, false);
  }, [ingestRestorePaths, resolveRestoreDefaultDir]);

  const handleAddRestoreFolder = useCallback(async () => {
    const paths = await pickFolderPaths({
      mode: "restore",
      defaultPath: await resolveRestoreDefaultDir(),
    });
    if (paths.length === 0) return;
    await ingestRestorePaths(paths, true);
  }, [ingestRestorePaths, resolveRestoreDefaultDir]);

  const handleDropBrowserFiles = async (
    fileList: FileList,
    fromFolder = false,
    dropPoint?: { x: number; y: number }
  ) => {
    if (fileList.length > 0 && dropPoint) {
      dropEffectOverlayRef.current?.trigger(fileList.length, dropPoint);
    }
    const added: QueueDoc[] = [];
    const allowedTextExts = new Set(["txt", "md", "markdown", "csv"]);
    const filesArr = Array.from(fileList);
    const mockLoadDelayMs = Number(
      (window as unknown as { __WUMING_MOCK_LOAD_STEP_MS__?: number })
        .__WUMING_MOCK_LOAD_STEP_MS__ ?? 0
    );
    resetBrowserFileLoadCancel();
    const shouldEmitProgress = filesArr.length > 1 || mockLoadDelayMs > 0;
    for (let idx = 0; idx < filesArr.length; idx += 1) {
      const file = filesArr[idx];
      if (isBrowserFileLoadCancelled()) {
        emitBrowserFileLoadProgress({
          op: "load",
          current: idx,
          total: filesArr.length,
          fileName: file.name,
          stage: "cancelled",
          done: true,
          cancelled: true,
        });
        showToast("已取消批量导入，已保持当前队列不变");
        return;
      }
      if (shouldEmitProgress) {
        emitBrowserFileLoadProgress({
          op: "load",
          current: idx + 1,
          total: filesArr.length,
          fileName: file.name,
          stage: "loading",
          done: false,
          cancelled: false,
        });
      }
      if (mockLoadDelayMs > 0) {
        await new Promise((r) => window.setTimeout(r, mockLoadDelayMs));
        if (isBrowserFileLoadCancelled()) {
          emitBrowserFileLoadProgress({
            op: "load",
            current: idx + 1,
            total: filesArr.length,
            fileName: file.name,
            stage: "cancelled",
            done: true,
            cancelled: true,
          });
          showToast("已取消批量导入，已保持当前队列不变");
          return;
        }
      }
      if (fromFolder && (file.name.startsWith(".") || file.name.startsWith("~$"))) {
        continue;
      }
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "txt";
      if (BINARY_OFFICE_EXTS.has(ext)) {
        if (!fromFolder) {
          showToast(`浏览器预览模式不支持直接读取 .${ext} 二进制文件，请在桌面客户端中拖入或点击导入`);
        }
        continue;
      }
      if (fromFolder && !allowedTextExts.has(ext)) {
        continue;
      }
      const content = await file.text();
      const hasSecret = SECRET_RE.test(content);
      added.push({
        id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        ext,
        selected: !hasSecret,
        content,
      });
    }
    if (shouldEmitProgress) {
      emitBrowserFileLoadProgress({
        op: "load",
        current: filesArr.length,
        total: filesArr.length,
        fileName: "",
        stage: "done",
        done: true,
        cancelled: false,
      });
    }
    if (added.length > 0) {
      clearUndoSnapshotRef.current = null;
      setDocs((prev) => [...added, ...prev]);
      setActiveDocId(added[0].id);
      showToast(`已添加 ${added.length} 份文档`);
    } else if (fromFolder) {
      showToast("文件夹中未找到可直接读取的文本文档（Office/PDF 请在桌面客户端导入）");
    }
  };

  const handleDropRestoreBrowserFiles = async (
    fileList: FileList,
    fromFolder = false,
    dropPoint?: { x: number; y: number }
  ) => {
    if (fileList.length > 0 && dropPoint) {
      dropEffectOverlayRef.current?.trigger(fileList.length, dropPoint);
    }
    const added: RestoreDoc[] = [];
    const wmapFiles: File[] = [];
    const errors: string[] = [];
    const allowedTextExts = new Set(["txt", "md", "markdown", "csv"]);
    for (const file of Array.from(fileList)) {
      if (fromFolder && (file.name.startsWith(".") || file.name.startsWith("~$"))) {
        continue;
      }
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "txt";
      if (ext === "wmap") {
        wmapFiles.push(file);
        continue;
      }
      if (BINARY_OFFICE_EXTS.has(ext)) {
        if (!fromFolder) {
          errors.push(`${file.name}：浏览器预览模式不支持直接读取 .${ext} 二进制文件，请在桌面客户端中导入`);
        }
        continue;
      }
      if (fromFolder && !allowedTextExts.has(ext)) {
        continue;
      }
      const aiText = await file.text();
      added.push({
        id: `r_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        ext,
        aiText,
        fuzzyConfirmed: false,
      });
    }
    if (added.length > 0) {
      setRestoreDocs((prev) => [...added, ...prev]);
      setActiveRestoreId(added[0].id);
    }
    const notes: string[] = [];
    if (added.length > 0) notes.push(`已导入 ${added.length} 份待还原文档`);
    if (errors.length > 0) notes.push(`${errors.length} 份未导入：${errors.join("；")}`);
    if (notes.length > 0) {
      showToast(notes.join("，"), errors.length > 0 ? { durationMs: 6000 } : undefined);
    } else if (fromFolder && wmapFiles.length === 0) {
      showToast("文件夹中未找到可直接读取的文本文档（Office/PDF 请在桌面客户端导入）");
    }
    if (wmapFiles.length > 0) {
      const targetFile = wmapFiles[0];
      let resolvedPath = targetFile.name;
      try {
        const raw = window.localStorage.getItem("wuming_redaction_mock_wmaps_v1");
        if (raw) {
          const parsed = JSON.parse(raw) as Array<{ path?: string; fileName?: string }>;
          const matched = parsed.find((r) => r.fileName === targetFile.name);
          if (matched?.path) resolvedPath = matched.path;
        }
      } catch {
        // Ignore browser mock lookup errors.
      }
      await unlockDirectWmapPath(resolvedPath, "手动选入");
    }
  };

  const handleAddBlankRestoreDoc = useCallback((initialText = "") => {
    const id = `r_paste_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    setRestoreDocs((prev) => [
      {
        id,
        name: `AI粘贴稿_${prev.length + 1}.txt`,
        ext: "txt",
        aiText: initialText,
        fuzzyConfirmed: false,
      },
      ...prev,
    ]);
    setActiveRestoreId(id);
  }, []);

  const handleAddBlankDoc = () => {
    clearUndoSnapshotRef.current = null;
    const id = `paste_${Date.now()}`;
    const doc: QueueDoc = {
      id,
      name: `剪贴板文本_${docs.length + 1}.txt`,
      ext: "txt",
      selected: true,
      content: "",
    };
    setDocs((prev) => [doc, ...prev]);
    setActiveDocId(id);
  };

  const handlePasteQuickRedact = async () => {
    clearUndoSnapshotRef.current = null;
    let clipText = "";
    try {
      clipText = (await navigator.clipboard.readText()) ?? "";
    } catch {
      clipText = "";
    }
    const id = `paste_${Date.now()}`;
    const doc: QueueDoc = {
      id,
      name: `剪贴板速脱_${docs.length + 1}.txt`,
      ext: "txt",
      selected: !SECRET_RE.test(clipText),
      content: clipText,
    };
    setDocs((prev) => [doc, ...prev]);
    setActiveDocId(id);
    if (clipText.trim()) {
      showToast("已读取剪贴板并完成实时脱敏");
    } else {
      showToast("已新建空白速脱文档，请直接粘贴文本");
    }
  };

  const handleLoadSampleDocs = () => {
    clearUndoSnapshotRef.current = null;
    setDocs(INITIAL_DOCS.map((d) => ({ ...d })));
    setActiveDocId(INITIAL_DOCS[0].id);
    setDismissedSecrets({});
    showToast(`已加载 ${INITIAL_DOCS.length} 份示例文档，看完点「清空」再添加自己的文档`, {
      durationMs: 5000,
    });
  };

  const handleConvertOfficeToPlainText = useCallback(
    (id: string) => {
      setDocs((prev) =>
        prev.map((d) => {
          if (d.id !== id) return d;
          const nextName = /\.[^.]+$/.test(d.name)
            ? d.name.replace(/\.[^.]+$/, "_纯文本副本.txt")
            : `${d.name}_纯文本副本.txt`;
          const snapshot =
            d.sourcePath && !d.originalOfficeSnapshot
              ? {
                  name: d.name,
                  ext: d.ext,
                  sourcePath: d.sourcePath,
                  content: d.content,
                  warning: d.warning,
                  formatFidelity: d.formatFidelity,
                  conversionDiag: d.conversionDiag,
                }
              : d.originalOfficeSnapshot;
          return {
            ...d,
            name: nextName,
            ext: "txt",
            sourcePath: undefined,
            formatFidelity: "plain_text",
            conversionDiag: undefined,
            originalOfficeSnapshot: snapshot,
          };
        })
      );
      showToast("已转为纯文本副本，现在可自由编辑（导出将为 .txt；可随时点击上方「恢复原格式」撤回）");
    },
    [showToast]
  );

  const handleRestoreOfficeFormat = useCallback(
    (id: string) => {
      let restoredExt = "";
      setDocs((prev) =>
        prev.map((d) => {
          if (d.id !== id || !d.originalOfficeSnapshot) return d;
          const snap = d.originalOfficeSnapshot;
          restoredExt = snap.ext;
          return {
            ...d,
            name: snap.name,
            ext: snap.ext,
            sourcePath: snap.sourcePath,
            content: snap.content,
            warning: snap.warning,
            formatFidelity: snap.formatFidelity,
            conversionDiag: snap.conversionDiag,
            originalOfficeSnapshot: undefined,
          };
        })
      );
      if (restoredExt) {
        showToast(`已恢复原格式 (.${restoredExt})，导出时将按原 XML 保留表格与排版`);
      }
    },
    [showToast]
  );

  const handleConvertRestoreOfficeToPlainText = useCallback(
    (id: string) => {
      setRestoreDocs((prev) =>
        prev.map((d) => {
          if (d.id !== id) return d;
          const nextName = /\.[^.]+$/.test(d.name)
            ? d.name.replace(/\.[^.]+$/, "_纯文本副本.txt")
            : `${d.name}_纯文本副本.txt`;
          const snapshot =
            d.sourcePath && !d.originalOfficeSnapshot
              ? {
                  name: d.name,
                  ext: d.ext,
                  sourcePath: d.sourcePath,
                  content: d.aiText,
                  warning: d.warning,
                  formatFidelity: d.formatFidelity,
                  conversionDiag: d.conversionDiag,
                }
              : d.originalOfficeSnapshot;
          return {
            ...d,
            name: nextName,
            ext: "txt",
            sourcePath: undefined,
            formatFidelity: "plain_text",
            conversionDiag: undefined,
            originalOfficeSnapshot: snapshot,
          };
        })
      );
      showToast("已转为纯文本副本，现在可编辑待还原文本（导出将为 .txt；可随时恢复原格式）");
    },
    [showToast]
  );

  const handleRestoreRestoreOfficeFormat = useCallback(
    (id: string) => {
      let restoredExt = "";
      setRestoreDocs((prev) =>
        prev.map((d) => {
          if (d.id !== id || !d.originalOfficeSnapshot) return d;
          const snap = d.originalOfficeSnapshot;
          restoredExt = snap.ext;
          return {
            ...d,
            name: snap.name,
            ext: snap.ext,
            sourcePath: snap.sourcePath,
            aiText: snap.content,
            warning: snap.warning,
            formatFidelity: snap.formatFidelity,
            conversionDiag: snap.conversionDiag,
            originalOfficeSnapshot: undefined,
            fuzzyConfirmed: false,
          };
        })
      );
      if (restoredExt) {
        showToast(`已恢复原格式 (.${restoredExt})，导出还原终稿时将保留表格与排版`);
      }
    },
    [showToast]
  );

  const handleUndoClearQueue = useCallback(() => {
    const snap = clearUndoSnapshotRef.current;
    if (!snap) return;
    clearUndoSnapshotRef.current = null;
    setDocs(snap.docs);
    setActiveDocId(snap.activeDocId);
    setDismissedSecrets(snap.dismissedSecrets);
    showToast(`已恢复 ${snap.docs.length} 份待处理文档`);
  }, [showToast]);

  const handleClearQueue = useCallback(() => {
    const currentDocs = docsRef.current;
    if (currentDocs.length === 0) return;
    clearUndoSnapshotRef.current = {
      docs: currentDocs,
      activeDocId: activeDocIdRef.current,
      dismissedSecrets: { ...dismissedSecretsRef.current },
    };
    setDocs([]);
    setResultsMap({});
    setDiscoveredTerms([]);
    setActiveInferenceBackends([]);
    setModelWarnings([]);
    setActiveDocId(null);
    setSelectedMapping(null);
    setDismissedSecrets({});
    showToast(`已清空 ${currentDocs.length} 份待处理文档（已保留会话还原映射）`, {
      actionLabel: "撤销",
      onAction: handleUndoClearQueue,
      durationMs: 5000,
    });
  }, [handleUndoClearQueue, showToast]);

  const buildGuardPrompt = useCallback(
    (mappings: MappingEntry[]): string => {
      if (!appendGuardPrompt || rules.redactionMode === "mask") return "";
      const [lb, rb] = bracketsForStyle(rules.placeholderStyle);
      if (rules.redactionMode === "synthetic") {
        return "\n\n注：文中的机构名、人名与数值均为脱敏替身，请在回复中保持原有名称与数值拼写一致，不要自行改写，以便后续本地还原。";
      }
      const extras: string[] = [];
      const hasAliasTokens = mappings.some((m) =>
        /^[〔【][\u4e00-\u9fa5]\d+[a-z]+[〕】]$/.test(m.token)
      );
      if (hasAliasTokens) {
        extras.push(
          `同编号带字母后缀的标记（如 ${lb}企01${rb} 与 ${lb}企01a${rb}）指向同一实体的不同简称，请视为同一主体理解并原样保留。`
        );
      }
      if (rules.amountProportionalScale) {
        extras.push(
          "文中财务数值已做等比脱敏，请直接基于现有数值进行分析与计算，勿自行换算单位。"
        );
      }
      return `\n\n注：请原样保留文中所有${lb}...${rb}标记，不要修改或删除。${extras.join("")}`;
    },
    [appendGuardPrompt, rules.amountProportionalScale, rules.placeholderStyle, rules.redactionMode]
  );

  const handleCopyRedacted = async () => {
    const activeRes = activeDocId ? resultsMap[activeDocId] : undefined;
    if (!activeRes) return;
    const guard = buildGuardPrompt(activeRes.mappings);
    await navigator.clipboard.writeText(activeRes.redactedText + guard);
    const pending = countSuspects(activeRes.segments, reviewedTerms);
    showToast(
      `${guard ? "已复制脱敏文本（附带防改写提示）" : "已复制脱敏文本"}${
        pending > 0 ? `，其中 ${pending} 处待确认内容未脱敏` : ""
      }`,
      pending > 0
        ? { actionLabel: "去确认", onAction: () => setReviewSignal((n) => n + 1) }
        : undefined
    );
  };

  const handleCopyOriginal = async () => {
    const active = docs.find((d) => d.id === activeDocId);
    if (!active) return;
    await navigator.clipboard.writeText(active.content);
    showToast("已复制当前文档原文");
  };

  const handleQuickSessionRedactTerm = useCallback(
    (rawTerm: string, category: EntityCategory = "term", customCode?: string) => {
      const term = rawTerm.trim();
      if (!term) return;
      const wasInWhitelist = whitelistRef.current.includes(term);
      if (wasInWhitelist) {
        applyWhitelistChange(whitelistRef.current.filter((w) => w !== term));
      }
      setSessionIgnoredTerms((prev) => {
        if (!prev.has(term)) return prev;
        const next = new Set(prev);
        next.delete(term);
        return next;
      });
      const normalizedCustomCode = customCode?.trim();
      setSessionOnlyTerms((prev) => {
        if (prev.some((g) => g.primary === term)) return prev;
        return [
          ...prev,
          {
            primary: term,
            aliases: [],
            category,
            ...(normalizedCustomCode ? { customCode: normalizedCustomCode } : {}),
            autoAdded: false,
          },
        ];
      });
      setSelectedMapping(null);
      showToast(`已仅在本次会话脱敏「${term}」（点占位符可补入词库）`, {
        actionLabel: "撤销",
        onAction: () => {
          setSessionOnlyTerms((prev) => prev.filter((g) => g.primary !== term));
          if (wasInWhitelist) applyWhitelistChange([...whitelistRef.current, term]);
        },
      });
    },
    [applyWhitelistChange, showToast]
  );

  const handleQuickCustomReplaceTerm = useCallback(
    (rawTerm: string, rawReplacement: string, persistToDict: boolean) => {
      const term = rawTerm.trim();
      const replacement = rawReplacement.trim();
      if (!term || !replacement) return;

      setSessionIgnoredTerms((prev) => {
        if (!prev.has(term)) return prev;
        const next = new Set(prev);
        next.delete(term);
        return next;
      });

      if (!persistToDict) {
        const wasInWhitelist = whitelistRef.current.includes(term);
        if (wasInWhitelist) {
          applyWhitelistChange(whitelistRef.current.filter((w) => w !== term));
        }
        const prevSessionOnlyTerms = [...sessionOnlyTerms];
        setSessionOnlyTerms((prev) => [
          ...prev.filter((g) => g.primary !== term),
          {
            primary: term,
            aliases: [],
            category: "custom",
            customReplacement: replacement,
            autoAdded: false,
          },
        ]);
        setSelectedMapping(null);
        showToast(`已仅本次将「${term}」替换为「${replacement}」`, {
          actionLabel: "撤销",
          durationMs: 5000,
          onAction: () => {
            setSessionOnlyTerms(prevSessionOnlyTerms);
            if (wasInWhitelist) applyWhitelistChange([...whitelistRef.current, term]);
          },
        });
        return;
      }

      const capturedProfileId = activeProfileIdRef.current;
      const prevDictRaw = dictRawRef.current;
      const prevWhitelist = [...whitelistRef.current];
      const prevDefaultDictRaw = defaultDictRawRef.current;
      const prevDefaultWhitelist = [...defaultWhitelistRef.current];
      const prevSessionOnlyTerms = [...sessionOnlyTerms];

      setSessionOnlyTerms((prev) => prev.filter((g) => g.primary !== term));
      const { nextDictRaw } = upsertDictRawTerm(
        prevDictRaw,
        term,
        CUSTOM_DICT_CODE,
        [],
        replacement
      );
      const wasInWhitelist = prevWhitelist.includes(term);
      const wasInDefaultWhitelist =
        capturedProfileId !== DEFAULT_PROFILE_ID && prevDefaultWhitelist.includes(term);
      const nextWhitelist = wasInWhitelist
        ? prevWhitelist.filter((w) => w !== term)
        : prevWhitelist;

      dictRawRef.current = nextDictRaw;
      whitelistRef.current = nextWhitelist;
      setDictRaw(nextDictRaw);
      if (wasInWhitelist) {
        setWhitelist(nextWhitelist);
      }
      void persistDictionaryImmediate(nextDictRaw, nextWhitelist, capturedProfileId);
      if (wasInDefaultWhitelist) {
        void persistDefaultProfileImmediate(
          prevDefaultDictRaw,
          prevDefaultWhitelist.filter((w) => w !== term)
        );
      }
      setSelectedMapping(null);

      showToast(`已将「${term} → ${replacement}」存入【${CUSTOM_DICT_CODE}】词库`, {
        actionLabel: "撤销",
        durationMs: 5000,
        onAction: () => {
          setSessionOnlyTerms(prevSessionOnlyTerms);
          if (activeProfileIdRef.current === capturedProfileId) {
            dictRawRef.current = prevDictRaw;
            whitelistRef.current = prevWhitelist;
            setDictRaw(prevDictRaw);
            setWhitelist(prevWhitelist);
          }
          void persistDictionaryImmediate(prevDictRaw, prevWhitelist, capturedProfileId);
          if (wasInDefaultWhitelist) {
            void persistDefaultProfileImmediate(prevDefaultDictRaw, prevDefaultWhitelist);
          }
          showToast(`已撤销「${term}」的自定义替换`);
        },
      });
    },
    [
      applyWhitelistChange,
      persistDefaultProfileImmediate,
      persistDictionaryImmediate,
      sessionOnlyTerms,
      showToast,
    ]
  );

  const handleQuickSessionRedactBatch = useCallback(
    (items: Array<{ term: string; category: EntityCategory }>) => {
      const unique: Array<{ term: string; category: EntityCategory }> = [];
      const seen = new Set<string>();
      for (const item of items) {
        const term = item.term.trim();
        if (!term || seen.has(term)) continue;
        seen.add(term);
        unique.push({ term, category: item.category });
      }
      if (unique.length === 0) return;

      const termSet = new Set(unique.map((u) => u.term));
      const removedFromWhitelist = whitelistRef.current.filter((w) => termSet.has(w));
      if (removedFromWhitelist.length > 0) {
        applyWhitelistChange(whitelistRef.current.filter((w) => !termSet.has(w)));
      }
      setSessionIgnoredTerms((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const t of termSet) {
          if (next.delete(t)) changed = true;
        }
        return changed ? next : prev;
      });
      const addedTerms: string[] = [];
      setSessionOnlyTerms((prev) => {
        const existing = new Set(prev.map((g) => g.primary));
        const additions = unique
          .filter((u) => !existing.has(u.term))
          .map((u) => {
            addedTerms.push(u.term);
            return {
              primary: u.term,
              aliases: [],
              category: u.category,
              autoAdded: false,
            };
          });
        return additions.length > 0 ? [...prev, ...additions] : prev;
      });
      setSelectedMapping(null);
      showToast(`已将 ${unique.length} 处同类待确认仅本次脱敏`, {
        actionLabel: "撤销",
        onAction: () => {
          const rollbackSet = new Set(addedTerms.length > 0 ? addedTerms : Array.from(termSet));
          setSessionOnlyTerms((prev) => prev.filter((g) => !rollbackSet.has(g.primary)));
          if (removedFromWhitelist.length > 0) {
            applyWhitelistChange([...whitelistRef.current, ...removedFromWhitelist]);
          }
        },
      });
    },
    [applyWhitelistChange, showToast]
  );

  const handleMarkReviewed = useCallback(
    (term: string, message: string) => {
      setReviewedTerms((prev) => new Set(prev).add(term));
      setSelectedMapping(null);
      showToast(message, {
        actionLabel: "撤销",
        onAction: () =>
          setReviewedTerms((prev) => {
            const next = new Set(prev);
            next.delete(term);
            return next;
          }),
      });
    },
    [showToast]
  );

  // Inspect Office metadata whenever ExportSheet opens
  useEffect(() => {
    if (!exportOpen) return;
    let cancelled = false;
    const selectedOffice = docs.filter(
      (d) => d.selected && isOfficeExt(d.ext)
    );
    if (selectedOffice.length === 0) {
      setMetadataSummaries([]);
      return;
    }
    void inspectDocumentsMetadataApi(selectedOffice).then((list) => {
      if (!cancelled) setMetadataSummaries(list);
    });
    return () => {
      cancelled = true;
    };
  }, [exportOpen, docs]);

  // Quick clipboard micro-interaction: live redact/restore calculation
  const mergedQuickMappings = useMemo(() => {
    const map = new Map<string, MappingEntry>();
    for (const m of globalMappings) map.set(m.token, m);
    for (const m of lastQuickMappings) map.set(m.token, m);
    return Array.from(map.values());
  }, [globalMappings, lastQuickMappings]);

  useEffect(() => {
    if (!quickClipOpen || !quickClipInput) {
      setQuickClipRedactResult(null);
      setQuickClipRestoreResult(null);
      return;
    }
    let cancelled = false;
    // Clear stale result immediately while recalculating for the new input.
    if (quickClipMode === "redact") {
      setQuickClipRedactResult(null);
      void redactBatchApi({
        docs: [{ id: "quick_clip", name: "剪贴板速脱.txt", content: quickClipInput }],
        whitelist: effectiveWhitelistWithSession,
        dictRaw: effectiveDictRaw,
        autoDictTerms: Array.from(autoDictTerms),
        rules,
        offlineModelEnabled: hasEnabledModel,
        enabledModelIds,
        computePreference,
        sessionTerms: sessionOnlyTerms,
      })
        .then((out) => {
          if (cancelled) return;
          setQuickClipRedactResult(out.results[0] ?? null);
        })
        .catch(() => {
          if (!cancelled) setQuickClipRedactResult(null);
        });
    } else {
      setQuickClipRestoreResult(null);
      void restoreBatchApi([
        {
          docId: "quick_clip_restore",
          aiText: quickClipInput,
          mappings: mergedQuickMappings,
          fuzzyConfirmed: true,
        },
      ])
        .then((resList) => {
          if (cancelled) return;
          setQuickClipRestoreResult(resList[0] ?? null);
        })
        .catch(() => {
          if (!cancelled) setQuickClipRestoreResult(null);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [
    quickClipOpen,
    quickClipMode,
    quickClipInput,
    effectiveWhitelistWithSession,
    effectiveDictRaw,
    autoDictTerms,
    rules,
    hasEnabledModel,
    enabledModelIds,
    computePreference,
    sessionOnlyTerms,
    mergedQuickMappings,
  ]);

  const openQuickClipboard = useCallback(async (mode: "redact" | "restore") => {
    setQuickClipMode(mode);
    setQuickClipOpen(true);
    const clip = await readClipboardTextApi().catch(() => "");
    if (clip) {
      setQuickClipInput(clip);
    }
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    listenQuickClipboardAction((mode) => {
      if (!disposed) {
        void openQuickClipboard(mode);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [openQuickClipboard]);

  const handleQuickClipboardWriteBack = useCallback(async () => {
    if (quickClipMode === "redact") {
      if (!quickClipRedactResult) return;
      const guard = buildGuardPrompt(quickClipRedactResult.mappings);
      await writeClipboardTextApi(quickClipRedactResult.redactedText + guard);
      if (quickClipRedactResult.mappings.length > 0) {
        setLastQuickMappings(quickClipRedactResult.mappings);
        void recordMappingHistoryApi(quickClipRedactResult.mappings, "剪贴板速脱").catch(() => undefined);
      }
      setQuickClipInput("");
      setQuickClipRedactResult(null);
      setQuickClipOpen(false);
      showToast(
        `已写回脱敏文本至剪贴板（命中 ${quickClipRedactResult.mappings.length} 处，已记入内置还原历史）`
      );
    } else {
      if (!quickClipRestoreResult) return;
      await writeClipboardTextApi(quickClipRestoreResult.restoredText);
      setQuickClipInput("");
      setQuickClipRestoreResult(null);
      setQuickClipOpen(false);
      showToast(`已写回还原终稿至剪贴板（还原 ${quickClipRestoreResult.exactCount} 处）`);
    }
  }, [
    buildGuardPrompt,
    quickClipMode,
    quickClipRedactResult,
    quickClipRestoreResult,
    showToast,
  ]);

  const activeRestoreDoc = useMemo(
    () => restoreDocs.find((d) => d.id === activeRestoreId) ?? null,
    [restoreDocs, activeRestoreId]
  );

  useEffect(() => {
    if (!quickClipOpen || quickClipMode !== "restore") return;
    const text = quickClipInput.trim();
    if (!text) return;
    if ((quickClipRestoreResult?.exactCount ?? 0) > 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void matchMappingHistoryApi(text)
        .then((matched) => {
          if (cancelled || !matched || matched.mappings.length === 0) return;
          setLastQuickMappings(matched.mappings);
        })
        .catch(() => undefined);
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [quickClipOpen, quickClipMode, quickClipInput, quickClipRestoreResult?.exactCount]);

  useEffect(() => {
    if (tab !== "restore" || !activeRestoreDoc) {
      setMatchedWmaps([]);
      return;
    }
    let cancelled = false;
    const docId = activeRestoreDoc.id;
    const sourcePath = activeRestoreDoc.sourcePath;
    const docName = activeRestoreDoc.name;
    const aiText = activeRestoreDoc.aiText;
    const currentExact = restoreResultsMap[docId]?.exactCount ?? 0;
    const timer = window.setTimeout(() => {
      void (async () => {
        if (currentExact === 0) {
          const histKey = `hist::${docId}`;
          if (!autoUnlockAttemptedRef.current.has(histKey)) {
            const matched = await matchMappingHistoryApi(aiText).catch(() => null);
            if (!cancelled && matched && matched.mappings.length > 0) {
              autoUnlockAttemptedRef.current.add(histKey);
              setGlobalMappings(matched.mappings);
              showToast(`已从内置历史自动匹配还原映射（${matched.mappings.length} 条）`);
              return;
            }
          }
        }
        try {
          const candidates = await findMatchingWmapsApi({ sourcePath, docName, aiText });
          if (cancelled) return;
          const visible = candidates.filter(
            (c) => !dismissedWmapKeys[`${docId}::${c.path}`]
          );
          setMatchedWmaps(visible);

          const top = visible[0];
          const savedPass = sessionPassphraseRef.current;
          const attemptKey = `${docId}::${top?.path ?? ""}`;
          if (
            top &&
            top.isStrongMatch &&
            top.path !== activeLoadedWmapPath &&
            currentExact === 0 &&
            savedPass &&
            !autoUnlockAttemptedRef.current.has(attemptKey)
          ) {
            autoUnlockAttemptedRef.current.add(attemptKey);
            try {
              const loaded = await importWmapFromPathApi(top.path, savedPass);
              if (cancelled) return;
              setGlobalMappings(loaded);
              setActiveLoadedWmapPath(top.path);
              setActiveRestoreBatchDir(top.batchDir);
              showToast(`已自动匹配并载入还原钥匙：${top.fileName}（${loaded.length} 条）`);
            } catch {
              // Passphrase does not match this wmap; keep the banner so user can unlock manually.
            }
          }
        } catch {
          if (!cancelled) setMatchedWmaps([]);
        }
      })();
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    tab,
    activeRestoreDoc,
    dismissedWmapKeys,
    activeLoadedWmapPath,
    restoreResultsMap,
    showToast,
  ]);

  const handleCancelExport = useCallback(() => {
    setExportCancelling(true);
    void cancelExportApi();
  }, []);

  const handleConfirmBatchExport = async (
    alsoWmap: boolean,
    passphrase: string,
    customStems: Record<string, string> = {}
  ) => {
    if (exportingRedactedRef.current) return;
    exportingRedactedRef.current = true;
    setExportingRedacted(true);
    setExportCancelling(false);
    setExportStageNote(null);
    setExportProgress(null);

    const selected = docs.filter((d) => d.selected);
    const docStems = selected.map((d) =>
      computeEffectiveExportStem(
        d.name,
        resultsMap[d.id]?.redactedNameStem,
        redactExportFilename,
        customStems[d.id]
      )
    );
    const shouldAlsoExportWmap = alsoWmap && passphrase.length > 0;
    try {
      const summary = await exportRedactedApi({
        items: selected.map((d) => ({
          name: d.name,
          ext: d.ext,
          sourcePath: d.sourcePath,
          redactedText: resultsMap[d.id]?.redactedText ?? d.content,
          customOutputStem: customStems[d.id]?.trim() || undefined,
        })),
        mappings: globalMappings,
        autoOpenFolder: autoOpenFolder && !shouldAlsoExportWmap,
        rules,
        whitelist: effectiveWhitelistWithSession,
        scrubOfficeMetadata,
        redactExportFilename,
        runPostExportAudit: postExportAuditEnabled,
      });
      if (summary.cancelled) {
        showToast("已取消批量导出，未保留未完成的临时产物", { durationMs: 4000 });
        return;
      }
      if (summary.audit) {
        setLastExportAudit(summary.audit);
      }
      if (shouldAlsoExportWmap) {
        setExportStageNote("正在写入加密还原钥匙 (.wmap)…");
        const auditOk = summary.audit ? summary.audit.passed : true;
        await exportWmapApi(globalMappings, passphrase, autoOpenFolder && auditOk, {
          targetDir: summary.batchDir,
          docStems,
        });
        sessionPassphraseRef.current = passphrase;
        setSessionWmapPassphrase(passphrase);
      }
      if (summary.batchDir) {
        setLastExportBatchDir(summary.batchDir);
      }
      void getSecurityStatusApi().then(setSecurityStatus).catch(() => undefined);
      setExportOpen(false);
      const displayDir = summary.batchDir ?? summary.outputDir;
      if (summary.audit && !summary.audit.passed) {
        // Hard red line: never play celebratory stamp animation or pass sound when residuals exist.
        setAuditPassStampPulse(false);
        setAuditModalOpen(true);
        showToast(
          `已按批次导出 ${summary.exportedPaths.length} 份文档，但自检发现 ${summary.audit.totalResidualHits} 处原文残留，请核查！`,
          { durationMs: 6000 }
        );
      } else {
        if (summary.audit?.passed) {
          setAuditPassStampPulse(true);
          if (auditStampTimerRef.current !== null) {
            window.clearTimeout(auditStampTimerRef.current);
          }
          auditStampTimerRef.current = window.setTimeout(() => {
            setAuditPassStampPulse(false);
            auditStampTimerRef.current = null;
          }, 360);
          playAuditPassSound(dropEffectSoundEnabled);
        }
        const auditSuffix = summary.audit
          ? ` · 0 残留已验讫（${summary.audit.totalScannedParts} 部件）`
          : "";
        showToast(
          shouldAlsoExportWmap
            ? `已按批次导出 ${summary.exportedPaths.length} 份脱敏文档与还原钥匙至 ${displayDir}${auditSuffix}`
            : `已按批次导出 ${summary.exportedPaths.length} 份脱敏文档至 ${displayDir}${auditSuffix}`,
          summary.audit?.passed
            ? {
                actionLabel: "查看自检详情",
                onAction: () => setAuditModalOpen(true),
                durationMs: 5500,
              }
            : {
                actionLabel: "清空队列",
                onAction: handleClearQueue,
                durationMs: 5000,
              }
        );
      }
    } catch (e) {
      showToast(String(e));
    } finally {
      exportingRedactedRef.current = false;
      setExportingRedacted(false);
      setExportCancelling(false);
      setExportStageNote(null);
      setExportProgress(null);
    }
  };

  const handleExportWmapInteractive = () => {
    if (effectiveRestoreMappings.length === 0) {
      showToast("当前会话暂无可导出的还原映射");
      return;
    }
    setPendingWmapTarget(null);
    setPassphraseMode("export");
  };

  const handleImportWmapInteractive = () => {
    setPendingWmapTarget(null);
    setPassphraseMode("import");
  };

  const handleUnlockMatchedWmap = useCallback(
    async (candidate: WmapCandidate) => {
      const savedPass = sessionPassphraseRef.current;
      if (savedPass) {
        try {
          const loaded = await importWmapFromPathApi(candidate.path, savedPass);
          setGlobalMappings(loaded);
          setActiveLoadedWmapPath(candidate.path);
          setActiveRestoreBatchDir(candidate.batchDir);
          showToast(`已载入匹配钥匙：${candidate.fileName}（${loaded.length} 条）`);
          return;
        } catch {
          // Saved passphrase didn't unlock this key; ask user to enter passphrase.
        }
      }
      setPendingWmapTarget(candidate);
      setPassphraseMode("import");
    },
    [showToast]
  );

  const handleDismissMatchedWmaps = useCallback(() => {
    if (!activeRestoreDoc || matchedWmaps.length === 0) return;
    setDismissedWmapKeys((prev) => {
      const next = { ...prev };
      for (const cand of matchedWmaps) {
        next[`${activeRestoreDoc.id}::${cand.path}`] = true;
      }
      return next;
    });
    setMatchedWmaps([]);
  }, [activeRestoreDoc, matchedWmaps]);

  const handlePassphraseConfirm = async (passphrase: string) => {
    const mode = passphraseMode;
    const target = pendingWmapTarget;
    setPassphraseMode(null);
    setPendingWmapTarget(null);
    if (!mode) return;
    if (mode === "export") {
      try {
        const docStems = docs
          .filter((d) => d.selected)
          .map((d) =>
            computeEffectiveExportStem(
              d.name,
              resultsMap[d.id]?.redactedNameStem,
              redactExportFilename
            )
          );
        const path = await exportWmapApi(effectiveRestoreMappings, passphrase, autoOpenFolder, {
          docStems,
          promptSaveAs: true,
        });
        if (!path) return;
        sessionPassphraseRef.current = passphrase;
        setSessionWmapPassphrase(passphrase);
        showToast(`已另存加密还原钥匙：${path}`);
      } catch (e) {
        showToast(String(e));
      }
      return;
    }
    try {
      if (target) {
        const loaded = await importWmapFromPathApi(target.path, passphrase);
        setGlobalMappings(loaded);
        setActiveLoadedWmapPath(target.path);
        setActiveRestoreBatchDir(target.batchDir);
        sessionPassphraseRef.current = passphrase;
        setSessionWmapPassphrase(passphrase);
        setRestoreRevealTick((v) => v + 1);
        showToast(`已载入匹配钥匙：${target.fileName}（${loaded.length} 条）`);
        return;
      }
      const loaded = await importWmapApi(passphrase, await resolveRestoreDefaultDir());
      if (loaded) {
        setGlobalMappings(loaded.mappings);
        setActiveLoadedWmapPath(loaded.path);
        const parentDir = loaded.path.replace(/[\\/][^\\/]+$/, "");
        const parentBase = parentDir.split(/[\\/]/).pop() ?? "";
        const isReservedSharedDir = [
          "共用词库与配置",
          "映射与词库",
          "映射",
          "keys",
          "已脱敏",
          "脱敏稿",
          "已还原",
        ].includes(parentBase);
        setActiveRestoreBatchDir(!parentDir || isReservedSharedDir ? null : parentDir);
        sessionPassphraseRef.current = passphrase;
        setSessionWmapPassphrase(passphrase);
        setRestoreRevealTick((v) => v + 1);
        showToast(`已导入 ${loaded.mappings.length} 条还原映射`);
      } else {
        showToast("请在桌面端窗口中导入本地 .wmap 文件");
      }
    } catch (e) {
      showToast(String(e));
    }
  };

  const handleBatchRestoreExport = async () => {
    if (exportingRestoredRef.current) return;
    const totalFuzzy = Object.values(restoreResultsMap).reduce((s, r) => s + r.fuzzyCount, 0);
    if (totalFuzzy > 0) {
      showToast(`仍有 ${totalFuzzy} 处疑似被 AI 改写标记未确认，已拦截批量导出`);
      return;
    }
    const totalUnmatched = Object.values(restoreResultsMap).reduce(
      (s, r) => s + r.unmatchedCount,
      0
    );
    if (effectiveRestoreMappings.length === 0 && totalUnmatched > 0) {
      showToast(
        `当前未载入还原映射表，仍有 ${totalUnmatched} 处脱敏标记未还原，请先点击「导入钥匙」载入 .wmap`
      );
      return;
    }
    exportingRestoredRef.current = true;
    setExportingRestored(true);
    setExportCancelling(false);
    setExportProgress(null);
    try {
      const summary = await exportRestoredApi({
        items: restoreDocs.map((d) => ({
          docId: d.id,
          name: d.name,
          ext: d.ext,
          sourcePath: d.sourcePath,
          aiText: d.aiText,
          fuzzyConfirmed: d.fuzzyConfirmed,
        })),
        mappings: effectiveRestoreMappings,
        autoOpenFolder,
        targetBatchDir: activeRestoreBatchDir ?? undefined,
      });
      if (summary.cancelled) {
        showToast("已取消批量还原导出，未保留未完成的临时产物", { durationMs: 4000 });
        return;
      }
      setRestoreRevealTick((v) => v + 1);
      showToast(`已批量导出 ${summary.exportedPaths.length} 份还原终稿至 ${summary.outputDir}`);
    } catch (e) {
      showToast(String(e));
    } finally {
      exportingRestoredRef.current = false;
      setExportingRestored(false);
      setExportCancelling(false);
      setExportProgress(null);
    }
  };

  const handleBurn = () => {
    const clearedDocCount = docs.length + restoreDocs.length;
    const clearedMappingCount = effectiveRestoreMappings.length;
    clearUndoSnapshotRef.current = null;
    sessionPassphraseRef.current = null;
    setSessionWmapPassphrase("");
    autoUnlockAttemptedRef.current.clear();
    setMatchedWmaps([]);
    setDismissedWmapKeys({});
    setActiveLoadedWmapPath(null);
    setActiveRestoreBatchDir(null);
    setPendingWmapTarget(null);
    setDocs([]);
    setRestoreDocs([]);
    setGlobalMappings([]);
    setResultsMap({});
    setRestoreResultsMap({});
    setDiscoveredTerms([]);
    setActiveInferenceBackends([]);
    setModelWarnings([]);
    setActiveDocId(null);
    setActiveRestoreId(null);
    setSelectedMapping(null);
    setDismissedSecrets({});
    setSessionOnlyTerms([]);
    setSessionIgnoredTerms(new Set());
    setReviewedTerms(new Set());
    setLastQuickMappings([]);
    setLastExportAudit(null);
    setAuditModalOpen(false);
    setAuditPassStampPulse(false);
    setInDocSearchOpen(false);
    void burnSessionApi()
      .then(() => Promise.all([getSecurityStatusApi(), getMappingHistoryStatsApi()]))
      .then(([sec, hist]) => {
        setSecurityStatus(sec);
        setMappingHistoryStats(hist);
      })
      .catch(() => undefined);
    showToast(
      `已清空 ${clearedDocCount} 份文档与 ${clearedMappingCount} 条内存映射，磁盘 0 残留`,
      { durationMs: 4200 }
    );
  };

  const handleCheckForUpdate = useCallback(async () => {
    await settingsSaveQueueRef.current;
    if (settingsRef.current.strictOfflineMode) {
      setUpdateStatus({ kind: "blocked_by_offline_mode" });
      showToast("当前已开启严格纯离线模式，已禁用更新检查");
      return;
    }
    setUpdateBannerDismissed(false);
    try {
      const status = await checkForUpdateApi(true);
      setUpdateStatus(status);
      if (status.kind === "up_to_date") {
        showToast("当前已是最新版本");
      } else if (status.kind === "ready_to_install") {
        lastReadyVersionRef.current = status.version;
        showToast(`发现新版本 v${status.version} 并已下载就绪`);
      } else if (status.kind === "error") {
        showToast(status.message);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setUpdateStatus({ kind: "error", message: msg });
      showToast(`检查更新失败：${msg}`);
    }
  }, [showToast]);

  const handleInstallReadyUpdate = useCallback(async () => {
    if (installingUpdate) return;
    setInstallingUpdate(true);
    try {
      // Flush any pending debounced dictionary edits & settings before the Windows updater exits the process.
      await flushPendingDictionarySave().catch(() => undefined);
      await settingsSaveQueueRef.current.catch(() => undefined);
      await installReadyUpdateApi();
      showToast("正在准备重启并安装更新…");
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      setInstallingUpdate(false);
    }
  }, [flushPendingDictionarySave, installingUpdate, showToast]);

  const handleOpenReleaseNotes = useCallback(
    async (version?: string) => {
      try {
        await openReleaseNotesApi(version);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      }
    },
    [showToast]
  );

  const restoreState = useMemo(
    () => restoreStatus(restoreDocs, restoreResultsMap, effectiveRestoreMappings),
    [restoreDocs, restoreResultsMap, effectiveRestoreMappings]
  );

  const handleCopyRedactedRef = useRef(handleCopyRedacted);
  handleCopyRedactedRef.current = handleCopyRedacted;
  const handleBatchRestoreExportRef = useRef(handleBatchRestoreExport);
  handleBatchRestoreExportRef.current = handleBatchRestoreExport;

  const disclaimerGateOpen =
    settingsLoaded && acceptedDisclaimerVersion < CURRENT_DISCLAIMER_VERSION;

  const anyModalOpen =
    disclaimerGateOpen ||
    disclaimerOpen ||
    settingsOpen ||
    exportOpen ||
    discoverOpen ||
    passphraseMode !== null ||
    quickClipOpen ||
    contactOpen ||
    feedbackOpen ||
    onboardingOpen ||
    profileModalMode !== null ||
    auditModalOpen ||
    walkthroughOpen ||
    shortcutSheetOpen;

  // Global desktop keyboard shortcuts (Cmd/Ctrl+1/2/3, Cmd/Ctrl+O, Cmd/Ctrl+E, Cmd/Ctrl+,, Cmd/Ctrl+Shift+C, Cmd/Ctrl+F, Cmd/Ctrl+/)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (anyModalOpen) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === "/") {
        e.preventDefault();
        setShortcutSheetOpen(true);
        return;
      }
      if (key === "f") {
        if (tab === "redact") {
          e.preventDefault();
          setInDocSearchOpen(true);
          setInDocSearchFocusTick((v) => v + 1);
        }
        return;
      }
      if (key === ",") {
        e.preventDefault();
        setSettingsTab("models");
        setSettingsOpen(true);
        return;
      }
      if (key === "1") {
        e.preventDefault();
        setTab("redact");
        return;
      }
      if (key === "2") {
        e.preventDefault();
        setTab("restore");
        if (restoreDocs.length === 0 && docs.some((d) => d.selected)) {
          buildRestoreDemoFromSelected();
        }
        return;
      }
      if (key === "3") {
        e.preventDefault();
        setTab("dict");
        return;
      }
      if (key === "o") {
        e.preventDefault();
        if (tab === "restore") {
          void handleAddRestoreFiles();
        } else {
          void handleAddFiles();
        }
        return;
      }
      if (key === "e") {
        e.preventDefault();
        if (tab === "redact" && docs.some((d) => d.selected)) {
          setExportOpen(true);
        } else if (tab === "restore" && restoreDocs.length > 0) {
          void handleBatchRestoreExportRef.current();
        }
        return;
      }
      if (e.shiftKey && key === "c") {
        e.preventDefault();
        if (tab === "redact") {
          void handleCopyRedactedRef.current();
        } else if (tab === "restore") {
          const active = activeRestoreId ? restoreResultsMap[activeRestoreId] : undefined;
          if (active) {
            void navigator.clipboard.writeText(active.restoredText).then(() => {
              showToast("已复制当前还原终稿");
            });
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    anyModalOpen,
    tab,
    docs,
    restoreDocs,
    activeRestoreId,
    restoreResultsMap,
    buildRestoreDemoFromSelected,
    handleAddFiles,
    handleAddRestoreFiles,
    showToast,
  ]);

  const applyOnboardingStep = useCallback(
    (steps: AppTourStep[], index: number) => {
      const step = steps[index];
      if (!step) return;
      setTab(step.tab);
      // Give the restore chapter something to point at: reuse the same demo the tab switch builds.
      if (step.tab === "restore" && restoreDocs.length === 0 && docs.some((d) => d.selected)) {
        buildRestoreDemoFromSelected();
      }
      setOnboardingStep(index);
    },
    [restoreDocs.length, docs, buildRestoreDemoFromSelected]
  );

  const startOnboardingTour = useCallback((mode: "full" | "restore" = "full") => {
    setSettingsOpen(false);
    setExportOpen(false);
    setDiscoverOpen(false);
    setDisclaimerOpen(false);
    setContactOpen(false);
    setTrustOpen(false);
    setQuickClipOpen(false);
    setPassphraseMode(null);
    setProfileModalMode(null);
    setWalkthroughOpen(false);
    setSelectedMapping(null);
    const steps = mode === "restore" ? RESTORE_ONBOARDING_STEPS : ONBOARDING_STEPS;
    setOnboardingMode(mode);
    applyOnboardingStep(steps, 0);
    setOnboardingOpen(true);
    setRestoreTourHintVisible(false);
    markRestoreTourHintSeen();
  }, [applyOnboardingStep]);

  const finishOnboardingTour = useCallback(() => {
    setOnboardingOpen(false);
    setOnboardingMode("full");
    if (!settingsRef.current.onboardingCompleted) {
      setOnboardingCompleted(true);
      void persistSettings({ onboardingCompleted: true });
    }
  }, [persistSettings]);

  const handleDisclaimerAccepted = useCallback(async () => {
    const shouldStartOnboarding = !settingsRef.current.onboardingCompleted;
    setAcceptedDisclaimerVersion(CURRENT_DISCLAIMER_VERSION);
    await persistSettings({ acceptedDisclaimerVersion: CURRENT_DISCLAIMER_VERSION });
    if (shouldStartOnboarding) {
      startOnboardingTour();
    }
  }, [persistSettings, startOnboardingTour]);

  const handleDisclaimerDisagree = useCallback(async () => {
    return exitAppApi();
  }, []);

  const handleWinMinimize = useCallback(async () => {
    if (!IS_WIN_TAURI) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().minimize();
    } catch {
      // Ignore outside Tauri runtime.
    }
  }, []);

  const handleWinToggleMaximize = useCallback(async () => {
    if (!IS_WIN_TAURI) {
      if (IS_WIN_UI) setIsWindowMaximized((prev) => !prev);
      return;
    }
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      await win.toggleMaximize();
      setIsWindowMaximized(await win.isMaximized());
    } catch {
      // Ignore outside Tauri runtime.
    }
  }, []);

  const handleWinClose = useCallback(async () => {
    if (!IS_WIN_TAURI) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {
      // Ignore outside Tauri runtime.
    }
  }, []);

  return (
    <div
      className={`app-shell${IS_WIN_UI ? " app-shell-win-frameless" : ""}`}
      data-maximized={IS_WIN_UI ? (isWindowMaximized ? "true" : "false") : undefined}
      onPointerDown={(e) => {
        if (!trustOpen || e.button !== 0) {
          trustDismissArmedRef.current = false;
          return;
        }
        const targetEl = e.target instanceof Element ? e.target : null;
        const insideWhitebox = Boolean(
          targetEl?.closest(
            '[data-testid="security-whitebox-popover"], [data-testid="security-whitebox-trigger"]'
          )
        );
        trustDismissArmedRef.current = !insideWhitebox;
      }}
      onPointerCancel={() => {
        trustDismissArmedRef.current = false;
      }}
      onClick={() => {
        if (trustOpen && trustDismissArmedRef.current) {
          setTrustOpen(false);
        }
        trustDismissArmedRef.current = false;
      }}
    >
      <DropEffectOverlay
        ref={dropEffectOverlayRef}
        enabled={dropEffectEnabled}
        style={dropEffectStyle}
        soundEnabled={dropEffectSoundEnabled}
      />
      {toast && (
        <div className="toast" role="status" data-testid="toast">
          <span>{toast.message}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              className="toast-action"
              data-testid="toast-action"
              onClick={() => {
                const action = toast.onAction;
                setToast(null);
                action?.();
              }}
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}

      <header
        className={`titlebar${IS_MAC_TAURI ? " titlebar-macos-overlay" : ""}${IS_WIN_UI ? " titlebar-win-custom" : ""}`}
        data-tauri-drag-region
      >
        <div className="titlebar-left" data-tauri-drag-region>
          <img
            className="brand-mark"
            src={new URL("../src-tauri/icons/64x64.png", import.meta.url).href}
            alt=""
            draggable={false}
            data-tauri-drag-region
          />
          <span className="app-title" data-tauri-drag-region>
            悟鸣文档脱敏专家
          </span>
        </div>

        <nav className="segmented" aria-label="主功能切换" data-tour="nav-tabs">
          <button
            className={`seg-btn ${tab === "redact" ? "active" : ""}`}
            onClick={() => handleSwitchTab("redact")}
          >
            <span>批量脱敏</span>
            <span className="seg-badge">{docs.length} 份</span>
          </button>
          <button
            className={`seg-btn ${tab === "restore" ? "active" : ""}`}
            onClick={() => handleSwitchTab("restore")}
          >
            <span>批量还原</span>
            {restoreDocs.length > 0 && (
              <span className={`seg-badge ${restoreState.tone}`} data-testid="restore-tab-badge">
                {restoreState.badge}
              </span>
            )}
          </button>
        </nav>

        <div className="titlebar-right" data-tauri-drag-region data-tour="titlebar-tools">
          <button
            className="btn"
            data-testid="quick-clipboard-btn"
            title="从剪贴板极速脱敏或一键速还"
            onClick={() => void openQuickClipboard("redact")}
          >
            剪贴板速脱
          </button>
          <button
            className="btn"
            data-testid="open-redacted-dir-btn"
            title="打开脱敏后文件的保存文件夹"
            disabled={openingRedactedDir}
            onClick={() => void handleOpenRedactedDir()}
          >
            {openingRedactedDir ? "正在打开…" : "已脱敏文件"}
          </button>
          <button
            className={`btn${tab === "dict" ? " btn-active" : ""}`}
            data-testid="dict-tab-btn"
            aria-pressed={tab === "dict"}
            title="管理自定义脱敏词库与白名单"
            onClick={() => handleSwitchTab("dict")}
          >
            词库
          </button>
          <span className="titlebar-sep" aria-hidden="true" />
          <div className="dropdown-wrap" ref={helpMenuRef}>
            <button
              type="button"
              className={`btn btn-ghost titlebar-icon-btn${helpMenuOpen ? " btn-active" : ""}`}
              data-testid="help-menu-btn"
              aria-label={restoreTourHintVisible ? "帮助与反馈（新增还原引导）" : "帮助与反馈"}
              aria-expanded={helpMenuOpen}
              aria-haspopup="menu"
              title={restoreTourHintVisible ? "新增还原引导：点开看看" : "问题反馈、用户群与新手引导"}
              onClick={() => {
                setHelpMenuOpen((v) => !v);
                if (restoreTourHintVisible) {
                  setRestoreTourHintVisible(false);
                  markRestoreTourHintSeen();
                }
              }}
            >
              {restoreTourHintVisible && (
                <span className="titlebar-hint-dot" data-testid="restore-tour-hint-dot" aria-hidden="true" />
              )}
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9.5" />
                <path d="M9.4 9.3a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.2-2.6 3.8" />
                <circle cx="12" cy="17.2" r="0.6" fill="currentColor" stroke="none" />
              </svg>
              <span className="sr-only">帮助与反馈</span>
            </button>
            {helpMenuOpen && (
              <div className="dropdown-menu dropdown-menu-wide" role="menu" aria-label="帮助与反馈">
                <button
                  type="button"
                  className="dropdown-item"
                  role="menuitem"
                  data-testid="feedback-btn"
                  onClick={() => {
                    setHelpMenuOpen(false);
                    handleOpenFeedback();
                  }}
                >
                  <span>问题反馈</span>
                  <span className="dropdown-item-hint">提交 Bug 或建议</span>
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  role="menuitem"
                  data-testid="contact-us-btn"
                  onClick={() => {
                    setHelpMenuOpen(false);
                    setContactOpen(true);
                  }}
                >
                  <span>用户交流群</span>
                  <span className="dropdown-item-hint">加群 / 联系作者</span>
                </button>
                <div className="dropdown-divider" />
                <button
                  type="button"
                  className="dropdown-item"
                  role="menuitem"
                  data-testid="onboarding-replay-btn"
                  onClick={() => {
                    setHelpMenuOpen(false);
                    startOnboardingTour("full");
                  }}
                >
                  <span>新手引导</span>
                  <span className="dropdown-item-hint">完整 {ONBOARDING_STEPS.length} 步</span>
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  role="menuitem"
                  data-testid="onboarding-restore-btn"
                  onClick={() => {
                    setHelpMenuOpen(false);
                    startOnboardingTour("restore");
                  }}
                >
                  <span>还原引导</span>
                  <span className="dropdown-item-hint">只看还原 {RESTORE_ONBOARDING_STEPS.length} 步</span>
                </button>
                <div className="dropdown-divider" />
                <button
                  type="button"
                  className="dropdown-item"
                  role="menuitem"
                  data-testid="shortcut-cheatsheet-btn"
                  onClick={() => {
                    setHelpMenuOpen(false);
                    setShortcutSheetOpen(true);
                  }}
                >
                  <span>快捷键速查</span>
                  <span className="dropdown-item-hint">{IS_WIN_UI ? "Ctrl+/" : "⌘/"}</span>
                </button>
              </div>
            )}
          </div>
          <button
            className="btn btn-ghost titlebar-icon-btn"
            data-testid="settings-btn"
            aria-label="设置"
            title="设置"
            onClick={() => {
              setSettingsTab("models");
              setSettingsOpen(true);
            }}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span className="sr-only">设置</span>
          </button>

          {IS_WIN_UI && (
            <div className="win-window-controls" data-testid="win-window-controls">
              <button
                type="button"
                className="win-ctrl-btn"
                data-testid="win-minimize-btn"
                aria-label="最小化"
                title="最小化"
                onClick={() => void handleWinMinimize()}
              >
                <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden="true">
                  <path d="M1 5h8" stroke="currentColor" strokeWidth="1.1" />
                </svg>
              </button>
              <button
                type="button"
                className="win-ctrl-btn"
                data-testid="win-maximize-btn"
                aria-label={isWindowMaximized ? "还原窗口" : "最大化"}
                title={isWindowMaximized ? "还原" : "最大化"}
                onClick={() => void handleWinToggleMaximize()}
              >
                {isWindowMaximized ? (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                    <path
                      d="M3 3V1.7a.7.7 0 0 1 .7-.7h4.6a.7.7 0 0 1 .7.7v4.6a.7.7 0 0 1-.7.7H7"
                      stroke="currentColor"
                      strokeWidth="1.05"
                    />
                    <rect
                      x="1"
                      y="3"
                      width="6"
                      height="6"
                      rx="0.7"
                      stroke="currentColor"
                      strokeWidth="1.05"
                    />
                  </svg>
                ) : (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                    <rect
                      x="1.5"
                      y="1.5"
                      width="7"
                      height="7"
                      rx="0.8"
                      stroke="currentColor"
                      strokeWidth="1.1"
                    />
                  </svg>
                )}
              </button>
              <button
                type="button"
                className="win-ctrl-btn win-ctrl-close"
                data-testid="win-close-btn"
                aria-label="关闭窗口"
                title="关闭"
                onClick={() => void handleWinClose()}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <path
                    d="M1.5 1.5l7 7M8.5 1.5l-7 7"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          )}
        </div>
      </header>

      {updateStatus.kind === "ready_to_install" && !updateBannerDismissed && (
        <div className="update-ready-banner" data-testid="update-ready-banner">
          <div className="update-ready-banner-text">
            <span className="update-ready-badge">新版本就绪</span>
            <span>发现新版本 v{updateStatus.version} 并已下载就绪</span>
            <button
              type="button"
              className="update-release-link"
              data-testid="update-banner-release-notes-btn"
              data-release-url={buildReleaseNotesUrl(updateStatus.version)}
              title={`在浏览器查看 v${updateStatus.version} 发行说明（${buildReleaseNotesUrl(updateStatus.version)}）`}
              onClick={() => void handleOpenReleaseNotes(updateStatus.version)}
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
          <div className="update-ready-banner-actions">
            <button
              className="btn btn-sm btn-primary"
              data-testid="update-banner-install-btn"
              disabled={installingUpdate}
              onClick={handleInstallReadyUpdate}
            >
              {installingUpdate ? "正在重启更新…" : "立即重启更新"}
            </button>
            <button
              className="btn btn-sm btn-ghost"
              data-testid="update-banner-dismiss-btn"
              onClick={() => setUpdateBannerDismissed(true)}
            >
              稍后
            </button>
          </div>
        </div>
      )}

      {tab === "redact" && (
        <RedactView
          docs={docs}
          activeDocId={activeDocId}
          resultsMap={resultsMap}
          rules={rules}
          offlineModelEnabled={offlineModelEnabled}
          models={models}
          activeInferenceBackends={activeInferenceBackends}
          modelWarnings={modelWarnings}
          dismissedSecrets={dismissedSecrets}
          selectedMapping={selectedMapping}
          discoveredTerms={discoveredTerms}
          autoAddModelTerms={autoAddModelTerms}
          appendGuardPrompt={appendGuardPrompt}
          isDraggingFile={isDraggingFile}
          dropEffectStyle={dropEffectEnabled ? dropEffectStyle : "none"}
          isRedactingSlow={isRedactingSlow}
          loadProgress={loadProgress}
          onCancelLoadFiles={handleCancelLoadFiles}
          placeholderColorMode={placeholderColorMode}
          onChangePlaceholderColorMode={(mode) => {
            setPlaceholderColorMode(mode);
            void persistSettings({ placeholderColorMode: mode });
          }}
          inDocSearchOpen={inDocSearchOpen}
          inDocSearchFocusTick={inDocSearchFocusTick}
          onCloseInDocSearch={() => setInDocSearchOpen(false)}
          anyModalOpen={anyModalOpen}
          profiles={profiles}
          activeProfileId={activeProfileId}
          onSelectProfile={(id) => void handleSelectProfile(id)}
          onOpenCreateProfile={() => setProfileModalMode("create")}
          onOpenManageProfile={() => setProfileModalMode("manage")}
          onSetRules={(keys, enabled) => {
            setRules((prev) => {
              const next = { ...prev };
              for (const key of keys) next[key] = enabled;
              void persistSettings({ rules: next });
              return next;
            });
          }}
          onToggleSharedMapping={() => {
            setRules((prev) => {
              const next = { ...prev, sharedMapping: !prev.sharedMapping };
              void persistSettings({ rules: next });
              return next;
            });
          }}
          amountScaleFactor={amountScaleFactor}
          onChangeRedactionMode={(mode) => {
            setRules((prev) => {
              const next = { ...prev, redactionMode: mode };
              void persistSettings({ rules: next });
              return next;
            });
            showToast(
              mode === "synthetic"
                ? "已切换为「仿真替换（可逆）」模式"
                : mode === "mask"
                ? "已切换为「不可逆掩码（对外披露）」模式"
                : "已切换为「占位符」模式"
            );
          }}
          onToggleAmountProportionalScale={(enabled) => {
            setRules((prev) => {
              const next = { ...prev, amountProportionalScale: enabled };
              void persistSettings({ rules: next });
              return next;
            });
            showToast(
              enabled
                ? "已开启金额缩放（还原时自动换回原值）"
                : "已关闭金额缩放"
            );
          }}
          onChangeAmountScaleCustomFactor={(fixed) => {
            setRules((prev) => {
              const next = { ...prev, amountScaleCustomFactor: fixed };
              void persistSettings({ rules: next });
              return next;
            });
            showToast(
              fixed !== null
                ? `已设置金额缩放倍率（×${(fixed / 10000).toFixed(4).replace(/\.?0+$/, "")}）`
                : "已恢复自动倍率"
            );
          }}
          onRerollAmountScaleFactor={() => {
            setRules((prev) => {
              const next = {
                ...prev,
                amountScaleCustomFactor: null,
                amountScaleSeedOffset: ((prev.amountScaleSeedOffset ?? 0) + 1) % 16,
              };
              void persistSettings({ rules: next });
              return next;
            });
          }}
          onToggleKeepEntitySuffix={(enabled) => {
            setRules((prev) => {
              const next = { ...prev, keepEntitySuffix: enabled };
              void persistSettings({ rules: next });
              return next;
            });
            showToast(
              enabled
                ? "已开启保留前后缀（仿真模式保留通用前后缀，占位符保留类型后缀，仍支持 100% 无损还原）"
                : "已关闭保留前后缀（切为强隐匿模式：占位符纯编号，仿真替换隐藏机构与职务特征）"
            );
          }}
          onOpenModelSettings={() => {
            setSettingsTab("models");
            setSettingsOpen(true);
          }}
          onSelectDoc={(id) => {
            setActiveDocId(id);
            setSelectedMapping(null);
          }}
          onToggleDocSelected={(id) =>
            setDocs((prev) =>
              prev.map((d) => (d.id === id ? { ...d, selected: !d.selected } : d))
            )
          }
          onToggleSelectAll={() => {
            const allSelected = docs.every((d) => d.selected);
            setDocs((prev) => prev.map((d) => ({ ...d, selected: !allSelected })));
          }}
          onAddBlankDoc={handleAddBlankDoc}
          onPasteQuickRedact={handlePasteQuickRedact}
          onLoadSampleDocs={handleLoadSampleDocs}
          onAddFiles={handleAddFiles}
          onAddFolder={handleAddFolder}
          onDropLocalFiles={handleDropBrowserFiles}
          onRemoveDoc={(id) => {
            setDocs((prev) => {
              const next = prev.filter((d) => d.id !== id);
              if (activeDocId === id) setActiveDocId(next[0]?.id ?? null);
              return next;
            });
          }}
          onClearQueue={handleClearQueue}
          onUpdateDocContent={(id, content) => {
            setDocs((prev) => prev.map((d) => (d.id === id ? { ...d, content } : d)));
            setDismissedSecrets((prev) => ({ ...prev, [id]: false }));
          }}
          onConvertOfficeToPlainText={handleConvertOfficeToPlainText}
          onRestoreOfficeFormat={handleRestoreOfficeFormat}
          onDismissSecret={(id) => setDismissedSecrets((prev) => ({ ...prev, [id]: true }))}
          onSelectToken={setSelectedMapping}
          onIgnoreTokenOnce={(term) => {
            setSessionOnlyTerms((prev) => prev.filter((g) => g.primary !== term));
            setSessionIgnoredTerms((prev) => {
              const next = new Set(prev);
              next.add(term);
              return next;
            });
            setSelectedMapping(null);
            showToast(`已本次忽略「${term}」（仅当前会话有效，重启恢复）`, {
              actionLabel: "撤销",
              onAction: () => {
                setSessionIgnoredTerms((prev) => {
                  const next = new Set(prev);
                  next.delete(term);
                  return next;
                });
              },
            });
          }}
          sessionIgnoredTerms={sessionIgnoredTerms}
          sessionOnlyTermSet={sessionOnlyTermSet}
          sessionOnlyTerms={sessionOnlyTerms}
          activeDictRaw={dictRaw}
          defaultDictRaw={defaultDictRaw}
          onRestoreSessionIgnored={() => {
            const snapshot = new Set(sessionIgnoredTerms);
            if (snapshot.size === 0) return;
            setSessionIgnoredTerms(new Set());
            showToast(`已恢复 ${snapshot.size} 处本次忽略词条`, {
              actionLabel: "撤销",
              onAction: () => setSessionIgnoredTerms(snapshot),
            });
          }}
          onAddToWhitelist={(term) => {
            setSessionOnlyTerms((prev) => prev.filter((g) => g.primary !== term));
            setSessionIgnoredTerms((prev) => {
              if (!prev.has(term)) return prev;
              const next = new Set(prev);
              next.delete(term);
              return next;
            });
            if (!whitelistRef.current.includes(term)) {
              applyWhitelistChange([...whitelistRef.current, term]);
              showToast(`已将「${term}」加入永不脱敏白名单`);
            }
            setSelectedMapping(null);
          }}
          onSaveModelTermToDict={(term, catCode) => {
            const { nextDictRaw } = upsertDictRawTerm(dictRawRef.current, term, catCode);
            applyDictRawChange(nextDictRaw);
            setSelectedMapping(null);
            showToast(`已将「${term}」收入自定义必脱词库（${catCode}）`);
          }}
          onQuickAddSelectionTerm={handleQuickAddSelectionTerm}
          onQuickSessionRedactTerm={handleQuickSessionRedactTerm}
          onQuickCustomReplaceTerm={handleQuickCustomReplaceTerm}
          onQuickSessionRedactBatch={handleQuickSessionRedactBatch}
          onAddEntryToDict={handleAddEntryToDict}
          onEditEntryInDict={handleEditEntryInDict}
          onRemoveEntryFromDict={handleRemoveEntryFromDict}
          customTags={customTags}
          onOpenCustomTagSettings={() => {
            setSettingsTab("rules");
            setSettingsOpen(true);
          }}
          reviewedTerms={reviewedTerms}
          reviewSignal={reviewSignal}
          onMarkReviewed={handleMarkReviewed}
          onOpenDiscoverSheet={() => setDiscoverOpen(true)}
          onAddAllDiscovered={() => {
            const eligible = discoveredTerms.filter((t) => !isEphemeralAmountOrDateTerm(t));
            if (eligible.length === 0) return;
            const lines = eligible.map(
              (t) => `${t.text} => ${CATEGORY_CODE[t.category]}`
            );
            const nextRaw = dictRawRef.current
              ? `${lines.join("\n")}\n${dictRawRef.current}`
              : lines.join("\n");
            applyDictRawChange(nextRaw);
            showToast(`已收纳 ${eligible.length} 个词到必脱词库`);
          }}
          onToggleAppendGuard={(checked) => {
            setAppendGuardPrompt(checked);
            void persistSettings({ appendGuardPrompt: checked });
          }}
          onCopyOriginal={handleCopyOriginal}
          onCopyRedacted={handleCopyRedacted}
          onOpenBatchExport={() => setExportOpen(true)}
          onOpenSourceFile={(p) => void handleOpenSourceDocument(p)}
          onRevealSourceFile={(p) => void handleRevealSourceDocument(p)}
          onReadOnlyEditAttempt={(sourcePath, ext) => {
            showToast("原文件只读不改动；点黄线词可直接按金额脱敏", {
              actionLabel: sourcePath ? "用 Word / WPS 打开" : undefined,
              onAction: sourcePath
                ? () => void handleOpenSourceDocument(sourcePath, ext)
                : undefined,
              durationMs: 4500,
            });
          }}
        />
      )}

      {tab === "restore" && (
        <RestoreView
          restoreDocs={restoreDocs}
          activeRestoreId={activeRestoreId}
          restoreResultsMap={restoreResultsMap}
          status={restoreState}
          mappings={effectiveRestoreMappings}
          globalMappingCount={effectiveRestoreMappings.length}
          highlightRestored={highlightRestored}
          isDraggingFile={isDraggingFile}
          dropEffectStyle={dropEffectEnabled ? dropEffectStyle : "none"}
          matchedWmaps={matchedWmaps}
          activeLoadedWmapPath={activeLoadedWmapPath}
          onUnlockMatchedWmap={handleUnlockMatchedWmap}
          onDismissMatchedWmaps={handleDismissMatchedWmaps}
          onSelectRestoreDoc={setActiveRestoreId}
          onAddRestoreFiles={handleAddRestoreFiles}
          onAddRestoreFolder={handleAddRestoreFolder}
          onDropRestoreLocalFiles={handleDropRestoreBrowserFiles}
          onAddBlankRestoreDoc={handleAddBlankRestoreDoc}
          onRemoveRestoreDoc={(id) => {
            setRestoreDocs((prev) => {
              const next = prev.filter((d) => d.id !== id);
              if (activeRestoreId === id) setActiveRestoreId(next[0]?.id ?? null);
              return next;
            });
          }}
          onUpdateAiText={(id, aiText) =>
            setRestoreDocs((prev) =>
              prev.map((d) => (d.id === id ? { ...d, aiText, fuzzyConfirmed: false } : d))
            )
          }
          onConvertRestoreOfficeToPlainText={handleConvertRestoreOfficeToPlainText}
          onRestoreRestoreOfficeFormat={handleRestoreRestoreOfficeFormat}
          onConfirmCurrentFuzzy={() => {
            if (!activeRestoreId) return;
            setRestoreDocs((prev) =>
              prev.map((d) => (d.id === activeRestoreId ? { ...d, fuzzyConfirmed: true } : d))
            );
            setRestoreRevealTick((v) => v + 1);
            showToast("已确认当前文档疑似标记");
          }}
          onConfirmAllFuzzy={() => {
            setRestoreDocs((prev) => prev.map((d) => ({ ...d, fuzzyConfirmed: true })));
            setRestoreRevealTick((v) => v + 1);
            showToast("已确认全部文档疑似标记");
          }}
          onResetDemoDocs={() => {
            buildRestoreDemoFromSelected();
            showToast("已重置 AI 润色演示稿");
          }}
          onImportKey={handleImportWmapInteractive}
          onExportKey={handleExportWmapInteractive}
          onToggleHighlightRestored={(checked) => {
            setHighlightRestored(checked);
            void persistSettings({ highlightRestored: checked });
          }}
          onCopyRestored={async () => {
            const active = activeRestoreId ? restoreResultsMap[activeRestoreId] : undefined;
            if (!active) return;
            await navigator.clipboard.writeText(active.restoredText);
            showToast("已复制当前还原终稿");
          }}
          onBatchRestoreExport={handleBatchRestoreExport}
          onOpenSourceFile={(p) => void handleOpenSourceDocument(p)}
          onRevealSourceFile={(p) => void handleRevealSourceDocument(p)}
          loadProgress={loadProgress}
          onCancelLoadFiles={handleCancelLoadFiles}
          exportingRestored={exportingRestored}
          exportCancelling={exportCancelling}
          exportProgress={exportProgress}
          onCancelExport={handleCancelExport}
          restoreRevealTick={restoreRevealTick}
        />
      )}

      {tab === "dict" && (
        <DictView
          dictRaw={dictRaw}
          autoDictTerms={autoDictTerms}
          whitelist={whitelist}
          placeholderStyle={rules.placeholderStyle}
          linkAliasTokens={rules.linkAliasTokens}
          customTags={customTags}
          profiles={profiles}
          activeProfileId={activeProfileId}
          onSelectProfile={(id) => void handleSelectProfile(id)}
          onOpenCreateProfile={() => setProfileModalMode("create")}
          onOpenManageProfile={() => setProfileModalMode("manage")}
          onChangeDictRaw={(nextRaw, debounced) => applyDictRawChange(nextRaw, debounced)}
          onClearAutoDictTerms={() => {
            const filtered = dictRawRef.current
              .split(/\r?\n/)
              .filter((line) => {
                const primary = line.split("=>")[0]?.split("|")[0]?.trim();
                return !primary || !autoDictTerms.has(primary);
              })
              .join("\n");
            setAutoDictTerms(new Set());
            applyDictRawChange(filtered);
            showToast("已清理全部模型自动词条");
          }}
          onExportToml={async () => {
            const path = await exportDepartmentTomlApi({
              whitelist,
              dictRaw,
              autoDictTerms: Array.from(autoDictTerms),
              filename: "自定义词库.toml",
              defaultDir: exportDirInfo.sharedDir,
              autoOpenFolder,
            });
            if (!path) return;
            showToast(`已导出自定义词库（副本发完可随时删除，不影响本机词库）：${path}`);
          }}
          onImportToml={async () => {
            try {
              const imported = await importDepartmentTomlApi();
              if (!imported) return;
              const merged = mergeImportedDepartmentConfig(
                dictRawRef.current,
                whitelistRef.current,
                autoDictTerms,
                imported
              );
              dictRawRef.current = merged.dictRaw;
              whitelistRef.current = merged.whitelist;
              setDictRaw(merged.dictRaw);
              setWhitelist(merged.whitelist);
              await persistDictionaryImmediate(merged.dictRaw, merged.whitelist);
              const parts: string[] = [];
              if (merged.addedGroups > 0) parts.push(`新增 ${merged.addedGroups} 条词库`);
              if (merged.addedAliases > 0) parts.push(`合并 ${merged.addedAliases} 个简称`);
              if (merged.addedWhitelist > 0) parts.push(`新增 ${merged.addedWhitelist} 条白名单`);
              showToast(
                parts.length > 0
                  ? `已导入自定义词库：${parts.join("，")}`
                  : "配置中的词条与白名单均已存在"
              );
            } catch (e) {
              showToast(`导入自定义词库失败：${e instanceof Error ? e.message : String(e)}`);
            }
          }}
          onAddWhitelist={(term) => {
            if (!whitelistRef.current.includes(term)) {
              applyWhitelistChange([...whitelistRef.current, term]);
            }
          }}
          onRemoveWhitelist={(term) =>
            applyWhitelistChange(whitelistRef.current.filter((item) => item !== term))
          }
          onRemoveWhitelistTerms={(terms) => {
            const drop = new Set(terms);
            applyWhitelistChange(whitelistRef.current.filter((item) => !drop.has(item)));
          }}
          onNotify={showToast}
          dictSaveStatus={dictSaveStatus}
          dictSaveError={dictSaveError}
          dictRecoveryNotice={dictRecoveryNotice}
          dictStorageError={dictStorageError}
          dictDataDir={dictDataDir}
          onRetryDictSave={retryPendingDictSave}
          onDismissRecoveryNotice={() => setDictRecoveryNotice(null)}
          onListDictBackups={listDictBackupsApi}
          onRestoreDictBackup={async (backupId) => {
            const boot = await restoreDictBackupApi(backupId);
            setDictStorageError(null);
            setDictSaveError(null);
            setDictSaveStatus("saved");
            setProfiles(boot.profiles);
            setDefaultDictRaw(boot.defaultProfile.dictRaw);
            setDefaultWhitelist(boot.defaultProfile.whitelist);
            activeProfileIdRef.current = DEFAULT_PROFILE_ID;
            setActiveProfileId(DEFAULT_PROFILE_ID);
            dictRawRef.current = boot.defaultProfile.dictRaw;
            whitelistRef.current = boot.defaultProfile.whitelist;
            setDictRaw(boot.defaultProfile.dictRaw);
            setWhitelist(boot.defaultProfile.whitelist);
            showToast("已从历史备份无损恢复词库");
          }}
          onOpenDictDir={() => {
            void openDictDirApi()
              .then((dir) => showToast(`已打开词库目录：${dir}`))
              .catch((e) => showToast(`打开词库目录失败：${String(e)}`));
          }}
        />
      )}

      <footer className="statusbar">
        <div className="status-left">
          <button
            className={`trust-trigger ${strictOfflineMode ? "strict" : ""}`}
            data-testid="security-whitebox-trigger"
            onClick={(e) => {
              e.stopPropagation();
              setTrustOpen((v) => {
                const next = !v;
                if (next) {
                  void getSecurityStatusApi()
                    .then((status) => setSecurityStatus(status))
                    .catch(() => undefined);
                }
                return next;
              });
            }}
          >
            <span className="status-dot" />
            <span>
              {strictOfflineMode
                ? "严格纯离线模式 · 零网络请求"
                : "文档处理纯本机离线 · 仅按需联网"}
            </span>
          </button>
          <span className="status-sep" aria-hidden="true">·</span>
          <span>
            {rules.sharedMapping ? "共享映射" : "独立映射"}：{globalMappings.length} 条
          </span>
        </div>

        <div className="status-right">
          {lastExportAudit && (
            <button
              type="button"
              className={`btn btn-sm status-audit-pill ${lastExportAudit.passed ? "pass" : "fail"}${
                lastExportAudit.passed && auditPassStampPulse ? " stamp-pulse" : ""
              }`}
              data-testid="status-audit-btn"
              data-audit-passed={lastExportAudit.passed ? "true" : "false"}
              title={
                lastExportAudit.passed
                  ? "零残留反向自检已验讫，点击查看自检详情"
                  : "检出原文残留，点击立即核查明细"
              }
              onClick={() => setAuditModalOpen(true)}
            >
              {lastExportAudit.passed ? (
                <>
                  <svg
                    className="status-seal-icon"
                    width="13"
                    height="13"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                  >
                    <rect
                      x="1.5"
                      y="1.5"
                      width="13"
                      height="13"
                      rx="3"
                      stroke="currentColor"
                      strokeWidth="1.4"
                    />
                    <path
                      d="M4.6 8.3l2.2 2.2 4.6-4.8"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>0 残留 · 已验讫（{lastExportAudit.totalScannedParts} 部件）</span>
                </>
              ) : (
                `残留告警 ${lastExportAudit.totalResidualHits} 处`
              )}
            </button>
          )}
          <button
            type="button"
            className={`btn btn-sm btn-ghost status-sound-btn${
              dropEffectSoundEnabled ? " is-on" : ""
            }`}
            data-testid="status-sound-toggle"
            aria-pressed={dropEffectSoundEnabled}
            aria-label={dropEffectSoundEnabled ? "微音效已开启，点击静音" : "微音效已静音，点击开启"}
            title={
              dropEffectSoundEnabled
                ? "微音效：已开启（拖入 / 0 残留验讫 / 即焚；点击静音）"
                : "微音效：已静音（默认静音不打扰办公；点击开启）"
            }
            onClick={() => {
              const next = !dropEffectSoundEnabled;
              setDropEffectSoundEnabled(next);
              void persistSettings({ dropEffectSoundEnabled: next });
              showToast(next ? "已开启本地微音效" : "已静音微音效");
            }}
          >
            {dropEffectSoundEnabled ? (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            ) : (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <line x1="22" y1="9" x2="16" y2="15" />
                <line x1="16" y1="9" x2="22" y2="15" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost status-disclaimer-btn"
            data-testid="disclaimer-trigger-btn"
            title="本工具仅作本地辅助脱敏，无法保证 100% 识别；外发或提交外部 AI 前请务必人工复核；涉密及禁出网资料不推荐使用本工具。"
            onClick={() => setDisclaimerOpen(true)}
          >
            免责声明
          </button>
          <BurnHoldButton
            soundEnabled={dropEffectSoundEnabled}
            onBurn={handleBurn}
            onShortTap={() => showToast("请按住 0.8 秒确认阅后即焚（防止误清空）")}
          />
        </div>
      </footer>

      <SecurityWhiteboxPopover
        open={trustOpen}
        strictOfflineMode={strictOfflineMode}
        mappingHistoryStorage={mappingHistoryStorage}
        securityStatus={securityStatus}
        globalMappingCount={globalMappings.length}
        onClose={() => setTrustOpen(false)}
        onOpenWalkthrough={() => setWalkthroughOpen(true)}
        onOpenLastAudit={() => {
          if (securityStatus.lastExportAudit) {
            setLastExportAudit(securityStatus.lastExportAudit);
          }
          setAuditModalOpen(true);
        }}
      />

      <SettingsSheet
        open={settingsOpen}
        initialTab={settingsTab}
        strictOfflineMode={strictOfflineMode}
        customModelSourceUrl={customModelSourceUrl}
        offlineModelEnabled={offlineModelEnabled}
        modelSelectMode={modelSelectMode}
        computePreference={computePreference}
        hardwareInfo={hardwareInfo}
        models={models}
        activeInferenceBackends={activeInferenceBackends}
        downloadProgressMap={downloadProgressMap}
        placeholderStyle={rules.placeholderStyle}
        redactionMode={rules.redactionMode}
        amountProportionalScale={rules.amountProportionalScale}
        amountScaleFactor={amountScaleFactor}
        amountScaleCustomFactor={rules.amountScaleCustomFactor}
        keepEntitySuffix={rules.keepEntitySuffix}
        linkAliasTokens={rules.linkAliasTokens}
        regionMergeAdjacent={rules.regionMergeAdjacent}
        regionMergeOrgSuffix={rules.regionMergeOrgSuffix}
        orgRuleEnabled={rules.org}
        customTags={customTags}
        autoAddModelTerms={autoAddModelTerms}
        appendGuardPrompt={appendGuardPrompt}
        autoOpenFolder={autoOpenFolder}
        exportDirInfo={exportDirInfo}
        exportStorageStats={exportStorageStats}
        cleaningOldBatches={cleaningOldBatches}
        themeMode={themeMode}
        dropEffectEnabled={dropEffectEnabled}
        dropEffectStyle={dropEffectStyle}
        dropEffectSoundEnabled={dropEffectSoundEnabled}
        appVersion={appVersion}
        autoCheckUpdates={autoCheckUpdates}
        updateStatus={updateStatus}
        installingUpdate={installingUpdate}
        onClose={() => setSettingsOpen(false)}
        onToggleStrictOffline={(enabled) => {
          setStrictOfflineMode(enabled);
          void persistSettings({ strictOfflineMode: enabled });
          if (enabled) {
            const activeIds = Object.values(downloadProgressMapRef.current)
              .filter(
                (p) =>
                  p.stage === "downloading" ||
                  p.stage === "verifying" ||
                  p.stage === "extracting"
              )
              .map((p) => p.modelId);
            setDownloadProgressMap({});
            if (activeIds.length > 0) {
              void Promise.allSettled(activeIds.map((id) => cancelModelDownloadApi(id)));
            }
          }
          showToast(enabled ? "已开启严格纯离线模式" : "已关闭严格纯离线模式");
        }}
        onOpenDisclaimer={() => {
          setSettingsOpen(false);
          setDisclaimerOpen(true);
        }}
        onToggleAutoCheckUpdates={(enabled) => {
          setAutoCheckUpdates(enabled);
          void persistSettings({ autoCheckUpdates: enabled });
          showToast(enabled ? "已开启启动时自动检测更新" : "已关闭启动时自动检测更新");
        }}
        onCheckForUpdate={handleCheckForUpdate}
        onInstallReadyUpdate={handleInstallReadyUpdate}
        onOpenReleaseNotes={(version) => void handleOpenReleaseNotes(version)}
        onSaveCustomModelSource={(url) => {
          const normalized = url && url.trim() ? url.trim().replace(/\/+$/, "") : null;
          setCustomModelSourceUrl(normalized);
          void persistSettings({ customModelSourceUrl: normalized });
          showToast(normalized ? "已保存自定义模型下载源" : "已重置为默认下载源");
        }}
        onRescanModels={async () => {
          await settingsSaveQueueRef.current;
          const [list, hw] = await Promise.all([
            rescanModelsApi(),
            getHardwareInfoApi(settingsRef.current.computePreference).catch(() => null),
          ]);
          if (hw) setHardwareInfo(hw);
          if (list && list.length > 0) {
            setModels(
              mergeModelsWithEnabled(
                list,
                settingsRef.current.enabledModelIds,
                settingsRef.current.modelSelectMode
              )
            );
          }
          showToast("已刷新本地离线模型目录");
        }}
        onToggleOfflineModel={(enabled) => {
          setOfflineModelEnabled(enabled);
          void persistSettings({ offlineModelEnabled: enabled });
        }}
        onChangeModelSelectMode={(mode) => {
          setModelSelectMode(mode);
          let nextEnabledIds = settingsRef.current.enabledModelIds;
          if (mode === "single") {
            let keptFirst = false;
            const nextModels = models.map((m) => {
              if (m.installed && m.enabled && !keptFirst) {
                keptFirst = true;
                return m;
              }
              return { ...m, enabled: false };
            });
            setModels(nextModels);
            nextEnabledIds = nextModels.filter((m) => m.installed && m.enabled).map((m) => m.id);
          }
          void persistSettings({ modelSelectMode: mode, enabledModelIds: nextEnabledIds });
        }}
        onChangeComputePreference={(pref) => {
          setComputePreference(pref);
          void persistSettings({ computePreference: pref });
          void getHardwareInfoApi(pref).then((hw) => setHardwareInfo(hw));
          showToast(
            pref === "auto"
              ? "已切换为自动加速（优先 GPU，不可用时回退 CPU）"
              : "已切换为仅 CPU 推理模式"
          );
        }}
        onToggleModelEnabled={(id) => {
          const target = models.find((m) => m.id === id);
          if (!target || !target.installed || !target.engineReady) return;
          const nextModels = models.map((m) => {
            if (!m.installed || !m.engineReady) return m;
            if (modelSelectMode === "single") {
              return { ...m, enabled: m.id === id };
            }
            return m.id === id ? { ...m, enabled: !m.enabled } : m;
          });
          setModels(nextModels);
          const nextEnabledIds = nextModels
            .filter((m) => m.installed && m.enabled && m.engineReady)
            .map((m) => m.id);
          void persistSettings({ enabledModelIds: nextEnabledIds });
        }}
        onDownloadModel={async (id) => {
          setDownloadProgressMap((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
          });
          try {
            await settingsSaveQueueRef.current;
            await downloadModelApi(id);
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (!msg.includes("已取消")) {
              setDownloadProgressMap((prev) => ({
                ...prev,
                [id]: prev[id]?.stage === "error"
                  ? prev[id]
                  : {
                      modelId: id,
                      downloadedBytes: prev[id]?.downloadedBytes ?? 0,
                      totalBytes: prev[id]?.totalBytes ?? null,
                      speedBytesPerSec: 0,
                      stage: "error",
                      error: msg,
                    },
              }));
              showToast(`模型下载失败：${msg}`);
            }
          }
        }}
        onCancelModelDownload={async (id) => {
          try {
            await cancelModelDownloadApi(id);
          } catch (e) {
            showToast(String(e));
          }
        }}
        onInstallModelOffline={async (id) => {
          const wasInstalled = models.find((m) => m.id === id)?.installed ?? false;
          try {
            const path = await importOfflineModelPackageApi(id);
            if (!path) return;
            const list = await listModelsApi();
            if (list && list.length > 0) {
              setModels(
                mergeModelsWithEnabled(
                  list,
                  settingsRef.current.enabledModelIds,
                  settingsRef.current.modelSelectMode
                )
              );
            }
            showToast(
              wasInstalled
                ? "已重新导入并替换模型包"
                : "安装完成，可按需勾选启用"
            );
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          }
        }}
        onUninstallModel={async (id) => {
          if (id === "astrlink") return;
          try {
            await uninstallModelApi(id);
            setDownloadProgressMap((prev) => {
              const next = { ...prev };
              delete next[id];
              return next;
            });
            const list = await listModelsApi();
            const nextEnabledIds = settingsRef.current.enabledModelIds.filter((eid) => eid !== id);
            if (list && list.length > 0) {
              setModels(
                mergeModelsWithEnabled(list, nextEnabledIds, settingsRef.current.modelSelectMode)
              );
            }
            void persistSettings({ enabledModelIds: nextEnabledIds });
            showToast("已卸载本地模型");
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          }
        }}
        onChangePlaceholderStyle={(style) => {
          setRules((prev) => {
            const next = { ...prev, placeholderStyle: style };
            void persistSettings({ rules: next });
            return next;
          });
        }}
        onChangeRedactionMode={(mode) => {
          setRules((prev) => {
            const next = { ...prev, redactionMode: mode };
            void persistSettings({ rules: next });
            return next;
          });
          showToast(
            mode === "synthetic"
              ? "已切换为「仿真替换（可逆）」模式"
              : mode === "mask"
              ? "已切换为「不可逆掩码（对外披露）」模式"
              : "已切换为「占位符」模式"
          );
        }}
        onToggleAmountProportionalScale={(enabled) => {
          setRules((prev) => {
            const next = { ...prev, amountProportionalScale: enabled };
            void persistSettings({ rules: next });
            return next;
          });
        }}
        onChangeAmountScaleCustomFactor={(fixed) => {
          setRules((prev) => {
            const next = { ...prev, amountScaleCustomFactor: fixed };
            void persistSettings({ rules: next });
            return next;
          });
          showToast(
            fixed !== null
              ? `已设置金额缩放倍率（×${(fixed / 10000).toFixed(4).replace(/\.?0+$/, "")}）`
              : "已恢复自动倍率"
          );
        }}
        onRerollAmountScaleFactor={() => {
          setRules((prev) => {
            const next = {
              ...prev,
              amountScaleCustomFactor: null,
              amountScaleSeedOffset: ((prev.amountScaleSeedOffset ?? 0) + 1) % 16,
            };
            void persistSettings({ rules: next });
            return next;
          });
        }}
        onToggleKeepEntitySuffix={(enabled) => {
          setRules((prev) => {
            const next = { ...prev, keepEntitySuffix: enabled };
            void persistSettings({ rules: next });
            return next;
          });
          showToast(
            enabled
              ? "已开启保留前后缀（仿真模式保留通用前后缀，占位符保留类型后缀，仍支持 100% 无损还原）"
              : "已关闭保留前后缀（切为强隐匿模式：占位符纯编号，仿真替换隐藏机构与职务特征）"
          );
        }}
        onToggleLinkAliasTokens={(enabled) => {
          setRules((prev) => {
            const next = { ...prev, linkAliasTokens: enabled };
            void persistSettings({ rules: next });
            return next;
          });
          showToast(
            enabled
              ? "已开启词库别名组关联编号（同组全称/简称共享主编号）"
              : "已关闭词库别名组关联编号（各自独立递增编号）"
          );
        }}
        onToggleRegionMergeAdjacent={(enabled) => {
          setRules((prev) => {
            const next = { ...prev, regionMergeAdjacent: enabled };
            void persistSettings({ rules: next });
            return next;
          });
          showToast(
            enabled
              ? "已开启连续多级地域名合并（如「青松县晨曦镇」合为一个标记）"
              : "已关闭连续多级地域名合并（按行政层级独立编号）"
          );
        }}
        onToggleRegionMergeOrgSuffix={(enabled) => {
          setRules((prev) => {
            const next = { ...prev, regionMergeOrgSuffix: enabled };
            void persistSettings({ rules: next });
            return next;
          });
          showToast(
            enabled
              ? "已开启党政与公共机构整词识别（如「中共明湖市委宣传部」「明湖市人民政府」整词脱敏为单位标记）"
              : "已关闭党政与公共机构整词识别（保留机关后缀明文，便于外部 AI 识别机构角色）"
          );
        }}
        onChangeCustomTags={(next) => {
          setCustomTags(next);
          void persistSettings({ customTags: next });
        }}
        onToggleAutoAddModelTerms={(enabled) => {
          setAutoAddModelTerms(enabled);
          void persistSettings({ autoAddModelTerms: enabled });
        }}
        onToggleAppendGuard={(enabled) => {
          setAppendGuardPrompt(enabled);
          void persistSettings({ appendGuardPrompt: enabled });
        }}
        onToggleAutoOpenFolder={(enabled) => {
          setAutoOpenFolder(enabled);
          void persistSettings({ autoOpenFolder: enabled });
        }}
        globalShortcutEnabled={globalShortcutEnabled}
        globalShortcut={globalShortcut}
        onToggleGlobalShortcut={(enabled) => {
          setGlobalShortcutEnabled(enabled);
          void persistSettings({ globalShortcutEnabled: enabled });
          showToast(enabled ? "已开启全局快捷键唤起剪贴板速脱" : "已关闭全局快捷键");
        }}
        onOpenExportDir={async () => {
          try {
            const dir = await openExportDirApi();
            showToast(`已打开导出目录：${dir}`);
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          }
        }}
        onChangeExportDir={async () => {
          try {
            const picked = await pickExportDirApi(exportDirInfo.effectiveDir);
            if (!picked) return;
            setCustomExportDir(picked);
            await persistSettings({ customExportDir: picked });
            const info = await getExportDirInfoApi();
            setExportDirInfo(info);
            void getExportStorageStatsApi(30).then(setExportStorageStats).catch(() => undefined);
            showToast(`已更新默认导出目录：${info.effectiveDir}`);
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          }
        }}
        onResetExportDir={async () => {
          try {
            setCustomExportDir(null);
            await persistSettings({ customExportDir: null });
            const info = await getExportDirInfoApi();
            setExportDirInfo(info);
            void getExportStorageStatsApi(30).then(setExportStorageStats).catch(() => undefined);
            showToast(`已恢复默认导出目录：${info.effectiveDir}`);
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          }
        }}
        onCleanupOldBatches={async () => {
          setCleaningOldBatches(true);
          try {
            const res = await cleanupOldTaskBatchesApi(30);
            const nextStats = await getExportStorageStatsApi(30).catch(() => null);
            if (nextStats) setExportStorageStats(nextStats);
            if (res.movedCount > 0) {
              const sizeLabel =
                res.freedBytes >= 1024 * 1024
                  ? `${(res.freedBytes / (1024 * 1024)).toFixed(1)} MB`
                  : `${Math.max(1, Math.round(res.freedBytes / 1024))} KB`;
              showToast(
                `已将 ${res.movedCount} 个旧任务文件夹移入回收站（释放 ${sizeLabel}）`
              );
            } else if (res.failedCount > 0) {
              showToast(`有 ${res.failedCount} 个旧任务文件夹移入回收站失败，请检查文件是否正被占用`);
            } else {
              showToast("当前没有超过 30 天的旧任务文件夹");
            }
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          } finally {
            setCleaningOldBatches(false);
          }
        }}
        onChangeThemeMode={(mode) => {
          setThemeMode(mode);
          void persistSettings({ themeMode: mode });
        }}
        onToggleDropEffectEnabled={(enabled) => {
          setDropEffectEnabled(enabled);
          void persistSettings({ dropEffectEnabled: enabled });
        }}
        onChangeDropEffectStyle={(style) => {
          setDropEffectStyle(style);
          void persistSettings({ dropEffectStyle: style });
        }}
        onToggleDropEffectSound={(enabled) => {
          setDropEffectSoundEnabled(enabled);
          void persistSettings({ dropEffectSoundEnabled: enabled });
        }}
        onOpenModelsDir={async () => {
          const dir = await openModelsDirApi();
          showToast(`已打开模型目录：${dir}`);
        }}
        onOpenOfflineModelsPage={async () => {
          try {
            await openOfflineModelsPageApi();
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          }
        }}
        onCopyOfflineModelsUrl={async () => {
          try {
            await writeClipboardTextApi(OFFLINE_MODELS_PAGE_URL);
            showToast("已复制离线模型下载页链接");
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          }
        }}
        onExportDepartmentToml={async () => {
          const path = await exportDepartmentTomlApi({
            whitelist,
            dictRaw,
            autoDictTerms: Array.from(autoDictTerms),
            filename: "自定义词库.toml",
            defaultDir: exportDirInfo.sharedDir,
            autoOpenFolder,
          });
          if (!path) return;
          showToast(`已导出自定义词库（副本发完可随时删除，不影响本机词库）：${path}`);
        }}
        mappingHistoryStorage={mappingHistoryStorage}
        postExportAuditEnabled={postExportAuditEnabled}
        legacyImportPromptMode={legacyImportPromptMode}
        mappingHistoryStats={mappingHistoryStats}
        onChangeMappingHistoryStorage={(mode) => {
          setMappingHistoryStorage(mode);
          void persistSettings({ mappingHistoryStorage: mode }).then(() =>
            Promise.all([getMappingHistoryStatsApi(), getSecurityStatusApi()])
              .then(([hist, sec]) => {
                setMappingHistoryStats(hist);
                setSecurityStatus(sec);
              })
              .catch(() => undefined)
          );
          showToast(
            mode === "memory_only"
              ? "已切换为纯内存零落盘模式，并清除本地历史文件"
              : "已开启剪贴板历史本地 AES-256-GCM 加密留存（0 明文）"
          );
        }}
        onTogglePostExportAudit={(enabled) => {
          setPostExportAuditEnabled(enabled);
          void persistSettings({ postExportAuditEnabled: enabled });
          showToast(
            enabled ? "已开启导出后零残留反向自检" : "已关闭导出后自动自检"
          );
        }}
        onChangeLegacyImportPromptMode={(mode) => {
          setLegacyImportPromptMode(mode);
          void persistSettings({ legacyImportPromptMode: mode });
          showToast(
            mode === "ask_on_degraded"
              ? "已设为：排版可能有变化时提醒"
              : mode === "always_ask"
              ? "已设为：每次都提醒"
              : "已设为：不提醒"
          );
        }}
        onClearMappingHistory={async () => {
          const stats = await clearMappingHistoryApi();
          setMappingHistoryStats(stats);
          void getSecurityStatusApi().then(setSecurityStatus).catch(() => undefined);
          showToast("已彻底清空内存与本地加密映射历史");
        }}
      />

      <LegacyImportSheet
        open={pendingLegacyImport !== null}
        workspace={pendingLegacyImport?.workspace ?? "redact"}
        confirmItems={pendingLegacyImport?.confirmItems ?? []}
        blockedItems={pendingLegacyImport?.blockedItems ?? []}
        immediateCount={pendingLegacyImport?.immediateCount ?? 0}
        converterCap={legacyConverterCap}
        convertingProgress={legacyConvertProgress}
        onOpenSourceFile={(item) => {
          if (item.sourcePath) {
            void handleOpenSourceDocument(item.sourcePath, item.ext);
          }
          if (
            pendingLegacyImport &&
            pendingLegacyImport.confirmItems.length + pendingLegacyImport.blockedItems.length <= 1 &&
            pendingLegacyImport.confirmItems.length > 0
          ) {
            setPendingLegacyImport(null);
          }
        }}
        onRevealSourceFile={(item) => {
          if (item.sourcePath) {
            void handleRevealSourceDocument(item.sourcePath);
          }
        }}
        onCancelBatchConvert={() => {
          void cancelLegacyConvertApi();
        }}
        onBatchConvertCopies={(items, saveCopiesToSourceSubfolder) => {
          if (!pendingLegacyImport) return;
          const workspace = pendingLegacyImport.workspace;
          const paths = items
            .map((i) => i.sourcePath)
            .filter((p): p is string => Boolean(p));
          if (paths.length === 0) return;
          setLegacyConvertProgress({
            current: 1,
            total: paths.length,
            fileName: items[0]?.name ?? "",
            done: false,
          });
          void batchConvertLegacyApi(paths, saveCopiesToSourceSubfolder)
            .then((res) => {
              setLegacyConvertProgress(null);
              if (res.loadedFiles.length > 0) {
                if (workspace === "restore") {
                  commitFilesToRestoreQueue(res.loadedFiles);
                } else {
                  commitFilesToRedactQueue(res.loadedFiles);
                }
              }
              if (res.cancelled) {
                showToast(
                  res.loadedFiles.length > 0
                    ? `已取消转换，先前完成的 ${res.loadedFiles.length} 份副本已导入`
                    : "已取消转换",
                  { durationMs: 4000 }
                );
                if (res.loadedFiles.length > 0) setPendingLegacyImport(null);
                return;
              }
              if (res.failedFiles.length > 0 && res.loadedFiles.length === 0) {
                showToast(`转换失败：${res.failedFiles[0].reason}`, { durationMs: 6000 });
                void probeLegacyConvertersApi()
                  .then(setLegacyConverterCap)
                  .catch(() => undefined);
                return;
              }
              setPendingLegacyImport(null);
              const parts: string[] = [];
              if (res.loadedFiles.length > 0) {
                parts.push(
                  saveCopiesToSourceSubfolder
                    ? `已转成新格式副本并导入 ${res.loadedFiles.length} 份（副本已保存在原文件夹的「已转新格式」）`
                    : `已转成新格式副本并导入 ${res.loadedFiles.length} 份`
                );
              }
              if (res.failedFiles.length > 0) {
                parts.push(`另有 ${res.failedFiles.length} 份未能转换，请手动另存`);
              }
              if (parts.length > 0) {
                showToast(parts.join("；"), { durationMs: 5500 });
              }
            })
            .catch((err) => {
              setLegacyConvertProgress(null);
              showToast(`转换失败：${err instanceof Error ? err.message : String(err)}`, {
                durationMs: 5500,
              });
            });
        }}
        onConfirmContinue={(rememberNoPrompt) => {
          if (!pendingLegacyImport) return;
          const { workspace, confirmItems } = pendingLegacyImport;
          const filesToCommit = confirmItems
            .map((i) => i.loadedFile)
            .filter((f): f is LoadedFile => Boolean(f));
          if (rememberNoPrompt) {
            setLegacyImportPromptMode("never");
            void persistSettings({ legacyImportPromptMode: "never" });
          }
          if (workspace === "restore") {
            commitFilesToRestoreQueue(filesToCommit);
          } else {
            commitFilesToRedactQueue(filesToCommit);
          }
          setPendingLegacyImport(null);
          showToast(
            rememberNoPrompt
              ? `已导入 ${filesToCommit.length} 份，以后不再提醒，可在偏好设置里改`
              : `已导入 ${filesToCommit.length} 份老版文件`,
            { durationMs: 4500 }
          );
        }}
        onCancel={() => setPendingLegacyImport(null)}
      />

      <ExportAuditModal
        open={auditModalOpen}
        audit={lastExportAudit}
        batchDir={lastExportBatchDir}
        onClose={() => setAuditModalOpen(false)}
        onExportReport={async () => {
          if (!lastExportAudit) return;
          try {
            const path = await exportAuditReportApi(
              lastExportAudit,
              lastExportBatchDir ?? undefined,
              autoOpenFolder
            );
            showToast(`已导出零残留自检凭证：${path}`);
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          }
        }}
        onOpenBatchDir={async () => {
          try {
            const dir = await openRedactedDirApi();
            showToast(`已打开导出目录：${dir}`);
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          }
        }}
      />

      <PassphraseSheet
        open={passphraseMode !== null}
        mode={passphraseMode ?? "export"}
        targetWmap={pendingWmapTarget}
        onClose={() => {
          setPassphraseMode(null);
          setPendingWmapTarget(null);
        }}
        onConfirm={handlePassphraseConfirm}
      />

      <ExportSheet
        open={exportOpen}
        docs={docs}
        resultsMap={resultsMap}
        reviewedTerms={reviewedTerms}
        onReviewDoc={(id) => {
          setExportOpen(false);
          setActiveDocId(id);
          setReviewSignal((n) => n + 1);
        }}
        scrubOfficeMetadata={scrubOfficeMetadata}
        redactExportFilename={redactExportFilename}
        redactionMode={rules.redactionMode}
        metadataSummaries={metadataSummaries}
        exporting={exportingRedacted}
        exportCancelling={exportCancelling}
        exportProgress={exportProgress}
        exportStageNote={exportStageNote}
        sessionPassphrase={sessionWmapPassphrase}
        onClearSessionPassphrase={() => {
          sessionPassphraseRef.current = null;
          setSessionWmapPassphrase("");
        }}
        onCancelExport={handleCancelExport}
        onToggleScrubOfficeMetadata={(checked) => {
          setScrubOfficeMetadata(checked);
          void persistSettings({ scrubOfficeMetadata: checked });
        }}
        onToggleRedactExportFilename={(checked) => {
          setRedactExportFilename(checked);
          void persistSettings({ redactExportFilename: checked });
        }}
        onClose={() => setExportOpen(false)}
        onConfirmExport={handleConfirmBatchExport}
        onGoToRestoreDemo={() => {
          setExportOpen(false);
          buildRestoreDemoFromSelected();
          setTab("restore");
        }}
      />

      <QuickClipboardSheet
        open={quickClipOpen}
        mode={quickClipMode}
        inputText={quickClipInput}
        redactResult={quickClipRedactResult}
        restoreResult={quickClipRestoreResult}
        reviewedTerms={reviewedTerms}
        onRedactSuspect={handleQuickSessionRedactTerm}
        cachedMappingCount={mergedQuickMappings.length}
        shortcutLabel={
          navigator.userAgent.toLowerCase().includes("windows")
            ? globalShortcut
            : globalShortcut.replace("Alt+", "Option+")
        }
        onChangeMode={setQuickClipMode}
        onChangeInput={setQuickClipInput}
        onReadClipboard={() => {
          void readClipboardTextApi().then((t) => {
            setQuickClipInput(t);
            showToast(t ? "已重新读取系统剪贴板" : "当前剪贴板为空，可直接粘贴文本");
          });
        }}
        onWriteBack={() => void handleQuickClipboardWriteBack()}
        onClose={() => setQuickClipOpen(false)}
      />

      <DiscoverSheet
        open={discoverOpen}
        terms={discoveredTerms}
        onClose={() => setDiscoverOpen(false)}
        onConfirmAdd={(selected) => {
          const eligible = selected.filter((t) => !isEphemeralAmountOrDateTerm(t));
          if (eligible.length > 0) {
            const lines = eligible.map((t) => `${t.text} => ${CATEGORY_CODE[t.category]}`);
            const nextRaw = dictRawRef.current
              ? `${lines.join("\n")}\n${dictRawRef.current}`
              : lines.join("\n");
            applyDictRawChange(nextRaw);
            showToast(`已收纳 ${eligible.length} 个词到必脱词库`);
          }
          setDiscoverOpen(false);
        }}
      />

      <DisclaimerSheet
        open={disclaimerGateOpen || disclaimerOpen}
        mode={disclaimerGateOpen ? "gate" : "view"}
        onClose={() => {
          setDisclaimerOpen(false);
        }}
        onAccept={handleDisclaimerAccepted}
        onDisagree={handleDisclaimerDisagree}
      />

      <ContactSheet
        open={contactOpen}
        onOpenWebsite={() => openWebsiteApi().catch((e) => showToast(String(e)))}
        onClose={() => setContactOpen(false)}
      />

      <FeedbackModal
        open={feedbackOpen}
        siteId="redaction"
        appVersion={appVersion}
        initialScreenshots={EMPTY_FEEDBACK_SCREENSHOTS}
        meta={{
          tab,
          docsCount: docs.length,
          restoreDocsCount: restoreDocs.length,
          ...(summarizeLegacyDiagnosticsForFeedback(docs, restoreDocs)
            ? { legacyConversion: summarizeLegacyDiagnosticsForFeedback(docs, restoreDocs) }
            : {}),
        }}
        strictOfflineMode={strictOfflineMode}
        onSubmit={handleSubmitFeedback}
        onRegisterNativeDrop={handleRegisterFeedbackNativeDrop}
        onOpenSecuritySettings={() => {
          setFeedbackOpen(false);
          setSettingsTab("security");
          setSettingsOpen(true);
        }}
        onClose={() => setFeedbackOpen(false)}
        onSubmitted={(id, savedContact) =>
          showToast(
            `${id ? `感谢反馈！已收到（编号 #${id}）` : "感谢反馈，我们已收到！"}${
              savedContact ? "，联系方式已记住，下次无需重复填写" : ""
            }`
          )
        }
      />

      <OnboardingTour
        open={onboardingOpen && !disclaimerGateOpen}
        steps={activeOnboardingSteps}
        stepIndex={onboardingStep}
        onStepChange={(next) => applyOnboardingStep(activeOnboardingSteps, next)}
        onComplete={finishOnboardingTour}
        onSkip={finishOnboardingTour}
        onOpenWalkthrough={() => {
          finishOnboardingTour();
          setWalkthroughOpen(true);
        }}
      />

      <WalkthroughModal
        open={walkthroughOpen}
        onClose={() => setWalkthroughOpen(false)}
      />

      <ProfileModal
        mode={profileModalMode}
        activeProfile={activeProfileSummary}
        onClose={() => setProfileModalMode(null)}
        onCreate={handleCreateProfile}
        onRename={handleRenameProfile}
        onDelete={handleDeleteProfile}
        onExportJson={handleExportProfileJson}
        onImportJson={handleImportProfileJson}
      />

      <ShortcutCheatSheetModal
        open={shortcutSheetOpen}
        isMac={!IS_WIN_UI}
        globalShortcutEnabled={globalShortcutEnabled}
        globalShortcut={globalShortcut}
        onClose={() => setShortcutSheetOpen(false)}
      />
    </div>
  );
};
