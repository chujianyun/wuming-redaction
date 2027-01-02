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
use crate::redactor::law_titles::LawTitles;
use crate::redactor::place_guard::{ends_with_verb_and_level, is_level_only, strip_actions};
use crate::redactor::regions::find_whitelist_ranges;
use crate::redactor::suffix::{extract_corporate_industry, ORG_INDUSTRY_CORES};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

pub(crate) const ORG_ALWAYS_LEAD: &[&str] = &[
    "委托", "根据", "关于", "以及", "包括", "包含", "不含", "另含", "含有", "通过", "其中", "我们", "甲方", "乙方", "丙方",
    "供应商", "名称", "单位", "隶属于", "收购", "来源于", "源于", "来自", "位于", "坐落于",
    "就职于", "任职于", "加入", "例如", "比如", "或者", "什么", "依托", "当地", "推荐",
    "接触过", "一些", "许多", "很多", "前往", "来到", "回到", "走进", "走访", "调研", "联系",
    "通知", "通报", "抄送", "报送", "印发", "召开", "举办", "开展", "联合", "协调", "指导",
    "检查", "督导", "毕业于", "就读于", "供职于", "受雇于", "仅限于", "仅限", "限于", "面向",
    "针对", "涉及", "属于", "归属", "按照", "依据", "严厉打击", "打击", "由", "的", "了",
    "在", "是", "将", "从", "给", "把", "被", "赴", "请",
];

pub(crate) const ORG_UNLESS_SHORT_LEAD: &[&str] =
    &["与", "和", "及", "向", "对", "为", "到", "至", "于", "去"];

