import { judgePlace } from "./placeGuard";
import { CN_ADMIN_REGIONS_RAW } from "./cnRegionsData";

export interface RegionRuleOptions {
  admin: boolean;
  town: boolean;
  mergeAdjacent?: boolean;
}

export interface RegionRange {
  start: number;
  end: number;
  text: string;
  category: "region";
}

interface TrieNode {
  children: Map<string, TrieNode>;
  word?: string;
}

let cachedTrie: TrieNode | null = null;

function getAdminTrie(): TrieNode {
  if (cachedTrie) return cachedTrie;
  const root: TrieNode = { children: new Map() };
  for (const line of CN_ADMIN_REGIONS_RAW.split("\n")) {
    const term = line.trim();
    if (!term) continue;
    let node = root;
    for (const ch of term) {
      let next = node.children.get(ch);
      if (!next) {
        next = { children: new Map() };
        node.children.set(ch, next);
      }
      node = next;
    }
    node.word = term;
  }
  cachedTrie = root;
  return root;
}

const HAN_RE = /[\u4e00-\u9fa5]/;
const SHORT_ADMIN_PREV_ALLOWED = new Set(
  "省市州盟区在到赴从自于往经由及与和至对向属归辖设撤驻的地".split("")
);
const SHORT_ADMIN_PREV_ADMIN = new Set(["省", "市", "州", "盟"]);
const SHORT_ADMIN_NEXT_BLOCKED = new Set(["级", "域", "志", "情", "令", "衙"]);

function validShortAdminBoundary(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1] : undefined;
  if (prev && HAN_RE.test(prev) && !SHORT_ADMIN_PREV_ALLOWED.has(prev)) {
    return false;
  }
  const next = end < text.length ? text[end] : undefined;
  if (next && SHORT_ADMIN_NEXT_BLOCKED.has(next) && (!prev || !SHORT_ADMIN_PREV_ADMIN.has(prev))) {
    return false;
  }
  return true;
}

const HARD_DELIM_CHARS = new Set(
  "的地得之了着过在到赴从自于往经由及与和或等对向将把沿至为是有无被让给替按照据凭靠因以而且但却若如则便就都也还再又更最很太已曾正拟要需应须可能回会请".split(
    ""
  )
);

const LEAD_PREFIX_CUES = [
  "中国证券监督管理委员会", "国家金融监督管理总局", "中国人民政治协商会议", "中国共产主义青年团",
  "中国国民党革命委员会", "中华人民共和国", "台湾民主自治同盟", "中国农工民主党", "中国民主建国会",
  "中国民主促进会", "国家税务总局", "中国人民银行", "中国民主同盟", "中国致公党", "中国共产党",
  "中国证监会", "国家统计局", "九三学社", "共青团", "农工党", "致公党", "中共", "政协",
  "民革", "民盟", "民建", "民进", "台盟",
  "新设", "增设", "设立", "成立", "组建", "挂牌", "撤销", "划归", "归属", "所属", "位于",
  "设在", "地处", "下辖", "管辖", "前往", "抄送", "报送", "印发", "覆盖", "包括", "包含",
  "涉及", "涵盖", "来自", "经过", "途经", "途径", "到达", "抵达", "返回", "离开", "推动",
  "推进", "建设", "打造", "开展", "组织", "召开", "举办", "统筹", "协调", "深化", "落实",
  "支持", "鼓励", "引导", "服务", "促进", "实现", "完成", "加强", "加快", "深入", "全面",
  "持续", "重点", "着力", "围绕", "关于", "聚焦", "依托", "立足", "面向", "结合", "联合",
  "协同", "配合", "指导", "督导", "检查", "调研", "考察", "走访", "慰问", "帮扶", "对接",
  "签约", "落地", "落户", "入驻", "迁入", "迁往", "移至", "纳入", "列入", "评为", "获批",
  "获评", "授予", "命名", "更名", "改名", "改为", "升格", "升级", "合并", "拆分", "调整",
  "新增", "走进", "来到", "回到", "奔赴", "目前", "其中", "以及", "或者", "还有", "同时",
  "现将", "国家", "省级", "市级", "县级", "全国", "全省", "全市", "全县",
];

function trimRegionLead(text: string, rawStart: number, bodyEnd: number): number {
  let start = rawStart;

  while (true) {
    const body = text.slice(start, bodyEnd);
    let bestCut = -1;
    for (let i = 0; i < body.length; i++) {
      if (HARD_DELIM_CHARS.has(body[i]) && body.length - (i + 1) >= 2) {
        bestCut = i + 1;
      }
    }
    if (bestCut !== -1) {
      start += bestCut;
    } else {
      break;
    }
  }

  while (true) {
    const body = text.slice(start, bodyEnd);
    let stripped = false;
    for (const cue of LEAD_PREFIX_CUES) {
      if (body.startsWith(cue) && body.length - cue.length >= 2) {
        start += cue.length;
        stripped = true;
        break;
      }
    }
    if (!stripped) break;
  }

  for (const cue of LEAD_PREFIX_CUES) {
    const body = text.slice(start, bodyEnd);
    const pos = body.lastIndexOf(cue);
    if (pos !== -1) {
      const after = pos + cue.length;
      if (body.length - after >= 2) {
        start += after;
      }
    }
  }

  return start;
}

