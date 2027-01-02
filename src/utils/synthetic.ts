// Offline reversible synthetic replacement, irreversible masking, and proportional amount scaling.
// Mirrors `src-tauri/src/redactor/synthetic.rs`.

import type { EntityCategory } from "../types";
import type { DateRuleOptions } from "./dateRules";
import {
  decomposeCorporateOrg,
  extractCorporateIndustry,
  extractKeptEntitySuffix,
} from "./entitySuffix";
import {
  nextCombinatorialName,
  nextCombinatorialPerson,
  BRAND_PARTS,
  COMPOUND_PARTS,
  PLACE_PARTS,
  PUBLIC_ORG_PARTS,
  ROAD_PARTS,
} from "./fakeNames";
import { nthFakeNumber, passesAChecksum } from "./fakeNumbers";
import { parsePublicOrgParts } from "./publicOrgRules";
import {
  canonicalRegionStemKey,
  findRegionRanges,
  splitRegionAtoms,
  type RegionAtom,
} from "./regionRules";

const PERSON_POOL = [
  "林致远", "沈知微", "顾明川", "周砚清", "许景行", "陆承泽", "苏念安", "程书瑶",
  "秦朗之", "何思源", "宋清和", "唐叙白", "江鹤鸣", "谢婉宁", "韩沐风", "傅临川",
  "梁晏如", "叶归舟", "方知节", "曹景曜", "彭清漪", "魏长风", "陶安澜", "姜云起",
  "孟令仪", "严修远", "段舒怀", "邵启明", "董文清", "任星河", "袁景山", "施明德",
  "卢青松", "夏承安", "钟疏桐", "邱慕白", "邹清晏", "熊景和", "薛知行", "雷鸣远",
];

const ASCII_PERSON_POOL = [
  "Alex Lin", "Claire Shen", "David Gu", "Hannah Zhou", "Kevin Xu",
  "Maya Lu", "Nathan Su", "Rachel Cheng", "Simon Qin", "Vivian He",
];

const ORG_BASE_POOL = [
  "启明智联", "远景华创", "瀚海数科", "澄观信安", "锦程云帆", "星耀智造",
  "朗润新能", "博雅慧通", "睿行精工", "天工智汇", "青岚光电", "恒远物联",
  "明德资管", "盛华新材", "景行软件", "清源环保", "融通数智", "嘉禾生物",
  "泰和精密", "宏图测绘", "领航科工", "聚力装备", "卓远咨询", "信达传感",
];

// 1:1 mirror of `NEUTRAL_CORP_BRAND_POOL` in `src-tauri/src/redactor/synthetic.rs`.
export const NEUTRAL_CORP_BRAND_POOL = [
  "启明", "远景", "瀚海", "澄观", "锦程", "星耀", "朗润", "博雅",
  "睿行", "天工", "青岚", "恒远", "明德", "盛华", "景行", "清源",
  "融通", "嘉禾", "泰和", "宏图", "领航", "聚力", "卓远", "信达",
  "瑞丰", "安泰", "华宇", "鸿达", "正和", "锦华", "鼎盛", "祥瑞",
];

export const PUBLIC_ORG_BASE_POOL = [
  "青桐", "白桦", "翠柏", "霜枫", "紫藤", "玉兰", "海棠", "银杉",
  "雪松", "金桂", "幽兰", "碧禾", "碧荷", "晴川", "暖阳", "星澜",
  "云杉", "竹影", "汀兰", "苇岸", "松涛", "柳岸", "桂香", "秋水",
];

type OrgSuffixKind = "corporate" | "public";

// Strictly sorted by character length descending (longest-first).
// Mirrored 1:1 with `src-tauri/src/redactor/synthetic.rs`.
export const SYNTHETIC_ORG_SUFFIXES: ReadonlyArray<readonly [string, OrgSuffixKind]> = [
  // 18 chars
  ["非公有制经济组织和社会组织工作委员会", "public"],
  // 14 chars
  ["网络安全和信息化委员会办公室", "public"],
  ["精神文明建设指导委员会办公室", "public"],
  // 13 chars
  ["党的建设工作领导小组办公室", "public"],
  // 12 chars
  ["妇幼保健计划生育服务中心", "public"],
  ["全面深化改革委员会办公室", "public"],
  ["全面依法治省委员会办公室", "public"],
  ["全面依法治市委员会办公室", "public"],
  ["全面依法治州委员会办公室", "public"],
  ["全面依法治县委员会办公室", "public"],
  ["全面依法治区委员会办公室", "public"],
  ["军民融合发展委员会办公室", "public"],
  // 11 chars
  ["人民代表大会常务委员会", "public"],
  ["国有资产监督管理委员会", "public"],
  ["教育工作领导小组秘书组", "public"],
  ["巡察工作领导小组办公室", "public"],
  ["巡视工作领导小组办公室", "public"],
  ["政务服务和大数据管理局", "public"],
  ["地方志编纂委员会办公室", "public"],
  ["农村工作领导小组办公室", "public"],
  ["人才工作领导小组办公室", "public"],
  // 10 chars
  ["人力资源和社会保障局", "public"],
  ["机构编制委员会办公室", "public"],
  ["国家安全委员会办公室", "public"],
  ["外事工作委员会办公室", "public"],
  ["人力资源和社会保障厅", "public"],
  ["农业农村综合服务中心", "public"],
  // 9 chars
  ["地方金融监督管理局", "public"],
  ["民族宗教事务委员会", "public"],
  ["省直机关工作委员会", "public"],
  ["市直机关工作委员会", "public"],
  ["州直机关工作委员会", "public"],
  ["县直机关工作委员会", "public"],
  ["区直机关工作委员会", "public"],
  ["直属机关工作委员会", "public"],
  ["巡视工作联络办公室", "public"],
  ["公共资源交易管理局", "public"],
  ["国防科技工业办公室", "public"],
  ["中小企业发展促进局", "public"],
  ["食品药品监督管理局", "public"],
  ["住房公积金管理中心", "public"],
  ["精神文明建设办公室", "public"],
  // 8 chars
  ["工程技术有限公司", "corporate"],
  ["信息科技有限公司", "corporate"],
  ["文化传媒有限公司", "corporate"],
  ["建设集团有限公司", "corporate"],
  ["投资集团有限公司", "corporate"],
  ["网络科技有限公司", "corporate"],
  ["社区卫生服务中心", "public"],
  ["疾病预防控制中心", "public"],
  ["公共资源交易中心", "public"],
  ["发展和改革委员会", "public"],
  ["自然资源和规划局", "public"],
  ["住房和城乡建设局", "public"],
  ["财经委员会办公室", "public"],
  ["审计委员会办公室", "public"],
  ["文化广电和旅游局", "public"],
  ["粮食和物资储备局", "public"],
  ["互联网信息办公室", "public"],
  ["无线电管理办公室", "public"],
  ["住房和城乡建设厅", "public"],
  ["行政管理干部学校", "public"],
  ["机关事务服务中心", "public"],
  ["社会保险事业中心", "public"],
  ["农业综合服务中心", "public"],
  ["社会保障服务中心", "public"],
  ["医疗保障服务中心", "public"],
  ["党史和文献研究室", "public"],
  ["党史地方志研究室", "public"],
  ["金融委员会办公室", "public"],
  ["科技委员会办公室", "public"],
  ["直机关工作委员会", "public"],
  // 7 chars
  ["医疗美容门诊部", "public"],
  ["社区卫生服务站", "public"],
  ["中西医结合医院", "public"],
  ["人民政府办公室", "public"],
  ["卫生健康委员会", "public"],
  ["纪律检查委员会", "public"],
  ["综合行政执法局", "public"],
  ["综合行政执法队", "public"],
  ["统一战线工作部", "public"],
  ["市场监督管理局", "public"],
  ["市场监督管理所", "public"],
  ["退役军人事务局", "public"],
  ["退役军人服务站", "public"],
  ["政务服务管理局", "public"],
  ["机关事务管理局", "public"],
  ["工业和信息化厅", "public"],
  ["工业和信息化局", "public"],
  ["120急救中心", "public"],
  ["民族宗教事务局", "public"],
  ["民族事务委员会", "public"],
  ["新闻出版广电局", "public"],
  ["文化广电旅游局", "public"],
  ["国家密码管理局", "public"],
  ["人民防空办公室", "public"],
  ["国防动员办公室", "public"],
  ["疾病预防控制局", "public"],
  ["药品监督管理局", "public"],
  ["搬迁安置办公室", "public"],
  ["扶贫开发办公室", "public"],
  ["金融工作办公室", "public"],
  ["地方金融管理局", "public"],
  ["台湾事务办公室", "public"],
  ["港澳事务办公室", "public"],
  ["地方民航发展局", "public"],
  ["地方铁路发展局", "public"],
  ["退役军人事务厅", "public"],
  ["综合治理办公室", "public"],
  ["督查专员办公室", "public"],
  ["台湾工作办公室", "public"],
  ["金融工作委员会", "public"],
  ["教育工作委员会", "public"],
  ["机关工作委员会", "public"],
  // 6 chars
  ["股份有限公司", "corporate"],
  ["有限责任公司", "corporate"],
  ["集团有限公司", "corporate"],
  ["科技有限公司", "corporate"],
  ["设备有限公司", "corporate"],
  ["咨询有限公司", "corporate"],
  ["实业有限公司", "corporate"],
  ["贸易有限公司", "corporate"],
  ["商贸有限公司", "corporate"],
  ["医药有限公司", "corporate"],
  ["药业有限公司", "corporate"],
  ["建设有限公司", "corporate"],
  ["投资有限公司", "corporate"],
  ["软件有限公司", "corporate"],
  ["发展有限公司", "corporate"],
  ["管理有限公司", "corporate"],
  ["会计师事务所", "corporate"],
  ["税务师事务所", "corporate"],
  ["农村商业银行", "corporate"],
  ["卫生服务中心", "public"],
  ["健康体检中心", "public"],
  ["精神卫生中心", "public"],
  ["职业病防治院", "public"],
  ["结核病防治所", "public"],
  ["文化和旅游厅", "public"],
  ["文化和旅游局", "public"],
  ["林业和草原局", "public"],
  ["发展和改革局", "public"],
  ["指挥部办公室", "public"],
  ["党群服务中心", "public"],
  ["政务服务中心", "public"],
  ["高级人民法院", "public"],
  ["中级人民法院", "public"],
  ["职业技术学院", "public"],
  ["中等职业学校", "public"],
  ["机要和保密局", "public"],
  ["省直机关工委", "public"],
  ["市直机关工委", "public"],
  ["州直机关工委", "public"],
  ["县直机关工委", "public"],
  ["区直机关工委", "public"],
  ["直属机关工委", "public"],
  ["教育和体育局", "public"],
  ["粮食和储备局", "public"],
  ["大数据管理局", "public"],
  ["无线电管理局", "public"],
  ["林业和草原厅", "public"],
  ["海洋和渔业局", "public"],
  ["海洋与渔业局", "public"],
  ["中医药管理局", "public"],
  ["防治艾滋病局", "public"],
  ["地方志办公室", "public"],
  ["社会主义学院", "public"],
  ["机关事务中心", "public"],
  ["就业服务中心", "public"],
  ["人民代表大会", "public"],
  // 5 chars
  ["中心支公司", "corporate"],
  ["律师事务所", "corporate"],
  ["妇幼保健院", "public"],
  ["精神病医院", "public"],
  ["传染病医院", "public"],
  ["肾脏病医院", "public"],
  ["乡镇卫生院", "public"],
  ["中心卫生院", "public"],
  ["医院东院区", "public"],
  ["医院西院区", "public"],
  ["医院南院区", "public"],
  ["医院北院区", "public"],
  ["医院新院区", "public"],
  ["医院老院区", "public"],
  ["农业农村厅", "public"],
  ["农业农村局", "public"],
  ["生态环境厅", "public"],
  ["生态环境局", "public"],
  ["应急管理厅", "public"],
  ["应急管理局", "public"],
  ["交通运输厅", "public"],
  ["交通运输局", "public"],
  ["科学技术厅", "public"],
  ["科学技术局", "public"],
  ["自然资源厅", "public"],
  ["自然资源局", "public"],
  ["自然资源所", "public"],
  ["卫生健康局", "public"],
  ["医疗保障局", "public"],
  ["市场监管局", "public"],
  ["市场监管所", "public"],
  ["行政审批局", "public"],
  ["社会工作部", "public"],
  ["政策研究室", "public"],
  ["教育体育厅", "public"],
  ["教育体育局", "public"],
  ["电力工程局", "public"],
  ["人大常委会", "public"],
  ["村民委员会", "public"],
  ["居民委员会", "public"],
  ["监察委员会", "public"],
  ["管理委员会", "public"],
  ["人民检察院", "public"],
  ["街道办事处", "public"],
  ["融媒体中心", "public"],
  ["党政办公室", "public"],
  ["烟草专卖局", "public"],
  ["邮政管理局", "public"],
  ["金融监管局", "public"],
  ["国家保密局", "public"],
  ["机要保密局", "public"],
  ["政法委员会", "public"],
  ["外事办公室", "public"],
  ["宗教事务局", "public"],
  ["广播电视局", "public"],
  ["新闻出版局", "public"],
  ["密码管理局", "public"],
  ["数据管理局", "public"],
  ["中小企业局", "public"],
  ["外国专家局", "public"],
  ["畜牧兽医局", "public"],
  ["乡村振兴局", "public"],
  ["知识产权局", "public"],
  ["投资促进局", "public"],
  ["招商引资局", "public"],
  ["史志办公室", "public"],
  ["侨务办公室", "public"],
  ["新闻办公室", "public"],
  ["金融办公室", "public"],
  ["口岸办公室", "public"],
  ["法制办公室", "public"],
  ["城市管理局", "public"],
  ["综合执法局", "public"],
  ["国家安全厅", "public"],
  ["广播电视台", "public"],
  ["乡村振兴办", "public"],
  ["皮肤病医院", "public"],
  ["党史研究室", "public"],
  ["依法治省办", "public"],
  ["依法治市办", "public"],
  ["依法治州办", "public"],
  ["依法治县办", "public"],
  ["依法治区办", "public"],
  ["军民融合办", "public"],
  ["文史研究馆", "public"],
  ["直机关工委", "public"],
  ["政协委员会", "public"],
  // 4 chars
  ["中心支行", "corporate"],
  ["连锁药房", "corporate"],
  ["股份公司", "corporate"],
  ["集团公司", "corporate"],
  ["有限公司", "corporate"],
  ["合伙企业", "corporate"],
  ["商业银行", "corporate"],
  ["发展银行", "corporate"],
  ["中医医院", "public"],
  ["人民医院", "public"],
  ["中心医院", "public"],
  ["附属医院", "public"],
  ["儿童医院", "public"],
  ["肿瘤医院", "public"],
  ["口腔医院", "public"],
  ["眼科医院", "public"],
  ["骨科医院", "public"],
  ["康复医院", "public"],
  ["专科医院", "public"],
  ["综合医院", "public"],
  ["民族医院", "public"],
  ["疾控中心", "public"],
  ["急救中心", "public"],
  ["体检中心", "public"],
  ["医疗中心", "public"],
  ["综治中心", "public"],
  ["中心血站", "public"],
  ["口腔诊所", "public"],
  ["中医诊所", "public"],
  ["村卫生室", "public"],
  ["村党支部", "public"],
  ["村党总支", "public"],
  ["人民政府", "public"],
  ["人民法院", "public"],
  ["纪委监委", "public"],
  ["服务中心", "public"],
  ["红十字会", "public"],
  ["行政学院", "public"],
  ["广播电台", "public"],
  ["附属中学", "public"],
  ["附属小学", "public"],
  ["实验中学", "public"],
  ["实验小学", "public"],
  ["初级中学", "public"],
  ["高级中学", "public"],
  ["中心小学", "public"],
  ["完全中学", "public"],
  ["职业中学", "public"],
  ["老干部局", "public"],
  ["机关工委", "public"],
  ["公务员局", "public"],
  ["中医药局", "public"],
  ["干部学院", "public"],
  ["税务分局", "public"],
  ["胸科医院", "public"],
  ["金融工委", "public"],
  ["教育工委", "public"],
  ["卫健工委", "public"],
  ["两新工委", "public"],
  ["行政公署", "public"],
  // 3 chars
  ["分公司", "corporate"],
  ["支公司", "corporate"],
  ["营业部", "corporate"],
  ["大药房", "corporate"],
  ["事务所", "corporate"],
  ["制药厂", "corporate"],
  ["公证处", "public"],
  ["日报社", "public"],
  ["晚报社", "public"],
  ["晨报社", "public"],
  ["早报社", "public"],
  ["商报社", "public"],
  ["时报社", "public"],
  ["杂志社", "public"],
  ["通讯社", "public"],
  ["中医院", "public"],
  ["藏医院", "public"],
  ["蒙医院", "public"],
  ["彝医院", "public"],
  ["卫生院", "public"],
  ["保健院", "public"],
  ["门诊部", "public"],
  ["卫生室", "public"],
  ["东院区", "public"],
  ["西院区", "public"],
  ["南院区", "public"],
  ["北院区", "public"],
  ["新院区", "public"],
  ["老院区", "public"],
  ["工程局", "public"],
  ["公安局", "public"],
  ["公安厅", "public"],
  ["财政局", "public"],
  ["财政厅", "public"],
  ["教育局", "public"],
  ["教育厅", "public"],
  ["民政局", "public"],
  ["民政厅", "public"],
  ["司法局", "public"],
  ["司法厅", "public"],
  ["审计局", "public"],
  ["审计厅", "public"],
  ["商务局", "public"],
  ["商务厅", "public"],
  ["税务局", "public"],
  ["统计局", "public"],
  ["水利局", "public"],
  ["水利厅", "public"],
  ["水务局", "public"],
  ["医保局", "public"],
  ["人社局", "public"],
  ["住建局", "public"],
  ["卫健委", "public"],
  ["卫健局", "public"],
  ["发改委", "public"],
  ["发改局", "public"],
  ["教体局", "public"],
  ["工信局", "public"],
  ["工信厅", "public"],
  ["科技局", "public"],
  ["科技厅", "public"],
  ["文旅局", "public"],
  ["文旅厅", "public"],
  ["林草局", "public"],
  ["城管局", "public"],
  ["国资委", "public"],
  ["气象局", "public"],
  ["地震局", "public"],
  ["信访局", "public"],
  ["数据局", "public"],
  ["交通局", "public"],
  ["统战部", "public"],
  ["政研室", "public"],
  ["财政所", "public"],
  ["派出所", "public"],
  ["司法所", "public"],
  ["供电所", "public"],
  ["税务所", "public"],
  ["社保所", "public"],
  ["皮防所", "public"],
  ["林业站", "public"],
  ["水利站", "public"],
  ["村委会", "public"],
  ["居委会", "public"],
  ["管委会", "public"],
  ["办事处", "public"],
  ["办公室", "public"],
  ["办公厅", "public"],
  ["委员会", "public"],
  ["指挥部", "public"],
  ["检察院", "public"],
  ["档案馆", "public"],
  ["总工会", "public"],
  ["工商联", "public"],
  ["社科联", "public"],
  ["图书馆", "public"],
  ["博物馆", "public"],
  ["文化馆", "public"],
  ["体育馆", "public"],
  ["电视台", "public"],
  ["出版社", "public"],
  ["基金会", "public"],
  ["研究院", "public"],
  ["设计院", "public"],
  ["研究所", "public"],
  ["幼儿园", "public"],
  ["保密局", "public"],
  ["机要局", "public"],
  ["政法委", "public"],
  ["网信办", "public"],
  ["编委办", "public"],
  ["巡察办", "public"],
  ["巡视办", "public"],
  ["深改办", "public"],
  ["国安办", "public"],
  ["财经办", "public"],
  ["外事办", "public"],
  ["审计办", "public"],
  ["党政办", "public"],
  ["党建办", "public"],
  ["金融办", "public"],
  ["科技办", "public"],
  ["体育局", "public"],
  ["民宗委", "public"],
  ["民宗局", "public"],
  ["广电局", "public"],
  ["版权局", "public"],
  ["粮食局", "public"],
  ["粮储局", "public"],
  ["能源局", "public"],
  ["档案局", "public"],
  ["人防办", "public"],
  ["国动办", "public"],
  ["农业局", "public"],
  ["林业局", "public"],
  ["渔业局", "public"],
  ["文物局", "public"],
  ["疾控局", "public"],
  ["药监局", "public"],
  ["扶贫办", "public"],
  ["总医院", "public"],
  ["文明办", "public"],
  ["改革办", "public"],
  ["人才办", "public"],
  ["督查室", "public"],
  ["研究室", "public"],
  ["秘书处", "public"],
  ["秘书组", "public"],
  ["组织部", "public"],
  ["宣传部", "public"],
  ["接待处", "public"],
  ["参事室", "public"],
  // 2 chars
  ["分行", "corporate"],
  ["支行", "corporate"],
  ["集团", "corporate"],
  ["银行", "corporate"],
  ["公司", "corporate"],
  ["药房", "corporate"],
  ["药店", "corporate"],
  ["医院", "public"],
  ["诊所", "public"],
  ["血站", "public"],
  ["分院", "public"],
  ["政府", "public"],
  ["法院", "public"],
  ["党委", "public"],
  ["纪委", "public"],
  ["监委", "public"],
  ["政协", "public"],
  ["人大", "public"],
  ["团委", "public"],
  ["妇联", "public"],
  ["残联", "public"],
  ["科协", "public"],
  ["文联", "public"],
  ["作协", "public"],
  ["侨联", "public"],
  ["党校", "public"],
  ["报社", "public"],
  ["中心", "public"],
  ["协会", "public"],
  ["学会", "public"],
  ["商会", "public"],
  ["大学", "public"],
  ["学院", "public"],
  ["中学", "public"],
  ["小学", "public"],
  ["学校", "public"],
  ["编办", "public"],
  ["侨办", "public"],
  ["附院", "public"],
  ["台办", "public"],
  ["外办", "public"],
  ["农办", "public"],
  // 1 chars
  ["局", "public"],
  ["厅", "public"],
  ["委", "public"],
  ["办", "public"],
  ["站", "public"],
  ["社", "public"],
  ["所", "public"],
  ["院", "public"],
  ["校", "public"],
  ["馆", "public"],
];

