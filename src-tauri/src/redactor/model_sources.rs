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
pub struct ModelArtifactFile {
    pub relative_path: String,
    pub sources: Vec<ModelDownloadSource>,
    pub expected_bytes: Option<u64>,
    pub expected_sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadSpec {
    pub model_id: String,
    pub artifact_filename: String,
    pub expected_bytes: Option<u64>,
    pub expected_sha256: Option<String>,
    pub sources: Vec<ModelDownloadSource>,
    #[serde(default)]
    pub files: Vec<ModelArtifactFile>,
    pub download_available: bool,
}

fn hf_dual_sources(repo: &str, repo_path: &str) -> Vec<ModelDownloadSource> {
    vec![
        ModelDownloadSource {
            name: "HF-Mirror 国内主源".into(),
            url: format!("https://hf-mirror.com/{repo}/resolve/main/{repo_path}"),
            priority: 1,
        },
        ModelDownloadSource {
            name: "HuggingFace 官方备用源".into(),
            url: format!("https://huggingface.co/{repo}/resolve/main/{repo_path}"),
            priority: 2,
        },
    ]
}

/// Built-in model download manifest.
///
/// Follows the "honest reachable URL" principle strictly:
/// - `astrlink` is the built-in zero-weight heuristic baseline and does not require downloading.
/// - ONNX TokenClassification NER models declare verified multi-file model packages
///   (`.onnx` + `tokenizer.json` + `config.json`) with HF-Mirror primary + HuggingFace fallback.
/// - `aiguard` (GGUF) honestly declares `download_available: false` until GGUF engine support
///   lands; users can still install it via manual import or a custom/intranet model source URL.
pub fn builtin_model_download_manifest() -> Vec<ModelDownloadSpec> {
    let cluener_repo = "DrDavidH/firm-redact-uer-cluener2020-int8";
    let cluener_onnx_sha = "a6606dcc53bbec754287c4d3588e69f8b8644928a1dbb852a0dea04014154ff1";

    let mbert_repo = "onnx-community/bert-base-multilingual-cased-ner-hrl-ONNX";
    let mbert_onnx_sha = "1213fdd405d295768b0d41d8214062f2f278f0e3acff6af67d8fd47360d2be0f";

    vec![
        ModelDownloadSpec {
            model_id: BUILTIN_MODEL_ID.into(),
            artifact_filename: "builtin-heuristic-baseline".into(),
            expected_bytes: None,
            expected_sha256: None,
            sources: Vec::new(),
            files: Vec::new(),
            download_available: false,
        },
        ModelDownloadSpec {
            model_id: "uie".into(),
            artifact_filename: "model.int8.onnx".into(),
            expected_bytes: Some(102_899_812),
            expected_sha256: Some(cluener_onnx_sha.into()),
            sources: Vec::new(),
            files: vec![
                ModelArtifactFile {
                    relative_path: "model.int8.onnx".into(),
                    sources: hf_dual_sources(cluener_repo, "model.int8.onnx"),
                    expected_bytes: Some(102_458_627),
                    expected_sha256: Some(cluener_onnx_sha.into()),
                },
                ModelArtifactFile {
                    relative_path: "tokenizer.json".into(),
                    sources: hf_dual_sources(cluener_repo, "tokenizer.json"),
                    expected_bytes: Some(439_118),
                    expected_sha256: None,
                },
                ModelArtifactFile {
                    relative_path: "config.json".into(),
                    sources: hf_dual_sources(cluener_repo, "config.json"),
                    expected_bytes: Some(2_067),
                    expected_sha256: None,
                },
            ],
            download_available: true,
        },
        ModelDownloadSpec {
            model_id: "aiguard".into(),
            artifact_filename: "aiguard-0.6b-pii-q4.gguf".into(),
            expected_bytes: None,
            expected_sha256: None,
            sources: Vec::new(),
            files: Vec::new(),
            download_available: false,
        },
        ModelDownloadSpec {
            model_id: "lfm25".into(),
            artifact_filename: "model_quantized.onnx".into(),
            expected_bytes: Some(181_371_912),
            expected_sha256: Some(mbert_onnx_sha.into()),
            sources: Vec::new(),
            files: vec![
                ModelArtifactFile {
                    relative_path: "model_quantized.onnx".into(),
                    sources: hf_dual_sources(mbert_repo, "onnx/model_quantized.onnx"),
                    expected_bytes: Some(178_451_275),
                    expected_sha256: Some(mbert_onnx_sha.into()),
                },
                ModelArtifactFile {
                    relative_path: "tokenizer.json".into(),
                    sources: hf_dual_sources(mbert_repo, "tokenizer.json"),
                    expected_bytes: Some(2_919_362),
                    expected_sha256: None,
                },
                ModelArtifactFile {
                    relative_path: "config.json".into(),
                    sources: hf_dual_sources(mbert_repo, "config.json"),
                    expected_bytes: Some(1_275),
                    expected_sha256: None,
                },
            ],
            download_available: true,
        },
    ]
}

pub fn builtin_model_download_spec(model_id: &str) -> Option<ModelDownloadSpec> {
    builtin_model_download_manifest()
        .into_iter()
        .find(|spec| spec.model_id == model_id)
}

fn is_loopback_host(host: &str) -> bool {
    let h = host.trim_matches(['[', ']']);
    if h.eq_ignore_ascii_case("localhost") {
        return true;
    }
    match h.parse::<std::net::IpAddr>() {
        Ok(ip) => ip.is_loopback(),
        Err(_) => false,
    }
}

fn is_forbidden_ssrf_host(host: &str) -> bool {
    let h = host.trim_matches(['[', ']']);
    match h.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(v4)) => v4.is_link_local() || v4.is_unspecified(),
        Ok(std::net::IpAddr::V6(v6)) => v6.is_unspecified() || (v6.segments()[0] & 0xffc0) == 0xfe80,
        Err(_) => false,
    }
}

