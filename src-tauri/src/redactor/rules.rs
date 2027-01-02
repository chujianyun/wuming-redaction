use crate::domain::{EntityCategory, MatchSource, RuleConfig, Span};
use crate::redactor::addresses::find_address_spans;
use crate::redactor::contacts::{find_contact_extra_spans, ContactExtraRuleOptions};
use crate::redactor::dates::{find_date_spans, DateRuleOptions};
use crate::redactor::doc_no::find_doc_no_spans;
use crate::redactor::fake_numbers::is_own_fake;
use crate::redactor::regions::{find_region_spans, RegionRuleOptions};
use crate::redactor::urls::{find_url_and_domain_spans, UrlRuleOptions};
use regex::Regex;
use std::collections::HashSet;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::str::FromStr;
use std::sync::OnceLock;

struct CompiledRules {
    cn_mobile: Regex,
    cn_mobile_sep: Regex,
    cn_landline: Regex,
    cn_phone_labelled: Regex,
    cn_phone_en_labelled: Regex,
    cn_id: Regex,
    cn_id_15: Regex,
    passport_general: Regex,
    passport_labelled: Regex,
    bank_card: Regex,
    corp_bank_account: Regex,
    uscc: Regex,
    email: Regex,
    amount_prefix_symbol: Regex,
    amount_prefix_symbol_bracketed: Regex,
    amount_prefix_code: Regex,
    amount_prefix_code_bracketed: Regex,
    amount_suffix: Regex,
    amount_suffix_bracketed: Regex,
    amount_cn_upper_with_unit: Regex,
    amount_cn_upper_bracketed_with_unit: Regex,
    amount_cn_upper_with_prefix: Regex,
    amount_cn_upper_bracketed_with_prefix: Regex,
    api_key: Regex,
    jwt_token: Regex,
    db_conn_url: Regex,
    webhook_url: Regex,
    pem_private_key: Regex,
    private_ip: Regex,
    ipv4_any: Regex,
    ipv6: Regex,
    secret_marker: Regex,
}

