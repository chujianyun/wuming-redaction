//! Optional type-suffix preservation for standard placeholder mode (Feedback #62).
//!
//! Uses Strategy 1B: `MappingEntry.orig` always keeps the full original entity, while the emitted
//! placeholder token appends the generic type suffix (`〔企01〕公司`, `〔年01〕年`, `〔文01〕号`).
//! Strictly mirrored in `src/utils/entitySuffix.ts`.

use crate::domain::EntityCategory;
use std::borrow::Cow;

/// Generic statutory/industry modifiers preserved before corporate legal shells (longest-first).
/// Deliberately contains only public industry descriptors (never proprietary brand names).
/// Mirrored 1:1 in `src/utils/entitySuffix.ts`.
pub const ORG_INDUSTRY_CORES: &[&str] = &[
    // 6 chars
    "农村商业银行",
    "工程建设监理",
    "建设工程监理",
    "工程造价咨询",
    "工程勘察设计",
    "工程项目管理",
    "建筑装饰工程",
    "市政公用工程",
    "建筑安装工程",
    "建筑工程施工",
    // 5 chars
    "房地产开发",
    "土石方工程",
    "智能化工程",
    "供应链管理",
    // 4 chars
    "商业银行",
    "发展银行",
    "村镇银行",
    "保险代理",
    "保险经纪",
    "人寿保险",
    "财产保险",
    "健康保险",
    "养老保险",
    "信用保险",
    "基金管理",
    "资产管理",
    "融资租赁",
    "金融控股",
    "金融科技",
    "小额贷款",
    "生物医药",
    "医疗器械",
    "健康管理",
    "人工智能",
    "信息科技",
    "信息技术",
    "网络科技",
    "数据科技",
    "电子科技",
    "数字科技",
    "智能科技",
    "机电科技",
    "招标代理",
    "采购代理",
    "建筑安装",
    "工程监理",
    "建设监理",
    "工程建设",
    "建筑工程",
    "建设工程",
    "市政工程",
    "水利工程",
    "水电工程",
    "电力工程",
    "通信工程",
    "交通工程",
    "路桥工程",
    "桥梁工程",
    "园林工程",
    "绿化工程",
    "景观工程",
    "环保工程",
    "消防工程",
    "机电工程",
    "安装工程",
    "装饰工程",
    "装修工程",
    "幕墙工程",
    "钢构工程",
    "基础工程",
    "照明工程",
    "安防工程",
    "造价咨询",
    "工程咨询",
    "工程技术",
    "工程管理",
    "项目管理",
    "勘察设计",
    "建筑设计",
    "规划设计",
    "装饰装修",
    "建筑装饰",
    "室内装饰",
    "家居建材",
    "建筑材料",
    "建筑劳务",
    "劳务分包",
    "测绘地理",
    "地理信息",
    "检验检测",
    "质量检测",
    "环境检测",
    "会计服务",
    "财务咨询",
    "税务咨询",
    "审计咨询",
    "资产评估",
    "土地评估",
    "房产评估",
    "人力资源",
    "保安服务",
    "保洁服务",
    "餐饮管理",
    "酒店管理",
    "物业管理",
    "轨道交通",
    "文化传媒",
    "教育科技",
    "精密制造",
    "智能制造",
    "装备制造",
    "管理咨询",
    "农业发展",
    "农林科技",
    "生态农业",
    "现代农业",
    // 3 chars
    "再保险",
    "房地产",
    "新能源",
    "供应链",
    "新材料",
    "互联网",
    "半导体",
    "微电子",
    "云计算",
    "大数据",
    "招投标",
    "钢结构",
    "土石方",
    "混凝土",
    "智能化",
    "信息化",
    "自动化",
    "农产品",
    "矿产品",
    "进出口",
    "工艺品",
    "日用品",
    "纺织品",
    "化妆品",
    // 2 chars
    "银行",
    "保险",
    "证券",
    "期货",
    "信托",
    "基金",
    "金控",
    "担保",
    "租赁",
    "保理",
    "典当",
    "拍卖",
    "医药",
    "药业",
    "制药",
    "医疗",
    "软件",
    "科技",
    "数科",
    "网络",
    "电子",
    "电器",
    "仪器",
    "仪表",
    "光学",
    "光电",
    "招标",
    "监理",
    "测绘",
    "造价",
    "勘察",
    "安装",
    "市政",
    "路桥",
    "水利",
    "水电",
    "园林",
    "绿化",
    "景观",
    "建材",
    "机电",
    "消防",
    "安防",
    "照明",
    "幕墙",
    "钢构",
    "防水",
    "暖通",
    "空调",
    "电梯",
    "劳务",
    "装修",
    "建工",
    "建筑",
    "建设",
    "置业",
    "物业",
    "装饰",
    "工程",
    "家具",
    "家居",
    "家纺",
    "窗帘",
    "布艺",
    "灯具",
    "卫浴",
    "陶瓷",
    "五金",
    "百货",
    "服装",
    "服饰",
    "纺织",
    "印染",
    "印刷",
    "包装",
    "塑胶",
    "塑料",
    "橡胶",
    "玻璃",
    "水泥",
    "砂石",
    "冶金",
    "铸造",
    "汽配",
    "汽车",
    "电力",
    "电网",
    "能源",
    "燃气",
    "水务",
    "热力",
    "石油",
    "石化",
    "环保",
    "环境",
    "航空",
    "航运",
    "港务",
    "铁路",
    "地铁",
    "通信",
    "电信",
    "物流",
    "快递",
    "交通",
    "传媒",
    "影视",
    "出版",
    "广告",
    "旅游",
    "文旅",
    "酒店",
    "餐饮",
    "教育",
    "机械",
    "化工",
    "钢铁",
    "矿业",
    "农业",
    "林业",
    "牧业",
    "渔业",
    "农牧",
    "食品",
    "粮油",
    "饮品",
    "饮料",
    "乳业",
    "酒业",
    "茶业",
    "烟草",
    "财务",
    "会计",
    "税务",
    "审计",
    "评估",
    "检测",
    "咨询",
    "商贸",
    "贸易",
    "实业",
    "投资",
    "控股",
    "发展",
    "服务",
    "设计",
    "设备",
    "管理",
    "制造",
    "加工",
];

