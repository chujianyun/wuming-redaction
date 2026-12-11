pub mod docx;
pub mod pdf;
pub mod txt;
pub mod xlsx;

use crate::domain::DocumentMetadataSummary;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;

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
        "txt" | "md" | "markdown" | "csv" => (txt::read_text_with_fallback(path)?, None),
        "docx" => (docx::read_docx_text(path)?, None),
        "xlsx" => (xlsx::read_xlsx_text(path)?, None),
        "pdf" => (
            pdf::read_pdf_text(path)?,
            Some("文字版 PDF 脱敏后将导出为 .md 供 AI 使用，不覆盖原 PDF 排版。".into()),
        ),
        "doc" | "xls" => {
            return Err(format!(
                "暂未检测到本地 LibreOffice 无头转换环境，请先用 WPS/Office 将 .{ext} 另存为 .{ext}x 后导入。"
            ));
        }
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

    let items = match ext.as_str() {
        "docx" if path.exists() => docx::inspect_docx_metadata(path).unwrap_or_default(),
        "xlsx" if path.exists() => xlsx::inspect_xlsx_metadata(path).unwrap_or_default(),
        _ => Vec::new(),
    };
    let total_count = items.len();
    DocumentMetadataSummary {
        doc_path: path.to_string_lossy().to_string(),
        doc_name,
        items,
        total_count,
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
