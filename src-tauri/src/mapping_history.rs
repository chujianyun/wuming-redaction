use crate::domain::{MappingEntry, MappingHistoryStorage};
use crate::redactor::model_adapter::default_app_data_dir;
use crate::restore::{extract_normalized_tokens, strip_brackets};
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const MAX_HISTORY_ENTRIES: usize = 30;
pub const MAX_HISTORY_AGE_DAYS: u64 = 7;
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
struct EncryptedHistoryEnvelope {
    version: u8,
    cipher: String,
    nonce: String,
    ciphertext: String,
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

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MappingHistoryStats {
    pub memory_entries: usize,
    pub encrypted_disk_entries: usize,
    pub legacy_plaintext_exists: bool,
}

static MEMORY_HISTORY: LazyLock<Mutex<Vec<MappingHistoryEntry>>> =
    LazyLock::new(|| Mutex::new(Vec::new()));

pub fn legacy_plaintext_history_path() -> PathBuf {
    default_app_data_dir().join("mapping_history.json")
}

pub fn default_encrypted_history_path() -> PathBuf {
    default_app_data_dir().join("mapping_history.enc")
}

fn default_history_key_path(enc_path: &Path) -> PathBuf {
    enc_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(".history.key")
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(unix)]
fn restrict_file_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn restrict_file_permissions(_path: &Path) {}

/// Overwrites file bytes with zeros before unlinking so plaintext sensitive mappings do not linger.
pub fn secure_delete_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if let Ok(meta) = fs::metadata(path) {
        let len = meta.len().min(32 * 1024 * 1024) as usize;
        if len > 0 {
            if let Ok(mut f) = OpenOptions::new().write(true).open(path) {
                let zeros = vec![0u8; len.min(64 * 1024)];
                let mut remaining = len;
                while remaining > 0 {
                    let chunk = remaining.min(zeros.len());
                    if f.write_all(&zeros[..chunk]).is_err() {
                        break;
                    }
                    remaining -= chunk;
                }
                let _ = f.sync_all();
            }
        }
    }
    fs::remove_file(path).is_ok()
}

/// Removes any legacy unencrypted `~/.wredaction/mapping_history.json` file left by earlier versions.
pub fn purge_legacy_plaintext_history() -> bool {
    secure_delete_file(&legacy_plaintext_history_path())
}

fn load_or_create_key(key_path: &Path) -> Result<[u8; 32], String> {
    if key_path.is_file() {
        if let Ok(raw) = fs::read(key_path) {
            if raw.len() == 32 {
                let mut key = [0u8; 32];
                key.copy_from_slice(&raw);
                restrict_file_permissions(key_path);
                return Ok(key);
            }
        }
    }
    let parent = key_path
        .parent()
        .ok_or_else(|| "密钥路径缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建应用数据目录失败: {e}"))?;

    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);

    let tmp_path = parent.join(format!(".history.key.{}.tmp", Uuid::new_v4()));
    let write_res = (|| -> Result<(), String> {
        let mut f = File::create(&tmp_path).map_err(|e| format!("创建历史密钥失败: {e}"))?;
        restrict_file_permissions(&tmp_path);
        f.write_all(&key)
            .map_err(|e| format!("写入历史密钥失败: {e}"))?;
        f.sync_all()
            .map_err(|e| format!("落盘历史密钥失败: {e}"))?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    if let Err(e) = fs::rename(&tmp_path, key_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("保存历史密钥失败: {e}"));
    }
    restrict_file_permissions(key_path);
    Ok(key)
}

fn load_encrypted_store(enc_path: &Path) -> MappingHistoryStore {
    let Ok(raw) = fs::read_to_string(enc_path) else {
        return MappingHistoryStore {
            version: 2,
            entries: Vec::new(),
        };
    };
    let Ok(env) = serde_json::from_str::<EncryptedHistoryEnvelope>(&raw) else {
        return MappingHistoryStore {
            version: 2,
            entries: Vec::new(),
        };
    };
    if env.version != 2 || env.cipher != "aes-256-gcm" {
        return MappingHistoryStore {
            version: 2,
            entries: Vec::new(),
        };
    }
    let key_path = default_history_key_path(enc_path);
    let Ok(key_bytes) = fs::read(&key_path) else {
        return MappingHistoryStore {
            version: 2,
            entries: Vec::new(),
        };
    };
    if key_bytes.len() != 32 {
        return MappingHistoryStore {
            version: 2,
            entries: Vec::new(),
        };
    }
    let Ok(nonce_bytes) = B64.decode(env.nonce) else {
        return MappingHistoryStore {
            version: 2,
            entries: Vec::new(),
        };
    };
    let Ok(ciphertext) = B64.decode(env.ciphertext) else {
        return MappingHistoryStore {
            version: 2,
            entries: Vec::new(),
        };
    };
    if nonce_bytes.len() != 12 {
        return MappingHistoryStore {
            version: 2,
            entries: Vec::new(),
        };
    }
    let Ok(cipher) = Aes256Gcm::new_from_slice(&key_bytes) else {
        return MappingHistoryStore {
            version: 2,
            entries: Vec::new(),
        };
    };
    let Ok(plaintext) = cipher.decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_ref()) else {
        return MappingHistoryStore {
            version: 2,
            entries: Vec::new(),
        };
    };
    serde_json::from_slice::<MappingHistoryStore>(&plaintext).unwrap_or(MappingHistoryStore {
        version: 2,
        entries: Vec::new(),
    })
}

