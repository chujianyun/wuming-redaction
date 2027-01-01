use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use uuid::Uuid;

use wuming_redaction_lib::domain::{CustomTag, RedactionProfile};
use wuming_redaction_lib::profiles::{
    import_profile_from_file_in_dirs, list_dict_backups_in_dirs, replace_profile_with_snapshot_in_dirs,
    restore_dict_backup_in_dirs, save_profile_in_dirs, DEFAULT_PROFILE_ID, DEFAULT_PROFILE_NAME,
};
use wuming_redaction_lib::redactor::dictionary::{
    load_department_toml_from_path, parse_department_toml, parse_dict_dsl, DepartmentConfig,
};

fn unique_temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "wuming_redaction_144_{}_{}",
        label,
        Uuid::new_v4()
    ));
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

#[test]
fn toml_export_and_import_roundtrips_custom_tags_and_custom_replacement() {
    let raw_dsl = "核心合同A => 合\n一州一策 | 州策 => 自=一县一策\n星辰科技 => 企";
    let groups = parse_dict_dsl(raw_dsl, &HashSet::new());
    let cfg = DepartmentConfig {
        version: 1,
        whitelist: vec!["白名单示例".to_string()],
        dictionary: groups,
        custom_tags: vec![
            CustomTag {
                code: "合".to_string(),
                label: "合同号".to_string(),
            },
            CustomTag {
                code: "标".to_string(),
                label: "招投标编号".to_string(),
            },
        ],
    };

    let toml_text = cfg.to_toml().expect("serialize DepartmentConfig to toml");
    assert!(
        toml_text.contains("[[custom_tags]]"),
        "exported toml should contain [[custom_tags]], got:\n{toml_text}"
    );
    assert!(toml_text.contains("合同号"));

    let imported = parse_department_toml(&toml_text).expect("parse exported toml");
    assert_eq!(imported.whitelist, vec!["白名单示例"]);
    assert_eq!(imported.custom_tags.len(), 2);
    assert_eq!(imported.custom_tags[0].code, "合");
    assert_eq!(imported.custom_tags[0].label, "合同号");
    assert_eq!(imported.custom_tags[1].code, "标");
    assert_eq!(imported.custom_tags[1].label, "招投标编号");

    let custom_repl_entry = imported
        .dictionary
        .iter()
        .find(|g| g.primary == "一州一策")
        .expect("custom replacement entry present");
    assert_eq!(
        custom_repl_entry.custom_replacement.as_deref(),
        Some("一县一策")
    );
    assert!(imported.dict_raw.contains("一州一策 | 州策 => 自=一县一策"));

    // Backward compatibility: legacy .toml without [[custom_tags]] still parses cleanly.
    let legacy_toml = r#"
version = 1
whitelist = ["公开单位"]

[[dictionary]]
primary = "旧版公司"
aliases = []
category = "org"
"#;
    let legacy = parse_department_toml(legacy_toml).expect("legacy toml parses");
    assert!(legacy.custom_tags.is_empty());
    assert_eq!(legacy.dictionary.len(), 1);
    assert_eq!(legacy.whitelist, vec!["公开单位"]);
}