const ADMIN_SUFFIX_STOP = [
  "城市", "超市", "股市", "楼市", "车市", "集市", "夜市", "早市", "菜市", "花市", "鱼市",
  "肉市", "上市", "退市", "入市", "开市", "闭市", "休市", "救市", "托市", "崩市", "牛市",
  "熊市", "债市", "汇市", "期市", "门市", "黑市", "鬼市", "互市", "罢市", "省市", "地市",
  "县市", "市市", "全市", "本市", "该市", "我市", "各市", "外市", "邻市", "他市", "级市",
  "辖市", "单列市", "中心市", "试点市", "示范市", "明星市", "文明市", "卫生市", "园林市",
  "旅游市", "港口市", "口岸市", "边境市", "节点市", "门户市", "一线市", "二线市", "三线市",
  "智慧市", "海绵市", "花园市", "魅力市", "活力市", "名市", "大市", "小市", "强市", "新市",
  "旧市", "老市", "古市", "闹市", "街市", "坊市", "墟市", "集贸市", "农贸市", "批发市",
  "全县", "本县", "该县", "我县", "各县", "外县", "邻县", "区县", "市县", "省县", "强县",
  "大县", "小县", "弱县", "穷县", "富县", "名县", "古县", "知县", "县县", "贫困县", "百强县",
  "示范县", "试点县", "重点县", "农业县", "工业县", "生态县", "旅游县", "山区县", "边境县",
  "脱贫县", "老区县", "困难县", "人口县", "产粮县", "牧业县", "林业县", "渔业县", "茶叶县",
  "水果县", "煤炭县", "矿业县", "资源县", "财政县", "经济县", "百佳县", "文明县", "卫生县",
  "园林县", "新县", "旧县", "老县",
  "联盟", "加盟", "同盟", "结盟", "山盟", "海盟", "血盟", "暗盟", "反盟", "会盟", "誓盟",
  "订盟", "背盟", "寒盟", "鸥盟", "鸳盟", "前盟", "旧盟", "新盟", "主盟", "全盟", "本盟", "各盟",
];

const DEV_ZONE_GENERIC_PREFIXES = [
  "国家级", "省市级", "地市级", "区县级", "国家", "省级", "市级", "县级", "重点", "核心", "综合", "现代", "产业", "工业", "农业",
  "科技", "经济", "生态", "旅游", "文化", "城市", "城乡", "功能", "特色", "先行", "改革",
  "创新", "试点", "建设", "发展", "规划", "统筹", "打造", "推动", "各类", "各大", "多个",
  "部分", "新建", "新增", "原有", "现有", "国际", "全球", "全国", "全省", "全市", "全县",
  "绿色", "数字", "智能", "智慧", "低碳", "循环", "外贸", "跨境", "自由", "贸易", "开放",
  "合作", "试验", "示范", "高新", "开发", "中心", "东部", "西部", "南部", "北部", "中部",
];

const TOWN_SUFFIX_STOP = [
  "乡镇", "城镇", "村镇", "古镇", "名镇", "重镇", "小镇", "市镇", "集镇", "墟镇", "圩镇",
  "本镇", "全镇", "各镇", "邻镇", "外镇", "边镇", "山镇", "水镇", "渔镇", "茶镇", "酒镇",
  "药镇", "瓷镇", "陶镇", "丝镇", "棉镇", "商镇", "军镇", "藩镇", "方镇", "坐镇", "镇镇",
  "特色镇", "中心镇", "重点镇", "示范镇", "卫星镇", "工业镇", "旅游镇", "文化镇", "历史镇",
  "风情镇", "康养镇", "温泉镇", "港口镇", "口岸镇", "边境镇", "农业镇", "生态镇", "文明镇",
  "卫生镇", "园林镇", "经济镇", "强镇", "大镇", "名镇", "老镇", "新镇", "旧镇", "首镇",
  "故乡", "家乡", "老乡", "他乡", "异乡", "城乡", "下乡", "回乡", "返乡", "进乡", "出乡",
  "离乡", "水乡", "梦乡", "之乡", "本乡", "全乡", "各乡", "邻乡", "外乡", "同乡", "偏乡",
  "远乡", "穷乡", "僻乡", "山乡", "农乡", "侨乡", "边乡", "渔乡", "茶乡", "果乡", "花乡",
  "酒乡", "药乡", "书乡", "画乡", "诗乡", "词乡", "歌乡", "舞乡", "礼乡", "义乡", "醉乡",
  "睡乡", "仙乡", "温柔乡", "鱼米乡", "帝乡", "梓乡", "贵乡", "原乡", "新乡", "旧乡", "古乡",
  "重点乡", "示范乡", "特色乡", "生态乡", "旅游乡", "文化乡", "农业乡", "边境乡", "山区乡",
  "主街道", "老街道", "新街道", "旧街道", "小街道", "大街道", "宽街道", "窄街道", "长街道",
  "短街道", "步行街道", "商业街道", "繁华街道", "热闹街道", "背街街道", "历史街道",
  "特色街道", "城市街道", "农村街道", "乡村街道", "社区街道", "沿街街道", "临街街道",
  "中心街道", "重点街道", "示范街道", "文明街道", "卫生街道", "整洁街道", "美丽街道",
  "两侧街道", "周边街道", "附近街道", "主要街道", "背街小街道",
];

