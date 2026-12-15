use crate::domain::MappingEntry;
use crate::redactor::model_adapter::default_app_data_dir;
use crate::restore::{extract_normalized_tokens, strip_brackets};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const MAX_HISTORY_ENTRIES: usize = 50;
pub const MAX_HISTORY_AGE_DAYS: u64 = 30;
const MS_PER_DAY: u64 = 86_400_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MappingHistoryEntry {
    pub id: String,
    pub created_at_ms: u64,
    pub source: String,
    pub mappings: Vec<MappingEntry>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MappingHistoryStore {
    version: u32,
    entries: Vec<MappingHistoryEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchedMappingHistory {
    pub entry_id: String,
    pub source: String,
    pub created_at_ms: u64,
    pub matched_tokens: usize,
    pub total_doc_tokens: usize,
    pub mappings: Vec<MappingEntry>,
}

pub fn default_mapping_history_path() -> PathBuf {
    default_app_data_dir().join("mapping_history.json")
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn load_store(path: &Path) -> MappingHistoryStore {
    let Ok(raw) = fs::read_to_string(path) else {
        return MappingHistoryStore {
            version: 1,
            entries: Vec::new(),
        };
    };
    serde_json::from_str::<MappingHistoryStore>(&raw).unwrap_or(MappingHistoryStore {
        version: 1,
        entries: Vec::new(),
    })
}

fn save_store(path: &Path, store: &MappingHistoryStore) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "历史映射路径缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建应用数据目录失败: {e}"))?;

    let payload = serde_json::to_string(store).map_err(|e| format!("序列化历史映射失败: {e}"))?;
    let tmp_path = parent.join(format!(".mapping_history.{}.tmp", Uuid::new_v4()));

    let write_res = (|| -> Result<(), String> {
        let mut f = File::create(&tmp_path).map_err(|e| format!("创建临时历史文件失败: {e}"))?;
        f.write_all(payload.as_bytes())
            .map_err(|e| format!("写入临时历史文件失败: {e}"))?;
        f.sync_all()
            .map_err(|e| format!("落盘临时历史文件失败: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("替换历史映射文件失败: {e}"));
    }

    Ok(())
}

fn prune_entries(entries: &mut Vec<MappingHistoryEntry>, current_ms: u64) {
    let max_age_ms = MAX_HISTORY_AGE_DAYS * MS_PER_DAY;
    entries.retain(|entry| {
        if entry.mappings.is_empty() {
            return false;
        }
        current_ms.saturating_sub(entry.created_at_ms) <= max_age_ms
    });
    entries.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
    if entries.len() > MAX_HISTORY_ENTRIES {
        entries.truncate(MAX_HISTORY_ENTRIES);
    }
}

fn mapping_signature(mappings: &[MappingEntry]) -> Vec<(String, String)> {
    let mut pairs: Vec<(String, String)> = mappings
        .iter()
        .map(|m| (strip_brackets(&m.token), m.orig.clone()))
        .collect();
    pairs.sort();
    pairs.dedup();
    pairs
}

pub fn record_mapping_history_at(
    path: &Path,
    mappings: Vec<MappingEntry>,
    source: &str,
    current_ms: u64,
) -> Result<usize, String> {
    if mappings.is_empty() {
        return Ok(0);
    }
    let mut store = load_store(path);
    store.version = 1;
    prune_entries(&mut store.entries, current_ms);

    let incoming_sig = mapping_signature(&mappings);
    if let Some(existing) = store
        .entries
        .iter_mut()
        .find(|e| mapping_signature(&e.mappings) == incoming_sig)
    {
        existing.created_at_ms = current_ms;
        existing.source = source.to_string();
        existing.mappings = mappings;
    } else {
        store.entries.insert(
            0,
            MappingHistoryEntry {
                id: Uuid::new_v4().to_string(),
                created_at_ms: current_ms,
                source: source.to_string(),
                mappings,
            },
        );
    }

    prune_entries(&mut store.entries, current_ms);
    let count = store.entries.len();
    save_store(path, &store)?;
    Ok(count)
}

pub fn record_mapping_history(
    mappings: Vec<MappingEntry>,
    source: &str,
) -> Result<usize, String> {
    record_mapping_history_at(&default_mapping_history_path(), mappings, source, now_ms())
}

pub fn match_mapping_history_at(
    path: &Path,
    ai_text: &str,
    current_ms: u64,
) -> Option<MatchedMappingHistory> {
    let doc_tokens: HashSet<String> = extract_normalized_tokens(ai_text).into_iter().collect();
    if doc_tokens.is_empty() {
        return None;
    }
    let total_doc_tokens = doc_tokens.len();

    let mut store = load_store(path);
    let before = store.entries.len();
    prune_entries(&mut store.entries, current_ms);
    if store.entries.len() != before {
        let _ = save_store(path, &store);
    }

    let mut best: Option<MatchedMappingHistory> = None;
    for entry in &store.entries {
        let entry_tokens: HashSet<String> = entry
            .mappings
            .iter()
            .map(|m| strip_brackets(&m.token))
            .filter(|t| !t.is_empty())
            .collect();
        let matched = doc_tokens.intersection(&entry_tokens).count();
        if matched == 0 {
            continue;
        }
        let is_better = match &best {
            None => true,
            Some(prev) => {
                matched > prev.matched_tokens
                    || (matched == prev.matched_tokens && entry.created_at_ms > prev.created_at_ms)
            }
        };
        if is_better {
            best = Some(MatchedMappingHistory {
                entry_id: entry.id.clone(),
                source: entry.source.clone(),
                created_at_ms: entry.created_at_ms,
                matched_tokens: matched,
                total_doc_tokens,
                mappings: entry.mappings.clone(),
            });
        }
    }

    best
}

pub fn match_mapping_history(ai_text: &str) -> Option<MatchedMappingHistory> {
    match_mapping_history_at(&default_mapping_history_path(), ai_text, now_ms())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{EntityCategory, MatchSource};
    use tempfile::TempDir;

    fn sample_mappings(pairs: &[(&str, &str)]) -> Vec<MappingEntry> {
        pairs
            .iter()
            .map(|(tok, orig)| MappingEntry {
                token: tok.to_string(),
                orig: orig.to_string(),
                category: EntityCategory::Org,
                source: MatchSource::Dict,
                confidence: Some(0.99),
            })
            .collect()
    }

    #[test]
    fn prunes_entries_older_than_30_days_and_caps_at_50() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("mapping_history.json");
        let base_ms = 1_750_000_000_000u64;

        // Seed an expired entry (35 days ago)
        record_mapping_history_at(
            &path,
            sample_mappings(&[("〔企01〕", "过期公司")]),
            "剪贴板速脱",
            base_ms - 35 * MS_PER_DAY,
        )
        .unwrap();

        // Seed 55 recent entries
        for i in 0..55u64 {
            let orig = format!("公司{i}");
            record_mapping_history_at(
                &path,
                sample_mappings(&[("〔企01〕", &orig)]),
                "剪贴板速脱",
                base_ms + i * 1_000,
            )
            .unwrap();
        }

        let store = load_store(&path);
        assert_eq!(store.entries.len(), MAX_HISTORY_ENTRIES);
        assert!(store
            .entries
            .iter()
            .all(|e| e.mappings[0].orig != "过期公司"));
        assert_eq!(store.entries[0].mappings[0].orig, "公司54");
    }

    #[test]
    fn deduplicates_identical_mapping_sets_and_matches_by_tokens() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("mapping_history.json");
        let now = 1_750_000_000_000u64;

        let m1 = sample_mappings(&[("〔企01〕", "华星科技"), ("〔人01〕", "王建国")]);
        record_mapping_history_at(&path, m1.clone(), "剪贴板速脱", now).unwrap();
        let count = record_mapping_history_at(&path, m1, "剪贴板速脱", now + 5_000).unwrap();
        assert_eq!(count, 1);

        let m2 = sample_mappings(&[("〔企02〕", "蓝海集团")]);
        record_mapping_history_at(&path, m2, "文档脱敏", now + 10_000).unwrap();

        let matched = match_mapping_history_at(&path, "请〔企01〕的〔人01〕确认合同。", now + 20_000)
            .expect("should match history entry");
        assert_eq!(matched.matched_tokens, 2);
        assert_eq!(matched.total_doc_tokens, 2);
        assert_eq!(matched.mappings[0].orig, "华星科技");
    }
}