/// Statutory corporate / financial / professional / sole-proprietorship legal shells:
/// `(shell, inherently_typed, can_have_branch)`.
/// Sorted strictly longest-first. Mirrored 1:1 in `src/utils/entitySuffix.ts`.
pub const LEGAL_ORG_SHELLS: &[(&str, bool, bool)] = &[
    // 7 chars
    ("资产评估事务所", true, false),
    // 6 chars
    ("股份有限公司", false, true),
    ("有限责任公司", false, true),
    ("集团有限公司", false, true),
    ("会计师事务所", true, false),
    ("税务师事务所", true, false),
    ("农村商业银行", true, true),
    // 5 chars
    ("律师事务所", true, false),
    ("审计事务所", true, false),
    // 4 chars
    ("股份公司", false, true),
    ("集团公司", false, true),
    ("有限公司", false, true),
    ("合伙企业", false, false),
    ("商业银行", true, true),
    ("发展银行", true, true),
    ("村镇银行", true, true),
    ("连锁药房", true, false),
    // 3 chars
    ("经营部", true, false),
    ("经销部", true, false),
    ("工作室", true, false),
    ("大药房", true, false),
    ("事务所", true, false),
    ("制药厂", true, false),
    ("制造厂", true, false),
    ("加工厂", true, false),
    ("食品厂", true, false),
    ("服装厂", true, false),
    ("家具厂", true, false),
    ("机械厂", true, false),
    ("化工厂", true, false),
    ("印刷厂", true, false),
    ("水泥厂", true, false),
    ("建材厂", true, false),
    ("电子厂", true, false),
    ("电器厂", true, false),
    ("纺织厂", true, false),
    ("塑料厂", true, false),
    ("五金厂", true, false),
    // 2 chars
    ("银行", true, true),
    ("集团", false, false),
    ("公司", false, true),
    ("商行", true, false),
    ("工厂", true, false),
    ("药房", true, false),
    ("药店", true, false),
];

/// Branch / sub-unit tails attached after a corporate parent shell (longest-first).
/// Mirrored 1:1 in `src/utils/entitySuffix.ts`.
pub const BRANCH_TAIL_SUFFIXES: &[&str] = &[
    "中心支公司",
    "分公司",
    "支公司",
    "营业部",
    "办事处",
    "中心支行",
    "分行",
    "支行",
];

