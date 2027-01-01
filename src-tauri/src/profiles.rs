use crate::domain::{
    DictBackupSummary, DictionaryProfile, ProfilesBootstrapResult, RedactionProfile,
    RedactionProfileSummary,
};
use crate::redactor::dictionary::parse_dict_dsl;
use crate::redactor::model_adapter::{default_app_data_dir, default_mirror_data_dir};
use crate::redactor::model_import::current_utc_iso8601;
use crate::settings::{
    atomic_write_json as shared_atomic_write_json, load_dictionary_profile_from_path,
    quarantine_corrupt_file, save_dictionary_profile_to_path,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const DEFAULT_PROFILE_ID: &str = "default";
pub const DEFAULT_PROFILE_NAME: &str = "通用";
pub const PROFILES_SUBDIR: &str = "profiles";
pub const BACKUPS_SUBDIR: &str = "backups";
pub const MAX_ROLLING_BACKUPS: usize = 10;
const APP_VERSION_MARKER: &str = ".app_version";
const MAX_PROFILE_NAME_CHARS: usize = 60;
static BACKUP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DictBackupSnapshot {
    #[serde(default = "default_snapshot_version")]
    version: u32,
    #[serde(default)]
    reason: String,
    #[serde(default)]
    app_version: String,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    profiles: Vec<RedactionProfile>,
}

fn default_snapshot_version() -> u32 {
    1
}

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
    shared_atomic_write_json(path, value, ".profile")
}

fn backups_dir(root: &Path) -> PathBuf {
    root.join(BACKUPS_SUBDIR)
}

fn sanitize_version_token(ver: &str) -> String {
    let cleaned: String = ver
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .take(32)
        .collect();
    if cleaned.is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

fn empty_default_profile() -> RedactionProfile {
    RedactionProfile {
        version: 1,
        id: DEFAULT_PROFILE_ID.to_string(),
        name: DEFAULT_PROFILE_NAME.to_string(),
        dict_raw: String::new(),
        whitelist: Vec::new(),
        updated_at: String::new(),
    }
}

fn read_single_profile_file(path: &Path, expected_id: &str) -> Result<RedactionProfile, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("读取词库包失败: {e}"))?;
    let mut parsed =
        serde_json::from_str::<RedactionProfile>(&raw).map_err(|e| format!("解析词库包失败: {e}"))?;
    parsed.id = expected_id.to_string();
    if expected_id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID) {
        parsed.name = DEFAULT_PROFILE_NAME.to_string();
    } else if parsed.name.trim().is_empty() {
        parsed.name = expected_id.to_string();
    }
    Ok(parsed)
}

fn collect_all_readable_profiles_from_root(root: &Path) -> Vec<RedactionProfile> {
    let mut out = Vec::new();
    let default_path = profile_file_path(root, DEFAULT_PROFILE_ID);
    if default_path.exists() {
        if let Ok(def) = read_single_profile_file(&default_path, DEFAULT_PROFILE_ID) {
            out.push(def);
        }
    } else {
        let legacy_path = legacy_dictionary_path(root);
        if legacy_path.exists() {
            if let Ok(raw) = fs::read_to_string(&legacy_path) {
                if let Ok(legacy) = serde_json::from_str::<DictionaryProfile>(&raw) {
                    out.push(RedactionProfile {
                        version: 1,
                        id: DEFAULT_PROFILE_ID.to_string(),
                        name: DEFAULT_PROFILE_NAME.to_string(),
                        dict_raw: legacy.dict_raw,
                        whitelist: legacy.whitelist,
                        updated_at: current_utc_iso8601(),
                    });
                }
            }
        }
    }

    let pdir = root.join(PROFILES_SUBDIR);
    if pdir.exists() {
        if let Ok(entries) = fs::read_dir(&pdir) {
            let mut others = Vec::new();
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) != Some("json") {
                    continue;
                }
                let stem = match path.file_stem().and_then(|s| s.to_str()) {
                    Some(s)
                        if !s.eq_ignore_ascii_case(DEFAULT_PROFILE_ID)
                            && validate_profile_id(s).is_ok() =>
                    {
                        s
                    }
                    _ => continue,
                };
                if let Ok(prof) = read_single_profile_file(&path, stem) {
                    others.push(prof);
                }
            }
            others.sort_by(|a, b| a.id.cmp(&b.id));
            out.extend(others);
        }
    }
    out
}

