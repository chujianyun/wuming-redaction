use std::collections::HashSet;
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use tempfile::tempdir;
use wuming_redaction_lib::domain::{AppSettings, DictionaryProfile, EntityCategory, RedactionProfile};
use wuming_redaction_lib::profiles::{
    bootstrap_profiles_in_dirs, create_backup_snapshot_in_dirs, list_dict_backups_in_dirs,
    restore_dict_backup_in_dirs, save_profile_in_dirs, BACKUPS_SUBDIR, DEFAULT_PROFILE_ID,
    DEFAULT_PROFILE_NAME, MAX_ROLLING_BACKUPS,
};
use wuming_redaction_lib::redactor::dictionary::{
    load_department_toml_from_path, parse_dict_dsl, DepartmentConfig,
};
use wuming_redaction_lib::redactor::model_adapter::resolve_app_data_dir_with;
use wuming_redaction_lib::settings::{
    atomic_write_bytes_with_retry, load_dictionary_profile_from_path, load_settings_resilient,
    save_dictionary_profile_to_path, save_settings_in_dirs,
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
fn corrupt_dictionary_file_is_quarantined_and_returns_error_instead_of_silent_missing() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("dictionary.json");
    let broken = "{ invalid json truncated...";
    std::fs::write(&path, broken).expect("write corrupt file");

    let err = load_dictionary_profile_from_path(&path)
        .expect_err("corrupt dictionary.json must NOT silently return exists=false");
    assert!(
        err.contains("备份") || err.contains("损坏") || err.contains("异常"),
        "unexpected corrupt error message: {err}"
    );

    let bak_files: Vec<PathBuf> = std::fs::read_dir(dir.path())
        .expect("read dir")
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.contains(".corrupt.") && n.ends_with(".bak"))
        })
        .collect();
    assert_eq!(bak_files.len(), 1, "corrupt file must be quarantined as .corrupt.<ts>.bak");
    assert_eq!(
        std::fs::read_to_string(&bak_files[0]).expect("read quarantined backup"),
        broken
    );
}

#[test]
fn corrupt_default_profile_without_backup_enters_protection_and_quarantines() {
    let base = tempdir().expect("base dir");
    let mirror = tempdir().expect("mirror dir");
    let profiles_dir = base.path().join("profiles");
    std::fs::create_dir_all(&profiles_dir).expect("mkdir profiles");
    let corrupt_payload = "{\"id\":\"default\",\"dictRaw\":\"浙江控股 => 企\", TRUNCATED";
    std::fs::write(profiles_dir.join("default.json"), corrupt_payload).expect("write corrupt");

    let report = bootstrap_profiles_in_dirs(base.path(), Some(mirror.path()), "0.3.61")
        .expect("bootstrap should return structured report");
    assert!(
        report.storage_error.is_some(),
        "corrupt default.json with no backup must report storage_error protection lock"
    );
    assert!(!report.default_exists_on_disk);
    let quarantined = std::fs::read_dir(&profiles_dir)
        .expect("read profiles dir")
        .filter_map(|e| e.ok().map(|x| x.path()))
        .find(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("default.json.corrupt.") && n.ends_with(".bak"))
        })
        .expect("must quarantine default.json into .corrupt.<ts>.bak");
    assert_eq!(std::fs::read_to_string(quarantined).unwrap(), corrupt_payload);
}

#[test]
fn missing_or_corrupt_primary_profile_auto_recovers_from_mirror_dir() {
    let base = tempdir().expect("base dir");
    let mirror = tempdir().expect("mirror dir");

    let saved = save_profile_in_dirs(
        base.path(),
        Some(mirror.path()),
        &RedactionProfile {
            version: 1,
            id: DEFAULT_PROFILE_ID.to_string(),
            name: DEFAULT_PROFILE_NAME.to_string(),
            dict_raw: "浙江能源控股集团 => 企\n陈志明 => 人".to_string(),
            whitelist: vec!["国务院".to_string(), "人民银行".to_string()],
            updated_at: String::new(),
        },
        "0.3.60",
    )
    .expect("save profile with mirror");
    assert!(saved.dict_raw.contains("浙江能源控股集团"));

    // Simulate primary loss / corruption on Windows upgrade
    std::fs::remove_file(base.path().join("profiles").join("default.json")).unwrap();
    std::fs::write(base.path().join("dictionary.json"), "{corrupt").unwrap();

    let report = bootstrap_profiles_in_dirs(base.path(), Some(mirror.path()), "0.3.61")
        .expect("bootstrap recovery");
    assert_eq!(report.recovered_from.as_deref(), Some("mirror"));
    assert!(report.recovery_notice.is_some());
    assert!(report.storage_error.is_none());
    assert!(report.default_exists_on_disk);
    assert!(report.default_profile.dict_raw.contains("浙江能源控股集团"));
    assert!(report.default_profile.dict_raw.contains("陈志明"));
    assert_eq!(
        report.default_profile.whitelist,
        vec!["国务院".to_string(), "人民银行".to_string()]
    );
    // Primary file must be healed back onto disk
    assert!(base.path().join("profiles").join("default.json").exists());
}

