import { findDateRanges } from "./dateRules";

export interface DictCategoryOption {
  code: string;
  label: string;
  title?: string;
}

export type SelectionSessionHintKind = "date" | "amount";

/** 划词浮层直达常规高频分类（共 5 项，配合前置「自定义 ▾」与「更多 ▾」共 7 项） */
export const SELECTION_QUICK_CATS: Array<{ code: string; label: string; title: string }> = [
  { code: "企", label: "单位", title: "单位 / 企业" },
  { code: "人", label: "人名", title: "人名" },
  { code: "项", label: "项目", title: "项目 / 产品" },
  { code: "区", label: "地域", title: "地域 / 行政区划" },
  { code: "址", label: "地址", title: "地址" },
];

/** 词库页与弹窗高频常驻分类（共 6 项，「自」置首与划词栏「自定义 ▾」保持全端同序） */
export const QUICK_DICT_CATS: Array<{ code: string; label: string; title: string }> = [
  { code: "自", label: "自定义", title: "自定义脱敏词（含原敏感词/专词）" },
  ...SELECTION_QUICK_CATS,
];

/** 常规固定词库分类（其余 12 项，与 QUICK_DICT_CATS 合计 18 项，在 Windows 下拉一屏完整可见） */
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
];

/** 历史旧分类兼容（旧词库里已有的 => 敏 / => 词 平滑保留显示与编辑，新建统一归入「自」） */
export const LEGACY_COMPAT_DICT_CATS: Array<{ code: string; label: string }> = [
  { code: "敏", label: "敏感词（旧）" },
  { code: "词", label: "专词（旧）" },
];

/** 较少入固定词库的分类（仅用于编辑历史 => 日 / => 金 词条或待确认金额时按需回显兼容） */
export const MORE_RARE_DICT_CATS: Array<{ code: string; label: string }> = [
  { code: "日", label: "日期" },
  { code: "金", label: "金额" },
];

/** 「修改/加入词库」弹窗默认 18 项常规内置分类列表 */
export const ADD_DICT_CAT_OPTIONS: Array<{ code: string; label: string }> = [
  ...QUICK_DICT_CATS.map(({ code, label }) => ({ code, label })),
  ...MORE_REGULAR_DICT_CATS,
];

/** 词库页顶部筛选栏常驻分类（其余 12 个扩展内置分类与自定义标签仅在词条数 > 0 时浮现主行，全量分类始终可在行尾「更多分类 ▾」菜单查看与维护） */
export const DICT_RESIDENT_FILTER_CODES = new Set<string>(
  QUICK_DICT_CATS.map((c) => c.code)
);

const DICT_PLACEHOLDER_MAP: Record<string, { primary: string; batch: string }> = {
  企: {
    primary: "输入单位全称（如：星河智造科技有限公司）",
    batch: "示例：\n青岚电力建设公司\t青岚电力\n明湖市审计局",
  },
  人: {
    primary: "输入姓名（如：张明远）",
    batch: "示例：\n李四\t李总\n王五",
  },
  项: {
    primary: "输入项目或产品名称（如：智慧医疗二期）",
    batch: "示例：\n智慧医疗二期\t医联二期\n数字财政升级项目",
  },
  区: {
    primary: "输入地域或行政区划（如：青松县晨曦镇）",
    batch: "示例：\n青松县晨曦镇\n明湖市翠竹街道",
  },
  址: {
    primary: "输入详细地址（如：青松路 88 号星海小区）",
    batch: "示例：\n明湖路 120 号翠竹花园\n青松南路 88 号附 2 号",
  },
  自: {
    primary: "输入自定义脱敏词或内部代号（如：一州一策）",
    batch: "示例：\n一州一策\n内部代号X",
  },
  敏: {
    primary: "输入自定义敏感词或内部代号",
    batch: "示例：\n内部代号X\n核心报价表",
  },
  域: {
    primary: "输入域名（如：internal.example.cn）",
    batch: "示例：\ninternal.example.cn\ndev.company.com",
  },
  链: {
    primary: "输入完整网址链接（如：https://internal.example.cn/a）",
    batch: "示例：\nhttps://internal.example.cn/report\nhttp://10.0.0.1:8080/login",
  },
  车: {
    primary: "输入车牌号（如：京A·00001）",
    batch: "示例：\n京A·00001\n沪AD12345",
  },
  账: {
    primary: "输入账号或昵称（如：wxid_example）",
    batch: "示例：\nwxid_example\n内部管理员账号",
  },
  文: {
    primary: "输入公文文号（如：明政发〔2026〕12号）",
    batch: "示例：\n明政发〔2026〕12号\n明办字〔2026〕18号",
  },
  密: {
    primary: "输入密钥前缀或密级词",
    batch: "示例：\nsk-example-key\n内部评审材料",
  },
  号: {
    primary: "输入电话号码（如：010-55501234、13800138000）",
    batch: "示例：\n010-55501234\n020-55506789\n13800138000",
  },
  证: {
    primary: "输入身份证号或护照号",
    batch: "示例：\n11010119900101001X\nE12345678",
  },
  卡: {
    primary: "输入银行卡号或对公账号",
    batch: "示例：\n6222021001123456789\n1234567890123456",
  },
  码: {
    primary: "输入 18 位统一社会信用代码",
    batch: "示例：\n91110000100000000X",
  },
  邮: {
    primary: "输入邮箱地址（如：name@example.com）",
    batch: "示例：\nname@example.com\ncontact@company.cn",
  },
  网: {
    primary: "输入 IP 地址（如：10.20.30.40）",
    batch: "示例：\n10.20.30.40\n192.168.1.100",
  },
  词: {
    primary: "输入专有词或其他需脱敏词语",
    batch: "示例：\n星河专班\n某内部简称",
  },
};

