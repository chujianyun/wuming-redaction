use crate::domain::HiddenMetadataItem;
use crate::formats::links;
use quick_xml::events::{BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

fn is_word_xml_part(name: &str) -> bool {
    name == "word/document.xml"
        || name == "word/comments.xml"
        || name == "word/footnotes.xml"
        || name == "word/endnotes.xml"
        || (name.starts_with("word/header") && name.ends_with(".xml"))
        || (name.starts_with("word/footer") && name.ends_with(".xml"))
}

fn local_name(name: &[u8]) -> &[u8] {
    match name.iter().rposition(|&b| b == b':') {
        Some(pos) => &name[pos + 1..],
        None => name,
    }
}

/// Visible text, tracked deletion text, or the code of a field.
fn is_run_text(name: &[u8]) -> bool {
    matches!(local_name(name), b"t" | b"instrText" | b"delText")
}

fn extract_xml_paragraphs(xml: &str) -> Result<(Vec<String>, Vec<String>), String> {
    let mut reader = Reader::from_str(xml);
    let mut paragraphs = Vec::new();
    let mut deleted = Vec::new();
    // Use a stack so nested `<w:p>` inside text boxes (`<w:txbxContent>`) do not clobber or
    // prematurely terminate the enclosing paragraph.
    let mut p_stack: Vec<String> = Vec::new();
    let mut in_t = false;
    let mut del_depth = 0usize;
    let mut in_del_text = false;
    let mut current_del = String::new();

    let flush_del = |current_del: &mut String, deleted: &mut Vec<String>| {
        let trimmed = current_del.trim();
        if !trimmed.is_empty() {
            deleted.push(trimmed.to_string());
        }
        current_del.clear();
    };

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = e.name();
                let ln = local_name(name.as_ref());
                if ln == b"p" {
                    p_stack.push(String::new());
                } else if ln == b"del" {
                    if del_depth == 0 {
                        current_del.clear();
                    }
                    del_depth += 1;
                } else if !p_stack.is_empty() && ln == b"t" {
                    in_t = true;
                } else if !p_stack.is_empty() && ln == b"delText" {
                    in_del_text = true;
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.name();
                let ln = local_name(name.as_ref());
                if del_depth > 0 && matches!(ln, b"br" | b"cr" | b"tab") {
                    flush_del(&mut current_del, &mut deleted);
                } else if let Some(current_p) = p_stack.last_mut() {
                    if ln == b"br" || ln == b"cr" {
                        current_p.push('\n');
                    } else if ln == b"tab" {
                        current_p.push('\t');
                    }
                }
            }
            Ok(Event::Text(e)) => {
                if in_t {
                    if let Some(current_p) = p_stack.last_mut() {
                        let unescaped =
                            e.unescape().map_err(|err| format!("XML 解码失败: {err}"))?;
                        current_p.push_str(&unescaped);
                    }
                } else if in_del_text {
                    let unescaped = e.unescape().map_err(|err| format!("XML 解码失败: {err}"))?;
                    current_del.push_str(&unescaped);
                }
            }
            Ok(Event::End(e)) => {
                let name = e.name();
                let ln = local_name(name.as_ref());
                if ln == b"t" {
                    in_t = false;
                } else if ln == b"delText" {
                    in_del_text = false;
                } else if ln == b"del" {
                    if del_depth > 0 {
                        del_depth -= 1;
                        if del_depth == 0 {
                            flush_del(&mut current_del, &mut deleted);
                        }
                    }
                } else if ln == b"p" {
                    if let Some(completed_p) = p_stack.pop() {
                        paragraphs.push(completed_p);
                        if del_depth == 0 {
                            flush_del(&mut current_del, &mut deleted);
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 DOCX XML 失败: {e}")),
            _ => {}
        }
    }

    while let Some(remaining_p) = p_stack.pop() {
        paragraphs.push(remaining_p);
    }
    flush_del(&mut current_del, &mut deleted);

    Ok((paragraphs, deleted))
}

pub fn read_docx_text(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("打开 DOCX 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("解压 DOCX 失败: {e}"))?;

    let mut all_paragraphs = Vec::new();
    let mut all_deleted = Vec::new();
    let mut link_texts = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        let is_rels = name.ends_with(".rels");
        if !is_rels && !is_word_xml_part(&name) {
            continue;
        }
        let mut xml = String::new();
        entry
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取 {name} 失败: {e}"))?;
        link_texts.extend(links::collect_link_texts(&xml)?);
        if !is_rels {
            let (mut paragraphs, mut deleted) = extract_xml_paragraphs(&xml)?;
            all_paragraphs.append(&mut paragraphs);
            all_deleted.append(&mut deleted);
        }
    }

    for text in all_deleted {
        all_paragraphs.push(format!("已删除的修订：{text}"));
    }
    let hidden = links::hidden_link_lines(&link_texts, &all_paragraphs.join("\n"));
    all_paragraphs.extend(hidden);
    Ok(all_paragraphs.join("\n"))
}

enum ParagraphItem {
    Ev(Event<'static>),
    RawXml(Vec<u8>),
}

/// Computes per-run replacement text for a contiguous inline sequence of `<w:t>` runs.
/// Returns `None` when `transform_fn` leaves the merged text unchanged.
/// Untouched prefix/suffix runs keep their exact original text and XML styling.
pub(crate) fn compute_run_preserving_replacements(
    runs: &[String],
    transform_fn: &dyn Fn(&str) -> String,
) -> Option<Vec<String>> {
    if runs.is_empty() {
        return None;
    }

    let mut merged = String::new();
    let mut offsets: Vec<(usize, usize)> = Vec::with_capacity(runs.len());
    for r in runs {
        let start = merged.len();
        merged.push_str(r);
        offsets.push((start, merged.len()));
    }

    let transformed = transform_fn(&merged);
    if transformed == merged {
        return None;
    }

    let mut prefix_bytes = 0usize;
    for (c1, c2) in merged.chars().zip(transformed.chars()) {
        if c1 == c2 {
            prefix_bytes += c1.len_utf8();
        } else {
            break;
        }
    }

    let mut suffix_bytes = 0usize;
    for (c1, c2) in merged[prefix_bytes..]
        .chars()
        .rev()
        .zip(transformed[prefix_bytes..].chars().rev())
    {
        if c1 == c2 {
            suffix_bytes += c1.len_utf8();
        } else {
            break;
        }
    }

    let edit_start = prefix_bytes;
    let edit_end = merged.len() - suffix_bytes;
    let new_mid = &transformed[edit_start..transformed.len() - suffix_bytes];

    let (first_affected, last_affected) = if edit_start == edit_end {
        let idx = offsets
            .iter()
            .position(|&(_, re)| re >= edit_start)
            .unwrap_or(runs.len() - 1);
        (idx, idx)
    } else {
        let first = offsets
            .iter()
            .position(|&(_, re)| re > edit_start)
            .unwrap_or(runs.len() - 1);
        let last = offsets
            .iter()
            .rposition(|&(rs, _)| rs < edit_end)
            .unwrap_or(first)
            .max(first);
        (first, last)
    };

    let mut out = runs.to_vec();
    let kept_head = &merged[offsets[first_affected].0..edit_start];
    let kept_tail = &merged[edit_end..offsets[last_affected].1];

    if first_affected == last_affected {
        out[first_affected] = format!("{kept_head}{new_mid}{kept_tail}");
    } else {
        out[first_affected] = format!("{kept_head}{new_mid}");
        for slot in out.iter_mut().take(last_affected).skip(first_affected + 1) {
            slot.clear();
        }
        out[last_affected] = kept_tail.to_string();
    }

    Some(out)
}

fn scrub_author_attr_values(s: &BytesStart<'_>, targets: &[&[u8]]) -> Option<BytesStart<'static>> {
    let mut needs_scrub = false;
    for attr in s.attributes().flatten() {
        if targets.contains(&local_name(attr.key.as_ref())) {
            needs_scrub = true;
            break;
        }
    }
    if !needs_scrub {
        return None;
    }

    let tag_name = String::from_utf8_lossy(s.name().as_ref()).into_owned();
    let mut rebuilt = BytesStart::new(tag_name);
    for attr in s.attributes().flatten() {
        let key_str = String::from_utf8_lossy(attr.key.as_ref()).into_owned();
        if targets.contains(&local_name(attr.key.as_ref())) {
            rebuilt.push_attribute((key_str.as_str(), ""));
        } else {
            let val = attr
                .unescape_value()
                .map(|v| v.into_owned())
                .unwrap_or_else(|_| String::from_utf8_lossy(attr.value.as_ref()).into_owned());
            rebuilt.push_attribute((key_str.as_str(), val.as_str()));
        }
    }
    Some(rebuilt)
}

fn scrub_word_author_event(ev: Event<'static>) -> Event<'static> {
    const TARGETS: &[&[u8]] = &[b"author", b"initials"];
    match ev {
        Event::Start(s) => match scrub_author_attr_values(&s, TARGETS) {
            Some(rebuilt) => Event::Start(rebuilt),
            None => Event::Start(s),
        },
        Event::Empty(s) => match scrub_author_attr_values(&s, TARGETS) {
            Some(rebuilt) => Event::Empty(rebuilt),
            None => Event::Empty(s),
        },
        other => other,
    }
}

/// Transforms all `<w:p>` paragraphs in a Word XML part by merging cross-`<w:t>` runs per inline
/// segment (preserving `<w:br/>`, `<w:tab/>`, nested text-box `<w:p>`, and untouched run styles)
/// before applying `transform_fn`. Unchanged paragraphs keep their exact original XML untouched.
pub fn transform_word_xml(xml: &str, transform_fn: &dyn Fn(&str) -> String) -> Result<String, String> {
    transform_word_xml_with_options(xml, transform_fn, false)
}

pub fn transform_word_xml_with_options(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
    scrub_author_attrs: bool,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut p_stack: Vec<Vec<ParagraphItem>> = Vec::new();

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => {
                let ev = links::transform_link_event(e.into_owned(), transform_fn);
                if scrub_author_attrs {
                    scrub_word_author_event(ev)
                } else {
                    ev
                }
            }
            Err(e) => return Err(format!("解析 DOCX XML 失败: {e}")),
        };

        let is_p_start = matches!(&ev, Event::Start(s) if local_name(s.name().as_ref()) == b"p");
        let is_p_end = matches!(&ev, Event::End(e) if local_name(e.name().as_ref()) == b"p");

        if is_p_start {
            p_stack.push(vec![ParagraphItem::Ev(ev)]);
            continue;
        }

        if let Some(current) = p_stack.last_mut() {
            current.push(ParagraphItem::Ev(ev));
            if is_p_end {
                let completed = p_stack.pop().unwrap();
                let mut inner_writer = Writer::new(Cursor::new(Vec::new()));
                flush_paragraph(&completed, transform_fn, &mut inner_writer)?;
                let rendered = inner_writer.into_inner().into_inner();
                if let Some(parent) = p_stack.last_mut() {
                    parent.push(ParagraphItem::RawXml(rendered));
                } else {
                    writer
                        .get_mut()
                        .write_all(&rendered)
                        .map_err(|e| format!("写入 DOCX XML 失败: {e}"))?;
                }
            }
            continue;
        }

        writer
            .write_event(ev)
            .map_err(|e| format!("写入 DOCX XML 失败: {e}"))?;
    }

    // Flush any unclosed frames defensively.
    for remaining in p_stack {
        flush_paragraph(&remaining, transform_fn, &mut writer)?;
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("DOCX UTF-8 编码失败: {e}"))
}

fn flush_paragraph(
    items: &[ParagraphItem],
    transform_fn: &dyn Fn(&str) -> String,
    writer: &mut Writer<Cursor<Vec<u8>>>,
) -> Result<(), String> {
    // Partition `<w:t>` elements into inline groups separated by `<w:br/>`, `<w:cr/>`, `<w:tab/>`,
    // or nested `<w:p>` RawXml blocks so line breaks, tabs, and surrounding run styles stay intact.
    struct TRunInfo {
        start_item_idx: usize,
        text: String,
    }

    let mut groups: Vec<Vec<TRunInfo>> = Vec::new();
    let mut current_group: Vec<TRunInfo> = Vec::new();
    // Tracked deletions (`<w:delText>`) stay separate from visible `<w:t>` runs so adjacent
    // text never merges across a deletion boundary.
    let mut del_groups: Vec<Vec<TRunInfo>> = Vec::new();
    let mut current_del_group: Vec<TRunInfo> = Vec::new();
    // Field codes (`<w:instrText>`) hold link addresses; each one ends at the next `<w:fldChar>`.
    let mut codes: Vec<Vec<TRunInfo>> = vec![Vec::new()];
    let mut active_t_start: Option<usize> = None;
    let mut active_t_text = String::new();

    for (idx, item) in items.iter().enumerate() {
        match item {
            ParagraphItem::RawXml(_) => {
                if !current_group.is_empty() {
                    groups.push(std::mem::take(&mut current_group));
                }
                if !current_del_group.is_empty() {
                    del_groups.push(std::mem::take(&mut current_del_group));
                }
            }
            ParagraphItem::Ev(Event::Start(s) | Event::Empty(s))
                if local_name(s.name().as_ref()) == b"fldChar" =>
            {
                codes.push(Vec::new());
            }
            ParagraphItem::Ev(Event::Start(s)) if local_name(s.name().as_ref()) == b"del" => {
                if !current_group.is_empty() {
                    groups.push(std::mem::take(&mut current_group));
                }
            }
            ParagraphItem::Ev(Event::End(e)) if local_name(e.name().as_ref()) == b"del" => {
                if !current_del_group.is_empty() {
                    del_groups.push(std::mem::take(&mut current_del_group));
                }
            }
            ParagraphItem::Ev(Event::Start(s)) if is_run_text(s.name().as_ref()) => {
                active_t_start = Some(idx);
                active_t_text.clear();
            }
            ParagraphItem::Ev(Event::Text(t)) if active_t_start.is_some() => {
                if let Ok(u) = t.unescape() {
                    active_t_text.push_str(&u);
                }
            }
            ParagraphItem::Ev(Event::End(e)) if is_run_text(e.name().as_ref()) => {
                if let Some(start_idx) = active_t_start.take() {
                    let group = match local_name(e.name().as_ref()) {
                        b"instrText" => codes.last_mut().unwrap(),
                        b"delText" => &mut current_del_group,
                        _ => &mut current_group,
                    };
                    group.push(TRunInfo {
                        start_item_idx: start_idx,
                        text: std::mem::take(&mut active_t_text),
                    });
                }
            }
            ParagraphItem::Ev(Event::Empty(e))
                if matches!(local_name(e.name().as_ref()), b"br" | b"cr" | b"tab") =>
            {
                if !current_group.is_empty() {
                    groups.push(std::mem::take(&mut current_group));
                }
                if !current_del_group.is_empty() {
                    del_groups.push(std::mem::take(&mut current_del_group));
                }
            }
            _ => {}
        }
    }
    if !current_group.is_empty() {
        groups.push(current_group);
    }
    if !current_del_group.is_empty() {
        del_groups.push(current_del_group);
    }

    let mut replacement_by_t_start: std::collections::HashMap<usize, String> =
        std::collections::HashMap::new();
    let mut any_changed = false;

    let transform_code = |code: &str| links::transform_field_code(code, transform_fn);
    let texts = groups.iter().map(|g| (g, transform_fn));
    let dels = del_groups.iter().map(|g| (g, transform_fn));
    let codes = codes.iter().map(|g| (g, &transform_code as &dyn Fn(&str) -> String));
    for (group, transform) in texts.chain(dels).chain(codes) {
        let run_texts: Vec<String> = group.iter().map(|r| r.text.clone()).collect();
        if let Some(updated_runs) = compute_run_preserving_replacements(&run_texts, transform) {
            any_changed = true;
            for (info, new_text) in group.iter().zip(updated_runs.into_iter()) {
                if new_text != info.text {
                    replacement_by_t_start.insert(info.start_item_idx, new_text);
                }
            }
        }
    }

    if !any_changed {
        for item in items {
            match item {
                ParagraphItem::Ev(ev) => writer
                    .write_event(ev.clone())
                    .map_err(|e| format!("写入未变更段落失败: {e}"))?,
                ParagraphItem::RawXml(bytes) => writer
                    .get_mut()
                    .write_all(bytes)
                    .map_err(|e| format!("写入嵌套段落失败: {e}"))?,
            }
        }
        return Ok(());
    }

    let mut skipping_t_text = false;
    for (idx, item) in items.iter().enumerate() {
        match item {
            ParagraphItem::RawXml(bytes) => {
                writer
                    .get_mut()
                    .write_all(bytes)
                    .map_err(|e| format!("写入嵌套段落失败: {e}"))?;
            }
            ParagraphItem::Ev(Event::Start(s)) if is_run_text(s.name().as_ref()) => {
                if let Some(new_text) = replacement_by_t_start.get(&idx) {
                    skipping_t_text = true;
                    let tag_name = String::from_utf8_lossy(s.name().as_ref()).to_string();
                    let mut elem = BytesStart::new(tag_name);
                    elem.push_attribute(("xml:space", "preserve"));
                    writer
                        .write_event(Event::Start(elem))
                        .map_err(|e| e.to_string())?;
                    if !new_text.is_empty() {
                        writer
                            .write_event(Event::Text(BytesText::new(new_text)))
                            .map_err(|e| e.to_string())?;
                    }
                } else {
                    skipping_t_text = false;
                    writer
                        .write_event(Event::Start(s.clone()))
                        .map_err(|e| e.to_string())?;
                }
            }
            ParagraphItem::Ev(Event::Text(_)) if skipping_t_text => {
                // Already emitted updated text for this `<w:t>`.
            }
            ParagraphItem::Ev(Event::End(e)) if is_run_text(e.name().as_ref()) => {
                skipping_t_text = false;
                writer
                    .write_event(Event::End(e.clone()))
                    .map_err(|e| e.to_string())?;
            }
            ParagraphItem::Ev(ev) => {
                writer
                    .write_event(ev.clone())
                    .map_err(|e| e.to_string())?;
            }
        }
    }

    Ok(())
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

fn is_people_part(name: &str) -> bool {
    name == "word/people.xml"
}

fn is_thumbnail_part(name: &str) -> bool {
    name.to_ascii_lowercase().starts_with("docprops/thumbnail.")
}

fn is_media_part(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("word/media/") && !lower.ends_with('/')
}

/// Counts embedded media entries (`word/media/*`) by scanning ZIP directory names only (no decompression).
pub fn count_docx_images(path: &Path) -> usize {
    let Ok(file) = File::open(path) else {
        return 0;
    };
    let Ok(archive) = ZipArchive::new(file) else {
        return 0;
    };
    (0..archive.len())
        .filter_map(|i| archive.name_for_index(i))
        .filter(|name| is_media_part(name))
        .count()
}

/// Clears author and account identifiers inside `word/people.xml` while keeping valid XML.
pub fn scrub_people_xml(xml: &str) -> Result<String, String> {
    const TARGETS: &[&[u8]] = &[b"author", b"userId", b"providerId"];
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 word/people.xml 失败: {e}")),
        };
        let next = match ev {
            Event::Start(s) => match scrub_author_attr_values(&s, TARGETS) {
                Some(rebuilt) => Event::Start(rebuilt),
                None => Event::Start(s),
            },
            Event::Empty(s) => match scrub_author_attr_values(&s, TARGETS) {
                Some(rebuilt) => Event::Empty(rebuilt),
                None => Event::Empty(s),
            },
            other => other,
        };
        writer.write_event(next).map_err(|e| e.to_string())?;
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("people.xml UTF-8 编码失败: {e}"))
}

/// Removes all custom `<property>` entries inside `docProps/custom.xml` while keeping a valid `<Properties>` root.
pub fn scrub_custom_properties_xml(xml: &str) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut skip_depth = 0usize;

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 docProps/custom.xml 失败: {e}")),
        };
        match &ev {
            Event::Start(s) if local_name(s.name().as_ref()) == b"property" => {
                skip_depth += 1;
            }
            Event::Empty(s) if local_name(s.name().as_ref()) == b"property" => {
                // Drop self-closing custom property entry.
            }
            Event::End(e) if local_name(e.name().as_ref()) == b"property" => {
                skip_depth = skip_depth.saturating_sub(1);
            }
            _ if skip_depth > 0 => {}
            _ => {
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
        }
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("custom.xml UTF-8 编码失败: {e}"))
}

fn is_thumbnail_rel_element(s: &BytesStart<'_>) -> bool {
    if local_name(s.name().as_ref()) != b"Relationship" {
        return false;
    }
    for attr in s.attributes().flatten() {
        let ln = local_name(attr.key.as_ref());
        if let Ok(val) = attr.unescape_value() {
            let lower = val.to_ascii_lowercase();
            if ln == b"Type" && lower.ends_with("/metadata/thumbnail") {
                return true;
            }
            if ln == b"Target" && lower.trim_start_matches('/').starts_with("docprops/thumbnail.") {
                return true;
            }
        }
    }
    false
}

/// Drops thumbnail `<Relationship>` entries from `_rels/.rels` so removing `docProps/thumbnail.*` leaves a valid package.
pub fn strip_thumbnail_relationship(xml: &str) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut skip_depth = 0usize;

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 _rels/.rels 失败: {e}")),
        };
        match &ev {
            Event::Empty(s) if is_thumbnail_rel_element(s) => {}
            Event::Start(s) if is_thumbnail_rel_element(s) => {
                skip_depth += 1;
            }
            Event::End(e) if skip_depth > 0 && local_name(e.name().as_ref()) == b"Relationship" => {
                skip_depth -= 1;
            }
            _ if skip_depth > 0 => {}
            _ => {
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
        }
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("_rels/.rels UTF-8 编码失败: {e}"))
}

