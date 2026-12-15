//! Deterministic date recognition (L2). Mirrored by `src/utils/dateRules.ts` for browser preview.
//!
//! Covers full dates, year-month dates, standalone years (`2025年`, `二〇二五年`), and cross-year
//! ranges (`2020年至2021年9月`, `2020-2021年`). Standalone clock times and bare 4-digit numbers
//! without `年` are intentionally left alone.

use crate::domain::{EntityCategory, MatchSource, Span};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Clone, Copy)]
enum Boundary {
    /// `2026年12月14日`
    CnDigits,
    /// `二〇二六年十二月十四日`
    CnNumerals,
    /// `2026-12-14`, `2026.12.14`
    Numeric,
    /// `20261214`
    Compact,
    /// `2026-12`
    YearMonth,
    /// `14/12/2026`
    YearLast,
    /// `Dec 14, 2026`
    English,
}

/// Ordered by precedence: a later pattern never claims text an earlier one already matched, so
/// `2026年3月至5月10日` yields two full dates instead of swallowing `5月` and leaking `10日`.
fn patterns() -> &'static [(Boundary, Regex)] {
    static PATTERNS: OnceLock<Vec<(Boundary, Regex)>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        const WS: &str = r"[ \t\u{3000}]*";
        const TO: &str = r"[-—–~～至到]+";
        const M: &str = r"(?:1[0-2]|0?[1-9])";
        const D: &str = r"(?:3[01]|[12][0-9]|0?[1-9])";
        const Y: &str = r"(?:19|20)[0-9]{2}";
        const CN_Y: &str = r"[一二][〇零○一二三四五六七八九]{3}";
        const CN_M: &str = r"(?:十[一二]?|[一二三四五六七八九正元腊])";
        const CN_D: &str =
            r"(?:三十一?|初十|[一二]?十[一二三四五六七八九]?|廿[一二三四五六七八九]?|初?[一二三四五六七八九])";
        const MON: &str = r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?";

        let cn_day = format!("{D}(?:{WS}{TO}{WS}{D})?{WS}[日号](?:{WS}{TO}{WS}{D}{WS}[日号])?");
        let sources = [
            (
                Boundary::CnDigits,
                format!("{Y}{WS}{TO}{WS}{Y}{WS}年{WS}(?:{M}|元){WS}月{WS}{cn_day}"),
            ),
            (
                Boundary::CnDigits,
                format!("(?:(?:{Y}|[0-9]{{2}}){WS}年{WS})?(?:{M}|元){WS}月{WS}{cn_day}"),
            ),
            (
                Boundary::CnNumerals,
                format!("(?:{CN_Y}{WS}年{WS})?{CN_M}{WS}月{WS}{CN_D}{WS}[日号](?:{WS}{TO}{WS}{CN_D}{WS}[日号])?"),
            ),
            (
                Boundary::CnDigits,
                format!("{Y}{WS}{TO}{WS}{Y}{WS}年{WS}(?:{M}|元){WS}月"),
            ),
            (
                Boundary::CnDigits,
                format!("{Y}{WS}年{WS}{M}{WS}月?{WS}{TO}{WS}{M}{WS}月"),
            ),
            (Boundary::CnDigits, format!("{Y}{WS}年{WS}(?:{M}|元){WS}月")),
            (Boundary::CnNumerals, format!("{CN_Y}{WS}年{WS}{CN_M}{WS}月")),
            (Boundary::CnDigits, format!("{Y}{WS}{TO}{WS}{Y}{WS}年")),
            (Boundary::CnDigits, format!("{Y}{WS}年")),
            (Boundary::CnNumerals, format!("{CN_Y}{WS}年")),
            (
                Boundary::Numeric,
                format!(
                    r"{Y}(?:-{M}-{D}(?:{WS}[~～至到]{WS}{M}-{D})?|/{M}/{D}(?:{WS}{TO}{WS}{M}/{D})?|\.{M}\.{D}(?:{WS}{TO}{WS}{M}\.{D})?)"
                ),
            ),
            (
                Boundary::Compact,
                format!("{Y}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])"),
            ),
            (
                Boundary::Numeric,
                format!(r"{Y}\.{M}{WS}{TO}{WS}(?:{Y}\.{M}|今)"),
            ),
            (Boundary::YearMonth, format!("{Y}[-/](?:0[1-9]|1[0-2])")),
            (Boundary::YearLast, format!("{D}/{D}/{Y}")),
            (
                Boundary::English,
                format!(r"(?i){MON}[ \t]*{D}(?:st|nd|rd|th)?,?[ \t]*{Y}"),
            ),
            (
                Boundary::English,
                format!(r"(?i){D}(?:st|nd|rd|th)?[ \t-]*(?:of[ \t]+)?{MON},?[ \t-]*{Y}"),
            ),
            (Boundary::English, format!(r"(?i){MON},?[ \t]+{Y}")),
        ];
        sources
            .into_iter()
            .map(|(b, src)| (b, Regex::new(&src).unwrap()))
            .collect()
    })
}

