use crate::crypto::{hash_stem_fingerprint, inspect_wmap_meta};
use crate::restore::extract_normalized_tokens;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_SCAN_FILES: usize = 200;
const MAX_WMAP_FILE_BYTES: u64 = 10 * 1024 * 1024;
const LEGACY_METADATA_DIRS: &[&str] = &["共用词库与配置", "映射与词库", "映射", "keys"];
const RESERVED_EXPORT_SUBDIRS: &[&str] = &[
    "已脱敏",
    "脱敏稿",
    "已还原",
    "映射与词库",
    "共用词库与配置",
    "映射",
    "keys",
];

/// Returns true if the given directory's basename is a reserved shared/system export subdirectory
/// rather than a per-task batch directory.
pub fn is_reserved_export_subdir(dir: &Path) -> bool {
    let Some(name) = dir.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    name.starts_with('.') || RESERVED_EXPORT_SUBDIRS.contains(&name)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WmapMatchRelation {
    SameDir,
    ParentDir,
    SiblingDir,
    ExportRootBatch,
    ExportRootLegacy,
}

impl WmapMatchRelation {
    pub fn label(self) -> &'static str {
        match self {
            Self::SameDir => "同目录",
            Self::ParentDir => "所属批次目录",
            Self::SiblingDir => "同级映射目录",
            Self::ExportRootBatch => "历史导出批次",
            Self::ExportRootLegacy => "默认映射目录",
        }
    }

    fn base_score(self) -> f64 {
        match self {
            Self::SameDir => 35.0,
            Self::ParentDir => 32.0,
            Self::SiblingDir => 15.0,
            Self::ExportRootBatch => 10.0,
            Self::ExportRootLegacy => 5.0,
        }
    }

    fn priority_rank(self) -> u8 {
        match self {
            Self::SameDir => 0,
            Self::ParentDir => 1,
            Self::SiblingDir => 2,
            Self::ExportRootBatch => 3,
            Self::ExportRootLegacy => 4,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WmapCandidate {
    pub path: String,
    pub file_name: String,
    pub batch_dir: Option<String>,
    pub relation: WmapMatchRelation,
    pub relation_label: String,
    pub version: u8,
    pub matched_tokens: usize,
    pub total_doc_tokens: usize,
    pub coverage: f64,
    pub score: f64,
    pub total_wmap_tokens: Option<usize>,
    pub modified_at_ms: u64,
    pub is_strong_match: bool,
}

fn sanitize_path_segment(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ' || c == '_');
    if trimmed.is_empty() {
        return "文档".to_string();
    }
    trimmed.chars().take(28).collect()
}

/// Converts Unix timestamp (seconds) in UTC+8 to (year, month, day, hour, minute, second).
/// Uses Howard Hinnant's civil-from-days algorithm so no extra crate is needed.
fn civil_datetime_utc8(now_secs: i64) -> (i64, u64, u64, i64, i64, i64) {
    let shifted = now_secs + 8 * 3600;
    let days = shifted.div_euclid(86_400);
    let secs_of_day = shifted.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m, d, hour, minute, second)
}

/// Converts Unix timestamp (seconds) in UTC+8 (or UTC fallback) to YYYYMMDD_HHMM.
fn format_timestamp_compact(now_secs: i64) -> String {
    let (year, m, d, hour, minute, _) = civil_datetime_utc8(now_secs);
    format!("{year:04}{m:02}{d:02}_{hour:02}{minute:02}")
}

/// Converts Unix timestamp (seconds) in UTC+8 to YYYYMMDD_HHMMSS for exported filenames.
pub fn format_timestamp_with_seconds(now_secs: i64) -> String {
    let (year, m, d, hour, minute, second) = civil_datetime_utc8(now_secs);
    format!("{year:04}{m:02}{d:02}_{hour:02}{minute:02}{second:02}")
}

pub fn format_timestamp_with_seconds_now() -> String {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    format_timestamp_with_seconds(now_secs)
}

/// Builds a human-readable per-batch folder name such as `20261215_0915_合同评审等3份`.
pub fn build_batch_dir_name(doc_stems: &[String]) -> String {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let ts = format_timestamp_compact(now_secs);
    let first = doc_stems
        .first()
        .map(|s| sanitize_path_segment(s))
        .unwrap_or_else(|| "批量任务".to_string());
    if doc_stems.len() <= 1 {
        format!("{ts}_{first}")
    } else {
        format!("{ts}_{first}等{}份", doc_stems.len())
    }
}

pub fn unique_dir_path(root: &Path, base_name: &str) -> PathBuf {
    let candidate = root.join(base_name);
    if !candidate.exists() {
        return candidate;
    }
    for n in 2..=9999 {
        let next = root.join(format!("{base_name} ({n})"));
        if !next.exists() {
            return next;
        }
    }
    root.join(format!("{base_name} (10000)"))
}

fn dir_contains_wmap(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() && is_wmap_path(&p) {
            return true;
        }
    }
    false
}

/// Detects the enclosing batch directory for a file being restored, if any.
/// Returns `Some(batch_dir)` when the file lives in a folder containing a `.wmap`
/// or inside a direct child subfolder (such as `脱敏稿/` or `AI返回稿/`) of a batch folder.
pub fn detect_batch_dir_for_restore(source_path: &Path) -> Option<PathBuf> {
    let file_dir = source_path.parent()?;
    if dir_contains_wmap(file_dir) {
        return Some(file_dir.to_path_buf());
    }
    if let Some(parent) = file_dir.parent() {
        if dir_contains_wmap(parent) {
            return Some(parent.to_path_buf());
        }
    }
    None
}

pub fn is_wmap_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("wmap"))
        .unwrap_or(false)
}

