use crate::domain::HiddenMetadataItem;
use crate::formats::docx::{
    compute_run_preserving_replacements, extract_xml_tag_values, scrub_app_properties_xml,
    scrub_core_properties_xml,
};
use crate::formats::links;
use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use std::collections::HashMap;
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

fn is_xlsx_drawing_part(name: &str) -> bool {
    name.starts_with("xl/drawings/") && name.ends_with(".xml")
}

fn is_xlsx_text_part(name: &str) -> bool {
    name == "xl/sharedStrings.xml"
        || (name.starts_with("xl/worksheets/sheet") && name.ends_with(".xml"))
        || is_xlsx_drawing_part(name)
}

fn is_xlsx_comment_part(name: &str) -> bool {
    name.starts_with("xl/comments") && name.ends_with(".xml")
}

pub fn inspect_xlsx_metadata(path: &Path) -> Result<Vec<HiddenMetadataItem>, String> {
    let file = File::open(path).map_err(|e| format!("打开 XLSX 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("解压 XLSX 失败: {e}"))?;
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

    if let Ok(mut entry) = archive.by_name("xl/workbook.xml") {
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_ok() {
            let mut reader = Reader::from_str(&xml);
            let mut custom_sheets = Vec::new();
            loop {
                match reader.read_event() {
                    Ok(Event::Empty(s)) | Ok(Event::Start(s))
                        if local_name(s.name().as_ref()) == b"sheet" =>
                    {
                        for attr in s.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == b"name" {
                                if let Ok(v) = attr.unescape_value() {
                                    let sheet_name = v.trim();
                                    let is_generic = sheet_name.starts_with("Sheet")
                                        && sheet_name[5..].chars().all(|c| c.is_ascii_digit());
                                    if !sheet_name.is_empty() && !is_generic {
                                        custom_sheets.push(sheet_name.to_string());
                                    }
                                }
                            }
                        }
                    }
                    Ok(Event::Eof) | Err(_) => break,
                    _ => {}
                }
            }
            if !custom_sheets.is_empty() {
                items.push(HiddenMetadataItem {
                    kind: "sheet_names".into(),
                    label: "工作表名".into(),
                    detail: format!("工作表名（{}）", custom_sheets.join("、")),
                });
            }
        }
    }

    let comment_parts: Vec<String> = (0..archive.len())
        .filter_map(|i| {
            let name = archive.by_index(i).ok()?.name().to_string();
            if is_xlsx_comment_part(&name) {
                Some(name)
            } else {
                None
            }
        })
        .collect();

    let mut total_comments = 0usize;
    for part in comment_parts {
        if let Ok(mut entry) = archive.by_name(&part) {
            let mut xml = String::new();
            if entry.read_to_string(&mut xml).is_ok() {
                let mut reader = Reader::from_str(&xml);
                loop {
                    match reader.read_event() {
                        Ok(Event::Start(s)) if local_name(s.name().as_ref()) == b"comment" => {
                            total_comments += 1;
                        }
                        Ok(Event::Eof) | Err(_) => break,
                        _ => {}
                    }
                }
            }
        }
    }
    if total_comments > 0 {
        items.push(HiddenMetadataItem {
            kind: "comments".into(),
            label: "批注".into(),
            detail: format!("批注 {total_comments} 条"),
        });
    }

    Ok(items)
}

fn extract_grouped_text(xml: &str, container_tag: &[u8]) -> Result<Vec<String>, String> {
    let mut reader = Reader::from_str(xml);
    let mut lines = Vec::new();
    let mut in_container = false;
    let mut in_t = false;
    let mut current = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(s)) => {
                let name = s.name();
                let ln = local_name(name.as_ref());
                if ln == container_tag {
                    in_container = true;
                    current.clear();
                } else if in_container && ln == b"t" {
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
                } else if ln == container_tag && in_container {
                    in_container = false;
                    if !current.trim().is_empty() {
                        lines.push(current.clone());
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 XLSX XML 失败: {e}")),
            _ => {}
        }
    }

    Ok(lines)
}

fn attr_value(start: &BytesStart, key: &[u8]) -> String {
    start
        .attributes()
        .flatten()
        .find(|a| a.key.as_ref() == key)
        .and_then(|a| a.unescape_value().ok().map(|v| v.into_owned()))
        .unwrap_or_default()
}

/// Text of a cell that keeps its value in `<v>`: formula results, and numbers long enough to be a
/// phone, ID or card number. Amounts and dates stored as numbers are left alone.
fn value_cell_text(cell_type: &str, value: &str) -> Option<String> {
    match cell_type {
        "str" => (!value.trim().is_empty()).then(|| value.to_string()),
        "" | "n" => {
            let value = value.trim();
            if (11..=19).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit()) {
                return Some(value.to_string());
            }
            // Excel writes long numbers as 1.10105194912310E+17.
            let n: f64 = value.parse().ok()?;
            (n.fract() == 0.0 && (1e10..1e19).contains(&n)).then(|| format!("{n:.0}"))
        }
        _ => None,
    }
}

