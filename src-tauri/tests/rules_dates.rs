use std::collections::HashSet;
use wuming_redaction_lib::domain::{
    AppSettings, DictGroup, DocInput, EntityCategory, MatchSource, RuleConfig,
};
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch};
use wuming_redaction_lib::restore::{restore_document, zero_residual_gate_passes};

#[derive(serde::Deserialize)]
struct DateCases {
    redacted: Vec<(String, String)>,
    untouched: Vec<String>,
}

/// Shared with `e2e/verify-date-and-scroll.mjs` so the Rust engine and the browser mirror cannot drift.
fn cases() -> DateCases {
    serde_json::from_str(include_str!("../../e2e/fixtures-date-cases.json")).unwrap()
}

fn doc(content: &str) -> Vec<DocInput> {
    vec![DocInput {
        id: "d1".into(),
        name: "test.txt".into(),
        content: content.into(),
    }]
}

#[test]
fn redacts_supported_date_formats_and_restores_losslessly() {
    let cfg = RuleConfig::default();
    for (input, expected) in cases().redacted {
        let out = redact_batch(&doc(&input), &[], &[], &cfg, false);
        assert_eq!(out.results[0].redacted_text, expected, "input: {input}");
        assert!(out.global_mappings.iter().all(|m| m.category == EntityCategory::Date));

        // Office export goes through the mapping replacer and must agree with the preview.
        let exported = apply_mappings_safely(&input, &out.global_mappings, &cfg, &HashSet::new());
        assert_eq!(exported, expected, "export mismatch for: {input}");

        let restored = restore_document("d1", &expected, &out.global_mappings, false);
        assert_eq!(restored.restored_text, input);
        assert!(zero_residual_gate_passes(&[restored]));
    }
}

#[test]
fn leaves_non_dates_untouched() {
    // Only the date rule: some of these lines are legitimately caught by other rules (e.g. IPs).
    let cfg: RuleConfig =
        serde_json::from_str(r#"{"orgPerson":false,"contact":false,"amount":false,"tech":false}"#).unwrap();
    for input in cases().untouched {
        let out = redact_batch(&doc(&input), &[], &[], &cfg, false);
        assert_eq!(out.results[0].redacted_text, input);
    }
}

#[test]
fn date_switch_and_whitelist_are_respected() {
    let text = "成立于1月1日，交付于2026年12月14日，金额100万元";
    let off = RuleConfig { date: false, ..RuleConfig::default() };
    let out = redact_batch(&doc(text), &[], &[], &off, false);
    assert_eq!(out.results[0].redacted_text, "成立于1月1日，交付于2026年12月14日，金额〔金01〕万元");

    let wl = vec!["2026年12月14日".to_string()];
    let out = redact_batch(&doc(text), &wl, &[], &RuleConfig::default(), false);
    assert_eq!(out.results[0].redacted_text, "成立于〔日01〕，交付于2026年12月14日，金额〔金01〕万元");
}

#[test]
fn id_numbers_and_amounts_win_over_embedded_dates() {
    let text = "证件11010519491231002X，金额20261214元";
    let out = redact_batch(&doc(text), &[], &[], &RuleConfig::default(), false);
    assert_eq!(out.results[0].redacted_text, "证件〔证01〕，金额〔金01〕元");
}

#[test]
fn office_export_never_rewrites_the_tail_of_a_longer_date() {
    let cfg = RuleConfig::default();
    let whitelist: HashSet<String> = ["11月1日".to_string()].into();
    let wl: Vec<String> = whitelist.iter().cloned().collect();
    let text = "1月1日启动，11月1日验收";
    let out = redact_batch(&doc(text), &wl, &[], &cfg, false);
    let exported = apply_mappings_safely(text, &out.global_mappings, &cfg, &whitelist);
    assert_eq!(exported, "〔日01〕启动，11月1日验收");
    assert_eq!(exported, out.results[0].redacted_text);
}

#[test]
fn dictionary_dates_are_exported_literally() {
    let cfg = RuleConfig::default();
    let dict = vec![DictGroup {
        primary: "厂庆日".into(),
        aliases: vec![],
        category: EntityCategory::Date,
        custom_code: None,
        auto_added: false,
    }];
    let out = redact_batch(&doc("厂庆日放假"), &[], &dict, &cfg, false);
    assert_eq!(out.global_mappings[0].source, MatchSource::Dict);
    let exported = apply_mappings_safely("厂庆日放假", &out.global_mappings, &cfg, &HashSet::new());
    assert_eq!(exported, "〔日01〕放假");
}

#[test]
fn settings_saved_before_date_support_load_with_dates_enabled() {
    let legacy = serde_json::json!({
        "rules": {
            "orgPerson": false, "contact": true, "amount": true, "tech": true,
            "sharedMapping": true, "placeholderStyle": "hex", "keepAmountUnit": true
        }
    });
    let settings: AppSettings = serde_json::from_value(legacy).unwrap();
    assert!(settings.rules.date);
    assert!(!settings.rules.person && !settings.rules.org, "other saved choices must survive");
}
