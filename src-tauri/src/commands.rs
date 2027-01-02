use crate::crypto::{decrypt_wmap, encrypt_wmap_with_meta};
use crate::domain::{
    AppSettings, BatchOperationProgress, BatchRedactionOutput, BurnSessionReport,
    ComputePreference, CustomTag, DictBackupSummary, DictGroup, DictionaryProfile, DocInput,
    DocRestoreResult,
    DocumentMetadataSummary, ExportAuditSummary, HardwareAccelerationInfo, LayerHitStats,
    LoadedDictionaryProfile, MappingEntry, MappingHistoryStorage, OfflineModelInfo,
    ProfilesBootstrapResult, RedactionProfile, RedactionProfileSummary, RuleConfig,
};
use crate::feedback::{
    inspect_feedback_files, submit_feedback, FeedbackSubmission, InspectedFeedbackFile,
    FEEDBACK_ENDPOINT,
};
use crate::formats::audit::{
    audit_exported_file, audit_short_numbers, build_export_audit_summary, format_audit_report_markdown,
};
use crate::formats::legacy::{
    batch_convert_legacy_copies, clear_used_converters, probe_legacy_converters,
    BatchConvertOptions, BatchLegacyConvertResult, LegacyConverterCapability,
};
use crate::formats::{
    export_document_with_full_options, export_ext, inspect_document_metadata,
    is_legacy_office_extension, load_document_fast,
    open_directory_in_file_manager, open_document_with_default_app, reveal_in_file_manager,
    LoadedFile, OfficeTransformOptions,
};
use crate::mapping_history::{
    clear_all_mapping_history, get_mapping_history_stats, match_mapping_history_with_policy,
    purge_disk_mapping_history, record_mapping_history_with_policy, MappingHistoryStats,
    MatchedMappingHistory,
};
use crate::profiles::{
    bootstrap_profiles, create_pre_upgrade_backup, create_profile, default_profiles_dir,
    delete_profile, get_profile, import_profile_from_file, list_dict_backups, list_profiles,
    rename_profile, replace_profile_with_snapshot, restore_dict_backup, save_profile,
    serialize_profile_for_export, DEFAULT_PROFILE_ID,
};
use crate::redactor::dictionary::{
    load_department_toml_from_path, parse_dict_dsl, parse_dict_dsl_cached, sanitize_custom_tags,
    DepartmentConfig, ImportedDepartmentConfig,
};
use crate::redactor::engine::{
    clear_onnx_doc_cache, redact_batch_with_models, MappingIndex, RowMappings,
};
use crate::redactor::hardware::{detect_hardware_acceleration, ExecutionContext};
use crate::redactor::model_adapter::{
    builtin_model_catalog, catalog_definitions_with_manifest, default_models_dir,
    uninstall_model_in_dir, validate_model_id,
};
use crate::redactor::model_downloader::{
    global_download_manager, MODEL_DOWNLOAD_PROGRESS_EVENT,
};
use crate::redactor::model_import::import_model_package_with_catalog;
use crate::redactor::session_registry::ModelSessionRegistry;
use crate::restore::{restore_document, Restorer, zero_residual_gate_passes};
use crate::settings::{
    load_dictionary_profile, load_settings, save_dictionary_profile, save_settings,
};
use crate::telemetry::{format_provider_label, SecurityStatus, TelemetryState};
use crate::updater::{
    check_for_update_tauri, global_updater, install_ready_update_tauri, UpdateStatus,
    APP_UPDATE_STATUS_EVENT,
};
use crate::wmap_discovery::{
    build_batch_dir_name, detect_batch_dir_for_restore, find_matching_wmaps_with_shared_dir,
    format_timestamp_with_seconds_now, is_reserved_export_subdir, is_wmap_path, unique_dir_path,
    WmapCandidate,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;
use tauri::{Emitter, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;

pub const QUICK_CLIPBOARD_ACTION_EVENT: &str = "quick-clipboard-action";

pub fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn trigger_quick_clipboard_action(app: &tauri::AppHandle, mode: &str) {
    show_main_window(app);
    let _ = app.emit(QUICK_CLIPBOARD_ACTION_EVENT, mode);
}

#[cfg(desktop)]
pub fn sync_global_shortcut(app: &tauri::AppHandle, enabled: bool, shortcut_str: &str) {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if !enabled {
        return;
    }
    let trimmed = shortcut_str.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Ok(parsed) = trimmed.parse::<Shortcut>() {
        let _ = gs.on_shortcut(parsed, move |app_handle, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                trigger_quick_clipboard_action(app_handle, "redact");
            }
        });
    }
}

