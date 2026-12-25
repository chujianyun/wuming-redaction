//! Suspect hints: shown for review, never redacted on their own. Cases are shared with the browser
//! preview through `e2e/fixtures-suspect-cases.json`.

use std::collections::HashSet;
use wuming_redaction_lib::domain::{
    ComputePreference,
    DictGroup, DocInput, DocRedactionResult, EntityCategory, RedactedSegment, RuleConfig,
};
use wuming_redaction_lib::redactor::engine::{
    apply_mappings_safely, redact_batch, redact_batch_with_models,
};
use wuming_redaction_lib::redactor::hardware::ExecutionContext;
use wuming_redaction_lib::redactor::session_registry::ModelSessionRegistry;

fn doc(text: &str) -> Vec<DocInput> {
    vec![DocInput { id: "d".into(), name: "d.txt".into(), content: text.into() }]
}

fn suspects(res: &DocRedactionResult) -> Vec<(String, String)> {
    res.segments
        .iter()
        .filter_map(|s| match s {
            RedactedSegment::Suspect { text, category, .. } => Some((
                text.clone(),
                serde_json::to_value(category).unwrap().as_str().unwrap().to_string(),
            )),
            _ => None,
        })
        .collect()
}

fn run(text: &str, whitelist: &[String], rules: &RuleConfig, model: bool) -> DocRedactionResult {
    redact_batch(&doc(text), whitelist, &[], rules, model).results.remove(0)
}

fn group(term: &str, category: EntityCategory) -> DictGroup {
    DictGroup { primary: term.into(), aliases: vec![], category, custom_code: None, auto_added: false }
}

fn run_session(text: &str, term: DictGroup, rules: &RuleConfig) -> (DocRedactionResult, String) {
    let dir = tempfile::tempdir().unwrap();
    let mut out = redact_batch_with_models(
        &doc(text), &[], &[], rules, false, &[], dir.path(),
        &ExecutionContext { compute_preference: ComputePreference::CpuOnly, onnx_providers: vec![], gguf_providers: vec![] }, ModelSessionRegistry::global(), &[term],
    );
    let exported = apply_mappings_safely(text, &out.global_mappings, rules, &HashSet::new());
    (out.results.remove(0), exported)
}