/// Orthogonal 3-slot decomposition of a corporate/financial/professional organization:
/// `<brand_stem> + [industry] + <legal_shell> + [branch_qualifier + branch_suffix]`
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CorporateOrgParts<'a> {
    pub brand_stem: &'a str,
    pub industry: Option<&'static str>,
    pub legal_shell: &'static str,
    pub branch_qualifier: &'a str,
    pub branch_suffix: Option<&'static str>,
    pub use_neutral_brand: bool,
}

/// Extracts the longest trailing generic industry modifier leaving `>= 2` Han/char stem so the
/// real proprietary brand name is never leaked (e.g. `健康保险有限公司` falls back to `保险`
/// so `健康` stays inside the redacted stem).
pub fn extract_corporate_industry(before_shell: &str) -> (&str, Option<&'static str>) {
    for &ind in ORG_INDUSTRY_CORES {
        if let Some(stem) = before_shell.strip_suffix(ind) {
            if stem.chars().count() >= 2 {
                return (stem, Some(ind));
            }
        }
    }
    (before_shell, None)
}

pub fn decompose_corporate_org(orig: &str) -> Option<CorporateOrgParts<'_>> {
    let trimmed = orig.trim();
    if trimmed.is_empty() {
        return None;
    }

    // 1. Check branch / sub-unit corporate or bank org first (e.g. `中国人民健康保险股份有限公司云南分公司`,
    //    `招商银行杭州西湖支行`, `中信证券股份有限公司昆明营业部`).
    if let Some((before_branch, branch_suffix)) = BRANCH_TAIL_SUFFIXES
        .iter()
        .find_map(|&suf| trimmed.strip_suffix(suf).map(|rest| (rest, suf)))
    {
        let mut best: Option<(usize, &'static str, bool, &str, &str)> = None;
        for &(shell, inherently_typed, can_branch) in LEGAL_ORG_SHELLS {
            if !can_branch {
                continue;
            }
            if let Some(pos) = before_branch.rfind(shell) {
                let parent_before_shell = &before_branch[..pos];
                let qual = &before_branch[pos + shell.len()..];
                if parent_before_shell.chars().count() >= 2 && qual.chars().count() <= 10 {
                    let cand_end = pos + shell.len();
                    let replace = match best {
                        None => true,
                        Some((best_end, best_shell, _, _, _)) => {
                            cand_end > best_end
                                || (cand_end == best_end && shell.len() > best_shell.len())
                        }
                    };
                    if replace {
                        best = Some((cand_end, shell, inherently_typed, parent_before_shell, qual));
                    }
                }
            }
        }
        // Also support `XX证券<地域>营业部` where `证券` serves directly as parent anchor.
        if best.is_none() && branch_suffix == "营业部" {
            if let Some(pos) = before_branch.rfind("证券") {
                let parent_before = &before_branch[..pos];
                let qual = &before_branch[pos + "证券".len()..];
                if parent_before.chars().count() >= 2 && qual.chars().count() <= 10 {
                    return Some(CorporateOrgParts {
                        brand_stem: parent_before,
                        industry: None,
                        legal_shell: "证券",
                        branch_qualifier: qual,
                        branch_suffix: Some(branch_suffix),
                        use_neutral_brand: true,
                    });
                }
            }
        }
        if let Some((_, legal_shell, _inherently_typed, parent_before_shell, qual)) = best {
            let (brand_stem, industry) = extract_corporate_industry(parent_before_shell);
            return Some(CorporateOrgParts {
                brand_stem,
                industry,
                legal_shell,
                branch_qualifier: qual,
                branch_suffix: Some(branch_suffix),
                // Always use industry-neutral brand stem for typed/shelled corporate orgs so
                // unrelated industry words (e.g. 生物/精密/测绘/科工) never cross-bleed.
                use_neutral_brand: true,
            });
        }
    }

    // 2. Non-branch corporate / bank / professional firm / sole proprietorship org.
    for &(shell, _inherently_typed, _) in LEGAL_ORG_SHELLS {
        if let Some(parent_before_shell) = trimmed.strip_suffix(shell) {
            if parent_before_shell.chars().count() >= 2 {
                let (brand_stem, industry) = extract_corporate_industry(parent_before_shell);
                return Some(CorporateOrgParts {
                    brand_stem,
                    industry,
                    legal_shell: shell,
                    branch_qualifier: "",
                    branch_suffix: None,
                    use_neutral_brand: true,
                });
            }
        }
    }

    None
}