const CITY_NEXT_BLOCKED = new Set("场值价盈占面井侩俗舶".split(""));
const COUNTY_NEXT_BLOCKED = new Set("级域城志情令衙".split(""));
const LEAGUE_NEXT_BLOCKED = new Set("友军约主誓国员会".split(""));
const TOWNSHIP_NEXT_BLOCKED = new Set("村亲愁音土间野绅试勇愿情俗邻里贤约风".split(""));
const TOWNSHIP_PARTY_ORG_NEXT = new Set("委工支总政群建员风校纪".split(""));
const TOWN_NEXT_BLOCKED = new Set("定静压痛守魂宅纸尺海国邪煞惊咳吐痉流".split(""));

function overlapsAny(start: number, end: number, claimed: Array<[number, number]>): boolean {
  return claimed.some(([s, e]) => !(end <= s || start >= e));
}

function clampStartAfterClaimed(start: number, end: number, claimed: Array<[number, number]>): number {
  let cur = start;
  for (const [cs, ce] of claimed) {
    if (cs < end && ce > cur && ce < end) {
      cur = ce;
    }
  }
  return cur;
}

export function findWhitelistRanges(text: string, whitelist: ReadonlySet<string>): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const raw of whitelist) {
    const t = raw.trim();
    if (!t) continue;
    let at = 0;
    while ((at = text.indexOf(t, at)) !== -1) {
      ranges.push([at, at + t.length]);
      at += t.length;
    }
  }
  return ranges;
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

const COMMUNITY_HARD_DELIMS = new Set(
  "的在到赴从自于往经由及与和或对向至为是被让给请".split("")
);

const COMMUNITY_SUFFIX_STOP = [
  "开源", "开发者", "技术", "用户", "线上", "线下", "网络", "虚拟", "国际", "全国",
  "城市", "农村", "乡村", "老旧", "新建", "智慧", "数字", "绿色", "低碳", "生态",
  "示范", "试点", "重点", "核心", "美丽", "文明", "平安", "幸福", "和谐", "健康",
  "未来", "完整", "现代", "特色", "传统", "大型", "小型", "周边", "附近", "相关",
  "有关", "各类", "各大", "多个", "部分", "所有", "全部", "社区",
  "推进", "加强", "做好", "开展", "建设", "打造", "创新", "完善", "深化", "提升",
  "优化", "构建", "探索", "发展", "促进", "推动", "赋能", "融入", "治理", "服务",
  "本", "各", "该", "某", "其", "此", "这", "那", "一",
];

function trimCommunityLead(text: string, rawStart: number, bodyEnd: number): number {
  let start = rawStart;
  while (true) {
    const body = text.slice(start, bodyEnd);
    let bestCut = -1;
    for (let i = 0; i < body.length; i++) {
      if (COMMUNITY_HARD_DELIMS.has(body[i]) && body.length - (i + 1) >= 2) {
        bestCut = i + 1;
      }
    }
    if (bestCut !== -1) {
      start += bestCut;
    } else {
      break;
    }
  }
  while (true) {
    const body = text.slice(start, bodyEnd);
    let stripped = false;
    for (const cue of LEAD_PREFIX_CUES) {
      if (body.startsWith(cue) && body.length - cue.length >= 2) {
        start += cue.length;
        stripped = true;
        break;
      }
    }
    if (!stripped) break;
  }
  for (const cue of LEAD_PREFIX_CUES) {
    const body = text.slice(start, bodyEnd);
    const pos = body.lastIndexOf(cue);
    if (pos !== -1) {
      const after = pos + cue.length;
      if (body.length - after >= 2) {
        start += after;
      }
    }
  }
  return start;
}

const CASCADE_GENERIC_DISTRICT_RE = /^(?:东区|西区|南区|北区|中区|城区|郊区|矿区)/;
const AUTONOMOUS_RE = /[\u4e00-\u9fa5]{2,12}(?:自治州|自治县|自治旗|特别行政区)/g;
const DEV_ZONE_RE =
  /[\u4e00-\u9fa5]{2,12}(?:高新技术产业开发区|经济技术开发区|高新区|经开区|示范区|保税区|自贸区|深度合作区|新片区|新区)/g;
const ADMIN_FALLBACK_RE = /[\u4e00-\u9fa5]{2,10}(?:市|县|盟)/g;
const TOWN_RE = /[\u4e00-\u9fa5]{2,12}(?:街道办事处|民族乡|民族镇|街道|镇|乡|苏木)/g;
const COMMUNITY_RE = /[\u4e00-\u9fa5]{2,12}社区/g;

/** `建设镇`: may be a town or just "build a town", so the user decides. */
export function findUnclearRegions(
  text: string,
  options: RegionRuleOptions,
  whitelist: ReadonlySet<string>
): Array<[number, number]> {
  const unclear: Array<[number, number]> = [];
  findRegionRanges(text, options, whitelist, unclear);
  return unclear;
}

