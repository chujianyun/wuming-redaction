import React, { useEffect, useState } from "react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";

interface WalkthroughModalProps {
  open: boolean;
  onClose: () => void;
}

interface WalkthroughStepMeta {
  index: number;
  shortTitle: string;
  heading: string;
  summary: string;
  boundaryTag: string;
}

const WALKTHROUGH_STEPS: WalkthroughStepMeta[] = [
  {
    index: 0,
    shortTitle: "1. 原文在本地",
    heading: "敏感原文始终留在你的电脑里",
    summary: "合同、纪要中的公司名、姓名与金额先在本地内存解析，不上传任何服务器。",
    boundaryTag: "仅本机内存",
  },
  {
    index: 1,
    shortTitle: "2. 本地确定性替换",
    heading: "本地三层引擎替换为占位符，生成专属钥匙",
    summary:
      "L1 词库、L2 16 类规则与 L3 本地模型将敏感信息确定性替换为统一占位符，同时生成仅存于本机的 .wmap 加密映射钥匙。",
    boundaryTag: "原文与钥匙均未离开本机",
  },
  {
    index: 2,
    shortTitle: "3. AI 仅见占位符",
    heading: "外部 AI 只能看到脱敏占位符，无法还原真实信息",
    summary: "将脱敏稿交给任意外部 AI 润色或总结，AI 保留占位符结构并返回改写结果。",
    boundaryTag: "外部 AI 侧零真实敏感词",
  },
  {
    index: 3,
    shortTitle: "4. 本地单遍还原",
    heading: "回到本机，用 .wmap 钥匙单遍无损填回原文",
    summary:
      "本地单遍扫描匹配占位符，瞬间还原真实单位、姓名与金额，避免链式污染且不留残留标记。",
    boundaryTag: "本地无损闭环",
  },
];

const AUTO_STEP_INTERVAL_MS = 2500;

