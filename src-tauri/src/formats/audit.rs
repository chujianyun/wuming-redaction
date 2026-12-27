//! Independent post-export zero-residual leak auditor.
//! Unzips every exported OOXML package (including nested `embeddings/*.xlsx`) or reads plain text
//! outputs from disk, and verifies that none of the redacted sensitive originals remain anywhere in
//! text nodes, link targets, metadata, or embedded objects.

use crate::domain::{EntityCategory, ExportAuditSummary, FileAuditResult, MappingEntry, ResidualFinding, RuleConfig};
use crate::formats::{load_document, OfficeTransformStats};
use crate::redactor::engine::MappingIndex;
use crate::redactor::table_fields::{known_parts, whole_cell_only, whole_cells};
use crate::redactor::model_import::current_utc_iso8601;
use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{Cursor, Read, Seek};
use std::path::Path;
use zip::ZipArchive;

fn local_name(name: &[u8]) -> &[u8] {
    match name.iter().rposition(|&b| b == b':') {
        Some(pos) => &name[pos + 1..],
        None => name,
    }
}

fn is_short_numeric_only(s: &str) -> bool {
    let trimmed = s.trim();
    trimmed.len() <= 5
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b',' | b'-' | b'/'))
}

fn should_audit_entry(entry: &MappingEntry, whitelist: &HashSet<String>) -> bool {
    let orig = entry.orig.trim();
    if orig.chars().count() < 2 || whitelist.contains(orig) {
        return false;
    }
    if matches!(entry.category, EntityCategory::Amount | EntityCategory::Date)
        && is_short_numeric_only(orig)
    {
        return false;
    }
    true
}

struct AuditMatcher {
    ac: Option<AhoCorasick>,
    entries: Vec<(String, String, EntityCategory)>,
    /// Values redacted only where they fill a whole cell, so only that counts as left behind.
    whole: HashMap<String, String>,
}

impl AuditMatcher {
    fn build(mappings: &[MappingEntry], whitelist: &HashSet<String>) -> Self {
        let mut seen = HashSet::new();
        let mut entries = Vec::new();
        let mut whole = HashMap::new();
        for m in mappings {
            if !should_audit_entry(m, whitelist) {
                continue;
            }
            if whole_cell_only(m) {
                whole.insert(m.orig.trim().to_string(), m.token.clone());
                continue;
            }
            let orig = m.orig.trim().to_string();
            if seen.insert(orig.clone()) {
                entries.push((orig, m.token.clone(), m.category));
            }
        }
        let ac = if entries.is_empty() {
            None
        } else {
            let needles: Vec<&str> = entries.iter().map(|(o, _, _)| o.as_str()).collect();
            AhoCorasickBuilder::new()
                .match_kind(MatchKind::LeftmostLongest)
                .build(&needles)
                .ok()
        };
        Self { ac, entries, whole }
    }

    fn scan_text(
        &self,
        file_name: &str,
        part_path: &str,
        text: &str,
        findings: &mut BTreeMap<(String, String), ResidualFinding>,
    ) {
        let mut found = |orig: &str, token: &str| {
            findings
                .entry((part_path.to_string(), orig.to_string()))
                .and_modify(|f| f.count += 1)
                .or_insert_with(|| ResidualFinding {
                    file_name: file_name.to_string(),
                    part_path: part_path.to_string(),
                    token: token.to_string(),
                    orig: orig.to_string(),
                    count: 1,
                });
        };
        if !self.whole.is_empty() {
            for cell in whole_cells(text, file_name.to_ascii_lowercase().ends_with(".csv")) {
                for part in known_parts(text, cell, &|v| self.whole.contains_key(v)) {
                    found(&text[part.clone()], &self.whole[&text[part]]);
                }
            }
        }
        let Some(ac) = &self.ac else {
            return;
        };
        for m in ac.find_iter(text) {
            let (orig, token, cat) = &self.entries[m.pattern().as_usize()];
            // Guard ASCII identifier boundaries so e.g. `10.0.0.1` doesn't falsely match `10.0.0.12`.
            if matches!(
                cat,
                EntityCategory::Phone
                    | EntityCategory::Account
                    | EntityCategory::IdCard
                    | EntityCategory::BankCard
                    | EntityCategory::CreditCode
                    | EntityCategory::Ip
                    | EntityCategory::Domain
                    | EntityCategory::Url
                    | EntityCategory::Amount
            ) {
                let bytes = text.as_bytes();
                let left_clash = m.start() > 0
                    && bytes[m.start()].is_ascii_alphanumeric()
                    && bytes[m.start() - 1].is_ascii_alphanumeric();
                let right_clash = m.end() < bytes.len()
                    && bytes[m.end() - 1].is_ascii_alphanumeric()
                    && bytes[m.end()].is_ascii_alphanumeric();
                if left_clash || right_clash {
                    continue;
                }
            }
            found(orig, token);
        }
    }
}