fn summarize_snapshot(id: String, file_name: String, snap: &DictBackupSnapshot) -> DictBackupSummary {
    let total_dict_entries = snap
        .profiles
        .iter()
        .map(|p| count_dict_entries(&p.dict_raw))
        .sum();
    let total_whitelist_entries = snap
        .profiles
        .iter()
        .map(|p| p.whitelist.iter().filter(|w| !w.trim().is_empty()).count())
        .sum();
    DictBackupSummary {
        id,
        file_name,
        reason: snap.reason.clone(),
        app_version: snap.app_version.clone(),
        created_at: snap.created_at.clone(),
        profile_count: snap.profiles.len(),
        total_dict_entries,
        total_whitelist_entries,
    }
}

fn prune_rolling_backups(dir: &Path, max_keep: usize) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u128, String)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                return None;
            }
            let name = path.file_name()?.to_string_lossy().to_string();
            let mtime_nanos = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            Some((path, mtime_nanos, name))
        })
        .collect();
    if files.len() <= max_keep {
        return;
    }
    // Sort newest first (mtime desc, then filename desc for deterministic order within same ms)
    files.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.2.cmp(&a.2)));
    for (path, _, _) in files.into_iter().skip(max_keep) {
        let _ = fs::remove_file(path);
    }
}

pub fn create_backup_snapshot_in_dirs(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
    reason: &str,
    app_version: &str,
) -> Result<Option<DictBackupSummary>, String> {
    let mut profiles = collect_all_readable_profiles_from_root(base_dir);
    if profiles.is_empty() {
        if let Some(mirror) = mirror_dir {
            profiles = collect_all_readable_profiles_from_root(mirror);
        }
    }
    if profiles.is_empty() {
        return Ok(None);
    }

    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let seq = BACKUP_SEQ.fetch_add(1, Ordering::Relaxed);
    let ver = sanitize_version_token(app_version);
    let file_name = if reason == "pre-upgrade" {
        format!("pre-upgrade-v{ver}-{ts_ms}-{seq:04}.json")
    } else {
        let reason_tok = sanitize_version_token(reason);
        format!("snapshot-{ts_ms}-{seq:04}-{reason_tok}.json")
    };
    let id = file_name.trim_end_matches(".json").to_string();

    let snapshot = DictBackupSnapshot {
        version: 1,
        reason: reason.to_string(),
        app_version: app_version.to_string(),
        created_at: current_utc_iso8601(),
        profiles,
    };

    let primary_bdir = backups_dir(base_dir);
    let primary_path = primary_bdir.join(&file_name);
    atomic_write_json(&primary_path, &snapshot)?;
    prune_rolling_backups(&primary_bdir, MAX_ROLLING_BACKUPS);

    if let Some(mirror) = mirror_dir {
        let mirror_bdir = backups_dir(mirror);
        let _ = atomic_write_json(&mirror_bdir.join(&file_name), &snapshot);
        prune_rolling_backups(&mirror_bdir, MAX_ROLLING_BACKUPS);
    }

    Ok(Some(summarize_snapshot(id, file_name, &snapshot)))
}

fn load_all_snapshots_from_dirs(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
) -> Vec<(String, String, u128, DictBackupSnapshot)> {
    let mut dirs_to_scan = vec![backups_dir(base_dir)];
    if let Some(mirror) = mirror_dir {
        dirs_to_scan.push(backups_dir(mirror));
    }

    let mut by_id: HashMap<String, (String, u128, DictBackupSnapshot)> = HashMap::new();
    for dir in dirs_to_scan {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|s| s.to_str()).map(str::to_string)
            else {
                continue;
            };
            let id = file_name.trim_end_matches(".json").to_string();
            if by_id.contains_key(&id) {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(snap) = serde_json::from_str::<DictBackupSnapshot>(&raw) else {
                continue;
            };
            if snap.profiles.is_empty() {
                continue;
            }
            let mtime_nanos = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            by_id.insert(id, (file_name, mtime_nanos, snap));
        }
    }

    let mut list: Vec<(String, String, u128, DictBackupSnapshot)> = by_id
        .into_iter()
        .map(|(id, (fname, mtime, snap))| (id, fname, mtime, snap))
        .collect();
    list.sort_by(|a, b| {
        b.3.created_at
            .cmp(&a.3.created_at)
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| b.1.cmp(&a.1))
    });
    list
}

