use crate::domain::HiddenMetadataItem;
use crate::formats::{exif, links, pptx, xlsx, OfficeTransformOptions, OfficeTransformStats};
use crate::redactor::table_fields::{fields_in_grid, fill_merged_labels, TableField};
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
        || name == "word/commentsExtended.xml"
        || name == "word/commentsExtensible.xml"
        || name == "word/footnotes.xml"
        || name == "word/endnotes.xml"
        || (name.starts_with("word/header") && name.ends_with(".xml"))
        || (name.starts_with("word/footer") && name.ends_with(".xml"))
}

fn is_word_chart_part(name: &str) -> bool {
    name.starts_with("word/charts/chart") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_word_diagram_part(name: &str) -> bool {
    name.starts_with("word/diagrams/") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_word_custom_xml_part(name: &str) -> bool {
    name.starts_with("customXml/") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_word_embedded_xlsx_part(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("word/embeddings/") && lower.ends_with(".xlsx")
}

fn is_word_settings_part(name: &str) -> bool {
    name == "word/settings.xml"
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
    read_docx_content(path).map(|(text, _)| text)
}

/// Text plus the labelled values of its tables.
pub fn read_docx_content(path: &Path) -> Result<(String, Vec<TableField>), String> {
    let mut fields = Vec::new();
    let file = File::open(path).map_err(|e| format!("打开 DOCX 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("解压 DOCX 失败: {e}"))?;

    let mut all_paragraphs = Vec::new();
    let mut all_deleted = Vec::new();
    let mut link_texts = Vec::new();
    let mut extra_blocks = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        if is_word_embedded_xlsx_part(&name) {
            let mut buf = Vec::new();
            if entry.read_to_end(&mut buf).is_ok() {
                if let Ok((embedded_text, embedded_fields)) = xlsx::read_xlsx_bytes_text(&buf) {
                    fields.extend(embedded_fields);
                    let trimmed = embedded_text.trim();
                    if !trimmed.is_empty() {
                        extra_blocks.push(format!("内嵌表格：\n{trimmed}"));
                    }
                }
            }
            continue;
        }
        let is_rels = name.ends_with(".rels");
        let is_chart = is_word_chart_part(&name);
        let is_diagram = is_word_diagram_part(&name);
        if !is_rels && !is_word_xml_part(&name) && !is_chart && !is_diagram {
            continue;
        }
        let mut xml = String::new();
        entry
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取 {name} 失败: {e}"))?;
        link_texts.extend(links::collect_link_texts(&xml)?);
        if is_chart {
            let texts = pptx::extract_chart_texts(&xml)?;
            if !texts.is_empty() {
                extra_blocks.push(format!("图表文字：\n{}", texts.join("\n")));
            }
        } else if is_diagram {
            let paras = pptx::extract_drawingml_paragraphs(&xml)?;
            if !paras.is_empty() {
                extra_blocks.push(format!("图示文字：\n{}", paras.join("\n")));
            }
        } else if !is_rels {
            fields.extend(table_fields_in_xml(&xml)?);
            let (mut paragraphs, mut deleted) = extract_xml_paragraphs(&xml)?;
            all_paragraphs.append(&mut paragraphs);
            all_deleted.append(&mut deleted);
        }
    }

    for text in all_deleted {
        all_paragraphs.push(format!("已删除的修订：{text}"));
    }
    all_paragraphs.extend(extra_blocks);
    let hidden = links::hidden_link_lines(&link_texts, &all_paragraphs.join("\n"));
    all_paragraphs.extend(hidden);
    Ok((all_paragraphs.join("\n"), fields))
}

#[derive(Default)]
struct OpenTable {
    rows: Vec<Vec<String>>,
    /// Paragraphs of the open cell, one per line.
    cell: Option<String>,
    span: usize,
    /// The open cell continues the one above it.
    covered: bool,
    /// Open vertical merges: column -> (first row, last row).
    merges: Vec<(usize, usize, usize)>,
}

fn attr_is(tag: &BytesStart<'_>, name: &[u8], values: &[&str]) -> bool {
    tag.attributes().flatten().any(|a| {
        local_name(a.key.as_ref()) == name && a.unescape_value().is_ok_and(|v| values.contains(&v.as_ref()))
    })
}

/// Labelled values in the `<w:tbl>` / `<a:tbl>` tables of a part, nested tables included.
pub(crate) fn table_fields_in_xml(xml: &str) -> Result<Vec<TableField>, String> {
    let mut reader = Reader::from_str(xml);
    let mut open: Vec<OpenTable> = Vec::new();
    let mut fields = Vec::new();
    let mut in_t = false;
    loop {
        let event = reader.read_event().map_err(|e| format!("解析表格失败: {e}"))?;
        match &event {
            Event::Start(s) | Event::Empty(s) => {
                let name = s.name();
                let is_start = matches!(event, Event::Start(_));
                let ln = local_name(name.as_ref());
                if ln == b"tbl" && is_start {
                    open.push(OpenTable::default());
                }
                let Some(table) = open.last_mut() else { continue };
                match ln {
                    b"tr" if is_start => table.rows.push(Vec::new()),
                    b"tc" if is_start => {
                        table.cell = Some(String::new());
                        table.span = 1;
                        table.covered = attr_is(s, b"vMerge", &["1", "true"]);
                    }
                    b"vMerge" => table.covered = !attr_is(s, b"val", &["restart"]),
                    // PowerPoint writes the covered cells out, Word does not.
                    b"gridSpan" => {
                        table.span = s
                            .attributes()
                            .flatten()
                            .find(|a| local_name(a.key.as_ref()) == b"val")
                            .and_then(|a| a.unescape_value().ok()?.parse().ok())
                            .unwrap_or(1)
                            .clamp(1, 64);
                    }
                    b"br" | b"cr" | b"tab" => {
                        if let Some(cell) = &mut table.cell {
                            cell.push('\n');
                        }
                    }
                    b"t" => in_t = is_start,
                    _ => {}
                }
            }
            Event::Text(t) if in_t => {
                if let Some(cell) = open.last_mut().and_then(|table| table.cell.as_mut()) {
                    cell.push_str(&t.unescape().map_err(|e| format!("XML 解码失败: {e}"))?);
                }
            }
            Event::End(e) => match local_name(e.name().as_ref()) {
                b"t" => in_t = false,
                b"p" => {
                    if let Some(cell) = open.last_mut().and_then(|table| table.cell.as_mut()) {
                        cell.push('\n');
                    }
                }
                b"tc" => {
                    if let Some(table) = open.last_mut() {
                        let cell = table.cell.take().unwrap_or_default();
                        let at = table.rows.len().saturating_sub(1);
                        if let Some(row) = table.rows.last_mut() {
                            let col = row.len();
                            if table.covered && at > 0 {
                                match table.merges.iter_mut().find(|m| m.1 == col && m.2 + 1 == at) {
                                    Some(merge) => merge.2 = at,
                                    None => table.merges.push((at - 1, col, at)),
                                }
                            }
                            row.push(cell);
                            row.extend((1..table.span).map(|_| String::new()));
                        }
                    }
                }
                b"tbl" => {
                    if let Some(mut table) = open.pop() {
                        fill_merged_labels(&mut table.rows, &table.merges);
                        fields.extend(fields_in_grid(&table.rows));
                    }
                }
                _ => {}
            },
            Event::Eof => return Ok(fields),
            _ => {}
        }
    }
}

enum ParagraphItem {
    Ev(Event<'static>),
    RawXml(Vec<u8>),
}

/// Computes minimal disjoint edit hunks `(old_byte_start, old_byte_end, new_slice)` using Myers
/// O((N+M)D) diff on characters, capped at `MAX_D` to stay fast on huge paragraphs.
pub(crate) fn compute_char_edit_hunks<'a>(old: &str, new: &'a str) -> Vec<(usize, usize, &'a str)> {
    const MAX_D: usize = 512;

    let old_chars: Vec<(usize, char)> = old.char_indices().collect();
    let new_chars: Vec<(usize, char)> = new.char_indices().collect();
    let old_len = old_chars.len();
    let new_len = new_chars.len();

    let mut prefix = 0usize;
    while prefix < old_len && prefix < new_len && old_chars[prefix].1 == new_chars[prefix].1 {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while prefix + suffix < old_len
        && prefix + suffix < new_len
        && old_chars[old_len - 1 - suffix].1 == new_chars[new_len - 1 - suffix].1
    {
        suffix += 1;
    }

    let old_byte_at = |idx: usize| -> usize {
        if idx < old_len {
            old_chars[idx].0
        } else {
            old.len()
        }
    };
    let new_byte_at = |idx: usize| -> usize {
        if idx < new_len {
            new_chars[idx].0
        } else {
            new.len()
        }
    };

    let n = old_len - prefix - suffix;
    let m = new_len - prefix - suffix;
    if n == 0 && m == 0 {
        return Vec::new();
    }
    if n == 0 || m == 0 {
        return vec![(
            old_byte_at(prefix),
            old_byte_at(old_len - suffix),
            &new[new_byte_at(prefix)..new_byte_at(new_len - suffix)],
        )];
    }

    let a: Vec<char> = old_chars[prefix..old_len - suffix]
        .iter()
        .map(|&(_, c)| c)
        .collect();
    let b: Vec<char> = new_chars[prefix..new_len - suffix]
        .iter()
        .map(|&(_, c)| c)
        .collect();

    let max_d = (n + m).min(MAX_D);
    let offset = max_d as isize;
    let mut v = vec![0usize; 2 * max_d + 1];
    let mut trace: Vec<Vec<usize>> = Vec::new();
    let mut found_d: Option<usize> = None;

    'outer: for d in 0..=max_d {
        trace.push(v.clone());
        let d_i = d as isize;
        let mut k = -d_i;
        while k <= d_i {
            let k_idx = (k + offset) as usize;
            let mut x = if k == -d_i || (k != d_i && v[k_idx - 1] < v[k_idx + 1]) {
                v[k_idx + 1]
            } else {
                v[k_idx - 1] + 1
            };
            let mut y = (x as isize - k) as usize;
            while x < n && y < m && a[x] == b[y] {
                x += 1;
                y += 1;
            }
            v[k_idx] = x;
            if x >= n && y >= m {
                found_d = Some(d);
                break 'outer;
            }
            k += 2;
        }
    }

    let Some(final_d) = found_d else {
        // Fallback for extremely large rewrites: single edit hunk.
        return vec![(
            old_byte_at(prefix),
            old_byte_at(old_len - suffix),
            &new[new_byte_at(prefix)..new_byte_at(new_len - suffix)],
        )];
    };

    // Backtrack Myers trace to recover equal/edit segments in (a, b) coordinates.
    #[derive(Clone, Copy)]
    enum Step {
        Equal,
        Delete,
        Insert,
    }
    let mut steps: Vec<Step> = Vec::with_capacity(n + m);
    let mut x = n;
    let mut y = m;
    for d in (1..=final_d).rev() {
        let prev_v = &trace[d];
        let k = x as isize - y as isize;
        let d_i = d as isize;
        let k_idx = (k + offset) as usize;
        let prev_k = if k == -d_i || (k != d_i && prev_v[k_idx - 1] < prev_v[k_idx + 1]) {
            k + 1
        } else {
            k - 1
        };
        let prev_x = prev_v[(prev_k + offset) as usize];
        let prev_y = (prev_x as isize - prev_k) as usize;

        while x > prev_x && y > prev_y {
            steps.push(Step::Equal);
            x -= 1;
            y -= 1;
        }
        if x == prev_x {
            steps.push(Step::Insert);
            y -= 1;
        } else {
            steps.push(Step::Delete);
            x -= 1;
        }
    }
    while x > 0 && y > 0 {
        steps.push(Step::Equal);
        x -= 1;
        y -= 1;
    }
    steps.reverse();

    let mut hunks: Vec<(usize, usize, &'a str)> = Vec::new();
    let mut oi = 0usize;
    let mut ni = 0usize;
    let mut cur_edit: Option<(usize, usize, usize, usize)> = None;

    for step in steps {
        match step {
            Step::Equal => {
                if let Some((os, oe, ns, ne)) = cur_edit.take() {
                    hunks.push((
                        old_byte_at(prefix + os),
                        old_byte_at(prefix + oe),
                        &new[new_byte_at(prefix + ns)..new_byte_at(prefix + ne)],
                    ));
                }
                oi += 1;
                ni += 1;
            }
            Step::Delete => {
                match &mut cur_edit {
                    Some((_, oe, _, _)) => *oe += 1,
                    None => cur_edit = Some((oi, oi + 1, ni, ni)),
                }
                oi += 1;
            }
            Step::Insert => {
                match &mut cur_edit {
                    Some((_, _, _, ne)) => *ne += 1,
                    None => cur_edit = Some((oi, oi, ni, ni + 1)),
                }
                ni += 1;
            }
        }
    }
    if let Some((os, oe, ns, ne)) = cur_edit.take() {
        hunks.push((
            old_byte_at(prefix + os),
            old_byte_at(prefix + oe),
            &new[new_byte_at(prefix + ns)..new_byte_at(prefix + ne)],
        ));
    }

    hunks
}

/// Computes per-run replacement text for a contiguous inline sequence of `<w:t>` / `<a:t>` runs.
/// Returns `None` when `transform_fn` leaves the merged text unchanged.
/// Uses multi-hunk character diffing so every untouched intermediate run keeps its exact XML styling
/// even when multiple entities are redacted in the same paragraph.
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

    let hunks = compute_char_edit_hunks(&merged, &transformed);
    if hunks.is_empty() {
        return None;
    }

    let owners: Vec<usize> = hunks
        .iter()
        .map(|&(hs, he, _)| {
            if hs == he {
                offsets
                    .iter()
                    .position(|&(rs, re)| rs <= hs && hs <= re)
                    .unwrap_or(runs.len() - 1)
            } else {
                offsets
                    .iter()
                    .position(|&(_, re)| hs < re)
                    .unwrap_or(runs.len() - 1)
            }
        })
        .collect();

    let mut out: Vec<String> = Vec::with_capacity(runs.len());
    for (run_idx, &(rs, re)) in offsets.iter().enumerate() {
        let mut buf = String::with_capacity(re - rs);
        let mut cur = rs;
        for (h_idx, &(hs, he, rep)) in hunks.iter().enumerate() {
            if hs == he {
                if owners[h_idx] == run_idx {
                    if hs > cur {
                        buf.push_str(&merged[cur..hs]);
                    }
                    buf.push_str(rep);
                    cur = hs;
                }
            } else {
                let ov_s = hs.max(rs);
                let ov_e = he.min(re);
                if ov_s < ov_e {
                    if ov_s > cur {
                        buf.push_str(&merged[cur..ov_s]);
                    }
                    if owners[h_idx] == run_idx {
                        buf.push_str(rep);
                    }
                    cur = ov_e;
                }
            }
        }
        if cur < re {
            buf.push_str(&merged[cur..re]);
        }
        out.push(buf);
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
                    let is_drawingml_t = s.name().as_ref().starts_with(b"a:");
                    let mut elem = BytesStart::new(tag_name);
                    for a in s.attributes().flatten() {
                        if a.key.as_ref() != b"xml:space" {
                            elem.push_attribute(a);
                        }
                    }
                    // DrawingML `<a:t>` forbids attributes per ECMA-376 (`xsd:string`).
                    if !is_drawingml_t {
                        elem.push_attribute(("xml:space", "preserve"));
                    }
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
    name == "word/comments.xml"
        || name == "word/commentsExtended.xml"
        || name == "word/commentsExtensible.xml"
        || name == "word/footnotes.xml"
        || name == "word/endnotes.xml"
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
    matches!(
        ln,
        b"Company" | b"Manager" | b"Template" | b"HyperlinkBase" | b"TitlesOfParts" | b"HLinks"
    )
}

/// Scrubs privacy-sensitive fields (`Company`, `Manager`, `Template`, `HyperlinkBase`,
/// and `TitlesOfParts` entries) inside `docProps/app.xml`.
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

/// Transforms all text nodes in an arbitrary `customXml/item*.xml` part so enterprise Word
/// template content-control bindings never retain raw sensitive entity values.
pub(crate) fn transform_custom_xml(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 customXml 失败: {e}")),
        };
        match ev {
            Event::Text(t) => {
                let raw = t.unescape().map_err(|e| e.to_string())?;
                if raw.trim().is_empty() {
                    writer.write_event(Event::Text(t)).map_err(|e| e.to_string())?;
                } else {
                    let replaced = transform_fn(&raw);
                    writer
                        .write_event(Event::Text(BytesText::new(&replaced)))
                        .map_err(|e| e.to_string())?;
                }
            }
            other => {
                writer.write_event(other).map_err(|e| e.to_string())?;
            }
        }
    }
    String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("customXml UTF-8 编码失败: {e}"))
}

/// Transforms `<w:docVar w:val="..."/>` values inside `word/settings.xml`.
fn transform_settings_docvars_xml(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut changed = false;

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 word/settings.xml 失败: {e}")),
        };
        let next = match ev {
            Event::Empty(s) if local_name(s.name().as_ref()) == b"docVar" => {
                if let Some(rebuilt) = transform_attr_val(&s, b"val", transform_fn) {
                    changed = true;
                    Event::Empty(rebuilt)
                } else {
                    Event::Empty(s)
                }
            }
            Event::Start(s) if local_name(s.name().as_ref()) == b"docVar" => {
                if let Some(rebuilt) = transform_attr_val(&s, b"val", transform_fn) {
                    changed = true;
                    Event::Start(rebuilt)
                } else {
                    Event::Start(s)
                }
            }
            other => other,
        };
        writer.write_event(next).map_err(|e| e.to_string())?;
    }

    if !changed {
        return Ok(xml.to_string());
    }
    String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("settings.xml UTF-8 编码失败: {e}"))
}