const KEPT_ORG_SUFFIXES: &[&str] = &[
    // 18 chars
    "非公有制经济组织和社会组织工作委员会",
    // 14 chars
    "精神文明建设指导委员会办公室",
    "网络安全和信息化委员会办公室",
    // 13 chars
    "党的建设工作领导小组办公室",
    // 12 chars
    "妇幼保健计划生育服务中心",
    "全面依法治省委员会办公室",
    "全面依法治市委员会办公室",
    "全面依法治州委员会办公室",
    "全面依法治县委员会办公室",
    "全面依法治区委员会办公室",
    "军民融合发展委员会办公室",
    "全面深化改革委员会办公室",
    // 11 chars
    "人民代表大会常务委员会",
    "国有资产监督管理委员会",
    "农村工作领导小组办公室",
    "人才工作领导小组办公室",
    "巡察工作领导小组办公室",
    "巡视工作领导小组办公室",
    "教育工作领导小组秘书组",
    // 10 chars
    "人力资源和社会保障局",
    "机构编制委员会办公室",
    "国家安全委员会办公室",
    "外事工作委员会办公室",
    // 9 chars
    "地方金融监督管理局",
    "民族宗教事务委员会",
    "精神文明建设办公室",
    "省直机关工作委员会",
    "市直机关工作委员会",
    "州直机关工作委员会",
    "县直机关工作委员会",
    "区直机关工作委员会",
    "直属机关工作委员会",
    "巡视工作联络办公室",
    // 8 chars
    "社区卫生服务中心",
    "疾病预防控制中心",
    "公共资源交易中心",
    "发展和改革委员会",
    "自然资源和规划局",
    "住房和城乡建设局",
    "党史和文献研究室",
    "党史地方志研究室",
    "金融委员会办公室",
    "科技委员会办公室",
    "直机关工作委员会",
    "互联网信息办公室",
    "财经委员会办公室",
    "审计委员会办公室",
    // 7 chars
    "医疗美容门诊部",
    "社区卫生服务站",
    "中西医结合医院",
    "人民政府办公室",
    "卫生健康委员会",
    "纪律检查委员会",
    "综合行政执法局",
    "市场监督管理局",
    "退役军人事务局",
    "政务服务管理局",
    "机关事务管理局",
    "工业和信息化厅",
    "工业和信息化局",
    "督查专员办公室",
    "台湾工作办公室",
    "金融工作委员会",
    "教育工作委员会",
    "机关工作委员会",
    "统一战线工作部",
    // 6 chars
    "股份有限公司",
    "有限责任公司",
    "会计师事务所",
    "税务师事务所",
    "健康体检中心",
    "党群服务中心",
    "政务服务中心",
    "文化和旅游厅",
    "文化和旅游局",
    "林业和草原局",
    "发展和改革局",
    "指挥部办公室",
    "高级人民法院",
    "中级人民法院",
    "省直机关工委",
    "市直机关工委",
    "州直机关工委",
    "县直机关工委",
    "区直机关工委",
    "直属机关工委",
    "人民代表大会",
    // 5 chars
    "中心支公司",
    "律师事务所",
    "广播电视台",
    "村民委员会",
    "居民委员会",
    "妇幼保健院",
    "精神病医院",
    "传染病医院",
    "皮肤病医院",
    "肾脏病医院",
    "乡镇卫生院",
    "中心卫生院",
    "医院东院区",
    "医院西院区",
    "医院南院区",
    "医院北院区",
    "医院新院区",
    "医院老院区",
    "农业农村局",
    "生态环境局",
    "应急管理局",
    "交通运输局",
    "科学技术局",
    "自然资源局",
    "卫生健康局",
    "医疗保障局",
    "市场监管局",
    "行政审批局",
    "教育体育局",
    "人大常委会",
    "监察委员会",
    "管理委员会",
    "人民检察院",
    "街道办事处",
    "融媒体中心",
    "党政办公室",
    "党史研究室",
    "依法治省办",
    "依法治市办",
    "依法治州办",
    "依法治县办",
    "依法治区办",
    "军民融合办",
    "文史研究馆",
    "直机关工委",
    "政协委员会",
    "政法委员会",
    "政策研究室",
    "社会工作部",
    "外事办公室",
    "新闻办公室",
    "侨务办公室",
    "金融办公室",
    // 4 chars
    "中心支行",
    "连锁药房",
    "体检中心",
    "医疗中心",
    "中心血站",
    "服务中心",
    "口腔诊所",
    "中医诊所",
    "中医医院",
    "人民医院",
    "中心医院",
    "附属医院",
    "儿童医院",
    "肿瘤医院",
    "口腔医院",
    "眼科医院",
    "骨科医院",
    "胸科医院",
    "妇产医院",
    "康复医院",
    "专科医院",
    "综合医院",
    "疾控中心",
    "人民政府",
    "人民法院",
    "纪委监委",
    "金融工委",
    "教育工委",
    "卫健工委",
    "两新工委",
    "机关工委",
    "行政公署",
    // 3 chars
    "分公司",
    "支公司",
    "营业部",
    "公证处",
    "大药房",
    "日报社",
    "晚报社",
    "晨报社",
    "早报社",
    "商报社",
    "时报社",
    "杂志社",
    "通讯社",
    "村委会",
    "居委会",
    "中医院",
    "卫生院",
    "保健院",
    "门诊部",
    "财政所",
    "派出所",
    "司法所",
    "税务局",
    "办公室",
    "办公厅",
    "研究院",
    "设计院",
    "研究所",
    "事务所",
    "电视台",
    "出版社",
    "基金会",
    "检察院",
    "东院区",
    "西院区",
    "南院区",
    "北院区",
    "新院区",
    "老院区",
    "文明办",
    "改革办",
    "人才办",
    "督查室",
    "研究室",
    "秘书处",
    "秘书组",
    "组织部",
    "宣传部",
    "接待处",
    "参事室",
    "管委会",
    "办事处",
    "统战部",
    "政法委",
    "政研室",
    "网信办",
    "编委办",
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
    "人防办",
    "国动办",
    "扶贫办",
    // 2 chars
    "分行",
    "支行",
    "药房",
    "医院",
    "诊所",
    "分院",
    "报社",
    "公司",
    "集团",
    "银行",
    "大学",
    "学院",
    "学校",
    "法院",
    "政府",
    "党委",
    "纪委",
    "监委",
    "政协",
    "人大",
    "中心",
    "协会",
    "学会",
    "商会",
    "台办",
    "外办",
    "农办",
    "编办",
    "侨办",
    // 1 chars
    "局",
    "厅",
    "委",
    "站",
    "社",
    "所",
];

