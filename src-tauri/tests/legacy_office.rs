//! Fixtures come from LibreOffice: a header, bold text, a 2x2 table and an image in `legacy.doc`;
//! two sheets with numbers, dates and a formula in `legacy.xls`. `wps.et` is that workbook edited and
//! saved by WPS Office, with the author's details removed.

use std::path::{Path, PathBuf};
use tempfile::tempdir;
use wuming_redaction_lib::formats::docx::read_docx_text;
use wuming_redaction_lib::formats::legacy::{convert_legacy, convert_with, Converter, LegacyKind};
use wuming_redaction_lib::formats::xlsx::read_xlsx_text;
use wuming_redaction_lib::formats::{export_document, export_ext, load_document};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

/// Every converter that can run on this machine.
fn converters(kind: LegacyKind) -> Vec<Converter> {
    let mut list = vec![Converter::BuiltIn];
    #[cfg(target_os = "macos")]
    if kind == LegacyKind::Doc {
        list.push(Converter::TextUtil);
    }
    if convert_with(&fixture(&format!("legacy.{}", kind.ext())), kind, Converter::LibreOffice).is_ok() {
        list.push(Converter::LibreOffice);
    }
    println!("{kind:?}: {list:?}");
    list
}

#[test]
fn every_converter_reads_the_whole_doc() {
    for converter in converters(LegacyKind::Doc) {
        let file = convert_with(&fixture("legacy.doc"), LegacyKind::Doc, converter).unwrap();
        let text = read_docx_text(&file.path).unwrap();
        for part in [
            "关于海湾项目的请示",
            "联系人：李明华，电话 13812345678，邮箱 liminghua@example.com。",
            "张伟",
            "4850.5 万元",
            "English tail — “引号” line.",
            "内部页眉 联系人王建国",
        ] {
            assert!(text.contains(part), "{converter:?} lost {part}: {text}");
        }
        assert!(!text.contains("HYPERLINK") && !text.contains('\u{7}'), "{text}");
    }
}

#[test]
fn every_converter_reads_all_xls_sheets() {
    for converter in converters(LegacyKind::Xls) {
        let file = convert_with(&fixture("legacy.xls"), LegacyKind::Xls, converter).unwrap();
        let text = read_xlsx_text(&file.path).unwrap();
        for part in ["李明华", "13900001111", "报价 3200 万元", "华东能源集团有限公司"] {
            assert!(text.contains(part), "{converter:?} lost {part}: {text}");
        }
    }
}

#[test]
fn redacted_legacy_files_are_exported_in_the_new_format() {
    let dir = tempdir().unwrap();
    for (name, secret) in [("legacy.doc", "李明华"), ("legacy.xls", "王建国")] {
        let loaded = load_document(&fixture(name)).unwrap();
        assert!(loaded.content.contains(secret));
        assert!(loaded.warning.unwrap().contains("导出为"));

        let out = dir.path().join(format!("{name}.{}", export_ext(&loaded.ext)));
        let redact = |s: &str| s.replace(secret, "〔人01〕");
        export_document(Some(&fixture(name)), &loaded.ext, "", &redact, &out).unwrap();
        let exported = load_document(&out).unwrap().content;
        assert!(exported.contains("〔人01〕") && !exported.contains(secret));
        // Same converter at import and export: nothing unseen ends up in the file.
        assert_eq!(exported, redact(&loaded.content));
    }
}

#[test]
fn wps_files_are_read_like_their_office_counterparts() {
    let dir = tempdir().unwrap();
    for (office, name, new_ext, secret) in [
        ("legacy.doc", "请示.wps", "docx", "李明华"),
        ("legacy.xls", "名单.et", "xlsx", "王建国"),
    ] {
        let src = dir.path().join(name);
        std::fs::copy(fixture(office), &src).unwrap();
        let loaded = load_document(&src).unwrap();
        assert_eq!(loaded.content, load_document(&fixture(office)).unwrap().content);
        let warning = loaded.warning.unwrap();
        assert!(warning.contains(&format!(".{} ", loaded.ext)), "{warning}");
        assert!(warning.contains(&format!("导出为 .{new_ext}")), "{warning}");
        assert_eq!(export_ext(&loaded.ext), new_ext);

        let out = dir.path().join(format!("{name}.{new_ext}"));
        let redact = |s: &str| s.replace(secret, "〔人01〕");
        export_document(Some(&src), &loaded.ext, "", &redact, &out).unwrap();
        let exported = load_document(&out).unwrap().content;
        assert!(exported.contains("〔人01〕") && !exported.contains(secret));
        assert_eq!(exported, redact(&loaded.content));
    }
}