pub const EXPORT_SUBDIR_REDACTED: &str = "脱敏稿";
pub const EXPORT_SUBDIR_RESTORED: &str = "已还原";
pub const EXPORT_SUBDIR_SHARED: &str = "共用词库与配置";
pub const EXPORT_SUBDIR_METADATA: &str = "映射与词库";
pub const WMAP_BATCH_FILENAME: &str = "【勿发AI】还原钥匙";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDirInfo {
    pub default_dir: String,
    pub effective_dir: String,
    pub shared_dir: String,
    pub is_custom: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStorageStats {
    pub batch_count: usize,
    pub total_bytes: u64,
    pub old_batch_count: usize,
    pub old_batch_bytes: u64,
    pub older_than_days: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupOldBatchesResult {
    pub moved_count: usize,
    pub freed_bytes: u64,
    pub failed_count: usize,
    pub remaining_batch_count: usize,
    pub remaining_bytes: u64,
}

fn default_app_docs_root() -> PathBuf {
    dirs::document_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("悟鸣文档脱敏专家")
}

fn default_export_dir() -> PathBuf {
    default_app_docs_root().join("导出")
}

fn default_save_as_dir() -> PathBuf {
    dirs::desktop_dir()
        .or_else(dirs::document_dir)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn default_shared_dir() -> PathBuf {
    default_app_docs_root().join(EXPORT_SUBDIR_SHARED)
}

fn normalize_custom_export_dir(raw: Option<&str>) -> Option<PathBuf> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

fn resolve_export_root_dir_from_settings(settings: &AppSettings) -> (PathBuf, bool) {
    if let Some(custom) = normalize_custom_export_dir(settings.custom_export_dir.as_deref()) {
        (custom, true)
    } else {
        (default_export_dir(), false)
    }
}

fn resolve_export_root_dir() -> PathBuf {
    let settings = load_settings().unwrap_or_default();
    resolve_export_root_dir_from_settings(&settings).0
}

fn resolve_export_subdir(subdir: &str) -> PathBuf {
    resolve_export_root_dir().join(subdir)
}

fn unique_output_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let clean_ext = ext.trim_start_matches('.');
    let make_name = |suffix: Option<usize>| -> String {
        match (suffix, clean_ext.is_empty()) {
            (None, true) => stem.to_string(),
            (None, false) => format!("{stem}.{clean_ext}"),
            (Some(n), true) => format!("{stem} ({n})"),
            (Some(n), false) => format!("{stem} ({n}).{clean_ext}"),
        }
    };

    let candidate = dir.join(make_name(None));
    if !candidate.exists() {
        return candidate;
    }

    for n in 2..=9999 {
        let next = dir.join(make_name(Some(n)));
        if !next.exists() {
            return next;
        }
    }

    dir.join(make_name(Some(10000)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedactBatchRequest {
    pub docs: Vec<DocInput>,
    pub whitelist: Vec<String>,
    pub dict_raw: String,
    pub auto_dict_terms: Vec<String>,
    pub rules: RuleConfig,
    pub offline_model_enabled: bool,
    #[serde(default)]
    pub enabled_model_ids: Option<Vec<String>>,
    #[serde(default)]
    pub compute_preference: Option<ComputePreference>,
    #[serde(default)]
    pub session_terms: Vec<DictGroup>,
}

#[tauri::command]
pub async fn cmd_redact_batch(req: RedactBatchRequest) -> Result<BatchRedactionOutput, String> {
    tauri::async_runtime::spawn_blocking(move || run_redact_batch(req))
        .await
        .map_err(|e| format!("脱敏任务执行异常：{e}"))
}

fn run_redact_batch(req: RedactBatchRequest) -> BatchRedactionOutput {
    let started = Instant::now();
    let auto_set: HashSet<String> = req.auto_dict_terms.into_iter().collect();
    let groups = parse_dict_dsl_cached(&req.dict_raw, &auto_set);
    let saved_settings = load_settings().unwrap_or_default();
    let enabled_model_ids = req
        .enabled_model_ids
        .unwrap_or(saved_settings.enabled_model_ids);
    let compute_preference = req
        .compute_preference
        .unwrap_or(saved_settings.compute_preference);
    let hw_info = detect_hardware_acceleration(compute_preference);
    let execution_context = ExecutionContext::from(&hw_info);

    let output = redact_batch_with_models(
        &req.docs,
        &req.whitelist,
        &groups,
        &req.rules,
        req.offline_model_enabled,
        &enabled_model_ids,
        &default_models_dir(),
        &execution_context,
        ModelSessionRegistry::global(),
        &req.session_terms,
    );

    let elapsed_ms = started.elapsed().as_millis() as u64;
    let mut total_layers = LayerHitStats::default();
    for res in &output.results {
        total_layers.dict_count += res.layer_stats.dict_count;
        total_layers.regex_count += res.layer_stats.regex_count;
        total_layers.model_count += res.layer_stats.model_count;
        total_layers.low_confidence_count += res.layer_stats.low_confidence_count;
    }

    let (active_model_name, active_backend) = if !req.offline_model_enabled || enabled_model_ids.is_empty() {
        ("未启用模型".to_string(), "未启用模型".to_string())
    } else {
        let catalog = builtin_model_catalog();
        let active_names: Vec<String> = enabled_model_ids
            .iter()
            .filter_map(|id| {
                catalog
                    .iter()
                    .find(|m| m.id == *id && m.installed && m.engine_ready)
                    .map(|m| m.name.clone())
            })
            .collect();
        let model_label = if active_names.is_empty() {
            "未启用模型".to_string()
        } else if active_names.len() == 1 {
            active_names[0].clone()
        } else {
            format!("{} 等 {} 个模型", active_names[0], active_names.len())
        };
        let backend_label = if !output.active_inference_backends.is_empty() {
            let mut labels: Vec<&str> = output
                .active_inference_backends
                .iter()
                .map(|b| format_provider_label(b.active_provider))
                .collect();
            labels.dedup();
            labels.join(" / ")
        } else if active_names.is_empty() {
            "未启用模型".to_string()
        } else {
            "CPU".to_string()
        };
        (model_label, backend_label)
    };

    TelemetryState::global().record_redaction_run(
        elapsed_ms,
        total_layers,
        active_model_name,
        active_backend,
    );

    output
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreDocRequest {
    pub doc_id: String,
    pub ai_text: String,
    pub mappings: Vec<MappingEntry>,
    pub fuzzy_confirmed: bool,
}

#[tauri::command]
pub fn cmd_restore_batch(
    docs: Vec<RestoreDocRequest>,
) -> Vec<DocRestoreResult> {
    docs.iter()
        .map(|d| restore_document(&d.doc_id, &d.ai_text, &d.mappings, d.fuzzy_confirmed))
        .collect()
}

pub(crate) fn format_load_error_with_path(path: &Path, err: String) -> String {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名文档");
    for code in ["PSEUDO_DOC_RTF", "PSEUDO_DOC_HTML", "PSEUDO_DOC_XML"] {
        let prefix = format!("[{code}] ");
        if let Some(rest) = err.strip_prefix(&prefix) {
            return format!("[{code}|{}] {name}：{rest}", path.to_string_lossy());
        }
    }
    format!("{name}：{err}")
}

fn load_document_with_name_on_err(path: &Path) -> Result<LoadedFile, String> {
    load_document_fast(path).map_err(|err| format_load_error_with_path(path, err))
}

pub const LEGACY_CONVERT_PROGRESS_EVENT: &str = "legacy-convert-progress";
pub const FILE_LOAD_PROGRESS_EVENT: &str = "file-load-progress";
pub const EXPORT_PROGRESS_EVENT: &str = "export-progress";

static LEGACY_CONVERT_CANCEL: std::sync::LazyLock<std::sync::Arc<std::sync::atomic::AtomicBool>> =
    std::sync::LazyLock::new(|| std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));

static FILE_LOAD_CANCEL: std::sync::LazyLock<std::sync::Arc<std::sync::atomic::AtomicBool>> =
    std::sync::LazyLock::new(|| std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));

static EXPORT_CANCEL: std::sync::LazyLock<std::sync::Arc<std::sync::atomic::AtomicBool>> =
    std::sync::LazyLock::new(|| std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadFilesBatchResult {
    pub items: Vec<Result<LoadedFile, String>>,
    pub cancelled: bool,
}

#[tauri::command(async)]
pub fn cmd_probe_legacy_converters() -> LegacyConverterCapability {
    probe_legacy_converters()
}

#[tauri::command(async)]
pub fn cmd_batch_convert_legacy(
    app: tauri::AppHandle,
    paths: Vec<String>,
    save_copies_to_source_subfolder: Option<bool>,
) -> BatchLegacyConvertResult {
    let cancel = LEGACY_CONVERT_CANCEL.clone();
    cancel.store(false, std::sync::atomic::Ordering::Relaxed);
    let path_bufs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    batch_convert_legacy_copies(
        &path_bufs,
        BatchConvertOptions {
            save_copies_to_source_subfolder: save_copies_to_source_subfolder.unwrap_or(false),
            allow_builtin_fallback: false,
        },
        cancel,
        |progress| {
            let _ = app.emit(LEGACY_CONVERT_PROGRESS_EVENT, &progress);
        },
    )
}

#[tauri::command]
pub fn cmd_cancel_legacy_convert() {
    LEGACY_CONVERT_CANCEL.store(true, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
pub fn cmd_cancel_load_files() {
    FILE_LOAD_CANCEL.store(true, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
pub fn cmd_cancel_export() {
    EXPORT_CANCEL.store(true, std::sync::atomic::Ordering::Relaxed);
}

pub fn run_load_files_with_progress<F>(
    paths: Vec<String>,
    skip_restored: bool,
    cancel: &std::sync::atomic::AtomicBool,
    mut on_progress: F,
) -> LoadFilesBatchResult
where
    F: FnMut(BatchOperationProgress),
{
    let mut results: Vec<Result<LoadedFile, String>> = Vec::new();
    let mut seen = HashSet::new();
    let mut file_targets: Vec<PathBuf> = Vec::new();

    for raw in paths {
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            on_progress(BatchOperationProgress {
                op: "load".into(),
                current: 0,
                total: 0,
                file_name: String::new(),
                stage: "cancelled".into(),
                done: true,
                cancelled: true,
            });
            return LoadFilesBatchResult {
                items: Vec::new(),
                cancelled: true,
            };
        }
        let path = Path::new(&raw);
        if path.is_dir() {
            let files =
                crate::formats::collect_supported_files_in_dir_with_options(path, skip_restored);
            if files.is_empty() {
                let dir_name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&raw);
                results.push(Err(format!("文件夹「{dir_name}」中未找到支持的文档文件")));
                continue;
            }
            for file in files {
                let key = file.to_string_lossy().into_owned();
                if seen.insert(key) {
                    file_targets.push(file);
                }
            }
        } else if seen.insert(raw.clone()) {
            file_targets.push(path.to_path_buf());
        }
    }

    let total = file_targets.len();
    for (idx, file) in file_targets.iter().enumerate() {
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            on_progress(BatchOperationProgress {
                op: "load".into(),
                current: idx,
                total,
                file_name: file
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string(),
                stage: "cancelled".into(),
                done: true,
                cancelled: true,
            });
            return LoadFilesBatchResult {
                items: Vec::new(),
                cancelled: true,
            };
        }
        let file_name = file
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("未命名文档")
            .to_string();
        on_progress(BatchOperationProgress {
            op: "load".into(),
            current: idx + 1,
            total,
            file_name: file_name.clone(),
            stage: "loading".into(),
            done: false,
            cancelled: false,
        });
        let loaded = load_document_with_name_on_err(file);
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            on_progress(BatchOperationProgress {
                op: "load".into(),
                current: idx + 1,
                total,
                file_name,
                stage: "cancelled".into(),
                done: true,
                cancelled: true,
            });
            return LoadFilesBatchResult {
                items: Vec::new(),
                cancelled: true,
            };
        }
        results.push(loaded);
    }

    on_progress(BatchOperationProgress {
        op: "load".into(),
        current: total,
        total,
        file_name: String::new(),
        stage: "done".into(),
        done: true,
        cancelled: false,
    });

    LoadFilesBatchResult {
        items: results,
        cancelled: false,
    }
}

// Run file loading off the UI & async worker threads, emitting per-file progress and respecting cancel.
#[tauri::command]
pub async fn cmd_load_files(
    app: tauri::AppHandle,
    paths: Vec<String>,
    skip_restored_subdir: Option<bool>,
) -> Result<LoadFilesBatchResult, String> {
    let skip_restored = skip_restored_subdir.unwrap_or(false);
    let cancel = FILE_LOAD_CANCEL.clone();
    cancel.store(false, std::sync::atomic::Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        run_load_files_with_progress(paths, skip_restored, &cancel, |progress| {
            let _ = app.emit(FILE_LOAD_PROGRESS_EVENT, &progress);
        })
    })
    .await
    .map_err(|e| format!("批量导入任务执行异常：{e}"))
}

#[tauri::command(async)]
pub fn cmd_find_wmaps_in_dirs(paths: Vec<String>) -> Vec<String> {
    let mut found: Vec<(PathBuf, u128)> = Vec::new();
    let mut seen = HashSet::new();

    for raw in paths {
        let path = Path::new(&raw);
        if path.is_file() && is_wmap_path(path) {
            let key = path.to_string_lossy().into_owned();
            if seen.insert(key) {
                let mtime = fs::metadata(path)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                found.push((path.to_path_buf(), mtime));
            }
            continue;
        }
        if !path.is_dir() {
            continue;
        }
        let mut dirs_to_check = vec![path.to_path_buf()];
        if let Some(parent) = path.parent() {
            if parent.is_dir() {
                dirs_to_check.push(parent.to_path_buf());
            }
        }
        for dir in dirs_to_check {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_file() || !is_wmap_path(&p) {
                    continue;
                }
                let key = p.to_string_lossy().into_owned();
                if !seen.insert(key) {
                    continue;
                }
                let mtime = entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                found.push((p, mtime));
            }
        }
    }

    found.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    found
        .into_iter()
        .map(|(p, _)| p.to_string_lossy().into_owned())
        .collect()
}

#[tauri::command(async)]
pub fn cmd_inspect_documents_metadata(paths: Vec<String>) -> Vec<DocumentMetadataSummary> {
    paths
        .iter()
        .map(|p| inspect_document_metadata(Path::new(p)))
        .collect()
}

#[tauri::command]
pub fn cmd_read_clipboard_text(app: tauri::AppHandle) -> Result<String, String> {
    app.clipboard()
        .read_text()
        .map_err(|e| format!("读取系统剪贴板失败: {e}"))
}

#[tauri::command]
pub fn cmd_write_clipboard_text(app: tauri::AppHandle, text: String) -> Result<(), String> {
    app.clipboard()
        .write_text(text)
        .map_err(|e| format!("写入系统剪贴板失败: {e}"))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRedactedItem {
    pub name: String,
    pub ext: String,
    pub source_path: Option<String>,
    pub redacted_text: String,
    #[serde(default)]
    pub custom_output_stem: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRedactedRequest {
    pub items: Vec<ExportRedactedItem>,
    pub mappings: Vec<MappingEntry>,
    pub auto_open_folder: bool,
    #[serde(default)]
    pub rules: Option<RuleConfig>,
    #[serde(default)]
    pub whitelist: Option<Vec<String>>,
    #[serde(default)]
    pub scrub_office_metadata: Option<bool>,
    #[serde(default)]
    pub redact_export_filename: Option<bool>,
    #[serde(default)]
    pub run_post_export_audit: Option<bool>,
}

fn is_windows_reserved_stem(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    matches!(lower.as_str(), "con" | "prn" | "aux" | "nul")
        || (lower.len() == 4
            && (lower.starts_with("com") || lower.starts_with("lpt"))
            && matches!(lower.as_bytes()[3], b'1'..=b'9'))
}

pub(crate) fn sanitize_export_filename_stem(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ');
    if trimmed.is_empty() {
        return "文档".to_string();
    }
    let truncated: String = trimmed.chars().take(120).collect();
    let final_stem = truncated.trim_end_matches(|c| c == '.' || c == ' ');
    if final_stem.is_empty() {
        return "文档".to_string();
    }
    if is_windows_reserved_stem(final_stem) {
        format!("_{final_stem}")
    } else {
        final_stem.to_string()
    }
}

pub(crate) fn resolve_redacted_output_stem(
    item_name: &str,
    custom_output_stem: Option<&str>,
    redact_filename: bool,
    replacer: &dyn Fn(&str) -> String,
) -> String {
    if let Some(custom) = custom_output_stem.map(str::trim).filter(|s| !s.is_empty()) {
        return sanitize_export_filename_stem(custom);
    }
    let orig_stem = Path::new(item_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("文档");
    if redact_filename {
        sanitize_export_filename_stem(&replacer(orig_stem))
    } else {
        sanitize_export_filename_stem(orig_stem)
    }
}

pub(crate) fn resolve_restored_output_stem(
    item_name: &str,
    restore_fn: &dyn Fn(&str) -> String,
) -> String {
    let orig_stem = Path::new(item_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("文档");
    let stripped = orig_stem.strip_suffix("_已脱敏").unwrap_or(orig_stem);
    let restored = restore_fn(stripped);
    sanitize_export_filename_stem(&restored)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSummary {
    pub output_dir: String,
    pub exported_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audit: Option<ExportAuditSummary>,
    #[serde(default)]
    pub cancelled: bool,
}

fn export_document_atomically(
    source_path: Option<&Path>,
    ext: &str,
    transformed_text: &str,
    transform_fn: &dyn Fn(&str) -> String,
    output_path: &Path,
    opts: OfficeTransformOptions,
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<Option<crate::formats::OfficeTransformStats>, String> {
    if cancel.load(std::sync::atomic::Ordering::Relaxed) {
        return Ok(None);
    }
    let parent = output_path
        .parent()
        .ok_or_else(|| "导出路径缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
    let file_name = output_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("output");
    let tmp_path = parent.join(format!(
        ".{file_name}.{}.wuming.tmp",
        uuid::Uuid::new_v4()
    ));

    let write_res = export_document_with_full_options(
        source_path,
        ext,
        transformed_text,
        transform_fn,
        &tmp_path,
        opts,
    );

    match write_res {
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            Err(err)
        }
        Ok(stats) => {
            if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = fs::remove_file(&tmp_path);
                return Ok(None);
            }
            if let Err(err) = fs::rename(&tmp_path, output_path) {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("提交导出文件失败: {err}"));
            }
            Ok(Some(stats))
        }
    }
}

pub(crate) fn run_export_redacted_with_progress<F>(
    req: ExportRedactedRequest,
    export_root: &Path,
    cancel: &std::sync::atomic::AtomicBool,
    mut on_progress: F,
) -> Result<ExportSummary, String>
where
    F: FnMut(BatchOperationProgress),
{
    fs::create_dir_all(export_root).map_err(|e| format!("创建导出目录失败: {e}"))?;

    let saved_settings = load_settings().unwrap_or_default();
    let active_rules = req.rules.unwrap_or_default();
    let scrub_metadata = req
        .scrub_office_metadata
        .unwrap_or(saved_settings.scrub_office_metadata);
    let redact_filename = req
        .redact_export_filename
        .unwrap_or(saved_settings.redact_export_filename);
    let run_audit = req
        .run_post_export_audit
        .unwrap_or(saved_settings.post_export_audit_enabled);
    let whitelist_set: HashSet<String> = req
        .whitelist
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    // Context-aware single-pass replacer: prevents bare amount numbers (e.g. "100" from "100万元")
    // from corrupting unrelated numbers like "100%", "1000", or "第100条" in DOCX/XLSX XML.
    let index = MappingIndex::new(&req.mappings, &active_rules, &whitelist_set);
    let replacer = |text: &str| -> String { index.apply(text) };

    let effective_stems: Vec<String> = req
        .items
        .iter()
        .map(|item| {
            resolve_redacted_output_stem(
                &item.name,
                item.custom_output_stem.as_deref(),
                redact_filename,
                &replacer,
            )
        })
        .collect();
    let batch_name = build_batch_dir_name(&effective_stems);
    let batch_dir = unique_dir_path(export_root, &batch_name);
    let out_dir = batch_dir.join(EXPORT_SUBDIR_REDACTED);
    fs::create_dir_all(&out_dir).map_err(|e| format!("创建批次导出目录失败: {e}"))?;

    let row_mappings = RowMappings::new(&index);
    let transform_opts = OfficeTransformOptions {
        row_mappings: Some(&row_mappings),
        ..OfficeTransformOptions::for_redaction(scrub_metadata)
    };
    let total = req.items.len();
    let mut exported_paths = Vec::new();
    let mut created_files: Vec<PathBuf> = Vec::new();
    let mut audit_files = Vec::new();

    let cleanup_cancelled_batch = |created: &[PathBuf], batch_dir: &Path| {
        for p in created {
            let _ = fs::remove_file(p);
        }
        let _ = fs::remove_dir_all(batch_dir);
    };

    for (idx, (item, effective_stem)) in req.items.iter().zip(effective_stems.iter()).enumerate() {
        let target_ext = export_ext(&item.ext);
        let out_file_name = format!("{effective_stem}_已脱敏.{target_ext}");
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            cleanup_cancelled_batch(&created_files, &batch_dir);
            on_progress(BatchOperationProgress {
                op: "export_redacted".into(),
                current: idx,
                total,
                file_name: out_file_name,
                stage: "cancelled".into(),
                done: true,
                cancelled: true,
            });
            return Ok(ExportSummary {
                output_dir: out_dir.to_string_lossy().to_string(),
                exported_paths: Vec::new(),
                batch_dir: None,
                audit: None,
                cancelled: true,
            });
        }

        on_progress(BatchOperationProgress {
            op: "export_redacted".into(),
            current: idx + 1,
            total,
            file_name: out_file_name.clone(),
            stage: "writing".into(),
            done: false,
            cancelled: false,
        });

        let out_path = unique_output_path(&out_dir, &format!("{effective_stem}_已脱敏"), target_ext);
        let maybe_stats = match export_document_atomically(
            item.source_path.as_deref().map(Path::new),
            &item.ext,
            &item.redacted_text,
            &replacer,
            &out_path,
            transform_opts,
            cancel,
        ) {
            Ok(v) => v,
            Err(err) => {
                cleanup_cancelled_batch(&created_files, &batch_dir);
                return Err(err);
            }
        };

        let Some(stats) = maybe_stats else {
            cleanup_cancelled_batch(&created_files, &batch_dir);
            on_progress(BatchOperationProgress {
                op: "export_redacted".into(),
                current: idx + 1,
                total,
                file_name: out_file_name,
                stage: "cancelled".into(),
                done: true,
                cancelled: true,
            });
            return Ok(ExportSummary {
                output_dir: out_dir.to_string_lossy().to_string(),
                exported_paths: Vec::new(),
                batch_dir: None,
                audit: None,
                cancelled: true,
            });
        };

        created_files.push(out_path.clone());

        if run_audit {
            if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                cleanup_cancelled_batch(&created_files, &batch_dir);
                on_progress(BatchOperationProgress {
                    op: "export_redacted".into(),
                    current: idx + 1,
                    total,
                    file_name: out_file_name,
                    stage: "cancelled".into(),
                    done: true,
                    cancelled: true,
                });
                return Ok(ExportSummary {
                    output_dir: out_dir.to_string_lossy().to_string(),
                    exported_paths: Vec::new(),
                    batch_dir: None,
                    audit: None,
                    cancelled: true,
                });
            }
            on_progress(BatchOperationProgress {
                op: "export_redacted".into(),
                current: idx + 1,
                total,
                file_name: out_file_name.clone(),
                stage: "auditing".into(),
                done: false,
                cancelled: false,
            });
            let mut audit = audit_exported_file(&out_path, &req.mappings, &whitelist_set, stats);
            audit.residuals.extend(audit_short_numbers(
                &out_path,
                &req.mappings,
                &active_rules,
                &whitelist_set,
            ));
            audit_files.push(audit);
        }
        exported_paths.push(out_path.to_string_lossy().to_string());
    }

    let audit = if run_audit {
        let summary = build_export_audit_summary(audit_files);
        TelemetryState::global().record_export_audit(summary.clone());
        Some(summary)
    } else {
        None
    };

    on_progress(BatchOperationProgress {
        op: "export_redacted".into(),
        current: total,
        total,
        file_name: String::new(),
        stage: "done".into(),
        done: true,
        cancelled: false,
    });

    // Only auto-open Finder/Explorer when audit passed (or audit disabled) so residual alerts stay visible.
    let audit_ok = audit.as_ref().map_or(true, |a| a.passed);
    if req.auto_open_folder && audit_ok {
        if let Some(first) = exported_paths.first() {
            let _ = reveal_in_file_manager(Path::new(first));
        }
    }

    Ok(ExportSummary {
        output_dir: out_dir.to_string_lossy().to_string(),
        exported_paths,
        batch_dir: Some(batch_dir.to_string_lossy().to_string()),
        audit,
        cancelled: false,
    })
}

#[tauri::command]
pub async fn cmd_export_redacted(
    app: tauri::AppHandle,
    req: ExportRedactedRequest,
) -> Result<ExportSummary, String> {
    let cancel = EXPORT_CANCEL.clone();
    cancel.store(false, std::sync::atomic::Ordering::Relaxed);
    let export_root = resolve_export_root_dir();
    tauri::async_runtime::spawn_blocking(move || {
        run_export_redacted_with_progress(req, &export_root, &cancel, |progress| {
            let _ = app.emit(EXPORT_PROGRESS_EVENT, &progress);
        })
    })
    .await
    .map_err(|e| format!("批量导出任务执行异常：{e}"))?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRestoredItem {
    pub doc_id: String,
    pub name: String,
    pub ext: String,
    pub source_path: Option<String>,
    pub ai_text: String,
    pub fuzzy_confirmed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRestoredRequest {
    pub items: Vec<ExportRestoredItem>,
    pub mappings: Vec<MappingEntry>,
    pub auto_open_folder: bool,
    #[serde(default)]
    pub target_batch_dir: Option<String>,
    #[serde(default)]
    pub target_dir: Option<String>,
    #[serde(default)]
    pub target_path: Option<String>,
}

pub(crate) fn run_export_restored_with_progress<F>(
    req: ExportRestoredRequest,
    fallback_out_dir: &Path,
    cancel: &std::sync::atomic::AtomicBool,
    mut on_progress: F,
) -> Result<ExportSummary, String>
where
    F: FnMut(BatchOperationProgress),
{
    let results: Vec<DocRestoreResult> = req
        .items
        .iter()
        .map(|i| restore_document(&i.doc_id, &i.ai_text, &req.mappings, i.fuzzy_confirmed))
        .collect();

    if !zero_residual_gate_passes(&results) {
        return Err("存在未确认的疑似被 AI 改写标记，已拦截批量导出，请先复核确认。".into());
    }

    // Without a key the output equals the input. Synthetic text shows no placeholder to detect.
    if req.mappings.is_empty() {
        return Err("还没载入钥匙，载入后才能还原和导出。".into());
    }

    let explicit_target_path = req
        .target_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let explicit_target_dir = req
        .target_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    let resolved_batch_dir = req
        .target_batch_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir() && !is_reserved_export_subdir(p))
        .or_else(|| {
            req.items.iter().find_map(|item| {
                item.source_path
                    .as_deref()
                    .and_then(|p| detect_batch_dir_for_restore(Path::new(p)))
                    .filter(|p| !is_reserved_export_subdir(p))
            })
        });

    let out_dir = if let Some(ref exact_path) = explicit_target_path {
        exact_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| fallback_out_dir.to_path_buf())
    } else if let Some(ref custom_dir) = explicit_target_dir {
        custom_dir.clone()
    } else if let Some(ref batch_dir) = resolved_batch_dir {
        batch_dir.join(EXPORT_SUBDIR_RESTORED)
    } else {
        fallback_out_dir.to_path_buf()
    };
    fs::create_dir_all(&out_dir).map_err(|e| format!("创建导出目录失败: {e}"))?;

    let restorer = Restorer::new(&req.mappings);
    let total = req.items.len();
    let mut exported_paths = Vec::new();
    let mut created_files: Vec<PathBuf> = Vec::new();

    for (idx, (item, res)) in req.items.iter().zip(results.iter()).enumerate() {
        let target_ext = export_ext(&item.ext);
        let confirmed = item.fuzzy_confirmed;
        let restore_fn = |chunk: &str| -> String {
            restorer.restore(&item.doc_id, chunk, confirmed).restored_text
        };
        let restored_stem = resolve_restored_output_stem(&item.name, &restore_fn);
        let out_path = if total == 1 {
            if let Some(ref exact_path) = explicit_target_path {
                exact_path.clone()
            } else {
                unique_output_path(&out_dir, &format!("{restored_stem}_已还原"), target_ext)
            }
        } else {
            unique_output_path(&out_dir, &format!("{restored_stem}_已还原"), target_ext)
        };
        let out_file_name = out_path
            .file_name()
            .and_then(|n| n.to_str())
            .map(String::from)
            .unwrap_or_else(|| format!("{restored_stem}_已还原.{target_ext}"));

        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            for p in &created_files {
                let _ = fs::remove_file(p);
            }
            on_progress(BatchOperationProgress {
                op: "export_restored".into(),
                current: idx,
                total,
                file_name: out_file_name,
                stage: "cancelled".into(),
                done: true,
                cancelled: true,
            });
            return Ok(ExportSummary {
                output_dir: out_dir.to_string_lossy().to_string(),
                exported_paths: Vec::new(),
                batch_dir: resolved_batch_dir.map(|p| p.to_string_lossy().to_string()),
                audit: None,
                cancelled: true,
            });
        }

        on_progress(BatchOperationProgress {
            op: "export_restored".into(),
            current: idx + 1,
            total,
            file_name: out_file_name.clone(),
            stage: "writing".into(),
            done: false,
            cancelled: false,
        });

        let maybe_stats = match export_document_atomically(
            item.source_path.as_deref().map(Path::new),
            &item.ext,
            &res.restored_text,
            &restore_fn,
            &out_path,
            OfficeTransformOptions::for_restoration(),
            cancel,
        ) {
            Ok(v) => v,
            Err(err) => {
                for p in &created_files {
                    let _ = fs::remove_file(p);
                }
                return Err(err);
            }
        };

        if maybe_stats.is_none() {
            for p in &created_files {
                let _ = fs::remove_file(p);
            }
            on_progress(BatchOperationProgress {
                op: "export_restored".into(),
                current: idx + 1,
                total,
                file_name: out_file_name,
                stage: "cancelled".into(),
                done: true,
                cancelled: true,
            });
            return Ok(ExportSummary {
                output_dir: out_dir.to_string_lossy().to_string(),
                exported_paths: Vec::new(),
                batch_dir: resolved_batch_dir.map(|p| p.to_string_lossy().to_string()),
                audit: None,
                cancelled: true,
            });
        }

        created_files.push(out_path.clone());
        exported_paths.push(out_path.to_string_lossy().to_string());
    }

    on_progress(BatchOperationProgress {
        op: "export_restored".into(),
        current: total,
        total,
        file_name: String::new(),
        stage: "done".into(),
        done: true,
        cancelled: false,
    });

    if req.auto_open_folder {
        if let Some(first) = exported_paths.first() {
            let _ = reveal_in_file_manager(Path::new(first));
        }
    }

    Ok(ExportSummary {
        output_dir: out_dir.to_string_lossy().to_string(),
        exported_paths,
        batch_dir: resolved_batch_dir.map(|p| p.to_string_lossy().to_string()),
        audit: None,
        cancelled: false,
    })
}

#[tauri::command]
pub async fn cmd_export_restored(
    app: tauri::AppHandle,
    req: ExportRestoredRequest,
) -> Result<ExportSummary, String> {
    let cancel = EXPORT_CANCEL.clone();
    cancel.store(false, std::sync::atomic::Ordering::Relaxed);
    let fallback_out_dir = resolve_export_subdir(EXPORT_SUBDIR_RESTORED);
    tauri::async_runtime::spawn_blocking(move || {
        run_export_restored_with_progress(req, &fallback_out_dir, &cancel, |progress| {
            let _ = app.emit(EXPORT_PROGRESS_EVENT, &progress);
        })
    })
    .await
    .map_err(|e| format!("还原导出任务执行异常：{e}"))?
}

#[tauri::command(async)]
pub fn cmd_export_wmap(
    mappings: Vec<MappingEntry>,
    passphrase: String,
    auto_open_folder: bool,
    target_dir: Option<String>,
    target_path: Option<String>,
    doc_stems: Option<Vec<String>>,
) -> Result<String, String> {
    let resolved_target_path = target_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let resolved_target_dir = target_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let batch_dir_name = resolved_target_dir
        .as_ref()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .map(|s| s.to_string());
    let stems = doc_stems.unwrap_or_default();
    let encrypted = encrypt_wmap_with_meta(&mappings, &passphrase, &stems, batch_dir_name)
        .map_err(|e| e.to_string())?;

    let path = if let Some(explicit_path) = resolved_target_path {
        if let Some(parent) = explicit_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建导出目录失败: {e}"))?;
        }
        explicit_path
    } else if let Some(dir) = resolved_target_dir {
        fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败: {e}"))?;
        unique_output_path(&dir, WMAP_BATCH_FILENAME, "wmap")
    } else {
        let out_dir = default_save_as_dir();
        fs::create_dir_all(&out_dir).map_err(|e| format!("创建导出目录失败: {e}"))?;
        let ts = format_timestamp_with_seconds_now();
        unique_output_path(
            &out_dir,
            &format!("还原钥匙_{}条_{ts}", mappings.len()),
            "wmap",
        )
    };
    crate::settings::atomic_write_bytes_with_retry(&path, encrypted.as_bytes(), ".wmap", |from, to| {
        fs::rename(from, to)
    })
    .map_err(|e| format!("保存 .wmap 失败: {e}"))?;
    if auto_open_folder {
        let _ = reveal_in_file_manager(&path);
    }
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn cmd_record_mapping_history(
    mappings: Vec<MappingEntry>,
    source: Option<String>,
) -> Result<usize, String> {
    let policy = load_settings()
        .unwrap_or_default()
        .mapping_history_storage;
    record_mapping_history_with_policy(mappings, source.as_deref().unwrap_or("剪贴板速脱"), policy)
}

#[tauri::command]
pub fn cmd_match_mapping_history(ai_text: String) -> Option<MatchedMappingHistory> {
    let policy = load_settings()
        .unwrap_or_default()
        .mapping_history_storage;
    match_mapping_history_with_policy(&ai_text, policy)
}

#[tauri::command]
pub fn cmd_clear_mapping_history() -> MappingHistoryStats {
    let _ = clear_all_mapping_history();
    get_mapping_history_stats()
}

#[tauri::command]
pub fn cmd_get_mapping_history_stats() -> MappingHistoryStats {
    get_mapping_history_stats()
}

#[tauri::command]
pub fn cmd_burn_session() -> BurnSessionReport {
    let cleared_onnx_cache_entries = clear_onnx_doc_cache();
    let cleared_onnx_sessions = ModelSessionRegistry::global().invalidate_all();
    let (cleared_memory_history_entries, removed_disk_history) = clear_all_mapping_history();
    let cleared_legacy_converters = clear_used_converters();
    TelemetryState::global().clear_session_telemetry();
    BurnSessionReport {
        cleared_onnx_cache_entries,
        cleared_memory_history_entries,
        removed_disk_history,
        cleared_legacy_converters,
        cleared_onnx_sessions,
    }
}

#[tauri::command(async)]
pub fn cmd_export_audit_report(
    audit: ExportAuditSummary,
    target_dir: Option<String>,
    auto_open_folder: bool,
) -> Result<String, String> {
    let dir = target_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(default_save_as_dir);
    fs::create_dir_all(&dir).map_err(|e| format!("创建自检凭证目录失败: {e}"))?;
    let ts = format_timestamp_with_seconds_now();
    let out_path = unique_output_path(&dir, &format!("脱敏零残留自检凭证_{ts}"), "md");
    let md = format_audit_report_markdown(&audit);
    fs::write(&out_path, md.as_bytes()).map_err(|e| format!("保存自检凭证失败: {e}"))?;
    if auto_open_folder {
        let _ = reveal_in_file_manager(&out_path);
    }
    Ok(out_path.to_string_lossy().to_string())
}

// Compare the encrypted bytes on focus and before output, without retaining an unlock password.
#[tauri::command(async)]
pub fn cmd_wmap_revision(path: String) -> Result<Vec<u8>, String> {
    use sha2::{Digest, Sha256};
    let path = Path::new(&path);
    if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("wmap")) || !path.is_file() {
        return Err("请选择可读取的 .wmap 文件".into());
    }
    let raw = fs::read(path).map_err(|e| format!("读取 .wmap 失败: {e}"))?;
    Ok(Sha256::digest(raw).to_vec())
}

#[tauri::command(async)]
pub fn cmd_import_wmap(path: String, passphrase: String) -> Result<Vec<MappingEntry>, String> {
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取 .wmap 失败: {e}"))?;
    decrypt_wmap(&raw, &passphrase).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn cmd_find_matching_wmaps(
    source_path: Option<String>,
    doc_name: String,
    ai_text: String,
) -> Vec<WmapCandidate> {
    let export_root = resolve_export_root_dir();
    let shared_dir = default_shared_dir();
    find_matching_wmaps_with_shared_dir(
        source_path.as_deref().map(Path::new),
        &doc_name,
        &ai_text,
        &export_root,
        Some(&shared_dir),
    )
}

#[tauri::command(async)]
pub fn cmd_export_department_toml(
    whitelist: Vec<String>,
    dict_raw: String,
    auto_dict_terms: Vec<String>,
    custom_tags: Option<Vec<CustomTag>>,
    filename: Option<String>,
    target_path: Option<String>,
    auto_open_folder: bool,
) -> Result<String, String> {
    let auto_set: HashSet<String> = auto_dict_terms.into_iter().collect();
    let groups: Vec<DictGroup> = parse_dict_dsl(&dict_raw, &auto_set);
    let cfg = DepartmentConfig {
        version: 1,
        whitelist,
        dictionary: groups,
        custom_tags: sanitize_custom_tags(custom_tags.unwrap_or_default()),
    };
    let toml_str = cfg.to_toml().map_err(|e| format!("序列化 TOML 失败: {e}"))?;
    let default_name = filename
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("自定义词库_{}.toml", format_timestamp_with_seconds_now()));
    let path = resolve_shared_export_target_path(
        target_path.as_deref(),
        &default_name,
        "自定义词库",
        "toml",
    )?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建导出目录失败: {e}"))?;
    }
    fs::write(&path, toml_str.as_bytes()).map_err(|e| format!("保存配置失败: {e}"))?;
    if auto_open_folder {
        let _ = reveal_in_file_manager(&path);
    }
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn cmd_load_dictionary_profile() -> Result<LoadedDictionaryProfile, String> {
    load_dictionary_profile()
}

#[tauri::command]
pub fn cmd_save_dictionary_profile(profile: DictionaryProfile) -> Result<(), String> {
    save_dictionary_profile(&profile)
}

#[tauri::command(async)]
pub fn cmd_import_department_toml(path: String) -> Result<ImportedDepartmentConfig, String> {
    load_department_toml_from_path(Path::new(&path))
}

#[tauri::command]
pub fn cmd_list_models() -> Vec<OfflineModelInfo> {
    builtin_model_catalog()
}

#[tauri::command]
pub fn cmd_rescan_models() -> Vec<OfflineModelInfo> {
    builtin_model_catalog()
}

#[tauri::command]
pub fn cmd_uninstall_model(model_id: String) -> Result<(), String> {
    global_download_manager().cancel(&model_id);
    if global_download_manager().is_downloading(&model_id) {
        return Err("模型正在取消下载并释放文件，请稍候 1 秒后重试卸载".to_string());
    }
    ModelSessionRegistry::global().invalidate_model(&model_id);
    crate::redactor::engine::clear_onnx_doc_cache();
    let res = uninstall_model_in_dir(&default_models_dir(), &model_id);
    crate::redactor::engine::clear_onnx_doc_cache();
    res
}

#[tauri::command]
pub async fn cmd_download_model(
    app: tauri::AppHandle,
    model_id: String,
) -> Result<String, String> {
    let settings = load_settings()?;
    let outcome = global_download_manager()
        .download_model(&default_models_dir(), &model_id, &settings, move |progress| {
            let _ = app.emit(MODEL_DOWNLOAD_PROGRESS_EVENT, &progress);
        })
        .await?;
    ModelSessionRegistry::global().invalidate_model(&model_id);
    crate::redactor::engine::clear_onnx_doc_cache();
    Ok(outcome.model_dir.to_string_lossy().to_string())
}

#[tauri::command]
pub fn cmd_cancel_model_download(model_id: String) -> Result<bool, String> {
    validate_model_id(&model_id)?;
    Ok(global_download_manager().cancel(&model_id))
}

#[tauri::command]
pub fn cmd_get_settings() -> Result<AppSettings, String> {
    load_settings()
}

#[tauri::command]
pub fn cmd_save_settings(app: tauri::AppHandle, settings: AppSettings) -> Result<(), String> {
    let previous = load_settings().unwrap_or_default();
    if settings.strict_offline_mode {
        global_download_manager().cancel_all();
        global_updater().on_strict_offline_enabled(|status| {
            let _ = app.emit(APP_UPDATE_STATUS_EVENT, status);
        });
    }
    save_settings(&settings)?;
    if settings.mapping_history_storage == MappingHistoryStorage::MemoryOnly {
        let _ = purge_disk_mapping_history();
    }
    if previous.compute_preference != settings.compute_preference {
        ModelSessionRegistry::global().invalidate_all();
    }
    #[cfg(desktop)]
    if previous.global_shortcut_enabled != settings.global_shortcut_enabled
        || previous.global_shortcut != settings.global_shortcut
    {
        sync_global_shortcut(
            &app,
            settings.global_shortcut_enabled,
            &settings.global_shortcut,
        );
    }
    #[cfg(target_os = "windows")]
    if previous.windows_context_menu_enabled != settings.windows_context_menu_enabled {
        crate::opened_files::windows_context_menu::sync_windows_context_menu(
            settings.windows_context_menu_enabled,
        )?;
    }
    Ok(())
}

#[tauri::command]
pub fn cmd_open_models_dir() -> Result<String, String> {
    let dir = default_models_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("创建模型目录失败: {e}"))?;
    reveal_in_file_manager(&dir)?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn cmd_import_offline_model(model_id: String, source_path: String) -> Result<String, String> {
    global_download_manager().cancel(&model_id);
    if global_download_manager().is_downloading(&model_id) {
        return Err("模型正在下载中，请等待取消完成后再导入".to_string());
    }
    let model_id_for_task = model_id.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        ModelSessionRegistry::global().invalidate_model(&model_id_for_task);
        let definitions = catalog_definitions_with_manifest(None);
        let out = import_model_package_with_catalog(
            &default_models_dir(),
            &model_id_for_task,
            Path::new(&source_path),
            &definitions,
        )?;
        ModelSessionRegistry::global().invalidate_model(&model_id_for_task);
        crate::redactor::engine::clear_onnx_doc_cache();
        Ok::<_, String>(out)
    })
    .await
    .map_err(|e| format!("导入模型任务异常: {e}"))??;
    Ok(outcome.model_dir.to_string_lossy().to_string())
}

#[tauri::command]
pub fn cmd_get_hardware_info(
    compute_preference: Option<ComputePreference>,
) -> HardwareAccelerationInfo {
    let pref = compute_preference
        .or_else(|| load_settings().ok().map(|s| s.compute_preference))
        .unwrap_or_default();
    detect_hardware_acceleration(pref)
}

fn find_latest_batch_dir(export_root: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(export_root).ok()?;
    let mut best: Option<(PathBuf, std::time::SystemTime)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_dir() || is_reserved_export_subdir(&path) {
            continue;
        }
        let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        match &best {
            Some((_, best_mtime)) if *best_mtime >= mtime => {}
            _ => best = Some((path, mtime)),
        }
    }
    best.map(|(p, _)| p)
}

