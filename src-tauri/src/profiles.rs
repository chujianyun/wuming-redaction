use crate::domain::{DictionaryProfile, RedactionProfile, RedactionProfileSummary};
use crate::redactor::dictionary::parse_dict_dsl;
use crate::redactor::model_adapter::default_app_data_dir;
use crate::redactor::model_import::current_utc_iso8601;
use crate::settings::{load_dictionary_profile_from_path, save_dictionary_profile_to_path};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const DEFAULT_PROFILE_ID: &str = "default";
pub const DEFAULT_PROFILE_NAME: &str = "通用";
pub const PROFILES_SUBDIR: &str = "profiles";
const MAX_PROFILE_NAME_CHARS: usize = 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportedProfilePayload {
    #[serde(default)]
    version: Option<u32>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    dict_raw: Option<String>,
    #[serde(default)]
    must_redact: Option<String>,
    #[serde(default)]
    whitelist: Option<Vec<String>>,
}

pub fn default_profiles_dir() -> PathBuf {
    default_app_data_dir().join(PROFILES_SUBDIR)
}

pub fn validate_profile_id(id: &str) -> Result<(), String> {
    if id != id.trim() {
        return Err("词库包 ID 不能包含首尾空白字符".to_string());
    }
    if id.is_empty() || id.len() > 64 {
        return Err("词库包 ID 长度无效".to_string());
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    {
        return Err("词库包 ID 包含非法字符".to_string());
    }
    Ok(())
}

pub fn validate_profile_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("词库包名称不能为空".to_string());
    }
    if trimmed.chars().count() > MAX_PROFILE_NAME_CHARS {
        return Err(format!("词库包名称不能超过 {MAX_PROFILE_NAME_CHARS} 个字符"));
    }
    Ok(trimmed.to_string())
}

fn profile_file_path(base_dir: &Path, profile_id: &str) -> PathBuf {
    base_dir
        .join(PROFILES_SUBDIR)
        .join(format!("{profile_id}.json"))
}

fn legacy_dictionary_path(base_dir: &Path) -> PathBuf {
    base_dir.join("dictionary.json")
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "词库包路径缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建词库包目录失败: {e}"))?;

    let payload =
        serde_json::to_string_pretty(value).map_err(|e| format!("序列化词库包失败: {e}"))?;

    let tmp_name = format!(".profile.{}.tmp", Uuid::new_v4());
    let tmp_path = parent.join(tmp_name);

    let write_result = (|| -> Result<(), String> {
        let mut file =
            File::create(&tmp_path).map_err(|e| format!("创建临时词库包文件失败: {e}"))?;
        file.write_all(payload.as_bytes())
            .map_err(|e| format!("写入临时词库包文件失败: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("落盘临时词库包文件失败: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换词库包文件失败: {e}"));
    }

    Ok(())
}

fn count_dict_entries(dict_raw: &str) -> usize {
    parse_dict_dsl(dict_raw, &HashSet::new()).len()
}

pub fn summarize_profile(profile: &RedactionProfile) -> RedactionProfileSummary {
    RedactionProfileSummary {
        id: profile.id.clone(),
        name: if profile.id == DEFAULT_PROFILE_ID {
            DEFAULT_PROFILE_NAME.to_string()
        } else {
            profile.name.clone()
        },
        is_default: profile.id == DEFAULT_PROFILE_ID,
        dict_count: count_dict_entries(&profile.dict_raw),
        whitelist_count: profile
            .whitelist
            .iter()
            .filter(|w| !w.trim().is_empty())
            .count(),
        updated_at: profile.updated_at.clone(),
    }
}

/// Ensures the default profile exists, seamlessly migrating legacy `dictionary.json`
/// if `profiles/default.json` has not been created yet.
pub fn load_or_migrate_default_profile(base_dir: &Path) -> Result<(RedactionProfile, bool), String> {
    let default_path = profile_file_path(base_dir, DEFAULT_PROFILE_ID);
    if default_path.exists() {
        let raw = fs::read_to_string(&default_path)
            .map_err(|e| format!("读取默认词库包失败: {e}"))?;
        if let Ok(mut parsed) = serde_json::from_str::<RedactionProfile>(&raw) {
            parsed.id = DEFAULT_PROFILE_ID.to_string();
            parsed.name = DEFAULT_PROFILE_NAME.to_string();
            return Ok((parsed, true));
        }
    }

    let legacy_path = legacy_dictionary_path(base_dir);
    let legacy = load_dictionary_profile_from_path(&legacy_path)?;
    if legacy.exists {
        let migrated = RedactionProfile {
            version: 1,
            id: DEFAULT_PROFILE_ID.to_string(),
            name: DEFAULT_PROFILE_NAME.to_string(),
            dict_raw: legacy.dict_raw,
            whitelist: legacy.whitelist,
            updated_at: current_utc_iso8601(),
        };
        atomic_write_json(&default_path, &migrated)?;
        return Ok((migrated, true));
    }

    Ok((
        RedactionProfile {
            version: 1,
            id: DEFAULT_PROFILE_ID.to_string(),
            name: DEFAULT_PROFILE_NAME.to_string(),
            dict_raw: String::new(),
            whitelist: Vec::new(),
            updated_at: String::new(),
        },
        false,
    ))
}

pub fn list_profiles_in_dir(base_dir: &Path) -> Result<Vec<RedactionProfileSummary>, String> {
    let (default_profile, _) = load_or_migrate_default_profile(base_dir)?;
    let mut others: Vec<RedactionProfile> = Vec::new();
    let profiles_dir = base_dir.join(PROFILES_SUBDIR);

    if profiles_dir.exists() {
        let entries =
            fs::read_dir(&profiles_dir).map_err(|e| format!("读取词库包目录失败: {e}"))?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let stem = match path.file_stem().and_then(|s| s.to_str()) {
                Some(s) if !s.eq_ignore_ascii_case(DEFAULT_PROFILE_ID) && validate_profile_id(s).is_ok() => s,
                _ => continue,
            };
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(mut profile) = serde_json::from_str::<RedactionProfile>(&raw) {
                    profile.id = stem.to_string();
                    if profile.name.trim().is_empty() {
                        profile.name = stem.to_string();
                    }
                    others.push(profile);
                }
            }
        }
    }

    others.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));

    let mut result = Vec::with_capacity(1 + others.len());
    result.push(summarize_profile(&default_profile));
    for profile in &others {
        result.push(summarize_profile(profile));
    }
    Ok(result)
}

