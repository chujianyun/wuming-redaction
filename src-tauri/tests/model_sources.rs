use wuming_redaction_lib::redactor::model_adapter::{
    default_model_definitions, BUILTIN_MODEL_ID,
};
use wuming_redaction_lib::redactor::model_sources::{
    apply_download_manifest_to_catalog, builtin_model_download_manifest,
    builtin_model_download_spec, custom_convention_artifact_url, custom_manifest_url,
    effective_download_available, normalize_custom_source_base_url, parse_remote_manifest,
    resolve_download_plan, ModelDownloadSource, ModelDownloadSpec,
};

#[test]
fn builtin_manifest_covers_all_catalog_models_and_enforces_honest_urls() {
    let catalog = default_model_definitions();
    let manifest = builtin_model_download_manifest();

    assert_eq!(manifest.len(), catalog.len());

    for model in &catalog {
        let spec = builtin_model_download_spec(&model.id)
            .unwrap_or_else(|| panic!("missing download spec for catalog model {}", model.id));
        assert_eq!(spec.model_id, model.id);
        assert!(
            !spec.artifact_filename.is_empty(),
            "artifact_filename must not be empty for {}",
            model.id
        );
        assert_eq!(
            Some(spec.artifact_filename.as_str()),
            model.artifact_filename.as_deref()
        );

        if model.id == BUILTIN_MODEL_ID {
            assert!(!spec.download_available, "astrlink must not be downloadable");
            assert!(spec.sources.is_empty());
        } else if spec.download_available {
            assert!(
                !spec.sources.is_empty(),
                "download_available=true requires at least one verified source"
            );
            for src in &spec.sources {
                assert!(
                    src.url.starts_with("https://"),
                    "built-in source URL must use https: {}",
                    src.url
                );
            }
        } else {
            assert!(
                spec.sources.is_empty(),
                "download_available=false must not carry unverified URLs"
            );
        }
    }

    assert!(builtin_model_download_spec("nonexistent-model").is_none());
}

#[test]
fn custom_source_url_normalization_and_builders_validate_inputs() {
    assert_eq!(
        normalize_custom_source_base_url("  https://intranet.corp/wredaction-models///  ")
            .unwrap(),
        "https://intranet.corp/wredaction-models"
    );
    assert_eq!(
        normalize_custom_source_base_url("http://10.0.0.12:8080/models/").unwrap(),
        "http://10.0.0.12:8080/models"
    );

    // Reject empty, unsupported schemes, missing host
    assert!(normalize_custom_source_base_url("").is_err());
    assert!(normalize_custom_source_base_url("   ").is_err());
    assert!(normalize_custom_source_base_url("file:///etc/passwd").is_err());
    assert!(normalize_custom_source_base_url("ftp://intranet.corp/models").is_err());
    assert!(normalize_custom_source_base_url("intranet.corp/models").is_err());
    assert!(normalize_custom_source_base_url("https://").is_err());
    assert!(normalize_custom_source_base_url("http:///models").is_err());

    assert_eq!(
        custom_manifest_url("https://intranet.corp/wredaction-models/").unwrap(),
        "https://intranet.corp/wredaction-models/manifest.json"
    );

    assert_eq!(
        custom_convention_artifact_url(
            "https://intranet.corp/wredaction-models/",
            "uie",
            "uie-nano-int8.onnx"
        )
        .unwrap(),
        "https://intranet.corp/wredaction-models/uie/uie-nano-int8.onnx"
    );

    // Reject traversal in model_id or filename
    assert!(custom_convention_artifact_url("https://intranet.corp/m", "../etc", "a.onnx").is_err());
    assert!(
        custom_convention_artifact_url("https://intranet.corp/m", "uie", "../secret.onnx").is_err()
    );
    assert!(custom_convention_artifact_url("https://intranet.corp/m", "uie", "").is_err());
}

