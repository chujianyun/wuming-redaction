pub mod audit;
pub mod doc_binary;
pub mod docx;
pub mod exif;
pub mod legacy;
mod links;
pub mod pdf;
pub mod pptx;
pub mod txt;
pub mod xlsx;

#[derive(Debug, Clone, Copy)]
pub struct OfficeTransformOptions<'a> {
    /// Whether to transform annotation parts (comments, footnotes, endnotes, headers/footers, etc.).
    /// True for both redaction (when metadata scrubbing is on) and restoration.
    pub transform_annotations: bool,
    /// Whether to scrub privacy metadata (authors, core/app/custom properties, thumbnails, EXIF).
    /// True during redaction when enabled; false during restoration.
    pub scrub_metadata: bool,
    /// Redacts spreadsheet numbers that only their neighbours explain (`4850 | 万元`).
    pub row_mappings: Option<&'a RowMappings<'a>>,
}

impl OfficeTransformOptions<'_> {
    pub fn for_redaction(scrub_metadata: bool) -> Self {
        Self {
            transform_annotations: scrub_metadata,
            scrub_metadata,
            row_mappings: None,
        }
    }

    pub fn for_restoration() -> Self {
        Self {
            transform_annotations: true,
            scrub_metadata: false,
            row_mappings: None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct OfficeTransformStats {
    pub scrubbed_metadata_count: usize,
    pub stripped_exif_count: usize,
    pub embedded_image_count: usize,
}

use crate::redactor::engine::RowMappings;
use crate::redactor::table_fields::TableField;
use crate::domain::{DocumentMetadataSummary, HiddenMetadataItem};
use serde::{Deserialize, Serialize};
use legacy::{convert_legacy, convert_legacy_fast, ConversionDiagnostics, LegacyKind};
use std::path::{Path, PathBuf};
use std::process::Command;

pub const SUPPORTED_DOCUMENT_EXTENSIONS: &[&str] = &[
    "docx", "doc", "wps", "xlsx", "xls", "et", "pptx", "ppt", "dps", "csv", "pdf", "md",
    "markdown", "txt",
];

pub const LEGACY_OFFICE_EXTENSIONS: &[&str] = &["doc", "wps", "xls", "et", "ppt", "dps"];

pub fn is_legacy_office_extension(ext: &str) -> bool {
    LEGACY_OFFICE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
}

pub fn is_supported_document_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if name.starts_with('.') || name.starts_with("~$") {
        return false;
    }
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    SUPPORTED_DOCUMENT_EXTENSIONS.contains(&ext.to_lowercase().as_str())
}

/// Recursively collects supported document files inside `dir` in deterministic path order.
/// Skips hidden files/directories, `__MACOSX`, Office lock files (`~$...`), and symlinked directories.
pub fn collect_supported_files_in_dir(dir: &Path) -> Vec<PathBuf> {
    collect_supported_files_in_dir_with_options(dir, false)
}

/// Same as `collect_supported_files_in_dir`, optionally skipping nested `已还原` subdirectories
/// when scanning a batch export folder for restoration.
pub fn collect_supported_files_in_dir_with_options(
    dir: &Path,
    skip_restored_subdir: bool,
) -> Vec<PathBuf> {
    let mut out = Vec::new();
    collect_supported_files_recursive(dir, skip_restored_subdir, &mut out);
    out
}

fn collect_supported_files_recursive(
    dir: &Path,
    skip_restored_subdir: bool,
    out: &mut Vec<PathBuf>,
) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<PathBuf> = read_dir.filter_map(|e| e.ok().map(|de| de.path())).collect();
    entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));

    for path in entries {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') || name == "__MACOSX" {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            if path.is_file() && is_supported_document_file(&path) {
                out.push(path);
            }
            continue;
        }
        if meta.is_dir() {
            if skip_restored_subdir && name == crate::commands::EXPORT_SUBDIR_RESTORED {
                continue;
            }
            collect_supported_files_recursive(&path, skip_restored_subdir, out);
        } else if is_supported_document_file(&path) {
            out.push(path);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedFile {
    pub name: String,
    pub ext: String,
    pub path: String,
    pub content: String,
    pub warning: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_fidelity: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversion_diag: Option<ConversionDiagnostics>,
    /// Labelled values found in the tables of an Office file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table_fields: Option<Vec<TableField>>,
}

/// Labelled values are only looked up in real tables, so the text itself is not searched again.
fn office((text, fields): (String, Vec<TableField>)) -> (String, Option<Vec<TableField>>) {
    (text, Some(fields))
}

pub fn load_document(path: &Path) -> Result<LoadedFile, String> {
    load_document_inner(path, false)
}

/// Fast non-blocking loader for interactive file drops/imports (feedback #96b).
pub fn load_document_fast(path: &Path) -> Result<LoadedFile, String> {
    load_document_inner(path, true)
}

fn load_document_inner(path: &Path, fast_legacy: bool) -> Result<LoadedFile, String> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名文档")
        .to_string();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("txt")
        .to_lowercase();

    let convert = |p: &Path, k: LegacyKind| {
        if fast_legacy {
            convert_legacy_fast(p, k)
        } else {
            convert_legacy(p, k)
        }
    };

    let ((content, table_fields), warning, format_fidelity, conversion_diag) = match ext.as_str() {
        "doc" | "wps" => {
            let file = convert(path, LegacyKind::Doc)?;
            let fidelity = file.fidelity(LegacyKind::Doc);
            let base_warn = file.warning(LegacyKind::Doc, &ext);
            let diag = Some(file.diagnostics(&ext, LegacyKind::Doc));
            let img_count = docx::count_docx_images(&file.path);
            let warn = if img_count > 0 {
                let img_warn = format!(
                    "文档含 {img_count} 张图片，图片/截图内的文字暂不做脱敏处理；导出时按原 XML 结构安全替换。"
                );
                match base_warn {
                    Some(w) => Some(format!("{img_warn} {w}")),
                    None => Some(img_warn),
                }
            } else {
                base_warn
            };
            (office(docx::read_docx_content(&file.path)?), warn, fidelity, diag)
        }
        "xls" | "et" => {
            let file = convert(path, LegacyKind::Xls)?;
            let fidelity = file.fidelity(LegacyKind::Xls);
            let diag = Some(file.diagnostics(&ext, LegacyKind::Xls));
            (
                office(xlsx::read_xlsx_content(&file.path)?),
                file.warning(LegacyKind::Xls, &ext),
                fidelity,
                diag,
            )
        }
        "ppt" | "dps" => {
            let file = convert(path, LegacyKind::Ppt)?;
            let fidelity = file.fidelity(LegacyKind::Ppt);
            let base_warn = file.warning(LegacyKind::Ppt, &ext);
            let diag = Some(file.diagnostics(&ext, LegacyKind::Ppt));
            let warn = match base_warn {
                Some(w) => format!("幻灯片里图片/截图内的文字不会做打码处理；{w}"),
                None => "仅处理幻灯片可选中文字，幻灯片里图片/截图内的文字不会做打码处理；导出时按原 XML 结构安全替换。".into(),
            };
            (office(pptx::read_pptx_content(&file.path)?), Some(warn), fidelity, diag)
        }
        "txt" | "md" | "markdown" | "csv" => ((txt::read_text_with_fallback(path)?, None), None, "plain_text", None),
        "docx" => {
            let img_count = docx::count_docx_images(path);
            let warn = if img_count > 0 {
                Some(format!(
                    "文档含 {img_count} 张图片，图片/截图内的文字暂不做脱敏处理；导出时按原 XML 结构安全替换。"
                ))
            } else {
                None
            };
            (office(docx::read_docx_content(path)?), warn, "exact_xml", None)
        }
        "xlsx" => (office(xlsx::read_xlsx_content(path)?), None, "exact_xml", None),
        "pptx" => (
            office(pptx::read_pptx_content(path)?),
            Some("仅处理幻灯片可选中文字，幻灯片里图片/截图内的文字不会做打码处理；导出时按原 XML 结构安全替换。".into()),
            "exact_xml",
            None,
        ),
        "pdf" => (
            (pdf::read_pdf_text(path)?, None),
            Some("文字版 PDF 脱敏后将导出为 .md 供 AI 使用，不覆盖原 PDF 排版。".into()),
            "plain_text",
            None,
        ),
        other => {
            return Err(format!("暂不支持的文件格式: .{other}"));
        }
    };

    Ok(LoadedFile {
        name,
        ext,
        path: path.to_string_lossy().to_string(),
        content,
        table_fields,
        warning,
        format_fidelity: Some(format_fidelity.to_string()),
        conversion_diag,
    })
}

