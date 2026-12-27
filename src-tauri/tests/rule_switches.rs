//! Each kind of sensitive content has its own switch; settings from v0.3.4 and earlier still load.
use std::collections::HashSet;
use wuming_redaction_lib::domain::{
    DictGroup, DocInput, DocRedactionResult, EntityCategory, RedactedSegment, RuleConfig,
};
use wuming_redaction_lib::redactor::dictionary::parse_dict_dsl;
use wuming_redaction_lib::redactor::engine::{apply_mappings_safely, redact_batch};

fn run_with(text: &str, dict: &[DictGroup], rules: &RuleConfig, model: bool) -> DocRedactionResult {
    let docs = [DocInput { table_fields: None, id: "d".into(), name: "d.txt".into(), content: text.into() }];
    let mut out = redact_batch(&docs, &[], dict, rules, model);
    let exported = apply_mappings_safely(text, &out.global_mappings, rules, &HashSet::new());
    assert_eq!(exported, out.results[0].redacted_text, "export must match the preview");
    out.results.remove(0)
}

fn run(text: &str, rules: &RuleConfig) -> DocRedactionResult {
    run_with(text, &[], rules, false)
}

fn suspects(res: &DocRedactionResult) -> Vec<&str> {
    res.segments
        .iter()
        .filter_map(|s| match s {
            RedactedSegment::Suspect { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn with(change: impl Fn(&mut RuleConfig)) -> RuleConfig {
    let mut cfg = RuleConfig::default();
    change(&mut cfg);
    cfg
}

#[test]
fn each_switch_only_affects_its_own_kind() {
    let items: [(&str, fn(&mut RuleConfig)); 10] = [
        ("13812345678", |c| c.phone = false),
        ("11010519491231002X", |c| c.id_card = false),
        ("6222020200012345670", |c| c.bank_card = false),
        ("91330106MA2CFMKX17", |c| c.credit_code = false),
        ("wang@example.com", |c| c.email = false),
        ("3200", |c| c.amount = false),
        ("浙政发〔2024〕12号", |c| c.doc_no = false),
        ("2026年12月15日", |c| {
            c.date_year = false;
            c.date_year_month = false;
            c.date_full = false;
        }),
        ("sk-abcdef1234567890", |c| c.secret = false),
        ("192.168.1.20", |c| c.ip = false),
    ];
    let text = "电话 13812345678；证 11010519491231002X；卡 6222020200012345670；码 91330106MA2CFMKX17；\
                邮箱 wang@example.com；价款3200万元；依据：浙政发〔2024〕12号；签于 2026年12月15日；\
                sk-abcdef1234567890；地址 192.168.1.20；主机 db01.hz.corp。";
    let all = run(text, &RuleConfig::default());
    for (value, _) in items {
        assert!(!all.redacted_text.contains(value), "{value} is redacted by default");
    }
    for (value, switch_off) in items {
        let res = run(text, &with(switch_off));
        for (other, _) in items {
            assert_eq!(res.redacted_text.contains(other), other == value, "{value} off, {other}");
        }
    }
    let res = run(text, &with(|c| c.domain = false));
    assert!(res.redacted_text.contains("db01.hz.corp"));
}

#[test]
fn id_numbers_are_not_taken_for_cards_when_the_id_switch_is_off() {
    // A valid ID that also passes the bank card checksum, and valid IDs shaped like card numbers.
    let mut both_checksums = 0;
    for seq in 0..1000 {
        for check in "0123456789X".chars() {
            let id = format!("41010519900307{seq:03}{check}");
            if !wuming_redaction_lib::redactor::rules::is_valid_cn_id_card(&id) {
                continue;
            }
            both_checksums +=
                usize::from(check != 'X' && wuming_redaction_lib::redactor::rules::is_valid_luhn(&id));
            let text = format!("证件 {id}，完");
            let res = run(&text, &with(|c| c.id_card = false));
            assert_eq!(res.redacted_text, text);
            assert!(suspects(&res).is_empty(), "{id}: {:?}", suspects(&res));
        }
    }
    assert!(both_checksums > 50, "the sample must cover the clash");
}

#[test]
fn dictionary_terms_without_a_switch_are_always_redacted() {
    let dict = parse_dict_dsl(
        "王小明 => 人\n杭州星辰科技 => 企\n星辰 => 项\n内部代号 => 词\n13900001111 => 号",
        &HashSet::new(),
    );
    let text = "王小明在杭州星辰科技负责内部代号，电话13900001111";
    let off = with(|c| {
        c.person = false;
        c.org = false;
        c.phone = false;
    });
    let res = run_with(text, &dict, &off, true);
    assert_eq!(res.redacted_text, "王小明在杭州〔项01〕科技负责〔词01〕，电话〔号01〕");
    let res = run_with(text, &dict, &with(|c| c.person = false), false);
    assert_eq!(res.redacted_text, "王小明在〔企01〕负责〔词01〕，电话〔号01〕");
}

#[test]
fn person_and_org_switches_are_independent() {
    let text = "联系人：张伟，委托杭州云启科技有限公司";
    let no_person = run_with(text, &[], &with(|c| c.person = false), true);
    assert!(no_person.redacted_text.contains("张伟"));
    assert!(!no_person.redacted_text.contains("杭州云启科技有限公司"));

    let no_person_general_off = run_with(
        text,
        &[],
        &with(|c| {
            c.person = false;
            c.org_general = false;
        }),
        true,
    );
    assert!(no_person_general_off.redacted_text.contains("张伟"));
    assert_eq!(suspects(&no_person_general_off), ["杭州云启科技有限公司"]);

    let no_org = run_with(
        text,
        &[],
        &with(|c| {
            c.org = false;
            c.org_general = false;
        }),
        true,
    );
    assert!(!no_org.redacted_text.contains("张伟"));
    assert!(no_org.redacted_text.contains("杭州云启科技有限公司"));
    assert!(suspects(&no_org).is_empty());
}

#[test]
fn settings_from_older_versions_keep_every_choice() {
    let load = |json: &str| serde_json::from_str::<RuleConfig>(json).expect("load rules");
    assert_eq!(load("{}"), RuleConfig::default());

    let old = load(
        r#"{"orgPerson":false,"contact":false,"amount":false,"tech":false,
            "sharedMapping":false,"placeholderStyle":"lenticular","keepAmountUnit":false}"#,
    );
    for category in [
        EntityCategory::Person, EntityCategory::Org, EntityCategory::Phone, EntityCategory::IdCard,
        EntityCategory::BankCard, EntityCategory::CreditCode, EntityCategory::Email, EntityCategory::Amount,
        EntityCategory::DocNo, EntityCategory::Secret, EntityCategory::Ip, EntityCategory::Domain,
    ] {
        assert!(!old.allows(category), "{category:?}");
    }
    assert!(
        old.date_year
            && old.date_year_month
            && old.date_full
            && !old.shared_mapping
            && !old.keep_amount_unit
    );

    let legacy_date_off = load(r#"{"date":false}"#);
    assert!(!legacy_date_off.date_year && !legacy_date_off.date_year_month && !legacy_date_off.date_full);

    let new = with(|c| {
        c.doc_no = false;
        c.ip = false;
    });
    assert_eq!(load(&serde_json::to_string(&new).unwrap()), new);
}
