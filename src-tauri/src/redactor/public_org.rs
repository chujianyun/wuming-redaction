//! Unified 5-slot Chinese public institution compositional recognizer:
//! `PublicOrg := [Prefix] + <Region> + [Body] + [Dept] + [Tail]`
//!
//! Covers all 8 public institution sectors in one deterministic grammar:
//! 1. CCP committees & departments (党委/党工委/工委/委员会/委/纪委 + 部门/办公厅/办公室)
//! 2. People's governments & functional departments (人民政府/职能厅局/指挥部/办事处)
//! 3. People's congresses & standing committees (人大常委会/专门委员会/工作委员会)
//! 4. CPPCC committees (中国人民政治协商会议/政协 + 专门委员会)
//! 5. Discipline inspection & supervision (纪律检查委员会/监察委员会/纪委监委/纪委/监委)
//! 6. Judicial organs (高级/中级/人民法院/人民检察院)
//! 7. Youth league & eight statutory democratic parties (共青团/民革/民盟/民建/民进/农工党/致公党/九三学社/台盟)
//! 8. Vertical management systems (国家税务总局/国家金融监督管理总局/中国人民银行/中国证监会/国家统计局/海关)
//!
//! Mirrored 1:1 in `src/utils/publicOrgRules.ts` for browser preview and Playwright E2E.

use crate::domain::{EntityCategory, MatchSource, Span};
use crate::redactor::regions::{
    find_region_spans, find_whitelist_ranges, merge_adjacent_region_spans,
    region_admin_level_bounds, RegionRuleOptions,
};
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PrefixKind {
    Ccp,
    Cppcc,
    YouthLeague,
    DemocraticParty,
    VerticalSystem,
}

/// Slot 1: Closed-class statutory public institution prefixes (longest-first).
const PUBLIC_ORG_PREFIXES: &[(&str, PrefixKind)] = &[
    // Vertical management systems
    ("中国证券监督管理委员会", PrefixKind::VerticalSystem),
    ("国家金融监督管理总局", PrefixKind::VerticalSystem),
    ("中华人民共和国", PrefixKind::VerticalSystem),
    ("国家税务总局", PrefixKind::VerticalSystem),
    ("中国人民银行", PrefixKind::VerticalSystem),
    ("中国证监会", PrefixKind::VerticalSystem),
    ("国家统计局", PrefixKind::VerticalSystem),
    // CPPCC & Youth League
    ("中国人民政治协商会议", PrefixKind::Cppcc),
    ("中国共产主义青年团", PrefixKind::YouthLeague),
    // Eight statutory democratic parties (full + short)
    ("中国国民党革命委员会", PrefixKind::DemocraticParty),
    ("中国农工民主党", PrefixKind::DemocraticParty),
    ("中国民主建国会", PrefixKind::DemocraticParty),
    ("中国民主促进会", PrefixKind::DemocraticParty),
    ("台湾民主自治同盟", PrefixKind::DemocraticParty),
    ("中国民主同盟", PrefixKind::DemocraticParty),
    ("中国致公党", PrefixKind::DemocraticParty),
    ("九三学社", PrefixKind::DemocraticParty),
    ("农工党", PrefixKind::DemocraticParty),
    ("致公党", PrefixKind::DemocraticParty),
    ("民革", PrefixKind::DemocraticParty),
    ("民盟", PrefixKind::DemocraticParty),
    ("民建", PrefixKind::DemocraticParty),
    ("民进", PrefixKind::DemocraticParty),
    ("台盟", PrefixKind::DemocraticParty),
    // CCP
    ("中国共产党", PrefixKind::Ccp),
    ("共青团", PrefixKind::YouthLeague),
    ("政协", PrefixKind::Cppcc),
    ("中共", PrefixKind::Ccp),
];

/// Slot 3: Government/legislative/CPPCC/discipline/judicial/grassroots strong body connectors.
/// Bodies marked `allows_sub_dept = true` may take Slot 4A/4B sub-departments (e.g.
/// `云南省人民政府防汛抗旱指挥部办公室`, `云南省人大常委会法制工作委员会`, `云南省政协提案委员会`).
const STRONG_GOV_BODIES: &[(&str, bool)] = &[
    ("人民代表大会常务委员会", true),
    ("纪律检查委员会", true),
    ("高级人民法院", false),
    ("中级人民法院", false),
    ("人民代表大会", false),
    ("人大常委会", true),
    ("政协委员会", true),
    ("监察委员会", true),
    ("管理委员会", true),
    ("村民委员会", false),
    ("居民委员会", false),
    ("人民政府", true),
    ("人民法院", false),
    ("人民检察院", false),
    ("行政公署", true),
    ("纪委监委", true),
    ("街道办事处", true),
    ("管委会", true),
    ("办事处", false),
    ("村委会", false),
    ("居委会", false),
    ("政府", true),
    ("政协", true),
    ("纪委", true),
    ("监委", false),
];

