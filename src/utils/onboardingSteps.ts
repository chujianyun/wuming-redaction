import type { TourStep } from "../components/OnboardingTour";

export type AppTourStep = TourStep & { tab: "redact" | "restore" };
export type OnboardingMode = "quick" | "full" | "restore";

/** Concise 3-step spotlight tour shown automatically on first launch. */
export const QUICK_ONBOARDING_STEPS: AppTourStep[] = [
  {
    id: "quick-import",
    chapter: "redact",
    tab: "redact",
    targetSelector: '[data-tour="import"]',
    title: "拖入文档，或从剪贴板速脱",
    description:
      "把 Word、Excel、PPT、WPS、PDF 或纯文本直接拖进窗口即可；零散文字点下方「从剪贴板新建速脱」。全程在本机处理，原词不离开电脑。",
    preferredPlacement: "right",
  },
  {
    id: "quick-export",
    chapter: "redact",
    tab: "redact",
    targetSelector: '[data-tour="export"]',
    title: "导出脱敏稿，自动附带还原钥匙",
    description:
      "核对后点「批量脱敏导出」，自动保留原格式并完成零残留自检，同时生成加密的 .wmap 还原钥匙（请记好口令），用于把 AI 改完的稿子换回原词。",
    preferredPlacement: "right",
  },
  {
    id: "quick-restore",
    chapter: "restore",
    tab: "redact",
    targetSelector: '[data-tour="nav-tabs"]',
    title: "AI 改完后，切到「批量还原」一键换回",
    description:
      "脱敏稿交给外部 AI 处理完，切到「批量还原」拖入返回稿，用 .wmap 钥匙即可单遍换回原词。随时点右上角「?」可重看完整 9 步引导。",
    preferredPlacement: "bottom",
  },
];

/** Complete 9-step spotlight tour available anytime from the ? help menu. */
export const ONBOARDING_STEPS: AppTourStep[] = [
  {
    id: "import",
    chapter: "redact",
    tab: "redact",
    targetSelector: '[data-tour="import"]',
    title: "导入待脱敏文档",
    description:
      "拖入或点此添加 Word（.docx/.doc）、Excel（.xlsx/.xls）、PPT（.pptx/.ppt）、WPS（.wps/.et/.dps）、CSV、文字版 PDF、Markdown 或纯文本，也支持直接选择或拖入文件夹，或在文件/文件夹上右键选「加入悟鸣脱敏队列」。",
    preferredPlacement: "right",
  },
  {
    id: "rules-model",
    chapter: "redact",
    tab: "redact",
    targetSelector: '[data-tour="rules-model"]',
    title: "逐项规则、项目配置与离线模型",
    description:
      "点「展开自定义」可逐项开关 25 项脱敏规则，收起时也会直接显示当前关闭项；右侧支持按项目切换独立配置（Profile）与管理本机离线模型，全程离线运行。",
    preferredPlacement: "bottom",
  },
  {
    id: "preview",
    chapter: "redact",
    tab: "redact",
    targetSelector: '[data-tour="preview"]',
    title: "同色对照、划词补脱与待确认核对",
    description:
      "左右两栏同步滚动且同色标记对照。点击占位符可核对原文并一键放行或存为词库；划选漏词可即时补脱，黄底「待确认」项由你决定是否脱敏，外发前务必人工复核。",
    preferredPlacement: "left",
  },
  {
    id: "export",
    chapter: "redact",
    tab: "redact",
    targetSelector: '[data-tour="export"]',
    title: "导出脱敏稿，自动附带还原钥匙",
    description:
      "勾选后点「批量脱敏导出」保留原格式输出，同一文件夹会自动生成加密的 .wmap「还原钥匙」，请记住导出时设置的口令，AI 改完后靠它还原。也可点右侧「复制当前份」直接发给外部 AI。",
    preferredPlacement: "right",
  },
  {
    id: "nav-tabs",
    chapter: "restore",
    tab: "restore",
    targetSelector: '[data-tour="nav-tabs"]',
    title: "AI 改完了？切到「批量还原」",
    description:
      "把脱敏稿交给外部 AI 处理后，回到软件点「批量还原」，把 AI 返回的内容换回原词。还原全程在本机完成，原词不会离开电脑。",
    preferredPlacement: "bottom",
  },
  {
    id: "restore-queue",
    chapter: "restore",
    tab: "restore",
    targetSelector: '[data-tour="restore-queue"]',
    title: "导入 AI 返回稿与还原钥匙",
    description:
      "拖入 AI 改好的文档，或直接把 AI 回复粘贴到中间栏。当天没关软件可直接还原；跨天还原时，同目录的 .wmap 钥匙会自动匹配，输入导出时设置的口令即可载入。",
    preferredPlacement: "right",
  },
  {
    id: "restore-result",
    chapter: "restore",
    tab: "restore",
    targetSelector: '[data-tour="restore-result"]',
    title: "核对还原结果，AI 改写也能认出",
    description:
      "绿色为已回填的原词。AI 把〔人01〕改写成 [人01]、人01 等形式时会被智能召回并标黄，逐个确认或一键全部确认即可。",
    preferredPlacement: "left",
  },
  {
    id: "restore-export",
    chapter: "restore",
    tab: "restore",
    targetSelector: '[data-tour="restore-export"]',
    title: "核对提示，再导出终稿",
    description:
      "顶部会显示还原了多少处、还有哪些没找到。核对后按原格式批量导出。",
    preferredPlacement: "right",
  },
  {
    id: "titlebar-tools",
    chapter: "more",
    tab: "redact",
    targetSelector: '[data-tour="titlebar-tools"]',
    title: "剪贴板速脱 / 速还、词库与帮助",
    description:
      "零散文字点「剪贴板速脱」，AI 回复贴回来切到「速还」一键还原；「词库」管理自定义词库与白名单；随时点「?」重看精简引导、完整引导或只看还原部分。",
    preferredPlacement: "bottom",
  },
];

export const RESTORE_ONBOARDING_STEPS: AppTourStep[] = ONBOARDING_STEPS.filter(
  (step) => step.chapter === "restore"
);

export function getOnboardingSteps(mode: OnboardingMode): AppTourStep[] {
  if (mode === "quick") return QUICK_ONBOARDING_STEPS;
  if (mode === "restore") return RESTORE_ONBOARDING_STEPS;
  return ONBOARDING_STEPS;
}