/// Paths only: startup waits for this, so it must not touch the folder itself.
#[tauri::command]
pub fn cmd_get_export_dir_info() -> ExportDirInfo {
    let settings = load_settings().unwrap_or_default();
    let default_dir = default_export_dir();
    let (effective_dir, is_custom) = resolve_export_root_dir_from_settings(&settings);
    let save_as_dir = default_save_as_dir();
    ExportDirInfo {
        default_dir: default_dir.to_string_lossy().to_string(),
        effective_dir: effective_dir.to_string_lossy().to_string(),
        shared_dir: save_as_dir.to_string_lossy().to_string(),
        is_custom,
    }
}

/// Reads the export folder, which macOS may guard with a permission prompt, so it must neither run
/// on the main thread nor during startup.
#[tauri::command(async)]
pub fn cmd_get_latest_batch_dir() -> Option<String> {
    find_latest_batch_dir(&resolve_export_root_dir()).map(|p| p.to_string_lossy().to_string())
}

fn resolve_shared_export_target_path(
    target_path: Option<&str>,
    raw_name: &str,
    default_stem: &str,
    default_ext: &str,
) -> Result<PathBuf, String> {
    if let Some(explicit) = target_path.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok(PathBuf::from(explicit));
    }
    let out_dir = default_save_as_dir();
    let name_path = Path::new(raw_name);
    let stem = name_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(default_stem);
    let ext = name_path
        .extension()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(default_ext);
    Ok(out_dir.join(format!("{stem}.{ext}")))
}