#[test]
fn resolve_download_plan_sorts_builtin_sources_by_priority_and_rejects_unavailable() {
    // 1. Multi-source built-in spec sorts by ascending priority (domestic primary -> fallback)
    let multi_source_spec = ModelDownloadSpec {
        model_id: "uie".into(),
        artifact_filename: "uie-nano-int8.onnx".into(),
        expected_bytes: Some(78_643_200),
        expected_sha256: Some("a".repeat(64)),
        sources: vec![
            ModelDownloadSource {
                name: "HF-Mirror 备用源".into(),
                url: "https://hf-mirror.com/example/uie-nano-int8.onnx".into(),
                priority: 2,
            },
            ModelDownloadSource {
                name: "ModelScope 国内主源".into(),
                url: "https://modelscope.cn/example/uie-nano-int8.onnx".into(),
                priority: 1,
            },
            ModelDownloadSource {
                name: "GitHub Release 兜底源".into(),
                url: "https://github.com/example/uie-nano-int8.onnx".into(),
                priority: 3,
            },
        ],
        download_available: true,
    };

    let plan = resolve_download_plan(&multi_source_spec, None, None).unwrap();
    assert_eq!(plan.model_id, "uie");
    assert_eq!(plan.artifact_filename, "uie-nano-int8.onnx");
    assert_eq!(plan.expected_bytes, Some(78_643_200));
    assert_eq!(plan.expected_sha256.as_deref(), Some("a".repeat(64).as_str()));
    let urls: Vec<&str> = plan.candidates.iter().map(|c| c.url.as_str()).collect();
    assert_eq!(
        urls,
        vec![
            "https://modelscope.cn/example/uie-nano-int8.onnx",
            "https://hf-mirror.com/example/uie-nano-int8.onnx",
            "https://github.com/example/uie-nano-int8.onnx",
        ]
    );

    // 2. Builtin baseline model (astrlink) is never downloadable, even with custom source
    let astrlink = builtin_model_download_spec("astrlink").unwrap();
    assert!(resolve_download_plan(&astrlink, None, None).is_err());
    assert!(
        resolve_download_plan(&astrlink, Some("https://intranet.corp/models"), None).is_err()
    );

    // 3. Model with download_available=false and no custom source is rejected honestly
    let uie_builtin = builtin_model_download_spec("uie").unwrap();
    assert!(!uie_builtin.download_available);
    assert!(resolve_download_plan(&uie_builtin, None, None).is_err());
    assert!(resolve_download_plan(&uie_builtin, Some("   "), None).is_err());
}

