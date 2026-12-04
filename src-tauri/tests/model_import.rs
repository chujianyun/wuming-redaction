use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use tempfile::TempDir;
use wuming_redaction_lib::domain::{InstallOrigin, VerificationStatus};
use wuming_redaction_lib::redactor::model_adapter::{
    compute_file_sha256, read_installed_metadata, scan_models_in_dir,
};
use wuming_redaction_lib::redactor::model_import::import_model_package_in_dir;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn build_zip(path: &Path, entries: &[(&str, &[u8])]) {
    let file = File::create(path).unwrap();
    let mut writer = ZipWriter::new(file);
    let opts = SimpleFileOptions::default();
    for (name, data) in entries {
        writer.start_file(*name, opts).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap();
}

#[test]
fn single_file_import_writes_metadata_grades_verification_and_protects_builtin() {
    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let src_dir = temp.path().join("incoming");
    fs::create_dir_all(&src_dir).unwrap();

    // 1. Valid .onnx imported without expected_sha256 -> UnverifiedCustom
    let onnx_src = src_dir.join("uie-nano-int8.onnx");
    fs::write(&onnx_src, b"onnx-binary-payload-v1").unwrap();
    let expected_hash = compute_file_sha256(&onnx_src).unwrap();

    let outcome = import_model_package_in_dir(&models_dir, "uie", &onnx_src, None).unwrap();
    assert_eq!(outcome.model_dir, models_dir.join("uie"));
    assert_eq!(
        outcome.primary_file_path,
        models_dir.join("uie").join("uie-nano-int8.onnx")
    );
    assert!(outcome.primary_file_path.exists());
    assert_eq!(outcome.metadata.model_id, "uie");
    assert_eq!(outcome.metadata.install_origin, InstallOrigin::ManualImport);
    assert_eq!(
        outcome.metadata.verification_status,
        VerificationStatus::UnverifiedCustom
    );
    assert_eq!(outcome.metadata.sha256.as_deref(), Some(expected_hash.as_str()));
    assert_eq!(outcome.metadata.primary_file, "uie-nano-int8.onnx");
    assert!(outcome.metadata.installed_at.ends_with('Z'));
    assert_eq!(outcome.metadata.source_url, None);

    // Persisted .installed.json matches and scan_models_in_dir recognizes it
    let disk_meta = read_installed_metadata(&outcome.model_dir).expect(".installed.json exists");
    assert_eq!(disk_meta, outcome.metadata);
    let scanned = scan_models_in_dir(&models_dir);
    let uie = scanned.iter().find(|m| m.id == "uie").unwrap();
    assert!(uie.installed);
    assert_eq!(uie.install_origin, Some(InstallOrigin::ManualImport));
    assert_eq!(
        uie.verification_status,
        Some(VerificationStatus::UnverifiedCustom)
    );

    // 2. Valid .gguf with matching official hash (case-insensitive) -> Verified
    let gguf_src = src_dir.join("aiguard.gguf");
    fs::write(&gguf_src, b"GGUF\x03\x00\x00\x00payload-bytes").unwrap();
    let gguf_hash = compute_file_sha256(&gguf_src).unwrap();

    let gguf_outcome = import_model_package_in_dir(
        &models_dir,
        "aiguard",
        &gguf_src,
        Some(&gguf_hash.to_uppercase()),
    )
    .unwrap();
    assert_eq!(
        gguf_outcome.metadata.verification_status,
        VerificationStatus::Verified
    );
    assert_eq!(gguf_outcome.metadata.primary_file, "aiguard.gguf");

    // 3. Builtin astrlink and invalid model_id must be rejected
    assert!(import_model_package_in_dir(&models_dir, "astrlink", &onnx_src, None).is_err());
    assert!(import_model_package_in_dir(&models_dir, "../escape", &onnx_src, None).is_err());
    assert!(import_model_package_in_dir(&models_dir, "", &onnx_src, None).is_err());
}

#[test]
fn rejects_empty_missing_and_invalid_format_files_without_polluting_dirs() {
    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let src_dir = temp.path().join("incoming");
    fs::create_dir_all(&src_dir).unwrap();

    // Missing file
    let missing = src_dir.join("does-not-exist.onnx");
    assert!(import_model_package_in_dir(&models_dir, "uie", &missing, None).is_err());

    // 0-byte file
    let empty_onnx = src_dir.join("empty.onnx");
    fs::write(&empty_onnx, b"").unwrap();
    assert!(import_model_package_in_dir(&models_dir, "uie", &empty_onnx, None).is_err());

    // Unsupported extension
    let txt_file = src_dir.join("notes.txt");
    fs::write(&txt_file, b"hello world").unwrap();
    assert!(import_model_package_in_dir(&models_dir, "uie", &txt_file, None).is_err());

    // Bad GGUF magic header
    let bad_gguf = src_dir.join("corrupt.gguf");
    fs::write(&bad_gguf, b"NOT_A_GGUF_HEADER").unwrap();
    let gguf_err = import_model_package_in_dir(&models_dir, "aiguard", &bad_gguf, None).unwrap_err();
    assert!(
        gguf_err.contains("GGUF"),
        "expected GGUF magic error, got: {gguf_err}"
    );

    // Bad ZIP magic header
    let bad_zip = src_dir.join("corrupt.zip");
    fs::write(&bad_zip, b"NOT_A_ZIP_ARCHIVE").unwrap();
    let zip_err = import_model_package_in_dir(&models_dir, "uie", &bad_zip, None).unwrap_err();
    assert!(
        zip_err.contains("ZIP") || zip_err.contains("PK"),
        "expected ZIP/PK magic error, got: {zip_err}"
    );

    // No target dir created and no leftover staging entries
    assert!(!models_dir.join("uie").exists());
    assert!(!models_dir.join("aiguard").exists());
    let staging = models_dir.join(".staging");
    if staging.exists() {
        assert_eq!(fs::read_dir(&staging).unwrap().count(), 0);
    }
}

#[test]
fn valid_zip_package_extracts_generates_metadata_and_rejects_weightless_zip() {
    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let src_dir = temp.path().join("incoming");
    fs::create_dir_all(&src_dir).unwrap();

    // 1. Valid zip with nested weight + auxiliary tokenizer file
    let valid_zip = src_dir.join("uie-package.zip");
    build_zip(
        &valid_zip,
        &[
            ("nested/model.onnx", b"valid-onnx-zip-weights"),
            ("nested/tokenizer.json", b"{\"vocab\":1024}"),
        ],
    );
    let zip_sha = compute_file_sha256(&valid_zip).unwrap();

    let outcome =
        import_model_package_in_dir(&models_dir, "uie", &valid_zip, Some(&zip_sha)).unwrap();
    assert_eq!(outcome.model_dir, models_dir.join("uie"));
    assert!(models_dir.join("uie/nested/model.onnx").exists());
    assert!(models_dir.join("uie/nested/tokenizer.json").exists());
    assert_eq!(outcome.metadata.install_origin, InstallOrigin::ManualImport);
    assert_eq!(
        outcome.metadata.verification_status,
        VerificationStatus::Verified
    );
    assert_eq!(outcome.metadata.primary_file, "nested/model.onnx");
    assert_eq!(outcome.metadata.sha256.as_deref(), Some(zip_sha.as_str()));

    let scanned = scan_models_in_dir(&models_dir);
    let uie = scanned.iter().find(|m| m.id == "uie").unwrap();
    assert!(uie.installed);
    assert_eq!(uie.install_origin, Some(InstallOrigin::ManualImport));
    assert_eq!(uie.verification_status, Some(VerificationStatus::Verified));

    // 2. Valid zip with unregistered hash -> UnverifiedCustom and allowed
    let custom_zip = src_dir.join("lfm25-custom.zip");
    build_zip(&custom_zip, &[("weights.bin", b"custom-bin-weights")]);
    let custom_outcome =
        import_model_package_in_dir(&models_dir, "lfm25", &custom_zip, Some(&"f".repeat(64)))
            .unwrap();
    assert_eq!(
        custom_outcome.metadata.verification_status,
        VerificationStatus::UnverifiedCustom
    );
    assert_eq!(custom_outcome.metadata.primary_file, "weights.bin");

    // 3. Zip without any non-empty valid model package file must be rejected with glossary-compliant text
    let weightless_zip = src_dir.join("no-weights.zip");
    build_zip(
        &weightless_zip,
        &[("README.txt", b"only docs"), ("empty.onnx", b"")],
    );
    let weightless_err =
        import_model_package_in_dir(&models_dir, "aiguard", &weightless_zip, None).unwrap_err();
    assert!(
        weightless_err.contains("模型包文件") && !weightless_err.contains("权重文件"),
        "expected glossary term 模型包文件 (not 权重文件), got: {weightless_err}"
    );
    assert!(!models_dir.join("aiguard").exists());
}

#[test]
fn zip_slip_and_absolute_path_entries_are_rejected_without_pollution() {
    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let src_dir = temp.path().join("incoming");
    fs::create_dir_all(&src_dir).unwrap();

    let cases = [
        ("parent_traversal.zip", "../evil.onnx"),
        ("nested_traversal.zip", "subdir/../../evil.onnx"),
        ("absolute_unix.zip", "/tmp/evil.onnx"),
        ("windows_traversal.zip", "..\\evil.onnx"),
    ];

    for (zip_name, malicious_entry) in cases {
        let zip_path = src_dir.join(zip_name);
        build_zip(
            &zip_path,
            &[
                ("model.onnx", b"legit-looking-payload"),
                (malicious_entry, b"pwned"),
            ],
        );

        let err = import_model_package_in_dir(&models_dir, "uie", &zip_path, None)
            .expect_err(&format!("must reject malicious zip {zip_name}"));
        assert!(
            err.contains("Zip Slip") || err.contains("路径") || err.contains("非法"),
            "unexpected error for {zip_name}: {err}"
        );
        assert!(
            !models_dir.join("uie").exists(),
            "target dir must not be polluted by {zip_name}"
        );
        assert!(
            !models_dir.join("evil.onnx").exists() && !temp.path().join("evil.onnx").exists(),
            "escaped file must not be written by {zip_name}"
        );
    }

    let staging = models_dir.join(".staging");
    if staging.exists() {
        assert_eq!(fs::read_dir(&staging).unwrap().count(), 0);
    }
}

#[test]
fn reimport_atomically_replaces_old_model_and_preserves_old_on_failure() {
    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let src_dir = temp.path().join("incoming");
    fs::create_dir_all(&src_dir).unwrap();

    // 1. Initial install (v1)
    let v1_src = src_dir.join("v1.onnx");
    fs::write(&v1_src, b"version-1-weights").unwrap();
    let v1_sha = compute_file_sha256(&v1_src).unwrap();

    let v1_outcome =
        import_model_package_in_dir(&models_dir, "uie", &v1_src, Some(&v1_sha)).unwrap();
    assert_eq!(
        v1_outcome.metadata.verification_status,
        VerificationStatus::Verified
    );

    // 2. Failed re-import attempts must leave v1 completely untouched
    let bad_zip = src_dir.join("evil-v2.zip");
    build_zip(&bad_zip, &[("../evil.onnx", b"bad"), ("v2.onnx", b"bad")]);
    assert!(import_model_package_in_dir(&models_dir, "uie", &bad_zip, None).is_err());

    let empty_v2 = src_dir.join("empty-v2.onnx");
    fs::write(&empty_v2, b"").unwrap();
    assert!(import_model_package_in_dir(&models_dir, "uie", &empty_v2, None).is_err());

    let weightless_v2 = src_dir.join("weightless-v2.zip");
    build_zip(&weightless_v2, &[("README.md", b"no weights")]);
    assert!(import_model_package_in_dir(&models_dir, "uie", &weightless_v2, None).is_err());

    // Verify v1 file and metadata are completely intact
    assert_eq!(
        fs::read(models_dir.join("uie/v1.onnx")).unwrap(),
        b"version-1-weights"
    );
    let preserved_meta = read_installed_metadata(&models_dir.join("uie")).unwrap();
    assert_eq!(preserved_meta, v1_outcome.metadata);

    // 3. Valid re-import (v2 zip) atomically replaces v1
    let v2_zip = src_dir.join("v2-package.zip");
    build_zip(&v2_zip, &[("v2/model.onnx", b"version-2-weights")]);
    let v2_sha = compute_file_sha256(&v2_zip).unwrap();

    let v2_outcome = import_model_package_in_dir(&models_dir, "uie", &v2_zip, None).unwrap();
    assert!(!models_dir.join("uie/v1.onnx").exists(), "old v1 file must be replaced");
    assert_eq!(
        fs::read(models_dir.join("uie/v2/model.onnx")).unwrap(),
        b"version-2-weights"
    );
    assert_eq!(v2_outcome.metadata.primary_file, "v2/model.onnx");
    assert_eq!(v2_outcome.metadata.sha256.as_deref(), Some(v2_sha.as_str()));
    assert_eq!(
        v2_outcome.metadata.verification_status,
        VerificationStatus::UnverifiedCustom
    );
    assert_eq!(
        read_installed_metadata(&models_dir.join("uie")).unwrap(),
        v2_outcome.metadata
    );

    // No leftover staging or backup directories
    let staging = models_dir.join(".staging");
    if staging.exists() {
        assert_eq!(fs::read_dir(&staging).unwrap().count(), 0);
    }
}
