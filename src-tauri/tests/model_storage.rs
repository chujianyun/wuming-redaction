use std::fs;
use tempfile::TempDir;
use wuming_redaction_lib::domain::{
    AppSettings, InstallOrigin, InstalledModelMetadata, ModelSelectMode, VerificationStatus,
};
use wuming_redaction_lib::redactor::model_adapter::{
    catalog_definitions_with_manifest, compute_file_sha256, default_model_definitions,
    scan_catalog_in_dir, scan_models_in_dir, uninstall_model_in_dir, write_installed_metadata,
};
use wuming_redaction_lib::redactor::model_import::import_model_package_with_catalog;
use wuming_redaction_lib::redactor::model_sources::{
    apply_manifest_specs_to_catalog, ModelDownloadSpec,
};
use wuming_redaction_lib::settings::{load_settings_from_path, save_settings_to_path};

#[test]
fn empty_model_dir_is_not_installed_and_astrlink_is_builtin() {
    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    fs::create_dir_all(models_dir.join("uie")).unwrap();
    // 0-byte weight file and unrelated text file should also not count as installed
    fs::create_dir_all(models_dir.join("aiguard")).unwrap();
    fs::write(models_dir.join("aiguard").join("empty.gguf"), b"").unwrap();
    fs::write(models_dir.join("aiguard").join("README.txt"), b"not a model").unwrap();

    let models = scan_models_in_dir(&models_dir);
    let uie = models.iter().find(|m| m.id == "uie").expect("uie in catalog");
    assert!(!uie.installed, "empty uie dir must not be marked installed");
    assert_eq!(uie.install_origin, None);
    assert_eq!(uie.verification_status, None);
    assert_eq!(uie.local_path, None);

    let aiguard = models
        .iter()
        .find(|m| m.id == "aiguard")
        .expect("aiguard in catalog");
    assert!(
        !aiguard.installed,
        "0-byte weight and non-weight files must not be marked installed"
    );

    let astrlink = models
        .iter()
        .find(|m| m.id == "astrlink")
        .expect("astrlink in catalog");
    assert!(astrlink.installed);
    assert_eq!(astrlink.install_origin, Some(InstallOrigin::Builtin));
    assert_eq!(
        astrlink.verification_status,
        Some(VerificationStatus::Builtin)
    );
}

#[test]
fn direct_copy_weight_files_are_detected_as_local_scan_with_hash_verification() {
    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");

    // 1. Copy a non-empty .onnx file into uie/ without .installed.json
    let uie_dir = models_dir.join("uie");
    fs::create_dir_all(&uie_dir).unwrap();
    let uie_weight = uie_dir.join("model.onnx");
    fs::write(&uie_weight, b"fake-onnx-payload-for-uie").unwrap();

    // 2. Copy a non-empty .gguf file into aiguard/ without .installed.json
    let ai_dir = models_dir.join("aiguard");
    fs::create_dir_all(&ai_dir).unwrap();
    let ai_weight = ai_dir.join("weights.gguf");
    fs::write(&ai_weight, b"GGUF-fake-payload").unwrap();

    // Without expected_sha256 -> UnverifiedCustom
    let scanned = scan_models_in_dir(&models_dir);
    let uie = scanned.iter().find(|m| m.id == "uie").unwrap();
    assert!(uie.installed);
    assert_eq!(uie.install_origin, Some(InstallOrigin::LocalScan));
    assert_eq!(
        uie.verification_status,
        Some(VerificationStatus::UnverifiedCustom)
    );
    assert_eq!(uie.local_path, Some(uie_dir.to_string_lossy().to_string()));

    let aiguard = scanned.iter().find(|m| m.id == "aiguard").unwrap();
    assert!(aiguard.installed);
    assert_eq!(aiguard.install_origin, Some(InstallOrigin::LocalScan));
    assert_eq!(
        aiguard.verification_status,
        Some(VerificationStatus::UnverifiedCustom)
    );

    // With matching expected_sha256 -> Verified
    let expected_hash = compute_file_sha256(&uie_weight).unwrap();
    // Known SHA-256 of "fake-onnx-payload-for-uie" is 64 lowercase hex chars
    assert_eq!(expected_hash.len(), 64);

    let mut custom_catalog = default_model_definitions();
    for m in &mut custom_catalog {
        if m.id == "uie" {
            m.expected_sha256 = Some(expected_hash.to_uppercase());
        } else if m.id == "aiguard" {
            m.expected_sha256 = Some("0".repeat(64));
        }
    }

    let verified_scan = scan_catalog_in_dir(&models_dir, custom_catalog);
    let uie_v = verified_scan.iter().find(|m| m.id == "uie").unwrap();
    assert_eq!(uie_v.install_origin, Some(InstallOrigin::LocalScan));
    assert_eq!(uie_v.verification_status, Some(VerificationStatus::Verified));

    let ai_v = verified_scan.iter().find(|m| m.id == "aiguard").unwrap();
    assert_eq!(ai_v.install_origin, Some(InstallOrigin::LocalScan));
    assert_eq!(
        ai_v.verification_status,
        Some(VerificationStatus::UnverifiedCustom)
    );
}

