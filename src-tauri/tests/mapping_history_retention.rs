//! 反馈 #143：粘贴文本的还原记录按时清理，读不出来时不误删。
//! 全部走真实入口（settings.json + 真实文件名），数据目录用临时目录，不碰本机历史。
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use wuming_redaction_lib::domain::{
    EntityCategory, MappingEntry, MappingHistoryStorage, MatchSource,
};
use wuming_redaction_lib::mapping_history::*;

const DAY: u64 = 86_400_000;
static SERIAL: Mutex<()> = Mutex::new(());

struct Sandbox {
    dir: tempfile::TempDir,
    _lock: MutexGuard<'static, ()>,
}

impl Sandbox {
    fn new(policy: &str) -> Self {
        let lock = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("WUMING_REDACTION_DATA_DIR", dir.path());
        std::env::set_var("WUMING_REDACTION_MIRROR_DIR", dir.path().join("mirror"));
        clear_all_mapping_history();
        let sandbox = Self { dir, _lock: lock };
        sandbox.policy(policy);
        sandbox
    }
    fn policy(&self, policy: &str) {
        fs::write(
            self.path("settings.json"),
            format!(r#"{{"mappingHistoryStorage":"{policy}"}}"#),
        )
        .unwrap();
        // 前提：设置文件确实能读出来，否则下面的断言没有意义。
        let want = if policy == "encrypted_local" {
            MappingHistoryStorage::EncryptedLocal
        } else {
            MappingHistoryStorage::MemoryOnly
        };
        let got = wuming_redaction_lib::settings::load_settings().unwrap();
        assert_eq!(got.mapping_history_storage, want);
    }
    fn path(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }
    fn enc(&self) -> PathBuf {
        self.path("mapping_history.enc")
    }
    fn key(&self) -> PathBuf {
        self.path(".history.key")
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64
}

fn mapping(token: &str, orig: &str) -> Vec<MappingEntry> {
    vec![MappingEntry {
        token: token.into(),
        orig: orig.into(),
        category: EntityCategory::Org,
        source: MatchSource::Dict,
        confidence: None,
    }]
}

fn age_file(path: &PathBuf, days: u64) {
    let when = SystemTime::now() - Duration::from_millis(days * DAY);
    fs::File::options().write(true).open(path).unwrap().set_modified(when).unwrap();
}

#[test]
fn memory_only_startup_removes_leftover_ciphertext_key_and_plaintext() {
    let s = Sandbox::new("memory_only");
    record_encrypted_history_at(&s.enc(), mapping("〔企01〕", "甲公司"), "剪贴板速脱", now()).unwrap();
    fs::write(s.path("mapping_history.json"), "{}").unwrap();
    fs::write(s.path(".mapping_history.dead.tmp"), "x").unwrap();
    maintain_mapping_history();
    for name in ["mapping_history.enc", ".history.key", "mapping_history.json", ".mapping_history.dead.tmp"] {
        assert!(!s.path(name).exists(), "{name} 应被清掉");
    }
    assert!(s.path("settings.json").exists());
}

#[test]
fn encrypted_startup_drops_only_expired_entries() {
    let s = Sandbox::new("encrypted_local");
    record_encrypted_history_at(&s.enc(), mapping("〔企01〕", "旧公司"), "剪贴板速脱", now() - 8 * DAY).unwrap();
    // 以 6 天前的时钟写入，旧条目此时还没过期，两条会同时留在文件里。
    record_encrypted_history_at(&s.enc(), mapping("〔企02〕", "新公司"), "剪贴板速脱", now() - 6 * DAY).unwrap();
    maintain_mapping_history();
    let then = now() - 6 * DAY;
    assert!(match_encrypted_history_at(&s.enc(), "〔企01〕", then).is_none(), "过期条目仍能解开");
    assert_eq!(match_encrypted_history_at(&s.enc(), "〔企02〕", then).unwrap().mappings[0].orig, "新公司");
}

#[test]
fn encrypted_files_are_removed_once_everything_expired() {
    let s = Sandbox::new("encrypted_local");
    record_encrypted_history_at(&s.enc(), mapping("〔企01〕", "旧公司"), "剪贴板速脱", now() - 8 * DAY).unwrap();
    maintain_mapping_history();
    assert!(!s.enc().exists());
    assert!(!s.key().exists());
}

#[test]
fn reading_stats_also_expires_entries_on_disk() {
    let s = Sandbox::new("encrypted_local");
    record_encrypted_history_at(&s.enc(), mapping("〔企01〕", "旧公司"), "剪贴板速脱", now() - 8 * DAY).unwrap();
    assert_eq!(get_mapping_history_stats().encrypted_disk_entries, 0);
    assert!(!s.enc().exists(), "显示 0 条时磁盘上也不该再有记录");
}

#[test]
fn stats_report_what_is_really_on_disk_even_in_memory_mode() {
    let s = Sandbox::new("memory_only");
    record_encrypted_history_at(&s.enc(), mapping("〔企01〕", "甲公司"), "剪贴板速脱", now()).unwrap();
    assert_eq!(get_mapping_history_stats().encrypted_disk_entries, 1);
}

#[test]
fn unreadable_history_is_kept_and_never_overwritten() {
    let s = Sandbox::new("encrypted_local");
    record_encrypted_history_at(&s.enc(), mapping("〔企01〕", "甲公司"), "剪贴板速脱", now()).unwrap();
    let (enc, key) = (fs::read(s.enc()).unwrap(), fs::read(s.key()).unwrap());
    fs::remove_file(s.key()).unwrap();

    maintain_mapping_history();
    assert!(get_mapping_history_stats().encrypted_unreadable);
    let saved = record_mapping_history_with_policy(
        mapping("〔企02〕", "乙公司"),
        "剪贴板速脱",
        MappingHistoryStorage::EncryptedLocal,
    );
    assert!(saved.is_err(), "没能保存时要报错，不能假装成功");
    assert_eq!(fs::read(s.enc()).unwrap(), enc, "读不出来的记录被覆盖了");
    assert!(!s.key().exists(), "不能用新密钥顶替旧密钥");

    // 密钥恢复后，原记录照常可用。
    fs::write(s.key(), key).unwrap();
    assert!(match_encrypted_history_at(&s.enc(), "〔企01〕", now()).is_some());
}

#[test]
fn damaged_key_or_ciphertext_is_kept_until_it_must_have_expired() {
    let s = Sandbox::new("encrypted_local");
    record_encrypted_history_at(&s.enc(), mapping("〔企01〕", "甲公司"), "剪贴板速脱", now()).unwrap();
    fs::write(s.key(), b"short").unwrap();
    maintain_mapping_history();
    assert!(s.enc().exists());
    assert_eq!(fs::read(s.key()).unwrap(), b"short");
    // 条目时间不会晚于文件最后写入时间：文件超过 7 天没动，里面的条目必然都过期了。
    age_file(&s.enc(), 8);
    maintain_mapping_history();
    assert!(!s.enc().exists());
    assert!(!s.key().exists());
}

#[test]
fn unreadable_settings_never_trigger_deletion_of_encrypted_history() {
    let s = Sandbox::new("encrypted_local");
    record_encrypted_history_at(&s.enc(), mapping("〔企01〕", "甲公司"), "剪贴板速脱", now()).unwrap();
    fs::write(s.path("settings.json"), "{broken").unwrap();
    maintain_mapping_history();
    assert!(s.enc().exists());
    assert!(s.key().exists());
}

#[test]
fn clear_works_even_when_history_is_unreadable() {
    let s = Sandbox::new("encrypted_local");
    record_encrypted_history_at(&s.enc(), mapping("〔企01〕", "甲公司"), "剪贴板速脱", now()).unwrap();
    fs::write(s.key(), b"short").unwrap();
    clear_all_mapping_history();
    assert!(!s.enc().exists() && !s.key().exists());
    assert!(!get_mapping_history_stats().encrypted_unreadable);
}
