use crate::domain::OfflineModelInfo;
use crate::redactor::model_adapter::{validate_model_id, BUILTIN_MODEL_ID};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadSource {
    pub name: String,
    pub url: String,
    pub priority: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadSpec {
    pub model_id: String,
    pub artifact_filename: String,
    pub expected_bytes: Option<u64>,
    pub expected_sha256: Option<String>,
    pub sources: Vec<ModelDownloadSource>,
    pub download_available: bool,
}

/// Built-in model download manifest.
///
/// Follows the "honest reachable URL" principle strictly:
/// - `astrlink` is the built-in baseline model and does not require downloading.
/// - Catalog entries without a verified, stable single-file public weight direct link
///   honestly declare `download_available: false` and `sources: vec![]` rather than
///   shipping unverified or 404 URLs. Users can install them via manual import or by
///   configuring a custom/intranet model source URL.
pub fn builtin_model_download_manifest() -> Vec<ModelDownloadSpec> {
    vec![
        ModelDownloadSpec {
            model_id: BUILTIN_MODEL_ID.into(),
            artifact_filename: "astrlink-guard-int8.onnx".into(),
            expected_bytes: None,
            expected_sha256: None,
            sources: Vec::new(),
            download_available: false,
        },
        ModelDownloadSpec {
            model_id: "uie".into(),
            artifact_filename: "uie-nano-int8.onnx".into(),
            expected_bytes: None,
            expected_sha256: None,
            sources: Vec::new(),
            download_available: false,
        },
        ModelDownloadSpec {
            model_id: "aiguard".into(),
            artifact_filename: "aiguard-0.6b-pii-q4.gguf".into(),
            expected_bytes: None,
            expected_sha256: None,
            sources: Vec::new(),
            download_available: false,
        },
        ModelDownloadSpec {
            model_id: "lfm25".into(),
            artifact_filename: "lfm25-encoder-350m.onnx".into(),
            expected_bytes: None,
            expected_sha256: None,
            sources: Vec::new(),
            download_available: false,
        },
    ]
}

pub fn builtin_model_download_spec(model_id: &str) -> Option<ModelDownloadSpec> {
    builtin_model_download_manifest()
        .into_iter()
        .find(|spec| spec.model_id == model_id)
}

pub fn normalize_custom_source_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("自定义下载源地址不能为空".into());
    }

    let lower = trimmed.to_ascii_lowercase();
    let rest = if lower.starts_with("https://") {
        &trimmed[8..]
    } else if lower.starts_with("http://") {
        &trimmed[7..]
    } else {
        return Err("自定义下载源地址必须以 http:// 或 https:// 开头".into());
    };

    let host_part = rest.split('/').next().unwrap_or("");
    if host_part.is_empty() {
        return Err("自定义下载源地址缺少有效主机名".into());
    }

    Ok(trimmed.trim_end_matches('/').to_string())
}

fn validate_artifact_filename(filename: &str) -> Result<&str, String> {
    let trimmed = filename.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err(format!("无效的模型文件名: {filename}"));
    }
    Ok(trimmed)
}

pub fn custom_manifest_url(base_url: &str) -> Result<String, String> {
    let normalized = normalize_custom_source_base_url(base_url)?;
    Ok(format!("{normalized}/manifest.json"))
}

pub fn custom_convention_artifact_url(
    base_url: &str,
    model_id: &str,
    artifact_filename: &str,
) -> Result<String, String> {
    let normalized = normalize_custom_source_base_url(base_url)?;
    validate_model_id(model_id)?;
    let filename = validate_artifact_filename(artifact_filename)?;
    Ok(format!("{normalized}/{model_id}/{filename}"))
}

fn default_manifest_version() -> u32 {
    1
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteManifestModelEntry {
    pub url: Option<String>,
    pub sha256: Option<String>,
    pub bytes: Option<u64>,
    pub filename: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteModelManifest {
    #[serde(default = "default_manifest_version")]
    pub version: u32,
    #[serde(default)]
    pub models: HashMap<String, RemoteManifestModelEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedDownloadPlan {
    pub model_id: String,
    pub artifact_filename: String,
    pub expected_bytes: Option<u64>,
    pub expected_sha256: Option<String>,
    pub candidates: Vec<ModelDownloadSource>,
}

pub fn parse_remote_manifest(raw_json: &str) -> Result<RemoteModelManifest, String> {
    serde_json::from_str::<RemoteModelManifest>(raw_json)
        .map_err(|e| format!("解析远端 manifest.json 失败: {e}"))
}

fn normalize_optional_sha256(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if val.len() != 64 || !val.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("无效的 SHA-256 校验值: {val}"));
    }
    Ok(Some(val.to_ascii_lowercase()))
}

fn resolve_manifest_entry_url(normalized_base: &str, raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("manifest.json 中的下载地址不能为空".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        // Validate host presence using base normalizer rules without stripping query/path meaning.
        let rest = if lower.starts_with("https://") {
            &trimmed[8..]
        } else {
            &trimmed[7..]
        };
        if rest.split('/').next().unwrap_or("").is_empty() {
            return Err(format!("manifest.json 中的下载地址缺少有效主机名: {trimmed}"));
        }
        return Ok(trimmed.to_string());
    }
    if trimmed.contains("://") {
        return Err(format!("manifest.json 中的下载地址协议不受支持: {trimmed}"));
    }
    let rel = trimmed.trim_start_matches('/');
    if rel.is_empty()
        || rel.contains('\\')
        || rel.split('/').any(|seg| seg == "..")
    {
        return Err(format!("manifest.json 中的相对路径不合法: {trimmed}"));
    }
    Ok(format!("{normalized_base}/{rel}"))
}

fn infer_filename_from_url(url: &str) -> Option<String> {
    let without_query_or_frag = url.split(['?', '#']).next().unwrap_or(url);
    let after_scheme = without_query_or_frag
        .find("://")
        .map(|idx| &without_query_or_frag[idx + 3..])
        .unwrap_or(without_query_or_frag);
    let slash_idx = after_scheme.find('/')?;
    let path_part = &after_scheme[slash_idx + 1..];
    let segment = path_part.rsplit('/').next()?;
    let valid = validate_artifact_filename(segment).ok()?;
    let ext = std::path::Path::new(valid)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())?;
    if matches!(ext.as_str(), "zip" | "onnx" | "gguf" | "bin") {
        Some(valid.to_string())
    } else {
        None
    }
}

