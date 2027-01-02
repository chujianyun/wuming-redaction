use crate::domain::{DocRestoreResult, MappingEntry, RestoreSegment};
use crate::redactor::suffix::split_affixed_placeholder;
use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use regex::Regex;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::OnceLock;

/// Returns `true` when `token` looks like a proportionally scaled amount (e.g. `63万元`, `RMB630`, `€315`, `1,200.50`).
pub fn is_scaled_amount_token(token: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^(?:(?:¥|￥|\$|€|£|RMB|CNY|USD|EUR|HKD|GBP|JPY)[ \t]*)?[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?(?:[ \t]*(?:(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万|亿))?$",
        )
        .unwrap()
    })
    .is_match(token.trim())
}

/// Bracketed Chinese placeholder scanner supporting:
/// - Hex/lenticular/square/round brackets (`〔〕`, `【】`, `[]`, `()`, `（）`)
/// - Optional Markdown emphasis inside brackets (`**`, `*`, `_`, `` ` ``, `~~`)
/// - Stripped leading zeros (`〔企1〕`) and optional alias letter suffix (`〔企01a〕`, `〔企1A〕`)
fn bracketed_cn_scanner() -> &'static Regex {
    static SCANNER: OnceLock<Regex> = OnceLock::new();
    SCANNER.get_or_init(|| {
        Regex::new(
            r"([〔【\[\(（])\s*([*_`~]{1,3})?\s*([\u4e00-\u9fa5])\s*(\d{1,7})\s*([a-zA-Z]{0,2})\s*([*_`~]{1,3})?\s*([〕】\]\)）])",
        )
        .unwrap()
    })
}

/// Bracketed English-translated placeholder scanner (e.g. `[Company 01]`, `[Person 1]`, `(Amount 02)`).
fn bracketed_en_scanner() -> &'static Regex {
    static SCANNER: OnceLock<Regex> = OnceLock::new();
    SCANNER.get_or_init(|| {
        Regex::new(
            r"(?i)([〔【\[\(（])\s*([*_`~]{1,3})?\s*(company|org|organization|enterprise|firm|corp|person|people|name|user|project|term|temp|temporary|phone|mobile|tel|idcard|id_card|id|bankcard|bank_card|bank|card|creditcode|credit_code|email|mail|address|addr|region|location|area|plate|car|account|amount|money|price|docno|doc_no|doc|date|time|secret|key|token|ip|domain|url|link|sensitive|custom)\s*[-_# ]?\s*(\d{1,7})\s*([a-zA-Z]{0,2})\s*([*_`~]{1,3})?\s*([〕】\]\)）])",
        )
        .unwrap()
    })
}

fn en_label_to_cn_code(label: &str) -> Option<&'static str> {
    match label.to_ascii_lowercase().as_str() {
        "company" | "org" | "organization" | "enterprise" | "firm" | "corp" => Some("企"),
        "person" | "people" | "name" | "user" => Some("人"),
        "project" => Some("项"),
        "term" => Some("词"),
        "temp" | "temporary" => Some("临"),
        "phone" | "mobile" | "tel" => Some("号"),
        "id" | "idcard" | "id_card" => Some("证"),
        "card" | "bankcard" | "bank_card" | "bank" => Some("卡"),
        "creditcode" | "credit_code" => Some("码"),
        "email" | "mail" => Some("邮"),
        "address" | "addr" => Some("址"),
        "region" | "location" | "area" => Some("区"),
        "plate" | "car" => Some("车"),
        "account" => Some("账"),
        "amount" | "money" | "price" => Some("金"),
        "doc" | "docno" | "doc_no" => Some("文"),
        "date" | "time" => Some("日"),
        "secret" | "key" | "token" => Some("密"),
        "ip" => Some("网"),
        "domain" => Some("域"),
        "url" | "link" => Some("链"),
        "sensitive" => Some("敏"),
        "custom" => Some("自"),
        _ => None,
    }
}

