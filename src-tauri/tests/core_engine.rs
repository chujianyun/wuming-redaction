use std::collections::HashSet;
use wuming_redaction_lib::crypto::{decrypt_wmap, encrypt_wmap};
use wuming_redaction_lib::domain::{
    DocInput, EntityCategory, MappingEntry, MatchSource, PlaceholderStyle, RuleConfig,
};
use wuming_redaction_lib::redactor::dictionary::{
    parse_dict_dsl, serialize_dict_dsl, DepartmentConfig,
};
use wuming_redaction_lib::redactor::engine::redact_batch;
use wuming_redaction_lib::redactor::rules::{is_valid_cn_id_card, is_valid_luhn, is_valid_uscc};
use wuming_redaction_lib::restore::{restore_document, zero_residual_gate_passes};

#[test]
fn whitelist_blocks_dict_and_regex_matches() {
    let whitelist = vec!["国务院".into(), "国资委".into(), "国家发改委".into()];
    let dict = parse_dict_dsl("国务院 | 华东能源集团有限公司 | 华东能源 => 企", &HashSet::new());
    let docs = vec![DocInput {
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
    let docs = vec![DocInput {
        id: "d1".into(),
        name: "合同.docx".into(),
        content: "甲方：华东能源集团有限公司，简称华东能源。".into(),
    }];

    // Default link_alias_tokens = true binds the alias group to shared base index `01`.
    let out = redact_batch(&docs, &[], &dict, &RuleConfig::default(), false);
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

    let docs = vec![DocInput {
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
        DocInput {
            id: "d1".into(),
            name: "请示.docx".into(),
            content: "海湾二期风电项目拟追加投资。".into(),
        },
        DocInput {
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
    let docs = vec![DocInput {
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
    let docs = vec![DocInput {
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
        let docs = [DocInput { id: "d".into(), name: "a.txt".into(), content: text }];
        let out = redact_batch(&docs, &[], &[], &RuleConfig::default(), false);
        assert_eq!(out.global_mappings.len(), 6, "{}", out.results[0].redacted_text);
    }
}

#[test]
fn id_numbers_with_a_wrong_check_digit_are_redacted_and_marked_for_review() {
    let docs = [DocInput {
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
    let docs = [DocInput {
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
    let docs = [DocInput { id: "d".into(), name: "names.md".into(), content: content.into() }];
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
    let docs = [DocInput { id: "d".into(), name: "urls.txt".into(), content: content.into() }];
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
    let docs = [DocInput { id: "d".into(), name: "region.txt".into(), content: content.into() }];
    let out = redact_batch(&docs, &[], &dict, &RuleConfig::default(), false);
    assert_eq!(
        out.results[0].redacted_text,
        "涉事地域为〔区01〕〔区02〕，内部查证入口为 〔域01〕。"
    );
    let restored = restore_document("d", &out.results[0].redacted_text, &out.global_mappings, true);
    assert_eq!(restored.restored_text, content);
}

#[test]
fn license_plates_and_social_accounts_redact_and_round_trip() {
    let content = concat!(
        "涉事车辆：蓝牌 浙A12345、新能源 粤DD12345、大货新能源 苏A12345D。\n",
        "社交记录：微信昵称：山川湖海，微信号：wx_shanchuan88；快手昵称：风起江南，快手号：ks668899；",
        "抖音昵称：“快乐小王”，抖音号：dy_88201；用户名：张小三，登录名：admin_hz01。\n",
        "未填项：微信昵称：无，抖音昵称：暂无。"
    );
    let docs = [DocInput { id: "d".into(), name: "contacts.txt".into(), content: content.into() }];
    let cfg = RuleConfig::default();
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
