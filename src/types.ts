export type EntityCategory =
  | "org"
  | "person"
  | "project"
  | "term"
  | "phone"
  | "id_card"
  | "bank_card"
  | "credit_code"
  | "email"
  | "address"
  | "region"
  | "license_plate"
  | "account"
  | "amount"
  | "doc_no"
  | "date"
  | "secret"
  | "ip"
  | "domain"
  | "url"
  | "sensitive"
  | "custom";

export const CATEGORY_CODE: Record<EntityCategory, string> = {
  org: "企",
  person: "人",
  project: "项",
  term: "词",
  phone: "号",
  id_card: "证",
  bank_card: "卡",
  credit_code: "码",
  email: "邮",
  address: "址",
  region: "区",
  license_plate: "车",
  account: "账",
  amount: "金",
  doc_no: "文",
  date: "日",
  secret: "密",
  ip: "网",
  domain: "域",
  url: "链",
  sensitive: "敏",
  custom: "自",
};

export const CODE_TO_CATEGORY: Record<string, EntityCategory> = {
  企: "org",
  人: "person",
  项: "project",
  词: "term",
  号: "phone",
  证: "id_card",
  卡: "bank_card",
  码: "credit_code",
  邮: "email",
  址: "address",
  区: "region",
  车: "license_plate",
  账: "account",
  金: "amount",
  文: "doc_no",
  日: "date",
  密: "secret",
  网: "ip",
  域: "domain",
  链: "url",
  敏: "sensitive",
  自: "custom",
};

export const CUSTOM_DICT_CODE = "自";

export interface CustomTag {
  code: string;
  label: string;
}

export const MAX_CUSTOM_TAGS = 12;

export const SESSION_TEMP_CODE = "临";

/** System-reserved single-char placeholder codes that custom tags must not occupy. */
export const RESERVED_SYSTEM_TAG_CODES = new Set<string>([SESSION_TEMP_CODE, "年"]);

export function isReservedCustomTagCode(code: string): boolean {
  const trimmed = code.trim();
  return Boolean(CODE_TO_CATEGORY[trimmed]) || RESERVED_SYSTEM_TAG_CODES.has(trimmed);
}

export function isValidCustomTagCode(code: string): boolean {
  return /^[\u4e00-\u9fa5]$/.test(code.trim());
}

export function effectiveDictGroupCode(
  group: Pick<DictGroup, "category" | "customCode">
): string {
  const custom = group.customCode?.trim();
  if (custom && isValidCustomTagCode(custom)) {
    return custom;
  }
  return CATEGORY_CODE[group.category] ?? "词";
}

export type MatchSource = "dict" | "regex" | "model";
export type PlaceholderStyle = "hex" | "lenticular";
export type RedactionMode = "placeholder" | "synthetic" | "mask";
export type AppTab = "redact" | "restore" | "dict";
export type PlatformOs = "mac" | "win";

/** One switch per kind of sensitive content. */
export type RuleKey =
  | "person"
  | "org"
  | "regionMergeOrgSuffix"
  | "orgGeneral"
  | "phone"
  | "idCard"
  | "passport"
  | "bankCard"
  | "creditCode"
  | "email"
  | "licensePlate"
  | "socialAccount"
  | "amount"
  | "docNo"
  | "dateYear"
  | "dateMonth"
  | "dateDay"
  | "regionAdmin"
  | "regionTown"
  | "regionAddress"
  | "secret"
  | "ip"
  | "publicIp"
  | "domain"
  | "url";

export interface RuleConfig extends Record<RuleKey, boolean> {
  sharedMapping: boolean;
  placeholderStyle: PlaceholderStyle;
  keepAmountUnit: boolean;
  keepEntitySuffix: boolean;
  regionMergeAdjacent: boolean;
  redactionMode: RedactionMode;
  amountProportionalScale: boolean;
  amountScaleCustomFactor: number | null;
  amountScaleSeedOffset: number;
  linkAliasTokens: boolean;
}

