use wuming_redaction_lib::domain::{DocInput, EntityCategory, RuleConfig};
use wuming_redaction_lib::redactor::engine::redact_batch;
use wuming_redaction_lib::restore::{restore_document, zero_residual_gate_passes};

fn redact_single(content: &str, whitelist: &[&str], config: &RuleConfig) -> (String, Vec<(String, String, EntityCategory)>) {
    let docs = vec![DocInput { table_fields: None,
        id: "d1".into(),
        name: "test.txt".into(),
        content: content.into(),
    }];
    let wl: Vec<String> = whitelist.iter().map(|s| (*s).to_string()).collect();
    let out = redact_batch(&docs, &wl, &[], config, false);
    let mappings = out.global_mappings
        .iter()
        .map(|m| (m.token.clone(), m.orig.clone(), m.category))
        .collect();
    (out.results[0].redacted_text.clone(), mappings)
}

#[test]
fn doc_no_matches_all_supported_official_document_number_formats() {
    let cases = [
        "华东能发〔2026〕18号",
        "国办函[2025]第102号",
        "浙政办（2026）3号",
        "财建【2024】45号",
        "京发改(2026)第9号",
        "沪经信﹝2023﹞100号",
        "国〔1999〕1号",
        "中办通 [2025] 第 88 号",
        "省府批（2026）123456号",
        "市纪〔2024〕第7号",
        "国家发展改革委办公厅〔2026〕12号",
        "人社部规(2025)2号",
    ];

    let cfg = RuleConfig {
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    for doc_no in cases {
        let input = format!("依据：{doc_no}，请遵照执行。");
        let (redacted, mappings) = redact_single(&input, &[], &cfg);
        assert_eq!(
            redacted, "依据：〔文01〕，请遵照执行。",
            "failed to redact official document number: {doc_no}"
        );
        assert_eq!(mappings.len(), 1, "expected 1 mapping for {doc_no}");
        assert_eq!(mappings[0].1, doc_no);
        assert_eq!(mappings[0].2, EntityCategory::DocNo);

        // Lossless restore roundtrip
        let docs = vec![DocInput { table_fields: None,
            id: "d1".into(),
            name: "test.txt".into(),
            content: input.clone(),
        }];
        let out = redact_batch(&docs, &[], &[], &cfg, false);
        let restored = restore_document("d1", &out.results[0].redacted_text, &out.global_mappings, false);
        assert_eq!(restored.restored_text, input);
        assert!(zero_residual_gate_passes(&[restored]));
    }
}

#[test]
fn doc_no_rejects_invalid_and_non_official_numbers() {
    let negatives = [
        "合同编号：HT-2026-001",
        "单据：NO.2026001",
        "型号：ABC(2026)1号",
        "错配括号：国办函[2025〕102号",
        "错配括号2：浙政办（2026)3号",
        "非法年份早：国办函〔1899〕10号",
        "非法年份晚：国办函〔2100〕10号",
        "两位年份：国办函〔26〕10号",
        "五位年份：国办函〔20266〕10号",
        "缺号字：浙政办（2026）3",
        "缺序号：浙政办（2026）号",
        "跨行不匹配：国办函\n〔2026〕1号",
    ];

    let cfg = RuleConfig::default();
    for text in negatives {
        let (redacted, mappings) = redact_single(text, &[], &cfg);
        assert_eq!(
            redacted, text,
            "false positive doc_no match on: {text} (mappings: {mappings:?})"
        );
    }
}

#[test]
fn doc_no_respects_whitelist_and_amount_rule_switch() {
    let text = "请参照：国办函[2025]第102号、财建【2024】45号。";
    let cfg = RuleConfig {
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let (redacted, mappings) = redact_single(text, &["国办函[2025]第102号"], &cfg);
    assert_eq!(redacted, "请参照：国办函[2025]第102号、〔文01〕。");
    assert_eq!(mappings.len(), 1);
    assert_eq!(mappings[0].1, "财建【2024】45号");

    let mut disabled_cfg = RuleConfig::default();
    disabled_cfg.doc_no = false;
    let (redacted_off, mappings_off) = redact_single(text, &[], &disabled_cfg);
    assert_eq!(redacted_off, text);
    assert!(mappings_off.is_empty());
}

#[test]
fn amount_prefix_symbols_and_codes_keep_unit_true_and_false() {
    let keep_cfg = RuleConfig {
        keep_amount_unit: true,
        ..RuleConfig::default()
    };
    let full_cfg = RuleConfig {
        keep_amount_unit: false,
        ..RuleConfig::default()
    };

    let cases = [
        ("报价¥50000，请核对。", "报价¥〔金01〕，请核对。", "报价〔金01〕，请核对。", "50000", "¥50000"),
        ("费用￥3,500.50。", "费用￥〔金01〕。", "费用〔金01〕。", "3,500.50", "￥3,500.50"),
        ("单价$12,000。", "单价$〔金01〕。", "单价〔金01〕。", "12,000", "$12,000"),
        ("预算€1,200.50。", "预算€〔金01〕。", "预算〔金01〕。", "1,200.50", "€1,200.50"),
        ("保证金£800。", "保证金£〔金01〕。", "保证金〔金01〕。", "800", "£800"),
        ("合同额USD 50,000.00。", "合同额USD 〔金01〕。", "合同额〔金01〕。", "50,000.00", "USD 50,000.00"),
        ("金额CNY 8800。", "金额CNY 〔金01〕。", "金额〔金01〕。", "8800", "CNY 8800"),
        ("汇款EUR 120。", "汇款EUR 〔金01〕。", "汇款〔金01〕。", "120", "EUR 120"),
        ("港币HKD 5000。", "港币HKD 〔金01〕。", "港币〔金01〕。", "5000", "HKD 5000"),
        ("英镑GBP 350。", "英镑GBP 〔金01〕。", "英镑〔金01〕。", "350", "GBP 350"),
        ("日元JPY 100000。", "日元JPY 〔金01〕。", "日元〔金01〕。", "100000", "JPY 100000"),
        // Compound formats (both prefix and suffix) must never double-match or break
        ("总计¥50000元。", "总计¥〔金01〕元。", "总计〔金01〕。", "50000", "¥50000元"),
        ("预算¥50万元。", "预算¥〔金01〕万元。", "预算〔金01〕。", "50", "¥50万元"),
        ("拨款RMB 50万元。", "拨款RMB 〔金01〕万元。", "拨款〔金01〕。", "50", "RMB 50万元"),
        ("额度USD 50万美元。", "额度USD 〔金01〕万美元。", "额度〔金01〕。", "50", "USD 50万美元"),
    ];

    for (input, expected_keep, expected_full, orig_keep, orig_full) in cases {
        let (redacted_keep, mappings_keep) = redact_single(input, &[], &keep_cfg);
        assert_eq!(redacted_keep, expected_keep, "keep_amount_unit=true failed for: {input}");
        assert_eq!(mappings_keep.len(), 1, "expected 1 mapping (keep=true) for: {input}");
        assert_eq!(mappings_keep[0].1, orig_keep);
        assert_eq!(mappings_keep[0].2, EntityCategory::Amount);

        let (redacted_full, mappings_full) = redact_single(input, &[], &full_cfg);
        assert_eq!(redacted_full, expected_full, "keep_amount_unit=false failed for: {input}");
        assert_eq!(mappings_full.len(), 1, "expected 1 mapping (keep=false) for: {input}");
        assert_eq!(mappings_full[0].1, orig_full);
        assert_eq!(mappings_full[0].2, EntityCategory::Amount);
    }
}

#[test]
fn amount_prefix_code_rejects_embedded_words_and_preserves_newlines() {
    let cfg = RuleConfig::default();
    let (redacted, mappings) = redact_single("代码MYUSD 500与XCNY100不脱敏。", &[], &cfg);
    assert_eq!(redacted, "代码MYUSD 500与XCNY100不脱敏。");
    assert!(mappings.is_empty());

    let multiline = "金额¥50000\n下一行内容";
    let (redacted_ml, _) = redact_single(multiline, &[], &RuleConfig { keep_amount_unit: false, ..cfg });
    assert_eq!(redacted_ml, "金额〔金01〕\n下一行内容");
}

#[test]
fn amount_suffix_multi_currency_units_keep_unit_true_and_false() {
    let keep_cfg = RuleConfig {
        keep_amount_unit: true,
        ..RuleConfig::default()
    };
    let full_cfg = RuleConfig {
        keep_amount_unit: false,
        ..RuleConfig::default()
    };

    let cases = [
        ("金额50000美元。", "金额〔金01〕美元。", "金额〔金01〕。", "50000", "50000美元"),
        ("预算4850.5 万元。", "预算〔金01〕 万元。", "预算〔金01〕。", "4850.5", "4850.5 万元"),
        ("投资3.5亿元。", "投资〔金01〕亿元。", "投资〔金01〕。", "3.5", "3.5亿元"),
        ("拨付50万人民币。", "拨付〔金01〕万人民币。", "拨付〔金01〕。", "50", "50万人民币"),
        ("合计人民币50万元。", "合计人民币〔金01〕万元。", "合计人民币〔金01〕。", "50", "50万元"),
        ("费用120万欧元。", "费用〔金01〕万欧元。", "费用〔金01〕。", "120", "120万欧元"),
        ("融资2.5亿港元。", "融资〔金01〕亿港元。", "融资〔金01〕。", "2.5", "2.5亿港元"),
        ("汇出800港币。", "汇出〔金01〕港币。", "汇出〔金01〕。", "800", "800港币"),
        ("采购2,000英镑。", "采购〔金01〕英镑。", "采购〔金01〕。", "2,000", "2,000英镑"),
        ("报销50000日元。", "报销〔金01〕日元。", "报销〔金01〕。", "50000", "50000日元"),
        ("补助100美金。", "补助〔金01〕美金。", "补助〔金01〕。", "100", "100美金"),
    ];

    for (input, expected_keep, expected_full, orig_keep, orig_full) in cases {
        let (redacted_keep, mappings_keep) = redact_single(input, &[], &keep_cfg);
        assert_eq!(redacted_keep, expected_keep, "keep=true failed for: {input}");
        assert_eq!(mappings_keep.len(), 1);
        assert_eq!(mappings_keep[0].1, orig_keep);
        assert_eq!(mappings_keep[0].2, EntityCategory::Amount);

        let (redacted_full, mappings_full) = redact_single(input, &[], &full_cfg);
        assert_eq!(redacted_full, expected_full, "keep=false failed for: {input}");
        assert_eq!(mappings_full.len(), 1);
        assert_eq!(mappings_full[0].1, orig_full);
        assert_eq!(mappings_full[0].2, EntityCategory::Amount);
    }
}

#[test]
fn amount_chinese_uppercase_matches_and_preserves_rmb_prefix() {
    let keep_cfg = RuleConfig {
        keep_amount_unit: true,
        ..RuleConfig::default()
    };
    let full_cfg = RuleConfig {
        keep_amount_unit: false,
        ..RuleConfig::default()
    };

    let cases = [
        ("合同金额人民币伍万元整。", "合同金额人民币〔金01〕。", "伍万元整"),
        ("总计壹拾贰万叁仟肆佰伍拾陆元柒角捌分。", "总计〔金01〕。", "壹拾贰万叁仟肆佰伍拾陆元柒角捌分"),
        ("收款陆佰元正。", "收款〔金01〕。", "陆佰元正"),
        ("押金叁仟圆整。", "押金〔金01〕。", "叁仟圆整"),
        ("预算人民币壹佰贰拾万。", "预算人民币〔金01〕。", "壹佰贰拾万"),
        ("金额人民币伍拾万整。", "金额人民币〔金01〕。", "伍拾万整"),
        ("合计贰亿叁仟万元。", "合计〔金01〕。", "贰亿叁仟万元"),
    ];

    for (input, expected, orig) in cases {
        for cfg in [&keep_cfg, &full_cfg] {
            let (redacted, mappings) = redact_single(input, &[], cfg);
            assert_eq!(redacted, expected, "failed for: {input} (keep={})", cfg.keep_amount_unit);
            assert_eq!(mappings.len(), 1);
            assert_eq!(mappings[0].1, orig);
            assert_eq!(mappings[0].2, EntityCategory::Amount);
        }
    }
}

#[test]
fn amount_chinese_uppercase_rejects_ordinary_words_and_bare_units() {
    let text = "请统一部署，以防万一，千万不要错失百万机遇；统计口径以万元为单位或以亿元投资估算，人民币汇率稳定，人民币壹不完整，人民币零零无效。";
    let cfg = RuleConfig::default();
    let (redacted, mappings) = redact_single(text, &[], &cfg);
    assert_eq!(redacted, text);
    assert!(mappings.is_empty(), "unexpected false positive mappings: {mappings:?}");
}

#[test]
fn amount_whitelist_and_full_document_restore_roundtrip() {
    let text = "根据国办函[2025]第102号与浙政办（2026）3号，项目预算¥50000元、USD 50,000.00、50000美元、RMB 50万元，大写人民币伍万元整（免脱项¥1000元与人民币壹万元整）。";

    let whitelist = ["¥1000元", "人民币壹万元整"];
    for keep_amount_unit in [true, false] {
        let cfg = RuleConfig {
            keep_amount_unit,
            ..RuleConfig::default()
        };
        let docs = vec![DocInput { table_fields: None,
            id: "d1".into(),
            name: "合同.docx".into(),
            content: text.into(),
        }];
        let wl: Vec<String> = whitelist.iter().map(|s| (*s).to_string()).collect();
        let out = redact_batch(&docs, &wl, &[], &cfg, false);
        let redacted = &out.results[0].redacted_text;

        // Whitelisted amounts stay intact
        assert!(redacted.contains("¥1000元"), "whitelisted ¥1000元 must stay intact (keep={keep_amount_unit}): {redacted}");
        assert!(redacted.contains("人民币壹万元整"), "whitelisted 人民币壹万元整 must stay intact (keep={keep_amount_unit}): {redacted}");

        // Non-whitelisted items are redacted
        assert!(!redacted.contains("国办函[2025]第102号"));
        assert!(!redacted.contains("浙政办（2026）3号"));
        assert!(!redacted.contains("50000"));
        assert!(!redacted.contains("50,000.00"));
        assert!(!redacted.contains("伍万元整"));

        // Lossless restore roundtrip
        let restored = restore_document("d1", redacted, &out.global_mappings, false);
        assert_eq!(restored.restored_text, text, "restore roundtrip mismatch (keep={keep_amount_unit})");
        assert!(zero_residual_gate_passes(&[restored]));
    }
}
