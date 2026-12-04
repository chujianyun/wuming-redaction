use crate::domain::{
    AppSettings, InstallOrigin, InstalledModelMetadata, VerificationStatus,
};
use crate::redactor::model_adapter::{
    compute_file_sha256, find_valid_weight_files, validate_model_id, write_installed_metadata,
    BUILTIN_MODEL_ID, DOWNLOADS_SUBDIR,
};
use crate::redactor::model_import::{
    atomic_replace_dir, current_utc_iso8601, extract_zip_safely, read_magic_bytes,
    relative_unix_path, DirCleanupGuard, STAGING_SUBDIR,
};
use crate::redactor::model_sources::{
    builtin_model_download_spec, custom_manifest_url, parse_remote_manifest, resolve_download_plan,
    ModelDownloadSpec, RemoteModelManifest, ResolvedDownloadPlan,
};
use futures_util::StreamExt;
use reqwest::header::{CONTENT_RANGE, RANGE};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::fs::OpenOptions;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const MODEL_DOWNLOAD_PROGRESS_EVENT: &str = "model-download-progress";
pub const MAX_CONCURRENT_DOWNLOADS: usize = 2;

const STRICT_OFFLINE_ERROR: &str =
    "当前已开启严格纯离线模式，已禁止应用内模型下载。请先关闭严格纯离线模式，或使用「手动导入」安装模型包。";
const CANCELLED_ERROR: &str = "模型下载已取消";
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadStage {
    Downloading,
    Verifying,
    Extracting,
    Done,
    Error,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadProgress {
    pub model_id: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub speed_bytes_per_sec: u64,
    pub stage: DownloadStage,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadModelOutcome {
    pub model_dir: PathBuf,
    pub primary_file_path: PathBuf,
    pub metadata: InstalledModelMetadata,
}

struct DownloadSlotGuard {
    active: Arc<Mutex<HashMap<String, CancellationToken>>>,
    model_id: String,
}

impl Drop for DownloadSlotGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.active.lock() {
            guard.remove(&self.model_id);
        }
    }
}

enum SourceAttemptOutcome {
    Downloaded {
        used_url: String,
        downloaded_bytes: u64,
        total_bytes: Option<u64>,
    },
    Failed(String),
    Cancelled {
        downloaded_bytes: u64,
        total_bytes: Option<u64>,
    },
}

#[derive(Debug, Default)]
pub struct ModelDownloadManager {
    active: Arc<Mutex<HashMap<String, CancellationToken>>>,
}