export interface DictGroup {
  primary: string;
  aliases: string[];
  category: EntityCategory;
  customCode?: string;
  customReplacement?: string;
  autoAdded: boolean;
}

export interface DictionaryProfile {
  version: number;
  dictRaw: string;
  whitelist: string[];
}

export interface LoadedDictionaryProfile extends DictionaryProfile {
  exists: boolean;
}

export type DictRestoreMode = "merge" | "replace";

export interface ImportedDepartmentConfig {
  version: number;
  whitelist: string[];
  dictionary: DictGroup[];
  dictRaw: string;
  customTags?: CustomTag[];
  fileName?: string;
}

export interface MappingEntry {
  token: string;
  orig: string;
  category: EntityCategory;
  source: MatchSource;
  confidence?: number;
}

export interface LayerHitStats {
  dictCount: number;
  regexCount: number;
  modelCount: number;
  lowConfidenceCount: number;
}

export interface HiddenMetadataItem {
  kind: string;
  label: string;
  detail: string;
}

export interface DocumentMetadataSummary {
  docPath: string;
  docName: string;
  items: HiddenMetadataItem[];
  totalCount: number;
  imageCount?: number;
}

export interface DiscoveredTerm {
  text: string;
  category: EntityCategory;
}

export type RedactedSegment =
  | { kind: "plain"; text: string }
  /** Looks sensitive but stays as is until the user decides. */
  | { kind: "suspect"; text: string; category: EntityCategory; reason: string }
  | {
      kind: "token";
      token: string;
      orig: string;
      category: EntityCategory;
      source: MatchSource;
      confidence?: number;
    };

export interface DocRedactionResult {
  docId: string;
  redactedText: string;
  redactedNameStem?: string;
  segments: RedactedSegment[];
  mappings: MappingEntry[];
  secretHits: string[];
  discoveredTerms: DiscoveredTerm[];
  layerStats?: LayerHitStats;
}

export interface LegacyConverterCapability {
  available: boolean;
  engineLabel?: string | null;
  engines: string[];
}

export interface LegacyConvertProgress {
  current: number;
  total: number;
  fileName: string;
  done: boolean;
}

export interface BatchConvertFailure {
  sourcePath: string;
  fileName: string;
  reason: string;
}

export interface BatchLegacyConvertResult {
  loadedFiles: LoadedFile[];
  failedFiles: BatchConvertFailure[];
  savedCopyPaths: string[];
  cancelled: boolean;
}

export interface ActiveModelBackendInfo {
  modelId: string;
  activeProvider: ExecutionProviderKind;
  fellBackToCpu: boolean;
  fallbackReason: string | null;
}

export interface BatchRedactionOutput {
  results: DocRedactionResult[];
  globalMappings: MappingEntry[];
  discoveredTerms: DiscoveredTerm[];
  activeInferenceBackends?: ActiveModelBackendInfo[];
  modelWarnings?: string[];
  amountScaleFactor?: number | null;
}

export type RestoreSegment =
  | { kind: "plain"; text: string }
  | { kind: "restored"; token: string; orig: string; raw?: string }
  | { kind: "fuzzy"; raw: string; expectedToken: string; orig: string; reason?: string }
  | { kind: "unmatched"; raw: string };

export interface DocRestoreResult {
  docId: string;
  restoredText: string;
  segments: RestoreSegment[];
  exactCount: number;
  fuzzyCount: number;
  unmatchedCount: number;
  syntheticMode?: boolean;
}

export type WmapMatchRelation =
  | "same_dir"
  | "parent_dir"
  | "sibling_dir"
  | "export_root_batch"
  | "export_root_legacy";

export interface WmapCandidate {
  path: string;
  fileName: string;
  batchDir: string | null;
  relation: WmapMatchRelation;
  relationLabel: string;
  version: number;
  matchedTokens: number;
  totalDocTokens: number;
  coverage: number;
  score: number;
  totalWmapTokens: number | null;
  modifiedAtMs: number;
  isStrongMatch: boolean;
}