const MAX_EXPORT_SCAN_DEPTH: u8 = 16;

fn dir_size_bytes(path: &Path) -> u64 {
    dir_size_bytes_depth(path, 0)
}

fn dir_size_bytes_depth(path: &Path, depth: u8) -> u64 {
    if depth > MAX_EXPORT_SCAN_DEPTH {
        return 0;
    }
    let mut total = 0u64;
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let p = entry.path();
        if ft.is_file() {
            if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
            }
        } else if ft.is_dir() {
            total = total.saturating_add(dir_size_bytes_depth(&p, depth + 1));
        }
    }
    total
}

fn dir_latest_modified(path: &Path) -> Option<std::time::SystemTime> {
    dir_latest_modified_depth(path, 0)
}

fn dir_latest_modified_depth(path: &Path, depth: u8) -> Option<std::time::SystemTime> {
    let mut latest = fs::symlink_metadata(path).ok().and_then(|m| m.modified().ok());
    if depth > MAX_EXPORT_SCAN_DEPTH {
        return latest;
    }
    let Ok(entries) = fs::read_dir(path) else {
        return latest;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let p = entry.path();
        let candidate = if ft.is_dir() {
            dir_latest_modified_depth(&p, depth + 1)
        } else {
            fs::symlink_metadata(&p).ok().and_then(|m| m.modified().ok())
        };
        if let Some(ts) = candidate {
            latest = Some(match latest {
                Some(cur) if cur >= ts => cur,
                _ => ts,
            });
        }
    }
    latest
}