impl ModelDownloadManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn active_count(&self) -> usize {
        self.active.lock().map(|g| g.len()).unwrap_or(0)
    }

    pub fn is_active(&self, model_id: &str) -> bool {
        self.active
            .lock()
            .map(|g| g.contains_key(model_id))
            .unwrap_or(false)
    }

    pub fn cancel(&self, model_id: &str) -> bool {
        if let Ok(guard) = self.active.lock() {
            if let Some(token) = guard.get(model_id) {
                token.cancel();
                return true;
            }
        }
        false
    }

    fn acquire_slot(
        &self,
        model_id: &str,
    ) -> Result<(DownloadSlotGuard, CancellationToken), String> {
        let mut guard = self
            .active
            .lock()
            .map_err(|_| "下载管理器状态锁异常".to_string())?;
        if guard.contains_key(model_id) {
            return Err(format!("模型 {model_id} 正在下载中，请勿重复启动"));
        }
        if guard.len() >= MAX_CONCURRENT_DOWNLOADS {
            return Err(format!(
                "同时最多支持 {MAX_CONCURRENT_DOWNLOADS} 个模型下载任务，请等待当前任务完成后重试"
            ));
        }
        let token = CancellationToken::new();
        guard.insert(model_id.to_string(), token.clone());
        Ok((
            DownloadSlotGuard {
                active: Arc::clone(&self.active),
                model_id: model_id.to_string(),
            },
            token,
        ))
    }

    pub async fn download_model<F>(
        &self,
        models_dir: &Path,
        model_id: &str,
        settings: &AppSettings,
        on_progress: F,
    ) -> Result<DownloadModelOutcome, String>
    where
        F: FnMut(ModelDownloadProgress) + Send,
    {
        if settings.strict_offline_mode {
            return Err(STRICT_OFFLINE_ERROR.into());
        }
        validate_model_id(model_id)?;
        let spec = builtin_model_download_spec(model_id)
            .ok_or_else(|| format!("未找到模型 {model_id} 的下载配置"))?;
        self.download_model_with_spec(models_dir, &spec, settings, on_progress)
            .await
    }

    pub async fn download_model_with_spec<F>(
        &self,
        models_dir: &Path,
        spec: &ModelDownloadSpec,
        settings: &AppSettings,
        mut on_progress: F,
    ) -> Result<DownloadModelOutcome, String>
    where
        F: FnMut(ModelDownloadProgress) + Send,
    {
        if settings.strict_offline_mode {
            return Err(STRICT_OFFLINE_ERROR.into());
        }
        validate_model_id(&spec.model_id)?;
        if spec.model_id == BUILTIN_MODEL_ID {
            return Err("内置基线模型无需下载".into());
        }

        let (_slot_guard, cancel_token) = self.acquire_slot(&spec.model_id)?;
        let client = build_http_client()?;

        let custom_base = settings
            .custom_model_source_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let remote_manifest = if let Some(base) = custom_base {
            match fetch_optional_remote_manifest(&client, base, &cancel_token).await {
                Ok(manifest) => manifest,
                Err(ManifestFetchStop::Cancelled) => {
                    emit_progress(
                        &mut on_progress,
                        &spec.model_id,
                        0,
                        spec.expected_bytes,
                        0,
                        DownloadStage::Cancelled,
                        None,
                    );
                    return Err(CANCELLED_ERROR.into());
                }
            }
        } else {
            None
        };

        let plan = match resolve_download_plan(spec, custom_base, remote_manifest.as_ref()) {
            Ok(plan) => plan,
            Err(err) => {
                emit_progress(
                    &mut on_progress,
                    &spec.model_id,
                    0,
                    spec.expected_bytes,
                    0,
                    DownloadStage::Error,
                    Some(err.clone()),
                );
                return Err(err);
            }
        };

        execute_download_plan(
            &client,
            models_dir,
            &plan,
            &cancel_token,
            &mut on_progress,
        )
        .await
    }

    pub async fn download_with_plan<F>(
        &self,
        models_dir: &Path,
        plan: &ResolvedDownloadPlan,
        strict_offline_mode: bool,
        mut on_progress: F,
    ) -> Result<DownloadModelOutcome, String>
    where
        F: FnMut(ModelDownloadProgress) + Send,
    {
        if strict_offline_mode {
            return Err(STRICT_OFFLINE_ERROR.into());
        }
        validate_model_id(&plan.model_id)?;
        if plan.model_id == BUILTIN_MODEL_ID {
            return Err("内置基线模型无需下载".into());
        }
        if plan.candidates.is_empty() {
            return Err(format!("模型 {} 没有可用的下载源", plan.model_id));
        }

        let (_slot_guard, cancel_token) = self.acquire_slot(&plan.model_id)?;
        let client = build_http_client()?;

        execute_download_plan(
            &client,
            models_dir,
            plan,
            &cancel_token,
            &mut on_progress,
        )
        .await
    }
}

pub fn global_download_manager() -> &'static ModelDownloadManager {
    static MANAGER: OnceLock<ModelDownloadManager> = OnceLock::new();
    MANAGER.get_or_init(ModelDownloadManager::new)
}

fn build_http_client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .user_agent("wuming-redaction/0.1.0")
        .build()
        .map_err(|e| format!("初始化 HTTP 下载客户端失败: {e}"))
}

enum ManifestFetchStop {
    Cancelled,
}

