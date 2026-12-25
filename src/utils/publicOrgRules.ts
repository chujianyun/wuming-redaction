// 1:1 TypeScript mirror of `src-tauri/src/redactor/public_org.rs`.
// Unified 5-slot Chinese public institution compositional recognizer:
// `PublicOrg := [Prefix] + <Region> + [Body] + [Dept] + [Tail]`

import {
  findRegionRanges,
  findWhitelistRanges,
  mergeAdjacentRegionSpans,
  regionAdminLevelBounds,
  splitRegionAtoms,
  type MergeableSpan,
  type RegionAtom,
} from "./regionRules";

type PrefixKind = "ccp" | "cppcc" | "youth_league" | "democratic_party" | "vertical_system";

const PUBLIC_ORG_PREFIXES: ReadonlyArray<readonly [string, PrefixKind]> = [
  ["中国证券监督管理委员会", "vertical_system"],
  ["国家金融监督管理总局", "vertical_system"],
  ["中华人民共和国", "vertical_system"],
  ["国家税务总局", "vertical_system"],
  ["中国人民银行", "vertical_system"],
  ["中国证监会", "vertical_system"],
  ["国家统计局", "vertical_system"],
  ["中国人民政治协商会议", "cppcc"],
  ["中国共产主义青年团", "youth_league"],
  ["中国国民党革命委员会", "democratic_party"],
  ["中国农工民主党", "democratic_party"],
  ["中国民主建国会", "democratic_party"],
  ["中国民主促进会", "democratic_party"],
  ["台湾民主自治同盟", "democratic_party"],
  ["中国民主同盟", "democratic_party"],
  ["中国致公党", "democratic_party"],
  ["九三学社", "democratic_party"],
  ["农工党", "democratic_party"],
  ["致公党", "democratic_party"],
  ["民革", "democratic_party"],
  ["民盟", "democratic_party"],
  ["民建", "democratic_party"],
  ["民进", "democratic_party"],
  ["台盟", "democratic_party"],
  ["中国共产党", "ccp"],
  ["共青团", "youth_league"],
  ["政协", "cppcc"],
  ["中共", "ccp"],
];

const STRONG_GOV_BODIES: ReadonlyArray<readonly [string, boolean]> = [
  ["人民代表大会常务委员会", true],
  ["纪律检查委员会", true],
  ["高级人民法院", false],
  ["中级人民法院", false],
  ["人民代表大会", false],
  ["人大常委会", true],
  ["政协委员会", true],
  ["监察委员会", true],
  ["管理委员会", true],
  ["村民委员会", false],
  ["居民委员会", false],
  ["人民政府", true],
  ["人民法院", false],
  ["人民检察院", false],
  ["行政公署", true],
  ["纪委监委", true],
  ["街道办事处", true],
  ["管委会", true],
  ["办事处", false],
  ["村委会", false],
  ["居委会", false],
  ["政府", true],
  ["政协", true],
  ["纪委", true],
  ["监委", false],
];