fn is_task_batch_dir(path: &Path) -> bool {
    // Match app timestamp prefix `YYYYMMDD_HHMM_...` or known batch output markers.
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        let bytes = name.as_bytes();
        if bytes.len() >= 14
            && bytes[..8].iter().all(u8::is_ascii_digit)
            && bytes[8] == b'_'
            && bytes[9..13].iter().all(u8::is_ascii_digit)
            && bytes[13] == b'_'
        {
            return true;
        }
    }
    if path.join("脱敏稿").is_dir() || path.join("已还原").is_dir() {
        return true;
    }
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            if entry
                .path()
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("wmap"))
            {
                return true;
            }
        }
    }
    false
}

fn list_task_batch_dirs(export_root: &Path) -> Vec<(PathBuf, u64, Option<std::time::SystemTime>)> {
    let Ok(entries) = fs::read_dir(export_root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() || ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if is_reserved_export_subdir(&path) || !is_task_batch_dir(&path) {
            continue;
        }
        let bytes = dir_size_bytes(&path);
        let modified = dir_latest_modified(&path);
        out.push((path, bytes, modified));
    }
    out
}

fn is_older_than_days(
    modified: Option<std::time::SystemTime>,
    now: std::time::SystemTime,
    older_than_days: u32,
) -> bool {
    let Some(ts) = modified else {
        return false;
    };
    let threshold = std::time::Duration::from_secs(u64::from(older_than_days) * 86_400);
    now.duration_since(ts)
        .map(|age| age >= threshold)
        .unwrap_or(false)
}

pub fn collect_export_storage_stats_at(
    export_root: &Path,
    older_than_days: u32,
    now: std::time::SystemTime,
) -> ExportStorageStats {
    let batches = list_task_batch_dirs(export_root);
    let mut total_bytes = 0u64;
    let mut old_batch_count = 0usize;
    let mut old_batch_bytes = 0u64;
    for (_, bytes, modified) in &batches {
        total_bytes = total_bytes.saturating_add(*bytes);
        if is_older_than_days(*modified, now, older_than_days) {
            old_batch_count += 1;
            old_batch_bytes = old_batch_bytes.saturating_add(*bytes);
        }
    }

    ExportStorageStats {
        batch_count: batches.len(),
        total_bytes,
        old_batch_count,
        old_batch_bytes,
        older_than_days,
    }
}

fn move_path_to_system_trash(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                "tell application \"Finder\" to delete POSIX file (item 1 of argv)",
                "-e",
                "end run",
                "--",
            ])
            .arg(path)
            .status()
            .map_err(|e| format!("调用系统废纸篓失败: {e}"))?;
        if status.success() && !path.exists() {
            return Ok(());
        }
        return Err(format!("移入废纸篓失败（退出码 {:?}）", status.code()));
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let method = if path.is_dir() {
            "DeleteDirectory"
        } else {
            "DeleteFile"
        };
        // Pass path via environment variable instead of interpolating into PowerShell source
        // to eliminate command injection and Unicode curly-quote lexer breaks.
        let script = format!(
            "Add-Type -AssemblyName Microsoft.VisualBasic; \
             [Microsoft.VisualBasic.FileIO.FileSystem]::{method}(\
             $env:WUMING_TRASH_PATH, \
             [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, \
             [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)"
        );
        let status = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .env("WUMING_TRASH_PATH", path)
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("调用回收站失败: {e}"))?;
        if status.success() && !path.exists() {
            return Ok(());
        }
        return Err(format!("移入回收站失败（退出码 {:?}）", status.code()));
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let status = std::process::Command::new("gio")
            .arg("trash")
            .arg(path)
            .status()
            .map_err(|e| format!("调用系统回收站失败: {e}"))?;
        if status.success() && !path.exists() {
            return Ok(());
        }
        Err(format!("移入回收站失败（退出码 {:?}）", status.code()))
    }
}

#[tauri::command(async)]
pub fn cmd_get_export_storage_stats(older_than_days: Option<u32>) -> ExportStorageStats {
    let days = older_than_days.unwrap_or(30).max(1);
    let export_root = resolve_export_root_dir();
    collect_export_storage_stats_at(&export_root, days, std::time::SystemTime::now())
}

#[tauri::command(async)]
pub fn cmd_cleanup_old_task_batches(older_than_days: Option<u32>) -> Result<CleanupOldBatchesResult, String> {
    let days = older_than_days.unwrap_or(30).max(1);
    let export_root = resolve_export_root_dir();
    let now = std::time::SystemTime::now();
    let batches = list_task_batch_dirs(&export_root);

    let mut moved_count = 0usize;
    let mut freed_bytes = 0u64;
    let mut failed_count = 0usize;
    let mut remaining_batch_count = 0usize;
    let mut remaining_bytes = 0u64;

    for (path, bytes, modified) in batches {
        if is_older_than_days(modified, now, days) {
            match move_path_to_system_trash(&path) {
                Ok(()) => {
                    moved_count += 1;
                    freed_bytes = freed_bytes.saturating_add(bytes);
                }
                Err(_) => {
                    failed_count += 1;
                    remaining_batch_count += 1;
                    remaining_bytes = remaining_bytes.saturating_add(bytes);
                }
            }
        } else {
            remaining_batch_count += 1;
            remaining_bytes = remaining_bytes.saturating_add(bytes);
        }
    }

    Ok(CleanupOldBatchesResult {
        moved_count,
        freed_bytes,
        failed_count,
        remaining_batch_count,
        remaining_bytes,
    })
}

#[tauri::command]
pub async fn cmd_open_export_dir() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = resolve_export_root_dir();
        fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败: {e}"))?;
        open_directory_in_file_manager(&dir)?;
        Ok(dir.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("打开导出目录异常: {e}"))?
}

/// Opens the export root folder containing per-batch export subfolders.
#[tauri::command]
pub async fn cmd_open_redacted_dir() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = resolve_export_root_dir();
        fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败: {e}"))?;
        open_directory_in_file_manager(&dir)?;
        Ok(dir.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("打开脱敏文件目录异常: {e}"))?
}

const WEBSITE_URL: &str = "https://redaction.wumingai.xyz/";
const OFFLINE_MODELS_PAGE_URL: &str = "https://redaction.wumingai.xyz/docs/models/";
const RELEASES_PAGE_URL: &str = "https://redaction.wumingai.xyz/releases/";

fn normalize_release_version(version: &str) -> Option<&str> {
    let trimmed = version.trim();
    let clean = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    if clean.is_empty() || clean.len() > 32 {
        return None;
    }
    let (core, pre) = match clean.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (clean, None),
    };
    let parts: Vec<&str> = core.split('.').collect();
    if !(2..=4).contains(&parts.len()) {
        return None;
    }
    if !parts
        .iter()
        .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    if let Some(pre) = pre {
        if pre.is_empty()
            || pre.starts_with('.')
            || pre.ends_with('.')
            || pre.starts_with('-')
            || pre.ends_with('-')
            || !pre
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        {
            return None;
        }
    }
    Some(clean)
}

fn build_release_notes_url(version: Option<&str>) -> String {
    match version.and_then(normalize_release_version) {
        Some(clean) => format!("{RELEASES_PAGE_URL}#v{clean}"),
        None => RELEASES_PAGE_URL.to_string(),
    }
}

fn open_url_in_system_browser(url: &str, err_prefix: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut c = std::process::Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = std::process::Command::new("xdg-open");
    command
        .arg(url)
        .spawn()
        .map_err(|e| format!("{err_prefix}: {e}"))?;
    Ok(())
}

/// Opens the product website in the system browser. Takes no address, so the page cannot use it
/// to open anything else.
#[tauri::command]
pub fn cmd_open_website() -> Result<(), String> {
    open_url_in_system_browser(WEBSITE_URL, "打开官网失败")
}

/// Opens the offline model download guide page (OSS ZIP + HF-Mirror dual sources) in the system
/// browser. Uses a hardcoded address and performs zero in-app network requests.
#[tauri::command]
pub fn cmd_open_offline_models_page() -> Result<(), String> {
    open_url_in_system_browser(OFFLINE_MODELS_PAGE_URL, "打开离线模型下载页失败")
}

/// Opens the official release notes page (anchored to `#v<version>` when valid) in the system
/// browser. Strictly validates the version fragment so no arbitrary URL or fragment injection is
/// possible, and performs zero in-app network requests.
#[tauri::command]
pub fn cmd_open_release_notes(version: Option<String>) -> Result<(), String> {
    let url = build_release_notes_url(version.as_deref());
    open_url_in_system_browser(&url, "打开版本发行说明失败")
}

pub(crate) fn validate_legacy_source_document_path(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        return Err("原文件不存在或不是有效文档文件".to_string());
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !is_legacy_office_extension(&ext) {
        return Err(format!("仅允许打开老版 Office 文档（.doc/.wps/.xls/.et/.ppt/.dps），已拦截 .{ext}"));
    }
    Ok(())
}

#[tauri::command]
pub async fn cmd_open_source_document(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&path);
        validate_legacy_source_document_path(p)?;
        open_document_with_default_app(p)
    })
    .await
    .map_err(|e| format!("打开原文档异常: {e}"))?
}

#[tauri::command]
pub async fn cmd_reveal_path(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || reveal_in_file_manager(Path::new(&path)))
        .await
        .map_err(|e| format!("定位文件目录异常: {e}"))?
}

#[tauri::command]
pub fn cmd_get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub fn cmd_get_update_status() -> UpdateStatus {
    global_updater().status()
}

#[tauri::command]
pub async fn cmd_check_for_update(
    app: tauri::AppHandle,
    auto_download: bool,
) -> Result<UpdateStatus, String> {
    let settings = load_settings()?;
    Ok(check_for_update_tauri(&app, &settings, auto_download).await)
}

