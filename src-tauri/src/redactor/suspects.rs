//! Content that looks sensitive but is not certain enough to redact automatically.
//!
//! Suspects stay readable in the output; the user decides per term. Precision matters more than
//! recall here: a document full of hints gets ignored. Mirrored by `src/utils/suspectRules.ts` for
//! browser preview; `e2e/fixtures-suspect-cases.json` is checked against both.

use crate::domain::{EntityCategory, RuleConfig, Span};
use crate::redactor::general_org::{
    is_weak_org_generic, GENERIC_ORGS, ORG_ALWAYS_LEAD, ORG_UNLESS_SHORT_LEAD,
};
use crate::redactor::law_titles::LawTitles;
use crate::redactor::regions::{find_unclear_regions, find_whitelist_ranges, RegionRuleOptions};
use crate::redactor::rules::{is_valid_luhn, is_valid_uscc, looks_like_cn_id_card};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq)]
pub struct SuspectSpan {
    pub start: usize,
    pub end: usize,
    pub text: String,
    pub category: EntityCategory,
    pub reason: String,
}

const SURNAMES: &str = "王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤";

/// Everyday words that start with a surname character.
const NOT_NAMES: &[&str] = &[
    "高级", "高层", "高中", "高校", "高管", "金融", "金属", "金牌", "石化", "石油", "方案", "方面",
    "程序", "江苏", "江西", "武汉", "黄金", "林业", "许可", "许多", "陆运", "任课", "任何", "何人",
    "周边", "方法", "曾经", "余温", "周期", "周末", "严格", "白皮书", "段落", "马上", "万一", "余下", "田间", "于是", "向导", "高等", "钱包", "龙头",
];

const BUILDING_HEADS: &[&str] = &[
    "大厦", "大楼", "小区", "社区", "花园", "家园", "公寓", "广场", "中心", "园区",
    "写字楼", "新村", "山庄", "苑", "府", "城", "里",
];
const BUILDING_UNIT_CUES: &[&str] = &[
    "号楼", "号院", "栋", "幢", "座", "单元", "层", "楼", "室", "F", "f",
];

struct Patterns {
    url: Regex,
    digits: Regex,
    id15: Regex,
    uscc: Regex,
    spaced_card: Regex,
    phone: Regex,
    labelled: Regex,
    address: Regex,
    address_building: Regex,
    org_suffix: Regex,
    person_title: Regex,
    person_verb: Regex,
    amount: Regex,
    ip: Regex,
    secret: Regex,
}