export const TIER1_DIRECT_ORG_SUFFIXES_RAW: readonly string[] = [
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
  // 政府组成部门、挂牌机构与高频直属事业单位补全（全国通用标准名称 + 常见简称）
  "教育体育厅",
  "教育体育局",
  "教育和体育局",
  "体育局",
  "教体局",
  "民族宗教事务委员会",
  "民族宗教事务局",
  "民族事务委员会",
  "宗教事务局",
  "民宗委",
  "民宗局",
  "广播电视局",
  "广电局",
  "新闻出版广电局",
  "新闻出版局",
  "版权局",
  "文化广电旅游局",
  "文化广电和旅游局",
  "粮食和物资储备局",
  "粮食和储备局",
  "粮食局",
  "粮储局",
  "能源局",
  "档案局",
  "公务员局",
  "国家密码管理局",
  "密码管理局",
  "互联网信息办公室",
  "公共资源交易管理局",
  "政务服务和大数据管理局",
  "大数据管理局",
  "数据管理局",
  "人民防空办公室",
  "人防办",
  "国防动员办公室",
  "国动办",
  "国防科技工业办公室",
  "无线电管理办公室",
  "无线电管理局",
  "中小企业局",
  "中小企业发展促进局",
  "外国专家局",
  "畜牧兽医局",
  "农业局",
  "林业局",
  "水利厅",
  "林业和草原厅",
  "海洋和渔业局",
  "海洋与渔业局",
  "渔业局",
  "乡村振兴局",
  "文物局",
  "中医药管理局",
  "中医药局",
  "防治艾滋病局",
  "疾病预防控制局",
  "疾控局",
  "药品监督管理局",
  "药监局",
  "食品药品监督管理局",
  "知识产权局",
  "投资促进局",
  "招商引资局",
  "搬迁安置办公室",
  "地方志办公室",
  "地方志编纂委员会办公室",
  "史志办公室",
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
  "地方民航发展局",
  "地方铁路发展局",
  "城市管理局",
  "综合执法局",
  "人力资源和社会保障厅",
  "住房和城乡建设厅",
  "退役军人事务厅",
  "国家安全厅",
  "广播电视台",
  "住房公积金管理中心",
  "行政管理干部学校",
  "干部学院",
  "社会主义学院",
  "机关事务服务中心",
  "机关事务中心",
  "社会保险事业中心",
  "就业服务中心",
  // 乡镇/街道派驻与直属站所、基层医疗及公立医疗卫生机构（反馈 #60 / #61-A）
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

const TIER2_BODY_ONLY_DEPTS_RAW: readonly string[] = [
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

const VERTICAL_SYSTEM_TAILS: readonly string[] = [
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

const ORG_TAIL_EXTENSIONS: readonly string[] = ["办公厅", "办公室"];

const CCP_DIRECT_ORGAN_SUFFIXES: readonly string[] = [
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

const ELIDED_LEVEL_DIRECT_ORGAN_SUFFIXES: readonly string[] = [
  "直机关工作委员会",
  "直机关工委",
];

const COMPOSITIONAL_DEPT_HEADS: readonly string[] = [
  "工作领导小组",
  "指导委员会",
  "工作委员会",
  "领导小组",
  "委员会",
  "指挥部",
  "工作专班",
  "联席会议",
];

const COMPOSITIONAL_DEPT_TAILS: readonly string[] = [
  "联络办公室",
  "办公厅",
  "办公室",
  "秘书组",
  "秘书处",
  "综合组",
];

const COMPOSITIONAL_OFFICE_SUFFIXES: readonly string[] = [
  "工作联络办公室",
  "联络办公室",
  "工作办公室",
  "办公室",
];

const THEME_STOP_CHARS = new Set<string>([
  "的", "地", "得", "了", "着", "过", "在", "于", "向", "对", "把", "被", "将", "由", "从", "到",
  "至", "并", "或", "及", "等", "是", "有", "无", "为", "与", "就", "都", "也", "还", "再", "又",
  "已", "曾", "正", "拟", "要", "需", "应", "须", "可", "能", "会", "请", "各", "该", "本", "其",
  "此", "这", "那", "某", "个", "名", "位", "次", "项", "条", "份",
]);

const THEME_STOP_WORDS: readonly string[] = [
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

const BARE_WEI_NEXT_BLOCKED = new Set<string>([
  "托", "派", "任", "员", "屈", "曲", "婉", "靡", "琐", "实", "顿", "身", "蛇", "罪", "过", "内",
  "外",
]);

const SORTED_TIER1_SUFFIXES: readonly string[] = Array.from(
  new Set(TIER1_DIRECT_ORG_SUFFIXES_RAW)
).sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));

const SORTED_BODY_DEPT_SUFFIXES: readonly string[] = Array.from(
  new Set([...TIER1_DIRECT_ORG_SUFFIXES_RAW, ...TIER2_BODY_ONLY_DEPTS_RAW])
).sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));

function isHanChar(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 0x4e00 && code <= 0x9fa5;
}

function endsWithTailExt(s: string): boolean {
  return (
    s.endsWith("办公厅") ||
    s.endsWith("办公室") ||
    s.endsWith("秘书组") ||
    s.endsWith("秘书处") ||
    s.endsWith("综合组")
  );
}

function appendOptionalTail(rest: string, baseLen: number): number {
  const base = rest.slice(0, baseLen);
  if (endsWithTailExt(base)) return baseLen;
  let len = baseLen;
  const tail = rest.slice(len);
  if (base.endsWith("办")) {
    for (const rem of ["公室", "公厅"]) {
      if (tail.startsWith(rem)) return len + rem.length;
    }
    return len;
  }
  if (isMedicalBase(base)) {
    for (const campus of MEDICAL_CAMPUS_TAILS) {
      if (tail.startsWith(campus)) {
        len += campus.length;
        break;
      }
    }
  }
  const tailAfterCampus = rest.slice(len);
  for (const ext of ORG_TAIL_EXTENSIONS) {
    if (tailAfterCampus.startsWith(ext)) return len + ext.length;
  }
  return len;
}

function isValidCompositionalTheme(theme: string, minChars: number, maxChars: number): boolean {
  if (theme.length < minChars || theme.length > maxChars) return false;
  for (let i = 0; i < theme.length; i += 1) {
    const ch = theme[i];
    if (!isHanChar(ch) || THEME_STOP_CHARS.has(ch)) return false;
  }
  return !THEME_STOP_WORDS.some((w) => theme.includes(w));
}

function matchCompositionalDeptLen(rest: string): number | null {
  let hanEnd = 0;
  while (hanEnd < rest.length && hanEnd < 25 && isHanChar(rest[hanEnd])) {
    hanEnd += 1;
  }
  if (hanEnd < 5) return null;

  const maxTheme = Math.min(14, hanEnd);
  for (let themeLen = 2; themeLen <= maxTheme; themeLen += 1) {
    const theme = rest.slice(0, themeLen);
    if (
      THEME_STOP_CHARS.has(theme[themeLen - 1]) ||
      THEME_STOP_WORDS.some((w) => theme.includes(w))
    ) {
      break;
    }
    const afterTheme = rest.slice(themeLen);

    for (const head of COMPOSITIONAL_DEPT_HEADS) {
      if (afterTheme.startsWith(head)) {
        if (!isValidCompositionalTheme(theme, 2, 14)) continue;
        let total = themeLen + head.length;
        const afterHead = rest.slice(total);
        for (const tail of COMPOSITIONAL_DEPT_TAILS) {
          if (afterHead.startsWith(tail)) {
            total += tail.length;
            break;
          }
        }
        return total;
      }
    }

    if (themeLen <= 8) {
      for (const officeSuf of COMPOSITIONAL_OFFICE_SUFFIXES) {
        if (afterTheme.startsWith(officeSuf) && isValidCompositionalTheme(theme, 2, 8)) {
          return themeLen + officeSuf.length;
        }
      }
    }
  }
  return null;
}

function matchSuffixListBracketedLen(rest: string, suffixes: readonly string[]): number | null {
  let openIdx = -1;
  let openCh = "";
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i];
    if (ch === "（" || ch === "(") {
      openIdx = i;
      openCh = ch;
      break;
    }
    if (!isHanChar(ch) || i >= 12) return null;
  }
  if (openIdx <= 0) return null;
  const closeCh = openCh === "（" ? "）" : ")";
  const innerStart = openIdx + 1;
  let closeIdx = -1;
  for (let i = innerStart; i < rest.length; i += 1) {
    const ch = rest[i];
    if (ch === closeCh) {
      closeIdx = i;
      break;
    }
    if (!isHanChar(ch) || THEME_STOP_CHARS.has(ch) || i - innerStart >= 4) return null;
  }
  if (closeIdx <= innerStart) return null;
  const afterStart = closeIdx + 1;
  if (afterStart >= rest.length || !isHanChar(rest[afterStart])) return null;
  let afterHanEnd = afterStart;
  while (afterHanEnd < rest.length && afterHanEnd - afterStart < 24 && isHanChar(rest[afterHanEnd])) {
    afterHanEnd += 1;
  }
  const prefix = rest.slice(0, openIdx);
  const normalized = prefix + rest.slice(afterStart, afterHanEnd);
  const bracketSegLen = afterStart - openIdx;
  const matched = suffixes.find((s) => normalized.startsWith(s) && s.length > prefix.length);
  if (!matched) return null;
  return appendOptionalTail(rest, matched.length + bracketSegLen);
}

