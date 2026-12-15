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
    let mut cursor = 0usize;

    for caps in token_scanner().captures_iter(ai_text) {
        let full = caps.get(0).unwrap();
        let inner_raw = caps.get(2).unwrap().as_str();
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
    }
}

pub fn zero_residual_gate_passes(results: &[DocRestoreResult]) -> bool {
    results.iter().all(|r| r.fuzzy_count == 0)
}
