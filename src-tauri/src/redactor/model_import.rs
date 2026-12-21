use crate::domain::{
    InstallOrigin, InstalledModelMetadata, OfflineModelInfo, VerificationStatus,
};
use crate::redactor::model_adapter::{
    compute_file_sha256, find_valid_weight_files, validate_model_id, write_installed_metadata,
    BUILTIN_MODEL_ID,
};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use zip::ZipArchive;

pub const STAGING_SUBDIR: &str = ".staging";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportModelOutcome {
    pub model_dir: PathBuf,
    pub primary_file_path: PathBuf,
    pub metadata: InstalledModelMetadata,
}

pub(crate) struct DirCleanupGuard {
    path: PathBuf,
    armed: bool,
}

impl DirCleanupGuard {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    pub(crate) fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for DirCleanupGuard {
    fn drop(&mut self) {
        if self.armed && self.path.exists() {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

pub(crate) fn current_utc_iso8601() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let days = (secs / 86_400) as i64;
    let time_of_day = secs % 86_400;
    let hour = time_of_day / 3_600;
    let minute = (time_of_day % 3_600) / 60;
    let second = time_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (UTC, Gregorian calendar)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

pub(crate) fn read_magic_bytes(path: &Path, count: usize) -> Result<Vec<u8>, String> {
    let mut file = File::open(path).map_err(|e| format!("打开离线模型文件失败: {e}"))?;
    let mut buf = vec![0u8; count];
    let n = file
        .read(&mut buf)
        .map_err(|e| format!("读取离线模型文件头失败: {e}"))?;
    buf.truncate(n);
    Ok(buf)
}

fn validate_zip_entry_rel_path(raw_name: &str) -> Result<PathBuf, String> {
    if raw_name.is_empty() || raw_name.starts_with('/') || raw_name.starts_with('\\') {
        return Err(format!("ZIP 离线包包含非法绝对路径条目: {raw_name}"));
    }

    let normalized = raw_name.replace('\\', "/");
    let mut rel = PathBuf::new();
    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            return Err(format!("ZIP 离线包包含路径穿越条目（Zip Slip）: {raw_name}"));
        }
        if segment.contains(':') {
            return Err(format!("ZIP 离线包包含非法盘符路径条目: {raw_name}"));
        }
        rel.push(segment);
    }

    for comp in rel.components() {
        match comp {
            Component::Normal(_) => {}
            _ => return Err(format!("ZIP 离线包包含非法路径组件: {raw_name}")),
        }
    }

    Ok(rel)
}

const MAX_ZIP_ENTRIES: usize = 512;
const MAX_ZIP_TOTAL_BYTES: u64 = 4 * 1024 * 1024 * 1024; // 4 GiB

pub(crate) fn extract_zip_safely(zip_path: &Path, staging_dir: &Path) -> Result<(), String> {
    let file = File::open(zip_path).map_err(|e| format!("打开 ZIP 离线包失败: {e}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|e| format!("解析 ZIP 离线包失败，文件可能已损坏: {e}"))?;

    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "ZIP 离线包条目数超出安全上限（{} > {MAX_ZIP_ENTRIES}）",
            archive.len()
        ));
    }
    let mut total_extracted: u64 = 0;