#[test]
fn every_converter_reads_a_workbook_saved_by_wps() {
    for converter in converters(LegacyKind::Xls) {
        let file = convert_with(&fixture("wps.et"), LegacyKind::Xls, converter).unwrap();
        let text = read_xlsx_text(&file.path).unwrap();
        for part in ["李明华", "13900001111", "WPS保存验证 赵敏", "华东能源集团有限公司"] {
            assert!(text.contains(part), "{converter:?} lost {part}: {text}");
        }
    }
}

#[test]
fn newer_wps_files_in_ooxml_form_are_read() {
    let dir = tempdir().unwrap();
    for (office, name, secret) in [("legacy.doc", "新.wps", "李明华"), ("legacy.xls", "新.et", "王建国")] {
        let kind = LegacyKind::from_ext(&office[office.len() - 3..]).unwrap();
        let modern = convert_with(&fixture(office), kind, Converter::BuiltIn).unwrap();
        let path = dir.path().join(name);
        std::fs::copy(&modern.path, &path).unwrap();
        assert!(load_document(&path).unwrap().content.contains(secret));
    }
}

#[test]
fn converted_copies_are_deleted_after_use() {
    let file = convert_legacy(&fixture("legacy.doc"), LegacyKind::Doc).unwrap();
    let path = file.path.clone();
    assert!(path.exists());
    drop(file);
    assert!(!path.exists() && !path.parent().unwrap().exists());
}

#[test]
fn renamed_and_damaged_files_are_handled() {
    let dir = tempdir().unwrap();
    let modern = convert_with(&fixture("legacy.doc"), LegacyKind::Doc, Converter::BuiltIn).unwrap();
    let renamed = dir.path().join("其实是新版.doc");
    std::fs::copy(&modern.path, &renamed).unwrap();
    let loaded = load_document(&renamed).unwrap();
    assert!(loaded.content.contains("李明华") && loaded.warning.is_none());

    let mut bytes = std::fs::read(fixture("legacy.doc")).unwrap();
    bytes.truncate(bytes.len() / 3);
    for (name, content) in [("damaged.doc", bytes.as_slice()), ("empty.xls", b"".as_slice())] {
        let path = dir.path().join(name);
        std::fs::write(&path, content).unwrap();
        for converter in [Converter::BuiltIn] {
            let kind = LegacyKind::from_ext(&name[name.len() - 3..]).unwrap();
            assert!(convert_with(&path, kind, converter).is_err(), "{name}");
        }
    }
}

#[test]
fn password_protected_doc_is_reported() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("locked.doc");
    std::fs::copy(fixture("legacy.doc"), &path).unwrap();
    let mut file = cfb::open_rw(&path).unwrap();
    {
        use std::io::{Read, Seek, SeekFrom, Write};
        let mut stream = file.open_stream("/WordDocument").unwrap();
        let mut flags = [0u8; 2];
        stream.seek(SeekFrom::Start(0x0A)).unwrap();
        stream.read_exact(&mut flags).unwrap();
        flags[1] |= 0x01;
        stream.seek(SeekFrom::Start(0x0A)).unwrap();
        stream.write_all(&flags).unwrap();
    }
    file.flush().unwrap();
    drop(file);
    assert!(load_document(&path).unwrap_err().contains("打开密码"));
}

#[test]
fn exported_csv_opens_in_excel_without_garbled_text() {
    let dir = tempdir().unwrap();
    let out = dir.path().join("名单.csv");
    export_document(None, "csv", "姓名,手机\n〔人01〕,〔话01〕\n", &|s| s.into(), &out).unwrap();
    assert!(std::fs::read(&out).unwrap().starts_with(&[0xEF, 0xBB, 0xBF]));
    assert_eq!(
        load_document(&out).unwrap().content,
        "姓名,手机\n〔人01〕,〔话01〕\n"
    );
}

