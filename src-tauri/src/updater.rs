use crate::domain::AppSettings;
use crate::telemetry::TelemetryState;
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;
use tauri_plugin_updater::UpdaterExt;

pub const APP_UPDATE_STATUS_EVENT: &str = "app-update-status";
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum UpdateStatus {
    Idle,
    Checking,
    Downloading {
        version: String,
        downloaded_bytes: u64,
        total_bytes: Option<u64>,
    },
    ReadyToInstall {
        version: String,
        notes: Option<String>,
    },
    UpToDate,
    BlockedByOfflineMode,
    Error {
        message: String,
    },
}

pub enum CheckOutcome<P> {
    UpToDate,
    Ready {
        version: String,
        notes: Option<String>,
        pending: P,
    },
    Error(String),
}

pub struct PendingTauriUpdate {
    pub update: tauri_plugin_updater::Update,
    pub downloaded_bytes: Option<Vec<u8>>,
}

struct UpdateState<P> {
    status: UpdateStatus,
    pending: Option<P>,
    in_flight: bool,
    generation: u64,
}

pub struct UpdateManager<P = PendingTauriUpdate> {
    inner: Mutex<UpdateState<P>>,
}

struct InFlightGuard<'a, P> {
    manager: &'a UpdateManager<P>,
}

impl<P> Drop for InFlightGuard<'_, P> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.manager.inner.lock() {
            guard.in_flight = false;
        }
    }
}

impl<P> Default for UpdateManager<P> {
    fn default() -> Self {
        Self::new()
    }
}

impl<P> UpdateManager<P> {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(UpdateState {
                status: UpdateStatus::Idle,
                pending: None,
                in_flight: false,
                generation: 0,
            }),
        }
    }

    pub fn status(&self) -> UpdateStatus {
        self.inner
            .lock()
            .map(|g| g.status.clone())
            .unwrap_or(UpdateStatus::Idle)
    }

    pub fn has_pending(&self) -> bool {
        self.inner
            .lock()
            .map(|g| g.pending.is_some())
            .unwrap_or(false)
    }

    pub fn take_pending(&self) -> Option<P> {
        self.inner.lock().ok().and_then(|mut g| g.pending.take())
    }

    pub fn restore_pending(&self, pending: P) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.pending = Some(pending);
        }
    }

    pub fn set_status<E>(&self, status: UpdateStatus, emit: E) -> UpdateStatus
    where
        E: Fn(&UpdateStatus),
    {
        if let Ok(mut guard) = self.inner.lock() {
            guard.status = status.clone();
        }
        emit(&status);
        status
    }

    pub fn generation(&self) -> u64 {
        self.inner.lock().map(|g| g.generation).unwrap_or(0)
    }

    pub fn try_begin_install(&self) -> Result<(u64, P), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "更新器内部锁异常".to_string())?;
        if guard.in_flight {
            return Err("当前正在检查或下载更新，请稍后再试".to_string());
        }
        let pending = guard
            .pending
            .take()
            .ok_or_else(|| "当前没有已就绪的更新包可安装".to_string())?;
        guard.in_flight = true;
        Ok((guard.generation, pending))
    }

    pub fn report_downloading_if_gen<E>(
        &self,
        expected_gen: u64,
        version: &str,
        downloaded_bytes: u64,
        total_bytes: Option<u64>,
        emit: E,
    ) -> bool
    where
        E: Fn(&UpdateStatus),
    {
        let status = UpdateStatus::Downloading {
            version: version.to_string(),
            downloaded_bytes,
            total_bytes,
        };
        let updated = if let Ok(mut guard) = self.inner.lock() {
            if guard.generation != expected_gen {
                false
            } else {
                guard.status = status.clone();
                true
            }
        } else {
            false
        };
        if updated {
            emit(&status);
        }
        updated
    }

    pub fn report_downloading<E>(
        &self,
        version: &str,
        downloaded_bytes: u64,
        total_bytes: Option<u64>,
        emit: E,
    ) where
        E: Fn(&UpdateStatus),
    {
        let status = UpdateStatus::Downloading {
            version: version.to_string(),
            downloaded_bytes,
            total_bytes,
        };
        let _ = self.set_status(status, emit);
    }

    pub fn on_strict_offline_enabled<E>(&self, emit: E)
    where
        E: Fn(&UpdateStatus),
    {
        let should_emit = if let Ok(mut guard) = self.inner.lock() {
            guard.generation = guard.generation.wrapping_add(1);
            match guard.status {
                UpdateStatus::ReadyToInstall { .. } => false,
                _ => {
                    guard.pending = None;
                    guard.status = UpdateStatus::BlockedByOfflineMode;
                    true
                }
            }
        } else {
            false
        };
        if should_emit {
            emit(&UpdateStatus::BlockedByOfflineMode);
        }
    }

    pub async fn check_with<E, F, Fut>(
        &self,
        settings: &AppSettings,
        emit: E,
        run_check: F,
    ) -> UpdateStatus
    where
        E: Fn(&UpdateStatus),
        F: FnOnce() -> Fut,
        Fut: Future<Output = CheckOutcome<P>>,
    {
        // Hard gate: never initiate any network request in strict offline mode.
        if settings.strict_offline_mode {
            return self.set_status(UpdateStatus::BlockedByOfflineMode, &emit);
        }

        let start_gen = {
            let mut guard = match self.inner.lock() {
                Ok(g) => g,
                Err(_) => {
                    return self.set_status(
                        UpdateStatus::Error {
                            message: "更新器内部锁异常".to_string(),
                        },
                        &emit,
                    );
                }
            };
            if guard.in_flight {
                return guard.status.clone();
            }
            guard.in_flight = true;
            guard.status = UpdateStatus::Checking;
            guard.generation
        };
        let _guard = InFlightGuard { manager: self };
        emit(&UpdateStatus::Checking);

        let outcome = run_check().await;

        let (next_status, cancelled_by_offline) = match outcome {
            CheckOutcome::UpToDate => {
                if let Ok(mut guard) = self.inner.lock() {
                    if guard.generation != start_gen {
                        (guard.status.clone(), true)
                    } else {
                        guard.pending = None;
                        guard.status = UpdateStatus::UpToDate;
                        (UpdateStatus::UpToDate, false)
                    }
                } else {
                    (UpdateStatus::UpToDate, false)
                }
            }
            CheckOutcome::Ready {
                version,
                notes,
                pending,
            } => {
                let status = UpdateStatus::ReadyToInstall { version, notes };
                if let Ok(mut guard) = self.inner.lock() {
                    if guard.generation != start_gen {
                        (guard.status.clone(), true)
                    } else {
                        guard.pending = Some(pending);
                        guard.status = status.clone();
                        (status, false)
                    }
                } else {
                    (status, false)
                }
            }
            CheckOutcome::Error(message) => {
                let status = UpdateStatus::Error { message };
                if let Ok(mut guard) = self.inner.lock() {
                    if guard.generation != start_gen {
                        (guard.status.clone(), true)
                    } else {
                        guard.status = status.clone();
                        (status, false)
                    }
                } else {
                    (status, false)
                }
            }
        };

        if !cancelled_by_offline {
            emit(&next_status);
        }
        next_status
    }
}

