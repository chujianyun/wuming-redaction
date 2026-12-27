//! Sensitive values whose label sits in another table cell (`微信号 | wx_abc`, or a `账号` column).
//!
//! Two kinds of label:
//! - certain (`微信号`, `银行账号`, `联系电话` ...): a value of the right shape is redacted;
//! - unsure (`账号`, `工号`, `合同编号` ...): the value is only offered for review.
//!
//! Preview, export and audit share one rule: a value found this way is replaced wherever a whole
//! cell or line equals it. Distinctive codes are also replaced inside sentences.
//! Mirrored by `src/utils/tableFieldRules.ts`; `e2e/fixtures-table-fields.json` checks both.

use crate::domain::{EntityCategory, MappingEntry, MatchSource, RuleConfig};
use crate::redactor::surnames::{is_baijiaxing_person_name, is_person_column_header};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::ops::Range;
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableField {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LabelKind {
    Account,
    /// `微信`, `QQ`: also the name of a channel, so a bare number may be a count.
    BareAccount,
    Nickname,
    Bank,
    Card,
    Phone,
    IdCard,
    Passport,
    Tax,
    Person,
    Unsure(EntityCategory),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Judged {
    pub category: EntityCategory,
    pub certain: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GridHit {
    pub row: usize,
    pub col: usize,
    pub label: String,
}

struct Patterns {
    bracketed: Regex,
    account_label: Regex,
    nickname_label: Regex,
    bank_label: Regex,
    card_label: Regex,
    phone_label: Regex,
    id_label: Regex,
    passport_label: Regex,
    tax_label: Regex,
    account: Regex,
    nickname: Regex,
    bank: Regex,
    phone: Regex,
    id: Regex,
    passport: Regex,
    tax: Regex,
    code: Regex,
    secret: Regex,
    field_word: Regex,
}

fn patterns() -> &'static Patterns {
    static P: OnceLock<Patterns> = OnceLock::new();
    P.get_or_init(|| {
        let re = |s: &str| Regex::new(&format!("^(?:{s})$")).unwrap();
        Patterns {
            bracketed: Regex::new(r"（[^（）]*）|\([^()]*\)").unwrap(),
            account_label: re(r"(?:微信|QQ|qq|抖音|快手|小红书|微博|B站|b站)(?:号|号码|账号|帐号|ID|id)|(?:登录|登陆)(?:账号|帐号|名)|用户名|账号名|帐号名|会员名"),
            nickname_label: re(r"(?:微信|QQ|qq|抖音|快手|小红书|微博|B站|b站|钉钉|淘宝|支付宝|知乎|贴吧|账号|帐号|用户|平台|群)?昵称|网名"),
            bank_label: re(r"(?:银行|开户|开户行|收款|付款|对公|结算|基本户|汇款|公司)(?:账号|帐号|账户|帐户)"),
            card_label: re(r"银行卡(?:号码?)?"),
            phone_label: re(r"(?:联系|办公|咨询|值班|监督|举报|投诉|预约|服务|业务|固定|座机|公司|单位|家庭)?电话(?:号码)?|座机(?:号码?)?|固话|传真(?:号码?|电话)?|(?:联系)?手机(?:号码?)?"),
            id_label: re(r"(?:居民)?身份证(?:号码?|件号码?)?"),
            passport_label: re(r"护照(?:号码?|编号)?"),
            tax_label: re(r"税号|纳税人识别号|纳税识别号|统一社会信用代码|社会信用代码"),
            account: re(r"[A-Za-z0-9][A-Za-z0-9_.@-]{4,31}"),
            nickname: re(r"[^，。；：:,;|\t\r\n]{2,16}"),
            bank: re(r"[0-9](?:[ -]?[0-9]){8,29}"),
            phone: re(r"[+0-9(（][0-9() （）-]{5,19}"),
            id: re(r"[0-9]{14,17}[0-9Xx]"),
            passport: re(r"[A-Za-z]{0,2}[0-9]{7,10}"),
            tax: re(r"[0-9A-Z]{15,20}"),
            code: re(r"[A-Za-z0-9][A-Za-z0-9_/-]{4,29}"),
            secret: re(r"[A-Za-z0-9!@#$%^&*_+=.~-]{5,64}"),
            field_word: Regex::new(r"(?:姓名|名称|部门|备注|性别|年龄|职务|职位|岗位|单位|公司|地址|状态|类型|类别|时间|日期|金额|余额|说明|序号|编号|编码|号码|城市|地区|区域|省份|平台|渠道|来源|数量|人数|次数|用途|等级|级别|权限|角色|负责人|联系人|经办人|签名|签字|开户行|支行|银行|方式|规则|要求|备案|归属|项目|内容|标题|分组|标签|是否.*|邮箱|网址|链接|粉丝数?|笔数|有效期|结果|原因|情况)$").unwrap(),
        }
    })
}

/// `微信号（必填）：` -> `微信号`
pub fn normalize_label(raw: &str) -> String {
    if raw.chars().count() > 24 {
        return String::new();
    }
    patterns()
        .bracketed
        .replace_all(raw, "")
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '：' | ':' | '*' | '＊'))
        .collect()
}

