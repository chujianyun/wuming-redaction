//! Offline reversible synthetic replacement (Faker), irreversible masking,
//! and proportional financial amount scaling.
//!
//! Mirrored by `src/utils/synthetic.ts` for browser preview; keep pools and formatting aligned.

use crate::domain::EntityCategory;
use crate::redactor::dates::DateRuleOptions;
use crate::redactor::fake_names::{
    next_combinatorial_name, next_combinatorial_person, BRAND_PARTS, COMPOUND_PARTS, PLACE_PARTS,
    PUBLIC_ORG_PARTS, ROAD_PARTS,
};
use crate::redactor::fake_numbers::{nth_fake_number, passes_a_checksum};
use crate::redactor::public_org::parse_public_org_parts;
use crate::redactor::regions::{
    canonical_region_stem_key, find_region_spans, split_region_atoms, RegionAtom, RegionRuleOptions,
};
use crate::redactor::suffix::{decompose_corporate_org, extract_corporate_industry};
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

/// Pure 2-character industry-neutral corporate brand stems (Feedback #84/#85).
/// Used whenever the original enterprise carries an explicit industry core or inherently typed shell
/// (e.g. `健康保险股份有限公司`, `医药有限公司`, `银行`) so fake tech words never cross-bleed.
/// Strictly disjoint from `PUBLIC_ORG_BASE_POOL`, `REGION_BASE_POOL`, `ROAD_BASE_POOL`, and
/// `ADDRESS_COMPOUND_BASE_POOL`. Mirrored 1:1 in `src/utils/synthetic.ts`.
const NEUTRAL_CORP_BRAND_POOL: &[&str] = &[
    "启明", "远景", "瀚海", "澄观", "锦程", "星耀", "朗润", "博雅",
    "睿行", "天工", "青岚", "恒远", "明德", "盛华", "景行", "清源",
    "融通", "嘉禾", "泰和", "宏图", "领航", "聚力", "卓远", "信达",
    "瑞丰", "安泰", "华宇", "鸿达", "正和", "锦华", "鼎盛", "祥瑞",
];

