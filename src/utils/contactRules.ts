// Browser-preview mirror of `src-tauri/src/redactor/contacts.rs`. Keep both in sync.
//
// - `licensePlate` (`〔车01〕`): standard 7-char blue/yellow/special plates & 8-char NEV green plates.
// - `socialAccount` (`〔账01〕`): context-labelled nicknames (`微信昵称/快手昵称/抖音昵称/昵称/...`)
//   and platform accounts / usernames (`微信号/快手号/抖音号/小红书号/QQ号/用户名/登录名/...`).

export interface ContactExtraRuleOptions {
  licensePlate: boolean;
  socialAccount: boolean;
}

export interface ContactExtraRange {
  start: number;
  end: number;
  text: string;
  category: "license_plate" | "account";
}

const PROVINCES =
  "京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼";

const NON_VALUES = new Set([
  "无", "暂无", "空", "未填写", "未填", "未设置", "未知", "不详", "略", "待定", "待补充",
  "无此项", "n/a", "na", "null", "none", "nil", "-", "--", "—", "/",
]);

const CLAUSE_PREFIXES = [
  "不得", "不能", "不可", "不要", "应当", "应该", "必须", "需要", "可以", "包含", "含有",
  "长度", "格式", "规则", "要求", "说明", "设置", "修改", "用于", "是指", "即为", "属于",
];

const PLATE_RE = new RegExp(
  `[${PROVINCES}][A-HJ-NP-Z][·•\\- ]?(?:[DF][A-HJ-NP-Z0-9][0-9]{4}|[0-9]{5}[DF]|[A-HJ-NP-Z0-9]{5}|[A-HJ-NP-Z0-9]{4}[挂学警港澳])`,
  "g"
);

const NICKNAME_LABEL_RE =
  /(?:微信昵称|快手昵称|抖音昵称|小红书昵称|微博昵称|QQ昵称|qq昵称|B站昵称|b站昵称|钉钉昵称|支付宝昵称|淘宝昵称|知乎昵称|贴吧昵称|账号昵称|帐号昵称|用户昵称|平台昵称|群昵称|昵称|网名)[ \t]*(?:[：:=]|为)[ \t]*/g;

const ACCOUNT_LABEL_RE =
  /(?:微信账号|微信帐号|微信号|微信ID|微信id|快手账号|快手帐号|快手号|快手ID|快手id|抖音账号|抖音帐号|抖音号|抖音ID|抖音id|小红书账号|小红书号|小红书ID|小红书id|微博账号|微博号|QQ账号|QQ帐号|QQ号|qq账号|qq号|B站账号|B站号|b站号|登录账号|登录帐号|登陆账号|登陆名|登录名|用户名|账号名|帐号名|会员名)[ \t]*(?:[：:=]|为)[ \t]*/g;

const BARE_IM_LABEL_RE = /(?:微信|QQ|qq)[ \t]*[：:=][ \t]*/g;
const EMAIL_LIKE_RE = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

const isHan = (c: string) => /^[\u4e00-\u9fa5]$/.test(c);
const isAsciiAlnum = (c: string) => /^[A-Za-z0-9]$/.test(c);
const isAsciiIdent = (c: string) => /^[A-Za-z0-9_]$/.test(c);

const CLOSING_QUOTES: Record<string, string> = {
  "“": "”",
  '"': '"',
  "'": "'",
  "「": "」",
  "『": "』",
  "《": "》",
  "【": "】",
};

const UNQUOTED_DELIMS = new Set([
  "\r", "\n", "\t", "，", ",", "。", "；", ";", "、", "！", "!", "？", "?",
  "）", ")", "】", "]", "”", '"', "」", "』", "》", "|", "｜", "<", ">",
]);

function isNonValue(s: string): boolean {
  return NON_VALUES.has(s.trim().toLowerCase());
}

function looksLikeClause(s: string): boolean {
  return CLAUSE_PREFIXES.some((p) => s.startsWith(p));
}

function hasCleanLabelLeftBoundary(text: string, start: number, label: string): boolean {
  const first = label.charAt(0);
  if (/^[A-Za-z]$/.test(first)) {
    return !isAsciiIdent(text.charAt(start - 1));
  }
  return true;
}

function extractLabelledValue(
  text: string,
  valStart: number,
  allowCjk: boolean,
  maxUnquotedChars: number
): { start: number; end: number; isQuoted: boolean } | null {
  if (valStart >= text.length) return null;
  const first = text.charAt(valStart);

  // Case 1: Quoted value
  const close = CLOSING_QUOTES[first];
  if (close) {
    const innerStart = valStart + first.length;
    let end = -1;
    let count = 0;
    for (let i = innerStart; i < text.length; i += 1) {
      const c = text.charAt(i);
      if (c === "\r" || c === "\n") break;
      if (c === close) {
        end = i;
        break;
      }
      count += 1;
      if (count > 36) break;
    }
    if (end < 0) return null;
    const raw = text.slice(innerStart, end);
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const leadTrim = raw.length - raw.trimStart().length;
    const s = innerStart + leadTrim;
    return { start: s, end: s + trimmed.length, isQuoted: true };
  }

  // Case 2: Unquoted value
  if (UNQUOTED_DELIMS.has(first) || first === "：" || first === ":") {
    return null;
  }

  if (!allowCjk) {
    let end = valStart;
    while (end < text.length && /^[A-Za-z0-9_.\-@]$/.test(text.charAt(end))) {
      end += 1;
    }
    let raw = text.slice(valStart, end);
    while (raw.endsWith(".")) {
      raw = raw.slice(0, -1);
    }
    if (raw.length < 3 || raw.length > 40) return null;
    if (!/[A-Za-z0-9]/.test(raw)) return null;
    const finalEnd = valStart + raw.length;
    const next = text.charAt(finalEnd);
    if (isAsciiAlnum(next) || next === "/") return null;
    return { start: valStart, end: finalEnd, isQuoted: false };
  }

  let end = valStart;
  let prevWasSpace = false;
  let charCount = 0;
  for (let i = valStart; i < text.length; i += 1) {
    const c = text.charAt(i);
    if (UNQUOTED_DELIMS.has(c)) break;
    if (c === " ") {
      if (prevWasSpace) break;
      const after = text.slice(i + 1, i + 9);
      if (after.startsWith(" ") || after.includes("：") || after.includes(":")) {
        break;
      }
      prevWasSpace = true;
      end = i + 1;
      continue;
    }
    if (c === "：" || c === ":") return null;
    prevWasSpace = false;
    charCount += 1;
    if (charCount > maxUnquotedChars) return null;
    end = i + 1;
  }

  const raw = text.slice(valStart, end).trimEnd();
  if (!raw) return null;
  return { start: valStart, end: valStart + raw.length, isQuoted: false };
}

