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

/// Helper to build a real Word 97-2003 binary (.doc) CFB fixture containing authentic
/// `PlcfBtePapx` (512-byte `PapxFkp` pages with `sprmPFInTable`, `sprmPFTtp`, `sprmTDefTable`,
/// `sprmPJc80`), `PlcfBteChpx` (`ChpxFkp` with `sprmCFBold`, `sprmCHps`), and `PlcfHdd`
/// (header & footer stories).
struct FkpParaSpec {
    text: String,
    in_table: bool,
    is_ttp: bool,
    jc: Option<u8>, // 0=left, 1=center, 2=right, 3=both
    bold: bool,
    half_points: Option<u16>,
    /// Row column boundaries (dxaCenter[0..=itcMac]) when `is_ttp` is true.
    tdef_dxa_centers: Option<Vec<i16>>,
}

fn encode_papx_grpprl(spec: &FkpParaSpec) -> Vec<u8> {
    let mut g = Vec::new();
    if spec.in_table {
        // sprmPFInTable (0x2416): 1 byte
        g.extend_from_slice(&0x2416u16.to_le_bytes());
        g.push(1);
        // sprmPItap (0x6649): 4 bytes
        g.extend_from_slice(&0x6649u16.to_le_bytes());
        g.extend_from_slice(&1u32.to_le_bytes());
    }
    if spec.is_ttp {
        // sprmPFTtp (0x2417): 1 byte
        g.extend_from_slice(&0x2417u16.to_le_bytes());
        g.push(1);
    }
    if let Some(jc) = spec.jc {
        // sprmPJc80 (0x2403): 1 byte
        g.extend_from_slice(&0x2403u16.to_le_bytes());
        g.push(jc);
    }
    if let Some(ref centers) = spec.tdef_dxa_centers {
        let itc_mac = centers.len().saturating_sub(1);
        let mut operand = Vec::new();
        operand.push(itc_mac as u8);
        for &x in centers {
            operand.extend_from_slice(&x.to_le_bytes());
        }
        // Minimal 20-byte TC80 per cell (all zeroes = normal unmerged cell)
        operand.extend(std::iter::repeat(0u8).take(itc_mac * 20));
        // sprmTDefTable (0xD608): 2-byte size where cb = operand.len() + 1
        let cb = (operand.len() + 1) as u16;
        g.extend_from_slice(&0xD608u16.to_le_bytes());
        g.extend_from_slice(&cb.to_le_bytes());
        g.extend_from_slice(&operand);
    }
    g
}

fn encode_chpx_grpprl(spec: &FkpParaSpec) -> Vec<u8> {
    let mut g = Vec::new();
    if spec.bold {
        g.extend_from_slice(&0x0835u16.to_le_bytes());
        g.push(1);
    }
    if let Some(hps) = spec.half_points {
        g.extend_from_slice(&0x4A43u16.to_le_bytes());
        g.extend_from_slice(&hps.to_le_bytes());
    }
    g
}

fn build_papx_fkps(
    entries: &[(u32, u32, Vec<u8>)],
    start_pn: u32,
) -> (Vec<u8>, Vec<u32>, Vec<u32>) {
    let mut pages = Vec::new();
    let mut afcs = Vec::new();
    let mut pns = Vec::new();
    let mut idx = 0usize;
    let mut pn = start_pn;

    while idx < entries.len() {
        let mut fkp = [0u8; 512];
        let mut page_items: Vec<(u32, u32, &[u8])> = Vec::new();
        let mut data_cursor = 511usize; // byte 511 is cpara

        while idx < entries.len() {
            let (fc_s, fc_e, ref grpprl) = entries[idx];
            // PAPX in FKP: if !grpprl.is_empty(), cb (1B) + istd (2B) + grpprl, padded to even
            let papx_bytes = if grpprl.is_empty() {
                Vec::new()
            } else {
                let mut payload = Vec::new();
                payload.extend_from_slice(&0u16.to_le_bytes()); // istd = 0
                payload.extend_from_slice(grpprl);
                let mut record = Vec::new();
                if payload.len() + 1 <= 255 * 2 {
                    let cb_words = (payload.len() + 1).div_ceil(2);
                    record.push(cb_words as u8);
                    record.extend_from_slice(&payload);
                    while record.len() < cb_words * 2 {
                        record.push(0);
                    }
                }
                if record.len() % 2 == 1 {
                    record.push(0);
                }
                record
            };
            let next_count = page_items.len() + 1;
            let header_need = (next_count + 1) * 4 + next_count * 13;
            let need_cursor = data_cursor.saturating_sub(papx_bytes.len()) & !1usize;
            if !page_items.is_empty() && need_cursor < header_need {
                break;
            }
            page_items.push((fc_s, fc_e, grpprl.as_slice()));
            if !papx_bytes.is_empty() {
                data_cursor = need_cursor;
            }
            idx += 1;
        }

        // Now materialize the page
        let cpara = page_items.len();
        fkp[511] = cpara as u8;
        let bx_base = (cpara + 1) * 4;
        let mut cur = 510usize;
        for (i, (fc_s, _fc_e, grpprl)) in page_items.iter().enumerate() {
            fkp[i * 4..i * 4 + 4].copy_from_slice(&fc_s.to_le_bytes());
            if !grpprl.is_empty() {
                let mut payload = Vec::new();
                payload.extend_from_slice(&0u16.to_le_bytes());
                payload.extend_from_slice(grpprl);
                let cb_words = (payload.len() + 1).div_ceil(2);
                let mut record = Vec::with_capacity(cb_words * 2);
                record.push(cb_words as u8);
                record.extend_from_slice(&payload);
                while record.len() < cb_words * 2 {
                    record.push(0);
                }
                cur = (cur - record.len()) & !1usize;
                fkp[cur..cur + record.len()].copy_from_slice(&record);
                fkp[bx_base + i * 13] = (cur / 2) as u8;
            }
        }
        let last_end = page_items.last().unwrap().1;
        fkp[cpara * 4..cpara * 4 + 4].copy_from_slice(&last_end.to_le_bytes());

        if afcs.is_empty() {
            afcs.push(page_items[0].0);
        }
        afcs.push(last_end);
        pns.push(pn);
        pages.extend_from_slice(&fkp);
        pn += 1;
    }
    (pages, afcs, pns)
}

