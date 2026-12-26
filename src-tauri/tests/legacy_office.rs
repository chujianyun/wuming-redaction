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