#[tauri::command]
pub async fn cmd_install_ready_update(app: tauri::AppHandle) -> Result<(), String> {
    let settings = load_settings()?;
    // Always capture an explicit pre-upgrade dictionary snapshot before launching the installer/exiting.
    let current_ver = app.package_info().version.to_string();
    let _ = create_pre_upgrade_backup(&current_ver);
    install_ready_update_tauri(&app, &settings).await
}

#[tauri::command]
pub fn cmd_exit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub async fn cmd_submit_feedback(submission: FeedbackSubmission) -> Result<Option<i64>, String> {
    // 读不到设置时不发送：无法确认用户是否开启了严格纯离线模式。
    let settings = load_settings()?;
    submit_feedback(
        FEEDBACK_ENDPOINT,
        &settings,
        TelemetryState::global(),
        &submission,
    )
    .await
}

#[tauri::command]
pub async fn cmd_inspect_feedback_files(
    paths: Vec<String>,
) -> Result<Vec<InspectedFeedbackFile>, String> {
    tokio::task::spawn_blocking(move || inspect_feedback_files(&paths))
        .await
        .map_err(|e| format!("读取所选文件信息失败: {e}"))
}

#[tauri::command]
pub fn cmd_get_security_status() -> SecurityStatus {
    let settings = load_settings().unwrap_or_default();
    TelemetryState::global().snapshot_with_context(&settings)
}

#[tauri::command]
pub fn cmd_list_profiles() -> Result<Vec<RedactionProfileSummary>, String> {
    list_profiles()
}

#[tauri::command]
pub fn cmd_get_profile(profile_id: String) -> Result<RedactionProfile, String> {
    get_profile(&profile_id)
}

#[tauri::command]
pub fn cmd_create_profile(
    name: String,
    dict_raw: Option<String>,
    whitelist: Option<Vec<String>>,
) -> Result<RedactionProfile, String> {
    create_profile(&name, dict_raw, whitelist)
}

#[tauri::command]
pub fn cmd_save_profile(profile: RedactionProfile) -> Result<RedactionProfile, String> {
    save_profile(&profile)
}

#[tauri::command]
pub fn cmd_replace_profile_with_backup(
    app: tauri::AppHandle,
    profile: RedactionProfile,
) -> Result<RedactionProfile, String> {
    let current_ver = app.package_info().version.to_string();
    replace_profile_with_snapshot(&profile, &current_ver)
}

#[tauri::command]
pub fn cmd_rename_profile(profile_id: String, new_name: String) -> Result<RedactionProfile, String> {
    rename_profile(&profile_id, &new_name)
}

