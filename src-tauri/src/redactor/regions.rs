use crate::domain::{EntityCategory, MatchSource, Span};
use crate::redactor::place_guard::{judge_place, PlaceName};
use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

const CN_ADMIN_REGIONS_RAW: &str = include_str!("cn_regions_data.txt");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegionRuleOptions {
    pub admin: bool,
    pub town: bool,
    pub merge_adjacent: bool,
}

struct RegionMatchers {
    admin_ac: AhoCorasick,
    admin_patterns: Vec<&'static str>,
    autonomous_re: Regex,
    dev_zone_re: Regex,
    admin_fallback_re: Regex,
    town_re: Regex,
    community_re: Regex,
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
                r"[\u{4e00}-\u{9fa5}]{2,12}(?:高新技术产业开发区|经济技术开发区|高新区|经开区|示范区|保税区|自贸区|深度合作区|新片区|新区)",
            ),
            admin_fallback_re: re(r"[\u{4e00}-\u{9fa5}]{2,10}(?:市|县|盟)"),
            town_re: re(r"[\u{4e00}-\u{9fa5}]{2,12}(?:街道办事处|民族乡|民族镇|街道|镇|乡|苏木)"),
            community_re: re(r"[\u{4e00}-\u{9fa5}]{2,12}社区"),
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
    '已', '曾', '正', '拟', '要', '需', '应', '须', '可', '能', '会', '请',
];

