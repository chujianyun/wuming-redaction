use crate::domain::HiddenMetadataItem;
use crate::formats::docx::{
    compute_char_edit_hunks, compute_run_preserving_replacements, extract_xml_tag_values, is_docx_thumbnail_part,
    scrub_app_properties_xml, scrub_core_properties_xml, scrub_custom_properties_xml,
    strip_thumbnail_relationship,
};
use crate::redactor::engine::RowMappings;
use crate::redactor::table_fields::{fields_in_grid, fill_merged_labels, scan_grid, TableField};
use crate::formats::{exif, links, pptx, OfficeTransformOptions, OfficeTransformStats};
use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Cursor, Read, Seek, Write};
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
    name.starts_with("xl/drawings/") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_xlsx_sheet_part(name: &str) -> bool {
    name.starts_with("xl/worksheets/sheet") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_xlsx_text_part(name: &str) -> bool {
    name == "xl/sharedStrings.xml" || is_xlsx_sheet_part(name) || is_xlsx_drawing_part(name)
}

fn is_xlsx_comment_part(name: &str) -> bool {
    name.starts_with("xl/comments") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_xlsx_threaded_comment_part(name: &str) -> bool {
    name.starts_with("xl/threadedComments/") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_xlsx_persons_part(name: &str) -> bool {
    name == "xl/persons/person.xml"
}

fn is_xlsx_pivot_cache_part(name: &str) -> bool {
    name.starts_with("xl/pivotCache/") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_xlsx_chart_part(name: &str) -> bool {
    name.starts_with("xl/charts/chart") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_xlsx_table_part(name: &str) -> bool {
    name.starts_with("xl/tables/table") && name.ends_with(".xml") && !name.contains("/_rels/")
}

fn is_xlsx_media_part(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("xl/media/") && !lower.ends_with('/')
}

fn is_header_footer_tag(ln: &[u8]) -> bool {
    matches!(
        ln,
        b"oddHeader"
            | b"oddFooter"
            | b"evenHeader"
            | b"evenFooter"
            | b"firstHeader"
            | b"firstFooter"
    )
}

/// Counts embedded media entries (`xl/media/*`) without decompressing.
pub fn count_xlsx_images(path: &Path) -> usize {
    let Ok(file) = File::open(path) else {
        return 0;
    };
    let Ok(archive) = ZipArchive::new(file) else {
        return 0;
    };
    (0..archive.len())
        .filter_map(|i| archive.name_for_index(i))
        .filter(|name| is_xlsx_media_part(name))
        .count()
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum CellFormatKind {
    General,
    Date,
    Currency(String),
}

#[derive(Debug, Default)]
struct StyleFormats {
    by_xf_index: Vec<CellFormatKind>,
}

impl StyleFormats {
    fn from_styles_xml(xml: &str) -> Self {
        let mut custom_fmts: HashMap<u32, String> = HashMap::new();
        let mut xf_formats: Vec<CellFormatKind> = Vec::new();
        let mut in_cell_xfs = false;

        let mut reader = Reader::from_str(xml);
        loop {
            match reader.read_event() {
                Ok(Event::Start(s)) => {
                    let qname = s.name();
                    let ln = local_name(qname.as_ref());
                    if ln == b"cellXfs" {
                        in_cell_xfs = true;
                    } else if ln == b"numFmt" {
                        if let Ok(id) = attr_value(&s, b"numFmtId").parse::<u32>() {
                            custom_fmts.insert(id, attr_value(&s, b"formatCode"));
                        }
                    } else if in_cell_xfs && ln == b"xf" {
                        let id = attr_value(&s, b"numFmtId").parse::<u32>().unwrap_or(0);
                        xf_formats.push(classify_num_fmt(id, custom_fmts.get(&id).map(String::as_str)));
                    }
                }
                Ok(Event::Empty(s)) => {
                    let qname = s.name();
                    let ln = local_name(qname.as_ref());
                    if ln == b"numFmt" {
                        if let Ok(id) = attr_value(&s, b"numFmtId").parse::<u32>() {
                            custom_fmts.insert(id, attr_value(&s, b"formatCode"));
                        }
                    } else if in_cell_xfs && ln == b"xf" {
                        let id = attr_value(&s, b"numFmtId").parse::<u32>().unwrap_or(0);
                        xf_formats.push(classify_num_fmt(id, custom_fmts.get(&id).map(String::as_str)));
                    }
                }
                Ok(Event::End(e)) => {
                    if local_name(e.name().as_ref()) == b"cellXfs" {
                        in_cell_xfs = false;
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
        Self {
            by_xf_index: xf_formats,
        }
    }

    fn kind_for_style_attr(&self, style_attr: &str) -> &CellFormatKind {
        style_attr
            .trim()
            .parse::<usize>()
            .ok()
            .and_then(|idx| self.by_xf_index.get(idx))
            .unwrap_or(&CellFormatKind::General)
    }
}

fn classify_num_fmt(id: u32, format_code: Option<&str>) -> CellFormatKind {
    // Built-in Excel date/datetime number format IDs.
    if matches!(id, 14..=22 | 27..=36 | 45..=47 | 50..=58) {
        return CellFormatKind::Date;
    }
    // Built-in Excel currency/accounting IDs.
    if matches!(id, 5..=8 | 41..=44) {
        return CellFormatKind::Currency("¥".to_string());
    }
    let Some(code) = format_code else {
        return CellFormatKind::General;
    };
    // Parse bracketed tokens first: in Excel format syntax, `[$<sym>-<lcid>]` specifies a currency
    // symbol ONLY when `<sym>` is non-empty (e.g. `[$¥-804]`). `[$-804]` / `[$-F800]` / `[$-zh-CN]`
    // have an empty symbol and are purely locale tags, NOT USD `$` currency!
    let mut unbracketed = String::with_capacity(code.len());
    let mut in_bracket = false;
    let mut in_quote = false;
    let mut bracket_buf = String::new();
    for c in code.chars() {
        match c {
            '"' => {
                in_quote = !in_quote;
                if !in_bracket {
                    unbracketed.push(c);
                }
            }
            '[' if !in_quote => {
                in_bracket = true;
                bracket_buf.clear();
            }
            ']' if !in_quote && in_bracket => {
                in_bracket = false;
                if let Some(rest) = bracket_buf.strip_prefix('$') {
                    let sym = rest.split('-').next().unwrap_or("");
                    if !sym.is_empty() {
                        return CellFormatKind::Currency(sym.to_string());
                    }
                }
            }
            _ if in_bracket => bracket_buf.push(c),
            _ => unbracketed.push(c),
        }
    }
    let unbracketed_lower = unbracketed.to_ascii_lowercase();
    for sym in ["¥", "￥", "$", "€", "£"] {
        if unbracketed.contains(sym) {
            return CellFormatKind::Currency(sym.to_string());
        }
    }
    if unbracketed_lower.contains("rmb")
        || unbracketed_lower.contains("cny")
        || unbracketed.contains("元")
    {
        return CellFormatKind::Currency("¥".to_string());
    }
    // Strip quoted strings before checking date letters.
    let mut cleaned = String::with_capacity(unbracketed_lower.len());
    let mut in_quote = false;
    for c in unbracketed_lower.chars() {
        match c {
            '"' => in_quote = !in_quote,
            _ if !in_quote => cleaned.push(c),
            _ => {}
        }
    }
    let has_date_tokens = (cleaned.contains("yy") && cleaned.contains('m'))
        || (cleaned.contains('m') && cleaned.contains('d'))
        || (unbracketed.contains('年') && unbracketed.contains('月'));
    if has_date_tokens {
        return CellFormatKind::Date;
    }
    CellFormatKind::General
}

/// Converts an Excel 1900-system serial date number (e.g. `45640`) to `YYYY-MM-DD`.
fn excel_serial_to_iso_date(serial: f64) -> Option<String> {
    if !(20_000.0..=80_000.0).contains(&serial) {
        return None;
    }
    // Excel epoch is 1899-12-30 (accounting for Excel's 1900-02-29 leap year bug for serial >= 60).
    let days_since_1899_12_30 = serial.floor() as i64;
    let unix_days = days_since_1899_12_30 - 25_569; // days between 1899-12-30 and 1970-01-01
    let z = unix_days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    if !(1900..=2150).contains(&year) {
        return None;
    }
    Some(format!("{year:04}-{m:02}-{d:02}"))
}

fn format_numeric_currency(value: &str, symbol: &str) -> Option<String> {
    let trimmed = value.trim();
    let n: f64 = trimmed.parse().ok()?;
    if !n.is_finite() || n.abs() < 0.01 {
        return None;
    }
    let formatted_num = if (n.fract()).abs() < 1e-9 && n.abs() < 1e15 {
        format!("{n:.0}")
    } else {
        let s = format!("{n:.2}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    };
    Some(format!("{symbol}{formatted_num}"))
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

    if let Ok(mut entry) = archive.by_name("docProps/custom.xml") {
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_ok() {
            if xml.contains("<property") {
                items.push(HiddenMetadataItem {
                    kind: "custom_prop".into(),
                    label: "自定义属性".into(),
                    detail: "自定义文档属性".into(),
                });
            }
        }
    }

    if let Ok(mut entry) = archive.by_name("xl/workbook.xml") {
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_ok() {
            let custom_sheets = extract_custom_sheet_names(&xml);
            if !custom_sheets.is_empty() {
                items.push(HiddenMetadataItem {
                    kind: "sheet_names".into(),
                    label: "工作表名".into(),
                    detail: format!("工作表名（{}）", custom_sheets.join("、")),
                });
            }
        }
    }

    let mut comment_parts = Vec::new();
    let mut pivot_cache_count = 0usize;
    let mut chart_count = 0usize;
    let mut has_thumbnail = false;
    let mut header_footer_count = 0usize;

    let all_names: Vec<String> = (0..archive.len())
        .filter_map(|i| archive.name_for_index(i).map(|s| s.to_string()))
        .collect();

    for name in &all_names {
        if is_xlsx_comment_part(name) || is_xlsx_threaded_comment_part(name) {
            comment_parts.push(name.clone());
        } else if is_xlsx_pivot_cache_part(name) {
            pivot_cache_count += 1;
        } else if is_xlsx_chart_part(name) {
            chart_count += 1;
        } else if is_docx_thumbnail_part(name) {
            has_thumbnail = true;
        } else if is_xlsx_sheet_part(name) {
            if let Ok(mut entry) = archive.by_name(name) {
                let mut xml = String::new();
                if entry.read_to_string(&mut xml).is_ok() {
                    header_footer_count += extract_header_footer_texts(&xml).len();
                }
            }
        }
    }

    let mut total_comments = 0usize;
    for part in comment_parts {
        if let Ok(mut entry) = archive.by_name(&part) {
            let mut xml = String::new();
            if entry.read_to_string(&mut xml).is_ok() {
                let mut reader = Reader::from_str(&xml);
                loop {
                    match reader.read_event() {
                        Ok(Event::Start(s))
                            if matches!(
                                local_name(s.name().as_ref()),
                                b"comment" | b"threadedComment"
                            ) =>
                        {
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
    if pivot_cache_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "pivot_cache".into(),
            label: "透视表缓存".into(),
            detail: format!("透视表缓存 {pivot_cache_count} 处"),
        });
    }
    if chart_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "charts_diagrams".into(),
            label: "图表".into(),
            detail: format!("内嵌图表 {chart_count} 处"),
        });
    }
    if header_footer_count > 0 {
        items.push(HiddenMetadataItem {
            kind: "header_footer".into(),
            label: "页眉/页脚".into(),
            detail: format!("工作表页眉/页脚 {header_footer_count} 处"),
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

fn extract_custom_sheet_names(workbook_xml: &str) -> Vec<String> {
    let mut reader = Reader::from_str(workbook_xml);
    let mut custom_sheets = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Empty(s)) | Ok(Event::Start(s))
                if local_name(s.name().as_ref()) == b"sheet" =>
            {
                let sheet_name = attr_value(&s, b"name");
                let trimmed = sheet_name.trim();
                let is_generic = trimmed.starts_with("Sheet")
                    && trimmed[5..].chars().all(|c| c.is_ascii_digit());
                if !trimmed.is_empty() && !is_generic {
                    custom_sheets.push(trimmed.to_string());
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    custom_sheets
}

fn extract_header_footer_texts(sheet_xml: &str) -> Vec<String> {
    let mut reader = Reader::from_str(sheet_xml);
    let mut out = Vec::new();
    let mut active = false;
    let mut buf = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(s)) if is_header_footer_tag(local_name(s.name().as_ref())) => {
                active = true;
                buf.clear();
            }
            Ok(Event::Text(t)) if active => {
                if let Ok(u) = t.unescape() {
                    buf.push_str(&u);
                }
            }
            Ok(Event::End(e)) if active && is_header_footer_tag(local_name(e.name().as_ref())) => {
                active = false;
                let trimmed = buf.trim();
                if !trimmed.is_empty() {
                    out.push(trimmed.to_string());
                }
                buf.clear();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
}

fn extract_pivot_cache_strings(xml: &str) -> Vec<String> {
    let mut reader = Reader::from_str(xml);
    let mut out = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(s)) | Ok(Event::Empty(s)) => {
                let qname = s.name();
                let ln = local_name(qname.as_ref());
                if ln == b"s" {
                    let v = attr_value(&s, b"v");
                    if !v.trim().is_empty() {
                        out.push(v);
                    }
                } else if ln == b"cacheField" {
                    let n = attr_value(&s, b"name");
                    if !n.trim().is_empty() {
                        out.push(n);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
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
        .find(|a| local_name(a.key.as_ref()) == key)
        .and_then(|a| a.unescape_value().ok().map(|v| v.into_owned()))
        .unwrap_or_default()
}

/// Text of a cell that keeps its value in `<v>`: formula results, long identifier numbers,
/// currency-formatted amounts, and Excel date serials.
fn value_cell_text(cell_type: &str, value: &str, fmt: &CellFormatKind) -> Option<String> {
    match cell_type {
        "str" => (!value.trim().is_empty()).then(|| value.to_string()),
        "" | "n" => {
            let value = value.trim();
            if value.is_empty() {
                return None;
            }
            if (11..=19).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit()) {
                return Some(value.to_string());
            }
            if let Ok(n) = value.parse::<f64>() {
                if n.fract() == 0.0 && (1e10..1e19).contains(&n) {
                    return Some(format!("{n:.0}"));
                }
                match fmt {
                    CellFormatKind::Date => return excel_serial_to_iso_date(n),
                    CellFormatKind::Currency(sym) => return format_numeric_currency(value, sym),
                    CellFormatKind::General => {}
                }
            }
            None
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

const EXCEL_MAX_COLS: usize = 16_384; // XFD

fn parse_cell_col_index(cell_ref: &str) -> Option<usize> {
    let mut col = 0usize;
    let mut saw_letter = false;
    for b in cell_ref.bytes() {
        if b.is_ascii_alphabetic() {
            saw_letter = true;
            let digit = usize::from(b.to_ascii_uppercase() - b'A') + 1;
            col = col.checked_mul(26)?.checked_add(digit)?;
            if col > EXCEL_MAX_COLS {
                return None;
            }
        } else {
            break;
        }
    }
    saw_letter.then_some(col - 1)
}

fn extract_threaded_comment_texts(xml: &str) -> Result<Vec<String>, String> {
    let mut reader = Reader::from_str(xml);
    let mut out = Vec::new();
    let mut in_text = false;
    let mut buf = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(s)) if local_name(s.name().as_ref()) == b"text" => {
                in_text = true;
                buf.clear();
            }
            Ok(Event::Text(t)) if in_text => {
                if let Ok(u) = t.unescape() {
                    buf.push_str(&u);
                }
            }
            Ok(Event::End(e)) if in_text && local_name(e.name().as_ref()) == b"text" => {
                in_text = false;
                let trimmed = buf.trim();
                if !trimmed.is_empty() {
                    out.push(trimmed.to_string());
                }
            }
            Ok(Event::Eof) => return Ok(out),
            Err(e) => return Err(format!("解析 XLSX 线程批注失败: {e}")),
            _ => {}
        }
    }
}

fn extract_formula_literals_from_xml(xml: &str, tag: &[u8]) -> Result<Vec<String>, String> {
    let mut reader = Reader::from_str(xml);
    let mut out = Vec::new();
    let mut in_tag = false;
    let mut buf = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(s)) if local_name(s.name().as_ref()) == tag => {
                in_tag = true;
                buf.clear();
            }
            Ok(Event::Text(t)) if in_tag => {
                if let Ok(u) = t.unescape() {
                    buf.push_str(&u);
                }
            }
            Ok(Event::End(e)) if in_tag && local_name(e.name().as_ref()) == tag => {
                in_tag = false;
                if !buf.to_ascii_uppercase().contains("HYPERLINK") {
                    out.extend(links::extract_formula_quoted_texts(&buf));
                }
            }
            Ok(Event::Eof) => return Ok(out),
            Err(e) => return Err(format!("解析 XLSX 公式失败: {e}")),
            _ => {}
        }
    }
}

/// A sheet's non-empty rows.
#[derive(Default)]
struct SheetRows {
    rows: Vec<Vec<SheetCell>>,
    /// Sheet row number of each entry in `rows`.
    numbers: Vec<usize>,
    /// Merged areas over several rows: (first row number, column, last row number).
    merges: Vec<(usize, usize, usize)>,
}

fn parse_merge(area: &str) -> Option<(usize, usize, usize)> {
    let (from, to) = area.split_once(':')?;
    let row = |r: &str| r.trim_start_matches(|c: char| !c.is_ascii_digit()).parse::<usize>().ok();
    let (first, last) = (row(from)?, row(to)?);
    (last > first).then_some((first, parse_cell_col_index(from)?, last))
}

/// The preview shows line breaks inside a cell as spaces. Replace what the preview replaced, and keep
/// the breaks everywhere else.
fn transform_cell_text(text: &str, transform_fn: &dyn Fn(&str) -> String) -> String {
    let flat = text.replace(['\t', '\r', '\n'], " ");
    if flat == text {
        return transform_fn(text);
    }
    let new = transform_fn(&flat);
    let mut out = String::with_capacity(new.len());
    let mut at = 0;
    for (start, end, piece) in compute_char_edit_hunks(&flat, &new) {
        out.push_str(&text[at..start]);
        out.push_str(piece);
        at = end;
    }
    out + &text[at..]
}

struct SheetCell {
    /// Text with its line breaks.
    raw: String,
    /// Position among the non-empty `<c>` elements of the sheet.
    ordinal: usize,
    col: usize,
    text: String,
    shared: Option<usize>,
    /// An ordinary number, which only matters next to a label or a money unit.
    plain_number: bool,
}

fn plain_number_text(cell_type: &str, value: &str) -> Option<String> {
    let value = value.trim();
    let (int, frac) = value.split_once('.').unwrap_or((value, "0"));
    let digits = |s: &str, max: usize| {
        (1..=max).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
    };
    (matches!(cell_type, "" | "n") && digits(int, 15) && digits(frac, 6)).then(|| value.to_string())
}

fn read_sheet_cells(
    xml: &str,
    shared_strings: &[String],
    styles: &StyleFormats,
) -> Result<SheetRows, String> {
    let mut reader = Reader::from_str(xml);
    let mut sheet = SheetRows::default();
    let mut row_number = 0usize;
    let mut row: Vec<SheetCell> = Vec::new();
    let mut cell_type = String::new();
    let mut cell_style = String::new();
    let (mut inline, mut value) = (String::new(), String::new());
    let (mut in_t, mut in_v) = (false, false);
    let (mut col, mut next_col, mut count) = (0usize, 0usize, 0usize);

    loop {
        match reader.read_event() {
            Ok(Event::Start(s)) => match local_name(s.name().as_ref()) {
                b"mergeCell" => sheet.merges.extend(parse_merge(&attr_value(&s, b"ref"))),
                b"row" => {
                    row_number = attr_value(&s, b"r").parse().unwrap_or(row_number + 1);
                    row.clear();
                    next_col = 0;
                }
                b"c" => {
                    cell_type = attr_value(&s, b"t");
                    cell_style = attr_value(&s, b"s");
                    col = parse_cell_col_index(&attr_value(&s, b"r")).unwrap_or(next_col);
                    next_col = col + 1;
                    count += 1;
                    inline.clear();
                    value.clear();
                }
                b"t" => in_t = true,
                b"v" => in_v = true,
                _ => {}
            },
            Ok(Event::Empty(s)) if local_name(s.name().as_ref()) == b"mergeCell" => {
                sheet.merges.extend(parse_merge(&attr_value(&s, b"ref")));
            }
            Ok(Event::Text(t)) if in_t || in_v => {
                if let Ok(u) = t.unescape() {
                    if in_t { &mut inline } else { &mut value }.push_str(&u);
                }
            }
            Ok(Event::End(e)) => match local_name(e.name().as_ref()) {
                b"t" => in_t = false,
                b"v" => in_v = false,
                b"c" => {
                    let (mut shared, mut plain_number) = (None, false);
                    let text = if !inline.trim().is_empty() {
                        Some(inline.clone())
                    } else if cell_type == "s" {
                        shared = value.trim().parse::<usize>().ok();
                        shared.and_then(|i| shared_strings.get(i)).filter(|s| !s.trim().is_empty()).cloned()
                    } else {
                        let fmt = styles.kind_for_style_attr(&cell_style);
                        value_cell_text(&cell_type, &value, fmt).or_else(|| {
                            plain_number = true;
                            plain_number_text(&cell_type, &value)
                        })
                    };
                    if let Some(text) = text {
                        row.push(SheetCell {
                            ordinal: count - 1,
                            col,
                            text: text.replace(['\t', '\r', '\n'], " "),
                            raw: text,
                            shared,
                            plain_number,
                        });
                    }
                }
                b"row" => {
                    if !row.is_empty() {
                        sheet.rows.push(std::mem::take(&mut row));
                        sheet.numbers.push(row_number);
                    }
                }
                _ => {}
            },
            Ok(Event::Eof) => return Ok(sheet),
            Err(e) => return Err(format!("解析 XLSX XML 失败: {e}")),
            _ => {}
        }
    }
}

fn is_money_unit(text: &str) -> bool {
    let t = text.trim();
    let t = t.strip_prefix(['百', '千', '万', '亿']).unwrap_or(t);
    ["元", "人民币", "美元", "美金", "欧元", "港元", "港币", "英镑", "日元"].iter().any(|u| t.starts_with(u))
}

fn is_money_sign(text: &str) -> bool {
    matches!(text.trim(), "¥" | "￥" | "$" | "€" | "£" | "RMB" | "CNY" | "USD" | "EUR" | "HKD" | "GBP" | "JPY")
}

/// Labelled values of a sheet. Ordinary numbers that nothing explains are dropped from `rows`.
fn explain_cells(sheet: &mut SheetRows) -> Vec<TableField> {
    let SheetRows { rows, numbers, merges } = sheet;
    let mut cols: Vec<usize> = rows.iter().flatten().map(|c| c.col).collect();
    cols.sort_unstable();
    cols.dedup();
    let mut grid: Vec<Vec<String>> = rows
        .iter()
        .map(|row| {
            let mut line = vec![String::new(); cols.len()];
            for cell in row {
                line[cols.binary_search(&cell.col).unwrap()] = cell.raw.clone();
            }
            line
        })
        .collect();
    let merges: Vec<_> = merges
        .iter()
        .filter_map(|&(first, col, last)| {
            let row = numbers.binary_search(&first).ok()?;
            let end = numbers.partition_point(|&n| n <= last);
            Some((row, cols.binary_search(&col).ok()?, end - 1))
        })
        .collect();
    fill_merged_labels(&mut grid, &merges);
    let fields = fields_in_grid(&grid);
    let hits: HashSet<(usize, usize)> =
        scan_grid(&grid).into_iter().map(|h| (h.row, cols[h.col])).collect();
    for (r, row) in rows.iter_mut().enumerate() {
        let keep: Vec<bool> = (0..row.len())
            .map(|i| {
                !row[i].plain_number
                    || hits.contains(&(r, row[i].col))
                    || row.get(i + 1).is_some_and(|c| c.col == row[i].col + 1 && is_money_unit(&c.text))
                    || (i > 0 && row[i - 1].col + 1 == row[i].col && is_money_sign(&row[i - 1].text))
            })
            .collect();
        let mut keep = keep.into_iter();
        row.retain(|_| keep.next().unwrap());
    }
    rows.retain(|row| !row.is_empty());
    fields
}

/// Tab-aligned by column index so header-column relationships (`姓名` above `张三`) are preserved.
fn aligned_row(row: &[SheetCell]) -> Vec<String> {
    let mut line = vec![String::new(); row.iter().map(|c| c.col + 1).max().unwrap_or(0)];
    for cell in row {
        line[cell.col] = cell.text.clone();
    }
    line
}

/// Cells whose new text depends on more than the cell itself.
#[derive(Default)]
struct SheetPlan {
    /// Ordinary numbers that may be replaced.
    numbers: HashSet<usize>,
    cells: HashMap<usize, String>,
    /// Shared strings to replace, by index.
    strings: HashMap<usize, String>,
}

fn plan_sheets<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    styles: &StyleFormats,
    row_mappings: Option<&RowMappings>,
) -> Result<HashMap<String, SheetPlan>, String> {
    let mut shared_xml = String::new();
    if let Ok(mut part) = archive.by_name("xl/sharedStrings.xml") {
        part.read_to_string(&mut shared_xml).map_err(|e| e.to_string())?;
    }
    let shared_strings = extract_shared_strings(&shared_xml)?;
    let names: Vec<String> = archive.file_names().filter(|n| is_xlsx_sheet_part(n)).map(String::from).collect();
    let mut plans = HashMap::new();
    let mut uses: HashMap<usize, Vec<(String, usize, Option<String>)>> = HashMap::new();
    for name in names {
        let mut xml = String::new();
        archive
            .by_name(&name)
            .map_err(|e| e.to_string())?
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取 {name} 失败: {e}"))?;
        let mut sheet = read_sheet_cells(&xml, &shared_strings, styles)?;
        explain_cells(&mut sheet);
        let mut plan = SheetPlan::default();
        for row in &sheet.rows {
            let mut changed: HashMap<usize, String> = row_mappings
                .map(|m| m.replace(&aligned_row(row)).into_iter().collect())
                .unwrap_or_default();
            for cell in row {
                if cell.plain_number {
                    plan.numbers.insert(cell.ordinal);
                }
                let new_text = changed.remove(&cell.col);
                match cell.shared {
                    Some(idx) => uses.entry(idx).or_default().push((name.clone(), cell.ordinal, new_text)),
                    None => {
                        new_text.map(|t| plan.cells.insert(cell.ordinal, t));
                    }
                }
            }
        }
        plans.insert(name, plan);
    }
    // A shared string goes only when every cell using it changes the same way.
    let mut strings = SheetPlan::default();
    for (idx, cells) in uses {
        if cells.iter().all(|(_, _, t)| *t == cells[0].2) {
            if let Some(text) = &cells[0].2 {
                strings.strings.insert(idx, text.clone());
            }
            continue;
        }
        for (name, ordinal, text) in cells {
            if let (Some(plan), Some(text)) = (plans.get_mut(&name), text) {
                plan.cells.insert(ordinal, text);
            }
        }
    }
    plans.insert("xl/sharedStrings.xml".to_string(), strings);
    Ok(plans)
}

fn read_xlsx_archive_text<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
) -> Result<(String, Vec<TableField>), String> {
    let mut lines = Vec::new();
    let mut fields = Vec::new();
    let mut link_texts = Vec::new();

    let styles = if let Ok(mut st) = archive.by_name("xl/styles.xml") {
        let mut xml = String::new();
        if st.read_to_string(&mut xml).is_ok() {
            StyleFormats::from_styles_xml(&xml)
        } else {
            StyleFormats::default()
        }
    } else {
        StyleFormats::default()
    };

    let shared_strings = if let Ok(mut ss) = archive.by_name("xl/sharedStrings.xml") {
        let mut xml = String::new();
        ss.read_to_string(&mut xml).map_err(|e| e.to_string())?;
        extract_shared_strings(&xml)?
    } else {
        Vec::new()
    };
    let mut used_shared = vec![false; shared_strings.len()];

    let mut custom_sheet_names = Vec::new();
    if let Ok(mut wb) = archive.by_name("xl/workbook.xml") {
        let mut xml = String::new();
        if wb.read_to_string(&mut xml).is_ok() {
            custom_sheet_names = extract_custom_sheet_names(&xml);
        }
    }

    let part_names: Vec<String> = (0..archive.len())
        .filter_map(|i| {
            let name = archive.name_for_index(i)?.to_string();
            if is_xlsx_sheet_part(&name)
                || is_xlsx_drawing_part(&name)
                || is_xlsx_comment_part(&name)
                || is_xlsx_threaded_comment_part(&name)
                || is_xlsx_chart_part(&name)
                || is_xlsx_pivot_cache_part(&name)
                || name.ends_with(".rels")
            {
                Some(name)
            } else {
                None
            }
        })
        .collect();

    let mut drawing_lines = Vec::new();
    let mut comment_lines = Vec::new();
    let mut extra_lines = Vec::new();
    let mut formula_literals = Vec::new();

    for name in part_names {
        if let Ok(mut part) = archive.by_name(&name) {
            let mut xml = String::new();
            part.read_to_string(&mut xml).map_err(|e| e.to_string())?;
            link_texts.extend(links::collect_link_texts(&xml)?);
            if is_xlsx_drawing_part(&name) {
                for line in extract_grouped_text(&xml, b"p")? {
                    drawing_lines.push(format!("文本框：{}", line.trim()));
                }
            } else if is_xlsx_comment_part(&name) {
                for line in extract_grouped_text(&xml, b"text")? {
                    comment_lines.push(format!("批注：{}", line.trim()));
                }
            } else if is_xlsx_threaded_comment_part(&name) {
                for line in extract_threaded_comment_texts(&xml)? {
                    comment_lines.push(format!("批注：{}", line.trim()));
                }
            } else if name == "xl/workbook.xml" {
                formula_literals.extend(extract_formula_literals_from_xml(&xml, b"definedName")?);
            } else if is_xlsx_chart_part(&name) {
                let texts = pptx::extract_chart_texts(&xml)?;
                for t in texts {
                    extra_lines.push(format!("图表文字：{t}"));
                }
            } else if is_xlsx_pivot_cache_part(&name) {
                for s in extract_pivot_cache_strings(&xml) {
                    if !shared_strings.iter().any(|ss| ss == &s) {
                        extra_lines.push(format!("透视表缓存：{s}"));
                    }
                }
            } else if is_xlsx_sheet_part(&name) {
                let mut sheet = read_sheet_cells(&xml, &shared_strings, &styles)?;
                for idx in sheet.rows.iter().flatten().filter_map(|c| c.shared) {
                    if let Some(used) = used_shared.get_mut(idx) {
                        *used = true;
                    }
                }
                fields.extend(explain_cells(&mut sheet));
                lines.extend(sheet.rows.iter().map(|row| aligned_row(row).join("\t")));
                for hf in extract_header_footer_texts(&xml) {
                    extra_lines.push(format!("页眉页脚：{hf}"));
                }
                formula_literals.extend(extract_formula_literals_from_xml(&xml, b"f")?);
            }
        }
    }

    for (idx, s) in shared_strings.into_iter().enumerate() {
        if !used_shared[idx] && !s.trim().is_empty() {
            lines.push(s);
        }
    }

    let body_snapshot = lines.join("\n");
    for sname in custom_sheet_names {
        if !body_snapshot.contains(&sname) {
            extra_lines.push(format!("工作表名：{sname}"));
        }
    }
    for lit in formula_literals {
        let t = lit.trim();
        if !t.is_empty() && !body_snapshot.contains(t) && !extra_lines.iter().any(|l| l.contains(t)) {
            extra_lines.push(format!("公式文本：{t}"));
        }
    }

    lines.extend(drawing_lines);
    lines.extend(comment_lines);
    lines.extend(extra_lines);
    let hidden = links::hidden_link_lines(&link_texts, &lines.join("\n"));
    lines.extend(hidden);
    Ok((lines.join("\n"), fields))
}

pub fn read_xlsx_text(path: &Path) -> Result<String, String> {
    read_xlsx_content(path).map(|(text, _)| text)
}

/// Text plus the labelled values of its tables.
pub fn read_xlsx_content(path: &Path) -> Result<(String, Vec<TableField>), String> {
    let file = File::open(path).map_err(|e| format!("打开 XLSX 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("解压 XLSX 失败: {e}"))?;
    read_xlsx_archive_text(&mut archive)
}

pub(crate) fn read_xlsx_bytes_text(bytes: &[u8]) -> Result<(String, Vec<TableField>), String> {
    let cursor = Cursor::new(bytes);
    let mut archive = ZipArchive::new(cursor).map_err(|e| format!("解压内嵌 XLSX 失败: {e}"))?;
    read_xlsx_archive_text(&mut archive)
}

fn sanitize_excel_sheet_name(raw: &str, used: &mut HashSet<String>) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            ':' | '\\' | '/' | '?' | '*' | '[' | ']' => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('\'');
    let base: String = if trimmed.is_empty() {
        "Sheet".to_string()
    } else {
        trimmed.chars().take(31).collect()
    };
    if used.insert(base.to_lowercase()) {
        return base;
    }
    for n in 2..=999 {
        let suffix = format!("_{n}");
        let max_base = 31usize.saturating_sub(suffix.chars().count());
        let candidate: String = base.chars().take(max_base).collect::<String>() + &suffix;
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
    }
    base
}

pub(crate) fn rewrite_sheet_refs_in_formula(formula: &str, renames: &[(String, String)]) -> String {
    if renames.is_empty() {
        return formula.to_string();
    }
    let mut sorted: Vec<(&str, &str)> = renames
        .iter()
        .map(|(o, n)| (o.as_str(), n.as_str()))
        .collect();
    sorted.sort_by(|a, b| b.0.len().cmp(&a.0.len()));

    let is_ident_char = |c: char| c.is_alphanumeric() || c == '_' || c == '.';
    let mut out = String::with_capacity(formula.len());
    let mut i = 0usize;
    let mut in_double_quote = false;
    let mut in_single_quote = false;

    while i < formula.len() {
        let ch = formula[i..].chars().next().unwrap();
        if in_double_quote {
            out.push(ch);
            if ch == '"' {
                if formula[i + 1..].starts_with('"') {
                    out.push('"');
                    i += 2;
                    continue;
                }
                in_double_quote = false;
            }
            i += ch.len_utf8();
            continue;
        }
        if !in_single_quote && ch == '"' {
            in_double_quote = true;
            out.push('"');
            i += 1;
            continue;
        }
        if ch == '\'' && !in_single_quote {
            // Try matching a quoted sheet reference `'old'!`
            let mut matched = None;
            for &(old, new) in &sorted {
                let quoted_old = format!("'{}'!", old.replace('\'', "''"));
                if formula[i..].starts_with(&quoted_old) {
                    matched = Some((quoted_old.len(), format!("'{}'!", new.replace('\'', "''"))));
                    break;
                }
            }
            if let Some((len, repl)) = matched {
                out.push_str(&repl);
                i += len;
                continue;
            }
            in_single_quote = true;
            out.push('\'');
            i += 1;
            continue;
        }
        if in_single_quote {
            out.push(ch);
            if ch == '\'' {
                if formula[i + 1..].starts_with('\'') {
                    out.push('\'');
                    i += 2;
                    continue;
                }
                in_single_quote = false;
            }
            i += ch.len_utf8();
            continue;
        }
        // Outside quotes: try bare sheet ref `old!` only at a clean left boundary.
        let at_boundary = out.chars().next_back().is_none_or(|p| !is_ident_char(p));
        if at_boundary {
            let mut matched = None;
            for &(old, new) in &sorted {
                let bare_old = format!("{old}!");
                if formula[i..].starts_with(&bare_old) {
                    let needs_quote = new.chars().any(|c| !c.is_alphanumeric() && c != '_');
                    let bare_new = if needs_quote {
                        format!("'{}'!", new.replace('\'', "''"))
                    } else {
                        format!("{new}!")
                    };
                    matched = Some((bare_old.len(), bare_new));
                    break;
                }
            }
            if let Some((len, repl)) = matched {
                out.push_str(&repl);
                i += len;
                continue;
            }
        }
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Transforms `<sheet name="..."/>` and `<definedName>` inside `xl/workbook.xml`, returning the
/// rewritten XML and the list of `(old_name, new_name)` renames so worksheet formulas stay valid.
fn transform_workbook_xml(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<(String, Vec<(String, String)>), String> {
    // Pass 1: collect all sheet names first and pre-register unchanged names so renamed sheets
    // can never collide with a later unchanged sheet.
    let mut sheet_names: Vec<String> = Vec::new();
    {
        let mut reader = Reader::from_str(xml);
        loop {
            match reader.read_event() {
                Ok(Event::Start(s)) | Ok(Event::Empty(s))
                    if local_name(s.name().as_ref()) == b"sheet" =>
                {
                    sheet_names.push(attr_value(&s, b"name"));
                }
                Ok(Event::Eof) => break,
                Err(e) => return Err(format!("解析 xl/workbook.xml 失败: {e}")),
                _ => {}
            }
        }
    }
    let mut renames: Vec<(String, String)> = Vec::new();
    let mut used_names: HashSet<String> = HashSet::new();
    let transformed_names: Vec<(String, String)> = sheet_names
        .into_iter()
        .map(|old_name| {
            let transformed = transform_fn(&old_name);
            if transformed == old_name {
                used_names.insert(old_name.to_lowercase());
            }
            (old_name, transformed)
        })
        .collect();
    for (old_name, transformed) in transformed_names {
        if transformed != old_name {
            let safe = sanitize_excel_sheet_name(&transformed, &mut used_names);
            renames.push((old_name, safe));
        }
    }

    let rename_map: HashMap<&str, &str> = renames
        .iter()
        .map(|(o, n)| (o.as_str(), n.as_str()))
        .collect();

    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut in_defined_name = false;
    let mut dn_buf = String::new();

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 xl/workbook.xml 失败: {e}")),
        };
        match ev {
            Event::Start(s) if local_name(s.name().as_ref()) == b"sheet" => {
                let rebuilt = rebuild_sheet_start(&s, &rename_map);
                writer.write_event(Event::Start(rebuilt)).map_err(|e| e.to_string())?;
            }
            Event::Empty(s) if local_name(s.name().as_ref()) == b"sheet" => {
                let rebuilt = rebuild_sheet_start(&s, &rename_map);
                writer.write_event(Event::Empty(rebuilt)).map_err(|e| e.to_string())?;
            }
            Event::Start(s) if local_name(s.name().as_ref()) == b"definedName" => {
                in_defined_name = true;
                dn_buf.clear();
                writer.write_event(Event::Start(s)).map_err(|e| e.to_string())?;
            }
            Event::Text(t) if in_defined_name => {
                if let Ok(u) = t.unescape() {
                    dn_buf.push_str(&u);
                }
            }
            Event::End(e) if local_name(e.name().as_ref()) == b"definedName" && in_defined_name => {
                in_defined_name = false;
                let updated_refs = rewrite_sheet_refs_in_formula(&dn_buf, &renames);
                let final_dn = links::transform_formula(&updated_refs, transform_fn);
                if !final_dn.is_empty() {
                    writer
                        .write_event(Event::Text(BytesText::new(&final_dn)))
                        .map_err(|err| err.to_string())?;
                }
                writer.write_event(Event::End(e)).map_err(|err| err.to_string())?;
            }
            other => {
                writer.write_event(other).map_err(|e| e.to_string())?;
            }
        }
    }

    let out = String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("workbook.xml UTF-8 编码失败: {e}"))?;
    Ok((out, renames))
}

fn rebuild_sheet_start(s: &BytesStart<'_>, rename_map: &HashMap<&str, &str>) -> BytesStart<'static> {
    let tag_name = String::from_utf8_lossy(s.name().as_ref()).into_owned();
    let mut rebuilt = BytesStart::new(tag_name);
    for attr in s.attributes().flatten() {
        let key_str = String::from_utf8_lossy(attr.key.as_ref()).into_owned();
        let val = attr
            .unescape_value()
            .map(|v| v.into_owned())
            .unwrap_or_else(|_| String::from_utf8_lossy(attr.value.as_ref()).into_owned());
        if local_name(attr.key.as_ref()) == b"name" {
            if let Some(&new_name) = rename_map.get(val.as_str()) {
                rebuilt.push_attribute((key_str.as_str(), new_name));
                continue;
            }
        }
        rebuilt.push_attribute((key_str.as_str(), val.as_str()));
    }
    rebuilt
}

fn transform_pivot_cache_xml(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析透视表缓存 XML 失败: {e}")),
        };
        let next = match ev {
            Event::Start(s) => Event::Start(transform_pivot_start(&s, transform_fn)),
            Event::Empty(s) => Event::Empty(transform_pivot_start(&s, transform_fn)),
            other => other,
        };
        writer.write_event(next).map_err(|e| e.to_string())?;
    }
    String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("透视表缓存 UTF-8 编码失败: {e}"))
}

fn transform_pivot_start(
    s: &BytesStart<'_>,
    transform_fn: &dyn Fn(&str) -> String,
) -> BytesStart<'static> {
    let qname = s.name();
    let ln = local_name(qname.as_ref());
    let target_attrs: &[&[u8]] = match ln {
        b"s" => &[b"v"],
        b"cacheField" => &[b"name", b"caption"],
        _ => return s.clone().into_owned(),
    };
    let tag_name = String::from_utf8_lossy(s.name().as_ref()).into_owned();
    let mut rebuilt = BytesStart::new(tag_name);
    for attr in s.attributes().flatten() {
        let key_str = String::from_utf8_lossy(attr.key.as_ref()).into_owned();
        let val = attr
            .unescape_value()
            .map(|v| v.into_owned())
            .unwrap_or_else(|_| String::from_utf8_lossy(attr.value.as_ref()).into_owned());
        if target_attrs.contains(&local_name(attr.key.as_ref())) {
            let replaced = transform_fn(&val);
            rebuilt.push_attribute((key_str.as_str(), replaced.as_str()));
        } else {
            rebuilt.push_attribute((key_str.as_str(), val.as_str()));
        }
    }
    rebuilt
}

fn transform_table_xml(xml: &str, transform_fn: &dyn Fn(&str) -> String) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 XLSX 表格定义 XML 失败: {e}")),
        };
        let next = match ev {
            Event::Start(s) if local_name(s.name().as_ref()) == b"tableColumn" => {
                Event::Start(transform_table_col_start(&s, transform_fn))
            }
            Event::Empty(s) if local_name(s.name().as_ref()) == b"tableColumn" => {
                Event::Empty(transform_table_col_start(&s, transform_fn))
            }
            other => other,
        };
        writer.write_event(next).map_err(|e| e.to_string())?;
    }
    String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("XLSX 表格定义 UTF-8 编码失败: {e}"))
}

fn transform_table_col_start(
    s: &BytesStart<'_>,
    transform_fn: &dyn Fn(&str) -> String,
) -> BytesStart<'static> {
    let tag_name = String::from_utf8_lossy(s.name().as_ref()).into_owned();
    let mut rebuilt = BytesStart::new(tag_name);
    for attr in s.attributes().flatten() {
        let key_str = String::from_utf8_lossy(attr.key.as_ref()).into_owned();
        let val = attr
            .unescape_value()
            .map(|v| v.into_owned())
            .unwrap_or_else(|_| String::from_utf8_lossy(attr.value.as_ref()).into_owned());
        if local_name(attr.key.as_ref()) == b"name" {
            let replaced = transform_fn(&val);
            rebuilt.push_attribute((key_str.as_str(), replaced.as_str()));
        } else {
            rebuilt.push_attribute((key_str.as_str(), val.as_str()));
        }
    }
    rebuilt
}

fn transform_xlsx_comments_xml(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
    scrub_authors: bool,
) -> Result<String, String> {
    let base = transform_xlsx_xml(xml, transform_fn)?;
    if !scrub_authors {
        return Ok(base);
    }
    let mut reader = Reader::from_str(&base);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut in_author = false;
    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 XLSX 批注作者失败: {e}")),
        };
        match &ev {
            Event::Start(s) if local_name(s.name().as_ref()) == b"author" => {
                in_author = true;
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::End(e) if local_name(e.name().as_ref()) == b"author" => {
                in_author = false;
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::Text(_) | Event::CData(_) if in_author => {}
            _ => {
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
        }
    }
    String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("XLSX 批注 UTF-8 编码失败: {e}"))
}

fn transform_threaded_comments_xml(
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
            Err(e) => return Err(format!("解析 XLSX 线程批注失败: {e}")),
        };
        match ev {
            Event::Start(ref s) if local_name(s.name().as_ref()) == b"text" => {
                in_text = true;
                buf.clear();
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::Text(ref t) if in_text => {
                if let Ok(u) = t.unescape() {
                    buf.push_str(&u);
                }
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
    String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("XLSX 线程批注 UTF-8 编码失败: {e}"))
}

fn scrub_xlsx_persons_xml(xml: &str) -> Result<String, String> {
    const TARGETS: &[&[u8]] = &[b"displayName", b"userId", b"providerId"];
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => e.into_owned(),
            Err(e) => return Err(format!("解析 xl/persons/person.xml 失败: {e}")),
        };
        let next = match ev {
            Event::Start(s) if local_name(s.name().as_ref()) == b"person" => {
                Event::Start(scrub_attrs(&s, TARGETS))
            }
            Event::Empty(s) if local_name(s.name().as_ref()) == b"person" => {
                Event::Empty(scrub_attrs(&s, TARGETS))
            }
            other => other,
        };
        writer.write_event(next).map_err(|e| e.to_string())?;
    }
    String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("person.xml UTF-8 编码失败: {e}"))
}

fn scrub_attrs(s: &BytesStart<'_>, targets: &[&[u8]]) -> BytesStart<'static> {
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
    rebuilt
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
                    writer
                        .write_event(Event::Start(elem))
                        .map_err(|e| e.to_string())?;
                    if !new_text.is_empty() {
                        writer
                            .write_event(Event::Text(BytesText::new(new_text)))
                            .map_err(|e| e.to_string())?;
                    }
                } else {
                    skipping_text = false;
                    writer
                        .write_event(Event::Start(s.clone()))
                        .map_err(|e| e.to_string())?;
                }
            }
            Event::Text(_) if skipping_text => {}
            Event::End(e) if local_name(e.name().as_ref()) == b"t" => {
                skipping_text = false;
                writer
                    .write_event(Event::End(e.clone()))
                    .map_err(|e| e.to_string())?;
            }
            other => {
                writer.write_event(other.clone()).map_err(|e| e.to_string())?;
            }
        }
    }

    Ok(())
}

/// Marks the text that took the place of an ordinary number, so that restoring gives a number back.
/// `default` is what a missing attribute means, and spreadsheet programs never write it.
const FORMER_NUMBER: (&str, &str) = ("xml:space", "default");

fn is_former_number(ev: &Event) -> bool {
    matches!(ev, Event::Start(s) if local_name(s.name().as_ref()) == b"t" && attr_value(s, b"space") == FORMER_NUMBER.1)
}

fn write_number_cell(
    cell: &BytesStart<'_>,
    number: &str,
    writer: &mut Writer<Cursor<Vec<u8>>>,
) -> Result<(), String> {
    let name = String::from_utf8_lossy(cell.name().as_ref()).into_owned();
    let value = format!("{}v", &name[..name.len() - 1]);
    let mut start = BytesStart::new(name.as_str());
    start.extend_attributes(cell.attributes().flatten().filter(|a| a.key.as_ref() != b"t"));
    for ev in [
        Event::Start(start),
        Event::Start(BytesStart::new(value.as_str())),
        Event::Text(BytesText::new(number)),
        Event::End(BytesEnd::new(value.as_str())),
        Event::End(BytesEnd::new(name.as_str())),
    ] {
        writer.write_event(ev).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Writes one `<c>` cell. A redacted number/date/currency cell becomes a text cell; a formula keeps
/// its `<f>` and updates its stored result and string literals.
fn flush_xlsx_cell(
    events: &[Event<'static>],
    transform_fn: &dyn Fn(&str) -> String,
    styles: &StyleFormats,
    plan: &SheetPlan,
    ordinal: usize,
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
            Event::Start(s) | Event::Empty(s) if is_tag(s.name().as_ref(), b"f") => {
                has_formula = true
            }
            Event::Text(t) if in_v => value.push_str(&t.unescape().map_err(|e| e.to_string())?),
            _ => {}
        }
    }
    let fmt = styles.kind_for_style_attr(&attr_value(cell, b"s"));
    let cell_type = attr_value(cell, b"t");
    if cell_type == "inlineStr" && events.iter().any(is_former_number) {
        let text: String = events
            .iter()
            .filter_map(|ev| if let Event::Text(t) = ev { t.unescape().ok() } else { None })
            .collect();
        let restored = transform_fn(&text);
        if restored != text && plain_number_text("n", &restored).is_some() {
            return write_number_cell(cell, &restored, writer);
        }
    }
    let planned = plan.cells.get(&ordinal);
    if let (Some(text), true) = (planned, value.is_empty()) {
        return flush_xlsx_container(events, &|_| text.clone(), writer, true);
    }
    let replaced = planned.cloned().or_else(|| {
        value_cell_text(&cell_type, &value, fmt)
            .or_else(|| plan.numbers.contains(&ordinal).then(|| value.trim().to_string()))
            .map(|text| (transform_fn(&text), text))
            .filter(|(new, old)| new != old)
            .map(|(new, _)| new)
    });
    let Some(new_text) = replaced else {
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
                    let mut open = BytesStart::new(format!("{prefix}{tag}"));
                    if *tag == "t" && plan.numbers.contains(&ordinal) {
                        open.push_attribute(FORMER_NUMBER);
                    }
                    write(Event::Start(open))?;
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

pub fn transform_xlsx_xml(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<String, String> {
    transform_xlsx_xml_with_context(
        xml,
        transform_fn,
        &StyleFormats::default(),
        &[],
        &SheetPlan::default(),
    )
}

fn rewrite_hyperlink_location_start(
    start: &BytesStart,
    sheet_renames: &[(String, String)],
    transform_fn: &dyn Fn(&str) -> String,
) -> BytesStart<'static> {
    let mut changed = false;
    let mut out = BytesStart::new(String::from_utf8_lossy(start.name().as_ref()).into_owned());
    for a in start.attributes().flatten() {
        let key_ln = local_name(a.key.as_ref());
        if key_ln == b"location" {
            if let Ok(old) = a.unescape_value() {
                let renamed = rewrite_sheet_refs_in_formula(&old, sheet_renames);
                let new_val = if renamed != old.as_ref() {
                    renamed
                } else {
                    transform_fn(&old)
                };
                if new_val != old.as_ref() {
                    changed = true;
                    let k = String::from_utf8_lossy(a.key.as_ref()).into_owned();
                    out.push_attribute((k.as_str(), new_val.as_str()));
                    continue;
                }
            }
        }
        out.push_attribute(a.to_owned());
    }
    if changed {
        out
    } else {
        start.clone().into_owned()
    }
}

fn transform_xlsx_xml_with_context(
    xml: &str,
    transform_fn: &dyn Fn(&str) -> String,
    styles: &StyleFormats,
    sheet_renames: &[(String, String)],
    plan: &SheetPlan,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let (mut cell_count, mut string_count) = (0usize, 0usize);
    let mut container_tag: Option<Vec<u8>> = None;
    let mut container_events: Vec<Event<'static>> = Vec::new();
    let mut standalone_in_t = false;
    let mut in_formula = false;
    let mut in_header_footer = false;
    let mut hf_buf = String::new();
    let cell_fn = |text: &str| transform_cell_text(text, transform_fn);

    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(e) => links::transform_link_event(e.into_owned(), transform_fn),
            Err(e) => return Err(format!("解析 XLSX XML 失败: {e}")),
        };
        // Rewrite internal `<hyperlink location="'OldSheet'!A1"/>` references that have no `r:id`.
        let ev = match ev {
            Event::Start(ref s) if !sheet_renames.is_empty() && local_name(s.name().as_ref()) == b"hyperlink" => {
                Event::Start(rewrite_hyperlink_location_start(s, sheet_renames, transform_fn))
            }
            Event::Empty(ref s) if !sheet_renames.is_empty() && local_name(s.name().as_ref()) == b"hyperlink" => {
                Event::Empty(rewrite_hyperlink_location_start(s, sheet_renames, transform_fn))
            }
            other => other,
        };
        let ev = match ev {
            Event::Text(t) if in_formula => {
                let formula = t.unescape().map_err(|e| e.to_string())?;
                let with_renamed_sheets = rewrite_sheet_refs_in_formula(&formula, sheet_renames);
                let updated = links::transform_formula(&with_renamed_sheets, transform_fn);
                if updated == formula {
                    Event::Text(t)
                } else {
                    Event::Text(BytesText::new(&updated).into_owned())
                }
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
                    flush_xlsx_cell(
                        &container_events,
                        &cell_fn,
                        styles,
                        plan,
                        cell_count,
                        &mut writer,
                    )?;
                    cell_count += 1;
                } else if let Some(text) = plan.strings.get(&string_count).filter(|_| tag == b"si") {
                    flush_xlsx_container(&container_events, &|_| text.clone(), &mut writer, true)?;
                    string_count += 1;
                } else {
                    string_count += usize::from(tag == b"si");
                    flush_xlsx_container(
                        &container_events,
                        if tag == b"si" { &cell_fn } else { transform_fn },
                        &mut writer,
                        tag != b"p",
                    )?;
                }
                container_events.clear();
                container_tag = None;
            }
            continue;
        }

        match &ev {
            Event::Start(s) if matches!(local_name(s.name().as_ref()), b"si" | b"c" | b"p" | b"text") => {
                container_tag = Some(local_name(s.name().as_ref()).to_vec());
                container_events.push(ev);
                continue;
            }
            Event::Start(s) if is_header_footer_tag(local_name(s.name().as_ref())) => {
                in_header_footer = true;
                hf_buf.clear();
                writer.write_event(ev).map_err(|e| e.to_string())?;
                continue;
            }
            Event::Text(t) if in_header_footer => {
                if let Ok(u) = t.unescape() {
                    hf_buf.push_str(&u);
                }
                continue;
            }
            Event::End(e) if in_header_footer && is_header_footer_tag(local_name(e.name().as_ref())) => {
                in_header_footer = false;
                let replaced = transform_fn(&hf_buf);
                if !replaced.is_empty() {
                    writer
                        .write_event(Event::Text(BytesText::new(&replaced)))
                        .map_err(|err| err.to_string())?;
                }
                writer.write_event(ev).map_err(|err| err.to_string())?;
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

fn transform_xlsx_archive<R: Read + Seek, W: Write + Seek>(
    archive: &mut ZipArchive<R>,
    zip_writer: &mut ZipWriter<W>,
    transform_fn: &dyn Fn(&str) -> String,
    opts: OfficeTransformOptions,
) -> Result<OfficeTransformStats, String> {
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut stats = OfficeTransformStats::default();

    let styles = if let Ok(mut st) = archive.by_name("xl/styles.xml") {
        let mut xml = String::new();
        if st.read_to_string(&mut xml).is_ok() {
            StyleFormats::from_styles_xml(&xml)
        } else {
            StyleFormats::default()
        }
    } else {
        StyleFormats::default()
    };

    let (transformed_workbook, sheet_renames) = if opts.transform_annotations || opts.scrub_metadata {
        if let Ok(mut wb) = archive.by_name("xl/workbook.xml") {
            let mut xml = String::new();
            wb.read_to_string(&mut xml)
                .map_err(|e| format!("读取 xl/workbook.xml 失败: {e}"))?;
            let (new_xml, renames) = transform_workbook_xml(&xml, transform_fn)?;
            if !renames.is_empty() || new_xml != xml {
                stats.scrubbed_metadata_count += renames.len().max(1);
            }
            (Some(new_xml), renames)
        } else {
            (None, Vec::new())
        }
    } else {
        (None, Vec::new())
    };

    let plans = plan_sheets(archive, &styles, opts.row_mappings)?;
    let no_plan = SheetPlan::default();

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

        if name == "xl/workbook.xml" {
            if let Some(ref wb_xml) = transformed_workbook {
                zip_writer
                    .write_all(wb_xml.as_bytes())
                    .map_err(|e| e.to_string())?;
                continue;
            }
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            zip_writer.write_all(&buf).map_err(|e| e.to_string())?;
        } else if is_xlsx_text_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed =
                transform_xlsx_xml_with_context(
                    &xml,
                    transform_fn,
                    &styles,
                    &sheet_renames,
                    plans.get(&name).unwrap_or(&no_plan),
                )?;
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if (opts.transform_annotations || opts.scrub_metadata) && is_xlsx_comment_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_xlsx_comments_xml(&xml, transform_fn, opts.scrub_metadata)?;
            if transformed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if (opts.transform_annotations || opts.scrub_metadata)
            && is_xlsx_threaded_comment_part(&name)
        {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_threaded_comments_xml(&xml, transform_fn)?;
            if transformed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if opts.scrub_metadata && is_xlsx_persons_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let scrubbed = scrub_xlsx_persons_xml(&xml)?;
            if scrubbed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(scrubbed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if is_xlsx_pivot_cache_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_pivot_cache_xml(&xml, transform_fn)?;
            if transformed != xml {
                stats.scrubbed_metadata_count += 1;
            }
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if is_xlsx_chart_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed =
                pptx::transform_chart_xml_with_renames(&xml, transform_fn, &sheet_renames)?;
            zip_writer
                .write_all(transformed.as_bytes())
                .map_err(|e| e.to_string())?;
        } else if is_xlsx_table_part(&name) {
            let mut xml = String::new();
            entry
                .read_to_string(&mut xml)
                .map_err(|e| format!("读取 {name} 失败: {e}"))?;
            let transformed = transform_table_xml(&xml, transform_fn)?;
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
        } else if opts.scrub_metadata && name == "docProps/core.xml" {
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
        } else if opts.scrub_metadata && name == "docProps/app.xml" {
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
        } else if opts.scrub_metadata && name == "docProps/custom.xml" {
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
        } else if is_xlsx_media_part(&name) {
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

    Ok(stats)
}

pub(crate) fn transform_xlsx_bytes(
    bytes: &[u8],
    transform_fn: &dyn Fn(&str) -> String,
    opts: OfficeTransformOptions,
) -> Result<(Vec<u8>, OfficeTransformStats), String> {
    let mut archive =
        ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("解压内嵌 XLSX 失败: {e}"))?;
    let mut out_cursor = Cursor::new(Vec::new());
    let stats = {
        let mut zip_writer = ZipWriter::new(&mut out_cursor);
        let s = transform_xlsx_archive(&mut archive, &mut zip_writer, transform_fn, opts)?;
        zip_writer.finish().map_err(|e| e.to_string())?;
        s
    };
    Ok((out_cursor.into_inner(), stats))
}

pub fn transform_xlsx_file(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
) -> Result<(), String> {
    transform_xlsx_file_with_full_options(
        source_path,
        output_path,
        transform_fn,
        OfficeTransformOptions::for_redaction(true),
    )
    .map(|_| ())
}

pub fn transform_xlsx_file_with_options(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
    scrub_metadata: bool,
) -> Result<(), String> {
    transform_xlsx_file_with_full_options(
        source_path,
        output_path,
        transform_fn,
        OfficeTransformOptions::for_redaction(scrub_metadata),
    )
    .map(|_| ())
}

pub fn transform_xlsx_file_with_full_options(
    source_path: &Path,
    output_path: &Path,
    transform_fn: &dyn Fn(&str) -> String,
    opts: OfficeTransformOptions,
) -> Result<OfficeTransformStats, String> {
    let src = File::open(source_path).map_err(|e| format!("打开源 XLSX 失败: {e}"))?;
    let mut archive = ZipArchive::new(src).map_err(|e| format!("解压源 XLSX 失败: {e}"))?;

    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
    }
    let out_file = File::create(output_path).map_err(|e| format!("创建目标 XLSX 失败: {e}"))?;
    let mut zip_writer = ZipWriter::new(out_file);
    let stats = transform_xlsx_archive(&mut archive, &mut zip_writer, transform_fn, opts)?;
    zip_writer.finish().map_err(|e| e.to_string())?;
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn redacts_xlsx_sheet_names_pivot_cache_currency_dates_headers_and_app_titles() {
        let dir = TempDir::new().unwrap();
        let src = dir.path().join("fin.xlsx");
        let dst = dir.path().join("fin_redacted.xlsx");

        {
            let mut zip = ZipWriter::new(File::create(&src).unwrap());
            let opts = SimpleFileOptions::default();

            zip.start_file("xl/workbook.xml", opts).unwrap();
            zip.write_all(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheets><sheet name="星河科技财务汇总" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#
                    .as_bytes(),
            )
            .unwrap();

            zip.start_file("xl/styles.xml", opts).unwrap();
            zip.write_all(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="¥#,##0.00"/></numFmts>
  <cellXfs count="3">
    <xf numFmtId="0"/>
    <xf numFmtId="164"/>
    <xf numFmtId="14"/>
  </cellXfs>
</styleSheet>"#
                    .as_bytes(),
            )
            .unwrap();

            zip.start_file("xl/worksheets/sheet1.xml", opts).unwrap();
            zip.write_all(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" s="1"><v>500000</v></c>
      <c r="B1" s="2"><v>45640</v></c>
      <c r="C1" t="inlineStr"><is><t>甲方：星河科技</t></is></c>
    </row>
  </sheetData>
  <headerFooter><oddHeader>星河科技机密报表</oddHeader></headerFooter>
</worksheet>"#
                    .as_bytes(),
            )
            .unwrap();

            zip.start_file("xl/pivotCache/pivotCacheDefinition1.xml", opts)
                .unwrap();
            zip.write_all(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<pivotCacheDefinition><cacheFields><cacheField name="客户"><sharedItems><s v="星河科技"/></sharedItems></cacheField></cacheFields></pivotCacheDefinition>"#
                    .as_bytes(),
            )
            .unwrap();

            zip.start_file("docProps/app.xml", opts).unwrap();
            zip.write_all(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<Properties xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Company>星河科技</Company>
  <TitlesOfParts><vt:vector size="1" baseType="lpstr"><vt:lpstr>星河科技财务汇总</vt:lpstr></vt:vector></TitlesOfParts>
</Properties>"#
                    .as_bytes(),
            )
            .unwrap();

            zip.finish().unwrap();
        }

        let preview = read_xlsx_text(&src).unwrap();
        assert!(preview.contains("¥500000"));
        assert!(preview.contains("2024-12-14"));
        assert!(preview.contains("星河科技机密报表"));

        let redact_fn = |s: &str| {
            s.replace("星河科技", "〔企01〕")
                .replace("500000", "〔金01〕")
                .replace("2024-12-14", "〔日01〕")
        };
        let stats = transform_xlsx_file_with_full_options(
            &src,
            &dst,
            &redact_fn,
            OfficeTransformOptions::for_redaction(true),
        )
        .unwrap();
        assert!(stats.scrubbed_metadata_count >= 2);

        let mut out_zip = ZipArchive::new(File::open(&dst).unwrap()).unwrap();
        for i in 0..out_zip.len() {
            let mut e = out_zip.by_index(i).unwrap();
            let mut content = String::new();
            e.read_to_string(&mut content).unwrap();
            assert!(
                !content.contains("星河科技"),
                "leaked 星河科技 in {}",
                e.name()
            );
            assert!(!content.contains("500000"), "leaked 500000 in {}", e.name());
            assert!(!content.contains("45640"), "leaked date serial in {}", e.name());
        }
    }
}