async fn fetch_optional_remote_manifest(
    client: &Client,
    base_url: &str,
    cancel_token: &CancellationToken,
) -> Result<Option<RemoteModelManifest>, ManifestFetchStop> {
    let Ok(manifest_url) = custom_manifest_url(base_url) else {
        return Ok(None);
    };

    let req = client
        .get(&manifest_url)
        .timeout(Duration::from_secs(10))
        .send();

    let resp = tokio::select! {
        _ = cancel_token.cancelled() => return Err(ManifestFetchStop::Cancelled),
        res = req => match res {
            Ok(r) => r,
            Err(_) => return Ok(None),
        }
    };

    if !resp.status().is_success() {
        return Ok(None);
    }

    let text = tokio::select! {
        _ = cancel_token.cancelled() => return Err(ManifestFetchStop::Cancelled),
        res = resp.text() => match res {
            Ok(t) => t,
            Err(_) => return Ok(None),
        }
    };

    Ok(parse_remote_manifest(&text).ok())
}

fn emit_progress<F>(
    on_progress: &mut F,
    model_id: &str,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    speed_bytes_per_sec: u64,
    stage: DownloadStage,
    error: Option<String>,
) where
    F: FnMut(ModelDownloadProgress),
{
    on_progress(ModelDownloadProgress {
        model_id: model_id.to_string(),
        downloaded_bytes,
        total_bytes,
        speed_bytes_per_sec,
        stage,
        error,
    });
}

fn parse_content_range_total(header_val: &str) -> Option<u64> {
    let slash_idx = header_val.rfind('/')?;
    let total_str = header_val[slash_idx + 1..].trim();
    if total_str == "*" {
        return None;
    }
    total_str.parse::<u64>().ok()
}

async fn execute_download_plan<F>(
    client: &Client,
    models_dir: &Path,
    plan: &ResolvedDownloadPlan,
    cancel_token: &CancellationToken,
    on_progress: &mut F,
) -> Result<DownloadModelOutcome, String>
where
    F: FnMut(ModelDownloadProgress) + Send,
{
    let downloads_dir = models_dir.join(DOWNLOADS_SUBDIR);
    fs::create_dir_all(&downloads_dir).map_err(|e| {
        let msg = format!("创建下载缓存目录失败: {e}");
        emit_progress(
            on_progress,
            &plan.model_id,
            0,
            plan.expected_bytes,
            0,
            DownloadStage::Error,
            Some(msg.clone()),
        );
        msg
    })?;

    let part_path = downloads_dir.join(format!("{}.part", plan.model_id));
    let mut source_errors: Vec<String> = Vec::new();
    let mut download_result: Option<(String, u64, Option<u64>)> = None;

    for source in &plan.candidates {
        if cancel_token.is_cancelled() {
            let existing_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
            emit_progress(
                on_progress,
                &plan.model_id,
                existing_len,
                plan.expected_bytes,
                0,
                DownloadStage::Cancelled,
                None,
            );
            return Err(CANCELLED_ERROR.into());
        }

        match download_from_source(
            client,
            &source.url,
            &source.name,
            &part_path,
            plan,
            cancel_token,
            on_progress,
        )
        .await
        {
            SourceAttemptOutcome::Downloaded {
                used_url,
                downloaded_bytes,
                total_bytes,
            } => {
                download_result = Some((used_url, downloaded_bytes, total_bytes));
                break;
            }
            SourceAttemptOutcome::Cancelled {
                downloaded_bytes,
                total_bytes,
            } => {
                emit_progress(
                    on_progress,
                    &plan.model_id,
                    downloaded_bytes,
                    total_bytes.or(plan.expected_bytes),
                    0,
                    DownloadStage::Cancelled,
                    None,
                );
                return Err(CANCELLED_ERROR.into());
            }
            SourceAttemptOutcome::Failed(err) => {
                source_errors.push(format!("{}: {err}", source.name));
            }
        }
    }

    let Some((used_source_url, downloaded_bytes, total_bytes)) = download_result else {
        let existing_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        let msg = format!(
            "所有下载源均失败（已保留临时文件供重试）：{}",
            source_errors.join("；")
        );
        emit_progress(
            on_progress,
            &plan.model_id,
            existing_len,
            plan.expected_bytes,
            0,
            DownloadStage::Error,
            Some(msg.clone()),
        );
        return Err(msg);
    };

    if cancel_token.is_cancelled() {
        emit_progress(
            on_progress,
            &plan.model_id,
            downloaded_bytes,
            total_bytes,
            0,
            DownloadStage::Cancelled,
            None,
        );
        return Err(CANCELLED_ERROR.into());
    }

    // Verification stage
    emit_progress(
        on_progress,
        &plan.model_id,
        downloaded_bytes,
        total_bytes.or(Some(downloaded_bytes)),
        0,
        DownloadStage::Verifying,
        None,
    );

    let verified_sha = match verify_downloaded_part(&part_path, plan) {
        Ok(sha) => sha,
        Err(err) => {
            // Remove corrupted .part file so subsequent retries start cleanly.
            let _ = fs::remove_file(&part_path);
            emit_progress(
                on_progress,
                &plan.model_id,
                downloaded_bytes,
                total_bytes,
                0,
                DownloadStage::Error,
                Some(err.clone()),
            );
            return Err(err);
        }
    };

    if cancel_token.is_cancelled() {
        emit_progress(
            on_progress,
            &plan.model_id,
            downloaded_bytes,
            total_bytes,
            0,
            DownloadStage::Cancelled,
            None,
        );
        return Err(CANCELLED_ERROR.into());
    }

    // Extraction & atomic staging stage
    emit_progress(
        on_progress,
        &plan.model_id,
        downloaded_bytes,
        total_bytes.or(Some(downloaded_bytes)),
        0,
        DownloadStage::Extracting,
        None,
    );

    let outcome = match stage_and_install_downloaded_part(
        models_dir,
        &part_path,
        plan,
        verified_sha,
        used_source_url,
    ) {
        Ok(outcome) => outcome,
        Err(err) => {
            emit_progress(
                on_progress,
                &plan.model_id,
                downloaded_bytes,
                total_bytes,
                0,
                DownloadStage::Error,
                Some(err.clone()),
            );
            return Err(err);
        }
    };

    let _ = fs::remove_file(&part_path);

    emit_progress(
        on_progress,
        &plan.model_id,
        downloaded_bytes,
        total_bytes.or(Some(downloaded_bytes)),
        0,
        DownloadStage::Done,
        None,
    );

    Ok(outcome)
}