fn label_kind(raw: &str) -> Option<LabelKind> {
    let label = normalize_label(raw);
    let p = patterns();
    let kind = match label.as_str() {
        "" => return None,
        "微信" | "QQ" | "qq" => LabelKind::BareAccount,
        "账号" | "帐号" | "账户" | "帐户" | "卡号" => LabelKind::Unsure(EntityCategory::BankCard),
        "证件号码" | "证件号" | "证件编号" => LabelKind::Unsure(EntityCategory::IdCard),
        "工号" | "员工编号" | "学号" | "合同编号" | "合同号" | "项目编号" | "工程编号"
        | "订单编号" | "订单号" | "运单号" => LabelKind::Unsure(EntityCategory::Term),
        "密码" | "口令" | "登录密码" | "初始密码" => LabelKind::Unsure(EntityCategory::Secret),
        l if p.account_label.is_match(l) => LabelKind::Account,
        l if p.nickname_label.is_match(l) => LabelKind::Nickname,
        l if p.bank_label.is_match(l) => LabelKind::Bank,
        l if p.card_label.is_match(l) => LabelKind::Card,
        l if p.phone_label.is_match(l) => LabelKind::Phone,
        l if p.id_label.is_match(l) => LabelKind::IdCard,
        l if p.passport_label.is_match(l) => LabelKind::Passport,
        l if p.tax_label.is_match(l) => LabelKind::Tax,
        l if is_person_column_header(l) => LabelKind::Person,
        _ => return None,
    };
    Some(kind)
}

fn is_field_name(raw: &str) -> bool {
    let name = normalize_label(raw);
    label_kind(raw).is_some() || (name.chars().count() <= 8 && patterns().field_word.is_match(&name))
}

fn is_empty_value(v: &str) -> bool {
    const EMPTY: &[&str] = &[
        "无", "暂无", "没有", "空", "未填", "未填写", "未设置", "未提供", "未知", "不详", "略", "待定", "待补充",
        "待确认", "是", "否", "有", "正常", "停用", "启用", "已添加", "未添加", "已绑定", "未绑定",
        "同手机", "同手机号", "同上", "同左", "见附件", "见备注", "无此项", "保密", "必填", "选填",
        "必填项", "选填项", "n/a", "na", "null", "none", "nil",
    ];
    let lower = v.to_ascii_lowercase();
    EMPTY.contains(&lower.as_str()) || !v.chars().any(char::is_alphanumeric)
}

/// `陈岚`, `王 伟`; not `安保部` or `安全员`, which also start with a surname.
fn is_person_name(v: &str) -> bool {
    let parts: Vec<&str> = v.split_whitespace().collect();
    let spaced = parts.len() > 1 && parts.iter().all(|p| p.chars().count() == 1);
    (parts.len() == 1 || spaced)
        && is_baijiaxing_person_name(&parts.concat())
        && !v.ends_with(['部', '局', '处', '科', '室', '组', '厅', '司', '员', '队', '班'])
}

fn digits(v: &str) -> usize {
    v.bytes().filter(u8::is_ascii_digit).count()
}

/// Where one cell may hold several values: `62881234、62887755`.
fn is_separator(c: char) -> bool {
    c.is_whitespace() || matches!(c, '、' | '，' | ',' | '；' | ';' | '/' | '|' | '（' | '）' | '(' | ')')
}