#[test]
fn resolve_download_plan_handles_custom_manifest_override_and_convention_fallback() {
    let uie = builtin_model_download_spec("uie").unwrap();
    let aiguard = builtin_model_download_spec("aiguard").unwrap();
    let lfm25 = builtin_model_download_spec("lfm25").unwrap();

    let manifest_json = r#"{
        "version": 1,
        "models": {
            "uie": {
                "url": "https://cdn.intranet.corp/assets/uie-custom.onnx",
                "sha256": "ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789",
                "bytes": 75000123,
                "filename": "uie-custom.onnx"
            },
            "aiguard": {
                "url": "packages/aiguard-q4.zip",
                "sha256": "1111111111111111111111111111111111111111111111111111111111111111",
                "bytes": 420000000
            }
        }
    }"#;
    let manifest = parse_remote_manifest(manifest_json).unwrap();

    // 1. Absolute URL override in manifest.json (even though built-in download_available=false)
    let uie_plan = resolve_download_plan(
        &uie,
        Some("https://intranet.corp/wredaction-models/"),
        Some(&manifest),
    )
    .unwrap();
    assert_eq!(uie_plan.artifact_filename, "uie-custom.onnx");
    assert_eq!(uie_plan.expected_bytes, Some(75_000_123));
    assert_eq!(
        uie_plan.expected_sha256.as_deref(),
        Some("abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789")
    );
    assert_eq!(uie_plan.candidates.len(), 1);
    assert_eq!(
        uie_plan.candidates[0].url,
        "https://cdn.intranet.corp/assets/uie-custom.onnx"
    );

    // 2. Relative URL in manifest.json resolves against normalized base URL and infers .zip filename
    let aiguard_plan = resolve_download_plan(
        &aiguard,
        Some("https://intranet.corp/wredaction-models/"),
        Some(&manifest),
    )
    .unwrap();
    assert_eq!(aiguard_plan.artifact_filename, "aiguard-q4.zip");
    assert_eq!(aiguard_plan.expected_bytes, Some(420_000_000));
    assert_eq!(
        aiguard_plan.candidates[0].url,
        "https://intranet.corp/wredaction-models/packages/aiguard-q4.zip"
    );

    // 3. Model absent from manifest.json falls back to <base>/<model_id>/<artifactFilename>
    let lfm_plan = resolve_download_plan(
        &lfm25,
        Some("https://intranet.corp/wredaction-models///"),
        Some(&manifest),
    )
    .unwrap();
    assert_eq!(lfm_plan.artifact_filename, "lfm25-encoder-350m.onnx");
    assert_eq!(lfm_plan.candidates.len(), 1);
    assert_eq!(
        lfm_plan.candidates[0].url,
        "https://intranet.corp/wredaction-models/lfm25/lfm25-encoder-350m.onnx"
    );

    // 4. Missing manifest.json (None) also falls back to convention URL
    let no_manifest_plan = resolve_download_plan(
        &uie,
        Some("https://intranet.corp/wredaction-models"),
        None,
    )
    .unwrap();
    assert_eq!(
        no_manifest_plan.candidates[0].url,
        "https://intranet.corp/wredaction-models/uie/uie-nano-int8.onnx"
    );
}

#[test]
fn resolve_download_plan_prefers_custom_source_before_builtin_fallbacks_and_deduplicates() {
    let spec = ModelDownloadSpec {
        model_id: "uie".into(),
        artifact_filename: "uie-nano-int8.onnx".into(),
        expected_bytes: Some(1024),
        expected_sha256: None,
        sources: vec![
            ModelDownloadSource {
                name: "Mirror B".into(),
                url: "https://mirror-b.example.com/uie/uie-nano-int8.onnx".into(),
                priority: 2,
            },
            ModelDownloadSource {
                name: "Mirror A".into(),
                url: "https://intranet.corp/models/uie/uie-nano-int8.onnx".into(),
                priority: 1,
            },
        ],
        download_available: true,
    };

    let plan = resolve_download_plan(&spec, Some("https://intranet.corp/models/"), None).unwrap();
    let urls: Vec<&str> = plan.candidates.iter().map(|c| c.url.as_str()).collect();
    assert_eq!(
        urls,
        vec![
            "https://intranet.corp/models/uie/uie-nano-int8.onnx",
            "https://mirror-b.example.com/uie/uie-nano-int8.onnx",
        ]
    );
    assert_eq!(plan.candidates[0].priority, 0);
}

#[test]
fn remote_manifest_rejects_malicious_urls_and_invalid_sha256_and_supports_filename_only_override() {
    let uie = builtin_model_download_spec("uie").unwrap();

    // 1. Filename-only entry (url omitted) uses convention path with overridden filename
    let filename_only = parse_remote_manifest(
        r#"{ "version": 1, "models": { "uie": { "filename": "uie-v2.onnx" } } }"#,
    )
    .unwrap();
    let plan = resolve_download_plan(
        &uie,
        Some("https://intranet.corp/models/"),
        Some(&filename_only),
    )
    .unwrap();
    assert_eq!(plan.artifact_filename, "uie-v2.onnx");
    assert_eq!(
        plan.candidates[0].url,
        "https://intranet.corp/models/uie/uie-v2.onnx"
    );

    // 2. Path traversal in relative url is rejected
    let traversal = parse_remote_manifest(
        r#"{ "version": 1, "models": { "uie": { "url": "../../etc/passwd" } } }"#,
    )
    .unwrap();
    assert!(resolve_download_plan(&uie, Some("https://intranet.corp/models"), Some(&traversal)).is_err());

    // 3. Non-http(s) url in manifest is rejected
    let file_scheme = parse_remote_manifest(
        r#"{ "version": 1, "models": { "uie": { "url": "file:///tmp/model.onnx" } } }"#,
    )
    .unwrap();
    assert!(resolve_download_plan(&uie, Some("https://intranet.corp/models"), Some(&file_scheme)).is_err());

    // 4. Malformed SHA-256 is rejected
    let bad_sha = parse_remote_manifest(
        r#"{ "version": 1, "models": { "uie": { "sha256": "not-a-valid-sha" } } }"#,
    )
    .unwrap();
    assert!(resolve_download_plan(&uie, Some("https://intranet.corp/models"), Some(&bad_sha)).is_err());
}

