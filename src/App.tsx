import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  bracketsForStyle,
  cancelModelDownloadApi,
  checkForUpdateApi,
  DEFAULT_APP_SETTINGS,
  downloadModelApi,
  exitAppApi,
  exportDepartmentTomlApi,
  exportRedactedApi,
  exportRestoredApi,
  exportWmapApi,
  getAppVersionApi,
  getExportDirInfoApi,
  getHardwareInfoApi,
  getSettingsApi,
  getUpdateStatusApi,
  importDepartmentTomlApi,
  importOfflineModelPackageApi,
  importWmapApi,
  installReadyUpdateApi,
  listenAppUpdateStatus,
  listenModelDownloadProgress,
  listModelsApi,
  loadDictionaryProfileApi,
  mergeImportedDepartmentConfig,
  openExportDirApi,
  openModelsDirApi,
  pickAndLoadDocuments,
  pickExportDirApi,
  redactBatchApi,
  rescanModelsApi,
  restoreBatchApi,
  saveDictionaryProfileApi,
  saveSettingsApi,
  uninstallModelApi,
} from "./api";
import { DictView } from "./components/DictView";
import {
  ContactSheet,
  DisclaimerSheet,
  DiscoverSheet,
  ExportSheet,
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
  ActiveModelBackendInfo,
  AppSettings,
  AppTab,
  CATEGORY_CODE,
  ComputePreference,
  DiscoveredTerm,
  DocRedactionResult,
  DocRestoreResult,
  ExportDirInfo,
  HardwareAccelerationInfo,
  MappingEntry,
  ModelDownloadProgress,
  ModelSelectMode,
  OfflineModelInfo,
  QueueDoc,
  RestoreDoc,
  RuleConfig,
  UpdateStatus,
} from "./types";

const SECRET_RE = /(绝密|机密|秘密|内部资料|工作秘密)/;
export const CURRENT_DISCLAIMER_VERSION = 1;