pub fn list_dict_backups_in_dirs(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
) -> Result<Vec<DictBackupSummary>, String> {
    let snaps = load_all_snapshots_from_dirs(base_dir, mirror_dir);
    Ok(snaps
        .into_iter()
        .map(|(id, fname, _, snap)| summarize_snapshot(id, fname, &snap))
        .collect())
}

fn write_profile_files_no_snapshot(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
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
        updated_at: if profile.updated_at.trim().is_empty() {
            current_utc_iso8601()
        } else {
            profile.updated_at.clone()
        },
    };
    let path = profile_file_path(base_dir, &normalized.id);
    atomic_write_json(&path, &normalized)?;

    if normalized.id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID) {
        let legacy_path = legacy_dictionary_path(base_dir);
        save_dictionary_profile_to_path(
            &legacy_path,
            &DictionaryProfile {
                version: 1,
                dict_raw: normalized.dict_raw.clone(),
                whitelist: normalized.whitelist.clone(),
            },
        )
        .map_err(|e| format!("同步写入兼容词库 dictionary.json 失败: {e}"))?;
    }

    if let Some(mirror) = mirror_dir {
        let _ = atomic_write_json(&profile_file_path(mirror, &normalized.id), &normalized);
        if normalized.id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID) {
            let _ = save_dictionary_profile_to_path(
                &legacy_dictionary_path(mirror),
                &DictionaryProfile {
                    version: 1,
                    dict_raw: normalized.dict_raw.clone(),
                    whitelist: normalized.whitelist.clone(),
                },
            );
        }
    }

    Ok(normalized)
}

pub fn restore_dict_backup_in_dirs(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
    backup_id: &str,
    app_version: &str,
) -> Result<ProfilesBootstrapResult, String> {
    let snaps = load_all_snapshots_from_dirs(base_dir, mirror_dir);
    let (_, _, _, target) = snaps
        .into_iter()
        .find(|(id, fname, _, _)| id == backup_id || fname == backup_id)
        .ok_or_else(|| format!("未找到指定的词库备份：{backup_id}"))?;

    // Safety snapshot of current state before restoring
    let _ = create_backup_snapshot_in_dirs(base_dir, mirror_dir, "pre-restore", app_version);

    for prof in &target.profiles {
        let mut to_write = prof.clone();
        if to_write.updated_at.trim().is_empty() {
            to_write.updated_at = current_utc_iso8601();
        }
        write_profile_files_no_snapshot(base_dir, mirror_dir, &to_write)?;
    }

    bootstrap_profiles_in_dirs(base_dir, mirror_dir, app_version)
}