pub fn strip_brackets(token: &str) -> String {
    token
        .trim_matches(|c| matches!(c, '〔' | '〕' | '【' | '】' | '[' | ']' | '(' | ')' | '（' | '）'))
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct CanonicalPlaceholder {
    code: String,
    index: usize,
    alias_suffix: String,
}

fn parse_standard_placeholder_inner(inner: &str) -> Option<CanonicalPlaceholder> {
    let clean: String = inner.chars().filter(|c| !c.is_whitespace()).collect();
    let mut chars = clean.chars();
    let code = chars.next()?;
    if !('\u{4e00}'..='\u{9fa5}').contains(&code) {
        return None;
    }
    let rest: String = chars.collect();
    let digit_end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    if digit_end == 0 {
        return None;
    }
    let index: usize = rest[..digit_end].parse().ok()?;
    let suffix = &rest[digit_end..];
    if suffix.len() > 2 || !suffix.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    Some(CanonicalPlaceholder {
        code: code.to_string(),
        index,
        alias_suffix: suffix.to_ascii_lowercase(),
    })
}

pub fn is_standard_placeholder_token(token: &str) -> bool {
    let trimmed = token.trim();
    let has_std_brackets = (trimmed.starts_with('〔') && trimmed.ends_with('〕'))
        || (trimmed.starts_with('【') && trimmed.ends_with('】'));
    has_std_brackets && parse_standard_placeholder_inner(&strip_brackets(trimmed)).is_some()
}

/// Bracket-free number of a placeholder token (`企01`, `项01a`), whether or not a type suffix
/// follows it (`〔企01〕能源集团有限公司`). Matches what `extract_normalized_tokens` yields.
/// `None` for masked, scaled and synthetic values.
pub fn placeholder_index_key(token: &str) -> Option<String> {
    let core = match split_affixed_placeholder(token) {
        Some((_, core, _)) => core,
        None if is_standard_placeholder_token(token) => token,
        None => return None,
    };
    let p = parse_standard_placeholder_inner(&strip_brackets(core))?;
    Some(format!("{}{:02}{}", p.code, p.index, p.alias_suffix))
}

/// Extracts all unique normalized placeholder tokens (without brackets/whitespace) from text.
pub fn extract_normalized_tokens(text: &str) -> Vec<String> {
    let mut set = BTreeSet::new();
    for caps in bracketed_cn_scanner().captures_iter(text) {
        let code = caps.get(3).unwrap().as_str();
        let num_str = caps.get(4).unwrap().as_str();
        let suffix = caps.get(5).unwrap().as_str().to_ascii_lowercase();
        if let Ok(num) = num_str.parse::<usize>() {
            set.insert(format!("{code}{num:02}{suffix}"));
        }
    }
    for caps in bracketed_en_scanner().captures_iter(text) {
        let label = caps.get(3).unwrap().as_str();
        let num_str = caps.get(4).unwrap().as_str();
        let suffix = caps.get(5).unwrap().as_str().to_ascii_lowercase();
        if let (Some(code), Ok(num)) = (en_label_to_cn_code(label), num_str.parse::<usize>()) {
            set.insert(format!("{code}{num:02}{suffix}"));
        }
    }
    set.into_iter().collect()
}

#[derive(Debug, Clone)]
enum MatchKindTag<'a> {
    ExactPlaceholder(&'a MappingEntry),
    FuzzyPlaceholder(&'a MappingEntry, String),
    UnmatchedPlaceholder,
    LiteralSynthetic(&'a MappingEntry),
}

#[derive(Debug, Clone)]
struct CandidateMatch<'a> {
    start: usize,
    end: usize,
    priority: u8,
    kind: MatchKindTag<'a>,
}

pub fn has_clean_token_boundary(text: &str, start: usize, end: usize, token: &str) -> bool {
    let first = token.chars().next();
    let last = token.chars().next_back();
    let prev = text[..start].chars().next_back();
    let next = text[end..].chars().next();

    if first.is_some_and(|c| c.is_ascii_alphanumeric()) {
        if prev.is_some_and(|c| c.is_ascii_alphanumeric()) {
            return false;
        }
        // Prevent scaling number `3055.5` from matching inside `1.3055.5` or `1,370`
        if first.is_some_and(|c| c.is_ascii_digit()) && matches!(prev, Some('.') | Some(',')) {
            if let Some(prev2) = text[..start.saturating_sub(1)].chars().next_back() {
                if prev2.is_ascii_digit() {
                    return false;
                }
            }
        }
    }
    if last.is_some_and(|c| c.is_ascii_alphanumeric()) {
        if next.is_some_and(|c| c.is_ascii_alphanumeric()) {
            return false;
        }
        if last.is_some_and(|c| c.is_ascii_digit()) && matches!(next, Some('.') | Some(',')) {
            if let Some(next2) = text[end + 1..].chars().next() {
                if next2.is_ascii_digit() {
                    return false;
                }
            }
        }
    }
    true
}

/// Older versions numbered a fake name once they ran out of them (`示例地区350`, `林某45`, `启航数智工程-2`).
/// A digit right behind it (`示例地区350|5个州`) leaves open where the number ends, so the user decides.
fn is_numbered_name_before_digit(entry: &MappingEntry, text: &str, end: usize) -> bool {
    use crate::domain::EntityCategory::{Address, Org, Person, Project, Region};
    let mut rest = text[end..].chars();
    let digit_follows = match rest.next() {
        Some('.' | ',') => rest.next().is_some_and(|c| c.is_ascii_digit()),
        next => next.is_some_and(|c| c.is_ascii_digit()),
    };
    digit_follows
        && matches!(entry.category, Person | Org | Region | Address | Project)
        && entry.token.starts_with(|c: char| !c.is_ascii())
        && entry.token.ends_with(|c: char| c.is_ascii_digit())
}

/// `Alice Meng3次`: a name made of letters ends where the digits start.
fn is_english_name_before_digit(entry: &MappingEntry, text: &str, start: usize, end: usize) -> bool {
    entry.category == crate::domain::EntityCategory::Person
        && entry.token.contains(' ')
        && entry.token.ends_with(|c: char| c.is_ascii_alphabetic())
        && text[end..].starts_with(|c: char| c.is_ascii_digit())
        && !text[..start].ends_with(|c: char| c.is_ascii_alphanumeric())
}

/// Single-pass restoration: never re-scans replaced output, eliminating chained replacement pollution.
/// Supports standard placeholders, 5+ LLM rewrite tolerances, proportionally scaled amounts,
/// and reversible synthetic-data mappings.
pub fn restore_document(
    doc_id: &str,
    ai_text: &str,
    mappings: &[MappingEntry],
    fuzzy_confirmed: bool,
) -> DocRestoreResult {
    Restorer::new(mappings).restore(doc_id, ai_text, fuzzy_confirmed)
}

/// The key, indexed once: a workbook is restored cell by cell.
pub struct Restorer<'a> {
    canonical_map: HashMap<CanonicalPlaceholder, (&'a MappingEntry, &'a str, &'a str)>,
    bare_needles: Vec<String>,
    bare_entries: Vec<(&'a MappingEntry, &'a str, &'a str)>,
    bare_ac: Option<AhoCorasick>,
    literal_needles: Vec<&'a str>,
    literal_entries: Vec<&'a MappingEntry>,
    literal_ac: Option<AhoCorasick>,
    synthetic_mode: bool,
}

impl<'a> Restorer<'a> {
pub fn new(mappings: &'a [MappingEntry]) -> Self {
    let mut seen: HashSet<String> = HashSet::new();
    let mut canonical_map: HashMap<CanonicalPlaceholder, (&MappingEntry, &str, &str)> =
        HashMap::new();
    let mut bare_needles: Vec<String> = Vec::new();
    let mut bare_entries: Vec<(&MappingEntry, &str, &str)> = Vec::new();
    let mut literal_needles: Vec<&str> = Vec::new();
    let mut literal_entries: Vec<&MappingEntry> = Vec::new();
    let mut literal_seen: HashSet<&str> = HashSet::new();

    for entry in mappings {
        if is_standard_placeholder_token(&entry.token) {
            let stripped = strip_brackets(&entry.token);
            if let Some(canon) = parse_standard_placeholder_inner(&stripped) {
                canonical_map.entry(canon).or_insert((entry, "", ""));
            }
            if !stripped.is_empty() && seen.insert(stripped.clone()) {
                bare_needles.push(stripped);
                bare_entries.push((entry, "", ""));
            }
        } else if let Some((kept_prefix, core, kept_suffix)) = split_affixed_placeholder(&entry.token) {
            let stripped = strip_brackets(core);
            if let Some(canon) = parse_standard_placeholder_inner(&stripped) {
                canonical_map
                    .entry(canon)
                    .or_insert((entry, kept_prefix, kept_suffix));
            }
            if !stripped.is_empty() && seen.insert(stripped.clone()) {
                bare_needles.push(stripped);
                bare_entries.push((entry, kept_prefix, kept_suffix));
            }
        } else if !entry.token.trim().is_empty() {
            if literal_seen.insert(entry.token.as_str()) {
                literal_needles.push(entry.token.as_str());
                literal_entries.push(entry);
            }
        }
    }

    let synthetic_mode = !literal_entries.is_empty()
        && literal_entries.iter().any(|e| {
            let t = e.token.trim();
            !t.contains('*')
                && !t.chars().all(|c| {
                    c.is_ascii_digit() || matches!(c, '.' | ',' | '¥' | '￥' | '$' | '€' | '£' | ' ' | '\t')
                })
                && !is_scaled_amount_token(t)
        });

    let build = |needles: &[&str]| {
        (!needles.is_empty())
            .then(|| AhoCorasickBuilder::new().match_kind(MatchKind::LeftmostLongest).build(needles).ok())
            .flatten()
    };
    let bare_ac = build(&bare_needles.iter().map(String::as_str).collect::<Vec<_>>());
    let literal_ac = build(&literal_needles);
    Self { canonical_map, bare_needles, bare_entries, bare_ac, literal_needles, literal_entries, literal_ac, synthetic_mode }
}

pub fn restore(&self, doc_id: &str, ai_text: &str, fuzzy_confirmed: bool) -> DocRestoreResult {
    let Self { canonical_map, bare_needles, bare_entries, bare_ac, literal_needles, literal_entries, literal_ac, synthetic_mode } = self;
    let mut candidates: Vec<CandidateMatch<'_>> = Vec::new();

    // 1. Bracketed Chinese placeholder matches (exact + Markdown + stripped zero + alias suffix + bracket variants)
    for caps in bracketed_cn_scanner().captures_iter(ai_text) {
        let full = caps.get(0).unwrap();
        let raw = full.as_str();
        let lb = caps.get(1).unwrap().as_str();
        let md_open = caps.get(2).is_some();
        let code = caps.get(3).unwrap().as_str();
        let num_str = caps.get(4).unwrap().as_str();
        let suffix_raw = caps.get(5).unwrap().as_str();
        let md_close = caps.get(6).is_some();
        let rb = caps.get(7).unwrap().as_str();

        let Ok(index) = num_str.parse::<usize>() else {
            continue;
        };
        let canon = CanonicalPlaceholder {
            code: code.to_string(),
            index,
            alias_suffix: suffix_raw.to_ascii_lowercase(),
        };

        if let Some(&(entry, kept_prefix, kept_suffix)) = canonical_map.get(&canon) {
            let expected_core = match split_affixed_placeholder(&entry.token) {
                Some((_, core, _)) => core,
                None => entry.token.as_str(),
            };
            let expected_lb_rb = if expected_core.starts_with('〔') {
                ("〔", "〕")
            } else {
                ("【", "】")
            };
            let is_exact_core = raw == expected_core;
            let brackets_changed = lb != expected_lb_rb.0 || rb != expected_lb_rb.1;
            let zero_stripped = index < 10 && num_str.len() < 2;
            let md_wrapped = md_open || md_close;
            let suffix_changed = !suffix_raw.is_empty()
                && suffix_raw.chars().any(|c| c.is_ascii_uppercase());

            let base_fuzzy_reason = || {
                if md_wrapped {
                    "Markdown 样式包裹".to_string()
                } else if brackets_changed && zero_stripped {
                    "括号变化 + 去前导零".to_string()
                } else if zero_stripped {
                    "去掉前导零".to_string()
                } else if suffix_changed {
                    "别名后缀格式变化".to_string()
                } else if brackets_changed {
                    "括号变化".to_string()
                } else {
                    "空格或格式变化".to_string()
                }
            };

            let before = &ai_text[..full.start()];
            let after = &ai_text[full.end()..];
            let has_affix = !kept_prefix.is_empty() || !kept_suffix.is_empty();

            if has_affix {
                let outer_md = ["**", "__", "~~", "*", "_", "`"]
                    .iter()
                    .copied()
                    .find(|w| {
                        before.ends_with(w)
                            && after.starts_with(w)
                            && (kept_prefix.is_empty()
                                || before[..before.len() - w.len()].ends_with(kept_prefix))
                            && (kept_suffix.is_empty() || after[w.len()..].starts_with(kept_suffix))
                    });
                if let Some(w) = outer_md {
                    let span_start = full.start() - w.len() - kept_prefix.len();
                    let span_end = full.end() + w.len() + kept_suffix.len();
                    candidates.push(CandidateMatch {
                        start: span_start,
                        end: span_end,
                        priority: 3,
                        kind: MatchKindTag::FuzzyPlaceholder(
                            entry,
                            "Markdown 样式包裹".to_string(),
                        ),
                    });
                } else {
                    let prefix_ok = kept_prefix.is_empty() || before.ends_with(kept_prefix);
                    let suffix_ok = kept_suffix.is_empty() || after.starts_with(kept_suffix);
                    let span_start = if prefix_ok {
                        full.start() - kept_prefix.len()
                    } else {
                        full.start()
                    };
                    let span_end = if suffix_ok {
                        full.end() + kept_suffix.len()
                    } else {
                        full.end()
                    };
                    if prefix_ok && suffix_ok {
                        if is_exact_core {
                            candidates.push(CandidateMatch {
                                start: span_start,
                                end: span_end,
                                priority: 4,
                                kind: MatchKindTag::ExactPlaceholder(entry),
                            });
                        } else {
                            candidates.push(CandidateMatch {
                                start: span_start,
                                end: span_end,
                                priority: 3,
                                kind: MatchKindTag::FuzzyPlaceholder(entry, base_fuzzy_reason()),
                            });
                        }
                    } else {
                        candidates.push(CandidateMatch {
                            start: span_start,
                            end: span_end,
                            priority: 2,
                            kind: MatchKindTag::FuzzyPlaceholder(
                                entry,
                                if !suffix_ok {
                                    "AI 省略类型后缀".to_string()
                                } else {
                                    "AI 省略固定前缀".to_string()
                                },
                            ),
                        });
                    }
                }
            } else if is_exact_core {
                candidates.push(CandidateMatch {
                    start: full.start(),
                    end: full.end(),
                    priority: 4,
                    kind: MatchKindTag::ExactPlaceholder(entry),
                });
            } else {
                candidates.push(CandidateMatch {
                    start: full.start(),
                    end: full.end(),
                    priority: 3,
                    kind: MatchKindTag::FuzzyPlaceholder(entry, base_fuzzy_reason()),
                });
            }
        } else if (lb == "〔" && rb == "〕") || (lb == "【" && rb == "】") {
            // Only flag standard bracketed placeholders with >= 2 digits or known alias format as unmatched
            if num_str.len() >= 2 {
                candidates.push(CandidateMatch {
                    start: full.start(),
                    end: full.end(),
                    priority: 2,
                    kind: MatchKindTag::UnmatchedPlaceholder,
                });
            }
        }
    }

    // 2. Bracketed English-translated placeholders (e.g. `[Company 01]`, `[Person 1]`)
    if !canonical_map.is_empty() {
        for caps in bracketed_en_scanner().captures_iter(ai_text) {
            let full = caps.get(0).unwrap();
            let label = caps.get(3).unwrap().as_str();
            let num_str = caps.get(4).unwrap().as_str();
            let suffix_raw = caps.get(5).unwrap().as_str();
            let (Some(code), Ok(index)) = (en_label_to_cn_code(label), num_str.parse::<usize>())
            else {
                continue;
            };
            let canon = CanonicalPlaceholder {
                code: code.to_string(),
                index,
                alias_suffix: suffix_raw.to_ascii_lowercase(),
            };
            if let Some(&(entry, kept_prefix, kept_suffix)) = canonical_map.get(&canon) {
                let mut start = full.start();
                let mut end = full.end();
                if !kept_prefix.is_empty() && ai_text[..start].ends_with(kept_prefix) {
                    start -= kept_prefix.len();
                }
                if !kept_suffix.is_empty() && ai_text[end..].starts_with(kept_suffix) {
                    end += kept_suffix.len();
                }
                candidates.push(CandidateMatch {
                    start,
                    end,
                    priority: 3,
                    kind: MatchKindTag::FuzzyPlaceholder(entry, "AI 翻译为英文".to_string()),
                });
            }
        }
    }

    // 3. Bare / bracket-stripped placeholders (ONLY for tokens actually present in loaded mappings)
    {
        if let Some(ac) = bare_ac {
            for m in ac.find_iter(ai_text) {
                let needle = &bare_needles[m.pattern().as_usize()];
                let (entry, kept_prefix, kept_suffix) = bare_entries[m.pattern().as_usize()];
                let allow_embedded_digits = matches!(
                    entry.category,
                    crate::domain::EntityCategory::Sensitive | crate::domain::EntityCategory::Custom
                );
                if !allow_embedded_digits
                    && !has_clean_token_boundary(ai_text, m.start(), m.end(), needle)
                {
                    continue;
                }
                let mut start = m.start();
                let mut end = m.end();
                if !kept_prefix.is_empty() && ai_text[..start].ends_with(kept_prefix) {
                    start -= kept_prefix.len();
                }
                if !kept_suffix.is_empty() && ai_text[end..].starts_with(kept_suffix) {
                    end += kept_suffix.len();
                }
                candidates.push(CandidateMatch {
                    start,
                    end,
                    priority: 1,
                    kind: MatchKindTag::FuzzyPlaceholder(entry, "括号被剥离".to_string()),
                });
            }
        }
    }

    // 4. Literal synthetic tokens and proportionally scaled numeric tokens
    {
        if let Some(ac) = literal_ac {
            for m in ac.find_iter(ai_text) {
                let needle = literal_needles[m.pattern().as_usize()];
                let entry = literal_entries[m.pattern().as_usize()];
                let allow_embedded_digits = matches!(
                    entry.category,
                    crate::domain::EntityCategory::Sensitive | crate::domain::EntityCategory::Custom
                );
                if !allow_embedded_digits
                    && !has_clean_token_boundary(ai_text, m.start(), m.end(), needle)
                    && !is_english_name_before_digit(entry, ai_text, m.start(), m.end())
                {
                    if is_numbered_name_before_digit(entry, ai_text, m.end()) {
                        candidates.push(CandidateMatch {
                            start: m.start(),
                            end: m.end(),
                            priority: 1,
                            kind: MatchKindTag::FuzzyPlaceholder(entry, "后面紧跟数字".to_string()),
                        });
                    }
                    continue;
                }
                candidates.push(CandidateMatch {
                    start: m.start(),
                    end: m.end(),
                    priority: 4,
                    kind: MatchKindTag::LiteralSynthetic(entry),
                });
            }
        }
    }

    // Resolve overlaps: prefer higher priority, then longer span, then earlier start.
    candidates.sort_by(|a, b| {
        b.priority
            .cmp(&a.priority)
            .then_with(|| (b.end - b.start).cmp(&(a.end - a.start)))
            .then_with(|| a.start.cmp(&b.start))
    });

    // Accepted matches never overlap, so only the nearest one on the left can reach into a new one.
    let mut accepted: BTreeMap<usize, CandidateMatch<'_>> = BTreeMap::new();
    for cand in candidates {
        if accepted.range(..cand.end).next_back().is_none_or(|(_, a)| a.end <= cand.start) {
            accepted.insert(cand.start, cand);
        }
    }

    let mut segments = Vec::new();
    let mut restored_text = String::with_capacity(ai_text.len());
    let mut exact_count = 0usize;
    let mut fuzzy_count = 0usize;
    let mut unmatched_count = 0usize;
    let mut cursor = 0usize;

    for m in accepted.into_values() {
        if m.start > cursor {
            let plain = &ai_text[cursor..m.start];
            restored_text.push_str(plain);
            segments.push(RestoreSegment::Plain {
                text: plain.to_string(),
            });
        }
        let raw = &ai_text[m.start..m.end];
        match m.kind {
            MatchKindTag::ExactPlaceholder(entry) | MatchKindTag::LiteralSynthetic(entry) => {
                exact_count += 1;
                restored_text.push_str(&entry.orig);
                segments.push(RestoreSegment::Restored {
                    token: entry.token.clone(),
                    orig: entry.orig.clone(),
                    raw: Some(raw.to_string()),
                });
            }
            MatchKindTag::FuzzyPlaceholder(entry, reason) => {
                if fuzzy_confirmed {
                    exact_count += 1;
                    restored_text.push_str(&entry.orig);
                    segments.push(RestoreSegment::Restored {
                        token: entry.token.clone(),
                        orig: entry.orig.clone(),
                        raw: Some(raw.to_string()),
                    });
                } else {
                    fuzzy_count += 1;
                    restored_text.push_str(raw);
                    segments.push(RestoreSegment::Fuzzy {
                        raw: raw.to_string(),
                        expected_token: entry.token.clone(),
                        orig: entry.orig.clone(),
                        reason: Some(reason),
                    });
                }
            }
            MatchKindTag::UnmatchedPlaceholder => {
                unmatched_count += 1;
                restored_text.push_str(raw);
                segments.push(RestoreSegment::Unmatched {
                    raw: raw.to_string(),
                });
            }
        }
        cursor = m.end;
    }

    if cursor < ai_text.len() {
        let tail = &ai_text[cursor..];
        restored_text.push_str(tail);
        segments.push(RestoreSegment::Plain {
            text: tail.to_string(),
        });
    }

    DocRestoreResult {
        doc_id: doc_id.to_string(),
        restored_text,
        segments,
        exact_count,
        fuzzy_count,
        unmatched_count,
        synthetic_mode: *synthetic_mode,
    }
}
}

pub fn zero_residual_gate_passes(results: &[DocRestoreResult]) -> bool {
    results.iter().all(|r| r.fuzzy_count == 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{EntityCategory, MatchSource};

    fn entry(token: &str, orig: &str) -> MappingEntry {
        MappingEntry {
            token: token.to_string(),
            orig: orig.to_string(),
            category: EntityCategory::Org,
            source: MatchSource::Dict,
            confidence: Some(1.0),
        }
    }

    #[test]
    fn flags_standard_placeholders_as_unmatched_when_mappings_empty() {
        let text = "甲方〔企01〕与【人01】签署协议，详见（图01）与[表02]。";
        let res = restore_document("d1", text, &[], false);
        assert_eq!(res.exact_count, 0);
        assert_eq!(res.fuzzy_count, 0);
        assert_eq!(res.unmatched_count, 2);
        assert_eq!(res.restored_text, text);
        let unmatched: Vec<&str> = res
            .segments
            .iter()
            .filter_map(|s| match s {
                RestoreSegment::Unmatched { raw } => Some(raw.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(unmatched, vec!["〔企01〕", "【人01】"]);
    }

    #[test]
    fn restores_manually_edited_text_and_reports_other_batch_unmatched_tokens() {
        let mappings = vec![entry("〔企01〕", "华星科技")];
        let text = "手动补充一句：甲方〔企01〕同意与〔企02〕合作，参考（表01）。";
        let res = restore_document("d2", text, &mappings, false);
        assert_eq!(res.exact_count, 1);
        assert_eq!(res.fuzzy_count, 0);
        assert_eq!(res.unmatched_count, 1);
        assert_eq!(
            res.restored_text,
            "手动补充一句：甲方华星科技同意与〔企02〕合作，参考（表01）。"
        );
    }

    #[test]
    fn tolerates_five_llm_rewrite_patterns_and_restores_on_confirm() {
        let mappings = vec![
            entry("〔企01〕", "星河科技有限公司"),
            entry("〔企01a〕", "星河科技"),
            entry("〔人01〕", "张伟明"),
            entry("〔企02〕", "华晟数科集团"),
            entry("〔金01〕", "4850"),
        ];
        let ai = "甲方〔企1〕（简称 企01a）由〔**人01**〕牵头，与 [Company 02] 确认【金1】万元。";
        let preview = restore_document("d3", ai, &mappings, false);
        assert_eq!(preview.fuzzy_count, 5);
        assert_eq!(preview.unmatched_count, 0);

        let confirmed = restore_document("d3", ai, &mappings, true);
        assert_eq!(confirmed.fuzzy_count, 0);
        assert_eq!(confirmed.exact_count, 5);
        assert_eq!(
            confirmed.restored_text,
            "甲方星河科技有限公司（简称 星河科技）由张伟明牵头，与 华晟数科集团 确认4850万元。"
        );
    }

    #[test]
    fn restores_synthetic_mode_and_scaled_amounts_in_single_pass() {
        let mappings = vec![
            entry("启明智联科技有限公司", "星河科技有限公司"),
            entry("林致远", "张伟明"),
            entry("3055.5", "4850"),
        ];
        let ai = "启明智联科技有限公司负责人林致远汇报营收 3055.5万元（注：不误伤 13055.52）。";
        let res = restore_document("d4", ai, &mappings, false);
        assert!(res.synthetic_mode);
        assert_eq!(res.exact_count, 3);
        assert_eq!(res.fuzzy_count, 0);
        assert_eq!(
            res.restored_text,
            "星河科技有限公司负责人张伟明汇报营收 4850万元（注：不误伤 13055.52）。"
        );
    }

    #[test]
    fn restores_session_temp_placeholders_hex_lenticular_and_fuzzy() {
        let mappings = vec![
            entry("〔临01〕", "10000"),
            entry("【临02】", "临时专班"),
            entry("〔词01〕", "永久术语"),
        ];
        let ai = "金额〔临01〕元，小组【临02】，简化〔临1〕，永久〔词01〕，英文[Temp 01]。";
        let preview = restore_document("d5", ai, &mappings, false);
        assert_eq!(preview.exact_count, 3);
        assert_eq!(preview.fuzzy_count, 2);
        assert_eq!(preview.unmatched_count, 0);

        let confirmed = restore_document("d5", ai, &mappings, true);
        assert_eq!(
            confirmed.restored_text,
            "金额10000元，小组临时专班，简化10000，永久永久术语，英文10000。"
        );
    }

    #[test]
    fn restores_suffixed_placeholders_across_exact_fuzzy_and_dropped_suffix_layers() {
        let mappings = vec![
            entry("〔企01〕公司", "华东能源集团有限公司"),
            entry("〔年01〕年", "2026年"),
            entry("〔文01〕号", "楚办字〔2019〕28号"),
            entry("〔企02〕卫生院", "永定镇卫生院"),
        ];
        // Layer 1: exact match
        let exact_ai = "关于〔企01〕公司在〔年01〕年落实〔文01〕号并通知〔企02〕卫生院的纪要。";
        let exact_res = restore_document("d6", exact_ai, &mappings, false);
        assert!(!exact_res.synthetic_mode);
        assert_eq!(exact_res.exact_count, 4);
        assert_eq!(exact_res.fuzzy_count, 0);
        assert_eq!(
            exact_res.restored_text,
            "关于华东能源集团有限公司在2026年落实楚办字〔2019〕28号并通知永定镇卫生院的纪要。"
        );
        // Layer 2 & 3: bracket/bold rewrite + dropped suffix fallback
        let fuzzy_ai = "关于[企1]公司在**〔年01〕**年落实〔文01〕并通知〔企02〕的纪要。";
        let fuzzy_preview = restore_document("d6b", fuzzy_ai, &mappings, false);
        assert_eq!(fuzzy_preview.exact_count, 0);
        assert_eq!(fuzzy_preview.fuzzy_count, 4);
        let fuzzy_confirmed = restore_document("d6b", fuzzy_ai, &mappings, true);
        assert_eq!(
            fuzzy_confirmed.restored_text,
            "关于华东能源集团有限公司在2026年落实楚办字〔2019〕28号并通知永定镇卫生院的纪要。"
        );
    }
}
