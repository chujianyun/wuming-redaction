//! Deterministic L2 general enterprise & industry institution recognizer (Feedback #78).
//!
//! Two-channel layered architecture mirroring `addresses.rs`:
//! - Channel 1 (Strong statutory corporate & legal-service entities):
//!   `(?:集团)?(?:股份)?有限(?:责任)?公司`, `股份公司`, `集团公司`, `合伙企业`,
//!   `律师事务所`, `会计师事务所`, `税务师事务所`, `资产评估事务所`, `公证处`,
//!   plus automatic attachment of adjacent branch units (`中心支公司`, `分公司`, `支公司`, `营业部`, `办事处`).
//! - Channel 2 (High-specificity industry institutions with strict FP guards):
//!   - Medical: `中西医结合医院`, `妇幼保健院`, `保健院`, `卫生院`, `医院` (covers specialty & brand hospitals),
//!     `口腔诊所`, `中医诊所`, `医疗美容门诊部`, `诊所`, `门诊部`, `健康体检中心`, `体检中心`, `医疗中心`,
//!     `中心血站`, `连锁药房`, `大药房`.
//!   - Media & Publishing: `广播电视台`, `电视台`, `日报社`, `晚报社`, `晨报社`, `早报社`,
//!     `商报社`, `时报社`, `报社`, `出版社`, `杂志社`, `通讯社`.
//!   - Research & Engineering: `研究院`, `设计院`, `研究所`.
//!   - Finance & Higher Education: `银行` (with optional `中心支行`/`分行`/`支行`/`营业部` attachment),
//!     `大学`, `学院`.
//!
//! Runs after `resolve_public_org_spans` so statutory party/government/grassroots/public-hospital
//! rules always keep priority, while cleanly absorbing strictly-contained bare `Region` spans.
//! When `RuleConfig.org_general` is disabled, `suspects.rs` gracefully falls back to flagging these
//! terms for manual review.
//!
//! Strictly mirrored 1:1 in `src/utils/generalOrgRules.ts`.

use crate::domain::{EntityCategory, MatchSource, Span};
use crate::redactor::regions::find_whitelist_ranges;
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

const ORG_ALWAYS_LEAD: &[&str] = &[
    "委托", "根据", "关于", "以及", "包括", "通过", "其中", "我们", "甲方", "乙方", "丙方",
    "供应商", "名称", "单位", "隶属于", "收购", "来自", "位于", "坐落于", "就职于", "任职于",
    "加入", "例如", "比如", "或者", "什么", "依托", "当地", "推荐", "接触过", "一些", "许多",
    "很多", "前往", "来到", "回到", "走进", "走访", "调研", "联系", "通知", "通报", "抄送",
    "报送", "印发", "召开", "举办", "开展", "联合", "协调", "指导", "检查", "督导", "毕业于",
    "就读于", "供职于", "受雇于", "由", "的", "了", "在", "是", "将", "从", "给", "把", "被",
    "赴", "请",
];

const ORG_UNLESS_SHORT_LEAD: &[&str] = &["与", "和", "及", "向", "对", "为", "到", "至", "于", "去"];

/// Exact generic stems that describe a category of org rather than naming a specific entity.
const GENERIC_ORGS: &[&str] = &[
    "商业", "人民", "中央", "综合", "三甲", "二甲", "一甲", "三级", "二级", "一级", "重点",
    "国有", "上市", "大型", "中型", "小型", "跨国", "附属", "专科", "社区", "私立", "公立",
    "公办", "民办", "普通", "名牌", "投资", "开放", "合作", "开户", "付款", "收款", "发卡",
    "头部", "科技", "股份", "网上", "网络", "手机", "企业", "外资", "内资", "合资", "独资",
    "地方", "律师", "会计师", "税务师", "知名", "著名", "顶尖", "一流", "国内", "国外", "海外",
    "国际", "全国", "老年", "高等", "职业", "本科", "成人", "所在", "相关", "有关", "互联网",
    "全资", "控股", "省级", "市级", "州级", "县级", "区级", "各级", "各地", "主流", "官方",
    "本地", "新闻", "附近", "周边", "当地", "乡镇", "基层", "农村", "城市", "城乡", "民营",
    "个体", "定点", "便民", "正规", "专业", "私人", "私营", "私家", "宠物", "动物", "总部",
    "分支", "下属", "所属", "兄弟", "友好", "第三方", "所有", "全部", "各类", "各大", "多个",
    "部分", "新建", "原有", "现有", "中心", "示范", "标准", "标准化", "医保定点", "连锁",
    "平价", "零售", "传统", "现代", "权威", "党报", "都市", "财经", "体育", "行业",
    // Bare medical specialty descriptors (must NOT trigger standalone like `眼科医院诊疗规范`)
    "口腔", "牙科", "眼科", "骨科", "儿科", "妇科", "产科", "妇产", "男科", "脑科", "胸科",
    "中医", "西医", "中西医", "精神", "精神病", "传染病", "皮肤病", "肾脏病", "心血管病",
    "肝病", "肿瘤", "康复", "美容", "整形", "医美", "体检", "健康", "儿童", "妇幼",
];

