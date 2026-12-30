use crate::domain::{
    EntityCategory, InstallOrigin, InstalledModelMetadata, MatchSource, OfflineModelInfo, Span,
    VerificationStatus,
};
use crate::redactor::surnames::{
    is_baijiaxing_person_name, is_person_column_header, BAIJIAXING_SINGLE, COMPOUND_SURNAMES,
};
use crate::redactor::suspects::{is_generic_title, SuspectSpan};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const BUILTIN_MODEL_ID: &str = "astrlink";
pub const INSTALLED_METADATA_FILENAME: &str = ".installed.json";
pub const DOWNLOADS_SUBDIR: &str = ".downloads";

pub const APP_IDENTIFIER_DIR: &str = "com.wuming.redaction";
pub const MIRROR_SUBDIR: &str = "dict-mirror";

/// Resolves the primary app data directory without ever falling back to relative `.`.
/// Keeps `~/.wredaction` as primary for 100% backward compatibility with all prior versions.
pub fn resolve_app_data_dir_with(
    home_dir: Option<PathBuf>,
    data_dir: Option<PathBuf>,
    data_local_dir: Option<PathBuf>,
    env_override: Option<PathBuf>,
) -> PathBuf {
    if let Some(custom) = env_override.filter(|p| !p.as_os_str().is_empty()) {
        return custom;
    }
    if let Some(home) = home_dir.filter(|p| !p.as_os_str().is_empty()) {
        return home.join(".wredaction");
    }
    if let Some(data) = data_dir.filter(|p| !p.as_os_str().is_empty()) {
        return data.join("wuming-redaction");
    }
    if let Some(local) = data_local_dir.filter(|p| !p.as_os_str().is_empty()) {
        return local.join("wuming-redaction");
    }
    std::env::temp_dir().join("wuming-redaction")
}

pub fn default_app_data_dir() -> PathBuf {
    let env_override = std::env::var_os("WUMING_REDACTION_DATA_DIR").map(PathBuf::from);
    resolve_app_data_dir_with(
        dirs::home_dir(),
        dirs::data_dir(),
        dirs::data_local_dir(),
        env_override,
    )
}

/// Secondary OS-standard mirror directory (`%APPDATA%\com.wuming.redaction\dict-mirror` on Windows,
/// `~/Library/Application Support/com.wuming.redaction/dict-mirror` on macOS) used for automatic
/// dual-write backup & self-healing if `~/.wredaction` is ever cleared or damaged during upgrades.
pub fn default_mirror_data_dir() -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os("WUMING_REDACTION_MIRROR_DIR").map(PathBuf::from) {
        if !custom.as_os_str().is_empty() {
            return Some(custom);
        }
    }
    dirs::data_dir()
        .or_else(dirs::data_local_dir)
        .filter(|p| !p.as_os_str().is_empty())
        .map(|base| base.join(APP_IDENTIFIER_DIR).join(MIRROR_SUBDIR))
}

pub fn default_models_dir() -> PathBuf {
    default_app_data_dir().join("models")
}

pub fn is_valid_weight_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "onnx" | "gguf" | "bin"))
        .unwrap_or(false)
}

pub fn find_valid_weight_files(dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    collect_weight_files(dir, &mut files);
    files.sort();
    files
}

fn collect_weight_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            collect_weight_files(&path, out);
        } else if meta.is_file() && meta.len() > 0 && is_valid_weight_extension(&path) {
            out.push(path);
        }
    }
}

