//! Binary office formats: convert `.doc` / `.xls` / `.ppt` (Office 97-2003) and
//! `.wps` / `.et` / `.dps` (WPS Office) to `.docx` / `.xlsx` / `.pptx` locally, then reuse those
//! adapters. WPS stores the same binary structures as Office 97-2003 under its own extensions;
//! newer WPS files may also be plain OOXML packages.
//!
//! Converters keep different amounts of the document (LibreOffice and native Windows Office/WPS
//! COM keep full formatting, images and embedded objects; the built-in MS-DOC FKP engine keeps
//! merged tables, alignment, bold/font-size and headers/footers with zero external dependencies).
//! The converter used at import is remembered and reused at export, so the exported file never
//! contains text the user did not see in the preview.

use crate::formats::doc_binary::{
    convert_doc_to_structured_docx, detect_pseudo_doc_format, is_word_binary_encrypted,
    BuiltInDocResult,
};
use base64::Engine as _;
use calamine::{Data, Reader, Xls, XlsError};
use encoding_rs::WINDOWS_1252;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tempfile::TempDir;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const CONVERT_TIMEOUT: Duration = Duration::from_secs(60);
#[cfg(target_os = "windows")]
const COM_CONVERT_TIMEOUT: Duration = Duration::from_secs(18);
const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const ZIP_MAGIC: [u8; 4] = *b"PK\x03\x04";

/// What the file holds, whichever application's extension it carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LegacyKind {
    Doc,
    Xls,
    Ppt,
}

impl LegacyKind {
    pub fn from_ext(ext: &str) -> Option<Self> {
        match ext {
            "doc" | "wps" => Some(Self::Doc),
            "xls" | "et" => Some(Self::Xls),
            "ppt" | "dps" => Some(Self::Ppt),
            _ => None,
        }
    }

    pub fn ext(self) -> &'static str {
        match self {
            Self::Doc => "doc",
            Self::Xls => "xls",
            Self::Ppt => "ppt",
        }
    }

    pub fn target_ext(self) -> &'static str {
        match self {
            Self::Doc => "docx",
            Self::Xls => "xlsx",
            Self::Ppt => "pptx",
        }
    }

    fn unreadable(self) -> String {
        format!(
            "无法读取该文件，请用 Office / WPS 另存为 .{} 后导入。",
            self.target_ext()
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Converter {
    /// The file is already in the new format and merely has the old extension.
    AlreadyModern,
    LibreOffice,
    #[cfg(target_os = "windows")]
    MsOfficeCom,
    #[cfg(target_os = "windows")]
    WpsCom,
    #[cfg(target_os = "macos")]
    TextUtil,
    BuiltIn,
}

impl Converter {
    pub fn engine_id(self, used_fkp: bool, kind: LegacyKind) -> &'static str {
        match self {
            Self::AlreadyModern => "already_modern",
            Self::LibreOffice => "libreoffice",
            #[cfg(target_os = "windows")]
            Self::MsOfficeCom => "ms_office_com",
            #[cfg(target_os = "windows")]
            Self::WpsCom => "wps_com",
            #[cfg(target_os = "macos")]
            Self::TextUtil => "textutil",
            Self::BuiltIn => match (kind, used_fkp) {
                (LegacyKind::Doc, true) => "builtin_fkp",
                _ => "builtin_fallback",
            },
        }
    }

    /// Structured fidelity grade returned to the frontend so UI can display accurate format badges.
    pub fn fidelity(self, kind: LegacyKind) -> &'static str {
        self.fidelity_with_fkp(kind, false)
    }

    pub fn fidelity_with_fkp(self, kind: LegacyKind, used_fkp: bool) -> &'static str {
        match (self, kind, used_fkp) {
            (Self::AlreadyModern, _, _) => "exact_xml",
            (Self::LibreOffice, _, _) => "converted_full",
            #[cfg(target_os = "windows")]
            (Self::MsOfficeCom | Self::WpsCom, _, _) => "converted_full",
            #[cfg(target_os = "macos")]
            (Self::TextUtil, _, _) => "degraded_table_only",
            (Self::BuiltIn, LegacyKind::Doc, true) => "structured_builtin",
            (Self::BuiltIn, LegacyKind::Doc, false) => "degraded_table_only",
            (Self::BuiltIn, LegacyKind::Xls | LegacyKind::Ppt, _) => "degraded_table_only",
        }
    }

    /// `old` is the extension of the imported file.
    pub fn warning(self, kind: LegacyKind, old: &str) -> Option<String> {
        self.warning_with_fkp(kind, old, false)
    }

    pub fn warning_with_fkp(self, kind: LegacyKind, old: &str, used_fkp: bool) -> Option<String> {
        let new = kind.target_ext();
        let lost = match (self, kind, used_fkp) {
            (Self::AlreadyModern, _, _) => return None,
            (Self::LibreOffice, _, _) => {
                return Some(format!(
                    ".{old} 脱敏后将导出为 .{new}（已保留完整表格与排版）。"
                ));
            }
            #[cfg(target_os = "windows")]
            (Self::MsOfficeCom, _, _) => {
                let app_name = match kind {
                    LegacyKind::Doc => "Word",
                    LegacyKind::Xls => "Excel",
                    LegacyKind::Ppt => "PowerPoint",
                };
                return Some(format!(
                    ".{old} 已通过本机 {app_name} 转换，脱敏后将导出为 .{new}（完整保留表格与样式）。"
                ));
            }
            #[cfg(target_os = "windows")]
            (Self::WpsCom, _, _) => {
                return Some(format!(
                    ".{old} 已通过本机 WPS 转换，脱敏后将导出为 .{new}（完整保留表格与样式）。"
                ));
            }
            #[cfg(target_os = "macos")]
            (Self::TextUtil, _, _) => "表格和图片不保留",
            (Self::BuiltIn, LegacyKind::Doc, true) => {
                return Some(format!(
                    ".{old} 将导出为 .{new}，图片会丢失，排版可能有变化；想保留更多排版，请先另存为 .{new}。"
                ));
            }
            (Self::BuiltIn, LegacyKind::Doc, false) => "保留文字与基础表格，复杂样式与图片不保留",
            (Self::BuiltIn, LegacyKind::Xls, _) => "只保留内容，不含公式和样式",
            (Self::BuiltIn, LegacyKind::Ppt, _) => "只保留文字",
        };
        Some(format!(
            ".{old} 将导出为 .{new}，{lost}；需要完整排版请先另存为 .{new}。"
        ))
    }
}

/// Strictly sanitized per-engine conversion attempt record (zero paths, filenames, or document text).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConversionAttempt {
    pub engine: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arch: Option<String>,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

/// Strictly sanitized legacy conversion diagnostic metadata exposed to UI whitebox & feedback meta.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConversionDiagnostics {
    pub source_ext: String,
    pub target_ext: String,
    pub converter: String,
    pub fidelity_tier: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attempts: Vec<ConversionAttempt>,
    pub table_count: usize,
    pub has_merged_cells: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct CacheKey {
    path: PathBuf,
    len: u64,
    mtime_nanos: u128,
}

struct CachedConversion {
    converter: Converter,
    used_fkp: bool,
    table_count: usize,
    has_merged_cells: bool,
    attempts: Vec<ConversionAttempt>,
    bytes: Vec<u8>,
}

const MAX_CACHED_CONVERSION_BYTES: usize = 16 * 1024 * 1024;
const MAX_CACHED_CONVERSION_ENTRIES: usize = 32;

static USED_CONVERTERS: LazyLock<Mutex<HashMap<PathBuf, Converter>>> =
    LazyLock::new(Default::default);

static CONVERSION_CACHE: LazyLock<Mutex<HashMap<CacheKey, CachedConversion>>> =
    LazyLock::new(Default::default);

/// Session-level negative cache (circuit breaker) for failed external COM engines so subsequent
/// legacy files in the same session do not repeatedly cold-start failing PowerShell COM probes.
static FAILED_ENGINES: LazyLock<Mutex<HashSet<(String, LegacyKind)>>> =
    LazyLock::new(Default::default);

pub fn is_engine_circuit_open(engine: &str, kind: LegacyKind) -> bool {
    FAILED_ENGINES
        .lock()
        .map(|g| g.contains(&(engine.to_string(), kind)))
        .unwrap_or(false)
}

pub fn record_engine_failure(engine: &str, kind: LegacyKind) {
    if let Ok(mut g) = FAILED_ENGINES.lock() {
        g.insert((engine.to_string(), kind));
    }
}

pub fn clear_engine_circuits() {
    if let Ok(mut g) = FAILED_ENGINES.lock() {
        g.clear();
    }
}

/// Preserves original WPS/Office extensions (`.et`, `.wps`, `.dps`, etc.) when copying into an
/// ASCII temporary path for COM conversion, preventing WPS from misdetecting `.et` as `.xls`.
pub fn com_temp_input_filename(src: &Path, kind: LegacyKind) -> String {
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|e| LegacyKind::from_ext(e.as_str()) == Some(kind));
    match ext {
        Some(e) => format!("input.{e}"),
        None => format!("input.{}", kind.ext()),
    }
}

fn file_cache_key(src: &Path) -> Option<CacheKey> {
    let meta = fs::metadata(src).ok()?;
    let mtime_nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some(CacheKey {
        path: src.to_path_buf(),
        len: meta.len(),
        mtime_nanos,
    })
}

pub fn clear_used_converters() -> usize {
    clear_engine_circuits();
    if let Ok(mut cache) = CONVERSION_CACHE.lock() {
        cache.clear();
    }
    USED_CONVERTERS
        .lock()
        .map(|mut guard| {
            let count = guard.len();
            guard.clear();
            count
        })
        .unwrap_or(0)
}

/// A converted copy; the temporary folder is deleted when this is dropped.
#[derive(Debug)]
pub struct ConvertedFile {
    _dir: TempDir,
    pub path: PathBuf,
    pub converter: Converter,
    pub used_fkp: bool,
    pub table_count: usize,
    pub has_merged_cells: bool,
    pub attempts: Vec<ConversionAttempt>,
}

