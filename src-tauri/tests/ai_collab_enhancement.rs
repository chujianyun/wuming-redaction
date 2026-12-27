use std::collections::HashSet;
use wuming_redaction_lib::crypto::{decrypt_wmap, encrypt_wmap_with_meta, inspect_wmap_meta};
use wuming_redaction_lib::domain::{
    DocInput, RedactionMode, RestoreSegment, RuleConfig,
};
use wuming_redaction_lib::redactor::dictionary::parse_dict_dsl;
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch};
use wuming_redaction_lib::restore::{restore_document, zero_residual_gate_passes};

fn doc(content: &str) -> Vec<DocInput> {
    vec![DocInput { table_fields: None,
        id: "d1".into(),
        name: "report.docx".into(),
        content: content.into(),
    }]
}

#[test]
fn alias_group_links_primary_and_aliases_even_when_alias_appears_first() {
    let dict = parse_dict_dsl(
        "星河科技有限公司 | 星河科技 | 星河 => 企\n张伟明 | 张总 => 人",
        &HashSet::new(),
    );
    let text = "会议伊始，星河科技（即甲方星河科技有限公司）代表张总汇报，最后由张伟明代表星河签字。";
    let cfg = RuleConfig {
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let out = redact_batch(&doc(text), &[], &dict, &cfg, false);
    let redacted = &out.results[0].redacted_text;

    assert_eq!(
        redacted,
        "会议伊始，〔企01a〕（即甲方〔企01〕）代表〔人01a〕汇报，最后由〔人01〕代表〔企01b〕签字。"
    );

    // Exact lossless restoration preserves full name vs abbreviation without inflation.
    let restored = restore_document("d1", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text);
    assert_eq!(restored.fuzzy_count, 0);
    assert_eq!(restored.unmatched_count, 0);
}

#[test]
fn proportional_amount_scaling_preserves_financial_ratios_and_restores_losslessly() {
    let text = "第三季度实现营收 4850万元，主营成本 2910万元，毛利 1940万元，去年同期 4000万元，大写人民币贰万伍仟元整。";
    let cfg = RuleConfig {
        amount_proportional_scale: true,
        ..RuleConfig::default()
    };
    let out = redact_batch(&doc(text), &[], &[], &cfg, false);
    let factor = out
        .amount_scale_factor
        .expect("scale factor must be reported");
    assert!(
        (0.35..=2.7).contains(&factor) && (factor - 1.0).abs() > 0.1,
        "unexpected factor {factor}"
    );

    let redacted = &out.results[0].redacted_text;
    assert!(!redacted.contains("4850"));
    assert!(!redacted.contains("2910"));
    assert!(!redacted.contains("1940"));
    assert!(!redacted.contains("4000"));
    // Uppercase Chinese numeral falls back to standard placeholder.
    assert!(redacted.contains("〔金01〕"));

    let find_scaled = |orig: &str| -> f64 {
        out.global_mappings
            .iter()
            .find(|m| m.orig == orig)
            .expect("mapping present")
            .token
            .replace(',', "")
            .parse::<f64>()
            .expect("numeric scaled token")
    };
    let rev = find_scaled("4850");
    let cost = find_scaled("2910");
    let gross = find_scaled("1940");
    let last_year = find_scaled("4000");

    // Gross margin = (4850 - 2910) / 4850 = 40.0%, YoY growth = 21.25%
    let margin = (rev - cost) / rev;
    let yoy = (rev - last_year) / last_year;
    assert!((margin - 0.40).abs() < 1e-3, "gross margin drifted: {margin}");
    assert!(((rev - cost) - gross).abs() < 1e-2, "sum identity drifted");
    assert!((yoy - 0.2125).abs() < 1e-3, "yoy growth drifted: {yoy}");

    // Single-pass restoration brings back exact original integers + uppercase Chinese.
    let restored = restore_document("d1", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, text);
    assert_eq!(restored.fuzzy_count, 0);
}

#[test]
fn synthetic_mode_roundtrips_via_wmap_v2_and_avoids_source_collisions() {
    let dict = parse_dict_dsl(
        "星河科技有限公司 | 星河科技 => 企\n张伟明 => 人",
        &HashSet::new(),
    );
    let text = "2026年08月15日，星河科技有限公司（简称星河科技）负责人张伟明，手机 138-1234-5678，营收 4850万元。";
    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        amount_proportional_scale: true,
        ..RuleConfig::default()
    };
    let out = redact_batch(&doc(text), &[], &dict, &cfg, false);
    let redacted = &out.results[0].redacted_text;

    assert!(!redacted.contains("星河"));
    assert!(!redacted.contains("张伟明"));
    assert!(!redacted.contains("138-1234-5678"));
    assert!(!redacted.contains("4850"));
    assert!(!redacted.contains("〔"), "synthetic mode should not emit placeholder brackets");

    // Export & inspect encrypted .wmap v2 metadata
    let wmap = encrypt_wmap_with_meta(&out.global_mappings, "pass-123", &[], None).unwrap();
    let inspected = inspect_wmap_meta(&wmap).unwrap();
    assert_eq!(inspected.version, 2);
    assert_eq!(
        inspected.meta.as_ref().and_then(|m| m.redaction_mode),
        Some(RedactionMode::Synthetic)
    );
    assert!(!wmap.contains("星河科技"));
    assert!(!wmap.contains("张伟明"));

    let decrypted = decrypt_wmap(&wmap, "pass-123").unwrap();
    let restored = restore_document("d1", redacted, &decrypted, false);
    assert!(restored.synthetic_mode);
    assert_eq!(restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[restored]));
}

