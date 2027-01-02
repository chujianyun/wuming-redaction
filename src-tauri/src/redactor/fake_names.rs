//! Endless supply of natural-looking fake names, mirrored 1:1 in `src/utils/fakeNames.ts`.
//!
//! Every source hands out its handwritten pool first, then builds names as `head + middle* + tail`.
//! Heads, middles and tails never share a character (across all sources), so a built name cannot start
//! inside another one, nor be the first half of a longer one. Text that follows a name, digits
//! included, can therefore never change what it restores to.

use crate::redactor::regions::is_admin_region_stem;
use std::collections::HashSet;
use std::sync::OnceLock;

const NATURE_HEADS: &str = "青碧翠星雪霞秋春晨金银紫蓝玉彩芳朝暖";
const NATURE_MIDDLES: &str = "松竹梅兰桂枫柳荷菊桃杏梨莲鹤鹭雁鹿石";
const BRAND_MIDDLES: &str = "元凌嘉联博凯恒华";

/// The characters a built name is made of.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Parts {
    heads: &'static str,
    middles: &'static str,
    tails: &'static str,
    /// Middles in the shortest form: places may be `青溪`, people are always `沈文远`.
    min_middles: u32,
}

pub(crate) const PLACE: Parts =
    Parts { heads: NATURE_HEADS, middles: NATURE_MIDDLES, tails: "溪湾湖潭泉谷岭坡洲桥塘川峰岩滩浦渡坪", min_middles: 0 };
pub(crate) const ROAD: Parts =
    Parts { heads: NATURE_HEADS, middles: NATURE_MIDDLES, tails: "和安宁康泰盛顺兴", min_middles: 0 };
pub(crate) const COMPOUND: Parts =
    Parts { heads: NATURE_HEADS, middles: NATURE_MIDDLES, tails: "庭居台阁轩榭廊", min_middles: 0 };
pub(crate) const PUBLIC_ORG: Parts =
    Parts { heads: NATURE_HEADS, middles: NATURE_MIDDLES, tails: "樱榆槐棠杉柏桦蕾叶禾", min_middles: 0 };
pub(crate) const BRAND: Parts =
    Parts { heads: NATURE_HEADS, middles: BRAND_MIDDLES, tails: "达隆昌鼎信诚源通腾创", min_middles: 0 };
pub(crate) const PROJECT: Parts =
    Parts { heads: NATURE_HEADS, middles: BRAND_MIDDLES, tails: "帆航舟翼帜", min_middles: 0 };
pub(crate) const PERSON: Parts = Parts {
    heads: "沈顾周许陆苏秦何宋唐谢韩傅梁曹彭魏孟严段邵董任袁施卢夏钟邱邹熊薛雷冯邓潘杜戴贺郑吴徐孙罗郭蔡贾丁崔谭廖范汪田姚侯龚常钱万",
    middles: "文思志晓雨子书若知明俊立",
    tails: "远然涵琪杰宇琳怡妍洁飞敏辉彬哲楠悦航峰宁",
    min_middles: 1,
};

fn gcd(a: u64, b: u64) -> u64 {
    if b == 0 { a } else { gcd(b, a % b) }
}

/// The `index`-th built name; consecutive indexes look unrelated. `None` when it repeats a middle.
fn build(parts: Parts, seed: u64, mut index: u64) -> Option<String> {
    let heads: Vec<char> = parts.heads.chars().collect();
    let middles: Vec<char> = parts.middles.chars().collect();
    let tails: Vec<char> = parts.tails.chars().collect();
    let (h, m, t) = (heads.len() as u64, middles.len() as u64, tails.len() as u64);
    let mut count = parts.min_middles;
    let mut size = h * m.pow(count) * t;
    while index >= size {
        index -= size;
        count += 1;
        size *= m;
    }
    let mut stride = size * 5 / 8 + 1;
    while gcd(stride, size) != 1 {
        stride += 1;
    }
    let mut rest = (seed % size + index * stride) % size;
    let tail = tails[(rest % t) as usize];
    rest /= t;
    let head = heads[(rest % h) as usize];
    rest /= h;
    let mut name = String::from(head);
    for _ in 0..count {
        let middle = middles[(rest % m) as usize];
        rest /= m;
        if name.contains(middle) {
            return None;
        }
        name.push(middle);
    }
    name.push(tail);
    Some(name)
}

/// Handwritten names a built one must not contain: `青松` would end early inside `青松溪`.
fn handwritten() -> &'static HashSet<&'static str> {
    static ALL: OnceLock<HashSet<&'static str>> = OnceLock::new();
    ALL.get_or_init(|| crate::redactor::synthetic::handwritten_names().collect())
}

fn contains_known_name(name: &str) -> bool {
    let chars: Vec<(usize, char)> = name.char_indices().collect();
    (0..chars.len()).any(|i| {
        (i + 2..=chars.len()).any(|j| {
            let end = chars.get(j).map_or(name.len(), |c| c.0);
            let part = &name[chars[i].0..end];
            handwritten().contains(part) || is_admin_region_stem(part)
        })
    })
}

/// Hands out names one by one, never the same one twice.
#[derive(Debug)]
pub(crate) struct NameSource {
    pool: &'static [&'static str],
    parts: Parts,
    seed: u64,
    pool_cursor: usize,
    build_cursor: u64,
}