impl ConvertedFile {
    pub fn fidelity(&self, kind: LegacyKind) -> &'static str {
        self.converter.fidelity_with_fkp(kind, self.used_fkp)
    }

    pub fn warning(&self, kind: LegacyKind, old: &str) -> Option<String> {
        self.converter.warning_with_fkp(kind, old, self.used_fkp)
    }

    pub fn diagnostics(&self, old: &str, kind: LegacyKind) -> ConversionDiagnostics {
        let fidelity_tier = match (self.converter, kind, self.used_fkp) {
            (Converter::AlreadyModern, _, _) => "exact_xml",
            (Converter::LibreOffice, _, _) => "native_com",
            #[cfg(target_os = "windows")]
            (Converter::MsOfficeCom | Converter::WpsCom, _, _) => "native_com",
            (Converter::BuiltIn, LegacyKind::Doc, true) => "structured_builtin",
            _ => "fallback_builtin",
        };
        ConversionDiagnostics {
            source_ext: old.to_string(),
            target_ext: kind.target_ext().to_string(),
            converter: self.converter.engine_id(self.used_fkp, kind).to_string(),
            fidelity_tier: fidelity_tier.to_string(),
            attempts: self.attempts.clone(),
            table_count: self.table_count,
            has_merged_cells: self.has_merged_cells,
        }
    }
}

pub fn convert_legacy(src: &Path, kind: LegacyKind) -> Result<ConvertedFile, String> {
    convert_legacy_with_mode(src, kind, false)
}

/// Fast non-blocking legacy loader for drag-in / queue import (feedback #96b):
/// checks cache, `PK\x03\x04` (AlreadyModern), password protection, and pure-Rust `BuiltIn`
/// without cold-starting external PowerShell/COM processes before the user confirms.
pub fn convert_legacy_fast(src: &Path, kind: LegacyKind) -> Result<ConvertedFile, String> {
    convert_legacy_with_mode(src, kind, true)
}

fn convert_legacy_with_mode(
    src: &Path,
    kind: LegacyKind,
    fast_builtin_only: bool,
) -> Result<ConvertedFile, String> {
    let cache_key = file_cache_key(src);
    if let Some(ref key) = cache_key {
        if let Ok(cache) = CONVERSION_CACHE.lock() {
            if let Some(hit) = cache.get(key) {
                let dir = tempfile::Builder::new()
                    .prefix("wuming-redaction-")
                    .tempdir()
                    .map_err(|e| format!("创建临时目录失败: {e}"))?;
                let path = dir.path().join(format!("converted.{}", kind.target_ext()));
                fs::write(&path, &hit.bytes)
                    .map_err(|e| format!("写入转换缓存副本失败: {e}"))?;
                return Ok(ConvertedFile {
                    _dir: dir,
                    path,
                    converter: hit.converter,
                    used_fkp: hit.used_fkp,
                    table_count: hit.table_count,
                    has_merged_cells: hit.has_merged_cells,
                    attempts: hit.attempts.clone(),
                });
            }
        }
    }

    let remembered = USED_CONVERTERS.lock().unwrap().get(src).copied();
    let mut attempts: Vec<ConversionAttempt> = Vec::new();
    let candidates = match remembered {
        Some(converter) => vec![converter],
        None if fast_builtin_only => fast_candidates_for(src, kind)?,
        None => candidates_for(src, kind, &mut attempts)?,
    };

    let mut last_error = String::new();
    for converter in candidates {
        match convert_with_attempts(src, kind, converter, &mut attempts) {
            Ok(mut converted) => {
                converted.attempts = attempts.clone();
                USED_CONVERTERS
                    .lock()
                    .unwrap()
                    .insert(src.to_path_buf(), converter);
                if let Some(key) = cache_key {
                    if let Ok(bytes) = fs::read(&converted.path) {
                        if bytes.len() <= MAX_CACHED_CONVERSION_BYTES {
                            if let Ok(mut cache) = CONVERSION_CACHE.lock() {
                                if cache.len() >= MAX_CACHED_CONVERSION_ENTRIES {
                                    cache.clear();
                                }
                                cache.insert(
                                    key,
                                    CachedConversion {
                                        converter,
                                        used_fkp: converted.used_fkp,
                                        table_count: converted.table_count,
                                        has_merged_cells: converted.has_merged_cells,
                                        attempts: converted.attempts.clone(),
                                        bytes,
                                    },
                                );
                            }
                        }
                    }
                }
                return Ok(converted);
            }
            Err(e) => last_error = e,
        }
    }
    Err(last_error)
}

fn fast_candidates_for(src: &Path, kind: LegacyKind) -> Result<Vec<Converter>, String> {
    let mut magic = Vec::new();
    File::open(src)
        .and_then(|f| f.take(8).read_to_end(&mut magic))
        .map_err(|e| format!("读取文件失败: {e}"))?;
    if magic.starts_with(&ZIP_MAGIC) {
        return Ok(vec![Converter::AlreadyModern]);
    }
    let is_pseudo_doc =
        kind == LegacyKind::Doc && magic != CFB_MAGIC && detect_pseudo_doc_format(src).is_some();
    if kind == LegacyKind::Doc && magic == CFB_MAGIC {
        if let Ok(mut f) = File::open(src) {
            if let Ok(comp) = cfb::CompoundFile::open(&mut f) {
                if comp.exists("EncryptionInfo") || comp.exists("EncryptedPackage") {
                    return Err("文档设有打开密码，请先在 Word / WPS 中取消密码后再导入。".into());
                }
            }
        }
        if is_word_binary_encrypted(src) {
            return Err("文档设有打开密码，请先在 Word / WPS 中取消密码后再导入。".into());
        }
    }
    #[cfg(target_os = "macos")]
    {
        if kind == LegacyKind::Doc && is_pseudo_doc {
            return Ok(vec![Converter::TextUtil, Converter::BuiltIn]);
        }
    }
    let _ = is_pseudo_doc;
    Ok(vec![Converter::BuiltIn])
}

fn candidates_for(
    src: &Path,
    kind: LegacyKind,
    attempts: &mut Vec<ConversionAttempt>,
) -> Result<Vec<Converter>, String> {
    let mut magic = Vec::new();
    File::open(src)
        .and_then(|f| f.take(8).read_to_end(&mut magic))
        .map_err(|e| format!("读取文件失败: {e}"))?;
    if magic.starts_with(&ZIP_MAGIC) {
        return Ok(vec![Converter::AlreadyModern]);
    }
    let is_pseudo_doc = kind == LegacyKind::Doc && magic != CFB_MAGIC && detect_pseudo_doc_format(src).is_some();
    if kind == LegacyKind::Doc && magic == CFB_MAGIC {
        if let Ok(mut f) = File::open(src) {
            if let Ok(comp) = cfb::CompoundFile::open(&mut f) {
                if comp.exists("EncryptionInfo") || comp.exists("EncryptedPackage") {
                    return Err("文档设有打开密码，请先在 Word / WPS 中取消密码后再导入。".into());
                }
            }
        }
        if is_word_binary_encrypted(src) {
            return Err("文档设有打开密码，请先在 Word / WPS 中取消密码后再导入。".into());
        }
    }
    let mut list = Vec::new();
    if find_soffice().is_some() {
        list.push(Converter::LibreOffice);
    } else {
        attempts.push(ConversionAttempt {
            engine: "libreoffice".into(),
            arch: None,
            status: "skipped".into(),
            code: Some("NOT_INSTALLED".into()),
        });
    }
    #[cfg(target_os = "windows")]
    {
        if is_engine_circuit_open("ms_office_com", kind) {
            attempts.push(ConversionAttempt {
                engine: "ms_office_com".into(),
                arch: None,
                status: "skipped".into(),
                code: Some("CIRCUIT_OPEN".into()),
            });
        } else {
            list.push(Converter::MsOfficeCom);
        }
        if is_engine_circuit_open("wps_com", kind) {
            attempts.push(ConversionAttempt {
                engine: "wps_com".into(),
                arch: None,
                status: "skipped".into(),
                code: Some("CIRCUIT_OPEN".into()),
            });
        } else {
            list.push(Converter::WpsCom);
        }
    }
    #[cfg(target_os = "macos")]
    {
        if kind == LegacyKind::Doc {
            if is_pseudo_doc {
                // macOS textutil can convert RTF / HTML pseudo-.doc files directly.
                list.push(Converter::TextUtil);
                list.push(Converter::BuiltIn);
            } else {
                // BuiltIn MS-DOC FKP engine preserves merged tables, alignment & headers/footers,
                // whereas macOS textutil strips all tables.
                list.push(Converter::BuiltIn);
                list.push(Converter::TextUtil);
            }
            return Ok(list);
        }
    }
    let _ = is_pseudo_doc;
    list.push(Converter::BuiltIn);
    Ok(list)
}

pub fn convert_with(
    src: &Path,
    kind: LegacyKind,
    converter: Converter,
) -> Result<ConvertedFile, String> {
    let mut attempts = Vec::new();
    let mut file = convert_with_attempts(src, kind, converter, &mut attempts)?;
    file.attempts = attempts;
    Ok(file)
}

