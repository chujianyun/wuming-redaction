use std::collections::HashSet;
use wuming_redaction_lib::crypto::{decrypt_wmap, encrypt_wmap};
use wuming_redaction_lib::domain::{
    DocInput, EntityCategory, MappingEntry, MatchSource, PlaceholderStyle, RedactedSegment,
    RedactionMode, RuleConfig,
};
use wuming_redaction_lib::redactor::dictionary::{
    parse_dict_dsl, serialize_dict_dsl, DepartmentConfig,
};
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch};
use wuming_redaction_lib::redactor::rules::{is_valid_cn_id_card, is_valid_luhn, is_valid_uscc};
use wuming_redaction_lib::restore::{restore_document, zero_residual_gate_passes};

#[test]
fn whitelist_blocks_dict_and_regex_matches() {
    let whitelist = vec!["国务院".into(), "国资委".into(), "国家发改委".into()];
    let dict = parse_dict_dsl("国务院 | 华东能源集团有限公司 | 华东能源 => 企", &HashSet::new());
    let docs = vec![DocInput { table_fields: None,
        id: "d1".into(),
        name: "请示.docx".into(),
        content: "根据国务院及国资委部署，华东能源集团有限公司与华东能源推进项目。".into(),
    }];

    let out = redact_batch(&docs, &whitelist, &dict, &RuleConfig::default(), false);
    let redacted = &out.results[0].redacted_text;

    assert!(redacted.contains("国务院"), "whitelisted term must stay intact");
    assert!(redacted.contains("国资委"), "whitelisted term must stay intact");
    assert!(!redacted.contains("华东能源"));
    assert!(redacted.contains("〔企01〕"));
    assert!(redacted.contains("〔企01a〕"));
}

#[test]
fn aho_corasick_longest_match_beats_shorter_alias() {
    let dict = parse_dict_dsl("华东能源 | 华东能源集团有限公司 => 企", &HashSet::new());
    let docs = vec![DocInput { table_fields: None,
        id: "d1".into(),
        name: "合同.docx".into(),
        content: "甲方：华东能源集团有限公司，简称华东能源。".into(),
    }];

    // Default link_alias_tokens = true binds the alias group to shared base index `01`.
    let pure_cfg = RuleConfig { keep_entity_suffix: false, ..RuleConfig::default() };
    let out = redact_batch(&docs, &[], &dict, &pure_cfg, false);
    assert_eq!(out.results[0].redacted_text, "甲方：〔企01a〕，简称〔企01〕。");
    assert_eq!(out.global_mappings[0].orig, "华东能源集团有限公司");
    assert_eq!(out.global_mappings[1].orig, "华东能源");

    // With link_alias_tokens = false, legacy independent numbering is preserved.
    let unlinked = redact_batch(
        &docs,
        &[],
        &dict,
        &RuleConfig {
            link_alias_tokens: false,
            keep_entity_suffix: false,
            ..RuleConfig::default()
        },
        false,
    );
    assert_eq!(unlinked.results[0].redacted_text, "甲方：〔企01〕，简称〔企02〕。");
}

#[test]
fn deterministic_checksums_and_amount_unit_preservation() {
    assert!(is_valid_cn_id_card("11010519491231002X"));
    assert!(!is_valid_cn_id_card("110105194912310021"));
    assert!(is_valid_luhn("6222020200012345670"));
    assert!(!is_valid_luhn("6222020200012345675"));
    assert!(is_valid_uscc("91310000MA1FL3B26F"));
    assert!(!is_valid_uscc("91310000MA1FL3B26A"));

    let docs = vec![DocInput { table_fields: None,
        id: "d1".into(),
        name: "台账.xlsx".into(),
        content: "预算总额4850.5万元，文号华东能发〔2026〕18号，手机13812345678，身份证11010519491231002X，卡号6222020200012345670，信用代码91310000MA1FL3B26F，邮箱zhang@corp.cn，密钥sk-prod-9876543210abcd，内网10.24.8.15及oa.hz.internal。".into(),
    }];

    let out = redact_batch(&docs, &[], &[], &RuleConfig::default(), false);
    let redacted = &out.results[0].redacted_text;

    assert!(redacted.contains("〔金01〕万元"), "amount unit must stay outside placeholder");
    assert!(redacted.contains("〔文01〕"));
    assert!(redacted.contains("〔号01〕"));
    assert!(redacted.contains("〔证01〕"));
    assert!(redacted.contains("〔卡01〕"));
    assert!(redacted.contains("〔码01〕"));
    assert!(redacted.contains("〔邮01〕"));
    assert!(redacted.contains("〔密01〕"));
    assert!(redacted.contains("〔网01〕"));
    assert!(redacted.contains("〔域01〕"));
}

#[test]
fn cross_doc_shared_mapping_and_secret_marker_detection() {
    let dict = parse_dict_dsl("海湾二期风电项目 => 项", &HashSet::new());
    let docs = vec![
        DocInput { table_fields: None,
            id: "d1".into(),
            name: "请示.docx".into(),
            content: "海湾二期风电项目拟追加投资。".into(),
        },
        DocInput { table_fields: None,
            id: "d2".into(),
            name: "纪要.docx".into(),
            content: "【内部资料】海湾二期风电项目属于工作秘密范畴。".into(),
        },
    ];

    let out = redact_batch(&docs, &[], &dict, &RuleConfig::default(), false);
    assert_eq!(out.results[0].redacted_text, "〔项01〕拟追加投资。");
    assert_eq!(out.results[1].redacted_text, "【内部资料】〔项01〕属于工作秘密范畴。");
    assert!(out.results[0].secret_hits.is_empty());
    assert_eq!(out.results[1].secret_hits, vec!["内部资料", "工作秘密"]);
}

#[test]
fn single_pass_restore_prevents_chained_pollution_and_enforces_fuzzy_gate() {
    // orig of 〔企01〕 literally contains 〔企02〕 to prove single-pass never re-expands replaced text.
    let mappings = vec![
        MappingEntry {
            token: "〔企01〕".into(),
            orig: "甲公司(含〔企02〕字样)".into(),
            category: EntityCategory::Org,
            source: MatchSource::Dict,
            confidence: None,
        },
        MappingEntry {
            token: "〔企02〕".into(),
            orig: "乙公司".into(),
            category: EntityCategory::Org,
            source: MatchSource::Dict,
            confidence: None,
        },
    ];

    let ai_text = "请〔企01〕与 [企 02] 签署补充协议。";
    let unconfirmed = restore_document("d1", ai_text, &mappings, false);
    assert_eq!(unconfirmed.exact_count, 1);
    assert_eq!(unconfirmed.fuzzy_count, 1);
    assert_eq!(
        unconfirmed.restored_text,
        "请甲公司(含〔企02〕字样)与 [企 02] 签署补充协议。"
    );
    assert!(!zero_residual_gate_passes(&[unconfirmed]));

    let confirmed = restore_document("d1", ai_text, &mappings, true);
    assert_eq!(confirmed.exact_count, 2);
    assert_eq!(confirmed.fuzzy_count, 0);
    assert_eq!(
        confirmed.restored_text,
        "请甲公司(含〔企02〕字样)与 乙公司 签署补充协议。"
    );
    assert!(zero_residual_gate_passes(&[confirmed]));
}

#[test]
fn lenticular_placeholder_style_round_trips() {
    let dict = parse_dict_dsl("华东能源 => 企", &HashSet::new());
    let mut cfg = RuleConfig::default();
    cfg.placeholder_style = PlaceholderStyle::Lenticular;
    let docs = vec![DocInput { table_fields: None,
        id: "d1".into(),
        name: "test.txt".into(),
        content: "华东能源汇报材料".into(),
    }];

    let out = redact_batch(&docs, &[], &dict, &cfg, false);
    assert_eq!(out.results[0].redacted_text, "【企01】汇报材料");

    let restored = restore_document("d1", &out.results[0].redacted_text, &out.global_mappings, false);
    assert_eq!(restored.restored_text, "华东能源汇报材料");
}

#[test]
fn wmap_aes256_gcm_round_trip_and_wrong_passphrase() {
    let mappings = vec![MappingEntry {
        token: "〔企01〕".into(),
        orig: "华东能源集团有限公司".into(),
        category: EntityCategory::Org,
        source: MatchSource::Dict,
        confidence: None,
    }];

    let encrypted = encrypt_wmap(&mappings, "Soe@2026!").expect("encrypt should succeed");
    assert!(!encrypted.contains("华东能源"));

    let decrypted = decrypt_wmap(&encrypted, "Soe@2026!").expect("decrypt should succeed");
    assert_eq!(decrypted, mappings);

    assert!(decrypt_wmap(&encrypted, "wrong-pass").is_err());
}

#[test]
fn department_toml_and_dsl_round_trip() {
    let raw = "华东能源集团有限公司 | 华东能源 => 企\n海湾二期风电项目 => 项";
    let groups = parse_dict_dsl(raw, &HashSet::new());
    assert_eq!(serialize_dict_dsl(&groups), raw);

    let cfg = DepartmentConfig {
        version: 1,
        whitelist: vec!["国务院".into(), "国资委".into()],
        dictionary: groups.clone(),
        custom_tags: Vec::new(),
    };
    let toml_str = cfg.to_toml().expect("serialize toml");
    let parsed = DepartmentConfig::from_toml(&toml_str).expect("parse toml");
    assert_eq!(parsed.whitelist, cfg.whitelist);
    assert_eq!(parsed.dictionary, groups);
}

#[test]
fn quick_clipboard_redact_restore_roundtrip_and_layer_hit_stats() {
    let dict = parse_dict_dsl("华东能源集团有限公司 => 企", &HashSet::new());
    let clipboard_input =
        "请华东能源集团有限公司联系人：王建国，手机 13800138000，核对预算 500万元。";
    let docs = vec![DocInput { table_fields: None,
        id: "clip_1".into(),
        name: "剪贴板速脱.txt".into(),
        content: clipboard_input.into(),
    }];
    let out = redact_batch(&docs, &[], &dict, &RuleConfig::default(), true);
    let res = &out.results[0];

    assert_eq!(res.layer_stats.dict_count, 1);
    assert_eq!(res.layer_stats.regex_count, 2); // phone + amount
    assert_eq!(res.layer_stats.model_count, 1); // 王建国
    assert!(!res.redacted_text.contains("华东能源集团有限公司"));
    assert!(!res.redacted_text.contains("13800138000"));
    assert!(!res.redacted_text.contains("王建国"));

    // Simulate AI editing the redacted clipboard text and restoring with cached mappings.
    let ai_reply = format!("润色版：{}", res.redacted_text);
    let restored = restore_document("clip_restore", &ai_reply, &out.global_mappings, false);
    assert_eq!(restored.fuzzy_count, 0);
    assert_eq!(restored.exact_count, 4);
    assert_eq!(restored.restored_text, format!("润色版：{clipboard_input}"));
}