impl NameSource {
    pub(crate) fn new(seed: u64, pool: &'static [&'static str], parts: Parts) -> Self {
        Self { pool, parts, seed, pool_cursor: 0, build_cursor: 0 }
    }

    /// The next handwritten name `is_free` accepts, while there are any.
    pub(crate) fn next_handwritten(&mut self, is_free: impl Fn(&str) -> bool) -> Option<String> {
        while self.pool_cursor < self.pool.len() {
            let at = (self.seed % self.pool.len() as u64) as usize + self.pool_cursor;
            self.pool_cursor += 1;
            let name = self.pool[at % self.pool.len()];
            if is_free(name) {
                return Some(name.to_string());
            }
        }
        None
    }

    pub(crate) fn next_built(&mut self, is_free: impl Fn(&str) -> bool) -> String {
        loop {
            let index = self.build_cursor;
            self.build_cursor += 1;
            if let Some(name) = build(self.parts, self.seed, index) {
                if !contains_known_name(&name) && is_free(&name) {
                    return name;
                }
            }
        }
    }

    pub(crate) fn next(&mut self, is_free: impl Fn(&str) -> bool) -> String {
        self.next_handwritten(&is_free).unwrap_or_else(|| self.next_built(is_free))
    }
}

const ENGLISH_FIRST: &[&str] = &[
    "Adam", "Alice", "Brian", "Cathy", "Daniel", "Emma", "Frank", "Grace", "Henry", "Irene", "Jack", "Karen",
    "Leo", "Mia", "Nora", "Oscar", "Paul", "Ruby", "Sam", "Tina", "Victor", "Wendy", "Yvonne", "Zoe",
];
const ENGLISH_LAST: &[&str] = &[
    "Bai", "Cao", "Deng", "Fang", "Gong", "Hou", "Jiang", "Kong", "Liao", "Meng", "Ning", "Ouyang",
    "Peng", "Qiu", "Ren", "Shao", "Tang", "Wei", "Xie", "Yan", "Zeng", "Zhong", "Zou",
];

/// `Alice Meng`, then `Alice B. Meng`, `Alice B. C. Meng`, ...
pub(crate) fn english_name(seed: u64, mut index: u64) -> String {
    let (f, l) = (ENGLISH_FIRST.len() as u64, ENGLISH_LAST.len() as u64);
    let mut size = f * l;
    let mut initials = 0;
    while index >= size {
        index -= size;
        size *= 26;
        initials += 1;
    }
    let mut rest = (seed % size + index) % size;
    // 24 and 23 share no factor, so the first 552 pairs are all different.
    let pair = rest % (f * l);
    rest /= f * l;
    let mut name = ENGLISH_FIRST[(pair % f) as usize].to_string();
    for _ in 0..initials {
        name.push(' ');
        name.push((b'A' + (rest % 26) as u8) as char);
        name.push('.');
        rest /= 26;
    }
    format!("{name} {}", ENGLISH_LAST[(pair % l) as usize])
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [Parts; 7] = [PLACE, ROAD, COMPOUND, PUBLIC_ORG, BRAND, PROJECT, PERSON];

    #[test]
    fn heads_middles_and_tails_never_share_a_character() {
        let set = |f: fn(&Parts) -> &'static str| ALL.iter().flat_map(|p| f(p).chars()).collect::<HashSet<char>>();
        let (heads, middles, tails) = (set(|p| p.heads), set(|p| p.middles), set(|p| p.tails));
        assert!(heads.is_disjoint(&middles), "{:?}", heads.intersection(&middles));
        assert!(heads.is_disjoint(&tails), "{:?}", heads.intersection(&tails));
        assert!(middles.is_disjoint(&tails), "{:?}", middles.intersection(&tails));
        // Plain text in front of a fake must not complete a handwritten name.
        for pool_name in handwritten() {
            assert!(!heads.contains(&pool_name.chars().next_back().unwrap()), "{pool_name} ends like a built name starts");
        }
    }

    #[test]
    fn built_names_are_unique_short_and_never_a_real_region() {
        let mut seen = HashSet::new();
        for (parts, wanted) in ALL.into_iter().zip([5000, 2500, 2000, 3000, 1000, 600, 12000]) {
            let mut source = NameSource::new(7, &[], parts);
            for nth in 0..wanted {
                let name = source.next(|_| true);
                assert!(name.chars().count() <= 3, "{name} came too early: {nth} of {wanted}");
                assert!(!is_admin_region_stem(&name), "{name} is a real region");
                assert!(seen.insert(name.clone()), "{name} came twice");
            }
        }
    }

    /// Short forms count too: `傅临川` may appear as `临川`, `嘉禾生物` as `嘉禾`.
    #[test]
    fn handwritten_names_are_never_a_real_region() {
        let real: Vec<&str> = crate::redactor::synthetic::handwritten_names()
            .filter(|name| {
                let chars: Vec<char> = name.chars().collect();
                let mut forms: Vec<String> = (2..=chars.len()).map(|n| chars[..n].iter().collect()).collect();
                forms.push(chars[1..].iter().collect());
                forms.iter().any(|form| is_admin_region_stem(form))
            })
            .collect();
        assert!(real.is_empty(), "与真实地名同名：{real:?}");
    }

    #[test]
    fn english_names_never_repeat() {
        let names: HashSet<String> = (0..20_000).map(|i| english_name(11, i)).collect();
        assert_eq!(names.len(), 20_000);
    }
}