    for idx in 0..archive.len() {
        let entry = archive
            .by_index(idx)
            .map_err(|e| format!("读取 ZIP 条目失败: {e}"))?;
        let raw_name = entry.name().to_string();

        // Reject symlinks to prevent symlink-escape attacks.
        if let Some(mode) = entry.unix_mode() {
            if (mode & 0o170000) == 0o120000 {
                return Err(format!("ZIP 离线包不允许包含符号链接条目: {raw_name}"));
            }
        }

        // Cross-check with zip crate's enclosed_name and our own cross-platform validator.
        if entry.enclosed_name().is_none() {
            return Err(format!("ZIP 离线包包含非法路径条目（Zip Slip）: {raw_name}"));
        }
        let rel_path = validate_zip_entry_rel_path(&raw_name)?;
        if rel_path.as_os_str().is_empty() {
            continue;
        }

        let dest_path = staging_dir.join(&rel_path);
        if !dest_path.starts_with(staging_dir) {
            return Err(format!("ZIP 离线包条目超出解压目录边界: {raw_name}"));
        }

        if entry.is_dir() {
            fs::create_dir_all(&dest_path)
                .map_err(|e| format!("创建 ZIP 解压子目录失败: {e}"))?;
        } else {
            if let Some(parent) = dest_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("创建 ZIP 解压父目录失败: {e}"))?;
            }
            let mut out_file = File::create(&dest_path)
                .map_err(|e| format!("创建解压文件失败: {e}"))?;
            let remaining = MAX_ZIP_TOTAL_BYTES.saturating_sub(total_extracted);
            let copied = io::copy(&mut entry.take(remaining.saturating_add(1)), &mut out_file)
                .map_err(|e| format!("解压模型文件失败: {e}"))?;
            total_extracted = total_extracted.saturating_add(copied);
            if total_extracted > MAX_ZIP_TOTAL_BYTES {
                return Err("ZIP 离线包解压后体积超出安全上限（4 GiB）".into());
            }
        }
    }

    Ok(())
}

