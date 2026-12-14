use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use tempfile::tempdir;
use wuming_redaction_lib::domain::{
    DictGroup, DocInput, EntityCategory, MappingEntry, MatchSource, RuleConfig,
};
use wuming_redaction_lib::formats::docx::{
    inspect_docx_metadata, read_docx_text, transform_docx_file, transform_docx_file_with_options,
};
use wuming_redaction_lib::formats::txt::read_text_with_fallback;
use wuming_redaction_lib::formats::xlsx::{
    inspect_xlsx_metadata, read_xlsx_text, transform_xlsx_file, transform_xlsx_file_with_options,
};
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch};
use wuming_redaction_lib::restore::restore_document;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

fn create_minimal_docx(path: &std::path::Path, document_xml: &str) {
    let file = File::create(path).unwrap();
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default();
    zip.start_file("word/document.xml", opts).unwrap();
    zip.write_all(document_xml.as_bytes()).unwrap();
    zip.start_file("word/styles.xml", opts).unwrap();
    zip.write_all(b"<w:styles><w:style w:styleId=\"RedHeader\"/></w:styles>").unwrap();
    zip.finish().unwrap();
}

#[test]
fn docx_cross_run_redaction_and_restoration_preserves_styles() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("source.docx");
    let redacted = dir.path().join("redacted.docx");
    let restored = dir.path().join("restored.docx");

    // Simulate Word splitting "华东能源集团有限公司" across two <w:t> runs.
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>甲方：</w:t></w:r><w:r><w:t>华东</w:t></w:r><w:r><w:t>能源集团有限公司</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>未变更红头段落</w:t></w:r></w:p>
  </w:body>
</w:document>"#;
    create_minimal_docx(&src, xml);

    let extracted = read_docx_text(&src).unwrap();
    assert!(extracted.contains("甲方：华东能源集团有限公司"));

    transform_docx_file(&src, &redacted, &|s| s.replace("华东能源集团有限公司", "〔企01〕")).unwrap();
    let redacted_text = read_docx_text(&redacted).unwrap();
    assert!(redacted_text.contains("甲方：〔企01〕"));
    assert!(!redacted_text.contains("华东能源"));

    // Simulate AI splitting placeholder 〔企01〕 across runs when saving back to docx.
    let ai_split = dir.path().join("ai_split.docx");
    let ai_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>甲方：</w:t></w:r><w:r><w:t>〔企</w:t></w:r><w:r><w:t>01〕</w:t></w:r></w:p>
  </w:body>
</w:document>"#;
    create_minimal_docx(&ai_split, ai_xml);

    let mappings = vec![MappingEntry {
        token: "〔企01〕".into(),
        orig: "华东能源集团有限公司".into(),
        category: EntityCategory::Org,
        source: MatchSource::Dict,
        confidence: None,
    }];
    transform_docx_file(&ai_split, &restored, &|s| {
        restore_document("d1", s, &mappings, false).restored_text
    })
    .unwrap();

    let restored_text = read_docx_text(&restored).unwrap();
    assert_eq!(restored_text.trim(), "甲方：华东能源集团有限公司");

    // Verify word/styles.xml was preserved intact.
    let mut archive = ZipArchive::new(File::open(&restored).unwrap()).unwrap();
    let mut styles = String::new();
    archive.by_name("word/styles.xml").unwrap().read_to_string(&mut styles).unwrap();
    assert!(styles.contains("RedHeader"));
}

