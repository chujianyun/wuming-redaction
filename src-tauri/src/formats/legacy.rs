//! Binary office formats: convert `.doc` / `.xls` / `.ppt` (Office 97-2003) and
//! `.wps` / `.et` / `.dps` (WPS Office) to `.docx` / `.xlsx` / `.pptx` locally, then reuse those
//! adapters. WPS stores the same binary structures as Office 97-2003 under its own extensions;
//! newer WPS files may also be plain OOXML packages.
//!
//! Converters keep different amounts of the document (LibreOffice keeps tables, images and headers;
//! the built-in readers keep text and values only). The one used at import is remembered and reused at export,
//! so the exported file never contains text the user did not see in the preview.

use calamine::{Data, Reader, Xls, XlsError};
use encoding_rs::WINDOWS_1252;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tempfile::TempDir;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const CONVERT_TIMEOUT: Duration = Duration::from_secs(60);
const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const ZIP_MAGIC: [u8; 4] = *b"PK\x03\x04";

/// What the file holds, whichever application's extension it carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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
    /// Structured fidelity grade returned to the frontend so UI can display accurate format badges.
    pub fn fidelity(self, kind: LegacyKind) -> &'static str {
        match (self, kind) {
            (Self::AlreadyModern, _) => "exact_xml",
            (Self::LibreOffice, _) => "converted_full",
            #[cfg(target_os = "windows")]
            (Self::MsOfficeCom | Self::WpsCom, _) => "converted_full",
            #[cfg(target_os = "macos")]
            (Self::TextUtil, _) => "degraded_table_only",
            (Self::BuiltIn, LegacyKind::Doc) => "degraded_table_only",
            (Self::BuiltIn, LegacyKind::Xls | LegacyKind::Ppt) => "degraded_table_only",
        }
    }

    /// `old` is the extension of the imported file.
    pub fn warning(self, kind: LegacyKind, old: &str) -> Option<String> {
        let new = kind.target_ext();
        let lost = match (self, kind) {
            (Self::AlreadyModern, _) => return None,
            (Self::LibreOffice, _) => {
                return Some(format!(".{old} 脱敏后将导出为 .{new}（已保留完整表格与排版）。"));
            }
            #[cfg(target_os = "windows")]
            (Self::MsOfficeCom, _) => {
                let app_name = match kind {
                    LegacyKind::Doc => "Word",
                    LegacyKind::Xls => "Excel",
                    LegacyKind::Ppt => "PowerPoint",
                };
                return Some(format!(".{old} 已通过本机 {app_name} 转换，脱敏后将导出为 .{new}（完整保留表格与样式）。"));
            }
            #[cfg(target_os = "windows")]
            (Self::WpsCom, _) => {
                return Some(format!(".{old} 已通过本机 WPS 转换，脱敏后将导出为 .{new}（完整保留表格与样式）。"));
            }
            #[cfg(target_os = "macos")]
            (Self::TextUtil, _) => "表格和图片不保留",
            (Self::BuiltIn, LegacyKind::Doc) => "保留文字与基础表格，复杂样式与图片不保留",
            (Self::BuiltIn, LegacyKind::Xls) => "只保留内容，不含公式和样式",
            (Self::BuiltIn, LegacyKind::Ppt) => "只保留文字",
        };
        Some(format!(
            ".{old} 将导出为 .{new}，{lost}；需要完整排版请先另存为 .{new}。"
        ))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct CacheKey {
    path: PathBuf,
    len: u64,
    mtime_nanos: u128,
}

struct CachedConversion {
    converter: Converter,
    bytes: Vec<u8>,
}

const MAX_CACHED_CONVERSION_BYTES: usize = 16 * 1024 * 1024;
const MAX_CACHED_CONVERSION_ENTRIES: usize = 32;

static USED_CONVERTERS: LazyLock<Mutex<HashMap<PathBuf, Converter>>> =
    LazyLock::new(Default::default);

static CONVERSION_CACHE: LazyLock<Mutex<HashMap<CacheKey, CachedConversion>>> =
    LazyLock::new(Default::default);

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
pub struct ConvertedFile {
    _dir: TempDir,
    pub path: PathBuf,
    pub converter: Converter,
}

pub fn convert_legacy(src: &Path, kind: LegacyKind) -> Result<ConvertedFile, String> {
    let cache_key = file_cache_key(src);
    if let Some(ref key) = cache_key {
        if let Ok(cache) = CONVERSION_CACHE.lock() {
            if let Some(hit) = cache.get(key) {
                let dir = tempfile::Builder::new()
                    .prefix("wuming-redaction-")
                    .tempdir()
                    .map_err(|e| format!("创建临时目录失败: {e}"))?;
                let path = dir.path().join(format!("converted.{}", kind.target_ext()));
                fs::write(&path, &hit.bytes).map_err(|e| format!("写入转换缓存副本失败: {e}"))?;
                return Ok(ConvertedFile {
                    _dir: dir,
                    path,
                    converter: hit.converter,
                });
            }
        }
    }

    let remembered = USED_CONVERTERS.lock().unwrap().get(src).copied();
    let candidates = match remembered {
        Some(converter) => vec![converter],
        None => candidates_for(src, kind)?,
    };

    let mut last_error = String::new();
    for converter in candidates {
        match convert_with(src, kind, converter) {
            Ok(converted) => {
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

fn candidates_for(src: &Path, kind: LegacyKind) -> Result<Vec<Converter>, String> {
    let mut magic = Vec::new();
    File::open(src)
        .and_then(|f| f.take(8).read_to_end(&mut magic))
        .map_err(|e| format!("读取文件失败: {e}"))?;
    if magic.starts_with(&ZIP_MAGIC) {
        return Ok(vec![Converter::AlreadyModern]);
    }
    if kind == LegacyKind::Doc && magic == CFB_MAGIC {
        if let Ok(mut f) = File::open(src) {
            if let Ok(comp) = cfb::CompoundFile::open(&mut f) {
                if comp.exists("EncryptionInfo") || comp.exists("EncryptedPackage") {
                    return Err("文档设有打开密码，请先在 Word / WPS 中取消密码后再导入。".into());
                }
            }
        }
        if WordBinary::open(src).is_ok_and(|wb| wb.encrypted()) {
            return Err("文档设有打开密码，请先在 Word / WPS 中取消密码后再导入。".into());
        }
    }
    let mut list = Vec::new();
    if find_soffice().is_some() {
        list.push(Converter::LibreOffice);
    }
    #[cfg(target_os = "windows")]
    {
        list.push(Converter::MsOfficeCom);
        list.push(Converter::WpsCom);
    }
    #[cfg(target_os = "macos")]
    if kind == LegacyKind::Doc {
        list.push(Converter::TextUtil);
    }
    list.push(Converter::BuiltIn);
    Ok(list)
}

pub fn convert_with(
    src: &Path,
    kind: LegacyKind,
    converter: Converter,
) -> Result<ConvertedFile, String> {
    let dir = tempfile::Builder::new()
        .prefix("wuming-redaction-")
        .tempdir()
        .map_err(|e| format!("创建临时目录失败: {e}"))?;
    let path = dir.path().join(format!("converted.{}", kind.target_ext()));
    match converter {
        Converter::AlreadyModern => {
            fs::copy(src, &path).map_err(|e| format!("读取文件失败: {e}"))?;
        }
        Converter::LibreOffice => convert_with_libreoffice(src, kind, dir.path())?,
        #[cfg(target_os = "windows")]
        Converter::MsOfficeCom => {
            convert_with_windows_com(src, kind, dir.path(), &path, windows_com_prog_ids(kind, false))?
        }
        #[cfg(target_os = "windows")]
        Converter::WpsCom => {
            convert_with_windows_com(src, kind, dir.path(), &path, windows_com_prog_ids(kind, true))?
        }
        #[cfg(target_os = "macos")]
        Converter::TextUtil => {
            let mut cmd = Command::new("/usr/bin/textutil");
            cmd.args(["-noload", "-convert", "docx", "-output"])
                .arg(&path)
                .arg(src);
            run_with_timeout(cmd)?;
        }
        Converter::BuiltIn => match kind {
            LegacyKind::Doc => write_structured_docx(&path, &WordBinary::open(src)?.blocks()?)?,
            LegacyKind::Xls => write_plain_xlsx(&path, &read_xls_sheets(src)?)?,
            LegacyKind::Ppt => write_plain_pptx(&path, &read_ppt_slides(src)?)?,
        },
    }
    if !path.is_file() {
        return Err(kind.unreadable());
    }
    Ok(ConvertedFile {
        _dir: dir,
        path,
        converter,
    })
}

fn find_soffice() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let candidates = [
        Some(PathBuf::from("/Applications")),
        dirs::home_dir().map(|h| h.join("Applications")),
    ]
    .into_iter()
    .flatten()
    .map(|d| d.join("LibreOffice.app/Contents/MacOS/soffice"));

    #[cfg(target_os = "windows")]
    let candidates = ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|d| PathBuf::from(d).join("LibreOffice/program/soffice.com"));

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let candidates = [PathBuf::from("/usr/bin/soffice")].into_iter();

    let mut candidates = candidates;
    candidates.find(|p| p.is_file())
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
    run_with_timeout(cmd)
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

/// Builds the headless PowerShell COM conversion script for Windows Office / WPS.
/// Kept platform-independent (no `#[cfg]`) so macOS/Linux unit tests always validate it against
/// PowerShell read-only automatic variables (such as `$PID`) and save/cleanup contracts.
pub fn build_windows_com_script(kind: LegacyKind, prog_ids: &[&str]) -> String {
    let prog_array = prog_ids
        .iter()
        .map(|p| format!("'{p}'"))
        .collect::<Vec<_>>()
        .join(",");
    match kind {
        LegacyKind::Doc => format!(
            concat!(
                "$ErrorActionPreference='Stop';",
                "$inPath=$env:WR_COM_IN; $outPath=$env:WR_COM_OUT;",
                "$app=$null; $doc=$null;",
                "foreach($progId in @({prog_array})){{",
                "  try {{ $app = New-Object -ComObject $progId; break }} catch {{ $app = $null }}",
                "}}",
                "if(-not $app){{ exit 2 }}",
                "try {{",
                "  try {{ $app.Visible = $false }} catch {{}}",
                "  try {{ $app.DisplayAlerts = 0 }} catch {{}}",
                "  try {{ $app.AutomationSecurity = 3 }} catch {{}}",
                "  $doc = $app.Documents.Open($inPath, $false, $true, $false, '');",
                "  try {{ $doc.SaveAs2($outPath, 12) }} catch {{",
                "    try {{ $doc.SaveAs($outPath, 12) }} catch {{",
                "      try {{ $doc.SaveAs2([ref]$outPath, [ref]12) }} catch {{ $doc.SaveAs([ref]$outPath, [ref]12) }}",
                "    }}",
                "  }}",
                "}} finally {{",
                "  if($doc){{ try {{ $doc.Close(0) }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($doc) }} catch {{}} }}",
                "  if($app){{ try {{ $app.Quit(0) }} catch {{ try {{ $app.Quit() }} catch {{}} }}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }} catch {{}} }}",
                "}};",
                "if(-not (Test-Path -LiteralPath $outPath) -or (Get-Item -LiteralPath $outPath).Length -eq 0){{ exit 3 }}"
            ),
            prog_array = prog_array
        ),
        LegacyKind::Xls => format!(
            concat!(
                "$ErrorActionPreference='Stop';",
                "$inPath=$env:WR_COM_IN; $outPath=$env:WR_COM_OUT;",
                "$app=$null; $wb=$null;",
                "foreach($progId in @({prog_array})){{",
                "  try {{ $app = New-Object -ComObject $progId; break }} catch {{ $app = $null }}",
                "}}",
                "if(-not $app){{ exit 2 }}",
                "try {{",
                "  try {{ $app.Visible = $false }} catch {{}}",
                "  try {{ $app.DisplayAlerts = $false }} catch {{}}",
                "  try {{ $app.AutomationSecurity = 3 }} catch {{}}",
                "  $wb = $app.Workbooks.Open($inPath, 0, $true, 5, '');",
                "  try {{ $wb.SaveAs($outPath, 51) }} catch {{ $wb.SaveAs([ref]$outPath, [ref]51) }}",
                "}} finally {{",
                "  if($wb){{ try {{ $wb.Close($false) }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($wb) }} catch {{}} }}",
                "  if($app){{ try {{ $app.Quit() }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }} catch {{}} }}",
                "}};",
                "if(-not (Test-Path -LiteralPath $outPath) -or (Get-Item -LiteralPath $outPath).Length -eq 0){{ exit 3 }}"
            ),
            prog_array = prog_array
        ),
        LegacyKind::Ppt => format!(
            concat!(
                "$ErrorActionPreference='Stop';",
                "$inPath=$env:WR_COM_IN; $outPath=$env:WR_COM_OUT;",
                "$app=$null; $pres=$null;",
                "foreach($progId in @({prog_array})){{",
                "  try {{ $app = New-Object -ComObject $progId; break }} catch {{ $app = $null }}",
                "}}",
                "if(-not $app){{ exit 2 }}",
                "try {{",
                "  try {{ $app.DisplayAlerts = 1 }} catch {{}}",
                "  try {{ $app.AutomationSecurity = 3 }} catch {{}}",
                "  $pres = $app.Presentations.Open($inPath, -1, 0, 0);",
                "  try {{ $pres.SaveAs($outPath, 24) }} catch {{ $pres.SaveAs([ref]$outPath, [ref]24) }}",
                "}} finally {{",
                "  if($pres){{ try {{ $pres.Close() }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($pres) }} catch {{}} }}",
                "  if($app){{ try {{ $app.Quit() }} catch {{}}; try {{ [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }} catch {{}} }}",
                "}};",
                "if(-not (Test-Path -LiteralPath $outPath) -or (Get-Item -LiteralPath $outPath).Length -eq 0){{ exit 3 }}"
            ),
            prog_array = prog_array
        ),
    }
}

#[cfg(target_os = "windows")]
fn convert_with_windows_com(
    src: &Path,
    kind: LegacyKind,
    dir: &Path,
    out_path: &Path,
    prog_ids: &[&str],
) -> Result<(), String> {
    // Copy to a temporary ASCII-named file first so files currently open in Word/WPS/Excel
    // never trigger file-in-use lock prompts or path-encoding issues.
    let tmp_in = dir.join(format!("input.{}", kind.ext()));
    fs::copy(src, &tmp_in).map_err(|e| format!("复制待转换文件失败: {e}"))?;
    let script = build_windows_com_script(kind, prog_ids);
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        &script,
    ])
    .env("WR_COM_IN", &tmp_in)
    .env("WR_COM_OUT", out_path);
    run_with_timeout(cmd)
}

fn run_with_timeout(mut cmd: Command) -> Result<(), String> {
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
        .map_err(|e| format!("启动文件转换失败: {e}"))?;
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
                if snippet.is_empty() {
                    return Err(format!("文件转换失败 (exit={:?})", status.code()));
                }
                return Err(format!("文件转换失败 (exit={:?}): {snippet}", status.code()));
            }
            Ok(None) if started.elapsed() < CONVERT_TIMEOUT => {
                std::thread::sleep(Duration::from_millis(30));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(h) = stderr_handle {
                    let _ = h.join();
                }
                return Err("文件转换超时，请用 Office / WPS 另存为新格式后导入。".into());
            }
        }
    }
}