fn convert_with_attempts(
    src: &Path,
    kind: LegacyKind,
    converter: Converter,
    attempts: &mut Vec<ConversionAttempt>,
) -> Result<ConvertedFile, String> {
    let dir = tempfile::Builder::new()
        .prefix("wuming-redaction-")
        .tempdir()
        .map_err(|e| format!("创建临时目录失败: {e}"))?;
    let path = dir.path().join(format!("converted.{}", kind.target_ext()));
    let mut doc_meta = BuiltInDocResult::default();

    let result: Result<(), String> = match converter {
        Converter::AlreadyModern => {
            let r = fs::copy(src, &path)
                .map(|_| ())
                .map_err(|e| format!("读取文件失败: {e}"));
            if r.is_ok() {
                attempts.push(ConversionAttempt {
                    engine: "already_modern".into(),
                    arch: None,
                    status: "ok".into(),
                    code: None,
                });
            }
            r
        }
        Converter::LibreOffice => {
            let r = convert_with_libreoffice(src, kind, dir.path());
            attempts.push(ConversionAttempt {
                engine: "libreoffice".into(),
                arch: None,
                status: if r.is_ok() { "ok" } else { "failed" }.into(),
                code: r.as_ref().err().map(|e| classify_generic_error(e).into()),
            });
            r
        }
        #[cfg(target_os = "windows")]
        Converter::MsOfficeCom => convert_with_windows_com(
            src,
            kind,
            dir.path(),
            &path,
            "ms_office_com",
            windows_com_prog_ids(kind, false),
            attempts,
        ),
        #[cfg(target_os = "windows")]
        Converter::WpsCom => convert_with_windows_com(
            src,
            kind,
            dir.path(),
            &path,
            "wps_com",
            windows_com_prog_ids(kind, true),
            attempts,
        ),
        #[cfg(target_os = "macos")]
        Converter::TextUtil => {
            let mut cmd = Command::new("/usr/bin/textutil");
            cmd.args(["-noload", "-convert", "docx", "-output"])
                .arg(&path)
                .arg(src);
            let r = run_with_timeout(cmd).map(|_| ());
            attempts.push(ConversionAttempt {
                engine: "textutil".into(),
                arch: None,
                status: if r.is_ok() { "ok" } else { "failed" }.into(),
                code: r.as_ref().err().map(|e| classify_generic_error(e).into()),
            });
            r
        }
        Converter::BuiltIn => {
            let r = match kind {
                LegacyKind::Doc => convert_doc_to_structured_docx(src, &path).map(|m| {
                    doc_meta = m;
                }),
                LegacyKind::Xls => write_plain_xlsx(&path, &read_xls_sheets(src)?),
                LegacyKind::Ppt => write_plain_pptx(&path, &read_ppt_slides(src)?),
            };
            attempts.push(ConversionAttempt {
                engine: converter.engine_id(doc_meta.used_fkp, kind).into(),
                arch: None,
                status: if r.is_ok() { "ok" } else { "failed" }.into(),
                code: r.as_ref().err().map(|e| {
                    if e.contains("RTF") {
                        "PSEUDO_DOC_RTF".into()
                    } else if e.contains("HTML") {
                        "PSEUDO_DOC_HTML".into()
                    } else if e.contains("Word 2003 XML") {
                        "PSEUDO_DOC_XML".into()
                    } else {
                        "BUILTIN_PARSE_ERROR".into()
                    }
                }),
            });
            r
        }
    };

    result?;
    if !path.is_file() {
        return Err(kind.unreadable());
    }
    Ok(ConvertedFile {
        _dir: dir,
        path,
        converter,
        used_fkp: doc_meta.used_fkp,
        table_count: doc_meta.table_count,
        has_merged_cells: doc_meta.has_merged_cells,
        attempts: Vec::new(),
    })
}

fn classify_generic_error(msg: &str) -> &'static str {
    if msg.contains("超时") || msg.to_ascii_lowercase().contains("timeout") {
        "TIMEOUT"
    } else {
        "PROCESS_ERROR"
    }
}

fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let cand = dir.join(name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn find_soffice_from_registry() -> Option<PathBuf> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hkey: isize,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut isize,
        ) -> i32;
        fn RegQueryValueExW(
            hkey: isize,
            lp_value_name: *const u16,
            lp_reserved: *mut u32,
            lp_type: *mut u32,
            lp_data: *mut u8,
            lpcb_data: *mut u32,
        ) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
    }

    const HKEY_LOCAL_MACHINE: isize = -2147483646; // 0x80000002
    const KEY_READ: u32 = 0x20019;
    const KEY_WOW64_64KEY: u32 = 0x0100;
    const KEY_WOW64_32KEY: u32 = 0x0200;

    let subkey: Vec<u16> = OsStr::new(r"SOFTWARE\LibreOffice\UNO\InstallPath")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
        let mut hkey: isize = 0;
        let rc = unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, subkey.as_ptr(), 0, KEY_READ | view, &mut hkey) };
        if rc != 0 {
            continue;
        }
        let mut buf = vec![0u16; 512];
        let mut byte_len = (buf.len() * 2) as u32;
        let mut reg_type = 0u32;
        let qrc = unsafe {
            RegQueryValueExW(
                hkey,
                ptr::null(),
                ptr::null_mut(),
                &mut reg_type,
                buf.as_mut_ptr() as *mut u8,
                &mut byte_len,
            )
        };
        unsafe {
            RegCloseKey(hkey);
        }
        if qrc == 0 && byte_len >= 2 {
            let units = (byte_len as usize / 2).min(buf.len());
            let dir_str = String::from_utf16_lossy(&buf[..units])
                .trim_end_matches('\0')
                .trim()
                .to_string();
            if !dir_str.is_empty() {
                let dir = PathBuf::from(dir_str);
                for bin in ["soffice.com", "soffice.exe"] {
                    let cand = dir.join(bin);
                    if cand.is_file() {
                        return Some(cand);
                    }
                }
            }
        }
    }
    None
}

fn find_soffice() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let candidates = [
            Some(PathBuf::from("/Applications")),
            dirs::home_dir().map(|h| h.join("Applications")),
        ]
        .into_iter()
        .flatten()
        .map(|d| d.join("LibreOffice.app/Contents/MacOS/soffice"));
        if let Some(found) = candidates.into_iter().find(|p| p.is_file()) {
            return Some(found);
        }
        return find_in_path(&["soffice"]);
    }

    #[cfg(target_os = "windows")]
    {
        for env_key in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
            if let Some(d) = std::env::var_os(env_key) {
                let base = PathBuf::from(d).join("LibreOffice").join("program");
                for bin in ["soffice.com", "soffice.exe"] {
                    let cand = base.join(bin);
                    if cand.is_file() {
                        return Some(cand);
                    }
                }
            }
        }
        if let Some(found) = find_soffice_from_registry() {
            return Some(found);
        }
        return find_in_path(&["soffice.com", "soffice.exe"]);
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let p = PathBuf::from("/usr/bin/soffice");
        if p.is_file() {
            return Some(p);
        }
        find_in_path(&["soffice"])
    }
}

// Throwaway profile settings: never run macros, never fetch images or links from the network.
const SOFFICE_PROFILE: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableActiveContent" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
</oor:items>"#;

fn convert_with_libreoffice(src: &Path, kind: LegacyKind, dir: &Path) -> Result<(), String> {
    let soffice = find_soffice().ok_or("未找到 LibreOffice")?;
    let io_err = |e: std::io::Error| format!("转换文件失败: {e}");
    // A fixed ASCII name keeps the output path predictable for any source file name, and the Office
    // extension keeps LibreOffice from taking a .wps for a Microsoft Works document.
    let input = dir.join(format!("converted.{}", kind.ext()));
    fs::copy(src, &input).map_err(io_err)?;
    let profile = dir.join("profile");
    fs::create_dir_all(profile.join("user")).map_err(io_err)?;
    fs::write(
        profile.join("user/registrymodifications.xcu"),
        SOFFICE_PROFILE,
    )
    .map_err(io_err)?;
    let profile_url =
        tauri::Url::from_directory_path(&profile).map_err(|_| "转换文件失败: 临时目录无效")?;

    let mut cmd = Command::new(soffice);
    cmd.arg(format!("-env:UserInstallation={profile_url}"))
        .args(["--headless", "--norestore", "--convert-to", kind.target_ext(), "--outdir"])
        .arg(dir)
        .arg(&input);
    run_with_timeout(cmd).map(|_| ())
}

/// ProgIDs tried for native Windows Office / WPS COM automation.
pub fn windows_com_prog_ids(kind: LegacyKind, wps: bool) -> &'static [&'static str] {
    match (kind, wps) {
        (LegacyKind::Doc, false) => &["Word.Application"],
        (LegacyKind::Doc, true) => &["Kwps.Application", "WPS.Application"],
        (LegacyKind::Xls, false) => &["Excel.Application"],
        (LegacyKind::Xls, true) => &["Ket.Application", "ET.Application"],
        (LegacyKind::Ppt, false) => &["PowerPoint.Application"],
        (LegacyKind::Ppt, true) => &["Kwpp.Application", "WPP.Application"],
    }
}

/// Encodes a PowerShell script as UTF-16LE Base64 for `powershell.exe -EncodedCommand`,
/// eliminating command-line escaping hazards and non-ASCII encoding bugs.
pub fn encode_powershell_utf16le_base64(script: &str) -> String {
    let bytes: Vec<u8> = script
        .encode_utf16()
        .flat_map(|u| u.to_le_bytes())
        .collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Classifies a Windows PowerShell COM exit code + stderr into a stable privacy-safe code.
pub fn classify_com_error(exit_code: Option<i32>, stderr: &str) -> &'static str {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("timeout") || stderr.contains("超时") {
        return "COM_TIMEOUT";
    }
    if lower.contains("0x80029c4a") || lower.contains("type_e_cantloadlibrary") {
        return "COM_TYPE_LIB_ERROR";
    }
    if exit_code == Some(2)
        || lower.contains("0x80040154")
        || lower.contains("regdb_e_classnotreg")
        || lower.contains("retrieving the com class factory")
    {
        return "COM_NOT_REGISTERED";
    }
    match exit_code {
        Some(4) => "COM_OPEN_FAILED",
        Some(5) => "COM_SAVE_FAILED",
        Some(3) => "COM_EMPTY_OUTPUT",
        _ => "COM_PROCESS_ERROR",
    }
}

/// Returns true when 64-bit PowerShell COM failure looks like a 32-bit WOW64 bitness mismatch
/// (e.g. 32-bit WPS Office COM server only registered under `WOW6432Node`).
pub fn should_retry_wow64_powershell(exit_code: Option<i32>, stderr: &str) -> bool {
    matches!(
        classify_com_error(exit_code, stderr),
        "COM_NOT_REGISTERED" | "COM_TYPE_LIB_ERROR"
    )
}

