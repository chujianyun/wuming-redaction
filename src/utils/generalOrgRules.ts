// 1:1 TypeScript mirror of `src-tauri/src/redactor/general_org.rs` (Feedback #78).
// Deterministic L2 general enterprise & industry institution recognizer.

import type { EntityCategory, MatchSource } from "../types";
import type { MergeableSpan } from "./regionRules";

const ORG_ALWAYS_LEAD = [
  "委托", "根据", "关于", "以及", "包括", "通过", "其中", "我们", "甲方", "乙方", "丙方",
  "供应商", "名称", "单位", "隶属于", "收购", "来自", "位于", "坐落于", "就职于", "任职于",
  "加入", "例如", "比如", "或者", "什么", "依托", "当地", "推荐", "接触过", "一些", "许多",
  "很多", "前往", "来到", "回到", "走进", "走访", "调研", "联系", "通知", "通报", "抄送",
  "报送", "印发", "召开", "举办", "开展", "联合", "协调", "指导", "检查", "督导", "毕业于",
  "就读于", "供职于", "受雇于", "由", "的", "了", "在", "是", "将", "从", "给", "把", "被",
  "赴", "请",
];

const ORG_UNLESS_SHORT_LEAD = ["与", "和", "及", "向", "对", "为", "到", "至", "于", "去"];

const GENERIC_ORGS = new Set([
  "商业", "人民", "中央", "综合", "三甲", "二甲", "一甲", "三级", "二级", "一级", "重点",
  "国有", "上市", "大型", "中型", "小型", "跨国", "附属", "专科", "社区", "私立", "公立",
  "公办", "民办", "普通", "名牌", "投资", "开放", "合作", "开户", "付款", "收款", "发卡",
  "头部", "科技", "股份", "网上", "网络", "手机", "企业", "外资", "内资", "合资", "独资",
  "地方", "律师", "会计师", "税务师", "知名", "著名", "顶尖", "一流", "国内", "国外", "海外",
  "国际", "全国", "老年", "高等", "职业", "本科", "成人", "所在", "相关", "有关", "互联网",
  "全资", "控股", "省级", "市级", "州级", "县级", "区级", "各级", "各地", "主流", "官方",
  "本地", "新闻", "附近", "周边", "当地", "乡镇", "基层", "农村", "城市", "城乡", "民营",
  "个体", "定点", "便民", "正规", "专业", "私人", "私营", "私家", "宠物", "动物", "总部",
  "分支", "下属", "所属", "兄弟", "友好", "第三方", "所有", "全部", "各类", "各大", "多个",
  "部分", "新建", "原有", "现有", "中心", "示范", "标准", "标准化", "医保定点", "连锁",
  "平价", "零售", "传统", "现代", "权威", "党报", "都市", "财经", "体育", "行业",
  "口腔", "牙科", "眼科", "骨科", "儿科", "妇科", "产科", "妇产", "男科", "脑科", "胸科",
  "中医", "西医", "中西医", "精神", "精神病", "传染病", "皮肤病", "肾脏病", "心血管病",
  "肝病", "肿瘤", "康复", "美容", "整形", "医美", "体检", "健康", "儿童", "妇幼",
]);

const GENERIC_ORG_PREFIXES = [
  "三甲", "二甲", "一甲", "三级", "二级", "公立", "私立", "公办", "民办", "民营", "普通",
  "重点", "名牌", "知名", "国有", "外资", "合资", "大型", "中型", "小型", "附近", "周边",
  "当地", "本地", "地方", "省级", "市级", "州级", "县级", "区级", "各级", "各地", "主流",
  "官方", "定点", "便民", "乡镇", "基层", "正规", "专业", "一家", "多家", "某家", "这家",
  "那家", "各类", "各大", "多个", "所有", "全部", "相关", "有关", "所在", "下属", "所属",
  "国家级", "乡级", "镇级", "村级",
];

/** Mirrors `GENERIC_ORG_VERBS`: verbs before a kind of org, as in `建成县级医院`. */
const GENERIC_ORG_VERBS = [
  "建成", "建设", "新建", "改建", "扩建", "筹建", "创建", "打造", "改造", "推进", "支持", "设立",
  "开办", "升级", "提升", "发展", "整合",
];

export function isGenericAfterVerb(body: string): boolean {
  return GENERIC_ORG_VERBS.some((v) => {
    if (!body.startsWith(v)) return false;
    const rest = body.slice(v.length);
    return (
      /^[省市州县区乡镇村]$/.test(rest) ||
      GENERIC_ORGS.has(rest) ||
      GENERIC_ORG_PREFIXES.some((p) => rest.startsWith(p))
    );
  });
}

