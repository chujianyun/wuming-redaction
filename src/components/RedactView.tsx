import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ActiveModelBackendInfo,
  BatchOperationProgress,
  CATEGORY_CODE,
  CUSTOM_DICT_CODE,
  CustomTag,
  DictGroup,
  DiscoveredTerm,
  DocRedactionResult,
  DropEffectStyle,
  EntityCategory,
  ExecutionProviderKind,
  MappingEntry,
  MatchSource,
  OfflineModelInfo,
  PlaceholderColorMode,
  QueueDoc,
  RedactionMode,
  RedactionProfileSummary,
  RuleConfig,
  RuleKey,
  SESSION_TEMP_CODE,
  exportExt,
  formatFidelityBadgeInfo,
  getCategoryColorGroup,
  isLegacyOfficeExt,
  isOfficeExt,
  isPresentationExt,
  resolveDocFormatFidelity,
} from "../types";
import { ConversionDiagPopover } from "./ConversionDiagPopover";
import { legacyBarText } from "../utils/legacyImportPolicy";
import { DEFAULT_PROFILE_ID } from "../api";
import { isSampleDoc } from "../seedData";
import { ProfileSwitcher } from "./ProfileSwitcher";
import { AddToDictConfirmPayload, AddToDictModal } from "./AddToDictModal";
import { SelectionPopover } from "./SelectionPopover";
import {
  MORE_REGULAR_DICT_CATS,
  QUICK_DICT_CATS,
  detectSelectionSessionHint,
} from "../utils/dictCategories";
import { RuleSwitches } from "./RuleSwitches";
import { SourceBackdrop } from "./SourceBackdrop";
import { measureTextareaSelectionRect, useLinkedScroll } from "../hooks/useLinkedScroll";
import { findDictTermMatch, validatePreviewSelectionText } from "../utils/dictUpsert";
import { redactionPieces } from "../utils/linkedPieces";
import { countSuspects, isLowConfidence, reviewItems, type SuspectItem } from "../utils/review";
import { countTotalPendingAcrossDocs, findNextPendingDoc } from "../utils/crossDocReview";
import { countPreviewSearchMatches, findTextMatches, splitTextByMatches } from "../utils/inDocSearch";
import { openScope } from "../utils/openOccurrences";
import { AmountScaleControl } from "./AmountScaleControl";
import { formatScaleFactor, scaleAmountText } from "../utils/synthetic";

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
  dropEffectStyle?: DropEffectStyle | "none";
  profiles: RedactionProfileSummary[];
  activeProfileId: string;
  onSelectProfile: (profileId: string) => void;
  onOpenCreateProfile: () => void;
  onOpenManageProfile: () => void;
  onSetRules: (keys: RuleKey[], enabled: boolean) => void;
  onToggleSharedMapping: () => void;
  onChangeRedactionMode: (mode: RedactionMode) => void;
  onToggleAmountProportionalScale: (enabled: boolean) => void;
  onChangeAmountScaleCustomFactor: (fixed: number | null) => void;
  onRerollAmountScaleFactor: () => void;
  onToggleKeepEntitySuffix: (enabled: boolean) => void;
  amountScaleFactor?: number | null;
  onOpenModelSettings: () => void;
  onSelectDoc: (id: string) => void;
  onToggleDocSelected: (id: string) => void;
  onToggleSelectAll: () => void;
  onAddBlankDoc: () => void;
  onPasteQuickRedact: () => void;
  onLoadSampleDocs: () => void;
  onAddFiles: () => void;
  onAddFolder: () => void;
  onDropLocalFiles: (
    files: FileList,
    fromFolder?: boolean,
    dropPoint?: { x: number; y: number }
  ) => void;
  onRemoveDoc: (id: string) => void;
  onClearQueue: () => void;
  onUpdateDocContent: (id: string, content: string) => void;
  onConvertOfficeToPlainText: (id: string) => void;
  onRestoreOfficeFormat?: (id: string) => void;
  onDismissSecret: (id: string) => void;
  onSelectToken: (entry: MappingEntry | null) => void;
  onIgnoreTokenOnce: (term: string) => void;
  sessionIgnoredTerms: ReadonlySet<string>;
  sessionOnlyTermSet: ReadonlySet<string>;
  sessionOnlyTerms?: DictGroup[];
  activeDictRaw: string;
  defaultDictRaw: string;
  onRestoreSessionIgnored: () => void;
  onAddToWhitelist: (term: string) => void;
  onSaveModelTermToDict: (term: string, catCode: string) => void;
  onQuickAddSelectionTerm: (term: string, catCode: string) => void;
  onQuickSessionRedactTerm: (term: string, category?: EntityCategory, customCode?: string) => void;
  onQuickCustomReplaceTerm: (term: string, replacement: string, persistToDict: boolean) => void;
  onQuickSessionRedactBatch?: (items: Array<{ term: string; category: EntityCategory }>) => void;
  onAddEntryToDict: (payload: AddToDictConfirmPayload) => void;
  onEditEntryInDict: (originalTerm: string, payload: AddToDictConfirmPayload) => void;
  onRemoveEntryFromDict: (originalTerm: string, targetProfileId: string) => void;
  customTags: CustomTag[];
  onOpenCustomTagSettings: () => void;
  reviewedTerms: ReadonlySet<string>;
  /** Changes when something outside this view asks to start reviewing the active document. */
  reviewSignal: number;
  onMarkReviewed: (term: string, message: string) => void;
  onOpenDiscoverSheet: () => void;
  onAddAllDiscovered: () => void;
  onToggleAppendGuard: (checked: boolean) => void;
  onCopyOriginal: () => void;
  onCopyRedacted: () => void;
  onOpenBatchExport: () => void;
  onOpenSourceFile?: (path: string) => void;
  onRevealSourceFile?: (path: string) => void;
  onReadOnlyEditAttempt?: (sourcePath?: string, ext?: string) => void;
  isRedactingSlow?: boolean;
  loadProgress?: BatchOperationProgress | null;
  onCancelLoadFiles?: () => void;
  placeholderColorMode?: PlaceholderColorMode;
  inDocSearchOpen?: boolean;
  inDocSearchFocusTick?: number;
  onToggleInDocSearch?: () => void;
  onCloseInDocSearch?: () => void;
  anyModalOpen?: boolean;
}

const SOURCE_LABEL: Record<string, string> = {
  dict: "自定义词库",
  regex: "确定性正则",
  model: "本地模型建议",
};

interface SelectionPopoverState {
  pane: "source" | "preview";
  term: string;
  left: number;
  top: number;
  placement: "above" | "below";
  /** Opened from a search hit instead of a text selection. */
  fromHit?: boolean;
  viaKeyboard?: boolean;
}

/** Room for the two-row popover above the text; below that it opens underneath. */
const POPOVER_MIN_SPACE_ABOVE = 118;

function placePopover(rect: Pick<DOMRect, "left" | "top" | "bottom" | "width">, pane: HTMLElement): Pick<SelectionPopoverState, "left" | "top" | "placement"> {
  const paneRect = pane.getBoundingClientRect();
  const headerBottom = pane.querySelector(".pane-header")?.getBoundingClientRect().bottom ?? paneRect.top;
  const halfWidth = Math.min(196, Math.max(120, paneRect.width / 2 - 12));
  const center = rect.left - paneRect.left + rect.width / 2;
  const placement =
    rect.top - paneRect.top >= POPOVER_MIN_SPACE_ABOVE && rect.top - headerBottom >= 92 ? "above" : "below";
  return {
    left: Math.max(halfWidth + 10, Math.min(paneRect.width - halfWidth - 10, center)),
    top: placement === "above" ? rect.top - paneRect.top - 10 : rect.bottom - paneRect.top + 8,
    placement,
  };
}

/** What "this session only" files the term under. */
function sessionCategoryOf(term: string): EntityCategory {
  return detectSelectionSessionHint(term) ?? "term";
}

function defaultDictCodeForCategory(category: EntityCategory): string {
  if (category === "term" || category === "sensitive") return CUSTOM_DICT_CODE;
  return CATEGORY_CODE[category] ?? CUSTOM_DICT_CODE;
}

