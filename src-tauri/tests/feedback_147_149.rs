use wuming_redaction_lib::domain::{
    DocInput, EntityCategory, RedactedSegment, RedactionMode, RuleConfig,
};
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch};
use wuming_redaction_lib::redactor::regions::find_region_spans;
use wuming_redaction_lib::redactor::synthetic::{scale_amount_text, SyntheticGenerator};
use wuming_redaction_lib::restore::{
    is_scaled_amount_token, restore_document, zero_residual_gate_passes,
};
use std::collections::HashSet;

fn synthetic_cfg_with_scale(scale_fixed: Option<u32>) -> RuleConfig {
    RuleConfig {
        redaction_mode: RedactionMode::Synthetic,
        keep_entity_suffix: true,
        amount_proportional_scale: scale_fixed.is_some(),
        amount_scale_custom_factor: scale_fixed,
        ..RuleConfig::default()
    }
}

/// 项 1：书名号内法律法规名称误脱敏（#147 图 1）
#[test]
fn item1_law_titles_are_not_corrupted_while_real_entities_still_redact() {
    let cfg = synthetic_cfg_with_scale(None);
    let content = concat!(
        "上述做法不符合《中华人民共和国商业银行法》第三十五条\"商业银行开展贷款业务，应当严格审查借款人的资信\"的规定。\n",
        "依据《中国人民银行法》《商业银行法》和《农村商业银行管理暂行规定》，同时参照《中华人民共和国公司法》执行。\n",
        "另查，昆明市招商银行内部管理办法及《昆明市城市管理条例》《招商银行内部管理办法》中涉及的真实地域与银行需正常脱敏。"
    );
    let docs = vec![DocInput {
        id: "d1".into(),
        name: "law.docx".into(),
        content: content.into(),
        table_fields: None,
    }];
    let out = redact_batch(&docs, &[], &[], &cfg, false);
    let redacted = &out.results[0].redacted_text;

    // 国家法律法规名称与通用类别法规名不得被撕裂或误脱敏
    assert!(
        redacted.contains("《中华人民共和国商业银行法》"),
        "law title corrupted: {redacted}"
    );
    assert!(
        redacted.contains("《中国人民银行法》"),
        "PBOC law title corrupted: {redacted}"
    );
    assert!(
        redacted.contains("《商业银行法》"),
        "Commercial Bank Law title corrupted: {redacted}"
    );
    assert!(
        redacted.contains("《农村商业银行管理暂行规定》"),
        "Rural commercial bank regulation corrupted: {redacted}"
    );
    assert!(
        redacted.contains("《中华人民共和国公司法》"),
        "Company Law title corrupted: {redacted}"
    );
    // 不得出现从“共和国”中切出“国商业银行”的情况
    assert!(
        !out.global_mappings.iter().any(|m| m.orig.contains("国商业银行")),
        "must never extract `国商业银行`: {:?}",
        out.global_mappings
    );
    // 也不应进入待确认 suspect
    let has_law_suspect = out.results[0].segments.iter().any(|seg| {
        matches!(seg, RedactedSegment::Suspect { text, .. } if text.contains("商业银行") || text.contains("人民银行"))
    });
    assert!(!has_law_suspect, "law org kind must not become suspect");

    // 含真实地名/真实商业银行的非国家法名称仍须正常脱敏
    assert!(!redacted.contains("昆明市"), "real city inside local regulation must be redacted: {redacted}");
    assert!(!redacted.contains("招商银行"), "real bank inside internal rule must be redacted: {redacted}");

    // 还原无损
    let restored = restore_document("d1", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, content);
    assert!(zero_residual_gate_passes(&[restored]));
}

