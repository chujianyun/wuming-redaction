use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Notify;
use wuming_redaction_lib::domain::{AppSettings, InstallOrigin, VerificationStatus};
use wuming_redaction_lib::redactor::model_adapter::{
    read_installed_metadata, scan_models_in_dir, DOWNLOADS_SUBDIR,
};
use wuming_redaction_lib::redactor::model_downloader::{
    DownloadStage, ModelDownloadManager, ModelDownloadProgress,
};
use wuming_redaction_lib::redactor::model_import::STAGING_SUBDIR;
use wuming_redaction_lib::redactor::model_sources::{
    ModelDownloadSource, ResolvedArtifactFile, ResolvedDownloadPlan,
};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn build_zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default();
        for (name, data) in entries {
            writer.start_file(*name, opts).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }
    cursor.into_inner()
}

#[derive(Clone)]
enum MockRoute {
    Static {
        body: Vec<u8>,
        support_range: bool,
        content_type: &'static str,
    },
    Status(u16, &'static str),
    Truncated {
        declared_len: usize,
        actual_chunk: Vec<u8>,
    },
    /// Sends `first_chunk`, notifies `chunk_sent`, then waits for `release` before sending `rest`.
    GatedStream {
        first_chunk: Vec<u8>,
        rest: Vec<u8>,
        chunk_sent: Arc<Notify>,
        release: Arc<Notify>,
    },
}

#[derive(Debug, Clone)]
struct RecordedRequest {
    path: String,
    range_header: Option<String>,
}

struct MockHttpServer {
    base_url: String,
    request_count: Arc<AtomicUsize>,
    requests: Arc<Mutex<Vec<RecordedRequest>>>,
    _handle: tokio::task::JoinHandle<()>,
}

impl MockHttpServer {
    async fn start(routes: HashMap<String, MockRoute>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let request_count = Arc::new(AtomicUsize::new(0));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let count_clone = Arc::clone(&request_count);
        let reqs_clone = Arc::clone(&requests);
        let routes = Arc::new(routes);

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let count = Arc::clone(&count_clone);
                let reqs = Arc::clone(&reqs_clone);
                let routes = Arc::clone(&routes);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = match socket.read(&mut buf).await {
                        Ok(n) if n > 0 => n,
                        _ => return,
                    };
                    count.fetch_add(1, Ordering::SeqCst);
                    let req_str = String::from_utf8_lossy(&buf[..n]);
                    let mut lines = req_str.lines();
                    let first_line = lines.next().unwrap_or("");
                    let path = first_line
                        .split_whitespace()
                        .nth(1)
                        .unwrap_or("/")
                        .to_string();
                    let mut range_header: Option<String> = None;
                    let mut range_start: Option<usize> = None;
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("range") {
                                let v = v.trim();
                                range_header = Some(v.to_string());
                                if let Some(rest) = v.strip_prefix("bytes=") {
                                    if let Some(start_str) = rest.split('-').next() {
                                        range_start = start_str.parse::<usize>().ok();
                                    }
                                }
                            }
                        }
                    }

                    reqs.lock().unwrap().push(RecordedRequest {
                        path: path.clone(),
                        range_header,
                    });

                    match routes.get(&path) {
                        Some(MockRoute::Static {
                            body,
                            support_range,
                            content_type,
                        }) => {
                            if *support_range {
                                if let Some(start) = range_start {
                                    if start < body.len() {
                                        let slice = &body[start..];
                                        let end = body.len() - 1;
                                        let header = format!(
                                            "HTTP/1.1 206 Partial Content\r\nContent-Type: {content_type}\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {start}-{end}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                            body.len(),
                                            slice.len()
                                        );
                                        let _ = socket.write_all(header.as_bytes()).await;
                                        let _ = socket.write_all(slice).await;
                                        let _ = socket.shutdown().await;
                                        return;
                                    } else {
                                        let header = format!(
                                            "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                                            body.len()
                                        );
                                        let _ = socket.write_all(header.as_bytes()).await;
                                        let _ = socket.shutdown().await;
                                        return;
                                    }
                                }
                            }
                            let header = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                body.len()
                            );
                            let _ = socket.write_all(header.as_bytes()).await;
                            let _ = socket.write_all(body).await;
                            let _ = socket.shutdown().await;
                        }
                        Some(MockRoute::Status(code, reason)) => {
                            let header = format!(
                                "HTTP/1.1 {code} {reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            );
                            let _ = socket.write_all(header.as_bytes()).await;
                            let _ = socket.shutdown().await;
                        }
                        Some(MockRoute::Truncated {
                            declared_len,
                            actual_chunk,
                        }) => {
                            let header = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {declared_len}\r\nConnection: close\r\n\r\n"
                            );
                            let _ = socket.write_all(header.as_bytes()).await;
                            let _ = socket.write_all(actual_chunk).await;
                            let _ = socket.shutdown().await;
                        }
                        Some(MockRoute::GatedStream {
                            first_chunk,
                            rest,
                            chunk_sent,
                            release,
                        }) => {
                            let total = first_chunk.len() + rest.len();
                            let header = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {total}\r\nConnection: close\r\n\r\n"
                            );
                            if socket.write_all(header.as_bytes()).await.is_err() {
                                return;
                            }
                            if socket.write_all(first_chunk).await.is_err() {
                                return;
                            }
                            let _ = socket.flush().await;
                            chunk_sent.notify_waiters();
                            release.notified().await;
                            let _ = socket.write_all(rest).await;
                            let _ = socket.shutdown().await;
                        }
                        None => {
                            let header = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                            let _ = socket.write_all(header.as_bytes()).await;
                            let _ = socket.shutdown().await;
                        }
                    }
                });
            }
        });

        Self {
            base_url: format!("http://{addr}"),
            request_count,
            requests,
            _handle: handle,
        }
    }

    fn hits(&self) -> usize {
        self.request_count.load(Ordering::SeqCst)
    }

    fn recorded_requests(&self) -> Vec<RecordedRequest> {
        self.requests.lock().unwrap().clone()
    }
}