#[test]
fn xlsx_transform_preserves_formulas_and_redacts_shared_strings() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("sheet.xlsx");
    let out = dir.path().join("sheet_redacted.xlsx");

    let file = File::create(&src).unwrap();
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default();
    zip.start_file("xl/sharedStrings.xml", opts).unwrap();
    zip.write_all(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>华东能源集团有限公司</t></si>
  <si><t>合计</t></si>
</sst>"#.as_bytes(),
    )
    .unwrap();
    zip.start_file("xl/worksheets/sheet1.xml", opts).unwrap();
    zip.write_all(
        br#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><f>SUM(C1:C10)</f><v>4850</v></c></row>
  </sheetData>
</worksheet>"#,
    )
    .unwrap();
    zip.finish().unwrap();

    assert!(read_xlsx_text(&src).unwrap().contains("华东能源集团有限公司"));

    transform_xlsx_file(&src, &out, &|s| s.replace("华东能源集团有限公司", "〔企01〕")).unwrap();
    assert!(read_xlsx_text(&out).unwrap().contains("〔企01〕"));

    let mut archive = ZipArchive::new(File::open(&out).unwrap()).unwrap();
    let mut sheet_xml = String::new();
    archive
        .by_name("xl/worksheets/sheet1.xml")
        .unwrap()
        .read_to_string(&mut sheet_xml)
        .unwrap();
    assert!(sheet_xml.contains("<f>SUM(C1:C10)</f>"), "formulas must remain intact");
}

#[test]
fn txt_reader_falls_back_to_gb18030_for_legacy_windows_files() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("legacy_gbk.txt");
    let (encoded, _, _) = encoding_rs::GB18030.encode("华东能源集团请示文件");
    fs::write(&path, encoded.as_ref()).unwrap();

    let text = read_text_with_fallback(&path).unwrap();
    assert_eq!(text, "华东能源集团请示文件");
}

#[test]
fn apply_mappings_safely_never_corrupts_non_amount_numbers_in_office_export() {
    let docs = vec![DocInput {
        id: "d1".into(),
        name: "contract.docx".into(),
        content: "本项目预算100万元，完成率100%，采购1000台设备，依据第100条执行。".into(),
    }];
    let rules = RuleConfig::default();
    let out = redact_batch(&docs, &[], &[], &rules, false);
    assert_eq!(
        out.results[0].redacted_text,
        "本项目预算〔金01〕万元，完成率100%，采购1000台设备，依据第100条执行。"
    );

    let safe = apply_mappings_safely(
        &docs[0].content,
        &out.global_mappings,
        &rules,
        &HashSet::new(),
    );
    assert_eq!(
        safe,
        "本项目预算〔金01〕万元，完成率100%，采购1000台设备，依据第100条执行。"
    );
}

#[test]
fn docx_preserves_surrounding_run_styles_line_breaks_and_redacts_comments() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("styled.docx");
    let out = dir.path().join("styled_out.docx");

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:rPr><w:b/></w:rPr><w:t>甲方：</w:t></w:r>
      <w:r><w:t>华东</w:t></w:r>
      <w:r><w:t>能源集团有限公司</w:t></w:r>
      <w:r><w:br/></w:r>
      <w:r><w:rPr><w:color w:val="FF0000"/></w:rPr><w:t>预算100万元，完成率100%</w:t></w:r>
    </w:p>
  </w:body>
</w:document>"#;

    let comments_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="0"><w:p><w:r><w:t>批注：请核对华东能源集团有限公司资质</w:t></w:r></w:p></w:comment>
</w:comments>"#;

    {
        let file = File::create(&src).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(doc_xml.as_bytes()).unwrap();
        zip.start_file("word/comments.xml", opts).unwrap();
        zip.write_all(comments_xml.as_bytes()).unwrap();
        zip.finish().unwrap();
    }

    let extracted = read_docx_text(&src).unwrap();
    assert!(extracted.contains("批注：请核对华东能源集团有限公司资质"));

    let mappings = vec![
        MappingEntry {
            token: "〔企01〕".into(),
            orig: "华东能源集团有限公司".into(),
            category: EntityCategory::Org,
            source: MatchSource::Dict,
            confidence: None,
        },
        MappingEntry {
            token: "〔金01〕".into(),
            orig: "100".into(),
            category: EntityCategory::Amount,
            source: MatchSource::Regex,
            confidence: None,
        },
    ];
    let rules = RuleConfig::default();
    let wl = HashSet::new();
    transform_docx_file(&src, &out, &|s| apply_mappings_safely(s, &mappings, &rules, &wl))
        .unwrap();

    let mut archive = ZipArchive::new(File::open(&out).unwrap()).unwrap();
    let mut out_doc_xml = String::new();
    archive
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut out_doc_xml)
        .unwrap();
    let mut out_comments_xml = String::new();
    archive
        .by_name("word/comments.xml")
        .unwrap()
        .read_to_string(&mut out_comments_xml)
        .unwrap();

    // Bold prefix run and red suffix run + line break stay intact; 100% is untouched.
    assert!(out_doc_xml.contains("<w:b/></w:rPr><w:t>甲方：</w:t>"));
    assert!(out_doc_xml.contains("〔企01〕"));
    assert!(out_doc_xml.contains("<w:br/>"));
    assert!(out_doc_xml.contains("FF0000"));
    assert!(out_doc_xml.contains("预算〔金01〕万元，完成率100%"));
    assert!(!out_doc_xml.contains("华东能源集团有限公司"));

    // Comments are redacted too.
    assert!(out_comments_xml.contains("批注：请核对〔企01〕资质"));
    assert!(!out_comments_xml.contains("华东能源集团有限公司"));
}

