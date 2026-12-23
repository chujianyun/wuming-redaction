//! Optional type-suffix preservation for standard placeholder mode (Feedback #62).
//!
//! Uses Strategy 1B: `MappingEntry.orig` always keeps the full original entity, while the emitted
//! placeholder token appends the generic type suffix (`〔企01〕公司`, `〔年01〕年`, `〔文01〕号`).
//! Strictly mirrored in `src/utils/entitySuffix.ts`.

use crate::domain::EntityCategory;

const KEPT_ORG_SUFFIXES: &[&str] = &[
    // Strictly sorted by character length descending (longest-first).
    // 12 chars
    "妇幼保健计划生育服务中心",
    // 11 chars
    "人民代表大会常务委员会",
    "国有资产监督管理委员会",
    // 10 chars
    "人力资源和社会保障局",
    // 9 chars
    "地方金融监督管理局",
    "民族宗教事务委员会",
    // 8 chars
    "社区卫生服务中心",
    "疾病预防控制中心",
    "公共资源交易中心",
    "发展和改革委员会",
    "自然资源和规划局",
    "住房和城乡建设局",
    // 7 chars
    "社区卫生服务站",
    "中西医结合医院",
    "人民政府办公室",
    "卫生健康委员会",
    "纪律检查委员会",
    "综合行政执法局",
    "市场监督管理局",
    "退役军人事务局",
    "政务服务管理局",
    "机关事务管理局",
    "工业和信息化厅",
    "工业和信息化局",
    // 6 chars
    "党群服务中心",
    "政务服务中心",
    "文化和旅游厅",
    "文化和旅游局",
    "林业和草原局",
    "发展和改革局",
    "指挥部办公室",
    "高级人民法院",
    "中级人民法院",
    // 5 chars
    "村民委员会",
    "居民委员会",
    "妇幼保健院",
    "精神病医院",
    "传染病医院",
    "乡镇卫生院",
    "中心卫生院",
    "医院东院区",
    "医院西院区",
    "医院南院区",
    "医院北院区",
    "医院新院区",
    "医院老院区",
    "农业农村局",
    "生态环境局",
    "应急管理局",
    "交通运输局",
    "科学技术局",
    "自然资源局",
    "卫生健康局",
    "医疗保障局",
    "市场监管局",
    "行政审批局",
    "教育体育局",
    "人大常委会",
    "监察委员会",
    "管理委员会",
    "人民检察院",
    "街道办事处",
    "融媒体中心",
    "党政办公室",
    // 4 chars
    "服务中心",
    "口腔诊所",
    "中医诊所",
    "中医医院",
    "人民医院",
    "中心医院",
    "附属医院",
    "儿童医院",
    "肿瘤医院",
    "口腔医院",
    "眼科医院",
    "骨科医院",
    "康复医院",
    "专科医院",
    "综合医院",
    "疾控中心",
    "人民政府",
    "人民法院",
    "纪委监委",
    // 3 chars
    "村委会",
    "居委会",
    "中医院",
    "卫生院",
    "保健院",
    "门诊部",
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
    "检察院",
    "东院区",
    "西院区",
    "南院区",
    "北院区",
    "新院区",
    "老院区",
    // 2 chars
    "医院",
    "诊所",
    "分院",
    "报社",
    "公司",
    "集团",
    "银行",
    "大学",
    "学院",
    "学校",
    "法院",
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
    // 1 char
    "局",
    "厅",
    "委",
    "站",
    "社",
    "所",
];

const KEPT_REGION_SUFFIXES: &[&str] = &[
    // Longest-first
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

const KEPT_ADDRESS_SUFFIXES: &[&str] = &[
    // Longest-first semantic residential / building type suffixes.
    // Deliberately excludes bare "号"/"室"/"栋"/"单元" so street numbers & apartment digits stay fully hidden.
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

const KEPT_PERSON_TITLES: &[&str] = &[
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

fn is_han(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

/// Returns the generic type suffix to keep after a standard placeholder token, or `None` if the
/// whole entity should stay redacted. Never retains sensitive identifiers or bare person names.
pub fn extract_kept_entity_suffix(orig: &str, category: EntityCategory) -> Option<&'static str> {
    let trimmed = orig.trim();
    if trimmed.is_empty() {
        return None;
    }

    match category {
        EntityCategory::Org => {
            for &suf in KEPT_ORG_SUFFIXES {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        return Some(suf);
                    }
                }
            }
            None
        }
        EntityCategory::Date => {
            // Only keep Chinese trailing date unit (`2026年` -> `年`, `2026年3月` -> `月`,
            // `2026年12月14日` -> `日`, `3月15号` -> `号`). Pure numeric/English dates return None.
            for &suf in &["年", "月", "日", "号"] {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        return Some(suf);
                    }
                }
            }
            None
        }
        EntityCategory::DocNo => {
            if let Some(stem) = trimmed.strip_suffix("号") {
                if stem.chars().count() >= 3 {
                    return Some("号");
                }
            }
            None
        }
        EntityCategory::Region => {
            for &suf in KEPT_REGION_SUFFIXES {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        return Some(suf);
                    }
                }
            }
            None
        }
        EntityCategory::Address => {
            for &suf in KEPT_ADDRESS_SUFFIXES {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        return Some(suf);
                    }
                }
            }
            None
        }
        EntityCategory::Person => {
            // Only keep generic title/honorific when present (`陈经理` -> `经理`, `张局长` -> `局长`).
            // Bare person names (`王志强`) never retain any character.
            for &suf in KEPT_PERSON_TITLES {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 1 && stem.chars().all(is_han) {
                        return Some(suf);
                    }
                }
            }
            None
        }
        _ => None,
    }
}

