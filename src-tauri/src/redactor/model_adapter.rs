use crate::domain::{
    EntityCategory, InstallOrigin, InstalledModelMetadata, MatchSource, OfflineModelInfo, Span,
    VerificationStatus,
};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const BUILTIN_MODEL_ID: &str = "astrlink";
pub const INSTALLED_METADATA_FILENAME: &str = ".installed.json";
pub const DOWNLOADS_SUBDIR: &str = ".downloads";

pub fn default_app_data_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".wredaction")
}

pub fn default_models_dir() -> PathBuf {
    default_app_data_dir().join("models")
}

pub fn is_valid_weight_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "onnx" | "gguf" | "bin"))
        .unwrap_or(false)
}

pub fn find_valid_weight_files(dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    collect_weight_files(dir, &mut files);
    files.sort();
    files
}

fn collect_weight_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            collect_weight_files(&path, out);
        } else if meta.is_file() && meta.len() > 0 && is_valid_weight_extension(&path) {
            out.push(path);
        }
    }
}

pub fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("打开模型文件失败: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("读取模型文件失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

pub fn read_installed_metadata(model_dir: &Path) -> Option<InstalledModelMetadata> {
    let meta_path = model_dir.join(INSTALLED_METADATA_FILENAME);
    let raw = fs::read_to_string(meta_path).ok()?;
    serde_json::from_str::<InstalledModelMetadata>(&raw).ok()
}

pub fn write_installed_metadata(
    model_dir: &Path,
    metadata: &InstalledModelMetadata,
) -> Result<(), String> {
    fs::create_dir_all(model_dir).map_err(|e| format!("创建模型目录失败: {e}"))?;
    let meta_path = model_dir.join(INSTALLED_METADATA_FILENAME);
    let json = serde_json::to_string_pretty(metadata)
        .map_err(|e| format!("序列化模型元数据失败: {e}"))?;
    fs::write(&meta_path, json).map_err(|e| format!("写入模型元数据失败: {e}"))?;
    Ok(())
}

pub fn default_model_definitions() -> Vec<OfflineModelInfo> {
    vec![
        OfflineModelInfo {
            id: BUILTIN_MODEL_ID.into(),
            name: "AstrLink Guard".into(),
            size: "39 MB".into(),
            ram_mb: 160,
            runtime: "INT8 ONNX · GPU/CPU".into(),
            badge: "默认内置".into(),
            badge_rec: false,
            desc: "轻量级隐私 NER 基线，冷启动快，适合 8G 内存普通办公本。".into(),
            installed: true,
            enabled: true,
            local_path: None,
            install_origin: Some(InstallOrigin::Builtin),
            verification_status: Some(VerificationStatus::Builtin),
            download_available: false,
            artifact_filename: Some("astrlink-guard-int8.onnx".into()),
            expected_bytes: None,
            expected_sha256: None,
            installed_at: None,
        },
        OfflineModelInfo {
            id: "uie".into(),
            name: "百度 PaddleNLP UIE-nano".into(),
            size: "75 MB".into(),
            ram_mb: 240,
            runtime: "ONNX INT8 · GPU/CPU".into(),
            badge: "中文机构推荐".into(),
            badge_rec: true,
            desc: "中文命名实体抽取表现突出，擅长识别合作单位、下属子公司与项目名称。".into(),
            installed: false,
            enabled: false,
            local_path: None,
            install_origin: None,
            verification_status: None,
            download_available: false,
            artifact_filename: Some("uie-nano-int8.onnx".into()),
            expected_bytes: None,
            expected_sha256: None,
            installed_at: None,
        },
        OfflineModelInfo {
            id: "aiguard".into(),
            name: "浙大 AIguard-0.6B-PII-Chinese".into(),
            size: "420 MB".into(),
            ram_mb: 680,
            runtime: "GGUF Q4 · GPU/CPU".into(),
            badge: "中文证件/地址".into(),
            badge_rec: false,
            desc: "专为中文隐私保护微调，覆盖 21 类国内证件号与详细地址。".into(),
            installed: false,
            enabled: false,
            local_path: None,
            install_origin: None,
            verification_status: None,
            download_available: false,
            artifact_filename: Some("aiguard-0.6b-pii-q4.gguf".into()),
            expected_bytes: None,
            expected_sha256: None,
            installed_at: None,
        },
        OfflineModelInfo {
            id: "lfm25".into(),
            name: "Liquid AI LFM2.5-Encoder-350M".into(),
            size: "350 MB".into(),
            ram_mb: 520,
            runtime: "ONNX · GPU/CPU".into(),
            badge: "中英多语言".into(),
            badge_rec: false,
            desc: "新一代轻量多语言编码器，中英混排、代码片段与 API 密钥召回均衡。".into(),
            installed: false,
            enabled: false,
            local_path: None,
            install_origin: None,
            verification_status: None,
            download_available: false,
            artifact_filename: Some("lfm25-encoder-350m.onnx".into()),
            expected_bytes: None,
            expected_sha256: None,
            installed_at: None,
        },
    ]
}

pub fn scan_catalog_in_dir(
    models_dir: &Path,
    mut catalog: Vec<OfflineModelInfo>,
) -> Vec<OfflineModelInfo> {
    for model in &mut catalog {
        let model_dir = models_dir.join(&model.id);
        let weight_files = find_valid_weight_files(&model_dir);

        if model.id == BUILTIN_MODEL_ID {
            model.installed = true;
            model.install_origin = Some(InstallOrigin::Builtin);
            model.verification_status = Some(VerificationStatus::Builtin);
            model.local_path = if !weight_files.is_empty() {
                Some(model_dir.to_string_lossy().to_string())
            } else {
                None
            };
            model.installed_at = None;
            continue;
        }

        if weight_files.is_empty() {
            model.installed = false;
            model.local_path = None;
            model.install_origin = None;
            model.verification_status = None;
            model.installed_at = None;
            continue;
        }

        model.installed = true;
        model.local_path = Some(model_dir.to_string_lossy().to_string());

        if let Some(meta) = read_installed_metadata(&model_dir) {
            model.install_origin = Some(meta.install_origin);
            model.verification_status = Some(meta.verification_status);
            model.installed_at = Some(meta.installed_at);
        } else {
            model.install_origin = Some(InstallOrigin::LocalScan);
            model.installed_at = None;
            let verified = match model.expected_sha256.as_deref() {
                Some(expected) => weight_files.iter().any(|wf| {
                    compute_file_sha256(wf)
                        .map(|actual| actual.eq_ignore_ascii_case(expected))
                        .unwrap_or(false)
                }),
                None => false,
            };
            model.verification_status = Some(if verified {
                VerificationStatus::Verified
            } else {
                VerificationStatus::UnverifiedCustom
            });
        }
    }

    catalog
}

pub fn catalog_definitions_with_manifest(
    custom_source_base_url: Option<&str>,
) -> Vec<OfflineModelInfo> {
    let mut catalog = default_model_definitions();
    crate::redactor::model_sources::apply_download_manifest_to_catalog(
        &mut catalog,
        custom_source_base_url,
    );
    catalog
}

pub fn scan_models_in_dir(models_dir: &Path) -> Vec<OfflineModelInfo> {
    scan_catalog_in_dir(models_dir, catalog_definitions_with_manifest(None))
}

pub fn validate_model_id(model_id: &str) -> Result<(), String> {
    if model_id.is_empty()
        || !model_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("无效的模型 ID: {model_id}"));
    }
    Ok(())
}

