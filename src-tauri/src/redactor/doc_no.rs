use crate::domain::{EntityCategory, MatchSource, Span};
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

const MAX_PREFIX_CHARS: usize = 10;

/// Unambiguous 2+ character introducers/connectors that may appear immediately before a document
/// number prefix (e.g. `此表根据楚办字〔2019〕28号`). Ordered logically; matching always chooses
/// the rightmost occurrence leaving at least 2 chars of prefix.
const DOC_NO_DELIMITERS: &[&str] = &[
    "此表根据",
    "本表根据",
    "该表根据",
    "本文根据",
    "此文根据",
    "该文根据",
    "本通知根据",
    "本方案根据",
    "本办法根据",
    "严格按照",
    "认真按照",
    "切实按照",
    "全面按照",
    "认真落实",
    "切实落实",
    "贯彻落实",
    "印发了",
    "发布了",
    "下发了",
    "转发了",
    "出台了",
    "制定了",
    "实施了",
    "依据了",
    "根据了",
    "按照了",
    "参照了",
    "根据",
    "依据",
    "按照",
    "依照",
    "参照",
    "遵照",
    "遵循",
    "严格",
    "认真",
    "切实",
    "全面",
    "结合",
    "围绕",
    "针对",
    "落实",
    "贯彻",
    "执行",
    "遵守",
    "转发",
    "印发",
    "下发",
    "发布",
    "出台",
    "制定",
    "实施",
    "抄送",
    "报送",
    "抄报",
    "上报",
    "呈报",
    "收到",
    "接到",
    "详见",
    "参见",
    "查阅",
    "核对",
    "引用",
    "采用",
    "通过",
    "废止",
    "修订",
    "修改",
    "暂停",
    "取消",
    "撤销",
    "废除",
    "关于",
    "对于",
    "鉴于",
    "附件",
    "文件",
    "文号",
    "编号",
    "原文",
    "其中",
    "包括",
    "涉及",
    "有关",
    "上述",
    "前述",
    "如下",
    "以下",
    "同时",
    "另外",
    "以及",
    "或者",
    "但是",
    "并且",
    "已经",
    "正在",
    "应当",
    "必须",
    "需要",
    "属于",
    "作为",
    "明确",
    "提出",
    "要求",
    "规定",
    "通知",
    "决定",
    "批复",
    "意见",
    "方案",
    "办法",
    "精神",
    "内容",
    "此表",
    "本表",
    "该表",
    "本文",
    "此文",
    "该文",
];

/// Safe single-character leading connectors. Intentionally omits characters that begin real
/// Chinese administrative/organ abbreviations (`自`, `经`, `本`, `如`, `和`, `从`, `原`, `含`,
/// `请`, `附`, `中`, `国`, `人`, `民`, `公`, `法`, `政`, `发`, `办`).
const SAFE_SINGLE_LEAD_CHARS: &[char] = &[
    '的', '了', '着', '过', '是', '在', '于', '被', '把', '将', '向', '给', '与', '及', '或', '而',
    '且', '但', '则', '若', '即', '见', '按', '据', '依', '由', '为', '对', '因', '至', '该', '此',
    '其', '拟', '已', '曾', '第', '号', '条', '款', '项', '件', '份', '篇', '表', '图',
];

fn doc_no_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"([\u4e00-\u9fa5]{1,16})([ \t\u{3000}]*(?:〔(?:19|20)[0-9]{2}〕|\[(?:19|20)[0-9]{2}\]|【(?:19|20)[0-9]{2}】|（(?:19|20)[0-9]{2}）|\((?:19|20)[0-9]{2}\)|﹝(?:19|20)[0-9]{2}﹞)[ \t\u{3000}]*(?:第[ \t\u{3000}]*)?[0-9]{1,6}[ \t\u{3000}]*号)",
        )
        .unwrap()
    })
}