fn transform_attr_val(
    s: &BytesStart<'_>,
    target_key: &[u8],
    transform_fn: &dyn Fn(&str) -> String,
) -> Option<BytesStart<'static>> {
    let mut changed = false;
    let tag_name = String::from_utf8_lossy(s.name().as_ref()).into_owned();
    let mut rebuilt = BytesStart::new(tag_name);
    for attr in s.attributes().flatten() {
        let key_str = String::from_utf8_lossy(attr.key.as_ref()).into_owned();
        let val = attr
            .unescape_value()
            .map(|v| v.into_owned())
            .unwrap_or_else(|_| String::from_utf8_lossy(attr.value.as_ref()).into_owned());
        if local_name(attr.key.as_ref()) == target_key {
            let new_val = transform_fn(&val);
            if new_val != val {
                changed = true;
                rebuilt.push_attribute((key_str.as_str(), new_val.as_str()));
                continue;
            }
        }
        rebuilt.push_attribute((key_str.as_str(), val.as_str()));
    }
    changed.then_some(rebuilt)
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
    let mut embedded_xlsx_count = 0usize;
    let mut custom_xml_count = 0usize;
    let mut chart_count = 0usize;
    let mut diagram_count = 0usize;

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
        if is_word_embedded_xlsx_part(&name) {
            embedded_xlsx_count += 1;
            continue;
        }
        if is_word_custom_xml_part(&name) {
            custom_xml_count += 1;
            continue;
        }
        if is_word_chart_part(&name) {
            chart_count += 1;
            continue;
        }
        if is_word_diagram_part(&name) {
            diagram_count += 1;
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
    if embedded_xlsx_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "embedded_xlsx".into(),
            label: "内嵌图表源表".into(),
            detail: format!("内嵌图表源表 {embedded_xlsx_count} 份（embeddings/*.xlsx）"),
        });
    }
    if custom_xml_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "custom_xml".into(),
            label: "自定义 XML".into(),
            detail: format!("自定义 XML 部件 {custom_xml_count} 处"),
        });
    }
    if chart_count > 0 || diagram_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "charts_diagrams".into(),
            label: "图表/图示".into(),
            detail: format!("图表 {chart_count} 处 / 图示 {diagram_count} 处"),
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
    transform_docx_file_with_full_options(
        source_path,
        output_path,
        transform_fn,
        OfficeTransformOptions::for_redaction(true),
    )
    .map(|_| ())
}

