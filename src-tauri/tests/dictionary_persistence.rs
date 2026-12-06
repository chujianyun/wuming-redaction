use std::collections::HashSet;
use tempfile::tempdir;
use wuming_redaction_lib::domain::{DictionaryProfile, EntityCategory};
use wuming_redaction_lib::redactor::dictionary::{
    load_department_toml_from_path, parse_dict_dsl, DepartmentConfig,
};
use wuming_redaction_lib::settings::{
    load_dictionary_profile_from_path, save_dictionary_profile_to_path,
};

#[test]
fn missing_dictionary_file_returns_exists_false_and_atomic_save_roundtrips() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("dictionary.json");

    let initial = load_dictionary_profile_from_path(&path).expect("load missing");
    assert!(!initial.exists);
    assert_eq!(initial.version, 1);
    assert!(initial.dict_raw.is_empty());
    assert!(initial.whitelist.is_empty());

    let profile = DictionaryProfile {
        version: 1,
        dict_raw: "华东能源集团有限公司 | 华东能源 => 企\n李明华 => 人".to_string(),
        whitelist: vec!["国务院".to_string(), "国资委".to_string()],
    };
    save_dictionary_profile_to_path(&path, &profile).expect("save profile");

    // Verify no leftover atomic temp files exist in parent directory
    let entries: Vec<String> = std::fs::read_dir(dir.path())
        .expect("read dir")
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(entries, vec!["dictionary.json".to_string()]);

    let loaded = load_dictionary_profile_from_path(&path).expect("load saved");
    assert!(loaded.exists);
    assert_eq!(loaded.version, 1);
    assert_eq!(loaded.dict_raw, profile.dict_raw);
    assert_eq!(loaded.whitelist, profile.whitelist);
}

#[test]
fn empty_dictionary_profile_is_preserved_as_existing() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("dictionary.json");

    let empty_profile = DictionaryProfile {
        version: 1,
        dict_raw: String::new(),
        whitelist: Vec::new(),
    };
    save_dictionary_profile_to_path(&path, &empty_profile).expect("save empty profile");

    let loaded = load_dictionary_profile_from_path(&path).expect("load empty profile");
    assert!(loaded.exists, "user-cleared empty profile must remain exists=true");
    assert_eq!(loaded.version, 1);
    assert!(loaded.dict_raw.is_empty());
    assert!(loaded.whitelist.is_empty());
}

#[test]
fn corrupt_dictionary_file_falls_back_safely_and_recovers_on_next_save() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("dictionary.json");

    std::fs::write(&path, "{ invalid json truncated...").expect("write corrupt file");

    let fallback = load_dictionary_profile_from_path(&path).expect("corrupt fallback should not fail");
    assert!(!fallback.exists);
    assert!(fallback.dict_raw.is_empty());
    assert!(fallback.whitelist.is_empty());

    let recovered = DictionaryProfile {
        version: 1,
        dict_raw: "星河电力工程局 => 企".to_string(),
        whitelist: vec!["财政部".to_string()],
    };
    save_dictionary_profile_to_path(&path, &recovered).expect("overwrite corrupt file");

    let loaded = load_dictionary_profile_from_path(&path).expect("load recovered");
    assert!(loaded.exists);
    assert_eq!(loaded.dict_raw, recovered.dict_raw);
    assert_eq!(loaded.whitelist, recovered.whitelist);
}

#[test]
fn department_toml_export_import_roundtrip_and_invalid_toml_error() {
    let dir = tempdir().expect("tempdir");
    let toml_path = dir.path().join("处室共享词库.toml");

    let original_raw =
        "华东能源集团有限公司 | 华东能源 | 华东能源集团 => 企\n海湾二期风电项目 | 海湾二期 => 项\n李明华 => 人";
    let groups = parse_dict_dsl(original_raw, &HashSet::new());
    let exported_cfg = DepartmentConfig {
        version: 1,
        whitelist: vec!["国务院".to_string(), "国资委".to_string()],
        dictionary: groups.clone(),
    };
    let toml_text = exported_cfg.to_toml().expect("serialize toml");
    std::fs::write(&toml_path, toml_text.as_bytes()).expect("write toml");

    let imported = load_department_toml_from_path(&toml_path).expect("import toml");
    assert_eq!(imported.version, 1);
    assert_eq!(imported.whitelist, vec!["国务院".to_string(), "国资委".to_string()]);
    assert_eq!(imported.dictionary.len(), 3);
    assert_eq!(imported.dictionary[0].primary, "华东能源集团有限公司");
    assert_eq!(
        imported.dictionary[0].aliases,
        vec!["华东能源".to_string(), "华东能源集团".to_string()]
    );
    assert_eq!(imported.dictionary[0].category, EntityCategory::Org);
    assert_eq!(imported.dict_raw, original_raw);

    let bad_path = dir.path().join("broken.toml");
    std::fs::write(&bad_path, "version = \"not-a-number\"\n[[dictionary").expect("write bad toml");
    let err = load_department_toml_from_path(&bad_path).expect_err("broken toml should fail");
    assert!(err.contains("TOML") || err.contains("解析"));
}

#[test]
fn department_toml_handles_minimal_hand_authored_entries() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("minimal.toml");
    let toml_text = r#"
whitelist = [" 财政部 ", ""]

[[dictionary]]
primary = " 华南电网建设公司 "
category = "org"
"#;
    std::fs::write(&path, toml_text).expect("write minimal toml");

    let imported = load_department_toml_from_path(&path).expect("import minimal toml");
    assert_eq!(imported.version, 1);
    assert_eq!(imported.whitelist, vec!["财政部".to_string()]);
    assert_eq!(imported.dictionary.len(), 1);
    assert_eq!(imported.dictionary[0].primary, "华南电网建设公司");
    assert!(imported.dictionary[0].aliases.is_empty());
    assert_eq!(imported.dictionary[0].category, EntityCategory::Org);
    assert_eq!(imported.dict_raw, "华南电网建设公司 => 企");
}