pub fn get_profile_in_dir(base_dir: &Path, profile_id: &str) -> Result<RedactionProfile, String> {
    validate_profile_id(profile_id)?;
    if profile_id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID) {
        let (profile, _) = load_or_migrate_default_profile(base_dir)?;
        return Ok(profile);
    }
    let path = profile_file_path(base_dir, profile_id);
    if !path.exists() {
        return Err(format!("未找到词库包：{profile_id}"));
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取词库包失败: {e}"))?;
    let mut profile =
        serde_json::from_str::<RedactionProfile>(&raw).map_err(|e| format!("解析词库包失败: {e}"))?;
    profile.id = profile_id.to_string();
    Ok(profile)
}

fn deduplicate_profile_name(existing_names: &HashSet<String>, desired: &str) -> String {
    if !existing_names.contains(desired) {
        return desired.to_string();
    }
    for n in 2..=999 {
        let suffix = format!(" ({n})");
        let max_base = MAX_PROFILE_NAME_CHARS.saturating_sub(suffix.chars().count());
        let base: String = desired.chars().take(max_base).collect();
        let candidate = format!("{base}{suffix}");
        if !existing_names.contains(&candidate) {
            return candidate;
        }
    }
    let suffix = format!("_{}", &Uuid::new_v4().simple().to_string()[..6]);
    let max_base = MAX_PROFILE_NAME_CHARS.saturating_sub(suffix.chars().count());
    let base: String = desired.chars().take(max_base).collect();
    format!("{base}{suffix}")
}

pub fn create_profile_in_dir(
    base_dir: &Path,
    name: &str,
    dict_raw: Option<String>,
    whitelist: Option<Vec<String>>,
) -> Result<RedactionProfile, String> {
    let clean_name = validate_profile_name(name)?;
    let existing = list_profiles_in_dir(base_dir)?;
    let existing_names: HashSet<String> = existing.into_iter().map(|p| p.name).collect();
    let final_name = deduplicate_profile_name(&existing_names, &clean_name);

    let short_id = &Uuid::new_v4().simple().to_string()[..12];
    let profile = RedactionProfile {
        version: 1,
        id: format!("p_{short_id}"),
        name: final_name,
        dict_raw: dict_raw.unwrap_or_default(),
        whitelist: normalize_whitelist(whitelist.unwrap_or_default()),
        updated_at: current_utc_iso8601(),
    };
    save_profile_in_dir(base_dir, &profile)
}

fn normalize_whitelist(items: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    out
}

