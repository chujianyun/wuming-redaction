// 1:1 TypeScript mirror of `src-tauri/src/redactor/addresses.rs` (Feedback #64).
// Deterministic L2 Chinese address & residential/building compound recognizer + Region+Address post-merge.

import { findWhitelistRanges, type MergeableSpan } from "./regionRules";

export interface AddressRange {
  start: number;
  end: number;
  text: string;
  category: "address";
}

const TIER1A_SUFFIXES: readonly string[] = [
  "住宅小区",
  "小区",
  "佳苑",
  "嘉苑",
  "雅苑",
  "丽苑",
  "锦苑",
  "公馆",
  "华府",
  "名邸",
];

const ALL_BUILDING_HEADS: readonly string[] = [
  "住宅小区", "写字楼", "大厦", "大楼", "小区", "社区", "花园", "家园", "公寓", "广场",
  "中心", "园区", "新村", "山庄", "公馆", "华府", "名邸", "佳苑", "嘉苑", "雅苑",
  "丽苑", "锦苑", "苑", "府", "城", "里", "院",
];

const BUILDING_UNIT_CUES: readonly string[] = [
  "号楼", "号院", "栋", "幢", "座", "单元", "层", "楼", "室", "F", "f",
];

const REGION_BOUNDARY_SUFFIXES: readonly string[] = [
  "街道办事处", "特别行政区", "民族乡", "民族镇", "自治州", "自治县", "自治旗",
  "高新区", "经开区", "开发区", "示范区", "保税区", "自贸区", "新区",
  "街道", "社区", "苏木", "省", "市", "州", "盟", "区", "县", "旗", "镇", "乡", "村",
];

const ADDRESS_HARD_DELIMS = new Set(
  "的地得之了着过在到赴从自于往经由及与或等对向将沿至为是有无被让给替按照据凭靠因以而且但却若如则便就都也还再又更最很太已曾正拟要需应须可能回会请住寄送".split(
    ""
  )
);

const ADDRESS_LEAD_CUES: readonly string[] = [
  "交货地址", "收货地址", "联系地址", "通讯地址", "注册地址", "办公地址", "家庭住址", "居住地址",
  "办公地在", "坐落于", "居住在", "步行可达", "地址", "住址", "位于", "设在", "地处", "入住",
  "搬至", "迁至", "迁入", "移至", "送至", "寄至", "寄到", "送到", "前往", "走进", "来到",
  "回到", "奔赴", "到达", "抵达", "经过", "途经", "途径", "来自", "走访", "调研", "考察",
  "慰问", "帮扶", "覆盖", "包括", "包含", "涉及", "涵盖", "改造", "整治", "提升", "升级",
  "推进", "推动", "建设", "打造", "完善", "加强", "开展", "组织", "举办", "召开", "管理",
  "服务", "治理", "靠近", "毗邻", "紧邻", "邻近", "距离", "可达", "围绕", "关于", "依托",
  "立足", "面向", "结合", "联合", "以及", "或者", "还有", "同时", "其中", "目前", "新增",
  "新建", "原有", "现有", "既有", "交付", "送达", "发货", "抄送", "报送",
];

const HE_NAME_SECOND_CHARS = new Set("平谐顺安瑞康泰悦美信鸣润风馨畅熙乐光宁盛".split(""));

const ORG_TAIL_YIELD: readonly string[] = [
  "居民委员会",
  "村民委员会",
  "居委会",
  "村委会",
  "党支部",
  "党总支",
];

const COMMON_GENERIC_STEMS: readonly string[] = [
  "本", "该", "某", "各", "此", "其", "这", "那", "一", "两", "几", "多", "大", "小", "新", "老", "旧",
  "老旧", "新建", "既有", "原有", "现有", "未来", "现代", "传统", "特色", "精品", "高档", "高端",
  "普通", "一般", "大型", "小型", "中型", "周边", "附近", "相邻", "邻近", "相关", "有关", "所在",
  "所属", "下属", "辖区", "各类", "各大", "各个", "多个", "部分", "所有", "全部", "整个", "全区",
  "全市", "全县", "全省", "全国", "国际", "全球", "城市", "城镇", "农村", "乡村", "城乡", "基层",
  "示范", "试点", "重点", "核心", "文明", "平安", "幸福", "和谐", "健康", "美丽", "绿色", "低碳",
  "生态", "智慧", "数字", "智能", "花园式", "封闭", "开放", "开放式", "标准", "标准化", "规范",
  "规范化", "优质", "先进", "优秀", "星级", "便民", "公共", "私人", "私家", "公办", "民办",
  "改造", "整治", "提升", "升级", "建设", "规划", "管理", "服务", "治理", "配套", "环境", "设施",
  "安全", "消防", "卫生", "绿化", "停车", "供暖", "供电", "供水", "管网", "物业", "业主", "居民",
  "小区", "社区", "村居", "党群", "综治", "政务", "医保",
  "完善", "推进", "推动", "加强", "开展", "打造", "构建", "优化", "深化", "落实", "创新", "探索",
  "融入", "发展", "促进", "支持", "鼓励", "引导", "覆盖", "包括", "包含", "涉及", "涵盖",
];