#[test]
fn irreversible_mask_mode_masks_all_entities_including_duplicate_mask_tokens_in_export() {
    let dict = parse_dict_dsl("星河科技有限公司 => 企\n张伟明 => 人", &HashSet::new());
    let text = "星河科技有限公司负责人张伟明，手机13812345678，营收4850万元，成本2910万元，邮箱zhang@xinghe.cn。";
    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Mask,
        ..RuleConfig::default()
    };
    let out = redact_batch(&doc(text), &[], &dict, &cfg, false);
    let redacted = &out.results[0].redacted_text;

    assert!(redacted.contains("星河****公司"));
    assert!(redacted.contains("张*明"));
    assert!(redacted.contains("138****5678"));
    assert!(redacted.contains("z***@xinghe.cn"));
    assert!(!redacted.contains("4850"));
    assert!(!redacted.contains("2910"));
    assert!(out.amount_scale_factor.is_none());

    // Office export helper `apply_mappings_safely` must match preview even when both 4850 and 2910 map to "****".
    let exported = apply_mappings_safely(text, &out.global_mappings, &cfg, &HashSet::new());
    assert_eq!(&exported, redacted);
}

#[test]
fn restore_detects_all_five_llm_rewrite_categories_with_reasons() {
    let dict = parse_dict_dsl(
        "星河科技有限公司 | 星河科技 => 企\n华晟数科集团 => 企\n张伟明 => 人",
        &HashSet::new(),
    );
    let src = "星河科技有限公司（星河科技）与华晟数科集团由张伟明确认4850万元。";
    let out = redact_batch(&doc(src), &[], &dict, &RuleConfig::default(), false);

    let ai_reply = "确认意见：〔企1〕（简称 企01a）与 [Company 02] 由 〔**人01**〕 负责，总价 【金1】万元。";
    let preview = restore_document("d1", ai_reply, &out.global_mappings, false);
    assert_eq!(preview.fuzzy_count, 5);
    assert!(!zero_residual_gate_passes(&[preview.clone()]));

    let reasons: Vec<String> = preview
        .segments
        .iter()
        .filter_map(|s| match s {
            RestoreSegment::Fuzzy { reason, .. } => reason.clone(),
            _ => None,
        })
        .collect();
    assert!(reasons.iter().any(|r| r.contains("前导零")), "reasons: {reasons:?}");
    assert!(reasons.iter().any(|r| r.contains("括号被剥离")), "reasons: {reasons:?}");
    assert!(reasons.iter().any(|r| r.contains("英文")), "reasons: {reasons:?}");
    assert!(reasons.iter().any(|r| r.contains("Markdown")), "reasons: {reasons:?}");

    let confirmed = restore_document("d1", ai_reply, &out.global_mappings, true);
    assert!(zero_residual_gate_passes(&[confirmed.clone()]));
    assert_eq!(
        confirmed.restored_text,
        "确认意见：星河科技有限公司（简称 星河科技）与 华晟数科集团 由 张伟明 负责，总价 4850万元。"
    );
}