function matchSuffixListLen(rest: string, suffixes: readonly string[]): number | null {
  const suf = suffixes.find((s) => rest.startsWith(s));
  if (suf) return appendOptionalTail(rest, suf.length);
  return matchSuffixListBracketedLen(rest, suffixes);
}

function matchDeptAfterBodyLen(rest: string, allowCompositional = true): number | null {
  let best = matchSuffixListLen(rest, SORTED_BODY_DEPT_SUFFIXES);
  if (allowCompositional) {
    const compLen = matchCompositionalDeptLen(rest);
    if (compLen !== null && (best === null || compLen > best)) {
      best = compLen;
    }
  }
  return best;
}

function matchTier1DirectLen(rest: string): number | null {
  return matchSuffixListLen(rest, SORTED_TIER1_SUFFIXES);
}

function matchLeftPrefix(text: string, regionStart: number): [PrefixKind, number] | null {
  const before = text.slice(0, regionStart);
  for (const [prefix, kind] of PUBLIC_ORG_PREFIXES) {
    if (before.endsWith(prefix)) {
      return [kind, regionStart - prefix.length];
    }
  }
  return null;
}

function regionSupportsWeiShort(regionText: string, bounds: [number, number]): boolean {
  const tailLv = bounds[1];
  return (
    tailLv >= 1 &&
    tailLv <= 3 &&
    (regionText.endsWith("省") ||
      regionText.endsWith("市") ||
      regionText.endsWith("州") ||
      regionText.endsWith("县") ||
      regionText.endsWith("区") ||
      regionText.endsWith("盟") ||
      regionText.endsWith("旗"))
  );
}

