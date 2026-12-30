import type {
  DocRedactionResult,
  DocRestoreResult,
  RuleConfig,
} from "../types";

export type SandboxStep = "raw" | "placeholder" | "synthetic" | "restored";

export const SANDBOX_DOC_ID = "__sandbox_demo__";
export const SANDBOX_DOC_NAME = "示例公文.txt";

/** 3-line realistic business/gov memo covering project, doc_no, org, amount, person, and phone. */
export const SANDBOX_DEMO_TEXT = [
  "关于海湾二期风电项目追加投资的请示（华东能发〔2026〕18号）",
  "华东能源集团有限公司拟追加资本金投资 4850.5 万元，用于主机设备增补采购。",
  "项目联系人：李明华，电话 13812345678，请集团财务部协助审核。",
].join("\n");

/** Ensures the 3-line demo always demonstrates project + org recognition even if the user emptied their dictionary. */
export const SANDBOX_DEMO_DICT_RAW = [
  "海湾二期风电项目 => 项",
  "华东能源集团有限公司 => 企",
].join("\n");

export const SANDBOX_DEMO_WHITELIST: readonly string[] = ["财务部"];

export const SANDBOX_STEP_OPTIONS: ReadonlyArray<{
  id: SandboxStep;
  label: string;
}> = [
  { id: "raw", label: "1. 看原文" },
  { id: "placeholder", label: "2. 占位符脱敏" },
  { id: "synthetic", label: "仿真替换" },
  { id: "restored", label: "3. 一键还原" },
];

export function sandboxStepExplanation(step: SandboxStep): string {
  switch (step) {
    case "raw":
      return "点击「2. 占位符脱敏」查看发给 AI 的内容";
    case "placeholder":
      return "AI 仅看到脱敏后文本，原词只留在你电脑内存";
    case "synthetic":
      return "仿真替身保留格式语境，适合复杂改写，同样可无损还原";
    case "restored":
      return "模拟 AI 修改后已单遍无损换回原词";
  }
}

export function buildSandboxRules(
  rules: RuleConfig,
  mode: "placeholder" | "synthetic"
): RuleConfig {
  return {
    ...rules,
    redactionMode: mode,
  };
}

export function buildSandboxDictRaw(userDictRaw?: string): string {
  const trimmed = (userDictRaw ?? "").trim();
  if (!trimmed) return SANDBOX_DEMO_DICT_RAW;
  const existingLines = new Set(
    trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
  );
  const additions = SANDBOX_DEMO_DICT_RAW.split("\n").filter(
    (line) => !existingLines.has(line)
  );
  return additions.length > 0 ? `${trimmed}\n${additions.join("\n")}` : trimmed;
}

export function buildSandboxWhitelist(userWhitelist?: readonly string[]): string[] {
  const merged = new Set<string>(SANDBOX_DEMO_WHITELIST);
  if (userWhitelist) {
    for (const item of userWhitelist) {
      if (item.trim()) merged.add(item);
    }
  }
  return Array.from(merged);
}

export interface SandboxDemoBundle {
  placeholder: DocRedactionResult;
  synthetic: DocRedactionResult;
  restoredFromPlaceholder: DocRestoreResult;
  restoredFromSynthetic: DocRestoreResult;
  elapsedMs: number;
}
