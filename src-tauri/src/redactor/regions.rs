use crate::domain::{EntityCategory, MatchSource, Span};
use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

const CN_ADMIN_REGIONS_RAW: &str = include_str!("cn_regions_data.txt");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegionRuleOptions {
    pub admin: bool,
    pub town: bool,
}

struct RegionMatchers {
    admin_ac: AhoCorasick,
    admin_patterns: Vec<&'static str>,
    autonomous_re: Regex,
    dev_zone_re: Regex,
    admin_fallback_re: Regex,
    town_re: Regex,
    cascade_generic_district_re: Regex,
}

fn matchers() -> &'static RegionMatchers {
    static M: OnceLock<RegionMatchers> = OnceLock::new();
    M.get_or_init(|| {
        let admin_patterns: Vec<&'static str> = CN_ADMIN_REGIONS_RAW
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        let admin_ac = AhoCorasickBuilder::new()
            .match_kind(MatchKind::LeftmostLongest)
            .build(&admin_patterns)
            .expect("valid China admin regions Aho-Corasick matcher");

        let re = |s: &str| Regex::new(s).expect("valid region regex");
        RegionMatchers {
            admin_ac,
            admin_patterns,
            autonomous_re: re(r"[\u{4e00}-\u{9fa5}]{2,12}(?:自治州|自治县|自治旗|特别行政区)"),
            dev_zone_re: re(
                r"[\u{4e00}-\u{9fa5}]{2,10}(?:高新技术产业开发区|经济技术开发区|高新区|经开区|示范区|保税区|自贸区|深度合作区|新片区|新区)",
            ),
            admin_fallback_re: re(r"[\u{4e00}-\u{9fa5}]{2,8}(?:市|县|盟)"),
            town_re: re(r"[\u{4e00}-\u{9fa5}]{2,8}(?:街道办事处|民族乡|民族镇|街道|镇|乡|苏木)"),
            cascade_generic_district_re: re(r"^(?:东区|西区|南区|北区|中区|城区|郊区|矿区)"),
        }
    })
}

