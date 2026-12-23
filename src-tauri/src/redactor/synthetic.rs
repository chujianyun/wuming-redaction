//! Offline reversible synthetic replacement (Faker), irreversible masking,
//! and proportional financial amount scaling.
//!
//! Mirrored by `src/utils/synthetic.ts` for browser preview; keep pools and formatting aligned.

use crate::domain::EntityCategory;
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

const PERSON_POOL: &[&str] = &[
    "林致远", "沈知微", "顾明川", "周砚清", "许景行", "陆承泽", "苏念安", "程书瑶",
    "秦朗之", "何思源", "宋清和", "唐叙白", "江鹤鸣", "谢婉宁", "韩沐风", "傅临川",
    "梁晏如", "叶归舟", "方知节", "曹景曜", "彭清漪", "魏长风", "陶安澜", "姜云起",
    "孟令仪", "严修远", "段舒怀", "邵启明", "董文清", "任星河", "袁景山", "施明德",
    "卢青松", "夏承安", "钟疏桐", "邱慕白", "邹清晏", "熊景和", "薛知行", "雷鸣远",
];

const ASCII_PERSON_POOL: &[&str] = &[
    "Alex Lin", "Claire Shen", "David Gu", "Hannah Zhou", "Kevin Xu",
    "Maya Lu", "Nathan Su", "Rachel Cheng", "Simon Qin", "Vivian He",
];

const ORG_BASE_POOL: &[&str] = &[
    "启明智联", "远景华创", "瀚海数科", "澄观信安", "锦程云帆", "星耀智造",
    "朗润新能", "博雅慧通", "睿行精工", "天工智汇", "青岚光电", "恒远物联",
    "明德资管", "盛华新材", "景行软件", "清源环保", "融通数智", "嘉禾生物",
    "泰和精密", "宏图测绘", "领航科工", "聚力装备", "卓远咨询", "信达传感",
];

const ORG_SUFFIXES: &[&str] = &[
    "股份有限公司", "有限责任公司", "集团有限公司", "科技有限公司",
    "信息科技有限公司", "工程技术有限公司", "设备有限公司", "咨询有限公司",
    "电力工程局", "工程局", "研究院", "设计院", "研究所", "委员会",
    "集团公司", "有限公司", "集团", "银行", "事务所", "中心", "医院", "大学", "学院", "公司",
];

const PROJECT_POOL: &[&str] = &[
    "青岚一期工程", "云帆智算项目", "晨曦平台计划", "启航数智工程",
    "星海二期项目", "明湖枢纽工程", "朗月升级计划", "景行示范项目",
];

const REGION_POOL: &[&str] = &[
    "清河市", "明湖区", "云溪县", "青松镇", "松林街道", "南山新区",
    "东湖市", "白鹭区", "翠竹县", "兰溪镇", "锦绣街道", "北辰新区",
];

const ADDRESS_POOL: &[&str] = &[
    "青松路101号", "明湖大道208号", "云溪街88号", "晨光路56号",
    "星海北路312号", "翠竹南街19号", "兰溪路420号", "锦绣大道66号",
];

/// Safe proportional scaling factors avoiding obvious round multiples (0.5, 1.0, 1.5, 2.0, 2.5).
const SAFE_SCALE_FACTORS: &[f64] = &[
    0.37, 0.43, 0.57, 0.63, 0.67, 0.73, 0.77,
    1.27, 1.33, 1.37, 1.43, 1.63, 1.73, 1.87, 2.13, 2.37,
];

pub fn choose_scale_factor(seed: u64) -> f64 {
    SAFE_SCALE_FACTORS[(seed as usize) % SAFE_SCALE_FACTORS.len()]
}

fn amount_number_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\d+(?:,\d{3})*(?:\.\d+)?").unwrap())
}