#[tauri::command]
pub fn cmd_delete_profile(profile_id: String) -> Result<(), String> {
    delete_profile(&profile_id)?;
    if let Ok(mut settings) = load_settings() {
        if settings.active_profile_id == profile_id {
            settings.active_profile_id = DEFAULT_PROFILE_ID.to_string();
            let _ = save_settings(&settings);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn cmd_switch_profile(profile_id: String) -> Result<RedactionProfile, String> {
    let profile = get_profile(&profile_id)?;
    let mut settings = load_settings()?;
    settings.active_profile_id = profile.id.clone();
    save_settings(&settings)?;
    Ok(profile)
}

#[tauri::command(async)]
pub fn cmd_export_profile_json(
    profile_id: String,
    target_path: Option<String>,
    auto_open_folder: bool,
) -> Result<String, String> {
    let profile = get_profile(&profile_id)?;
    let payload = serialize_profile_for_export(&profile)?;
    let safe_stem: String = profile
        .name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect();
    let ts = format_timestamp_with_seconds_now();
    let stem = if safe_stem.trim().is_empty() {
        format!("词库包_{ts}")
    } else {
        format!("词库包_{}_{ts}", safe_stem.trim())
    };
    let default_name = format!("{stem}.json");
    let path =
        resolve_shared_export_target_path(target_path.as_deref(), &default_name, &stem, "json")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建导出目录失败: {e}"))?;
    }
    fs::write(&path, payload.as_bytes()).map_err(|e| format!("导出词库包失败: {e}"))?;
    if auto_open_folder {
        let _ = reveal_in_file_manager(&path);
    }
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command(async)]
pub fn cmd_import_profile_json(path: String) -> Result<RedactionProfile, String> {
    import_profile_from_file(Path::new(&path))
}

#[tauri::command]
pub fn cmd_bootstrap_profiles(app: tauri::AppHandle) -> Result<ProfilesBootstrapResult, String> {
    let current_ver = app.package_info().version.to_string();
    bootstrap_profiles(&current_ver)
}

#[tauri::command]
pub fn cmd_list_dict_backups() -> Result<Vec<DictBackupSummary>, String> {
    list_dict_backups()
}

#[tauri::command]
pub fn cmd_restore_dict_backup(
    app: tauri::AppHandle,
    backup_id: String,
) -> Result<ProfilesBootstrapResult, String> {
    let current_ver = app.package_info().version.to_string();
    restore_dict_backup(&backup_id, &current_ver)
}

#[tauri::command]
pub fn cmd_open_dict_dir() -> Result<String, String> {
    let dir = default_profiles_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("创建词库目录失败: {e}"))?;
    open_directory_in_file_manager(&dir)?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub fn cmd_create_pre_upgrade_backup(
    app: tauri::AppHandle,
) -> Result<Option<DictBackupSummary>, String> {
    let current_ver = app.package_info().version.to_string();
    create_pre_upgrade_backup(&current_ver)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn make_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wuming_redaction_export_test_{}_{}",
            label,
            Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn resolves_default_and_custom_export_root_dir() {
        let mut settings = AppSettings::default();
        let (dir, is_custom) = resolve_export_root_dir_from_settings(&settings);
        assert!(!is_custom);
        assert_eq!(dir, default_export_dir());

        settings.custom_export_dir = Some("   ".to_string());
        let (dir_blank, is_custom_blank) = resolve_export_root_dir_from_settings(&settings);
        assert!(!is_custom_blank);
        assert_eq!(dir_blank, default_export_dir());

        settings.custom_export_dir = Some("/tmp/my-redaction-exports".to_string());
        let (dir_custom, is_custom_custom) = resolve_export_root_dir_from_settings(&settings);
        assert!(is_custom_custom);
        assert_eq!(dir_custom, PathBuf::from("/tmp/my-redaction-exports"));
    }

    #[test]
    fn unique_output_path_avoids_overwriting_existing_files() {
        let dir = make_temp_dir("unique");
        let p1 = unique_output_path(&dir, "合同_已脱敏", "docx");
        assert_eq!(p1, dir.join("合同_已脱敏.docx"));
        fs::write(&p1, b"v1").expect("write v1");

        let p2 = unique_output_path(&dir, "合同_已脱敏", "docx");
        assert_eq!(p2, dir.join("合同_已脱敏 (2).docx"));
        fs::write(&p2, b"v2").expect("write v2");

        let p3 = unique_output_path(&dir, "合同_已脱敏", "docx");
        assert_eq!(p3, dir.join("合同_已脱敏 (3).docx"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_settings_json_deserializes_with_export_defaults() {
        let legacy_json = r#"{
            "version": 1,
            "strictOfflineMode": false,
            "offlineModelEnabled": true
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy_json).expect("parse legacy settings");
        assert!(parsed.auto_open_folder);
        assert_eq!(parsed.custom_export_dir, None);
    }

    #[test]
    fn shared_export_path_uses_explicit_target_or_overwrites_in_shared_dir() {
        let explicit = resolve_shared_export_target_path(
            Some("/tmp/custom/我的词库.toml"),
            "自定义词库.toml",
            "自定义词库",
            "toml",
        )
        .expect("resolve explicit path");
        assert_eq!(explicit, PathBuf::from("/tmp/custom/我的词库.toml"));

        let fallback = resolve_shared_export_target_path(
            None,
            "自定义词库.toml",
            "自定义词库",
            "toml",
        )
        .expect("resolve fallback path");
        assert!(fallback.ends_with("自定义词库.toml"));
        assert!(!fallback.starts_with(default_export_dir()));
    }

    #[test]
    fn storage_stats_count_only_task_batches_and_ignore_shared_dirs() {
        let root = make_temp_dir("storage_stats");
        let shared = root.join(EXPORT_SUBDIR_SHARED);
        let legacy = root.join(EXPORT_SUBDIR_METADATA);
        let hidden = root.join(".hidden_cache");
        let batch_a = root.join("20261215_1000_合同A");
        let batch_b = root.join("20261101_0900_旧合同B");

        fs::create_dir_all(&shared).unwrap();
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&hidden).unwrap();
        fs::create_dir_all(&batch_a).unwrap();
        fs::create_dir_all(&batch_b).unwrap();

        fs::write(shared.join("共用词库.toml"), vec![b'a'; 500]).unwrap();
        fs::write(legacy.join("legacy.wmap"), vec![b'b'; 500]).unwrap();
        fs::write(hidden.join("tmp"), vec![b'c'; 500]).unwrap();
        fs::write(batch_a.join("a.docx"), vec![b'd'; 1024]).unwrap();
        fs::write(batch_b.join("b.docx"), vec![b'e'; 2048]).unwrap();

        let now = std::time::SystemTime::now();
        let stats_fresh = collect_export_storage_stats_at(&root, 30, now);
        assert_eq!(stats_fresh.batch_count, 2);
        assert_eq!(stats_fresh.total_bytes, 3072);
        assert_eq!(stats_fresh.old_batch_count, 0);
        assert_eq!(stats_fresh.old_batch_bytes, 0);

        let future_now = now + std::time::Duration::from_secs(31 * 86_400);
        let stats_old = collect_export_storage_stats_at(&root, 30, future_now);
        assert_eq!(stats_old.batch_count, 2);
        assert_eq!(stats_old.old_batch_count, 2);
        assert_eq!(stats_old.old_batch_bytes, 3072);

        assert!(is_reserved_export_subdir(&shared));
        assert!(is_reserved_export_subdir(&legacy));
        assert!(!is_reserved_export_subdir(&batch_a));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn batch_wmap_exports_into_batch_root_and_matches_redacted_file() {
        use crate::domain::{EntityCategory, MatchSource};

        let root = make_temp_dir("batch_wmap");
        let batch_dir = root.join("20261216_1500_测试合同");
        let redacted_dir = batch_dir.join(EXPORT_SUBDIR_REDACTED);
        fs::create_dir_all(&redacted_dir).unwrap();
        let redacted_file = redacted_dir.join("测试合同_已脱敏.txt");
        fs::write(&redacted_file, "甲方：〔机构1〕，联系人：〔人名1〕").unwrap();

        let mappings = vec![
            MappingEntry {
                token: "〔机构1〕".to_string(),
                orig: "悟鸣科技有限公司".to_string(),
                category: EntityCategory::Org,
                source: MatchSource::Dict,
                confidence: None,
            },
            MappingEntry {
                token: "〔人名1〕".to_string(),
                orig: "张三".to_string(),
                category: EntityCategory::Person,
                source: MatchSource::Dict,
                confidence: None,
            },
        ];

        let wmap_path = cmd_export_wmap(
            mappings.clone(),
            "test-pass-123".to_string(),
            false,
            Some(batch_dir.to_string_lossy().to_string()),
            None,
            Some(vec!["测试合同".to_string()]),
        )
        .expect("export batch wmap");

        let expected_wmap = batch_dir.join(format!("{WMAP_BATCH_FILENAME}.wmap"));
        assert_eq!(PathBuf::from(&wmap_path), expected_wmap);
        assert!(expected_wmap.is_file());

        let decrypted = cmd_import_wmap(wmap_path.clone(), "test-pass-123".to_string())
            .expect("decrypt batch wmap");
        assert_eq!(decrypted.len(), 2);
        assert_eq!(decrypted[0].orig, "悟鸣科技有限公司");
        assert_eq!(decrypted[1].orig, "张三");

        let candidates = find_matching_wmaps_with_shared_dir(
            Some(redacted_file.as_path()),
            "测试合同_已脱敏.txt",
            "甲方：〔机构1〕，联系人：〔人名1〕",
            &root,
            None,
        );
        assert!(!candidates.is_empty());
        assert_eq!(PathBuf::from(&candidates[0].path), expected_wmap);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cmd_load_files_prefixes_failed_file_name_and_skips_restored_subdir_in_restore_mode() {
        let root = make_temp_dir("load_files_restore");
        let batch_dir = root.join("20261217_2000_合同");
        let redacted_dir = batch_dir.join(EXPORT_SUBDIR_REDACTED);
        let restored_dir = batch_dir.join(EXPORT_SUBDIR_RESTORED);
        fs::create_dir_all(&redacted_dir).unwrap();
        fs::create_dir_all(&restored_dir).unwrap();

        fs::write(batch_dir.join("合同_AI润色.txt"), "甲方：〔企01〕").unwrap();
        fs::write(redacted_dir.join("合同_已脱敏.txt"), "脱敏稿：〔企01〕").unwrap();
        fs::write(redacted_dir.join("损坏文件.docx"), b"not-a-valid-zip").unwrap();
        fs::write(restored_dir.join("合同_已还原.txt"), "已还原终稿").unwrap();

        // In restore mode (skip_restored_subdir = true), nested 已还原/ is skipped,
        // valid files load, and the broken file error includes its own file name.
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let restore_batch = run_load_files_with_progress(
            vec![batch_dir.to_string_lossy().to_string()],
            true,
            &cancel,
            |_| {},
        );
        assert!(!restore_batch.cancelled);
        let restore_results = restore_batch.items;
        let ok_names: Vec<String> = restore_results
            .iter()
            .filter_map(|r| r.as_ref().ok().map(|f| f.name.clone()))
            .collect();
        let errs: Vec<String> = restore_results
            .iter()
            .filter_map(|r| r.as_ref().err().cloned())
            .collect();
        assert!(ok_names.contains(&"合同_AI润色.txt".to_string()));
        assert!(ok_names.contains(&"合同_已脱敏.txt".to_string()));
        assert!(!ok_names.contains(&"合同_已还原.txt".to_string()));
        assert_eq!(errs.len(), 1);
        assert!(errs[0].starts_with("损坏文件.docx："), "unexpected err: {}", errs[0]);

        // Directly selecting the 已还原 directory itself still loads its files.
        let direct_restored = run_load_files_with_progress(
            vec![restored_dir.to_string_lossy().to_string()],
            true,
            &cancel,
            |_| {},
        )
        .items;
        assert_eq!(direct_restored.len(), 1);
        assert_eq!(direct_restored[0].as_ref().unwrap().name, "合同_已还原.txt");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn load_files_emits_progress_and_supports_clean_cancel() {
        let root = make_temp_dir("load_files_progress_cancel");
        let f1 = root.join("doc1.txt");
        let f2 = root.join("doc2.txt");
        let f3 = root.join("doc3.txt");
        fs::write(&f1, "合同文档一").unwrap();
        fs::write(&f2, "合同文档二").unwrap();
        fs::write(&f3, "合同文档三").unwrap();

        let cancel = std::sync::atomic::AtomicBool::new(false);
        let mut events = Vec::new();
        let batch = run_load_files_with_progress(
            vec![
                f1.to_string_lossy().to_string(),
                f2.to_string_lossy().to_string(),
                f3.to_string_lossy().to_string(),
            ],
            false,
            &cancel,
            |p| events.push(p),
        );
        assert!(!batch.cancelled);
        assert_eq!(batch.items.len(), 3);
        assert_eq!(events.len(), 4);
        assert_eq!(events[0].stage, "loading");
        assert_eq!(events[0].current, 1);
        assert_eq!(events[0].total, 3);
        assert_eq!(events[3].stage, "done");
        assert!(events[3].done);

        // Cancel after the first file starts loading -> returns cancelled=true and empty items.
        let cancel_mid = std::sync::atomic::AtomicBool::new(false);
        let mut cancel_events = Vec::new();
        let cancelled_batch = run_load_files_with_progress(
            vec![
                f1.to_string_lossy().to_string(),
                f2.to_string_lossy().to_string(),
                f3.to_string_lossy().to_string(),
            ],
            false,
            &cancel_mid,
            |p| {
                if p.stage == "loading" && p.current == 1 {
                    cancel_mid.store(true, std::sync::atomic::Ordering::Relaxed);
                }
                cancel_events.push(p);
            },
        );
        assert!(cancelled_batch.cancelled);
        assert!(cancelled_batch.items.is_empty());
        assert!(cancel_events.last().is_some_and(|e| e.cancelled && e.done));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn export_redacted_emits_stages_and_cancel_leaves_zero_half_files() {
        let root = make_temp_dir("export_redacted_progress_cancel");
        let export_root = root.join("exports");
        let make_req = || ExportRedactedRequest {
            items: vec![
                ExportRedactedItem {
                    name: "合同甲.txt".into(),
                    ext: "txt".into(),
                    source_path: None,
                    redacted_text: "甲方：〔企01〕".into(),
                    custom_output_stem: None,
                },
                ExportRedactedItem {
                    name: "合同乙.txt".into(),
                    ext: "txt".into(),
                    source_path: None,
                    redacted_text: "乙方：〔企02〕".into(),
                    custom_output_stem: None,
                },
            ],
            mappings: vec![
                MappingEntry {
                    token: "〔企01〕".into(),
                    orig: "星辰科技".into(),
                    category: crate::domain::EntityCategory::Org,
                    source: crate::domain::MatchSource::Dict,
                    confidence: None,
                },
                MappingEntry {
                    token: "〔企02〕".into(),
                    orig: "远航资本".into(),
                    category: crate::domain::EntityCategory::Org,
                    source: crate::domain::MatchSource::Dict,
                    confidence: None,
                },
            ],
            auto_open_folder: false,
            rules: Some(RuleConfig::default()),
            whitelist: Some(vec![]),
            scrub_office_metadata: Some(true),
            redact_export_filename: Some(false),
            run_post_export_audit: Some(true),
        };

        // Normal run: emits writing + auditing per file, done at end, zero .wuming.tmp left.
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let mut stages = Vec::new();
        let summary = run_export_redacted_with_progress(make_req(), &export_root, &cancel, |p| {
            stages.push((p.current, p.total, p.stage));
        })
        .expect("export should succeed");
        assert!(!summary.cancelled);
        assert_eq!(summary.exported_paths.len(), 2);
        assert!(summary.audit.as_ref().is_some_and(|a| a.passed));
        assert_eq!(
            stages,
            vec![
                (1, 2, "writing".to_string()),
                (1, 2, "auditing".to_string()),
                (2, 2, "writing".to_string()),
                (2, 2, "auditing".to_string()),
                (2, 2, "done".to_string()),
            ]
        );
        for p in &summary.exported_paths {
            assert!(Path::new(p).exists());
        }
        let has_tmp = fs::read_dir(&summary.output_dir)
            .unwrap()
            .filter_map(Result::ok)
            .any(|e| e.file_name().to_string_lossy().contains(".wuming.tmp"));
        assert!(!has_tmp, "no .wuming.tmp file should remain after commit");

        // Cancel during 2nd file write -> cleans up entire cancelled batch with zero leftovers.
        let cancel_root = root.join("exports_cancelled");
        let cancel_mid = std::sync::atomic::AtomicBool::new(false);
        let mut cancel_events = Vec::new();
        let cancelled_summary =
            run_export_redacted_with_progress(make_req(), &cancel_root, &cancel_mid, |p| {
                if p.stage == "writing" && p.current == 2 {
                    cancel_mid.store(true, std::sync::atomic::Ordering::Relaxed);
                }
                cancel_events.push(p);
            })
            .expect("cancelled export should return Ok(cancelled=true)");
        assert!(cancelled_summary.cancelled);
        assert!(cancelled_summary.exported_paths.is_empty());
        assert!(cancelled_summary.batch_dir.is_none());
        assert!(cancel_events.last().is_some_and(|e| e.cancelled && e.done));
        let remaining_entries: Vec<_> = fs::read_dir(&cancel_root)
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert!(
            remaining_entries.is_empty(),
            "cancelled redaction batch should leave zero partial dirs or tmp files, found: {:?}",
            remaining_entries
        );

        let _ = fs::remove_dir_all(&root);
    }

    fn restore_export_req(ai_text: &str, mappings: Vec<MappingEntry>) -> ExportRestoredRequest {
        ExportRestoredRequest {
            items: vec![ExportRestoredItem {
                doc_id: "r1".into(),
                name: "示例合同_已脱敏.txt".into(),
                ext: "txt".into(),
                source_path: None,
                ai_text: ai_text.into(),
                fuzzy_confirmed: false,
            }],
            mappings,
            auto_open_folder: false,
            target_batch_dir: None,
            target_dir: None,
            target_path: None,
        }
    }

    #[test]
    fn saved_wmap_survives_restart_and_restored_export_reads_back() {
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let input = "联系〔邮01〕，抄送〔邮02〕，回执发〔邮01〕。";
        let expected =
            "联系demo@example.invalid，抄送lab@example.invalid，回执发demo@example.invalid。";
        if let Some(root) = std::env::var_os("WUMING_ROUNDTRIP_FIXTURE") {
            let dir = PathBuf::from(root);
            let path = dir.join("spring.wmap").to_string_lossy().into_owned();
            assert!(cmd_import_wmap(path.clone(), "wrong".into()).is_err());
            let mappings = cmd_import_wmap(path, "test-129".into()).unwrap();
            assert_eq!(mappings.len(), 2);
            let res = restore_document("r1", input, &mappings, false);
            assert_eq!(res.exact_count, 3);
            assert_eq!(res.restored_text, expected);
            let out = run_export_restored_with_progress(
                restore_export_req(input, mappings),
                &dir.join("restored"),
                &cancel,
                |_| {},
            )
            .unwrap();
            assert_eq!(out.exported_paths.len(), 1);
            assert_eq!(
                fs::read_to_string(&out.exported_paths[0])
                    .unwrap()
                    .trim_start_matches('\u{feff}'),
                expected
            );
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("spring.wmap");
        let entries = [
            ("〔邮01〕", "demo@example.invalid"),
            ("〔邮02〕", "lab@example.invalid"),
        ]
        .into_iter()
        .map(|(token, orig)| MappingEntry {
            token: token.into(),
            orig: orig.into(),
            category: crate::domain::EntityCategory::Email,
            source: crate::domain::MatchSource::Dict,
            confidence: None,
        })
        .collect();
        cmd_export_wmap(
            entries,
            "test-129".into(),
            false,
            None,
            Some(path.to_string_lossy().into_owned()),
            None,
        )
        .unwrap();
        assert!(!fs::read_to_string(&path)
            .unwrap()
            .contains("example.invalid"));
        let revision = cmd_wmap_revision(path.to_string_lossy().into_owned()).unwrap();
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "commands::tests::saved_wmap_survives_restart_and_restored_export_reads_back",
                "--nocapture",
            ])
            .env("WUMING_ROUNDTRIP_FIXTURE", root.path())
            .status()
            .unwrap();
        assert!(child.success());
        assert_eq!(
            cmd_wmap_revision(path.to_string_lossy().into_owned()).unwrap(),
            revision
        );
        fs::write(&path, b"changed fixture").unwrap();
        assert_ne!(
            cmd_wmap_revision(path.to_string_lossy().into_owned()).unwrap(),
            revision
        );
        fs::remove_file(&path).unwrap();
        assert!(cmd_wmap_revision(path.to_string_lossy().into_owned()).is_err());
        let output = fs::read_dir(root.path().join("restored"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap();
        assert_eq!(
            fs::read_to_string(output.path())
                .unwrap()
                .trim_start_matches('\u{feff}'),
            expected
        );
    }

    #[test]
    fn export_restored_without_key_is_refused_even_when_no_placeholder_is_visible() {
        let root = make_temp_dir("export_restored_no_key");
        let out_dir = root.join(EXPORT_SUBDIR_RESTORED);
        let cancel = std::sync::atomic::AtomicBool::new(false);
        // 仿真替换稿看起来像正常文本，认不出任何占位标记。
        for text in ["启明示例公司由林演示签署。", "甲方：〔企01〕"] {
            let res = run_export_restored_with_progress(
                restore_export_req(text, Vec::new()),
                &out_dir,
                &cancel,
                |_| {},
            );
            let err = res.err().unwrap_or_else(|| panic!("没有钥匙时必须拒绝导出：{text}"));
            assert!(err.contains("钥匙"), "{err}");
            assert!(!out_dir.exists(), "被拒绝的导出不能留下文件");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn export_restored_with_key_still_works_when_nothing_matched() {
        let root = make_temp_dir("export_restored_zero_hit");
        let out_dir = root.join(EXPORT_SUBDIR_RESTORED);
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let key = vec![MappingEntry {
            token: "〔企01〕".into(),
            orig: "青禾示例有限公司".into(),
            category: crate::domain::EntityCategory::Org,
            source: crate::domain::MatchSource::Dict,
            confidence: None,
        }];
        let summary = run_export_restored_with_progress(
            restore_export_req("启明示例公司由林演示签署。", key),
            &out_dir,
            &cancel,
            |_| {},
        )
        .expect("有钥匙时不拦截");
        assert_eq!(summary.exported_paths.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn export_restored_cancel_cleans_only_current_run_and_preserves_existing() {
        let root = make_temp_dir("export_restored_cancel");
        let out_dir = root.join(EXPORT_SUBDIR_RESTORED);
        fs::create_dir_all(&out_dir).unwrap();
        let existing = out_dir.join("已有历史终稿.txt");
        fs::write(&existing, "保留历史内容").unwrap();

        let req = ExportRestoredRequest {
            items: vec![
                ExportRestoredItem {
                    doc_id: "r1".into(),
                    name: "一_已脱敏.txt".into(),
                    ext: "txt".into(),
                    source_path: None,
                    ai_text: "甲方：〔企01〕".into(),
                    fuzzy_confirmed: true,
                },
                ExportRestoredItem {
                    doc_id: "r2".into(),
                    name: "二_已脱敏.txt".into(),
                    ext: "txt".into(),
                    source_path: None,
                    ai_text: "乙方：〔企02〕".into(),
                    fuzzy_confirmed: true,
                },
            ],
            mappings: vec![
                MappingEntry {
                    token: "〔企01〕".into(),
                    orig: "星辰科技".into(),
                    category: crate::domain::EntityCategory::Org,
                    source: crate::domain::MatchSource::Dict,
                    confidence: None,
                },
                MappingEntry {
                    token: "〔企02〕".into(),
                    orig: "远航资本".into(),
                    category: crate::domain::EntityCategory::Org,
                    source: crate::domain::MatchSource::Dict,
                    confidence: None,
                },
            ],
            auto_open_folder: false,
            target_batch_dir: None,
            target_dir: None,
            target_path: None,
        };

        let cancel_mid = std::sync::atomic::AtomicBool::new(false);
        let summary = run_export_restored_with_progress(req, &out_dir, &cancel_mid, |p| {
            if p.stage == "writing" && p.current == 2 {
                cancel_mid.store(true, std::sync::atomic::Ordering::Relaxed);
            }
        })
        .expect("cancelled restore export should return Ok");
        assert!(summary.cancelled);
        assert!(summary.exported_paths.is_empty());
        assert!(existing.exists(), "pre-existing restored file must stay untouched");
        let entries: Vec<String> = fs::read_dir(&out_dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(entries, vec!["已有历史终稿.txt".to_string()]);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn export_restored_to_explicit_target_path_writes_exact_file() {
        let root = make_temp_dir("export_restored_target_path");
        let fallback = root.join("fallback");
        let custom_file = root.join("custom_nested").join("用户自定义终稿.txt");
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let key = vec![MappingEntry {
            token: "〔企01〕".into(),
            orig: "青禾示例有限公司".into(),
            category: crate::domain::EntityCategory::Org,
            source: crate::domain::MatchSource::Dict,
            confidence: None,
        }];
        let mut req = restore_export_req("甲方：〔企01〕。", key);
        req.target_path = Some(custom_file.to_string_lossy().into_owned());
        let summary = run_export_restored_with_progress(req, &fallback, &cancel, |_| {})
            .expect("single file Save As should succeed");
        assert_eq!(summary.exported_paths, vec![custom_file.to_string_lossy().into_owned()]);
        assert_eq!(
            fs::read_to_string(&custom_file).unwrap().trim_start_matches('\u{feff}'),
            "甲方：青禾示例有限公司。"
        );
        assert!(!fallback.exists(), "fallback dir should not be created when target_path is given");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn export_restored_to_custom_target_dir_writes_into_chosen_folder() {
        let root = make_temp_dir("export_restored_target_dir");
        let fallback = root.join("fallback");
        let custom_dir = root.join("my_restored_folder");
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let key = vec![MappingEntry {
            token: "〔企01〕".into(),
            orig: "青禾示例有限公司".into(),
            category: crate::domain::EntityCategory::Org,
            source: crate::domain::MatchSource::Dict,
            confidence: None,
        }];
        let mut req = restore_export_req("甲方：〔企01〕。", key);
        req.target_dir = Some(custom_dir.to_string_lossy().into_owned());
        let summary = run_export_restored_with_progress(req, &fallback, &cancel, |_| {})
            .expect("custom target_dir should succeed");
        assert_eq!(summary.output_dir, custom_dir.to_string_lossy().into_owned());
        assert_eq!(summary.exported_paths.len(), 1);
        assert!(Path::new(&summary.exported_paths[0]).starts_with(&custom_dir));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn burn_session_clears_caches_history_and_telemetry() {
        let report = cmd_burn_session();
        assert_eq!(report.cleared_onnx_cache_entries, 0);
        assert_eq!(report.cleared_onnx_sessions, 0);
        let status = TelemetryState::global().snapshot();
        assert!(status.last_export_audit.is_none());
    }

    #[test]
    fn find_wmaps_in_dirs_and_latest_batch_dir_work() {
        let root = make_temp_dir("wmap_dir_and_latest");
        let shared = root.join(EXPORT_SUBDIR_SHARED);
        let batch = root.join("20261217_2010_项目方案");
        let redacted = batch.join(EXPORT_SUBDIR_REDACTED);
        fs::create_dir_all(&shared).unwrap();
        fs::create_dir_all(&redacted).unwrap();

        let wmap = batch.join(format!("{WMAP_BATCH_FILENAME}.wmap"));
        fs::write(&wmap, b"dummy").unwrap();

        let found_from_child = cmd_find_wmaps_in_dirs(vec![redacted.to_string_lossy().to_string()]);
        assert_eq!(found_from_child.len(), 1);
        assert_eq!(PathBuf::from(&found_from_child[0]), wmap);

        let latest = find_latest_batch_dir(&root).expect("should find latest non-reserved batch dir");
        assert_eq!(latest, batch);

        let ts = crate::wmap_discovery::format_timestamp_with_seconds(0);
        assert_eq!(ts, "19700101_080000");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn filename_only_entity_redacts_and_restores_roundtrip() {
        use crate::redactor::engine::redact_batch;

        let groups = parse_dict_dsl("星辰科技有限公司 | 星辰科技 => 企\n远航资本 => 企", &HashSet::new());
        let docs = vec![DocInput { table_fields: None,
            id: "d1".into(),
            name: "远航资本_保密协议.docx".into(),
            content: "甲方与乙方就合作事宜达成一致。".into(),
        }];
        let out = redact_batch(&docs, &[], &groups, &RuleConfig::default(), false);
        assert_eq!(out.results.len(), 1);
        assert_eq!(out.results[0].redacted_name_stem, "〔企01〕_保密协议");
        assert_eq!(out.global_mappings.len(), 1);
        assert_eq!(out.global_mappings[0].orig, "远航资本");

        let replacer = |s: &str| crate::redactor::engine::apply_mappings_safely(s, &out.global_mappings, &RuleConfig::default(), &HashSet::new());
        assert_eq!(
            resolve_redacted_output_stem("远航资本_保密协议.docx", None, true, &replacer),
            "〔企01〕_保密协议"
        );
        assert_eq!(
            resolve_redacted_output_stem("远航资本_保密协议.docx", None, false, &replacer),
            "远航资本_保密协议"
        );
        assert_eq!(
            resolve_redacted_output_stem("远航资本_保密协议.docx", Some("项目A/自定义:名"), true, &replacer),
            "项目A_自定义_名"
        );

        let restore_fn = |chunk: &str| {
            restore_document("d1", chunk, &out.global_mappings, false).restored_text
        };
        assert_eq!(
            resolve_restored_output_stem("〔企01〕_保密协议_已脱敏.docx", &restore_fn),
            "远航资本_保密协议"
        );
        assert_eq!(
            resolve_restored_output_stem("普通纪要_已脱敏.docx", &restore_fn),
            "普通纪要"
        );
    }

    #[test]
    fn release_notes_url_normalizes_version_and_rejects_injection() {
        assert_eq!(
            build_release_notes_url(Some("0.3.32")),
            "https://redaction.wumingai.xyz/releases/#v0.3.32"
        );
        assert_eq!(
            build_release_notes_url(Some("  v0.3.32  ")),
            "https://redaction.wumingai.xyz/releases/#v0.3.32"
        );
        assert_eq!(
            build_release_notes_url(Some("V1.2.0-beta.1")),
            "https://redaction.wumingai.xyz/releases/#v1.2.0-beta.1"
        );
        assert_eq!(
            build_release_notes_url(None),
            "https://redaction.wumingai.xyz/releases/"
        );
        assert_eq!(
            build_release_notes_url(Some("")),
            "https://redaction.wumingai.xyz/releases/"
        );
        assert_eq!(
            build_release_notes_url(Some("0.3.32?foo=bar")),
            "https://redaction.wumingai.xyz/releases/"
        );
        assert_eq!(
            build_release_notes_url(Some("../../evil")),
            "https://redaction.wumingai.xyz/releases/"
        );
        assert_eq!(
            build_release_notes_url(Some("0.3.32\" onclick=\"alert(1)")),
            "https://redaction.wumingai.xyz/releases/"
        );
    }

    #[test]
    fn open_source_document_validates_legacy_whitelist_strictly() {
        let root = make_temp_dir("legacy_open_whitelist");
        for ext in ["doc", "wps", "xls", "et", "ppt", "dps", "DOC", "XLS"] {
            let p = root.join(format!("sample.{ext}"));
            fs::write(&p, b"dummy").unwrap();
            assert!(
                validate_legacy_source_document_path(&p).is_ok(),
                "expected legacy extension .{ext} to be allowed"
            );
        }
        for bad_ext in ["exe", "bat", "cmd", "sh", "ps1", "docx", "xlsx", "txt", "pdf"] {
            let p = root.join(format!("blocked.{bad_ext}"));
            fs::write(&p, b"dummy").unwrap();
            assert!(
                validate_legacy_source_document_path(&p).is_err(),
                "expected non-legacy/executable extension .{bad_ext} to be rejected"
            );
        }
        assert!(
            validate_legacy_source_document_path(&root).is_err(),
            "directory path must be rejected"
        );
        assert!(
            validate_legacy_source_document_path(&root.join("missing.doc")).is_err(),
            "non-existent path must be rejected"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn load_pseudo_doc_emits_structured_error_code_and_path() {
        let root = make_temp_dir("pseudo_doc_structured_err");
        let rtf_path = root.join("OA导出_rtf.doc");
        let html_path = root.join("OA导出_html.doc");
        let xml_path = root.join("OA导出_xml.doc");
        fs::write(&rtf_path, br"{\rtf1\ansi test}").unwrap();
        fs::write(&html_path, b"<!DOCTYPE html><html><body><table><tr><td>a</td></tr></table></body></html>").unwrap();
        fs::write(&xml_path, b"<?xml version=\"1.0\"?><?mso-application progid=\"Word.Document\"?><w:wordDocument/>").unwrap();

        assert!(
            crate::formats::doc_binary::PseudoDocFormat::Rtf
                .actionable_error()
                .starts_with("[PSEUDO_DOC_RTF] ")
        );
        assert!(
            crate::formats::doc_binary::PseudoDocFormat::HtmlOrMhtml
                .actionable_error()
                .starts_with("[PSEUDO_DOC_HTML] ")
        );
        assert!(
            crate::formats::doc_binary::PseudoDocFormat::WordXml2003
                .actionable_error()
                .starts_with("[PSEUDO_DOC_XML] ")
        );

        let wrapped = format_load_error_with_path(
            &html_path,
            crate::formats::doc_binary::PseudoDocFormat::HtmlOrMhtml.actionable_error(),
        );
        assert!(
            wrapped.starts_with(&format!("[PSEUDO_DOC_HTML|{}] ", html_path.to_string_lossy())),
            "expected structured prefix with path, got: {wrapped}"
        );
        assert!(wrapped.contains("OA导出_html.doc"));
        let _ = fs::remove_dir_all(&root);
    }
}
