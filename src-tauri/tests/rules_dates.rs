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
    vec![DocInput { table_fields: None,
        id: "d1".into(),
        name: "test.txt".into(),
        content: content.into(),
    }]
}

fn pure_cfg() -> RuleConfig {
    RuleConfig {
        keep_entity_suffix: false,
        ..RuleConfig::default()
    }
}

#[test]
fn redacts_supported_date_formats_and_restores_losslessly() {
    let cfg = pure_cfg();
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
    let off = RuleConfig {
        date_year: false,
        date_year_month: false,
        date_full: false,
        ..RuleConfig::default()
    };
    let out = redact_batch(&doc(text), &[], &[], &off, false);
    assert_eq!(out.results[0].redacted_text, "成立于1月1日，交付于2026年12月14日，金额〔金01〕万元");

    let wl = vec!["2026年12月14日".to_string()];
    let out = redact_batch(&doc(text), &wl, &[], &pure_cfg(), false);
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
    let cfg = pure_cfg();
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
    let cfg = pure_cfg();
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
    assert!(settings.rules.date_year && settings.rules.date_year_month && settings.rules.date_full);
    assert!(!settings.rules.person && !settings.rules.org, "other saved choices must survive");

    let legacy_date_off = serde_json::json!({ "rules": { "date": false } });
    let settings_off: AppSettings = serde_json::from_value(legacy_date_off).unwrap();
    assert!(!settings_off.rules.date_year && !settings_off.rules.date_year_month && !settings_off.rules.date_full);
}

#[test]
fn standalone_year_and_year_month_coexist_without_interference() {
    let cfg = pure_cfg();
    let text = "以民生为重\n—— 2021年困难群众救助补助资金审计\n2021年11月部署，覆盖2020年至2021年9月。";
    let out = redact_batch(&doc(text), &[], &[], &cfg, false);
    let expected = "以民生为重\n—— 〔年01〕困难群众救助补助资金审计\n〔日01〕部署，覆盖〔年02〕至〔日02〕。";
    assert_eq!(out.results[0].redacted_text, expected);

    let exported = apply_mappings_safely(text, &out.global_mappings, &cfg, &HashSet::new());
    assert_eq!(exported, expected);

    let restored = restore_document("d1", &expected, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[restored]));

    // Whitelisting a longer date (`2021年11月`) must not leak-redact its `2021年` prefix.
    let wl = vec!["2021年11月".to_string()];
    let wl_set: HashSet<String> = wl.iter().cloned().collect();
    let out_wl = redact_batch(&doc(text), &wl, &[], &cfg, false);
    let expected_wl = "以民生为重\n—— 〔年01〕困难群众救助补助资金审计\n2021年11月部署，覆盖〔年02〕至〔日01〕。";
    assert_eq!(out_wl.results[0].redacted_text, expected_wl);
    assert_eq!(
        apply_mappings_safely(text, &out_wl.global_mappings, &cfg, &wl_set),
        expected_wl
    );
}

#[test]
fn date_granularity_combinations_work_as_designed() {
    let text = "标题2021年，部署于2021年11月，签订于2026年12月14日，尾款2027-06-30。";

    let check = |year: bool, year_month: bool, full: bool, expected: &str| {
        let cfg = RuleConfig {
            date_year: year,
            date_year_month: year_month,
            date_full: full,
            keep_entity_suffix: false,
            ..RuleConfig::default()
        };
        let out = redact_batch(&doc(text), &[], &[], &cfg, false);
        assert_eq!(
            out.results[0].redacted_text, expected,
            "granularity ({year}, {year_month}, {full})"
        );
        let exported = apply_mappings_safely(text, &out.global_mappings, &cfg, &HashSet::new());
        assert_eq!(exported, expected);
        let restored = restore_document("d1", expected, &out.global_mappings, false);
        assert_eq!(restored.restored_text, text);
        assert!(zero_residual_gate_passes(&[restored]));
    };

    // 3/3 all
    check(true, true, true, "标题〔年01〕，部署于〔日01〕，签订于〔日02〕，尾款〔日03〕。");
    // 2/3 no standalone year
    check(false, true, true, "标题2021年，部署于〔日01〕，签订于〔日02〕，尾款〔日03〕。");
    // 1/3 full date only
    check(false, false, true, "标题2021年，部署于2021年11月，签订于〔日01〕，尾款〔日02〕。");
    // 1/3 year-month only (must not slice `2026年12月14日` into `〔日01〕14日` or `2027-06-30` into `〔日01〕-30`)
    check(false, true, false, "标题2021年，部署于〔日01〕，签订于2026年12月14日，尾款2027-06-30。");
    // 1/3 year only (uses `〔年01〕` cleanly inside longer Chinese dates)
    check(true, false, false, "标题〔年01〕，部署于〔年01〕11月，签订于〔年02〕12月14日，尾款2027-06-30。");
    // 2/3 year + full
    check(true, false, true, "标题〔年01〕，部署于〔年01〕11月，签订于〔日01〕，尾款〔日02〕。");
    // 2/3 year + year-month
    check(true, true, false, "标题〔年01〕，部署于〔日01〕，签订于〔年02〕12月14日，尾款2027-06-30。");
    // 0/3 none
    check(false, false, false, text);
}