const ONBOARDING_STEPS: TourStep[] = [
  {
    id: "import",
    targetSelector: '[data-tour="import"]',
    title: "导入待脱敏文档",
    description:
      "将 Word、Excel、PDF、Markdown 或纯文本直接拖入此处，也可点击右上角「添加文档」批量导入待处理文件。",
    preferredPlacement: "right",
  },
  {
    id: "rules-model",
    targetSelector: '[data-tour="rules-model"]',
    title: "脱敏规则与离线模型",
    description:
      "按需勾选人名单位、证件联系、金额文号或技术内网规则；点击右侧入口可管理本机离线模型与加速策略，全程离线运行。",
    preferredPlacement: "bottom",
  },
  {
    id: "preview",
    targetSelector: '[data-tour="preview"]',
    title: "脱敏预览与逐项核对",
    description:
      "右侧实时展示脱敏结果。点击任意高亮占位符可核对原文，并一键「加入白名单」或「存为词库」，外发前务必人工复核。",
    preferredPlacement: "left",
  },
  {
    id: "export",
    targetSelector: '[data-tour="export"]',
    title: "批量脱敏导出与复制",
    description:
      "勾选文档后点击「批量脱敏导出」可保留原格式批量输出；也可在右侧点击「复制当前份」，自动附带防改写提示发给外部 AI。",
    preferredPlacement: "right",
  },
  {
    id: "nav-tabs",
    targetSelector: '[data-tour="nav-tabs"]',
    title: "批量还原与词库管理",
    description:
      "外部 AI 润色完成后切到「批量还原」一键无损还原并拦截残留；在「词库与白名单」中可沉淀单位词库，随时可点右上角「引导」重看。",
    preferredPlacement: "bottom",
  },
];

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
  const [docs, setDocs] = useState<QueueDoc[]>(INITIAL_DOCS);
  const [activeDocId, setActiveDocId] = useState<string | null>(INITIAL_DOCS[0].id);

  const [rules, setRules] = useState<RuleConfig>({
    orgPerson: true,
    contact: true,
    amount: true,
    tech: true,
    sharedMapping: true,
    placeholderStyle: "hex",
    keepAmountUnit: true,
  });

  const [whitelist, setWhitelist] = useState<string[]>(DEFAULT_WHITELIST);
  const [dictRaw, setDictRaw] = useState<string>(DEFAULT_DICT_RAW);
  const [autoDictTerms, setAutoDictTerms] = useState<Set<string>>(() => new Set());
  const [autoAddModelTerms, setAutoAddModelTerms] = useState(false);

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
  const [exportDirInfo, setExportDirInfo] = useState<ExportDirInfo>({
    defaultDir: "~/Documents/悟鸣文档脱敏专家/导出",
    effectiveDir: "~/Documents/悟鸣文档脱敏专家/导出",
    isCustom: false,
  });
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [autoCheckUpdates, setAutoCheckUpdates] = useState<boolean>(
    DEFAULT_APP_SETTINGS.autoCheckUpdates
  );
  const [appVersion, setAppVersion] = useState<string>("0.2.4");
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ kind: "idle" });
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState<boolean>(false);
  const [installingUpdate, setInstallingUpdate] = useState<boolean>(false);
  const lastReadyVersionRef = useRef<string | null>(null);
  const [hardwareInfo, setHardwareInfo] = useState<HardwareAccelerationInfo | null>(null);
  const [models, setModels] = useState<OfflineModelInfo[]>(DEFAULT_MODELS);
  const [downloadProgressMap, setDownloadProgressMap] = useState<
    Record<string, ModelDownloadProgress>
  >({});

  const settingsRef = useRef<AppSettings>(DEFAULT_APP_SETTINGS);
  const settingsSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const dictRawRef = useRef<string>(DEFAULT_DICT_RAW);
  const whitelistRef = useRef<string[]>(DEFAULT_WHITELIST);
  const dictSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const dictDebounceTimerRef = useRef<number | null>(null);
  const downloadProgressMapRef = useRef<Record<string, ModelDownloadProgress>>({});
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
      onboardingCompleted,
      autoOpenFolder,
      customExportDir,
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
    autoOpenFolder,
    customExportDir,
  ]);

  const [appendGuardPrompt, setAppendGuardPrompt] = useState(true);
  const [highlightRestored, setHighlightRestored] = useState(true);
  const [burnOnClose, setBurnOnClose] = useState(true);

  const [resultsMap, setResultsMap] = useState<Record<string, DocRedactionResult>>({});
  const [globalMappings, setGlobalMappings] = useState<MappingEntry[]>([]);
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

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"models" | "rules" | "security">("models");
  const [exportOpen, setExportOpen] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [disclaimerOpen, setDisclaimerOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingStep, setOnboardingStep] = useState(0);
  const [trustOpen, setTrustOpen] = useState(false);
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

  const persistDictionaryImmediate = useCallback(
    (nextDictRaw: string, nextWhitelist: string[]): Promise<void> => {
      if (dictDebounceTimerRef.current !== null) {
        window.clearTimeout(dictDebounceTimerRef.current);
        dictDebounceTimerRef.current = null;
      }
      dictRawRef.current = nextDictRaw;
      whitelistRef.current = nextWhitelist;
      const queued = dictSaveQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          try {
            await saveDictionaryProfileApi({
              version: 1,
              dictRaw: nextDictRaw,
              whitelist: nextWhitelist,
            });
          } catch (e) {
            showToast(`保存本机词库配置失败：${String(e)}`);
          }
        });
      dictSaveQueueRef.current = queued;
      return queued;
    },
    [showToast]
  );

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

  useEffect(() => {
    return () => {
      if (dictDebounceTimerRef.current !== null) {
        window.clearTimeout(dictDebounceTimerRef.current);
        dictDebounceTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), toast.durationMs ?? 2200);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Detect Windows vs macOS styling tokens once on mount, and load persisted settings + models.
  useEffect(() => {
    const isWin = navigator.userAgent.toLowerCase().includes("windows");
    document.body.setAttribute("data-os", isWin ? "win" : "mac");

    let cancelled = false;
    let silentCheckTimer: number | null = null;
    Promise.allSettled([
      getSettingsApi(),
      listModelsApi(),
      loadDictionaryProfileApi(),
      getAppVersionApi().catch(() => "0.2.4"),
      getUpdateStatusApi().catch((): UpdateStatus => ({ kind: "idle" })),
      getExportDirInfoApi().catch(
        (): ExportDirInfo => ({
          defaultDir: "~/Documents/悟鸣文档脱敏专家/导出",
          effectiveDir: "~/Documents/悟鸣文档脱敏专家/导出",
          isCustom: false,
        })
      ),
    ])
      .then(([settingsRes, modelsRes, dictRes, versionRes, updateRes, exportDirRes]) => {
        if (cancelled) return;
        const loadedSettings =
          settingsRes.status === "fulfilled" ? settingsRes.value : DEFAULT_APP_SETTINGS;
        const loadedVersion =
          versionRes.status === "fulfilled" ? versionRes.value : "0.2.4";
        const initialUpdateStatus: UpdateStatus =
          updateRes.status === "fulfilled" ? updateRes.value : { kind: "idle" };

        setStrictOfflineMode(loadedSettings.strictOfflineMode);
        setCustomModelSourceUrl(loadedSettings.customModelSourceUrl);
        setOfflineModelEnabled(loadedSettings.offlineModelEnabled);
        setModelSelectMode(loadedSettings.modelSelectMode);
        setComputePreference(loadedSettings.computePreference);
        setAutoCheckUpdates(loadedSettings.autoCheckUpdates);
        setAcceptedDisclaimerVersion(loadedSettings.acceptedDisclaimerVersion);
        setOnboardingCompleted(loadedSettings.onboardingCompleted);
        setAutoOpenFolder(loadedSettings.autoOpenFolder);
        setCustomExportDir(loadedSettings.customExportDir);
        if (exportDirRes.status === "fulfilled") {
          setExportDirInfo(exportDirRes.value);
        }
        setAppVersion(loadedVersion);
        setUpdateStatus(initialUpdateStatus);
        if (initialUpdateStatus.kind === "ready_to_install") {
          lastReadyVersionRef.current = initialUpdateStatus.version;
        }
        settingsRef.current = loadedSettings;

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

        if (dictRes.status === "fulfilled" && dictRes.value.exists) {
          dictRawRef.current = dictRes.value.dictRaw;
          whitelistRef.current = dictRes.value.whitelist;
          setDictRaw(dictRes.value.dictRaw);
          setWhitelist(dictRes.value.whitelist);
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

  // Re-run redaction whenever inputs, dictionary, whitelist, rules, or model state change.
  useEffect(() => {
    if (docs.length === 0) {
      setResultsMap({});
      setDiscoveredTerms([]);
      setActiveInferenceBackends([]);
      setModelWarnings([]);
      return;
    }
    let cancelled = false;
    redactBatchApi({
      docs: docs.map((d) => ({ id: d.id, name: d.name, content: d.content })),
      whitelist,
      dictRaw,
      autoDictTerms: Array.from(autoDictTerms),
      rules,
      offlineModelEnabled: hasEnabledModel,
      enabledModelIds,
      computePreference,
    }).then((out) => {
      if (cancelled) return;
      const map: Record<string, DocRedactionResult> = {};
      for (const r of out.results) {
        map[r.docId] = r;
      }
      setResultsMap(map);
      setGlobalMappings(out.globalMappings);
      setDiscoveredTerms(out.discoveredTerms);
      setActiveInferenceBackends(out.activeInferenceBackends ?? []);
      setModelWarnings(out.modelWarnings ?? []);

      if (autoAddModelTerms && out.discoveredTerms.length > 0) {
        const linesToAdd = out.discoveredTerms.map(
          (t) => `${t.text} => ${CATEGORY_CODE[t.category]}`
        );
        setAutoDictTerms((prev) => {
          const next = new Set(prev);
          out.discoveredTerms.forEach((t) => next.add(t.text));
          return next;
        });
        const nextRaw = dictRawRef.current
          ? `${linesToAdd.join("\n")}\n${dictRawRef.current}`
          : linesToAdd.join("\n");
        applyDictRawChange(nextRaw);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    docs,
    whitelist,
    dictRaw,
    autoDictTerms,
    rules,
    hasEnabledModel,
    enabledModelsSignature,
    computePreference,
    autoAddModelTerms,
    applyDictRawChange,
  ]);

  // Re-run restore whenever restoreDocs or globalMappings change.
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
        mappings: globalMappings,
        fuzzyConfirmed: d.fuzzyConfirmed,
      }))
    ).then((resList) => {
      if (cancelled) return;
      const map: Record<string, DocRestoreResult> = {};
      for (const r of resList) {
        map[r.docId] = r;
      }
      setRestoreResultsMap(map);
    });
    return () => {
      cancelled = true;
    };
  }, [restoreDocs, globalMappings]);

  const buildRestoreDemoFromSelected = useCallback(() => {
    const selectedDocs = docs.filter((d) => d.selected);
    const [lb, rb] = bracketsForStyle(rules.placeholderStyle);
    const firstTokenRe = new RegExp(`\\${lb}([^\\${rb}]+)\\${rb}`);

    const built: RestoreDoc[] = selectedDocs.map((d, idx) => {
      const base = resultsMap[d.id]?.redactedText ?? d.content;
      const aiText = idx === 0 ? base.replace(firstTokenRe, "[$1]") : base;
      return {
        id: `r_${d.id}`,
        name: d.name.replace(/(\.[^.]+)$/, "_AI润色$1"),
        ext: d.ext,
        sourcePath: d.sourcePath,
        aiText,
        fuzzyConfirmed: false,
      };
    });
    setRestoreDocs(built);
    setActiveRestoreId(built[0]?.id ?? null);
  }, [docs, resultsMap, rules.placeholderStyle]);

  const handleSwitchTab = (next: AppTab) => {
    setTab(next);
    if (next === "restore" && restoreDocs.length === 0 && docs.some((d) => d.selected)) {
      buildRestoreDemoFromSelected();
    }
  };

  const handleAddFiles = async () => {
    const loaded = await pickAndLoadDocuments();
    if (loaded.length === 0) return;
    const added: QueueDoc[] = [];
    for (const item of loaded) {
      if (item.err) {
        showToast(item.err);
      } else if (item.ok) {
        const hasSecret = SECRET_RE.test(item.ok.content);
        added.push({
          id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: item.ok.name,
          ext: item.ok.ext,
          sourcePath: item.ok.path,
          selected: !hasSecret,
          content: item.ok.content,
          warning: item.ok.warning ?? undefined,
        });
        if (item.ok.warning) showToast(item.ok.warning);
      }
    }
    if (added.length > 0) {
      clearUndoSnapshotRef.current = null;
      setDocs((prev) => [...added, ...prev]);
      setActiveDocId(added[0].id);
      showToast(`已导入 ${added.length} 份文档`);
    }
  };

  const handleDropBrowserFiles = async (fileList: FileList) => {
    const added: QueueDoc[] = [];
    for (const file of Array.from(fileList)) {
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "txt";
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
    if (added.length > 0) {
      clearUndoSnapshotRef.current = null;
      setDocs((prev) => [...added, ...prev]);
      setActiveDocId(added[0].id);
      showToast(`已添加 ${added.length} 份文档`);
    }
  };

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

  const handleCopyRedacted = async () => {
    const activeRes = activeDocId ? resultsMap[activeDocId] : undefined;
    if (!activeRes) return;
    const [lb, rb] = bracketsForStyle(rules.placeholderStyle);
    const guard = appendGuardPrompt
      ? `\n\n注：请原样保留文中所有${lb}...${rb}标记，不要修改或删除。`
      : "";
    await navigator.clipboard.writeText(activeRes.redactedText + guard);
    showToast(appendGuardPrompt ? "已复制脱敏文本（附带防改写提示）" : "已复制脱敏文本");
  };

  const handleCopyOriginal = async () => {
    const active = docs.find((d) => d.id === activeDocId);
    if (!active) return;
    await navigator.clipboard.writeText(active.content);
    showToast("已复制当前文档原文");
  };

  const handleConfirmBatchExport = async (alsoWmap: boolean, passphrase: string) => {
    const selected = docs.filter((d) => d.selected);
    try {
      const summary = await exportRedactedApi({
        items: selected.map((d) => ({
          name: d.name,
          ext: d.ext,
          sourcePath: d.sourcePath,
          redactedText: resultsMap[d.id]?.redactedText ?? d.content,
        })),
        mappings: globalMappings,
        autoOpenFolder,
      });
      if (alsoWmap && passphrase) {
        await exportWmapApi(globalMappings, passphrase, false);
      }
      setExportOpen(false);
      showToast(`已导出 ${summary.exportedPaths.length} 份脱敏文档至 ${summary.outputDir}`, {
        actionLabel: "清空队列",
        onAction: handleClearQueue,
        durationMs: 5000,
      });
    } catch (e) {
      showToast(String(e));
    }
  };

  const handleExportWmapInteractive = async () => {
    const pass = window.prompt("请设置 .wmap 还原钥匙口令（AES-256-GCM 本地加密）：");
    if (!pass || !pass.trim()) return;
    try {
      const path = await exportWmapApi(globalMappings, pass.trim(), autoOpenFolder);
      showToast(`已保存加密还原钥匙：${path}`);
    } catch (e) {
      showToast(String(e));
    }
  };

  const handleImportWmapInteractive = async () => {
    const pass = window.prompt("请输入 .wmap 还原钥匙口令：");
    if (!pass || !pass.trim()) return;
    try {
      const loaded = await importWmapApi(pass.trim());
      if (loaded) {
        setGlobalMappings(loaded);
        showToast(`已导入 ${loaded.length} 条还原映射`);
      } else {
        showToast("请在桌面端窗口中导入本地 .wmap 文件");
      }
    } catch (e) {
      showToast(String(e));
    }
  };

  const handleBatchRestoreExport = async () => {
    const totalFuzzy = Object.values(restoreResultsMap).reduce((s, r) => s + r.fuzzyCount, 0);
    if (totalFuzzy > 0) {
      showToast(`仍有 ${totalFuzzy} 处疑似被 AI 改写标记未确认，已拦截批量导出`);
      return;
    }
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
        mappings: globalMappings,
        autoOpenFolder,
      });
      showToast(`已批量导出 ${summary.exportedPaths.length} 份还原终稿`);
    } catch (e) {
      showToast(String(e));
    }
  };

  const handleBurn = () => {
    clearUndoSnapshotRef.current = null;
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
    showToast("已清空队列与所有内存映射");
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
      await installReadyUpdateApi();
      showToast("正在准备重启并安装更新…");
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      setInstallingUpdate(false);
    }
  }, [installingUpdate, showToast]);

  const totalFuzzyCount = Object.values(restoreResultsMap).reduce((s, r) => s + r.fuzzyCount, 0);

  const disclaimerGateOpen =
    settingsLoaded && acceptedDisclaimerVersion < CURRENT_DISCLAIMER_VERSION;

  const startOnboardingTour = useCallback(() => {
    setSettingsOpen(false);
    setExportOpen(false);
    setDiscoverOpen(false);
    setDisclaimerOpen(false);
    setContactOpen(false);
    setTrustOpen(false);
    setSelectedMapping(null);
    setTab("redact");
    setOnboardingStep(0);
    setOnboardingOpen(true);
  }, []);

  const finishOnboardingTour = useCallback(() => {
    setOnboardingOpen(false);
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

  return (
    <div className="app-shell" onClick={() => trustOpen && setTrustOpen(false)}>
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

      <header className="titlebar">
        <div className="titlebar-left">
          <img
            className="brand-mark"
            src={new URL("../src-tauri/icons/64x64.png", import.meta.url).href}
            alt=""
          />
          <span className="app-title">悟鸣文档脱敏专家</span>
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
              <span className={`seg-badge ${totalFuzzyCount > 0 ? "warn" : "ok"}`}>
                {totalFuzzyCount > 0 ? `${totalFuzzyCount} 疑似` : "零残留"}
              </span>
            )}
          </button>
          <button
            className={`seg-btn ${tab === "dict" ? "active" : ""}`}
            onClick={() => handleSwitchTab("dict")}
          >
            <span>词库与白名单</span>
          </button>
        </nav>

        <div className="titlebar-right">
          <button className="btn" onClick={handleAddFiles}>
            添加文档
          </button>
          <button
            className="btn btn-ghost"
            data-testid="onboarding-replay-btn"
            title="重看 5 步新手引导"
            onClick={startOnboardingTour}
          >
            引导
          </button>
          <button
            className="btn btn-ghost"
            data-testid="contact-us-btn"
            title="添加微信交流或关注公众号"
            onClick={() => setContactOpen(true)}
          >
            联系我们
          </button>
          <button
            className="btn"
            onClick={() => {
              setSettingsTab("models");
              setSettingsOpen(true);
            }}
          >
            设置
          </button>
        </div>
      </header>

      {updateStatus.kind === "ready_to_install" && !updateBannerDismissed && (
        <div className="update-ready-banner" data-testid="update-ready-banner">
          <div className="update-ready-banner-text">
            <span className="update-ready-badge">新版本就绪</span>
            <span>发现新版本 v{updateStatus.version} 并已下载就绪</span>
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
          onToggleRule={(key) => setRules((prev) => ({ ...prev, [key]: !prev[key] }))}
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
          onAddFiles={handleAddFiles}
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
          onDismissSecret={(id) => setDismissedSecrets((prev) => ({ ...prev, [id]: true }))}
          onSelectToken={setSelectedMapping}
          onAddToWhitelist={(term) => {
            if (!whitelistRef.current.includes(term)) {
              applyWhitelistChange([...whitelistRef.current, term]);
              showToast(`已将「${term}」加入永不脱敏白名单`);
            }
            setSelectedMapping(null);
          }}
          onSaveModelTermToDict={(term, catCode) => {
            const nextRaw = dictRawRef.current
              ? `${term} => ${catCode}\n${dictRawRef.current}`
              : `${term} => ${catCode}`;
            applyDictRawChange(nextRaw);
            setSelectedMapping(null);
            showToast(`已将「${term}」收入本单位必脱词库`);
          }}
          onOpenDiscoverSheet={() => setDiscoverOpen(true)}
          onAddAllDiscovered={() => {
            if (discoveredTerms.length === 0) return;
            const lines = discoveredTerms.map(
              (t) => `${t.text} => ${CATEGORY_CODE[t.category]}`
            );
            const nextRaw = dictRawRef.current
              ? `${lines.join("\n")}\n${dictRawRef.current}`
              : lines.join("\n");
            applyDictRawChange(nextRaw);
            showToast(`已收纳 ${discoveredTerms.length} 个词到必脱词库`);
          }}
          onToggleAppendGuard={setAppendGuardPrompt}
          onCopyOriginal={handleCopyOriginal}
          onCopyRedacted={handleCopyRedacted}
          onOpenBatchExport={() => setExportOpen(true)}
        />
      )}

      {tab === "restore" && (
        <RestoreView
          restoreDocs={restoreDocs}
          activeRestoreId={activeRestoreId}
          restoreResultsMap={restoreResultsMap}
          globalMappingCount={globalMappings.length}
          highlightRestored={highlightRestored}
          onSelectRestoreDoc={setActiveRestoreId}
          onUpdateAiText={(id, aiText) =>
            setRestoreDocs((prev) =>
              prev.map((d) => (d.id === id ? { ...d, aiText, fuzzyConfirmed: false } : d))
            )
          }
          onConfirmCurrentFuzzy={() => {
            if (!activeRestoreId) return;
            setRestoreDocs((prev) =>
              prev.map((d) => (d.id === activeRestoreId ? { ...d, fuzzyConfirmed: true } : d))
            );
            showToast("已确认当前文档疑似标记");
          }}
          onConfirmAllFuzzy={() => {
            setRestoreDocs((prev) => prev.map((d) => ({ ...d, fuzzyConfirmed: true })));
            showToast("已确认全部文档疑似标记，达到零残留状态");
          }}
          onResetDemoDocs={() => {
            buildRestoreDemoFromSelected();
            showToast("已重置 AI 润色演示稿");
          }}
          onImportKey={handleImportWmapInteractive}
          onExportKey={handleExportWmapInteractive}
          onToggleHighlightRestored={setHighlightRestored}
          onCopyRestored={async () => {
            const active = activeRestoreId ? restoreResultsMap[activeRestoreId] : undefined;
            if (!active) return;
            await navigator.clipboard.writeText(active.restoredText);
            showToast("已复制当前还原终稿");
          }}
          onBatchRestoreExport={handleBatchRestoreExport}
        />
      )}

      {tab === "dict" && (
        <DictView
          dictRaw={dictRaw}
          autoDictTerms={autoDictTerms}
          whitelist={whitelist}
          placeholderStyle={rules.placeholderStyle}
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
              filename: "处室共享词库.toml",
              autoOpenFolder,
            });
            showToast(`已导出处室共享配置：${path}`);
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
                  ? `已导入处室配置：${parts.join("，")}`
                  : "配置中的词条与白名单均已存在"
              );
            } catch (e) {
              showToast(`导入配置失败：${e instanceof Error ? e.message : String(e)}`);
            }
          }}
          onResetDefault={() => {
            setAutoDictTerms(new Set());
            dictRawRef.current = DEFAULT_DICT_RAW;
            whitelistRef.current = DEFAULT_WHITELIST;
            setDictRaw(DEFAULT_DICT_RAW);
            setWhitelist(DEFAULT_WHITELIST);
            void persistDictionaryImmediate(DEFAULT_DICT_RAW, DEFAULT_WHITELIST);
            showToast("已恢复默认示例词库与白名单");
          }}
          onAddWhitelist={(term) => {
            if (!whitelistRef.current.includes(term)) {
              applyWhitelistChange([...whitelistRef.current, term]);
            }
          }}
          onRemoveWhitelist={(term) =>
            applyWhitelistChange(whitelistRef.current.filter((item) => item !== term))
          }
        />
      )}

      <div className="disclaimer-bar">
        <div className="disclaimer-left">
          <span className="disclaimer-badge">免责声明</span>
          <span>
            本工具仅作本地辅助脱敏，无法保证 100% 识别；外发或提交外部 AI 前请务必人工复核；涉密及禁出网资料不推荐使用本工具。
          </span>
        </div>
        <button className="btn btn-sm btn-ghost" onClick={() => setDisclaimerOpen(true)}>
          查看完整声明
        </button>
      </div>

      <footer className="statusbar">
        <div className="status-left">
          <button
            className={`trust-trigger ${strictOfflineMode ? "strict" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              setTrustOpen((v) => !v);
            }}
          >
            <span className="status-dot" />
            <span>
              {strictOfflineMode
                ? "严格纯离线模式 · 零网络请求"
                : "文档处理纯本机离线 · 仅模型按需下载"}
            </span>
          </button>
          <span>批量跨文档一致 · 单遍无损替换</span>
        </div>

        <div className="status-right">
          <span>
            {rules.sharedMapping ? "共享映射" : "独立映射"}：{globalMappings.length} 条
          </span>
          <button className="btn btn-sm btn-danger-ghost" onClick={handleBurn}>
            阅后即焚
          </button>
        </div>
      </footer>

      {trustOpen && (
        <div className="trust-card" onClick={(e) => e.stopPropagation()}>
          <div className="setting-title" style={{ marginBottom: 6 }}>
            {strictOfflineMode ? "严格纯离线模式已开启" : "文档处理纯本机离线保障"}
          </div>
          {strictOfflineMode ? (
            <div className="setting-desc">
              • 已彻底禁止应用内模型在线下载，软件零网络请求
              <br />
              • 文档解析、脱敏与还原映射全程纯本机离线
              <br />
              • 扩展模型仅可通过「手动导入」离线包安装
              <br />• 跨天还原钥匙 (.wmap) 采用 Argon2id + AES-256-GCM 本地加密
            </div>
          ) : (
            <div className="setting-desc">
              • 无账号登录、无云端同步、无遥测上报
              <br />
              • 文档解析、脱敏与还原映射全程纯本机离线，绝不向外部发送任何文本
              <br />
              • 仅在您手动点击「下载」扩展模型时按需联网；可在「设置 → 安全与数据」开启严格纯离线模式
              <br />• 跨天还原钥匙 (.wmap) 采用 Argon2id + AES-256-GCM 本地加密
            </div>
          )}
        </div>
      )}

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
        autoAddModelTerms={autoAddModelTerms}
        appendGuardPrompt={appendGuardPrompt}
        burnOnClose={burnOnClose}
        autoOpenFolder={autoOpenFolder}
        exportDirInfo={exportDirInfo}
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
        onToggleAutoCheckUpdates={(enabled) => {
          setAutoCheckUpdates(enabled);
          void persistSettings({ autoCheckUpdates: enabled });
          showToast(enabled ? "已开启启动时自动检测更新" : "已关闭启动时自动检测更新");
        }}
        onCheckForUpdate={handleCheckForUpdate}
        onInstallReadyUpdate={handleInstallReadyUpdate}
        onSaveCustomModelSource={(url) => {
          const normalized = url && url.trim() ? url.trim().replace(/\/+$/, "") : null;
          setCustomModelSourceUrl(normalized);
          void persistSettings({ customModelSourceUrl: normalized });
          showToast(normalized ? "已保存自定义模型下载源" : "已重置为默认下载源");
        }}
        onRescanModels={async () => {
          await settingsSaveQueueRef.current;
          const list = await rescanModelsApi();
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
        onChangePlaceholderStyle={(style) =>
          setRules((prev) => ({ ...prev, placeholderStyle: style }))
        }
        onToggleAutoAddModelTerms={setAutoAddModelTerms}
        onToggleAppendGuard={setAppendGuardPrompt}
        onToggleBurnOnClose={setBurnOnClose}
        onToggleAutoOpenFolder={(enabled) => {
          setAutoOpenFolder(enabled);
          void persistSettings({ autoOpenFolder: enabled });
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
            showToast(`已恢复默认导出目录：${info.effectiveDir}`);
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e));
          }
        }}
        onOpenModelsDir={async () => {
          const dir = await openModelsDirApi();
          showToast(`已打开模型目录：${dir}`);
        }}
        onExportDepartmentToml={async () => {
          const path = await exportDepartmentTomlApi({
            whitelist,
            dictRaw,
            autoDictTerms: Array.from(autoDictTerms),
            filename: "悟鸣文档脱敏专家_处室配置.toml",
            autoOpenFolder,
          });
          showToast(`已导出配置包：${path}`);
        }}
      />

      <ExportSheet
        open={exportOpen}
        docs={docs}
        resultsMap={resultsMap}
        onClose={() => setExportOpen(false)}
        onConfirmExport={handleConfirmBatchExport}
        onGoToRestoreDemo={() => {
          setExportOpen(false);
          buildRestoreDemoFromSelected();
          setTab("restore");
        }}
      />

      <DiscoverSheet
        open={discoverOpen}
        terms={discoveredTerms}
        onClose={() => setDiscoverOpen(false)}
        onConfirmAdd={(selected) => {
          if (selected.length > 0) {
            const lines = selected.map((t) => `${t.text} => ${CATEGORY_CODE[t.category]}`);
            const nextRaw = dictRawRef.current
              ? `${lines.join("\n")}\n${dictRawRef.current}`
              : lines.join("\n");
            applyDictRawChange(nextRaw);
            showToast(`已收纳 ${selected.length} 个词到必脱词库`);
          }
          setDiscoverOpen(false);
        }}
      />

      <DisclaimerSheet
        open={disclaimerGateOpen || disclaimerOpen}
        mode={disclaimerGateOpen ? "gate" : "view"}
        onClose={() => setDisclaimerOpen(false)}
        onAccept={handleDisclaimerAccepted}
        onDisagree={handleDisclaimerDisagree}
      />

      <ContactSheet
        open={contactOpen}
        onClose={() => setContactOpen(false)}
      />

      <OnboardingTour
        open={onboardingOpen && !disclaimerGateOpen}
        steps={ONBOARDING_STEPS}
        stepIndex={onboardingStep}
        onStepChange={setOnboardingStep}
        onComplete={finishOnboardingTour}
        onSkip={finishOnboardingTour}
      />
    </div>
  );
};
