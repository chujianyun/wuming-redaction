//! Deterministic URL and domain recognition (L2). Mirrored by `src/utils/urlRules.ts` for browser
//! preview; keep both in sync.
//!
//! Covers two independently toggleable rules:
//! - `url` (`〔链01〕`): explicit scheme URLs (`https://...`, `http://...`, `ftp://...`, `ftps://...`),
//!   `www.` URLs, and bare controlled-TLD domains that carry a port or path (`oa.example.gov.cn/login`).
//! - `domain` (`〔域01〕`): internal domains (`.corp`, `.local`, `.internal`) and bare domains with a
//!   controlled public TLD allowlist (`.gov.cn`, `.com.cn`, `.edu.cn`, `.com`, `.cn`, `.org`, ...),
//!   deliberately excluding common file/code extensions (`.json`, `.rs`, `.js`, `.py`, `.md`, `.zip`, ...)
//!   and never slicing the host out of an email address (`user@126.com`) or a public URL when `url` is off.

use crate::domain::{EntityCategory, MatchSource, Span};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UrlRuleOptions {
    pub url: bool,
    pub domain: bool,
}

impl UrlRuleOptions {
    pub fn any(self) -> bool {
        self.url || self.domain
    }
}

struct UrlPatterns {
    scheme_url: Regex,
    www_url: Regex,
    domain_with_suffix: Regex,
    bare_domain: Regex,
}

/// Multi-level suffixes come before single-level TLDs so `.gov.cn` matches as one unit.
/// Code and document file extensions (`.rs`, `.py`, `.sh`, `.md`, `.js`, `.ts`, `.json`, `.zip`, ...)
/// are intentionally excluded to avoid false positives on filenames.
const CONTROLLED_PUBLIC_TLDS: &str = concat!(
    "com\\.cn|gov\\.cn|edu\\.cn|org\\.cn|net\\.cn|ac\\.cn|mil\\.cn|",
    "com\\.hk|com\\.tw|co\\.uk|co\\.jp|com\\.sg|com\\.au|",
    "com|cn|org|net|gov|edu|io|ai|co|me|cc|tv|xyz|top|vip|app|dev|cloud|tech|",
    "info|biz|site|online|store|pro|hk|tw|mo|jp|kr|uk|de|fr|us|sg|au"
);

const INTERNAL_TLDS: &str = "corp|local|internal";

const URL_BODY_CHARS: &str = r#"[^\s\u{4e00}-\u{9fa5}，。；、！？《》「」『』【】"'<>]+"#;

fn patterns() -> &'static UrlPatterns {
    static PATTERNS: OnceLock<UrlPatterns> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        let host = r"(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+";
        let all_tlds = format!("(?:{INTERNAL_TLDS}|{CONTROLLED_PUBLIC_TLDS})");
        UrlPatterns {
            scheme_url: Regex::new(&format!(r"(?i)(?:https?|ftps?)://{URL_BODY_CHARS}")).unwrap(),
            www_url: Regex::new(&format!(
                r"(?i)www\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:[:/?#]{URL_BODY_CHARS})?"
            ))
            .unwrap(),
            domain_with_suffix: Regex::new(&format!(
                r"(?i){host}{all_tlds}(?::\d{{1,5}}(?:/{URL_BODY_CHARS})?|/{URL_BODY_CHARS})"
            ))
            .unwrap(),
            bare_domain: Regex::new(&format!(r"(?i){host}{all_tlds}")).unwrap(),
        }
    })
}

fn prev_char(text: &str, at: usize) -> Option<char> {
    text[..at].chars().next_back()
}

fn next_char(text: &str, at: usize) -> Option<char> {
    text[at..].chars().next()
}

fn trim_url_tail(raw: &str) -> &str {
    let mut s = raw;
    while let Some(last) = s.chars().next_back() {
        let strip = match last {
            '.' | ',' | ';' | ':' | '!' | '?' => true,
            ')' => s.matches(')').count() > s.matches('(').count(),
            ']' => s.matches(']').count() > s.matches('[').count(),
            '}' => s.matches('}').count() > s.matches('{').count(),
            '）' => s.matches('）').count() > s.matches('（').count(),
            _ => false,
        };
        if strip {
            s = &s[..s.len() - last.len_utf8()];
        } else {
            break;
        }
    }
    s
}

