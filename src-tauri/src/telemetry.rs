use crate::domain::{AppSettings, ExecutionProviderKind, ExportAuditSummary, LayerHitStats};
use crate::mapping_history::get_mapping_history_stats;
use crate::redactor::engine::onnx_doc_cache_len;
use crate::redactor::hardware::detect_hardware_acceleration;
use crate::redactor::model_adapter::builtin_model_catalog;
use crate::redactor::model_import::current_utc_iso8601;
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};

pub const MAX_RECENT_OUTBOUND_RECORDS: usize = 10;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboundRequestRecord {
    pub purpose: String,
    pub target_domain: String,
    pub timestamp: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityStatus {
    pub outbound_request_count: u64,
    pub recent_outbound_requests: Vec<OutboundRequestRecord>,
    pub active_model_name: String,
    pub active_backend: String,
    pub last_redact_duration_ms: Option<u64>,
    pub last_layer_counts: LayerHitStats,
    #[serde(default)]
    pub onnx_cache_entries: usize,
    #[serde(default)]
    pub memory_history_entries: usize,
    #[serde(default)]
    pub encrypted_disk_history_entries: usize,
    #[serde(default)]
    pub plaintext_disk_history_present: bool,
    #[serde(default)]
    pub encrypted_history_unreadable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_export_audit: Option<ExportAuditSummary>,
}

pub struct TelemetryState {
    inner: Mutex<SecurityStatus>,
}

impl Default for TelemetryState {
    fn default() -> Self {
        Self::new()
    }
}

impl TelemetryState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(SecurityStatus::default()),
        }
    }

    pub fn global() -> &'static TelemetryState {
        static INSTANCE: OnceLock<TelemetryState> = OnceLock::new();
        INSTANCE.get_or_init(TelemetryState::new)
    }

    pub fn record_outbound_request(&self, purpose: &str, url_or_domain: &str) {
        let domain = extract_domain(url_or_domain);
        let record = OutboundRequestRecord {
            purpose: purpose.to_string(),
            target_domain: domain,
            timestamp: current_utc_iso8601(),
        };
        if let Ok(mut guard) = self.inner.lock() {
            guard.outbound_request_count = guard.outbound_request_count.saturating_add(1);
            guard.recent_outbound_requests.insert(0, record);
            if guard.recent_outbound_requests.len() > MAX_RECENT_OUTBOUND_RECORDS {
                guard
                    .recent_outbound_requests
                    .truncate(MAX_RECENT_OUTBOUND_RECORDS);
            }
        }
    }

    pub fn record_redaction_run(
        &self,
        duration_ms: u64,
        layer_counts: LayerHitStats,
        active_model_name: String,
        active_backend: String,
    ) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.last_redact_duration_ms = Some(duration_ms);
            guard.last_layer_counts = layer_counts;
            guard.active_model_name = active_model_name;
            guard.active_backend = active_backend;
        }
    }

    pub fn record_export_audit(&self, audit: ExportAuditSummary) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.last_export_audit = Some(audit);
        }
    }

    pub fn clear_session_telemetry(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.last_export_audit = None;
            guard.last_redact_duration_ms = None;
            guard.last_layer_counts = LayerHitStats::default();
        }
    }

    pub fn snapshot(&self) -> SecurityStatus {
        self.inner
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn snapshot_with_context(&self, settings: &AppSettings) -> SecurityStatus {
        let mut status = self.snapshot();
        if status.active_model_name.is_empty() || status.active_backend.is_empty() {
            let (fallback_model, fallback_backend) = derive_default_engine_labels(settings);
            if status.active_model_name.is_empty() {
                status.active_model_name = fallback_model;
            }
            if status.active_backend.is_empty() {
                status.active_backend = fallback_backend;
            }
        }
        let hist = get_mapping_history_stats();
        status.onnx_cache_entries = onnx_doc_cache_len();
        status.memory_history_entries = hist.memory_entries;
        status.encrypted_disk_history_entries = hist.encrypted_disk_entries;
        status.plaintext_disk_history_present = hist.legacy_plaintext_exists;
        status.encrypted_history_unreadable = hist.encrypted_unreadable;
        status
    }
}

pub fn format_provider_label(kind: ExecutionProviderKind) -> &'static str {
    match kind {
        ExecutionProviderKind::Coreml => "CoreML",
        ExecutionProviderKind::Metal => "Metal",
        ExecutionProviderKind::Directml => "DirectML",
        ExecutionProviderKind::Cuda => "CUDA",
        ExecutionProviderKind::Cpu => "CPU",
    }
}