#[test]
fn installed_metadata_json_is_honored_only_when_valid_weight_exists() {
    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");

    // uie has both valid weight and .installed.json
    let uie_dir = models_dir.join("uie");
    fs::create_dir_all(&uie_dir).unwrap();
    fs::write(uie_dir.join("model.onnx"), b"valid-onnx-bytes").unwrap();
    write_installed_metadata(
        &uie_dir,
        &InstalledModelMetadata {
            model_id: "uie".into(),
            install_origin: InstallOrigin::Downloaded,
            verification_status: VerificationStatus::Verified,
            sha256: Some("abc123".into()),
            primary_file: "model.onnx".into(),
            installed_at: "2026-12-04T15:30:00Z".into(),
            source_url: Some("https://mirror.example.com/uie.onnx".into()),
        },
    )
    .unwrap();

    // lfm25 has .installed.json but NO weight file -> must NOT be installed
    let lfm_dir = models_dir.join("lfm25");
    write_installed_metadata(
        &lfm_dir,
        &InstalledModelMetadata {
            model_id: "lfm25".into(),
            install_origin: InstallOrigin::ManualImport,
            verification_status: VerificationStatus::UnverifiedCustom,
            sha256: None,
            primary_file: "model.onnx".into(),
            installed_at: "2026-12-04T15:31:00Z".into(),
            source_url: None,
        },
    )
    .unwrap();

    let scanned = scan_models_in_dir(&models_dir);
    let uie = scanned.iter().find(|m| m.id == "uie").unwrap();
    assert!(uie.installed);
    assert_eq!(uie.install_origin, Some(InstallOrigin::Downloaded));
    assert_eq!(uie.verification_status, Some(VerificationStatus::Verified));
    assert_eq!(uie.installed_at.as_deref(), Some("2026-12-04T15:30:00Z"));

    let lfm = scanned.iter().find(|m| m.id == "lfm25").unwrap();
    assert!(!lfm.installed);
    assert_eq!(lfm.install_origin, None);
    assert_eq!(lfm.verification_status, None);
    assert_eq!(lfm.installed_at, None);
}

#[test]
fn uninstall_model_removes_dir_and_part_file_and_protects_astrlink() {
    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");

    let uie_dir = models_dir.join("uie");
    fs::create_dir_all(uie_dir.join("nested")).unwrap();
    fs::write(uie_dir.join("nested").join("model.onnx"), b"weights").unwrap();
    let downloads_dir = models_dir.join(".downloads");
    fs::create_dir_all(&downloads_dir).unwrap();
    let part_file = downloads_dir.join("uie.part");
    fs::write(&part_file, b"partial-download").unwrap();
    let multi_part_dir = downloads_dir.join("uie");
    fs::create_dir_all(&multi_part_dir).unwrap();
    fs::write(multi_part_dir.join("model.int8.onnx.part"), b"partial-multi").unwrap();

    // Uninstalling astrlink must fail
    let astr_err = uninstall_model_in_dir(&models_dir, "astrlink");
    assert!(astr_err.is_err(), "astrlink must not be uninstallable");

    // Path traversal must fail
    assert!(uninstall_model_in_dir(&models_dir, "../outside").is_err());
    assert!(uninstall_model_in_dir(&models_dir, "").is_err());

    // Uninstalling uie succeeds and deletes directory, .part file, and multi-file download cache dir
    uninstall_model_in_dir(&models_dir, "uie").unwrap();
    assert!(!uie_dir.exists(), "uie directory must be deleted");
    assert!(!part_file.exists(), "uie.part must be deleted");
    assert!(
        !multi_part_dir.exists(),
        ".downloads/uie directory must be deleted"
    );

    // Scanning afterward reports uie as not installed
    let scanned = scan_models_in_dir(&models_dir);
    let uie = scanned.iter().find(|m| m.id == "uie").unwrap();
    assert!(!uie.installed);
}

