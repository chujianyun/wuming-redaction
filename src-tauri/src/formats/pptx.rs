use crate::domain::HiddenMetadataItem;
use crate::formats::docx::{
    compute_run_preserving_replacements, extract_xml_tag_values, is_docx_thumbnail_part,
    scrub_app_properties_xml, scrub_core_properties_xml, scrub_custom_properties_xml,
    strip_thumbnail_relationship,
};
use crate::formats::{exif, links, xlsx, OfficeTransformOptions, OfficeTransformStats};
use crate::formats::docx;
use crate::redactor::table_fields::TableField;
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

fn is_slide_part(name: &str) -> bool {
    name.starts_with("ppt/slides/slide") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_notes_part(name: &str) -> bool {
    name.starts_with("ppt/notesSlides/notesSlide")
        && name.ends_with(".xml")
        && !name.contains("/_rels/")
}

fn is_comment_part(name: &str) -> bool {
    name.starts_with("ppt/comments/") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_master_or_layout_part(name: &str) -> bool {
    (name.starts_with("ppt/slideMasters/")
        || name.starts_with("ppt/slideLayouts/")
        || name.starts_with("ppt/notesMasters/")
        || name.starts_with("ppt/handoutMasters/"))
        && name.ends_with(".xml")
        && !name.contains("/_rels/")
}

fn is_diagram_part(name: &str) -> bool {
    name.starts_with("ppt/diagrams/") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_chart_part(name: &str) -> bool {
    name.starts_with("ppt/charts/chart") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_pptx_embedded_xlsx_part(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("ppt/embeddings/") && lower.ends_with(".xlsx")
}

fn is_pptx_media_part(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("ppt/media/") && !lower.ends_with('/')
}

fn is_core_props_part(name: &str) -> bool {
    name == "docProps/core.xml"
}

fn is_app_props_part(name: &str) -> bool {
    name == "docProps/app.xml"
}

fn is_custom_props_part(name: &str) -> bool {
    name == "docProps/custom.xml"
}

fn is_comment_authors_part(name: &str) -> bool {
    name == "ppt/commentAuthors.xml" || name == "ppt/authors.xml"
}

/// Counts embedded media entries (`ppt/media/*`) without decompressing.
pub fn count_pptx_images(path: &Path) -> usize {
    let Ok(file) = File::open(path) else {
        return 0;
    };
    let Ok(archive) = ZipArchive::new(file) else {
        return 0;
    };
    (0..archive.len())
        .filter_map(|i| archive.name_for_index(i))
        .filter(|name| is_pptx_media_part(name))
        .count()
}

/// Extracts trailing numeric index from paths like `ppt/slides/slide12.xml` for natural ordering.
fn part_number(name: &str) -> usize {
    let stem = name
        .rsplit('/')
        .next()
        .unwrap_or(name)
        .trim_end_matches(".xml");
    let digits: String = stem
        .chars()
        .rev()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    digits.parse::<usize>().unwrap_or(usize::MAX)
}

pub(crate) fn extract_drawingml_paragraphs(xml: &str) -> Result<Vec<String>, String> {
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
                } else if in_p && ln == b"br" {
                    current_p.push('\n');
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.name();
                let ln = local_name(name.as_ref());
                if in_p && ln == b"br" {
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
                    if !current_p.trim().is_empty() {
                        paragraphs.push(current_p.clone());
                    }
                    current_p.clear();
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 PPTX XML 失败: {e}")),
            _ => {}
        }
    }

    Ok(paragraphs)
}

fn extract_comment_texts(xml: &str) -> Result<Vec<String>, String> {
    let mut reader = Reader::from_str(xml);
    let mut comments = Vec::new();
    let mut in_text = false;
    let mut current = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                if local_name(e.name().as_ref()) == b"text" {
                    in_text = true;
                    current.clear();
                }
            }
            Ok(Event::Text(e)) if in_text => {
                let unescaped = e.unescape().map_err(|err| format!("XML 解码失败: {err}"))?;
                current.push_str(&unescaped);
            }
            Ok(Event::End(e)) => {
                if local_name(e.name().as_ref()) == b"text" && in_text {
                    in_text = false;
                    let trimmed = current.trim();
                    if !trimmed.is_empty() {
                        comments.push(trimmed.to_string());
                    }
                    current.clear();
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 PPTX 批注 XML 失败: {e}")),
            _ => {}
        }
    }

    Ok(comments)
}

pub(crate) fn extract_chart_texts(xml: &str) -> Result<Vec<String>, String> {
    let mut lines = extract_drawingml_paragraphs(xml)?;
    let mut reader = Reader::from_str(xml);
    let mut str_context_depth = 0usize;
    let mut in_v = false;
    let mut current = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = e.name();
                let ln = local_name(name.as_ref());
                if matches!(ln, b"strCache" | b"strLit" | b"tx") {
                    str_context_depth += 1;
                } else if str_context_depth > 0 && ln == b"v" {
                    in_v = true;
                    current.clear();
                }
            }
            Ok(Event::Text(e)) if in_v => {
                let unescaped = e.unescape().map_err(|err| format!("XML 解码失败: {err}"))?;
                current.push_str(&unescaped);
            }
            Ok(Event::End(e)) => {
                let name = e.name();
                let ln = local_name(name.as_ref());
                if ln == b"v" && in_v {
                    in_v = false;
                    let trimmed = current.trim();
                    if !trimmed.is_empty() {
                        lines.push(trimmed.to_string());
                    }
                    current.clear();
                } else if matches!(ln, b"strCache" | b"strLit" | b"tx") && str_context_depth > 0 {
                    str_context_depth -= 1;
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 PPTX 图表 XML 失败: {e}")),
            _ => {}
        }
    }

    Ok(lines)
}

fn is_pptx_boilerplate_placeholder(s: &str) -> bool {
    let t = s.trim();
    t.is_empty()
        || t.starts_with("单击此处编辑母版")
        || t.starts_with("单击此处添加")
        || t.starts_with("Click to edit Master")
        || t.starts_with("Click to add ")
        || matches!(t, "第 一 级" | "第二级" | "第三级" | "第四级" | "第五级" | "Second level" | "Third level" | "Fourth level" | "Fifth level")
}

fn is_short_slide_number(s: &str) -> bool {
    let t = s.trim();
    !t.is_empty() && t.len() <= 4 && t.chars().all(|c| c.is_ascii_digit())
}

pub fn read_pptx_text(path: &Path) -> Result<String, String> {
    read_pptx_content(path).map(|(text, _)| text)
}

/// Text plus the labelled values of its tables.
pub fn read_pptx_content(path: &Path) -> Result<(String, Vec<TableField>), String> {
    let mut fields = Vec::new();
    let file = File::open(path).map_err(|e| format!("打开 PPTX 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("解压 PPTX 失败: {e}"))?;

    let mut slide_names = Vec::new();
    let mut master_names = Vec::new();
    let mut notes_names = Vec::new();
    let mut comment_names = Vec::new();
    let mut diagram_names = Vec::new();
    let mut chart_names = Vec::new();
    let mut embedded_xlsx_names = Vec::new();
    let mut rels_names = Vec::new();

    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        if is_slide_part(&name) {
            slide_names.push(name);
        } else if is_master_or_layout_part(&name) {
            master_names.push(name);
        } else if is_notes_part(&name) {
            notes_names.push(name);
        } else if is_comment_part(&name) {
            comment_names.push(name);
        } else if is_diagram_part(&name) {
            diagram_names.push(name);
        } else if is_chart_part(&name) {
            chart_names.push(name);
        } else if is_pptx_embedded_xlsx_part(&name) {
            embedded_xlsx_names.push(name);
        } else if name.ends_with(".rels") {
            rels_names.push(name);
        }
    }

    slide_names.sort_by_key(|n| (part_number(n), n.clone()));
    master_names.sort_by_key(|n| (part_number(n), n.clone()));
    notes_names.sort_by_key(|n| (part_number(n), n.clone()));
    comment_names.sort_by_key(|n| (part_number(n), n.clone()));
    diagram_names.sort_by_key(|n| (part_number(n), n.clone()));
    chart_names.sort_by_key(|n| (part_number(n), n.clone()));

    let mut blocks = Vec::new();
    let mut link_texts = Vec::new();

    for name in &slide_names {
        let mut entry = archive.by_name(name).map_err(|e| e.to_string())?;
        let mut xml = String::new();
        entry
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取 {name} 失败: {e}"))?;
        link_texts.extend(links::collect_link_texts(&xml)?);
        fields.extend(docx::table_fields_in_xml(&xml)?);
        let paragraphs = extract_drawingml_paragraphs(&xml)?;
        if !paragraphs.is_empty() {
            let num = part_number(name);
            let header = if num == usize::MAX {
                "【幻灯片】".to_string()
            } else {
                format!("【第 {num} 页】")
            };
            blocks.push(format!("{header}\n{}", paragraphs.join("\n")));
        }
    }

    for name in &notes_names {
        let mut entry = archive.by_name(name).map_err(|e| e.to_string())?;
        let mut xml = String::new();
        entry
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取 {name} 失败: {e}"))?;
        link_texts.extend(links::collect_link_texts(&xml)?);
        let paragraphs = extract_drawingml_paragraphs(&xml)?;
        let filtered: Vec<String> = paragraphs
            .into_iter()
            .filter(|p| !is_short_slide_number(p))
            .collect();
        if !filtered.is_empty() {
            let num = part_number(name);
            let header = if num == usize::MAX {
                "演讲者备注：".to_string()
            } else {
                format!("【第 {num} 页备注】")
            };
            blocks.push(format!("{header}\n{}", filtered.join("\n")));
        }
    }

    for name in &diagram_names {
        let mut entry = archive.by_name(name).map_err(|e| e.to_string())?;
        let mut xml = String::new();
        entry
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取 {name} 失败: {e}"))?;
        link_texts.extend(links::collect_link_texts(&xml)?);
        let paragraphs = extract_drawingml_paragraphs(&xml)?;
        if !paragraphs.is_empty() {
            blocks.push(format!("图示文字：\n{}", paragraphs.join("\n")));
        }
    }

    for name in &chart_names {
        let mut entry = archive.by_name(name).map_err(|e| e.to_string())?;
        let mut xml = String::new();
        entry
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取 {name} 失败: {e}"))?;
        link_texts.extend(links::collect_link_texts(&xml)?);
        let texts = extract_chart_texts(&xml)?;
        if !texts.is_empty() {
            blocks.push(format!("图表文字：\n{}", texts.join("\n")));
        }
    }

    for name in &comment_names {
        let mut entry = archive.by_name(name).map_err(|e| e.to_string())?;
        let mut xml = String::new();
        entry
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取 {name} 失败: {e}"))?;
        let comments = extract_comment_texts(&xml)?;
        let modern_comments = extract_drawingml_paragraphs(&xml)?;
        for comment in comments.into_iter().chain(modern_comments.into_iter()) {
            blocks.push(format!("批注：{comment}"));
        }
    }

    for name in &master_names {
        let mut entry = archive.by_name(name).map_err(|e| e.to_string())?;
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_ok() {
            link_texts.extend(links::collect_link_texts(&xml)?);
            let paragraphs: Vec<String> = extract_drawingml_paragraphs(&xml)?
                .into_iter()
                .filter(|p| !is_pptx_boilerplate_placeholder(p) && !is_short_slide_number(p))
                .collect();
            if !paragraphs.is_empty() {
                blocks.push(format!("母版与版式：\n{}", paragraphs.join("\n")));
            }
        }
    }

    for name in &embedded_xlsx_names {
        let mut entry = archive.by_name(name).map_err(|e| e.to_string())?;
        let mut buf = Vec::new();
        if entry.read_to_end(&mut buf).is_ok() {
            if let Ok((embedded_text, embedded_fields)) = xlsx::read_xlsx_bytes_text(&buf) {
                fields.extend(embedded_fields);
                let trimmed = embedded_text.trim();
                if !trimmed.is_empty() {
                    blocks.push(format!("内嵌图表源表：\n{trimmed}"));
                }
            }
        }
    }

    for name in &rels_names {
        let mut entry = archive.by_name(name).map_err(|e| e.to_string())?;
        let mut xml = String::new();
        entry
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取 {name} 失败: {e}"))?;
        link_texts.extend(links::collect_link_texts(&xml)?);
    }

    let joined = blocks.join("\n\n");
    let hidden = links::hidden_link_lines(&link_texts, &joined);
    if !hidden.is_empty() {
        blocks.push(hidden.join("\n"));
    }

    Ok((blocks.join("\n\n"), fields))
}

enum ParagraphItem {
    Ev(Event<'static>),
    RawXml(Vec<u8>),
}

/// Transforms all `<a:p>` paragraphs in a DrawingML XML part (slides, notes, diagrams) by merging
/// cross-`<a:t>` runs per inline segment (preserving `<a:br/>`, `<a:tab/>`, and run styles).
pub fn transform_drawingml_xml(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut p_stack: Vec<Vec<ParagraphItem>> = Vec::new();

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => links::transform_link_event(e.into_owned(), transform_fn),
            Err(e) => return Err(format!("解析 PPTX XML 失败: {e}")),
        };

        let is_p_start = matches!(&ev, Event::Start(s) if local_name(s.name().as_ref()) == b"p");
        let is_p_end = matches!(&ev, Event::End(e) if local_name(e.name().as_ref()) == b"p");

        if is_p_start {
            p_stack.push(vec![ParagraphItem::Ev(ev)]);
            continue;
        }

        if is_p_end {
            if let Some(mut items) = p_stack.pop() {
                items.push(ParagraphItem::Ev(ev));
                let rendered = render_paragraph_items(&items, transform_fn)?;
                if let Some(parent) = p_stack.last_mut() {
                    parent.push(ParagraphItem::RawXml(rendered));
                } else {
                    writer
                        .get_mut()
                        .write_all(&rendered)
                        .map_err(|e| e.to_string())?;
                }
                continue;
            }
        }

        if let Some(top) = p_stack.last_mut() {
            top.push(ParagraphItem::Ev(ev));
        } else {
            writer.write_event(ev).map_err(|e| e.to_string())?;
        }
    }

    for items in p_stack {
        let rendered = render_paragraph_items(&items, transform_fn)?;
        writer
            .get_mut()
            .write_all(&rendered)
            .map_err(|e| e.to_string())?;
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("PPTX XML UTF-8 编码失败: {e}"))
}

fn render_paragraph_items(
    items: &[ParagraphItem],
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<Vec<u8>, String> {
    struct RunSlot {
        start_idx: usize,
        end_idx: usize,
        text: String,
    }

    let mut segments: Vec<Vec<RunSlot>> = Vec::new();
    let mut current_seg: Vec<RunSlot> = Vec::new();
    let mut i = 0usize;

    while i < items.len() {
        match &items[i] {
            ParagraphItem::RawXml(_) => {
                if !current_seg.is_empty() {
                    segments.push(std::mem::take(&mut current_seg));
                }
                i += 1;
            }
            ParagraphItem::Ev(Event::Empty(e) | Event::Start(e))
                if matches!(local_name(e.name().as_ref()), b"br" | b"tab") =>
            {
                if !current_seg.is_empty() {
                    segments.push(std::mem::take(&mut current_seg));
                }
                i += 1;
            }
            ParagraphItem::Ev(Event::Start(s)) if local_name(s.name().as_ref()) == b"t" => {
                let start_idx = i;
                let mut text = String::new();
                i += 1;
                while i < items.len() {
                    match &items[i] {
                        ParagraphItem::Ev(Event::Text(t)) => {
                            let unescaped =
                                t.unescape().map_err(|err| format!("XML 解码失败: {err}"))?;
                            text.push_str(&unescaped);
                            i += 1;
                        }
                        ParagraphItem::Ev(Event::CData(c)) => {
                            let s = std::str::from_utf8(c.as_ref())
                                .map_err(|err| format!("XML CDATA UTF-8 失败: {err}"))?;
                            text.push_str(s);
                            i += 1;
                        }
                        ParagraphItem::Ev(Event::End(end_ev))
                            if local_name(end_ev.name().as_ref()) == b"t" =>
                        {
                            current_seg.push(RunSlot {
                                start_idx,
                                end_idx: i,
                                text,
                            });
                            i += 1;
                            break;
                        }
                        _ => {
                            i += 1;
                        }
                    }
                }
            }
            _ => {
                i += 1;
            }
        }
    }
    if !current_seg.is_empty() {
        segments.push(current_seg);
    }

    let mut slot_overrides: Vec<(usize, usize, String)> = Vec::new();
    for seg in &segments {
        let run_texts: Vec<String> = seg.iter().map(|s| s.text.clone()).collect();
        if let Some(new_texts) = compute_run_preserving_replacements(&run_texts, transform_fn) {
            for (slot, new_text) in seg.iter().zip(new_texts.into_iter()) {
                if new_text != slot.text {
                    slot_overrides.push((slot.start_idx, slot.end_idx, new_text));
                }
            }
        }
    }

    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut idx = 0usize;
    let mut ov_cursor = 0usize;

    while idx < items.len() {
        if ov_cursor < slot_overrides.len() && idx == slot_overrides[ov_cursor].0 {
            let (start_idx, end_idx, ref new_text) = slot_overrides[ov_cursor];
            if let ParagraphItem::Ev(Event::Start(s)) = &items[start_idx] {
                writer
                    .write_event(Event::Start(s.clone()))
                    .map_err(|e| e.to_string())?;
            }
            writer
                .write_event(Event::Text(BytesText::new(new_text)))
                .map_err(|e| e.to_string())?;
            if let ParagraphItem::Ev(Event::End(end_ev)) = &items[end_idx] {
                writer
                    .write_event(Event::End(end_ev.clone()))
                    .map_err(|e| e.to_string())?;
            }
            idx = end_idx + 1;
            ov_cursor += 1;
            continue;
        }

        match &items[idx] {
            ParagraphItem::Ev(ev) => {
                writer.write_event(ev.clone()).map_err(|e| e.to_string())?;
            }
            ParagraphItem::RawXml(bytes) => {
                writer
                    .get_mut()
                    .write_all(bytes)
                    .map_err(|e| e.to_string())?;
            }
        }
        idx += 1;
    }

    Ok(writer.into_inner().into_inner())
}

fn transform_comment_xml(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut in_text = false;
    let mut buf = String::new();

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 PPTX 批注 XML 失败: {e}")),
        };
        match ev {
            Event::Start(ref s) if local_name(s.name().as_ref()) == b"text" => {
                in_text = true;
                buf.clear();
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::Text(ref t) if in_text => {
                let unescaped = t.unescape().map_err(|err| format!("XML 解码失败: {err}"))?;
                buf.push_str(&unescaped);
            }
            Event::End(ref e) if local_name(e.name().as_ref()) == b"text" && in_text => {
                in_text = false;
                let replaced = transform_fn(&buf);
                writer
                    .write_event(Event::Text(BytesText::new(&replaced)))
                    .map_err(|err| err.to_string())?;
                writer.write_event(ev).map_err(|err| err.to_string())?;
            }
            other => {
                writer.write_event(other).map_err(|e| e.to_string())?;
            }
        }
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("PPTX 批注 UTF-8 编码失败: {e}"))
}

pub(crate) fn transform_chart_xml(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<String, String> {
    transform_chart_xml_with_renames(xml, transform_fn, &[])
}

pub(crate) fn transform_chart_xml_with_renames(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
    sheet_renames: &[(String, String)],
) -> Result<String, String> {
    let drawing_done = transform_drawingml_xml(xml, transform_fn)?;
    let mut reader = Reader::from_str(&drawing_done);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut str_context_depth = 0usize;
    let mut in_v = false;
    let mut in_f = false;
    let mut buf = String::new();

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 PPTX 图表 XML 失败: {e}")),
        };
        match ev {
            Event::Start(ref s) => {
                let name = s.name();
                let ln = local_name(name.as_ref());
                if matches!(ln, b"strCache" | b"strLit" | b"tx") {
                    str_context_depth += 1;
                } else if str_context_depth > 0 && ln == b"v" {
                    in_v = true;
                    buf.clear();
                } else if ln == b"f" {
                    in_f = true;
                    buf.clear();
                }
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::Text(ref t) if in_v || in_f => {
                let unescaped = t.unescape().map_err(|err| format!("XML 解码失败: {err}"))?;
                buf.push_str(&unescaped);
            }
            Event::End(ref e) => {
                let name = e.name();
                let ln = local_name(name.as_ref());
                if ln == b"v" && in_v {
                    in_v = false;
                    let replaced = transform_fn(&buf);
                    writer
                        .write_event(Event::Text(BytesText::new(&replaced)))
                        .map_err(|err| err.to_string())?;
                } else if ln == b"f" && in_f {
                    in_f = false;
                    let replaced = if !sheet_renames.is_empty() {
                        xlsx::rewrite_sheet_refs_in_formula(&buf, sheet_renames)
                    } else if let Some((sheet_part, rest)) = buf.split_once('!') {
                        let new_sheet = transform_fn(sheet_part);
                        if new_sheet != sheet_part {
                            format!("{new_sheet}!{rest}")
                        } else {
                            buf.clone()
                        }
                    } else {
                        buf.clone()
                    };
                    writer
                        .write_event(Event::Text(BytesText::new(&replaced)))
                        .map_err(|err| err.to_string())?;
                } else if matches!(ln, b"strCache" | b"strLit" | b"tx") && str_context_depth > 0 {
                    str_context_depth -= 1;
                }
                writer.write_event(ev).map_err(|err| err.to_string())?;
            }
            other => {
                writer.write_event(other).map_err(|e| e.to_string())?;
            }
        }
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("PPTX 图表 UTF-8 编码失败: {e}"))
}

fn scrub_comment_authors_xml(xml: &str) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 commentAuthors.xml 失败: {e}")),
        };
        match ev {
            Event::Empty(s) if matches!(local_name(s.name().as_ref()), b"cmAuthor" | b"author") => {
                let mut out = quick_xml::events::BytesStart::new(
                    String::from_utf8_lossy(s.name().as_ref()).into_owned(),
                );
                for a in s.attributes().flatten() {
                    let key = local_name(a.key.as_ref());
                    let kname = String::from_utf8_lossy(a.key.as_ref()).into_owned();
                    if key == b"name" {
                        out.push_attribute((kname.as_str(), "Author"));
                    } else if key == b"initials" {
                        out.push_attribute((kname.as_str(), "A"));
                    } else if matches!(key, b"userId" | b"providerId") {
                        out.push_attribute((kname.as_str(), ""));
                    } else {
                        out.push_attribute(a);
                    }
                }
                writer.write_event(Event::Empty(out)).map_err(|e| e.to_string())?;
            }
            Event::Start(s) if matches!(local_name(s.name().as_ref()), b"cmAuthor" | b"author") => {
                let mut out = quick_xml::events::BytesStart::new(
                    String::from_utf8_lossy(s.name().as_ref()).into_owned(),
                );
                for a in s.attributes().flatten() {
                    let key = local_name(a.key.as_ref());
                    let kname = String::from_utf8_lossy(a.key.as_ref()).into_owned();
                    if key == b"name" {
                        out.push_attribute((kname.as_str(), "Author"));
                    } else if key == b"initials" {
                        out.push_attribute((kname.as_str(), "A"));
                    } else if matches!(key, b"userId" | b"providerId") {
                        out.push_attribute((kname.as_str(), ""));
                    } else {
                        out.push_attribute(a);
                    }
                }
                writer.write_event(Event::Start(out)).map_err(|e| e.to_string())?;
            }
            other => {
                writer.write_event(other).map_err(|e| e.to_string())?;
            }
        }
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("commentAuthors.xml UTF-8 编码失败: {e}"))
}

