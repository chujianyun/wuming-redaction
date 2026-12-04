use quick_xml::events::{BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

fn is_word_xml_part(name: &str) -> bool {
    name == "word/document.xml"
        || (name.starts_with("word/header") && name.ends_with(".xml"))
        || (name.starts_with("word/footer") && name.ends_with(".xml"))
}

fn local_name(name: &[u8]) -> &[u8] {
    match name.iter().rposition(|&b| b == b':') {
        Some(pos) => &name[pos + 1..],
        None => name,
    }
}

fn extract_xml_paragraphs(xml: &str) -> Result<Vec<String>, String> {
    let mut reader = Reader::from_str(xml);
    let mut paragraphs = Vec::new();
    let mut in_p = false;
    let mut in_t = false;
    let mut current_p = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = e.name();
                let ln = local_name(name.as_ref());
                if ln == b"p" {
                    in_p = true;
                    current_p.clear();
                } else if in_p && ln == b"t" {
                    in_t = true;
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.name();
                let ln = local_name(name.as_ref());
                if in_p && (ln == b"br" || ln == b"cr") {
                    current_p.push('\n');
                } else if in_p && ln == b"tab" {
                    current_p.push('\t');
                }
            }
            Ok(Event::Text(e)) => {
                if in_t {
                    let unescaped = e.unescape().map_err(|err| format!("XML 解码失败: {err}"))?;
                    current_p.push_str(&unescaped);
                }
            }
            Ok(Event::End(e)) => {
                let name = e.name();
                let ln = local_name(name.as_ref());
                if ln == b"t" {
                    in_t = false;
                } else if ln == b"p" && in_p {
                    in_p = false;
                    paragraphs.push(current_p.clone());
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 DOCX XML 失败: {e}")),
            _ => {}
        }
    }

    Ok(paragraphs)
}

pub fn read_docx_text(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("打开 DOCX 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("解压 DOCX 失败: {e}"))?;

    let mut all_paragraphs = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        if !is_word_xml_part(&name) {
            continue;
        }
        let mut xml = String::new();
        entry
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取 {name} 失败: {e}"))?;
        let mut paras = extract_xml_paragraphs(&xml)?;
        all_paragraphs.append(&mut paras);
    }

    Ok(all_paragraphs.join("\n"))
}

/// Transforms all `<w:p>` paragraphs in a Word XML part by merging cross-`<w:t>` runs before
/// applying `transform_fn`. Unchanged paragraphs keep their exact original runs and formatting.
pub fn transform_word_xml(xml: &str, transform_fn: &dyn Fn(&str) -> String) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));

    let mut p_depth = 0usize;
    let mut p_events: Vec<Event<'static>> = Vec::new();

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 DOCX XML 失败: {e}")),
        };

        let is_p_start = matches!(&ev, Event::Start(s) if local_name(s.name().as_ref()) == b"p");
        let is_p_end = matches!(&ev, Event::End(e) if local_name(e.name().as_ref()) == b"p");

        if is_p_start {
            p_depth += 1;
            p_events.push(ev);
            continue;
        }

        if p_depth > 0 {
            p_events.push(ev);
            if is_p_end {
                p_depth -= 1;
                if p_depth == 0 {
                    flush_paragraph(&p_events, transform_fn, &mut writer)?;
                    p_events.clear();
                }
            }
            continue;
        }

        writer
            .write_event(ev)
            .map_err(|e| format!("写入 DOCX XML 失败: {e}"))?;
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("DOCX UTF-8 编码失败: {e}"))
}

fn flush_paragraph(
    events: &[Event<'static>],
    transform_fn: &dyn Fn(&str) -> String,
    writer: &mut Writer<Cursor<Vec<u8>>>,
) -> Result<(), String> {
    let mut merged = String::new();
    let mut in_t = false;
    let mut has_t = false;

    for ev in events {
        match ev {
            Event::Start(s) if local_name(s.name().as_ref()) == b"t" => {
                in_t = true;
                has_t = true;
            }
            Event::End(e) if local_name(e.name().as_ref()) == b"t" => {
                in_t = false;
            }
            Event::Text(t) if in_t => {
                if let Ok(u) = t.unescape() {
                    merged.push_str(&u);
                }
            }
            _ => {}
        }
    }

    if !has_t {
        for ev in events {
            writer
                .write_event(ev.clone())
                .map_err(|e| format!("写入段落失败: {e}"))?;
        }
        return Ok(());
    }

    let transformed = transform_fn(&merged);
    if transformed == merged {
        for ev in events {
            writer
                .write_event(ev.clone())
                .map_err(|e| format!("写入未变更段落失败: {e}"))?;
        }
        return Ok(());
    }

    let mut wrote_first_t = false;
    let mut inside_t = false;

    for ev in events {
        match ev {
            Event::Start(s) if local_name(s.name().as_ref()) == b"t" => {
                inside_t = true;
                if !wrote_first_t {
                    let tag_name = String::from_utf8_lossy(s.name().as_ref()).to_string();
                    let mut elem = BytesStart::new(tag_name);
                    elem.push_attribute(("xml:space", "preserve"));
                    writer
                        .write_event(Event::Start(elem))
                        .map_err(|e| e.to_string())?;
                    writer
                        .write_event(Event::Text(BytesText::new(&transformed)))
                        .map_err(|e| e.to_string())?;
                    wrote_first_t = true;
                } else {
                    writer
                        .write_event(ev.clone())
                        .map_err(|e| e.to_string())?;
                }
            }
            Event::Text(_) if inside_t => {
                // Already emitted merged transformed text in the first <w:t>.
            }
            Event::End(e) if local_name(e.name().as_ref()) == b"t" => {
                inside_t = false;
                writer
                    .write_event(Event::End(e.clone()))
                    .map_err(|e| e.to_string())?;
            }
            _ => {
                writer
                    .write_event(ev.clone())
                    .map_err(|e| e.to_string())?;
            }
        }
    }

    Ok(())
}

pub fn transform_docx_file(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<(), String> {
    let src = File::open(source_path).map_err(|e| format!("打开源 DOCX 失败: {e}"))?;
    let mut archive = ZipArchive::new(src).map_err(|e| format!("解压源 DOCX 失败: {e}"))?;

    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
    }
    let out_file = File::create(output_path).map_err(|e| format!("创建目标 DOCX 失败: {e}"))?;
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

        if is_word_xml_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_word_xml(&xml, transform_fn)?;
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
