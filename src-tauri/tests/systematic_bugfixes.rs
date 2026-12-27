use std::collections::HashSet;
use std::fs::File;
use std::io::Write;
use std::path::Path;
use tempfile::tempdir;
use wuming_redaction_lib::crypto::{encrypt_wmap_with_meta, inspect_wmap_meta};
use wuming_redaction_lib::domain::{
    DocInput, EntityCategory, MappingEntry, MatchSource, RedactionMode, RuleConfig,
};
use wuming_redaction_lib::formats::audit::{audit_exported_file, build_export_audit_summary};
use wuming_redaction_lib::formats::docx::{
    scrub_app_properties_xml, transform_word_xml,
};
use wuming_redaction_lib::formats::pptx::read_pptx_text;
use wuming_redaction_lib::formats::txt::read_text_with_fallback;
use wuming_redaction_lib::formats::xlsx::{read_xlsx_text, transform_xlsx_file_with_full_options};
use wuming_redaction_lib::formats::{OfficeTransformOptions, OfficeTransformStats};
use wuming_redaction_lib::opened_files::paths_from_args;
use wuming_redaction_lib::profiles::{create_profile_in_dir, validate_profile_id};
use wuming_redaction_lib::redactor::contacts::find_contact_extra_spans;
use wuming_redaction_lib::redactor::contacts::ContactExtraRuleOptions;
use wuming_redaction_lib::redactor::dictionary::{parse_dict_dsl, DictionaryMatcher};
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch};
use wuming_redaction_lib::redactor::model_sources::normalize_custom_source_base_url;
use wuming_redaction_lib::redactor::rules::find_regex_spans;
use wuming_redaction_lib::redactor::synthetic::{mask_entity, scale_amount_text};
use wuming_redaction_lib::restore::restore_document;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn write_zip(path: &Path, parts: &[(&str, &[u8])]) {
    let f = File::create(path).unwrap();
    let mut z = ZipWriter::new(f);
    let opts = SimpleFileOptions::default();
    for (name, data) in parts {
        z.start_file(*name, opts).unwrap();
        z.write_all(data).unwrap();
    }
    z.finish().unwrap();
}

#[test]
fn batch1_fullwidth_digits_do_not_panic_in_rules_or_date_mask() {
    let rules = RuleConfig::default();
    let wl = HashSet::new();
    // 15-digit ID rule with ASCII digit followed by fullwidth digits used to panic on `&id[..2]`
    let _ = find_regex_spans("1１００００900101123", &rules, &wl);
    // Date mask with fullwidth digits used to panic on `&orig[..4]`
    let masked = mask_entity("２０２６年12月14日", EntityCategory::Date);
    assert_eq!(masked, "****");
}

#[test]
fn batch1_scale_amount_handles_zero_and_overflow_and_comma_restore_boundary() {
    assert_eq!(scale_amount_text("0", 0.37), None);
    assert_eq!(scale_amount_text(&"9".repeat(310), 1.37), None);
    assert!(scale_amount_text("1000", 0.37).is_some());

    let mappings = vec![MappingEntry {
        token: "370".into(),
        orig: "1000".into(),
        category: EntityCategory::Amount,
        source: MatchSource::Regex,
        confidence: None,
    }];
    let res = restore_document("d1", "单价370元，采购1,370台，共370,000件", &mappings, true);
    assert_eq!(res.restored_text, "单价1000元，采购1,370台，共370,000件");
}

#[test]
fn batch1_restore_duplicate_tokens_consistent_first_wins() {
    let mappings = vec![
        MappingEntry {
            token: "〔企01〕".into(),
            orig: "星河科技".into(),
            category: EntityCategory::Org,
            source: MatchSource::Dict,
            confidence: None,
        },
        MappingEntry {
            token: "〔企01〕".into(),
            orig: "华晟集团".into(),
            category: EntityCategory::Org,
            source: MatchSource::Dict,
            confidence: None,
        },
    ];
    let res = restore_document("d1", "〔企01〕与〔企1〕", &mappings, true);
    assert_eq!(res.restored_text, "星河科技与星河科技");
}

#[test]
fn batch1_aho_corasick_post_filter_does_not_skip_overlapping_valid_matches() {
    let groups = parse_dict_dsl("105 => 词\n0571 => 敏", &HashSet::new());
    let matcher = DictionaryMatcher::new(&groups, &HashSet::new());
    let spans = matcher.find_spans("文号[2026]105710001");
    assert!(spans.iter().any(|s| s.text == "0571"), "got: {spans:?}");

    let rules = RuleConfig::default();
    let mappings = vec![
        MappingEntry {
            token: "〔域01〕".into(),
            orig: "a.cn".into(),
            category: EntityCategory::Domain,
            source: MatchSource::Regex,
            confidence: None,
        },
        MappingEntry {
            token: "〔词01〕".into(),
            orig: "cn_secret".into(),
            category: EntityCategory::Term,
            source: MatchSource::Dict,
            confidence: None,
        },
    ];
    let redacted = apply_mappings_safely("xa.cn_secret", &mappings, &rules, &HashSet::new());
    assert!(redacted.contains("〔词01〕"), "got: {redacted}");
}