export type InstallOrigin =
  | "builtin"
  | "downloaded"
  | "manual_import"
  | "local_scan";

export type VerificationStatus = "verified" | "unverified_custom" | "builtin";

export type ModelSelectMode = "single" | "multi";

export type ComputePreference = "auto" | "cpu_only";

export type ThemeMode = "system" | "light" | "dark";

export type PlaceholderColorMode = "source" | "category";

export type CategoryColorGroup = "identity" | "org" | "finance" | "credential" | "custom";

export function getCategoryColorGroup(category: EntityCategory): CategoryColorGroup {
  switch (category) {
    case "person":
    case "account":
      return "identity";
    case "org":
    case "project":
    case "region":
    case "address":
      return "org";
    case "amount":
    case "date":
    case "bank_card":
      return "finance";
    case "phone":
    case "id_card":
    case "credit_code":
    case "email":
    case "license_plate":
    case "doc_no":
    case "secret":
    case "ip":
    case "domain":
    case "url":
      return "credential";
    default:
      return "custom";
  }
}

export interface BatchOperationProgress {
  op: "load" | "export_redacted" | "export_restored";
  current: number;
  total: number;
  fileName: string;
  stage: "scanning" | "loading" | "writing" | "auditing" | "done" | "cancelled";
  done: boolean;
  cancelled: boolean;
}

export type DropEffectStyle =
  | "redact-swipe"
  | "vault-shield"
  | "privacy-scan"
  | "ink-stamp"
  | "ink-ripple"
  | "magnetic-vortex"
  | "bubble-pop"
  | "mechanical-caps"
  | "paper-confetti";

export type MappingHistoryStorage = "memory_only" | "encrypted_local";

export type LegacyImportPromptMode = "ask_on_degraded" | "always_ask" | "never";

export interface ResidualFinding {
  fileName: string;
  partPath: string;
  token: string;
  orig: string;
  count: number;
}

export interface FileAuditResult {
  fileName: string;
  outputPath: string;
  scannedParts: number;
  scrubbedMetadataCount: number;
  strippedExifCount: number;
  unhandledImageCount: number;
  residuals: ResidualFinding[];
}

export interface ExportAuditSummary {
  passed: boolean;
  totalFiles: number;
  totalScannedParts: number;
  totalScrubbedMetadata: number;
  totalStrippedExif: number;
  totalUnhandledImages: number;
  totalResidualHits: number;
  files: FileAuditResult[];
  auditedAt: string;
}

export interface BurnSessionReport {
  clearedOnnxCacheEntries: number;
  clearedMemoryHistoryEntries: number;
  removedDiskHistory: boolean;
  clearedLegacyConverters: number;
  clearedOnnxSessions?: number;
}

export interface MappingHistoryStats {
  memoryEntries: number;
  encryptedDiskEntries: number;
  legacyPlaintextExists: boolean;
  /** The encrypted file is there but cannot be read right now. */
  encryptedUnreadable: boolean;
}

export type ExecutionProviderKind = "coreml" | "metal" | "directml" | "cuda" | "cpu";

export type ModelFitLevel =
  | "recommended"
  | "compatible"
  | "not_recommended"
  | "insufficient_disk";

export interface ModelFitAssessment {
  level: ModelFitLevel;
  label: string;
  reason: string;
}

export interface HardwareAccelerationInfo {
  os: string;
  arch: string;
  gpuAvailable: boolean;
  gpuName: string | null;
  computePreference: ComputePreference;
  onnxProviderChain: ExecutionProviderKind[];
  ggufProviderChain: ExecutionProviderKind[];
  activeSummary: string;
  totalRamMb?: number | null;
  availableRamMb?: number | null;
  cpuCores?: number | null;
  availableDiskMb?: number | null;
}

export type DownloadStage =
  | "downloading"
  | "verifying"
  | "extracting"
  | "done"
  | "error"
  | "cancelled";

