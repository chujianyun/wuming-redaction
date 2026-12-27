use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use tempfile::tempdir;
use wuming_redaction_lib::crypto::encrypt_wmap_with_meta;
use wuming_redaction_lib::domain::{
    DocInput, EntityCategory, MappingEntry, MappingHistoryStorage, MatchSource, RuleConfig,
};
use wuming_redaction_lib::formats::audit::{
    audit_exported_file, build_export_audit_summary, format_audit_report_markdown,
};
use wuming_redaction_lib::formats::docx::{
    inspect_docx_metadata, read_docx_text, transform_docx_file_with_full_options,
};
use wuming_redaction_lib::formats::pptx::{
    count_pptx_images, inspect_pptx_metadata, read_pptx_text,
    transform_pptx_file_with_full_options,
};
use wuming_redaction_lib::formats::xlsx::{
    count_xlsx_images, inspect_xlsx_metadata, transform_xlsx_file_with_full_options,
};
use wuming_redaction_lib::formats::OfficeTransformOptions;
use wuming_redaction_lib::mapping_history::{
    match_encrypted_history_at, record_encrypted_history_at, secure_delete_file,
};
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch};
use wuming_redaction_lib::wmap_discovery::find_matching_wmaps;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

fn sample_jpeg_with_exif(secret_exif: &str) -> Vec<u8> {
    let mut jpg = Vec::new();
    jpg.extend_from_slice(&[0xFF, 0xD8]); // SOI
    jpg.extend_from_slice(&[0xFF, 0xE0, 0x00, 0x07, b'J', b'F', b'I', b'F', 0x00]);
    let mut exif = b"Exif\0\0".to_vec();
    exif.extend_from_slice(secret_exif.as_bytes());
    let len = (exif.len() + 2) as u16;
    jpg.extend_from_slice(&[0xFF, 0xE1]);
    jpg.extend_from_slice(&len.to_be_bytes());
    jpg.extend_from_slice(&exif);
    jpg.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x04, 0x01, 0x02, 0xCC, 0xDD, 0xFF, 0xD9]);
    jpg
}

fn build_embedded_xlsx_bytes(company: &str) -> Vec<u8> {
    let mut buf = Cursor::new(Vec::new());
    {
        let mut z = ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default();
        z.start_file("xl/workbook.xml", opts).unwrap();
        z.write_all(
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="{company}汇总" sheetId="1" r:id="rId1"/></sheets></workbook>"#
            )
            .as_bytes(),
        )
        .unwrap();
        z.start_file("xl/sharedStrings.xml", opts).unwrap();
        z.write_all(
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?><sst><si><t>{company}</t></si></sst>"#
            )
            .as_bytes(),
        )
        .unwrap();
        z.start_file("xl/worksheets/sheet1.xml", opts).unwrap();
        z.write_all(
            r#"<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>"#
                .as_bytes(),
        )
        .unwrap();
        z.start_file("docProps/core.xml", opts).unwrap();
        z.write_all(
            format!(r#"<cp:coreProperties><dc:creator>{company}</dc:creator></cp:coreProperties>"#)
                .as_bytes(),
        )
        .unwrap();
        z.finish().unwrap();
    }
    buf.into_inner()
}

