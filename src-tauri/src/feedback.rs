//! 「问题反馈」提交。统一从后端发送，这样严格纯离线模式和联网记录都在同一处把关，
//! 页面层（CSP）不再允许直接访问反馈地址。

use crate::domain::AppSettings;
use crate::telemetry::TelemetryState;
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub const FEEDBACK_ENDPOINT: &str = "https://admin.wumingai.xyz/api/feedback";
pub const FEEDBACK_PURPOSE: &str = "问题反馈";
pub const STRICT_OFFLINE_FEEDBACK_ERROR: &str =
    "当前已开启严格纯离线模式，反馈没有发送。如需提交，请先在「设置 → 安全与数据」关闭该模式。";

/// 字段与 `src/types.ts` 的 `FeedbackSubmission` 一致。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackSubmission {
    pub site: String,
    pub content: String,
    pub contact: String,
    pub app_version: String,
    pub os_name: String,
    pub os_version: String,
    pub arch: String,
    pub meta: serde_json::Value,
    pub screenshots: Vec<String>,
}

/// 提交反馈，返回服务端的反馈编号。严格纯离线模式下直接拒绝，不建立任何连接。
pub async fn submit_feedback(
    endpoint: &str,
    settings: &AppSettings,
    telemetry: &TelemetryState,
    submission: &FeedbackSubmission,
) -> Result<Option<i64>, String> {
    if settings.strict_offline_mode {
        return Err(STRICT_OFFLINE_FEEDBACK_ERROR.into());
    }

    let body = serde_json::to_vec(submission).map_err(|e| format!("整理反馈内容失败: {e}"))?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(90))
        .user_agent(concat!("wuming-redaction/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("初始化网络失败: {e}"))?;

    telemetry.record_outbound_request(FEEDBACK_PURPOSE, endpoint);
    let response = client
        .post(endpoint)
        .header("Content-Type", "application/json")
        .header("X-Site-Id", &submission.site)
        .body(body)
        .send()
        .await
        .map_err(|_| "网络异常，提交失败，请稍后重试".to_string())?;

    let status = response.status();
    let data: serde_json::Value = response
        .bytes()
        .await
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    if !status.is_success() {
        return Err(data["error"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| format!("提交失败（HTTP {}）", status.as_u16())));
    }
    Ok(data["id"].as_i64())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    struct MockServer {
        endpoint: String,
        connections: Arc<AtomicUsize>,
        last_request: Arc<Mutex<String>>,
    }

    async fn mock_server(status: &'static str, body: &'static str) -> MockServer {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/api/feedback", listener.local_addr().unwrap());
        let connections = Arc::new(AtomicUsize::new(0));
        let last_request = Arc::new(Mutex::new(String::new()));
        let (count, saved) = (Arc::clone(&connections), Arc::clone(&last_request));
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                count.fetch_add(1, Ordering::SeqCst);
                let mut raw = Vec::new();
                let mut buf = [0u8; 4096];
                // 读到 JSON 结尾为止（请求体可能与请求头分开到达）
                while !raw.ends_with(b"}") {
                    match socket.read(&mut buf).await {
                        Ok(n) if n > 0 => raw.extend_from_slice(&buf[..n]),
                        _ => break,
                    }
                }
                *saved.lock().unwrap() = String::from_utf8_lossy(&raw).to_string();
                let _ = socket
                    .write_all(
                        format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await;
            }
        });
        MockServer {
            endpoint,
            connections,
            last_request,
        }
    }

    fn sample() -> FeedbackSubmission {
        FeedbackSubmission {
            site: "redaction".into(),
            content: "测试反馈".into(),
            app_version: "0.0.0".into(),
            meta: serde_json::json!({ "tab": "redact" }),
            screenshots: vec!["data:image/jpeg;base64,AAAA".into()],
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn strict_offline_blocks_feedback_before_any_connection() {
        let server = mock_server("200 OK", r#"{"id":1}"#).await;
        let telemetry = TelemetryState::new();
        let settings = AppSettings {
            strict_offline_mode: true,
            ..Default::default()
        };

        let err = submit_feedback(&server.endpoint, &settings, &telemetry, &sample())
            .await
            .unwrap_err();

        assert_eq!(err, STRICT_OFFLINE_FEEDBACK_ERROR);
        assert_eq!(server.connections.load(Ordering::SeqCst), 0);
        assert_eq!(telemetry.snapshot().outbound_request_count, 0);
    }

    #[tokio::test]
    async fn standard_mode_sends_feedback_and_records_it() {
        let server = mock_server("200 OK", r#"{"ok":true,"id":42}"#).await;
        let telemetry = TelemetryState::new();

        let id = submit_feedback(&server.endpoint, &AppSettings::default(), &telemetry, &sample())
            .await
            .unwrap();

        assert_eq!(id, Some(42));
        assert_eq!(server.connections.load(Ordering::SeqCst), 1);
        let request = server.last_request.lock().unwrap().clone();
        assert!(request.to_lowercase().contains("x-site-id: redaction"));
        assert!(request.contains(r#""appVersion":"0.0.0""#));
        assert!(request.contains("测试反馈"));

        let snap = telemetry.snapshot();
        assert_eq!(snap.outbound_request_count, 1);
        assert_eq!(snap.recent_outbound_requests[0].purpose, FEEDBACK_PURPOSE);
        assert!(snap.recent_outbound_requests[0]
            .target_domain
            .starts_with("127.0.0.1:"));
    }

    #[tokio::test]
    async fn server_error_message_is_shown_and_attempt_is_still_recorded() {
        let server = mock_server(
            "429 Too Many Requests",
            r#"{"error":"提交过于频繁，请稍后再试"}"#,
        )
        .await;
        let telemetry = TelemetryState::new();

        let err = submit_feedback(&server.endpoint, &AppSettings::default(), &telemetry, &sample())
            .await
            .unwrap_err();

        assert_eq!(err, "提交过于频繁，请稍后再试");
        assert_eq!(telemetry.snapshot().outbound_request_count, 1);
    }

    #[test]
    fn page_layer_cannot_reach_external_hosts_directly() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let csp = conf["app"]["security"]["csp"].as_str().unwrap();
        assert!(!csp.contains("http"), "CSP 不应放行外部地址: {csp}");
    }
}
