//! Feedback #97: Synthetic date replacement must never append `-2` deduplication suffixes,
//! must keep chronological intervals across consecutive years/months, preserve date formats,
//! and stay 100% lossless on export & restore.

use serde_json::Value;
use std::collections::HashSet;
use wuming_redaction_lib::domain::{DocInput, EntityCategory, RedactionMode, RuleConfig};
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch};
use wuming_redaction_lib::redactor::synthetic::SyntheticGenerator;
use wuming_redaction_lib::restore::{restore_document, zero_residual_gate_passes};

fn doc(content: &str) -> Vec<DocInput> {
    vec![DocInput {
        table_fields: None,
        id: "d1".into(),
        name: "审计报告.docx".into(),
        content: content.into(),
    }]
}

fn synthetic_cfg() -> RuleConfig {
    RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        amount_proportional_scale: true,
        ..RuleConfig::default()
    }
}

#[test]
fn feedback_97_audit_report_consecutive_years_never_emit_dash_two_and_preserve_interval() {
    let text = concat!(
        "1. 职工基本医疗保险。\n",
        "2025年州本级城镇职工基本医疗保险参保 72853 人，上年（2024年）结转 108511.90 万元。\n",
        "2. 城乡居民基本医疗保险。\n",
        "2025年州本级城乡居民基本医疗保险基金上年结转 72090.26 万元。\n",
        "报告落款：2026年3月15日，2026年预算安排如下。\n",
    );
    let cfg = synthetic_cfg();
    let out = redact_batch(&doc(text), &[], &[], &cfg, false);
    let redacted = &out.results[0].redacted_text;

    assert!(
        !redacted.contains("-2") && !redacted.contains("年-"),
        "synthetic dates must never append -2 suffix:\n{redacted}"
    );
    assert!(!redacted.contains("2025年"), "original 2025年 leaked:\n{redacted}");
    assert!(!redacted.contains("2024年"), "original 2024年 leaked:\n{redacted}");
    assert!(!redacted.contains("2026年"), "original 2026年 leaked:\n{redacted}");

    let map_by_orig = |orig: &str| -> String {
        out.global_mappings
            .iter()
            .find(|m| m.orig == orig)
            .unwrap_or_else(|| panic!("missing mapping for {orig}: {:?}", out.global_mappings))
            .token
            .clone()
    };
    let t24 = map_by_orig("2024年");
    let t25 = map_by_orig("2025年");
    let t26 = map_by_orig("2026年");

    let parse_y = |s: &str| -> i32 {
        let stripped = s.strip_suffix('年').unwrap_or_else(|| panic!("expected YYYY年, got {s}"));
        assert_eq!(stripped.len(), 4, "expected 4-digit year, got {s}");
        stripped.parse().unwrap_or_else(|_| panic!("invalid year {s}"))
    };
    let y24 = parse_y(&t24);
    let y25 = parse_y(&t25);
    let y26 = parse_y(&t26);
    assert_eq!(y25 - y24, 1, "consecutive year gap must be preserved: {t24} vs {t25}");
    assert_eq!(y26 - y25, 1, "consecutive year gap must be preserved: {t25} vs {t26}");

    // Export replacer and lossless restore must agree 100%
    let exported = apply_mappings_safely(text, &out.global_mappings, &cfg, &HashSet::new());
    assert_eq!(&exported, redacted, "apply_mappings_safely mismatch");
    let restored = restore_document("d1", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[restored]));
}