/// Text reader for the Word 97-2003 binary format (MS-DOC: FIB, then the CLX piece table).
struct WordBinary {
    main: Vec<u8>,
    table: Vec<u8>,
}

const BAD_DOC: &str = "无法读取该文件，请用 Office / WPS 另存为 .docx 后导入。";

fn u16_at(buf: &[u8], pos: usize) -> Result<u16, String> {
    let bytes = buf.get(pos..pos + 2).ok_or(BAD_DOC)?;
    Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
}

fn u32_at(buf: &[u8], pos: usize) -> Result<usize, String> {
    let bytes = buf.get(pos..pos + 4).ok_or(BAD_DOC)?;
    Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize)
}

impl WordBinary {
    fn open(path: &Path) -> Result<Self, String> {
        let mut file = cfb::open(path).map_err(|_| BAD_DOC)?;
        let mut read = |name: &str| -> Result<Vec<u8>, String> {
            let mut buf = Vec::new();
            file.open_stream(name)
                .and_then(|mut s| s.read_to_end(&mut buf))
                .map_err(|_| BAD_DOC)?;
            Ok(buf)
        };
        let main = read("/WordDocument")?;
        let table_name = if u16_at(&main, 0x0A)? & 0x0200 != 0 {
            "/1Table"
        } else {
            "/0Table"
        };
        // Word 6/95 files have no table stream; they fail later only if the built-in reader is used.
        let table = read(table_name).unwrap_or_default();
        Ok(Self { main, table })
    }