export const WalkthroughModal: React.FC<WalkthroughModalProps> = ({ open, onClose }) => {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setPlaying(true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setPlaying(false);
        setStep((s) => Math.min(WALKTHROUGH_STEPS.length - 1, s + 1));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setPlaying(false);
        setStep((s) => Math.max(0, s - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !playing) return;
    const timer = window.setInterval(() => {
      setStep((prev) => {
        if (prev >= WALKTHROUGH_STEPS.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, AUTO_STEP_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [open, playing]);

  const backdropDismiss = useBackdropDismiss(onClose);

  if (!open) return null;

  const current = WALKTHROUGH_STEPS[step];

  return (
    <div
      className="sheet-backdrop"
      data-testid="walkthrough-modal"
      {...backdropDismiss}
    >
      <div
        className="sheet walkthrough-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="10 秒本地脱敏原理演练"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <div className="wt-header-left">
            <span>10 秒本地脱敏原理演练</span>
            <span className="wt-sub-badge">示例演示 · 不影响当前队列</span>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="walkthrough-close-x"
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        <div className="wt-stepper" role="tablist" aria-label="演练步骤">
          {WALKTHROUGH_STEPS.map((s) => (
            <button
              key={s.index}
              type="button"
              role="tab"
              aria-selected={step === s.index}
              data-testid={`walkthrough-step-${s.index + 1}`}
              className={`wt-step-tab ${step === s.index ? "active" : ""} ${
                step > s.index ? "done" : ""
              }`}
              onClick={() => {
                setPlaying(false);
                setStep(s.index);
              }}
            >
              {s.shortTitle}
            </button>
          ))}
        </div>

        <div className="sheet-body wt-body">
          <div className="wt-meta-row">
            <h3 className="wt-heading" data-testid="walkthrough-step-heading">
              {current.heading}
            </h3>
            <span className="wt-boundary-pill" data-testid="walkthrough-boundary-tag">
              {current.boundaryTag}
            </span>
          </div>
          <p className="wt-summary">{current.summary}</p>

          <div className="wt-stage" data-testid={`walkthrough-stage-${step + 1}`}>
            {step === 0 && (
              <div className="wt-card">
                <div className="wt-card-label">本机原文片段（未脱敏）</div>
                <div className="wt-doc-text">
                  经协商，<mark className="wt-entity">星辰智造科技有限公司</mark>（联系人：
                  <mark className="wt-entity">张明远</mark>）拟就二期算力采购项目签订框架协议，合同总价{" "}
                  <mark className="wt-entity">380</mark>万元。
                </div>
                <div className="wt-tags-row">
                  <span className="wt-tag">单位：星辰智造科技有限公司</span>
                  <span className="wt-tag">人名：张明远</span>
                  <span className="wt-tag">金额：380万元</span>
                </div>
              </div>
            )}

            {step === 1 && (
              <div className="wt-split">
                <div className="wt-card">
                  <div className="wt-card-label">脱敏后文本（本地生成）</div>
                  <div className="wt-doc-text">
                    经协商，<span className="wt-token">〔企01〕</span>（联系人：
                    <span className="wt-token">〔人01〕</span>）拟就二期算力采购项目签订框架协议，合同总价{" "}
                    <span className="wt-token">〔金01〕</span>万元。
                  </div>
                </div>
                <div className="wt-card">
                  <div className="wt-card-label">本机 .wmap 映射钥匙（仅驻留本机）</div>
                  <div className="wt-map-list">
                    <div className="wt-map-row">
                      <span className="wt-token">〔企01〕</span>
                      <span className="wt-arrow">→</span>
                      <span>星辰智造科技有限公司</span>
                      <span className="wt-layer-pill">L1 词库</span>
                    </div>
                    <div className="wt-map-row">
                      <span className="wt-token">〔人01〕</span>
                      <span className="wt-arrow">→</span>
                      <span>张明远</span>
                      <span className="wt-layer-pill">L3 模型</span>
                    </div>
                    <div className="wt-map-row">
                      <span className="wt-token">〔金01〕</span>
                      <span className="wt-arrow">→</span>
                      <span>380</span>
                      <span className="wt-layer-pill">L2 正则</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="wt-split">
                <div className="wt-card">
                  <div className="wt-card-label">发给外部 AI 的脱敏稿</div>
                  <div className="wt-doc-text">
                    请润色以下条款，并保持占位符不变：经协商，
                    <span className="wt-token">〔企01〕</span>（联系人：
                    <span className="wt-token">〔人01〕</span>）拟签订框架协议，合同总价{" "}
                    <span className="wt-token">〔金01〕</span>万元。
                  </div>
                </div>
                <div className="wt-card">
                  <div className="wt-card-label">外部 AI 返回的润色稿</div>
                  <div className="wt-doc-text">
                    经友好协商，<span className="wt-token">〔企01〕</span>（项目联系人：
                    <span className="wt-token">〔人01〕</span>）就二期算力采购事宜达成一致，约定合同总金额为{" "}
                    <span className="wt-token">〔金01〕</span>万元。
                  </div>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="wt-card">
                <div className="wt-card-label">本机单遍还原终稿（零残留标记）</div>
                <div className="wt-doc-text">
                  经友好协商，<span className="wt-restored">星辰智造科技有限公司</span>（项目联系人：
                  <span className="wt-restored">张明远</span>）就二期算力采购事宜达成一致，约定合同总金额为{" "}
                  <span className="wt-restored">380</span>万元。
                </div>
                <div className="wt-tags-row">
                  <span className="wt-tag">精确还原：3 处</span>
                  <span className="wt-tag">残留占位符：0 处</span>
                  <span className="wt-tag">支持阅后即焚清空内存</span>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="sheet-footer wt-footer">
          <div className="wt-footer-left">
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              data-testid="walkthrough-toggle-play"
              onClick={() => {
                if (!playing && step === WALKTHROUGH_STEPS.length - 1) {
                  setStep(0);
                  setPlaying(true);
                } else {
                  setPlaying((p) => !p);
                }
              }}
            >
              {playing
                ? "暂停演示"
                : step === WALKTHROUGH_STEPS.length - 1
                ? "重新播放"
                : "继续播放"}
            </button>
            <span className="wt-step-counter">
              {step + 1} / {WALKTHROUGH_STEPS.length}
            </span>
          </div>
          <div className="wt-footer-right">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="walkthrough-prev"
              disabled={step === 0}
              onClick={() => {
                setPlaying(false);
                setStep((s) => Math.max(0, s - 1));
              }}
            >
              上一步
            </button>
            {step < WALKTHROUGH_STEPS.length - 1 ? (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="walkthrough-next"
                onClick={() => {
                  setPlaying(false);
                  setStep((s) => Math.min(WALKTHROUGH_STEPS.length - 1, s + 1));
                }}
              >
                下一步
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="walkthrough-finish"
                onClick={onClose}
              >
                完成了解
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
