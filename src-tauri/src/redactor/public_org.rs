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
    region_admin_level_bounds, split_region_atoms, RegionAtom, RegionRuleOptions,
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
    // ③ 政府组成部门、挂牌机构与高频直属事业单位补全（全国通用标准名称 + 常见简称）
    // 教育体育系
    "教育体育厅",
    "教育体育局",
    "教育和体育局",
    "体育局",
    "教体局",
    // 民族宗教系
    "民族宗教事务委员会",
    "民族宗教事务局",
    "民族事务委员会",
    "宗教事务局",
    "民宗委",
    "民宗局",
    // 广电与新闻出版系
    "广播电视局",
    "广电局",
    "新闻出版广电局",
    "新闻出版局",
    "版权局",
    "文化广电旅游局",
    "文化广电和旅游局",
    // 粮食能源系
    "粮食和物资储备局",
    "粮食和储备局",
    "粮食局",
    "粮储局",
    "能源局",
    // 档案公务员密码系
    "档案局",
    "公务员局",
    "国家密码管理局",
    "密码管理局",
    // 网信数据与政务系
    "互联网信息办公室",
    "公共资源交易管理局",
    "政务服务和大数据管理局",
    "大数据管理局",
    "数据管理局",
    // 国防动员与人防系
    "人民防空办公室",
    "人防办",
    "国防动员办公室",
    "国动办",
    "国防科技工业办公室",
    // 无线电中小企业外专系
    "无线电管理办公室",
    "无线电管理局",
    "中小企业局",
    "中小企业发展促进局",
    "外国专家局",
    // 农林牧渔水系
    "畜牧兽医局",
    "农业局",
    "林业局",
    "水利厅",
    "林业和草原厅",
    "海洋和渔业局",
    "海洋与渔业局",
    "渔业局",
    "乡村振兴局",
    // 文物医药卫健药监系
    "文物局",
    "中医药管理局",
    "中医药局",
    "防治艾滋病局",
    "疾病预防控制局",
    "疾控局",
    "药品监督管理局",
    "药监局",
    "食品药品监督管理局",
    // 知识产权投资搬迁方志系
    "知识产权局",
    "投资促进局",
    "招商引资局",
    "搬迁安置办公室",
    "地方志办公室",
    "地方志编纂委员会办公室",
    "史志办公室",
    // 扶贫侨务新闻金融口岸法制系
    "扶贫开发办公室",
    "扶贫办",
    "侨务办公室",
    "侨办",
    "新闻办公室",
    "金融办公室",
    "金融工作办公室",
    "地方金融管理局",
    "口岸办公室",
    "台湾事务办公室",
    "港澳事务办公室",
    "法制办公室",
    // 地方交通城管与省级厅补全
    "地方民航发展局",
    "地方铁路发展局",
    "城市管理局",
    "综合执法局",
    "人力资源和社会保障厅",
    "住房和城乡建设厅",
    "退役军人事务厅",
    "国家安全厅",
    // 高专有度直属事业单位
    "广播电视台",
    "住房公积金管理中心",
    "行政管理干部学校",
    "干部学院",
    "社会主义学院",
    "机关事务服务中心",
    "机关事务中心",
    "社会保险事业中心",
    "就业服务中心",
    // ④ 乡镇/街道派驻与直属站所、基层医疗及公立医疗卫生机构（反馈 #60 / #61-A）
    "财政所",
    "市场监督管理所",
    "市场监管所",
    "自然资源所",
    "林业站",
    "水利站",
    "农业农村综合服务中心",
    "农业综合服务中心",
    "社会保障服务中心",
    "社保所",
    "党群服务中心",
    "综合行政执法队",
    "综合治理办公室",
    "综治中心",
    "乡村振兴办",
    "退役军人服务站",
    "供电所",
    "税务分局",
    "税务所",
    "中心卫生院",
    "卫生院",
    "社区卫生服务中心",
    "社区卫生服务站",
    "医疗保障服务中心",
    "人民医院",
    "中心医院",
    "总医院",
    "附属医院",
    "附院",
    "中西医结合医院",
    "中医医院",
    "中医院",
    "藏医院",
    "蒙医院",
    "彝医院",
    "民族医院",
    "妇幼保健计划生育服务中心",
    "妇幼保健院",
    "儿童医院",
    "肿瘤医院",
    "精神病医院",
    "精神卫生中心",
    "传染病医院",
    "眼科医院",
    "口腔医院",
    "康复医院",
    "骨科医院",
    "胸科医院",
    "皮肤病医院",
    "职业病防治院",
    "结核病防治所",
    "皮防所",
    "中心血站",
    "血站",
    "120急救中心",
    "急救中心",
];