/// Exact generic stems that describe a category of org rather than naming a specific entity.
pub(crate) const GENERIC_ORGS: &[&str] = &[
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
pub(crate) const GENERIC_ORG_PREFIXES: &[&str] = &[
    "三甲", "二甲", "一甲", "三级", "二级", "公立", "私立", "公办", "民办", "民营", "普通",
    "重点", "名牌", "知名", "国有", "外资", "合资", "大型", "中型", "小型", "附近", "周边",
    "当地", "本地", "地方", "省级", "市级", "州级", "县级", "区级", "各级", "各地", "主流",
    "官方", "定点", "便民", "乡镇", "基层", "正规", "专业", "一家", "多家", "某家", "这家",
    "那家", "各类", "各大", "多个", "所有", "全部", "相关", "有关", "所在", "下属", "所属",
    "国家级", "乡级", "镇级", "村级",
];

/// Well-known proper bank stems that may collide with verbs or generic modifiers (e.g. `建设银行`,
/// `农业发展银行`, `农村商业银行`, `村镇银行`) and must never be dropped as generic phrases.
pub(crate) fn is_known_proper_bank_body(body: &str) -> bool {
    matches!(
        body,
        "建设"
            | "中国建设"
            | "农业发展"
            | "中国农业发展"
            | "农村商业"
            | "村镇"
            | "邮政储蓄"
            | "中国邮政储蓄"
            | "国家开发"
            | "进出口"
            | "中国进出口"
    ) || body.ends_with("农村商业")
        || body.ends_with("村镇")
        || body.ends_with("农业发展")
        || body.ends_with("邮政储蓄")
}

/// Exact non-name operational roles before `银行` (`储蓄银行`, `合作银行`, `政策性银行`, etc.).
const GENERIC_BANK_EXACT_BODIES: &[&str] = &[
    "储蓄", "合作", "政策性", "股份制", "城市商业", "地方商业", "大型商业", "国有商业",
    "外资商业", "中资", "民营商业", "虚拟", "影子", "系统重要性", "主要", "其他", "其余",
    "各家", "境内外", "境外", "境内", "同业", "往来", "对接", "签约", "理财", "按揭",
    "贴现", "承兑", "保函", "融资", "转账", "汇款", "收付", "基本户", "一般户", "账户",
    "业务", "资金",
];

/// Operational / governance modifiers at the tail of a `银行` body (`定期存款银行`,
/// `严格规范资金存放银行`, `充分评估资金存放银行`, `加强协定存款银行`, `开户银行`, `托管银行`, etc.).
const GENERIC_BANK_TAIL_MODIFIERS: &[&str] = &[
    "定期存款", "活期存款", "协定存款", "通知存款", "结构性存款", "大额存单", "存款",
    "财政资金存放", "资金存放", "公款存放", "存放", "开户", "结算", "清算", "托管",
    "监管", "经办", "代理", "代发", "主办", "承销", "分销", "代销", "代扣", "代收",
    "代付", "归集", "专户", "贷款", "放款", "借款", "授信", "收单", "收款", "付款",
    "发卡", "指定", "入选", "候选", "备选", "中标", "拟选", "承贷", "业务合作",
    "战略合作", "金融合作", "银企合作",
];

pub(crate) fn is_generic_bank_body(body: &str) -> bool {
    if is_known_proper_bank_body(body) {
        return false;
    }
    body.contains("银行")
        || (body.ends_with("合作") && !body.ends_with("农村合作"))
        || GENERIC_BANK_EXACT_BODIES.contains(&body)
        || GENERIC_BANK_TAIL_MODIFIERS
            .iter()
            .any(|tail| body.ends_with(tail))
}

/// Non-name modifiers before bare `集团` in suspects (`利益集团`, `犯罪集团`, `大型企业集团`, etc.).
const GENERIC_GROUP_EXACT_BODIES: &[&str] = &[
    "利益", "犯罪", "黑恶", "恐怖", "涉黑", "涉恶", "传销", "诈骗", "走私", "贩毒",
    "邪教", "政治", "军事", "武装", "反对", "内部", "企业", "产业", "行业", "商业",
    "金融", "资本", "跨国", "大型", "中型", "小型", "国有", "民营", "私营", "外资",
    "合资", "上市", "控股", "龙头", "头部", "骨干", "核心", "相关", "有关",
];

const GENERIC_GROUP_TAIL_MODIFIERS: &[&str] = &[
    "利益", "犯罪", "黑恶", "恐怖", "涉黑", "涉恶", "传销", "诈骗", "走私", "贩毒",
    "邪教", "企业", "产业", "行业", "跨国", "垄断",
];

pub(crate) fn is_generic_group_body(body: &str) -> bool {
    GENERIC_GROUP_EXACT_BODIES.contains(&body)
        || GENERIC_GROUP_TAIL_MODIFIERS
            .iter()
            .any(|tail| body.ends_with(tail))
}

/// `建成县级`, `新建市`, `筹建县中`: a verb and a kind of org, so nothing is named. Verbs are never cut
/// off a specific name.
pub(crate) fn is_generic_after_verb(body: &str) -> bool {
    let rest = strip_actions(body);
    ends_with_verb_and_level(body)
        || rest.len() < body.len()
            && (rest.is_empty()
                || is_level_only(rest)
                || GENERIC_ORGS.contains(&rest)
                || GENERIC_ORG_PREFIXES.iter().any(|p| rest.starts_with(p)))
}

/// Shared Channel-2 / weak-suffix generic-phrase guard used by both `general_org` and `suspects`.
pub(crate) fn is_weak_org_generic(body: &str, suffix: &str) -> bool {
    if suffix == "银行" && is_known_proper_bank_body(body) {
        return false;
    }
    let bare_suffix = body
        .ends_with(['和', '与', '及', '或', '为', '对', '向', '到', '大', '小', '些', '流', '于', '自', '限'])
        && !is_known_brand_ending(body);
    let generic_start = body.starts_with([
        '某', '各', '该', '本', '每', '这', '那', '两', '几', '多', '一', '其', '等', '家',
        '所', '个', '此',
    ]);
    let generic_prefix = GENERIC_ORG_PREFIXES.iter().any(|p| body.starts_with(p))
        || is_generic_after_verb(body);
    let suffix_specific = (suffix == "银行" && is_generic_bank_body(body))
        || (suffix == "集团" && is_generic_group_body(body));
    bare_suffix || generic_start || generic_prefix || GENERIC_ORGS.contains(&body) || suffix_specific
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
                // Channel 2: Sole proprietorships, factories & short corporate forms (Feedback #148/#149)
                r"审计事务所|经营部|经销部|工作室|商行|",
                r"制药厂|制造厂|加工厂|食品厂|服装厂|家具厂|机械厂|化工厂|印刷厂|水泥厂|建材厂|电子厂|电器厂|纺织厂|塑料厂|五金厂|工厂|",
                // Channel 2: Finance & Higher Education
                r"银行|大学|学院|",
                // Short company form (must pass strict industry+brand guard below)
                r"公司"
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
                | "审计事务所"
                | "公证处"
        )
}