const KEPT_REGION_SUFFIXES: &[&str] = &[
    // Longest-first
    "特别行政区",
    "自治州",
    "自治县",
    "自治旗",
    "高新区",
    "经开区",
    "示范区",
    "保税区",
    "自贸区",
    "新片区",
    "开发区",
    "新区",
    "街道",
    "社区",
    "苏木",
    "省",
    "市",
    "州",
    "县",
    "区",
    "盟",
    "旗",
    "镇",
    "乡",
    "村",
];

const KEPT_ADDRESS_SUFFIXES: &[&str] = &[
    // Longest-first semantic residential / building type suffixes.
    // Deliberately excludes bare "号"/"室"/"栋"/"单元" so street numbers & apartment digits stay fully hidden.
    "住宅小区",
    "写字楼",
    "小区",
    "花园",
    "家园",
    "公寓",
    "大厦",
    "大楼",
    "广场",
    "新村",
    "山庄",
    "公馆",
    "华府",
    "名邸",
    "佳苑",
    "嘉苑",
    "雅苑",
    "丽苑",
    "锦苑",
    "园区",
    "中心",
    "苑",
];

const KEPT_PERSON_TITLES: &[&str] = &[
    "经理",
    "主任",
    "部长",
    "处长",
    "局长",
    "科长",
    "院长",
    "书记",
    "总工",
    "总监",
    "先生",
    "女士",
    "小姐",
    "老师",
    "同志",
    "总",
];