const PUBLIC_ORG_BASE_POOL: &[&str] = &[
    "青桐", "白桦", "翠柏", "霜枫", "紫藤", "玉兰", "海棠", "银杉",
    "雪松", "金桂", "幽兰", "碧禾", "碧荷", "晴川", "暖阳", "星澜",
    "云杉", "竹影", "汀兰", "苇岸", "松涛", "柳岸", "桂香", "秋水",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OrgSuffixKind {
    Corporate,
    Public,
}

/// Strictly sorted by character length descending (longest-first).
/// Mirrored 1:1 in `src/utils/synthetic.ts`.
const SYNTHETIC_ORG_SUFFIXES: &[(&str, OrgSuffixKind)] = &[
    // 18 chars
    ("非公有制经济组织和社会组织工作委员会", OrgSuffixKind::Public),
    // 14 chars
    ("网络安全和信息化委员会办公室", OrgSuffixKind::Public),
    ("精神文明建设指导委员会办公室", OrgSuffixKind::Public),
    // 13 chars
    ("党的建设工作领导小组办公室", OrgSuffixKind::Public),
    // 12 chars
    ("妇幼保健计划生育服务中心", OrgSuffixKind::Public),
    ("全面深化改革委员会办公室", OrgSuffixKind::Public),
    ("全面依法治省委员会办公室", OrgSuffixKind::Public),
    ("全面依法治市委员会办公室", OrgSuffixKind::Public),
    ("全面依法治州委员会办公室", OrgSuffixKind::Public),
    ("全面依法治县委员会办公室", OrgSuffixKind::Public),
    ("全面依法治区委员会办公室", OrgSuffixKind::Public),
    ("军民融合发展委员会办公室", OrgSuffixKind::Public),
    // 11 chars
    ("人民代表大会常务委员会", OrgSuffixKind::Public),
    ("国有资产监督管理委员会", OrgSuffixKind::Public),
    ("教育工作领导小组秘书组", OrgSuffixKind::Public),
    ("巡察工作领导小组办公室", OrgSuffixKind::Public),
    ("巡视工作领导小组办公室", OrgSuffixKind::Public),
    ("政务服务和大数据管理局", OrgSuffixKind::Public),
    ("地方志编纂委员会办公室", OrgSuffixKind::Public),
    ("农村工作领导小组办公室", OrgSuffixKind::Public),
    ("人才工作领导小组办公室", OrgSuffixKind::Public),
    // 10 chars
    ("人力资源和社会保障局", OrgSuffixKind::Public),
    ("机构编制委员会办公室", OrgSuffixKind::Public),
    ("国家安全委员会办公室", OrgSuffixKind::Public),
    ("外事工作委员会办公室", OrgSuffixKind::Public),
    ("人力资源和社会保障厅", OrgSuffixKind::Public),
    ("农业农村综合服务中心", OrgSuffixKind::Public),
    // 9 chars
    ("地方金融监督管理局", OrgSuffixKind::Public),
    ("民族宗教事务委员会", OrgSuffixKind::Public),
    ("省直机关工作委员会", OrgSuffixKind::Public),
    ("市直机关工作委员会", OrgSuffixKind::Public),
    ("州直机关工作委员会", OrgSuffixKind::Public),
    ("县直机关工作委员会", OrgSuffixKind::Public),
    ("区直机关工作委员会", OrgSuffixKind::Public),
    ("直属机关工作委员会", OrgSuffixKind::Public),
    ("巡视工作联络办公室", OrgSuffixKind::Public),
    ("公共资源交易管理局", OrgSuffixKind::Public),
    ("国防科技工业办公室", OrgSuffixKind::Public),
    ("中小企业发展促进局", OrgSuffixKind::Public),
    ("食品药品监督管理局", OrgSuffixKind::Public),
    ("住房公积金管理中心", OrgSuffixKind::Public),
    ("精神文明建设办公室", OrgSuffixKind::Public),
    // 8 chars
    ("工程技术有限公司", OrgSuffixKind::Corporate),
    ("信息科技有限公司", OrgSuffixKind::Corporate),
    ("文化传媒有限公司", OrgSuffixKind::Corporate),
    ("建设集团有限公司", OrgSuffixKind::Corporate),
    ("投资集团有限公司", OrgSuffixKind::Corporate),
    ("网络科技有限公司", OrgSuffixKind::Corporate),
    ("社区卫生服务中心", OrgSuffixKind::Public),
    ("疾病预防控制中心", OrgSuffixKind::Public),
    ("公共资源交易中心", OrgSuffixKind::Public),
    ("发展和改革委员会", OrgSuffixKind::Public),
    ("自然资源和规划局", OrgSuffixKind::Public),
    ("住房和城乡建设局", OrgSuffixKind::Public),
    ("财经委员会办公室", OrgSuffixKind::Public),
    ("审计委员会办公室", OrgSuffixKind::Public),
    ("文化广电和旅游局", OrgSuffixKind::Public),
    ("粮食和物资储备局", OrgSuffixKind::Public),
    ("互联网信息办公室", OrgSuffixKind::Public),
    ("无线电管理办公室", OrgSuffixKind::Public),
    ("住房和城乡建设厅", OrgSuffixKind::Public),
    ("行政管理干部学校", OrgSuffixKind::Public),
    ("机关事务服务中心", OrgSuffixKind::Public),
    ("社会保险事业中心", OrgSuffixKind::Public),
    ("农业综合服务中心", OrgSuffixKind::Public),
    ("社会保障服务中心", OrgSuffixKind::Public),
    ("医疗保障服务中心", OrgSuffixKind::Public),
    ("党史和文献研究室", OrgSuffixKind::Public),
    ("党史地方志研究室", OrgSuffixKind::Public),
    ("金融委员会办公室", OrgSuffixKind::Public),
    ("科技委员会办公室", OrgSuffixKind::Public),
    ("直机关工作委员会", OrgSuffixKind::Public),
    // 7 chars
    ("医疗美容门诊部", OrgSuffixKind::Public),
    ("社区卫生服务站", OrgSuffixKind::Public),
    ("中西医结合医院", OrgSuffixKind::Public),
    ("人民政府办公室", OrgSuffixKind::Public),
    ("卫生健康委员会", OrgSuffixKind::Public),
    ("纪律检查委员会", OrgSuffixKind::Public),
    ("综合行政执法局", OrgSuffixKind::Public),
    ("综合行政执法队", OrgSuffixKind::Public),
    ("统一战线工作部", OrgSuffixKind::Public),
    ("市场监督管理局", OrgSuffixKind::Public),
    ("市场监督管理所", OrgSuffixKind::Public),
    ("退役军人事务局", OrgSuffixKind::Public),
    ("退役军人服务站", OrgSuffixKind::Public),
    ("政务服务管理局", OrgSuffixKind::Public),
    ("机关事务管理局", OrgSuffixKind::Public),
    ("工业和信息化厅", OrgSuffixKind::Public),
    ("工业和信息化局", OrgSuffixKind::Public),
    ("120急救中心", OrgSuffixKind::Public),
    ("民族宗教事务局", OrgSuffixKind::Public),
    ("民族事务委员会", OrgSuffixKind::Public),
    ("新闻出版广电局", OrgSuffixKind::Public),
    ("文化广电旅游局", OrgSuffixKind::Public),
    ("国家密码管理局", OrgSuffixKind::Public),
    ("人民防空办公室", OrgSuffixKind::Public),
    ("国防动员办公室", OrgSuffixKind::Public),
    ("疾病预防控制局", OrgSuffixKind::Public),
    ("药品监督管理局", OrgSuffixKind::Public),
    ("搬迁安置办公室", OrgSuffixKind::Public),
    ("扶贫开发办公室", OrgSuffixKind::Public),
    ("金融工作办公室", OrgSuffixKind::Public),
    ("地方金融管理局", OrgSuffixKind::Public),
    ("台湾事务办公室", OrgSuffixKind::Public),
    ("港澳事务办公室", OrgSuffixKind::Public),
    ("地方民航发展局", OrgSuffixKind::Public),
    ("地方铁路发展局", OrgSuffixKind::Public),
    ("退役军人事务厅", OrgSuffixKind::Public),
    ("综合治理办公室", OrgSuffixKind::Public),
    ("督查专员办公室", OrgSuffixKind::Public),
    ("台湾工作办公室", OrgSuffixKind::Public),
    ("金融工作委员会", OrgSuffixKind::Public),
    ("教育工作委员会", OrgSuffixKind::Public),
    ("机关工作委员会", OrgSuffixKind::Public),
    // 6 chars
    ("股份有限公司", OrgSuffixKind::Corporate),
    ("有限责任公司", OrgSuffixKind::Corporate),
    ("集团有限公司", OrgSuffixKind::Corporate),
    ("科技有限公司", OrgSuffixKind::Corporate),
    ("设备有限公司", OrgSuffixKind::Corporate),
    ("咨询有限公司", OrgSuffixKind::Corporate),
    ("实业有限公司", OrgSuffixKind::Corporate),
    ("贸易有限公司", OrgSuffixKind::Corporate),
    ("商贸有限公司", OrgSuffixKind::Corporate),
    ("医药有限公司", OrgSuffixKind::Corporate),
    ("药业有限公司", OrgSuffixKind::Corporate),
    ("建设有限公司", OrgSuffixKind::Corporate),
    ("投资有限公司", OrgSuffixKind::Corporate),
    ("软件有限公司", OrgSuffixKind::Corporate),
    ("发展有限公司", OrgSuffixKind::Corporate),
    ("管理有限公司", OrgSuffixKind::Corporate),
    ("会计师事务所", OrgSuffixKind::Corporate),
    ("税务师事务所", OrgSuffixKind::Corporate),
    ("农村商业银行", OrgSuffixKind::Corporate),
    ("卫生服务中心", OrgSuffixKind::Public),
    ("健康体检中心", OrgSuffixKind::Public),
    ("精神卫生中心", OrgSuffixKind::Public),
    ("职业病防治院", OrgSuffixKind::Public),
    ("结核病防治所", OrgSuffixKind::Public),
    ("文化和旅游厅", OrgSuffixKind::Public),
    ("文化和旅游局", OrgSuffixKind::Public),
    ("林业和草原局", OrgSuffixKind::Public),
    ("发展和改革局", OrgSuffixKind::Public),
    ("指挥部办公室", OrgSuffixKind::Public),
    ("党群服务中心", OrgSuffixKind::Public),
    ("政务服务中心", OrgSuffixKind::Public),
    ("高级人民法院", OrgSuffixKind::Public),
    ("中级人民法院", OrgSuffixKind::Public),
    ("职业技术学院", OrgSuffixKind::Public),
    ("中等职业学校", OrgSuffixKind::Public),
    ("机要和保密局", OrgSuffixKind::Public),
    ("省直机关工委", OrgSuffixKind::Public),
    ("市直机关工委", OrgSuffixKind::Public),
    ("州直机关工委", OrgSuffixKind::Public),
    ("县直机关工委", OrgSuffixKind::Public),
    ("区直机关工委", OrgSuffixKind::Public),
    ("直属机关工委", OrgSuffixKind::Public),
    ("教育和体育局", OrgSuffixKind::Public),
    ("粮食和储备局", OrgSuffixKind::Public),
    ("大数据管理局", OrgSuffixKind::Public),
    ("无线电管理局", OrgSuffixKind::Public),
    ("林业和草原厅", OrgSuffixKind::Public),
    ("海洋和渔业局", OrgSuffixKind::Public),
    ("海洋与渔业局", OrgSuffixKind::Public),
    ("中医药管理局", OrgSuffixKind::Public),
    ("防治艾滋病局", OrgSuffixKind::Public),
    ("地方志办公室", OrgSuffixKind::Public),
    ("社会主义学院", OrgSuffixKind::Public),
    ("机关事务中心", OrgSuffixKind::Public),
    ("就业服务中心", OrgSuffixKind::Public),
    ("人民代表大会", OrgSuffixKind::Public),
    // 5 chars
    ("中心支公司", OrgSuffixKind::Corporate),
    ("律师事务所", OrgSuffixKind::Corporate),
    ("妇幼保健院", OrgSuffixKind::Public),
    ("精神病医院", OrgSuffixKind::Public),
    ("传染病医院", OrgSuffixKind::Public),
    ("肾脏病医院", OrgSuffixKind::Public),
    ("乡镇卫生院", OrgSuffixKind::Public),
    ("中心卫生院", OrgSuffixKind::Public),
    ("医院东院区", OrgSuffixKind::Public),
    ("医院西院区", OrgSuffixKind::Public),
    ("医院南院区", OrgSuffixKind::Public),
    ("医院北院区", OrgSuffixKind::Public),
    ("医院新院区", OrgSuffixKind::Public),
    ("医院老院区", OrgSuffixKind::Public),
    ("农业农村厅", OrgSuffixKind::Public),
    ("农业农村局", OrgSuffixKind::Public),
    ("生态环境厅", OrgSuffixKind::Public),
    ("生态环境局", OrgSuffixKind::Public),
    ("应急管理厅", OrgSuffixKind::Public),
    ("应急管理局", OrgSuffixKind::Public),
    ("交通运输厅", OrgSuffixKind::Public),
    ("交通运输局", OrgSuffixKind::Public),
    ("科学技术厅", OrgSuffixKind::Public),
    ("科学技术局", OrgSuffixKind::Public),
    ("自然资源厅", OrgSuffixKind::Public),
    ("自然资源局", OrgSuffixKind::Public),
    ("自然资源所", OrgSuffixKind::Public),
    ("卫生健康局", OrgSuffixKind::Public),
    ("医疗保障局", OrgSuffixKind::Public),
    ("市场监管局", OrgSuffixKind::Public),
    ("市场监管所", OrgSuffixKind::Public),
    ("行政审批局", OrgSuffixKind::Public),
    ("社会工作部", OrgSuffixKind::Public),
    ("政策研究室", OrgSuffixKind::Public),
    ("教育体育厅", OrgSuffixKind::Public),
    ("教育体育局", OrgSuffixKind::Public),
    ("电力工程局", OrgSuffixKind::Public),
    ("人大常委会", OrgSuffixKind::Public),
    ("村民委员会", OrgSuffixKind::Public),
    ("居民委员会", OrgSuffixKind::Public),
    ("监察委员会", OrgSuffixKind::Public),
    ("管理委员会", OrgSuffixKind::Public),
    ("人民检察院", OrgSuffixKind::Public),
    ("街道办事处", OrgSuffixKind::Public),
    ("融媒体中心", OrgSuffixKind::Public),
    ("党政办公室", OrgSuffixKind::Public),
    ("烟草专卖局", OrgSuffixKind::Public),
    ("邮政管理局", OrgSuffixKind::Public),
    ("金融监管局", OrgSuffixKind::Public),
    ("国家保密局", OrgSuffixKind::Public),
    ("机要保密局", OrgSuffixKind::Public),
    ("政法委员会", OrgSuffixKind::Public),
    ("外事办公室", OrgSuffixKind::Public),
    ("宗教事务局", OrgSuffixKind::Public),
    ("广播电视局", OrgSuffixKind::Public),
    ("新闻出版局", OrgSuffixKind::Public),
    ("密码管理局", OrgSuffixKind::Public),
    ("数据管理局", OrgSuffixKind::Public),
    ("中小企业局", OrgSuffixKind::Public),
    ("外国专家局", OrgSuffixKind::Public),
    ("畜牧兽医局", OrgSuffixKind::Public),
    ("乡村振兴局", OrgSuffixKind::Public),
    ("知识产权局", OrgSuffixKind::Public),
    ("投资促进局", OrgSuffixKind::Public),
    ("招商引资局", OrgSuffixKind::Public),
    ("史志办公室", OrgSuffixKind::Public),
    ("侨务办公室", OrgSuffixKind::Public),
    ("新闻办公室", OrgSuffixKind::Public),
    ("金融办公室", OrgSuffixKind::Public),
    ("口岸办公室", OrgSuffixKind::Public),
    ("法制办公室", OrgSuffixKind::Public),
    ("城市管理局", OrgSuffixKind::Public),
    ("综合执法局", OrgSuffixKind::Public),
    ("国家安全厅", OrgSuffixKind::Public),
    ("广播电视台", OrgSuffixKind::Public),
    ("乡村振兴办", OrgSuffixKind::Public),
    ("皮肤病医院", OrgSuffixKind::Public),
    ("党史研究室", OrgSuffixKind::Public),
    ("依法治省办", OrgSuffixKind::Public),
    ("依法治市办", OrgSuffixKind::Public),
    ("依法治州办", OrgSuffixKind::Public),
    ("依法治县办", OrgSuffixKind::Public),
    ("依法治区办", OrgSuffixKind::Public),
    ("军民融合办", OrgSuffixKind::Public),
    ("文史研究馆", OrgSuffixKind::Public),
    ("直机关工委", OrgSuffixKind::Public),
    ("政协委员会", OrgSuffixKind::Public),
    // 4 chars
    ("中心支行", OrgSuffixKind::Corporate),
    ("连锁药房", OrgSuffixKind::Corporate),
    ("股份公司", OrgSuffixKind::Corporate),
    ("集团公司", OrgSuffixKind::Corporate),
    ("有限公司", OrgSuffixKind::Corporate),
    ("合伙企业", OrgSuffixKind::Corporate),
    ("商业银行", OrgSuffixKind::Corporate),
    ("发展银行", OrgSuffixKind::Corporate),
    ("中医医院", OrgSuffixKind::Public),
    ("人民医院", OrgSuffixKind::Public),
    ("中心医院", OrgSuffixKind::Public),
    ("附属医院", OrgSuffixKind::Public),
    ("儿童医院", OrgSuffixKind::Public),
    ("肿瘤医院", OrgSuffixKind::Public),
    ("口腔医院", OrgSuffixKind::Public),
    ("眼科医院", OrgSuffixKind::Public),
    ("骨科医院", OrgSuffixKind::Public),
    ("康复医院", OrgSuffixKind::Public),
    ("专科医院", OrgSuffixKind::Public),
    ("综合医院", OrgSuffixKind::Public),
    ("民族医院", OrgSuffixKind::Public),
    ("疾控中心", OrgSuffixKind::Public),
    ("急救中心", OrgSuffixKind::Public),
    ("体检中心", OrgSuffixKind::Public),
    ("医疗中心", OrgSuffixKind::Public),
    ("综治中心", OrgSuffixKind::Public),
    ("中心血站", OrgSuffixKind::Public),
    ("口腔诊所", OrgSuffixKind::Public),
    ("中医诊所", OrgSuffixKind::Public),
    ("村卫生室", OrgSuffixKind::Public),
    ("村党支部", OrgSuffixKind::Public),
    ("村党总支", OrgSuffixKind::Public),
    ("人民政府", OrgSuffixKind::Public),
    ("人民法院", OrgSuffixKind::Public),
    ("纪委监委", OrgSuffixKind::Public),
    ("服务中心", OrgSuffixKind::Public),
    ("红十字会", OrgSuffixKind::Public),
    ("行政学院", OrgSuffixKind::Public),
    ("广播电台", OrgSuffixKind::Public),
    ("附属中学", OrgSuffixKind::Public),
    ("附属小学", OrgSuffixKind::Public),
    ("实验中学", OrgSuffixKind::Public),
    ("实验小学", OrgSuffixKind::Public),
    ("初级中学", OrgSuffixKind::Public),
    ("高级中学", OrgSuffixKind::Public),
    ("中心小学", OrgSuffixKind::Public),
    ("完全中学", OrgSuffixKind::Public),
    ("职业中学", OrgSuffixKind::Public),
    ("老干部局", OrgSuffixKind::Public),
    ("机关工委", OrgSuffixKind::Public),
    ("公务员局", OrgSuffixKind::Public),
    ("中医药局", OrgSuffixKind::Public),
    ("干部学院", OrgSuffixKind::Public),
    ("税务分局", OrgSuffixKind::Public),
    ("胸科医院", OrgSuffixKind::Public),
    ("金融工委", OrgSuffixKind::Public),
    ("教育工委", OrgSuffixKind::Public),
    ("卫健工委", OrgSuffixKind::Public),
    ("两新工委", OrgSuffixKind::Public),
    ("行政公署", OrgSuffixKind::Public),
    // 3 chars
    ("分公司", OrgSuffixKind::Corporate),
    ("支公司", OrgSuffixKind::Corporate),
    ("营业部", OrgSuffixKind::Corporate),
    ("大药房", OrgSuffixKind::Corporate),
    ("事务所", OrgSuffixKind::Corporate),
    ("制药厂", OrgSuffixKind::Corporate),
    ("公证处", OrgSuffixKind::Public),
    ("日报社", OrgSuffixKind::Public),
    ("晚报社", OrgSuffixKind::Public),
    ("晨报社", OrgSuffixKind::Public),
    ("早报社", OrgSuffixKind::Public),
    ("商报社", OrgSuffixKind::Public),
    ("时报社", OrgSuffixKind::Public),
    ("杂志社", OrgSuffixKind::Public),
    ("通讯社", OrgSuffixKind::Public),
    ("中医院", OrgSuffixKind::Public),
    ("藏医院", OrgSuffixKind::Public),
    ("蒙医院", OrgSuffixKind::Public),
    ("彝医院", OrgSuffixKind::Public),
    ("卫生院", OrgSuffixKind::Public),
    ("保健院", OrgSuffixKind::Public),
    ("门诊部", OrgSuffixKind::Public),
    ("卫生室", OrgSuffixKind::Public),
    ("东院区", OrgSuffixKind::Public),
    ("西院区", OrgSuffixKind::Public),
    ("南院区", OrgSuffixKind::Public),
    ("北院区", OrgSuffixKind::Public),
    ("新院区", OrgSuffixKind::Public),
    ("老院区", OrgSuffixKind::Public),
    ("工程局", OrgSuffixKind::Public),
    ("公安局", OrgSuffixKind::Public),
    ("公安厅", OrgSuffixKind::Public),
    ("财政局", OrgSuffixKind::Public),
    ("财政厅", OrgSuffixKind::Public),
    ("教育局", OrgSuffixKind::Public),
    ("教育厅", OrgSuffixKind::Public),
    ("民政局", OrgSuffixKind::Public),
    ("民政厅", OrgSuffixKind::Public),
    ("司法局", OrgSuffixKind::Public),
    ("司法厅", OrgSuffixKind::Public),
    ("审计局", OrgSuffixKind::Public),
    ("审计厅", OrgSuffixKind::Public),
    ("商务局", OrgSuffixKind::Public),
    ("商务厅", OrgSuffixKind::Public),
    ("税务局", OrgSuffixKind::Public),
    ("统计局", OrgSuffixKind::Public),
    ("水利局", OrgSuffixKind::Public),
    ("水利厅", OrgSuffixKind::Public),
    ("水务局", OrgSuffixKind::Public),
    ("医保局", OrgSuffixKind::Public),
    ("人社局", OrgSuffixKind::Public),
    ("住建局", OrgSuffixKind::Public),
    ("卫健委", OrgSuffixKind::Public),
    ("卫健局", OrgSuffixKind::Public),
    ("发改委", OrgSuffixKind::Public),
    ("发改局", OrgSuffixKind::Public),
    ("教体局", OrgSuffixKind::Public),
    ("工信局", OrgSuffixKind::Public),
    ("工信厅", OrgSuffixKind::Public),
    ("科技局", OrgSuffixKind::Public),
    ("科技厅", OrgSuffixKind::Public),
    ("文旅局", OrgSuffixKind::Public),
    ("文旅厅", OrgSuffixKind::Public),
    ("林草局", OrgSuffixKind::Public),
    ("城管局", OrgSuffixKind::Public),
    ("国资委", OrgSuffixKind::Public),
    ("气象局", OrgSuffixKind::Public),
    ("地震局", OrgSuffixKind::Public),
    ("信访局", OrgSuffixKind::Public),
    ("数据局", OrgSuffixKind::Public),
    ("交通局", OrgSuffixKind::Public),
    ("统战部", OrgSuffixKind::Public),
    ("政研室", OrgSuffixKind::Public),
    ("财政所", OrgSuffixKind::Public),
    ("派出所", OrgSuffixKind::Public),
    ("司法所", OrgSuffixKind::Public),
    ("供电所", OrgSuffixKind::Public),
    ("税务所", OrgSuffixKind::Public),
    ("社保所", OrgSuffixKind::Public),
    ("皮防所", OrgSuffixKind::Public),
    ("林业站", OrgSuffixKind::Public),
    ("水利站", OrgSuffixKind::Public),
    ("村委会", OrgSuffixKind::Public),
    ("居委会", OrgSuffixKind::Public),
    ("管委会", OrgSuffixKind::Public),
    ("办事处", OrgSuffixKind::Public),
    ("办公室", OrgSuffixKind::Public),
    ("办公厅", OrgSuffixKind::Public),
    ("委员会", OrgSuffixKind::Public),
    ("指挥部", OrgSuffixKind::Public),
    ("检察院", OrgSuffixKind::Public),
    ("档案馆", OrgSuffixKind::Public),
    ("总工会", OrgSuffixKind::Public),
    ("工商联", OrgSuffixKind::Public),
    ("社科联", OrgSuffixKind::Public),
    ("图书馆", OrgSuffixKind::Public),
    ("博物馆", OrgSuffixKind::Public),
    ("文化馆", OrgSuffixKind::Public),
    ("体育馆", OrgSuffixKind::Public),
    ("电视台", OrgSuffixKind::Public),
    ("出版社", OrgSuffixKind::Public),
    ("基金会", OrgSuffixKind::Public),
    ("研究院", OrgSuffixKind::Public),
    ("设计院", OrgSuffixKind::Public),
    ("研究所", OrgSuffixKind::Public),
    ("幼儿园", OrgSuffixKind::Public),
    ("保密局", OrgSuffixKind::Public),
    ("机要局", OrgSuffixKind::Public),
    ("政法委", OrgSuffixKind::Public),
    ("网信办", OrgSuffixKind::Public),
    ("编委办", OrgSuffixKind::Public),
    ("巡察办", OrgSuffixKind::Public),
    ("巡视办", OrgSuffixKind::Public),
    ("深改办", OrgSuffixKind::Public),
    ("国安办", OrgSuffixKind::Public),
    ("财经办", OrgSuffixKind::Public),
    ("外事办", OrgSuffixKind::Public),
    ("审计办", OrgSuffixKind::Public),
    ("党政办", OrgSuffixKind::Public),
    ("党建办", OrgSuffixKind::Public),
    ("金融办", OrgSuffixKind::Public),
    ("科技办", OrgSuffixKind::Public),
    ("体育局", OrgSuffixKind::Public),
    ("民宗委", OrgSuffixKind::Public),
    ("民宗局", OrgSuffixKind::Public),
    ("广电局", OrgSuffixKind::Public),
    ("版权局", OrgSuffixKind::Public),
    ("粮食局", OrgSuffixKind::Public),
    ("粮储局", OrgSuffixKind::Public),
    ("能源局", OrgSuffixKind::Public),
    ("档案局", OrgSuffixKind::Public),
    ("人防办", OrgSuffixKind::Public),
    ("国动办", OrgSuffixKind::Public),
    ("农业局", OrgSuffixKind::Public),
    ("林业局", OrgSuffixKind::Public),
    ("渔业局", OrgSuffixKind::Public),
    ("文物局", OrgSuffixKind::Public),
    ("疾控局", OrgSuffixKind::Public),
    ("药监局", OrgSuffixKind::Public),
    ("扶贫办", OrgSuffixKind::Public),
    ("总医院", OrgSuffixKind::Public),
    ("文明办", OrgSuffixKind::Public),
    ("改革办", OrgSuffixKind::Public),
    ("人才办", OrgSuffixKind::Public),
    ("督查室", OrgSuffixKind::Public),
    ("研究室", OrgSuffixKind::Public),
    ("秘书处", OrgSuffixKind::Public),
    ("秘书组", OrgSuffixKind::Public),
    ("组织部", OrgSuffixKind::Public),
    ("宣传部", OrgSuffixKind::Public),
    ("接待处", OrgSuffixKind::Public),
    ("参事室", OrgSuffixKind::Public),
    // 2 chars
    ("分行", OrgSuffixKind::Corporate),
    ("支行", OrgSuffixKind::Corporate),
    ("集团", OrgSuffixKind::Corporate),
    ("银行", OrgSuffixKind::Corporate),
    ("公司", OrgSuffixKind::Corporate),
    ("药房", OrgSuffixKind::Corporate),
    ("药店", OrgSuffixKind::Corporate),
    ("医院", OrgSuffixKind::Public),
    ("诊所", OrgSuffixKind::Public),
    ("血站", OrgSuffixKind::Public),
    ("分院", OrgSuffixKind::Public),
    ("政府", OrgSuffixKind::Public),
    ("法院", OrgSuffixKind::Public),
    ("党委", OrgSuffixKind::Public),
    ("纪委", OrgSuffixKind::Public),
    ("监委", OrgSuffixKind::Public),
    ("政协", OrgSuffixKind::Public),
    ("人大", OrgSuffixKind::Public),
    ("团委", OrgSuffixKind::Public),
    ("妇联", OrgSuffixKind::Public),
    ("残联", OrgSuffixKind::Public),
    ("科协", OrgSuffixKind::Public),
    ("文联", OrgSuffixKind::Public),
    ("作协", OrgSuffixKind::Public),
    ("侨联", OrgSuffixKind::Public),
    ("党校", OrgSuffixKind::Public),
    ("报社", OrgSuffixKind::Public),
    ("中心", OrgSuffixKind::Public),
    ("协会", OrgSuffixKind::Public),
    ("学会", OrgSuffixKind::Public),
    ("商会", OrgSuffixKind::Public),
    ("大学", OrgSuffixKind::Public),
    ("学院", OrgSuffixKind::Public),
    ("中学", OrgSuffixKind::Public),
    ("小学", OrgSuffixKind::Public),
    ("学校", OrgSuffixKind::Public),
    ("编办", OrgSuffixKind::Public),
    ("侨办", OrgSuffixKind::Public),
    ("附院", OrgSuffixKind::Public),
    ("台办", OrgSuffixKind::Public),
    ("外办", OrgSuffixKind::Public),
    ("农办", OrgSuffixKind::Public),
    // 1 chars
    ("局", OrgSuffixKind::Public),
    ("厅", OrgSuffixKind::Public),
    ("委", OrgSuffixKind::Public),
    ("办", OrgSuffixKind::Public),
    ("站", OrgSuffixKind::Public),
    ("社", OrgSuffixKind::Public),
    ("所", OrgSuffixKind::Public),
    ("院", OrgSuffixKind::Public),
    ("校", OrgSuffixKind::Public),
    ("馆", OrgSuffixKind::Public),
];

const PROJECT_POOL: &[&str] = &[
    "青岚一期工程", "云帆智算项目", "晨曦平台计划", "启航数智工程",
    "星海二期项目", "明湖枢纽工程", "朗月升级计划", "景行示范项目",
];

const REGION_BASE_POOL: &[&str] = &[
    "清澜", "明湖", "云渚", "青松", "松林", "南汀", "东岚", "白鹭",
    "翠竹", "兰渚", "锦绣", "北渚", "枫林", "碧水", "银杏", "晨露",
    "烟波", "霜林", "霁月", "岚烟", "秋岚", "春汀", "苍松", "青萝",
    "碧岫", "丹枫", "素溪", "澄潭", "翠谷", "幽谷", "静川", "朗溪",
    "明汀", "晴岚", "霞湾", "霜渚", "梅坞", "桃溪", "杏林", "桐溪",
    "松坡", "杉谷", "樟溪", "桑渚", "菊坞", "兰汀", "鹤汀", "鹭洲",
    "雁渚", "鸥汀", "凤栖", "鹿鸣", "云岫", "风汀", "露华", "星汀",
    "月潭", "曦谷", "晚晴", "初霁", "微澜", "远岫", "浅湾", "深涧",
];

const REGION_SUFFIXES: &[&str] = &[
    "高新技术产业开发区", "经济技术开发区", "特别行政区", "深度合作区", "街道办事处",
    "自治区", "自治州", "自治县", "自治旗",
    "高新区", "经开区", "示范区", "保税区", "自贸区", "新片区", "开发区", "民族乡", "民族镇",
    "新区", "特区", "林区", "地区", "街道", "社区", "苏木", "嘎查",
    "省", "市", "州", "县", "区", "盟", "旗", "镇", "乡", "村",
];

/// Statutory public institution prefixes preserved before a regional division chain (longest-first).
const SYNTHETIC_ORG_PREFIXES: &[&str] = &[
    "中国证券监督管理委员会",
    "国家金融监督管理总局",
    "中国人民政治协商会议",
    "中国共产主义青年团",
    "中国国民党革命委员会",
    "中华人民共和国",
    "台湾民主自治同盟",
    "中国农工民主党",
    "中国民主建国会",
    "中国民主促进会",
    "国家税务总局",
    "中国人民银行",
    "中国民主同盟",
    "中国致公党",
    "中国共产党",
    "中国证监会",
    "国家统计局",
    "九三学社",
    "共青团",
    "农工党",
    "致公党",
    "中共",
    "政协",
    "民革",
    "民盟",
    "民建",
    "民进",
    "台盟",
];

const PERSON_TITLES: &[&str] = &[
    "副局长", "副主任", "副书记", "副部长", "副处长", "副科长", "副院长", "检察官",
    "经理", "主任", "部长", "处长", "局长", "科长", "院长", "书记",
    "总工", "总监", "教授", "博士", "医生", "大夫", "律师", "法官",
    "先生", "女士", "小姐", "老师", "同志", "副总", "总",
];

const ADDRESS_POOL: &[&str] = &[
    "青松路101号", "明湖大道208号", "云溪街88号", "晨光路56号",
    "星海北路312号", "翠竹南街19号", "兰溪路420号", "锦绣大道66号",
];

/// Independent road/street stem pool strictly disjoint from all other pools.
/// Mirrored 1:1 in `src/utils/synthetic.ts`.
const ROAD_BASE_POOL: &[&str] = &[
    "清风", "弘文", "兴业", "建业", "德胜", "广安",
    "育才", "振华", "向阳", "迎宾", "滨河", "顺达",
    "福康", "宁远", "致和", "瑞兴", "宏业", "通达",
    "景明", "裕民", "昌盛", "永兴", "康宁", "汇泽",
];

const ADDRESS_COMPOUND_BASE_POOL: &[&str] = &[
    "景澜", "栖云", "望岳", "听风", "润泽", "瑞景",
    "御澜", "怡景", "书香", "翰林", "澜湾", "溪谷",
    "翠微", "梧桐", "芳华", "春晖", "映月", "临溪",
    "清韵", "逸景", "鸿禧", "熙和", "风华", "澄景",
];

/// Strictly sorted by character length descending (longest-first).
/// Aligned with `KEPT_ADDRESS_SUFFIXES` and mirrored 1:1 in `src/utils/synthetic.ts`.
const SYNTHETIC_ADDRESS_SUFFIXES: &[&str] = &[
    // 4 chars
    "住宅小区",
    // 3 chars
    "写字楼",
    // 2 chars
    "小区", "花园", "家园", "公寓", "大厦", "大楼",
    "广场", "新村", "山庄", "公馆", "华府", "名邸",
    "佳苑", "嘉苑", "雅苑", "丽苑", "锦苑", "名苑",
    "别墅", "庄园", "园区", "中心",
    // 1 char
    "苑", "庭", "府", "城", "里", "院",
];

/// Safe proportional scaling factors avoiding obvious round multiples (0.5, 1.0, 1.5, 2.0, 2.5).
const SAFE_SCALE_FACTORS: &[f64] = &[
    0.37, 0.43, 0.57, 0.63, 0.67, 0.73, 0.77,
    1.27, 1.33, 1.37, 1.43, 1.63, 1.73, 1.87, 2.13, 2.37,
];

/// Extended non-round fallback factors when every primary factor collides in a crowded corpus.
const EXTENDED_SCALE_FACTORS: &[f64] = &[
    1.17, 0.83, 1.47, 1.57, 0.47, 0.53, 1.83, 2.27,
];

pub fn choose_scale_factor(seed: u64) -> f64 {
    SAFE_SCALE_FACTORS[(seed as usize) % SAFE_SCALE_FACTORS.len()]
}

/// Checks whether `token` appears in `haystack` at a standalone token boundary using the exact
/// same boundary rules as `restore::has_clean_token_boundary`. Prevents embedded substrings
/// (e.g. `381` inside phone `13812345678` or `2381`) from falsely triggering amount collisions
/// while still protecting standalone corpus numbers (e.g. `第381号`, `381户`).
pub fn has_standalone_token_in_corpus(haystack: &str, token: &str) -> bool {
    if haystack.is_empty() || token.is_empty() {
        return false;
    }
    haystack.match_indices(token).any(|(start, matched)| {
        crate::restore::has_clean_token_boundary(haystack, start, start + matched.len(), token)
    })
}

/// Selects a unified proportional scaling factor for a batch, starting from the deterministic
/// seed slot and skipping any factor that would cause a standalone corpus collision or pairwise
/// rounding collision among the batch's Arabic amounts.
pub fn choose_collision_free_scale_factor(
    seed: u64,
    seed_offset: u32,
    amount_texts: &[String],
    corpus_haystack: &str,
) -> f64 {
    let start = (seed.wrapping_add(seed_offset as u64) as usize) % SAFE_SCALE_FACTORS.len();
    let mut candidates = Vec::with_capacity(SAFE_SCALE_FACTORS.len() + EXTENDED_SCALE_FACTORS.len());
    for i in 0..SAFE_SCALE_FACTORS.len() {
        candidates.push(SAFE_SCALE_FACTORS[(start + i) % SAFE_SCALE_FACTORS.len()]);
    }
    candidates.extend_from_slice(EXTENDED_SCALE_FACTORS);

    let mut unique_arabic: Vec<&str> = Vec::new();
    let mut seen_orig: HashSet<&str> = HashSet::new();
    for raw in amount_texts {
        let s = raw.as_str();
        if amount_number_regex().is_match(s) && seen_orig.insert(s) {
            unique_arabic.push(s);
        }
    }
    if unique_arabic.is_empty() {
        return candidates[0];
    }

    for &factor in &candidates {
        let mut seen_scaled: HashSet<String> = HashSet::with_capacity(unique_arabic.len());
        let all_clean = unique_arabic.iter().all(|orig| {
            let scaled = scale_amount_text(orig, factor)
                .or_else(|| scale_amount_text_with_min_precision(orig, factor, 4));
            match scaled {
                Some(tok) => {
                    tok != *orig
                        && !has_standalone_token_in_corpus(corpus_haystack, &tok)
                        && seen_scaled.insert(tok)
                }
                None => false,
            }
        });
        if all_clean {
            return factor;
        }
    }
    candidates[0]
}

fn amount_number_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?:[1-9][0-9]{0,2}(?:[ \u{00A0}\u{202F}\u{2009}][0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)",
        )
        .unwrap()
    })
}

fn detect_amount_group_sep(num_str: &str) -> Option<char> {
    num_str
        .chars()
        .find(|&c| matches!(c, ',' | ' ' | '\u{00A0}' | '\u{202F}' | '\u{2009}'))
}

fn strip_amount_group_seps(num_str: &str) -> String {
    num_str
        .chars()
        .filter(|&c| !matches!(c, ',' | ' ' | '\u{00A0}' | '\u{202F}' | '\u{2009}'))
        .collect()
}

fn format_with_group_sep(int_str: &str, sep: char) -> String {
    let bytes = int_str.as_bytes();
    if bytes.len() <= 3 {
        return int_str.to_string();
    }
    let mut out = String::with_capacity(bytes.len() + (bytes.len() / 3) * sep.len_utf8());
    let first_group = bytes.len() % 3;
    let mut idx = 0;
    if first_group > 0 {
        out.push_str(&int_str[..first_group]);
        idx = first_group;
    }
    while idx < bytes.len() {
        if !out.is_empty() {
            out.push(sep);
        }
        out.push_str(&int_str[idx..idx + 3]);
        idx += 3;
    }
    out
}

