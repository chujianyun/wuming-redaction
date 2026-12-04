use crate::domain::{
    BatchRedactionOutput, DictGroup, DiscoveredTerm, DocInput, DocRedactionResult, EntityCategory,
    MappingEntry, MatchSource, RedactedSegment, RuleConfig, Span,
};
use crate::redactor::dictionary::DictionaryMatcher;
use crate::redactor::model_adapter::{BaselineLocalDetector, ModelDetector};
use crate::redactor::rules::{detect_secret_markers, find_regex_spans};
use std::collections::{HashMap, HashSet};

fn resolve_overlaps(mut candidates: Vec<Span>) -> Vec<Span> {
    candidates.sort_by(|a, b| {
        b.source
            .priority()
            .cmp(&a.source.priority())
            .then_with(|| (b.end - b.start).cmp(&(a.end - a.start)))
            .then_with(|| a.start.cmp(&b.start))
    });

    let mut accepted: Vec<Span> = Vec::new();
    for cand in candidates {
        let overlaps = accepted
            .iter()
            .any(|s| !(cand.end <= s.start || cand.start >= s.end));
        if !overlaps {
            accepted.push(cand);
        }
    }
    accepted.sort_by_key(|s| s.start);
    accepted
}

#[derive(Default)]
struct TokenAllocator {
    counters: HashMap<EntityCategory, usize>,
    orig_to_entry: HashMap<String, MappingEntry>,
    ordered: Vec<MappingEntry>,
}

impl TokenAllocator {
    fn allocate(&mut self, span: &Span, config: &RuleConfig) -> MappingEntry {
        if let Some(existing) = self.orig_to_entry.get(&span.text) {
            return existing.clone();
        }
        let counter = self.counters.entry(span.category).or_insert(0);
        *counter += 1;
        let token = config.placeholder_style.format_token(span.category, *counter);
        let entry = MappingEntry {
            token,
            orig: span.text.clone(),
            category: span.category,
            source: span.source,
        };
        self.orig_to_entry.insert(span.text.clone(), entry.clone());
        self.ordered.push(entry.clone());
        entry
    }
}

pub fn redact_batch(
    docs: &[DocInput],
    whitelist: &[String],
    dict_groups: &[DictGroup],
    config: &RuleConfig,
    offline_model_enabled: bool,
) -> BatchRedactionOutput {
    let whitelist_set: HashSet<String> = whitelist
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let dict_terms: HashSet<String> = dict_groups
        .iter()
        .flat_map(|g| std::iter::once(g.primary.clone()).chain(g.aliases.iter().cloned()))
        .collect();

    let dict_matcher = DictionaryMatcher::new(dict_groups, &whitelist_set);
    let model_detector = BaselineLocalDetector;

    let mut shared_allocator = TokenAllocator::default();
    let mut results = Vec::with_capacity(docs.len());
    let mut global_discovered_seen = HashSet::new();
    let mut global_discovered = Vec::new();

    for doc in docs {
        let mut candidates = Vec::new();

        if config.org_person {
            candidates.extend(dict_matcher.find_spans(&doc.content));
            if offline_model_enabled {
                candidates.extend(model_detector.detect(&doc.content, &whitelist_set));
            }
        }

        candidates.extend(find_regex_spans(&doc.content, config, &whitelist_set));

        let accepted = resolve_overlaps(candidates);
        let secret_hits = detect_secret_markers(&doc.content);

        let mut local_allocator = TokenAllocator::default();
        let allocator = if config.shared_mapping {
            &mut shared_allocator
        } else {
            &mut local_allocator
        };

        let mut segments = Vec::new();
        let mut redacted_text = String::with_capacity(doc.content.len());
        let mut doc_mappings = Vec::new();
        let mut doc_mapping_tokens = HashSet::new();
        let mut doc_discovered = Vec::new();
        let mut doc_discovered_seen = HashSet::new();

        let mut cursor = 0usize;
        for span in &accepted {
            if span.start > cursor {
                let plain = &doc.content[cursor..span.start];
                redacted_text.push_str(plain);
                segments.push(RedactedSegment::Plain {
                    text: plain.to_string(),
                });
            }

            let entry = allocator.allocate(span, config);
            redacted_text.push_str(&entry.token);
            segments.push(RedactedSegment::Token {
                token: entry.token.clone(),
                orig: entry.orig.clone(),
                category: entry.category,
                source: entry.source,
            });

            if doc_mapping_tokens.insert(entry.token.clone()) {
                doc_mappings.push(entry.clone());
            }

            if span.source == MatchSource::Model
                && !dict_terms.contains(&span.text)
                && !whitelist_set.contains(&span.text)
            {
                if doc_discovered_seen.insert(span.text.clone()) {
                    doc_discovered.push(DiscoveredTerm {
                        text: span.text.clone(),
                        category: span.category,
                    });
                }
                if global_discovered_seen.insert(span.text.clone()) {
                    global_discovered.push(DiscoveredTerm {
                        text: span.text.clone(),
                        category: span.category,
                    });
                }
            }

            cursor = span.end;
        }

        if cursor < doc.content.len() {
            let tail = &doc.content[cursor..];
            redacted_text.push_str(tail);
            segments.push(RedactedSegment::Plain {
                text: tail.to_string(),
            });
        }

        results.push(DocRedactionResult {
            doc_id: doc.id.clone(),
            redacted_text,
            segments,
            mappings: doc_mappings,
            secret_hits,
            discovered_terms: doc_discovered,
        });
    }

    let global_mappings = if config.shared_mapping {
        shared_allocator.ordered
    } else {
        let mut seen = HashSet::new();
        let mut merged = Vec::new();
        for res in &results {
            for m in &res.mappings {
                if seen.insert(m.token.clone()) {
                    merged.push(m.clone());
                }
            }
        }
        merged
    };

    BatchRedactionOutput {
        results,
        global_mappings,
        discovered_terms: global_discovered,
    }
}