/// Builds the hardened headless PowerShell COM conversion script for Windows Office / WPS.
/// Kept platform-independent (no `#[cfg]`) so macOS/Linux unit tests always validate it against
/// PowerShell read-only variables, UTF-8 encoding, 3-level Open fallbacks, single-instance guard,
/// and structured exit codes (`2`=COM_NOT_REGISTERED, `4`=OPEN_FAILED, `5`=SAVE_FAILED, `3`=EMPTY).
pub fn build_windows_com_script(kind: LegacyKind, prog_ids: &[&str]) -> String {
    let prog_array = prog_ids
        .iter()
        .map(|p| format!("'{p}'"))
        .collect::<Vec<_>>()
        .join(",");
    let utf8_prelude = "$ErrorActionPreference='Stop';try{[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$OutputEncoding=[System.Text.Encoding]::UTF8}catch{};";
    match kind {
        LegacyKind::Doc => format!(
            concat!(
                "{prelude}",
                "$inPath=$env:WR_COM_IN; $outPath=$env:WR_COM_OUT;",
                "$app=$null; $doc=$null; $hadOpen=0;",
                "foreach($progId in @({prog_array})){{",
                "  try {{ $app = New-Object -ComObject $progId; break }} catch {{ $app = $null }}",
                "}}",
                "if(-not $app){{ exit 2 }}",
                "try {{",
                "  try {{ $hadOpen = [int]$app.Documents.Count }} catch {{ $hadOpen = 0 }}",
                "  if($hadOpen -eq 0){{ try {{ $app.Visible = $false }} catch {{}} }}",
                "  try {{ $app.DisplayAlerts = 0 }} catch {{}}",
                "  try {{ $app.AutomationSecurity = 3 }} catch {{}}",
                "  try {{ $doc = $app.Documents.Open($inPath, $false, $true, $false, '') }} catch {{",
                "    try {{ $doc = $app.Documents.Open($inPath, $false, $true) }} catch {{",
                "      try {{ $doc = $app.Documents.Open($inPath) }} catch {{ [Console]::Error.WriteLine($_.Exception.Message); exit 4 }}",
                "    }}",
                "  }}",
                "  if(-not $doc){{ exit 4 }}",
                "  try {{ $doc.SaveAs2($outPath, 12) }} catch {{",
                "    try {{ $doc.SaveAs($outPath, 12) }} catch {{",
                "      try {{ $doc.SaveAs2([ref]$outPath, [ref]12) }} catch {{",
                "        try {{ $doc.SaveAs([ref]$outPath, [ref]12) }} catch {{ [Console]::Error.WriteLine($_.Exception.Message); exit 5 }}",
                "      }}",
                "    }}",
                "  }}",
                "}} finally {{",
                "  if($doc){{ try {{ $doc.Close(0) }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($doc) }} catch {{}} }}",
                "  if($app){{",
                "    $rem=0; try {{ $rem=[int]$app.Documents.Count }} catch {{ $rem=0 }}",
                "    if($hadOpen -eq 0 -and $rem -eq 0){{ try {{ $app.Quit(0) }} catch {{ try {{ $app.Quit() }} catch {{}} }} }}",
                "    try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }} catch {{}}",
                "  }}",
                "}};",
                "if(-not (Test-Path -LiteralPath $outPath) -or (Get-Item -LiteralPath $outPath).Length -eq 0){{ exit 3 }}"
            ),
            prelude = utf8_prelude,
            prog_array = prog_array
        ),
        LegacyKind::Xls => format!(
            concat!(
                "{prelude}",
                "$inPath=$env:WR_COM_IN; $outPath=$env:WR_COM_OUT;",
                "$app=$null; $wb=$null; $hadOpen=0;",
                "foreach($progId in @({prog_array})){{",
                "  try {{ $app = New-Object -ComObject $progId; break }} catch {{ $app = $null }}",
                "}}",
                "if(-not $app){{ exit 2 }}",
                "try {{",
                "  try {{ $hadOpen = [int]$app.Workbooks.Count }} catch {{ $hadOpen = 0 }}",
                "  if($hadOpen -eq 0){{ try {{ $app.Visible = $false }} catch {{}} }}",
                "  try {{ $app.DisplayAlerts = $false }} catch {{}}",
                "  try {{ $app.AutomationSecurity = 3 }} catch {{}}",
                "  try {{ $wb = $app.Workbooks.Open($inPath, 0, $true, 5, '') }} catch {{",
                "    try {{ $wb = $app.Workbooks.Open($inPath, 0, $true) }} catch {{",
                "      try {{ $wb = $app.Workbooks.Open($inPath) }} catch {{ [Console]::Error.WriteLine($_.Exception.Message); exit 4 }}",
                "    }}",
                "  }}",
                "  if(-not $wb){{ exit 4 }}",
                "  try {{ $wb.SaveAs($outPath, 51) }} catch {{",
                "    try {{ $wb.SaveAs([ref]$outPath, [ref]51) }} catch {{ [Console]::Error.WriteLine($_.Exception.Message); exit 5 }}",
                "  }}",
                "}} finally {{",
                "  if($wb){{ try {{ $wb.Close($false) }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($wb) }} catch {{}} }}",
                "  if($app){{",
                "    $rem=0; try {{ $rem=[int]$app.Workbooks.Count }} catch {{ $rem=0 }}",
                "    if($hadOpen -eq 0 -and $rem -eq 0){{ try {{ $app.Quit() }} catch {{}} }}",
                "    try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }} catch {{}}",
                "  }}",
                "}};",
                "if(-not (Test-Path -LiteralPath $outPath) -or (Get-Item -LiteralPath $outPath).Length -eq 0){{ exit 3 }}"
            ),
            prelude = utf8_prelude,
            prog_array = prog_array
        ),
        LegacyKind::Ppt => format!(
            concat!(
                "{prelude}",
                "$inPath=$env:WR_COM_IN; $outPath=$env:WR_COM_OUT;",
                "$app=$null; $pres=$null; $hadOpen=0;",
                "foreach($progId in @({prog_array})){{",
                "  try {{ $app = New-Object -ComObject $progId; break }} catch {{ $app = $null }}",
                "}}",
                "if(-not $app){{ exit 2 }}",
                "try {{",
                "  try {{ $hadOpen = [int]$app.Presentations.Count }} catch {{ $hadOpen = 0 }}",
                "  try {{ $app.DisplayAlerts = 1 }} catch {{}}",
                "  try {{ $app.AutomationSecurity = 3 }} catch {{}}",
                "  try {{ $pres = $app.Presentations.Open($inPath, -1, 0, 0) }} catch {{",
                "    try {{ $pres = $app.Presentations.Open($inPath, -1) }} catch {{",
                "      try {{ $pres = $app.Presentations.Open($inPath) }} catch {{ [Console]::Error.WriteLine($_.Exception.Message); exit 4 }}",
                "    }}",
                "  }}",
                "  if(-not $pres){{ exit 4 }}",
                "  try {{ $pres.SaveAs($outPath, 24) }} catch {{",
                "    try {{ $pres.SaveAs([ref]$outPath, [ref]24) }} catch {{ [Console]::Error.WriteLine($_.Exception.Message); exit 5 }}",
                "  }}",
                "}} finally {{",
                "  if($pres){{ try {{ $pres.Close() }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($pres) }} catch {{}} }}",
                "  if($app){{",
                "    $rem=0; try {{ $rem=[int]$app.Presentations.Count }} catch {{ $rem=0 }}",
                "    if($hadOpen -eq 0 -and $rem -eq 0){{ try {{ $app.Quit() }} catch {{}} }}",
                "    try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }} catch {{}}",
                "  }}",
                "}};",
                "if(-not (Test-Path -LiteralPath $outPath) -or (Get-Item -LiteralPath $outPath).Length -eq 0){{ exit 3 }}"
            ),
            prelude = utf8_prelude,
            prog_array = prog_array
        ),
    }
}