pub fn inspect_document_metadata(path: &Path) -> DocumentMetadataSummary {
    let doc_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名文档")
        .to_string();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    let (items, image_count) = match ext.as_str() {
        "docx" if path.exists() => (
            docx::inspect_docx_metadata(path).unwrap_or_default(),
            docx::count_docx_images(path),
        ),
        "xlsx" if path.exists() => (
            xlsx::inspect_xlsx_metadata(path).unwrap_or_default(),
            xlsx::count_xlsx_images(path),
        ),
        "pptx" if path.exists() => (
            pptx::inspect_pptx_metadata(path).unwrap_or_default(),
            pptx::count_pptx_images(path),
        ),
        "doc" | "xls" | "ppt" | "wps" | "et" | "dps" if path.exists() => {
            inspect_legacy_metadata(path, &ext).unwrap_or_default()
        }
        _ => (Vec::new(), 0),
    };
    let total_count = items.len();
    DocumentMetadataSummary {
        doc_path: path.to_string_lossy().to_string(),
        doc_name,
        items,
        total_count,
        image_count,
    }
}

fn inspect_legacy_metadata(
    path: &Path,
    ext: &str,
) -> Result<(Vec<HiddenMetadataItem>, usize), String> {
    let kind = LegacyKind::from_ext(ext).ok_or("不支持的旧版格式")?;
    let file = convert_legacy(path, kind)?;
    match kind {
        LegacyKind::Doc => Ok((
            docx::inspect_docx_metadata(&file.path)?,
            docx::count_docx_images(&file.path),
        )),
        LegacyKind::Xls => Ok((
            xlsx::inspect_xlsx_metadata(&file.path)?,
            xlsx::count_xlsx_images(&file.path),
        )),
        LegacyKind::Ppt => Ok((
            pptx::inspect_pptx_metadata(&file.path)?,
            pptx::count_pptx_images(&file.path),
        )),
    }
}

