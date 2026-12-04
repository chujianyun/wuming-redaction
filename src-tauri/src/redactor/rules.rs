use crate::domain::{EntityCategory, MatchSource, RuleConfig, Span};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

struct CompiledRules {
    cn_mobile: Regex,
    cn_id: Regex,
    bank_card: Regex,
    uscc: Regex,
    email: Regex,
    amount: Regex,
    doc_no: Regex,
    api_key: Regex,
    private_ip: Regex,
    internal_domain: Regex,
    secret_marker: Regex,
}

fn rules() -> &'static CompiledRules {
    static RULES: OnceLock<CompiledRules> = OnceLock::new();
    RULES.get_or_init(|| CompiledRules {
        cn_mobile: Regex::new(r"(?:^|[^0-9])(1[3-9]\d{9})(?:[^0-9]|$)").unwrap(),
        cn_id: Regex::new(r"(?:^|[^0-9A-Za-z])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?:[^0-9A-Za-z]|$)").unwrap(),
        bank_card: Regex::new(r"(?:^|[^0-9])(\d{16,19})(?:[^0-9]|$)").unwrap(),
        uscc: Regex::new(r"(?:^|[^0-9A-Z])([0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10})(?:[^0-9A-Z]|$)").unwrap(),
        email: Regex::new(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}").unwrap(),
        amount: Regex::new(r"(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:万元|亿元|元)").unwrap(),
        doc_no: Regex::new(r"[\u4e00-\u9fa5]{2,8}发〔\d{4}〕\d+号").unwrap(),
        api_key: Regex::new(r"(?:^|[^0-9A-Za-z_-])(sk-[a-zA-Z0-9_-]{12,}|AKIA[0-9A-Z]{16}|ghp_[a-zA-Z0-9]{20,})(?:[^0-9A-Za-z_-]|$)").unwrap(),
        private_ip: Regex::new(r"(?:^|[^0-9.])((?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3})(?:[^0-9.]|$)").unwrap(),
        internal_domain: Regex::new(r"(?:^|[^0-9A-Za-z.-])([a-zA-Z0-9-]+\.[a-zA-Z0-9-]+\.(?:corp|local|internal))(?:[^0-9A-Za-z.-]|$)").unwrap(),
        secret_marker: Regex::new(r"(绝密|机密|秘密|内部资料|工作秘密)").unwrap(),
    })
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
    for caps in regex.captures_iter(text) {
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
                source: MatchSource::Regex,
            });
        }
    }
}

pub fn find_regex_spans(
    text: &str,
    config: &RuleConfig,
    whitelist: &HashSet<String>,
) -> Vec<Span> {
    let r = rules();
    let mut spans = Vec::new();

    if config.contact {
        push_capture_spans(&r.cn_mobile, text, 1, EntityCategory::Phone, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.cn_id, text, 1, EntityCategory::IdCard, whitelist, is_valid_cn_id_card, &mut spans);
        push_capture_spans(&r.bank_card, text, 1, EntityCategory::BankCard, whitelist, is_valid_luhn, &mut spans);
        push_capture_spans(&r.uscc, text, 1, EntityCategory::CreditCode, whitelist, is_valid_uscc, &mut spans);
        push_capture_spans(&r.email, text, 0, EntityCategory::Email, whitelist, |_| true, &mut spans);
    }

    if config.amount {
        let group = if config.keep_amount_unit { 1 } else { 0 };
        push_capture_spans(&r.amount, text, group, EntityCategory::Amount, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.doc_no, text, 0, EntityCategory::DocNo, whitelist, |_| true, &mut spans);
    }

    if config.tech {
        push_capture_spans(&r.api_key, text, 1, EntityCategory::Secret, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.private_ip, text, 1, EntityCategory::Ip, whitelist, |_| true, &mut spans);
        push_capture_spans(&r.internal_domain, text, 1, EntityCategory::Domain, whitelist, |_| true, &mut spans);
    }

    spans
}