fn rules() -> &'static CompiledRules {
    static RULES: OnceLock<CompiledRules> = OnceLock::new();
    RULES.get_or_init(|| CompiledRules {
        cn_mobile: Regex::new(r"(?:^|[^0-9])(?:(?:\+|00)86)?(1[3-9][0-9]{9})(?:[^0-9]|$)").unwrap(),
        cn_mobile_sep: Regex::new(r"(?:^|[^0-9])(1[3-9][0-9](?:-[0-9]{4}-[0-9]{4}| [0-9]{4} [0-9]{4}))(?:[^0-9]|$)").unwrap(),
        cn_landline: Regex::new(
            r"(?:^|[^0-9])((?:(?:010|02[0-9]|0[3-9][0-9]{2})-|\((?:010|02[0-9]|0[3-9][0-9]{2})\)[ \t]*|（(?:010|02[0-9]|0[3-9][0-9]{2})）[ \t]*)[0-9]{7,8}(?:-[0-9]{1,4})?|[48]00-[0-9]{3}-[0-9]{4})(?:[^0-9]|$)",
        )
        .unwrap(),
        cn_phone_labelled: Regex::new(
            r"(?:电话号码|联系电话|办公电话|咨询电话|值班电话|监督电话|举报电话|投诉电话|预约电话|服务电话|业务电话|热线电话|固定电话|座机号码|座机电话|座机|固话|传真号码|传真电话|传真|热线|电话)[ \t]*(?:[：:=为][ \t]*|[ \t]+)((?:(?:010|02[0-9])[ \t-]?[0-9]{8}(?:-[0-9]{1,4})?|0[3-9][0-9]{2}[ \t-]?[0-9]{7,8}(?:-[0-9]{1,4})?|[48]00[ \t-]?[0-9]{3}[ \t-]?[0-9]{4}))(?:[^0-9]|$)",
        )
        .unwrap(),
        cn_phone_en_labelled: Regex::new(
            r"(?i)(?:^|[^A-Za-z])(?:tel|telephone|phone|fax)[ \t]*(?:[：:=为][ \t]*|[ \t]+)((?:(?:010|02[0-9])[ \t-]?[0-9]{8}(?:-[0-9]{1,4})?|0[3-9][0-9]{2}[ \t-]?[0-9]{7,8}(?:-[0-9]{1,4})?|[48]00[ \t-]?[0-9]{3}[ \t-]?[0-9]{4}))(?:[^0-9]|$)",
        )
        .unwrap(),
        cn_id: Regex::new(r"(?:^|[^0-9A-Za-z])([1-9][0-9]{5}(?:19|20)[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])[0-9]{3}[0-9Xx])(?:[^0-9A-Za-z]|$)").unwrap(),
        cn_id_15: Regex::new(r"(?:^|[^0-9A-Za-z])([1-9][0-9]{5}[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])[0-9]{3})(?:[^0-9A-Za-z]|$)").unwrap(),
        passport_general: Regex::new(
            r"(?:^|[^0-9A-Za-z_-])((?:[EG][0-9]{8}|E[A-HJ-NP-Z][0-9]{7}|[HM][0-9]{8}(?:[0-9]{2})?))(?:[^0-9A-Za-z_-]|$)",
        )
        .unwrap(),
        passport_labelled: Regex::new(
            r"(?:护照号?|护照编号|台胞证号?|港澳通行证号?|通行证号?|台湾居民来往大陆通行证)[ \t]*[：:=为]?[ \t]*([A-Za-z]{0,2}[0-9]{7,10})(?:[^0-9A-Za-z]|$)",
        )
        .unwrap(),
        bank_card: Regex::new(r"(?:^|[^0-9])([0-9]{16,19})(?:[^0-9]|$)").unwrap(),
        corp_bank_account: Regex::new(
            r"(?:对公账号|对公账户|开户行账号|银行账号|收款账号|基本户账号|结算账号|公司账号|汇款账号)[ \t]*[：:=为]?[ \t]*([0-9]{12,25})(?:[^0-9]|$)",
        )
        .unwrap(),
        uscc: Regex::new(r"(?:^|[^0-9A-Z])([0-9A-HJ-NPQRTUWXY]{2}[0-9]{6}[0-9A-HJ-NPQRTUWXY]{10})(?:[^0-9A-Z]|$)").unwrap(),
        email: Regex::new(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}").unwrap(),
        amount_prefix_symbol: Regex::new(
            r"((?:¥|￥|\$|€|£)[ \t]*((?:[1-9][0-9]{0,2}(?:[ \u{00A0}\u{202F}\u{2009}][0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?))(?:[ \t]*(?:(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万|亿))?)",
        )
        .unwrap(),
        amount_prefix_symbol_bracketed: Regex::new(
            r"((?:¥|￥|\$|€|£)[ \t]*[\[【（(〔][ \t]*((?:[1-9][0-9]{0,2}(?:[ \u{00A0}\u{202F}\u{2009}][0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?))(?:[ \t]*[\]】）)〕])?(?:[ \t]*(?:(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万|亿))?)",
        )
        .unwrap(),
        amount_prefix_code: Regex::new(
            r"((?:RMB|CNY|USD|EUR|HKD|GBP|JPY)[ \t]*((?:[1-9][0-9]{0,2}(?:[ \u{00A0}\u{202F}\u{2009}][0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?))(?:[ \t]*(?:(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万|亿))?)",
        )
        .unwrap(),
        amount_prefix_code_bracketed: Regex::new(
            r"((?:RMB|CNY|USD|EUR|HKD|GBP|JPY)[ \t]*[\[【（(〔][ \t]*((?:[1-9][0-9]{0,2}(?:[ \u{00A0}\u{202F}\u{2009}][0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?))(?:[ \t]*[\]】）)〕])?(?:[ \t]*(?:(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万|亿))?)",
        )
        .unwrap(),
        amount_suffix: Regex::new(
            r"(?:^|[^0-9.])(((?:[1-9][0-9]{0,2}(?:[ \u{00A0}\u{202F}\u{2009}][0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?))[ \t]*(?:万|亿)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元))",
        )
        .unwrap(),
        amount_suffix_bracketed: Regex::new(
            r"[\[【（(〔][ \t]*((?:[1-9][0-9]{0,2}(?:[ \u{00A0}\u{202F}\u{2009}][0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?))[ \t]*[\]】）)〕][ \t]*(?:万|亿)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)",
        )
        .unwrap(),
        amount_cn_upper_with_unit: Regex::new(
            r"(?:人民币[ \t]*)?([壹贰叁肆伍陆柒捌玖零拾佰仟万亿]*[壹贰叁肆伍陆柒捌玖][壹贰叁肆伍陆柒捌玖零拾佰仟万亿]*(?:元|圆)(?:[零壹贰叁肆伍陆柒捌玖角分]*[整正]?)?)",
        )
        .unwrap(),
        amount_cn_upper_bracketed_with_unit: Regex::new(
            r"(?:人民币[ \t]*)?[\[【（(〔][ \t]*([壹贰叁肆伍陆柒捌玖零拾佰仟万亿]*[壹贰叁肆伍陆柒捌玖][壹贰叁肆伍陆柒捌玖零拾佰仟万亿]*)[ \t]*[\]】）)〕][ \t]*(?:元|圆)(?:[零壹贰叁肆伍陆柒捌玖角分]*[整正]?)?",
        )
        .unwrap(),
        amount_cn_upper_with_prefix: Regex::new(
            r"人民币[ \t]*([壹贰叁肆伍陆柒捌玖零拾佰仟万亿]{2,}[整正]?)",
        )
        .unwrap(),
        amount_cn_upper_bracketed_with_prefix: Regex::new(
            r"人民币[ \t]*[\[【（(〔][ \t]*([壹贰叁肆伍陆柒捌玖零拾佰仟万亿]{2,}[整正]?)[ \t]*[\]】）)〕]",
        )
        .unwrap(),
        api_key: Regex::new(
            r"(?:^|[^0-9A-Za-z_-])(sk-[a-zA-Z0-9_-]{12,}|AKIA[0-9A-Z]{16}|LTAI[0-9A-Za-z]{16,24}|AKID[0-9A-Za-z]{30,36}|github_pat_[A-Za-z0-9_]{22,}|gh[pousr]_[a-zA-Z0-9]{20,})(?:[^0-9A-Za-z_-]|$)",
        )
        .unwrap(),
        jwt_token: Regex::new(
            r"(?:^|[^0-9A-Za-z_.-])(eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})(?:[^0-9A-Za-z_.-]|$)",
        )
        .unwrap(),
        db_conn_url: Regex::new(
            r#"(?i)((?:mysql|postgres|postgresql|redis|rediss|mongodb(?:\+srv)?|amqp|amqps)://[^/\s:@"'<>]+:[^/\s@"'<>]+@[^\s"'<>，。；、）)】〕]+)"#,
        )
        .unwrap(),
        webhook_url: Regex::new(
            r#"(?i)(https?://(?:qyapi\.weixin\.qq\.com/cgi-bin/webhook/send\?[^\s"'<>，。；、）)】〕]+|open\.feishu\.cn/open-apis/bot/v2/hook/[A-Za-z0-9-]+|oapi\.dingtalk\.com/robot/send\?[^\s"'<>，。；、）)】〕]+|hooks\.slack\.com/services/[A-Za-z0-9/_-]+))"#,
        )
        .unwrap(),
        pem_private_key: Regex::new(
            r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----",
        )
        .unwrap(),
        private_ip: Regex::new(r"(?:^|[^0-9.])((?:10\.[0-9]{1,3}|172\.(?:1[6-9]|2[0-9]|3[01])|192\.168)\.[0-9]{1,3}\.[0-9]{1,3})(?:[^0-9.]|$)").unwrap(),
        ipv4_any: Regex::new(r"(?:^|[^0-9.])([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})(?:[^0-9.]|$)").unwrap(),
        ipv6: Regex::new(
            r"(?:^|[^0-9A-Fa-f:])((?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{1,4}){0,5}|::(?:[0-9A-Fa-f]{1,4}:){0,5}[0-9A-Fa-f]{1,4})(?:[^0-9A-Fa-f:]|$)",
        )
        .unwrap(),
        secret_marker: Regex::new(r"(绝密|机密|秘密|内部资料|工作秘密)").unwrap(),
    })
}