export interface ModelDownloadProgress {
  modelId: string;
  downloadedBytes: number;
  totalBytes: number | null;
  speedBytesPerSec: number;
  stage: DownloadStage;
  error: string | null;
}

export interface OfflineModelInfo {
  id: string;
  name: string;
  size: string;
  ramMb: number;
  runtime: string;
  badge: string;
  badgeRec: boolean;
  desc: string;
  installed: boolean;
  enabled: boolean;
  localPath: string | null;
  installOrigin: InstallOrigin | null;
  verificationStatus: VerificationStatus | null;
  downloadAvailable: boolean;
  artifactFilename: string | null;
  expectedBytes: number | null;
  expectedSha256: string | null;
  installedAt: string | null;
  engineReady: boolean;
  engineNote: string | null;
}

export interface AppSettings {
  version: number;
  strictOfflineMode: boolean;
  customModelSourceUrl: string | null;
  offlineModelEnabled: boolean;
  modelSelectMode: ModelSelectMode;
  enabledModelIds: string[];
  computePreference: ComputePreference;
  autoCheckUpdates: boolean;
  acceptedDisclaimerVersion: number;
  showDisclaimerOnStartup: boolean;
  onboardingCompleted: boolean;
  rules: RuleConfig;
  appendGuardPrompt: boolean;
  highlightRestored: boolean;
  autoOpenFolder: boolean;
  autoAddModelTerms: boolean;
  themeMode: ThemeMode;
  dropEffectEnabled: boolean;
  dropEffectStyle: DropEffectStyle;
  dropEffectSoundEnabled: boolean;
  customExportDir: string | null;
  scrubOfficeMetadata: boolean;
  redactExportFilename: boolean;
  globalShortcutEnabled: boolean;
  globalShortcut: string;
  activeProfileId: string;
  customTags: CustomTag[];
  mappingHistoryStorage: MappingHistoryStorage;
  postExportAuditEnabled: boolean;
  legacyImportPromptMode: LegacyImportPromptMode;
  placeholderColorMode?: PlaceholderColorMode;
  windowsContextMenuEnabled?: boolean;
}

export type OpenAction = "redact" | "restore";

export interface OpenedFilesBatch {
  action: OpenAction;
  paths: string[];
}

export interface OutboundRequestRecord {
  purpose: string;
  targetDomain: string;
  timestamp: string;
}

/** 与 `src-tauri/src/feedback.rs` 的 `FeedbackAttachmentInput` 一致。 */
export interface FeedbackAttachmentInput {
  name: string;
  size: number;
  path?: string;
  bytesBase64?: string;
}

/** 桌面端原生选文件/拖放进入反馈弹窗后的元信息。 */
export interface InspectedFeedbackFile {
  path: string;
  name: string;
  ext: string;
  size: number;
  isImage: boolean;
  imageDataUrl?: string;
}

/** 与 `src-tauri/src/feedback.rs` 的 `FeedbackSubmission` 一致。 */
export interface FeedbackSubmission {
  site: string;
  content: string;
  contact: string;
  appVersion: string;
  osName: string;
  osVersion: string;
  arch: string;
  meta: Record<string, unknown>;
  screenshots: string[];
  attachments?: FeedbackAttachmentInput[];
}

export interface SecurityStatus {
  outboundRequestCount: number;
  recentOutboundRequests: OutboundRequestRecord[];
  activeModelName: string;
  activeBackend: string;
  lastRedactDurationMs: number | null;
  lastLayerCounts: LayerHitStats;
  onnxCacheEntries?: number;
  memoryHistoryEntries?: number;
  encryptedDiskHistoryEntries?: number;
  plaintextDiskHistoryPresent?: boolean;
  encryptedHistoryUnreadable?: boolean;
  lastExportAudit?: ExportAuditSummary | null;
}

export interface RedactionProfile {
  version: number;
  id: string;
  name: string;
  dictRaw: string;
  whitelist: string[];
  updatedAt: string;
}