#[test]
fn missing_primary_and_mirror_auto_recovers_from_rolling_backup_and_supports_manual_restore() {
    let base = tempdir().expect("base dir");
    let mirror = tempdir().expect("mirror dir");

    save_profile_in_dirs(
        base.path(),
        Some(mirror.path()),
        &RedactionProfile {
            version: 1,
            id: DEFAULT_PROFILE_ID.to_string(),
            name: DEFAULT_PROFILE_NAME.to_string(),
            dict_raw: "滨海新区管委会 => 企\n林建国 => 人".to_string(),
            whitelist: vec!["财政部".to_string()],
            updated_at: String::new(),
        },
        "0.3.60",
    )
    .expect("save v1");

    let snap = create_backup_snapshot_in_dirs(base.path(), Some(mirror.path()), "pre-upgrade", "0.3.60")
        .expect("create pre-upgrade snapshot")
        .expect("snapshot created");
    assert!(snap.file_name.starts_with("pre-upgrade-v0.3.60"));

    // Wipe primary profiles + legacy + mirror profiles (keeping backups/)
    let _ = std::fs::remove_dir_all(base.path().join("profiles"));
    let _ = std::fs::remove_file(base.path().join("dictionary.json"));
    let _ = std::fs::remove_dir_all(mirror.path().join("profiles"));
    let _ = std::fs::remove_file(mirror.path().join("dictionary.json"));

    let report = bootstrap_profiles_in_dirs(base.path(), Some(mirror.path()), "0.3.61")
        .expect("recover from backup");
    assert_eq!(report.recovered_from.as_deref(), Some("backup"));
    assert!(report.default_profile.dict_raw.contains("滨海新区管委会"));

    // Overwrite dictionary with newer edit, then restore earlier pre-upgrade snapshot explicitly
    save_profile_in_dirs(
        base.path(),
        Some(mirror.path()),
        &RedactionProfile {
            version: 1,
            id: DEFAULT_PROFILE_ID.to_string(),
            name: DEFAULT_PROFILE_NAME.to_string(),
            dict_raw: "临时词 => 词".to_string(),
            whitelist: vec![],
            updated_at: String::new(),
        },
        "0.3.61",
    )
    .expect("overwrite");

    let backups = list_dict_backups_in_dirs(base.path(), Some(mirror.path())).expect("list backups");
    assert!(backups.iter().any(|b| b.id == snap.id));

    let restored = restore_dict_backup_in_dirs(base.path(), Some(mirror.path()), &snap.id, "0.3.61")
        .expect("restore snapshot");
    assert!(restored.default_profile.dict_raw.contains("滨海新区管委会"));
    assert!(!restored.default_profile.dict_raw.contains("临时词"));
}

#[test]
fn version_upgrade_auto_snapshots_and_caps_rolling_backups_at_ten() {
    let base = tempdir().expect("base dir");
    let mirror = tempdir().expect("mirror dir");

    std::fs::write(base.path().join(".app_version"), "0.3.59").expect("write old version marker");
    save_profile_in_dirs(
        base.path(),
        Some(mirror.path()),
        &RedactionProfile {
            version: 1,
            id: DEFAULT_PROFILE_ID.to_string(),
            name: DEFAULT_PROFILE_NAME.to_string(),
            dict_raw: "华能发电集团 => 企".to_string(),
            whitelist: vec!["国务院".to_string()],
            updated_at: String::new(),
        },
        "0.3.59",
    )
    .expect("save profile");

    let _ = bootstrap_profiles_in_dirs(base.path(), Some(mirror.path()), "0.3.61")
        .expect("bootstrap on version change");

    let backups = list_dict_backups_in_dirs(base.path(), Some(mirror.path())).expect("list");
    assert!(
        backups
            .iter()
            .any(|b| b.file_name.starts_with("pre-upgrade-v0.3.59")),
        "version change must automatically create pre-upgrade-v0.3.59 snapshot, got: {backups:?}"
    );

    // Create 15 additional snapshots and confirm rolling retention caps at MAX_ROLLING_BACKUPS (10)
    for idx in 0..15 {
        create_backup_snapshot_in_dirs(
            base.path(),
            Some(mirror.path()),
            &format!("auto-{idx}"),
            "0.3.61",
        )
        .expect("create rolling backup");
    }
    let backup_files: Vec<_> = std::fs::read_dir(base.path().join(BACKUPS_SUBDIR))
        .expect("read backups dir")
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("json"))
        .collect();
    assert!(
        backup_files.len() <= MAX_ROLLING_BACKUPS,
        "rolling backups must be capped at {MAX_ROLLING_BACKUPS}, got {}",
        backup_files.len()
    );
}

