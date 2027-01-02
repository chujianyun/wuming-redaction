// Browser-preview mirror of `src-tauri/src/redactor/suspects.rs`. Keep both in sync;
// `e2e/fixtures-suspect-cases.json` is checked against both.

import {
  findWhitelistRanges,
  GENERIC_ORGS,
  isWeakOrgGeneric,
  ORG_ALWAYS_LEAD,
  ORG_UNLESS_SHORT_LEAD,
} from "./generalOrgRules";
import { LawTitles } from "./lawTitles";
import { findUnclearRegions } from "./regionRules";
import type { EntityCategory, RuleConfig } from "../types";
import { anyContact, ruleAllows } from "./ruleSwitches";

export interface SuspectRange {
  start: number;
  end: number;
  text: string;
  category: EntityCategory;
  reason: string;
}

const SURNAMES =
  "王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤";

const NOT_NAMES = [
  "高级", "高层", "高中", "高校", "高管", "金融", "金属", "金牌", "石化", "石油", "方案", "方面", "程序", "江苏", "江西",
  "武汉", "黄金", "林业", "许可", "许多", "陆运", "任课", "任何", "何人", "周边", "方法", "曾经", "余温", "周期", "周末",
  "严格", "白皮书", "段落", "马上", "万一", "余下", "田间", "于是", "向导", "高等", "钱包", "龙头",
];

const H = "\\u4e00-\\u9fa5";
const URL_RE = /(?:https?:\/\/|www\.)[^\s一-龥，。；、）》"'<>]+/g;
const DIGITS = /[1-9][0-9]{16}[Xx]|[0-9]{16,19}/g;
const ID15 = /[1-9][0-9]{5}[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])[0-9]{3}/g;
/** 18-digit ID number: region, birth date and length fit, whatever the check digit says. */
export const ID_CARD_RE =
  /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/g;
const USCC = /[159Y][1239][0-9]{6}[0-9A-HJ-NPQRTUWXY]{10}/g;
const SPACED_CARD = /(?:62|4[0-9]|5[1-5])[0-9]{2}(?:[ -][0-9]{4}){3}(?:[ -][0-9]{1,3})?/g;
const PHONE =
  /(?:\+?86[ -]?)?1[3-9][0-9][ -][0-9]{4}[ -][0-9]{4}|\+?861[3-9][0-9]{9}|\(0[0-9]{2,3}\)[ ]?[0-9]{7,8}|（0[0-9]{2,3}）[ ]?[0-9]{7,8}|0[0-9]{2,3}[ -][0-9]{7,8}|[48]00[ -]?[0-9]{3}[ -]?[0-9]{4}/g;
const LABELLED =
  /(合同编号|合同号|项目编号|工程编号|订单编号|订单号|运单号|单号|银行账号|银行账户|开户账号|账号|帐号|账户|工号|员工编号|学号|护照号码|护照号|护照|证件号码|证件号|身份证号码|身份证号|身份证|银行卡号|卡号|税号|微信号|微信|QQ号|QQ|发票号码|发票号|传真|联系电话|电话|手机号码|手机号|手机)[ \t]*[：:][ \t]*([A-Za-z0-9][A-Za-z0-9_/-]{4,29})/g;