#[test]
fn l2_deep_rules_cover_extended_contacts_cloud_secrets_ipv6_and_optional_public_ip() {
    // Dynamically assemble fake cloud key fixtures so repo secret scanners never flag test data.
    let fake_aliyun = format!("{}5t9xK8mN2pQ4rS6vW8yZ", "LTAI");
    let fake_tencent = format!("{}00001111222233334444555566667777", "AKID");
    let text = format!(
        concat!(
            "手机 138-1234-5678，座机 0571-88886666，热线 400-800-1234；\n",
            "老证 330106850615211，护照 E45821903，港澳通行证 H12345678，台胞证：12345678；\n",
            "对公账号：33001616735053012899，普通单号 2026081500012349；\n",
            "阿里云 {ali}，腾讯云 {tx}；\n",
            "DB串 postgres://admin:S3cr3tPass!@10.0.1.15:5432/prod_db；\n",
            "飞书 https://open.feishu.cn/open-apis/bot/v2/hook/9a8b7c6d-1234-4321-abcd-ef0123456789；\n",
            "JWT eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOjEwMDg2fQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6y；\n",
            "IPv6 2408:8207:1a2b::1，时间 12:30:00，公网 43.156.59.156，版本 v2.1.0.3。"
        ),
        ali = fake_aliyun,
        tx = fake_tencent
    );

    // Default config: public_ip is OFF, everything else ON
    let out_default = redact_batch(&doc(&text), &[], &[], &RuleConfig::default(), false);
    let r_def = &out_default.results[0].redacted_text;

    for must_hide in [
        "138-1234-5678",
        "0571-88886666",
        "400-800-1234",
        "330106850615211",
        "E45821903",
        "H12345678",
        "12345678",
        "33001616735053012899",
        fake_aliyun.as_str(),
        fake_tencent.as_str(),
        "S3cr3tPass!",
        "9a8b7c6d-1234-4321-abcd-ef0123456789",
        "eyJhbGciOiJIUzI1NiJ9",
        "2408:8207:1a2b::1",
    ] {
        assert!(!r_def.contains(must_hide), "should hide {must_hide}, got:\n{r_def}");
    }
    // Zero false positives:
    assert!(r_def.contains("2026081500012349"), "plain order id must stay");
    assert!(r_def.contains("12:30:00"), "time must not match IPv6");
    assert!(r_def.contains("43.156.59.156"), "public IP stays intact when public_ip is OFF");
    assert!(r_def.contains("v2.1.0.3"), "version string must stay intact");

    // With public_ip ON: public IP is redacted, version string STILL untouched!
    let out_pub = redact_batch(
        &doc(&text),
        &[],
        &[],
        &RuleConfig {
            public_ip: true,
            ..RuleConfig::default()
        },
        false,
    );
    let r_pub = &out_pub.results[0].redacted_text;
    assert!(!r_pub.contains("43.156.59.156"), "public IP should be redacted when public_ip is ON");
    assert!(r_pub.contains("v2.1.0.3"), "version string must never be mistaken for public IP");

    // Full roundtrip
    let restored = restore_document("d1", r_pub, &out_pub.global_mappings, false);
    assert_eq!(restored.restored_text, text);
}

#[test]
fn synthetic_semantic_suffixes_roundtrip_with_zero_residuals() {
    let dict = parse_dict_dsl(
        "楚雄州人民医院 => 企\n楚雄州第二人民医院 => 企\n楚雄州中医医院 => 企\n楚雄州妇幼保健院 => 企\n大姚县人民医院 => 企\n楚雄州精神病医院 => 企\n永定镇人民政府办公室 => 企\n维的乡财政所 => 企\n永定镇卫生院 => 企\n大把关村委会 => 企\n星河信息科技有限公司 => 企\n华东能源集团有限公司 | 华东能源 => 企\n陈局长 => 人\n王志强院长 => 人\n李明华 => 人",
        &HashSet::new(),
    );
    let text = [
        "楚雄州人民医院、楚雄州第二人民医院、楚雄州中医医院、楚雄州妇幼保健院、大姚县人民医院、楚雄州精神病医院。",
        "永定镇人民政府办公室、维的乡财政所、永定镇卫生院、大把关村委会。",
        "星河信息科技有限公司与华东能源集团有限公司（简称华东能源）在云南省楚雄彝族自治州大姚县永定镇彝海街道小河口社区签约。",
        "陈局长、王志强院长和李明华出席。",
    ]
    .join("\n");

    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        ..RuleConfig::default()
    };
    let out = redact_batch(&doc(&text), &[], &dict, &cfg, false);
    let redacted = &out.results[0].redacted_text;

    for (orig, suf) in [
        ("楚雄州人民医院", "人民医院"),
        ("楚雄州第二人民医院", "人民医院"),
        ("楚雄州中医医院", "中医医院"),
        ("楚雄州妇幼保健院", "妇幼保健院"),
        ("大姚县人民医院", "人民医院"),
        ("楚雄州精神病医院", "精神病医院"),
        ("永定镇人民政府办公室", "人民政府办公室"),
        ("维的乡财政所", "财政所"),
        ("永定镇卫生院", "卫生院"),
        ("大把关村委会", "村委会"),
        ("星河信息科技有限公司", "信息科技有限公司"),
        ("华东能源集团有限公司", "集团有限公司"),
    ] {
        let entry = out
            .global_mappings
            .iter()
            .find(|m| m.orig == orig)
            .unwrap_or_else(|| panic!("missing mapping for {orig}: {:?}", out.global_mappings));
        assert!(
            entry.token.ends_with(suf),
            "{orig} mapped to {}, expected suffix {suf}",
            entry.token
        );
    }

    let restored = restore_document("d1", redacted, &out.global_mappings, false);
    assert!(restored.synthetic_mode);
    assert_eq!(restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[restored]));
}