/// 项 2：大批量文档下仿真地名池耗尽不得退化为「示例地区424」（#147 图 2）
#[test]
fn item2_large_batch_regions_never_degrade_to_numbered_placeholder_and_stay_consistent() {
    let cfg = synthetic_cfg_with_scale(None);

    // 模拟真实场景：队列前部先有一个包含 1400+ 条真实中国行政区划的词表文档
    let raw_regions = include_str!("../src/redactor/cn_regions_data.txt");
    let region_vocab: String = raw_regions
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .take(1500)
        .collect::<Vec<_>>()
        .join("\n");

    let business_doc = concat!(
        "省厅统一发出审计通知书，要求分别对昆明、昭通、文山、红河、保山5个州（市）困难群众救助补助资金实施审计；\n",
        "省厅统一发出审计通知书，要求昆明市审计局对本辖区进行审计。\n",
        "省厅统一发出审计通知书，要求昭通市审计局对本辖区进行审计。\n",
        "省厅统一发出审计通知书，要求红河州审计局对本辖区进行审计。\n",
        "省厅统一发出审计通知书，要求保山市审计局对本辖区进行审计。"
    );

    let docs = vec![
        DocInput {
            id: "vocab".into(),
            name: "云南省行政区域等常用词库.xlsx".into(),
            content: region_vocab,
            table_fields: None,
        },
        DocInput {
            id: "biz".into(),
            name: "测试文稿.docx".into(),
            content: business_doc.into(),
            table_fields: None,
        },
    ];

    let out = redact_batch(&docs, &[], &[], &cfg, false);
    let biz_redacted = &out.results[1].redacted_text;

    assert!(
        !biz_redacted.contains("示例地区"),
        "business doc must never degrade to 示例地区+数字: {biz_redacted}"
    );
    for m in &out.global_mappings {
        if m.category == EntityCategory::Region {
            assert!(
                !m.token.contains("示例地区"),
                "region mapping degraded to numbered placeholder: {} -> {}",
                m.orig,
                m.token
            );
        }
    }

    // 跨实体同城一致性校验：昭通 与 昭通市审计局 共享同一虚构地名基干
    let zhaotong_bare = out
        .global_mappings
        .iter()
        .find(|m| m.orig == "昭通")
        .expect("昭通 should be redacted");
    let zhaotong_audit = out
        .global_mappings
        .iter()
        .find(|m| m.orig == "昭通市审计局")
        .expect("昭通市审计局 should be redacted");
    assert_eq!(
        zhaotong_audit.token,
        format!("{}市审计局", zhaotong_bare.token),
        "bare region and org must share identical fictional base: {} vs {}",
        zhaotong_bare.token,
        zhaotong_audit.token
    );

    // 还原无损
    let restored = restore_document("biz", biz_redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, business_doc);
    assert!(zero_residual_gate_passes(&[restored]));

    // 组合生成器本身生成 3000 个地名也无重名、无真实县级地名碰撞、无「示例地区」
    let mut gen = SyntheticGenerator::new(42, String::new());
    let mut generated_tokens = HashSet::new();
    let real_stems: HashSet<String> = raw_regions
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .flat_map(|line| {
            let mut v = vec![line.to_string()];
            for suf in [
                "特别行政区",
                "自治区",
                "自治州",
                "自治县",
                "自治旗",
                "省",
                "市",
                "州",
                "县",
                "区",
                "盟",
                "旗",
            ] {
                if let Some(stem) = line.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        v.push(stem.to_string());
                        break;
                    }
                }
            }
            v
        })
        .collect();
    for i in 0..3000 {
        let orig = format!("测试区县{i}县");
        let tok = gen.generate(&orig, EntityCategory::Region, None, 0);
        assert!(
            !tok.contains("示例地区") && !tok.chars().any(|c| c.is_ascii_digit()),
            "region #{i} degraded: {tok}"
        );
        assert!(tok.ends_with('县'), "must preserve admin suffix 县: {tok}");
        let base = tok.strip_suffix('县').unwrap();
        assert!(
            !real_stems.contains(base),
            "generated region base `{base}` collided with real admin region"
        );
        assert!(generated_tokens.insert(tok.clone()), "duplicate generated region: {tok}");
    }
}