pub fn global_updater() -> &'static UpdateManager<PendingTauriUpdate> {
    static INSTANCE: OnceLock<UpdateManager<PendingTauriUpdate>> = OnceLock::new();
    INSTANCE.get_or_init(UpdateManager::new)
}

fn emit_status(app: &tauri::AppHandle, status: &UpdateStatus) {
    let _ = app.emit(APP_UPDATE_STATUS_EVENT, status);
}

pub async fn check_for_update_tauri(
    app: &tauri::AppHandle,
    settings: &AppSettings,
    auto_download: bool,
) -> UpdateStatus {
    let manager = global_updater();
    let app_for_emit = app.clone();
    let app_for_check = app.clone();

    manager
        .check_with(
            settings,
            move |status| emit_status(&app_for_emit, status),
            move || async move {
                let updater = match app_for_check.updater() {
                    Ok(u) => u,
                    Err(e) => return CheckOutcome::Error(format!("初始化更新器失败: {e}")),
                };

                let start_gen = manager.generation();
                TelemetryState::global()
                    .record_outbound_request("更新检查", "https://redaction.wumingai.xyz/latest.json");
                let maybe_update = match updater.check().await {
                    Ok(u) => u,
                    Err(e) => return CheckOutcome::Error(format!("检查更新失败: {e}")),
                };

                let Some(update) = maybe_update else {
                    return CheckOutcome::UpToDate;
                };

                let version = update.version.clone();
                let notes = update.body.clone();

                if !auto_download {
                    return CheckOutcome::Ready {
                        version,
                        notes,
                        pending: PendingTauriUpdate {
                            update,
                            downloaded_bytes: None,
                        },
                    };
                }

                // Abort before opening a download connection if strict offline mode was turned on during check().
                if manager.generation() != start_gen
                    || crate::settings::load_settings()
                        .map(|s| s.strict_offline_mode)
                        .unwrap_or(true)
                {
                    return CheckOutcome::Error("已开启严格纯离线模式，已取消更新下载".to_string());
                }

                if !manager.report_downloading_if_gen(start_gen, &version, 0, None, |status| {
                    emit_status(&app_for_check, status);
                }) {
                    return CheckOutcome::Error("已开启严格纯离线模式，已取消更新下载".to_string());
                }

                let downloaded = Arc::new(AtomicU64::new(0));
                let total = Arc::new(Mutex::new(None::<u64>));
                let mut last_emit = Instant::now();
                let downloaded_chunk = Arc::clone(&downloaded);
                let total_chunk = Arc::clone(&total);
                let downloaded_finish = Arc::clone(&downloaded);
                let total_finish = Arc::clone(&total);
                let version_for_chunk = version.clone();
                let app_for_chunk = app_for_check.clone();
                let version_for_finish = version.clone();
                let app_for_finish = app_for_check.clone();

                TelemetryState::global()
                    .record_outbound_request("更新包下载", update.download_url.as_str());
                let download_res = update
                    .download(
                        move |chunk_len, content_len| {
                            let next_downloaded = downloaded_chunk
                                .fetch_add(chunk_len as u64, Ordering::SeqCst)
                                .saturating_add(chunk_len as u64);
                            let current_total = if let Ok(mut t) = total_chunk.lock() {
                                if content_len.is_some() {
                                    *t = content_len;
                                }
                                *t
                            } else {
                                content_len
                            };
                            if last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
                                last_emit = Instant::now();
                                manager.report_downloading_if_gen(
                                    start_gen,
                                    &version_for_chunk,
                                    next_downloaded,
                                    current_total,
                                    |status| emit_status(&app_for_chunk, status),
                                );
                            }
                        },
                        move || {
                            let final_downloaded = downloaded_finish.load(Ordering::SeqCst);
                            let final_total = total_finish
                                .lock()
                                .ok()
                                .and_then(|t| *t)
                                .or(Some(final_downloaded));
                            manager.report_downloading_if_gen(
                                start_gen,
                                &version_for_finish,
                                final_downloaded,
                                final_total,
                                |status| emit_status(&app_for_finish, status),
                            );
                        },
                    )
                    .await;

                match download_res {
                    Ok(bytes) => CheckOutcome::Ready {
                        version,
                        notes,
                        pending: PendingTauriUpdate {
                            update,
                            downloaded_bytes: Some(bytes),
                        },
                    },
                    Err(e) => CheckOutcome::Error(format!("下载或校验更新包失败: {e}")),
                }
            },
        )
        .await
}

