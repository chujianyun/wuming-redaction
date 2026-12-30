use crate::domain::{
    ActiveModelBackendInfo, BatchRedactionOutput, DictGroup, DiscoveredTerm, DocInput,
    DocRedactionResult, EntityCategory, LayerHitStats, MappingEntry, MatchSource,
    OfflineModelInfo, RedactedSegment, RedactionMode, RuleConfig, Span,
};
use crate::redactor::addresses::merge_adjacent_region_address_spans;
use crate::redactor::contacts::{find_contact_extra_spans, ContactExtraRuleOptions};
use crate::redactor::dates::{split_sandwich_date_span, DateRuleOptions};
use crate::redactor::dictionary::{splits_number, DictionaryMatcher};
use crate::redactor::fake_numbers::is_own_fake;
use crate::redactor::general_org::resolve_general_org_spans;
use crate::redactor::hardware::ExecutionContext;
use crate::redactor::model_adapter::{
    generic_title_spans, scan_models_in_dir, BaselineLocalDetector, ModelDetector, BUILTIN_MODEL_ID,
};
use crate::redactor::onnx_engine::{filter_spans_inside_whitelist, OnnxTokenClassifier};
use crate::redactor::public_org::resolve_public_org_spans;
use crate::redactor::regions::{
    extract_anchor_region_stems_from_mappings, extract_anchor_region_stems_from_spans,
    find_contextual_short_region_spans, find_whitelist_ranges, is_bare_short_region,
    merge_adjacent_region_spans,
};
use crate::redactor::rules::{
    find_phone_spans,
    detect_secret_markers, find_regex_spans, find_regex_spans_with_region_merge,
};
use crate::redactor::session_registry::ModelSessionRegistry;
use crate::redactor::suffix::extract_kept_entity_suffix;
use crate::redactor::suspects::{find_org_remainders, find_suspect_spans, SuspectSpan};
use crate::redactor::table_fields::{
    allowed, fields_in_text, judge, known_parts, normalize_label, replaced_anywhere, whole_cell_only, whole_cells, TableField,
};
use crate::redactor::synthetic::{
    choose_scale_factor, format_doc_no_placeholder_keep_year, format_partial_date_placeholder,
    mask_entity_with_opts, scale_amount_text, SyntheticGenerator,
};
#[cfg(test)]
use crate::redactor::synthetic::mask_entity;
use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::{Hash, Hasher};
use std::ops::Range;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

const ONNX_CACHE_MAX_ENTRIES: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct OnnxDocCacheKey {
    model_id: String,
    text_hash: u64,
    text_len: usize,
}

type OnnxCachedResult = Arc<(Vec<Span>, Vec<Span>)>;

#[derive(Default)]
struct OnnxDocCache {
    order: VecDeque<OnnxDocCacheKey>,
    entries: HashMap<OnnxDocCacheKey, OnnxCachedResult>,
}

static ONNX_DOC_CACHE: OnceLock<Mutex<OnnxDocCache>> = OnceLock::new();

pub fn clear_onnx_doc_cache() -> usize {
    let Some(cache) = ONNX_DOC_CACHE.get() else {
        return 0;
    };
    cache
        .lock()
        .map(|mut guard| {
            let count = guard.entries.len();
            guard.entries.clear();
            guard.order.clear();
            count
        })
        .unwrap_or(0)
}

pub fn onnx_doc_cache_len() -> usize {
    let Some(cache) = ONNX_DOC_CACHE.get() else {
        return 0;
    };
    cache.lock().map(|guard| guard.entries.len()).unwrap_or(0)
}

