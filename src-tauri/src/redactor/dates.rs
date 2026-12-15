//! Deterministic date recognition (L2). Mirrored by `src/utils/dateRules.ts` for browser preview.
//!
//! Covers three independently toggleable granularities:
//! - `Year`: standalone years (`2025年`, `二〇二五年`) and cross-year ranges (`2020-2021年`), rendered as `〔年01〕`.
//! - `YearMonth`: year-month expressions (`2021年9月`, `2026-12`), rendered as `〔日01〕`.
//! - `Full`: full dates and month-day dates (`2026年12月14日`, `3月15日`, `2026-12-14`), rendered as `〔日01〕`.
//!
//! When `Year` is enabled while a longer granularity (`YearMonth` or `Full`) is disabled, the year
//! prefix inside that longer Chinese date is still redacted as `〔年01〕` (e.g. `2021年11月` -> `〔年01〕11月`).
//! Conversely, `YearMonth` never slices the prefix off a disabled `Full` date (so `2026年12月14日` never becomes `〔日01〕14日`).

use crate::domain::{EntityCategory, MatchSource, Span};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DateRuleOptions {
    pub year: bool,
    pub year_month: bool,
    pub full: bool,
}

impl DateRuleOptions {
    pub fn any(self) -> bool {
        self.year || self.year_month || self.full
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DateGranularity {
    Full,
    YearMonth,
    Year,
}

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
fn patterns() -> &'static [(DateGranularity, Boundary, Regex)] {
    static PATTERNS: OnceLock<Vec<(DateGranularity, Boundary, Regex)>> = OnceLock::new();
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
                DateGranularity::Full,
                Boundary::CnDigits,
                format!("{Y}{WS}{TO}{WS}{Y}{WS}年{WS}(?:{M}|元){WS}月{WS}{cn_day}"),
            ),
            (
                DateGranularity::Full,
                Boundary::CnDigits,
                format!("(?:(?:{Y}|[0-9]{{2}}){WS}年{WS})?(?:{M}|元){WS}月{WS}{cn_day}"),
            ),
            (
                DateGranularity::Full,
                Boundary::CnNumerals,
                format!("(?:{CN_Y}{WS}年{WS})?{CN_M}{WS}月{WS}{CN_D}{WS}[日号](?:{WS}{TO}{WS}{CN_D}{WS}[日号])?"),
            ),
            (
                DateGranularity::YearMonth,
                Boundary::CnDigits,
                format!("{Y}{WS}{TO}{WS}{Y}{WS}年{WS}(?:{M}|元){WS}月"),
            ),
            (
                DateGranularity::YearMonth,
                Boundary::CnDigits,
                format!("{Y}{WS}年{WS}{M}{WS}月?{WS}{TO}{WS}{M}{WS}月"),
            ),
            (DateGranularity::YearMonth, Boundary::CnDigits, format!("{Y}{WS}年{WS}(?:{M}|元){WS}月")),
            (DateGranularity::YearMonth, Boundary::CnNumerals, format!("{CN_Y}{WS}年{WS}{CN_M}{WS}月")),
            (DateGranularity::Year, Boundary::CnDigits, format!("{Y}{WS}{TO}{WS}{Y}{WS}年")),
            (DateGranularity::Year, Boundary::CnDigits, format!("{Y}{WS}年")),
            (DateGranularity::Year, Boundary::CnNumerals, format!("{CN_Y}{WS}年")),
            (
                DateGranularity::Full,
                Boundary::Numeric,
                format!(
                    r"{Y}(?:-{M}-{D}(?:{WS}[~～至到]{WS}{M}-{D})?|/{M}/{D}(?:{WS}{TO}{WS}{M}/{D})?|\.{M}\.{D}(?:{WS}{TO}{WS}{M}\.{D})?)"
                ),
            ),
            (
                DateGranularity::Full,
                Boundary::Compact,
                format!("{Y}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])"),
            ),
            (
                DateGranularity::YearMonth,
                Boundary::Numeric,
                format!(r"{Y}\.{M}{WS}{TO}{WS}(?:{Y}\.{M}|今)"),
            ),
            (DateGranularity::YearMonth, Boundary::YearMonth, format!("{Y}[-/](?:0[1-9]|1[0-2])")),
            (DateGranularity::Full, Boundary::YearLast, format!("{D}/{D}/{Y}")),
            (
                DateGranularity::Full,
                Boundary::English,
                format!(r"(?i){MON}[ \t]*{D}(?:st|nd|rd|th)?,?[ \t]*{Y}"),
            ),
            (
                DateGranularity::Full,
                Boundary::English,
                format!(r"(?i){D}(?:st|nd|rd|th)?[ \t-]*(?:of[ \t]+)?{MON},?[ \t-]*{Y}"),
            ),
            (DateGranularity::YearMonth, Boundary::English, format!(r"(?i){MON},?[ \t]+{Y}")),
        ];
        sources
            .into_iter()
            .map(|(g, b, src)| (g, b, Regex::new(&src).unwrap()))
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

pub fn find_date_spans(
    text: &str,
    opts: DateRuleOptions,
    whitelist: &HashSet<String>,
) -> Vec<Span> {
    if !opts.any() {
        return Vec::new();
    }
    let mut claimed: Vec<(usize, usize)> = Vec::new();
    let mut disabled_full: Vec<(usize, usize)> = Vec::new();
    let mut spans = Vec::new();
    for (granularity, kind, regex) in patterns() {
        let enabled = match granularity {
            DateGranularity::Full => opts.full,
            DateGranularity::YearMonth => opts.year_month,
            DateGranularity::Year => opts.year,
        };
        if !enabled && *granularity != DateGranularity::Full {
            continue;
        }
        for m in regex.find_iter(text) {
            let (start, end) = (m.start(), m.end());
            if claimed.iter().any(|&(s, e)| start < e && s < end)
                || !has_clean_boundary(*kind, text, start, end)
            {
                continue;
            }
            if !enabled {
                // Disabled `Full` date still shields `YearMonth` from slicing `2026年12月14日`
                // into `〔日01〕14日`, while letting `Year` redact its `2026年` prefix as `〔年01〕`.
                disabled_full.push((start, end));
                continue;
            }
            if *granularity == DateGranularity::YearMonth
                && disabled_full.iter().any(|&(s, e)| start < e && s < end)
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
                custom_code: if *granularity == DateGranularity::Year {
                    Some("年".to_string())
                } else {
                    None
                },
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }
    spans
}