#[test]
fn docx_hardening_redacts_embedded_xlsx_charts_customxml_docvars_exif_and_passes_audit() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("contract.docx");
    let dst = dir.path().join("contract_redacted.docx");

    let embedded = build_embedded_xlsx_bytes("星河科技有限公司");
    let jpeg = sample_jpeg_with_exif("CameraOwner=WangJianguo;Org=StarRiver");

    {
        let mut zip = ZipWriter::new(File::create(&src).unwrap());
        let opts = SimpleFileOptions::default();

        // Multi-entity paragraph with an untouched red/bold middle run
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:rPr><w:b/></w:rPr><w:t>甲方：星河科技有限公司</w:t></w:r>
      <w:r><w:rPr><w:color w:val="FF0000"/></w:rPr><w:t>，核心保密条款不可删改，</w:t></w:r>
      <w:r><w:rPr><w:i/></w:rPr><w:t>联系人：王建国</w:t></w:r>
    </w:p>
  </w:body>
</w:document>"#
                .as_bytes(),
        )
        .unwrap();

        zip.start_file("word/charts/chart1.xml", opts).unwrap();
        zip.write_all(
            r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:strCache><c:pt idx="0"><c:v>星河科技有限公司</c:v></c:pt></c:strCache></c:chartSpace>"#
                .as_bytes(),
        )
        .unwrap();

        zip.start_file("customXml/item1.xml", opts).unwrap();
        zip.write_all(r#"<ContractData><Client>星河科技有限公司</Client><Signer>王建国</Signer></ContractData>"#.as_bytes())
            .unwrap();

        zip.start_file("word/settings.xml", opts).unwrap();
        zip.write_all(
            r#"<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docVars><w:docVar w:name="client" w:val="星河科技有限公司"/></w:docVars></w:settings>"#
                .as_bytes(),
        )
        .unwrap();

        zip.start_file("word/embeddings/chart1.xlsx", opts).unwrap();
        zip.write_all(&embedded).unwrap();

        zip.start_file("word/media/image1.jpg", opts).unwrap();
        zip.write_all(&jpeg).unwrap();

        zip.finish().unwrap();
    }

    let meta = inspect_docx_metadata(&src).unwrap();
    assert!(meta.iter().any(|m| m.kind == "embedded_xlsx"));
    assert!(meta.iter().any(|m| m.kind == "custom_xml"));

    let text = read_docx_text(&src).unwrap();
    assert!(text.contains("内嵌表格："));

    let rules = RuleConfig::default();
    let docs = [DocInput { table_fields: None,
        id: "d1".into(),
        name: "contract.docx".into(),
        content: text,
    }];
    let out = redact_batch(&docs, &[], &[], &rules, true);
    let replacer = |s: &str| apply_mappings_safely(s, &out.global_mappings, &rules, &HashSet::new());

    let stats = transform_docx_file_with_full_options(
        &src,
        &dst,
        &replacer,
        OfficeTransformOptions::for_redaction(true),
    )
    .unwrap();
    assert_eq!(stats.stripped_exif_count, 1);
    assert_eq!(stats.embedded_image_count, 1);

    // Verify middle red run survived completely intact!
    let mut z = ZipArchive::new(File::open(&dst).unwrap()).unwrap();
    let mut doc_xml = String::new();
    z.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut doc_xml)
        .unwrap();
    assert!(
        doc_xml.contains(r#"<w:r><w:rPr><w:color w:val="FF0000"/></w:rPr><w:t>，核心保密条款不可删改，</w:t></w:r>"#),
        "middle red run formatting was lost: {doc_xml}"
    );

    // Verify JPEG EXIF was stripped
    let mut img_bytes = Vec::new();
    z.by_name("word/media/image1.jpg")
        .unwrap()
        .read_to_end(&mut img_bytes)
        .unwrap();
    assert!(!img_bytes.windows(11).any(|w| w == b"WangJianguo"));

    // Post-export zero-residual audit MUST pass with 0 hits across all nested parts!
    let file_audit = audit_exported_file(&dst, &out.global_mappings, &HashSet::new(), stats);
    assert!(
        file_audit.residuals.is_empty(),
        "unexpected residuals: {:?}",
        file_audit.residuals
    );
    assert!(file_audit.scanned_parts >= 6);
    let summary = build_export_audit_summary(vec![file_audit]);
    assert!(summary.passed);
    assert!(format_audit_report_markdown(&summary).contains("0 残留"));
}