fn format_with_commas(int_str: &str) -> String {
    let bytes = int_str.as_bytes();
    if bytes.len() <= 3 {
        return int_str.to_string();
    }
    let mut out = String::with_capacity(bytes.len() + bytes.len() / 3);
    let first_group = bytes.len() % 3;
    let mut idx = 0;
    if first_group > 0 {
        out.push_str(&int_str[..first_group]);
        idx = first_group;
    }
    while idx < bytes.len() {
        if !out.is_empty() {
            out.push(',');
        }
        out.push_str(&int_str[idx..idx + 3]);
        idx += 3;
    }
    out
}

fn format_scaled_number(val: f64, orig_decimals: usize, had_commas: bool) -> String {
    let precision = if orig_decimals > 0 {
        orig_decimals.min(4)
    } else {
        // Keep up to 2 decimal places when scaling an integer so exact ratios are preserved.
        2
    };
    let factor = 10f64.powi(precision as i32);
    let rounded = (val * factor).round() / factor;
    let raw = format!("{:.prec$}", rounded, prec = precision);
    let trimmed = if orig_decimals == 0 && raw.contains('.') {
        raw.trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        raw
    };
    if !had_commas {
        return trimmed;
    }
    if let Some((int_part, frac_part)) = trimmed.split_once('.') {
        format!("{}.{}", format_with_commas(int_part), frac_part)
    } else {
        format_with_commas(&trimmed)
    }
}

/// Scales the Arabic numeric portion of an amount string by `factor`, preserving currency symbols,
/// comma grouping, and units. Returns `None` for non-Arabic uppercase Chinese numerals.
pub fn scale_amount_text(orig: &str, factor: f64) -> Option<String> {
    let m = amount_number_regex().find(orig)?;
    let num_str = m.as_str();
    let had_commas = num_str.contains(',');
    let clean = num_str.replace(',', "");
    let orig_decimals = clean
        .split_once('.')
        .map(|(_, frac)| frac.len())
        .unwrap_or(0);
    let val: f64 = clean.parse().ok()?;
    if !val.is_finite() || val == 0.0 {
        return None;
    }
    let scaled = val * factor;
    if !scaled.is_finite() {
        return None;
    }
    let formatted = format_scaled_number(scaled, orig_decimals, had_commas);
    let mut out = String::with_capacity(orig.len() + 4);
    out.push_str(&orig[..m.start()]);
    out.push_str(&formatted);
    out.push_str(&orig[m.end()..]);
    Some(out)
}

fn shift_calendar_date(year: i32, month: u32, day: u32, delta_days: i32) -> (i32, u32, u32) {
    let is_leap = |y: i32| (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
    let days_in_month = |y: i32, m: u32| -> u32 {
        match m {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 => if is_leap(y) { 29 } else { 28 },
            _ => 30,
        }
    };
    let mut y = year;
    let mut m = month.clamp(1, 12);
    let mut d = day.clamp(1, days_in_month(y, m)) as i32 + delta_days;
    while d > days_in_month(y, m) as i32 {
        d -= days_in_month(y, m) as i32;
        m += 1;
        if m > 12 {
            m = 1;
            y += 1;
        }
    }
    while d < 1 {
        if m == 1 {
            m = 12;
            y -= 1;
        } else {
            m -= 1;
        }
        d += days_in_month(y, m) as i32;
    }
    (y, m, d as u32)
}

fn date_ymd_cn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})([日号])$").unwrap())
}

fn date_ymd_sep_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([0-9]{4})([-/.])([0-9]{1,2})([-/.])([0-9]{1,2})$").unwrap())
}

fn date_ym_cn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([0-9]{4})年([0-9]{1,2})月$").unwrap())
}

fn date_ym_sep_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([0-9]{4})([-/.])([0-9]{1,2})$").unwrap())
}

fn date_y_cn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([0-9]{4})年$").unwrap())
}

