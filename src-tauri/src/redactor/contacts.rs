//! Deterministic license plate and social account/nickname recognition (L2).
//! Mirrored by `src/utils/contactRules.ts` for browser preview; keep both in sync.
//!
//! - `license_plate` (`〔车01〕`): Chinese standard 7-char blue/yellow/special plates (e.g. `浙A12345`,
//!   `京A·88888`, `沪B1234学`) and 8-char new energy green plates (small `[DF][A-HJ-NP-Z0-9]\d{4}` like
//!   `粤DD12345` and large `\d{5}[DF]` like `苏A12345D`).
//! - `social_account` (`〔账01〕`): Context-labelled nicknames (`昵称/微信昵称/快手昵称/抖音昵称/...`) and
//!   platform accounts/usernames (`微信号/快手号/抖音号/小红书号/QQ号/用户名/登录名/...`). Only the
//!   value after the label is redacted; the label itself stays intact so document structure remains clear.

use crate::domain::{EntityCategory, MatchSource, Span};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ContactExtraRuleOptions {
    pub license_plate: bool,
    pub social_account: bool,
}

impl ContactExtraRuleOptions {
    pub fn any(self) -> bool {
        self.license_plate || self.social_account
    }
}

const PROVINCES: &str = "京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼";

const NON_VALUES: &[&str] = &[
    "无", "暂无", "空", "未填写", "未填", "未设置", "未知", "不详", "略", "待定", "待补充",
    "无此项", "n/a", "na", "null", "none", "nil", "-", "--", "—", "/",
];

const CLAUSE_PREFIXES: &[&str] = &[
    "不得", "不能", "不可", "不要", "应当", "应该", "必须", "需要", "可以", "包含", "含有",
    "长度", "格式", "规则", "要求", "说明", "设置", "修改", "用于", "是指", "即为", "属于",
];

struct ContactExtraPatterns {
    /// 8-char NEV plates (small & large) + 7-char standard/special plates.
    plate: Regex,
    /// Labels that introduce a nickname (may contain Chinese, emoji, spaces, punctuation when quoted).
    nickname_label: Regex,
    /// Labels that introduce an account ID / username / login name.
    account_label: Regex,
    /// Bare `微信：` / `QQ：` fallback requiring an ASCII-like ID value.
    bare_im_label: Regex,
    email_like: Regex,
}

fn patterns() -> &'static ContactExtraPatterns {
    static PATTERNS: OnceLock<ContactExtraPatterns> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        // Order matters inside the alternation: 8-char NEV first, then 7-char standard, then 7-char special.
        let plate_re = format!(
            "[{PROVINCES}][A-HJ-NP-Z][·•\\- ]?(?:[DF][A-HJ-NP-Z0-9][0-9]{{4}}|[0-9]{{5}}[DF]|[A-HJ-NP-Z0-9]{{5}}|[A-HJ-NP-Z0-9]{{4}}[挂学警港澳])"
        );
        ContactExtraPatterns {
            plate: Regex::new(&plate_re).unwrap(),
            nickname_label: Regex::new(
                r"(?:微信昵称|快手昵称|抖音昵称|小红书昵称|微博昵称|QQ昵称|qq昵称|B站昵称|b站昵称|钉钉昵称|支付宝昵称|淘宝昵称|知乎昵称|贴吧昵称|账号昵称|帐号昵称|用户昵称|平台昵称|群昵称|昵称|网名)[ \t]*(?:[：:=]|为)[ \t]*",
            )
            .unwrap(),
            account_label: Regex::new(
                r"(?:微信账号|微信帐号|微信号|微信ID|微信id|快手账号|快手帐号|快手号|快手ID|快手id|抖音账号|抖音帐号|抖音号|抖音ID|抖音id|小红书账号|小红书号|小红书ID|小红书id|微博账号|微博号|QQ账号|QQ帐号|QQ号|qq账号|qq号|B站账号|B站号|b站号|登录账号|登录帐号|登陆账号|登陆名|登录名|用户名|账号名|帐号名|会员名)[ \t]*(?:[：:=]|为)[ \t]*",
            )
            .unwrap(),
            bare_im_label: Regex::new(r"(?:微信|QQ|qq)[ \t]*[：:=][ \t]*").unwrap(),
            email_like: Regex::new(r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$").unwrap(),
        }
    })
}

