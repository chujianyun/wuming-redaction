// 1:1 TypeScript mirror of `src-tauri/src/redactor/law_titles.rs` (Feedback #147).
// Protects statutory law & regulation titles from false redaction while allowing real
// regions and entities inside local/internal documents to redact normally.

import type { EntityCategory } from "../types";

export const COUNTRY_PREFIX = "中华人民共和国";
const LAW_MAX_CHARS = 28;

const RULE_TITLE_SUFFIXES = [
  "实施条例",
  "实施细则",
  "实施办法",
  "暂行条例",
  "暂行规定",
  "暂行办法",
  "管理办法",
  "管理条例",
  "管理规定",
  "工作条例",
  "工作规则",
  "监督管理办法",
  "修正案",
  "条例",
  "办法",
  "规定",
  "规则",
  "细则",
  "准则",
  "决定",
  "指引",
  "通则",
  "规程",
  "规范",
  "解释",
  "纲要",
  "章程",
  "公约",
  "协定",
];

const NOT_A_LAW_TAILS = [
  "办法", "方法", "做法", "用法", "看法", "说法", "想法", "手法", "算法", "书法", "执法",
  "司法", "守法", "违法", "合法", "非法", "依法", "立法", "普法", "枉法", "文法", "章法",
];

const AFTER_LAW_WORD_CHARS = "务定人律院规治制官学庭警典医";

const NATIONAL_PLACE_LAWS = [
  "香港特别行政区基本法",
  "澳门特别行政区基本法",
  "香港特别行政区维护国家安全法",
  "海南自由贸易港法",
];

const GENERIC_LAW_ORG_KINDS = new Set([
  "农村商业银行",
  "城市商业银行",
  "农村合作银行",
  "政策性银行",
  "商业银行",
  "村镇银行",
  "外资银行",
  "中国人民银行",
  "人民银行",
  "合伙企业",
  "有限责任公司",
  "股份有限公司",
  "股份公司",
  "村民委员会",
  "居民委员会",
  "证券公司",
  "保险公司",
  "信托公司",
  "基金公司",
]);

const NOT_IN_NATIONAL_LAW = [
  "有限公司", "有限责任公司", "股份公司", "集团", "认为", "违反", "根据", "依据", "按照",
  "依照", "的",
];

interface LawTitleSpan {
  start: number;
  end: number;
  national: boolean;
}

const QUOTED_TITLE_RE = /《([^《》\r\n]{2,60}?)(?:[（(][^（()）《》\r\n]*[）)])?》/g;

function namesALaw(title: string): boolean {
  return title.endsWith("法") && !NOT_A_LAW_TAILS.some((w) => title.endsWith(w));
}

function lawEndsBefore(rest: string): boolean {
  const ch = rest.charAt(0);
  return !ch || !AFTER_LAW_WORD_CHARS.includes(ch);
}

function isProseOrCompanyTitle(run: string): boolean {
  return NOT_IN_NATIONAL_LAW.some((w) => run.includes(w));
}

function isGenericLawOrgFragment(name: string): boolean {
  const trimmed = name.startsWith("国") ? name.slice(1) : name;
  return GENERIC_LAW_ORG_KINDS.has(name) || GENERIC_LAW_ORG_KINDS.has(trimmed);
}

function collectLawTitles(text: string): LawTitleSpan[] {
  const out: LawTitleSpan[] = [];
  for (const m of text.matchAll(QUOTED_TITLE_RE)) {
    const title = m[1];
    const isLaw = namesALaw(title);
    const isRule = RULE_TITLE_SUFFIXES.some((w) => title.endsWith(w));
    if (isLaw || isRule) {
      const national =
        (title.startsWith(COUNTRY_PREFIX) && !isProseOrCompanyTitle(title)) ||
        NATIONAL_PLACE_LAWS.includes(title);
      out.push({ start: m.index, end: m.index + m[0].length, national });
    }
  }

  let pos = 0;
  while ((pos = text.indexOf(COUNTRY_PREFIX, pos)) !== -1) {
    const body = pos + COUNTRY_PREFIX.length;
    let end = -1;
    for (let i = 0; i < LAW_MAX_CHARS && body + i < text.length; i += 1) {
      const c = text.charAt(body + i);
      if (!/^[\u4e00-\u9fa5]$/.test(c)) break;
      if (c === "法") {
        const candEnd = body + i + 1;
        if (namesALaw(text.slice(body, candEnd)) && lawEndsBefore(text.slice(candEnd))) {
          end = candEnd;
          break;
        }
      }
    }
    if (end > body && !isProseOrCompanyTitle(text.slice(body, end))) {
      out.push({ start: pos, end, national: true });
    }
    pos += COUNTRY_PREFIX.length;
  }

  for (const law of NATIONAL_PLACE_LAWS) {
    let at = 0;
    while ((at = text.indexOf(law, at)) !== -1) {
      out.push({ start: at, end: at + law.length, national: true });
      at += law.length;
    }
  }

  return out;
}

export class LawTitles {
  private readonly text: string;
  private readonly titles: LawTitleSpan[];

  private constructor(text: string, titles: LawTitleSpan[]) {
    this.text = text;
    this.titles = titles;
  }

  static find(text: string): LawTitles {
    const titles = text.includes("法") || text.includes("《") ? collectLawTitles(text) : [];
    return new LawTitles(text, titles);
  }

  covers(start: number, end: number, category: EntityCategory): boolean {
    if (start >= end || end > this.text.length) return false;
    if (category === "date") return false;
    const name = this.text.slice(start, end);
    const isOrg = category === "org";

    if (this.titles.some((t) => t.national && start >= t.start && end <= t.end)) {
      return true;
    }

    if (
      isOrg &&
      this.titles.some((t) => start >= t.start && end <= t.end) &&
      isGenericLawOrgFragment(name)
    ) {
      return true;
    }

    if (isOrg && isGenericLawOrgFragment(name)) {
      let rest = this.text.slice(end);
      if (rest.startsWith("组织")) rest = rest.slice(2);
      if (rest.startsWith("法") && lawEndsBefore(rest.slice(1))) {
        return true;
      }
    }

    return false;
  }
}
