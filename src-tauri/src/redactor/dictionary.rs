use crate::domain::{DictGroup, EntityCategory, MatchSource, Span};
use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DepartmentConfig {
    pub version: u32,
    pub whitelist: Vec<String>,
    pub dictionary: Vec<DictGroup>,
}

impl DepartmentConfig {
    pub fn to_toml(&self) -> Result<String, toml::ser::Error> {
        toml::to_string_pretty(self)
    }

    pub fn from_toml(raw: &str) -> Result<Self, toml::de::Error> {
        toml::from_str(raw)
    }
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
            .map(|m| {
                let (pattern, category) = &self.patterns[m.pattern().as_usize()];
                Span {
                    start: m.start(),
                    end: m.end(),
                    text: pattern.clone(),
                    category: *category,
                    source: MatchSource::Dict,
                }
            })
            .collect()
    }
}