const GENERAL_ORG_SUFFIX_RE =
  /(?:集团)?(?:股份)?有限(?:责任)?公司|股份公司|集团公司|合伙企业|律师事务所|会计师事务所|税务师事务所|资产评估事务所|公证处|中心支公司|分公司|支公司|营业部|办事处|中心支行|分行|支行|中西医结合医院|妇幼保健院|保健院|卫生院|医院|口腔诊所|中医诊所|医疗美容门诊部|诊所|门诊部|健康体检中心|体检中心|医疗中心|中心血站|连锁药房|大药房|广播电视台|电视台|日报社|晚报社|晨报社|早报社|商报社|时报社|报社|出版社|杂志社|通讯社|研究院|设计院|研究所|银行|大学|学院/g;

const CHANNEL1_EXACT = new Set([
  "股份公司",
  "集团公司",
  "合伙企业",
  "律师事务所",
  "会计师事务所",
  "税务师事务所",
  "资产评估事务所",
  "公证处",
]);

const BRANCH_SUFFIXES = new Set([
  "中心支公司",
  "分公司",
  "支公司",
  "营业部",
  "办事处",
  "中心支行",
  "分行",
  "支行",
]);

const STANDALONE_BLOCKED_BRANCHES = new Set(["办事处", "分行", "支行", "中心支行", "营业部"]);

const BRAND_HE_PREV = "万协仁太泰嘉颐祥康永益致润恒顺惠瑞宏景博福";
const BRAND_ENDINGS = [
  "光大", "恒大", "正大", "远大", "华大", "盛大", "北大", "浙大", "交大", "复大", "中大", "华为",
];

const SUFFIX_CONTINUES: Record<string, string> = {
  大学: "生里毕城英期时课校习霸问",
  银行: "卡业家账流款存贷汇行界系间股从协监",
  学院: "派风制奖路",
};

function isChannel1Strong(suffix: string): boolean {
  return (
    suffix.endsWith("有限公司") ||
    suffix.endsWith("有限责任公司") ||
    CHANNEL1_EXACT.has(suffix)
  );
}

function canAttachBranch(prevText: string, branchSuffix: string): boolean {
  if (
    branchSuffix === "中心支公司" ||
    branchSuffix === "分公司" ||
    branchSuffix === "支公司" ||
    branchSuffix === "办事处"
  ) {
    return prevText.endsWith("公司") || prevText.endsWith("企业");
  }
  if (branchSuffix === "营业部") {
    return (
      prevText.endsWith("公司") ||
      prevText.endsWith("银行") ||
      prevText.endsWith("证券") ||
      prevText.endsWith("分行") ||
      prevText.endsWith("支行")
    );
  }
  if (branchSuffix === "中心支行" || branchSuffix === "分行" || branchSuffix === "支行") {
    return (
      prevText.endsWith("银行") ||
      (prevText.includes("银行") && prevText.endsWith("公司"))
    );
  }
  return false;
}

function isKnownBrandEnding(body: string): boolean {
  if (body.endsWith("和") && body.length >= 2 && BRAND_HE_PREV.includes(body.charAt(body.length - 2))) {
    return true;
  }
  return BRAND_ENDINGS.some((b) => body.endsWith(b));
}

function trimLead(text: string, start: number, bodyEnd: number): number {
  let cut = start;
  for (const cue of ORG_ALWAYS_LEAD) {
    const pos = text.slice(cut, bodyEnd).lastIndexOf(cue);
    if (pos >= 0) cut += pos + cue.length;
  }
  for (const cue of ORG_UNLESS_SHORT_LEAD) {
    const body = text.slice(cut, bodyEnd);
    for (let p = body.lastIndexOf(cue); p >= 0; p = p > 0 ? body.lastIndexOf(cue, p - 1) : -1) {
      const rest = body.slice(p + cue.length);
      const insideName =
        (cue === "为" && body.charAt(p - 1) === "华") ||
        (cue === "和" && rest.length > 0 && "平谐信记美顺康泰瑞".includes(rest.charAt(0)));
      if (!insideName && rest.length >= 2) {
        cut += p + cue.length;
        break;
      }
    }
  }
  return cut;
}

function findWhitelistRanges(text: string, whitelist: ReadonlySet<string>): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const term of whitelist) {
    const t = term.trim();
    if (!t) continue;
    let pos = 0;
    while (pos < text.length) {
      const idx = text.indexOf(t, pos);
      if (idx === -1) break;
      ranges.push([idx, idx + t.length]);
      pos = idx + t.length;
    }
  }
  return ranges;
}