fn pieces(text: &str) -> impl Iterator<Item = &str> {
    text.split(is_separator).filter(|p| !p.is_empty())
}

/// A lone value, or a longer note that holds one (`62881234（行政部）`), which only the user can cut.
pub fn judge(label: &str, value: &str) -> Option<Judged> {
    judge_one(label, value).or_else(|| {
        let has_kind = !matches!(label_kind(label)?, LabelKind::Nickname | LabelKind::Unsure(EntityCategory::Secret));
        if !has_kind || value.chars().count() > 40 {
            return None;
        }
        pieces(value)
            .filter(|p| digits(p) > 0)
            .find_map(|p| judge_one(label, p).filter(|j| !(j.certain && links_inline(p))))
            .map(|j| Judged { certain: false, ..j })
    })
}

fn judge_one(label: &str, value: &str) -> Option<Judged> {
    let v = value.trim();
    let kind = label_kind(label)?;
    if v.is_empty() || is_empty_value(v) || is_field_name(v) {
        return None;
    }
    let p = patterns();
    // `0.4567` and `2026-03-01` are figures and dates.
    let account = p.account.is_match(v)
        && (v.bytes().all(|b| b.is_ascii_digit()) || v.bytes().any(|b| b.is_ascii_alphabetic()));
    let (category, fits, certain) = match kind {
        LabelKind::Account => (EntityCategory::Account, account, true),
        LabelKind::BareAccount => {
            let mixed = digits(v) > 0 && digits(v) < v.len();
            // `QQ：` is written like a field, not like a channel name.
            let colon = label.trim_end().ends_with(['：', ':']);
            (EntityCategory::Account, account, mixed || colon)
        }
        LabelKind::Nickname => {
            let plain_number = v.bytes().all(|b| b.is_ascii_digit() || b == b'.');
            (EntityCategory::Account, p.nickname.is_match(v) && !plain_number, true)
        }
        LabelKind::Bank => (EntityCategory::BankCard, p.bank.is_match(v), true),
        LabelKind::Card => {
            (EntityCategory::BankCard, p.bank.is_match(v), (15..=19).contains(&digits(v)))
        }
        LabelKind::Phone => (EntityCategory::Phone, p.phone.is_match(v) && digits(v) >= 7, true),
        LabelKind::IdCard => (EntityCategory::IdCard, p.id.is_match(v), true),
        LabelKind::Passport => (EntityCategory::IdCard, p.passport.is_match(v), true),
        LabelKind::Tax => (EntityCategory::CreditCode, p.tax.is_match(v) && digits(v) >= 6, true),
        LabelKind::Person => (EntityCategory::Person, is_person_name(v), true),
        LabelKind::Unsure(EntityCategory::Secret) => {
            (EntityCategory::Secret, p.secret.is_match(v) && digits(v) > 0, false)
        }
        LabelKind::Unsure(category) => (category, p.code.is_match(v) && digits(v) > 0, false),
    };
    fits.then_some(Judged { category, certain })
}

pub fn allowed(label: &str, judged: Judged, config: &RuleConfig) -> bool {
    match label_kind(label) {
        Some(LabelKind::IdCard) => config.id_card,
        Some(LabelKind::Passport) => config.passport,
        // Labelled codes have no switch of their own and follow the group as a whole.
        Some(LabelKind::Unsure(EntityCategory::Term)) => config.any_contact(),
        _ => config.allows(judged.category),
    }
}

