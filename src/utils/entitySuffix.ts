// 1:1 TypeScript mirror of `src-tauri/src/redactor/suffix.rs`.
// Optional type-suffix preservation for standard placeholder mode (Feedback #62).

import type { EntityCategory } from "../types";

// 1:1 mirror of `ORG_INDUSTRY_CORES` in `src-tauri/src/redactor/suffix.rs` (longest-first).
export const ORG_INDUSTRY_CORES: readonly string[] = [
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

// 1:1 mirror of `LEGAL_ORG_SHELLS` in `src-tauri/src/redactor/suffix.rs`.
export const LEGAL_ORG_SHELLS: ReadonlyArray<readonly [string, boolean, boolean]> = [
  // 7 chars
  ["资产评估事务所", true, false],
  // 6 chars
  ["股份有限公司", false, true],
  ["有限责任公司", false, true],
  ["集团有限公司", false, true],
  ["会计师事务所", true, false],
  ["税务师事务所", true, false],
  ["农村商业银行", true, true],
  // 5 chars
  ["律师事务所", true, false],
  ["审计事务所", true, false],
  // 4 chars
  ["股份公司", false, true],
  ["集团公司", false, true],
  ["有限公司", false, true],
  ["合伙企业", false, false],
  ["商业银行", true, true],
  ["发展银行", true, true],
  ["村镇银行", true, true],
  ["连锁药房", true, false],
  // 3 chars
  ["经营部", true, false],
  ["经销部", true, false],
  ["工作室", true, false],
  ["大药房", true, false],
  ["事务所", true, false],
  ["制药厂", true, false],
  ["制造厂", true, false],
  ["加工厂", true, false],
  ["食品厂", true, false],
  ["服装厂", true, false],
  ["家具厂", true, false],
  ["机械厂", true, false],
  ["化工厂", true, false],
  ["印刷厂", true, false],
  ["水泥厂", true, false],
  ["建材厂", true, false],
  ["电子厂", true, false],
  ["电器厂", true, false],
  ["纺织厂", true, false],
  ["塑料厂", true, false],
  ["五金厂", true, false],
  // 2 chars
  ["银行", true, true],
  ["集团", false, false],
  ["公司", false, true],
  ["商行", true, false],
  ["工厂", true, false],
  ["药房", true, false],
  ["药店", true, false],
];

export const BRANCH_TAIL_SUFFIXES: readonly string[] = [
  "中心支公司",
  "分公司",
  "支公司",
  "营业部",
  "办事处",
  "中心支行",
  "分行",
  "支行",
];

export interface CorporateOrgParts {
  brandStem: string;
  industry: string | null;
  legalShell: string;
  branchQualifier: string;
  branchSuffix: string | null;
  useNeutralBrand: boolean;
}

export function extractCorporateIndustry(beforeShell: string): readonly [string, string | null] {
  for (const ind of ORG_INDUSTRY_CORES) {
    if (beforeShell.endsWith(ind)) {
      const stem = beforeShell.slice(0, -ind.length);
      if (Array.from(stem).length >= 2) {
        return [stem, ind];
      }
    }
  }
  return [beforeShell, null];
}

export function decomposeCorporateOrg(orig: string): CorporateOrgParts | null {
  const trimmed = orig.trim();
  if (!trimmed) return null;

  // 1. Branch corporate / bank / securities org
  let beforeBranch: string | null = null;
  let branchSuffix = "";
  for (const suf of BRANCH_TAIL_SUFFIXES) {
    if (trimmed.endsWith(suf)) {
      beforeBranch = trimmed.slice(0, -suf.length);
      branchSuffix = suf;
      break;
    }
  }
  if (beforeBranch !== null) {
    let best: {
      end: number;
      shell: string;
      inherentlyTyped: boolean;
      parentBefore: string;
      qual: string;
    } | null = null;
    for (const [shell, inherentlyTyped, canBranch] of LEGAL_ORG_SHELLS) {
      if (!canBranch) continue;
      const pos = beforeBranch.lastIndexOf(shell);
      if (pos < 0) continue;
      const parentBefore = beforeBranch.slice(0, pos);
      const qual = beforeBranch.slice(pos + shell.length);
      if (Array.from(parentBefore).length >= 2 && Array.from(qual).length <= 10) {
        const candEnd = pos + shell.length;
        if (
          !best ||
          candEnd > best.end ||
          (candEnd === best.end && shell.length > best.shell.length)
        ) {
          best = { end: candEnd, shell, inherentlyTyped, parentBefore, qual };
        }
      }
    }
    if (!best && branchSuffix === "营业部") {
      const pos = beforeBranch.lastIndexOf("证券");
      if (pos >= 0) {
        const parentBefore = beforeBranch.slice(0, pos);
        const qual = beforeBranch.slice(pos + 2);
        if (Array.from(parentBefore).length >= 2 && Array.from(qual).length <= 10) {
          return {
            brandStem: parentBefore,
            industry: null,
            legalShell: "证券",
            branchQualifier: qual,
            branchSuffix,
            useNeutralBrand: true,
          };
        }
      }
    }
    if (best) {
      const [brandStem, industry] = extractCorporateIndustry(best.parentBefore);
      return {
        brandStem,
        industry,
        legalShell: best.shell,
        branchQualifier: best.qual,
        branchSuffix,
        useNeutralBrand: true,
      };
    }
  }

  // 2. Non-branch corporate / bank / professional firm / sole proprietorship org
  for (const [shell] of LEGAL_ORG_SHELLS) {
    if (trimmed.endsWith(shell)) {
      const parentBefore = trimmed.slice(0, -shell.length);
      if (Array.from(parentBefore).length >= 2) {
        const [brandStem, industry] = extractCorporateIndustry(parentBefore);
        return {
          brandStem,
          industry,
          legalShell: shell,
          branchQualifier: "",
          branchSuffix: null,
          useNeutralBrand: true,
        };
      }
    }
  }

  return null;
}

const KEPT_ORG_SUFFIXES: readonly string[] = [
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

const KEPT_REGION_SUFFIXES: readonly string[] = [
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

const KEPT_ADDRESS_SUFFIXES: readonly string[] = [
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

const KEPT_PERSON_TITLES: readonly string[] = [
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

export function extractKeptEntitySuffix(orig: string, category: EntityCategory): string | null {
  const trimmed = orig.trim();
  if (!trimmed) return null;

  switch (category) {
    case "org": {
      const corp = decomposeCorporateOrg(trimmed);
      if (corp) {
        if (corp.branchSuffix) {
          if (corp.industry) {
            return `${corp.industry}${corp.branchSuffix}`;
          }
          if (
            corp.legalShell === "银行" ||
            corp.legalShell === "商业银行" ||
            corp.legalShell === "农村商业银行" ||
            corp.legalShell === "发展银行" ||
            corp.legalShell === "村镇银行" ||
            corp.legalShell === "证券"
          ) {
            return `${corp.legalShell}${corp.branchSuffix}`;
          }
          return corp.branchSuffix;
        }
        if (corp.industry) {
          return `${corp.industry}${corp.legalShell}`;
        }
        return corp.legalShell;
      }
      for (const suf of KEPT_ORG_SUFFIXES) {
        if (trimmed.endsWith(suf) && trimmed.length - suf.length >= 2) {
          if (suf === "医院") {
            const spec = extractSpecialtyHospitalSuffix(trimmed);
            if (spec) return spec;
          }
          return suf;
        }
      }
      return null;
    }
    case "date": {
      for (const suf of ["年", "月", "日", "号"]) {
        if (trimmed.endsWith(suf) && trimmed.length - suf.length >= 2) {
          return suf;
        }
      }
      return null;
    }
    case "doc_no": {
      if (trimmed.endsWith("号") && trimmed.length - 1 >= 3) {
        return "号";
      }
      return null;
    }
    case "region": {
      for (const suf of KEPT_REGION_SUFFIXES) {
        if (trimmed.endsWith(suf) && trimmed.length - suf.length >= 2) {
          return suf;
        }
      }
      return null;
    }
    case "address": {
      for (const suf of KEPT_ADDRESS_SUFFIXES) {
        if (trimmed.endsWith(suf) && trimmed.length - suf.length >= 2) {
          return suf;
        }
      }
      return null;
    }
    case "person": {
      for (const suf of KEPT_PERSON_TITLES) {
        if (trimmed.endsWith(suf)) {
          const stem = trimmed.slice(0, -suf.length);
          if (stem.length >= 1 && ALL_HAN_RE.test(stem)) {
            return suf;
          }
        }
      }
      return null;
    }
    default:
      return null;
  }
}

const AFFIXED_CORE_RE = /[〔【][\u4e00-\u9fa5]\d{1,7}[a-zA-Z]{0,2}[〕】]/g;

export function splitAffixedPlaceholder(token: string): [string, string, string] | null {
  const trimmed = token.trim();
  AFFIXED_CORE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = AFFIXED_CORE_RE.exec(trimmed)) !== null) {
    const core = m[0];
    const samePair =
      (core.startsWith("〔") && core.endsWith("〕")) ||
      (core.startsWith("【") && core.endsWith("】"));
    if (!samePair) continue;
    const prefix = trimmed.slice(0, m.index);
    const suffix = trimmed.slice(m.index + core.length);
    if (!prefix && !suffix) return null;
    return [prefix, core, suffix];
  }
  return null;
}

export function splitSuffixedPlaceholder(token: string): [string, string] | null {
  const res = splitAffixedPlaceholder(token);
  if (!res || res[0] || !res[2]) return null;
  return [res[1], res[2]];
}