/// Returns the byte offset inside `raw_prefix` where the real document prefix begins.
fn trim_doc_no_prefix_byte_offset(raw_prefix: &str) -> usize {
    let mut offset = 0usize;

    // Stage A: jump past the rightmost 2+ char delimiter that leaves at least 2 chars.
    let mut best_end: Option<usize> = None;
    for delim in DOC_NO_DELIMITERS {
        let mut search_from = 0usize;
        while let Some(rel) = raw_prefix[search_from..].find(delim) {
            let abs_end = search_from + rel + delim.len();
            if raw_prefix[abs_end..].chars().count() >= 2 {
                match best_end {
                    Some(prev) if abs_end <= prev => {}
                    _ => best_end = Some(abs_end),
                }
            }
            // Advance by one char past match start to allow overlapping delimiter discovery.
            let step_char = raw_prefix[search_from + rel..]
                .chars()
                .next()
                .map_or(1, char::len_utf8);
            search_from = search_from + rel + step_char;
        }
    }
    for conj in ['及', '与'] {
        if let Some(rel) = raw_prefix.rfind(conj) {
            let abs_end = rel + conj.len_utf8();
            if raw_prefix[abs_end..].chars().count() >= 2 {
                match best_end {
                    Some(prev) if abs_end <= prev => {}
                    _ => best_end = Some(abs_end),
                }
            }
        }
    }
    if let Some(end) = best_end {
        offset = end;
    }

    // Stage B: iteratively strip safe single-char leading connectors while > 2 chars remain.
    loop {
        let rest = &raw_prefix[offset..];
        if rest.chars().count() <= 2 {
            break;
        }
        let Some(first) = rest.chars().next() else {
            break;
        };
        if SAFE_SINGLE_LEAD_CHARS.contains(&first) {
            offset += first.len_utf8();
        } else {
            break;
        }
    }

    // Stage C: clamp remaining prefix to trailing MAX_PREFIX_CHARS characters.
    let rest = &raw_prefix[offset..];
    let rest_chars = rest.chars().count();
    if rest_chars > MAX_PREFIX_CHARS {
        let drop_count = rest_chars - MAX_PREFIX_CHARS;
        if let Some((byte_idx, _)) = rest.char_indices().nth(drop_count) {
            offset += byte_idx;
        }
    }

    offset
}

pub fn find_doc_no_spans(text: &str, whitelist: &HashSet<String>) -> Vec<Span> {
    let re = doc_no_regex();
    let mut out = Vec::new();
    for caps in re.captures_iter(text) {
        let (Some(full_m), Some(prefix_m)) = (caps.get(0), caps.get(1)) else {
            continue;
        };
        let raw_prefix = prefix_m.as_str();
        let trim_bytes = trim_doc_no_prefix_byte_offset(raw_prefix);
        if trim_bytes >= raw_prefix.len() {
            continue;
        }
        let start = prefix_m.start() + trim_bytes;
        let end = full_m.end();
        let val = &text[start..end];
        if whitelist.contains(val) {
            continue;
        }
        out.push(Span {
            start,
            end,
            text: val.to_string(),
            category: EntityCategory::DocNo,
            custom_code: None,
            source: MatchSource::Regex,
            confidence: None,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc_nos(text: &str) -> Vec<String> {
        find_doc_no_spans(text, &HashSet::new())
            .into_iter()
            .map(|s| s.text)
            .collect()
    }

    #[test]
    fn strips_introducer_prefix_from_user_screenshot_case() {
        assert_eq!(
            doc_nos("注：1.此表根据楚办字〔2019〕28号文件整理。"),
            vec!["楚办字〔2019〕28号"]
        );
    }

    #[test]
    fn strips_multi_char_introducers_and_preserves_doc_no() {
        assert_eq!(
            doc_nos("请严格按照国办发〔2025〕8号文件要求执行。"),
            vec!["国办发〔2025〕8号"]
        );
        assert_eq!(
            doc_nos("依据云财预〔2026〕12号、转发楚政通〔2024〕15号及详见自然资规〔2024〕1号。"),
            vec![
                "云财预〔2026〕12号",
                "楚政通〔2024〕15号",
                "自然资规〔2024〕1号"
            ]
        );
    }

    #[test]
    fn protects_legitimate_organ_prefixes_with_ambiguous_initials() {
        assert_eq!(
            doc_nos("经信委发〔2024〕2号、本政发〔2024〕1号、如政发〔2024〕3号"),
            vec![
                "经信委发〔2024〕2号",
                "本政发〔2024〕1号",
                "如政发〔2024〕3号"
            ]
        );
    }

    #[test]
    fn strips_safe_single_char_leading_connectors() {
        assert_eq!(
            doc_nos("见楚办字〔2019〕28号，按国发〔2024〕1号，第3条中办发〔2023〕5号"),
            vec![
                "楚办字〔2019〕28号",
                "国发〔2024〕1号",
                "中办发〔2023〕5号"
            ]
        );
    }

    #[test]
    fn handles_long_organ_names_and_multiple_delimiters() {
        assert_eq!(
            doc_nos("按照市场监管总局公告〔2024〕5号、参见华东能发〔2026〕18号、工信部联规〔2024〕12号"),
            vec![
                "市场监管总局公告〔2024〕5号",
                "华东能发〔2026〕18号",
                "工信部联规〔2024〕12号"
            ]
        );
    }

    #[test]
    fn respects_whitelist_on_trimmed_doc_no() {
        let mut wl = HashSet::new();
        wl.insert("楚办字〔2019〕28号".to_string());
        assert!(find_doc_no_spans("注：1.此表根据楚办字〔2019〕28号文件整理。", &wl).is_empty());
    }

    #[test]
    fn splits_conjunction_before_doc_no_without_swallowing_month() {
        assert_eq!(
            doc_nos("通报了2026年3月项目进度及楚办字〔2019〕28号文件落实情况。"),
            vec!["楚办字〔2019〕28号"]
        );
        assert_eq!(
            doc_nos("项目情况与国发〔2025〕9号一致。"),
            vec!["国发〔2025〕9号"]
        );
    }
}