pub fn uninstall_model_in_dir(models_dir: &Path, model_id: &str) -> Result<(), String> {
    validate_model_id(model_id)?;
    if model_id == BUILTIN_MODEL_ID {
        return Err("内置基线模型不可卸载".into());
    }

    let model_dir = models_dir.join(model_id);
    if model_dir.exists() {
        fs::remove_dir_all(&model_dir).map_err(|e| format!("删除模型目录失败: {e}"))?;
    }

    let part_file = models_dir
        .join(DOWNLOADS_SUBDIR)
        .join(format!("{model_id}.part"));
    if part_file.exists() {
        fs::remove_file(&part_file).map_err(|e| format!("删除模型下载残留文件失败: {e}"))?;
    }

    Ok(())
}

pub fn builtin_model_catalog() -> Vec<OfflineModelInfo> {
    let custom_source_url = crate::settings::load_settings()
        .ok()
        .and_then(|s| s.custom_model_source_url);
    let definitions = catalog_definitions_with_manifest(custom_source_url.as_deref());
    scan_catalog_in_dir(&default_models_dir(), definitions)
}

pub trait ModelDetector {
    fn detect(&self, text: &str, whitelist: &HashSet<String>) -> Vec<Span>;
}

/// CPU-only offline heuristic detector used as the baseline seam before external ONNX weights
/// are loaded. Catches contextual Chinese person names (e.g. 联系人：李明华, 王志强经理).
pub struct BaselineLocalDetector;

impl ModelDetector for BaselineLocalDetector {
    fn detect(&self, text: &str, whitelist: &HashSet<String>) -> Vec<Span> {
        static PERSON_AFTER_LABEL: OnceLock<Regex> = OnceLock::new();
        static PERSON_WITH_TITLE: OnceLock<Regex> = OnceLock::new();

        let re_label = PERSON_AFTER_LABEL.get_or_init(|| {
            Regex::new(
                r"(?:联系人|负责人|经办人|签发人|审核人|汇报人|主讲人|参会人员|对接人|审批人|拟稿人|姓名)[：:]\s*([王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤][\u4e00-\u9fa5]{1,2})",
            )
            .unwrap()
        });

        let re_title = PERSON_WITH_TITLE.get_or_init(|| {
            Regex::new(
                r"([王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤][\u4e00-\u9fa5]{0,2}(?:经理|主任|部长|处长|局长|科长|院长|书记|总工|总监))",
            )
            .unwrap()
        });

        let mut spans = Vec::new();
        let mut discovered_names: HashSet<String> = HashSet::new();

        for caps in re_label.captures_iter(text) {
            if let Some(m) = caps.get(1) {
                let name = m.as_str();
                if !whitelist.contains(name) {
                    discovered_names.insert(name.to_string());
                    spans.push(Span {
                        start: m.start(),
                        end: m.end(),
                        text: name.to_string(),
                        category: EntityCategory::Person,
                        source: MatchSource::Model,
                    });
                }
            }
        }

        for caps in re_title.captures_iter(text) {
            if let Some(m) = caps.get(1) {
                let name = m.as_str();
                if !whitelist.contains(name) {
                    discovered_names.insert(name.to_string());
                    spans.push(Span {
                        start: m.start(),
                        end: m.end(),
                        text: name.to_string(),
                        category: EntityCategory::Person,
                        source: MatchSource::Model,
                    });
                }
            }
        }

        // Propagate any contextual person name discovered in the same text to other occurrences.
        for name in &discovered_names {
            for (idx, _) in text.match_indices(name.as_str()) {
                let end = idx + name.len();
                if !spans.iter().any(|s| s.start == idx && s.end == end) {
                    spans.push(Span {
                        start: idx,
                        end,
                        text: name.clone(),
                        category: EntityCategory::Person,
                        source: MatchSource::Model,
                    });
                }
            }
        }

        spans
    }
}