fn is_sole_proprietorship_suffix(suffix: &str) -> bool {
    matches!(suffix, "经营部" | "经销部" | "工作室" | "商行")
}

fn is_factory_suffix(suffix: &str) -> bool {
    suffix == "工厂" || suffix.ends_with('厂')
}

/// Generic non-brand modifiers/nouns that must not pass as a company/shop/factory brand stem.
const GENERIC_COMMERCIAL_STEMS: &[&str] = &[
    "中标", "招标", "投标", "施工", "承建", "承包", "分包", "挂靠", "拟选", "候选", "入选",
    "指定", "委托", "采购", "供货", "供应", "运营", "开发", "成立", "设立", "组建", "注册",
    "注销", "收购", "合并", "参股", "全资", "旗下", "关联", "外包", "上市", "国有", "民营",
    "私营", "外资", "合资", "独资", "大型", "中型", "小型", "知名", "著名", "专业", "正规",
    "本地", "当地", "周边", "附近", "上述", "前述", "有关", "相关", "其他", "其余", "所有",
    "全部", "各类", "各大", "多个", "部分", "不同", "普通", "一般", "传统", "现代", "新兴",
    "新型", "初创", "头部", "龙头", "骨干", "核心", "项目", "平台", "代理", "第三方", "母",
    "子", "总", "全资子", "控股子", "关联方", "合作方", "甲", "乙", "丙", "丁",
    // Studio / proprietorship / factory generic descriptors
    "个体", "个人", "名师", "劳模", "创新", "创业", "科研", "技能", "大师", "博士", "专家",
    "党员", "志愿", "创意", "摄影", "美术", "音乐", "舞蹈", "书法", "心理", "法律", "家政",
    "维修", "美容", "美发", "图文", "烟酒", "茶烟", "副食", "日杂", "农资", "农机", "蔬菜",
    "水果", "生鲜", "水产", "鲜花", "鞋帽", "母婴", "办公", "文具", "电脑", "数码", "手机",
    "家电", "瓷砖", "门窗", "木业", "钢材", "石材", "管业", "劳保", "保健", "茶叶", "土特产",
    "直营", "批发", "零售", "特产", "智能", "数字", "绿色", "灯塔", "超级", "未来", "地下",
    "无人", "智慧", "电池", "芯片", "代工", "黑", "老", "新", "大", "小",
];

fn is_generic_commercial_stem(stem: &str) -> bool {
    stem.chars().count() < 2
        || is_weak_org_generic(stem, "")
        || GENERIC_ORGS.contains(&stem)
        || ORG_INDUSTRY_CORES.contains(&stem)
        || GENERIC_COMMERCIAL_STEMS.contains(&stem)
        || GENERIC_COMMERCIAL_STEMS
            .iter()
            .filter(|w| w.chars().count() >= 2)
            .any(|w| stem.starts_with(w) && stem.chars().count() <= w.chars().count() + 2 && is_generic_tail_or_empty(&stem[w.len()..]))
}

fn is_generic_tail_or_empty(tail: &str) -> bool {
    tail.is_empty()
        || GENERIC_ORGS.contains(&tail)
        || ORG_INDUSTRY_CORES.contains(&tail)
        || GENERIC_COMMERCIAL_STEMS.contains(&tail)
}