pub fn transform_docx_file_with_options(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
    scrub_metadata: bool,
) -> Result<(), String> {
    transform_docx_file_with_full_options(
        source_path,
        output_path,
        transform_fn,
        OfficeTransformOptions::for_redaction(scrub_metadata),
    )
    .map(|_| ())
}

pub fn transform_docx_file_with_full_options(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
    opts: OfficeTransformOptions,
) -> Result<OfficeTransformStats, String> {
    let src = File::open(source_path).map_err(|e| format!("打开源 DOCX 失败: {e}"))?;
    let mut archive = ZipArchive::new(src).map_err(|e| format!("解压源 DOCX 失败: {e}"))?;

    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
    }
    let out_file = File::create(output_path).map_err(|e| format!("创建目标 DOCX 失败: {e}"))?;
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

        if opts.scrub_metadata && is_thumbnail_part(&name) {
            stats.scrubbed_metadata_count += 1;
            continue;
        }

        zip_writer
            .start_file(&name, options)
            .map_err(|e| e.to_string())?;

        let should_transform_word = is_word_xml_part(&name)
            && (opts.transform_annotations || !is_annotation_xml_part(&name));

        if should_transform_word {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed =
                transform_word_xml_with_options(&xml, transform_fn, opts.scrub_metadata)?;
            if opts.scrub_metadata && transformed != xml {
                stats.scrubbed_metadata_count += usize::from(is_annotation_xml_part(&name));
            }
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if is_word_chart_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = pptx::transform_chart_xml(&xml, transform_fn)?;
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if is_word_diagram_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = pptx::transform_drawingml_xml(&xml, transform_fn)?;
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if is_word_embedded_xlsx_part(&name) {
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            let (transformed, sub_stats) = xlsx::transform_xlsx_bytes(&buf, transform_fn, opts)?;
            stats.scrubbed_metadata_count += 1 + sub_stats.scrubbed_metadata_count;
            stats.stripped_exif_count += sub_stats.stripped_exif_count;
            stats.embedded_image_count += sub_stats.embedded_image_count;
            zip_writer
                .write_all(&transformed)
                .map_err(|e| e.to_string())?;
        } else if (opts.transform_annotations || opts.scrub_metadata) && is_word_custom_xml_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_custom_xml(&xml, transform_fn)?;
            if transformed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if (opts.transform_annotations || opts.scrub_metadata) && is_word_settings_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_settings_docvars_xml(&xml, transform_fn)?;
            if transformed != xml {
                stats.scrubbed_metadata_count += 1;
            }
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
        } else if opts.scrub_metadata && is_people_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_people_xml(&xml)?;
            if scrubbed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(scrubbed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if is_media_part(&name) {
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

pub(crate) fn is_docx_thumbnail_part(name: &str) -> bool {
    is_thumbnail_part(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_intermediate_run_styles_when_multiple_entities_redacted() {
        let runs = vec![
            "甲方：张三".to_string(),
            "，重要标红条款，".to_string(),
            "乙方：李四".to_string(),
        ];
        let out = compute_run_preserving_replacements(&runs, &|s| {
            s.replace("张三", "〔人01〕").replace("李四", "〔人02〕")
        })
        .expect("should produce replacements");
        assert_eq!(out[0], "甲方：〔人01〕");
        assert_eq!(out[1], "，重要标红条款，");
        assert_eq!(out[2], "乙方：〔人02〕");
    }

    #[test]
    fn scrubs_app_xml_titles_of_parts_and_template() {
        let xml = r#"<Properties xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Template>StarRiver_Secret.dotx</Template><Company>星河科技</Company><TitlesOfParts><vt:vector size="2" baseType="lpstr"><vt:lpstr>星河财务汇总</vt:lpstr><vt:lpstr>张伟跟进表</vt:lpstr></vt:vector></TitlesOfParts></Properties>"#;
        let scrubbed = scrub_app_properties_xml(xml).unwrap();
        assert!(!scrubbed.contains("StarRiver_Secret"));
        assert!(!scrubbed.contains("星河科技"));
        assert!(!scrubbed.contains("星河财务汇总"));
        assert!(!scrubbed.contains("张伟跟进表"));
        assert!(scrubbed.contains("<TitlesOfParts>"));
    }
}