/// Slot 4A Tier-1: High-specificity public departments, agencies, and public institutions
/// safe to attach directly after `<Region>` OR after a strong `Body`.
/// Broad words like `办公室`/`办公厅`/`组织部`/`宣传部`/`研究室`/`公司`/`银行`/`医院`/`大学`
/// are deliberately excluded from Tier-1.
const TIER1_DIRECT_ORG_SUFFIXES_RAW: &[&str] = &[
    // ① 高专有度政府职能部门与党政机构
    "国有资产监督管理委员会",
    "人力资源和社会保障局",
    "地方金融监督管理局",
    "发展和改革委员会",
    "综合行政执法局",
    "市场监督管理局",
    "自然资源和规划局",
    "住房和城乡建设局",
    "退役军人事务局",
    "政务服务管理局",
    "机关事务管理局",
    "工业和信息化厅",
    "工业和信息化局",
    "文化和旅游厅",
    "文化和旅游局",
    "卫生健康委员会",
    "统一战线工作部",
    "省直机关工作委员会",
    "市直机关工作委员会",
    "州直机关工作委员会",
    "县直机关工作委员会",
    "区直机关工作委员会",
    "直属机关工作委员会",
    "全面深化改革委员会办公室",
    "网络安全和信息化委员会办公室",
    "机构编制委员会办公室",
    "国家安全委员会办公室",
    "外事工作委员会办公室",
    "巡察工作领导小组办公室",
    "巡视工作领导小组办公室",
    "教育工作领导小组秘书组",
    "巡视工作联络办公室",
    "财经委员会办公室",
    "审计委员会办公室",
    "发展和改革局",
    "林业和草原局",
    "交通运输厅",
    "交通运输局",
    "农业农村厅",
    "农业农村局",
    "生态环境厅",
    "生态环境局",
    "应急管理厅",
    "应急管理局",
    "科学技术厅",
    "科学技术局",
    "自然资源厅",
    "自然资源局",
    "卫生健康局",
    "行政审批局",
    "市场监管局",
    "医疗保障局",
    "烟草专卖局",
    "邮政管理局",
    "金融监管局",
    "国家保密局",
    "机要和保密局",
    "机要保密局",
    "省直机关工委",
    "市直机关工委",
    "州直机关工委",
    "县直机关工委",
    "区直机关工委",
    "直属机关工委",
    "社会工作部",
    "政法委员会",
    "政策研究室",
    "党政办公室",
    "外事办公室",
    "老干部局",
    "机关工委",
    "公安厅",
    "公安局",
    "财政厅",
    "财政局",
    "教育厅",
    "教育局",
    "民政厅",
    "民政局",
    "司法厅",
    "司法局",
    "审计厅",
    "审计局",
    "商务厅",
    "商务局",
    "发改委",
    "发改局",
    "卫健委",
    "卫健局",
    "住建局",
    "人社局",
    "医保局",
    "工信厅",
    "工信局",
    "科技厅",
    "科技局",
    "文旅厅",
    "文旅局",
    "林草局",
    "城管局",
    "国资委",
    "税务局",
    "统计局",
    "水利局",
    "水务局",
    "数据局",
    "信访局",
    "气象局",
    "地震局",
    "保密局",
    "机要局",
    "司法所",
    "派出所",
    "统战部",
    "政法委",
    "政研室",
    "网信办",
    "编委办",
    "编办",
    "巡察办",
    "巡视办",
    "深改办",
    "国安办",
    "财经办",
    "外事办",
    "审计办",
    "党政办",
    "党建办",
    "金融办",
    "科技办",
    // ② 群团组织与常见公共事业单位
    "疾病预防控制中心",
    "公共资源交易中心",
    "政务服务中心",
    "融媒体中心",
    "红十字会",
    "行政学院",
    "疾控中心",
    "档案馆",
    "总工会",
    "工商联",
    "社科联",
    "团委",
    "妇联",
    "残联",
    "科协",
    "文联",
    "作协",
    "侨联",
    "党校",
];

/// Slot 4A Tier-2: Department suffixes valid ONLY immediately after a public `Body`
/// (e.g. `委员会`/`工作委员会`/`委`/`党委`/`党工委`/`工委`/`人民政府`/`人大常委会`/`政协`).
/// Never allowed directly after a bare `<Region>`, preventing false positives like `北京办公室`.
const TIER2_BODY_ONLY_DEPTS_RAW: &[&str] = &[
    "党的建设工作领导小组办公室",
    "非公有制经济组织和社会组织工作委员会",
    "精神文明建设指导委员会办公室",
    "党史和文献研究室",
    "党史地方志研究室",
    "督查专员办公室",
    "台湾工作办公室",
    "精神文明建设办公室",
    "全面依法治省委员会办公室",
    "全面依法治市委员会办公室",
    "全面依法治州委员会办公室",
    "全面依法治县委员会办公室",
    "全面依法治区委员会办公室",
    "农村工作领导小组办公室",
    "人才工作领导小组办公室",
    "军民融合发展委员会办公室",
    "金融委员会办公室",
    "科技委员会办公室",
    "金融工作委员会",
    "教育工作委员会",
    "机关工作委员会",
    "党史研究室",
    "依法治省办",
    "依法治市办",
    "依法治州办",
    "依法治县办",
    "依法治区办",
    "军民融合办",
    "金融工委",
    "教育工委",
    "卫健工委",
    "两新工委",
    "文明办",
    "改革办",
    "人才办",
    "督查室",
    "研究室",
    "办公厅",
    "办公室",
    "秘书处",
    "秘书组",
    "组织部",
    "宣传部",
    "台办",
    "外办",
    "农办",
];

/// Slot 4 for VerticalSystem prefixes (`国家税务总局楚雄市税务局`, `中国人民银行云南省分行`, etc.).
const VERTICAL_SYSTEM_TAILS: &[&str] = &[
    "税务局",
    "监管分局",
    "监管局",
    "中心支行",
    "分行",
    "支行",
    "调查总队",
    "调查队",
    "海关",
    "稽查局",
    "专员办",
    "监管办",
    "统计局",
];

/// Slot 5: Optional administrative tail extension when the matched organ doesn't already end with one.
const ORG_TAIL_EXTENSIONS: &[&str] = &["办公厅", "办公室"];