/// Extracts every `<si>` entry from `xl/sharedStrings.xml`, keeping empty entries so indices match `<c t="s"><v>idx</v></c>`.
fn extract_shared_strings(xml: &str) -> Result<Vec<String>, String> {
    let mut reader = Reader::from_str(xml);
    let mut items = Vec::new();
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
                    items.push(std::mem::take(&mut current));
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 XLSX XML 失败: {e}")),
            _ => {}
        }
    }

    Ok(items)
}

fn parse_cell_col_index(cell_ref: &str) -> Option<usize> {
    let mut col = 0usize;
    let mut saw_letter = false;
    for b in cell_ref.bytes() {
        if b.is_ascii_alphabetic() {
            saw_letter = true;
            col = col * 26 + usize::from(b.to_ascii_uppercase() - b'A') + 1;
        } else {
            break;
        }
    }
    saw_letter.then_some(col - 1)
}

/// Worksheet rows in cell order, tab-aligned by column index so header-column relationships
/// (such as "姓名" -> "张三") are preserved for preview and heuristic detection.
fn extract_sheet_rows(
    xml: &str,
    shared_strings: &[String],
    used_shared: &mut [bool],
) -> Result<Vec<String>, String> {
    let mut reader = Reader::from_str(xml);
    let mut lines = Vec::new();
    let mut cell_type = String::new();
    let (mut inline, mut value) = (String::new(), String::new());
    let (mut in_t, mut in_v) = (false, false);
    let mut row_cells: Vec<(usize, String)> = Vec::new();
    let mut current_col = 0usize;
    let mut next_col = 0usize;

    loop {
        match reader.read_event() {
            Ok(Event::Start(s)) => match local_name(s.name().as_ref()) {
                b"row" => {
                    row_cells.clear();
                    next_col = 0;
                }
                b"c" => {
                    cell_type = attr_value(&s, b"t");
                    let cell_ref = attr_value(&s, b"r");
                    current_col = parse_cell_col_index(&cell_ref).unwrap_or(next_col);
                    next_col = current_col + 1;
                    inline.clear();
                    value.clear();
                }
                b"t" => in_t = true,
                b"v" => in_v = true,
                _ => {}
            },
            Ok(Event::Text(t)) if in_t || in_v => {
                if let Ok(u) = t.unescape() {
                    if in_t { &mut inline } else { &mut value }.push_str(&u);
                }
            }
            Ok(Event::End(e)) => match local_name(e.name().as_ref()) {
                b"t" => in_t = false,
                b"v" => in_v = false,
                b"c" => {
                    let resolved = if !inline.trim().is_empty() {
                        Some(inline.clone())
                    } else if cell_type == "s" {
                        value
                            .trim()
                            .parse::<usize>()
                            .ok()
                            .and_then(|idx| {
                                if let Some(flag) = used_shared.get_mut(idx) {
                                    *flag = true;
                                }
                                shared_strings.get(idx)
                            })
                            .filter(|s| !s.trim().is_empty())
                            .cloned()
                    } else {
                        value_cell_text(&cell_type, &value)
                    };
                    if let Some(text) = resolved {
                        let normalized = text.replace(['\t', '\r', '\n'], " ");
                        row_cells.push((current_col, normalized));
                    }
                }
                b"row" => {
                    if !row_cells.is_empty() {
                        let max_col = row_cells.iter().map(|(c, _)| *c).max().unwrap_or(0);
                        let mut cols = vec![String::new(); max_col + 1];
                        for (c, text) in row_cells.drain(..) {
                            cols[c] = text;
                        }
                        lines.push(cols.join("\t"));
                    }
                }
                _ => {}
            },
            Ok(Event::Eof) => return Ok(lines),
            Err(e) => return Err(format!("解析 XLSX XML 失败: {e}")),
            _ => {}
        }
    }
}

