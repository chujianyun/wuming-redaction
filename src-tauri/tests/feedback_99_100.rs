//! TDD tests for Feedback #100: orthogonal `年 / 月 / 日` date component switches,
//! DocNo year linkage (fixing hardcoded 2026), three modes (synthetic / placeholder / mask),
//! leap-year & small-month safety, sandwich `年✓月✗日✓` lossless & fuzzy restore,
//! legacy RuleConfig migration, anti-false-positive guards, and ID card birth year isolation.

use std::collections::HashSet;
use wuming_redaction_lib::domain::{DocInput, EntityCategory, RedactionMode, RuleConfig};
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch};
use wuming_redaction_lib::restore::{restore_document, zero_residual_gate_passes};

fn doc(content: &str) -> Vec<DocInput> {
    vec![DocInput {
        table_fields: None,
        id: "d1".into(),
        name: "审计工作底稿E03.docx".into(),
        content: content.into(),
    }]
}

fn cfg_from_json(json: &str) -> RuleConfig {
    serde_json::from_str::<RuleConfig>(json).expect("valid RuleConfig JSON")
}

fn ymd_cfg(y: bool, m: bool, d: bool, mode: RedactionMode, keep_suffix: bool) -> RuleConfig {
    let mode_str = match mode {
        RedactionMode::Placeholder => "placeholder",
        RedactionMode::Synthetic => "synthetic",
        RedactionMode::Mask => "mask",
    };
    cfg_from_json(&format!(
        r#"{{"dateYear":{y},"dateMonth":{m},"dateDay":{d},"redactionMode":"{mode_str}","keepEntitySuffix":{keep_suffix},"docNo":true,"amount":true,"idCard":true}}"#
    ))
}

#[test]
fn feedback_100_synthetic_keep_year_preserves_year_in_dates_and_doc_no() {
    let text = concat!(
        "审计认定的事实摘要及审计结论（2025年度专项）：\n",
        "审计组于2021年9月进点，通过检查2018年12月27日（台账2018-12-27）核销的贷款，",
        "系2015年5月29日签订（宽限期3个月，第5日复核，截止3月15日）。\n",
        "不符合《商业银行授信工作尽职指引》（银监发〔2004〕51号）第五条规定。\n",
        "借款人身份证号11010519850101234X。\n",
    );
    let cfg = ymd_cfg(false, true, true, RedactionMode::Synthetic, true);
    let out = redact_batch(&doc(text), &[], &[], &cfg, false);
    let redacted = &out.results[0].redacted_text;

    // 1. Standalone year untouched
    assert!(redacted.contains("2025年度专项"), "2025年 must stay: {redacted}");
    // 2. Non-dates untouched (anti-false-positive)
    assert!(redacted.contains("宽限期3个月"), "3个月 must not be redacted: {redacted}");
    assert!(redacted.contains("第5日复核"), "第5日 must not be redacted: {redacted}");
    // 3. Compound dates keep their original year (no cross-year shift on Dec 27!)
    assert!(redacted.contains("2021年"), "2021年9月 must keep 2021年: {redacted}");
    assert!(!redacted.contains("2021年9月"), "2021年9月 month must be redacted: {redacted}");
    assert!(redacted.contains("2018年"), "2018年12月27日 must keep 2018年: {redacted}");
    assert!(!redacted.contains("2018年12月27日"), "2018年12月27日 month/day must be redacted: {redacted}");
    assert!(redacted.contains("2018-"), "2018-12-27 must keep 2018-: {redacted}");
    assert!(!redacted.contains("2018-12-27"), "2018-12-27 month/day must be redacted: {redacted}");
    assert!(redacted.contains("2015年"), "2015年5月29日 must keep 2015年: {redacted}");
    assert!(!redacted.contains("2015年5月29日"), "2015年5月29日 month/day must be redacted: {redacted}");
    assert!(!redacted.contains("3月15日"), "3月15日 must be redacted: {redacted}");
    // 4. DocNo keeps year 〔2004〕 while redacting agency & number (never hardcoded 2026!)
    assert!(
        redacted.contains("〔2004〕") && !redacted.contains("银监发") && !redacted.contains("〔2026〕"),
        "DocNo must keep 〔2004〕 and never emit hardcoded 2026: {redacted}"
    );
    // 5. ID card birth year 1985 must STILL be redacted (independent of dateYear)
    assert!(
        !redacted.contains("11010519850101234X") && !redacted.contains("19850101"),
        "ID card must remain fully redacted even when dateYear=false: {redacted}"
    );

    // 6. Export and lossless restore match 100%
    let exported = apply_mappings_safely(text, &out.global_mappings, &cfg, &HashSet::new());
    assert_eq!(&exported, redacted, "export mismatch");
    let restored = restore_document("d1", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text, "lossless restore mismatch");
    assert!(zero_residual_gate_passes(&[restored]));
}

