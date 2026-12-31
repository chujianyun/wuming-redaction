import React, { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_PROFILE_ID, DEFAULT_PROFILE_NAME } from "../api";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { CustomTag, CUSTOM_DICT_CODE, RedactionProfileSummary } from "../types";
import { validateCustomReplacement } from "../utils/customReplaceGuard";
import { suggestCustomReplacements } from "../utils/customReplaceSuggestions";
import {
  findDictTermMatch,
  formatDictRightSide,
  parseAliasesInput,
} from "../utils/dictUpsert";
import {
  ADD_DICT_CAT_OPTIONS,
  findLegacyCompatDictCat,
  findRareCompatDictCat,
  isLegacyCompatDictCatCode,
  isRareFixedDictCatCode,
} from "../utils/dictCategories";

export { ADD_DICT_CAT_OPTIONS };

export interface AddToDictConfirmPayload {
  primary: string;
  catCode: string;
  aliases: string[];
  targetProfileId: string;
  customReplacement?: string;
}

interface AddToDictModalProps {
  open: boolean;
  mode: "suspect" | "session" | "edit";
  initialTerm: string;
  initialCatCode: string;
  initialAliases?: string[];
  initialCustomReplacement?: string;
  initialProfileId?: string;
  customTags: CustomTag[];
  profiles: RedactionProfileSummary[];
  activeProfileId: string;
  activeDictRaw: string;
  defaultDictRaw: string;
  corpusText?: string;
  usedTokensMap?: ReadonlyMap<string, string>;
  onConfirm: (payload: AddToDictConfirmPayload) => void;
  onRemove?: (targetProfileId: string) => void;
  onClose: () => void;
}

