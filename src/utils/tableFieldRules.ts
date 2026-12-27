// Browser-preview mirror of `src-tauri/src/redactor/table_fields.rs`. Keep both in sync;
// `e2e/fixtures-table-fields.json` checks both.
import type { EntityCategory, RuleConfig, TableField } from "../types";
import { anyContact, ruleAllows } from "./ruleSwitches";
import { isPersonLabel, isPersonName } from "./surnames";

type Kind =
  | "account" | "bareAccount" | "nickname" | "bank" | "card" | "phone" | "id" | "passport" | "tax" | "person"
  | "unsureNumber" | "unsureId" | "unsureTerm" | "unsureSecret";

const full = (s: string) => new RegExp(`^(?:${s})$`);
const LABELS: Array<[Kind, RegExp]> = [
  ["bareAccount", full("微信|QQ|qq")],
  ["unsureNumber", full("账号|帐号|账户|帐户|卡号")],
  ["unsureId", full("证件号码|证件号|证件编号")],
  ["unsureTerm", full("工号|员工编号|学号|合同编号|合同号|项目编号|工程编号|订单编号|订单号|运单号")],
  ["unsureSecret", full("密码|口令|登录密码|初始密码")],
  ["account", full("(?:微信|QQ|qq|抖音|快手|小红书|微博|B站|b站)(?:号|号码|账号|帐号|ID|id)|(?:登录|登陆)(?:账号|帐号|名)|用户名|账号名|帐号名|会员名")],
  ["nickname", full("(?:微信|QQ|qq|抖音|快手|小红书|微博|B站|b站|钉钉|淘宝|支付宝|知乎|贴吧|账号|帐号|用户|平台|群)?昵称|网名")],
  ["bank", full("(?:银行|开户|开户行|收款|付款|对公|结算|基本户|汇款|公司)(?:账号|帐号|账户|帐户)")],
  ["card", full("银行卡(?:号码?)?")],
  ["phone", full("(?:联系|办公|咨询|值班|监督|举报|投诉|预约|服务|业务|固定|座机|公司|单位|家庭)?电话(?:号码)?|座机(?:号码?)?|固话|传真(?:号码?|电话)?|(?:联系)?手机(?:号码?)?")],
  ["id", full("(?:居民)?身份证(?:号码?|件号码?)?")],
  ["passport", full("护照(?:号码?|编号)?")],
  ["tax", full("税号|纳税人识别号|纳税识别号|统一社会信用代码|社会信用代码")],
];
const FIELD_WORD = /(?:姓名|名称|部门|备注|性别|年龄|职务|职位|岗位|单位|公司|地址|状态|类型|类别|时间|日期|金额|余额|说明|序号|编号|编码|号码|城市|地区|区域|省份|平台|渠道|来源|数量|人数|次数|用途|等级|级别|权限|角色|负责人|联系人|经办人|签名|签字|开户行|支行|银行|方式|规则|要求|备案|归属|项目|内容|标题|分组|标签|是否.*|邮箱|网址|链接|粉丝数?|笔数|有效期|结果|原因|情况)$/;
const EMPTY = new Set([
  "无", "暂无", "没有", "空", "未填", "未填写", "未设置", "未提供", "未知", "不详", "略", "待定", "待补充",
  "待确认", "是", "否", "有", "正常", "停用", "启用", "已添加", "未添加", "已绑定", "未绑定",
  "同手机", "同手机号", "同上", "同左", "见附件", "见备注", "无此项", "保密", "必填", "选填",
  "必填项", "选填项", "n/a", "na", "null", "none", "nil",
]);

export function normalizeLabel(raw: string): string {
  if ([...raw].length > 24) return "";
  return raw.replace(/（[^（）]*）|\([^()]*\)/g, "").replace(/[\s：:*＊]/g, "");
}

function labelKind(raw: string): Kind | undefined {
  const label = normalizeLabel(raw);
  if (!label) return undefined;
  return LABELS.find(([, re]) => re.test(label))?.[0] ?? (isPersonLabel(label) ? "person" : undefined);
}

const digits = (v: string) => v.replace(/[^0-9]/g, "").length;

function isFieldName(raw: string): boolean {
  const name = normalizeLabel(raw);
  return labelKind(raw) !== undefined || (name.length <= 8 && FIELD_WORD.test(name));
}

/** Where one cell may hold several values: `62881234、62887755`. */
const SEPARATOR = /[\s、，,；;/|（）()]+/;
const pieces = (text: string) => text.split(SEPARATOR).filter(Boolean);

