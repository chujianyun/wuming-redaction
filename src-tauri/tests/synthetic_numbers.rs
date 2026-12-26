//! Fake numbers: phones (feedback 94), plates, IDs, bank cards, credit codes and accounts.
//! `e2e/fixtures-fake-number-cases.json` is also checked against the browser preview, so both
//! generators stay in step.

use serde_json::{json, Value};
use wuming_redaction_lib::commands::cmd_redact_batch;
use std::collections::HashSet;
use std::io::{Read, Write};
use wuming_redaction_lib::domain::{EntityCategory, MappingEntry, MatchSource, RuleConfig};
use wuming_redaction_lib::formats::docx::{read_docx_text, transform_docx_file};
use wuming_redaction_lib::formats::xlsx::{read_xlsx_text, transform_xlsx_file};
use wuming_redaction_lib::redactor::engine::apply_mappings_safely;
use wuming_redaction_lib::redactor::rules::{is_valid_cn_id_card, is_valid_luhn, is_valid_uscc};
use wuming_redaction_lib::redactor::synthetic::SyntheticGenerator;
use wuming_redaction_lib::restore::restore_document;

fn redact(text: &str) -> (String, Vec<MappingEntry>) {
    let mut rules = serde_json::to_value(RuleConfig::default()).unwrap();
    rules["redactionMode"] = json!("synthetic");
    let req = serde_json::from_value(json!({
        "docs": [{"id": "d1", "name": "a.txt", "content": text}],
        "whitelist": [], "dictRaw": "", "autoDictTerms": [],
        "rules": rules, "offlineModelEnabled": false
    }))
    .unwrap();
    let out = tokio::runtime::Runtime::new().unwrap().block_on(cmd_redact_batch(req)).unwrap();
    let v = serde_json::to_value(out).unwrap();
    (
        v["results"][0]["redactedText"].as_str().unwrap().to_string(),
        serde_json::from_value(v["globalMappings"].clone()).unwrap(),
    )
}

#[test]
fn shared_cases_match() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../../e2e/fixtures-fake-number-cases.json")).unwrap();
    for case in cases {
        let category: EntityCategory = serde_json::from_value(case["category"].clone()).unwrap();
        let mut gen = SyntheticGenerator::new(7, case["corpus"].as_str().unwrap().to_string());
        let got: Vec<String> = case["inputs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| gen.generate(p.as_str().unwrap(), category, None, 0))
            .collect();
        assert_eq!(json!(got), case["expected"], "{}", case["name"]);
    }
}

#[test]
fn mobile_numbers_stay_eleven_digits_and_unique_past_one_thousand() {
    let mut gen = SyntheticGenerator::new(7, String::new());
    let mut seen = std::collections::HashSet::new();
    for i in 0..1200u64 {
        let token = gen.generate(&(18_600_000_000 + i).to_string(), EntityCategory::Phone, None, 0);
        assert!(token.len() == 11 && token.starts_with("109") && token.bytes().all(|b| b.is_ascii_digit()), "#{i}: {token}");
        assert!(seen.insert(token));
    }
}

#[test]
fn redacting_again_leaves_the_fake_number_alone_and_restores() {
    let source = "联系电话：18987803259，备用 18987803260。";
    let (first, keys) = redact(source);
    assert_eq!(first, "联系电话：10900139001，备用 10900139002。");
    let (second, _) = redact(&first);
    assert_eq!(second, first);
    assert_eq!(restore_document("a", &second, &keys, false).restored_text, source);

    // A new real number added to an already redacted text must not reuse a number that is in it.
    let (mixed, _) = redact(&format!("{first}新增 13712345678。"));
    assert_eq!(mixed, format!("{first}新增 10900139003。"));
}

#[test]
fn keys_made_before_the_new_prefix_still_restore() {
    let (_, mut keys) = redact("电话 18987803259");
    keys[0].token = "13900139001".into();
    assert_eq!(restore_document("a", "电话 13900139001", &keys, false).restored_text, "电话 18987803259");
}