fn is_valid_cn_province_prefix(id: &str) -> bool {
    if id.len() < 2 || !id.is_char_boundary(2) {
        return false;
    }
    let Ok(code) = id[..2].parse::<u32>() else {
        return false;
    };
    matches!(
        code,
        11..=15 | 21..=23 | 31..=37 | 41..=46 | 50..=54 | 61..=65 | 71 | 81 | 82
    )
}

fn is_valid_ipv6_addr(val: &str) -> bool {
    if val == "::1" || val == "::" {
        return false;
    }
    Ipv6Addr::from_str(val).is_ok()
}

fn is_public_ipv4_candidate(text: &str, start: usize, val: &str) -> bool {
    let Ok(ip) = Ipv4Addr::from_str(val) else {
        return false;
    };
    if ip.is_private()
        || ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
    {
        return false;
    }
    // Exclude software version strings like `v2.1.0.3`, `ver 2.1.0.3`, `版本 2.1.0.3`, `v.2.1.0.3`.
    let before = text[..start].trim_end();
    if before.ends_with('v')
        || before.ends_with('V')
        || before.ends_with("v.")
        || before.ends_with("V.")
        || before.ends_with("版本")
        || before.ends_with("版本号")
        || before.to_ascii_lowercase().ends_with("ver")
        || before.to_ascii_lowercase().ends_with("version")
        || before.to_ascii_lowercase().ends_with("release")
    {
        return false;
    }
    // Also reject when immediately preceded by a letter (e.g. `v2.1.0.3` with no space).
    if let Some(prev) = text[..start].chars().next_back() {
        if prev.is_ascii_alphabetic() {
            return false;
        }
    }
    true
}

