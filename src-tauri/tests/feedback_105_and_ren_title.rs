//! Regression tests for Feedback #105 (generic bank/group org false positives & whitelist bypasses)
//! and `任+职务` verb-prefix false positives (e.g. `担任院长` / `拟任院长` vs real surname `任院长`).

use std::collections::HashSet;
use wuming_redaction_lib::domain::{
    DocInput, DocRedactionResult, EntityCategory, RedactedSegment, RuleConfig,
};
use wuming_redaction_lib::redactor::engine::redact_batch;
use wuming_redaction_lib::redactor::general_org::find_general_org_spans;
use wuming_redaction_lib::redactor::onnx_engine::filter_spans_inside_whitelist;
use wuming_redaction_lib::domain::{MatchSource, Span};

fn doc(text: &str) -> Vec<DocInput> {
    vec![DocInput {
        table_fields: None,
        id: "d".into(),
        name: "d.txt".into(),
        content: text.into(),
    }]
}

fn run(text: &str, whitelist: &[&str], rules: &RuleConfig, model: bool) -> DocRedactionResult {
    let wl: Vec<String> = whitelist.iter().map(|s| (*s).to_string()).collect();
    redact_batch(&doc(text), &wl, &[], rules, model)
        .results
        .remove(0)
}

fn suspects(res: &DocRedactionResult) -> Vec<(String, EntityCategory)> {
    res.segments
        .iter()
        .filter_map(|s| match s {
            RedactedSegment::Suspect { text, category, .. } => Some((text.clone(), *category)),
            _ => None,
        })
        .collect()
}

fn org_mappings(res: &DocRedactionResult) -> Vec<String> {
    res.mappings
        .iter()
        .filter(|m| m.category == EntityCategory::Org)
        .map(|m| m.orig.clone())
        .collect()
}

