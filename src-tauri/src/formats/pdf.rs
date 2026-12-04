use std::path::Path;

pub fn read_pdf_text(path: &Path) -> Result<String, String> {
    let text = pdf_extract::extract_text(path)
        .map_err(|e| format!("读取 PDF 文本层失败（可能为加密或损坏文件）: {e}"))?;

    let non_ws_chars = text.chars().filter(|c| !c.is_whitespace()).count();
    if non_ws_chars < 10 {
        return Err(
            "检测到扫描版或纯图片 PDF（无可选中文本层），暂不支持直接脱敏，请先转为文字版 Word/PDF。".into(),
        );
    }

    Ok(text.trim().to_string())
}
