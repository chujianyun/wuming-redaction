import type { AppSettings } from "../types";

export type GuidePlacement = "right" | "bottom";

export interface GuideStep {
  id: string;
  /** Element to highlight; must exist on the redact page with or without documents. */
  target: string;
  title: string;
  description: string;
  placement: GuidePlacement;
}

export const GUIDE_STEPS: GuideStep[] = [
  {
    id: "import",
    target: '[data-tour="import"]',
    title: "拖入或导入文件",
    description: "把文件拖进左侧框，或点下方按钮选择。全程在本机离线处理，请放心使用。",
    placement: "right",
  },
  {
    id: "export",
    target: '[data-tour="export"]',
    title: "看一遍，再导出",
    description:
      "在左侧导出脱敏文件，原文件不动。软件可能有漏，导出前请先检查一遍；口令要记住，以后还原要用。",
    placement: "right",
  },
  {
    id: "restore",
    target: '[data-tour="nav-restore"]',
    title: "AI 改完，到这里换回原词",
    description: "切到「文档还原」，放入 AI 改好的文件即可。",
    placement: "bottom",
  },
];

/**
 * Decided right before the disclaimer is accepted. Anyone who accepted an earlier disclaimer is an
 * existing user, even if an old version never recorded the guide as seen.
 */
export function shouldAutoStartGuide(
  settings: Pick<AppSettings, "acceptedDisclaimerVersion" | "onboardingCompleted">
): boolean {
  return settings.acceptedDisclaimerVersion === 0 && !settings.onboardingCompleted;
}

export interface GuideRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const CARD_GAP = 20;
const WINDOW_MARGIN = 12;

export function placeGuideCard(
  target: GuideRect,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
  placement: GuidePlacement
): { left: number; top: number } {
  const left =
    placement === "right"
      ? target.left + target.width + CARD_GAP
      : target.left + target.width / 2 - card.width / 2;
  const top = placement === "right" ? target.top : target.top + target.height + CARD_GAP;
  const clamp = (v: number, max: number) => Math.round(Math.max(WINDOW_MARGIN, Math.min(v, max)));
  return {
    left: clamp(left, viewport.width - card.width - WINDOW_MARGIN),
    top: clamp(top, viewport.height - card.height - WINDOW_MARGIN),
  };
}