const XIAOQU_STOP_STEMS: readonly string[] = [
  "住宅", "商品房", "商品", "安置", "回迁", "保障", "保障性", "廉租", "公租", "经适", "经济适用",
  "拆迁", "涉农", "无物业", "弃管", "老旧住宅", "居民住宅", "高层住宅", "多层住宅", "别墅",
  "生活", "居住", "家属", "宿舍", "单位", "棚改", "农转非",
];

const HUAYUAN_STOP_STEMS: readonly string[] = [
  "空中", "屋顶", "楼顶", "阳台", "庭院", "秘密", "玫瑰", "牡丹", "樱花", "月季", "郁金香",
  "植物", "湿地", "街头", "街角", "口袋", "袖珍", "迷你", "室内", "室外", "后", "前", "中",
  "百", "御", "大", "小",
];

const JIAYUAN_STOP_STEMS: readonly string[] = [
  "精神", "共同", "美好", "温馨", "温暖", "网上", "网络", "虚拟", "地球", "人类", "自然",
  "农民", "职工", "青年", "儿童", "老人", "老年", "党员", "群众", "干部", "文化", "音乐",
  "书香", "梦想", "心灵", "灵魂", "希望", "快乐", "爱心",
];

const GONGYU_STOP_STEMS: readonly string[] = [
  "单身", "酒店", "酒店式", "服务", "服务式", "人才", "青年", "长租", "短租", "白领", "蓝领",
  "老年", "养老", "学生", "大学", "研究生", "留学生", "职工", "员工", "教师", "专家", "博士",
  "精装", "简装", "商务", "合租", "群租", "产权", "商住", "loft", "复式", "跃层", "品牌",
];

const DASHA_STOP_STEMS: readonly string[] = [
  "办公", "商务", "综合", "写字", "摩天", "高楼", "高层", "超高层", "金融", "商业", "百货",
  "主体", "主", "副", "综合办公", "行政办公", "科研", "研发", "实验", "教学", "门诊", "住院",
  "急救", "科技", "信息", "通信", "电信", "邮政", "广电", "新闻", "传媒",
];

const GUANGCHANG_STOP_STEMS: readonly string[] = [
  "商业", "文化", "市民", "中心", "购物", "休闲", "体育", "健身", "运动", "音乐", "喷泉",
  "车站", "站前", "地下", "露天", "街心", "城市", "人民", "法治", "科普", "党建", "新时代",
  "主题", "下沉", "下沉式", "商业综合", "美食", "娱乐", "演艺", "活动", "集散", "停车",
];

const XINCUN_STOP_STEMS: readonly string[] = [
  "社会主义", "主义", "移民", "易地搬迁", "搬迁", "扶贫", "小康", "美丽乡村", "新农村", "农业",
  "渔业", "牧业", "林场", "农场",
];

const SHANZHUANG_STOP_STEMS: readonly string[] = [
  "农家", "农家乐", "休闲", "度假", "避暑", "温泉", "旅游", "康养", "生态旅游", "森林", "山水",
];