fn format_scaled_number_with_precision(
    val: f64,
    orig_decimals: usize,
    precision: usize,
    trim_trailing: bool,
    group_sep: Option<char>,
) -> String {
    let factor = 10f64.powi(precision as i32);
    let rounded = (val * factor).round() / factor;
    let raw = format!("{:.prec$}", rounded, prec = precision);
    let trimmed = if (orig_decimals == 0 || trim_trailing) && raw.contains('.') {
        raw.trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        raw
    };
    let Some(sep) = group_sep else {
        return trimmed;
    };
    if let Some((int_part, frac_part)) = trimmed.split_once('.') {
        format!("{}.{}", format_with_group_sep(int_part, sep), frac_part)
    } else {
        format_with_group_sep(&trimmed, sep)
    }
}

fn scale_amount_text_with_min_precision(
    orig: &str,
    factor: f64,
    min_precision: usize,
) -> Option<String> {
    if !factor.is_finite() || factor <= 0.0 {
        return None;
    }
    let m = amount_number_regex().find(orig)?;
    let num_str = m.as_str();
    let group_sep = detect_amount_group_sep(num_str);
    let clean = strip_amount_group_seps(num_str);
    let orig_decimals = clean
        .split_once('.')
        .map(|(_, frac)| frac.len())
        .unwrap_or(0);
    let val: f64 = clean.parse().ok()?;
    if !val.is_finite() || val == 0.0 {
        return None;
    }
    let scaled = val * factor;
    if !scaled.is_finite() || scaled <= 0.0 {
        return None;
    }
    let precision = if min_precision > 0 {
        orig_decimals.max(min_precision).min(6)
    } else if orig_decimals > 0 {
        orig_decimals.min(4)
    } else {
        2
    };
    let pow = 10f64.powi(precision as i32);
    let rounded = (scaled * pow).round() / pow;
    if !rounded.is_finite() || rounded <= 0.0 {
        return None;
    }
    let formatted = format_scaled_number_with_precision(
        scaled,
        orig_decimals,
        precision,
        min_precision > orig_decimals,
        group_sep,
    );
    let mut out = String::with_capacity(orig.len() + 4);
    out.push_str(&orig[..m.start()]);
    out.push_str(&formatted);
    out.push_str(&orig[m.end()..]);
    Some(out)
}

/// Scales the Arabic numeric portion of an amount string by `factor`, preserving currency symbols,
/// comma grouping, and units. Returns `None` for non-Arabic uppercase Chinese numerals, invalid
/// factors, or values that would collapse to zero / non-finite numbers.
pub fn scale_amount_text(orig: &str, factor: f64) -> Option<String> {
    scale_amount_text_with_min_precision(orig, factor, 0)
}

fn is_leap_year(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

fn days_in_year(y: i32) -> i32 {
    if is_leap_year(y) { 366 } else { 365 }
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if is_leap_year(y) { 29 } else { 28 },
        _ => 30,
    }
}

fn day_of_year(y: i32, m: u32, d: u32) -> i32 {
    let mut doy = 0i32;
    let m_clamped = m.clamp(1, 12);
    for mm in 1..m_clamped {
        doy += days_in_month(y, mm) as i32;
    }
    doy + d.clamp(1, days_in_month(y, m_clamped)) as i32 - 1
}

fn from_day_of_year(y: i32, mut doy: i32) -> (u32, u32) {
    let diy = days_in_year(y);
    doy = doy.rem_euclid(diy);
    for mm in 1..=12u32 {
        let dim = days_in_month(y, mm) as i32;
        if doy < dim {
            return (mm, (doy + 1) as u32);
        }
        doy -= dim;
    }
    (12, 31)
}

fn doc_no_year_bracket_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"([〔\[【（\(﹝])((?:19|20)[0-9]{2})([〕\]】）\)﹞])").unwrap()
    })
}

/// Extracts `(prefix, open_bracket, year_i32, close_bracket, suffix)` from an official document number
/// such as `银监发〔2004〕51号`.
pub fn parse_doc_no_year_parts(orig: &str) -> Option<(&str, &str, i32, &str, &str)> {
    let caps = doc_no_year_bracket_regex().captures(orig)?;
    let full = caps.get(0)?;
    let open = caps.get(1)?.as_str();
    let year: i32 = caps.get(2)?.as_str().parse().ok()?;
    let close = caps.get(3)?.as_str();
    Some((&orig[..full.start()], open, year, close, &orig[full.end()..]))
}

/// Formats a DocNo placeholder preserving its original year & bracket style when `date_year=false`,
/// e.g. `银监发〔2004〕51号` -> `〔文01〕〔2004〕号` (or `〔文01〕〔2004〕`).
pub fn format_doc_no_placeholder_keep_year(
    orig: &str,
    core: &str,
    keep_suffix: bool,
) -> Option<String> {
    let (_, open, year, close, rest) = parse_doc_no_year_parts(orig)?;
    let tail_suf = if keep_suffix && rest.trim_end().ends_with('号') {
        "号"
    } else {
        ""
    };
    Some(format!("{core}{open}{year}{close}{tail_suf}"))
}

fn date_ymd_cn_numeral_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^([一二][〇零○一二三四五六七八九]{3})([ \t\u{3000}]*)年([ \t\u{3000}]*)(十[一二]?|[一二三四五六七八九正元腊])([ \t\u{3000}]*)月([ \t\u{3000}]*)(三十一?|初十|[一二]?十[一二三四五六七八九]?|廿[一二三四五六七八九]?|初?[一二三四五六七八九])([ \t\u{3000}]*)([日号])$").unwrap()
    })
}

fn date_ym_cn_numeral_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^([一二][〇零○一二三四五六七八九]{3})([ \t\u{3000}]*)年([ \t\u{3000}]*)(十[一二]?|[一二三四五六七八九正元腊])([ \t\u{3000}]*)月$").unwrap()
    })
}

fn date_year_last_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([0-9]{1,2})/([0-9]{1,2})/((?:19|20)[0-9]{2})$").unwrap())
}

fn shift_calendar_date(year: i32, month: u32, day: u32, delta_days: i32) -> (i32, u32, u32) {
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
    RE.get_or_init(|| {
        Regex::new(r"^([0-9]{4})([ \t\u{3000}]*)年([ \t\u{3000}]*)([0-9]{1,2}|元)([ \t\u{3000}]*)月([ \t\u{3000}]*)([0-9]{1,2})([ \t\u{3000}]*)([日号])$").unwrap()
    })
}

fn date_ymd_sep_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([0-9]{4})([-/.])([0-9]{1,2})([-/.])([0-9]{1,2})$").unwrap())
}

fn date_ymd_compact_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^((?:19|20)[0-9]{2})(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01])$").unwrap())
}

fn date_ym_cn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^([0-9]{4})([ \t\u{3000}]*)年([ \t\u{3000}]*)([0-9]{1,2}|元)([ \t\u{3000}]*)月$").unwrap()
    })
}

fn date_ym_sep_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([0-9]{4})([-/.])([0-9]{1,2})$").unwrap())
}

fn date_year_range_cn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^([0-9]{4})([ \t\u{3000}]*[-—–~～至到]+[ \t\u{3000}]*)([0-9]{4})([ \t\u{3000}]*)年$").unwrap()
    })
}

fn date_y_cn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([0-9]{4})([ \t\u{3000}]*)年$").unwrap())
}

fn date_y_cn_numeral_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([一二][〇零○一二三四五六七八九]{3})([ \t\u{3000}]*)年$").unwrap())
}

fn date_md_cn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^([0-9]{1,2})([ \t\u{3000}]*)月([ \t\u{3000}]*)([0-9]{1,2})([ \t\u{3000}]*)([日号])$").unwrap()
    })
}

fn corpus_cn_year_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[一二][〇零○一二三四五六七八九]{3}[ \t\u{3000}]*年").unwrap())
}

fn embedded_four_digit_year_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(19[0-9]{2}|20[0-9]{2})").unwrap())
}

fn cn_digit_to_num(c: char) -> Option<i32> {
    match c {
        '〇' | '零' | '○' => Some(0),
        '一' => Some(1),
        '二' => Some(2),
        '三' => Some(3),
        '四' => Some(4),
        '五' => Some(5),
        '六' => Some(6),
        '七' => Some(7),
        '八' => Some(8),
        '九' => Some(9),
        _ => None,
    }
}

fn parse_cn_year(s: &str) -> Option<(i32, char)> {
    let mut val = 0i32;
    let mut zero_char = '〇';
    let mut count = 0usize;
    for c in s.chars() {
        if matches!(c, '〇' | '零' | '○') {
            zero_char = c;
        }
        let d = cn_digit_to_num(c)?;
        val = val * 10 + d;
        count += 1;
    }
    if count == 4 && (1900..=2099).contains(&val) {
        Some((val, zero_char))
    } else {
        None
    }
}

fn format_cn_year(year: i32, zero_char: char) -> Option<String> {
    if !(1000..=9999).contains(&year) {
        return None;
    }
    let digits = [
        zero_char, '一', '二', '三', '四', '五', '六', '七', '八', '九',
    ];
    let mut out = String::with_capacity(12);
    for ch in format!("{year:04}").chars() {
        let idx = ch.to_digit(10)? as usize;
        out.push(digits[idx]);
    }
    Some(out)
}

fn extract_corpus_years(corpus: &str) -> HashSet<i32> {
    let mut years = HashSet::new();
    let bytes = corpus.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            let len = i - start;
            if len == 4 {
                if let Ok(y) = corpus[start..i].parse::<i32>() {
                    if (1900..=2099).contains(&y) {
                        years.insert(y);
                    }
                }
            } else if len == 8 {
                if let (Ok(y), Ok(m), Ok(d)) = (
                    corpus[start..start + 4].parse::<i32>(),
                    corpus[start + 4..start + 6].parse::<u32>(),
                    corpus[start + 6..start + 8].parse::<u32>(),
                ) {
                    if (1900..=2099).contains(&y) && (1..=12).contains(&m) && (1..=31).contains(&d) {
                        years.insert(y);
                    }
                }
            }
        } else {
            i += 1;
        }
    }
    for m in corpus_cn_year_regex().find_iter(corpus) {
        let head: String = m.as_str().chars().take(4).collect();
        if let Some((y, _)) = parse_cn_year(&head) {
            years.insert(y);
        }
    }
    years
}

fn choose_safe_year_shift(seed: u64, corpus_years: &HashSet<i32>) -> i32 {
    const PRIMARY: [i32; 7] = [-3, -4, 3, -5, 4, -2, 5];
    let rot = (seed as usize) % PRIMARY.len();
    let mut candidates = Vec::with_capacity(88);
    for i in 0..PRIMARY.len() {
        candidates.push(PRIMARY[(rot + i) % PRIMARY.len()]);
    }
    candidates.push(2);
    for mag in 6..=40 {
        candidates.push(-mag);
        candidates.push(mag);
    }

    if corpus_years.is_empty() {
        return candidates[0];
    }

    // Pass 1: disjoint from corpus years and stay inside realistic modern range 2000..=2049.
    for &delta in &candidates {
        if corpus_years
            .iter()
            .all(|&y| !corpus_years.contains(&(y + delta)) && (2000..=2049).contains(&(y + delta)))
        {
            return delta;
        }
    }
    // Pass 2: disjoint and inside 1950..=2099.
    for &delta in &candidates {
        if corpus_years
            .iter()
            .all(|&y| !corpus_years.contains(&(y + delta)) && (1950..=2099).contains(&(y + delta)))
        {
            return delta;
        }
    }
    // Pass 3: guaranteed disjoint fallback.
    for mag in 1..=200 {
        for delta in [-mag, mag] {
            if corpus_years.iter().all(|&y| !corpus_years.contains(&(y + delta))) {
                return delta;
            }
        }
    }
    -3
}

fn date_step_for_attempt(attempt: usize) -> i32 {
    if attempt == 0 {
        0
    } else {
        let mag = ((attempt + 1) / 2) as i32;
        if attempt % 2 == 1 {
            mag
        } else {
            -mag
        }
    }
}

fn shift_year_month(year: i32, month: u32, delta_months: i32) -> (i32, u32) {
    let total = year * 12 + (month.clamp(1, 12) as i32 - 1) + delta_months;
    let ny = total.div_euclid(12);
    let nm = (total.rem_euclid(12) + 1) as u32;
    (ny, nm)
}

/// Shifts `(y, m, d)` strictly along the enabled components in `opts`, returning `None` when
/// the fixed domain is exhausted (e.g., all 31 days of a fixed month are already taken).
#[allow(clippy::too_many_arguments)]
fn shift_partial_ymd(
    y: i32,
    m: u32,
    d: u32,
    opts: DateRuleOptions,
    year_shift: i32,
    month_offset: i32,
    delta_days: i32,
    extra_step: i32,
) -> Option<(i32, u32, u32)> {
    let m = m.clamp(1, 12);
    let d = d.clamp(1, days_in_month(y, m));
    match (opts.year, opts.month, opts.day) {
        (true, true, true) => {
            let base_y = y + year_shift;
            let clamped_d = d.clamp(1, days_in_month(base_y, m));
            Some(shift_calendar_date(base_y, m, clamped_d, delta_days + extra_step))
        }
        (false, true, true) => {
            let diy = days_in_year(y);
            if extra_step.abs() >= diy {
                return None;
            }
            let doy = day_of_year(y, m, d);
            let step = (delta_days % (diy - 1).max(1)) + 1;
            let new_doy = (doy + step + extra_step).rem_euclid(diy);
            if new_doy == doy {
                return None;
            }
            let (nm, nd) = from_day_of_year(y, new_doy);
            Some((y, nm, nd))
        }
        (false, false, true) => {
            let dim = days_in_month(y, m) as i32;
            if extra_step.abs() >= dim {
                return None;
            }
            let shift = (delta_days % (dim - 1).max(1)) + 1;
            let nd = ((d as i32 - 1 + shift + extra_step).rem_euclid(dim) + 1) as u32;
            if nd == d {
                return None;
            }
            Some((y, m, nd))
        }
        (true, false, false) => {
            if m == 2 && d == 29 {
                let target = y + year_shift;
                let mut cur = target;
                let dir = if extra_step < 0 { -1 } else { 1 };
                let want = extra_step.unsigned_abs() as usize;
                let mut found = 0usize;
                for _ in 0..400 {
                    if is_leap_year(cur) && cur != y && (1900..=2099).contains(&cur) {
                        if found == want {
                            return Some((cur, 2, 29));
                        }
                        found += 1;
                    }
                    cur += dir;
                }
                return None;
            }
            let ny = y + year_shift + extra_step;
            if ny == y || !(1900..=2099).contains(&ny) {
                return None;
            }
            Some((ny, m, d))
        }
        (false, true, false) | (true, true, false) => {
            let year_step = if opts.year && extra_step.abs() >= 12 {
                extra_step / 12
            } else {
                0
            };
            let ny = if opts.year {
                y + year_shift + year_step
            } else {
                y
            };
            let valid_months: Vec<u32> = (1..=12)
                .filter(|&mm| days_in_month(ny, mm) >= d)
                .collect();
            let vlen = valid_months.len() as i32;
            if vlen == 0 {
                return None;
            }
            if !opts.year && extra_step.abs() >= vlen {
                return None;
            }
            let orig_idx = valid_months.iter().position(|&mm| mm == m).unwrap_or(0) as i32;
            let base_off = if vlen > 1 {
                (month_offset % (vlen - 1)) + 1
            } else {
                0
            };
            let new_idx = (orig_idx + base_off + extra_step).rem_euclid(vlen) as usize;
            let nm = valid_months[new_idx];
            if !opts.year && nm == m {
                return None;
            }
            Some((ny, nm, d))
        }
        (true, false, true) => {
            let year_extra = extra_step / 28;
            let day_extra = extra_step % 28;
            let ny = y + year_shift + year_extra;
            if ny == y || !(1900..=2099).contains(&ny) {
                return None;
            }
            let dim = days_in_month(ny, m) as i32;
            let shift = (delta_days % (dim - 1).max(1)) + 1;
            let nd = ((d as i32 - 1 + shift + day_extra).rem_euclid(dim) + 1) as u32;
            if nd == d {
                return None;
            }
            Some((ny, m, nd))
        }
        (false, false, false) => None,
    }
}

fn shift_synthetic_date_step(
    orig: &str,
    opts: DateRuleOptions,
    year_shift: i32,
    month_offset: i32,
    delta_days: i32,
    extra_step: i32,
) -> Option<String> {
    if let Some(c) = date_ymd_cn_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        let ws1 = &c[2];
        let ws2 = &c[3];
        let is_yuan = &c[4] == "元";
        let m: u32 = if is_yuan { 1 } else { c[4].parse().ok()? };
        let ws3 = &c[5];
        let ws4 = &c[6];
        let d: u32 = c[7].parse().ok()?;
        let ws5 = &c[8];
        let suf = &c[9];
        let (ny, nm, nd) = shift_partial_ymd(
            y,
            m,
            d,
            opts,
            year_shift,
            month_offset,
            delta_days,
            extra_step,
        )?;
        let pad_m = !is_yuan && c[4].len() == 2;
        let pad_d = c[7].len() == 2;
        let m_str = if is_yuan && nm == 1 {
            "元".to_string()
        } else if pad_m {
            format!("{nm:02}")
        } else {
            nm.to_string()
        };
        return Some(format!(
            "{ny}{ws1}年{ws2}{m_str}{ws3}月{ws4}{}{ws5}{suf}",
            if pad_d { format!("{nd:02}") } else { nd.to_string() },
        ));
    }
    if let Some(c) = date_ymd_sep_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        let sep1 = &c[2];
        let m: u32 = c[3].parse().ok()?;
        let sep2 = &c[4];
        let d: u32 = c[5].parse().ok()?;
        let (ny, nm, nd) = shift_partial_ymd(
            y,
            m,
            d,
            opts,
            year_shift,
            month_offset,
            delta_days,
            extra_step,
        )?;
        let pad_m = c[3].len() == 2;
        let pad_d = c[5].len() == 2;
        return Some(format!(
            "{ny}{sep1}{}{sep2}{}",
            if pad_m { format!("{nm:02}") } else { nm.to_string() },
            if pad_d { format!("{nd:02}") } else { nd.to_string() },
        ));
    }
    if let Some(c) = date_ymd_compact_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        let m: u32 = c[2].parse().ok()?;
        let d: u32 = c[3].parse().ok()?;
        let (ny, nm, nd) = shift_partial_ymd(
            y,
            m,
            d,
            opts,
            year_shift,
            month_offset,
            delta_days,
            extra_step,
        )?;
        return Some(format!("{ny:04}{nm:02}{nd:02}"));
    }
    if let Some(c) = date_year_last_regex().captures(orig) {
        let p1: u32 = c[1].parse().ok()?;
        let p2: u32 = c[2].parse().ok()?;
        let y: i32 = c[3].parse().ok()?;
        // Heuristic: DD/MM/YYYY when p1 > 12 or standard EU order
        let (m, d, dm_order) = if p2 <= 12 {
            (p2, p1, true)
        } else {
            (p1, p2, false)
        };
        let (ny, nm, nd) = shift_partial_ymd(
            y,
            m,
            d,
            opts,
            year_shift,
            month_offset,
            delta_days,
            extra_step,
        )?;
        let pad1 = c[1].len() == 2;
        let pad2 = c[2].len() == 2;
        let (out1, out2) = if dm_order { (nd, nm) } else { (nm, nd) };
        return Some(format!(
            "{}/{}/{ny}",
            if pad1 { format!("{out1:02}") } else { out1.to_string() },
            if pad2 { format!("{out2:02}") } else { out2.to_string() },
        ));
    }
    if let Some(c) = date_ym_cn_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        let ws1 = &c[2];
        let ws2 = &c[3];
        let is_yuan = &c[4] == "元";
        let m: u32 = if is_yuan { 1 } else { c[4].parse().ok()? };
        let ws3 = &c[5];
        let (ny, nm) = match (opts.year, opts.month) {
            (true, true) => shift_year_month(y + year_shift, m, extra_step),
            (false, true) => {
                if extra_step.abs() >= 12 {
                    return None;
                }
                let nm = ((m as i32 - 1 + month_offset + extra_step).rem_euclid(12) + 1) as u32;
                if nm == m {
                    return None;
                }
                (y, nm)
            }
            (true, false) => {
                let ny = y + year_shift + extra_step;
                if ny == y {
                    return None;
                }
                (ny, m)
            }
            (false, false) => return None,
        };
        let pad_m = !is_yuan && c[4].len() == 2;
        let m_str = if is_yuan && nm == 1 {
            "元".to_string()
        } else if pad_m {
            format!("{nm:02}")
        } else {
            nm.to_string()
        };
        return Some(format!("{ny}{ws1}年{ws2}{m_str}{ws3}月"));
    }
    if let Some(c) = date_ym_sep_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        let sep = &c[2];
        let m: u32 = c[3].parse().ok()?;
        let (ny, nm) = match (opts.year, opts.month) {
            (true, true) => shift_year_month(y + year_shift, m, extra_step),
            (false, true) => {
                if extra_step.abs() >= 12 {
                    return None;
                }
                let nm = ((m as i32 - 1 + month_offset + extra_step).rem_euclid(12) + 1) as u32;
                if nm == m {
                    return None;
                }
                (y, nm)
            }
            (true, false) => {
                let ny = y + year_shift + extra_step;
                if ny == y {
                    return None;
                }
                (ny, m)
            }
            (false, false) => return None,
        };
        let pad_m = c[3].len() == 2;
        return Some(format!(
            "{ny}{sep}{}",
            if pad_m { format!("{nm:02}") } else { nm.to_string() },
        ));
    }
    if let Some(c) = date_year_range_cn_regex().captures(orig) {
        let y1: i32 = c[1].parse().ok()?;
        let mid = &c[2];
        let y2: i32 = c[3].parse().ok()?;
        let ws = &c[4];
        let ny1 = y1 + year_shift + extra_step;
        let ny2 = y2 + year_shift + extra_step;
        return Some(format!("{ny1}{mid}{ny2}{ws}年"));
    }
    if let Some(c) = date_y_cn_regex().captures(orig) {
        let y: i32 = c[1].parse().ok()?;
        let ws = &c[2];
        return Some(format!("{}{ws}年", y + year_shift + extra_step));
    }
    if let Some(c) = date_y_cn_numeral_regex().captures(orig) {
        let (y, zero_char) = parse_cn_year(&c[1])?;
        let ws = &c[2];
        let ny = y + year_shift + extra_step;
        let cn = format_cn_year(ny, zero_char)?;
        return Some(format!("{cn}{ws}年"));
    }
    if let Some(c) = date_md_cn_regex().captures(orig) {
        let m: u32 = c[1].parse().ok()?;
        let ws1 = &c[2];
        let ws2 = &c[3];
        let d: u32 = c[4].parse().ok()?;
        let ws3 = &c[5];
        let suf = &c[6];
        let ref_y = if m == 2 && d == 29 { 2024 } else { 2023 };
        let (_, nm, nd) = shift_partial_ymd(
            ref_y,
            m,
            d,
            DateRuleOptions {
                year: false,
                month: opts.month,
                day: opts.day,
            },
            0,
            month_offset,
            delta_days,
            extra_step,
        )?;
        let pad_m = c[1].len() == 2;
        let pad_d = c[4].len() == 2;
        return Some(format!(
            "{}{ws1}月{ws2}{}{ws3}{suf}",
            if pad_m { format!("{nm:02}") } else { nm.to_string() },
            if pad_d { format!("{nd:02}") } else { nd.to_string() },
        ));
    }
    // Generic complex date formats that contain embedded 4-digit years (e.g. `2025年3月至5月`,
    // `2024.01-2025.06`, `Dec 14, 2026`): only shift embedded years when `opts.year` is enabled.
    if opts.year && embedded_four_digit_year_regex().is_match(orig) {
        let shifted = embedded_four_digit_year_regex()
            .replace_all(orig, |caps: &regex::Captures| {
                let y = caps[1].parse::<i32>().unwrap_or(2020);
                format!("{}", y + year_shift + extra_step)
            })
            .into_owned();
        if shifted != orig {
            return Some(shifted);
        }
    }
    None
}