export interface RedactionProfileSummary {
  id: string;
  name: string;
  isDefault: boolean;
  dictCount: number;
  whitelistCount: number;
  updatedAt: string;
}

export interface DictBackupSummary {
  id: string;
  fileName: string;
  reason: string;
  appVersion: string;
  createdAt: string;
  profileCount: number;
  totalDictEntries: number;
  totalWhitelistEntries: number;
}

export interface ProfilesBootstrapResult {
  profiles: RedactionProfileSummary[];
  defaultProfile: RedactionProfile;
  defaultExistsOnDisk: boolean;
  recoveredFrom: string | null;
  recoveryNotice: string | null;
  storageError: string | null;
  dataDir: string;
  mirrorDir: string | null;
}

export type DictSaveStatus = "idle" | "saving" | "saved" | "error";

export interface ExportDirInfo {
  defaultDir: string;
  effectiveDir: string;
  sharedDir: string;
  isCustom: boolean;
}

export interface ExportStorageStats {
  batchCount: number;
  totalBytes: number;
  oldBatchCount: number;
  oldBatchBytes: number;
  olderThanDays: number;
}

export interface CleanupOldBatchesResult {
  movedCount: number;
  freedBytes: number;
  failedCount: number;
  remainingBatchCount: number;
  remainingBytes: number;
}

export interface MatchedMappingHistory {
  entryId: string;
  source: string;
  createdAtMs: number;
  matchedTokens: number;
  totalDocTokens: number;
  mappings: MappingEntry[];
}

export type UpdateStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | {
      kind: "downloading";
      version: string;
      downloadedBytes: number;
      totalBytes: number | null;
    }
  | {
      kind: "ready_to_install";
      version: string;
      notes: string | null;
    }
  | { kind: "up_to_date" }
  | { kind: "blocked_by_offline_mode" }
  | {
      kind: "error";
      message: string;
    };

const OFFICE_EXTS = new Set(["docx", "doc", "wps", "xlsx", "xls", "et", "pptx", "ppt", "dps"]);
const PRESENTATION_EXTS = new Set(["pptx", "ppt", "dps"]);

const LEGACY_OFFICE_EXTS = new Set(["doc", "wps", "xls", "et", "ppt", "dps"]);

export function isOfficeExt(ext: string): boolean {
  return OFFICE_EXTS.has(ext);
}

export function isLegacyOfficeExt(ext: string): boolean {
  return LEGACY_OFFICE_EXTS.has(ext);
}

export function isPresentationExt(ext: string): boolean {
  return PRESENTATION_EXTS.has(ext);
}

/** Extension of the exported file; must match `export_ext` in Rust. */
export function exportExt(ext: string): string {
  return { pdf: "md", doc: "docx", wps: "docx", xls: "xlsx", et: "xlsx", ppt: "pptx", dps: "pptx" }[ext] ?? ext;
}

export type FormatFidelity =
  | "exact_xml"
  | "converted_full"
  | "structured_builtin"
  | "degraded_table_only"
  | "plain_text";

/** Strictly sanitized per-engine probe record (zero paths, filenames, or document text). */
export interface ConversionAttempt {
  engine: string;
  arch?: string;
  status: string;
  code?: string;
}

/** Strictly sanitized legacy Office conversion diagnostic summary. */
export interface ConversionDiagnostics {
  sourceExt: string;
  targetExt: string;
  converter: string;
  fidelityTier: string;
  attempts?: ConversionAttempt[];
  tableCount: number;
  hasMergedCells: boolean;
}

export interface OriginalOfficeSnapshot {
  name: string;
  ext: string;
  sourcePath: string;
  content: string;
  warning?: string;
  formatFidelity?: FormatFidelity;
  conversionDiag?: ConversionDiagnostics;
}