function insideWhitelist(start: number, end: number, wlRanges: Array<[number, number]>): boolean {
  return wlRanges.some(([ws, we]) => ws <= start && end <= we);
}

function scanGeneralOrgRanges(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of text.matchAll(GENERAL_ORG_SUFFIX_RE)) {
    const suffix = m[0];
    const suffixAt = m.index;
    const end = suffixAt + suffix.length;
    const last = out[out.length - 1];
    const floor = last ? last[1] : 0;
    let start = suffixAt;
    while (start > floor && suffixAt - start < 20 && /^[\u4e00-\u9fa5（）()]$/.test(text[start - 1])) {
      start -= 1;
    }

    if (last && start === floor && suffixAt - start <= 10) {
      const prevText = text.slice(last[0], last[1]);
      const gap = text.slice(start, suffixAt);
      const cleanGap = ![...ORG_UNLESS_SHORT_LEAD, ...ORG_ALWAYS_LEAD].some((c) => gap.includes(c));
      const attachable =
        cleanGap &&
        (canAttachBranch(prevText, suffix) ||
          (prevText.endsWith("大学") &&
            (suffix === "医院" || suffix === "学院" || suffix === "研究院" || suffix === "研究所")));
      if (attachable) {
        last[1] = end;
        continue;
      }
    }

    if (STANDALONE_BLOCKED_BRANCHES.has(suffix)) {
      continue;
    }

    const sentenceStart = start;
    start = trimLead(text, start, suffixAt);
    while (start < suffixAt) {
      const c = text[start];
      const body = text.slice(start, suffixAt);
      const stray =
        c === "）" ||
        c === ")" ||
        (c === "（" && !body.includes("）")) ||
        (c === "(" && !body.includes(")"));
      if (!stray) break;
      start += 1;
    }

    const body = text.slice(start, suffixAt);
    if (body.length < 2) continue;

    const strong = isChannel1Strong(suffix);
    const weak = !strong;

    const nextCh = text.charAt(end);
    if (nextCh && (SUFFIX_CONTINUES[suffix] ?? "").includes(nextCh)) {
      continue;
    }

    const bareSuffix =
      weak && /[和与及或为对向到大小些流]$/.test(body) && !isKnownBrandEnding(body);
    const genericStart = /^[某各该本每这那两几多一其等家所个此]/.test(body);
    const genericPrefix =
      weak && (GENERIC_ORG_PREFIXES.some((p) => body.startsWith(p)) || isGenericAfterVerb(body));
    if (bareSuffix || genericStart || genericPrefix || GENERIC_ORGS.has(body)) {
      continue;
    }

    const maxWeakBody = BRANCH_SUFFIXES.has(suffix)
      ? start === sentenceStart
        ? 6
        : 8
      : start === sentenceStart
      ? 8
      : 10;
    if (weak && body.length > maxWeakBody) {
      continue;
    }

    out.push([start, end]);
  }
  return out;
}

export interface GeneralOrgRange {
  start: number;
  end: number;
  text: string;
  category: EntityCategory;
}

export function findGeneralOrgRanges(
  text: string,
  whitelist: ReadonlySet<string>
): GeneralOrgRange[] {
  const wlRanges = findWhitelistRanges(text, whitelist);
  const out: GeneralOrgRange[] = [];
  for (const [start, end] of scanGeneralOrgRanges(text)) {
    const val = text.slice(start, end);
    if (whitelist.has(val) || insideWhitelist(start, end, wlRanges)) continue;
    out.push({ start, end, text: val, category: "org" });
  }
  return out;
}

export function resolveGeneralOrgSpans<T extends MergeableSpan>(
  text: string,
  spans: T[],
  whitelist: ReadonlySet<string>
): T[] {
  const proposals = findGeneralOrgRanges(text, whitelist);
  if (proposals.length === 0) return spans;

  const chosen: GeneralOrgRange[] = [];
  for (const prop of proposals) {
    if (chosen.some((c) => prop.start < c.end && c.start < prop.end)) continue;
    const validAbsorption = spans
      .filter((s) => s.start < prop.end && prop.start < s.end)
      .every(
        (s) =>
          s.category === "region" &&
          !s.customCode &&
          s.start >= prop.start &&
          s.end <= prop.end &&
          prop.end - prop.start > s.end - s.start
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
      out.push(spans[si]);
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
      text: prop.text,
      category: "org",
      source: (hasDict ? "dict" : "regex") as MatchSource,
    } as T);
    pi += 1;
  }
  while (si < spans.length) {
    out.push(spans[si]);
    si += 1;
  }
  return out;
}