#[test]
fn xlsx_redacts_richtext_split_runs_and_inline_strings() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("rich.xlsx");
    let out = dir.path().join("rich_out.xlsx");

    let file = File::create(&src).unwrap();
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default();
    zip.start_file("xl/sharedStrings.xml", opts).unwrap();
    zip.write_all(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><r><t>华东</t></r><r><t>能源集团有限公司</t></r></si>
</sst>"#
            .as_bytes(),
    )
    .unwrap();
    zip.start_file("xl/worksheets/sheet1.xml", opts).unwrap();
    zip.write_all(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>联系人：华东能源集团有限公司，预算100万元，占比100%</t></is></c>
      <c r="B1"><f>SUM(C1:C5)</f><v>100</v></c>
    </row>
  </sheetData>
</worksheet>"#
            .as_bytes(),
    )
    .unwrap();
    zip.finish().unwrap();

    let preview = read_xlsx_text(&src).unwrap();
    assert!(preview.contains("华东能源集团有限公司"));
    assert!(preview.contains("占比100%"));

    let mappings = vec![
        MappingEntry {
            token: "〔企01〕".into(),
            orig: "华东能源集团有限公司".into(),
            category: EntityCategory::Org,
            source: MatchSource::Dict,
            confidence: None,
        },
        MappingEntry {
            token: "〔金01〕".into(),
            orig: "100".into(),
            category: EntityCategory::Amount,
            source: MatchSource::Regex,
            confidence: None,
        },
    ];
    let rules = RuleConfig::default();
    let wl = HashSet::new();
    transform_xlsx_file(&src, &out, &|s| apply_mappings_safely(s, &mappings, &rules, &wl))
        .unwrap();

    let after = read_xlsx_text(&out).unwrap();
    assert!(!after.contains("华东能源集团有限公司"));
    assert!(after.contains("〔企01〕"));
    assert!(after.contains("预算〔金01〕万元，占比100%"));

    let mut archive = ZipArchive::new(File::open(&out).unwrap()).unwrap();
    let mut sheet_xml = String::new();
    archive
        .by_name("xl/worksheets/sheet1.xml")
        .unwrap()
        .read_to_string(&mut sheet_xml)
        .unwrap();
    assert!(sheet_xml.contains("<f>SUM(C1:C5)</f><v>100</v>"));
}

#[test]
fn docx_scrubs_core_xml_author_metadata_and_redacts_footnotes_endnotes_and_tabs() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("meta.docx");
    let out = dir.path().join("meta_out.docx");

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>预算100万元</w:t></w:r>
      <w:r><w:tab/></w:r>
      <w:r><w:t>完成率100%，第100条，采购1000台</w:t></w:r>
    </w:p>
  </w:body>
</w:document>"#;

    let footnotes_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:footnote w:id="1"><w:p><w:r><w:t>脚注：华东能源集团有限公司</w:t></w:r></w:p></w:footnote>
</w:footnotes>"#;

    let endnotes_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:endnote w:id="1"><w:p><w:r><w:t>尾注：华东能源集团有限公司</w:t></w:r></w:p></w:endnote>
