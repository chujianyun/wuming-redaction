//! Deterministic date recognition (L2). Mirrored by `src/utils/dateRules.ts` for browser preview.
//!
//! Two-stage design:
//! 1. Recognition ONLY matches standard date expressions (`YearOnly`, `YearMonth`, `FullYMD`, `MonthDay`),
//!    so non-dates like `为期3个月` or `第5日` are never falsely matched.
//! 2. Three orthogonal component switches (`year`, `month`, `day`) decide whether a matched date
//!    contains any enabled component to redact; the rendering layer (synthetic / placeholder / mask)
//!    redacts ONLY the enabled components while preserving disabled components.

use crate::domain::{EntityCategory, MatchSource, Span};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DateRuleOptions {
    pub year: bool,
    pub month: bool,
    pub day: bool,
}

impl Default for DateRuleOptions {
    fn default() -> Self {
        Self {
            year: true,
            month: true,
            day: true,
        }
    }
}

impl DateRuleOptions {
    pub fn any(self) -> bool {
        self.year || self.month || self.day
    }

    pub fn all(self) -> bool {
        self.year && self.month && self.day
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DateKind {
    /// Has year, month, and day (`2026年12月14日`, `2026-12-14`, `Dec 14, 2026`).
    FullYmd,
    /// Has month and day only (`3月15日`, `12月14号`, `十二月十四日`).
    MonthDay,
    /// Has year and month (`2021年9月`, `2026-12`, `March 2024`).
    YearMonth,
    /// Has year only (`2025年`, `二〇二六年`, `2020-2021年`).
    YearOnly,
}

impl DateKind {
    fn enabled(self, opts: DateRuleOptions) -> bool {
        match self {
            DateKind::FullYmd => opts.year || opts.month || opts.day,
            DateKind::MonthDay => opts.month || opts.day,
            DateKind::YearMonth => opts.year || opts.month,
            DateKind::YearOnly => opts.year,
        }
    }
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
fn patterns() -> &'static [(DateKind, Boundary, Regex)] {
    static PATTERNS: OnceLock<Vec<(DateKind, Boundary, Regex)>> = OnceLock::new();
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
            // Full YMD (year + month + day)
            (
                DateKind::FullYmd,
                Boundary::CnDigits,
                format!("{Y}{WS}{TO}{WS}{Y}{WS}年{WS}(?:{M}|元){WS}月{WS}{cn_day}"),
            ),
            (
                DateKind::FullYmd,
                Boundary::CnDigits,
                format!("(?:{Y}|[0-9]{{2}}){WS}年{WS}(?:{M}|元){WS}月{WS}{cn_day}"),
            ),
            (
                DateKind::FullYmd,
                Boundary::CnNumerals,
                format!("{CN_Y}{WS}年{WS}{CN_M}{WS}月{WS}{CN_D}{WS}[日号](?:{WS}{TO}{WS}{CN_D}{WS}[日号])?"),
            ),
            // Month-Day only (no year prefix)
            (
                DateKind::MonthDay,
                Boundary::CnDigits,
                format!("(?:{M}|元){WS}月{WS}{cn_day}"),
            ),
            (
                DateKind::MonthDay,
                Boundary::CnNumerals,
                format!("{CN_M}{WS}月{WS}{CN_D}{WS}[日号](?:{WS}{TO}{WS}{CN_D}{WS}[日号])?"),
            ),
            // Year-Month (Chinese)
            (
                DateKind::YearMonth,
                Boundary::CnDigits,
                format!("{Y}{WS}{TO}{WS}{Y}{WS}年{WS}(?:{M}|元){WS}月"),
            ),
            (
                DateKind::YearMonth,
                Boundary::CnDigits,
                format!("{Y}{WS}年{WS}{M}{WS}月?{WS}{TO}{WS}{M}{WS}月"),
            ),
            (DateKind::YearMonth, Boundary::CnDigits, format!("{Y}{WS}年{WS}(?:{M}|元){WS}月")),
            (DateKind::YearMonth, Boundary::CnNumerals, format!("{CN_Y}{WS}年{WS}{CN_M}{WS}月")),
            // YearOnly (Chinese)
            (DateKind::YearOnly, Boundary::CnDigits, format!("{Y}{WS}{TO}{WS}{Y}{WS}年")),
            (DateKind::YearOnly, Boundary::CnDigits, format!("{Y}{WS}年")),
            (DateKind::YearOnly, Boundary::CnNumerals, format!("{CN_Y}{WS}年")),
            // Numeric & English dates
            (
                DateKind::FullYmd,
                Boundary::Numeric,
                format!(
                    r"{Y}(?:-{M}-{D}(?:{WS}[~～至到]{WS}{M}-{D})?|/{M}/{D}(?:{WS}{TO}{WS}{M}/{D})?|\.{M}\.{D}(?:{WS}{TO}{WS}{M}\.{D})?)"
                ),
            ),
            (
                DateKind::FullYmd,
                Boundary::Compact,
                format!("{Y}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])"),
            ),
            (
                DateKind::YearMonth,
                Boundary::Numeric,
                format!(r"{Y}\.{M}{WS}{TO}{WS}(?:{Y}\.{M}|今)"),
            ),
            (DateKind::YearMonth, Boundary::YearMonth, format!("{Y}[-/](?:0[1-9]|1[0-2])")),
            (DateKind::FullYmd, Boundary::YearLast, format!("{D}/{D}/{Y}")),
            (
                DateKind::FullYmd,
                Boundary::English,
                format!(r"(?i){MON}[ \t]*{D}(?:st|nd|rd|th)?,?[ \t]*{Y}"),
            ),
            (
                DateKind::FullYmd,
                Boundary::English,
                format!(r"(?i){D}(?:st|nd|rd|th)?[ \t-]*(?:of[ \t]+)?{MON},?[ \t-]*{Y}"),
            ),
            (DateKind::YearMonth, Boundary::English, format!(r"(?i){MON},?[ \t]+{Y}")),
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
    let mut spans = Vec::new();
    for (kind, boundary, regex) in patterns() {
        for m in regex.find_iter(text) {
            let (start, end) = (m.start(), m.end());
            if claimed.iter().any(|&(s, e)| start < e && s < end)
                || !has_clean_boundary(*boundary, text, start, end)
            {
                continue;
            }
            // Always claim standard date spans in precedence order so a disabled date kind
            // (e.g. `3月15日` when only `year=true`) cannot be sub-sliced by later patterns.
            claimed.push((start, end));
            if !kind.enabled(opts) {
                continue;
            }
            if whitelist.contains(m.as_str()) {
                continue;
            }
            spans.push(Span {
                start,
                end,
                text: m.as_str().to_string(),
                category: EntityCategory::Date,
                custom_code: if *kind == DateKind::YearOnly {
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

/// For the unique sandwich placeholder combination (`year=true, month=false, day=true`),
/// splits a full YMD regex `Span` into two independent standard sub-spans (`year` + `day`)
/// leaving the month literal untouched in between, so each mapping remains a single standard
/// placeholder token and enjoys full LLM fuzzy restoration tolerance.
pub fn split_sandwich_date_span(span: &Span) -> Option<(Span, Span)> {
    if span.category != EntityCategory::Date || span.source != MatchSource::Regex {
        return None;
    }
    let text = span.text.as_str();
    static CN_YMD: OnceLock<Regex> = OnceLock::new();
    let cn_re = CN_YMD.get_or_init(|| {
        Regex::new(r"^((?:(?:19|20)[0-9]{2}|[0-9]{2})[ \t\u{3000}]*年)([ \t\u{3000}]*(?:1[0-2]|0?[1-9]|元)[ \t\u{3000}]*月[ \t\u{3000}]*)((?:3[01]|[12][0-9]|0?[1-9])[ \t\u{3000}]*[日号])$").unwrap()
    });
    if let Some(c) = cn_re.captures(text) {
        let y_m = c.get(1)?;
        let d_m = c.get(3)?;
        return Some((
            Span {
                start: span.start + y_m.start(),
                end: span.start + y_m.end(),
                text: y_m.as_str().to_string(),
                category: EntityCategory::Date,
                custom_code: Some("年".to_string()),
                source: MatchSource::Regex,
                confidence: span.confidence,
            },
            Span {
                start: span.start + d_m.start(),
                end: span.start + d_m.end(),
                text: d_m.as_str().to_string(),
                category: EntityCategory::Date,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: span.confidence,
            },
        ));
    }

    static CN_NUM_YMD: OnceLock<Regex> = OnceLock::new();
    let cn_num_re = CN_NUM_YMD.get_or_init(|| {
        Regex::new(r"^([一二][〇零○一二三四五六七八九]{3}[ \t\u{3000}]*年)([ \t\u{3000}]*(?:十[一二]?|[一二三四五六七八九正元腊])[ \t\u{3000}]*月[ \t\u{3000}]*)((?:三十一?|初十|[一二]?十[一二三四五六七八九]?|廿[一二三四五六七八九]?|初?[一二三四五六七八九])[ \t\u{3000}]*[日号])$").unwrap()
    });
    if let Some(c) = cn_num_re.captures(text) {
        let y_m = c.get(1)?;
        let d_m = c.get(3)?;
        return Some((
            Span {
                start: span.start + y_m.start(),
                end: span.start + y_m.end(),
                text: y_m.as_str().to_string(),
                category: EntityCategory::Date,
                custom_code: Some("年".to_string()),
                source: MatchSource::Regex,
                confidence: span.confidence,
            },
            Span {
                start: span.start + d_m.start(),
                end: span.start + d_m.end(),
                text: d_m.as_str().to_string(),
                category: EntityCategory::Date,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: span.confidence,
            },
        ));
    }

    static SEP_YMD: OnceLock<Regex> = OnceLock::new();
    let sep_re = SEP_YMD.get_or_init(|| {
        Regex::new(r"^((?:19|20)[0-9]{2})([-/.](?:1[0-2]|0?[1-9])[-/.])(3[01]|[12][0-9]|0?[1-9])$")
            .unwrap()
    });
    if let Some(c) = sep_re.captures(text) {
        let y_m = c.get(1)?;
        let d_m = c.get(3)?;
        return Some((
            Span {
                start: span.start + y_m.start(),
                end: span.start + y_m.end(),
                text: y_m.as_str().to_string(),
                category: EntityCategory::Date,
                custom_code: Some("年".to_string()),
                source: MatchSource::Regex,
                confidence: span.confidence,
            },
            Span {
                start: span.start + d_m.start(),
                end: span.start + d_m.end(),
                text: d_m.as_str().to_string(),
                category: EntityCategory::Date,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: span.confidence,
            },
        ));
    }

    static COMPACT_YMD: OnceLock<Regex> = OnceLock::new();
    let compact_re = COMPACT_YMD.get_or_init(|| {
        Regex::new(r"^((?:19|20)[0-9]{2})(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01])$").unwrap()
    });
    if let Some(c) = compact_re.captures(text) {
        let y_m = c.get(1)?;
        let d_m = c.get(3)?;
        return Some((
            Span {
                start: span.start + y_m.start(),
                end: span.start + y_m.end(),
                text: y_m.as_str().to_string(),
                category: EntityCategory::Date,
                custom_code: Some("年".to_string()),
                source: MatchSource::Regex,
                confidence: span.confidence,
            },
            Span {
                start: span.start + d_m.start(),
                end: span.start + d_m.end(),
                text: d_m.as_str().to_string(),
                category: EntityCategory::Date,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: span.confidence,
            },
        ));
    }

    None
}