fn shift_synthetic_date(orig: &str, delta_days: i32) -> Option<String> {
    if let Some(c) = date_ymd_cn_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        let m: u32 = c[2].parse().ok()?;
        let d: u32 = c[3].parse().ok()?;
        let suf = &c[4];
        let (ny, nm, nd) = shift_calendar_date(y, m, d, delta_days);
        let pad_m = c[2].len() == 2;
        let pad_d = c[3].len() == 2;
        return Some(format!(
            "{ny}年{}月{}{suf}",
            if pad_m { format!("{nm:02}") } else { nm.to_string() },
            if pad_d { format!("{nd:02}") } else { nd.to_string() },
        ));
    }
    if let Some(c) = date_ymd_sep_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        let sep1 = &c[2];
        let m: u32 = c[3].parse().ok()?;
        let sep2 = &c[4];
        let d: u32 = c[5].parse().ok()?;
        let (ny, nm, nd) = shift_calendar_date(y, m, d, delta_days);
        let pad_m = c[3].len() == 2;
        let pad_d = c[5].len() == 2;
        return Some(format!(
            "{ny}{sep1}{}{sep2}{}",
            if pad_m { format!("{nm:02}") } else { nm.to_string() },
            if pad_d { format!("{nd:02}") } else { nd.to_string() },
        ));
    }
    if let Some(c) = date_ym_cn_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        let m: u32 = c[2].parse().ok()?;
        let (ny, nm, _) = shift_calendar_date(y, m, 15, 31);
        let pad_m = c[2].len() == 2;
        return Some(format!(
            "{ny}年{}月",
            if pad_m { format!("{nm:02}") } else { nm.to_string() },
        ));
    }
    if let Some(c) = date_ym_sep_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        let sep = &c[2];
        let m: u32 = c[3].parse().ok()?;
        let (ny, nm, _) = shift_calendar_date(y, m, 15, 31);
        let pad_m = c[3].len() == 2;
        return Some(format!(
            "{ny}{sep}{}",
            if pad_m { format!("{nm:02}") } else { nm.to_string() },
        ));
    }
    if let Some(c) = date_y_cn_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        return Some(format!("{}年", y + 1));
    }
    None
}

fn detect_org_suffix(orig: &str) -> &'static str {
    for &suf in ORG_SUFFIXES {
        if orig.ends_with(suf) {
            return suf;
        }
    }
    ""
}

pub struct SyntheticGenerator {
    seed: u64,
    date_offset_days: i32,
    counters: HashMap<EntityCategory, usize>,
    group_org_base: HashMap<usize, String>,
    group_person_base: HashMap<usize, String>,
    used_org_bases: HashSet<String>,
    used_tokens: HashSet<String>,
    corpus_haystack: String,
}

impl SyntheticGenerator {
    pub fn new(seed: u64, corpus_haystack: String) -> Self {
        let date_offset_days = 11 + ((seed % 17) as i32); // 11..=27 days, preserving chronological order
        Self {
            seed,
            date_offset_days,
            counters: HashMap::new(),
            group_org_base: HashMap::new(),
            group_person_base: HashMap::new(),
            used_org_bases: HashSet::new(),
            used_tokens: HashSet::new(),
            corpus_haystack,
        }
    }

    pub fn mark_used(&mut self, token: &str) {
        self.used_tokens.insert(token.to_string());
    }

    fn is_safe_candidate(&self, candidate: &str) -> bool {
        !candidate.is_empty()
            && !self.used_tokens.contains(candidate)
            && !self.corpus_haystack.contains(candidate)
    }

    fn next_counter(&mut self, category: EntityCategory) -> usize {
        let c = self.counters.entry(category).or_insert(0);
        *c += 1;
        *c
    }

    fn pick_org_base(&mut self, group_id: Option<usize>) -> String {
        if let Some(gid) = group_id {
            if let Some(base) = self.group_org_base.get(&gid) {
                return base.clone();
            }
        }
        let start = (self.seed as usize) % ORG_BASE_POOL.len();
        let n = self.next_counter(EntityCategory::Org);
        let mut chosen = String::new();
        for attempt in 0..ORG_BASE_POOL.len() {
            let cand = ORG_BASE_POOL[(start + n - 1 + attempt) % ORG_BASE_POOL.len()];
            if !self.corpus_haystack.contains(cand) && !self.used_org_bases.contains(cand) {
                chosen = cand.to_string();
                break;
            }
        }
        if chosen.is_empty() {
            chosen = format!("示例企业{:02}", n);
        }
        self.used_org_bases.insert(chosen.clone());
        if let Some(gid) = group_id {
            self.group_org_base.insert(gid, chosen.clone());
        }
        chosen
    }