fn patterns() -> &'static Patterns {
    static P: OnceLock<Patterns> = OnceLock::new();
    P.get_or_init(|| {
        let re = |s: &str| Regex::new(s).unwrap();
        Patterns {
            url: re(r#"(?:https?://|www\.)[^\s\u{4e00}-\u{9fa5}，。；、）》"'<>]+"#),
            digits: re(r"[1-9][0-9]{16}[Xx]|[0-9]{16,19}"),
            id15: re(r"[1-9][0-9]{5}[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])[0-9]{3}"),
            uscc: re(r"[159Y][1239][0-9]{6}[0-9A-HJ-NPQRTUWXY]{10}"),
            spaced_card: re(r"(?:62|4[0-9]|5[1-5])[0-9]{2}(?:[ -][0-9]{4}){3}(?:[ -][0-9]{1,3})?"),
            phone: re(r"(?:\+?86[ -]?)?1[3-9][0-9][ -][0-9]{4}[ -][0-9]{4}|\+?861[3-9][0-9]{9}|\(0[0-9]{2,3}\)[ ]?[0-9]{7,8}|（0[0-9]{2,3}）[ ]?[0-9]{7,8}|0[0-9]{2,3}[ -][0-9]{7,8}|[48]00[ -]?[0-9]{3}[ -]?[0-9]{4}"),
            labelled: re(r"(合同编号|合同号|项目编号|工程编号|订单编号|订单号|运单号|单号|银行账号|银行账户|开户账号|账号|帐号|账户|工号|员工编号|学号|护照号码|护照号|护照|证件号码|证件号|身份证号码|身份证号|身份证|银行卡号|卡号|税号|微信号|微信|QQ号|QQ|发票号码|发票号|传真|联系电话|电话|手机号码|手机号|手机)[ \t]*[：:][ \t]*([A-Za-z0-9][A-Za-z0-9_/-]{4,29})"),
            address: re(r"[\u{4e00}-\u{9fa5}]{1,20}(?:路|街|大道|巷|弄|胡同)[0-9]{1,5}(?:-[0-9]{1,4})?(?:号院|号|弄)(?:附[0-9]{1,4}号)?(?:[\u{4e00}-\u{9fa5}]{2,10}(?:住宅小区|写字楼|小区|花园|家园|公寓|大厦|大楼|广场|新村|山庄|公馆|华府|名邸|佳苑|嘉苑|雅苑|丽苑|锦苑|园区|中心|苑|府|城|里|院))?(?:[ ]?[0-9A-Za-z\u{4e00}-\u{9fa5}]{1,6}?(?:号楼|栋|幢|座|单元|层|楼|室)){0,4}"),
            address_building: re(r"[\u{4e00}-\u{9fa5}]{1,20}(?:大厦|大楼|小区|社区|花园|家园|公寓|广场|中心|园区|写字楼|新村|山庄|苑|府|城|里)(?:[ ]?(?:[0-9]{1,5}|[A-Za-z][0-9A-Za-z]?)(?:-[0-9A-Za-z]{1,4})?(?:期|区|号院|号楼|栋|幢|座|单元|层|楼|F|f|室|号)){1,5}"),
            org_suffix: re(r"(?:集团)?(?:股份)?有限(?:责任)?公司|股份公司|中心支公司|分公司|支公司|营业部|集团公司|合伙企业|律师事务所|会计师事务所|税务师事务所|资产评估事务所|事务所|公证处|研究院|设计院|研究所|集团|银行|中心支行|分行|支行|妇幼保健院|保健院|卫生院|医院|口腔诊所|中医诊所|医疗美容门诊部|诊所|门诊部|健康体检中心|体检中心|医疗中心|中心血站|连锁药房|大药房|大学|学院|广播电视台|电视台|日报社|晚报社|晨报社|早报社|商报社|时报社|报社|出版社|杂志社|通讯社"),
            person_title: re(&format!(r"([{SURNAMES}][\u{{4e00}}-\u{{9fa5}}]{{0,2}})(先生|女士|小姐|老师|同志|总)")),
            person_verb: re(&format!(r"([{SURNAMES}][\u{{4e00}}-\u{{9fa5}}]{{1,2}})(?:表示|认为|指出|介绍|强调|汇报|提出|签字|签名)")),
            amount: re(r"(?:金额|报价|总价|单价|合计|总计|总额|预算|价款|货款|税额|含税价|不含税价|未税价|违约金|保证金|质保金|押金|租金|服务费|工资|薪资|月薪|年薪|奖金|尾款|定金|首付款|首付|投资|营收|收入|利润|成本|费用)[^0-9\r\n。；;！？]{0,6}?(?:\r?\n[^0-9\r\n。；;！？]{0,4}?)?((?:[1-9][0-9]{0,2}(?:[ \u{00A0}\u{202F}\u{2009}][0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)(?:[ ]?[万亿])?)"),
            ip: re(r"[0-9]{1,3}(?:\.[0-9]{1,3}){3}"),
            secret: re(r#"(?i)(?:密码|口令|密钥|password|passwd|pwd|token|secret|api[_-]?key)["']?[ \t]*(?:[：:=]|为|是)[ \t]*["']?([A-Za-z0-9!@#%^&*_+=.~-]{6,64})"#),
        }
    })
}

fn is_han(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

fn prev_char(text: &str, at: usize) -> Option<char> {
    text[..at].chars().next_back()
}

fn next_char(text: &str, at: usize) -> Option<char> {
    text[at..].chars().next()
}

/// True when the match is a whole number or code rather than part of a path, id or longer token.
fn stands_alone(text: &str, start: usize, end: usize) -> bool {
    let joins = |c: char| c.is_ascii_alphanumeric() || "_/=-#&?".contains(c);
    let mut after = text[end..].chars();
    let next = after.next();
    let decimal_next = next == Some('.') && after.next().is_some_and(|c| c.is_ascii_alphanumeric());
    !prev_char(text, start).is_some_and(|c| joins(c) || c == '.') && !next.is_some_and(joins) && !decimal_next
}

fn has_digit(s: &str) -> bool {
    s.bytes().any(|b| b.is_ascii_digit())
}

/// Drops the sentence lead-in that Chinese text glues to a name. `always` cues cut wherever they
/// appear; `unless_short` cues also occur inside names, so they only cut when at least `min_left`
/// characters remain before `body_end`.
fn trim_lead(
    text: &str,
    start: usize,
    body_end: usize,
    always: &[&str],
    unless_short: &[&str],
    min_left: usize,
) -> usize {
    let mut cut = start;
    for cue in always {
        if let Some(pos) = text[cut..body_end].rfind(cue) {
            cut += pos + cue.len();
        }
    }
    for cue in unless_short {
        let body = &text[cut..body_end];
        let found = body.rmatch_indices(cue).map(|(p, _)| p).find(|&p| {
            let after = p + cue.len();
            let inside_name = (*cue == "为" && body[..p].ends_with('华'))
                || (*cue == "和"
                    && (body[..p].ends_with('共')
                        || body[after..].starts_with(['国', '平', '谐', '信', '记', '美'])));
            !inside_name && body[after..].chars().count() >= min_left
        });
        if let Some(p) = found {
            cut += p + cue.len();
        }
    }
    cut
}

pub(crate) fn category_for_label(label: &str) -> EntityCategory {
    match label {
        "银行账号" | "银行账户" | "开户账号" | "账号" | "帐号" | "账户" | "银行卡号" | "卡号" => {
            EntityCategory::BankCard
        }
        "护照号码" | "护照号" | "护照" | "证件号码" | "证件号" | "身份证号码" | "身份证号" | "身份证" => {
            EntityCategory::IdCard
        }
        "税号" => EntityCategory::CreditCode,
        "传真" | "联系电话" | "电话" | "手机号码" | "手机号" | "手机" => EntityCategory::Phone,
        "微信号" | "微信" | "QQ号" | "QQ" => EntityCategory::Account,
        _ => EntityCategory::Term,
    }
}

fn org_spans(text: &str) -> Vec<(usize, usize)> {
    let law_titles = LawTitles::find(text);
    let mut out: Vec<(usize, usize)> = Vec::new();
    for m in patterns().org_suffix.find_iter(text) {
        let floor = out.last().map_or(0, |&(_, end)| end);
        let mut start = m.start();
        for (count, (idx, c)) in text[floor..m.start()].char_indices().rev().enumerate() {
            if count >= 20 || !(is_han(c) || "（）()".contains(c)) {
                break;
            }
            start = floor + idx;
        }
        // `华东集团能源有限公司`, `某公司上海分公司`: one name with two suffixes.
        if floor > 0 && start == floor && text[start..m.start()].chars().count() <= 8 {
            let gap = &text[start..m.start()];
            if !ORG_UNLESS_SHORT_LEAD.iter().any(|c| gap.contains(c))
                && !ORG_ALWAYS_LEAD.iter().any(|c| gap.contains(c))
            {
                out.last_mut().unwrap().1 = m.end();
                continue;
            }
        }
        let sentence_start = start;
        start = trim_lead(text, start, m.start(), ORG_ALWAYS_LEAD, ORG_UNLESS_SHORT_LEAD, 2);
        // A bracket without its partner belongs to the sentence: `（普林斯顿大学`, `）某公司`.
        while let Some(c) = next_char(text, start).filter(|_| start < m.start()) {
            let body = &text[start..m.start()];
            let stray = "）)".contains(c) || (c == '（' && !body.contains('）')) || (c == '(' && !body.contains(')'));
            if !stray {
                break;
            }
            start += c.len_utf8();
        }

        let body = &text[start..m.start()];
        let body_len = body.chars().count();
        let weak = matches!(
            m.as_str(),
            "集团"
                | "银行"
                | "医院"
                | "妇幼保健院"
                | "保健院"
                | "卫生院"
                | "口腔诊所"
                | "中医诊所"
                | "医疗美容门诊部"
                | "诊所"
                | "门诊部"
                | "健康体检中心"
                | "体检中心"
                | "医疗中心"
                | "连锁药房"
                | "大药房"
                | "大学"
                | "学院"
                | "研究所"
                | "研究院"
                | "事务所"
                | "中心支公司"
                | "分公司"
                | "支公司"
                | "营业部"
                | "中心支行"
                | "分行"
                | "支行"
                | "中心血站"
                | "广播电视台"
                | "电视台"
                | "日报社"
                | "晚报社"
                | "晨报社"
                | "早报社"
                | "商报社"
                | "时报社"
                | "报社"
                | "出版社"
                | "杂志社"
                | "通讯社"
        );
        let continues = next_char(text, m.end()).is_some_and(|c| match m.as_str() {
            "大学" => "生里毕城英期时课校习霸问".contains(c),
            "银行" => "卡业家账流款存贷汇行界系间股从协监".contains(c),
            "集团" => "化军内".contains(c),
            "学院" => "派风制奖路".contains(c),
            _ => false,
        });
        let generic = if weak {
            is_weak_org_generic(body, m.as_str())
        } else {
            body.starts_with(['某', '各', '该', '本', '每', '这', '那', '两', '几', '多', '一', '其', '等', '家', '所', '个', '此'])
                || GENERIC_ORGS.contains(&body)
        };
        // Without a suffix as strong as `有限公司`, a long untrimmed run is a sentence, not a name.
        let run_on = weak && body_len > if start == sentence_start { 8 } else { 10 };
        if body_len >= 2
            && !generic
            && !continues
            && !run_on
            && !law_titles.covers(start, m.end(), EntityCategory::Org)
        {
            out.push((start, m.end()));
        }
    }
    out
}

/// Words that tie a common noun to the place before them (`楚雄州|辖区内诊所`), so nothing is named.
const AFTER_PLACE: &[&str] = &[
    "境内", "辖区", "辖内", "省内", "市内", "州内", "县内", "区内", "内", "全省", "全市", "全州", "全县",
    "全区", "属", "所辖", "直属", "城区",
];

/// Orgs left over once the place name inside or beside them is redacted: `〔区01〕小白兔口腔诊所`.
///
/// Suspects are found in the original text, where the place and the org read as one name, and one that
/// touches a redacted span is dropped. So the text on each side of a redacted place is checked again,
/// as if it stood on its own line.
pub fn find_org_remainders(text: &str, config: &RuleConfig, redacted: &[Span]) -> Vec<SuspectSpan> {
    if !config.allows(EntityCategory::Org) {
        return Vec::new();
    }
    let is_place = |s: &Span| matches!(s.category, EntityCategory::Region | EntityCategory::Address);
    let whole_names = org_spans(text);
    let mut found: Vec<(usize, usize)> = Vec::new();
    for (i, place) in redacted.iter().enumerate().filter(|(_, s)| is_place(s)) {
        let before = if i == 0 { 0 } else { redacted[i - 1].end };
        let after = redacted.get(i + 1).map_or(text.len(), |s| s.start);
        if before > place.start || place.end > after {
            continue;
        }
        let (left, right) = (&text[before..place.start], &text[place.end..after]);
        let left_org = org_spans(left).last().copied().filter(|&(_, e)| e == left.len());
        let right_org = org_spans(right)
            .first()
            .copied()
            .filter(|&(s, _)| s == 0 && !right.starts_with(['（', '(']))
            .filter(|_| !AFTER_PLACE.iter().any(|w| right.starts_with(w)));
        found.extend(left_org.map(|(s, e)| (before + s, before + e)));
        found.extend(right_org.map(|(s, e)| (place.end + s, place.end + e)));

        // `小白兔（楚雄）口腔诊所`: the name stands before the bracket, away from its suffix.
        let name_end = before + left.trim_end_matches(['（', '(']).len();
        if name_end == place.start || left_org.is_some() {
            continue;
        }
        if let Some(&(start, _)) = whole_names.iter().find(|&&(s, e)| s < name_end && place.end < e) {
            let start = start.max(before);
            let name = &text[start..name_end];
            if name.chars().count() >= 2 && !is_weak_org_generic(name, "") {
                found.push((start, name_end));
            }
        }
    }
    found
        .into_iter()
        .map(|(start, end)| SuspectSpan {
            start,
            end,
            text: text[start..end].to_string(),
            category: EntityCategory::Org,
            reason: "像单位名称".to_string(),
        })
        .collect()
}

pub fn find_suspect_spans(
    text: &str,
    config: &RuleConfig,
    whitelist: &HashSet<String>,
) -> Vec<SuspectSpan> {
    let p = patterns();
    let law_titles = LawTitles::find(text);
    let urls: Vec<(usize, usize)> = p.url.find_iter(text).map(|m| (m.start(), m.end())).collect();
    let wl_ranges = find_whitelist_ranges(text, whitelist);
    let mut out: Vec<SuspectSpan> = Vec::new();
    let mut push = |start: usize, end: usize, category: EntityCategory, reason: &str| {
        if !config.allows(category) {
            return;
        }
        let value = &text[start..end];
        if value.is_empty()
            || law_titles.covers(start, end, category)
            || whitelist.contains(value)
            || wl_ranges.iter().any(|&(ws, we)| start < we && ws < end)
            || urls.iter().any(|&(s, e)| start < e && s < end)
            || out.iter().any(|o| start < o.end && o.start < end)
        {
            return;
        }
        out.push(SuspectSpan {
            start,
            end,
            text: value.to_string(),
            category,
            reason: reason.to_string(),
        });
    };

    // With the ID card switch off, ID numbers must not be offered as some other kind of number.
    let is_id = |v: &str| !config.id_card && looks_like_cn_id_card(v);

    // Plates, addresses and labelled codes have no switch and follow the group as a whole.
    if config.any_contact() {
        for m in p.digits.find_iter(text) {
            let v = m.as_str();
            if !stands_alone(text, m.start(), m.end()) || is_id(v) {
                continue;
            }
            let card_shaped = v.starts_with("62")
                || v.starts_with('4')
                || (v.starts_with('5') && matches!(v.as_bytes()[1], b'1'..=b'5'));
            if card_shaped && has_digit(&v[v.len() - 1..]) && !is_valid_luhn(v) {
                push(m.start(), m.end(), EntityCategory::BankCard, "像银行卡号，但校验位不对");
            }
        }
        for m in p.uscc.find_iter(text) {
            let has_letter = m.as_str().bytes().any(|b| b.is_ascii_uppercase());
            if has_letter
                && stands_alone(text, m.start(), m.end())
                && !is_valid_uscc(m.as_str())
                && !is_id(m.as_str())
            {
                push(m.start(), m.end(), EntityCategory::CreditCode, "像统一社会信用代码，但校验位不对");
            }
        }
        for m in p.spaced_card.find_iter(text) {
            let digits: String = m.as_str().chars().filter(char::is_ascii_digit).collect();
            if stands_alone(text, m.start(), m.end()) && is_valid_luhn(&digits) {
                push(m.start(), m.end(), EntityCategory::BankCard, "像银行卡号，中间有分隔");
            }
        }
        for m in p.phone.find_iter(text) {
            if stands_alone(text, m.start(), m.end()) {
                push(m.start(), m.end(), EntityCategory::Phone, "像电话号码");
            }
        }
        for caps in p.labelled.captures_iter(text) {
            let (label, value) = (caps.get(1).unwrap().as_str(), caps.get(2).unwrap());
            if has_digit(value.as_str()) || label.starts_with("微信") {
                push(value.start(), value.end(), category_for_label(label), &format!("写在“{label}”后面"));
            }
        }
        for m in p.id15.find_iter(text) {
            if stands_alone(text, m.start(), m.end()) {
                push(m.start(), m.end(), EntityCategory::IdCard, "像 15 位老身份证号");
            }
        }
        for m in p.address.find_iter(text) {
            let road_end = m.start() + m.as_str().find(|c: char| c.is_ascii_digit()).unwrap_or(0);
            let start = trim_lead(
                text,
                m.start(),
                road_end,
                &["地址", "位于", "坐落于", "住址", "住", "在", "是", "的"],
                &["于", "至", "到", "寄", "送", "从", "为", "和", "与", "及"],
                4,
            );
            if text[start..road_end].chars().count() >= 2 {
                push(start, m.end(), EntityCategory::Address, "像地址");
            }
        }
        for m in p.address_building.find_iter(text) {
            let matched = m.as_str();
            let Some(unit_rel) = matched.find(|c: char| c.is_ascii_alphanumeric()) else {
                continue;
            };
            let suffix = &matched[unit_rel..];
            if !BUILDING_UNIT_CUES.iter().any(|cue| suffix.contains(cue)) {
                continue;
            }
            let head_end = m.start() + unit_rel;
            let start = trim_lead(
                text,
                m.start(),
                head_end,
                &["地址", "位于", "坐落于", "住址", "住", "在", "是", "的"],
                &["于", "至", "到", "寄", "送", "从", "为", "和", "与", "及"],
                4,
            );
            let head = text[start..head_end].trim();
            let is_bare_head = BUILDING_HEADS
                .iter()
                .any(|h| head == *h || head.strip_prefix(['该', '本', '某']) == Some(*h));
            if head.chars().count() >= 2 && !is_bare_head {
                push(start, m.end(), EntityCategory::Address, "像地址");
            }
        }
    }

    if config.person || config.org {
        for (start, end) in org_spans(text) {
            push(start, end, EntityCategory::Org, "像单位名称");
        }
        for caps in p.person_title.captures_iter(text) {
            let (name, title) = (caps.get(1).unwrap(), caps.get(2).unwrap());
            let before = prev_char(text, name.start());
            let clear_start = before.is_none_or(|c| !is_han(c) || "请由与和及给对是让找问跟叫被的以系人".contains(c));
            let single = name.as_str().chars().count() == 1;
            // `张总` is a person; `向总部`, `许总结` and `由于老师` are not.
            let is_title = title.as_str() != "总"
                || (single && !next_char(text, title.end()).is_some_and(|c| "体结共是部监计经工书和量裁数额之归则算有会".contains(c)));
            let preposition = single && (name.as_str() == "向" || (name.as_str() == "于" && before == Some('由')));
            if clear_start && is_title && !preposition && !NOT_NAMES.contains(&name.as_str()) {
                push(name.start(), title.end(), EntityCategory::Person, "像人名");
            }
        }
        for caps in p.person_verb.captures_iter(text) {
            let name = caps.get(1).unwrap();
            if !prev_char(text, name.start()).is_some_and(is_han)
                && !NOT_NAMES.iter().any(|w| name.as_str().starts_with(w))
                && !name.as_str().starts_with(['向', '于', '任'])
            {
                push(name.start(), name.end(), EntityCategory::Person, "像人名");
            }
        }
    }

    if config.region_town {
        let options = RegionRuleOptions { admin: true, town: true, merge_adjacent: false };
        for (start, end) in find_unclear_regions(text, options, whitelist) {
            push(start, end, EntityCategory::Region, "可能是地名");
        }
    }

    if config.amount {
        for caps in p.amount.captures_iter(text) {
            let m = caps.get(1).unwrap();
            let v = m.as_str();
            let int_digits = v.split('.').next().unwrap_or("").bytes().filter(u8::is_ascii_digit).count();
            let scaled = v.ends_with(['万', '亿']);
            let year = v.len() == 4 && (v.starts_with("19") || v.starts_with("20"));
            let after = text[m.end()..].trim_start_matches(' ').chars().next();
            let counts_things = after.is_some_and(|c| {
                c.is_ascii_alphanumeric() || "%％‰元圆年月日号个人次条项份台吨家倍点名户件套辆字页天小分美欧港英日公平多余-~～/".contains(c)
            });
            if (scaled || (int_digits >= 3 && !year)) && !counts_things {
                push(m.start(), m.end(), EntityCategory::Amount, "像金额，但没写“元”");
            }
        }
    }

    if config.ip || config.secret {
        for m in p.ip.find_iter(text) {
            let octets: Vec<u32> = m.as_str().split('.').filter_map(|s| s.parse().ok()).collect();
            let lead: String = text[..m.start()].chars().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect();
            let version = lead.trim_end().ends_with("版本") || lead.trim_end().to_ascii_lowercase().ends_with("version");
            if octets.iter().all(|&o| o <= 255)
                && (11..=223).contains(&octets[0])
                && octets[0] != 127
                && !version
                && stands_alone(text, m.start(), m.end())
            {
                push(m.start(), m.end(), EntityCategory::Ip, "像公网 IP 地址");
            }
        }
        for caps in p.secret.captures_iter(text) {
            let m = caps.get(1).unwrap();
            let value = m.as_str().trim_end_matches('.');
            let mixed = has_digit(value) && value.bytes().any(|b| b.is_ascii_alphabetic());
            // `token=user.id2()` and `${TOKEN1}` are code, not secrets.
            let code = matches!(next_char(text, m.start() + value.len()), Some('(' | '[' | '{' | '<' | '$'));
            if mixed && !code {
                push(m.start(), m.start() + value.len(), EntityCategory::Secret, "像密码或密钥");
            }
        }
    }

    out
}

/// `高级经理`, `金融部长`: the title rule reads the first character as a surname.
pub fn is_generic_title(prefix: &str) -> bool {
    NOT_NAMES.contains(&prefix)
}