#[test]
fn builtin_doc_converter_preserves_table_structure_as_w_tbl() {
    use std::io::Read;
    let file = convert_with(&fixture("legacy.doc"), LegacyKind::Doc, Converter::BuiltIn).unwrap();
    let f = std::fs::File::open(&file.path).unwrap();
    let mut zip = zip::ZipArchive::new(f).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();

    assert!(
        xml.contains("<w:tbl>") && xml.contains("<w:tr>") && xml.contains("<w:tc>"),
        "BuiltIn .doc converter must reconstruct OOXML <w:tbl> instead of flattening tables to tabs: {xml}"
    );
    assert!(xml.contains("张伟") && xml.contains("4850.5 万元"), "table cell values missing: {xml}");
}

/// Builds a minimal valid Word 97-2003 binary (.doc) CFB fixture whose piece table stores `utf16_body`.
fn write_minimal_binary_doc(path: &Path, body_text: &str) {
    use std::io::Write;
    let utf16_units: Vec<u16> = body_text.encode_utf16().collect();
    let char_count = utf16_units.len() as u32;
    let text_offset: u32 = 0x0200;

    let mut main = vec![0u8; text_offset as usize + utf16_units.len() * 2];
    // FIB flags at 0x0A: set 0x0200 so WordBinary reads /1Table
    main[0x0A..0x0C].copy_from_slice(&0x0200u16.to_le_bytes());
    // ccpText at 0x4C
    main[0x4C..0x50].copy_from_slice(&char_count.to_le_bytes());
    // fcClx at 0x01A2, lcbClx at 0x01A6
    let clx_len: u32 = 1 + 4 + (4 * 2 + 8);
    main[0x01A2..0x01A6].copy_from_slice(&0u32.to_le_bytes());
    main[0x01A6..0x01AA].copy_from_slice(&clx_len.to_le_bytes());

    let mut pos = text_offset as usize;
    for u in utf16_units {
        main[pos..pos + 2].copy_from_slice(&u.to_le_bytes());
        pos += 2;
    }

    // /1Table CLX: 0x02 (Pcdt), lcb (u32), PlcPcd: [cp0=0, cp1=char_count], PCD (8 bytes, fc at +2)
    let mut table = Vec::new();
    table.push(0x02);
    table.extend_from_slice(&16u32.to_le_bytes());
    table.extend_from_slice(&0u32.to_le_bytes());
    table.extend_from_slice(&char_count.to_le_bytes());
    table.extend_from_slice(&0u16.to_le_bytes()); // fn/flags
    table.extend_from_slice(&text_offset.to_le_bytes()); // fc (bit 30 = 0 -> UTF-16LE)
    table.extend_from_slice(&0u16.to_le_bytes()); // prm

    let mut comp = cfb::create(path).unwrap();
    {
        let mut s = comp.create_stream("/WordDocument").unwrap();
        s.write_all(&main).unwrap();
    }
    {
        let mut s = comp.create_stream("/1Table").unwrap();
        s.write_all(&table).unwrap();
    }
    comp.flush().unwrap();
}

fn extract_attr_numbers(xml: &str, tag_prefix: &str) -> Vec<u32> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(idx) = rest.find(tag_prefix) {
        let after = &rest[idx + tag_prefix.len()..];
        if let Some(end) = after.find('"') {
            if let Ok(val) = after[..end].parse::<u32>() {
                out.push(val);
            }
            rest = &after[end + 1..];
        } else {
            break;
        }
    }
    out
}