/// Single-instance PowerShell COM batch conversion script (feedback #96a / #96b).
/// Reads a UTF-8 TSV manifest (`WR_COM_MANIFEST`, lines of `<inPath>\t<outPath>`), launches one
/// Office/WPS COM instance, converts every pair read-only, emits `OK\t<idx>` or `ERR\t<idx>\t<msg>`,
/// and quits the COM application once at the end.
pub fn build_windows_batch_com_script(kind: LegacyKind, prog_ids: &[&str]) -> String {
    let prog_array = prog_ids
        .iter()
        .map(|p| format!("'{p}'"))
        .collect::<Vec<_>>()
        .join(",");
    let utf8_prelude = concat!(
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);",
        "$ErrorActionPreference = 'Stop';"
    );
    match kind {
        LegacyKind::Doc => format!(
            concat!(
                "{prelude}",
                "$manifest=$env:WR_COM_MANIFEST;",
                "$lines=Get-Content -LiteralPath $manifest -Encoding UTF8;",
                "$app=$null; $hadOpen=0;",
                "foreach($progId in @({prog_array})){{ try {{ $app = New-Object -ComObject $progId; break }} catch {{ $app = $null }} }}",
                "if(-not $app){{ exit 2 }}",
                "try {{",
                "  try {{ $hadOpen = [int]$app.Documents.Count }} catch {{ $hadOpen = 0 }}",
                "  if($hadOpen -eq 0){{ try {{ $app.Visible = $false }} catch {{}} }}",
                "  try {{ $app.DisplayAlerts = 0 }} catch {{}}",
                "  try {{ $app.AutomationSecurity = 3 }} catch {{}}",
                "  for($i=0; $i -lt $lines.Count; $i++){{",
                "    $parts=$lines[$i] -split \"`t\"; if($parts.Count -lt 2){{ continue }}",
                "    $inPath=$parts[0]; $outPath=$parts[1]; $doc=$null;",
                "    try {{",
                "      try {{ $doc = $app.Documents.Open($inPath, $false, $true, $false, '', '', $false, '', '', 0, 0, $false) }} catch {{ $doc = $app.Documents.Open($inPath, $false, $true) }}",
                "      if(-not $doc){{ [Console]::Out.WriteLine(\"ERR`t$i`tOPEN_FAILED\"); continue }}",
                "      try {{ $doc.SaveAs2([ref]$outPath, [ref]16) }} catch {{ $doc.SaveAs([ref]$outPath, [ref]16) }}",
                "      [Console]::Out.WriteLine(\"OK`t$i\");",
                "    }} catch {{",
                "      [Console]::Out.WriteLine(\"ERR`t$i`t\" + $_.Exception.Message);",
                "    }} finally {{",
                "      if($doc){{ try {{ $doc.Close($false) }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($doc) }} catch {{}} }}",
                "    }}",
                "  }}",
                "}} finally {{",
                "  if($app){{ $rem=0; try {{ $rem=[int]$app.Documents.Count }} catch {{ $rem=0 }}; if($hadOpen -eq 0 -and $rem -eq 0){{ try {{ $app.Quit($false) }} catch {{}} }}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }} catch {{}} }}",
                "}}"
            ),
            prelude = utf8_prelude,
            prog_array = prog_array
        ),
        LegacyKind::Xls => format!(
            concat!(
                "{prelude}",
                "$manifest=$env:WR_COM_MANIFEST;",
                "$lines=Get-Content -LiteralPath $manifest -Encoding UTF8;",
                "$app=$null; $hadOpen=0;",
                "foreach($progId in @({prog_array})){{ try {{ $app = New-Object -ComObject $progId; break }} catch {{ $app = $null }} }}",
                "if(-not $app){{ exit 2 }}",
                "try {{",
                "  try {{ $hadOpen = [int]$app.Workbooks.Count }} catch {{ $hadOpen = 0 }}",
                "  if($hadOpen -eq 0){{ try {{ $app.Visible = $false }} catch {{}} }}",
                "  try {{ $app.DisplayAlerts = $false }} catch {{}}",
                "  try {{ $app.AutomationSecurity = 3 }} catch {{}}",
                "  for($i=0; $i -lt $lines.Count; $i++){{",
                "    $parts=$lines[$i] -split \"`t\"; if($parts.Count -lt 2){{ continue }}",
                "    $inPath=$parts[0]; $outPath=$parts[1]; $wb=$null;",
                "    try {{",
                "      try {{ $wb = $app.Workbooks.Open($inPath, 0, $true, 5, '') }} catch {{ try {{ $wb = $app.Workbooks.Open($inPath, 0, $true) }} catch {{ $wb = $app.Workbooks.Open($inPath) }} }}",
                "      if(-not $wb){{ [Console]::Out.WriteLine(\"ERR`t$i`tOPEN_FAILED\"); continue }}",
                "      try {{ $wb.SaveAs($outPath, 51) }} catch {{ $wb.SaveAs([ref]$outPath, [ref]51) }}",
                "      [Console]::Out.WriteLine(\"OK`t$i\");",
                "    }} catch {{",
                "      [Console]::Out.WriteLine(\"ERR`t$i`t\" + $_.Exception.Message);",
                "    }} finally {{",
                "      if($wb){{ try {{ $wb.Close($false) }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($wb) }} catch {{}} }}",
                "    }}",
                "  }}",
                "}} finally {{",
                "  if($app){{ $rem=0; try {{ $rem=[int]$app.Workbooks.Count }} catch {{ $rem=0 }}; if($hadOpen -eq 0 -and $rem -eq 0){{ try {{ $app.Quit() }} catch {{}} }}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }} catch {{}} }}",
                "}}"
            ),
            prelude = utf8_prelude,
            prog_array = prog_array
        ),
        LegacyKind::Ppt => format!(
            concat!(
                "{prelude}",
                "$manifest=$env:WR_COM_MANIFEST;",
                "$lines=Get-Content -LiteralPath $manifest -Encoding UTF8;",
                "$app=$null; $hadOpen=0;",
                "foreach($progId in @({prog_array})){{ try {{ $app = New-Object -ComObject $progId; break }} catch {{ $app = $null }} }}",
                "if(-not $app){{ exit 2 }}",
                "try {{",
                "  try {{ $hadOpen = [int]$app.Presentations.Count }} catch {{ $hadOpen = 0 }}",
                "  try {{ $app.DisplayAlerts = 1 }} catch {{}}",
                "  try {{ $app.AutomationSecurity = 3 }} catch {{}}",
                "  for($i=0; $i -lt $lines.Count; $i++){{",
                "    $parts=$lines[$i] -split \"`t\"; if($parts.Count -lt 2){{ continue }}",
                "    $inPath=$parts[0]; $outPath=$parts[1]; $pres=$null;",
                "    try {{",
                "      try {{ $pres = $app.Presentations.Open($inPath, -1, 0, 0) }} catch {{ try {{ $pres = $app.Presentations.Open($inPath, -1) }} catch {{ $pres = $app.Presentations.Open($inPath) }} }}",
                "      if(-not $pres){{ [Console]::Out.WriteLine(\"ERR`t$i`tOPEN_FAILED\"); continue }}",
                "      try {{ $pres.SaveAs($outPath, 24) }} catch {{ $pres.SaveAs([ref]$outPath, [ref]24) }}",
                "      [Console]::Out.WriteLine(\"OK`t$i\");",
                "    }} catch {{",
                "      [Console]::Out.WriteLine(\"ERR`t$i`t\" + $_.Exception.Message);",
                "    }} finally {{",
                "      if($pres){{ try {{ $pres.Close() }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($pres) }} catch {{}} }}",
                "    }}",
                "  }}",
                "}} finally {{",
                "  if($app){{ $rem=0; try {{ $rem=[int]$app.Presentations.Count }} catch {{ $rem=0 }}; if($hadOpen -eq 0 -and $rem -eq 0){{ try {{ $app.Quit() }} catch {{}} }}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }} catch {{}} }}",
                "}}"
            ),
            prelude = utf8_prelude,
            prog_array = prog_array
        ),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyConverterCapability {
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_label: Option<String>,
    #[serde(default)]
    pub engines: Vec<String>,
}

/// Fast (<5ms) probe of locally available high-fidelity legacy converters without spawning
/// external processes. Used to honestly enable or disable Option 3 in `LegacyImportSheet`.
pub fn probe_legacy_converters() -> LegacyConverterCapability {
    let mut engines: Vec<String> = Vec::new();
    let mut labels: Vec<&'static str> = Vec::new();

    if find_soffice().is_some() {
        engines.push("libreoffice".into());
        labels.push("LibreOffice");
    }

    #[cfg(target_os = "windows")]
    {
        let office_ok = [LegacyKind::Doc, LegacyKind::Xls, LegacyKind::Ppt].iter().any(|&k| {
            !is_engine_circuit_open("ms_office_com", k) && {
                let (x64, x86) = probe_com_prog_ids_registry(windows_com_prog_ids(k, false));
                x64 || x86
            }
        });
        if office_ok {
            engines.push("ms_office_com".into());
            labels.push("Office");
        }
        let wps_ok = [LegacyKind::Doc, LegacyKind::Xls, LegacyKind::Ppt].iter().any(|&k| {
            !is_engine_circuit_open("wps_com", k) && {
                let (x64, x86) = probe_com_prog_ids_registry(windows_com_prog_ids(k, true));
                x64 || x86
            }
        });
        if wps_ok {
            engines.push("wps_com".into());
            labels.push("WPS");
        }
    }

    let engine_label = if labels.is_empty() {
        None
    } else {
        Some(labels.join(" / "))
    };
    LegacyConverterCapability {
        available: !engines.is_empty(),
        engine_label,
        engines,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyConvertProgress {
    pub current: usize,
    pub total: usize,
    pub file_name: String,
    pub done: bool,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct BatchConvertOptions {
    pub save_copies_to_source_subfolder: bool,
    pub allow_builtin_fallback: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchConvertFailure {
    pub source_path: String,
    pub file_name: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchLegacyConvertResult {
    pub loaded_files: Vec<crate::formats::LoadedFile>,
    pub failed_files: Vec<BatchConvertFailure>,
    pub saved_copy_paths: Vec<String>,
    pub cancelled: bool,
}

fn unique_copy_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    for n in 2..=9999 {
        let cand = dir.join(format!("{stem} ({n}).{ext}"));
        if !cand.exists() {
            return cand;
        }
    }
    dir.join(format!(
        "{stem}_{}.{ext}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ))
}

fn persistent_converted_batch_dir() -> Result<PathBuf, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dir = std::env::temp_dir()
        .join("wuming-redaction-converted")
        .join(format!("batch-{}-{stamp}", std::process::id()));
    fs::create_dir_all(&dir).map_err(|e| format!("创建副本目录失败: {e}"))?;
    Ok(dir)
}

#[cfg(target_os = "windows")]
fn run_windows_batch_com_group(
    kind: LegacyKind,
    items: &[(usize, PathBuf, PathBuf)],
    engine_name: &str,
    prog_ids: &[&str],
) -> Result<Vec<bool>, String> {
    if is_engine_circuit_open(engine_name, kind) {
        return Err("CIRCUIT_OPEN".into());
    }
    let (has_x64, has_x86) = probe_com_prog_ids_registry(prog_ids);
    if !has_x64 && !has_x86 {
        record_engine_failure(engine_name, kind);
        return Err("COM_NOT_REGISTERED".into());
    }
    let stage = tempfile::Builder::new()
        .prefix("wuming-batch-com-")
        .tempdir()
        .map_err(|e| format!("创建批量转换目录失败: {e}"))?;
    let mut manifest_lines = Vec::with_capacity(items.len());
    let mut staged_outputs = Vec::with_capacity(items.len());
    for (idx, (_, src, dst)) in items.iter().enumerate() {
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .filter(|e| LegacyKind::from_ext(e.as_str()) == Some(kind))
            .unwrap_or_else(|| kind.ext().to_string());
        let tmp_in = stage.path().join(format!("in_{idx}.{ext}"));
        let tmp_out = stage.path().join(format!("out_{idx}.{}", kind.target_ext()));
        fs::copy(src, &tmp_in).map_err(|e| format!("复制待转换文件失败: {e}"))?;
        manifest_lines.push(format!("{}\t{}", tmp_in.display(), tmp_out.display()));
        staged_outputs.push((tmp_out, dst.clone()));
    }
    let manifest_path = stage.path().join("manifest.tsv");
    fs::write(&manifest_path, manifest_lines.join("\r\n"))
        .map_err(|e| format!("写入转换清单失败: {e}"))?;

    let script = build_windows_batch_com_script(kind, prog_ids);
    let encoded = encode_powershell_utf16le_base64(&script);
    let ps_exe = if has_x64 {
        PathBuf::from("powershell.exe")
    } else {
        syswow64_powershell_path().unwrap_or_else(|| PathBuf::from("powershell.exe"))
    };

    let mut cmd = Command::new(&ps_exe);
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        &encoded,
    ])
    .env("WR_COM_MANIFEST", &manifest_path);

    let batch_timeout = Duration::from_secs((20 + (items.len() as u64) * 15).min(300));
    if let Err((code, stderr)) = run_with_timeout_limit(cmd, batch_timeout) {
        let err_code = classify_com_error(code, &stderr);
        if matches!(err_code, "COM_NOT_REGISTERED" | "COM_TYPE_LIB_ERROR" | "COM_TIMEOUT") {
            record_engine_failure(engine_name, kind);
        }
        return Err(format!("批量转换失败 ({err_code}): {stderr}"));
    }

    let mut ok_flags = vec![false; items.len()];
    for (i, (tmp_out, final_dst)) in staged_outputs.into_iter().enumerate() {
        if tmp_out.is_file() && fs::metadata(&tmp_out).map(|m| m.len() > 0).unwrap_or(false) {
            if let Some(parent) = final_dst.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if fs::copy(&tmp_out, &final_dst).is_ok() {
                ok_flags[i] = true;
            }
        }
    }
    if ok_flags.iter().all(|&b| !b) {
        record_engine_failure(engine_name, kind);
        return Err("未能生成新格式副本".into());
    }
    Ok(ok_flags)
}

/// Converts a batch of legacy files into modern `.docx`/`.xlsx`/`.pptx` copies without ever
/// modifying the original files, then loads the converted copies ready for immediate import.
pub fn batch_convert_legacy_copies<F>(
    paths: &[PathBuf],
    opts: BatchConvertOptions,
    cancel_flag: Arc<AtomicBool>,
    mut on_progress: F,
) -> BatchLegacyConvertResult
where
    F: FnMut(LegacyConvertProgress),
{
    let total = paths.len();
    let mut loaded_files = Vec::new();
    let mut failed_files = Vec::new();
    let mut saved_copy_paths = Vec::new();

    if total == 0 {
        return BatchLegacyConvertResult {
            loaded_files,
            failed_files,
            saved_copy_paths,
            cancelled: false,
        };
    }

    if cancel_flag.load(Ordering::Relaxed) {
        return BatchLegacyConvertResult {
            loaded_files,
            failed_files,
            saved_copy_paths,
            cancelled: true,
        };
    }

    let temp_batch_dir = if opts.save_copies_to_source_subfolder {
        None
    } else {
        match persistent_converted_batch_dir() {
            Ok(d) => Some(d),
            Err(e) => {
                for p in paths {
                    failed_files.push(BatchConvertFailure {
                        source_path: p.to_string_lossy().into_owned(),
                        file_name: p
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("未命名文档")
                            .to_string(),
                        reason: e.clone(),
                    });
                }
                return BatchLegacyConvertResult {
                    loaded_files,
                    failed_files,
                    saved_copy_paths,
                    cancelled: false,
                };
            }
        }
    };

    // Prepare destination copy path per input file (never touching originals).
    let mut destinations: Vec<Option<(LegacyKind, PathBuf)>> = Vec::with_capacity(total);
    for p in paths {
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let Some(kind) = LegacyKind::from_ext(&ext) else {
            destinations.push(None);
            continue;
        };
        let stem = p
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("已转换文档");
        let dst_dir = if opts.save_copies_to_source_subfolder {
            let sub = p
                .parent()
                .unwrap_or_else(|| Path::new("."))
                .join("已转新格式");
            if let Err(e) = fs::create_dir_all(&sub) {
                failed_files.push(BatchConvertFailure {
                    source_path: p.to_string_lossy().into_owned(),
                    file_name: p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("未命名文档")
                        .to_string(),
                    reason: format!("创建副本文件夹失败: {e}"),
                });
                destinations.push(None);
                continue;
            }
            sub
        } else {
            temp_batch_dir.clone().unwrap()
        };
        let dst = unique_copy_path(&dst_dir, stem, kind.target_ext());
        destinations.push(Some((kind, dst)));
    }

    // On Windows, group by LegacyKind and attempt single-instance COM batch conversion first
    // when LibreOffice is not installed (or as a fallback).
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut preconverted = vec![false; total];
    #[cfg(target_os = "windows")]
    if find_soffice().is_none() {
        for kind in [LegacyKind::Doc, LegacyKind::Xls, LegacyKind::Ppt] {
            if cancel_flag.load(Ordering::Relaxed) {
                return BatchLegacyConvertResult {
                    loaded_files,
                    failed_files,
                    saved_copy_paths,
                    cancelled: true,
                };
            }
            let group: Vec<(usize, PathBuf, PathBuf)> = paths
                .iter()
                .enumerate()
                .filter_map(|(i, p)| {
                    destinations[i]
                        .as_ref()
                        .filter(|(k, _)| *k == kind)
                        .map(|(_, dst)| (i, p.clone(), dst.clone()))
                })
                .collect();
            if group.is_empty() {
                continue;
            }
            on_progress(LegacyConvertProgress {
                current: 1,
                total,
                file_name: group[0]
                    .1
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("老版文件")
                    .to_string(),
                done: false,
            });
            let mut flags = run_windows_batch_com_group(
                kind,
                &group,
                "ms_office_com",
                windows_com_prog_ids(kind, false),
            );
            if flags.is_err() {
                flags = run_windows_batch_com_group(
                    kind,
                    &group,
                    "wps_com",
                    windows_com_prog_ids(kind, true),
                );
            }
            if let Ok(ok_list) = flags {
                for ((orig_idx, _, _), ok) in group.iter().zip(ok_list.into_iter()) {
                    if ok {
                        preconverted[*orig_idx] = true;
                    }
                }
            }
        }
    }

    for (idx, src) in paths.iter().enumerate() {
        if cancel_flag.load(Ordering::Relaxed) {
            return BatchLegacyConvertResult {
                loaded_files,
                failed_files,
                saved_copy_paths,
                cancelled: true,
            };
        }
        let file_name = src
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("未命名文档")
            .to_string();
        on_progress(LegacyConvertProgress {
            current: idx + 1,
            total,
            file_name: file_name.clone(),
            done: false,
        });

        let Some((kind, dst)) = destinations[idx].clone() else {
            continue;
        };

        let mut converted_ok = preconverted[idx];
        let mut last_err = String::new();

        if !converted_ok {
            // Check if file is already modern OOXML with old extension
            let mut magic = Vec::new();
            let is_zip = File::open(src)
                .and_then(|f| f.take(4).read_to_end(&mut magic))
                .is_ok()
                && magic.starts_with(&ZIP_MAGIC);
            if is_zip {
                match fs::copy(src, &dst) {
                    Ok(_) => converted_ok = true,
                    Err(e) => last_err = format!("复制文件失败: {e}"),
                }
            }
        }

        if !converted_ok && find_soffice().is_some() {
            match convert_with(src, kind, Converter::LibreOffice) {
                Ok(tmp) => match fs::copy(&tmp.path, &dst) {
                    Ok(_) => converted_ok = true,
                    Err(e) => last_err = format!("保存新格式副本失败: {e}"),
                },
                Err(e) => last_err = e,
            }
        }

        if !converted_ok && opts.allow_builtin_fallback {
            match convert_with(src, kind, Converter::BuiltIn) {
                Ok(tmp) => match fs::copy(&tmp.path, &dst) {
                    Ok(_) => converted_ok = true,
                    Err(e) => last_err = format!("保存新格式副本失败: {e}"),
                },
                Err(e) => last_err = e,
            }
        }

        if !converted_ok {
            failed_files.push(BatchConvertFailure {
                source_path: src.to_string_lossy().into_owned(),
                file_name,
                reason: if last_err.is_empty() {
                    "本机暂不支持自动转格式，请先用 WPS / Office 手动另存为新格式。".into()
                } else {
                    last_err
                },
            });
            continue;
        }

        match crate::formats::load_document(&dst) {
            Ok(loaded) => {
                saved_copy_paths.push(dst.to_string_lossy().into_owned());
                loaded_files.push(loaded);
            }
            Err(e) => {
                failed_files.push(BatchConvertFailure {
                    source_path: src.to_string_lossy().into_owned(),
                    file_name,
                    reason: format!("读取已转换副本失败: {e}"),
                });
            }
        }
    }

    on_progress(LegacyConvertProgress {
        current: total,
        total,
        file_name: String::new(),
        done: true,
    });

    BatchLegacyConvertResult {
        loaded_files,
        failed_files,
        saved_copy_paths,
        cancelled: false,
    }
}

#[cfg(target_os = "windows")]
fn probe_com_prog_ids_registry(prog_ids: &[&str]) -> (bool, bool) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hkey: isize,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut isize,
        ) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
    }

    const HKEY_CLASSES_ROOT: isize = -2147483648; // 0x80000000
    const KEY_READ: u32 = 0x20019;
    const KEY_WOW64_64KEY: u32 = 0x0100;
    const KEY_WOW64_32KEY: u32 = 0x0200;

    let mut has_x64 = false;
    let mut has_x86 = false;
    for prog_id in prog_ids {
        let wide: Vec<u16> = OsStr::new(prog_id)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut h64: isize = 0;
        if unsafe { RegOpenKeyExW(HKEY_CLASSES_ROOT, wide.as_ptr(), 0, KEY_READ | KEY_WOW64_64KEY, &mut h64) } == 0 {
            unsafe { RegCloseKey(h64) };
            has_x64 = true;
        }
        let mut h32: isize = 0;
        if unsafe { RegOpenKeyExW(HKEY_CLASSES_ROOT, wide.as_ptr(), 0, KEY_READ | KEY_WOW64_32KEY, &mut h32) } == 0 {
            unsafe { RegCloseKey(h32) };
            has_x86 = true;
        }
    }
    (has_x64, has_x86)
}

#[cfg(target_os = "windows")]
fn run_powershell_com(
    ps_exe: &Path,
    encoded_script: &str,
    tmp_in: &Path,
    out_path: &Path,
) -> Result<(), (Option<i32>, String)> {
    let mut cmd = Command::new(ps_exe);
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encoded_script,
    ])
    .env("WR_COM_IN", tmp_in)
    .env("WR_COM_OUT", out_path);
    run_with_timeout_limit(cmd, COM_CONVERT_TIMEOUT)
}

