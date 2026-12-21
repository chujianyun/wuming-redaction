use std::fs;
use std::path::Path;

pub fn read_text_with_fallback(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取文件失败: {e}"))?;
    if let Some((enc, bom_len)) = encoding_rs::Encoding::for_bom(&bytes) {
        let (decoded, _, _) = enc.decode(&bytes[bom_len..]);
        return Ok(decoded.into_owned());
    }
    if let Ok(s) = std::str::from_utf8(&bytes) {
        return Ok(s.trim_start_matches('\u{feff}').to_string());
    }
    let (decoded, _, _) = encoding_rs::GB18030.decode(&bytes);
    Ok(decoded.into_owned())
}

pub fn write_utf8_text(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
    }
    fs::write(path, content.as_bytes()).map_err(|e| format!("写入文件失败: {e}"))
}
