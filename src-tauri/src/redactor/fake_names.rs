//! Combinatorial collision-free synthetic Chinese name generator (Feedback #147).
//!
//! When curated handwritten pools are exhausted in large batches (e.g. 1,400+ administrative
//! regions across multiple spreadsheets/documents), this generator seamlessly produces thousands
//! of natural, unambiguous Chinese names while strictly deduplicating against all real
//! county-and-above China administrative region stems (`cn_regions_data.txt`), cross-category
//! pools, and the source corpus.
//!
//! Mirrored 1:1 in `src/utils/fakeNames.ts`.

use std::collections::HashSet;
use std::sync::OnceLock;

const CN_ADMIN_REGIONS_RAW: &str = include_str!("cn_regions_data.txt");

/// Real county-and-above administrative region stems (both full entries and suffix-stripped stems)
/// used to guarantee generated fictional place/brand names never collide with real places.
pub fn real_admin_region_stems() -> &'static HashSet<String> {
    static STEMS: OnceLock<HashSet<String>> = OnceLock::new();
    STEMS.get_or_init(|| {
        const SUFS: &[&str] = &[
            "特别行政区",
            "自治区",
            "自治州",
            "自治县",
            "自治旗",
            "省",
            "市",
            "州",
            "县",
            "区",
            "盟",
            "旗",
        ];
        let mut set = HashSet::with_capacity(6000);
        for raw in CN_ADMIN_REGIONS_RAW.lines() {
            let line = raw.trim();
            if line.is_empty() {
                continue;
            }
            set.insert(line.to_string());
            for &suf in SUFS {
                if let Some(stem) = line.strip_suffix(suf) {
                    if stem.chars().count() >= 2 {
                        set.insert(stem.to_string());
                        break;
                    }
                }
            }
        }
        set
    })
}

pub fn is_real_admin_region_stem(name: &str) -> bool {
    real_admin_region_stems().contains(name)
}

#[derive(Debug, Clone, Copy)]
pub struct NameParts {
    pub heads: &'static str,
    pub middles: &'static str,
    pub tails: &'static str,
}

/// Fictional place morphemes: 72 heads x 56 tails = 4,032 2-char candidates,
/// plus 72 x 24 x 56 = 96,768 3-char candidates.
pub const PLACE_PARTS: NameParts = NameParts {
    heads: "清云青松南东白翠兰锦北枫碧银晨烟霜霁岚秋春苍丹素澄幽静朗明晴霞梅桃杏桐杉樟桑菊鹤鹭雁鸥凤鹿风露星月曦晚初微远浅深寒暖逸轻灵秀雅舒恬旷悠澈湛莹瑶琳",
    middles: "和安平宁清静明朗悠然舒逸雅韵轻柔婉润煦晖晴岚碧翠",
    tails: "澜汀渚岫溪涧湾潭坡谷坞洲川泉壑岭崖峰峦岗坪原野陂塘泽畔岸浦矶滨溟渊澄漪涟泓漾洄沧岚霭霞霓霖霁霏霄羽轩",
};

/// Neutral corporate brand morphemes (industry-neutral, never contains 生物/精密/测绘/科工 etc.).
pub const BRAND_PARTS: NameParts = NameParts {
    heads: "启远瀚澄锦星朗博睿天青恒明盛景清融嘉泰宏领聚卓信瑞安华鸿正鼎祥荣德兴昌永康汇泽耀诚裕丰润达通顺捷宇",
    middles: "华泰安和明远盛达润泽诚兴",
    tails: "明景海观程耀润雅行工岚远德华源通禾和图航力达丰泰宇盛瑞荣昌泽诚捷宏博裕恒顺安康铭晟轩跃驰",
};

/// Neutral public institution / grassroots epithet morphemes.
pub const PUBLIC_ORG_PARTS: NameParts = NameParts {
    heads: "青白翠霜紫玉海银雪金幽碧晴暖星云竹汀苇松柳桂秋兰梅荷枫柏杉桐",
    middles: "清和安宁润泽明朗",
    tails: "桐桦柏枫藤兰棠杉松桂禾荷川阳澜影岸涛香泉韵轩林溪坡坞洲汀",
};

/// Road / street name morphemes.
pub const ROAD_PARTS: NameParts = NameParts {
    heads: "清弘兴建德广育振向迎滨顺福宁致瑞宏通景裕昌永康汇明安泰和盛达",
    middles: "安和平宁康泰",
    tails: "风文业胜安才华阳宾河达康远和兴明民盛宁泽昌顺通泰瑞宏润朗",
};

/// Residential / building compound morphemes.
pub const COMPOUND_PARTS: NameParts = NameParts {
    heads: "景栖望听润瑞御怡书翰澜溪翠梧芳春映临清逸鸿熙风澄锦雅悦星",
    middles: "和雅清润明景",
    tails: "澜云岳风泽景香林湾谷微桐华晖月溪韵禧和雅悦居轩庭阁",
};

/// Natural Chinese surname + given-name morphemes for large batches of persons.
const PERSON_SURNAMES: &str = "林沈顾周许陆苏程秦何宋唐江谢韩傅梁叶方曹彭魏陶姜孟严段邵董任袁施卢夏钟邱邹熊薛雷";
const PERSON_GIVEN_1: &str = "致知明砚景承念书朗思清叙鹤婉沐临晏归长安云令修舒启文星青疏慕鸣";
const PERSON_GIVEN_2: &str = "远微川清行泽安瑶之源和白鸣宁风如舟节曜漪澜起仪怀山德松桐晏";

