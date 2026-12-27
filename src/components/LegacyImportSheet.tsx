import React, { useEffect, useState } from "react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { LegacyConverterCapability, LegacyConvertProgress } from "../types";
import { LegacyDecisionItem } from "../utils/legacyImportPolicy";

export interface LegacyImportSheetProps {
  open: boolean;
  workspace: "redact" | "restore";
  confirmItems: LegacyDecisionItem[];
  blockedItems: LegacyDecisionItem[];
  immediateCount: number;
  converterCap?: LegacyConverterCapability | null;
  convertingProgress?: LegacyConvertProgress | null;
  onOpenSourceFile: (item: LegacyDecisionItem) => void;
  onRevealSourceFile: (item: LegacyDecisionItem) => void;
  onConfirmContinue: (rememberNoPrompt: boolean) => void;
  onBatchConvertCopies?: (items: LegacyDecisionItem[], saveCopiesToSourceSubfolder: boolean) => void;
  onCancelBatchConvert?: () => void;
  onCancel: () => void;
}

export const LegacyImportSheet: React.FC<LegacyImportSheetProps> = ({
  open,
  workspace,
  confirmItems,
  blockedItems,
  immediateCount,
  converterCap = null,
  convertingProgress = null,
  onOpenSourceFile,
  onRevealSourceFile,
  onConfirmContinue,
  onBatchConvertCopies,
  onCancelBatchConvert,
  onCancel,
}) => {
  const [rememberNoPrompt, setRememberNoPrompt] = useState(false);
  const [saveCopiesInFolder, setSaveCopiesInFolder] = useState(false);

  const isConverting = convertingProgress !== null;

  useEffect(() => {
    if (!open) {
      setRememberNoPrompt(false);
      setSaveCopiesInFolder(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (isConverting) {
          onCancelBatchConvert?.();
        } else {
          onCancel();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, isConverting, onCancel, onCancelBatchConvert]);

  const backdropDismiss = useBackdropDismiss(isConverting ? () => undefined : onCancel);

  if (!open || (confirmItems.length === 0 && blockedItems.length === 0)) {
    return null;
  }

  const verb = workspace === "restore" ? "还原" : "脱敏";
  const total = confirmItems.length + blockedItems.length;
  const single = total === 1 ? confirmItems[0] ?? blockedItems[0] : null;
  const blockedOnly = confirmItems.length === 0;
  const mixed = blockedItems.length > 0 && !blockedOnly;
  const allLossless = confirmItems.every((i) => i.tier === "lossless");
  const convertibleItems = [...blockedItems, ...confirmItems].filter((i) => Boolean(i.sourcePath));
  const canBatchConvert =
    Boolean(onBatchConvertCopies) &&
    convertibleItems.length > 0 &&
    converterCap?.available === true &&
    !allLossless;
  const showUnavailableHint =
    converterCap !== null &&
    converterCap.available === false &&
    convertibleItems.length > 0 &&
    !allLossless;

  let title: string;
  if (mixed) {
    title = `${blockedItems.length} 份要先另存，${confirmItems.length} 份排版可能有变化`;
  } else if (blockedOnly) {
    title = single ? "这份 .doc 要先另存一下" : `${total} 份 .doc 要先另存一下`;
  } else if (allLossless) {
    title = single
      ? `这是老版 .${single.ext} 文件，${verb}稿会存成 .${single.targetExt}`
      : `${total} 份老版文件，${verb}稿会存成新格式`;
  } else {
    title = single
      ? `这是老版 .${single.ext} 文件，排版可能有变化`
      : `${total} 份老版文件，排版可能有变化`;
  }

  const renderList = (items: LegacyDecisionItem[], offset: number) => (
    <div className="legacy-item-list">
      {items.map((item, i) => (
        <div
          key={`${item.sourcePath || item.name}-${i}`}
          className="legacy-item-row"
          data-testid={`legacy-item-row-${offset + i}`}
        >
          <span className={`ext-badge ext-${item.ext}`}>{item.ext}</span>
          <div className="legacy-item-main">
            <div className="legacy-item-name" title={item.name}>
              {item.name}
            </div>
            <div className="legacy-item-note">{item.note}</div>
          </div>
          {item.sourcePath && (
            <button
              type="button"
              className="btn btn-sm"
              data-testid={`legacy-row-open-btn-${offset + i}`}
              onClick={() => onOpenSourceFile(item)}
            >
              打开
            </button>
          )}
        </div>
      ))}
    </div>
  );

  const imported = immediateCount > 0 ? `另外 ${immediateCount} 份已导入。` : "";
  const pct =
    convertingProgress && convertingProgress.total > 0
      ? Math.min(100, Math.round((convertingProgress.current / convertingProgress.total) * 100))
      : 0;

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
          <span data-testid="legacy-sheet-title">{title}</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="关闭"
            disabled={isConverting}
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <div className="sheet-body legacy-sheet-body">
          {isConverting && convertingProgress ? (
            <div className="legacy-convert-progress" data-testid="legacy-convert-progress">
              <div className="legacy-convert-progress-head">
                <span>
                  正在转换新格式副本（{convertingProgress.current}/{convertingProgress.total}）
                </span>
                <span className="tabular-nums">{pct}%</span>
              </div>
              <div className="legacy-convert-progress-track">
                <div
                  className="legacy-convert-progress-fill"
                  style={{ width: `${pct}%` }}
                />
              </div>
              {convertingProgress.fileName && (
                <div className="legacy-convert-progress-file" title={convertingProgress.fileName}>
                  当前：{convertingProgress.fileName}
                </div>
              )}
            </div>
          ) : mixed ? (
            <>
              <div className="legacy-group-title">读不了，请另存为 .docx 再拖进来</div>
              {renderList(blockedItems, 0)}
              <div className="legacy-group-title">可以直接继续，也可以先另存为新格式</div>
              {renderList(confirmItems, blockedItems.length)}
            </>
          ) : blockedOnly ? (
            <>
              <p>
                {single ? single.detail : "软件读不了这些文件。"}
                请用 WPS / Word 打开，另存为 .docx，再拖进来。
              </p>
              {!single && renderList(blockedItems, 0)}
            </>
          ) : (
            <>
              {!allLossless && (
                <>
                  <p className="legacy-options-lead">你可以这样选：</p>
                  <ol className="legacy-options">
                    <li>
                      先用 {single?.appLabel ?? "WPS / Office"} 打开，另存为
                      {single ? ` .${single.targetExt} ` : "新格式"}再拖进来，排版保留得最好。
                    </li>
                    <li>
                      {single
                        ? `直接继续，${verb}稿会存成 .${single.targetExt}。${single.detail}`
                        : `直接继续，${verb}稿会存成新格式，变化如下：`}
                    </li>
                    {canBatchConvert && (
                      <li data-testid="legacy-option-batch-convert">
                        帮我转成新格式副本并导入（调用本机 {converterCap?.engineLabel || "办公软件"}，保留排版）。
                      </li>
                    )}
                    {showUnavailableHint && (
                      <li
                        className="legacy-option-muted"
                        data-testid="legacy-option-batch-unavailable"
                      >
                        本机暂不支持自动转格式（如用的是 WPS 个人版），可先手动另存，或安装免费工具 LibreOffice 后启用。
                      </li>
                    )}
                  </ol>
                </>
              )}
              {!single && renderList(confirmItems, 0)}
            </>
          )}

          <p className="legacy-safety" data-testid="legacy-safety-promise">
            原文件不会改动。{imported}
          </p>

          {!isConverting && canBatchConvert && (
            <label className="checkbox-row legacy-remember-row">
              <input
                type="checkbox"
                data-testid="legacy-keep-copies-checkbox"
                checked={saveCopiesInFolder}
                onChange={(e) => setSaveCopiesInFolder(e.target.checked)}
              />
              <span>同时把新格式副本保存到原文件夹的「已转新格式」</span>
            </label>
          )}

          {!isConverting && !blockedOnly && (
            <label className="checkbox-row legacy-remember-row">
              <input
                type="checkbox"
                data-testid="legacy-remember-checkbox"
                checked={rememberNoPrompt}
                onChange={(e) => setRememberNoPrompt(e.target.checked)}
              />
              <span>以后直接继续，不再提醒</span>
            </label>
          )}
        </div>

        <div className="sheet-footer legacy-sheet-footer">
          {isConverting ? (
            <div className="legacy-sheet-footer-right">
              <button
                type="button"
                className="btn"
                data-testid="legacy-convert-cancel-btn"
                onClick={() => onCancelBatchConvert?.()}
              >
                取消转换
              </button>
            </div>
          ) : (
            <>
              {single?.sourcePath && blockedOnly && (
                <button
                  type="button"
                  className="btn"
                  data-testid="legacy-reveal-folder-btn"
                  onClick={() => onRevealSourceFile(single)}
                >
                  在文件夹中显示
                </button>
              )}
              {single?.sourcePath && !blockedOnly && !allLossless && (
                <button
                  type="button"
                  className="btn"
                  data-testid="legacy-open-source-btn"
                  onClick={() => onOpenSourceFile(single)}
                >
                  用 {single.appLabel} 打开
                </button>
              )}
              <div className="legacy-sheet-footer-right">
                <button
                  type="button"
                  className="btn btn-ghost"
                  data-testid={blockedOnly ? "legacy-close-btn" : "legacy-cancel-btn"}
                  onClick={onCancel}
                >
                  {blockedOnly ? "关闭" : "暂不导入"}
                </button>
                {canBatchConvert && (
                  <button
                    type="button"
                    className="btn btn-accent-soft"
                    data-testid="legacy-batch-convert-btn"
                    onClick={() => onBatchConvertCopies?.(convertibleItems, saveCopiesInFolder)}
                  >
                    {convertibleItems.length > 1
                      ? `批量转副本并导入 (${convertibleItems.length})`
                      : "转成副本并导入"}
                  </button>
                )}
                {showUnavailableHint && (
                  <button
                    type="button"
                    className="btn"
                    data-testid="legacy-batch-convert-btn"
                    disabled
                    title="WPS 个人版暂不支持自动转格式，可手动另存或安装 LibreOffice"
                  >
                    暂不支持自动转换
                  </button>
                )}
                {blockedOnly
                  ? single?.sourcePath && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-testid="legacy-open-source-btn"
                        onClick={() => onOpenSourceFile(single)}
                      >
                        用 {single.appLabel} 打开
                      </button>
                    )
                  : (
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-testid="legacy-continue-btn"
                        onClick={() => onConfirmContinue(rememberNoPrompt)}
                      >
                        {mixed ? `继续导入另外 ${confirmItems.length} 份` : `直接继续${verb}`}
                      </button>
                    )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