const ADDRESS = new RegExp(
  `[${H}]{1,20}(?:路|街|大道|巷|弄|胡同)[0-9]{1,5}(?:-[0-9]{1,4})?(?:号院|号|弄)(?:附[0-9]{1,4}号)?(?:[${H}]{2,10}(?:住宅小区|写字楼|小区|花园|家园|公寓|大厦|大楼|广场|新村|山庄|公馆|华府|名邸|佳苑|嘉苑|雅苑|丽苑|锦苑|园区|中心|苑|府|城|里|院))?(?:[ ]?[0-9A-Za-z${H}]{1,6}?(?:号楼|栋|幢|座|单元|层|楼|室)){0,4}`,
  "g"
);
const BUILDING_HEADS = [
  "大厦", "大楼", "小区", "社区", "花园", "家园", "公寓", "广场", "中心", "园区",
  "写字楼", "新村", "山庄", "苑", "府", "城", "里",
];
const BUILDING_UNIT_CUES = ["号楼", "号院", "栋", "幢", "座", "单元", "层", "楼", "室", "F", "f"];
const ADDRESS_BUILDING = new RegExp(
  `[${H}]{1,20}(?:${BUILDING_HEADS.join("|")})(?:[ ]?(?:[0-9]{1,5}|[A-Za-z][0-9A-Za-z]?)(?:-[0-9A-Za-z]{1,4})?(?:期|区|号院|号楼|栋|幢|座|单元|层|楼|F|f|室|号)){1,5}`,
  "g"
);
const ORG_SUFFIX =
  /(?:集团)?(?:股份)?有限(?:责任)?公司|股份公司|中心支公司|分公司|支公司|营业部|集团公司|合伙企业|律师事务所|会计师事务所|税务师事务所|资产评估事务所|事务所|公证处|研究院|设计院|研究所|集团|银行|中心支行|分行|支行|妇幼保健院|保健院|卫生院|医院|口腔诊所|中医诊所|医疗美容门诊部|诊所|门诊部|健康体检中心|体检中心|医疗中心|中心血站|连锁药房|大药房|大学|学院|广播电视台|电视台|日报社|晚报社|晨报社|早报社|商报社|时报社|报社|出版社|杂志社|通讯社/g;