function regionIsStreetOrZone(regionText: string, bounds: [number, number]): boolean {
  return (
    bounds[1] === 4 ||
    regionText.endsWith("街道") ||
    regionText.endsWith("开发区") ||
    regionText.endsWith("高新区") ||
    regionText.endsWith("经开区") ||
    regionText.endsWith("示范区") ||
    regionText.endsWith("保税区") ||
    regionText.endsWith("自贸区") ||
    regionText.endsWith("合作区") ||
    regionText.endsWith("新片区") ||
    regionText.endsWith("新区")
  );
}

interface OrgProposal {
  start: number;
  end: number;
  regionStart: number;
  regionEnd: number;
}

function consider(best: OrgProposal | null, cand: OrgProposal): OrgProposal {
  if (!best) return cand;
  const candLen = cand.end - cand.start;
  const curLen = best.end - best.start;
  if (candLen > curLen || (candLen === curLen && cand.start < best.start)) {
    return cand;
  }
  return best;
}

function proposePublicOrg(
  text: string,
  regionStart: number,
  regionEnd: number,
  bounds: [number, number]
): OrgProposal | null {
  const regionText = text.slice(regionStart, regionEnd);
  const rest = text.slice(regionEnd);
  if (!rest) return null;

  const leftPrefix = matchLeftPrefix(text, regionStart);
  let best: OrgProposal | null = null;

  const ccpStart = leftPrefix && leftPrefix[0] === "ccp" ? leftPrefix[1] : null;

  // Family 1a: `工作委员会` / `委员会`
  for (const body of ["工作委员会", "委员会"]) {
    if (rest.startsWith(body)) {
      const afterBody = rest.slice(body.length);
      const deptLen = matchDeptAfterBodyLen(afterBody);
      if (ccpStart !== null) {
        best = consider(best, {
          start: ccpStart,
          end: regionEnd + body.length + (deptLen ?? 0),
          regionStart,
          regionEnd,
        });
      } else if (leftPrefix === null) {
        if (deptLen !== null) {
          best = consider(best, {
            start: regionStart,
            end: regionEnd + body.length + deptLen,
            regionStart,
            regionEnd,
          });
        } else if (body === "工作委员会" && regionIsStreetOrZone(regionText, bounds)) {
          best = consider(best, {
            start: regionStart,
            end: regionEnd + body.length,
            regionStart,
            regionEnd,
          });
        }
      }
    }
  }

  // Family 1b: Short connector `委`
  if (rest.startsWith("委") && !rest.startsWith("委员会") && regionSupportsWeiShort(regionText, bounds)) {
    const afterWei = rest.slice(1);
    const allowComp = ccpStart !== null || !afterWei[0] || !BARE_WEI_NEXT_BLOCKED.has(afterWei[0]);
    const deptLen = matchDeptAfterBodyLen(afterWei, allowComp);
    if (deptLen !== null) {
      best = consider(best, {
        start: ccpStart ?? regionStart,
        end: regionEnd + 1 + deptLen,
        regionStart,
        regionEnd,
      });
    } else if (ccpStart !== null) {
      if (afterWei[0] !== "员") {
        best = consider(best, {
          start: ccpStart,
          end: regionEnd + 1,
          regionStart,
          regionEnd,
        });
      }
    } else if (leftPrefix === null) {
      const nextCh = afterWei[0];
      if (!nextCh || !BARE_WEI_NEXT_BLOCKED.has(nextCh)) {
        best = consider(best, {
          start: regionStart,
          end: regionEnd + 1,
          regionStart,
          regionEnd,
        });
      }
    }
  }

  // Family 1c: `党工委` / `党委` / `工委`
  for (const body of ["党工委", "党委", "工委"]) {
    if (rest.startsWith(body)) {
      const allowed = body === "工委" ? ccpStart !== null || regionIsStreetOrZone(regionText, bounds) : true;
      if (allowed) {
        const afterBody = rest.slice(body.length);
        const deptLen = matchDeptAfterBodyLen(afterBody) ?? 0;
        best = consider(best, {
          start: ccpStart ?? regionStart,
          end: regionEnd + body.length + deptLen,
          regionStart,
          regionEnd,
        });
      }
    }
  }

  // Family 1d: CCP discipline inspection exception
  if (ccpStart !== null) {
    for (const disc of ["纪律检查委员会", "纪委监委", "纪委"]) {
      if (rest.startsWith(disc)) {
        const afterDisc = rest.slice(disc.length);
        const extra = matchDeptAfterBodyLen(afterDisc) ?? 0;
        const end = regionEnd + appendOptionalTail(rest, disc.length + extra);
        best = consider(best, {
          start: ccpStart,
          end,
          regionStart,
          regionEnd,
        });
        break;
      }
    }
  }

  // Family 1e: Direct CCP organ working-committee suffixes & elided-level forms
  for (const suf of CCP_DIRECT_ORGAN_SUFFIXES) {
    if (rest.startsWith(suf)) {
      const extLen = appendOptionalTail(rest, suf.length);
      best = consider(best, {
        start: ccpStart ?? regionStart,
        end: regionEnd + extLen,
        regionStart,
        regionEnd,
      });
      break;
    }
  }
  if (regionSupportsWeiShort(regionText, bounds)) {
    for (const suf of ELIDED_LEVEL_DIRECT_ORGAN_SUFFIXES) {
      if (rest.startsWith(suf)) {
        const extLen = appendOptionalTail(rest, suf.length);
        best = consider(best, {
          start: ccpStart ?? regionStart,
          end: regionEnd + extLen,
          regionStart,
          regionEnd,
        });
        break;
      }
    }
  }

  // Family 2: CPPCC / Youth League / Eight Democratic Parties
  if (
    leftPrefix &&
    (leftPrefix[0] === "cppcc" ||
      leftPrefix[0] === "youth_league" ||
      leftPrefix[0] === "democratic_party")
  ) {
    const pStart = leftPrefix[1];
    for (const body of ["工作委员会", "委员会", "委"]) {
      if (body === "委" && (!regionSupportsWeiShort(regionText, bounds) || rest.startsWith("委员会"))) {
        continue;
      }
      if (rest.startsWith(body)) {
        const afterBody = rest.slice(body.length);
        const extra = matchDeptAfterBodyLen(afterBody) ?? 0;
        best = consider(best, {
          start: pStart,
          end: regionEnd + body.length + extra,
          regionStart,
          regionEnd,
        });
        break;
      }
    }
  }

  // Family 3: Vertical management systems
  if (leftPrefix && leftPrefix[0] === "vertical_system") {
    const pStart = leftPrefix[1];
    for (const tail of VERTICAL_SYSTEM_TAILS) {
      if (rest.startsWith(tail)) {
        const end = regionEnd + appendOptionalTail(rest, tail.length);
        best = consider(best, {
          start: pStart,
          end,
          regionStart,
          regionEnd,
        });
        break;
      }
    }
  }

  // Family 4: Strong gov / legislative / CPPCC / judicial / grassroots bodies
  for (const [body, allowsSubDept] of STRONG_GOV_BODIES) {
    if (rest.startsWith(body)) {
      const afterBody = rest.slice(body.length);
      const subLen = allowsSubDept ? matchDeptAfterBodyLen(afterBody) ?? 0 : 0;
      const extLen = subLen > 0 ? body.length + subLen : appendOptionalTail(rest, body.length);
      best = consider(best, {
        start: regionStart,
        end: regionEnd + extLen,
        regionStart,
        regionEnd,
      });
      break;
    }
  }

  // Special: `<Region> + 人大 + <sub-dept>` (never bare `人大代表`)
  if (rest.startsWith("人大") && !rest.startsWith("人大常委会")) {
    const dlen = matchDeptAfterBodyLen(rest.slice(2));
    if (dlen !== null) {
      best = consider(best, {
        start: regionStart,
        end: regionEnd + 2 + dlen,
        regionStart,
        regionEnd,
      });
    }
  }

  // Direct Tier-1 suffix
  const directLen = matchTier1DirectLen(rest);
  if (directLen !== null) {
    best = consider(best, {
      start: regionStart,
      end: regionEnd + directLen,
      regionStart,
      regionEnd,
    });
  }

  // Ordinal public hospital (`楚雄州第二人民医院`, `云南省第一医院`, `东院区`)
  const ordMatch = ORDINAL_HOSPITAL_RE.exec(rest);
  if (ordMatch && ordMatch[0]) {
    best = consider(best, {
      start: regionStart,
      end: regionEnd + ordMatch[0].length,
      regionStart,
      regionEnd,
    });
  }

  return best;
}