type Judged = { category: EntityCategory; certain: boolean };

/** A lone value, or a longer note that holds one (`62881234（行政部）`), which only the user can cut. */
export function judgeField(label: string, value: string): Judged | null {
  const one = judgeOne(label, value);
  const kind = labelKind(label);
  if (one || !kind || kind === "nickname" || kind === "unsureSecret" || [...value].length > 40) return one;
  for (const piece of pieces(value)) {
    const judged = digits(piece) > 0 ? judgeOne(label, piece) : null;
    if (judged && !(judged.certain && linksInline(piece))) return { ...judged, certain: false };
  }
  return null;
}

function judgeOne(
  label: string,
  value: string
): Judged | null {
  const v = value.trim();
  const kind = labelKind(label);
  if (!kind || !v || EMPTY.has(v.toLowerCase()) || !/[\p{L}\p{N}]/u.test(v) || isFieldName(v)) return null;
  const n = digits(v);
  // `0.4567` and `2026-03-01` are figures and dates.
  const account = /^[A-Za-z0-9][A-Za-z0-9_.@-]{4,31}$/.test(v) && (/^[0-9]+$/.test(v) || /[A-Za-z]/.test(v));
  const bank = /^[0-9](?:[ -]?[0-9]){8,29}$/.test(v);
  const code = n > 0 && /^[A-Za-z0-9][A-Za-z0-9_/-]{4,29}$/.test(v);
  const pick = (fits: boolean, category: EntityCategory, certain: boolean) =>
    fits ? { category, certain } : null;
  switch (kind) {
    case "account":
      return pick(account, "account", true);
    case "bareAccount":
      // `QQ：` is written like a field, not like a channel name.
      return pick(account, "account", (n > 0 && n < v.length) || /[：:]$/.test(label.trimEnd()));
    case "nickname":
      return pick(/^[^，。；：:,;|\t\r\n]{2,16}$/u.test(v) && !/^[0-9.]+$/.test(v), "account", true);
    case "bank":
      return pick(bank, "bank_card", true);
    case "card":
      return pick(bank, "bank_card", n >= 15 && n <= 19);
    case "phone":
      return pick(n >= 7 && /^[+0-9(（][0-9() （）-]{5,19}$/.test(v), "phone", true);
    case "id":
      return pick(/^[0-9]{14,17}[0-9Xx]$/.test(v), "id_card", true);
    case "passport":
      return pick(/^[A-Za-z]{0,2}[0-9]{7,10}$/.test(v), "id_card", true);
    case "tax":
      return pick(n >= 6 && /^[0-9A-Z]{15,20}$/.test(v), "credit_code", true);
    case "person":
      return pick(isPersonName(v), "person", true);
    case "unsureSecret":
      return pick(n > 0 && /^[A-Za-z0-9!@#$%^&*_+=.~-]{5,64}$/.test(v), "secret", false);
    case "unsureNumber":
      return pick(code, "bank_card", false);
    case "unsureId":
      return pick(code, "id_card", false);
    case "unsureTerm":
      return pick(code, "term", false);
  }
}

export function fieldAllowed(label: string, category: EntityCategory, rules: RuleConfig): boolean {
  const kind = labelKind(label);
  if (kind === "id") return rules.idCard;
  if (kind === "passport") return rules.passport;
  if (kind === "unsureTerm") return anyContact(rules);
  return ruleAllows(rules, category);
}

/** The values one cell holds: each line, or each of the numbers written on it. */
function cellValues(label: string, cell: string): string[] {
  const nickname = labelKind(label) === "nickname";
  return cell.split("\n").map((s) => s.trim()).filter(Boolean).flatMap((line) => {
    const parts = nickname ? [] : pieces(line);
    if (parts.length > 1 && parts.every((p) => judgeOne(label, p))) return parts;
    const out = nickname || judgeOne(label, line)
      ? []
      : parts.filter((p) => {
        const judged = judgeOne(label, p);
        return judged?.certain && replacedAnywhere(judged.category, p);
      });
    return judgeField(label, line) ? [...out, line] : out;
  });
}

/** The parts of a cell that are known values: all of it, or every piece between separators. */
function knownParts(text: string, [start, end]: Cell, known: (v: string) => boolean): Cell[] {
  if (known(text.slice(start, end))) return [[start, end]];
  const spans = [...text.slice(start, end).matchAll(/[^\s、，,；;/|（）()]+/g)].map(
    (m): Cell => [start + m.index, start + m.index + m[0].length]
  );
  if (spans.length < 2 || spans.length > 32) return [];
  const out: Cell[] = [];
  for (let i = 0; i < spans.length; ) {
    // Longest first, so a nickname with a space in it stays whole.
    let j = spans.length - 1;
    while (j >= i && !known(text.slice(spans[i][0], spans[j][1]))) j -= 1;
    if (j < i) return [];
    out.push([spans[i][0], spans[j][1]]);
    i = j + 1;
  }
  return out;
}

/** Labelled values of one table: right of the label first, then the column below it. */
export function fieldsInGrid(rows: string[][]): TableField[] {
  const out: TableField[] = [];
  const add = (label: string, cell: string) => {
    for (const value of cellValues(label, cell)) {
      const name = label.trim();
      if (!out.some((f) => f.label === name && f.value === value)) out.push({ label: name, value });
    }
  };
  let headers: Array<[number, string]> = [];
  // No values seen below `headers` yet, so the next label row belongs to the same header.
  let headersOpen = false;
  // Labels of the row above whose cell may span further rows: label column, value column, label.
  let spanning: Array<[number, number, string]> = [];
  for (const row of rows) {
    const filled = row.map((c, i) => [i, c.trim()] as [number, string]).filter(([, c]) => c);
    const taken = new Set<number>();
    const labels: Array<[number, string]> = [];
    const nextSpanning: typeof spanning = [];
    filled.forEach(([col, cell], i) => {
      if (!labelKind(cell)) return;
      labels.push([col, cell]);
      const next = filled[i + 1];
      if (!next || headers.some(([c]) => c === col) || cellValues(cell, next[1]).length === 0) return;
      add(cell, next[1]);
      taken.add(next[0]);
      // Almost any text looks like a nickname, so those need a real merged cell.
      if (labelKind(cell) !== "nickname") nextSpanning.push([col, next[0], cell]);
    });
    for (const [lc, vc, label] of spanning) {
      const value = filled.find(([c]) => c === vc);
      if (!value || taken.has(vc) || filled.some(([c]) => c >= lc && c < vc)) continue;
      if (cellValues(label, value[1]).length === 0) continue;
      add(label, value[1]);
      taken.add(vc);
      nextSpanning.push([lc, vc, label]);
    }
    spanning = nextSpanning;
    if (labels.length > 0 && taken.size === 0) {
      headers = headersOpen
        ? [...headers.filter(([hc]) => !filled.some(([c]) => c === hc)), ...labels]
        : labels;
      headersOpen = true;
      continue;
    }
    headersOpen = headersOpen && filled.length === 0;
    for (const [col, label] of headers) {
      const value = filled.find(([c]) => c === col);
      if (value && !taken.has(col)) add(label, value[1]);
    }
  }
  return out;
}

type Cell = [start: number, end: number];

function trimmed(text: string, start: number, end: number): Cell {
  const raw = text.slice(start, end);
  const s = start + raw.length - raw.trimStart().length;
  return [s, s + raw.trim().length];
}

function csvRows(text: string): Cell[][] {
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let start = 0;
  let quoted = false;
  const push = (end: number) => {
    let cell = trimmed(text, start, end);
    if (cell[1] - cell[0] >= 2 && text[cell[0]] === '"' && text[cell[1] - 1] === '"') {
      cell = trimmed(text, cell[0] + 1, cell[1] - 1);
    }
    row.push(cell);
    start = end + 1;
  };
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ",") push(i);
    else if (!quoted && text[i] === "\n") {
      push(i);
      rows.push(row);
      row = [];
    }
  }
  push(text.length);
  rows.push(row);
  return rows;
}

function delimitedRows(text: string): Cell[][] {
  let lineStart = 0;
  return text.split("\n").map((line) => {
    const delim = line.includes("\t") ? "\t" : "|";
    const row: Cell[] = [];
    let start = lineStart;
    for (const piece of line.split(delim)) {
      row.push(trimmed(text, start, start + piece.length));
      start += piece.length + 1;
    }
    if (delim === "|" && row.length > 1) {
      if (row[row.length - 1][0] === row[row.length - 1][1]) row.pop();
      if (row.length > 0 && row[0][0] === row[0][1]) row.shift();
    }
    lineStart += line.length + 1;
    return row;
  });
}

const isCsv = (name: string) => name.trim().toLowerCase().endsWith(".csv");
const rowsOf = (doc: Doc) => (isCsv(doc.name) ? csvRows(doc.content) : delimitedRows(doc.content));

/** Labelled values in plain text tables: tab-separated, Markdown or CSV. */
export function fieldsInText(doc: Doc): TableField[] {
  const out: TableField[] = [];
  let table: string[][] = [];
  const flush = () => {
    out.push(...fieldsInGrid(table));
    table = [];
  };
  for (const row of rowsOf(doc)) {
    const cells = row.map(([s, e]) => doc.content.slice(s, e));
    if (cells.length < 2) flush();
    else if (!cells.every((c) => /^[-: ]+$/.test(c))) table.push(cells);
  }
  flush();
  return out;
}

/** Codes distinctive enough to be the same thing anywhere in the text. */
function linksInline(v: string): boolean {
  const n = digits(v);
  return /^[A-Za-z0-9_.@-]+$/.test(v) && ((/[A-Za-z]/.test(v) && n > 0 && v.length >= 6) || n >= 9);
}

/** Values replaced wherever they appear: distinctive codes, and people named under a name label. */
const replacedAnywhere = (category: EntityCategory, v: string) => category === "person" || linksInline(v);

interface Doc {
  name: string;
  content: string;
  tableFields?: TableField[];
}

export interface TableRange {
  start: number;
  end: number;
  text: string;
  category: EntityCategory;
}

/** Labelled values of the whole batch, located in each document. */
export function buildTableValues(
  docs: Doc[],
  rules: RuleConfig,
  whitelist: ReadonlySet<string>,
  isOwnFake: (category: EntityCategory, value: string) => boolean,
  accountsIn: (text: string) => string[],
  phonesIn: (text: string) => string[]
) {
  const certain = new Map<string, EntityCategory>();
  const unsure = new Map<string, { category: EntityCategory; reason: string }>();
  // Phones found in the text only explain the pieces of a cell; alone, the same digits may be a contract number.
  const phones = new Set<string>();
  for (const doc of docs) {
    for (const { label, value } of doc.tableFields ?? fieldsInText(doc)) {
      const judged = judgeField(label, value);
      if (!judged || whitelist.has(value) || !fieldAllowed(label, judged.category, rules)) continue;
      if (judged.certain) {
        if (!certain.has(value)) certain.set(value, judged.category);
      } else if (!unsure.has(value)) {
        unsure.set(value, { category: judged.category, reason: `写在“${normalizeLabel(label)}”一栏` });
      }
    }
    if (rules.socialAccount) {
      for (const value of accountsIn(doc.content)) if (!certain.has(value)) certain.set(value, "account");
    }
    for (const value of phonesIn(doc.content)) if (!isOwnFake("phone", value)) phones.add(value);
  }
  for (const [value, category] of certain) if (isOwnFake(category, value)) certain.delete(value);
  const inline = [...certain.keys()].filter((v) => replacedAnywhere(certain.get(v)!, v)).sort((a, b) => b.length - a.length);

  return (doc: Doc): { redact: TableRange[]; suspects: Array<TableRange & { reason: string }> } => {
    const redact: TableRange[] = [];
    const suspects: Array<TableRange & { reason: string }> = [];
    if (certain.size === 0 && unsure.size === 0) return { redact, suspects };
    for (const cell of rowsOf(doc).flat()) {
      const whole = doc.content.slice(...cell);
      const isCertain = (v: string) => certain.has(v) || (v !== whole && phones.has(v));
      const sure = knownParts(doc.content, cell, isCertain);
      for (const [start, end] of sure) {
        const text = doc.content.slice(start, end);
        redact.push({ start, end, text, category: certain.get(text) ?? "phone" });
      }
      if (sure.length > 0) continue;
      for (const [start, end] of knownParts(doc.content, cell, (v) => isCertain(v) || unsure.has(v))) {
        const text = doc.content.slice(start, end);
        const maybe = unsure.get(text);
        if (maybe) suspects.push({ start, end, text, ...maybe });
      }
    }
    const word = (c: string | undefined) => c !== undefined && /[A-Za-z0-9]/.test(c);
    for (const text of inline) {
      for (let at = doc.content.indexOf(text); at !== -1; at = doc.content.indexOf(text, at + text.length)) {
        const end = at + text.length;
        if (!word(doc.content[at - 1]) && !word(doc.content[end])) {
          redact.push({ start: at, end, text, category: certain.get(text)! });
        }
      }
    }
    return { redact, suspects };
  };
}