    fn encrypted(&self) -> bool {
        u16_at(&self.main, 0x0A).is_ok_and(|flags| flags & 0x0100 != 0)
    }

    fn raw_text(&self) -> Result<(Vec<u16>, usize), String> {
        let body_len = u32_at(&self.main, 0x4C)?;
        let clx_start = u32_at(&self.main, 0x01A2)?;
        let clx_len = u32_at(&self.main, 0x01A6)?;
        let clx = self
            .table
            .get(clx_start..clx_start.saturating_add(clx_len))
            .ok_or(BAD_DOC)?;

        let mut pos = 0;
        while clx.get(pos) == Some(&0x01) {
            pos += 3 + u16_at(clx, pos + 1)? as usize;
        }
        if clx.get(pos) != Some(&0x02) {
            return Err(BAD_DOC.into());
        }
        let plc_len = u32_at(clx, pos + 1)?;
        let plc = clx
            .get(pos + 5..(pos + 5).saturating_add(plc_len))
            .ok_or(BAD_DOC)?;
        let pieces = plc.len().saturating_sub(4) / 12;

        let mut text = Vec::new();
        for i in 0..pieces {
            let chars = u32_at(plc, (i + 1) * 4)?
                .checked_sub(u32_at(plc, i * 4)?)
                .ok_or(BAD_DOC)?;
            let fc = u32_at(plc, (pieces + 1) * 4 + i * 8 + 2)?;
            let offset = fc & 0x3FFF_FFFF;
            if fc & 0x4000_0000 != 0 {
                let start = offset / 2;
                let bytes = self.main.get(start..start + chars).ok_or(BAD_DOC)?;
                // Windows-1252 is single-byte and maps inside the BMP, so positions stay aligned.
                let decoded = WINDOWS_1252.decode_without_bom_handling(bytes).0;
                text.extend(decoded.encode_utf16());
            } else {
                let bytes = self
                    .main
                    .get(offset..offset + chars * 2)
                    .ok_or(BAD_DOC)?;
                text.extend(
                    bytes
                        .chunks_exact(2)
                        .map(|b| u16::from_le_bytes([b[0], b[1]])),
                );
            }
        }
        let body_len = body_len.min(text.len());
        Ok((text, body_len))
    }