const H = "\\u4e00-\\u9fa5";
const HAN_CHAR_RE = /^[\u4e00-\u9fa5]$/;
const TIER1A_SET = new Set(TIER1A_SUFFIXES);
const ROAD_RE = new RegExp(
  `[${H}]{1,20}(?:路|街|大道|巷|弄|胡同)[0-9]{1,5}(?:-[0-9]{1,4})?(?:号院|号|弄)(?:附[0-9]{1,4}号)?(?:[${H}]{2,10}?(?:住宅小区|写字楼|小区|花园|家园|公寓|大厦|大楼|广场|新村|山庄|公馆|华府|名邸|佳苑|嘉苑|雅苑|丽苑|锦苑|园区|中心|苑|府|城|里|院))?(?:[ ]?(?:[0-9]{1,5}|[A-Za-z][0-9A-Za-z]?)(?:-[0-9A-Za-z]{1,4})?(?:期|区|号院|号楼|栋|幢|座|单元|层|楼|F|f|室|号)){0,5}`,
  "g"
);
const BUILDING_UNIT_RE = new RegExp(
  `[${H}]{2,20}?(?:住宅小区|写字楼|大厦|大楼|小区|社区|花园|家园|公寓|广场|中心|园区|新村|山庄|公馆|华府|名邸|佳苑|嘉苑|雅苑|丽苑|锦苑|苑|府|城|里|院)(?:[ ]?(?:[0-9]{1,5}|[A-Za-z][0-9A-Za-z]?)(?:-[0-9A-Za-z]{1,4})?(?:期|区|号院|号楼|栋|幢|座|单元|层|楼|F|f|室|号)){1,5}`,
  "g"
);
const STANDALONE_TIER1_SUFFIX_RE =
  /住宅小区|小区|佳苑|嘉苑|雅苑|丽苑|锦苑|公馆|华府|名邸|花园|家园|公寓|大厦|大楼|新村|山庄|广场/g;
const ROAD_NUM_PREFIX_RE = /^[0-9]{1,5}(?:-[0-9]{1,4})?(?:号院|号|弄)(?:附[0-9]{1,4}号)?/;

function overlapsAny(start: number, end: number, claimed: Array<[number, number]>): boolean {
  return claimed.some(([s, e]) => !(end <= s || start >= e));
}

function clampStartAfterClaimed(
  start: number,
  end: number,
  claimed: Array<[number, number]>
): number {
  let cur = start;
  for (const [cs, ce] of claimed) {
    if (cs < end && ce > cur && ce < end) cur = ce;
  }
  return cur;
}

function insideWhitelist(start: number, end: number, wlRanges: Array<[number, number]>): boolean {
  return wlRanges.some(([ws, we]) => ws <= start && end <= we);
}

function stripSuffixFrom(val: string, suffixes: readonly string[]): [string, string] | null {
  for (const suf of suffixes) {
    if (val.endsWith(suf)) {
      return [val.slice(0, -suf.length), suf];
    }
  }
  return null;
}

function suffixSpecificStops(suffix: string): readonly string[] {
  switch (suffix) {
    case "住宅小区":
    case "小区":
      return XIAOQU_STOP_STEMS;
    case "花园":
      return HUAYUAN_STOP_STEMS;
    case "家园":
      return JIAYUAN_STOP_STEMS;
    case "公寓":
      return GONGYU_STOP_STEMS;
    case "大厦":
    case "大楼":
      return DASHA_STOP_STEMS;
    case "广场":
      return GUANGCHANG_STOP_STEMS;
    case "新村":
      return XINCUN_STOP_STEMS;
    case "山庄":
      return SHANZHUANG_STOP_STEMS;
    default:
      return [];
  }
}

function isGenericCompoundStem(stem: string, suffix: string): boolean {
  if (!stem) return true;
  if (COMMON_GENERIC_STEMS.some((stop) => stem === stop || stem.endsWith(stop))) {
    return true;
  }
  return suffixSpecificStops(suffix).some((stop) => stem === stop || stem.endsWith(stop));
}