/// 项 3：企业名四段结构拆解与行业/业态词保留（#148 图 1 + #149）
#[test]
fn item3_corporate_four_part_decomposition_preserves_industry_and_never_cross_bleeds() {
    let cfg = synthetic_cfg_with_scale(None);
    let content = concat!(
        "工程经公开招投标，由楚雄竭诚招标代理有限责任公司进行公开招标，",
        "办公办案用房和专业技术用房工程由云南楚雄锦华建工集团有限公司承建；",
        "警示教育基地工程由元谋建筑安装有限责任公司承建；",
        "室外附属工程由楚雄腾达市政工程有限公司承建。",
        "监理服务项目由云南楚雄联盛工程监理有限公司中标，",
        "直接委托楚雄智群工程建设监理有限公司承担。",
        "另委托云南亚太会计师事务所审计，并由楚雄兴达建筑公司、大理远航工程公司、云南恒信监理公司、昆明华图测绘公司、楚雄兴盛工厂及楚雄星光有限责任公司配合。"
    );
    let docs = vec![DocInput {
        id: "corp".into(),
        name: "corp.docx".into(),
        content: content.into(),
        table_fields: None,
    }];

    let out = redact_batch(&docs, &[], &[], &cfg, false);
    let by_orig = |orig: &str| -> String {
        out.global_mappings
            .iter()
            .find(|m| m.orig == orig)
            .unwrap_or_else(|| panic!("expected org mapping for `{orig}`, got: {:?}", out.global_mappings))
            .token
            .clone()
    };

    let expected_suffixes = [
        ("楚雄竭诚招标代理有限责任公司", "招标代理有限责任公司", &["楚雄", "竭诚"][..]),
        ("元谋建筑安装有限责任公司", "建筑安装有限责任公司", &["元谋"][..]),
        ("云南楚雄联盛工程监理有限公司", "工程监理有限公司", &["云南", "楚雄", "联盛"][..]),
        ("楚雄智群工程建设监理有限公司", "工程建设监理有限公司", &["楚雄", "智群"][..]),
        ("楚雄腾达市政工程有限公司", "市政工程有限公司", &["楚雄", "腾达"][..]),
        ("云南楚雄锦华建工集团有限公司", "建工集团有限公司", &["云南", "楚雄", "锦华"][..]),
        ("云南亚太会计师事务所", "会计师事务所", &["云南", "亚太"][..]),
        ("楚雄兴达建筑公司", "建筑公司", &["楚雄", "兴达"][..]),
        ("大理远航工程公司", "工程公司", &["大理", "远航"][..]),
        ("云南恒信监理公司", "监理公司", &["云南", "恒信"][..]),
        ("昆明华图测绘公司", "测绘公司", &["昆明", "华图"][..]),
        ("楚雄兴盛工厂", "工厂", &["楚雄", "兴盛"][..]),
        ("楚雄星光有限责任公司", "有限责任公司", &["楚雄", "星光"][..]),
    ];

    let forbidden_cross_bleed = ["生物", "精密", "测绘", "科工", "光电", "物联", "资管", "环保", "传感"];
    for (orig, want_suffix, forbidden_leaks) in expected_suffixes {
        let tok = by_orig(orig);
        assert!(
            tok.ends_with(want_suffix),
            "`{orig}` -> `{tok}` must preserve suffix `{want_suffix}`"
        );
        for leak in forbidden_leaks {
            assert!(
                !tok.contains(leak),
                "`{orig}` -> `{tok}` leaked region/brand `{leak}`"
            );
        }
        let stem = tok.strip_suffix(want_suffix).unwrap();
        assert!(
            stem.chars().count() >= 2,
            "`{orig}` -> `{tok}` must have replacement brand stem"
        );
        for bad in forbidden_cross_bleed {
            assert!(
                !stem.contains(bad),
                "`{orig}` -> `{tok}` cross-bled unrelated industry word `{bad}` in stem `{stem}`"
            );
        }
    }

    // 还原无损
    let restored = restore_document("corp", &out.results[0].redacted_text, &out.global_mappings, false);
    assert_eq!(restored.restored_text, content);
    assert!(zero_residual_gate_passes(&[restored]));
}

