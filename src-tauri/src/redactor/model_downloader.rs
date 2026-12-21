use crate::domain::{AppSettings, InstallOrigin, InstalledModelMetadata, VerificationStatus};
use crate::telemetry::TelemetryState;
use crate::redactor::model_adapter::{
    compute_file_sha256, find_valid_weight_files, validate_model_id, write_installed_metadata,
    BUILTIN_MODEL_ID, DOWNLOADS_SUBDIR,
};
use crate::redactor::model_import::{
    atomic_replace_dir, current_utc_iso8601, relative_unix_path, stage_and_install_artifact,
    DirCleanupGuard, STAGING_SUBDIR,
};
use crate::redactor::model_sources::{
    builtin_model_download_spec, custom_manifest_url, parse_remote_manifest, resolve_download_plan,
    validate_relative_artifact_path, ModelDownloadSpec, RemoteModelManifest, ResolvedArtifactFile,
    ResolvedDownloadPlan,
};
use uuid::Uuid;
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

    pub fn is_downloading(&self, model_id: &str) -> bool {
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

    pub fn cancel_all(&self) -> usize {
        if let Ok(guard) = self.active.lock() {
            let mut cancelled = 0;
            for token in guard.values() {
                token.cancel();
                cancelled += 1;
            }
            return cancelled;
        }
        0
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
        if plan.files.is_empty() && plan.candidates.is_empty() {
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
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 10 {
            return attempt.error("重定向次数过多");
        }
        // Block HTTPS -> HTTP downgrade redirects.
        if let Some(prev) = attempt.previous().last() {
            if prev.scheme() == "https" && attempt.url().scheme() == "http" {
                return attempt.error("拒绝从 HTTPS 重定向降级到 HTTP");
            }
        }
        attempt.follow()
    });
    Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .redirect(policy)
        .user_agent(concat!("wuming-redaction/", env!("CARGO_PKG_VERSION")))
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

    TelemetryState::global().record_outbound_request("模型清单拉取", &manifest_url);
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

fn parse_content_range_start_and_total(header_val: &str) -> Option<(u64, Option<u64>)> {
    let trimmed = header_val.trim();
    let rest = trimmed.strip_prefix("bytes ")?.trim();
    let (range_part, total_part) = rest.split_once('/')?;
    let (start_str, _end_str) = range_part.split_once('-')?;
    let start = start_str.trim().parse::<u64>().ok()?;
    let total_str = total_part.trim();
    let total = if total_str == "*" {
        None
    } else {
        Some(total_str.parse::<u64>().ok()?)
    };
    Some((start, total))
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
    if !plan.files.is_empty() {
        return execute_multifile_download_plan(
            client,
            models_dir,
            plan,
            cancel_token,
            on_progress,
        )
        .await;
    }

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
    let mut download_result: Option<(String, u64, Option<u64>, String)> = None;

    for (src_idx, source) in plan.candidates.iter().enumerate() {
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

        // Discard partial bytes from a prior failed candidate so mismatched mirrors never stitch together.
        if src_idx > 0 {
            let _ = fs::remove_file(&part_path);
        }

        match download_from_source(
            client,
            &source.url,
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
                emit_progress(
                    on_progress,
                    &plan.model_id,
                    downloaded_bytes,
                    total_bytes.or(Some(downloaded_bytes)),
                    0,
                    DownloadStage::Verifying,
                    None,
                );
                match verify_downloaded_part(&part_path, plan) {
                    Ok(verified_sha) => {
                        download_result =
                            Some((used_url, downloaded_bytes, total_bytes, verified_sha));
                        break;
                    }
                    Err(err) => {
                        // Remove corrupted .part file and fall back to the next candidate source.
                        let _ = fs::remove_file(&part_path);
                        source_errors.push(format!("{}: {err}", source.name));
                    }
                }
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

    let Some((used_source_url, downloaded_bytes, total_bytes, verified_sha)) = download_result
    else {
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

        TelemetryState::global().record_outbound_request("模型下载", url);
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
                let parsed_range = resp
                    .headers()
                    .get(CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(parse_content_range_start_and_total);
                let content_range_total = match parsed_range {
                    Some((start, total)) if start == existing_len => total,
                    _ => {
                        if attempt == 0 {
                            let _ = fs::remove_file(part_path);
                            allow_range = false;
                            continue;
                        }
                        return SourceAttemptOutcome::Failed(
                            "服务器返回了不匹配的 HTTP 206 Content-Range 起始偏移".into(),
                        );
                    }
                };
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
    let outcome = stage_and_install_artifact(
        models_dir,
        &plan.model_id,
        part_path,
        &plan.artifact_filename,
        InstallOrigin::Downloaded,
        plan.expected_sha256.as_deref(),
        Some(verified_sha),
        Some(source_url),
    )?;
    Ok(DownloadModelOutcome {
        model_dir: outcome.model_dir,
        primary_file_path: outcome.primary_file_path,
        metadata: outcome.metadata,
    })
}

fn append_part_suffix(path: &Path) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(".part");
    PathBuf::from(os)
}

fn verify_single_artifact_file(
    path: &Path,
    expected_bytes: Option<u64>,
    expected_sha256: Option<&str>,
) -> Result<(u64, String), String> {
    let meta = fs::metadata(path).map_err(|e| format!("读取模型包临时文件失败: {e}"))?;
    let actual_len = meta.len();
    if actual_len == 0 {
        return Err("下载的模型包文件为空".into());
    }
    if let Some(expected_len) = expected_bytes {
        if actual_len != expected_len {
            return Err(format!(
                "模型包文件大小校验失败：预期 {expected_len} 字节，实际 {actual_len} 字节"
            ));
        }
    }
    let actual_sha = compute_file_sha256(path)?;
    if let Some(expected_sha) = expected_sha256 {
        if !actual_sha.eq_ignore_ascii_case(expected_sha) {
            return Err(format!(
                "模型包文件 SHA-256 校验不匹配：预期 {expected_sha}，实际 {actual_sha}"
            ));
        }
    }
    Ok((actual_len, actual_sha))
}

async fn download_single_artifact_from_source<F>(
    client: &Client,
    url: &str,
    part_path: &Path,
    model_id: &str,
    file_expected_bytes: Option<u64>,
    base_downloaded_bytes: u64,
    aggregate_total_bytes: Option<u64>,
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

        TelemetryState::global().record_outbound_request("模型下载", url);
        let resp = tokio::select! {
            _ = cancel_token.cancelled() => {
                return SourceAttemptOutcome::Cancelled {
                    downloaded_bytes: base_downloaded_bytes + existing_len,
                    total_bytes: aggregate_total_bytes,
                };
            }
            res = req.send() => match res {
                Ok(r) => r,
                Err(e) => return SourceAttemptOutcome::Failed(format!("网络请求失败: {e}")),
            }
        };

        let status = resp.status();
        if status == StatusCode::RANGE_NOT_SATISFIABLE && existing_len > 0 {
            if file_expected_bytes == Some(existing_len) {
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

        let (mut file, mut file_downloaded, file_total, expected_stream_len) =
            if status == StatusCode::PARTIAL_CONTENT && existing_len > 0 {
                let parsed_range = resp
                    .headers()
                    .get(CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(parse_content_range_start_and_total);
                let content_range_total = match parsed_range {
                    Some((start, total)) if start == existing_len => total,
                    _ => {
                        if attempt == 0 {
                            let _ = fs::remove_file(part_path);
                            allow_range = false;
                            continue;
                        }
                        return SourceAttemptOutcome::Failed(
                            "服务器返回了不匹配的 HTTP 206 Content-Range 起始偏移".into(),
                        );
                    }
                };
                let stream_len = resp.content_length();
                let total = content_range_total
                    .or_else(|| stream_len.map(|cl| existing_len + cl))
                    .or(file_expected_bytes);

                let file = match OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(part_path)
                    .await
                {
                    Ok(f) => f,
                    Err(e) => {
                        return SourceAttemptOutcome::Failed(format!(
                            "打开断点续传临时文件失败: {e}"
                        ))
                    }
                };
                (file, existing_len, total, stream_len)
            } else if status == StatusCode::OK {
                let stream_len = resp.content_length();
                let total = stream_len.or(file_expected_bytes);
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

        let effective_total = aggregate_total_bytes
            .or_else(|| file_total.map(|ft| base_downloaded_bytes + ft));

        emit_progress(
            on_progress,
            model_id,
            base_downloaded_bytes + file_downloaded,
            effective_total,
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
                        downloaded_bytes: base_downloaded_bytes + file_downloaded,
                        total_bytes: effective_total,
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
                    file_downloaded += chunk_len;
                    received_this_attempt += chunk_len;

                    if last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
                        let speed = calc_speed(received_this_attempt, started_at.elapsed());
                        emit_progress(
                            on_progress,
                            model_id,
                            base_downloaded_bytes + file_downloaded,
                            effective_total,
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
                        model_id,
                        base_downloaded_bytes + file_downloaded,
                        effective_total.or(Some(base_downloaded_bytes + file_downloaded)),
                        speed,
                        DownloadStage::Downloading,
                        None,
                    );

                    return SourceAttemptOutcome::Downloaded {
                        used_url: url.to_string(),
                        downloaded_bytes: file_downloaded,
                        total_bytes: file_total.or(Some(file_downloaded)),
                    };
                }
            }
        }
    }

    SourceAttemptOutcome::Failed("下载重试次数已耗尽".into())
}

struct CompletedArtifactFile {
    relative_path: String,
    cached_path: PathBuf,
    sha256: String,
    expected_sha256: Option<String>,
    used_source_url: Option<String>,
}

async fn execute_multifile_download_plan<F>(
    client: &Client,
    models_dir: &Path,
    plan: &ResolvedDownloadPlan,
    cancel_token: &CancellationToken,
    on_progress: &mut F,
) -> Result<DownloadModelOutcome, String>
where
    F: FnMut(ModelDownloadProgress) + Send,
{
    let downloads_model_dir = models_dir.join(DOWNLOADS_SUBDIR).join(&plan.model_id);
    fs::create_dir_all(&downloads_model_dir).map_err(|e| {
        let msg = format!("创建模型包下载缓存目录失败: {e}");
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

    let known_total_bytes = plan.expected_bytes.or_else(|| {
        let mut sum = 0u64;
        for f in &plan.files {
            sum = sum.saturating_add(f.expected_bytes?);
        }
        Some(sum)
    });

    let mut completed_bytes: u64 = 0;
    let mut completed_files: Vec<CompletedArtifactFile> = Vec::with_capacity(plan.files.len());

    for file_spec in &plan.files {
        if cancel_token.is_cancelled() {
            emit_progress(
                on_progress,
                &plan.model_id,
                completed_bytes,
                known_total_bytes,
                0,
                DownloadStage::Cancelled,
                None,
            );
            return Err(CANCELLED_ERROR.into());
        }

        let rel_path = validate_relative_artifact_path(&file_spec.relative_path).map_err(|e| {
            emit_progress(
                on_progress,
                &plan.model_id,
                completed_bytes,
                known_total_bytes,
                0,
                DownloadStage::Error,
                Some(e.clone()),
            );
            e
        })?;

        let cached_path = downloads_model_dir.join(&rel_path);
        if let Some(parent) = cached_path.parent() {
            fs::create_dir_all(parent).map_err(|e| {
                let msg = format!("创建下载子目录失败: {e}");
                emit_progress(
                    on_progress,
                    &plan.model_id,
                    completed_bytes,
                    known_total_bytes,
                    0,
                    DownloadStage::Error,
                    Some(msg.clone()),
                );
                msg
            })?;
        }

        // Reuse already-completed & valid cached file from a previous attempt
        if cached_path.is_file() {
            if let Ok((len, sha)) = verify_single_artifact_file(
                &cached_path,
                file_spec.expected_bytes,
                file_spec.expected_sha256.as_deref(),
            ) {
                completed_bytes = completed_bytes.saturating_add(len);
                emit_progress(
                    on_progress,
                    &plan.model_id,
                    completed_bytes,
                    known_total_bytes,
                    0,
                    DownloadStage::Downloading,
                    None,
                );
                completed_files.push(CompletedArtifactFile {
                    relative_path: rel_path,
                    cached_path,
                    sha256: sha,
                    expected_sha256: file_spec.expected_sha256.clone(),
                    used_source_url: file_spec.candidates.first().map(|c| c.url.clone()),
                });
                continue;
            }
            let _ = fs::remove_file(&cached_path);
        }

        let part_path = append_part_suffix(&cached_path);
        let (used_url, file_len, file_sha) = download_and_verify_one_file(
            client,
            &plan.model_id,
            file_spec,
            &part_path,
            &cached_path,
            completed_bytes,
            known_total_bytes,
            cancel_token,
            on_progress,
        )
        .await?;

        completed_bytes = completed_bytes.saturating_add(file_len);
        completed_files.push(CompletedArtifactFile {
            relative_path: rel_path,
            cached_path,
            sha256: file_sha,
            expected_sha256: file_spec.expected_sha256.clone(),
            used_source_url: Some(used_url),
        });
    }

    if cancel_token.is_cancelled() {
        emit_progress(
            on_progress,
            &plan.model_id,
            completed_bytes,
            known_total_bytes.or(Some(completed_bytes)),
            0,
            DownloadStage::Cancelled,
            None,
        );
        return Err(CANCELLED_ERROR.into());
    }

    emit_progress(
        on_progress,
        &plan.model_id,
        completed_bytes,
        known_total_bytes.or(Some(completed_bytes)),
        0,
        DownloadStage::Verifying,
        None,
    );

    emit_progress(
        on_progress,
        &plan.model_id,
        completed_bytes,
        known_total_bytes.or(Some(completed_bytes)),
        0,
        DownloadStage::Extracting,
        None,
    );

    let outcome = match stage_and_install_multifile_package(
        models_dir,
        &plan.model_id,
        &completed_files,
    ) {
        Ok(outcome) => outcome,
        Err(err) => {
            emit_progress(
                on_progress,
                &plan.model_id,
                completed_bytes,
                known_total_bytes.or(Some(completed_bytes)),
                0,
                DownloadStage::Error,
                Some(err.clone()),
            );
            return Err(err);
        }
    };

    let _ = fs::remove_dir_all(&downloads_model_dir);

    emit_progress(
        on_progress,
        &plan.model_id,
        completed_bytes,
        known_total_bytes.or(Some(completed_bytes)),
        0,
        DownloadStage::Done,
        None,
    );

    Ok(outcome)
}

#[allow(clippy::too_many_arguments)]
async fn download_and_verify_one_file<F>(
    client: &Client,
    model_id: &str,
    file_spec: &ResolvedArtifactFile,
    part_path: &Path,
    cached_path: &Path,
    completed_bytes: u64,
    known_total_bytes: Option<u64>,
    cancel_token: &CancellationToken,
    on_progress: &mut F,
) -> Result<(String, u64, String), String>
where
    F: FnMut(ModelDownloadProgress) + Send,
{
    let mut source_errors = Vec::new();
    let mut verified_opt: Option<(String, u64, String)> = None;

    for (src_idx, source) in file_spec.candidates.iter().enumerate() {
        if cancel_token.is_cancelled() {
            let partial_len = fs::metadata(part_path).map(|m| m.len()).unwrap_or(0);
            emit_progress(
                on_progress,
                model_id,
                completed_bytes + partial_len,
                known_total_bytes,
                0,
                DownloadStage::Cancelled,
                None,
            );
            return Err(CANCELLED_ERROR.into());
        }

        if src_idx > 0 {
            let _ = fs::remove_file(part_path);
        }

        match download_single_artifact_from_source(
            client,
            &source.url,
            part_path,
            model_id,
            file_spec.expected_bytes,
            completed_bytes,
            known_total_bytes,
            cancel_token,
            on_progress,
        )
        .await
        {
            SourceAttemptOutcome::Downloaded { used_url, .. } => {
                match verify_single_artifact_file(
                    part_path,
                    file_spec.expected_bytes,
                    file_spec.expected_sha256.as_deref(),
                ) {
                    Ok((actual_len, actual_sha)) => {
                        verified_opt = Some((used_url, actual_len, actual_sha));
                        break;
                    }
                    Err(err) => {
                        let _ = fs::remove_file(part_path);
                        source_errors.push(format!("{}: {err}", source.name));
                    }
                }
            }
            SourceAttemptOutcome::Cancelled {
                downloaded_bytes,
                total_bytes,
            } => {
                emit_progress(
                    on_progress,
                    model_id,
                    downloaded_bytes,
                    total_bytes.or(known_total_bytes),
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

    let Some((used_url, actual_len, actual_sha)) = verified_opt else {
        let partial_len = fs::metadata(part_path).map(|m| m.len()).unwrap_or(0);
        let msg = format!(
            "文件 {} 所有下载源均失败（已保留临时文件供重试）：{}",
            file_spec.relative_path,
            source_errors.join("；")
        );
        emit_progress(
            on_progress,
            model_id,
            completed_bytes + partial_len,
            known_total_bytes,
            0,
            DownloadStage::Error,
            Some(msg.clone()),
        );
        return Err(msg);
    };

    fs::rename(part_path, cached_path).map_err(|e| {
        let msg = format!("提交已校验临时文件失败: {e}");
        emit_progress(
            on_progress,
            model_id,
            completed_bytes + actual_len,
            known_total_bytes,
            0,
            DownloadStage::Error,
            Some(msg.clone()),
        );
        msg
    })?;

    Ok((used_url, actual_len, actual_sha))
}

fn stage_and_install_multifile_package(
    models_dir: &Path,
    model_id: &str,
    completed_files: &[CompletedArtifactFile],
) -> Result<DownloadModelOutcome, String> {
    let staging_root = models_dir.join(STAGING_SUBDIR);
    let staging_dir = staging_root.join(format!("{model_id}-{}", Uuid::new_v4()));
    fs::create_dir_all(&staging_dir).map_err(|e| format!("创建临时暂存目录失败: {e}"))?;
    let mut staging_guard = DirCleanupGuard::new(staging_dir.clone());

    for item in completed_files {
        let dest = staging_dir.join(&item.relative_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建模型包子目录失败: {e}"))?;
        }
        fs::copy(&item.cached_path, &dest)
            .map_err(|e| format!("复制模型包文件 {} 失败: {e}", item.relative_path))?;
    }

    let weight_files = find_valid_weight_files(&staging_dir);
    let Some(first_weight) = weight_files.first() else {
        return Err("模型包中未包含有效的非空模型包文件（.onnx / .gguf / .bin）".into());
    };
    let primary_rel = relative_unix_path(&staging_dir, first_weight);

    let primary_entry = completed_files
        .iter()
        .find(|f| f.relative_path == primary_rel);

    let primary_sha = match primary_entry {
        Some(entry) => entry.sha256.clone(),
        None => compute_file_sha256(first_weight)?,
    };
    let primary_source_url = primary_entry.and_then(|e| e.used_source_url.clone());

    let verification_status = match primary_entry.and_then(|e| e.expected_sha256.as_deref()) {
        Some(expected) if primary_sha.eq_ignore_ascii_case(expected) => VerificationStatus::Verified,
        _ => VerificationStatus::UnverifiedCustom,
    };

    let metadata = InstalledModelMetadata {
        model_id: model_id.to_string(),
        install_origin: InstallOrigin::Downloaded,
        verification_status,
        sha256: Some(primary_sha),
        primary_file: primary_rel.clone(),
        installed_at: current_utc_iso8601(),
        source_url: primary_source_url,
    };
    write_installed_metadata(&staging_dir, &metadata)?;

    let target_dir = models_dir.join(model_id);
    atomic_replace_dir(&staging_dir, &target_dir, &staging_root, model_id)?;
    staging_guard.disarm();

    let primary_file_path = target_dir.join(&primary_rel);
    Ok(DownloadModelOutcome {
        model_dir: target_dir,
        primary_file_path,
        metadata,
    })
}