pub fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("打开模型文件失败: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("读取模型文件失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

pub fn read_installed_metadata(model_dir: &Path) -> Option<InstalledModelMetadata> {
    let meta_path = model_dir.join(INSTALLED_METADATA_FILENAME);
    let raw = fs::read_to_string(meta_path).ok()?;
    serde_json::from_str::<InstalledModelMetadata>(&raw).ok()
}

pub fn write_installed_metadata(
    model_dir: &Path,
    metadata: &InstalledModelMetadata,
) -> Result<(), String> {
    fs::create_dir_all(model_dir).map_err(|e| format!("创建模型目录失败: {e}"))?;
    let meta_path = model_dir.join(INSTALLED_METADATA_FILENAME);
    let json = serde_json::to_string_pretty(metadata)
        .map_err(|e| format!("序列化模型元数据失败: {e}"))?;
    fs::write(&meta_path, json).map_err(|e| format!("写入模型元数据失败: {e}"))?;
    Ok(())
}

pub fn default_model_definitions() -> Vec<OfflineModelInfo> {
    vec![
        OfflineModelInfo {
            id: BUILTIN_MODEL_ID.into(),
            name: "内置启发式基线".into(),
            size: "0 MB".into(),
            ram_mb: 0,
            runtime: "本地启发式规则 · 即开即用".into(),
            badge: "默认内置".into(),
            badge_rec: false,
            desc: "随软件内置的零体积上下文规则补漏器，无需下载即可提供基础中文人名与称谓识别。"
                .into(),
            installed: true,
            enabled: true,
            local_path: None,
            install_origin: Some(InstallOrigin::Builtin),
            verification_status: Some(VerificationStatus::Builtin),
            download_available: false,
            artifact_filename: Some("builtin-heuristic-baseline".into()),
            expected_bytes: None,
            expected_sha256: None,
            installed_at: None,
            engine_ready: true,
            engine_note: None,
        },
        OfflineModelInfo {
            id: "uie".into(),
            name: "中文 RoBERTa-CLUENER NER (INT8)".into(),
            size: "98 MB".into(),
            ram_mb: 260,
            runtime: "ONNX INT8 · GPU/CPU".into(),
            badge: "中文机构推荐".into(),
            badge_rec: true,
            desc: "标准中文命名实体识别模型包（CLUENER2020 INT8），擅长识别人名、公司、组织机构、政府部门与地址。"
                .into(),
            installed: false,
            enabled: false,
            local_path: None,
            install_origin: None,
            verification_status: None,
            download_available: true,
            artifact_filename: Some("model.int8.onnx".into()),
            expected_bytes: Some(102_899_812),
            expected_sha256: Some(
                "a6606dcc53bbec754287c4d3588e69f8b8644928a1dbb852a0dea04014154ff1".into(),
            ),
            installed_at: None,
            engine_ready: true,
            engine_note: None,
        },
        OfflineModelInfo {
            id: "aiguard".into(),
            name: "浙大 AIguard-0.6B-PII-Chinese".into(),
            size: "420 MB".into(),
            ram_mb: 680,
            runtime: "GGUF Q4 · GPU/CPU".into(),
            badge: "中文证件/地址".into(),
            badge_rec: false,
            desc: "专为中文隐私保护微调，覆盖 21 类国内证件号与详细地址。".into(),
            installed: false,
            enabled: false,
            local_path: None,
            install_origin: None,
            verification_status: None,
            download_available: false,
            artifact_filename: Some("aiguard-0.6b-pii-q4.gguf".into()),
            expected_bytes: None,
            expected_sha256: None,
            installed_at: None,
            engine_ready: false,
            engine_note: Some("GGUF 引擎即将支持，当前可预先导入管理".into()),
        },
        OfflineModelInfo {
            id: "lfm25".into(),
            name: "多语言 BERT-NER (INT8)".into(),
            size: "173 MB".into(),
            ram_mb: 420,
            runtime: "ONNX INT8 · GPU/CPU".into(),
            badge: "中英多语言".into(),
            badge_rec: false,
            desc: "多语言命名实体识别模型包（mBERT-NER INT8），支持中英混排文档中的人名、机构与地点识别。"
                .into(),
            installed: false,
            enabled: false,
            local_path: None,
            install_origin: None,
            verification_status: None,
            download_available: true,
            artifact_filename: Some("model_quantized.onnx".into()),
            expected_bytes: Some(181_371_912),
            expected_sha256: Some(
                "1213fdd405d295768b0d41d8214062f2f278f0e3acff6af67d8fd47360d2be0f".into(),
            ),
            installed_at: None,
            engine_ready: true,
            engine_note: None,
        },
    ]
}

pub fn scan_catalog_in_dir(
    models_dir: &Path,
    mut catalog: Vec<OfflineModelInfo>,
) -> Vec<OfflineModelInfo> {
    for model in &mut catalog {
        let model_dir = models_dir.join(&model.id);
        let weight_files = find_valid_weight_files(&model_dir);

        if model.id == BUILTIN_MODEL_ID {
            model.installed = true;
            model.install_origin = Some(InstallOrigin::Builtin);
            model.verification_status = Some(VerificationStatus::Builtin);
            model.local_path = if !weight_files.is_empty() {
                Some(model_dir.to_string_lossy().to_string())
            } else {
                None
            };
            model.installed_at = None;
            continue;
        }

        if weight_files.is_empty() {
            model.installed = false;
            model.local_path = None;
            model.install_origin = None;
            model.verification_status = None;
            model.installed_at = None;
            continue;
        }

        model.installed = true;
        model.local_path = Some(model_dir.to_string_lossy().to_string());

        if let Some(meta) = read_installed_metadata(&model_dir) {
            model.install_origin = Some(meta.install_origin);
            model.verification_status = Some(meta.verification_status);
            model.installed_at = Some(meta.installed_at);
        } else {
            model.install_origin = Some(InstallOrigin::LocalScan);
            model.installed_at = None;
            let primary_weight = crate::redactor::onnx_engine::find_onnx_file(&[model_dir.clone()])
                .or_else(|| {
                    let mut subdirs = vec![model_dir.clone()];
                    for wf in &weight_files {
                        if let Some(p) = wf.parent() {
                            let pb = p.to_path_buf();
                            if !subdirs.contains(&pb) {
                                subdirs.push(pb);
                            }
                        }
                    }
                    crate::redactor::onnx_engine::find_onnx_file(&subdirs)
                })
                .unwrap_or_else(|| weight_files[0].clone());
            let verified = match model.expected_sha256.as_deref() {
                Some(expected) => compute_file_sha256(&primary_weight)
                    .map(|actual| actual.eq_ignore_ascii_case(expected))
                    .unwrap_or(false),
                None => false,
            };
            model.verification_status = Some(if verified {
                VerificationStatus::Verified
            } else {
                VerificationStatus::UnverifiedCustom
            });
        }
    }

    catalog
}

pub fn catalog_definitions_with_manifest(
    custom_source_base_url: Option<&str>,
) -> Vec<OfflineModelInfo> {
    let mut catalog = default_model_definitions();
    crate::redactor::model_sources::apply_download_manifest_to_catalog(
        &mut catalog,
        custom_source_base_url,
    );
    catalog
}

pub fn scan_models_in_dir(models_dir: &Path) -> Vec<OfflineModelInfo> {
    scan_catalog_in_dir(models_dir, catalog_definitions_with_manifest(None))
}

pub fn validate_model_id(model_id: &str) -> Result<(), String> {
    if model_id.is_empty()
        || !model_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("无效的模型 ID: {model_id}"));
    }
    Ok(())
}