const MEDICAL_CAMPUS_TAILS: readonly string[] = [
  "东院区", "西院区", "南院区", "北院区", "新院区", "老院区", "分院", "总院",
];

function isMedicalBase(base: string): boolean {
  return (
    base.endsWith("医院") ||
    base.endsWith("附院") ||
    base.endsWith("卫生院") ||
    base.endsWith("保健院") ||
    base.endsWith("精神卫生中心") ||
    base.endsWith("妇幼保健计划生育服务中心")
  );
}

const ORDINAL_HOSPITAL_RE =
  /^第[一二三四五六七八九十\d]{1,3}(?:人民|中心|中医|中西医结合|附属)?医院(?:东院区|西院区|南院区|北院区|新院区|老院区|分院|总院)?(?:办公室|办公厅)?/;

const GRASSROOTS_HARD_DELIMS = new Set(
  "的在到赴从自于往经由及与和或对向至为是被让给着了过请".split("")
);
const GRASSROOTS_LEAD_CUES: readonly string[] = [
  "前往", "走访", "深入", "位于", "来到", "调研", "考察", "慰问", "帮扶", "联系",
  "通知", "通报", "关于", "联合", "协调", "指导", "督导", "检查", "推进", "落实",
  "召开", "举办", "报告", "报送", "抄送", "印发", "下发", "发布", "包括", "涉及",
  "涵盖", "来自", "回到", "走进", "组织", "开展", "支持", "服务", "覆盖",
];
const GRASSROOTS_STOP_STEMS = new Set([
  "本", "各", "该", "某", "其", "此", "这", "那", "农村", "城市", "乡镇", "社区",
  "标准化", "示范", "重点", "先进", "优秀", "文明", "星级", "规范化", "基层",
  "有关", "相关", "所属", "下属", "辖区", "所有", "全部", "多个", "部分", "建设",
]);
const GRASSROOTS_RE =
  /([\u4e00-\u9fa5]{2,24})(村民委员会|居民委员会|村委会|居委会|村党支部|村党总支|村卫生室)(?:办公室)?/g;

