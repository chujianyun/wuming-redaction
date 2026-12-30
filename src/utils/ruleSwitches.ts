// Switch list for the rule bar. `ruleAllows` and `normalizeRules` mirror `RuleConfig` in
// `src-tauri/src/domain.rs`.

import type { EntityCategory, RuleConfig, RuleKey } from "../types";

export interface RuleItem {
  key: RuleKey;
  label: string;
  hint: string;
}

export interface RuleGroup {
  id: string;
  label: string;
  items: RuleItem[];
}

/** Single items sit directly in the bar; groups open a menu. */
export const RULE_BAR: Array<RuleItem | RuleGroup> = [
  { key: "person", label: "人名", hint: "词库中的人名 + 本地模型识别" },
  {
    id: "org",
    label: "单位",
    items: [
      { key: "org", label: "词库与模型单位", hint: "词库中的单位 + 本地模型识别" },
      {
        key: "regionMergeOrgSuffix",
        label: "党政与公共机构",
        hint: "党委/政府/人大/政协/司法/群团整词识别",
      },
      {
        key: "orgGeneral",
        label: "企业与常见机构",
        hint: "公司/分公司/医院/报社/高校/银行等",
      },
    ],
  },
  {
    id: "contact",
    label: "证件联系",
    items: [
      { key: "phone", label: "手机号 / 固话", hint: "11 位、带分隔符、区号座机" },
      { key: "idCard", label: "身份证号", hint: "18 位 + 15 位老证" },
      { key: "passport", label: "护照 / 通行证", hint: "护照、港澳/台胞证" },
      { key: "bankCard", label: "银行卡 / 对公账号", hint: "16–19 位 + 标签对公号" },
      { key: "creditCode", label: "统一信用代码", hint: "18 位" },
      { key: "email", label: "邮箱", hint: "name@example.com" },
      { key: "licensePlate", label: "车牌号", hint: "蓝牌 / 新能源" },
      { key: "socialAccount", label: "账号与昵称", hint: "微信/抖音/登录名" },
    ],
  },
  { key: "amount", label: "金额", hint: "合同价、预算、大写金额" },
  { key: "docNo", label: "文号", hint: "公文发文字号，如 明政发〔2026〕12号" },
  {
    id: "date",
    label: "日期",
    items: [
      { key: "dateYear", label: "年", hint: "日期和文号中的年份" },
      { key: "dateMonth", label: "月", hint: "年月、完整日期中的月份" },
      { key: "dateDay", label: "日", hint: "完整日期、月日中的日期" },
    ],
  },
  {
    id: "region",
    label: "地域",
    items: [
      { key: "regionAdmin", label: "省市县区", hint: "全国标准区划 + 新设市县/新区" },
      { key: "regionTown", label: "乡镇街道", hint: "镇/乡/民族乡/街道/苏木" },
      { key: "regionAddress", label: "详细地址与小区", hint: "道路门牌 + 小区/花园/大厦" },
    ],
  },
  {
    id: "tech",
    label: "网址技术",
    items: [
      { key: "url", label: "网址链接", hint: "https:// / www." },
      { key: "domain", label: "域名", hint: "公网裸域 / .corp" },
      { key: "ip", label: "内网 IP / IPv6", hint: "192.168.x.x / IPv6" },
      { key: "publicIp", label: "公网 IPv4", hint: "按需开启，排除版本号" },
      { key: "secret", label: "密钥与凭证", hint: "云 AK / JWT / PEM / DB / Webhook" },
    ],
  },
];

const CATEGORY_RULE: Partial<Record<EntityCategory, RuleKey>> = {
  person: "person",
  org: "org",
  phone: "phone",
  id_card: "idCard",
  bank_card: "bankCard",
  credit_code: "creditCode",
  email: "email",
  license_plate: "licensePlate",
  account: "socialAccount",
  amount: "amount",
  doc_no: "docNo",
  secret: "secret",
  ip: "ip",
  domain: "domain",
  url: "url",
};

