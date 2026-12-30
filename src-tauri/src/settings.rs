use crate::domain::{AppSettings, DictionaryProfile, LoadedDictionaryProfile};
use crate::redactor::model_adapter::{default_app_data_dir, default_mirror_data_dir};
use serde::Serialize;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const ATOMIC_RENAME_MAX_ATTEMPTS: usize = 6;
const ATOMIC_RENAME_INITIAL_DELAY_MS: u64 = 15;

pub fn default_settings_path() -> PathBuf {
    default_app_data_dir().join("settings.json")
}

pub fn default_dictionary_path() -> PathBuf {
    default_app_data_dir().join("dictionary.json")
}

fn is_retryable_rename_error(err: &io::Error) -> bool {
    if matches!(
        err.kind(),
        io::ErrorKind::PermissionDenied | io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
    ) {
        return true;
    }
    // Windows ERROR_ACCESS_DENIED (5) & ERROR_SHARING_VIOLATION (32)
    matches!(err.raw_os_error(), Some(5) | Some(32))
}

/// Atomically writes `payload` to `path` via a same-directory temp file, fsync, handle drop,
/// and exponential-backoff retry on Windows transient AV / file-sharing locks.
pub fn atomic_write_bytes_with_retry<F>(
    path: &Path,
    payload: &[u8],
    tmp_prefix: &str,
    mut rename_fn: F,
) -> Result<(), String>
where
    F: FnMut(&Path, &Path) -> io::Result<()>,
{
    let parent = path
        .parent()
        .ok_or_else(|| "配置路径缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;

    let tmp_name = format!("{tmp_prefix}.{}.tmp", Uuid::new_v4());
    let tmp_path = parent.join(tmp_name);

    let write_result = (|| -> Result<(), String> {
        let mut file =
            File::create(&tmp_path).map_err(|e| format!("创建临时配置文件失败: {e}"))?;
        file.write_all(payload)
            .map_err(|e| format!("写入临时配置文件失败: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("落盘临时配置文件失败: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    let mut delay_ms = ATOMIC_RENAME_INITIAL_DELAY_MS;
    for attempt in 1..=ATOMIC_RENAME_MAX_ATTEMPTS {
        match rename_fn(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(e) => {
                if is_retryable_rename_error(&e) && attempt < ATOMIC_RENAME_MAX_ATTEMPTS {
                    thread::sleep(Duration::from_millis(delay_ms));
                    delay_ms = delay_ms.saturating_mul(2);
                    continue;
                }
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("原子替换文件失败 ({}): {e}", path.display()));
            }
        }
    }

    let _ = fs::remove_file(&tmp_path);
    Err(format!("原子替换文件失败 ({})", path.display()))
}

pub fn atomic_write_json<T: Serialize>(
    path: &Path,
    value: &T,
    tmp_prefix: &str,
) -> Result<(), String> {
    let payload = serde_json::to_string_pretty(value)
        .map_err(|e| format!("序列化配置文件失败: {e}"))?;
    atomic_write_bytes_with_retry(path, payload.as_bytes(), tmp_prefix, |src, dst| {
        fs::rename(src, dst)
    })
}

/// Quarantines a corrupt or unreadable file by renaming (or copying) it to
/// `<filename>.corrupt.<epoch_ms>.bak` so original user data is never silently destroyed.
pub fn quarantine_corrupt_file(path: &Path) -> Option<PathBuf> {
    if !path.exists() || !path.is_file() {
        return None;
    }
    let file_name = path.file_name()?.to_string_lossy();
    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let bak_name = format!("{file_name}.corrupt.{ts_ms}.bak");
    let bak_path = path.parent()?.join(bak_name);
    if fs::rename(path, &bak_path).is_ok() {
        return Some(bak_path);
    }
    if fs::copy(path, &bak_path).is_ok() {
        return Some(bak_path);
    }
    None
}

pub fn load_settings_from_path(path: &Path) -> Result<AppSettings, String> {
    if !path.exists() {
        return Ok(AppSettings::default());
    }
    let raw = fs::read_to_string(path).map_err(|e| format!("读取偏好设置失败: {e}"))?;
    serde_json::from_str::<AppSettings>(&raw).map_err(|e| format!("解析偏好设置失败: {e}"))
}

pub fn save_settings_to_path(path: &Path, settings: &AppSettings) -> Result<(), String> {
    atomic_write_json(path, settings, ".settings")
}

pub fn save_settings_in_dirs(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
    settings: &AppSettings,
) -> Result<(), String> {
    let primary = base_dir.join("settings.json");
    save_settings_to_path(&primary, settings)?;
    if let Some(mirror) = mirror_dir {
        let _ = save_settings_to_path(&mirror.join("settings.json"), settings);
    }
    Ok(())
}

/// Loads `settings.json` with quarantine + mirror self-healing so a corrupt primary file
/// never silently resets `active_profile_id` back to `"default"`.
pub fn load_settings_resilient(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
) -> Result<(AppSettings, Option<String>), String> {
    let primary = base_dir.join("settings.json");
    if primary.exists() {
        match load_settings_from_path(&primary) {
            Ok(settings) => return Ok((settings, None)),
            Err(primary_err) => {
                let quarantined = quarantine_corrupt_file(&primary);
                if let Some(mirror) = mirror_dir {
                    let mirror_path = mirror.join("settings.json");
                    if mirror_path.exists() {
                        if let Ok(recovered) = load_settings_from_path(&mirror_path) {
                            let _ = save_settings_to_path(&primary, &recovered);
                            let notice = match quarantined {
                                Some(bak) => format!(
                                    "检测到偏好设置异常（已备份至 {}），已自动从本机镜像恢复",
                                    bak.file_name().unwrap_or_default().to_string_lossy()
                                ),
                                None => "检测到偏好设置异常，已自动从本机镜像恢复".to_string(),
                            };
                            return Ok((recovered, Some(notice)));
                        }
                    }
                }
                return Err(match quarantined {
                    Some(bak) => format!(
                        "{primary_err}（已将异常文件隔离备份至 {}）",
                        bak.display()
                    ),
                    None => primary_err,
                });
            }
        }
    }

    if let Some(mirror) = mirror_dir {
        let mirror_path = mirror.join("settings.json");
        if mirror_path.exists() {
            if let Ok(recovered) = load_settings_from_path(&mirror_path) {
                let _ = save_settings_to_path(&primary, &recovered);
                return Ok((
                    recovered,
                    Some("已从本机备份镜像自动恢复偏好设置与当前词库包选择".to_string()),
                ));
            }
        }
    }

    Ok((AppSettings::default(), None))
}

pub fn load_settings() -> Result<AppSettings, String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    let (settings, _) = load_settings_resilient(&base, mirror.as_deref())?;
    Ok(settings)
}

pub fn save_settings(settings: &AppSettings) -> Result<(), String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    save_settings_in_dirs(&base, mirror.as_deref(), settings)
}

pub fn load_dictionary_profile_from_path(path: &Path) -> Result<LoadedDictionaryProfile, String> {
    if !path.exists() {
        return Ok(LoadedDictionaryProfile::missing());
    }
    let raw = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(e) => {
            let bak = quarantine_corrupt_file(path);
            return Err(match bak {
                Some(b) => format!(
                    "读取本机词库文件失败（已自动隔离备份至 {}）: {e}",
                    b.display()
                ),
                None => format!("读取本机词库文件失败: {e}"),
            });
        }
    };
    match serde_json::from_str::<DictionaryProfile>(&raw) {
        Ok(profile) => Ok(LoadedDictionaryProfile {
            exists: true,
            version: profile.version,
            dict_raw: profile.dict_raw,
            whitelist: profile.whitelist,
        }),
        Err(e) => {
            let bak = quarantine_corrupt_file(path);
            Err(match bak {
                Some(b) => format!(
                    "本机词库文件损坏，已自动隔离备份至 {}（未覆盖原数据）: {e}",
                    b.display()
                ),
                None => format!("本机词库文件损坏: {e}"),
            })
        }
    }
}

pub fn save_dictionary_profile_to_path(
    path: &Path,
    profile: &DictionaryProfile,
) -> Result<(), String> {
    atomic_write_json(path, profile, ".dictionary")
}

pub fn load_dictionary_profile() -> Result<LoadedDictionaryProfile, String> {
    load_dictionary_profile_from_path(&default_dictionary_path())
}

pub fn save_dictionary_profile(profile: &DictionaryProfile) -> Result<(), String> {
    save_dictionary_profile_to_path(&default_dictionary_path(), profile)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{ComputePreference, ModelSelectMode};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wuming_redaction_settings_{}_{}",
            label,
            Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn legacy_settings_json_deserializes_with_safe_defaults() {
        let dir = unique_temp_dir("legacy");
        let path = dir.join("settings.json");
        let legacy_json = r#"{
  "version": 1,
  "strictOfflineMode": true,
  "customModelSourceUrl": "https://models.internal.corp",
  "offlineModelEnabled": false,
  "modelSelectMode": "multi",
  "enabledModelIds": ["astrlink", "uie"],
  "computePreference": "cpu_only",
  "autoCheckUpdates": false
}"#;
        fs::write(&path, legacy_json).expect("write legacy settings.json");

        let loaded = load_settings_from_path(&path).expect("load legacy settings");
        assert_eq!(loaded.version, 1);
        assert!(loaded.strict_offline_mode);
        assert_eq!(
            loaded.custom_model_source_url.as_deref(),
            Some("https://models.internal.corp")
        );
        assert!(!loaded.offline_model_enabled);
        assert_eq!(loaded.model_select_mode, ModelSelectMode::Multi);
        assert_eq!(loaded.enabled_model_ids, vec!["astrlink", "uie"]);
        assert_eq!(loaded.compute_preference, ComputePreference::CpuOnly);
        assert!(!loaded.auto_check_updates);
        assert_eq!(loaded.accepted_disclaimer_version, 0);
        assert!(!loaded.show_disclaimer_on_startup);
        assert!(!loaded.onboarding_completed);
        assert_eq!(loaded.rules, crate::domain::RuleConfig::default());
        assert!(loaded.append_guard_prompt);
        assert!(loaded.highlight_restored);
        assert!(loaded.auto_open_folder);
        assert!(!loaded.auto_add_model_terms);
        assert_eq!(loaded.theme_mode, crate::domain::ThemeMode::System);
        assert!(!loaded.drop_effect_enabled);
        assert_eq!(
            loaded.drop_effect_style,
            crate::domain::DropEffectStyle::RedactSwipe
        );
        assert!(!loaded.drop_effect_sound_enabled);
        assert_eq!(
            loaded.legacy_import_prompt_mode,
            crate::domain::LegacyImportPromptMode::AskOnDegraded
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_import_prompt_mode_roundtrips_all_variants() {
        use crate::domain::LegacyImportPromptMode;
        let dir = unique_temp_dir("legacy_prompt_mode");
        for (mode, expected_json) in [
            (LegacyImportPromptMode::AskOnDegraded, "\"ask_on_degraded\""),
            (LegacyImportPromptMode::AlwaysAsk, "\"always_ask\""),
            (LegacyImportPromptMode::Never, "\"never\""),
        ] {
            let serialized = serde_json::to_string(&mode).expect("serialize mode");
            assert_eq!(serialized, expected_json);
            let path = dir.join(format!("{expected_json}.json").replace('"', ""));
            let expected = AppSettings {
                legacy_import_prompt_mode: mode,
                ..AppSettings::default()
            };
            save_settings_to_path(&path, &expected).expect("save settings");
            let loaded = load_settings_from_path(&path).expect("reload settings");
            assert_eq!(loaded.legacy_import_prompt_mode, mode);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_and_load_settings_round_trips_disclaimer_and_onboarding_atomically() {
        let dir = unique_temp_dir("roundtrip");
        let path = dir.join("nested").join("settings.json");
        let mut custom_rules = crate::domain::RuleConfig::default();
        custom_rules.id_card = false;
        custom_rules.doc_no = false;
        custom_rules.placeholder_style = crate::domain::PlaceholderStyle::Lenticular;
        custom_rules.amount_proportional_scale = true;
        custom_rules.amount_scale_custom_factor = Some(15_000);
        custom_rules.amount_scale_seed_offset = 3;
        let expected = AppSettings {
            strict_offline_mode: true,
            accepted_disclaimer_version: 2,
            onboarding_completed: true,
            rules: custom_rules,
            append_guard_prompt: false,
            highlight_restored: false,
            auto_open_folder: false,
            auto_add_model_terms: true,
            theme_mode: crate::domain::ThemeMode::Dark,
            drop_effect_enabled: false,
            drop_effect_style: crate::domain::DropEffectStyle::VaultShield,
            drop_effect_sound_enabled: true,
            custom_export_dir: Some("/tmp/custom-redaction-exports".to_string()),
            ..AppSettings::default()
        };

        save_settings_to_path(&path, &expected).expect("save settings atomically");
        let loaded = load_settings_from_path(&path).expect("reload settings");
        assert_eq!(loaded, expected);

        let parent = path.parent().expect("parent dir");
        let leftover_tmp = fs::read_dir(parent)
            .expect("read parent dir")
            .filter_map(|e| e.ok())
            .any(|e| e.file_name().to_string_lossy().ends_with(".tmp"));
        assert!(!leftover_tmp, "atomic save must not leave temporary files");

        let _ = fs::remove_dir_all(&dir);
    }
}