const GRASSROOTS_BARE_AFTER_HE = new Set([
  "小区", "社区", "花园", "家园", "公寓", "新村", "广场", "大厦", "大楼", "片区", "村",
]);
const GRASSROOTS_HE_NAME_SECOND = new Set([
  "平", "谐", "顺", "睦", "美", "兴", "丰", "润", "安", "泰",
]);

function trimGrassrootsLead(text: string, rawStart: number, bodyEnd: number): number {
  if (rawStart >= bodyEnd || bodyEnd > text.length) {
    return Math.min(rawStart, bodyEnd);
  }
  let start = rawStart;
  while (true) {
    const body = text.slice(start, bodyEnd);
    let bestCut = -1;
    for (let i = 0; i < body.length; i++) {
      if (GRASSROOTS_HARD_DELIMS.has(body[i]) && body.length - (i + 1) >= 2) {
        if (body[i] === "和") {
          const rest = body.slice(i + 1);
          if (GRASSROOTS_BARE_AFTER_HE.has(rest)) continue;
          if (i === 0 && rest.length > 0 && GRASSROOTS_HE_NAME_SECOND.has(rest[0])) continue;
        }
        bestCut = i + 1;
      }
    }
    if (bestCut !== -1) start += bestCut;
    else break;
  }
  while (true) {
    const body = text.slice(start, bodyEnd);
    let stripped = false;
    for (const cue of GRASSROOTS_LEAD_CUES) {
      if (body.startsWith(cue) && body.length - cue.length >= 2) {
        start += cue.length;
        stripped = true;
        break;
      }
    }
    if (!stripped) break;
  }
  for (const cue of GRASSROOTS_LEAD_CUES) {
    const body = text.slice(start, bodyEnd);
    const pos = body.lastIndexOf(cue);
    if (pos !== -1) {
      const after = pos + cue.length;
      if (body.length - after >= 2) start += after;
    }
  }
  return start;
}

