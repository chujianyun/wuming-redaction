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

/**
 * Mirror of Rust's `REGION_ORG_SUFFIXES_RAW` (119 high-confidence suffixes).
 * Broad words like 公司/银行/医院/大学/中心 are intentionally excluded.
 */
const REGION_ORG_SUFFIXES_RAW: readonly string[] = [
  // ① 核心党政与政权机关（23 项）
  "人民代表大会常务委员会",
  "纪律检查委员会",
  "高级人民法院",
  "中级人民法院",
  "人民代表大会",
  "人大常委会",
  "政协委员会",
  "监察委员会",
  "管理委员会",
  "村民委员会",
  "居民委员会",
  "人民政府",
  "人民法院",
  "人民检察院",
  "行政公署",
  "纪委监委",
  "街道办事处",
  "管委会",
  "办事处",
  "村委会",
  "居委会",
  "政府",
  "政协",
  // ② 标准政府职能部门与基层机构（77 项）
  "发展和改革委员会",
  "人力资源和社会保障局",
  "国有资产监督管理委员会",
  "综合行政执法局",
  "市场监督管理局",
  "工业和信息化厅",
  "工业和信息化局",
  "文化和旅游厅",
  "文化和旅游局",
  "自然资源和规划局",
  "卫生健康委员会",
  "卫生健康局",
  "住房和城乡建设局",
  "退役军人事务局",
  "地方金融监督管理局",
  "政务服务管理局",
  "机关事务管理局",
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
  "行政审批局",
  "市场监管局",
  "医疗保障局",
  "烟草专卖局",
  "邮政管理局",
  "金融监管局",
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
  "司法所",
  "派出所",
  // ③ 群团组织与常见公共事业单位（19 项）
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

const REGION_ORG_TAIL_EXTENSIONS: readonly string[] = ["办公厅", "办公室"];

const SORTED_REGION_ORG_SUFFIXES: readonly string[] = Array.from(new Set(REGION_ORG_SUFFIXES_RAW)).sort(
  (a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0)
);

function matchRegionOrgSuffixLen(rest: string): number | null {
  const matched = SORTED_REGION_ORG_SUFFIXES.find((suf) => rest.startsWith(suf));
  if (!matched) return null;
  let extLen = matched.length;
  const tail = rest.slice(extLen);
  for (const ext of REGION_ORG_TAIL_EXTENSIONS) {
    if (tail.startsWith(ext)) {
      extLen += ext.length;
      break;
    }
  }
  return extLen;
}

/**
 * Mirror of Rust's `merge_region_org_suffix_spans`.
 * Upgrades a `region` span followed immediately by a high-confidence government/institution suffix
 * (plus optional `办公厅`/`办公室`) into a single `org` span.
 */
export function mergeRegionOrgSuffixSpans<T extends MergeableSpan>(
  text: string,
  spans: T[],
  whitelist: ReadonlySet<string>
): T[] {
  if (spans.length === 0) return spans;
  const wlRanges = findWhitelistRanges(text, whitelist);
  const out: T[] = [];
  let i = 0;
  while (i < spans.length) {
    const cur = spans[i];
    if (
      cur.category !== "region" ||
      cur.customCode !== undefined ||
      regionAdminLevelBounds(cur.text) === null
    ) {
      out.push({ ...cur });
      i += 1;
      continue;
    }
    const regionEnd = cur.end;
    const extLen = matchRegionOrgSuffixLen(text.slice(regionEnd));
    if (extLen === null) {
      out.push({ ...cur });
      i += 1;
      continue;
    }
    const newEnd = regionEnd + extLen;

    let absorbNext = false;
    if (i + 1 < spans.length && spans[i + 1].start < newEnd) {
      const nxt = spans[i + 1];
      const canAbsorb =
        nxt.start === regionEnd &&
        nxt.end <= newEnd &&
        nxt.category === "org" &&
        nxt.customCode === undefined &&
        (i + 2 === spans.length || spans[i + 2].start >= newEnd);
      if (!canAbsorb) {
        out.push({ ...cur });
        i += 1;
        continue;
      }
      absorbNext = true;
    }

    const fullText = text.slice(cur.start, newEnd);
    const blockedByWhitelist =
      whitelist.has(fullText) ||
      wlRanges.some(([ws, we]) => ws < newEnd && cur.start < we && !(ws >= regionEnd && we <= newEnd));
    if (blockedByWhitelist) {
      out.push({ ...cur });
      i += 1;
      continue;
    }

    const nextSource = absorbNext ? spans[i + 1].source : undefined;
    const source =
      absorbNext && (nextSource === "dict" || cur.source === "dict")
        ? "dict"
        : cur.source === "model"
        ? "regex"
        : cur.source;
    const confidence = source === "dict" || cur.source === "model" ? undefined : cur.confidence;

    out.push({
      ...cur,
      end: newEnd,
      text: fullText,
      category: "org",
      customCode: undefined,
      source,
      confidence,
    });
    i += absorbNext ? 2 : 1;
  }
  return out;
}