/// Below the app's low-confidence threshold (0.85), so the user is asked to check it.
const BAD_CHECK_DIGIT_CONFIDENCE: f32 = 0.8;

/// Region, birth date and length fit an 18-digit ID number, whatever the check digit says.
pub fn looks_like_cn_id_card(value: &str) -> bool {
    rules().cn_id.captures(value).and_then(|c| c.get(1)).is_some_and(|m| m.as_str() == value)
}

pub fn is_valid_cn_id_card(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() != 18 {
        return false;
    }
    const WEIGHTS: [u32; 17] = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
    const CHECK_CODES: [u8; 11] = [b'1', b'0', b'X', b'9', b'8', b'7', b'6', b'5', b'4', b'3', b'2'];

    let mut sum = 0u32;
    for i in 0..17 {
        let d = bytes[i];
        if !d.is_ascii_digit() {
            return false;
        }
        sum += u32::from(d - b'0') * WEIGHTS[i];
    }
    let expected = CHECK_CODES[(sum % 11) as usize];
    bytes[17].to_ascii_uppercase() == expected
}

pub fn is_valid_luhn(digits: &str) -> bool {
    if !(16..=19).contains(&digits.len()) || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let mut sum = 0u32;
    for (idx, b) in digits.bytes().rev().enumerate() {
        let mut d = u32::from(b - b'0');
        if idx % 2 == 1 {
            d *= 2;
            if d > 9 {
                d -= 9;
            }
        }
        sum += d;
    }
    sum % 10 == 0
}

/// UnionPay (62), Visa (4), or Mastercard (51-55) 16-19 digit card prefix.
pub fn looks_like_bank_card_prefix(digits: &str) -> bool {
    if !(16..=19).contains(&digits.len()) || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let bytes = digits.as_bytes();
    digits.starts_with("62")
        || bytes[0] == b'4'
        || (bytes[0] == b'5' && matches!(bytes[1], b'1'..=b'5'))
}

fn has_clean_card_boundary(text: &str, start: usize, end: usize) -> bool {
    let joins = |c: char| c.is_ascii_alphanumeric() || "_/=-#&?".contains(c);
    let prev = text[..start].chars().next_back();
    let mut after = text[end..].chars();
    let next = after.next();
    let decimal_next = next == Some('.') && after.next().is_some_and(|c| c.is_ascii_alphanumeric());
    !prev.is_some_and(|c| joins(c) || c == '.') && !next.is_some_and(joins) && !decimal_next
}

pub fn is_valid_uscc(code: &str) -> bool {
    const CHARSET: &[u8] = b"0123456789ABCDEFGHJKLMNPQRTUWXY";
    const WEIGHTS: [u32; 17] = [
        1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28,
    ];
    let bytes = code.as_bytes();
    if bytes.len() != 18 {
        return false;
    }
    let mut sum = 0u32;
    for i in 0..17 {
        let Some(pos) = CHARSET.iter().position(|&c| c == bytes[i]) else {
            return false;
        };
        sum += (pos as u32) * WEIGHTS[i];
    }
    let check_val = (31 - (sum % 31)) % 31;
    CHARSET[check_val as usize] == bytes[17]
}