export function findRegionRanges(
  text: string,
  options: RegionRuleOptions,
  whitelist: ReadonlySet<string>,
  unclear: Array<[number, number]> = []
): RegionRange[] {
  if (!options.admin && !options.town) return [];

  const wlRanges = findWhitelistRanges(text, whitelist);
  const out: RegionRange[] = [];
  const claimed: Array<[number, number]> = [];

  if (options.admin) {
    // Layer 1: Leftmost-longest Trie scan over standard county-level-and-above divisions
    const root = getAdminTrie();
    let i = 0;
    while (i < text.length) {
      let node: TrieNode | undefined = root;
      let bestWord: string | undefined;
      let bestEnd = i;
      for (let j = i; j < text.length; j++) {
        node = node.children.get(text[j]);
        if (!node) break;
        if (node.word) {
          bestWord = node.word;
          bestEnd = j + 1;
        }
      }
      if (bestWord) {
        const start = i;
        const end = bestEnd;
        if (bestWord.length <= 2 && !validShortAdminBoundary(text, start, end)) {
          i += 1;
          continue;
        }
        if (whitelist.has(bestWord) || insideWhitelist(start, end, wlRanges)) {
          claimed.push([start, end]);
          i = end;
          continue;
        }
        claimed.push([start, end]);
        out.push({ start, end, text: bestWord, category: "region" });
        i = end;

        if (bestWord.endsWith("市")) {
          const dm = CASCADE_GENERIC_DISTRICT_RE.exec(text.slice(end));
          if (dm && dm[0]) {
            const ds = end;
            const de = end + dm[0].length;
            const dval = dm[0];
            if (!whitelist.has(dval) && !insideWhitelist(ds, de, wlRanges)) {
              claimed.push([ds, de]);
              out.push({ start: ds, end: de, text: dval, category: "region" });
              i = de;
            }
          }
        }
      } else {
        i += 1;
      }
    }

    // Layer 2a-1: Ethnic autonomous & special admin suffixes
    AUTONOMOUS_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = AUTONOMOUS_RE.exec(text)) !== null) {
      let start = clampStartAfterClaimed(m.index, m.index + m[0].length, claimed);
      const end = m.index + m[0].length;
      if (start >= end || overlapsAny(start, end, claimed)) continue;
      const split = stripSuffixFrom(text.slice(start, end), ["特别行政区", "自治州", "自治县", "自治旗"]);
      if (!split) continue;
      const bodyEnd = start + split[0].length;
      start = trimRegionLead(text, start, bodyEnd);
      const val = text.slice(start, end);
      const stemLen = bodyEnd - start;
      if (stemLen < 2 || stemLen > 8 || overlapsAny(start, end, claimed)) continue;
      if (whitelist.has(val) || insideWhitelist(start, end, wlRanges)) continue;
      claimed.push([start, end]);
      out.push({ start, end, text: val, category: "region" });
    }

    // Layer 2a-2: New areas & development zones
    DEV_ZONE_RE.lastIndex = 0;
    while ((m = DEV_ZONE_RE.exec(text)) !== null) {
      let start = clampStartAfterClaimed(m.index, m.index + m[0].length, claimed);
      const end = m.index + m[0].length;
      if (start >= end || overlapsAny(start, end, claimed)) continue;
      const split = stripSuffixFrom(text.slice(start, end), [
        "高新技术产业开发区",
        "经济技术开发区",
        "深度合作区",
        "高新区",
        "经开区",
        "示范区",
        "保税区",
        "自贸区",
        "新片区",
        "新区",
      ]);
      if (!split) continue;
      const bodyEnd = start + split[0].length;
      start = trimRegionLead(text, start, bodyEnd);
      const stem = text.slice(start, bodyEnd);
      const val = text.slice(start, end);
      if (
        stem.length < 2 ||
        stem.length > 6 ||
        DEV_ZONE_GENERIC_PREFIXES.some((p) => stem === p || stem.endsWith(p)) ||
        overlapsAny(start, end, claimed)
      ) {
        continue;
      }
      if (whitelist.has(val) || insideWhitelist(start, end, wlRanges)) continue;
      claimed.push([start, end]);
      out.push({ start, end, text: val, category: "region" });
    }

    // Layer 2a-3: Newly upgraded/created cities, counties, leagues
    ADMIN_FALLBACK_RE.lastIndex = 0;
    while ((m = ADMIN_FALLBACK_RE.exec(text)) !== null) {
      let start = clampStartAfterClaimed(m.index, m.index + m[0].length, claimed);
      const end = m.index + m[0].length;
      if (start >= end || overlapsAny(start, end, claimed)) continue;
      const split = stripSuffixFrom(text.slice(start, end), ["市", "县", "盟"]);
      if (!split) continue;
      const suf = split[1];
      const next = end < text.length ? text[end] : undefined;
      if (suf === "市" && next && CITY_NEXT_BLOCKED.has(next)) continue;
      if (suf === "县" && next && COUNTY_NEXT_BLOCKED.has(next)) continue;
      if (suf === "盟" && next && LEAGUE_NEXT_BLOCKED.has(next)) continue;
      const bodyEnd = start + split[0].length;
      start = trimRegionLead(text, start, bodyEnd);
      if (suf !== "盟") {
        const offset = judgePlace(text.slice(start, bodyEnd), suf, next, false);
        if (typeof offset !== "number") continue;
        start += offset;
      }
      const stemLen = bodyEnd - start;
      const val = text.slice(start, end);
      if (
        stemLen < 2 ||
        stemLen > 4 ||
        ADMIN_SUFFIX_STOP.some((stop) => val.endsWith(stop)) ||
        overlapsAny(start, end, claimed)
      ) {
        continue;
      }
      if (whitelist.has(val) || insideWhitelist(start, end, wlRanges)) continue;
      claimed.push([start, end]);
      out.push({ start, end, text: val, category: "region" });
    }
  }

  if (options.town) {
    TOWN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TOWN_RE.exec(text)) !== null) {
      let start = clampStartAfterClaimed(m.index, m.index + m[0].length, claimed);
      const end = m.index + m[0].length;
      if (start >= end || overlapsAny(start, end, claimed)) continue;
      const split = stripSuffixFrom(text.slice(start, end), [
        "街道办事处",
        "民族乡",
        "民族镇",
        "街道",
        "镇",
        "乡",
        "苏木",
      ]);
      if (!split) continue;
      const suf = split[1];
      const next = end < text.length ? text[end] : undefined;
      if (suf === "乡" && next && TOWNSHIP_NEXT_BLOCKED.has(next)) continue;
      if (suf === "乡" && next === "党") {
        const afterParty = end + 1 < text.length ? text[end + 1] : undefined;
        if (!afterParty || !TOWNSHIP_PARTY_ORG_NEXT.has(afterParty)) continue;
      }
      if (suf === "镇" && next && TOWN_NEXT_BLOCKED.has(next)) continue;
      const bodyEnd = start + split[0].length;
      const afterSuperior = claimed.some(([, ce]) => ce === start);
      start = trimRegionLead(text, start, bodyEnd);
      if (suf === "乡" || suf === "镇") {
        const offset = judgePlace(text.slice(start, bodyEnd), suf, next, afterSuperior);
        if (
          offset === "unclear" &&
          !whitelist.has(text.slice(start, end)) &&
          !insideWhitelist(start, end, wlRanges)
        ) {
          unclear.push([start, end]);
        }
        if (typeof offset !== "number") continue;
        start += offset;
      }
      const stemLen = bodyEnd - start;
      const val = text.slice(start, end);
      const validLen =
        suf === "民族乡" || suf === "民族镇" || text.slice(start, bodyEnd).includes("族")
          ? stemLen >= 2 && stemLen <= 10
          : stemLen >= 2 && stemLen <= 4;
      if (
        !validLen ||
        TOWN_SUFFIX_STOP.some((stop) => val.endsWith(stop)) ||
        overlapsAny(start, end, claimed)
      ) {
        continue;
      }
      if (whitelist.has(val) || insideWhitelist(start, end, wlRanges)) continue;
      claimed.push([start, end]);
      out.push({ start, end, text: val, category: "region" });
    }

    // Layer 2c: L5 named communities
    COMMUNITY_RE.lastIndex = 0;
    while ((m = COMMUNITY_RE.exec(text)) !== null) {
      let start = clampStartAfterClaimed(m.index, m.index + m[0].length, claimed);
      const end = m.index + m[0].length;
      if (start >= end || overlapsAny(start, end, claimed)) continue;
      if (end < text.length && text[end] === "街") continue;
      const split = stripSuffixFrom(text.slice(start, end), ["社区"]);
      if (!split) continue;
      const bodyEnd = start + split[0].length;
      start = trimCommunityLead(text, start, bodyEnd);
      const stem = text.slice(start, bodyEnd);
      const val = text.slice(start, end);
      if (
        stem.length < 2 ||
        stem.length > 6 ||
        COMMUNITY_SUFFIX_STOP.some((stop) => stem === stop || stem.endsWith(stop)) ||
        overlapsAny(start, end, claimed)
      ) {
        continue;
      }
      if (whitelist.has(val) || insideWhitelist(start, end, wlRanges)) continue;
      claimed.push([start, end]);
      out.push({ start, end, text: val, category: "region" });
    }
  }

  out.sort((a, b) => a.start - b.start);
  return options.mergeAdjacent === false ? out : mergeAdjacentRegions(text, out);
}