pub fn normalize_custom_source_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("自定义下载源地址不能为空".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("https://") {
        r
    } else if let Some(r) = lower.strip_prefix("http://") {
        r
    } else {
        return Err("自定义下载源地址必须以 http:// 或 https:// 开头".into());
    };
    if rest.is_empty() || rest.starts_with('/') {
        return Err("自定义下载源地址缺少有效主机名".into());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("自定义下载源地址无效: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("自定义下载源地址必须以 http:// 或 https:// 开头".into());
    }
    if parsed.host_str().is_none_or(|h| h.is_empty()) {
        return Err("自定义下载源地址缺少有效主机名".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("自定义下载源地址不应包含用户名或密码".into());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("自定义下载源地址不能包含查询参数或锚点".into());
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
        return Err(format!("无效的模型包文件名: {filename}"));
    }
    Ok(trimmed)
}

pub fn validate_relative_artifact_path(rel_path: &str) -> Result<String, String> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('/')
        || trimmed.starts_with('\\')
        || trimmed.contains('\\')
        || trimmed.contains(':')
    {
        return Err(format!("无效的模型包相对路径: {rel_path}"));
    }
    let mut normalized_segments = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(format!("无效的模型包相对路径: {rel_path}"));
        }
        normalized_segments.push(seg);
    }
    if normalized_segments.is_empty() {
        return Err(format!("无效的模型包相对路径: {rel_path}"));
    }
    Ok(normalized_segments.join("/"))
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
pub struct ResolvedArtifactFile {
    pub relative_path: String,
    pub expected_bytes: Option<u64>,
    pub expected_sha256: Option<String>,
    pub candidates: Vec<ModelDownloadSource>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedDownloadPlan {
    pub model_id: String,
    pub artifact_filename: String,
    pub expected_bytes: Option<u64>,
    pub expected_sha256: Option<String>,
    pub candidates: Vec<ModelDownloadSource>,
    #[serde(default)]
    pub files: Vec<ResolvedArtifactFile>,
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
        let rest = if lower.starts_with("https://") {
            &trimmed[8..]
        } else {
            &trimmed[7..]
        };
        if rest.is_empty() || rest.starts_with('/') {
            return Err(format!("manifest.json 中的下载地址缺少有效主机名: {trimmed}"));
        }
        let base_parsed = reqwest::Url::parse(normalized_base)
            .map_err(|e| format!("自定义下载源地址无效: {e}"))?;
        let entry_parsed = reqwest::Url::parse(trimmed)
            .map_err(|e| format!("manifest.json 中的下载地址无效: {e}"))?;
        let Some(entry_host) = entry_parsed.host_str().filter(|h| !h.is_empty()) else {
            return Err(format!("manifest.json 中的下载地址缺少有效主机名: {trimmed}"));
        };
        if base_parsed.scheme() == "https" && entry_parsed.scheme() == "http" {
            return Err(format!(
                "manifest.json 中的下载地址不允许从 HTTPS 降级到 HTTP: {trimmed}"
            ));
        }
        if is_forbidden_ssrf_host(entry_host) {
            return Err(format!(
                "manifest.json 中的下载地址指向受限内网元数据地址，已拒绝: {trimmed}"
            ));
        }
        let base_is_loopback = base_parsed.host_str().is_some_and(is_loopback_host);
        if is_loopback_host(entry_host) && !base_is_loopback {
            return Err(format!(
                "manifest.json 中的下载地址不允许指向本机回环地址: {trimmed}"
            ));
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

    let custom_base = custom_source_base_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_custom_source_base_url)
        .transpose()?;

    let manifest_entry = custom_base
        .as_ref()
        .and_then(|_| remote_manifest.and_then(|m| m.models.get(&spec.model_id)));

    // Multi-file model package resolution (unless overridden by a single-file/zip manifest entry)
    if !spec.files.is_empty() && manifest_entry.is_none() {
        let mut resolved_files = Vec::with_capacity(spec.files.len());
        let mut seen_rel_paths: HashSet<String> = HashSet::new();
        let mut sum_bytes: u64 = 0;
        let mut all_bytes_known = true;

        for file in &spec.files {
            let rel_path = validate_relative_artifact_path(&file.relative_path)?;
            if !seen_rel_paths.insert(rel_path.clone()) {
                return Err(format!(
                    "模型 {} 的多文件清单包含重复路径: {rel_path}",
                    spec.model_id
                ));
            }
            let file_sha = normalize_optional_sha256(file.expected_sha256.as_deref())?;
            if let Some(b) = file.expected_bytes {
                sum_bytes = sum_bytes.saturating_add(b);
            } else {
                all_bytes_known = false;
            }

            let mut file_candidates = Vec::new();
            let mut seen_urls: HashSet<String> = HashSet::new();

            if let Some(ref normalized_base) = custom_base {
                let custom_url = format!("{normalized_base}/{}/{rel_path}", spec.model_id);
                if seen_urls.insert(custom_url.clone()) {
                    file_candidates.push(ModelDownloadSource {
                        name: "自定义源".to_string(),
                        url: custom_url,
                        priority: 0,
                    });
                }
            }

            if spec.download_available {
                let mut builtin_sources = file.sources.clone();
                builtin_sources.sort_by_key(|s| s.priority);
                for src in builtin_sources {
                    if seen_urls.insert(src.url.clone()) {
                        file_candidates.push(src);
                    }
                }
            }

            if file_candidates.is_empty() {
                return Err(format!(
                    "模型 {} 的文件 {rel_path} 暂无可用下载源",
                    spec.model_id
                ));
            }

            resolved_files.push(ResolvedArtifactFile {
                relative_path: rel_path,
                expected_bytes: file.expected_bytes,
                expected_sha256: file_sha,
                candidates: file_candidates,
            });
        }

        let artifact_filename = validate_artifact_filename(&spec.artifact_filename)?.to_string();
        let expected_bytes = if all_bytes_known {
            Some(sum_bytes)
        } else {
            spec.expected_bytes
        };
        let expected_sha256 = normalize_optional_sha256(spec.expected_sha256.as_deref())?;

        return Ok(ResolvedDownloadPlan {
            model_id: spec.model_id.clone(),
            artifact_filename,
            expected_bytes,
            expected_sha256,
            candidates: Vec::new(),
            files: resolved_files,
        });
    }

    let mut artifact_filename = validate_artifact_filename(&spec.artifact_filename)?.to_string();
    let mut expected_bytes = spec.expected_bytes;
    let mut expected_sha256 = normalize_optional_sha256(spec.expected_sha256.as_deref())?;
    let mut candidates: Vec<ModelDownloadSource> = Vec::new();
    let mut seen_urls: HashSet<String> = HashSet::new();

    if let Some(ref normalized_base) = custom_base {
        let (custom_name, custom_url) = if let Some(entry) = manifest_entry {
            if let Some(fname) = entry.filename.as_deref() {
                artifact_filename = validate_artifact_filename(fname)?.to_string();
            }
            if entry.bytes.is_some() {
                expected_bytes = entry.bytes;
            }
            if let Some(sha) = normalize_optional_sha256(entry.sha256.as_deref())? {
                expected_sha256 = Some(sha);
            } else if !spec.files.is_empty() {
                // Single-file/zip override in manifest.json without sha256 should not inherit
                // the multi-file primary weight's sha256.
                expected_sha256 = None;
            }
            if entry.bytes.is_none() && !spec.files.is_empty() {
                expected_bytes = None;
            }

            let url = match entry.url.as_deref() {
                Some(u) => {
                    let resolved = resolve_manifest_entry_url(normalized_base, u)?;
                    if entry.filename.is_none() {
                        if let Some(inferred) = infer_filename_from_url(&resolved) {
                            artifact_filename = inferred;
                        }
                    }
                    resolved
                }
                None => custom_convention_artifact_url(
                    normalized_base,
                    &spec.model_id,
                    &artifact_filename,
                )?,
            };
            ("自定义源 (manifest.json)".to_string(), url)
        } else {
            let url = custom_convention_artifact_url(
                normalized_base,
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
        files: Vec::new(),
    })
}

pub fn effective_download_available(
    spec: &ModelDownloadSpec,
    custom_source_base_url: Option<&str>,
) -> bool {
    if spec.model_id == BUILTIN_MODEL_ID {
        return false;
    }
    if spec.download_available {
        if !spec.files.is_empty() {
            if spec.files.iter().all(|f| !f.sources.is_empty()) {
                return true;
            }
        } else if !spec.sources.is_empty() {
            return true;
        }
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