async fn download_from_source<F>(
    client: &Client,
    url: &str,
    _source_name: &str,
    part_path: &Path,
    plan: &ResolvedDownloadPlan,
    cancel_token: &CancellationToken,
    on_progress: &mut F,
) -> SourceAttemptOutcome
where
    F: FnMut(ModelDownloadProgress) + Send,
{
    let mut allow_range = true;

    for attempt in 0..2 {
        let existing_len = if allow_range {
            fs::metadata(part_path).map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };

        let mut req = client.get(url);
        if existing_len > 0 {
            req = req.header(RANGE, format!("bytes={existing_len}-"));
        }

        let resp = tokio::select! {
            _ = cancel_token.cancelled() => {
                return SourceAttemptOutcome::Cancelled {
                    downloaded_bytes: existing_len,
                    total_bytes: plan.expected_bytes,
                };
            }
            res = req.send() => match res {
                Ok(r) => r,
                Err(e) => return SourceAttemptOutcome::Failed(format!("网络请求失败: {e}")),
            }
        };

        let status = resp.status();
        if status == StatusCode::RANGE_NOT_SATISFIABLE && existing_len > 0 {
            if plan.expected_bytes == Some(existing_len) {
                return SourceAttemptOutcome::Downloaded {
                    used_url: url.to_string(),
                    downloaded_bytes: existing_len,
                    total_bytes: Some(existing_len),
                };
            }
            if attempt == 0 {
                let _ = fs::remove_file(part_path);
                allow_range = false;
                continue;
            }
            return SourceAttemptOutcome::Failed("服务器返回 HTTP 416 Range Not Satisfiable".into());
        }

        let (mut file, mut downloaded_bytes, total_bytes, expected_stream_len) =
            if status == StatusCode::PARTIAL_CONTENT && existing_len > 0 {
                let content_range_total = resp
                    .headers()
                    .get(CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(parse_content_range_total);
                let stream_len = resp.content_length();
                let total = content_range_total
                    .or_else(|| stream_len.map(|cl| existing_len + cl))
                    .or(plan.expected_bytes);

                let file = match OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(part_path)
                    .await
                {
                    Ok(f) => f,
                    Err(e) => {
                        return SourceAttemptOutcome::Failed(format!("打开断点续传临时文件失败: {e}"))
                    }
                };
                (file, existing_len, total, stream_len)
            } else if status == StatusCode::OK {
                let stream_len = resp.content_length();
                let total = stream_len.or(plan.expected_bytes);
                let file = match OpenOptions::new()
                    .create(true)
                    .write(true)
                    .truncate(true)
                    .open(part_path)
                    .await
                {
                    Ok(f) => f,
                    Err(e) => {
                        return SourceAttemptOutcome::Failed(format!("创建下载临时文件失败: {e}"))
                    }
                };
                (file, 0u64, total, stream_len)
            } else {
                return SourceAttemptOutcome::Failed(format!("HTTP 状态异常: {status}"));
            };

        emit_progress(
            on_progress,
            &plan.model_id,
            downloaded_bytes,
            total_bytes,
            0,
            DownloadStage::Downloading,
            None,
        );

        let started_at = Instant::now();
        let mut last_emit = Instant::now();
        let mut received_this_attempt: u64 = 0;
        let mut stream = resp.bytes_stream();

        loop {
            let next_chunk = tokio::select! {
                _ = cancel_token.cancelled() => {
                    let _ = file.flush().await;
                    return SourceAttemptOutcome::Cancelled {
                        downloaded_bytes,
                        total_bytes,
                    };
                }
                chunk = stream.next() => chunk,
            };

            match next_chunk {
                Some(Ok(bytes)) => {
                    if let Err(e) = file.write_all(&bytes).await {
                        let _ = file.flush().await;
                        return SourceAttemptOutcome::Failed(format!("写入临时文件失败: {e}"));
                    }
                    let chunk_len = bytes.len() as u64;
                    downloaded_bytes += chunk_len;
                    received_this_attempt += chunk_len;

                    if last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
                        let speed = calc_speed(received_this_attempt, started_at.elapsed());
                        emit_progress(
                            on_progress,
                            &plan.model_id,
                            downloaded_bytes,
                            total_bytes,
                            speed,
                            DownloadStage::Downloading,
                            None,
                        );
                        last_emit = Instant::now();
                    }
                }
                Some(Err(e)) => {
                    let _ = file.flush().await;
                    return SourceAttemptOutcome::Failed(format!("下载流中断: {e}"));
                }
                None => {
                    if let Err(e) = file.flush().await {
                        return SourceAttemptOutcome::Failed(format!("刷新下载临时文件失败: {e}"));
                    }
                    if let Err(e) = file.sync_all().await {
                        return SourceAttemptOutcome::Failed(format!("落盘下载临时文件失败: {e}"));
                    }

                    if let Some(expected_len) = expected_stream_len {
                        if received_this_attempt < expected_len {
                            return SourceAttemptOutcome::Failed(format!(
                                "响应流提前结束（预期 {expected_len} 字节，实际接收 {received_this_attempt} 字节）"
                            ));
                        }
                    }

                    let speed = calc_speed(received_this_attempt, started_at.elapsed());
                    emit_progress(
                        on_progress,
                        &plan.model_id,
                        downloaded_bytes,
                        total_bytes.or(Some(downloaded_bytes)),
                        speed,
                        DownloadStage::Downloading,
                        None,
                    );

                    return SourceAttemptOutcome::Downloaded {
                        used_url: url.to_string(),
                        downloaded_bytes,
                        total_bytes: total_bytes.or(Some(downloaded_bytes)),
                    };
                }
            }
        }
    }

    SourceAttemptOutcome::Failed("下载重试次数已耗尽".into())
}