const MUNICIPALITY_CITIES = new Set(["北京市", "天津市", "上海市", "重庆市"]);

const PROVINCE_SHORT_NAMES = new Set([
  "北京", "天津", "上海", "重庆", "河北", "山西", "辽宁", "吉林", "黑龙江", "江苏",
  "浙江", "安徽", "福建", "江西", "山东", "河南", "湖北", "湖南", "广东", "海南",
  "四川", "贵州", "云南", "陕西", "甘肃", "青海", "台湾", "内蒙古", "广西", "西藏",
  "宁夏", "新疆", "香港", "澳门",
]);

const PREFECTURE_LEVEL_CITIES = new Set([
  "石家庄市", "唐山市", "秦皇岛市", "邯郸市", "邢台市", "保定市", "张家口市", "承德市", "沧州市", "廊坊市", "衡水市",
  "太原市", "大同市", "阳泉市", "长治市", "晋城市", "朔州市", "晋中市", "运城市", "忻州市", "临汾市", "吕梁市",
  "呼和浩特市", "包头市", "乌海市", "赤峰市", "通辽市", "鄂尔多斯市", "呼伦贝尔市", "巴彦淖尔市", "乌兰察布市",
  "沈阳市", "大连市", "鞍山市", "抚顺市", "本溪市", "丹东市", "锦州市", "营口市", "阜新市", "辽阳市", "盘锦市", "铁岭市", "朝阳市", "葫芦岛市",
  "长春市", "吉林市", "四平市", "辽源市", "通化市", "白山市", "松原市", "白城市",
  "哈尔滨市", "齐齐哈尔市", "鸡西市", "鹤岗市", "双鸭山市", "大庆市", "伊春市", "佳木斯市", "七台河市", "牡丹江市", "黑河市", "绥化市",
  "南京市", "无锡市", "徐州市", "常州市", "苏州市", "南通市", "连云港市", "淮安市", "盐城市", "扬州市", "镇江市", "泰州市", "宿迁市",
  "杭州市", "宁波市", "温州市", "嘉兴市", "湖州市", "绍兴市", "金华市", "衢州市", "舟山市", "台州市", "丽水市",
  "合肥市", "芜湖市", "蚌埠市", "淮南市", "马鞍山市", "淮北市", "铜陵市", "安庆市", "黄山市", "滁州市", "阜阳市", "宿州市", "六安市", "亳州市", "池州市", "宣城市",
  "福州市", "厦门市", "莆田市", "三明市", "泉州市", "漳州市", "南平市", "龙岩市", "宁德市",
  "南昌市", "景德镇市", "萍乡市", "九江市", "新余市", "鹰潭市", "赣州市", "吉安市", "宜春市", "抚州市", "上饶市",
  "济南市", "青岛市", "淄博市", "枣庄市", "东营市", "烟台市", "潍坊市", "济宁市", "泰安市", "威海市", "日照市", "临沂市", "德州市", "聊城市", "滨州市", "菏泽市",
  "郑州市", "开封市", "洛阳市", "平顶山市", "安阳市", "鹤壁市", "新乡市", "焦作市", "濮阳市", "许昌市", "漯河市", "三门峡市", "南阳市", "商丘市", "信阳市", "周口市", "驻马店市",
  "武汉市", "黄石市", "十堰市", "宜昌市", "襄阳市", "鄂州市", "荆门市", "孝感市", "荆州市", "黄冈市", "咸宁市", "随州市",
  "长沙市", "株洲市", "湘潭市", "衡阳市", "邵阳市", "岳阳市", "常德市", "张家界市", "益阳市", "郴州市", "永州市", "怀化市", "娄底市",
  "广州市", "韶关市", "深圳市", "珠海市", "汕头市", "佛山市", "江门市", "湛江市", "茂名市", "肇庆市", "惠州市", "梅州市", "汕尾市", "河源市", "阳江市", "清远市", "东莞市", "中山市", "潮州市", "揭阳市", "云浮市",
  "南宁市", "柳州市", "桂林市", "梧州市", "北海市", "防城港市", "钦州市", "贵港市", "玉林市", "百色市", "贺州市", "河池市", "来宾市", "崇左市",
  "海口市", "三亚市", "三沙市", "儋州市",
  "成都市", "自贡市", "攀枝花市", "泸州市", "德阳市", "绵阳市", "广元市", "遂宁市", "内江市", "乐山市", "南充市", "眉山市", "宜宾市", "广安市", "达州市", "雅安市", "巴中市", "资阳市",
  "贵阳市", "六盘水市", "遵义市", "安顺市", "毕节市", "铜仁市",
  "昆明市", "曲靖市", "玉溪市", "保山市", "昭通市", "丽江市", "普洱市", "临沧市",
  "拉萨市", "日喀则市", "昌都市", "林芝市", "山南市", "那曲市",
  "西安市", "铜川市", "宝鸡市", "咸阳市", "渭南市", "延安市", "汉中市", "榆林市", "安康市", "商洛市",
  "兰州市", "嘉峪关市", "金昌市", "白银市", "天水市", "武威市", "张掖市", "平凉市", "酒泉市", "庆阳市", "定西市", "陇南市",
  "西宁市", "海东市",
  "银川市", "石嘴山市", "吴忠市", "固原市", "中卫市",
  "乌鲁木齐市", "克拉玛依市", "吐鲁番市", "哈密市",
]);