pub fn save_profile_in_dir(
    base_dir: &Path,
    profile: &RedactionProfile,
) -> Result<RedactionProfile, String> {
    validate_profile_id(&profile.id)?;
    let name = if profile.id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID) {
        DEFAULT_PROFILE_NAME.to_string()
    } else {
        validate_profile_name(&profile.name)?
    };
    let normalized = RedactionProfile {
        version: 1,
        id: profile.id.clone(),
        name,
        dict_raw: profile.dict_raw.clone(),
        whitelist: normalize_whitelist(profile.whitelist.clone()),
        updated_at: current_utc_iso8601(),
    };
    let path = profile_file_path(base_dir, &normalized.id);
    atomic_write_json(&path, &normalized)?;

    // Keep legacy dictionary.json in sync when saving the default profile.
    if normalized.id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID) {
        let legacy_path = legacy_dictionary_path(base_dir);
        let _ = save_dictionary_profile_to_path(
            &legacy_path,
            &DictionaryProfile {
                version: 1,
                dict_raw: normalized.dict_raw.clone(),
                whitelist: normalized.whitelist.clone(),
            },
        );
    }

    Ok(normalized)
}

pub fn rename_profile_in_dir(
    base_dir: &Path,
    profile_id: &str,
    new_name: &str,
) -> Result<RedactionProfile, String> {
    validate_profile_id(profile_id)?;
    if profile_id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID) {
        return Err("默认「通用」词库包不支持重命名".to_string());
    }
    let clean_name = validate_profile_name(new_name)?;
    let mut profile = get_profile_in_dir(base_dir, profile_id)?;
    let existing = list_profiles_in_dir(base_dir)?;
    let other_names: HashSet<String> = existing
        .into_iter()
        .filter(|p| p.id != profile_id)
        .map(|p| p.name)
        .collect();
    if other_names.contains(&clean_name) {
        return Err(format!("已存在名为「{clean_name}」的词库包，请换一个名称"));
    }
    profile.name = clean_name;
    save_profile_in_dir(base_dir, &profile)
}

pub fn delete_profile_in_dir(base_dir: &Path, profile_id: &str) -> Result<(), String> {
    validate_profile_id(profile_id)?;
    if profile_id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID) {
        return Err("默认「通用」词库包不可删除".to_string());
    }
    let path = profile_file_path(base_dir, profile_id);
    if !path.exists() {
        return Err(format!("未找到词库包：{profile_id}"));
    }
    fs::remove_file(&path).map_err(|e| format!("删除词库包失败: {e}"))?;
    Ok(())
}

pub fn serialize_profile_for_export(profile: &RedactionProfile) -> Result<String, String> {
    serde_json::to_string_pretty(profile).map_err(|e| format!("序列化词库包失败: {e}"))
}

pub fn parse_and_import_profile_json_in_dir(
    base_dir: &Path,
    raw_json: &str,
) -> Result<RedactionProfile, String> {
    let payload = serde_json::from_str::<ImportedProfilePayload>(raw_json)
        .map_err(|e| format!("词库包 JSON 格式无效：{e}"))?;

    if let Some(v) = payload.version {
        if v == 0 || v > 10 {
            return Err(format!("不支持的词库包版本号：{v}"));
        }
    }

    let raw_name = payload
        .name
        .as_deref()
        .ok_or_else(|| "词库包缺少有效的 name 字段".to_string())?;
    let clean_name = validate_profile_name(raw_name)?;

    if payload.dict_raw.is_none() && payload.must_redact.is_none() && payload.whitelist.is_none() {
        return Err("词库包缺少 dictRaw 或 whitelist 字段".to_string());
    }

    let dict_raw = payload.dict_raw.or(payload.must_redact).unwrap_or_default();
    let whitelist = payload.whitelist.unwrap_or_default();

    create_profile_in_dir(base_dir, &clean_name, Some(dict_raw), Some(whitelist))
}

pub fn list_profiles() -> Result<Vec<RedactionProfileSummary>, String> {
    list_profiles_in_dir(&default_app_data_dir())
}

pub fn get_profile(profile_id: &str) -> Result<RedactionProfile, String> {
    get_profile_in_dir(&default_app_data_dir(), profile_id)
}

pub fn create_profile(
    name: &str,
    dict_raw: Option<String>,
    whitelist: Option<Vec<String>>,
) -> Result<RedactionProfile, String> {
    create_profile_in_dir(&default_app_data_dir(), name, dict_raw, whitelist)
}

pub fn save_profile(profile: &RedactionProfile) -> Result<RedactionProfile, String> {
    save_profile_in_dir(&default_app_data_dir(), profile)
}

pub fn rename_profile(profile_id: &str, new_name: &str) -> Result<RedactionProfile, String> {
    rename_profile_in_dir(&default_app_data_dir(), profile_id, new_name)
}

pub fn delete_profile(profile_id: &str) -> Result<(), String> {
    delete_profile_in_dir(&default_app_data_dir(), profile_id)
}