/// 项 4：空格千分位金额断裂与严重误缩放（#148 截图暴露的高危 Bug）
#[test]
fn item4_space_grouped_amounts_scale_as_whole_numbers_and_restore_losslessly() {
    let cfg = synthetic_cfg_with_scale(Some(4300)); // 固定 ×0.43，完全复现截图系数
    let content = concat!(
        "办公办案用房和专业技术用房工程由云南楚雄锦华建工集团有限公司以3 832.25万元中标承建；",
        "检察官教育培训基地和预防职务犯罪警示教育基地工程由元谋建筑安装有限责任公司以1 016.03万元中标承建；",
        "另含不换行空格金额2\u{00A0}500.00万元与常规金额519.40万元，以及年份与金额相邻2025 832.25万元。"
    );
    let docs = vec![DocInput {
        id: "amt".into(),
        name: "amt.docx".into(),
        content: content.into(),
        table_fields: None,
    }];

    let out = redact_batch(&docs, &[], &[], &cfg, false);
    let redacted = &out.results[0].redacted_text;

    // 确认完整匹配 3 832.25、1 016.03、2\u{00A0}500.00，不得遗留高位 `以3 `、`以1 `
    let amt_map = |orig: &str| -> String {
        out.global_mappings
            .iter()
            .find(|m| m.category == EntityCategory::Amount && m.orig == orig)
            .unwrap_or_else(|| {
                panic!(
                    "expected complete amount mapping for `{orig}`, got: {:?}",
                    out.global_mappings
                        .iter()
                        .filter(|m| m.category == EntityCategory::Amount)
                        .collect::<Vec<_>>()
                )
            })
            .token
            .clone()
    };

    let t1 = amt_map("3 832.25");
    let t2 = amt_map("1 016.03");
    let t3 = amt_map("2\u{00A0}500.00");
    let t4 = amt_map("832.25"); // 2025 是 4 位年份，不得错吞为 25 832.25

    // 3832.25 * 0.43 = 1647.8675 -> 1 647.87 (或 1647.87)
    assert!(
        t1.replace([' ', '\u{00A0}'], "") == "1647.87",
        "3 832.25 * 0.43 must be 1647.87, got `{t1}`"
    );
    // 1016.03 * 0.43 = 436.8929 -> 436.89
    assert_eq!(t2, "436.89", "1 016.03 * 0.43 must be 436.89, got `{t2}`");
    // 2500.00 * 0.43 = 1075.00
    assert!(
        t3.replace([' ', '\u{00A0}'], "") == "1075.00",
        "2\\u{{00A0}}500.00 * 0.43 must be 1075.00, got `{t3}`"
    );
    assert_eq!(t4, "357.87");

    assert!(redacted.contains("以1 647.87万元"), "expected scaled `以1 647.87万元`: {redacted}");
    assert!(redacted.contains("以436.89万元"), "expected scaled `以436.89万元`: {redacted}");
    assert!(redacted.contains("1\u{00A0}075.00万元"), "expected scaled NBSP amount: {redacted}");
    assert!(!redacted.contains("以3 357.87") && !redacted.contains("以1 6.89"), "broken split amount leaked: {redacted}");
    assert!(redacted.contains("2025 357.87万元"), "4-digit prefix 2025 must not be swallowed: {redacted}");

    assert!(is_scaled_amount_token(&t1), "`{t1}` must pass is_scaled_amount_token");
    assert_eq!(scale_amount_text("3 832.25万元", 0.43).as_deref(), Some("1 647.87万元"));
    assert_eq!(scale_amount_text("1 016.03万元", 0.43).as_deref(), Some("436.89万元"));

    // apply_mappings_safely（导出 DOCX/XLSX 路径）也必须完整替换且无断裂
    let exported = apply_mappings_safely(content, &out.global_mappings, &cfg, &HashSet::new());
    assert!(!exported.contains("3 832.25") && !exported.contains("以3 357.87"));
    assert!(!exported.contains("1 016.03") && !exported.contains("以1 6.89"));
    assert!(exported.contains("以1 647.87万元") && exported.contains("以436.89万元"));

    // 还原无损
    let restored = restore_document("amt", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, content);
    assert!(zero_residual_gate_passes(&[restored]));
}