/** Projects, addresses and custom terms have no switch of their own, so they are always on. */
export function ruleAllows(rules: RuleConfig, category: EntityCategory): boolean {
  if (category === "date") return anyDate(rules);
  if (category === "region") return anyRegion(rules);
  if (category === "id_card") return rules.idCard || rules.passport;
  if (category === "ip") return rules.ip || rules.publicIp;
  const key = CATEGORY_RULE[category];
  return key === undefined || rules[key];
}

/** The switch that turns off dictionary terms of this kind: only people and organisations have one. */
export function dictSwitch(category: EntityCategory): "person" | "org" | null {
  return category === "person" || category === "org" ? category : null;
}

export function anyContact(rules: RuleConfig): boolean {
  return (
    rules.phone ||
    rules.idCard ||
    rules.passport ||
    rules.bankCard ||
    rules.creditCode ||
    rules.email ||
    rules.licensePlate ||
    rules.socialAccount
  );
}

export function anyDate(rules: RuleConfig): boolean {
  return rules.dateYear || rules.dateMonth || rules.dateDay;
}

export function anyRegion(rules: RuleConfig): boolean {
  return rules.regionAdmin || rules.regionTown;
}

/** Flattened list of all 25 fine-grained rule items in display order. */
export const ALL_RULE_ITEMS: ReadonlyArray<RuleItem> = RULE_BAR.flatMap((entry) =>
  "items" in entry ? entry.items : [entry]
);

export interface RuleBarSummary {
  enabledCount: number;
  totalCount: number;
  disabledItems: RuleItem[];
  disabledLabels: string[];
  /** Concise single-line summary shown beside the rule toggle button. */
  summaryText: string;
  /** Full non-truncated tooltip listing every disabled rule item. */
  tooltipText: string;
}

export function summarizeRuleConfig(rules: RuleConfig): RuleBarSummary {
  const totalCount = ALL_RULE_ITEMS.length;
  const disabledItems = ALL_RULE_ITEMS.filter((item) => !rules[item.key]);
  const enabledCount = totalCount - disabledItems.length;
  const disabledLabels = disabledItems.map((item) => item.label);
  const summaryText =
    disabledLabels.length === 0 ? "全部已开启" : `已关：${disabledLabels.join("、")}`;
  const tooltipText =
    disabledLabels.length === 0
      ? `全部 ${totalCount} 项脱敏规则均已开启`
      : `当前已关闭 ${disabledLabels.length} 项：${disabledLabels.join("、")}`;
  return {
    enabledCount,
    totalCount,
    disabledItems,
    disabledLabels,
    summaryText,
    tooltipText,
  };
}

export const RULE_BAR_EXPANDED_STORAGE_KEY = "wuming_redaction_rule_bar_expanded_v1";

export function readRuleBarExpanded(
  storage?: Pick<Storage, "getItem"> | null
): boolean {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
        ? window.localStorage
        : null;
    if (!store) return false;
    const raw = store.getItem(RULE_BAR_EXPANDED_STORAGE_KEY);
    return raw === "1" || raw === "true";
  } catch {
    return false;
  }
}

export function writeRuleBarExpanded(
  expanded: boolean,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
        ? window.localStorage
        : null;
    if (!store) return;
    store.setItem(RULE_BAR_EXPANDED_STORAGE_KEY, expanded ? "1" : "0");
  } catch {
    // Ignore storage unavailability (private browsing / restricted storage).
  }
}

export const DEFAULT_RULE_CONFIG: RuleConfig = {
  person: true,
  org: true,
  orgGeneral: true,
  phone: true,
  idCard: true,
  passport: true,
  bankCard: true,
  creditCode: true,
  email: true,
  licensePlate: true,
  socialAccount: true,
  amount: true,
  docNo: true,
  dateYear: true,
  dateMonth: true,
  dateDay: true,
  regionAdmin: true,
  regionTown: true,
  regionAddress: true,
  secret: true,
  ip: true,
  publicIp: false,
  domain: true,
  url: true,
  sharedMapping: true,
  placeholderStyle: "hex",
  keepAmountUnit: true,
  keepEntitySuffix: true,
  regionMergeAdjacent: true,
  regionMergeOrgSuffix: true,
  redactionMode: "placeholder",
  amountProportionalScale: false,
  amountScaleCustomFactor: null,
  amountScaleSeedOffset: 0,
  linkAliasTokens: true,
};