fn is_han(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

fn prev_char(text: &str, at: usize) -> Option<char> {
    text[..at].chars().next_back()
}

fn next_char(text: &str, at: usize) -> Option<char> {
    text[at..].chars().next()
}

fn is_ascii_ident(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn is_non_value(s: &str) -> bool {
    let lower = s.trim().to_ascii_lowercase();
    NON_VALUES.iter().any(|&v| v == lower)
}

fn looks_like_clause(s: &str) -> bool {
    CLAUSE_PREFIXES.iter().any(|p| s.starts_with(p))
}

fn closing_quote(open: char) -> Option<char> {
    match open {
        '“' => Some('”'),
        '"' => Some('"'),
        '\'' => Some('\''),
        '「' => Some('」'),
        '『' => Some('』'),
        '《' => Some('》'),
        '【' => Some('】'),
        _ => None,
    }
}

fn is_unquoted_value_delimiter(c: char) -> bool {
    matches!(
        c,
        '\r' | '\n'
            | '\t'
            | '，'
            | ','
            | '。'
            | '；'
            | ';'
            | '、'
            | '！'
            | '!'
            | '？'
            | '?'
            | '）'
            | ')'
            | '】'
            | ']'
            | '”'
            | '"'
            | '」'
            | '』'
            | '》'
            | '|'
            | '｜'
            | '<'
            | '>'
    )
}

/// Checks whether a label match starts cleanly (not inside a longer ASCII word like `myQQ:`).
fn has_clean_label_left_boundary(text: &str, start: usize, label: &str) -> bool {
    let Some(first) = label.chars().next() else {
        return false;
    };
    if first.is_ascii_alphabetic() {
        return !prev_char(text, start).is_some_and(is_ascii_ident);
    }
    true
}

/// Extracts the value immediately after `val_start` in `text`.
/// Returns `(start, end, is_quoted)` if a valid value span is found.
fn extract_labelled_value(
    text: &str,
    val_start: usize,
    allow_cjk: bool,
    max_unquoted_chars: usize,
) -> Option<(usize, usize, bool)> {
    let rest = &text[val_start..];
    let first = rest.chars().next()?;

    // Case 1: Quoted value — extract content inside matching quotes (excluding the quotes).
    if let Some(close) = closing_quote(first) {
        let inner_start = val_start + first.len_utf8();
        let inner_rest = &text[inner_start..];
        let mut inner_end = None;
        let mut char_count = 0usize;
        for (idx, c) in inner_rest.char_indices() {
            if c == '\r' || c == '\n' {
                break;
            }
            if c == close {
                inner_end = Some(inner_start + idx);
                break;
            }
            char_count += 1;
            if char_count > 36 {
                break;
            }
        }
        let end = inner_end?;
        let trimmed = text[inner_start..end].trim();
        if trimmed.is_empty() {
            return None;
        }
        let lead_trim = text[inner_start..end].len() - text[inner_start..end].trim_start().len();
        let s = inner_start + lead_trim;
        let e = s + trimmed.len();
        return Some((s, e, true));
    }

    // Case 2: Unquoted value.
    if is_unquoted_value_delimiter(first) || first == '：' || first == ':' {
        return None;
    }

    if !allow_cjk {
        // ASCII account ID (e.g., `wx_abc123`, `dy_88201`, `123456789`, `user.name-01`).
        let mut end_rel = 0usize;
        for (idx, c) in rest.char_indices() {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '@') {
                end_rel = idx + c.len_utf8();
            } else {
                break;
            }
        }
        let mut raw = &rest[..end_rel];
        // Trim trailing dots/hyphens that belong to sentence punctuation.
        while let Some(last) = raw.chars().next_back() {
            if matches!(last, '.' | '-' | '_') && raw.ends_with('.') {
                raw = &raw[..raw.len() - last.len_utf8()];
            } else {
                break;
            }
        }
        if raw.len() < 3 || raw.len() > 40 {
            return None;
        }
        if !raw.bytes().any(|b| b.is_ascii_alphanumeric()) {
            return None;
        }
        // Must not break off halfway into another ASCII word/path.
        let end = val_start + raw.len();
        if next_char(text, end).is_some_and(|c| c.is_ascii_alphanumeric() || c == '/') {
            return None;
        }
        return Some((val_start, end, false));
    }

    // Allow CJK + ASCII + common nickname symbols until clean delimiter.
    let mut end_rel = 0usize;
    let mut prev_was_space = false;
    let mut char_count = 0usize;
    let mut iter = rest.char_indices().peekable();
    while let Some((idx, c)) = iter.next() {
        if is_unquoted_value_delimiter(c) {
            break;
        }
        if c == ' ' {
            if prev_was_space {
                // Two spaces act as a column separator in tables/lists.
                break;
            }
            // Look ahead: if the next token contains `：` or `:` within 8 chars, this space starts the next field!
            let after_space = &rest[idx + 1..];
            let next_field = after_space
                .chars()
                .take(8)
                .any(|ch| ch == '：' || ch == ':');
            if next_field || after_space.starts_with(' ') {
                break;
            }
            prev_was_space = true;
            end_rel = idx + 1;
            continue;
        }
        // Stop before another embedded field colon (e.g. `山川湖海微信号：` -> don't swallow).
        if c == '：' || c == ':' {
            return None;
        }
        prev_was_space = false;
        char_count += 1;
        if char_count > max_unquoted_chars {
            // Overlong unquoted run usually means prose rather than a nickname/username.
            return None;
        }
        end_rel = idx + c.len_utf8();
    }

    let raw = rest[..end_rel].trim_end();
    if raw.is_empty() {
        return None;
    }
    Some((val_start, val_start + raw.len(), false))
}

fn overlaps_any(range: (usize, usize), claimed: &[(usize, usize)]) -> bool {
    claimed
        .iter()
        .any(|&(s, e)| !(range.1 <= s || range.0 >= e))
}

pub fn find_license_plate_spans(text: &str, whitelist: &HashSet<String>) -> Vec<Span> {
    let p = patterns();
    let mut spans = Vec::new();

    for m in p.plate.find_iter(text) {
        let start = m.start();
        let end = m.end();
        let val = m.as_str();

        // Left boundary: cannot glue onto an ASCII alphanumeric (e.g. `ABC浙A12345`).
        if prev_char(text, start).is_some_and(|c| c.is_ascii_alphanumeric()) {
            continue;
        }
        // Right boundary: cannot glue onto another ASCII alphanumeric (e.g. `浙A123456`).
        if next_char(text, end).is_some_and(|c| c.is_ascii_alphanumeric()) {
            continue;
        }
        // Trailing special plate suffix (`挂学警港澳`) cannot be the start of a Chinese word like `学生/警察/港口`.
        if let Some(last) = val.chars().next_back() {
            if "挂学警港澳".contains(last) && next_char(text, end).is_some_and(is_han) {
                continue;
            }
        }
        // Must contain at least one digit to prevent false positives on arbitrary letter strings.
        if !val.bytes().any(|b| b.is_ascii_digit()) {
            continue;
        }
        // Strip leading/trailing whitespace just in case (separator is only internal).
        if whitelist.contains(val) {
            continue;
        }

        spans.push(Span {
            start,
            end,
            text: val.to_string(),
            category: EntityCategory::LicensePlate,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        });
    }

    spans
}

pub fn find_social_account_spans(
    text: &str,
    whitelist: &HashSet<String>,
    skip_emails: bool,
) -> Vec<Span> {
    let p = patterns();
    let mut spans = Vec::new();
    let mut claimed: Vec<(usize, usize)> = Vec::new();

    // 1. Nickname labels (CJK / mixed / quoted allowed).
    for m in p.nickname_label.find_iter(text) {
        if !has_clean_label_left_boundary(text, m.start(), m.as_str()) {
            continue;
        }
        let Some((s, e, is_quoted)) = extract_labelled_value(text, m.end(), true, 24) else {
            continue;
        };
        let val = &text[s..e];
        if (!is_quoted && (is_non_value(val) || looks_like_clause(val)))
            || whitelist.contains(val)
            || overlaps_any((s, e), &claimed)
        {
            continue;
        }
        // Single punctuation or single common stop-word without quotes is likely noise.
        if !is_quoted
            && val.chars().count() == 1
            && !val.chars().next().is_some_and(|c| is_han(c) || c.is_ascii_alphanumeric())
        {
            continue;
        }
        claimed.push((s, e));
        spans.push(Span {
            start: s,
            end: e,
            text: val.to_string(),
            category: EntityCategory::Account,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        });
    }

    // 2. Explicit account / username / login-name labels.
    for m in p.account_label.find_iter(text) {
        if !has_clean_label_left_boundary(text, m.start(), m.as_str()) {
            continue;
        }
        let label = m.as_str();
        // Usernames / login names may be Chinese or mixed; platform IDs (微信号/抖音号/快手号/QQ号)
        // allow CJK only when quoted or concise non-clause values.
        let is_user_login = label.contains("用户名")
            || label.contains("登录")
            || label.contains("登陆")
            || label.contains("账号名")
            || label.contains("帐号名")
            || label.contains("会员名");

        let extracted = extract_labelled_value(text, m.end(), false, 32)
            .or_else(|| {
                // Allow quoted or CJK username/ID values.
                let res = extract_labelled_value(text, m.end(), true, 24)?;
                if is_user_login || res.2 {
                    Some(res)
                } else {
                    // For `抖音号：` / `快手号：` / `微信号：`, accept unquoted CJK/mixed value only if concise (2..=20 chars).
                    let val = &text[res.0..res.1];
                    let len = val.chars().count();
                    if (2..=20).contains(&len) {
                        Some(res)
                    } else {
                        None
                    }
                }
            });

        let Some((s, e, is_quoted)) = extracted else {
            continue;
        };
        let val = &text[s..e];
        if (!is_quoted && (is_non_value(val) || looks_like_clause(val)))
            || whitelist.contains(val)
            || overlaps_any((s, e), &claimed)
        {
            continue;
        }
        if skip_emails && p.email_like.is_match(val) {
            continue;
        }
        claimed.push((s, e));
        spans.push(Span {
            start: s,
            end: e,
            text: val.to_string(),
            category: EntityCategory::Account,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        });
    }

    // 3. Bare `微信：` / `QQ：` labels (strict ASCII ID only, avoiding `微信：已通知`).
    for m in p.bare_im_label.find_iter(text) {
        if !has_clean_label_left_boundary(text, m.start(), m.as_str()) {
            continue;
        }
        // Skip if this is the tail of an already-matched longer label like `企业微信：`.
        let Some((s, e, _)) = extract_labelled_value(text, m.end(), false, 32) else {
            continue;
        };
        let val = &text[s..e];
        if is_non_value(val)
            || whitelist.contains(val)
            || overlaps_any((s, e), &claimed)
            || (skip_emails && p.email_like.is_match(val))
        {
            continue;
        }
        claimed.push((s, e));
        spans.push(Span {
            start: s,
            end: e,
            text: val.to_string(),
            category: EntityCategory::Account,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        });
    }

    spans
}

pub fn find_contact_extra_spans(
    text: &str,
    opts: ContactExtraRuleOptions,
    whitelist: &HashSet<String>,
    skip_emails: bool,
) -> Vec<Span> {
    let mut spans = Vec::new();
    if opts.license_plate {
        spans.extend(find_license_plate_spans(text, whitelist));
    }
    if opts.social_account {
        spans.extend(find_social_account_spans(text, whitelist, skip_emails));
    }
    spans
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_blue_and_nev_license_plates() {
        let text = "蓝牌 浙A12345、粤B·88K99，新能源 粤DD12345、浙AF01234、苏A12345D，教练车 沪B1234学，不误伤 浙A12345学生 和 浙A123456。";
        let hits: Vec<String> = find_license_plate_spans(text, &HashSet::new())
            .into_iter()
            .map(|s| s.text)
            .collect();
        assert_eq!(
            hits,
            vec!["浙A12345", "粤B·88K99", "粤DD12345", "浙AF01234", "苏A12345D", "沪B1234学", "浙A12345"]
        );
    }

    #[test]
    fn rejects_plate_false_positives() {
        let text = "编号ABC浙A12345、纯字母京AAPPLE、截断沪B1234学生证、过长浙A1234567。";
        let hits = find_license_plate_spans(text, &HashSet::new());
        assert!(hits.is_empty(), "unexpected plate hits: {hits:?}");
    }

    #[test]
    fn recognizes_nicknames_and_social_accounts() {
        let text = "微信昵称：山川湖海，微信号：wx_shanchuan88；快手昵称：风起江南，快手号：ks668899；抖音昵称：“快乐小王（杭州）”，抖音号：dy_88201；用户名：张小三，登录名：admin_hz01，微信：wuming_ai。";
        let hits: Vec<String> = find_social_account_spans(text, &HashSet::new(), true)
            .into_iter()
            .map(|s| s.text)
            .collect();
        assert_eq!(
            hits,
            vec![
                "山川湖海",
                "风起江南",
                "快乐小王（杭州）",
                "wx_shanchuan88",
                "ks668899",
                "dy_88201",
                "张小三",
                "admin_hz01",
                "wuming_ai",
            ]
        );
    }

    #[test]
    fn skips_placeholders_and_clauses_for_nicknames() {
        let text = "微信昵称：无，抖音昵称：暂无，登录名：未填写，昵称：不得包含敏感字样，微信：已通知对方。";
        let hits = find_social_account_spans(text, &HashSet::new(), true);
        assert!(hits.is_empty(), "unexpected account hits: {hits:?}");
    }

    #[test]
    fn respects_email_rule_priority_for_login_email() {
        let text = "登录名：alice@example.com，用户名：bob_01";
        let hits_skip: Vec<String> = find_social_account_spans(text, &HashSet::new(), true)
            .into_iter()
            .map(|s| s.text)
            .collect();
        assert_eq!(hits_skip, vec!["bob_01"]);

        let hits_keep: Vec<String> = find_social_account_spans(text, &HashSet::new(), false)
            .into_iter()
            .map(|s| s.text)
            .collect();
        assert_eq!(hits_keep, vec!["alice@example.com", "bob_01"]);
    }
}