/// Finds the cells that hold a labelled value: right of the label first, then the column below it.
pub fn scan_grid<S: AsRef<str>>(rows: &[Vec<S>]) -> Vec<GridHit> {
    let mut hits = Vec::new();
    let mut headers: Vec<(usize, String)> = Vec::new();
    // No values seen below `headers` yet, so the next label row belongs to the same header.
    let mut headers_open = false;
    // Labels of the row above whose cell may span further rows: (label column, value column, label).
    let mut spanning: Vec<(usize, usize, String)> = Vec::new();
    for (r, row) in rows.iter().enumerate() {
        let filled: Vec<(usize, &str)> = row
            .iter()
            .enumerate()
            .map(|(c, cell)| (c, cell.as_ref().trim()))
            .filter(|(_, cell)| !cell.is_empty())
            .collect();
        let mut taken: Vec<usize> = Vec::new();
        let mut labels: Vec<(usize, String)> = Vec::new();
        let mut next_spanning = Vec::new();
        for (i, &(c, cell)) in filled.iter().enumerate() {
            if label_kind(cell).is_none() {
                continue;
            }
            labels.push((c, cell.to_string()));
            if headers.iter().any(|(hc, _)| *hc == c) {
                continue;
            }
            if let Some(&(vc, value)) = filled.get(i + 1) {
                if fitting(cell, value) {
                    hits.push(GridHit { row: r, col: vc, label: cell.to_string() });
                    taken.push(vc);
                    // Almost any text looks like a nickname, so those need a real merged cell.
                    if label_kind(cell) != Some(LabelKind::Nickname) {
                        next_spanning.push((c, vc, cell.to_string()));
                    }
                }
            }
        }
        for (lc, vc, label) in spanning {
            let Some(at) = filled.iter().position(|(c, _)| *c == vc) else { continue };
            let label_open = !filled.iter().any(|(c, _)| (lc..vc).contains(c));
            if label_open && !taken.contains(&vc) && fitting(&label, filled[at].1) {
                hits.push(GridHit { row: r, col: vc, label: label.clone() });
                taken.push(vc);
                next_spanning.push((lc, vc, label));
            }
        }
        spanning = next_spanning;
        if !labels.is_empty() && taken.is_empty() {
            if headers_open {
                headers.retain(|(hc, _)| !filled.iter().any(|(c, _)| c == hc));
                headers.extend(labels);
            } else {
                headers = labels;
            }
            headers_open = true;
            continue;
        }
        headers_open &= filled.is_empty();
        for (c, label) in &headers {
            if taken.contains(c) {
                continue;
            }
            if let Some(&(_, value)) = filled.iter().find(|(fc, _)| fc == c) {
                if fitting(label, value) {
                    hits.push(GridHit { row: r, col: *c, label: label.clone() });
                }
            }
        }
    }
    hits
}

fn fitting(label: &str, cell: &str) -> bool {
    !cell_values(label, cell).is_empty()
}

/// The values one cell holds: each line, or each of the numbers written on it.
fn cell_values<'a>(label: &str, cell: &'a str) -> Vec<&'a str> {
    let mut out = Vec::new();
    for line in cell.split('\n').map(str::trim).filter(|l| !l.is_empty()) {
        let nickname = label_kind(label) == Some(LabelKind::Nickname);
        if !nickname {
            let parts: Vec<&str> = pieces(line).collect();
            if parts.len() > 1 && parts.iter().all(|p| judge_one(label, p).is_some()) {
                out.extend(parts);
                continue;
            }
            if judge_one(label, line).is_none() {
                out.extend(parts.into_iter().filter(|p| {
                    judge_one(label, p).is_some_and(|j| j.certain && replaced_anywhere(j.category, p))
                }));
            }
        }
        if judge(label, line).is_some() {
            out.push(line);
        }
    }
    out
}

/// Repeats a label down the rows its merged cell covers. `merges` are (row, column, last row).
pub fn fill_merged_labels(rows: &mut [Vec<String>], merges: &[(usize, usize, usize)]) {
    for &(row, col, last) in merges {
        let Some(label) = rows.get(row).and_then(|r| r.get(col)).filter(|c| label_kind(c).is_some()).cloned() else {
            continue;
        };
        for covered in rows.iter_mut().take(last + 1).skip(row + 1) {
            if let Some(cell) = covered.get_mut(col).filter(|c| c.trim().is_empty()) {
                *cell = label.clone();
            }
        }
    }
}