pub async fn install_ready_update_tauri(
    app: &tauri::AppHandle,
    settings: &AppSettings,
) -> Result<(), String> {
    let manager = global_updater();
    let (start_gen, pending) = manager.try_begin_install()?;
    let _guard = InFlightGuard { manager };

    let bytes = match pending.downloaded_bytes {
        Some(b) => b,
        None => {
            if settings.strict_offline_mode {
                manager.restore_pending(pending);
                manager.set_status(UpdateStatus::BlockedByOfflineMode, |s| emit_status(app, s));
                return Err("当前已开启严格纯离线模式，无法下载更新包".to_string());
            }
            let version = pending.update.version.clone();
            manager.report_downloading_if_gen(start_gen, &version, 0, None, |s| emit_status(app, s));
            let mut downloaded: u64 = 0;
            let mut total: Option<u64> = None;
            let mut last_emit = Instant::now();
            TelemetryState::global()
                .record_outbound_request("更新包下载", pending.update.download_url.as_str());
            match pending
                .update
                .download(
                    |chunk_len, content_len| {
                        downloaded = downloaded.saturating_add(chunk_len as u64);
                        if content_len.is_some() {
                            total = content_len;
                        }
                        if last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
                            last_emit = Instant::now();
                            manager.report_downloading_if_gen(start_gen, &version, downloaded, total, |s| {
                                emit_status(app, s)
                            });
                        }
                    },
                    || {},
                )
                .await
            {
                Ok(b) => b,
                Err(e) => {
                    let msg = format!("下载或校验更新包失败: {e}");
                    if manager.generation() == start_gen {
                        manager.restore_pending(PendingTauriUpdate {
                            update: pending.update,
                            downloaded_bytes: None,
                        });
                        manager.set_status(UpdateStatus::Error { message: msg.clone() }, |s| {
                            emit_status(app, s)
                        });
                    }
                    return Err(msg);
                }
            }
        }
    };

    if manager.generation() != start_gen {
        return Err("已开启严格纯离线模式，已取消更新安装".to_string());
    }

    let update = pending.update;
    let install_res = tauri::async_runtime::spawn_blocking(move || {
        let res = update.install(&bytes);
        (res, update, bytes)
    })
    .await
    .map_err(|e| format!("安装更新任务异常: {e}"))?;

    if let Err(e) = install_res.0 {
        let msg = format!("安装更新失败: {e}");
        manager.restore_pending(PendingTauriUpdate {
            update: install_res.1,
            downloaded_bytes: Some(install_res.2),
        });
        manager.set_status(UpdateStatus::Error { message: msg.clone() }, |s| {
            emit_status(app, s)
        });
        return Err(msg);
    }

    app.restart();
}