#[test]
fn batch1_wmap_meta_never_leaks_masked_pii_or_scaled_numbers() {
    let mappings = vec![
        MappingEntry {
            token: "138****5678".into(),
            orig: "13800138000".into(),
            category: EntityCategory::Phone,
            source: MatchSource::Regex,
            confidence: None,
        },
        MappingEntry {
            token: "c***@secret-corp.com".into(),
            orig: "ceo@secret-corp.com".into(),
            category: EntityCategory::Email,
            source: MatchSource::Regex,
            confidence: None,
        },
        MappingEntry {
            token: "63万元".into(),
            orig: "100万元".into(),
            category: EntityCategory::Amount,
            source: MatchSource::Regex,
            confidence: None,
        },
    ];
    let wmap = encrypt_wmap_with_meta(&mappings, "pass123", &["合同".into()], None).unwrap();
    let info = inspect_wmap_meta(&wmap).unwrap();
    let meta = info.meta.unwrap();
    assert!(meta.tokens.is_empty(), "meta.tokens leaked: {:?}", meta.tokens);
    assert_eq!(meta.token_count, 3);
    assert_eq!(meta.redaction_mode, Some(RedactionMode::Placeholder));
}

#[test]
fn batch1_contacts_trailing_hyphens_and_back_to_back_currency_amounts() {
    let spans = find_contact_extra_spans(
        "微信号：wx_abc123--详见附件",
        ContactExtraRuleOptions {
            license_plate: false,
            social_account: true,
        },
        &HashSet::new(),
        true,
    );
    assert_eq!(spans.len(), 1);
    assert_eq!(spans[0].text, "wx_abc123");

    let amount_spans = find_regex_spans("报价RMB5000USD6000", &RuleConfig::default(), &HashSet::new());
    let texts: Vec<&str> = amount_spans.iter().map(|s| s.text.as_str()).collect();
    assert!(texts.contains(&"5000") && texts.contains(&"6000"), "got: {texts:?}");
}