pub fn uninstall_model_in_dir(models_dir: &Path, model_id: &str) -> Result<(), String> {
    validate_model_id(model_id)?;
    if model_id == BUILTIN_MODEL_ID {
        return Err("内置基线模型不可卸载".into());
    }

    let model_dir = models_dir.join(model_id);
    if model_dir.exists() {
        fs::remove_dir_all(&model_dir).map_err(|e| format!("删除模型目录失败: {e}"))?;
    }

    let part_file = models_dir
        .join(DOWNLOADS_SUBDIR)
        .join(format!("{model_id}.part"));
    if part_file.exists() {
        fs::remove_file(&part_file).map_err(|e| format!("删除模型下载残留文件失败: {e}"))?;
    }

    let multi_dl_dir = models_dir.join(DOWNLOADS_SUBDIR).join(model_id);
    if multi_dl_dir.exists() {
        fs::remove_dir_all(&multi_dl_dir)
            .map_err(|e| format!("删除模型包下载缓存目录失败: {e}"))?;
    }

    Ok(())
}

pub fn builtin_model_catalog() -> Vec<OfflineModelInfo> {
    let custom_source_url = crate::settings::load_settings()
        .ok()
        .and_then(|s| s.custom_model_source_url);
    let definitions = catalog_definitions_with_manifest(custom_source_url.as_deref());
    scan_catalog_in_dir(&default_models_dir(), definitions)
}