const PERSON_TITLE = new RegExp(`([${SURNAMES}][${H}]{0,2})(先生|女士|小姐|老师|同志|总)`, "g");
const PERSON_VERB = new RegExp(
  `([${SURNAMES}][${H}]{1,2})(?:表示|认为|指出|介绍|强调|汇报|提出|签字|签名)`,
  "g"
);
const AMOUNT =
  /(?:金额|报价|总价|单价|合计|总计|总额|预算|价款|货款|税额|含税价|不含税价|未税价|违约金|保证金|质保金|押金|租金|服务费|工资|薪资|月薪|年薪|奖金|尾款|定金|首付款|首付|投资|营收|收入|利润|成本|费用)[^0-9\r\n。；;！？]{0,6}?(?:\r?\n[^0-9\r\n。；;！？]{0,4}?)?((?:[1-9][0-9]{0,2}(?:[ \u00A0\u202F\u2009][0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)(?:[ ]?[万亿])?)/g;
const IP = /[0-9]{1,3}(?:\.[0-9]{1,3}){3}/g;
const SECRET =
  /(?:密码|口令|密钥|password|passwd|pwd|token|secret|api[_-]?key)["']?[ \t]*(?:[：:=]|为|是)[ \t]*["']?([A-Za-z0-9!@#%^&*_+=.~-]{6,64})/gi;

const LABEL_CATEGORY: Record<string, EntityCategory> = Object.fromEntries([
  ...["银行账号", "银行账户", "开户账号", "账号", "帐号", "账户", "银行卡号", "卡号"].map((l) => [l, "bank_card"]),
  ...["护照号码", "护照号", "护照", "证件号码", "证件号", "身份证号码", "身份证号", "身份证"].map((l) => [l, "id_card"]),
  ["税号", "credit_code"],
  ...["传真", "联系电话", "电话", "手机号码", "手机号", "手机"].map((l) => [l, "phone"]),
  ...["微信号", "微信", "QQ号", "QQ"].map((l) => [l, "account"]),
]);

const isHan = (c: string) => /^[一-龥]$/.test(c);
const inSet = (set: string, c: string) => c !== "" && set.includes(c);

export function validIdCard(id: string): boolean {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = weights.reduce((acc, w, i) => acc + w * Number(id[i]), 0);
  return "10X98765432"[sum % 11] === id[17].toUpperCase();
}

export function validLuhn(digits: string): boolean {
  let sum = 0;
  [...digits].reverse().forEach((c, i) => {
    const d = Number(c) * (i % 2 ? 2 : 1);
    sum += d > 9 ? d - 9 : d;
  });
  return sum % 10 === 0;
}

export function validUscc(code: string): boolean {
  const charset = "0123456789ABCDEFGHJKLMNPQRTUWXY";
  const weights = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
  const sum = weights.reduce((acc, w, i) => acc + w * charset.indexOf(code[i]), 0);
  return charset[(31 - (sum % 31)) % 31] === code[17];
}

function standsAlone(text: string, start: number, end: number): boolean {
  const joins = (c: string) => /^[A-Za-z0-9_/=#&?-]$/.test(c);
  const prev = text.charAt(start - 1);
  const next = text.charAt(end);
  return (
    !joins(prev) &&
    prev !== "." &&
    !joins(next) &&
    !(next === "." && /^[A-Za-z0-9]$/.test(text.charAt(end + 1)))
  );
}

function trimLead(
  text: string,
  start: number,
  bodyEnd: number,
  always: string[],
  unlessShort: string[],
  minLeft: number
): number {
  let cut = start;
  for (const cue of always) {
    const pos = text.slice(cut, bodyEnd).lastIndexOf(cue);
    if (pos >= 0) cut += pos + cue.length;
  }
  for (const cue of unlessShort) {
    const body = text.slice(cut, bodyEnd);
    for (let p = body.lastIndexOf(cue); p >= 0; p = p > 0 ? body.lastIndexOf(cue, p - 1) : -1) {
      const rest = body.slice(p + cue.length);
      const insideName =
        (cue === "为" && body.charAt(p - 1) === "华") ||
        (cue === "和" && (body.charAt(p - 1) === "共" || inSet("国平谐信记美", rest.charAt(0))));
      if (!insideName && rest.length >= minLeft) {
        cut += p + cue.length;
        break;
      }
    }
  }
  return cut;
}

const WEAK_SUFFIX = new Set([
  "集团", "银行", "医院", "妇幼保健院", "保健院", "卫生院", "口腔诊所", "中医诊所", "医疗美容门诊部",
  "诊所", "门诊部", "健康体检中心", "体检中心", "医疗中心", "连锁药房", "大药房",
  "大学", "学院", "研究所", "研究院", "事务所", "中心支公司", "分公司", "支公司", "营业部", "中心支行", "分行", "支行", "中心血站",
  "广播电视台", "电视台", "日报社", "晚报社", "晨报社", "早报社", "商报社", "时报社", "报社", "出版社", "杂志社", "通讯社",
]);
const SUFFIX_CONTINUES: Record<string, string> = {
  大学: "生里毕城英期时课校习霸问",
  银行: "卡业家账流款存贷汇行界系间股从协监",
  集团: "化军内",
  学院: "派风制奖路",
};

function orgRanges(text: string): Array<[number, number]> {
  const lawTitles = LawTitles.find(text);
  const out: Array<[number, number]> = [];
  for (const m of text.matchAll(ORG_SUFFIX)) {
    const suffixAt = m.index;
    const end = suffixAt + m[0].length;
    const last = out[out.length - 1];
    const floor = last ? last[1] : 0;
    let start = suffixAt;
    while (start > floor && suffixAt - start < 20 && /^[一-龥（）()]$/.test(text[start - 1])) {
      start -= 1;
    }
    if (last && start === floor && suffixAt - start <= 8) {
      const gap = text.slice(start, suffixAt);
      if (![...ORG_UNLESS_SHORT_LEAD, ...ORG_ALWAYS_LEAD].some((c) => gap.includes(c))) {
        last[1] = end;
        continue;
      }
    }
    const sentenceStart = start;
    start = trimLead(text, start, suffixAt, ORG_ALWAYS_LEAD, ORG_UNLESS_SHORT_LEAD, 2);
    while (start < suffixAt) {
      const c = text[start];
      const body = text.slice(start, suffixAt);
      const stray =
        c === "）" || c === ")" || (c === "（" && !body.includes("）")) || (c === "(" && !body.includes(")"));
      if (!stray) break;
      start += 1;
    }
    const body = text.slice(start, suffixAt);
    const weak = WEAK_SUFFIX.has(m[0]);
    const generic = weak
      ? isWeakOrgGeneric(body, m[0])
      : /^[某各该本每这那两几多一其等家所个此]/.test(body) || GENERIC_ORGS.has(body);
    const continues = inSet(SUFFIX_CONTINUES[m[0]] ?? "", text.charAt(end));
    const runOn = weak && body.length > (start === sentenceStart ? 8 : 10);
    if (body.length >= 2 && !generic && !continues && !runOn && !lawTitles.covers(start, end, "org")) {
      out.push([start, end]);
    }
  }
  return out;
}

/** `高级经理`, `金融部长`: a job title the surname rule mistakes for a person. */
export function isGenericTitle(hit: string): boolean {
  return NOT_NAMES.includes(
    hit.replace(/(?:经理|主任|部长|处长|局长|科长|院长|书记|总工|总监)$/, "")
  );
}

/** Mirror of `splits_number` in `dictionary.rs`. */
export function splitsNumber(
  text: string,
  start: number,
  end: number,
  category: EntityCategory
): boolean {
  if (category === "sensitive" || category === "custom") return false;
  const digit = (i: number) => /^[0-9]$/.test(text.charAt(i));
  const joiner = (i: number) => category === "amount" && /^[.,]$/.test(text.charAt(i));
  return (
    (digit(start) && (digit(start - 1) || (joiner(start - 1) && digit(start - 2)))) ||
    (digit(end - 1) && (digit(end) || (joiner(end) && digit(end + 1))))
  );
}

/** Words that tie a common noun to the place before them (`楚雄州|辖区内诊所`), so nothing is named. */
const AFTER_PLACE = [
  "境内", "辖区", "辖内", "省内", "市内", "州内", "县内", "区内", "内", "全省", "全市", "全州", "全县",
  "全区", "属", "所辖", "直属", "城区",
];

/**
 * Orgs left over once the place name inside or beside them is redacted: `〔区01〕小白兔口腔诊所`.
 *
 * Suspects are found in the original text, where the place and the org read as one name, and one that
 * touches a redacted span is dropped. So the text on each side of a redacted place is checked again,
 * as if it stood on its own line. `redacted` is in document order.
 */
export function findOrgRemainders(
  text: string,
  rules: RuleConfig,
  redacted: ReadonlyArray<{ start: number; end: number; category: EntityCategory }>
): SuspectRange[] {
  if (!ruleAllows(rules, "org")) return [];
  const wholeNames = orgRanges(text);
  const found: Array<[number, number]> = [];
  redacted.forEach((place, i) => {
    if (place.category !== "region" && place.category !== "address") return;
    const before = i === 0 ? 0 : redacted[i - 1].end;
    const after = redacted[i + 1]?.start ?? text.length;
    if (before > place.start || place.end > after) return;
    const left = text.slice(before, place.start);
    const right = text.slice(place.end, after);
    const lastLeft = orgRanges(left).at(-1);
    const leftOrg = lastLeft?.[1] === left.length ? lastLeft : undefined;
    const firstRight = orgRanges(right)[0];
    if (leftOrg) found.push([before + leftOrg[0], before + leftOrg[1]]);
    if (firstRight?.[0] === 0 && !/^[（(]/.test(right) && !AFTER_PLACE.some((w) => right.startsWith(w))) {
      found.push([place.end, place.end + firstRight[1]]);
    }

    // `小白兔（楚雄）口腔诊所`: the name stands before the bracket, away from its suffix.
    const nameEnd = before + left.replace(/[（(]+$/, "").length;
    if (nameEnd === place.start || leftOrg) return;
    const whole = wholeNames.find(([s, e]) => s < nameEnd && place.end < e);
    if (!whole) return;
    const start = Math.max(whole[0], before);
    const name = text.slice(start, nameEnd);
    if (name.length >= 2 && !isWeakOrgGeneric(name, "")) found.push([start, nameEnd]);
  });
  return found.map(([start, end]) => ({
    start,
    end,
    text: text.slice(start, end),
    category: "org",
    reason: "像单位名称",
  }));
}

export function findSuspectRanges(
  text: string,
  rules: RuleConfig,
  whitelist: ReadonlySet<string>
): SuspectRange[] {
  const lawTitles = LawTitles.find(text);
  const urls = [...text.matchAll(URL_RE)].map((m) => [m.index, m.index + m[0].length]);
  const wlRanges = findWhitelistRanges(text, whitelist);
  const out: SuspectRange[] = [];
  const push = (start: number, end: number, category: EntityCategory, reason: string) => {
    const value = text.slice(start, end);
    if (
      !value ||
      !ruleAllows(rules, category) ||
      lawTitles.covers(start, end, category) ||
      whitelist.has(value) ||
      wlRanges.some(([ws, we]) => start < we && ws < end) ||
      urls.some(([s, e]) => start < e && s < end) ||
      out.some((o) => start < o.end && o.start < end)
    ) {
      return;
    }
    out.push({ start, end, text: value, category, reason });
  };
  const each = (re: RegExp, fn: (value: string, start: number, end: number) => void) => {
    for (const m of text.matchAll(re)) fn(m[0], m.index, m.index + m[0].length);
  };

  // With the ID card switch off, ID numbers must not be offered as some other kind of number.
  const isId = (v: string) => !rules.idCard && v.length === 18 && v.search(ID_CARD_RE) === 0;

  // Plates, addresses and labelled codes have no switch and follow the group as a whole.
  if (anyContact(rules)) {
    each(DIGITS, (v, s, e) => {
      if (!standsAlone(text, s, e) || isId(v)) return;
      if (/^(62|4|5[1-5])/.test(v) && /[0-9]$/.test(v) && !validLuhn(v)) {
        push(s, e, "bank_card", "像银行卡号，但校验位不对");
      }
    });
    each(USCC, (v, s, e) => {
      if (/[A-Z]/.test(v) && standsAlone(text, s, e) && !validUscc(v) && !isId(v)) {
        push(s, e, "credit_code", "像统一社会信用代码，但校验位不对");
      }
    });
    each(SPACED_CARD, (v, s, e) => {
      if (standsAlone(text, s, e) && validLuhn(v.replace(/[^0-9]/g, ""))) {
        push(s, e, "bank_card", "像银行卡号，中间有分隔");
      }
    });
    each(PHONE, (_v, s, e) => {
      if (standsAlone(text, s, e)) push(s, e, "phone", "像电话号码");
    });
    for (const m of text.matchAll(LABELLED)) {
      if (/[0-9]/.test(m[2]) || m[1].startsWith("微信")) {
        const end = m.index + m[0].length;
        push(end - m[2].length, end, LABEL_CATEGORY[m[1]] ?? "term", `写在“${m[1]}”后面`);
      }
    }
    each(ID15, (_v, s, e) => {
      if (standsAlone(text, s, e)) push(s, e, "id_card", "像 15 位老身份证号");
    });
    each(ADDRESS, (v, s, e) => {
      const roadEnd = s + v.search(/[0-9]/);
      const start = trimLead(
        text, s, roadEnd,
        ["地址", "位于", "坐落于", "住址", "住", "在", "是", "的"],
        ["于", "至", "到", "寄", "送", "从", "为", "和", "与", "及"],
        4
      );
      if (roadEnd - start >= 2) push(start, e, "address", "像地址");
    });
    each(ADDRESS_BUILDING, (v, s, e) => {
      const unitRel = v.search(/[0-9A-Za-z]/);
      if (unitRel < 0) return;
      const suffix = v.slice(unitRel);
      if (!BUILDING_UNIT_CUES.some((cue) => suffix.includes(cue))) return;
      const headEnd = s + unitRel;
      const start = trimLead(
        text, s, headEnd,
        ["地址", "位于", "坐落于", "住址", "住", "在", "是", "的"],
        ["于", "至", "到", "寄", "送", "从", "为", "和", "与", "及"],
        4
      );
      const head = text.slice(start, headEnd).trim();
      const isBareHead = BUILDING_HEADS.some(
        (h) => head === h || ((head[0] === "该" || head[0] === "本" || head[0] === "某") && head.slice(1) === h)
      );
      if (head.length >= 2 && !isBareHead) push(start, e, "address", "像地址");
    });
  }

  if (rules.person || rules.org) {
    for (const [s, e] of orgRanges(text)) push(s, e, "org", "像单位名称");
    for (const m of text.matchAll(PERSON_TITLE)) {
      const [hit, name, title] = m;
      const end = m.index + hit.length;
      const before = text.charAt(m.index - 1);
      const clearStart = !isHan(before) || "请由与和及给对是让找问跟叫被的以系人".includes(before);
      const single = name.length === 1;
      const isTitle =
        title !== "总" ||
        (single && !inSet("体结共是部监计经工书和量裁数额之归则算有会", text.charAt(end)));
      const preposition = single && (name === "向" || (name === "于" && before === "由"));
      if (clearStart && isTitle && !preposition && !NOT_NAMES.includes(name)) {
        push(m.index, end, "person", "像人名");
      }
    }
    for (const m of text.matchAll(PERSON_VERB)) {
      const name = m[1];
      if (
        !isHan(text.charAt(m.index - 1)) &&
        !NOT_NAMES.some((w) => name.startsWith(w)) &&
        !/^[向于任]/.test(name)
      ) {
        push(m.index, m.index + name.length, "person", "像人名");
      }
    }
  }

  if (rules.regionTown) {
    const options = { admin: true, town: true, mergeAdjacent: false };
    for (const [s, e] of findUnclearRegions(text, options, whitelist)) push(s, e, "region", "可能是地名");
  }

  if (rules.amount) {
    for (const m of text.matchAll(AMOUNT)) {
      const v = m[1];
      const end = m.index + m[0].length;
      const intDigits = v.split(".")[0].replace(/[^0-9]/g, "").length;
      const scaled = /[万亿]$/.test(v);
      const year = v.length === 4 && /^(19|20)/.test(v);
      const after = text.slice(end).replace(/^ +/, "").charAt(0);
      const countsThings =
        /^[A-Za-z0-9]$/.test(after) ||
        inSet("%％‰元圆年月日号个人次条项份台吨家倍点名户件套辆字页天小分美欧港英日公平多余-~～/", after);
      if ((scaled || (intDigits >= 3 && !year)) && !countsThings) {
        push(end - v.length, end, "amount", "像金额，但没写“元”");
      }
    }
  }

  if (rules.ip || rules.secret) {
    each(IP, (v, s, e) => {
      const octets = v.split(".").map(Number);
      const lead = text.slice(Math.max(0, s - 8), s).trimEnd().toLowerCase();
      if (
        octets.every((o) => o <= 255) && octets[0] >= 11 && octets[0] <= 223 && octets[0] !== 127 &&
        !lead.endsWith("版本") && !lead.endsWith("version") && standsAlone(text, s, e)
      ) {
        push(s, e, "ip", "像公网 IP 地址");
      }
    });
    for (const m of text.matchAll(SECRET)) {
      const start = m.index + m[0].length - m[1].length;
      const value = m[1].replace(/\.+$/, "");
      if (/[0-9]/.test(value) && /[A-Za-z]/.test(value) && !inSet("([{<$", text.charAt(start + value.length))) {
        push(start, start + value.length, "secret", "像密码或密钥");
      }
    }
  }

  return out;
}