fn is_han(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

/// Matches generic specialty hospital suffixes like `*病医院` (e.g. `肾脏病医院`, `肝病医院`,
/// `心血管病医院`) or `*科医院` (e.g. `眼科医院`, `脑科医院`) while leaving at least 2 Han chars
/// for the institution's proper name.
fn extract_specialty_hospital_suffix(trimmed: &str) -> Option<&str> {
    let before_hosp = trimmed.strip_suffix("医院")?;
    let chars: Vec<(usize, char)> = before_hosp.char_indices().collect();
    let len = chars.len();
    if let Some(&(last_idx, last_ch)) = chars.last() {
        if last_ch == '病' {
            // 1..=3 Han chars before `病` (e.g. `肝病`, `肾脏病`, `心血管病`), leaving >= 2 chars stem.
            for mod_len in (1..=3).rev() {
                if len >= 2 + mod_len + 1 {
                    let start_pos = len - 1 - mod_len;
                    let start_byte = chars[start_pos].0;
                    let modifier = &trimmed[start_byte..last_idx];
                    if modifier.chars().all(is_han) {
                        return Some(&trimmed[start_byte..]);
                    }
                }
            }
        } else if last_ch == '科' {
            // 1..=2 Han chars before `科` (e.g. `眼科`, `脑科`, `妇产科`), leaving >= 2 chars stem.
            for mod_len in (1..=2).rev() {
                if len >= 2 + mod_len + 1 {
                    let start_pos = len - 1 - mod_len;
                    let start_byte = chars[start_pos].0;
                    let modifier = &trimmed[start_byte..last_idx];
                    if modifier.chars().all(is_han) {
                        return Some(&trimmed[start_byte..]);
                    }
                }
            }
        }
    }
    None
}

/// Returns the generic type suffix to keep after a standard placeholder token, or `None` if the
/// whole entity should stay redacted. Never retains sensitive identifiers or bare person names.
pub fn extract_kept_entity_suffix<'a>(orig: &'a str, category: EntityCategory) -> Option<Cow<'a, str>> {
    let trimmed = orig.trim();
    if trimmed.is_empty() {
        return None;
    }

    match category {
        EntityCategory::Org => {
            if let Some(corp) = decompose_corporate_org(trimmed) {
                if let Some(branch) = corp.branch_suffix {
                    if let Some(ind) = corp.industry {
                        return Some(Cow::Owned(format!("{ind}{branch}")));
                    }
                    if matches!(
                        corp.legal_shell,
                        "银行" | "商业银行" | "农村商业银行" | "发展银行" | "村镇银行" | "证券"
                    ) {
                        return Some(Cow::Owned(format!("{}{branch}", corp.legal_shell)));
                    }
                    return Some(Cow::Borrowed(branch));
                }
                if let Some(ind) = corp.industry {
                    return Some(Cow::Owned(format!("{ind}{}", corp.legal_shell)));
                }
                return Some(Cow::Borrowed(corp.legal_shell));
            }
            for &suf in KEPT_ORG_SUFFIXES {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        if suf == "医院" {
                            if let Some(spec) = extract_specialty_hospital_suffix(trimmed) {
                                return Some(Cow::Borrowed(spec));
                            }
                        }
                        return Some(Cow::Borrowed(suf));
                    }
                }
            }
            None
        }
        EntityCategory::Date => {
            // Only keep Chinese trailing date unit (`2026年` -> `年`, `2026年3月` -> `月`,
            // `2026年12月14日` -> `日`, `3月15号` -> `号`). Pure numeric/English dates return None.
            for &suf in &["年", "月", "日", "号"] {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        return Some(Cow::Borrowed(suf));
                    }
                }
            }
            None
        }
        EntityCategory::DocNo => {
            if let Some(stem) = trimmed.strip_suffix("号") {
                if stem.chars().count() >= 3 {
                    return Some(Cow::Borrowed("号"));
                }
            }
            None
        }
        EntityCategory::Region => {
            for &suf in KEPT_REGION_SUFFIXES {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        return Some(Cow::Borrowed(suf));
                    }
                }
            }
            None
        }
        EntityCategory::Address => {
            for &suf in KEPT_ADDRESS_SUFFIXES {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        return Some(Cow::Borrowed(suf));
                    }
                }
            }
            None
        }
        EntityCategory::Person => {
            // Only keep generic title/honorific when present (`陈经理` -> `经理`, `张局长` -> `局长`).
            // Bare person names (`王志强`) never retain any character.
            for &suf in KEPT_PERSON_TITLES {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 1 && stem.chars().all(is_han) {
                        return Some(Cow::Borrowed(suf));
                    }
                }
            }
            None
        }
        _ => None,
    }
}

