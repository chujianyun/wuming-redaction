use crate::domain::{
    ComputePreference, EntityCategory, ExecutionProviderKind, MatchSource, Span,
};
use crate::redactor::hardware::ExecutionContext;
use crate::redactor::model_adapter::ModelDetector;
use ndarray::Array2;
use ort::environment::Environment;
use ort::ep;
use ort::session::builder::AutoDevicePolicy;
use ort::session::{Session, SessionInputValue};
use ort::value::Tensor;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use thiserror::Error;
use tokenizers::Tokenizer;

pub const DEFAULT_CHUNK_CHARS: usize = 380;
pub const DEFAULT_OVERLAP_CHARS: usize = 60;
pub const DEFAULT_MAX_SEQUENCE_LENGTH: usize = 512;
pub const DEFAULT_CONFIDENCE_THRESHOLD: f32 = 0.55;
/// Hits between this and the confidence threshold are shown for review instead of being redacted.
pub const REVIEW_CONFIDENCE_FLOOR: f32 = 0.35;

#[derive(Debug, Error)]
pub enum OnnxEngineError {
    #[error("模型包文件缺失：目录 {dir} 中缺少 {file}")]
    MissingPackageFile { file: String, dir: PathBuf },
    #[error("解析模型包文件 config.json 失败：{0}")]
    InvalidConfig(String),
    #[error("加载模型包文件 tokenizer.json 失败：{0}")]
    TokenizerLoad(String),
    #[error("初始化 ONNX 计算后端会话失败：{0}")]
    SessionInit(String),
    #[error("ONNX 模型推理失败：{0}")]
    Inference(String),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OnnxInferenceConfig {
    pub chunk_chars: usize,
    pub overlap_chars: usize,
    pub max_sequence_length: usize,
    pub confidence_threshold: f32,
}

impl Default for OnnxInferenceConfig {
    fn default() -> Self {
        Self {
            chunk_chars: DEFAULT_CHUNK_CHARS,
            overlap_chars: DEFAULT_OVERLAP_CHARS,
            max_sequence_length: DEFAULT_MAX_SEQUENCE_LENGTH,
            confidence_threshold: DEFAULT_CONFIDENCE_THRESHOLD,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OnnxBackendStatus {
    pub active_provider: ExecutionProviderKind,
    pub fell_back_to_cpu: bool,
    pub fallback_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OnnxModelPackageFiles {
    pub onnx_path: PathBuf,
    pub tokenizer_path: PathBuf,
    pub config_path: PathBuf,
}

#[derive(Debug, Deserialize)]
struct HfTokenClassificationConfig {
    id2label: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BioTag {
    Outside,
    Begin(EntityCategory),
    Inside(EntityCategory),
    End(EntityCategory),
    Single(EntityCategory),
}

#[derive(Debug, Clone)]
struct CandidateSpan {
    start: usize,
    end: usize,
    text: String,
    category: EntityCategory,
    score_sum: f32,
    token_count: usize,
}

impl CandidateSpan {
    fn avg_score(&self) -> f32 {
        if self.token_count == 0 {
            0.0
        } else {
            self.score_sum / self.token_count as f32
        }
    }
}

pub fn resolve_model_package_files(model_dir: &Path) -> Result<OnnxModelPackageFiles, OnnxEngineError> {
    if !model_dir.exists() || !model_dir.is_dir() {
        return Err(OnnxEngineError::MissingPackageFile {
            file: "模型包目录".into(),
            dir: model_dir.to_path_buf(),
        });
    }

    let mut search_dirs = vec![model_dir.to_path_buf()];
    if let Ok(entries) = fs::read_dir(model_dir) {
        let mut subdirs: Vec<PathBuf> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name();
                if name.to_string_lossy().starts_with('.') {
                    return None;
                }
                let path = e.path();
                if path.is_dir() {
                    Some(path)
                } else {
                    None
                }
            })
            .collect();
        subdirs.sort();
        search_dirs.extend(subdirs);
    }

    let onnx_path = find_onnx_file(&search_dirs).ok_or_else(|| {
        OnnxEngineError::MissingPackageFile {
            file: "*.onnx".into(),
            dir: model_dir.to_path_buf(),
        }
    })?;

    let tokenizer_path = find_named_nonempty_file(&search_dirs, "tokenizer.json").ok_or_else(|| {
        OnnxEngineError::MissingPackageFile {
            file: "tokenizer.json".into(),
            dir: model_dir.to_path_buf(),
        }
    })?;

    let config_path = find_named_nonempty_file(&search_dirs, "config.json").ok_or_else(|| {
        OnnxEngineError::MissingPackageFile {
            file: "config.json".into(),
            dir: model_dir.to_path_buf(),
        }
    })?;

    Ok(OnnxModelPackageFiles {
        onnx_path,
        tokenizer_path,
        config_path,
    })
}

fn is_nonempty_file(path: &Path) -> bool {
    fs::metadata(path)
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false)
}

fn find_named_nonempty_file(dirs: &[PathBuf], filename: &str) -> Option<PathBuf> {
    for dir in dirs {
        let candidate = dir.join(filename);
        if is_nonempty_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

pub(crate) fn find_onnx_file(dirs: &[PathBuf]) -> Option<PathBuf> {
    for preferred in ["model.onnx", "model_quantized.onnx"] {
        if let Some(found) = find_named_nonempty_file(dirs, preferred) {
            return Some(found);
        }
    }

    let mut candidates = Vec::new();
    for dir in dirs {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let is_onnx = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("onnx"))
                .unwrap_or(false);
            if is_onnx && is_nonempty_file(&path) {
                candidates.push(path);
            }
        }
    }
    candidates.sort();
    candidates.into_iter().next()
}

fn parse_id2label(config_path: &Path) -> Result<HashMap<usize, String>, OnnxEngineError> {
    let raw = fs::read_to_string(config_path)
        .map_err(|e| OnnxEngineError::InvalidConfig(format!("无法读取文件：{e}")))?;
    let parsed: HfTokenClassificationConfig = serde_json::from_str(&raw)
        .map_err(|e| OnnxEngineError::InvalidConfig(format!("JSON 格式无效：{e}")))?;

    let raw_map = parsed
        .id2label
        .ok_or_else(|| OnnxEngineError::InvalidConfig("缺少 id2label 标签映射字段".into()))?;

    if raw_map.is_empty() {
        return Err(OnnxEngineError::InvalidConfig(
            "id2label 标签映射为空".into(),
        ));
    }

    let mut id2label = HashMap::with_capacity(raw_map.len());
    for (k, v) in raw_map {
        let idx = k.parse::<usize>().map_err(|e| {
            OnnxEngineError::InvalidConfig(format!("id2label 键 \"{k}\" 不是合法整数：{e}"))
        })?;
        id2label.insert(idx, v);
    }
    Ok(id2label)
}

fn get_ort_environment() -> Result<&'static Environment, OnnxEngineError> {
    static ORT_ENV: OnceLock<Result<Environment, String>> = OnceLock::new();
    let res = ORT_ENV.get_or_init(|| {
        ort::init()
            .with_name("wuming-redaction")
            .build()
            .map_err(|e| e.to_string())
    });
    res.as_ref()
        .map_err(|e| OnnxEngineError::SessionInit(format!("初始化 ONNX Runtime 环境失败：{e}")))
}

fn build_cpu_session(onnx_path: &Path) -> Result<Session, OnnxEngineError> {
    let env = get_ort_environment()?;
    let mut builder = Session::builder(env)
        .map_err(|e| OnnxEngineError::SessionInit(format!("创建会话构造器失败：{e}")))?
        .with_auto_device(AutoDevicePolicy::PreferCPU)
        .map_err(|e| OnnxEngineError::SessionInit(format!("配置 CPU 自动设备策略失败：{e}")))?
        .with_execution_providers([ep::CPU::default().build()])
        .map_err(|e| OnnxEngineError::SessionInit(format!("注册 CPU 计算后端失败：{e}")))?;

    builder
        .commit_from_file(onnx_path)
        .map_err(|e| OnnxEngineError::SessionInit(format!("加载模型包文件失败：{e}")))
}

fn init_session_with_fallback(
    onnx_path: &Path,
    execution_context: &ExecutionContext,
) -> Result<(Session, OnnxBackendStatus), OnnxEngineError> {
    let preferred = if execution_context.compute_preference == ComputePreference::CpuOnly {
        ExecutionProviderKind::Cpu
    } else {
        execution_context
            .onnx_providers
            .first()
            .copied()
            .unwrap_or(ExecutionProviderKind::Cpu)
    };

    match preferred {
        ExecutionProviderKind::Cpu => {
            let session = build_cpu_session(onnx_path)?;
            Ok((
                session,
                OnnxBackendStatus {
                    active_provider: ExecutionProviderKind::Cpu,
                    fell_back_to_cpu: false,
                    fallback_reason: None,
                },
            ))
        }
        ExecutionProviderKind::Coreml => {
            #[cfg(target_os = "macos")]
            {
                let env = get_ort_environment()?;
                let coreml_attempt: Result<Session, String> = (|| {
                    let mut builder = Session::builder(env)
                        .map_err(|e| e.to_string())?
                        .with_auto_device(AutoDevicePolicy::PreferCPU)
                        .map_err(|e| e.to_string())?
                        .with_execution_providers([
                            ep::CoreML::default()
                                .with_model_format(ep::coreml::ModelFormat::MLProgram)
                                .build()
                                .error_on_failure(),
                            ep::CPU::default().build(),
                        ])
                        .map_err(|e| e.to_string())?;
                    builder.commit_from_file(onnx_path).map_err(|e| e.to_string())
                })();

                match coreml_attempt {
                    Ok(session) => Ok((
                        session,
                        OnnxBackendStatus {
                            active_provider: ExecutionProviderKind::Coreml,
                            fell_back_to_cpu: false,
                            fallback_reason: None,
                        },
                    )),
                    Err(coreml_err) => {
                        let session = build_cpu_session(onnx_path)?;
                        Ok((
                            session,
                            OnnxBackendStatus {
                                active_provider: ExecutionProviderKind::Cpu,
                                fell_back_to_cpu: true,
                                fallback_reason: Some(format!(
                                    "CoreML 计算后端初始化失败，已自动回退 CPU：{coreml_err}"
                                )),
                            },
                        ))
                    }
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let session = build_cpu_session(onnx_path)?;
                Ok((
                    session,
                    OnnxBackendStatus {
                        active_provider: ExecutionProviderKind::Cpu,
                        fell_back_to_cpu: true,
                        fallback_reason: Some("当前平台不支持 CoreML，已自动回退 CPU".into()),
                    },
                ))
            }
        }
        ExecutionProviderKind::Directml => {
            #[cfg(target_os = "windows")]
            {
                let env = get_ort_environment()?;
                let dml_attempt: Result<Session, String> = (|| {
                    let mut builder = Session::builder(env)
                        .map_err(|e| e.to_string())?
                        .with_auto_device(AutoDevicePolicy::PreferCPU)
                        .map_err(|e| e.to_string())?
                        .with_execution_providers([
                            ep::DirectML::default().build().error_on_failure(),
                            ep::CPU::default().build(),
                        ])
                        .map_err(|e| e.to_string())?;
                    builder.commit_from_file(onnx_path).map_err(|e| e.to_string())
                })();

                match dml_attempt {
                    Ok(session) => Ok((
                        session,
                        OnnxBackendStatus {
                            active_provider: ExecutionProviderKind::Directml,
                            fell_back_to_cpu: false,
                            fallback_reason: None,
                        },
                    )),
                    Err(dml_err) => {
                        let session = build_cpu_session(onnx_path)?;
                        Ok((
                            session,
                            OnnxBackendStatus {
                                active_provider: ExecutionProviderKind::Cpu,
                                fell_back_to_cpu: true,
                                fallback_reason: Some(format!(
                                    "DirectML 计算后端初始化失败，已自动回退 CPU：{dml_err}"
                                )),
                            },
                        ))
                    }
                }
            }
            #[cfg(not(target_os = "windows"))]
            {
                let session = build_cpu_session(onnx_path)?;
                Ok((
                    session,
                    OnnxBackendStatus {
                        active_provider: ExecutionProviderKind::Cpu,
                        fell_back_to_cpu: true,
                        fallback_reason: Some("当前平台不支持 DirectML，已自动回退 CPU".into()),
                    },
                ))
            }
        }
        other => {
            let session = build_cpu_session(onnx_path)?;
            Ok((
                session,
                OnnxBackendStatus {
                    active_provider: ExecutionProviderKind::Cpu,
                    fell_back_to_cpu: true,
                    fallback_reason: Some(format!(
                        "ONNX 推理暂不支持 {other:?} 计算后端，已自动回退 CPU"
                    )),
                },
            ))
        }
    }
}

pub fn map_ner_label_to_category(raw_type: &str) -> Option<EntityCategory> {
    match raw_type.trim().to_ascii_uppercase().as_str() {
        "PER" | "PERSON" | "NAME" => Some(EntityCategory::Person),
        "ORG" | "ORGANIZATION" | "COMPANY" | "GOVERNMENT" => Some(EntityCategory::Org),
        "LOC" | "LOCATION" | "ADDRESS" | "GPE" => Some(EntityCategory::Address),
        "PROJECT" | "PRODUCT" => Some(EntityCategory::Project),
        _ => None,
    }
}

fn parse_bio_label(label: &str) -> BioTag {
    let trimmed = label.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("O") {
        return BioTag::Outside;
    }

    if let Some((prefix, rest)) = trimmed.split_once('-').or_else(|| trimmed.split_once('_')) {
        let Some(category) = map_ner_label_to_category(rest) else {
            return BioTag::Outside;
        };
        return match prefix.to_ascii_uppercase().as_str() {
            "B" => BioTag::Begin(category),
            "I" | "M" => BioTag::Inside(category),
            "E" => BioTag::End(category),
            "S" | "U" => BioTag::Single(category),
            _ => BioTag::Outside,
        };
    }

    match map_ner_label_to_category(trimmed) {
        Some(category) => BioTag::Single(category),
        None => BioTag::Outside,
    }
}

fn softmax_argmax(logits: &[f32]) -> Option<(usize, f32)> {
    if logits.is_empty() {
        return None;
    }
    let mut max_val = f32::NEG_INFINITY;
    for &v in logits {
        if v.is_finite() && v > max_val {
            max_val = v;
        }
    }
    if !max_val.is_finite() {
        return None;
    }

    let mut sum_exp = 0.0f64;
    let mut best_idx = 0usize;
    let mut best_exp = -1.0f64;

    for (idx, &v) in logits.iter().enumerate() {
        let e = if v.is_finite() {
            ((v - max_val) as f64).exp()
        } else {
            0.0
        };
        sum_exp += e;
        if e > best_exp {
            best_exp = e;
            best_idx = idx;
        }
    }

    if sum_exp <= 0.0 {
        return None;
    }
    Some((best_idx, (best_exp / sum_exp) as f32))
}

fn split_overlapping_chunks(text: &str, chunk_chars: usize, overlap_chars: usize) -> Vec<(usize, &str)> {
    if text.is_empty() {
        return Vec::new();
    }
    let char_offsets: Vec<usize> = text.char_indices().map(|(idx, _)| idx).collect();
    let total_chars = char_offsets.len();
    let effective_chunk = chunk_chars.max(1);
    let effective_overlap = overlap_chars.min(effective_chunk.saturating_sub(1));

    if total_chars <= effective_chunk {
        return vec![(0, text)];
    }

    let step = effective_chunk - effective_overlap;
    let mut chunks = Vec::new();
    let mut start_char = 0usize;

    while start_char < total_chars {
        let max_end = (start_char + effective_chunk).min(total_chars);
        let mut end_char = max_end;
        // Prefer snapping to a paragraph/newline boundary in the trailing quarter of the window
        // so entities are less likely to be split mid-sentence.
        if max_end < total_chars && effective_chunk >= 16 {
            let min_snap = start_char + (effective_chunk * 3 / 4).max(effective_overlap + 1);
            if min_snap < max_end {
                let slice_start = char_offsets[min_snap];
                let slice_end = char_offsets[max_end];
                if let Some(rel_nl) = text[slice_start..slice_end].rfind('\n') {
                    let target_byte = slice_start + rel_nl + 1;
                    if let Ok(snapped_idx) = char_offsets.binary_search(&target_byte) {
                        if snapped_idx > start_char + effective_overlap {
                            end_char = snapped_idx;
                        }
                    }
                }
            }
        }
        let byte_start = char_offsets[start_char];
        let byte_end = if end_char < total_chars {
            char_offsets[end_char]
        } else {
            text.len()
        };
        debug_assert!(text.is_char_boundary(byte_start));
        debug_assert!(text.is_char_boundary(byte_end));
        chunks.push((byte_start, &text[byte_start..byte_end]));

        if end_char == total_chars {
            break;
        }
        let next_start = end_char.saturating_sub(effective_overlap);
        start_char = if next_start > start_char {
            next_start
        } else {
            start_char + step
        };
    }

    chunks
}

fn deduplicate_candidates(mut candidates: Vec<CandidateSpan>) -> Vec<Span> {
    // Prefer longer spans, then higher average confidence, then earlier byte offset.
    candidates.sort_by(|a, b| {
        (b.end - b.start)
            .cmp(&(a.end - a.start))
            .then_with(|| b.avg_score().total_cmp(&a.avg_score()))
            .then_with(|| a.start.cmp(&b.start))
    });

    let mut accepted: Vec<CandidateSpan> = Vec::new();
    for cand in candidates {
        let overlaps = accepted
            .iter()
            .any(|s| !(cand.end <= s.start || cand.start >= s.end));
        if !overlaps {
            accepted.push(cand);
        }
    }

    accepted.sort_by_key(|s| s.start);
    accepted
        .into_iter()
        .map(|c| {
            let score = c.avg_score();
            Span {
                start: c.start,
                end: c.end,
                text: c.text,
                category: c.category,
                custom_code: None,
                source: MatchSource::Model,
                confidence: Some(score),
            }
        })
        .collect()
}

struct SessionState {
    session: Session,
    backend_status: OnnxBackendStatus,
}

pub struct OnnxTokenClassifier {
    onnx_path: PathBuf,
    state: Mutex<SessionState>,
    input_names: Vec<String>,
    tokenizer: Tokenizer,
    id2label: HashMap<usize, String>,
    config: OnnxInferenceConfig,
}

impl OnnxTokenClassifier {
    pub fn load(
        model_dir: &Path,
        execution_context: &ExecutionContext,
    ) -> Result<Self, OnnxEngineError> {
        Self::load_with_config(model_dir, execution_context, OnnxInferenceConfig::default())
    }

    pub fn load_with_config(
        model_dir: &Path,
        execution_context: &ExecutionContext,
        config: OnnxInferenceConfig,
    ) -> Result<Self, OnnxEngineError> {
        let package_files = resolve_model_package_files(model_dir)?;
        let id2label = parse_id2label(&package_files.config_path)?;
        let tokenizer = Tokenizer::from_file(&package_files.tokenizer_path)
            .map_err(|e| OnnxEngineError::TokenizerLoad(e.to_string()))?;
        let (session, backend_status) =
            init_session_with_fallback(&package_files.onnx_path, execution_context)?;

        let input_names: Vec<String> = session
            .inputs()
            .iter()
            .map(|outlet| outlet.name().to_string())
            .collect();

        Ok(Self {
            onnx_path: package_files.onnx_path,
            state: Mutex::new(SessionState {
                session,
                backend_status,
            }),
            input_names,
            tokenizer,
            id2label,
            config,
        })
    }

    pub fn active_provider(&self) -> ExecutionProviderKind {
        self.backend_status().active_provider
    }

    pub fn fell_back_to_cpu(&self) -> bool {
        self.backend_status().fell_back_to_cpu
    }

    pub fn fallback_reason(&self) -> Option<String> {
        self.backend_status().fallback_reason
    }

    pub fn backend_status(&self) -> OnnxBackendStatus {
        self.state
            .lock()
            .map(|s| s.backend_status.clone())
            .unwrap_or(OnnxBackendStatus {
                active_provider: ExecutionProviderKind::Cpu,
                fell_back_to_cpu: true,
                fallback_reason: Some("推理会话状态锁异常".into()),
            })
    }

    pub fn detect_result(
        &self,
        text: &str,
        whitelist: &HashSet<String>,
    ) -> Result<Vec<Span>, OnnxEngineError> {
        self.detect_with_review(text, whitelist).map(|(spans, _)| spans)
    }

    /// Returns the spans to redact, plus lower-confidence ones that only deserve a hint.
    pub fn detect_with_review(
        &self,
        text: &str,
        whitelist: &HashSet<String>,
    ) -> Result<(Vec<Span>, Vec<Span>), OnnxEngineError> {
        if text.is_empty() {
            return Ok((Vec::new(), Vec::new()));
        }

        let chunks =
            split_overlapping_chunks(text, self.config.chunk_chars, self.config.overlap_chars);
        let mut confident = Vec::new();
        let mut review = Vec::new();

        for (chunk_byte_start, chunk_text) in chunks {
            let (sure, unsure) = self.infer_chunk(text, chunk_byte_start, chunk_text, whitelist)?;
            confident.extend(sure);
            review.extend(unsure);
        }

        let spans = filter_spans_inside_whitelist(text, deduplicate_candidates(confident), whitelist);
        let mut unsure = filter_spans_inside_whitelist(text, deduplicate_candidates(review), whitelist);
        unsure.retain(|u| !spans.iter().any(|s| u.start < s.end && s.start < u.end));
        Ok((spans, unsure))
    }

    fn infer_chunk(
        &self,
        full_text: &str,
        chunk_byte_start: usize,
        chunk_text: &str,
        whitelist: &HashSet<String>,
    ) -> Result<(Vec<CandidateSpan>, Vec<CandidateSpan>), OnnxEngineError> {
        let encoding = self
            .tokenizer
            .encode(chunk_text, true)
            .map_err(|e| OnnxEngineError::Inference(format!("分词失败：{e}")))?;

        let raw_len = encoding.len();
        if raw_len == 0 {
            return Ok((Vec::new(), Vec::new()));
        }
        let max_seq = self.config.max_sequence_length.max(1);
        // Adaptively sub-split chunks whose tokenized length exceeds `max_sequence_length`
        // (e.g. byte-level BPE or NFKC-expanding punctuation) so trailing tokens before the
        // next chunk overlap are never silently dropped.
        let char_count = chunk_text.chars().count();
        if raw_len > max_seq && char_count >= 2 {
            let mid_char = char_count / 2;
            let overlap = (self.config.overlap_chars.min(char_count / 4)).max(16).min(mid_char);
            let split_byte = chunk_text
                .char_indices()
                .nth(mid_char)
                .map(|(idx, _)| idx)
                .unwrap_or(chunk_text.len());
            let left_end_char = (mid_char + overlap).min(char_count);
            let left_end_byte = chunk_text
                .char_indices()
                .nth(left_end_char)
                .map(|(idx, _)| idx)
                .unwrap_or(chunk_text.len());
            let right_start_char = mid_char.saturating_sub(overlap);
            let right_start_byte = chunk_text
                .char_indices()
                .nth(right_start_char)
                .map(|(idx, _)| idx)
                .unwrap_or(split_byte);
            let (mut s1, mut r1) =
                self.infer_chunk(full_text, chunk_byte_start, &chunk_text[..left_end_byte], whitelist)?;
            let (s2, r2) = self.infer_chunk(
                full_text,
                chunk_byte_start + right_start_byte,
                &chunk_text[right_start_byte..],
                whitelist,
            )?;
            s1.extend(s2);
            r1.extend(r2);
            return Ok((s1, r1));
        }
        let seq_len = raw_len.min(max_seq);

        let input_ids: Vec<i64> = encoding.get_ids()[..seq_len]
            .iter()
            .map(|&v| v as i64)
            .collect();
        let attention_mask: Vec<i64> = encoding.get_attention_mask()[..seq_len]
            .iter()
            .map(|&v| v as i64)
            .collect();
        let token_type_ids: Vec<i64> = encoding.get_type_ids()[..seq_len]
            .iter()
            .map(|&v| v as i64)
            .collect();
        let offsets = &encoding.get_offsets()[..seq_len];
        let special_mask = &encoding.get_special_tokens_mask()[..seq_len];

        let build_inputs = || -> Result<Vec<(String, SessionInputValue<'static>)>, OnnxEngineError> {
            let mut named_inputs: Vec<(String, SessionInputValue<'static>)> =
                Vec::with_capacity(self.input_names.len());
            for name in &self.input_names {
                let data = match name.as_str() {
                    "input_ids" => input_ids.clone(),
                    "attention_mask" => attention_mask.clone(),
                    "token_type_ids" => token_type_ids.clone(),
                    other => {
                        return Err(OnnxEngineError::Inference(format!(
                            "不支持的 ONNX 模型输入签名：{other}"
                        )));
                    }
                };
                let arr = Array2::from_shape_vec((1, seq_len), data)
                    .map_err(|e| OnnxEngineError::Inference(format!("构造输入张量失败：{e}")))?;
                let tensor = Tensor::from_array(arr)
                    .map_err(|e| OnnxEngineError::Inference(format!("转换 ONNX 张量失败：{e}")))?;
                named_inputs.push((name.clone(), SessionInputValue::from(tensor)));
            }
            Ok(named_inputs)
        };

        let mut state = self
            .state
            .lock()
            .map_err(|_| OnnxEngineError::Inference("推理会话锁已损坏".into()))?;

        let (flat_logits, out_seq_len, num_labels) = {
            let run_once = |session: &mut Session,
                            inputs: Vec<(String, SessionInputValue<'static>)>|
             -> Result<(Vec<f32>, usize, usize), OnnxEngineError> {
                let outputs = session
                    .run(inputs)
                    .map_err(|e| OnnxEngineError::Inference(format!("前向推理执行失败：{e}")))?;

                let logits_val = if let Some(val) = outputs.get("logits") {
                    val
                } else if outputs.len() > 0 {
                    &outputs[0]
                } else {
                    return Err(OnnxEngineError::Inference(
                        "ONNX 模型未返回任何输出张量".into(),
                    ));
                };

                let logits = logits_val
                    .try_extract_array::<f32>()
                    .map_err(|e| OnnxEngineError::Inference(format!("提取 logits 输出失败：{e}")))?;

                let shape = logits.shape();
                if shape.len() != 3 || shape[0] < 1 {
                    return Err(OnnxEngineError::Inference(format!(
                        "期望 3 维 logits 张量 [batch, seq_len, num_labels]，实际形状为 {shape:?}"
                    )));
                }

                let out_seq_len = shape[1].min(seq_len);
                let num_labels = shape[2];
                let mut flat = Vec::with_capacity(out_seq_len * num_labels);
                for i in 0..out_seq_len {
                    for l in 0..num_labels {
                        flat.push(logits[[0, i, l]]);
                    }
                }
                Ok((flat, out_seq_len, num_labels))
            };

            let first_inputs = build_inputs()?;
            match run_once(&mut state.session, first_inputs) {
                Ok(res) => res,
                Err(first_err)
                    if state.backend_status.active_provider != ExecutionProviderKind::Cpu =>
                {
                    let failed_provider = state.backend_status.active_provider;
                    let cpu_session = build_cpu_session(&self.onnx_path)?;
                    state.session = cpu_session;
                    state.backend_status = OnnxBackendStatus {
                        active_provider: ExecutionProviderKind::Cpu,
                        fell_back_to_cpu: true,
                        fallback_reason: Some(format!(
                            "{failed_provider:?} 计算后端执行推理失败，已自动回退 CPU：{first_err}"
                        )),
                    };
                    let retry_inputs = build_inputs()?;
                    run_once(&mut state.session, retry_inputs)?
                }
                Err(err) => return Err(err),
            }
        };

        let threshold = self.config.confidence_threshold;
        let floor = threshold.min(REVIEW_CONFIDENCE_FLOOR);
        // Assemble contiguous BIO/BMES spans at the lower review floor first so a single
        // slightly weaker interior token never shatters an entity and leaks a plaintext gap.
        let all_spans = self.decode_spans(
            &flat_logits[..out_seq_len * num_labels],
            num_labels,
            offsets,
            special_mask,
            full_text,
            chunk_byte_start,
            whitelist,
            floor,
        );
        let mut confident = Vec::new();
        let mut review = Vec::new();
        for span in all_spans {
            let avg_conf = span.score_sum / span.token_count.max(1) as f32;
            if avg_conf >= threshold {
                confident.push(span);
            } else {
                review.push(span);
            }
        }
        Ok((confident, review))
    }

    #[allow(clippy::too_many_arguments)]
    fn decode_spans(
        &self,
        flat_logits: &[f32],
        num_labels: usize,
        offsets: &[(usize, usize)],
        special_mask: &[u32],
        full_text: &str,
        chunk_byte_start: usize,
        whitelist: &HashSet<String>,
        threshold: f32,
    ) -> Vec<CandidateSpan> {
        if num_labels == 0 {
            return Vec::new();
        }
        let mut spans = Vec::new();
        let mut active: Option<(EntityCategory, usize, usize, f32, usize)> = None;

        let flush_active = |active: &mut Option<(EntityCategory, usize, usize, f32, usize)>,
                            spans: &mut Vec<CandidateSpan>| {
            if let Some((category, local_start, local_end, score_sum, token_count)) = active.take()
            {
                if let Some(candidate) = build_candidate_span(
                    full_text,
                    chunk_byte_start,
                    local_start,
                    local_end,
                    category,
                    score_sum,
                    token_count,
                    whitelist,
                ) {
                    spans.push(candidate);
                }
            }
        };

        for idx in 0..flat_logits.len() / num_labels {
            let (tok_start, tok_end) = offsets[idx];
            if special_mask[idx] != 0 || tok_start >= tok_end {
                flush_active(&mut active, &mut spans);
                continue;
            }

            let row_start = idx * num_labels;
            let token_logits = &flat_logits[row_start..row_start + num_labels];

            let Some((best_label_idx, best_prob)) = softmax_argmax(token_logits) else {
                flush_active(&mut active, &mut spans);
                continue;
            };

            let tag = if best_prob < threshold {
                BioTag::Outside
            } else {
                self.id2label
                    .get(&best_label_idx)
                    .map(|l| parse_bio_label(l))
                    .unwrap_or(BioTag::Outside)
            };

            match tag {
                BioTag::Outside => {
                    flush_active(&mut active, &mut spans);
                }
                BioTag::Single(category) => {
                    flush_active(&mut active, &mut spans);
                    if let Some(candidate) = build_candidate_span(
                        full_text,
                        chunk_byte_start,
                        tok_start,
                        tok_end,
                        category,
                        best_prob,
                        1,
                        whitelist,
                    ) {
                        spans.push(candidate);
                    }
                }
                BioTag::Begin(category) => {
                    flush_active(&mut active, &mut spans);
                    active = Some((category, tok_start, tok_end, best_prob, 1));
                }
                BioTag::Inside(category) => match &mut active {
                    Some((cur_cat, _start, end, score_sum, count)) if *cur_cat == category => {
                        *end = (*end).max(tok_end);
                        *score_sum += best_prob;
                        *count += 1;
                    }
                    _ => {
                        flush_active(&mut active, &mut spans);
                        active = Some((category, tok_start, tok_end, best_prob, 1));
                    }
                },
                BioTag::End(category) => match &mut active {
                    Some((cur_cat, _start, end, score_sum, count)) if *cur_cat == category => {
                        *end = (*end).max(tok_end);
                        *score_sum += best_prob;
                        *count += 1;
                        flush_active(&mut active, &mut spans);
                    }
                    _ => {
                        flush_active(&mut active, &mut spans);
                        if let Some(candidate) = build_candidate_span(
                            full_text,
                            chunk_byte_start,
                            tok_start,
                            tok_end,
                            category,
                            best_prob,
                            1,
                            whitelist,
                        ) {
                            spans.push(candidate);
                        }
                    }
                },
            }
        }

        flush_active(&mut active, &mut spans);
        spans
    }
}

#[allow(clippy::too_many_arguments)]
fn build_candidate_span(
    full_text: &str,
    chunk_byte_start: usize,
    local_start: usize,
    local_end: usize,
    category: EntityCategory,
    score_sum: f32,
    token_count: usize,
    whitelist: &HashSet<String>,
) -> Option<CandidateSpan> {
    let mut start = chunk_byte_start.checked_add(local_start)?;
    let mut end = chunk_byte_start.checked_add(local_end)?;
    if start >= end || end > full_text.len() {
        return None;
    }
    if !full_text.is_char_boundary(start) || !full_text.is_char_boundary(end) {
        return None;
    }

    let raw_slice = &full_text[start..end];
    let trimmed_leading = raw_slice.trim_start();
    start += raw_slice.len() - trimmed_leading.len();
    let trimmed = trimmed_leading.trim_end();
    end = start + trimmed.len();

    if trimmed.is_empty() || whitelist.contains(trimmed) {
        return None;
    }
    // Filter single-character noise person names (Spec §4.3).
    if category == EntityCategory::Person && trimmed.chars().count() < 2 {
        return None;
    }

    Some(CandidateSpan {
        start,
        end,
        text: trimmed.to_string(),
        category,
        score_sum,
        token_count,
    })
}

/// Drops model spans that match a whitelist term exactly or fall strictly inside a whitelisted
/// phrase range in `text` (Feedback #105).
pub fn filter_spans_inside_whitelist(
    text: &str,
    spans: Vec<Span>,
    whitelist: &HashSet<String>,
) -> Vec<Span> {
    if whitelist.is_empty() || spans.is_empty() {
        return spans;
    }
    let wl_ranges = crate::redactor::regions::find_whitelist_ranges(text, whitelist);
    spans
        .into_iter()
        .filter(|s| {
            !whitelist.contains(s.text.trim())
                && !wl_ranges.iter().any(|&(ws, we)| ws <= s.start && s.end <= we)
        })
        .collect()
}

impl ModelDetector for OnnxTokenClassifier {
    fn detect(&self, text: &str, whitelist: &HashSet<String>) -> Vec<Span> {
        self.detect_result(text, whitelist).unwrap_or_default()
    }
}