function overlapsAny(start: number, end: number, claimed: Array<[number, number]>): boolean {
  return claimed.some(([s, e]) => !(end <= s || start >= e));
}

export function findLicensePlateRanges(
  text: string,
  whitelist: ReadonlySet<string>
): ContactExtraRange[] {
  const out: ContactExtraRange[] = [];
  for (const m of text.matchAll(PLATE_RE)) {
    const val = m[0];
    const start = m.index;
    const end = start + val.length;
    if (isAsciiAlnum(text.charAt(start - 1))) continue;
    if (isAsciiAlnum(text.charAt(end))) continue;
    const last = val.charAt(val.length - 1);
    if ("挂学警港澳".includes(last) && isHan(text.charAt(end))) continue;
    if (!/[0-9]/.test(val)) continue;
    if (whitelist.has(val)) continue;
    out.push({ start, end, text: val, category: "license_plate" });
  }
  return out;
}

export function findSocialAccountRanges(
  text: string,
  whitelist: ReadonlySet<string>,
  skipEmails: boolean
): ContactExtraRange[] {
  const out: ContactExtraRange[] = [];
  const claimed: Array<[number, number]> = [];

  for (const m of text.matchAll(NICKNAME_LABEL_RE)) {
    const label = m[0];
    if (!hasCleanLabelLeftBoundary(text, m.index, label)) continue;
    const extracted = extractLabelledValue(text, m.index + label.length, true, 24);
    if (!extracted) continue;
    const val = text.slice(extracted.start, extracted.end);
    if (
      (!extracted.isQuoted && (isNonValue(val) || looksLikeClause(val))) ||
      whitelist.has(val) ||
      overlapsAny(extracted.start, extracted.end, claimed)
    ) {
      continue;
    }
    if (!extracted.isQuoted && [...val].length === 1 && !isHan(val) && !isAsciiAlnum(val)) {
      continue;
    }
    claimed.push([extracted.start, extracted.end]);
    out.push({ start: extracted.start, end: extracted.end, text: val, category: "account" });
  }

  for (const m of text.matchAll(ACCOUNT_LABEL_RE)) {
    const label = m[0];
    if (!hasCleanLabelLeftBoundary(text, m.index, label)) continue;
    const isUserLogin =
      label.includes("用户名") ||
      label.includes("登录") ||
      label.includes("登陆") ||
      label.includes("账号名") ||
      label.includes("帐号名") ||
      label.includes("会员名");

    const valStart = m.index + label.length;
    let extracted = extractLabelledValue(text, valStart, false, 32);
    if (!extracted) {
      const cjk = extractLabelledValue(text, valStart, true, 24);
      if (cjk) {
        const len = [...text.slice(cjk.start, cjk.end)].length;
        if (isUserLogin || cjk.isQuoted || (len >= 2 && len <= 20)) {
          extracted = cjk;
        }
      }
    }
    if (!extracted) continue;
    const val = text.slice(extracted.start, extracted.end);
    if (
      (!extracted.isQuoted && (isNonValue(val) || looksLikeClause(val))) ||
      whitelist.has(val) ||
      overlapsAny(extracted.start, extracted.end, claimed)
    ) {
      continue;
    }
    if (skipEmails && EMAIL_LIKE_RE.test(val)) continue;
    claimed.push([extracted.start, extracted.end]);
    out.push({ start: extracted.start, end: extracted.end, text: val, category: "account" });
  }

  for (const m of text.matchAll(BARE_IM_LABEL_RE)) {
    const label = m[0];
    if (!hasCleanLabelLeftBoundary(text, m.index, label)) continue;
    const extracted = extractLabelledValue(text, m.index + label.length, false, 32);
    if (!extracted) continue;
    const val = text.slice(extracted.start, extracted.end);
    if (
      isNonValue(val) ||
      whitelist.has(val) ||
      overlapsAny(extracted.start, extracted.end, claimed) ||
      (skipEmails && EMAIL_LIKE_RE.test(val))
    ) {
      continue;
    }
    claimed.push([extracted.start, extracted.end]);
    out.push({ start: extracted.start, end: extracted.end, text: val, category: "account" });
  }

  return out;
}

export function findContactExtraRanges(
  text: string,
  opts: ContactExtraRuleOptions,
  whitelist: ReadonlySet<string>,
  skipEmails: boolean
): ContactExtraRange[] {
  const out: ContactExtraRange[] = [];
  if (opts.licensePlate) {
    out.push(...findLicensePlateRanges(text, whitelist));
  }
  if (opts.socialAccount) {
    out.push(...findSocialAccountRanges(text, whitelist, skipEmails));
  }
  return out;
}
