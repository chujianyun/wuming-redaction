use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tempfile::TempDir;
use wuming_redaction_lib::domain::AppSettings;
use wuming_redaction_lib::settings::{load_settings_from_path, save_settings_to_path};
use wuming_redaction_lib::updater::{CheckOutcome, UpdateManager, UpdateStatus};

#[test]
fn legacy_settings_json_without_auto_check_updates_defaults_to_true() {
    let legacy_json = r#"{
        "version": 1,
        "strictOfflineMode": false,
        "customModelSourceUrl": null,
        "offlineModelEnabled": true,
        "modelSelectMode": "single",
        "enabledModelIds": ["astrlink"],
        "computePreference": "auto"
    }"#;

    let parsed: AppSettings =
        serde_json::from_str(legacy_json).expect("legacy settings.json must deserialize");
    assert!(parsed.auto_check_updates);
    assert!(AppSettings::default().auto_check_updates);
}

#[test]
fn settings_roundtrip_preserves_auto_check_updates_false() {
    let dir = TempDir::new().expect("tempdir");
    let path = dir.path().join("settings.json");

    let mut settings = AppSettings::default();
    settings.auto_check_updates = false;
    save_settings_to_path(&path, &settings).expect("save settings");

    let reloaded = load_settings_from_path(&path).expect("load settings");
    assert!(!reloaded.auto_check_updates);
}

#[tokio::test]
async fn strict_offline_mode_hard_blocks_update_check_with_zero_network_calls() {
    let manager: UpdateManager<String> = UpdateManager::new();
    assert_eq!(manager.status(), UpdateStatus::Idle);

    let mut settings = AppSettings::default();
    settings.strict_offline_mode = true;

    let network_calls = Arc::new(AtomicUsize::new(0));
    let emitted = Arc::new(Mutex::new(Vec::<UpdateStatus>::new()));

    let calls_ref = Arc::clone(&network_calls);
    let emitted_ref = Arc::clone(&emitted);
    let final_status = manager
        .check_with(
            &settings,
            move |status| {
                emitted_ref.lock().unwrap().push(status.clone());
            },
            move || {
                let calls = Arc::clone(&calls_ref);
                async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    CheckOutcome::UpToDate
                }
            },
        )
        .await;

    assert_eq!(final_status, UpdateStatus::BlockedByOfflineMode);
    assert_eq!(manager.status(), UpdateStatus::BlockedByOfflineMode);
    assert_eq!(
        network_calls.load(Ordering::SeqCst),
        0,
        "strict_offline_mode must never invoke network check"
    );
    assert_eq!(
        *emitted.lock().unwrap(),
        vec![UpdateStatus::BlockedByOfflineMode]
    );
}

#[tokio::test]
async fn update_check_transitions_idle_to_checking_to_up_to_date() {
    let manager: UpdateManager<String> = UpdateManager::new();
    let settings = AppSettings::default();
    let emitted = Arc::new(Mutex::new(Vec::<UpdateStatus>::new()));
    let emitted_ref = Arc::clone(&emitted);

    let final_status = manager
        .check_with(
            &settings,
            move |status| {
                emitted_ref.lock().unwrap().push(status.clone());
            },
            || async { CheckOutcome::UpToDate },
        )
        .await;

    assert_eq!(final_status, UpdateStatus::UpToDate);
    assert_eq!(manager.status(), UpdateStatus::UpToDate);
    assert!(!manager.has_pending());
    assert_eq!(
        *emitted.lock().unwrap(),
        vec![UpdateStatus::Checking, UpdateStatus::UpToDate]
    );
}

#[tokio::test]
async fn update_check_transitions_through_downloading_to_ready_to_install() {
    let manager: Arc<UpdateManager<Vec<u8>>> = Arc::new(UpdateManager::new());
    let settings = AppSettings::default();
    let emitted = Arc::new(Mutex::new(Vec::<UpdateStatus>::new()));

    let mgr_for_cb = Arc::clone(&manager);
    let emitted_for_cb = Arc::clone(&emitted);
    let emitted_for_dl = Arc::clone(&emitted);

    let final_status = manager
        .check_with(
            &settings,
            move |status| {
                emitted_for_cb.lock().unwrap().push(status.clone());
            },
            move || async move {
                mgr_for_dl_report(
                    &mgr_for_cb,
                    "0.2.0",
                    512,
                    Some(1024),
                    &emitted_for_dl,
                );
                mgr_for_dl_report(
                    &mgr_for_cb,
                    "0.2.0",
                    1024,
                    Some(1024),
                    &emitted_for_dl,
                );
                CheckOutcome::Ready {
                    version: "0.2.0".to_string(),
                    notes: Some("支持自动更新".to_string()),
                    pending: vec![1, 2, 3, 4],
                }
            },
        )
        .await;

    let expected_ready = UpdateStatus::ReadyToInstall {
        version: "0.2.0".to_string(),
        notes: Some("支持自动更新".to_string()),
    };
    assert_eq!(final_status, expected_ready);
    assert_eq!(manager.status(), expected_ready);
    assert!(manager.has_pending());
    assert_eq!(manager.take_pending(), Some(vec![1, 2, 3, 4]));
    assert!(!manager.has_pending());

    let events = emitted.lock().unwrap().clone();
    assert_eq!(
        events,
        vec![
            UpdateStatus::Checking,
            UpdateStatus::Downloading {
                version: "0.2.0".to_string(),
                downloaded_bytes: 512,
                total_bytes: Some(1024),
            },
            UpdateStatus::Downloading {
                version: "0.2.0".to_string(),
                downloaded_bytes: 1024,
                total_bytes: Some(1024),
            },
            expected_ready,
        ]
    );
}