/// Extension of the exported file: formats that cannot be written back get their closest match.
pub fn export_ext(ext: &str) -> &str {
    match ext {
        "pdf" => "md",
        other => LegacyKind::from_ext(other).map_or(other, |k| k.target_ext()),
    }
}

pub fn export_document(
    source_path: Option<&Path>,
    ext: &str,
    transformed_text: &str,
    transform_fn: &dyn Fn(&str) -> String,
    output_path: &Path,
) -> Result<(), String> {
    export_document_with_full_options(
        source_path,
        ext,
        transformed_text,
        transform_fn,
        output_path,
        OfficeTransformOptions::for_redaction(true),
    )
    .map(|_| ())
}

pub fn export_document_with_options(
    source_path: Option<&Path>,
    ext: &str,
    transformed_text: &str,
    transform_fn: &dyn Fn(&str) -> String,
    output_path: &Path,
    scrub_metadata: bool,
) -> Result<(), String> {
    export_document_with_full_options(
        source_path,
        ext,
        transformed_text,
        transform_fn,
        output_path,
        OfficeTransformOptions::for_redaction(scrub_metadata),
    )
    .map(|_| ())
}

pub fn export_document_with_full_options(
    source_path: Option<&Path>,
    ext: &str,
    transformed_text: &str,
    transform_fn: &dyn Fn(&str) -> String,
    output_path: &Path,
    opts: OfficeTransformOptions,
) -> Result<OfficeTransformStats, String> {
    match (ext, source_path) {
        ("docx", Some(src)) if src.exists() => {
            docx::transform_docx_file_with_full_options(src, output_path, transform_fn, opts)
        }
        ("xlsx", Some(src)) if src.exists() => {
            xlsx::transform_xlsx_file_with_full_options(src, output_path, transform_fn, opts)
        }
        ("pptx", Some(src)) if src.exists() => {
            pptx::transform_pptx_file_with_full_options(src, output_path, transform_fn, opts)
        }
        ("doc" | "wps", Some(src)) => {
            let file = convert_legacy(src, LegacyKind::Doc)?;
            docx::transform_docx_file_with_full_options(&file.path, output_path, transform_fn, opts)
        }
        ("xls" | "et", Some(src)) => {
            let file = convert_legacy(src, LegacyKind::Xls)?;
            xlsx::transform_xlsx_file_with_full_options(&file.path, output_path, transform_fn, opts)
        }
        ("ppt" | "dps", Some(src)) => {
            let file = convert_legacy(src, LegacyKind::Ppt)?;
            pptx::transform_pptx_file_with_full_options(&file.path, output_path, transform_fn, opts)
        }
        // Excel on Windows reads a CSV without a BOM as GBK and garbles Chinese text.
        ("csv", _) => {
            txt::write_utf8_text(output_path, &format!("\u{feff}{transformed_text}"))?;
            Ok(OfficeTransformStats::default())
        }
        _ => {
            txt::write_utf8_text(output_path, transformed_text)?;
            Ok(OfficeTransformStats::default())
        }
    }
}