export function trimAddressLead(
  text: string,
  rawStart: number,
  bodyEnd: number,
  minLeft: number
): number {
  let start = rawStart;

  while (true) {
    const prevStart = start;

    // 1. Leading administrative region suffixes
    let body = text.slice(start, bodyEnd);
    let regionCut = -1;
    for (const suf of REGION_BOUNDARY_SUFFIXES) {
      let at = 0;
      while ((at = body.indexOf(suf, at)) !== -1) {
        const after = at + suf.length;
        if (at >= 2 && body.length - after >= minLeft && after > regionCut) {
          regionCut = after;
        }
        at += 1;
      }
    }
    if (regionCut !== -1) {
      start += regionCut;
      continue;
    }

    // 2. Multi-char verb/preposition cues BEFORE single-char delims
    body = text.slice(start, bodyEnd);
    let cueCut = -1;
    for (const cue of ADDRESS_LEAD_CUES) {
      const pos = body.lastIndexOf(cue);
      if (pos !== -1) {
        const after = pos + cue.length;
        if (body.length - after >= minLeft && after > cueCut) {
          cueCut = after;
        }
      }
    }
    if (cueCut !== -1) {
      start += cueCut;
      continue;
    }

    // 3. Hard single-char delimiters
    body = text.slice(start, bodyEnd);
    let delimCut = -1;
    for (let i = 0; i < body.length; i += 1) {
      if (ADDRESS_HARD_DELIMS.has(body[i]) && body.length - (i + 1) >= minLeft) {
        delimCut = i + 1;
      }
    }
    if (delimCut !== -1) {
      start += delimCut;
      continue;
    }

    // 4. Contextual '和' conjunction trimming
    body = text.slice(start, bodyEnd);
    let heCut = -1;
    for (let p = body.lastIndexOf("和"); p >= 0; p = p > 0 ? body.lastIndexOf("和", p - 1) : -1) {
      const rest = body.slice(p + 1);
      const startsBrand = rest.length > 0 && HE_NAME_SECOND_CHARS.has(rest[0]);
      if (!startsBrand && rest.length >= minLeft) {
        heCut = p + 1;
        break;
      }
    }
    if (heCut !== -1) {
      start += heCut;
      continue;
    }

    if (start === prevStart) break;
  }

  return start;
}

function findRoadNumberEndRel(matched: string): number {
  const firstDigit = matched.search(/[0-9]/);
  if (firstDigit < 0) return -1;
  const m = ROAD_NUM_PREFIX_RE.exec(matched.slice(firstDigit));
  return m ? firstDigit + m[0].length : -1;
}

function trimInvalidAttachedCompound(matched: string, numEndRel: number): number {
  const afterNum = matched.slice(numEndRel);
  if (!afterNum) return matched.length;
  const unitIdx = afterNum.search(/[0-9A-Za-z ]/);
  const compoundPart = unitIdx < 0 ? afterNum : afterNum.slice(0, unitIdx);
  if (!compoundPart) return matched.length;
  const split = stripSuffixFrom(compoundPart, ALL_BUILDING_HEADS);
  if (!split) return numEndRel;
  const [stem, suf] = split;
  const hasDelimOrCue =
    [...stem].some((c) => ADDRESS_HARD_DELIMS.has(c)) ||
    ADDRESS_LEAD_CUES.some((cue) => stem.includes(cue));
  if (stem.length < 2 || stem.length > 6 || hasDelimOrCue || isGenericCompoundStem(stem, suf)) {
    return numEndRel;
  }
  return matched.length;
}

