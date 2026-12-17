// Browser-preview mirror of `src-tauri/src/redactor/urls.rs`. Keep both in sync.

import type { EntityCategory } from "../types";

export interface UrlRuleOptions {
  url: boolean;
  domain: boolean;
}

export interface UrlOrDomainRange {
  start: number;
  end: number;
  text: string;
  category: Extract<EntityCategory, "url" | "domain">;
}

const CONTROLLED_PUBLIC_TLDS =
  "com\\.cn|gov\\.cn|edu\\.cn|org\\.cn|net\\.cn|ac\\.cn|mil\\.cn|" +
  "com\\.hk|com\\.tw|co\\.uk|co\\.jp|com\\.sg|com\\.au|" +
  "com|cn|org|net|gov|edu|io|ai|co|me|cc|tv|xyz|top|vip|app|dev|cloud|tech|" +
  "info|biz|site|online|store|pro|hk|tw|mo|jp|kr|uk|de|fr|us|sg|au";

const INTERNAL_TLDS = "corp|local|internal";
const URL_BODY_CHARS = `[^\\s\\u4e00-\\u9fa5，。；、！？《》「」『』【】"'<>]+`;
const HOST_PREFIX = "(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+";
const ALL_TLDS = `(?:${INTERNAL_TLDS}|${CONTROLLED_PUBLIC_TLDS})`;

const SCHEME_URL_RE = new RegExp(`(?:https?|ftps?)://${URL_BODY_CHARS}`, "gi");
const WWW_URL_RE = new RegExp(
  `www\\.[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+(?:[:/?#]${URL_BODY_CHARS})?`,
  "gi"
);
const DOMAIN_WITH_SUFFIX_RE = new RegExp(
  `${HOST_PREFIX}${ALL_TLDS}(?::\\d{1,5}(?:/${URL_BODY_CHARS})?|/${URL_BODY_CHARS})`,
  "gi"
);
const BARE_DOMAIN_RE = new RegExp(`${HOST_PREFIX}${ALL_TLDS}`, "gi");

function trimUrlTail(raw: string): string {
  let s = raw;
  while (s.length > 0) {
    const last = s[s.length - 1];
    let strip = ".,;:!?".includes(last);
    if (!strip && (last === ")" || last === "]" || last === "}" || last === "）")) {
      const open = last === ")" ? "(" : last === "]" ? "[" : last === "}" ? "{" : "（";
      const opens = s.split(open).length - 1;
      const closes = s.split(last).length - 1;
      strip = closes > opens;
    }
    if (strip) {
      s = s.slice(0, -1);
    } else {
      break;
    }
  }
  return s;
}