function collectGrassrootsProposals(
  text: string,
  anchors: Array<[number, number, [number, number]]>,
  whitelist: ReadonlySet<string>,
  wlRanges: Array<[number, number]>
): OrgProposal[] {
  const props: OrgProposal[] = [];
  GRASSROOTS_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = GRASSROOTS_RE.exec(text)) !== null) {
    const rawStart = m.index;
    const bodyEnd = rawStart + m[1].length;
    const end = rawStart + m[0].length;
    let start = trimGrassrootsLead(text, rawStart, bodyEnd);
    let anchorRegion: [number, number] | null = null;
    for (const [aStart, aEnd] of anchors) {
      if (
        aEnd <= bodyEnd &&
        aStart <= start &&
        aEnd >= start &&
        (aEnd === bodyEnd || trimGrassrootsLead(text, aEnd, bodyEnd) === aEnd)
      ) {
        if (!anchorRegion || aEnd - aStart > anchorRegion[1] - anchorRegion[0]) {
          anchorRegion = [aStart, aEnd];
        }
      }
    }
    if (anchorRegion && anchorRegion[0] < start) {
      start = anchorRegion[0];
    }
    const stem = text.slice(start, bodyEnd);
    const checkStem = anchorRegion && anchorRegion[1] < bodyEnd ? text.slice(anchorRegion[1], bodyEnd) : stem;
    let normStem = checkStem;
    if (normStem.endsWith("村")) normStem = normStem.slice(0, -1);
    else if (normStem.endsWith("社区")) normStem = normStem.slice(0, -2);
    const anchoredExact = anchorRegion !== null && stem === text.slice(anchorRegion[0], anchorRegion[1]);
    let blocked = false;
    for (const stop of GRASSROOTS_STOP_STEMS) {
      if (checkStem === stop || normStem === stop || normStem.endsWith(stop)) {
        blocked = true;
        break;
      }
    }
    if (!anchoredExact && (normStem.length < 2 || blocked)) continue;
    const regionStart = anchorRegion ? anchorRegion[0] : start;
    const regionEnd = anchorRegion ? anchorRegion[1] : start;
    const prop: OrgProposal = { start, end, regionStart, regionEnd };
    if (!blockedByWhitelistSymmetric(text, prop, whitelist, wlRanges)) {
      props.push(prop);
    }
  }
  return props;
}

function blockedByWhitelistSymmetric(
  text: string,
  prop: OrgProposal,
  whitelist: ReadonlySet<string>,
  wlRanges: Array<[number, number]>
): boolean {
  const fullText = text.slice(prop.start, prop.end);
  if (whitelist.has(fullText)) return true;
  return wlRanges.some(([ws, we]) => {
    if (!(ws < prop.end && prop.start < we)) return false;
    const insidePrefix = ws >= prop.start && we <= prop.regionStart;
    const insideSuffix = ws >= prop.regionEnd && we <= prop.end;
    return !(insidePrefix || insideSuffix);
  });
}

function collectRegionAnchors<T extends MergeableSpan>(
  text: string,
  spans: T[],
  whitelist: ReadonlySet<string>,
  allowInternalRegionLookup: boolean,
  mergeAdjacentRegions: boolean
): Array<[number, number, [number, number]]> {
  let anchorSpans: MergeableSpan[] = spans
    .filter((s) => s.category === "region" && s.customCode === undefined)
    .map((s) => ({ ...s }));

  if (allowInternalRegionLookup) {
    const internal = findRegionRanges(
      text,
      { admin: true, town: true, mergeAdjacent: false },
      whitelist
    );
    for (const cand of internal) {
      const overlapsExisting = spans.some((s) => cand.start < s.end && s.start < cand.end);
      if (!overlapsExisting) {
        anchorSpans.push({
          start: cand.start,
          end: cand.end,
          text: cand.text,
          category: "region",
          source: "regex",
        });
      }
    }
  }

  anchorSpans.sort((a, b) => a.start - b.start);
  if (mergeAdjacentRegions) {
    anchorSpans = mergeAdjacentRegionSpans(text, anchorSpans);
  }

  const anchors: Array<[number, number, [number, number]]> = [];
  for (const s of anchorSpans) {
    const bounds = regionAdminLevelBounds(s.text);
    if (bounds) {
      anchors.push([s.start, s.end, bounds]);
    }
  }
  return anchors;
}

/**
 * Mirror of Rust's `resolve_public_org_spans`.
 * Unified 5-slot public institution compositional pass with cross-source superset absorption.
 */