export function resolveDocFormatFidelity(doc: {
  ext: string;
  sourcePath?: string;
  formatFidelity?: FormatFidelity;
  warning?: string;
  conversionDiag?: ConversionDiagnostics;
}): FormatFidelity {
  if (doc.formatFidelity) return doc.formatFidelity;
  if (doc.conversionDiag?.fidelityTier === "structured_builtin") return "structured_builtin";
  if (!doc.sourcePath || !isOfficeExt(doc.ext)) return "plain_text";
  if (doc.ext === "docx" || doc.ext === "xlsx" || doc.ext === "pptx") return "exact_xml";
  if (doc.warning && (doc.warning.includes("不保留") || doc.warning.includes("只保留"))) {
    return "degraded_table_only";
  }
  return "converted_full";
}

export function formatFidelityBadgeInfo(
  fidelity: FormatFidelity,
  ext: string
): { label: string; tone: "exact" | "struct" | "warn" | "plain"; title: string } {
  const outExt = exportExt(ext);
  switch (fidelity) {
    case "exact_xml":
      return {
        label: outExt === "docx" ? "原格式 XML · 保留表格" : `原格式 .${outExt}`,
        tone: "exact",
        title: `导出时按原 .${outExt} XML 结构就地替换，完整保留表格、样式、页眉页脚与版式`,
      };
    case "converted_full":
      return { label: `老版 .${ext}`, tone: "exact", title: `导出为 .${outExt}，排版基本保留` };
    case "structured_builtin":
      return { label: `老版 .${ext}`, tone: "struct", title: `导出为 .${outExt}，排版可能有变化` };
    case "degraded_table_only":
      return { label: `老版 .${ext}`, tone: "warn", title: `导出为 .${outExt}，排版可能有变化` };
    default:
      return {
        label: `纯文本 .${outExt}`,
        tone: "plain",
        title: `导出为纯文本 .${outExt}，不含 Word 表格与排版样式`,
      };
  }
}

/** Produces a strictly privacy-safe legacy conversion summary for FeedbackModal meta. */
export function summarizeLegacyDiagnosticsForFeedback(
  docs: Array<{ ext: string; conversionDiag?: ConversionDiagnostics }>,
  restoreDocs: Array<{ ext: string; conversionDiag?: ConversionDiagnostics }>
): ConversionDiagnostics[] | undefined {
  const collected: ConversionDiagnostics[] = [];
  for (const item of [...docs, ...restoreDocs]) {
    const d = item.conversionDiag;
    if (!d) continue;
    collected.push({
      sourceExt: d.sourceExt,
      targetExt: d.targetExt,
      converter: d.converter,
      fidelityTier: d.fidelityTier,
      attempts: (d.attempts ?? []).map((a) => ({
        engine: a.engine,
        ...(a.arch ? { arch: a.arch } : {}),
        status: a.status,
        ...(a.code ? { code: a.code } : {}),
      })),
      tableCount: d.tableCount,
      hasMergedCells: d.hasMergedCells,
    });
    if (collected.length >= 5) break;
  }
  return collected.length > 0 ? collected : undefined;
}

export interface QueueDoc {
  id: string;
  name: string;
  ext: string;
  sourcePath?: string;
  selected: boolean;
  content: string;
  tableFields?: TableField[];
  warning?: string;
  formatFidelity?: FormatFidelity;
  conversionDiag?: ConversionDiagnostics;
  originalOfficeSnapshot?: OriginalOfficeSnapshot;
}

export interface RestoreDoc {
  id: string;
  name: string;
  ext: string;
  sourcePath?: string;
  aiText: string;
  fuzzyConfirmed: boolean;
  warning?: string;
  formatFidelity?: FormatFidelity;
  conversionDiag?: ConversionDiagnostics;
  originalOfficeSnapshot?: OriginalOfficeSnapshot;
}

/** A labelled value found in a table, e.g. `微信号` + `wx_abc`. */
export interface TableField {
  label: string;
  value: string;
}

export interface LoadedFile {
  name: string;
  ext: string;
  path: string;
  content: string;
  warning?: string | null;
  formatFidelity?: FormatFidelity | null;
  conversionDiag?: ConversionDiagnostics | null;
  tableFields?: TableField[] | null;
}
