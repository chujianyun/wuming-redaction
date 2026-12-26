//! Feedback 94: fake mobile numbers. `e2e/fixtures-phone-cases.json` is also checked against the
//! browser preview, so both generators stay in step.

use serde_json::{json, Value};
use wuming_redaction_lib::commands::cmd_redact_batch;
use wuming_redaction_lib::domain::{EntityCategory, MappingEntry, RuleConfig};
use wuming_redaction_lib::redactor::synthetic::SyntheticGenerator;
use wuming_redaction_lib::restore::restore_document;

fn redact(text: &str) -> (String, Vec<MappingEntry>) {
    let mut rules = serde_json::to_value(RuleConfig::default()).unwrap();
    rules["redactionMode"] = json!("synthetic");
    let req = serde_json::from_value(json!({
        "docs": [{"id": "d1", "name": "a.txt", "content": text}],
        "whitelist": [], "dictRaw": "", "autoDictTerms": [],
        "rules": rules, "offlineModelEnabled": false
    }))
    .unwrap();
    let out = tokio::runtime::Runtime::new().unwrap().block_on(cmd_redact_batch(req)).unwrap();
    let v = serde_json::to_value(out).unwrap();
    (
        v["results"][0]["redactedText"].as_str().unwrap().to_string(),
        serde_json::from_value(v["globalMappings"].clone()).unwrap(),
    )
}

#[test]
fn shared_phone_cases_match() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../../e2e/fixtures-phone-cases.json")).unwrap();
    for case in cases {
        let mut gen = SyntheticGenerator::new(7, case["corpus"].as_str().unwrap().to_string());
        let got: Vec<String> = case["inputs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| gen.generate(p.as_str().unwrap(), EntityCategory::Phone, None, 0))
            .collect();
        assert_eq!(json!(got), case["expected"], "{}", case["name"]);
    }
}

#[test]
fn mobile_numbers_stay_eleven_digits_and_unique_past_one_thousand() {
    let mut gen = SyntheticGenerator::new(7, String::new());
    let mut seen = std::collections::HashSet::new();
    for i in 0..1200u64 {
        let token = gen.generate(&(18_600_000_000 + i).to_string(), EntityCategory::Phone, None, 0);
        assert!(token.len() == 11 && token.starts_with("109") && token.bytes().all(|b| b.is_ascii_digit()), "#{i}: {token}");
        assert!(seen.insert(token));
    }
}

#[test]
fn redacting_again_leaves_the_fake_number_alone_and_restores() {
    let source = "联系电话：18987803259，备用 18987803260。";
    let (first, keys) = redact(source);
    assert_eq!(first, "联系电话：10900139001，备用 10900139002。");
    let (second, _) = redact(&first);
    assert_eq!(second, first);
    assert_eq!(restore_document("a", &second, &keys, false).restored_text, source);

    // A new real number added to an already redacted text must not reuse a number that is in it.
    let (mixed, _) = redact(&format!("{first}新增 13712345678。"));
    assert_eq!(mixed, format!("{first}新增 10900139003。"));
}

#[test]
fn keys_made_before_the_new_prefix_still_restore() {
    let (_, mut keys) = redact("电话 18987803259");
    keys[0].token = "13900139001".into();
    assert_eq!(restore_document("a", "电话 13900139001", &keys, false).restored_text, "电话 18987803259");
}