fn has_valid_scheme_authority(url: &str) -> bool {
    let Some(pos) = url.find("://") else {
        return false;
    };
    let rest = &url[pos + 3..];
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host = if let Some(stripped) = host_port.strip_prefix('[') {
        stripped.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    if host.is_empty() {
        return false;
    }
    host.eq_ignore_ascii_case("localhost")
        || (host.contains('.')
            && !host.starts_with('.')
            && !host.ends_with('.')
            && host.bytes().any(|b| b.is_ascii_alphanumeric()))
}

fn is_internal_domain(domain: &str) -> bool {
    let lower = domain.to_ascii_lowercase();
    lower.ends_with(".corp") || lower.ends_with(".local") || lower.ends_with(".internal")
}

/// Guards against single-letter prose collisions on short 2-letter ccTLDs (e.g. `a.co`, `i.me`).
/// Well-known short domains under `.cn` and `.com` (like `t.cn`, `x.com`) remain valid.
fn has_valid_bare_domain_labels(domain: &str) -> bool {
    let parts: Vec<&str> = domain.split('.').collect();
    if parts.len() < 2 {
        return false;
    }
    let last = parts[parts.len() - 1].to_ascii_lowercase();
    let sld = parts[parts.len() - 2];
    if parts.len() == 2 && sld.len() < 2 && !matches!(last.as_str(), "cn" | "com") {
        return false;
    }
    true
}

fn has_clean_scheme_left_boundary(text: &str, start: usize) -> bool {
    !prev_char(text, start).is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn has_clean_host_left_boundary(text: &str, start: usize) -> bool {
    let Some(prev) = prev_char(text, start) else {
        return true;
    };
    if prev == '/' {
        return text[..start].ends_with("://");
    }
    !(prev.is_ascii_alphanumeric() || matches!(prev, '.' | '-' | '_' | '@'))
}

fn has_clean_domain_right_boundary(text: &str, end: usize) -> bool {
    !next_char(text, end)
        .is_some_and(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@'))
}

fn overlaps_any(start: usize, end: usize, ranges: &[(usize, usize)]) -> bool {
    ranges.iter().any(|&(s, e)| start < e && s < end)
}

fn inside_any(start: usize, end: usize, ranges: &[(usize, usize)]) -> bool {
    ranges.iter().any(|&(s, e)| start >= s && end <= e)
}

pub fn find_url_and_domain_spans(
    text: &str,
    opts: UrlRuleOptions,
    whitelist: &HashSet<String>,
) -> Vec<Span> {
    if !opts.any() {
        return Vec::new();
    }

    let p = patterns();
    let mut url_ranges: Vec<(usize, usize)> = Vec::new();
    let mut spans: Vec<Span> = Vec::new();

    // 1. Explicit scheme URLs (`https://...`, `http://...`, `ftp://...`, `ftps://...`).
    // Always scanned so that turning off `url` will not allow `domain` to mangle public URLs.
    for m in p.scheme_url.find_iter(text) {
        if !has_clean_scheme_left_boundary(text, m.start()) {
            continue;
        }
        let trimmed = trim_url_tail(m.as_str());
        if trimmed.is_empty() || !has_valid_scheme_authority(trimmed) {
            continue;
        }
        let start = m.start();
        let end = start + trimmed.len();
        url_ranges.push((start, end));
        if opts.url && !whitelist.contains(trimmed) {
            spans.push(Span {
                start,
                end,
                text: trimmed.to_string(),
                category: EntityCategory::Url,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }

    // 2. `www.` URLs without an explicit scheme.
    for m in p.www_url.find_iter(text) {
        if !has_clean_host_left_boundary(text, m.start()) {
            continue;
        }
        let trimmed = trim_url_tail(m.as_str());
        if trimmed.is_empty() {
            continue;
        }
        let start = m.start();
        let end = start + trimmed.len();
        if overlaps_any(start, end, &url_ranges) {
            continue;
        }
        url_ranges.push((start, end));
        if opts.url && !whitelist.contains(trimmed) {
            spans.push(Span {
                start,
                end,
                text: trimmed.to_string(),
                category: EntityCategory::Url,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }

    // 3. Bare controlled-TLD domains that carry a port or path (e.g. `oa.cxz.gov.cn/login`).
    for m in p.domain_with_suffix.find_iter(text) {
        if !has_clean_host_left_boundary(text, m.start()) {
            continue;
        }
        let trimmed = trim_url_tail(m.as_str());
        if trimmed.is_empty() {
            continue;
        }
        let host_part = trimmed.split([':', '/']).next().unwrap_or("");
        if !has_valid_bare_domain_labels(host_part) {
            continue;
        }
        let start = m.start();
        let end = start + trimmed.len();
        if overlaps_any(start, end, &url_ranges) {
            continue;
        }
        url_ranges.push((start, end));
        if opts.url && !whitelist.contains(trimmed) {
            spans.push(Span {
                start,
                end,
                text: trimmed.to_string(),
                category: EntityCategory::Url,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }

    // 4. Bare domains (internal `.corp/.local/.internal` + controlled public TLDs).
    if opts.domain {
        for m in p.bare_domain.find_iter(text) {
            let start = m.start();
            let end = m.end();
            let val = m.as_str();
            if !has_clean_host_left_boundary(text, start)
                || !has_clean_domain_right_boundary(text, end)
                || !has_valid_bare_domain_labels(val)
            {
                continue;
            }
            if opts.url && overlaps_any(start, end, &url_ranges) {
                continue;
            }
            // When `url` is explicitly disabled, leave public URLs intact instead of rewriting
            // `https://github.com/org/repo` into `https://〔域01〕/org/repo`.
            if !opts.url && inside_any(start, end, &url_ranges) && !is_internal_domain(val) {
                continue;
            }
            if whitelist.contains(val) {
                continue;
            }
            spans.push(Span {
                start,
                end,
                text: val.to_string(),
                category: EntityCategory::Domain,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }

    spans.sort_by_key(|s| s.start);
    spans
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect(text: &str, url: bool, domain: bool) -> Vec<(EntityCategory, String)> {
        find_url_and_domain_spans(text, UrlRuleOptions { url, domain }, &HashSet::new())
            .into_iter()
            .map(|s| (s.category, s.text))
            .collect()
    }

    #[test]
    fn recognizes_full_urls_and_strips_trailing_punctuation() {
        let text = "详见https://oa.chuxiong.gov.cn:8443/xxgk/2026/12/18/notice.html?id=13800138000，\
                    开源（https://github.com/chujianyun/wuming-redaction），\
                    百科 https://en.wikipedia.org/wiki/Data_(computing)。\
                    备用 www.cxz.gov.cn/zwgk 和 ftp://files.example.org.cn/a.pdf!";
        assert_eq!(
            collect(text, true, true),
            vec![
                (
                    EntityCategory::Url,
                    "https://oa.chuxiong.gov.cn:8443/xxgk/2026/12/18/notice.html?id=13800138000".into()
                ),
                (
                    EntityCategory::Url,
                    "https://github.com/chujianyun/wuming-redaction".into()
                ),
                (
                    EntityCategory::Url,
                    "https://en.wikipedia.org/wiki/Data_(computing)".into()
                ),
                (EntityCategory::Url, "www.cxz.gov.cn/zwgk".into()),
                (EntityCategory::Url, "ftp://files.example.org.cn/a.pdf".into()),
            ]
        );
    }

    #[test]
    fn recognizes_bare_domains_and_domain_with_path() {
        let text = "入口：oa.chuxiong.gov.cn、portal.company.com.cn/login，内网 git.finance.corp 与 db01.hz.local。";
        assert_eq!(
            collect(text, true, true),
            vec![
                (EntityCategory::Domain, "oa.chuxiong.gov.cn".into()),
                (EntityCategory::Url, "portal.company.com.cn/login".into()),
                (EntityCategory::Domain, "git.finance.corp".into()),
                (EntityCategory::Domain, "db01.hz.local".into()),
            ]
        );
    }

    #[test]
    fn avoids_email_host_and_filenames() {
        let text = "邮箱 cxysg@126.com，邮件链接 mailto:admin@example.com，附件 config.json、main.rs、Node.js、汇报.docx、archive.zip、README.md，版本 v0.3.30。";
        assert_eq!(collect(text, true, true), Vec::<(EntityCategory, String)>::new());
    }

    #[test]
    fn disabling_url_does_not_mangle_public_urls_when_domain_is_on() {
        let text = "公开 https://github.com/chujianyun/wuming-redaction，裸域 oa.chuxiong.gov.cn，内网 https://git.finance.corp/repo。";
        assert_eq!(
            collect(text, false, true),
            vec![
                (EntityCategory::Domain, "oa.chuxiong.gov.cn".into()),
                (EntityCategory::Domain, "git.finance.corp".into()),
            ]
        );
    }

    #[test]
    fn respects_whitelist() {
        let mut wl = HashSet::new();
        wl.insert("https://www.gov.cn".to_string());
        wl.insert("github.com".to_string());
        let text = "官网 https://www.gov.cn 与 https://oa.cxz.gov.cn/a，代码 github.com 与 oa.cxz.gov.cn。";
        let got: Vec<(EntityCategory, String)> =
            find_url_and_domain_spans(text, UrlRuleOptions { url: true, domain: true }, &wl)
                .into_iter()
                .map(|s| (s.category, s.text))
                .collect();
        assert_eq!(
            got,
            vec![
                (EntityCategory::Url, "https://oa.cxz.gov.cn/a".into()),
                (EntityCategory::Domain, "oa.cxz.gov.cn".into()),
            ]
        );
    }
}
