//! National law names are public knowledge, not entities. Mirrored 1:1 in `src/utils/lawTitles.ts`.
//!
//! - `《中华人民共和国…法》` and the same without quotes: nothing but dates is redacted inside.
//! - Other titles (`《农村商业银行管理暂行规定》`, `商业银行法第三条`): only a name that is a kind of
//!   organisation is kept. `《招商银行内部管理办法》` and `《昆明市城市管理条例》` still give away who and where.

use crate::domain::{EntityCategory, MatchSource, Span};
use regex::Regex;
use std::sync::OnceLock;

pub(crate) const COUNTRY: &str = "中华人民共和国";
const LAW_MAX_CHARS: usize = 24;

const RULE_TITLES: &[&str] = &["条例", "办法", "规定", "规则", "细则", "准则", "决定", "指引"];
/// Words that end in `法` without naming a law.
const NOT_A_LAW: &[&str] = &[
    "办法", "方法", "做法", "用法", "看法", "说法", "想法", "手法", "算法", "书法", "执法", "司法", "守法",
    "违法", "合法", "非法", "依法", "立法", "普法", "枉法",
];
/// `招商银行法务部`, `人民法院`: here `法` starts the next word.
const AFTER_LAW_CHAR: &str = "务定人律院规治制官学庭警典医";
/// National laws named after a place.
const PLACE_LAWS: &[&str] = &[
    "香港特别行政区基本法",
    "澳门特别行政区基本法",
    "香港特别行政区维护国家安全法",
    "海南自由贸易港法",
];
/// Kinds of organisation, and the one bank with a law of its own.
const ORG_KINDS: &[&str] = &[
    "农村商业银行", "城市商业银行", "农村合作银行", "商业银行", "村镇银行", "外资银行", "政策性银行",
    "中国人民银行", "合伙企业", "村民委员会", "居民委员会",
];
/// A run of text holding one of these is a sentence or a company's own document, not a law name.
const NOT_IN_A_LAW: &[&str] =
    &["有限公司", "有限责任公司", "股份公司", "集团", "认为", "违反", "根据", "依据", "按照", "依照", "的"];

struct LawTitle {
    start: usize,
    end: usize,
    national: bool,
}

fn names_a_law(title: &str) -> bool {
    title.ends_with('法') && !NOT_A_LAW.iter().any(|w| title.ends_with(w))
}

fn law_ends_before(rest: &str) -> bool {
    !rest.chars().next().is_some_and(|c| AFTER_LAW_CHAR.contains(c))
}

fn is_sentence(run: &str) -> bool {
    NOT_IN_A_LAW.iter().any(|w| run.contains(w))
}

fn quoted_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"《([^《》\n]{2,60}?)(?:[（(][^（()）《》\n]*[）)])?》").unwrap())
}

fn law_titles(text: &str) -> Vec<LawTitle> {
    let mut out = Vec::new();
    for caps in quoted_re().captures_iter(text) {
        let (whole, title) = (caps.get(0).unwrap(), caps.get(1).unwrap().as_str());
        let is_rule = RULE_TITLES.iter().any(|w| title.ends_with(w));
        if names_a_law(title) || is_rule {
            let national = title.starts_with(COUNTRY) && !is_sentence(title);
            out.push(LawTitle { start: whole.start(), end: whole.end(), national });
        }
    }
    for (start, _) in text.match_indices(COUNTRY) {
        let body = start + COUNTRY.len();
        let run = text[body..]
            .char_indices()
            .take(LAW_MAX_CHARS)
            .take_while(|(_, c)| ('\u{4e00}'..='\u{9fa5}').contains(c));
        let law_end = run
            .filter(|&(_, c)| c == '法')
            .map(|(i, c)| body + i + c.len_utf8())
            .find(|&end| names_a_law(&text[body..end]) && law_ends_before(&text[end..]));
        if let Some(end) = law_end.filter(|&end| !is_sentence(&text[body..end])) {
            out.push(LawTitle { start, end, national: true });
        }
    }
    for law in PLACE_LAWS {
        out.extend(text.match_indices(law).map(|(start, _)| LawTitle { start, end: start + law.len(), national: true }));
    }
    out
}

/// Tells which findings are only part of a law name.
pub(crate) struct LawTitles<'a> {
    text: &'a str,
    titles: Vec<LawTitle>,
}

impl<'a> LawTitles<'a> {
    pub(crate) fn find(text: &'a str) -> Self {
        let titles = if text.contains(['法', '《']) { law_titles(text) } else { Vec::new() };
        Self { text, titles }
    }

    pub(crate) fn covers(&self, start: usize, end: usize, category: EntityCategory) -> bool {
        let is_org = category == EntityCategory::Org;
        let is_date = category == EntityCategory::Date;
        let name = &self.text[start..end];
        let before_law = || {
            let rest = &self.text[end..];
            let rest = rest.strip_prefix("组织").unwrap_or(rest);
            rest.strip_prefix('法').is_some_and(law_ends_before)
        };
        (is_org && ORG_KINDS.iter().any(|k| name.ends_with(k)) && before_law())
            || self.titles.iter().any(|t| {
                t.start <= start && end <= t.end && ((t.national && !is_date) || (is_org && ORG_KINDS.contains(&name)))
            })
    }

    /// Drops findings inside law names. What the user listed or tagged by hand always stays.
    pub(crate) fn drop_spans(&self, mut spans: Vec<Span>) -> Vec<Span> {
        spans.retain(|s| {
            s.source == MatchSource::Dict || s.custom_code.is_some() || !self.covers(s.start, s.end, s.category)
        });
        spans
    }
}