const PROJECT_POOL = [
  "青岚一期工程", "云帆智算项目", "晨曦平台计划", "启航数智工程",
  "星海二期项目", "明湖枢纽工程", "朗月升级计划", "景行示范项目",
];

export const REGION_BASE_POOL = [
  "清澜", "明湖", "云渚", "青松", "松林", "南汀", "东岚", "白鹭",
  "翠竹", "兰渚", "锦绣", "北渚", "枫林", "碧水", "银杏", "晨露",
  "烟波", "霜林", "霁月", "岚烟", "秋岚", "春汀", "苍松", "青萝",
  "碧岫", "丹枫", "素溪", "澄潭", "翠谷", "幽谷", "静川", "朗溪",
  "明汀", "晴岚", "霞湾", "霜渚", "梅坞", "桃溪", "杏林", "桐溪",
  "松坡", "杉谷", "樟溪", "桑渚", "菊坞", "兰汀", "鹤汀", "鹭洲",
  "雁渚", "鸥汀", "凤栖", "鹿鸣", "云岫", "风汀", "露华", "星汀",
  "月潭", "曦谷", "晚晴", "初霁", "微澜", "远岫", "浅湾", "深涧",
];

const REGION_SUFFIXES = [
  "高新技术产业开发区", "经济技术开发区", "特别行政区", "深度合作区", "街道办事处",
  "自治区", "自治州", "自治县", "自治旗",
  "高新区", "经开区", "示范区", "保税区", "自贸区", "新片区", "开发区", "民族乡", "民族镇",
  "新区", "特区", "林区", "地区", "街道", "社区", "苏木", "嘎查",
  "省", "市", "州", "县", "区", "盟", "旗", "镇", "乡", "村",
];

