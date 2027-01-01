use crate::domain::{
    is_valid_custom_tag_code, CustomTag, DictGroup, EntityCategory, MatchSource, Span,
};
use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashSet;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

fn default_department_version() -> u32 {
    1
}

const MAX_CUSTOM_TAGS: usize = 12;

fn is_reserved_custom_tag_code(code: &str) -> bool {
    let trimmed = code.trim();
    EntityCategory::from_code(trimmed).is_some() || matches!(trimmed, "临" | "年")
}

pub fn sanitize_custom_tags(tags: Vec<CustomTag>) -> Vec<CustomTag> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for tag in tags {
        let code = tag.code.trim().to_string();
        let label: String = tag.label.trim().chars().take(10).collect();
        if !is_valid_custom_tag_code(&code)
            || label.is_empty()
            || is_reserved_custom_tag_code(&code)
            || !seen.insert(code.clone())
        {
            continue;
        }
        out.push(CustomTag { code, label });
        if out.len() >= MAX_CUSTOM_TAGS {
            break;
        }
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DepartmentConfig {
    #[serde(default = "default_department_version")]
    pub version: u32,
    #[serde(default)]
    pub whitelist: Vec<String>,
    #[serde(default)]
    pub dictionary: Vec<DictGroup>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", alias = "customTags")]
    pub custom_tags: Vec<CustomTag>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedDepartmentConfig {
    pub version: u32,
    pub whitelist: Vec<String>,
    pub dictionary: Vec<DictGroup>,
    pub dict_raw: String,
    #[serde(default)]
    pub custom_tags: Vec<CustomTag>,
}

impl DepartmentConfig {
    pub fn to_toml(&self) -> Result<String, toml::ser::Error> {
        toml::to_string_pretty(self)
    }

    pub fn from_toml(raw: &str) -> Result<Self, toml::de::Error> {
        toml::from_str(raw)
    }
}

pub fn parse_department_toml(raw: &str) -> Result<ImportedDepartmentConfig, String> {
    let clean = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let cfg = DepartmentConfig::from_toml(clean)
        .map_err(|_| "无法解析该词库备份文件，请确认选择的是软件导出的 .toml 文件".to_string())?;
    let whitelist: Vec<String> = cfg
        .whitelist
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let custom_tags = sanitize_custom_tags(cfg.custom_tags);
    let dictionary: Vec<DictGroup> = cfg
        .dictionary
        .into_iter()
        .filter_map(|g| {
            let primary = g.primary.trim().to_string();
            if primary.is_empty() {
                return None;
            }
            let aliases: Vec<String> = g
                .aliases
                .into_iter()
                .map(|a| a.trim().to_string())
                .filter(|a| !a.is_empty() && a != &primary)
                .collect();
            let custom_code = g
                .custom_code
                .map(|c| c.trim().to_string())
                .filter(|c| is_valid_custom_tag_code(c) && EntityCategory::from_code(c).is_none());
            let custom_replacement = g
                .custom_replacement
                .map(|r| r.trim().to_string())
                .filter(|r| !r.is_empty());
            Some(DictGroup {
                primary,
                aliases,
                category: g.category,
                custom_code,
                custom_replacement,
                auto_added: g.auto_added,
            })
        })
        .collect();
    let dict_raw = serialize_dict_dsl(&dictionary);
    Ok(ImportedDepartmentConfig {
        version: cfg.version,
        whitelist,
        dictionary,
        dict_raw,
        custom_tags,
    })
}

pub fn load_department_toml_from_path(path: &Path) -> Result<ImportedDepartmentConfig, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取词库文件失败：{e}"))?;
    let raw = String::from_utf8(bytes)
        .map_err(|_| "文件编码不是 UTF-8，请确认选择的是软件导出的 .toml 词库文件".to_string())?;
    parse_department_toml(&raw)
}

pub fn parse_dict_dsl(raw: &str, auto_terms: &HashSet<String>) -> Vec<DictGroup> {
    let mut groups = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let (left, cat, custom_code, custom_replacement) = match trimmed.split_once("=>") {
            Some((l, r)) => {
                let right = r.trim();
                let (code_raw, repl_raw) = match right.split_once('=') {
                    Some((c, rep)) => {
                        let rep_t = rep.trim();
                        (
                            c.trim(),
                            if rep_t.is_empty() {
                                None
                            } else {
                                Some(rep_t.to_string())
                            },
                        )
                    }
                    None => (right, None),
                };
                if let Some(builtin) = EntityCategory::from_code(code_raw) {
                    (l.trim(), builtin, None, repl_raw)
                } else if is_valid_custom_tag_code(code_raw) {
                    (l.trim(), EntityCategory::Term, Some(code_raw.to_string()), repl_raw)
                } else if repl_raw.is_some() {
                    (l.trim(), EntityCategory::Custom, None, repl_raw)
                } else {
                    (l.trim(), EntityCategory::Term, None, None)
                }
            }
            None => (trimmed, EntityCategory::Term, None, None),
        };
        let parts: Vec<String> = left
            .split('|')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if let Some((primary, rest)) = parts.split_first() {
            groups.push(DictGroup {
                primary: primary.clone(),
                aliases: rest.to_vec(),
                category: cat,
                custom_code,
                custom_replacement,
                auto_added: auto_terms.contains(primary),
            });
        }
    }
    groups
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ParsedDictCacheKey {
    raw_hash: u64,
    raw_len: usize,
    auto_hash: u64,
    auto_count: usize,
}

static PARSED_DICT_CACHE: OnceLock<Mutex<Option<(ParsedDictCacheKey, Arc<Vec<DictGroup>>)>>> =
    OnceLock::new();

pub fn parse_dict_dsl_cached(raw: &str, auto_terms: &HashSet<String>) -> Arc<Vec<DictGroup>> {
    let mut raw_hasher = DefaultHasher::new();
    raw.hash(&mut raw_hasher);
    let mut sorted_auto: Vec<&str> = auto_terms.iter().map(|s| s.as_str()).collect();
    sorted_auto.sort_unstable();
    let mut auto_hasher = DefaultHasher::new();
    for term in sorted_auto {
        term.hash(&mut auto_hasher);
    }
    let key = ParsedDictCacheKey {
        raw_hash: raw_hasher.finish(),
        raw_len: raw.len(),
        auto_hash: auto_hasher.finish(),
        auto_count: auto_terms.len(),
    };
    let cache = PARSED_DICT_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((cached_key, groups)) = guard.as_ref() {
            if *cached_key == key {
                return Arc::clone(groups);
            }
        }
    }
    let parsed = Arc::new(parse_dict_dsl(raw, auto_terms));
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((key, Arc::clone(&parsed)));
    }
    parsed
}