#[test]
fn atomic_write_retries_transient_lock_errors_and_leaves_no_tmp_files() {
    let dir = tempdir().expect("tempdir");
    let target = dir.path().join("default.json");
    let attempts = AtomicUsize::new(0);

    atomic_write_bytes_with_retry(&target, b"{\"ok\":true}", ".profile", |tmp, dst| {
        let n = attempts.fetch_add(1, Ordering::SeqCst);
        if n < 3 {
            Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "simulated Windows AV sharing violation",
            ))
        } else {
            std::fs::rename(tmp, dst)
        }
    })
    .expect("must succeed after transient lock retries");

    assert_eq!(attempts.load(Ordering::SeqCst), 4);
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "{\"ok\":true}");
    let has_tmp = std::fs::read_dir(dir.path())
        .unwrap()
        .filter_map(|e| e.ok())
        .any(|e| e.file_name().to_string_lossy().ends_with(".tmp"));
    assert!(!has_tmp, "must not leave .tmp files");
}

#[test]
fn save_default_profile_does_not_silently_swallow_legacy_dictionary_sync_error() {
    let base = tempdir().expect("base dir");
    let mirror = tempdir().expect("mirror dir");
    // Block legacy dictionary.json by creating a directory at that path
    std::fs::create_dir_all(base.path().join("dictionary.json")).expect("create blocking dir");

    let err = save_profile_in_dirs(
        base.path(),
        Some(mirror.path()),
        &RedactionProfile {
            version: 1,
            id: DEFAULT_PROFILE_ID.to_string(),
            name: DEFAULT_PROFILE_NAME.to_string(),
            dict_raw: "测试公司 => 企".to_string(),
            whitelist: vec![],
            updated_at: String::new(),
        },
        "0.3.61",
    )
    .expect_err("legacy dictionary.json write error must NOT be silently swallowed");
    assert!(
        err.contains("dictionary") || err.contains("同步") || err.contains("替换") || err.contains("词库"),
        "unexpected error: {err}"
    );
}

#[test]
fn resolve_app_data_dir_never_falls_back_to_relative_dot() {
    let data_dir = PathBuf::from("/mock/appdata/roaming");
    let resolved = resolve_app_data_dir_with(None, Some(data_dir.clone()), None, None);
    assert_eq!(resolved, data_dir.join("wuming-redaction"));
    assert!(resolved.is_absolute());

    let fallback = resolve_app_data_dir_with(None, None, None, None);
    assert!(
        fallback.is_absolute() && fallback != PathBuf::from(".wredaction"),
        "must never fall back to relative .wredaction, got: {fallback:?}"
    );
}

#[test]
fn corrupt_settings_json_quarantines_and_recovers_active_profile_from_mirror() {
    let base = tempdir().expect("base dir");
    let mirror = tempdir().expect("mirror dir");

    let mut settings = AppSettings::default();
    settings.active_profile_id = "p_project_alpha".to_string();
    settings.onboarding_completed = true;
    save_settings_in_dirs(base.path(), Some(mirror.path()), &settings)
        .expect("save settings with mirror");

    // Corrupt primary settings.json
    std::fs::write(base.path().join("settings.json"), "{broken json").expect("corrupt settings");

    let (loaded, notice) = load_settings_resilient(base.path(), Some(mirror.path()))
        .expect("resilient settings load");
    assert_eq!(loaded.active_profile_id, "p_project_alpha");
    assert!(loaded.onboarding_completed);
    assert!(notice.is_some());

    let has_corrupt_bak = std::fs::read_dir(base.path())
        .unwrap()
        .filter_map(|e| e.ok())
        .any(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            name.starts_with("settings.json.corrupt.") && name.ends_with(".bak")
        });
    assert!(has_corrupt_bak, "corrupt settings.json must be quarantined");
}

#[test]
fn department_toml_export_import_roundtrip_and_invalid_toml_error() {
    let dir = tempdir().expect("tempdir");
    let toml_path = dir.path().join("共用词库.toml");

    let original_raw =
        "华东能源集团有限公司 | 华东能源 | 华东能源集团 => 企\n海湾二期风电项目 | 海湾二期 => 项\n李明华 => 人";
    let groups = parse_dict_dsl(original_raw, &HashSet::new());
    let exported_cfg = DepartmentConfig {
        version: 1,
        whitelist: vec!["国务院".to_string(), "国资委".to_string()],
        dictionary: groups.clone(),
        custom_tags: Vec::new(),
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
