use crate::domain::{
    ActiveModelBackendInfo, BatchRedactionOutput, DictGroup, DiscoveredTerm, DocInput,
    DocRedactionResult, EntityCategory, LayerHitStats, MappingEntry, MatchSource,
    OfflineModelInfo, RedactedSegment, RuleConfig, Span,
};
use crate::redactor::dictionary::DictionaryMatcher;
use crate::redactor::hardware::ExecutionContext;
use crate::redactor::model_adapter::{
    scan_models_in_dir, BaselineLocalDetector, ModelDetector, BUILTIN_MODEL_ID,
};
use crate::redactor::onnx_engine::OnnxTokenClassifier;
use crate::redactor::rules::{detect_secret_markers, find_regex_spans};
use crate::redactor::session_registry::ModelSessionRegistry;
use aho_corasick::{AhoCorasickBuilder, MatchKind};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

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
            confidence: span.confidence,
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
    redact_batch_internal(
        docs,
        whitelist,
        dict_groups,
        config,
        offline_model_enabled,
        offline_model_enabled,
        &[],
        Vec::new(),
    )
}

pub fn redact_batch_with_models(
    docs: &[DocInput],
    whitelist: &[String],
    dict_groups: &[DictGroup],
    config: &RuleConfig,
    offline_model_enabled: bool,
    enabled_model_ids: &[String],
    models_dir: &Path,
    execution_context: &ExecutionContext,
    registry: &ModelSessionRegistry,
) -> BatchRedactionOutput {
    let mut use_baseline = false;
    let mut loaded_onnx: Vec<(OfflineModelInfo, Arc<OnnxTokenClassifier>)> = Vec::new();
    let mut model_warnings: Vec<String> = Vec::new();

    if offline_model_enabled && config.org_person {
        let catalog = scan_models_in_dir(models_dir);
        let catalog_by_id: HashMap<&str, &OfflineModelInfo> =
            catalog.iter().map(|m| (m.id.as_str(), m)).collect();

        let mut seen_ids = HashSet::new();
        let mut degraded_to_baseline = false;

        for raw_id in enabled_model_ids {
            let model_id = raw_id.trim();
            if model_id.is_empty() || !seen_ids.insert(model_id.to_string()) {
                continue;
            }
            if model_id == BUILTIN_MODEL_ID {
                use_baseline = true;
                continue;
            }

            let Some(&model_info) = catalog_by_id.get(model_id) else {
                // Unknown model IDs in legacy settings.json are silently ignored per Spec.
                continue;
            };
            if !model_info.engine_ready {
                degraded_to_baseline = true;
                let note = model_info
                    .engine_note
                    .as_deref()
                    .unwrap_or("当前版本暂未接入该模型推理引擎");
                model_warnings.push(format!(
                    "离线模型「{}」暂不可运行（{}），已自动降级为词库 + 正则 + 内置启发式基线，请人工复核。",
                    model_info.name, note
                ));
                continue;
            }

            let model_dir = models_dir.join(&model_info.id);
            if !model_info.installed && !model_dir.exists() {
                continue;
            }

            match registry.get_or_load(&model_info.id, &model_dir, execution_context) {
                Ok(classifier) => {
                    loaded_onnx.push((model_info.clone(), classifier));
                }
                Err(err) => {
                    degraded_to_baseline = true;
                    model_warnings.push(format!(
                        "离线模型「{}」加载失败（{}），已自动降级为词库 + 正则 + 内置启发式基线，请检查模型包文件并人工复核。",
                        model_info.name, err
                    ));
                }
            }
        }

        if degraded_to_baseline {
            use_baseline = true;
        }
    }

    redact_batch_internal(
        docs,
        whitelist,
        dict_groups,
        config,
        offline_model_enabled,
        use_baseline,
        &loaded_onnx,
        model_warnings,
    )
}