const TITLES: &str = "经理|主任|部长|处长|局长|科长|院长|书记|总工|总监";

/// Characters that form a verb compound with `任` before an official title (`担任院长`,
/// `拟任院长`, `现任院长`, `兼任院长`, `新任院长`, `原任院长`, `出任院长`, etc.).
const REN_VERB_PREV_CHARS: &str = "担拟现兼新原出接继留续转改升调挂委聘选曾历连卸离前代暂复再后并已将欲";

fn title_prefix(hit: &str) -> &str {
    TITLES
        .split('|')
        .find_map(|t| hit.strip_suffix(t))
        .unwrap_or(hit)
}

fn is_ren_verb_title(text: &str, start: usize, hit: &str) -> bool {
    let prefix = title_prefix(hit);
    if prefix == "任" {
        return text[..start]
            .chars()
            .next_back()
            .is_some_and(|c| REN_VERB_PREV_CHARS.contains(c));
    }
    let mut chars = prefix.chars();
    matches!(
        (chars.next(), chars.next(), chars.next()),
        (Some(first), Some('任'), None) if REN_VERB_PREV_CHARS.contains(first)
    )
}

fn person_with_title() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let compound = COMPOUND_SURNAMES.join("|");
        Regex::new(&format!(
            r"((?:(?:{compound})|[王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤])[\u{{4e00}}-\u{{9fa5}}]{{0,2}}(?:{TITLES}))"
        ))
        .unwrap()
    })
}

/// Title hits the baseline used to redact as people although they are only job titles.
pub fn generic_title_spans(text: &str, whitelist: &HashSet<String>) -> Vec<SuspectSpan> {
    person_with_title()
        .find_iter(text)
        .filter(|m| {
            !is_ren_verb_title(text, m.start(), m.as_str())
                && is_generic_title(title_prefix(m.as_str()))
                && !whitelist.contains(m.as_str())
        })
        .map(|m| SuspectSpan {
            start: m.start(),
            end: m.end(),
            text: m.as_str().to_string(),
            category: EntityCategory::Person,
            reason: "可能只是职位，不是人名".into(),
        })
        .collect()
}

pub trait ModelDetector {
    fn detect(&self, text: &str, whitelist: &HashSet<String>) -> Vec<Span>;
}

