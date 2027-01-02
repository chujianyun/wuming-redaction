//! Statutory law & regulation title protection (Feedback #147).
//!
//! Protects national law names and generic institutional category names inside quoted/unquoted
//! legislation titles from being torn apart or falsely redacted, while still allowing real
//! regions and real entities inside local/internal documents (e.g. `《昆明市城市管理条例》`,
//! `《招商银行内部管理办法》`) to be redacted normally.
//!
//! Mirrored 1:1 in `src/utils/lawTitles.ts`.

use crate::domain::EntityCategory;
use regex::Regex;
use std::sync::OnceLock;

pub(crate) const COUNTRY_PREFIX: &str = "中华人民共和国";
const LAW_MAX_CHARS: usize = 28;

/// Regulatory / normative document suffixes recognized inside book-title marks `《...》`.
const RULE_TITLE_SUFFIXES: &[&str] = &[
    "实施条例",
    "实施细则",
    "实施办法",
    "暂行条例",
    "暂行规定",
    "暂行办法",
    "管理办法",
    "管理条例",
    "管理规定",
    "工作条例",
    "工作规则",
    "监督管理办法",
    "修正案",
    "条例",
    "办法",
    "规定",
    "规则",
    "细则",
    "准则",
    "决定",
    "指引",
    "通则",
    "规程",
    "规范",
    "解释",
    "纲要",
    "章程",
    "公约",
    "协定",
];

/// Ordinary words ending in `法` that do not name a law.
const NOT_A_LAW_TAILS: &[&str] = &[
    "办法", "方法", "做法", "用法", "看法", "说法", "想法", "手法", "算法", "书法", "执法",
    "司法", "守法", "违法", "合法", "非法", "依法", "立法", "普法", "枉法", "文法", "章法",
];

/// Characters that immediately follow `法` when `法` begins the next compound word
/// (e.g. `招商银行法务部`, `人民法院`, `法律顾问`), rather than terminating a law title.
const AFTER_LAW_WORD_CHARS: &str = "务定人律院规治制官学庭警典医";

/// National laws whose official title contains a region name.
const NATIONAL_PLACE_LAWS: &[&str] = &[
    "香港特别行政区基本法",
    "澳门特别行政区基本法",
    "香港特别行政区维护国家安全法",
    "海南自由贸易港法",
];

/// Generic organization category terms (and the statutory central bank law subject) that should
/// never be redacted as specific entities inside legislation titles or immediately before `法`.
const GENERIC_LAW_ORG_KINDS: &[&str] = &[
    "农村商业银行",
    "城市商业银行",
    "农村合作银行",
    "政策性银行",
    "商业银行",
    "村镇银行",
    "外资银行",
    "中国人民银行",
    "人民银行",
    "合伙企业",
    "有限责任公司",
    "股份有限公司",
    "股份公司",
    "村民委员会",
    "居民委员会",
    "证券公司",
    "保险公司",
    "信托公司",
    "基金公司",
];

/// Tokens indicating a run is a prose sentence or an enterprise's own internal file, not a national law.
const NOT_IN_NATIONAL_LAW: &[&str] = &[
    "有限公司", "有限责任公司", "股份公司", "集团", "认为", "违反", "根据", "依据", "按照",
    "依照", "的",
];

#[derive(Debug, Clone, Copy)]
struct LawTitleSpan {
    start: usize,
    end: usize,
    national: bool,
}

fn names_a_law(title: &str) -> bool {
    title.ends_with('法') && !NOT_A_LAW_TAILS.iter().any(|w| title.ends_with(w))
}

fn law_ends_before(rest: &str) -> bool {
    !rest
        .chars()
        .next()
        .is_some_and(|c| AFTER_LAW_WORD_CHARS.contains(c))
}

fn is_prose_or_company_title(run: &str) -> bool {
    NOT_IN_NATIONAL_LAW.iter().any(|w| run.contains(w))
}

fn quoted_title_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"《([^《》\r\n]{2,60}?)(?:[（(][^（()）《》\r\n]*[）)])?》")
            .expect("valid quoted law title regex")
    })
}