    fn blocks(&self) -> Result<Vec<DocBlock>, String> {
        let (text, body_len) = self.raw_text()?;
        let mut out = parse_doc_blocks(&text[..body_len]);
        while matches!(out.last(), Some(DocBlock::Paragraph(p)) if p.trim().is_empty()) {
            out.pop();
        }
        // Footnotes, headers, comments and text boxes follow the body.
        for blk in parse_doc_blocks(&text[body_len..]) {
            match &blk {
                DocBlock::Paragraph(p) if p.trim().is_empty() => {}
                DocBlock::Table(rows) if rows.is_empty() => {}
                _ => out.push(blk),
            }
        }
        Ok(out)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum DocBlock {
    Paragraph(String),
    Table(Vec<Vec<String>>),
}

/// Lookahead helper: counts how many `\u{07}`-terminated cells appear before the next `\u{07}\u{07}`
/// row-end boundary (stopping at an un-tabled `\r`/`\u{0C}` if no `\u{07}` precedes it).
fn peek_cells_until_double_bell(chars: &[char], start: usize) -> Option<usize> {
    let mut idx = start;
    let mut cells = 0usize;
    let mut fields: Vec<bool> = Vec::new();
    while idx < chars.len() {
        let c = chars[idx];
        idx += 1;
        match c {
            '\u{13}' => fields.push(true),
            '\u{14}' => {
                if let Some(last) = fields.last_mut() {
                    *last = false;
                }
            }
            '\u{15}' => {
                fields.pop();
            }
            _ if fields.contains(&true) => {}
            '\r' | '\u{0C}' => {
                if cells == 0 {
                    return None;
                }
            }
            '\u{07}' => {
                cells += 1;
                if chars.get(idx) == Some(&'\u{07}') {
                    return Some(cells);
                }
            }
            _ => {}
        }
    }
    if cells > 0 { Some(cells) } else { None }
}

fn parse_doc_blocks(units: &[u16]) -> Vec<DocBlock> {
    let chars: Vec<char> = char::decode_utf16(units.iter().copied())
        .map(|r| r.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect();
    let mut blocks: Vec<DocBlock> = Vec::new();
    let mut pending_rows: Vec<Vec<String>> = Vec::new();
    let mut expected_cols: Option<usize> = None;
    let mut current_row: Vec<String> = Vec::new();
    let mut current = String::new();
    // One entry per open field; true while inside its hidden instruction part.
    let mut fields: Vec<bool> = Vec::new();

    let flush_table = |pending_rows: &mut Vec<Vec<String>>,
                       expected_cols: &mut Option<usize>,
                       blocks: &mut Vec<DocBlock>| {
        if !pending_rows.is_empty() {
            blocks.push(DocBlock::Table(std::mem::take(pending_rows)));
        }
        *expected_cols = None;
    };

    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        i += 1;
        match c {
            '\u{13}' => fields.push(true),
            '\u{14}' => {
                if let Some(last) = fields.last_mut() {
                    *last = false;
                }
            }
            '\u{15}' => {
                fields.pop();
            }
            _ if fields.contains(&true) => {}
            '\r' | '\u{0C}' => {
                if !current_row.is_empty() {
                    // Paragraph break inside a table cell (col >= 1).
                    current.push('\n');
                } else if !pending_rows.is_empty()
                    && expected_cols.is_some_and(|exp| {
                        exp >= 2 && peek_cells_until_double_bell(&chars, i) == Some(exp)
                    })
                {
                    // Paragraph break inside the first cell (col 0) of a continuing table row.
                    current.push('\n');
                } else {
                    flush_table(&mut pending_rows, &mut expected_cols, &mut blocks);
                    blocks.push(DocBlock::Paragraph(std::mem::take(&mut current)));
                }
            }
            // Cell mark (`\u{07}`). A run of consecutive `\u{07}` may represent empty cells plus
            // the row-terminating mark (TTP). Use `expected_cols` and lookahead so empty middle or
            // trailing cells never prematurely split a row or create phantom rows.
            '\u{07}' => {
                let mut bell_run = 1usize;
                while chars.get(i) == Some(&'\u{07}') {
                    bell_run += 1;
                    i += 1;
                }
                // First `\u{07}` always closes the active cell.
                current_row.push(std::mem::take(&mut current));
                let mut rem = bell_run - 1;

                while rem > 0 {
                    match expected_cols {
                        Some(exp) => {
                            if current_row.len() >= exp {
                                // Row reached expected column count -> consume row-end (TTP) mark.
                                rem -= 1;
                                pending_rows.push(std::mem::take(&mut current_row));
                            } else if rem > 1 {
                                // Multiple bells left while row is still short -> empty cell.
                                rem -= 1;
                                current_row.push(String::new());
                            } else {
                                // Exactly 1 bell left while `current_row.len() < exp`:
                                // distinguish an empty middle cell from a merged-row terminator.
                                let next_cells = peek_cells_until_double_bell(&chars, i).unwrap_or(0);
                                if next_cells > 0 && current_row.len() + 1 + next_cells == exp {
                                    rem -= 1;
                                    current_row.push(String::new());
                                } else {
                                    rem -= 1;
                                    pending_rows.push(std::mem::take(&mut current_row));
                                }
                            }
                        }
                        None => {
                            if rem > 1 {
                                // First row ending with empty trailing cell(s) before TTP mark.
                                rem -= 1;
                                current_row.push(String::new());
                            } else {
                                // Last bell closes the first row and establishes `expected_cols`.
                                rem -= 1;
                                let finished = std::mem::take(&mut current_row);
                                expected_cols = Some(finished.len().max(1));
                                pending_rows.push(finished);
                            }
                        }
                    }
                }
            }
            '\u{0B}' => current.push('\n'),
            '\u{1E}' => current.push('-'),
            '\t' => current.push('\t'),
            c if c < ' ' => {}
            c => current.push(c),
        }
    }
    if !current_row.is_empty() {
        if !current.is_empty() {
            current_row.push(std::mem::take(&mut current));
        }
        pending_rows.push(current_row);
    }
    flush_table(&mut pending_rows, &mut expected_cols, &mut blocks);
    if !current.is_empty() {
        blocks.push(DocBlock::Paragraph(current));
    }
    blocks
}

#[cfg(test)]
fn clean_paragraphs(units: &[u16]) -> Vec<String> {
    let mut out = Vec::new();
    for blk in parse_doc_blocks(units) {
        match blk {
            DocBlock::Paragraph(p) => out.push(p),
            DocBlock::Table(rows) => {
                for row in rows {
                    out.push(row.join("\t"));
                }
            }
        }
    }
    out
}

fn append_paragraph_xml(body: &mut String, paragraph: &str) {
    body.push_str("<w:p>");
    for (li, line) in paragraph.split('\n').enumerate() {
        if li > 0 {
            body.push_str("<w:r><w:br/></w:r>");
        }
        for (ti, text) in line.split('\t').enumerate() {
            if ti > 0 {
                body.push_str("<w:r><w:tab/></w:r>");
            }
            if !text.is_empty() {
                body.push_str("<w:r><w:t xml:space=\"preserve\">");
                body.push_str(&quick_xml::escape::escape(text));
                body.push_str("</w:t></w:r>");
            }
        }
    }
    body.push_str("</w:p>");
}

// Standard A4 portrait page geometry in twips (1 inch = 1440 dxa).
const A4_PAGE_WIDTH_DXA: u32 = 11906;
const A4_PAGE_HEIGHT_DXA: u32 = 16838;
const A4_MARGIN_DXA: u32 = 1440;
const A4_CONTENT_WIDTH_DXA: u32 = A4_PAGE_WIDTH_DXA - A4_MARGIN_DXA * 2; // 9026 dxa
const MIN_TABLE_COL_DXA: u32 = 1200;

fn visual_line_width(s: &str) -> usize {
    s.split('\n')
        .map(|line| {
            line.chars()
                .map(|c| if c.is_ascii() { 1 } else { 2 })
                .sum::<usize>()
        })
        .max()
        .unwrap_or(0)
}

/// Allocates ECMA-376 column widths (in dxa) summing exactly to `total_dxa`, weighted by each
/// column's visual content width with a floor of `MIN_TABLE_COL_DXA` so CJK headers never wrap
/// into 1-character vertical strips.
fn compute_weighted_column_widths(rows: &[Vec<String>], max_cols: usize, total_dxa: u32) -> Vec<u32> {
    if max_cols <= 1 {
        return vec![total_dxa];
    }
    let min_col = MIN_TABLE_COL_DXA.min(total_dxa / max_cols as u32);
    let distributable = total_dxa.saturating_sub(min_col * max_cols as u32);

    let weights: Vec<f64> = (0..max_cols)
        .map(|col_idx| {
            let max_vis = rows
                .iter()
                .filter_map(|r| r.get(col_idx))
                .map(|cell| visual_line_width(cell.trim()))
                .max()
                .unwrap_or(0)
                .clamp(4, 80);
            (max_vis as f64).powf(0.85)
        })
        .collect();
    let weight_sum: f64 = weights.iter().sum::<f64>().max(1.0);

    let mut widths: Vec<u32> = weights
        .iter()
        .map(|w| min_col + ((distributable as f64) * (*w / weight_sum)).round() as u32)
        .collect();

    let sum: u32 = widths.iter().sum();
    if sum != total_dxa {
        // Adjust the widest column so total equals `total_dxa` exactly.
        let target_idx = widths
            .iter()
            .enumerate()
            .max_by_key(|(_, &w)| w)
            .map(|(idx, _)| idx)
            .unwrap_or(0);
        if sum < total_dxa {
            widths[target_idx] += total_dxa - sum;
        } else {
            widths[target_idx] = widths[target_idx].saturating_sub(sum - total_dxa);
        }
    }
    widths
}

fn write_structured_docx(path: &Path, blocks: &[DocBlock]) -> Result<(), String> {
    let mut body = String::new();
    for blk in blocks {
        match blk {
            DocBlock::Paragraph(p) => append_paragraph_xml(&mut body, p),
            DocBlock::Table(rows) => {
                let max_cols = rows.iter().map(|r| r.len()).max().unwrap_or(1).max(1);
                let col_widths = compute_weighted_column_widths(rows, max_cols, A4_CONTENT_WIDTH_DXA);
                body.push_str(&format!(
                    "<w:tbl><w:tblPr>\
                     <w:tblW w:w=\"{A4_CONTENT_WIDTH_DXA}\" w:type=\"dxa\"/>\
                     <w:tblLayout w:type=\"fixed\"/>\
                     <w:tblBorders>\
                     <w:top w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
                     <w:left w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
                     <w:bottom w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
                     <w:right w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
                     <w:insideH w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
                     <w:insideV w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
                     </w:tblBorders>\
                     <w:tblCellMar>\
                     <w:top w:w=\"80\" w:type=\"dxa\"/>\
                     <w:left w:w=\"108\" w:type=\"dxa\"/>\
                     <w:bottom w:w=\"80\" w:type=\"dxa\"/>\
                     <w:right w:w=\"108\" w:type=\"dxa\"/>\
                     </w:tblCellMar>\
                     </w:tblPr><w:tblGrid>"
                ));
                for &w in &col_widths {
                    body.push_str(&format!("<w:gridCol w:w=\"{w}\"/>"));
                }
                body.push_str("</w:tblGrid>");
                for row in rows {
                    body.push_str("<w:tr>");
                    for (col_idx, &col_w) in col_widths.iter().enumerate() {
                        let cell = row.get(col_idx).map(|s| s.as_str()).unwrap_or("");
                        body.push_str(&format!(
                            "<w:tc><w:tcPr><w:tcW w:w=\"{col_w}\" w:type=\"dxa\"/></w:tcPr>"
                        ));
                        append_paragraph_xml(&mut body, cell);
                        body.push_str("</w:tc>");
                    }
                    body.push_str("</w:tr>");
                }
                body.push_str("</w:tbl>");
            }
        }
    }
    let document = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
<w:body>{body}\
<w:sectPr>\
<w:pgSz w:w=\"{A4_PAGE_WIDTH_DXA}\" w:h=\"{A4_PAGE_HEIGHT_DXA}\"/>\
<w:pgMar w:top=\"{A4_MARGIN_DXA}\" w:right=\"{A4_MARGIN_DXA}\" w:bottom=\"{A4_MARGIN_DXA}\" w:left=\"{A4_MARGIN_DXA}\" w:header=\"720\" w:footer=\"720\" w:gutter=\"0\"/>\
</w:sectPr>\
</w:body></w:document>"
    );
    write_package(
        path,
        &[
            (
                "[Content_Types].xml",
                content_types(&[("/word/document.xml", "wordprocessingml.document.main")]),
            ),
            ("_rels/.rels", root_rels("word/document.xml")),
            ("word/document.xml", document),
        ],
    )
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
        assert_eq!(clean_paragraphs(&raw), ["见联系人", "姓名\t金额", "A\nB"]);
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

        // Build a minimal CFB container with a /PowerPoint Document stream containing a SlideContainer
        // and a TextCharsAtom (UTF-16LE).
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