#[test]
fn synthetic_grassroots_party_station_and_address_fidelity_roundtrips_losslessly() {
    let dict = parse_dict_dsl(
        "松林村党支部 => 企\n松林村党总支 => 企\n松林村卫生室 => 企\n晨曦镇综合行政执法队 => 企\n明湖市统一战线工作部 => 企\n明湖市统战部 => 企\n明湖市社会工作部 => 企\n明湖市政研室 => 企\n明湖市社科联 => 企\n明湖市文联 => 企\n远景合伙企业 => 企\n晨曦乡林业站 => 企\n晨曦镇市场监管所 => 企\n晨曦镇自然资源所 => 企\n晨曦镇供电所 => 企\n明湖市急救中心 => 企\n明湖市中心血站 => 企\n明湖市精神卫生中心 => 企\n明湖市职业病防治院 => 企\n明湖民族医院 => 企\n仁爱诊所 => 企\n康华口腔诊所 => 企",
        &HashSet::new(),
    );
    let text = [
        "松林村党支部、松林村党总支、松林村卫生室与晨曦镇综合行政执法队联合开展排查。",
        "明湖市统一战线工作部、明湖市统战部、明湖市社会工作部、明湖市政研室、明湖市社科联、明湖市文联及远景合伙企业参会。",
        "晨曦乡林业站、晨曦镇市场监管所、晨曦镇自然资源所、晨曦镇供电所协同明湖市急救中心、明湖市中心血站、明湖市精神卫生中心、明湖市职业病防治院和明湖民族医院保障。",
        "民营机构方面，仁爱诊所与康华口腔诊所已登记，测试占位Xx诊所保留原文。",
        "走访范围涵盖龙和小区、翠湖花园、星光大厦、文三路388号，以及清澜省明湖市青松区团山路198号龙和小区。",
    ]
    .join("\n");

    let cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        ..RuleConfig::default()
    };
    let out = redact_batch(&doc(&text), &[], &dict, &cfg, false);
    let redacted = &out.results[0].redacted_text;

    assert!(redacted.contains("Xx诊所"), "placeholder Xx诊所 must remain untouched");
    for (orig, suf) in [
        ("松林村党支部", "村党支部"),
        ("松林村党总支", "村党总支"),
        ("松林村卫生室", "村卫生室"),
        ("晨曦镇综合行政执法队", "综合行政执法队"),
        ("明湖市统一战线工作部", "统一战线工作部"),
        ("明湖市统战部", "统战部"),
        ("明湖市社会工作部", "社会工作部"),
        ("明湖市政研室", "政研室"),
        ("明湖市社科联", "社科联"),
        ("明湖市文联", "文联"),
        ("远景合伙企业", "合伙企业"),
        ("晨曦乡林业站", "林业站"),
        ("晨曦镇市场监管所", "市场监管所"),
        ("晨曦镇自然资源所", "自然资源所"),
        ("晨曦镇供电所", "供电所"),
        ("明湖市急救中心", "急救中心"),
        ("明湖市中心血站", "中心血站"),
        ("明湖市精神卫生中心", "精神卫生中心"),
        ("明湖市职业病防治院", "职业病防治院"),
        ("明湖民族医院", "民族医院"),
        ("仁爱诊所", "诊所"),
        ("康华口腔诊所", "口腔诊所"),
        ("龙和小区", "小区"),
        ("翠湖花园", "花园"),
        ("星光大厦", "大厦"),
    ] {
        let entry = out
            .global_mappings
            .iter()
            .find(|m| m.orig == orig)
            .unwrap_or_else(|| panic!("missing mapping for {orig}: {:?}", out.global_mappings));
        assert!(
            entry.token.ends_with(suf),
            "{orig} mapped to {}, expected suffix {suf}",
            entry.token
        );
    }

    let comp_entry = out
        .global_mappings
        .iter()
        .find(|m| m.orig.ends_with("团山路198号龙和小区"))
        .expect("composite road+compound address mapping present");
    assert!(
        comp_entry.token.ends_with("小区"),
        "composite address should keep 小区: {}",
        comp_entry.token
    );
    assert!(
        !comp_entry.token.contains("团山") && !comp_entry.token.contains("龙和"),
        "composite address leaked source text: {}",
        comp_entry.token
    );

    let restored = restore_document("d1", redacted, &out.global_mappings, false);
    assert!(restored.synthetic_mode);
    assert_eq!(restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[restored]));

    // Standard placeholder (keep_entity_suffix = true) and Mask modes stay compatible.
    let ph_cfg = RuleConfig {
        redaction_mode: RedactionMode::Placeholder,
        keep_entity_suffix: true,
        ..RuleConfig::default()
    };
    let ph_out = redact_batch(&doc("走访龙和小区与星光大厦。"), &[], &[], &ph_cfg, false);
    assert!(ph_out.results[0].redacted_text.contains("〕小区"));
    assert!(ph_out.results[0].redacted_text.contains("〕大厦"));
    let ph_restored = restore_document(
        "d1",
        &ph_out.results[0].redacted_text,
        &ph_out.global_mappings,
        false,
    );
    assert_eq!(ph_restored.restored_text, "走访龙和小区与星光大厦。");

    let mask_cfg = RuleConfig {
        redaction_mode: RedactionMode::Mask,
        ..RuleConfig::default()
    };
    let mask_out = redact_batch(&doc("走访龙和小区与星光大厦。"), &[], &[], &mask_cfg, false);
    assert!(mask_out.results[0].redacted_text.contains("****小区"));
    assert!(mask_out.results[0].redacted_text.contains("****大厦"));
}