fn collect_law_titles(text: &str) -> Vec<LawTitleSpan> {
    let mut out = Vec::new();
    for caps in quoted_title_re().captures_iter(text) {
        let whole = caps.get(0).unwrap();
        let title = caps.get(1).unwrap().as_str();
        let is_law = names_a_law(title);
        let is_rule = RULE_TITLE_SUFFIXES.iter().any(|w| title.ends_with(w));
        if is_law || is_rule {
            let national = (title.starts_with(COUNTRY_PREFIX) && !is_prose_or_company_title(title))
                || NATIONAL_PLACE_LAWS.iter().any(|p| title == *p);
            out.push(LawTitleSpan {
                start: whole.start(),
                end: whole.end(),
                national,
            });
        }
    }

    // Also protect unquoted `中华人民共和国...法` (e.g. `依据中华人民共和国商业银行法第三十五条`).
    for (start, _) in text.match_indices(COUNTRY_PREFIX) {
        let body = start + COUNTRY_PREFIX.len();
        let law_end = text[body..]
            .char_indices()
            .take(LAW_MAX_CHARS)
            .take_while(|(_, c)| ('\u{4e00}'..='\u{9fa5}').contains(c))
            .filter(|&(_, c)| c == '法')
            .map(|(i, c)| body + i + c.len_utf8())
            .find(|&end| names_a_law(&text[body..end]) && law_ends_before(&text[end..]));
        if let Some(end) = law_end.filter(|&end| !is_prose_or_company_title(&text[body..end])) {
            out.push(LawTitleSpan {
                start,
                end,
                national: true,
            });
        }
    }

    for law in NATIONAL_PLACE_LAWS {
        for (start, _) in text.match_indices(law) {
            out.push(LawTitleSpan {
                start,
                end: start + law.len(),
                national: true,
            });
        }
    }
    out
}

/// Identifies spans that fall inside protected statutory law/regulation titles.
pub(crate) struct LawTitles<'a> {
    text: &'a str,
    titles: Vec<LawTitleSpan>,
}

impl<'a> LawTitles<'a> {
    pub(crate) fn find(text: &'a str) -> Self {
        let titles = if text.contains(['法', '《']) {
            collect_law_titles(text)
        } else {
            Vec::new()
        };
        Self { text, titles }
    }

    /// Returns `true` when `(start..end, category)` is part of a protected law/regulation name
    /// and should not be automatically redacted or flagged as a suspect.
    pub(crate) fn covers(&self, start: usize, end: usize, category: EntityCategory) -> bool {
        if start >= end || end > self.text.len() {
            return false;
        }
        // Date redaction follows the user's date switch even when a revision year appears inside
        // parentheses of a cited law (e.g. `(2015年修正)`).
        if category == EntityCategory::Date {
            return false;
        }
        let name = &self.text[start..end];
        let is_org = category == EntityCategory::Org;

        // 1. Inside a national law title (quoted or unquoted): protect every non-date entity
        //    fragment so `《中华人民共和国商业银行法》` is never torn apart.
        if self
            .titles
            .iter()
            .any(|t| t.national && start >= t.start && end <= t.end)
        {
            return true;
        }

        // 2. Inside any quoted law/regulation title: protect generic org kinds (e.g. `商业银行`,
        //    `农村商业银行`, `中国人民银行`), while letting real regions & real banks
        //    (e.g. `昆明市`, `招商银行`) redact normally.
        if is_org
            && self
                .titles
                .iter()
                .any(|t| start >= t.start && end <= t.end)
            && is_generic_law_org_fragment(name)
        {
            return true;
        }

        // 3. Unquoted `<GenericOrgKind>[组织]?法` (e.g. `商业银行法第三十五条`, `村民委员会组织法`).
        if is_org && is_generic_law_org_fragment(name) {
            let rest = &self.text[end..];
            let rest = rest.strip_prefix("组织").unwrap_or(rest);
            if rest.strip_prefix('法').is_some_and(law_ends_before) {
                return true;
            }
        }

        false
    }
}

fn is_generic_law_org_fragment(name: &str) -> bool {
    let trimmed = name.strip_prefix('国').unwrap_or(name);
    GENERIC_LAW_ORG_KINDS.contains(&name) || GENERIC_LAW_ORG_KINDS.contains(&trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protects_national_and_generic_law_titles_without_hiding_local_entities() {
        let s = "不符合《中华人民共和国商业银行法》第三十五条，另参考《中国人民银行法》、《农村商业银行管理暂行规定》、《昆明市城市管理条例》、《招商银行内部管理办法》和商业银行法第三条。";
        let lt = LawTitles::find(s);

        let check = |needle: &str, cat: EntityCategory| -> bool {
            let start = s.find(needle).unwrap();
            lt.covers(start, start + needle.len(), cat)
        };

        assert!(check("国商业银行", EntityCategory::Org));
        assert!(check("中国人民银行", EntityCategory::Org));
        assert!(check("农村商业银行", EntityCategory::Org));
        assert!(!check("昆明市", EntityCategory::Region));
        assert!(!check("招商银行", EntityCategory::Org));

        let unquoted_start = s.rfind("商业银行").unwrap();
        assert!(lt.covers(unquoted_start, unquoted_start + "商业银行".len(), EntityCategory::Org));

        // `招商银行法务部` is a real bank department, not a law title.
        let dept = "由招商银行法务部出具意见";
        let lt_dept = LawTitles::find(dept);
        let bank_start = dept.find("招商银行").unwrap();
        assert!(!lt_dept.covers(bank_start, bank_start + "招商银行".len(), EntityCategory::Org));
    }
}
