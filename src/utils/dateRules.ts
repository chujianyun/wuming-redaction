// Browser-preview mirror of `src-tauri/src/redactor/dates.rs`. Keep both in sync.

export interface DateRuleOptions {
  year: boolean;
  yearMonth: boolean;
  full: boolean;
}

export interface DateRange {
  start: number;
  end: number;
  text: string;
  customCode?: string;
}

type DateGranularity = "full" | "ym" | "year";

type Boundary =
  | "cnDigits"
  | "cnNumerals"
  | "numeric"
  | "compact"
  | "yearMonth"
  | "yearLast"
  | "english";

const WS = "[ \\t\\u3000]*";
const TO = "[-—–~～至到]+";
const M = "(?:1[0-2]|0?[1-9])";
const D = "(?:3[01]|[12][0-9]|0?[1-9])";
const Y = "(?:19|20)[0-9]{2}";
const CN_Y = "[一二][〇零○一二三四五六七八九]{3}";
const CN_M = "(?:十[一二]?|[一二三四五六七八九正元腊])";
const CN_D =
  "(?:三十一?|初十|[一二]?十[一二三四五六七八九]?|廿[一二三四五六七八九]?|初?[一二三四五六七八九])";
const MON =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?";
const CN_DAY = `${D}(?:${WS}${TO}${WS}${D})?${WS}[日号](?:${WS}${TO}${WS}${D}${WS}[日号])?`;

const PATTERNS: Array<[DateGranularity, Boundary, RegExp]> = [
  ["full", "cnDigits", new RegExp(`${Y}${WS}${TO}${WS}${Y}${WS}年${WS}(?:${M}|元)${WS}月${WS}${CN_DAY}`, "g")],
  ["full", "cnDigits", new RegExp(`(?:(?:${Y}|[0-9]{2})${WS}年${WS})?(?:${M}|元)${WS}月${WS}${CN_DAY}`, "g")],
  [
    "full",
    "cnNumerals",
    new RegExp(
      `(?:${CN_Y}${WS}年${WS})?${CN_M}${WS}月${WS}${CN_D}${WS}[日号](?:${WS}${TO}${WS}${CN_D}${WS}[日号])?`,
      "g"
    ),
  ],
  ["ym", "cnDigits", new RegExp(`${Y}${WS}${TO}${WS}${Y}${WS}年${WS}(?:${M}|元)${WS}月`, "g")],
  ["ym", "cnDigits", new RegExp(`${Y}${WS}年${WS}${M}${WS}月?${WS}${TO}${WS}${M}${WS}月`, "g")],
  ["ym", "cnDigits", new RegExp(`${Y}${WS}年${WS}(?:${M}|元)${WS}月`, "g")],
  ["ym", "cnNumerals", new RegExp(`${CN_Y}${WS}年${WS}${CN_M}${WS}月`, "g")],
  ["year", "cnDigits", new RegExp(`${Y}${WS}${TO}${WS}${Y}${WS}年`, "g")],
  ["year", "cnDigits", new RegExp(`${Y}${WS}年`, "g")],
  ["year", "cnNumerals", new RegExp(`${CN_Y}${WS}年`, "g")],
  [
    "full",
    "numeric",
    new RegExp(
      `${Y}(?:-${M}-${D}(?:${WS}[~～至到]${WS}${M}-${D})?|/${M}/${D}(?:${WS}${TO}${WS}${M}/${D})?|\\.${M}\\.${D}(?:${WS}${TO}${WS}${M}\\.${D})?)`,
      "g"
    ),
  ],
  ["full", "compact", new RegExp(`${Y}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])`, "g")],
  ["ym", "numeric", new RegExp(`${Y}\\.${M}${WS}${TO}${WS}(?:${Y}\\.${M}|今)`, "g")],
  ["ym", "yearMonth", new RegExp(`${Y}[-/](?:0[1-9]|1[0-2])`, "g")],
  ["full", "yearLast", new RegExp(`${D}/${D}/${Y}`, "g")],
  ["full", "english", new RegExp(`${MON}[ \\t]*${D}(?:st|nd|rd|th)?,?[ \\t]*${Y}`, "gi")],
  ["full", "english", new RegExp(`${D}(?:st|nd|rd|th)?[ \\t-]*(?:of[ \\t]+)?${MON},?[ \\t-]*${Y}`, "gi")],
  ["ym", "english", new RegExp(`${MON},?[ \\t]+${Y}`, "gi")],
];

const isDigit = (c: string) => /^[0-9]$/.test(c);
const isWord = (c: string) => /^[0-9A-Za-z]$/.test(c);

function hasCleanBoundary(kind: Boundary, text: string, start: number, end: number): boolean {
  const prev = text.charAt(start - 1);
  const prev2 = text.charAt(start - 2);
  const next = text.charAt(end);
  const next2 = text.charAt(end + 1);

  switch (kind) {
    case "cnDigits":
      return !isDigit(prev);
    case "cnNumerals":
      return !/^[〇零○一二三四五六七八九十廿百千]$/.test(prev);
    case "numeric":
      return !isWord(prev) && !isDigit(next) && !(next === "." && isDigit(next2));
    case "compact":
      return (
        !isWord(prev) &&
        !isWord(next) &&
        !/(?:^|[^0-9])[0-9]{3,4}-$/.test(text.slice(Math.max(0, start - 6), start)) &&
        !(/^[.,]$/.test(prev) && isDigit(prev2)) &&
        !(/^[.,]$/.test(next) && isDigit(next2)) &&
        !/^[元万亿%]$/.test(next)
      );
    case "yearMonth":
      return (
        !isWord(prev) &&
        !(/^[-/.]$/.test(prev) && !isDigit(prev2)) &&
        !isWord(next) &&
        next !== "号" &&
        !((next === text.charAt(start + 4) || next === ".") && isDigit(next2))
      );
    case "yearLast":
      return !isWord(prev) && prev !== "/" && !isDigit(next) && next !== "/";
    case "english":
      return !isWord(prev) && !isWord(next);
  }
}

export function findDateRanges(
  text: string,
  whitelist: ReadonlySet<string>,
  opts: DateRuleOptions = { year: true, yearMonth: true, full: true }
): DateRange[] {
  if (!opts.year && !opts.yearMonth && !opts.full) return [];
  const claimed: Array<[number, number]> = [];
  const disabledFull: Array<[number, number]> = [];
  const out: DateRange[] = [];
  for (const [granularity, kind, re] of PATTERNS) {
    const enabled =
      granularity === "full"
        ? opts.full
        : granularity === "ym"
        ? opts.yearMonth
        : opts.year;
    if (!enabled && granularity !== "full") continue;
    for (const m of text.matchAll(re)) {
      const start = m.index;
      const end = start + m[0].length;
      if (
        claimed.some(([s, e]) => start < e && s < end) ||
        !hasCleanBoundary(kind, text, start, end)
      ) {
        continue;
      }
      if (!enabled) {
        disabledFull.push([start, end]);
        continue;
      }
      if (granularity === "ym" && disabledFull.some(([s, e]) => start < e && s < end)) {
        continue;
      }
      claimed.push([start, end]);
      if (!whitelist.has(m[0])) {
        out.push({
          start,
          end,
          text: m[0],
          customCode: granularity === "year" ? "年" : undefined,
        });
      }
    }
  }
  return out;
}