/// Resilient startup bootstrap for all profiles:
/// 1. Detects app version upgrade and automatically creates a `pre-upgrade-v<old>` snapshot.
/// 2. Quarantines any corrupt primary JSON files instead of silently dropping them.
/// 3. Self-heals missing/corrupt primary files from legacy `dictionary.json`, OS mirror dir, or rolling backups.
/// 4. Returns explicit `storage_error` protection lock if corruption occurred and no backup exists.
pub fn bootstrap_profiles_in_dirs(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
    current_app_version: &str,
) -> Result<ProfilesBootstrapResult, String> {
    // Step 1: Version change detection -> automatic pre-upgrade snapshot
    let version_marker_path = base_dir.join(APP_VERSION_MARKER);
    if !current_app_version.trim().is_empty() {
        if let Ok(prev_ver) = fs::read_to_string(&version_marker_path) {
            let prev_trimmed = prev_ver.trim();
            if !prev_trimmed.is_empty() && prev_trimmed != current_app_version.trim() {
                let _ = create_backup_snapshot_in_dirs(
                    base_dir,
                    mirror_dir,
                    "pre-upgrade",
                    prev_trimmed,
                );
            }
        }
        if base_dir.exists() || mirror_dir.is_some_and(|m| m.exists()) {
            let _ = fs::create_dir_all(base_dir);
            let _ = fs::write(&version_marker_path, current_app_version.trim().as_bytes());
        }
    }

    let mut corrupt_notes: Vec<String> = Vec::new();
    let mut default_profile: Option<RedactionProfile> = None;
    let mut recovered_from: Option<String> = None;
    let mut recovery_notice: Option<String> = None;

    // Step 2: Check primary profiles/default.json
    let default_path = profile_file_path(base_dir, DEFAULT_PROFILE_ID);
    if default_path.exists() {
        match read_single_profile_file(&default_path, DEFAULT_PROFILE_ID) {
            Ok(prof) => {
                default_profile = Some(prof);
            }
            Err(e) => {
                if let Some(bak) = quarantine_corrupt_file(&default_path) {
                    corrupt_notes.push(format!(
                        "主词库文件 default.json 损坏（已备份至 {}）：{e}",
                        bak.file_name().unwrap_or_default().to_string_lossy()
                    ));
                } else {
                    corrupt_notes.push(format!("主词库文件 default.json 损坏：{e}"));
                }
            }
        }
    }

    // Step 3: Fallback to primary legacy dictionary.json if needed
    if default_profile.is_none() {
        let legacy_path = legacy_dictionary_path(base_dir);
        if legacy_path.exists() {
            match load_dictionary_profile_from_path(&legacy_path) {
                Ok(legacy) if legacy.exists => {
                    let migrated = RedactionProfile {
                        version: 1,
                        id: DEFAULT_PROFILE_ID.to_string(),
                        name: DEFAULT_PROFILE_NAME.to_string(),
                        dict_raw: legacy.dict_raw,
                        whitelist: legacy.whitelist,
                        updated_at: current_utc_iso8601(),
                    };
                    let _ = write_profile_files_no_snapshot(base_dir, mirror_dir, &migrated);
                    default_profile = Some(migrated);
                    if !corrupt_notes.is_empty() {
                        recovered_from = Some("legacy".to_string());
                        recovery_notice = Some(
                            "检测到主词库文件异常，已自动从本机兼容词库 dictionary.json 无损恢复"
                                .to_string(),
                        );
                    }
                }
                Ok(_) => {}
                Err(e) => {
                    corrupt_notes.push(e);
                }
            }
        }
    }

    // Step 4: Fallback to OS-standard mirror dir if still missing/corrupt
    if default_profile.is_none() {
        if let Some(mirror) = mirror_dir {
            let mirror_profiles = collect_all_readable_profiles_from_root(mirror);
            if let Some(mirror_def) = mirror_profiles
                .iter()
                .find(|p| p.id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID))
                .cloned()
            {
                for prof in &mirror_profiles {
                    let mut p = prof.clone();
                    if p.updated_at.trim().is_empty() {
                        p.updated_at = current_utc_iso8601();
                    }
                    let _ = write_profile_files_no_snapshot(base_dir, Some(mirror), &p);
                }
                let dict_cnt = count_dict_entries(&mirror_def.dict_raw);
                let wl_cnt = mirror_def
                    .whitelist
                    .iter()
                    .filter(|w| !w.trim().is_empty())
                    .count();
                default_profile = Some(mirror_def);
                recovered_from = Some("mirror".to_string());
                recovery_notice = Some(format!(
                    "检测到本机主词库目录异常或缺失，已自动从系统备份镜像无损恢复 {dict_cnt} 条词条与 {wl_cnt} 条白名单"
                ));
            }
        }
    }

    // Step 5: Fallback to newest valid rolling/pre-upgrade backup snapshot
    if default_profile.is_none() {
        let snaps = load_all_snapshots_from_dirs(base_dir, mirror_dir);
        if let Some((_, fname, _, snap)) = snaps.into_iter().next() {
            if let Some(snap_def) = snap
                .profiles
                .iter()
                .find(|p| p.id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID))
                .cloned()
            {
                for prof in &snap.profiles {
                    let mut p = prof.clone();
                    if p.updated_at.trim().is_empty() {
                        p.updated_at = current_utc_iso8601();
                    }
                    let _ = write_profile_files_no_snapshot(base_dir, mirror_dir, &p);
                }
                let dict_cnt = count_dict_entries(&snap_def.dict_raw);
                let wl_cnt = snap_def
                    .whitelist
                    .iter()
                    .filter(|w| !w.trim().is_empty())
                    .count();
                default_profile = Some(snap_def);
                recovered_from = Some("backup".to_string());
                recovery_notice = Some(format!(
                    "检测到本机词库主文件缺失，已自动从历史快照（{fname}）无损恢复 {dict_cnt} 条词条与 {wl_cnt} 条白名单"
                ));
            }
        }
    }

    // Also heal any custom project profiles present in mirror_dir but missing from base_dir
    if let Some(mirror) = mirror_dir {
        let mirror_profiles = collect_all_readable_profiles_from_root(mirror);
        let mut healed_custom = 0usize;
        for prof in mirror_profiles {
            if prof.id.eq_ignore_ascii_case(DEFAULT_PROFILE_ID) {
                continue;
            }
            let primary_path = profile_file_path(base_dir, &prof.id);
            if !primary_path.exists() {
                if write_profile_files_no_snapshot(base_dir, Some(mirror), &prof).is_ok() {
                    healed_custom += 1;
                }
            }
        }
        if healed_custom > 0 && recovery_notice.is_none() {
            recovered_from = Some("mirror".to_string());
            recovery_notice = Some(format!(
                "已从系统备份镜像自动恢复 {healed_custom} 个项目词库包"
            ));
        }
    }

    let (final_default, default_exists_on_disk, storage_error) = match default_profile {
        Some(prof) => (prof, true, None),
        None => {
            let err = if !corrupt_notes.is_empty() {
                Some(format!(
                    "检测到本机词库文件异常且未找到可用备份（已保留受损文件副本，已暂停自动覆写以防丢失）：{}",
                    corrupt_notes.join("；")
                ))
            } else {
                None
            };
            (empty_default_profile(), false, err)
        }
    };

    // Collect custom profiles in base_dir (quarantining any corrupt custom files)
    let mut others: Vec<RedactionProfile> = Vec::new();
    let pdir = base_dir.join(PROFILES_SUBDIR);
    if pdir.exists() {
        if let Ok(entries) = fs::read_dir(&pdir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) != Some("json") {
                    continue;
                }
                let stem = match path.file_stem().and_then(|s| s.to_str()) {
                    Some(s)
                        if !s.eq_ignore_ascii_case(DEFAULT_PROFILE_ID)
                            && validate_profile_id(s).is_ok() =>
                    {
                        s
                    }
                    _ => continue,
                };
                match read_single_profile_file(&path, stem) {
                    Ok(prof) => others.push(prof),
                    Err(_) => {
                        let _ = quarantine_corrupt_file(&path);
                    }
                }
            }
        }
    }
    others.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));

    let mut summaries = Vec::with_capacity(1 + others.len());
    summaries.push(summarize_profile(&final_default));
    for p in &others {
        summaries.push(summarize_profile(p));
    }

    Ok(ProfilesBootstrapResult {
        profiles: summaries,
        default_profile: final_default,
        default_exists_on_disk,
        recovered_from,
        recovery_notice,
        storage_error,
        data_dir: base_dir.to_string_lossy().to_string(),
        mirror_dir: mirror_dir.map(|m| m.to_string_lossy().to_string()),
    })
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
        match read_single_profile_file(&default_path, DEFAULT_PROFILE_ID) {
            Ok(parsed) => return Ok((parsed, true)),
            Err(e) => {
                let bak = quarantine_corrupt_file(&default_path);
                let legacy_path = legacy_dictionary_path(base_dir);
                if legacy_path.exists() {
                    if let Ok(legacy) = load_dictionary_profile_from_path(&legacy_path) {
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
                    }
                }
                return Err(match bak {
                    Some(b) => format!(
                        "默认词库包损坏（已隔离备份至 {}）: {e}",
                        b.display()
                    ),
                    None => format!("默认词库包损坏: {e}"),
                });
            }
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

    Ok((empty_default_profile(), false))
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

pub fn save_profile_in_dirs(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
    profile: &RedactionProfile,
    app_version: &str,
) -> Result<RedactionProfile, String> {
    let mut with_ts = profile.clone();
    with_ts.updated_at = current_utc_iso8601();
    let saved = write_profile_files_no_snapshot(base_dir, mirror_dir, &with_ts)?;
    // Maintain rolling local backup snapshots on every real save (capped at MAX_ROLLING_BACKUPS).
    let _ = create_backup_snapshot_in_dirs(base_dir, mirror_dir, "auto-save", app_version);
    Ok(saved)
}

pub fn replace_profile_with_snapshot_in_dirs(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
    profile: &RedactionProfile,
    app_version: &str,
) -> Result<RedactionProfile, String> {
    let _ = create_backup_snapshot_in_dirs(base_dir, mirror_dir, "pre-restore", app_version);
    let mut with_ts = profile.clone();
    with_ts.updated_at = current_utc_iso8601();
    write_profile_files_no_snapshot(base_dir, mirror_dir, &with_ts)
}

pub fn save_profile_in_dir(
    base_dir: &Path,
    profile: &RedactionProfile,
) -> Result<RedactionProfile, String> {
    let mut with_ts = profile.clone();
    with_ts.updated_at = current_utc_iso8601();
    write_profile_files_no_snapshot(base_dir, None, &with_ts)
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
    let clean = raw_json.strip_prefix('\u{feff}').unwrap_or(raw_json);
    let payload = serde_json::from_str::<ImportedProfilePayload>(clean)
        .map_err(|_| "文件格式无效，不是有效的词库包（.json）".to_string())?;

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
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    let created = create_profile_in_dir(&base, name, dict_raw, whitelist)?;
    if let Some(m) = mirror.as_deref() {
        let _ = write_profile_files_no_snapshot(&base, Some(m), &created);
    }
    let _ = create_backup_snapshot_in_dirs(&base, mirror.as_deref(), "profile-create", env!("CARGO_PKG_VERSION"));
    Ok(created)
}

pub fn save_profile(profile: &RedactionProfile) -> Result<RedactionProfile, String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    save_profile_in_dirs(&base, mirror.as_deref(), profile, env!("CARGO_PKG_VERSION"))
}