#[test]
fn toml_and_json_imports_strip_windows_utf8_bom_and_explain_non_utf8_in_chinese() {
    let dir = unique_temp_dir("bom_encoding");

    // 1. UTF-8 BOM TOML
    let bom_toml_path = dir.join("win_bom.toml");
    let bom_toml = "\u{feff}version = 1\nwhitelist = [\"示例白名单\"]\n\n[[dictionary]]\nprimary = \"测试单位\"\naliases = []\ncategory = \"org\"\n";
    fs::write(&bom_toml_path, bom_toml.as_bytes()).unwrap();
    let parsed = load_department_toml_from_path(&bom_toml_path)
        .expect("TOML with Windows UTF-8 BOM should load cleanly");
    assert_eq!(parsed.dictionary.len(), 1);
    assert_eq!(parsed.dictionary[0].primary, "测试单位");

    // 2. Non-UTF-8 (GBK bytes) TOML should fail with friendly Chinese message
    let gbk_toml_path = dir.join("gbk.toml");
    fs::write(&gbk_toml_path, &[0xb2, 0xe2, 0xca, 0xd4, 0xff, 0xfe]).unwrap();
    let err = load_department_toml_from_path(&gbk_toml_path).unwrap_err();
    assert!(
        err.contains("UTF-8") && !err.contains("stream did not contain valid UTF-8"),
        "expected friendly Chinese encoding error, got: {err}"
    );

    // 3. UTF-8 BOM JSON profile import
    let bom_json_path = dir.join("win_bom_profile.json");
    let bom_json = "\u{feff}{\"version\":1,\"name\":\"BOM项目\",\"dictRaw\":\"甲公司 => 企\",\"whitelist\":[\"放行词\"]}";
    fs::write(&bom_json_path, bom_json.as_bytes()).unwrap();
    let imported_profile =
        import_profile_from_file_in_dirs(&dir, None, &bom_json_path, "0.3.95")
            .expect("JSON profile with UTF-8 BOM should import cleanly");
    assert_eq!(imported_profile.name, "BOM项目");
    assert_eq!(imported_profile.dict_raw, "甲公司 => 企");

    // 4. Non-UTF-8 JSON profile should fail with friendly Chinese message
    let gbk_json_path = dir.join("gbk_profile.json");
    fs::write(&gbk_json_path, &[0xc4, 0xe3, 0xba, 0xc3, 0xff]).unwrap();
    let json_err =
        import_profile_from_file_in_dirs(&dir, None, &gbk_json_path, "0.3.95").unwrap_err();
    assert!(
        json_err.contains("UTF-8") && !json_err.contains("stream did not contain valid UTF-8"),
        "expected friendly Chinese encoding error for json, got: {json_err}"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn replace_profile_creates_pre_restore_snapshot_and_can_roll_back() {
    let base = unique_temp_dir("replace_base");
    let mirror = unique_temp_dir("replace_mirror");

    let original = RedactionProfile {
        version: 1,
        id: DEFAULT_PROFILE_ID.to_string(),
        name: DEFAULT_PROFILE_NAME.to_string(),
        dict_raw: "原公司A => 企\n原秘密B => 敏".to_string(),
        whitelist: vec!["原白名单".to_string()],
        updated_at: String::new(),
    };
    save_profile_in_dirs(&base, Some(&mirror), &original, "0.3.95").unwrap();

    let replacement = RedactionProfile {
        version: 1,
        id: DEFAULT_PROFILE_ID.to_string(),
        name: DEFAULT_PROFILE_NAME.to_string(),
        dict_raw: "新恢复公司C => 企".to_string(),
        whitelist: vec!["新白名单".to_string()],
        updated_at: String::new(),
    };
    let saved = replace_profile_with_snapshot_in_dirs(&base, Some(&mirror), &replacement, "0.3.95")
        .expect("replace profile with pre-restore snapshot");
    assert_eq!(saved.dict_raw, "新恢复公司C => 企");
    assert_eq!(saved.whitelist, vec!["新白名单"]);

    let backups = list_dict_backups_in_dirs(&base, Some(&mirror)).unwrap();
    assert!(!backups.is_empty(), "pre-restore snapshot should be listed");
    assert_eq!(
        backups[0].reason, "pre-restore",
        "latest snapshot should be pre-restore, got: {:?}",
        backups
    );
    assert_eq!(backups[0].total_dict_entries, 2);
    assert_eq!(backups[0].total_whitelist_entries, 1);

    // Roll back to pre-restore snapshot and verify original entries return intact.
    let rolled = restore_dict_backup_in_dirs(&base, Some(&mirror), &backups[0].id, "0.3.95")
        .expect("restore pre-restore snapshot");
    assert_eq!(rolled.default_profile.dict_raw, "原公司A => 企\n原秘密B => 敏");
    assert_eq!(rolled.default_profile.whitelist, vec!["原白名单"]);

    let _ = fs::remove_dir_all(&base);
    let _ = fs::remove_dir_all(&mirror);
}