fn normalize_stem_for_match(raw: &str) -> String {
    let mut s = raw.trim().to_lowercase();
    for suffix in [
        "_已脱敏",
        "-已脱敏",
        "已脱敏",
        "_已还原",
        "-已还原",
        "已还原",
        "_ai返回稿",
        "_ai润色",
        "_ai",
        "-ai",
        "_脱敏稿",
        "_副本",
        " 副本",
    ] {
        while let Some(stripped) = s.strip_suffix(suffix) {
            s = stripped.trim().to_string();
        }
    }
    // Strip trailing ` (2)` / `(2)` deduplication suffixes
    if let Some(idx) = s.rfind('(') {
        if s.ends_with(')') && s[idx + 1..s.len() - 1].chars().all(|c| c.is_ascii_digit()) {
            s = s[..idx].trim().to_string();
        }
    }
    s
}

fn compute_stem_similarity(doc_stem: &str, candidates: &[String]) -> f64 {
    let norm_doc = normalize_stem_for_match(doc_stem);
    if norm_doc.is_empty() {
        return 0.0;
    }
    let mut best: f64 = 0.0;
    for raw in candidates {
        let norm_cand = normalize_stem_for_match(raw);
        if norm_cand.is_empty() {
            continue;
        }
        if norm_doc == norm_cand {
            return 1.0;
        }
        if norm_doc.contains(&norm_cand) || norm_cand.contains(&norm_doc) {
            let min_len = norm_doc.chars().count().min(norm_cand.chars().count()) as f64;
            let max_len = norm_doc.chars().count().max(norm_cand.chars().count()) as f64;
            if max_len > 0.0 {
                best = best.max(0.55 + 0.4 * (min_len / max_len));
            }
        }
    }
    best
}

struct ScannedEntry {
    path: PathBuf,
    relation: WmapMatchRelation,
    batch_dir: Option<PathBuf>,
    modified_at_ms: u64,
}

