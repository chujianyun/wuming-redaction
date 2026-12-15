use crate::domain::{DocRestoreResult, MappingEntry, RestoreSegment};
use regex::Regex;
use std::collections::HashMap;
use std::sync::OnceLock;

fn token_scanner() -> &'static Regex {
    static SCANNER: OnceLock<Regex> = OnceLock::new();
    SCANNER.get_or_init(|| {
        Regex::new(r"([〔【\[\(（])\s*([\u4e00-\u9fa5]\s*\d{2,})\s*([〕】\]\)）])").unwrap()
    })
}

pub fn strip_brackets(token: &str) -> String {
    token
        .trim_matches(|c| matches!(c, '〔' | '〕' | '【' | '】' | '[' | ']' | '(' | ')' | '（' | '）'))
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect()
}

/// Extracts all unique normalized placeholder tokens (without brackets/whitespace) from text.
pub fn extract_normalized_tokens(text: &str) -> Vec<String> {
    let mut set = std::collections::BTreeSet::new();
    for caps in token_scanner().captures_iter(text) {
        let inner_raw = caps.get(2).unwrap().as_str();
        let norm_inner: String = inner_raw.chars().filter(|c| !c.is_whitespace()).collect();
        if !norm_inner.is_empty() {
            set.insert(norm_inner);
        }
    }
    set.into_iter().collect()
}

/// Single-pass restoration: never re-scans replaced output, eliminating chained replacement pollution.
pub fn restore_document(
    doc_id: &str,
    ai_text: &str,
    mappings: &[MappingEntry],
    fuzzy_confirmed: bool,
) -> DocRestoreResult {
    let mut exact_map: HashMap<&str, &MappingEntry> = HashMap::new();
    let mut inner_map: HashMap<String, &MappingEntry> = HashMap::new();

    for entry in mappings {
        exact_map.insert(entry.token.as_str(), entry);
        inner_map.insert(strip_brackets(&entry.token), entry);
    }

    let mut segments = Vec::new();
    let mut restored_text = String::with_capacity(ai_text.len());
    let mut exact_count = 0usize;
    let mut fuzzy_count = 0usize;
    let mut unmatched_count = 0usize;
    let mut cursor = 0usize;

    for caps in token_scanner().captures_iter(ai_text) {
        let full = caps.get(0).unwrap();
        let lb = caps.get(1).unwrap().as_str();
        let inner_raw = caps.get(2).unwrap().as_str();
        let rb = caps.get(3).unwrap().as_str();
        let norm_inner: String = inner_raw.chars().filter(|c| !c.is_whitespace()).collect();

        if full.start() > cursor {
            let plain = &ai_text[cursor..full.start()];
            restored_text.push_str(plain);
            segments.push(RestoreSegment::Plain {
                text: plain.to_string(),
            });
        }

        let raw = full.as_str();
        if let Some(entry) = exact_map.get(raw) {
            exact_count += 1;
            restored_text.push_str(&entry.orig);
            segments.push(RestoreSegment::Restored {
                token: entry.token.clone(),
                orig: entry.orig.clone(),
            });
        } else if let Some(entry) = inner_map.get(&norm_inner) {
            if fuzzy_confirmed {
                exact_count += 1;
                restored_text.push_str(&entry.orig);
                segments.push(RestoreSegment::Restored {
                    token: entry.token.clone(),
                    orig: entry.orig.clone(),
                });
            } else {
                fuzzy_count += 1;
                restored_text.push_str(raw);
                segments.push(RestoreSegment::Fuzzy {
                    raw: raw.to_string(),
                    expected_token: entry.token.clone(),
                    orig: entry.orig.clone(),
                });
            }
        } else if (lb == "〔" && rb == "〕") || (lb == "【" && rb == "】") {
            unmatched_count += 1;
            restored_text.push_str(raw);
            segments.push(RestoreSegment::Unmatched {
                raw: raw.to_string(),
            });
        } else {
            restored_text.push_str(raw);
            segments.push(RestoreSegment::Plain {
                text: raw.to_string(),
            });
        }

        cursor = full.end();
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
}