/** Preview pane width below which the search box folds into the magnifier (about a 1231px window). */
const SEARCH_INLINE_MIN_PANE = 480;
/** Narrowest usable search box, and the header width taken by title, padding and gaps. */
const SEARCH_BOX_MIN_WIDTH = 110;
const PREVIEW_HEADER_FIXED = 100;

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
  dropEffectStyle = "redact-swipe",
  profiles,
  activeProfileId,
  onSelectProfile,
  onOpenCreateProfile,
  onOpenManageProfile,
  onSetRules,
  onToggleSharedMapping,
  onChangeRedactionMode,
  onToggleAmountProportionalScale,
  onChangeAmountScaleCustomFactor,
  onRerollAmountScaleFactor,
  onToggleKeepEntitySuffix,
  amountScaleFactor = null,
  onOpenModelSettings,
  onSelectDoc,
  onToggleDocSelected,
  onToggleSelectAll,
  onAddBlankDoc,
  onPasteQuickRedact,
  onLoadSampleDocs,
  onAddFiles,
  onAddFolder,
  onDropLocalFiles,
  onRemoveDoc,
  onClearQueue,
  onUpdateDocContent,
  onConvertOfficeToPlainText,
  onRestoreOfficeFormat,
  onDismissSecret,
  onSelectToken,
  onIgnoreTokenOnce,
  sessionIgnoredTerms,
  sessionOnlyTermSet,
  sessionOnlyTerms = [],
  activeDictRaw,
  defaultDictRaw,
  onRestoreSessionIgnored,
  onAddToWhitelist,
  onSaveModelTermToDict,
  onQuickAddSelectionTerm,
  onQuickSessionRedactTerm,
  onQuickCustomReplaceTerm,
  onQuickSessionRedactBatch,
  onAddEntryToDict,
  onEditEntryInDict,
  onRemoveEntryFromDict,
  customTags,
  onOpenCustomTagSettings,
  reviewedTerms,
  reviewSignal,
  onMarkReviewed,
  onOpenDiscoverSheet,
  onAddAllDiscovered,
  onToggleAppendGuard,
  onCopyOriginal,
  onCopyRedacted,
  onOpenBatchExport,
  onOpenSourceFile,
  onRevealSourceFile,
  onReadOnlyEditAttempt,
  isRedactingSlow = false,
  loadProgress = null,
  onCancelLoadFiles,
  placeholderColorMode = "source",
  inDocSearchOpen = false,
  inDocSearchFocusTick = 0,
  onToggleInDocSearch,
  onCloseInDocSearch,
  anyModalOpen = false,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute("webkitdirectory", "");
      folderInputRef.current.setAttribute("directory", "");
    }
  }, []);
  const sourcePaneRef = useRef<HTMLElement>(null);
  const [pendingPlainTextDocId, setPendingPlainTextDocId] = useState<string | null>(null);
  const [conversionDiagOpen, setConversionDiagOpen] = useState(false);
  useEffect(() => {
    setConversionDiagOpen(false);
  }, [activeDocId]);
  const pendingPlainTextDoc = pendingPlainTextDocId
    ? docs.find((d) => d.id === pendingPlainTextDocId) ?? null
    : null;
  const previewPaneRef = useRef<HTMLElement>(null);
  const previewSurfaceRef = useRef<HTMLDivElement>(null);
  const previewScrollerRef = useRef<HTMLDivElement>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [sourceFilter, setSourceFilter] = useState<MatchSource | null>(null);
  const [selectionPopover, setSelectionPopover] = useState<SelectionPopoverState | null>(null);
  const selectionPopoverPaneRef = useRef<"source" | "preview" | "hit" | null>(null);
  const popoverHitRef = useRef<HTMLElement | null>(null);
  const [inspectorCatCode, setInspectorCatCode] = useState<string>("人");
  const [reviewCursor, setReviewCursor] = useState<number>(-1);
  const [reviewing, setReviewing] = useState(false);
  const [activeSuspect, setActiveSuspect] = useState<SuspectItem | null>(null);
  const [addDictDraft, setAddDictDraft] = useState<{
    mode: "suspect" | "session" | "edit";
    term: string;
    originalTerm?: string;
    catCode: string;
    aliases?: string[];
    customReplacement?: string;
    profileId?: string;
    suspectKey?: string;
  } | null>(null);
  const [inspectorAnchorSegIdx, setInspectorAnchorSegIdx] = useState<number | null>(null);
  const [inspectorPos, setInspectorPos] = useState<{
    left: number;
    top: number;
    placement: "below" | "above";
  } | null>(null);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const inspectorRafRef = useRef<number | null>(null);
  const decidedKeyRef = useRef<string | null>(null);
  const handledSignalRef = useRef(reviewSignal);
  const [scalePopOpen, setScalePopOpen] = useState(false);
  const [scalePopPos, setScalePopPos] = useState<{ left: number; top: number } | null>(null);
  const scaleBadgeRef = useRef<HTMLButtonElement>(null);
  const scalePopRef = useRef<HTMLDivElement>(null);

  const activeDoc = docs.find((d) => d.id === activeDocId) ?? null;
  const activeRes = activeDoc ? resultsMap[activeDoc.id] : undefined;
  const isReadOnlyOffice = Boolean(activeDoc?.sourcePath && isOfficeExt(activeDoc.ext));
  const hasSampleDocs = docs.some(isSampleDoc);
  const selectedCount = docs.filter((d) => d.selected).length;
  const enabledModels = models.filter((m) => m.installed && m.enabled && m.engineReady);

  const linkedPieces = useMemo(
    () => (activeRes ? redactionPieces(activeRes.segments) : null),
    [activeRes]
  );

  const scaleWhiteboxSample = useMemo(() => {
    const fallbackOrig = "4850.5万元";
    if (!activeRes) return { orig: fallbackOrig, fromDoc: false };
    for (const m of activeRes.mappings) {
      if (m.category !== "amount") continue;
      const numMatch = /\d+(?:,\d{3})*(?:\.\d+)?/.exec(m.orig);
      if (!numMatch) continue;
      const num = Number(numMatch[0].replace(/,/g, ""));
      if (!Number.isFinite(num) || num <= 0) continue;
      return { orig: m.orig, fromDoc: true };
    }
    return { orig: fallbackOrig, fromDoc: false };
  }, [activeRes]);

  const updateScalePopPosition = useCallback(() => {
    const anchor = scaleBadgeRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const popWidth = 316;
    const left = Math.max(8, Math.min(rect.right - popWidth, window.innerWidth - popWidth - 8));
    const top = Math.min(rect.bottom + 6, window.innerHeight - 260);
    setScalePopPos({ left, top });
  }, []);

  useEffect(() => {
    if (!rules.amountProportionalScale || rules.redactionMode === "mask") {
      setScalePopOpen(false);
    }
  }, [rules.amountProportionalScale, rules.redactionMode]);

  useEffect(() => {
    if (!scalePopOpen) return;
    updateScalePopPosition();
    const onPointerDown = (e: Event) => {
      const target = e.target as Node | null;
      if (scalePopRef.current?.contains(target) || scaleBadgeRef.current?.contains(target)) {
        return;
      }
      setScalePopOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setScalePopOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", updateScalePopPosition);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", updateScalePopPosition);
    };
  }, [scalePopOpen, updateScalePopPosition]);

  const openScalePopover = () => {
    if (!rules.amountProportionalScale || rules.redactionMode === "mask") return;
    setScalePopOpen((prev) => !prev);
  };
  useLinkedScroll({
    textareaRef: sourceTextareaRef,
    scrollerRef: previewScrollerRef,
    surfaceRef: previewSurfaceRef,
    pieces: linkedPieces,
    docKey: activeDocId,
  });

  const closeSelectionPopover = useCallback(() => {
    selectionPopoverPaneRef.current = null;
    setSelectionPopover(null);
  }, []);

  useEffect(() => {
    closeSelectionPopover();
    setSourceFilter(null);
    setReviewCursor(-1);
    setReviewing(false);
    setActiveSuspect(null);
    setInspectorAnchorSegIdx(null);
    setInspectorPos(null);
    decidedKeyRef.current = null;
  }, [activeDocId, closeSelectionPopover]);

  useEffect(() => {
    if (selectedMapping) {
      closeSelectionPopover();
      setActiveSuspect(null);
      setInspectorCatCode(defaultDictCodeForCategory(selectedMapping.category));
    } else if (!activeSuspect) {
      setInspectorAnchorSegIdx(null);
      setInspectorPos(null);
    }
  }, [selectedMapping, activeSuspect, closeSelectionPopover]);

  const repositionInspector = useCallback(() => {
    const pane = previewPaneRef.current;
    const surface = previewSurfaceRef.current;
    const scroller = previewScrollerRef.current;
    const card = inspectorRef.current;
    if (!pane || !surface || !scroller || !card || (!selectedMapping && !activeSuspect)) {
      return;
    }

    let anchorEl: Element | null = null;
    if (inspectorAnchorSegIdx !== null) {
      anchorEl = surface.querySelector(`[data-seg-idx="${inspectorAnchorSegIdx}"]`);
    }
    if (!anchorEl) {
      anchorEl = selectedMapping
        ? surface.querySelector(".tok.selected")
        : surface.querySelector(".suspect.selected");
    }
    if (!anchorEl) {
      setInspectorPos(null);
      return;
    }

    const paneRect = pane.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const anchorRect = anchorEl.getBoundingClientRect();
    if (paneRect.width === 0 || paneRect.height === 0) return;

    const cardWidth = card.offsetWidth || 332;
    const cardHeight = card.offsetHeight || 176;
    const discoverBar = pane.querySelector(".model-discover-bar") as HTMLElement | null;
    const bottomReserve = discoverBar ? discoverBar.offsetHeight + 10 : 12;
    const margin = 12;
    const gap = 8;
    const topMin = Math.max(8, scrollerRect.top - paneRect.top + 4);
    const maxBottom = paneRect.height - bottomReserve;

    const rawLeft = anchorRect.left - paneRect.left;
    const clampedLeft = Math.round(
      Math.max(margin, Math.min(paneRect.width - cardWidth - margin, rawLeft))
    );

    const belowTop = anchorRect.bottom - paneRect.top + gap;
    const aboveTop = anchorRect.top - paneRect.top - cardHeight - gap;

    let placement: "below" | "above" = "below";
    let top = belowTop;
    if (belowTop + cardHeight <= maxBottom) {
      placement = "below";
      top = Math.max(topMin, belowTop);
    } else if (aboveTop >= topMin) {
      placement = "above";
      top = aboveTop;
    } else {
      // Both sides tight: pick the side with more room and clamp within visible bounds
      const spaceBelow = maxBottom - (anchorRect.bottom - paneRect.top);
      const spaceAbove = anchorRect.top - paneRect.top - topMin;
      placement = spaceBelow >= spaceAbove ? "below" : "above";
      const targetTop = placement === "below" ? belowTop : aboveTop;
      top = Math.max(topMin, Math.min(maxBottom - cardHeight, targetTop));
    }

    const nextTop = Math.round(top);
    setInspectorPos((prev) =>
      prev && prev.left === clampedLeft && prev.top === nextTop && prev.placement === placement
        ? prev
        : { left: clampedLeft, top: nextTop, placement }
    );
  }, [selectedMapping, activeSuspect, inspectorAnchorSegIdx]);

  const scheduleRepositionInspector = useCallback(() => {
    if (inspectorRafRef.current !== null) {
      cancelAnimationFrame(inspectorRafRef.current);
    }
    inspectorRafRef.current = requestAnimationFrame(() => {
      inspectorRafRef.current = null;
      repositionInspector();
    });
  }, [repositionInspector]);

  useLayoutEffect(() => {
    if (!selectedMapping && !activeSuspect) return;
    repositionInspector();
  }, [
    selectedMapping,
    activeSuspect,
    inspectorAnchorSegIdx,
    discoveredTerms.length,
    repositionInspector,
  ]);

  useEffect(() => {
    if (!selectedMapping && !activeSuspect) return;
    window.addEventListener("resize", scheduleRepositionInspector);
    return () => {
      window.removeEventListener("resize", scheduleRepositionInspector);
      if (inspectorRafRef.current !== null) {
        cancelAnimationFrame(inspectorRafRef.current);
        inspectorRafRef.current = null;
      }
    };
  }, [selectedMapping, activeSuspect, scheduleRepositionInspector]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || selectionPopoverPaneRef.current === null) return;
      // One Esc closes the popover only; the search stays.
      e.stopPropagation();
      closeSelectionPopover();
    };
    const onSelectionChange = () => {
      // A search hit opens it without any selection.
      if (selectionPopoverPaneRef.current === "hit") return;
      if (document.activeElement?.closest(".selection-popover")) {
        return;
      }
      if (selectionPopoverPaneRef.current === "source") {
        const ta = sourceTextareaRef.current;
        if (!ta || ta.selectionStart === ta.selectionEnd) {
          closeSelectionPopover();
        }
        return;
      }
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        closeSelectionPopover();
      }
    };
    const onOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".selection-popover")) return;
      if (selectionPopoverPaneRef.current === "hit") closeSelectionPopover();
      if (selectionPopoverPaneRef.current === "source" && target !== sourceTextareaRef.current) {
        closeSelectionPopover();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("mousedown", onOutsideMouseDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("mousedown", onOutsideMouseDown);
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

  const pendingItems = useMemo(
    () => (activeRes ? reviewItems(activeRes.segments, reviewedTerms) : []),
    [activeRes, reviewedTerms]
  );

  const totalQueuePending = useMemo(
    () => countTotalPendingAcrossDocs(docs, resultsMap, reviewedTerms),
    [docs, resultsMap, reviewedTerms]
  );

  const pendingCrossDocFocusRef = useRef<{ docId: string; position: "first" | "last" } | null>(
    null
  );

  const [searchQuery, setSearchQuery] = useState("");
  const [searchScope, setSearchScope] = useState<"preview" | "source">("preview");
  const [searchMatchIdx, setSearchMatchIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const skipMatchScrollRef = useRef(false);

  // The search box lives in the preview header. When the optional items on the right leave too
  // little room, drop the total first (the per-source counts stay), then fold into the magnifier.
  const headerRightRef = useRef<HTMLDivElement>(null);
  const headerTotalRef = useRef<HTMLSpanElement>(null);
  const [searchInline, setSearchInline] = useState(false);
  const [totalHidden, setTotalHidden] = useState(false);
  const hasDocs = docs.length > 0;
  useLayoutEffect(() => {
    const pane = previewPaneRef.current;
    const right = headerRightRef.current;
    const total = headerTotalRef.current;
    if (!hasDocs || !pane || !right || !total) return;
    let rightWidth = 0;
    let totalWidth = 0;
    const measure = () => {
      // Hidden while searching: keep the last known widths.
      if (right.offsetParent) {
        if (total.offsetParent) totalWidth = total.offsetWidth + 8;
        rightWidth = right.offsetWidth + (total.offsetParent ? 0 : totalWidth);
      }
      const room = pane.clientWidth - PREVIEW_HEADER_FIXED - rightWidth;
      const inline =
        pane.clientWidth >= SEARCH_INLINE_MIN_PANE && room + totalWidth >= SEARCH_BOX_MIN_WIDTH;
      setSearchInline(inline);
      setTotalHidden(inline && room < SEARCH_BOX_MIN_WIDTH);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(right);
    return () => observer.disconnect();
  }, [hasDocs]);

  const searching = searchQuery.trim() !== "" || (inDocSearchOpen && !searchInline);
  const endSearch = useCallback(() => {
    setSearchQuery("");
    setSearchScope("preview");
    searchInputRef.current?.blur();
    onCloseInDocSearch?.();
  }, [onCloseInDocSearch]);

  useEffect(() => {
    if (!hasDocs) setSearchQuery("");
  }, [hasDocs]);

  const previewSearchCount = useMemo(
    () =>
      searchQuery.trim()
        ? countPreviewSearchMatches(activeRes?.segments, searchQuery)
        : 0,
    [activeRes?.segments, searchQuery]
  );

  const sourceSearchMatches = useMemo(
    () =>
      searchQuery.trim() && activeDoc
        ? findTextMatches(activeDoc.content, searchQuery)
        : [],
    [activeDoc, searchQuery]
  );

  const activeSearchCount =
    searchScope === "preview" ? previewSearchCount : sourceSearchMatches.length;

  useEffect(() => {
    if (!inDocSearchOpen) return;
    const t = window.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(t);
  }, [inDocSearchOpen, inDocSearchFocusTick]);

  useEffect(() => {
    setSearchMatchIdx(0);
  }, [searchQuery, searchScope, activeDocId]);

  useEffect(() => {
    // The clicked hit is already in view, and moving it would close its popover.
    const skipScroll = skipMatchScrollRef.current;
    skipMatchScrollRef.current = false;
    if (skipScroll || !searchQuery.trim() || activeSearchCount === 0) return;
    const safeIdx = Math.min(searchMatchIdx, activeSearchCount - 1);
    if (searchScope === "preview") {
      const target = previewSurfaceRef.current?.querySelector<HTMLElement>(
        `[data-preview-match-idx="${safeIdx}"]`
      );
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      const span = sourceSearchMatches[safeIdx];
      const textarea = sourceTextareaRef.current;
      if (span && textarea) {
        const rect = measureTextareaSelectionRect(textarea, span.start, span.end);
        if (rect) {
          const targetTop = Math.max(0, rect.top - textarea.clientHeight * 0.4);
          textarea.scrollTo({ top: targetTop, behavior: "smooth" });
        }
      }
    }
  }, [searchQuery, searchScope, searchMatchIdx, activeSearchCount, sourceSearchMatches]);

  const stepSearchMatch = useCallback(
    (delta: 1 | -1) => {
      if (activeSearchCount === 0) return;
      setSearchMatchIdx((prev) => (prev + delta + activeSearchCount) % activeSearchCount);
    },
    [activeSearchCount]
  );

  const focusItem = useCallback(
    (index: number) => {
      const item = pendingItems[index];
      if (!item) return;
      setReviewCursor(index);
      setInspectorAnchorSegIdx(item.segIdx);
      setActiveSuspect(item.kind === "suspect" ? item.suspect : null);
      onSelectToken(item.kind === "token" ? item.entry : null);
      previewSurfaceRef.current
        ?.querySelector(`[data-seg-idx="${item.segIdx}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
      scheduleRepositionInspector();
    },
    [pendingItems, onSelectToken, scheduleRepositionInspector]
  );

  const jumpToPending = useCallback(
    (delta: 1 | -1) => {
      const total = pendingItems.length;
      if (total === 0) {
        const cross = findNextPendingDoc(docs, resultsMap, reviewedTerms, activeDocId, delta);
        if (cross && cross.docId !== activeDocId) {
          pendingCrossDocFocusRef.current = { docId: cross.docId, position: cross.position };
          setReviewing(true);
          onSelectDoc(cross.docId);
        }
        return;
      }

      const atEndGoingForward = delta > 0 && reviewCursor >= total - 1;
      const atStartGoingBackward = delta < 0 && reviewCursor === 0;
      if (atEndGoingForward || atStartGoingBackward) {
        const cross = findNextPendingDoc(docs, resultsMap, reviewedTerms, activeDocId, delta);
        if (cross && cross.docId !== activeDocId) {
          pendingCrossDocFocusRef.current = { docId: cross.docId, position: cross.position };
          setReviewing(true);
          onSelectDoc(cross.docId);
          return;
        }
      }

      setReviewing(true);
      focusItem(
        reviewCursor < 0 ? (delta > 0 ? 0 : total - 1) : (reviewCursor + delta + total) % total
      );
    },
    [
      activeDocId,
      docs,
      focusItem,
      onSelectDoc,
      pendingItems.length,
      resultsMap,
      reviewCursor,
      reviewedTerms,
    ]
  );

  useEffect(() => {
    const req = pendingCrossDocFocusRef.current;
    if (!req || req.docId !== activeDocId || pendingItems.length === 0) return;
    pendingCrossDocFocusRef.current = null;
    setReviewing(true);
    focusItem(req.position === "first" ? 0 : pendingItems.length - 1);
  }, [activeDocId, pendingItems, focusItem]);

  const closeReview = useCallback(() => {
    setReviewing(false);
    setActiveSuspect(null);
    decidedKeyRef.current = null;
  }, []);

  // Esc closes an open detail popover first, then ends the search.
  useEffect(() => {
    if (!searching || anyModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      if (selectionPopover || scalePopOpen) return;
      e.preventDefault();
      if (selectedMapping || activeSuspect) {
        onSelectToken(null);
        closeReview();
        return;
      }
      endSearch();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    searching,
    anyModalOpen,
    selectionPopover,
    scalePopOpen,
    activeSuspect,
    selectedMapping,
    onSelectToken,
    closeReview,
    endSearch,
  ]);

  // A decision drops the term from the list, sometimes only after the engine has run again. While
  // stepping through the list, move on to whatever took its place.
  useEffect(() => {
    const decided = decidedKeyRef.current;
    if (decided === null || pendingItems.some((i) => i.key === decided)) return;
    decidedKeyRef.current = null;
    if (pendingItems.length === 0) {
      setReviewCursor(-1);
      const nextDoc = findNextPendingDoc(docs, resultsMap, reviewedTerms, activeDocId, 1);
      if (nextDoc && nextDoc.docId !== activeDocId) {
        pendingCrossDocFocusRef.current = { docId: nextDoc.docId, position: "first" };
        onSelectDoc(nextDoc.docId);
      } else {
        closeReview();
      }
    } else {
      focusItem(Math.min(Math.max(reviewCursor, 0), pendingItems.length - 1));
    }
  }, [pendingItems, reviewCursor, focusItem, closeReview, docs, resultsMap, reviewedTerms, activeDocId, onSelectDoc]);

  const decide = (key: string, apply: () => void) => {
    setActiveSuspect(null);
    if (reviewing) decidedKeyRef.current = key;
    apply();
  };

  useEffect(() => {
    if (reviewSignal === handledSignalRef.current || pendingItems.length === 0) return;
    handledSignalRef.current = reviewSignal;
    setReviewing(true);
    focusItem(0);
  }, [reviewSignal, pendingItems, focusItem]);

  useEffect(() => {
    if (totalQueuePending === 0 || addDictDraft !== null || anyModalOpen) return;
    const onArrowKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      jumpToPending(e.key === "ArrowDown" ? 1 : -1);
    };
    window.addEventListener("keydown", onArrowKey);
    return () => window.removeEventListener("keydown", onArrowKey);
  }, [jumpToPending, totalQueuePending, addDictDraft, anyModalOpen]);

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
    if (rect.width === 0 && rect.height === 0) {
      closeSelectionPopover();
      return;
    }

    onSelectToken(null);
    selectionPopoverPaneRef.current = "preview";
    setSelectionPopover({
      pane: "preview",
      term: validTerm,
      ...placePopover(rect, pane),
    });
  }, [closeSelectionPopover, onSelectToken]);

  /** Opens the same popover for a search hit, without selecting the text. */
  const openHitPopover = useCallback(
    (hit: HTMLElement, viaKeyboard: boolean) => {
      const pane = previewPaneRef.current;
      const term = validatePreviewSelectionText(hit.textContent ?? "");
      if (!pane || !term) return;
      onSelectToken(null);
      setReviewing(false);
      setActiveSuspect(null);
      selectionPopoverPaneRef.current = "hit";
      popoverHitRef.current = hit;
      setSelectionPopover({
        pane: "preview",
        term,
        ...placePopover(hit.getBoundingClientRect(), pane),
        fromHit: true,
        viaKeyboard,
      });
    },
    [onSelectToken]
  );

  const closeHitPopover = useCallback(() => {
    if (selectionPopoverPaneRef.current === "hit") closeSelectionPopover();
  }, [closeSelectionPopover]);

  /** Linked scrolling can still move the text after the popover opens, so keep it next to its hit. */
  const followHit = useCallback(() => {
    const hit = popoverHitRef.current;
    const pane = previewPaneRef.current;
    const view = previewScrollerRef.current?.getBoundingClientRect();
    const rect = hit?.isConnected ? hit.getBoundingClientRect() : null;
    if (!pane || !view || !rect || rect.bottom <= view.top || rect.top >= view.bottom) {
      closeSelectionPopover();
      return;
    }
    setSelectionPopover((prev) => (prev?.fromHit ? { ...prev, ...placePopover(rect, pane) } : prev));
  }, [closeSelectionPopover]);

  const openCurrentHit = useCallback(() => {
    if (searchScope !== "preview" || previewSearchCount === 0) return;
    const hit = previewSurfaceRef.current?.querySelector<HTMLElement>(
      `[data-preview-match-idx="${Math.min(searchMatchIdx, previewSearchCount - 1)}"]`
    );
    if (!hit) return;
    // End a smooth scroll that is still running.
    const scroller = previewScrollerRef.current;
    scroller?.scrollTo({ top: scroller.scrollTop, behavior: "instant" });
    hit.scrollIntoView({ behavior: "instant", block: "nearest" });
    if (hit.classList.contains("can-redact")) openHitPopover(hit, true);
    else hit.closest<HTMLElement>("[data-seg-idx]")?.click();
  }, [searchScope, previewSearchCount, searchMatchIdx, openHitPopover]);

  const dismissSelectionPopover = useCallback(() => {
    if (selectionPopover?.viaKeyboard) searchInputRef.current?.focus();
    closeSelectionPopover();
  }, [selectionPopover, closeSelectionPopover]);

  const readOnlyToastCooldownRef = useRef(0);

  const handleSourceClick = useCallback(() => {
    const textarea = sourceTextareaRef.current;
    if (!textarea || !activeRes) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (start === null || end === null || start !== end) return;
    let offset = 0;
    for (let idx = 0; idx < activeRes.segments.length; idx += 1) {
      const seg = activeRes.segments[idx];
      const len = seg.kind === "token" ? seg.orig.length : seg.text.length;
      if (start >= offset && start <= offset + len) {
        if (seg.kind === "suspect" && !reviewedTerms.has(seg.text)) {
          closeSelectionPopover();
          onSelectToken(null);
          setReviewing(false);
          setInspectorAnchorSegIdx(idx);
          setActiveSuspect({
            text: seg.text,
            category: seg.category,
            reason: seg.reason,
          });
          const el = previewSurfaceRef.current?.querySelector<HTMLElement>(
            `[data-seg-idx="${idx}"]`
          );
          el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
        break;
      }
      offset += len;
    }
  }, [activeRes, closeSelectionPopover, onSelectToken, reviewedTerms]);

  const handleSourceKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (!isReadOnlyOffice || !onReadOnlyEditAttempt) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const isEditKey =
        e.key.length === 1 ||
        e.key === "Backspace" ||
        e.key === "Delete" ||
        e.key === "Enter";
      if (!isEditKey) return;
      const now = Date.now();
      if (now - readOnlyToastCooldownRef.current < 4000) return;
      readOnlyToastCooldownRef.current = now;
      onReadOnlyEditAttempt(activeDoc?.sourcePath, activeDoc?.ext);
    },
    [activeDoc?.ext, activeDoc?.sourcePath, isReadOnlyOffice, onReadOnlyEditAttempt]
  );

  const handleSourceSelection = useCallback(() => {
    const textarea = sourceTextareaRef.current;
    const pane = sourcePaneRef.current;
    if (!textarea || !pane || textarea.disabled) {
      closeSelectionPopover();
      return;
    }
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (start === null || end === null || start >= end) {
      closeSelectionPopover();
      return;
    }
    const rawText = textarea.value.slice(start, end);
    const validTerm = validatePreviewSelectionText(rawText);
    if (!validTerm) {
      closeSelectionPopover();
      return;
    }
    const rect = measureTextareaSelectionRect(textarea, start, end);
    if (!rect) {
      closeSelectionPopover();
      return;
    }
    onSelectToken(null);
    setActiveSuspect(null);
    selectionPopoverPaneRef.current = "source";
    setSelectionPopover({
      pane: "source",
      term: validTerm,
      ...placePopover(rect, pane),
    });
  }, [closeSelectionPopover, onSelectToken]);

  const clearSelectionRange = useCallback((pane: "source" | "preview") => {
    if (pane === "source") {
      const ta = sourceTextareaRef.current;
      if (ta) {
        const collapseAt = ta.selectionEnd;
        ta.setSelectionRange(collapseAt, collapseAt);
      }
    } else {
      window.getSelection()?.removeAllRanges();
    }
  }, []);

  const handlePickSelectionCategory = (catCode: string) => {
    if (!selectionPopover) return;
    const { term, pane } = selectionPopover;
    dismissSelectionPopover();
    clearSelectionRange(pane);
    onQuickAddSelectionTerm(term, catCode);
  };

  const handlePickSelectionSessionOnly = () => {
    if (!selectionPopover) return;
    const { term, pane } = selectionPopover;
    const category = sessionCategoryOf(term);
    dismissSelectionPopover();
    clearSelectionRange(pane);
    onQuickSessionRedactTerm(term, category, category === "term" ? SESSION_TEMP_CODE : undefined);
  };

  const handlePickSelectionCustomReplace = (replacement: string, persistToDict: boolean) => {
    if (!selectionPopover) return;
    const { term, pane } = selectionPopover;
    dismissSelectionPopover();
    clearSelectionRange(pane);
    onQuickCustomReplaceTerm(term, replacement, persistToDict);
  };

  const popoverScope = useMemo(() => {
    const term = selectionPopover?.term;
    if (!term) return { scope: { total: 0, here: 0 }, insideNumbersOnly: false };
    const scope = openScope(resultsMap, activeDocId, term, sessionCategoryOf(term));
    return {
      scope,
      insideNumbersOnly:
        scope.total === 0 && openScope(resultsMap, activeDocId, term, "custom").total > 0,
    };
  }, [selectionPopover?.term, resultsMap, activeDocId]);

  const selectionGuardCorpusText = useMemo(() => {
    if (rules.sharedMapping) {
      return docs.map((d) => d.content).join("\n");
    }
    return activeDoc?.content ?? "";
  }, [rules.sharedMapping, docs, activeDoc]);

  const selectionUsedTokensMap = useMemo(() => {
    const map = new Map<string, string>();
    const list = rules.sharedMapping
      ? Object.values(resultsMap).flatMap((r) => r.mappings)
      : activeRes?.mappings ?? [];
    for (const m of list) {
      if (m.token && !map.has(m.token)) {
        map.set(m.token, m.orig);
      }
    }
    return map;
  }, [rules.sharedMapping, resultsMap, activeRes]);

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

  const isBaselineOnlyModel =
    offlineModelEnabled &&
    enabledModels.length === 1 &&
    enabledModels[0].id === "astrlink";

  const modelPillText = !offlineModelEnabled
    ? "离线模型：已关闭"
    : enabledModels.length > 1
    ? `本地模型 · ${enabledModels.length} 个`
    : isBaselineOnlyModel
    ? "基础识别 · 就绪"
    : enabledModels.length === 1
    ? "本地模型 · 就绪"
    : "本地模型 · 未启用";

  const modelPillTooltip = !offlineModelEnabled
    ? "离线模型已关闭（当前仅词库 + 正则），点击管理本地模型"
    : enabledModels.length > 1
    ? `已融合 ${enabledModels.length} 个本地模型：${enabledModels
        .map((m) => `${m.name} (${m.size})`)
        .join("、")}，点击管理`
    : isBaselineOnlyModel
    ? "当前仅启用内置人名基线（0 MB，仅辅助识别中文人名）；如需增强无后缀开放域机构识别，点击下载中文 NER 本地模型"
    : enabledModels.length === 1
    ? `当前本地模型：${enabledModels[0].name} (${enabledModels[0].size})${
        neuralBackendSummary ? ` · ${neuralBackendSummary.text}` : ""
      }，点击管理`
    : "尚未启用本地模型，点击前往设置启用或下载";

  const showSecretBanner =
    activeDoc &&
    activeRes &&
    activeRes.secretHits.length > 0 &&
    !dismissedSecrets[activeDoc.id];

  const isEmptyQueue = docs.length === 0;

  return (
    <div className="main-area">
      <div className="rule-bar" data-testid="rule-bar">
        <RuleSwitches rules={rules} onSetRules={onSetRules} />

        <div className="rule-bar-right">
          <ProfileSwitcher
            profiles={profiles}
            activeProfileId={activeProfileId}
            onSelectProfile={onSelectProfile}
            onOpenCreate={onOpenCreateProfile}
            onOpenManage={onOpenManageProfile}
            testIdPrefix="profile"
          />
          <button
            className="model-pill"
            data-testid="model-status-pill"
            onClick={onOpenModelSettings}
            title={modelPillTooltip}
          >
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

      <div className={`batch-shell${isEmptyQueue ? " batch-shell-empty-merged" : ""}`}>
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
                  title={
                    hasSampleDocs
                      ? "清空示例文档"
                      : "清空待处理队列（保留会话还原映射）"
                  }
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
              accept=".docx,.doc,.wps,.xlsx,.xls,.et,.pptx,.ppt,.dps,.csv,.pdf,.md,.markdown,.txt"
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onDropLocalFiles(e.target.files);
                  e.target.value = "";
                }
              }}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              data-testid="redact-folder-input"
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onDropLocalFiles(e.target.files, true);
                  e.target.value = "";
                }
              }}
            />
            <div
              className={`dropzone ${docs.length === 0 ? "dropzone-empty" : ""} ${
                isDraggingFile ? "drag-over" : ""
              }`}
              data-tour="import"
              data-drop-style={dropEffectStyle}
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
                  onDropLocalFiles(e.dataTransfer.files, false, { x: e.clientX, y: e.clientY });
                }
              }}
            >
              {isDraggingFile
                ? "松开即可导入文件或文件夹至待脱敏队列"
                : "拖入文件/文件夹或点此添加：.docx/.doc · .xlsx/.xls · .pptx/.ppt · .wps/.et/.dps · .csv/.md/.txt · 文字版 .pdf"}
            </div>
            <div className="queue-top-actions">
              <button
                type="button"
                className="btn btn-sm"
                data-testid="redact-add-files-btn"
                onClick={() => {
                  if ("__TAURI_INTERNALS__" in window) {
                    onAddFiles();
                  } else {
                    fileInputRef.current?.click();
                  }
                }}
              >
                选择文件
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="redact-add-folder-btn"
                onClick={() => {
                  if ("__TAURI_INTERNALS__" in window) {
                    onAddFolder();
                  } else {
                    folderInputRef.current?.click();
                  }
                }}
              >
                选择文件夹
              </button>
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

            {loadProgress && !loadProgress.done && (
              <div className="batch-load-progress" data-testid="batch-load-progress" role="status">
                <div className="batch-load-progress-row">
                  <span className="batch-load-progress-text">
                    正在导入 {loadProgress.current}/{Math.max(loadProgress.total, 1)}
                    {loadProgress.fileName ? `：${loadProgress.fileName}` : ""}
                  </span>
                  {onCancelLoadFiles && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost batch-load-cancel-btn"
                      data-testid="batch-load-cancel-btn"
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
              {docs.map((doc) => {
                const res = resultsMap[doc.id];
                const hitCount = res ? res.mappings.length : 0;
                const hasSecret = res && res.secretHits.length > 0;
                const suspectCount = countSuspects(res?.segments, reviewedTerms);
                const showFidelity =
                  Boolean(doc.sourcePath && isOfficeExt(doc.ext)) || Boolean(doc.originalOfficeSnapshot);
                const fidelityBadge = showFidelity
                  ? formatFidelityBadgeInfo(resolveDocFormatFidelity(doc), doc.ext)
                  : null;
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
                        <span className="nowrap">{hitCount} 处</span>
                        {fidelityBadge && (
                          <span
                            className={`fidelity-badge fidelity-${fidelityBadge.tone}`}
                            data-testid={`queue-fidelity-badge-${doc.id}`}
                            title={fidelityBadge.title}
                          >
                            {fidelityBadge.label}
                          </span>
                        )}
                        {suspectCount > 0 && (
                          <span className="pill-suspect tabular-nums">{suspectCount} 待确认</span>
                        )}
                        {hasSecret && <span className="pill-secret">含密级</span>}
                      </div>
                      {isPresentationExt(doc.ext) && (
                        <div className="queue-item-ppt-notice" data-testid="ppt-queue-image-notice">
                          <span className="ppt-notice-dot" aria-hidden="true" />
                          <span>幻灯片里图片/截图内的文字不会做打码处理</span>
                        </div>
                      )}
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
                onChange={() => onToggleSharedMapping()}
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

        {isEmptyQueue ? (
          <section
            className={`pane empty-workspace-pane${isDraggingFile ? " drag-over" : ""}`}
            data-testid="empty-workspace-pane"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (
                !("__TAURI_INTERNALS__" in window) &&
                e.dataTransfer.files &&
                e.dataTransfer.files.length > 0
              ) {
                onDropLocalFiles(e.dataTransfer.files, false, { x: e.clientX, y: e.clientY });
              }
            }}
          >
            <div className="empty-workspace-stage">
              <div
                className="empty-workspace-box"
                data-testid="empty-workspace-box"
                data-tour="preview"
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
                    <line x1="12" y1="18" x2="12" y2="12" />
                    <polyline points="9 15 12 12 15 15" />
                  </svg>
                </div>
                <div className="empty-workspace-title">
                  {isDraggingFile ? "松开即可导入文档" : "拖入文档即可开始脱敏"}
                </div>
                <p className="empty-workspace-desc">
                  支持 Word、Excel、PPT、WPS、PDF 与纯文本
                  <br />
                  全部在本机离线处理
                </p>
                <div className="empty-workspace-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid="empty-add-files-btn"
                    onClick={() => {
                      if ("__TAURI_INTERNALS__" in window) {
                        onAddFiles();
                      } else {
                        fileInputRef.current?.click();
                      }
                    }}
                  >
                    选择文档
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="empty-load-sample-btn"
                    onClick={onLoadSampleDocs}
                  >
                    加载示例文档
                  </button>
                </div>
              </div>
            </div>
          </section>
        ) : (
          <>
        <section className="pane" ref={sourcePaneRef}>
          <div className="pane-header">
            <span className="pane-title">
              原文 · {activeDoc ? activeDoc.name : "未选择文档"}
            </span>
            <span className="pane-meta" data-testid="source-selection-hint">
              {activeDoc ? `${activeDoc.content.length} 字` : ""}
            </span>
          </div>
          {activeDoc && (isReadOnlyOffice || isPresentationExt(activeDoc.ext)) && (() => {
            const fidelity = resolveDocFormatFidelity(activeDoc);
            const hasImageNotice =
              isPresentationExt(activeDoc.ext) || Boolean(activeDoc.warning?.includes("张图片"));
            const badge = formatFidelityBadgeInfo(fidelity, activeDoc.ext);
            const showDiagTrigger = Boolean(
              activeDoc.conversionDiag || isLegacyOfficeExt(activeDoc.ext)
            );
            const barToneClass = hasImageNotice
              ? "is-ppt-notice"
              : fidelity === "converted_full"
              ? "is-com-exact"
              : fidelity === "structured_builtin"
              ? "is-struct-rebuilt"
              : fidelity === "degraded_table_only"
              ? "is-degraded-legacy"
              : "";
            const barText =
              isLegacyOfficeExt(activeDoc.ext)
                ? legacyBarText(
                    activeDoc.ext,
                    fidelity,
                    activeDoc.conversionDiag?.converter,
                    hasImageNotice && fidelity === "converted_full"
                  )
                : activeDoc.warning ??
                  (isPresentationExt(activeDoc.ext)
                    ? "仅处理幻灯片可选中文字，幻灯片里图片/截图内的文字不会做打码处理；导出时按原 XML 结构安全替换。"
                    : "原格式文件默认只读，导出时直接按原 XML 保留表格与排版安全替换");
            return (
              <>
                <div
                  className={`office-readonly-bar ${barToneClass}`}
                  data-testid={
                    isPresentationExt(activeDoc.ext)
                      ? "ppt-image-notice-bar"
                      : hasImageNotice
                      ? "docx-image-notice-bar"
                      : "office-readonly-bar"
                  }
                >
                  <span className="office-readonly-bar-main">
                    <span
                      className={`fidelity-badge fidelity-${badge.tone}`}
                      data-testid="active-office-fidelity-badge"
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
                        data-testid="conversion-diag-toggle-btn"
                        aria-expanded={conversionDiagOpen}
                        onClick={() => setConversionDiagOpen((v) => !v)}
                      >
                        详情
                      </button>
                    )}
                  </span>
                  {isReadOnlyOffice && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="convert-office-to-text-btn"
                      title="仅当必须手改原文时使用；转换后将导出为 .txt（可随时恢复原格式）"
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
              data-testid="office-converted-plaintext-bar"
            >
              <span className="office-readonly-bar-main">
                <span className="fidelity-badge fidelity-plain">已转纯文本 (.txt)</span>
                <span>
                  当前为纯文本可编辑副本，导出将为 .txt 且不保留原 .{activeDoc.originalOfficeSnapshot.ext} 表格与排版。
                </span>
              </span>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="restore-office-format-btn"
                onClick={() => onRestoreOfficeFormat?.(activeDoc.id)}
              >
                恢复原格式 (.{activeDoc.originalOfficeSnapshot.ext})
              </button>
            </div>
          )}
          <div className="pane-body">
            {activeDoc && activeRes && (
              <SourceBackdrop
                textareaRef={sourceTextareaRef}
                content={activeDoc.content}
                segments={activeRes.segments}
                readOnly={isReadOnlyOffice}
                selectedToken={selectedMapping?.token ?? null}
                selectedSuspect={activeSuspect?.text ?? null}
                sourceFilter={sourceFilter}
                reviewedTerms={reviewedTerms}
                sessionOnlyTermSet={sessionOnlyTermSet}
                placeholderColorMode={placeholderColorMode}
                redactionMode={rules.redactionMode}
                searchQuery={searchScope === "source" ? searchQuery : ""}
                activeSearchIndex={
                  searchScope === "source" && sourceSearchMatches.length > 0
                    ? Math.min(searchMatchIdx, sourceSearchMatches.length - 1)
                    : -1
                }
              />
            )}
            <textarea
              ref={sourceTextareaRef}
              className={`editor-textarea ${isReadOnlyOffice ? "readonly" : ""} ${
                activeDoc && activeRes ? "over-backdrop" : ""
              }`}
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
                closeSelectionPopover();
                if (activeDoc && !isReadOnlyOffice) {
                  onUpdateDocContent(activeDoc.id, e.target.value);
                }
              }}
              onMouseUp={handleSourceSelection}
              onClick={handleSourceClick}
              onKeyDown={handleSourceKeyDown}
              onKeyUp={(e) => {
                if (e.key === "Escape") {
                  closeSelectionPopover();
                  return;
                }
                handleSourceSelection();
              }}
              onScroll={() => {
                // Linked scrolling moves this pane too; that must not close the preview's popover.
                if (selectionPopoverPaneRef.current === "source") closeSelectionPopover();
              }}
              onContextMenu={closeSelectionPopover}
            />
          </div>
          {selectionPopover?.pane === "source" && (
            <SelectionPopover
              pane="source"
              term={selectionPopover.term}
              left={selectionPopover.left}
              top={selectionPopover.top}
              placement={selectionPopover.placement}
              scope={popoverScope.scope}
              insideNumbersOnly={popoverScope.insideNumbersOnly}
              docCount={docs.length}
              autoFocus={selectionPopover.viaKeyboard}
              onDismiss={dismissSelectionPopover}
              rules={rules}
              amountScaleFactor={amountScaleFactor}
              customTags={customTags}
              corpusText={selectionGuardCorpusText}
              usedTokensMap={selectionUsedTokensMap}
              onPickCategory={handlePickSelectionCategory}
              onPickSessionOnly={handlePickSelectionSessionOnly}
              onPickCustomReplace={handlePickSelectionCustomReplace}
              onOpenManageCustomTags={() => {
                closeSelectionPopover();
                clearSelectionRange("source");
                onOpenCustomTagSettings();
              }}
            />
          )}
          <div className="pane-footer">
            <span
              className="pane-meta"
              title={
                isReadOnlyOffice
                  ? "导出按原文件 XML 安全替换（含页眉页脚、文本框、批注修订，并清理作者与文档属性）"
                  : "纯文本 / Markdown 导出将输出您当前编辑后的脱敏文本"
              }
            >
              {isReadOnlyOffice
                ? "导出按原文件 XML 安全替换（含页眉页脚、文本框、批注修订，并清理作者与文档属性）"
                : "纯文本 / Markdown 导出将输出您当前编辑后的脱敏文本"}
            </span>
            <button className="btn btn-sm" disabled={!activeDoc} onClick={onCopyOriginal}>
              复制原文
            </button>
          </div>
        </section>

        <section className="pane" ref={previewPaneRef}>
          <div className="pane-header">
            {(searchInline || !searching) && <span className="pane-title">脱敏预览</span>}
            {(searchInline || searching) && (
              <div
                className={`indoc-search${searching ? " searching" : ""}`}
                role="search"
                aria-label="文内快速查词"
              >
                <input
                  ref={searchInputRef}
                  type="text"
                  className="input indoc-search-input"
                  data-testid="indoc-search-input"
                  aria-label="查词"
                  placeholder="查词，防遗漏"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Escape" && !searching) endSearch();
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    if (e.metaKey || e.ctrlKey) {
                      openCurrentHit();
                      return;
                    }
                    stepSearchMatch(e.shiftKey ? -1 : 1);
                  }}
                />
                {searching && (
                  <>
                    <div className="indoc-search-scope" role="group" aria-label="查找范围">
                      <button
                        type="button"
                        className={`indoc-scope-btn${searchScope === "preview" ? " active" : ""}`}
                        data-testid="indoc-search-scope-preview"
                        onClick={() => setSearchScope("preview")}
                      >
                        预览{searchQuery.trim() ? ` ${previewSearchCount}` : ""}
                      </button>
                      <button
                        type="button"
                        className={`indoc-scope-btn${searchScope === "source" ? " active" : ""}`}
                        data-testid="indoc-search-scope-source"
                        onClick={() => setSearchScope("source")}
                      >
                        原文{searchQuery.trim() ? ` ${sourceSearchMatches.length}` : ""}
                      </button>
                    </div>
                    <span className="indoc-search-count tabular-nums" data-testid="indoc-search-count">
                      {searchQuery.trim()
                        ? activeSearchCount > 0
                          ? `${Math.min(searchMatchIdx + 1, activeSearchCount)}/${activeSearchCount}`
                          : "0 命中"
                        : ""}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost indoc-nav-btn"
                      data-testid="indoc-search-prev"
                      aria-label="上一处命中"
                      disabled={activeSearchCount === 0}
                      onClick={() => stepSearchMatch(-1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost indoc-nav-btn"
                      data-testid="indoc-search-next"
                      aria-label="下一处命中"
                      disabled={activeSearchCount === 0}
                      onClick={() => stepSearchMatch(1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost indoc-close-btn"
                      data-testid="indoc-search-close"
                      aria-label="结束查词"
                      onClick={endSearch}
                    >
                      ✕
                    </button>
                  </>
                )}
              </div>
            )}
            <div className="preview-header-right" ref={headerRightRef} hidden={searching}>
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
              {(pendingItems.length > 0 || totalQueuePending > 0) && (
                <button
                  type="button"
                  className="btn btn-sm low-conf-nav-btn tabular-nums"
                  data-testid="next-low-conf-btn"
                  title="逐条查看待确认内容（支持 ↑/↓ 键跨文档连续跳转）"
                  onClick={() => jumpToPending(1)}
                >
                  {pendingItems.length > 0
                    ? `下一处待确认 (${reviewCursor >= 0 ? `${Math.min(reviewCursor + 1, pendingItems.length)}/` : ""}${pendingItems.length})`
                    : `下一份待确认 (${totalQueuePending})`}
                </button>
              )}
              {sessionIgnoredTerms.size > 0 && (
                <button
                  type="button"
                  className="btn btn-sm session-ignored-pill tabular-nums"
                  data-testid="session-ignored-restore-btn"
                  title={`本次会话已临时忽略：${Array.from(sessionIgnoredTerms).join("、")}（点击全部恢复脱敏）`}
                  onClick={onRestoreSessionIgnored}
                >
                  本次忽略 {sessionIgnoredTerms.size} 处 ↺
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
              <span className="pane-meta tabular-nums" ref={headerTotalRef} hidden={totalHidden}>
                本份识别 {activeRes ? activeRes.mappings.length : 0} 处
              </span>
            </div>
          </div>

          <div className="preview-mode-strip" data-testid="preview-mode-strip">
            <div className="mode-seg-group" role="group" aria-label="脱敏输出模式">
              <button
                type="button"
                className={`mode-seg-btn ${rules.redactionMode === "placeholder" ? "active" : ""}`}
                data-testid="mode-btn-placeholder"
                title="占位符替换（如 张明远 → 〔人01〕），抗 AI 改写最强，100% 可逆"
                onClick={() => onChangeRedactionMode("placeholder")}
              >
                占位符
              </button>
              <button
                type="button"
                className={`mode-seg-btn mode-synthetic ${rules.redactionMode === "synthetic" ? "active" : ""}`}
                data-testid="mode-btn-synthetic"
                title="仿真替换（如 张明远 → 林致远，覆盖姓名、机构、地址、号码、日期与文号），AI 阅读更自然且可无损还原"
                onClick={() => onChangeRedactionMode("synthetic")}
              >
                仿真替换
              </button>
              <button
                type="button"
                className={`mode-seg-btn mode-mask ${rules.redactionMode === "mask" ? "active" : ""}`}
                data-testid="mode-btn-mask"
                title="用星号遮住原文，导出后无法还原，也不生成还原钥匙。适合公示或截图"
                onClick={() => onChangeRedactionMode("mask")}
              >
                不可逆掩码
              </button>
            </div>

            {rules.redactionMode !== "mask" && (
              <>
                <label
                  className={`mode-scale-chip ${rules.keepEntitySuffix ? "active" : ""}`}
                  data-testid="keep-suffix-label"
                  title="同时作用于占位符与仿真替换模式：开启后，仿真模式保留法定机构前缀（如「中国共产党」）及行业/机构/行政级别/小区楼宇/职务等通用后缀，占位符模式保留通用类型后缀；人名姓氏、地名、证件号绝不保留。关闭后切为强隐匿全脱，完整原文始终支持 100% 无损还原"
                >
                  <input
                    type="checkbox"
                    data-testid="keep-suffix-toggle"
                    checked={rules.keepEntitySuffix}
                    onChange={(e) => onToggleKeepEntitySuffix(e.target.checked)}
                  />
                  <span>保留前后缀</span>
                </label>

                <div
                  className={`mode-scale-chip ${rules.amountProportionalScale ? "active" : ""}`}
                  data-testid="amount-scale-label"
                  title="将原文中的金额按设定比例统一放大或缩小（还原时自动换回原值，点右侧倍率可修改）"
                >
                  <label className="mode-scale-chip-check">
                    <input
                      type="checkbox"
                      data-testid="amount-scale-toggle"
                      checked={rules.amountProportionalScale}
                      onChange={(e) => onToggleAmountProportionalScale(e.target.checked)}
                    />
                    <span>金额缩放</span>
                  </label>
                  {rules.amountProportionalScale && typeof amountScaleFactor === "number" && (
                    <button
                      ref={scaleBadgeRef}
                      type="button"
                      className={`mode-scale-factor editable ${scalePopOpen ? "open" : ""}`}
                      data-testid="amount-scale-badge"
                      aria-expanded={scalePopOpen}
                      title={
                        rules.amountScaleCustomFactor !== null
                          ? `当前自定义倍率 ×${formatScaleFactor(amountScaleFactor)}（点击修改或切回自动倍率）`
                          : `当前自动倍率 ×${formatScaleFactor(amountScaleFactor)}（点击自定义倍率或换一个）`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        openScalePopover();
                      }}
                    >
                      {rules.amountScaleCustomFactor !== null && (
                        <span
                          className="mode-scale-custom-dot"
                          data-testid="amount-scale-custom-dot"
                          aria-hidden="true"
                        />
                      )}
                      ×{formatScaleFactor(amountScaleFactor)}
                    </button>
                  )}
                </div>
              </>
            )}

            {scalePopOpen &&
              scalePopPos &&
              rules.amountProportionalScale &&
              rules.redactionMode !== "mask" &&
              typeof amountScaleFactor === "number" && (
                <div
                  ref={scalePopRef}
                  className="scale-popover"
                  data-testid="amount-scale-popover"
                  role="dialog"
                  aria-label="自定义金额缩放倍率"
                  style={{ left: scalePopPos.left, top: scalePopPos.top }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="scale-popover-head">
                    <span className="scale-popover-title">金额缩放倍率</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setScalePopOpen(false)}
                    >
                      完成
                    </button>
                  </div>
                  <AmountScaleControl
                    variant="popover"
                    activeFactor={amountScaleFactor}
                    customFactorFixed={rules.amountScaleCustomFactor}
                    sampleOrig={scaleWhiteboxSample.orig}
                    sampleLabel={scaleWhiteboxSample.fromDoc ? "本文示例：" : "脱敏示例："}
                    showWhiteboxNote
                    onChangeCustomFactor={onChangeAmountScaleCustomFactor}
                    onReroll={onRerollAmountScaleFactor}
                    testIds={{
                      modeAuto: "amount-scale-mode-auto",
                      modeCustom: "amount-scale-mode-custom",
                      reroll: "amount-scale-reroll-btn",
                      input: "amount-scale-custom-input",
                      apply: "amount-scale-apply-btn",
                      error: "amount-scale-error",
                      warning: "amount-scale-warning",
                      whitebox: "amount-scale-whitebox",
                    }}
                  />
                </div>
              )}

            {onToggleInDocSearch && !searchInline && (
              <button
                type="button"
                className={`preview-search-btn${searching ? " active" : ""}`}
                data-testid="preview-search-btn"
                aria-label="文内查词"
                aria-pressed={searching}
                title={`文内查词 (${navigator.userAgent.toLowerCase().includes("mac") ? "⌘F" : "Ctrl+F"})`}
                onClick={searching ? endSearch : onToggleInDocSearch}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
              </button>
            )}
          </div>

          {isRedactingSlow && (
            <div
              className="redact-slow-bar"
              data-testid="redact-slow-progress"
              role="status"
              aria-live="polite"
            >
              <div className="redact-slow-track" aria-hidden="true">
                <div className="redact-slow-runner" />
              </div>
              <span className="redact-slow-label">识别计算中… 当前正文可继续浏览</span>
            </div>
          )}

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
              closeReview();
              const sel = window.getSelection();
              if (!sel || sel.isCollapsed) {
                closeSelectionPopover();
              }
            }}
            onWheel={closeHitPopover}
            onTouchMove={closeHitPopover}
            onScroll={() => {
              if (selectionPopoverPaneRef.current === "hit") followHit();
              else closeSelectionPopover();
              scheduleRepositionInspector();
            }}
          >
            <div
              className="preview-surface"
              ref={previewSurfaceRef}
              onMouseUp={handlePreviewSelection}
              onKeyUp={handlePreviewSelection}
            >
              {activeRes ? (() => {
                const previewQuery =
                  searchScope === "preview" ? searchQuery.trim() : "";
                const activePreviewMatch =
                  previewQuery && previewSearchCount > 0
                    ? Math.min(searchMatchIdx, previewSearchCount - 1)
                    : -1;
                let previewMatchCursor = 0;
                const renderHighlightedText = (text: string, canRedact = false): React.ReactNode => {
                  if (!previewQuery) return text;
                  const { chunks, nextMatchIndex } = splitTextByMatches(
                    text,
                    previewQuery,
                    previewMatchCursor
                  );
                  previewMatchCursor = nextMatchIndex;
                  if (chunks.length === 1 && !chunks[0].isMatch) return text;
                  return chunks.map((chunk, cIdx) =>
                    chunk.isMatch ? (
                      <mark
                        key={cIdx}
                        className={`search-hit${
                          chunk.matchIndex === activePreviewMatch ? " active" : ""
                        }${canRedact ? " can-redact" : ""}`}
                        data-testid="preview-search-hit"
                        data-preview-match-idx={chunk.matchIndex}
                        {...(canRedact && {
                          title: "点一下，设为脱敏词",
                          // A double click would select only the part the browser takes for a word.
                          onMouseDown: (e: React.MouseEvent) => {
                            if (e.detail > 1) e.preventDefault();
                          },
                          onClick: (e: React.MouseEvent<HTMLElement>) => {
                            // Dragging across a hit is still a text selection.
                            if (!window.getSelection()?.isCollapsed) return;
                            e.stopPropagation();
                            if (chunk.matchIndex !== activePreviewMatch) {
                              skipMatchScrollRef.current = true;
                              setSearchMatchIdx(chunk.matchIndex);
                            }
                            openHitPopover(e.currentTarget, false);
                          },
                        })}
                      >
                        {chunk.text}
                      </mark>
                    ) : (
                      <React.Fragment key={cIdx}>{chunk.text}</React.Fragment>
                    )
                  );
                };
                const useCategoryColors =
                  rules.redactionMode === "placeholder" && placeholderColorMode === "category";

                return activeRes.segments.map((seg, idx) => {
                  if (seg.kind === "plain") {
                    return <React.Fragment key={idx}>{renderHighlightedText(seg.text, true)}</React.Fragment>;
                  }
                  if (seg.kind === "suspect") {
                    if (reviewedTerms.has(seg.text)) {
                      return <React.Fragment key={idx}>{renderHighlightedText(seg.text, true)}</React.Fragment>;
                    }
                    return (
                      <span
                        key={idx}
                        data-seg-idx={idx}
                        data-testid="suspect"
                        title={
                          seg.category === "amount"
                            ? `${seg.reason}，点一下即可按金额脱敏`
                            : `${seg.reason}，点一下决定是否脱敏`
                        }
                        className={`suspect ${activeSuspect?.text === seg.text ? "selected" : ""}`}
                        onClick={(e) => {
                          // Dragging across a hint is still a text selection.
                          if (!window.getSelection()?.isCollapsed) return;
                          e.stopPropagation();
                          onSelectToken(null);
                          setReviewing(false);
                          setInspectorAnchorSegIdx(idx);
                          setActiveSuspect({
                            text: seg.text,
                            category: seg.category,
                            reason: seg.reason,
                          });
                        }}
                      >
                        {renderHighlightedText(seg.text)}
                      </span>
                    );
                  }
                  const isSelected = selectedMapping?.token === seg.token;
                  const isDimmed = sourceFilter !== null && seg.source !== sourceFilter;
                  const isSessionOnly = sessionOnlyTermSet.has(seg.orig);
                  const isLowConf = isLowConfidence(seg) && !reviewedTerms.has(seg.orig);
                  const suffixedMatch =
                    rules.redactionMode === "placeholder"
                      ? /^([〔【][\u4e00-\u9fa5]\d+[a-z]*[〕】])(.+)$/.exec(seg.token)
                      : null;
                  const isAliasTok =
                    rules.redactionMode === "placeholder" &&
                    /^[〔【][\u4e00-\u9fa5]\d+[a-z]+[〕】]/.test(seg.token);
                  const isScaledAmt =
                    rules.redactionMode !== "mask" &&
                    rules.amountProportionalScale &&
                    seg.category === "amount" &&
                    !/^[〔【]/.test(seg.token);
                  const modeClass =
                    rules.redactionMode === "synthetic"
                      ? "tok-synthetic"
                      : rules.redactionMode === "mask"
                      ? "tok-mask"
                      : isScaledAmt
                      ? "tok-scaled"
                      : isAliasTok
                      ? "tok-alias"
                      : "";
                  const catGroupClass =
                    useCategoryColors && !isSessionOnly && !isScaledAmt
                      ? `color-by-category cat-${getCategoryColorGroup(seg.category)}`
                      : "";
                  return (
                    <span
                      key={idx}
                      data-seg-idx={idx}
                      data-cat-group={getCategoryColorGroup(seg.category)}
                      title={
                        isLowConf && typeof seg.confidence === "number"
                          ? `已脱敏，但把握只有 ${Math.round(seg.confidence * 100)}%，建议点击核对`
                          : suffixedMatch
                          ? `保留类型后缀「${suffixedMatch[2]}」（完整原文：${seg.orig}）`
                          : isAliasTok
                          ? `同组别名关联编号（原文：${seg.orig}）`
                          : isScaledAmt && typeof amountScaleFactor === "number"
                          ? `金额已按 ×${amountScaleFactor} 缩放（原文：${seg.orig}，还原时直接换回）`
                          : isSessionOnly
                          ? "仅本次会话临时脱敏，关闭软件后不写入词库（点击可加入词库）"
                          : undefined
                      }
                      className={`tok source-${seg.source} ${isSessionOnly ? "source-session" : ""} ${
                        suffixedMatch ? "has-suffix" : ""
                      } ${modeClass} ${catGroupClass} ${isSelected ? "selected" : ""} ${
                        isDimmed ? "dimmed" : ""
                      } ${isLowConf ? "low-confidence" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setInspectorAnchorSegIdx(idx);
                        onSelectToken({
                          token: seg.token,
                          orig: seg.orig,
                          category: seg.category,
                          source: seg.source,
                          confidence: seg.confidence,
                        });
                      }}
                    >
                      {suffixedMatch ? (
                        <>
                          <span className="tok-core">{renderHighlightedText(suffixedMatch[1])}</span>
                          <span className="tok-suffix">{renderHighlightedText(suffixedMatch[2])}</span>
                        </>
                      ) : (
                        renderHighlightedText(seg.token)
                      )}
                    </span>
                  );
                });
              })() : (
                <span style={{ color: "var(--ink-muted)" }}>请在左侧选择、拖入或粘贴文档。</span>
              )}
            </div>
          </div>

          {selectionPopover?.pane === "preview" && (
            <SelectionPopover
              pane="preview"
              term={selectionPopover.term}
              left={selectionPopover.left}
              top={selectionPopover.top}
              placement={selectionPopover.placement}
              scope={popoverScope.scope}
              insideNumbersOnly={popoverScope.insideNumbersOnly}
              docCount={docs.length}
              autoFocus={selectionPopover.viaKeyboard}
              onDismiss={dismissSelectionPopover}
              rules={rules}
              amountScaleFactor={amountScaleFactor}
              customTags={customTags}
              corpusText={selectionGuardCorpusText}
              usedTokensMap={selectionUsedTokensMap}
              onPickCategory={handlePickSelectionCategory}
              onPickSessionOnly={handlePickSelectionSessionOnly}
              onPickCustomReplace={handlePickSelectionCustomReplace}
              onOpenManageCustomTags={() => {
                closeSelectionPopover();
                clearSelectionRange("preview");
                onOpenCustomTagSettings();
              }}
            />
          )}

          {activeSuspect && !selectedMapping && (
            <div
              ref={inspectorRef}
              className={`token-inspector${inspectorPos ? ` anchored placement-${inspectorPos.placement}` : ""}`}
              data-testid="suspect-inspector"
              style={
                inspectorPos
                  ? { left: `${inspectorPos.left}px`, top: `${inspectorPos.top}px` }
                  : undefined
              }
              onClick={(e) => e.stopPropagation()}
            >
              <div className="inspector-head">
                <span className="pill-suspect">待确认</span>
                <button
                  className="btn btn-sm btn-ghost"
                  aria-label="关闭"
                  onClick={closeReview}
                >
                  ✕
                </button>
              </div>
              <div className="inspector-orig">{activeSuspect.text}</div>
              <div className="inspector-meta">{activeSuspect.reason}，当前未脱敏</div>
              {(activeSuspect.category === "amount" || activeSuspect.category === "date") ? (
                <>
                  {(() => {
                    const scaledPreview =
                      activeSuspect.category === "amount" &&
                      rules.redactionMode !== "mask" &&
                      rules.amountProportionalScale &&
                      typeof amountScaleFactor === "number"
                        ? scaleAmountText(activeSuspect.text, amountScaleFactor)
                        : null;
                    if (scaledPreview && typeof amountScaleFactor === "number") {
                      return (
                        <div
                          className="suspect-amount-whitebox tabular-nums"
                          data-testid="suspect-amount-whitebox"
                        >
                          <span className="suspect-amount-whitebox-label">脱敏后</span>
                          <span className="suspect-amount-whitebox-expr">
                            {activeSuspect.text} ×{formatScaleFactor(amountScaleFactor)} →{" "}
                            <strong>{scaledPreview}</strong>
                          </span>
                        </div>
                      );
                    }
                    return (
                      <div className="inspector-session-tip" data-testid="suspect-session-tip">
                        {activeSuspect.category === "date"
                          ? "仅本次生效，不写入固定词库。"
                          : "仅本次按金额脱敏，不写入固定词库。"}
                      </div>
                    );
                  })()}
                  <div className="suspect-actions-grid" data-testid="suspect-primary-row">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-testid="suspect-redact-btn"
                      title={
                        activeSuspect.category === "amount"
                          ? "无需改原稿，直接按金额脱敏（仅本次生效，还原时自动换回）"
                          : "仅在当前会话内脱敏，关闭软件后不写入固定词库"
                      }
                      onClick={() =>
                        decide(activeSuspect.text, () =>
                          onQuickSessionRedactTerm(activeSuspect.text, activeSuspect.category)
                        )
                      }
                    >
                      {activeSuspect.category === "amount"
                        ? "按金额脱敏"
                        : activeSuspect.category === "date"
                          ? "按日期脱敏"
                          : "仅本次脱敏"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="suspect-add-dict-btn"
                      title="打开词库添加框，如确需固定脱敏可手动加入词库"
                      onClick={() =>
                        setAddDictDraft({
                          mode: "suspect",
                          term: activeSuspect.text,
                          catCode: defaultDictCodeForCategory(activeSuspect.category),
                          suspectKey: activeSuspect.text,
                        })
                      }
                    >
                      加入词库…
                    </button>
                  </div>
                </>
              ) : (
                <div className="suspect-actions-grid" data-testid="suspect-primary-row">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid="suspect-add-dict-btn"
                    title="打开词库添加框，可确认分类、微调词条并补充简称，保存后永久脱敏"
                    onClick={() =>
                      setAddDictDraft({
                        mode: "suspect",
                        term: activeSuspect.text,
                        catCode: defaultDictCodeForCategory(activeSuspect.category),
                        suspectKey: activeSuspect.text,
                      })
                    }
                  >
                    脱敏并加入词库…
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-accent-soft"
                    data-testid="suspect-redact-btn"
                    title="仅在当前会话内脱敏，关闭软件后不写入永久词库"
                    onClick={() =>
                      decide(activeSuspect.text, () =>
                        onQuickSessionRedactTerm(activeSuspect.text, activeSuspect.category)
                      )
                    }
                  >
                    仅本次脱敏
                  </button>
                </div>
              )}
              <div className="suspect-actions-divider" aria-hidden="true" />
              <div className="suspect-actions-grid" data-testid="suspect-secondary-row">
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="suspect-whitelist-btn"
                  title="加入白名单，以后都不脱敏也不提示"
                  onClick={() =>
                    decide(activeSuspect.text, () => onAddToWhitelist(activeSuspect.text))
                  }
                >
                  永不脱敏
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="suspect-ignore-btn"
                  title="保留原文，关闭软件前不再提示"
                  onClick={() =>
                    decide(activeSuspect.text, () =>
                      onMarkReviewed(activeSuspect.text, `本次不再提示「${activeSuspect.text}」`)
                    )
                  }
                >
                  本次忽略
                </button>
              </div>
              {(() => {
                const otherSameCat = pendingItems.filter(
                  (item) =>
                    item.kind === "suspect" &&
                    item.suspect.category === activeSuspect.category &&
                    item.suspect.text !== activeSuspect.text
                );
                if (otherSameCat.length < 1 || !onQuickSessionRedactBatch) return null;
                const allSameCat = [
                  { term: activeSuspect.text, category: activeSuspect.category },
                  ...otherSameCat.map((item) => ({
                    term: item.kind === "suspect" ? item.suspect.text : "",
                    category: activeSuspect.category,
                  })),
                ];
                return (
                  <div className="suspect-batch-row">
                    <button
                      type="button"
                      className="suspect-batch-btn"
                      data-testid="suspect-batch-redact-same-cat-btn"
                      title={`将当前项与其余 ${otherSameCat.length} 处同类待确认一并仅本次脱敏，可随时撤销`}
                      onClick={() => {
                        setActiveSuspect(null);
                        setReviewing(false);
                        onQuickSessionRedactBatch(allSameCat);
                      }}
                    >
                      其余同类 {otherSameCat.length} 处全部仅本次脱敏
                    </button>
                  </div>
                );
              })()}
            </div>
          )}

          {selectedMapping && (() => {
            const isSelectedSessionOnly = sessionOnlyTermSet.has(selectedMapping.orig);
            const selectedSessionGroup = isSelectedSessionOnly
              ? sessionOnlyTerms.find((g) => g.primary === selectedMapping.orig)
              : undefined;
            const isCustomDictHit = !isSelectedSessionOnly && selectedMapping.source === "dict";
            const openEditCustomDict = () => {
              const activeHit = findDictTermMatch(activeDictRaw, selectedMapping.orig);
              if (activeHit) {
                setAddDictDraft({
                  mode: "edit",
                  term: activeHit.primary,
                  originalTerm: selectedMapping.orig,
                  catCode: activeHit.catCode,
                  aliases: activeHit.aliases,
                  customReplacement: activeHit.customReplacement,
                  profileId: activeProfileId,
                });
                return;
              }
              if (activeProfileId !== DEFAULT_PROFILE_ID) {
                const defaultHit = findDictTermMatch(defaultDictRaw, selectedMapping.orig);
                if (defaultHit) {
                  setAddDictDraft({
                    mode: "edit",
                    term: defaultHit.primary,
                    originalTerm: selectedMapping.orig,
                    catCode: defaultHit.catCode,
                    aliases: defaultHit.aliases,
                    customReplacement: defaultHit.customReplacement,
                    profileId: DEFAULT_PROFILE_ID,
                  });
                  return;
                }
              }
              setAddDictDraft({
                mode: "edit",
                term: selectedMapping.orig,
                originalTerm: selectedMapping.orig,
                catCode: defaultDictCodeForCategory(selectedMapping.category),
                aliases: [],
                profileId: activeProfileId,
              });
            };
            return (
              <div
                ref={inspectorRef}
                className={`token-inspector${inspectorPos ? ` anchored placement-${inspectorPos.placement}` : ""}`}
                data-testid="token-inspector"
                style={
                  inspectorPos
                    ? { left: `${inspectorPos.left}px`, top: `${inspectorPos.top}px` }
                    : undefined
                }
                onClick={(e) => e.stopPropagation()}
              >
                <div className="inspector-head">
                  <span className={`tok source-${selectedMapping.source}${isSelectedSessionOnly ? " source-session" : ""}`}>
                    {selectedMapping.token}
                  </span>
                  <span className="pane-meta inspector-source-meta" data-testid="inspector-source-meta">
                    {isSelectedSessionOnly
                      ? "仅本次会话"
                      : SOURCE_LABEL[selectedMapping.source]}
                    {!isSelectedSessionOnly && typeof selectedMapping.confidence === "number"
                      ? ` · 置信度 ${Math.round(selectedMapping.confidence * 100)}%`
                      : ""}
                  </span>
                </div>
                <div className="inspector-orig">{selectedMapping.orig}</div>
                <div className="inspector-meta">
                  {isSelectedSessionOnly
                    ? "仅在本次会话脱敏，关闭软件后不会保留"
                    : `作用域：${rules.sharedMapping ? "跨文档共享映射" : "当前文档独立映射"}`}
                </div>
                {!isSelectedSessionOnly &&
                  selectedMapping.source === "regex" &&
                  (selectedMapping.category === "amount" ||
                    selectedMapping.category === "date") && (
                    <div
                      className="inspector-session-tip inspector-no-dict-tip"
                      data-testid="inspector-no-dict-note"
                    >
                      系统规则自动识别 · 仅本次生效，不写入永久词库
                    </div>
                  )}
                {isSelectedSessionOnly && (
                  <div className="inspector-primary-row">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-testid="inspector-upgrade-dict-btn"
                      onClick={() =>
                        setAddDictDraft({
                          mode: "session",
                          term: selectedMapping.orig,
                          catCode: defaultDictCodeForCategory(selectedMapping.category),
                          customReplacement: selectedSessionGroup?.customReplacement,
                        })
                      }
                    >
                      加入词库…
                    </button>
                  </div>
                )}
                {!isSelectedSessionOnly && selectedMapping.source === "model" && (
                  <div className="inspector-primary-row">
                    <select
                      className="select select-sm inspector-cat-select"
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
                      {MORE_REGULAR_DICT_CATS.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.label}（{c.code}）
                        </option>
                      ))}
                      {customTags.map((t) => (
                        <option key={t.code} value={t.code}>
                          {t.label}（{t.code}）
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn btn-sm btn-primary inspector-save-btn"
                      data-testid="inspector-save-dict-btn"
                      onClick={() => onSaveModelTermToDict(selectedMapping.orig, inspectorCatCode)}
                    >
                      存为词库
                    </button>
                  </div>
                )}
                <div className="inspector-secondary-row">
                  <div className="inspector-secondary-left">
                    {pendingItems.some((i) => i.kind === "token" && i.key === selectedMapping.orig) && (
                      <button
                        className="btn btn-sm"
                        data-testid="inspector-confirm-btn"
                        onClick={() =>
                          decide(selectedMapping.orig, () =>
                            onMarkReviewed(selectedMapping.orig, `已确认「${selectedMapping.orig}」需要脱敏`)
                          )
                        }
                      >
                        确认无误
                      </button>
                    )}
                    {isCustomDictHit && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        data-testid="inspector-edit-dict-btn"
                        title="修正词库中的错词、分类、简称，或将该词移出自定义词库"
                        onClick={openEditCustomDict}
                      >
                        修改词库…
                      </button>
                    )}
                    <button
                      className="btn btn-sm"
                      data-testid="inspector-ignore-once-btn"
                      title="仅本次会话保留原文，不写入白名单，重启软件后仍正常脱敏"
                      onClick={() =>
                        decide(selectedMapping.orig, () => onIgnoreTokenOnce(selectedMapping.orig))
                      }
                    >
                      本次忽略
                    </button>
                    {!isCustomDictHit && !isSelectedSessionOnly && (
                      <button
                        className="btn btn-sm"
                        data-testid="inspector-whitelist-btn"
                        title="永久写入永不脱敏白名单，以后均不再脱敏"
                        onClick={() => onAddToWhitelist(selectedMapping.orig)}
                      >
                        加入白名单
                      </button>
                    )}
                  </div>
                  <div className="inspector-secondary-right">
                    <button
                      className="btn btn-sm btn-ghost"
                      data-testid="inspector-close-btn"
                      onClick={() => onSelectToken(null)}
                    >
                      关闭
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}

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

          <div className="pane-footer preview-pane-footer" data-testid="preview-pane-footer">
            <div className="preview-footer-left">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={appendGuardPrompt}
                  onChange={(e) => onToggleAppendGuard(e.target.checked)}
                />
                <span>复制附带防改写提示</span>
              </label>
            </div>
            <button
              className="btn btn-sm btn-primary"
              disabled={!activeRes}
              onClick={onCopyRedacted}
            >
              复制当前份
            </button>
          </div>
        </section>
          </>
        )}
      </div>

      {addDictDraft && (
        <AddToDictModal
          open
          mode={addDictDraft.mode}
          initialTerm={addDictDraft.term}
          initialCatCode={addDictDraft.catCode}
          initialAliases={addDictDraft.aliases}
          initialCustomReplacement={addDictDraft.customReplacement}
          initialProfileId={addDictDraft.profileId}
          customTags={customTags}
          profiles={profiles}
          activeProfileId={activeProfileId}
          activeDictRaw={activeDictRaw}
          defaultDictRaw={defaultDictRaw}
          corpusText={selectionGuardCorpusText}
          usedTokensMap={selectionUsedTokensMap}
          onClose={() => setAddDictDraft(null)}
          onRemove={
            addDictDraft.mode === "edit"
              ? (targetProfileId) => {
                  const orig = addDictDraft.originalTerm ?? addDictDraft.term;
                  setAddDictDraft(null);
                  onRemoveEntryFromDict(orig, targetProfileId);
                }
              : undefined
          }
          onConfirm={(payload) => {
            const draft = addDictDraft;
            setAddDictDraft(null);
            if (draft.mode === "edit") {
              onEditEntryInDict(draft.originalTerm ?? draft.term, payload);
            } else if (draft.mode === "suspect" && draft.suspectKey) {
              decide(draft.suspectKey, () => onAddEntryToDict(payload));
            } else {
              onAddEntryToDict(payload);
            }
          }}
        />
      )}

      {pendingPlainTextDoc && (
        <div
          className="sheet-backdrop"
          onClick={() => setPendingPlainTextDocId(null)}
        >
          <div
            className="sheet confirm-format-sheet"
            data-testid="convert-office-confirm-modal"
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
                转为纯文本副本后，可自由编辑左侧原文，但导出格式会变为 <strong>.txt 纯文本</strong>，原有的 Word 表格、字体和样式将不会保留。转换后可随时点击上方「恢复原格式」撤回。
              </p>
            </div>
            <div className="sheet-footer">
              <button
                type="button"
                className="btn btn-primary"
                data-testid="convert-office-cancel-btn"
                onClick={() => setPendingPlainTextDocId(null)}
              >
                保持原格式（推荐）
              </button>
              <button
                type="button"
                className="btn"
                data-testid="convert-office-confirm-btn"
                onClick={() => {
                  const id = pendingPlainTextDoc.id;
                  setPendingPlainTextDocId(null);
                  onConvertOfficeToPlainText(id);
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