#[test]
fn keep_entity_suffix_defaults_on_and_controls_both_placeholder_and_synthetic_modes() {
    assert!(
        RuleConfig::default().keep_entity_suffix,
        "keep_entity_suffix must default to true for AI-ready semantics"
    );

    let dict = parse_dict_dsl(
        "清河市人民医院 => 企\n清河市妇幼保健院 => 企\n青松镇人民政府办公室 => 企\n星河信息科技有限公司 | 星河科技 => 企\n陈局长 => 人\n王志强 => 人",
        &HashSet::new(),
    );
    let text = "清河市人民医院、清河市妇幼保健院、青松镇人民政府办公室、星河信息科技有限公司（简称星河科技），走访龙和小区，参会人陈局长、王志强，电话13800138000。";

    // 1. Default ON in placeholder mode keeps fine-grained suffixes while protecting bare person/phone.
    let ph_on = redact_batch(&doc(text), &[], &dict, &RuleConfig::default(), false);
    let ph_on_text = &ph_on.results[0].redacted_text;
    for expected in ["〕人民医院", "〕妇幼保健院", "〕人民政府办公室", "〕小区", "〕局长", "〔号01〕"] {
        assert!(ph_on_text.contains(expected), "missing {expected} in {ph_on_text}");
    }
    assert!(!ph_on_text.contains("王志强") && !ph_on_text.contains("〕强"));
    let ph_on_restored = restore_document("d1", ph_on_text, &ph_on.global_mappings, false);
    assert_eq!(ph_on_restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[ph_on_restored]));

    // 2. OFF in placeholder mode produces pure numbered tokens.
    let ph_off_cfg = RuleConfig {
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let ph_off = redact_batch(&doc(text), &[], &dict, &ph_off_cfg, false);
    for forbidden in ["〕人民医院", "〕妇幼保健院", "〕人民政府办公室", "〕小区", "〕局长"] {
        assert!(!ph_off.results[0].redacted_text.contains(forbidden));
    }

    // 3. OFF in synthetic mode hides org/addr/title suffixes while restoring 100% losslessly.
    let syn_off_cfg = RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };
    let syn_off = redact_batch(&doc(text), &[], &dict, &syn_off_cfg, false);
    let syn_off_text = &syn_off.results[0].redacted_text;
    for forbidden in ["人民医院", "妇幼保健院", "人民政府办公室", "信息科技", "小区", "局长"] {
        assert!(!syn_off_text.contains(forbidden), "syn OFF leaked {forbidden}: {syn_off_text}");
    }
    assert!(syn_off_text.contains("单位"), "syn OFF expected neutral 单位 tokens: {syn_off_text}");
    let syn_off_restored = restore_document("d1", syn_off_text, &syn_off.global_mappings, false);
    assert!(syn_off_restored.synthetic_mode);
    assert_eq!(syn_off_restored.restored_text, text);
    assert!(zero_residual_gate_passes(&[syn_off_restored]));
}