pub fn extract_domain(url_or_domain: &str) -> String {
    let trimmed = url_or_domain.trim();
    if trimmed.is_empty() {
        return "unknown".to_string();
    }
    if let Ok(parsed) = reqwest::Url::parse(trimmed) {
        if let Some(host) = parsed.host_str() {
            if let Some(port) = parsed.port() {
                return format!("{host}:{port}");
            }
            return host.to_string();
        }
    }
    // Fallback: strip scheme/path if url::Url didn't parse
    let no_scheme = trimmed
        .split("://")
        .nth(1)
        .unwrap_or(trimmed);
    no_scheme
        .split('/')
        .next()
        .unwrap_or(trimmed)
        .to_string()
}

pub fn derive_default_engine_labels(settings: &AppSettings) -> (String, String) {
    if !settings.offline_model_enabled || settings.enabled_model_ids.is_empty() {
        return ("未启用模型".to_string(), "未启用模型".to_string());
    }

    let catalog = builtin_model_catalog();
    let active_names: Vec<String> = settings
        .enabled_model_ids
        .iter()
        .filter_map(|id| {
            catalog
                .iter()
                .find(|m| m.id == *id && m.installed && m.engine_ready)
                .map(|m| m.name.clone())
        })
        .collect();

    if active_names.is_empty() {
        return ("未启用模型".to_string(), "未启用模型".to_string());
    }

    let model_name = if active_names.len() == 1 {
        active_names[0].clone()
    } else {
        format!("{} 等 {} 个模型", active_names[0], active_names.len())
    };

    let has_neural = settings
        .enabled_model_ids
        .iter()
        .any(|id| id != "astrlink" && catalog.iter().any(|m| m.id == *id && m.installed && m.engine_ready));

    let backend = if has_neural {
        let hw = detect_hardware_acceleration(settings.compute_preference);
        hw.onnx_provider_chain
            .first()
            .copied()
            .map(format_provider_label)
            .unwrap_or("CPU")
            .to_string()
    } else {
        "CPU".to_string()
    };

    (model_name, backend)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telemetry_tracks_outbound_requests_and_caps_at_ten() {
        let state = TelemetryState::new();
        assert_eq!(state.snapshot().outbound_request_count, 0);
        assert!(state.snapshot().recent_outbound_requests.is_empty());

        for i in 1..=12 {
            state.record_outbound_request(
                if i % 2 == 0 { "模型下载" } else { "更新检查" },
                &format!("https://mirror{i}.example.com/path/file.onnx"),
            );
        }

        let snap = state.snapshot();
        assert_eq!(snap.outbound_request_count, 12);
        assert_eq!(snap.recent_outbound_requests.len(), MAX_RECENT_OUTBOUND_RECORDS);
        // Most recent first
        assert_eq!(snap.recent_outbound_requests[0].target_domain, "mirror12.example.com");
        assert_eq!(snap.recent_outbound_requests[0].purpose, "模型下载");
        assert_eq!(snap.recent_outbound_requests[9].target_domain, "mirror3.example.com");
        assert!(!snap.recent_outbound_requests[0].timestamp.is_empty());
    }

    #[test]
    fn telemetry_records_redaction_duration_and_layer_counts() {
        let state = TelemetryState::new();
        let stats = LayerHitStats {
            dict_count: 5,
            regex_count: 3,
            model_count: 2,
            low_confidence_count: 1,
        };
        state.record_redaction_run(
            18,
            stats.clone(),
            "内置中文规则基线".to_string(),
            "CoreML".to_string(),
        );

        let snap = state.snapshot();
        assert_eq!(snap.last_redact_duration_ms, Some(18));
        assert_eq!(snap.last_layer_counts, stats);
        assert_eq!(snap.active_model_name, "内置中文规则基线");
        assert_eq!(snap.active_backend, "CoreML");
    }

    #[test]
    fn extract_domain_handles_urls_ports_and_bare_hosts() {
        assert_eq!(
            extract_domain("https://redaction.wumingai.xyz/latest.json"),
            "redaction.wumingai.xyz"
        );
        assert_eq!(
            extract_domain("http://127.0.0.1:8789/models/manifest.json"),
            "127.0.0.1:8789"
        );
        assert_eq!(extract_domain("hf-mirror.com"), "hf-mirror.com");
    }
}