fn mgr_for_dl_report(
    manager: &UpdateManager<Vec<u8>>,
    version: &str,
    downloaded: u64,
    total: Option<u64>,
    emitted: &Arc<Mutex<Vec<UpdateStatus>>>,
) {
    manager.report_downloading(version, downloaded, total, |status| {
        emitted.lock().unwrap().push(status.clone());
    });
}

#[tokio::test]
async fn update_check_transitions_to_error_on_failure() {
    let manager: UpdateManager<String> = UpdateManager::new();
    let settings = AppSettings::default();
    let emitted = Arc::new(Mutex::new(Vec::<UpdateStatus>::new()));
    let emitted_ref = Arc::clone(&emitted);

    let final_status = manager
        .check_with(
            &settings,
            move |status| {
                emitted_ref.lock().unwrap().push(status.clone());
            },
            || async { CheckOutcome::Error("验签失败".to_string()) },
        )
        .await;

    let expected = UpdateStatus::Error {
        message: "验签失败".to_string(),
    };
    assert_eq!(final_status, expected);
    assert_eq!(manager.status(), expected);
    assert_eq!(
        *emitted.lock().unwrap(),
        vec![UpdateStatus::Checking, expected]
    );
}

#[test]
fn update_status_serializes_with_expected_json_contract() {
    let downloading = UpdateStatus::Downloading {
        version: "0.2.0".to_string(),
        downloaded_bytes: 2048,
        total_bytes: Some(4096),
    };
    let val = serde_json::to_value(&downloading).expect("serialize downloading");
    assert_eq!(val["kind"], "downloading");
    assert_eq!(val["version"], "0.2.0");
    assert_eq!(val["downloadedBytes"], 2048);
    assert_eq!(val["totalBytes"], 4096);

    let blocked = serde_json::to_value(&UpdateStatus::BlockedByOfflineMode).expect("serialize");
    assert_eq!(blocked["kind"], "blocked_by_offline_mode");
}

#[tokio::test]
async fn concurrent_update_check_does_not_start_duplicate_network_call() {
    let manager: Arc<UpdateManager<String>> = Arc::new(UpdateManager::new());
    let settings = AppSettings::default();
    let started = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());

    let mgr1 = Arc::clone(&manager);
    let settings1 = settings.clone();
    let started1 = Arc::clone(&started);
    let release1 = Arc::clone(&release);
    let first_handle = tokio::spawn(async move {
        mgr1.check_with(&settings1, |_| {}, move || async move {
            started1.notify_one();
            release1.notified().await;
            CheckOutcome::UpToDate
        })
        .await
    });

    started.notified().await;

    let duplicate_calls = Arc::new(AtomicUsize::new(0));
    let dup_ref = Arc::clone(&duplicate_calls);
    let second_status = manager
        .check_with(&settings, |_| {}, move || {
            let c = Arc::clone(&dup_ref);
            async move {
                c.fetch_add(1, Ordering::SeqCst);
                CheckOutcome::UpToDate
            }
        })
        .await;

    assert_eq!(second_status, UpdateStatus::Checking);
    assert_eq!(duplicate_calls.load(Ordering::SeqCst), 0);

    release.notify_one();
    let first_status = first_handle.await.expect("first task join");
    assert_eq!(first_status, UpdateStatus::UpToDate);
    assert_eq!(manager.status(), UpdateStatus::UpToDate);
}

#[test]
fn enabling_strict_offline_mode_transitions_idle_to_blocked() {
    let manager: UpdateManager<String> = UpdateManager::new();
    let emitted = Arc::new(Mutex::new(Vec::<UpdateStatus>::new()));
    let emitted_ref = Arc::clone(&emitted);

    manager.on_strict_offline_enabled(move |status| {
        emitted_ref.lock().unwrap().push(status.clone());
    });

    assert_eq!(manager.status(), UpdateStatus::BlockedByOfflineMode);
    assert_eq!(
        *emitted.lock().unwrap(),
        vec![UpdateStatus::BlockedByOfflineMode]
    );
}
