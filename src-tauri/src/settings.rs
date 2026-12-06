use crate::domain::AppSettings;
use crate::redactor::model_adapter::default_app_data_dir;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub fn default_settings_path() -> PathBuf {
    default_app_data_dir().join("settings.json")
}

pub fn load_settings_from_path(path: &Path) -> Result<AppSettings, String> {
    if !path.exists() {
        return Ok(AppSettings::default());
    }
    let raw = fs::read_to_string(path).map_err(|e| format!("读取偏好设置失败: {e}"))?;
    serde_json::from_str::<AppSettings>(&raw).map_err(|e| format!("解析偏好设置失败: {e}"))
}

pub fn save_settings_to_path(path: &Path, settings: &AppSettings) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "偏好设置路径缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;

    let payload = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("序列化偏好设置失败: {e}"))?;

    let tmp_name = format!(".settings.{}.tmp", Uuid::new_v4());
    let tmp_path = parent.join(tmp_name);

    let write_result = (|| -> Result<(), String> {
        let mut file = File::create(&tmp_path).map_err(|e| format!("创建临时配置文件失败: {e}"))?;
        file.write_all(payload.as_bytes())
            .map_err(|e| format!("写入临时配置文件失败: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("落盘临时配置文件失败: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换偏好设置文件失败: {e}"));
    }

    Ok(())
}

pub fn load_settings() -> Result<AppSettings, String> {
    load_settings_from_path(&default_settings_path())
}

pub fn save_settings(settings: &AppSettings) -> Result<(), String> {
    save_settings_to_path(&default_settings_path(), settings)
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
        assert!(!loaded.onboarding_completed);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_and_load_settings_round_trips_disclaimer_and_onboarding_atomically() {
        let dir = unique_temp_dir("roundtrip");
        let path = dir.join("nested").join("settings.json");
        let expected = AppSettings {
            strict_offline_mode: true,
            accepted_disclaimer_version: 2,
            onboarding_completed: true,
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