fn is_han(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

fn prev_char(text: &str, at: usize) -> Option<char> {
    text[..at].chars().next_back()
}

fn next_char(text: &str, at: usize) -> Option<char> {
    text[at..].chars().next()
}

/// 2-char county/city names (e.g. `高县`, `成县`, `新县`, `富县`, `芒市`) can accidentally match inside
/// common prose like `提高县域经济` or `建成县级医院`. Require a clean left/right boundary.
fn valid_short_admin_boundary(text: &str, start: usize, end: usize) -> bool {
    let prev = prev_char(text, start);
    if let Some(c) = prev {
        if is_han(c)
            && !matches!(
                c,
                '省' | '市' | '州' | '盟' | '区' | '在' | '到' | '赴' | '从' | '自' | '于' | '往'
                    | '经' | '由' | '及' | '与' | '和' | '至' | '对' | '向' | '属' | '归' | '辖'
                    | '设' | '撤' | '驻' | '的' | '地'
            )
        {
            return false;
        }
    }
    let next = next_char(text, end);
    if let Some(c) = next {
        if matches!(c, '级' | '域' | '志' | '情' | '令' | '衙')
            && !matches!(prev, Some('省' | '市' | '州' | '盟'))
        {
            return false;
        }
    }
    true
}

const HARD_DELIM_CHARS: &[char] = &[
    '的', '地', '得', '之', '了', '着', '过', '在', '到', '赴', '从', '自', '于', '往', '经',
    '由', '及', '与', '和', '或', '等', '对', '向', '将', '把', '沿', '至', '为', '是', '有',
    '无', '被', '让', '给', '替', '按', '照', '据', '凭', '靠', '因', '以', '而', '且', '但',
    '却', '若', '如', '则', '便', '就', '都', '也', '还', '再', '又', '更', '最', '很', '太',
    '已', '曾', '正', '拟', '要', '需', '应', '须', '可', '能', '会',
];

const LEAD_PREFIX_CUES: &[&str] = &[
    "新设", "增设", "设立", "成立", "组建", "挂牌", "撤销", "划归", "归属", "所属", "位于",
    "设在", "地处", "下辖", "管辖", "前往", "抄送", "报送", "印发", "覆盖", "包括", "包含",
    "涉及", "涵盖", "来自", "经过", "途经", "途径", "到达", "抵达", "返回", "离开", "推动",
    "推进", "建设", "打造", "开展", "组织", "召开", "举办", "统筹", "协调", "深化", "落实",
    "支持", "鼓励", "引导", "服务", "促进", "实现", "完成", "加强", "加快", "深入", "全面",
    "持续", "重点", "着力", "围绕", "关于", "聚焦", "依托", "立足", "面向", "结合", "联合",
    "协同", "配合", "指导", "督导", "检查", "调研", "考察", "走访", "慰问", "帮扶", "对接",
    "签约", "落地", "落户", "入驻", "迁入", "迁往", "移至", "纳入", "列入", "评为", "获批",
    "获评", "授予", "命名", "更名", "改名", "改为", "升格", "升级", "合并", "拆分", "调整",
    "新增", "走进", "来到", "回到", "奔赴", "深入", "走进", "目前", "其中", "以及", "或者",
    "还有", "同时", "现将", "国家", "省级", "市级", "县级", "全国", "全省", "全市", "全县",
];

fn trim_region_lead(text: &str, raw_start: usize, body_end: usize) -> usize {
    let mut start = raw_start;

    // 1. Cut after the rightmost single-char delimiter/preposition while leaving >= 2 Han chars.
    loop {
        let body = &text[start..body_end];
        let mut best_cut: Option<usize> = None;
        for (idx, ch) in body.char_indices() {
            if HARD_DELIM_CHARS.contains(&ch) {
                let after = idx + ch.len_utf8();
                if body[after..].chars().count() >= 2 {
                    best_cut = Some(after);
                }
            }
        }
        if let Some(cut) = best_cut {
            start += cut;
        } else {
            break;
        }
    }

    // 2. Repeatedly strip multi-char verb/preposition prefixes while leaving >= 2 Han chars.
    loop {
        let body = &text[start..body_end];
        let mut stripped = false;
        for cue in LEAD_PREFIX_CUES {
            if let Some(rest) = body.strip_prefix(cue) {
                if rest.chars().count() >= 2 {
                    start += cue.len();
                    stripped = true;
                    break;
                }
            }
        }
        if !stripped {
            break;
        }
    }

    // 3. Also strip if a multi-char cue appears inside the lead (e.g. `下周前往团结` -> `团结`).
    for cue in LEAD_PREFIX_CUES {
        let body = &text[start..body_end];
        if let Some(pos) = body.rfind(cue) {
            let after = pos + cue.len();
            if body[after..].chars().count() >= 2 {
                start += after;
            }
        }
    }

    start
}

const ADMIN_SUFFIX_STOP: &[&str] = &[
    // 市
    "城市", "超市", "股市", "楼市", "车市", "集市", "夜市", "早市", "菜市", "花市", "鱼市",
    "肉市", "上市", "退市", "入市", "开市", "闭市", "休市", "救市", "托市", "崩市", "牛市",
    "熊市", "债市", "汇市", "期市", "门市", "黑市", "鬼市", "互市", "罢市", "省市", "地市",
    "县市", "市市", "全市", "本市", "该市", "我市", "各市", "外市", "邻市", "他市", "级市",
    "辖市", "单列市", "中心市", "试点市", "示范市", "明星市", "文明市", "卫生市", "园林市",
    "旅游市", "港口市", "口岸市", "边境市", "节点市", "门户市", "一线市", "二线市", "三线市",
    "智慧市", "海绵市", "花园市", "魅力市", "活力市", "名市", "大市", "小市", "强市", "新市",
    "旧市", "老市", "古市", "闹市", "街市", "坊市", "墟市", "集贸市", "农贸市", "批发市",
    // 县
    "全县", "本县", "该县", "我县", "各县", "外县", "邻县", "区县", "市县", "省县", "强县",
    "大县", "小县", "弱县", "穷县", "富县", "名县", "古县", "知县", "县县", "贫困县", "百强县",
    "示范县", "试点县", "重点县", "农业县", "工业县", "生态县", "旅游县", "山区县", "边境县",
    "脱贫县", "老区县", "困难县", "人口县", "产粮县", "牧业县", "林业县", "渔业县", "茶叶县",
    "水果县", "煤炭县", "矿业县", "资源县", "财政县", "经济县", "百佳县", "文明县", "卫生县",
    "园林县", "新县", "旧县", "老县",
    // 盟
    "联盟", "加盟", "同盟", "结盟", "山盟", "海盟", "血盟", "暗盟", "反盟", "联盟", "会盟",
    "誓盟", "订盟", "背盟", "寒盟", "鸥盟", "鸳盟", "前盟", "旧盟", "新盟", "主盟", "全盟",
    "本盟", "各盟",
];

const DEV_ZONE_GENERIC_PREFIXES: &[&str] = &[
    "国家级", "省市级", "地市级", "区县级", "国家", "省级", "市级", "县级", "重点", "核心", "综合", "现代", "产业", "工业", "农业",
    "科技", "经济", "生态", "旅游", "文化", "城市", "城乡", "功能", "特色", "先行", "改革",
    "创新", "试点", "建设", "发展", "规划", "统筹", "打造", "推动", "各类", "各大", "多个",
    "部分", "新建", "新增", "原有", "现有", "国际", "全球", "全国", "全省", "全市", "全县",
    "绿色", "数字", "智能", "智慧", "低碳", "循环", "外贸", "跨境", "自由", "贸易", "开放",
    "合作", "试验", "示范", "高新", "开发", "中心", "东部", "西部", "南部", "北部", "中部",
];

const TOWN_SUFFIX_STOP: &[&str] = &[
    // 镇
    "乡镇", "城镇", "村镇", "古镇", "名镇", "重镇", "小镇", "市镇", "集镇", "墟镇", "圩镇",
    "本镇", "全镇", "各镇", "邻镇", "外镇", "边镇", "山镇", "水镇", "渔镇", "茶镇", "酒镇",
    "药镇", "瓷镇", "陶镇", "丝镇", "棉镇", "商镇", "军镇", "藩镇", "方镇", "坐镇", "镇镇",
    "特色镇", "中心镇", "重点镇", "示范镇", "卫星镇", "工业镇", "旅游镇", "文化镇", "历史镇",
    "风情镇", "康养镇", "温泉镇", "港口镇", "口岸镇", "边境镇", "农业镇", "生态镇", "文明镇",
    "卫生镇", "园林镇", "经济镇", "强镇", "大镇", "名镇", "老镇", "新镇", "旧镇", "首镇",
    // 乡
    "故乡", "家乡", "老乡", "他乡", "异乡", "城乡", "下乡", "回乡", "返乡", "进乡", "出乡",
    "离乡", "水乡", "梦乡", "之乡", "本乡", "全乡", "各乡", "邻乡", "外乡", "同乡", "偏乡",
    "远乡", "穷乡", "僻乡", "山乡", "农乡", "侨乡", "边乡", "渔乡", "茶乡", "果乡", "花乡",
    "酒乡", "药乡", "书乡", "画乡", "诗乡", "词乡", "歌乡", "舞乡", "礼乡", "义乡", "醉乡",
    "睡乡", "仙乡", "温柔乡", "鱼米乡", "帝乡", "梓乡", "贵乡", "原乡", "新乡", "旧乡", "古乡",
    "重点乡", "示范乡", "特色乡", "生态乡", "旅游乡", "文化乡", "农业乡", "边境乡", "山区乡",
    // 街道
    "主街道", "老街道", "新街道", "旧街道", "小街道", "大街道", "宽街道", "窄街道", "长街道",
    "短街道", "步行街道", "商业街道", "繁华街道", "热闹街道", "背街街道", "历史街道",
    "特色街道", "城市街道", "农村街道", "乡村街道", "社区街道", "沿街街道", "临街街道",
    "中心街道", "重点街道", "示范街道", "文明街道", "卫生街道", "整洁街道", "美丽街道",
    "两侧街道", "周边街道", "附近街道", "主要街道", "背街小街道",
];

fn overlaps_any(range: (usize, usize), claimed: &[(usize, usize)]) -> bool {
    claimed
        .iter()
        .any(|&(s, e)| !(range.1 <= s || range.0 >= e))
}

fn find_whitelist_ranges(text: &str, whitelist: &HashSet<String>) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    for term in whitelist {
        let t = term.trim();
        if t.is_empty() {
            continue;
        }
        for (start, _) in text.match_indices(t) {
            ranges.push((start, start + t.len()));
        }
    }
    ranges
}