fn save_encrypted_store(enc_path: &Path, store: &MappingHistoryStore) -> Result<(), String> {
    let parent = enc_path
        .parent()
        .ok_or_else(|| "历史映射路径缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建应用数据目录失败: {e}"))?;

    let key_path = default_history_key_path(enc_path);
    let key = load_or_create_key(&key_path)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "初始化加密器失败".to_string())?;
    let plaintext = serde_json::to_vec(store).map_err(|e| format!("序列化历史映射失败: {e}"))?;

    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_ref())
        .map_err(|_| "加密历史映射失败".to_string())?;

    let env = EncryptedHistoryEnvelope {
        version: 2,
        cipher: "aes-256-gcm".to_string(),
        nonce: B64.encode(nonce_bytes),
        ciphertext: B64.encode(ciphertext),
    };
    let payload = serde_json::to_string(&env).map_err(|e| format!("编码加密信封失败: {e}"))?;

    let tmp_path = parent.join(format!(".mapping_history.{}.tmp", Uuid::new_v4()));
    let write_res = (|| -> Result<(), String> {
        let mut f = File::create(&tmp_path).map_err(|e| format!("创建临时历史文件失败: {e}"))?;
        restrict_file_permissions(&tmp_path);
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

    if let Err(e) = fs::rename(&tmp_path, enc_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("替换加密历史文件失败: {e}"));
    }
    restrict_file_permissions(enc_path);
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

fn upsert_entry(
    entries: &mut Vec<MappingHistoryEntry>,
    mappings: Vec<MappingEntry>,
    source: &str,
    current_ms: u64,
) -> usize {
    prune_entries(entries, current_ms);
    let incoming_sig = mapping_signature(&mappings);
    if let Some(existing) = entries
        .iter_mut()
        .find(|e| mapping_signature(&e.mappings) == incoming_sig)
    {
        existing.created_at_ms = current_ms;
        existing.source = source.to_string();
        existing.mappings = mappings;
    } else {
        entries.insert(
            0,
            MappingHistoryEntry {
                id: Uuid::new_v4().to_string(),
                created_at_ms: current_ms,
                source: source.to_string(),
                mappings,
            },
        );
    }
    prune_entries(entries, current_ms);
    entries.len()
}

fn match_best_in_entries(
    entries: &[MappingHistoryEntry],
    ai_text: &str,
) -> Option<MatchedMappingHistory> {
    let doc_tokens: HashSet<String> = extract_normalized_tokens(ai_text).into_iter().collect();
    if doc_tokens.is_empty() {
        return None;
    }
    let total_doc_tokens = doc_tokens.len();

    let mut best: Option<MatchedMappingHistory> = None;
    for entry in entries {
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

pub fn record_encrypted_history_at(
    enc_path: &Path,
    mappings: Vec<MappingEntry>,
    source: &str,
    current_ms: u64,
) -> Result<usize, String> {
    if mappings.is_empty() {
        return Ok(0);
    }
    let mut store = load_encrypted_store(enc_path);
    store.version = 2;
    let count = upsert_entry(&mut store.entries, mappings, source, current_ms);
    save_encrypted_store(enc_path, &store)?;
    Ok(count)
}

pub fn match_encrypted_history_at(
    enc_path: &Path,
    ai_text: &str,
    current_ms: u64,
) -> Option<MatchedMappingHistory> {
    let mut store = load_encrypted_store(enc_path);
    let before = store.entries.len();
    prune_entries(&mut store.entries, current_ms);
    if store.entries.len() != before {
        let _ = save_encrypted_store(enc_path, &store);
    }
    match_best_in_entries(&store.entries, ai_text)
}

/// Records mapping history according to the configured privacy storage policy.
/// Document batch exports are never persisted to disk; encrypted local history is only for quick clipboard.
pub fn record_mapping_history_with_policy(
    mappings: Vec<MappingEntry>,
    source: &str,
    policy: MappingHistoryStorage,
) -> Result<usize, String> {
    if mappings.is_empty() {
        return Ok(0);
    }
    let _ = purge_legacy_plaintext_history();
    let now = now_ms();

    let mem_count = {
        let mut guard = MEMORY_HISTORY
            .lock()
            .map_err(|_| "内存历史锁异常".to_string())?;
        upsert_entry(&mut guard, mappings.clone(), source, now)
    };

    if policy == MappingHistoryStorage::EncryptedLocal && source == "剪贴板速脱" {
        return record_encrypted_history_at(
            &default_encrypted_history_path(),
            mappings,
            source,
            now,
        );
    }

    Ok(mem_count)
}

/// Searches in-memory history first, then encrypted local clipboard history when enabled.
pub fn match_mapping_history_with_policy(
    ai_text: &str,
    policy: MappingHistoryStorage,
) -> Option<MatchedMappingHistory> {
    let _ = purge_legacy_plaintext_history();
    let now = now_ms();

    let mut combined: Vec<MappingHistoryEntry> = Vec::new();
    if let Ok(mut guard) = MEMORY_HISTORY.lock() {
        prune_entries(&mut guard, now);
        combined.extend(guard.iter().cloned());
    }
    if policy == MappingHistoryStorage::EncryptedLocal {
        let mut store = load_encrypted_store(&default_encrypted_history_path());
        let before = store.entries.len();
        prune_entries(&mut store.entries, now);
        if store.entries.len() != before {
            let _ = save_encrypted_store(&default_encrypted_history_path(), &store);
        }
        combined.extend(store.entries);
    }
    match_best_in_entries(&combined, ai_text)
}

/// Clears all in-memory history and securely deletes any disk history files (encrypted or legacy plaintext).
/// Returns `(cleared_memory_entries, removed_any_disk_file)`.
pub fn clear_all_mapping_history() -> (usize, bool) {
    let mem_cleared = MEMORY_HISTORY
        .lock()
        .map(|mut guard| {
            let n = guard.len();
            guard.clear();
            n
        })
        .unwrap_or(0);

    let enc_path = default_encrypted_history_path();
    let key_path = default_history_key_path(&enc_path);
    let removed_legacy = purge_legacy_plaintext_history();
    let removed_enc = secure_delete_file(&enc_path);
    let removed_key = secure_delete_file(&key_path);

    (mem_cleared, removed_legacy || removed_enc || removed_key)
}

/// Removes only disk-persisted history files (e.g. when switching back to `MemoryOnly` mode).
pub fn purge_disk_mapping_history() -> bool {
    let enc_path = default_encrypted_history_path();
    let key_path = default_history_key_path(&enc_path);
    let a = purge_legacy_plaintext_history();
    let b = secure_delete_file(&enc_path);
    let c = secure_delete_file(&key_path);
    a || b || c
}

pub fn get_mapping_history_stats(policy: MappingHistoryStorage) -> MappingHistoryStats {
    let now = now_ms();
    let memory_entries = MEMORY_HISTORY
        .lock()
        .map(|mut guard| {
            prune_entries(&mut guard, now);
            guard.len()
        })
        .unwrap_or(0);
    let encrypted_disk_entries = if policy == MappingHistoryStorage::EncryptedLocal {
        let mut store = load_encrypted_store(&default_encrypted_history_path());
        prune_entries(&mut store.entries, now);
        store.entries.len()
    } else {
        0
    };
    MappingHistoryStats {
        memory_entries,
        encrypted_disk_entries,
        legacy_plaintext_exists: legacy_plaintext_history_path().is_file(),
    }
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
    fn encrypted_history_never_writes_plaintext_and_roundtrips() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("mapping_history.enc");
        let now = 1_750_000_000_000u64;

        let m1 = sample_mappings(&[("〔企01〕", "绝密华星科技有限公司"), ("〔人01〕", "王建国")]);
        let count = record_encrypted_history_at(&path, m1, "剪贴板速脱", now).unwrap();
        assert_eq!(count, 1);

        let raw_on_disk = fs::read_to_string(&path).unwrap();
        assert!(!raw_on_disk.contains("绝密华星科技有限公司"));
        assert!(!raw_on_disk.contains("王建国"));
        assert!(raw_on_disk.contains("aes-256-gcm"));

        let matched = match_encrypted_history_at(&path, "请〔企01〕的〔人01〕确认合同。", now + 5_000)
            .expect("should decrypt and match history entry");
        assert_eq!(matched.matched_tokens, 2);
        assert_eq!(matched.mappings[0].orig, "绝密华星科技有限公司");
    }

    #[test]
    fn encrypted_history_prunes_older_than_7_days_and_caps_at_30() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("mapping_history.enc");
        let base_ms = 1_750_000_000_000u64;

        record_encrypted_history_at(
            &path,
            sample_mappings(&[("〔企01〕", "过期公司")]),
            "剪贴板速脱",
            base_ms - 10 * MS_PER_DAY,
        )
        .unwrap();

        for i in 0..35u64 {
            let orig = format!("公司{i}");
            record_encrypted_history_at(
                &path,
                sample_mappings(&[("〔企01〕", &orig)]),
                "剪贴板速脱",
                base_ms + i * 1_000,
            )
            .unwrap();
        }

        let store = load_encrypted_store(&path);
        assert_eq!(store.entries.len(), MAX_HISTORY_ENTRIES);
        assert!(store.entries.iter().all(|e| e.mappings[0].orig != "过期公司"));
        assert_eq!(store.entries[0].mappings[0].orig, "公司34");
    }

    #[test]
    fn secure_delete_removes_legacy_plaintext_file() {
        let tmp = TempDir::new().unwrap();
        let legacy = tmp.path().join("mapping_history.json");
        fs::write(&legacy, r#"{"entries":[{"orig":"敏感明文"}]}"#).unwrap();
        assert!(legacy.exists());
        assert!(secure_delete_file(&legacy));
        assert!(!legacy.exists());
    }
}