#[test]
fn pptx_hardening_redacts_embedded_xlsx_masters_app_titles_counts_images_and_passes_audit() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("deck.pptx");
    let dst = dir.path().join("deck_redacted.pptx");

    let embedded = build_embedded_xlsx_bytes("星河科技有限公司");
    let jpeg = sample_jpeg_with_exif("GPS=30.2,120.1;Author=Wang");

    {
        let mut zip = ZipWriter::new(File::create(&src).unwrap());
        let opts = SimpleFileOptions::default();

        zip.start_file("ppt/slides/slide1.xml", opts).unwrap();
        zip.write_all(
            r#"<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>汇报：星河科技有限公司</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#
                .as_bytes(),
        )
        .unwrap();
        zip.start_file("ppt/slideMasters/slideMaster1.xml", opts).unwrap();
        zip.write_all(
            r#"<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>星河科技有限公司机密母版</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sldMaster>"#
                .as_bytes(),
        )
        .unwrap();
        zip.start_file("docProps/app.xml", opts).unwrap();
        zip.write_all(
            r#"<Properties xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><TitlesOfParts><vt:vector size="1" baseType="lpstr"><vt:lpstr>星河科技有限公司季度财报</vt:lpstr></vt:vector></TitlesOfParts></Properties>"#
                .as_bytes(),
        )
        .unwrap();
        zip.start_file("docProps/thumbnail.jpeg", opts).unwrap();
        zip.write_all(&jpeg).unwrap();
        zip.start_file("ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx", opts)
            .unwrap();
        zip.write_all(&embedded).unwrap();
        zip.start_file("ppt/media/image1.jpg", opts).unwrap();
        zip.write_all(&jpeg).unwrap();
        zip.finish().unwrap();
    }

    assert_eq!(count_pptx_images(&src), 1);
    let meta = inspect_pptx_metadata(&src).unwrap();
    assert!(meta.iter().any(|m| m.kind == "embedded_xlsx"));
    assert!(meta.iter().any(|m| m.kind == "slide_masters"));
    assert!(meta.iter().any(|m| m.kind == "thumbnail"));

    let text = read_pptx_text(&src).unwrap();
    let rules = RuleConfig::default();
    let docs = [DocInput { table_fields: None,
        id: "p1".into(),
        name: "deck.pptx".into(),
        content: text,
    }];
    let out = redact_batch(&docs, &[], &[], &rules, true);
    let replacer = |s: &str| apply_mappings_safely(s, &out.global_mappings, &rules, &HashSet::new());

    let stats = transform_pptx_file_with_full_options(
        &src,
        &dst,
        &replacer,
        OfficeTransformOptions::for_redaction(true),
    )
    .unwrap();
    assert_eq!(stats.stripped_exif_count, 1);
    assert_eq!(stats.embedded_image_count, 1);

    let audit = audit_exported_file(&dst, &out.global_mappings, &HashSet::new(), stats);
    assert!(
        audit.residuals.is_empty(),
        "unexpected PPTX residuals: {:?}",
        audit.residuals
    );
}

#[test]
fn xlsx_counts_images_and_detects_pivot_cache_in_metadata() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("book.xlsx");
    let dst = dir.path().join("book_redacted.xlsx");
    let jpeg = sample_jpeg_with_exif("Author=ZhangSan");

    {
        let mut zip = ZipWriter::new(File::create(&src).unwrap());
        let opts = SimpleFileOptions::default();
        zip.start_file("xl/workbook.xml", opts).unwrap();
        zip.write_all(
            r#"<workbook><sheets><sheet name="星河科技有限公司" sheetId="1" r:id="rId1"/></sheets></workbook>"#
                .as_bytes(),
        )
        .unwrap();
        zip.start_file("xl/pivotCache/pivotCacheDefinition1.xml", opts)
            .unwrap();
        zip.write_all(
            r#"<pivotCacheDefinition><cacheFields><cacheField name="单位"><sharedItems><s v="星河科技有限公司"/></sharedItems></cacheField></cacheFields></pivotCacheDefinition>"#
                .as_bytes(),
        )
        .unwrap();
        zip.start_file("xl/media/image1.jpg", opts).unwrap();
        zip.write_all(&jpeg).unwrap();
        zip.finish().unwrap();
    }

    assert_eq!(count_xlsx_images(&src), 1);
    let meta = inspect_xlsx_metadata(&src).unwrap();
    assert!(meta.iter().any(|m| m.kind == "pivot_cache"));
    assert!(meta.iter().any(|m| m.kind == "sheet_names"));

    let mappings = vec![MappingEntry {
        token: "〔企01〕".into(),
        orig: "星河科技有限公司".into(),
        category: EntityCategory::Org,
        source: MatchSource::Dict,
        confidence: Some(1.0),
    }];
    let replacer = |s: &str| s.replace("星河科技有限公司", "〔企01〕");
    let stats = transform_xlsx_file_with_full_options(
        &src,
        &dst,
        &replacer,
        OfficeTransformOptions::for_redaction(true),
    )
    .unwrap();
    assert_eq!(stats.stripped_exif_count, 1);

    let audit = audit_exported_file(&dst, &mappings, &HashSet::new(), stats);
    assert!(audit.residuals.is_empty());
}