#[test]
fn every_number_in_a_column_is_redacted() {
    let phones: Vec<String> = (1..=6).map(|i| format!("1380000000{i}")).collect();
    for separator in ["\n", ",", " ", "\t"] {
        let text = phones.join(separator);
        let docs = [DocInput { table_fields: None, id: "d".into(), name: "a.txt".into(), content: text }];
        let out = redact_batch(&docs, &[], &[], &RuleConfig::default(), false);
        assert_eq!(out.global_mappings.len(), 6, "{}", out.results[0].redacted_text);
    }
}

#[test]
fn id_numbers_with_a_wrong_check_digit_are_redacted_and_marked_for_review() {
    let docs = [DocInput { table_fields: None,
        id: "d".into(),
        name: "a.txt".into(),
        content: "11010519491231002X\n110105194912310021\n订单 202612140000000021".into(),
    }];
    let out = redact_batch(&docs, &[], &[], &RuleConfig::default(), false);
    assert_eq!(out.results[0].redacted_text, "〔证01〕\n〔证02〕\n订单 202612140000000021");
    assert_eq!(out.global_mappings[0].confidence, None);
    assert!(out.global_mappings[1].confidence.unwrap() < 0.85);
}

#[test]
fn bank_cards_with_bad_luhn_on_common_prefix_are_redacted_with_review_and_clean_boundaries() {
    let docs = [DocInput { table_fields: None,
        id: "d".into(),
        name: "cards.txt".into(),
        content: "6222020200012345670\n6222021234567890\n订单 order_6222020200012345671_bak\n推文 1873649201837465920".into(),
    }];
    let out = redact_batch(&docs, &[], &[], &RuleConfig::default(), false);
    assert_eq!(
        out.results[0].redacted_text,
        "〔卡01〕\n〔卡02〕\n订单 order_6222020200012345671_bak\n推文 1873649201837465920"
    );
    assert_eq!(out.global_mappings[0].confidence, None);
    assert!(out.global_mappings[1].confidence.unwrap() < 0.85);
}

#[test]
fn baijiaxing_single_and_compound_surnames_work_in_labels_and_tables() {
    let content = concat!(
        "联系人：欧阳修，经办人：戚继光，持卡人：窦娥\n\n",
        "| 编号 | 姓名 | 部门 |\n",
        "| --- | --- | --- |\n",
        "| 1 | 司马光 | 历史部 |\n",
        "| 2 | 倪妮 | 市场部 |\n",
        "| 3 | 测试A | 临时 |\n",
    );
    let docs = [DocInput { table_fields: None, id: "d".into(), name: "names.md".into(), content: content.into() }];
    let out = redact_batch(&docs, &[], &[], &RuleConfig::default(), true);
    let redacted = &out.results[0].redacted_text;
    for name in ["欧阳修", "戚继光", "窦娥", "司马光", "倪妮"] {
        assert!(!redacted.contains(name), "expected {name} to be redacted in:\n{redacted}");
    }
    assert!(redacted.contains("测试A"));
}

#[test]
fn url_and_domain_rules_redact_cleanly_and_round_trip() {
    let content = concat!(
        "审批系统 https://oa.chuxiong.gov.cn:8443/xxgk/2026/12/18/notice.html?id=13800138000，",
        "官网（www.cxz.gov.cn/zwgk），裸域 oa.chuxiong.gov.cn，内网 git.finance.corp，",
        "邮箱 cxysg@126.com，文件 config.json、main.rs，版本 v0.3.31。"
    );
    let docs = [DocInput { table_fields: None, id: "d".into(), name: "urls.txt".into(), content: content.into() }];
    let out = redact_batch(&docs, &[], &[], &RuleConfig::default(), false);
    let redacted = &out.results[0].redacted_text;
    assert_eq!(
        redacted,
        "审批系统 〔链01〕，官网（〔链02〕），裸域 〔域01〕，内网 〔域02〕，邮箱 〔邮01〕，文件 config.json、main.rs，版本 v0.3.31。"
    );
    let restored = restore_document("d", redacted, &out.global_mappings, true);
    assert_eq!(restored.restored_text, content);

    // Turning off email must not let bare domain slice `126.com` out of `cxysg@126.com`.
    let no_email_cfg = RuleConfig { email: false, ..RuleConfig::default() };
    let no_email_out = redact_batch(&docs, &[], &[], &no_email_cfg, false);
    assert!(no_email_out.results[0].redacted_text.contains("cxysg@126.com"));

    // Turning off url must keep public URLs intact instead of mangling the host with `〔域〕`.
    let no_url_cfg = RuleConfig { url: false, ..RuleConfig::default() };
    let no_url_out = redact_batch(&docs, &[], &[], &no_url_cfg, false);
    assert!(no_url_out.results[0].redacted_text.contains("www.cxz.gov.cn/zwgk"));
    assert!(no_url_out.results[0].redacted_text.contains("裸域 〔域01〕"));
}

#[test]
fn region_and_domain_tags_are_distinct() {
    let dict = parse_dict_dsl("云南省 | 云南 => 区\n大理州 => 区\n内部系统 => 域", &HashSet::new());
    let content = "涉事地域为云南省大理州，内部查证入口为 oa.cxz.gov.cn。";
    let docs = [DocInput { table_fields: None, id: "d".into(), name: "region.txt".into(), content: content.into() }];
    // Default (`region_merge_adjacent = true`): adjacent descending dict regions merge into one `区` token.
    let pure_cfg = RuleConfig { keep_entity_suffix: false, ..RuleConfig::default() };
    let out = redact_batch(&docs, &[], &dict, &pure_cfg, false);
    assert_eq!(
        out.results[0].redacted_text,
        "涉事地域为〔区01〕，内部查证入口为 〔域01〕。"
    );
    let restored = restore_document("d", &out.results[0].redacted_text, &out.global_mappings, true);
    assert_eq!(restored.restored_text, content);

    // Turning off `region_merge_adjacent` keeps parent/child dict regions split as distinct `区` tokens.
    let split_cfg = RuleConfig { region_merge_adjacent: false, keep_entity_suffix: false, ..RuleConfig::default() };
    let split_out = redact_batch(&docs, &[], &dict, &split_cfg, false);
    assert_eq!(
        split_out.results[0].redacted_text,
        "涉事地域为〔区01〕〔区02〕，内部查证入口为 〔域01〕。"
    );
    let split_restored = restore_document("d", &split_out.results[0].redacted_text, &split_out.global_mappings, true);
    assert_eq!(split_restored.restored_text, content);
}