/// Extracts human/data text from an OOXML part (text nodes + privacy-relevant attributes) while
/// ignoring XML tag names and pure layout/style numeric attributes.
fn extract_auditable_xml_strings(xml: &str) -> String {
    const AUDIT_ATTRS: &[&[u8]] = &[
        b"Target",
        b"tooltip",
        b"display",
        b"location",
        b"anchor",
        b"instr",
        b"author",
        b"initials",
        b"displayName",
        b"userId",
        b"name",
        b"caption",
        b"v",
    ];
    let mut reader = Reader::from_str(xml);
    let mut out = String::with_capacity(xml.len() / 2);
    let mut container_depth = 0usize;
    let is_container = |ln: &[u8]| matches!(ln, b"p" | b"si" | b"is" | b"text" | b"del" | b"tr" | b"row" | b"c");
    loop {
        match reader.read_event() {
            Ok(ref ev @ (Event::Start(ref s) | Event::Empty(ref s))) => {
                let qname = s.name();
                let tag_ln = local_name(qname.as_ref());
                if matches!(ev, Event::Start(_)) && is_container(tag_ln) {
                    if !out.ends_with('\n') && !out.is_empty() {
                        out.push('\n');
                    }
                    container_depth += 1;
                } else if matches!(tag_ln, b"br" | b"cr" | b"tab") {
                    out.push('\n');
                }
                // Skip pure style/layout attribute checks on `<w:sz>`/`<a:srgbClr>`/`<xf>` etc.
                let inspect_val_attr = matches!(tag_ln, b"docVar");
                let inspect_v_attr = matches!(tag_ln, b"s");
                let inspect_name_attr = matches!(
                    tag_ln,
                    b"sheet" | b"cacheField" | b"tableColumn" | b"cmAuthor" | b"author" | b"property"
                );
                for attr in s.attributes().flatten() {
                    let key_ln = local_name(attr.key.as_ref());
                    let take = if key_ln == b"val" {
                        inspect_val_attr
                    } else if key_ln == b"v" {
                        inspect_v_attr
                    } else if key_ln == b"name" {
                        inspect_name_attr
                    } else {
                        AUDIT_ATTRS.contains(&key_ln)
                    };
                    if take {
                        if let Ok(v) = attr.unescape_value() {
                            if !v.trim().is_empty() {
                                if container_depth > 0 && !out.ends_with('\n') && !out.is_empty() {
                                    out.push('\n');
                                }
                                out.push_str(&v);
                                out.push('\n');
                                if matches!(key_ln, b"Target" | b"location" | b"instr" | b"tooltip") {
                                    let decoded = super::links::percent_decode(&v);
                                    if decoded != v {
                                        out.push_str(&decoded);
                                        out.push('\n');
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Ok(Event::End(e)) => {
                if is_container(local_name(e.name().as_ref())) {
                    container_depth = container_depth.saturating_sub(1);
                    if !out.ends_with('\n') && !out.is_empty() {
                        out.push('\n');
                    }
                }
            }
            Ok(Event::Text(t)) => {
                if let Ok(u) = t.unescape() {
                    if container_depth > 0 {
                        out.push_str(&u);
                    } else if !u.trim().is_empty() {
                        out.push_str(&u);
                        out.push('\n');
                    }
                }
            }
            Ok(Event::CData(c)) => {
                if let Ok(s) = std::str::from_utf8(c.as_ref()) {
                    if container_depth > 0 {
                        out.push_str(s);
                    } else if !s.trim().is_empty() {
                        out.push_str(s);
                        out.push('\n');
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    out
}

fn scan_zip_archive<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    file_name: &str,
    prefix: &str,
    matcher: &AuditMatcher,
    findings: &mut BTreeMap<(String, String), ResidualFinding>,
    scanned_parts: &mut usize,
    audit_errors: &mut usize,
    depth: u8,
) {
    if depth > 3 {
        return;
    }
    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            *audit_errors += 1;
            continue;
        };
        if entry.is_dir() {
            continue;
        }
        let raw_name = entry.name().to_string();
        let full_part = if prefix.is_empty() {
            raw_name.clone()
        } else {
            format!("{prefix}::{raw_name}")
        };
        let lower = raw_name.to_ascii_lowercase();

        if lower.ends_with(".xml") || lower.ends_with(".rels") {
            *scanned_parts += 1;
            let mut xml = String::new();
            if entry.read_to_string(&mut xml).is_ok() {
                let text = extract_auditable_xml_strings(&xml);
                matcher.scan_text(file_name, &full_part, &text, findings);
            } else {
                *audit_errors += 1;
            }
        } else if lower.ends_with(".xlsx") || lower.ends_with(".docx") || lower.ends_with(".pptx") {
            *scanned_parts += 1;
            let mut buf = Vec::new();
            if entry.read_to_end(&mut buf).is_ok() {
                if let Ok(mut nested) = ZipArchive::new(Cursor::new(buf)) {
                    scan_zip_archive(
                        &mut nested,
                        file_name,
                        &full_part,
                        matcher,
                        findings,
                        scanned_parts,
                        audit_errors,
                        depth + 1,
                    );
                } else {
                    *audit_errors += 1;
                }
            } else {
                *audit_errors += 1;
            }
        } else if lower.contains("/embeddings/") {
            // Check unknown binary OLE objects for UTF-8 or UTF-16LE (both even and odd byte alignment) residual strings.
            *scanned_parts += 1;
            let mut buf = Vec::new();
            if entry.read_to_end(&mut buf).is_ok() {
                let utf8_lossy = String::from_utf8_lossy(&buf);
                matcher.scan_text(file_name, &full_part, &utf8_lossy, findings);
                if buf.len() >= 4 {
                    for offset in [0usize, 1usize] {
                        let u16s: Vec<u16> = buf[offset..]
                            .chunks_exact(2)
                            .map(|c| u16::from_le_bytes([c[0], c[1]]))
                            .collect();
                        let utf16_lossy = String::from_utf16_lossy(&u16s);
                        matcher.scan_text(file_name, &full_part, &utf16_lossy, findings);
                    }
                }
            } else {
                *audit_errors += 1;
            }
        }
    }
}

pub fn audit_exported_file(
    output_path: &Path,
    mappings: &[MappingEntry],
    whitelist: &HashSet<String>,
    stats: OfficeTransformStats,
) -> FileAuditResult {
    let file_name = output_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("导出文件")
        .to_string();
    let ext = output_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let matcher = AuditMatcher::build(mappings, whitelist);
    let mut findings: BTreeMap<(String, String), ResidualFinding> = BTreeMap::new();
    let mut scanned_parts = 0usize;
    let mut audit_errors = 0usize;

    if matches!(ext.as_str(), "docx" | "xlsx" | "pptx") {
        if let Ok(file) = File::open(output_path) {
            if let Ok(mut archive) = ZipArchive::new(file) {
                scan_zip_archive(
                    &mut archive,
                    &file_name,
                    "",
                    &matcher,
                    &mut findings,
                    &mut scanned_parts,
                    &mut audit_errors,
                    0,
                );
            } else {
                audit_errors += 1;
            }
        } else {
            audit_errors += 1;
        }
    } else if let Ok(text) = std::fs::read_to_string(output_path) {
        scanned_parts = 1;
        matcher.scan_text(&file_name, "正文", &text, &mut findings);
    } else {
        audit_errors += 1;
    }

    // A value written over two lines of one cell only shows up in the text the user sees.
    if ext == "xlsx" {
        if let Ok(file) = load_document(output_path) {
            let mut seen: BTreeMap<(String, String), ResidualFinding> = BTreeMap::new();
            matcher.scan_text(&file_name, "表格内容", &file.content, &mut seen);
            let reported: HashSet<String> = findings.values().map(|f| f.orig.clone()).collect();
            findings.extend(seen.into_iter().filter(|(_, f)| !reported.contains(&f.orig)));
        }
    }

    if audit_errors > 0 && scanned_parts == 0 {
        findings.insert(
            ("无法读取或解析输出文件".to_string(), "文件完整性校验".to_string()),
            ResidualFinding {
                file_name: file_name.clone(),
                part_path: "文件完整性校验".to_string(),
                token: "[AUDIT_ERROR]".to_string(),
                orig: "无法读取或解析输出文件".to_string(),
                count: audit_errors,
            },
        );
    }

    FileAuditResult {
        file_name,
        output_path: output_path.to_string_lossy().to_string(),
        scanned_parts,
        scrubbed_metadata_count: stats.scrubbed_metadata_count,
        stripped_exif_count: stats.stripped_exif_count,
        unhandled_image_count: stats.embedded_image_count,
        residuals: findings.into_values().collect(),
    }
}

/// Amounts like `4850` are too short to search for on their own, so the exported file is read again
/// and checked with the rules that found them.
pub fn audit_short_numbers(
    output_path: &Path,
    mappings: &[MappingEntry],
    rules: &RuleConfig,
    whitelist: &HashSet<String>,
) -> Vec<ResidualFinding> {
    let short: Vec<MappingEntry> = mappings
        .iter()
        .filter(|m| {
            matches!(m.category, EntityCategory::Amount | EntityCategory::Date)
                && is_short_numeric_only(&m.orig)
        })
        .cloned()
        .collect();
    if short.is_empty() {
        return Vec::new();
    }
    // An unreadable file is already reported by `audit_exported_file`.
    let Ok(file) = load_document(output_path) else {
        return Vec::new();
    };
    let mut found: BTreeMap<String, ResidualFinding> = BTreeMap::new();
    for (_, entry) in MappingIndex::new(&short, rules, whitelist).ranges(&file.content) {
        found
            .entry(entry.orig.clone())
            .and_modify(|f| f.count += 1)
            .or_insert_with(|| ResidualFinding {
                file_name: file.name.clone(),
                part_path: "正文".to_string(),
                token: entry.token.clone(),
                orig: entry.orig.clone(),
                count: 1,
            });
    }
    found.into_values().collect()
}

pub fn build_export_audit_summary(files: Vec<FileAuditResult>) -> ExportAuditSummary {
    let total_files = files.len();
    let total_scanned_parts = files.iter().map(|f| f.scanned_parts).sum();
    let total_scrubbed_metadata = files.iter().map(|f| f.scrubbed_metadata_count).sum();
    let total_stripped_exif = files.iter().map(|f| f.stripped_exif_count).sum();
    let total_unhandled_images = files.iter().map(|f| f.unhandled_image_count).sum();
    let total_residual_hits: usize = files
        .iter()
        .flat_map(|f| f.residuals.iter())
        .map(|r| r.count)
        .sum();
    let all_files_scanned = files.iter().all(|f| f.scanned_parts > 0);
    ExportAuditSummary {
        passed: total_residual_hits == 0 && all_files_scanned,
        total_files,
        total_scanned_parts,
        total_scrubbed_metadata,
        total_stripped_exif,
        total_unhandled_images,
        total_residual_hits,
        files,
        audited_at: current_utc_iso8601(),
    }
}

/// Generates an archivable Markdown compliance audit certificate without leaking sensitive plaintext
/// when the audit passed.
pub fn format_audit_report_markdown(summary: &ExportAuditSummary) -> String {
    let mut md = String::new();
    md.push_str("# 悟鸣文档脱敏专家 · 零残留反向自检凭证\n\n");
    md.push_str(&format!("- **自检时间 (UTC)**：{}\n", summary.audited_at));
    md.push_str(&format!(
        "- **自检结论**：{}\n",
        if summary.passed {
            "✅ 通过（0 残留）"
        } else {
            "🚨 存在残留告警，请人工复核后再外发"
        }
    ));
    md.push_str(&format!("- **校验文件数**：{} 份\n", summary.total_files));
    md.push_str(&format!(
        "- **深度扫描内部部件数**：{} 个（含 XML、关系表及嵌套图表源表）\n",
        summary.total_scanned_parts
    ));
    md.push_str(&format!(
        "- **已净化隐形属性/载体**：{} 项\n",
        summary.total_scrubbed_metadata
    ));
    md.push_str(&format!(
        "- **已无损剥离图片 EXIF**：{} 张\n",
        summary.total_stripped_exif
    ));
    if summary.total_unhandled_images > 0 {
        md.push_str(&format!(
            "- **未做画面打码的内嵌图片**：{} 张（已剥离 EXIF，发给外部 AI 前请确认图片画面不含敏感文字）\n",
            summary.total_unhandled_images
        ));
    }
    md.push_str("\n## 逐文件校验明细\n\n");
    md.push_str("| 导出文件 | 扫描部件 | 净化隐形项 | 剥离 EXIF | 未打码图片 | 反向校验结论 |\n");
    md.push_str("| :--- | :---: | :---: | :---: | :---: | :--- |\n");
    for f in &summary.files {
        let res_count: usize = f.residuals.iter().map(|r| r.count).sum();
        let status = if res_count == 0 {
            "✅ 0 残留".to_string()
        } else {
            format!("🚨 检出 {res_count} 处残留")
        };
        md.push_str(&format!(
            "| {} | {} | {} | {} | {} | {} |\n",
            f.file_name,
            f.scanned_parts,
            f.scrubbed_metadata_count,
            f.stripped_exif_count,
            f.unhandled_image_count,
            status
        ));
    }

    if !summary.passed {
        md.push_str("\n## 残留告警定位\n\n");
        for f in &summary.files {
            for r in &f.residuals {
                md.push_str(&format!(
                    "- **{}** → `{}`：命中对应标记 `{}` 的原文共 {} 次\n",
                    r.file_name, r.part_path, r.token, r.count
                ));
            }
        }
    }
    md
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::MatchSource;
    use std::io::Write;
    use tempfile::TempDir;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn sample_entry(token: &str, orig: &str, cat: EntityCategory) -> MappingEntry {
        MappingEntry {
            token: token.to_string(),
            orig: orig.to_string(),
            category: cat,
            source: MatchSource::Dict,
            confidence: Some(1.0),
        }
    }

    #[test]
    fn detects_residual_inside_nested_embedding_and_passes_when_clean() {
        let dir = TempDir::new().unwrap();
        let leaked_path = dir.path().join("leaked.pptx");
        let clean_path = dir.path().join("clean.pptx");

        // Build nested xlsx containing leaked company name
        let mut inner_buf = Cursor::new(Vec::new());
        {
            let mut inner = ZipWriter::new(&mut inner_buf);
            inner
                .start_file("xl/sharedStrings.xml", SimpleFileOptions::default())
                .unwrap();
            inner
                .write_all(r#"<sst><si><t>星河科技有限公司</t></si></sst>"#.as_bytes())
                .unwrap();
            inner.finish().unwrap();
        }

        {
            let mut zip = ZipWriter::new(File::create(&leaked_path).unwrap());
            zip.start_file("ppt/slides/slide1.xml", SimpleFileOptions::default())
                .unwrap();
            zip.write_all(r#"<sld><a:t>甲方〔企01〕</a:t></sld>"#.as_bytes())
                .unwrap();
            zip.start_file("ppt/embeddings/chart1.xlsx", SimpleFileOptions::default())
                .unwrap();
            zip.write_all(&inner_buf.into_inner()).unwrap();
            zip.finish().unwrap();
        }

        {
            let mut zip = ZipWriter::new(File::create(&clean_path).unwrap());
            zip.start_file("ppt/slides/slide1.xml", SimpleFileOptions::default())
                .unwrap();
            zip.write_all(r#"<sld><a:t>甲方〔企01〕</a:t></sld>"#.as_bytes())
                .unwrap();
            zip.finish().unwrap();
        }

        let mappings = vec![sample_entry("〔企01〕", "星河科技有限公司", EntityCategory::Org)];
        let wl = HashSet::new();

        let leaked_res =
            audit_exported_file(&leaked_path, &mappings, &wl, OfficeTransformStats::default());
        assert_eq!(leaked_res.residuals.len(), 1);
        assert!(leaked_res.residuals[0]
            .part_path
            .contains("ppt/embeddings/chart1.xlsx::xl/sharedStrings.xml"));

        let clean_res =
            audit_exported_file(&clean_path, &mappings, &wl, OfficeTransformStats::default());
        assert!(clean_res.residuals.is_empty());

        let summary = build_export_audit_summary(vec![clean_res]);
        assert!(summary.passed);
        let md = format_audit_report_markdown(&summary);
        assert!(md.contains("0 残留"));
    }
}
