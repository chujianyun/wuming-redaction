use crate::domain::{MappingEntry, RedactionMode};
use crate::restore::{is_scaled_amount_token, is_standard_placeholder_token, strip_brackets};
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::Argon2;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::time::{SystemTime, UNIX_EPOCH};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("口令不能为空")]
    EmptyPassphrase,
    #[error("密钥派生失败")]
    KdfFailed,
    #[error("加密失败")]
    EncryptFailed,
    #[error("解密失败：口令错误或文件已损坏")]
    DecryptFailed,
    #[error("无效的 .wmap 密钥文件格式")]
    InvalidFormat,
}

/// Non-sensitive plaintext index header stored alongside the encrypted mappings in `.wmap` v2.
/// Contains only placeholder tokens (e.g. "企01") and redacted file stems or hashed fingerprints —
/// never original sensitive entities.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WmapMeta {
    #[serde(default)]
    pub tokens: Vec<String>,
    #[serde(default)]
    pub doc_stems: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stem_hashes: Vec<String>,
    #[serde(default)]
    pub token_count: usize,
    #[serde(default)]
    pub created_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_dir_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redaction_mode: Option<RedactionMode>,
}

/// Computes a privacy-preserving 16-hex-char SHA-256 fingerprint for a normalized filename stem.
pub fn hash_stem_fingerprint(normalized_stem: &str) -> String {
    let trimmed = normalized_stem.trim().to_lowercase();
    if trimmed.is_empty() {
        return String::new();
    }
    let digest = Sha256::digest(trimmed.as_bytes());
    let mut out = String::with_capacity(16);
    for b in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WmapInspectInfo {
    pub version: u8,
    pub meta: Option<WmapMeta>,
}

#[derive(Debug, Serialize, Deserialize)]
struct WmapEnvelope {
    version: u8,
    kdf: String,
    cipher: String,
    salt: String,
    nonce: String,
    ciphertext: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    meta: Option<WmapMeta>,
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn contains_any_sensitive_orig(text: &str, mappings: &[MappingEntry]) -> bool {
    mappings.iter().any(|m| {
        let orig = m.orig.trim();
        orig.chars().count() >= 2 && text.contains(orig)
    })
}

fn build_wmap_meta(
    mappings: &[MappingEntry],
    doc_stems: &[String],
    batch_dir_name: Option<String>,
) -> WmapMeta {
    // Only store standard bracketed placeholder tokens in unencrypted `.wmap` metadata.
    // Never leak masked PII (e.g. `138****5678`, `c***@corp.com`) or scaled numeric amounts.
    let tokens: Vec<String> = mappings
        .iter()
        .filter(|m| is_standard_placeholder_token(&m.token))
        .map(|m| strip_brackets(&m.token))
        .filter(|t| !t.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let mut cleaned_stems: BTreeSet<String> = BTreeSet::new();
    let mut stem_hashes: BTreeSet<String> = BTreeSet::new();
    for raw in doc_stems {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let fp = hash_stem_fingerprint(trimmed);
        if !fp.is_empty() {
            stem_hashes.insert(fp);
        }
        // Defense-in-depth: never leak any known original sensitive entity in plaintext `.wmap` meta.
        if !contains_any_sensitive_orig(trimmed, mappings) {
            cleaned_stems.insert(trimmed.to_string());
        }
    }
    let safe_batch_dir_name = batch_dir_name.and_then(|s| {
        let trimmed = s.trim().to_string();
        if trimmed.is_empty() || contains_any_sensitive_orig(&trimmed, mappings) {
            None
        } else {
            Some(trimmed)
        }
    });
    let has_synthetic = mappings.iter().any(|m| {
        let t = m.token.trim();
        !t.is_empty()
            && !is_standard_placeholder_token(t)
            && !t.contains('*')
            && !t.chars().all(|c| {
                c.is_ascii_digit() || matches!(c, '.' | ',' | '¥' | '￥' | '$' | '€' | '£' | ' ' | '\t')
            })
            && !is_scaled_amount_token(t)
    });
    let redaction_mode = if has_synthetic {
        Some(RedactionMode::Synthetic)
    } else {
        Some(RedactionMode::Placeholder)
    };
    let token_count = mappings
        .iter()
        .map(|m| m.token.trim())
        .filter(|t| !t.is_empty())
        .collect::<BTreeSet<_>>()
        .len();
    WmapMeta {
        token_count,
        tokens,
        doc_stems: cleaned_stems.into_iter().collect(),
        stem_hashes: stem_hashes.into_iter().collect(),
        created_at_ms: now_unix_ms(),
        batch_dir_name: safe_batch_dir_name,
        redaction_mode,
    }
}

fn derive_key(passphrase: &str, salt: &[u8]) -> Result<[u8; 32], CryptoError> {
    if passphrase.is_empty() {
        return Err(CryptoError::EmptyPassphrase);
    }
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|_| CryptoError::KdfFailed)?;
    Ok(key)
}

pub fn encrypt_wmap(mappings: &[MappingEntry], passphrase: &str) -> Result<String, CryptoError> {
    encrypt_wmap_with_meta(mappings, passphrase, &[], None)
}

pub fn encrypt_wmap_with_meta(
    mappings: &[MappingEntry],
    passphrase: &str,
    doc_stems: &[String],
    batch_dir_name: Option<String>,
) -> Result<String, CryptoError> {
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut nonce_bytes);

    let key = derive_key(passphrase, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| CryptoError::EncryptFailed)?;
    let plaintext = serde_json::to_vec(mappings).map_err(|_| CryptoError::EncryptFailed)?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_ref())
        .map_err(|_| CryptoError::EncryptFailed)?;

    let envelope = WmapEnvelope {
        version: 2,
        kdf: "argon2id".to_string(),
        cipher: "aes-256-gcm".to_string(),
        salt: B64.encode(salt),
        nonce: B64.encode(nonce_bytes),
        ciphertext: B64.encode(ciphertext),
        meta: Some(build_wmap_meta(mappings, doc_stems, batch_dir_name)),
    };

    serde_json::to_string_pretty(&envelope).map_err(|_| CryptoError::EncryptFailed)
}

