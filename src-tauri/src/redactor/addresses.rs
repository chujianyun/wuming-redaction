//! Deterministic L2 Chinese address & residential/building compound recognizer (Feedback #64).
//!
//! Two-channel layered architecture:
//! - Channel A1: Road + house number (+ optional attached named compound + optional building/unit/room),
//!   e.g. `团山路198号龙和小区`, `文三路388号3号楼`, `和平街12号`, `文三路388号翠湖花园3栋2单元501室`.
//! - Channel A2: Named building/compound + explicit building/unit/floor/room cue,
//!   e.g. `天河小区4号楼5单元1201室`, `建国大厦A座1201室`, `软件园区2期3栋401室`.
//! - Channel B: Standalone Tier-1A / Tier-1B named residential or building compounds without unit numbers,
//!   e.g. `龙和小区`, `翠湖花园`, `星光大厦`, `明湖公寓`, `锦绣佳苑`, protected by lead trimming,
//!   `'和'`-in-name preservation, and suffix-specific generic stopword lists.
//!   High-ambiguity Tier-2 tails (`苑`/`府`/`城`/`里`/`院`/`中心`/`园区`/`写字楼`) are strictly
//!   excluded from standalone Channel B and only match via Channel A1/A2.
//!
//! Post-merge: `merge_adjacent_region_address_spans` merges strictly adjacent `Region + Address`
//! (e.g. `大洋市彝海街道` + `团山路198号龙和小区` -> `大洋市彝海街道团山路198号龙和小区`) when
//! `region_merge_adjacent` is enabled.
//!
//! Strictly mirrored 1:1 in `src/utils/addressRules.ts`.

use crate::domain::{EntityCategory, MatchSource, Span};
use crate::redactor::regions::find_whitelist_ranges;
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

const TIER1A_SUFFIXES: &[&str] = &[
    "住宅小区",
    "小区",
    "佳苑",
    "嘉苑",
    "雅苑",
    "丽苑",
    "锦苑",
    "公馆",
    "华府",
    "名邸",
];

const ALL_BUILDING_HEADS: &[&str] = &[
    "住宅小区", "写字楼", "大厦", "大楼", "小区", "社区", "花园", "家园", "公寓", "广场",
    "中心", "园区", "新村", "山庄", "公馆", "华府", "名邸", "佳苑", "嘉苑", "雅苑",
    "丽苑", "锦苑", "苑", "府", "城", "里", "院",
];

const BUILDING_UNIT_CUES: &[&str] = &[
    "号楼", "号院", "栋", "幢", "座", "单元", "层", "楼", "室", "F", "f",
];

/// Administrative region endings used to trim leading L1-L5 region prefixes from an address body
/// (only when the prefix before the ending has >= 2 Han chars, e.g. `大洋市`, `彝海街道`, `西湖区`).
const REGION_BOUNDARY_SUFFIXES: &[&str] = &[
    "街道办事处", "特别行政区", "民族乡", "民族镇", "自治州", "自治县", "自治旗",
    "高新区", "经开区", "开发区", "示范区", "保税区", "自贸区", "新区",
    "街道", "社区", "苏木", "省", "市", "州", "盟", "区", "县", "旗", "镇", "乡", "村",
];

/// Single-char delimiters/prepositions that never start a proper address/compound stem.
/// Deliberately omits `'和'` (handled contextually so `龙和小区`/`和平花园` stay intact) and `'把'`.
const ADDRESS_HARD_DELIMS: &[char] = &[
    '的', '地', '得', '之', '了', '着', '过', '在', '到', '赴', '从', '自', '于', '往', '经',
    '由', '及', '与', '或', '等', '对', '向', '将', '沿', '至', '为', '是', '有', '无', '被',
    '让', '给', '替', '按', '照', '据', '凭', '靠', '因', '以', '而', '且', '但', '却', '若',
    '如', '则', '便', '就', '都', '也', '还', '再', '又', '更', '最', '很', '太', '已', '曾',
    '正', '拟', '要', '需', '应', '须', '可', '能', '会', '请', '住', '寄', '送',
];