export function resolvePublicOrgSpans<T extends MergeableSpan>(
  text: string,
  spans: T[],
  whitelist: ReadonlySet<string>,
  allowInternalRegionLookup: boolean,
  mergeAdjacentRegions: boolean
): T[] {
  const anchors = collectRegionAnchors(
    text,
    spans,
    whitelist,
    allowInternalRegionLookup,
    mergeAdjacentRegions
  );
  const wlRanges = findWhitelistRanges(text, whitelist);
  const rawProposals: OrgProposal[] = [];
  for (const [rStart, rEnd, bounds] of anchors) {
    const prop = proposePublicOrg(text, rStart, rEnd, bounds);
    if (prop && !blockedByWhitelistSymmetric(text, prop, whitelist, wlRanges)) {
      rawProposals.push(prop);
    }
  }
  rawProposals.push(...collectGrassrootsProposals(text, anchors, whitelist, wlRanges));
  if (rawProposals.length === 0) return spans;

  rawProposals.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const chosen: OrgProposal[] = [];
  for (const prop of rawProposals) {
    if (chosen.some((c) => prop.start < c.end && c.start < prop.end)) continue;
    const validAbsorption = spans
      .filter((s) => s.start < prop.end && prop.start < s.end)
      .every(
        (s) =>
          s.start >= prop.start &&
          s.end <= prop.end &&
          s.customCode === undefined &&
          (s.category === "region" || s.category === "org")
      );
    if (validAbsorption) {
      chosen.push(prop);
    }
  }
  if (chosen.length === 0) return spans;

  chosen.sort((a, b) => a.start - b.start);

  const out: T[] = [];
  let si = 0;
  let pi = 0;
  while (pi < chosen.length) {
    const prop = chosen[pi];
    while (si < spans.length && spans[si].end <= prop.start) {
      out.push({ ...spans[si] });
      si += 1;
    }
    let hasDict = false;
    while (si < spans.length && spans[si].start < prop.end) {
      if (spans[si].source === "dict") hasDict = true;
      si += 1;
    }
    out.push({
      start: prop.start,
      end: prop.end,
      text: text.slice(prop.start, prop.end),
      category: "org",
      source: hasDict ? "dict" : "regex",
    } as T);
    pi += 1;
  }
  while (si < spans.length) {
    out.push({ ...spans[si] });
    si += 1;
  }
  return out;
}

export interface PublicOrgParts {
  prefix: string;
  atoms: RegionAtom[];
  bodyAndDept: string;
}

const EMPTY_WHITELIST: ReadonlySet<string> = new Set();

/**
 * Mirror of Rust's `parse_public_org_parts`.
 * Decomposes a single public institution string into `prefix + region atoms + bodyAndDept`
 * using the exact same 5-slot grammar as `proposePublicOrg` (Single Source of Truth).
 */
export function parsePublicOrgParts(orig: string): PublicOrgParts | null {
  const trimmed = orig.trim();
  if (!trimmed) return null;

  let candidatePrefixLen = 0;
  for (const [prefix] of PUBLIC_ORG_PREFIXES) {
    if (trimmed.startsWith(prefix) && trimmed.length > prefix.length) {
      candidatePrefixLen = prefix.length;
      break;
    }
  }

  const searchSlice = trimmed.slice(candidatePrefixLen);
  const regionSpans = findRegionRanges(
    searchSlice,
    { admin: true, town: true, mergeAdjacent: true },
    EMPTY_WHITELIST
  )
    .filter((s) => s.start === 0)
    .sort((a, b) => b.end - a.end);

  for (const reg of regionSpans) {
    const rStart = candidatePrefixLen;
    const rEnd = candidatePrefixLen + reg.end;
    const bounds = regionAdminLevelBounds(trimmed.slice(rStart, rEnd));
    if (!bounds) continue;
    const prop = proposePublicOrg(trimmed, rStart, rEnd, bounds);
    if (prop && prop.start === 0 && prop.end === trimmed.length) {
      const prefix = trimmed.slice(0, prop.regionStart);
      const region = trimmed.slice(prop.regionStart, prop.regionEnd);
      const bodyAndDept = trimmed.slice(prop.regionEnd);
      if (!bodyAndDept || bodyAndDept.includes("（") || bodyAndDept.includes("(")) {
        return null;
      }
      const atoms = splitRegionAtoms(region);
      if (!atoms) return null;
      return { prefix, atoms, bodyAndDept };
    }
  }
  return null;
}
