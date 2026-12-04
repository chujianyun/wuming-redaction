use quick_xml::events::{BytesText, Event};
use quick_xml::{Reader, Writer};
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

fn local_name(name: &[u8]) -> &[u8] {
    match name.iter().rposition(|&b| b == b':') {
        Some(pos) => &name[pos + 1..],
        None => name,
    }
}

fn is_xlsx_text_part(name: &str) -> bool {
    name == "xl/sharedStrings.xml"
        || (name.starts_with("xl/worksheets/sheet") && name.ends_with(".xml"))
}

pub fn read_xlsx_text(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("打开 XLSX 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("解压 XLSX 失败: {e}"))?;

    let mut lines = Vec::new();
    if let Ok(mut ss) = archive.by_name("xl/sharedStrings.xml") {
        let mut xml = String::new();
        ss.read_to_string(&mut xml).map_err(|e| e.to_string())?;
        let mut reader = Reader::from_str(&xml);
        let mut in_si = false;
        let mut in_t = false;
        let mut current = String::new();

        loop {
            match reader.read_event() {
                Ok(Event::Start(s)) => {
                    let name = s.name();
                    let ln = local_name(name.as_ref());
                    if ln == b"si" {
                        in_si = true;
                        current.clear();
                    } else if in_si && ln == b"t" {
                        in_t = true;
                    }
                }
                Ok(Event::Text(t)) if in_t => {
                    if let Ok(u) = t.unescape() {
                        current.push_str(&u);
                    }
                }
                Ok(Event::End(e)) => {
                    let name = e.name();
                    let ln = local_name(name.as_ref());
                    if ln == b"t" {
                        in_t = false;
                    } else if ln == b"si" && in_si {
                        in_si = false;
                        if !current.trim().is_empty() {
                            lines.push(current.clone());
                        }
                    }
                }
                Ok(Event::Eof) => break,
                Err(e) => return Err(format!("解析 sharedStrings.xml 失败: {e}")),
                _ => {}
            }
        }
    }

    Ok(lines.join("\n"))
}

/// Transforms `<t>` text nodes in XLSX sharedStrings/inline strings while leaving `<f>` formulas
/// and `<v>` numeric cells completely untouched.
pub fn transform_xlsx_xml(xml: &str, transform_fn: &dyn Fn(&str) -> String) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut in_t = false;

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 XLSX XML 失败: {e}")),
        };

        match ev {
            Event::Start(s) if local_name(s.name().as_ref()) == b"t" => {
                in_t = true;
                writer.write_event(Event::Start(s)).map_err(|e| e.to_string())?;
            }
            Event::End(e) if local_name(e.name().as_ref()) == b"t" => {
                in_t = false;
                writer.write_event(Event::End(e)).map_err(|e| e.to_string())?;
            }
            Event::Text(t) if in_t => {
                let raw = t.unescape().map_err(|e| e.to_string())?;
                let replaced = transform_fn(&raw);
                writer
                    .write_event(Event::Text(BytesText::new(&replaced)))
                    .map_err(|e| e.to_string())?;
            }
            other => {
                writer.write_event(other).map_err(|e| e.to_string())?;
            }
        }
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("XLSX UTF-8 编码失败: {e}"))
}

pub fn transform_xlsx_file(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<(), String> {
    let src = File::open(source_path).map_err(|e| format!("打开源 XLSX 失败: {e}"))?;
    let mut archive = ZipArchive::new(src).map_err(|e| format!("解压源 XLSX 失败: {e}"))?;

    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
    }
    let out_file = File::create(output_path).map_err(|e| format!("创建目标 XLSX 失败: {e}"))?;
    let mut zip_writer = ZipWriter::new(out_file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();

        if entry.is_dir() {
            zip_writer
                .add_directory(&name, options)
                .map_err(|e| e.to_string())?;
            continue;
        }

        zip_writer
            .start_file(&name, options)
            .map_err(|e| e.to_string())?;

        if is_xlsx_text_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_xlsx_xml(&xml, transform_fn)?;
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else {
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            zip_writer.write_all(&buf).map_err(|e| e.to_string())?;
        }
    }

    zip_writer.finish().map_err(|e| e.to_string())?;
    Ok(())
}
