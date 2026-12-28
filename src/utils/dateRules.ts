// Browser-preview mirror of `src-tauri/src/redactor/dates.rs`. Keep both in sync.

export interface DateRuleOptions {
  year: boolean;
  month: boolean;
  day: boolean;
}

export interface DateRange {
  start: number;
  end: number;
  text: string;
  customCode?: string;
}

type DateKind = "fullYmd" | "monthDay" | "ym" | "year";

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

const PATTERNS: Array<[DateKind, Boundary, RegExp]> = [
  ["fullYmd", "cnDigits", new RegExp(`${Y}${WS}${TO}${WS}${Y}${WS}年${WS}(?:${M}|元)${WS}月${WS}${CN_DAY}`, "g")],
  ["fullYmd", "cnDigits", new RegExp(`(?:${Y}|[0-9]{2})${WS}年${WS}(?:${M}|元)${WS}月${WS}${CN_DAY}`, "g")],
  [
    "fullYmd",
    "cnNumerals",
    new RegExp(
      `${CN_Y}${WS}年${WS}${CN_M}${WS}月${WS}${CN_D}${WS}[日号](?:${WS}${TO}${WS}${CN_D}${WS}[日号])?`,
      "g"
    ),
  ],
  ["monthDay", "cnDigits", new RegExp(`(?:${M}|元)${WS}月${WS}${CN_DAY}`, "g")],
  [
    "monthDay",
    "cnNumerals",
    new RegExp(
      `${CN_M}${WS}月${WS}${CN_D}${WS}[日号](?:${WS}${TO}${WS}${CN_D}${WS}[日号])?`,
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
    "fullYmd",
    "numeric",
    new RegExp(
      `${Y}(?:-${M}-${D}(?:${WS}[~～至到]${WS}${M}-${D})?|/${M}/${D}(?:${WS}${TO}${WS}${M}/${D})?|\\.${M}\\.${D}(?:${WS}${TO}${WS}${M}\\.${D})?)`,
      "g"
    ),
  ],
  ["fullYmd", "compact", new RegExp(`${Y}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])`, "g")],
  ["ym", "numeric", new RegExp(`${Y}\\.${M}${WS}${TO}${WS}(?:${Y}\\.${M}|今)`, "g")],
  ["ym", "yearMonth", new RegExp(`${Y}[-/](?:0[1-9]|1[0-2])`, "g")],
  ["fullYmd", "yearLast", new RegExp(`${D}/${D}/${Y}`, "g")],
  ["fullYmd", "english", new RegExp(`${MON}[ \\t]*${D}(?:st|nd|rd|th)?,?[ \\t]*${Y}`, "gi")],
  ["fullYmd", "english", new RegExp(`${D}(?:st|nd|rd|th)?[ \\t-]*(?:of[ \\t]+)?${MON},?[ \\t-]*${Y}`, "gi")],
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

function kindEnabled(kind: DateKind, opts: DateRuleOptions): boolean {
  switch (kind) {
    case "fullYmd":
      return opts.year || opts.month || opts.day;
    case "monthDay":
      return opts.month || opts.day;
    case "ym":
      return opts.year || opts.month;
    case "year":
      return opts.year;
  }
}

export function findDateRanges(
  text: string,
  whitelist: ReadonlySet<string>,
  opts: DateRuleOptions = { year: true, month: true, day: true }
): DateRange[] {
  if (!opts.year && !opts.month && !opts.day) return [];
  const claimed: Array<[number, number]> = [];
  const out: DateRange[] = [];
  for (const [kind, boundary, re] of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const start = m.index;
      const end = start + m[0].length;
      if (
        claimed.some(([s, e]) => start < e && s < end) ||
        !hasCleanBoundary(boundary, text, start, end)
      ) {
        continue;
      }
      claimed.push([start, end]);
      if (!kindEnabled(kind, opts)) continue;
      if (!whitelist.has(m[0])) {
        out.push({
          start,
          end,
          text: m[0],
          customCode: kind === "year" ? "年" : undefined,
        });
      }
    }
  }
  return out;
}

export function splitSandwichDateRange(
  range: DateRange
): [DateRange, DateRange] | null {
  const t = range.text;
  let m = /^((?:(?:19|20)[0-9]{2}|[0-9]{2})[ \t\u3000]*年)([ \t\u3000]*(?:1[0-2]|0?[1-9]|元)[ \t\u3000]*月[ \t\u3000]*)((?:3[01]|[12][0-9]|0?[1-9])[ \t\u3000]*[日号])$/.exec(t);
  if (!m) {
    m = /^([一二][〇零○一二三四五六七八九]{3}[ \t\u3000]*年)([ \t\u3000]*(?:十[一二]?|[一二三四五六七八九正元腊])[ \t\u3000]*月[ \t\u3000]*)((?:三十一?|初十|[一二]?十[一二三四五六七八九]?|廿[一二三四五六七八九]?|初?[一二三四五六七八九])[ \t\u3000]*[日号])$/.exec(t);
  }
  if (!m) {
    m = /^((?:19|20)[0-9]{2})([-/.](?:1[0-2]|0?[1-9])[-/.])(3[01]|[12][0-9]|0?[1-9])$/.exec(t);
  }
  if (!m) {
    m = /^((?:19|20)[0-9]{2})(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01])$/.exec(t);
  }
  if (!m) return null;
  const yText = m[1];
  const dStartOffset = m[1].length + m[2].length;
  const dText = m[3];
  return [
    { start: range.start, end: range.start + yText.length, text: yText, customCode: "年" },
    { start: range.start + dStartOffset, end: range.start + dStartOffset + dText.length, text: dText },
  ];
}