const LEAD_PREFIX_CUES: &[&str] = &[
    "中国证券监督管理委员会", "国家金融监督管理总局", "中国人民政治协商会议", "中国共产主义青年团",
    "中国国民党革命委员会", "中华人民共和国", "台湾民主自治同盟", "中国农工民主党", "中国民主建国会",
    "中国民主促进会", "国家税务总局", "中国人民银行", "中国民主同盟", "中国致公党", "中国共产党",
    "中国证监会", "国家统计局", "九三学社", "共青团", "农工党", "致公党", "中共", "政协",
    "民革", "民盟", "民建", "民进", "台盟",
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
    "熊市", "债市", "汇市", "期市", "门市", "黑市", "鬼市", "互市", "罢市", "省市", "地市", "州市", "个市",
    "县市", "市市", "全市", "本市", "该市", "我市", "各市", "外市", "邻市", "他市", "级市",
    "辖市", "单列市", "中心市", "试点市", "示范市", "明星市", "文明市", "卫生市", "园林市",
    "旅游市", "港口市", "口岸市", "边境市", "节点市", "门户市", "一线市", "二线市", "三线市",
    "智慧市", "海绵市", "花园市", "魅力市", "活力市", "名市", "大市", "小市", "强市", "新市",
    "旧市", "老市", "古市", "闹市", "街市", "坊市", "墟市", "集贸市", "农贸市", "批发市",
    // 县
    "全县", "本县", "该县", "我县", "各县", "外县", "邻县", "区县", "市县", "省县", "个县", "强县",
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

const COMMUNITY_HARD_DELIMS: &[char] = &[
    '的', '在', '到', '赴', '从', '自', '于', '往', '经', '由', '及', '与', '和', '或',
    '对', '向', '至', '为', '是', '被', '让', '给', '请',
];

const COMMUNITY_SUFFIX_STOP: &[&str] = &[
    "开源", "开发者", "技术", "用户", "线上", "线下", "网络", "虚拟", "国际", "全国",
    "城市", "农村", "乡村", "老旧", "新建", "智慧", "数字", "绿色", "低碳", "生态",
    "示范", "试点", "重点", "核心", "美丽", "文明", "平安", "幸福", "和谐", "健康",
    "未来", "完整", "现代", "特色", "传统", "大型", "小型", "周边", "附近", "相关",
    "有关", "各类", "各大", "多个", "部分", "所有", "全部", "社区",
    "推进", "加强", "做好", "开展", "建设", "打造", "创新", "完善", "深化", "提升",
    "优化", "构建", "探索", "发展", "促进", "推动", "赋能", "融入", "治理", "服务",
    "本", "各", "该", "某", "其", "此", "这", "那", "一",
];

/// Trims leading prepositions/verbs before a named community stem without cutting isolated `'把'`.
fn trim_community_lead(text: &str, raw_start: usize, body_end: usize) -> usize {
    let mut start = raw_start;
    loop {
        let body = &text[start..body_end];
        let mut best_cut: Option<usize> = None;
        for (idx, ch) in body.char_indices() {
            if COMMUNITY_HARD_DELIMS.contains(&ch) {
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

fn overlaps_any(range: (usize, usize), claimed: &[(usize, usize)]) -> bool {
    claimed
        .iter()
        .any(|&(s, e)| !(range.1 <= s || range.0 >= e))
}

pub(crate) fn find_whitelist_ranges(text: &str, whitelist: &HashSet<String>) -> Vec<(usize, usize)> {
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
    scan_regions(text, options, whitelist, &mut Vec::new())
}

/// `建设镇`: may be a town or just "build a town", so the user decides.
pub fn find_unclear_regions(
    text: &str,
    options: RegionRuleOptions,
    whitelist: &HashSet<String>,
) -> Vec<(usize, usize)> {
    let mut unclear = Vec::new();
    scan_regions(text, options, whitelist, &mut unclear);
    unclear
}

fn scan_regions(
    text: &str,
    options: RegionRuleOptions,
    whitelist: &HashSet<String>,
    unclear: &mut Vec<(usize, usize)>,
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
            if suf != "盟" {
                match judge_place(&text[start..body_end], suf, next, false) {
                    PlaceName::Named(offset) => start += offset,
                    PlaceName::None | PlaceName::Unclear => continue,
                }
            }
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
                            | '情' | '俗' | '邻' | '里' | '贤' | '约' | '风'
                    )
                )
            {
                continue;
            }
            // Block dialect word `乡党` (fellow villager), while allowing party organ names such as
            // `莲池乡党委`, `莲池乡党工委`, `莲池乡党支部`, `莲池乡党总支`, `莲池乡党政办`.
            if suf == "乡" && next == Some('党') {
                let after_party = next_char(text, end + '党'.len_utf8());
                let is_party_org = matches!(
                    after_party,
                    Some('委' | '工' | '支' | '总' | '政' | '群' | '建' | '员' | '风' | '校' | '纪')
                );
                if !is_party_org {
                    continue;
                }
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
            let after_superior = claimed.iter().any(|&(_, ce)| ce == start);
            start = trim_region_lead(text, start, body_end);
            if matches!(suf, "乡" | "镇") {
                match judge_place(&text[start..body_end], suf, next, after_superior) {
                    PlaceName::Named(offset) => start += offset,
                    PlaceName::None => continue,
                    PlaceName::Unclear => {
                        let val = &text[start..end];
                        if !whitelist.contains(val) && !inside_whitelist(start, end, &wl_ranges) {
                            unclear.push((start, end));
                        }
                        continue;
                    }
                }
            }
            let stem_chars = text[start..body_end].chars().count();
            let val = &text[start..end];
            let valid_len = if suf == "民族乡"
                || suf == "民族镇"
                || text[start..body_end].contains('族')
            {
                (2..=10).contains(&stem_chars)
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

        // Layer 2c: L5 named communities (`小河口社区`, `彝海街道小河口社区`).
        for mat in m.community_re.find_iter(text) {
            let mut start = clamp_start_after_claimed(mat.start(), mat.end(), &claimed);
            let end = mat.end();
            if start >= end || overlaps_any((start, end), &claimed) {
                continue;
            }
            if next_char(text, end) == Some('街') {
                continue;
            }
            let Some((raw_stem, _suf)) = strip_suffix_from(&text[start..end], &["社区"]) else {
                continue;
            };
            let body_end = start + raw_stem.len();
            start = trim_community_lead(text, start, body_end);
            let stem = &text[start..body_end];
            let stem_chars = stem.chars().count();
            let val = &text[start..end];
            if !(2..=6).contains(&stem_chars)
                || COMMUNITY_SUFFIX_STOP
                    .iter()
                    .any(|stop| stem == *stop || stem.ends_with(stop))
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
    if options.merge_adjacent {
        merge_adjacent_region_spans(text, spans)
    } else {
        spans
    }
}

fn prefecture_level_cities() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| {
        [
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
        ]
        .into_iter()
        .collect()
    })
}

fn province_short_names() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| {
        [
            "北京", "天津", "上海", "重庆", "河北", "山西", "辽宁", "吉林", "黑龙江", "江苏",
            "浙江", "安徽", "福建", "江西", "山东", "河南", "湖北", "湖南", "广东", "海南",
            "四川", "贵州", "云南", "陕西", "甘肃", "青海", "台湾", "内蒙古", "广西", "西藏",
            "宁夏", "新疆", "香港", "澳门",
        ]
        .into_iter()
        .collect()
    })
}

fn single_region_admin_level(val: &str) -> Option<u8> {
    let val = val.trim();
    if val.chars().count() < 2 {
        return None;
    }
    if matches!(val, "北京市" | "天津市" | "上海市" | "重庆市")
        || province_short_names().contains(val)
        || val.ends_with('省')
        || val.ends_with("自治区")
        || val.ends_with("特别行政区")
    {
        return Some(1);
    }
    if val.ends_with("村民委员会")
        || val.ends_with("居民委员会")
        || val.ends_with("村委会")
        || val.ends_with("居委会")
        || val.ends_with("社区")
        || val.ends_with('村')
        || val.ends_with("嘎查")
    {
        return Some(5);
    }
    if val.ends_with("街道办事处")
        || val.ends_with("街道")
        || val.ends_with("民族乡")
        || val.ends_with("民族镇")
        || val.ends_with('镇')
        || val.ends_with('乡')
        || val.ends_with("苏木")
    {
        return Some(4);
    }
    if prefecture_level_cities().contains(val)
        || val.ends_with("自治州")
        || val.ends_with('州')
        || val.ends_with("地区")
        || val.ends_with('盟')
    {
        return Some(2);
    }
    if val.ends_with("自治县")
        || val.ends_with("自治旗")
        || val.ends_with("高新技术产业开发区")
        || val.ends_with("经济技术开发区")
        || val.ends_with("深度合作区")
        || val.ends_with("高新区")
        || val.ends_with("经开区")
        || val.ends_with("示范区")
        || val.ends_with("保税区")
        || val.ends_with("自贸区")
        || val.ends_with("新片区")
        || val.ends_with("开发区")
        || val.ends_with("新区")
        || val.ends_with("特区")
        || val.ends_with("林区")
        || val.ends_with('县')
        || val.ends_with('区')
        || val.ends_with('旗')
        || val.ends_with('市')
    {
        return Some(3);
    }
    None
}

fn split_descending_region_bounds(val: &str, min_level: u8) -> Option<(u8, u8)> {
    let char_offsets: Vec<usize> = val.char_indices().map(|(i, _)| i).collect();
    let char_len = char_offsets.len();
    if char_len < 4 {
        return None;
    }
    for split_char_idx in 2..=(char_len - 2) {
        let cut = char_offsets[split_char_idx];
        let head = &val[..cut];
        let tail = &val[cut..];
        // Do not slice a province/municipality/autonomous-region name away from its own suffix
        // (e.g. `云南` + `省昆明市` or `内蒙古` + `自治区呼和浩特市` or `北京` + `市朝阳区`).
        if province_short_names().contains(head)
            && (tail.starts_with('省')
                || tail.starts_with('市')
                || tail.starts_with("自治区")
                || tail.starts_with("特别行政区"))
        {
            continue;
        }
        // Do not slice a city/district/town name ending in `州`/`乡`/`镇`/`村` away from its own
        // trailing admin suffix (e.g. `杭州`+`市西湖区`, `通州`+`区`, `新乡`+`市`, `景德镇`+`市`).
        if (head.ends_with('州')
            || head.ends_with('乡')
            || head.ends_with('镇')
            || head.ends_with('村'))
            && matches!(tail.chars().next(), Some('市' | '区' | '县' | '镇' | '乡'))
        {
            continue;
        }
        let Some(hl) = single_region_admin_level(head) else {
            continue;
        };
        if hl < min_level || hl >= 5 {
            continue;
        }
        if let Some((_, deep_tail)) = split_descending_region_bounds(tail, hl + 1) {
            return Some((hl, deep_tail));
        }
        if let Some(tl) = single_region_admin_level(tail) {
            if hl < tl {
                return Some((hl, tl));
            }
        }
    }
    None
}

/// Returns `(head_level, tail_level)` for single or compound administrative regions:
/// L1 province/municipality -> L2 prefecture/city/autonomous prefecture -> L3 county/district ->
/// L4 town/township/subdistrict -> L5 village/community (when explicitly listed in dictionary).
pub(crate) fn region_admin_level_bounds(val: &str) -> Option<(u8, u8)> {
    let val = val.trim();
    if matches!(val, "北京市" | "天津市" | "上海市" | "重庆市")
        || province_short_names().contains(val)
    {
        return Some((1, 1));
    }
    if prefecture_level_cities().contains(val) {
        return Some((2, 2));
    }
    if let Some(bounds) = split_descending_region_bounds(val, 1) {
        return Some(bounds);
    }
    single_region_admin_level(val).map(|lv| (lv, lv))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegionAtom<'a> {
    pub full: &'a str,
    pub stem: &'a str,
    pub suffix: &'a str,
    pub level: u8,
}

/// Administrative region suffixes ordered strictly longest-first for atomic decomposition.
const REGION_ATOM_SUFFIXES: &[&str] = &[
    "高新技术产业开发区",
    "经济技术开发区",
    "特别行政区",
    "深度合作区",
    "街道办事处",
    "村民委员会",
    "居民委员会",
    "自治区",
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
    "民族乡",
    "民族镇",
    "村委会",
    "居委会",
    "新区",
    "特区",
    "林区",
    "地区",
    "街道",
    "社区",
    "苏木",
    "嘎查",
    "省",
    "市",
    "州",
    "县",
    "区",
    "盟",
    "旗",
    "镇",
    "乡",
    "村",
];

fn make_region_atom(val: &str, level: u8) -> Option<RegionAtom<'_>> {
    let trimmed = val.trim();
    if trimmed.chars().count() < 2 {
        return None;
    }
    if province_short_names().contains(trimmed) {
        return Some(RegionAtom {
            full: trimmed,
            stem: trimmed,
            suffix: "",
            level: 1,
        });
    }
    for &suf in REGION_ATOM_SUFFIXES {
        if let Some(stem) = trimmed.strip_suffix(suf) {
            let stem_len = stem.chars().count();
            if stem_len == 0 {
                return None;
            }
            if matches!(suf, "市" | "县" | "盟")
                && ADMIN_SUFFIX_STOP.iter().any(|stop| trimmed == *stop)
            {
                return None;
            }
            if matches!(suf, "镇" | "乡" | "街道")
                && TOWN_SUFFIX_STOP.iter().any(|stop| trimmed == *stop)
            {
                return None;
            }
            if suf == "社区"
                && COMMUNITY_SUFFIX_STOP
                    .iter()
                    .any(|stop| stem == *stop || stem.ends_with(stop))
            {
                return None;
            }
            if matches!(
                suf,
                "高新技术产业开发区"
                    | "经济技术开发区"
                    | "深度合作区"
                    | "高新区"
                    | "经开区"
                    | "示范区"
                    | "保税区"
                    | "自贸区"
                    | "新片区"
                    | "开发区"
                    | "新区"
            ) && DEV_ZONE_GENERIC_PREFIXES.iter().any(|p| stem == *p)
            {
                return None;
            }
            return Some(RegionAtom {
                full: trimmed,
                stem,
                suffix: suf,
                level,
            });
        }
    }
    None
}

fn split_descending_region_atoms<'a>(val: &'a str, min_level: u8) -> Option<Vec<RegionAtom<'a>>> {
    let char_offsets: Vec<usize> = val.char_indices().map(|(i, _)| i).collect();
    let char_len = char_offsets.len();
    if char_len < 4 {
        return None;
    }
    for split_char_idx in 2..=(char_len - 2) {
        let cut = char_offsets[split_char_idx];
        let head = &val[..cut];
        let tail = &val[cut..];
        if province_short_names().contains(head)
            && (tail.starts_with('省')
                || tail.starts_with('市')
                || tail.starts_with("自治区")
                || tail.starts_with("特别行政区"))
        {
            continue;
        }
        // Do not slice a city/district/town name ending in `州`/`乡`/`镇`/`村` away from its own
        // trailing admin suffix (e.g. `杭州`+`市西湖区`, `通州`+`区`, `新乡`+`市`, `景德镇`+`市`).
        if (head.ends_with('州')
            || head.ends_with('乡')
            || head.ends_with('镇')
            || head.ends_with('村'))
            && matches!(tail.chars().next(), Some('市' | '区' | '县' | '镇' | '乡'))
        {
            continue;
        }
        let Some(hl) = single_region_admin_level(head) else {
            continue;
        };
        if hl < min_level || hl >= 5 {
            continue;
        }
        let Some(head_atom) = make_region_atom(head, hl) else {
            continue;
        };
        if let Some(mut deep_atoms) = split_descending_region_atoms(tail, hl + 1) {
            let mut res = Vec::with_capacity(1 + deep_atoms.len());
            res.push(head_atom);
            res.append(&mut deep_atoms);
            return Some(res);
        }
        if let Some(tl) = single_region_admin_level(tail) {
            if hl < tl {
                if let Some(tail_atom) = make_region_atom(tail, tl) {
                    return Some(vec![head_atom, tail_atom]);
                }
            }
        }
    }
    None
}