/// Renders a partial-component placeholder for a standard date expression (when not all 3
/// components are enabled and not the sandwich `Y✓M✗D✓` case).
pub fn format_partial_date_placeholder<F>(
    orig: &str,
    opts: DateRuleOptions,
    keep_suffix: bool,
    mut make_core: F,
) -> Option<String>
where
    F: FnMut(&str) -> String,
{
    if let Some(c) = date_ymd_cn_regex().captures(orig) {
        let (y, ws1, ws2, m, ws3, ws4, d, ws5, suf) =
            (&c[1], &c[2], &c[3], &c[4], &c[5], &c[6], &c[7], &c[8], &c[9]);
        return match (opts.year, opts.month, opts.day) {
            (false, true, true) => {
                let core = make_core("日");
                let tail = if keep_suffix { suf } else { "" };
                Some(format!("{y}{ws1}年{ws2}{core}{tail}"))
            }
            (false, false, true) => {
                let core = make_core("日");
                let tail = if keep_suffix { suf } else { "" };
                Some(format!("{y}{ws1}年{ws2}{m}{ws3}月{ws4}{core}{tail}"))
            }
            (true, false, false) => {
                let core = make_core("年");
                let unit = if keep_suffix { "年" } else { "" };
                Some(format!("{core}{unit}{ws2}{m}{ws3}月{ws4}{d}{ws5}{suf}"))
            }
            (true, true, false) => {
                let core = make_core("日");
                let unit = if keep_suffix { "月" } else { "" };
                Some(format!("{core}{unit}{ws4}{d}{ws5}{suf}"))
            }
            (false, true, false) => {
                let core = make_core("月");
                let unit = if keep_suffix { "月" } else { "" };
                Some(format!("{y}{ws1}年{ws2}{core}{unit}{ws4}{d}{ws5}{suf}"))
            }
            _ => None,
        };
    }
    if let Some(c) = date_ymd_cn_numeral_regex().captures(orig) {
        let (y, ws1, ws2, m, ws3, ws4, d, ws5, suf) =
            (&c[1], &c[2], &c[3], &c[4], &c[5], &c[6], &c[7], &c[8], &c[9]);
        return match (opts.year, opts.month, opts.day) {
            (false, true, true) => {
                let core = make_core("日");
                let tail = if keep_suffix { suf } else { "" };
                Some(format!("{y}{ws1}年{ws2}{core}{tail}"))
            }
            (false, false, true) => {
                let core = make_core("日");
                let tail = if keep_suffix { suf } else { "" };
                Some(format!("{y}{ws1}年{ws2}{m}{ws3}月{ws4}{core}{tail}"))
            }
            (true, false, false) => {
                let core = make_core("年");
                let unit = if keep_suffix { "年" } else { "" };
                Some(format!("{core}{unit}{ws2}{m}{ws3}月{ws4}{d}{ws5}{suf}"))
            }
            (true, true, false) => {
                let core = make_core("日");
                let unit = if keep_suffix { "月" } else { "" };
                Some(format!("{core}{unit}{ws4}{d}{ws5}{suf}"))
            }
            (false, true, false) => {
                let core = make_core("月");
                let unit = if keep_suffix { "月" } else { "" };
                Some(format!("{y}{ws1}年{ws2}{core}{unit}{ws4}{d}{ws5}{suf}"))
            }
            _ => None,
        };
    }
    if let Some(c) = date_ymd_sep_regex().captures(orig) {
        let (y, sep1, m, sep2, d) = (&c[1], &c[2], &c[3], &c[4], &c[5]);
        return match (opts.year, opts.month, opts.day) {
            (false, true, true) => Some(format!("{y}{sep1}{}", make_core("日"))),
            (false, false, true) => Some(format!("{y}{sep1}{m}{sep2}{}", make_core("日"))),
            (true, false, false) => Some(format!("{}{sep1}{m}{sep2}{d}", make_core("年"))),
            (true, true, false) => Some(format!("{}{sep2}{d}", make_core("日"))),
            (false, true, false) => Some(format!("{y}{sep1}{}{sep2}{d}", make_core("月"))),
            _ => None,
        };
    }
    if let Some(c) = date_ymd_compact_regex().captures(orig) {
        let (y, m, d) = (&c[1], &c[2], &c[3]);
        return match (opts.year, opts.month, opts.day) {
            (false, true, true) => Some(format!("{y}{}", make_core("日"))),
            (false, false, true) => Some(format!("{y}{m}{}", make_core("日"))),
            (true, false, false) => Some(format!("{}{m}{d}", make_core("年"))),
            (true, true, false) => Some(format!("{}{d}", make_core("日"))),
            (false, true, false) => Some(format!("{y}{}{d}", make_core("月"))),
            _ => None,
        };
    }
    if let Some(c) = date_year_last_regex().captures(orig) {
        let (p1, p2, y) = (&c[1], &c[2], &c[3]);
        return match (opts.year, opts.month, opts.day) {
            (false, true, true) => Some(format!("{}/{y}", make_core("日"))),
            (false, false, true) => Some(format!("{}/{p2}/{y}", make_core("日"))),
            (true, false, false) => Some(format!("{p1}/{p2}/{}", make_core("年"))),
            (true, true, false) => Some(format!("{p1}/{}", make_core("日"))),
            (false, true, false) => Some(format!("{p1}/{}/{y}", make_core("月"))),
            _ => None,
        };
    }
    if let Some(c) = date_ym_cn_regex().captures(orig) {
        let (y, ws1, ws2, m, ws3) = (&c[1], &c[2], &c[3], &c[4], &c[5]);
        return match (opts.year, opts.month) {
            (false, true) => {
                let core = make_core("月");
                let unit = if keep_suffix { "月" } else { "" };
                Some(format!("{y}{ws1}年{ws2}{core}{unit}"))
            }
            (true, false) => {
                let core = make_core("年");
                let unit = if keep_suffix { "年" } else { "" };
                Some(format!("{core}{unit}{ws2}{m}{ws3}月"))
            }
            _ => None,
        };
    }
    if let Some(c) = date_ym_cn_numeral_regex().captures(orig) {
        let (y, ws1, ws2, m, ws3) = (&c[1], &c[2], &c[3], &c[4], &c[5]);
        return match (opts.year, opts.month) {
            (false, true) => {
                let core = make_core("月");
                let unit = if keep_suffix { "月" } else { "" };
                Some(format!("{y}{ws1}年{ws2}{core}{unit}"))
            }
            (true, false) => {
                let core = make_core("年");
                let unit = if keep_suffix { "年" } else { "" };
                Some(format!("{core}{unit}{ws2}{m}{ws3}月"))
            }
            _ => None,
        };
    }
    if let Some(c) = date_ym_sep_regex().captures(orig) {
        let (y, sep, m) = (&c[1], &c[2], &c[3]);
        return match (opts.year, opts.month) {
            (false, true) => Some(format!("{y}{sep}{}", make_core("月"))),
            (true, false) => Some(format!("{}{sep}{m}", make_core("年"))),
            _ => None,
        };
    }
    if let Some(c) = date_md_cn_regex().captures(orig) {
        let (m, ws1, ws2, d, ws3, suf) = (&c[1], &c[2], &c[3], &c[4], &c[5], &c[6]);
        return match (opts.month, opts.day) {
            (false, true) => {
                let core = make_core("日");
                let tail = if keep_suffix { suf } else { "" };
                Some(format!("{m}{ws1}月{ws2}{core}{tail}"))
            }
            (true, false) => {
                let core = make_core("月");
                let unit = if keep_suffix { "月" } else { "" };
                Some(format!("{core}{unit}{ws2}{d}{ws3}{suf}"))
            }
            _ => None,
        };
    }
    None
}

fn is_han(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

fn extract_specialty_hospital_suffix(trimmed: &str) -> Option<&str> {
    let before_hosp = trimmed.strip_suffix("医院")?;
    let chars: Vec<(usize, char)> = before_hosp.char_indices().collect();
    let len = chars.len();
    if let Some(&(last_idx, last_ch)) = chars.last() {
        if last_ch == '病' {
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

fn detect_org_suffix<'a>(orig: &'a str) -> Option<(&'a str, OrgSuffixKind)> {
    let trimmed = orig.trim();
    for &(suf, kind) in SYNTHETIC_ORG_SUFFIXES {
        if let Some(stem) = trimmed.strip_suffix(suf) {
            if suf.chars().count() == 1 && stem.chars().count() < 2 {
                continue;
            }
            if suf == "医院" {
                if let Some(spec) = extract_specialty_hospital_suffix(trimmed) {
                    return Some((spec, OrgSuffixKind::Public));
                }
            }
            return Some((suf, kind));
        }
    }
    None
}

fn detect_region_suffix(orig: &str) -> Option<&'static str> {
    let trimmed = orig.trim();
    for &suf in REGION_SUFFIXES {
        if let Some(stem) = trimmed.strip_suffix(suf) {
            if stem.chars().count() >= 1 {
                return Some(suf);
            }
        }
    }
    None
}

fn detect_address_suffix(orig: &str) -> Option<&'static str> {
    let trimmed = orig.trim();
    for &suf in SYNTHETIC_ADDRESS_SUFFIXES {
        if let Some(stem) = trimmed.strip_suffix(suf) {
            if stem.chars().count() >= 2 {
                return Some(suf);
            }
        }
    }
    None
}

fn has_road_house_prefix(orig: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?:路|街|大道|巷|弄|胡同)[0-9]{1,5}(?:-[0-9]{1,4})?(?:号院|号|弄)").unwrap()
    })
    .is_match(orig)
}

const GRASSROOTS_STRUCTURAL_SUFFIXES: &[&str] = &[
    "村民委员会办公室",
    "居民委员会办公室",
    "村委会办公室",
    "居委会办公室",
    "村党支部办公室",
    "村党总支办公室",
    "村卫生室办公室",
    "村民委员会",
    "居民委员会",
    "村委会",
    "居委会",
    "村党支部",
    "村党总支",
    "村卫生室",
];

fn leading_region_seg_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^([\u{4e00}-\u{9fa5}]{2,8}?)(高新技术产业开发区|经济技术开发区|特别行政区|深度合作区|街道办事处|自治区|自治州|自治县|自治旗|高新区|经开区|示范区|保税区|自贸区|新片区|开发区|民族乡|民族镇|新区|特区|林区|地区|街道|苏木|省|市|州|盟|县|区|旗|镇|乡)",
        )
        .unwrap()
    })
}

fn suffix_admin_level_hint(suf: &str) -> u8 {
    match suf {
        "省" | "自治区" | "特别行政区" => 1,
        "自治州" | "州" | "盟" | "地区" => 2,
        "市" => 2,
        "自治县" | "自治旗" | "高新技术产业开发区" | "经济技术开发区" | "深度合作区"
        | "高新区" | "经开区" | "示范区" | "保税区" | "自贸区" | "新片区" | "开发区"
        | "新区" | "特区" | "林区" | "县" | "区" | "旗" => 3,
        "街道办事处" | "民族乡" | "民族镇" | "街道" | "镇" | "乡" | "苏木" => 4,
        _ => 5,
    }
}

/// Extracts the maximal leading administrative region chain from `s` leaving a non-empty tail.
/// Uses `find_region_spans` first (authoritative table + rules), then falls back to sequential
/// administrative-suffix matching for synthetic/dictionary regions (e.g. `清澜省明湖市青松区...`),
/// strictly guarding residential/building suffixes like `小区`/`园区`/`社区`.
fn extract_leading_region_atoms(s: &str) -> Option<(Vec<RegionAtom<'_>>, &str)> {
    static EMPTY_WL: OnceLock<HashSet<String>> = OnceLock::new();
    let empty_wl = EMPTY_WL.get_or_init(HashSet::new);

    let mut reg_spans = find_region_spans(
        s,
        RegionRuleOptions {
            admin: true,
            town: true,
            merge_adjacent: true,
        },
        empty_wl,
    );
    reg_spans.retain(|sp| sp.start == 0 && sp.end < s.len());
    reg_spans.sort_by(|a, b| b.end.cmp(&a.end));
    for sp in reg_spans {
        if let Some(atoms) = split_region_atoms(&s[..sp.end]) {
            return Some((atoms, &s[sp.end..]));
        }
    }

    // Sequential fallback for dictionary / fictional region chains (e.g. `清澜省明湖市青松区...`).
    let mut atoms: Vec<RegionAtom<'_>> = Vec::new();
    let mut cursor = 0usize;
    let mut last_level = 0u8;
    while cursor < s.len() {
        let rest = &s[cursor..];
        let Some(caps) = leading_region_seg_re().captures(rest) else {
            break;
        };
        let full_m = caps.get(0).unwrap();
        let stem = caps.get(1).unwrap().as_str();
        let suf = caps.get(2).unwrap().as_str();
        let full = full_m.as_str();
        if cursor + full.len() >= s.len() {
            break;
        }
        // Never treat residential/building tails (`小区`/`园区`/`社区`/`片区`/`院区`) as districts.
        if suf == "区"
            && (stem.ends_with('小')
                || stem.ends_with('社')
                || stem.ends_with('园')
                || stem.ends_with('片')
                || stem.ends_with('院'))
        {
            break;
        }
        let lvl = suffix_admin_level_hint(suf);
        if lvl <= last_level {
            break;
        }
        atoms.push(RegionAtom {
            full,
            stem,
            suffix: suf,
            level: lvl,
        });
        last_level = lvl;
        cursor += full.len();
    }
    if atoms.is_empty() {
        None
    } else {
        Some((atoms, &s[cursor..]))
    }
}

struct DecomposedGrassrootsOrg<'a> {
    region_atoms: Vec<RegionAtom<'a>>,
    local_name: &'a str,
    suffix: &'static str,
}

/// Decomposes grassroots village / residential committee orgs:
/// `[LeadingRegionChain] + <LocalVillageOrCompound> + <GrassrootsSuffix>`
/// e.g. `永仁县永定镇电子村委会` -> `[永仁县, 永定镇] + 电子 + 村委会`;
/// `龙和小区居委会` -> `[] + 龙和小区 + 居委会`.
fn decompose_grassroots_org(orig: &str) -> Option<DecomposedGrassrootsOrg<'_>> {
    let trimmed = orig.trim();
    let (before_suf, suffix) = GRASSROOTS_STRUCTURAL_SUFFIXES
        .iter()
        .find_map(|&suf| trimmed.strip_suffix(suf).map(|rest| (rest, suf)))?;
    if before_suf.is_empty() {
        return None;
    }
    if let Some((atoms, local_name)) = extract_leading_region_atoms(before_suf) {
        if !local_name.is_empty() {
            return Some(DecomposedGrassrootsOrg {
                region_atoms: atoms,
                local_name,
                suffix,
            });
        }
    }
    // Also decompose compound-anchored grassroots orgs without leading admin prefix (e.g. `龙和小区居委会`).
    if detect_address_suffix(before_suf).is_some() {
        return Some(DecomposedGrassrootsOrg {
            region_atoms: Vec::new(),
            local_name: before_suf,
            suffix,
        });
    }
    None
}

struct RoadPart<'a> {
    road_full: &'a str,
    road_suffix: &'a str,
    house_num: &'a str,
    branch_num: Option<&'a str>,
    house_suffix: &'a str,
    sub_num: Option<&'a str>,
}

struct CompoundPart<'a> {
    full: &'a str,
    suffix: &'static str,
}

struct UnitSegment<'a> {
    leading_space: &'a str,
    code: &'a str,
    branch_code: Option<&'a str>,
    unit_suffix: &'a str,
}

struct DecomposedAddress<'a> {
    region_atoms: Vec<RegionAtom<'a>>,
    road: Option<RoadPart<'a>>,
    compound: Option<CompoundPart<'a>>,
    units: Vec<UnitSegment<'a>>,
}

fn address_road_slot_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^([\u{4e00}-\u{9fa5}]{1,12}?)(东路|西路|南路|北路|中路|大道|大街|东街|西街|南街|北街|胡同|路|街|巷|弄)([0-9]{1,5})(?:-([0-9]{1,4}))?(号院|号|弄)(?:附([0-9]{1,4})号)?",
        )
        .unwrap()
    })
}

fn address_unit_tail_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?:[ ]?(?:[0-9]{1,5}|[A-Za-z][0-9A-Za-z]?)(?:-[0-9A-Za-z]{1,4})?(?:期|区|号院|号楼|栋|幢|座|单元|层|楼|F|f|室|号)){1,6}$",
        )
        .unwrap()
    })
}

fn address_unit_seg_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"([ ]?)([0-9]{1,5}|[A-Za-z][0-9A-Za-z]?)(?:-([0-9A-Za-z]{1,4}))?(期|区|号院|号楼|栋|幢|座|单元|层|楼|F|f|室|号)",
        )
        .unwrap()
    })
}