/// Splits a single table line into `(byte_start, byte_end, cell_text)` tuples for either
/// tab-separated (Excel / TSV) or pipe-separated (Markdown) rows.
fn split_table_row(line: &str, line_start: usize, delim: char) -> Vec<(usize, usize, &str)> {
    let mut cells = Vec::new();
    let delim_len = delim.len_utf8();

    // For Markdown pipe tables, ignore optional leading/trailing `|`.
    let mut slice_start = 0usize;
    let mut slice_end = line.len();
    if delim == '|' {
        let trimmed = line.trim();
        if trimmed.starts_with('|') {
            if let Some(p) = line.find('|') {
                slice_start = p + 1;
            }
        }
        if trimmed.ends_with('|') {
            if let Some(p) = line.rfind('|') {
                if p >= slice_start {
                    slice_end = p;
                }
            }
        }
    }

    let inner = &line[slice_start..slice_end];
    let mut cursor = 0usize;
    for (idx, _) in inner.match_indices(delim) {
        let raw = &inner[cursor..idx];
        let trimmed = raw.trim();
        let lead = raw.len() - raw.trim_start().len();
        let abs_start = line_start + slice_start + cursor + lead;
        let abs_end = abs_start + trimmed.len();
        cells.push((abs_start, abs_end, trimmed));
        cursor = idx + delim_len;
    }
    let raw = &inner[cursor..];
    let trimmed = raw.trim();
    let lead = raw.len() - raw.trim_start().len();
    let abs_start = line_start + slice_start + cursor + lead;
    let abs_end = abs_start + trimmed.len();
    cells.push((abs_start, abs_end, trimmed));
    cells
}

fn is_markdown_separator_row(cells: &[(usize, usize, &str)]) -> bool {
    !cells.is_empty()
        && cells.iter().all(|(_, _, c)| {
            !c.is_empty() && c.chars().all(|ch| matches!(ch, '-' | ':' | ' '))
        })
}

/// Detects Chinese personal names in columns headed by a person-name header (e.g. `姓名`, `联系人`)
/// across tab-separated (Excel/TSV) and pipe-separated (Markdown) tables.
fn detect_table_column_persons(
    text: &str,
    whitelist: &HashSet<String>,
    discovered_names: &mut HashSet<String>,
    spans: &mut Vec<Span>,
) {
    let mut active_delim: Option<char> = None;
    let mut name_cols: Vec<usize> = Vec::new();
    let mut line_start = 0usize;

    for raw_line in text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let next_line_start = line_start + raw_line.len() + 1;

        if line.trim().is_empty() {
            active_delim = None;
            name_cols.clear();
            line_start = next_line_start;
            continue;
        }

        let delim = if line.contains('\t') {
            Some('\t')
        } else if line.contains('|') {
            Some('|')
        } else {
            None
        };

        let Some(d) = delim else {
            active_delim = None;
            name_cols.clear();
            line_start = next_line_start;
            continue;
        };

        let cells = split_table_row(line, line_start, d);
        if cells.len() < 2 {
            active_delim = None;
            name_cols.clear();
            line_start = next_line_start;
            continue;
        }

        if d == '|' && is_markdown_separator_row(&cells) {
            line_start = next_line_start;
            continue;
        }

        let header_cols: Vec<usize> = cells
            .iter()
            .enumerate()
            .filter_map(|(i, (_, _, cell))| is_person_column_header(cell).then_some(i))
            .collect();

        if !header_cols.is_empty() {
            active_delim = Some(d);
            name_cols = header_cols;
            line_start = next_line_start;
            continue;
        }

        if active_delim == Some(d) && !name_cols.is_empty() {
            for &col_idx in &name_cols {
                let Some(&(cell_start, _, cell_text)) = cells.get(col_idx) else {
                    continue;
                };
                if cell_text.is_empty() {
                    continue;
                }
                // Support multiple names inside one cell (e.g. "张三、李四" or "张三, 李四").
                let mut offset = 0usize;
                for part in cell_text.split(|c: char| matches!(c, '、' | '，' | ',' | '/' | ';' | '；' | ' ')) {
                    let trimmed = part.trim();
                    if !trimmed.is_empty()
                        && !whitelist.contains(trimmed)
                        && is_baijiaxing_person_name(trimmed)
                    {
                        let lead = part.len() - part.trim_start().len();
                        let start = cell_start + offset + lead;
                        let end = start + trimmed.len();
                        if !spans.iter().any(|s| s.start == start && s.end == end) {
                            discovered_names.insert(trimmed.to_string());
                            spans.push(Span {
                                start,
                                end,
                                text: trimmed.to_string(),
                                category: EntityCategory::Person,
                                custom_code: None,
                                source: MatchSource::Model,
                                confidence: None,
                            });
                        }
                    }
                    offset += part.len();
                    if offset < cell_text.len() {
                        if let Some(sep) = cell_text[offset..].chars().next() {
                            offset += sep.len_utf8();
                        }
                    }
                }
            }
        }

        line_start = next_line_start;
    }
}

