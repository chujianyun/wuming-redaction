//! Optional type-suffix preservation for standard placeholder mode (Feedback #62).
//!
//! Uses Strategy 1B: `MappingEntry.orig` always keeps the full original entity, while the emitted
//! placeholder token appends the generic type suffix (`〔企01〕公司`, `〔年01〕年`, `〔文01〕号`).
//! Strictly mirrored in `src/utils/entitySuffix.ts`.

use crate::domain::EntityCategory;

const KEPT_ORG_SUFFIXES: &[&str] = &[
    // 18 chars
    "非公有制经济组织和社会组织工作委员会",
    // 14 chars
    "精神文明建设指导委员会办公室",
    "网络安全和信息化委员会办公室",
    // 13 chars
    "党的建设工作领导小组办公室",
    // 12 chars
    "妇幼保健计划生育服务中心",
    "全面依法治省委员会办公室",
    "全面依法治市委员会办公室",
    "全面依法治州委员会办公室",
    "全面依法治县委员会办公室",
    "全面依法治区委员会办公室",
    "军民融合发展委员会办公室",
    "全面深化改革委员会办公室",
    // 11 chars
    "人民代表大会常务委员会",
    "国有资产监督管理委员会",
    "农村工作领导小组办公室",
    "人才工作领导小组办公室",
    "巡察工作领导小组办公室",
    "巡视工作领导小组办公室",
    "教育工作领导小组秘书组",
    // 10 chars
    "人力资源和社会保障局",
    "机构编制委员会办公室",
    "国家安全委员会办公室",
    "外事工作委员会办公室",
    // 9 chars
    "地方金融监督管理局",
    "民族宗教事务委员会",
    "精神文明建设办公室",
    "省直机关工作委员会",
    "市直机关工作委员会",
    "州直机关工作委员会",
    "县直机关工作委员会",
    "区直机关工作委员会",
    "直属机关工作委员会",
    "巡视工作联络办公室",
    // 8 chars
    "社区卫生服务中心",
    "疾病预防控制中心",
    "公共资源交易中心",
    "发展和改革委员会",
    "自然资源和规划局",
    "住房和城乡建设局",
    "党史和文献研究室",
    "党史地方志研究室",
    "金融委员会办公室",
    "科技委员会办公室",
    "直机关工作委员会",
    "互联网信息办公室",
    "财经委员会办公室",
    "审计委员会办公室",
    // 7 chars
    "医疗美容门诊部",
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
    "督查专员办公室",
    "台湾工作办公室",
    "金融工作委员会",
    "教育工作委员会",
    "机关工作委员会",
    "统一战线工作部",
    // 6 chars
    "股份有限公司",
    "有限责任公司",
    "会计师事务所",
    "税务师事务所",
    "健康体检中心",
    "党群服务中心",
    "政务服务中心",
    "文化和旅游厅",
    "文化和旅游局",
    "林业和草原局",
    "发展和改革局",
    "指挥部办公室",
    "高级人民法院",
    "中级人民法院",
    "省直机关工委",
    "市直机关工委",
    "州直机关工委",
    "县直机关工委",
    "区直机关工委",
    "直属机关工委",
    "人民代表大会",
    // 5 chars
    "中心支公司",
    "律师事务所",
    "广播电视台",
    "村民委员会",
    "居民委员会",
    "妇幼保健院",
    "精神病医院",
    "传染病医院",
    "皮肤病医院",
    "肾脏病医院",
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
    "党史研究室",
    "依法治省办",
    "依法治市办",
    "依法治州办",
    "依法治县办",
    "依法治区办",
    "军民融合办",
    "文史研究馆",
    "直机关工委",
    "政协委员会",
    "政法委员会",
    "政策研究室",
    "社会工作部",
    "外事办公室",
    "新闻办公室",
    "侨务办公室",
    "金融办公室",
    // 4 chars
    "中心支行",
    "连锁药房",
    "体检中心",
    "医疗中心",
    "中心血站",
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
    "胸科医院",
    "妇产医院",
    "康复医院",
    "专科医院",
    "综合医院",
    "疾控中心",
    "人民政府",
    "人民法院",
    "纪委监委",
    "金融工委",
    "教育工委",
    "卫健工委",
    "两新工委",
    "机关工委",
    "行政公署",
    // 3 chars
    "分公司",
    "支公司",
    "营业部",
    "公证处",
    "大药房",
    "日报社",
    "晚报社",
    "晨报社",
    "早报社",
    "商报社",
    "时报社",
    "杂志社",
    "通讯社",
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
    "文明办",
    "改革办",
    "人才办",
    "督查室",
    "研究室",
    "秘书处",
    "秘书组",
    "组织部",
    "宣传部",
    "接待处",
    "参事室",
    "管委会",
    "办事处",
    "统战部",
    "政法委",
    "政研室",
    "网信办",
    "编委办",
    "巡察办",
    "巡视办",
    "深改办",
    "国安办",
    "财经办",
    "外事办",
    "审计办",
    "党政办",
    "党建办",
    "金融办",
    "科技办",
    "人防办",
    "国动办",
    "扶贫办",
    // 2 chars
    "分行",
    "支行",
    "药房",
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
    "台办",
    "外办",
    "农办",
    "编办",
    "侨办",
    // 1 chars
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

/// Matches generic specialty hospital suffixes like `*病医院` (e.g. `肾脏病医院`, `肝病医院`,
/// `心血管病医院`) or `*科医院` (e.g. `眼科医院`, `脑科医院`) while leaving at least 2 Han chars
/// for the institution's proper name.
fn extract_specialty_hospital_suffix(trimmed: &str) -> Option<&str> {
    let before_hosp = trimmed.strip_suffix("医院")?;
    let chars: Vec<(usize, char)> = before_hosp.char_indices().collect();
    let len = chars.len();
    if let Some(&(last_idx, last_ch)) = chars.last() {
        if last_ch == '病' {
            // 1..=3 Han chars before `病` (e.g. `肝病`, `肾脏病`, `心血管病`), leaving >= 2 chars stem.
            for mod_len in (1..=3).rev() {
                if len >= 2 + mod_len + 1 {
                    let start_pos = len - 1 - mod_len;
                    let start_byte = chars[start_pos].0;
                    let modifier = &trimmed[start_byte..last_idx];
                    if modifier.chars().all(is_han) {
                        return Some(&trimmed[start_byte..]);
                    }
                }
            }
        } else if last_ch == '科' {
            // 1..=2 Han chars before `科` (e.g. `眼科`, `脑科`, `妇产科`), leaving >= 2 chars stem.
            for mod_len in (1..=2).rev() {
                if len >= 2 + mod_len + 1 {
                    let start_pos = len - 1 - mod_len;
                    let start_byte = chars[start_pos].0;
                    let modifier = &trimmed[start_byte..last_idx];
                    if modifier.chars().all(is_han) {
                        return Some(&trimmed[start_byte..]);
                    }
                }
            }
        }
    }
    None
}

/// Returns the generic type suffix to keep after a standard placeholder token, or `None` if the
/// whole entity should stay redacted. Never retains sensitive identifiers or bare person names.
pub fn extract_kept_entity_suffix<'a>(orig: &'a str, category: EntityCategory) -> Option<&'a str> {
    let trimmed = orig.trim();
    if trimmed.is_empty() {
        return None;
    }

    match category {
        EntityCategory::Org => {
            for &suf in KEPT_ORG_SUFFIXES {
                if let Some(stem) = trimmed.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        if suf == "医院" {
                            if let Some(spec) = extract_specialty_hospital_suffix(trimmed) {
                                return Some(spec);
                            }
                        }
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
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会办公室", EntityCategory::Org),
            Some("办公室")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会组织部", EntityCategory::Org),
            Some("组织部")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会宣传部", EntityCategory::Org),
            Some("宣传部")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会统一战线工作部", EntityCategory::Org),
            Some("统一战线工作部")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会政法委员会", EntityCategory::Org),
            Some("政法委员会")
        );
        assert_eq!(
            extract_kept_entity_suffix("中国共产党楚雄彝族自治州委员会政策研究室", EntityCategory::Org),
            Some("政策研究室")
        );
        assert_eq!(
            extract_kept_entity_suffix("中共楚雄州委网信办", EntityCategory::Org),
            Some("网信办")
        );
        assert_eq!(
            extract_kept_entity_suffix("中共楚雄州委编办", EntityCategory::Org),
            Some("编办")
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