/// Canonical mapping of all 30 Chinese ethnic autonomous prefectures (full <-> short form)
/// so same-prefecture mentions (e.g. `楚雄彝族自治州` and `楚雄州`) always share one fake base
/// without ever leaking the ethnic modifier.
const AUTONOMOUS_PREFECTURE_ALIASES: &[(&str, &str)] = &[
    ("临夏回族自治州", "临夏州"),
    ("伊犁哈萨克自治州", "伊犁州"),
    ("克孜勒苏柯尔克孜自治州", "克孜勒苏州"),
    ("凉山彝族自治州", "凉山州"),
    ("博尔塔拉蒙古自治州", "博尔塔拉州"),
    ("大理白族自治州", "大理州"),
    ("巴音郭楞蒙古自治州", "巴音郭楞州"),
    ("延边朝鲜族自治州", "延边州"),
    ("德宏傣族景颇族自治州", "德宏州"),
    ("怒江傈僳族自治州", "怒江州"),
    ("恩施土家族苗族自治州", "恩施州"),
    ("文山壮族苗族自治州", "文山州"),
    ("昌吉回族自治州", "昌吉州"),
    ("果洛藏族自治州", "果洛州"),
    ("楚雄彝族自治州", "楚雄州"),
    ("海北藏族自治州", "海北州"),
    ("海南藏族自治州", "海南州"),
    ("海西蒙古族藏族自治州", "海西州"),
    ("湘西土家族苗族自治州", "湘西州"),
    ("玉树藏族自治州", "玉树州"),
    ("甘南藏族自治州", "甘南州"),
    ("甘孜藏族自治州", "甘孜州"),
    ("红河哈尼族彝族自治州", "红河州"),
    ("西双版纳傣族自治州", "西双版纳州"),
    ("迪庆藏族自治州", "迪庆州"),
    ("阿坝藏族羌族自治州", "阿坝州"),
    ("黄南藏族自治州", "黄南州"),
    ("黔东南苗族侗族自治州", "黔东南州"),
    ("黔南布依族苗族自治州", "黔南州"),
    ("黔西南布依族苗族自治州", "黔西南州"),
];

/// Returns the canonical lookup key for a region atom (normalizing all 30 autonomous prefecture
/// full names to their corresponding short form so both share a single synthetic region base).
pub fn canonical_region_atom_key(atom_full: &str) -> &str {
    let trimmed = atom_full.trim();
    for &(full, short) in AUTONOMOUS_PREFECTURE_ALIASES {
        if trimmed == full || trimmed == short {
            return short;
        }
    }
    trimmed
}

/// Returns the canonical administrative stem key for synthetic base sharing (Feedback #102):
/// normalizes autonomous prefectures first, then strips any trailing administrative suffix
/// when the remaining stem has at least 2 Han characters so `昆明市` <-> `昆明`,
/// `红河哈尼族彝族自治州` <-> `红河州` <-> `红河`, and `文山州` <-> `文山` share one fake base.
pub fn canonical_region_stem_key(atom_full: &str) -> &str {
    let norm = canonical_region_atom_key(atom_full);
    if province_short_names().contains(norm) {
        return norm;
    }
    for &suf in REGION_ATOM_SUFFIXES {
        if let Some(stem) = norm.strip_suffix(suf) {
            if stem.chars().count() >= 2 {
                return stem;
            }
        }
    }
    norm
}