/// Splits a standard placeholder token with optional fixed prefix and/or suffix, e.g.:
/// - `"〔企01〕公司"` -> `Some(("", "〔企01〕", "公司"))`
/// - `"2018年〔日01〕日"` -> `Some(("2018年", "〔日01〕", "日"))`
/// - `"2018-〔日01〕"` -> `Some(("2018-", "〔日01〕", ""))`
/// - `"〔文01〕〔2004〕号"` -> `Some(("", "〔文01〕", "〔2004〕号"))`
/// - `"〔企01〕"` -> `None` (plain standard placeholder without affixes).
pub fn split_affixed_placeholder(token: &str) -> Option<(&str, &str, &str)> {
    let trimmed = token.trim();
    for (open_byte, open_char) in trimmed.char_indices() {
        let close_char = match open_char {
            '〔' => '〕',
            '【' => '】',
            _ => continue,
        };
        let rest = &trimmed[open_byte..];
        let Some(rel_close) = rest.find(close_char) else {
            continue;
        };
        let core_end = open_byte + rel_close + close_char.len_utf8();
        let core = &trimmed[open_byte..core_end];
        if !crate::restore::is_standard_placeholder_token(core) {
            continue;
        }
        let prefix = &trimmed[..open_byte];
        let suffix = &trimmed[core_end..];
        if prefix.is_empty() && suffix.is_empty() {
            return None;
        }
        return Some((prefix, core, suffix));
    }
    None
}