fn build_chpx_fkps(
    entries: &[(u32, u32, Vec<u8>)],
    start_pn: u32,
) -> (Vec<u8>, Vec<u32>, Vec<u32>) {
    let mut fkp = [0u8; 512];
    let crun = entries.len();
    assert!(crun > 0 && crun < 60);
    fkp[511] = crun as u8;
    let rgb_base = (crun + 1) * 4;
    let mut cur = 510usize;
    for (i, (fc_s, _fc_e, grpprl)) in entries.iter().enumerate() {
        fkp[i * 4..i * 4 + 4].copy_from_slice(&fc_s.to_le_bytes());
        if !grpprl.is_empty() {
            let mut rec = Vec::with_capacity(1 + grpprl.len());
            rec.push(grpprl.len() as u8);
            rec.extend_from_slice(grpprl);
            if rec.len() % 2 == 1 {
                rec.push(0);
            }
            cur = (cur - rec.len()) & !1usize;
            fkp[cur..cur + rec.len()].copy_from_slice(&rec);
            fkp[rgb_base + i] = (cur / 2) as u8;
        }
    }
    let last_end = entries.last().unwrap().1;
    fkp[crun * 4..crun * 4 + 4].copy_from_slice(&last_end.to_le_bytes());
    (fkp.to_vec(), vec![entries[0].0, last_end], vec![start_pn])
}

fn write_fkp_binary_doc(
    path: &Path,
    body_paras: &[FkpParaSpec],
    odd_header: Option<&str>,
    odd_footer: Option<&str>,
) {
    write_fkp_binary_doc_with_sections(path, body_paras, odd_header, odd_footer, &[]);
}