/// Returns `true` when `raw` is a bare administrative region short name without a trailing
/// administrative division suffix (e.g. `昆明`, `文山`, `大理`, `云南`).
pub fn is_bare_short_region(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.chars().count() < 2 {
        return false;
    }
    !REGION_ATOM_SUFFIXES.iter().any(|suf| trimmed.ends_with(suf))
}

const GENERIC_REGION_SHORT_STEMS: &[&str] = &[
    "城区", "郊区", "矿区", "新区", "高新区", "经开区", "开发区", "东区", "西区", "南区", "北区",
    "中区", "市辖", "直辖", "省直", "市直", "县直", "州直", "区直", "示范", "合作", "工业", "农业",
    "高新", "经济", "开发", "中心", "保定白沟新城", "白沟新城", "南沙群岛", "西沙群岛",
];

/// Curated ambiguous Chinese common words that also appear as administrative division names.
/// In Channel 1 (in-doc anchor derivation), these require explicit geographic context and are
/// blocked inside ordinary prose / idioms (`世界和平`, `大理石`, `普洱茶`, `文山会海`, etc.).
/// In Channel 2 (explicit administrative enumeration like `大理、和平、文山3个州市`), they are allowed.
const AMBIGUOUS_REGION_SHORT_STEMS: &[&str] = &[
    "和平", "朝阳", "中山", "海口", "大理", "白山", "光明", "新华", "复兴", "振兴",
    "建设", "发展", "团结", "民主", "友谊", "胜利", "解放", "红旗", "前进", "向阳",
    "中心", "城关", "大同", "白银", "长治", "开封", "天水", "定西", "通化", "四平",
    "三明", "黄石", "十堰", "孝感", "清远", "北海", "广安", "安顺", "普洱", "文山",
    "金山", "青山", "白云", "黄山", "泰山", "华山", "天山", "东山", "西山", "南山",
    "北山", "长安", "新兴", "新安", "东海", "南海", "友好", "高明", "顺德", "从化",
    "双河", "江北", "江南", "河东", "河西", "西湖", "东湖", "南湖", "北湖", "吉利",
    "永康", "泰安", "德安", "安康", "平安", "永安", "定安", "乐安", "建安", "惠安",
    "东安", "南安", "瑞安", "集美", "思明", "同安", "翔安", "大兴", "顺义", "平谷",
    "怀柔", "延庆", "昌平", "密云", "龙华", "福田", "天河", "花都", "滨海", "延安",
    "吉林", "海南", "金昌", "新乡", "南阳", "信阳", "永州", "梅州", "惠州", "玉林",
    "百色", "乐山", "雅安", "眉山", "玉溪", "丽江", "临沧", "双阳", "朝阳", "宝山",
    "嘉定", "松江", "青浦", "崇明", "长宁", "静安", "普陀", "奉贤", "武清", "宝坻",
    "宁河", "静海", "滨城", "高新", "开发", "中牟", "正阳", "平顶", "红桥", "河口",
];

const SHORT_REGION_ETHNIC_MODIFIERS: &[&str] = &[
    "哈尼族彝族", "土家族苗族", "壮族苗族", "布依族苗族", "苗族侗族", "苗族土家族",
    "傣族景颇族", "藏族羌族", "彝族回族", "彝族苗族", "傣族拉祜族佤族", "拉祜族佤族布朗族傣族",
    "回族土族", "自治", "维吾尔族", "哈萨克族", "柯尔克孜族", "蒙古族", "朝鲜族", "土家族",
    "布依族", "侗族", "瑶族", "白族", "哈尼族", "傣族", "黎族", "傈僳族", "佤族",
    "畲族", "拉祜族", "水族", "东乡族", "纳西族", "景颇族", "土族", "达斡尔族", "仫佬族",
    "羌族", "布朗族", "撒拉族", "毛南族", "仡佬族", "锡伯族", "阿昌族", "普米族", "塔吉克族",
    "怒族", "乌孜别克族", "俄罗斯族", "鄂温克族", "德昂族", "保安族", "裕固族", "京族",
    "塔塔尔族", "独龙族", "鄂伦春族", "赫哲族", "门巴族", "珞巴族", "基诺族", "藏族",
    "回族", "壮族", "苗族", "彝族", "满族",
];

pub fn is_ambiguous_region_short_stem(stem: &str) -> bool {
    AMBIGUOUS_REGION_SHORT_STEMS.contains(&stem.trim())
}

fn strip_ethnic_for_short_stem(stem: &str) -> &str {
    for &eth in SHORT_REGION_ETHNIC_MODIFIERS {
        if let Some(pos) = stem.find(eth) {
            let head = &stem[..pos];
            if head.chars().count() >= 2 {
                return head;
            }
        }
    }
    stem
}

fn authoritative_admin_stems() -> &'static HashSet<String> {
    static STEMS: OnceLock<HashSet<String>> = OnceLock::new();
    STEMS.get_or_init(|| {
        let mut set = HashSet::new();
        for &p in province_short_names() {
            if p.chars().count() >= 2 {
                set.insert(p.to_string());
            }
        }
        for raw_line in CN_ADMIN_REGIONS_RAW.lines() {
            let line = raw_line.trim();
            if line.is_empty() || GENERIC_REGION_SHORT_STEMS.contains(&line) {
                continue;
            }
            let base = canonical_region_stem_key(line);
            let cleaned = strip_ethnic_for_short_stem(base);
            if cleaned.chars().count() >= 2
                && cleaned.chars().all(is_han)
                && !GENERIC_REGION_SHORT_STEMS.contains(&cleaned)
            {
                set.insert(cleaned.to_string());
            }
        }
        set
    })
}

/// Whether `name` is a real division at county level or above, without its `市` / `县`.
pub(crate) fn is_admin_region_stem(name: &str) -> bool {
    authoritative_admin_stems().contains(name)
}

fn authoritative_admin_full_set() -> &'static HashSet<&'static str> {
    static FULL: OnceLock<HashSet<&'static str>> = OnceLock::new();
    FULL.get_or_init(|| {
        CN_ADMIN_REGIONS_RAW
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect()
    })
}

fn collect_anchor_stems_from_entity(text: &str, category: EntityCategory, out: &mut HashSet<String>) {
    let mut push_atoms = |atoms: &[RegionAtom<'_>]| {
        for atom in atoms {
            if atom.level < 2 || atom.level > 3 {
                continue;
            }
            let stem = strip_ethnic_for_short_stem(canonical_region_stem_key(atom.full));
            if stem.chars().count() >= 2
                && stem.chars().all(is_han)
                && !GENERIC_REGION_SHORT_STEMS.contains(&stem)
            {
                out.insert(stem.to_string());
            }
        }
    };

    match category {
        EntityCategory::Region => {
            if let Some(atoms) = split_region_atoms(text) {
                push_atoms(&atoms);
            }
        }
        EntityCategory::Org => {
            if let Some(parts) = crate::redactor::public_org::parse_public_org_parts(text) {
                push_atoms(&parts.atoms);
            } else {
                static EMPTY_WL: OnceLock<HashSet<String>> = OnceLock::new();
                let regs = find_region_spans(
                    text,
                    RegionRuleOptions {
                        admin: true,
                        town: false,
                        merge_adjacent: false,
                    },
                    EMPTY_WL.get_or_init(HashSet::new),
                );
                for sp in regs {
                    if sp.start == 0 {
                        if let Some(atoms) = split_region_atoms(&sp.text) {
                            push_atoms(&atoms);
                        }
                    }
                }
            }
        }
        _ => {}
    }
}