#[test]
fn wmap_meta_never_leaks_sensitive_filename_stem_and_still_matches_by_hash() {
    let dir = tempdir().unwrap();
    let export_root = dir.path().join("导出");
    let batch_dir = export_root.join("20261219_1200_合同批次");
    fs::create_dir_all(&batch_dir).unwrap();

    let mappings = vec![MappingEntry {
        token: "〔企01〕".into(),
        orig: "绝密星河科技有限公司".into(),
        category: EntityCategory::Org,
        source: MatchSource::Dict,
        confidence: Some(1.0),
    }];

    // Even if caller accidentally passes an unredacted filename stem containing the sensitive entity,
    // encrypt_wmap_with_meta strips it from plaintext `docStems` and keeps only `stemHashes`.
    let raw_wmap = encrypt_wmap_with_meta(
        &mappings,
        "strong-pass-2026",
        &["绝密星河科技有限公司_并购协议".to_string()],
        Some("20261219_绝密星河科技有限公司".to_string()),
    )
    .unwrap();

    assert!(
        !raw_wmap.contains("绝密星河科技有限公司"),
        "wmap plaintext meta leaked original entity: {raw_wmap}"
    );
    assert!(raw_wmap.contains("stemHashes"));

    let wmap_path = batch_dir.join("【勿发AI】还原钥匙.wmap");
    fs::write(&wmap_path, &raw_wmap).unwrap();

    let ai_doc = dir.path().join("绝密星河科技有限公司_并购协议_AI润色.docx");
    fs::write(&ai_doc, "dummy").unwrap();

    let candidates = find_matching_wmaps(
        Some(&ai_doc),
        "绝密星河科技有限公司_并购协议_AI润色.docx",
        "甲方〔企01〕同意签署本协议。",
        &export_root,
    );
    assert_eq!(candidates.len(), 1);
    assert!(candidates[0].is_strong_match);
}

#[test]
fn mapping_history_encrypted_storage_is_zero_plaintext_and_secure_deletable() {
    let dir = tempdir().unwrap();
    let enc_path = dir.path().join("mapping_history.enc");
    let now = 1_750_000_000_000u64;
    let mappings = vec![MappingEntry {
        token: "〔人01〕".into(),
        orig: "机密联系人王建国".into(),
        category: EntityCategory::Person,
        source: MatchSource::Dict,
        confidence: Some(1.0),
    }];

    let _ = MappingHistoryStorage::MemoryOnly; // verify default enum exported
    record_encrypted_history_at(&enc_path, mappings, "剪贴板速脱", now).unwrap();
    let raw = fs::read_to_string(&enc_path).unwrap();
    assert!(!raw.contains("机密联系人王建国"));
    assert!(match_encrypted_history_at(&enc_path, "请联系〔人01〕", now + 1_000).is_some());
    assert!(secure_delete_file(&enc_path));
    assert!(!enc_path.exists());
}