pub fn inspect_pptx_metadata(path: &Path) -> Result<Vec<HiddenMetadataItem>, String> {
    let file = File::open(path).map_err(|e| format!("打开 PPTX 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("解压 PPTX 失败: {e}"))?;
    let mut items = Vec::new();

    if let Ok(mut entry) = archive.by_name("docProps/core.xml") {
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_ok() {
            items.extend(extract_xml_tag_values(
                &xml,
                &[
                    (b"creator", "author", "作者"),
                    (b"lastModifiedBy", "last_modified_by", "最后修改人"),
                    (b"title", "title", "标题"),
                    (b"subject", "subject", "主题"),
                    (b"keywords", "keywords", "关键词"),
                ],
            ));
        }
    }

    if let Ok(mut entry) = archive.by_name("docProps/app.xml") {
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_ok() {
            items.extend(extract_xml_tag_values(
                &xml,
                &[(b"Company", "company", "公司"), (b"Manager", "manager", "经理")],
            ));
        }
    }

    let mut notes_count = 0usize;
    let mut comment_count = 0usize;
    let mut embedded_xlsx_count = 0usize;
    let mut master_count = 0usize;
    let mut has_thumbnail = false;
    let mut has_custom_props = false;
    for i in 0..archive.len() {
        let mut entry = match archive.by_index(i) {
            Ok(e) => e,
            Err(_) => continue,
        };
        let name = entry.name().to_string();
        if is_docx_thumbnail_part(&name) {
            has_thumbnail = true;
            continue;
        }
        if is_custom_props_part(&name) {
            let mut xml = String::new();
            if entry.read_to_string(&mut xml).is_ok() && xml.contains("<property") {
                has_custom_props = true;
            }
            continue;
        }
        if is_pptx_embedded_xlsx_part(&name) {
            embedded_xlsx_count += 1;
            continue;
        }
        if is_master_or_layout_part(&name) {
            master_count += 1;
            continue;
        }
        if is_notes_part(&name) {
            let mut xml = String::new();
            if entry.read_to_string(&mut xml).is_ok() {
                if let Ok(paras) = extract_drawingml_paragraphs(&xml) {
                    if paras.iter().any(|p| !is_short_slide_number(p)) {
                        notes_count += 1;
                    }
                }
            }
        } else if is_comment_part(&name) {
            let mut xml = String::new();
            if entry.read_to_string(&mut xml).is_ok() {
                if let Ok(comments) = extract_comment_texts(&xml) {
                    comment_count += comments.len();
                }
                if let Ok(modern) = extract_drawingml_paragraphs(&xml) {
                    comment_count += modern.len();
                }
            }
        }
    }

    if notes_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "notes".into(),
            label: "演讲者备注".into(),
            detail: format!("演讲者备注 {notes_count} 页"),
        });
    }
    if comment_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "comments".into(),
            label: "批注".into(),
            detail: format!("批注 {comment_count} 条"),
        });
    }
    if embedded_xlsx_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "embedded_xlsx".into(),
            label: "内嵌图表源表".into(),
            detail: format!("内嵌图表源表 {embedded_xlsx_count} 份（embeddings/*.xlsx）"),
        });
    }
    if master_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "slide_masters".into(),
            label: "母版/版式".into(),
            detail: format!("幻灯片母版/版式 {master_count} 处"),
        });
    }
    if has_custom_props {
        items.push(HiddenMetadataItem {
            kind: "custom_prop".into(),
            label: "自定义属性".into(),
            detail: "自定义文档属性".into(),
        });
    }
    if has_thumbnail {
        items.push(HiddenMetadataItem {
            kind: "thumbnail".into(),
            label: "缩略图".into(),
            detail: "文档缩略图".into(),
        });
    }

    Ok(items)
}