const ADDRESS_LEAD_CUES: &[&str] = &[
    "交货地址", "收货地址", "联系地址", "通讯地址", "注册地址", "办公地址", "家庭住址", "居住地址",
    "办公地在", "坐落于", "居住在", "步行可达", "地址", "住址", "位于", "设在", "地处", "入住",
    "搬至", "迁至", "迁入", "移至", "送至", "寄至", "寄到", "送到", "前往", "走进", "来到",
    "回到", "奔赴", "到达", "抵达", "经过", "途经", "途径", "来自", "走访", "调研", "考察",
    "慰问", "帮扶", "覆盖", "包括", "包含", "涉及", "涵盖", "改造", "整治", "提升", "升级",
    "推进", "推动", "建设", "打造", "完善", "加强", "开展", "组织", "举办", "召开", "管理",
    "服务", "治理", "靠近", "毗邻", "紧邻", "邻近", "距离", "可达", "围绕", "关于", "依托",
    "立足", "面向", "结合", "联合", "以及", "或者", "还有", "同时", "其中", "目前", "新增",
    "新建", "原有", "现有", "既有", "交付", "送达", "发货", "抄送", "报送",
];

/// Second characters of well-known Chinese proper names/compounds starting with `'和'`
/// (e.g. `和平花园`, `和谐小区`, `和顺佳苑`, `和润公馆`), protected from leading `'和'` stripping.
const HE_NAME_SECOND_CHARS: &[char] = &[
    '平', '谐', '顺', '安', '瑞', '康', '泰', '悦', '美', '信', '鸣', '润', '风', '馨',
    '畅', '熙', '乐', '光', '宁', '盛',
];

/// Grassroots public institution tails immediately following a compound name (`龙和小区居委会`).
/// Yielding to `public_org.rs` allows the full phrase to become a unified `Org` token (`〔企XX〕居委会`).
const ORG_TAIL_YIELD: &[&str] = &[
    "居民委员会",
    "村民委员会",
    "居委会",
    "村委会",
    "党支部",
    "党总支",
];

/// Generic modifiers shared across residential/building suffixes.
const COMMON_GENERIC_STEMS: &[&str] = &[
    "本", "该", "某", "各", "此", "其", "这", "那", "一", "两", "几", "多", "大", "小", "新", "老", "旧",
    "老旧", "新建", "既有", "原有", "现有", "未来", "现代", "传统", "特色", "精品", "高档", "高端",
    "普通", "一般", "大型", "小型", "中型", "周边", "附近", "相邻", "邻近", "相关", "有关", "所在",
    "所属", "下属", "辖区", "各类", "各大", "各个", "多个", "部分", "所有", "全部", "整个", "全区",
    "全市", "全县", "全省", "全国", "国际", "全球", "城市", "城镇", "农村", "乡村", "城乡", "基层",
    "示范", "试点", "重点", "核心", "文明", "平安", "幸福", "和谐", "健康", "美丽", "绿色", "低碳",
    "生态", "智慧", "数字", "智能", "花园式", "封闭", "开放", "开放式", "标准", "标准化", "规范",
    "规范化", "优质", "先进", "优秀", "星级", "便民", "公共", "私人", "私家", "公办", "民办",
    "改造", "整治", "提升", "升级", "建设", "规划", "管理", "服务", "治理", "配套", "环境", "设施",
    "安全", "消防", "卫生", "绿化", "停车", "供暖", "供电", "供水", "管网", "物业", "业主", "居民",
    "小区", "社区", "村居", "党群", "综治", "政务", "医保",
    "完善", "推进", "推动", "加强", "开展", "打造", "构建", "优化", "深化", "落实", "创新", "探索",
    "融入", "发展", "促进", "支持", "鼓励", "引导", "覆盖", "包括", "包含", "涉及", "涵盖",
];

