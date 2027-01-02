//! 反馈 147：法律名称不被当成单位；大量实体也用自然的假名，并能完整还原。
//! 样例与 `e2e/test-feedback-147-unit.mjs` 共用。

use serde_json::Value;
use std::collections::HashSet;
use std::io::Write;
use std::path::Path;
use wuming_redaction_lib::domain::*;
use wuming_redaction_lib::formats::{export_document, load_document};
use wuming_redaction_lib::redactor::engine::{redact_batch, MappingIndex};
use wuming_redaction_lib::restore::restore_document;

const REGIONS: &str = include_str!("../src/redactor/cn_regions_data.txt");
const AUDIT_NOTICE: &str = "省厅要求分别对昆明、昭通、文山、红河、保山5个州（市）实施审计；\n要求昆明市审计局对本辖区进行审计。\n要求昭通市市审计局对本辖区进行审计。\n要求红河州审计局对本辖区进行审计。\n要求保山市2024年完成。";

fn fixture(key: &str) -> Vec<Value> {
    let all: Value = serde_json::from_str(include_str!("../../e2e/fixtures-feedback-147.json")).unwrap();
    all[key].as_array().unwrap().clone()
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect()
}

fn synthetic() -> RuleConfig {
    RuleConfig { redaction_mode: RedactionMode::Synthetic, ..Default::default() }
}

fn doc(name: &str, content: &str) -> DocInput {
    DocInput { id: name.into(), name: name.into(), content: content.into(), table_fields: None }
}

fn terms(words: &[String], category: EntityCategory) -> Vec<DictGroup> {
    words
        .iter()
        .map(|w| DictGroup {
            primary: w.clone(),
            aliases: vec![],
            category,
            custom_code: None,
            custom_replacement: None,
            auto_added: false,
        })
        .collect()
}

fn region_list(count: usize) -> String {
    REGIONS.lines().map(str::trim).filter(|s| s.chars().count() > 2).take(count).collect::<Vec<_>>().join("\n")
}

fn origs(out: &BatchRedactionOutput) -> Vec<String> {
    out.results[0].mappings.iter().map(|m| m.orig.clone()).collect()
}

