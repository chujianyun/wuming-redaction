import React, {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { bracketsForStyle, parseDictDsl, serializeDictDsl } from "../api";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import {
  CODE_TO_CATEGORY,
  CustomTag,
  DictBackupSummary,
  DictSaveStatus,
  PlaceholderStyle,
  RedactionProfileSummary,
  effectiveDictGroupCode,
} from "../types";
import {
  ADD_DICT_CAT_OPTIONS,
  DICT_RESIDENT_FILTER_CODES,
  LEGACY_COMPAT_DICT_CATS,
  MORE_RARE_DICT_CATS,
  MORE_REGULAR_DICT_CATS,
  QUICK_DICT_CATS,
  getDictCategoryPlaceholder,
} from "../utils/dictCategories";
import { ProfileSwitcher } from "./ProfileSwitcher";

interface DictViewProps {
  dictRaw: string;
  autoDictTerms: Set<string>;
  whitelist: string[];
  placeholderStyle: PlaceholderStyle;
  linkAliasTokens?: boolean;
  customTags: CustomTag[];
  profiles: RedactionProfileSummary[];
  activeProfileId: string;
  onSelectProfile: (profileId: string) => void;
  onOpenCreateProfile: () => void;
  onOpenManageProfile: () => void;
  onChangeDictRaw: (nextRaw: string, debounced?: boolean) => void;
  onClearAutoDictTerms: () => void;
  onExportToml: () => void;
  onImportToml: () => void;
  onResetDefault?: () => void;
  onAddWhitelist: (term: string) => void;
  onRemoveWhitelist: (term: string) => void;
  onRemoveWhitelistTerms?: (terms: string[]) => void;
  onNotify?: (message: string) => void;
  dictSaveStatus?: DictSaveStatus;
  dictSaveError?: string | null;
  dictRecoveryNotice?: string | null;
  dictStorageError?: string | null;
  dictDataDir?: string;
  onRetryDictSave?: () => void;
  onDismissRecoveryNotice?: () => void;
  onListDictBackups?: () => Promise<DictBackupSummary[]>;
  onRestoreDictBackup?: (backupId: string) => Promise<void>;
  onOpenDictDir?: () => void;
}

const PURE_CHINESE_TERM_RE = /^[\u4e00-\u9fa5]+$/;

const DICT_PAGE_SIZE = 100;
const WHITELIST_PAGE_SIZE = 200;
const TEXT_MODE_GUARD_THRESHOLD = 2000;
const LARGE_DICT_HINT_THRESHOLD = 2000;
/** 词库分类筛选栏单行溢出时的折叠按钮文案（单一常量，便于按需微调） */
const DICT_OVERFLOW_FILTER_LABEL = "更多分类";

export const DictView: React.FC<DictViewProps> = ({
  dictRaw,
  autoDictTerms,
  whitelist,
  placeholderStyle,
  linkAliasTokens = true,
  customTags,
  profiles,
  activeProfileId,
  onSelectProfile,
  onOpenCreateProfile,
  onOpenManageProfile,
  onChangeDictRaw,
  onClearAutoDictTerms,
  onExportToml,
  onImportToml,
  onAddWhitelist,
  onRemoveWhitelist,
  onRemoveWhitelistTerms,
  onNotify,
  dictSaveStatus = "idle",
  dictSaveError = null,
  dictRecoveryNotice = null,
  dictStorageError = null,
  dictDataDir = "~/.wredaction",
  onRetryDictSave,
  onDismissRecoveryNotice,
  onListDictBackups,
  onRestoreDictBackup,
  onOpenDictDir,
}) => {
  const [mode, setMode] = useState<"visual" | "text">("visual");
  const [forceTextMode, setForceTextMode] = useState(false);
  const [filterCode, setFilterCode] = useState<string>("all");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [page, setPage] = useState(1);
  const [wlPage, setWlPage] = useState(1);
  const [newCode, setNewCode] = useState<string>("企");
  const [newPrimary, setNewPrimary] = useState("");
  const [newAliases, setNewAliases] = useState("");
  const [showSingleAdd, setShowSingleAdd] = useState(false);
  const singlePrimaryInputRef = useRef<HTMLInputElement | null>(null);
  const [showBatchPaste, setShowBatchPaste] = useState(false);
  const batchPasteRef = useRef<HTMLTextAreaElement | null>(null);
  const [batchPasteCode, setBatchPasteCode] = useState<string>("企");
  const [batchPasteNotice, setBatchPasteNotice] = useState<string | null>(null);
  const [addingAliasIdx, setAddingAliasIdx] = useState<number | null>(null);
  const [inlineAliasVal, setInlineAliasVal] = useState("");
  const [editingPrimaryIdx, setEditingPrimaryIdx] = useState<number | null>(null);
  const [editingPrimaryVal, setEditingPrimaryVal] = useState("");
  const [editingPrimaryError, setEditingPrimaryError] = useState<string | null>(null);
  const [lastPrimaryEdit, setLastPrimaryEdit] = useState<{
    prevRaw: string;
    from: string;
    to: string;
  } | null>(null);
  const [lastMigratedRaw, setLastMigratedRaw] = useState<{
    prevRaw: string;
    count: number;
  } | null>(null);
  const [wlInput, setWlInput] = useState("");
  const [lastRemovedWhitelist, setLastRemovedWhitelist] = useState<string | null>(null);
  const [batchDeleteMode, setBatchDeleteMode] = useState<"filtered" | "all" | null>(null);
  const batchDeleteBackdropDismiss = useBackdropDismiss(() => setBatchDeleteMode(null));
  const [lastDeletedDict, setLastDeletedDict] = useState<{
    prevRaw: string;
    count: number;
    isAll: boolean;
  } | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [overflowMenuOpen, setOverflowMenuOpen] = useState(false);
  const [overflowMenuAlignLeft, setOverflowMenuAlignLeft] = useState(false);
  const overflowMenuRef = useRef<HTMLDivElement | null>(null);
  const filterBarRef = useRef<HTMLDivElement | null>(null);
  const filterMeasureRef = useRef<HTMLDivElement | null>(null);
  const [visibleFilterCount, setVisibleFilterCount] = useState<number>(Number.MAX_SAFE_INTEGER);
  const [catMenu, setCatMenu] = useState<{
    groupIdx: number;
    left: number;
    top: number;
    alignRight: boolean;
    openUp: boolean;
  } | null>(null);
  const catMenuRef = useRef<HTMLDivElement | null>(null);
  const [lastCategoryChange, setLastCategoryChange] = useState<{
    groupIdx: number;
    primary: string;
    fromCode: string;
    toCode: string;
  } | null>(null);
  const [backupsModalOpen, setBackupsModalOpen] = useState(false);
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [backupsList, setBackupsList] = useState<DictBackupSummary[]>([]);
  const [backupsError, setBackupsError] = useState<string | null>(null);
  const [restoringBackupId, setRestoringBackupId] = useState<string | null>(null);
  const backupsBackdropDismiss = useBackdropDismiss(() => setBackupsModalOpen(false));

  const openBackupsModal = async () => {
    setBackupsModalOpen(true);
    setBackupsLoading(true);
    setBackupsError(null);
    try {
      const list = onListDictBackups ? await onListDictBackups() : [];
      setBackupsList(list);
    } catch (e) {
      setBackupsError(e instanceof Error ? e.message : String(e));
    } finally {
      setBackupsLoading(false);
    }
  };

  const formatBackupReason = (reason: string): string => {
    if (reason === "pre-upgrade") return "升级前自动备份";
    if (reason === "pre-restore") return "恢复前安全快照";
    if (reason === "pre-delete") return "删除词库包前备份";
    if (reason === "profile-create" || reason === "profile-import") return "词库包变更快照";
    return "自动保存快照";
  };

  const formatBackupTime = (iso: string): string => {
    if (!iso) return "未知时间";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("zh-CN", { hour12: false });
  };

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: Event) => {
      if (!moreMenuRef.current?.contains(e.target as Node)) setMoreMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!overflowMenuOpen) return;
    const onPointerDown = (e: Event) => {
      if (!overflowMenuRef.current?.contains(e.target as Node)) setOverflowMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOverflowMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [overflowMenuOpen]);

  useEffect(() => {
    if (!catMenu) return;
    const onPointerDown = (e: Event) => {
      const target = e.target as Node | null;
      if (catMenuRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest("[data-cat-menu-trigger]")) return;
      setCatMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCatMenu(null);
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && catMenuRef.current?.contains(e.target)) return;
      setCatMenu(null);
    };
    const onResize = () => setCatMenu(null);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [catMenu]);

  const catOptions = useMemo(
    () => [
      ...ADD_DICT_CAT_OPTIONS,
      ...customTags.map((t) => ({ code: t.code, label: t.label })),
    ],
    [customTags]
  );

  const allKnownCatOptions = useMemo(
    () => [...catOptions, ...LEGACY_COMPAT_DICT_CATS, ...MORE_RARE_DICT_CATS],
    [catOptions]
  );

  const catLabelMap = useMemo(
    () => new Map(allKnownCatOptions.map((c) => [c.code, c.label])),
    [allKnownCatOptions]
  );

  const addCatPlaceholder = useMemo(
    () => getDictCategoryPlaceholder(newCode).primary,
    [newCode]
  );

  const batchCatPlaceholder = useMemo(
    () => getDictCategoryPlaceholder(batchPasteCode).batch,
    [batchPasteCode]
  );

  const catTagClassForCode = (code: string) => {
    const builtin = CODE_TO_CATEGORY[code];
    return builtin ? `cat-${builtin}` : "cat-custom";
  };

  const buildGroupForCode = (
    primary: string,
    aliases: string[],
    code: string,
    customReplacement?: string
  ) => {
    const builtin = CODE_TO_CATEGORY[code];
    const cleanRep = customReplacement?.trim();
    return {
      primary,
      aliases,
      category: builtin ?? ("term" as const),
      ...(builtin ? {} : { customCode: code }),
      ...(cleanRep ? { customReplacement: cleanRep } : {}),
      autoAdded: false,
    };
  };

  const groups = useMemo(
    () => parseDictDsl(dictRaw, autoDictTerms),
    [dictRaw, autoDictTerms]
  );

  const indexedGroups = useMemo(
    () =>
      groups.map((g, idx) => ({
        ...g,
        idx,
        code: effectiveDictGroupCode(g),
        primaryLower: g.primary.toLowerCase(),
        aliasesLower: g.aliases.map((a) => a.toLowerCase()),
      })),
    [groups]
  );

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of indexedGroups) {
      counts.set(g.code, (counts.get(g.code) ?? 0) + 1);
    }
    return counts;
  }, [indexedGroups]);

  const [lb, rb] = bracketsForStyle(placeholderStyle);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return indexedGroups.filter((g) => {
      if (filterCode !== "all" && g.code !== filterCode) return false;
      if (!q) return true;
      return (
        g.primaryLower.includes(q) ||
        g.aliasesLower.some((a) => a.includes(q)) ||
        (g.customReplacement ? g.customReplacement.toLowerCase().includes(q) : false)
      );
    });
  }, [indexedGroups, filterCode, deferredSearch]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / DICT_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * DICT_PAGE_SIZE;
  const visibleGroups = useMemo(
    () => filtered.slice(pageStart, pageStart + DICT_PAGE_SIZE),
    [filtered, pageStart]
  );

  const wlTotalPages = Math.max(1, Math.ceil(whitelist.length / WHITELIST_PAGE_SIZE));
  const safeWlPage = Math.min(wlPage, wlTotalPages);
  const visibleWhitelist = useMemo(() => {
    const start = (safeWlPage - 1) * WHITELIST_PAGE_SIZE;
    return whitelist.slice(start, start + WHITELIST_PAGE_SIZE);
  }, [whitelist, safeWlPage]);

  useEffect(() => {
    setPage(1);
    setAddingAliasIdx(null);
    setInlineAliasVal("");
    setEditingPrimaryIdx(null);
    setEditingPrimaryVal("");
    setEditingPrimaryError(null);
    setCatMenu(null);
  }, [filterCode, deferredSearch, activeProfileId]);

  useEffect(() => {
    setLastCategoryChange(null);
    setLastPrimaryEdit(null);
    setLastMigratedRaw(null);
    setLastRemovedWhitelist(null);
  }, [activeProfileId]);

  useEffect(() => {
    setCatMenu(null);
    setEditingPrimaryIdx(null);
    setEditingPrimaryVal("");
    setEditingPrimaryError(null);
  }, [safePage, mode]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  useEffect(() => {
    if (wlPage > wlTotalPages) setWlPage(wlTotalPages);
  }, [wlPage, wlTotalPages]);

  useEffect(() => {
    if (mode === "visual") {
      setForceTextMode(false);
    } else {
      setOverflowMenuOpen(false);
    }
  }, [mode]);

  useEffect(() => {
    setLastDeletedDict(null);
    setLastCategoryChange(null);
    setBatchPasteNotice(null);
    setBatchDeleteMode(null);
    setMoreMenuOpen(false);
    setOverflowMenuOpen(false);
    setFilterCode("all");
    setSearch("");
    setShowSingleAdd(false);
    setShowBatchPaste(false);
  }, [activeProfileId]);

  const removeConflictingWhitelist = (terms: string[]): string[] => {
    const unique = Array.from(new Set(terms.map((t) => t.trim()).filter(Boolean)));
    const conflicts = unique.filter((t) => whitelist.includes(t));
    if (conflicts.length === 0) return [];
    if (onRemoveWhitelistTerms) {
      onRemoveWhitelistTerms(conflicts);
    } else {
      conflicts.forEach((t) => onRemoveWhitelist(t));
    }
    return conflicts;
  };

  const handleQuickAdd = () => {
    const primary = newPrimary.trim();
    if (!primary) return;
    const aliases = Array.from(
      new Set(
        newAliases
          .split(/[,，|、]/)
          .map((s) => s.trim())
          .filter((s) => s && s !== primary)
      )
    );
    const existingIdx = groups.findIndex((g) => g.primary === primary);
    const nextGroups =
      existingIdx >= 0
        ? groups.map((g, i) => {
            if (i !== existingIdx) return g;
            const mergedAliases = Array.from(new Set([...g.aliases, ...aliases]));
            return {
              ...buildGroupForCode(primary, mergedAliases, newCode),
              autoAdded: false,
            };
          })
        : [buildGroupForCode(primary, aliases, newCode), ...groups];
    onChangeDictRaw(serializeDictDsl(nextGroups));
    const removed = removeConflictingWhitelist([primary, ...aliases]);
    if (removed.length > 0 && onNotify) {
      onNotify(`已将「${primary}」加入必脱词库（已自动从白名单移出冲突项：${removed.join("、")}）`);
    }
    setLastCategoryChange(null);
    setLastPrimaryEdit(null);
    setLastMigratedRaw(null);
    setLastDeletedDict(null);
    setBatchPasteNotice(null);
    setNewPrimary("");
    setNewAliases("");
    setPage(1);
  };

  const handleBatchPaste = () => {
    const rawText = batchPasteRef.current?.value ?? "";
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    const existingPrimaries = new Set(groups.map((g) => g.primary));
    const additions: ReturnType<typeof buildGroupForCode>[] = [];
    const addedTerms: string[] = [];
    let skipped = 0;
    for (const line of lines) {
      const cols = line
        .split(/[\t,，|]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (cols.length === 0) continue;
      const primary = cols[0];
      if (existingPrimaries.has(primary)) {
        skipped += 1;
        continue;
      }
      existingPrimaries.add(primary);
      const uniqueAliases = Array.from(
        new Set(cols.slice(1).filter((a) => a && a !== primary))
      );
      additions.push(buildGroupForCode(primary, uniqueAliases, batchPasteCode));
      addedTerms.push(primary, ...uniqueAliases);
    }
    let removed: string[] = [];
    if (additions.length > 0) {
      onChangeDictRaw(serializeDictDsl([...additions, ...groups]));
      removed = removeConflictingWhitelist(addedTerms);
      setPage(1);
    }
    setLastCategoryChange(null);
    setLastPrimaryEdit(null);
    setLastMigratedRaw(null);
    setLastDeletedDict(null);
    const conflictNote =
      removed.length > 0 ? `，已自动从白名单移出冲突项：${removed.join("、")}` : "";
    const noticeMsg =
      additions.length > 0
        ? skipped > 0
          ? `已批量添加 ${additions.length} 条词条（自动跳过 ${skipped} 条重复项${conflictNote}）`
          : `已批量添加 ${additions.length} 条词条${conflictNote}`
        : `粘贴的 ${skipped} 条词条均已存在，未重复添加`;
    setBatchPasteNotice(noticeMsg);
    if (removed.length > 0 && onNotify) {
      onNotify(noticeMsg);
    }
    if (batchPasteRef.current) batchPasteRef.current.value = "";
    setShowBatchPaste(false);
  };

  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) ??
    profiles[0] ?? {
      id: "default",
      name: "通用",
      isDefault: true,
      dictCount: groups.length,
      whitelistCount: whitelist.length,
      updatedAt: "",
    };

  const trimmedSearch = deferredSearch.trim();
  const isFiltered = filterCode !== "all" || trimmedSearch.length > 0;
  const canBatchDelete = mode === "visual" && filtered.length > 0 && isFiltered;
  const activeFilterLabel =
    filterCode === "all" ? "全部" : catLabelMap.get(filterCode) ?? filterCode;
  const filteredClearScope: "category" | "search" | "category-search" | null = !isFiltered
    ? null
    : filterCode !== "all" && trimmedSearch.length === 0
      ? "category"
      : filterCode === "all"
        ? "search"
        : "category-search";
  const filteredClearMenuLabel =
    filteredClearScope === "category"
      ? `清空「${activeFilterLabel}」词库 (${filtered.length.toLocaleString()})`
      : filteredClearScope === "search"
        ? `清空当前搜索结果 (${filtered.length.toLocaleString()})`
        : filteredClearScope === "category-search"
          ? `清空「${activeFilterLabel}」搜索结果 (${filtered.length.toLocaleString()})`
          : "";

  const handleBatchDelete = () => {
    if (!batchDeleteMode) return;
    const isAll = batchDeleteMode === "all";
    const targets = isAll ? groups.map((_, i) => i) : filtered.map((g) => g.idx);
    if (targets.length === 0) {
      setBatchDeleteMode(null);
      return;
    }
    const prevRaw = dictRaw;
    const deleteIdxSet = new Set(targets);
    const remaining = isAll ? [] : groups.filter((_, i) => !deleteIdxSet.has(i));
    onChangeDictRaw(serializeDictDsl(remaining));
    setBatchDeleteMode(null);
    setAddingAliasIdx(null);
    setInlineAliasVal("");
    setPage(1);
    setLastCategoryChange(null);
    setLastPrimaryEdit(null);
    setLastMigratedRaw(null);
    setLastDeletedDict({ prevRaw, count: deleteIdxSet.size, isAll });
    const countText = deleteIdxSet.size.toLocaleString();
    setBatchPasteNotice(
      isAll
        ? activeProfile.isDefault
          ? `已清空全部 ${countText} 条词条`
          : `已清空「${activeProfile.name}」词库包的 ${countText} 条词条`
        : filteredClearScope === "category"
          ? `已清空「${activeFilterLabel}」词库的 ${countText} 条词条（其余分类未受影响）`
          : filteredClearScope === "search"
            ? `已清空当前搜索结果的 ${countText} 条词条（其余词条未受影响）`
            : `已清空「${activeFilterLabel}」搜索结果的 ${countText} 条词条（其余词条未受影响）`
    );
  };

  const handleUndoBatchDelete = () => {
    if (!lastDeletedDict) return;
    const { prevRaw, count } = lastDeletedDict;
    onChangeDictRaw(prevRaw);
    setLastDeletedDict(null);
    setBatchPasteNotice(`已恢复 ${count.toLocaleString()} 条词条`);
  };

  const handleAddInlineAlias = (groupIdx: number) => {
    const alias = inlineAliasVal.trim();
    if (alias) {
      const next = groups.map((g, i) =>
        i === groupIdx && !g.aliases.includes(alias) && g.primary !== alias
          ? { ...g, aliases: [...g.aliases, alias] }
          : g
      );
      onChangeDictRaw(serializeDictDsl(next));
      const removed = removeConflictingWhitelist([alias]);
      if (removed.length > 0 && onNotify) {
        onNotify(`已添加简称「${alias}」（已自动从白名单移出冲突项）`);
      }
    }
    setAddingAliasIdx(null);
    setInlineAliasVal("");
  };

  const handleRemoveAlias = (groupIdx: number, alias: string) => {
    const next = groups.map((g, i) =>
      i === groupIdx ? { ...g, aliases: g.aliases.filter((a) => a !== alias) } : g
    );
    onChangeDictRaw(serializeDictDsl(next));
  };

  const handleDeleteGroup = (groupIdx: number) => {
    setCatMenu((prev) => (prev?.groupIdx === groupIdx ? null : prev));
    if (editingPrimaryIdx === groupIdx) {
      setEditingPrimaryIdx(null);
      setEditingPrimaryVal("");
      setEditingPrimaryError(null);
    }
    setLastDeletedDict(null);
    setLastPrimaryEdit(null);
    setLastMigratedRaw(null);
    onChangeDictRaw(serializeDictDsl(groups.filter((_, i) => i !== groupIdx)));
  };

  const startEditingPrimary = (groupIdx: number, currentPrimary: string) => {
    setCatMenu(null);
    setAddingAliasIdx(null);
    setInlineAliasVal("");
    setEditingPrimaryIdx(groupIdx);
    setEditingPrimaryVal(currentPrimary);
    setEditingPrimaryError(null);
  };

  const cancelEditingPrimary = () => {
    setEditingPrimaryIdx(null);
    setEditingPrimaryVal("");
    setEditingPrimaryError(null);
  };

  const commitEditingPrimary = (groupIdx: number) => {
    const target = groups[groupIdx];
    if (!target) {
      cancelEditingPrimary();
      return;
    }
    const nextPrimary = editingPrimaryVal.trim();
    if (!nextPrimary || nextPrimary === target.primary) {
      cancelEditingPrimary();
      return;
    }
    if (groups.some((g, i) => i !== groupIdx && g.primary === nextPrimary)) {
      setEditingPrimaryError(`词条「${nextPrimary}」已存在`);
      return;
    }
    const prevRaw = dictRaw;
    const prevPrimary = target.primary;
    const nextGroups = groups.map((g, i) =>
      i === groupIdx
        ? {
            ...g,
            primary: nextPrimary,
            aliases: g.aliases.filter((a) => a !== nextPrimary),
          }
        : g
    );
    onChangeDictRaw(serializeDictDsl(nextGroups));
    cancelEditingPrimary();
    setLastDeletedDict(null);
    setLastCategoryChange(null);
    setLastMigratedRaw(null);
    setLastPrimaryEdit({ prevRaw, from: prevPrimary, to: nextPrimary });
    setBatchPasteNotice(`已将「${prevPrimary}」修改为「${nextPrimary}」`);
  };

  const handleUndoPrimaryEdit = () => {
    if (!lastPrimaryEdit) return;
    const { prevRaw, from } = lastPrimaryEdit;
    onChangeDictRaw(prevRaw);
    setLastPrimaryEdit(null);
    setBatchPasteNotice(`已恢复词条「${from}」`);
  };

  const pureChineseInDomain = useMemo(() => {
    if (filterCode !== "域") return [];
    return filtered.filter((g) => PURE_CHINESE_TERM_RE.test(g.primary));
  }, [filterCode, filtered]);

  const handleMigrateChineseDomainToRegion = () => {
    if (pureChineseInDomain.length === 0) return;
    const idxSet = new Set(pureChineseInDomain.map((g) => g.idx));
    const prevRaw = dictRaw;
    const nextGroups = groups.map((g, i) =>
      idxSet.has(i)
        ? {
            ...buildGroupForCode(g.primary, g.aliases, "区"),
            autoAdded: g.autoAdded,
          }
        : g
    );
    onChangeDictRaw(serializeDictDsl(nextGroups));
    setLastDeletedDict(null);
    setLastCategoryChange(null);
    setLastPrimaryEdit(null);
    setLastMigratedRaw({ prevRaw, count: idxSet.size });
    setBatchPasteNotice(
      `已将 ${idxSet.size.toLocaleString()} 条中文词条从「域名（域）」迁至「地域（区）」`
    );
  };

  const handleUndoMigrateRegion = () => {
    if (!lastMigratedRaw) return;
    const { prevRaw, count } = lastMigratedRaw;
    onChangeDictRaw(prevRaw);
    setLastMigratedRaw(null);
    setBatchPasteNotice(`已撤销迁移，恢复 ${count.toLocaleString()} 条词条到原分类`);
  };

  const handleRemoveWhitelistWithUndo = (term: string) => {
    onRemoveWhitelist(term);
    setLastRemovedWhitelist(term);
  };

  const handleUndoRemoveWhitelist = () => {
    if (!lastRemovedWhitelist) return;
    const term = lastRemovedWhitelist;
    onAddWhitelist(term);
    setLastRemovedWhitelist(null);
  };

  const openCatMenu = (
    groupIdx: number,
    anchorEl: HTMLElement,
    alignRight: boolean
  ) => {
    setCatMenu((prev) => {
      if (prev && prev.groupIdx === groupIdx && prev.alignRight === alignRight) {
        return null;
      }
      const rect = anchorEl.getBoundingClientRect();
      const menuWidth = 196;
      const estimatedHeight = Math.min(360, (catOptions.length + 2) * 32 + 24);
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < estimatedHeight && rect.top > spaceBelow;
      let left = alignRight ? rect.right - menuWidth : rect.left;
      left = Math.max(8, Math.min(left, window.innerWidth - menuWidth - 8));
      const top = openUp ? rect.top - 6 : rect.bottom + 6;
      return { groupIdx, left, top, alignRight, openUp };
    });
  };

  const handleChangeGroupCategory = (
    groupIdx: number,
    nextCode: string,
    isUndo = false
  ) => {
    const target = groups[groupIdx];
    setCatMenu(null);
    if (!target) return;
    const prevCode = effectiveDictGroupCode(target);
    if (prevCode === nextCode) return;
    const next = groups.map((g, i) =>
      i === groupIdx
        ? {
            ...buildGroupForCode(g.primary, g.aliases, nextCode, g.customReplacement),
            autoAdded: g.autoAdded,
          }
        : g
    );
    onChangeDictRaw(serializeDictDsl(next));
    if (isUndo) {
      setLastCategoryChange(null);
      setBatchPasteNotice(null);
      return;
    }
    const nextLabel = catLabelMap.get(nextCode) ?? nextCode;
    setLastDeletedDict(null);
    setLastPrimaryEdit(null);
    setLastMigratedRaw(null);
    setLastCategoryChange({
      groupIdx,
      primary: target.primary,
      fromCode: prevCode,
      toCode: nextCode,
    });
    setBatchPasteNotice(
      `已将「${target.primary}」移至「${nextLabel}（${nextCode}）」`
    );
  };

  const handleUndoCategoryChange = () => {
    if (!lastCategoryChange) return;
    const { groupIdx, primary, fromCode } = lastCategoryChange;
    const idx =
      groups[groupIdx]?.primary === primary
        ? groupIdx
        : groups.findIndex((g) => g.primary === primary);
    if (idx >= 0) {
      handleChangeGroupCategory(idx, fromCode, true);
    } else {
      setLastCategoryChange(null);
      setBatchPasteNotice(null);
    }
  };

  const visibleFilterOptions = useMemo(
    () =>
      allKnownCatOptions.filter((c) => {
        if (DICT_RESIDENT_FILTER_CODES.has(c.code)) return true;
        return (categoryCounts.get(c.code) ?? 0) > 0;
      }),
    [allKnownCatOptions, categoryCounts]
  );

  const allFilterItems = useMemo(
    () => [
      { code: "all", label: "全部", count: groups.length },
      ...visibleFilterOptions.map((c) => ({
        code: c.code,
        label: c.label,
        count: categoryCounts.get(c.code) ?? 0,
      })),
    ],
    [groups.length, visibleFilterOptions, categoryCounts]
  );

  const activeOverflowCandidate = useMemo(() => {
    if (filterCode === "all") return null;
    const match = allKnownCatOptions.find((c) => c.code === filterCode);
    const label = match?.label ?? filterCode;
    return {
      code: filterCode,
      label,
      count: categoryCounts.get(filterCode) ?? 0,
    };
  }, [allKnownCatOptions, filterCode, categoryCounts]);

  const filterMeasureKey = useMemo(
    () =>
      `${allFilterItems.map((i) => `${i.code}:${i.label}:${i.count}`).join("|")}|active:${
        activeOverflowCandidate
          ? `${activeOverflowCandidate.code}:${activeOverflowCandidate.label}:${activeOverflowCandidate.count}`
          : "all"
      }`,
    [allFilterItems, activeOverflowCandidate]
  );

  useLayoutEffect(() => {
    if (mode !== "visual") return;
    const bar = filterBarRef.current;
    const measure = filterMeasureRef.current;
    if (!bar || !measure) return;

    const computeVisibleCount = () => {
      const availWidth = bar.clientWidth;
      if (availWidth <= 0) return;

      const gap = 6;
      const safetyPx = 4;
      const itemEls = measure.querySelectorAll<HTMLElement>("[data-measure-item]");
      const itemWidths = Array.from(itemEls).map((el) =>
        Math.ceil(el.getBoundingClientRect().width)
      );
      const totalCount = itemWidths.length;
      if (totalCount === 0) return;

      const idleMoreEl = measure.querySelector<HTMLElement>('[data-measure-more="idle"]');
      const activeMoreEl = measure.querySelector<HTMLElement>('[data-measure-more="active"]');
      const idleMoreWidth = idleMoreEl
        ? Math.ceil(idleMoreEl.getBoundingClientRect().width)
        : 86;
      const activeMoreWidth = activeMoreEl
        ? Math.ceil(activeMoreEl.getBoundingClientRect().width)
        : idleMoreWidth;

      const prefixWidths: number[] = new Array(totalCount + 1).fill(0);
      for (let i = 0; i < totalCount; i += 1) {
        prefixWidths[i + 1] = prefixWidths[i] + itemWidths[i];
      }

      const activeIdx = allFilterItems.findIndex((item) => item.code === filterCode);
      let nextK = 1;
      for (let k = totalCount; k >= 1; k -= 1) {
        const isActiveVisibleOnBar =
          filterCode === "all" || (activeIdx >= 0 && activeIdx < k);
        const moreWidth = isActiveVisibleOnBar ? idleMoreWidth : activeMoreWidth;
        const usedWidth = prefixWidths[k] + gap * k + moreWidth;
        if (usedWidth + safetyPx <= availWidth) {
          nextK = k;
          break;
        }
      }
      setVisibleFilterCount((prev) => (prev === nextK ? prev : nextK));
    };

    computeVisibleCount();

    if (typeof ResizeObserver === "undefined") return;
    let lastWidth = bar.clientWidth;
    const ro = new ResizeObserver((entries) => {
      const nextWidth = Math.round(entries[0]?.contentRect.width ?? bar.clientWidth);
      if (nextWidth !== lastWidth) {
        lastWidth = nextWidth;
        computeVisibleCount();
      }
    });
    ro.observe(bar);
    return () => ro.disconnect();
  }, [mode, filterMeasureKey, allFilterItems, filterCode]);

  const clampedVisibleCount = Math.max(1, Math.min(visibleFilterCount, allFilterItems.length));
  const visiblePills = allFilterItems.slice(0, clampedVisibleCount);
  const isSelectedVisible = visiblePills.some((item) => item.code === filterCode);
  const activeOverflowItem = !isSelectedVisible ? activeOverflowCandidate : null;

  const moreMenuGroups = useMemo(() => {
    const groupsList: Array<{
      key: string;
      title: string;
      items: Array<{ code: string; label: string }>;
    }> = [
      { key: "quick", title: "常用分类", items: QUICK_DICT_CATS },
      { key: "other", title: "其他分类", items: MORE_REGULAR_DICT_CATS },
    ];
    if (customTags.length > 0) {
      groupsList.push({
        key: "custom",
        title: "自定义标签",
        items: customTags.map((t) => ({ code: t.code, label: t.label })),
      });
    }
    const activeCompatCats = [...LEGACY_COMPAT_DICT_CATS, ...MORE_RARE_DICT_CATS].filter(
      (c) => (categoryCounts.get(c.code) ?? 0) > 0 || filterCode === c.code
    );
    if (activeCompatCats.length > 0) {
      groupsList.push({
        key: "rare",
        title: "历史兼容",
        items: activeCompatCats,
      });
    }
    return groupsList;
  }, [customTags, categoryCounts, filterCode]);

  const activeCatMenuGroup = catMenu ? indexedGroups[catMenu.groupIdx] ?? null : null;

  return (
    <div className="main-area">
      <div className="dict-profile-bar">
        <div className="dict-profile-bar-left">
          <ProfileSwitcher
            profiles={profiles}
            activeProfileId={activeProfileId}
            onSelectProfile={onSelectProfile}
            onOpenCreate={onOpenCreateProfile}
            onOpenManage={onOpenManageProfile}
            testIdPrefix="dict-profile"
          />
          <span className="dict-profile-hint" data-testid="dict-profile-hint">
            {activeProfile.isDefault
              ? "当前为「通用」基础词库（所有项目场景默认叠加生效）"
              : `正在编辑「${activeProfile.name}」专属词库（脱敏时自动叠加「通用」基础词库）`}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={onOpenManageProfile}
        >
          管理词库包
        </button>
      </div>
      {dictRecoveryNotice && (
        <div
          className="dict-persistence-banner is-recovered"
          data-testid="dict-recovery-banner"
          role="status"
        >
          <span>{dictRecoveryNotice}</span>
          <div className="dict-persistence-banner-actions">
            {onDismissRecoveryNotice && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={onDismissRecoveryNotice}
              >
                知道了
              </button>
            )}
          </div>
        </div>
      )}
      {dictStorageError && (
        <div
          className="dict-persistence-banner is-error"
          data-testid="dict-storage-error-banner"
          role="alert"
        >
          <span>{dictStorageError}</span>
          <div className="dict-persistence-banner-actions">
            {onListDictBackups && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void openBackupsModal()}
              >
                恢复历史备份
              </button>
            )}
            {onOpenDictDir && (
              <button type="button" className="btn btn-sm" onClick={onOpenDictDir}>
                打开词库目录
              </button>
            )}
          </div>
        </div>
      )}
      {dictSaveStatus === "error" && dictSaveError && (
        <div
          className="dict-persistence-banner is-error"
          data-testid="dict-save-error-banner"
          role="alert"
        >
          <span>词库保存失败（修改暂存于内存，升级或重启会丢失）：{dictSaveError}</span>
          <div className="dict-persistence-banner-actions">
            {onRetryDictSave && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="dict-save-retry-btn"
                onClick={onRetryDictSave}
              >
                重试保存
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={onExportToml}>
              导出备份
            </button>
          </div>
        </div>
      )}
      <div className="dict-grid">
        <section className="pane">
          <div className="pane-header dict-pane-header">
            <div className="pane-title-group">
              <span
                className="pane-title"
                title={`最高优先级，修改后自动实时保存至本机（${dictDataDir}）并同步备份镜像，升级不丢失`}
              >
                自定义必脱词库
              </span>
              <span
                className={`dict-autosave-flash${
                  dictSaveStatus === "saving"
                    ? " is-saving"
                    : dictSaveStatus === "saved"
                      ? " is-saved"
                      : dictSaveStatus === "error"
                        ? " is-error"
                        : ""
                }`}
                data-testid="dict-autosave-flash"
                aria-live="polite"
                title={
                  dictSaveStatus === "error"
                    ? dictSaveError ?? "保存失败"
                    : `本机目录：${dictDataDir}（含自动镜像与最近 10 份历史快照，升级保留）`
                }
              >
                {dictSaveStatus === "saving"
                  ? "保存中…"
                  : dictSaveStatus === "saved"
                    ? "已保存至本机"
                    : dictSaveStatus === "error"
                      ? "保存失败"
                      : ""}
              </span>
            </div>
            {mode === "visual" && (
              <div className="dict-header-search-slot" data-testid="dict-header-search-slot">
                <div className="dict-header-search-wrap">
                  <svg
                    className="dict-header-search-icon"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    aria-hidden="true"
                  >
                    <circle cx="7" cy="7" r="4.8" />
                    <path d="M10.7 10.7L14 14" strokeLinecap="round" />
                  </svg>
                  <input
                    className="dict-header-search-input"
                    data-testid="dict-search-input"
                    aria-label="搜索词条"
                    placeholder="搜索词条..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && search) {
                        e.stopPropagation();
                        setSearch("");
                      }
                    }}
                  />
                  {search && (
                    <button
                      type="button"
                      className="dict-header-search-clear"
                      data-testid="dict-search-clear-btn"
                      aria-label="清空搜索"
                      title="清空搜索 (Esc)"
                      onClick={() => setSearch("")}
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="dict-pane-actions">
              {mode === "visual" ? (
                <>
                  <button
                    type="button"
                    className={`btn btn-sm${showSingleAdd ? " is-active" : ""}`}
                    data-testid="dict-single-add-toggle-btn"
                    aria-expanded={showSingleAdd}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setOverflowMenuOpen(false);
                      setShowSingleAdd((v) => {
                        const next = !v;
                        if (next) {
                          setShowBatchPaste(false);
                          window.setTimeout(() => singlePrimaryInputRef.current?.focus(), 0);
                        }
                        return next;
                      });
                    }}
                  >
                    逐条添词
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm${showBatchPaste ? " is-active" : ""}`}
                    data-testid="dict-batch-paste-toggle-btn"
                    aria-expanded={showBatchPaste}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setOverflowMenuOpen(false);
                      setShowBatchPaste((v) => {
                        const next = !v;
                        if (next) {
                          setShowSingleAdd(false);
                          window.setTimeout(() => batchPasteRef.current?.focus(), 0);
                        }
                        return next;
                      });
                    }}
                  >
                    批量添词
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-testid="dict-return-visual-btn"
                  onClick={() => setMode("visual")}
                >
                  返回列表模式
                </button>
              )}
              <div className="dropdown-wrap" ref={moreMenuRef}>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="dict-more-menu-btn"
                  aria-expanded={moreMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => {
                    setOverflowMenuOpen(false);
                    setMoreMenuOpen((v) => !v);
                  }}
                >
                  更多 ▾
                </button>
                {moreMenuOpen && (
                  <div className="dropdown-menu" role="menu" aria-label="词库更多操作">
                    <button
                      type="button"
                      className="dropdown-item dict-more-text-item"
                      role="menuitem"
                      data-testid="dict-text-mode-btn"
                      title="以纯文本格式查看或批量编辑词库"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setMode((m) => (m === "visual" ? "text" : "visual"));
                      }}
                    >
                      {mode === "visual" ? (
                        <>
                          <span>查看词库</span>
                          <span className="dropdown-item-sub">纯文本</span>
                        </>
                      ) : (
                        <span>返回列表模式</span>
                      )}
                    </button>
                    <div className="dropdown-divider" />
                    <button
                      type="button"
                      className="dropdown-item"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onImportToml();
                      }}
                    >
                      导入自定义词库 (.toml)
                    </button>
                    <button
                      type="button"
                      className="dropdown-item"
                      role="menuitem"
                      data-testid="dict-export-toml-btn"
                      title="仅用于备份或分享给同事；日常修改已自动保存至本机"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onExportToml();
                      }}
                    >
                      导出自定义词库 (.toml)
                    </button>
                    {(onListDictBackups || onOpenDictDir) && (
                      <>
                        <div className="dropdown-divider" />
                        {onListDictBackups && (
                          <button
                            type="button"
                            className="dropdown-item"
                            role="menuitem"
                            data-testid="dict-open-backups-btn"
                            title="查看并恢复本机自动留存的历史与升级前词库快照"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              void openBackupsModal();
                            }}
                          >
                            恢复历史备份
                          </button>
                        )}
                        {onOpenDictDir && (
                          <button
                            type="button"
                            className="dropdown-item"
                            role="menuitem"
                            data-testid="dict-open-dir-btn"
                            title={`在文件管理器中打开 ${dictDataDir}`}
                            onClick={() => {
                              setMoreMenuOpen(false);
                              onOpenDictDir();
                            }}
                          >
                            打开词库存储目录
                          </button>
                        )}
                      </>
                    )}
                    {(groups.length > 0 || canBatchDelete || autoDictTerms.size > 0) && (
                      <>
                        <div className="dropdown-divider" />
                        {groups.length > 0 && (
                          <button
                            type="button"
                            className="dropdown-item dropdown-item-danger"
                            role="menuitem"
                            data-testid="dict-clear-all-btn"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              setBatchDeleteMode("all");
                            }}
                          >
                            清空全部词库 ({groups.length.toLocaleString()})
                          </button>
                        )}
                        {canBatchDelete && (
                          <button
                            type="button"
                            className="dropdown-item dropdown-item-danger"
                            role="menuitem"
                            data-testid="dict-clear-filtered-btn"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              setBatchDeleteMode("filtered");
                            }}
                          >
                            {filteredClearMenuLabel}
                          </button>
                        )}
                        {autoDictTerms.size > 0 && (
                          <button
                            type="button"
                            className="dropdown-item dropdown-item-danger"
                            role="menuitem"
                            data-testid="dict-clear-auto-btn"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              onClearAutoDictTerms();
                            }}
                          >
                            清理模型自动词条 ({autoDictTerms.size.toLocaleString()})
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {mode === "visual" ? (
            <>
              {showSingleAdd && (
                <div className="dict-add-row dict-single-add-row" data-testid="dict-single-add-row">
                  <select
                    className="select"
                    data-testid="dict-add-cat-select"
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value)}
                  >
                    <optgroup label="常用分类">
                      {QUICK_DICT_CATS.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.label}（{c.code}）
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="其他分类">
                      {MORE_REGULAR_DICT_CATS.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.label}（{c.code}）
                        </option>
                      ))}
                    </optgroup>
                    {customTags.length > 0 && (
                      <optgroup label="自定义标签">
                        {customTags.map((t) => (
                          <option key={t.code} value={t.code}>
                            {t.label}（{t.code}）
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <input
                    ref={singlePrimaryInputRef}
                    className="input"
                    data-testid="dict-add-primary-input"
                    style={{ flex: 1.4 }}
                    placeholder={addCatPlaceholder}
                    value={newPrimary}
                    onChange={(e) => setNewPrimary(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleQuickAdd()}
                  />
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    placeholder="简称/别称（选填，逗号隔开）"
                    value={newAliases}
                    onChange={(e) => setNewAliases(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleQuickAdd()}
                  />
                  <button className="btn btn-primary" onClick={handleQuickAdd}>
                    添加
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setShowSingleAdd(false)}
                  >
                    收起
                  </button>
                </div>
              )}

              {showBatchPaste && (
                <div className="batch-paste-box">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span className="pane-meta">
                      每行一条，支持直接粘贴 Excel 多列（第一列为全称，后续列为简称）
                    </span>
                    <div className="batch-paste-cat-wrap">
                      <label
                        className="batch-paste-cat-label"
                        htmlFor="dict-batch-paste-cat-select"
                        data-testid="dict-batch-paste-cat-label"
                      >
                        添加为
                      </label>
                      <select
                        id="dict-batch-paste-cat-select"
                        className="select"
                        data-testid="dict-batch-paste-cat-select"
                        value={batchPasteCode}
                        onChange={(e) => setBatchPasteCode(e.target.value)}
                      >
                        <optgroup label="常用分类">
                          {QUICK_DICT_CATS.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.label}（{c.code}）
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="其他分类">
                          {MORE_REGULAR_DICT_CATS.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.label}（{c.code}）
                            </option>
                          ))}
                        </optgroup>
                        {customTags.length > 0 && (
                          <optgroup label="自定义标签">
                            {customTags.map((t) => (
                              <option key={t.code} value={t.code}>
                                {t.label}（{t.code}）
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </div>
                  </div>
                  <textarea
                    ref={batchPasteRef}
                    className="input"
                    data-testid="dict-batch-paste-textarea"
                    rows={4}
                    placeholder={batchCatPlaceholder}
                  />
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                    <button className="btn btn-sm" onClick={() => setShowBatchPaste(false)}>
                      取消
                    </button>
                    <button
                      className="btn btn-sm btn-primary"
                      data-testid="dict-batch-paste-confirm-btn"
                      onClick={handleBatchPaste}
                    >
                      确认添加
                    </button>
                  </div>
                </div>
              )}

              <div className="dict-toolbar" data-testid="dict-toolbar">
                <div className="filter-pills-row" ref={filterBarRef}>
                  <div
                    className="filter-pills-measure"
                    ref={filterMeasureRef}
                    aria-hidden="true"
                  >
                    {allFilterItems.map((item) => (
                      <span
                        key={item.code}
                        className={`filter-pill-measure${filterCode === item.code ? " active" : ""}`}
                        data-measure-item={item.code}
                      >
                        {item.label} ({item.count})
                      </span>
                    ))}
                    <span
                      className="filter-pill-measure filter-pill-more"
                      data-measure-more="idle"
                    >
                      {DICT_OVERFLOW_FILTER_LABEL} ▾
                    </span>
                    {activeOverflowCandidate && (
                      <span
                        className="filter-pill-measure filter-pill-more active"
                        data-measure-more="active"
                      >
                        {activeOverflowCandidate.label} ({activeOverflowCandidate.count}) ▾
                      </span>
                    )}
                  </div>
                  <div className="filter-pills">
                    {visiblePills.map((item) => (
                      <button
                        key={item.code}
                        type="button"
                        data-testid={
                          item.code === "all"
                            ? "dict-filter-pill-all"
                            : `dict-filter-pill-${item.code}`
                        }
                        className={`filter-pill ${filterCode === item.code ? "active" : ""}`}
                        onClick={() => {
                          setFilterCode(item.code);
                          setOverflowMenuOpen(false);
                        }}
                      >
                        {item.label} ({item.count})
                      </button>
                    ))}
                    <div
                      className="dropdown-wrap dict-filter-more-wrap"
                      ref={overflowMenuRef}
                    >
                      <button
                        type="button"
                        data-testid="dict-filter-more-btn"
                        aria-haspopup="menu"
                        aria-expanded={overflowMenuOpen}
                        className={`filter-pill filter-pill-more${activeOverflowItem ? " active" : ""}`}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setOverflowMenuOpen((prev) => {
                            const next = !prev;
                            if (next) {
                              const rect = overflowMenuRef.current?.getBoundingClientRect();
                              setOverflowMenuAlignLeft(Boolean(rect && rect.right < 304));
                            }
                            return next;
                          });
                        }}
                      >
                        {activeOverflowItem
                          ? `${activeOverflowItem.label} (${activeOverflowItem.count}) ▾`
                          : `${DICT_OVERFLOW_FILTER_LABEL} ▾`}
                      </button>
                      {overflowMenuOpen && (
                        <div
                          className={`dropdown-menu dict-filter-more-menu${overflowMenuAlignLeft || clampedVisibleCount <= 1 ? " align-left" : ""}`}
                          role="menu"
                          aria-label="更多分类筛选"
                          data-testid="dict-filter-more-menu"
                        >
                          {moreMenuGroups.map((group) => (
                            <div key={group.key} className="dict-filter-more-group">
                              <div className="dict-filter-more-group-header">
                                <span>{group.title}</span>
                                <span className="dict-filter-more-group-count">
                                  {group.items.length} 项
                                </span>
                              </div>
                              <div className="dict-filter-more-grid">
                                {group.items.map((item) => {
                                  const count = categoryCounts.get(item.code) ?? 0;
                                  const isCurrent = filterCode === item.code;
                                  return (
                                    <button
                                      key={item.code}
                                      type="button"
                                      role="menuitemradio"
                                      aria-checked={isCurrent}
                                      data-testid={`dict-filter-more-item-${item.code}`}
                                      className={`dropdown-item dict-filter-more-item${isCurrent ? " is-active" : ""}${count === 0 ? " is-zero" : ""}`}
                                      onClick={() => {
                                        setFilterCode(item.code);
                                        setOverflowMenuOpen(false);
                                      }}
                                    >
                                      <span className="dict-filter-more-item-label">
                                        <span className={`cat-tag ${catTagClassForCode(item.code)}`}>
                                          {item.code}
                                        </span>
                                        <span className="dict-filter-more-item-name">
                                          {item.label}
                                        </span>
                                      </span>
                                      <span className="dict-filter-more-item-right">
                                        <span
                                          className={`dict-filter-more-item-count${count === 0 ? " is-zero" : ""}`}
                                        >
                                          {count}
                                        </span>
                                        {isCurrent && (
                                          <span className="dict-cat-menu-check" aria-hidden="true">
                                            ✓
                                          </span>
                                        )}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {pureChineseInDomain.length > 0 && (
                <div className="dict-migrate-bar" data-testid="dict-migrate-region-bar">
                  <span>
                    检测到当前「域名」分类下有 <strong>{pureChineseInDomain.length}</strong> 条纯中文词条，可能是历史导入的地名/行政区划
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid="dict-migrate-region-btn"
                    onClick={handleMigrateChineseDomainToRegion}
                  >
                    一键移至「地域（区）」
                  </button>
                </div>
              )}

              {(batchPasteNotice || groups.length >= LARGE_DICT_HINT_THRESHOLD) && (
                <div className="dict-large-notice" data-testid="dict-large-notice">
                  <span>
                    {batchPasteNotice ??
                      `当前词库共 ${groups.length.toLocaleString()} 条，已自动开启分页渲染以保持流畅；大批量通用地名/行政区划建议建独立词库包按需切换。`}
                  </span>
                  {batchPasteNotice && (
                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      {lastCategoryChange && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          data-testid="dict-undo-category-btn"
                          onClick={handleUndoCategoryChange}
                        >
                          撤销
                        </button>
                      )}
                      {lastPrimaryEdit && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          data-testid="dict-undo-primary-btn"
                          onClick={handleUndoPrimaryEdit}
                        >
                          撤销
                        </button>
                      )}
                      {lastMigratedRaw && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          data-testid="dict-undo-migrate-btn"
                          onClick={handleUndoMigrateRegion}
                        >
                          撤销
                        </button>
                      )}
                      {lastDeletedDict && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          data-testid="dict-undo-delete-btn"
                          onClick={handleUndoBatchDelete}
                        >
                          撤销
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => {
                          setBatchPasteNotice(null);
                          setLastCategoryChange(null);
                          setLastPrimaryEdit(null);
                          setLastMigratedRaw(null);
                          setLastDeletedDict(null);
                        }}
                      >
                        知道了
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="pane-body">
                <div className="dict-list">
                  {visibleGroups.map((g) => (
                    <div key={g.idx} className="dict-row">
                      <div className="dict-row-left">
                        <button
                          type="button"
                          className={`cat-tag cat-tag-btn ${catTagClassForCode(g.code)}${
                            catMenu?.groupIdx === g.idx && !catMenu.alignRight ? " is-open" : ""
                          }`}
                          data-cat-menu-trigger="true"
                          data-testid="dict-cat-badge-btn"
                          aria-haspopup="menu"
                          aria-expanded={catMenu?.groupIdx === g.idx && !catMenu.alignRight}
                          aria-label={`修改「${g.primary}」的类别，当前为${catLabelMap.get(g.code) ?? g.code}`}
                          title="点击修改类别"
                          onClick={(e) => openCatMenu(g.idx, e.currentTarget, false)}
                        >
                          <span>{g.code}</span>
                          <span className="cat-tag-caret" aria-hidden="true">▾</span>
                        </button>
                        {editingPrimaryIdx === g.idx ? (
                          <span className="dict-primary-edit-wrap">
                            <input
                              autoFocus
                              className="input dict-primary-edit-input"
                              data-testid="dict-primary-edit-input"
                              aria-label={`修改词条「${g.primary}」`}
                              value={editingPrimaryVal}
                              onChange={(e) => {
                                setEditingPrimaryVal(e.target.value);
                                if (editingPrimaryError) setEditingPrimaryError(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  commitEditingPrimary(g.idx);
                                }
                                if (e.key === "Escape") {
                                  e.preventDefault();
                                  cancelEditingPrimary();
                                }
                              }}
                              onBlur={() => {
                                if (!editingPrimaryError) {
                                  commitEditingPrimary(g.idx);
                                }
                              }}
                            />
                            {editingPrimaryError && (
                              <span
                                className="dict-primary-edit-error"
                                data-testid="dict-primary-edit-error"
                              >
                                {editingPrimaryError}
                              </span>
                            )}
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="dict-primary-btn"
                            data-testid="dict-primary-btn"
                            title="点击修改词条"
                            onClick={() => startEditingPrimary(g.idx, g.primary)}
                          >
                            {g.primary}
                          </button>
                        )}
                        {g.autoAdded && <span className="auto-tag">模型自动</span>}
                        {g.aliases.map((a) => (
                          <span key={a} className="alias-chip">
                            {a}
                            <button onClick={() => handleRemoveAlias(g.idx, a)}>×</button>
                          </span>
                        ))}
                        {addingAliasIdx === g.idx ? (
                          <input
                            autoFocus
                            className="input"
                            style={{ width: 110, padding: "2px 6px", fontSize: 12.5 }}
                            placeholder="输入简称回车"
                            value={inlineAliasVal}
                            onChange={(e) => setInlineAliasVal(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleAddInlineAlias(g.idx);
                              if (e.key === "Escape") {
                                setAddingAliasIdx(null);
                                setInlineAliasVal("");
                              }
                            }}
                            onBlur={() => {
                              setAddingAliasIdx(null);
                              setInlineAliasVal("");
                            }}
                          />
                        ) : (
                          <button
                            className="btn btn-sm btn-ghost"
                            onClick={() => {
                              setAddingAliasIdx(g.idx);
                              setInlineAliasVal("");
                            }}
                          >
                            + 简称
                          </button>
                        )}
                      </div>
                      <div className="dict-row-right">
                        <button
                          type="button"
                          className={`dict-preview-btn${
                            catMenu?.groupIdx === g.idx && catMenu.alignRight ? " is-open" : ""
                          }`}
                          data-cat-menu-trigger="true"
                          data-testid="dict-cat-preview-btn"
                          aria-haspopup="menu"
                          aria-expanded={catMenu?.groupIdx === g.idx && catMenu.alignRight}
                          aria-label={`修改「${g.primary}」的脱敏类别`}
                          title={
                            g.customReplacement
                              ? `指定替换为「${g.customReplacement}」（仿真和占位符模式生效，掩码模式仍为星号；点击修改类别）`
                              : g.aliases.length > 0 && linkAliasTokens
                                ? `别名组关联编号：主词 ${lb}${g.code}01${rb}，简称依次 ${lb}${g.code}01a${rb}…（点击修改类别）`
                                : "点击修改类别"
                          }
                          onClick={(e) => openCatMenu(g.idx, e.currentTarget, true)}
                        >
                          {g.customReplacement ? (
                            <span
                              className="dict-replacement-badge"
                              data-testid="dict-custom-replacement-badge"
                            >
                              → {g.customReplacement}
                            </span>
                          ) : g.aliases.length > 0 && linkAliasTokens ? (
                            <span data-testid="dict-alias-link-preview">
                              → {lb}{g.code}01{rb} / {lb}{g.code}01a{rb}
                            </span>
                          ) : (
                            <>
                              → {lb}
                              {g.code}
                              {rb}
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost dict-delete-btn"
                          title="删除词条"
                          aria-label={`删除词条「${g.primary}」`}
                          onClick={() => handleDeleteGroup(g.idx)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  ))}
                  {filtered.length === 0 && (
                    <div className="dict-empty-hint">
                      {groups.length === 0 ? "当前词库为空，可点击上方「逐条添词」或「批量添词」录入词条" : "没有匹配的词条"}
                    </div>
                  )}
                </div>
              </div>
              {filtered.length > DICT_PAGE_SIZE && (
                <div className="dict-pagination" data-testid="dict-pagination">
                  <span className="pane-meta">
                    显示第 {pageStart + 1}–{Math.min(pageStart + DICT_PAGE_SIZE, filtered.length)} 条，共{" "}
                    {filtered.length.toLocaleString()} 条
                  </span>
                  <div className="dict-pagination-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={safePage <= 1}
                      onClick={() => setPage(1)}
                    >
                      首页
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      上一页
                    </button>
                    <span className="dict-page-indicator">
                      {safePage} / {totalPages}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      下一页
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage(totalPages)}
                    >
                      末页
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : groups.length > TEXT_MODE_GUARD_THRESHOLD && !forceTextMode ? (
            <div className="pane-body">
              <div className="dict-text-guard" data-testid="dict-text-guard">
                <div className="dict-text-guard-title">
                  当前词库共有 {groups.length.toLocaleString()} 条词条
                </div>
                <p className="setting-desc" style={{ margin: 0, lineHeight: 1.6 }}>
                  在纯文本编辑框中一次性加载超大词库可能导致页面输入卡顿。建议留在「列表模式」按分类筛选、搜索或批量删除，或点击「导出自定义词库 (.toml)」后用外部编辑器批量编辑再导回。
                </p>
                <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setMode("visual")}
                  >
                    返回列表模式
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={onExportToml}
                  >
                    导出自定义词库 (.toml)
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    data-testid="dict-force-text-btn"
                    onClick={() => setForceTextMode(true)}
                  >
                    仍要展开文本编辑
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="pane-body">
              <textarea
                className="editor-textarea"
                style={{ fontFamily: "var(--font-mono)", fontSize: 14 }}
                value={dictRaw}
                onChange={(e) => onChangeDictRaw(e.target.value, true)}
              />
            </div>
          )}
        </section>

        <section className="pane">
          <div className="pane-header">
            <span
              className="pane-title"
              data-testid="whitelist-pane-title"
              title="放入这里的词句、短语或公开机构名将始终保留原文，防止被规则或模型误识别（如「定期存款银行」「财政部」「集团党组」）。"
            >
              永不脱敏白名单（保留公开词与易误识别词句）
            </span>
            <span className="pane-meta">{whitelist.length} 条</span>
          </div>
          <div className="dict-add-row dict-wl-add-row" data-testid="dict-wl-add-row">
            <input
              className="input"
              data-testid="whitelist-add-input"
              style={{ flex: 1 }}
              placeholder="输入无需脱敏的词句、公共机构或固定短语，回车添加..."
              value={wlInput}
              onChange={(e) => setWlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && wlInput.trim()) {
                  onAddWhitelist(wlInput.trim());
                  setWlInput("");
                }
              }}
            />
            <button
              className="btn btn-primary"
              onClick={() => {
                if (wlInput.trim()) {
                  onAddWhitelist(wlInput.trim());
                  setWlInput("");
                }
              }}
            >
              添加
            </button>
          </div>
          <div className="pane-body">
            {lastRemovedWhitelist && (
              <div className="dict-large-notice wl-undo-notice" data-testid="wl-undo-notice">
                <span>已移出白名单「{lastRemovedWhitelist}」</span>
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-testid="wl-undo-btn"
                    onClick={handleUndoRemoveWhitelist}
                  >
                    撤销
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setLastRemovedWhitelist(null)}
                  >
                    知道了
                  </button>
                </div>
              </div>
            )}
            <div className="whitelist-tags">
              {visibleWhitelist.map((term) => (
                <button
                  key={term}
                  type="button"
                  className="wl-tag wl-tag-removable"
                  data-testid="wl-tag-btn"
                  title={`点击任意位置移出白名单「${term}」`}
                  aria-label={`移出白名单 ${term}`}
                  onClick={() => handleRemoveWhitelistWithUndo(term)}
                >
                  <span>{term}</span>
                  <span className="wl-tag-x" aria-hidden="true">×</span>
                </button>
              ))}
            </div>
          </div>
          {whitelist.length > WHITELIST_PAGE_SIZE && (
            <div className="dict-pagination">
              <span className="pane-meta">
                第 {safeWlPage} / {wlTotalPages} 页（共 {whitelist.length.toLocaleString()} 条）
              </span>
              <div className="dict-pagination-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={safeWlPage <= 1}
                  onClick={() => setWlPage((p) => Math.max(1, p - 1))}
                >
                  上一页
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={safeWlPage >= wlTotalPages}
                  onClick={() => setWlPage((p) => Math.min(wlTotalPages, p + 1))}
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </section>
      </div>

      {catMenu && activeCatMenuGroup && (
        <div
          ref={catMenuRef}
          className="dropdown-menu dict-cat-menu"
          role="menu"
          aria-label={`选择「${activeCatMenuGroup.primary}」的类别`}
          data-testid="dict-cat-menu"
          style={{
            left: catMenu.left,
            top: catMenu.top,
            transform: catMenu.openUp ? "translateY(-100%)" : undefined,
          }}
        >
          <div className="dict-cat-menu-group-label">常用分类</div>
          {QUICK_DICT_CATS.map((c) => {
            const isCurrent = c.code === activeCatMenuGroup.code;
            return (
              <button
                key={c.code}
                type="button"
                role="menuitemradio"
                aria-checked={isCurrent}
                className={`dropdown-item dict-cat-menu-item${isCurrent ? " is-active" : ""}`}
                data-testid={`dict-cat-option-${c.code}`}
                onClick={() => handleChangeGroupCategory(activeCatMenuGroup.idx, c.code)}
              >
                <span className="dict-cat-menu-label">
                  <span className={`cat-tag ${catTagClassForCode(c.code)}`}>{c.code}</span>
                  <span>{c.label}</span>
                </span>
                {isCurrent && (
                  <span className="dict-cat-menu-check" aria-hidden="true">
                    ✓
                  </span>
                )}
              </button>
            );
          })}
          <div className="dropdown-divider" />
          <div className="dict-cat-menu-group-label">其他分类</div>
          {MORE_REGULAR_DICT_CATS.map((c) => {
            const isCurrent = c.code === activeCatMenuGroup.code;
            return (
              <button
                key={c.code}
                type="button"
                role="menuitemradio"
                aria-checked={isCurrent}
                className={`dropdown-item dict-cat-menu-item${isCurrent ? " is-active" : ""}`}
                data-testid={`dict-cat-option-${c.code}`}
                onClick={() => handleChangeGroupCategory(activeCatMenuGroup.idx, c.code)}
              >
                <span className="dict-cat-menu-label">
                  <span className={`cat-tag ${catTagClassForCode(c.code)}`}>{c.code}</span>
                  <span>{c.label}</span>
                </span>
                {isCurrent && (
                  <span className="dict-cat-menu-check" aria-hidden="true">
                    ✓
                  </span>
                )}
              </button>
            );
          })}
          {customTags.length > 0 && (
            <>
              <div className="dropdown-divider" />
              <div className="dict-cat-menu-group-label">自定义标签</div>
              {customTags.map((t) => {
                const isCurrent = t.code === activeCatMenuGroup.code;
                return (
                  <button
                    key={t.code}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isCurrent}
                    className={`dropdown-item dict-cat-menu-item${isCurrent ? " is-active" : ""}`}
                    data-testid={`dict-cat-option-${t.code}`}
                    onClick={() => handleChangeGroupCategory(activeCatMenuGroup.idx, t.code)}
                  >
                    <span className="dict-cat-menu-label">
                      <span className={`cat-tag ${catTagClassForCode(t.code)}`}>{t.code}</span>
                      <span>{t.label}</span>
                    </span>
                    {isCurrent && (
                      <span className="dict-cat-menu-check" aria-hidden="true">
                        ✓
                      </span>
                    )}
                  </button>
                );
              })}
            </>
          )}
          {MORE_RARE_DICT_CATS.some((c) => c.code === activeCatMenuGroup.code) && (
            <>
              <div className="dropdown-divider" />
              <div className="dict-cat-menu-group-label">历史兼容</div>
              {MORE_RARE_DICT_CATS.filter((c) => c.code === activeCatMenuGroup.code).map((c) => (
                <button
                  key={c.code}
                  type="button"
                  role="menuitemradio"
                  aria-checked
                  className="dropdown-item dict-cat-menu-item is-active"
                  data-testid={`dict-cat-option-${c.code}`}
                  onClick={() => handleChangeGroupCategory(activeCatMenuGroup.idx, c.code)}
                >
                  <span className="dict-cat-menu-label">
                    <span className={`cat-tag ${catTagClassForCode(c.code)}`}>{c.code}</span>
                    <span>{c.label}</span>
                  </span>
                  <span className="dict-cat-menu-check" aria-hidden="true">
                    ✓
                  </span>
                </button>
              ))}
            </>
          )}
        </div>
      )}

      {batchDeleteMode && (
        <div
          className="sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={batchDeleteMode === "all" ? "清空全部词库确认" : "清空当前筛选词条确认"}
          {...batchDeleteBackdropDismiss}
        >
          <div className="sheet" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <span className="sheet-title">
                {batchDeleteMode === "all"
                  ? activeProfile.isDefault
                    ? `确认清空全部词库的 ${groups.length.toLocaleString()} 条词条？`
                    : `确认清空「${activeProfile.name}」词库包的全部 ${groups.length.toLocaleString()} 条词条？`
                  : filteredClearScope === "category"
                    ? `确认清空「${activeFilterLabel}」词库的 ${filtered.length.toLocaleString()} 条词条？`
                    : filteredClearScope === "search"
                      ? `确认清空当前搜索结果的 ${filtered.length.toLocaleString()} 条词条？`
                      : `确认清空「${activeFilterLabel}」搜索结果的 ${filtered.length.toLocaleString()} 条词条？`}
              </span>
              <button
                className="btn btn-sm btn-ghost"
                onClick={() => setBatchDeleteMode(null)}
              >
                ×
              </button>
            </div>
            <div className="sheet-body">
              <p className="setting-desc" style={{ margin: 0, lineHeight: 1.6 }}>
                {batchDeleteMode === "all"
                  ? activeProfile.isDefault
                    ? `将移除「${activeProfile.name}」基础词库中的全部 ${groups.length.toLocaleString()} 条词条并立即生效（清空后可点顶部提示栏「撤销」恢复）。如不确定，建议先点「先导出备份」留底，或改用单条删除。`
                    : `将移除「${activeProfile.name}」专属词库包中的全部 ${groups.length.toLocaleString()} 条词条并立即生效（「通用」基础词库及其他词库包不受影响；清空后可点顶部提示栏「撤销」恢复）。如不确定，建议先点「先导出备份」留底，或改用单条删除。`
                  : filteredClearScope === "category"
                    ? `仅移除「${activeFilterLabel}」分类下的 ${filtered.length.toLocaleString()} 条词条，其余分类词条不受影响。清空会立即生效（清空后可点顶部提示栏「撤销」恢复）；软件内的词库随时可以增删改，如需留底文件可先点「先导出备份」。`
                    : filteredClearScope === "search"
                      ? `仅移除当前搜索「${trimmedSearch}」匹配的 ${filtered.length.toLocaleString()} 条词条，其余词条不受影响。清空会立即生效（清空后可点顶部提示栏「撤销」恢复）；软件内的词库随时可以增删改，如需留底文件可先点「先导出备份」。`
                      : `仅移除「${activeFilterLabel}」分类下匹配「${trimmedSearch}」的 ${filtered.length.toLocaleString()} 条词条，该分类下其余词条及其他分类均不受影响。清空会立即生效（清空后可点顶部提示栏「撤销」恢复）；如需留底文件可先点「先导出备份」。`}
              </p>
            </div>
            <div className="sheet-footer">
              <button className="btn" onClick={() => setBatchDeleteMode(null)}>
                取消
              </button>
              <button
                className="btn btn-ghost"
                data-testid="dict-batch-delete-backup-btn"
                onClick={() => onExportToml()}
              >
                先导出备份
              </button>
              <button
                className="btn btn-danger"
                data-testid="dict-batch-delete-confirm-btn"
                onClick={handleBatchDelete}
              >
                确认清空
              </button>
            </div>
          </div>
        </div>
      )}

      {backupsModalOpen && (
        <div
          className="sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="恢复词库历史备份"
          data-testid="dict-backups-modal"
          {...backupsBackdropDismiss}
        >
          <div className="sheet" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <span className="sheet-title">词库本机历史备份（最近 10 份）</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setBackupsModalOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="sheet-body">
              <p className="setting-desc" style={{ marginTop: 0, marginBottom: 10 }}>
                每次保存与版本升级前会自动在本机留存快照（目录：<code>{dictDataDir}</code>）。恢复前会先为当前词库另存一份安全快照。
              </p>
              {backupsLoading ? (
                <div className="setting-desc">正在读取本机备份列表…</div>
              ) : backupsError ? (
                <div className="profile-error">{backupsError}</div>
              ) : backupsList.length === 0 ? (
                <div className="setting-desc">
                  暂无历史备份快照；添加或修改任意词条后会自动生成备份。
                </div>
              ) : (
                <div className="dict-backups-list">
                  {backupsList.map((b) => (
                    <div key={b.id} className="dict-backup-row">
                      <div className="dict-backup-meta">
                        <div className="dict-backup-title">
                          <span>{formatBackupTime(b.createdAt)}</span>
                          <span className="dict-backup-tag">{formatBackupReason(b.reason)}</span>
                          {b.appVersion && <span className="pane-meta">v{b.appVersion}</span>}
                        </div>
                        <div className="dict-backup-sub">
                          {b.profileCount} 个词库包 · {b.totalDictEntries} 条必脱词 ·{" "}
                          {b.totalWhitelistEntries} 条白名单
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        data-testid={`dict-backup-restore-btn-${b.id}`}
                        disabled={restoringBackupId !== null}
                        onClick={async () => {
                          if (!onRestoreDictBackup) return;
                          setRestoringBackupId(b.id);
                          setBackupsError(null);
                          try {
                            await onRestoreDictBackup(b.id);
                            setBackupsModalOpen(false);
                          } catch (e) {
                            setBackupsError(e instanceof Error ? e.message : String(e));
                          } finally {
                            setRestoringBackupId(null);
                          }
                        }}
                      >
                        {restoringBackupId === b.id ? "恢复中…" : "恢复此备份"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="sheet-footer">
              {onOpenDictDir && (
                <button type="button" className="btn btn-ghost" onClick={onOpenDictDir}>
                  打开词库存储目录
                </button>
              )}
              <button type="button" className="btn" onClick={() => setBackupsModalOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