fn decompose_address(orig: &str) -> Option<DecomposedAddress<'_>> {
    let trimmed = orig.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Slot 1: Leading descending administrative region chain
    let (region_atoms, after_region) = match extract_leading_region_atoms(trimmed) {
        Some((atoms, rest)) => (atoms, rest),
        None => (Vec::new(), trimmed),
    };

    // Slot 2: Road name + road type suffix + house number
    let (road, after_road) = if let Some(caps) = address_road_slot_re().captures(after_region) {
        let full_m = caps.get(0).unwrap();
        let stem_m = caps.get(1).unwrap();
        let suf_m = caps.get(2).unwrap();
        let road_full = &after_region[stem_m.start()..suf_m.end()];
        (
            Some(RoadPart {
                road_full,
                road_suffix: suf_m.as_str(),
                house_num: caps.get(3).unwrap().as_str(),
                branch_num: caps.get(4).map(|m| m.as_str()),
                house_suffix: caps.get(5).unwrap().as_str(),
                sub_num: caps.get(6).map(|m| m.as_str()),
            }),
            &after_region[full_m.end()..],
        )
    } else {
        (None, after_region)
    };

    // Slot 4: Trailing building / phase / block / unit / floor / room sequence
    let (compound_slice, units) = if let Some(m) = address_unit_tail_re().find(after_road) {
        let tail = m.as_str();
        let segs: Vec<UnitSegment<'_>> = address_unit_seg_re()
            .captures_iter(tail)
            .map(|c| UnitSegment {
                leading_space: c.get(1).unwrap().as_str(),
                code: c.get(2).unwrap().as_str(),
                branch_code: c.get(3).map(|b| b.as_str()),
                unit_suffix: c.get(4).unwrap().as_str(),
            })
            .collect();
        (&after_road[..m.start()], segs)
    } else {
        (after_road, Vec::new())
    };

    // Slot 3: Named residential/building compound
    let compound = if compound_slice.is_empty() {
        None
    } else if let Some(suf) = detect_address_suffix(compound_slice) {
        Some(CompoundPart {
            full: compound_slice,
            suffix: suf,
        })
    } else {
        // Unrecognized non-empty middle text: abort structured parse so we never leak original Han chars.
        return None;
    };

    if region_atoms.is_empty() && road.is_none() && compound.is_none() && units.is_empty() {
        return None;
    }
    Some(DecomposedAddress {
        region_atoms,
        road,
        compound,
        units,
    })
}

fn fnv1a_hash(seed: u64, orig: &str, salt: &str) -> u32 {
    let mut h: u32 = 2166136261u32 ^ (seed as u32);
    for b in orig.as_bytes().iter().chain([0xffu8].iter()).chain(salt.as_bytes().iter()) {
        h ^= *b as u32;
        h = h.wrapping_mul(16777619);
    }
    h
}

fn fake_digits_preserving_scale(seed: u64, orig: &str, salt: &str) -> String {
    let orig_val: u64 = orig.parse().unwrap_or(0);
    let h = fnv1a_hash(seed, orig, salt) as u64;
    let digits = orig.len();

    let pick_in_range = |lo: u64, hi: u64| -> u64 {
        let span = hi - lo + 1;
        let mut cand = lo + (h % span);
        if cand == orig_val {
            cand = lo + ((cand - lo + 1) % span);
        }
        cand
    };

    if salt == "室" && digits == 3 {
        let floor = 1 + (h % 9);
        let room = 1 + ((h / 9) % 8);
        let mut cand = floor * 100 + room;
        if cand == orig_val {
            cand = ((floor % 9) + 1) * 100 + ((room % 8) + 1);
        }
        return cand.to_string();
    }
    if salt == "室" && digits >= 4 {
        let floor = 10 + (h % 18);
        let room = 1 + ((h / 18) % 8);
        let mut cand = floor * 100 + room;
        if cand == orig_val {
            cand = (10 + ((floor - 10 + 1) % 18)) * 100 + ((room % 8) + 1);
        }
        return cand.to_string();
    }
    if matches!(salt, "单元" | "期") {
        return pick_in_range(1, 4).to_string();
    }
    match digits {
        0..=1 => pick_in_range(1, 9).to_string(),
        2 => pick_in_range(12, 96).to_string(),
        3 => pick_in_range(102, 898).to_string(),
        4 => pick_in_range(1002, 8998).to_string(),
        _ => pick_in_range(10002, 89998).to_string(),
    }
}

fn fake_unit_code(seed: u64, code: &str, unit_kind: &str) -> String {
    if code.chars().all(|c| c.is_ascii_digit()) {
        return fake_digits_preserving_scale(seed, code, unit_kind);
    }
    let mut chars = code.chars();
    let Some(first) = chars.next() else {
        return "B".to_string();
    };
    let h = fnv1a_hash(seed, code, unit_kind) as usize;
    let shifted_first = if first.is_ascii_alphabetic() {
        let is_lower = first.is_ascii_lowercase();
        let base_letter = if is_lower { b'a' } else { b'A' };
        let orig_idx = (first.to_ascii_uppercase() as u8).saturating_sub(b'A') as usize;
        let mut cand_idx = h % 6; // A..F
        if cand_idx == orig_idx {
            cand_idx = (cand_idx + 1) % 6;
        }
        (base_letter + cand_idx as u8) as char
    } else {
        first
    };
    let rest: String = chars.collect();
    if rest.is_empty() {
        shifted_first.to_string()
    } else if rest.chars().all(|c| c.is_ascii_digit()) {
        format!("{shifted_first}{}", fake_digits_preserving_scale(seed, &rest, unit_kind))
    } else {
        format!("{shifted_first}{}", 1 + (h % 8))
    }
}

fn extract_person_title(orig: &str) -> Option<(&str, &'static str)> {
    let trimmed = orig.trim();
    if trimmed.is_ascii() {
        return None;
    }
    for &title in PERSON_TITLES {
        if let Some(stem) = trimmed.strip_suffix(title) {
            let stem_len = stem.chars().count();
            if stem_len >= 1 && stem.chars().all(is_han) {
                if title.chars().count() == 1 && stem_len > 2 {
                    continue;
                }
                return Some((stem, title));
            }
        }
    }
    None
}

fn trailing_ordinal_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"第[一二三四五六七八九十\d]{1,3}$").unwrap())
}

fn leading_ordinal_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^第[一二三四五六七八九十\d]{1,3}").unwrap())
}

struct DecomposedPublicOrg<'a> {
    prefix: &'a str,
    atoms: Vec<RegionAtom<'a>>,
    suffix: &'a str,
}

/// Decomposes a public institution name into `[statutory_prefix] + <descending region atoms> + <body_and_dept>`.
/// Primarily delegates to `public_org::parse_public_org_parts` (Single Source of Truth with recognition),
/// stripping optional hospital/branch ordinals (e.g. `楚雄州第二人民医院` -> `楚雄州` + `人民医院`)
/// so ordinals are never leaked while preserving regional consistency.
fn decompose_public_org(orig: &str) -> Option<DecomposedPublicOrg<'_>> {
    let trimmed = orig.trim();
    if let Some(parts) = parse_public_org_parts(trimmed) {
        let mut suffix = parts.body_and_dept;
        if let Some(m) = leading_ordinal_re().find(suffix) {
            let after_ord = &suffix[m.end()..];
            if !after_ord.is_empty() {
                suffix = after_ord;
            }
        }
        return Some(DecomposedPublicOrg {
            prefix: parts.prefix,
            atoms: parts.atoms,
            suffix,
        });
    }
    let mut prefix: &'static str = "";
    let mut body = trimmed;
    for &p in SYNTHETIC_ORG_PREFIXES {
        if let Some(rest) = trimmed.strip_prefix(p) {
            if !rest.is_empty() {
                prefix = p;
                body = rest;
                break;
            }
        }
    }
    let (suffix, kind) = detect_org_suffix(body)?;
    if kind != OrgSuffixKind::Public {
        return None;
    }
    let raw_stem = body.strip_suffix(suffix)?;
    if raw_stem.is_empty() {
        return None;
    }
    if let Some(atoms) = split_region_atoms(raw_stem) {
        return Some(DecomposedPublicOrg {
            prefix,
            atoms,
            suffix,
        });
    }
    // Strip trailing ordinal (e.g. `楚雄州第二` before `人民医院`) without ever leaking it.
    if let Some(m) = trailing_ordinal_re().find(raw_stem) {
        let before_ord = &raw_stem[..m.start()];
        if let Some(atoms) = split_region_atoms(before_ord) {
            return Some(DecomposedPublicOrg {
                prefix,
                atoms,
                suffix,
            });
        }
    }
    None
}

pub struct SyntheticGenerator {
    seed: u64,
    date_opts: DateRuleOptions,
    date_year_shift: i32,
    date_month_offset: i32,
    date_offset_days: i32,
    counters: HashMap<EntityCategory, usize>,
    public_org_counter: usize,
    neutral_corp_counter: usize,
    address_compound_counter: usize,
    road_counter: usize,
    region_combo_cursor: usize,
    neutral_corp_combo_cursor: usize,
    public_org_combo_cursor: usize,
    road_combo_cursor: usize,
    address_combo_cursor: usize,
    person_combo_cursor: usize,
    group_org_base: HashMap<usize, String>,
    group_person_base: HashMap<usize, String>,
    corporate_brand_bases: HashMap<String, String>,
    region_atom_bases: HashMap<String, String>,
    road_bases: HashMap<String, String>,
    address_compound_bases: HashMap<String, String>,
    grassroots_bases: HashMap<String, String>,
    used_org_bases: HashSet<String>,
    used_neutral_corp_brands: HashSet<String>,
    used_public_org_bases: HashSet<String>,
    used_region_bases: HashSet<String>,
    used_road_bases: HashSet<String>,
    used_address_bases: HashSet<String>,
    used_tokens: HashSet<String>,
    corpus_haystack: String,
}

impl SyntheticGenerator {
    pub fn new(seed: u64, corpus_haystack: String) -> Self {
        Self::new_with_date_opts(seed, corpus_haystack, DateRuleOptions::default())
    }

