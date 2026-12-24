use crate::domain::{AppSettings, DictionaryProfile, LoadedDictionaryProfile};
use crate::redactor::model_adapter::default_app_data_dir;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub fn default_settings_path() -> PathBuf {
    default_app_data_dir().join("settings.json")
}

pub fn default_dictionary_path() -> PathBuf {
    default_app_data_dir().join("dictionary.json")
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

pub fn load_dictionary_profile_from_path(path: &Path) -> Result<LoadedDictionaryProfile, String> {
    if !path.exists() {
        return Ok(LoadedDictionaryProfile::missing());
    }
    let raw = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(_) => return Ok(LoadedDictionaryProfile::missing()),
    };
    match serde_json::from_str::<DictionaryProfile>(&raw) {
        Ok(profile) => Ok(LoadedDictionaryProfile {
            exists: true,
            version: profile.version,
            dict_raw: profile.dict_raw,
            whitelist: profile.whitelist,
        }),
        Err(_) => Ok(LoadedDictionaryProfile::missing()),
    }
}

pub fn save_dictionary_profile_to_path(
    path: &Path,
    profile: &DictionaryProfile,
) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "词库配置路径缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;

    let payload = serde_json::to_string_pretty(profile)
        .map_err(|e| format!("序列化词库配置失败: {e}"))?;

    let tmp_name = format!(".dictionary.{}.tmp", Uuid::new_v4());
    let tmp_path = parent.join(tmp_name);

    let write_result = (|| -> Result<(), String> {
        let mut file =
            File::create(&tmp_path).map_err(|e| format!("创建临时词库配置文件失败: {e}"))?;
        file.write_all(payload.as_bytes())
            .map_err(|e| format!("写入临时词库配置文件失败: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("落盘临时词库配置文件失败: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换词库配置文件失败: {e}"));
    }

    Ok(())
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
        assert!(loaded.drop_effect_enabled);
        assert_eq!(
            loaded.drop_effect_style,
            crate::domain::DropEffectStyle::RedactSwipe
        );
        assert!(!loaded.drop_effect_sound_enabled);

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
