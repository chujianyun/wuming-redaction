use crate::domain::{
    is_valid_custom_tag_code, DictGroup, EntityCategory, MatchSource, Span,
};
use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::Path;

fn default_department_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DepartmentConfig {
    #[serde(default = "default_department_version")]
    pub version: u32,
    #[serde(default)]
    pub whitelist: Vec<String>,
    #[serde(default)]
    pub dictionary: Vec<DictGroup>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedDepartmentConfig {
    pub version: u32,
    pub whitelist: Vec<String>,
    pub dictionary: Vec<DictGroup>,
    pub dict_raw: String,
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
    let cfg = DepartmentConfig::from_toml(raw)
        .map_err(|e| format!("解析处室共享词库 TOML 失败: {e}"))?;
    let whitelist: Vec<String> = cfg
        .whitelist
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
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
            Some(DictGroup {
                primary,
                aliases,
                category: g.category,
                custom_code,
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
    })
}

pub fn load_department_toml_from_path(path: &Path) -> Result<ImportedDepartmentConfig, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("读取 TOML 配置文件失败: {e}"))?;
    parse_department_toml(&raw)
}

pub fn parse_dict_dsl(raw: &str, auto_terms: &HashSet<String>) -> Vec<DictGroup> {
    let mut groups = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let (left, cat, custom_code) = match trimmed.split_once("=>") {
            Some((l, r)) => {
                let code = r.trim();
                if let Some(builtin) = EntityCategory::from_code(code) {
                    (l.trim(), builtin, None)
                } else if is_valid_custom_tag_code(code) {
                    (l.trim(), EntityCategory::Term, Some(code.to_string()))
                } else {
                    (l.trim(), EntityCategory::Term, None)
                }
            }
            None => (trimmed, EntityCategory::Term, None),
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
                auto_added: auto_terms.contains(primary),
            });
        }
    }
    groups
}

pub fn serialize_dict_dsl(groups: &[DictGroup]) -> String {
    groups
        .iter()
        .map(|g| {
            let mut terms = vec![g.primary.as_str()];
            terms.extend(g.aliases.iter().map(String::as_str));
            format!("{} => {}", terms.join(" | "), g.effective_code())
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// True when `start..end` would cut a number in half, e.g. `3200` inside `13200`. Amounts also refuse
/// `3200` inside `3200.5` or `1,3200`. Preview and Office export share this so both replace the same text.
pub(crate) fn splits_number(text: &str, start: usize, end: usize, category: EntityCategory) -> bool {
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

pub struct DictionaryMatcher {
    automaton: Option<AhoCorasick>,
    patterns: Vec<(String, EntityCategory, Option<String>)>,
}

impl DictionaryMatcher {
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
        ac.find_iter(text)
            .filter(|m| {
                let (_, category, _) = &self.patterns[m.pattern().as_usize()];
                !splits_number(text, m.start(), m.end(), *category)
            })
            .map(|m| {
                let (pattern, category, custom_code) = &self.patterns[m.pattern().as_usize()];
                Span {
                    start: m.start(),
                    end: m.end(),
                    text: pattern.clone(),
                    category: *category,
                    custom_code: custom_code.clone(),
                    source: MatchSource::Dict,
                    confidence: None,
                }
            })
            .collect()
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

        let doc = DocInput {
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
}