</w:endnotes>"#;

    let core_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/">
  <dc:title>绝密内部合同</dc:title>
  <dc:creator>张伟</dc:creator>
  <cp:lastModifiedBy>李敏</cp:lastModifiedBy>
  <cp:revision>3</cp:revision>
</cp:coreProperties>"#;

    {
        let file = File::create(&src).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(doc_xml.as_bytes()).unwrap();
        zip.start_file("word/footnotes.xml", opts).unwrap();
        zip.write_all(footnotes_xml.as_bytes()).unwrap();
        zip.start_file("word/endnotes.xml", opts).unwrap();
        zip.write_all(endnotes_xml.as_bytes()).unwrap();
        zip.start_file("docProps/core.xml", opts).unwrap();
        zip.write_all(core_xml.as_bytes()).unwrap();
        zip.finish().unwrap();
    }

    let mappings = vec![
        MappingEntry {
            token: "〔企01〕".into(),
            orig: "华东能源集团有限公司".into(),
            category: EntityCategory::Org,
            source: MatchSource::Dict,
            confidence: None,
        },
        MappingEntry {
            token: "〔金01〕".into(),
            orig: "100".into(),
            category: EntityCategory::Amount,
            source: MatchSource::Regex,
            confidence: None,
        },
    ];
    let rules = RuleConfig::default();
    let wl = HashSet::new();
    transform_docx_file(&src, &out, &|s| apply_mappings_safely(s, &mappings, &rules, &wl))
        .unwrap();

    let mut archive = ZipArchive::new(File::open(&out).unwrap()).unwrap();

    let mut out_doc = String::new();
    archive.by_name("word/document.xml").unwrap().read_to_string(&mut out_doc).unwrap();
    assert!(out_doc.contains("预算〔金01〕万元"));
    assert!(out_doc.contains("<w:tab/>"));
    assert!(out_doc.contains("完成率100%，第100条，采购1000台"));

    let mut out_fn = String::new();
    archive.by_name("word/footnotes.xml").unwrap().read_to_string(&mut out_fn).unwrap();
    assert!(out_fn.contains("脚注：〔企01〕"));
    assert!(!out_fn.contains("华东能源集团有限公司"));

    let mut out_en = String::new();
    archive.by_name("word/endnotes.xml").unwrap().read_to_string(&mut out_en).unwrap();
    assert!(out_en.contains("尾注：〔企01〕"));
    assert!(!out_en.contains("华东能源集团有限公司"));

    let mut out_core = String::new();
    archive.by_name("docProps/core.xml").unwrap().read_to_string(&mut out_core).unwrap();
    assert!(!out_core.contains("张伟"), "dc:creator must be scrubbed");
    assert!(!out_core.contains("李敏"), "cp:lastModifiedBy must be scrubbed");
    assert!(!out_core.contains("绝密内部合同"), "dc:title must be scrubbed");
    assert!(out_core.contains("<cp:revision>3</cp:revision>"), "non-privacy XML remains intact");

    // Inspect metadata on source DOCX
    let meta = inspect_docx_metadata(&src).unwrap();
    let details: Vec<&str> = meta.iter().map(|m| m.detail.as_str()).collect();
    assert!(details.contains(&"作者「张伟」"));
    assert!(details.contains(&"最后修改人「李敏」"));
    assert!(details.contains(&"脚注 1 条"));
    assert!(details.contains(&"尾注 1 条"));

    // Verify scrub_metadata=false preserves core.xml author
    let out_keep = dir.path().join("meta_keep.docx");
    transform_docx_file_with_options(&src, &out_keep, &|s| s.to_string(), false).unwrap();
    let mut keep_archive = ZipArchive::new(File::open(&out_keep).unwrap()).unwrap();
    let mut keep_core = String::new();
    keep_archive.by_name("docProps/core.xml").unwrap().read_to_string(&mut keep_core).unwrap();
    assert!(keep_core.contains("张伟"));
}