fn to_confirm(out: &BatchRedactionOutput) -> Vec<String> {
    out.results[0]
        .segments
        .iter()
        .filter_map(|s| match s {
            RedactedSegment::Suspect { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect()
}

fn assert_natural(token: &str) {
    assert!(!token.contains("示例") && !token.contains("林某") && !token.contains("User "), "编号式假名：{token}");
    let tail = token.rsplit('-').next().unwrap();
    assert!(tail == token || tail.parse::<u32>().is_err(), "带编号的假名：{token}");
}

fn assert_restores(docs: &[DocInput], out: &BatchRedactionOutput) {
    for (d, r) in docs.iter().zip(&out.results) {
        let back = restore_document("x", &r.redacted_text, &out.global_mappings, false);
        assert_eq!(back.restored_text, d.content, "{} 没有完整还原", d.name);
        assert_eq!(back.fuzzy_count, 0);
    }
}

#[test]
fn law_names_stay_in_preview_confirm_list_and_export() {
    let whitelist = HashSet::new();
    // 同一批里另有同名单位时，导出也不能改法律名。
    let others = terms(&["国商业银行", "商业银行", "中国人民银行", "香港特别行政区", "合伙企业"].map(String::from), EntityCategory::Org)
        .into_iter()
        .map(|g| MappingEntry {
            token: format!("假{}", g.primary),
            orig: g.primary,
            category: EntityCategory::Org,
            source: MatchSource::Regex,
            confidence: None,
        })
        .collect::<Vec<_>>();
    for case in fixture("laws") {
        let text = case["text"].as_str().unwrap();
        for org_general in [true, false] {
            let rules = RuleConfig { org_general, ..synthetic() };
            let out = redact_batch(&[doc("a.txt", text)], &[], &[], &rules, false);
            assert_eq!(origs(&out), strings(&case["redacted"]), "{text}");
            assert_eq!(to_confirm(&out), strings(&case["confirm"]), "待确认：{text}");
            assert_eq!(MappingIndex::new(&out.global_mappings, &rules, &whitelist).apply(text), out.results[0].redacted_text);
        }
        if text.contains('法') {
            assert_eq!(MappingIndex::new(&others, &synthetic(), &whitelist).apply(text), text, "导出改了法律名");
        }
        let with_model = redact_batch(&[doc("a.txt", text)], &[], &[], &synthetic(), true);
        assert_eq!(origs(&with_model), strings(&case["redacted"]), "内置补漏：{text}");
    }
}

#[test]
fn real_names_are_still_redacted_around_and_inside_titles() {
    let whitelist = HashSet::new();
    for case in fixture("realNames") {
        let text = case["text"].as_str().unwrap();
        let docs = [doc("a.txt", text)];
        let out = redact_batch(&docs, &[], &[], &synthetic(), false);
        assert_eq!(origs(&out), strings(&case["redacted"]), "{text}");
        assert_eq!(MappingIndex::new(&out.global_mappings, &synthetic(), &whitelist).apply(text), out.results[0].redacted_text);
        assert_restores(&docs, &out);
    }
}

#[test]
fn words_the_user_listed_win_over_law_names() {
    let text = "依据《中华人民共和国商业银行法》执行";
    let groups = terms(&["商业银行".to_string()], EntityCategory::Org);
    let out = redact_batch(&[doc("a.txt", text)], &[], &groups, &synthetic(), false);
    assert_eq!(origs(&out), ["商业银行"]);
    let whitelist = HashSet::new();
    assert_eq!(MappingIndex::new(&out.global_mappings, &synthetic(), &whitelist).apply(text), out.results[0].redacted_text);
}

#[test]
fn crowds_of_every_kind_get_natural_unique_names_and_restore_before_digits() {
    let (a, b): (Vec<char>, Vec<char>) =
        ("赵李张刘王吴胡朱高林何马".chars().collect(), "狐狮虎象熊狼鹰鲸豹獭貂鹏".chars().collect());
    for case in fixture("crowds") {
        let (name, suffix) = (case["name"].as_str().unwrap(), case["suffix"].as_str().unwrap());
        let category: EntityCategory = serde_json::from_value(case["category"].clone()).unwrap();
        let short = case["short"].as_bool().unwrap_or(false);
        let words: Vec<String> = a
            .iter()
            .flat_map(|x| b.iter().map(move |y| (x, y)))
            .map(|(x, y)| if short { format!("{y}{x}{suffix}") } else { format!("{x}{y}甲{suffix}") })
            .collect();
        let text: String = words.iter().map(|w| format!("{w}5个，{w}2024份，{w}。\n")).collect();
        let docs = [doc("a.txt", &text)];
        for keep_entity_suffix in [true, false] {
            let rules = RuleConfig { keep_entity_suffix, ..synthetic() };
            let out = redact_batch(&docs, &[], &terms(&words, category), &rules, false);
            let fakes: Vec<&String> =
                out.global_mappings.iter().filter(|m| m.category == category).map(|m| &m.token).collect();
            assert!(fakes.len() >= words.len(), "{name}：只识别到 {}", fakes.len());
            assert_eq!(fakes.iter().collect::<HashSet<_>>().len(), fakes.len(), "{name}：假名重复");
            for fake in fakes {
                assert_natural(fake);
                assert!(!text.contains(fake.as_str()), "{name}：假名 {fake} 原文里就有");
            }
            assert_restores(&docs, &out);
        }
    }
}

#[test]
fn english_names_keep_natural_and_restore_before_digits() {
    let words: Vec<String> = (0..60u8)
        .map(|i| format!("Zx{}{} Qw", (b'a' + i / 26) as char, (b'a' + i % 26) as char))
        .collect();
    let text: String = words.iter().map(|w| format!("{w}，{w}3次\n")).collect();
    let docs = [doc("a.txt", &text)];
    let out = redact_batch(&docs, &[], &terms(&words, EntityCategory::Person), &synthetic(), false);
    out.global_mappings.iter().for_each(|m| assert_natural(&m.token));
    assert_restores(&docs, &out);
}

#[test]
fn a_batch_full_of_places_shares_names_and_restores() {
    for count in [64, 1434] {
        let docs = [doc("词库.xlsx", &region_list(count)), doc("测试文稿.docx", AUDIT_NOTICE)];
        let out = redact_batch(&docs, &[], &[], &synthetic(), false);
        let fakes: HashSet<&String> = out.global_mappings.iter().map(|m| &m.token).collect();
        assert_eq!(fakes.len(), out.global_mappings.len());
        let places: HashSet<&str> = REGIONS.lines().map(str::trim).collect();
        for m in out.global_mappings.iter().filter(|m| m.category == EntityCategory::Region) {
            assert_natural(&m.token);
            assert!(!places.contains(m.token.as_str()), "{} 是真实地名", m.token);
        }
        let fake = |orig: &str| {
            out.global_mappings.iter().find(|m| m.orig == orig).unwrap_or_else(|| panic!("漏了 {orig}")).token.clone()
        };
        assert_eq!(fake("昆明市审计局"), format!("{}市审计局", fake("昆明")));
        assert_eq!(fake("昭通市"), format!("{}市", fake("昭通")));
        assert_eq!(fake("红河州审计局"), format!("{}州审计局", fake("红河")));
        assert_restores(&docs, &out);
    }
}

#[test]
fn separate_mappings_also_restore() {
    let rules = RuleConfig { shared_mapping: false, ..synthetic() };
    let docs = [doc("a.txt", &region_list(200)), doc("b.txt", AUDIT_NOTICE)];
    let out = redact_batch(&docs, &[], &[], &rules, false);
    for (d, r) in docs.iter().zip(&out.results) {
        assert_eq!(restore_document("x", &r.redacted_text, &r.mappings, false).restored_text, d.content);
    }
}

fn old_key(token: &str, orig: &str, category: EntityCategory) -> MappingEntry {
    MappingEntry { token: token.into(), orig: orig.into(), category, source: MatchSource::Regex, confidence: None }
}

#[test]
fn numbered_names_from_old_keys_before_a_digit_ask_for_confirmation() {
    let key = [
        old_key("示例地区350", "保山", EntityCategory::Region),
        old_key("示例地区350市", "保山市", EntityCategory::Region),
        old_key("林某45", "王建国", EntityCategory::Person),
        old_key("云帆智算项目-2", "蓝鲸工程", EntityCategory::Project),
        old_key("烟波", "昆明", EntityCategory::Region),
    ];
    let text = "烟波、示例地区3505个州；示例地区350市；示例地区350，林某453次，林某451.5次，云帆智算项目-23期。";
    let asked = restore_document("x", text, &key, false);
    assert_eq!((asked.exact_count, asked.fuzzy_count), (3, 4));
    assert!(asked.restored_text.contains("示例地区3505个州"), "确认前保持原样");
    let reasons: Vec<&str> = asked
        .segments
        .iter()
        .filter_map(|s| match s {
            RestoreSegment::Fuzzy { reason, .. } => reason.as_deref(),
            _ => None,
        })
        .collect();
    assert_eq!(reasons, ["后面紧跟数字"; 4]);
    let done = restore_document("x", text, &key, true);
    assert_eq!(done.restored_text, "昆明、保山5个州；保山市；保山，王建国3次，王建国1.5次，蓝鲸工程3期。");
}

#[test]
fn amounts_from_old_keys_never_match_inside_longer_numbers() {
    let key = [old_key("63", "100", EntityCategory::Amount), old_key("示例地区12", "昆明", EntityCategory::Region)];
    let out = restore_document("x", "共630元，1.63元，示例地区12有63处", &key, false);
    assert_eq!(out.restored_text, "共630元，1.63元，昆明有100处");
    assert_eq!(out.fuzzy_count, 0);
}

fn zip_file(path: &Path, parts: &[(&str, String)]) {
    let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
    for (name, body) in parts {
        zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(body.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
}

fn write_docx(path: &Path, text: &str) {
    let body: String = text.lines().map(|l| format!("<w:p><w:r><w:t>{l}</w:t></w:r></w:p>")).collect();
    zip_file(path, &[
        ("[Content_Types].xml", r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#.into()),
        ("_rels/.rels", r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#.into()),
        ("word/document.xml", format!(r#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}</w:body></w:document>"#)),
    ]);
}

fn write_xlsx(path: &Path, text: &str) {
    let rows: String = text
        .lines()
        .enumerate()
        .map(|(i, l)| format!(r#"<row r="{0}"><c r="A{0}" t="inlineStr"><is><t>{l}</t></is></c></row>"#, i + 1))
        .collect();
    zip_file(path, &[
        ("[Content_Types].xml", r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#.into()),
        ("_rels/.rels", r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#.into()),
        ("xl/workbook.xml", r#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#.into()),
        ("xl/_rels/workbook.xml.rels", r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#.into()),
        ("xl/worksheets/sheet1.xml", format!(r#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{rows}</sheetData></worksheet>"#)),
    ]);
}

#[test]
fn real_docx_and_xlsx_exports_match_the_preview_and_restore() {
    let dir = tempfile::tempdir().unwrap();
    let (xlsx, docx) = (dir.path().join("词库.xlsx"), dir.path().join("文稿.docx"));
    write_xlsx(&xlsx, &region_list(300));
    write_docx(&docx, &format!("上述做法不符合《中华人民共和国商业银行法》，也不符合中国人民银行法。中国人民银行已批复。\n{AUDIT_NOTICE}"));
    let docs: Vec<DocInput> = [&xlsx, &docx]
        .iter()
        .map(|p| {
            let f = load_document(p).unwrap();
            DocInput { id: f.name.clone(), name: f.name, content: f.content, table_fields: f.table_fields }
        })
        .collect();
    let rules = synthetic();
    let out = redact_batch(&docs, &[], &[], &rules, false);
    let whitelist = HashSet::new();
    let index = MappingIndex::new(&out.global_mappings, &rules, &whitelist);
    for (i, (path, ext)) in [(&xlsx, "xlsx"), (&docx, "docx")].into_iter().enumerate() {
        let exported = dir.path().join(format!("out.{ext}"));
        export_document(Some(path), ext, &out.results[i].redacted_text, &|t| index.apply(t), &exported).unwrap();
        let text = load_document(&exported).unwrap().content;
        assert_eq!(text, out.results[i].redacted_text, "{ext}：导出与预览不一致");
        let restored = dir.path().join(format!("back.{ext}"));
        let back = |t: &str| restore_document("x", t, &out.global_mappings, false).restored_text;
        export_document(Some(&exported), ext, "", &back, &restored).unwrap();
        assert_eq!(load_document(&restored).unwrap().content, docs[i].content, "{ext}：没有完整还原");
    }
    assert!(out.results[1].redacted_text.contains("《中华人民共和国商业银行法》，也不符合中国人民银行法。"));
    assert!(!out.results[1].redacted_text.contains("中国人民银行已批复"));
}

/// 只有楼号、房号的地址没有名字可换：撞上原文时也要给出不同的假地址，不能卡住或带编号。
#[test]
fn addresses_made_of_numbers_only_stay_distinct() {
    let rooms: Vec<String> = (1..=300).map(|n| format!("{n}号楼")).collect();
    let text = rooms.iter().map(|r| format!("送到{r}。")).collect::<String>();
    let docs = [doc("a.txt", &text)];
    let out = redact_batch(&docs, &[], &terms(&rooms, EntityCategory::Address), &synthetic(), false);
    let tokens: HashSet<&str> = out.global_mappings.iter().map(|m| m.token.as_str()).collect();
    assert_eq!(tokens.len(), rooms.len());
    tokens.iter().for_each(|t| assert_natural(t));
    assert_restores(&docs, &out);
}

#[test]
fn keys_holding_names_no_longer_handed_out_still_restore() {
    let key: Vec<MappingEntry> = "清河 云溪 南溪 兰溪 北辰 兴业 广安 向阳 宁远 裕民 永兴 嘉禾 泰和 海棠 傅临川"
        .split(' ')
        .zip("甲乙丙丁戊己庚辛壬癸子丑寅卯辰".chars())
        .map(|(token, c)| old_key(token, &format!("原名{c}"), EntityCategory::Region))
        .collect();
    let text: String = key.iter().map(|m| format!("{}5个，", m.token)).collect();
    let back = restore_document("x", &text, &key, false);
    assert_eq!(back.restored_text, key.iter().map(|m| format!("{}5个，", m.orig)).collect::<String>());
    assert_eq!(back.fuzzy_count, 0);
}
