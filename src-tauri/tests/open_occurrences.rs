//! 「共 N 处」 in the selection popover must equal what the engine really redacts next.
//! `e2e/fixtures-open-occurrences.json` is also checked against `src/utils/openOccurrences.ts`.

use serde_json::Value;
use wuming_redaction_lib::domain::{
    ComputePreference, DictGroup, DocInput, EntityCategory, RedactedSegment, RedactionMode, RuleConfig,
};
use wuming_redaction_lib::redactor::engine::redact_batch_with_models;
use wuming_redaction_lib::redactor::hardware::ExecutionContext;
use wuming_redaction_lib::redactor::session_registry::ModelSessionRegistry;

fn group(term: &str, category: EntityCategory) -> DictGroup {
    DictGroup { primary: term.into(), aliases: vec![], category, custom_code: None, custom_replacement: None, auto_added: false }
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect()
}

/// One flag per byte of the original: true while it is still readable in the output.
fn open_bytes(docs: &[DocInput], whitelist: &[String], dict: &[DictGroup], session: &[DictGroup], rules: &RuleConfig) -> Vec<Vec<bool>> {
    let dir = tempfile::tempdir().unwrap();
    let ctx = ExecutionContext { compute_preference: ComputePreference::CpuOnly, onnx_providers: vec![], gguf_providers: vec![] };
    redact_batch_with_models(docs, whitelist, dict, rules, false, &[], dir.path(), &ctx, ModelSessionRegistry::global(), session)
        .results
        .iter()
        .map(|r| {
            r.segments
                .iter()
                .flat_map(|s| match s {
                    RedactedSegment::Plain { text } | RedactedSegment::Suspect { text, .. } => vec![true; text.len()],
                    RedactedSegment::Token { orig, .. } => vec![false; orig.len()],
                })
                .collect()
        })
        .collect()
}

#[test]
fn shared_cases_match_what_gets_redacted() {
    let raw = include_str!("../../e2e/fixtures-open-occurrences.json");
    let cases: Vec<Value> = serde_json::from_str(raw).unwrap();
    let mut failures = Vec::new();
    for case in &cases {
        let term = case["term"].as_str().unwrap();
        let docs: Vec<DocInput> = strings(&case["texts"])
            .into_iter()
            .enumerate()
            .map(|(i, content)| DocInput { table_fields: None, id: format!("d{i}"), name: format!("d{i}.txt"), content })
            .collect();
        let dict: Vec<DictGroup> = strings(&case["dict"]).iter().map(|t| group(t, EntityCategory::Term)).collect();
        let session: Vec<DictGroup> = strings(&case["session"]).iter().map(|t| group(t, EntityCategory::Term)).collect();
        let whitelist = strings(&case["whitelist"]);
        for mode in [RedactionMode::Placeholder, RedactionMode::Synthetic, RedactionMode::Mask] {
            let mut rules = RuleConfig { redaction_mode: mode, ..RuleConfig::default() };
            if strings(&case["rulesOff"]).iter().any(|r| r == "amount") {
                rules.amount = false;
            }
            let before = open_bytes(&docs, &whitelist, &dict, &session, &rules);
            let category: EntityCategory = serde_json::from_value(case["category"].clone()).unwrap();
            let (mut s2, mut w2) = (session.clone(), whitelist.clone());
            s2.push(group(term, category));
            w2.retain(|w| w != term);
            let after = open_bytes(&docs, &w2, &dict, &s2, &rules);
            let mut got = 0;
            for (d, doc) in docs.iter().enumerate() {
                let mut pos = 0;
                while let Some(at) = doc.content[pos..].find(term).map(|i| i + pos) {
                    let range = at..at + term.len();
                    let newly = before[d][range.clone()].iter().any(|o| *o) && after[d][range.clone()].iter().all(|o| !*o);
                    got += usize::from(newly);
                    pos = if newly { range.end } else { at + term.chars().next().unwrap().len_utf8() };
                }
            }
            if got as u64 != case["expect"].as_u64().unwrap() {
                failures.push(format!("{} [{mode:?}] 期望 {} 实际 {got}", case["name"], case["expect"]));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