/// Extracts `>= 2`-char administrative stems (L1–L3) from already-accepted `Region` and `Org` spans.
pub fn extract_anchor_region_stems_from_spans(spans: &[Span]) -> HashSet<String> {
    let mut out = HashSet::new();
    for sp in spans {
        collect_anchor_stems_from_entity(&sp.text, sp.category, &mut out);
    }
    out
}

/// Extracts `>= 2`-char administrative stems (L1–L3) from allocated `MappingEntry` items
/// (used by Office XML export `MappingIndex` to keep paragraph-by-paragraph replacement aligned).
pub fn extract_anchor_region_stems_from_mappings(
    mappings: &[crate::domain::MappingEntry],
) -> HashSet<String> {
    let mut out = HashSet::new();
    for m in mappings {
        collect_anchor_stems_from_entity(&m.orig, m.category, &mut out);
    }
    out
}

fn admin_enum_anchor_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?:等)?[ \t]*(?:\d+|[一二三四五六七八九十百两]+)?[ \t]*(?:个|座|处|家)?[ \t]*(?:州[（(]市[）)]|市[（(]州[）)]|区[（(]县[）)]|县[（(]市[、，,]?区[）)]|市[（(]区[）)]|省[（(]区[、，,]?市[）)]|地级市|自治州|州市|地市|区县|县区|市县|省市|市州|省份|城市|省|市|州|盟|县|区|旗)",
        )
        .expect("valid admin enum anchor regex")
    })
}

const ENUM_LEFT_CUES: &[&str] = &[
    "分别", "针对", "审计", "检查", "督导", "调研", "通知", "要求", "抽查", "巡察",
    "巡视", "包括", "涉及", "涵盖", "覆盖", "关于", "统筹", "组织", "安排", "围绕",
    "面向", "联合", "协调", "指导", "走访", "慰问", "帮扶", "报送", "抄送", "印发",
    "前往", "位于", "下辖", "管辖", "来自", "经过", "途经", "到达", "抵达", "拟对",
];

fn strip_trailing_enum_conjunction(prefix: &str) -> Option<usize> {
    let trimmed = prefix.trim_end();
    for conj in ["以及", "和", "及", "与"] {
        if let Some(rest) = trimmed.strip_suffix(conj) {
            if !rest.is_empty() {
                return Some(rest.len());
            }
        }
    }
    None
}

fn is_clean_enum_head_boundary(prefix: &str) -> bool {
    let trimmed = prefix.trim_end();
    if trimmed.is_empty() {
        return true;
    }
    let Some(last) = trimmed.chars().next_back() else {
        return true;
    };
    if !is_han(last) || HARD_DELIM_CHARS.contains(&last) {
        return true;
    }
    ENUM_LEFT_CUES.iter().any(|cue| trimmed.ends_with(cue))
        || LEAD_PREFIX_CUES.iter().any(|cue| trimmed.ends_with(cue))
}

fn match_enum_item_head_tail<'a>(
    segment: &'a str,
    stems: &HashSet<String>,
    fulls: &HashSet<&'static str>,
) -> Option<(usize, &'a str, bool)> {
    // Returns (byte_offset_in_segment, matched_text, is_bare_stem)
    let char_offsets: Vec<usize> = segment.char_indices().map(|(i, _)| i).collect();
    let total_chars = char_offsets.len();
    for len in (2..=total_chars.min(8)).rev() {
        let start_byte = char_offsets[total_chars - len];
        let tail = &segment[start_byte..];
        let prefix = &segment[..start_byte];
        if !is_clean_enum_head_boundary(prefix) {
            continue;
        }
        if fulls.contains(tail) {
            return Some((start_byte, tail, false));
        }
        if stems.contains(tail) {
            return Some((start_byte, tail, true));
        }
    }
    None
}