pub fn replace_profile_with_snapshot(
    profile: &RedactionProfile,
    app_version: &str,
) -> Result<RedactionProfile, String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    replace_profile_with_snapshot_in_dirs(&base, mirror.as_deref(), profile, app_version)
}

pub fn rename_profile(profile_id: &str, new_name: &str) -> Result<RedactionProfile, String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    let updated = rename_profile_in_dir(&base, profile_id, new_name)?;
    if let Some(m) = mirror.as_deref() {
        let _ = write_profile_files_no_snapshot(&base, Some(m), &updated);
    }
    Ok(updated)
}

pub fn delete_profile(profile_id: &str) -> Result<(), String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    let _ = create_backup_snapshot_in_dirs(&base, mirror.as_deref(), "pre-delete", env!("CARGO_PKG_VERSION"));
    delete_profile_in_dir(&base, profile_id)?;
    if let Some(m) = mirror.as_deref() {
        let _ = fs::remove_file(profile_file_path(m, profile_id));
    }
    Ok(())
}

pub fn import_profile_from_file_in_dirs(
    base_dir: &Path,
    mirror_dir: Option<&Path>,
    path: &Path,
    app_version: &str,
) -> Result<RedactionProfile, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取词库包文件失败：{e}"))?;
    let raw = String::from_utf8(bytes)
        .map_err(|_| "文件编码不是 UTF-8，请确认选择的是软件导出的 .json 词库包文件".to_string())?;
    let imported = parse_and_import_profile_json_in_dir(base_dir, &raw)?;
    if let Some(m) = mirror_dir {
        let _ = write_profile_files_no_snapshot(base_dir, Some(m), &imported);
    }
    let _ = create_backup_snapshot_in_dirs(base_dir, mirror_dir, "profile-import", app_version);
    Ok(imported)
}

pub fn import_profile_from_file(path: &Path) -> Result<RedactionProfile, String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    import_profile_from_file_in_dirs(&base, mirror.as_deref(), path, env!("CARGO_PKG_VERSION"))
}

pub fn bootstrap_profiles(app_version: &str) -> Result<ProfilesBootstrapResult, String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    bootstrap_profiles_in_dirs(&base, mirror.as_deref(), app_version)
}

pub fn create_pre_upgrade_backup(app_version: &str) -> Result<Option<DictBackupSummary>, String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    create_backup_snapshot_in_dirs(&base, mirror.as_deref(), "pre-upgrade", app_version)
}

pub fn list_dict_backups() -> Result<Vec<DictBackupSummary>, String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    list_dict_backups_in_dirs(&base, mirror.as_deref())
}

pub fn restore_dict_backup(
    backup_id: &str,
    app_version: &str,
) -> Result<ProfilesBootstrapResult, String> {
    let base = default_app_data_dir();
    let mirror = default_mirror_data_dir();
    restore_dict_backup_in_dirs(&base, mirror.as_deref(), backup_id, app_version)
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
