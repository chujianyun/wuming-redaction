import {
  type CustomReplaceGuardContext,
  validateCustomReplacement,
} from "./customReplaceGuard";

export interface ReplacementSuggestion {
  text: string;
  /** True when the candidate already appears in source text (restoring will revert both). */
  inCorpus: boolean;
}

const ADMIN_LEVEL_SUFFIX_PEERS: Record<string, readonly string[]> = {
  州: ["省级", "县级", "市级"],
  市: ["省级", "县级", "区级"],
  县: ["市级", "省级", "区级"],
  省: ["市级", "县级", "区级"],
  区: ["县级", "市级", "镇级"],
  乡: ["镇级", "县级", "区级"],
  镇: ["乡级", "县级", "区级"],
  村: ["镇级", "乡级", "区级"],
};

const ADMIN_UNIT_PEERS: Record<string, readonly string[]> = {
  州: ["县", "市", "省"],
  市: ["县", "区", "省"],
  县: ["市", "区", "省"],
  省: ["市", "县", "区"],
  区: ["县", "市", "镇"],
  乡: ["镇", "县", "区"],
  镇: ["乡", "县", "区"],
  村: ["镇", "乡", "区"],
};

const QUARTER_ORDINAL = ["第一季度", "第二季度", "第三季度", "第四季度"] as const;
const QUARTER_SHORT = ["一季度", "二季度", "三季度", "四季度"] as const;
const PHASE_ORDINAL = ["第一期", "第二期", "第三期", "第四期", "第五期"] as const;
const PHASE_SHORT = ["一期", "二期", "三期", "四期", "五期"] as const;
const PARTY_CYCLE = ["甲方", "乙方", "丙方", "丁方"] as const;
const LETTER_CLASS_UPPER = ["A", "B", "C", "D"] as const;

function rawCandidatesForTerm(term: string): string[] {
  // 1. 行政层级后缀：州级 -> 省级 / 县级 / 市级
  const mLevel = term.match(/^([省市州县区乡镇村])级$/);
  if (mLevel) {
    return [...(ADMIN_LEVEL_SUFFIX_PEERS[mLevel[1]] ?? [])];
  }

  // 2. 行政层级固定模板：一州一策 -> 一县一策 / 一市一策 / 一省一策
  const mOnePer = term.match(/^一([省市州县区乡镇村])一([策案品表线网图])$/);
  if (mOnePer) {
    const [, unit, tail] = mOnePer;
    return (ADMIN_UNIT_PEERS[unit] ?? []).map((u) => `一${u}一${tail}`);
  }

  // 3. 行政层级前缀：全州 -> 全县 / 全市 / 全省
  const mAll = term.match(/^全([省市州县区乡镇村])$/);
  if (mAll) {
    return (ADMIN_UNIT_PEERS[mAll[1]] ?? []).map((u) => `全${u}`);
  }

  // 4. 行政层级直属/区域：州直 / 州属 / 州内 / 州域
  const mScope = term.match(/^([省市州县区乡镇村])([直属内域])$/);
  if (mScope) {
    const [, unit, tail] = mScope;
    return (ADMIN_UNIT_PEERS[unit] ?? []).map((u) => `${u}${tail}`);
  }

  // 5. 常见公文周期 / 序数 / 代称
  if ((QUARTER_ORDINAL as readonly string[]).includes(term)) {
    return QUARTER_ORDINAL.filter((x) => x !== term);
  }
  if ((QUARTER_SHORT as readonly string[]).includes(term)) {
    return QUARTER_SHORT.filter((x) => x !== term);
  }
  if (term === "上半年") return ["下半年"];
  if (term === "下半年") return ["上半年"];
  if ((PHASE_ORDINAL as readonly string[]).includes(term)) {
    return PHASE_ORDINAL.filter((x) => x !== term);
  }
  if ((PHASE_SHORT as readonly string[]).includes(term)) {
    return PHASE_SHORT.filter((x) => x !== term);
  }
  if ((PARTY_CYCLE as readonly string[]).includes(term)) {
    return PARTY_CYCLE.filter((x) => x !== term);
  }

  const mClass = term.match(/^([A-Da-d])类$/);
  if (mClass) {
    const isLower = mClass[1] === mClass[1].toLowerCase();
    const upper = mClass[1].toUpperCase();
    return LETTER_CLASS_UPPER.filter((ch) => ch !== upper).map(
      (ch) => `${isLower ? ch.toLowerCase() : ch}类`
    );
  }

  return [];
}

/**
 * Deterministic smart replacement candidates for closed high-precision term families (Feedback #104).
 * Every candidate is pre-checked against `validateCustomReplacement`:
 * - Blocked candidates (already used by another entity, leaking orig, etc.) are dropped.
 * - Candidates already present in source text are deprioritized and flagged with `inCorpus: true`.
 * - Terms outside these closed families return `[]` so the UI stays zero-noise.
 */
export function suggestCustomReplacements(
  rawTerm: string,
  ctx: CustomReplaceGuardContext = {},
  maxCount = 3
): ReplacementSuggestion[] {
  const term = rawTerm.trim();
  if (!term || maxCount <= 0) return [];

  const raw = rawCandidatesForTerm(term);
  if (raw.length === 0) return [];

  const seen = new Set<string>();
  const clean: ReplacementSuggestion[] = [];
  const inCorpus: ReplacementSuggestion[] = [];

  for (const cand of raw) {
    if (seen.has(cand)) continue;
    seen.add(cand);
    const check = validateCustomReplacement(term, cand, ctx);
    if (!check.ok) continue;
    if (check.warning) {
      inCorpus.push({ text: cand, inCorpus: true });
    } else {
      clean.push({ text: cand, inCorpus: false });
    }
  }

  return [...clean, ...inCorpus].slice(0, maxCount);
}