#[test]
fn xlsx_inspects_hidden_metadata_sheet_names_and_redacts_comments() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("budget.xlsx");
    let out = dir.path().join("budget_out.xlsx");

    {
        let file = File::create(&src).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        zip.start_file("docProps/core.xml", opts).unwrap();
        zip.write_all(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:creator>王总</dc:creator>
  <cp:lastModifiedBy>赵会计</cp:lastModifiedBy>
</cp:coreProperties>"#
                .as_bytes(),
        )
        .unwrap();
        zip.start_file("docProps/app.xml", opts).unwrap();
        zip.write_all(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Company>华东能源集团有限公司</Company>
</Properties>"#
                .as_bytes(),
        )
        .unwrap();
        zip.start_file("xl/workbook.xml", opts).unwrap();
        zip.write_all(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheets>
    <sheet name="华东能源报价明细" sheetId="1"/>
    <sheet name="Sheet2" sheetId="2"/>
  </sheets>
</workbook>"#
                .as_bytes(),
        )
        .unwrap();
        zip.start_file("xl/comments1.xml", opts).unwrap();
        zip.write_all(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <commentList>
    <comment ref="A1"><text><t>请找华东能源集团有限公司确认</t></text></comment>
  </commentList>
</comments>"#
                .as_bytes(),
        )
        .unwrap();
        zip.finish().unwrap();
    }

    let meta = inspect_xlsx_metadata(&src).unwrap();
    let details: Vec<&str> = meta.iter().map(|m| m.detail.as_str()).collect();
    assert!(details.contains(&"作者「王总」"));
    assert!(details.contains(&"最后修改人「赵会计」"));
    assert!(details.contains(&"公司「华东能源集团有限公司」"));
    assert!(details.contains(&"工作表名（华东能源报价明细）"));
    assert!(details.contains(&"批注 1 条"));

    transform_xlsx_file_with_options(
        &src,
        &out,
        &|s| s.replace("华东能源集团有限公司", "〔企01〕"),
        true,
    )
    .unwrap();

    let mut archive = ZipArchive::new(File::open(&out).unwrap()).unwrap();
    let mut out_core = String::new();
    archive.by_name("docProps/core.xml").unwrap().read_to_string(&mut out_core).unwrap();
    assert!(!out_core.contains("王总"));
    assert!(!out_core.contains("赵会计"));

    let mut out_app = String::new();
    archive.by_name("docProps/app.xml").unwrap().read_to_string(&mut out_app).unwrap();
    assert!(!out_app.contains("华东能源集团有限公司"));

    let mut out_comments = String::new();
    archive.by_name("xl/comments1.xml").unwrap().read_to_string(&mut out_comments).unwrap();
    assert!(out_comments.contains("请找〔企01〕确认"));
    assert!(!out_comments.contains("华东能源集团有限公司"));
}

#[test]
fn terms_confirmed_by_the_user_are_redacted_inside_the_exported_word_file() {
    let dir = tempdir().unwrap();
    let (src, redacted) = (dir.path().join("a.docx"), dir.path().join("b.docx"));
    // Word splits both values across runs; `13200万` must not be touched.
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>设备报价32</w:t></w:r><w:r><w:t>00万，去年13200万。</w:t></w:r></w:p>
<w:p><w:r><w:t>座机 010-</w:t></w:r><w:r><w:t>88886666</w:t></w:r></w:p>
</w:body></w:document>"#;
    create_minimal_docx(&src, xml);
    let content = read_docx_text(&src).unwrap();

    let rules = RuleConfig::default();
    let confirmed: Vec<DictGroup> = [
        ("3200万", EntityCategory::Amount),
        ("010-88886666", EntityCategory::Phone),
    ]
    .into_iter()
    .map(|(term, category)| DictGroup {
        primary: term.into(),
        aliases: vec![],
        category,
        auto_added: false,
    })
    .collect();
    let docs = [DocInput { id: "d".into(), name: "a.docx".into(), content: content.clone() }];
    let out = redact_batch(&docs, &[], &confirmed, &rules, false);

    transform_docx_file(&src, &redacted, &|s| {
        apply_mappings_safely(s, &out.global_mappings, &rules, &HashSet::new())
    })
    .unwrap();
    let exported = read_docx_text(&redacted).unwrap();
    assert_eq!(exported, "设备报价〔金01〕，去年13200万。\n座机 〔号01〕");
    assert_eq!(exported, out.results[0].redacted_text, "file and preview must agree");

    let back = restore_document("d", &exported, &out.global_mappings, true);
    assert_eq!(back.restored_text, content);
}