    fn pick_person_base(&mut self, orig: &str, group_id: Option<usize>) -> String {
        if let Some(gid) = group_id {
            if let Some(base) = self.group_person_base.get(&gid) {
                return base.clone();
            }
        }
        let is_ascii = orig.is_ascii();
        let pool = if is_ascii { ASCII_PERSON_POOL } else { PERSON_POOL };
        let start = (self.seed as usize) % pool.len();
        let n = self.next_counter(EntityCategory::Person);
        let mut chosen = String::new();
        for attempt in 0..pool.len() {
            let cand = pool[(start + n - 1 + attempt) % pool.len()];
            if self.is_safe_candidate(cand) {
                chosen = cand.to_string();
                break;
            }
        }
        if chosen.is_empty() {
            chosen = if is_ascii {
                format!("User {:02}", n)
            } else {
                format!("林某{:02}", n)
            };
        }
        if let Some(gid) = group_id {
            self.group_person_base.insert(gid, chosen.clone());
        }
        chosen
    }

    pub fn generate(
        &mut self,
        orig: &str,
        category: EntityCategory,
        alias_group_id: Option<usize>,
        alias_slot: usize,
    ) -> String {
        let candidate = match category {
            EntityCategory::Person => {
                let base = self.pick_person_base(orig, alias_group_id);
                if alias_slot > 0 && !orig.is_ascii() {
                    let surname: String = base.chars().take(1).collect();
                    if orig.ends_with('总') {
                        format!("{surname}总")
                    } else if orig.ends_with("经理") {
                        format!("{surname}经理")
                    } else if orig.ends_with("主任") {
                        format!("{surname}主任")
                    } else if orig.ends_with("先生") {
                        format!("{surname}先生")
                    } else if orig.ends_with("女士") {
                        format!("{surname}女士")
                    } else {
                        let given: String = base.chars().skip(1).collect();
                        if !given.is_empty() { given } else { format!("{base}({alias_slot})") }
                    }
                } else {
                    base
                }
            }
            EntityCategory::Org => {
                let base = self.pick_org_base(alias_group_id);
                let suffix = detect_org_suffix(orig);
                if alias_slot > 0 {
                    if !suffix.is_empty() {
                        format!("{base}{suffix}")
                    } else if orig.chars().count() <= 2 {
                        base.chars().take(2).collect()
                    } else {
                        base
                    }
                } else if !suffix.is_empty() {
                    format!("{base}{suffix}")
                } else {
                    format!("{base}公司")
                }
            }
            EntityCategory::Project => {
                let n = self.next_counter(category);
                let base = PROJECT_POOL[((self.seed as usize) + n - 1) % PROJECT_POOL.len()];
                if alias_slot > 0 {
                    base.chars().take(4).collect()
                } else {
                    base.to_string()
                }
            }
            EntityCategory::Phone => {
                let n = self.next_counter(category);
                if orig.starts_with("400") || orig.starts_with("800") {
                    format!("400-000-{:04}", 1000 + n)
                } else if orig.starts_with('0') || orig.starts_with('(') || orig.starts_with('（') {
                    format!("010-5550{:04}", 1000 + n)
                } else if orig.contains('-') {
                    format!("139-0013-{:04}", 9000 + n)
                } else if orig.contains(' ') {
                    format!("139 0013 {:04}", 9000 + n)
                } else {
                    format!("1390013{:04}", 9000 + n)
                }
            }
            EntityCategory::IdCard => {
                let n = self.next_counter(category);
                let upper = orig.to_ascii_uppercase();
                if upper.starts_with('E') || upper.starts_with('G') || upper.starts_with('H') || upper.starts_with('M') {
                    let prefix: String = upper.chars().take(1).collect();
                    format!("{prefix}0000{:04}", 1000 + n)
                } else if orig.len() == 15 {
                    format!("110101900101{:03}", 100 + n)
                } else {
                    format!("11010119900101{:03}X", 100 + n)
                }
            }
            EntityCategory::BankCard => {
                let n = self.next_counter(category);
                format!("622200000000{:04}", 1000 + n)
            }
            EntityCategory::CreditCode => {
                let n = self.next_counter(category);
                format!("91310000MA00{:04}0A", 1000 + n)
            }
            EntityCategory::Email => {
                let n = self.next_counter(category);
                format!("demo{:02}@example.test", n)
            }
            EntityCategory::Date => {
                if let Some(shifted) = shift_synthetic_date(orig, self.date_offset_days) {
                    shifted
                } else {
                    let n = self.next_counter(category);
                    format!("2026年09月{:02}日", ((n - 1) % 28) + 1)
                }
            }
            EntityCategory::Region => {
                let n = self.next_counter(category);
                REGION_POOL[((self.seed as usize) + n - 1) % REGION_POOL.len()].to_string()
            }
            EntityCategory::Address => {
                let n = self.next_counter(category);
                ADDRESS_POOL[((self.seed as usize) + n - 1) % ADDRESS_POOL.len()].to_string()
            }
            EntityCategory::LicensePlate => {
                let n = self.next_counter(category);
                if orig.chars().count() >= 8 {
                    format!("京AD{:05}", n)
                } else {
                    format!("京A{:05}", n)
                }
            }
            EntityCategory::Account => {
                let n = self.next_counter(category);
                format!("demo_user_{:02}", n)
            }
            EntityCategory::Amount => {
                // Only reached when proportional scaling is OFF in synthetic mode.
                let factor = choose_scale_factor(self.seed);
                scale_amount_text(orig, factor).unwrap_or_else(|| {
                    let n = self.next_counter(category);
                    format!("示例金额{:02}", n)
                })
            }
            EntityCategory::DocNo => {
                let n = self.next_counter(category);
                format!("示政发〔2026〕{}号", 100 + n)
            }
            EntityCategory::Secret => {
                let n = self.next_counter(category);
                format!("SYN_REDACTED_KEY_{:04}", n)
            }
            EntityCategory::Ip => {
                let n = self.next_counter(category);
                if orig.contains(':') {
                    format!("2001:db8::{:x}", 10 + n)
                } else {
                    format!("198.51.100.{}", 10 + (n % 200))
                }
            }
            EntityCategory::Domain => {
                let n = self.next_counter(category);
                format!("demo-{:02}.example.test", n)
            }
            EntityCategory::Url => {
                let n = self.next_counter(category);
                format!("https://demo-{:02}.example.test/ref", n)
            }
            EntityCategory::Term | EntityCategory::Sensitive => {
                let n = self.next_counter(category);
                format!("示例专词{:02}", n)
            }
        };

        let mut final_token = candidate;
        if !self.is_safe_candidate(&final_token) {
            for suffix in 2..=999 {
                let alt = format!("{final_token}-{suffix}");
                if self.is_safe_candidate(&alt) {
                    final_token = alt;
                    break;
                }
            }
        }
        self.used_tokens.insert(final_token.clone());
        final_token
    }
}