#[cfg(target_os = "windows")]
fn syswow64_powershell_path() -> Option<PathBuf> {
    let sys_root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let p = PathBuf::from(sys_root).join(r"SysWOW64\WindowsPowerShell\v1.0\powershell.exe");
    p.is_file().then_some(p)
}

#[cfg(target_os = "windows")]
fn convert_with_windows_com(
    src: &Path,
    kind: LegacyKind,
    dir: &Path,
    out_path: &Path,
    engine_name: &str,
    prog_ids: &[&str],
    attempts: &mut Vec<ConversionAttempt>,
) -> Result<(), String> {
    if is_engine_circuit_open(engine_name, kind) {
        attempts.push(ConversionAttempt {
            engine: engine_name.into(),
            arch: None,
            status: "skipped".into(),
            code: Some("CIRCUIT_OPEN".into()),
        });
        return Err("已跳过本会话不可用组件 (CIRCUIT_OPEN)".into());
    }
    let (has_x64, has_x86) = probe_com_prog_ids_registry(prog_ids);
    if !has_x64 && !has_x86 {
        record_engine_failure(engine_name, kind);
        attempts.push(ConversionAttempt {
            engine: engine_name.into(),
            arch: Some("x64".into()),
            status: "skipped".into(),
            code: Some("COM_NOT_REGISTERED".into()),
        });
        return Err("未检测到本机 COM 转换组件 (COM_NOT_REGISTERED)".into());
    }

    // Copy to a temporary ASCII-named file first while preserving original `.et`/`.wps`/`.dps`
    // extension so WPS/Office handles the format cleanly without file-in-use lock prompts.
    let tmp_in = dir.join(com_temp_input_filename(src, kind));
    fs::copy(src, &tmp_in).map_err(|e| format!("复制待转换文件失败: {e}"))?;
    let script = build_windows_com_script(kind, prog_ids);
    let encoded = encode_powershell_utf16le_base64(&script);

    // 1. Primary 64-bit PowerShell when registered in 64-bit view (or when 32-bit host is absent).
    let wow64_ps = syswow64_powershell_path();
    let mut should_try_wow64 = !has_x64 && has_x86;

    if has_x64 || wow64_ps.is_none() {
        match run_powershell_com(Path::new("powershell.exe"), &encoded, &tmp_in, out_path) {
            Ok(()) => {
                attempts.push(ConversionAttempt {
                    engine: engine_name.into(),
                    arch: Some("x64".into()),
                    status: "ok".into(),
                    code: None,
                });
                return Ok(());
            }
            Err((code, stderr)) => {
                let err_code = classify_com_error(code, &stderr);
                attempts.push(ConversionAttempt {
                    engine: engine_name.into(),
                    arch: Some("x64".into()),
                    status: "failed".into(),
                    code: Some(err_code.into()),
                });
                if should_retry_wow64_powershell(code, &stderr) && wow64_ps.is_some() {
                    should_try_wow64 = true;
                } else {
                    if matches!(err_code, "COM_NOT_REGISTERED" | "COM_TYPE_LIB_ERROR" | "COM_TIMEOUT") {
                        record_engine_failure(engine_name, kind);
                    }
                    return Err(format!("文件转换失败 ({err_code}): {stderr}"));
                }
            }
        }
    }

    // 2. 32-bit WOW64 PowerShell retry for 32-bit WPS / Office COM servers.
    if should_try_wow64 {
        if let Some(ps32) = wow64_ps {
            match run_powershell_com(&ps32, &encoded, &tmp_in, out_path) {
                Ok(()) => {
                    attempts.push(ConversionAttempt {
                        engine: engine_name.into(),
                        arch: Some("x86_wow64".into()),
                        status: "ok".into(),
                        code: None,
                    });
                    return Ok(());
                }
                Err((code, stderr)) => {
                    let err_code = classify_com_error(code, &stderr);
                    let reported_code = if err_code == "COM_NOT_REGISTERED" {
                        "WOW64_RETRY_FAILED"
                    } else {
                        err_code
                    };
                    if matches!(
                        reported_code,
                        "WOW64_RETRY_FAILED" | "COM_NOT_REGISTERED" | "COM_TYPE_LIB_ERROR" | "COM_TIMEOUT"
                    ) {
                        record_engine_failure(engine_name, kind);
                    }
                    attempts.push(ConversionAttempt {
                        engine: engine_name.into(),
                        arch: Some("x86_wow64".into()),
                        status: "failed".into(),
                        code: Some(reported_code.into()),
                    });
                    return Err(format!("文件转换失败 ({reported_code}): {stderr}"));
                }
            }
        }
    }

    record_engine_failure(engine_name, kind);
    Err("文件转换失败 (COM_NOT_REGISTERED)".into())
}