#[test]
fn audit_doc_builtin_table_preserves_ooxml_geometry_weighted_widths_and_empty_cells() {
    use std::io::Read;
    let dir = tempdir().unwrap();
    let doc_path = dir.path().join("audit_workpaper.doc");

    // Reproduces feedback #87 real audit working paper:
    // - Short label col ("项目名称") + long content col ("清河农信社系统2020年至2024年专项审计项目")
    // - Empty trailing cell ("备注" | "") => \x07\x07\x07
    // - Multi-paragraph first cell ("复核意见\r二审确认" | "同意归档")
    // - Second table with an empty middle cell ("A" | "" | "C")
    let body = concat!(
        "审计工作底稿\r",
        "索引号：E-03\t第 1 页（共 2 页）\r",
        "项目名称\u{07}清河农信社系统2020年至2024年专项审计项目\u{07}\u{07}",
        "被审计单位\u{07}明湖农村信用社联合社\u{07}\u{07}",
        "编制人\u{07}张伟明\u{07}\u{07}",
        "备注\u{07}\u{07}\u{07}",
        "复核意见\r二审确认\u{07}同意归档\u{07}\u{07}",
        "附表\r",
        "序号\u{07}空白列\u{07}结论\u{07}\u{07}",
        "1\u{07}\u{07}通过\u{07}\u{07}",
    );
    write_minimal_binary_doc(&doc_path, body);

    let converted = convert_with(&doc_path, LegacyKind::Doc, Converter::BuiltIn).unwrap();
    if let Ok(dump_path) = std::env::var("WR_DUMP_AUDIT_DOCX") {
        let _ = std::fs::copy(&converted.path, &dump_path);
    }
    let mut xml = String::new();
    zip::ZipArchive::new(std::fs::File::open(&converted.path).unwrap())
        .unwrap()
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();

    // 1. Must never emit zero-width auto tables that collapse CJK columns into 1-char vertical strips.
    assert!(
        !xml.contains(r#"<w:tblW w:w="0" w:type="auto"/>"#),
        "BuiltIn table must not use w:tblW=0 auto: {xml}"
    );
    assert!(
        xml.contains(r#"<w:tblW w:w="9026" w:type="dxa"/>"#),
        "BuiltIn table must set full printable A4 width (9026 dxa): {xml}"
    );
    assert!(
        xml.contains(r#"<w:tblLayout w:type="fixed"/>"#),
        "BuiltIn table must set fixed layout so Word/WPS respect tblGrid/tcW: {xml}"
    );
    assert!(
        xml.contains("<w:tblCellMar>") && xml.contains(r#"<w:pgSz w:w="11906" w:h="16838"/>"#),
        "BuiltIn docx must define cell margins and A4 page size: {xml}"
    );

    // 2. First table must remain a single 5-row, 2-column table with weighted column widths.
    let first_tbl_end = xml.find("</w:tbl>").expect("missing first </w:tbl>");
    let first_tbl = &xml[xml.find("<w:tbl>").unwrap()..=first_tbl_end + "</w:tbl>".len() - 1];
    assert_eq!(
        xml.matches("<w:tbl>").count(),
        2,
        "multi-paragraph col-0 must not split the first table into extra tables: {xml}"
    );
    assert_eq!(
        first_tbl.matches("<w:tr>").count(),
        5,
        "empty trailing cell must not create phantom rows or drop rows: {first_tbl}"
    );
    let grid_cols = extract_attr_numbers(first_tbl, r#"<w:gridCol w:w=""#);
    assert_eq!(grid_cols.len(), 2, "first table must have 2 gridCol entries: {first_tbl}");
    assert_eq!(grid_cols.iter().sum::<u32>(), 9026, "gridCol widths must sum to 9026 dxa: {grid_cols:?}");
    assert!(grid_cols[0] >= 1200 && grid_cols[1] >= 1200, "no column may collapse below 1200 dxa: {grid_cols:?}");
    assert!(
        grid_cols[1] > grid_cols[0] + 1500,
        "long content column must get significantly wider allocation than short label column: {grid_cols:?}"
    );

    let tc_widths = extract_attr_numbers(first_tbl, r#"<w:tcW w:w=""#);
    assert_eq!(tc_widths.len(), 10, "every cell (5x2) must carry explicit <w:tcW>: {first_tbl}");
    assert!(tc_widths.iter().all(|&w| w >= 1200), "no cell width may collapse: {tc_widths:?}");

    // 3. Second table with middle empty cell ("1" | "" | "通过") must keep 2 rows x 3 cols.
    let second_tbl_start = xml[first_tbl_end + 8..].find("<w:tbl>").unwrap() + first_tbl_end + 8;
    let second_tbl = &xml[second_tbl_start..];
    assert_eq!(
        second_tbl.matches("<w:tr>").count(),
        2,
        "middle empty cell must not prematurely break row: {second_tbl}"
    );
    let second_grid = extract_attr_numbers(second_tbl, r#"<w:gridCol w:w=""#);
    assert_eq!(second_grid.len(), 3, "second table must preserve 3 columns: {second_tbl}");
    assert_eq!(second_grid.iter().sum::<u32>(), 9026);
    assert!(second_grid.iter().all(|&w| w >= 1200));

    // 4. End-to-end redact -> restore roundtrip preserves table geometry and restores text 100%.
    let redacted_out = dir.path().join("audit_redacted.docx");
    let restored_out = dir.path().join("audit_restored.docx");
    let redact_fn = |s: &str| {
        s.replace("明湖农村信用社联合社", "〔企01〕联合社")
            .replace("张伟明", "〔人01〕")
    };
    let restore_fn = |s: &str| {
        s.replace("〔企01〕联合社", "明湖农村信用社联合社")
            .replace("〔人01〕", "张伟明")
    };
    export_document(Some(&converted.path), "docx", "", &redact_fn, &redacted_out).unwrap();
    export_document(Some(&redacted_out), "docx", "", &restore_fn, &restored_out).unwrap();

    let mut restored_xml = String::new();
    zip::ZipArchive::new(std::fs::File::open(&restored_out).unwrap())
        .unwrap()
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut restored_xml)
        .unwrap();
    assert!(restored_xml.contains(r#"<w:tblW w:w="9026" w:type="dxa"/>"#));
    assert_eq!(extract_attr_numbers(&restored_xml, r#"<w:gridCol w:w=""#).len(), 5);
    assert_eq!(read_docx_text(&restored_out).unwrap(), read_docx_text(&converted.path).unwrap());
}

#[test]
fn windows_com_script_avoids_readonly_pid_and_covers_all_office_kinds() {
    use wuming_redaction_lib::formats::legacy::{build_windows_com_script, windows_com_prog_ids};

    let legacy_src = include_str!("../src/formats/legacy.rs");
    assert!(
        !legacy_src.contains("foreach($pid "),
        "PowerShell $pid is a read-only automatic variable ($PID); assigning to it crashes Windows COM 100% of the time"
    );

    let forbidden_assigns = [
        "foreach($pid ",
        "foreach ($pid ",
        "$pid=",
        "$pid =",
        "foreach($host ",
        "$host=",
        "$null=",
        "$true=",
        "$false=",
        "$args=",
        "$input=",
    ];

    for kind in [LegacyKind::Doc, LegacyKind::Xls, LegacyKind::Ppt] {
        for wps in [false, true] {
            let prog_ids = windows_com_prog_ids(kind, wps);
            assert!(!prog_ids.is_empty(), "{kind:?} wps={wps} must have ProgIDs");
            let script = build_windows_com_script(kind, prog_ids);
            let lower = script.to_ascii_lowercase();
            for bad in forbidden_assigns {
                assert!(
                    !lower.contains(bad),
                    "COM script for {kind:?} (wps={wps}) must not assign read-only PS var ({bad}): {script}"
                );
            }
            assert!(script.contains("foreach($progId in @("), "must iterate with safe $progId: {script}");
            assert!(script.contains("ReleaseComObject"), "must release COM objects: {script}");
            assert!(script.contains("Test-Path -LiteralPath $outPath"), "must verify output file exists: {script}");
            assert!(script.contains("SaveAs"), "must invoke SaveAs: {script}");
            assert!(script.contains("[ref]$outPath"), "must keep [ref] fallback for COM interop: {script}");
        }
    }

    assert_eq!(windows_com_prog_ids(LegacyKind::Doc, false), &["Word.Application"]);
    assert_eq!(windows_com_prog_ids(LegacyKind::Doc, true), &["Kwps.Application", "WPS.Application"]);
    assert_eq!(windows_com_prog_ids(LegacyKind::Xls, false), &["Excel.Application"]);
    assert_eq!(windows_com_prog_ids(LegacyKind::Xls, true), &["Ket.Application", "ET.Application"]);
    assert_eq!(windows_com_prog_ids(LegacyKind::Ppt, false), &["PowerPoint.Application"]);
    assert_eq!(windows_com_prog_ids(LegacyKind::Ppt, true), &["Kwpp.Application", "WPP.Application"]);
}
