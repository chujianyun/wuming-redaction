import React, { useEffect, useState } from "react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { LegacyDecisionItem } from "../utils/legacyImportPolicy";

export interface LegacyImportSheetProps {
  open: boolean;
  workspace: "redact" | "restore";
  confirmItems: LegacyDecisionItem[];
  blockedItems: LegacyDecisionItem[];
  immediateCount: number;
  onOpenSourceFile: (item: LegacyDecisionItem) => void;
  onRevealSourceFile: (item: LegacyDecisionItem) => void;
  onConfirmContinue: (rememberNoPrompt: boolean) => void;
  onCancel: () => void;
}

export const LegacyImportSheet: React.FC<LegacyImportSheetProps> = ({
  open,
  workspace,
  confirmItems,
  blockedItems,
  immediateCount,
  onOpenSourceFile,
  onRevealSourceFile,
  onConfirmContinue,
  onCancel,
}) => {
  const [rememberNoPrompt, setRememberNoPrompt] = useState(false);

  useEffect(() => {
    if (!open) {
      setRememberNoPrompt(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onCancel]);

  const backdropDismiss = useBackdropDismiss(onCancel);

  if (!open || (confirmItems.length === 0 && blockedItems.length === 0)) {
    return null;
  }

  const allItems = [...blockedItems, ...confirmItems];
  const hasConfirm = confirmItems.length > 0;
  const hasBlocked = blockedItems.length > 0;
  const isBlockedOnly = hasBlocked && !hasConfirm;
  const isAllLossless = hasConfirm && !hasBlocked && confirmItems.every((i) => i.tier === "lossless");
  const isSingle = allItems.length === 1;
  const primaryItem = allItems[0];
  const actionVerb = workspace === "restore" ? "还原" : "脱敏";

  let title = "";
  if (isBlockedOnly) {
    title = isSingle
      ? `这份 .${primaryItem.ext} 文件需要您先另存一下才能导入`
      : `有 ${blockedItems.length} 份老版文件需要您先另存一下才能导入`;
  } else if (isAllLossless) {
    title = isSingle
      ? `这是老版 .${primaryItem.ext} 文件，${actionVerb}后会另存为 .${primaryItem.targetExt}`
      : `检测到 ${confirmItems.length} 份老版文档，${actionVerb}后会另存为新格式`;
  } else if (hasBlocked && hasConfirm) {
    title = `有 ${blockedItems.length} 份老版文件需先另存，另有 ${confirmItems.length} 份可能排版走样`;
  } else if (isSingle) {
    title = `这是老版 .${primaryItem.ext} 文件，直接${actionVerb}可能会有一点排版走样`;
  } else {
    title = `检测到 ${confirmItems.length} 份老版文档，直接${actionVerb}可能会有一点排版走样`;
  }

  let leadText = "";
  if (isBlockedOnly) {
    leadText = isSingle
      ? `这份文件虽然以 .${primaryItem.ext} 结尾，但实际是系统导出的${primaryItem.pseudoLabel ?? "特殊格式"}，软件无法直接读取。请先用 ${primaryItem.appLabel} 打开它，点「文件 → 另存为 .${primaryItem.targetExt}」后再拖进来即可正常${actionVerb}。`
      : `以下 ${blockedItems.length} 份文件虽然以 .doc 结尾，但实际是系统导出的网页或特殊格式，软件无法直接读取。请先用 WPS 或 Word 打开并「另存为 .docx」后再拖进来。`;
  } else if (isAllLossless) {
    leadText = isSingle
      ? `本机办公软件已自动读出完整排版，直接继续即可完整保留原有表格、图片与样式，${actionVerb}结果会另存为新版 .${primaryItem.targetExt} 文件。`
      : `本机办公软件已自动读出这 ${confirmItems.length} 份老版文档的完整排版，直接继续即可完整保留原有表格、图片与样式，${actionVerb}结果会另存为新版格式文件。`;
  } else if (isSingle) {
    const lower = primaryItem.ext.toLowerCase();
    if (lower === "xls" || lower === "et") {
      leadText = `老版 .${primaryItem.ext}（早期表格格式）直接处理时，公式、合并格和表格样式无法保留。先用 ${primaryItem.appLabel} 打开，点「文件 → 另存为 .${primaryItem.targetExt}」再拖进来，${actionVerb}后就能 100% 保持原样。`;
    } else if (lower === "ppt" || lower === "dps") {
      leadText = `老版 .${primaryItem.ext}（早期演示文稿）直接处理时，页面版式、背景和图片无法保留。先用 ${primaryItem.appLabel} 打开，点「文件 → 另存为 .${primaryItem.targetExt}」再拖进来，${actionVerb}后就能 100% 保持原样。`;
    } else {
      leadText = `老版 .${primaryItem.ext}（早期 Word / WPS 格式）直接处理时，表格、图片或排版细节可能和原稿略有出入。先用 ${primaryItem.appLabel} 打开，点「文件 → 另存为 .${primaryItem.targetExt}」再拖进来，${actionVerb}后就能 100% 保持原样。`;
    }
  } else {
    leadText = `这批老版文档直接处理时，部分图片、公式或排版细节可能和原稿略有出入。先用 WPS 或 Office 打开，点「文件 → 另存为新格式」再拖进来，${actionVerb}后就能 100% 保持原样。`;
  }

  const safetyText = isBlockedOnly
    ? "请放心：软件绝不会改动你的原文件。请先用 WPS 或 Word 另存为 .docx 后再拖入。"
    : isSingle
      ? `请放心：软件绝不会改动你的原文件，${actionVerb}后会另外保存一份新的 .${primaryItem.targetExt} 文件。`
      : `请放心：软件绝不会改动你的原文件，${actionVerb}后会另外保存为新版格式文件，原文件夹也不会多出多余文件。`;

  const uniquePreserved = Array.from(
    new Set(confirmItems.map((i) => (confirmItems.length > 1 ? `.${i.ext}：${i.preservedSummary}` : i.preservedSummary)))
  );
  const uniqueChanged = Array.from(
    new Set(confirmItems.map((i) => (confirmItems.length > 1 ? `.${i.ext}：${i.changedSummary}` : i.changedSummary)))
  );

  const firstActionableItem = allItems.find((i) => Boolean(i.sourcePath)) ?? primaryItem;

  return (
    <div className="sheet-backdrop" {...backdropDismiss}>
      <div
        className="sheet legacy-import-sheet"
        data-testid="legacy-import-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <div className="legacy-sheet-header-left">
            <span data-testid="legacy-sheet-title">{title}</span>
            {isBlockedOnly && (
              <span className="fidelity-badge fidelity-warn">需先另存</span>
            )}
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="关闭"
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <div className="sheet-body">
          <p className="legacy-sheet-lead" data-testid="legacy-sheet-lead">
            {leadText}
          </p>

          <div className="legacy-safety-box" data-testid="legacy-safety-promise">
            <span className="legacy-safety-icon" aria-hidden="true">✓</span>
            <span>{safetyText}</span>
          </div>

          {immediateCount > 0 && (
            <div className="legacy-batch-passed-note" data-testid="legacy-batch-passed-note">
              同批拖入的另外 <strong>{immediateCount} 份文档</strong> 已自动加入队列，只需确认以下老版文件：
            </div>
          )}

          <div className="legacy-item-list" data-testid="legacy-item-list">
            {allItems.map((item, idx) => {
              const badgeTone =
                item.tier === "pseudo_doc_blocked"
                  ? "warn"
                  : item.tier === "lossless"
                  ? "exact"
                  : item.fidelity === "structured_builtin"
                  ? "struct"
                  : "warn";
              const badgeLabel =
                item.tier === "pseudo_doc_blocked"
                  ? "需先另存 .docx"
                  : item.tier === "lossless"
                  ? `完整保留 · 另存 .${item.targetExt}`
                  : item.fidelity === "structured_builtin"
                  ? `保住表格 · 另存 .${item.targetExt}`
                  : `仅保文字/数据 · 另存 .${item.targetExt}`;
              return (
                <div
                  key={`${item.sourcePath || item.name}-${idx}`}
                  className={`legacy-item-row ${item.tier === "pseudo_doc_blocked" ? "is-blocked" : ""}`}
                  data-testid={`legacy-item-row-${idx}`}
                >
                  <div className="legacy-item-row-main">
                    <div className="legacy-item-row-head">
                      <span className={`ext-badge ext-${item.ext}`}>{item.ext}</span>
                      <span className="legacy-item-name" title={item.name}>
                        {item.name}
                      </span>
                      <span className={`fidelity-badge fidelity-${badgeTone}`}>{badgeLabel}</span>
                    </div>
                    <div className="legacy-item-sub">{item.rowSubtitle}</div>
                  </div>
                  {!isSingle && item.sourcePath && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid={`legacy-row-open-btn-${idx}`}
                      onClick={() => onOpenSourceFile(item)}
                    >
                      打开原文件
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {hasConfirm && !isAllLossless && (
            <div className="legacy-diff-grid" data-testid="legacy-diff-grid">
              <div className="legacy-diff-card">
                <div className="legacy-diff-title">直接继续能保住</div>
                <div className="legacy-diff-body">
                  {uniquePreserved.map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                </div>
              </div>
              <div className="legacy-diff-card is-warn">
                <div className="legacy-diff-title">直接继续可能会变</div>
                <div className="legacy-diff-body">
                  {uniqueChanged.map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {isBlockedOnly && (
            <div className="legacy-pseudo-steps" data-testid="legacy-pseudo-steps">
              <div className="legacy-diff-title">2 步快速处理（约 5 秒）</div>
              <div>1. 点下方「用 WPS / Word 打开原文件」打开这份文件；</div>
              <div>2. 点左上角「文件 → 另存为 → .docx」，再把新文件拖回来即可。</div>
            </div>
          )}

          {hasConfirm && (
            <label className="checkbox-row legacy-remember-row">
              <input
                type="checkbox"
                data-testid="legacy-remember-checkbox"
                checked={rememberNoPrompt}
                onChange={(e) => setRememberNoPrompt(e.target.checked)}
              />
              <span>以后遇到老版文档直接继续，不再提醒（可在偏好设置里重新打开）</span>
            </label>
          )}
        </div>

        <div className="sheet-footer legacy-sheet-footer">
          {isBlockedOnly ? (
            <>
              {firstActionableItem.sourcePath && (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="legacy-reveal-folder-btn"
                  onClick={() => onRevealSourceFile(firstActionableItem)}
                >
                  在文件夹中定位
                </button>
              )}
              <div className="legacy-sheet-footer-right">
                <button
                  type="button"
                  className="btn"
                  data-testid="legacy-close-btn"
                  onClick={onCancel}
                >
                  知道了
                </button>
                {firstActionableItem.sourcePath && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="legacy-open-source-btn"
                    onClick={() => onOpenSourceFile(firstActionableItem)}
                  >
                    用 {firstActionableItem.appLabel} 打开原文件（去另存为 .{firstActionableItem.targetExt}）
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              {isSingle && firstActionableItem.sourcePath ? (
                <button
                  type="button"
                  className="btn"
                  data-testid="legacy-open-source-btn"
                  onClick={() => onOpenSourceFile(firstActionableItem)}
                >
                  用 {firstActionableItem.appLabel} 打开原文件（去另存为 .{firstActionableItem.targetExt}）
                </button>
              ) : firstActionableItem.sourcePath ? (
                <button
                  type="button"
                  className="btn"
                  data-testid="legacy-reveal-folder-btn"
                  onClick={() => onRevealSourceFile(firstActionableItem)}
                >
                  在文件夹中打开原文件
                </button>
              ) : (
                <span />
              )}
              <div className="legacy-sheet-footer-right">
                <button
                  type="button"
                  className="btn btn-ghost"
                  data-testid="legacy-cancel-btn"
                  onClick={onCancel}
                >
                  暂不导入
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="legacy-continue-btn"
                  onClick={() => onConfirmContinue(rememberNoPrompt)}
                >
                  {isAllLossless ? `继续${actionVerb}` : `没关系，直接继续${actionVerb}`}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