const SYNTHETIC_ORG_PREFIXES = [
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

const PERSON_TITLES = [
  "副局长", "副主任", "副书记", "副部长", "副处长", "副科长", "副院长", "检察官",
  "经理", "主任", "部长", "处长", "局长", "科长", "院长", "书记",
  "总工", "总监", "教授", "博士", "医生", "大夫", "律师", "法官",
  "先生", "女士", "小姐", "老师", "同志", "副总", "总",
];

const ADDRESS_POOL = [
  "青松路101号", "明湖大道208号", "云溪街88号", "晨光路56号",
  "星海北路312号", "翠竹南街19号", "兰溪路420号", "锦绣大道66号",
];

// Independent road/street stem pool strictly disjoint from all other pools.
// Mirrored 1:1 with `src-tauri/src/redactor/synthetic.rs`.
export const ROAD_BASE_POOL = [
  "清风", "弘文", "兴业", "建业", "德胜", "广安",
  "育才", "振华", "向阳", "迎宾", "滨河", "顺达",
  "福康", "宁远", "致和", "瑞兴", "宏业", "通达",
  "景明", "裕民", "昌盛", "永兴", "康宁", "汇泽",
];

export const ADDRESS_COMPOUND_BASE_POOL = [
  "景澜", "栖云", "望岳", "听风", "润泽", "瑞景",
  "御澜", "怡景", "书香", "翰林", "澜湾", "溪谷",
  "翠微", "梧桐", "芳华", "春晖", "映月", "临溪",
  "清韵", "逸景", "鸿禧", "熙和", "风华", "澄景",
];

// Strictly sorted by character length descending (longest-first).
// Mirrored 1:1 with `src-tauri/src/redactor/synthetic.rs`.
export const SYNTHETIC_ADDRESS_SUFFIXES: readonly string[] = [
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

export const SAFE_SCALE_FACTORS = [
  0.37, 0.43, 0.57, 0.63, 0.67, 0.73, 0.77,
  1.27, 1.33, 1.37, 1.43, 1.63, 1.73, 1.87, 2.13, 2.37,
];

export const AMOUNT_SCALE_UNIT = 10_000;
export const AMOUNT_SCALE_MIN_FIXED = 100;
export const AMOUNT_SCALE_MAX_FIXED = 10_000_000;

const EASY_GUESS_SCALE_FIXED = new Set<number>([
  1_000, // 0.1
  2_000, // 0.2
  2_500, // 0.25
  5_000, // 0.5
  20_000, // 2
  25_000, // 2.5
  30_000, // 3
  40_000, // 4
  50_000, // 5
  100_000, // 10
  200_000, // 20
  500_000, // 50
  1_000_000, // 100
  10_000_000, // 1000
]);

export function normalizeCustomScaleFixed(raw: number | null | undefined): number | null {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return null;
  if (raw < AMOUNT_SCALE_MIN_FIXED || raw > AMOUNT_SCALE_MAX_FIXED || raw === AMOUNT_SCALE_UNIT) {
    return null;
  }
  return raw;
}

export function fixedToScaleFactor(fixed: number | null | undefined): number | null {
  const norm = normalizeCustomScaleFixed(fixed);
  return norm === null ? null : norm / AMOUNT_SCALE_UNIT;
}

export function formatScaleFactor(factor: number): string {
  if (!Number.isFinite(factor)) return "";
  return factor.toFixed(4).replace(/\.?0+$/, "");
}

export type CustomScaleValidation =
  | { ok: true; fixed: number; factor: number; warning: string | null }
  | { ok: false; error: string };

export function validateCustomScaleInput(raw: string): CustomScaleValidation {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入缩放倍率（例如 0.67 或 1.5）" };
  }
  if (!/^\d+(?:\.\d{1,4})?$/.test(trimmed)) {
    return { ok: false, error: "仅支持正数，最多保留 4 位小数" };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) {
    return { ok: false, error: "倍率必须大于 0" };
  }
  const fixed = Math.round(num * AMOUNT_SCALE_UNIT);
  if (fixed === AMOUNT_SCALE_UNIT) {
    return {
      ok: false,
      error: "倍率为 1 时金额与原文完全一致，无法起到脱敏作用，请改用其他数值",
    };
  }
  if (fixed < AMOUNT_SCALE_MIN_FIXED || fixed > AMOUNT_SCALE_MAX_FIXED) {
    return {
      ok: false,
      error: "为防止金额归零或溢出，自定义倍率限制在 0.01 ~ 1000 之间",
    };
  }
  const factor = fixed / AMOUNT_SCALE_UNIT;
  const warning = EASY_GUESS_SCALE_FIXED.has(fixed)
    ? `提示：×${formatScaleFactor(factor)} 属于较易被人工反推的整倍数；若文件涉密较高，建议改用 0.67、1.37 等非整倍系数。`
    : null;
  return { ok: true, fixed, factor, warning };
}

export function hashStringsToSeed(items: string[]): number {
  let h = 2166136261 >>> 0;
  for (const s of items) {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= 0xff;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

const EXTENDED_SCALE_FACTORS = [1.17, 0.83, 1.47, 1.57, 0.47, 0.53, 1.83, 2.27];

export function chooseScaleFactor(seed: number): number {
  return SAFE_SCALE_FACTORS[Math.abs(seed) % SAFE_SCALE_FACTORS.length];
}

function isAsciiAlphaNum(ch: string | undefined): boolean {
  return !!ch && /^[0-9A-Za-z]$/.test(ch);
}

function isAsciiDigit(ch: string | undefined): boolean {
  return !!ch && /^[0-9]$/.test(ch);
}

/** Matches `restore::has_clean_token_boundary` in Rust for boundary-aligned corpus checks. */
export function hasCleanTokenBoundary(
  text: string,
  start: number,
  end: number,
  token: string
): boolean {
  const first = token.charAt(0);
  const last = token.charAt(token.length - 1);
  const prev = start > 0 ? text.charAt(start - 1) : "";
  const next = end < text.length ? text.charAt(end) : "";

  if (isAsciiAlphaNum(first)) {
    if (isAsciiAlphaNum(prev)) return false;
    if (isAsciiDigit(first) && (prev === "." || prev === ",") && start >= 2) {
      if (isAsciiDigit(text.charAt(start - 2))) return false;
    }
  }
  if (isAsciiAlphaNum(last)) {
    if (isAsciiAlphaNum(next)) return false;
    if (isAsciiDigit(last) && (next === "." || next === ",") && end + 1 < text.length) {
      if (isAsciiDigit(text.charAt(end + 1))) return false;
    }
  }
  return true;
}

export function hasStandaloneTokenInCorpus(haystack: string, token: string): boolean {
  if (!haystack || !token) return false;
  let idx = 0;
  while ((idx = haystack.indexOf(token, idx)) !== -1) {
    if (hasCleanTokenBoundary(haystack, idx, idx + token.length, token)) {
      return true;
    }
    idx += 1;
  }
  return false;
}

const AMOUNT_NUMBER_RE =
  /(?:[1-9]\d{0,2}(?:[ \u00A0\u202F\u2009]\d{3})+(?:\.\d+)?|\d+(?:,\d{3})*(?:\.\d+)?)/;

function detectAmountGroupSep(numStr: string): string | null {
  const m = /[, \u00A0\u202F\u2009]/.exec(numStr);
  return m ? m[0] : null;
}

function stripAmountGroupSeps(numStr: string): string {
  return numStr.replace(/[, \u00A0\u202F\u2009]/g, "");
}

export function chooseCollisionFreeScaleFactor(
  seed: number,
  seedOffset: number,
  amountTexts: string[],
  corpusHaystack: string
): number {
  const start = Math.abs((seed + (seedOffset >>> 0)) >>> 0) % SAFE_SCALE_FACTORS.length;
  const candidates: number[] = [];
  for (let i = 0; i < SAFE_SCALE_FACTORS.length; i += 1) {
    candidates.push(SAFE_SCALE_FACTORS[(start + i) % SAFE_SCALE_FACTORS.length]);
  }
  candidates.push(...EXTENDED_SCALE_FACTORS);

  const uniqueArabic = Array.from(
    new Set(amountTexts.filter((s) => AMOUNT_NUMBER_RE.test(s)))
  );
  if (uniqueArabic.length === 0) return candidates[0];

  for (const factor of candidates) {
    const seenScaled = new Set<string>();
    const ok = uniqueArabic.every((orig) => {
      const scaled =
        scaleAmountText(orig, factor) ?? scaleAmountTextWithMinPrecision(orig, factor, 4);
      if (!scaled || scaled === orig) return false;
      if (hasStandaloneTokenInCorpus(corpusHaystack, scaled)) return false;
      if (seenScaled.has(scaled)) return false;
      seenScaled.add(scaled);
      return true;
    });
    if (ok) return factor;
  }
  return candidates[0];
}

export function formatAliasSuffix(aliasSlot: number): string {
  if (aliasSlot <= 0) return "";
  let n = aliasSlot;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(97 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function formatWithGroupSep(intStr: string, sep: string): string {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

function formatScaledNumberWithPrecision(
  val: number,
  origDecimals: number,
  precision: number,
  trimTrailing: boolean,
  groupSep: string | null
): string {
  const pow = 10 ** precision;
  const rounded = Math.round(val * pow) / pow;
  let formatted = rounded.toFixed(precision);
  if ((origDecimals === 0 || trimTrailing) && formatted.includes(".")) {
    formatted = formatted.replace(/\.?0+$/, "");
  }
  if (groupSep !== null) {
    const [ip, fp] = formatted.split(".");
    formatted = fp !== undefined ? `${formatWithGroupSep(ip, groupSep)}.${fp}` : formatWithGroupSep(ip, groupSep);
  }
  return formatted;
}

function scaleAmountTextWithMinPrecision(
  orig: string,
  factor: number,
  minPrecision: number
): string | null {
  if (!Number.isFinite(factor) || factor <= 0) return null;
  const m = AMOUNT_NUMBER_RE.exec(orig);
  if (!m) return null;
  const numStr = m[0];
  const groupSep = detectAmountGroupSep(numStr);
  const clean = stripAmountGroupSeps(numStr);
  const dotIdx = clean.indexOf(".");
  const origDecimals = dotIdx >= 0 ? clean.length - dotIdx - 1 : 0;
  const val = Number(clean);
  if (!Number.isFinite(val) || val === 0) return null;
  const scaled = val * factor;
  if (!Number.isFinite(scaled) || scaled <= 0) return null;
  const precision =
    minPrecision > 0
      ? Math.min(Math.max(origDecimals, minPrecision), 6)
      : origDecimals > 0
      ? Math.min(origDecimals, 4)
      : 2;
  const pow = 10 ** precision;
  const rounded = Math.round(scaled * pow) / pow;
  if (!Number.isFinite(rounded) || rounded <= 0) return null;
  const formatted = formatScaledNumberWithPrecision(
    scaled,
    origDecimals,
    precision,
    minPrecision > origDecimals,
    groupSep
  );
  return `${orig.slice(0, m.index)}${formatted}${orig.slice(m.index + numStr.length)}`;
}

export function scaleAmountText(orig: string, factor: number): string | null {
  return scaleAmountTextWithMinPrecision(orig, factor, 0);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dayOfYear(year: number, month: number, day: number): number {
  const m = Math.max(1, Math.min(12, month));
  let doy = 0;
  for (let mm = 1; mm < m; mm += 1) doy += daysInMonth(year, mm);
  return doy + Math.max(1, Math.min(daysInMonth(year, m), day)) - 1;
}

function fromDayOfYear(year: number, doy: number): [number, number] {
  const diy = daysInYear(year);
  let rem = ((doy % diy) + diy) % diy;
  for (let mm = 1; mm <= 12; mm += 1) {
    const dim = daysInMonth(year, mm);
    if (rem < dim) return [mm, rem + 1];
    rem -= dim;
  }
  return [12, 31];
}

function modPos(a: number, m: number): number {
  return ((a % m) + m) % m;
}

const DOC_NO_YEAR_RE = /([〔\[【（\(﹝])((?:19|20)[0-9]{2})([〕\]】）\)﹞])/;

export function parseDocNoYearParts(
  orig: string
): { prefix: string; open: string; year: number; close: string; suffix: string } | null {
  const m = DOC_NO_YEAR_RE.exec(orig);
  if (!m) return null;
  return {
    prefix: orig.slice(0, m.index),
    open: m[1],
    year: Number(m[2]),
    close: m[3],
    suffix: orig.slice(m.index + m[0].length),
  };
}

export function formatDocNoPlaceholderKeepYear(
  orig: string,
  core: string,
  keepSuffix: boolean
): string | null {
  const parts = parseDocNoYearParts(orig);
  if (!parts) return null;
  const tail = keepSuffix && parts.suffix.trimEnd().endsWith("号") ? "号" : "";
  return `${core}${parts.open}${parts.year}${parts.close}${tail}`;
}

const DEFAULT_DATE_OPTS: DateRuleOptions = { year: true, month: true, day: true };

function shiftPartialYmd(
  y: number,
  m: number,
  d: number,
  opts: DateRuleOptions,
  yearShift: number,
  monthOffset: number,
  deltaDays: number,
  extraStep: number
): [number, number, number] | null {
  const mc = Math.max(1, Math.min(12, m));
  const dc = Math.max(1, Math.min(daysInMonth(y, mc), d));
  if (opts.year && opts.month && opts.day) {
    const baseY = y + yearShift;
    const cd = Math.max(1, Math.min(daysInMonth(baseY, mc), dc));
    return shiftCalendarDate(baseY, mc, cd, deltaDays + extraStep);
  }
  if (!opts.year && opts.month && opts.day) {
    const diy = daysInYear(y);
    if (Math.abs(extraStep) >= diy) return null;
    const doy = dayOfYear(y, mc, dc);
    const step = (deltaDays % Math.max(1, diy - 1)) + 1;
    const newDoy = modPos(doy + step + extraStep, diy);
    if (newDoy === doy) return null;
    const [nm, nd] = fromDayOfYear(y, newDoy);
    return [y, nm, nd];
  }
  if (!opts.year && !opts.month && opts.day) {
    const dim = daysInMonth(y, mc);
    if (Math.abs(extraStep) >= dim) return null;
    const shift = (deltaDays % Math.max(1, dim - 1)) + 1;
    const nd = modPos(dc - 1 + shift + extraStep, dim) + 1;
    if (nd === dc) return null;
    return [y, mc, nd];
  }
  if (opts.year && !opts.month && !opts.day) {
    if (mc === 2 && dc === 29) {
      let cur = y + yearShift;
      const dir = extraStep < 0 ? -1 : 1;
      const want = Math.abs(extraStep);
      let found = 0;
      for (let i = 0; i < 400; i += 1) {
        if (isLeapYear(cur) && cur !== y && cur >= 1900 && cur <= 2099) {
          if (found === want) return [cur, 2, 29];
          found += 1;
        }
        cur += dir;
      }
      return null;
    }
    const ny = y + yearShift + extraStep;
    if (ny === y || ny < 1900 || ny > 2099) return null;
    return [ny, mc, dc];
  }
  if (opts.month && !opts.day) {
    const yearStep = opts.year && Math.abs(extraStep) >= 12 ? Math.trunc(extraStep / 12) : 0;
    const ny = opts.year ? y + yearShift + yearStep : y;
    const validMonths: number[] = [];
    for (let mm = 1; mm <= 12; mm += 1) {
      if (daysInMonth(ny, mm) >= dc) validMonths.push(mm);
    }
    if (validMonths.length === 0) return null;
    if (!opts.year && Math.abs(extraStep) >= validMonths.length) return null;
    const origIdx = Math.max(0, validMonths.indexOf(mc));
    const baseOff = validMonths.length > 1 ? (monthOffset % (validMonths.length - 1)) + 1 : 0;
    const nm = validMonths[modPos(origIdx + baseOff + extraStep, validMonths.length)];
    if (!opts.year && nm === mc) return null;
    return [ny, nm, dc];
  }
  if (opts.year && !opts.month && opts.day) {
    const yearExtra = Math.trunc(extraStep / 28);
    const dayExtra = extraStep % 28;
    const ny = y + yearShift + yearExtra;
    if (ny === y || ny < 1900 || ny > 2099) return null;
    const dim = daysInMonth(ny, mc);
    const shift = (deltaDays % Math.max(1, dim - 1)) + 1;
    const nd = modPos(dc - 1 + shift + dayExtra, dim) + 1;
    if (nd === dc) return null;
    return [ny, mc, nd];
  }
  return null;
}

const DATE_YMD_CN_RE = /^(\d{4})([ \t\u3000]*)年([ \t\u3000]*)(\d{1,2}|元)([ \t\u3000]*)月([ \t\u3000]*)(\d{1,2})([ \t\u3000]*)([日号])$/;
const DATE_YMD_CN_NUM_RE = /^([一二][〇零○一二三四五六七八九]{3})([ \t\u3000]*)年([ \t\u3000]*)(十[一二]?|[一二三四五六七八九正元腊])([ \t\u3000]*)月([ \t\u3000]*)(三十一?|初十|[一二]?十[一二三四五六七八九]?|廿[一二三四五六七八九]?|初?[一二三四五六七八九])([ \t\u3000]*)([日号])$/;
const DATE_YMD_SEP_RE = /^(\d{4})([-/.])(\d{1,2})([-/.])(\d{1,2})$/;
const DATE_YMD_COMPACT_RE = /^((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/;
const DATE_YEAR_LAST_RE = /^(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})$/;
const DATE_YM_CN_RE = /^(\d{4})([ \t\u3000]*)年([ \t\u3000]*)(\d{1,2}|元)([ \t\u3000]*)月$/;
const DATE_YM_CN_NUM_RE = /^([一二][〇零○一二三四五六七八九]{3})([ \t\u3000]*)年([ \t\u3000]*)(十[一二]?|[一二三四五六七八九正元腊])([ \t\u3000]*)月$/;
const DATE_YM_SEP_RE = /^(\d{4})([-/.])(\d{1,2})$/;
const DATE_MD_CN_RE = /^(\d{1,2})([ \t\u3000]*)月([ \t\u3000]*)(\d{1,2})([ \t\u3000]*)([日号])$/;

export function formatPartialDatePlaceholder(
  orig: string,
  opts: DateRuleOptions,
  keepSuffix: boolean,
  makeCore: (code: string) => string
): string | null {
  let m = DATE_YMD_CN_RE.exec(orig) ?? DATE_YMD_CN_NUM_RE.exec(orig);
  if (m) {
    const [, y, ws1, ws2, mon, ws3, ws4, d, ws5, suf] = m;
    if (!opts.year && opts.month && opts.day) {
      return `${y}${ws1}年${ws2}${makeCore("日")}${keepSuffix ? suf : ""}`;
    }
    if (!opts.year && !opts.month && opts.day) {
      return `${y}${ws1}年${ws2}${mon}${ws3}月${ws4}${makeCore("日")}${keepSuffix ? suf : ""}`;
    }
    if (opts.year && !opts.month && !opts.day) {
      return `${makeCore("年")}${keepSuffix ? "年" : ""}${ws2}${mon}${ws3}月${ws4}${d}${ws5}${suf}`;
    }
    if (opts.year && opts.month && !opts.day) {
      return `${makeCore("日")}${keepSuffix ? "月" : ""}${ws4}${d}${ws5}${suf}`;
    }
    if (!opts.year && opts.month && !opts.day) {
      return `${y}${ws1}年${ws2}${makeCore("月")}${keepSuffix ? "月" : ""}${ws4}${d}${ws5}${suf}`;
    }
    return null;
  }
  m = DATE_YMD_SEP_RE.exec(orig);
  if (m) {
    const [, y, sep1, mon, sep2, d] = m;
    if (!opts.year && opts.month && opts.day) return `${y}${sep1}${makeCore("日")}`;
    if (!opts.year && !opts.month && opts.day) return `${y}${sep1}${mon}${sep2}${makeCore("日")}`;
    if (opts.year && !opts.month && !opts.day) return `${makeCore("年")}${sep1}${mon}${sep2}${d}`;
    if (opts.year && opts.month && !opts.day) return `${makeCore("日")}${sep2}${d}`;
    if (!opts.year && opts.month && !opts.day) return `${y}${sep1}${makeCore("月")}${sep2}${d}`;
    return null;
  }
  m = DATE_YMD_COMPACT_RE.exec(orig);
  if (m) {
    const [, y, mon, d] = m;
    if (!opts.year && opts.month && opts.day) return `${y}${makeCore("日")}`;
    if (!opts.year && !opts.month && opts.day) return `${y}${mon}${makeCore("日")}`;
    if (opts.year && !opts.month && !opts.day) return `${makeCore("年")}${mon}${d}`;
    if (opts.year && opts.month && !opts.day) return `${makeCore("日")}${d}`;
    if (!opts.year && opts.month && !opts.day) return `${y}${makeCore("月")}${d}`;
    return null;
  }
  m = DATE_YEAR_LAST_RE.exec(orig);
  if (m) {
    const [, p1, p2, y] = m;
    if (!opts.year && opts.month && opts.day) return `${makeCore("日")}/${y}`;
    if (!opts.year && !opts.month && opts.day) return `${makeCore("日")}/${p2}/${y}`;
    if (opts.year && !opts.month && !opts.day) return `${p1}/${p2}/${makeCore("年")}`;
    if (opts.year && opts.month && !opts.day) return `${p1}/${makeCore("日")}`;
    if (!opts.year && opts.month && !opts.day) return `${p1}/${makeCore("月")}/${y}`;
    return null;
  }
  m = DATE_YM_CN_RE.exec(orig) ?? DATE_YM_CN_NUM_RE.exec(orig);
  if (m) {
    const [, y, ws1, ws2, mon, ws3] = m;
    if (!opts.year && opts.month) return `${y}${ws1}年${ws2}${makeCore("月")}${keepSuffix ? "月" : ""}`;
    if (opts.year && !opts.month) return `${makeCore("年")}${keepSuffix ? "年" : ""}${ws2}${mon}${ws3}月`;
    return null;
  }
  m = DATE_YM_SEP_RE.exec(orig);
  if (m) {
    const [, y, sep, mon] = m;
    if (!opts.year && opts.month) return `${y}${sep}${makeCore("月")}`;
    if (opts.year && !opts.month) return `${makeCore("年")}${sep}${mon}`;
    return null;
  }
  m = DATE_MD_CN_RE.exec(orig);
  if (m) {
    const [, mon, ws1, ws2, d, ws3, suf] = m;
    if (!opts.month && opts.day) return `${mon}${ws1}月${ws2}${makeCore("日")}${keepSuffix ? suf : ""}`;
    if (opts.month && !opts.day) return `${makeCore("月")}${keepSuffix ? "月" : ""}${ws2}${d}${ws3}${suf}`;
    return null;
  }
  return null;
}

function shiftCalendarDate(year: number, month: number, day: number, deltaDays: number): [number, number, number] {
  const dt = new Date(Date.UTC(year, Math.max(0, month - 1), day));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
}

function shiftYearMonth(year: number, month: number, deltaMonths: number): [number, number] {
  const m = Math.max(1, Math.min(12, month));
  const total = year * 12 + (m - 1) + deltaMonths;
  const ny = Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  return [ny, nm];
}

const CN_DIGIT_MAP: Record<string, number> = {
  "〇": 0, "零": 0, "○": 0,
  "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
};

function parseCnYear(s: string): [number, string] | null {
  const chars = Array.from(s);
  if (chars.length !== 4) return null;
  let val = 0;
  let zeroChar = "〇";
  for (const ch of chars) {
    if (ch === "〇" || ch === "零" || ch === "○") zeroChar = ch;
    const d = CN_DIGIT_MAP[ch];
    if (d === undefined) return null;
    val = val * 10 + d;
  }
  return val >= 1900 && val <= 2099 ? [val, zeroChar] : null;
}

function formatCnYear(year: number, zeroChar: string): string | null {
  if (year < 1000 || year > 9999) return null;
  const digits = [zeroChar, "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  return String(year)
    .padStart(4, "0")
    .split("")
    .map((c) => digits[Number(c)])
    .join("");
}

function extractCorpusYears(corpus: string): Set<number> {
  const years = new Set<number>();
  const digitRuns = corpus.match(/\d+/g) ?? [];
  for (const run of digitRuns) {
    if (run.length === 4) {
      const y = Number(run);
      if (y >= 1900 && y <= 2099) years.add(y);
    } else if (run.length === 8) {
      const y = Number(run.slice(0, 4));
      const m = Number(run.slice(4, 6));
      const d = Number(run.slice(6, 8));
      if (y >= 1900 && y <= 2099 && m >= 1 && m <= 12 && d >= 1 && d <= 31) years.add(y);
    }
  }
  const cnMatches = corpus.match(/[一二][〇零○一二三四五六七八九]{3}[ \t\u3000]*年/g) ?? [];
  for (const m of cnMatches) {
    const parsed = parseCnYear(Array.from(m).slice(0, 4).join(""));
    if (parsed) years.add(parsed[0]);
  }
  return years;
}

function chooseSafeYearShift(seed: number, corpusYears: Set<number>): number {
  const primary = [-3, -4, 3, -5, 4, -2, 5];
  const rot = Math.abs(seed) % primary.length;
  const candidates: number[] = [];
  for (let i = 0; i < primary.length; i += 1) {
    candidates.push(primary[(rot + i) % primary.length]);
  }
  candidates.push(2);
  for (let mag = 6; mag <= 40; mag += 1) {
    candidates.push(-mag, mag);
  }
  if (corpusYears.size === 0) return candidates[0];
  const yearList = Array.from(corpusYears);
  for (const delta of candidates) {
    if (yearList.every((y) => !corpusYears.has(y + delta) && y + delta >= 2000 && y + delta <= 2049)) {
      return delta;
    }
  }
  for (const delta of candidates) {
    if (yearList.every((y) => !corpusYears.has(y + delta) && y + delta >= 1950 && y + delta <= 2099)) {
      return delta;
    }
  }
  for (let mag = 1; mag <= 200; mag += 1) {
    for (const delta of [-mag, mag]) {
      if (yearList.every((y) => !corpusYears.has(y + delta))) return delta;
    }
  }
  return -3;
}

function dateStepForAttempt(attempt: number): number {
  if (attempt === 0) return 0;
  const mag = Math.floor((attempt + 1) / 2);
  return attempt % 2 === 1 ? mag : -mag;
}

function shiftSyntheticDateStep(
  orig: string,
  opts: DateRuleOptions,
  yearShift: number,
  monthOffset: number,
  deltaDays: number,
  extraStep: number,
): string | null {
  let m = DATE_YMD_CN_RE.exec(orig);
  if (m) {
    const isYuan = m[4] === "元";
    const mon = isYuan ? 1 : Number(m[4]);
    const shifted = shiftPartialYmd(Number(m[1]), mon, Number(m[7]), opts, yearShift, monthOffset, deltaDays, extraStep);
    if (!shifted) return null;
    const [ny, nm, nd] = shifted;
    const ms = isYuan && nm === 1 ? "元" : !isYuan && m[4].length === 2 ? String(nm).padStart(2, "0") : String(nm);
    const ds = m[7].length === 2 ? String(nd).padStart(2, "0") : String(nd);
    return `${ny}${m[2]}年${m[3]}${ms}${m[5]}月${m[6]}${ds}${m[8]}${m[9]}`;
  }
  m = DATE_YMD_SEP_RE.exec(orig);
  if (m) {
    const shifted = shiftPartialYmd(Number(m[1]), Number(m[3]), Number(m[5]), opts, yearShift, monthOffset, deltaDays, extraStep);
    if (!shifted) return null;
    const [ny, nm, nd] = shifted;
    const ms = m[3].length === 2 ? String(nm).padStart(2, "0") : String(nm);
    const ds = m[5].length === 2 ? String(nd).padStart(2, "0") : String(nd);
    return `${ny}${m[2]}${ms}${m[4]}${ds}`;
  }
  m = DATE_YMD_COMPACT_RE.exec(orig);
  if (m) {
    const shifted = shiftPartialYmd(Number(m[1]), Number(m[2]), Number(m[3]), opts, yearShift, monthOffset, deltaDays, extraStep);
    if (!shifted) return null;
    const [ny, nm, nd] = shifted;
    return `${String(ny).padStart(4, "0")}${String(nm).padStart(2, "0")}${String(nd).padStart(2, "0")}`;
  }
  m = DATE_YEAR_LAST_RE.exec(orig);
  if (m) {
    const p1 = Number(m[1]);
    const p2 = Number(m[2]);
    const y = Number(m[3]);
    const dmOrder = p2 <= 12;
    const shifted = shiftPartialYmd(y, dmOrder ? p2 : p1, dmOrder ? p1 : p2, opts, yearShift, monthOffset, deltaDays, extraStep);
    if (!shifted) return null;
    const [ny, nm, nd] = shifted;
    const out1 = dmOrder ? nd : nm;
    const out2 = dmOrder ? nm : nd;
    const s1 = m[1].length === 2 ? String(out1).padStart(2, "0") : String(out1);
    const s2 = m[2].length === 2 ? String(out2).padStart(2, "0") : String(out2);
    return `${s1}/${s2}/${ny}`;
  }
  m = DATE_YM_CN_RE.exec(orig);
  if (m) {
    const y = Number(m[1]);
    const isYuan = m[4] === "元";
    const mon = isYuan ? 1 : Number(m[4]);
    let ny = y;
    let nm = mon;
    if (opts.year && opts.month) {
      [ny, nm] = shiftYearMonth(y + yearShift, mon, extraStep);
    } else if (!opts.year && opts.month) {
      if (Math.abs(extraStep) >= 12) return null;
      nm = modPos(mon - 1 + monthOffset + extraStep, 12) + 1;
      if (nm === mon) return null;
    } else if (opts.year && !opts.month) {
      ny = y + yearShift + extraStep;
      if (ny === y) return null;
    } else {
      return null;
    }
    const ms = isYuan && nm === 1 ? "元" : !isYuan && m[4].length === 2 ? String(nm).padStart(2, "0") : String(nm);
    return `${ny}${m[2]}年${m[3]}${ms}${m[5]}月`;
  }
  m = DATE_YM_SEP_RE.exec(orig);
  if (m) {
    const y = Number(m[1]);
    const mon = Number(m[3]);
    let ny = y;
    let nm = mon;
    if (opts.year && opts.month) {
      [ny, nm] = shiftYearMonth(y + yearShift, mon, extraStep);
    } else if (!opts.year && opts.month) {
      if (Math.abs(extraStep) >= 12) return null;
      nm = modPos(mon - 1 + monthOffset + extraStep, 12) + 1;
      if (nm === mon) return null;
    } else if (opts.year && !opts.month) {
      ny = y + yearShift + extraStep;
      if (ny === y) return null;
    } else {
      return null;
    }
    const ms = m[3].length === 2 ? String(nm).padStart(2, "0") : String(nm);
    return `${ny}${m[2]}${ms}`;
  }
  m = /^(\d{4})([ \t\u3000]*[-—–~～至到]+[ \t\u3000]*)(\d{4})([ \t\u3000]*)年$/.exec(orig);
  if (m) {
    return `${Number(m[1]) + yearShift + extraStep}${m[2]}${Number(m[3]) + yearShift + extraStep}${m[4]}年`;
  }
  m = /^(\d{4})([ \t\u3000]*)年$/.exec(orig);
  if (m) {
    return `${Number(m[1]) + yearShift + extraStep}${m[2]}年`;
  }
  m = /^([一二][〇零○一二三四五六七八九]{3})([ \t\u3000]*)年$/.exec(orig);
  if (m) {
    const parsed = parseCnYear(m[1]);
    if (!parsed) return null;
    const cn = formatCnYear(parsed[0] + yearShift + extraStep, parsed[1]);
    return cn ? `${cn}${m[2]}年` : null;
  }
  m = DATE_MD_CN_RE.exec(orig);
  if (m) {
    const mon = Math.max(1, Math.min(12, Number(m[1])));
    const rawD = Number(m[4]);
    const refY = mon === 2 && rawD === 29 ? 2024 : 2023;
    const shifted = shiftPartialYmd(
      refY,
      mon,
      rawD,
      { year: false, month: opts.month, day: opts.day },
      0,
      monthOffset,
      deltaDays,
      extraStep
    );
    if (!shifted) return null;
    const [, nm, nd] = shifted;
    const ms = m[1].length === 2 ? String(nm).padStart(2, "0") : String(nm);
    const ds = m[4].length === 2 ? String(nd).padStart(2, "0") : String(nd);
    return `${ms}${m[2]}月${m[3]}${ds}${m[5]}${m[6]}`;
  }
  if (opts.year && /(?:19\d{2}|20\d{2})/.test(orig)) {
    const shifted = orig.replace(/(19\d{2}|20\d{2})/g, (match) =>
      String(Number(match) + yearShift + extraStep),
    );
    if (shifted !== orig) return shifted;
  }
  return null;
}

const ALL_HAN_RE = /^[\u4e00-\u9fa5]+$/;

function extractSpecialtyHospitalSuffix(trimmed: string): string | null {
  if (!trimmed.endsWith("医院")) return null;
  const beforeHosp = trimmed.slice(0, -2);
  const len = beforeHosp.length;
  if (len === 0) return null;
  const lastCh = beforeHosp.charAt(len - 1);
  if (lastCh === "病") {
    for (let modLen = 3; modLen >= 1; modLen -= 1) {
      if (len >= 2 + modLen + 1) {
        const startPos = len - 1 - modLen;
        const modifier = beforeHosp.slice(startPos, len - 1);
        if (ALL_HAN_RE.test(modifier)) {
          return trimmed.slice(startPos);
        }
      }
    }
  } else if (lastCh === "科") {
    for (let modLen = 2; modLen >= 1; modLen -= 1) {
      if (len >= 2 + modLen + 1) {
        const startPos = len - 1 - modLen;
        const modifier = beforeHosp.slice(startPos, len - 1);
        if (ALL_HAN_RE.test(modifier)) {
          return trimmed.slice(startPos);
        }
      }
    }
  }
  return null;
}

function detectOrgSuffix(orig: string): readonly [string, OrgSuffixKind] | null {
  const trimmed = orig.trim();
  for (const [suf, kind] of SYNTHETIC_ORG_SUFFIXES) {
    if (trimmed.endsWith(suf)) {
      const stem = trimmed.slice(0, -suf.length);
      if (Array.from(suf).length === 1 && Array.from(stem).length < 2) {
        continue;
      }
      if (suf === "医院") {
        const spec = extractSpecialtyHospitalSuffix(trimmed);
        if (spec) return [spec, "public"];
      }
      return [suf, kind];
    }
  }
  return null;
}

function detectRegionSuffix(orig: string): string | null {
  const trimmed = orig.trim();
  for (const suf of REGION_SUFFIXES) {
    if (trimmed.endsWith(suf)) {
      const stem = trimmed.slice(0, -suf.length);
      if (Array.from(stem).length >= 1) {
        return suf;
      }
    }
  }
  return null;
}

function detectAddressSuffix(orig: string): string | null {
  const trimmed = orig.trim();
  for (const suf of SYNTHETIC_ADDRESS_SUFFIXES) {
    if (trimmed.endsWith(suf)) {
      const stem = trimmed.slice(0, -suf.length);
      if (Array.from(stem).length >= 2) {
        return suf;
      }
    }
  }
  return null;
}

const ROAD_HOUSE_PREFIX_RE = /(?:路|街|大道|巷|弄|胡同)[0-9]{1,5}(?:-[0-9]{1,4})?(?:号院|号|弄)/;

function hasRoadHousePrefix(orig: string): boolean {
  return ROAD_HOUSE_PREFIX_RE.test(orig);
}

const EMPTY_WHITELIST: ReadonlySet<string> = new Set();

const GRASSROOTS_STRUCTURAL_SUFFIXES = [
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
] as const;

const LEADING_REGION_SEG_RE =
  /^([\u4e00-\u9fa5]{2,8}?)(高新技术产业开发区|经济技术开发区|特别行政区|深度合作区|街道办事处|自治区|自治州|自治县|自治旗|高新区|经开区|示范区|保税区|自贸区|新片区|开发区|民族乡|民族镇|新区|特区|林区|地区|街道|苏木|省|市|州|盟|县|区|旗|镇|乡)/;

function suffixAdminLevelHint(suf: string): number {
  switch (suf) {
    case "省":
    case "自治区":
    case "特别行政区":
      return 1;
    case "自治州":
    case "州":
    case "盟":
    case "地区":
    case "市":
      return 2;
    case "自治县":
    case "自治旗":
    case "高新技术产业开发区":
    case "经济技术开发区":
    case "深度合作区":
    case "高新区":
    case "经开区":
    case "示范区":
    case "保税区":
    case "自贸区":
    case "新片区":
    case "开发区":
    case "新区":
    case "特区":
    case "林区":
    case "县":
    case "区":
    case "旗":
      return 3;
    case "街道办事处":
    case "民族乡":
    case "民族镇":
    case "街道":
    case "镇":
    case "乡":
    case "苏木":
      return 4;
    default:
      return 5;
  }
}

function extractLeadingRegionAtoms(s: string): { atoms: RegionAtom[]; rest: string } | null {
  const regSpans = findRegionRanges(
    s,
    { admin: true, town: true, mergeAdjacent: true },
    EMPTY_WHITELIST
  )
    .filter((sp) => sp.start === 0 && sp.end < s.length)
    .sort((a, b) => b.end - a.end);

  for (const sp of regSpans) {
    const atoms = splitRegionAtoms(s.slice(0, sp.end));
    if (atoms) {
      return { atoms, rest: s.slice(sp.end) };
    }
  }

  const atoms: RegionAtom[] = [];
  let cursor = 0;
  let lastLevel = 0;
  while (cursor < s.length) {
    const rest = s.slice(cursor);
    const m = LEADING_REGION_SEG_RE.exec(rest);
    if (!m) break;
    const full = m[0];
    const stem = m[1];
    const suf = m[2];
    if (cursor + full.length >= s.length) break;
    if (
      suf === "区" &&
      (stem.endsWith("小") ||
        stem.endsWith("社") ||
        stem.endsWith("园") ||
        stem.endsWith("片") ||
        stem.endsWith("院"))
    ) {
      break;
    }
    const lvl = suffixAdminLevelHint(suf);
    if (lvl <= lastLevel) break;
    atoms.push({ full, stem, suffix: suf, level: lvl });
    lastLevel = lvl;
    cursor += full.length;
  }
  return atoms.length > 0 ? { atoms, rest: s.slice(cursor) } : null;
}

interface DecomposedGrassrootsOrg {
  regionAtoms: RegionAtom[];
  localName: string;
  suffix: string;
}

function decomposeGrassrootsOrg(orig: string): DecomposedGrassrootsOrg | null {
  const trimmed = orig.trim();
  let beforeSuf: string | null = null;
  let suffix = "";
  for (const suf of GRASSROOTS_STRUCTURAL_SUFFIXES) {
    if (trimmed.endsWith(suf)) {
      beforeSuf = trimmed.slice(0, -suf.length);
      suffix = suf;
      break;
    }
  }
  if (!beforeSuf) return null;
  const lead = extractLeadingRegionAtoms(beforeSuf);
  if (lead && lead.rest.length > 0) {
    return { regionAtoms: lead.atoms, localName: lead.rest, suffix };
  }
  if (detectAddressSuffix(beforeSuf) !== null) {
    return { regionAtoms: [], localName: beforeSuf, suffix };
  }
  return null;
}

interface RoadPart {
  roadFull: string;
  roadSuffix: string;
  houseNum: string;
  branchNum: string | null;
  houseSuffix: string;
  subNum: string | null;
}

interface CompoundPart {
  full: string;
  suffix: string;
}

interface UnitSegment {
  leadingSpace: string;
  code: string;
  branchCode: string | null;
  unitSuffix: string;
}

interface DecomposedAddress {
  regionAtoms: RegionAtom[];
  road: RoadPart | null;
  compound: CompoundPart | null;
  units: UnitSegment[];
}

const ADDRESS_ROAD_SLOT_RE =
  /^([\u4e00-\u9fa5]{1,12}?)(东路|西路|南路|北路|中路|大道|大街|东街|西街|南街|北街|胡同|路|街|巷|弄)([0-9]{1,5})(?:-([0-9]{1,4}))?(号院|号|弄)(?:附([0-9]{1,4})号)?/;
const ADDRESS_UNIT_TAIL_RE =
  /(?:[ ]?(?:[0-9]{1,5}|[A-Za-z][0-9A-Za-z]?)(?:-[0-9A-Za-z]{1,4})?(?:期|区|号院|号楼|栋|幢|座|单元|层|楼|F|f|室|号)){1,6}$/;
const ADDRESS_UNIT_SEG_RE =
  /([ ]?)([0-9]{1,5}|[A-Za-z][0-9A-Za-z]?)(?:-([0-9A-Za-z]{1,4}))?(期|区|号院|号楼|栋|幢|座|单元|层|楼|F|f|室|号)/g;

function decomposeAddress(orig: string): DecomposedAddress | null {
  const trimmed = orig.trim();
  if (!trimmed) return null;

  const lead = extractLeadingRegionAtoms(trimmed);
  const regionAtoms = lead ? lead.atoms : [];
  const afterRegion = lead ? lead.rest : trimmed;

  let road: RoadPart | null = null;
  let afterRoad = afterRegion;
  const roadMatch = ADDRESS_ROAD_SLOT_RE.exec(afterRegion);
  if (roadMatch) {
    road = {
      roadFull: `${roadMatch[1]}${roadMatch[2]}`,
      roadSuffix: roadMatch[2],
      houseNum: roadMatch[3],
      branchNum: roadMatch[4] ?? null,
      houseSuffix: roadMatch[5],
      subNum: roadMatch[6] ?? null,
    };
    afterRoad = afterRegion.slice(roadMatch[0].length);
  }

  let compoundSlice = afterRoad;
  const units: UnitSegment[] = [];
  const unitTailMatch = ADDRESS_UNIT_TAIL_RE.exec(afterRoad);
  if (unitTailMatch) {
    compoundSlice = afterRoad.slice(0, unitTailMatch.index);
    const tail = unitTailMatch[0];
    ADDRESS_UNIT_SEG_RE.lastIndex = 0;
    let segMatch: RegExpExecArray | null;
    while ((segMatch = ADDRESS_UNIT_SEG_RE.exec(tail)) !== null) {
      units.push({
        leadingSpace: segMatch[1],
        code: segMatch[2],
        branchCode: segMatch[3] ?? null,
        unitSuffix: segMatch[4],
      });
    }
  }

  let compound: CompoundPart | null = null;
  if (compoundSlice.length > 0) {
    const suf = detectAddressSuffix(compoundSlice);
    if (!suf) return null;
    compound = { full: compoundSlice, suffix: suf };
  }

  if (regionAtoms.length === 0 && !road && !compound && units.length === 0) {
    return null;
  }
  return { regionAtoms, road, compound, units };
}

function fnv1aHash(seed: number, orig: string, salt: string): number {
  let h = (2166136261 ^ (seed >>> 0)) >>> 0;
  for (let i = 0; i < orig.length; i++) {
    h ^= orig.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= 0xff;
  h = Math.imul(h, 16777619) >>> 0;
  for (let i = 0; i < salt.length; i++) {
    h ^= salt.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function fakeDigitsPreservingScale(seed: number, orig: string, salt: string): string {
  const origVal = Number.parseInt(orig, 10) || 0;
  const h = fnv1aHash(seed, orig, salt);
  const digits = orig.length;

  const pickInRange = (lo: number, hi: number): number => {
    const span = hi - lo + 1;
    let cand = lo + (h % span);
    if (cand === origVal) {
      cand = lo + ((cand - lo + 1) % span);
    }
    return cand;
  };

  if (salt === "室" && digits === 3) {
    const floor = 1 + (h % 9);
    const room = 1 + (Math.floor(h / 9) % 8);
    let cand = floor * 100 + room;
    if (cand === origVal) {
      cand = ((floor % 9) + 1) * 100 + ((room % 8) + 1);
    }
    return String(cand);
  }
  if (salt === "室" && digits >= 4) {
    const floor = 10 + (h % 18);
    const room = 1 + (Math.floor(h / 18) % 8);
    let cand = floor * 100 + room;
    if (cand === origVal) {
      cand = (10 + ((floor - 10 + 1) % 18)) * 100 + ((room % 8) + 1);
    }
    return String(cand);
  }
  if (salt === "单元" || salt === "期") {
    return String(pickInRange(1, 4));
  }
  if (digits <= 1) return String(pickInRange(1, 9));
  if (digits === 2) return String(pickInRange(12, 96));
  if (digits === 3) return String(pickInRange(102, 898));
  if (digits === 4) return String(pickInRange(1002, 8998));
  return String(pickInRange(10002, 89998));
}

function fakeUnitCode(seed: number, code: string, unitKind: string): string {
  if (/^\d+$/.test(code)) {
    return fakeDigitsPreservingScale(seed, code, unitKind);
  }
  if (!code) return "B";
  const first = code[0];
  const h = fnv1aHash(seed, code, unitKind);
  let shiftedFirst = first;
  if (/^[A-Za-z]$/.test(first)) {
    const isLower = first >= "a" && first <= "z";
    const baseCode = isLower ? 97 : 65;
    const origIdx = first.toUpperCase().charCodeAt(0) - 65;
    let candIdx = h % 6;
    if (candIdx === origIdx) candIdx = (candIdx + 1) % 6;
    shiftedFirst = String.fromCharCode(baseCode + candIdx);
  }
  const rest = code.slice(1);
  if (!rest) return shiftedFirst;
  if (/^\d+$/.test(rest)) {
    return `${shiftedFirst}${fakeDigitsPreservingScale(seed, rest, unitKind)}`;
  }
  return `${shiftedFirst}${1 + (h % 8)}`;
}

function extractPersonTitle(orig: string): readonly [string, string] | null {
  const trimmed = orig.trim();
  if (/^[\x00-\x7f]+$/.test(trimmed)) return null;
  for (const title of PERSON_TITLES) {
    if (trimmed.endsWith(title)) {
      const stem = trimmed.slice(0, -title.length);
      const stemLen = Array.from(stem).length;
      if (stemLen >= 1 && ALL_HAN_RE.test(stem)) {
        if (Array.from(title).length === 1 && stemLen > 2) {
          continue;
        }
        return [stem, title];
      }
    }
  }
  return null;
}

const TRAILING_ORDINAL_RE = /第[一二三四五六七八九十\d]{1,3}$/;
const LEADING_ORDINAL_RE = /^第[一二三四五六七八九十\d]{1,3}/;

interface DecomposedPublicOrg {
  prefix: string;
  atoms: RegionAtom[];
  suffix: string;
}

function decomposePublicOrg(orig: string): DecomposedPublicOrg | null {
  const trimmed = orig.trim();
  const parsed = parsePublicOrgParts(trimmed);
  if (parsed) {
    let suffix = parsed.bodyAndDept;
    const ordMatch = LEADING_ORDINAL_RE.exec(suffix);
    if (ordMatch && ordMatch[0].length < suffix.length) {
      suffix = suffix.slice(ordMatch[0].length);
    }
    return { prefix: parsed.prefix, atoms: parsed.atoms, suffix };
  }
  let prefix = "";
  let body = trimmed;
  for (const p of SYNTHETIC_ORG_PREFIXES) {
    if (trimmed.startsWith(p) && trimmed.length > p.length) {
      prefix = p;
      body = trimmed.slice(p.length);
      break;
    }
  }
  const detected = detectOrgSuffix(body);
  if (!detected || detected[1] !== "public") return null;
  const suffix = detected[0];
  const rawStem = body.slice(0, -suffix.length);
  if (!rawStem) return null;
  const directAtoms = splitRegionAtoms(rawStem);
  if (directAtoms) {
    return { prefix, atoms: directAtoms, suffix };
  }
  const ordMatch = TRAILING_ORDINAL_RE.exec(rawStem);
  if (ordMatch) {
    const beforeOrd = rawStem.slice(0, ordMatch.index);
    const ordAtoms = splitRegionAtoms(beforeOrd);
    if (ordAtoms) {
      return { prefix, atoms: ordAtoms, suffix };
    }
  }
  return null;
}

export class SyntheticGenerator {
  private seed: number;
  private dateOpts: DateRuleOptions;
  private dateYearShift: number;
  private dateMonthOffset: number;
  private dateOffsetDays: number;
  private counters = new Map<EntityCategory, number>();
  private publicOrgCounter = 0;
  private neutralCorpCounter = 0;
  private addressCompoundCounter = 0;
  private roadCounter = 0;
  private regionComboCursor = { value: 0 };
  private neutralCorpComboCursor = { value: 0 };
  private publicOrgComboCursor = { value: 0 };
  private roadComboCursor = { value: 0 };
  private addressComboCursor = { value: 0 };
  private personComboCursor = { value: 0 };
  private groupOrgBase = new Map<number, string>();
  private groupPersonBase = new Map<number, string>();
  private corporateBrandBases = new Map<string, string>();
  private regionAtomBases = new Map<string, string>();
  private roadBases = new Map<string, string>();
  private addressCompoundBases = new Map<string, string>();
  private grassrootsBases = new Map<string, string>();
  private usedOrgBases = new Set<string>();
  private usedNeutralCorpBrands = new Set<string>();
  private usedPublicOrgBases = new Set<string>();
  private usedRegionBases = new Set<string>();
  private usedRoadBases = new Set<string>();
  private usedAddressBases = new Set<string>();
  private usedTokens = new Set<string>();
  private corpusHaystack: string;

  constructor(seed: number, corpusHaystack: string, dateOpts: DateRuleOptions = DEFAULT_DATE_OPTS) {
    this.seed = seed >>> 0;
    this.dateOpts = dateOpts;
    const corpusYears = extractCorpusYears(corpusHaystack);
    this.dateYearShift = chooseSafeYearShift(this.seed, corpusYears);
    this.dateMonthOffset = 3 + (this.seed % 7);
    this.dateOffsetDays = 11 + (this.seed % 17);
    this.corpusHaystack = corpusHaystack;
  }

  markUsed(token: string) {
    this.usedTokens.add(token);
  }

  private isSafeCandidate(candidate: string): boolean {
    return (
      candidate.length > 0 &&
      !this.usedTokens.has(candidate) &&
      !this.corpusHaystack.includes(candidate)
    );
  }

  private nextCounter(category: EntityCategory): number {
    const next = (this.counters.get(category) ?? 0) + 1;
    this.counters.set(category, next);
    return next;
  }

  /** Takes the next number when one is already in the text or would pass as a real one. */
  private nextFakeNumber(orig: string, category: EntityCategory): string {
    for (;;) {
      const number = nthFakeNumber(category, orig, this.nextCounter(category)) ?? "";
      if (!number || (this.isSafeCandidate(number) && !passesAChecksum(number))) return number;
    }
  }

  private nextSyntheticDate(orig: string): string {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const step = dateStepForAttempt(attempt);
      const cand = shiftSyntheticDateStep(
        orig,
        this.dateOpts,
        this.dateYearShift,
        this.dateMonthOffset,
        this.dateOffsetDays,
        step
      );
      if (cand !== null && this.isSafeCandidate(cand)) return cand;
    }
    if (!(this.dateOpts.year && this.dateOpts.month && this.dateOpts.day)) {
      for (let attempt = 0; attempt < 2000; attempt += 1) {
        const n = this.nextCounter("date");
        const cand = formatPartialDatePlaceholder(
          orig,
          this.dateOpts,
          true,
          (code) => `〔${code}${String(n).padStart(2, "0")}〕`
        );
        if (!cand) break;
        if (this.isSafeCandidate(cand)) return cand;
      }
    }
    const baseYear = 2020 + this.dateYearShift;
    for (let attempt = 0; attempt < 2000; attempt += 1) {
      const n = this.nextCounter("date");
      const [ny, nm, nd] = shiftCalendarDate(baseYear, 1, 1, this.dateOffsetDays + n + attempt);
      const cand = `${ny}年${String(nm).padStart(2, "0")}月${String(nd).padStart(2, "0")}日`;
      if (this.isSafeCandidate(cand)) return cand;
    }
    const n = this.nextCounter("date");
    const [ny, nm, nd] = shiftCalendarDate(2000, 1, 1, n);
    return `${ny}年${String(nm).padStart(2, "0")}月${String(nd).padStart(2, "0")}日`;
  }

  private pickOrgBase(groupId: number | undefined, kind: OrgSuffixKind): string {
    if (groupId !== undefined && this.groupOrgBase.has(groupId)) {
      return this.groupOrgBase.get(groupId)!;
    }
    let chosen = "";
    if (kind === "public") {
      this.publicOrgCounter += 1;
      const n = this.publicOrgCounter;
      const start = this.seed % PUBLIC_ORG_BASE_POOL.length;
      for (let i = 0; i < PUBLIC_ORG_BASE_POOL.length; i++) {
        const cand = PUBLIC_ORG_BASE_POOL[(start + n - 1 + i) % PUBLIC_ORG_BASE_POOL.length];
        if (!this.corpusHaystack.includes(cand) && !this.usedPublicOrgBases.has(cand)) {
          chosen = cand;
          break;
        }
      }
      if (!chosen) {
        chosen =
          nextCombinatorialName(
            PUBLIC_ORG_PARTS,
            this.seed,
            this.publicOrgComboCursor,
            (c) =>
              !this.corpusHaystack.includes(c) &&
              !this.usedPublicOrgBases.has(c) &&
              !this.usedRegionBases.has(c) &&
              !this.usedNeutralCorpBrands.has(c) &&
              !this.usedTokens.has(c)
          ) ?? `示例机构${String(n).padStart(2, "0")}`;
      }
      this.usedPublicOrgBases.add(chosen);
    } else {
      const start = this.seed % ORG_BASE_POOL.length;
      const n = this.nextCounter("org");
      for (let i = 0; i < ORG_BASE_POOL.length; i++) {
        const cand = ORG_BASE_POOL[(start + n - 1 + i) % ORG_BASE_POOL.length];
        if (!this.corpusHaystack.includes(cand) && !this.usedOrgBases.has(cand)) {
          chosen = cand;
          break;
        }
      }
      if (!chosen) {
        chosen =
          nextCombinatorialName(
            BRAND_PARTS,
            (this.seed + 13) >>> 0,
            this.neutralCorpComboCursor,
            (c) =>
              !this.corpusHaystack.includes(c) &&
              !this.usedOrgBases.has(c) &&
              !this.usedNeutralCorpBrands.has(c) &&
              !this.usedTokens.has(c)
          ) ?? `示例企业${String(n).padStart(2, "0")}`;
      }
      this.usedOrgBases.add(chosen);
    }
    if (groupId !== undefined) this.groupOrgBase.set(groupId, chosen);
    return chosen;
  }

  private pickNeutralCorpBrand(groupId: number | undefined, corefKey: string): string {
    if (groupId !== undefined && this.groupOrgBase.has(groupId)) {
      return this.groupOrgBase.get(groupId)!;
    }
    if (corefKey && this.corporateBrandBases.has(corefKey)) {
      const existing = this.corporateBrandBases.get(corefKey)!;
      if (groupId !== undefined) this.groupOrgBase.set(groupId, existing);
      return existing;
    }
    this.neutralCorpCounter += 1;
    const n = this.neutralCorpCounter;
    const start = this.seed % NEUTRAL_CORP_BRAND_POOL.length;
    let chosen = "";
    for (let i = 0; i < NEUTRAL_CORP_BRAND_POOL.length; i++) {
      const cand = NEUTRAL_CORP_BRAND_POOL[(start + n - 1 + i) % NEUTRAL_CORP_BRAND_POOL.length];
      if (!this.corpusHaystack.includes(cand) && !this.usedNeutralCorpBrands.has(cand)) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) {
      chosen =
        nextCombinatorialName(
          BRAND_PARTS,
          this.seed,
          this.neutralCorpComboCursor,
          (c) =>
            !this.corpusHaystack.includes(c) &&
            !this.usedNeutralCorpBrands.has(c) &&
            !this.usedRegionBases.has(c) &&
            !this.usedPublicOrgBases.has(c) &&
            !this.usedTokens.has(c)
        ) ?? `示例商${String(n).padStart(2, "0")}`;
    }
    this.usedNeutralCorpBrands.add(chosen);
    if (corefKey) this.corporateBrandBases.set(corefKey, chosen);
    if (groupId !== undefined) this.groupOrgBase.set(groupId, chosen);
    return chosen;
  }

  private pickRegionBase(): string {
    const start = this.seed % REGION_BASE_POOL.length;
    const n = this.nextCounter("region");
    let chosen = "";
    for (let i = 0; i < REGION_BASE_POOL.length; i++) {
      const cand = REGION_BASE_POOL[(start + n - 1 + i) % REGION_BASE_POOL.length];
      if (!this.corpusHaystack.includes(cand) && !this.usedRegionBases.has(cand)) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) {
      chosen =
        nextCombinatorialName(
          PLACE_PARTS,
          this.seed,
          this.regionComboCursor,
          (c) =>
            !this.corpusHaystack.includes(c) &&
            !this.usedRegionBases.has(c) &&
            !this.usedPublicOrgBases.has(c) &&
            !this.usedNeutralCorpBrands.has(c) &&
            !this.usedTokens.has(c)
        ) ?? `示例地区${String(n).padStart(2, "0")}`;
    }
    this.usedRegionBases.add(chosen);
    return chosen;
  }

  private getOrPickRegionAtomBase(atomFull: string): string {
    const existing = this.regionAtomBases.get(atomFull);
    if (existing !== undefined) return existing;
    const base = this.pickRegionBase();
    this.regionAtomBases.set(atomFull, base);
    return base;
  }

  private renderRegionAtoms(atoms: RegionAtom[]): string {
    return atoms
      .map((a) => `${this.getOrPickRegionAtomBase(canonicalRegionStemKey(a.full))}${a.suffix}`)
      .join("");
  }

  private pickAddressCompoundBase(): string {
    this.addressCompoundCounter += 1;
    const n = this.addressCompoundCounter;
    const start = this.seed % ADDRESS_COMPOUND_BASE_POOL.length;
    let chosen = "";
    for (let i = 0; i < ADDRESS_COMPOUND_BASE_POOL.length; i++) {
      const cand =
        ADDRESS_COMPOUND_BASE_POOL[(start + n - 1 + i) % ADDRESS_COMPOUND_BASE_POOL.length];
      if (!this.corpusHaystack.includes(cand) && !this.usedAddressBases.has(cand)) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) {
      chosen =
        nextCombinatorialName(
          COMPOUND_PARTS,
          this.seed,
          this.addressComboCursor,
          (c) =>
            !this.corpusHaystack.includes(c) &&
            !this.usedAddressBases.has(c) &&
            !this.usedTokens.has(c)
        ) ?? `示例地段${String(n).padStart(2, "0")}`;
    }
    this.usedAddressBases.add(chosen);
    return chosen;
  }

  private getOrPickAddressCompoundBase(compoundFull: string): string {
    const existing = this.addressCompoundBases.get(compoundFull);
    if (existing !== undefined) return existing;
    const base = this.pickAddressCompoundBase();
    this.addressCompoundBases.set(compoundFull, base);
    return base;
  }

  private pickRoadBase(): string {
    this.roadCounter += 1;
    const n = this.roadCounter;
    const start = this.seed % ROAD_BASE_POOL.length;
    let chosen = "";
    for (let i = 0; i < ROAD_BASE_POOL.length; i++) {
      const cand = ROAD_BASE_POOL[(start + n - 1 + i) % ROAD_BASE_POOL.length];
      if (!this.corpusHaystack.includes(cand) && !this.usedRoadBases.has(cand)) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) {
      chosen =
        nextCombinatorialName(
          ROAD_PARTS,
          this.seed,
          this.roadComboCursor,
          (c) =>
            !this.corpusHaystack.includes(c) &&
            !this.usedRoadBases.has(c) &&
            !this.usedTokens.has(c)
        ) ?? `示例道${String(n).padStart(2, "0")}`;
    }
    this.usedRoadBases.add(chosen);
    return chosen;
  }

  private getOrPickRoadBase(roadFull: string): string {
    const existing = this.roadBases.get(roadFull);
    if (existing !== undefined) return existing;
    const base = this.pickRoadBase();
    this.roadBases.set(roadFull, base);
    return base;
  }

  private getOrPickGrassrootsBase(localKey: string): string {
    const existing = this.grassrootsBases.get(localKey);
    if (existing !== undefined) return existing;
    const base = this.pickOrgBase(undefined, "public");
    this.grassrootsBases.set(localKey, base);
    return base;
  }

  private renderDecomposedAddress(parts: DecomposedAddress): string {
    let out = "";
    if (parts.regionAtoms.length > 0) {
      out += this.renderRegionAtoms(parts.regionAtoms);
    }
    if (parts.road) {
      const roadBase = this.getOrPickRoadBase(parts.road.roadFull);
      const fakeHouse = fakeDigitsPreservingScale(this.seed, parts.road.houseNum, "号");
      out += `${roadBase}${parts.road.roadSuffix}${fakeHouse}`;
      if (parts.road.branchNum !== null) {
        out += `-${fakeDigitsPreservingScale(this.seed, parts.road.branchNum, "支号")}`;
      }
      out += parts.road.houseSuffix;
      if (parts.road.subNum !== null) {
        out += `附${fakeDigitsPreservingScale(this.seed, parts.road.subNum, "附号")}号`;
      }
    }
    if (parts.compound) {
      const compBase = this.getOrPickAddressCompoundBase(parts.compound.full);
      out += `${compBase}${parts.compound.suffix}`;
    }
    for (const seg of parts.units) {
      out += seg.leadingSpace;
      out += fakeUnitCode(this.seed, seg.code, seg.unitSuffix);
      if (seg.branchCode !== null) {
        out += `-${fakeUnitCode(this.seed, seg.branchCode, "支单元")}`;
      }
      out += seg.unitSuffix;
    }
    return out;
  }

  private pickPersonBase(orig: string, groupId?: number): string {
    if (groupId !== undefined && this.groupPersonBase.has(groupId)) {
      return this.groupPersonBase.get(groupId)!;
    }
    const isAscii = /^[\x00-\x7f]+$/.test(orig);
    const pool = isAscii ? ASCII_PERSON_POOL : PERSON_POOL;
    const start = this.seed % pool.length;
    const n = this.nextCounter("person");
    let chosen = "";
    for (let i = 0; i < pool.length; i++) {
      const cand = pool[(start + n - 1 + i) % pool.length];
      if (this.isSafeCandidate(cand)) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) {
      chosen = isAscii
        ? `User ${String(n).padStart(2, "0")}`
        : nextCombinatorialPerson(
            this.seed,
            this.personComboCursor,
            (c) => !this.usedTokens.has(c) && !this.corpusHaystack.includes(c)
          ) ?? `林某${String(n).padStart(2, "0")}`;
    }
    if (groupId !== undefined) this.groupPersonBase.set(groupId, chosen);
    return chosen;
  }

  generate(
    orig: string,
    category: EntityCategory,
    aliasGroupId?: number,
    aliasSlot = 0,
    keepSuffix = true
  ): string {
    let candidate = "";
    switch (category) {
      case "person": {
        const base = this.pickPersonBase(orig, aliasGroupId);
        if (!/^[\x00-\x7f]+$/.test(orig)) {
          if (keepSuffix) {
            const titled = extractPersonTitle(orig);
            if (titled) {
              const [stem, title] = titled;
              if (Array.from(stem).length <= 2) {
                const surname = Array.from(base).slice(0, 1).join("");
                candidate = `${surname}${title}`;
              } else {
                candidate = `${base}${title}`;
              }
            } else if (aliasSlot > 0) {
              const given = Array.from(base).slice(1).join("");
              candidate = given || `${base}(${aliasSlot})`;
            } else {
              candidate = base;
            }
          } else if (aliasSlot > 0) {
            const given = Array.from(base).slice(1).join("");
            candidate = given || `${base}(${aliasSlot})`;
          } else {
            candidate = base;
          }
        } else {
          candidate = base;
        }
        break;
      }
      case "org": {
        if (!keepSuffix) {
          // Strong privacy mode: neutral public pool without revealing industry/type/admin hierarchy.
          const base = this.pickOrgBase(aliasGroupId, "public");
          candidate = aliasSlot > 0 ? base : `${base}单位`;
        } else {
          const grassroots = decomposeGrassrootsOrg(orig);
          if (grassroots) {
            const regionPart =
              grassroots.regionAtoms.length > 0
                ? this.renderRegionAtoms(grassroots.regionAtoms)
                : "";
            const compSuf = detectAddressSuffix(grassroots.localName);
            let localPart: string;
            if (compSuf) {
              localPart = `${this.getOrPickAddressCompoundBase(grassroots.localName)}${compSuf}`;
            } else if (
              grassroots.localName.endsWith("社区") &&
              grassroots.localName.length > 2
            ) {
              localPart = `${this.getOrPickRegionAtomBase(grassroots.localName)}社区`;
            } else if (
              grassroots.localName.endsWith("村") &&
              grassroots.localName.length > 1
            ) {
              localPart = `${this.getOrPickGrassrootsBase(grassroots.localName.slice(0, -1))}村`;
            } else {
              localPart = this.getOrPickGrassrootsBase(grassroots.localName);
            }
            candidate = `${regionPart}${localPart}${grassroots.suffix}`;
          } else {
            const decomposed = decomposePublicOrg(orig);
            if (decomposed) {
              const regionPart = this.renderRegionAtoms(decomposed.atoms);
              const direct = `${decomposed.prefix}${regionPart}${decomposed.suffix}`;
              if (this.isSafeCandidate(direct)) {
                candidate = direct;
              } else {
                const disambig = this.pickOrgBase(undefined, "public");
                candidate = `${decomposed.prefix}${regionPart}${disambig}${decomposed.suffix}`;
              }
            } else {
              const corp = decomposeCorporateOrg(orig);
              if (corp) {
                const corefKey = `${corp.brandStem}::${corp.industry ?? ""}`;
                const parentBase = corp.useNeutralBrand
                  ? this.pickNeutralCorpBrand(aliasGroupId, corefKey)
                  : this.pickOrgBase(aliasGroupId, "corporate");
                const industryPart = corp.industry ?? "";
                if (corp.branchSuffix) {
                  const qualAtoms = corp.branchQualifier
                    ? splitRegionAtoms(corp.branchQualifier)
                    : null;
                  const qualPart = !corp.branchQualifier
                    ? ""
                    : qualAtoms
                    ? this.renderRegionAtoms(qualAtoms)
                    : this.getOrPickRegionAtomBase(corp.branchQualifier);
                  candidate = `${parentBase}${industryPart}${corp.legalShell}${qualPart}${corp.branchSuffix}`;
                } else {
                  candidate = `${parentBase}${industryPart}${corp.legalShell}`;
                }
              } else if (aliasGroupId === undefined) {
                const detected = detectOrgSuffix(orig);
                const kind: OrgSuffixKind = detected ? detected[1] : "corporate";
                const base = this.pickOrgBase(undefined, kind);
                candidate = detected ? `${base}${detected[0]}` : base;
              } else {
                const detected = detectOrgSuffix(orig);
                const kind: OrgSuffixKind = detected ? detected[1] : "corporate";
                const base = this.pickOrgBase(aliasGroupId, kind);
                if (aliasSlot > 0) {
                  if (detected) candidate = `${base}${detected[0]}`;
                  else if (Array.from(base).length === 2) {
                    const [, ind] = extractCorporateIndustry(orig.trim());
                    candidate = ind ? `${base}${ind}` : base;
                  } else if (Array.from(orig).length <= 2) {
                    candidate = Array.from(base).slice(0, 2).join("");
                  } else {
                    candidate = base;
                  }
                } else if (detected) {
                  candidate = `${base}${detected[0]}`;
                } else {
                  candidate = base;
                }
              }
            }
          }
        }
        break;
      }
      case "project": {
        const n = this.nextCounter(category);
        const base = PROJECT_POOL[(this.seed + n - 1) % PROJECT_POOL.length];
        candidate = aliasSlot > 0 ? Array.from(base).slice(0, 4).join("") : base;
        break;
      }
      case "phone":
      case "id_card":
      case "bank_card":
      case "credit_code":
      case "license_plate":
      case "account":
        candidate = this.nextFakeNumber(orig, category);
        break;
      case "email": {
        const n = this.nextCounter(category);
        candidate = `demo${String(n).padStart(2, "0")}@example.test`;
        break;
      }
      case "date": {
        const token = this.nextSyntheticDate(orig);
        this.usedTokens.add(token);
        return token;
      }
      case "region": {
        if (keepSuffix) {
          const atoms = splitRegionAtoms(orig);
          if (atoms) {
            candidate = this.renderRegionAtoms(atoms);
          } else {
            const stemKey = canonicalRegionStemKey(orig);
            const base = this.getOrPickRegionAtomBase(stemKey);
            const suf = detectRegionSuffix(orig);
            candidate = suf ? `${base}${suf}` : base;
          }
        } else {
          const base = this.pickRegionBase();
          candidate = `${base}地区`;
        }
        break;
      }
      case "address": {
        if (keepSuffix) {
          const decomposed = decomposeAddress(orig);
          if (decomposed) {
            candidate = this.renderDecomposedAddress(decomposed);
          } else {
            const suf = detectAddressSuffix(orig);
            if (suf) {
              const base = this.getOrPickAddressCompoundBase(orig);
              if (hasRoadHousePrefix(orig)) {
                const n = this.nextCounter(category);
                const road = ADDRESS_POOL[(this.seed + n - 1) % ADDRESS_POOL.length];
                candidate = `${road}${base}${suf}`;
              } else {
                candidate = `${base}${suf}`;
              }
            } else {
              const n = this.nextCounter(category);
              candidate = ADDRESS_POOL[(this.seed + n - 1) % ADDRESS_POOL.length];
            }
          }
        } else {
          const n = this.nextCounter(category);
          candidate = ADDRESS_POOL[(this.seed + n - 1) % ADDRESS_POOL.length];
        }
        break;
      }
      case "amount": {
        return this.nextSyntheticAmount(orig, null);
      }
      case "doc_no": {
        const n = this.nextCounter(category);
        const parts = parseDocNoYearParts(orig);
        if (parts) {
          const outYear = this.dateOpts.year ? parts.year + this.dateYearShift : parts.year;
          candidate = `示政发${parts.open}${outYear}${parts.close}${100 + n}号`;
        } else {
          candidate = `示政发〔${2020 + this.dateYearShift}〕${100 + n}号`;
        }
        break;
      }
      case "secret": {
        const n = this.nextCounter(category);
        candidate = `SYN_REDACTED_KEY_${String(n).padStart(4, "0")}`;
        break;
      }
      case "ip": {
        const n = this.nextCounter(category);
        candidate = orig.includes(":") ? `2001:db8::${(10 + n).toString(16)}` : `198.51.100.${10 + (n % 200)}`;
        break;
      }
      case "domain": {
        const n = this.nextCounter(category);
        candidate = `demo-${String(n).padStart(2, "0")}.example.test`;
        break;
      }
      case "url": {
        const n = this.nextCounter(category);
        candidate = `https://demo-${String(n).padStart(2, "0")}.example.test/ref`;
        break;
      }
      default: {
        const n = this.nextCounter(category);
        candidate = `示例专词${String(n).padStart(2, "0")}`;
        break;
      }
    }

    let finalToken = candidate;
    if (!this.isSafeCandidate(finalToken)) {
      for (let i = 2; i <= 999; i++) {
        const alt = `${finalToken}-${i}`;
        if (this.isSafeCandidate(alt)) {
          finalToken = alt;
          break;
        }
      }
    }
    this.usedTokens.add(finalToken);
    return finalToken;
  }

  private isSafeAmountCandidate(orig: string, candidate: string): boolean {
    return (
      candidate.length > 0 &&
      candidate !== orig &&
      !this.usedTokens.has(candidate) &&
      !hasStandaloneTokenInCorpus(this.corpusHaystack, candidate)
    );
  }

  nextSyntheticAmount(orig: string, preferredFactor: number | null = null): string {
    const m = AMOUNT_NUMBER_RE.exec(orig);
    if (m) {
      const numStr = m[0];
      const groupSep = detectAmountGroupSep(numStr);
      const clean = stripAmountGroupSeps(numStr);
      const dotIdx = clean.indexOf(".");
      const origDecimals = dotIdx >= 0 ? clean.length - dotIdx - 1 : 0;
      const val = Number(clean);
      const parsedVal = Number.isFinite(val) && val > 0 ? val : null;

      const tryFactor = (factor: number): string | null => {
        const direct = scaleAmountText(orig, factor);
        if (direct && this.isSafeAmountCandidate(orig, direct)) return direct;
        const precise = scaleAmountTextWithMinPrecision(orig, factor, 4);
        if (precise && this.isSafeAmountCandidate(orig, precise)) return precise;
        return null;
      };

      const tryPerturbation = (baseVal: number): string | null => {
        const prec = Math.min(Math.max(origDecimals, 2), 4);
        const step = 10 ** -prec;
        for (let attempt = 1; attempt <= 2000; attempt += 1) {
          const mag = Math.floor((attempt + 1) / 2);
          const signed = attempt % 2 === 1 ? mag : -mag;
          const candVal = baseVal + signed * step;
          if (!Number.isFinite(candVal) || candVal <= 0) continue;
          const formatted = formatScaledNumberWithPrecision(candVal, prec, prec, false, groupSep);
          const out = `${orig.slice(0, m.index)}${formatted}${orig.slice(m.index + numStr.length)}`;
          if (this.isSafeAmountCandidate(orig, out)) return out;
        }
        return null;
      };

      if (preferredFactor !== null) {
        const tok = tryFactor(preferredFactor);
        if (tok) {
          this.usedTokens.add(tok);
          return tok;
        }
        if (parsedVal !== null) {
          const pert = tryPerturbation(parsedVal * preferredFactor);
          if (pert) {
            this.usedTokens.add(pert);
            return pert;
          }
        }
      }

      const start = Math.abs(this.seed) % SAFE_SCALE_FACTORS.length;
      for (let i = 0; i < SAFE_SCALE_FACTORS.length; i += 1) {
        const tok = tryFactor(SAFE_SCALE_FACTORS[(start + i) % SAFE_SCALE_FACTORS.length]);
        if (tok) {
          this.usedTokens.add(tok);
          return tok;
        }
      }
      for (const f of EXTENDED_SCALE_FACTORS) {
        const tok = tryFactor(f);
        if (tok) {
          this.usedTokens.add(tok);
          return tok;
        }
      }

      if (parsedVal !== null) {
        const baseFactor = preferredFactor ?? chooseScaleFactor(this.seed);
        const pert = tryPerturbation(parsedVal * baseFactor);
        if (pert) {
          this.usedTokens.add(pert);
          return pert;
        }
      }
    }

    for (let i = 0; i < 2000; i += 1) {
      const n = this.nextCounter("amount");
      const cand = `示例金额${String(n).padStart(2, "0")}`;
      if (this.isSafeCandidate(cand)) {
        this.usedTokens.add(cand);
        return cand;
      }
    }
    const fallback = `示例金额${String(this.nextCounter("amount")).padStart(2, "0")}`;
    this.usedTokens.add(fallback);
    return fallback;
  }
}

export function maskEntity(
  orig: string,
  category: EntityCategory,
  dateOpts: DateRuleOptions = DEFAULT_DATE_OPTS
): string {
  const chars = Array.from(orig);
  const len = chars.length;
  switch (category) {
    case "person":
      if (len <= 1) return "*";
      if (len === 2) return `${chars[0]}*`;
      if (len === 3) return `${chars[0]}*${chars[2]}`;
      return `${chars[0]}${chars[1]}*${chars[len - 1]}`;
    case "org":
      if (len >= 6) return `${chars.slice(0, 2).join("")}****${chars.slice(-2).join("")}`;
      if (len >= 3) return `${chars[0]}***${chars[len - 1]}`;
      return "****";
    case "phone": {
      const digits = orig.replace(/\D/g, "");
      if (digits.length === 11 && digits.startsWith("1")) {
        return `${digits.slice(0, 3)}****${digits.slice(7)}`;
      }
      const dash = orig.indexOf("-");
      if (dash > 0) {
        const rest = orig.slice(dash + 1);
        return rest.length > 4 ? `${orig.slice(0, dash)}-****${rest.slice(-4)}` : `${orig.slice(0, dash)}-****`;
      }
      return len >= 7 ? `${chars.slice(0, 3).join("")}****${chars.slice(-4).join("")}` : "****";
    }
    case "id_card":
      if (len >= 15) return `${chars.slice(0, 6).join("")}********${chars.slice(-4).join("")}`;
      if (len >= 6) return `${chars.slice(0, 2).join("")}****${chars.slice(-3).join("")}`;
      return "******";
    case "bank_card":
      return len >= 10 ? `${chars.slice(0, 4).join("")} **** **** ${chars.slice(-4).join("")}` : "**** ****";
    case "credit_code":
      return len >= 10 ? `${chars.slice(0, 4).join("")}**********${chars.slice(-4).join("")}` : "**********";
    case "email": {
      const at = orig.indexOf("@");
      return at > 0 ? `${orig[0]}***${orig.slice(at)}` : "***@***";
    }
    case "amount":
      return "****";
    case "date": {
      let m = DATE_YMD_CN_RE.exec(orig) ?? DATE_YMD_CN_NUM_RE.exec(orig);
      if (m) {
        const y = dateOpts.year ? "****" : m[1];
        const mon = dateOpts.month ? "**" : m[4];
        const d = dateOpts.day ? "**" : m[7];
        return `${y}${m[2]}年${m[3]}${mon}${m[5]}月${m[6]}${d}${m[8]}${m[9]}`;
      }
      m = DATE_YMD_SEP_RE.exec(orig);
      if (m) {
        return `${dateOpts.year ? "****" : m[1]}${m[2]}${dateOpts.month ? "**" : m[3]}${m[4]}${dateOpts.day ? "**" : m[5]}`;
      }
      m = DATE_YMD_COMPACT_RE.exec(orig);
      if (m) {
        return `${dateOpts.year ? "****" : m[1]}${dateOpts.month ? "**" : m[2]}${dateOpts.day ? "**" : m[3]}`;
      }
      m = DATE_YEAR_LAST_RE.exec(orig);
      if (m) {
        return `${dateOpts.day ? "**" : m[1]}/${dateOpts.month ? "**" : m[2]}/${dateOpts.year ? "****" : m[3]}`;
      }
      m = DATE_YM_CN_RE.exec(orig) ?? DATE_YM_CN_NUM_RE.exec(orig);
      if (m) {
        return `${dateOpts.year ? "****" : m[1]}${m[2]}年${m[3]}${dateOpts.month ? "**" : m[4]}${m[5]}月`;
      }
      m = DATE_YM_SEP_RE.exec(orig);
      if (m) {
        return `${dateOpts.year ? "****" : m[1]}${m[2]}${dateOpts.month ? "**" : m[3]}`;
      }
      if (/^\d{4}[ \t\u3000]*年$/.test(orig) || /^[一二][〇零○一二三四五六七八九]{3}[ \t\u3000]*年$/.test(orig)) {
        return "****年";
      }
      m = DATE_MD_CN_RE.exec(orig);
      if (m) {
        return `${dateOpts.month ? "**" : m[1]}${m[2]}月${m[3]}${dateOpts.day ? "**" : m[4]}${m[5]}${m[6]}`;
      }
      return "****";
    }
    case "doc_no": {
      if (!dateOpts.year) {
        const parts = parseDocNoYearParts(orig);
        if (parts) {
          const tail = parts.suffix.trimEnd().endsWith("号") ? "**号" : "**";
          return `${chars[0] ?? "*"}****${parts.open}${parts.year}${parts.close}${tail}`;
        }
      }
      return len >= 4 ? `${chars[0]}****${chars[len - 1]}` : "****";
    }
    case "ip":
      if (orig.includes(":")) return `${orig.split(":")[0] || "****"}:****::****`;
      return orig.split(".").length === 4 ? `${orig.split(".")[0]}.${orig.split(".")[1]}.*.*` : "*.*.*.*";
    case "secret":
      if (orig.includes("BEGIN ")) return "[REDACTED PRIVATE KEY]";
      return len >= 8 ? `${chars.slice(0, 4).join("")}********` : "********";
    case "license_plate":
      return len >= 6 ? `${chars.slice(0, 2).join("")}****${chars[len - 1]}` : "******";
    case "address": {
      const kept = extractKeptEntitySuffix(orig, "address");
      return kept ? `****${kept}` : "******";
    }
    default:
      return len >= 4 ? `${chars[0]}****${chars[len - 1]}` : "****";
  }
}