/// `sections`: (end CP, raw `Sepx` bytes including the leading size). Empty means no `PlcfSed`.
fn write_fkp_binary_doc_with_sections(
    path: &Path,
    body_paras: &[FkpParaSpec],
    odd_header: Option<&str>,
    odd_footer: Option<&str>,
    sections: &[(u32, Vec<u8>)],
) {
    use std::io::Write;
    let text_offset: u32 = 0x0800; // aligned to 512B boundary (page 4)

    let mut all_utf16: Vec<u16> = Vec::new();
    let mut papx_entries: Vec<(u32, u32, Vec<u8>)> = Vec::new();
    let mut chpx_entries: Vec<(u32, u32, Vec<u8>)> = Vec::new();

    for spec in body_paras {
        let start_fc = text_offset + (all_utf16.len() as u32) * 2;
        all_utf16.extend(spec.text.encode_utf16());
        let end_fc = text_offset + (all_utf16.len() as u32) * 2;
        papx_entries.push((start_fc, end_fc, encode_papx_grpprl(spec)));
        let chpx = encode_chpx_grpprl(spec);
        if !chpx.is_empty() || chpx_entries.is_empty() {
            chpx_entries.push((start_fc, end_fc, chpx));
        }
    }
    let ccp_text = all_utf16.len() as u32;

    // Header/Footer document (`ccpHdd`) + `PlcfHdd` (12 stories -> 13 CP entries)
    let mut hdd_cps = Vec::new();
    let hdd_start_cp = all_utf16.len();
    for story_idx in 0..12 {
        hdd_cps.push((all_utf16.len() - hdd_start_cp) as u32);
        let story_text = match story_idx {
            7 => odd_header.map(|h| format!("{h}\r")).unwrap_or_default(),
            10 => odd_footer.map(|f| format!("{f}\r")).unwrap_or_default(),
            _ => String::new(),
        };
        if !story_text.is_empty() {
            all_utf16.extend(story_text.encode_utf16());
        }
    }
    // Trailing terminating paragraph mark for header subdocument
    if all_utf16.len() > hdd_start_cp {
        all_utf16.push('\r' as u16);
    }
    hdd_cps.push((all_utf16.len() - hdd_start_cp) as u32);
    let ccp_hdd = (all_utf16.len() - hdd_start_cp) as u32;
    let total_chars = all_utf16.len() as u32;

    // Place text at 0x0800, then pad to next 512B page for FKPs
    let text_bytes_len = all_utf16.len() * 2;
    let fkp_start = (text_offset as usize + text_bytes_len).div_ceil(512) * 512;
    let start_pn = (fkp_start / 512) as u32;

    let (papx_pages, papx_afcs, papx_pns) = build_papx_fkps(&papx_entries, start_pn);
    let chpx_start_pn = start_pn + papx_pns.len() as u32;
    let (chpx_pages, chpx_afcs, chpx_pns) = build_chpx_fkps(&chpx_entries, chpx_start_pn);

    let mut main = vec![0u8; fkp_start + papx_pages.len() + chpx_pages.len()];
    main[0x00..0x02].copy_from_slice(&0xA5ECu16.to_le_bytes()); // wIdent
    main[0x02..0x04].copy_from_slice(&0x00C1u16.to_le_bytes()); // nFib (Word 97)
    main[0x0A..0x0C].copy_from_slice(&0x0200u16.to_le_bytes()); // fWhichTblStm = /1Table
    main[0x4C..0x50].copy_from_slice(&ccp_text.to_le_bytes());
    main[0x54..0x58].copy_from_slice(&ccp_hdd.to_le_bytes());

    // Write UTF-16LE text
    let mut pos = text_offset as usize;
    for u in &all_utf16 {
        main[pos..pos + 2].copy_from_slice(&u.to_le_bytes());
        pos += 2;
    }
    main[fkp_start..fkp_start + papx_pages.len()].copy_from_slice(&papx_pages);
    main[fkp_start + papx_pages.len()..fkp_start + papx_pages.len() + chpx_pages.len()]
        .copy_from_slice(&chpx_pages);

    // Build /1Table: CLX + PlcfBtePapx + PlcfBteChpx + PlcfHdd
    let mut table = Vec::new();
    let fc_clx = table.len() as u32;
    table.push(0x02);
    table.extend_from_slice(&16u32.to_le_bytes());
    table.extend_from_slice(&0u32.to_le_bytes());
    table.extend_from_slice(&total_chars.to_le_bytes());
    table.extend_from_slice(&0u16.to_le_bytes());
    table.extend_from_slice(&text_offset.to_le_bytes());
    table.extend_from_slice(&0u16.to_le_bytes());
    let lcb_clx = table.len() as u32 - fc_clx;

    let fc_papx = table.len() as u32;
    for fc in &papx_afcs {
        table.extend_from_slice(&fc.to_le_bytes());
    }
    for pn in &papx_pns {
        table.extend_from_slice(&pn.to_le_bytes());
    }
    let lcb_papx = table.len() as u32 - fc_papx;

    let fc_chpx = table.len() as u32;
    for fc in &chpx_afcs {
        table.extend_from_slice(&fc.to_le_bytes());
    }
    for pn in &chpx_pns {
        table.extend_from_slice(&pn.to_le_bytes());
    }
    let lcb_chpx = table.len() as u32 - fc_chpx;

    let fc_hdd = table.len() as u32;
    for cp in &hdd_cps {
        table.extend_from_slice(&cp.to_le_bytes());
    }
    let lcb_hdd = if ccp_hdd > 0 { table.len() as u32 - fc_hdd } else { 0 };

    if !sections.is_empty() {
        let fc_sed = table.len() as u32;
        table.extend_from_slice(&0u32.to_le_bytes());
        for (end_cp, _) in sections {
            table.extend_from_slice(&end_cp.to_le_bytes());
        }
        for (_, sepx) in sections {
            table.extend_from_slice(&0u16.to_le_bytes());
            table.extend_from_slice(&(main.len() as u32).to_le_bytes());
            table.extend_from_slice(&[0u8; 6]);
            main.extend_from_slice(sepx);
        }
        let lcb_sed = table.len() as u32 - fc_sed;
        main[0x00CA..0x00CE].copy_from_slice(&fc_sed.to_le_bytes());
        main[0x00CE..0x00D2].copy_from_slice(&lcb_sed.to_le_bytes());
    }

    main[0x00F2..0x00F6].copy_from_slice(&fc_hdd.to_le_bytes());
    main[0x00F6..0x00FA].copy_from_slice(&lcb_hdd.to_le_bytes());
    main[0x00FA..0x00FE].copy_from_slice(&fc_chpx.to_le_bytes());
    main[0x00FE..0x0102].copy_from_slice(&lcb_chpx.to_le_bytes());
    main[0x0102..0x0106].copy_from_slice(&fc_papx.to_le_bytes());
    main[0x0106..0x010A].copy_from_slice(&lcb_papx.to_le_bytes());
    main[0x01A2..0x01A6].copy_from_slice(&fc_clx.to_le_bytes());
    main[0x01A6..0x01AA].copy_from_slice(&lcb_clx.to_le_bytes());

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

#[test]
fn audit_working_paper_fkp_binary_doc_reconstructs_merged_grid_styles_and_footer() {
    use std::io::Read;
    let dir = tempdir().unwrap();
    let doc_path = dir.path().join("audit_working_paper_fb89.doc");

    let p = |text: &str, in_table: bool, is_ttp: bool, jc: Option<u8>, bold: bool, hps: Option<u16>, tdef: Option<Vec<i16>>| FkpParaSpec {
        text: text.to_string(),
        in_table,
        is_ttp,
        jc,
        bold,
        half_points: hps,
        tdef_dxa_centers: tdef,
    };

    let mut specs = vec![
        // Centered bold 18pt title
        p("审计工作底稿\r", false, false, Some(1), true, Some(36), None),
        p("索引号：E-03\t第1页（共2页）\r", false, false, None, false, None, None),
        // Row 1: 2 cols [0, 1800, 9026]
        p("项目名称\u{07}", true, false, Some(1), false, None, None),
        p("清河县不良贷款及其他有关情况专项审计调查\u{07}", true, false, None, false, None, None),
        p("\u{07}", true, true, None, false, None, Some(vec![0, 1800, 9026])),
        // Row 2: 2 cols [0, 1800, 9026], col 0 has two lines
        p("审计（调查）\r", true, false, Some(1), false, None, None),
        p("事项\u{07}", true, false, Some(1), false, None, None),
        p("不良贷款的形成、处置及监管方面-张伟明户 171万元不良贷款核销审计\u{07}", true, false, None, false, None, None),
        p("\u{07}", true, true, None, false, None, Some(vec![0, 1800, 9026])),
        // Row 3: 4 cols [0, 1800, 5400, 6900, 9026], col 0 has 2 paras, col 1 is EMPTY
        p("审计人员\r", true, false, Some(1), false, None, None),
        p("（签字）\u{07}", true, false, Some(1), false, None, None),
        p("\u{07}", true, false, None, false, None, None),
        p("编制日期\u{07}", true, false, Some(1), false, None, None),
        p("2023年6月  日\u{07}", true, false, None, false, None, None),
        p("\u{07}", true, true, None, false, None, Some(vec![0, 1800, 5400, 6900, 9026])),
        // Row 4: 1 merged col [0, 9026] with 2 paragraphs
        p("审计过程:\r", true, false, None, false, None, None),
        p("审计组通过查阅被审计单位提供的呆账核销申报材料，核实呆账核销的真实性、合法性、合规性。\u{07}", true, false, None, false, None, None),
        p("\u{07}", true, true, None, false, None, Some(vec![0, 9026])),
        // Row 5: 1 merged col [0, 9026] with 25+ paragraphs (exact fb89 reproducer!)
        p("审计认定的事实摘要及审计结论:\r", true, false, None, false, None, None),
    ];
    for idx in 1..=24 {
        specs.push(p(
            &format!("{idx}. 审计核查明湖省农村信用社贷款档案问题说明段落（第 {idx} 项）。\r"),
            true,
            false,
            None,
            false,
            None,
            None,
        ));
    }
    specs.push(p("具体事实详见《审计取证单》及附件。\u{07}", true, false, None, false, None, None));
    specs.push(p("\u{07}", true, true, None, false, None, Some(vec![0, 9026])));

    // Row 6: 1 merged col [0, 9026] with heading, body, and trailing blank line
    specs.push(p("审核意见:\r", true, false, None, false, None, None));
    specs.push(p("事实正确，数据准确，引用法规恰当，予以认可。\r", true, false, None, false, None, None));
    specs.push(p("\u{07}", true, false, None, false, None, None));
    specs.push(p("\u{07}", true, true, None, false, None, Some(vec![0, 9026])));

    // Row 7: 4 cols [0, 1800, 5400, 6900, 9026]
    specs.push(p("审核人员（签字）\u{07}", true, false, Some(1), false, None, None));
    specs.push(p("\u{07}", true, false, None, false, None, None));
    specs.push(p("审核日期\u{07}", true, false, Some(1), false, None, None));
    specs.push(p("2023年6月  日\u{07}", true, false, None, false, None, None));
    specs.push(p("\u{07}", true, true, None, false, None, Some(vec![0, 1800, 5400, 6900, 9026])));

    // Below table
    specs.push(p("附件：    页\r", false, false, Some(2), false, None, None));
    specs.push(p("说明：审核人员提出2、3项审核意见的，审计人员应当将落实情况和结果作出书面说明。\r", false, false, None, false, None, None));

    write_fkp_binary_doc(
        &doc_path,
        &specs,
        Some("内部底稿 联系人张伟明"),
        Some("1"),
    );

    let converted = convert_with(&doc_path, LegacyKind::Doc, Converter::BuiltIn).unwrap();
    if let Ok(dump_path) = std::env::var("WR_DUMP_FB89_DOCX") {
        let _ = std::fs::copy(&converted.path, &dump_path);
    }

    let mut archive = zip::ZipArchive::new(std::fs::File::open(&converted.path).unwrap()).unwrap();
    let mut doc_xml = String::new();
    archive.by_name("word/document.xml").unwrap().read_to_string(&mut doc_xml).unwrap();

    // 1. Single unified 7-row table with 4-column grid (no broken tables, no phantom rows!)
    assert_eq!(doc_xml.matches("<w:tbl>").count(), 1, "Must remain 1 unified table, got broken tables: {doc_xml}");
    assert_eq!(doc_xml.matches("<w:tr>").count(), 7, "Must have exactly 7 rows (no split Row 3, no phantom Row 6): {doc_xml}");

    let grid_cols = extract_attr_numbers(&doc_xml, r#"<w:gridCol w:w=""#);
    assert_eq!(grid_cols, vec![1800, 3600, 1500, 2126], "Unified 4-col grid must match dxaCenter intervals: {grid_cols:?}");

    // 2. Horizontal merged cells via <w:gridSpan>
    assert_eq!(doc_xml.matches(r#"<w:gridSpan w:val="3"/>"#).count(), 2, "Rows 1 & 2 must span 3 grid columns: {doc_xml}");
    assert_eq!(doc_xml.matches(r#"<w:gridSpan w:val="4"/>"#).count(), 3, "Rows 4, 5, 6 must span all 4 grid columns: {doc_xml}");

    // 3. All 25+ paragraphs of Row 5 must remain inside the table cell (never kicked out!)
    let tbl_start = doc_xml.find("<w:tbl>").unwrap();
    let tbl_end = doc_xml.find("</w:tbl>").unwrap();
    let tbl_xml = &doc_xml[tbl_start..tbl_end];
    assert!(tbl_xml.contains("审计过程:"), "Row 4 heading must stay inside table");
    assert!(tbl_xml.contains("审计认定的事实摘要及审计结论:"), "Row 5 heading must stay inside table");
    assert!(tbl_xml.contains("第 12 项"), "Row 5 middle paragraph must stay inside table");
    assert!(tbl_xml.contains("具体事实详见《审计取证单》及附件。"), "Row 5 tail must stay inside same table");
    assert!(tbl_xml.contains("审核意见:"), "Row 6 heading must stay inside table");
    assert!(tbl_xml.contains("审计人员"), "Row 3 col 0 first paragraph must stay inside table");

    // 4. Paragraph alignment & run styles (title centered + bold + 18pt; 附件 right-aligned)
    assert!(doc_xml.contains(r#"<w:jc w:val="center"/>"#), "Centered title/headers must emit w:jc=center: {doc_xml}");
    assert!(doc_xml.contains("<w:b/>"), "Bold title must emit <w:b/>: {doc_xml}");
    assert!(doc_xml.contains(r#"<w:sz w:val="36"/>"#), "18pt title must emit <w:sz w:val=\"36\"/>: {doc_xml}");
    assert!(doc_xml.contains(r#"<w:jc w:val="right"/>"#), "Right-aligned 附件 must emit w:jc=right: {doc_xml}");

    // 5. Header & Footer separated into word/header1.xml & word/footer1.xml (footer "1" must NOT pollute body!)
    let mut header_xml = String::new();
    archive.by_name("word/header1.xml").expect("word/header1.xml must exist").read_to_string(&mut header_xml).unwrap();
    assert!(header_xml.contains("内部底稿 联系人张伟明"), "header1.xml must carry header text: {header_xml}");

    let mut footer_xml = String::new();
    archive.by_name("word/footer1.xml").expect("word/footer1.xml must exist").read_to_string(&mut footer_xml).unwrap();
    assert!(footer_xml.contains(">1<"), "footer1.xml must carry page number 1: {footer_xml}");
    assert!(!doc_xml[tbl_end..].contains(">1<"), "Body tail must NOT contain stray footer page number 1");

    // 6. Redact -> Restore roundtrip preserves 100% of text (including header!) and merged grid XML
    let redacted_out = dir.path().join("fb89_redacted.docx");
    let restored_out = dir.path().join("fb89_restored.docx");
    let redact_fn = |s: &str| {
        s.replace("清河县", "溪南县")
            .replace("张伟明", "唐叙白")
            .replace("明湖省农村信用社", "菊坞省农村信用社")
    };
    let restore_fn = |s: &str| {
        s.replace("溪南县", "清河县")
            .replace("唐叙白", "张伟明")
            .replace("菊坞省农村信用社", "明湖省农村信用社")
    };
    export_document(Some(&converted.path), "docx", "", &redact_fn, &redacted_out).unwrap();
    let redacted_text = read_docx_text(&redacted_out).unwrap();
    assert!(redacted_text.contains("唐叙白") && !redacted_text.contains("张伟明"), "Header & body sensitive terms must both be redacted");
    export_document(Some(&redacted_out), "docx", "", &restore_fn, &restored_out).unwrap();
    assert_eq!(read_docx_text(&restored_out).unwrap(), read_docx_text(&converted.path).unwrap());

    if let Ok(dump_redacted) = std::env::var("WR_DUMP_FB89_REDACTED_DOCX") {
        let _ = std::fs::copy(&redacted_out, &dump_redacted);
    }
}

#[test]
fn pseudo_doc_rtf_and_html_return_clear_actionable_error_on_builtin() {
    let dir = tempdir().unwrap();
    let cases = [
        ("oa_export_rtf.doc", r"{\rtf1\ansi\deff0 审计报告}", "RTF"),
        ("oa_export_html.doc", "<!DOCTYPE html><html><body><table><tr><td>审计</td></tr></table></body></html>", "HTML"),
        ("oa_export_mhtml.doc", "MIME-Version: 1.0\r\nContent-Type: multipart/related\r\n", "HTML"),
        ("oa_export_xml.doc", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><?mso-application progid=\"Word.Document\"?><w:wordDocument/>", "Word 2003 XML"),
    ];
    for (filename, content, expected_hint) in cases {
        let p = dir.path().join(filename);
        std::fs::write(&p, content).unwrap();
        let err = convert_with(&p, LegacyKind::Doc, Converter::BuiltIn).unwrap_err();
        assert!(
            err.contains(expected_hint) && err.contains(".docx"),
            "Expected clear actionable error mentioning {expected_hint} and .docx for {filename}, got: {err}"
        );
    }
}

#[test]
fn windows_com_hardening_covers_open_fallbacks_utf8_single_instance_and_wow64() {
    use wuming_redaction_lib::formats::legacy::{
        build_windows_com_script, classify_com_error, encode_powershell_utf16le_base64,
        should_retry_wow64_powershell, windows_com_prog_ids,
    };

    for kind in [LegacyKind::Doc, LegacyKind::Xls, LegacyKind::Ppt] {
        let script = build_windows_com_script(kind, windows_com_prog_ids(kind, true));
        // UTF-8 output encoding to prevent Chinese Windows GBK mojibake in stderr
        assert!(
            script.contains("OutputEncoding") && script.contains("UTF8"),
            "COM script must force UTF-8 console encoding: {script}"
        );
        // Single-instance guard: must inspect existing open count before calling Quit
        assert!(
            script.contains("$hadOpen"),
            "COM script must guard against quitting a shared user WPS/Office instance: {script}"
        );
        // Structured exit codes for open/save failures
        assert!(script.contains("exit 4"), "COM script must emit structured exit 4 on Open failure: {script}");
        assert!(script.contains("exit 5"), "COM script must emit structured exit 5 on Save failure: {script}");
    }

    // Doc Open must have multi-signature fallback (5-arg -> 3-arg -> 1-arg)
    let doc_script = build_windows_com_script(LegacyKind::Doc, windows_com_prog_ids(LegacyKind::Doc, true));
    assert!(
        doc_script.contains("Documents.Open($inPath, $false, $true)") && doc_script.contains("Documents.Open($inPath)"),
        "Doc COM script must fall back from 5-arg Open to 3-arg and 1-arg Open: {doc_script}"
    );

    // UTF-16LE Base64 encoder for PowerShell -EncodedCommand
    let b64 = encode_powershell_utf16le_base64("exit 0");
    assert!(!b64.is_empty() && b64 == "ZQB4AGkAdAAgADAA");

    // WOW64 32-bit PowerShell retry detection
    assert!(should_retry_wow64_powershell(Some(2), ""));
    assert!(should_retry_wow64_powershell(Some(1), "0x80040154 REGDB_E_CLASSNOTREG"));
    assert!(should_retry_wow64_powershell(Some(1), "0x80029C4A TYPE_E_CANTLOADLIBRARY"));
    assert!(!should_retry_wow64_powershell(Some(5), "disk full"));

    // Structured error classifier
    assert_eq!(classify_com_error(Some(2), ""), "COM_NOT_REGISTERED");
    assert_eq!(classify_com_error(Some(4), ""), "COM_OPEN_FAILED");
    assert_eq!(classify_com_error(Some(5), ""), "COM_SAVE_FAILED");
    assert_eq!(classify_com_error(Some(3), ""), "COM_EMPTY_OUTPUT");
}

#[test]
fn load_document_exposes_sanitized_conversion_diagnostics_and_handles_huge_papx() {
    use std::io::{Read, Write};
    let dir = tempdir().unwrap();

    // 1. Verify LoadedFile.conversion_diag on real legacy.doc fixture (zero filename/path/content leak)
    let named = dir.path().join("机密审计底稿_张伟明.doc");
    std::fs::copy(fixture("legacy.doc"), &named).unwrap();
    let loaded = load_document(&named).unwrap();
    let diag = loaded
        .conversion_diag
        .as_ref()
        .expect("legacy .doc must populate conversion_diag");
    assert_eq!(diag.source_ext, "doc");
    assert_eq!(diag.target_ext, "docx");
    assert!(!diag.attempts.is_empty(), "conversion_diag must record engine probe attempts");
    let diag_json = serde_json::to_string(diag).unwrap();
    assert!(
        !diag_json.contains("机密审计底稿")
            && !diag_json.contains("张伟明")
            && !diag_json.contains("李明华"),
        "conversion_diag must never contain filenames, paths, or document text: {diag_json}"
    );

    // 2. Verify sprmPHugePapx (0x6646) overflow into /Data stream for complex tables
    let huge_path = dir.path().join("huge_papx.doc");
    let body = "列A\u{07}列B\u{07}\u{07}大合并正文\r第二段\u{07}\u{07}";
    let utf16: Vec<u16> = body.encode_utf16().collect();
    let text_offset: u32 = 0x0800;
    let ccp_text = utf16.len() as u32;

    // Build /Data stream with two overflow TAPX records (row 1: 2 cols [0, 3000, 9026]; row 2: 1 merged col [0, 9026])
    let mut data_stream = Vec::new();
    let mut push_data_tdef = |centers: &[i16]| -> u32 {
        let off = data_stream.len() as u32;
        let mut grp = Vec::new();
        let itc = centers.len() - 1;
        let mut op = vec![itc as u8];
        for &x in centers {
            op.extend_from_slice(&x.to_le_bytes());
        }
        op.extend(std::iter::repeat(0u8).take(itc * 20));
        grp.extend_from_slice(&0xD608u16.to_le_bytes());
        grp.extend_from_slice(&((op.len() + 1) as u16).to_le_bytes());
        grp.extend_from_slice(&op);
        data_stream.extend_from_slice(&(grp.len() as u16).to_le_bytes());
        data_stream.extend_from_slice(&grp);
        off
    };
    let off_row1 = push_data_tdef(&[0, 3000, 9026]);
    let off_row2 = push_data_tdef(&[0, 9026]);

    // Paragraph byte offsets in UTF-16LE
    let mut papx_entries = Vec::new();
    let mut cur_cp = 0usize;
    let para_specs: Vec<(usize, bool, Option<u32>)> = vec![
        ("列A\u{07}".encode_utf16().count(), false, None),
        ("列B\u{07}".encode_utf16().count(), false, None),
        ("\u{07}".encode_utf16().count(), true, Some(off_row1)),
        ("大合并正文\r".encode_utf16().count(), false, None),
        ("第二段\u{07}".encode_utf16().count(), false, None),
        ("\u{07}".encode_utf16().count(), true, Some(off_row2)),
    ];
    for (len, is_ttp, huge_off) in para_specs {
        let fc_s = text_offset + (cur_cp * 2) as u32;
        cur_cp += len;
        let fc_e = text_offset + (cur_cp * 2) as u32;
        let mut g = Vec::new();
        g.extend_from_slice(&0x2416u16.to_le_bytes());
        g.push(1);
        if is_ttp {
            g.extend_from_slice(&0x2417u16.to_le_bytes());
            g.push(1);
        }
        if let Some(off) = huge_off {
            g.extend_from_slice(&0x6646u16.to_le_bytes());
            g.extend_from_slice(&off.to_le_bytes());
        }
        papx_entries.push((fc_s, fc_e, g));
    }

    let fkp_start = (text_offset as usize + utf16.len() * 2).div_ceil(512) * 512;
    let (papx_pages, papx_afcs, papx_pns) = build_papx_fkps(&papx_entries, (fkp_start / 512) as u32);
    let mut main = vec![0u8; fkp_start + papx_pages.len()];
    main[0x0A..0x0C].copy_from_slice(&0x0200u16.to_le_bytes());
    main[0x4C..0x50].copy_from_slice(&ccp_text.to_le_bytes());
    let mut pos = text_offset as usize;
    for u in &utf16 {
        main[pos..pos + 2].copy_from_slice(&u.to_le_bytes());
        pos += 2;
    }
    main[fkp_start..fkp_start + papx_pages.len()].copy_from_slice(&papx_pages);

    let mut table = Vec::new();
    table.push(0x02);
    table.extend_from_slice(&16u32.to_le_bytes());
    table.extend_from_slice(&0u32.to_le_bytes());
    table.extend_from_slice(&ccp_text.to_le_bytes());
    table.extend_from_slice(&0u16.to_le_bytes());
    table.extend_from_slice(&text_offset.to_le_bytes());
    table.extend_from_slice(&0u16.to_le_bytes());
    let lcb_clx = table.len() as u32;
    let fc_papx = table.len() as u32;
    for fc in &papx_afcs {
        table.extend_from_slice(&fc.to_le_bytes());
    }
    for pn in &papx_pns {
        table.extend_from_slice(&pn.to_le_bytes());
    }
    let lcb_papx = table.len() as u32 - fc_papx;
    main[0x0102..0x0106].copy_from_slice(&fc_papx.to_le_bytes());
    main[0x0106..0x010A].copy_from_slice(&lcb_papx.to_le_bytes());
    main[0x01A2..0x01A6].copy_from_slice(&0u32.to_le_bytes());
    main[0x01A6..0x01AA].copy_from_slice(&lcb_clx.to_le_bytes());

    let mut comp = cfb::create(&huge_path).unwrap();
    comp.create_stream("/WordDocument").unwrap().write_all(&main).unwrap();
    comp.create_stream("/1Table").unwrap().write_all(&table).unwrap();
    comp.create_stream("/Data").unwrap().write_all(&data_stream).unwrap();
    comp.flush().unwrap();

    let converted = convert_with(&huge_path, LegacyKind::Doc, Converter::BuiltIn).unwrap();
    assert!(converted.used_fkp && converted.has_merged_cells && converted.table_count == 1);
    let mut xml = String::new();
    zip::ZipArchive::new(std::fs::File::open(&converted.path).unwrap())
        .unwrap()
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert_eq!(extract_attr_numbers(&xml, r#"<w:gridCol w:w=""#), vec![3000, 6026]);
    assert!(xml.contains(r#"<w:gridSpan w:val="2"/>"#));
    assert!(xml.contains("大合并正文") && xml.contains("第二段"));
}

fn sepx(sprms: &[(u16, u16)]) -> Vec<u8> {
    let mut out = ((sprms.len() * 4) as u16).to_le_bytes().to_vec();
    for (op, value) in sprms {
        out.extend_from_slice(&op.to_le_bytes());
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

fn document_xml(path: &Path) -> String {
    use std::io::Read;
    let mut xml = String::new();
    zip::ZipArchive::new(std::fs::File::open(path).unwrap())
        .unwrap()
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    xml
}

/// First number after `prefix`.
fn attr(xml: &str, prefix: &str) -> i32 {
    let rest = &xml[xml.find(prefix).unwrap_or_else(|| panic!("missing {prefix}: {xml}")) + prefix.len()..];
    rest[..rest.find('"').unwrap()].parse().unwrap()
}

fn page(xml: &str) -> [i32; 6] {
    let sect = &xml[xml.find("<w:pgSz").unwrap()..];
    ["w:w=\"", "w:h=\"", "w:top=\"", "w:right=\"", "w:bottom=\"", "w:left=\""].map(|k| attr(sect, k))
}

/// Feedback 93: a file saved by LibreOffice with 1247 margins and a table moved slightly to the left.
#[test]
fn builtin_keeps_page_margins_and_table_position() {
    let file = convert_with(&fixture("page_setup.doc"), LegacyKind::Doc, Converter::BuiltIn).unwrap();
    let xml = document_xml(&file.path);
    assert_eq!(page(&xml), [11906, 16838, 1440, 1247, 1440, 1247]);
    assert_eq!(xml.matches("<w:tbl>").count(), 1);
    assert_eq!(xml.matches("<w:tr>").count(), 7);
    let (indent, width) = (attr(&xml, "<w:tblInd w:w=\""), attr(&xml, "<w:tblW w:w=\""));
    assert_eq!((indent, width), (-120, 9540), "same as the source document");
    // Borders sit one cell margin (108) left of the indent; the original right edge is at 9312.
    assert_eq!(indent - 108 + width, 9312);
}

fn doc_with_sections(sections: &[(u32, Vec<u8>)]) -> String {
    let dir = tempdir().unwrap();
    let path = dir.path().join("sections.doc");
    let p = |text: &str, tdef: Option<Vec<i16>>| FkpParaSpec {
        text: text.into(),
        in_table: text.ends_with('\u{07}'),
        is_ttp: tdef.is_some(),
        jc: None,
        bold: false,
        half_points: None,
        tdef_dxa_centers: tdef,
    };
    let specs = [
        p("标题\r", None),
        p("甲\u{07}", None),
        p("乙\u{07}", None),
        p("\u{07}", Some(vec![-108, 4000, 8900])),
        p("结尾段落\r", None),
    ];
    write_fkp_binary_doc_with_sections(&path, &specs, None, None, sections);
    let file = convert_with(&path, LegacyKind::Doc, Converter::BuiltIn).unwrap();
    let text = read_docx_text(&file.path).unwrap();
    assert!(["标题", "甲", "乙", "结尾段落"].iter().all(|t| text.contains(t)), "{text}");
    document_xml(&file.path)
}

const DEFAULT_PAGE: [i32; 6] = [11906, 16838, 1440, 1440, 1440, 1440];
const A4: [(u16, u16); 2] = [(0xB01F, 11906), (0xB020, 16838)];

#[test]
fn unusable_page_setup_falls_back_to_defaults() {
    let with = |extra: &[(u16, u16)]| sepx(&[&A4[..], extra].concat());
    let mut truncated = with(&[(0xB021, 1247)]);
    truncated.truncate(9);
    truncated[..2].copy_from_slice(&0xFFF0u16.to_le_bytes());
    let cases = [
        ("no section table", vec![]),
        ("empty sepx", vec![(17, vec![0, 0])]),
        ("cut off", vec![(17, truncated)]),
        ("tiny page", vec![(17, sepx(&[(0xB01F, 100), (0xB020, 100)]))]),
        ("huge page", vec![(17, sepx(&[(0xB01F, 60000), (0xB020, 60000)]))]),
        ("margins leave no text area", vec![(17, with(&[(0xB021, 6000), (0xB022, 6000)]))]),
        ("vertical margins leave no text area", vec![(17, with(&[(0x9023, 9000), (0x9024, 9000)]))]),
    ];
    for (name, sections) in cases {
        assert_eq!(page(&doc_with_sections(&sections)), DEFAULT_PAGE, "{name}");
    }
}

#[test]
fn margins_left_out_by_word_use_its_own_defaults() {
    // Word does not store values equal to its defaults: 1800 left and right, 1440 top and bottom.
    let xml = doc_with_sections(&[(17, sepx(&A4))]);
    assert_eq!(page(&xml), [11906, 16838, 1440, 1800, 1440, 1800]);
    assert_eq!(attr(&xml, "<w:tblInd w:w=\""), 0);
}

#[test]
fn landscape_and_exact_vertical_margins_are_kept() {
    let xml = doc_with_sections(&[(17, sepx(&[(0xB01F, 16838), (0xB020, 11906), (0x9023, (-1000i16) as u16)]))]);
    assert_eq!(page(&xml), [16838, 11906, -1000, 1800, 1440, 1800]);
    assert!(xml.contains(r#"w:orient="landscape""#), "{xml}");
}

#[test]
fn the_longest_section_decides_the_page_setup() {
    let cover = sepx(&[&A4[..], &[(0xB021, 3000), (0xB022, 3000)]].concat());
    let main = sepx(&[&A4[..], &[(0xB021, 1247), (0xB022, 1247)]].concat());
    assert_eq!(page(&doc_with_sections(&[(3, cover), (17, main)]))[5], 1247);
}

#[test]
fn feedback_96b_com_temp_input_preserves_original_wps_et_dps_extensions() {
    use wuming_redaction_lib::formats::legacy::com_temp_input_filename;

    assert_eq!(com_temp_input_filename(Path::new("/tmp/报表.et"), LegacyKind::Xls), "input.et");
    assert_eq!(com_temp_input_filename(Path::new("/tmp/报表.ET"), LegacyKind::Xls), "input.et");
    assert_eq!(com_temp_input_filename(Path::new("/tmp/请示.wps"), LegacyKind::Doc), "input.wps");
    assert_eq!(com_temp_input_filename(Path::new("/tmp/汇报.dps"), LegacyKind::Ppt), "input.dps");
    assert_eq!(com_temp_input_filename(Path::new("/tmp/old.xls"), LegacyKind::Xls), "input.xls");
    assert_eq!(com_temp_input_filename(Path::new("/tmp/noext"), LegacyKind::Doc), "input.doc");
}

#[test]
fn feedback_96b_engine_circuit_breaker_trips_and_resets_cleanly() {
    use wuming_redaction_lib::formats::legacy::{
        clear_used_converters, is_engine_circuit_open, record_engine_failure,
    };

    clear_used_converters();
    assert!(!is_engine_circuit_open("wps_com", LegacyKind::Xls));
    record_engine_failure("wps_com", LegacyKind::Xls);
    assert!(is_engine_circuit_open("wps_com", LegacyKind::Xls));
    // Other kind/engine stays unaffected
    assert!(!is_engine_circuit_open("wps_com", LegacyKind::Doc));
    assert!(!is_engine_circuit_open("ms_office_com", LegacyKind::Xls));

    clear_used_converters();
    assert!(!is_engine_circuit_open("wps_com", LegacyKind::Xls));
}

#[test]
fn feedback_96b_fast_load_is_instant_and_never_modifies_source() {
    use std::time::Instant;
    use wuming_redaction_lib::formats::load_document_fast;

    let dir = tempdir().unwrap();
    let src = dir.path().join("医保基金.et");
    std::fs::copy(fixture("wps.et"), &src).unwrap();
    let before_bytes = std::fs::read(&src).unwrap();

    let started = Instant::now();
    let loaded = load_document_fast(&src).unwrap();
    let elapsed = started.elapsed();

    assert!(loaded.content.contains("李明华"), "fast load lost content: {}", loaded.content);
    assert!(
        elapsed.as_millis() < 2000,
        "fast load should complete quickly without spawning external COM, took {elapsed:?}"
    );
    assert_eq!(std::fs::read(&src).unwrap(), before_bytes, "original file must never be modified");
}

#[test]
fn feedback_96a_batch_convert_copies_preserves_originals_and_supports_cancellation() {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use wuming_redaction_lib::formats::legacy::{
        batch_convert_legacy_copies, build_windows_batch_com_script, BatchConvertOptions,
    };

    // 1. Verify single-instance Windows batch COM script opens one Application and loops manifest
    let xls_script = build_windows_batch_com_script(LegacyKind::Xls, &["Ket.Application", "ET.Application"]);
    assert!(xls_script.contains("WR_COM_MANIFEST"));
    assert!(xls_script.contains("New-Object -ComObject $progId"));
    assert!(xls_script.contains("SaveAs"));

    // 2. Verify cancellation stops before doing work and leaves originals untouched
    let dir = tempdir().unwrap();
    let src = dir.path().join("表1.et");
    std::fs::copy(fixture("wps.et"), &src).unwrap();
    let before = std::fs::read(&src).unwrap();

    let cancel = Arc::new(AtomicBool::new(true));
    let out = batch_convert_legacy_copies(
        &[src.clone()],
        BatchConvertOptions {
            save_copies_to_source_subfolder: true,
            allow_builtin_fallback: false,
        },
        cancel,
        |_| {},
    );
    assert!(out.cancelled);
    assert!(out.loaded_files.is_empty());
    assert_eq!(std::fs::read(&src).unwrap(), before);
    assert!(!dir.path().join("已转新格式").exists());

    // 3. Verify converting with allow_builtin_fallback writes copy into `已转新格式` without touching original
    let cancel2 = Arc::new(AtomicBool::new(false));
    let mut progress_events = Vec::new();
    let out2 = batch_convert_legacy_copies(
        &[src.clone()],
        BatchConvertOptions {
            save_copies_to_source_subfolder: true,
            allow_builtin_fallback: true,
        },
        cancel2.clone(),
        |p| progress_events.push(p),
    );
    assert!(!out2.cancelled);
    assert_eq!(out2.loaded_files.len(), 1);
    assert_eq!(out2.loaded_files[0].ext, "xlsx");
    assert!(out2.loaded_files[0].content.contains("李明华"));
    assert_eq!(out2.saved_copy_paths.len(), 1);
    assert!(out2.saved_copy_paths[0].contains("已转新格式"));
    assert!(Path::new(&out2.saved_copy_paths[0]).is_file());
    assert_eq!(std::fs::read(&src).unwrap(), before, "original file must never be modified");
    assert!(!progress_events.is_empty());
    assert_eq!(cancel2.load(Ordering::Relaxed), false);
}