#[test]
fn batch2_formula_literals_docx_del_drawingml_app_hlinks_and_audit() {
    // Formula literal extraction + redaction via full XLSX pipeline
    let dir = tempdir().unwrap();
    let f_src = dir.path().join("formula.xlsx");
    let f_dst = dir.path().join("formula_out.xlsx");
    write_zip(
        &f_src,
        &[(
            "xl/worksheets/sheet1.xml",
            br#"<worksheet><sheetData><row r="1"><c r="A1" t="str"><f>"&#x7532;&#x65B9;&#xFF1A;"&amp;"&#x661F;&#x6CB3;&#x79D1;&#x6280;&#x6709;&#x9650;&#x516C;&#x53F8;"</f><v>&#x7532;&#x65B9;&#xFF1A;&#x661F;&#x6CB3;&#x79D1;&#x6280;&#x6709;&#x9650;&#x516C;&#x53F8;</v></c></row></sheetData></worksheet>"#,
        )],
    );
    transform_xlsx_file_with_full_options(
        &f_src,
        &f_dst,
        &|s| s.replace("星河科技有限公司", "〔企01〕"),
        OfficeTransformOptions::for_redaction(true),
    )
    .unwrap();
    let mut fz = zip::ZipArchive::new(File::open(&f_dst).unwrap()).unwrap();
    let mut fxml = String::new();
    std::io::Read::read_to_string(&mut fz.by_name("xl/worksheets/sheet1.xml").unwrap(), &mut fxml).unwrap();
    assert!(fxml.contains("〔企01〕") && !fxml.contains("星河科技有限公司"), "got: {fxml}");

    // DOCX `<w:del>` must not split visible `<w:t>` runs, and `<a:t>` must not get `xml:space`.
    let docx_xml = r#"<w:document><w:body><w:p><w:r><w:t>张</w:t></w:r><w:del w:id="1"><w:r><w:delText>王</w:delText></w:r></w:del><w:r><w:t>三</w:t></w:r></w:p><a:p><a:r><a:t>星河科技</a:t></a:r></a:p></w:body></w:document>"#;
    let out_xml = transform_word_xml(docx_xml, &|s| {
        s.replace("张三", "〔人01〕").replace("星河科技", "〔企01〕")
    })
    .unwrap();
    assert!(out_xml.contains("〔人01〕"), "got: {out_xml}");
    assert!(!out_xml.contains(r#"<a:t xml:space="preserve">"#), "got: {out_xml}");

    // app.xml `<HLinks>` scrubbing
    let app_xml = r#"<Properties><HLinks><vt:vector><vt:lpwstr>mailto:zhangsan@xinghe.cn</vt:lpwstr></vt:vector></HLinks></Properties>"#;
    let scrubbed = scrub_app_properties_xml(app_xml).unwrap();
    assert!(!scrubbed.contains("zhangsan@xinghe.cn"), "got: {scrubbed}");

    // Audit catches split-run leak & rejects corrupt ZIP
    let dir = tempdir().unwrap();
    let leaked = dir.path().join("leaked.docx");
    write_zip(
        &leaked,
        &[(
            "word/document.xml",
            br#"<w:document><w:body><w:p><w:r><w:t>&#x5F20;</w:t></w:r><w:r><w:t>&#x4E09;</w:t></w:r></w:p></w:body></w:document>"#,
        )],
    );
    let mappings = vec![MappingEntry {
        token: "〔人01〕".into(),
        orig: "张三".into(),
        category: EntityCategory::Person,
        source: MatchSource::Dict,
        confidence: None,
    }];
    let a = audit_exported_file(&leaked, &mappings, &HashSet::new(), OfficeTransformStats::default());
    assert!(!a.residuals.is_empty(), "audit missed split-run leak");

    let corrupt = dir.path().join("corrupt.docx");
    std::fs::write(&corrupt, b"not-a-zip").unwrap();
    let ca = audit_exported_file(&corrupt, &mappings, &HashSet::new(), OfficeTransformStats::default());
    let summary = build_export_audit_summary(vec![ca]);
    assert!(!summary.passed, "corrupt docx must not pass audit");
}

#[test]
fn batch2_xlsx_locale_date_threaded_comment_sheet_collision_and_chart_cf() {
    let dir = tempdir().unwrap();
    let src = dir.path().join("test.xlsx");
    let dst = dir.path().join("out.xlsx");
    write_zip(
        &src,
        &[
            (
                "xl/styles.xml",
                br#"<styleSheet><numFmts><numFmt numFmtId="165" formatCode="[$-804]yyyy/m/d;@"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="165"/></cellXfs></styleSheet>"#,
            ),
            (
                "xl/workbook.xml",
                br#"<workbook><sheets><sheet name="&#x5F20;&#x4E09;" sheetId="1" r:id="rId1"/><sheet name="&#x5BA2;&#x6237;&#x5F20;&#x4E09;" sheetId="2" r:id="rId2"/></sheets></workbook>"#,
            ),
            (
                "xl/worksheets/sheet1.xml",
                br#"<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>45640</v></c><c r="B1"><f>&#x5BA2;&#x6237;&#x5F20;&#x4E09;!A1</f><v>0</v></c><c r="ZZZZZZZ1" t="inlineStr"><is><t>ok</t></is></c></row></sheetData></worksheet>"#,
            ),
            (
                "xl/charts/chart1.xml",
                br#"<c:chartSpace><c:f>'&#x5F20;&#x4E09;'!$A$1:$A$5</c:f></c:chartSpace>"#,
            ),
            (
                "xl/threadedComments/threadedComment1.xml",
                br#"<ThreadedComments><threadedComment ref="A1"><text>&#x8054;&#x7CFB;&#x5F20;&#x4E09; 13800138000</text></threadedComment></ThreadedComments>"#,
            ),
        ],
    );
    let text = read_xlsx_text(&src).unwrap();
    assert!(text.contains("2024-12-14"), "locale date misclassified: {text}");
    assert!(!text.contains("$45640"), "locale tag treated as USD: {text}");
    assert!(text.contains("联系张三 13800138000"), "threaded comment missing: {text}");

    transform_xlsx_file_with_full_options(
        &src,
        &dst,
        &|s| s.replace("张三", "〔人01〕"),
        OfficeTransformOptions::for_redaction(true),
    )
    .unwrap();
    let mut z = zip::ZipArchive::new(File::open(&dst).unwrap()).unwrap();
    let mut sheet_xml = String::new();
    std::io::Read::read_to_string(&mut z.by_name("xl/worksheets/sheet1.xml").unwrap(), &mut sheet_xml).unwrap();
    assert!(!sheet_xml.contains("客户'〔人01〕'!"), "formula suffix corruption: {sheet_xml}");

    let mut chart_xml = String::new();
    std::io::Read::read_to_string(&mut z.by_name("xl/charts/chart1.xml").unwrap(), &mut chart_xml).unwrap();
    assert!(!chart_xml.contains("张三"), "chart formula leaked: {chart_xml}");
}

#[test]
fn batch2_pptx_modern_comment_notes_phone_and_txt_utf16_bom() {
    let dir = tempdir().unwrap();
    let pptx = dir.path().join("deck.pptx");
    write_zip(
        &pptx,
        &[
            (
                "ppt/notesSlides/notesSlide1.xml",
                br#"<p:notes><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>13800138000</a:t></a:r></a:p><a:p><a:r><a:t>12</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>"#,
            ),
            (
                "ppt/comments/modernComment_1.xml",
                br#"<p188:cmLst><p188:cm><p188:txBody><a:p><a:r><a:t>&#x8054;&#x7CFB;&#x5F20;&#x4E09;</a:t></a:r></a:p></p188:txBody></p188:cm></p188:cmLst>"#,
            ),
        ],
    );
    let txt = read_pptx_text(&pptx).unwrap();
    assert!(txt.contains("13800138000"), "speaker note phone dropped: {txt}");
    assert!(txt.contains("联系张三"), "modern comment missing: {txt}");

    // UTF-16LE BOM text file
    let utf16_path = dir.path().join("u16.txt");
    let mut bytes = vec![0xFFu8, 0xFEu8];
    for unit in "甲方：张三".encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    std::fs::write(&utf16_path, bytes).unwrap();
    assert_eq!(read_text_with_fallback(&utf16_path).unwrap(), "甲方：张三");
}

#[test]
fn batch3_profiles_opened_files_and_url_validation() {
    assert!(validate_profile_id("DEFAULT").is_err());
    assert!(validate_profile_id(" default ").is_err());
    assert!(validate_profile_id("valid_id-1").is_ok());

    let dir = tempdir().unwrap();
    let long_name = "a".repeat(58);
    let p1 = create_profile_in_dir(dir.path(), &long_name, None, None).unwrap();
    let p2 = create_profile_in_dir(dir.path(), &long_name, None, None).unwrap();
    assert_ne!(p1.name, p2.name);
    assert!(p2.name.chars().count() <= 60);

    let cwd = Path::new("/tmp/test");
    let args = vec!["app", "", ".", "--flag", "doc.docx"];
    let parsed = paths_from_args(&args, cwd);
    assert_eq!(parsed, vec![cwd.join("doc.docx")]);

    assert!(normalize_custom_source_base_url("https://mirror.example.com?k=1").is_err());
    assert!(normalize_custom_source_base_url("https://?foo=bar").is_err());
    assert!(normalize_custom_source_base_url("https://mirror.example.com/models/").is_ok());
}

#[test]
fn batch4_restore_segment_serializes_expected_token_camel_case_and_raw() {
    let mappings = vec![MappingEntry {
        token: "〔人01〕".into(),
        orig: "张三".into(),
        category: EntityCategory::Person,
        source: MatchSource::Dict,
        confidence: None,
    }];
    let fuzzy = restore_document("d1", "联系人：[人01]", &mappings, false);
    let json = serde_json::to_value(&fuzzy).unwrap();
    let segs = json["segments"].as_array().unwrap();
    let fseg = segs.iter().find(|s| s["kind"] == "fuzzy").unwrap();
    assert_eq!(fseg["expectedToken"], "〔人01〕");
    assert!(fseg.get("expected_token").is_none());

    let confirmed = restore_document("d1", "联系人：[人01]", &mappings, true);
    let cjson = serde_json::to_value(&confirmed).unwrap();
    let cseg = cjson["segments"].as_array().unwrap().iter().find(|s| s["kind"] == "restored").unwrap();
    assert_eq!(cseg["raw"], "[人01]");
}

#[test]
fn batch1_synthetic_org_bases_stay_unique_when_pool_hits_corpus() {
    let rules = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        ..RuleConfig::default()
    };
    let docs = vec![DocInput { table_fields: None,
        id: "d1".into(),
        name: "t.txt".into(),
        content: "启明智联来访，甲方星河科技有限公司与乙方华晟集团有限公司签约".into(),
    }];
    let out = redact_batch(&docs, &[], &[], &rules, false);
    let org_tokens: Vec<&str> = out
        .global_mappings
        .iter()
        .filter(|m| m.category == EntityCategory::Org)
        .map(|m| m.token.as_str())
        .collect();
    if org_tokens.len() >= 2 {
        let base0 = org_tokens[0].trim_end_matches("科技有限公司").trim_end_matches("集团有限公司");
        let base1 = org_tokens[1].trim_end_matches("科技有限公司").trim_end_matches("集团有限公司");
        assert_ne!(base0, base1, "org bases collided: {org_tokens:?}");
    }
}