fn inside_whitelist(start: usize, end: usize, wl_ranges: &[(usize, usize)]) -> bool {
    wl_ranges
        .iter()
        .any(|&(ws, we)| ws <= start && end <= we)
}

fn strip_suffix_from<'a>(val: &'a str, suffixes: &[&'static str]) -> Option<(&'a str, &'static str)> {
    for &suf in suffixes {
        if let Some(stem) = val.strip_suffix(suf) {
            return Some((stem, suf));
        }
    }
    None
}

fn clamp_start_after_claimed(start: usize, end: usize, claimed: &[(usize, usize)]) -> usize {
    let mut cur = start;
    for &(cs, ce) in claimed {
        if cs < end && ce > cur && ce < end {
            cur = ce;
        }
    }
    cur
}

pub fn find_region_spans(
    text: &str,
    options: RegionRuleOptions,
    whitelist: &HashSet<String>,
) -> Vec<Span> {
    if !options.admin && !options.town {
        return Vec::new();
    }

    let m = matchers();
    let wl_ranges = find_whitelist_ranges(text, whitelist);
    let mut spans: Vec<Span> = Vec::new();
    let mut claimed: Vec<(usize, usize)> = Vec::new();

    // Layer 1: Authoritative China county-level-and-above administrative division table.
    if options.admin {
        for mat in m.admin_ac.find_iter(text) {
            let start = mat.start();
            let end = mat.end();
            let val = m.admin_patterns[mat.pattern().as_usize()];
            if val.chars().count() <= 2 && !valid_short_admin_boundary(text, start, end) {
                continue;
            }
            if whitelist.contains(val) || inside_whitelist(start, end, &wl_ranges) {
                claimed.push((start, end));
                continue;
            }
            claimed.push((start, end));
            spans.push(Span {
                start,
                end,
                text: val.to_string(),
                category: EntityCategory::Region,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });

            // Cascade generic district right after a city (e.g., `攀枝花市东区`, `阳泉市城区`).
            if val.ends_with('市') {
                if let Some(dm) = m.cascade_generic_district_re.find(&text[end..]) {
                    let ds = end + dm.start();
                    let de = end + dm.end();
                    let dval = &text[ds..de];
                    if !whitelist.contains(dval) && !inside_whitelist(ds, de, &wl_ranges) {
                        claimed.push((ds, de));
                        spans.push(Span {
                            start: ds,
                            end: de,
                            text: dval.to_string(),
                            category: EntityCategory::Region,
                            custom_code: None,
                            source: MatchSource::Regex,
                            confidence: None,
                        });
                    }
                }
            }
        }

        // Layer 2a-1: Ethnic autonomous & special admin suffixes (newly created/renamed).
        for mat in m.autonomous_re.find_iter(text) {
            let mut start = clamp_start_after_claimed(mat.start(), mat.end(), &claimed);
            let end = mat.end();
            if start >= end || overlaps_any((start, end), &claimed) {
                continue;
            }
            let Some((raw_stem, suf)) =
                strip_suffix_from(&text[start..end], &["特别行政区", "自治州", "自治县", "自治旗"])
            else {
                continue;
            };
            let body_end = start + raw_stem.len();
            start = trim_region_lead(text, start, body_end);
            let val = &text[start..end];
            let stem_chars = text[start..body_end].chars().count();
            if !(2..=8).contains(&stem_chars) || overlaps_any((start, end), &claimed) {
                continue;
            }
            if whitelist.contains(val) || inside_whitelist(start, end, &wl_ranges) {
                continue;
            }
            let _ = suf;
            claimed.push((start, end));
            spans.push(Span {
                start,
                end,
                text: val.to_string(),
                category: EntityCategory::Region,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }

        // Layer 2a-2: New areas & development zones (newly established zones/new areas).
        for mat in m.dev_zone_re.find_iter(text) {
            let mut start = clamp_start_after_claimed(mat.start(), mat.end(), &claimed);
            let end = mat.end();
            if start >= end || overlaps_any((start, end), &claimed) {
                continue;
            }
            let Some((raw_stem, _suf)) = strip_suffix_from(
                &text[start..end],
                &[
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
                ],
            ) else {
                continue;
            };
            let body_end = start + raw_stem.len();
            start = trim_region_lead(text, start, body_end);
            let stem = &text[start..body_end];
            let stem_chars = stem.chars().count();
            let val = &text[start..end];
            if !(2..=6).contains(&stem_chars)
                || DEV_ZONE_GENERIC_PREFIXES.iter().any(|p| stem == *p || stem.ends_with(p))
                || overlaps_any((start, end), &claimed)
            {
                continue;
            }
            if whitelist.contains(val) || inside_whitelist(start, end, &wl_ranges) {
                continue;
            }
            claimed.push((start, end));
            spans.push(Span {
                start,
                end,
                text: val.to_string(),
                category: EntityCategory::Region,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }

        // Layer 2a-3: Newly upgraded/created cities, counties, leagues (e.g. future 撤县设市).
        for mat in m.admin_fallback_re.find_iter(text) {
            let mut start = clamp_start_after_claimed(mat.start(), mat.end(), &claimed);
            let end = mat.end();
            if start >= end || overlaps_any((start, end), &claimed) {
                continue;
            }
            let Some((raw_stem, suf)) = strip_suffix_from(&text[start..end], &["市", "县", "盟"])
            else {
                continue;
            };

            // Right-boundary guards prevent matching inside `金融市场`, `公司市值`, `战略盟友`, etc.
            let next = next_char(text, end);
            if suf == "市"
                && matches!(
                    next,
                    Some('场' | '值' | '价' | '盈' | '占' | '面' | '井' | '侩' | '俗' | '舶')
                )
            {
                continue;
            }
            if suf == "县"
                && matches!(next, Some('级' | '域' | '城' | '志' | '情' | '令' | '衙'))
            {
                continue;
            }
            if suf == "盟"
                && matches!(next, Some('友' | '军' | '约' | '主' | '誓' | '国' | '员' | '会'))
            {
                continue;
            }

            let body_end = start + raw_stem.len();
            start = trim_region_lead(text, start, body_end);
            let stem_chars = text[start..body_end].chars().count();
            let val = &text[start..end];
            if !(2..=4).contains(&stem_chars)
                || ADMIN_SUFFIX_STOP.iter().any(|stop| val.ends_with(stop))
                || overlaps_any((start, end), &claimed)
            {
                continue;
            }
            if whitelist.contains(val) || inside_whitelist(start, end, &wl_ranges) {
                continue;
            }
            claimed.push((start, end));
            spans.push(Span {
                start,
                end,
                text: val.to_string(),
                category: EntityCategory::Region,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }

    // Layer 2b: Town / township / ethnic township / subdistrict / sumu regex.
    if options.town {
        for mat in m.town_re.find_iter(text) {
            let mut start = clamp_start_after_claimed(mat.start(), mat.end(), &claimed);
            let end = mat.end();
            if start >= end || overlaps_any((start, end), &claimed) {
                continue;
            }
            let Some((raw_stem, suf)) = strip_suffix_from(
                &text[start..end],
                &["街道办事处", "民族乡", "民族镇", "街道", "镇", "乡", "苏木"],
            ) else {
                continue;
            };

            let next = next_char(text, end);
            if suf == "乡"
                && matches!(
                    next,
                    Some(
                        '村' | '亲' | '愁' | '音' | '土' | '间' | '野' | '绅' | '试' | '勇' | '愿'
                            | '党' | '情' | '俗' | '邻' | '里' | '贤' | '约' | '风'
                    )
                )
            {
                continue;
            }
            if suf == "镇"
                && matches!(
                    next,
                    Some(
                        '定' | '静' | '压' | '痛' | '守' | '魂' | '宅' | '纸' | '尺' | '海' | '国'
                            | '邪' | '煞' | '惊' | '咳' | '吐' | '痉' | '流'
                    )
                )
            {
                continue;
            }

            let body_end = start + raw_stem.len();
            start = trim_region_lead(text, start, body_end);
            let stem_chars = text[start..body_end].chars().count();
            let val = &text[start..end];
            let valid_len = if suf == "民族乡" || suf == "民族镇" {
                (2..=6).contains(&stem_chars)
            } else {
                (2..=4).contains(&stem_chars)
            };
            if !valid_len
                || TOWN_SUFFIX_STOP.iter().any(|stop| val.ends_with(stop))
                || overlaps_any((start, end), &claimed)
            {
                continue;
            }
            if whitelist.contains(val) || inside_whitelist(start, end, &wl_ranges) {
                continue;
            }
            claimed.push((start, end));
            spans.push(Span {
                start,
                end,
                text: val.to_string(),
                category: EntityCategory::Region,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }

    spans.sort_by_key(|s| s.start);
    spans
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hits(text: &str, admin: bool, town: bool) -> Vec<String> {
        find_region_spans(text, RegionRuleOptions { admin, town }, &HashSet::new())
            .into_iter()
            .map(|s| s.text)
            .collect()
    }

    #[test]
    fn matches_all_eight_items_from_feedback_24() {
        let doc = "攀枝花市\n楚雄彝族自治州\n楚雄市\n禄丰市\n南华县\n栋川镇\n团结乡\n彝海街道";
        assert_eq!(
            hits(doc, true, true),
            vec![
                "攀枝花市",
                "楚雄彝族自治州",
                "楚雄市",
                "禄丰市",
                "南华县",
                "栋川镇",
                "团结乡",
                "彝海街道",
            ]
        );
    }

    #[test]
    fn supports_independent_admin_and_town_switches() {
        let doc = "攀枝花市、楚雄彝族自治州、南华县、栋川镇、团结乡、彝海街道";
        assert_eq!(
            hits(doc, true, false),
            vec!["攀枝花市", "楚雄彝族自治州", "南华县"]
        );
        assert_eq!(hits(doc, false, true), vec!["栋川镇", "团结乡", "彝海街道"]);
        assert!(hits(doc, false, false).is_empty());
    }

    #[test]
    fn matches_new_changes_and_trims_leading_verbs() {
        let doc = "调研组赴雄安新区、新设云岭市、天府新区高新技术产业开发区考察，前往楚雄彝族自治州南华县栋川镇、白族民族乡、东川街道办事处和乌拉特前旗苏木调研。";
        let found = hits(doc, true, true);
        assert!(found.contains(&"雄安新区".to_string()), "got {found:?}");
        assert!(found.contains(&"云岭市".to_string()), "got {found:?}");
        assert!(found.contains(&"天府新区".to_string()), "got {found:?}");
        assert!(found.contains(&"楚雄彝族自治州".to_string()), "got {found:?}");
        assert!(found.contains(&"南华县".to_string()), "got {found:?}");
        assert!(found.contains(&"栋川镇".to_string()), "got {found:?}");
        assert!(found.contains(&"白族民族乡".to_string()), "got {found:?}");
        assert!(found.contains(&"东川街道办事处".to_string()), "got {found:?}");
        assert!(found.contains(&"乌拉特前旗".to_string()), "got {found:?}");
        // Ensure no leading preposition/verb leaked into matched spans
        assert!(!found.iter().any(|s| s.starts_with('赴') || s.starts_with("新设") || s.starts_with("前往")));
    }

    #[test]
    fn avoids_common_chinese_false_positives() {
        let prose = concat!(
            "会议围绕全市经济形势和金融市场变化展开，分析公司市值、市盈率与股市楼市走势。",
            "严查大型超市、农贸集市、春节夜市及评论区、工作区、缓冲区、核心区的违规现象。",
            "推进乡村振兴战略，留住故乡和家乡记忆，加强乡镇与城镇建设，保持镇定并建立战略联盟。",
            "提高县域经济质量，建成县级医院，更新县城基础设施，支持国家级高新区和省级开发区发展。"
        );
        let found = hits(prose, true, true);
        assert!(found.is_empty(), "expected zero false positives, got {found:?}");
    }

    #[test]
    fn respects_whitelist_including_enclosing_org_names() {
        let mut wl = HashSet::new();
        wl.insert("北京市人民政府".to_string());
        wl.insert("楚雄市".to_string());
        let doc = "北京市人民政府与楚雄市、南华县联合发文。";
        let found: Vec<String> = find_region_spans(
            doc,
            RegionRuleOptions {
                admin: true,
                town: true,
            },
            &wl,
        )
        .into_iter()
        .map(|s| s.text)
        .collect();
        assert_eq!(found, vec!["南华县"]);
    }

    #[test]
    fn handles_cascade_generic_districts_only_after_city() {
        assert_eq!(
            hits("攀枝花市东区与阳泉市城区，不包含普通城区和东区机房。", true, true),
            vec!["攀枝花市", "东区", "阳泉市", "城区"]
        );
    }

    #[test]
    fn handles_short_two_char_counties_cleanly() {
        assert_eq!(
            hits("四川省宜宾市高县、珙县，以及位于芒市和沛县的项目。", true, true),
            vec!["四川省", "宜宾市", "高县", "珙县", "芒市", "沛县"]
        );
    }
}