function singleRegionAdminLevel(raw: string): number | null {
  const val = raw.trim();
  if (val.length < 2) return null;
  if (
    MUNICIPALITY_CITIES.has(val) ||
    PROVINCE_SHORT_NAMES.has(val) ||
    val.endsWith("省") ||
    val.endsWith("自治区") ||
    val.endsWith("特别行政区")
  ) {
    return 1;
  }
  if (
    val.endsWith("村民委员会") ||
    val.endsWith("居民委员会") ||
    val.endsWith("村委会") ||
    val.endsWith("居委会") ||
    val.endsWith("社区") ||
    val.endsWith("村") ||
    val.endsWith("嘎查")
  ) {
    return 5;
  }
  if (
    val.endsWith("街道办事处") ||
    val.endsWith("街道") ||
    val.endsWith("民族乡") ||
    val.endsWith("民族镇") ||
    val.endsWith("镇") ||
    val.endsWith("乡") ||
    val.endsWith("苏木")
  ) {
    return 4;
  }
  if (
    PREFECTURE_LEVEL_CITIES.has(val) ||
    val.endsWith("自治州") ||
    val.endsWith("州") ||
    val.endsWith("地区") ||
    val.endsWith("盟")
  ) {
    return 2;
  }
  if (
    val.endsWith("自治县") ||
    val.endsWith("自治旗") ||
    val.endsWith("高新技术产业开发区") ||
    val.endsWith("经济技术开发区") ||
    val.endsWith("深度合作区") ||
    val.endsWith("高新区") ||
    val.endsWith("经开区") ||
    val.endsWith("示范区") ||
    val.endsWith("保税区") ||
    val.endsWith("自贸区") ||
    val.endsWith("新片区") ||
    val.endsWith("开发区") ||
    val.endsWith("新区") ||
    val.endsWith("特区") ||
    val.endsWith("林区") ||
    val.endsWith("县") ||
    val.endsWith("区") ||
    val.endsWith("旗") ||
    val.endsWith("市")
  ) {
    return 3;
  }
  return null;
}