/// Direct CCP organ working-committee suffixes that may attach directly after `<CCP Prefix?> + <Region>`
/// without an intervening `委员会`/`委` body (longest-first).
const CCP_DIRECT_ORGAN_SUFFIXES: &[&str] = &[
    "省直机关工作委员会",
    "市直机关工作委员会",
    "州直机关工作委员会",
    "县直机关工作委员会",
    "区直机关工作委员会",
    "直属机关工作委员会",
    "省直机关工委",
    "市直机关工委",
    "州直机关工委",
    "县直机关工委",
    "区直机关工委",
    "直属机关工委",
    "机关工委",
];

/// Elided-level CCP organ working-committee suffixes immediately following a L1..=L3 region
/// ending with `省/市/州/县/区/盟/旗` (e.g. `云南省直机关工作委员会`, `中共永仁县直机关工委`).
const ELIDED_LEVEL_DIRECT_ORGAN_SUFFIXES: &[&str] = &[
    "直机关工作委员会",
    "直机关工委",
];

/// Slot 4B heads (longest-first at the same start offset).
const COMPOSITIONAL_DEPT_HEADS: &[&str] = &[
    "工作领导小组",
    "指导委员会",
    "工作委员会",
    "领导小组",
    "委员会",
    "指挥部",
    "工作专班",
    "联席会议",
];

/// Slot 4B optional office/secretariat tails (longest-first).
const COMPOSITIONAL_DEPT_TAILS: &[&str] = &[
    "联络办公室",
    "办公厅",
    "办公室",
    "秘书组",
    "秘书处",
    "综合组",
];

/// Slot 4B direct office suffixes for `<theme: 2..=8 Han> + suffix` (e.g. `巡视工作联络办公室`).
const COMPOSITIONAL_OFFICE_SUFFIXES: &[&str] = &["工作联络办公室", "联络办公室", "工作办公室"];

/// Single-char function/clause characters forbidden inside a Slot 4B `<theme>` modifier.
/// Note: `'和'` is intentionally allowed (e.g. `网络安全和信息化`, `发展和改革`).
const THEME_STOP_CHARS: &[char] = &[
    '的', '地', '得', '了', '着', '过', '在', '于', '向', '对', '把', '被', '将', '由', '从', '到',
    '至', '并', '或', '及', '等', '是', '有', '无', '为', '与', '就', '都', '也', '还', '再', '又',
    '已', '曾', '正', '拟', '要', '需', '应', '须', '可', '能', '会', '请', '各', '该', '本', '其',
    '此', '这', '那', '某', '个', '名', '位', '次', '项', '条', '份',
];

/// Multi-char verbs, prepositions, document nouns, and role titles forbidden inside a Slot 4B `<theme>`.
const THEME_STOP_WORDS: &[&str] = &[
    "召开", "举行", "举办", "开展", "印发", "下发", "发布", "转发", "报送", "抄送", "关于", "按照",
    "根据", "围绕", "聚焦", "坚持", "深入", "研究", "审议", "通过", "决定", "批准", "批复", "同意",
    "成立", "设立", "组建", "撤销", "调整", "加强", "加快", "推进", "推动", "落实", "贯彻", "执行",
    "部署", "安排", "要求", "强调", "指出", "提出", "听取", "传达", "学习", "组织", "负责", "配合",
    "协助", "督导", "检查", "调研", "考察", "通知", "通报", "公告", "公示", "意见", "方案", "办法",
    "规定", "条例", "会议", "文件", "精神", "同志", "书记", "主任", "委员", "代表", "成员", "人员",
    "干部", "职工", "群众", "主持", "出席", "参加", "前往", "赴",
];

/// Right-boundary characters blocking bare `<Region> + 委` (without `中共` prefix and without a
/// following department suffix), preventing false cuts on `云南省委托`, `永仁县委派`, `昆明市委任`,
/// `永仁县委员`, etc.
const BARE_WEI_NEXT_BLOCKED: &[char] = &[
    '托', '派', '任', '员', '屈', '曲', '婉', '靡', '琐', '实', '顿', '身', '蛇', '罪', '过', '内',
    '外',
];

fn sorted_tier1_suffixes() -> &'static [&'static str] {
    static SORTED: OnceLock<Vec<&'static str>> = OnceLock::new();
    SORTED.get_or_init(|| {
        let mut list: Vec<&'static str> = TIER1_DIRECT_ORG_SUFFIXES_RAW.to_vec();
        list.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        list.dedup();
        list
    })
}

fn sorted_body_dept_suffixes() -> &'static [&'static str] {
    static SORTED: OnceLock<Vec<&'static str>> = OnceLock::new();
    SORTED.get_or_init(|| {
        let mut list: Vec<&'static str> = Vec::with_capacity(
            TIER1_DIRECT_ORG_SUFFIXES_RAW.len() + TIER2_BODY_ONLY_DEPTS_RAW.len(),
        );
        list.extend_from_slice(TIER1_DIRECT_ORG_SUFFIXES_RAW);
        list.extend_from_slice(TIER2_BODY_ONLY_DEPTS_RAW);
        list.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        list.dedup();
        list
    })
}