pub fn read_xlsx_text(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("打开 XLSX 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("解压 XLSX 失败: {e}"))?;

    let mut lines = Vec::new();
    let mut link_texts = Vec::new();
    let shared_strings = if let Ok(mut ss) = archive.by_name("xl/sharedStrings.xml") {
        let mut xml = String::new();
        ss.read_to_string(&mut xml).map_err(|e| e.to_string())?;
        extract_shared_strings(&xml)?
    } else {
        Vec::new()
    };
    let mut used_shared = vec![false; shared_strings.len()];

    let part_names: Vec<String> = (0..archive.len())
        .filter_map(|i| {
            let name = archive.by_index(i).ok()?.name().to_string();
            let is_sheet = name.starts_with("xl/worksheets/sheet") && name.ends_with(".xml");
            if is_sheet || is_xlsx_drawing_part(&name) || name.ends_with(".rels") {
                Some(name)
            } else {
                None
            }
        })
        .collect();

    let mut drawing_lines = Vec::new();
    for name in part_names {
        if let Ok(mut part) = archive.by_name(&name) {
            let mut xml = String::new();
            part.read_to_string(&mut xml).map_err(|e| e.to_string())?;
            link_texts.extend(links::collect_link_texts(&xml)?);
            if is_xlsx_drawing_part(&name) {
                for line in extract_grouped_text(&xml, b"p")? {
                    drawing_lines.push(format!("文本框：{}", line.trim()));
                }
            } else if !name.ends_with(".rels") {
                lines.extend(extract_sheet_rows(&xml, &shared_strings, &mut used_shared)?);
            }
        }
    }

    for (idx, s) in shared_strings.into_iter().enumerate() {
        if !used_shared[idx] && !s.trim().is_empty() {
            lines.push(s);
        }
    }

    lines.extend(drawing_lines);
    let hidden = links::hidden_link_lines(&link_texts, &lines.join("\n"));
    lines.extend(hidden);
    Ok(lines.join("\n"))
}

fn flush_xlsx_container(
    events: &[Event<'static>],
    transform_fn: &dyn Fn(&str) -> String,
    writer: &mut Writer<Cursor<Vec<u8>>>,
    preserve_space: bool,
) -> Result<(), String> {
    let mut t_runs: Vec<(usize, String)> = Vec::new();
    let mut active_start: Option<usize> = None;
    let mut active_text = String::new();

    for (idx, ev) in events.iter().enumerate() {
        match ev {
            Event::Start(s) if local_name(s.name().as_ref()) == b"t" => {
                active_start = Some(idx);
                active_text.clear();
            }
            Event::Text(t) if active_start.is_some() => {
                if let Ok(u) = t.unescape() {
                    active_text.push_str(&u);
                }
            }
            Event::End(e) if local_name(e.name().as_ref()) == b"t" => {
                if let Some(start_idx) = active_start.take() {
                    t_runs.push((start_idx, std::mem::take(&mut active_text)));
                }
            }
            _ => {}
        }
    }

    let run_texts: Vec<String> = t_runs.iter().map(|(_, t)| t.clone()).collect();
    let Some(updated_runs) = compute_run_preserving_replacements(&run_texts, transform_fn) else {
        for ev in events {
            writer.write_event(ev.clone()).map_err(|e| e.to_string())?;
        }
        return Ok(());
    };

    let mut replacement_by_start: HashMap<usize, String> = HashMap::new();
    for ((start_idx, old_text), new_text) in t_runs.into_iter().zip(updated_runs.into_iter()) {
        if new_text != old_text {
            replacement_by_start.insert(start_idx, new_text);
        }
    }

    let mut skipping_text = false;
    for (idx, ev) in events.iter().enumerate() {
        match ev {
            Event::Start(s) if local_name(s.name().as_ref()) == b"t" => {
                if let Some(new_text) = replacement_by_start.get(&idx) {
                    skipping_text = true;
                    let elem = if preserve_space {
                        let tag_name = String::from_utf8_lossy(s.name().as_ref()).to_string();
                        let mut e = BytesStart::new(tag_name);
                        e.push_attribute(("xml:space", "preserve"));
                        e
                    } else {
                        s.clone()
                    };
                    writer.write_event(Event::Start(elem)).map_err(|e| e.to_string())?;
                    if !new_text.is_empty() {
                        writer
                            .write_event(Event::Text(BytesText::new(new_text)))
                            .map_err(|e| e.to_string())?;
                    }
                } else {
                    skipping_text = false;
                    writer.write_event(Event::Start(s.clone())).map_err(|e| e.to_string())?;
                }
            }
            Event::Text(_) if skipping_text => {}
            Event::End(e) if local_name(e.name().as_ref()) == b"t" => {
                skipping_text = false;
                writer.write_event(Event::End(e.clone())).map_err(|e| e.to_string())?;
            }
            other => {
                writer.write_event(other.clone()).map_err(|e| e.to_string())?;
            }
        }
    }

    Ok(())
}

/// Writes one `<c>` cell. A redacted number becomes a text cell; a formula keeps its `<f>` and only
/// its stored result changes.
fn flush_xlsx_cell(
    events: &[Event<'static>],
    transform_fn: &dyn Fn(&str) -> String,
    writer: &mut Writer<Cursor<Vec<u8>>>,
) -> Result<(), String> {
    let Some(Event::Start(cell)) = events.first() else {
        return flush_xlsx_container(events, transform_fn, writer, true);
    };
    let is_tag = |name: &[u8], tag: &[u8]| local_name(name) == tag;
    let mut value = String::new();
    let mut in_v = false;
    let mut has_formula = false;
    for ev in events {
        match ev {
            Event::Start(s) if is_tag(s.name().as_ref(), b"v") => in_v = true,
            Event::End(e) if is_tag(e.name().as_ref(), b"v") => in_v = false,
            Event::Start(s) | Event::Empty(s) if is_tag(s.name().as_ref(), b"f") => has_formula = true,
            Event::Text(t) if in_v => value.push_str(&t.unescape().map_err(|e| e.to_string())?),
            _ => {}
        }
    }
    let replaced = value_cell_text(&attr_value(cell, b"t"), &value)
        .map(|text| (transform_fn(&text), text))
        .filter(|(new, old)| new != old);
    let Some((new_text, _)) = replaced else {
        return flush_xlsx_container(events, transform_fn, writer, true);
    };

    let cell_name = String::from_utf8_lossy(cell.name().as_ref()).into_owned();
    let prefix = &cell_name[..cell_name.len() - 1];
    let mut start = BytesStart::new(cell_name.as_str());
    start.extend_attributes(cell.attributes().flatten().filter(|a| a.key.as_ref() != b"t"));
    let is_result = has_formula || attr_value(cell, b"t") == "str";
    start.push_attribute(("t", if is_result { "str" } else { "inlineStr" }));

    let mut write = |ev: Event| writer.write_event(ev).map_err(|e| e.to_string());
    write(Event::Start(start))?;
    let mut in_v = false;
    for ev in &events[1..] {
        match ev {
            Event::Start(s) if is_tag(s.name().as_ref(), b"v") => {
                in_v = true;
                let tags: &[&str] = if is_result { &["v"] } else { &["is", "t"] };
                for tag in tags {
                    write(Event::Start(BytesStart::new(format!("{prefix}{tag}"))))?;
                }
                write(Event::Text(BytesText::new(&new_text)))?;
                for tag in tags.iter().rev() {
                    write(Event::End(BytesEnd::new(format!("{prefix}{tag}"))))?;
                }
            }
            Event::End(e) if is_tag(e.name().as_ref(), b"v") => in_v = false,
            _ if in_v => {}
            other => write(other.clone())?,
        }
    }
    Ok(())
}

/// Transforms shared strings, inline strings (including rich-text multi-`<t>` runs), formula results
/// identifier-like numbers and link addresses in XLSX XML. Other formulas and numbers stay untouched.
pub fn transform_xlsx_xml(xml: &str, transform_fn: &dyn Fn(&str) -> String) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut container_tag: Option<Vec<u8>> = None;
    let mut container_events: Vec<Event<'static>> = Vec::new();
    let mut standalone_in_t = false;
    let mut in_formula = false;

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => links::transform_link_event(e.into_owned(), transform_fn),
            Err(e) => return Err(format!("解析 XLSX XML 失败: {e}")),
        };
        let ev = match ev {
            Event::Text(t) if in_formula => {
                let formula = t.unescape().map_err(|e| e.to_string())?;
                let updated = links::transform_formula(&formula, transform_fn);
                if updated == formula { Event::Text(t) } else { Event::Text(BytesText::new(&updated).into_owned()) }
            }
            ev => {
                match &ev {
                    Event::Start(s) if local_name(s.name().as_ref()) == b"f" => in_formula = true,
                    Event::End(e) if local_name(e.name().as_ref()) == b"f" => in_formula = false,
                    _ => {}
                }
                ev
            }
        };

        if let Some(ref tag) = container_tag {
            let is_end = matches!(&ev, Event::End(e) if local_name(e.name().as_ref()) == tag.as_slice());
            container_events.push(ev);
            if is_end {
                if tag == b"c" {
                    flush_xlsx_cell(&container_events, transform_fn, &mut writer)?;
                } else {
                    flush_xlsx_container(&container_events, transform_fn, &mut writer, tag != b"p")?;
                }
                container_events.clear();
                container_tag = None;
            }
            continue;
        }

        match &ev {
            Event::Start(s) if matches!(local_name(s.name().as_ref()), b"si" | b"c" | b"p") => {
                container_tag = Some(local_name(s.name().as_ref()).to_vec());
                container_events.push(ev);
                continue;
            }
            Event::Start(s) if local_name(s.name().as_ref()) == b"t" => {
                standalone_in_t = true;
                writer.write_event(ev).map_err(|e| e.to_string())?;
                continue;
            }
            Event::End(e) if local_name(e.name().as_ref()) == b"t" => {
                standalone_in_t = false;
                writer.write_event(ev).map_err(|e| e.to_string())?;
                continue;
            }
            Event::Text(t) if standalone_in_t => {
                let raw = t.unescape().map_err(|e| e.to_string())?;
                let replaced = transform_fn(&raw);
                writer
                    .write_event(Event::Text(BytesText::new(&replaced)))
                    .map_err(|e| e.to_string())?;
                continue;
            }
            _ => {}
        }

        writer.write_event(ev).map_err(|e| e.to_string())?;
    }

    if !container_events.is_empty() {
        let preserve_space = container_tag.as_deref() != Some(b"p");
        flush_xlsx_container(&container_events, transform_fn, &mut writer, preserve_space)?;
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("XLSX UTF-8 编码失败: {e}"))
}

pub fn transform_xlsx_file(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<(), String> {
    transform_xlsx_file_with_options(source_path, output_path, transform_fn, true)
}

pub fn transform_xlsx_file_with_options(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
    scrub_metadata: bool,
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

        if is_xlsx_text_part(&name) || (scrub_metadata && is_xlsx_comment_part(&name)) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_xlsx_xml(&xml, transform_fn)?;
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if name.ends_with(".rels") {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = links::transform_rels_xml(&xml, transform_fn)?;
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if scrub_metadata && name == "docProps/core.xml" {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_core_properties_xml(&xml)?;
            zip_writer
                .write_all(scrubbed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if scrub_metadata && name == "docProps/app.xml" {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_app_properties_xml(&xml)?;
            zip_writer
                .write_all(scrubbed.as_bytes())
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