fn run_with_timeout_raw(cmd: Command) -> Result<(), (Option<i32>, String)> {
    run_with_timeout_limit(cmd, CONVERT_TIMEOUT)
}

fn run_with_timeout_limit(mut cmd: Command, limit: Duration) -> Result<(), (Option<i32>, String)> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| (None, format!("启动文件转换失败: {e}")))?;
    let stderr_handle = child.stderr.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.by_ref().take(4096).read_to_end(&mut buf);
            String::from_utf8_lossy(&buf).trim().to_string()
        })
    });
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => {
                if let Some(h) = stderr_handle {
                    let _ = h.join();
                }
                return Ok(());
            }
            Ok(Some(status)) => {
                let stderr_msg = stderr_handle
                    .and_then(|h| h.join().ok())
                    .unwrap_or_default();
                let snippet: String = stderr_msg.chars().take(240).collect();
                return Err((status.code(), snippet));
            }
            Ok(None) if started.elapsed() < limit => {
                std::thread::sleep(Duration::from_millis(30));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(h) = stderr_handle {
                    let _ = h.join();
                }
                return Err((None, "文件转换超时，请用 Office / WPS 另存为新格式后导入。".into()));
            }
        }
    }
}

fn run_with_timeout(cmd: Command) -> Result<(), String> {
    run_with_timeout_raw(cmd).map_err(|(code, snippet)| {
        if snippet.contains("超时") {
            snippet
        } else if snippet.is_empty() {
            format!("文件转换失败 (exit={code:?})")
        } else {
            format!("文件转换失败 (exit={code:?}): {snippet}")
        }
    })
}

const XML_HEAD: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
const REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

fn content_types(parts: &[(&str, &str)]) -> String {
    let overrides: String = parts
        .iter()
        .map(|(name, kind)| {
            format!(r#"<Override PartName="{name}" ContentType="application/vnd.openxmlformats-officedocument.{kind}+xml"/>"#)
        })
        .collect();
    format!(
        r#"{XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>{overrides}</Types>"#
    )
}

fn root_rels(target: &str) -> String {
    format!(
        r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL_NS}/officeDocument" Target="{target}"/></Relationships>"#
    )
}

fn write_package<S: AsRef<str>>(path: &Path, parts: &[(S, String)]) -> Result<(), String> {
    let err = |e: String| format!("生成转换文件失败: {e}");
    let mut zip = ZipWriter::new(File::create(path).map_err(|e| err(e.to_string()))?);
    for (name, content) in parts {
        zip.start_file(name.as_ref(), SimpleFileOptions::default())
            .map_err(|e| err(e.to_string()))?;
        zip.write_all(content.as_bytes())
            .map_err(|e| err(e.to_string()))?;
    }
    zip.finish().map_err(|e| err(e.to_string()))?;
    Ok(())
}

struct XlsSheet {
    name: String,
    /// (row, column), both zero-based, with the cell value.
    cells: Vec<(u32, u32, Data)>,
}

fn read_xls_sheets(path: &Path) -> Result<Vec<XlsSheet>, String> {
    let mut book: Xls<_> = calamine::open_workbook(path).map_err(|e| match e {
        XlsError::Password => "表格设有打开密码，请先在 Excel / WPS 中取消密码后再导入。".into(),
        _ => LegacyKind::Xls.unreadable(),
    })?;
    book.sheet_names()
        .into_iter()
        .map(|name| {
            let range = book
                .worksheet_range(&name)
                .map_err(|_| LegacyKind::Xls.unreadable())?;
            let (row0, col0) = range.start().unwrap_or((0, 0));
            let cells = range
                .used_cells()
                .map(|(r, c, v)| (row0 + r as u32, col0 + c as u32, v.clone()))
                .collect();
            Ok(XlsSheet { name, cells })
        })
        .collect()
}

fn cell_ref(row: u32, mut col: u32) -> String {
    let mut letters = Vec::new();
    loop {
        letters.insert(0, (b'A' + (col % 26) as u8) as char);
        if col < 26 {
            break;
        }
        col = col / 26 - 1;
    }
    format!("{}{}", letters.into_iter().collect::<String>(), row + 1)
}

fn strip_xml10_illegal_chars(s: &str) -> String {
    s.chars()
        .filter(|&c| {
            let code = c as u32;
            matches!(c, '\t' | '\n' | '\r')
                || (0x20..=0xD7FF).contains(&code)
                || (0xE000..=0xFFFD).contains(&code)
                || (0x10000..=0x10FFFF).contains(&code)
        })
        .collect()
}

fn write_plain_xlsx(path: &Path, sheets: &[XlsSheet]) -> Result<(), String> {
    let mut types = vec![("/xl/workbook.xml".to_string(), "spreadsheetml.sheet.main")];
    let (mut list, mut rels) = (String::new(), String::new());
    let mut parts = Vec::new();
    for (i, sheet) in sheets.iter().enumerate() {
        let id = i + 1;
        types.push((
            format!("/xl/worksheets/sheet{id}.xml"),
            "spreadsheetml.worksheet",
        ));
        let clean_name = strip_xml10_illegal_chars(sheet.name.as_str());
        let name = quick_xml::escape::escape(clean_name.as_str());
        list.push_str(&format!(
            r#"<sheet name="{name}" sheetId="{id}" r:id="rId{id}"/>"#
        ));
        rels.push_str(&format!(
            r#"<Relationship Id="rId{id}" Type="{REL_NS}/worksheet" Target="worksheets/sheet{id}.xml"/>"#
        ));
        parts.push((format!("xl/worksheets/sheet{id}.xml"), sheet_xml(sheet)));
    }
    let types: Vec<(&str, &str)> = types.iter().map(|(n, k)| (n.as_str(), *k)).collect();
    parts.push(("[Content_Types].xml".into(), content_types(&types)));
    parts.push(("_rels/.rels".into(), root_rels("xl/workbook.xml")));
    parts.push((
        "xl/workbook.xml".into(),
        format!(
            r#"{XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="{REL_NS}"><sheets>{list}</sheets></workbook>"#
        ),
    ));
    parts.push((
        "xl/_rels/workbook.xml.rels".into(),
        format!(
            r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rels}</Relationships>"#
        ),
    ));
    write_package(path, &parts)
}

