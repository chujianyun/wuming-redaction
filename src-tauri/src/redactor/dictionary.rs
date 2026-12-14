use crate::domain::{DictGroup, EntityCategory, MatchSource, Span};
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
            Some(DictGroup {
                primary,
                aliases,
                category: g.category,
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
        let (left, cat) = match trimmed.split_once("=>") {
            Some((l, r)) => (l.trim(), EntityCategory::from_code(r).unwrap_or(EntityCategory::Term)),
            None => (trimmed, EntityCategory::Term),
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
            format!("{} => {}", terms.join(" | "), g.category.code())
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
    patterns: Vec<(String, EntityCategory)>,
}

impl DictionaryMatcher {
    pub fn new(groups: &[DictGroup], whitelist: &HashSet<String>) -> Self {
        let mut seen = HashSet::new();
        let mut patterns: Vec<(String, EntityCategory)> = Vec::new();

        for group in groups {
            let all_terms = std::iter::once(&group.primary).chain(group.aliases.iter());
            for term in all_terms {
                let t = term.trim();
                if t.is_empty() || whitelist.contains(t) {
                    continue;
                }
                if seen.insert(t.to_string()) {
                    patterns.push((t.to_string(), group.category));
                }
            }
        }

        if patterns.is_empty() {
            return Self {
                automaton: None,
                patterns,
            };
        }

        let needles: Vec<&str> = patterns.iter().map(|(p, _)| p.as_str()).collect();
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
                let (_, category) = &self.patterns[m.pattern().as_usize()];
                !splits_number(text, m.start(), m.end(), *category)
            })
            .map(|m| {
                let (pattern, category) = &self.patterns[m.pattern().as_usize()];
                Span {
                    start: m.start(),
                    end: m.end(),
                    text: pattern.clone(),
                    category: *category,
                    source: MatchSource::Dict,
                    confidence: None,
                }
            })
            .collect()
    }
}