#[cfg(target_os = "windows")]
fn open_dir_win32(dir: &Path) -> Result<(), String> {
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::ptr;

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
    }
    #[link(name = "user32")]
    extern "system" {
        fn AllowSetForegroundWindow(dw_process_id: u32) -> i32;
        fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> *mut c_void;
        fn IsIconic(hwnd: *mut c_void) -> i32;
        fn ShowWindow(hwnd: *mut c_void, n_cmd_show: i32) -> i32;
        fn SetForegroundWindow(hwnd: *mut c_void) -> i32;
    }
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
    const ASFW_ANY: u32 = 0xFFFF_FFFF;
    const SW_SHOWNORMAL: i32 = 1;
    const SW_RESTORE: i32 = 9;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn to_wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    let full_wide = to_wide(dir.as_os_str());
    let class_wide = to_wide(OsStr::new("CabinetWClass"));

    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);

        // Fast path: if an Explorer window already displays this exact full path, activate it directly.
        let existing = FindWindowW(class_wide.as_ptr(), full_wide.as_ptr());
        if !existing.is_null() {
            if IsIconic(existing) != 0 {
                let _ = ShowWindow(existing, SW_RESTORE);
            }
            let _ = SetForegroundWindow(existing);
            return Ok(());
        }

        // Primary path: delegate directly to the running Explorer Shell via ShellExecuteW on an STA thread
        // instead of cold-spawning a new `explorer.exe` stub process.
        let hr = CoInitializeEx(
            ptr::null_mut(),
            COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
        );
        let should_uninit = hr == 0 || hr == 1;
        let op = to_wide(OsStr::new("open"));
        let rc = ShellExecuteW(
            ptr::null_mut(),
            op.as_ptr(),
            full_wide.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        );
        if should_uninit {
            CoUninitialize();
        }
        if rc > 32 {
            return Ok(());
        }
    }

    Command::new("explorer")
        .arg(dir)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("打开文件资源管理器目录失败: {e}"))?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn reveal_path_win32(path: &Path) -> Result<(), String> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::ptr;

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
    }
    #[link(name = "user32")]
    extern "system" {
        fn AllowSetForegroundWindow(dw_process_id: u32) -> i32;
    }
    #[link(name = "shell32")]
    extern "system" {
        fn ILCreateFromPathW(psz_path: *const u16) -> *mut c_void;
        fn ILFree(pidl: *mut c_void);
        fn SHOpenFolderAndSelectItems(
            pidl_folder: *const c_void,
            cidl: u32,
            apidl: *const *const c_void,
            dw_flags: u32,
        ) -> i32;
    }

    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
    const ASFW_ANY: u32 = 0xFFFF_FFFF;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let hr = CoInitializeEx(
            ptr::null_mut(),
            COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
        );
        let should_uninit = hr == 0 || hr == 1;
        let pidl = ILCreateFromPathW(wide.as_ptr());
        let ok = if !pidl.is_null() {
            let open_hr = SHOpenFolderAndSelectItems(pidl, 0, ptr::null(), 0);
            ILFree(pidl);
            open_hr >= 0
        } else {
            false
        };
        if should_uninit {
            CoUninitialize();
        }
        if ok {
            return Ok(());
        }
    }

    Command::new("explorer")
        .arg(format!("/select,{}", path.display()))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("打开文件资源管理器失败: {e}"))?;
    Ok(())
}

pub fn reveal_in_file_manager(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("-R")
            .arg(path)
            .spawn()
            .map_err(|e| format!("打开 Finder 失败: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        return reveal_path_win32(path);
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = path;
        Ok(())
    }
}

pub fn open_directory_in_file_manager(dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("打开 Finder 目录失败: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        return open_dir_win32(dir);
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = dir;
        Ok(())
    }
}

#[cfg(target_os = "windows")]
fn open_file_win32(path: &Path) -> Result<(), String> {
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
    }
    #[link(name = "user32")]
    extern "system" {
        fn AllowSetForegroundWindow(dw_process_id: u32) -> i32;
    }
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
    const ASFW_ANY: u32 = 0xFFFF_FFFF;
    const SW_SHOWNORMAL: i32 = 1;

    fn to_wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    let op = to_wide(OsStr::new("open"));
    let file_wide = to_wide(path.as_os_str());
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let hr = CoInitializeEx(
            ptr::null_mut(),
            COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
        );
        let should_uninit = hr == 0 || hr == 1;
        let rc = ShellExecuteW(
            ptr::null_mut(),
            op.as_ptr(),
            file_wide.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        );
        if should_uninit {
            CoUninitialize();
        }
        if rc > 32 {
            return Ok(());
        }
        Err(format!("调用本机默认办公软件打开文档失败 (code={rc})"))
    }
}

/// Opens a validated document file with the system's default application (e.g., WPS / Word).
/// Callers MUST validate the file extension against a strict document whitelist before calling.
pub fn open_document_with_default_app(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("调用系统默认软件打开文档失败: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        return open_file_win32(path);
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("调用系统默认软件打开文档失败: {e}"))?;
        Ok(())
    }
}