fn sheet_xml(sheet: &XlsSheet) -> String {
    let mut data = String::new();
    let mut open_row = None;
    for (row, col, value) in &sheet.cells {
        if open_row != Some(*row) {
            if open_row.is_some() {
                data.push_str("</row>");
            }
            data.push_str(&format!(r#"<row r="{}">"#, row + 1));
            open_row = Some(*row);
        }
        let at = cell_ref(*row, *col);
        match value {
            Data::Empty => {}
            Data::Int(n) => data.push_str(&format!(r#"<c r="{at}"><v>{n}</v></c>"#)),
            Data::Float(n) => data.push_str(&format!(r#"<c r="{at}"><v>{n}</v></c>"#)),
            other => {
                // Styles are not carried over, so dates are written out as readable text.
                let text = match other {
                    Data::DateTime(d) if d.is_datetime() => {
                        let (y, m, day, h, min, s, _) = d.to_ymd_hms_milli();
                        if (h, min, s) == (0, 0, 0) {
                            format!("{y:04}-{m:02}-{day:02}")
                        } else {
                            format!("{y:04}-{m:02}-{day:02} {h:02}:{min:02}:{s:02}")
                        }
                    }
                    _ => other.to_string(),
                };
                let clean_text = strip_xml10_illegal_chars(text.as_str());
                data.push_str(&format!(
                    r#"<c r="{at}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,
                    quick_xml::escape::escape(clean_text.as_str())
                ));
            }
        }
    }
    if open_row.is_some() {
        data.push_str("</row>");
    }
    format!(
        r#"{XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{data}</sheetData></worksheet>"#
    )
}

const PPT_SLIDE_CONTAINER: u16 = 0x03EE;
const PPT_NOTES_CONTAINER: u16 = 0x03F0;
const PPT_TEXT_CHARS_ATOM: u16 = 0x0FA0;
const PPT_TEXT_BYTES_ATOM: u16 = 0x0FA8;

fn clean_ppt_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        match c {
            '\r' | '\u{000B}' => out.push('\n'),
            '\t' | '\n' => out.push(c),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out.trim().to_string()
}

fn collect_ppt_records(
    buf: &[u8],
    in_slide: bool,
    current_slide: &mut Vec<String>,
    slides: &mut Vec<Vec<String>>,
    loose: &mut Vec<String>,
) {
    let mut pos = 0usize;
    while pos + 8 <= buf.len() {
        let ver_inst = u16::from_le_bytes([buf[pos], buf[pos + 1]]);
        let rec_type = u16::from_le_bytes([buf[pos + 2], buf[pos + 3]]);
        let rec_len = u32::from_le_bytes([buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]])
            as usize;
        pos += 8;
        let Some(payload) = buf.get(pos..pos.saturating_add(rec_len)) else {
            break;
        };
        pos += rec_len;

        let is_container = (ver_inst & 0x000F) == 0x000F;
        if rec_type == PPT_SLIDE_CONTAINER || rec_type == PPT_NOTES_CONTAINER {
            let mut group = Vec::new();
            collect_ppt_records(payload, true, &mut group, slides, loose);
            if !group.is_empty() {
                slides.push(group);
            }
        } else if is_container {
            collect_ppt_records(payload, in_slide, current_slide, slides, loose);
        } else if rec_type == PPT_TEXT_CHARS_ATOM {
            let units: Vec<u16> = payload
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            let text = clean_ppt_text(&String::from_utf16_lossy(&units));
            if !text.is_empty() {
                if in_slide {
                    current_slide.push(text);
                } else {
                    loose.push(text);
                }
            }
        } else if rec_type == PPT_TEXT_BYTES_ATOM {
            let (decoded, _, _) = WINDOWS_1252.decode(payload);
            let text = clean_ppt_text(&decoded);
            if !text.is_empty() {
                if in_slide {
                    current_slide.push(text);
                } else {
                    loose.push(text);
                }
            }
        }
    }
}

fn read_ppt_slides(path: &Path) -> Result<Vec<Vec<String>>, String> {
    let mut file = cfb::open(path).map_err(|_| LegacyKind::Ppt.unreadable())?;
    if file.exists("/EncryptedSummary")
        || file.exists("/EncryptionInfo")
        || file.exists("/EncryptedPackage")
    {
        return Err("演示稿设有打开密码，请先在 PowerPoint / WPS 中取消密码后再导入。".into());
    }
    let mut doc = Vec::new();
    file.open_stream("/PowerPoint Document")
        .and_then(|mut s| s.read_to_end(&mut doc))
        .map_err(|_| LegacyKind::Ppt.unreadable())?;

    let mut slides = Vec::new();
    let mut loose = Vec::new();
    let mut current = Vec::new();
    collect_ppt_records(&doc, false, &mut current, &mut slides, &mut loose);
    if !loose.is_empty() {
        slides.push(loose);
    }
    if slides.is_empty() {
        return Err(LegacyKind::Ppt.unreadable());
    }
    Ok(slides)
}

fn write_plain_pptx(path: &Path, slides: &[Vec<String>]) -> Result<(), String> {
    const P_NS: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
    const A_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";

    let mut types = vec![(
        "/ppt/presentation.xml".to_string(),
        "presentationml.presentation.main",
    )];
    let (mut sld_id_list, mut pres_rels) = (String::new(), String::new());
    let mut parts: Vec<(String, String)> = Vec::new();

    for (i, lines) in slides.iter().enumerate() {
        let id = i + 1;
        types.push((format!("/ppt/slides/slide{id}.xml"), "presentationml.slide"));
        sld_id_list.push_str(&format!(
            r#"<p:sldId id="{}" r:id="rId{id}"/>"#,
            256 + i
        ));
        pres_rels.push_str(&format!(
            r#"<Relationship Id="rId{id}" Type="{REL_NS}/slide" Target="slides/slide{id}.xml"/>"#
        ));

        let mut paras = String::new();
        for block in lines {
            for line in block.split('\n') {
                paras.push_str("<a:p><a:r><a:t>");
                paras.push_str(&quick_xml::escape::escape(line));
                paras.push_str("</a:t></a:r></a:p>");
            }
        }
        let slide_xml = format!(
            r#"{XML_HEAD}<p:sld xmlns:a="{A_NS}" xmlns:r="{REL_NS}" xmlns:p="{P_NS}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="TextBox 1"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="8229600" cy="5943600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>{paras}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#
        );
        parts.push((format!("ppt/slides/slide{id}.xml"), slide_xml));
    }

    let type_refs: Vec<(&str, &str)> = types.iter().map(|(n, k)| (n.as_str(), *k)).collect();
    parts.push(("[Content_Types].xml".into(), content_types(&type_refs)));
    parts.push(("_rels/.rels".into(), root_rels("ppt/presentation.xml")));
    parts.push((
        "ppt/presentation.xml".into(),
        format!(
            r#"{XML_HEAD}<p:presentation xmlns:a="{A_NS}" xmlns:r="{REL_NS}" xmlns:p="{P_NS}"><p:sldIdLst>{sld_id_list}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000" type="screen4x3"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>"#
        ),
    ));
    parts.push((
        "ppt/_rels/presentation.xml.rels".into(),
        format!(
            r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{pres_rels}</Relationships>"#
        ),
    ));
    write_package(path, &parts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_fields_cells_and_control_marks() {
        let raw: Vec<u16> = "见\u{13} HYPERLINK \"mailto:a@b.cn\" \u{14}联系人\u{15}\r姓名\u{07}金额\u{07}\u{07}A\u{0B}B\u{01}\r"
            .encode_utf16()
            .collect();
        assert_eq!(
            crate::formats::doc_binary::clean_paragraphs_heuristic(&raw),
            ["见联系人", "姓名\t金额", "A\nB"]
        );
    }

    #[test]
    fn names_cells_past_column_z() {
        let names = [(0, 0), (1, 25), (2, 26), (9, 701), (9, 702)].map(|(r, c)| cell_ref(r, c));
        assert_eq!(names, ["A1", "Z2", "AA3", "ZZ10", "AAA10"]);
    }

    #[test]
    fn reads_binary_ppt_and_dps_via_builtin_converter() {
        let dir = TempDir::new().unwrap();
        let dps_path = dir.path().join("report.dps");

        let text_utf16: Vec<u8> = "汇报人：李四\r星河科技"
            .encode_utf16()
            .flat_map(|u| u.to_le_bytes())
            .collect();
        let mut atom = Vec::new();
        atom.extend_from_slice(&0x0000u16.to_le_bytes());
        atom.extend_from_slice(&PPT_TEXT_CHARS_ATOM.to_le_bytes());
        atom.extend_from_slice(&(text_utf16.len() as u32).to_le_bytes());
        atom.extend_from_slice(&text_utf16);

        let mut slide = Vec::new();
        slide.extend_from_slice(&0x000Fu16.to_le_bytes());
        slide.extend_from_slice(&PPT_SLIDE_CONTAINER.to_le_bytes());
        slide.extend_from_slice(&(atom.len() as u32).to_le_bytes());
        slide.extend_from_slice(&atom);

        let mut comp = cfb::create(&dps_path).unwrap();
        let mut stream = comp.create_stream("/PowerPoint Document").unwrap();
        stream.write_all(&slide).unwrap();
        drop(stream);
        comp.flush().unwrap();

        let converted = convert_with(&dps_path, LegacyKind::Ppt, Converter::BuiltIn).unwrap();
        let text = crate::formats::pptx::read_pptx_text(&converted.path).unwrap();
        assert!(text.contains("汇报人：李四"));
        assert!(text.contains("星河科技"));
    }
}