export function getDictCategoryPlaceholder(code: string): { primary: string; batch: string } {
  return (
    DICT_PLACEHOLDER_MAP[code] ?? {
      primary: "输入全称或词条内容",
      batch: "示例：\n青岚电力建设公司\t青岚电力\n李四\t李总",
    }
  );
}

const RARE_FIXED_DICT_CAT_CODES = new Set(["日", "金"]);
const LEGACY_COMPAT_DICT_CAT_CODES = new Set(["敏", "词"]);

export function isRareFixedDictCatCode(code: string): boolean {
  return RARE_FIXED_DICT_CAT_CODES.has(code);
}

export function findRareCompatDictCat(
  code: string
): { code: string; label: string } | undefined {
  return MORE_RARE_DICT_CATS.find((c) => c.code === code);
}

export function isLegacyCompatDictCatCode(code: string): boolean {
  return LEGACY_COMPAT_DICT_CAT_CODES.has(code);
}

export function findLegacyCompatDictCat(
  code: string
): { code: string; label: string } | undefined {
  return LEGACY_COMPAT_DICT_CATS.find((c) => c.code === code);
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

const BARE_COMMA_NUMBER_RE = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,4})?$/;
const BARE_DECIMAL_NUMBER_RE = /^\d{1,10}\.\d{1,4}$/;
const BARE_INT_AMOUNT_RE = /^\d{3,10}$/;

/** 裸数字（无“元/万”后缀）是否可能是金额，排除年份、8位紧凑日期及11位以上长号码 */
export function isBareNumberAmountCandidate(term: string): boolean {
  const s = term.trim();
  if (!s) return false;
  if (BARE_COMMA_NUMBER_RE.test(s) || BARE_DECIMAL_NUMBER_RE.test(s)) {
    const val = Number(s.replace(/,/g, ""));
    return Number.isFinite(val) && val > 0;
  }
  if (BARE_INT_AMOUNT_RE.test(s)) {
    const val = Number(s);
    if (!Number.isFinite(val) || val <= 0) return false;
    if (s.length === 4 && val >= 1900 && val <= 2099) return false;
    if (s.length === 8) {
      const y = Number(s.slice(0, 4));
      const m = Number(s.slice(4, 6));
      const d = Number(s.slice(6, 8));
      if (y >= 1900 && y <= 2099 && m >= 1 && m <= 12 && d >= 1 && d <= 31) return false;
    }
    return true;
  }
  return false;
}

/** 划词选中文本的轻量特征检测：仅在整段文本本身是日期或金额（含无“元”裸数字）时返回提示类型 */
export function detectSelectionSessionHint(term: string): SelectionSessionHintKind | null {
  const s = term.trim();
  if (!s) return null;
  const dateRanges = findDateRanges(s, EMPTY_WHITELIST, {
    year: true,
    month: true,
    day: true,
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
  if (isBareNumberAmountCandidate(s)) {
    return "amount";
  }
  return null;
}
