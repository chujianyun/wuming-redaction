// Browser-preview mirror of `src-tauri/src/redactor/place_guard.rs`. Keep both in sync.

const ACTION_WORDS = [
  "建成", "建设", "新建", "改建", "扩建", "筹建", "创建", "打造", "改造", "推进", "支持", "设立",
  "开办", "升级", "提升", "发展", "整合", "完善", "规范", "优化", "健全", "新增", "搬迁", "保障",
  "推动", "加强", "兴建", "迁建", "成立", "撤销", "共建", "援建", "续建", "重建", "修缮", "帮扶",
  "服务", "管理",
];
const LEADS = [
  "已", "正在", "拟", "今年", "明年", "计划", "继续", "同步", "加快", "全面", "进一步", "积极",
  "尽快", "我省", "我市", "我县",
  ...ACTION_WORDS,
];

/** `已建成云岭` -> `云岭`; `推动建成` -> ``. */
export function stripActions(stem: string): string {
  let rest = stem;
  for (;;) {
    const word = LEADS.find((w) => rest.startsWith(w));
    if (!word) return rest;
    rest = rest.slice(word.length);
  }
}

/** Where the real name starts inside `stem`, or why there is none. */
export function judgePlace(
  stem: string,
  suffix: string,
  next: string | undefined,
  afterSuperior: boolean
): number | "none" | "unclear" {
  // `省级医院和市级医院`
  if (next === "级" && /[和与及或的]$/.test(stem)) return "none";
  const rest = stripActions(stem);
  // `年内建成县`: other words come first, but the verb still sits right before the kind of place.
  if (rest && /^[市县]$/.test(suffix) && ACTION_WORDS.some((w) => stem.endsWith(w))) return "none";
  if (rest === stem) return 0;
  if (rest) return /^[老新旧本全各该某乡]$/.test(rest) ? "none" : stem.length - rest.length;
  if (next === "级" || suffix === "市" || suffix === "县") return "none";
  return afterSuperior ? 0 : "unclear";
}

/** `县`, `县级`, `县中` ... right before `医院`-like suffixes: a kind, not a name. */
export function isLevelOnly(rest: string): boolean {
  return /^[省市州县区乡镇村]级?(?:中|中医|人民|中心|妇幼|综合|公立|重点|第一人民|第二人民)?$/.test(rest);
}

/** `力争三年内建成县级` before `医院`. A bare 区/镇/乡/村 may be part of a name, so it does not count. */
export function endsWithVerbAndLevel(body: string): boolean {
  return ACTION_WORDS.some((word) => {
    const at = body.lastIndexOf(word);
    const rest = at < 0 ? "" : body.slice(at + word.length);
    // `云岭市新建县医院` already names a place.
    if (/[省市州县区乡镇村]/.test(body.slice(0, Math.max(at, 0)))) return false;
    return isLevelOnly(rest) && (rest[1] === "级" || /^[省市州县]/.test(rest));
  });
}
