//! 默认设置（保留类型后缀）下导出的还原钥匙与加密历史，要能被 AI 返回稿自动匹配上。
use std::fs;
use tempfile::TempDir;
use wuming_redaction_lib::commands::cmd_redact_batch;
use wuming_redaction_lib::crypto::{encrypt_wmap_with_meta, inspect_wmap_meta};
use wuming_redaction_lib::domain::{MappingEntry, RedactionMode, RuleConfig};
use wuming_redaction_lib::mapping_history::{match_encrypted_history_at, record_encrypted_history_at};
use wuming_redaction_lib::wmap_discovery::find_matching_wmaps;

const SOURCE: &str = "华东能源集团有限公司与永定镇卫生院于2026年3月15日签约。";

fn redact(source: &str, rules: RuleConfig) -> (String, Vec<MappingEntry>) {
    let req = serde_json::from_value(serde_json::json!({
        "docs": [{"id": "d1", "name": "合同.txt", "content": source}],
        "whitelist": [], "dictRaw": "华东能源集团有限公司 => 企", "autoDictTerms": [],
        "rules": rules, "offlineModelEnabled": false
    }))
    .unwrap();
    let out = tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(cmd_redact_batch(req))
        .unwrap();
    let out = serde_json::to_value(out).unwrap();
    (
        out["results"][0]["redactedText"].as_str().unwrap().to_string(),
        serde_json::from_value(out["globalMappings"].clone()).unwrap(),
    )
}

#[test]
fn key_exported_with_default_rules_is_found_for_the_returned_text() {
    let (redacted, mappings) = redact(SOURCE, RuleConfig::default());
    assert!(redacted.contains("〕能源集团有限公司"), "默认应保留后缀：{redacted}");
    assert_eq!(mappings.len(), 3, "{redacted}");

    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("导出");
    let batch = root.join("20261227_0900_合同");
    fs::create_dir_all(&batch).unwrap();
    let key = encrypt_wmap_with_meta(&mappings, "pass-2026", &["合同".into()], None).unwrap();
    fs::write(batch.join("【勿发AI】还原钥匙.wmap"), key).unwrap();

    // 原样返回，以及 AI 把后缀去掉的两种返回稿
    let bare = "〔企01〕与〔企02〕已签约。".to_string();
    for (text, total) in [(redacted, 3), (bare, 2)] {
        let found = find_matching_wmaps(None, "AI返回稿.txt", &text, &root);
        assert_eq!(found.len(), 1, "应自动找到还原钥匙：{text}");
        assert_eq!((found[0].matched_tokens, found[0].total_doc_tokens), (total, total), "{text}");
        assert!(found[0].is_strong_match);
    }
}

#[test]
fn key_index_keeps_no_suffix_text_and_records_the_right_mode() {
    let (_, mappings) = redact(SOURCE, RuleConfig::default());
    let key = encrypt_wmap_with_meta(&mappings, "pass-2026", &[], None).unwrap();
    let meta = inspect_wmap_meta(&key).unwrap().meta.unwrap();
    assert_eq!(meta.tokens.len(), 3, "{:?}", meta.tokens);
    // 钥匙的索引不加密，里面只能有编号，不能带出机构类型等文字
    assert!(meta.tokens.iter().all(|t| t.chars().count() == 3), "{:?}", meta.tokens);
    assert_ne!(meta.redaction_mode, Some(RedactionMode::Synthetic), "占位符模式不应被记成仿真替换");
}

#[test]
fn encrypted_history_with_default_rules_is_found_for_the_returned_text() {
    let (redacted, mappings) = redact(SOURCE, RuleConfig::default());
    let tmp = TempDir::new().unwrap();
    let path = tmp.path().join("history.enc");
    let now = 1_750_000_000_000u64;
    record_encrypted_history_at(&path, mappings, "剪贴板速脱", now).unwrap();
    let hit = match_encrypted_history_at(&path, &redacted, now + 1).expect("应匹配到历史映射");
    assert_eq!((hit.matched_tokens, hit.total_doc_tokens), (3, 3));
}