/// Kind, category, a real-looking original, and the label it is usually written after.
const KINDS: &[(&str, EntityCategory, &str, &str)] = &[
    ("手机", EntityCategory::Phone, "18987803259", "联系电话"),
    ("座机", EntityCategory::Phone, "0871-65123456", "座机"),
    ("400", EntityCategory::Phone, "400-820-8820", "服务热线"),
    ("车牌", EntityCategory::LicensePlate, "云A12345", "车牌"),
    ("新能源车牌", EntityCategory::LicensePlate, "粤BD12345", "车牌"),
    ("18 位身份证", EntityCategory::IdCard, "11010519491231002X", "身份证号"),
    ("15 位身份证", EntityCategory::IdCard, "110105491231002", "身份证号"),
    ("护照", EntityCategory::IdCard, "E12345678", "护照号"),
    ("回乡证", EntityCategory::IdCard, "H12345678", "通行证号"),
    ("港澳通行证", EntityCategory::IdCard, "C12345678", "港澳通行证号"),
    ("银行卡", EntityCategory::BankCard, "6222020200012345670", "银行账号"),
    ("信用代码", EntityCategory::CreditCode, "91330106MA2CFMKX17", "统一社会信用代码"),
    ("账号", EntityCategory::Account, "zhangsan_88", "微信号"),
];

fn many(category: EntityCategory, orig: &str, count: usize) -> Vec<String> {
    let mut gen = SyntheticGenerator::new(7, String::new());
    (0..count).map(|_| gen.generate(orig, category, None, 0)).collect()
}

/// Whether the rules in the national standards leave no room for this value. Written out here
/// instead of calling the generator's own checks.
fn breaks_the_numbering_rules(kind: &str, v: &str) -> bool {
    let b = v.as_bytes();
    match kind {
        // 109: spare in the 2017 numbering plan. 012: not an area code, and local numbers start
        // with 2-8. 4002: not in the plan's list of assigned 400 numbers.
        "手机" => v.starts_with("109"),
        "座机" => v.starts_with("012-0"),
        "400" => v.starts_with("400-2"),
        // GA 36-2018: letters at both ends of a 6-character serial are not a listed combination.
        "车牌" | "新能源车牌" => {
            let serial: Vec<char> = v.chars().skip(2).collect();
            serial.len() == 6 && serial[0].is_ascii_uppercase() && serial[5].is_ascii_uppercase()
        }
        "18 位身份证" => &v[10..12] == "13" && !is_valid_cn_id_card(v),
        "15 位身份证" => &v[8..10] == "13",
        "护照" | "回乡证" | "港澳通行证" => b[b.len() - 1] == b'X',
        "银行卡" => !is_valid_luhn(v),
        // GB 32100-2015 does not use I, O, Z, S or V.
        "信用代码" => v.ends_with('V'),
        "账号" => v.starts_with("示例账号"),
        _ => unreachable!(),
    }
}

#[test]
fn twenty_thousand_of_each_kind_stay_unassignable_unique_and_the_same_length() {
    for &(kind, category, orig, _) in KINDS {
        let values = many(category, orig, 20_000);
        assert_eq!(values.iter().collect::<HashSet<_>>().len(), values.len(), "{kind} 有重复");
        let len = values[0].chars().count();
        for (i, v) in values.iter().enumerate() {
            assert!(kind == "账号" || v.chars().count() == len, "{kind} 第 {} 个位数变了：{v}", i + 1);
            assert!(breaks_the_numbering_rules(kind, v), "{kind} 第 {} 个可能是真号：{v}", i + 1);
            // An ID number without its final X can also happen to pass as a bank card.
            let digits = v.trim_end_matches('X');
            assert!(
                !is_valid_cn_id_card(v) && !is_valid_luhn(digits) && !is_valid_uscc(v),
                "{kind} 第 {} 个能通过校验：{v}", i + 1
            );
        }
    }
}

#[test]
fn fake_numbers_already_in_the_text_are_skipped_without_a_suffix() {
    for &(kind, category, orig, _) in KINDS {
        let first = many(category, orig, 3);
        let mut gen = SyntheticGenerator::new(7, format!("旧稿 {}，{}", first[0], first[1]));
        assert_eq!(gen.generate(orig, category, None, 0), first[2], "{kind}");
    }
}

