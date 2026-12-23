// 1:1 TypeScript mirror of `src-tauri/src/redactor/suffix.rs`.
// Optional type-suffix preservation for standard placeholder mode (Feedback #62).

import type { EntityCategory } from "../types";

const KEPT_ORG_SUFFIXES: readonly string[] = [
  "社区卫生服务中心",
  "社区卫生服务站",
  "党群服务中心",
  "村民委员会",
  "居民委员会",
  "妇幼保健院",
  "服务中心",
  "村委会",
  "居委会",
  "卫生院",
  "保健院",
  "口腔诊所",
  "中医诊所",
  "门诊部",
  "医院",
  "诊所",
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
  "报社",
  "东院区",
  "西院区",
  "南院区",
  "北院区",
  "新院区",
  "老院区",
  "分院",
  "公司",
  "集团",
  "银行",
  "大学",
  "学院",
  "学校",
  "法院",
  "检察院",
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

export function extractKeptEntitySuffix(orig: string, category: EntityCategory): string | null {
  const trimmed = orig.trim();
  if (!trimmed) return null;

  switch (category) {
    case "org": {
      for (const suf of KEPT_ORG_SUFFIXES) {
        if (trimmed.endsWith(suf) && trimmed.length - suf.length >= 2) {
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

const SUFFIXED_PLACEHOLDER_RE = /^([〔【][\u4e00-\u9fa5]\d{1,4}[a-zA-Z]{0,2}[〕】])(.+)$/;

export function splitSuffixedPlaceholder(token: string): [string, string] | null {
  const m = SUFFIXED_PLACEHOLDER_RE.exec(token.trim());
  if (!m) return null;
  const core = m[1];
  const samePair =
    (core.startsWith("〔") && core.endsWith("〕")) ||
    (core.startsWith("【") && core.endsWith("】"));
  if (!samePair) return null;
  return [core, m[2]];
}
