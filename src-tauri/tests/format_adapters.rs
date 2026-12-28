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
    let docs = vec![DocInput { table_fields: None,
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
        custom_code: None,
        custom_replacement: None,
        auto_added: false,
    })
    .collect();
    let docs = [DocInput { table_fields: None, id: "d".into(), name: "a.docx".into(), content: content.clone() }];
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
            "手机\t110101199003070011",
            "13800000001\t110101199003070025",
            "13800000002\t110101199003070000",
            "13800000001\t电话13800000002\t\t13800000003",
        ]
    );

    let rules = RuleConfig::default();
    let docs = [DocInput { table_fields: None, id: "d".into(), name: "people.xlsx".into(), content: content.clone() }];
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

#[test]
fn xlsx_redacts_person_name_column_with_baijiaxing_and_excel_rounded_bank_cards() {
    let dir = tempdir().unwrap();
    let (src, out, back) = (
        dir.path().join("roster.xlsx"),
        dir.path().join("roster_out.xlsx"),
        dir.path().join("roster_back.xlsx"),
    );

    let shared = [
        "号", "姓名", "联系电话", "身份证", "邮箱", "银行卡", "部门", "备注",
        "张三", "zhangsan@example.com", "技术部", "正常",
        "李四", "lisi@test.org", "市场部", "测试",
        "欧阳修", "ouyang@test.cn", "财务部", "复姓",
        "戚继光", "qi@test.cn", "研发部", "百家姓",
        "窦娥", "dou@test.cn", "法务部", "百家姓",
        "测试A", "invalid_email", "临时", "故意错误格式",
        "测试B", "11010119900101123X", "test@example", "部分格式异常",
    ];
    let sst = format!(
        "<sst>{}</sst>",
        shared.iter().map(|s| format!("<si><t>{s}</t></si>")).collect::<String>()
    );
    let sheet = r#"<worksheet><sheetData>
      <row r="1">
        <c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c>
        <c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c>
        <c r="G1" t="s"><v>6</v></c><c r="H1" t="s"><v>7</v></c>
      </row>
      <row r="2">
        <c r="A2"><v>1001</v></c><c r="B2" t="s"><v>8</v></c><c r="C2"><v>13812345678</v></c>
        <c r="D2"><v>110101199001011000</v></c><c r="E2" t="s"><v>9</v></c>
        <c r="F2"><v>6222021234567890</v></c><c r="G2" t="s"><v>10</v></c><c r="H2" t="s"><v>11</v></c>
      </row>
      <row r="3">
        <c r="A3"><v>1002</v></c><c r="B3" t="s"><v>12</v></c><c r="C3"><v>13987654321</v></c>
        <c r="D3"><v>320105198505102000</v></c><c r="E3" t="s"><v>13</v></c>
        <c r="F3"><v>6212269876543210</v></c><c r="G3" t="s"><v>14</v></c><c r="H3" t="s"><v>15</v></c>
      </row>
      <row r="4">
        <c r="A4"><v>1003</v></c><c r="B4" t="s"><v>16</v></c><c r="C4"><v>15011112222</v></c>
        <c r="D4"><v>440301199912319000</v></c><c r="E4" t="s"><v>17</v></c>
        <c r="F4"><v>6228480012345670</v></c><c r="G4" t="s"><v>18</v></c><c r="H4" t="s"><v>19</v></c>
      </row>
      <row r="5">
        <c r="A5"><v>1004</v></c><c r="B5" t="s"><v>20</v></c><c r="C5"><v>17733334444</v></c>
        <c r="D5"><v>510108200001012000</v></c><c r="E5" t="s"><v>21</v></c>
        <c r="F5"><v>6229081122334450</v></c><c r="G5" t="s"><v>22</v></c><c r="H5" t="s"><v>23</v></c>
      </row>
      <row r="6">
        <c r="A6"><v>1005</v></c><c r="B6" t="s"><v>24</v></c><c r="C6"><v>18855556666</v></c>
        <c r="D6"><v>210203199803213000</v></c><c r="E6" t="s"><v>25</v></c>
        <c r="F6"><v>6217003456789010</v></c><c r="G6" t="s"><v>26</v></c><c r="H6" t="s"><v>27</v></c>
      </row>
      <row r="7">
        <c r="A7"><v>1009</v></c><c r="B7" t="s"><v>28</v></c><c r="C7"><v>12345678901</v></c>
        <c r="D7"><v>123456789012345000</v></c><c r="E7" t="s"><v>29</v></c>
        <c r="F7"><v>1234567890</v></c><c r="G7" t="s"><v>30</v></c><c r="H7" t="s"><v>31</v></c>
      </row>
      <row r="8">
        <c r="A8"><v>1010</v></c><c r="B8" t="s"><v>32</v></c><c r="C8"><v>13800138000</v></c>
        <c r="D8" t="s"><v>33</v></c><c r="E8" t="s"><v>34</v></c>
        <c r="F8"><v>6222001234567</v></c><c r="G8" t="s"><v>15</v></c><c r="H8" t="s"><v>35</v></c>
      </row>
    </sheetData></worksheet>"#;

    write_zip(
        &src,
        &[
            ("xl/sharedStrings.xml", &sst),
            ("xl/worksheets/sheet1.xml", sheet),
        ],
    );

    let content = read_xlsx_text(&src).unwrap();
    let rules = RuleConfig::default();
    let docs = [DocInput { table_fields: None, id: "d".into(), name: "roster.xlsx".into(), content: content.clone() }];
    let res = redact_batch(&docs, &[], &[], &rules, true);
    let redacted = &res.results[0].redacted_text;

    // All Baijiaxing names (single + compound) in the 姓名 column are redacted.
    for name in ["张三", "李四", "欧阳修", "戚继光", "窦娥"] {
        assert!(!redacted.contains(name), "expected {name} to be redacted in:\n{redacted}");
    }
    // Deliberately non-name test placeholders stay untouched.
    assert!(redacted.contains("测试A") && redacted.contains("测试B"));

    // All Excel-rounded 16-digit 62-prefixed bank cards are redacted and marked for review.
    for card in [
        "6222021234567890",
        "6212269876543210",
        "6228480012345670",
        "6229081122334450",
        "6217003456789010",
    ] {
        assert!(!redacted.contains(card), "expected {card} to be redacted in:\n{redacted}");
        let entry = res.global_mappings.iter().find(|m| m.orig == card).expect("card mapping");
        assert!(entry.confidence.is_some_and(|c| c < 0.85));
    }
    // Short / invalid-length numbers are not redacted.
    assert!(redacted.contains("6222001234567"));

    // Exported XLSX matches preview and restores losslessly.
    let redact = |s: &str| apply_mappings_safely(s, &res.global_mappings, &rules, &Default::default());
    transform_xlsx_file(&src, &out, &redact).unwrap();
    assert_eq!(read_xlsx_text(&out).unwrap(), *redacted);

    let restore = |s: &str| {
        res.global_mappings.iter().fold(s.to_string(), |t, m| t.replace(&m.token, &m.orig))
    };
    transform_xlsx_file(&out, &back, &restore).unwrap();
    assert_eq!(read_xlsx_text(&back).unwrap(), content);
}