#[allow(clippy::too_many_arguments)]
fn redact_batch_internal(
    docs: &[DocInput],
    whitelist: &[String],
    dict_groups: &[DictGroup],
    config: &RuleConfig,
    offline_model_enabled: bool,
    use_baseline: bool,
    loaded_onnx: &[(OfflineModelInfo, Arc<OnnxTokenClassifier>)],
    mut model_warnings: Vec<String>,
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
    let mut warned_inference_models: HashSet<String> = HashSet::new();

    for doc in docs {
        let mut candidates = Vec::new();

        if config.org_person {
            candidates.extend(dict_matcher.find_spans(&doc.content));
            if offline_model_enabled {
                let mut baseline_ran = false;
                if use_baseline {
                    candidates.extend(model_detector.detect(&doc.content, &whitelist_set));
                    baseline_ran = true;
                }

                for (model_info, classifier) in loaded_onnx {
                    match classifier.detect_result(&doc.content, &whitelist_set) {
                        Ok(spans) => candidates.extend(spans),
                        Err(err) => {
                            if warned_inference_models.insert(model_info.id.clone()) {
                                model_warnings.push(format!(
                                    "离线模型「{}」推理失败（{}），已自动降级为词库 + 正则 + 内置启发式基线，请检查模型包文件并人工复核。",
                                    model_info.name, err
                                ));
                            }
                            if !baseline_ran {
                                candidates
                                    .extend(model_detector.detect(&doc.content, &whitelist_set));
                                baseline_ran = true;
                            }
                        }
                    }
                }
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
        let mut layer_stats = LayerHitStats::default();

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
            let seg_confidence = span.confidence.or(entry.confidence);
            match entry.source {
                MatchSource::Dict => layer_stats.dict_count += 1,
                MatchSource::Regex => layer_stats.regex_count += 1,
                MatchSource::Model => {
                    layer_stats.model_count += 1;
                    if let Some(conf) = seg_confidence {
                        if conf < 0.85 {
                            layer_stats.low_confidence_count += 1;
                        }
                    }
                }
            }
            redacted_text.push_str(&entry.token);
            segments.push(RedactedSegment::Token {
                token: entry.token.clone(),
                orig: entry.orig.clone(),
                category: entry.category,
                source: entry.source,
                confidence: seg_confidence,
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
            layer_stats,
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

    let active_inference_backends = loaded_onnx
        .iter()
        .map(|(model_info, classifier)| {
            let status = classifier.backend_status();
            ActiveModelBackendInfo {
                model_id: model_info.id.clone(),
                active_provider: status.active_provider,
                fell_back_to_cpu: status.fell_back_to_cpu,
                fallback_reason: status.fallback_reason,
            }
        })
        .collect();

    BatchRedactionOutput {
        results,
        global_mappings,
        discovered_terms: global_discovered,
        active_inference_backends,
        model_warnings,
    }
}

fn is_ascii_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric()
}

fn has_clean_ascii_boundary(text: &str, start: usize, end: usize) -> bool {
    let bytes = text.as_bytes();
    if start < end && is_ascii_word_byte(bytes[start]) && start > 0 && is_ascii_word_byte(bytes[start - 1]) {
        return false;
    }
    if start < end && is_ascii_word_byte(bytes[end - 1]) && end < bytes.len() && is_ascii_word_byte(bytes[end]) {
        return false;
    }
    true
}

/// Applies pre-allocated redaction mappings to an arbitrary text chunk (such as a DOCX paragraph
/// or XLSX shared string) in a single deterministic pass without corrupting unrelated substrings.
///
/// Key guarantees:
/// - `Amount` entries (which may be bare numbers like `"100"` when `keep_amount_unit` is true)
///   are ONLY replaced at spans confirmed by the deterministic amount regex in `text`, so `"100%"`,
///   `"1000"`, or `"第100条"` are never corrupted.
/// - `Date` entries found by the date rules follow the same principle, so `"1月1日"` never rewrites
///   the tail of `"11月1日"`. Dates the user added to the dictionary are still replaced literally.
/// - Whitelisted terms are never replaced.
/// - Single-pass emission eliminates chained replacement pollution.
pub fn apply_mappings_safely(
    text: &str,
    mappings: &[MappingEntry],
    rules: &RuleConfig,
    whitelist: &HashSet<String>,
) -> String {
    if text.is_empty() || mappings.is_empty() {
        return text.to_string();
    }

    let mut token_by_orig: HashMap<&str, &MappingEntry> = HashMap::with_capacity(mappings.len());
    for entry in mappings {
        if !entry.orig.is_empty() && !whitelist.contains(&entry.orig) {
            token_by_orig.entry(entry.orig.as_str()).or_insert(entry);
        }
    }
    if token_by_orig.is_empty() {
        return text.to_string();
    }

    let mut candidates: Vec<Span> = Vec::new();

    // 1. Context-aware regex spans (mandatory for Amount and rule-detected Date; also gives exact boundaries for IDs/phones/IPs).
    for span in find_regex_spans(text, rules, whitelist) {
        if let Some(entry) = token_by_orig.get(span.text.as_str()) {
            candidates.push(Span {
                start: span.start,
                end: span.end,
                text: span.text,
                category: entry.category,
                source: entry.source,
                confidence: entry.confidence,
            });
        }
    }

    // 2. Remaining literal spans via leftmost-longest Aho-Corasick.
    let mut literal_needles: Vec<&str> = Vec::new();
    let mut literal_entries: Vec<&MappingEntry> = Vec::new();
    for entry in mappings {
        if entry.orig.is_empty() || whitelist.contains(&entry.orig) {
            continue;
        }
        if entry.category == EntityCategory::Amount
            || (entry.category == EntityCategory::Date && entry.source == MatchSource::Regex)
        {
            continue;
        }
        if !literal_needles.contains(&entry.orig.as_str()) {
            literal_needles.push(entry.orig.as_str());
            literal_entries.push(entry);
        }
    }

    if !literal_needles.is_empty() {
        if let Ok(ac) = AhoCorasickBuilder::new()
            .match_kind(MatchKind::LeftmostLongest)
            .build(&literal_needles)
        {
            for m in ac.find_iter(text) {
                let entry = literal_entries[m.pattern().as_usize()];
                let needs_boundary = matches!(
                    entry.category,
                    EntityCategory::Phone
                        | EntityCategory::IdCard
                        | EntityCategory::BankCard
                        | EntityCategory::CreditCode
                        | EntityCategory::Ip
                );
                if needs_boundary && !has_clean_ascii_boundary(text, m.start(), m.end()) {
                    continue;
                }
                candidates.push(Span {
                    start: m.start(),
                    end: m.end(),
                    text: entry.orig.clone(),
                    category: entry.category,
                    source: entry.source,
                    confidence: entry.confidence,
                });
            }
        }
    }

    if candidates.is_empty() {
        return text.to_string();
    }

    let accepted = resolve_overlaps(candidates);
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0usize;
    for span in accepted {
        if span.start > cursor {
            out.push_str(&text[cursor..span.start]);
        }
        if let Some(entry) = token_by_orig.get(span.text.as_str()) {
            out.push_str(&entry.token);
        } else {
            out.push_str(&text[span.start..span.end]);
        }
        cursor = span.end;
    }
    if cursor < text.len() {
        out.push_str(&text[cursor..]);
    }
    out
}