/// Splits a standard placeholder token with an optional appended suffix, e.g.
/// `"〔企01〕公司"` -> `Some(("〔企01〕", "公司"))`,
/// `"【年01】年"` -> `Some(("【年01】", "年"))`,
/// `"〔企01〕"` -> `None`.
pub fn split_suffixed_placeholder(token: &str) -> Option<(&str, &str)> {
    let (prefix, core, suffix) = split_affixed_placeholder(token)?;
    if !prefix.is_empty() || suffix.is_empty() {
        return None;
    }
    Some((core, suffix))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_allowed_suffixes_and_protects_bare_names_and_secrets() {
        assert_eq!(
            extract_kept_entity_suffix("华东能源集团有限公司", EntityCategory::Org).as_deref(),
            Some("能源集团有限公司")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国人民健康保险股份有限公司云南分公司", EntityCategory::Org).as_deref(),
            Some("健康保险分公司")
        );
        assert_eq!(
            extract_kept_entity_suffix("华润医药有限公司", EntityCategory::Org).as_deref(),
            Some("医药有限公司")
        );
        assert_eq!(
            extract_kept_entity_suffix("永定镇卫生院", EntityCategory::Org).as_deref(),
            Some("卫生院")
        );
        assert_eq!(
            extract_kept_entity_suffix("楚雄州人民医院", EntityCategory::Org).as_deref(),
            Some("人民医院")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会办公室", EntityCategory::Org).as_deref(),
            Some("办公室")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会组织部", EntityCategory::Org).as_deref(),
            Some("组织部")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会宣传部", EntityCategory::Org).as_deref(),
            Some("宣传部")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会统一战线工作部", EntityCategory::Org).as_deref(),
            Some("统一战线工作部")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会政法委员会", EntityCategory::Org).as_deref(),
            Some("政法委员会")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会政策研究室", EntityCategory::Org).as_deref(),
            Some("政策研究室")
        );
        assert_eq!(
            extract_kept_entity_suffix("中共楚雄州委网信办", EntityCategory::Org).as_deref(),
            Some("网信办")
        );
        assert_eq!(
            extract_kept_entity_suffix("中共楚雄州委编办", EntityCategory::Org).as_deref(),
            Some("编办")
        );
        assert_eq!(
            extract_kept_entity_suffix("楚雄州中医医院", EntityCategory::Org).as_deref(),
            Some("中医医院")
        );
        assert_eq!(
            extract_kept_entity_suffix("楚雄州精神病医院", EntityCategory::Org).as_deref(),
            Some("精神病医院")
        );
        assert_eq!(
            extract_kept_entity_suffix("永定镇人民政府办公室", EntityCategory::Org).as_deref(),
            Some("人民政府办公室")
        );
        assert_eq!(
            extract_kept_entity_suffix("大把关村委会", EntityCategory::Org).as_deref(),
            Some("村委会")
        );
        assert_eq!(
            extract_kept_entity_suffix("维的乡财政所", EntityCategory::Org).as_deref(),
            Some("财政所")
        );
        assert_eq!(
            extract_kept_entity_suffix("2026年", EntityCategory::Date).as_deref(),
            Some("年")
        );
        assert_eq!(
            extract_kept_entity_suffix("2026年3月", EntityCategory::Date).as_deref(),
            Some("月")
        );
        assert_eq!(
            extract_kept_entity_suffix("2026年12月14日", EntityCategory::Date).as_deref(),
            Some("日")
        );
        assert_eq!(
            extract_kept_entity_suffix("2026-12-14", EntityCategory::Date).as_deref(),
            None
        );
        assert_eq!(
            extract_kept_entity_suffix("楚办字〔2019〕28号", EntityCategory::DocNo).as_deref(),
            Some("号")
        );
        assert_eq!(
            extract_kept_entity_suffix("彝海街道小河口社区", EntityCategory::Region).as_deref(),
            Some("社区")
        );
        assert_eq!(
            extract_kept_entity_suffix("大洋市彝海街道团山路198号龙和小区", EntityCategory::Address).as_deref(),
            Some("小区")
        );
        assert_eq!(
            extract_kept_entity_suffix("龙和小区", EntityCategory::Address).as_deref(),
            Some("小区")
        );
        assert_eq!(
            extract_kept_entity_suffix("翠湖花园", EntityCategory::Address).as_deref(),
            Some("花园")
        );
        assert_eq!(
            extract_kept_entity_suffix("星光大厦", EntityCategory::Address).as_deref(),
            Some("大厦")
        );
        assert_eq!(
            extract_kept_entity_suffix("文三路388号", EntityCategory::Address).as_deref(),
            None
        );
        assert_eq!(
            extract_kept_entity_suffix("翠湖花园3栋2单元501室", EntityCategory::Address).as_deref(),
            None
        );
        assert_eq!(
            extract_kept_entity_suffix("陈经理", EntityCategory::Person).as_deref(),
            Some("经理")
        );
        assert_eq!(
            extract_kept_entity_suffix("王志强", EntityCategory::Person).as_deref(),
            None
        );
        assert_eq!(
            extract_kept_entity_suffix("13800138000", EntityCategory::Phone).as_deref(),
            None
        );
        assert_eq!(
            extract_kept_entity_suffix("https://example.com", EntityCategory::Url).as_deref(),
            None
        );
    }

    #[test]
    fn corporate_tables_are_strictly_longest_first_and_unique() {
        let mut seen_ind = std::collections::HashSet::new();
        let mut prev_len = usize::MAX;
        for &ind in ORG_INDUSTRY_CORES {
            let len = ind.chars().count();
            assert!(len <= prev_len, "ORG_INDUSTRY_CORES out of order: {ind}");
            assert!(seen_ind.insert(ind), "duplicate industry core: {ind}");
            prev_len = len;
        }
        let mut seen_shell = std::collections::HashSet::new();
        let mut prev_shell = usize::MAX;
        for &(shell, _, _) in LEGAL_ORG_SHELLS {
            let len = shell.chars().count();
            assert!(len <= prev_shell, "LEGAL_ORG_SHELLS out of order: {shell}");
            assert!(seen_shell.insert(shell), "duplicate legal shell: {shell}");
            prev_shell = len;
        }
    }

    #[test]
    fn splits_suffixed_placeholder_tokens() {
        assert_eq!(
            split_suffixed_placeholder("〔企01〕公司"),
            Some(("〔企01〕", "公司"))
        );
        assert_eq!(
            split_suffixed_placeholder("【文02】号"),
            Some(("【文02】", "号"))
        );
        assert_eq!(
            split_suffixed_placeholder("〔企01a〕医院"),
            Some(("〔企01a〕", "医院"))
        );
        assert_eq!(split_suffixed_placeholder("〔企01〕"), None);
        assert_eq!(split_suffixed_placeholder("明远智联科技"), None);
    }
}
