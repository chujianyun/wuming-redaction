use std::collections::HashSet;
use wuming_redaction_lib::domain::{DocInput, EntityCategory, RedactionMode, RuleConfig};
use wuming_redaction_lib::redactor::dictionary::parse_dict_dsl;
use wuming_redaction_lib::redactor::engine::redact_batch;
use wuming_redaction_lib::restore::{is_scaled_amount_token, restore_document};

fn docs(items: &[(&str, &str)]) -> Vec<DocInput> {
    items
        .iter()
        .enumerate()
        .map(|(i, (name, content))| DocInput {
            id: format!("d{}", i + 1),
            name: (*name).into(),
            content: (*content).into(),
            table_fields: None,
        })
        .collect()
}

#[test]
fn feedback_145_repro_phone_substring_collision_never_appends_dash_two() {
    let dict = parse_dict_dsl("张某某 => 人", &HashSet::new());
    // Construct a multi-doc batch where phone numbers & table IDs contain every 2-3 digit substring
    // that 300 * SAFE_SCALE_FACTORS can produce (e.g. 111, 129, 171, 189, 201, 219, 231, 381, 399,
    // 411, 429, 489, 519, 561, 639, 711) as embedded substrings, just like real 10-doc audit batches.
    let batch_docs = docs(&[
        (
            "audit.doc",
            "不良贷款的形成、处置及监管方面-张某某户300万元不良贷款\n核销审计",
        ),
        (
            "contacts.et",
            "客户联络表：13812345678 13991112019 15617189219 18231411429 18489519639 13711290001",
        ),
    ]);

    for proportional in [false, true] {
        let mut cfg = RuleConfig {
            redaction_mode: RedactionMode::Synthetic,
            keep_amount_unit: true,
            amount_proportional_scale: proportional,
            ..RuleConfig::default()
        };
        if proportional {
            cfg.amount_scale_custom_factor = Some(12_700); // exact 1.27 => 300 * 1.27 = 381
        }
        let out = redact_batch(&batch_docs, &[], &dict, &cfg, false);
        let amt = out
            .global_mappings
            .iter()
            .find(|m| m.category == EntityCategory::Amount && m.orig == "300")
            .expect("300 must be mapped as Amount");
        assert!(
            !amt.token.contains('-'),
            "proportional={proportional}: synthetic amount must never get -2 suffix, got {:?}",
            amt.token
        );
        assert!(
            is_scaled_amount_token(&amt.token),
            "proportional={proportional}: synthetic amount must stay a valid number, got {:?}",
            amt.token
        );
        if proportional {
            assert_eq!(
                amt.token, "381",
                "embedded substring in 13812345678 must not block standalone scaled token 381"
            );
        }

        // Lossless roundtrip on both docs: 300万元 restores and 13812345678 stays intact.
        for (doc, res) in batch_docs.iter().zip(out.results.iter()) {
            let restored = restore_document(&doc.id, &res.redacted_text, &out.global_mappings, false);
            assert_eq!(
                restored.restored_text, doc.content,
                "proportional={proportional}: roundtrip mismatch on {}",
                doc.name
            );
        }
    }
}

#[test]
fn feedback_145_standalone_number_collision_switches_batch_factor_and_preserves_ratio() {
    // Text contains real standalone numbers `381` (would collide under 1.27 for 300) and `635` (for 500).
    let content = "第381号核销审批表：不良贷款总额500万元，其中张某某户300万元，占比60%。";
    let batch_docs = docs(&[("audit.docx", content)]);
    let dict = parse_dict_dsl("张某某 => 人", &HashSet::new());

    // Try all seed offsets 0..16 so whichever offset initially lands on 1.27 is guaranteed covered.
    for offset in 0..16u32 {
        let cfg = RuleConfig {
            redaction_mode: RedactionMode::Synthetic,
            keep_amount_unit: true,
            amount_proportional_scale: true,
            amount_scale_seed_offset: offset,
            ..RuleConfig::default()
        };
        let out = redact_batch(&batch_docs, &[], &dict, &cfg, false);
        let m300 = out
            .global_mappings
            .iter()
            .find(|m| m.orig == "300" && m.category == EntityCategory::Amount)
            .expect("300 mapped");
        let m500 = out
            .global_mappings
            .iter()
            .find(|m| m.orig == "500" && m.category == EntityCategory::Amount)
            .expect("500 mapped");
        assert!(
            !m300.token.contains('-') && is_scaled_amount_token(&m300.token),
            "offset={offset}: 300 mapped to invalid token {:?}",
            m300.token
        );
        assert_ne!(
            m300.token, "381",
            "offset={offset}: must avoid standalone corpus number 381"
        );
        let v300: f64 = m300.token.parse().expect("numeric 300");
        let v500: f64 = m500.token.parse().expect("numeric 500");
        assert!(
            ((v300 / v500) - 0.6).abs() < 1e-3,
            "offset={offset}: proportional ratio broken: {v300}/{v500}"
        );

        let restored = restore_document("d1", &out.results[0].redacted_text, &out.global_mappings, false);
        assert_eq!(restored.restored_text, content, "offset={offset}: 第381号 must not be corrupted");
    }
}