#[test]
fn consecutive_months_and_dense_calendar_dates_never_emit_dash_two() {
    let mut lines = Vec::new();
    for m in 1..=12 {
        lines.push(format!("2025年{m}月汇总，2025-{m:02}报表"));
    }
    for d in 1..=28 {
        lines.push(format!("2025年01月{d:02}日核验，2025-01-{d:02}记录"));
    }
    let text = lines.join("\n");
    let cfg = synthetic_cfg();
    let out = redact_batch(&doc(&text), &[], &[], &cfg, false);
    let redacted = &out.results[0].redacted_text;

    for m in &out.global_mappings {
        if m.category == EntityCategory::Date {
            let hyphen_count_orig = m.orig.matches('-').count();
            let hyphen_count_tok = m.token.matches('-').count();
            assert_eq!(
                hyphen_count_tok, hyphen_count_orig,
                "date token must not append -N collision suffix: {} -> {}",
                m.orig, m.token
            );
            assert!(
                !m.token.contains("年-") && !m.token.contains("月-") && !m.token.contains("日-"),
                "malformed date token: {} -> {}",
                m.orig,
                m.token
            );
        }
    }

    let exported = apply_mappings_safely(&text, &out.global_mappings, &cfg, &HashSet::new());
    assert_eq!(&exported, redacted);
    let restored = restore_document("d1", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[restored]));
}

#[test]
fn spaced_year_range_chinese_numeral_compact_and_month_day_preserve_format() {
    let text = concat!(
        "对比 2025 年 与 2026 年，\n",
        "统计区间 2024-2025年，\n",
        "印发时间 二〇二五年，\n",
        "归档号 20251231，\n",
        "截止日期 3月15日。\n",
    );
    let cfg = synthetic_cfg();
    let out = redact_batch(&doc(text), &[], &[], &cfg, false);
    let redacted = &out.results[0].redacted_text;

    let find = |orig: &str| -> String {
        out.global_mappings
            .iter()
            .find(|m| m.orig == orig)
            .unwrap_or_else(|| panic!("missing mapping for {orig}: {:?}", out.global_mappings))
            .token
            .clone()
    };

    let t_spaced = find("2025 年");
    assert!(
        t_spaced.ends_with(" 年") && t_spaced.len() == "2025 年".len(),
        "spaced year should keep `YYYY 年` format, got: {t_spaced}"
    );
    let t_range = find("2024-2025年");
    assert!(
        t_range.ends_with('年') && t_range.contains('-') && !t_range.contains("月"),
        "year range should keep `YYYY-YYYY年` format, got: {t_range}"
    );
    let t_cn = find("二〇二五年");
    assert!(
        t_cn.ends_with('年') && !t_cn.chars().any(|c| c.is_ascii_digit()),
        "Chinese numeral year should stay Chinese numerals, got: {t_cn}"
    );
    let t_compact = find("20251231");
    assert!(
        t_compact.len() == 8 && t_compact.chars().all(|c| c.is_ascii_digit()),
        "compact YYYYMMDD should stay 8 digits, got: {t_compact}"
    );
    let t_md = find("3月15日");
    assert!(
        !t_md.contains('年') && t_md.contains('月') && t_md.ends_with('日'),
        "month-day should stay M月D日 without fabricating a year, got: {t_md}"
    );

    let exported = apply_mappings_safely(text, &out.global_mappings, &cfg, &HashSet::new());
    assert_eq!(&exported, redacted);
    let restored = restore_document("d1", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[restored]));
}

#[test]
fn shared_fixture_cases_never_collide_or_emit_dash_suffix() {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../e2e/fixtures-synthetic-date-cases.json"
    ))
    .unwrap();
    for case in cases {
        let seed = case["seed"].as_u64().unwrap();
        let corpus = case["corpus"].as_str().unwrap();
        let mut gen = SyntheticGenerator::new(seed, corpus.to_string());
        let mut seen = HashSet::new();
        for inp in case["inputs"].as_array().unwrap() {
            let orig = inp.as_str().unwrap();
            let tok = gen.generate(orig, EntityCategory::Date, None, 0);
            assert!(
                !tok.contains("年-") && !tok.contains("月-") && !tok.contains("日-"),
                "{}: bad suffix on {orig} -> {tok}",
                case["name"]
            );
            assert!(
                !corpus.contains(&tok),
                "{}: token {tok} collided with corpus for {orig}",
                case["name"]
            );
            assert!(seen.insert(tok.clone()), "{}: duplicate token {tok}", case["name"]);
        }
    }
}
