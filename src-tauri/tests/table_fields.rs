//! Labels and values in different table cells: preview, exported file and audit must agree.

use std::collections::HashSet;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use wuming_redaction_lib::domain::{
    BatchRedactionOutput, DictGroup, DocInput, RedactedSegment, RedactionMode, RuleConfig,
};
use wuming_redaction_lib::formats::audit::{audit_exported_file, audit_short_numbers};
use wuming_redaction_lib::formats::{
    export_document_with_full_options, export_ext, load_document, OfficeTransformOptions,
};
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch, MappingIndex, RowMappings};
use wuming_redaction_lib::restore::{restore_document, Restorer};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

type Rows = Vec<Vec<String>>;

fn rows(raw: &[&[&str]]) -> Rows {
    raw.iter().map(|r| r.iter().map(|c| c.to_string()).collect()).collect()
}

fn zip(path: &Path, parts: &[(&str, String)]) {
    let mut z = ZipWriter::new(File::create(path).unwrap());
    for (name, content) in parts {
        z.start_file(*name, SimpleFileOptions::default()).unwrap();
        z.write_all(content.as_bytes()).unwrap();
    }
    z.finish().unwrap();
}

/// `#123` is written as a number cell; everything else goes through the shared string table.
fn write_xlsx(path: &Path, sheets: &[Rows]) {
    let mut strings: Vec<String> = Vec::new();
    let mut parts = vec![(
        "xl/workbook.xml".to_string(),
        "<workbook><sheets><sheet name=\"Sheet1\"/></sheets></workbook>".to_string(),
    )];
    for (i, sheet) in sheets.iter().enumerate() {
        let mut xml = String::from("<worksheet><sheetData>");
        for (r, row) in sheet.iter().enumerate() {
            xml += &format!("<row r=\"{}\">", r + 1);
            for (c, cell) in row.iter().enumerate().filter(|(_, c)| !c.is_empty()) {
                let at = format!("{}{}", (b'A' + c as u8) as char, r + 1);
                if let Some(number) = cell.strip_prefix('#') {
                    xml += &format!("<c r=\"{at}\"><v>{number}</v></c>");
                } else {
                    let idx = strings.iter().position(|s| s == cell).unwrap_or_else(|| {
                        strings.push(cell.clone());
                        strings.len() - 1
                    });
                    xml += &format!("<c r=\"{at}\" t=\"s\"><v>{idx}</v></c>");
                }
            }
            xml += "</row>";
        }
        parts.push((format!("xl/worksheets/sheet{}.xml", i + 1), xml + "</sheetData></worksheet>"));
    }
    let items: String = strings.iter().map(|s| format!("<si><t>{s}</t></si>")).collect();
    parts.push(("xl/sharedStrings.xml".to_string(), format!("<sst>{items}</sst>")));
    let parts: Vec<(&str, String)> = parts.iter().map(|(n, c)| (n.as_str(), c.clone())).collect();
    zip(path, &parts);
}

fn write_table(path: &Path, table: &Rows) {
    let ext = path.extension().unwrap().to_str().unwrap();
    let join = |f: &dyn Fn(&str) -> String, open: &str, close: &str| -> String {
        table
            .iter()
            .map(|r| format!("{open}{}{close}", r.iter().map(|c| f(c)).collect::<String>()))
            .collect()
    };
    match ext {
        "xlsx" => write_xlsx(path, &[table.clone()]),
        "docx" => {
            let cell = |t: &str| format!("<w:tc><w:p><w:r><w:t>{t}</w:t></w:r></w:p></w:tc>");
            let body = join(&cell, "<w:tr>", "</w:tr>");
            zip(path, &[("word/document.xml", format!("<w:document xmlns:w=\"w\"><w:body><w:p><w:r><w:t>登记表</w:t></w:r></w:p><w:tbl>{body}</w:tbl></w:body></w:document>"))]);
        }
        "pptx" => {
            let cell = |t: &str| format!("<a:tc><a:txBody><a:p><a:r><a:t>{t}</a:t></a:r></a:p></a:txBody></a:tc>");
            let body = join(&cell, "<a:tr>", "</a:tr>");
            zip(path, &[("ppt/slides/slide1.xml", format!("<p:sld xmlns:p=\"p\" xmlns:a=\"a\"><a:tbl>{body}</a:tbl></p:sld>"))]);
        }
        "csv" => std::fs::write(path, table.iter().map(|r| r.join(",")).collect::<Vec<_>>().join("\r\n")).unwrap(),
        _ => {
            let mut lines: Vec<String> = table.iter().map(|r| format!("| {} |", r.join(" | "))).collect();
            lines.insert(1, format!("|{}", " --- |".repeat(table[0].len())));
            std::fs::write(path, lines.join("\n")).unwrap();
        }
    }
}