pub fn import_profile_from_file(path: &Path) -> Result<RedactionProfile, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("读取词库包文件失败: {e}"))?;
    parse_and_import_profile_json_in_dir(&default_app_data_dir(), &raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::AppSettings;
    use crate::settings::{load_settings_from_path, save_settings_to_path};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wuming_redaction_profiles_{}_{}",
            label,
            Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn migrates_legacy_dictionary_json_into_default_profile_without_data_loss() {
        let dir = unique_temp_dir("legacy_migration");
        let legacy_path = dir.join("dictionary.json");
        save_dictionary_profile_to_path(
            &legacy_path,
            &DictionaryProfile {
                version: 1,
                dict_raw: "华东能源集团有限公司 | 华东能源 => 企\n张明远 => 人".to_string(),
                whitelist: vec!["国务院".to_string(), "人民银行".to_string()],
            },
        )
        .expect("write legacy dictionary.json");

        let list = list_profiles_in_dir(&dir).expect("list profiles");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, DEFAULT_PROFILE_ID);
        assert_eq!(list[0].name, DEFAULT_PROFILE_NAME);
        assert!(list[0].is_default);
        assert_eq!(list[0].dict_count, 2);
        assert_eq!(list[0].whitelist_count, 2);

        let default_profile = get_profile_in_dir(&dir, DEFAULT_PROFILE_ID).expect("get default");
        assert!(default_profile.dict_raw.contains("华东能源集团有限公司"));
        assert_eq!(default_profile.whitelist, vec!["国务院", "人民银行"]);
        assert!(dir.join("profiles").join("default.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn profile_crud_and_active_profile_persistence_work_and_protect_default() {
        let dir = unique_temp_dir("crud");

        // Cannot delete or rename default profile
        assert!(delete_profile_in_dir(&dir, DEFAULT_PROFILE_ID).is_err());
        assert!(rename_profile_in_dir(&dir, DEFAULT_PROFILE_ID, "自定义").is_err());

        // Create project profile
        let created = create_profile_in_dir(
            &dir,
            "某央企项目",
            Some("星辰重工集团 => 企".to_string()),
            Some(vec!["公开招标".to_string()]),
        )
        .expect("create profile");
        assert_eq!(created.name, "某央企项目");
        assert!(created.id.starts_with("p_"));

        // Duplicate name auto-deduplicates
        let dup = create_profile_in_dir(&dir, "某央企项目", None, None).expect("create dup");
        assert_eq!(dup.name, "某央企项目 (2)");

        // Rename
        let renamed = rename_profile_in_dir(&dir, &created.id, "能源集团二期").expect("rename");
        assert_eq!(renamed.name, "能源集团二期");

        // Persist active_profile_id in AppSettings
        let settings_path = dir.join("settings.json");
        let settings = AppSettings {
            active_profile_id: renamed.id.clone(),
            ..AppSettings::default()
        };
        save_settings_to_path(&settings_path, &settings).expect("save settings");
        let reloaded = load_settings_from_path(&settings_path).expect("reload settings");
        assert_eq!(reloaded.active_profile_id, renamed.id);

        // Delete non-default profile
        delete_profile_in_dir(&dir, &dup.id).expect("delete dup");
        let list = list_profiles_in_dir(&dir).expect("list after delete");
        assert_eq!(list.len(), 2);
        assert!(list.iter().any(|p| p.id == DEFAULT_PROFILE_ID));
        assert!(list.iter().any(|p| p.id == renamed.id && p.name == "能源集团二期"));

        // No leftover .tmp files
        let has_tmp = fs::read_dir(dir.join("profiles"))
            .expect("read profiles dir")
            .flatten()
            .any(|e| e.file_name().to_string_lossy().ends_with(".tmp"));
        assert!(!has_tmp);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_export_profile_validates_schema_and_deduplicates_names() {
        let dir = unique_temp_dir("import_export");
        let created = create_profile_in_dir(
            &dir,
            "金融审计项目",
            Some("浦江资产管理公司 => 企".to_string()),
            Some(vec!["证监会".to_string()]),
        )
        .expect("create");

        let exported_json = serialize_profile_for_export(&created).expect("serialize");
        let imported = parse_and_import_profile_json_in_dir(&dir, &exported_json)
            .expect("import exported json");
        assert_ne!(imported.id, created.id);
        assert_eq!(imported.name, "金融审计项目 (2)");
        assert_eq!(imported.dict_raw, created.dict_raw);
        assert_eq!(imported.whitelist, created.whitelist);

        // Invalid JSON or missing required fields must be rejected
        assert!(parse_and_import_profile_json_in_dir(&dir, "not json").is_err());
        assert!(parse_and_import_profile_json_in_dir(&dir, r#"{"name": ""}"#).is_err());
        assert!(parse_and_import_profile_json_in_dir(&dir, r#"{"name": "空壳"}"#).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