fn is_annotation_xml_part(name: &str) -> bool {
    name == "word/comments.xml" || name == "word/footnotes.xml" || name == "word/endnotes.xml"
}

fn is_privacy_metadata_tag(ln: &[u8]) -> bool {
    matches!(
        ln,
        b"creator"
            | b"lastModifiedBy"
            | b"title"
            | b"subject"
            | b"description"
            | b"keywords"
            | b"category"
            | b"lastPrinted"
    )
}

fn is_app_privacy_tag(ln: &[u8]) -> bool {
    matches!(ln, b"Company" | b"Manager")
}

/// Scrubs privacy-sensitive fields (`Company`, `Manager`) inside `docProps/app.xml`.
pub fn scrub_app_properties_xml(xml: &str) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut scrub_depth = 0usize;

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 docProps/app.xml 失败: {e}")),
        };

        match &ev {
            Event::Start(s) => {
                if is_app_privacy_tag(local_name(s.name().as_ref())) {
                    scrub_depth += 1;
                }
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::End(e) => {
                if is_app_privacy_tag(local_name(e.name().as_ref())) && scrub_depth > 0 {
                    scrub_depth -= 1;
                }
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::Text(_) | Event::CData(_) if scrub_depth > 0 => {}
            _ => {
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
        }
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("app.xml UTF-8 编码失败: {e}"))
}

pub(crate) fn extract_xml_tag_values(xml: &str, targets: &[(&[u8], &str, &str)]) -> Vec<HiddenMetadataItem> {
    let mut reader = Reader::from_str(xml);
    let mut active: Option<(&str, &str)> = None;
    let mut buf = String::new();
    let mut items = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(s)) => {
                let name = s.name();
                let ln = local_name(name.as_ref());
                active = targets
                    .iter()
                    .find(|(tag, _, _)| *tag == ln)
                    .map(|(_, kind, label)| (*kind, *label));
                buf.clear();
            }
            Ok(Event::Text(t)) if active.is_some() => {
                if let Ok(u) = t.unescape() {
                    buf.push_str(&u);
                }
            }
            Ok(Event::End(_)) => {
                if let Some((kind, label)) = active.take() {
                    let val = buf.trim().to_string();
                    if !val.is_empty() {
                        items.push(HiddenMetadataItem {
                            kind: kind.to_string(),
                            label: label.to_string(),
                            detail: format!("{label}「{val}」"),
                        });
                    }
                    buf.clear();
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    items
}

fn count_xml_elements(xml: &str, target_tag: &[u8], skip_builtin_note_ids: bool) -> usize {
    let mut reader = Reader::from_str(xml);
    let mut count = 0usize;
    loop {
        match reader.read_event() {
            Ok(Event::Start(s)) => {
                let name = s.name();
                if local_name(name.as_ref()) == target_tag {
                    let mut skip = false;
                    if skip_builtin_note_ids {
                        for attr in s.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == b"id" {
                                if let Ok(v) = attr.unescape_value() {
                                    if v == "-1" || v == "0" {
                                        skip = true;
                                    }
                                }
                            }
                        }
                    }
                    if !skip {
                        count += 1;
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    count
}

fn collect_xml_author_attrs(xml: &str, out: &mut Vec<String>) {
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(s) | Event::Empty(s)) => {
                for attr in s.attributes().flatten() {
                    if local_name(attr.key.as_ref()) == b"author" {
                        if let Ok(val) = attr.unescape_value() {
                            let trimmed = val.trim();
                            if !trimmed.is_empty() && !out.iter().any(|x| x == trimmed) {
                                out.push(trimmed.to_string());
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
}

fn extract_custom_property_names(xml: &str) -> Vec<String> {
    let mut reader = Reader::from_str(xml);
    let mut names = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(s) | Event::Empty(s)) => {
                if local_name(s.name().as_ref()) == b"property" {
                    for attr in s.attributes().flatten() {
                        if local_name(attr.key.as_ref()) == b"name" {
                            if let Ok(val) = attr.unescape_value() {
                                let trimmed = val.trim();
                                if !trimmed.is_empty() && !names.iter().any(|x| x == trimmed) {
                                    names.push(trimmed.to_string());
                                }
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    names
}

pub fn inspect_docx_metadata(path: &Path) -> Result<Vec<HiddenMetadataItem>, String> {
    let file = File::open(path).map_err(|e| format!("打开 DOCX 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("解压 DOCX 失败: {e}"))?;
    let mut items = Vec::new();
    let mut annotation_authors: Vec<String> = Vec::new();
    let mut revision_count = 0usize;
    let mut has_thumbnail = false;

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

    if let Ok(mut entry) = archive.by_name("docProps/custom.xml") {
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_ok() {
            for prop_name in extract_custom_property_names(&xml) {
                items.push(HiddenMetadataItem {
                    kind: "custom_prop".into(),
                    label: "自定义属性".into(),
                    detail: format!("自定义属性「{prop_name}」"),
                });
            }
        }
    }

    if let Ok(mut entry) = archive.by_name("word/comments.xml") {
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_ok() {
            let n = count_xml_elements(&xml, b"comment", false);
            if n > 0 {
                items.push(HiddenMetadataItem {
                    kind: "comments".into(),
                    label: "批注".into(),
                    detail: format!("批注 {n} 条"),
                });
            }
            collect_xml_author_attrs(&xml, &mut annotation_authors);
        }
    }

    for i in 0..archive.len() {
        let Some(name) = archive.name_for_index(i).map(|s| s.to_string()) else {
            continue;
        };
        if is_thumbnail_part(&name) {
            has_thumbnail = true;
            continue;
        }
        let is_rev_part = name == "word/document.xml"
            || (name.starts_with("word/header") && name.ends_with(".xml"))
            || (name.starts_with("word/footer") && name.ends_with(".xml"));
        if is_rev_part {
            if let Ok(mut entry) = archive.by_index(i) {
                let mut xml = String::new();
                if entry.read_to_string(&mut xml).is_ok() {
                    revision_count += count_xml_elements(&xml, b"ins", false);
                    revision_count += count_xml_elements(&xml, b"del", false);
                    collect_xml_author_attrs(&xml, &mut annotation_authors);
                }
            }
        } else if is_people_part(&name) {
            if let Ok(mut entry) = archive.by_index(i) {
                let mut xml = String::new();
                if entry.read_to_string(&mut xml).is_ok() {
                    collect_xml_author_attrs(&xml, &mut annotation_authors);
                }
            }
        }
    }

    if revision_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "revisions".into(),
            label: "修订".into(),
            detail: format!("修订 {revision_count} 处"),
        });
    }

    for author in annotation_authors {
        items.push(HiddenMetadataItem {
            kind: "annotation_author".into(),
            label: "批注/修订作者".into(),
            detail: format!("批注/修订作者「{author}」"),
        });
    }

    if let Ok(mut entry) = archive.by_name("word/footnotes.xml") {
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_ok() {
            let n = count_xml_elements(&xml, b"footnote", true);
            if n > 0 {
                items.push(HiddenMetadataItem {
                    kind: "footnotes".into(),
                    label: "脚注".into(),
                    detail: format!("脚注 {n} 条"),
                });
            }
        }
    }

    if let Ok(mut entry) = archive.by_name("word/endnotes.xml") {
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_ok() {
            let n = count_xml_elements(&xml, b"endnote", true);
            if n > 0 {
                items.push(HiddenMetadataItem {
                    kind: "endnotes".into(),
                    label: "尾注".into(),
                    detail: format!("尾注 {n} 条"),
                });
            }
        }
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

/// Scrubs privacy-sensitive Office document metadata (author, lastModifiedBy, etc.)
/// inside `docProps/core.xml` while keeping the XML structure valid for Word/Excel.
pub fn scrub_core_properties_xml(xml: &str) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut scrub_depth = 0usize;

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 docProps/core.xml 失败: {e}")),
        };

        match &ev {
            Event::Start(s) => {
                if is_privacy_metadata_tag(local_name(s.name().as_ref())) {
                    scrub_depth += 1;
                }
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::End(e) => {
                if is_privacy_metadata_tag(local_name(e.name().as_ref())) && scrub_depth > 0 {
                    scrub_depth -= 1;
                }
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::Text(_) | Event::CData(_) if scrub_depth > 0 => {
                // Drop sensitive metadata text content.
            }
            _ => {
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
        }
    }

    let out = writer.into_inner().into_inner();
    String::from_utf8(out).map_err(|e| format!("core.xml UTF-8 编码失败: {e}"))
}

pub fn transform_docx_file(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<(), String> {
    transform_docx_file_with_options(source_path, output_path, transform_fn, true)
}

pub fn transform_docx_file_with_options(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
    scrub_metadata: bool,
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

        if scrub_metadata && is_thumbnail_part(&name) {
            continue;
        }

        zip_writer
            .start_file(&name, options)
            .map_err(|e| e.to_string())?;

        let should_transform_word = is_word_xml_part(&name)
            && (scrub_metadata || !is_annotation_xml_part(&name));

        if should_transform_word {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_word_xml_with_options(&xml, transform_fn, scrub_metadata)?;
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if name.ends_with(".rels") {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = links::transform_rels_xml(&xml, transform_fn)?;
            let final_rels = if scrub_metadata && name == "_rels/.rels" {
                strip_thumbnail_relationship(&transformed)?
            } else {
                transformed
            };
            zip_writer
                .write_all(final_rels.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if scrub_metadata && is_core_props_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_core_properties_xml(&xml)?;
            zip_writer
                .write_all(scrubbed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if scrub_metadata && is_app_props_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_app_properties_xml(&xml)?;
            zip_writer
                .write_all(scrubbed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if scrub_metadata && is_custom_props_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_custom_properties_xml(&xml)?;
            zip_writer
                .write_all(scrubbed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if scrub_metadata && is_people_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_people_xml(&xml)?;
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
