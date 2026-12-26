import React, { useEffect, useMemo, useState } from "react";
import {
  fixedToScaleFactor,
  formatScaleFactor,
  scaleAmountText,
  validateCustomScaleInput,
} from "../utils/synthetic";

export interface AmountScaleControlTestIds {
  modeAuto: string;
  modeCustom: string;
  reroll: string;
  input: string;
  apply: string;
  error: string;
  warning: string;
  whitebox: string;
}

export interface AmountScaleControlProps {
  variant: "popover" | "settings";
  activeFactor: number;
  customFactorFixed: number | null;
  sampleOrig: string;
  sampleLabel?: string;
  showWhiteboxNote?: boolean;
  onChangeCustomFactor: (fixed: number | null) => void;
  onReroll: () => void;
  testIds: AmountScaleControlTestIds;
}

const SCALE_PRESETS = [0.43, 0.67, 1.37, 1.87] as const;

export const AmountScaleControl: React.FC<AmountScaleControlProps> = ({
  variant,
  activeFactor,
  customFactorFixed,
  sampleOrig,
  sampleLabel = "示例：",
  showWhiteboxNote = false,
  onChangeCustomFactor,
  onReroll,
  testIds,
}) => {
  const [modeTab, setModeTab] = useState<"auto" | "custom">(
    customFactorFixed !== null ? "custom" : "auto"
  );
  const [draft, setDraft] = useState<string>(() => {
    const custom = fixedToScaleFactor(customFactorFixed);
    return custom !== null ? formatScaleFactor(custom) : "1.5";
  });

  useEffect(() => {
    setModeTab(customFactorFixed !== null ? "custom" : "auto");
    const custom = fixedToScaleFactor(customFactorFixed);
    if (custom !== null) {
      setDraft(formatScaleFactor(custom));
    }
  }, [customFactorFixed]);

  const validation = useMemo(() => validateCustomScaleInput(draft), [draft]);

  const handleApply = () => {
    if (!validation.ok) return;
    onChangeCustomFactor(validation.fixed);
  };

  const handlePickPreset = (preset: number) => {
    const raw = formatScaleFactor(preset);
    setModeTab("custom");
    setDraft(raw);
    const v = validateCustomScaleInput(raw);
    if (v.ok) {
      onChangeCustomFactor(v.fixed);
    }
  };

  const previewFactor =
    modeTab === "custom" && validation.ok ? validation.factor : activeFactor;
  const factorText = formatScaleFactor(previewFactor);
  const scaledSample = scaleAmountText(sampleOrig, previewFactor) ?? "〔金01〕";

  return (
    <div
      className={`amount-scale-control ${
        variant === "settings" ? "amount-scale-control-settings" : ""
      }`}
    >
      <div className="scale-popover-seg" role="tablist" aria-label="倍率模式">
        <button
          type="button"
          role="tab"
          aria-selected={modeTab === "auto"}
          className={modeTab === "auto" ? "active" : ""}
          data-testid={testIds.modeAuto}
          onClick={() => {
            setModeTab("auto");
            if (customFactorFixed !== null) {
              onChangeCustomFactor(null);
            }
          }}
        >
          自动倍率
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={modeTab === "custom"}
          className={modeTab === "custom" ? "active" : ""}
          data-testid={testIds.modeCustom}
          onClick={() => setModeTab("custom")}
        >
          自定义倍率
        </button>
      </div>

      {modeTab === "auto" ? (
        <div className="scale-popover-auto-row">
          <span className="scale-popover-auto-text">
            当前自动倍率：
            <strong className="tabular-nums">×{formatScaleFactor(activeFactor)}</strong>
          </span>
          <button
            type="button"
            className="btn btn-sm"
            data-testid={testIds.reroll}
            onClick={onReroll}
          >
            换一个
          </button>
        </div>
      ) : (
        <div className="scale-popover-custom-body">
          <div className="scale-popover-input-row">
            <div
              className={`scale-popover-input-wrap ${!validation.ok ? "invalid" : ""}`}
            >
              <span className="scale-popover-prefix">×</span>
              <input
                type="text"
                inputMode="decimal"
                className="scale-popover-input tabular-nums"
                data-testid={testIds.input}
                value={draft}
                placeholder="0.01 ~ 1000"
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleApply();
                  }
                }}
              />
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid={testIds.apply}
              disabled={!validation.ok}
              onClick={handleApply}
            >
              应用
            </button>
          </div>
          <div className="scale-popover-presets">
            <span className="scale-popover-preset-label">常用：</span>
            {SCALE_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`scale-popover-preset-chip ${
                  customFactorFixed === Math.round(preset * 10000) ? "active" : ""
                }`}
                onClick={() => handlePickPreset(preset)}
              >
                ×{preset}
              </button>
            ))}
          </div>
          {!validation.ok && (
            <div
              className="scale-popover-msg err"
              data-testid={testIds.error}
              role="alert"
            >
              {validation.error}
            </div>
          )}
          {validation.ok && validation.warning && (
            <div className="scale-popover-msg warn" data-testid={testIds.warning}>
              {validation.warning}
            </div>
          )}
        </div>
      )}

      <div className="scale-popover-whitebox" data-testid={testIds.whitebox}>
        <div className="scale-popover-whitebox-flow">
          <span>{sampleLabel}</span>
          <code className="tabular-nums">{sampleOrig}</code>
          <span className="scale-popover-whitebox-op tabular-nums">×{factorText}</span>
          <span>→</span>
          <code className="scaled tabular-nums">{scaledSample}</code>
          {variant === "settings" && (
            <span className="scale-popover-whitebox-restore">
              （还原时返回原值 <code className="restored tabular-nums">{sampleOrig}</code>）
            </span>
          )}
        </div>
        {showWhiteboxNote && (
          <div className="scale-popover-whitebox-note">
            脱敏文中的金额均显示为乘以倍率后的值，还原时自动换回原值。
          </div>
        )}
      </div>
    </div>
  );
};