#[tokio::test]
async fn strict_offline_mode_rejects_download_with_zero_network_requests() {
    let payload = b"onnx-binary-model-data".to_vec();
    let mut routes = HashMap::new();
    routes.insert(
        "/uie/uie-nano-int8.onnx".to_string(),
        MockRoute::Static {
            body: payload.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = ModelDownloadManager::new();

    let settings = AppSettings {
        strict_offline_mode: true,
        custom_model_source_url: Some(server.base_url.clone()),
        ..AppSettings::default()
    };

    let err = manager
        .download_model(&models_dir, "uie", &settings, |_| {})
        .await
        .expect_err("strict offline mode must reject download");

    assert!(
        err.contains("严格纯离线"),
        "expected strict offline error message, got: {err}"
    );
    assert_eq!(
        server.hits(),
        0,
        "strict offline mode must make zero network requests"
    );
    assert!(!models_dir.join("uie").exists());
}

#[tokio::test]
async fn full_download_single_onnx_and_zip_verifies_sha256_installs_atomically_and_cleans_part() {
    let onnx_payload = vec![0x42u8; 64 * 1024 + 123];
    let onnx_sha = sha256_hex(&onnx_payload);

    let zip_payload = build_zip_bytes(&[
        ("nested/model.onnx", b"zipped-onnx-weights-v1"),
        ("nested/tokenizer.json", b"{\"vocab\": 100}"),
    ]);
    let zip_sha = sha256_hex(&zip_payload);

    let mut routes = HashMap::new();
    routes.insert(
        "/uie/uie-nano-int8.onnx".to_string(),
        MockRoute::Static {
            body: onnx_payload.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    routes.insert(
        "/packages/lfm25.zip".to_string(),
        MockRoute::Static {
            body: zip_payload.clone(),
            support_range: true,
            content_type: "application/zip",
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = ModelDownloadManager::new();

    // 1. Single .onnx download
    let onnx_url = format!("{}/uie/uie-nano-int8.onnx", server.base_url);
    let plan = ResolvedDownloadPlan {
        model_id: "uie".into(),
        artifact_filename: "uie-nano-int8.onnx".into(),
        expected_bytes: Some(onnx_payload.len() as u64),
        expected_sha256: Some(onnx_sha.clone()),
        candidates: vec![ModelDownloadSource {
            name: "Local Mock".into(),
            url: onnx_url.clone(),
            priority: 1,
        }],
        files: Vec::new(),
    };

    let mut events: Vec<ModelDownloadProgress> = Vec::new();
    let outcome = manager
        .download_with_plan(&models_dir, &plan, false, |ev| events.push(ev))
        .await
        .expect("full onnx download should succeed");

    assert_eq!(outcome.model_dir, models_dir.join("uie"));
    assert_eq!(
        outcome.primary_file_path,
        models_dir.join("uie/uie-nano-int8.onnx")
    );
    assert_eq!(std::fs::read(&outcome.primary_file_path).unwrap(), onnx_payload);
    assert_eq!(outcome.metadata.install_origin, InstallOrigin::Downloaded);
    assert_eq!(
        outcome.metadata.verification_status,
        VerificationStatus::Verified
    );
    assert_eq!(outcome.metadata.sha256.as_deref(), Some(onnx_sha.as_str()));
    assert_eq!(outcome.metadata.source_url.as_deref(), Some(onnx_url.as_str()));
    assert_eq!(
        read_installed_metadata(&outcome.model_dir).unwrap(),
        outcome.metadata
    );
    assert!(
        !models_dir.join(DOWNLOADS_SUBDIR).join("uie.part").exists(),
        ".part file must be cleaned up after successful install"
    );

    assert!(events.iter().any(|e| e.stage == DownloadStage::Downloading));
    assert!(events.iter().any(|e| e.stage == DownloadStage::Verifying));
    assert_eq!(events.last().unwrap().stage, DownloadStage::Done);
    assert_eq!(
        events.last().unwrap().downloaded_bytes,
        onnx_payload.len() as u64
    );

    let scanned = scan_models_in_dir(&models_dir);
    let uie = scanned.iter().find(|m| m.id == "uie").unwrap();
    assert!(uie.installed);
    assert_eq!(uie.install_origin, Some(InstallOrigin::Downloaded));
    assert_eq!(uie.verification_status, Some(VerificationStatus::Verified));

    // 2. .zip package download & safe extraction
    let zip_url = format!("{}/packages/lfm25.zip", server.base_url);
    let zip_plan = ResolvedDownloadPlan {
        model_id: "lfm25".into(),
        artifact_filename: "lfm25.zip".into(),
        expected_bytes: Some(zip_payload.len() as u64),
        expected_sha256: Some(zip_sha.clone()),
        candidates: vec![ModelDownloadSource {
            name: "Local Mock Zip".into(),
            url: zip_url.clone(),
            priority: 1,
        }],
        files: Vec::new(),
    };

    let mut zip_events = Vec::new();
    let zip_outcome = manager
        .download_with_plan(&models_dir, &zip_plan, false, |ev| zip_events.push(ev))
        .await
        .expect("zip download should succeed");

    assert!(models_dir.join("lfm25/nested/model.onnx").exists());
    assert!(models_dir.join("lfm25/nested/tokenizer.json").exists());
    assert_eq!(zip_outcome.metadata.primary_file, "nested/model.onnx");
    assert_eq!(zip_outcome.metadata.install_origin, InstallOrigin::Downloaded);
    assert_eq!(
        zip_outcome.metadata.verification_status,
        VerificationStatus::Verified
    );
    assert!(zip_events.iter().any(|e| e.stage == DownloadStage::Extracting));
    assert_eq!(zip_events.last().unwrap().stage, DownloadStage::Done);
    assert!(!models_dir.join(DOWNLOADS_SUBDIR).join("lfm25.part").exists());
}

#[tokio::test]
async fn range_resume_206_appends_remaining_bytes_and_200_fallback_restarts_cleanly() {
    let full_payload: Vec<u8> = (0..10_000u32).map(|i| (i % 251) as u8).collect();
    let full_sha = sha256_hex(&full_payload);

    let mut routes = HashMap::new();
    routes.insert(
        "/resume/uie.onnx".to_string(),
        MockRoute::Static {
            body: full_payload.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    routes.insert(
        "/no-range/lfm25.onnx".to_string(),
        MockRoute::Static {
            body: full_payload.clone(),
            support_range: false,
            content_type: "application/octet-stream",
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let downloads_dir = models_dir.join(DOWNLOADS_SUBDIR);
    std::fs::create_dir_all(&downloads_dir).unwrap();
    let manager = ModelDownloadManager::new();

    // 1. HTTP 206 Range resume from existing .part prefix
    let prefix_len = 4096usize;
    let uie_part = downloads_dir.join("uie.part");
    std::fs::write(&uie_part, &full_payload[..prefix_len]).unwrap();

    let resume_plan = ResolvedDownloadPlan {
        model_id: "uie".into(),
        artifact_filename: "uie.onnx".into(),
        expected_bytes: Some(full_payload.len() as u64),
        expected_sha256: Some(full_sha.clone()),
        candidates: vec![ModelDownloadSource {
            name: "Range Server".into(),
            url: format!("{}/resume/uie.onnx", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };

    let outcome = manager
        .download_with_plan(&models_dir, &resume_plan, false, |_| {})
        .await
        .expect("206 resume should succeed");

    assert_eq!(std::fs::read(&outcome.primary_file_path).unwrap(), full_payload);
    assert!(!uie_part.exists());

    let reqs = server.recorded_requests();
    let resume_req = reqs.iter().find(|r| r.path == "/resume/uie.onnx").unwrap();
    assert_eq!(
        resume_req.range_header.as_deref(),
        Some("bytes=4096-"),
        "client must send Range header for existing .part"
    );

    // 2. HTTP 200 fallback when server ignores Range header (must truncate stale .part!)
    let lfm_part = downloads_dir.join("lfm25.part");
    std::fs::write(&lfm_part, b"stale-partial-bytes-that-must-be-overwritten").unwrap();

    let fallback_200_plan = ResolvedDownloadPlan {
        model_id: "lfm25".into(),
        artifact_filename: "lfm25.onnx".into(),
        expected_bytes: Some(full_payload.len() as u64),
        expected_sha256: Some(full_sha.clone()),
        candidates: vec![ModelDownloadSource {
            name: "No-Range Server".into(),
            url: format!("{}/no-range/lfm25.onnx", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };

    let fallback_outcome = manager
        .download_with_plan(&models_dir, &fallback_200_plan, false, |_| {})
        .await
        .expect("200 fallback when server ignores Range should succeed");

    assert_eq!(
        std::fs::read(&fallback_outcome.primary_file_path).unwrap(),
        full_payload
    );
    assert!(!lfm_part.exists());

    let reqs = server.recorded_requests();
    let no_range_req = reqs
        .iter()
        .find(|r| r.path == "/no-range/lfm25.onnx")
        .unwrap();
    assert!(
        no_range_req.range_header.is_some(),
        "client should still send Range header when .part exists"
    );
}

#[tokio::test]
async fn primary_source_failure_falls_back_to_secondary_and_all_fail_preserves_part() {
    let payload = b"GGUF\x03\x00\x00\x00fallback-valid-model-payload".to_vec();
    let sha = sha256_hex(&payload);

    let mut routes = HashMap::new();
    routes.insert(
        "/primary-500/aiguard.gguf".to_string(),
        MockRoute::Status(500, "Internal Server Error"),
    );
    routes.insert(
        "/primary-truncated/aiguard.gguf".to_string(),
        MockRoute::Truncated {
            declared_len: payload.len(),
            actual_chunk: payload[..12].to_vec(),
        },
    );
    routes.insert(
        "/secondary-ok/aiguard.gguf".to_string(),
        MockRoute::Static {
            body: payload.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    routes.insert(
        "/always-503/uie.onnx".to_string(),
        MockRoute::Status(503, "Service Unavailable"),
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = ModelDownloadManager::new();

    // 1. Primary 500 + truncated stream -> secondary 206/200 succeeds!
    let secondary_url = format!("{}/secondary-ok/aiguard.gguf", server.base_url);
    let plan = ResolvedDownloadPlan {
        model_id: "aiguard".into(),
        artifact_filename: "aiguard.gguf".into(),
        expected_bytes: Some(payload.len() as u64),
        expected_sha256: Some(sha.clone()),
        candidates: vec![
            ModelDownloadSource {
                name: "Primary 500".into(),
                url: format!("{}/primary-500/aiguard.gguf", server.base_url),
                priority: 1,
            },
            ModelDownloadSource {
                name: "Primary Truncated".into(),
                url: format!("{}/primary-truncated/aiguard.gguf", server.base_url),
                priority: 2,
            },
            ModelDownloadSource {
                name: "Secondary Mirror".into(),
                url: secondary_url.clone(),
                priority: 3,
            },
        ],
        files: Vec::new(),
    };

    let outcome = manager
        .download_with_plan(&models_dir, &plan, false, |_| {})
        .await
        .expect("should fall back to secondary source and succeed");

    assert_eq!(std::fs::read(&outcome.primary_file_path).unwrap(), payload);
    assert_eq!(
        outcome.metadata.source_url.as_deref(),
        Some(secondary_url.as_str())
    );

    // 2. All sources fail -> error emitted and existing .part preserved for retry
    let downloads_dir = models_dir.join(DOWNLOADS_SUBDIR);
    std::fs::create_dir_all(&downloads_dir).unwrap();
    let uie_part = downloads_dir.join("uie.part");
    std::fs::write(&uie_part, b"partial-data-to-preserve").unwrap();

    let all_fail_plan = ResolvedDownloadPlan {
        model_id: "uie".into(),
        artifact_filename: "uie.onnx".into(),
        expected_bytes: Some(1024),
        expected_sha256: None,
        candidates: vec![ModelDownloadSource {
            name: "Broken Mirror".into(),
            url: format!("{}/always-503/uie.onnx", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };

    let mut events = Vec::new();
    let err = manager
        .download_with_plan(&models_dir, &all_fail_plan, false, |ev| events.push(ev))
        .await
        .expect_err("all sources failing must return error");
    assert!(err.contains("Broken Mirror"), "unexpected error: {err}");
    assert_eq!(events.last().unwrap().stage, DownloadStage::Error);
    assert!(
        uie_part.exists(),
        ".part file must be preserved when all sources fail so user can retry"
    );
    assert!(!models_dir.join("uie").exists());
}

#[tokio::test]
async fn cancel_mid_stream_stops_download_preserves_part_and_releases_slot() {
    let chunk_sent = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());

    let mut routes = HashMap::new();
    routes.insert(
        "/slow/uie.onnx".to_string(),
        MockRoute::GatedStream {
            first_chunk: vec![0x11u8; 4096],
            rest: vec![0x22u8; 4096],
            chunk_sent: Arc::clone(&chunk_sent),
            release: Arc::clone(&release),
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = Arc::new(ModelDownloadManager::new());

    let plan = ResolvedDownloadPlan {
        model_id: "uie".into(),
        artifact_filename: "uie.onnx".into(),
        expected_bytes: Some(8192),
        expected_sha256: None,
        candidates: vec![ModelDownloadSource {
            name: "Slow Server".into(),
            url: format!("{}/slow/uie.onnx", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };

    let mgr_clone = Arc::clone(&manager);
    let models_dir_clone = models_dir.clone();
    let events = Arc::new(Mutex::new(Vec::<ModelDownloadProgress>::new()));
    let events_clone = Arc::clone(&events);

    let task = tokio::spawn(async move {
        mgr_clone
            .download_with_plan(&models_dir_clone, &plan, false, move |ev| {
                events_clone.lock().unwrap().push(ev);
            })
            .await
    });

    // Wait until the first chunk is sent and client is mid-stream
    tokio::time::timeout(Duration::from_secs(5), chunk_sent.notified())
        .await
        .expect("server should send first chunk");
    tokio::time::sleep(Duration::from_millis(30)).await;

    assert!(manager.is_active("uie"));
    assert!(manager.cancel("uie"));

    let res = tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("cancelled download should terminate promptly")
        .unwrap();

    let err = res.expect_err("cancelled download must return Err");
    assert!(err.contains("取消"), "expected cancel error, got: {err}");
    assert!(!manager.is_active("uie"), "slot must be released on cancel");
    assert_eq!(manager.active_count(), 0);
    assert!(!models_dir.join("uie").exists());
    assert!(
        models_dir.join(DOWNLOADS_SUBDIR).join("uie.part").exists(),
        ".part file should remain for future resume after cancel"
    );

    let captured = events.lock().unwrap();
    assert_eq!(captured.last().unwrap().stage, DownloadStage::Cancelled);

    // Unblock server task cleanly
    release.notify_waiters();
}

#[tokio::test]
async fn sha256_mismatch_and_zip_slip_are_rejected_without_polluting_target_dir() {
    let payload = b"legit-looking-onnx-bytes".to_vec();
    let wrong_sha = "0".repeat(64);

    let malicious_zip = build_zip_bytes(&[
        ("model.onnx", b"ok"),
        ("../escape.onnx", b"pwned"),
    ]);
    let malicious_zip_sha = sha256_hex(&malicious_zip);

    let mut routes = HashMap::new();
    routes.insert(
        "/bad-sha/uie.onnx".to_string(),
        MockRoute::Static {
            body: payload.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    routes.insert(
        "/evil-zip/lfm25.zip".to_string(),
        MockRoute::Static {
            body: malicious_zip.clone(),
            support_range: true,
            content_type: "application/zip",
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = ModelDownloadManager::new();

    // 1. SHA-256 mismatch
    let bad_sha_plan = ResolvedDownloadPlan {
        model_id: "uie".into(),
        artifact_filename: "uie.onnx".into(),
        expected_bytes: Some(payload.len() as u64),
        expected_sha256: Some(wrong_sha),
        candidates: vec![ModelDownloadSource {
            name: "Bad SHA".into(),
            url: format!("{}/bad-sha/uie.onnx", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };

    let mut events = Vec::new();
    let err = manager
        .download_with_plan(&models_dir, &bad_sha_plan, false, |ev| events.push(ev))
        .await
        .expect_err("SHA-256 mismatch must be rejected");
    assert!(err.contains("SHA-256"), "expected SHA-256 error, got: {err}");
    assert_eq!(events.last().unwrap().stage, DownloadStage::Error);
    assert!(!models_dir.join("uie").exists());
    assert!(
        !models_dir.join(DOWNLOADS_SUBDIR).join("uie.part").exists(),
        "corrupted .part must be removed after SHA-256 mismatch"
    );

    // 2. Zip Slip in downloaded zip
    let evil_zip_plan = ResolvedDownloadPlan {
        model_id: "lfm25".into(),
        artifact_filename: "lfm25.zip".into(),
        expected_bytes: Some(malicious_zip.len() as u64),
        expected_sha256: Some(malicious_zip_sha),
        candidates: vec![ModelDownloadSource {
            name: "Evil Zip".into(),
            url: format!("{}/evil-zip/lfm25.zip", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };

    let zip_err = manager
        .download_with_plan(&models_dir, &evil_zip_plan, false, |_| {})
        .await
        .expect_err("Zip Slip in downloaded archive must be rejected");
    assert!(
        zip_err.contains("Zip Slip") || zip_err.contains("路径"),
        "unexpected zip error: {zip_err}"
    );
    assert!(!models_dir.join("lfm25").exists());
    assert!(!models_dir.join("escape.onnx").exists());

    let staging = models_dir.join(STAGING_SUBDIR);
    if staging.exists() {
        assert_eq!(std::fs::read_dir(&staging).unwrap().count(), 0);
    }
}

#[tokio::test]
async fn enforces_max_two_concurrent_downloads_and_blocks_duplicate_model_id() {
    let sent1 = Arc::new(Notify::new());
    let release1 = Arc::new(Notify::new());
    let sent2 = Arc::new(Notify::new());
    let release2 = Arc::new(Notify::new());

    let mut routes = HashMap::new();
    routes.insert(
        "/m1/uie.onnx".to_string(),
        MockRoute::GatedStream {
            first_chunk: b"part1-".to_vec(),
            rest: b"rest1".to_vec(),
            chunk_sent: Arc::clone(&sent1),
            release: Arc::clone(&release1),
        },
    );
    routes.insert(
        "/m2/aiguard.onnx".to_string(),
        MockRoute::GatedStream {
            first_chunk: b"part2-".to_vec(),
            rest: b"rest2".to_vec(),
            chunk_sent: Arc::clone(&sent2),
            release: Arc::clone(&release2),
        },
    );
    routes.insert(
        "/m3/lfm25.onnx".to_string(),
        MockRoute::Static {
            body: b"third-model-payload".to_vec(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = Arc::new(ModelDownloadManager::new());

    let plan1 = ResolvedDownloadPlan {
        model_id: "uie".into(),
        artifact_filename: "uie.onnx".into(),
        expected_bytes: None,
        expected_sha256: None,
        candidates: vec![ModelDownloadSource {
            name: "M1".into(),
            url: format!("{}/m1/uie.onnx", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };
    let plan2 = ResolvedDownloadPlan {
        model_id: "aiguard".into(),
        artifact_filename: "aiguard.onnx".into(),
        expected_bytes: None,
        expected_sha256: None,
        candidates: vec![ModelDownloadSource {
            name: "M2".into(),
            url: format!("{}/m2/aiguard.onnx", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };
    let plan3 = ResolvedDownloadPlan {
        model_id: "lfm25".into(),
        artifact_filename: "lfm25.onnx".into(),
        expected_bytes: None,
        expected_sha256: None,
        candidates: vec![ModelDownloadSource {
            name: "M3".into(),
            url: format!("{}/m3/lfm25.onnx", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };

    let mgr1 = Arc::clone(&manager);
    let dir1 = models_dir.clone();
    let p1_clone = plan1.clone();
    let t1 = tokio::spawn(async move {
        mgr1.download_with_plan(&dir1, &p1_clone, false, |_| {}).await
    });

    let mgr2 = Arc::clone(&manager);
    let dir2 = models_dir.clone();
    let t2 = tokio::spawn(async move {
        mgr2.download_with_plan(&dir2, &plan2, false, |_| {}).await
    });

    tokio::time::timeout(Duration::from_secs(5), sent1.notified())
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), sent2.notified())
        .await
        .unwrap();

    assert_eq!(manager.active_count(), 2);

    // Duplicate model_id must be rejected
    let dup_err = manager
        .download_with_plan(&models_dir, &plan1, false, |_| {})
        .await
        .expect_err("duplicate model_id must be rejected");
    assert!(
        dup_err.contains("正在下载"),
        "expected duplicate download error, got: {dup_err}"
    );

    // 3rd concurrent model must be rejected by max-2 limit
    let limit_err = manager
        .download_with_plan(&models_dir, &plan3, false, |_| {})
        .await
        .expect_err("3rd concurrent download must be rejected");
    assert!(
        limit_err.contains("最多支持 2"),
        "expected concurrency limit error, got: {limit_err}"
    );

    // Release first download and verify slot opens up for 3rd model
    release1.notify_waiters();
    t1.await.unwrap().expect("m1 should finish");
    assert_eq!(manager.active_count(), 1);

    let m3_outcome = manager
        .download_with_plan(&models_dir, &plan3, false, |_| {})
        .await
        .expect("3rd model should succeed after slot is freed");
    assert!(m3_outcome.primary_file_path.exists());

    // Finish second download
    release2.notify_waiters();
    t2.await.unwrap().expect("m2 should finish");
    assert_eq!(manager.active_count(), 0);
}

#[tokio::test]
async fn download_model_resolves_custom_manifest_and_falls_back_to_convention_url() {
    let uie_payload = b"custom-manifest-uie-weights".to_vec();
    let uie_sha = sha256_hex(&uie_payload);
    let aiguard_payload = b"GGUF\x03\x00\x00\x00convention-url-aiguard-weights".to_vec();

    let manifest_json = format!(
        r#"{{
            "version": 1,
            "models": {{
                "uie": {{
                    "url": "assets/uie-v2.onnx",
                    "sha256": "{uie_sha}",
                    "bytes": {},
                    "filename": "uie-v2.onnx"
                }}
            }}
        }}"#,
        uie_payload.len()
    );

    let mut routes = HashMap::new();
    routes.insert(
        "/manifest.json".to_string(),
        MockRoute::Static {
            body: manifest_json.into_bytes(),
            support_range: false,
            content_type: "application/json",
        },
    );
    routes.insert(
        "/assets/uie-v2.onnx".to_string(),
        MockRoute::Static {
            body: uie_payload.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    routes.insert(
        "/aiguard/aiguard-0.6b-pii-q4.gguf".to_string(),
        MockRoute::Static {
            body: aiguard_payload.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = ModelDownloadManager::new();

    let settings = AppSettings {
        strict_offline_mode: false,
        custom_model_source_url: Some(server.base_url.clone()),
        ..AppSettings::default()
    };

    // 1. Model listed in manifest.json uses manifest URL, filename, and SHA-256 -> Verified
    let uie_outcome = manager
        .download_model(&models_dir, "uie", &settings, |_| {})
        .await
        .expect("uie download via custom manifest.json should succeed");
    assert_eq!(uie_outcome.metadata.primary_file, "uie-v2.onnx");
    assert_eq!(
        uie_outcome.metadata.verification_status,
        VerificationStatus::Verified
    );
    assert_eq!(std::fs::read(&uie_outcome.primary_file_path).unwrap(), uie_payload);

    // 2. Model absent from manifest.json falls back to <base>/<model_id>/<artifactFilename>
    //    and has no expected_sha256 -> UnverifiedCustom
    let aiguard_outcome = manager
        .download_model(&models_dir, "aiguard", &settings, |_| {})
        .await
        .expect("aiguard download via convention URL should succeed");
    assert_eq!(
        aiguard_outcome.metadata.primary_file,
        "aiguard-0.6b-pii-q4.gguf"
    );
    assert_eq!(
        aiguard_outcome.metadata.verification_status,
        VerificationStatus::UnverifiedCustom
    );
    assert_eq!(
        std::fs::read(&aiguard_outcome.primary_file_path).unwrap(),
        aiguard_payload
    );
}

#[tokio::test]
async fn manifest_without_sha256_marks_unverified_and_zip_is_extracted_by_url_or_magic() {
    let zip_payload = build_zip_bytes(&[
        ("bundle/model.onnx", b"extracted-onnx-weights-from-zip"),
        ("bundle/vocab.txt", b"hello\nworld"),
    ]);
    let zip_sha = sha256_hex(&zip_payload);

    // manifest.json has:
    // - uie: .zip URL without filename and without sha256 -> inferred .zip, extracted, UnverifiedCustom
    // - lfm25: extensionless /download URL without filename, WITH sha256 -> zip magic PK\x03\x04
    //          detected and extracted instead of copying raw zip bytes as .onnx, Verified
    let manifest_json = format!(
        r#"{{
            "version": 1,
            "models": {{
                "uie": {{
                    "url": "packages/uie-bundle.zip"
                }},
                "lfm25": {{
                    "url": "download-lfm",
                    "sha256": "{zip_sha}"
                }}
            }}
        }}"#
    );

    let mut routes = HashMap::new();
    routes.insert(
        "/manifest.json".to_string(),
        MockRoute::Static {
            body: manifest_json.into_bytes(),
            support_range: false,
            content_type: "application/json",
        },
    );
    routes.insert(
        "/packages/uie-bundle.zip".to_string(),
        MockRoute::Static {
            body: zip_payload.clone(),
            support_range: true,
            content_type: "application/zip",
        },
    );
    routes.insert(
        "/download-lfm".to_string(),
        MockRoute::Static {
            body: zip_payload.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = ModelDownloadManager::new();
    let settings = AppSettings {
        strict_offline_mode: false,
        custom_model_source_url: Some(server.base_url.clone()),
        ..AppSettings::default()
    };

    // 1. .zip URL without filename & without sha256
    let uie_outcome = manager
        .download_model(&models_dir, "uie", &settings, |_| {})
        .await
        .expect("zip download without filename should extract cleanly");
    assert_eq!(uie_outcome.metadata.primary_file, "bundle/model.onnx");
    assert_eq!(
        uie_outcome.metadata.verification_status,
        VerificationStatus::UnverifiedCustom
    );
    assert_eq!(
        std::fs::read(models_dir.join("uie/bundle/model.onnx")).unwrap(),
        b"extracted-onnx-weights-from-zip"
    );
    assert!(!models_dir.join("uie/uie-nano-int8.onnx").exists());

    // 2. Extensionless URL serving zip payload -> magic bytes trigger extraction, not raw copy
    let lfm_outcome = manager
        .download_model(&models_dir, "lfm25", &settings, |_| {})
        .await
        .expect("zip payload with .onnx fallback filename must still be extracted via PK magic");
    assert_eq!(lfm_outcome.metadata.primary_file, "bundle/model.onnx");
    assert_eq!(
        lfm_outcome.metadata.verification_status,
        VerificationStatus::Verified
    );
    assert_eq!(
        std::fs::read(models_dir.join("lfm25/bundle/model.onnx")).unwrap(),
        b"extracted-onnx-weights-from-zip"
    );
    assert!(
        !models_dir.join("lfm25/lfm25-encoder-350m.onnx").exists(),
        "zip archive must never be copied raw as .onnx"
    );
}

#[tokio::test]
async fn cancel_all_stops_all_active_downloads_and_releases_slots() {
    let sent1 = Arc::new(Notify::new());
    let release1 = Arc::new(Notify::new());
    let sent2 = Arc::new(Notify::new());
    let release2 = Arc::new(Notify::new());

    let mut routes = HashMap::new();
    routes.insert(
        "/c1/uie.onnx".to_string(),
        MockRoute::GatedStream {
            first_chunk: vec![0x11u8; 1024],
            rest: vec![0x22u8; 1024],
            chunk_sent: Arc::clone(&sent1),
            release: Arc::clone(&release1),
        },
    );
    routes.insert(
        "/c2/aiguard.onnx".to_string(),
        MockRoute::GatedStream {
            first_chunk: vec![0x33u8; 1024],
            rest: vec![0x44u8; 1024],
            chunk_sent: Arc::clone(&sent2),
            release: Arc::clone(&release2),
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = Arc::new(ModelDownloadManager::new());

    let plan1 = ResolvedDownloadPlan {
        model_id: "uie".into(),
        artifact_filename: "uie.onnx".into(),
        expected_bytes: Some(2048),
        expected_sha256: None,
        candidates: vec![ModelDownloadSource {
            name: "C1".into(),
            url: format!("{}/c1/uie.onnx", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };
    let plan2 = ResolvedDownloadPlan {
        model_id: "aiguard".into(),
        artifact_filename: "aiguard.onnx".into(),
        expected_bytes: Some(2048),
        expected_sha256: None,
        candidates: vec![ModelDownloadSource {
            name: "C2".into(),
            url: format!("{}/c2/aiguard.onnx", server.base_url),
            priority: 1,
        }],
        files: Vec::new(),
    };

    let m1 = Arc::clone(&manager);
    let d1 = models_dir.clone();
    let t1 = tokio::spawn(async move { m1.download_with_plan(&d1, &plan1, false, |_| {}).await });

    let m2 = Arc::clone(&manager);
    let d2 = models_dir.clone();
    let t2 = tokio::spawn(async move { m2.download_with_plan(&d2, &plan2, false, |_| {}).await });

    tokio::time::timeout(Duration::from_secs(5), sent1.notified())
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), sent2.notified())
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;

    assert_eq!(manager.active_count(), 2);
    assert_eq!(manager.cancel_all(), 2);

    let r1 = tokio::time::timeout(Duration::from_secs(5), t1)
        .await
        .unwrap()
        .unwrap();
    let r2 = tokio::time::timeout(Duration::from_secs(5), t2)
        .await
        .unwrap()
        .unwrap();

    assert!(r1.unwrap_err().contains("取消"));
    assert!(r2.unwrap_err().contains("取消"));
    assert_eq!(manager.active_count(), 0);

    release1.notify_waiters();
    release2.notify_waiters();
}

#[tokio::test]
async fn multifile_package_downloads_all_files_aggregates_progress_verifies_sha256_and_installs_atomically() {
    let onnx_bytes: Vec<u8> = (0..12_000u32).map(|i| (i % 239) as u8).collect();
    let tokenizer_bytes = br#"{"version":"1.0","model":{"type":"WordPiece"}}"#.to_vec();
    let config_bytes = br#"{"id2label":{"0":"O","1":"B-PER","2":"I-PER"}}"#.to_vec();
    let onnx_sha = sha256_hex(&onnx_bytes);
    let total_expected =
        (onnx_bytes.len() + tokenizer_bytes.len() + config_bytes.len()) as u64;

    let mut routes = HashMap::new();
    routes.insert(
        "/hf/model.int8.onnx".to_string(),
        MockRoute::Static {
            body: onnx_bytes.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    routes.insert(
        "/hf/tokenizer.json".to_string(),
        MockRoute::Static {
            body: tokenizer_bytes.clone(),
            support_range: true,
            content_type: "application/json",
        },
    );
    routes.insert(
        "/hf/config.json".to_string(),
        MockRoute::Static {
            body: config_bytes.clone(),
            support_range: true,
            content_type: "application/json",
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = ModelDownloadManager::new();

    let onnx_url = format!("{}/hf/model.int8.onnx", server.base_url);
    let plan = ResolvedDownloadPlan {
        model_id: "uie".into(),
        artifact_filename: "model.int8.onnx".into(),
        expected_bytes: Some(total_expected),
        expected_sha256: Some(onnx_sha.clone()),
        candidates: Vec::new(),
        files: vec![
            ResolvedArtifactFile {
                relative_path: "model.int8.onnx".into(),
                expected_bytes: Some(onnx_bytes.len() as u64),
                expected_sha256: Some(onnx_sha.clone()),
                candidates: vec![ModelDownloadSource {
                    name: "Mock Primary".into(),
                    url: onnx_url.clone(),
                    priority: 1,
                }],
            },
            ResolvedArtifactFile {
                relative_path: "tokenizer.json".into(),
                expected_bytes: Some(tokenizer_bytes.len() as u64),
                expected_sha256: None,
                candidates: vec![ModelDownloadSource {
                    name: "Mock Primary".into(),
                    url: format!("{}/hf/tokenizer.json", server.base_url),
                    priority: 1,
                }],
            },
            ResolvedArtifactFile {
                relative_path: "config.json".into(),
                expected_bytes: Some(config_bytes.len() as u64),
                expected_sha256: None,
                candidates: vec![ModelDownloadSource {
                    name: "Mock Primary".into(),
                    url: format!("{}/hf/config.json", server.base_url),
                    priority: 1,
                }],
            },
        ],
    };

    let mut events = Vec::new();
    let outcome = manager
        .download_with_plan(&models_dir, &plan, false, |ev| events.push(ev))
        .await
        .expect("multi-file download should succeed");

    assert_eq!(outcome.model_dir, models_dir.join("uie"));
    assert_eq!(
        outcome.primary_file_path,
        models_dir.join("uie/model.int8.onnx")
    );
    assert_eq!(
        std::fs::read(models_dir.join("uie/model.int8.onnx")).unwrap(),
        onnx_bytes
    );
    assert_eq!(
        std::fs::read(models_dir.join("uie/tokenizer.json")).unwrap(),
        tokenizer_bytes
    );
    assert_eq!(
        std::fs::read(models_dir.join("uie/config.json")).unwrap(),
        config_bytes
    );
    assert_eq!(outcome.metadata.primary_file, "model.int8.onnx");
    assert_eq!(outcome.metadata.install_origin, InstallOrigin::Downloaded);
    assert_eq!(
        outcome.metadata.verification_status,
        VerificationStatus::Verified
    );
    assert_eq!(outcome.metadata.sha256.as_deref(), Some(onnx_sha.as_str()));
    assert_eq!(
        outcome.metadata.source_url.as_deref(),
        Some(onnx_url.as_str())
    );
    assert_eq!(
        read_installed_metadata(&outcome.model_dir).unwrap(),
        outcome.metadata
    );
    assert!(
        !models_dir.join(DOWNLOADS_SUBDIR).join("uie").exists(),
        ".downloads/uie directory must be cleaned up after atomic install"
    );

    assert!(events.iter().any(|e| e.stage == DownloadStage::Downloading));
    assert!(events.iter().any(|e| e.stage == DownloadStage::Verifying));
    assert_eq!(events.last().unwrap().stage, DownloadStage::Done);
    assert_eq!(events.last().unwrap().downloaded_bytes, total_expected);
    assert_eq!(events.last().unwrap().total_bytes, Some(total_expected));

    let scanned = scan_models_in_dir(&models_dir);
    let uie = scanned.iter().find(|m| m.id == "uie").unwrap();
    assert!(uie.installed);
    assert_eq!(uie.install_origin, Some(InstallOrigin::Downloaded));
    assert_eq!(uie.verification_status, Some(VerificationStatus::Verified));
}

#[tokio::test]
async fn multifile_package_supports_per_file_range_resume_completed_skip_and_mirror_fallback() {
    let onnx_bytes: Vec<u8> = (0..8_192u32).map(|i| (i % 199) as u8).collect();
    let onnx_sha = sha256_hex(&onnx_bytes);
    let tokenizer_bytes = br#"{"vocab_size":21128}"#.to_vec();
    let config_bytes = br#"{"id2label":{"0":"O","1":"B-ORG"}}"#.to_vec();

    let mut routes = HashMap::new();
    routes.insert(
        "/primary/model.int8.onnx".to_string(),
        MockRoute::Static {
            body: onnx_bytes.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    routes.insert(
        "/primary/tokenizer.json".to_string(),
        MockRoute::Status(500, "Internal Server Error"),
    );
    routes.insert(
        "/fallback/tokenizer.json".to_string(),
        MockRoute::Static {
            body: tokenizer_bytes.clone(),
            support_range: true,
            content_type: "application/json",
        },
    );
    routes.insert(
        "/primary/config.json".to_string(),
        MockRoute::Static {
            body: config_bytes.clone(),
            support_range: true,
            content_type: "application/json",
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let dl_model_dir = models_dir.join(DOWNLOADS_SUBDIR).join("uie");
    std::fs::create_dir_all(&dl_model_dir).unwrap();

    // Pre-populate: config.json already finished; model.int8.onnx has 2048-byte .part prefix
    std::fs::write(dl_model_dir.join("config.json"), &config_bytes).unwrap();
    std::fs::write(dl_model_dir.join("model.int8.onnx.part"), &onnx_bytes[..2048]).unwrap();

    let plan = ResolvedDownloadPlan {
        model_id: "uie".into(),
        artifact_filename: "model.int8.onnx".into(),
        expected_bytes: Some(
            (onnx_bytes.len() + tokenizer_bytes.len() + config_bytes.len()) as u64,
        ),
        expected_sha256: Some(onnx_sha.clone()),
        candidates: Vec::new(),
        files: vec![
            ResolvedArtifactFile {
                relative_path: "config.json".into(),
                expected_bytes: Some(config_bytes.len() as u64),
                expected_sha256: None,
                candidates: vec![ModelDownloadSource {
                    name: "Primary".into(),
                    url: format!("{}/primary/config.json", server.base_url),
                    priority: 1,
                }],
            },
            ResolvedArtifactFile {
                relative_path: "model.int8.onnx".into(),
                expected_bytes: Some(onnx_bytes.len() as u64),
                expected_sha256: Some(onnx_sha.clone()),
                candidates: vec![ModelDownloadSource {
                    name: "Primary".into(),
                    url: format!("{}/primary/model.int8.onnx", server.base_url),
                    priority: 1,
                }],
            },
            ResolvedArtifactFile {
                relative_path: "tokenizer.json".into(),
                expected_bytes: Some(tokenizer_bytes.len() as u64),
                expected_sha256: None,
                candidates: vec![
                    ModelDownloadSource {
                        name: "Primary 500".into(),
                        url: format!("{}/primary/tokenizer.json", server.base_url),
                        priority: 1,
                    },
                    ModelDownloadSource {
                        name: "Fallback OK".into(),
                        url: format!("{}/fallback/tokenizer.json", server.base_url),
                        priority: 2,
                    },
                ],
            },
        ],
    };

    let manager = ModelDownloadManager::new();
    let outcome = manager
        .download_with_plan(&models_dir, &plan, false, |_| {})
        .await
        .expect("multi-file resume + mirror fallback should succeed");

    assert_eq!(
        std::fs::read(outcome.model_dir.join("model.int8.onnx")).unwrap(),
        onnx_bytes
    );
    assert_eq!(
        std::fs::read(outcome.model_dir.join("tokenizer.json")).unwrap(),
        tokenizer_bytes
    );
    assert_eq!(
        std::fs::read(outcome.model_dir.join("config.json")).unwrap(),
        config_bytes
    );

    let reqs = server.recorded_requests();
    assert!(
        !reqs.iter().any(|r| r.path == "/primary/config.json"),
        "already-completed config.json should not be re-downloaded"
    );
    let onnx_req = reqs
        .iter()
        .find(|r| r.path == "/primary/model.int8.onnx")
        .unwrap();
    assert_eq!(
        onnx_req.range_header.as_deref(),
        Some("bytes=2048-"),
        "partial .onnx file must resume with HTTP Range header"
    );
    assert!(reqs.iter().any(|r| r.path == "/primary/tokenizer.json"));
    assert!(reqs.iter().any(|r| r.path == "/fallback/tokenizer.json"));
}

#[tokio::test]
async fn multifile_package_sha256_mismatch_aborts_without_polluting_target_dir() {
    let onnx_bytes = b"corrupted-onnx-weights".to_vec();
    let config_bytes = br#"{"id2label":{"0":"O"}}"#.to_vec();
    let wrong_sha = "f".repeat(64);

    let mut routes = HashMap::new();
    routes.insert(
        "/bad/model.onnx".to_string(),
        MockRoute::Static {
            body: onnx_bytes.clone(),
            support_range: true,
            content_type: "application/octet-stream",
        },
    );
    routes.insert(
        "/bad/config.json".to_string(),
        MockRoute::Static {
            body: config_bytes.clone(),
            support_range: true,
            content_type: "application/json",
        },
    );
    let server = MockHttpServer::start(routes).await;

    let temp = TempDir::new().unwrap();
    let models_dir = temp.path().join("models");
    let manager = ModelDownloadManager::new();

    let plan = ResolvedDownloadPlan {
        model_id: "lfm25".into(),
        artifact_filename: "model.onnx".into(),
        expected_bytes: Some((onnx_bytes.len() + config_bytes.len()) as u64),
        expected_sha256: Some(wrong_sha.clone()),
        candidates: Vec::new(),
        files: vec![
            ResolvedArtifactFile {
                relative_path: "model.onnx".into(),
                expected_bytes: Some(onnx_bytes.len() as u64),
                expected_sha256: Some(wrong_sha),
                candidates: vec![ModelDownloadSource {
                    name: "Bad SHA".into(),
                    url: format!("{}/bad/model.onnx", server.base_url),
                    priority: 1,
                }],
            },
            ResolvedArtifactFile {
                relative_path: "config.json".into(),
                expected_bytes: Some(config_bytes.len() as u64),
                expected_sha256: None,
                candidates: vec![ModelDownloadSource {
                    name: "Config".into(),
                    url: format!("{}/bad/config.json", server.base_url),
                    priority: 1,
                }],
            },
        ],
    };

    let mut events = Vec::new();
    let err = manager
        .download_with_plan(&models_dir, &plan, false, |ev| events.push(ev))
        .await
        .expect_err("multi-file SHA-256 mismatch must fail");

    assert!(err.contains("SHA-256"), "expected SHA-256 error, got: {err}");
    assert_eq!(events.last().unwrap().stage, DownloadStage::Error);
    assert!(
        !models_dir.join("lfm25").exists(),
        "target model dir must not exist on verification failure"
    );
    assert!(
        !models_dir
            .join(DOWNLOADS_SUBDIR)
            .join("lfm25")
            .join("model.onnx.part")
            .exists(),
        "corrupted .part must be removed on SHA-256 mismatch"
    );
}