#[test]
fn feedback_105_generic_bank_and_group_phrases_are_never_orgs_or_suspects() {
    let false_positives = [
        "该笔资金来源于银行贷款。",
        "来源于银行的理财产品。",
        "定期存款银行不得随意变更。",
        "各单位应加强定期存款银行管理。",
        "严格规范资金存放银行选择程序。",
        "充分评估资金存放银行资质与风险。",
        "资金存放银行选择应公开透明，选择定期存款银行须经审批。",
        "严格筛选公款存放银行，加强协定存款银行管理。",
        "明确开户银行、结算银行、托管银行和主办银行职责。",
        "经办银行与代理银行需配合合作银行、贷款银行和授信银行核查。",
        "指定银行、入选银行、候选银行与备选银行名单。",
        "相关制度仅限集团内部执行。",
        "本纪要涉及工作秘密，仅限集团党组及处室内部传阅。",
        "严厉打击利益集团、犯罪集团与黑恶集团。",
        "大型企业集团与产业集团转型升级。",
        "州级医院与县级银行。",
    ];
    let cfg = RuleConfig::default();
    let mut failures = Vec::new();
    for text in false_positives {
        let res = run(text, &["国务院", "财政部", "集团党组"], &cfg, true);
        let orgs = org_mappings(&res);
        let sus: Vec<_> = suspects(&res)
            .into_iter()
            .filter(|(_, c)| *c == EntityCategory::Org)
            .collect();
        if !orgs.is_empty() || !sus.is_empty() {
            failures.push(format!("FP on `{text}` -> orgs={orgs:?}, org_suspects={sus:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn feedback_105_real_banks_and_orgs_keep_full_recall() {
    let cfg = RuleConfig::default();
    let auto_cases = [
        ("开户行是光大银行昆明分行。", "光大银行昆明分行"),
        ("通过招商银行转账。", "招商银行"),
        ("由中国工商银行发放。", "中国工商银行"),
        ("由建设银行代发。", "建设银行"),
        ("中国建设银行办理。", "中国建设银行"),
        ("由农业发展银行提供贷款。", "农业发展银行"),
        ("在农村商业银行开立专户。", "农村商业银行"),
        ("当地村镇银行提供服务。", "村镇银行"),
        ("楚雄农村商业银行承接业务。", "楚雄农村商业银行"),
        ("通过富滇银行结算。", "富滇银行"),
        ("委托华东能源集团有限公司审核。", "华东能源集团有限公司"),
    ];
    let mut failures = Vec::new();
    for (text, want) in auto_cases {
        let res = run(text, &[], &cfg, false);
        let orgs = org_mappings(&res);
        if !orgs.iter().any(|o| o == want) {
            failures.push(format!("missed auto org `{want}` in `{text}`, got orgs={orgs:?}"));
        }
    }
    // `华为集团` stays recognized as Org suspect (bare `集团` is suspect-tier).
    let hw = run("委托华为集团审核。", &[], &cfg, false);
    if !suspects(&hw)
        .iter()
        .any(|(t, c)| t == "华为集团" && *c == EntityCategory::Org)
    {
        failures.push(format!(
            "missed suspect org `华为集团`, got suspects={:?}",
            suspects(&hw)
        ));
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn feedback_105_whitelist_blocks_suspect_overlap_propagation_and_weak_prefix_wrap() {
    let cfg = RuleConfig::default();

    // 1. Default whitelist `集团党组` must prevent overlapping suspect `仅限集团` (and arbitrary prefix+group overlap).
    let res_overlap = run("内部传阅仅限星河党组审批。", &["星河党组"], &cfg, false);
    assert!(
        !suspects(&res_overlap)
            .iter()
            .any(|(t, _)| t.contains("星河")),
        "whitelist overlap leaked into suspects: {:?}",
        suspects(&res_overlap)
    );

    // 2. `open_suspects` propagation must never flag occurrences inside a whitelisted phrase.
    let res_prop = run(
        "关于星辰集团专项考核与华为集团审核，其中华为集团不参与星辰集团专项内部评审。",
        &["星辰集团专项"],
        &cfg,
        false,
    );
    let star_suspects: Vec<_> = suspects(&res_prop)
        .into_iter()
        .filter(|(t, _)| t == "星辰集团")
        .collect();
    assert!(
        star_suspects.is_empty(),
        "open_suspects propagated into whitelisted phrase: {:?}",
        suspects(&res_prop)
    );

    // 3. Channel-2 weak suffix (`银行`) must not bypass whitelist via greedy left-prefix wrapping.
    //    Suppose user whitelists `星河银行`; a sentence with glued verb `联动星河银行` must not redact it.
    let wl: HashSet<String> = ["星河银行".to_string()].into_iter().collect();
    let wrapped = find_general_org_spans("推动联动星河银行协同。", &wl);
    assert!(
        wrapped.is_empty(),
        "weak suffix wrapped whitelisted tail: {wrapped:?}"
    );

    // 4. Preserve public_org symmetric whitelist contract: whitelisting `人民银行` must NOT block `中国人民银行云南省分行`.
    let sym = run(
        "报送中国人民银行云南省分行备案，并抄送人民银行。",
        &["人民银行"],
        &cfg,
        false,
    );
    assert!(
        org_mappings(&sym)
            .iter()
            .any(|o| o == "中国人民银行云南省分行"),
        "symmetric public_org whitelist contract broken: {:?}",
        org_mappings(&sym)
    );
    assert!(
        sym.redacted_text.contains("抄送人民银行"),
        "standalone whitelisted 人民银行 should remain unredacted: {}",
        sym.redacted_text
    );

    // 5. ONNX L3 whitelist range filter must drop sub-spans strictly inside a whitelisted phrase.
    let sample_text = "来源说明：定期存款银行与招商银行对比。";
    let start_bank = sample_text.find("银行").unwrap();
    let start_cmb = sample_text.find("招商银行").unwrap();
    let spans = vec![
        Span {
            start: start_bank,
            end: start_bank + "银行".len(),
            text: "银行".into(),
            category: EntityCategory::Org,
            custom_code: None,
            source: MatchSource::Model,
            confidence: Some(0.95),
        },
        Span {
            start: start_cmb,
            end: start_cmb + "招商银行".len(),
            text: "招商银行".into(),
            category: EntityCategory::Org,
            custom_code: None,
            source: MatchSource::Model,
            confidence: Some(0.95),
        },
    ];
    let wl_onnx: HashSet<String> = ["定期存款银行".to_string()].into_iter().collect();
    let filtered = filter_spans_inside_whitelist(sample_text, spans, &wl_onnx);
    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0].text, "招商银行");
}

#[test]
fn ren_verb_before_title_is_not_person_while_real_surname_ren_is_kept() {
    let cfg = RuleConfig {
        keep_entity_suffix: false,
        ..RuleConfig::default()
    };

    let verb_cases = [
        "他担任院长期间推动改革。",
        "公示拟任院长人选名单。",
        "由现任院长出席会议。",
        "同时兼任院长职务。",
        "新任院长明日到岗。",
        "原任院长已办理退休。",
        "受邀出任院长一职。",
        "此前曾任院长、后转任主任、再升任局长、改任书记、调任部长、留任处长、续任科长、接任总监、继任总工、挂任经理。",
        "聘任院长与委任院长均需备案。",
        "连任院长及历任院长、离任院长、卸任院长。",
    ];
    let mut failures = Vec::new();
    for text in verb_cases {
        let res = run(text, &[], &cfg, true);
        let person_hits: Vec<_> = res
            .mappings
            .iter()
            .filter(|m| m.category == EntityCategory::Person)
            .map(|m| m.orig.clone())
            .collect();
        let person_sus: Vec<_> = suspects(&res)
            .into_iter()
            .filter(|(_, c)| *c == EntityCategory::Person)
            .collect();
        if !person_hits.is_empty() || !person_sus.is_empty() {
            failures.push(format!(
                "FP on `{text}` -> hits={person_hits:?}, sus={person_sus:?}"
            ));
        }
    }

    // Real surname `任` + title MUST still be recognized as Person (and must not propagate into `担任院长`).
    let mixed = run(
        "任院长主持会议，请任院长审批，张某此前担任院长。",
        &[],
        &cfg,
        true,
    );
    assert!(
        mixed
            .mappings
            .iter()
            .any(|m| m.orig == "任院长" && m.category == EntityCategory::Person),
        "real surname 任院长 must still be redacted: {:?}",
        mixed.mappings
    );
    assert!(
        mixed.redacted_text.contains("此前担任院长"),
        "real surname 任院长 must NOT propagate into 担任院长: {}",
        mixed.redacted_text
    );
    assert!(
        mixed.redacted_text.starts_with("〔人01〕主持会议，请〔人01〕审批"),
        "real occurrences of 任院长 should be redacted: {}",
        mixed.redacted_text
    );

    // Also verify `会议由任院长主持` keeps recalling `任院长`.
    let after_you = run("会议由任院长主持。", &[], &cfg, true);
    assert!(
        after_you
            .mappings
            .iter()
            .any(|m| m.orig == "任院长" && m.category == EntityCategory::Person),
        "会议由任院长主持 must redact 任院长: {:?}",
        after_you.mappings
    );

    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