/// Short `XX<行业>公司` (e.g. `楚雄宏城家具公司`, `星河建筑公司`) must carry a known industry core
/// AND a clean non-generic brand stem of >= 2 chars, strictly blocking generic phrases like
/// `该公司`, `上市公司`, `建筑公司`, `国有建筑公司`, `专业招标代理公司`.
fn is_valid_short_company_body(body: &str) -> bool {
    if is_weak_org_generic(body, "公司") {
        return false;
    }
    let (stem, industry) = extract_corporate_industry(body);
    if industry.is_none() {
        return false;
    }
    !is_generic_commercial_stem(stem)
}

fn is_valid_proprietorship_or_factory_body(body: &str, suffix: &str) -> bool {
    if is_weak_org_generic(body, suffix) || is_generic_commercial_stem(body) {
        return false;
    }
    let (stem, industry) = extract_corporate_industry(body);
    if industry.is_some() && is_generic_commercial_stem(stem) {
        return false;
    }
    true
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
                    && (body[..p].ends_with('共')
                        || body[after..]
                            .starts_with(['国', '平', '谐', '信', '记', '美', '顺', '康', '泰', '瑞'])));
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

fn wraps_whitelisted_tail(
    start: usize,
    end: usize,
    suffix_len: usize,
    wl_ranges: &[(usize, usize)],
) -> bool {
    wl_ranges
        .iter()
        .any(|&(ws, we)| start < ws && we == end && (we - ws) > suffix_len)
}

fn scan_general_org_ranges(text: &str) -> Vec<(usize, usize, bool, usize)> {
    let law_titles = LawTitles::find(text);
    let mut out: Vec<(usize, usize, bool, usize)> = Vec::new();
    for m in matchers().suffix_re.find_iter(text) {
        let suffix = m.as_str();
        let floor = out.last().map_or(0, |&(_, end, _, _)| end);
        let mut start = m.start();
        for (count, (idx, c)) in text[floor..m.start()].char_indices().rev().enumerate() {
            if count >= 24 || !(is_han(c) || "（）()".contains(c)) {
                break;
            }
            start = floor + idx;
        }

        // Merge attached branch / sub-unit onto the immediately preceding company or bank:
        // e.g. `中国人民健康保险股份有限公司` + `云南` + `分公司`,
        //      `杭州云启科技有限公司` + `上海` + `分公司`,
        //      `光大银行` + `昆明` + `分行`.
        if let Some(&(prev_start, prev_end, _, _)) = out.last() {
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

        if law_titles.covers(start, m.end(), EntityCategory::Org) {
            continue;
        }

        let generic = if suffix == "公司" {
            !is_valid_short_company_body(body)
        } else if is_sole_proprietorship_suffix(suffix) || is_factory_suffix(suffix) {
            !is_valid_proprietorship_or_factory_body(body, suffix)
        } else if weak {
            is_weak_org_generic(body, suffix)
        } else {
            body.starts_with([
                '某', '各', '该', '本', '每', '这', '那', '两', '几', '多', '一', '其', '等', '家',
                '所', '个', '此',
            ]) || GENERIC_ORGS.contains(&body)
        };
        if generic {
            continue;
        }

        // Standalone branch suffixes (`XX分公司`/`XX支公司`) require clean non-generic prefix and
        // modest length. Sole proprietorships frequently carry full city/district/street + brand +
        // trade prefixes (e.g. `楚雄市鹿城霓缦之恋家纺经营部`).
        let max_weak_body = if is_sole_proprietorship_suffix(suffix) {
            if start == sentence_start { 16 } else { 18 }
        } else if suffix == "公司" || is_factory_suffix(suffix) {
            if start == sentence_start { 12 } else { 14 }
        } else if is_branch_suffix(suffix) {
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

        out.push((start, m.end(), weak, suffix.len()));
    }
    out
}

pub fn find_general_org_spans(text: &str, whitelist: &HashSet<String>) -> Vec<Span> {
    let wl_ranges = find_whitelist_ranges(text, whitelist);
    let mut out = Vec::new();
    for (start, end, weak, suffix_len) in scan_general_org_ranges(text) {
        let val = &text[start..end];
        if whitelist.contains(val)
            || inside_whitelist(start, end, &wl_ranges)
            || (weak && wraps_whitelisted_tail(start, end, suffix_len, &wl_ranges))
        {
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