fn sorted_builtin_sources(spec: &ModelDownloadSpec) -> Vec<ModelDownloadSource> {
    if !spec.download_available {
        return Vec::new();
    }
    let mut sources = spec.sources.clone();
    sources.sort_by_key(|s| s.priority);
    sources
}

pub fn resolve_download_plan(
    spec: &ModelDownloadSpec,
    custom_source_base_url: Option<&str>,
    remote_manifest: Option<&RemoteModelManifest>,
) -> Result<ResolvedDownloadPlan, String> {
    validate_model_id(&spec.model_id)?;
    if spec.model_id == BUILTIN_MODEL_ID {
        return Err("内置基线模型无需下载".into());
    }

    let mut artifact_filename = validate_artifact_filename(&spec.artifact_filename)?.to_string();
    let mut expected_bytes = spec.expected_bytes;
    let mut expected_sha256 = normalize_optional_sha256(spec.expected_sha256.as_deref())?;
    let mut candidates: Vec<ModelDownloadSource> = Vec::new();
    let mut seen_urls: HashSet<String> = HashSet::new();

    if let Some(raw_base) = custom_source_base_url.map(str::trim).filter(|s| !s.is_empty()) {
        let normalized_base = normalize_custom_source_base_url(raw_base)?;

        let (custom_name, custom_url) =
            if let Some(entry) = remote_manifest.and_then(|m| m.models.get(&spec.model_id)) {
                if let Some(fname) = entry.filename.as_deref() {
                    artifact_filename = validate_artifact_filename(fname)?.to_string();
                }
                if entry.bytes.is_some() {
                    expected_bytes = entry.bytes;
                }
                if let Some(sha) = normalize_optional_sha256(entry.sha256.as_deref())? {
                    expected_sha256 = Some(sha);
                }

                let url = match entry.url.as_deref() {
                    Some(u) => {
                        let resolved = resolve_manifest_entry_url(&normalized_base, u)?;
                        if entry.filename.is_none() {
                            if let Some(inferred) = infer_filename_from_url(&resolved) {
                                artifact_filename = inferred;
                            }
                        }
                        resolved
                    }
                    None => custom_convention_artifact_url(
                        &normalized_base,
                        &spec.model_id,
                        &artifact_filename,
                    )?,
                };
                ("自定义源 (manifest.json)".to_string(), url)
            } else {
                let url = custom_convention_artifact_url(
                    &normalized_base,
                    &spec.model_id,
                    &artifact_filename,
                )?;
                ("自定义源".to_string(), url)
            };

        if seen_urls.insert(custom_url.clone()) {
            candidates.push(ModelDownloadSource {
                name: custom_name,
                url: custom_url,
                priority: 0,
            });
        }
    }

    for src in sorted_builtin_sources(spec) {
        if seen_urls.insert(src.url.clone()) {
            candidates.push(src);
        }
    }

    if candidates.is_empty() {
        return Err(format!(
            "模型 {} 暂无公开直链，请使用「手动导入」或在下载源设置中配置自定义镜像/内网源",
            spec.model_id
        ));
    }

    Ok(ResolvedDownloadPlan {
        model_id: spec.model_id.clone(),
        artifact_filename,
        expected_bytes,
        expected_sha256,
        candidates,
    })
}

pub fn effective_download_available(
    spec: &ModelDownloadSpec,
    custom_source_base_url: Option<&str>,
) -> bool {
    if spec.model_id == BUILTIN_MODEL_ID {
        return false;
    }
    if spec.download_available && !spec.sources.is_empty() {
        return true;
    }
    custom_source_base_url
        .map(normalize_custom_source_base_url)
        .map(|res| res.is_ok())
        .unwrap_or(false)
}

pub fn apply_manifest_specs_to_catalog(
    catalog: &mut [OfflineModelInfo],
    specs: &[ModelDownloadSpec],
    custom_source_base_url: Option<&str>,
) {
    let manifest: HashMap<&str, &ModelDownloadSpec> = specs
        .iter()
        .map(|spec| (spec.model_id.as_str(), spec))
        .collect();

    for model in catalog.iter_mut() {
        if let Some(spec) = manifest.get(model.id.as_str()) {
            model.artifact_filename = Some(spec.artifact_filename.clone());
            model.expected_bytes = spec.expected_bytes;
            model.expected_sha256 = spec.expected_sha256.clone();
            model.download_available =
                effective_download_available(spec, custom_source_base_url);
        }
    }
}

pub fn apply_download_manifest_to_catalog(
    catalog: &mut [OfflineModelInfo],
    custom_source_base_url: Option<&str>,
) {
    let specs = builtin_model_download_manifest();
    apply_manifest_specs_to_catalog(catalog, &specs, custom_source_base_url);
}
