//! 「问题反馈」提交。统一从后端发送，这样严格纯离线模式和联网记录都在同一处把关，
//! 页面层（CSP）不再允许直接访问反馈地址。

use crate::domain::AppSettings;
use crate::formats::SUPPORTED_DOCUMENT_EXTENSIONS;
use crate::telemetry::TelemetryState;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;

pub const FEEDBACK_ENDPOINT: &str = "https://admin.wumingai.xyz/api/feedback";
pub const FEEDBACK_PURPOSE: &str = "问题反馈";
pub const STRICT_OFFLINE_FEEDBACK_ERROR: &str =
    "当前已开启严格纯离线模式，反馈没有发送。如需提交，请先在「设置 → 安全与数据」关闭该模式。";

pub const MAX_FEEDBACK_ATTACHMENTS: usize = 2;
pub const MAX_FEEDBACK_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_FEEDBACK_ATTACHMENTS_TOTAL_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_FEEDBACK_IMAGE_BYTES: usize = 6 * 1024 * 1024;

const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp"];

/// 反馈附带的相关文档（选填）。桌面端优先传 `path` 由 Rust 读取原始字节直传，避免 Base64 膨胀。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackAttachmentInput {
    pub name: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes_base64: Option<String>,
}

/// 桌面端通过原生对话框或拖放选入反馈窗口的文件元信息。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedFeedbackFile {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
    pub is_image: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_data_url: Option<String>,
}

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
    #[serde(default)]
    pub attachments: Vec<FeedbackAttachmentInput>,
}

fn sanitize_filename(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .to_string();
    if cleaned.is_empty() {
        "document".to_string()
    } else {
        cleaned
    }
}

fn extract_ext(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
}

pub fn inspect_feedback_files(paths: &[String]) -> Vec<InspectedFeedbackFile> {
    let mut out = Vec::new();
    for raw_path in paths {
        let p = Path::new(raw_path);
        let Ok(meta) = std::fs::metadata(p) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .map(sanitize_filename)
            .unwrap_or_else(|| "document".to_string());
        let ext = extract_ext(&name);
        let size = meta.len();
        let is_image = IMAGE_EXTENSIONS.contains(&ext.as_str());
        let image_data_url = if is_image && size > 0 && size <= MAX_FEEDBACK_IMAGE_BYTES as u64 {
            std::fs::read(p).ok().map(|bytes| {
                let mime = match ext.as_str() {
                    "png" => "image/png",
                    "webp" => "image/webp",
                    "gif" => "image/gif",
                    "bmp" => "image/bmp",
                    _ => "image/jpeg",
                };
                format!("data:{mime};base64,{}", B64.encode(bytes))
            })
        } else {
            None
        };
        out.push(InspectedFeedbackFile {
            path: raw_path.clone(),
            name,
            ext,
            size,
            is_image,
            image_data_url,
        });
    }
    out
}

fn validate_attachment_meta(name: &str, size: usize) -> Result<String, String> {
    let clean_name = sanitize_filename(name);
    let ext = extract_ext(&clean_name);
    if ext == "wmap" {
        return Err("为保护您的数据安全，反馈禁止上传 .wmap 还原钥匙文件".into());
    }
    if ext.is_empty() || !SUPPORTED_DOCUMENT_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!(
            "暂不支持上传 .{} 文件，仅支持办公文档与纯文本（docx/doc/wps/xlsx/xls/et/pptx/ppt/dps/pdf/csv/txt/md）",
            if ext.is_empty() { "未知" } else { &ext }
        ));
    }
    if size == 0 {
        return Err(format!("文档「{clean_name}」内容为空，无法上传"));
    }
    if size > MAX_FEEDBACK_ATTACHMENT_BYTES {
        return Err(format!(
            "文档「{clean_name}」超过单文件 {}MB 上限，请裁剪为最小复现样例后再上传",
            MAX_FEEDBACK_ATTACHMENT_BYTES / (1024 * 1024)
        ));
    }
    Ok(clean_name)
}