const XIAOQU_STOP_STEMS: &[&str] = &[
    "住宅", "商品房", "商品", "安置", "回迁", "保障", "保障性", "廉租", "公租", "经适", "经济适用",
    "拆迁", "涉农", "无物业", "弃管", "老旧住宅", "居民住宅", "高层住宅", "多层住宅", "别墅",
    "生活", "居住", "家属", "宿舍", "单位", "棚改", "农转非",
];

const HUAYUAN_STOP_STEMS: &[&str] = &[
    "空中", "屋顶", "楼顶", "阳台", "庭院", "秘密", "玫瑰", "牡丹", "樱花", "月季", "郁金香",
    "植物", "湿地", "街头", "街角", "口袋", "袖珍", "迷你", "室内", "室外", "后", "前", "中",
    "百", "御", "大", "小",
];

const JIAYUAN_STOP_STEMS: &[&str] = &[
    "精神", "共同", "美好", "温馨", "温暖", "网上", "网络", "虚拟", "地球", "人类", "自然",
    "农民", "职工", "青年", "儿童", "老人", "老年", "党员", "群众", "干部", "文化", "音乐",
    "书香", "梦想", "心灵", "灵魂", "希望", "快乐", "爱心",
];

const GONGYU_STOP_STEMS: &[&str] = &[
    "单身", "酒店", "酒店式", "服务", "服务式", "人才", "青年", "长租", "短租", "白领", "蓝领",
    "老年", "养老", "学生", "大学", "研究生", "留学生", "职工", "员工", "教师", "专家", "博士",
    "精装", "简装", "商务", "合租", "群租", "产权", "商住", "loft", "复式", "跃层", "品牌",
];

const DASHA_STOP_STEMS: &[&str] = &[
    "办公", "商务", "综合", "写字", "摩天", "高楼", "高层", "超高层", "金融", "商业", "百货",
    "主体", "主", "副", "综合办公", "行政办公", "科研", "研发", "实验", "教学", "门诊", "住院",
    "急救", "科技", "信息", "通信", "电信", "邮政", "广电", "新闻", "传媒",
];

const GUANGCHANG_STOP_STEMS: &[&str] = &[
    "商业", "文化", "市民", "中心", "购物", "休闲", "体育", "健身", "运动", "音乐", "喷泉",
    "车站", "站前", "地下", "露天", "街心", "城市", "人民", "法治", "科普", "党建", "新时代",
    "主题", "下沉", "下沉式", "商业综合", "美食", "娱乐", "演艺", "活动", "集散", "停车",
];

const XINCUN_STOP_STEMS: &[&str] = &[
    "社会主义", "主义", "移民", "易地搬迁", "搬迁", "扶贫", "小康", "美丽乡村", "新农村", "农业",
    "渔业", "牧业", "林场", "农场",
];

const SHANZHUANG_STOP_STEMS: &[&str] = &[
    "农家", "农家乐", "休闲", "度假", "避暑", "温泉", "旅游", "康养", "生态旅游", "森林", "山水",
];

struct AddressMatchers {
    road_re: Regex,
    building_unit_re: Regex,
    standalone_tier1_suffix_re: Regex,
}