#[test]
fn feedback_100_synthetic_doc_no_when_year_enabled_shifts_instead_of_hardcoding_2026() {
    let text = "依据银监发〔2004〕51号与财预〔2019〕18号，于2021年3月10日核查。";
    let cfg = ymd_cfg(true, true, true, RedactionMode::Synthetic, true);
    let out = redact_batch(&doc(text), &[], &[], &cfg, false);
    let redacted = &out.results[0].redacted_text;

    let doc_tokens: Vec<&str> = out
        .global_mappings
        .iter()
        .filter(|m| m.category == EntityCategory::DocNo)
        .map(|m| m.token.as_str())
        .collect();
    assert_eq!(doc_tokens.len(), 2, "expected 2 DocNo mappings: {doc_tokens:?}");
    let extract_year = |s: &str| -> i32 {
        let start = s.find('〔').unwrap() + '〔'.len_utf8();
        let end = s.find('〕').unwrap();
        s[start..end].parse::<i32>().unwrap()
    };
    let y1 = extract_year(doc_tokens[0]);
    let y2 = extract_year(doc_tokens[1]);
    assert_eq!(
        y2 - y1,
        15,
        "DocNo year gap (2019 - 2004 = 15) must be preserved instead of hardcoding 2026: {doc_tokens:?}"
    );
    assert_ne!(y1, 2004);
    assert_ne!(y2, 2019);

    let exported = apply_mappings_safely(text, &out.global_mappings, &cfg, &HashSet::new());
    assert_eq!(&exported, redacted);
    let restored = restore_document("d1", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[restored]));
}