#[cfg(test)]
pub(crate) fn tier1_direct_org_suffixes() -> &'static [&'static str] {
    TIER1_DIRECT_ORG_SUFFIXES_RAW
}

#[cfg(test)]
pub(crate) fn grassroots_org_suffixes() -> &'static [&'static str] {
    &[
        "村民委员会",
        "居民委员会",
        "村委会",
        "居委会",
        "村党支部",
        "村党总支",
        "村卫生室",
    ]
}

#[cfg(test)]
pub(crate) fn tier2_body_only_depts() -> &'static [&'static str] {
    TIER2_BODY_ONLY_DEPTS_RAW
}

#[cfg(test)]
pub(crate) fn ccp_direct_organ_suffixes() -> &'static [&'static str] {
    CCP_DIRECT_ORGAN_SUFFIXES
}

#[cfg(test)]
pub(crate) fn elided_level_direct_organ_suffixes() -> &'static [&'static str] {
    ELIDED_LEVEL_DIRECT_ORGAN_SUFFIXES
}

#[cfg(test)]
pub(crate) fn strong_gov_bodies() -> &'static [(&'static str, bool)] {
    STRONG_GOV_BODIES
}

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
    "接待处",
    "参事室",
    "文史研究馆",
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

const MEDICAL_CAMPUS_TAILS: &[&str] = &[
    "东院区", "西院区", "南院区", "北院区", "新院区", "老院区", "分院", "总院",
];

fn is_medical_base(base: &str) -> bool {
    base.ends_with("医院")
        || base.ends_with("附院")
        || base.ends_with("卫生院")
        || base.ends_with("保健院")
        || base.ends_with("精神卫生中心")
        || base.ends_with("妇幼保健计划生育服务中心")
}

/// Grassroots village/resident committee & clinic suffixes that can anchor independently without
/// requiring a preceding L1-L4 region (Feedback #60).
const GRASSROOTS_HARD_DELIMS: &[char] = &[
    '的', '在', '到', '赴', '从', '自', '于', '往', '经', '由', '及', '与', '和', '或',
    '对', '向', '至', '为', '是', '被', '让', '给', '着', '了', '过', '请',
];

const GRASSROOTS_LEAD_CUES: &[&str] = &[
    "前往", "走访", "深入", "位于", "来到", "调研", "考察", "慰问", "帮扶", "联系",
    "通知", "通报", "关于", "联合", "协调", "指导", "督导", "检查", "推进", "落实",
    "召开", "举办", "报告", "报送", "抄送", "印发", "下发", "发布", "包括", "涉及",
    "涵盖", "来自", "回到", "走进", "组织", "开展", "支持", "服务", "覆盖",
];

const GRASSROOTS_STOP_STEMS: &[&str] = &[
    "本", "各", "该", "某", "其", "此", "这", "那", "农村", "城市", "乡镇", "社区",
    "标准化", "示范", "重点", "先进", "优秀", "文明", "星级", "规范化", "基层",
    "有关", "相关", "所属", "下属", "辖区", "所有", "全部", "多个", "部分", "建设",
];

fn grassroots_re() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(
            r"([\u{4e00}-\u{9fa5}]{2,24})(村民委员会|居民委员会|村委会|居委会|村党支部|村党总支|村卫生室)(?:办公室)?",
        )
        .expect("valid grassroots org regex")
    })
}

fn ordinal_hospital_re() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(
            r"^第[一二三四五六七八九十\d]{1,3}(?:人民|中心|中医|中西医结合|附属)?医院(?:东院区|西院区|南院区|北院区|新院区|老院区|分院|总院)?(?:办公室|办公厅)?",
        )
        .expect("valid ordinal hospital regex")
    })
}

/// Bare residential/community nouns after `'和'` that indicate `'和'` belongs to the preceding
/// compound name (e.g. `龙和小区居委会`, `永和社区居委会`) rather than a coordinating conjunction.
const GRASSROOTS_BARE_AFTER_HE: &[&str] = &[
    "小区", "社区", "花园", "家园", "公寓", "新村", "广场", "大厦", "大楼", "片区", "村",
];

