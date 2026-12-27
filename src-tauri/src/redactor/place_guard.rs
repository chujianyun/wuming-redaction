//! Tells a place name from "verb + kind of place": `建成县医院` names nothing, `改造云岭市医院` does.
//! Mirrored by `src/utils/placeGuard.ts`.

/// Verbs that commonly sit right before a kind of place or organisation.
pub const ACTION_WORDS: &[&str] = &[
    "建成", "建设", "新建", "改建", "扩建", "筹建", "创建", "打造", "改造", "推进", "支持", "设立",
    "开办", "升级", "提升", "发展", "整合", "完善", "规范", "优化", "健全", "新增", "搬迁", "保障",
    "推动", "加强", "兴建", "迁建", "成立", "撤销", "共建", "援建", "续建", "重建", "修缮", "帮扶",
    "服务", "管理",
];

/// Words that lead into those verbs: `今年计划建成`.
const LEAD_WORDS: &[&str] = &[
    "已", "正在", "拟", "今年", "明年", "计划", "继续", "同步", "加快", "全面", "进一步", "积极",
    "尽快", "我省", "我市", "我县",
];

/// `已建成云岭` -> `云岭`; `推动建成` -> ``.
pub fn strip_actions(stem: &str) -> &str {
    let mut rest = stem;
    while let Some(next) = LEAD_WORDS
        .iter()
        .chain(ACTION_WORDS)
        .find_map(|word| rest.strip_prefix(word))
    {
        rest = next;
    }
    rest
}

#[derive(Debug, PartialEq, Eq)]
pub enum PlaceName {
    /// A real name starting this many bytes into the stem.
    Named(usize),
    /// Only a kind of place.
    None,
    /// `建设镇`: a verb plus `镇`, or a town called 建设.
    Unclear,
}

/// `stem` is the text before `suffix`; `after_superior` means a larger place comes right before it.
pub fn judge_place(stem: &str, suffix: &str, next: Option<char>, after_superior: bool) -> PlaceName {
    // `省级医院和市级医院`
    if next == Some('级') && stem.ends_with(['和', '与', '及', '或', '的']) {
        return PlaceName::None;
    }
    let rest = strip_actions(stem);
    // `年内建成县`: other words come first, but the verb still sits right before the kind of place.
    if !rest.is_empty()
        && matches!(suffix, "市" | "县")
        && ACTION_WORDS.iter().any(|word| stem.ends_with(word))
    {
        return PlaceName::None;
    }
    if rest.len() == stem.len() {
        return PlaceName::Named(0);
    }
    if !rest.is_empty() {
        let generic = matches!(rest, "老" | "新" | "旧" | "本" | "全" | "各" | "该" | "某" | "乡");
        return if generic { PlaceName::None } else { PlaceName::Named(stem.len() - rest.len()) };
    }
    if next == Some('级') || matches!(suffix, "市" | "县") {
        PlaceName::None
    } else if after_superior {
        PlaceName::Named(0)
    } else {
        PlaceName::Unclear
    }
}

/// `县`, `县级`, `县中`, `乡级` ... right before `医院`-like suffixes: a kind, not a name.
pub fn is_level_only(rest: &str) -> bool {
    let mut chars = rest.chars();
    if !matches!(chars.next(), Some('省' | '市' | '州' | '县' | '区' | '乡' | '镇' | '村')) {
        return false;
    }
    let tail = chars.as_str();
    matches!(
        tail.strip_prefix('级').unwrap_or(tail),
        "" | "中" | "中医" | "人民" | "中心" | "妇幼" | "综合" | "公立" | "重点" | "第一人民" | "第二人民"
    )
}

/// `力争三年内建成县级` before `医院`: the last verb is followed only by a level. A bare `区`, `镇`, `乡`
/// or `村` does not count, since `云岭服务区医院` and `云岭建设镇卫生院` are names.
pub fn ends_with_verb_and_level(body: &str) -> bool {
    ACTION_WORDS.iter().any(|word| {
        body.rfind(word).is_some_and(|at| {
            let rest = &body[at + word.len()..];
            // `云岭市新建县医院` already names a place.
            !body[..at].contains(['省', '市', '州', '县', '区', '乡', '镇', '村'])
                && is_level_only(rest)
                && (rest.chars().nth(1) == Some('级') || rest.starts_with(['省', '市', '州', '县']))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separates_names_from_kinds() {
        assert_eq!(judge_place("建成", "县", Some('医'), false), PlaceName::None);
        assert_eq!(judge_place("推动建成", "县", Some('医'), false), PlaceName::None);
        assert_eq!(judge_place("改造", "乡", Some('级'), false), PlaceName::None);
        assert_eq!(judge_place("改造云岭", "市", Some('医'), false), PlaceName::Named(6));
        assert_eq!(judge_place("云岭", "市", Some('医'), false), PlaceName::Named(0));
        assert_eq!(judge_place("建设", "镇", Some('卫'), false), PlaceName::Unclear);
        assert_eq!(judge_place("建设", "镇", Some('卫'), true), PlaceName::Named(0));
    }
}