function hasValidSchemeAuthority(url: string): boolean {
  const pos = url.indexOf("://");
  if (pos === -1) return false;
  const rest = url.slice(pos + 3);
  const authority = rest.split(/[/?#]/)[0] ?? "";
  const hostPort = authority.split("@").pop() ?? "";
  const host = hostPort.startsWith("[")
    ? (hostPort.slice(1).split("]")[0] ?? "")
    : (hostPort.split(":")[0] ?? "");
  if (!host) return false;
  return (
    host.toLowerCase() === "localhost" ||
    (host.includes(".") && !host.startsWith(".") && !host.endsWith(".") && /[A-Za-z0-9]/.test(host))
  );
}

function isInternalDomain(domain: string): boolean {
  const lower = domain.toLowerCase();
  return lower.endsWith(".corp") || lower.endsWith(".local") || lower.endsWith(".internal");
}

function hasValidBareDomainLabels(domain: string): boolean {
  const parts = domain.split(".");
  if (parts.length < 2) return false;
  const last = parts[parts.length - 1].toLowerCase();
  const sld = parts[parts.length - 2];
  if (parts.length === 2 && sld.length < 2 && last !== "cn" && last !== "com") {
    return false;
  }
  return true;
}

const isAsciiAlnum = (c: string) => /^[0-9A-Za-z]$/.test(c);

function hasCleanSchemeLeftBoundary(text: string, start: number): boolean {
  if (start <= 0) return true;
  const prev = text.charAt(start - 1);
  return !isAsciiAlnum(prev) && prev !== "_";
}

function hasCleanHostLeftBoundary(text: string, start: number): boolean {
  if (start <= 0) return true;
  const prev = text.charAt(start - 1);
  if (prev === "/") {
    return text.slice(0, start).endsWith("://");
  }
  return !isAsciiAlnum(prev) && !".-_@".includes(prev);
}

function hasCleanDomainRightBoundary(text: string, end: number): boolean {
  if (end >= text.length) return true;
  const next = text.charAt(end);
  return !isAsciiAlnum(next) && !".-_@".includes(next);
}

function overlapsAny(start: number, end: number, ranges: Array<[number, number]>): boolean {
  return ranges.some(([s, e]) => start < e && s < end);
}

function insideAny(start: number, end: number, ranges: Array<[number, number]>): boolean {
  return ranges.some(([s, e]) => start >= s && end <= e);
}

export function findUrlAndDomainRanges(
  text: string,
  whitelist: ReadonlySet<string>,
  opts: UrlRuleOptions = { url: true, domain: true }
): UrlOrDomainRange[] {
  if (!opts.url && !opts.domain) return [];

  const urlRanges: Array<[number, number]> = [];
  const out: UrlOrDomainRange[] = [];

  SCHEME_URL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SCHEME_URL_RE.exec(text)) !== null) {
    if (!hasCleanSchemeLeftBoundary(text, m.index)) continue;
    const trimmed = trimUrlTail(m[0]);
    if (!trimmed || !hasValidSchemeAuthority(trimmed)) continue;
    const start = m.index;
    const end = start + trimmed.length;
    urlRanges.push([start, end]);
    if (opts.url && !whitelist.has(trimmed)) {
      out.push({ start, end, text: trimmed, category: "url" });
    }
  }

  WWW_URL_RE.lastIndex = 0;
  while ((m = WWW_URL_RE.exec(text)) !== null) {
    if (!hasCleanHostLeftBoundary(text, m.index)) continue;
    const trimmed = trimUrlTail(m[0]);
    if (!trimmed) continue;
    const start = m.index;
    const end = start + trimmed.length;
    if (overlapsAny(start, end, urlRanges)) continue;
    urlRanges.push([start, end]);
    if (opts.url && !whitelist.has(trimmed)) {
      out.push({ start, end, text: trimmed, category: "url" });
    }
  }

  DOMAIN_WITH_SUFFIX_RE.lastIndex = 0;
  while ((m = DOMAIN_WITH_SUFFIX_RE.exec(text)) !== null) {
    if (!hasCleanHostLeftBoundary(text, m.index)) continue;
    const trimmed = trimUrlTail(m[0]);
    if (!trimmed) continue;
    const hostPart = trimmed.split(/[:/]/)[0] ?? "";
    if (!hasValidBareDomainLabels(hostPart)) continue;
    const start = m.index;
    const end = start + trimmed.length;
    if (overlapsAny(start, end, urlRanges)) continue;
    urlRanges.push([start, end]);
    if (opts.url && !whitelist.has(trimmed)) {
      out.push({ start, end, text: trimmed, category: "url" });
    }
  }

  if (opts.domain) {
    BARE_DOMAIN_RE.lastIndex = 0;
    while ((m = BARE_DOMAIN_RE.exec(text)) !== null) {
      const val = m[0];
      const start = m.index;
      const end = start + val.length;
      if (
        !hasCleanHostLeftBoundary(text, start) ||
        !hasCleanDomainRightBoundary(text, end) ||
        !hasValidBareDomainLabels(val)
      ) {
        continue;
      }
      if (opts.url && overlapsAny(start, end, urlRanges)) continue;
      if (!opts.url && insideAny(start, end, urlRanges) && !isInternalDomain(val)) continue;
      if (whitelist.has(val)) continue;
      out.push({ start, end, text: val, category: "domain" });
    }
  }

  out.sort((a, b) => a.start - b.start);
  return out;
}
