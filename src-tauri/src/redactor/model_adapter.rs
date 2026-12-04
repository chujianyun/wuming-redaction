use crate::domain::{EntityCategory, MatchSource, OfflineModelInfo, Span};
use regex::Regex;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::OnceLock;

pub fn default_models_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".wredaction")
        .join("models")
}

pub fn builtin_model_catalog() -> Vec<OfflineModelInfo> {
    let dir = default_models_dir();
    let check_installed = |id: &str, default_installed: bool| -> (bool, Option<String>) {
        let candidate = dir.join(id);
        if candidate.exists() {
            return (true, Some(candidate.to_string_lossy().to_string()));
        }
        (default_installed, None)
    };

    let (astr_inst, astr_path) = check_installed("astrlink", true);
    let (uie_inst, uie_path) = check_installed("uie", false);
    let (ai_inst, ai_path) = check_installed("aiguard", false);
    let (lfm_inst, lfm_path) = check_installed("lfm25", false);

    vec![
        OfflineModelInfo {
            id: "astrlink".into(),
            name: "AstrLink Guard".into(),
            size: "39 MB".into(),
            ram_mb: 160,
            runtime: "INT8 ONNX · CPU".into(),
            badge: "默认内置".into(),
            badge_rec: false,
            desc: "轻量级隐私 NER 基线，冷启动快，适合 8G 内存普通办公本。".into(),
            installed: astr_inst,
            enabled: true,
            local_path: astr_path,
        },
        OfflineModelInfo {
            id: "uie".into(),
            name: "百度 PaddleNLP UIE-nano".into(),
            size: "75 MB".into(),
            ram_mb: 240,
            runtime: "ONNX INT8 · CPU".into(),
            badge: "中文机构推荐".into(),
            badge_rec: true,
            desc: "中文命名实体抽取表现突出，擅长识别合作单位、下属子公司与项目名称。".into(),
            installed: uie_inst,
            enabled: false,
            local_path: uie_path,
        },
        OfflineModelInfo {
            id: "aiguard".into(),
            name: "浙大 AIguard-0.6B-PII-Chinese".into(),
            size: "420 MB".into(),
            ram_mb: 680,
            runtime: "GGUF Q4 · CPU".into(),
            badge: "中文证件/地址".into(),
            badge_rec: false,
            desc: "专为中文隐私保护微调，覆盖 21 类国内证件号与详细地址。".into(),
            installed: ai_inst,
            enabled: false,
            local_path: ai_path,
        },
        OfflineModelInfo {
            id: "lfm25".into(),
            name: "Liquid AI LFM2.5-Encoder-350M".into(),
            size: "350 MB".into(),
            ram_mb: 520,
            runtime: "ONNX · CPU".into(),
            badge: "中英多语言".into(),
            badge_rec: false,
            desc: "新一代轻量多语言编码器，中英混排、代码片段与 API 密钥召回均衡。".into(),
            installed: lfm_inst,
            enabled: false,
            local_path: lfm_path,
        },
    ]
}

pub trait ModelDetector {
    fn detect(&self, text: &str, whitelist: &HashSet<String>) -> Vec<Span>;
}

/// CPU-only offline heuristic detector used as the baseline seam before external ONNX weights
/// are loaded. Catches contextual Chinese person names (e.g. 联系人：李明华, 王志强经理).
pub struct BaselineLocalDetector;

impl ModelDetector for BaselineLocalDetector {
    fn detect(&self, text: &str, whitelist: &HashSet<String>) -> Vec<Span> {
        static PERSON_AFTER_LABEL: OnceLock<Regex> = OnceLock::new();
        static PERSON_WITH_TITLE: OnceLock<Regex> = OnceLock::new();

        let re_label = PERSON_AFTER_LABEL.get_or_init(|| {
            Regex::new(
                r"(?:联系人|负责人|经办人|签发人|审核人|汇报人|主讲人|参会人员|对接人|审批人|拟稿人|姓名)[：:]\s*([王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤][\u4e00-\u9fa5]{1,2})",
            )
            .unwrap()
        });

        let re_title = PERSON_WITH_TITLE.get_or_init(|| {
            Regex::new(
                r"([王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤][\u4e00-\u9fa5]{0,2}(?:经理|主任|部长|处长|局长|科长|院长|书记|总工|总监))",
            )
            .unwrap()
        });

        let mut spans = Vec::new();
        let mut discovered_names: HashSet<String> = HashSet::new();

        for caps in re_label.captures_iter(text) {
            if let Some(m) = caps.get(1) {
                let name = m.as_str();
                if !whitelist.contains(name) {
                    discovered_names.insert(name.to_string());
                    spans.push(Span {
                        start: m.start(),
                        end: m.end(),
                        text: name.to_string(),
                        category: EntityCategory::Person,
                        source: MatchSource::Model,
                    });
                }
            }
        }

        for caps in re_title.captures_iter(text) {
            if let Some(m) = caps.get(1) {
                let name = m.as_str();
                if !whitelist.contains(name) {
                    discovered_names.insert(name.to_string());
                    spans.push(Span {
                        start: m.start(),
                        end: m.end(),
                        text: name.to_string(),
                        category: EntityCategory::Person,
                        source: MatchSource::Model,
                    });
                }
            }
        }

        // Propagate any contextual person name discovered in the same text to other occurrences.
        for name in &discovered_names {
            for (idx, _) in text.match_indices(name.as_str()) {
                let end = idx + name.len();
                if !spans.iter().any(|s| s.start == idx && s.end == end) {
                    spans.push(Span {
                        start: idx,
                        end,
                        text: name.clone(),
                        category: EntityCategory::Person,
                        source: MatchSource::Model,
                    });
                }
            }
        }

        spans
    }
}