#[test]
fn feedback_100_all_8_combinations_across_three_modes_and_leap_year_bounds() {
    let text = concat!(
        "2025年度报告，2021年9月汇总，2018年12月27日核销，台账2018-12-27，",
        "闰年2020年2月29日复核，大月2018年1月31日结账，截止3月15日，",
        "依据银监发〔2004〕51号，宽限期3个月，第5日提醒。"
    );

    let combos = [
        (true, true, true),
        (false, true, true),
        (false, false, true),
        (true, false, false),
        (true, true, false),
        (false, true, false),
        (true, false, true), // sandwich!
        (false, false, false),
    ];

    for (y, m, d) in combos {
        for mode in [RedactionMode::Synthetic, RedactionMode::Placeholder, RedactionMode::Mask] {
            let cfg = ymd_cfg(y, m, d, mode, true);
            let out = redact_batch(&doc(text), &[], &[], &cfg, false);
            let redacted = &out.results[0].redacted_text;

            // Non-dates never touched
            assert!(redacted.contains("宽限期3个月"), "({y},{m},{d},{mode:?}): {redacted}");
            assert!(redacted.contains("第5日提醒"), "({y},{m},{d},{mode:?}): {redacted}");

            // Standalone year
            assert_eq!(
                redacted.contains("2025年度"),
                !y,
                "standalone year mismatch for ({y},{m},{d},{mode:?}): {redacted}"
            );

            // YearMonth `2021年9月`
            if !y && !m {
                assert!(redacted.contains("2021年9月"), "({y},{m},{d},{mode:?}): {redacted}");
            } else {
                assert!(!redacted.contains("2021年9月"), "({y},{m},{d},{mode:?}): {redacted}");
                if !y {
                    assert!(redacted.contains("2021年"), "must keep 2021年 ({y},{m},{d},{mode:?}): {redacted}");
                }
                if !m {
                    assert!(redacted.contains("9月"), "must keep 9月 ({y},{m},{d},{mode:?}): {redacted}");
                }
            }

            // Pure MonthDay `3月15日`
            if !m && !d {
                assert!(redacted.contains("3月15日"), "({y},{m},{d},{mode:?}): {redacted}");
            } else {
                assert!(!redacted.contains("3月15日"), "({y},{m},{d},{mode:?}): {redacted}");
                if !m {
                    assert!(redacted.contains("3月"), "must keep 3月 ({y},{m},{d},{mode:?}): {redacted}");
                }
                if !d {
                    assert!(redacted.contains("15日"), "must keep 15日 ({y},{m},{d},{mode:?}): {redacted}");
                }
            }

            // Full YMD `2018年12月27日`
            if !y && !m && !d {
                assert!(redacted.contains("2018年12月27日"), "({y},{m},{d},{mode:?}): {redacted}");
            } else {
                assert!(!redacted.contains("2018年12月27日"), "({y},{m},{d},{mode:?}): {redacted}");
                if !y && !m && d {
                    assert!(redacted.contains("2018年12月"), "must keep 2018年12月 ({mode:?}): {redacted}");
                }
                if y && !m && d {
                    assert!(redacted.contains("12月"), "sandwich must keep 12月 ({mode:?}): {redacted}");
                }
            }

            // DocNo year linkage
            assert!(!redacted.contains("银监发"), "DocNo agency must be redacted ({y},{m},{d},{mode:?}): {redacted}");
            if !y {
                assert!(redacted.contains("〔2004〕"), "DocNo must keep 〔2004〕 when year=false ({mode:?}): {redacted}");
            } else {
                assert!(!redacted.contains("〔2004〕"), "DocNo must redact 2004 when year=true ({mode:?}): {redacted}");
            }

            // Synthetic calendar validity (no Feb 29 on non-leap year, no Feb 30/31, no Apr/Jun/Sep/Nov 31)
            if mode == RedactionMode::Synthetic {
                assert!(!redacted.contains("2月30日") && !redacted.contains("2月31日"), "invalid Feb date: {redacted}");
                assert!(!redacted.contains("4月31日") && !redacted.contains("6月31日"), "invalid 30-day month: {redacted}");
                if y && !m && !d {
                    // `2020年2月29日` with only year redacted must pick a leap year!
                    let m_leap = out
                        .global_mappings
                        .iter()
                        .find(|e| e.orig == "2020年2月29日")
                        .expect("leap date mapping");
                    let ny: i32 = m_leap.token[..4].parse().expect("4-digit year");
                    let is_leap = (ny % 4 == 0 && ny % 100 != 0) || ny % 400 == 0;
                    assert!(is_leap && m_leap.token.ends_with("年2月29日"), "must keep Feb 29 on leap year: {}", m_leap.token);
                }
            }

            // Export parity & reversible restoration
            let exported = apply_mappings_safely(text, &out.global_mappings, &cfg, &HashSet::new());
            assert_eq!(&exported, redacted, "export mismatch for ({y},{m},{d},{mode:?})");
            if mode != RedactionMode::Mask {
                let restored = restore_document("d1", redacted, &out.global_mappings, false);
                assert_eq!(restored.restored_text, text, "restore mismatch for ({y},{m},{d},{mode:?})");
                assert!(zero_residual_gate_passes(&[restored]), "zero residual failed for ({y},{m},{d},{mode:?})");
            }
        }
    }
}