#[test]
fn settings_round_trip_with_defaults_atomic_write_and_json_contract() {
    let temp = TempDir::new().unwrap();
    let settings_path = temp.path().join(".wredaction").join("settings.json");

    // Missing file yields defaults
    let defaults = load_settings_from_path(&settings_path).unwrap();
    assert_eq!(defaults, AppSettings::default());
    assert_eq!(defaults.version, 1);
    assert!(!defaults.strict_offline_mode);
    assert_eq!(defaults.custom_model_source_url, None);
    assert!(defaults.offline_model_enabled);
    assert_eq!(defaults.model_select_mode, ModelSelectMode::Single);
    assert_eq!(defaults.enabled_model_ids, vec!["astrlink".to_string()]);

    // Save custom settings and read back
    let updated = AppSettings {
        version: 1,
        strict_offline_mode: true,
        custom_model_source_url: Some("https://intranet.example.local/models".into()),
        offline_model_enabled: false,
        model_select_mode: ModelSelectMode::Multi,
        enabled_model_ids: vec!["astrlink".into(), "uie".into()],
        ..AppSettings::default()
    };
    save_settings_to_path(&settings_path, &updated).unwrap();

    // Verify JSON field names match Spec 4.1
    let raw = fs::read_to_string(&settings_path).unwrap();
    let json: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(json["version"], 1);
    assert_eq!(json["strictOfflineMode"], true);
    assert_eq!(
        json["customModelSourceUrl"],
        "https://intranet.example.local/models"
    );
    assert_eq!(json["offlineModelEnabled"], false);
    assert_eq!(json["modelSelectMode"], "multi");
    assert_eq!(json["enabledModelIds"], serde_json::json!(["astrlink", "uie"]));

    // No leftover temp files in parent dir
    let entries: Vec<String> = fs::read_dir(settings_path.parent().unwrap())
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(entries, vec!["settings.json".to_string()]);

    let loaded = load_settings_from_path(&settings_path).unwrap();
    assert_eq!(loaded, updated);
}

#[test]
fn manifest_expected_sha256_reaches_both_local_scan_and_manual_import() {
    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let incoming_dir = temp.path().join("incoming");
    fs::create_dir_all(&incoming_dir).unwrap();

    // 1. Place a local-scan file in models/uie/
    let uie_dir = models_dir.join("uie");
    fs::create_dir_all(&uie_dir).unwrap();
    let uie_file = uie_dir.join("uie-nano-int8.onnx");
    fs::write(&uie_file, b"official-uie-payload").unwrap();
    let uie_sha = compute_file_sha256(&uie_file).unwrap();

    // 2. Prepare a manual-import file for aiguard
    let aiguard_src = incoming_dir.join("aiguard.gguf");
    fs::write(&aiguard_src, b"GGUF\x03\x00\x00\x00official-aiguard-payload").unwrap();
    let aiguard_sha = compute_file_sha256(&aiguard_src).unwrap();

    // Simulate official manifest specs declaring expected_sha256 for uie & aiguard
    let specs = vec![
        ModelDownloadSpec {
            model_id: "uie".into(),
            artifact_filename: "uie-nano-int8.onnx".into(),
            expected_bytes: Some(20),
            expected_sha256: Some(uie_sha),
            sources: Vec::new(),
            files: Vec::new(),
            download_available: false,
        },
        ModelDownloadSpec {
            model_id: "aiguard".into(),
            artifact_filename: "aiguard.gguf".into(),
            expected_bytes: Some(32),
            expected_sha256: Some(aiguard_sha),
            sources: Vec::new(),
            files: Vec::new(),
            download_available: false,
        },
    ];

    let mut defs = default_model_definitions();
    apply_manifest_specs_to_catalog(&mut defs, &specs, None);

    // Local scan with manifest-enriched definitions must mark uie as Verified
    let scanned = scan_catalog_in_dir(&models_dir, defs.clone());
    let uie = scanned.iter().find(|m| m.id == "uie").unwrap();
    assert!(uie.installed);
    assert_eq!(uie.install_origin, Some(InstallOrigin::LocalScan));
    assert_eq!(uie.verification_status, Some(VerificationStatus::Verified));

    // Manual import with manifest-enriched definitions must mark aiguard as Verified
    let imported =
        import_model_package_with_catalog(&models_dir, "aiguard", &aiguard_src, &defs).unwrap();
    assert_eq!(
        imported.metadata.verification_status,
        VerificationStatus::Verified
    );

    // Also verify catalog_definitions_with_manifest applies custom_source_url cleanly
    let enriched = catalog_definitions_with_manifest(Some("https://intranet.corp/models"));
    let uie_def = enriched.iter().find(|m| m.id == "uie").unwrap();
    assert!(uie_def.download_available);
}