struct Outcome {
    out: BatchRedactionOutput,
    exported: PathBuf,
    exported_raw: String,
    passed: bool,
}

fn run(path: &Path, rules: &RuleConfig) -> Outcome {
    let none = HashSet::new();
    let file = load_document(path).unwrap();
    let input = DocInput {
        id: "d".into(),
        name: file.name,
        content: file.content,
        table_fields: file.table_fields,
    };
    let out = redact_batch(&[input], &[], &[], rules, true);
    let m = &out.global_mappings;
    let ext = path.extension().unwrap().to_str().unwrap();
    let exported = path.with_file_name(format!("out.{}", export_ext(ext)));
    let index = MappingIndex::new(m, rules, &none);
    let row_mappings = RowMappings::new(&index);
    let stats = export_document_with_full_options(
        Some(path),
        ext,
        &out.results[0].redacted_text,
        &|s: &str| index.apply(s),
        &exported,
        OfficeTransformOptions {
            row_mappings: Some(&row_mappings),
            ..OfficeTransformOptions::for_redaction(true)
        },
    )
    .unwrap();
    let passed = audit_exported_file(&exported, m, &none, stats).residuals.is_empty()
        && audit_short_numbers(&exported, m, rules, &none).is_empty();
    let exported_raw = raw_text(&exported);
    Outcome { out, exported, exported_raw, passed }
}

fn raw_text(path: &Path) -> String {
    if let Ok(text) = std::fs::read_to_string(path) {
        return text;
    }
    let mut z = ZipArchive::new(File::open(path).unwrap()).unwrap();
    (0..z.len())
        .map(|i| {
            let mut s = String::new();
            z.by_index(i).unwrap().read_to_string(&mut s).unwrap();
            s
        })
        .collect()
}

