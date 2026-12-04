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