/// Splits a standard placeholder token with an optional appended suffix, e.g.
/// `"〔企01〕公司"` -> `Some(("〔企01〕", "公司"))`,
/// `"【年01】年"` -> `Some(("【年01】", "年"))`,
/// `"〔企01〕"` -> `None`.
pub fn split_suffixed_placeholder(token: &str) -> Option<(&str, &str)> {
    let trimmed = token.trim();
    let close_char = if trimmed.starts_with('〔') {
        '〕'
    } else if trimmed.starts_with('【') {
        '】'
    } else {
        return None;
    };
    let close_byte = trimmed.find(close_char)?;
    let core_end = close_byte + close_char.len_utf8();
    let core = &trimmed[..core_end];
    let suffix = &trimmed[core_end..];
    if suffix.is_empty() {
        return None;
    }
    if !crate::restore::is_standard_placeholder_token(core) {
        return None;
    }
    Some((core, suffix))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_allowed_suffixes_and_protects_bare_names_and_secrets() {
        assert_eq!(
            extract_kept_entity_suffix("华东能源集团有限公司", EntityCategory::Org),
            Some("公司")
        );
        assert_eq!(
            extract_kept_entity_suffix("永定镇卫生院", EntityCategory::Org),
            Some("卫生院")
        );
        assert_eq!(
            extract_kept_entity_suffix("楚雄州人民医院", EntityCategory::Org),
            Some("人民医院")
        );
        assert_eq!(
            extract_kept_entity_suffix("楚雄州中医医院", EntityCategory::Org),
            Some("中医医院")
        );
        assert_eq!(
            extract_kept_entity_suffix("楚雄州精神病医院", EntityCategory::Org),
            Some("精神病医院")
        );
        assert_eq!(
            extract_kept_entity_suffix("永定镇人民政府办公室", EntityCategory::Org),
            Some("人民政府办公室")
        );
        assert_eq!(
            extract_kept_entity_suffix("大把关村委会", EntityCategory::Org),
            Some("村委会")
        );
        assert_eq!(
            extract_kept_entity_suffix("维的乡财政所", EntityCategory::Org),
            Some("财政所")
        );
        assert_eq!(
            extract_kept_entity_suffix("2026年", EntityCategory::Date),
            Some("年")
        );
        assert_eq!(
            extract_kept_entity_suffix("2026年3月", EntityCategory::Date),
            Some("月")
        );
        assert_eq!(
            extract_kept_entity_suffix("2026年12月14日", EntityCategory::Date),
            Some("日")
        );
        assert_eq!(
            extract_kept_entity_suffix("2026-12-14", EntityCategory::Date),
            None
        );
        assert_eq!(
            extract_kept_entity_suffix("楚办字〔2019〕28号", EntityCategory::DocNo),
            Some("号")
        );
        assert_eq!(
            extract_kept_entity_suffix("彝海街道小河口社区", EntityCategory::Region),
            Some("社区")
        );
        assert_eq!(
            extract_kept_entity_suffix("大洋市彝海街道团山路198号龙和小区", EntityCategory::Address),
            Some("小区")
        );
        assert_eq!(
            extract_kept_entity_suffix("龙和小区", EntityCategory::Address),
            Some("小区")
        );
        assert_eq!(
            extract_kept_entity_suffix("翠湖花园", EntityCategory::Address),
            Some("花园")
        );
        assert_eq!(
            extract_kept_entity_suffix("星光大厦", EntityCategory::Address),
            Some("大厦")
        );
        assert_eq!(
            extract_kept_entity_suffix("文三路388号", EntityCategory::Address),
            None
        );
        assert_eq!(
            extract_kept_entity_suffix("翠湖花园3栋2单元501室", EntityCategory::Address),
            None
        );
        assert_eq!(
            extract_kept_entity_suffix("陈经理", EntityCategory::Person),
            Some("经理")
        );
        assert_eq!(
            extract_kept_entity_suffix("王志强", EntityCategory::Person),
            None
        );
        assert_eq!(
            extract_kept_entity_suffix("13800138000", EntityCategory::Phone),
            None
        );
        assert_eq!(
            extract_kept_entity_suffix("https://example.com", EntityCategory::Url),
            None
        );
    }

    #[test]
    fn splits_suffixed_placeholder_tokens() {
        assert_eq!(
            split_suffixed_placeholder("〔企01〕公司"),
            Some(("〔企01〕", "公司"))
        );
        assert_eq!(
            split_suffixed_placeholder("【文02】号"),
            Some(("【文02】", "号"))
        );
        assert_eq!(
            split_suffixed_placeholder("〔企01a〕医院"),
            Some(("〔企01a〕", "医院"))
        );
        assert_eq!(split_suffixed_placeholder("〔企01〕"), None);
        assert_eq!(split_suffixed_placeholder("明远智联科技"), None);
    }
}
