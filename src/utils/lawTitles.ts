// National law names are public knowledge, not entities. 1:1 mirror of `src-tauri/src/redactor/law_titles.rs`.
//
// - `《中华人民共和国…法》` and the same without quotes: nothing but dates is redacted inside.
// - Other titles (`《农村商业银行管理暂行规定》`, `商业银行法第三条`): only a name that is a kind of
//   organisation is kept. `《招商银行内部管理办法》` and `《昆明市城市管理条例》` still give away who and where.

import type { EntityCategory, MatchSource } from "../types";

export const COUNTRY = "中华人民共和国";
const LAW_MAX_CHARS = 24;

const RULE_TITLES = ["条例", "办法", "规定", "规则", "细则", "准则", "决定", "指引"];
/** Words that end in `法` without naming a law. */
const NOT_A_LAW = [
  "办法", "方法", "做法", "用法", "看法", "说法", "想法", "手法", "算法", "书法", "执法", "司法", "守法",
  "违法", "合法", "非法", "依法", "立法", "普法", "枉法",
];
/** `招商银行法务部`, `人民法院`: here `法` starts the next word. */
const AFTER_LAW_CHAR = "务定人律院规治制官学庭警典医";
/** National laws named after a place. */
const PLACE_LAWS = [
  "香港特别行政区基本法",
  "澳门特别行政区基本法",
  "香港特别行政区维护国家安全法",
  "海南自由贸易港法",
];
/** Kinds of organisation, and the one bank with a law of its own. */
const ORG_KINDS = [
  "农村商业银行", "城市商业银行", "农村合作银行", "商业银行", "村镇银行", "外资银行", "政策性银行",
  "中国人民银行", "合伙企业", "村民委员会", "居民委员会",
];
/** A run of text holding one of these is a sentence or a company's own document, not a law name. */
const NOT_IN_A_LAW = ["有限公司", "有限责任公司", "股份公司", "集团", "认为", "违反", "根据", "依据", "按照", "依照", "的"];

const QUOTED_RE = /《([^《》\n]{2,60}?)(?:[（(][^（()）《》\n]*[）)])?》/g;

interface LawTitle {
  start: number;
  end: number;
  national: boolean;
}

const namesALaw = (title: string) => title.endsWith("法") && !NOT_A_LAW.some((w) => title.endsWith(w));
const lawEndsBefore = (rest: string) => !rest || !AFTER_LAW_CHAR.includes(rest[0]);
const isSentence = (run: string) => NOT_IN_A_LAW.some((w) => run.includes(w));

function* occurrences(text: string, needle: string): Generator<number> {
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) yield at;
}

function findTitles(text: string): LawTitle[] {
  const out: LawTitle[] = [];
  for (const m of text.matchAll(QUOTED_RE)) {
    const title = m[1];
    if (namesALaw(title) || RULE_TITLES.some((w) => title.endsWith(w))) {
      const national = title.startsWith(COUNTRY) && !isSentence(title);
      out.push({ start: m.index, end: m.index + m[0].length, national });
    }
  }
  for (const start of occurrences(text, COUNTRY)) {
    const body = start + COUNTRY.length;
    const run = /^[\u4e00-\u9fa5]*/.exec(text.slice(body, body + LAW_MAX_CHARS))![0];
    for (let i = run.indexOf("法"); i !== -1; i = run.indexOf("法", i + 1)) {
      const end = body + i + 1;
      if (!namesALaw(run.slice(0, i + 1)) || !lawEndsBefore(text.slice(end, end + 1))) continue;
      if (!isSentence(run.slice(0, i + 1))) out.push({ start, end, national: true });
      break;
    }
  }
  for (const law of PLACE_LAWS) {
    for (const start of occurrences(text, law)) out.push({ start, end: start + law.length, national: true });
  }
  return out;
}

interface Finding {
  start: number;
  end: number;
  category: EntityCategory;
}

/** Tells which findings are only part of a law name. */
export class LawTitles {
  private readonly titles: LawTitle[];

  constructor(private readonly text: string) {
    this.titles = /[法《]/.test(text) ? findTitles(text) : [];
  }

  covers({ start, end, category }: Finding): boolean {
    const isOrg = category === "org";
    const name = this.text.slice(start, end);
    if (isOrg && ORG_KINDS.some((k) => name.endsWith(k))) {
      const rest = this.text.slice(end, end + 4).replace(/^组织/, "");
      if (rest[0] === "法" && lawEndsBefore(rest.slice(1))) return true;
    }
    return this.titles.some(
      (t) =>
        t.start <= start &&
        end <= t.end &&
        ((t.national && category !== "date") || (isOrg && ORG_KINDS.includes(name)))
    );
  }

  /** Drops findings inside law names. What the user listed or tagged by hand always stays. */
  dropSpans<T extends Finding & { source: MatchSource; customCode?: string | null }>(spans: T[]): T[] {
    return spans.filter((s) => s.source === "dict" || !!s.customCode || !this.covers(s));
  }
}