fn is_han(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

fn next_char(text: &str, at: usize) -> Option<char> {
    text[at..].chars().next()
}

fn ends_with_tail_ext(s: &str) -> bool {
    s.ends_with("办公厅")
        || s.ends_with("办公室")
        || s.ends_with("秘书组")
        || s.ends_with("秘书处")
        || s.ends_with("综合组")
}

fn append_optional_tail(rest: &str, base_len: usize) -> usize {
    if ends_with_tail_ext(&rest[..base_len]) {
        return base_len;
    }
    let tail = &rest[base_len..];
    for ext in ORG_TAIL_EXTENSIONS {
        if tail.starts_with(ext) {
            return base_len + ext.len();
        }
    }
    base_len
}

fn is_valid_compositional_theme(theme: &str, min_chars: usize, max_chars: usize) -> bool {
    let char_count = theme.chars().count();
    if !(min_chars..=max_chars).contains(&char_count) {
        return false;
    }
    if !theme.chars().all(is_han) {
        return false;
    }
    if theme.chars().any(|c| THEME_STOP_CHARS.contains(&c)) {
        return false;
    }
    if THEME_STOP_WORDS.iter().any(|w| theme.contains(w)) {
        return false;
    }
    true
}

/// Slot 4B: Bounded deliberative / committee / leading-group / command-center production.
/// Scans only from the start of `rest` (immediately after a strong public `Body`), stopping at
/// the earliest valid `<head>` so parallel phrases (`XX委员会办公室和YY委员会办公室`) never fuse.
fn match_compositional_dept_len(rest: &str) -> Option<usize> {
    // Collect pure-Han prefix byte boundaries up to 24 chars (max theme 14 + head 6 + safety).
    let mut boundaries: Vec<usize> = Vec::with_capacity(26);
    for (idx, ch) in rest.char_indices() {
        if !is_han(ch) || boundaries.len() >= 25 {
            break;
        }
        boundaries.push(idx);
    }
    let han_end = if boundaries.is_empty() {
        0
    } else if boundaries.len() < 25 {
        rest.char_indices()
            .find(|&(_, c)| !is_han(c))
            .map_or(rest.len(), |(i, _)| i)
    } else {
        boundaries[24]
    };
    let han_slice = &rest[..han_end];
    if han_slice.chars().count() < 5 {
        return None;
    }

    // Try earliest head start position (char index 2..=14).
    let max_theme_chars = 14usize.min(boundaries.len());
    for theme_chars in 2..=max_theme_chars {
        let Some(&head_byte_start) = boundaries.get(theme_chars) else {
            break;
        };
        let theme = &han_slice[..head_byte_start];
        // Early-abort if the growing theme already hit a stop char or stop word.
        if theme.chars().any(|c| THEME_STOP_CHARS.contains(&c))
            || THEME_STOP_WORDS.iter().any(|w| theme.contains(w))
        {
            break;
        }
        let after_theme = &rest[head_byte_start..];

        // Pattern A: <theme 2..=14> + <head> + <optional tail>
        for head in COMPOSITIONAL_DEPT_HEADS {
            if after_theme.starts_with(head) {
                if !is_valid_compositional_theme(theme, 2, 14) {
                    continue;
                }
                let mut total = head_byte_start + head.len();
                let after_head = &rest[total..];
                for tail in COMPOSITIONAL_DEPT_TAILS {
                    if after_head.starts_with(tail) {
                        total += tail.len();
                        break;
                    }
                }
                return Some(total);
            }
        }

        // Pattern B: <theme 2..=8> + ("工作联络办公室" | "联络办公室" | "工作办公室")
        if theme_chars <= 8 {
            for office_suf in COMPOSITIONAL_OFFICE_SUFFIXES {
                if after_theme.starts_with(office_suf)
                    && is_valid_compositional_theme(theme, 2, 8)
                {
                    return Some(head_byte_start + office_suf.len());
                }
            }
        }
    }
    None
}

/// Matches a department right after a strong public `Body` (Tier-1 + Tier-2 + Slot 4B + Tail).
fn match_dept_after_body_len(rest: &str) -> Option<usize> {
    let mut best: Option<usize> = None;
    if let Some(suf) = sorted_body_dept_suffixes()
        .iter()
        .copied()
        .find(|s| rest.starts_with(s))
    {
        best = Some(append_optional_tail(rest, suf.len()));
    }
    if let Some(comp_len) = match_compositional_dept_len(rest) {
        if best.is_none_or(|b| comp_len > b) {
            best = Some(comp_len);
        }
    }
    best
}

fn match_tier1_direct_len(rest: &str) -> Option<usize> {
    let matched = sorted_tier1_suffixes()
        .iter()
        .copied()
        .find(|s| rest.starts_with(s))?;
    Some(append_optional_tail(rest, matched.len()))
}

fn match_left_prefix(text: &str, region_start: usize) -> Option<(PrefixKind, usize)> {
    let before = &text[..region_start];
    for &(prefix, kind) in PUBLIC_ORG_PREFIXES {
        if before.ends_with(prefix) {
            return Some((kind, region_start - prefix.len()));
        }
    }
    None
}

fn region_supports_wei_short(region_text: &str, bounds: (u8, u8)) -> bool {
    let (_, tail_lv) = bounds;
    (1..=3).contains(&tail_lv)
        && (region_text.ends_with('省')
            || region_text.ends_with('市')
            || region_text.ends_with('州')
            || region_text.ends_with('县')
            || region_text.ends_with('区')
            || region_text.ends_with('盟')
            || region_text.ends_with('旗'))
}

fn region_is_street_or_zone(region_text: &str, bounds: (u8, u8)) -> bool {
    let (_, tail_lv) = bounds;
    tail_lv == 4
        || region_text.ends_with("街道")
        || region_text.ends_with("开发区")
        || region_text.ends_with("高新区")
        || region_text.ends_with("经开区")
        || region_text.ends_with("示范区")
        || region_text.ends_with("保税区")
        || region_text.ends_with("自贸区")
        || region_text.ends_with("合作区")
        || region_text.ends_with("新片区")
        || region_text.ends_with("新区")
}

#[derive(Debug, Clone, Copy)]
struct OrgProposal {
    start: usize,
    end: usize,
    region_start: usize,
    region_end: usize,
}

fn consider(best: &mut Option<OrgProposal>, cand: OrgProposal) {
    let better = match best {
        None => true,
        Some(cur) => {
            let cand_len = cand.end - cand.start;
            let cur_len = cur.end - cur.start;
            cand_len > cur_len || (cand_len == cur_len && cand.start < cur.start)
        }
    };
    if better {
        *best = Some(cand);
    }
}

/// Evaluates the 5-slot public institution grammar around a single verified `Region` anchor.
fn propose_public_org(
    text: &str,
    region_start: usize,
    region_end: usize,
    bounds: (u8, u8),
) -> Option<OrgProposal> {
    let region_text = &text[region_start..region_end];
    let rest = &text[region_end..];
    if rest.is_empty() {
        return None;
    }

    let left_prefix = match_left_prefix(text, region_start);
    let mut best: Option<OrgProposal> = None;

    // -------------------------------------------------------------------------
    // Family 1: CCP committee & party-organ family (prefix = None | Some(Ccp))
    // -------------------------------------------------------------------------
    let ccp_start = match left_prefix {
        Some((PrefixKind::Ccp, p_start)) => Some(p_start),
        _ => None,
    };

    // 1a. `工作委员会` / `委员会`
    for body in ["工作委员会", "委员会"] {
        if let Some(after_body) = rest.strip_prefix(body) {
            let dept_len = match_dept_after_body_len(after_body);
            if let Some(p_start) = ccp_start {
                let end = region_end + body.len() + dept_len.unwrap_or(0);
                consider(
                    &mut best,
                    OrgProposal {
                        start: p_start,
                        end,
                        region_start,
                        region_end,
                    },
                );
            } else if left_prefix.is_none() {
                if let Some(dlen) = dept_len {
                    // Bare `<Region>委员会<明确党委部门>` or `<Region>工作委员会<部门>`
                    consider(
                        &mut best,
                        OrgProposal {
                            start: region_start,
                            end: region_end + body.len() + dlen,
                            region_start,
                            region_end,
                        },
                    );
                } else if body == "工作委员会" && region_is_street_or_zone(region_text, bounds) {
                    // Bare `<街道/开发区>工作委员会`
                    consider(
                        &mut best,
                        OrgProposal {
                            start: region_start,
                            end: region_end + body.len(),
                            region_start,
                            region_end,
                        },
                    );
                }
            }
        }
    }

    // 1b. Short connector `委` (L1..=L3 admin region ending with 省/市/州/县/区/盟/旗)
    if rest.starts_with('委')
        && !rest.starts_with("委员会")
        && region_supports_wei_short(region_text, bounds)
    {
        let wei_len = '委'.len_utf8();
        let after_wei = &rest[wei_len..];
        let dept_len = match_dept_after_body_len(after_wei);
        if let Some(dlen) = dept_len {
            let start = ccp_start.unwrap_or(region_start);
            consider(
                &mut best,
                OrgProposal {
                    start,
                    end: region_end + wei_len + dlen,
                    region_start,
                    region_end,
                },
            );
        } else if let Some(p_start) = ccp_start {
            // `中共云南省委`, `中共楚雄州委`, `中共永仁县委`
            if next_char(after_wei, 0) != Some('员') {
                consider(
                    &mut best,
                    OrgProposal {
                        start: p_start,
                        end: region_end + wei_len,
                        region_start,
                        region_end,
                    },
                );
            }
        } else if left_prefix.is_none() {
            // Bare `<Region>委` with strict right-boundary guard against `委托`/`委派`/`委任`/`委员`
            let next_ok = next_char(after_wei, 0)
                .is_none_or(|c| !BARE_WEI_NEXT_BLOCKED.contains(&c));
            if next_ok {
                consider(
                    &mut best,
                    OrgProposal {
                        start: region_start,
                        end: region_end + wei_len,
                        region_start,
                        region_end,
                    },
                );
            }
        }
    }

    // 1c. `党工委` / `党委` / `工委`
    for body in ["党工委", "党委", "工委"] {
        if let Some(after_body) = rest.strip_prefix(body) {
            let allowed = if body == "工委" {
                ccp_start.is_some() || region_is_street_or_zone(region_text, bounds)
            } else {
                true
            };
            if allowed {
                let dept_len = match_dept_after_body_len(after_body).unwrap_or(0);
                let start = ccp_start.unwrap_or(region_start);
                consider(
                    &mut best,
                    OrgProposal {
                        start,
                        end: region_end + body.len() + dept_len,
                        region_start,
                        region_end,
                    },
                );
            }
        }
    }

    // 1d. CCP discipline inspection exception: `中国共产党/中共 + <Region> + 纪律检查委员会/纪委监委/纪委`
    if let Some(p_start) = ccp_start {
        for disc in ["纪律检查委员会", "纪委监委", "纪委"] {
            if let Some(after_disc) = rest.strip_prefix(disc) {
                let extra = match_dept_after_body_len(after_disc).unwrap_or(0);
                let end = region_end + append_optional_tail(rest, disc.len() + extra);
                consider(
                    &mut best,
                    OrgProposal {
                        start: p_start,
                        end,
                        region_start,
                        region_end,
                    },
                );
                break;
            }
        }
    }

    // 1e. Direct CCP organ working-committee suffixes (`省/市/州/县/区直|直属 + 机关工作委员会|机关工委`)
    //     and elided-level forms (`<Region(省/市/州/县/区/盟/旗)> + 直机关工作委员会|直机关工委`),
    //     absorbing optional left `中国共产党`/`中共` prefix and optional `办公厅`/`办公室` tail.
    for suf in CCP_DIRECT_ORGAN_SUFFIXES {
        if rest.starts_with(suf) {
            let ext_len = append_optional_tail(rest, suf.len());
            let start = ccp_start.unwrap_or(region_start);
            consider(
                &mut best,
                OrgProposal {
                    start,
                    end: region_end + ext_len,
                    region_start,
                    region_end,
                },
            );
            break;
        }
    }
    if region_supports_wei_short(region_text, bounds) {
        for suf in ELIDED_LEVEL_DIRECT_ORGAN_SUFFIXES {
            if rest.starts_with(suf) {
                let ext_len = append_optional_tail(rest, suf.len());
                let start = ccp_start.unwrap_or(region_start);
                consider(
                    &mut best,
                    OrgProposal {
                        start,
                        end: region_end + ext_len,
                        region_start,
                        region_end,
                    },
                );
                break;
            }
        }
    }

    // -------------------------------------------------------------------------
    // Family 2: CPPCC / Youth League / Eight Democratic Parties
    // (`民盟云南省委员会`, `政协云南省委员会提案委员会`, `共青团永仁县委员会`)
    // -------------------------------------------------------------------------
    if let Some((
        PrefixKind::Cppcc | PrefixKind::YouthLeague | PrefixKind::DemocraticParty,
        p_start,
    )) = left_prefix
    {
        for body in ["工作委员会", "委员会", "委"] {
            if body == "委" && (!region_supports_wei_short(region_text, bounds) || rest.starts_with("委员会")) {
                continue;
            }
            if let Some(after_body) = rest.strip_prefix(body) {
                let extra = match_dept_after_body_len(after_body).unwrap_or(0);
                consider(
                    &mut best,
                    OrgProposal {
                        start: p_start,
                        end: region_end + body.len() + extra,
                        region_start,
                        region_end,
                    },
                );
                break;
            }
        }
    }

    // -------------------------------------------------------------------------
    // Family 3: Vertical management systems
    // (`国家税务总局楚雄市税务局`, `中国人民银行云南省分行`, `国家金融监督管理总局云南监管局`)
    // -------------------------------------------------------------------------
    if let Some((PrefixKind::VerticalSystem, p_start)) = left_prefix {
        for tail in VERTICAL_SYSTEM_TAILS {
            if rest.starts_with(tail) {
                let end = region_end + append_optional_tail(rest, tail.len());
                consider(
                    &mut best,
                    OrgProposal {
                        start: p_start,
                        end,
                        region_start,
                        region_end,
                    },
                );
                break;
            }
        }
    }

    // -------------------------------------------------------------------------
    // Family 4: Strong government / legislative / CPPCC / judicial / grassroots bodies
    // & Tier-1 direct functional departments (no left prefix consumed)
    // -------------------------------------------------------------------------
    for &(body, allows_sub_dept) in STRONG_GOV_BODIES {
        if let Some(after_body) = rest.strip_prefix(body) {
            let sub_len = if allows_sub_dept {
                match_dept_after_body_len(after_body).unwrap_or(0)
            } else {
                0
            };
            let ext_len = if sub_len > 0 {
                body.len() + sub_len
            } else {
                append_optional_tail(rest, body.len())
            };
            consider(
                &mut best,
                OrgProposal {
                    start: region_start,
                    end: region_end + ext_len,
                    region_start,
                    region_end,
                },
            );
            break;
        }
    }

    // Special: `<Region> + 人大 + <sub-dept>` (e.g. `云南省人大法制委员会`, `永仁县人大办公室`,
    // never bare `云南省人大代表`).
    if let Some(after_npc) = rest.strip_prefix("人大") {
        if !rest.starts_with("人大常委会") {
            if let Some(dlen) = match_dept_after_body_len(after_npc) {
                consider(
                    &mut best,
                    OrgProposal {
                        start: region_start,
                        end: region_end + "人大".len() + dlen,
                        region_start,
                        region_end,
                    },
                );
            }
        }
    }

    // Direct Tier-1 functional department / public institution suffix
    if let Some(ext_len) = match_tier1_direct_len(rest) {
        consider(
            &mut best,
            OrgProposal {
                start: region_start,
                end: region_end + ext_len,
                region_start,
                region_end,
            },
        );
    }

    best
}

fn blocked_by_whitelist_symmetric(
    text: &str,
    prop: OrgProposal,
    whitelist: &HashSet<String>,
    wl_ranges: &[(usize, usize)],
) -> bool {
    let full_text = &text[prop.start..prop.end];
    if whitelist.contains(full_text) {
        return true;
    }
    wl_ranges.iter().any(|&(ws, we)| {
        if !(ws < prop.end && prop.start < we) {
            return false;
        }
        // Symmetric bare-prefix (inside [start..region_start]) or bare-suffix (inside [region_end..end])
        // whitelist entries only protect standalone occurrences and do not block full org promotion.
        let inside_prefix = ws >= prop.start && we <= prop.region_start;
        let inside_suffix = ws >= prop.region_end && we <= prop.end;
        !(inside_prefix || inside_suffix)
    })
}

/// Builds region anchors for public-org recognition. When `allow_internal_region_lookup` is true
/// (i.e. bare region switches are partially or completely off), internal read-only region detection
/// supplies coordinate anchors without ever emitting unabsorbed bare regions.
fn collect_region_anchors(
    text: &str,
    spans: &[Span],
    whitelist: &HashSet<String>,
    allow_internal_region_lookup: bool,
    merge_adjacent_regions: bool,
) -> Vec<(usize, usize, (u8, u8))> {
    let mut anchor_spans: Vec<Span> = spans
        .iter()
        .filter(|s| s.category == EntityCategory::Region && s.custom_code.is_none())
        .cloned()
        .collect();

    if allow_internal_region_lookup {
        let internal = find_region_spans(
            text,
            RegionRuleOptions {
                admin: true,
                town: true,
                merge_adjacent: false,
            },
            whitelist,
        );
        for cand in internal {
            // Do not inject an internal anchor overlapping any already-accepted span
            // (preserving explicit Dict orgs like `昆明市人民政府`, custom tags like `昆明市 => 城`,
            // and already-accepted Region spans).
            let overlaps_existing = spans
                .iter()
                .any(|s| cand.start < s.end && s.start < cand.end);
            if !overlaps_existing {
                anchor_spans.push(cand);
            }
        }
    }

    anchor_spans.sort_by_key(|s| s.start);
    if merge_adjacent_regions {
        anchor_spans = merge_adjacent_region_spans(text, anchor_spans);
    }

    anchor_spans
        .into_iter()
        .filter_map(|s| {
            let bounds = region_admin_level_bounds(&s.text)?;
            Some((s.start, s.end, bounds))
        })
        .collect()
}

/// Unified public-institution compositional pass with cross-source superset absorption.
///
/// Guarantees:
/// - Internal anchor-only regions (when bare `地域` switches are off) are ONLY emitted when they
///   promote into a valid `PublicOrg`; unabsorbed internal regions are silently discarded.
/// - Any existing `accepted` spans intersecting a promoted `PublicOrg` MUST lie strictly inside
///   `[prop.start..prop.end]`, have `custom_code.is_none()`, and belong to `Region | Org`;
///   otherwise promotion aborts cleanly to preserve explicit boundaries and custom tags.
/// - Promoted `Org` inherits the highest `MatchSource` priority among all absorbed spans
///   (if any fragment came from `Dict`, the promoted `Org` keeps `MatchSource::Dict`, guaranteeing
///   safe Office export via `apply_mappings_safely`).
pub fn resolve_public_org_spans(
    text: &str,
    spans: Vec<Span>,
    whitelist: &HashSet<String>,
    allow_internal_region_lookup: bool,
    merge_adjacent_regions: bool,
) -> Vec<Span> {
    let anchors = collect_region_anchors(
        text,
        &spans,
        whitelist,
        allow_internal_region_lookup,
        merge_adjacent_regions,
    );
    if anchors.is_empty() {
        return spans;
    }

    let wl_ranges = find_whitelist_ranges(text, whitelist);
    let mut raw_proposals: Vec<OrgProposal> = Vec::new();
    for (r_start, r_end, bounds) in anchors {
        if let Some(prop) = propose_public_org(text, r_start, r_end, bounds) {
            if !blocked_by_whitelist_symmetric(text, prop, whitelist, &wl_ranges) {
                raw_proposals.push(prop);
            }
        }
    }
    if raw_proposals.is_empty() {
        return spans;
    }

    // Prefer longest proposal first, then earliest start; keep disjoint proposals.
    raw_proposals.sort_by(|a, b| {
        (b.end - b.start)
            .cmp(&(a.end - a.start))
            .then_with(|| a.start.cmp(&b.start))
    });
    let mut chosen: Vec<OrgProposal> = Vec::new();
    for prop in raw_proposals {
        if chosen
            .iter()
            .any(|c| prop.start < c.end && c.start < prop.end)
        {
            continue;
        }
        // Cross-source superset absorption guard: every intersecting existing span must be
        // strictly contained, have no custom tag code, and be Region or Org.
        let valid_absorption = spans
            .iter()
            .filter(|s| s.start < prop.end && prop.start < s.end)
            .all(|s| {
                s.start >= prop.start
                    && s.end <= prop.end
                    && s.custom_code.is_none()
                    && matches!(s.category, EntityCategory::Region | EntityCategory::Org)
            });
        if valid_absorption {
            chosen.push(prop);
        }
    }
    if chosen.is_empty() {
        return spans;
    }

    chosen.sort_by_key(|p| p.start);

    // Emit merged result in document order.
    let mut out: Vec<Span> = Vec::with_capacity(spans.len() + chosen.len());
    let mut si = 0usize;
    let mut pi = 0usize;

    while pi < chosen.len() {
        let prop = chosen[pi];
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
        out.push(Span {
            start: prop.start,
            end: prop.end,
            text: text[prop.start..prop.end].to_string(),
            category: EntityCategory::Org,
            custom_code: None,
            source: if has_dict {
                MatchSource::Dict
            } else {
                MatchSource::Regex
            },
            confidence: None,
        });
        pi += 1;
    }
    while si < spans.len() {
        out.push(spans[si].clone());
        si += 1;
    }

    out
}

/// Backward-compatible entry point operating only on already-present `Region` spans.
pub fn merge_region_org_suffix_spans(
    text: &str,
    spans: Vec<Span>,
    whitelist: &HashSet<String>,
) -> Vec<Span> {
    resolve_public_org_spans(text, spans, whitelist, false, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn detect_public_orgs_only(text: &str) -> Vec<String> {
        resolve_public_org_spans(text, Vec::new(), &HashSet::new(), true, true)
            .into_iter()
            .filter(|s| s.category == EntityCategory::Org)
            .map(|s| s.text)
            .collect()
    }

    #[test]
    fn covers_all_19_feedback_43_party_suffixes_full_and_short() {
        let suffixes = [
            "办公室",
            "组织部",
            "宣传部",
            "统一战线工作部",
            "政法委员会",
            "政策研究室",
            "网络安全和信息化委员会办公室",
            "机构编制委员会办公室",
            "机关工作委员会",
            "机要和保密局",
            "巡察工作领导小组办公室",
            "老干部局",
            "全面深化改革委员会办公室",
            "国家安全委员会办公室",
            "财经委员会办公室",
            "外事工作委员会办公室",
            "审计委员会办公室",
            "教育工作领导小组秘书组",
            "巡视工作联络办公室",
        ];
        for suf in suffixes {
            let full = format!("中国共产党永仁县委员会{suf}");
            assert_eq!(detect_public_orgs_only(&full), vec![full.clone()], "full failed: {suf}");

            let short = format!("中共永仁县委{suf}");
            assert_eq!(detect_public_orgs_only(&short), vec![short.clone()], "short failed: {suf}");

            let bare_wei = format!("永仁县委{suf}");
            assert_eq!(
                detect_public_orgs_only(&bare_wei),
                vec![bare_wei.clone()],
                "bare wei failed: {suf}"
            );
        }
    }

    #[test]
    fn covers_all_eight_public_sectors_and_deliberative_organs() {
        let cases = [
            "中国共产党云南省委员会宣传部",
            "中国共产党楚雄彝族自治州委员会宣传部",
            "中共楚雄州委宣传部",
            "中国共产党楚雄市龙川镇委员会",
            "中共楚雄市龙川镇党委",
            "中共永仁县莲池乡党委",
            "中共楚雄市鹿城街道党工委",
            "中国共产党楚雄市鹿城街道工作委员会",
            "中国共产党云南省纪律检查委员会",
            "中共云南省纪委",
            "中共永仁县纪委监委",
            "中共云南省委社会工作部",
            "中共云南省委办公厅",
            "云南省人大常委会法制工作委员会",
            "永仁县人民政府防汛抗旱指挥部办公室",
            "云南省人民政府国有资产监督管理委员会",
            "中国人民政治协商会议云南省委员会提案委员会",
            "政协云南省委员会办公厅",
            "民盟云南省委员会",
            "共青团永仁县委员会",
            "国家税务总局楚雄市税务局",
            "中国人民银行云南省分行",
        ];
        for case in cases {
            assert_eq!(
                detect_public_orgs_only(case),
                vec![case.to_string()],
                "sector case failed: {case}"
            );
        }
    }

    #[test]
    fn guards_against_commercial_and_prose_false_positives() {
        let prose = concat!(
            "我们在北京办公室和上海研究室讨论，由云南省委托第三方评估，永仁县委派工作组核查，",
            "昆明市委任干部并听取永仁县委员代表意见。",
            "请办公室、宣传部、组织部、委员会和党委同志按要求推进，老乡党聚会不涉密。"
        );
        let hits = detect_public_orgs_only(prose);
        assert!(hits.is_empty(), "expected zero false positives, got {hits:?}");

        // Slot 4B must stop at Body when followed by a verb/preposition clause.
        let clause1 = "中国共产党云南省委员会召开安全生产委员会会议";
        assert_eq!(
            detect_public_orgs_only(clause1),
            vec!["中国共产党云南省委员会".to_string()]
        );

        let clause2 = "云南省人民政府关于成立防汛抗旱指挥部的通知";
        assert_eq!(
            detect_public_orgs_only(clause2),
            vec!["云南省人民政府".to_string()]
        );

        // Parallel deliberative organs must NOT fuse across `和`.
        let parallel = "中国共产党云南省委员会网络安全和信息化委员会办公室和审计委员会办公室";
        assert_eq!(
            detect_public_orgs_only(parallel),
            vec!["中国共产党云南省委员会网络安全和信息化委员会办公室".to_string()]
        );
    }

    #[test]
    fn covers_feedback_45_level_direct_organ_working_committees_and_guards() {
        let cases = [
            // Full formal body + 5-level direct organ working committee
            "中国共产党云南省委员会省直机关工作委员会",
            "中国共产党昆明市委员会市直机关工作委员会",
            "中国共产党楚雄彝族自治州委员会州直机关工作委员会",
            "中国共产党永仁县委员会县直机关工作委员会",
            "中国共产党五华区委员会区直机关工作委员会",
            "中国共产党云南省委员会省直机关工作委员会办公室",
            // Short body + full/short suffix
            "中共云南省委省直机关工作委员会",
            "中共楚雄州委州直机关工作委员会",
            "中共永仁县委县直机关工作委员会",
            "中共云南省委省直机关工委",
            "中共楚雄州委州直机关工委",
            "中共永仁县委县直机关工委",
            "永仁县委县直机关工委",
            // Direct region attachment (with & without CCP left prefix)
            "云南省省直机关工作委员会",
            "楚雄彝族自治州州直机关工作委员会",
            "永仁县县直机关工作委员会",
            "中共云南省省直机关工作委员会",
            "中共云南省直属机关工作委员会",
            "中共云南省直属机关工委",
            // Elided-level forms (most frequent in official Chinese docs)
            "云南省直机关工作委员会",
            "中共云南省直机关工作委员会",
            "中国共产党云南省直机关工作委员会",
            "昆明市直机关工作委员会",
            "楚雄州直机关工作委员会",
            "永仁县直机关工作委员会",
            "五华区直机关工作委员会",
            "云南省直机关工委",
            "楚雄州直机关工委",
            "永仁县直机关工委",
            "云南省直机关工委办公室",
            // Generic body-only fallback remains intact
            "中国共产党永仁县委员会机关工作委员会",
        ];
        for case in cases {
            assert_eq!(
                detect_public_orgs_only(case),
                vec![case.to_string()],
                "feedback #45 case failed: {case}"
            );
        }

        // Standalone generic mentions without any region anchor must NOT false-positive.
        let standalone =
            "抄送：省直机关工作委员会、市直机关工作委员会、州直机关工作委员会、县直机关工作委员会、区直机关工作委员会、省直机关工委。";
        assert!(
            detect_public_orgs_only(standalone).is_empty(),
            "standalone generic organ names without region anchor must not trigger"
        );
    }
}