fn is_cn_numeral(c: char) -> bool {
    "〇零○一二三四五六七八九十廿百千".contains(c)
}

fn has_clean_boundary(kind: Boundary, text: &str, start: usize, end: usize) -> bool {
    let mut before = text[..start].chars().rev();
    let mut after = text[end..].chars();
    let prev = before.next();
    let prev2 = before.next();
    let next = after.next();
    let next2 = after.next();

    let is_digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit());
    let is_word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());

    match kind {
        Boundary::CnDigits => !is_digit(prev),
        Boundary::CnNumerals => !prev.is_some_and(is_cn_numeral),
        Boundary::Numeric => {
            // `2026.12.14.3` is a version or address, not a date.
            !is_word(prev) && !is_digit(next) && !(next == Some('.') && is_digit(next2))
        }
        Boundary::Compact => {
            // `021-20261214` is a landline number; `20260101-20261231` is a date range.
            let area_code = prev == Some('-') && {
                let run = text[..start - 1]
                    .chars()
                    .rev()
                    .take_while(char::is_ascii_digit)
                    .count();
                (3..=4).contains(&run)
            };
            !is_word(prev)
                && !is_word(next)
                && !area_code
                && !(matches!(prev, Some('.' | ',')) && is_digit(prev2))
                && !(matches!(next, Some('.' | ',')) && is_digit(next2))
                && !matches!(next, Some('元' | '万' | '亿' | '%'))
        }
        Boundary::YearMonth => {
            // Reject contract numbers such as `HT-2026-12` or `2026-12号`.
            let sep = text[start..end].chars().nth(4);
            !is_word(prev)
                && !(matches!(prev, Some('-' | '/' | '.')) && !is_digit(prev2))
                && !is_word(next)
                && next != Some('号')
                && !((next == sep || next == Some('.')) && is_digit(next2))
        }
        Boundary::YearLast => {
            !is_word(prev) && prev != Some('/') && !is_digit(next) && next != Some('/')
        }
        Boundary::English => !is_word(prev) && !is_word(next),
    }
}

pub fn find_date_spans(text: &str, whitelist: &HashSet<String>) -> Vec<Span> {
    let mut claimed: Vec<(usize, usize)> = Vec::new();
    let mut spans = Vec::new();
    for (kind, regex) in patterns() {
        for m in regex.find_iter(text) {
            let (start, end) = (m.start(), m.end());
            if claimed.iter().any(|&(s, e)| start < e && s < end)
                || !has_clean_boundary(*kind, text, start, end)
            {
                continue;
            }
            claimed.push((start, end));
            if whitelist.contains(m.as_str()) {
                continue;
            }
            spans.push(Span {
                start,
                end,
                text: m.as_str().to_string(),
                category: EntityCategory::Date,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }
    spans
}