fn matchers() -> &'static AddressMatchers {
    static M: OnceLock<AddressMatchers> = OnceLock::new();
    M.get_or_init(|| {
        let re = |s: &str| Regex::new(s).expect("valid address regex");
        AddressMatchers {
            // Channel A1: road + number (+ optional attached named compound + optional building/unit/room)
            road_re: re(
                r"[\u{4e00}-\u{9fa5}]{1,20}(?:路|街|大道|巷|弄|胡同)[0-9]{1,5}(?:-[0-9]{1,4})?(?:号院|号|弄)(?:附[0-9]{1,4}号)?(?:[\u{4e00}-\u{9fa5}]{2,10}?(?:住宅小区|写字楼|小区|花园|家园|公寓|大厦|大楼|广场|新村|山庄|公馆|华府|名邸|佳苑|嘉苑|雅苑|丽苑|锦苑|园区|中心|苑|府|城|里|院))?(?:[ ]?(?:[0-9]{1,5}|[A-Za-z][0-9A-Za-z]?)(?:-[0-9A-Za-z]{1,4})?(?:期|区|号院|号楼|栋|幢|座|单元|层|楼|F|f|室|号)){0,5}",
            ),
            // Channel A2: named compound/building + explicit unit/floor/room cue
            building_unit_re: re(
                r"[\u{4e00}-\u{9fa5}]{2,20}?(?:住宅小区|写字楼|大厦|大楼|小区|社区|花园|家园|公寓|广场|中心|园区|新村|山庄|公馆|华府|名邸|佳苑|嘉苑|雅苑|丽苑|锦苑|苑|府|城|里|院)(?:[ ]?(?:[0-9]{1,5}|[A-Za-z][0-9A-Za-z]?)(?:-[0-9A-Za-z]{1,4})?(?:期|区|号院|号楼|栋|幢|座|单元|层|楼|F|f|室|号)){1,5}",
            ),
            // Channel B: left-to-right suffix scanner so `翠湖花园和星光大厦` never greedily swallows `花园`
            standalone_tier1_suffix_re: re(
                r"住宅小区|小区|佳苑|嘉苑|雅苑|丽苑|锦苑|公馆|华府|名邸|花园|家园|公寓|大厦|大楼|新村|山庄|广场",
            ),
        }
    })
}

