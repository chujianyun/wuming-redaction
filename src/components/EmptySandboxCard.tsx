import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { redactBatchApi, restoreBatchApi } from "../api";
import {
  PlaceholderColorMode,
  RuleConfig,
  getCategoryColorGroup,
} from "../types";
import {
  SANDBOX_DEMO_TEXT,
  SANDBOX_DOC_ID,
  SANDBOX_DOC_NAME,
  SANDBOX_STEP_OPTIONS,
  SandboxDemoBundle,
  SandboxStep,
  buildSandboxDictRaw,
  buildSandboxRules,
  buildSandboxWhitelist,
  sandboxStepExplanation,
} from "../utils/sandboxDemo";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface EmptySandboxCardProps {
  rules: RuleConfig;
  activeDictRaw: string;
  whitelist: string[];
  offlineModelEnabled: boolean;
  placeholderColorMode: PlaceholderColorMode;
  outboundRequestCount: number;
  isDraggingFile?: boolean;
  onLoadSampleDocs: () => void;
  onOpenSecurityWhitebox?: () => void;
  onDropLocalFiles: (
    files: FileList,
    fromFolder?: boolean,
    dropPoint?: { x: number; y: number }
  ) => void;
}

export const EmptySandboxCard: React.FC<EmptySandboxCardProps> = ({
  rules,
  activeDictRaw,
  whitelist,
  offlineModelEnabled,
  placeholderColorMode,
  outboundRequestCount,
  isDraggingFile = false,
  onLoadSampleDocs,
  onOpenSecurityWhitebox,
  onDropLocalFiles,
}) => {
  const [step, setStep] = useState<SandboxStep>("placeholder");
  const [lastRedactMode, setLastRedactMode] = useState<"placeholder" | "synthetic">("placeholder");
  const [bundle, setBundle] = useState<SandboxDemoBundle | null>(null);
  const [revealPulse, setRevealPulse] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  const sandboxDictRaw = useMemo(() => buildSandboxDictRaw(activeDictRaw), [activeDictRaw]);
  const sandboxWhitelist = useMemo(() => buildSandboxWhitelist(whitelist), [whitelist]);
  const placeholderRules = useMemo(() => buildSandboxRules(rules, "placeholder"), [rules]);
  const syntheticRules = useMemo(() => buildSandboxRules(rules, "synthetic"), [rules]);

  useEffect(() => {
    let cancelled = false;
    const enabledModelIds = offlineModelEnabled ? ["astrlink"] : [];

    const run = async () => {
      const started = typeof performance !== "undefined" ? performance.now() : Date.now();
      const phOut = await redactBatchApi({
        docs: [{ id: SANDBOX_DOC_ID, name: SANDBOX_DOC_NAME, content: SANDBOX_DEMO_TEXT }],
        whitelist: sandboxWhitelist,
        dictRaw: sandboxDictRaw,
        autoDictTerms: [],
        rules: placeholderRules,
        offlineModelEnabled,
        enabledModelIds,
        skipTelemetry: true,
      });
      const elapsedMs = Math.max(
        1,
        Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - started)
      );

      const synOut = await redactBatchApi({
        docs: [{ id: SANDBOX_DOC_ID, name: SANDBOX_DOC_NAME, content: SANDBOX_DEMO_TEXT }],
        whitelist: sandboxWhitelist,
        dictRaw: sandboxDictRaw,
        autoDictTerms: [],
        rules: syntheticRules,
        offlineModelEnabled,
        enabledModelIds,
        skipTelemetry: true,
      });

      const phRes = phOut.results[0];
      const synRes = synOut.results[0];
      if (!phRes || !synRes) return;

      const [restoredPh, restoredSyn] = await restoreBatchApi([
        {
          docId: `${SANDBOX_DOC_ID}_ph`,
          aiText: phRes.redactedText,
          mappings: phRes.mappings,
          fuzzyConfirmed: false,
        },
        {
          docId: `${SANDBOX_DOC_ID}_syn`,
          aiText: synRes.redactedText,
          mappings: synRes.mappings,
          fuzzyConfirmed: false,
        },
      ]);

      if (cancelled || !restoredPh || !restoredSyn) return;
      setBundle({
        placeholder: phRes,
        synthetic: synRes,
        restoredFromPlaceholder: restoredPh,
        restoredFromSynthetic: restoredSyn,
        elapsedMs,
      });
    };

    void run().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [
    placeholderRules,
    syntheticRules,
    sandboxDictRaw,
    sandboxWhitelist,
    offlineModelEnabled,
  ]);

  // Trigger the same ~250ms emerald flip-reveal animation as RestoreView when switching to "一键还原".
  useLayoutEffect(() => {
    if (step !== "restored" || revealPulse === 0 || prefersReducedMotion()) return;
    const container = bodyRef.current;
    if (!container) return;
    const nodes = Array.from(container.querySelectorAll<HTMLElement>(".tok-restored"));
    if (nodes.length === 0) return;

    nodes.forEach((el, i) => {
      el.style.setProperty("--reveal-delay", `${Math.min(55, i * 16)}ms`);
      el.classList.remove("tok-restored-reveal");
    });

    const raf = window.requestAnimationFrame(() => {
      nodes.forEach((el) => el.classList.add("tok-restored-reveal"));
    });
    const cleanup = window.setTimeout(() => {
      nodes.forEach((el) => {
        el.classList.remove("tok-restored-reveal");
        el.style.removeProperty("--reveal-delay");
      });
    }, 360);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(cleanup);
      nodes.forEach((el) => {
        el.classList.remove("tok-restored-reveal");
        el.style.removeProperty("--reveal-delay");
      });
    };
  }, [step, revealPulse, bundle]);

  const handleSelectStep = (next: SandboxStep) => {
    if (next === "placeholder" || next === "synthetic") {
      setLastRedactMode(next);
    }
    if (next === "restored") {
      setRevealPulse((n) => n + 1);
    }
    setStep(next);
  };

  const activeRedaction =
    step === "synthetic" ? bundle?.synthetic ?? null : bundle?.placeholder ?? null;
  const activeRestore =
    lastRedactMode === "synthetic"
      ? bundle?.restoredFromSynthetic ?? null
      : bundle?.restoredFromPlaceholder ?? null;
  const hitCount = activeRedaction ? activeRedaction.mappings.length : 0;
  const elapsedMs = bundle?.elapsedMs ?? 1;
  const useCategoryColors = placeholderColorMode === "category";

  const renderBody = () => {
    if (!bundle) {
      return <div className="sandbox-prose">{SANDBOX_DEMO_TEXT}</div>;
    }

    if (step === "raw") {
      return (
        <div className="sandbox-prose" data-testid="sandbox-content-raw">
          {bundle.placeholder.segments.map((seg, idx) => {
            if (seg.kind === "plain") {
              return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
            }
            if (seg.kind === "suspect") {
              return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
            }
            const catGroup = getCategoryColorGroup(seg.category);
            return (
              <span
                key={idx}
                className={`sandbox-src-mark ${
                  useCategoryColors ? `color-by-category cat-${catGroup}` : `source-${seg.source}`
                }`}
                data-cat-group={catGroup}
                title={`将按当前规则脱敏为：${seg.token}`}
              >
                {seg.orig}
              </span>
            );
          })}
        </div>
      );
    }

    if (step === "placeholder") {
      return (
        <div className="sandbox-prose" data-testid="sandbox-content-placeholder">
          {bundle.placeholder.segments.map((seg, idx) => {
            if (seg.kind === "plain") {
              return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
            }
            if (seg.kind === "suspect") {
              return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
            }
            const suffixedMatch = /^([〔【][\u4e00-\u9fa5]\d+[a-z]*[〕】])(.+)$/.exec(seg.token);
            const isAliasTok = /^[〔【][\u4e00-\u9fa5]\d+[a-z]+[〕】]/.test(seg.token);
            const isScaledAmt =
              placeholderRules.amountProportionalScale &&
              seg.category === "amount" &&
              !/^[〔【]/.test(seg.token);
            const catGroup = getCategoryColorGroup(seg.category);
            const catClass =
              useCategoryColors && !isScaledAmt ? `color-by-category cat-${catGroup}` : "";
            return (
              <span
                key={idx}
                data-cat-group={catGroup}
                data-testid="sandbox-token"
                title={`原文：${seg.orig}`}
                className={`tok source-${seg.source} ${suffixedMatch ? "has-suffix" : ""} ${
                  isScaledAmt ? "tok-scaled" : isAliasTok ? "tok-alias" : ""
                } ${catClass}`}
              >
                {suffixedMatch ? (
                  <>
                    <span className="tok-core">{suffixedMatch[1]}</span>
                    <span className="tok-suffix">{suffixedMatch[2]}</span>
                  </>
                ) : (
                  seg.token
                )}
              </span>
            );
          })}
        </div>
      );
    }

    if (step === "synthetic") {
      return (
        <div className="sandbox-prose" data-testid="sandbox-content-synthetic">
          {bundle.synthetic.segments.map((seg, idx) => {
            if (seg.kind === "plain") {
              return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
            }
            if (seg.kind === "suspect") {
              return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
            }
            return (
              <span
                key={idx}
                data-testid="sandbox-token"
                title={`原文：${seg.orig}`}
                className={`tok tok-synthetic source-${seg.source}`}
              >
                {seg.token}
              </span>
            );
          })}
        </div>
      );
    }

    return (
      <div className="sandbox-prose" data-testid="sandbox-content-restored">
        {(activeRestore?.segments ?? []).map((seg, idx) => {
          if (seg.kind === "restored") {
            return (
              <span
                key={idx}
                className="tok-restored"
                data-testid="sandbox-restored-token"
                title={`由 ${seg.token} 单遍无损还原`}
              >
                {seg.orig}
              </span>
            );
          }
          if (seg.kind === "fuzzy") {
            return (
              <span key={idx} className="tok-restored" data-testid="sandbox-restored-token">
                {seg.orig}
              </span>
            );
          }
          if (seg.kind === "unmatched") {
            return <React.Fragment key={idx}>{seg.raw}</React.Fragment>;
          }
          return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
        })}
      </div>
    );
  };

  return (
    <section
      className={`pane sandbox-pane${isDraggingFile ? " drag-over" : ""}`}
      data-testid="empty-sandbox-pane"
      data-tour="preview"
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
      <div className="sandbox-stage">
        <div
          className="sandbox-card"
          data-testid="empty-sandbox-card"
          data-sandbox-step={step}
        >
          <div className="sandbox-top">
            <div className="sandbox-title">
              <span>5 秒试玩：发给 AI 前会发生什么？</span>
              <span className="sandbox-title-sub">示例文本 · 走真实本地规则</span>
            </div>
            <div className="sandbox-controls" role="tablist" aria-label="脱敏与还原步骤试玩">
              {SANDBOX_STEP_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={step === opt.id}
                  data-testid={`sandbox-step-${opt.id}`}
                  className={`sandbox-step-btn${step === opt.id ? " active" : ""}`}
                  onClick={() => handleSelectStep(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="sandbox-body preview-surface" ref={bodyRef}>
            {renderBody()}
          </div>

          <div className="sandbox-whitebox" data-testid="sandbox-whitebox-strip">
            <div className="sandbox-wb-metrics tabular-nums">
              <span className="sandbox-wb-badge" data-testid="sandbox-outbound-badge">
                <span className="status-dot" aria-hidden="true" />
                <span>本机执行 · 外网请求 {outboundRequestCount} 次</span>
              </span>
              <span data-testid="sandbox-hit-count">识别 {hitCount} 处敏感词</span>
              <span data-testid="sandbox-disk-bytes">磁盘写入 0 字节</span>
              <span data-testid="sandbox-elapsed-ms">耗时 {elapsedMs} ms</span>
            </div>
            <span className="sandbox-wb-note" data-testid="sandbox-step-note">
              {sandboxStepExplanation(step)}
            </span>
          </div>
        </div>

        <div className="sandbox-sub-hint">
          <span className="sandbox-sub-text">
            {isDraggingFile
              ? "松开即可直接导入文档进入三栏脱敏工作区"
              : "把你的真实文档拖进窗口任意位置即可直接开始"}
          </span>
          <span className="sandbox-sub-actions">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="sandbox-load-sample-btn"
              onClick={onLoadSampleDocs}
            >
              载入 4 份完整示例
            </button>
            {onOpenSecurityWhitebox && (
              <button
                type="button"
                className="btn btn-sm"
                data-testid="sandbox-open-whitebox-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSecurityWhitebox();
                }}
              >
                查看安全白盒明细
              </button>
            )}
          </span>
        </div>
      </div>
    </section>
  );
};