function splitDescendingRegionBounds(val: string, minLevel: number): [number, number] | null {
  if (val.length < 4) return null;
  for (let cut = 2; cut <= val.length - 2; cut += 1) {
    const head = val.slice(0, cut);
    const tail = val.slice(cut);
    if (
      PROVINCE_SHORT_NAMES.has(head) &&
      (tail.startsWith("省") ||
        tail.startsWith("市") ||
        tail.startsWith("自治区") ||
        tail.startsWith("特别行政区"))
    ) {
      continue;
    }
    if (
      (head.endsWith("州") ||
        head.endsWith("乡") ||
        head.endsWith("镇") ||
        head.endsWith("村")) &&
      /^[市区县镇乡]/.test(tail)
    ) {
      continue;
    }
    const hl = singleRegionAdminLevel(head);
    if (hl === null || hl < minLevel || hl >= 5) continue;
    const deep = splitDescendingRegionBounds(tail, hl + 1);
    if (deep) return [hl, deep[1]];
    const tl = singleRegionAdminLevel(tail);
    if (tl !== null && hl < tl) return [hl, tl];
  }
  return null;
}

export function regionAdminLevelBounds(raw: string): [number, number] | null {
  const val = raw.trim();
  if (MUNICIPALITY_CITIES.has(val) || PROVINCE_SHORT_NAMES.has(val)) {
    return [1, 1];
  }
  if (PREFECTURE_LEVEL_CITIES.has(val)) {
    return [2, 2];
  }
  const split = splitDescendingRegionBounds(val, 1);
  if (split) return split;
  const lv = singleRegionAdminLevel(val);
  return lv === null ? null : [lv, lv];
}

export interface RegionAtom {
  full: string;
  stem: string;
  suffix: string;
  level: number;
}

const REGION_ATOM_SUFFIXES: readonly string[] = [
  "高新技术产业开发区",
  "经济技术开发区",
  "特别行政区",
  "深度合作区",
  "街道办事处",
  "村民委员会",
  "居民委员会",
  "自治区",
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
  "民族乡",
  "民族镇",
  "村委会",
  "居委会",
  "新区",
  "特区",
  "林区",
  "地区",
  "街道",
  "社区",
  "苏木",
  "嘎查",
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

function makeRegionAtom(raw: string, level: number): RegionAtom | null {
  const trimmed = raw.trim();
  if (Array.from(trimmed).length < 2) return null;
  if (PROVINCE_SHORT_NAMES.has(trimmed)) {
    return { full: trimmed, stem: trimmed, suffix: "", level: 1 };
  }
  for (const suf of REGION_ATOM_SUFFIXES) {
    if (trimmed.endsWith(suf)) {
      const stem = trimmed.slice(0, -suf.length);
      if (Array.from(stem).length === 0) return null;
      if ((suf === "市" || suf === "县" || suf === "盟") && ADMIN_SUFFIX_STOP.includes(trimmed)) {
        return null;
      }
      if ((suf === "镇" || suf === "乡" || suf === "街道") && TOWN_SUFFIX_STOP.includes(trimmed)) {
        return null;
      }
      if (
        suf === "社区" &&
        COMMUNITY_SUFFIX_STOP.some((stop) => stem === stop || stem.endsWith(stop))
      ) {
        return null;
      }
      if (
        (suf === "高新技术产业开发区" ||
          suf === "经济技术开发区" ||
          suf === "深度合作区" ||
          suf === "高新区" ||
          suf === "经开区" ||
          suf === "示范区" ||
          suf === "保税区" ||
          suf === "自贸区" ||
          suf === "新片区" ||
          suf === "开发区" ||
          suf === "新区") &&
        DEV_ZONE_GENERIC_PREFIXES.includes(stem)
      ) {
        return null;
      }
      return { full: trimmed, stem, suffix: suf, level };
    }
  }
  return null;
}

function splitDescendingRegionAtoms(val: string, minLevel: number): RegionAtom[] | null {
  if (val.length < 4) return null;
  for (let cut = 2; cut <= val.length - 2; cut += 1) {
    const head = val.slice(0, cut);
    const tail = val.slice(cut);
    if (
      PROVINCE_SHORT_NAMES.has(head) &&
      (tail.startsWith("省") ||
        tail.startsWith("市") ||
        tail.startsWith("自治区") ||
        tail.startsWith("特别行政区"))
    ) {
      continue;
    }
    if (
      (head.endsWith("州") ||
        head.endsWith("乡") ||
        head.endsWith("镇") ||
        head.endsWith("村")) &&
      /^[市区县镇乡]/.test(tail)
    ) {
      continue;
    }
    const hl = singleRegionAdminLevel(head);
    if (hl === null || hl < minLevel || hl >= 5) continue;
    const headAtom = makeRegionAtom(head, hl);
    if (!headAtom) continue;
    const deep = splitDescendingRegionAtoms(tail, hl + 1);
    if (deep) return [headAtom, ...deep];
    const tl = singleRegionAdminLevel(tail);
    if (tl !== null && hl < tl) {
      const tailAtom = makeRegionAtom(tail, tl);
      if (tailAtom) return [headAtom, tailAtom];
    }
  }
  return null;
}

/**
 * Decomposes a single or compound administrative region into strictly descending atomic divisions,
 * mirrored 1:1 with `src-tauri/src/redactor/regions.rs::split_region_atoms`.
 */
// Canonical mapping of all 30 Chinese ethnic autonomous prefectures (full <-> short form)
// so same-prefecture mentions always share one synthetic region base without leaking ethnic names.
const AUTONOMOUS_PREFECTURE_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["临夏回族自治州", "临夏州"],
  ["伊犁哈萨克自治州", "伊犁州"],
  ["克孜勒苏柯尔克孜自治州", "克孜勒苏州"],
  ["凉山彝族自治州", "凉山州"],
  ["博尔塔拉蒙古自治州", "博尔塔拉州"],
  ["大理白族自治州", "大理州"],
  ["巴音郭楞蒙古自治州", "巴音郭楞州"],
  ["延边朝鲜族自治州", "延边州"],
  ["德宏傣族景颇族自治州", "德宏州"],
  ["怒江傈僳族自治州", "怒江州"],
  ["恩施土家族苗族自治州", "恩施州"],
  ["文山壮族苗族自治州", "文山州"],
  ["昌吉回族自治州", "昌吉州"],
  ["果洛藏族自治州", "果洛州"],
  ["楚雄彝族自治州", "楚雄州"],
  ["海北藏族自治州", "海北州"],
  ["海南藏族自治州", "海南州"],
  ["海西蒙古族藏族自治州", "海西州"],
  ["湘西土家族苗族自治州", "湘西州"],
  ["玉树藏族自治州", "玉树州"],
  ["甘南藏族自治州", "甘南州"],
  ["甘孜藏族自治州", "甘孜州"],
  ["红河哈尼族彝族自治州", "红河州"],
  ["西双版纳傣族自治州", "西双版纳州"],
  ["迪庆藏族自治州", "迪庆州"],
  ["阿坝藏族羌族自治州", "阿坝州"],
  ["黄南藏族自治州", "黄南州"],
  ["黔东南苗族侗族自治州", "黔东南州"],
  ["黔南布依族苗族自治州", "黔南州"],
  ["黔西南布依族苗族自治州", "黔西南州"],
];