#[test]
fn every_kind_survives_a_second_pass_and_restores_with_the_first_key() {
    for &(kind, _, orig, label) in KINDS {
        for source in [format!("{label}：{orig}"), format!("{label}：{orig}，请核对。")] {
            let (first, keys) = redact(&source);
            assert!(!first.contains(orig), "{kind} 没有脱敏：{first}");
            let (second, _) = redact(&first);
            assert_eq!(second, first, "{kind} 再脱敏后变了");
            assert_eq!(restore_document("a", &second, &keys, false).restored_text, source, "{kind}");
        }
    }
    // The first thousand of each kind, not just the first one.
    for &(kind, category, orig, label) in KINDS {
        let text: String = many(category, orig, 1000).iter().map(|v| format!("{label}：{v}\n")).collect();
        let (again, keys) = redact(&text);
        assert!(again == text, "{kind} 再脱敏后变了：{:?}", keys.first());
    }
}

/// Only our own fixed formats are left alone. Anything close to them is still redacted.
#[test]
fn real_values_that_look_like_our_fakes_are_still_redacted() {
    for value in [
        "银行账号：6222020200012345670",
        "卡号 4111111111111111",
        "银行账号：6222000000001007",    // same prefix, valid check digit
        "银行账号：6222000000123456",    // same prefix, outside the numbers we hand out first
        "银行账号：6222000000001001000", // 19 digits
        "银行账号：622200123400100",     // 15 digits
        "服务热线：400-820-8820",
        "服务热线：400-201-1001",
        "服务热线：4002001001",
        "服务热线：400 200 1001",
        "联系电话：400-000-1001",
        "联系电话：010-55501001",
        "微信号：zhangsan_88",
        "微信号：demo_user_01",
        "微信号：示例账号A1",
        "微信号：示例账号01a",
        "昵称：我的示例账号01",
        "车牌：京A00001",
        "身份证号：11010119900101101X",
        "护照号：E00001001",
    ] {
        let (redacted, keys) = redact(value);
        assert_eq!(keys.len(), 1, "漏了：{value} => {redacted}");
        assert!(!redacted.contains(&keys[0].orig), "{value} => {redacted}");
    }
}

#[test]
fn new_real_values_in_an_already_redacted_text_get_their_own_fakes() {
    let source: String = KINDS.iter().map(|(_, _, orig, label)| format!("{label}：{orig}\n")).collect();
    let (first, first_keys) = redact(&source);
    let added = "车牌：沪B54321\n身份证号：440524188001010014\n银行账号：4111111111111111\n服务热线：400-123-4567\n微信号：lisi_66\n";
    let (mixed, mixed_keys) = redact(&format!("{first}{added}"));
    assert!(mixed.starts_with(&first), "{mixed}");
    assert_eq!(mixed_keys.len(), 5, "{mixed_keys:?}");
    let keys: Vec<_> = first_keys.into_iter().chain(mixed_keys).collect();
    assert_eq!(keys.iter().map(|k| &k.token).collect::<HashSet<_>>().len(), keys.len());
    assert_eq!(restore_document("a", &mixed, &keys, false).restored_text, format!("{source}{added}"));
}

#[test]
fn a_dictionary_entry_still_replaces_a_value_in_our_own_format() {
    let mut rules = serde_json::to_value(RuleConfig::default()).unwrap();
    rules["redactionMode"] = json!("synthetic");
    let req = serde_json::from_value(json!({
        "docs": [{"id": "d1", "name": "a.txt", "content": "微信号：示例账号01"}],
        "whitelist": [], "dictRaw": "示例账号01 => 账", "autoDictTerms": [],
        "rules": rules, "offlineModelEnabled": false
    }))
    .unwrap();
    let out = tokio::runtime::Runtime::new().unwrap().block_on(cmd_redact_batch(req)).unwrap();
    let v = serde_json::to_value(out).unwrap();
    assert_eq!(v["results"][0]["redactedText"], "微信号：示例账号02");
}