/// The parts of `cell` that are known values: all of it, or every piece between separators.
pub fn known_parts(text: &str, cell: Range<usize>, known: &dyn Fn(&str) -> bool) -> Vec<Range<usize>> {
    if known(&text[cell.clone()]) {
        return vec![cell];
    }
    let mut spans: Vec<Range<usize>> = Vec::new();
    for piece in pieces(&text[cell.clone()]) {
        let start = piece.as_ptr() as usize - text.as_ptr() as usize;
        spans.push(start..start + piece.len());
    }
    if spans.len() < 2 || spans.len() > 32 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < spans.len() {
        // Longest first, so a nickname with a space in it stays whole.
        let Some(j) = (i..spans.len()).rev().find(|&j| known(&text[spans[i].start..spans[j].end])) else {
            return Vec::new();
        };
        out.push(spans[i].start..spans[j].end);
        i = j + 1;
    }
    out
}

/// The labelled values of one table, each listed once.
pub fn fields_in_grid<S: AsRef<str>>(rows: &[Vec<S>]) -> Vec<TableField> {
    let mut out = Vec::new();
    for hit in scan_grid(rows) {
        for value in cell_values(&hit.label, rows[hit.row][hit.col].as_ref()) {
            let field = TableField { label: hit.label.trim().to_string(), value: value.to_string() };
            if !out.contains(&field) {
                out.push(field);
            }
        }
    }
    out
}

fn trimmed_range(text: &str, start: usize, end: usize) -> Range<usize> {
    let raw = &text[start..end];
    let s = start + (raw.len() - raw.trim_start().len());
    s..s + raw.trim().len()
}