#[test]
fn feedback_145_custom_factor_standalone_collision_perturbs_numerically_without_dash_two() {
    let content = "第381号审批单：张某某户300万元不良贷款。";
    let batch_docs = docs(&[("audit.docx", content)]);
    let dict = parse_dict_dsl("张某某 => 人", &HashSet::new());

    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        keep_amount_unit: true,
        amount_proportional_scale: true,
        amount_scale_custom_factor: Some(12_700), // user locked 1.27 => collides with standalone 381
        ..RuleConfig::default()
    };
    let out = redact_batch(&batch_docs, &[], &dict, &cfg, false);
    let m300 = out
        .global_mappings
        .iter()
        .find(|m| m.orig == "300" && m.category == EntityCategory::Amount)
        .expect("300 mapped");
    assert!(
        !m300.token.contains('-') && is_scaled_amount_token(&m300.token),
        "custom factor collision must still emit a clean number, got {:?}",
        m300.token
    );
    assert_ne!(m300.token, "381", "must not reuse standalone corpus number 381");

    let restored = restore_document("d1", &out.results[0].redacted_text, &out.global_mappings, false);
    assert_eq!(restored.restored_text, content);
}

#[test]
fn feedback_145_placeholder_proportional_scale_not_degraded_by_substring_collision() {
    let batch_docs = docs(&[
        ("audit.docx", "不良贷款总额500万元，张某某户300万元。"),
        ("phones.et", "经办人电话：13812345678"),
    ]);
    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Placeholder,
        keep_amount_unit: true,
        amount_proportional_scale: true,
        amount_scale_custom_factor: Some(12_700), // 300 -> 381 (substring of 13812345678), 500 -> 635
        ..RuleConfig::default()
    };
    let out = redact_batch(&batch_docs, &[], &[], &cfg, false);
    let m300 = out
        .global_mappings
        .iter()
        .find(|m| m.orig == "300" && m.category == EntityCategory::Amount)
        .expect("300 mapped");
    let m500 = out
        .global_mappings
        .iter()
        .find(|m| m.orig == "500" && m.category == EntityCategory::Amount)
        .expect("500 mapped");
    assert_eq!(m300.token, "381", "must not degrade to 〔金01〕 due to phone substring");
    assert_eq!(m500.token, "635");

    for (doc, res) in batch_docs.iter().zip(out.results.iter()) {
        let restored = restore_document(&doc.id, &res.redacted_text, &out.global_mappings, false);
        assert_eq!(restored.restored_text, doc.content);
    }
}

#[test]
fn feedback_145_rounding_collision_and_tiny_amount_never_emit_dash_two_or_placeholder() {
    // Under custom factor 1.27: 300 -> 381, and 300.00 -> 381.00 (distinct strings), while
    // 10.001 * 0.37 = 3.70037 -> 3.7004 and 10.0011 * 0.37 = 3.700407 -> 3.7004 (rounding collision!)
    // And 0.01 * 0.37 = 0.0037 (collapses to 0.00 at 2 decimals).
    let content = "甲笔10.001万元，乙笔10.0011万元，丙笔0.01万元。";
    let batch_docs = docs(&[("small.docx", content)]);

    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        keep_amount_unit: true,
        amount_proportional_scale: true,
        amount_scale_custom_factor: Some(3_700), // 0.37
        ..RuleConfig::default()
    };
    let out = redact_batch(&batch_docs, &[], &[], &cfg, false);
    let amt_mappings: Vec<_> = out
        .global_mappings
        .iter()
        .filter(|m| m.category == EntityCategory::Amount)
        .collect();
    assert_eq!(amt_mappings.len(), 3);
    let mut seen_tokens = HashSet::new();
    for m in &amt_mappings {
        assert!(
            !m.token.contains('-') && is_scaled_amount_token(&m.token),
            "orig={} produced non-numeric token {:?}",
            m.orig,
            m.token
        );
        assert!(
            seen_tokens.insert(m.token.clone()),
            "duplicate scaled amount token {:?}",
            m.token
        );
    }

    let restored = restore_document("d1", &out.results[0].redacted_text, &out.global_mappings, false);
    assert_eq!(restored.restored_text, content);
}

#[test]
fn feedback_145_crowded_standalone_corpus_forces_numeric_perturbation_and_lossless_restore() {
    // Include EVERY standalone integer that 300 * (SAFE + EXTENDED) produces, so all factors collide
    // and the guaranteed numeric perturbation branch must kick in without ever emitting `-2`.
    let crowded = "清单编号：111、129、171、189、201、219、231、381、399、411、429、489、519、561、639、711、351、249、441、471、141、159、549、681。张某某户300万元不良贷款核销审计。";
    let batch_docs = docs(&[("crowded.docx", crowded)]);
    let dict = parse_dict_dsl("张某某 => 人", &HashSet::new());

    for proportional in [false, true] {
        let cfg = RuleConfig {
            redaction_mode: RedactionMode::Synthetic,
            keep_amount_unit: true,
            amount_proportional_scale: proportional,
            ..RuleConfig::default()
        };
        let out = redact_batch(&batch_docs, &[], &dict, &cfg, false);
        let amt = out
            .global_mappings
            .iter()
            .find(|m| m.category == EntityCategory::Amount && m.orig == "300")
            .expect("300 mapped");
        assert!(
            !amt.token.contains('-') && is_scaled_amount_token(&amt.token),
            "proportional={proportional}: expected clean numeric fallback, got {:?}",
            amt.token
        );
        let restored = restore_document("d1", &out.results[0].redacted_text, &out.global_mappings, false);
        assert_eq!(restored.restored_text, crowded);
    }
}