/// CPU-only offline heuristic detector used as the baseline seam before external ONNX weights
/// are loaded. Catches contextual Chinese person names (e.g. 联系人：李明华, 王志强经理,
/// and table columns headed by 姓名/联系人).
pub struct BaselineLocalDetector;

impl ModelDetector for BaselineLocalDetector {
    fn detect(&self, text: &str, whitelist: &HashSet<String>) -> Vec<Span> {
        static PERSON_AFTER_LABEL: OnceLock<Regex> = OnceLock::new();

        let re_label = PERSON_AFTER_LABEL.get_or_init(|| {
            let compound = COMPOUND_SURNAMES.join("|");
            Regex::new(&format!(
                r"(?:联系人|负责人|经办人|签发人|审核人|汇报人|主讲人|参会人员|对接人|审批人|拟稿人|姓名|持卡人|收件人|户名)[：:]\s*((?:(?:{compound})|[{BAIJIAXING_SINGLE}])[\u{{4e00}}-\u{{9fa5}}]{{1,2}})"
            ))
            .unwrap()
        });

        let mut spans = Vec::new();
        let mut discovered_names: HashSet<String> = HashSet::new();

        detect_table_column_persons(text, whitelist, &mut discovered_names, &mut spans);

        for caps in re_label.captures_iter(text) {
            if let Some(m) = caps.get(1) {
                let name = m.as_str();
                if !whitelist.contains(name) && is_baijiaxing_person_name(name) {
                    discovered_names.insert(name.to_string());
                    spans.push(Span {
                        start: m.start(),
                        end: m.end(),
                        text: name.to_string(),
                        category: EntityCategory::Person,
                        custom_code: None,
                        source: MatchSource::Model,
                        confidence: None,
                    });
                }
            }
        }

        let wl_ranges = crate::redactor::regions::find_whitelist_ranges(text, whitelist);

        for caps in person_with_title().captures_iter(text) {
            if let Some(m) = caps.get(1) {
                let name = m.as_str();
                if !whitelist.contains(name)
                    && !wl_ranges.iter().any(|&(ws, we)| ws <= m.start() && m.end() <= we)
                    && !is_ren_verb_title(text, m.start(), name)
                    && !is_generic_title(title_prefix(name))
                {
                    discovered_names.insert(name.to_string());
                    spans.push(Span {
                        start: m.start(),
                        end: m.end(),
                        text: name.to_string(),
                        category: EntityCategory::Person,
                        custom_code: None,
                        source: MatchSource::Model,
                        // `向总监汇报`, `任部长`: could be a verb or a surname, so ask for review.
                        confidence: name.starts_with(['任', '向', '于']).then_some(0.6),
                    });
                }
            }
        }

        // Propagate any contextual person name discovered in the same text to other occurrences.
        for name in &discovered_names {
            for (idx, _) in text.match_indices(name.as_str()) {
                let end = idx + name.len();
                if is_ren_verb_title(text, idx, name)
                    || wl_ranges.iter().any(|&(ws, we)| ws <= idx && end <= we)
                {
                    continue;
                }
                if !spans.iter().any(|s| s.start == idx && s.end == end) {
                    spans.push(Span {
                        start: idx,
                        end,
                        text: name.clone(),
                        category: EntityCategory::Person,
                        custom_code: None,
                        source: MatchSource::Model,
                        confidence: None,
                    });
                }
            }
        }

        spans
    }
}
