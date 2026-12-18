import { CN_ADMIN_REGIONS_RAW } from "./cnRegionsData";

export interface RegionRuleOptions {
  admin: boolean;
  town: boolean;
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
  "的地得之了着过在到赴从自于往经由及与和或等对向将把沿至为是有无被让给替按照据凭靠因以而且但却若如则便就都也还再又更最很太已曾正拟要需应须可能回会".split(
    ""
  )
);

const LEAD_PREFIX_CUES = [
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
const TOWNSHIP_NEXT_BLOCKED = new Set("村亲愁音土间野绅试勇愿党情俗邻里贤约风".split(""));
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

function findWhitelistRanges(text: string, whitelist: ReadonlySet<string>): Array<[number, number]> {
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

const CASCADE_GENERIC_DISTRICT_RE = /^(?:东区|西区|南区|北区|中区|城区|郊区|矿区)/;
const AUTONOMOUS_RE = /[\u4e00-\u9fa5]{2,12}(?:自治州|自治县|自治旗|特别行政区)/g;
const DEV_ZONE_RE =
  /[\u4e00-\u9fa5]{2,10}(?:高新技术产业开发区|经济技术开发区|高新区|经开区|示范区|保税区|自贸区|深度合作区|新片区|新区)/g;
const ADMIN_FALLBACK_RE = /[\u4e00-\u9fa5]{2,8}(?:市|县|盟)/g;
const TOWN_RE = /[\u4e00-\u9fa5]{2,8}(?:街道办事处|民族乡|民族镇|街道|镇|乡|苏木)/g;

export function findRegionRanges(
  text: string,
  options: RegionRuleOptions,
  whitelist: ReadonlySet<string>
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
      if (suf === "镇" && next && TOWN_NEXT_BLOCKED.has(next)) continue;
      const bodyEnd = start + split[0].length;
      start = trimRegionLead(text, start, bodyEnd);
      const stemLen = bodyEnd - start;
      const val = text.slice(start, end);
      const validLen =
        suf === "民族乡" || suf === "民族镇"
          ? stemLen >= 2 && stemLen <= 6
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
  }

  out.sort((a, b) => a.start - b.start);
  return out;
}
