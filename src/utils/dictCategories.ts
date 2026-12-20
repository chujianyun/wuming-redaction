import { findDateRanges } from "./dateRules";

export interface DictCategoryOption {
  code: string;
  label: string;
  title?: string;
}

export type SelectionSessionHintKind = "date" | "amount";

/** 划词浮层直达高频分类（共 6 项） */
export const QUICK_DICT_CATS: Array<{ code: string; label: string; title: string }> = [
  { code: "企", label: "单位", title: "单位 / 企业" },
  { code: "人", label: "人名", title: "人名" },
  { code: "项", label: "项目", title: "项目 / 产品" },
  { code: "区", label: "地域", title: "地域 / 行政区划" },
  { code: "址", label: "地址", title: "地址" },
  { code: "敏", label: "敏感词", title: "自定义敏感词 / 专有词" },
];

/** 常规固定词库分类（其余 13 项，与 QUICK_DICT_CATS 合计 19 项，在 Windows 下拉一屏完整可见） */
export const MORE_REGULAR_DICT_CATS: Array<{ code: string; label: string }> = [
  { code: "域", label: "域名" },
  { code: "链", label: "网址链接" },
  { code: "车", label: "车牌号" },
  { code: "账", label: "账号昵称" },
  { code: "文", label: "公文文号" },
  { code: "密", label: "密钥/密级" },
  { code: "号", label: "电话号码" },
  { code: "证", label: "证件号" },
  { code: "卡", label: "银行卡号" },
  { code: "码", label: "信用代码" },
  { code: "邮", label: "邮箱" },
  { code: "网", label: "内网IP" },
  { code: "词", label: "专词/其他" },
];

/** 较少入固定词库的分类（仅用于编辑历史 => 日 / => 金 词条或待确认金额时按需回显兼容） */
export const MORE_RARE_DICT_CATS: Array<{ code: string; label: string }> = [
  { code: "日", label: "日期" },
  { code: "金", label: "金额" },
];

/** 「修改/加入词库」弹窗默认 19 项常规内置分类列表 */
export const ADD_DICT_CAT_OPTIONS: Array<{ code: string; label: string }> = [
  ...QUICK_DICT_CATS.map(({ code, label }) => ({ code, label })),
  ...MORE_REGULAR_DICT_CATS,
];

const RARE_FIXED_DICT_CAT_CODES = new Set(["日", "金"]);

export function isRareFixedDictCatCode(code: string): boolean {
  return RARE_FIXED_DICT_CAT_CODES.has(code);
}

export function findRareCompatDictCat(
  code: string
): { code: string; label: string } | undefined {
  return MORE_RARE_DICT_CATS.find((c) => c.code === code);
}

const EMPTY_WHITELIST = new Set<string>();

const SELECTION_AMOUNT_PATTERNS: RegExp[] = [
  /^(?:¥|￥|\$|€|£|RMB|CNY|USD|EUR|HKD|GBP|JPY)[ \t]*(?:[\[【（(〔][ \t]*)?\d+(?:,\d{3})*(?:\.\d+)?(?:[ \t]*[\]】）)〕])?(?:[ \t]*(?:(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万|亿))?$/i,
  /^(?:[\[【（(〔][ \t]*)?\d+(?:,\d{3})*(?:\.\d+)?(?:[ \t]*[\]】）)〕])?[ \t]*(?:万|亿)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)$/,
  /^\d+(?:,\d{3})*(?:\.\d+)?[ \t]*[万亿]$/,
  /^(?:人民币[ \t]*)?(?:[\[【（(〔][ \t]*)?[壹贰叁肆伍陆柒捌玖零拾佰仟万亿]*[壹贰叁肆伍陆柒捌玖][壹贰叁肆伍陆柒捌玖零拾佰仟万亿]*(?:[ \t]*[\]】）)〕])?(?:元|圆)(?:[零壹贰叁肆伍陆柒捌玖角分]*[整正]?)?$/,
];
const SELECTION_RMB_UPPER_RE =
  /^人民币[ \t]*(?:[\[【（(〔][ \t]*)?([壹贰叁肆伍陆柒捌玖零拾佰仟万亿]{2,}[整正]?)(?:[ \t]*[\]】）)〕])?$/;

/** 划词选中文本的轻量特征检测：仅在整段文本本身是日期或金额时返回提示类型 */
export function detectSelectionSessionHint(term: string): SelectionSessionHintKind | null {
  const s = term.trim();
  if (!s) return null;
  const dateRanges = findDateRanges(s, EMPTY_WHITELIST, {
    year: true,
    yearMonth: true,
    full: true,
  });
  if (dateRanges.some((r) => r.start === 0 && r.end === s.length)) {
    return "date";
  }
  if (SELECTION_AMOUNT_PATTERNS.some((re) => re.test(s))) {
    return "amount";
  }
  const rmbMatch = s.match(SELECTION_RMB_UPPER_RE);
  if (rmbMatch && /[壹贰叁肆伍陆柒捌玖]/.test(rmbMatch[1])) {
    return "amount";
  }
  return null;
}