pub(crate) fn relative_unix_path(base: &Path, child: &Path) -> String {
    let rel = child.strip_prefix(base).unwrap_or(child);
    rel.components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

pub(crate) fn stage_and_install_artifact(
    models_dir: &Path,
    model_id: &str,
    source_path: &Path,
    artifact_filename: &str,
    install_origin: InstallOrigin,
    expected_sha256: Option<&str>,
    precomputed_source_sha256: Option<String>,
    source_url: Option<String>,
) -> Result<ImportModelOutcome, String> {
    let ext = Path::new(artifact_filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    let magic = read_magic_bytes(source_path, 4)?;
    let is_zip_magic = magic.len() >= 4 && &magic[..4] == b"PK\x03\x04";
    let is_zip = ext == "zip" || is_zip_magic;

    let staging_root = models_dir.join(STAGING_SUBDIR);
    let staging_dir = staging_root.join(format!("{model_id}-{}", Uuid::new_v4()));
    fs::create_dir_all(&staging_dir).map_err(|e| format!("创建临时暂存目录失败: {e}"))?;
    let mut staging_guard = DirCleanupGuard::new(staging_dir.clone());

    let (primary_file, sha256, verification_status) = if is_zip {
        if ext == "zip" && !magic.starts_with(b"PK") {
            return Err("无效的 ZIP 离线包：缺少 PK 文件头魔数".into());
        }

        extract_zip_safely(source_path, &staging_dir)?;

        let weight_files = find_valid_weight_files(&staging_dir);
        if weight_files.is_empty() {
            return Err(
                "离线压缩包中未包含有效的非空模型包文件（.onnx / .gguf / .bin）".into(),
            );
        }
        // Verify against the exact primary `.onnx` file that the inference engine loads
        // (never `any()` across arbitrary decoy weights inside the archive).
        let primary_weight = crate::redactor::onnx_engine::find_onnx_file(&[staging_dir.clone()])
            .or_else(|| {
                let mut subdirs = vec![staging_dir.clone()];
                for wf in &weight_files {
                    if let Some(p) = wf.parent() {
                        let pb = p.to_path_buf();
                        if !subdirs.contains(&pb) {
                            subdirs.push(pb);
                        }
                    }
                }
                crate::redactor::onnx_engine::find_onnx_file(&subdirs)
            })
            .unwrap_or_else(|| weight_files[0].clone());
        let primary_rel = relative_unix_path(&staging_dir, &primary_weight);

        let archive_sha = match precomputed_source_sha256 {
            Some(sha) => sha,
            None => compute_file_sha256(source_path)?,
        };
        let (recorded_sha, status) = match expected_sha256 {
            Some(expected) if archive_sha.eq_ignore_ascii_case(expected) => {
                (archive_sha, VerificationStatus::Verified)
            }
            Some(expected) => {
                let primary_sha = compute_file_sha256(&primary_weight).ok();
                if let Some(weight_sha) = primary_sha.filter(|h| h.eq_ignore_ascii_case(expected)) {
                    (weight_sha, VerificationStatus::Verified)
                } else {
                    (archive_sha, VerificationStatus::UnverifiedCustom)
                }
            }
            None => (archive_sha, VerificationStatus::UnverifiedCustom),
        };

        (primary_rel, recorded_sha, status)
    } else if matches!(ext.as_str(), "onnx" | "gguf" | "bin") {
        if ext == "gguf" && magic.as_slice() != b"GGUF" {
            return Err("无效的 GGUF 模型包文件：缺少 GGUF 文件头魔数".into());
        }

        let staged_file = staging_dir.join(artifact_filename);
        fs::copy(source_path, &staged_file)
            .map_err(|e| format!("复制离线模型包文件失败: {e}"))?;

        let digest = match precomputed_source_sha256 {
            Some(sha) => sha,
            None => compute_file_sha256(&staged_file)?,
        };
        let status = match expected_sha256 {
            Some(expected) if digest.eq_ignore_ascii_case(expected) => {
                VerificationStatus::Verified
            }
            _ => VerificationStatus::UnverifiedCustom,
        };

        (artifact_filename.to_string(), digest, status)
    } else {
        return Err(format!(
            "不支持的模型包文件格式：{artifact_filename}（仅支持 .zip / .onnx / .gguf / .bin）"
        ));
    };

    let metadata = InstalledModelMetadata {
        model_id: model_id.to_string(),
        install_origin,
        verification_status,
        sha256: Some(sha256),
        primary_file: primary_file.clone(),
        installed_at: current_utc_iso8601(),
        source_url,
    };
    write_installed_metadata(&staging_dir, &metadata)?;

    let target_dir = models_dir.join(model_id);
    atomic_replace_dir(&staging_dir, &target_dir, &staging_root, model_id)?;
    staging_guard.disarm();

    let primary_file_path = target_dir.join(&primary_file);
    Ok(ImportModelOutcome {
        model_dir: target_dir,
        primary_file_path,
        metadata,
    })
}

pub fn import_model_package_in_dir(
    models_dir: &Path,
    model_id: &str,
    source_path: &Path,
    expected_sha256: Option<&str>,
) -> Result<ImportModelOutcome, String> {
    validate_model_id(model_id)?;
    if model_id == BUILTIN_MODEL_ID {
        return Err("内置基线模型不可覆盖导入".into());
    }

    let meta = fs::metadata(source_path).map_err(|_| "所选离线模型文件不存在".to_string())?;
    if !meta.is_file() {
        return Err("所选路径不是有效文件".into());
    }
    if meta.len() == 0 {
        return Err("所选离线模型文件为空".into());
    }

    let file_name = source_path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .ok_or_else(|| "无法识别导入文件名".to_string())?;

    stage_and_install_artifact(
        models_dir,
        model_id,
        source_path,
        file_name,
        InstallOrigin::ManualImport,
        expected_sha256,
        None,
        None,
    )
}

pub(crate) fn atomic_replace_dir(
    staging_dir: &Path,
    target_dir: &Path,
    staging_root: &Path,
    model_id: &str,
) -> Result<(), String> {
    if target_dir.exists() {
        let backup_dir = staging_root.join(format!("{model_id}-backup-{}", Uuid::new_v4()));
        fs::rename(target_dir, &backup_dir).map_err(|e| format!("备份旧模型目录失败: {e}"))?;
        if let Err(e) = fs::rename(staging_dir, target_dir) {
            let _ = fs::rename(&backup_dir, target_dir);
            return Err(format!("替换模型包目录失败（已回滚旧模型）: {e}"));
        }
        let _ = fs::remove_dir_all(&backup_dir);
    } else {
        fs::rename(staging_dir, target_dir).map_err(|e| format!("写入模型包目录失败: {e}"))?;
    }
    Ok(())
}

pub fn import_model_package_with_catalog(
    models_dir: &Path,
    model_id: &str,
    source_path: &Path,
    catalog: &[OfflineModelInfo],
) -> Result<ImportModelOutcome, String> {
    let expected_sha256 = catalog
        .iter()
        .find(|m| m.id == model_id)
        .and_then(|m| m.expected_sha256.as_deref());
    import_model_package_in_dir(models_dir, model_id, source_path, expected_sha256)
}