pub fn transform_pptx_file_with_options(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
    scrub_metadata: bool,
) -> Result<(), String> {
    transform_pptx_file_with_full_options(
        source_path,
        output_path,
        transform_fn,
        OfficeTransformOptions::for_redaction(scrub_metadata),
    )
    .map(|_| ())
}

pub fn transform_pptx_file_with_full_options(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
    opts: OfficeTransformOptions,
) -> Result<OfficeTransformStats, String> {
    let src = File::open(source_path).map_err(|e| format!("打开源 PPTX 失败: {e}"))?;
    let mut archive = ZipArchive::new(src).map_err(|e| format!("解压源 PPTX 失败: {e}"))?;

    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
    }
    let out_file = File::create(output_path).map_err(|e| format!("创建目标 PPTX 失败: {e}"))?;
    let mut zip_writer = ZipWriter::new(out_file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut stats = OfficeTransformStats::default();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();

        if entry.is_dir() {
            zip_writer
                .add_directory(&name, options)
                .map_err(|e| e.to_string())?;
            continue;
        }

        if opts.scrub_metadata && is_docx_thumbnail_part(&name) {
            stats.scrubbed_metadata_count += 1;
            continue;
        }

        zip_writer
            .start_file(&name, options)
            .map_err(|e| e.to_string())?;

        if is_slide_part(&name)
            || is_notes_part(&name)
            || is_diagram_part(&name)
            || is_master_or_layout_part(&name)
        {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_drawingml_xml(&xml, transform_fn)?;
            if is_master_or_layout_part(&name) && transformed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if is_chart_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_chart_xml(&xml, transform_fn)?;
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if is_pptx_embedded_xlsx_part(&name) {
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            let (transformed, sub_stats) = xlsx::transform_xlsx_bytes(&buf, transform_fn, opts)?;
            stats.scrubbed_metadata_count += 1 + sub_stats.scrubbed_metadata_count;
            stats.stripped_exif_count += sub_stats.stripped_exif_count;
            stats.embedded_image_count += sub_stats.embedded_image_count;
            zip_writer
                .write_all(&transformed)
                .map_err(|e| e.to_string())?;
        } else if is_comment_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            // Modern comments use `<a:p>/<a:t>` or `<text>`; apply both safely.
            let step1 = transform_drawingml_xml(&xml, transform_fn)?;
            let transformed = transform_comment_xml(&step1, transform_fn)?;
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if name.ends_with(".rels") {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = links::transform_rels_xml(&xml, transform_fn)?;
            let final_rels = if opts.scrub_metadata && name == "_rels/.rels" {
                strip_thumbnail_relationship(&transformed)?
            } else {
                transformed
            };
            zip_writer
                .write_all(final_rels.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if opts.scrub_metadata && is_core_props_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_core_properties_xml(&xml)?;
            if scrubbed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(scrubbed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if opts.scrub_metadata && is_app_props_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_app_properties_xml(&xml)?;
            if scrubbed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(scrubbed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if opts.scrub_metadata && is_custom_props_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_custom_properties_xml(&xml)?;
            if scrubbed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(scrubbed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if opts.scrub_metadata && is_comment_authors_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_comment_authors_xml(&xml)?;
            if scrubbed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(scrubbed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if is_pptx_media_part(&name) {
            stats.embedded_image_count += 1;
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            if opts.scrub_metadata {
                let (cleaned, stripped) = exif::strip_image_metadata(&name, &buf);
                if stripped {
                    stats.stripped_exif_count += 1;
                }
                zip_writer.write_all(&cleaned).map_err(|e| e.to_string())?;
            } else {
                zip_writer.write_all(&buf).map_err(|e| e.to_string())?;
            }
        } else {
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            zip_writer.write_all(&buf).map_err(|e| e.to_string())?;
        }
    }

    zip_writer.finish().map_err(|e| e.to_string())?;
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn build_sample_pptx(path: &Path) {
        let file = File::create(path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

        zip.start_file("[Content_Types].xml", opts).unwrap();
        zip.write_all(br#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>
  <Override PartName="/ppt/comments/comment1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.comments+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>"#).unwrap();

        zip.start_file("ppt/slides/slide1.xml", opts).unwrap();
        zip.write_all(r#"<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:txBody>
          <a:p>
            <a:r><a:rPr b="1"/><a:t>汇报人：张</a:t></a:r>
            <a:r><a:t>三（星河科技有限公司）</a:t></a:r>
          </a:p>
          <a:p>
            <a:r><a:rPr><a:hlinkClick r:id="rId1" tooltip="联系 zhangsan@xinghe.cn"/></a:rPr><a:t>点击联系</a:t></a:r>
          </a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>"#.as_bytes()).unwrap();

        zip.start_file("ppt/slides/_rels/slide1.xml.rels", opts).unwrap();
        zip.write_all(r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="mailto:zhangsan@xinghe.cn" TargetMode="External"/>
</Relationships>"#.as_bytes()).unwrap();

        zip.start_file("ppt/notesSlides/notesSlide1.xml", opts).unwrap();
        zip.write_all(r#"<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:r><a:t>备注：张三电话 13800138000</a:t></a:r></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>"#.as_bytes()).unwrap();

        zip.start_file("ppt/comments/comment1.xml", opts).unwrap();
        zip.write_all(r#"<?xml version="1.0" encoding="UTF-8"?>
<p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cm authorId="0"><p:text>请张三核对金额</p:text></p:cm>
</p:cmLst>"#.as_bytes()).unwrap();

        zip.start_file("docProps/core.xml", opts).unwrap();
        zip.write_all(r#"<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:creator>张三</dc:creator>
</cp:coreProperties>"#.as_bytes()).unwrap();

        zip.finish().unwrap();
    }

    #[test]
    fn pptx_reads_redacts_and_restores_across_runs_notes_comments_and_links() {
        let dir = TempDir::new().unwrap();
        let src = dir.path().join("deck.pptx");
        let redacted = dir.path().join("deck_redacted.pptx");
        let restored = dir.path().join("deck_restored.pptx");
        build_sample_pptx(&src);

        let text = read_pptx_text(&src).unwrap();
        assert!(text.contains("汇报人：张三（星河科技有限公司）"));
        assert!(text.contains("备注：张三电话 13800138000"));
        assert!(text.contains("批注：请张三核对金额"));
        assert!(text.contains("zhangsan@xinghe.cn"));

        let meta = inspect_pptx_metadata(&src).unwrap();
        assert!(meta.iter().any(|m| m.kind == "author" && m.detail.contains("张三")));
        assert!(meta.iter().any(|m| m.kind == "notes"));
        assert!(meta.iter().any(|m| m.kind == "comments"));

        let redact_fn = |s: &str| {
            s.replace("张三", "〔人01〕")
                .replace("星河科技有限公司", "〔企01〕")
                .replace("13800138000", "〔电01〕")
                .replace("zhangsan@xinghe.cn", "〔邮01〕")
        };
        transform_pptx_file_with_options(&src, &redacted, &redact_fn, true).unwrap();

        let redacted_text = read_pptx_text(&redacted).unwrap();
        assert!(!redacted_text.contains("张三"));
        assert!(!redacted_text.contains("星河科技有限公司"));
        assert!(!redacted_text.contains("13800138000"));
        assert!(!redacted_text.contains("zhangsan@xinghe.cn"));
        assert!(redacted_text.contains("汇报人：〔人01〕（〔企01〕）"));
        assert!(redacted_text.contains("备注：〔人01〕电话 〔电01〕"));
        assert!(redacted_text.contains("批注：请〔人01〕核对金额"));

        // Core author metadata scrubbed
        let redacted_meta = inspect_pptx_metadata(&redacted).unwrap();
        assert!(!redacted_meta.iter().any(|m| m.kind == "author"));

        let restore_fn = |s: &str| {
            s.replace("〔人01〕", "张三")
                .replace("〔企01〕", "星河科技有限公司")
                .replace("〔电01〕", "13800138000")
                .replace("〔邮01〕", "zhangsan@xinghe.cn")
        };
        transform_pptx_file_with_options(&redacted, &restored, &restore_fn, false).unwrap();

        let restored_text = read_pptx_text(&restored).unwrap();
        assert!(restored_text.contains("汇报人：张三（星河科技有限公司）"));
        assert!(restored_text.contains("备注：张三电话 13800138000"));
        assert!(restored_text.contains("批注：请张三核对金额"));
        assert!(restored_text.contains("zhangsan@xinghe.cn"));
    }
}
