use crate::domain::MappingEntry;
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::Argon2;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use serde::{Deserialize, Serialize};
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

#[derive(Debug, Serialize, Deserialize)]
struct WmapEnvelope {
    version: u8,
    kdf: String,
    cipher: String,
    salt: String,
    nonce: String,
    ciphertext: String,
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
        version: 1,
        kdf: "argon2id".to_string(),
        cipher: "aes-256-gcm".to_string(),
        salt: B64.encode(salt),
        nonce: B64.encode(nonce_bytes),
        ciphertext: B64.encode(ciphertext),
    };

    serde_json::to_string_pretty(&envelope).map_err(|_| CryptoError::EncryptFailed)
}

pub fn decrypt_wmap(raw: &str, passphrase: &str) -> Result<Vec<MappingEntry>, CryptoError> {
    let envelope: WmapEnvelope =
        serde_json::from_str(raw).map_err(|_| CryptoError::InvalidFormat)?;
    if envelope.version != 1 {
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
