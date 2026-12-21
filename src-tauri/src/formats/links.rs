//! Hyperlinks keep their address apart from the visible text: in `.rels` parts, link attributes,
//! Word field codes and `HYPERLINK()` formulas. Those copies need the same replacements as the text.

use crate::domain::RuleConfig;
use crate::redactor::rules::find_regex_spans;
use quick_xml::events::attributes::Attribute;
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, Writer};
use std::collections::HashSet;
use std::io::Cursor;

type Transform<'a> = &'a dyn Fn(&str) -> String;

fn local_name(name: &[u8]) -> &[u8] {
    name.rsplit(|&b| b == b':').next().unwrap_or(name)
}

pub(crate) fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%')
            .then(|| s.get(i + 1..i + 3))
            .flatten()
            .filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()));
        if let Some(hex) = hex {
            out.push(u8::from_str_radix(hex, 16).unwrap_or_default());
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

/// Escapes what an address may not contain. Chinese characters are allowed there, as Office writes them.
fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if c.is_ascii_control() || matches!(c, ' ' | '"' | '<' | '>' | '%' | '\\' | '^' | '`' | '{' | '|' | '}') {
            out.push_str(&format!("%{:02X}", c as u32));
        } else {
            out.push(c);
        }
    }
    out
}

/// Replaces inside one address. The raw form comes first, so that restoring gives back the exact
/// address; the decoded form is only used when it still holds something, such as `a%40b.com`.
pub(crate) fn transform_address(address: &str, f: Transform) -> String {
    let raw = f(address);
    let decoded = percent_decode(&raw);
    if decoded == raw {
        return raw;
    }
    let replaced = f(&decoded);
    if replaced == decoded { raw } else { percent_encode(&replaced) }
}

/// Applies `quoted` to the `"…"` strings in `text` (handling Excel `""` escaped quotes) and
/// `outside` to everything else.
fn map_quoted(text: &str, quoted: Transform, outside: Transform) -> String {
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0usize;
    let mut seg_start = 0usize;
    let mut in_quote = false;

    while i < bytes.len() {
        if bytes[i] == b'"' {
            if in_quote {
                // Excel escapes a literal quote inside a string as `""`.
                if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    i += 2;
                    continue;
                }
                let inner = &text[seg_start..i];
                out.push_str(&quoted(inner));
                out.push('"');
                in_quote = false;
                i += 1;
                seg_start = i;
            } else {
                let before = &text[seg_start..i];
                out.push_str(&outside(before));
                out.push('"');
                in_quote = true;
                i += 1;
                seg_start = i;
            }
        } else {
            i += 1;
        }
    }
    if seg_start < text.len() {
        let tail = &text[seg_start..];
        if in_quote {
            out.push_str(&quoted(tail));
        } else {
            out.push_str(&outside(tail));
        }
    }
    out
}

fn mentions_hyperlink(code: &str) -> bool {
    code.to_ascii_uppercase().contains("HYPERLINK")
}

/// A Word field code such as ` HYPERLINK "mailto:a@b.com" `.
pub(crate) fn transform_field_code(code: &str, f: Transform) -> String {
    if !mentions_hyperlink(code) {
        return code.to_string();
    }
    map_quoted(code, &|s| transform_address(s, f), f)
}

/// Escapes `"` inside a replacement placed inside an Excel `"..."` string literal.
fn escape_excel_string_literal(s: &str) -> String {
    if s.contains('"') {
        s.replace('"', "\"\"")
    } else {
        s.to_string()
    }
}

/// Extracts quoted string literals from an Excel formula or `<definedName>` expression,
/// unescaping doubled `""` quotes.
pub(crate) fn extract_formula_quoted_texts(formula: &str) -> Vec<String> {
    let bytes = formula.as_bytes();
    let mut out = Vec::new();
    let mut i = 0usize;
    let mut seg_start = 0usize;
    let mut in_quote = false;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            if in_quote {
                if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    i += 2;
                    continue;
                }
                let inner = formula[seg_start..i].replace("\"\"", "\"");
                if !inner.trim().is_empty() {
                    out.push(inner);
                }
                in_quote = false;
                i += 1;
                seg_start = i;
            } else {
                in_quote = true;
                i += 1;
                seg_start = i;
            }
        } else {
            i += 1;
        }
    }
    out
}

/// Transforms quoted string literals inside any Excel formula or `<definedName>`.
/// For `HYPERLINK()` formulas, quoted arguments are treated as addresses/labels with percent-decode
/// handling; for all other formulas (e.g. `IF`, `CONCAT`, `VLOOKUP`, `&`), every quoted string
/// literal is passed through `f` so recalculating the workbook never restores plaintext PII.
pub(crate) fn transform_formula(formula: &str, f: Transform) -> String {
    if !formula.contains('"') {
        return formula.to_string();
    }
    if mentions_hyperlink(formula) {
        map_quoted(
            formula,
            &|s| {
                let unescaped = s.replace("\"\"", "\"");
                escape_excel_string_literal(&transform_address(&unescaped, f))
            },
            &|s| s.to_string(),
        )
    } else {
        map_quoted(
            formula,
            &|s| {
                let unescaped = s.replace("\"\"", "\"");
                let replaced = f(&unescaped);
                if replaced == unescaped {
                    s.to_string()
                } else {
                    escape_excel_string_literal(&replaced)
                }
            },
            &|s| s.to_string(),
        )
    }
}

fn attr(start: &BytesStart, key: &[u8]) -> Option<String> {
    start
        .attributes()
        .flatten()
        .find(|a| local_name(a.key.as_ref()) == key)
        .and_then(|a| a.unescape_value().ok().map(|v| v.into_owned()))
}