export function findAddressRanges(
  text: string,
  whitelist: ReadonlySet<string>
): AddressRange[] {
  const wlRanges = findWhitelistRanges(text, whitelist);
  const out: AddressRange[] = [];
  const claimed: Array<[number, number]> = [];

  // Channel A1: Road + house number (+ optional attached compound + optional unit/room)
  ROAD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ROAD_RE.exec(text)) !== null) {
    let end = m.index + m[0].length;
    const rawSlice = text.slice(m.index, end);
    const firstDigitRel = rawSlice.search(/[0-9]/);
    if (firstDigitRel < 0) continue;

    const numEndRel = findRoadNumberEndRel(rawSlice);
    if (numEndRel > 0) {
      end = m.index + trimInvalidAttachedCompound(rawSlice, numEndRel);
    }
    const afterEnd = text.slice(end);
    if (ORG_TAIL_YIELD.some((t) => afterEnd.startsWith(t))) {
      const curNumEnd = findRoadNumberEndRel(text.slice(m.index, end));
      if (curNumEnd > 0 && m.index + curNumEnd < end) {
        end = m.index + curNumEnd;
      }
    }

    const roadEnd = m.index + firstDigitRel;
    const start = trimAddressLead(text, m.index, roadEnd, 2);
    if (roadEnd - start < 2 || start >= end || overlapsAny(start, end, claimed)) continue;
    const val = text.slice(start, end);
    if (whitelist.has(val) || insideWhitelist(start, end, wlRanges)) {
      claimed.push([start, end]);
      continue;
    }
    claimed.push([start, end]);
    out.push({ start, end, text: val, category: "address" });
  }

  // Channel A2: Named building/compound + explicit unit/floor/room cue
  BUILDING_UNIT_RE.lastIndex = 0;
  while ((m = BUILDING_UNIT_RE.exec(text)) !== null) {
    let start = clampStartAfterClaimed(m.index, m.index + m[0].length, claimed);
    const end = m.index + m[0].length;
    if (start >= end || overlapsAny(start, end, claimed)) continue;
    const slice = text.slice(start, end);
    const unitRel = slice.search(/[0-9A-Za-z]/);
    if (unitRel < 0) continue;
    const unitSuffix = slice.slice(unitRel);
    if (!BUILDING_UNIT_CUES.some((cue) => unitSuffix.includes(cue))) continue;
    const headEnd = start + unitRel;
    start = trimAddressLead(text, start, headEnd, 3);
    const head = text.slice(start, headEnd).trim();
    const split = stripSuffixFrom(head, ALL_BUILDING_HEADS);
    if (!split) continue;
    const [stem, suf] = split;
    if (
      stem.length < 2 ||
      stem.length > 8 ||
      isGenericCompoundStem(stem, suf) ||
      overlapsAny(start, end, claimed)
    ) {
      continue;
    }
    const val = text.slice(start, end);
    if (whitelist.has(val) || insideWhitelist(start, end, wlRanges)) {
      claimed.push([start, end]);
      continue;
    }
    claimed.push([start, end]);
    out.push({ start, end, text: val, category: "address" });
  }

  // Channel B: Standalone Tier-1A + Tier-1B named compounds (left-to-right suffix scanner)
  STANDALONE_TIER1_SUFFIX_RE.lastIndex = 0;
  while ((m = STANDALONE_TIER1_SUFFIX_RE.exec(text)) !== null) {
    const bodyEnd = m.index;
    const end = m.index + m[0].length;
    const suf = m[0];
    if (overlapsAny(bodyEnd, end, claimed)) continue;
    const afterEnd = text.slice(end);
    if (ORG_TAIL_YIELD.some((t) => afterEnd.startsWith(t))) continue;

    let rawStart = bodyEnd;
    let count = 0;
    while (rawStart > 0 && count < 16 && HAN_CHAR_RE.test(text[rawStart - 1])) {
      rawStart -= 1;
      count += 1;
    }
    rawStart = clampStartAfterClaimed(rawStart, end, claimed);
    if (rawStart >= bodyEnd) continue;

    const rawStem = text.slice(rawStart, bodyEnd);
    if (isGenericCompoundStem(rawStem, suf)) continue;

    const maxStemLen = TIER1A_SET.has(suf) ? 6 : 5;
    const start = trimAddressLead(text, rawStart, bodyEnd, 2);
    const stem = text.slice(start, bodyEnd);
    if (
      stem.length < 2 ||
      stem.length > maxStemLen ||
      isGenericCompoundStem(stem, suf) ||
      overlapsAny(start, end, claimed)
    ) {
      continue;
    }
    const val = text.slice(start, end);
    if (whitelist.has(val) || insideWhitelist(start, end, wlRanges)) {
      claimed.push([start, end]);
      continue;
    }
    claimed.push([start, end]);
    out.push({ start, end, text: val, category: "address" });
  }

  out.sort((a, b) => a.start - b.start);
  return out;
}

const SOURCE_PRIO: Record<string, number> = { dict: 3, regex: 2, model: 1 };

/**
 * Post-merge mirror of Rust `merge_adjacent_region_address_spans`.
 * Merges strictly adjacent `region + address` or `address + address` spans without custom codes.
 */
export function mergeAdjacentRegionAddressSpans<T extends MergeableSpan>(
  text: string,
  spans: T[]
): T[] {
  if (spans.length < 2) return spans;
  const merged: T[] = [];
  let cur: T = { ...spans[0] };

  for (let i = 1; i < spans.length; i += 1) {
    const next = spans[i];
    const canMerge =
      cur.end === next.start &&
      (cur.customCode ?? undefined) === undefined &&
      (next.customCode ?? undefined) === undefined &&
      next.category === "address" &&
      (cur.category === "region" || cur.category === "address");

    if (canMerge) {
      const winnerSource =
        (SOURCE_PRIO[next.source] ?? 0) > (SOURCE_PRIO[cur.source] ?? 0)
          ? next.source
          : cur.source;
      const confidence =
        winnerSource === "model"
          ? cur.confidence !== undefined && next.confidence !== undefined
            ? Math.min(cur.confidence, next.confidence)
            : cur.confidence ?? next.confidence
          : undefined;
      cur = {
        ...cur,
        end: next.end,
        text: text.slice(cur.start, next.end),
        category: "address",
        source: winnerSource,
        confidence,
      };
    } else {
      merged.push(cur);
      cur = { ...next };
    }
  }
  merged.push(cur);
  return merged;
}