#[test]
fn shared_fixture_cases() {
    let raw = std::fs::read_to_string(
        concat!(env!("CARGO_MANIFEST_DIR"), "/../e2e/fixtures-suspect-cases.json"),
    )
    .unwrap();
    let cases: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let mut failures = Vec::new();
    for case in cases["flagged"].as_array().unwrap() {
        let (text, want, cat) =
            (case[0].as_str().unwrap(), case[1].as_str().unwrap(), case[2].as_str().unwrap());
        let res = run(text, &[], &RuleConfig::default(), false);
        let got = suspects(&res);
        // Non-region tokens should not trigger on suspect-only cases; leading cities/districts in addresses
        // are deterministically redacted while the street/building tail stays highlighted as suspect.
        let non_region_redacted = res
            .mappings
            .iter()
            .any(|m| m.category != EntityCategory::Region);
        if got != vec![(want.to_string(), cat.to_string())] || non_region_redacted {
            failures.push(format!("{text} -> {got:?} / {}", res.redacted_text));
        }
    }
    if let Some(promoted) = cases["promotedToAutoRedacted"].as_array() {
        for case in promoted {
            let (text, want, cat) =
                (case[0].as_str().unwrap(), case[1].as_str().unwrap(), case[2].as_str().unwrap());
            let res = run(text, &[], &RuleConfig::default(), false);
            let matched = res.mappings.iter().any(|m| {
                m.orig == want
                    && serde_json::to_value(m.category).unwrap().as_str().unwrap() == cat
            });
            if !matched || !suspects(&res).is_empty() {
                failures.push(format!("promoted case {text} -> mappings={:?} suspects={:?}", res.mappings, suspects(&res)));
            }
        }
    }
    if let Some(fallback_addr) = cases["flaggedWhenAddressRuleOff"].as_array() {
        let mut addr_off = RuleConfig::default();
        addr_off.region_address = false;
        for case in fallback_addr {
            let (text, want, cat) =
                (case[0].as_str().unwrap(), case[1].as_str().unwrap(), case[2].as_str().unwrap());
            let res = run(text, &[], &addr_off, false);
            let got = suspects(&res);
            let non_region_redacted = res
                .mappings
                .iter()
                .any(|m| m.category != EntityCategory::Region);
            if got != vec![(want.to_string(), cat.to_string())] || non_region_redacted {
                failures.push(format!("address-off fallback {text} -> {got:?} / {}", res.redacted_text));
            }
        }
    }
    if let Some(fallback_org) = cases["flaggedWhenGeneralOrgOff"].as_array() {
        let mut org_off = RuleConfig::default();
        org_off.org_general = false;
        for case in fallback_org {
            let (text, want, cat) =
                (case[0].as_str().unwrap(), case[1].as_str().unwrap(), case[2].as_str().unwrap());
            let res = run(text, &[], &org_off, false);
            let got = suspects(&res);
            let non_region_redacted = res
                .mappings
                .iter()
                .any(|m| m.category != EntityCategory::Region);
            if got != vec![(want.to_string(), cat.to_string())] || non_region_redacted {
                failures.push(format!("general-org-off fallback {text} -> {got:?} / {}", res.redacted_text));
            }
        }
    }
    for case in cases["untouched"].as_array().unwrap() {
        let text = case.as_str().unwrap();
        let res = run(text, &[], &RuleConfig::default(), false);
        let got = suspects(&res);
        let addr_or_org_mappings: Vec<_> = res
            .mappings
            .iter()
            .filter(|m| matches!(m.category, EntityCategory::Address | EntityCategory::Org))
            .collect();
        if !got.is_empty() || !addr_or_org_mappings.is_empty() {
            failures.push(format!(
                "{text} should stay untouched -> suspects={got:?}, mappings={addr_or_org_mappings:?}"
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn segments_always_rebuild_the_original_text() {
    let text = "张总：设备报价3200万，电话13812345678，座机010-88886666，\n委托杭州云启科技有限公司。";
    let res = run(text, &[], &RuleConfig::default(), true);
    let rebuilt: String = res
        .segments
        .iter()
        .map(|s| match s {
            RedactedSegment::Plain { text } | RedactedSegment::Suspect { text, .. } => text.as_str(),
            RedactedSegment::Token { orig, .. } => orig.as_str(),
        })
        .collect();
    assert_eq!(rebuilt, text);
    // 座机010-88886666 and 杭州云启科技有限公司 are now auto-redacted by L2 rules; remaining 2 (张总, 3200万) are suspect hints.
    assert_eq!(suspects(&res).len(), 2);
    assert!(
        res.redacted_text.contains("3200万")
            && !res.redacted_text.contains("13812345678")
            && !res.redacted_text.contains("010-88886666")
            && !res.redacted_text.contains("杭州云启科技有限公司")
    );
}

#[test]
fn whitelist_and_rule_switches_silence_hints() {
    let text = "委托杭州云启科技有限公司，座机010-88886666，报价3200万，密码：Abc12345";
    let mut general_off = RuleConfig::default();
    general_off.org_general = false;
    assert_eq!(suspects(&run(text, &[], &general_off, false)).len(), 3);
    assert_eq!(suspects(&run(text, &[], &RuleConfig::default(), false)).len(), 2);
    let off: RuleConfig =
        serde_json::from_str(r#"{"orgPerson":false,"contact":false,"amount":false,"tech":false}"#).unwrap();
    assert!(suspects(&run(text, &[], &off, false)).is_empty());
    let wl = vec!["杭州云启科技有限公司".to_string()];
    assert_eq!(suspects(&run(text, &wl, &general_off, false)).len(), 2);
    assert!(run(text, &wl, &RuleConfig::default(), false).redacted_text.contains("杭州云启科技有限公司"));
}

#[test]
fn confirmed_terms_match_between_preview_and_office_export() {
    let off = RuleConfig { person: false, org: false, ..RuleConfig::default() };
    for (text, term, cat, want) in [
        ("设备报价3200万，另行结算", "3200万", EntityCategory::Amount, "设备报价〔金01〕，另行结算"),
        ("金额：320000；编号1320000；320000.5", "320000", EntityCategory::Amount, "金额：〔金01〕；编号1320000；320000.5"),
        ("卡 6222020200012345671A", "6222020200012345671", EntityCategory::BankCard, "卡 〔卡01〕A"),
        ("座机010-88886666", "010-88886666", EntityCategory::Phone, "座机〔号01〕"),
    ] {
        for rules in [&RuleConfig::default(), &off] {
            let (res, exported) = run_session(text, group(term, cat), rules);
            assert_eq!(res.redacted_text, want);
            assert_eq!(exported, want, "export must replace exactly what the preview showed");
            assert!(!suspects(&res).iter().any(|(t, _)| t == term));
        }
    }
}

#[test]
fn rule_detected_amounts_still_do_not_leak_into_other_numbers() {
    let out = redact_batch(&doc("投资100万元，完成100%，第100条"), &[], &[], &RuleConfig::default(), false);
    let text = "投资100万元，完成100%，第100条";
    let exported = apply_mappings_safely(text, &out.global_mappings, &RuleConfig::default(), &HashSet::new());
    assert_eq!(exported, "投资〔金01〕万元，完成100%，第100条");
}

#[test]
fn job_titles_are_hints_and_ambiguous_surnames_stay_redacted_for_review() {
    let cfg = RuleConfig { keep_entity_suffix: false, ..RuleConfig::default() };
    let res = run("由高级经理审批，于经理复核，张经理归档", &[], &cfg, true);
    assert_eq!(suspects(&res), vec![("高级经理".to_string(), "person".to_string())]);
    assert_eq!(res.redacted_text, "由高级经理审批，〔人01〕复核，〔人02〕归档");
    assert_eq!(res.layer_stats.low_confidence_count, 1);
}