#[test]
fn keys_made_before_the_new_formats_still_restore() {
    let old = [
        ("京A00001", "云A12345"),
        ("京AD00002", "粤BD12345"),
        ("11010119900101101X", "11010519491231002X"),
        ("110101900101102", "110105491231002"),
        ("E00001003", "E12345678"),
        ("6222000000001001", "6222020200012345670"),
        ("6222000000001001-2", "6222000000001001"),
        ("91310000MA0010010A", "91330106MA2CFMKX17"),
        ("010-55501001", "0871-65123456"),
        ("400-000-1002", "400-820-8820"),
        ("demo_user_01", "zhangsan_88"),
    ];
    let keys: Vec<MappingEntry> = old
        .iter()
        .map(|&(token, orig)| MappingEntry {
            token: token.into(),
            orig: orig.into(),
            category: EntityCategory::Term,
            source: MatchSource::Regex,
            confidence: None,
        })
        .collect();
    let draft: String = old.iter().map(|(token, _)| format!("甲{token}，")).collect();
    let source: String = old.iter().map(|(_, orig)| format!("甲{orig}，")).collect();
    assert_eq!(restore_document("a", &draft, &keys, false).restored_text, source);
}

fn zip_file(path: &std::path::Path, parts: &[(&str, String)]) {
    let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
    for (name, body) in parts {
        zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(body.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
}

fn part(path: &std::path::Path, name: &str) -> String {
    let mut zip = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
    let mut s = String::new();
    zip.by_name(name).unwrap().read_to_string(&mut s).unwrap();
    s
}

#[test]
fn word_and_excel_exports_restore_every_kind() {
    let dir = tempfile::tempdir().unwrap();
    let rules = RuleConfig { redaction_mode: wuming_redaction_lib::domain::RedactionMode::Synthetic, ..RuleConfig::default() };
    let lines: Vec<String> = KINDS.iter().map(|(_, _, orig, label)| format!("{label}：{orig}")).collect();

    let (docx, xlsx) = (dir.path().join("a.docx"), dir.path().join("a.xlsx"));
    let body: String = lines.iter().map(|l| format!("<w:p><w:r><w:t>{l}</w:t></w:r></w:p>")).collect();
    zip_file(&docx, &[("word/document.xml", format!(r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}</w:body></w:document>"#))]);
    let strings: String = lines.iter().map(|l| format!("<si><t>{l}</t></si>")).collect();
    let rows: String = (0..lines.len()).map(|i| format!(r#"<row r="{0}"><c r="A{0}" t="s"><v>{i}</v></c></row>"#, i + 1)).collect();
    const NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    zip_file(&xlsx, &[
        ("xl/sharedStrings.xml", format!(r#"<?xml version="1.0" encoding="UTF-8"?><sst xmlns="{NS}">{strings}</sst>"#)),
        ("xl/worksheets/sheet1.xml", format!(r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="{NS}"><sheetData>{rows}</sheetData></worksheet>"#)),
    ]);

    for (path, main) in [(docx, "word/document.xml"), (xlsx, "xl/sharedStrings.xml")] {
        let is_docx = main.starts_with("word");
        let read = |p: &std::path::Path| if is_docx { read_docx_text(p).unwrap() } else { read_xlsx_text(p).unwrap() };
        let transform = |from: &std::path::Path, to: &std::path::Path, f: &dyn Fn(&str) -> String| {
            if is_docx { transform_docx_file(from, to, &f).unwrap() } else { transform_xlsx_file(from, to, &f).unwrap() }
        };
        let source = read(&path);
        let (redacted, keys) = redact(&source);
        assert_eq!(keys.len(), KINDS.len(), "{redacted}");
        let (out, back) = (path.with_extension("out"), path.with_extension("back"));
        transform(&path, &out, &|s| apply_mappings_safely(s, &keys, &rules, &HashSet::new()));
        assert_eq!(read(&out), redacted, "导出稿应与界面一致");
        assert!(KINDS.iter().all(|k| !part(&out, main).contains(k.2)));
        transform(&out, &back, &|s| restore_document("a", s, &keys, false).restored_text);
        assert_eq!(read(&back), source);
    }
}