fn csv_rows(text: &str) -> Vec<Vec<Range<usize>>> {
    let bytes = text.as_bytes();
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let (mut start, mut i, mut quoted) = (0, 0, false);
    let push = |row: &mut Vec<Range<usize>>, start: usize, end: usize| {
        let mut r = trimmed_range(text, start, end);
        if r.len() >= 2 && text[r.clone()].starts_with('"') && text[r.clone()].ends_with('"') {
            r = trimmed_range(text, r.start + 1, r.end - 1);
        }
        row.push(r);
    };
    while i < bytes.len() {
        match bytes[i] {
            b'"' => quoted = !quoted,
            b',' if !quoted => {
                push(&mut row, start, i);
                start = i + 1;
            }
            b'\n' if !quoted => {
                push(&mut row, start, i);
                rows.push(std::mem::take(&mut row));
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    push(&mut row, start, text.len());
    rows.push(row);
    rows
}

fn delimited_rows(text: &str) -> Vec<Vec<Range<usize>>> {
    let mut rows = Vec::new();
    let mut line_start = 0;
    for line in text.split('\n') {
        let mut row = Vec::new();
        let delim = if line.contains('\t') { '\t' } else { '|' };
        let mut start = line_start;
        for (i, _) in line.match_indices(delim) {
            row.push(trimmed_range(text, start, line_start + i));
            start = line_start + i + 1;
        }
        row.push(trimmed_range(text, start, line_start + line.len()));
        if delim == '|' && row.len() > 1 {
            // `| a | b |` has an empty piece outside each edge.
            if row.last().is_some_and(|r| r.is_empty()) {
                row.pop();
            }
            if row.first().is_some_and(|r| r.is_empty()) {
                row.remove(0);
            }
        }
        rows.push(row);
        line_start += line.len() + 1;
    }
    rows
}

fn is_rule_line(text: &str, row: &[Range<usize>]) -> bool {
    row.iter().all(|r| !r.is_empty() && text[r.clone()].chars().all(|c| matches!(c, '-' | ':' | ' ')))
}

/// Whole cells and whole lines of `text`. `is_csv` splits on commas.
pub fn whole_cells(text: &str, is_csv: bool) -> Vec<Range<usize>> {
    let rows = if is_csv { csv_rows(text) } else { delimited_rows(text) };
    rows.into_iter().flatten().filter(|r| !r.is_empty()).collect()
}

/// Labelled values in plain text tables: tab-separated, Markdown or CSV.
pub fn fields_in_text(text: &str, is_csv: bool) -> Vec<TableField> {
    let rows = if is_csv { csv_rows(text) } else { delimited_rows(text) };
    let mut out: Vec<TableField> = Vec::new();
    let mut table: Vec<Vec<&str>> = Vec::new();
    let mut flush = |table: &mut Vec<Vec<&str>>| {
        for field in fields_in_grid(table) {
            if !out.contains(&field) {
                out.push(field);
            }
        }
        table.clear();
    };
    for row in rows {
        if row.len() < 2 {
            flush(&mut table);
        } else if !is_rule_line(text, &row) {
            table.push(row.into_iter().map(|r| &text[r]).collect());
        }
    }
    flush(&mut table);
    out
}

/// Codes distinctive enough to be the same thing anywhere in the text.
pub fn links_inline(value: &str) -> bool {
    let code = value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'@'));
    let has_letter = value.bytes().any(|b| b.is_ascii_alphabetic());
    code && ((has_letter && digits(value) > 0 && value.len() >= 6) || digits(value) >= 9)
}

/// Values replaced wherever they appear: distinctive codes, and people named under a name label.
pub fn replaced_anywhere(category: EntityCategory, value: &str) -> bool {
    category == EntityCategory::Person || links_inline(value)
}

/// Rule-detected values too short or too ordinary to be replaced inside other text.
pub fn whole_cell_only(entry: &MappingEntry) -> bool {
    entry.source == MatchSource::Regex
        && match entry.category {
            EntityCategory::Account => !links_inline(&entry.orig),
            EntityCategory::Phone => {
                entry.orig.len() <= 8 && entry.orig.bytes().all(|b| b.is_ascii_digit())
            }
            _ => false,
        }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_fixture_cases() {
        let raw = include_str!("../../../e2e/fixtures-table-fields.json");
        let cases: serde_json::Value = serde_json::from_str(raw).unwrap();
        let grid = |v: &serde_json::Value| -> Vec<Vec<String>> {
            v.as_array()
                .unwrap()
                .iter()
                .map(|r| r.as_array().unwrap().iter().map(|c| c.as_str().unwrap().to_string()).collect())
                .collect()
        };
        let mut failures = Vec::new();
        for case in cases["values"].as_array().unwrap() {
            let (l, v, certain) =
                (case[0].as_str().unwrap(), case[1].as_str().unwrap(), case[2] == "auto");
            let s = |t: &str| t.to_string();
            let layouts = [
                vec![vec![s(l), s(v)]],
                vec![vec![format!("{l}："), s(v)]],
                vec![vec![s(l), s(""), s(v)]],
                vec![vec![s(l)], vec![s(v)]],
                vec![vec![s("部门"), s(l), s("备注")], vec![s("采购部"), s(v), s("正常")]],
                vec![vec![s("部门"), s(l)], vec![s(""), s("")], vec![s("采购部"), s(v)]],
                vec![vec![s("姓名"), s("陈岚"), s(l), s(v)]],
            ];
            for (i, rows) in layouts.iter().enumerate() {
                let mut got = fields_in_grid(rows);
                got.retain(|f| f.label != "姓名");
                let certain = certain || (i == 1 && matches!(l, "微信" | "QQ"));
                let ok = got.len() == 1
                    && got[0].value == v
                    && judge(&got[0].label, v).unwrap().certain == certain;
                if !ok {
                    failures.push(format!("{l} {v} layout {i}: {got:?}"));
                }
            }
        }
        for case in cases["untouched"].as_array().unwrap() {
            let got = fields_in_grid(&grid(case));
            if !got.is_empty() {
                failures.push(format!("{case} -> {got:?}"));
            }
        }
        for case in cases["grids"].as_array().unwrap() {
            let got: Vec<String> = fields_in_grid(&grid(&case[0])).into_iter().map(|f| f.value).collect();
            let mut got = got;
            got.sort();
            let mut want: Vec<&str> = case[1].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
            want.sort();
            if got != want {
                failures.push(format!("{case} -> {got:?}"));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn plain_text_tables_are_read_too() {
        let want = vec![TableField { label: "微信号".into(), value: "wx_chen8866".into() }];
        assert_eq!(fields_in_text("部门\t微信号\n采购部\twx_chen8866", false), want);
        assert_eq!(fields_in_text("| 部门 | 微信号 |\n| --- | --- |\n| 采购部 | wx_chen8866 |", false), want);
        assert_eq!(fields_in_text("部门,微信号\r\n\"采购,部\",\"wx_chen8866\"\r\n", true), want);
        assert!(fields_in_text("微信号\nwx_chen8866", false).is_empty());
    }
}
