pub mod docx;
pub mod legacy;
mod links;
pub mod pdf;
pub mod pptx;
pub mod txt;
pub mod xlsx;

use crate::domain::{DocumentMetadataSummary, HiddenMetadataItem};
use serde::{Deserialize, Serialize};
use legacy::{convert_legacy, LegacyKind};
use std::path::{Path, PathBuf};
use std::process::Command;

pub const SUPPORTED_DOCUMENT_EXTENSIONS: &[&str] = &[
    "docx", "doc", "wps", "xlsx", "xls", "et", "pptx", "ppt", "dps", "csv", "pdf", "md",
    "markdown", "txt",
];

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
}

pub fn load_document(path: &Path) -> Result<LoadedFile, String> {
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

    let (content, warning) = match ext.as_str() {
        "doc" | "wps" => {
            let file = convert_legacy(path, LegacyKind::Doc)?;
            let base_warn = file.converter.warning(LegacyKind::Doc, &ext);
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
            (docx::read_docx_text(&file.path)?, warn)
        }
        "xls" | "et" => {
            let file = convert_legacy(path, LegacyKind::Xls)?;
            (xlsx::read_xlsx_text(&file.path)?, file.converter.warning(LegacyKind::Xls, &ext))
        }
        "ppt" | "dps" => {
            let file = convert_legacy(path, LegacyKind::Ppt)?;
            let base_warn = file.converter.warning(LegacyKind::Ppt, &ext);
            let warn = match base_warn {
                Some(w) => format!("幻灯片里图片/截图内的文字不会做打码处理；{w}"),
                None => "仅处理幻灯片可选中文字，幻灯片里图片/截图内的文字不会做打码处理；导出时按原 XML 结构安全替换。".into(),
            };
            (pptx::read_pptx_text(&file.path)?, Some(warn))
        }
        "txt" | "md" | "markdown" | "csv" => (txt::read_text_with_fallback(path)?, None),
        "docx" => {
            let img_count = docx::count_docx_images(path);
            let warn = if img_count > 0 {
                Some(format!(
                    "文档含 {img_count} 张图片，图片/截图内的文字暂不做脱敏处理；导出时按原 XML 结构安全替换。"
                ))
            } else {
                None
            };
            (docx::read_docx_text(path)?, warn)
        }
        "xlsx" => (xlsx::read_xlsx_text(path)?, None),
        "pptx" => (
            pptx::read_pptx_text(path)?,
            Some("仅处理幻灯片可选中文字，幻灯片里图片/截图内的文字不会做打码处理；导出时按原 XML 结构安全替换。".into()),
        ),
        "pdf" => (
            pdf::read_pdf_text(path)?,
            Some("文字版 PDF 脱敏后将导出为 .md 供 AI 使用，不覆盖原 PDF 排版。".into()),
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
        warning,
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
        "xlsx" if path.exists() => (xlsx::inspect_xlsx_metadata(path).unwrap_or_default(), 0),
        "pptx" if path.exists() => (pptx::inspect_pptx_metadata(path).unwrap_or_default(), 0),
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
        LegacyKind::Xls => Ok((xlsx::inspect_xlsx_metadata(&file.path)?, 0)),
        LegacyKind::Ppt => Ok((pptx::inspect_pptx_metadata(&file.path)?, 0)),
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
    export_document_with_options(source_path, ext, transformed_text, transform_fn, output_path, true)
}

pub fn export_document_with_options(
    source_path: Option<&Path>,
    ext: &str,
    transformed_text: &str,
    transform_fn: &dyn Fn(&str) -> String,
    output_path: &Path,
    scrub_metadata: bool,
) -> Result<(), String> {
    match (ext, source_path) {
        ("docx", Some(src)) if src.exists() => {
            docx::transform_docx_file_with_options(src, output_path, transform_fn, scrub_metadata)
        }
        ("xlsx", Some(src)) if src.exists() => {
            xlsx::transform_xlsx_file_with_options(src, output_path, transform_fn, scrub_metadata)
        }
        ("pptx", Some(src)) if src.exists() => {
            pptx::transform_pptx_file_with_options(src, output_path, transform_fn, scrub_metadata)
        }
        ("doc" | "wps", Some(src)) => {
            let file = convert_legacy(src, LegacyKind::Doc)?;
            docx::transform_docx_file_with_options(&file.path, output_path, transform_fn, scrub_metadata)
        }
        ("xls" | "et", Some(src)) => {
            let file = convert_legacy(src, LegacyKind::Xls)?;
            xlsx::transform_xlsx_file_with_options(&file.path, output_path, transform_fn, scrub_metadata)
        }
        ("ppt" | "dps", Some(src)) => {
            let file = convert_legacy(src, LegacyKind::Ppt)?;
            pptx::transform_pptx_file_with_options(&file.path, output_path, transform_fn, scrub_metadata)
        }
        // Excel on Windows reads a CSV without a BOM as GBK and garbles Chinese text.
        ("csv", _) => txt::write_utf8_text(output_path, &format!("\u{feff}{transformed_text}")),
        _ => txt::write_utf8_text(output_path, transformed_text),
    }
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
        Command::new("explorer")
            .arg(format!("/select,{}", path.display()))
            .spawn()
            .map_err(|e| format!("打开文件资源管理器失败: {e}"))?;
        return Ok(());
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
        Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("打开文件资源管理器目录失败: {e}"))?;
        return Ok(());
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = dir;
        Ok(())
    }
}
