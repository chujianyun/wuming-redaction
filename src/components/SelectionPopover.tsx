import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CUSTOM_DICT_CODE, CustomTag, RuleConfig } from "../types";
import { validateCustomReplacement } from "../utils/customReplaceGuard";
import { suggestCustomReplacements } from "../utils/customReplaceSuggestions";
import {
  MORE_REGULAR_DICT_CATS,
  SELECTION_QUICK_CATS,
  detectSelectionSessionHint,
} from "../utils/dictCategories";
import { formatScaleFactor, scaleAmountText } from "../utils/synthetic";

export interface SelectionPopoverProps {
  pane: "source" | "preview";
  term: string;
  left: number;
  top: number;
  placement: "above" | "below";
  rules: RuleConfig;
  amountScaleFactor?: number | null;
  customTags: CustomTag[];
  corpusText: string;
  usedTokensMap: ReadonlyMap<string, string>;
  onPickCategory: (catCode: string) => void;
  onPickSessionOnly: () => void;
  onPickCustomReplace: (replacement: string, persistToDict: boolean) => void;
  onOpenManageCustomTags: () => void;
}

export const SelectionPopover: React.FC<SelectionPopoverProps> = ({
  pane,
  term,
  left,
  top,
  placement,
  rules,
  amountScaleFactor,
  customTags,
  corpusText,
  usedTokensMap,
  onPickCategory,
  onPickSessionOnly,
  onPickCustomReplace,
  onOpenManageCustomTags,
}) => {
  const [customMenuOpen, setCustomMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [replaceExpanded, setReplaceExpanded] = useState(false);
  const [replaceValue, setReplaceValue] = useState("");
  const [persistToDict, setPersistToDict] = useState(false);
  const [menuOpenUpward, setMenuOpenUpward] = useState(false);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const customMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setCustomMenuOpen(false);
    setMoreMenuOpen(false);
    setReplaceExpanded(false);
    setReplaceValue("");
    setPersistToDict(false);
    setMenuOpenUpward(false);
  }, [term, pane]);

  useLayoutEffect(() => {
    if (!customMenuOpen) {
      setMenuOpenUpward(false);
      return;
    }
    const menuEl = customMenuRef.current;
    if (!menuEl) return;
    const anchorEl = menuEl.parentElement;
    if (!anchorEl) return;
    const anchorRect = anchorEl.getBoundingClientRect();
    const menuHeight = menuEl.offsetHeight;
    const paneEl = anchorEl.closest(".pane") as HTMLElement | null;
    const boundsBottom = paneEl ? paneEl.getBoundingClientRect().bottom : window.innerHeight;
    const boundsTop = paneEl ? paneEl.getBoundingClientRect().top : 0;
    const spaceBelow = boundsBottom - anchorRect.bottom - 8;
    const spaceAbove = anchorRect.top - boundsTop - 8;
    setMenuOpenUpward(spaceBelow < menuHeight && spaceAbove > spaceBelow);
  }, [customMenuOpen, replaceExpanded, term, replaceValue]);

  useEffect(() => {
    if (customMenuOpen && replaceExpanded) {
      const timer = window.setTimeout(() => {
        replaceInputRef.current?.focus();
      }, 10);
      return () => window.clearTimeout(timer);
    }
  }, [customMenuOpen, replaceExpanded]);

  const hintKind = useMemo(() => detectSelectionSessionHint(term), [term]);

  const scaledPreview = useMemo(() => {
    if (
      hintKind !== "amount" ||
      rules.redactionMode === "mask" ||
      !rules.amountProportionalScale ||
      typeof amountScaleFactor !== "number"
    ) {
      return null;
    }
    return scaleAmountText(term, amountScaleFactor);
  }, [hintKind, rules.redactionMode, rules.amountProportionalScale, amountScaleFactor, term]);

  const validation = useMemo(
    () =>
      validateCustomReplacement(term, replaceValue, {
        corpusText,
        usedTokensMap,
      }),
    [term, replaceValue, corpusText, usedTokensMap]
  );

  const suggestions = useMemo(
    () =>
      suggestCustomReplacements(term, {
        corpusText,
        usedTokensMap,
      }),
    [term, corpusText, usedTokensMap]
  );

  const replacePlaceholder =
    suggestions.length > 0
      ? `输入替换词，如 ${suggestions[0].text}`
      : "输入替换词，如 一县一策";

  const sessionCodeBadge =
    hintKind === "date" ? "〔日〕" : hintKind === "amount" ? "〔金〕" : "〔临〕";

  const handleSubmitReplace = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!validation.ok) return;
    onPickCustomReplace(replaceValue.trim(), persistToDict);
  };

  return (
    <div
      className={`selection-popover placement-${placement}${hintKind ? " has-session-hint" : ""}`}
      data-testid={pane === "source" ? "source-selection-popover" : "preview-selection-popover"}
      style={{ left: `${left}px`, top: `${top}px` }}
      onMouseDown={(e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest(".selection-replace-form")) {
          return;
        }
        e.preventDefault();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="selection-popover-row">
        <span className="selection-popover-label" title={term}>
          设为脱敏词
        </span>
        <div className="selection-popover-cats">
          <div className="selection-custom-wrap">
            <button
              type="button"
              className={`selection-cat-btn selection-custom-btn${customMenuOpen ? " active" : ""}${
                hintKind ? " recommended" : ""
              }`}
              data-testid="selection-cat-custom"
              aria-expanded={customMenuOpen}
              title="仅本次脱敏、加入【自】词库或指定替换词"
              onClick={() => {
                setMoreMenuOpen(false);
                setCustomMenuOpen((prev) => !prev);
              }}
            >
              自定义 ▾
            </button>
            {customMenuOpen && (
              <div
                ref={customMenuRef}
                className={`selection-custom-menu${menuOpenUpward ? " open-upward" : ""}`}
                data-testid="selection-custom-menu"
              >
                <button
                  type="button"
                  className="selection-custom-item"
                  data-testid="selection-session-only-btn"
                  title="仅在当前会话脱敏，不写入词库"
                  onClick={onPickSessionOnly}
                >
                  <span className="selection-custom-item-main">仅本次</span>
                  <span className="selection-custom-item-badge">{sessionCodeBadge}</span>
                </button>
                <button
                  type="button"
                  className="selection-custom-item"
                  data-testid={`selection-cat-${CUSTOM_DICT_CODE}`}
                  title="永久加入【自】词库，后续文档自动生效"
                  onClick={() => onPickCategory(CUSTOM_DICT_CODE)}
                >
                  <span className="selection-custom-item-main">加入【自】词库</span>
                  <span className="selection-custom-item-badge">〔自〕</span>
                </button>
                <div className="selection-custom-divider" aria-hidden="true" />
                <button
                  type="button"
                  className={`selection-custom-item${replaceExpanded ? " is-expanded" : ""}`}
                  data-testid="selection-replace-toggle-btn"
                  aria-expanded={replaceExpanded}
                  title="手动指定替换后的文本，还原时自动换回原文"
                  onClick={() => setReplaceExpanded((prev) => !prev)}
                >
                  <span className="selection-custom-item-main">替换为……</span>
                  <span className="selection-custom-item-badge">
                    {replaceExpanded ? "▴" : "▾"}
                  </span>
                </button>
                {replaceExpanded && (
                  <form
                    className="selection-replace-form"
                    data-testid="selection-replace-form"
                    onSubmit={handleSubmitReplace}
                  >
                    <div className="selection-replace-input-row">
                      <input
                        ref={replaceInputRef}
                        type="text"
                        className="selection-replace-input"
                        data-testid="selection-replace-input"
                        placeholder={replacePlaceholder}
                        value={replaceValue}
                        onChange={(e) => setReplaceValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleSubmitReplace();
                          }
                        }}
                      />
                      <button
                        type="submit"
                        className="btn btn-sm btn-primary selection-replace-confirm-btn"
                        data-testid="selection-replace-confirm-btn"
                        disabled={!validation.ok}
                      >
                        确定
                      </button>
                    </div>
                    {suggestions.length > 0 && (
                      <div
                        className="selection-replace-suggestions"
                        data-testid="selection-replace-suggestions"
                        aria-label="智能备选词"
                      >
                        <span className="selection-replace-suggestions-label">备选：</span>
                        {suggestions.map((item) => (
                          <button
                            key={item.text}
                            type="button"
                            className={`selection-replace-chip${
                              item.inCorpus ? " in-corpus" : ""
                            }${replaceValue.trim() === item.text ? " selected" : ""}`}
                            data-testid="selection-replace-suggestion-chip"
                            title={
                              item.inCorpus
                                ? "原文已有该词，还原时会一并换回"
                                : `点击填入「${item.text}」`
                            }
                            onClick={() => {
                              setReplaceValue(item.text);
                              replaceInputRef.current?.focus();
                            }}
                          >
                            {item.text}
                          </button>
                        ))}
                      </div>
                    )}
                    <label className="selection-replace-persist">
                      <input
                        type="checkbox"
                        data-testid="selection-replace-persist-checkbox"
                        checked={persistToDict}
                        onChange={(e) => setPersistToDict(e.target.checked)}
                      />
                      <span>同时存入词库</span>
                    </label>
                    {replaceValue.trim().length > 0 && validation.error && (
                      <div
                        className="selection-replace-guard is-error"
                        data-testid="selection-replace-guard"
                        role="alert"
                      >
                        {validation.error}
                      </div>
                    )}
                    {validation.ok && validation.warning && (
                      <div
                        className="selection-replace-guard is-warn"
                        data-testid="selection-replace-guard"
                        role="note"
                      >
                        {validation.warning}
                      </div>
                    )}
                    {rules.redactionMode === "mask" && (
                      <div
                        className="selection-replace-guard is-muted"
                        data-testid="selection-replace-mask-note"
                      >
                        掩码模式下仍以星号遮蔽，切回仿真或占位符后生效
                      </div>
                    )}
                  </form>
                )}
              </div>
            )}
          </div>

          {SELECTION_QUICK_CATS.map((c) => (
            <button
              key={c.code}
              type="button"
              className="selection-cat-btn"
              data-testid={`selection-cat-${c.code}`}
              title={`按「${c.title}」加入词库`}
              onClick={() => onPickCategory(c.code)}
            >
              {c.code}
            </button>
          ))}

          <div className="selection-more-wrap">
            <button
              type="button"
              className={`selection-cat-btn selection-more-btn${moreMenuOpen ? " active" : ""}`}
              data-testid="selection-cat-more"
              title="更多分类"
              aria-expanded={moreMenuOpen}
              onClick={() => {
                setCustomMenuOpen(false);
                setMoreMenuOpen((prev) => !prev);
              }}
            >
              更多 ▾
            </button>
            {moreMenuOpen && (
              <div className="selection-more-menu" data-testid="selection-more-menu">
                {MORE_REGULAR_DICT_CATS.map((c) => (
                  <button
                    key={c.code}
                    type="button"
                    className="selection-more-item"
                    data-testid={`selection-cat-${c.code}`}
                    onClick={() => onPickCategory(c.code)}
                  >
                    <span className="selection-more-code">{c.code}</span>
                    <span className="selection-more-name">{c.label}</span>
                  </button>
                ))}
                {customTags.length > 0 && (
                  <>
                    <div className="selection-more-divider" aria-hidden="true" />
                    {customTags.map((t) => (
                      <button
                        key={t.code}
                        type="button"
                        className="selection-more-item"
                        data-testid={`selection-cat-${t.code}`}
                        onClick={() => onPickCategory(t.code)}
                      >
                        <span className="selection-more-code">{t.code}</span>
                        <span className="selection-more-name">{t.label}</span>
                      </button>
                    ))}
                  </>
                )}
                <div className="selection-more-divider" aria-hidden="true" />
                <button
                  type="button"
                  className="selection-more-manage"
                  data-testid="selection-manage-custom-tags"
                  onClick={onOpenManageCustomTags}
                >
                  + 管理分类标签
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {hintKind && (
        <div
          className="selection-popover-hint"
          data-testid="selection-session-hint"
          role="note"
        >
          <span className="selection-popover-hint-text">
            {hintKind === "date"
              ? "识别为日期"
              : scaledPreview && typeof amountScaleFactor === "number"
                ? `×${formatScaleFactor(amountScaleFactor)} → ${scaledPreview}`
                : "识别为金额"}
          </span>
          <button
            type="button"
            className="selection-hint-quick-btn"
            data-testid="selection-hint-quick-btn"
            onClick={onPickSessionOnly}
          >
            {hintKind === "date" ? "仅本次按日期脱敏" : "仅本次按金额脱敏"}
          </button>
        </div>
      )}
    </div>
  );
};