/// Channel 2: Detects bare administrative region short names inside explicit administrative
/// enumeration contexts (e.g. `昆明、昭通、文山、红河、保山5个州（市）`), requiring >= 2
/// authoritative administrative items so ordinary prose like `文山会海` or `普洱茶` never triggers.
pub fn find_admin_enum_short_region_spans(
    text: &str,
    claimed: &mut Vec<(usize, usize)>,
    whitelist: &HashSet<String>,
    wl_ranges: &[(usize, usize)],
) -> Vec<Span> {
    let stems = authoritative_admin_stems();
    let fulls = authoritative_admin_full_set();
    let mut out = Vec::new();

    for mat in admin_enum_anchor_re().find_iter(text) {
        let anchor_start = mat.start();
        if anchor_start == 0 {
            continue;
        }
        // Guard against matching `市场`/`市值`/`市盈` etc. as the anchor tail.
        let anchor_text = mat.as_str();
        let next_after_anchor = next_char(text, mat.end());
        if anchor_text.ends_with('市')
            && matches!(
                next_after_anchor,
                Some('场' | '值' | '价' | '盈' | '占' | '面' | '井' | '侩' | '俗' | '舶')
            )
        {
            continue;
        }

        // Walk backwards across separator-delimited items immediately before `anchor_start`.
        let mut cursor = anchor_start;
        while cursor > 0 {
            let Some(ch) = prev_char(text, cursor) else { break };
            if ch == ' ' || ch == '\t' {
                cursor -= ch.len_utf8();
            } else {
                break;
            }
        }

        let mut items: Vec<(usize, usize, String, bool)> = Vec::new();
        loop {
            // Find start of current contiguous Han segment ending at `cursor`.
            let seg_end = cursor;
            let mut seg_start = seg_end;
            while seg_start > 0 {
                let Some(ch) = prev_char(text, seg_start) else { break };
                if is_han(ch) {
                    seg_start -= ch.len_utf8();
                } else {
                    break;
                }
            }
            if seg_start == seg_end {
                break;
            }
            let seg = &text[seg_start..seg_end];
            if fulls.contains(seg) {
                items.push((seg_start, seg_end, seg.to_string(), false));
            } else if stems.contains(seg) {
                items.push((seg_start, seg_end, seg.to_string(), true));
            } else if let Some((off, matched, is_bare)) = match_enum_item_head_tail(seg, stems, fulls) {
                let s = seg_start + off;
                items.push((s, seg_end, matched.to_string(), is_bare));
                let prefix = &seg[..off];
                if let Some(before_conj_len) = strip_trailing_enum_conjunction(prefix) {
                    // Continue scanning left across conjunction (`红河及保山` / `红河以及保山`).
                    cursor = seg_start + before_conj_len;
                    continue;
                }
                // Leftmost item had leading prose stripped; stop walking backwards.
                break;
            } else {
                break;
            }

            // Look for punctuation separator immediately before `seg_start`.
            let mut sep_pos = seg_start;
            while sep_pos > 0 {
                let Some(ch) = prev_char(text, sep_pos) else { break };
                if ch == ' ' || ch == '\t' {
                    sep_pos -= ch.len_utf8();
                } else {
                    break;
                }
            }
            let Some(sep_ch) = prev_char(text, sep_pos) else {
                break;
            };
            if !matches!(sep_ch, '、' | '，' | ',') {
                break;
            }
            cursor = sep_pos - sep_ch.len_utf8();
            while cursor > 0 {
                let Some(ch) = prev_char(text, cursor) else { break };
                if ch == ' ' || ch == '\t' {
                    cursor -= ch.len_utf8();
                } else {
                    break;
                }
            }
        }

        if items.len() < 2 {
            continue;
        }
        items.reverse();
        for (s, e, val, is_bare) in items {
            if !is_bare {
                continue;
            }
            if overlaps_any((s, e), claimed)
                || whitelist.contains(&val)
                || inside_whitelist(s, e, wl_ranges)
            {
                continue;
            }
            claimed.push((s, e));
            out.push(Span {
                start: s,
                end: e,
                text: val,
                category: EntityCategory::Region,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }

    out.sort_by_key(|s| s.start);
    out
}

const SHORT_REGION_BLOCKED_IDIOMS: &[&str] = &[
    "世界和平", "维护和平", "和平共处", "和平发展", "和平年代", "和平时期", "和平演变",
    "和平协议", "和平谈判", "和平解决", "和平利用", "和平统一", "和平主义", "和平奖",
    "文山会海", "普洱茶", "大理石", "昆明湖", "夸海口", "大夸海口", "大同小异",
    "世界大同", "长治久安", "开封检验", "开封使用", "开封后", "白银价格", "白银时代",
    "面向朝阳", "朝阳产业", "朝阳行业", "中山装", "光明正大", "前途光明", "新华字典",
    "新华社", "新华网", "新华书店", "团结一致", "民族团结", "团结协作", "民主集中",
    "人民民主", "发展民主", "建设银行", "经济建设", "文化建设", "生态建设", "友谊赛",
    "深厚友谊", "取得胜利", "胜利完成", "解放思想", "改革开放", "红旗手", "五星红旗",
    "前进方向", "奋勇前进", "复兴之路", "伟大复兴", "乡村振兴", "振兴中华", "向阳而生",
];

fn inside_blocked_idiom(text: &str, start: usize, end: usize) -> bool {
    for &idiom in SHORT_REGION_BLOCKED_IDIOMS {
        let len = idiom.len();
        if len < (end - start) {
            continue;
        }
        let win_start = start.saturating_sub(len);
        let win_end = (end + len).min(text.len());
        // Align UTF-8 boundaries safely
        let mut s = win_start;
        while s > 0 && !text.is_char_boundary(s) {
            s -= 1;
        }
        let mut e = win_end;
        while e < text.len() && !text.is_char_boundary(e) {
            e += 1;
        }
        let window = &text[s..e];
        for (rel, _) in window.match_indices(idiom) {
            let abs_s = s + rel;
            let abs_e = abs_s + len;
            if abs_s <= start && end <= abs_e {
                return true;
            }
        }
    }
    false
}

fn has_geo_context_for_ambiguous_stem(text: &str, start: usize, end: usize) -> bool {
    let prev = prev_char(text, start);
    let next = next_char(text, end);
    let left_geo = matches!(
        prev,
        Some('赴' | '在' | '到' | '从' | '自' | '往' | '经' | '至' | '对' | '向' | '、')
    );
    let right_geo = matches!(next, Some('、' | '，' | '。' | '；' | '和' | '与' | '及' | '等'))
        || ["地区", "辖区", "境内", "两地", "三地", "各地", "开展", "实施", "调研", "考察", "审计", "督导"]
            .iter()
            .any(|cue| text[end..].starts_with(cue));
    left_geo && right_geo
}

/// Channel 1: Scans `text` for bare short names derived from already-recognized `anchor_stems`
/// (in-doc or shared-batch), guarding common idioms, compound words, and ambiguous stems.
pub fn find_derived_short_region_spans(
    text: &str,
    anchor_stems: &HashSet<String>,
    claimed: &mut Vec<(usize, usize)>,
    whitelist: &HashSet<String>,
    wl_ranges: &[(usize, usize)],
) -> Vec<Span> {
    if anchor_stems.is_empty() {
        return Vec::new();
    }
    let mut sorted_stems: Vec<&str> = anchor_stems
        .iter()
        .map(String::as_str)
        .filter(|s| s.chars().count() >= 2 && !GENERIC_REGION_SHORT_STEMS.contains(s))
        .collect();
    sorted_stems.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));

    let mut out = Vec::new();
    for stem in sorted_stems {
        let ambiguous = is_ambiguous_region_short_stem(stem);
        for (start, _) in text.match_indices(stem) {
            let end = start + stem.len();
            if overlaps_any((start, end), claimed)
                || whitelist.contains(stem)
                || inside_whitelist(start, end, wl_ranges)
            {
                continue;
            }
            let next = next_char(text, end);
            if matches!(
                next,
                Some('石' | '茶' | '湖' | '剧' | '菜' | '腔' | '省' | '市' | '州' | '县' | '区' | '盟' | '旗')
            ) {
                continue;
            }
            if inside_blocked_idiom(text, start, end) {
                continue;
            }
            if ambiguous && !has_geo_context_for_ambiguous_stem(text, start, end) {
                continue;
            }
            claimed.push((start, end));
            out.push(Span {
                start,
                end,
                text: stem.to_string(),
                category: EntityCategory::Region,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            });
        }
    }
    out.sort_by_key(|s| s.start);
    out
}

/// Combined two-channel bare short region detector (Channel 2 admin-list context + Channel 1 anchor derivation).
pub fn find_contextual_short_region_spans(
    text: &str,
    anchor_stems: &HashSet<String>,
    existing_claimed: &[(usize, usize)],
    whitelist: &HashSet<String>,
) -> Vec<Span> {
    let wl_ranges = find_whitelist_ranges(text, whitelist);
    let mut claimed = existing_claimed.to_vec();
    let mut out = find_admin_enum_short_region_spans(text, &mut claimed, whitelist, &wl_ranges);
    out.extend(find_derived_short_region_spans(
        text,
        anchor_stems,
        &mut claimed,
        whitelist,
        &wl_ranges,
    ));
    out.sort_by_key(|s| s.start);
    out
}

/// Decomposes a single or compound administrative region into strictly descending atomic divisions
/// (`L1省 -> L2市/州 -> L3县/区 -> L4镇/乡/街道 -> L5社区/村`), mirrored 1:1 in `src/utils/regionRules.ts`.
pub fn split_region_atoms(raw: &str) -> Option<Vec<RegionAtom<'_>>> {
    let val = raw.trim();
    if val.chars().count() < 2 {
        return None;
    }
    if matches!(val, "北京市" | "天津市" | "上海市" | "重庆市")
        || province_short_names().contains(val)
    {
        return make_region_atom(val, 1).map(|a| vec![a]);
    }
    if prefecture_level_cities().contains(val) {
        return make_region_atom(val, 2).map(|a| vec![a]);
    }
    if let Some(atoms) = split_descending_region_atoms(val, 1) {
        return Some(atoms);
    }
    let lv = single_region_admin_level(val)?;
    make_region_atom(val, lv).map(|a| vec![a])
}