pub fn serialize_dict_dsl(groups: &[DictGroup]) -> String {
    groups
        .iter()
        .map(|g| {
            let mut terms = vec![g.primary.as_str()];
            terms.extend(g.aliases.iter().map(String::as_str));
            let repl = g
                .custom_replacement
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            match repl {
                Some(r) => format!("{} => {}={r}", terms.join(" | "), g.effective_code()),
                None => format!("{} => {}", terms.join(" | "), g.effective_code()),
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// True when `start..end` would cut a number in half, e.g. `3200` inside `13200`. Amounts also refuse
/// `3200` inside `3200.5` or `1,3200`. Explicit `Sensitive` ("敏感词（敏）") and `Custom` ("自定义（自）")
/// terms are exempt so users can redact embedded region/unit code prefixes such as `0571` in `[2026]05710001`.
/// Preview and Office export share this so both replace the same text.
pub(crate) fn splits_number(text: &str, start: usize, end: usize, category: EntityCategory) -> bool {
    if matches!(category, EntityCategory::Sensitive | EntityCategory::Custom) {
        return false;
    }
    let bytes = text.as_bytes();
    if start >= end {
        return false;
    }
    let digit = |i: Option<usize>| i.and_then(|i| bytes.get(i)).is_some_and(u8::is_ascii_digit);
    let joiner = |i: Option<usize>| {
        category == EntityCategory::Amount
            && i.and_then(|i| bytes.get(i)).is_some_and(|b| matches!(b, b'.' | b','))
    };
    let before = start.checked_sub(1);
    let before2 = start.checked_sub(2);
    (bytes[start].is_ascii_digit() && (digit(before) || (joiner(before) && digit(before2))))
        || (bytes[end - 1].is_ascii_digit()
            && (digit(Some(end)) || (joiner(Some(end)) && digit(Some(end + 1)))))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct MatcherCacheKey {
    hash: u64,
    group_count: usize,
    whitelist_count: usize,
    total_bytes: usize,
}

static DICT_MATCHER_CACHE: OnceLock<Mutex<Option<(MatcherCacheKey, Arc<DictionaryMatcher>)>>> =
    OnceLock::new();

fn compute_matcher_cache_key(groups: &[DictGroup], whitelist: &HashSet<String>) -> MatcherCacheKey {
    let mut hasher = DefaultHasher::new();
    let mut total_bytes = 0usize;
    groups.len().hash(&mut hasher);
    for g in groups {
        g.primary.hash(&mut hasher);
        total_bytes += g.primary.len();
        g.aliases.len().hash(&mut hasher);
        for a in &g.aliases {
            a.hash(&mut hasher);
            total_bytes += a.len();
        }
        std::mem::discriminant(&g.category).hash(&mut hasher);
        g.custom_code.hash(&mut hasher);
        if let Some(code) = &g.custom_code {
            total_bytes += code.len();
        }
        g.custom_replacement.hash(&mut hasher);
        if let Some(repl) = &g.custom_replacement {
            total_bytes += repl.len();
        }
    }
    let mut sorted_wl: Vec<&str> = whitelist.iter().map(|s| s.as_str()).collect();
    sorted_wl.sort_unstable();
    sorted_wl.len().hash(&mut hasher);
    for w in sorted_wl {
        w.hash(&mut hasher);
        total_bytes += w.len();
    }
    MatcherCacheKey {
        hash: hasher.finish(),
        group_count: groups.len(),
        whitelist_count: whitelist.len(),
        total_bytes,
    }
}

pub struct DictionaryMatcher {
    automaton: Option<AhoCorasick>,
    patterns: Vec<(String, EntityCategory, Option<String>)>,
}

impl DictionaryMatcher {
    pub fn get_or_build(groups: &[DictGroup], whitelist: &HashSet<String>) -> Arc<Self> {
        let key = compute_matcher_cache_key(groups, whitelist);
        let cache = DICT_MATCHER_CACHE.get_or_init(|| Mutex::new(None));
        if let Ok(guard) = cache.lock() {
            if let Some((cached_key, matcher)) = guard.as_ref() {
                if *cached_key == key {
                    return Arc::clone(matcher);
                }
            }
        }
        let built = Arc::new(Self::new(groups, whitelist));
        if let Ok(mut guard) = cache.lock() {
            *guard = Some((key, Arc::clone(&built)));
        }
        built
    }

    pub fn new(groups: &[DictGroup], whitelist: &HashSet<String>) -> Self {
        let mut seen = HashSet::new();
        let mut patterns: Vec<(String, EntityCategory, Option<String>)> = Vec::new();

        for group in groups {
            let custom_code = group
                .custom_code
                .as_deref()
                .map(str::trim)
                .filter(|c| is_valid_custom_tag_code(c) && EntityCategory::from_code(c).is_none())
                .map(str::to_string);
            let all_terms = std::iter::once(&group.primary).chain(group.aliases.iter());
            for term in all_terms {
                let t = term.trim();
                if t.is_empty() || whitelist.contains(t) {
                    continue;
                }
                if seen.insert(t.to_string()) {
                    patterns.push((t.to_string(), group.category, custom_code.clone()));
                }
            }
        }

        if patterns.is_empty() {
            return Self {
                automaton: None,
                patterns,
            };
        }

        let needles: Vec<&str> = patterns.iter().map(|(p, _, _)| p.as_str()).collect();
        let automaton = AhoCorasickBuilder::new()
            .match_kind(MatchKind::LeftmostLongest)
            .build(&needles)
            .ok();

        Self {
            automaton,
            patterns,
        }
    }

    pub fn find_spans(&self, text: &str) -> Vec<Span> {
        let Some(ac) = &self.automaton else {
            return Vec::new();
        };
        let mut out = Vec::new();
        let mut pos = 0usize;
        while pos < text.len() {
            let Some(m) = ac.find(aho_corasick::Input::new(text).span(pos..text.len())) else {
                break;
            };
            let (pattern, category, custom_code) = &self.patterns[m.pattern().as_usize()];
            if splits_number(text, m.start(), m.end(), *category) {
                let step = text[m.start()..]
                    .chars()
                    .next()
                    .map_or(1, char::len_utf8);
                pos = m.start() + step;
                continue;
            }
            out.push(Span {
                start: m.start(),
                end: m.end(),
                text: pattern.clone(),
                category: *category,
                custom_code: custom_code.clone(),
                source: MatchSource::Dict,
                confidence: None,
            });
            pos = m.end();
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{DocInput, RuleConfig};
    use crate::redactor::engine::redact_batch;
    use crate::restore::restore_document;

    #[test]
    fn parses_sensitive_and_custom_single_char_tags_and_round_trips() {
        let raw = "绝密代号X => 敏\n核心合同号 => 合\n普通术语 => 词";
        let groups = parse_dict_dsl(raw, &HashSet::new());
        assert_eq!(groups.len(), 3);
        assert_eq!(groups[0].category, EntityCategory::Sensitive);
        assert_eq!(groups[0].custom_code, None);
        assert_eq!(groups[1].category, EntityCategory::Term);
        assert_eq!(groups[1].custom_code.as_deref(), Some("合"));
        assert_eq!(groups[2].category, EntityCategory::Term);
        assert_eq!(groups[2].custom_code, None);

        assert_eq!(serialize_dict_dsl(&groups), raw);

        let doc = DocInput { table_fields: None,
            id: "d1".to_string(),
            name: "test.txt".to_string(),
            content: "本次涉及绝密代号X、核心合同号与普通术语。".to_string(),
        };
        let out = redact_batch(&[doc], &[], &groups, &RuleConfig::default(), false);
        let res = &out.results[0];
        assert_eq!(res.redacted_text, "本次涉及〔敏01〕、〔合01〕与〔词01〕。");

        let restored = restore_document("d1", &res.redacted_text, &res.mappings, false);
        assert_eq!(restored.restored_text, "本次涉及绝密代号X、核心合同号与普通术语。");
        assert_eq!(restored.exact_count, 3);
        assert_eq!(restored.fuzzy_count, 0);
    }

    #[test]
    fn sensitive_dict_term_matches_embedded_digit_code() {
        let doc = DocInput { table_fields: None,
            id: "d1".to_string(),
            name: "doc.txt".to_string(),
            content: "文号[2026]05710001，数量13200件。".to_string(),
        };
        let sensitive_groups = parse_dict_dsl("0571 => 敏\n3200 => 词", &HashSet::new());
        let out = redact_batch(&[doc], &[], &sensitive_groups, &RuleConfig::default(), false);
        assert_eq!(out.results[0].redacted_text, "文号[2026]〔敏01〕0001，数量13200件。");
    }

    #[test]
    fn caches_parsed_dict_dsl_for_identical_inputs() {
        let raw = "0571 => 敏\n测试单位 => 企";
        let auto = HashSet::new();
        let g1 = parse_dict_dsl_cached(raw, &auto);
        let g2 = parse_dict_dsl_cached(raw, &auto);
        assert!(Arc::ptr_eq(&g1, &g2));

        let g3 = parse_dict_dsl_cached("0571 => 敏\n另一单位 => 企", &auto);
        assert!(!Arc::ptr_eq(&g1, &g3));
    }

    #[test]
    fn feedback_101_custom_dict_code_replacement_dsl_and_three_modes() {
        let raw = "一州一策 => 自=一县一策\n0571 => 自\n历史敏感 => 敏\n历史专词 => 词";
        let groups = parse_dict_dsl(raw, &HashSet::new());
        assert_eq!(groups.len(), 4);
        assert_eq!(serialize_dict_dsl(&groups), raw);

        let content = "实行“一州一策”政策，文号[2026]05710001，涉及历史敏感与历史专词。";
        let doc = DocInput {
            table_fields: None,
            id: "d101".to_string(),
            name: "policy.docx".to_string(),
            content: content.to_string(),
        };

        // 1. Synthetic mode: custom replacement outputs literal "一县一策", "0571" matches inside digits.
        let mut syn_cfg = RuleConfig::default();
        syn_cfg.redaction_mode = crate::domain::RedactionMode::Synthetic;
        let out_syn = redact_batch(&[doc.clone()], &[], &groups, &syn_cfg, false);
        assert!(
            out_syn.results[0].redacted_text.contains("实行“一县一策”政策"),
            "synthetic mode must use custom replacement 一县一策, got: {}",
            out_syn.results[0].redacted_text
        );
        assert!(
            !out_syn.results[0].redacted_text.contains("0571"),
            "自 category must inherit splits_number exemption for embedded digits, got: {}",
            out_syn.results[0].redacted_text
        );
        let restored_syn = restore_document("d101", &out_syn.results[0].redacted_text, &out_syn.global_mappings, false);
        assert_eq!(restored_syn.restored_text, content);

        // 2. Placeholder mode: custom replacement still outputs "一县一策", plain 自 outputs 〔自01〕.
        let mut ph_cfg = RuleConfig::default();
        ph_cfg.redaction_mode = crate::domain::RedactionMode::Placeholder;
        let out_ph = redact_batch(&[doc.clone()], &[], &groups, &ph_cfg, false);
        assert!(
            out_ph.results[0].redacted_text.contains("实行“一县一策”政策"),
            "placeholder mode must honor explicit custom replacement, got: {}",
            out_ph.results[0].redacted_text
        );
        assert!(
            out_ph.results[0].redacted_text.contains("[2026]〔自01〕0001"),
            "plain 自 term must emit 〔自01〕 inside digits, got: {}",
            out_ph.results[0].redacted_text
        );
        assert!(out_ph.results[0].redacted_text.contains("〔敏01〕"));
        assert!(out_ph.results[0].redacted_text.contains("〔词01〕"));
        let restored_ph = restore_document("d101", &out_ph.results[0].redacted_text, &out_ph.global_mappings, false);
        assert_eq!(restored_ph.restored_text, content);

        // 3. Irreversible mask mode: masks with stars rather than exposing user-entered text.
        let mut mask_cfg = RuleConfig::default();
        mask_cfg.redaction_mode = crate::domain::RedactionMode::Mask;
        let out_mask = redact_batch(&[doc], &[], &groups, &mask_cfg, false);
        assert!(
            !out_mask.results[0].redacted_text.contains("一县一策")
                && out_mask.results[0].redacted_text.contains("一****策"),
            "mask mode must star-mask instead of outputting literal replacement, got: {}",
            out_mask.results[0].redacted_text
        );
    }
}
