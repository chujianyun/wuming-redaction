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
    vec![DocInput { table_fields: None, id: "d".into(), name: "d.txt".into(), content: text.into() }]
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
    DictGroup { primary: term.into(), aliases: vec![], category, custom_code: None, custom_replacement: None, auto_added: false }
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
            .filter(|m| {
                matches!(m.category, EntityCategory::Address | EntityCategory::Org | EntityCategory::Region)
            })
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

#[test]
fn a_verb_before_a_kind_of_place_is_not_a_place_name() {
    let run = |text: &str| run(text, &[], &RuleConfig::default(), true);
    let mut failures = Vec::new();
    for text in "建成县医院 建设市级医院 改造乡级卫生院 新建县医院 扩建县医院 改建市医院 新建市级医院 扩建乡级卫生院 筹建县中医院 改造镇级卫生院 完善市级平台 整合乡级资源 优化县级医院布局 已建成县医院三所 推动建成县医院 规范市级财政 健全县级公立医院 新增乡级网点 搬迁县医院 保障县级财力 建成县级医院 今年计划建成县医院 计划新建市医院 我县今年建成县中医院 明年继续扩建乡级卫生院 力争三年内建成县级医院 各地陆续改造县人民医院".split(' ') {
        let res = run(text);
        if res.redacted_text != text || !suspects(&res).is_empty() {
            failures.push(format!("泛称 {text} -> {} {:?}", res.redacted_text, suspects(&res)));
        }
    }
    for text in "建设镇卫生院 新建镇卫生院 建设乡政府 兴建乡卫生院 计划建设镇卫生院".split(' ') {
        let res = run(text);
        if res.redacted_text != text || suspects(&res).len() != 1 {
            failures.push(format!("歧义 {text} -> {} {:?}", res.redacted_text, suspects(&res)));
        }
    }
    for (text, name) in [
        ("甘肃省陇南市成县医院", "成县"), ("成县人民医院", "成县"), ("前往成县医院", "成县"), ("新乡市医院", "新乡"),
        ("建德市第一人民医院", "建德"), ("建水县人民医院", "建水"), ("建昌县医院", "建昌"), ("建始县民族医院", "建始"),
        ("改则县人民医院", "改则"), ("沛县医院", "沛县"), ("和平县医院", "和平"), ("云岭市医院", "云岭"),
        ("永定镇卫生院", "永定"), ("团结乡卫生院", "团结"), ("建新镇卫生院", "建新"), ("改造云岭市医院", "云岭"),
        ("建成栋川镇卫生院", "栋川"), ("新建永定镇卫生院", "永定"), ("成县建设镇卫生院", "建设"),
        ("今年计划改造云岭市医院", "云岭"), ("云岭服务区医院", "云岭"), ("云岭建设医院", "云岭"),
        ("云岭市新建县医院", "云岭"), ("云岭建设镇卫生院", "云岭"),
    ] {
        let res = run(text);
        if res.redacted_text.contains(name) {
            failures.push(format!("真名 {text} -> {}", res.redacted_text));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn feedback_98_bare_amount_suspect_scales_proportionally_and_restores_losslessly() {
    use wuming_redaction_lib::domain::RedactionMode;
    use wuming_redaction_lib::restore::{restore_document, zero_residual_gate_passes};

    let text = "由医保基金列支的费用39062.65上缴医保基金专户，另有专项补助12800.50元。";
    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        amount_proportional_scale: true,
        amount_scale_custom_factor: Some(4_300),
        ..RuleConfig::default()
    };

    // Before confirmation: 39062.65 is flagged as an amount suspect without modifying the source.
    let initial = run(text, &[], &cfg, false);
    assert!(
        suspects(&initial)
            .iter()
            .any(|(t, c)| t == "39062.65" && c == "amount"),
        "expected 39062.65 to be flagged as amount suspect, got: {:?}",
        suspects(&initial)
    );

    // After confirming as session-only amount: scaled by x0.43 -> 16796.94 (never 示例专词01),
    // export matches preview, and restore is 100% lossless.
    let (after, exported) = run_session(text, group("39062.65", EntityCategory::Amount), &cfg);
    assert!(
        after.redacted_text.contains("16796.94"),
        "expected scaled amount 16796.94, got: {}",
        after.redacted_text
    );
    assert!(!after.redacted_text.contains("39062.65"));
    assert!(!after.redacted_text.contains("示例专词"));
    assert_eq!(exported, after.redacted_text);

    let restored = restore_document("d", &after.redacted_text, &after.mappings, false);
    assert_eq!(restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[restored]));
}

/// A place name next to an org is redacted on its own; what is left of the org must still be hinted.
#[test]
fn org_left_over_next_to_a_redacted_place_is_still_hinted() {
    let raw = std::fs::read_to_string(
        concat!(env!("CARGO_MANIFEST_DIR"), "/../e2e/fixtures-suspect-cases.json"),
    )
    .unwrap();
    let cases: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let on = RuleConfig::default();
    let off = RuleConfig { org_general: false, ..RuleConfig::default() };
    let no_org = RuleConfig { org: false, org_general: false, ..RuleConfig::default() };
    let mut failures = Vec::new();
    let mut check = |text: &str, rules: &RuleConfig, want: Vec<&str>, label: &str| {
        let res = run(text, &[], rules, false);
        let got: Vec<String> = suspects(&res).into_iter().map(|(t, _)| t).collect();
        if got != want {
            failures.push(format!("{label}: {text} -> {got:?}, want {want:?} / {}", res.redacted_text));
        }
        // Hints never redact on their own.
        for w in want {
            assert!(res.redacted_text.contains(w), "{label}: {text} -> {}", res.redacted_text);
        }
    };
    let wants = |case: &serde_json::Value| -> (String, Vec<String>) {
        (
            case[0].as_str().unwrap().into(),
            case[1].as_array().unwrap().iter().map(|w| w.as_str().unwrap().into()).collect(),
        )
    };
    for case in cases["orgNextToPlaceWhenGeneralOrgOff"].as_array().unwrap() {
        let (text, want) = wants(case);
        check(&text, &off, want.iter().map(String::as_str).collect(), "general org off");
        check(&text, &no_org, vec![], "all org rules off");
    }
    for case in cases["orgNextToPlaceByDefault"].as_array().unwrap() {
        let (text, want) = wants(case);
        check(&text, &on, want.iter().map(String::as_str).collect(), "default");
    }
    for text in cases["noHintNextToPlace"].as_array().unwrap() {
        let text = text.as_str().unwrap();
        check(text, &off, vec![], "no hint, general org off");
        check(text, &on, vec![], "no hint, default");
    }
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

/// Confirming the hinted remainder redacts it, and a whitelisted remainder is left alone.
#[test]
fn org_remainder_can_be_confirmed_or_whitelisted() {
    let off = RuleConfig { org_general: false, ..RuleConfig::default() };
    let text = "楚雄州统计如下\n楚雄小白兔口腔诊所";
    let (res, exported) = run_session(text, group("小白兔口腔诊所", EntityCategory::Org), &off);
    assert!(suspects(&res).is_empty());
    assert!(!exported.contains("小白兔"), "{exported}");
    let res = run(text, &["小白兔口腔诊所".into()], &off, false);
    assert!(suspects(&res).is_empty() && res.redacted_text.contains("小白兔口腔诊所"));
}
