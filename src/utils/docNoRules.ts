const MAX_PREFIX_CHARS = 10;

const DOC_NO_DELIMITERS: string[] = [
  "此表根据",
  "本表根据",
  "该表根据",
  "本文根据",
  "此文根据",
  "该文根据",
  "本通知根据",
  "本方案根据",
  "本办法根据",
  "严格按照",
  "认真按照",
  "切实按照",
  "全面按照",
  "认真落实",
  "切实落实",
  "贯彻落实",
  "印发了",
  "发布了",
  "下发了",
  "转发了",
  "出台了",
  "制定了",
  "实施了",
  "依据了",
  "根据了",
  "按照了",
  "参照了",
  "根据",
  "依据",
  "按照",
  "依照",
  "参照",
  "遵照",
  "遵循",
  "严格",
  "认真",
  "切实",
  "全面",
  "结合",
  "围绕",
  "针对",
  "落实",
  "贯彻",
  "执行",
  "遵守",
  "转发",
  "印发",
  "下发",
  "发布",
  "出台",
  "制定",
  "实施",
  "抄送",
  "报送",
  "抄报",
  "上报",
  "呈报",
  "收到",
  "接到",
  "详见",
  "参见",
  "查阅",
  "核对",
  "引用",
  "采用",
  "通过",
  "废止",
  "修订",
  "修改",
  "暂停",
  "取消",
  "撤销",
  "废除",
  "关于",
  "对于",
  "鉴于",
  "附件",
  "文件",
  "文号",
  "编号",
  "原文",
  "其中",
  "包括",
  "涉及",
  "有关",
  "上述",
  "前述",
  "如下",
  "以下",
  "同时",
  "另外",
  "以及",
  "或者",
  "但是",
  "并且",
  "已经",
  "正在",
  "应当",
  "必须",
  "需要",
  "属于",
  "作为",
  "明确",
  "提出",
  "要求",
  "规定",
  "通知",
  "决定",
  "批复",
  "意见",
  "方案",
  "办法",
  "精神",
  "内容",
  "此表",
  "本表",
  "该表",
  "本文",
  "此文",
  "该文",
];

// Intentionally omits chars that start legitimate organ/place abbreviations (e.g. 自/经/本/如/和/从/原/含/请/附/中/国/人/民/公/法/政/发/办).
const SAFE_SINGLE_LEAD_CHARS = new Set<string>([
  "的", "了", "着", "过", "是", "在", "于", "被", "把", "将", "向", "给", "与", "及", "或", "而",
  "且", "但", "则", "若", "即", "见", "按", "据", "依", "由", "为", "对", "因", "至", "该", "此",
  "其", "拟", "已", "曾", "第", "号", "条", "款", "项", "件", "份", "篇", "表", "图",
]);

const DOC_NO_RE =
  /([\u4e00-\u9fa5]{1,16})([ \t\u3000]*(?:〔(?:19|20)\d{2}〕|\[(?:19|20)\d{2}\]|【(?:19|20)\d{2}】|（(?:19|20)\d{2}）|\((?:19|20)\d{2}\)|﹝(?:19|20)\d{2}﹞)[ \t\u3000]*(?:第[ \t\u3000]*)?\d{1,6}[ \t\u3000]*号)/g;

export function trimDocNoPrefixOffset(rawPrefix: string): number {
  let offset = 0;

  // Stage A: jump past rightmost 2+ char delimiter leaving at least 2 chars.
  let bestEnd = -1;
  for (const delim of DOC_NO_DELIMITERS) {
    let searchFrom = 0;
    while (searchFrom < rawPrefix.length) {
      const idx = rawPrefix.indexOf(delim, searchFrom);
      if (idx === -1) break;
      const absEnd = idx + delim.length;
      if (rawPrefix.length - absEnd >= 2 && absEnd > bestEnd) {
        bestEnd = absEnd;
      }
      searchFrom = idx + 1;
    }
  }
  for (const conj of ["及", "与"]) {
    const idx = rawPrefix.lastIndexOf(conj);
    if (idx !== -1) {
      const absEnd = idx + conj.length;
      if (rawPrefix.length - absEnd >= 2 && absEnd > bestEnd) {
        bestEnd = absEnd;
      }
    }
  }
  if (bestEnd > 0) {
    offset = bestEnd;
  }

  // Stage B: iteratively strip safe single-char leading connectors while > 2 chars remain.
  while (rawPrefix.length - offset > 2) {
    const ch = rawPrefix.charAt(offset);
    if (SAFE_SINGLE_LEAD_CHARS.has(ch)) {
      offset += 1;
    } else {
      break;
    }
  }

  // Stage C: clamp remaining prefix to trailing MAX_PREFIX_CHARS characters.
  if (rawPrefix.length - offset > MAX_PREFIX_CHARS) {
    offset = rawPrefix.length - MAX_PREFIX_CHARS;
  }

  return offset;
}

export function findDocNoRanges(
  text: string,
  whitelist: Set<string>
): Array<{ start: number; end: number; text: string }> {
  DOC_NO_RE.lastIndex = 0;
  const out: Array<{ start: number; end: number; text: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = DOC_NO_RE.exec(text)) !== null) {
    const rawPrefix = m[1];
    if (!rawPrefix) continue;
    const trimOff = trimDocNoPrefixOffset(rawPrefix);
    if (trimOff >= rawPrefix.length) continue;
    const start = m.index + trimOff;
    const end = m.index + m[0].length;
    const val = text.slice(start, end);
    if (whitelist.has(val)) continue;
    out.push({ start, end, text: val });
  }
  return out;
}