/// 项 5：企业简写与个体经营部商号漏脱（#148 截图合规隐患）及防误伤验证
#[test]
fn item5_short_company_and_sole_proprietorship_redacted_completely_without_false_positives() {
    let cfg = synthetic_cfg_with_scale(Some(4300));
    let content = concat!(
        "家具中标人为楚雄宏城家具公司，合同价44.02万元，",
        "窗帘中标人为楚雄市鹿城霓缦之恋家纺经营部，合同价35.24万元。",
        "另从昆明顺达五金商行和星辰设计工作室采购零星物资。"
    );
    let docs = vec![DocInput {
        id: "sp".into(),
        name: "sp.docx".into(),
        content: content.into(),
        table_fields: None,
    }];

    let out = redact_batch(&docs, &[], &[], &cfg, false);
    let redacted = &out.results[0].redacted_text;

    // 真实地域与商号绝对不能泄露
    for leak in ["楚雄", "宏城", "鹿城", "霓缦之恋", "昆明", "顺达", "星辰"] {
        assert!(!redacted.contains(leak), "leaked `{leak}` in: {redacted}");
    }

    let find_tok = |orig: &str| -> String {
        out.global_mappings
            .iter()
            .find(|m| m.orig == orig)
            .unwrap_or_else(|| panic!("expected org mapping for `{orig}`, got: {:?}", out.global_mappings))
            .token
            .clone()
    };

    let t_furn = find_tok("楚雄宏城家具公司");
    let t_curtain = find_tok("楚雄市鹿城霓缦之恋家纺经营部");
    let t_hw = find_tok("昆明顺达五金商行");
    let t_studio = find_tok("星辰设计工作室");

    assert!(t_furn.ends_with("家具公司"), "got {t_furn}");
    assert!(t_curtain.ends_with("家纺经营部"), "got {t_curtain}");
    assert!(t_hw.ends_with("五金商行"), "got {t_hw}");
    assert!(t_studio.ends_with("设计工作室"), "got {t_studio}");

    // 还原无损
    let restored = restore_document("sp", redacted, &out.global_mappings, false);
    assert_eq!(restored.restored_text, content);
    assert!(zero_residual_gate_passes(&[restored]));

    // 严格防误伤：常见泛指/非实体短语不得被误脱敏
    let non_entities = concat!(
        "该公司和本公司均系上市公司，旗下全资子公司与母公司、总公司协同运营。",
        "多家建筑公司、家具公司、工程公司、监理公司、测绘公司参与投标，中标公司和代理公司按规定履约。",
        "相关国有建筑公司、大型家具公司、民营工程公司、专业招标代理公司及个体经营部、本地商行、个人工作室、名师工作室、劳模工作室、智能工厂、代工厂不予脱敏。"
    );
    let fp_docs = vec![DocInput {
        id: "fp".into(),
        name: "fp.txt".into(),
        content: non_entities.into(),
        table_fields: None,
    }];
    let fp_out = redact_batch(&fp_docs, &[], &[], &cfg, false);
    assert_eq!(
        fp_out.results[0].redacted_text, non_entities,
        "false positives on generic phrases: {:?}",
        fp_out.global_mappings
    );
    let _ = find_region_spans;
}
