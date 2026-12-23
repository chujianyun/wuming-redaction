// Offline reversible synthetic replacement, irreversible masking, and proportional amount scaling.
// Mirrors `src-tauri/src/redactor/synthetic.rs`.

import type { EntityCategory } from "../types";
import { extractKeptEntitySuffix } from "./entitySuffix";

const PERSON_POOL = [
  "林致远", "沈知微", "顾明川", "周砚清", "许景行", "陆承泽", "苏念安", "程书瑶",
  "秦朗之", "何思源", "宋清和", "唐叙白", "江鹤鸣", "谢婉宁", "韩沐风", "傅临川",
  "梁晏如", "叶归舟", "方知节", "曹景曜", "彭清漪", "魏长风", "陶安澜", "姜云起",
  "孟令仪", "严修远", "段舒怀", "邵启明", "董文清", "任星河", "袁景山", "施明德",
  "卢青松", "夏承安", "钟疏桐", "邱慕白", "邹清晏", "熊景和", "薛知行", "雷鸣远",
];

const ASCII_PERSON_POOL = [
  "Alex Lin", "Claire Shen", "David Gu", "Hannah Zhou", "Kevin Xu",
  "Maya Lu", "Nathan Su", "Rachel Cheng", "Simon Qin", "Vivian He",
];

const ORG_BASE_POOL = [
  "启明智联", "远景华创", "瀚海数科", "澄观信安", "锦程云帆", "星耀智造",
  "朗润新能", "博雅慧通", "睿行精工", "天工智汇", "青岚光电", "恒远物联",
  "明德资管", "盛华新材", "景行软件", "清源环保", "融通数智", "嘉禾生物",
  "泰和精密", "宏图测绘", "领航科工", "聚力装备", "卓远咨询", "信达传感",
];

const ORG_SUFFIXES = [
  "股份有限公司", "有限责任公司", "集团有限公司", "科技有限公司",
  "信息科技有限公司", "工程技术有限公司", "设备有限公司", "咨询有限公司",
  "电力工程局", "工程局", "研究院", "设计院", "研究所", "委员会",
  "集团公司", "有限公司", "集团", "银行", "事务所", "中心", "医院", "大学", "学院", "公司",
];

const PROJECT_POOL = [
  "青岚一期工程", "云帆智算项目", "晨曦平台计划", "启航数智工程",
  "星海二期项目", "明湖枢纽工程", "朗月升级计划", "景行示范项目",
];

const REGION_POOL = [
  "清河市", "明湖区", "云溪县", "青松镇", "松林街道", "南山新区",
  "东湖市", "白鹭区", "翠竹县", "兰溪镇", "锦绣街道", "北辰新区",
];

const ADDRESS_POOL = [
  "青松路101号", "明湖大道208号", "云溪街88号", "晨光路56号",
  "星海北路312号", "翠竹南街19号", "兰溪路420号", "锦绣大道66号",
];

const SAFE_SCALE_FACTORS = [
  0.37, 0.43, 0.57, 0.63, 0.67, 0.73, 0.77,
  1.27, 1.33, 1.37, 1.43, 1.63, 1.73, 1.87, 2.13, 2.37,
];