/// Irreversible masking for public disclosure / screenshots (no `.wmap` restoration).
pub fn mask_entity(orig: &str, category: EntityCategory) -> String {
    let chars: Vec<char> = orig.chars().collect();
    let len = chars.len();
    match category {
        EntityCategory::Person => match len {
            0..=1 => "*".to_string(),
            2 => format!("{}*", chars[0]),
            3 => format!("{}*{}", chars[0], chars[2]),
            _ => format!("{}{}*{}", chars[0], chars[1], chars[len - 1]),
        },
        EntityCategory::Org => {
            if len >= 6 {
                let head: String = chars[..2].iter().collect();
                let tail: String = chars[len - 2..].iter().collect();
                format!("{head}****{tail}")
            } else if len >= 3 {
                format!("{}***{}", chars[0], chars[len - 1])
            } else {
                "****".to_string()
            }
        }
        EntityCategory::Phone => {
            let digits: Vec<char> = orig.chars().filter(|c| c.is_ascii_digit()).collect();
            if digits.len() == 11 && digits[0] == '1' {
                let head: String = digits[..3].iter().collect();
                let tail: String = digits[7..].iter().collect();
                format!("{head}****{tail}")
            } else if let Some((prefix, rest)) = orig.split_once('-') {
                let rest_chars: Vec<char> = rest.chars().collect();
                if rest_chars.len() > 4 {
                    let tail: String = rest_chars[rest_chars.len() - 4..].iter().collect();
                    format!("{prefix}-****{tail}")
                } else {
                    format!("{prefix}-****")
                }
            } else if len >= 7 {
                let head: String = chars[..3].iter().collect();
                let tail: String = chars[len - 4..].iter().collect();
                format!("{head}****{tail}")
            } else {
                "****".to_string()
            }
        }
        EntityCategory::IdCard => {
            if len >= 15 {
                let head: String = chars[..6].iter().collect();
                let tail: String = chars[len - 4..].iter().collect();
                format!("{head}********{tail}")
            } else if len >= 6 {
                let head: String = chars[..2].iter().collect();
                let tail: String = chars[len - 3..].iter().collect();
                format!("{head}****{tail}")
            } else {
                "******".to_string()
            }
        }
        EntityCategory::BankCard => {
            if len >= 10 {
                let head: String = chars[..4].iter().collect();
                let tail: String = chars[len - 4..].iter().collect();
                format!("{head} **** **** {tail}")
            } else {
                "**** ****".to_string()
            }
        }
        EntityCategory::CreditCode => {
            if len >= 10 {
                let head: String = chars[..4].iter().collect();
                let tail: String = chars[len - 4..].iter().collect();
                format!("{head}**********{tail}")
            } else {
                "**********".to_string()
            }
        }
        EntityCategory::Email => {
            if let Some((local, domain)) = orig.split_once('@') {
                let first: String = local.chars().take(1).collect();
                format!("{first}***@{domain}")
            } else {
                "***@***".to_string()
            }
        }
        EntityCategory::Amount => "****".to_string(),
        EntityCategory::Date => {
            if let Some(caps) = date_ymd_cn_regex().captures(orig) {
                format!("{}年**月**日", &caps[1])
            } else if let Some(caps) = date_ym_cn_regex().captures(orig) {
                format!("{}年**月", &caps[1])
            } else if date_y_cn_regex().is_match(orig) {
                "****年".to_string()
            } else if let Some(caps) = date_ymd_sep_regex().captures(orig) {
                format!("{}-**-**", &caps[1])
            } else {
                "****".to_string()
            }
        }
        EntityCategory::Ip => {
            if orig.contains(':') {
                let head = orig.split(':').next().unwrap_or("****");
                format!("{head}:****::****")
            } else {
                let parts: Vec<&str> = orig.split('.').collect();
                if parts.len() == 4 {
                    format!("{}.{}.*.*", parts[0], parts[1])
                } else {
                    "*.*.*.*".to_string()
                }
            }
        }
        EntityCategory::Secret => {
            if orig.contains("BEGIN ") {
                "[REDACTED PRIVATE KEY]".to_string()
            } else if len >= 8 {
                let head: String = chars[..4].iter().collect();
                format!("{head}********")
            } else {
                "********".to_string()
            }
        }
        EntityCategory::LicensePlate => {
            if len >= 6 {
                let head: String = chars[..2].iter().collect();
                format!("{head}****{}", chars[len - 1])
            } else {
                "******".to_string()
            }
        }
        EntityCategory::Address => {
            if let Some(suf) =
                crate::redactor::suffix::extract_kept_entity_suffix(orig, EntityCategory::Address)
            {
                format!("****{suf}")
            } else {
                "******".to_string()
            }
        }
        _ => {
            if len >= 4 {
                format!("{}****{}", chars[0], chars[len - 1])
            } else {
                "****".to_string()
            }
        }
    }
}