/// Attributes of this element that can repeat the address of a link.
fn link_attrs(start: &BytesStart) -> &'static [&'static [u8]] {
    match local_name(start.name().as_ref()) {
        // Without a relationship id, `location` / `anchor` names a place inside the file.
        b"hyperlink" if attr(start, b"id").is_some() => &[b"display", b"tooltip", b"location", b"anchor"],
        b"hyperlink" => &[b"display", b"tooltip"],
        b"hlinkClick" | b"hlinkHover" => &[b"tooltip"],
        b"fldSimple" => &[b"instr"],
        b"Relationship" if attr(start, b"TargetMode").as_deref() == Some("External") => &[b"Target"],
        _ => &[],
    }
}

fn transform_link_start(start: &BytesStart, f: Transform) -> Option<BytesStart<'static>> {
    let keys = link_attrs(start);
    if keys.is_empty() {
        return None;
    }
    let mut changed = false;
    let mut out = BytesStart::new(String::from_utf8_lossy(start.name().as_ref()).into_owned());
    for a in start.attributes().flatten() {
        let key = local_name(a.key.as_ref());
        let old = a.unescape_value().ok().filter(|_| keys.contains(&key));
        let new = old.as_ref().map(|old| match key {
            b"instr" => transform_field_code(old, f),
            _ => transform_address(old, f),
        });
        let name = String::from_utf8_lossy(a.key.as_ref()).into_owned();
        match (old, new) {
            (Some(old), Some(new)) if new != old => {
                changed = true;
                out.push_attribute((name.as_str(), new.as_str()));
            }
            // A single-quoted value may hold a bare `"`, and attributes are written double-quoted.
            _ if a.value.contains(&b'"') => {
                let value = String::from_utf8_lossy(&a.value).replace('"', "&quot;");
                out.push_attribute(Attribute { key: a.key, value: value.into_bytes().into() });
            }
            _ => out.push_attribute(a),
        }
    }
    changed.then_some(out)
}

/// Rewrites the link attributes of one XML event; anything else passes through untouched.
pub(crate) fn transform_link_event(ev: Event<'static>, f: Transform) -> Event<'static> {
    match &ev {
        Event::Start(s) => transform_link_start(s, f).map_or(ev, Event::Start),
        Event::Empty(s) => transform_link_start(s, f).map_or(ev, Event::Empty),
        _ => ev,
    }
}

/// Rewrites the addresses outside the file that a `.rels` part points to.
pub(crate) fn transform_rels_xml(xml: &str, f: Transform) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut changed = false;
    loop {
        match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(ev) => {
                let ev = ev.into_owned();
                let new = transform_link_event(ev.clone(), f);
                changed |= new != ev;
                writer.write_event(new).map_err(|e| e.to_string())?;
            }
            Err(e) => return Err(format!("解析链接信息失败: {e}")),
        }
    }
    if !changed {
        return Ok(xml.to_string());
    }
    String::from_utf8(writer.into_inner().into_inner()).map_err(|e| format!("链接信息 UTF-8 编码失败: {e}"))
}

/// Every link address, tip, field code and link formula in one XML part.
pub(crate) fn collect_link_texts(xml: &str) -> Result<Vec<String>, String> {
    let push_code = |code: &mut String, out: &mut Vec<String>| {
        let code = std::mem::take(code);
        if mentions_hyperlink(&code) {
            out.push(code);
        }
    };
    let mut reader = Reader::from_str(xml);
    let mut out = Vec::new();
    let mut code = String::new();
    let mut in_code = false;
    loop {
        match reader.read_event() {
            Ok(ref ev @ (Event::Start(ref s) | Event::Empty(ref s))) => {
                out.extend(link_attrs(s).iter().filter_map(|key| attr(s, key)));
                match local_name(s.name().as_ref()) {
                    b"instrText" | b"f" => in_code = matches!(ev, Event::Start(_)),
                    // Word splits one field code over several runs, up to the next field mark.
                    b"fldChar" => push_code(&mut code, &mut out),
                    _ => {}
                }
            }
            Ok(Event::Text(t)) if in_code => {
                if let Ok(u) = t.unescape() {
                    code.push_str(&u);
                }
            }
            Ok(Event::End(e)) => match local_name(e.name().as_ref()) {
                b"instrText" => in_code = false,
                b"f" | b"p" => {
                    in_code = false;
                    push_code(&mut code, &mut out);
                }
                _ => {}
            },
            Ok(Event::Eof) => return Ok(out),
            Err(e) => return Err(format!("解析链接信息失败: {e}")),
            _ => {}
        }
    }
}

/// Lines to add below the document text for links that hold a phone number, email or similar the
/// text itself does not show, so the user sees them and they get a marker like everything else.
pub(crate) fn hidden_link_lines(links: &[String], visible: &str) -> Vec<String> {
    let rules = RuleConfig {
        amount: false,
        doc_no: false,
        date_year: false,
        date_year_month: false,
        date_full: false,
        ..RuleConfig::default()
    };
    let none = HashSet::new();
    let mut known: HashSet<String> =
        find_regex_spans(visible, &rules, &none).into_iter().map(|s| s.text).collect();
    let mut lines = Vec::new();
    for link in links {
        let link = percent_decode(link);
        let mut is_new = false;
        for span in find_regex_spans(&link, &rules, &none) {
            is_new |= known.insert(span.text);
        }
        if is_new {
            lines.push(format!("链接地址：{}", link.trim()));
        }
    }
    lines
}