export function hashStringsToSeed(items: string[]): number {
  let h = 2166136261 >>> 0;
  for (const s of items) {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= 0xff;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function chooseScaleFactor(seed: number): number {
  return SAFE_SCALE_FACTORS[Math.abs(seed) % SAFE_SCALE_FACTORS.length];
}

export function formatAliasSuffix(aliasSlot: number): string {
  if (aliasSlot <= 0) return "";
  let n = aliasSlot;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(97 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function formatWithCommas(intStr: string): string {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function scaleAmountText(orig: string, factor: number): string | null {
  const m = /\d+(?:,\d{3})*(?:\.\d+)?/.exec(orig);
  if (!m) return null;
  const numStr = m[0];
  const hadCommas = numStr.includes(",");
  const clean = numStr.replace(/,/g, "");
  const dotIdx = clean.indexOf(".");
  const origDecimals = dotIdx >= 0 ? clean.length - dotIdx - 1 : 0;
  const val = Number(clean);
  if (!Number.isFinite(val)) return null;
  const precision = origDecimals > 0 ? Math.min(origDecimals, 4) : 2;
  const pow = 10 ** precision;
  const rounded = Math.round(val * factor * pow) / pow;
  let formatted = rounded.toFixed(precision);
  if (origDecimals === 0 && formatted.includes(".")) {
    formatted = formatted.replace(/\.?0+$/, "");
  }
  if (hadCommas) {
    const [ip, fp] = formatted.split(".");
    formatted = fp !== undefined ? `${formatWithCommas(ip)}.${fp}` : formatWithCommas(ip);
  }
  return `${orig.slice(0, m.index)}${formatted}${orig.slice(m.index + numStr.length)}`;
}

function shiftCalendarDate(year: number, month: number, day: number, deltaDays: number): [number, number, number] {
  const dt = new Date(Date.UTC(year, Math.max(0, month - 1), day));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
}

function shiftSyntheticDate(orig: string, deltaDays: number): string | null {
  let m = /^(\d{4})年(\d{1,2})月(\d{1,2})([日号])$/.exec(orig);
  if (m) {
    const [ny, nm, nd] = shiftCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]), deltaDays);
    const ms = m[2].length === 2 ? String(nm).padStart(2, "0") : String(nm);
    const ds = m[3].length === 2 ? String(nd).padStart(2, "0") : String(nd);
    return `${ny}年${ms}月${ds}${m[4]}`;
  }
  m = /^(\d{4})([-/.])(\d{1,2})([-/.])(\d{1,2})$/.exec(orig);
  if (m) {
    const [ny, nm, nd] = shiftCalendarDate(Number(m[1]), Number(m[3]), Number(m[5]), deltaDays);
    const ms = m[3].length === 2 ? String(nm).padStart(2, "0") : String(nm);
    const ds = m[5].length === 2 ? String(nd).padStart(2, "0") : String(nd);
    return `${ny}${m[2]}${ms}${m[4]}${ds}`;
  }
  m = /^(\d{4})年(\d{1,2})月$/.exec(orig);
  if (m) {
    const [ny, nm] = shiftCalendarDate(Number(m[1]), Number(m[2]), 15, 31);
    const ms = m[2].length === 2 ? String(nm).padStart(2, "0") : String(nm);
    return `${ny}年${ms}月`;
  }
  m = /^(\d{4})([-/.])(\d{1,2})$/.exec(orig);
  if (m) {
    const [ny, nm] = shiftCalendarDate(Number(m[1]), Number(m[3]), 15, 31);
    const ms = m[3].length === 2 ? String(nm).padStart(2, "0") : String(nm);
    return `${ny}${m[2]}${ms}`;
  }
  m = /^(\d{4})年$/.exec(orig);
  if (m) {
    return `${Number(m[1]) + 1}年`;
  }
  return null;
}

function detectOrgSuffix(orig: string): string {
  for (const suf of ORG_SUFFIXES) {
    if (orig.endsWith(suf)) return suf;
  }
  return "";
}

export class SyntheticGenerator {
  private seed: number;
  private dateOffsetDays: number;
  private counters = new Map<EntityCategory, number>();
  private groupOrgBase = new Map<number, string>();
  private groupPersonBase = new Map<number, string>();
  private usedTokens = new Set<string>();
  private corpusHaystack: string;

  constructor(seed: number, corpusHaystack: string) {
    this.seed = seed >>> 0;
    this.dateOffsetDays = 11 + (this.seed % 17);
    this.corpusHaystack = corpusHaystack;
  }

  markUsed(token: string) {
    this.usedTokens.add(token);
  }

  private isSafeCandidate(candidate: string): boolean {
    return (
      candidate.length > 0 &&
      !this.usedTokens.has(candidate) &&
      !this.corpusHaystack.includes(candidate)
    );
  }

  private nextCounter(category: EntityCategory): number {
    const next = (this.counters.get(category) ?? 0) + 1;
    this.counters.set(category, next);
    return next;
  }

  private pickOrgBase(groupId?: number): string {
    if (groupId !== undefined && this.groupOrgBase.has(groupId)) {
      return this.groupOrgBase.get(groupId)!;
    }
    const start = this.seed % ORG_BASE_POOL.length;
    const n = this.nextCounter("org");
    let chosen = "";
    const usedBases = new Set(this.groupOrgBase.values());
    for (let i = 0; i < ORG_BASE_POOL.length; i++) {
      const cand = ORG_BASE_POOL[(start + n - 1 + i) % ORG_BASE_POOL.length];
      if (!this.corpusHaystack.includes(cand) && !usedBases.has(cand)) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) chosen = `示例企业${String(n).padStart(2, "0")}`;
    if (groupId !== undefined) this.groupOrgBase.set(groupId, chosen);
    return chosen;
  }

  private pickPersonBase(orig: string, groupId?: number): string {
    if (groupId !== undefined && this.groupPersonBase.has(groupId)) {
      return this.groupPersonBase.get(groupId)!;
    }
    const isAscii = /^[\x00-\x7f]+$/.test(orig);
    const pool = isAscii ? ASCII_PERSON_POOL : PERSON_POOL;
    const start = this.seed % pool.length;
    const n = this.nextCounter("person");
    let chosen = "";
    for (let i = 0; i < pool.length; i++) {
      const cand = pool[(start + n - 1 + i) % pool.length];
      if (this.isSafeCandidate(cand)) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) chosen = isAscii ? `User ${String(n).padStart(2, "0")}` : `林某${String(n).padStart(2, "0")}`;
    if (groupId !== undefined) this.groupPersonBase.set(groupId, chosen);
    return chosen;
  }

  generate(orig: string, category: EntityCategory, aliasGroupId?: number, aliasSlot = 0): string {
    let candidate = "";
    switch (category) {
      case "person": {
        const base = this.pickPersonBase(orig, aliasGroupId);
        if (aliasSlot > 0 && !/^[\x00-\x7f]+$/.test(orig)) {
          const surname = base.slice(0, 1);
          if (orig.endsWith("总")) candidate = `${surname}总`;
          else if (orig.endsWith("经理")) candidate = `${surname}经理`;
          else if (orig.endsWith("主任")) candidate = `${surname}主任`;
          else if (orig.endsWith("先生")) candidate = `${surname}先生`;
          else if (orig.endsWith("女士")) candidate = `${surname}女士`;
          else candidate = base.slice(1) || `${base}(${aliasSlot})`;
        } else {
          candidate = base;
        }
        break;
      }
      case "org": {
        const base = this.pickOrgBase(aliasGroupId);
        const suf = detectOrgSuffix(orig);
        if (aliasSlot > 0) {
          if (suf) candidate = `${base}${suf}`;
          else if (Array.from(orig).length <= 2) candidate = Array.from(base).slice(0, 2).join("");
          else candidate = base;
        } else {
          candidate = suf ? `${base}${suf}` : `${base}公司`;
        }
        break;
      }
      case "project": {
        const n = this.nextCounter(category);
        const base = PROJECT_POOL[(this.seed + n - 1) % PROJECT_POOL.length];
        candidate = aliasSlot > 0 ? Array.from(base).slice(0, 4).join("") : base;
        break;
      }
      case "phone": {
        const n = this.nextCounter(category);
        if (orig.startsWith("400") || orig.startsWith("800")) candidate = `400-000-${1000 + n}`;
        else if (orig.startsWith("0") || orig.startsWith("(") || orig.startsWith("（")) candidate = `010-5550${1000 + n}`;
        else if (orig.includes("-")) candidate = `139-0013-${9000 + n}`;
        else if (orig.includes(" ")) candidate = `139 0013 ${9000 + n}`;
        else candidate = `1390013${9000 + n}`;
        break;
      }
      case "id_card": {
        const n = this.nextCounter(category);
        const up = orig.toUpperCase();
        if (/^[EGHM]/.test(up)) candidate = `${up[0]}0000${1000 + n}`;
        else if (orig.length === 15) candidate = `110101900101${100 + n}`;
        else candidate = `11010119900101${100 + n}X`;
        break;
      }
      case "bank_card": {
        const n = this.nextCounter(category);
        candidate = `622200000000${1000 + n}`;
        break;
      }
      case "credit_code": {
        const n = this.nextCounter(category);
        candidate = `91310000MA00${1000 + n}0A`;
        break;
      }
      case "email": {
        const n = this.nextCounter(category);
        candidate = `demo${String(n).padStart(2, "0")}@example.test`;
        break;
      }
      case "date": {
        const shifted = shiftSyntheticDate(orig, this.dateOffsetDays);
        if (shifted) candidate = shifted;
        else {
          const n = this.nextCounter(category);
          candidate = `2026年09月${String(((n - 1) % 28) + 1).padStart(2, "0")}日`;
        }
        break;
      }
      case "region": {
        const n = this.nextCounter(category);
        candidate = REGION_POOL[(this.seed + n - 1) % REGION_POOL.length];
        break;
      }
      case "address": {
        const n = this.nextCounter(category);
        candidate = ADDRESS_POOL[(this.seed + n - 1) % ADDRESS_POOL.length];
        break;
      }
      case "license_plate": {
        const n = this.nextCounter(category);
        candidate = Array.from(orig).length >= 8 ? `京AD${String(n).padStart(5, "0")}` : `京A${String(n).padStart(5, "0")}`;
        break;
      }
      case "account": {
        const n = this.nextCounter(category);
        candidate = `demo_user_${String(n).padStart(2, "0")}`;
        break;
      }
      case "amount": {
        const factor = chooseScaleFactor(this.seed);
        candidate = scaleAmountText(orig, factor) ?? `示例金额${String(this.nextCounter(category)).padStart(2, "0")}`;
        break;
      }
      case "doc_no": {
        const n = this.nextCounter(category);
        candidate = `示政发〔2026〕${100 + n}号`;
        break;
      }
      case "secret": {
        const n = this.nextCounter(category);
        candidate = `SYN_REDACTED_KEY_${String(n).padStart(4, "0")}`;
        break;
      }
      case "ip": {
        const n = this.nextCounter(category);
        candidate = orig.includes(":") ? `2001:db8::${(10 + n).toString(16)}` : `198.51.100.${10 + (n % 200)}`;
        break;
      }
      case "domain": {
        const n = this.nextCounter(category);
        candidate = `demo-${String(n).padStart(2, "0")}.example.test`;
        break;
      }
      case "url": {
        const n = this.nextCounter(category);
        candidate = `https://demo-${String(n).padStart(2, "0")}.example.test/ref`;
        break;
      }
      default: {
        const n = this.nextCounter(category);
        candidate = `示例专词${String(n).padStart(2, "0")}`;
        break;
      }
    }

    let finalToken = candidate;
    if (!this.isSafeCandidate(finalToken)) {
      for (let i = 2; i <= 999; i++) {
        const alt = `${finalToken}-${i}`;
        if (this.isSafeCandidate(alt)) {
          finalToken = alt;
          break;
        }
      }
    }
    this.usedTokens.add(finalToken);
    return finalToken;
  }
}

export function maskEntity(orig: string, category: EntityCategory): string {
  const chars = Array.from(orig);
  const len = chars.length;
  switch (category) {
    case "person":
      if (len <= 1) return "*";
      if (len === 2) return `${chars[0]}*`;
      if (len === 3) return `${chars[0]}*${chars[2]}`;
      return `${chars[0]}${chars[1]}*${chars[len - 1]}`;
    case "org":
      if (len >= 6) return `${chars.slice(0, 2).join("")}****${chars.slice(-2).join("")}`;
      if (len >= 3) return `${chars[0]}***${chars[len - 1]}`;
      return "****";
    case "phone": {
      const digits = orig.replace(/\D/g, "");
      if (digits.length === 11 && digits.startsWith("1")) {
        return `${digits.slice(0, 3)}****${digits.slice(7)}`;
      }
      const dash = orig.indexOf("-");
      if (dash > 0) {
        const rest = orig.slice(dash + 1);
        return rest.length > 4 ? `${orig.slice(0, dash)}-****${rest.slice(-4)}` : `${orig.slice(0, dash)}-****`;
      }
      return len >= 7 ? `${chars.slice(0, 3).join("")}****${chars.slice(-4).join("")}` : "****";
    }
    case "id_card":
      if (len >= 15) return `${chars.slice(0, 6).join("")}********${chars.slice(-4).join("")}`;
      if (len >= 6) return `${chars.slice(0, 2).join("")}****${chars.slice(-3).join("")}`;
      return "******";
    case "bank_card":
      return len >= 10 ? `${chars.slice(0, 4).join("")} **** **** ${chars.slice(-4).join("")}` : "**** ****";
    case "credit_code":
      return len >= 10 ? `${chars.slice(0, 4).join("")}**********${chars.slice(-4).join("")}` : "**********";
    case "email": {
      const at = orig.indexOf("@");
      return at > 0 ? `${orig[0]}***${orig.slice(at)}` : "***@***";
    }
    case "amount":
      return "****";
    case "date":
      if (/^\d{4}年\d{1,2}月\d{1,2}[日号]$/.test(orig)) return `${orig.slice(0, 4)}年**月**日`;
      if (/^\d{4}年\d{1,2}月$/.test(orig)) return `${orig.slice(0, 4)}年**月`;
      if (/^\d{4}年$/.test(orig)) return "****年";
      if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(orig)) return `${orig.slice(0, 4)}-**-**`;
      return "****";
    case "ip":
      if (orig.includes(":")) return `${orig.split(":")[0] || "****"}:****::****`;
      return orig.split(".").length === 4 ? `${orig.split(".")[0]}.${orig.split(".")[1]}.*.*` : "*.*.*.*";
    case "secret":
      if (orig.includes("BEGIN ")) return "[REDACTED PRIVATE KEY]";
      return len >= 8 ? `${chars.slice(0, 4).join("")}********` : "********";
    case "license_plate":
      return len >= 6 ? `${chars.slice(0, 2).join("")}****${chars[len - 1]}` : "******";
    case "address": {
      const kept = extractKeptEntitySuffix(orig, "address");
      return kept ? `****${kept}` : "******";
    }
    default:
      return len >= 4 ? `${chars[0]}****${chars[len - 1]}` : "****";
  }
}