const GRASSROOTS_HE_NAME_SECOND: &[char] = &[
    '平', '谐', '顺', '睦', '美', '兴', '丰', '润', '安', '泰',
];

/// Trims leading verbs/prepositions before a grassroots village/resident org stem.
/// Deliberately omits isolated `'把'` so names like `大把关村委会` stay intact,
/// and protects `'和'` inside compound names like `龙和小区居委会` / `和平社区居委会`.
fn trim_grassroots_lead(text: &str, raw_start: usize, body_end: usize) -> usize {
    if raw_start >= body_end || body_end > text.len() {
        return raw_start.min(body_end);
    }
    let mut start = raw_start;
    loop {
        let body = &text[start..body_end];
        let mut best_cut: Option<usize> = None;
        for (idx, ch) in body.char_indices() {
            if GRASSROOTS_HARD_DELIMS.contains(&ch) {
                let after = idx + ch.len_utf8();
                let rest = &body[after..];
                if rest.chars().count() < 2 {
                    continue;
                }
                if ch == '和' {
                    if GRASSROOTS_BARE_AFTER_HE.contains(&rest) {
                        continue;
                    }
                    if idx == 0
                        && rest
                            .chars()
                            .next()
                            .is_some_and(|c| GRASSROOTS_HE_NAME_SECOND.contains(&c))
                    {
                        continue;
                    }
                }
                best_cut = Some(after);
            }
        }
        if let Some(cut) = best_cut {
            start += cut;
        } else {
            break;
        }
    }
    loop {
        let body = &text[start..body_end];
        let mut stripped = false;
        for cue in GRASSROOTS_LEAD_CUES {
            if let Some(rest) = body.strip_prefix(cue) {
                if rest.chars().count() >= 2 {
                    start += cue.len();
                    stripped = true;
                    break;
                }
            }
        }
        if !stripped {
            break;
        }
    }
    for cue in GRASSROOTS_LEAD_CUES {
        let body = &text[start..body_end];
        if let Some(pos) = body.rfind(cue) {
            let after = pos + cue.len();
            if body[after..].chars().count() >= 2 {
                start += after;
            }
        }
    }
    start
}

fn collect_grassroots_proposals(
    text: &str,
    anchors: &[(usize, usize, (u8, u8))],
    whitelist: &HashSet<String>,
    wl_ranges: &[(usize, usize)],
) -> Vec<OrgProposal> {
    let mut props = Vec::new();
    for caps in grassroots_re().captures_iter(text) {
        let full = caps.get(0).unwrap();
        let lead_m = caps.get(1).unwrap();
        let raw_start = lead_m.start();
        let body_end = lead_m.end();
        let end = full.end();
        let mut start = trim_grassroots_lead(text, raw_start, body_end);
        // Check if an adjacent superior region covers/anchors the trimmed start directly
        // (without crossing any hard delimiter/cue between the region end and village stem).
        let mut anchor_region: Option<(usize, usize)> = None;
        for &(a_start, a_end, _) in anchors {
            if a_end <= body_end
                && a_start <= start
                && a_end >= start
                && (a_end == body_end || trim_grassroots_lead(text, a_end, body_end) == a_end)
            {
                let replace = match anchor_region {
                    None => true,
                    Some((best_s, best_e)) => (a_end - a_start) > (best_e - best_s),
                };
                if replace {
                    anchor_region = Some((a_start, a_end));
                }
            }
        }
        if let Some((a_start, _)) = anchor_region {
            if a_start < start {
                start = a_start;
            }
        }
        let stem = &text[start..body_end];
        let check_stem = if let Some((_, a_end)) = anchor_region {
            if a_end < body_end {
                &text[a_end..body_end]
            } else {
                stem
            }
        } else {
            stem
        };
        let norm_stem = check_stem
            .strip_suffix("村")
            .or_else(|| check_stem.strip_suffix("社区"))
            .unwrap_or(check_stem);
        // Allow `<Region(L1-L5)> + 村民委员会/居民委员会` directly when anchored by a superior region.
        let valid_stem = if anchor_region.is_some() && text[start..body_end] == text[anchor_region.unwrap().0..anchor_region.unwrap().1] {
            true
        } else {
            norm_stem.chars().count() >= 2
                && !GRASSROOTS_STOP_STEMS
                    .iter()
                    .any(|stop| check_stem == *stop || norm_stem == *stop || norm_stem.ends_with(stop))
        };
        if !valid_stem {
            continue;
        }
        let (region_start, region_end) = anchor_region.unwrap_or((start, start));
        let prop = OrgProposal {
            start,
            end,
            region_start,
            region_end,
        };
        if !blocked_by_whitelist_symmetric(text, prop, whitelist, wl_ranges) {
            props.push(prop);
        }
    }
    props
}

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

