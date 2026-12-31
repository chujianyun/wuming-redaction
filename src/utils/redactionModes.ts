import type { RedactionMode } from "../types";

// Display order only. Never infer the default or saved mode from the first item.
export const REDACTION_MODES = [
  {
    id: "synthetic",
    label: "仿真替换",
    hint: "推荐用于润色，如 张明远 → 林致远",
    description: "用虚构的名字、号码等替换原文，读起来更自然。",
    scene: "AI 润色 / 总结",
  },
  {
    id: "placeholder",
    label: "编号替换",
    hint: "用编号逐项核对，如 张明远 → 〔人01〕",
    description: "用类别和编号标记，同一内容沿用同一编号。",
    scene: "逐项核对",
  },
  {
    id: "mask",
    label: "不可逆掩码",
    hint: "用星号遮住原文，导出后无法还原，也不生成还原钥匙。适合公示或截图",
    description: "用星号遮住原文，导出后无法还原。",
    scene: "对外公示 / 截图",
  },
] as const satisfies readonly {
  id: RedactionMode;
  label: string;
  hint: string;
  description: string;
  scene: string;
}[];