#[test]
fn feedback_33_cross_layer_region_merge_prevents_leak_and_merges_dict_chains() {
    use wuming_redaction_lib::redactor::engine::apply_mappings_safely;

    // 1. Exact reproduction of Feedback #33:
    // User's dict has Yunnan regions (`昆明市`, `大理州`, `云南省`, `楚雄彝族自治州`, `永仁县`, `莲池乡`),
    // while `官渡区` is NOT in dict (built-in region regex only).
    let dict = parse_dict_dsl(
        "昆明市 => 区\n大理州 => 区\n云南省 => 区\n楚雄彝族自治州 => 区\n永仁县 => 区\n莲池乡 => 区",
        &HashSet::new(),
    );
    let content = concat!(
        "莫停之科技有限公司\n",
        "昆明市官渡区\n",
        "大理州人民政府\n",
        "昆明市关度区\n",
        "云南省楚雄彝族自治州永仁县莲池乡"
    );
    let docs = [DocInput { table_fields: None,
        id: "fb33".into(),
        name: "云南省楚雄彝族自治州永仁县莲池乡测试文稿.docx".into(),
        content: content.into(),
    }];
    let cfg = RuleConfig {
        region_merge_org_suffix: false,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let out = redact_batch(&docs, &[], &dict, &cfg, false);
    let res = &out.results[0];
    let lines: Vec<&str> = res.redacted_text.lines().collect();

    // `昆明市`(Dict) + `官渡区`(Regex) must merge into ONE token with ZERO plaintext leak!
    assert_eq!(lines[1], "〔区01〕", "mixed dict+regex must merge without leaking 官渡区: {:?}", lines);
    assert!(!res.redacted_text.contains("官渡区"), "官渡区 must never leak: {}", res.redacted_text);
    // `大理州` + `人民政府`
    assert_eq!(lines[2], "〔区02〕人民政府");
    // `昆明市` + typo `关度区`
    assert_eq!(lines[3], "〔区03〕关度区");
    // All-dict 4-level chain must merge into ONE token!
    assert_eq!(lines[4], "〔区04〕", "all-dict 4-level region must merge: {:?}", lines);
    // Filename stem must also merge!
    assert_eq!(res.redacted_name_stem, "〔区04〕测试文稿");

    // Round-trip restore must be 100% lossless.
    let restored = restore_document("fb33", &res.redacted_text, &out.global_mappings, true);
    assert_eq!(restored.restored_text, content);

    // Office export (`apply_mappings_safely`) must replace the longer merged `昆明市官渡区` intact
    // even when shorter `昆明市` is also in `global_mappings` (from `昆明市关度区`).
    let exported = apply_mappings_safely(content, &out.global_mappings, &cfg, &HashSet::new());
    let exported_lines: Vec<&str> = exported.lines().collect();
    assert_eq!(exported_lines[1], "〔区01〕", "DOCX export must not leak 官渡区: {:?}", exported_lines);
    assert_eq!(exported_lines[3], "〔区03〕关度区");
    assert_eq!(exported_lines[4], "〔区04〕");

    // 2. Partial dict in a 4-level chain (only `云南省` and `永仁县` in dict; `楚雄彝族自治州` and `莲池乡` via regex).
    let partial_dict = parse_dict_dsl("云南省 => 区\n永仁县 => 区", &HashSet::new());
    let partial_docs = [DocInput { table_fields: None,
        id: "partial".into(),
        name: "partial.txt".into(),
        content: "云南省楚雄彝族自治州永仁县莲池乡".into(),
    }];
    let partial_out = redact_batch(&partial_docs, &[], &partial_dict, &cfg, false);
    assert_eq!(partial_out.results[0].redacted_text, "〔区01〕");
    assert_eq!(partial_out.global_mappings[0].orig, "云南省楚雄彝族自治州永仁县莲池乡");

    // 3. Compound multi-level dict entry + adjacent lower-level region, plus reverse compound guard,
    // plus 5th-level village/community in dict, plus distinct custom_code guard, plus generic word guard.
    let adv_dict = parse_dict_dsl(
        "云南省昆明市 => 区\n云南省永仁县 => 区\n昆明市 => 城\n莲池村 => 区\n华东 => 区",
        &HashSet::new(),
    );
    let adv_content = concat!(
        "A: 云南省昆明市官渡区\n",
        "B: 永仁县莲池乡莲池村\n",
        "C: 昆明市官渡区\n",
        "D: 昆明市云南省永仁县\n",
        "E: 华东官渡区\n",
        "F: 永仁县南华县\n",
        "G: 昆明市、官渡区"
    );
    let adv_docs = [DocInput { table_fields: None, id: "adv".into(), name: "adv.txt".into(), content: adv_content.into() }];
    let adv_out = redact_batch(&adv_docs, &[], &adv_dict, &cfg, false);
    let adv_lines: Vec<&str> = adv_out.results[0].redacted_text.lines().collect();
    // A: compound L1..L2 (`云南省昆明市`) + L3 (`官渡区`) -> single merged token!
    assert_eq!(adv_lines[0], "A: 〔区01〕", "compound dict + regex should merge: {:?}", adv_lines);
    // B: L3 (`永仁县`) + L4 (`莲池乡`) + L5 (`莲池村` in dict) -> single merged token!
    assert_eq!(adv_lines[1], "B: 〔区02〕", "5-level village chain should merge: {:?}", adv_lines);
    // C: `昆明市` has custom_code `城`, `官渡区` has default `区` -> do NOT merge, and do NOT leak `官渡区`!
    assert_eq!(adv_lines[2], "C: 〔城01〕〔区03〕", "different custom_code must not merge or leak: {:?}", adv_lines);
    // D: `昆明市` (custom `城`, L2) + `云南省永仁县` (head L1) -> do NOT merge!
    assert_eq!(adv_lines[3], "D: 〔城01〕〔区04〕", "ascending head must not merge: {:?}", adv_lines);
    // E: generic dict region `华东` (no admin level) + `官渡区` -> do NOT merge!
    assert_eq!(adv_lines[4], "E: 〔区05〕〔区03〕", "generic region without admin level must not merge: {:?}", adv_lines);
    // F: same-level parallel counties -> do NOT merge!
    assert_eq!(adv_lines[5], "F: 〔区06〕〔区07〕", "parallel counties must not merge: {:?}", adv_lines);
    // G: punctuation-separated -> do NOT merge!
    assert_eq!(adv_lines[6], "G: 〔城01〕、〔区03〕", "punctuation-separated must not merge: {:?}", adv_lines);

    // 4. Org protection: `云南省昆明市人民政府` with Org `昆明市人民政府` in dict must NOT corrupt Org.
    let org_dict = parse_dict_dsl("昆明市人民政府 => 企", &HashSet::new());
    let org_docs = [DocInput { table_fields: None,
        id: "org".into(),
        name: "org.txt".into(),
        content: "云南省昆明市人民政府".into(),
    }];
    let org_out = redact_batch(&org_docs, &[], &org_dict, &cfg, false);
    assert_eq!(org_out.results[0].redacted_text, "〔区01〕〔企01〕");

    // 5. Whitelist gap: whitelisted middle region must NOT be merged across.
    let wl = vec!["永仁县".to_string()];
    let wl_docs = [DocInput { table_fields: None,
        id: "wl".into(),
        name: "wl.txt".into(),
        content: "楚雄彝族自治州永仁县莲池乡".into(),
    }];
    let wl_out = redact_batch(&wl_docs, &wl, &dict, &cfg, false);
    assert_eq!(wl_out.results[0].redacted_text, "〔区01〕永仁县〔区02〕");
}

#[test]
fn license_plates_and_social_accounts_redact_and_round_trip() {
    let content = concat!(
        "涉事车辆：蓝牌 浙A12345、新能源 粤DD12345、大货新能源 苏A12345D。\n",
        "社交记录：微信昵称：山川湖海，微信号：wx_shanchuan88；快手昵称：风起江南，快手号：ks668899；",
        "抖音昵称：“快乐小王”，抖音号：dy_88201；用户名：张小三，登录名：admin_hz01。\n",
        "未填项：微信昵称：无，抖音昵称：暂无。"
    );
    let docs = [DocInput { table_fields: None, id: "d".into(), name: "contacts.txt".into(), content: content.into() }];
    let cfg = RuleConfig {
        region_merge_org_suffix: false,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let out = redact_batch(&docs, &[], &[], &cfg, false);
    let redacted = &out.results[0].redacted_text;

    assert!(redacted.contains("蓝牌 〔车01〕、新能源 〔车02〕、大货新能源 〔车03〕"), "{redacted}");
    assert!(redacted.contains("微信昵称：〔账01〕"), "{redacted}");
    assert!(redacted.contains("微信号：〔账04〕") || !redacted.contains("wx_shanchuan88"), "{redacted}");
    assert!(!redacted.contains("山川湖海"), "{redacted}");
    assert!(!redacted.contains("风起江南"), "{redacted}");
    assert!(!redacted.contains("ks668899"), "{redacted}");
    assert!(!redacted.contains("快乐小王"), "{redacted}");
    assert!(!redacted.contains("dy_88201"), "{redacted}");
    assert!(!redacted.contains("张小三"), "{redacted}");
    assert!(!redacted.contains("admin_hz01"), "{redacted}");
    // Placeholder words stay untouched.
    assert!(redacted.contains("微信昵称：无，抖音昵称：暂无。"), "{redacted}");

    // Round-trip restore must be lossless.
    let restored = restore_document("d", redacted, &out.global_mappings, true);
    assert_eq!(restored.restored_text, content);

    // Turning off license_plate and social_account leaves them intact without suspect noise.
    let off = RuleConfig { license_plate: false, social_account: false, ..RuleConfig::default() };
    let off_out = redact_batch(&docs, &[], &[], &off, false);
    assert!(off_out.results[0].redacted_text.contains("浙A12345"));
    assert!(off_out.results[0].redacted_text.contains("粤DD12345"));
    assert!(off_out.results[0].redacted_text.contains("微信昵称：山川湖海"));
    assert!(off_out.results[0].redacted_text.contains("登录名：admin_hz01"));
}

#[test]
fn feedback_34_region_org_suffix_merge_and_boundaries() {
    use wuming_redaction_lib::redactor::engine::apply_mappings_safely;

    // 0. Legacy settings.json without `regionMergeOrgSuffix` inherits `org` (true by default, false when org=false).
    let legacy: RuleConfig = serde_json::from_str(r#"{"regionAdmin":true,"regionTown":true}"#).unwrap();
    assert!(legacy.region_merge_org_suffix);
    let legacy_org_off: RuleConfig = serde_json::from_str(r#"{"org":false}"#).unwrap();
    assert!(!legacy_org_off.region_merge_org_suffix);
    assert!(RuleConfig::default().region_merge_org_suffix);

    let dict = parse_dict_dsl(
        concat!(
            "昆明市 => 区\n",
            "大理白族自治州 | 大理州 => 区\n",
            "云南省 => 区\n",
            "楚雄彝族自治州 => 区\n",
            "永仁县 => 区\n",
            "莲池乡 => 区"
        ),
        &HashSet::new(),
    );
    let content = concat!(
        "莫停之科技有限公司\n",
        "昆明市官渡区\n",
        "大理州人民政府\n",
        "昆明市关度区\n",
        "云南省楚雄彝族自治州永仁县莲池乡\n",
        "云南省楚雄彝族自治州永仁县莲池乡人民政府"
    );
    let docs = [DocInput { table_fields: None,
        id: "fb34".into(),
        name: "云南省楚雄彝族自治州永仁县莲池乡人民政府汇报.docx".into(),
        content: content.into(),
    }];

    // 1. Explicitly OFF: preserves region + plain suffix and alias linking.
    let off_cfg = RuleConfig {
        region_merge_org_suffix: false,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let off_out = redact_batch(&docs, &[], &dict, &off_cfg, false);
    let off_lines: Vec<&str> = off_out.results[0].redacted_text.lines().collect();
    assert_eq!(off_lines[1], "〔区01〕");
    assert_eq!(off_lines[2], "〔区02a〕人民政府");
    assert_eq!(off_lines[3], "〔区03〕关度区");
    assert_eq!(off_lines[4], "〔区04〕");
    assert_eq!(off_lines[5], "〔区04〕人民政府");
    assert_eq!(off_out.results[0].redacted_name_stem, "〔区04〕人民政府汇报");

    // 2. Enabled (ON) with `org: true`: upgrades exact regions + high-confidence gov suffixes to Org.
    let on_cfg = RuleConfig {
        region_merge_org_suffix: true,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let on_out = redact_batch(&docs, &[], &dict, &on_cfg, false);
    let on_res = &on_out.results[0];
    let on_lines: Vec<&str> = on_res.redacted_text.lines().collect();
    assert_eq!(on_lines[0], "〔企01〕");
    assert_eq!(on_lines[1], "〔区01〕");
    assert_eq!(on_lines[2], "〔企02〕");
    assert_eq!(on_lines[3], "〔区02〕关度区");
    assert_eq!(on_lines[4], "〔区03〕");
    assert_eq!(on_lines[5], "〔企03〕");
    assert_eq!(on_res.redacted_name_stem, "〔企03〕汇报");

    // Round-trip restore must be 100% lossless.
    let restored = restore_document("fb34", &on_res.redacted_text, &on_out.global_mappings, true);
    assert_eq!(restored.restored_text, content);

    // Office export (`apply_mappings_safely`) must keep line 5 as region and line 6 as merged org.
    let exported = apply_mappings_safely(content, &on_out.global_mappings, &on_cfg, &HashSet::new());
    let exported_lines: Vec<&str> = exported.lines().collect();
    assert_eq!(exported_lines[0], "〔企01〕");
    assert_eq!(exported_lines[2], "〔企02〕");
    assert_eq!(exported_lines[4], "〔区03〕");
    assert_eq!(exported_lines[5], "〔企03〕");

    // 3. Orthogonal: `region_merge_adjacent: false` + `region_merge_org_suffix: true` merges leaf region + suffix.
    let leaf_cfg = RuleConfig {
        region_merge_adjacent: false,
        region_merge_org_suffix: true,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let leaf_out = redact_batch(
        &[DocInput { table_fields: None,
            id: "leaf".into(),
            name: "leaf.txt".into(),
            content: "云南省楚雄彝族自治州永仁县莲池乡人民政府".into(),
        }],
        &[],
        &dict,
        &leaf_cfg,
        false,
    );
    assert_eq!(leaf_out.results[0].redacted_text, "〔区01〕〔区02〕〔区03〕〔企01〕");

    // 4. `org: false` with `region_merge_org_suffix: true` keeps public-org recognition independent
    //    (turning off the top-bar「单位」group sets both `org` and `region_merge_org_suffix` to false).
    let both_off_cfg = RuleConfig {
        org: false,
        region_merge_org_suffix: false,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let both_off_out = redact_batch(&docs, &[], &dict, &both_off_cfg, false);
    let both_off_lines: Vec<&str> = both_off_out.results[0].redacted_text.lines().collect();
    assert_eq!(both_off_lines[2], "〔区02a〕人民政府");
    assert_eq!(both_off_lines[5], "〔区04〕人民政府");

    // 5. Departments, public institutions, tail extensions, and negative/boundary matrix.
    let b_dict = parse_dict_dsl(
        "昆明市 => 城\n昆明市人民政府 => 企\n华东 => 区",
        &HashSet::new(),
    );
    let b_content = concat!(
        "A: 云南省人民政府办公厅\n",
        "B: 永仁县财政局办公室\n",
        "C: 昆明市官渡区人民法院\n",
        "D: 楚雄彝族自治州疾控中心\n",
        "E: 昆明市企业代表\n",
        "F: 云南省银行从业协会\n",
        "G: 永仁县党委、政府\n",
        "H: 云南省昆明市人民政府\n",
        "I: 华东人民政府\n",
        "J: 永仁县、政府"
    );
    let b_out = redact_batch(
        &[DocInput { table_fields: None, id: "b".into(), name: "b.txt".into(), content: b_content.into() }],
        &[],
        &b_dict,
        &on_cfg,
        false,
    );
    let b_lines: Vec<&str> = b_out.results[0].redacted_text.lines().collect();
    assert_eq!(b_lines[0], "A: 〔企01〕", "gov + 办公厅: {b_lines:?}");
    assert_eq!(b_lines[1], "B: 〔企02〕", "dept + 办公室: {b_lines:?}");
    assert_eq!(b_lines[2], "C: 〔城01〕〔企03〕", "custom_code 城 preserved while 官渡区人民法院 merges: {b_lines:?}");
    assert_eq!(b_lines[3], "D: 〔企04〕", "public institution: {b_lines:?}");
    assert_eq!(b_lines[4], "E: 〔城01〕企业代表", "generic 企业 must not merge: {b_lines:?}");
    assert_eq!(b_lines[5], "F: 〔区01〕银行从业协会", "generic 银行 must not merge: {b_lines:?}");
    assert_eq!(b_lines[6], "G: 〔企05〕、政府", "bare region + 党委 now merges cleanly while punctuation stops 政府: {b_lines:?}");
    assert_eq!(b_lines[7], "H: 〔区01〕〔企06〕", "existing dict org span must not be overwritten: {b_lines:?}");
    assert_eq!(b_lines[8], "I: 〔区02〕人民政府", "generic region without admin level must not merge: {b_lines:?}");
    assert_eq!(b_lines[9], "J: 〔区03〕、政府", "punctuation-separated 政府 must not merge: {b_lines:?}");

    // 6. Whitelist protects full org, while bare-suffix whitelist only protects standalone suffix.
    let wl_full = vec!["北京市人民政府".to_string()];
    let wl_out = redact_batch(
        &[DocInput { table_fields: None, id: "w1".into(), name: "w1.txt".into(), content: "北京市人民政府".into() }],
        &wl_full,
        &[],
        &on_cfg,
        false,
    );
    assert_eq!(wl_out.results[0].redacted_text, "北京市人民政府");

    let wl_suf = vec!["人民政府".to_string()];
    let wl_suf_out = redact_batch(
        &[DocInput { table_fields: None, id: "w2".into(), name: "w2.txt".into(), content: "北京市人民政府".into() }],
        &wl_suf,
        &[],
        &on_cfg,
        false,
    );
    assert_eq!(wl_suf_out.results[0].redacted_text, "〔企01〕");

    let wl_mid = vec!["永仁县".to_string()];
    let wl_mid_out = redact_batch(
        &[DocInput { table_fields: None, id: "w3".into(), name: "w3.txt".into(), content: "楚雄彝族自治州永仁县莲池乡人民政府".into() }],
        &wl_mid,
        &dict,
        &on_cfg,
        false,
    );
    assert_eq!(wl_mid_out.results[0].redacted_text, "〔区01〕永仁县〔企01〕");

    // 7. Custom tag `城` alone followed by `人民政府` must NOT merge.
    let custom_out = redact_batch(
        &[DocInput { table_fields: None, id: "c".into(), name: "c.txt".into(), content: "昆明市人民政府".into() }],
        &[],
        &parse_dict_dsl("昆明市 => 城", &HashSet::new()),
        &on_cfg,
        false,
    );
    assert_eq!(custom_out.results[0].redacted_text, "〔城01〕人民政府");
}

#[test]
fn test_feedback_35_36_bare_suffix_whitelist_and_adjacent_dict_org_merge() {
    let on_cfg = RuleConfig {
        region_merge_adjacent: true,
        region_merge_org_suffix: true,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };

    // Default whitelist contains `发改委`/`国资委`; user added `审计局`/`财政局` to both whitelist and dict.
    let whitelist: Vec<String> = ["发改委", "国资委", "审计局", "财政局"]
        .into_iter()
        .map(String::from)
        .collect();
    let dict = parse_dict_dsl(
        "大理白族自治州 | 大理州 => 区\n审计局 => 企\n财政局 => 企\n华东能源集团有限公司 => 企",
        &HashSet::new(),
    );

    let text = concat!(
        "云南省楚雄彝族自治州永仁县莲池乡人民政府\n",
        "丽江市宁蒗彝族自治县宁利乡人民政府\n",
        "丽江市宁蒗彝族自治县审计局\n",
        "丽江市宁蒗彝族自治县财政局\n",
        "大理州审计局\n",
        "云南省发改委\n",
        "昆明市国资委\n",
        "请财政局、审计局协助复核\n",
        "根据发改委最新通知执行\n",
        "赴云南省华东能源集团有限公司调研"
    );

    let out = redact_batch(
        &[DocInput { table_fields: None,
            id: "fb35-36".into(),
            name: "fb35-36.txt".into(),
            content: text.into(),
        }],
        &whitelist,
        &dict,
        &on_cfg,
        false,
    );
    let lines: Vec<&str> = out.results[0].redacted_text.lines().collect();
    assert_eq!(lines[0], "〔企01〕", "莲池乡人民政府: {lines:?}");
    assert_eq!(lines[1], "〔企02〕", "宁利乡人民政府: {lines:?}");
    assert_eq!(lines[2], "〔企03〕", "宁蒗审计局 merged: {lines:?}");
    assert_eq!(lines[3], "〔企04〕", "宁蒗财政局 merged: {lines:?}");
    assert_eq!(lines[4], "〔企05〕", "大理州审计局 merged: {lines:?}");
    assert_eq!(lines[5], "〔企06〕", "云南省发改委 merged despite default wl: {lines:?}");
    assert_eq!(lines[6], "〔企07〕", "昆明市国资委 merged despite default wl: {lines:?}");
    assert_eq!(lines[7], "请财政局、审计局协助复核", "standalone whitelisted suffix protected: {lines:?}");
    assert_eq!(lines[8], "根据发改委最新通知执行", "standalone default wl protected: {lines:?}");
    assert_eq!(lines[9], "赴〔区01〕〔企08〕调研", "company must not merge with region: {lines:?}");

    // Export safety check via apply_mappings_safely
    let wl_set: HashSet<String> = whitelist.into_iter().collect();
    let exported = apply_mappings_safely(
        "丽江市宁蒗彝族自治县审计局与大理州审计局联合印发，请财政局、审计局协助复核。",
        &out.results[0].mappings,
        &on_cfg,
        &wl_set,
    );
    assert_eq!(exported, "〔企03〕与〔企05〕联合印发，请财政局、审计局协助复核。");

    // When `审计局 => 企` is NOT shadowed by whitelist, adjacent dict Org suffix is absorbed cleanly!
    let clean_wl: Vec<String> = ["发改委", "国资委"].into_iter().map(String::from).collect();
    let out_absorbed = redact_batch(
        &[DocInput { table_fields: None,
            id: "fb35-abs".into(),
            name: "fb35-abs.txt".into(),
            content: "丽江市宁蒗彝族自治县审计局、丽江市宁蒗彝族自治县财政局、请审计局协助".into(),
        }],
        &clean_wl,
        &dict,
        &on_cfg,
        false,
    );
    assert_eq!(
        out_absorbed.results[0].redacted_text,
        "〔企01〕、〔企02〕、请〔企03〕协助",
        "adjacent dict Org suffix must absorb into merged org"
    );
    assert_eq!(
        out_absorbed.results[0]
            .mappings
            .iter()
            .find(|m| m.orig == "丽江市宁蒗彝族自治县审计局")
            .map(|m| m.source),
        Some(MatchSource::Dict),
        "merged span preserves Dict source priority for Office export"
    );
}

#[test]
fn feedback_42_43_universal_public_org_engine_and_docx_export() {
    use std::io::Write;
    use wuming_redaction_lib::formats::audit::audit_exported_file;
    use wuming_redaction_lib::formats::docx::{read_docx_text, transform_docx_file_with_full_options};
    use wuming_redaction_lib::formats::OfficeTransformOptions;
    use wuming_redaction_lib::redactor::engine::apply_mappings_safely;

    // 1. Exact reproduction of Feedback #42 screenshots:
    //    `region_admin = false, region_town = false`, user dict has region terms & fragmented org terms.
    let fb42_dict = parse_dict_dsl(
        concat!(
            "中国共产党 => 企\n",
            "委员会宣传部 => 企\n",
            "云南省 => 区\n",
            "楚雄彝族自治州 | 楚雄州 => 区\n",
            "永仁县 => 区\n",
            "楚雄市 => 区\n",
            "龙川镇 => 区"
        ),
        &HashSet::new(),
    );
    let fb42_cfg = RuleConfig {
        region_admin: false,
        region_town: false,
        region_merge_org_suffix: true,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let fb42_content = concat!(
        "中国共产党云南省委员会宣传部\n",
        "中国共产党楚雄彝族自治州委员会宣传部\n",
        "中国共产党永仁县委员会宣传部\n",
        "中共云南省委宣传部\n",
        "中共楚雄州委宣传部\n",
        "中共永仁县委宣传部\n",
        "中国共产党楚雄市龙川镇委员会\n",
        "中共楚雄市龙川镇党委"
    );
    let fb42_docs = [DocInput { table_fields: None,
        id: "fb42".into(),
        name: "中共云南省委宣传部汇报材料.docx".into(),
        content: fb42_content.into(),
    }];
    let fb42_out = redact_batch(&fb42_docs, &[], &fb42_dict, &fb42_cfg, false);
    let fb42_lines: Vec<&str> = fb42_out.results[0].redacted_text.lines().collect();
    assert_eq!(
        fb42_lines,
        vec![
            "〔企01〕",
            "〔企02〕",
            "〔企03〕",
            "〔企04〕",
            "〔企05〕",
            "〔企06〕",
            "〔企07〕",
            "〔企08〕",
        ],
        "All 8 Feedback #42 party org cases must merge into single Org tokens: {fb42_lines:?}"
    );
    // Filename stem reuses the allocated token for `中共云南省委宣传部`.
    assert_eq!(fb42_out.results[0].redacted_name_stem, "〔企04〕汇报材料");
    // Promoted spans that absorbed Dict fragments must preserve Dict priority for export safety.
    assert_eq!(
        fb42_out.global_mappings
            .iter()
            .find(|m| m.orig == "中国共产党云南省委员会宣传部")
            .map(|m| m.source),
        Some(MatchSource::Dict)
    );
    let fb42_restored = restore_document(
        "fb42",
        &fb42_out.results[0].redacted_text,
        &fb42_out.global_mappings,
        true,
    );
    assert_eq!(fb42_restored.restored_text, fb42_content);

    // 2. Decoupling test: `region_admin = false, region_town = false` + EMPTY dictionary.
    //    Public orgs across all 8 sectors + all 19 Feedback #43 suffixes + short names MUST redact
    //    to 〔企XX〕, while bare standalone regions in the same document stay completely plain!
    let all_19_and_sectors = concat!(
        "中国共产党永仁县委员会办公室\n",
        "中国共产党永仁县委员会组织部\n",
        "中国共产党永仁县委员会宣传部\n",
        "中国共产党永仁县委员会统一战线工作部\n",
        "中国共产党永仁县委员会政法委员会\n",
        "中国共产党永仁县委员会政策研究室\n",
        "中国共产党永仁县委员会网络安全和信息化委员会办公室\n",
        "中国共产党永仁县委员会机构编制委员会办公室\n",
        "中国共产党永仁县委员会机关工作委员会\n",
        "中国共产党云南省委员会省直机关工作委员会\n",
        "中国共产党楚雄彝族自治州委员会州直机关工作委员会\n",
        "中国共产党永仁县委员会县直机关工作委员会\n",
        "中共云南省委省直机关工委\n",
        "中共永仁县委县直机关工委\n",
        "云南省直机关工作委员会\n",
        "中共云南省直机关工作委员会\n",
        "楚雄州直机关工作委员会\n",
        "永仁县直机关工作委员会\n",
        "中共云南省直属机关工作委员会\n",
        "永仁县直机关工委\n",
        "中国共产党永仁县委员会机要和保密局\n",
        "中国共产党永仁县委员会巡察工作领导小组办公室\n",
        "中国共产党永仁县委员会老干部局\n",
        "中国共产党永仁县委员会全面深化改革委员会办公室\n",
        "中国共产党永仁县委员会国家安全委员会办公室\n",
        "中国共产党永仁县委员会财经委员会办公室\n",
        "中国共产党永仁县委员会外事工作委员会办公室\n",
        "中国共产党永仁县委员会审计委员会办公室\n",
        "中国共产党永仁县委员会教育工作领导小组秘书组\n",
        "中国共产党永仁县委员会巡视工作联络办公室\n",
        "中共楚雄州委宣传部\n",
        "中共永仁县莲池乡党委\n",
        "中共龙川镇党委\n",
        "中国共产党龙川镇委员会\n",
        "中共楚雄市鹿城街道党工委\n",
        "中国共产党楚雄市鹿城街道工作委员会\n",
        "中共云南省委社会工作部\n",
        "中共云南省委办公厅\n",
        "中共云南省纪委\n",
        "中共永仁县纪委监委\n",
        "中共云南省委党校\n",
        "中共永仁县委信访局\n",
        "云南省委宣传部\n",
        "楚雄州委组织部\n",
        "永仁县委办公室\n",
        "龙川镇党委\n",
        "云南省人大常委会法制工作委员会\n",
        "永仁县人民政府防汛抗旱指挥部办公室\n",
        "中国人民政治协商会议云南省委员会提案委员会\n",
        "政协云南省委员会办公厅\n",
        "民盟云南省委员会\n",
        "共青团永仁县委员会\n",
        "国家税务总局楚雄市税务局\n",
        "中国人民银行云南省分行\n",
        "散落裸地名：云南省楚雄彝族自治州永仁县莲池乡和楚雄州均不脱敏。"
    );
    let decoupled_out = redact_batch(
        &[DocInput { table_fields: None,
            id: "decoupled".into(),
            name: "decoupled.txt".into(),
            content: all_19_and_sectors.into(),
        }],
        &[],
        &[],
        &fb42_cfg,
        false,
    );
    let d_lines: Vec<&str> = decoupled_out.results[0].redacted_text.lines().collect();
    assert_eq!(d_lines.len(), 55);
    for (idx, line) in d_lines[..54].iter().enumerate() {
        assert!(
            line.starts_with("〔企") && line.ends_with('〕'),
            "Line {idx} should be a single 〔企XX〕 token, got: {line}"
        );
    }
    assert_eq!(
        d_lines[54],
        "散落裸地名：云南省楚雄彝族自治州永仁县莲池乡和楚雄州均不脱敏。",
        "Unabsorbed bare regions must remain untouched when 地域 0/2 is off"
    );
    let decoupled_restored = restore_document(
        "decoupled",
        &decoupled_out.results[0].redacted_text,
        &decoupled_out.global_mappings,
        true,
    );
    assert_eq!(decoupled_restored.restored_text, all_19_and_sectors);

    // 3. Zero-false-positive & clause-boundary guard matrix (with region_admin & region_town ON).
    let on_cfg = RuleConfig { keep_entity_suffix: false, ..RuleConfig::default() };
    let guard_content = concat!(
        "1. 北京市办公室与上海市研究室（另含北京办公室）\n",
        "2. 云南省委托第三方评估\n",
        "3. 永仁县委派工作组核查\n",
        "4. 昆明市委任干部\n",
        "5. 永仁县委员代表发言\n",
        "6. 中国共产党云南省委员会召开安全生产委员会会议\n",
        "7. 云南省人民政府关于成立防汛抗旱指挥部的通知\n",
        "8. 请办公室、宣传部、组织部、党委、委员会落实\n",
        "9. 老乡党聚会活动"
    );
    let guard_out = redact_batch(
        &[DocInput { table_fields: None,
            id: "guard".into(),
            name: "guard.txt".into(),
            content: guard_content.into(),
        }],
        &[],
        &[],
        &on_cfg,
        false,
    );
    let g_lines: Vec<&str> = guard_out.results[0].redacted_text.lines().collect();
    assert_eq!(g_lines[0], "1. 〔区01〕办公室与〔区02〕研究室（另含北京办公室）", "Beijing/Shanghai office must not become Org: {g_lines:?}");
    assert_eq!(g_lines[1], "2. 〔区03〕委托第三方评估", "委托 must not merge 委: {g_lines:?}");
    assert_eq!(g_lines[2], "3. 〔区04〕委派工作组核查", "委派 must not merge 委: {g_lines:?}");
    assert_eq!(g_lines[3], "4. 〔区05〕委任干部", "委任 must not merge 委: {g_lines:?}");
    assert_eq!(g_lines[4], "5. 〔区04〕委员代表发言", "委员 must not merge 委: {g_lines:?}");
    assert_eq!(g_lines[5], "6. 〔企01〕召开安全生产委员会会议", "Slot 4B must stop before 召开: {g_lines:?}");
    assert_eq!(g_lines[6], "7. 〔企02〕关于成立防汛抗旱指挥部的通知", "Slot 4B must stop before 关于: {g_lines:?}");
    assert_eq!(g_lines[7], "8. 请办公室、宣传部、组织部、党委、委员会落实", "Standalone suffixes untouched: {g_lines:?}");
    assert_eq!(g_lines[8], "9. 老乡党聚会活动", "Dialect 乡党 untouched: {g_lines:?}");

    // 4. Symmetric whitelist guard: generic prefix/suffix whitelist protects standalone without blocking full org.
    let sym_wl: Vec<String> = ["中国共产党", "宣传部", "办公室", "中共楚雄州委宣传部"]
        .into_iter()
        .map(String::from)
        .collect();
    let sym_text = "中国共产党云南省委员会宣传部、中共楚雄州委宣传部；中国共产党领导下请宣传部和办公室落实。";
    let sym_out = redact_batch(
        &[DocInput { table_fields: None,
            id: "sym".into(),
            name: "sym.txt".into(),
            content: sym_text.into(),
        }],
        &sym_wl,
        &[],
        &fb42_cfg,
        false,
    );
    assert_eq!(
        sym_out.results[0].redacted_text,
        "〔企01〕、中共楚雄州委宣传部；中国共产党领导下请宣传部和办公室落实。",
        "Symmetric whitelist must allow full org while protecting standalone generic prefix/suffix & full-org whitelist"
    );

    // 5. DOCX cross-<w:t>-run export + nested Dict region/prefix co-occurrence + zero-residual audit + lossless restore.
    let nested_dict = parse_dict_dsl("云南省 => 区\n中国共产党 => 企", &HashSet::new());
    let nested_doc = "中国共产党云南省委员会宣传部在云南省开展调研，贯彻中国共产党工作要求。";
    let nested_out = redact_batch(
        &[DocInput { table_fields: None,
            id: "docx".into(),
            name: "docx.docx".into(),
            content: nested_doc.into(),
        }],
        &[],
        &nested_dict,
        &on_cfg,
        false,
    );
    assert_eq!(
        nested_out.results[0].redacted_text,
        "〔企01〕在〔区01〕开展调研，贯彻〔企02〕工作要求。"
    );

    // Build a minimal real .docx whose paragraph splits `中国共产党云南省委员会宣传部` across 4 XML runs.
    let tmp_dir = std::env::temp_dir().join(format!("wuming_fb42_docx_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp_dir);
    let src_docx = tmp_dir.join("input.docx");
    let dst_docx = tmp_dir.join("output.docx");
    {
        let file = std::fs::File::create(&src_docx).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();
        zip.start_file("[Content_Types].xml", opts).unwrap();
        zip.write_all(br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>"#).unwrap();
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(
            concat!(
                r#"<?xml version="1.0" encoding="UTF-8"?>"#,
                r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>"#,
                r#"<w:r><w:t>中国共产党</w:t></w:r>"#,
                r#"<w:r><w:t>云南省</w:t></w:r>"#,
                r#"<w:r><w:t>委员会</w:t></w:r>"#,
                r#"<w:r><w:t>宣传部在云南省开展调研，贯彻中国共产党工作要求。</w:t></w:r>"#,
                r#"</w:p></w:body></w:document>"#
            )
            .as_bytes(),
        )
        .unwrap();
        zip.finish().unwrap();
    }

    let empty_wl = HashSet::new();
    let replacer = |s: &str| apply_mappings_safely(s, &nested_out.global_mappings, &on_cfg, &empty_wl);
    let stats = transform_docx_file_with_full_options(
        &src_docx,
        &dst_docx,
        &replacer,
        OfficeTransformOptions::for_redaction(true),
    )
    .expect("export docx");
    let exported_text = read_docx_text(&dst_docx).expect("read exported docx");
    assert_eq!(
        exported_text.trim(),
        "〔企01〕在〔区01〕开展调研，贯彻〔企02〕工作要求。",
        "Cross-run DOCX export must replace nested party org cleanly without tearing"
    );

    let audit = audit_exported_file(&dst_docx, &nested_out.global_mappings, &empty_wl, stats);
    assert!(
        audit.residuals.is_empty(),
        "Post-export audit must report 0 residuals, got: {:?}",
        audit.residuals
    );

    let restored_docx = restore_document("docx", exported_text.trim(), &nested_out.global_mappings, true);
    assert_eq!(restored_docx.restored_text, nested_doc);

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[test]
fn gov_org_suffixes_half_word_fix_brackets_and_guards_end_to_end() {
    let cfg = RuleConfig {
        region_admin: false,
        region_town: false,
        region_merge_org_suffix: true,
        ..RuleConfig::default()
    };

    let text = concat!(
        "楚雄彝族自治州人民政府金融办公室、",
        "楚雄彝族自治州人民政府新闻办公室、",
        "楚雄彝族自治州人民政府侨务办公室、",
        "楚雄彝族自治州人民政府扶贫开发办公室、",
        "楚雄彝族自治州新闻出版（版权）局、",
        "楚雄彝族自治州中（彝）医药管理局、",
        "楚雄彝族自治州住房公积金管理中心、",
        "楚雄彝族自治州广播电视台、",
        "楚雄彝族自治州档案局、",
        "楚雄彝族自治州教育体育局、",
        "楚雄彝族自治州民族宗教事务委员会、",
        "楚雄彝族自治州广播电视局、",
        "楚雄彝族自治州粮食和物资储备局、",
        "楚雄彝族自治州无线电管理办公室、",
        "楚雄彝族自治州人民防空办公室、",
        "楚雄彝族自治州知识产权局、",
        "楚雄彝族自治州公共资源交易管理局、",
        "楚雄彝族自治州地方志办公室、",
        "楚雄彝族自治州行政管理干部学校、",
        "楚雄彝族自治州人民政府接待处，",
        "另在北京办公室、上海购物中心、云南省多处和云南省布局不触发误报。"
    );

    let out = redact_batch(
        &[DocInput { table_fields: None,
            id: "gov".into(),
            name: "gov.txt".into(),
            content: text.into(),
        }],
        &[],
        &[],
        &cfg,
        false,
    );
    let redacted = &out.results[0].redacted_text;

    assert!(!redacted.contains("〕公室") && !redacted.contains("〕公厅"), "half-word split residue found in: {redacted}");
    assert!(!redacted.contains("新闻出版（版权）局"));
    assert!(!redacted.contains("中（彝）医药管理局"));
    assert!(!redacted.contains("住房公积金管理中心"));
    assert!(!redacted.contains("楚雄彝族自治州"));
    assert_eq!(out.global_mappings.len(), 20, "expected 20 org mappings, got: {:?}", out.global_mappings);
    assert!(redacted.contains("北京办公室"));
    assert!(redacted.contains("上海购物中心"));
    assert!(redacted.contains("云南省多处"));
    assert!(redacted.contains("云南省布局"));

    let restored = restore_document("gov", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text);
}

#[test]
fn feedback_71_synthetic_party_committee_pipeline_and_lossless_restore() {
    let cfg = RuleConfig {
        redaction_mode: wuming_redaction_lib::domain::RedactionMode::Synthetic,
        keep_entity_suffix: true,
        region_admin: true,
        region_town: true,
        region_merge_org_suffix: true,
        ..RuleConfig::default()
    };
    let text = concat!(
        "楚雄州党政机构和直属事业单位设置及机构简称\n",
        "一、州委机关\n",
        "中国共产党楚雄彝族自治州纪律检查委员会 楚雄彝族自治州监察委员会机关\n",
        "中国共产党楚雄彝族自治州委员会办公室\n",
        "中国共产党楚雄彝族自治州委员会组织部\n",
        "中国共产党楚雄彝族自治州委员会宣传部\n",
        "中国共产党楚雄彝族自治州委员会统一战线工作部\n",
        "中国共产党楚雄彝族自治州委员会政法委员会\n",
        "中国共产党楚雄彝族自治州委员会政策研究室\n",
        "中国共产党楚雄彝族自治州委员会网络安全和信息化委员会办公室\n",
        "中国共产党楚雄彝族自治州委员会机构编制委员会办公室\n",
        "中共楚雄州委办公室\n",
        "中共楚雄州委组织部\n",
        "中共楚雄州委宣传部\n",
        "楚雄州委政法委\n",
        "楚雄州委网信办\n",
        "楚雄州委编办\n",
    );
    let out = redact_batch(
        &[DocInput { table_fields: None,
            id: "fb71".into(),
            name: "fb71.txt".into(),
            content: text.into(),
        }],
        &[],
        &[],
        &cfg,
        false,
    );
    let redacted = &out.results[0].redacted_text;
    assert!(!redacted.contains("楚雄"), "leaked 楚雄 in: {redacted}");
    assert!(!redacted.contains("彝族"), "leaked 彝族 in: {redacted}");

    let cx_reg_tok = out
        .global_mappings
        .iter()
        .find(|m| m.orig == "楚雄州")
        .expect("missing 楚雄州 mapping")
        .token
        .clone();
    let cx_base = cx_reg_tok.strip_suffix('州').unwrap();

    for expected_orig in [
        "中国共产党楚雄彝族自治州纪律检查委员会",
        "楚雄彝族自治州监察委员会",
        "中国共产党楚雄彝族自治州委员会办公室",
        "中国共产党楚雄彝族自治州委员会组织部",
        "中国共产党楚雄彝族自治州委员会宣传部",
        "中国共产党楚雄彝族自治州委员会统一战线工作部",
        "中国共产党楚雄彝族自治州委员会政法委员会",
        "中国共产党楚雄彝族自治州委员会政策研究室",
        "中国共产党楚雄彝族自治州委员会网络安全和信息化委员会办公室",
        "中国共产党楚雄彝族自治州委员会机构编制委员会办公室",
    ] {
        let m = out
            .global_mappings
            .iter()
            .find(|m| m.orig == expected_orig)
            .unwrap_or_else(|| panic!("missing mapping for {expected_orig}"));
        assert!(
            m.token.contains(&format!("{cx_base}自治州")),
            "{expected_orig} -> {} must share region `{cx_base}自治州`",
            m.token
        );
        if expected_orig.starts_with("中国共产党") {
            assert!(
                m.token.starts_with("中国共产党"),
                "{expected_orig} -> {} lost prefix",
                m.token
            );
        }
        let suffix_after_region = expected_orig.split_once("自治州").unwrap().1;
        assert!(
            m.token.ends_with(suffix_after_region),
            "{expected_orig} -> {} lost body/dept `{suffix_after_region}`",
            m.token
        );
    }

    let restored = restore_document("fb71", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text, "restore mismatch");
}

#[test]
fn feedback_78_general_orgs_auto_redacted_with_suffix_and_branch_fidelity() {
    let text = concat!(
        "永定镇人民政府办公室\n",
        "维的乡财政所\n",
        "永定镇卫生院\n",
        "大把关村委会\n",
        "大把关村民委员会\n",
        "彝海街道小河口社区\n",
        "可以坐24路公交车到楚雄万和医院\n",
        "楚雄复明眼科医院\n",
        "楚雄长生肾脏病医院\n",
        "楚雄民康医院\n",
        "我在楚雄日报社上班\n",
        "到了中国人民健康保险股份有限公司云南分公司附近\n",
        "大姚博爱医院\n",
        "广通传染病医院\n",
        "南华精神病医院\n",
        "反例：三甲医院、公立医院、大学生、银行卡、学院派、地方日报社、商业银行、普通大学。\n",
    );

    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        keep_entity_suffix: true,
        ..RuleConfig::default()
    };
    let out = redact_batch(
        &[DocInput { table_fields: None,
            id: "fb78".into(),
            name: "测试文稿.docx".into(),
            content: text.into(),
        }],
        &[],
        &[],
        &cfg,
        false,
    );
    let res = &out.results[0];
    let suspects: Vec<_> = res
        .segments
        .iter()
        .filter_map(|s| match s {
            RedactedSegment::Suspect { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert!(suspects.is_empty(), "expected zero suspects, got {suspects:?}");

    let expected_orgs = [
        ("永定镇人民政府办公室", "人民政府办公室"),
        ("维的乡财政所", "财政所"),
        ("永定镇卫生院", "卫生院"),
        ("大把关村委会", "村委会"),
        ("大把关村民委员会", "村民委员会"),
        ("楚雄万和医院", "医院"),
        ("楚雄复明眼科医院", "眼科医院"),
        ("楚雄长生肾脏病医院", "肾脏病医院"),
        ("楚雄民康医院", "医院"),
        ("楚雄日报社", "日报社"),
        ("中国人民健康保险股份有限公司云南分公司", "分公司"),
        ("大姚博爱医院", "医院"),
        ("广通传染病医院", "传染病医院"),
        ("南华精神病医院", "精神病医院"),
    ];
    for (orig, want_suffix) in expected_orgs {
        let m = out
            .global_mappings
            .iter()
            .find(|m| m.orig == orig)
            .unwrap_or_else(|| panic!("missing auto-redacted mapping for {orig}"));
        assert_eq!(m.category, EntityCategory::Org, "{orig} category");
        assert!(
            m.token.ends_with(want_suffix),
            "{orig} -> {} must keep suffix `{want_suffix}`",
            m.token
        );
        assert!(!res.redacted_text.contains(orig), "orig `{orig}` leaked in redacted text");
    }

    // Structural fidelity for branch company: parent `股份有限公司` + synthetic region + `分公司`
    let branch_tok = &out
        .global_mappings
        .iter()
        .find(|m| m.orig == "中国人民健康保险股份有限公司云南分公司")
        .unwrap()
        .token;
    assert!(
        branch_tok.contains("健康保险股份有限公司") && branch_tok.ends_with("分公司"),
        "branch org synthetic token must keep industry+parent+branch structure, got: {branch_tok}"
    );
    assert!(
        !branch_tok.contains("中国") && !branch_tok.contains("人民") && !branch_tok.contains("云南"),
        "branch org synthetic token leaked real segments: {branch_tok}"
    );

    // Anti-FP prose must remain untouched
    assert!(
        res.redacted_text
            .contains("反例：三甲医院、公立医院、大学生、银行卡、学院派、地方日报社、商业银行、普通大学。"),
        "generic prose was falsely redacted: {}",
        res.redacted_text
    );

    // Placeholder + keep_entity_suffix mode
    let ph_cfg = RuleConfig {
        redaction_mode: RedactionMode::Placeholder,
        keep_entity_suffix: true,
        ..RuleConfig::default()
    };
    let ph_out = redact_batch(
        &[DocInput { table_fields: None,
            id: "fb78-ph".into(),
            name: "测试文稿.docx".into(),
            content: text.into(),
        }],
        &[],
        &[],
        &ph_cfg,
        false,
    );
    for (orig, want_suffix) in [
        ("楚雄复明眼科医院", "眼科医院"),
        ("楚雄长生肾脏病医院", "肾脏病医院"),
        ("楚雄日报社", "日报社"),
        ("中国人民健康保险股份有限公司云南分公司", "分公司"),
    ] {
        let m = ph_out
            .global_mappings
            .iter()
            .find(|m| m.orig == orig)
            .unwrap_or_else(|| panic!("missing placeholder mapping for {orig}"));
        assert!(
            m.token.ends_with(want_suffix),
            "placeholder {orig} -> {} must end with `{want_suffix}`",
            m.token
        );
    }

    // Lossless restore roundtrip
    let restored = restore_document("fb78", &res.redacted_text, &out.global_mappings, true);
    assert_eq!(restored.restored_text, text, "synthetic restore mismatch");
    let ph_restored = restore_document("fb78-ph", &ph_out.results[0].redacted_text, &ph_out.global_mappings, false);
    assert_eq!(ph_restored.restored_text, text, "placeholder restore mismatch");
}

#[test]
fn feedback_82_multilevel_address_and_grassroots_synthetic_fidelity() {
    let text = concat!(
        "永仁县永定镇电子村委会\n",
        "大洋市彝海街道团山路198号龙和小区\n",
        "另据永仁县与大洋市通报，居住在龙和小区，龙和小区居委会协助登记。\n",
        "云南省楚雄彝族自治州永仁县莲池乡大把关村民委员会\n",
        "浙江省杭州市西湖区文三路388号翠湖花园3栋2单元501室\n",
        "成都市锦江区百花巷12-3号建国大厦A座1201室\n",
        "翠湖花园3栋2单元501室\n",
        "中国人民健康保险股份有限公司云南分公司\n",
        "中国共产党楚雄彝族自治州委员会办公室",
    );

    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        keep_entity_suffix: true,
        ..RuleConfig::default()
    };
    let out = redact_batch(
        &[DocInput { table_fields: None,
            id: "fb82".into(),
            name: "测试文稿.docx".into(),
            content: text.into(),
        }],
        &[],
        &[],
        &cfg,
        false,
    );
    let res = &out.results[0];
    let map_by_orig: std::collections::HashMap<&str, &str> = out
        .global_mappings
        .iter()
        .map(|m| (m.orig.as_str(), m.token.as_str()))
        .collect();

    // 1. Feedback #82 case 1: 永仁县永定镇电子村委会 -> XX县XX镇XX村委会
    let village_tok = *map_by_orig
        .get("永仁县永定镇电子村委会")
        .expect("missing 永仁县永定镇电子村委会");
    assert!(
        village_tok.contains('县') && village_tok.contains('镇') && village_tok.ends_with("村委会"),
        "永仁县永定镇电子村委会 lost hierarchy: {village_tok}"
    );
    for leak in ["永仁", "永定", "电子"] {
        assert!(!village_tok.contains(leak), "leaked {leak}: {village_tok}");
    }

    // 2. Feedback #82 case 2: 大洋市彝海街道团山路198号龙和小区 -> XX市XX街道XX路XX号XX小区
    let addr_tok = *map_by_orig
        .get("大洋市彝海街道团山路198号龙和小区")
        .expect("missing 大洋市彝海街道团山路198号龙和小区");
    assert!(
        addr_tok.contains('市')
            && addr_tok.contains("街道")
            && addr_tok.contains('路')
            && addr_tok.contains('号')
            && addr_tok.ends_with("小区"),
        "大洋市彝海街道团山路198号龙和小区 lost hierarchy or road suffix: {addr_tok}"
    );
    assert!(
        !addr_tok.contains("南街") && !addr_tok.contains('街') || addr_tok.contains("街道"),
        "unexpected road type mutation in {addr_tok}"
    );
    for leak in ["大洋", "彝海", "团山", "198", "龙和"] {
        assert!(!addr_tok.contains(leak), "leaked {leak}: {addr_tok}");
    }

    // 3. Same-document co-reference: 永仁县, 大洋市, 龙和小区, 龙和小区居委会
    let county_tok = *map_by_orig.get("永仁县").expect("missing 永仁县");
    let city_tok = *map_by_orig.get("大洋市").expect("missing 大洋市");
    let compound_tok = *map_by_orig.get("龙和小区").expect("missing 龙和小区");
    let committee_tok = *map_by_orig.get("龙和小区居委会").expect("missing 龙和小区居委会");
    assert!(
        village_tok.starts_with(county_tok),
        "永仁县({county_tok}) must align with 永仁县永定镇电子村委会({village_tok})"
    );
    assert!(
        addr_tok.starts_with(city_tok),
        "大洋市({city_tok}) must align with 大洋市彝海街道团山路198号龙和小区({addr_tok})"
    );
    assert!(
        addr_tok.ends_with(compound_tok),
        "龙和小区({compound_tok}) must align with full address({addr_tok})"
    );
    assert_eq!(
        committee_tok,
        format!("{compound_tok}居委会"),
        "龙和小区居委会({committee_tok}) must align with 龙和小区({compound_tok})"
    );

    // 4. Five-level province/autonomous prefecture/county/township/villagers committee
    let five_tok = *map_by_orig
        .get("云南省楚雄彝族自治州永仁县莲池乡大把关村民委员会")
        .expect("missing 5-level village committee");
    assert!(
        five_tok.contains('省')
            && five_tok.contains("自治州")
            && five_tok.contains(county_tok)
            && five_tok.contains('乡')
            && five_tok.ends_with("村民委员会"),
        "5-level village committee lost hierarchy: {five_tok}"
    );
    for leak in ["云南", "楚雄", "彝族", "永仁", "莲池", "大把关"] {
        assert!(!five_tok.contains(leak), "leaked {leak}: {five_tok}");
    }

    // 5. Full 4-slot address with building/unit/room & alley/hutong
    let full_unit_tok = *map_by_orig
        .get("浙江省杭州市西湖区文三路388号翠湖花园3栋2单元501室")
        .expect("missing 4-slot unit address");
    for marker in ["省", "市", "区", "路", "号", "花园", "栋", "单元", "室"] {
        assert!(
            full_unit_tok.contains(marker),
            "4-slot address missing `{marker}`: {full_unit_tok}"
        );
    }
    for leak in ["浙江", "杭州", "西湖", "文三", "388", "翠湖", "501"] {
        assert!(!full_unit_tok.contains(leak), "leaked {leak}: {full_unit_tok}");
    }

    let alley_tok = *map_by_orig
        .get("成都市锦江区百花巷12-3号建国大厦A座1201室")
        .expect("missing alley building address");
    for marker in ["市", "区", "巷", "-", "号", "大厦", "座", "室"] {
        assert!(
            alley_tok.contains(marker),
            "alley address missing `{marker}`: {alley_tok}"
        );
    }
    for leak in ["成都", "锦江", "百花", "12-3", "建国", "1201"] {
        assert!(!alley_tok.contains(leak), "leaked {leak}: {alley_tok}");
    }

    let standalone_unit_tok = *map_by_orig
        .get("翠湖花园3栋2单元501室")
        .expect("missing standalone unit address");
    for marker in ["花园", "栋", "单元", "室"] {
        assert!(
            standalone_unit_tok.contains(marker),
            "standalone unit address degraded: {standalone_unit_tok}"
        );
    }
    assert!(
        full_unit_tok.ends_with(standalone_unit_tok),
        "standalone unit address({standalone_unit_tok}) should co-refer with full address({full_unit_tok})"
    );

    // 6. Strong privacy mode (keep_entity_suffix = false) hides hierarchy & suffixes
    let strict_cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let strict_out = redact_batch(
        &[DocInput { table_fields: None,
            id: "fb82-strict".into(),
            name: "strict.txt".into(),
            content: "永仁县永定镇电子村委会\n大洋市彝海街道团山路198号龙和小区".into(),
        }],
        &[],
        &[],
        &strict_cfg,
        false,
    );
    let strict_lines: Vec<&str> = strict_out.results[0].redacted_text.lines().collect();
    assert!(strict_lines[0].ends_with("单位") && !strict_lines[0].contains('县') && !strict_lines[0].contains("村委会"));
    assert!(!strict_lines[1].contains("小区") && !strict_lines[1].contains("街道"));

    // 7. Regression protection (#78 & #71)
    let branch_tok = *map_by_orig.get("中国人民健康保险股份有限公司云南分公司").unwrap();
    assert!(branch_tok.contains("股份有限公司") && branch_tok.ends_with("分公司"));
    let ccp_tok = *map_by_orig.get("中国共产党楚雄彝族自治州委员会办公室").unwrap();
    assert!(ccp_tok.starts_with("中国共产党") && ccp_tok.contains("自治州") && ccp_tok.ends_with("委员会办公室"));

    // 8. Export & lossless round-trip restoration with nested prefixes
    let exported = apply_mappings_safely(text, &out.global_mappings, &cfg, &HashSet::new());
    assert_eq!(exported, res.redacted_text, "apply_mappings_safely mismatch");
    let restored = restore_document("fb82-restore", &res.redacted_text, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text, "lossless synthetic restore mismatch");
    assert_eq!(restored.unmatched_count, 0);
}

#[test]
fn feedback_84_85_corporate_industry_fidelity_and_neutral_brand_pool() {
    let text = concat!(
        "总公司：中国人民健康保险股份有限公司\n",
        "分支：到了中国人民健康保险股份有限公司云南分公司附近\n",
        "寿险：中国人寿保险股份有限公司楚雄中心支公司\n",
        "财险：中国平安财产保险股份有限公司\n",
        "券商：中信证券股份有限公司昆明营业部\n",
        "医药：华润医药有限公司\n",
        "银行：招商银行杭州西湖支行、招商银行股份有限公司深圳分行\n",
        "航空：中国东方航空股份有限公司云南分公司\n",
        "建工：中铁建设集团有限公司上海分公司\n",
        "隐私边界：健康保险有限公司与云启有限公司",
    );

    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        keep_entity_suffix: true,
        ..RuleConfig::default()
    };
    let out = redact_batch(
        &[DocInput { table_fields: None,
            id: "fb84-85".into(),
            name: "行业测试.docx".into(),
            content: text.into(),
        }],
        &[],
        &[],
        &cfg,
        false,
    );
    let res = &out.results[0];
    let map: std::collections::HashMap<&str, &str> = out
        .global_mappings
        .iter()
        .map(|m| (m.orig.as_str(), m.token.as_str()))
        .collect();

    // No 4-char tech/manufacturing suffix words should bleed into industry-typed orgs
    const TECH_BLEED: &[&str] = &[
        "传感", "软件", "测绘", "环保", "物联", "数科", "智联", "华创", "生物", "精工", "装备", "光电",
        "新能", "新材", "资管", "信安", "云帆", "智造", "慧通", "智汇", "数智", "精密", "科工", "咨询",
    ];

    let hq = *map.get("中国人民健康保险股份有限公司").expect("missing hq");
    let branch = *map
        .get("中国人民健康保险股份有限公司云南分公司")
        .expect("missing branch");
    assert!(
        hq.ends_with("健康保险股份有限公司"),
        "hq must preserve 健康保险股份有限公司, got: {hq}"
    );
    assert!(
        branch.contains("健康保险股份有限公司") && branch.ends_with("分公司"),
        "branch must preserve 健康保险股份有限公司 + 分公司, got: {branch}"
    );
    for leak in ["中国", "人民", "云南"] {
        assert!(!hq.contains(leak), "hq leaked `{leak}`: {hq}");
        assert!(!branch.contains(leak), "branch leaked `{leak}`: {branch}");
    }
    for bleed in TECH_BLEED {
        assert!(!hq.contains(bleed), "hq bled tech word `{bleed}`: {hq}");
        assert!(!branch.contains(bleed), "branch bled tech word `{bleed}`: {branch}");
    }
    // Parent HQ & branch in the same doc must share the exact same 2-char neutral brand
    let hq_brand = hq.strip_suffix("健康保险股份有限公司").unwrap();
    assert_eq!(hq_brand.chars().count(), 2, "expected 2-char neutral brand, got: {hq_brand}");
    assert!(
        branch.starts_with(hq),
        "branch `{branch}` must co-refer with parent HQ `{hq}`"
    );

    let life = *map
        .get("中国人寿保险股份有限公司楚雄中心支公司")
        .expect("missing life insurance");
    assert!(
        life.contains("人寿保险股份有限公司") && life.ends_with("中心支公司"),
        "life insurance lost industry/branch: {life}"
    );
    for bleed in TECH_BLEED {
        assert!(!life.contains(bleed), "life bled `{bleed}`: {life}");
    }

    let prop = *map
        .get("中国平安财产保险股份有限公司")
        .expect("missing property insurance");
    assert!(prop.ends_with("财产保险股份有限公司"), "prop={prop}");
    assert!(!prop.contains("平安") && !prop.contains("中国"), "prop leaked: {prop}");

    let sec = *map
        .get("中信证券股份有限公司昆明营业部")
        .expect("missing securities");
    assert!(sec.contains("证券股份有限公司") && sec.ends_with("营业部"), "sec={sec}");
    assert!(!sec.contains("中信") && !sec.contains("昆明"), "sec leaked: {sec}");

    let pharma = *map.get("华润医药有限公司").expect("missing pharma");
    assert!(pharma.ends_with("医药有限公司"), "pharma={pharma}");
    assert_eq!(
        pharma.strip_suffix("医药有限公司").unwrap().chars().count(),
        2,
        "pharma must use 2-char neutral brand without cross-industry bleed: {pharma}"
    );
    for bleed in TECH_BLEED {
        assert!(!pharma.contains(bleed), "pharma bled `{bleed}`: {pharma}");
    }

    let bank = *map.get("招商银行杭州西湖支行").expect("missing bank");
    assert!(bank.contains("银行") && bank.ends_with("支行"), "bank={bank}");
    let bank_brand = bank.split_once("银行").unwrap().0;
    assert_eq!(bank_brand.chars().count(), 2, "bank must use 2-char neutral brand: {bank}");

    let bank_corp = *map
        .get("招商银行股份有限公司深圳分行")
        .expect("missing bank corp branch");
    assert!(
        bank_corp.contains("银行股份有限公司") && bank_corp.ends_with("分行"),
        "bank_corp lost industry/branch: {bank_corp}"
    );
    assert!(!bank_corp.contains("招商") && !bank_corp.contains("深圳"), "bank_corp leaked: {bank_corp}");
    for bleed in TECH_BLEED {
        assert!(!bank_corp.contains(bleed), "bank_corp bled `{bleed}`: {bank_corp}");
    }

    let air = *map
        .get("中国东方航空股份有限公司云南分公司")
        .expect("missing airline");
    assert!(air.contains("航空股份有限公司") && air.ends_with("分公司"), "air={air}");
    for bleed in TECH_BLEED {
        assert!(!air.contains(bleed), "air bled `{bleed}`: {air}");
    }

    let build = *map
        .get("中铁建设集团有限公司上海分公司")
        .expect("missing construction");
    assert!(build.contains("建设集团有限公司") && build.ends_with("分公司"), "build={build}");
    for bleed in TECH_BLEED {
        assert!(!build.contains(bleed), "build bled `{bleed}`: {build}");
    }

    // Privacy guard: `健康保险有限公司` has only 2 chars before `保险有限公司`;
    // keeping `健康保险` would leave 0 brand chars and leak `健康`. Must fall back to `保险有限公司`.
    let guard = *map.get("健康保险有限公司").expect("missing privacy-guard org");
    assert!(
        guard.ends_with("保险有限公司") && !guard.contains("健康"),
        "privacy guard failed on 健康保险有限公司 -> {guard}"
    );

    // Placeholder mode with keep_entity_suffix = true preserves industry core + shell/branch
    let ph_cfg = RuleConfig {
        redaction_mode: RedactionMode::Placeholder,
        keep_entity_suffix: true,
        ..RuleConfig::default()
    };
    let ph_out = redact_batch(
        &[DocInput { table_fields: None,
            id: "fb84-ph".into(),
            name: "行业测试.docx".into(),
            content: text.into(),
        }],
        &[],
        &[],
        &ph_cfg,
        false,
    );
    let ph_map: std::collections::HashMap<&str, &str> = ph_out
        .global_mappings
        .iter()
        .map(|m| (m.orig.as_str(), m.token.as_str()))
        .collect();
    assert!(
        ph_map["中国人民健康保险股份有限公司云南分公司"].ends_with("健康保险分公司"),
        "placeholder branch should keep industry+branch, got: {}",
        ph_map["中国人民健康保险股份有限公司云南分公司"]
    );
    assert!(
        ph_map["华润医药有限公司"].ends_with("医药有限公司"),
        "placeholder pharma should keep 医药有限公司, got: {}",
        ph_map["华润医药有限公司"]
    );

    // keep_entity_suffix = false hides all industry & shell
    let strict_cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let strict_out = redact_batch(
        &[DocInput { table_fields: None,
            id: "fb84-strict".into(),
            name: "strict.txt".into(),
            content: "中国人民健康保险股份有限公司云南分公司\n华润医药有限公司".into(),
        }],
        &[],
        &[],
        &strict_cfg,
        false,
    );
    for m in &strict_out.global_mappings {
        assert!(
            m.token.ends_with("单位") && !m.token.contains("保险") && !m.token.contains("医药"),
            "strict mode leaked industry: {} -> {}",
            m.orig,
            m.token
        );
    }

    // Lossless restore roundtrip
    let restored = restore_document("fb84-restore", &res.redacted_text, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text, "synthetic roundtrip mismatch");
    let ph_restored = restore_document("fb84-ph-restore", &ph_out.results[0].redacted_text, &ph_out.global_mappings, false);
    assert_eq!(ph_restored.restored_text, text, "placeholder roundtrip mismatch");
}