fn gcd(mut a: usize, mut b: usize) -> usize {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a
}

/// Picks a stride coprime to `modulus` so successive generated names vary both head and tail.
fn coprime_stride(modulus: usize, seed: u64) -> usize {
    if modulus <= 1 {
        return 1;
    }
    let mut step = ((seed as usize) % modulus).max(1) | 1;
    // Favor a medium stride (~37% of modulus) so adjacent outputs don't share head characters.
    step = (step.wrapping_add(modulus * 37 / 100 + 13)) % modulus;
    if step == 0 {
        step = 1;
    }
    while gcd(step, modulus) != 1 {
        step = (step + 1) % modulus;
        if step == 0 {
            step = 1;
        }
    }
    step
}

/// Builds the `index`-th deterministic 2-char (first) or 3-char (overflow) candidate from `parts`.
pub fn build_combinatorial_name(parts: NameParts, seed: u64, index: usize) -> Option<String> {
    let heads: Vec<char> = parts.heads.chars().collect();
    let tails: Vec<char> = parts.tails.chars().collect();
    let two_space = heads.len().checked_mul(tails.len())?;

    if index < two_space {
        let stride = coprime_stride(two_space, seed);
        let offset = (seed as usize) % two_space;
        let slot = (offset + (index % two_space) * stride) % two_space;
        let h = heads[slot / tails.len()];
        let t = tails[slot % tails.len()];
        if h == t {
            return None;
        }
        let mut s = String::with_capacity(6);
        s.push(h);
        s.push(t);
        return Some(s);
    }

    let middles: Vec<char> = parts.middles.chars().collect();
    let three_space = heads
        .len()
        .checked_mul(middles.len())?
        .checked_mul(tails.len())?;
    let idx3 = index - two_space;
    if idx3 >= three_space {
        return None;
    }
    let stride = coprime_stride(three_space, seed.wrapping_mul(31).wrapping_add(7));
    let offset = (seed as usize) % three_space;
    let slot = (offset + (idx3 % three_space) * stride) % three_space;
    let tail_idx = slot % tails.len();
    let rem = slot / tails.len();
    let mid_idx = rem % middles.len();
    let head_idx = rem / middles.len();
    let (h, m, t) = (heads[head_idx], middles[mid_idx], tails[tail_idx]);
    if h == m || m == t || h == t {
        return None;
    }
    let mut s = String::with_capacity(9);
    s.push(h);
    s.push(m);
    s.push(t);
    Some(s)
}

/// Generates the next collision-free combinatorial name starting from `cursor`, updating `cursor`.
pub fn next_combinatorial_name(
    parts: NameParts,
    seed: u64,
    cursor: &mut usize,
    mut is_free: impl FnMut(&str) -> bool,
) -> Option<String> {
    let max_probes = 200_000usize;
    for _ in 0..max_probes {
        let idx = *cursor;
        *cursor += 1;
        let Some(cand) = build_combinatorial_name(parts, seed, idx) else {
            // Check whether space is fully exhausted vs merely skipped a duplicate-char pair.
            let heads_len = parts.heads.chars().count();
            let mids_len = parts.middles.chars().count();
            let tails_len = parts.tails.chars().count();
            let total = heads_len * tails_len + heads_len * mids_len * tails_len;
            if idx >= total {
                return None;
            }
            continue;
        };
        if !is_real_admin_region_stem(&cand) && is_free(&cand) {
            return Some(cand);
        }
    }
    None
}

/// Generates the next collision-free 3-character Chinese person name when `PERSON_POOL` is exhausted.
pub fn next_combinatorial_person(
    seed: u64,
    cursor: &mut usize,
    mut is_free: impl FnMut(&str) -> bool,
) -> Option<String> {
    let surnames: Vec<char> = PERSON_SURNAMES.chars().collect();
    let g1: Vec<char> = PERSON_GIVEN_1.chars().collect();
    let g2: Vec<char> = PERSON_GIVEN_2.chars().collect();
    let total = surnames.len() * g1.len() * g2.len();
    let stride = coprime_stride(total, seed.wrapping_add(17));
    let offset = (seed as usize) % total;

    for _ in 0..50_000usize {
        if *cursor >= total {
            return None;
        }
        let idx = *cursor;
        *cursor += 1;
        let slot = (offset + idx * stride) % total;
        let c2 = g2[slot % g2.len()];
        let rem = slot / g2.len();
        let c1 = g1[rem % g1.len()];
        let sn = surnames[rem / g1.len()];
        if sn == c1 || c1 == c2 || sn == c2 {
            continue;
        }
        let mut given = String::with_capacity(6);
        given.push(c1);
        given.push(c2);
        if is_real_admin_region_stem(&given) {
            continue;
        }
        let mut full = String::with_capacity(9);
        full.push(sn);
        full.push(c1);
        full.push(c2);
        if !is_real_admin_region_stem(&full) && is_free(&full) {
            return Some(full);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_5000_unique_non_real_place_names() {
        let mut cursor = 0usize;
        let mut seen = HashSet::new();
        for _ in 0..5000 {
            let name = next_combinatorial_name(PLACE_PARTS, 42, &mut cursor, |c| !seen.contains(c))
                .expect("should produce at least 5000 unique place names");
            assert!(
                (2..=3).contains(&name.chars().count()),
                "unexpected length for {name}"
            );
            assert!(
                !is_real_admin_region_stem(&name),
                "{name} collided with real region"
            );
            assert!(seen.insert(name.clone()), "duplicate {name}");
        }
    }
}