#[test]
fn xlsx_redacts_numbers_stored_as_numbers_and_formula_results() {
    let dir = tempdir().unwrap();
    let (src, out, back) = (
        dir.path().join("people.xlsx"),
        dir.path().join("people_out.xlsx"),
        dir.path().join("people_back.xlsx"),
    );
    let mut zip = ZipWriter::new(File::create(&src).unwrap());
    let opts = SimpleFileOptions::default();
    zip.start_file("xl/sharedStrings.xml", opts).unwrap();
    zip.write_all("<sst><si><t>手机</t></si><si><t>110101199003070011</t></si></sst>".as_bytes()).unwrap();
    zip.start_file("xl/worksheets/sheet1.xml", opts).unwrap();
    zip.write_all(
        r#"<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" s="3"><v>13800000001</v></c><c r="B2"><v>110101199003070025</v></c><c r="C2"><v>4850.5</v></c><c r="D2" s="1"><v>46086</v></c></row><row r="3"><c r="A3"><v>1.3800000002E+10</v></c><c r="B3"><v>1.1010119900307E+17</v></c><c r="C3"><f>SUM(C1:C2)</f><v>4850.5</v></c></row><row r="4"><c r="A4"><f>A2</f><v>13800000001</v></c><c r="B4" t="str"><f>"电话"&amp;A3</f><v>电话13800000002</v></c><c r="C4" t="b"><v>1</v></c><c r="D4" t="inlineStr"><is><t>13800000003</t></is></c></row></sheetData></worksheet>"#.as_bytes(),
    )
    .unwrap();
    zip.finish().unwrap();

    let content = read_xlsx_text(&src).unwrap();
    assert_eq!(
        content.lines().collect::<Vec<_>>(),
        [
            "手机", "110101199003070011", "13800000001", "110101199003070025", "13800000002",
            "110101199003070000", "13800000001", "电话13800000002", "13800000003",
        ]
    );

    let rules = RuleConfig::default();
    let docs = [DocInput { id: "d".into(), name: "people.xlsx".into(), content: content.clone() }];
    let res = redact_batch(&docs, &[], &[], &rules, false);
    let redact = |s: &str| apply_mappings_safely(s, &res.global_mappings, &rules, &Default::default());
    transform_xlsx_file(&src, &out, &redact).unwrap();
    assert_eq!(read_xlsx_text(&out).unwrap(), res.results[0].redacted_text);

    let mut sheet = String::new();
    ZipArchive::new(File::open(&out).unwrap())
        .unwrap()
        .by_name("xl/worksheets/sheet1.xml")
        .unwrap()
        .read_to_string(&mut sheet)
        .unwrap();
    assert!(!sheet.contains("1380000000") && !sheet.contains("11010119900307") && !sheet.contains("E+1"), "{sheet}");
    assert!(sheet.contains(r#"<c r="A2" s="3" t="inlineStr"><is><t>〔号01〕</t></is></c>"#), "{sheet}");
    assert!(sheet.contains(r#"<c r="A4" t="str"><f>A2</f><v>〔号01〕</v></c>"#), "{sheet}");
    assert!(sheet.contains(r#"<c r="C2"><v>4850.5</v></c><c r="D2" s="1"><v>46086</v></c>"#), "{sheet}");
    assert!(sheet.contains("<f>SUM(C1:C2)</f><v>4850.5</v>") && sheet.contains(r#"t="b"><v>1</v>"#), "{sheet}");

    let restore = |s: &str| {
        res.global_mappings.iter().fold(s.to_string(), |t, m| t.replace(&m.token, &m.orig))
    };
    transform_xlsx_file(&out, &back, &restore).unwrap();
    assert_eq!(read_xlsx_text(&back).unwrap(), content);
}