#[test]
fn feedback_100_placeholder_affixed_and_sandwich_support_fuzzy_restore() {
    // 1. Keep year (`年✗月✓日✓`) -> prefixed date placeholder & DocNo with year suffix
    let text = "检查2018年12月27日核销记录，依据银监发〔2004〕51号。";
    let cfg = ymd_cfg(false, true, true, RedactionMode::Placeholder, true);
    let out = redact_batch(&doc(text), &[], &[], &cfg, false);
    let redacted = &out.results[0].redacted_text;
    assert!(redacted.contains("2018年〔日01〕日"), "got: {redacted}");
    assert!(redacted.contains("〔文01〕〔2004〕号"), "got: {redacted}");

    // Simulate LLM rewriting brackets and stripping leading zero
    let ai_rewritten = redacted.replace("〔日01〕", "[日1]").replace("〔文01〕", "**〔文01〕**");
    let preview = restore_document("d1", &ai_rewritten, &out.global_mappings, false);
    assert_eq!(preview.fuzzy_count, 2, "both prefixed/suffixed tokens must be recognized as fuzzy: {preview:?}");
    let confirmed = restore_document("d1", &ai_rewritten, &out.global_mappings, true);
    assert_eq!(confirmed.restored_text, text);

    // 2. Sandwich (`年✓月✗日✓`) -> splits into two standard tokens so LLM rewrites still restore cleanly
    let cfg_sw = ymd_cfg(true, false, true, RedactionMode::Placeholder, true);
    let sw_text = "2018年12月27日与2018-12-27。";
    let sw_out = redact_batch(&doc(sw_text), &[], &[], &cfg_sw, false);
    let sw_red = &sw_out.results[0].redacted_text;
    assert!(sw_red.contains("12月") && sw_red.contains("-12-"), "sandwich must keep month: {sw_red}");
    assert!(!sw_red.contains("2018") && !sw_red.contains("27"), "sandwich must redact year and day: {sw_red}");
    let sw_exported = apply_mappings_safely(sw_text, &sw_out.global_mappings, &cfg_sw, &HashSet::new());
    assert_eq!(&sw_exported, sw_red);
    let sw_restored = restore_document("d1", sw_red, &sw_out.global_mappings, false);
    assert_eq!(sw_restored.restored_text, sw_text);
    assert!(zero_residual_gate_passes(&[sw_restored]));
}

#[test]
fn feedback_100_legacy_rule_config_migrates_smoothly_to_orthogonal_ymd() {
    // v0.3.74 user #100 saved state: dateYear=false, dateYearMonth=true, dateFull=true
    let u100 = cfg_from_json(r#"{"dateYear":false,"dateYearMonth":true,"dateFull":true}"#);
    let u100_json: serde_json::Value = serde_json::to_value(&u100).unwrap();
    assert_eq!(u100_json["dateYear"], false);
    assert_eq!(u100_json["dateMonth"], true);
    assert_eq!(u100_json["dateDay"], true);

    // v0.3.74 year-only: dateYear=true, dateYearMonth=false, dateFull=false
    let y_only = cfg_from_json(r#"{"dateYear":true,"dateYearMonth":false,"dateFull":false}"#);
    let y_json: serde_json::Value = serde_json::to_value(&y_only).unwrap();
    assert_eq!(y_json["dateYear"], true);
    assert_eq!(y_json["dateMonth"], false);
    assert_eq!(y_json["dateDay"], false);

    // v0.3.4 single date=false
    let off = cfg_from_json(r#"{"date":false}"#);
    let off_json: serde_json::Value = serde_json::to_value(&off).unwrap();
    assert_eq!(off_json["dateYear"], false);
    assert_eq!(off_json["dateMonth"], false);
    assert_eq!(off_json["dateDay"], false);

    // New explicit format roundtrip
    let explicit = cfg_from_json(r#"{"dateYear":false,"dateMonth":false,"dateDay":true}"#);
    let ex_json: serde_json::Value = serde_json::to_value(&explicit).unwrap();
    assert_eq!(ex_json["dateYear"], false);
    assert_eq!(ex_json["dateMonth"], false);
    assert_eq!(ex_json["dateDay"], true);
}