fn is_han(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

fn overlaps_any(range: (usize, usize), claimed: &[(usize, usize)]) -> bool {
    claimed.iter().any(|&(s, e)| !(range.1 <= s || range.0 >= e))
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

fn inside_whitelist(start: usize, end: usize, wl_ranges: &[(usize, usize)]) -> bool {
    wl_ranges.iter().any(|&(ws, we)| ws <= start && end <= we)
}

fn strip_suffix_from<'a>(val: &'a str, suffixes: &[&'static str]) -> Option<(&'a str, &'static str)> {
    for &suf in suffixes {
        if let Some(stem) = val.strip_suffix(suf) {
            return Some((stem, suf));
        }
    }
    None
}

/// Trims leading administrative region prefixes, sentence delimiters, and verb/preposition cues
/// from `text[raw_start..body_end]` while preserving at least `min_left` Han characters.
/// Handles `'和'` contextually so names like `龙和小区` / `和平花园` stay intact while
/// `翠湖花园和星光大厦` strips the conjunction `'和'` before `星光`.
pub(crate) fn trim_address_lead(
    text: &str,
    raw_start: usize,
    body_end: usize,
    min_left: usize,
) -> usize {
    let mut start = raw_start;

    loop {
        let prev_start = start;

        // 1. Cut after leading administrative region suffixes (e.g. `大洋市`, `彝海街道`, `西湖区`)
        //    only when at least 2 Han chars precede the region suffix and >= min_left remain.
        let body = &text[start..body_end];
        let mut region_cut: Option<usize> = None;
        for &suf in REGION_BOUNDARY_SUFFIXES {
            for (pos, _) in body.match_indices(suf) {
                let prefix_chars = body[..pos].chars().count();
                let after = pos + suf.len();
                let rest_chars = body[after..].chars().count();
                if prefix_chars >= 2 && rest_chars >= min_left {
                    region_cut = Some(region_cut.map_or(after, |best| best.max(after)));
                }
            }
        }
        if let Some(cut) = region_cut {
            start += cut;
            continue;
        }

        // 2. Strip multi-char verb/preposition cues BEFORE single-char delims so `步行可达`
        //    is stripped whole rather than splitting on `可` and leaving `达`.
        let body = &text[start..body_end];
        let mut cue_cut: Option<usize> = None;
        for &cue in ADDRESS_LEAD_CUES {
            if let Some(pos) = body.rfind(cue) {
                let after = pos + cue.len();
                if body[after..].chars().count() >= min_left {
                    cue_cut = Some(cue_cut.map_or(after, |best| best.max(after)));
                }
            }
        }
        if let Some(cut) = cue_cut {
            start += cut;
            continue;
        }

        // 3. Cut after the rightmost hard single-char delimiter while leaving >= min_left chars.
        let body = &text[start..body_end];
        let mut delim_cut: Option<usize> = None;
        for (idx, ch) in body.char_indices() {
            if ADDRESS_HARD_DELIMS.contains(&ch) {
                let after = idx + ch.len_utf8();
                if body[after..].chars().count() >= min_left {
                    delim_cut = Some(after);
                }
            }
        }
        if let Some(cut) = delim_cut {
            start += cut;
            continue;
        }

        // 4. Contextual `'和'` conjunction trimming:
        //    Only strip `'和'` when at least `min_left` chars remain after it AND the following
        //    character is NOT a known proper-name morpheme (`和平`/`和谐`/`和顺`...).
        let body = &text[start..body_end];
        let mut he_cut: Option<usize> = None;
        for (idx, _) in body.rmatch_indices('和') {
            let after = idx + '和'.len_utf8();
            let rest = &body[after..];
            let starts_brand = rest
                .chars()
                .next()
                .is_some_and(|c| HE_NAME_SECOND_CHARS.contains(&c));
            if !starts_brand && rest.chars().count() >= min_left {
                he_cut = Some(after);
                break;
            }
        }
        if let Some(cut) = he_cut {
            start += cut;
            continue;
        }

        if start == prev_start {
            break;
        }
    }

    start
}

fn suffix_specific_stops(suffix: &str) -> &'static [&'static str] {
    match suffix {
        "住宅小区" | "小区" => XIAOQU_STOP_STEMS,
        "花园" => HUAYUAN_STOP_STEMS,
        "家园" => JIAYUAN_STOP_STEMS,
        "公寓" => GONGYU_STOP_STEMS,
        "大厦" | "大楼" => DASHA_STOP_STEMS,
        "广场" => GUANGCHANG_STOP_STEMS,
        "新村" => XINCUN_STOP_STEMS,
        "山庄" => SHANZHUANG_STOP_STEMS,
        _ => &[],
    }
}

fn is_generic_compound_stem(stem: &str, suffix: &str) -> bool {
    if stem.is_empty() {
        return true;
    }
    if COMMON_GENERIC_STEMS
        .iter()
        .any(|&stop| stem == stop || stem.ends_with(stop))
    {
        return true;
    }
    let extra = suffix_specific_stops(suffix);
    extra.iter().any(|&stop| stem == stop || stem.ends_with(stop))
}

/// Validates an optional attached compound tail right after a road house number,
/// e.g. `198号` + `龙和小区` (valid) vs `198号` + `附近住宅小区` (invalid — truncate at `198号`).
fn trim_invalid_attached_compound(matched: &str, num_end_rel: usize) -> usize {
    let after_num = &matched[num_end_rel..];
    if after_num.is_empty() {
        return matched.len();
    }
    // Find where unit/digit/letter suffix starts (if any) after the attached compound.
    let unit_rel = after_num
        .find(|c: char| c.is_ascii_alphanumeric() || c == ' ')
        .unwrap_or(after_num.len());
    let compound_part = &after_num[..unit_rel];
    if compound_part.is_empty() {
        return matched.len();
    }
    let Some((stem, suf)) = strip_suffix_from(compound_part, ALL_BUILDING_HEADS) else {
        return num_end_rel;
    };
    let stem_chars = stem.chars().count();
    let has_delim_or_cue = stem.chars().any(|c| ADDRESS_HARD_DELIMS.contains(&c))
        || ADDRESS_LEAD_CUES.iter().any(|cue| stem.contains(cue));
    if !(2..=6).contains(&stem_chars) || has_delim_or_cue || is_generic_compound_stem(stem, suf) {
        return num_end_rel;
    }
    matched.len()
}

fn find_road_number_end_rel(matched: &str) -> Option<usize> {
    let first_digit = matched.find(|c: char| c.is_ascii_digit())?;
    let rest = &matched[first_digit..];
    // Match `[0-9]{1,5}(?:-[0-9]{1,4})?(?:号院|号|弄)(?:附[0-9]{1,4}号)?`
    static NUM_RE: OnceLock<Regex> = OnceLock::new();
    let re = NUM_RE.get_or_init(|| {
        Regex::new(r"^[0-9]{1,5}(?:-[0-9]{1,4})?(?:号院|号|弄)(?:附[0-9]{1,4}号)?").unwrap()
    });
    let m = re.find(rest)?;
    Some(first_digit + m.end())
}

pub fn find_address_spans(text: &str, whitelist: &HashSet<String>) -> Vec<Span> {
    let m = matchers();
    let wl_ranges = find_whitelist_ranges(text, whitelist);
    let mut spans: Vec<Span> = Vec::new();
    let mut claimed: Vec<(usize, usize)> = Vec::new();

    // Channel A1: Road + house number (+ optional attached named compound + optional unit/room)
    for mat in m.road_re.find_iter(text) {
        let mut end = mat.end();
        let raw_slice = &text[mat.start()..end];
        let Some(first_digit_rel) = raw_slice.find(|c: char| c.is_ascii_digit()) else {
            continue;
        };
        // Trim invalid attached compound (e.g. `198号附近住宅小区` -> `198号`).
        if let Some(num_end_rel) = find_road_number_end_rel(raw_slice) {
            let valid_len = trim_invalid_attached_compound(raw_slice, num_end_rel);
            end = mat.start() + valid_len;
        }
        // Yield if the compound tail is immediately followed by a grassroots org (`龙和小区居委会`).
        let after_end = &text[end..];
        if ORG_TAIL_YIELD.iter().any(|t| after_end.starts_with(t)) {
            if let Some(num_end_rel) = find_road_number_end_rel(&text[mat.start()..end]) {
                if mat.start() + num_end_rel < end {
                    end = mat.start() + num_end_rel;
                }
            }
        }

        let road_end = mat.start() + first_digit_rel;
        let start = trim_address_lead(text, mat.start(), road_end, 2);
        let road_name_chars = text[start..road_end].chars().count();
        if road_name_chars < 2 || start >= end || overlaps_any((start, end), &claimed) {
            continue;
        }
        let val = &text[start..end];
        if whitelist.contains(val) || inside_whitelist(start, end, &wl_ranges) {
            claimed.push((start, end));
            continue;
        }
        claimed.push((start, end));
        spans.push(Span {
            start,
            end,
            text: val.to_string(),
            category: EntityCategory::Address,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        });
    }

    // Channel A2: Named building/compound + explicit unit/floor/room cue
    for mat in m.building_unit_re.find_iter(text) {
        let mut start = clamp_start_after_claimed(mat.start(), mat.end(), &claimed);
        let end = mat.end();
        if start >= end || overlaps_any((start, end), &claimed) {
            continue;
        }
        let slice = &text[start..end];
        let Some(unit_rel) = slice.find(|c: char| c.is_ascii_alphanumeric()) else {
            continue;
        };
        let unit_suffix = &slice[unit_rel..];
        if !BUILDING_UNIT_CUES.iter().any(|cue| unit_suffix.contains(cue)) {
            continue;
        }
        let head_end = start + unit_rel;
        start = trim_address_lead(text, start, head_end, 3);
        let head = text[start..head_end].trim();
        let Some((stem, suf)) = strip_suffix_from(head, ALL_BUILDING_HEADS) else {
            continue;
        };
        let stem_chars = stem.chars().count();
        if stem_chars < 2
            || stem_chars > 8
            || is_generic_compound_stem(stem, suf)
            || overlaps_any((start, end), &claimed)
        {
            continue;
        }
        let val = &text[start..end];
        if whitelist.contains(val) || inside_whitelist(start, end, &wl_ranges) {
            claimed.push((start, end));
            continue;
        }
        claimed.push((start, end));
        spans.push(Span {
            start,
            end,
            text: val.to_string(),
            category: EntityCategory::Address,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        });
    }

    // Channel B: Standalone Tier-1A + Tier-1B named residential/building compounds
    // Scan suffixes left-to-right and walk backwards over contiguous Han characters (up to 16)
    // so adjacent compounds (`翠湖花园和星光大厦`) never greedily swallow each other.
    for suf_mat in m.standalone_tier1_suffix_re.find_iter(text) {
        let body_end = suf_mat.start();
        let end = suf_mat.end();
        let suf = suf_mat.as_str();
        if overlaps_any((body_end, end), &claimed) {
            continue;
        }
        // Yield to `public_org.rs` for grassroots orgs like `龙和小区居委会`.
        let after_end = &text[end..];
        if ORG_TAIL_YIELD.iter().any(|t| after_end.starts_with(t)) {
            continue;
        }
        let mut raw_start = body_end;
        for (count, (idx, ch)) in text[..body_end].char_indices().rev().enumerate() {
            if count >= 16 || !is_han(ch) {
                break;
            }
            raw_start = idx;
        }
        raw_start = clamp_start_after_claimed(raw_start, end, &claimed);
        if raw_start >= body_end {
            continue;
        }
        // Check generic stopword on raw pre-trim stem first so compound generic nouns like
        // `社会主义新村` are blocked before single-char delimiter splitting (`会`).
        let raw_stem = &text[raw_start..body_end];
        if is_generic_compound_stem(raw_stem, suf) {
            continue;
        }
        let max_stem_chars = if TIER1A_SUFFIXES.contains(&suf) { 6 } else { 5 };
        let start = trim_address_lead(text, raw_start, body_end, 2);
        let stem = &text[start..body_end];
        let stem_chars = stem.chars().count();
        if !(2..=max_stem_chars).contains(&stem_chars)
            || is_generic_compound_stem(stem, suf)
            || overlaps_any((start, end), &claimed)
        {
            continue;
        }
        let val = &text[start..end];
        if whitelist.contains(val) || inside_whitelist(start, end, &wl_ranges) {
            claimed.push((start, end));
            continue;
        }
        claimed.push((start, end));
        spans.push(Span {
            start,
            end,
            text: val.to_string(),
            category: EntityCategory::Address,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        });
    }

    spans.sort_by_key(|s| s.start);
    spans
}

/// Post-merge pass run after `resolve_public_org_spans` when `config.region_merge_adjacent` is on.
/// Merges strictly adjacent:
/// - `Region + Address` (e.g. `大洋市彝海街道` + `团山路198号龙和小区` -> `大洋市彝海街道团山路198号龙和小区`)
/// - `Address + Address` (e.g. Dict `团山路198号` + Regex `龙和小区` -> `团山路198号龙和小区`)
/// Preserves custom tags, punctuation/whitespace/whitelist gaps, and `Org` boundaries.
pub fn merge_adjacent_region_address_spans(text: &str, spans: Vec<Span>) -> Vec<Span> {
    if spans.len() < 2 {
        return spans;
    }
    let mut iter = spans.into_iter();
    let mut merged = Vec::with_capacity(iter.len() + 1);
    let mut current = iter.next().unwrap();

    for next in iter {
        let can_merge = current.end == next.start
            && current.custom_code.is_none()
            && next.custom_code.is_none()
            && next.category == EntityCategory::Address
            && matches!(
                current.category,
                EntityCategory::Region | EntityCategory::Address
            );

        if can_merge {
            current.end = next.end;
            current.text = text[current.start..current.end].to_string();
            current.category = EntityCategory::Address;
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
        } else {
            merged.push(current);
            current = next;
        }
    }
    merged.push(current);
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hits(text: &str) -> Vec<String> {
        find_address_spans(text, &HashSet::new())
            .into_iter()
            .map(|s| s.text)
            .collect()
    }

    #[test]
    fn matches_road_compounds_and_standalone_tier1_compounds() {
        assert_eq!(
            hits("大洋市彝海街道团山路198号龙和小区"),
            vec!["团山路198号龙和小区"]
        );
        assert_eq!(
            hits("居住在龙和小区，步行可达翠湖花园和星光大厦。"),
            vec!["龙和小区", "翠湖花园", "星光大厦"]
        );
        assert_eq!(
            hits("位于明湖公寓、锦绣佳苑、碧水公馆、阳光广场与和平花园。"),
            vec!["明湖公寓", "锦绣佳苑", "碧水公馆", "阳光广场", "和平花园"]
        );
        assert_eq!(
            hits("交付至杭州市西湖区文三路388号翠湖花园3栋2单元501室。"),
            vec!["文三路388号翠湖花园3栋2单元501室"]
        );
        assert_eq!(
            hits("住天河小区4号楼5单元1201室，办公地在建国大厦A座1201室，软件园区2期3栋401室。"),
            vec!["天河小区4号楼5单元1201室", "建国大厦A座1201室", "软件园区2期3栋401室"]
        );
    }

    #[test]
    fn blocks_generic_phrases_and_tier2_bare_words() {
        let prose = concat!(
            "推进老旧小区改造，完善住宅小区、新建小区、安置小区、回迁小区、示范小区、周边小区、本小区、该小区、某小区与各小区物业服务。",
            "打造空中花园、屋顶花园、后花园、精神家园、美丽家园、共同家园、单身公寓、酒店式公寓、人才公寓、青年公寓。",
            "严禁在办公大厦、商务大楼、商业广场、文化广场、市民广场、人民广场、社会主义新村、农家山庄违规施工。",
            "数据中心、服务中心、工业园区、科技园区、高端写字楼、大学城、古城、几公里、家里、心里、学院、法院、政府、第12号文件、第一中心1号文件、在小区1栋集合。"
        );
        let found = hits(prose);
        assert!(found.is_empty(), "expected zero false positives, got {found:?}");
    }

    #[test]
    fn yields_to_grassroots_org_suffixes() {
        assert!(hits("龙和小区居委会").is_empty());
        assert!(hits("龙和小区居民委员会").is_empty());
        assert!(hits("龙和小区党支部").is_empty());
        assert_eq!(hits("团山路198号龙和小区居委会"), vec!["团山路198号"]);
    }

    #[test]
    fn trims_invalid_attached_compound_after_road_number() {
        assert_eq!(
            hits("位于团山路198号附近住宅小区改造项目"),
            vec!["团山路198号"]
        );
    }

    #[test]
    fn merges_adjacent_region_and_address_spans() {
        let text = "大洋市彝海街道团山路198号龙和小区";
        let spans = vec![
            Span {
                start: 0,
                end: "大洋市彝海街道".len(),
                text: "大洋市彝海街道".into(),
                category: EntityCategory::Region,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            },
            Span {
                start: "大洋市彝海街道".len(),
                end: text.len(),
                text: "团山路198号龙和小区".into(),
                category: EntityCategory::Address,
                custom_code: None,
                source: MatchSource::Regex,
                confidence: None,
            },
        ];
        let merged = merge_adjacent_region_address_spans(text, spans);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].category, EntityCategory::Address);
        assert_eq!(merged[0].text, text);
    }
}