const AUTONOMOUS_PREFECTURE_CANONICAL_MAP: ReadonlyMap<string, string> = new Map(
  AUTONOMOUS_PREFECTURE_ALIASES.flatMap(([full, short]) => [
    [full, short],
    [short, short],
  ])
);

export function canonicalRegionAtomKey(atomFull: string): string {
  const trimmed = atomFull.trim();
  return AUTONOMOUS_PREFECTURE_CANONICAL_MAP.get(trimmed) ?? trimmed;
}

export function splitRegionAtoms(raw: string): RegionAtom[] | null {
  const val = raw.trim();
  if (Array.from(val).length < 2) return null;
  if (MUNICIPALITY_CITIES.has(val) || PROVINCE_SHORT_NAMES.has(val)) {
    const atom = makeRegionAtom(val, 1);
    return atom ? [atom] : null;
  }
  if (PREFECTURE_LEVEL_CITIES.has(val)) {
    const atom = makeRegionAtom(val, 2);
    return atom ? [atom] : null;
  }
  const split = splitDescendingRegionAtoms(val, 1);
  if (split) return split;
  const lv = singleRegionAdminLevel(val);
  if (lv === null) return null;
  const atom = makeRegionAtom(val, lv);
  return atom ? [atom] : null;
}

function mergeAdjacentRegions(text: string, ranges: RegionRange[]): RegionRange[] {
  if (ranges.length < 2) return ranges;
  const merged: RegionRange[] = [];
  let cur: RegionRange = { ...ranges[0] };
  let curBounds = regionAdminLevelBounds(cur.text);

  for (let i = 1; i < ranges.length; i += 1) {
    const next = ranges[i];
    const nextBounds = regionAdminLevelBounds(next.text);
    if (cur.end === next.start && curBounds && nextBounds && curBounds[1] < nextBounds[0]) {
      cur = {
        ...cur,
        end: next.end,
        text: text.slice(cur.start, next.end),
      };
      curBounds = [curBounds[0], nextBounds[1]];
    } else {
      merged.push(cur);
      cur = { ...next };
      curBounds = nextBounds;
    }
  }
  merged.push(cur);
  return merged;
}

const SOURCE_PRIO: Record<string, number> = { dict: 3, regex: 2, model: 1 };

export interface MergeableSpan {
  start: number;
  end: number;
  text: string;
  category: string;
  source: "dict" | "regex" | "model";
  customCode?: string;
  confidence?: number;
}

/**
 * Merges strictly adjacent, strictly descending `region` spans across all sources (dict/regex/model)
 * after overlap resolution, matching Rust's `merge_adjacent_region_spans`.
 */
export function mergeAdjacentRegionSpans<T extends MergeableSpan>(text: string, spans: T[]): T[] {
  if (spans.length < 2) return spans;
  const merged: T[] = [];
  let cur: T = { ...spans[0] };
  let curBounds = cur.category === "region" ? regionAdminLevelBounds(cur.text) : null;

  for (let i = 1; i < spans.length; i += 1) {
    const next = spans[i];
    const nextBounds = next.category === "region" ? regionAdminLevelBounds(next.text) : null;
    const canMerge =
      cur.category === "region" &&
      next.category === "region" &&
      (cur.customCode ?? undefined) === (next.customCode ?? undefined) &&
      cur.end === next.start &&
      curBounds !== null &&
      nextBounds !== null &&
      curBounds[1] < nextBounds[0];

    if (canMerge && curBounds && nextBounds) {
      const winnerSource =
        (SOURCE_PRIO[next.source] ?? 0) > (SOURCE_PRIO[cur.source] ?? 0) ? next.source : cur.source;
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
        source: winnerSource,
        confidence,
      };
      curBounds = [curBounds[0], nextBounds[1]];
    } else {
      merged.push(cur);
      cur = { ...next };
      curBounds = nextBounds;
    }
  }
  merged.push(cur);
  return merged;
}

export { resolvePublicOrgSpans } from "./publicOrgRules";