/// Slot 4B direct office suffixes for `<theme: 2..=8 Han> + suffix` (e.g. `巡视工作联络办公室`,
/// and strong-body scoped `<Region>人民政府<theme>办公室` like `新闻办公室`/`侨务办公室`).
const COMPOSITIONAL_OFFICE_SUFFIXES: &[&str] = &[
    "工作联络办公室",
    "联络办公室",
    "工作办公室",
    "办公室",
];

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
    "下设", "内设", "新设", "所属", "下属", "部门", "领导", "办公",
    "有关", "相关", "各级", "各地", "全体", "全部", "部分", "临时",
    "合署", "原设", "增设",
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
    let base = &rest[..base_len];
    if ends_with_tail_ext(base) {
        return base_len;
    }
    let mut len = base_len;
    let tail = &rest[len..];
    // Complete abbreviated `*办` suffixes when immediately followed by `公室`/`公厅`
    // (e.g. `金融办` + `公室` -> `金融办公室`), preventing half-word splits.
    if base.ends_with('办') {
        for rem in ["公室", "公厅"] {
            if tail.starts_with(rem) {
                return len + rem.len();
            }
        }
        return len;
    }
    if is_medical_base(base) {
        for campus in MEDICAL_CAMPUS_TAILS {
            if tail.starts_with(campus) {
                len += campus.len();
                break;
            }
        }
    }
    let tail_after_campus = &rest[len..];
    for ext in ORG_TAIL_EXTENSIONS {
        if tail_after_campus.starts_with(ext) {
            return len + ext.len();
        }
    }
    len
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

/// Controlled bracket folding for joint-office and ethnic-medicine agency names,
/// e.g. `新闻出版（版权）局` -> `新闻出版局`, `中（彝）医药管理局` -> `中医药管理局`,
/// `文化（体育）和旅游局` -> `文化和旅游局`. Only matches when the dictionary suffix
/// spans strictly across both sides of the parenthetical segment.
fn match_suffix_list_bracketed_len(rest: &str, suffixes: &[&str]) -> Option<usize> {
    let mut prefix_chars = 0usize;
    let mut open_byte = None;
    let mut open_ch = '\0';
    for (idx, ch) in rest.char_indices() {
        if ch == '（' || ch == '(' {
            open_byte = Some(idx);
            open_ch = ch;
            break;
        }
        if !is_han(ch) || prefix_chars >= 12 {
            return None;
        }
        prefix_chars += 1;
    }
    let open_idx = open_byte?;
    if prefix_chars == 0 {
        return None;
    }
    let close_ch = if open_ch == '（' { '）' } else { ')' };
    let inner_start = open_idx + open_ch.len_utf8();
    let mut inner_chars = 0usize;
    let mut close_byte = None;
    for (rel_idx, ch) in rest[inner_start..].char_indices() {
        if ch == close_ch {
            close_byte = Some(inner_start + rel_idx);
            break;
        }
        if !is_han(ch) || THEME_STOP_CHARS.contains(&ch) || inner_chars >= 4 {
            return None;
        }
        inner_chars += 1;
    }
    let close_idx = close_byte?;
    if inner_chars == 0 {
        return None;
    }
    let after_start = close_idx + close_ch.len_utf8();
    let after = &rest[after_start..];
    if !after.chars().next().is_some_and(is_han) {
        return None;
    }
    let mut after_han_end = 0usize;
    let mut after_han_count = 0usize;
    for (idx, ch) in after.char_indices() {
        if !is_han(ch) || after_han_count >= 24 {
            break;
        }
        after_han_count += 1;
        after_han_end = idx + ch.len_utf8();
    }
    let prefix = &rest[..open_idx];
    let normalized = format!("{prefix}{}", &after[..after_han_end]);
    let bracket_seg_len = after_start - open_idx;
    let matched = suffixes
        .iter()
        .copied()
        .find(|s| normalized.starts_with(s) && s.len() > prefix.len())?;
    Some(append_optional_tail(rest, matched.len() + bracket_seg_len))
}