fn calc_speed(bytes: u64, elapsed: Duration) -> u64 {
    let secs = elapsed.as_secs_f64();
    if secs > 0.000_1 {
        (bytes as f64 / secs) as u64
    } else {
        bytes
    }
}

fn verify_downloaded_part(part_path: &Path, plan: &ResolvedDownloadPlan) -> Result<String, String> {
    let meta = fs::metadata(part_path).map_err(|e| format!("读取下载临时文件失败: {e}"))?;
    let actual_len = meta.len();
    if actual_len == 0 {
        return Err("下载的模型文件为空".into());
    }
    if let Some(expected_len) = plan.expected_bytes {
        if actual_len != expected_len {
            return Err(format!(
                "模型文件大小校验失败：预期 {expected_len} 字节，实际 {actual_len} 字节"
            ));
        }
    }

    let actual_sha = compute_file_sha256(part_path)?;
    if let Some(expected_sha) = plan.expected_sha256.as_deref() {
        if !actual_sha.eq_ignore_ascii_case(expected_sha) {
            return Err(format!(
                "模型文件 SHA-256 校验不匹配：预期 {expected_sha}，实际 {actual_sha}"
            ));
        }
    }

    Ok(actual_sha)
}

fn stage_and_install_downloaded_part(
    models_dir: &Path,
    part_path: &Path,
    plan: &ResolvedDownloadPlan,
    verified_sha: String,
    source_url: String,
) -> Result<DownloadModelOutcome, String> {
    let ext = Path::new(&plan.artifact_filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    let staging_root = models_dir.join(STAGING_SUBDIR);
    let staging_dir = staging_root.join(format!("{}-{}", plan.model_id, Uuid::new_v4()));
    fs::create_dir_all(&staging_dir).map_err(|e| format!("创建临时暂存目录失败: {e}"))?;
    let mut staging_guard = DirCleanupGuard::new(staging_dir.clone());

    let primary_file = match ext.as_str() {
        "zip" => {
            let magic = read_magic_bytes(part_path, 2)?;
            if magic.as_slice() != b"PK" {
                return Err("下载的 ZIP 模型包无效：缺少 PK 文件头魔数".into());
            }
            extract_zip_safely(part_path, &staging_dir)?;
            let weight_files = find_valid_weight_files(&staging_dir);
            let Some(first_weight) = weight_files.first() else {
                return Err(
                    "下载的 ZIP 压缩包中未包含有效的非空模型权重文件（.onnx / .gguf / .bin）"
                        .into(),
                );
            };
            relative_unix_path(&staging_dir, first_weight)
        }
        "onnx" | "gguf" | "bin" => {
            if ext == "gguf" {
                let magic = read_magic_bytes(part_path, 4)?;
                if magic.as_slice() != b"GGUF" {
                    return Err("下载的 GGUF 模型文件无效：缺少 GGUF 文件头魔数".into());
                }
            }
            let staged_file = staging_dir.join(&plan.artifact_filename);
            fs::copy(part_path, &staged_file)
                .map_err(|e| format!("写入暂存模型文件失败: {e}"))?;
            plan.artifact_filename.clone()
        }
        _ => {
            return Err(format!(
                "不支持的模型文件格式：{}（仅支持 .zip / .onnx / .gguf / .bin）",
                plan.artifact_filename
            ));
        }
    };

    let metadata = InstalledModelMetadata {
        model_id: plan.model_id.clone(),
        install_origin: InstallOrigin::Downloaded,
        verification_status: VerificationStatus::Verified,
        sha256: Some(verified_sha),
        primary_file: primary_file.clone(),
        installed_at: current_utc_iso8601(),
        source_url: Some(source_url),
    };
    write_installed_metadata(&staging_dir, &metadata)?;

    let target_dir = models_dir.join(&plan.model_id);
    atomic_replace_dir(&staging_dir, &target_dir, &staging_root, &plan.model_id)?;
    staging_guard.disarm();

    let primary_file_path = target_dir.join(&primary_file);
    Ok(DownloadModelOutcome {
        model_dir: target_dir,
        primary_file_path,
        metadata,
    })
}