#[test]
fn custom_source_enables_download_available_for_non_builtin_catalog_models() {
    let astrlink_spec = builtin_model_download_spec("astrlink").unwrap();
    let uie_spec = builtin_model_download_spec("uie").unwrap();

    assert!(!effective_download_available(&astrlink_spec, None));
    assert!(!effective_download_available(
        &astrlink_spec,
        Some("https://intranet.corp/models")
    ));
    assert!(!effective_download_available(&uie_spec, None));
    assert!(!effective_download_available(&uie_spec, Some("not-a-url")));
    assert!(effective_download_available(
        &uie_spec,
        Some("https://intranet.corp/models/")
    ));

    let mut catalog = default_model_definitions();
    apply_download_manifest_to_catalog(&mut catalog, Some("https://intranet.corp/models/"));

    for model in &catalog {
        if model.id == BUILTIN_MODEL_ID {
            assert!(!model.download_available, "astrlink remains non-downloadable");
        } else {
            assert!(
                model.download_available,
                "custom source should enable download_available for {}",
                model.id
            );
        }
    }

    // Resetting custom source restores honest built-in availability
    apply_download_manifest_to_catalog(&mut catalog, None);
    for model in &catalog {
        assert!(!model.download_available);
    }
}

#[test]
fn resolve_download_plan_infers_filename_from_url_stripping_query_and_fragment() {
    let uie = builtin_model_download_spec("uie").unwrap();
    let aiguard = builtin_model_download_spec("aiguard").unwrap();
    let lfm25 = builtin_model_download_spec("lfm25").unwrap();

    let manifest = parse_remote_manifest(
        r#"{
            "version": 1,
            "models": {
                "aiguard": {
                    "url": "https://cdn.intranet.corp/packages/aiguard-bundle.zip?token=abc123#v2"
                },
                "uie": {
                    "url": "https://cdn.intranet.corp/api/download?model=uie"
                },
                "lfm25": {
                    "url": "https://cdn.intranet.corp/packages/lfm25-archive.zip",
                    "filename": "custom-name.zip"
                }
            }
        }"#,
    )
    .unwrap();

    // 1. Query/fragment stripped -> inferred as aiguard-bundle.zip
    let aiguard_plan = resolve_download_plan(
        &aiguard,
        Some("https://intranet.corp/models"),
        Some(&manifest),
    )
    .unwrap();
    assert_eq!(aiguard_plan.artifact_filename, "aiguard-bundle.zip");

    // 2. Non-model final path segment ("download") falls back to spec.artifact_filename
    let uie_plan = resolve_download_plan(
        &uie,
        Some("https://intranet.corp/models"),
        Some(&manifest),
    )
    .unwrap();
    assert_eq!(uie_plan.artifact_filename, "uie-nano-int8.onnx");

    // 3. Explicit filename takes precedence over URL segment
    let lfm_plan = resolve_download_plan(
        &lfm25,
        Some("https://intranet.corp/models"),
        Some(&manifest),
    )
    .unwrap();
    assert_eq!(lfm_plan.artifact_filename, "custom-name.zip");
}
