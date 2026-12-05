use crate::domain::ComputePreference;
use crate::redactor::hardware::ExecutionContext;
use crate::redactor::model_adapter::INSTALLED_METADATA_FILENAME;
use crate::redactor::onnx_engine::{
    resolve_model_package_files, OnnxEngineError, OnnxInferenceConfig, OnnxTokenClassifier,
};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SessionCacheKey {
    model_id: String,
    compute_preference: ComputePreference,
    model_fingerprint: String,
}

/// Thread-safe inference session cache (`ModelSessionRegistry`) keyed by
/// `(model_id, compute_preference, model_fingerprint)`.
/// Lazily loads ONNX sessions, reuses them across documents, and releases them
/// when invalidated on uninstall, re-import, download completion, or compute preference change.
pub struct ModelSessionRegistry {
    sessions: Mutex<HashMap<SessionCacheKey, Arc<OnnxTokenClassifier>>>,
}

impl Default for ModelSessionRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl ModelSessionRegistry {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn global() -> &'static Self {
        static GLOBAL_REGISTRY: OnceLock<ModelSessionRegistry> = OnceLock::new();
        GLOBAL_REGISTRY.get_or_init(ModelSessionRegistry::new)
    }

    pub fn get_or_load(
        &self,
        model_id: &str,
        model_dir: &Path,
        execution_context: &ExecutionContext,
    ) -> Result<Arc<OnnxTokenClassifier>, OnnxEngineError> {
        self.get_or_load_with_config(
            model_id,
            model_dir,
            execution_context,
            OnnxInferenceConfig::default(),
        )
    }

    pub fn get_or_load_with_config(
        &self,
        model_id: &str,
        model_dir: &Path,
        execution_context: &ExecutionContext,
        config: OnnxInferenceConfig,
    ) -> Result<Arc<OnnxTokenClassifier>, OnnxEngineError> {
        let fingerprint = compute_model_fingerprint(model_dir)?;
        let key = SessionCacheKey {
            model_id: model_id.to_string(),
            compute_preference: execution_context.compute_preference,
            model_fingerprint: fingerprint,
        };

        {
            let guard = self
                .sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(cached) = guard.get(&key) {
                return Ok(Arc::clone(cached));
            }
        }

        let classifier = Arc::new(OnnxTokenClassifier::load_with_config(
            model_dir,
            execution_context,
            config,
        )?);

        let mut guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(existing) = guard.get(&key) {
            return Ok(Arc::clone(existing));
        }

        // Evict stale fingerprint entries for the same (model_id, compute_preference) so
        // re-imported or updated model packages do not leak old sessions in memory.
        guard.retain(|k, _| {
            !(k.model_id == key.model_id
                && k.compute_preference == key.compute_preference
                && k.model_fingerprint != key.model_fingerprint)
        });
        guard.insert(key, Arc::clone(&classifier));
        Ok(classifier)
    }

    pub fn invalidate_model(&self, model_id: &str) -> usize {
        let mut guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let before = guard.len();
        guard.retain(|k, _| k.model_id != model_id);
        before - guard.len()
    }

    pub fn invalidate_all(&self) -> usize {
        let mut guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let count = guard.len();
        guard.clear();
        count
    }

    pub fn len(&self) -> usize {
        let guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

fn hash_file_signature(hasher: &mut Sha256, path: &Path) -> Result<(), OnnxEngineError> {
    let meta = fs::metadata(path).map_err(|e| {
        OnnxEngineError::SessionInit(format!(
            "读取模型包文件元信息失败（{}）：{e}",
            path.display()
        ))
    })?;
    let len = meta.len();
    let mtime_nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);

    hasher.update(path.to_string_lossy().as_bytes());
    hasher.update(b"|");
    hasher.update(len.to_le_bytes());
    hasher.update(mtime_nanos.to_le_bytes());

    let mut file = File::open(path).map_err(|e| {
        OnnxEngineError::SessionInit(format!("打开模型包文件失败（{}）：{e}", path.display()))
    })?;

    const FULL_HASH_LIMIT: u64 = 64 * 1024;
    const SAMPLE_BYTES: usize = 4096;

    if len <= FULL_HASH_LIMIT {
        let mut buf = Vec::with_capacity(len as usize);
        file.read_to_end(&mut buf).map_err(|e| {
            OnnxEngineError::SessionInit(format!("读取模型包文件失败（{}）：{e}", path.display()))
        })?;
        hasher.update(&buf);
    } else {
        let mut head = [0u8; SAMPLE_BYTES];
        let n_head = file.read(&mut head).map_err(|e| {
            OnnxEngineError::SessionInit(format!("读取模型包文件失败（{}）：{e}", path.display()))
        })?;
        hasher.update(&head[..n_head]);

        file.seek(SeekFrom::End(-(SAMPLE_BYTES as i64)))
            .map_err(|e| {
                OnnxEngineError::SessionInit(format!(
                    "定位模型包文件失败（{}）：{e}",
                    path.display()
                ))
            })?;
        let mut tail = [0u8; SAMPLE_BYTES];
        let n_tail = file.read(&mut tail).map_err(|e| {
            OnnxEngineError::SessionInit(format!("读取模型包文件失败（{}）：{e}", path.display()))
        })?;
        hasher.update(&tail[..n_tail]);
    }

    hasher.update(b";");
    Ok(())
}

pub fn compute_model_fingerprint(model_dir: &Path) -> Result<String, OnnxEngineError> {
    let files = resolve_model_package_files(model_dir)?;
    let mut hasher = Sha256::new();
    hash_file_signature(&mut hasher, &files.onnx_path)?;
    hash_file_signature(&mut hasher, &files.tokenizer_path)?;
    hash_file_signature(&mut hasher, &files.config_path)?;

    let installed_meta = model_dir.join(INSTALLED_METADATA_FILENAME);
    if installed_meta.is_file() {
        if let Ok(bytes) = fs::read(&installed_meta) {
            hasher.update(b"meta:");
            hasher.update(&bytes);
        }
    }

    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}