fn suspects(o: &Outcome) -> Vec<String> {
    o.out.results[0]
        .segments
        .iter()
        .filter_map(|s| match s {
            RedactedSegment::Suspect { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn preview_export_and_audit_agree_for_every_layout() {
    let dir = tempfile::tempdir().unwrap();
    let raw = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../e2e/fixtures-table-fields.json"
    ))
    .unwrap();
    let cases: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let mut failures = Vec::new();
    for case in cases["values"].as_array().unwrap() {
        let (label, value) = (case[0].as_str().unwrap(), case[1].as_str().unwrap());
        let colon = format!("{label}：");
        let layouts = [
            ("左右", rows(&[&[label, value], &["部门", "采购部"]])),
            ("左右带冒号", rows(&[&[&colon, value], &["部门：", "采购部"]])),
            ("上下", rows(&[&[label, "备注"], &[value, "正常"]])),
            ("表头列", rows(&[&["部门", label, "备注"], &["采购部", value, "正常"]])),
        ];
        for ext in ["xlsx", "docx", "pptx", "csv", "md"] {
            for (name, table) in &layouts {
                let path = dir.path().join(format!("in.{ext}"));
                write_table(&path, table);
                let o = run(&path, &RuleConfig::default());
                let preview_kept = o.out.results[0].redacted_text.contains(value);
                let export_kept = o.exported_raw.contains(value);
                let field = matches!(label, "微信" | "QQ") && *name == "左右带冒号";
                let ok = if case[2] == "auto" || field {
                    !preview_kept && !export_kept
                } else {
                    preview_kept && export_kept && suspects(&o).iter().any(|s| s == value)
                };
                if !ok || !o.passed {
                    failures.push(format!(
                        "{ext} {name} {label} {value}: preview_kept={preview_kept} export_kept={export_kept} audit={} suspects={:?}",
                        o.passed, suspects(&o)
                    ));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn number_cells_are_redacted_only_when_labelled() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("in.xlsx");
    write_table(&path, &rows(&[
        &["姓名", "QQ号", "电话", "数量"],
        &["陈岚", "#284719", "#62881234", "#62881"],
        &["合计", "", "", "#4850"],
    ]));
    let o = run(&path, &RuleConfig::default());
    assert!(!o.exported_raw.contains("284719") && !o.exported_raw.contains("62881234"), "{}", o.exported_raw);
    assert!(o.exported_raw.contains("<v>62881</v>") && o.exported_raw.contains("<v>4850</v>"));
    assert!(o.passed && suspects(&o).is_empty());
}

#[test]
fn amount_beside_its_unit_is_replaced_in_place() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("in.xlsx");
    // The same number is a headcount elsewhere and must survive, both as text and as a number.
    for amount in ["4850", "#4850"] {
        write_table(&path, &rows(&[
            &["合同额", amount, "万元"],
            &["人数", "4850", "人"],
            &["工位", "#4850", "个"],
        ]));
        let o = run(&path, &RuleConfig::default());
        let text = load_document(&o.exported).unwrap().content;
        let first = text.lines().next().unwrap();
        assert!(first.contains('〔') && !first.contains("4850"), "{text}");
        assert!(text.contains("人数\t4850\t人"), "{text}");
        assert!(o.exported_raw.contains("<v>4850</v>"), "{}", o.exported_raw);
        assert_eq!(first, o.out.results[0].redacted_text.lines().next().unwrap());
        assert!(o.passed);
    }
    // Alone in the workbook, the shared string must not keep the original either.
    write_table(&path, &rows(&[&["合同额", "4850", "万元"]]));
    let o = run(&path, &RuleConfig::default());
    assert!(!o.exported_raw.contains("4850"), "{}", o.exported_raw);
}

#[test]
fn audit_reports_an_amount_that_was_left_behind() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("in.xlsx");
    write_table(&path, &rows(&[&["合同额", "4850", "万元"]]));
    let rules = RuleConfig::default();
    let o = run(&path, &rules);
    let left = audit_short_numbers(&path, &o.out.global_mappings, &rules, &HashSet::new());
    assert_eq!(left.len(), 1);
}

#[test]
fn every_mode_restores_table_values() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("in.xlsx");
    for mode in [RedactionMode::Placeholder, RedactionMode::Synthetic] {
        write_table(&path, &rows(&[
            &["昵称", "微信号", "电话", "合同额", "单位"],
            &["山川湖海", "wx_chen8866", "#62881234", "#4850", "万元"],
        ]));
        let rules = RuleConfig { redaction_mode: mode, ..RuleConfig::default() };
        let o = run(&path, &rules);
        assert!(o.passed);
        for v in ["山川湖海", "wx_chen8866", "62881234", "4850"] {
            assert!(!o.exported_raw.contains(v), "{mode:?} {v}: {}", o.exported_raw);
        }
        let back = path.with_file_name("back.xlsx");
        let m = &o.out.global_mappings;
        export_document_with_full_options(
            Some(&o.exported), "xlsx", "",
            &|s: &str| restore_document("d", s, m, false).restored_text,
            &back,
            OfficeTransformOptions::for_restoration(),
        )
        .unwrap();
        assert_eq!(load_document(&back).unwrap().content, load_document(&path).unwrap().content, "{mode:?}");
    }
}

#[test]
fn one_account_is_the_same_across_cells_sentences_and_files() {
    let doc = |id: &str, name: &str, content: &str| DocInput {
        id: id.into(), name: name.into(), content: content.into(), table_fields: None,
    };
    let docs = [
        doc("a", "a.md", "| 昵称 | 微信号 |\n| --- | --- |\n| 小明 | wx_chen8866 |"),
        doc("b", "b.txt", "小明\n请小明白天联系 wx_chen8866。\nwx_chen88661"),
    ];
    let out = redact_batch(&docs, &[], &[], &RuleConfig::default(), false);
    let text = &out.results[1].redacted_text;
    assert!(!text.starts_with("小明"), "{text}");
    assert!(text.contains("请小明白天联系 〔") && text.ends_with("wx_chen88661"), "{text}");
    let exported = apply_mappings_safely(&docs[1].content, &out.global_mappings, &RuleConfig::default(), &HashSet::new());
    assert_eq!(&exported, text);
}

#[test]
fn switches_whitelist_and_dictionary_still_decide() {
    let doc = |t: &str| [DocInput { id: "d".into(), name: "d.txt".into(), content: t.into(), table_fields: None }];
    let table = "微信号\twx_chen8866\n工号\tA20231";
    let off = RuleConfig { social_account: false, ..RuleConfig::default() };
    assert!(redact_batch(&doc(table), &[], &[], &off, false).results[0].redacted_text.contains("wx_chen8866"));
    let wl = ["wx_chen8866".to_string(), "A20231".to_string()];
    let res = redact_batch(&doc(table), &wl, &[], &RuleConfig::default(), false);
    assert_eq!(res.results[0].redacted_text, table);
    assert!(res.results[0].segments.iter().all(|s| matches!(s, RedactedSegment::Plain { .. })));
    let group = DictGroup {
        primary: "A20231".into(), aliases: vec![],
        category: wuming_redaction_lib::domain::EntityCategory::Term, custom_code: None, custom_replacement: None, auto_added: false,
    };
    let res = redact_batch(&doc(table), &[], &[group], &RuleConfig::default(), false);
    assert!(!res.results[0].redacted_text.contains("A20231"));
}

/// Saved by LibreOffice: a two-row header, merged cells, hidden rows, columns and sheets, formulas,
/// number formats and a comment.
#[test]
fn files_saved_by_an_office_suite_keep_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let secrets = [
        "wx_chen8866", "wx_zhou7712", "wxguo_5521", "62881234", "62887755", "62889900", "284719365", "391827465",
        "475839201", "dy_776201", "dy_551020", "dy_910233", "山川湖海", "听雨楼主", "北岸青舟", "wx_lin3390",
        "010-62883344", "南山竹影", "西窗剪烛", "东篱采菊", "562718394", "wx_song4471", "62885566", "wx_he2093",
        "62886677", "1230.5",
    ];
    let mut failures = Vec::new();
    for (name, copy) in [("table_fields.xlsx", "a.xlsx"), ("table_fields.xls", "a.xls"), ("table_fields.xls", "a.et"), ("table_fields.docx", "a.docx"), ("table_fields.doc", "a.doc")] {
        let path = dir.path().join(copy);
        std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name), &path).unwrap();
        let source = load_document(&path).unwrap();
        let o = run(&path, &RuleConfig::default());
        let preview = &o.out.results[0].redacted_text;
        for s in secrets {
            if preview.contains(s) || o.exported_raw.contains(s) {
                failures.push(format!("{copy} {s}: preview={} export={}", preview.contains(s), o.exported_raw.contains(s)));
            }
        }
        if &load_document(&o.exported).unwrap().content != preview || !o.passed {
            failures.push(format!("{copy}: preview, export and audit differ"));
        }
        let back = o.exported.with_file_name(format!("back.{}", o.exported.extension().unwrap().to_str().unwrap()));
        let m = &o.out.global_mappings;
        export_document_with_full_options(Some(&o.exported), back.extension().unwrap().to_str().unwrap(), "",
            &|s: &str| restore_document("d", s, m, false).restored_text, &back, OfficeTransformOptions::for_restoration()).unwrap();
        if load_document(&back).unwrap().content != source.content {
            failures.push(format!("{copy}: not restored"));
        }
        if name.ends_with(".xlsx") {
            for kept in ["SUM(H4:H6)", "SUM(B2:B3)", "0.4567", "0.5433", "<v>120</v>", "hidden=\"true\"", "state=\"hidden\"", "F4:G4"] {
                if !o.exported_raw.contains(kept) {
                    failures.push(format!("{copy}: lost {kept}"));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn several_numbers_in_one_cell_are_replaced_in_every_format() {
    let dir = tempfile::tempdir().unwrap();
    let mut failures = Vec::new();
    for ext in ["xlsx", "docx", "pptx", "csv", "md"] {
        let breaks: &[&str] = if matches!(ext, "xlsx") { &["、", " / ", "\n"] } else { &["、", " / "] };
        for sep in breaks {
            for (label, a, b) in [("联系电话", "62881234", "62887755"), ("微信号", "wx_chen8866", "wx_zhou7712"), ("昵称", "山川湖海", "听雨楼主")] {
                let path = dir.path().join(format!("in.{ext}"));
                write_table(&path, &rows(&[&["部门", label, "备注"], &["采购部", &format!("{a}{sep}{b}"), "正常"]]));
                let o = run(&path, &RuleConfig::default());
                let preview = &o.out.results[0].redacted_text;
                for v in [a, b] {
                    if preview.contains(v) || o.exported_raw.contains(v) || !o.passed {
                        failures.push(format!("{ext} {sep:?} {v}: preview={} export={} audit={}", preview.contains(v), o.exported_raw.contains(v), o.passed));
                    }
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn names_under_a_name_label_are_replaced_in_every_format() {
    let dir = tempfile::tempdir().unwrap();
    let mut failures = Vec::new();
    for ext in ["xlsx", "docx", "pptx", "csv", "md"] {
        for table in [
            rows(&[&["姓名", "部门", "备注"], &["陈岚", "安保部", "由陈岚负责"], &["王 伟", "项目部", "正常"], &["周明远（行政部）", "", ""]]),
            rows(&[&["联系人", "陈岚", "由陈岚负责"], &["负责人", "王 伟", ""], &["经办人：", "周明远", ""]]),
        ] {
            let path = dir.path().join(format!("in.{ext}"));
            write_table(&path, &table);
            let o = run(&path, &RuleConfig::default());
            let preview = &o.out.results[0].redacted_text;
            for v in ["陈岚", "王 伟", "周明远"] {
                if preview.contains(v) || o.exported_raw.contains(v) || !o.passed {
                    failures.push(format!("{ext} {v}: preview={} export={} audit={}", preview.contains(v), o.exported_raw.contains(v), o.passed));
                }
            }
            for kept in ["安保部", "项目部", "行政部", "正常"].iter().filter(|k| table.iter().flatten().any(|c| c.contains(**k))) {
                if !preview.contains(kept) {
                    failures.push(format!("{ext}: lost {kept}"));
                }
            }
            let off = run(&path, &RuleConfig { person: false, ..RuleConfig::default() });
            if !off.out.results[0].redacted_text.contains("陈岚") {
                failures.push(format!("{ext}: replaced with the switch off"));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn more_than_9999_tokens_of_one_kind_are_restored() {
    let content: String = (0..10_050).map(|i| format!("微信号：wx_user{i:05}x\n")).collect();
    let doc = DocInput { id: "d".into(), name: "d.txt".into(), content: content.clone(), table_fields: None };
    let out = redact_batch(&[doc], &[], &[], &RuleConfig::default(), false);
    assert!(!out.results[0].redacted_text.contains("wx_user"));
    let back = restore_document("d", &out.results[0].redacted_text, &out.global_mappings, false);
    assert!(back.restored_text == content && back.unmatched_count == 0);
}

#[test]
fn restored_numbers_are_numbers_again() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("in.xlsx");
    write_table(&path, &rows(&[&["电话", "#62881234"], &["传真", "62887755"], &["合同额", "#1230.5", "万元"]]));
    let o = run(&path, &RuleConfig::default());
    let back = path.with_file_name("back.xlsx");
    let m = &o.out.global_mappings;
    export_document_with_full_options(Some(&o.exported), "xlsx", "",
        &|s: &str| restore_document("d", s, m, false).restored_text, &back, OfficeTransformOptions::for_restoration()).unwrap();
    let raw = raw_text(&back);
    assert!(raw.contains("<c r=\"B1\"><v>62881234</v></c>") && raw.contains("<c r=\"B3\"><v>1230.5</v></c>"), "{raw}");
    assert!(raw.contains("<t xml:space=\"preserve\">62887755</t>"), "{raw}");
}

/// Runs real files through the whole flow: `PROBE_FILES=a.xlsx:b.doc cargo test ... -- --ignored probe`.
#[test]
#[ignore]
fn probe() {
    for f in std::env::var("PROBE_FILES").unwrap().split(':') {
        let path = PathBuf::from(f);
        let t = std::time::Instant::now();
        let src = load_document(&path).unwrap();
        let t_load = t.elapsed();
        let none = HashSet::new();
        let rules = RuleConfig::default();
        let input = DocInput { id: "d".into(), name: src.name.clone(), content: src.content.clone(), table_fields: src.table_fields.clone() };
        let out = redact_batch(&[input], &[], &[], &rules, true);
        let t_red = t.elapsed();
        let m = &out.global_mappings;
        let index = MappingIndex::new(m, &rules, &none);
        let rm = RowMappings::new(&index);
        let ext = path.extension().unwrap().to_str().unwrap();
        let tag = path.file_name().unwrap().to_str().unwrap();
        let target = wuming_redaction_lib::formats::export_ext(ext);
        let exported = path.parent().unwrap().join(format!("../out/{tag}.out.{target}"));
        std::fs::create_dir_all(exported.parent().unwrap()).unwrap();
        let stats = export_document_with_full_options(Some(&path), ext, &out.results[0].redacted_text,
            &|s: &str| index.apply(s), &exported,
            OfficeTransformOptions { row_mappings: Some(&rm), ..OfficeTransformOptions::for_redaction(true) }).unwrap();
        let t_exp = t.elapsed();
        let a = audit_exported_file(&exported, m, &none, stats);
        let b = audit_short_numbers(&exported, m, &rules, &none);
        let t_audit = t.elapsed();
        let restorer = Restorer::new(m);
        let back = exported.with_file_name(format!("{tag}.back.{target}"));
        export_document_with_full_options(Some(&exported), target, "",
            &|s: &str| restorer.restore("d", s, false).restored_text, &back, OfficeTransformOptions::for_restoration()).unwrap();
        let t_back = t.elapsed();
        let again = load_document(&exported).unwrap().content;
        let same = again == out.results[0].redacted_text;
        let restored = load_document(&back).unwrap().content == src.content;
        println!("== {tag}: preview==export {same} restored {restored} residuals {} / {} mappings {} | load {t_load:?} redact {t_red:?} export {t_exp:?} audit {t_audit:?} restore {t_back:?}", a.residuals.len(), b.len(), m.len());
        if src.content.len() < 20000 {
            println!("-- preview\n{}", out.results[0].redacted_text);
            if !same { println!("-- export\n{again}"); }
            if !restored { println!("-- back\n{}", load_document(&back).unwrap().content); }
        }
    }
}

#[test]
fn a_contract_number_equal_to_a_phone_stays() {
    let text = "电话号码 08883152688\n合同编号 08883152688（不应被误脱敏）\n合同编号\t08883152688\n";
    let doc = DocInput { id: "d".into(), name: "d.txt".into(), content: text.into(), table_fields: None };
    let out = redact_batch(&[doc], &[], &[], &RuleConfig::default(), false);
    let redacted = &out.results[0].redacted_text;
    assert!(!redacted.contains("电话号码 08883152688"), "{redacted}");
    assert!(redacted.contains("合同编号 08883152688（"), "{redacted}");
    assert!(redacted.contains("合同编号\t08883152688"), "{redacted}");
}