fn collect_wmaps_in_dir(
    dir: &Path,
    relation: WmapMatchRelation,
    batch_dir: Option<PathBuf>,
    seen: &mut HashSet<PathBuf>,
    out: &mut Vec<ScannedEntry>,
) {
    if out.len() >= MAX_SCAN_FILES {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_SCAN_FILES {
            break;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() || meta.len() > MAX_WMAP_FILE_BYTES || !is_wmap_path(&path) {
            continue;
        }
        let canonical = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        if !seen.insert(canonical) {
            continue;
        }
        let modified_at_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(ScannedEntry {
            path,
            relation,
            batch_dir: batch_dir.clone(),
            modified_at_ms,
        });
    }
}

/// Discovers and ranks `.wmap` mapping files relevant to a document being restored.
/// Search hierarchy:
/// 1. Same directory as the document
/// 2. Parent directory (e.g. document is inside `<batch>/脱敏稿/` or `<batch>/AI返回稿/`)
/// 3. Sibling metadata directories (`../映射与词库/`, etc.)
/// 4. Export root batch subdirectories (`<export_root>/<batch>/*.wmap`)
/// 5. Shared config directory (sibling `<export_root>/../共用词库与配置/*.wmap` or explicit `shared_dir`)
///    and legacy export root metadata folders (`<export_root>/共用词库与配置/*.wmap`, `<export_root>/映射与词库/*.wmap`)
pub fn find_matching_wmaps(
    source_path: Option<&Path>,
    doc_name: &str,
    ai_text: &str,
    export_root: &Path,
) -> Vec<WmapCandidate> {
    find_matching_wmaps_with_shared_dir(source_path, doc_name, ai_text, export_root, None)
}

pub fn find_matching_wmaps_with_shared_dir(
    source_path: Option<&Path>,
    doc_name: &str,
    ai_text: &str,
    export_root: &Path,
    extra_shared_dir: Option<&Path>,
) -> Vec<WmapCandidate> {
    let doc_tokens: HashSet<String> = extract_normalized_tokens(ai_text).into_iter().collect();
    let total_doc_tokens = doc_tokens.len();
    let doc_stem = Path::new(doc_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(doc_name);

    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut scanned: Vec<ScannedEntry> = Vec::new();

    if let Some(src) = source_path {
        if let Some(file_dir) = src.parent() {
            collect_wmaps_in_dir(
                file_dir,
                WmapMatchRelation::SameDir,
                Some(file_dir.to_path_buf()),
                &mut seen,
                &mut scanned,
            );
            if let Some(parent_dir) = file_dir.parent() {
                collect_wmaps_in_dir(
                    parent_dir,
                    WmapMatchRelation::ParentDir,
                    Some(parent_dir.to_path_buf()),
                    &mut seen,
                    &mut scanned,
                );
                for name in LEGACY_METADATA_DIRS {
                    let sib = parent_dir.join(name);
                    if sib.is_dir() {
                        collect_wmaps_in_dir(
                            &sib,
                            WmapMatchRelation::SiblingDir,
                            None,
                            &mut seen,
                            &mut scanned,
                        );
                    }
                }
            }
        }
    }

    if export_root.is_dir() {
        if let Ok(entries) = fs::read_dir(export_root) {
            let mut subdirs: Vec<(PathBuf, u64)> = Vec::new();
            for entry in entries.flatten() {
                let path = entry.path();
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                if !meta.is_dir() {
                    continue;
                }
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if name.starts_with('.') || RESERVED_EXPORT_SUBDIRS.contains(&name) {
                    continue;
                }
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                subdirs.push((path, mtime));
            }
            // Scan newest batch folders first so the cap never misses recent exports.
            subdirs.sort_by(|a, b| b.1.cmp(&a.1));
            for (batch_dir, _) in subdirs {
                if scanned.len() >= MAX_SCAN_FILES {
                    break;
                }
                collect_wmaps_in_dir(
                    &batch_dir,
                    WmapMatchRelation::ExportRootBatch,
                    Some(batch_dir.clone()),
                    &mut seen,
                    &mut scanned,
                );
            }
        }

        for shared_name in ["共用词库与配置", "映射与词库"] {
            let shared_dir = export_root.join(shared_name);
            if shared_dir.is_dir() {
                collect_wmaps_in_dir(
                    &shared_dir,
                    WmapMatchRelation::ExportRootLegacy,
                    None,
                    &mut seen,
                    &mut scanned,
                );
            }
        }
    }

    if let Some(parent_dir) = export_root.parent() {
        let sibling_shared = parent_dir.join("共用词库与配置");
        if sibling_shared.is_dir() {
            collect_wmaps_in_dir(
                &sibling_shared,
                WmapMatchRelation::ExportRootLegacy,
                None,
                &mut seen,
                &mut scanned,
            );
        }
    }

    if let Some(shared_dir) = extra_shared_dir {
        if shared_dir.is_dir() {
            collect_wmaps_in_dir(
                shared_dir,
                WmapMatchRelation::ExportRootLegacy,
                None,
                &mut seen,
                &mut scanned,
            );
        }
    }

    // Count how many `.wmap` files exist in each directory (unique `.wmap` in a batch dir is a strong signal).
    let mut dir_counts: HashMap<PathBuf, usize> = HashMap::new();
    for item in &scanned {
        if let Some(parent) = item.path.parent() {
            *dir_counts.entry(parent.to_path_buf()).or_insert(0) += 1;
        }
    }

    let max_mtime = scanned
        .iter()
        .map(|s| s.modified_at_ms)
        .max()
        .unwrap_or(0);
    let min_mtime = scanned
        .iter()
        .map(|s| s.modified_at_ms)
        .min()
        .unwrap_or(0);

    let mut candidates: Vec<WmapCandidate> = Vec::new();
    for item in scanned {
        let Ok(raw) = fs::read_to_string(&item.path) else {
            continue;
        };
        let Ok(info) = inspect_wmap_meta(&raw) else {
            continue;
        };

        let file_name = item
            .path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("还原钥匙.wmap")
            .to_string();
        let unique_in_dir = item
            .path
            .parent()
            .and_then(|p| dir_counts.get(p))
            .copied()
            .unwrap_or(0)
            == 1;

        let mut score = item.relation.base_score();
        if matches!(
            item.relation,
            WmapMatchRelation::SameDir | WmapMatchRelation::ParentDir
        ) && unique_in_dir
        {
            score += 10.0;
        }

        let mut matched_tokens = 0usize;
        let mut coverage = 0.0f64;
        let mut total_wmap_tokens = None;
        let mut stem_pool: Vec<String> = Vec::new();
        let mut stem_hash_hit = false;
        let norm_doc_stem = normalize_stem_for_match(doc_stem);
        let doc_stem_hash = hash_stem_fingerprint(&norm_doc_stem);
        let raw_doc_stem_hash = hash_stem_fingerprint(doc_stem);

        if let Some(parent_name) = item
            .path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
        {
            stem_pool.push(parent_name.to_string());
        }
        if let Some(stem) = item.path.file_stem().and_then(|s| s.to_str()) {
            stem_pool.push(stem.to_string());
        }

        let has_meta_tokens = if let Some(ref meta) = info.meta {
            total_wmap_tokens = Some(meta.token_count);
            for s in &meta.doc_stems {
                stem_pool.push(s.clone());
            }
            if !doc_stem_hash.is_empty()
                && (meta.stem_hashes.iter().any(|h| h == &doc_stem_hash)
                    || (!raw_doc_stem_hash.is_empty()
                        && meta.stem_hashes.iter().any(|h| h == &raw_doc_stem_hash)))
            {
                stem_hash_hit = true;
            }
            if let Some(ref bname) = meta.batch_dir_name {
                stem_pool.push(bname.clone());
            }
            if !meta.tokens.is_empty() {
                let wmap_set: HashSet<&str> = meta.tokens.iter().map(|s| s.as_str()).collect();
                matched_tokens = doc_tokens
                    .iter()
                    .filter(|t| wmap_set.contains(t.as_str()))
                    .count();
                if total_doc_tokens > 0 {
                    coverage = matched_tokens as f64 / total_doc_tokens as f64;
                }
                true
            } else {
                false
            }
        } else {
            false
        };

        let stem_sim = if stem_hash_hit {
            1.0
        } else {
            compute_stem_similarity(doc_stem, &stem_pool)
        };
        score += stem_sim * 15.0;

        if has_meta_tokens && total_doc_tokens > 0 {
            if matched_tokens > 0 {
                score += coverage * 50.0;
            } else {
                // Explicit mismatch guard: v2 wmap has zero overlap with this document's tokens.
                score -= 40.0;
            }
        }

        if max_mtime > min_mtime {
            let recency = (item.modified_at_ms - min_mtime) as f64 / (max_mtime - min_mtime) as f64;
            score += recency * 5.0;
        }

        // Filter out unrelated remote batches from export_root so we don't clutter UI with noise.
        let is_local_dir = matches!(
            item.relation,
            WmapMatchRelation::SameDir | WmapMatchRelation::ParentDir
        );
        if !is_local_dir {
            if has_meta_tokens && total_doc_tokens > 0 && matched_tokens == 0 {
                continue;
            }
            if !has_meta_tokens && stem_sim < 0.5 && total_doc_tokens > 0 {
                continue;
            }
            if total_doc_tokens == 0 && stem_sim < 0.5 {
                continue;
            }
        }

        let is_strong_match = if has_meta_tokens && total_doc_tokens > 0 {
            (coverage >= 0.8 && matched_tokens >= 1)
                || (is_local_dir && unique_in_dir && matched_tokens >= 1 && coverage >= 0.5)
        } else {
            is_local_dir && unique_in_dir && (!has_meta_tokens || total_doc_tokens == 0)
        };

        candidates.push(WmapCandidate {
            path: item.path.to_string_lossy().to_string(),
            file_name,
            batch_dir: item.batch_dir.map(|p| p.to_string_lossy().to_string()),
            relation: item.relation,
            relation_label: item.relation.label().to_string(),
            version: info.version,
            matched_tokens,
            total_doc_tokens,
            coverage,
            score: (score.clamp(0.0, 100.0) * 10.0).round() / 10.0,
            total_wmap_tokens,
            modified_at_ms: item.modified_at_ms,
            is_strong_match,
        });
    }

    candidates.sort_by(|a, b| {
        b.is_strong_match
            .cmp(&a.is_strong_match)
            .then_with(|| {
                b.score
                    .partial_cmp(&a.score)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| a.relation.priority_rank().cmp(&b.relation.priority_rank()))
            .then_with(|| b.modified_at_ms.cmp(&a.modified_at_ms))
    });
    candidates.truncate(5);
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::encrypt_wmap_with_meta;
    use crate::domain::{EntityCategory, MappingEntry, MatchSource};
    use tempfile::TempDir;

    fn sample_mappings(tokens: &[(&str, &str)]) -> Vec<MappingEntry> {
        tokens
            .iter()
            .map(|(tok, orig)| MappingEntry {
                token: tok.to_string(),
                orig: orig.to_string(),
                category: EntityCategory::Org,
                source: MatchSource::Dict,
                confidence: Some(1.0),
            })
            .collect()
    }

    #[test]
    fn finds_wmap_in_parent_batch_folder_when_doc_is_in_redacted_subdir() {
        let tmp = TempDir::new().unwrap();
        let export_root = tmp.path().join("导出");
        let batch_dir = export_root.join("20261215_0915_合同A");
        let redacted_dir = batch_dir.join("脱敏稿");
        fs::create_dir_all(&redacted_dir).unwrap();

        let doc_path = redacted_dir.join("合同A_已脱敏.docx");
        fs::write(&doc_path, "dummy").unwrap();

        let mappings = sample_mappings(&[("〔企01〕", "华星科技"), ("〔人01〕", "张三")]);
        let enc = encrypt_wmap_with_meta(
            &mappings,
            "secret123",
            &["合同A".to_string()],
            Some("20261215_0915_合同A".to_string()),
        )
        .unwrap();
        let wmap_path = batch_dir.join("【勿发AI】还原钥匙.wmap");
        fs::write(&wmap_path, enc).unwrap();

        let found = find_matching_wmaps(
            Some(&doc_path),
            "合同A_已脱敏.docx",
            "甲方〔企01〕与代表〔人01〕签署协议。",
            &export_root,
        );

        assert_eq!(found.len(), 1);
        assert_eq!(found[0].relation, WmapMatchRelation::ParentDir);
        assert_eq!(found[0].matched_tokens, 2);
        assert_eq!(found[0].total_doc_tokens, 2);
        assert!((found[0].coverage - 1.0).abs() < 1e-6);
        assert!(found[0].is_strong_match);
        assert_eq!(
            detect_batch_dir_for_restore(&doc_path),
            Some(batch_dir)
        );
    }

    #[test]
    fn falls_back_to_export_root_batch_when_ai_doc_is_in_downloads() {
        let tmp = TempDir::new().unwrap();
        let export_root = tmp.path().join("导出");
        let batch_a = export_root.join("20261215_0915_项目甲");
        let batch_b = export_root.join("20261215_0920_项目乙");
        fs::create_dir_all(&batch_a).unwrap();
        fs::create_dir_all(&batch_b).unwrap();

        let enc_a = encrypt_wmap_with_meta(
            &sample_mappings(&[("〔企01〕", "甲公司"), ("〔金01〕", "100万")]),
            "passA",
            &["项目甲".to_string()],
            Some("20261215_0915_项目甲".to_string()),
        )
        .unwrap();
        let enc_b = encrypt_wmap_with_meta(
            &sample_mappings(&[("〔人09〕", "李四"), ("〔证01〕", "330102")]),
            "passB",
            &["项目乙".to_string()],
            Some("20261215_0920_项目乙".to_string()),
        )
        .unwrap();
        fs::write(batch_a.join("【勿发AI】还原钥匙.wmap"), enc_a).unwrap();
        fs::write(batch_b.join("【勿发AI】还原钥匙.wmap"), enc_b).unwrap();

        let downloads = tmp.path().join("Downloads");
        fs::create_dir_all(&downloads).unwrap();
        let ai_doc = downloads.join("AI润色终稿.docx");
        fs::write(&ai_doc, "dummy").unwrap();

        let found = find_matching_wmaps(
            Some(&ai_doc),
            "AI润色终稿.docx",
            "经核实，〔企01〕拟投入〔金01〕用于研发。",
            &export_root,
        );

        assert_eq!(found.len(), 1);
        assert_eq!(found[0].relation, WmapMatchRelation::ExportRootBatch);
        assert!(found[0].path.contains("项目甲"));
        assert!(found[0].is_strong_match);
    }

    #[test]
    fn guards_against_wrong_v2_wmap_in_same_directory() {
        let tmp = TempDir::new().unwrap();
        let export_root = tmp.path().join("导出");
        let folder = tmp.path().join("混放目录");
        fs::create_dir_all(&folder).unwrap();

        let enc_wrong = encrypt_wmap_with_meta(
            &sample_mappings(&[("〔证99〕", "110101")]),
            "pass",
            &["完全无关".to_string()],
            None,
        )
        .unwrap();
        fs::write(folder.join("wrong.wmap"), enc_wrong).unwrap();

        let doc = folder.join("合同B.docx");
        fs::write(&doc, "dummy").unwrap();

        let found = find_matching_wmaps(
            Some(&doc),
            "合同B.docx",
            "甲方〔企01〕与〔人02〕。",
            &export_root,
        );

        assert_eq!(found.len(), 1);
        assert_eq!(found[0].matched_tokens, 0);
        assert!(!found[0].is_strong_match);
    }

    #[test]
    fn wmap_v2_meta_never_leaks_original_sensitive_entities_and_roundtrips() {
        let mappings = sample_mappings(&[
            ("〔企01〕", "绝密华星科技有限公司"),
            ("〔人01〕", "王建国"),
        ]);
        let raw = encrypt_wmap_with_meta(
            &mappings,
            "my-pass-2026",
            &["项目方案".to_string()],
            Some("20261215_0915_项目方案".to_string()),
        )
        .unwrap();

        assert!(raw.contains("\"version\": 2"));
        assert!(raw.contains("\"企01\""));
        assert!(raw.contains("\"人01\""));
        assert!(!raw.contains("绝密华星科技有限公司"));
        assert!(!raw.contains("王建国"));

        let info = inspect_wmap_meta(&raw).unwrap();
        assert_eq!(info.version, 2);
        assert_eq!(info.meta.as_ref().unwrap().token_count, 2);

        let decrypted = crate::crypto::decrypt_wmap(&raw, "my-pass-2026").unwrap();
        assert_eq!(decrypted.len(), 2);
        assert_eq!(decrypted[0].orig, "绝密华星科技有限公司");
    }

    #[test]
    fn legacy_v1_wmap_in_same_dir_is_discovered_and_decrypts() {
        let tmp = TempDir::new().unwrap();
        let export_root = tmp.path().join("导出");
        let folder = tmp.path().join("老批次目录");
        fs::create_dir_all(&folder).unwrap();

        // Craft a v1 envelope by downgrading version to 1 and removing meta.
        let mappings = sample_mappings(&[("〔企01〕", "老公司")]);
        let v2_raw = encrypt_wmap_with_meta(&mappings, "legacy-pass", &[], None).unwrap();
        let mut val: serde_json::Value = serde_json::from_str(&v2_raw).unwrap();
        val["version"] = serde_json::json!(1);
        val.as_object_mut().unwrap().remove("meta");
        let v1_raw = serde_json::to_string_pretty(&val).unwrap();
        fs::write(folder.join("批量任务_1条.wmap"), &v1_raw).unwrap();

        let doc = folder.join("文档.docx");
        fs::write(&doc, "dummy").unwrap();

        let found = find_matching_wmaps(Some(&doc), "文档.docx", "甲方〔企01〕。", &export_root);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].version, 1);
        assert_eq!(found[0].relation, WmapMatchRelation::SameDir);
        assert!(found[0].is_strong_match);

        let decrypted = crate::crypto::decrypt_wmap(&v1_raw, "legacy-pass").unwrap();
        assert_eq!(decrypted[0].orig, "老公司");
    }

    #[test]
    fn discovers_wmap_in_sibling_shared_dir_parallel_to_export_root() {
        let tmp = TempDir::new().unwrap();
        let app_root = tmp.path().join("悟鸣文档脱敏专家");
        let export_root = app_root.join("导出");
        let shared_dir = app_root.join("共用词库与配置");
        fs::create_dir_all(&export_root).unwrap();
        fs::create_dir_all(&shared_dir).unwrap();

        let mappings = sample_mappings(&[("〔企01〕", "华星科技"), ("〔人01〕", "王建国")]);
        let wmap_raw = encrypt_wmap_with_meta(&mappings, "pass", &[], None).unwrap();
        let wmap_path = shared_dir.join("共用映射_2条.wmap");
        fs::write(&wmap_path, &wmap_raw).unwrap();

        let found = find_matching_wmaps_with_shared_dir(
            None,
            "AI回复.txt",
            "〔企01〕的负责人〔人01〕已确认。",
            &export_root,
            Some(&shared_dir),
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path, wmap_path.to_string_lossy().to_string());
        assert_eq!(found[0].matched_tokens, 2);
    }
}