/** Switches saved up to v0.3.4/v0.3.16 covered several kinds at once; each kind inherits its old switch. */
interface LegacyRules {
  orgPerson?: boolean;
  contact?: boolean;
  date?: boolean;
  dateYearMonth?: boolean;
  dateFull?: boolean;
  region?: boolean;
  tech?: boolean;
}

export function normalizeRules(raw: Partial<RuleConfig> & LegacyRules = {}): RuleConfig {
  const redactionMode =
    raw.redactionMode === "synthetic" || raw.redactionMode === "mask"
      ? raw.redactionMode
      : "placeholder";
  const org = raw.org ?? raw.orgPerson ?? true;
  const regionAdmin = raw.regionAdmin ?? raw.region ?? true;
  const regionTown = raw.regionTown ?? raw.region ?? true;
  const regionAddress =
    raw.regionAddress ??
    (raw.regionAdmin !== undefined || raw.regionTown !== undefined
      ? regionAdmin || regionTown
      : (raw.region ?? true));
  return {
    person: raw.person ?? raw.orgPerson ?? true,
    org,
    orgGeneral: raw.orgGeneral ?? org,
    phone: raw.phone ?? raw.contact ?? true,
    idCard: raw.idCard ?? raw.contact ?? true,
    passport: raw.passport ?? raw.contact ?? true,
    bankCard: raw.bankCard ?? raw.contact ?? true,
    creditCode: raw.creditCode ?? raw.contact ?? true,
    email: raw.email ?? raw.contact ?? true,
    licensePlate: raw.licensePlate ?? raw.contact ?? true,
    socialAccount: raw.socialAccount ?? raw.contact ?? true,
    amount: raw.amount ?? true,
    docNo: raw.docNo ?? raw.amount ?? true,
    dateYear: raw.dateYear ?? raw.date ?? true,
    dateMonth: raw.dateMonth ?? raw.dateYearMonth ?? raw.dateFull ?? raw.date ?? true,
    dateDay: raw.dateDay ?? raw.dateFull ?? raw.date ?? true,
    regionAdmin,
    regionTown,
    regionAddress,
    secret: raw.secret ?? raw.tech ?? true,
    ip: raw.ip ?? raw.tech ?? true,
    publicIp: raw.publicIp ?? false,
    domain: raw.domain ?? raw.tech ?? true,
    url: raw.url ?? raw.domain ?? raw.tech ?? true,
    sharedMapping: raw.sharedMapping ?? true,
    placeholderStyle: raw.placeholderStyle === "lenticular" ? "lenticular" : "hex",
    keepAmountUnit: raw.keepAmountUnit ?? true,
    keepEntitySuffix: raw.keepEntitySuffix ?? true,
    regionMergeAdjacent: raw.regionMergeAdjacent ?? true,
    regionMergeOrgSuffix: raw.regionMergeOrgSuffix ?? org,
    redactionMode,
    amountProportionalScale: raw.amountProportionalScale ?? false,
    amountScaleCustomFactor:
      typeof raw.amountScaleCustomFactor === "number" &&
      Number.isInteger(raw.amountScaleCustomFactor) &&
      raw.amountScaleCustomFactor >= 100 &&
      raw.amountScaleCustomFactor <= 10_000_000 &&
      raw.amountScaleCustomFactor !== 10_000
        ? raw.amountScaleCustomFactor
        : null,
    amountScaleSeedOffset:
      typeof raw.amountScaleSeedOffset === "number" &&
      Number.isInteger(raw.amountScaleSeedOffset) &&
      raw.amountScaleSeedOffset >= 0
        ? raw.amountScaleSeedOffset >>> 0
        : 0,
    linkAliasTokens: raw.linkAliasTokens ?? true,
  };
}