/// Merges strictly adjacent, strictly descending `EntityCategory::Region` spans across all sources
/// (Dict, Regex, Model) after overlap resolution. Preserves non-region spans, distinct custom codes,
/// whitespace/punctuation/whitelist gaps, parallel same-level regions, and reverse orders.
pub fn merge_adjacent_region_spans(text: &str, spans: Vec<Span>) -> Vec<Span> {
    if spans.len() < 2 {
        return spans;
    }
    let mut iter = spans.into_iter();
    let mut merged = Vec::with_capacity(iter.len() + 1);
    let mut current = iter.next().unwrap();
    let mut current_bounds = if current.category == EntityCategory::Region {
        region_admin_level_bounds(&current.text)
    } else {
        None
    };

    for next in iter {
        let next_bounds = if next.category == EntityCategory::Region {
            region_admin_level_bounds(&next.text)
        } else {
            None
        };
        let can_merge = current.category == EntityCategory::Region
            && next.category == EntityCategory::Region
            && current.custom_code == next.custom_code
            && current.end == next.start
            && matches!(
                (current_bounds, next_bounds),
                (Some((_, cur_tail)), Some((next_head, _))) if cur_tail < next_head
            );

        if can_merge {
            current.end = next.end;
            current.text = text[current.start..current.end].to_string();
            if next.source.priority() > current.source.priority() {
                current.source = next.source;
            }
            current.confidence = if current.source == MatchSource::Model {
                match (current.confidence, next.confidence) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (Some(a), None) | (None, Some(a)) => Some(a),
                    (None, None) => None,
                }
            } else {
                None
            };
            if let (Some((cur_head, _)), Some((_, next_tail))) = (current_bounds, next_bounds) {
                current_bounds = Some((cur_head, next_tail));
            }
        } else {
            merged.push(current);
            current = next;
            current_bounds = next_bounds;
        }
    }
    merged.push(current);
    merged
}

pub use crate::redactor::public_org::merge_region_org_suffix_spans;

#[cfg(test)]
mod tests {
    use super::*;

    fn hits(text: &str, admin: bool, town: bool) -> Vec<String> {
        hits_with_merge(text, admin, town, true)
    }