async fn load_and_validate_attachments(
    attachments: &[FeedbackAttachmentInput],
) -> Result<Vec<(String, Vec<u8>)>, String> {
    if attachments.is_empty() {
        return Ok(Vec::new());
    }
    if attachments.len() > MAX_FEEDBACK_ATTACHMENTS {
        return Err(format!("最多只能附带 {MAX_FEEDBACK_ATTACHMENTS} 个相关文档"));
    }

    let mut prepared = Vec::with_capacity(attachments.len());
    let mut total_bytes: usize = 0;

    for item in attachments {
        let clean_name = sanitize_filename(&item.name);
        let ext = extract_ext(&clean_name);
        if ext == "wmap" {
            return Err("为保护您的数据安全，反馈禁止上传 .wmap 还原钥匙文件".into());
        }
        if ext.is_empty() || !SUPPORTED_DOCUMENT_EXTENSIONS.contains(&ext.as_str()) {
            return Err(format!(
                "暂不支持上传 .{} 文件，仅支持办公文档与纯文本（docx/doc/wps/xlsx/xls/et/pptx/ppt/dps/pdf/csv/txt/md）",
                if ext.is_empty() { "未知" } else { &ext }
            ));
        }

        let bytes = if let Some(ref p) = item.path {
            let meta = tokio::fs::metadata(p)
                .await
                .map_err(|_| format!("无法读取文档「{clean_name}」，请确认文件仍然存在"))?;
            if !meta.is_file() {
                return Err(format!("文档「{clean_name}」不是有效文件"));
            }
            if meta.len() > MAX_FEEDBACK_ATTACHMENT_BYTES as u64 {
                return Err(format!(
                    "文档「{clean_name}」超过单文件 {}MB 上限，请裁剪为最小复现样例后再上传",
                    MAX_FEEDBACK_ATTACHMENT_BYTES / (1024 * 1024)
                ));
            }
            tokio::fs::read(p)
                .await
                .map_err(|_| format!("读取文档「{clean_name}」失败，请检查文件权限"))?
        } else if let Some(ref b64) = item.bytes_base64 {
            let trimmed = b64.trim();
            let raw_b64 = trimmed
                .split_once(',')
                .filter(|(prefix, _)| prefix.to_ascii_lowercase().starts_with("data:"))
                .map(|(_, data)| data)
                .unwrap_or(trimmed);
            B64.decode(raw_b64)
                .map_err(|_| format!("文档「{clean_name}」内容编码无效"))?
        } else {
            return Err(format!("文档「{clean_name}」缺少文件内容"));
        };

        let validated_name = validate_attachment_meta(&clean_name, bytes.len())?;
        total_bytes = total_bytes.saturating_add(bytes.len());
        if total_bytes > MAX_FEEDBACK_ATTACHMENTS_TOTAL_BYTES {
            return Err(format!(
                "相关文档总大小超过 {}MB 上限",
                MAX_FEEDBACK_ATTACHMENTS_TOTAL_BYTES / (1024 * 1024)
            ));
        }
        prepared.push((validated_name, bytes));
    }

    Ok(prepared)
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

    let prepared_docs = load_and_validate_attachments(&submission.attachments).await?;

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(90))
        .user_agent(concat!("wuming-redaction/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("初始化网络失败: {e}"))?;

    let response = if prepared_docs.is_empty() {
        let body = serde_json::to_vec(submission).map_err(|e| format!("整理反馈内容失败: {e}"))?;
        telemetry.record_outbound_request(FEEDBACK_PURPOSE, endpoint);
        client
            .post(endpoint)
            .header("Content-Type", "application/json")
            .header("X-Site-Id", &submission.site)
            .body(body)
            .send()
            .await
            .map_err(|_| "网络异常，提交失败，请稍后重试".to_string())?
    } else {
        let payload_json = serde_json::json!({
            "site": submission.site,
            "content": submission.content,
            "contact": submission.contact,
            "appVersion": submission.app_version,
            "osName": submission.os_name,
            "osVersion": submission.os_version,
            "arch": submission.arch,
            "meta": submission.meta,
            "screenshots": submission.screenshots,
        });
        let payload_str =
            serde_json::to_string(&payload_json).map_err(|e| format!("整理反馈内容失败: {e}"))?;
        let mut form = reqwest::multipart::Form::new().text("payload", payload_str);
        for (name, bytes) in prepared_docs {
            let part = reqwest::multipart::Part::bytes(bytes)
                .file_name(name)
                .mime_str("application/octet-stream")
                .map_err(|e| format!("封装文档附件失败: {e}"))?;
            form = form.part("attachments", part);
        }

        telemetry.record_outbound_request(FEEDBACK_PURPOSE, endpoint);
        client
            .post(endpoint)
            .header("X-Site-Id", &submission.site)
            .multipart(form)
            .send()
            .await
            .map_err(|_| "网络异常，提交失败，请稍后重试".to_string())?
    };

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
                let mut content_length: Option<usize> = None;
                let mut header_end: Option<usize> = None;
                loop {
                    match socket.read(&mut buf).await {
                        Ok(n) if n > 0 => {
                            raw.extend_from_slice(&buf[..n]);
                            if header_end.is_none() {
                                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                                    header_end = Some(pos + 4);
                                    let hdr = String::from_utf8_lossy(&raw[..pos]);
                                    for line in hdr.lines() {
                                        if let Some((k, v)) = line.split_once(':') {
                                            if k.trim().eq_ignore_ascii_case("content-length") {
                                                content_length = v.trim().parse().ok();
                                            }
                                        }
                                    }
                                }
                            }
                            if let (Some(he), Some(cl)) = (header_end, content_length) {
                                if raw.len() >= he + cl {
                                    break;
                                }
                            } else if header_end.is_some() && raw.ends_with(b"}") {
                                break;
                            }
                        }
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
    async fn multipart_submission_sends_local_documents_without_base64() {
        let server = mock_server("200 OK", r#"{"ok":true,"id":88,"attachments":2}"#).await;
        let telemetry = TelemetryState::new();
        let dir = tempfile::tempdir().unwrap();
        let docx_path = dir.path().join("合同复现.docx");
        let txt_path = dir.path().join("说明.txt");
        std::fs::write(&docx_path, b"PK\x03\x04mock-docx-content").unwrap();
        std::fs::write(&txt_path, "脱敏排查说明".as_bytes()).unwrap();

        let mut sub = sample();
        sub.attachments = vec![
            FeedbackAttachmentInput {
                name: "合同复现.docx".into(),
                size: 21,
                path: Some(docx_path.to_string_lossy().into_owned()),
                bytes_base64: None,
            },
            FeedbackAttachmentInput {
                name: "说明.txt".into(),
                size: 18,
                path: Some(txt_path.to_string_lossy().into_owned()),
                bytes_base64: None,
            },
        ];

        let id = submit_feedback(&server.endpoint, &AppSettings::default(), &telemetry, &sub)
            .await
            .unwrap();
        assert_eq!(id, Some(88));
        assert_eq!(server.connections.load(Ordering::SeqCst), 1);
        let request = server.last_request.lock().unwrap().clone();
        assert!(request.to_lowercase().contains("content-type: multipart/form-data;"));
        assert!(request.to_lowercase().contains("x-site-id: redaction"));
        assert!(request.contains("name=\"payload\""));
        assert!(request.contains("name=\"attachments\""));
        assert!(request.contains("mock-docx-content"));
        assert!(request.contains("脱敏排查说明"));
    }

    #[tokio::test]
    async fn invalid_attachments_are_blocked_before_network_connection() {
        let server = mock_server("200 OK", r#"{"id":99}"#).await;
        let telemetry = TelemetryState::new();
        let dir = tempfile::tempdir().unwrap();

        // 1. .wmap 还原钥匙硬拦截
        let wmap_path = dir.path().join("还原钥匙.wmap");
        std::fs::write(&wmap_path, b"{}").unwrap();
        let mut sub = sample();
        sub.attachments = vec![FeedbackAttachmentInput {
            name: "还原钥匙.wmap".into(),
            size: 2,
            path: Some(wmap_path.to_string_lossy().into_owned()),
            bytes_base64: None,
        }];
        let err = submit_feedback(&server.endpoint, &AppSettings::default(), &telemetry, &sub)
            .await
            .unwrap_err();
        assert!(err.contains(".wmap"), "{err}");

        // 2. 非白名单 .html 拦截
        let html_path = dir.path().join("evil.html");
        std::fs::write(&html_path, b"<script>alert(1)</script>").unwrap();
        sub.attachments = vec![FeedbackAttachmentInput {
            name: "evil.html".into(),
            size: 25,
            path: Some(html_path.to_string_lossy().into_owned()),
            bytes_base64: None,
        }];
        let err = submit_feedback(&server.endpoint, &AppSettings::default(), &telemetry, &sub)
            .await
            .unwrap_err();
        assert!(err.contains("暂不支持"), "{err}");

        // 3. 超过 2 个文档拦截
        let txt_path = dir.path().join("a.txt");
        std::fs::write(&txt_path, b"hello").unwrap();
        let one = FeedbackAttachmentInput {
            name: "a.txt".into(),
            size: 5,
            path: Some(txt_path.to_string_lossy().into_owned()),
            bytes_base64: None,
        };
        sub.attachments = vec![one.clone(), one.clone(), one];
        let err = submit_feedback(&server.endpoint, &AppSettings::default(), &telemetry, &sub)
            .await
            .unwrap_err();
        assert!(err.contains("最多"), "{err}");

        // 4. 超过单文件 10MB 拦截
        let big_path = dir.path().join("big.txt");
        std::fs::write(&big_path, vec![b'a'; MAX_FEEDBACK_ATTACHMENT_BYTES + 1]).unwrap();
        sub.attachments = vec![FeedbackAttachmentInput {
            name: "big.txt".into(),
            size: (MAX_FEEDBACK_ATTACHMENT_BYTES + 1) as u64,
            path: Some(big_path.to_string_lossy().into_owned()),
            bytes_base64: None,
        }];
        let err = submit_feedback(&server.endpoint, &AppSettings::default(), &telemetry, &sub)
            .await
            .unwrap_err();
        assert!(err.contains("10MB"), "{err}");

        assert_eq!(server.connections.load(Ordering::SeqCst), 0);
        assert_eq!(telemetry.snapshot().outbound_request_count, 0);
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
