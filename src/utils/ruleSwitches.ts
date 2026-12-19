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
  { key: "org", label: "单位", hint: "词库中的单位 + 本地模型识别" },
  {
    id: "contact",
    label: "证件联系",
    items: [
      { key: "phone", label: "手机号", hint: "11 位" },
      { key: "idCard", label: "身份证号", hint: "18 位" },
      { key: "bankCard", label: "银行卡号", hint: "16–19 位" },
      { key: "creditCode", label: "统一信用代码", hint: "18 位" },
      { key: "email", label: "邮箱", hint: "name@example.com" },
      { key: "licensePlate", label: "车牌号", hint: "蓝牌 / 新能源" },
      { key: "socialAccount", label: "账号与昵称", hint: "微信/抖音/登录名" },
    ],
  },
  { key: "amount", label: "金额", hint: "合同价、预算、大写金额" },
  { key: "docNo", label: "文号", hint: "公文发文字号，如 浙政发〔2024〕12号" },
  {
    id: "date",
    label: "日期",
    items: [
      { key: "dateYear", label: "年份", hint: "2025年、二〇二六年" },
      { key: "dateYearMonth", label: "年月", hint: "2021年9月、2026-12" },
      { key: "dateFull", label: "年月日 / 月日", hint: "2026年12月14日、3月15日" },
    ],
  },
  {
    id: "region",
    label: "地域",
    items: [
      { key: "regionAdmin", label: "省市县区", hint: "全国标准区划 + 新设市县/新区" },
      { key: "regionTown", label: "乡镇街道", hint: "镇/乡/民族乡/街道/苏木" },
    ],
  },
  {
    id: "tech",
    label: "网址技术",
    items: [
      { key: "url", label: "网址链接", hint: "https:// / www." },
      { key: "domain", label: "域名", hint: "公网裸域 / .corp" },
      { key: "ip", label: "内网 IP", hint: "192.168.x.x" },
      { key: "secret", label: "密钥", hint: "API Key" },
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
    rules.bankCard ||
    rules.creditCode ||
    rules.email ||
    rules.licensePlate ||
    rules.socialAccount
  );
}

export function anyDate(rules: RuleConfig): boolean {
  return rules.dateYear || rules.dateYearMonth || rules.dateFull;
}

export function anyRegion(rules: RuleConfig): boolean {
  return rules.regionAdmin || rules.regionTown;
}

export const DEFAULT_RULE_CONFIG: RuleConfig = {
  person: true,
  org: true,
  phone: true,
  idCard: true,
  bankCard: true,
  creditCode: true,
  email: true,
  licensePlate: true,
  socialAccount: true,
  amount: true,
  docNo: true,
  dateYear: true,
  dateYearMonth: true,
  dateFull: true,
  regionAdmin: true,
  regionTown: true,
  secret: true,
  ip: true,
  domain: true,
  url: true,
  sharedMapping: true,
  placeholderStyle: "hex",
  keepAmountUnit: true,
  regionMergeAdjacent: true,
};

/** Switches saved up to v0.3.4/v0.3.16 covered several kinds at once; each kind inherits its old switch. */
interface LegacyRules {
  orgPerson?: boolean;
  contact?: boolean;
  date?: boolean;
  region?: boolean;
  tech?: boolean;
}

export function normalizeRules(raw: Partial<RuleConfig> & LegacyRules = {}): RuleConfig {
  return {
    person: raw.person ?? raw.orgPerson ?? true,
    org: raw.org ?? raw.orgPerson ?? true,
    phone: raw.phone ?? raw.contact ?? true,
    idCard: raw.idCard ?? raw.contact ?? true,
    bankCard: raw.bankCard ?? raw.contact ?? true,
    creditCode: raw.creditCode ?? raw.contact ?? true,
    email: raw.email ?? raw.contact ?? true,
    licensePlate: raw.licensePlate ?? raw.contact ?? true,
    socialAccount: raw.socialAccount ?? raw.contact ?? true,
    amount: raw.amount ?? true,
    docNo: raw.docNo ?? raw.amount ?? true,
    dateYear: raw.dateYear ?? raw.date ?? true,
    dateYearMonth: raw.dateYearMonth ?? raw.date ?? true,
    dateFull: raw.dateFull ?? raw.date ?? true,
    regionAdmin: raw.regionAdmin ?? raw.region ?? true,
    regionTown: raw.regionTown ?? raw.region ?? true,
    secret: raw.secret ?? raw.tech ?? true,
    ip: raw.ip ?? raw.tech ?? true,
    domain: raw.domain ?? raw.tech ?? true,
    url: raw.url ?? raw.domain ?? raw.tech ?? true,
    sharedMapping: raw.sharedMapping ?? true,
    placeholderStyle: raw.placeholderStyle === "lenticular" ? "lenticular" : "hex",
    keepAmountUnit: raw.keepAmountUnit ?? true,
    regionMergeAdjacent: raw.regionMergeAdjacent ?? true,
  };
}