export const AddToDictModal: React.FC<AddToDictModalProps> = ({
  open,
  mode,
  initialTerm,
  initialCatCode,
  initialAliases = [],
  initialCustomReplacement = "",
  initialProfileId,
  customTags,
  profiles,
  activeProfileId,
  activeDictRaw,
  defaultDictRaw,
  corpusText,
  usedTokensMap,
  onConfirm,
  onRemove,
  onClose,
}) => {
  const catOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ code: string; label: string }> = [];
    for (const c of ADD_DICT_CAT_OPTIONS) {
      seen.add(c.code);
      list.push(c);
    }
    for (const t of customTags) {
      if (!seen.has(t.code)) {
        seen.add(t.code);
        list.push({ code: t.code, label: t.label });
      }
    }
    if (isLegacyCompatDictCatCode(initialCatCode) && !seen.has(initialCatCode)) {
      const compat = findLegacyCompatDictCat(initialCatCode);
      if (compat) {
        seen.add(compat.code);
        list.push(compat);
      }
    }
    if (isRareFixedDictCatCode(initialCatCode) && !seen.has(initialCatCode)) {
      const compat = findRareCompatDictCat(initialCatCode);
      if (compat) {
        seen.add(compat.code);
        list.push(compat);
      }
    }
    return list;
  }, [customTags, initialCatCode]);

  const resolveInitialCatCode = (code: string) =>
    catOptions.some((c) => c.code === code) ? code : CUSTOM_DICT_CODE;

  const [primary, setPrimary] = useState(initialTerm);
  const [catCode, setCatCode] = useState(() => resolveInitialCatCode(initialCatCode));
  const [aliasesInput, setAliasesInput] = useState(() => initialAliases.join(", "));
  const [customReplacementInput, setCustomReplacementInput] = useState(
    () => initialCustomReplacement
  );
  const [targetProfileId, setTargetProfileId] = useState(initialProfileId ?? activeProfileId);
  const primaryRef = useRef<HTMLInputElement | null>(null);
  const aliasesRef = useRef<HTMLInputElement | null>(null);
  const backdropDismiss = useBackdropDismiss(onClose);

  const activeProfile = useMemo(
    () =>
      profiles.find((p) => p.id === activeProfileId) ?? {
        id: DEFAULT_PROFILE_ID,
        name: DEFAULT_PROFILE_NAME,
        isDefault: true,
        dictCount: 0,
        whitelistCount: 0,
        updatedAt: "",
      },
    [profiles, activeProfileId]
  );

  const resolvedProfileId = initialProfileId ?? activeProfileId;
  const resolvedProfileName = useMemo(() => {
    if (resolvedProfileId === DEFAULT_PROFILE_ID) {
      return `${DEFAULT_PROFILE_NAME}（基础词库）`;
    }
    const found = profiles.find((p) => p.id === resolvedProfileId);
    return found ? `${found.name}（当前）` : `${activeProfile.name}（当前）`;
  }, [resolvedProfileId, profiles, activeProfile.name]);

  const canChooseProfile = mode !== "edit" && activeProfileId !== DEFAULT_PROFILE_ID;
  const initialAliasesKey = initialAliases.join("\u0000");

  useEffect(() => {
    if (!open) return;
    setPrimary(initialTerm);
    setCatCode(resolveInitialCatCode(initialCatCode));
    setAliasesInput(initialAliases.join(", "));
    setCustomReplacementInput(initialCustomReplacement);
    setTargetProfileId(initialProfileId ?? activeProfileId);
    const timer = window.setTimeout(() => {
      if (mode === "edit") {
        primaryRef.current?.focus();
        primaryRef.current?.select();
      } else {
        aliasesRef.current?.focus();
      }
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open, mode, initialTerm, initialCatCode, initialAliasesKey, initialCustomReplacement, initialProfileId, activeProfileId, catOptions]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  const trimmedPrimary = primary.trim();
  const parsedAliases = useMemo(
    () => parseAliasesInput(aliasesInput, trimmedPrimary),
    [aliasesInput, trimmedPrimary]
  );

  const targetDictRaw =
    targetProfileId === DEFAULT_PROFILE_ID ? defaultDictRaw : activeDictRaw;

  const existingMatch = useMemo(
    () => (trimmedPrimary ? findDictTermMatch(targetDictRaw, trimmedPrimary) : null),
    [targetDictRaw, trimmedPrimary]
  );

  const trimmedReplacement = customReplacementInput.trim();
  const replacementValidation = useMemo(() => {
    if (!trimmedReplacement) return { ok: true as const };
    return validateCustomReplacement(trimmedPrimary, trimmedReplacement, {
      corpusText,
      usedTokensMap,
    });
  }, [trimmedPrimary, trimmedReplacement, corpusText, usedTokensMap]);

  const replacementSuggestions = useMemo(
    () =>
      suggestCustomReplacements(trimmedPrimary, {
        corpusText,
        usedTokensMap,
      }),
    [trimmedPrimary, corpusText, usedTokensMap]
  );

  const previewDsl = useMemo(() => {
    const left = trimmedPrimary
      ? [trimmedPrimary, ...parsedAliases].join(" | ")
      : "（请输入主词）";
    return `${left} => ${formatDictRightSide(catCode, trimmedReplacement || undefined)}`;
  }, [trimmedPrimary, parsedAliases, catCode, trimmedReplacement]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedPrimary || !replacementValidation.ok) return;
    onConfirm({
      primary: trimmedPrimary,
      catCode,
      aliases: parsedAliases,
      targetProfileId: canChooseProfile ? targetProfileId : resolvedProfileId,
      ...(trimmedReplacement ? { customReplacement: trimmedReplacement } : {}),
    });
  };

  return (
    <div
      className="sheet-backdrop"
      data-testid="add-to-dict-modal"
      {...backdropDismiss}
    >
      <div
        className="sheet add-dict-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-dict-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <span id="add-dict-modal-title">
            {mode === "edit"
              ? "修改词库词条"
              : mode === "session"
                ? "转入永久词库"
                : "脱敏并加入词库"}
          </span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="关闭"
            data-testid="add-dict-close-btn"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="sheet-body add-dict-body">
            <div className="add-dict-field">
              <div className="add-dict-label-row">
                <label className="add-dict-label" htmlFor="add-dict-primary-input">
                  主词（全称）
                </label>
                <span className="add-dict-hint">
                  {mode === "edit" ? "可直接修正错别字或识别边界" : "可现场微调识别边界"}
                </span>
              </div>
              <input
                ref={primaryRef}
                id="add-dict-primary-input"
                data-testid="add-dict-primary-input"
                className="input"
                value={primary}
                placeholder="输入全称或姓名"
                onChange={(e) => setPrimary(e.target.value)}
              />
            </div>

            <div className="add-dict-grid-2">
              <div className="add-dict-field">
                <label className="add-dict-label" htmlFor="add-dict-cat-select">
                  所属分类
                </label>
                <select
                  id="add-dict-cat-select"
                  data-testid="add-dict-cat-select"
                  className="select"
                  value={catCode}
                  onChange={(e) => setCatCode(e.target.value)}
                >
                  {catOptions.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}（{c.code}）
                    </option>
                  ))}
                </select>
              </div>

              <div className="add-dict-field">
                <label className="add-dict-label" htmlFor="add-dict-profile-select">
                  {mode === "edit" ? "所属词库包" : "存入词库包"}
                </label>
                {canChooseProfile ? (
                  <select
                    id="add-dict-profile-select"
                    data-testid="add-dict-profile-select"
                    className="select"
                    value={targetProfileId}
                    onChange={(e) => setTargetProfileId(e.target.value)}
                  >
                    <option value={activeProfileId}>{activeProfile.name}（当前）</option>
                    <option value={DEFAULT_PROFILE_ID}>{DEFAULT_PROFILE_NAME}（基础词库）</option>
                  </select>
                ) : (
                  <div
                    id="add-dict-profile-select"
                    data-testid="add-dict-profile-readonly"
                    className="add-dict-readonly-pill"
                  >
                    {resolvedProfileName}
                  </div>
                )}
              </div>
            </div>

            {isRareFixedDictCatCode(catCode) && (
              <div
                className="add-dict-session-tip"
                data-testid="add-dict-rare-cat-tip"
                role="note"
              >
                提示：具体日期与金额通常具有一次性，建议在正文中划词选「仅本次」脱敏，一般无需写入固定词库。
              </div>
            )}

            <div className="add-dict-field">
              <div className="add-dict-label-row">
                <label className="add-dict-label" htmlFor="add-dict-aliases-input">
                  简称 / 别称（选填）
                </label>
                <span className="add-dict-hint">逗号、顿号或 | 隔开，与主词一并脱敏</span>
              </div>
              <input
                ref={aliasesRef}
                id="add-dict-aliases-input"
                data-testid="add-dict-aliases-input"
                className="input"
                value={aliasesInput}
                placeholder="如：莫停之科技, 莫停之"
                onChange={(e) => setAliasesInput(e.target.value)}
              />
            </div>

            <div className="add-dict-field">
              <div className="add-dict-label-row">
                <label className="add-dict-label" htmlFor="add-dict-replacement-input">
                  指定替换词（选填）
                </label>
                <span className="add-dict-hint">留空按分类脱敏；填写后仿真替换和编号替换模式均替换为该词</span>
              </div>
              <input
                id="add-dict-replacement-input"
                data-testid="add-dict-replacement-input"
                className="input"
                value={customReplacementInput}
                placeholder={
                  replacementSuggestions.length > 0
                    ? `如：${replacementSuggestions[0].text}`
                    : "如：一县一策"
                }
                onChange={(e) => setCustomReplacementInput(e.target.value)}
              />
              {replacementSuggestions.length > 0 && (
                <div
                  className="selection-replace-suggestions add-dict-replace-suggestions"
                  data-testid="add-dict-replace-suggestions"
                  aria-label="智能备选词"
                >
                  <span className="selection-replace-suggestions-label">备选：</span>
                  {replacementSuggestions.map((item) => (
                    <button
                      key={item.text}
                      type="button"
                      className={`selection-replace-chip${
                        item.inCorpus ? " in-corpus" : ""
                      }${trimmedReplacement === item.text ? " selected" : ""}`}
                      data-testid="add-dict-replace-suggestion-chip"
                      title={
                        item.inCorpus
                          ? "原文已有该词，还原时会一并换回"
                          : `点击填入「${item.text}」`
                      }
                      onClick={() => setCustomReplacementInput(item.text)}
                    >
                      {item.text}
                    </button>
                  ))}
                </div>
              )}
              {trimmedReplacement && !replacementValidation.ok && (
                <div
                  className="selection-replace-guard is-error"
                  data-testid="add-dict-replacement-error"
                  role="alert"
                >
                  {replacementValidation.error}
                </div>
              )}
              {trimmedReplacement && replacementValidation.ok && replacementValidation.warning && (
                <div
                  className="selection-replace-guard is-warn"
                  data-testid="add-dict-replacement-warn"
                  role="note"
                >
                  {replacementValidation.warning}
                </div>
              )}
            </div>

            <div
              className={`add-dict-preview${mode !== "edit" && existingMatch ? " has-existing" : ""}`}
              data-testid="add-dict-preview"
            >
              <span className="add-dict-preview-label">
                {mode === "edit"
                  ? "修改预览（保存后立即生效并重新脱敏当前文档）："
                  : existingMatch
                    ? `该词已在目标词库中（[${existingMatch.catCode}]），保存将更新分类并合并简称：`
                    : "写入预览："}
              </span>
              <code className="add-dict-preview-dsl">{previewDsl}</code>
            </div>
          </div>

          <div className="sheet-footer add-dict-footer">
            {mode === "edit" && onRemove ? (
              <button
                type="button"
                className="btn btn-sm btn-danger-ghost"
                data-testid="edit-dict-remove-btn"
                title="从自定义词库删除该词条（支持撤销）"
                onClick={() => onRemove(resolvedProfileId)}
              >
                移出词库
              </button>
            ) : (
              <span className="add-dict-hint">Enter 快捷保存 · 实时生效并自动持久化</span>
            )}
            <div className="add-dict-footer-actions">
              <button
                type="button"
                className="btn btn-sm"
                data-testid="add-dict-cancel-btn"
                onClick={onClose}
              >
                取消
              </button>
              <button
                type="submit"
                className="btn btn-sm btn-primary"
                data-testid="add-dict-confirm-btn"
                disabled={!trimmedPrimary || !replacementValidation.ok}
              >
                {mode === "edit"
                  ? "保存修改"
                  : mode === "session"
                    ? "保存到词库"
                    : "脱敏并加入词库"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