/// Generic adjectival prefixes that disqualify Channel-2 weak suffixes (e.g. `三甲综合医院`,
/// `公立眼科医院`, `地方日报社`, `普通本科大学`, `国有商业银行`, `附近口腔诊所`),
/// while never blocking Channel-1 statutory corporate names or real names starting with
/// `中国`/`人民`/`中央`/`北京`/`楚雄`.
const GENERIC_ORG_PREFIXES: &[&str] = &[
    "三甲", "二甲", "一甲", "三级", "二级", "公立", "私立", "公办", "民办", "民营", "普通",
    "重点", "名牌", "知名", "国有", "外资", "合资", "大型", "中型", "小型", "附近", "周边",
    "当地", "本地", "地方", "省级", "市级", "州级", "县级", "区级", "各级", "各地", "主流",
    "官方", "定点", "便民", "乡镇", "基层", "正规", "专业", "一家", "多家", "某家", "这家",
    "那家", "各类", "各大", "多个", "所有", "全部", "相关", "有关", "所在", "下属", "所属",
    "国家级", "乡级", "镇级", "村级",
];

/// Verbs that commonly precede a kind of org (`建成县级医院`, `新建市医院`). Used only to see that
/// what follows is generic; they are never cut off a specific name.
const GENERIC_ORG_VERBS: &[&str] = &[
    "建成", "建设", "新建", "改建", "扩建", "筹建", "创建", "打造", "改造", "推进", "支持", "设立",
    "开办", "升级", "提升", "发展", "整合",
];

pub(crate) fn is_generic_after_verb(body: &str) -> bool {
    GENERIC_ORG_VERBS.iter().any(|v| {
        body.strip_prefix(v).is_some_and(|rest| {
            matches!(rest, "省" | "市" | "州" | "县" | "区" | "乡" | "镇" | "村")
                || GENERIC_ORGS.contains(&rest)
                || GENERIC_ORG_PREFIXES.iter().any(|p| rest.starts_with(p))
        })
    })
}

struct GeneralOrgMatchers {
    suffix_re: Regex,
}

fn matchers() -> &'static GeneralOrgMatchers {
    static M: OnceLock<GeneralOrgMatchers> = OnceLock::new();
    M.get_or_init(|| GeneralOrgMatchers {
        suffix_re: Regex::new(
            concat!(
                // Channel 1: statutory corporate & legal-service entities
                r"(?:集团)?(?:股份)?有限(?:责任)?公司|股份公司|集团公司|合伙企业|",
                r"律师事务所|会计师事务所|税务师事务所|资产评估事务所|公证处|",
                // Branch / sub-unit tails (merged onto preceding company/bank or guarded standalone)
                r"中心支公司|分公司|支公司|营业部|办事处|中心支行|分行|支行|",
                // Channel 2: Medical
                r"中西医结合医院|妇幼保健院|保健院|卫生院|医院|",
                r"口腔诊所|中医诊所|医疗美容门诊部|诊所|门诊部|",
                r"健康体检中心|体检中心|医疗中心|中心血站|连锁药房|大药房|",
                // Channel 2: Media & Publishing
                r"广播电视台|电视台|日报社|晚报社|晨报社|早报社|商报社|时报社|报社|出版社|杂志社|通讯社|",
                // Channel 2: Research & Engineering
                r"研究院|设计院|研究所|",
                // Channel 2: Finance & Higher Education
                r"银行|大学|学院"
            ),
        )
        .expect("valid general org regex"),
    })
}