fn match_suffix_list_len(rest: &str, suffixes: &[&str]) -> Option<usize> {
    if let Some(suf) = suffixes.iter().copied().find(|s| rest.starts_with(s)) {
        return Some(append_optional_tail(rest, suf.len()));
    }
    match_suffix_list_bracketed_len(rest, suffixes)
}

/// Matches a department right after a strong public `Body` (Tier-1 + Tier-2 + Slot 4B + Tail).
fn match_dept_after_body_len(rest: &str) -> Option<usize> {
    match_dept_after_body_len_opts(rest, true)
}

fn match_dept_after_body_len_opts(rest: &str, allow_compositional: bool) -> Option<usize> {
    let mut best: Option<usize> = match_suffix_list_len(rest, sorted_body_dept_suffixes());
    if allow_compositional {
        if let Some(comp_len) = match_compositional_dept_len(rest) {
            if best.is_none_or(|b| comp_len > b) {
                best = Some(comp_len);
            }
        }
    }
    best
}

fn match_tier1_direct_len(rest: &str) -> Option<usize> {
    match_suffix_list_len(rest, sorted_tier1_suffixes())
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
        let allow_comp = ccp_start.is_some()
            || next_char(after_wei, 0).is_none_or(|c| !BARE_WEI_NEXT_BLOCKED.contains(&c));
        let dept_len = match_dept_after_body_len_opts(after_wei, allow_comp);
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

    // Ordinal public hospital (`楚雄州第二人民医院`, `云南省第一医院`, `东院区`)
    if let Some(m) = ordinal_hospital_re().find(rest) {
        consider(
            &mut best,
            OrgProposal {
                start: region_start,
                end: region_end + m.end(),
                region_start,
                region_end,
            },
        );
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
    let wl_ranges = find_whitelist_ranges(text, whitelist);
    let mut raw_proposals: Vec<OrgProposal> = Vec::new();
    for (r_start, r_end, bounds) in &anchors {
        if let Some(prop) = propose_public_org(text, *r_start, *r_end, *bounds) {
            if !blocked_by_whitelist_symmetric(text, prop, whitelist, &wl_ranges) {
                raw_proposals.push(prop);
            }
        }
    }
    raw_proposals.extend(collect_grassroots_proposals(text, &anchors, whitelist, &wl_ranges));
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

/// Structured decomposition of a recognized public institution name sharing the exact
/// 5-slot grammar of `resolve_public_org_spans` (Single Source of Truth).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicOrgParts<'a> {
    pub prefix: &'a str,
    pub atoms: Vec<RegionAtom<'a>>,
    pub body_and_dept: &'a str,
}

/// Decomposes a single public institution entity string into
/// `prefix + <descending region atoms> + body_and_dept` using the exact same grammar
/// as `propose_public_org`, returning `None` for non-public orgs, unanchored grassroots orgs,
/// or names containing parenthetical modifiers (e.g. `中（彝）医医院`) to prevent leaking
/// bracketed ethnic stems.
pub fn parse_public_org_parts(orig: &str) -> Option<PublicOrgParts<'_>> {
    let trimmed = orig.trim();
    if trimmed.is_empty() {
        return None;
    }
    static EMPTY_WL: OnceLock<HashSet<String>> = OnceLock::new();
    let empty_wl = EMPTY_WL.get_or_init(HashSet::new);

    let mut candidate_prefix_len = 0usize;
    for &(prefix, _) in PUBLIC_ORG_PREFIXES {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            if !rest.is_empty() {
                candidate_prefix_len = prefix.len();
                break;
            }
        }
    }

    let search_slice = &trimmed[candidate_prefix_len..];
    let mut region_spans = find_region_spans(
        search_slice,
        RegionRuleOptions {
            admin: true,
            town: true,
            merge_adjacent: true,
        },
        empty_wl,
    );
    region_spans.retain(|s| s.start == 0);
    // Prefer longest anchored region first.
    region_spans.sort_by(|a, b| b.end.cmp(&a.end));

    for reg in region_spans {
        let r_start = candidate_prefix_len;
        let r_end = candidate_prefix_len + reg.end;
        let Some(bounds) = region_admin_level_bounds(&trimmed[r_start..r_end]) else {
            continue;
        };
        if let Some(prop) = propose_public_org(trimmed, r_start, r_end, bounds) {
            if prop.start == 0 && prop.end == trimmed.len() {
                let prefix = &trimmed[..prop.region_start];
                let region = &trimmed[prop.region_start..prop.region_end];
                let body_and_dept = &trimmed[prop.region_end..];
                if body_and_dept.is_empty()
                    || body_and_dept.contains('（')
                    || body_and_dept.contains('(')
                {
                    return None;
                }
                let atoms = split_region_atoms(region)?;
                return Some(PublicOrgParts {
                    prefix,
                    atoms,
                    body_and_dept,
                });
            }
        }
    }
    None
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

    #[test]
    fn covers_all_67_chuxiong_gov_agencies_half_word_fix_brackets_and_guards() {
        // 66 out of 67 agencies from zf部门单位后缀名.docx must match as whole Org spans.
        // Only bare `<Region>接待处` is intentionally excluded from Tier-1 to avoid false positives;
        // strong-body forms (`人民政府接待处` / `中共楚雄州委接待处`) are matched as whole Orgs.
        let expected_full = [
            // 三、州委机关挂牌机构
            "楚雄彝族自治州档案局",
            "楚雄彝族自治州公务员局",
            "楚雄彝族自治州人民政府新闻办公室",
            "楚雄彝族自治州新闻出版（版权）局",
            "楚雄彝族自治州人民政府侨务办公室",
            "楚雄彝族自治州互联网信息办公室",
            "楚雄彝族自治州国家保密局",
            "楚雄彝族自治州国家密码管理局",
            // 四、州政府工作部门
            "楚雄彝族自治州人民政府办公室",
            "楚雄彝族自治州发展和改革委员会",
            "楚雄彝族自治州工业和信息化局",
            "楚雄彝族自治州教育体育局",
            "楚雄彝族自治州科学技术局",
            "楚雄彝族自治州民族宗教事务委员会",
            "楚雄彝族自治州公安局",
            "楚雄彝族自治州民政局",
            "楚雄彝族自治州司法局",
            "楚雄彝族自治州财政局",
            "楚雄彝族自治州人力资源和社会保障局",
            "楚雄彝族自治州自然资源和规划局",
            "楚雄彝族自治州生态环境局",
            "楚雄彝族自治州住房和城乡建设局",
            "楚雄彝族自治州交通运输局",
            "楚雄彝族自治州农业农村局",
            "楚雄彝族自治州水务局",
            "楚雄彝族自治州商务局",
            "楚雄彝族自治州文化和旅游局",
            "楚雄彝族自治州卫生健康委员会",
            "楚雄彝族自治州退役军人事务局",
            "楚雄彝族自治州应急管理局",
            "楚雄彝族自治州审计局",
            "楚雄彝族自治州人民政府外事办公室",
            "楚雄彝族自治州人民政府研究室",
            "楚雄彝族自治州市场监督管理局",
            "楚雄彝族自治州广播电视局",
            "楚雄彝族自治州林业和草原局",
            "楚雄彝族自治州统计局",
            "楚雄彝族自治州人民政府扶贫开发办公室",
            "楚雄彝族自治州机关事务管理局",
            "楚雄彝族自治州信访局",
            "楚雄彝族自治州医疗保障局",
            "楚雄彝族自治州政务服务管理局",
            // 五、州政府工作部门挂牌机构
            "楚雄彝族自治州粮食和物资储备局",
            "楚雄彝族自治州能源局",
            "楚雄彝族自治州无线电管理办公室",
            "楚雄彝族自治州中小企业局",
            "楚雄彝族自治州外国专家局",
            "楚雄彝族自治州人民政府国有资产监督管理委员会",
            "楚雄彝族自治州人民政府金融办公室",
            "楚雄彝族自治州人民防空办公室",
            "楚雄彝族自治州地方民航发展局",
            "楚雄彝族自治州地方铁路发展局",
            "楚雄彝族自治州畜牧兽医局",
            "楚雄彝族自治州文物局",
            "楚雄彝族自治州中（彝）医药管理局",
            "楚雄彝族自治州防治艾滋病局",
            "楚雄彝族自治州人民政府食品安全委员会办公室",
            "楚雄彝族自治州知识产权局",
            "楚雄彝族自治州公共资源交易管理局",
            // 六、州委直属事业单位（行政管理干部学校；接待处仅限强主体后）
            "楚雄彝族自治州行政管理干部学校",
            // 七、州政府直属事业单位
            "楚雄彝族自治州广播电视台",
            "楚雄彝族自治州投资促进局",
            "楚雄彝族自治州搬迁安置办公室",
            "楚雄彝族自治州地方志办公室",
            "楚雄彝族自治州地震局",
            "楚雄彝族自治州住房公积金管理中心",
            // 额外变体：半词修复 / 半角括号 / 民族医药 / 强主体后接待处与办公室
            "昆明市网信办公室",
            "永仁县人防办公室",
            "永仁县编委办公室",
            "楚雄彝族自治州新闻出版(版权)局",
            "拉萨市中（藏）医药管理局",
            "昆明市文化（体育）和旅游局",
            "楚雄彝族自治州人民政府接待处",
            "中共楚雄州委接待处",
            "云南省人民政府驻京办公室",
            "云南省人民政府法制办公室",
            "云南省人民政府参事室",
            "云南省人民政府文史研究馆",
            "云南省国防动员办公室",
            "永仁县乡村振兴局",
        ];
        for case in expected_full {
            assert_eq!(
                detect_public_orgs_only(case),
                vec![case.to_string()],
                "gov org case failed: {case}"
            );
        }

        // Bare `<Region>接待处` stays out of Tier-1.
        assert!(detect_public_orgs_only("楚雄彝族自治州接待处").is_empty());

        // Bracket boundary guards: trailing bracket `(筹)` and leading bracket `(以下简称本省)`.
        assert_eq!(
            detect_public_orgs_only("云南省财政局（筹）"),
            vec!["云南省财政局".to_string()]
        );
        assert!(detect_public_orgs_only("云南省（以下简称本省）财政局").is_empty());

        // Strict false-positive guards for commercial / prose expressions.
        let false_positives = [
            "北京办公室",
            "上海销售办公室",
            "北京接待处",
            "上海购物中心",
            "昆明研发中心",
            "云南省多处",
            "云南省深处",
            "云南省布局",
            "昆明新格局",
            "云南省委托第三方办公室",
            "永仁县委派工作组办公室",
        ];
        for prose in false_positives {
            assert!(
                detect_public_orgs_only(prose).is_empty(),
                "unexpected false positive for: {prose}"
            );
        }

        // Strong-body Slot 4B must stop before verbs/clause markers.
        assert_eq!(
            detect_public_orgs_only("云南省人民政府召开办公室会议"),
            vec!["云南省人民政府".to_string()]
        );
        assert_eq!(
            detect_public_orgs_only("云南省人民政府下设办公室"),
            vec!["云南省人民政府".to_string()]
        );

        // `永仁县委外事办公室` starts with `外` (in BARE_WEI_NEXT_BLOCKED), exact Tier-1 lookup must still work.
        assert_eq!(
            detect_public_orgs_only("永仁县委外事办公室"),
            vec!["永仁县委外事办公室".to_string()]
        );
    }

    #[test]
    fn covers_feedback_60_and_61_township_stations_grassroots_and_public_hospitals() {
        let cases = [
            "永定镇人民政府办公室",
            "维的乡财政所",
            "维的乡市场监管所",
            "维的乡自然资源所",
            "维的乡党群服务中心",
            "维的乡综治中心",
            "永定镇卫生院",
            "永定镇中心卫生院",
            "彝海街道社区卫生服务中心",
            "大把关村委会",
            "大把关村民委员会",
            "大把关村村委会办公室",
            "永仁县永定镇大把关村民委员会",
            "小河口社区居委会",
            "彝海街道小河口社区居民委员会",
            "大把关村党支部",
            "大把关村卫生室",
            "湾碧傣族傈僳族乡党群服务中心",
            "楚雄州人民医院",
            "楚雄州第二人民医院",
            "楚雄州中医医院",
            "楚雄州妇幼保健院",
            "大姚县人民医院",
            "楚雄州精神病医院",
            "楚雄州中（彝）医医院东院区",
        ];
        for case in cases {
            assert_eq!(
                detect_public_orgs_only(case),
                vec![case.to_string()],
                "feedback #60/#61 case failed: {case}"
            );
        }
        assert_eq!(
            detect_public_orgs_only("前往大把关村委会调研。"),
            vec!["大把关村委会".to_string()]
        );
        let fp = "本村委会、各村委会、农村村委会、社区居委会、标准化村卫生室、乡镇卫生院、基层财政所、中关村、度假村。";
        assert!(
            detect_public_orgs_only(fp).is_empty(),
            "unexpected false positive in grassroots/medical prose: {:?}",
            detect_public_orgs_only(fp)
        );
    }
}