    fn hits_with_merge(text: &str, admin: bool, town: bool, merge_adjacent: bool) -> Vec<String> {
        find_region_spans(
            text,
            RegionRuleOptions {
                admin,
                town,
                merge_adjacent,
            },
            &HashSet::new(),
        )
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
        assert!(found.contains(&"楚雄彝族自治州南华县栋川镇".to_string()), "got {found:?}");
        assert!(found.contains(&"白族民族乡".to_string()), "got {found:?}");
        assert!(found.contains(&"东川街道办事处".to_string()), "got {found:?}");
        assert!(found.contains(&"乌拉特前旗".to_string()), "got {found:?}");
        assert!(!found.iter().any(|s| s.starts_with('赴') || s.starts_with("新设") || s.starts_with("前往")));

        let split = hits_with_merge(doc, true, true, false);
        assert!(split.contains(&"楚雄彝族自治州".to_string()), "got {split:?}");
        assert!(split.contains(&"南华县".to_string()), "got {split:?}");
        assert!(split.contains(&"栋川镇".to_string()), "got {split:?}");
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
                merge_adjacent: true,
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
            vec!["攀枝花市东区", "阳泉市城区"]
        );
        assert_eq!(
            hits_with_merge("攀枝花市东区与阳泉市城区，不包含普通城区和东区机房。", true, true, false),
            vec!["攀枝花市", "东区", "阳泉市", "城区"]
        );
    }

    #[test]
    fn handles_short_two_char_counties_cleanly() {
        assert_eq!(
            hits("四川省宜宾市高县、珙县，以及位于芒市和沛县的项目。", true, true),
            vec!["四川省宜宾市高县", "珙县", "芒市", "沛县"]
        );
        assert_eq!(
            hits_with_merge("四川省宜宾市高县、珙县，以及位于芒市和沛县的项目。", true, true, false),
            vec!["四川省", "宜宾市", "高县", "珙县", "芒市", "沛县"]
        );
    }

    #[test]
    fn merges_strictly_descending_adjacent_regions_and_preserves_boundaries() {
        // Feedback #32 primary cases
        assert_eq!(hits("永仁县莲池乡", true, true), vec!["永仁县莲池乡"]);
        assert_eq!(hits_with_merge("永仁县莲池乡", true, true, false), vec!["永仁县", "莲池乡"]);
        assert_eq!(hits("昆明市官渡区", true, true), vec!["昆明市官渡区"]);
        assert_eq!(
            hits("云南省楚雄彝族自治州永仁县莲池乡", true, true),
            vec!["云南省楚雄彝族自治州永仁县莲池乡"]
        );
        // Prefecture-level city (L2) + county-level city (L3) + town (L4)
        assert_eq!(
            hits("江苏省苏州市昆山市花桥镇", true, true),
            vec!["江苏省苏州市昆山市花桥镇"]
        );
        // Municipality (L1) + district (L3) + subdistrict (L4)
        assert_eq!(
            hits("北京市朝阳区三里屯街道", true, true),
            vec!["北京市朝阳区三里屯街道"]
        );
        // Parallel same-level regions must NOT merge
        assert_eq!(hits("永仁县南华县", true, true), vec!["永仁县", "南华县"]);
        assert_eq!(hits("昆明市曲靖市", true, true), vec!["昆明市", "曲靖市"]);
        assert_eq!(hits("北京市上海市", true, true), vec!["北京市", "上海市"]);
        // Reverse order must NOT merge
        assert_eq!(hits("莲池乡永仁县", true, true), vec!["莲池乡", "永仁县"]);
        // Punctuation-separated must NOT merge
        assert_eq!(hits("昆明市、官渡区", true, true), vec!["昆明市", "官渡区"]);
        // Prefecture-level city (L2) + county/district starting with 镇/市/乡 (e.g. 镇雄县, 市中区)
        assert_eq!(
            hits("云南省昭通市镇雄县、山东省济南市市中区、山西省临汾市乡宁县", true, true),
            vec!["云南省昭通市镇雄县", "山东省济南市市中区", "山西省临汾市乡宁县"]
        );
        // Compound region bounds check
        assert_eq!(region_admin_level_bounds("云南省昆明市"), Some((1, 2)));
        assert_eq!(region_admin_level_bounds("楚雄彝族自治州永仁县"), Some((2, 3)));
        assert_eq!(region_admin_level_bounds("华东"), None);
        // Partial whitelist prevents merging with whitelisted parent
        let mut wl = HashSet::new();
        wl.insert("永仁县".to_string());
        let found: Vec<String> = find_region_spans(
            "永仁县莲池乡",
            RegionRuleOptions {
                admin: true,
                town: true,
                merge_adjacent: true,
            },
            &wl,
        )
        .into_iter()
        .map(|s| s.text)
        .collect();
        assert_eq!(found, vec!["莲池乡"]);
    }

    #[test]
    fn merges_region_org_suffixes_longest_first_and_respects_guards() {
        let text = "云南省人民政府办公厅、永仁县财政局办公室、昆明市企业代表、云南省银行从业协会";
        let base = find_region_spans(
            text,
            RegionRuleOptions {
                admin: true,
                town: true,
                merge_adjacent: true,
            },
            &HashSet::new(),
        );
        let merged = merge_region_org_suffix_spans(text, base, &HashSet::new());
        let summary: Vec<(&str, EntityCategory)> = merged
            .iter()
            .map(|s| (s.text.as_str(), s.category))
            .collect();
        assert_eq!(
            summary,
            vec![
                ("云南省人民政府办公厅", EntityCategory::Org),
                ("永仁县财政局办公室", EntityCategory::Org),
                ("昆明市", EntityCategory::Region),
                ("云南省", EntityCategory::Region),
            ]
        );

        // Whitelist blocks full-org, cross-boundary, and extending entries, but allows bare-suffix entries.
        let wl_full: HashSet<String> = ["北京市人民政府".to_string()].into_iter().collect();
        let wl_text = "北京市人民政府";
        let wl_base = find_region_spans(
            wl_text,
            RegionRuleOptions {
                admin: true,
                town: true,
                merge_adjacent: true,
            },
            &HashSet::new(),
        );
        let wl_merged = merge_region_org_suffix_spans(wl_text, wl_base, &wl_full);
        assert_eq!(wl_merged[0].category, EntityCategory::Region);
        assert_eq!(wl_merged[0].text, "北京市");

        let wl_suf: HashSet<String> = ["人民政府".to_string(), "发改委".to_string(), "国资委".to_string()]
            .into_iter()
            .collect();
        let wl_merged_suf = merge_region_org_suffix_spans(
            wl_text,
            find_region_spans(
                wl_text,
                RegionRuleOptions {
                    admin: true,
                    town: true,
                    merge_adjacent: true,
                },
                &HashSet::new(),
            ),
            &wl_suf,
        );
        assert_eq!(wl_merged_suf[0].category, EntityCategory::Org);
        assert_eq!(wl_merged_suf[0].text, "北京市人民政府");

        let wl_cross_text = "丽江市宁蒗彝族自治县财政局";
        let wl_cross: HashSet<String> = ["宁蒗彝族自治县财政局".to_string()].into_iter().collect();
        let wl_merged_cross = merge_region_org_suffix_spans(
            wl_cross_text,
            find_region_spans(
                wl_cross_text,
                RegionRuleOptions {
                    admin: true,
                    town: true,
                    merge_adjacent: true,
                },
                &HashSet::new(),
            ),
            &wl_cross,
        );
        assert_eq!(wl_merged_cross[0].category, EntityCategory::Region);
        assert_eq!(wl_merged_cross[0].text, "丽江市宁蒗彝族自治县");

        let wl_ext_text = "永仁县财政局驻村工作队";
        let wl_ext: HashSet<String> = ["财政局驻村工作队".to_string()].into_iter().collect();
        let wl_merged_ext = merge_region_org_suffix_spans(
            wl_ext_text,
            find_region_spans(
                wl_ext_text,
                RegionRuleOptions {
                    admin: true,
                    town: true,
                    merge_adjacent: true,
                },
                &HashSet::new(),
            ),
            &wl_ext,
        );
        assert_eq!(wl_merged_ext[0].category, EntityCategory::Region);
        assert_eq!(wl_merged_ext[0].text, "永仁县");

        // Adjacent dict/model Org suffix inside matched suffix is absorbed; non-suffix company is not.
        let adj_text = "永仁县审计局、赴云南省华东能源集团有限公司调研";
        let mut adj_spans = find_region_spans(
            adj_text,
            RegionRuleOptions {
                admin: true,
                town: true,
                merge_adjacent: true,
            },
            &HashSet::new(),
        );
        let audit_start = adj_text.find("审计局").unwrap();
        let comp_start = adj_text.find("华东能源集团有限公司").unwrap();
        adj_spans.push(Span {
            start: audit_start,
            end: audit_start + "审计局".len(),
            text: "审计局".to_string(),
            category: EntityCategory::Org,
            custom_code: None,
            source: MatchSource::Dict,
            confidence: None,
        });
        adj_spans.push(Span {
            start: comp_start,
            end: comp_start + "华东能源集团有限公司".len(),
            text: "华东能源集团有限公司".to_string(),
            category: EntityCategory::Org,
            custom_code: None,
            source: MatchSource::Dict,
            confidence: None,
        });
        adj_spans.sort_by_key(|s| s.start);
        let adj_merged = merge_region_org_suffix_spans(adj_text, adj_spans, &HashSet::new());
        let adj_summary: Vec<(&str, EntityCategory, MatchSource)> = adj_merged
            .iter()
            .map(|s| (s.text.as_str(), s.category, s.source))
            .collect();
        assert_eq!(
            adj_summary,
            vec![
                ("永仁县审计局", EntityCategory::Org, MatchSource::Dict),
                ("云南省", EntityCategory::Region, MatchSource::Regex),
                ("华东能源集团有限公司", EntityCategory::Org, MatchSource::Dict),
            ]
        );
    }

    #[test]
    fn covers_feedback_60_named_communities_and_multi_ethnic_townships() {
        assert_eq!(
            hits("彝海街道小河口社区", true, true),
            vec!["彝海街道小河口社区"]
        );
        assert_eq!(
            hits_with_merge("彝海街道小河口社区", true, true, false),
            vec!["彝海街道", "小河口社区"]
        );
        assert_eq!(hits("走访小河口社区群众", true, true), vec!["小河口社区"]);
        assert_eq!(hits("湾碧傣族傈僳族乡", true, true), vec!["湾碧傣族傈僳族乡"]);
        let fp = "开源社区、开发者社区、技术社区、城市社区、农村社区、老旧社区、智慧社区、示范社区、推进社区治理。";
        assert!(
            hits(fp, true, true).is_empty(),
            "generic community phrases must not false-positive"
        );
    }

    #[test]
    fn canonical_region_atom_key_covers_all_30_autonomous_prefectures() {
        let mut fulls: Vec<&str> = CN_ADMIN_REGIONS_RAW
            .lines()
            .filter(|l| l.ends_with("自治州"))
            .collect();
        fulls.sort();
        assert_eq!(fulls.len(), 30, "expected 30 autonomous prefectures");
        for full in fulls {
            let short = AUTONOMOUS_PREFECTURE_ALIASES
                .iter()
                .find(|&&(f, _)| f == full)
                .map(|&(_, s)| s)
                .unwrap_or_else(|| panic!("missing alias for {full}"));
            assert_eq!(canonical_region_atom_key(full), short);
            assert_eq!(canonical_region_atom_key(short), short);
        }
        assert_eq!(canonical_region_atom_key("楚雄彝族自治州"), "楚雄州");
        assert_eq!(canonical_region_atom_key("楚雄州"), "楚雄州");
        assert_eq!(canonical_region_atom_key("云南省"), "云南省");
    }
}