fn is_han(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

fn next_char(text: &str, at: usize) -> Option<char> {
    text[at..].chars().next()
}

fn is_channel1_strong(suffix: &str) -> bool {
    suffix.ends_with("有限公司")
        || suffix.ends_with("有限责任公司")
        || matches!(
            suffix,
            "股份公司"
                | "集团公司"
                | "合伙企业"
                | "律师事务所"
                | "会计师事务所"
                | "税务师事务所"
                | "资产评估事务所"
                | "公证处"
        )
}

fn is_branch_suffix(suffix: &str) -> bool {
    matches!(
        suffix,
        "中心支公司" | "分公司" | "支公司" | "营业部" | "办事处" | "中心支行" | "分行" | "支行"
    )
}

fn can_attach_branch(prev_text: &str, branch_suffix: &str) -> bool {
    match branch_suffix {
        "中心支公司" | "分公司" | "支公司" | "办事处" => {
            prev_text.ends_with("公司") || prev_text.ends_with("企业")
        }
        "营业部" => {
            prev_text.ends_with("公司")
                || prev_text.ends_with("银行")
                || prev_text.ends_with("证券")
                || prev_text.ends_with("分行")
                || prev_text.ends_with("支行")
        }
        "中心支行" | "分行" | "支行" => {
            prev_text.ends_with("银行")
                || (prev_text.contains("银行") && prev_text.ends_with("公司"))
        }
        _ => false,
    }
}

fn is_known_brand_ending(body: &str) -> bool {
    if let Some(before_he) = body.strip_suffix('和') {
        if before_he
            .chars()
            .next_back()
            .is_some_and(|c| "万协仁太泰嘉颐祥康永益致润恒顺惠瑞宏景博福".contains(c))
        {
            return true;
        }
    }
    const BRAND_ENDINGS: &[&str] = &[
        "光大", "恒大", "正大", "远大", "华大", "盛大", "北大", "浙大", "交大", "复大", "中大",
        "华为",
    ];
    BRAND_ENDINGS.iter().any(|b| body.ends_with(b))
}

fn trim_lead(text: &str, start: usize, body_end: usize) -> usize {
    let mut cut = start;
    for cue in ORG_ALWAYS_LEAD {
        if let Some(pos) = text[cut..body_end].rfind(cue) {
            cut += pos + cue.len();
        }
    }
    for cue in ORG_UNLESS_SHORT_LEAD {
        let body = &text[cut..body_end];
        let found = body.rmatch_indices(cue).map(|(p, _)| p).find(|&p| {
            let after = p + cue.len();
            let inside_name = (*cue == "为" && body[..p].ends_with('华'))
                || (*cue == "和"
                    && body[after..].starts_with(['平', '谐', '信', '记', '美', '顺', '康', '泰', '瑞']));
            !inside_name && body[after..].chars().count() >= 2
        });
        if let Some(p) = found {
            cut += p + cue.len();
        }
    }
    cut
}

fn is_continuation_false_positive(suffix: &str, next: Option<char>) -> bool {
    let Some(c) = next else {
        return false;
    };
    match suffix {
        "大学" => "生里毕城英期时课校习霸问".contains(c),
        "银行" => "卡业家账流款存贷汇行界系间股从协监".contains(c),
        "学院" => "派风制奖路".contains(c),
        _ => false,
    }
}

fn inside_whitelist(start: usize, end: usize, wl_ranges: &[(usize, usize)]) -> bool {
    wl_ranges
        .iter()
        .any(|&(ws, we)| ws <= start && end <= we)
}

fn scan_general_org_ranges(text: &str) -> Vec<(usize, usize)> {
    let mut out: Vec<(usize, usize)> = Vec::new();
    for m in matchers().suffix_re.find_iter(text) {
        let suffix = m.as_str();
        let floor = out.last().map_or(0, |&(_, end)| end);
        let mut start = m.start();
        for (count, (idx, c)) in text[floor..m.start()].char_indices().rev().enumerate() {
            if count >= 20 || !(is_han(c) || "（）()".contains(c)) {
                break;
            }
            start = floor + idx;
        }

        // Merge attached branch / sub-unit onto the immediately preceding company or bank:
        // e.g. `中国人民健康保险股份有限公司` + `云南` + `分公司`,
        //      `杭州云启科技有限公司` + `上海` + `分公司`,
        //      `光大银行` + `昆明` + `分行`.
        if let Some(&(prev_start, prev_end)) = out.last() {
            if start == prev_end && text[start..m.start()].chars().count() <= 10 {
                let prev_text = &text[prev_start..prev_end];
                let gap = &text[start..m.start()];
                let clean_gap = !ORG_UNLESS_SHORT_LEAD.iter().any(|c| gap.contains(c))
                    && !ORG_ALWAYS_LEAD.iter().any(|c| gap.contains(c));
                let attachable = clean_gap
                    && (can_attach_branch(prev_text, suffix)
                        || (prev_text.ends_with("大学")
                            && matches!(suffix, "医院" | "学院" | "研究院" | "研究所")));
                if attachable {
                    out.last_mut().unwrap().1 = m.end();
                    continue;
                }
            }
        }

        // Standalone `办事处` / `分行` / `支行` / `营业部` without a preceding company/bank are
        // too ambiguous for automatic L2 redaction (leave to `public_org` or manual suspects).
        if matches!(suffix, "办事处" | "分行" | "支行" | "中心支行" | "营业部") {
            continue;
        }

        let sentence_start = start;
        start = trim_lead(text, start, m.start());
        while let Some(c) = next_char(text, start).filter(|_| start < m.start()) {
            let body = &text[start..m.start()];
            let stray = "）)".contains(c)
                || (c == '（' && !body.contains('）'))
                || (c == '(' && !body.contains(')'));
            if !stray {
                break;
            }
            start += c.len_utf8();
        }

        let body = &text[start..m.start()];
        let body_len = body.chars().count();
        if body_len < 2 {
            continue;
        }

        let strong = is_channel1_strong(suffix);
        let weak = !strong;

        if is_continuation_false_positive(suffix, next_char(text, m.end())) {
            continue;
        }

        let bare_suffix = weak
            && body.ends_with(['和', '与', '及', '或', '为', '对', '向', '到', '大', '小', '些', '流'])
            && !is_known_brand_ending(body);
        let generic_start = body.starts_with([
            '某', '各', '该', '本', '每', '这', '那', '两', '几', '多', '一', '其', '等', '家',
            '所', '个', '此',
        ]);
        let generic_prefix =
            weak && (GENERIC_ORG_PREFIXES.iter().any(|p| body.starts_with(p)) || is_generic_after_verb(body));
        let generic =
            bare_suffix || generic_start || generic_prefix || GENERIC_ORGS.contains(&body);
        if generic {
            continue;
        }

        // Standalone branch suffixes (`XX分公司`/`XX支公司`) require clean non-generic prefix and
        // modest length.
        let max_weak_body = if is_branch_suffix(suffix) {
            if start == sentence_start { 6 } else { 8 }
        } else if start == sentence_start {
            8
        } else {
            10
        };
        let run_on = weak && body_len > max_weak_body;
        if run_on {
            continue;
        }

        out.push((start, m.end()));
    }
    out
}

pub fn find_general_org_spans(text: &str, whitelist: &HashSet<String>) -> Vec<Span> {
    let wl_ranges = find_whitelist_ranges(text, whitelist);
    let mut out = Vec::new();
    for (start, end) in scan_general_org_ranges(text) {
        let val = &text[start..end];
        if whitelist.contains(val) || inside_whitelist(start, end, &wl_ranges) {
            continue;
        }
        out.push(Span {
            start,
            end,
            text: val.to_string(),
            category: EntityCategory::Org,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        });
    }
    out
}

/// Post-pass run immediately after `resolve_public_org_spans` when `config.org_general` is enabled.
///
/// Guarantees:
/// - Never overwrites or splits an already-accepted `PublicOrg`, `Dict`, `Model`, `Address`,
///   `Person`, `DocNo`, `Url`, or custom-tagged span.
/// - Cleanly absorbs strictly-contained bare `Region` spans (e.g. `杭州市` inside
///   `杭州市云启科技有限公司` or `云南省` inside `中国人民健康保险股份有限公司云南省分公司`)
///   so the full enterprise/institution stays a single `Org` token.
pub fn resolve_general_org_spans(
    text: &str,
    spans: Vec<Span>,
    whitelist: &HashSet<String>,
) -> Vec<Span> {
    let proposals = find_general_org_spans(text, whitelist);
    if proposals.is_empty() {
        return spans;
    }

    let mut chosen: Vec<Span> = Vec::new();
    for prop in proposals {
        if chosen
            .iter()
            .any(|c| prop.start < c.end && c.start < prop.end)
        {
            continue;
        }
        let valid_absorption = spans
            .iter()
            .filter(|s| s.start < prop.end && prop.start < s.end)
            .all(|s| {
                s.category == EntityCategory::Region
                    && s.custom_code.is_none()
                    && s.start >= prop.start
                    && s.end <= prop.end
                    && (prop.end - prop.start) > (s.end - s.start)
            });
        if valid_absorption {
            chosen.push(prop);
        }
    }
    if chosen.is_empty() {
        return spans;
    }

    chosen.sort_by_key(|p| p.start);

    let mut out: Vec<Span> = Vec::with_capacity(spans.len() + chosen.len());
    let mut si = 0usize;
    let mut pi = 0usize;
    while pi < chosen.len() {
        let mut prop = chosen[pi].clone();
        while si < spans.len() && spans[si].end <= prop.start {
            out.push(spans[si].clone());
            si += 1;
        }
        let mut has_dict = false;
        while si < spans.len() && spans[si].start < prop.end {
            if spans[si].source == MatchSource::Dict {
                has_dict = true;
            }
            si += 1;
        }
        if has_dict {
            prop.source = MatchSource::Dict;
        }
        out.push(prop);
        pi += 1;
    }
    while si < spans.len() {
        out.push(spans[si].clone());
        si += 1;
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hits(text: &str) -> Vec<String> {
        find_general_org_spans(text, &HashSet::new())
            .into_iter()
            .map(|s| s.text)
            .collect()
    }

    #[test]
    fn recognizes_all_nine_feedback_78_items_and_industry_orgs() {
        let cases = [
            ("可以坐24路公交车到楚雄万和医院", vec!["楚雄万和医院"]),
            ("楚雄复明眼科医院", vec!["楚雄复明眼科医院"]),
            ("楚雄长生肾脏病医院", vec!["楚雄长生肾脏病医院"]),
            ("楚雄民康医院", vec!["楚雄民康医院"]),
            ("我在楚雄日报社上班", vec!["楚雄日报社"]),
            (
                "到了中国人民健康保险股份有限公司云南分公司附近",
                vec!["中国人民健康保险股份有限公司云南分公司"],
            ),
            ("大姚博爱医院", vec!["大姚博爱医院"]),
            ("广通传染病医院", vec!["广通传染病医院"]),
            ("南华精神病医院", vec!["南华精神病医院"]),
            ("委托杭州云启科技有限公司实施", vec!["杭州云启科技有限公司"]),
            (
                "杭州云启科技有限公司上海分公司盖章",
                vec!["杭州云启科技有限公司上海分公司"],
            ),
            ("开户行是光大银行昆明分行", vec!["光大银行昆明分行"]),
            ("委托中伦律师事务所代理", vec!["中伦律师事务所"]),
            ("毕业于清华大学", vec!["清华大学"]),
            ("在北京协和医院复查", vec!["北京协和医院"]),
            ("楚雄小白兔口腔诊所", vec!["楚雄小白兔口腔诊所"]),
            ("已向楚雄广播电视台供稿", vec!["楚雄广播电视台"]),
            ("甲公司由上海远航设计院承接", vec!["上海远航设计院"]),
        ];
        for (input, want) in cases {
            assert_eq!(hits(input), want, "failed on input: {input}");
        }
    }

    #[test]
    fn blocks_generic_and_compound_prose_false_positives() {
        let prose = [
            "某某有限公司",
            "该公司是一家有限公司",
            "各大学与商业银行",
            "大学生活动",
            "大学毕业后的大学生",
            "学院派与大学城",
            "渠道和银行对接",
            "合同和银行账户",
            "银行卡与银行流水",
            "云南省银行从业协会",
            "个人和医院沟通",
            "三甲医院和公立医院",
            "公立眼科医院与民营口腔诊所",
            "眼科医院诊疗规范",
            "精神病医院管理办法",
            "传染病医院防控方案",
            "各大银行和地方日报社",
            "省级电视台报道",
            "附近口腔诊所",
            "去医院药房拿药",
            "普通大学和重点大学",
            "国有商业银行",
        ];
        for text in prose {
            let found = hits(text);
            assert!(found.is_empty(), "false positive on `{text}`: {found:?}");
        }
    }
}