/// Fast, non-decrypting inspection of a `.wmap` file header for automatic discovery.
pub fn inspect_wmap_meta(raw: &str) -> Result<WmapInspectInfo, CryptoError> {
    let envelope: WmapEnvelope =
        serde_json::from_str(raw).map_err(|_| CryptoError::InvalidFormat)?;
    if envelope.version != 1 && envelope.version != 2 {
        return Err(CryptoError::InvalidFormat);
    }
    Ok(WmapInspectInfo {
        version: envelope.version,
        meta: envelope.meta,
    })
}

pub fn decrypt_wmap(raw: &str, passphrase: &str) -> Result<Vec<MappingEntry>, CryptoError> {
    let envelope: WmapEnvelope =
        serde_json::from_str(raw).map_err(|_| CryptoError::InvalidFormat)?;
    if envelope.version != 1 && envelope.version != 2 {
        return Err(CryptoError::InvalidFormat);
    }
    let salt = B64
        .decode(envelope.salt)
        .map_err(|_| CryptoError::InvalidFormat)?;
    let nonce_bytes = B64
        .decode(envelope.nonce)
        .map_err(|_| CryptoError::InvalidFormat)?;
    if nonce_bytes.len() != 12 {
        return Err(CryptoError::InvalidFormat);
    }
    let ciphertext = B64
        .decode(envelope.ciphertext)
        .map_err(|_| CryptoError::InvalidFormat)?;

    let key = derive_key(passphrase, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| CryptoError::DecryptFailed)?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_ref())
        .map_err(|_| CryptoError::DecryptFailed)?;

    serde_json::from_slice(&plaintext).map_err(|_| CryptoError::InvalidFormat)
}