fn write_zip(path: &std::path::Path, parts: &[(&str, &str)]) {
    let mut zip = ZipWriter::new(File::create(path).unwrap());
    for (name, content) in parts {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
}

fn read_parts(path: &std::path::Path) -> Vec<(String, String)> {
    let mut zip = ZipArchive::new(File::open(path).unwrap()).unwrap();
    (0..zip.len())
        .map(|i| {
            let mut part = zip.by_index(i).unwrap();
            let mut text = String::new();
            part.read_to_string(&mut text).unwrap();
            (part.name().to_string(), text)
        })
        .collect()
}

/// Redacts `src`, checks that none of `secrets` is left in any part, then restores the file and
/// checks that every part is back to what it was. Returns the redacted parts.
fn assert_links_round_trip(src: &std::path::Path, secrets: &[&str]) -> Vec<(String, String)> {
    let is_word = src.extension().unwrap() == "docx";
    let (read, transform): (fn(&std::path::Path) -> Result<String, String>, fn(&std::path::Path, &std::path::Path, &dyn Fn(&str) -> String) -> Result<(), String>) =
        if is_word { (read_docx_text, transform_docx_file) } else { (read_xlsx_text, transform_xlsx_file) };
    let content = read(src).unwrap();
    let rules = RuleConfig::default();
    let docs = [DocInput { table_fields: None, id: "d".into(), name: "a".into(), content: content.clone() }];
    let out = redact_batch(&docs, &[], &[], &rules, false);

    let redacted = src.with_file_name("redacted.zip");
    transform(src, &redacted, &|s| apply_mappings_safely(s, &out.global_mappings, &rules, &HashSet::new())).unwrap();
    let parts = read_parts(&redacted);
    for (name, text) in &parts {
        for secret in secrets {
            assert!(!text.contains(secret), "{secret} left in {name}: {text}");
        }
    }

    let restored = src.with_file_name("restored.zip");
    transform(&redacted, &restored, &|s| restore_document("d", s, &out.global_mappings, true).restored_text).unwrap();
    // A value split over two runs comes back in one of them, and quotes may be written differently.
    let plain = |parts: Vec<(String, String)>| -> Vec<(String, String)> {
        let clean = |t: String| {
            t.replace(" xml:space=\"preserve\"", "")
                .replace("</w:instrText></w:r><w:r><w:instrText>", "")
                .replace("&quot;", "\"")
                .replace('\'', "\"")
        };
        parts.into_iter().map(|(name, text)| (name, clean(text))).collect()
    };
    assert_eq!(plain(read_parts(&restored)), plain(read_parts(src)));
    assert_eq!(read(&restored).unwrap(), content);
    parts
}

#[test]
fn xlsx_link_addresses_are_redacted_and_restored() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("a.xlsx");
    write_zip(&src, &[
        ("xl/worksheets/sheet1.xml", r##"<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>li@example.com</t></is></c><c r="B1" t="inlineStr"><is><t>联系王工</t></is></c><c r="C1" t="str"><f>HYPERLINK("mailto:zhao@example.com","写信")</f><v>写信</v></c><c r="D1"><f>IF(A2&gt;1,"li@example.com","")</f><v>2</v></c></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1" display="li@example.com" tooltip="发给 li@example.com"/><hyperlink ref="B1" r:id="rId2"/><hyperlink ref="D1" location="Sheet2!A1"/></hyperlinks></worksheet>"##),
        ("xl/worksheets/_rels/sheet1.xml.rels", r#"<Relationships><Relationship Id="rId1" Type="t/hyperlink" Target="mailto:li@example.com?subject=a%26b" TargetMode="External"/><Relationship Id="rId2" Type="t/hyperlink" Target="tel:+8613800000001" TargetMode="External"/><Relationship Id="rId3" Type="t/hyperlink" Target="https://example.com/docs" TargetMode="External"/><Relationship Id="rId4" Type="t/drawing" Target="../drawings/drawing1.xml"/></Relationships>"#),
    ]);
    let content = read_xlsx_text(&src).unwrap();
    assert!(content.contains("链接地址：tel:+8613800000001"), "{content}");
    assert!(content.contains("链接地址：https://example.com/docs"), "{content}");
    assert_eq!(content.matches("链接地址：").count(), 3, "visible addresses are not repeated: {content}");

    let parts = assert_links_round_trip(&src, &["zhao@example.com", "13800000001", "mailto:li@example.com", "https://example.com/docs"]);
    let sheet = &parts[0].1;
    assert!(sheet.contains(r#"display="〔邮01〕" tooltip="发给 〔邮01〕""#), "{sheet}");
    assert!(sheet.contains(r#"IF(A2&gt;1,&quot;〔邮01〕&quot;,&quot;&quot;)"#), "non-HYPERLINK formula string literals must be redacted so Excel recalc cannot leak PII: {sheet}");
    let rels = &parts[1].1;
    assert!(rels.contains("mailto:〔邮01〕?subject=a%26b"), "{rels}");
    assert!(rels.contains("Target=\"〔链01〕\"") && rels.contains("../drawings/drawing1.xml"), "{rels}");
}

#[test]
fn docx_link_addresses_and_field_codes_are_redacted_and_restored() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("a.docx");
    write_zip(&src, &[
        ("word/document.xml", r##"<w:document><w:body><w:p><w:r><w:t>邮箱 </w:t></w:r><w:hyperlink r:id="rId1" w:tooltip="li@example.com"><w:r><w:t>li@example.com</w:t></w:r></w:hyperlink></w:p><w:p><w:r><w:t>找王工</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "mailto:wa</w:instrText></w:r><w:r><w:instrText>ng@example.com" \o "王工" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>写信</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:p><w:fldSimple w:instr=' HYPERLINK "http://192.168.1.20/oa" '><w:r><w:t>办公系统</w:t></w:r></w:fldSimple><w:r><w:instrText> PAGE </w:instrText></w:r></w:p></w:body></w:document>"##),
        ("word/_rels/document.xml.rels", r#"<Relationships><Relationship Id="rId1" Type="t/hyperlink" Target="mailto:li@example.com" TargetMode="External"/></Relationships>"#),
        ("word/_rels/footnotes.xml.rels", r#"<Relationships><Relationship Id="rId1" Type="t/hyperlink" Target="tel:13900000002" TargetMode="External"/></Relationships>"#),
    ]);
    let content = read_docx_text(&src).unwrap();
    assert!(content.starts_with("邮箱 li@example.com\n找王工写信\n办公系统"), "{content}");
    assert_eq!(content.matches("链接地址：").count(), 3, "{content}");

    let parts = assert_links_round_trip(&src, &["example.com", "192.168.1.20", "13900000002", ">ng@"]);
    assert!(parts[0].1.contains("<w:instrText> PAGE </w:instrText>"));
}

#[test]
fn percent_encoded_link_addresses_are_redacted() {
    let dir = tempdir().unwrap();
    let (src, out) = (dir.path().join("a.xlsx"), dir.path().join("b.xlsx"));
    write_zip(&src, &[
        ("xl/worksheets/sheet1.xml", "<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>li@example.com</t></is></c></row></sheetData></worksheet>"),
        ("xl/worksheets/_rels/sheet1.xml.rels", r#"<Relationships><Relationship Id="rId1" Target="https://example.com/?to=li%40example.com&amp;t=a%20b" TargetMode="External"/></Relationships>"#),
    ]);
    transform_xlsx_file(&src, &out, &|s| s.replace("li@example.com", "〔邮01〕")).unwrap();
    let rels = &read_parts(&out)[1].1;
    assert!(rels.contains("https://example.com/?to=〔邮01〕&amp;t=a%20b"), "{rels}");
}

fn assert_hidden_text_round_trip(src: &std::path::Path, secrets: &[&str]) -> Vec<(String, String)> {
    let is_word = src.extension().unwrap() == "docx";
    let (read, transform): (
        fn(&std::path::Path) -> Result<String, String>,
        fn(&std::path::Path, &std::path::Path, &dyn Fn(&str) -> String) -> Result<(), String>,
    ) = if is_word { (read_docx_text, transform_docx_file) } else { (read_xlsx_text, transform_xlsx_file) };
    let content = read(src).unwrap();
    let rules = RuleConfig::default();
    let docs = [DocInput { table_fields: None, id: "d".into(), name: "a".into(), content: content.clone() }];
    let out = redact_batch(&docs, &[], &[], &rules, true);

    let redacted = src.with_file_name("redacted.zip");
    transform(src, &redacted, &|s| apply_mappings_safely(s, &out.global_mappings, &rules, &HashSet::new())).unwrap();
    let parts = read_parts(&redacted);
    for (name, text) in &parts {
        for secret in secrets {
            assert!(!text.contains(secret), "{secret} left in {name}: {text}");
        }
    }
    assert_eq!(read(&redacted).unwrap(), out.results[0].redacted_text);

    let restored = src.with_file_name("restored.zip");
    transform(&redacted, &restored, &|s| restore_document("d", s, &out.global_mappings, true).restored_text).unwrap();
    let plain = |parts: Vec<(String, String)>| -> Vec<(String, String)> {
        let clean = |t: String| {
            t.replace(" xml:space=\"preserve\"", "")
                .replace("</a:t></a:r><a:r><a:t>", "")
                .replace("</w:delText></w:r><w:r><w:delText>", "")
                .replace("</w:t></w:r><w:r><w:t>", "")
                .replace("&quot;", "\"")
                .replace('\'', "\"")
        };
        parts.into_iter().map(|(name, text)| (name, clean(text))).collect()
    };
    assert_eq!(plain(read_parts(&restored)), plain(read_parts(src)));
    assert_eq!(read(&restored).unwrap(), content);
    parts
}

#[test]
fn xlsx_drawing_textboxes_are_visible_redacted_and_restored() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("textbox.xlsx");
    write_zip(
        &src,
        &[
            (
                "xl/worksheets/sheet1.xml",
                r#"<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>正文无敏感词</t></is></c></row></sheetData></worksheet>"#,
            ),
            (
                "xl/drawings/drawing1.xml",
                r#"<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor><xdr:sp><xdr:txBody><a:p><a:r><a:t>联系人：张伟</a:t></a:r></a:p><a:p><a:r><a:t>电话 138</a:t></a:r><a:r><a:t>00000001</a:t></a:r></a:p><a:p><a:r><a:t>邮箱 box@example.com</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:twoCellAnchor></xdr:wsDr>"#,
            ),
        ],
    );

    let content = read_xlsx_text(&src).unwrap();
    assert!(content.contains("文本框：联系人：张伟"), "{content}");
    assert!(content.contains("文本框：电话 13800000001"), "{content}");
    assert!(content.contains("文本框：邮箱 box@example.com"), "{content}");

    let parts = assert_hidden_text_round_trip(&src, &["张伟", "13800000001", "box@example.com"]);
    let drawing = &parts.iter().find(|(n, _)| n == "xl/drawings/drawing1.xml").unwrap().1;
    assert!(!drawing.contains("xml:space"), "DrawingML <a:t> should not gain xml:space: {drawing}");
}

#[test]
fn docx_deleted_revisions_are_visible_redacted_and_restored() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("revisions.docx");
    write_zip(
        &src,
        &[(
            "word/document.xml",
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>当前联系人：李四</w:t></w:r><w:del w:id="1"><w:r><w:delText>原联系人：张伟，电话 138</w:delText></w:r><w:r><w:delText>00000001</w:delText></w:r></w:del><w:r><w:t>，邮箱 new@example.com</w:t></w:r></w:p><w:p><w:r><w:t>编号138</w:t></w:r><w:del w:id="2"><w:r><w:delText>00000002</w:delText></w:r></w:del><w:r><w:t>正常</w:t></w:r></w:p></w:body></w:document>"#,
        )],
    );

    let content = read_docx_text(&src).unwrap();
    assert!(content.starts_with("当前联系人：李四，邮箱 new@example.com\n编号138正常\n"), "{content}");
    assert!(content.contains("已删除的修订：原联系人：张伟，电话 13800000001"), "{content}");
    assert!(content.contains("已删除的修订：00000002"), "{content}");

    let parts = assert_hidden_text_round_trip(&src, &["张伟", "李四", "13800000001", "new@example.com"]);
    let doc_xml = &parts[0].1;
    assert!(doc_xml.contains("<w:t>编号138</w:t>"), "adjacent <w:t> must not merge with <w:delText>: {doc_xml}");
    assert!(doc_xml.contains("<w:delText>00000002</w:delText>"), "separate <w:delText> stays untouched when not sensitive: {doc_xml}");
}

#[test]
fn pptx_and_dps_load_warning_redact_export_and_restore() {
    use wuming_redaction_lib::formats::{export_document_with_options, export_ext, load_document};

    let dir = tempdir().unwrap();
    let pptx_path = dir.path().join("q4-review.pptx");
    let dps_path = dir.path().join("q4-review.dps");

    let parts = [
        (
            "[Content_Types].xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>"#,
        ),
        (
            "ppt/slides/slide1.xml",
            r#"<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>项目汇报：华东能源</a:t></a:r><a:r><a:t>集团有限公司，联系人李明华，电话 13812345678</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#,
        ),
        (
            "ppt/notesSlides/notesSlide1.xml",
            r#"<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>备注邮箱：liminghua@huadong-energy.cn</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>"#,
        ),
    ];
    write_zip(&pptx_path, &parts);
    // Modern WPS .dps files are OOXML packages under the .dps extension.
    write_zip(&dps_path, &parts);

    assert_eq!(export_ext("pptx"), "pptx");
    assert_eq!(export_ext("ppt"), "pptx");
    assert_eq!(export_ext("dps"), "pptx");

    for src in [&pptx_path, &dps_path] {
        let loaded = load_document(src).unwrap();
        let warning = loaded.warning.expect("presentation files must emit image-text warning");
        assert!(
            warning.contains("幻灯片里图片/截图内的文字不会做打码处理"),
            "unexpected warning: {warning}"
        );
        assert!(loaded.content.contains("华东能源集团有限公司"));
        assert!(loaded.content.contains("13812345678"));
        assert!(loaded.content.contains("liminghua@huadong-energy.cn"));

        let redacted_out = dir.path().join(format!("{}_redacted.pptx", loaded.ext));
        let restored_out = dir.path().join(format!("{}_restored.pptx", loaded.ext));
        let redact_fn = |s: &str| {
            s.replace("华东能源集团有限公司", "〔企01〕")
                .replace("李明华", "〔人01〕")
                .replace("13812345678", "〔电01〕")
                .replace("liminghua@huadong-energy.cn", "〔邮01〕")
        };
        export_document_with_options(Some(src), &loaded.ext, "", &redact_fn, &redacted_out, true)
            .unwrap();

        let after_redact = load_document(&redacted_out).unwrap().content;
        assert!(!after_redact.contains("华东能源集团有限公司"));
        assert!(!after_redact.contains("13812345678"));
        assert!(!after_redact.contains("liminghua@huadong-energy.cn"));
        assert!(after_redact.contains("〔企01〕"));
        assert!(after_redact.contains("〔邮01〕"));

        let restore_fn = |s: &str| {
            s.replace("〔企01〕", "华东能源集团有限公司")
                .replace("〔人01〕", "李明华")
                .replace("〔电01〕", "13812345678")
                .replace("〔邮01〕", "liminghua@huadong-energy.cn")
        };
        export_document_with_options(
            Some(&redacted_out),
            "pptx",
            "",
            &restore_fn,
            &restored_out,
            false,
        )
        .unwrap();

        let after_restore = load_document(&restored_out).unwrap().content;
        assert!(after_restore.contains("华东能源集团有限公司"));
        assert!(after_restore.contains("李明华"));
        assert!(after_restore.contains("13812345678"));
        assert!(after_restore.contains("liminghua@huadong-energy.cn"));
    }
}

#[test]
fn docx_nested_textbox_extraction_preserves_outer_and_inner_paragraphs() {
    use tempfile::TempDir;
    use wuming_redaction_lib::formats::load_document;

    let dir = TempDir::new().unwrap();
    let docx_path = dir.path().join("textbox_nested.docx");
    let xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>外层前文：星辰科技</w:t></w:r>
      <w:r>
        <w:drawing>
          <w:txbxContent>
            <w:p><w:r><w:t>文本框内容：李明华</w:t></w:r></w:p>
          </w:txbxContent>
        </w:drawing>
      </w:r>
      <w:r><w:t>外层后文：13812345678</w:t></w:r>
    </w:p>
  </w:body>
</w:document>"#;
    write_zip(&docx_path, &[("word/document.xml", xml)]);

    let loaded = load_document(&docx_path).unwrap();
    assert!(loaded.warning.is_none(), "text-only docx should not emit image warning");
    assert!(loaded.content.contains("外层前文：星辰科技"), "missing prefix: {}", loaded.content);
    assert!(loaded.content.contains("文本框内容：李明华"), "missing textbox: {}", loaded.content);
    assert!(loaded.content.contains("外层后文：13812345678"), "missing suffix after nested textbox: {}", loaded.content);
}

#[test]
fn docx_scrubs_authors_custom_props_people_thumbnail_and_reports_images() {
    use tempfile::TempDir;
    use wuming_redaction_lib::formats::{
        export_document_with_options, inspect_document_metadata, load_document,
    };

    let dir = TempDir::new().unwrap();
    let src_path = dir.path().join("full_scope.docx");
    let out_scrub = dir.path().join("full_scope_scrub.docx");
    let out_keep = dir.path().join("full_scope_keep.docx");

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>甲方：星辰科技</w:t></w:r>
      <w:ins w:id="1" w:author="张审稿" w:date="2026-12-17T08:00:00Z"><w:r><w:t>补充：李明华</w:t></w:r></w:ins>
      <w:del w:id="2" w:author="王法务" w:date="2026-12-17T08:01:00Z"><w:r><w:delText>旧联系人：陈总</w:delText></w:r></w:del>
    </w:p>
  </w:body>
</w:document>"#;
    let comments_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="0" w:author="赵总监" w:initials="ZZJ" w:date="2026-12-17T08:02:00Z">
    <w:p><w:r><w:t>请星辰科技核对条款</w:t></w:r></w:p>
  </w:comment>
</w:comments>"#;
    let people_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w15:people xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">
  <w15:person w15:author="赵总监"><w15:presenceInfo w15:providerId="AD" w15:userId="zhaozj@corp.cn"/></w15:person>
</w15:people>"#;
    let custom_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="客户名称"><vt:lpwstr>星辰科技</vt:lpwstr></property>
</Properties>"#;
    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/>
</Relationships>"#;

    write_zip(
        &src_path,
        &[
            ("_rels/.rels", rels_xml),
            ("word/document.xml", doc_xml),
            ("word/comments.xml", comments_xml),
            ("word/people.xml", people_xml),
            ("docProps/custom.xml", custom_xml),
            ("docProps/thumbnail.jpeg", "fake-jpeg-bytes"),
            ("word/media/image1.png", "png-1"),
            ("word/media/image2.jpg", "jpg-2"),
        ],
    );

    let loaded = load_document(&src_path).unwrap();
    let warn = loaded.warning.expect("docx with images should emit honest notice");
    assert!(warn.contains("含 2 张图片"), "unexpected warning: {warn}");

    let meta = inspect_document_metadata(&src_path);
    assert_eq!(meta.image_count, 2);
    let details: Vec<&str> = meta.items.iter().map(|i| i.detail.as_str()).collect();
    assert!(details.iter().any(|d| d.contains("修订 2 处")), "missing revisions: {details:?}");
    assert!(details.iter().any(|d| d.contains("自定义属性「客户名称」")), "missing custom_prop: {details:?}");
    assert!(details.iter().any(|d| d.contains("批注/修订作者「赵总监」")), "missing comment author: {details:?}");
    assert!(details.iter().any(|d| d.contains("批注/修订作者「张审稿」")), "missing ins author: {details:?}");
    assert!(details.iter().any(|d| d.contains("批注/修订作者「王法务」")), "missing del author: {details:?}");
    assert!(details.iter().any(|d| d.contains("文档缩略图")), "missing thumbnail: {details:?}");

    let redact_fn = |s: &str| {
        s.replace("星辰科技", "〔企01〕")
            .replace("李明华", "〔人01〕")
            .replace("陈总", "〔人02〕")
    };
    export_document_with_options(Some(&src_path), "docx", "", &redact_fn, &out_scrub, true).unwrap();
    export_document_with_options(Some(&src_path), "docx", "", &redact_fn, &out_keep, false).unwrap();

    // Verify scrubbed package
    let scrub_file = std::fs::File::open(&out_scrub).unwrap();
    let mut scrub_zip = zip::ZipArchive::new(scrub_file).unwrap();
    assert!(scrub_zip.by_name("docProps/thumbnail.jpeg").is_err(), "thumbnail must be removed");

    let read_entry = |zip: &mut zip::ZipArchive<std::fs::File>, name: &str| -> String {
        let mut s = String::new();
        std::io::Read::read_to_string(&mut zip.by_name(name).unwrap(), &mut s).unwrap();
        s
    };
    let s_doc = read_entry(&mut scrub_zip, "word/document.xml");
    assert!(s_doc.contains("〔企01〕") && s_doc.contains("〔人01〕") && s_doc.contains("〔人02〕"));
    assert!(!s_doc.contains("张审稿") && !s_doc.contains("王法务"), "revision authors must be cleared: {s_doc}");

    let s_comments = read_entry(&mut scrub_zip, "word/comments.xml");
    assert!(s_comments.contains("〔企01〕"));
    assert!(!s_comments.contains("赵总监") && !s_comments.contains("ZZJ"), "comment author/initials must be cleared: {s_comments}");

    let s_people = read_entry(&mut scrub_zip, "word/people.xml");
    assert!(!s_people.contains("赵总监") && !s_people.contains("zhaozj@corp.cn"), "people.xml must be cleared: {s_people}");

    let s_custom = read_entry(&mut scrub_zip, "docProps/custom.xml");
    assert!(!s_custom.contains("客户名称") && !s_custom.contains("星辰科技"), "custom.xml must be cleared: {s_custom}");

    let s_rels = read_entry(&mut scrub_zip, "_rels/.rels");
    assert!(!s_rels.contains("thumbnail"), "thumbnail relationship must be stripped: {s_rels}");

    // Verify non-scrubbed package preserves metadata & thumbnail
    let keep_file = std::fs::File::open(&out_keep).unwrap();
    let mut keep_zip = zip::ZipArchive::new(keep_file).unwrap();
    assert!(keep_zip.by_name("docProps/thumbnail.jpeg").is_ok());
    let k_doc = read_entry(&mut keep_zip, "word/document.xml");
    assert!(k_doc.contains("张审稿"));
}

#[test]
fn docx_table_redaction_and_restoration_preserves_w_tbl_structure() {
    use wuming_redaction_lib::domain::RedactionMode;
    use wuming_redaction_lib::formats::docx::transform_docx_file_with_full_options;
    use wuming_redaction_lib::formats::OfficeTransformOptions;

    let dir = tempdir().unwrap();
    let src = dir.path().join("with_table.docx");
    let redacted = dir.path().join("with_table_redacted.docx");
    let restored = dir.path().join("with_table_restored.docx");

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>采购合同明细表</w:t></w:r></w:p>
    <w:tbl>
      <w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders></w:tblPr>
      <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="2500"/></w:tblGrid>
      <w:tr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>单位名称</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>预算金额</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>中国人民健康</w:t></w:r><w:r><w:t>保险股份有限公司云南分公司</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>联系人：陈局长</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>4850.5万元</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>"#;
    create_minimal_docx(&src, doc_xml);

    let extracted = read_docx_text(&src).unwrap();
    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        keep_entity_suffix: true,
        amount_proportional_scale: true,
        ..RuleConfig::default()
    };
    let batch = redact_batch(
        &[DocInput { table_fields: None,
            id: "tbl-1".into(),
            name: "with_table.docx".into(),
            content: extracted.clone(),
        }],
        &[],
        &[],
        &cfg,
        true,
    );
    let wl = HashSet::new();
    transform_docx_file_with_full_options(
        &src,
        &redacted,
        &|chunk| apply_mappings_safely(chunk, &batch.global_mappings, &cfg, &wl),
        OfficeTransformOptions::for_redaction(true),
    )
    .unwrap();

    let read_xml = |p: &std::path::Path| -> String {
        let mut zip = ZipArchive::new(File::open(p).unwrap()).unwrap();
        let mut s = String::new();
        zip.by_name("word/document.xml").unwrap().read_to_string(&mut s).unwrap();
        s
    };

    let red_xml = read_xml(&redacted);
    assert!(red_xml.contains("<w:tbl>") && red_xml.contains("<w:gridSpan w:val=\"2\"/>"));
    assert_eq!(red_xml.matches("<w:tr>").count(), 2);
    assert_eq!(red_xml.matches("<w:tc>").count(), 5);
    assert!(!red_xml.contains("中国人民健康保险股份有限公司云南分公司"));
    assert!(!red_xml.contains("4850.5"));

    transform_docx_file_with_full_options(
        &redacted,
        &restored,
        &|chunk| restore_document("tbl-1", chunk, &batch.global_mappings, false).restored_text,
        OfficeTransformOptions::for_restoration(),
    )
    .unwrap();

    let res_xml = read_xml(&restored);
    assert!(res_xml.contains("<w:tbl>") && res_xml.contains("<w:gridSpan w:val=\"2\"/>"));
    assert_eq!(res_xml.matches("<w:tr>").count(), 2);
    assert_eq!(res_xml.matches("<w:tc>").count(), 5);
    let restored_text = read_docx_text(&restored).unwrap();
    assert_eq!(restored_text, extracted, "restored docx table text must match original exactly");
}