    pub fn new_with_date_opts(
        seed: u64,
        corpus_haystack: String,
        date_opts: DateRuleOptions,
    ) -> Self {
        let corpus_years = extract_corpus_years(&corpus_haystack);
        let date_year_shift = choose_safe_year_shift(seed, &corpus_years);
        let date_month_offset = 3 + ((seed % 7) as i32); // 3..=9 months (non-zero mod 12)
        let date_offset_days = 11 + ((seed % 17) as i32); // 11..=27 days, preserving chronological order
        Self {
            seed,
            date_opts,
            date_year_shift,
            date_month_offset,
            date_offset_days,
            counters: HashMap::new(),
            public_org_counter: 0,
            neutral_corp_counter: 0,
            address_compound_counter: 0,
            road_counter: 0,
            region_combo_cursor: 0,
            neutral_corp_combo_cursor: 0,
            public_org_combo_cursor: 0,
            road_combo_cursor: 0,
            address_combo_cursor: 0,
            person_combo_cursor: 0,
            group_org_base: HashMap::new(),
            group_person_base: HashMap::new(),
            corporate_brand_bases: HashMap::new(),
            region_atom_bases: HashMap::new(),
            road_bases: HashMap::new(),
            address_compound_bases: HashMap::new(),
            grassroots_bases: HashMap::new(),
            used_org_bases: HashSet::new(),
            used_neutral_corp_brands: HashSet::new(),
            used_public_org_bases: HashSet::new(),
            used_region_bases: HashSet::new(),
            used_road_bases: HashSet::new(),
            used_address_bases: HashSet::new(),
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

    fn is_safe_amount_candidate(&self, orig: &str, candidate: &str) -> bool {
        !candidate.is_empty()
            && candidate != orig
            && !self.used_tokens.contains(candidate)
            && !has_standalone_token_in_corpus(&self.corpus_haystack, candidate)
    }

    /// Generates a collision-free numeric synthetic amount without ever appending `-2` suffixes.
    /// Uses boundary-aligned corpus collision checking (matching `restore::has_clean_token_boundary`)
    /// so embedded substrings in phone/ID numbers do not reject valid scaled amounts, while
    /// standalone corpus numbers and rounding duplicates are cleanly avoided via factor rotation
    /// or minimal numeric perturbation.
    pub fn next_synthetic_amount(&mut self, orig: &str, preferred_factor: Option<f64>) -> String {
        if let Some(m) = amount_number_regex().find(orig) {
            let num_str = m.as_str();
            let group_sep = detect_amount_group_sep(num_str);
            let clean = strip_amount_group_seps(num_str);
            let orig_decimals = clean
                .split_once('.')
                .map(|(_, frac)| frac.len())
                .unwrap_or(0);
            let parsed_val = clean.parse::<f64>().ok().filter(|v| v.is_finite() && *v > 0.0);

            let try_factor = |gen: &Self, factor: f64| -> Option<String> {
                if let Some(cand) = scale_amount_text(orig, factor) {
                    if gen.is_safe_amount_candidate(orig, &cand) {
                        return Some(cand);
                    }
                }
                if let Some(cand) = scale_amount_text_with_min_precision(orig, factor, 4) {
                    if gen.is_safe_amount_candidate(orig, &cand) {
                        return Some(cand);
                    }
                }
                None
            };

            let try_perturbation = |gen: &Self, base_val: f64| -> Option<String> {
                let prec = orig_decimals.clamp(2, 4);
                let step = 10f64.powi(-(prec as i32));
                for attempt in 1..=2000i32 {
                    let mag = (attempt + 1) / 2;
                    let signed = if attempt % 2 == 1 { mag } else { -mag };
                    let cand_val = base_val + (signed as f64) * step;
                    if !cand_val.is_finite() || cand_val <= 0.0 {
                        continue;
                    }
                    let formatted = format_scaled_number_with_precision(
                        cand_val,
                        prec,
                        prec,
                        false,
                        group_sep,
                    );
                    let mut out = String::with_capacity(orig.len() + 6);
                    out.push_str(&orig[..m.start()]);
                    out.push_str(&formatted);
                    out.push_str(&orig[m.end()..]);
                    if gen.is_safe_amount_candidate(orig, &out) {
                        return Some(out);
                    }
                }
                None
            };

            // 1. Preferred / batch factor first (preserves proportional scaling whenever possible).
            if let Some(pf) = preferred_factor {
                if let Some(tok) = try_factor(self, pf) {
                    self.used_tokens.insert(tok.clone());
                    return tok;
                }
                // Under an explicit proportional factor, prefer minimal numeric perturbation
                // around `val * pf` so ratios stay closely aligned even on a real standalone hit.
                if let Some(val) = parsed_val {
                    if let Some(tok) = try_perturbation(self, val * pf) {
                        self.used_tokens.insert(tok.clone());
                        return tok;
                    }
                }
            }

            // 2. Deterministic factor rotation across SAFE + EXTENDED pools.
            let start = (self.seed as usize) % SAFE_SCALE_FACTORS.len();
            for i in 0..SAFE_SCALE_FACTORS.len() {
                let f = SAFE_SCALE_FACTORS[(start + i) % SAFE_SCALE_FACTORS.len()];
                if let Some(tok) = try_factor(self, f) {
                    self.used_tokens.insert(tok.clone());
                    return tok;
                }
            }
            for &f in EXTENDED_SCALE_FACTORS {
                if let Some(tok) = try_factor(self, f) {
                    self.used_tokens.insert(tok.clone());
                    return tok;
                }
            }

            // 3. Guaranteed numeric perturbation fallback (never emits `-2`).
            if let Some(val) = parsed_val {
                let base_factor = preferred_factor.unwrap_or_else(|| choose_scale_factor(self.seed));
                if let Some(tok) = try_perturbation(self, val * base_factor) {
                    self.used_tokens.insert(tok.clone());
                    return tok;
                }
            }
        }

        // Non-Arabic amount (e.g. Chinese uppercase numerals) or zero value.
        for _ in 0..2000usize {
            let n = self.next_counter(EntityCategory::Amount);
            let cand = format!("示例金额{:02}", n);
            if self.is_safe_candidate(&cand) {
                self.used_tokens.insert(cand.clone());
                return cand;
            }
        }
        let n = self.next_counter(EntityCategory::Amount);
        let fallback = format!("示例金额{:02}", n);
        self.used_tokens.insert(fallback.clone());
        fallback
    }

    /// Takes the next number when one is already in the text or would pass as a real one. A "-2"
    /// suffix, as used for names, would no longer look like a number.
    fn next_fake_number(&mut self, orig: &str, category: EntityCategory) -> String {
        loop {
            let n = self.next_counter(category);
            let number = nth_fake_number(category, orig, n).unwrap_or_default();
            if number.is_empty() || (self.is_safe_candidate(&number) && !passes_a_checksum(&number)) {
                return number;
            }
        }
    }

    /// Generates a safe, natural calendar date replacement without ever appending `-2` suffixes.
    fn next_synthetic_date(&mut self, orig: &str) -> String {
        for attempt in 0..1000usize {
            let step = date_step_for_attempt(attempt);
            if let Some(cand) = shift_synthetic_date_step(
                orig,
                self.date_opts,
                self.date_year_shift,
                self.date_month_offset,
                self.date_offset_days,
                step,
            ) {
                if self.is_safe_candidate(&cand) {
                    return cand;
                }
            }
        }
        // If a fixed-year / fixed-month domain is completely saturated (e.g. all 12 months of 2025
        // already appear in the corpus), fall back to a skeleton-preserving placeholder so the
        // kept year/month is never violated and restoration stays 100% lossless.
        if !self.date_opts.all() {
            for _ in 0..2000usize {
                let n = self.next_counter(EntityCategory::Date);
                if let Some(cand) = format_partial_date_placeholder(
                    orig,
                    self.date_opts,
                    true,
                    |code| format!("〔{code}{n:02}〕"),
                ) {
                    if self.is_safe_candidate(&cand) {
                        return cand;
                    }
                } else {
                    break;
                }
            }
        }
        // Fallback for non-standard date literals (e.g. dictionary term `厂庆日`): iterate valid
        // calendar dates shifted away from corpus years so we never emit `-2` suffixes.
        let base_year = 2020 + self.date_year_shift;
        for attempt in 0..2000usize {
            let n = self.next_counter(EntityCategory::Date) as i32;
            let (ny, nm, nd) = shift_calendar_date(base_year, 1, 1, self.date_offset_days + n + attempt as i32);
            let cand = format!("{ny}年{nm:02}月{nd:02}日");
            if self.is_safe_candidate(&cand) {
                return cand;
            }
        }
        let n = self.next_counter(EntityCategory::Date) as i32;
        let (ny, nm, nd) = shift_calendar_date(2000, 1, 1, n);
        format!("{ny}年{nm:02}月{nd:02}日")
    }

    fn pick_org_base(&mut self, group_id: Option<usize>, kind: OrgSuffixKind) -> String {
        if let Some(gid) = group_id {
            if let Some(base) = self.group_org_base.get(&gid) {
                return base.clone();
            }
        }
        let chosen = match kind {
            OrgSuffixKind::Public => {
                self.public_org_counter += 1;
                let n = self.public_org_counter;
                let start = (self.seed as usize) % PUBLIC_ORG_BASE_POOL.len();
                let mut picked = String::new();
                for attempt in 0..PUBLIC_ORG_BASE_POOL.len() {
                    let cand = PUBLIC_ORG_BASE_POOL[(start + n - 1 + attempt) % PUBLIC_ORG_BASE_POOL.len()];
                    if !self.corpus_haystack.contains(cand) && !self.used_public_org_bases.contains(cand) {
                        picked = cand.to_string();
                        break;
                    }
                }
                if picked.is_empty() {
                    let corpus = &self.corpus_haystack;
                    let used_pub = &self.used_public_org_bases;
                    let used_reg = &self.used_region_bases;
                    let used_brand = &self.used_neutral_corp_brands;
                    let used_tok = &self.used_tokens;
                    picked = next_combinatorial_name(
                        PUBLIC_ORG_PARTS,
                        self.seed,
                        &mut self.public_org_combo_cursor,
                        |c| {
                            !corpus.contains(c)
                                && !used_pub.contains(c)
                                && !used_reg.contains(c)
                                && !used_brand.contains(c)
                                && !used_tok.contains(c)
                        },
                    )
                    .unwrap_or_else(|| format!("示例机构{:02}", n));
                }
                self.used_public_org_bases.insert(picked.clone());
                picked
            }
            OrgSuffixKind::Corporate => {
                let start = (self.seed as usize) % ORG_BASE_POOL.len();
                let n = self.next_counter(EntityCategory::Org);
                let mut picked = String::new();
                for attempt in 0..ORG_BASE_POOL.len() {
                    let cand = ORG_BASE_POOL[(start + n - 1 + attempt) % ORG_BASE_POOL.len()];
                    if !self.corpus_haystack.contains(cand) && !self.used_org_bases.contains(cand) {
                        picked = cand.to_string();
                        break;
                    }
                }
                if picked.is_empty() {
                    let corpus = &self.corpus_haystack;
                    let used_org = &self.used_org_bases;
                    let used_brand = &self.used_neutral_corp_brands;
                    let used_tok = &self.used_tokens;
                    picked = next_combinatorial_name(
                        BRAND_PARTS,
                        self.seed.wrapping_add(13),
                        &mut self.neutral_corp_combo_cursor,
                        |c| {
                            !corpus.contains(c)
                                && !used_org.contains(c)
                                && !used_brand.contains(c)
                                && !used_tok.contains(c)
                        },
                    )
                    .unwrap_or_else(|| format!("示例企业{:02}", n));
                }
                self.used_org_bases.insert(picked.clone());
                picked
            }
        };
        if let Some(gid) = group_id {
            self.group_org_base.insert(gid, chosen.clone());
        }
        chosen
    }

    fn pick_neutral_corp_brand(&mut self, group_id: Option<usize>, coref_key: &str) -> String {
        if let Some(gid) = group_id {
            if let Some(base) = self.group_org_base.get(&gid) {
                return base.clone();
            }
        }
        if !coref_key.is_empty() {
            if let Some(existing) = self.corporate_brand_bases.get(coref_key) {
                let b = existing.clone();
                if let Some(gid) = group_id {
                    self.group_org_base.insert(gid, b.clone());
                }
                return b;
            }
        }
        self.neutral_corp_counter += 1;
        let n = self.neutral_corp_counter;
        let start = (self.seed as usize) % NEUTRAL_CORP_BRAND_POOL.len();
        let mut chosen = String::new();
        for attempt in 0..NEUTRAL_CORP_BRAND_POOL.len() {
            let cand = NEUTRAL_CORP_BRAND_POOL[(start + n - 1 + attempt) % NEUTRAL_CORP_BRAND_POOL.len()];
            if !self.corpus_haystack.contains(cand) && !self.used_neutral_corp_brands.contains(cand) {
                chosen = cand.to_string();
                break;
            }
        }
        if chosen.is_empty() {
            let corpus = &self.corpus_haystack;
            let used_brand = &self.used_neutral_corp_brands;
            let used_reg = &self.used_region_bases;
            let used_pub = &self.used_public_org_bases;
            let used_tok = &self.used_tokens;
            chosen = next_combinatorial_name(
                BRAND_PARTS,
                self.seed,
                &mut self.neutral_corp_combo_cursor,
                |c| {
                    !corpus.contains(c)
                        && !used_brand.contains(c)
                        && !used_reg.contains(c)
                        && !used_pub.contains(c)
                        && !used_tok.contains(c)
                },
            )
            .unwrap_or_else(|| format!("示例商{:02}", n));
        }
        self.used_neutral_corp_brands.insert(chosen.clone());
        if !coref_key.is_empty() {
            self.corporate_brand_bases
                .insert(coref_key.to_string(), chosen.clone());
        }
        if let Some(gid) = group_id {
            self.group_org_base.insert(gid, chosen.clone());
        }
        chosen
    }

    fn pick_region_base(&mut self) -> String {
        let start = (self.seed as usize) % REGION_BASE_POOL.len();
        let n = self.next_counter(EntityCategory::Region);
        let mut chosen = String::new();
        for attempt in 0..REGION_BASE_POOL.len() {
            let cand = REGION_BASE_POOL[(start + n - 1 + attempt) % REGION_BASE_POOL.len()];
            if !self.corpus_haystack.contains(cand) && !self.used_region_bases.contains(cand) {
                chosen = cand.to_string();
                break;
            }
        }
        if chosen.is_empty() {
            let corpus = &self.corpus_haystack;
            let used_reg = &self.used_region_bases;
            let used_pub = &self.used_public_org_bases;
            let used_brand = &self.used_neutral_corp_brands;
            let used_tok = &self.used_tokens;
            chosen = next_combinatorial_name(
                PLACE_PARTS,
                self.seed,
                &mut self.region_combo_cursor,
                |c| {
                    !corpus.contains(c)
                        && !used_reg.contains(c)
                        && !used_pub.contains(c)
                        && !used_brand.contains(c)
                        && !used_tok.contains(c)
                },
            )
            .unwrap_or_else(|| format!("示例地区{:02}", n));
        }
        self.used_region_bases.insert(chosen.clone());
        chosen
    }

    fn get_or_pick_region_atom_base(&mut self, atom_full: &str) -> String {
        if let Some(existing) = self.region_atom_bases.get(atom_full) {
            return existing.clone();
        }
        let base = self.pick_region_base();
        self.region_atom_bases
            .insert(atom_full.to_string(), base.clone());
        base
    }

    fn render_region_atoms(&mut self, atoms: &[RegionAtom<'_>]) -> String {
        let mut out = String::new();
        for atom in atoms {
            let key = canonical_region_stem_key(atom.full);
            let base = self.get_or_pick_region_atom_base(key);
            out.push_str(&base);
            out.push_str(atom.suffix);
        }
        out
    }

    fn pick_address_compound_base(&mut self) -> String {
        self.address_compound_counter += 1;
        let n = self.address_compound_counter;
        let start = (self.seed as usize) % ADDRESS_COMPOUND_BASE_POOL.len();
        let mut chosen = String::new();
        for attempt in 0..ADDRESS_COMPOUND_BASE_POOL.len() {
            let cand =
                ADDRESS_COMPOUND_BASE_POOL[(start + n - 1 + attempt) % ADDRESS_COMPOUND_BASE_POOL.len()];
            if !self.corpus_haystack.contains(cand) && !self.used_address_bases.contains(cand) {
                chosen = cand.to_string();
                break;
            }
        }
        if chosen.is_empty() {
            let corpus = &self.corpus_haystack;
            let used_addr = &self.used_address_bases;
            let used_tok = &self.used_tokens;
            chosen = next_combinatorial_name(
                COMPOUND_PARTS,
                self.seed,
                &mut self.address_combo_cursor,
                |c| !corpus.contains(c) && !used_addr.contains(c) && !used_tok.contains(c),
            )
            .unwrap_or_else(|| format!("示例地段{:02}", n));
        }
        self.used_address_bases.insert(chosen.clone());
        chosen
    }

    fn get_or_pick_address_compound_base(&mut self, compound_full: &str) -> String {
        if let Some(existing) = self.address_compound_bases.get(compound_full) {
            return existing.clone();
        }
        let base = self.pick_address_compound_base();
        self.address_compound_bases
            .insert(compound_full.to_string(), base.clone());
        base
    }

    fn pick_road_base(&mut self) -> String {
        self.road_counter += 1;
        let n = self.road_counter;
        let start = (self.seed as usize) % ROAD_BASE_POOL.len();
        let mut chosen = String::new();
        for attempt in 0..ROAD_BASE_POOL.len() {
            let cand = ROAD_BASE_POOL[(start + n - 1 + attempt) % ROAD_BASE_POOL.len()];
            if !self.corpus_haystack.contains(cand) && !self.used_road_bases.contains(cand) {
                chosen = cand.to_string();
                break;
            }
        }
        if chosen.is_empty() {
            let corpus = &self.corpus_haystack;
            let used_road = &self.used_road_bases;
            let used_tok = &self.used_tokens;
            chosen = next_combinatorial_name(
                ROAD_PARTS,
                self.seed,
                &mut self.road_combo_cursor,
                |c| !corpus.contains(c) && !used_road.contains(c) && !used_tok.contains(c),
            )
            .unwrap_or_else(|| format!("示例道{:02}", n));
        }
        self.used_road_bases.insert(chosen.clone());
        chosen
    }

    fn get_or_pick_road_base(&mut self, road_full: &str) -> String {
        if let Some(existing) = self.road_bases.get(road_full) {
            return existing.clone();
        }
        let base = self.pick_road_base();
        self.road_bases.insert(road_full.to_string(), base.clone());
        base
    }

    fn get_or_pick_grassroots_base(&mut self, local_key: &str) -> String {
        if let Some(existing) = self.grassroots_bases.get(local_key) {
            return existing.clone();
        }
        let base = self.pick_org_base(None, OrgSuffixKind::Public);
        self.grassroots_bases
            .insert(local_key.to_string(), base.clone());
        base
    }

    fn render_decomposed_address(&mut self, parts: &DecomposedAddress<'_>) -> String {
        let mut out = String::new();
        if !parts.region_atoms.is_empty() {
            out.push_str(&self.render_region_atoms(&parts.region_atoms));
        }
        if let Some(ref road) = parts.road {
            let road_base = self.get_or_pick_road_base(road.road_full);
            let fake_house = fake_digits_preserving_scale(self.seed, road.house_num, "号");
            out.push_str(&road_base);
            out.push_str(road.road_suffix);
            out.push_str(&fake_house);
            if let Some(branch) = road.branch_num {
                out.push('-');
                out.push_str(&fake_digits_preserving_scale(self.seed, branch, "支号"));
            }
            out.push_str(road.house_suffix);
            if let Some(sub) = road.sub_num {
                out.push('附');
                out.push_str(&fake_digits_preserving_scale(self.seed, sub, "附号"));
                out.push('号');
            }
        }
        if let Some(ref comp) = parts.compound {
            let comp_base = self.get_or_pick_address_compound_base(comp.full);
            out.push_str(&comp_base);
            out.push_str(comp.suffix);
        }
        for seg in &parts.units {
            out.push_str(seg.leading_space);
            out.push_str(&fake_unit_code(self.seed, seg.code, seg.unit_suffix));
            if let Some(br) = seg.branch_code {
                out.push('-');
                out.push_str(&fake_unit_code(self.seed, br, "支单元"));
            }
            out.push_str(seg.unit_suffix);
        }
        out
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
                let corpus = &self.corpus_haystack;
                let used_tok = &self.used_tokens;
                next_combinatorial_person(self.seed, &mut self.person_combo_cursor, |c| {
                    !used_tok.contains(c) && !corpus.contains(c)
                })
                .unwrap_or_else(|| format!("林某{:02}", n))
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
        self.generate_with_suffix(orig, category, alias_group_id, alias_slot, true)
    }

    pub fn generate_with_suffix(
        &mut self,
        orig: &str,
        category: EntityCategory,
        alias_group_id: Option<usize>,
        alias_slot: usize,
        keep_suffix: bool,
    ) -> String {
        let candidate = match category {
            EntityCategory::Person => {
                let base = self.pick_person_base(orig, alias_group_id);
                if !orig.is_ascii() {
                    if keep_suffix {
                        if let Some((stem, title)) = extract_person_title(orig) {
                            if stem.chars().count() <= 2 {
                                let surname: String = base.chars().take(1).collect();
                                format!("{surname}{title}")
                            } else {
                                format!("{base}{title}")
                            }
                        } else if alias_slot > 0 {
                            let given: String = base.chars().skip(1).collect();
                            if !given.is_empty() { given } else { format!("{base}({alias_slot})") }
                        } else {
                            base
                        }
                    } else if alias_slot > 0 {
                        let given: String = base.chars().skip(1).collect();
                        if !given.is_empty() { given } else { format!("{base}({alias_slot})") }
                    } else {
                        base
                    }
                } else {
                    base
                }
            }
            EntityCategory::Org => {
                if !keep_suffix {
                    // Strong privacy mode: use neutral public pool without revealing industry/type/admin hierarchy.
                    let base = self.pick_org_base(alias_group_id, OrgSuffixKind::Public);
                    if alias_slot > 0 {
                        base
                    } else {
                        format!("{base}单位")
                    }
                } else if let Some(grassroots) = decompose_grassroots_org(orig) {
                    let region_part = if grassroots.region_atoms.is_empty() {
                        String::new()
                    } else {
                        self.render_region_atoms(&grassroots.region_atoms)
                    };
                    let local_part = if let Some(comp_suf) = detect_address_suffix(grassroots.local_name) {
                        let comp_base = self.get_or_pick_address_compound_base(grassroots.local_name);
                        format!("{comp_base}{comp_suf}")
                    } else if let Some(comm_stem) = grassroots.local_name.strip_suffix("社区") {
                        if !comm_stem.is_empty() {
                            let rbase = self.get_or_pick_region_atom_base(grassroots.local_name);
                            format!("{rbase}社区")
                        } else {
                            self.get_or_pick_grassroots_base(grassroots.local_name)
                        }
                    } else if let Some(vil_stem) = grassroots.local_name.strip_suffix('村') {
                        if !vil_stem.is_empty() {
                            let vbase = self.get_or_pick_grassroots_base(vil_stem);
                            format!("{vbase}村")
                        } else {
                            self.get_or_pick_grassroots_base(grassroots.local_name)
                        }
                    } else {
                        self.get_or_pick_grassroots_base(grassroots.local_name)
                    };
                    format!("{region_part}{local_part}{}", grassroots.suffix)
                } else if let Some(decomposed) = decompose_public_org(orig) {
                    let region_part = self.render_region_atoms(&decomposed.atoms);
                    let direct = format!(
                        "{}{}{}",
                        decomposed.prefix, region_part, decomposed.suffix
                    );
                    if self.is_safe_candidate(&direct) {
                        direct
                    } else {
                        // Disambiguate collisions (e.g. `楚雄州人民医院` vs `楚雄州第二人民医院`)
                        // using a neutral public epithet without leaking ordinals or `-2`.
                        let disambig = self.pick_org_base(None, OrgSuffixKind::Public);
                        format!(
                            "{}{}{}{}",
                            decomposed.prefix, region_part, disambig, decomposed.suffix
                        )
                    }
                } else if let Some(corp) = decompose_corporate_org(orig) {
                    let coref_key = format!("{}::{}", corp.brand_stem, corp.industry.unwrap_or(""));
                    let parent_base = if corp.use_neutral_brand {
                        self.pick_neutral_corp_brand(alias_group_id, &coref_key)
                    } else {
                        self.pick_org_base(alias_group_id, OrgSuffixKind::Corporate)
                    };
                    let industry_part = corp.industry.unwrap_or("");
                    if let Some(branch_suf) = corp.branch_suffix {
                        let qual_part = if corp.branch_qualifier.is_empty() {
                            String::new()
                        } else if let Some(atoms) = split_region_atoms(corp.branch_qualifier) {
                            self.render_region_atoms(&atoms)
                        } else {
                            self.get_or_pick_region_atom_base(corp.branch_qualifier)
                        };
                        format!(
                            "{parent_base}{industry_part}{}{qual_part}{branch_suf}",
                            corp.legal_shell
                        )
                    } else {
                        format!("{parent_base}{industry_part}{}", corp.legal_shell)
                    }
                } else if alias_group_id.is_none() {
                    let detected = detect_org_suffix(orig);
                    let kind = detected.map(|(_, k)| k).unwrap_or(OrgSuffixKind::Corporate);
                    let base = self.pick_org_base(None, kind);
                    if let Some((suf, _)) = detected {
                        format!("{base}{suf}")
                    } else {
                        // No known suffix: do NOT fabricate "公司" (avoids mislabeling non-corporate orgs)
                        base
                    }
                } else {
                    let detected = detect_org_suffix(orig);
                    let kind = detected.map(|(_, k)| k).unwrap_or(OrgSuffixKind::Corporate);
                    let base = self.pick_org_base(alias_group_id, kind);
                    if alias_slot > 0 {
                        if let Some((suf, _)) = detected {
                            format!("{base}{suf}")
                        } else if base.chars().count() == 2 {
                            // Alias of an industry-typed neutral-brand org (e.g. `华东能源` for `华东能源集团有限公司`)
                            if let (_, Some(ind)) = extract_corporate_industry(orig.trim()) {
                                format!("{base}{ind}")
                            } else {
                                base
                            }
                        } else if orig.chars().count() <= 2 {
                            base.chars().take(2).collect()
                        } else {
                            base
                        }
                    } else if let Some((suf, _)) = detected {
                        format!("{base}{suf}")
                    } else {
                        base
                    }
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
            EntityCategory::Phone
            | EntityCategory::IdCard
            | EntityCategory::BankCard
            | EntityCategory::CreditCode
            | EntityCategory::LicensePlate
            | EntityCategory::Account => self.next_fake_number(orig, category),
            EntityCategory::Email => {
                let n = self.next_counter(category);
                format!("demo{:02}@example.test", n)
            }
            EntityCategory::Date => {
                let token = self.next_synthetic_date(orig);
                self.used_tokens.insert(token.clone());
                return token;
            }
            EntityCategory::Region => {
                if keep_suffix {
                    if let Some(atoms) = split_region_atoms(orig) {
                        self.render_region_atoms(&atoms)
                    } else {
                        let base = self.get_or_pick_region_atom_base(canonical_region_stem_key(orig));
                        if let Some(suf) = detect_region_suffix(orig) {
                            format!("{base}{suf}")
                        } else {
                            base
                        }
                    }
                } else {
                    let base = self.get_or_pick_region_atom_base(canonical_region_stem_key(orig));
                    if detect_region_suffix(orig).is_some() {
                        format!("{base}地区")
                    } else {
                        format!("{base}片区")
                    }
                }
            }
            EntityCategory::Address => {
                if keep_suffix {
                    if let Some(decomposed) = decompose_address(orig) {
                        self.render_decomposed_address(&decomposed)
                    } else if let Some(suf) = detect_address_suffix(orig) {
                        let base = self.get_or_pick_address_compound_base(orig);
                        if has_road_house_prefix(orig) {
                            let n = self.next_counter(category);
                            let road = ADDRESS_POOL[((self.seed as usize) + n - 1) % ADDRESS_POOL.len()];
                            format!("{road}{base}{suf}")
                        } else {
                            format!("{base}{suf}")
                        }
                    } else {
                        let n = self.next_counter(category);
                        ADDRESS_POOL[((self.seed as usize) + n - 1) % ADDRESS_POOL.len()].to_string()
                    }
                } else {
                    let n = self.next_counter(category);
                    ADDRESS_POOL[((self.seed as usize) + n - 1) % ADDRESS_POOL.len()].to_string()
                }
            }
            EntityCategory::Amount => {
                return self.next_synthetic_amount(orig, None);
            }
            EntityCategory::DocNo => {
                let n = self.next_counter(category);
                if let Some((_, open, year, close, _)) = parse_doc_no_year_parts(orig) {
                    let out_year = if self.date_opts.year {
                        year + self.date_year_shift
                    } else {
                        year
                    };
                    format!("示政发{open}{out_year}{close}{}号", 100 + n)
                } else {
                    format!("示政发〔{}〕{}号", 2020 + self.date_year_shift, 100 + n)
                }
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
            EntityCategory::Term | EntityCategory::Sensitive | EntityCategory::Custom => {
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
    mask_entity_with_opts(orig, category, DateRuleOptions::default())
}

pub fn mask_entity_with_opts(
    orig: &str,
    category: EntityCategory,
    date_opts: DateRuleOptions,
) -> String {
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
            if let Some(c) = date_ymd_cn_regex().captures(orig) {
                let y = if date_opts.year { "****" } else { &c[1] };
                let m = if date_opts.month { "**" } else { &c[4] };
                let d = if date_opts.day { "**" } else { &c[7] };
                format!("{y}{}年{}{m}{}月{}{d}{}{}", &c[2], &c[3], &c[5], &c[6], &c[8], &c[9])
            } else if let Some(c) = date_ymd_cn_numeral_regex().captures(orig) {
                let y = if date_opts.year { "****" } else { &c[1] };
                let m = if date_opts.month { "**" } else { &c[4] };
                let d = if date_opts.day { "**" } else { &c[7] };
                format!("{y}{}年{}{m}{}月{}{d}{}{}", &c[2], &c[3], &c[5], &c[6], &c[8], &c[9])
            } else if let Some(c) = date_ymd_sep_regex().captures(orig) {
                let y = if date_opts.year { "****" } else { &c[1] };
                let m = if date_opts.month { "**" } else { &c[3] };
                let d = if date_opts.day { "**" } else { &c[5] };
                format!("{y}{}{m}{}{d}", &c[2], &c[4])
            } else if let Some(c) = date_ymd_compact_regex().captures(orig) {
                let y = if date_opts.year { "****" } else { &c[1] };
                let m = if date_opts.month { "**" } else { &c[2] };
                let d = if date_opts.day { "**" } else { &c[3] };
                format!("{y}{m}{d}")
            } else if let Some(c) = date_year_last_regex().captures(orig) {
                let d = if date_opts.day { "**" } else { &c[1] };
                let m = if date_opts.month { "**" } else { &c[2] };
                let y = if date_opts.year { "****" } else { &c[3] };
                format!("{d}/{m}/{y}")
            } else if let Some(c) = date_ym_cn_regex().captures(orig) {
                let y = if date_opts.year { "****" } else { &c[1] };
                let m = if date_opts.month { "**" } else { &c[4] };
                format!("{y}{}年{}{m}{}月", &c[2], &c[3], &c[5])
            } else if let Some(c) = date_ym_cn_numeral_regex().captures(orig) {
                let y = if date_opts.year { "****" } else { &c[1] };
                let m = if date_opts.month { "**" } else { &c[4] };
                format!("{y}{}年{}{m}{}月", &c[2], &c[3], &c[5])
            } else if let Some(c) = date_ym_sep_regex().captures(orig) {
                let y = if date_opts.year { "****" } else { &c[1] };
                let m = if date_opts.month { "**" } else { &c[3] };
                format!("{y}{}{m}", &c[2])
            } else if date_y_cn_regex().is_match(orig) || date_y_cn_numeral_regex().is_match(orig) {
                "****年".to_string()
            } else if let Some(c) = date_md_cn_regex().captures(orig) {
                let m = if date_opts.month { "**" } else { &c[1] };
                let d = if date_opts.day { "**" } else { &c[4] };
                format!("{m}{}月{}{d}{}{}", &c[2], &c[3], &c[5], &c[6])
            } else {
                "****".to_string()
            }
        }
        EntityCategory::DocNo => {
            if !date_opts.year {
                if let Some((_, open, year, close, rest)) = parse_doc_no_year_parts(orig) {
                    let first = chars.first().copied().unwrap_or('*');
                    let tail = if rest.trim_end().ends_with('号') { "**号" } else { "**" };
                    return format!("{first}****{open}{year}{close}{tail}");
                }
            }
            if len >= 4 {
                format!("{}****{}", chars[0], chars[len - 1])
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn org_suffixes_are_strictly_longest_first_and_unique() {
        let mut seen = HashSet::new();
        let mut prev_len = usize::MAX;
        for &(suf, _) in SYNTHETIC_ORG_SUFFIXES {
            let len = suf.chars().count();
            assert!(
                len <= prev_len,
                "suffix {suf} (len {len}) appears after shorter suffix (prev {prev_len})"
            );
            assert!(seen.insert(suf), "duplicate suffix: {suf}");
            prev_len = len;
        }
        let mut seen_reg = HashSet::new();
        let mut prev_reg_len = usize::MAX;
        for &suf in REGION_SUFFIXES {
            let len = suf.chars().count();
            assert!(len <= prev_reg_len, "region suffix out of order: {suf}");
            assert!(seen_reg.insert(suf), "duplicate region suffix: {suf}");
            prev_reg_len = len;
        }
        let mut seen_title = HashSet::new();
        let mut prev_title_len = usize::MAX;
        for &t in PERSON_TITLES {
            let len = t.chars().count();
            assert!(len <= prev_title_len, "person title out of order: {t}");
            assert!(seen_title.insert(t), "duplicate person title: {t}");
            prev_title_len = len;
        }
        let mut seen_addr = HashSet::new();
        let mut prev_addr_len = usize::MAX;
        for &suf in SYNTHETIC_ADDRESS_SUFFIXES {
            let len = suf.chars().count();
            assert!(len <= prev_addr_len, "address suffix out of order: {suf}");
            assert!(seen_addr.insert(suf), "duplicate address suffix: {suf}");
            prev_addr_len = len;
        }
    }

    #[test]
    fn disjoint_pools_have_no_cross_contamination() {
        let pub_set: HashSet<&str> = PUBLIC_ORG_BASE_POOL.iter().copied().collect();
        let corp_set: HashSet<&str> = ORG_BASE_POOL.iter().copied().collect();
        let reg_set: HashSet<&str> = REGION_BASE_POOL.iter().copied().collect();
        let per_set: HashSet<&str> = PERSON_POOL.iter().copied().collect();
        let proj_set: HashSet<&str> = PROJECT_POOL.iter().copied().collect();
        let addr_set: HashSet<&str> = ADDRESS_COMPOUND_BASE_POOL.iter().copied().collect();
        let road_set: HashSet<&str> = ROAD_BASE_POOL.iter().copied().collect();

        assert_eq!(pub_set.len(), PUBLIC_ORG_BASE_POOL.len());
        assert_eq!(corp_set.len(), ORG_BASE_POOL.len());
        assert_eq!(reg_set.len(), REGION_BASE_POOL.len());
        assert_eq!(addr_set.len(), ADDRESS_COMPOUND_BASE_POOL.len());
        assert_eq!(road_set.len(), ROAD_BASE_POOL.len());

        for &p in PUBLIC_ORG_BASE_POOL {
            assert!(!corp_set.contains(p), "overlap pub/corp: {p}");
            assert!(!reg_set.contains(p), "overlap pub/reg: {p}");
            assert!(!per_set.contains(p), "overlap pub/person: {p}");
            assert!(!proj_set.contains(p), "overlap pub/proj: {p}");
            assert!(!addr_set.contains(p), "overlap pub/addr: {p}");
            for &c in ORG_BASE_POOL {
                assert!(
                    !c.contains(p) && !p.contains(c),
                    "substring overlap pub={p} corp={c}"
                );
            }
        }
        for &r in REGION_BASE_POOL {
            assert!(!corp_set.contains(r), "overlap reg/corp: {r}");
            for &c in ORG_BASE_POOL {
                assert!(
                    !c.contains(r) && !r.contains(c),
                    "substring overlap reg={r} corp={c}"
                );
            }
        }
        for &a in ADDRESS_COMPOUND_BASE_POOL {
            for &suf in SYNTHETIC_ADDRESS_SUFFIXES {
                assert!(!a.ends_with(suf), "address base {a} ends with suffix {suf}");
            }
            for &other in PUBLIC_ORG_BASE_POOL
                .iter()
                .chain(ORG_BASE_POOL.iter())
                .chain(REGION_BASE_POOL.iter())
                .chain(PERSON_POOL.iter())
                .chain(PROJECT_POOL.iter())
                .chain(ADDRESS_POOL.iter())
            {
                assert!(
                    !other.contains(a) && !a.contains(other),
                    "substring overlap addr_base={a} other={other}"
                );
            }
        }
        for &rd in ROAD_BASE_POOL {
            for &suf in SYNTHETIC_ADDRESS_SUFFIXES {
                assert!(!rd.ends_with(suf), "road base {rd} ends with suffix {suf}");
            }
            for &other in PUBLIC_ORG_BASE_POOL
                .iter()
                .chain(ORG_BASE_POOL.iter())
                .chain(REGION_BASE_POOL.iter())
                .chain(PERSON_POOL.iter())
                .chain(PROJECT_POOL.iter())
                .chain(ADDRESS_COMPOUND_BASE_POOL.iter())
                .chain(ADDRESS_POOL.iter())
            {
                assert!(
                    !other.contains(rd) && !rd.contains(other),
                    "substring overlap road_base={rd} other={other}"
                );
            }
        }
    }

    #[test]
    fn all_public_org_tier1_and_grassroots_suffixes_map_to_public_pool() {
        for &suf in crate::redactor::public_org::tier1_direct_org_suffixes()
            .iter()
            .chain(crate::redactor::public_org::grassroots_org_suffixes().iter())
        {
            let sample = format!("明湖市{suf}");
            let detected = detect_org_suffix(&sample);
            assert!(
                matches!(detected, Some((_, OrgSuffixKind::Public))),
                "public_org suffix `{suf}` must match SYNTHETIC_ORG_SUFFIXES as Public, got {detected:?}"
            );
        }
    }

    #[test]
    fn grassroots_party_station_and_medical_suffixes_preserve_exact_semantics() {
        let public_cases = [
            ("松林村党支部", "村党支部"),
            ("松林村党总支", "村党总支"),
            ("松林村卫生室", "村卫生室"),
            ("晨曦镇综合行政执法队", "综合行政执法队"),
            ("明湖市统一战线工作部", "统一战线工作部"),
            ("明湖市统战部", "统战部"),
            ("明湖市社会工作部", "社会工作部"),
            ("明湖市政策研究室", "政策研究室"),
            ("明湖市政研室", "政研室"),
            ("明湖市教育工作领导小组秘书组", "教育工作领导小组秘书组"),
            ("明湖市社科联", "社科联"),
            ("明湖市文联", "文联"),
            ("明湖市作协", "作协"),
            ("明湖市侨联", "侨联"),
            ("晨曦乡林业站", "林业站"),
            ("晨曦乡水利站", "水利站"),
            ("晨曦镇退役军人服务站", "退役军人服务站"),
            ("明湖市中心血站", "中心血站"),
            ("明湖市血站", "血站"),
            ("晨曦镇市场监督管理所", "市场监督管理所"),
            ("晨曦镇市场监管所", "市场监管所"),
            ("晨曦镇自然资源所", "自然资源所"),
            ("晨曦镇供电所", "供电所"),
            ("晨曦镇税务所", "税务所"),
            ("晨曦镇社保所", "社保所"),
            ("明湖市结核病防治所", "结核病防治所"),
            ("明湖市皮防所", "皮防所"),
            ("明湖市120急救中心", "120急救中心"),
            ("明湖市急救中心", "急救中心"),
            ("明湖市精神卫生中心", "精神卫生中心"),
            ("晨曦镇综治中心", "综治中心"),
            ("明湖健康体检中心", "健康体检中心"),
            ("明湖体检中心", "体检中心"),
            ("明湖医疗中心", "医疗中心"),
            ("明湖市职业病防治院", "职业病防治院"),
            ("明湖藏医院", "藏医院"),
            ("明湖蒙医院", "蒙医院"),
            ("明湖彝医院", "彝医院"),
            ("明湖民族医院", "民族医院"),
            ("仁爱诊所", "诊所"),
            ("康华口腔诊所", "口腔诊所"),
        ];
        let haystack = public_cases
            .iter()
            .map(|(o, _)| *o)
            .chain(std::iter::once("远景合伙企业"))
            .collect::<Vec<_>>()
            .join("\n");
        let mut gen = SyntheticGenerator::new(19, haystack);
        let pub_set: HashSet<&str> = PUBLIC_ORG_BASE_POOL.iter().copied().collect();
        let reg_set: HashSet<&str> = REGION_BASE_POOL.iter().copied().collect();
        let mut minghu_fake_city: Option<String> = None;
        let mut chenxi_town_fake: Option<String> = None;
        let mut chenxi_乡_fake: Option<String> = None;
        for &(orig, expected_suf) in &public_cases {
            let tok = gen.generate(orig, EntityCategory::Org, None, 0);
            assert!(
                tok.ends_with(expected_suf),
                "{orig} -> {tok}, expected suffix {expected_suf}"
            );
            let base = tok.strip_suffix(expected_suf).unwrap();
            if orig.starts_with("明湖市") {
                assert!(base.ends_with('市'), "{orig} -> {tok} should keep 市");
                let rbase = base.strip_suffix('市').unwrap();
                assert!(reg_set.contains(rbase), "{orig} -> {tok} base {rbase} not in REGION_BASE_POOL");
                if let Some(ref prev) = minghu_fake_city {
                    assert_eq!(prev, base, "明湖市 prefix must stay consistent across orgs: {orig} -> {tok}");
                } else {
                    minghu_fake_city = Some(base.to_string());
                }
            } else if orig.starts_with("晨曦镇") {
                assert!(base.ends_with('镇'), "{orig} -> {tok} should keep 镇");
                let rbase = base.strip_suffix('镇').unwrap();
                assert!(reg_set.contains(rbase), "{orig} -> {tok} base {rbase} not in REGION_BASE_POOL");
                if let Some(ref prev) = chenxi_town_fake {
                    assert_eq!(prev, base, "晨曦镇 prefix must stay consistent across orgs: {orig} -> {tok}");
                } else {
                    chenxi_town_fake = Some(base.to_string());
                }
            } else if orig.starts_with("晨曦乡") {
                assert!(base.ends_with('乡'), "{orig} -> {tok} should keep 乡");
                let rbase = base.strip_suffix('乡').unwrap();
                assert!(reg_set.contains(rbase), "{orig} -> {tok} base {rbase} not in REGION_BASE_POOL");
                if let Some(ref prev) = chenxi_乡_fake {
                    assert_eq!(prev, base, "晨曦乡 prefix must stay consistent across orgs: {orig} -> {tok}");
                } else {
                    chenxi_乡_fake = Some(base.to_string());
                }
            } else {
                assert!(
                    pub_set.contains(base) || base.starts_with("示例机构"),
                    "{orig} -> {tok}, expected public base, got {base}"
                );
            }
            for corp_stem in ["物联", "资管", "软件", "环保", "新材", "数智"] {
                assert!(!tok.contains(corp_stem), "{orig} leaked corporate stem: {tok}");
            }
        }

        let partnership = gen.generate("远景合伙企业", EntityCategory::Org, None, 0);
        assert!(
            partnership.ends_with("合伙企业"),
            "expected 合伙企业 suffix, got {partnership}"
        );
        let corp_base = partnership.strip_suffix("合伙企业").unwrap();
        assert!(
            NEUTRAL_CORP_BRAND_POOL.contains(&corp_base),
            "合伙企业 must use industry-neutral corporate brand pool, got {corp_base}"
        );
    }

    #[test]
    fn chinese_clinic_suspect_confirmed_preserves_suffix_and_placeholder_xx_not_false_positive() {
        let cfg = crate::domain::RuleConfig::default();
        let wl = HashSet::new();
        let suspects = crate::redactor::suspects::find_suspect_spans(
            "患者先后就诊于仁爱诊所、康华口腔诊所以及Xx诊所。",
            &cfg,
            &wl,
        );
        let texts: Vec<&str> = suspects.iter().map(|s| s.text.as_str()).collect();
        assert!(texts.contains(&"仁爱诊所"), "expected 仁爱诊所 suspect: {texts:?}");
        assert!(texts.contains(&"康华口腔诊所"), "expected 康华口腔诊所 suspect: {texts:?}");
        assert!(
            !texts.iter().any(|t| t.contains("Xx诊所")),
            "placeholder Xx诊所 must not false-positive: {texts:?}"
        );

        let mut gen = SyntheticGenerator::new(7, "仁爱诊所 康华口腔诊所".to_string());
        let t1 = gen.generate("仁爱诊所", EntityCategory::Org, None, 0);
        let t2 = gen.generate("康华口腔诊所", EntityCategory::Org, None, 0);
        assert!(t1.ends_with("诊所") && !t1.contains("仁爱"), "t1={t1}");
        assert!(t2.ends_with("口腔诊所") && !t2.contains("康华"), "t2={t2}");
    }

    #[test]
    fn address_synthetic_preserves_residential_building_suffixes_and_composite_structure() {
        let standalone_cases = [
            ("龙和小区", "小区"),
            ("翠湖花园", "花园"),
            ("星光大厦", "大厦"),
            ("明湖家园", "家园"),
            ("悦湾公寓", "公寓"),
            ("万象广场", "广场"),
            ("锦绣佳苑", "佳苑"),
            ("金桂雅苑", "雅苑"),
            ("紫金公馆", "公馆"),
            ("阳光别墅", "别墅"),
            ("松涛庄园", "庄园"),
            ("东湖新村", "新村"),
            ("碧水山庄", "山庄"),
            ("星耀写字楼", "写字楼"),
            ("宏泰住宅小区", "住宅小区"),
            ("锦瑟名苑", "名苑"),
            ("长宁华府", "华府"),
            ("云舒名邸", "名邸"),
        ];
        let composite = "清澜省明湖市青松区团山路198号龙和小区";
        let plain_road = "文三路388号";
        let unit_addr = "翠湖花园3栋2单元501室";
        let haystack = standalone_cases
            .iter()
            .map(|(o, _)| *o)
            .chain([composite, plain_road, unit_addr])
            .collect::<Vec<_>>()
            .join("\n");
        let mut gen = SyntheticGenerator::new(23, haystack);
        let addr_bases: HashSet<&str> = ADDRESS_COMPOUND_BASE_POOL.iter().copied().collect();

        for &(orig, suf) in &standalone_cases {
            let tok = gen.generate(orig, EntityCategory::Address, None, 0);
            assert!(tok.ends_with(suf), "{orig} -> {tok}, expected suffix {suf}");
            let base = tok.strip_suffix(suf).unwrap();
            assert!(
                addr_bases.contains(base),
                "{orig} -> {tok} base {base} not in ADDRESS_COMPOUND_BASE_POOL"
            );
            assert!(!tok.contains(orig), "{orig} leaked into {tok}");
        }

        let comp_tok = gen.generate(composite, EntityCategory::Address, None, 0);
        assert!(
            comp_tok.contains('省')
                && comp_tok.contains('市')
                && comp_tok.contains('区')
                && comp_tok.contains('路')
                && comp_tok.contains('号')
                && comp_tok.ends_with("小区"),
            "composite must preserve full hierarchy + road suffix + 小区: {comp_tok}"
        );
        for leak in ["清澜", "明湖", "青松区", "团山", "198", "龙和"] {
            assert!(!comp_tok.contains(leak), "composite leaked {leak}: {comp_tok}");
        }

        let road_tok = gen.generate(plain_road, EntityCategory::Address, None, 0);
        assert!(
            road_tok.contains('路') && road_tok.ends_with('号') && !road_tok.contains("文三") && !road_tok.contains("388"),
            "plain road must preserve 路/号 with safe shifted number: {road_tok}"
        );

        let unit_tok = gen.generate(unit_addr, EntityCategory::Address, None, 0);
        for mk in ["花园", "栋", "单元", "室"] {
            assert!(unit_tok.contains(mk), "unit/room addr must preserve `{mk}`: {unit_tok}");
        }
        assert!(!unit_tok.contains("501") && !unit_tok.contains("翠湖"), "unit_tok={unit_tok}");
    }

    #[test]
    fn medical_and_grassroots_orgs_preserve_suffix_and_use_public_pool() {
        let cases = [
            ("楚雄州人民医院", "人民医院"),
            ("楚雄州第二人民医院", "人民医院"),
            ("楚雄州中医医院", "中医医院"),
            ("楚雄州妇幼保健院", "妇幼保健院"),
            ("大姚县人民医院", "人民医院"),
            ("楚雄州精神病医院", "精神病医院"),
            ("永定镇人民政府办公室", "人民政府办公室"),
            ("维的乡财政所", "财政所"),
            ("大把关村委会", "村委会"),
            ("永定镇卫生院", "卫生院"),
            ("楚雄州中（彝）医医院东院区", "医院东院区"),
        ];
        let haystack = cases.iter().map(|(o, _)| *o).collect::<Vec<_>>().join("\n");
        let mut gen = SyntheticGenerator::new(42, haystack);
        let pub_set: HashSet<&str> = PUBLIC_ORG_BASE_POOL.iter().copied().collect();
        let reg_set: HashSet<&str> = REGION_BASE_POOL.iter().copied().collect();
        let mut chuxiong_fake: Option<String> = None;
        let mut yongding_fake: Option<String> = None;
        let mut seen_tokens = HashSet::new();
        for &(orig, expected_suf) in &cases {
            let tok = gen.generate(orig, EntityCategory::Org, None, 0);
            assert!(seen_tokens.insert(tok.clone()), "duplicate synthetic token {tok} for {orig}");
            assert!(
                tok.ends_with(expected_suf),
                "{orig} -> {tok}, expected suffix {expected_suf}"
            );
            assert!(!tok.ends_with("公司"), "{orig} must not become 公司: {tok}");
            assert!(!tok.contains("第二"), "{orig} leaked ordinal: {tok}");
            assert!(!tok.contains("楚雄"), "{orig} leaked region: {tok}");
            assert!(!tok.contains("-2"), "{orig} should disambiguate neutrally without -2: {tok}");
            for bad in ["物联", "资管", "软件", "环保", "新材", "数智"] {
                assert!(!tok.contains(bad), "{orig} leaked industry stem {bad}: {tok}");
            }
            let base = tok.strip_suffix(expected_suf).unwrap();
            if orig.starts_with("楚雄州") && !orig.contains("（彝）") {
                let state_prefix = base.split_inclusive('州').next().unwrap();
                let rbase = state_prefix.strip_suffix('州').unwrap();
                assert!(reg_set.contains(rbase), "{orig} -> {tok} base {rbase} not in REGION_BASE_POOL");
                if let Some(ref prev) = chuxiong_fake {
                    assert_eq!(prev, state_prefix, "楚雄州 orgs must share fake region: {orig} -> {tok}");
                } else {
                    chuxiong_fake = Some(state_prefix.to_string());
                }
            } else if orig.starts_with("永定镇") {
                assert!(base.ends_with('镇'), "{orig} -> {tok}");
                if let Some(ref prev) = yongding_fake {
                    assert_eq!(prev, base, "永定镇 orgs must share fake town: {orig} -> {tok}");
                } else {
                    yongding_fake = Some(base.to_string());
                }
            } else if orig.starts_with("大姚县") || orig.starts_with("维的乡") {
                let rbase = base.strip_suffix('县').or_else(|| base.strip_suffix('乡')).unwrap();
                assert!(reg_set.contains(rbase), "{orig} -> {tok} base {rbase} not in REGION_BASE_POOL");
            } else {
                assert!(
                    pub_set.contains(base),
                    "{orig} -> {tok} base {base} not in PUBLIC_ORG_BASE_POOL"
                );
            }
        }
    }

    #[test]
    fn corporate_orgs_longest_first_aliases_and_no_fabricated_suffix() {
        let mut gen = SyntheticGenerator::new(
            7,
            "星河信息科技有限公司\n华东能源集团有限公司\n华东能源\n字节跳动".to_string(),
        );
        let t1 = gen.generate("星河信息科技有限公司", EntityCategory::Org, None, 0);
        assert!(t1.ends_with("信息科技有限公司"), "expected longest suffix: {t1}");
        let base1 = t1.strip_suffix("信息科技有限公司").unwrap();
        assert!(
            NEUTRAL_CORP_BRAND_POOL.contains(&base1),
            "industry-typed corp must use neutral 2-char brand pool, got: {base1}"
        );

        let t2 = gen.generate("华东能源集团有限公司", EntityCategory::Org, Some(1), 0);
        let t2_alias = gen.generate("华东能源", EntityCategory::Org, Some(1), 1);
        assert!(t2.ends_with("能源集团有限公司"), "expected 能源集团有限公司: {t2}");
        let base2 = t2.strip_suffix("集团有限公司").unwrap();
        assert_eq!(t2_alias, base2, "alias must share corporate brand+industry: {t2} vs {t2_alias}");

        let t3 = gen.generate("字节跳动", EntityCategory::Org, None, 0);
        assert!(!t3.ends_with("公司"), "must not fabricate 公司 for unmatched org: {t3}");
        assert!(ORG_BASE_POOL.contains(&t3.as_str()), "unmatched org base: {t3}");
    }

    #[test]
    fn neutral_corp_brand_pool_is_unique_2char_and_disjoint_from_other_pools() {
        assert_eq!(NEUTRAL_CORP_BRAND_POOL.len(), 32);
        let set: HashSet<&str> = NEUTRAL_CORP_BRAND_POOL.iter().copied().collect();
        assert_eq!(set.len(), NEUTRAL_CORP_BRAND_POOL.len());
        for &b in NEUTRAL_CORP_BRAND_POOL {
            assert_eq!(b.chars().count(), 2, "neutral brand must be 2 chars: {b}");
            for &other in PUBLIC_ORG_BASE_POOL
                .iter()
                .chain(REGION_BASE_POOL.iter())
                .chain(ROAD_BASE_POOL.iter())
                .chain(ADDRESS_COMPOUND_BASE_POOL.iter())
            {
                assert_ne!(b, other, "neutral brand `{b}` collides with other pool");
            }
        }
    }

    #[test]
    fn regions_preserve_admin_level_and_persons_preserve_titles() {
        let mut gen = SyntheticGenerator::new(
            13,
            "云南省 楚雄彝族自治州 楚雄州 大姚县 永定镇 彝海街道小河口社区 陈志强 陈局长 陈总 王志强院长 王志强".to_string(),
        );
        for (orig, suf) in [
            ("云南省", "省"),
            ("楚雄彝族自治州", "自治州"),
            ("楚雄州", "州"),
            ("大姚县", "县"),
            ("永定镇", "镇"),
        ] {
            let tok = gen.generate(orig, EntityCategory::Region, None, 0);
            assert!(tok.ends_with(suf), "{orig} -> {tok}, expected suffix {suf}");
            let base = tok.strip_suffix(suf).unwrap();
            assert!(REGION_BASE_POOL.contains(&base), "unexpected region base: {base}");
        }
        // Compound L4+L5 region preserves both atomic levels.
        let compound_comm = gen.generate("彝海街道小河口社区", EntityCategory::Region, None, 0);
        assert!(compound_comm.contains("街道") && compound_comm.ends_with("社区"), "compound={compound_comm}");
        let (st, comm) = compound_comm.split_once("街道").unwrap();
        assert!(REGION_BASE_POOL.contains(&st), "unexpected street base: {st}");
        assert!(REGION_BASE_POOL.contains(&comm.strip_suffix("社区").unwrap()), "unexpected community base: {comm}");

        let full = gen.generate("陈志强", EntityCategory::Person, Some(1), 0);
        let chief = gen.generate("陈局长", EntityCategory::Person, Some(1), 1);
        let boss = gen.generate("陈总", EntityCategory::Person, Some(1), 2);
        let surname: String = full.chars().take(1).collect();
        assert_eq!(chief, format!("{surname}局长"));
        assert_eq!(boss, format!("{surname}总"));

        let standalone_chief = gen.generate("陈局长", EntityCategory::Person, None, 0);
        assert!(standalone_chief.ends_with("局长"));
        assert_eq!(standalone_chief.chars().count(), 3);

        let full_titled = gen.generate("王志强院长", EntityCategory::Person, None, 0);
        assert!(full_titled.ends_with("院长"));
        assert_eq!(full_titled.chars().count(), 5);

        let bare = gen.generate("王志强", EntityCategory::Person, None, 0);
        assert_eq!(bare.chars().count(), 3);
        assert!(PERSON_POOL.contains(&bare.as_str()));
    }

    #[test]
    fn synthetic_keep_suffix_false_hides_org_region_address_and_title_suffixes() {
        let haystack = "清河市妇幼保健院\n星河信息科技有限公司\n星河科技\n东岚省\n青松镇\n团山路198号龙和小区\n龙和小区\n陈局长\n王志强".to_string();
        let mut gen = SyntheticGenerator::new(19, haystack);
        let pub_set: HashSet<&str> = PUBLIC_ORG_BASE_POOL.iter().copied().collect();

        let org_pub = gen.generate_with_suffix("清河市妇幼保健院", EntityCategory::Org, None, 0, false);
        assert!(org_pub.ends_with("单位"), "expected neutral 单位 suffix: {org_pub}");
        assert!(!org_pub.contains("妇幼保健院"));
        let base_pub = org_pub.strip_suffix("单位").unwrap();
        assert!(pub_set.contains(base_pub), "must use neutral public pool: {org_pub}");

        let org_corp = gen.generate_with_suffix("星河信息科技有限公司", EntityCategory::Org, Some(1), 0, false);
        let org_alias = gen.generate_with_suffix("星河科技", EntityCategory::Org, Some(1), 1, false);
        assert!(org_corp.ends_with("单位"), "expected neutral 单位 suffix: {org_corp}");
        assert!(!org_corp.contains("公司") && !org_corp.contains("科技"));
        let base_corp = org_corp.strip_suffix("单位").unwrap();
        assert!(pub_set.contains(base_corp), "must use neutral public pool: {org_corp}");
        assert_eq!(org_alias, base_corp, "alias should share neutral base without 单位 suffix");

        let reg1 = gen.generate_with_suffix("东岚省", EntityCategory::Region, None, 0, false);
        let reg2 = gen.generate_with_suffix("青松镇", EntityCategory::Region, None, 0, false);
        assert!(reg1.ends_with("地区") && !reg1.ends_with("省"), "reg1={reg1}");
        assert!(reg2.ends_with("地区") && !reg2.ends_with("镇"), "reg2={reg2}");

        let addr1 = gen.generate_with_suffix("团山路198号龙和小区", EntityCategory::Address, None, 0, false);
        let addr2 = gen.generate_with_suffix("龙和小区", EntityCategory::Address, None, 0, false);
        assert!(ADDRESS_POOL.contains(&addr1.as_str()), "addr1={addr1}");
        assert!(ADDRESS_POOL.contains(&addr2.as_str()), "addr2={addr2}");
        assert!(!addr1.contains("小区") && !addr2.contains("小区"));

        let titled = gen.generate_with_suffix("陈局长", EntityCategory::Person, None, 0, false);
        assert!(!titled.contains("局长"), "titled={titled}");
        assert!(PERSON_POOL.contains(&titled.as_str()), "titled should be plain fake name: {titled}");

        let bare = gen.generate_with_suffix("王志强", EntityCategory::Person, None, 0, false);
        assert!(PERSON_POOL.contains(&bare.as_str()), "bare={bare}");
    }

    #[test]
    fn region_pool_has_64_unique_entries_and_hierarchical_org_consistency() {
        assert_eq!(REGION_BASE_POOL.len(), 64);

        let haystack = concat!(
            "昆明市\n大理州人民政府\n大理州审计局\n",
            "云南省楚雄彝族自治州永仁县莲池乡\n",
            "云南省楚雄彝族自治州永仁县莲池乡人民政府\n",
            "丽江市宁蒗彝族自治县宁利乡人民政府\n",
            "丽江市宁蒗彝族自治县审计局\n",
            "丽江市宁蒗彝族自治县财政局\n",
            "宁蒗彝族自治县审计局\n",
            "中共丽江市宁蒗彝族自治县委\n",
            "国家税务总局丽江市宁蒗彝族自治县税务局"
        )
        .to_string();
        let mut gen = SyntheticGenerator::new(29, haystack);

        let dl_gov = gen.generate("大理州人民政府", EntityCategory::Org, None, 0);
        let dl_aud = gen.generate("大理州审计局", EntityCategory::Org, None, 0);
        assert_eq!(
            dl_gov.strip_suffix("人民政府"),
            dl_aud.strip_suffix("审计局"),
            "大理州 orgs must share exact region prefix: {dl_gov} vs {dl_aud}"
        );

        let lc_reg = gen.generate("云南省楚雄彝族自治州永仁县莲池乡", EntityCategory::Region, None, 0);
        let lc_gov = gen.generate("云南省楚雄彝族自治州永仁县莲池乡人民政府", EntityCategory::Org, None, 0);
        assert_eq!(
            lc_gov,
            format!("{lc_reg}人民政府"),
            "standalone region and org with same 4-level hierarchy must align: {lc_reg} vs {lc_gov}"
        );

        let nl_town_gov = gen.generate("丽江市宁蒗彝族自治县宁利乡人民政府", EntityCategory::Org, None, 0);
        let nl_aud = gen.generate("丽江市宁蒗彝族自治县审计局", EntityCategory::Org, None, 0);
        let nl_fin = gen.generate("丽江市宁蒗彝族自治县财政局", EntityCategory::Org, None, 0);
        let nl_bare_aud = gen.generate("宁蒗彝族自治县审计局", EntityCategory::Org, None, 0);
        let nl_ccp = gen.generate("中共丽江市宁蒗彝族自治县委", EntityCategory::Org, None, 0);
        let nl_tax = gen.generate("国家税务总局丽江市宁蒗彝族自治县税务局", EntityCategory::Org, None, 0);

        let lj_nl_prefix = nl_aud.strip_suffix("审计局").unwrap();
        assert_eq!(nl_fin, format!("{lj_nl_prefix}财政局"), "same county orgs must share prefix");
        assert!(
            nl_town_gov.starts_with(lj_nl_prefix) && nl_town_gov.ends_with("乡人民政府"),
            "subordinate township must share parent city+county prefix: {nl_town_gov} vs {lj_nl_prefix}"
        );
        let nl_county_only = lj_nl_prefix.split_once('市').unwrap().1;
        assert_eq!(
            nl_bare_aud,
            format!("{nl_county_only}审计局"),
            "bare county org shares county atom while staying distinct from city+county: {nl_bare_aud} vs {nl_aud}"
        );
        assert_ne!(nl_bare_aud, nl_aud);
        assert_eq!(nl_ccp, format!("中共{lj_nl_prefix}委"));
        assert_eq!(nl_tax, format!("国家税务总局{lj_nl_prefix}税务局"));
    }

    #[test]
    fn scale_amount_text_guards_invalid_and_zero_collapse() {
        assert_eq!(scale_amount_text("10000元", 1.5), Some("15000元".to_string()));
        assert_eq!(scale_amount_text("4,850.5万元", 0.5), Some("2,425.3万元".to_string()));
        assert_eq!(scale_amount_text("10000元", 0.0), None);
        assert_eq!(scale_amount_text("10000元", -1.5), None);
        assert_eq!(scale_amount_text("10000元", f64::NAN), None);
        assert_eq!(scale_amount_text("0.01元", 0.01), None);
    }

    #[test]
    fn feedback_71_party_committee_depts_cross_sector_and_autonomous_consistency() {
        let feedback_orgs = [
            ("中国共产党楚雄彝族自治州纪律检查委员会", "中国共产党", "自治州", "纪律检查委员会"),
            ("楚雄彝族自治州监察委员会", "", "自治州", "监察委员会"),
            ("中国共产党楚雄彝族自治州委员会办公室", "中国共产党", "自治州", "委员会办公室"),
            ("中国共产党楚雄彝族自治州委员会组织部", "中国共产党", "自治州", "委员会组织部"),
            ("中国共产党楚雄彝族自治州委员会宣传部", "中国共产党", "自治州", "委员会宣传部"),
            ("中国共产党楚雄彝族自治州委员会统一战线工作部", "中国共产党", "自治州", "委员会统一战线工作部"),
            ("中国共产党楚雄彝族自治州委员会政法委员会", "中国共产党", "自治州", "委员会政法委员会"),
            ("中国共产党楚雄彝族自治州委员会政策研究室", "中国共产党", "自治州", "委员会政策研究室"),
            ("中国共产党楚雄彝族自治州委员会网络安全和信息化委员会办公室", "中国共产党", "自治州", "委员会网络安全和信息化委员会办公室"),
            ("中国共产党楚雄彝族自治州委员会机构编制委员会办公室", "中国共产党", "自治州", "委员会机构编制委员会办公室"),
            ("中共楚雄州委办公室", "中共", "州", "委办公室"),
            ("中共楚雄州委组织部", "中共", "州", "委组织部"),
            ("中共楚雄州委宣传部", "中共", "州", "委宣传部"),
            ("楚雄州委办公室", "", "州", "委办公室"),
            ("楚雄州委网信办", "", "州", "委网信办"),
            ("楚雄州委编办", "", "州", "委编办"),
            ("中国共产党云南省委员会办公厅", "中国共产党", "省", "委员会办公厅"),
            ("中国共产党云南省委员会组织部", "中国共产党", "省", "委员会组织部"),
            ("中国共产党昆明市委员会办公室", "中国共产党", "市", "委员会办公室"),
            ("中国共产党永仁县委员会办公室", "中国共产党", "县", "委员会办公室"),
            ("中国共产党五华区委员会办公室", "中国共产党", "区", "委员会办公室"),
            ("中国共产党楚雄市鹿城街道工作委员会办公室", "中国共产党", "街道", "工作委员会办公室"),
            ("中共楚雄市鹿城街道党工委组织部", "中共", "街道", "党工委组织部"),
            ("中国共产党楚雄彝族自治州纪律检查委员会办公室", "中国共产党", "自治州", "纪律检查委员会办公室"),
            ("楚雄彝族自治州监察委员会办公室", "", "自治州", "监察委员会办公室"),
            ("云南省人大常委会办公厅", "", "省", "人大常委会办公厅"),
            ("云南省人大常委会法制工作委员会", "", "省", "人大常委会法制工作委员会"),
            ("云南省人民代表大会常务委员会办公厅", "", "省", "人民代表大会常务委员会办公厅"),
            ("云南省政协提案委员会", "", "省", "政协提案委员会"),
            ("中国人民政治协商会议云南省委员会办公厅", "中国人民政治协商会议", "省", "委员会办公厅"),
            ("云南省人民政府办公厅", "", "省", "人民政府办公厅"),
            ("共青团楚雄彝族自治州委员会办公室", "共青团", "自治州", "委员会办公室"),
            ("民盟云南省委员会办公室", "民盟", "省", "委员会办公室"),
            ("中国共产党大理白族自治州委员会办公室", "中国共产党", "自治州", "委员会办公室"),
        ];
        let haystack = feedback_orgs
            .iter()
            .map(|(o, _, _, _)| *o)
            .chain(["楚雄州", "楚雄彝族自治州", "大理州", "大理白族自治州"])
            .collect::<Vec<_>>()
            .join("\n");
        let mut gen = SyntheticGenerator::new(42, haystack);

        let cx_short = gen.generate("楚雄州", EntityCategory::Region, None, 0);
        let cx_full = gen.generate("楚雄彝族自治州", EntityCategory::Region, None, 0);
        let dl_short = gen.generate("大理州", EntityCategory::Region, None, 0);
        let dl_full = gen.generate("大理白族自治州", EntityCategory::Region, None, 0);
        let cx_base = cx_short.strip_suffix('州').expect("楚雄州 must end with 州");
        assert_eq!(
            cx_full,
            format!("{cx_base}自治州"),
            "楚雄州({cx_short}) and 楚雄彝族自治州({cx_full}) must share base"
        );
        assert!(!cx_full.contains("彝族"), "must not leak ethnic name: {cx_full}");
        let dl_base = dl_short.strip_suffix('州').expect("大理州 must end with 州");
        assert_eq!(
            dl_full,
            format!("{dl_base}自治州"),
            "大理州({dl_short}) and 大理白族自治州({dl_full}) must share base"
        );
        assert!(!dl_full.contains("白族"), "must not leak ethnic name: {dl_full}");

        for &(orig, expected_prefix, expected_region_suf, expected_tail) in &feedback_orgs {
            let tok = gen.generate(orig, EntityCategory::Org, None, 0);
            assert!(
                tok.starts_with(expected_prefix),
                "{orig} -> {tok}, expected prefix `{expected_prefix}`"
            );
            assert!(
                tok.ends_with(expected_tail),
                "{orig} -> {tok}, expected tail `{expected_tail}`"
            );
            let mid = tok
                .strip_prefix(expected_prefix)
                .unwrap()
                .strip_suffix(expected_tail)
                .unwrap();
            assert!(
                mid.ends_with(expected_region_suf),
                "{orig} -> {tok}, middle `{mid}` should end with `{expected_region_suf}`"
            );
            for leak in ["楚雄", "彝族", "大理", "白族", "云南", "昆明", "永仁", "五华", "鹿城"] {
                assert!(!tok.contains(leak), "{orig} leaked `{leak}`: {tok}");
            }
            for corp in ORG_BASE_POOL {
                assert!(!tok.contains(corp), "{orig} leaked into corporate pool `{corp}`: {tok}");
            }
            if orig.contains("楚雄") && !orig.contains("楚雄市") {
                assert!(
                    mid.starts_with(cx_base),
                    "{orig} -> {tok} must share 楚雄 base `{cx_base}`, got `{mid}`"
                );
            }
            if orig.contains("大理") {
                assert!(
                    mid.starts_with(dl_base),
                    "{orig} -> {tok} must share 大理 base `{dl_base}`, got `{mid}`"
                );
            }
        }
    }

    #[test]
    fn feedback_71_all_public_org_suffix_families_never_leak_to_corporate_pool() {
        let mut gen = SyntheticGenerator::new(17, String::new());
        let corp_set: HashSet<&str> = ORG_BASE_POOL.iter().copied().collect();

        for &suf in crate::redactor::public_org::tier2_body_only_depts() {
            let sample = format!("中共永仁县委{suf}");
            let detected = detect_org_suffix(&sample);
            assert!(
                matches!(detected, Some((_, OrgSuffixKind::Public))),
                "TIER2 suffix `{suf}` must map to Public in SYNTHETIC_ORG_SUFFIXES, got {detected:?}"
            );
            let tok = gen.generate(&format!("中国共产党云南省委员会{suf}"), EntityCategory::Org, None, 0);
            assert!(tok.starts_with("中国共产党") && tok.ends_with(suf), "bad structured gen for TIER2 `{suf}`: {tok}");
            assert!(!corp_set.iter().any(|c| tok.contains(c)), "corp leak for TIER2 `{suf}`: {tok}");
        }
        for &suf in crate::redactor::public_org::ccp_direct_organ_suffixes() {
            let sample = format!("云南省{suf}");
            let detected = detect_org_suffix(&sample);
            assert!(
                matches!(detected, Some((_, OrgSuffixKind::Public))),
                "CCP_DIRECT suffix `{suf}` must map to Public, got {detected:?}"
            );
        }
        for &suf in crate::redactor::public_org::elided_level_direct_organ_suffixes() {
            let sample = format!("云南省{suf}");
            let detected = detect_org_suffix(&sample);
            assert!(
                matches!(detected, Some((_, OrgSuffixKind::Public))),
                "ELIDED_LEVEL suffix `{suf}` must map to Public, got {detected:?}"
            );
        }
        for &(body, _) in crate::redactor::public_org::strong_gov_bodies() {
            let sample = format!("云南省{body}");
            let detected = detect_org_suffix(&sample);
            assert!(
                matches!(detected, Some((_, OrgSuffixKind::Public))),
                "STRONG_GOV_BODIES `{body}` must map to Public, got {detected:?}"
            );
        }
        // Dynamic Slot 4B compositional department must still decompose cleanly without suffix table entry.
        let comp = "中国共产党云南省委员会科技创新工作领导小组办公室";
        let comp_tok = gen.generate(comp, EntityCategory::Org, None, 0);
        assert!(
            comp_tok.starts_with("中国共产党")
                && comp_tok.ends_with("委员会科技创新工作领导小组办公室")
                && !comp_tok.contains("云南"),
            "dynamic Slot 4B failed: {comp_tok}"
        );
    }

    #[test]
    fn feedback_71_alias_group_and_keep_suffix_false_behavior() {
        let mut gen = SyntheticGenerator::new(
            31,
            "中国共产党楚雄彝族自治州委员会办公室\n中共楚雄州委办公室".to_string(),
        );
        let full = gen.generate("中国共产党楚雄彝族自治州委员会办公室", EntityCategory::Org, Some(9), 0);
        let short = gen.generate("中共楚雄州委办公室", EntityCategory::Org, Some(9), 1);
        assert!(
            full.starts_with("中国共产党") && full.ends_with("自治州委员会办公室"),
            "alias_group full lost structure: {full}"
        );
        assert!(
            short.starts_with("中共") && short.ends_with("州委办公室"),
            "alias_group short lost structure: {short}"
        );
        let full_base = full
            .strip_prefix("中国共产党")
            .unwrap()
            .strip_suffix("自治州委员会办公室")
            .unwrap();
        let short_base = short
            .strip_prefix("中共")
            .unwrap()
            .strip_suffix("州委办公室")
            .unwrap();
        assert_eq!(full_base, short_base, "alias group must align region base: {full} vs {short}");

        // keep_suffix = false must still completely hide prefix, region, body, and department.
        let hidden = gen.generate_with_suffix(
            "中国共产党楚雄彝族自治州委员会组织部",
            EntityCategory::Org,
            None,
            0,
            false,
        );
        assert!(hidden.ends_with("单位"), "expected strong privacy 单位 suffix: {hidden}");
        for leak in ["中国共产党", "中共", "楚雄", "彝族", "自治州", "委员会", "组织部"] {
            assert!(!hidden.contains(leak), "keep_suffix=false leaked `{leak}`: {hidden}");
        }
    }
}