fn hash_text(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

fn detect_with_review_cached(
    model_id: &str,
    classifier: &OnnxTokenClassifier,
    text: &str,
    whitelist: &HashSet<String>,
) -> Result<(Vec<Span>, Vec<Span>), crate::redactor::onnx_engine::OnnxEngineError> {
    let key = OnnxDocCacheKey {
        model_id: model_id.to_string(),
        text_hash: hash_text(text),
        text_len: text.len(),
    };
    let cache = ONNX_DOC_CACHE.get_or_init(|| Mutex::new(OnnxDocCache::default()));
    let cached = cache.lock().ok().and_then(|mut guard| {
        let hit = guard.entries.get(&key).cloned()?;
        if let Some(pos) = guard.order.iter().position(|k| k == &key) {
            guard.order.remove(pos);
        }
        guard.order.push_back(key.clone());
        Some(hit)
    });
    let raw = match cached {
        Some(hit) => hit,
        None => {
            static EMPTY_WL: OnceLock<HashSet<String>> = OnceLock::new();
            let result = Arc::new(
                classifier.detect_with_review(text, EMPTY_WL.get_or_init(HashSet::new))?,
            );
            if let Ok(mut guard) = cache.lock() {
                if !guard.entries.contains_key(&key) {
                    guard.order.push_back(key.clone());
                }
                guard.entries.insert(key, Arc::clone(&result));
                while guard.order.len() > ONNX_CACHE_MAX_ENTRIES {
                    if let Some(evict) = guard.order.pop_front() {
                        guard.entries.remove(&evict);
                    }
                }
            }
            result
        }
    };
    let spans = filter_spans_inside_whitelist(text, raw.0.clone(), whitelist);
    let unsure = filter_spans_inside_whitelist(text, raw.1.clone(), whitelist);
    Ok((spans, unsure))
}

fn resolve_overlaps(mut candidates: Vec<Span>) -> Vec<Span> {
    // Keep full organization names intact when a regex-matched region or address falls strictly inside an Org span.
    let org_ranges: Vec<(usize, usize)> = candidates
        .iter()
        .filter(|s| s.category == EntityCategory::Org)
        .map(|s| (s.start, s.end))
        .collect();
    if !org_ranges.is_empty() {
        candidates.retain(|s| {
            if matches!(s.category, EntityCategory::Region | EntityCategory::Address)
                && s.source == MatchSource::Regex
            {
                !org_ranges
                    .iter()
                    .any(|&(os, oe)| os <= s.start && s.end <= oe && (oe - os) > (s.end - s.start))
            } else {
                true
            }
        });
    }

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

/// Keeps suspects that touch neither a redacted span, a whitelist range, nor an earlier suspect,
/// in document order. Confirming a term replaces it everywhere, so every other occurrence is marked too.
fn open_suspects(
    content: &str,
    mut found: Vec<SuspectSpan>,
    accepted: &[Span],
    whitelist: &HashSet<String>,
) -> Vec<SuspectSpan> {
    let wl_ranges = find_whitelist_ranges(content, whitelist);
    let mut seen = HashSet::new();
    let mut repeats = Vec::new();
    for s in &found {
        if !seen.insert(s.text.as_str()) {
            continue;
        }
        for (start, _) in content.match_indices(s.text.as_str()) {
            let end = start + s.text.len();
            if !splits_number(content, start, end, s.category)
                && !wl_ranges.iter().any(|&(ws, we)| start < we && ws < end)
            {
                repeats.push(SuspectSpan { start, end, ..s.clone() });
            }
        }
    }
    found.extend(repeats);

    let mut open: Vec<SuspectSpan> = Vec::new();
    for mut s in found {
        // When a street address suspect starts with already-redacted Region tokens (e.g. `杭州市西湖区文三路388号`),
        // trim the redacted region prefix so the street/building tail (`文三路388号`) still surfaces for review.
        if s.category == EntityCategory::Address {
            loop {
                let mut trimmed = false;
                for a in accepted {
                    if a.category == EntityCategory::Region && a.start <= s.start && a.end > s.start && a.end < s.end {
                        s.start = a.end;
                        s.text = content[s.start..s.end].to_string();
                        trimmed = true;
                        break;
                    }
                }
                if !trimmed {
                    break;
                }
            }
            if s.text.chars().count() < 4 {
                continue;
            }
        }
        if !whitelist.contains(s.text.as_str())
            && !wl_ranges.iter().any(|&(ws, we)| s.start < we && ws < s.end)
            && !accepted.iter().any(|a| s.start < a.end && a.start < s.end)
            && !open.iter().any(|o| s.start < o.end && o.start < s.end)
        {
            open.push(s);
        }
    }
    open.sort_by_key(|s| s.start);
    open
}

/// Emits `start..end` of the original text, splitting out the suspects inside it.
fn push_unredacted(
    segments: &mut Vec<RedactedSegment>,
    content: &str,
    start: usize,
    end: usize,
    suspects: &[SuspectSpan],
) {
    let mut cursor = start;
    for s in suspects.iter().filter(|s| s.start >= start && s.end <= end) {
        if s.start > cursor {
            segments.push(RedactedSegment::Plain {
                text: content[cursor..s.start].to_string(),
            });
        }
        segments.push(RedactedSegment::Suspect {
            text: s.text.clone(),
            category: s.category,
            reason: s.reason.clone(),
        });
        cursor = s.end;
    }
    if cursor < end {
        segments.push(RedactedSegment::Plain {
            text: content[cursor..end].to_string(),
        });
    }
}

fn is_csv(name: &str) -> bool {
    name.trim().to_ascii_lowercase().ends_with(".csv")
}

/// Labelled values from the tables of the whole batch.
#[derive(Default)]
struct TableValues {
    certain: HashMap<String, EntityCategory>,
    unsure: HashMap<String, (EntityCategory, String)>,
    /// Phones found in the text. They only explain the pieces of a cell; alone, the same digits may be a contract number.
    phones: HashSet<String>,
    inline: Vec<String>,
    inline_ac: Option<AhoCorasick>,
}

impl TableValues {
    fn collect(docs: &[DocInput], config: &RuleConfig, whitelist: &HashSet<String>) -> Self {
        let mut out = Self::default();
        for doc in docs {
            let from_text: Vec<TableField>;
            let fields = match &doc.table_fields {
                Some(fields) => fields,
                None => {
                    from_text = fields_in_text(&doc.content, is_csv(&doc.name));
                    &from_text
                }
            };
            for field in fields {
                let Some(judged) = judge(&field.label, &field.value) else { continue };
                if whitelist.contains(&field.value) || !allowed(&field.label, judged, config) {
                    continue;
                }
                if judged.certain {
                    out.certain.entry(field.value.clone()).or_insert(judged.category);
                } else {
                    out.unsure
                        .entry(field.value.clone())
                        .or_insert_with(|| (judged.category, format!("写在“{}”一栏", normalize_label(&field.label))));
                }
            }
            if config.social_account {
                let options = ContactExtraRuleOptions { license_plate: false, social_account: true };
                for span in find_contact_extra_spans(&doc.content, options, whitelist, config.email) {
                    out.certain.entry(span.text).or_insert(span.category);
                }
            }
            for span in find_phone_spans(&doc.content, config, whitelist) {
                if !is_own_fake(EntityCategory::Phone, &span.text) {
                    out.phones.insert(span.text);
                }
            }
        }
        out.certain.retain(|value, category| !is_own_fake(*category, value));
        out.inline = out.certain.iter().filter(|(v, c)| replaced_anywhere(**c, v)).map(|(v, _)| v.clone()).collect();
        out.inline.sort();
        if !out.inline.is_empty() {
            out.inline_ac = AhoCorasickBuilder::new()
                .match_kind(MatchKind::LeftmostLongest)
                .build(&out.inline)
                .ok();
        }
        out
    }

    fn spans(&self, doc: &DocInput) -> (Vec<Span>, Vec<SuspectSpan>) {
        let (mut spans, mut suspects) = (Vec::new(), Vec::new());
        if self.certain.is_empty() && self.unsure.is_empty() {
            return (spans, suspects);
        }
        let text = &doc.content;
        let span = |r: Range<usize>, category| Span {
            text: text[r.clone()].to_string(),
            start: r.start,
            end: r.end,
            category,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        };
        for cell in whole_cells(text, is_csv(&doc.name)) {
            let whole = &text[cell.clone()];
            let certain = |v: &str| self.certain.contains_key(v) || (v != whole && self.phones.contains(v));
            let sure = known_parts(text, cell.clone(), &certain);
            for part in &sure {
                let category = self.certain.get(&text[part.clone()]).copied();
                spans.push(span(part.clone(), category.unwrap_or(EntityCategory::Phone)));
            }
            if !sure.is_empty() {
                continue;
            }
            let known = |v: &str| certain(v) || self.unsure.contains_key(v);
            for part in known_parts(text, cell, &known) {
                if let Some((category, reason)) = self.unsure.get(&text[part.clone()]) {
                    suspects.push(SuspectSpan {
                        start: part.start,
                        end: part.end,
                        text: text[part].to_string(),
                        category: *category,
                        reason: reason.clone(),
                    });
                }
            }
        }
        if let Some(ac) = &self.inline_ac {
            for m in ac.find_iter(text) {
                if has_clean_ascii_boundary(text, m.start(), m.end()) {
                    spans.push(span(m.range(), self.certain[&self.inline[m.pattern().as_usize()]]));
                }
            }
        }
        (spans, suspects)
    }
}

#[derive(Debug, Clone)]
struct AliasMembership {
    group_id: usize,
    alias_slot: usize,
    code: String,
}

fn build_alias_lookup(
    groups: &[DictGroup],
    whitelist: &HashSet<String>,
) -> HashMap<String, AliasMembership> {
    let mut map = HashMap::new();
    for (gid, g) in groups.iter().enumerate() {
        let code = g.effective_code().to_string();
        let mut active_terms: Vec<&str> = Vec::new();
        let primary = g.primary.trim();
        if !primary.is_empty() && !whitelist.contains(primary) {
            active_terms.push(primary);
        }
        for alias in &g.aliases {
            let trimmed = alias.trim();
            if !trimmed.is_empty() && !whitelist.contains(trimmed) && !active_terms.contains(&trimmed) {
                active_terms.push(trimmed);
            }
        }
        for (slot, term) in active_terms.into_iter().enumerate() {
            map.entry(term.to_string()).or_insert_with(|| AliasMembership {
                group_id: gid,
                alias_slot: slot,
                code: code.clone(),
            });
        }
    }
    map
}

fn build_custom_replacement_lookup(
    session_terms: &[DictGroup],
    active_groups: &[DictGroup],
    whitelist: &HashSet<String>,
) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for g in session_terms.iter().chain(active_groups.iter()) {
        let Some(repl) = g
            .custom_replacement
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        for term in std::iter::once(&g.primary).chain(g.aliases.iter()) {
            let t = term.trim();
            if !t.is_empty() && !whitelist.contains(t) && repl != t {
                map.entry(t.to_string()).or_insert_with(|| repl.to_string());
            }
        }
    }
    map
}

struct TokenAllocator {
    counters: HashMap<String, usize>,
    group_base_index: HashMap<(String, usize), usize>,
    orig_to_entry: HashMap<String, MappingEntry>,
    used_tokens: HashSet<String>,
    ordered: Vec<MappingEntry>,
    synthetic: SyntheticGenerator,
    corpus_haystack: String,
    scale_factor: Option<f64>,
}

impl TokenAllocator {
    fn new(
        seed: u64,
        corpus_haystack: String,
        scale_factor: Option<f64>,
        date_opts: DateRuleOptions,
    ) -> Self {
        Self {
            counters: HashMap::new(),
            group_base_index: HashMap::new(),
            orig_to_entry: HashMap::new(),
            used_tokens: HashSet::new(),
            ordered: Vec::new(),
            synthetic: SyntheticGenerator::new_with_date_opts(
                seed,
                corpus_haystack.clone(),
                date_opts,
            ),
            corpus_haystack,
            scale_factor,
        }
    }

    fn allocate(
        &mut self,
        span: &Span,
        config: &RuleConfig,
        alias_lookup: &HashMap<String, AliasMembership>,
        custom_replacements: &HashMap<String, String>,
    ) -> MappingEntry {
        if let Some(existing) = self.orig_to_entry.get(&span.text) {
            return existing.clone();
        }
        let date_opts = DateRuleOptions {
            year: config.date_year,
            month: config.date_month,
            day: config.date_day,
        };
        let code = span.effective_code();
        let alias_info = if config.link_alias_tokens {
            alias_lookup.get(&span.text).filter(|info| info.code == code)
        } else {
            None
        };
        let explicit_replacement = if span.source == MatchSource::Dict {
            custom_replacements
                .get(&span.text)
                .map(String::as_str)
                .filter(|r| !r.is_empty() && *r != span.text)
        } else {
            None
        };

        let token = match config.redaction_mode {
            RedactionMode::Mask => mask_entity_with_opts(&span.text, span.category, date_opts),
            RedactionMode::Synthetic => {
                if let Some(repl) = explicit_replacement {
                    let mut chosen = repl.to_string();
                    if self.used_tokens.contains(&chosen) {
                        for n in 2..=999 {
                            let alt = format!("{repl}-{n}");
                            if !self.used_tokens.contains(&alt) {
                                chosen = alt;
                                break;
                            }
                        }
                    }
                    self.synthetic.mark_used(&chosen);
                    chosen
                } else if span.category == EntityCategory::Amount {
                    if let Some(factor) = self.scale_factor {
                        if let Some(scaled) = scale_amount_text(&span.text, factor) {
                            if scaled != span.text
                                && !self.used_tokens.contains(&scaled)
                                && !self.corpus_haystack.contains(&scaled)
                            {
                                self.synthetic.mark_used(&scaled);
                                scaled
                            } else {
                                self.synthetic.generate_with_suffix(
                                    &span.text,
                                    span.category,
                                    alias_info.map(|a| a.group_id),
                                    alias_info.map_or(0, |a| a.alias_slot),
                                    config.keep_entity_suffix,
                                )
                            }
                        } else {
                            self.synthetic.generate_with_suffix(
                                &span.text,
                                span.category,
                                alias_info.map(|a| a.group_id),
                                alias_info.map_or(0, |a| a.alias_slot),
                                config.keep_entity_suffix,
                            )
                        }
                    } else {
                        self.synthetic.generate_with_suffix(
                            &span.text,
                            span.category,
                            alias_info.map(|a| a.group_id),
                            alias_info.map_or(0, |a| a.alias_slot),
                            config.keep_entity_suffix,
                        )
                    }
                } else {
                    self.synthetic.generate_with_suffix(
                        &span.text,
                        span.category,
                        alias_info.map(|a| a.group_id),
                        alias_info.map_or(0, |a| a.alias_slot),
                        config.keep_entity_suffix,
                    )
                }
            }
            RedactionMode::Placeholder => {
                if let Some(repl) = explicit_replacement {
                    let mut chosen = repl.to_string();
                    if self.used_tokens.contains(&chosen) {
                        for n in 2..=999 {
                            let alt = format!("{repl}-{n}");
                            if !self.used_tokens.contains(&alt) {
                                chosen = alt;
                                break;
                            }
                        }
                    }
                    chosen
                } else if span.category == EntityCategory::Amount {
                    if let Some(factor) = self.scale_factor {
                        if let Some(scaled) = scale_amount_text(&span.text, factor) {
                            if scaled != span.text
                                && !self.used_tokens.contains(&scaled)
                                && !self.corpus_haystack.contains(&scaled)
                            {
                                scaled
                            } else {
                                let counter = self.counters.entry(code.to_string()).or_insert(0);
                                *counter += 1;
                                config.placeholder_style.format_token_with_code(code, *counter)
                            }
                        } else {
                            let counter = self.counters.entry(code.to_string()).or_insert(0);
                            *counter += 1;
                            config.placeholder_style.format_token_with_code(code, *counter)
                        }
                    } else {
                        let counter = self.counters.entry(code.to_string()).or_insert(0);
                        *counter += 1;
                        config.placeholder_style.format_token_with_code(code, *counter)
                    }
                } else if span.category == EntityCategory::Date
                    && span.source == MatchSource::Regex
                    && !date_opts.all()
                {
                    if let Some(partial) = format_partial_date_placeholder(
                        &span.text,
                        date_opts,
                        config.keep_entity_suffix,
                        |sub_code| {
                            let counter = self.counters.entry(sub_code.to_string()).or_insert(0);
                            *counter += 1;
                            config
                                .placeholder_style
                                .format_token_with_code(sub_code, *counter)
                        },
                    ) {
                        partial
                    } else {
                        let counter = self.counters.entry(code.to_string()).or_insert(0);
                        *counter += 1;
                        let core_tok = config.placeholder_style.format_token_with_code(code, *counter);
                        if config.keep_entity_suffix {
                            if let Some(suf) = extract_kept_entity_suffix(&span.text, span.category) {
                                format!("{core_tok}{suf}")
                            } else {
                                core_tok
                            }
                        } else {
                            core_tok
                        }
                    }
                } else {
                    let core_tok = if let Some(info) = alias_info {
                        let group_key = (code.to_string(), info.group_id);
                        let base_idx = if let Some(&idx) = self.group_base_index.get(&group_key) {
                            idx
                        } else {
                            let counter = self.counters.entry(code.to_string()).or_insert(0);
                            *counter += 1;
                            let idx = *counter;
                            self.group_base_index.insert(group_key, idx);
                            idx
                        };
                        config
                            .placeholder_style
                            .format_alias_token_with_code(code, base_idx, info.alias_slot)
                    } else {
                        let counter = self.counters.entry(code.to_string()).or_insert(0);
                        *counter += 1;
                        config.placeholder_style.format_token_with_code(code, *counter)
                    };
                    if span.category == EntityCategory::DocNo && !config.date_year {
                        if let Some(kept_doc) = format_doc_no_placeholder_keep_year(
                            &span.text,
                            &core_tok,
                            config.keep_entity_suffix,
                        ) {
                            kept_doc
                        } else if config.keep_entity_suffix {
                            if let Some(suf) = extract_kept_entity_suffix(&span.text, span.category) {
                                format!("{core_tok}{suf}")
                            } else {
                                core_tok
                            }
                        } else {
                            core_tok
                        }
                    } else if config.keep_entity_suffix {
                        if let Some(suf) = extract_kept_entity_suffix(&span.text, span.category) {
                            format!("{core_tok}{suf}")
                        } else {
                            core_tok
                        }
                    } else {
                        core_tok
                    }
                }
            }
        };

        self.used_tokens.insert(token.clone());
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
        &[],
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
    session_terms: &[DictGroup],
) -> BatchRedactionOutput {
    let mut use_baseline = false;
    let mut loaded_onnx: Vec<(OfflineModelInfo, Arc<OnnxTokenClassifier>)> = Vec::new();
    let mut model_warnings: Vec<String> = Vec::new();

    if offline_model_enabled && config.uses_model() {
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
        session_terms,
    )
}

fn expand_sandwich_date_spans(spans: Vec<Span>, config: &RuleConfig) -> Vec<Span> {
    if config.redaction_mode != RedactionMode::Placeholder
        || !(config.date_year && !config.date_month && config.date_day)
    {
        return spans;
    }
    let mut out = Vec::with_capacity(spans.len());
    for span in spans {
        if let Some((y_span, d_span)) = split_sandwich_date_span(&span) {
            out.push(y_span);
            out.push(d_span);
        } else {
            out.push(span);
        }
    }
    out
}

/// Returns the filename stem before the last `.ext`, or the trimmed filename if none exists.
pub fn split_filename_stem(name: &str) -> &str {
    let trimmed = name.trim();
    match trimmed.rfind('.') {
        Some(dot) if dot > 0 && dot < trimmed.len() - 1 => &trimmed[..dot],
        _ => trimmed,
    }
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
    session_terms: &[DictGroup],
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

    // Filtered up front so that a switched-off name cannot hide another term inside it.
    let active_groups: Vec<DictGroup> =
        dict_groups.iter().filter(|g| config.allows_dict_term(g.category)).cloned().collect();
    let dict_matcher = DictionaryMatcher::get_or_build(&active_groups, &whitelist_set);
    // Terms confirmed one by one in this session apply whatever the rule switches say.
    let session_matcher = DictionaryMatcher::new(session_terms, &whitelist_set);
    let model_detector = BaselineLocalDetector;

    let alias_lookup = build_alias_lookup(&active_groups, &whitelist_set);
    let custom_replacements =
        build_custom_replacement_lookup(session_terms, &active_groups, &whitelist_set);
    let mut seed_hasher = DefaultHasher::new();
    for doc in docs {
        doc.content.hash(&mut seed_hasher);
    }
    let batch_seed = seed_hasher.finish();
    let active_scale_factor =
        if config.amount_proportional_scale && config.redaction_mode != RedactionMode::Mask {
            Some(config.custom_scale_factor_f64().unwrap_or_else(|| {
                choose_scale_factor(batch_seed.wrapping_add(config.amount_scale_seed_offset as u64))
            }))
        } else {
            None
        };
    let need_haystack =
        config.redaction_mode == RedactionMode::Synthetic || active_scale_factor.is_some();
    let corpus_haystack: String = if need_haystack {
        docs.iter()
            .map(|d| d.content.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        String::new()
    };

    let date_opts = DateRuleOptions {
        year: config.date_year,
        month: config.date_month,
        day: config.date_day,
    };
    let mut shared_allocator = TokenAllocator::new(
        batch_seed,
        corpus_haystack.clone(),
        active_scale_factor,
        date_opts,
    );
    let mut results = Vec::with_capacity(docs.len());
    let mut global_discovered_seen = HashSet::new();
    let mut global_discovered = Vec::new();
    let mut warned_inference_models: HashSet<String> = HashSet::new();

    let table_values = TableValues::collect(docs, config, &whitelist_set);

    // Pass 1: Detect primary spans & suspects for every doc so shared-batch short region anchors
    // (Feedback #102) can be derived cleanly across documents when `shared_mapping` is enabled.
    let mut prepared_docs: Vec<(Vec<Span>, Vec<SuspectSpan>, HashSet<String>)> =
        Vec::with_capacity(docs.len());
    let mut batch_anchor_stems: HashSet<String> = HashSet::new();

    for doc in docs {
        let mut candidates = session_matcher.find_spans(&doc.content);
        let mut suspects = find_suspect_spans(&doc.content, config, &whitelist_set);

        candidates.extend(dict_matcher.find_spans(&doc.content));
        if offline_model_enabled && config.uses_model() {
            let mut found: Vec<Span> = Vec::new();
            let mut baseline_ran = false;
            if use_baseline {
                found.extend(model_detector.detect(&doc.content, &whitelist_set));
                baseline_ran = true;
            }

            for (model_info, classifier) in loaded_onnx {
                match detect_with_review_cached(&model_info.id, classifier, &doc.content, &whitelist_set) {
                    Ok((spans, unsure)) => {
                        found.extend(spans);
                        suspects.extend(unsure.into_iter().map(|s| SuspectSpan {
                            reason: format!(
                                "模型不太确定（{:.0}%）",
                                s.confidence.unwrap_or_default() * 100.0
                            ),
                            start: s.start,
                            end: s.end,
                            text: s.text,
                            category: s.category,
                        }));
                    }
                    Err(err) => {
                        if warned_inference_models.insert(model_info.id.clone()) {
                            model_warnings.push(format!(
                                "离线模型「{}」推理失败（{}），已自动降级为词库 + 正则 + 内置启发式基线，请检查模型包文件并人工复核。",
                                model_info.name, err
                            ));
                        }
                        if !baseline_ran {
                            found.extend(model_detector.detect(&doc.content, &whitelist_set));
                            baseline_ran = true;
                        }
                    }
                }
            }
            if baseline_ran {
                suspects.extend(generic_title_spans(&doc.content, &whitelist_set));
            }
            // The models also report kinds the user may have switched off.
            candidates.extend(found.into_iter().filter(|s| config.allows(s.category)));
            suspects.retain(|s| config.allows(s.category));
        }

        candidates.extend(find_regex_spans_with_region_merge(
            &doc.content,
            config,
            &whitelist_set,
            false,
        ));
        let (table_spans, table_suspects) = table_values.spans(doc);
        candidates.extend(table_spans);
        suspects.extend(table_suspects);

        let accepted = resolve_overlaps(candidates);
        let accepted = if config.region_merge_adjacent {
            merge_adjacent_region_spans(&doc.content, accepted)
        } else {
            accepted
        };
        let accepted = if config.region_merge_org_suffix {
            resolve_public_org_spans(
                &doc.content,
                accepted,
                &whitelist_set,
                !config.region_admin || !config.region_town,
                config.region_merge_adjacent,
            )
        } else {
            accepted
        };
        let accepted = if config.org_general {
            resolve_general_org_spans(&doc.content, accepted, &whitelist_set)
        } else {
            accepted
        };
        let accepted = if config.region_merge_adjacent {
            merge_adjacent_region_address_spans(&doc.content, accepted)
        } else {
            accepted
        };
        let doc_anchors = if config.region_admin {
            extract_anchor_region_stems_from_spans(&accepted)
        } else {
            HashSet::new()
        };
        if config.shared_mapping {
            batch_anchor_stems.extend(doc_anchors.iter().cloned());
        }
        prepared_docs.push((accepted, suspects, doc_anchors));
    }

    // Pass 2: Inject two-channel bare short region spans (Channel 2 admin enumeration + Channel 1
    // derived anchors) and allocate deterministic tokens.
    for (doc, (mut accepted, suspects, doc_anchors)) in docs.iter().zip(prepared_docs.into_iter()) {
        let effective_anchors = if config.shared_mapping {
            &batch_anchor_stems
        } else {
            &doc_anchors
        };
        if config.region_admin {
            let claimed_ranges: Vec<(usize, usize)> =
                accepted.iter().map(|s| (s.start, s.end)).collect();
            let short_regions = find_contextual_short_region_spans(
                &doc.content,
                effective_anchors,
                &claimed_ranges,
                &whitelist_set,
            );
            if !short_regions.is_empty() {
                accepted.extend(short_regions);
                accepted.sort_by_key(|s| s.start);
            }
        }
        let accepted = expand_sandwich_date_spans(accepted, config);
        let mut suspects = suspects;
        suspects.extend(find_org_remainders(&doc.content, config, &accepted));
        let suspects = open_suspects(&doc.content, suspects, &accepted, &whitelist_set);
        let secret_hits = detect_secret_markers(&doc.content);

        let mut local_allocator = TokenAllocator::new(
            batch_seed,
            if need_haystack {
                doc.content.clone()
            } else {
                String::new()
            },
            active_scale_factor,
            date_opts,
        );
        let allocator = if config.shared_mapping {
            &mut shared_allocator
        } else {
            &mut local_allocator
        };

        let mut segments = Vec::new();
        let mut redacted_text = String::with_capacity(doc.content.len());
        let mut doc_mappings = Vec::new();
        let mut doc_mapping_origs = HashSet::new();
        let mut doc_discovered = Vec::new();
        let mut doc_discovered_seen = HashSet::new();
        let mut layer_stats = LayerHitStats::default();

        let mut cursor = 0usize;
        for span in &accepted {
            if span.start > cursor {
                let plain = &doc.content[cursor..span.start];
                redacted_text.push_str(plain);
                push_unredacted(&mut segments, &doc.content, cursor, span.start, &suspects);
            }

            let entry = allocator.allocate(span, config, &alias_lookup, &custom_replacements);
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

            if doc_mapping_origs.insert(entry.orig.clone()) {
                doc_mappings.push(entry.clone());
            }

            if span.source == MatchSource::Model
                && !matches!(span.category, EntityCategory::Amount | EntityCategory::Date)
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
            push_unredacted(&mut segments, &doc.content, cursor, doc.content.len(), &suspects);
        }

        let orig_stem = split_filename_stem(&doc.name);
        let redacted_name_stem = if orig_stem.is_empty() {
            String::new()
        } else {
            let mut stem_candidates = session_matcher.find_spans(orig_stem);
            stem_candidates.extend(dict_matcher.find_spans(orig_stem));
            if offline_model_enabled && config.uses_model() {
                let mut found: Vec<Span> = Vec::new();
                let mut baseline_ran = false;
                if use_baseline {
                    found.extend(model_detector.detect(orig_stem, &whitelist_set));
                    baseline_ran = true;
                }
                for (model_info, classifier) in loaded_onnx {
                    match detect_with_review_cached(&model_info.id, classifier, orig_stem, &whitelist_set) {
                        Ok((spans, _unsure)) => {
                            found.extend(spans);
                        }
                        Err(_) => {
                            if !baseline_ran {
                                found.extend(model_detector.detect(orig_stem, &whitelist_set));
                                baseline_ran = true;
                            }
                        }
                    }
                }
                stem_candidates.extend(found.into_iter().filter(|s| config.allows(s.category)));
            }
            stem_candidates.extend(find_regex_spans_with_region_merge(
                orig_stem,
                config,
                &whitelist_set,
                false,
            ));

            let stem_accepted = resolve_overlaps(stem_candidates);
            let stem_accepted = if config.region_merge_adjacent {
                merge_adjacent_region_spans(orig_stem, stem_accepted)
            } else {
                stem_accepted
            };
            let stem_accepted = if config.region_merge_org_suffix {
                resolve_public_org_spans(
                    orig_stem,
                    stem_accepted,
                    &whitelist_set,
                    !config.region_admin || !config.region_town,
                    config.region_merge_adjacent,
                )
            } else {
                stem_accepted
            };
            let stem_accepted = if config.org_general {
                resolve_general_org_spans(orig_stem, stem_accepted, &whitelist_set)
            } else {
                stem_accepted
            };
            let mut stem_accepted = if config.region_merge_adjacent {
                merge_adjacent_region_address_spans(orig_stem, stem_accepted)
            } else {
                stem_accepted
            };
            if config.region_admin {
                let stem_claimed: Vec<(usize, usize)> =
                    stem_accepted.iter().map(|s| (s.start, s.end)).collect();
                let stem_short = find_contextual_short_region_spans(
                    orig_stem,
                    effective_anchors,
                    &stem_claimed,
                    &whitelist_set,
                );
                if !stem_short.is_empty() {
                    stem_accepted.extend(stem_short);
                    stem_accepted.sort_by_key(|s| s.start);
                }
            }
            let stem_accepted = expand_sandwich_date_spans(stem_accepted, config);
            if stem_accepted.is_empty() {
                orig_stem.to_string()
            } else {
                let mut stem_out = String::with_capacity(orig_stem.len());
                let mut stem_cursor = 0usize;
                for span in &stem_accepted {
                    if span.start > stem_cursor {
                        stem_out.push_str(&orig_stem[stem_cursor..span.start]);
                    }
                    let entry =
                        allocator.allocate(span, config, &alias_lookup, &custom_replacements);
                    stem_out.push_str(&entry.token);
                    if doc_mapping_origs.insert(entry.orig.clone()) {
                        doc_mappings.push(entry.clone());
                    }
                    stem_cursor = span.end;
                }
                if stem_cursor < orig_stem.len() {
                    stem_out.push_str(&orig_stem[stem_cursor..]);
                }
                stem_out
            }
        };

        results.push(DocRedactionResult {
            doc_id: doc.id.clone(),
            redacted_text,
            redacted_name_stem,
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
                if seen.insert(m.orig.clone()) {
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
        amount_scale_factor: active_scale_factor,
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
/// - `Amount` entries found by the amount rules (which may be bare numbers like `"100"` when
///   `keep_amount_unit` is true) are ONLY replaced at spans confirmed by the same regex in `text`, so
///   `"100%"`, `"1000"`, or `"第100条"` are never corrupted.
/// - Amounts and other terms the user chose are replaced literally, exactly where the preview showed
///   them, because the rules did not recognise them in the first place.
/// - `Date` entries found by the date rules follow the same principle, so `"1月1日"` never rewrites
///   the tail of `"11月1日"`. Dates the user added to the dictionary are still replaced literally.
/// - Short or ordinary account values (a nickname, an 8-digit phone) are replaced only where they fill
///   a whole cell or line, exactly like the preview.
/// - Whitelisted terms are never replaced.
/// - Single-pass emission eliminates chained replacement pollution.
pub fn apply_mappings_safely(
    text: &str,
    mappings: &[MappingEntry],
    rules: &RuleConfig,
    whitelist: &HashSet<String>,
) -> String {
    MappingIndex::new(mappings, rules, whitelist).apply(text)
}

/// The mappings, indexed once: a workbook is exported cell by cell.
#[derive(Debug)]
pub struct MappingIndex<'a> {
    rules: &'a RuleConfig,
    whitelist: &'a HashSet<String>,
    token_by_orig: HashMap<&'a str, &'a MappingEntry>,
    literal_entries: Vec<&'a MappingEntry>,
    literal_ac: Option<AhoCorasick>,
    anchor_region_stems: HashSet<String>,
    has_contextual_short_region: bool,
}

impl<'a> MappingIndex<'a> {
    pub fn new(mappings: &'a [MappingEntry], rules: &'a RuleConfig, whitelist: &'a HashSet<String>) -> Self {
        let mut token_by_orig: HashMap<&str, &MappingEntry> = HashMap::with_capacity(mappings.len());
        let mut needles: Vec<&str> = Vec::new();
        let mut literal_entries: Vec<&MappingEntry> = Vec::new();
        let mut seen: HashSet<&str> = HashSet::new();
        let mut has_contextual_short_region = false;
        for entry in mappings {
            if entry.orig.is_empty() || whitelist.contains(&entry.orig) {
                continue;
            }
            token_by_orig.entry(entry.orig.as_str()).or_insert(entry);
            let is_contextual_short_region = entry.category == EntityCategory::Region
                && entry.source == MatchSource::Regex
                && is_bare_short_region(&entry.orig);
            if is_contextual_short_region {
                has_contextual_short_region = true;
            }
            let contextual = is_contextual_short_region
                || (matches!(entry.category, EntityCategory::Amount | EntityCategory::Date)
                    && entry.source == MatchSource::Regex);
            if !contextual && !whole_cell_only(entry) && seen.insert(entry.orig.as_str()) {
                needles.push(entry.orig.as_str());
                literal_entries.push(entry);
            }
        }
        let anchor_region_stems = if has_contextual_short_region {
            extract_anchor_region_stems_from_mappings(mappings)
        } else {
            HashSet::new()
        };
        let literal_ac = (!needles.is_empty())
            .then(|| AhoCorasickBuilder::new().match_kind(MatchKind::LeftmostLongest).build(&needles).ok())
            .flatten();
        Self {
            rules,
            whitelist,
            token_by_orig,
            literal_entries,
            literal_ac,
            anchor_region_stems,
            has_contextual_short_region,
        }
    }

    pub fn apply(&self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut cursor = 0usize;
        for (range, entry) in self.ranges(text) {
            out.push_str(&text[cursor..range.start]);
            out.push_str(&entry.token);
            cursor = range.end;
        }
        out.push_str(&text[cursor..]);
        out
    }

/// Where the mappings apply in `text`, in order and without overlaps.
pub fn ranges(&self, text: &str) -> Vec<(Range<usize>, &'a MappingEntry)> {
    let Self {
        rules,
        whitelist,
        token_by_orig,
        literal_entries,
        literal_ac,
        anchor_region_stems,
        has_contextual_short_region,
    } = self;
    if text.is_empty() {
        return Vec::new();
    }

    if token_by_orig.is_empty() {
        return Vec::new();
    }

    let mut candidates: Vec<Span> = Vec::new();

    // 1. Context-aware regex spans (mandatory for Amount and rule-detected Date; also gives exact boundaries for IDs/phones/IPs).
    for span in expand_sandwich_date_spans(find_regex_spans(text, rules, whitelist), rules) {
        if let Some(entry) = token_by_orig.get(span.text.as_str()) {
            candidates.push(Span {
                start: span.start,
                end: span.end,
                text: span.text,
                category: entry.category,
                custom_code: None,
                source: entry.source,
                confidence: entry.confidence,
            });
        }
    }

    // 2. Remaining literal spans via leftmost-longest Aho-Corasick.
    for cell in whole_cells(text, false) {
        let from_rules = |v: &str| token_by_orig.get(v).is_some_and(|e| e.source == MatchSource::Regex);
        for part in known_parts(text, cell, &from_rules) {
            let entry = token_by_orig[&text[part.clone()]];
            if !whole_cell_only(entry) {
                continue;
            }
            candidates.push(Span {
                start: part.start,
                end: part.end,
                text: entry.orig.clone(),
                category: entry.category,
                custom_code: None,
                source: entry.source,
                confidence: entry.confidence,
            });
        }
    }

    {
        if let Some(ac) = literal_ac {
            let mut pos = 0usize;
            while pos < text.len() {
                let Some(m) = ac.find(aho_corasick::Input::new(text).span(pos..text.len())) else {
                    break;
                };
                let entry = literal_entries[m.pattern().as_usize()];
                let from_dict = entry.source == MatchSource::Dict;
                let needs_boundary = !from_dict && matches!(
                    entry.category,
                    EntityCategory::Phone
                        | EntityCategory::Account
                        | EntityCategory::IdCard
                        | EntityCategory::BankCard
                        | EntityCategory::CreditCode
                        | EntityCategory::LicensePlate
                        | EntityCategory::Ip
                        | EntityCategory::Domain
                        | EntityCategory::Url
                );
                let rejected = (needs_boundary
                    && !has_clean_ascii_boundary(text, m.start(), m.end()))
                    || (!from_dict
                        && entry.category == EntityCategory::Domain
                        && m.start() > 0
                        && text.as_bytes()[m.start() - 1] == b'@')
                    || (from_dict && splits_number(text, m.start(), m.end(), entry.category));
                if rejected {
                    let step = text[m.start()..]
                        .chars()
                        .next()
                        .map_or(1, char::len_utf8);
                    pos = m.start() + step;
                    continue;
                }
                candidates.push(Span {
                    start: m.start(),
                    end: m.end(),
                    text: entry.orig.clone(),
                    category: entry.category,
                    custom_code: None,
                    source: entry.source,
                    confidence: entry.confidence,
                });
                pos = m.end();
            }
        }
    }

    if *has_contextual_short_region && rules.region_admin {
        let claimed_ranges: Vec<(usize, usize)> =
            candidates.iter().map(|s| (s.start, s.end)).collect();
        for span in find_contextual_short_region_spans(
            text,
            anchor_region_stems,
            &claimed_ranges,
            whitelist,
        ) {
            if let Some(entry) = token_by_orig.get(span.text.as_str()) {
                candidates.push(Span {
                    start: span.start,
                    end: span.end,
                    text: span.text,
                    category: entry.category,
                    custom_code: None,
                    source: entry.source,
                    confidence: entry.confidence,
                });
            }
        }
    }

    if candidates.is_empty() {
        return Vec::new();
    }

    // Inside `apply_mappings_safely`, every candidate corresponds to an already-allocated mapping.
    // Never let a strictly shorter inner Region candidate (e.g. standalone Dict `云南省` matched via
    // `find_regex_spans`) tear apart a longer allocated Org or Address mapping.
    let container_ranges: Vec<(usize, usize)> = candidates
        .iter()
        .filter(|s| matches!(s.category, EntityCategory::Org | EntityCategory::Address))
        .map(|s| (s.start, s.end))
        .collect();
    if !container_ranges.is_empty() {
        candidates.retain(|s| {
            if s.category == EntityCategory::Region {
                !container_ranges
                    .iter()
                    .any(|&(os, oe)| os <= s.start && s.end <= oe && (oe - os) > (s.end - s.start))
            } else {
                true
            }
        });
    }

    resolve_overlaps(candidates)
        .into_iter()
        .filter_map(|s| token_by_orig.get(s.text.as_str()).map(|&entry| (s.start..s.end, entry)))
        .collect()
}
}

/// Redacts numbers that only a neighbouring cell gives away (`4850 | 万元`), the way the preview did.
#[derive(Debug)]
pub struct RowMappings<'a> {
    index: &'a MappingIndex<'a>,
    contextual: HashSet<&'a str>,
}

impl<'a> RowMappings<'a> {
    pub fn new(index: &'a MappingIndex<'a>) -> Self {
        let contextual = index
            .token_by_orig
            .values()
            .filter(|m| {
                m.source == MatchSource::Regex
                    && matches!(m.category, EntityCategory::Amount | EntityCategory::Date)
            })
            .map(|m| m.orig.as_str())
            .collect();
        Self { index, contextual }
    }

    /// `cells` are the texts of one row. Returns the new text of each cell that must change.
    pub fn replace(&self, cells: &[String]) -> Vec<(usize, String)> {
        if !cells.iter().any(|c| self.contextual.contains(c.trim())) {
            return Vec::new();
        }
        let ranges = self.index.ranges(&cells.join("\t"));
        let mut out = Vec::new();
        let mut start = 0;
        for (i, cell) in cells.iter().enumerate() {
            let lead = start + cell.len() - cell.trim_start().len();
            let whole = lead..lead + cell.trim().len();
            if let Some((_, entry)) = ranges.iter().find(|(r, _)| *r == whole) {
                if self.contextual.contains(entry.orig.as_str()) {
                    out.push((i, entry.token.clone()));
                }
            }
            start += cell.len() + 1;
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::PlaceholderStyle;

    #[test]
    fn session_temp_code_uses_separate_counter_from_dict_term() {
        let docs = vec![DocInput { table_fields: None,
            id: "d1".into(),
            name: "test.txt".into(),
            content: "昆明市10000元，涉及永久术语。".into(),
        }];
        let dict_groups = vec![DictGroup {
            primary: "永久术语".into(),
            aliases: vec![],
            category: EntityCategory::Term,
            custom_code: None,
            custom_replacement: None,
            auto_added: false,
        }];
        let session_terms = vec![DictGroup {
            primary: "10000".into(),
            aliases: vec![],
            category: EntityCategory::Term,
            custom_code: Some("临".into()),
            custom_replacement: None,
            auto_added: false,
        }];
        let mut config = RuleConfig::default();
        config.person = false;
        config.org = false;
        config.region_admin = false;
        config.region_town = false;
        config.amount = false;
        config.placeholder_style = PlaceholderStyle::Hex;

        let out = redact_batch_internal(
            &docs,
            &[],
            &dict_groups,
            &config,
            false,
            false,
            &[],
            Vec::new(),
            &session_terms,
        );
        assert_eq!(out.results[0].redacted_text, "昆明市〔临01〕元，涉及〔词01〕。");

        config.placeholder_style = PlaceholderStyle::Lenticular;
        let out_l = redact_batch_internal(
            &docs,
            &[],
            &dict_groups,
            &config,
            false,
            false,
            &[],
            Vec::new(),
            &session_terms,
        );
        assert_eq!(out_l.results[0].redacted_text, "昆明市【临01】元，涉及【词01】。");
    }

    #[test]
    fn auto_detected_amounts_and_dates_never_enter_discovered_terms() {
        let docs = vec![DocInput { table_fields: None,
            id: "d1".into(),
            name: "contract.txt".into(),
            content: "于2026年12月22日签订，合同金额3200万元，甲方张明远。".into(),
        }];
        let mut config = RuleConfig::default();
        config.amount = true;
        config.date_day = true;
        config.date_month = true;
        config.date_year = true;
        let out = redact_batch_internal(
            &docs,
            &[],
            &[],
            &config,
            false,
            false,
            &[],
            Vec::new(),
            &[],
        );
        assert!(
            out.discovered_terms
                .iter()
                .all(|t| !matches!(t.category, EntityCategory::Amount | EntityCategory::Date)),
            "amounts and dates must never appear in discovered_terms: {:?}",
            out.discovered_terms
        );
    }

    #[test]
    fn keep_entity_suffix_preserves_full_orig_and_safe_office_export() {
        let docs = vec![DocInput { table_fields: None,
            id: "d1".into(),
            name: "memo.txt".into(),
            content: "华东能源集团有限公司2026年依据楚办字〔2019〕28号，会同永定镇卫生院及楚雄州人民医院办理，编号2026，联系人13800138000。".into(),
        }];
        let dict_groups = vec![DictGroup {
            primary: "华东能源集团有限公司".into(),
            aliases: vec![],
            category: EntityCategory::Org,
            custom_code: None,
            custom_replacement: None,
            auto_added: false,
        }];
        let mut config = RuleConfig::default();
        config.keep_entity_suffix = true;
        let out = redact_batch_internal(
            &docs,
            &[],
            &dict_groups,
            &config,
            false,
            false,
            &[],
            Vec::new(),
            &[],
        );
        let redacted = &out.results[0].redacted_text;
        assert!(redacted.contains("〔企01〕能源集团有限公司"), "got {redacted}");
        assert!(redacted.contains("〔年01〕年"), "got {redacted}");
        assert!(redacted.contains("〔文01〕号"), "got {redacted}");
        assert!(redacted.contains("〔企02〕卫生院"), "got {redacted}");
        assert!(redacted.contains("〔企03〕人民医院"), "got {redacted}");
        assert!(redacted.contains("编号2026"), "must not pollute standalone 2026: {redacted}");
        assert!(redacted.contains("〔号01〕"), "phone must stay fully redacted: {redacted}");
        let org_entry = out.global_mappings.iter().find(|m| m.token == "〔企01〕能源集团有限公司").unwrap();
        assert_eq!(org_entry.orig, "华东能源集团有限公司");
        // Verify apply_mappings_safely performs zero-collision replacement.
        let exported = apply_mappings_safely(&docs[0].content, &out.global_mappings, &config, &HashSet::new());
        assert!(exported.contains("编号2026"), "export polluted standalone 2026: {exported}");
        assert!(exported.contains("〔企01〕能源集团有限公司"), "export missing suffixed token: {exported}");
    }

    #[test]
    fn covers_feedback_64_compound_addresses_residential_suffix_and_lossless_restore() {
        let content = concat!(
            "永仁县永定镇电子村委会\n",
            "大洋市彝海街道团山路198号龙和小区\n",
            "另据大洋市通报，居住在龙和小区，步行可达翠湖花园和星光大厦，龙和小区居委会协助登记。\n",
            "推进老旧小区改造，完善住宅小区、周边小区与本小区物业，打造空中花园、精神家园、人才公寓与数据中心。"
        );
        let docs = vec![DocInput { table_fields: None,
            id: "d64".into(),
            name: "大洋市彝海街道团山路198号龙和小区台账.docx".into(),
            content: content.into(),
        }];
        let mut config = RuleConfig::default();
        config.keep_entity_suffix = true;

        let out = redact_batch(&docs, &[], &[], &config, false);
        let res = &out.results[0];
        let lines: Vec<&str> = res.redacted_text.lines().collect();
        assert_eq!(lines[0], "〔企01〕村委会", "baseline village committee must stay intact");
        assert_eq!(lines[1], "〔址01〕小区", "full compound address must merge and keep 小区 suffix");
        assert!(
            lines[2].contains("居住在〔址02〕小区，步行可达〔址03〕花园和〔址04〕大厦"),
            "standalone compounds failed: {}",
            lines[2]
        );
        assert!(
            lines[2].contains("〔企02〕居委会"),
            "grassroots org after compound must not be torn apart: {}",
            lines[2]
        );
        assert_eq!(
            lines[3],
            "推进老旧小区改造，完善住宅小区、周边小区与本小区物业，打造空中花园、精神家园、人才公寓与数据中心。",
            "generic phrases must not false-positive"
        );
        assert!(
            !res.segments
                .iter()
                .any(|s| matches!(s, RedactedSegment::Suspect { .. })),
            "expected zero residual suspects on deterministic addresses"
        );
        assert_eq!(res.redacted_name_stem, "〔址01〕小区台账");

        // Office XML export must not let standalone `大洋市` tear apart full compound address.
        let exported = apply_mappings_safely(content, &out.global_mappings, &config, &HashSet::new());
        assert_eq!(exported, res.redacted_text, "export must match preview exactly");

        // Single-pass restoration (exact + AI dropped suffix) must restore full original text.
        let exact_restored =
            crate::restore::restore_document("r1", &res.redacted_text, &out.global_mappings, false);
        assert_eq!(exact_restored.fuzzy_count, 0);
        assert_eq!(exact_restored.unmatched_count, 0);
        assert_eq!(exact_restored.restored_text, content);

        let dropped_ai = "核查〔址01〕与**〔址02〕**小区情况。";
        let fuzzy_confirmed =
            crate::restore::restore_document("r2", dropped_ai, &out.global_mappings, true);
        assert_eq!(
            fuzzy_confirmed.restored_text,
            "核查大洋市彝海街道团山路198号龙和小区与龙和小区情况。"
        );

        // Turning off region_merge_adjacent splits region & road-compound cleanly.
        let mut split_cfg = config.clone();
        split_cfg.region_merge_adjacent = false;
        let split_out = redact_batch(
            &[DocInput { table_fields: None,
                id: "d64s".into(),
                name: "s.txt".into(),
                content: "大洋市彝海街道团山路198号龙和小区".into(),
            }],
            &[],
            &[],
            &split_cfg,
            false,
        );
        assert_eq!(
            split_out.results[0].redacted_text,
            "〔区01〕市〔区02〕街道〔址01〕小区"
        );

        // Mask mode must hide specific name prefix and retain semantic suffix.
        assert_eq!(mask_entity("龙和小区", EntityCategory::Address), "****小区");
        assert_eq!(
            mask_entity("大洋市彝海街道团山路198号龙和小区", EntityCategory::Address),
            "****小区"
        );
        assert_eq!(mask_entity("团山路198号", EntityCategory::Address), "******");
    }

    #[test]
    fn feedback_68_custom_amount_scale_reroll_and_historical_wmap_restore() {
        let content = "预算收入 4850.5万元，支出 2910.3万元，补助 10000元，配套 20000元。";
        let docs = vec![DocInput { table_fields: None,
            id: "d68".into(),
            name: "budget.docx".into(),
            content: content.into(),
        }];

        // 1. Custom factor 1.5 (fixed 15000) works in both placeholder & synthetic modes.
        for mode in [RedactionMode::Placeholder, RedactionMode::Synthetic] {
            let mut cfg = RuleConfig::default();
            cfg.redaction_mode = mode;
            cfg.amount_proportional_scale = true;
            cfg.amount_scale_custom_factor = Some(15_000);
            let out = redact_batch(&docs, &[], &[], &cfg, false);
            assert_eq!(out.amount_scale_factor, Some(1.5));
            let text = &out.results[0].redacted_text;
            assert!(text.contains("7275.8"), "mode={mode:?} text={text}");
            assert!(text.contains("4365.5"), "mode={mode:?} text={text}");
            assert!(text.contains("15000"), "mode={mode:?} text={text}");
            assert!(text.contains("30000"), "mode={mode:?} text={text}");

            // Encrypt into .wmap and verify plaintext header never leaks scaled numbers or factor.
            let wmap = crate::crypto::encrypt_wmap(&out.global_mappings, "pass123").unwrap();
            let meta = crate::crypto::inspect_wmap_meta(&wmap).unwrap().meta.unwrap();
            assert!(!meta.tokens.iter().any(|t| t.contains("7275") || t.contains("15000")));

            // Historical .wmap restores 100% losslessly even after user later switches factor.
            let decrypted = crate::crypto::decrypt_wmap(&wmap, "pass123").unwrap();
            let restored = crate::restore::restore_document("r68", text, &decrypted, false);
            assert_eq!(restored.fuzzy_count, 0);
            assert_eq!(restored.unmatched_count, 0);
            assert_eq!(restored.restored_text, content);
        }

        // 2. Seed offset reroll produces a distinct auto factor; factor == 1.0 (10_000) is ignored.
        let mut auto0 = RuleConfig::default();
        auto0.amount_proportional_scale = true;
        auto0.amount_scale_custom_factor = Some(10_000); // invalid 1.0 falls back to auto
        let out0 = redact_batch(&docs, &[], &[], &auto0, false);
        let mut auto1 = auto0.clone();
        auto1.amount_scale_seed_offset = 1;
        let out1 = redact_batch(&docs, &[], &[], &auto1, false);
        assert!(out0.amount_scale_factor.is_some());
        assert_ne!(out0.amount_scale_factor, Some(1.0));
        assert_ne!(out0.amount_scale_factor, out1.amount_scale_factor);
    }

    #[test]
    fn feedback_69_synthetic_regional_consistency_cross_doc_and_lossless_restore() {
        let doc1 = concat!(
            "昆明市\n",
            "大理州人民政府\n",
            "云南省楚雄彝族自治州永仁县莲池乡\n",
            "云南省楚雄彝族自治州永仁县莲池乡人民政府\n",
            "丽江市宁蒗彝族自治县宁利乡人民政府\n",
            "丽江市宁蒗彝族自治县审计局\n",
            "宁蒗彝族自治县审计局\n",
            "楚雄州人民医院与楚雄州第二人民医院\n"
        );
        let doc2 = "丽江市宁蒗彝族自治县财政局与大理州审计局联合印发通知。";
        let docs = vec![
            DocInput { table_fields: None, id: "d1".into(), name: "a.docx".into(), content: doc1.into() },
            DocInput { table_fields: None, id: "d2".into(), name: "b.docx".into(), content: doc2.into() },
        ];

        // Shared mapping ON: cross-document regional consistency + 100% lossless restore.
        let mut cfg = RuleConfig::default();
        cfg.redaction_mode = RedactionMode::Synthetic;
        cfg.keep_entity_suffix = true;
        cfg.shared_mapping = true;
        let out = redact_batch(&docs, &[], &[], &cfg, false);
        let map_by_orig: HashMap<&str, &str> = out
            .global_mappings
            .iter()
            .map(|m| (m.orig.as_str(), m.token.as_str()))
            .collect();

        let aud = map_by_orig["丽江市宁蒗彝族自治县审计局"];
        let fin = map_by_orig["丽江市宁蒗彝族自治县财政局"];
        let town_gov = map_by_orig["丽江市宁蒗彝族自治县宁利乡人民政府"];
        let bare_aud = map_by_orig["宁蒗彝族自治县审计局"];
        let dl_gov = map_by_orig["大理州人民政府"];
        let dl_aud = map_by_orig["大理州审计局"];
        let lc_reg = map_by_orig["云南省楚雄彝族自治州永仁县莲池乡"];
        let lc_gov = map_by_orig["云南省楚雄彝族自治州永仁县莲池乡人民政府"];
        let hosp1 = map_by_orig["楚雄州人民医院"];
        let hosp2 = map_by_orig["楚雄州第二人民医院"];

        let lj_nl = aud.strip_suffix("审计局").unwrap();
        assert_eq!(fin, format!("{lj_nl}财政局"), "cross-doc same county orgs must share prefix");
        assert!(town_gov.starts_with(lj_nl) && town_gov.ends_with("乡人民政府"));
        assert_ne!(bare_aud, aud);
        assert_eq!(bare_aud, format!("{}审计局", lj_nl.split_once('市').unwrap().1));
        assert_eq!(dl_gov.strip_suffix("人民政府"), dl_aud.strip_suffix("审计局"));
        assert_eq!(lc_gov, format!("{lc_reg}人民政府"));
        assert_ne!(hosp1, hosp2);
        assert!(!hosp2.contains("第二") && !hosp2.contains("-2"));

        // Verify 100% lossless round-trip restoration on both documents.
        let r1 = crate::restore::restore_document("r1", &out.results[0].redacted_text, &out.global_mappings, false);
        let r2 = crate::restore::restore_document("r2", &out.results[1].redacted_text, &out.global_mappings, false);
        assert_eq!(r1.restored_text, doc1);
        assert_eq!(r2.restored_text, doc2);
        assert_eq!(r1.fuzzy_count + r1.unmatched_count + r2.fuzzy_count + r2.unmatched_count, 0);

        // Strong privacy mode (keep_entity_suffix = false): no admin suffixes leaked.
        let mut strict = cfg.clone();
        strict.keep_entity_suffix = false;
        let out_strict = redact_batch(&docs, &[], &[], &strict, false);
        assert!(!out_strict.results[0].redacted_text.contains("自治县"));
        assert!(!out_strict.results[0].redacted_text.contains("审计局"));
        let rs1 = crate::restore::restore_document("rs1", &out_strict.results[0].redacted_text, &out_strict.global_mappings, false);
        assert_eq!(rs1.restored_text, doc1);
    }

    #[test]
    fn feedback_102_short_region_recall_synthetic_consistency_and_export_guard() {
        let content = concat!(
            "省厅统一发出审计通知书，要求昆明市审计局对本辖区进行审计。\n",
            "省厅统一发出审计通知书，要求昭通市市审计局对本辖区进行审计。\n",
            "省厅统一发出审计通知书，要求红河州审计局对本辖区进行审计。\n",
            "省厅统一发出审计通知书，要求保山市审计局对本辖区进行审计。\n",
            "省厅统一发出审计通知书，要求分别对昆明、昭通、文山、红河、保山5个州（市）困难群众救助补助资金实施审计；\n",
            "另强调维护世界和平，坚决反对文山会海，不采购普洱茶，不铺设大理石地面。"
        );
        let docs = vec![DocInput {
            table_fields: None,
            id: "d102".into(),
            name: "audit.docx".into(),
            content: content.into(),
        }];

        let mut cfg = RuleConfig::default();
        cfg.redaction_mode = RedactionMode::Synthetic;
        cfg.keep_entity_suffix = true;
        let out = redact_batch(&docs, &[], &[], &cfg, false);
        let res = &out.results[0];
        let lines: Vec<&str> = res.redacted_text.lines().collect();

        // Line 5 must redact ALL five bare short region names (昆明、昭通、文山、红河、保山).
        for city in ["昆明", "昭通", "文山", "红河", "保山"] {
            assert!(
                !lines[4].contains(city),
                "line 5 leaked bare region `{city}`: {}",
                lines[4]
            );
        }

        // Synthetic stem consistency across full org/region and bare short names.
        let map_by_orig: HashMap<&str, &str> = out
            .global_mappings
            .iter()
            .map(|m| (m.orig.as_str(), m.token.as_str()))
            .collect();
        let km_base = map_by_orig["昆明市审计局"].strip_suffix("市审计局").unwrap();
        let zt_base = map_by_orig["昭通市"].strip_suffix("市").unwrap();
        let hh_base = map_by_orig["红河州审计局"].strip_suffix("州审计局").unwrap();
        let bs_base = map_by_orig["保山市审计局"].strip_suffix("市审计局").unwrap();
        assert_eq!(map_by_orig["昆明"], km_base, "昆明 must reuse 昆明市审计局 base");
        assert_eq!(map_by_orig["昭通"], zt_base, "昭通 must reuse 昭通市 base");
        assert_eq!(map_by_orig["红河"], hh_base, "红河 must reuse 红河州审计局 base");
        assert_eq!(map_by_orig["保山"], bs_base, "保山 must reuse 保山市审计局 base");
        assert!(map_by_orig.contains_key("文山"), "文山 must be detected via admin-list context");

        // Line 2 typo `昭通市市审计局` preserves `市审计局` without guessing typo correction.
        assert!(lines[1].contains(&format!("{zt_base}市市审计局")), "line 2: {}", lines[1]);

        // Line 6 false-positive traps must stay 100% untouched.
        assert_eq!(
            lines[5],
            "另强调维护世界和平，坚决反对文山会海，不采购普洱茶，不铺设大理石地面。",
            "false-positive traps must remain untouched"
        );

        // Lossless restoration must recover original text verbatim.
        let restored = crate::restore::restore_document("d102", &res.redacted_text, &out.global_mappings, false);
        assert_eq!(restored.restored_text, content);
        assert_eq!(restored.fuzzy_count + restored.unmatched_count, 0);

        // Office XML export (`apply_mappings_safely`) must NOT corrupt non-region phrases
        // even when ambiguous short region names like 大理/和平/文山 exist in mappings!
        let trap_doc = concat!(
            "要求大理州、和平区及文山州上报材料，分别对大理、和平、文山3个州市开展核查。\n",
            "会议强调维护世界和平，坚决反对文山会海，采购普洱茶，铺设大理石地面。"
        );
        let out_trap = redact_batch(
            &[DocInput {
                table_fields: None,
                id: "d102b".into(),
                name: "trap.docx".into(),
                content: trap_doc.into(),
            }],
            &[],
            &[],
            &cfg,
            false,
        );
        let trap_lines: Vec<&str> = out_trap.results[0].redacted_text.lines().collect();
        assert!(
            !trap_lines[0].contains("大理")
                && !trap_lines[0].contains("和平")
                && !trap_lines[0].contains("文山"),
            "enumeration line must redact all 3 regions: {}",
            trap_lines[0]
        );
        assert_eq!(
            trap_lines[1],
            "会议强调维护世界和平，坚决反对文山会海，采购普洱茶，铺设大理石地面。",
            "preview must not false-positive on ambiguous prose"
        );
        let exported_p2 = apply_mappings_safely(
            "会议强调维护世界和平，坚决反对文山会海，采购普洱茶，铺设大理石地面。",
            &out_trap.global_mappings,
            &cfg,
            &HashSet::new(),
        );
        assert_eq!(
            exported_p2,
            "会议强调维护世界和平，坚决反对文山会海，采购普洱茶，铺设大理石地面。",
            "Office XML export must not corrupt ambiguous prose"
        );
        let exported_p1 = apply_mappings_safely(
            "要求分别对大理、和平、文山3个州市开展核查。",
            &out_trap.global_mappings,
            &cfg,
            &HashSet::new(),
        );
        assert!(
            !exported_p1.contains("大理")
                && !exported_p1.contains("和平")
                && !exported_p1.contains("文山"),
            "Office XML export must still redact enumeration line: {exported_p1}"
        );
    }
}