pub fn detect_secret_markers(text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for m in rules().secret_marker.find_iter(text) {
        let s = m.as_str().to_string();
        if seen.insert(s.clone()) {
            out.push(s);
        }
    }
    out
}

fn push_capture_spans(
    regex: &Regex,
    text: &str,
    group_idx: usize,
    category: EntityCategory,
    whitelist: &HashSet<String>,
    predicate: impl Fn(&str) -> bool,
    out: &mut Vec<Span>,
) {
    // Patterns also match the character after the value. Resume at the value's end, not the match's,
    // or every other number in a column of numbers is missed.
    let mut pos = 0;
    while let Some(caps) = regex.captures_at(text, pos) {
        pos = caps.get(group_idx).or_else(|| caps.get(0)).map_or(text.len(), |m| m.end());
        if let Some(m) = caps.get(group_idx) {
            let val = m.as_str();
            if whitelist.contains(val) || !predicate(val) {
                continue;
            }
            out.push(Span {
                start: m.start(),
                end: m.end(),
                text: val.to_string(),
                category,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }
}

fn contains_cn_upper_digit(s: &str) -> bool {
    s.chars()
        .any(|c| matches!(c, '壹' | '贰' | '叁' | '肆' | '伍' | '陆' | '柒' | '捌' | '玖'))
}

fn overlaps_any(range: (usize, usize), claimed: &[(usize, usize)]) -> bool {
    claimed
        .iter()
        .any(|&(s, e)| !(range.1 <= s || range.0 >= e))
}

#[allow(clippy::too_many_arguments)]
fn push_amount_spans(
    regex: &Regex,
    text: &str,
    full_group_idx: usize,
    target_group_idx: usize,
    whitelist: &HashSet<String>,
    predicate: impl Fn(&str) -> bool,
    claimed_ranges: &mut Vec<(usize, usize)>,
    out: &mut Vec<Span>,
) {
    let mut pos = 0usize;
    while let Some(caps) = regex.captures_at(text, pos) {
        let Some(full_match) = caps.get(full_group_idx) else {
            break;
        };
        pos = full_match.end().max(pos + 1);
        let Some(target_match) = caps.get(target_group_idx) else {
            continue;
        };
        let full_range = (full_match.start(), full_match.end());
        if overlaps_any(full_range, claimed_ranges) {
            continue;
        }
        let full_val = full_match.as_str();
        let target_val = target_match.as_str();
        if full_val.as_bytes().first().is_some_and(|b| b.is_ascii_alphabetic())
            && text[..full_match.start()]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_ascii_alphabetic())
        {
            continue;
        }
        if !predicate(target_val) {
            continue;
        }
        claimed_ranges.push(full_range);
        if whitelist.contains(full_val) || whitelist.contains(target_val) {
            continue;
        }
        out.push(Span {
            start: target_match.start(),
            end: target_match.end(),
            text: target_val.to_string(),
            category: EntityCategory::Amount,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        });
    }
}

pub fn find_regex_spans(
    text: &str,
    config: &RuleConfig,
    whitelist: &HashSet<String>,
) -> Vec<Span> {
    find_regex_spans_with_region_merge(text, config, whitelist, config.region_merge_adjacent)
}

pub fn find_phone_spans(text: &str, config: &RuleConfig, whitelist: &HashSet<String>) -> Vec<Span> {
    let r = rules();
    let mut spans = Vec::new();
    if config.phone {
        push_capture_spans(&r.cn_mobile, text, 1, EntityCategory::Phone, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.cn_mobile_sep, text, 1, EntityCategory::Phone, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.cn_landline, text, 1, EntityCategory::Phone, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.cn_phone_labelled, text, 1, EntityCategory::Phone, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.cn_phone_en_labelled, text, 1, EntityCategory::Phone, whitelist, |_| true, &mut spans);
    }
    spans
}

/// Runs regex/built-in rules with explicit control over whether adjacent regions are merged at the
/// regex layer. The main redaction engine passes `false` here so overlap resolution operates on
/// atomic regions (preventing Dict/Org collisions from dropping adjacent Regex regions) and then
/// runs cross-layer `merge_adjacent_region_spans` after `resolve_overlaps`.
pub fn find_regex_spans_with_region_merge(
    text: &str,
    config: &RuleConfig,
    whitelist: &HashSet<String>,
    merge_adjacent_regions: bool,
) -> Vec<Span> {
    let r = rules();
    let mut spans = Vec::new();

    spans.extend(find_phone_spans(text, config, whitelist));
    if config.id_card {
        let ids = spans.len();
        push_capture_spans(&r.cn_id, text, 1, EntityCategory::IdCard, whitelist, |_| true, &mut spans);
        // Region, birth date and length fit, so a wrong check digit is more likely a typo, rounding by
        // Excel or sample data than another kind of number: redact it, and ask the user to check.
        for span in &mut spans[ids..] {
            if !is_valid_cn_id_card(&span.text) {
                span.confidence = Some(BAD_CHECK_DIGIT_CONFIDENCE);
            }
        }
        push_capture_spans(
            &r.cn_id_15,
            text,
            1,
            EntityCategory::IdCard,
            whitelist,
            is_valid_cn_province_prefix,
            &mut spans,
        );
    }
    if config.passport {
        push_capture_spans(&r.passport_general, text, 1, EntityCategory::IdCard, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.passport_labelled, text, 1, EntityCategory::IdCard, whitelist, |_| true, &mut spans);
    }
    let codes = spans.len();
    if config.bank_card {
        let mut pos = 0;
        while let Some(caps) = r.bank_card.captures_at(text, pos) {
            pos = caps.get(1).or_else(|| caps.get(0)).map_or(text.len(), |m| m.end());
            if let Some(m) = caps.get(1) {
                let val = m.as_str();
                if whitelist.contains(val) {
                    continue;
                }
                if is_valid_luhn(val) {
                    spans.push(Span {
                        start: m.start(),
                        end: m.end(),
                        text: val.to_string(),
                        category: EntityCategory::BankCard,
                        custom_code: None,
                        source: MatchSource::Regex,
                        confidence: None,
                    });
                } else if looks_like_bank_card_prefix(val)
                    && has_clean_card_boundary(text, m.start(), m.end())
                {
                    // Common card prefix (62/4/51-55) with a bad check digit is often Excel float
                    // rounding (trailing 0) or sample data: redact it and ask the user to review.
                    spans.push(Span {
                        start: m.start(),
                        end: m.end(),
                        text: val.to_string(),
                        category: EntityCategory::BankCard,
                        custom_code: None,
                        source: MatchSource::Regex,
                        confidence: Some(BAD_CHECK_DIGIT_CONFIDENCE),
                    });
                }
            }
        }
        push_capture_spans(
            &r.corp_bank_account,
            text,
            1,
            EntityCategory::BankCard,
            whitelist,
            |_| true,
            &mut spans,
        );
    }
    if config.credit_code {
        push_capture_spans(&r.uscc, text, 1, EntityCategory::CreditCode, whitelist, is_valid_uscc, &mut spans);
    }
    if !config.id_card && spans.len() > codes {
        // Some ID numbers (including Excel-rounded ones starting with 4 or 5) also match card
        // prefixes or checksums. They are still ID numbers, which the user chose to keep.
        let mut ids = Vec::new();
        push_capture_spans(&r.cn_id, text, 1, EntityCategory::IdCard, &HashSet::new(), |_| true, &mut ids);
        let mut codes = spans.split_off(codes);
        codes.retain(|s| !ids.iter().any(|id| s.start < id.end && id.start < s.end));
        spans.append(&mut codes);
    }
    if config.email {
        push_capture_spans(&r.email, text, 0, EntityCategory::Email, whitelist, |_| true, &mut spans);
    }
    if config.license_plate || config.social_account {
        spans.extend(find_contact_extra_spans(
            text,
            ContactExtraRuleOptions {
                license_plate: config.license_plate,
                social_account: config.social_account,
            },
            whitelist,
            config.email,
        ));
    }

    if config.amount {
        let mut claimed_amount_ranges = Vec::new();
        let prefix_target = if config.keep_amount_unit { 2 } else { 1 };
        push_amount_spans(
            &r.amount_prefix_symbol,
            text,
            1,
            prefix_target,
            whitelist,
            |_| true,
            &mut claimed_amount_ranges,
            &mut spans,
        );
        push_amount_spans(
            &r.amount_prefix_symbol_bracketed,
            text,
            1,
            prefix_target,
            whitelist,
            |_| true,
            &mut claimed_amount_ranges,
            &mut spans,
        );
        push_amount_spans(
            &r.amount_prefix_code,
            text,
            1,
            prefix_target,
            whitelist,
            |_| true,
            &mut claimed_amount_ranges,
            &mut spans,
        );
        push_amount_spans(
            &r.amount_prefix_code_bracketed,
            text,
            1,
            prefix_target,
            whitelist,
            |_| true,
            &mut claimed_amount_ranges,
            &mut spans,
        );

        let suffix_target = if config.keep_amount_unit { 2 } else { 1 };
        push_amount_spans(
            &r.amount_suffix,
            text,
            1,
            suffix_target,
            whitelist,
            |_| true,
            &mut claimed_amount_ranges,
            &mut spans,
        );
        let bracketed_suffix_target = if config.keep_amount_unit { 1 } else { 0 };
        push_amount_spans(
            &r.amount_suffix_bracketed,
            text,
            0,
            bracketed_suffix_target,
            whitelist,
            |_| true,
            &mut claimed_amount_ranges,
            &mut spans,
        );

        push_amount_spans(
            &r.amount_cn_upper_with_unit,
            text,
            0,
            1,
            whitelist,
            |_| true,
            &mut claimed_amount_ranges,
            &mut spans,
        );
        push_amount_spans(
            &r.amount_cn_upper_bracketed_with_unit,
            text,
            0,
            1,
            whitelist,
            |_| true,
            &mut claimed_amount_ranges,
            &mut spans,
        );
        push_amount_spans(
            &r.amount_cn_upper_with_prefix,
            text,
            0,
            1,
            whitelist,
            contains_cn_upper_digit,
            &mut claimed_amount_ranges,
            &mut spans,
        );
        push_amount_spans(
            &r.amount_cn_upper_bracketed_with_prefix,
            text,
            0,
            1,
            whitelist,
            contains_cn_upper_digit,
            &mut claimed_amount_ranges,
            &mut spans,
        );
    }

    if config.doc_no {
        spans.extend(find_doc_no_spans(text, whitelist));
    }

    if config.any_date() {
        spans.extend(find_date_spans(
            text,
            DateRuleOptions {
                year: config.date_year,
                month: config.date_month,
                day: config.date_day,
            },
            whitelist,
        ));
    }

    if config.any_region() {
        spans.extend(find_region_spans(
            text,
            RegionRuleOptions {
                admin: config.region_admin,
                town: config.region_town,
                merge_adjacent: merge_adjacent_regions,
            },
            whitelist,
        ));
    }
    if config.region_address {
        spans.extend(find_address_spans(text, whitelist));
    }

    if config.secret {
        push_capture_spans(&r.pem_private_key, text, 0, EntityCategory::Secret, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.db_conn_url, text, 1, EntityCategory::Secret, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.webhook_url, text, 1, EntityCategory::Secret, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.jwt_token, text, 1, EntityCategory::Secret, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.api_key, text, 1, EntityCategory::Secret, whitelist, |_| true, &mut spans);
    }
    if config.ip {
        push_capture_spans(&r.private_ip, text, 1, EntityCategory::Ip, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.ipv6, text, 1, EntityCategory::Ip, whitelist, is_valid_ipv6_addr, &mut spans);
    }
    if config.public_ip {
        let mut pos = 0;
        while let Some(caps) = r.ipv4_any.captures_at(text, pos) {
            pos = caps.get(1).or_else(|| caps.get(0)).map_or(text.len(), |m| m.end());
            if let Some(m) = caps.get(1) {
                let val = m.as_str();
                if whitelist.contains(val) {
                    continue;
                }
                if is_public_ipv4_candidate(text, m.start(), val) {
                    spans.push(Span {
                        start: m.start(),
                        end: m.end(),
                        text: val.to_string(),
                        category: EntityCategory::Ip,
                        custom_code: None,
                        source: MatchSource::Regex,
                        confidence: None,
                    });
                }
            }
        }
    }
    if config.url || config.domain {
        spans.extend(find_url_and_domain_spans(
            text,
            UrlRuleOptions {
                url: config.url,
                domain: config.domain,
            },
            whitelist,
        ));
    }

    // `4850 | 万元`: the number belongs to its own cell.
    for s in spans.iter_mut().filter(|s| s.category == EntityCategory::Amount && s.text.contains('\t')) {
        let mut at = s.start;
        let piece = s.text.split('\t').find_map(|piece| {
            let start = at + piece.len() - piece.trim_start().len();
            at += piece.len() + 1;
            let piece = piece.trim();
            piece.contains(|c: char| c.is_ascii_digit()).then(|| (start, piece.to_string()))
        });
        if let Some((start, piece)) = piece {
            (s.start, s.end, s.text) = (start, start + piece.len(), piece);
        }
    }

    // Redacting an already redacted text again must not change it.
    spans.retain(|s| !is_own_fake(s.category, &s.text));
    spans
}

#[cfg(test)]
mod tests {
    use super::*;

    fn amount_texts(text: &str, keep_amount_unit: bool) -> Vec<String> {
        let mut cfg = RuleConfig {
            amount: true,
            keep_amount_unit,
            phone: false,
            id_card: false,
            bank_card: false,
            credit_code: false,
            email: false,
            license_plate: false,
            social_account: false,
            doc_no: false,
            date_year: false,
            date_month: false,
            date_day: false,
            region_admin: false,
            region_town: false,
            secret: false,
            ip: false,
            domain: false,
            url: false,
            ..RuleConfig::default()
        };
        cfg.amount = true;
        let mut spans = find_regex_spans(text, &cfg, &HashSet::new());
        spans.sort_by_key(|s| s.start);
        spans
            .into_iter()
            .filter(|s| s.category == EntityCategory::Amount)
            .map(|s| s.text)
            .collect()
    }

    #[test]
    fn recognizes_bracketed_contract_amounts_preserving_units() {
        let contract = "本合同价款为含税价¥[25000】(大写:人民币[贰万伍仟]元整，以下简称“合同价款”)，其中不含税金额为\n¥[22123.89]，税额为¥[2876.11】，增值税税率为[13] %。";
        assert_eq!(
            amount_texts(contract, true),
            vec!["25000", "贰万伍仟", "22123.89", "2876.11"]
        );
    }

    #[test]
    fn recognizes_bracketed_currency_code_suffix_and_upper_variants() {
        let text = "预付款RMB[12,345.67]，尾款[8800]元，大写人民币[捌仟捌佰]，条款[壹]不适用。";
        assert_eq!(
            amount_texts(text, true),
            vec!["12,345.67", "8800", "捌仟捌佰"]
        );
    }

    #[test]
    fn outer_parentheses_not_consumed_when_not_keeping_units() {
        let text = "（金额¥25000），另含¥[22123.89]。";
        assert_eq!(
            amount_texts(text, false),
            vec!["¥25000", "¥[22123.89]"]
        );
    }

    fn phone_texts(text: &str) -> Vec<String> {
        let cfg = RuleConfig {
            phone: true,
            amount: false,
            id_card: false,
            passport: false,
            bank_card: false,
            credit_code: false,
            email: false,
            license_plate: false,
            social_account: false,
            doc_no: false,
            date_year: false,
            date_month: false,
            date_day: false,
            region_admin: false,
            region_town: false,
            secret: false,
            ip: false,
            public_ip: false,
            domain: false,
            url: false,
            ..RuleConfig::default()
        };
        let mut spans = find_regex_spans(text, &cfg, &HashSet::new());
        spans.sort_by_key(|s| (s.start, s.end));
        spans.dedup_by(|a, b| a.start == b.start && a.end == b.end && a.text == b.text);
        spans
            .into_iter()
            .filter(|s| s.category == EntityCategory::Phone)
            .map(|s| s.text)
            .collect()
    }

    #[test]
    fn recognizes_labelled_landlines_and_hotlines_without_hyphens() {
        assert_eq!(
            phone_texts("楚雄州医疗保障局 电话号码 08883152688"),
            vec!["08883152688"]
        );
        assert_eq!(
            phone_texts("联系电话：08783012345，传真 0888 3152688，办公电话:01088886666"),
            vec!["08783012345", "0888 3152688", "01088886666"]
        );
        assert_eq!(
            phone_texts("服务热线：4001234567，Tel: 087163123456，Fax：021-55667788-123"),
            vec!["4001234567", "087163123456", "021-55667788-123"]
        );
    }

    #[test]
    fn ignores_unlabelled_or_non_phone_numbers() {
        assert!(phone_texts("合同编号 08883152688").is_empty());
        assert!(phone_texts("订单号：01088886666").is_empty());
        assert!(phone_texts("hotel 08883152688").is_empty());
        assert!(phone_texts("电话号码 0888315268899").is_empty());
    }
}
