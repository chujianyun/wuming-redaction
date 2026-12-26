//! Pure-Rust MS-DOC (Word 97-2003 binary) structural parser and OOXML `.docx` reconstructor.
//!
//! Uses only existing workspace crates (`cfb`, `encoding_rs`, `quick-xml`, `zip` — zero binary bloat).
//! Reads `FIB -> PlcPcd` (CP->FC mapping), `PlcfBtePapx -> PapxFkp` (including `sprmPHugePapx`
//! overflow into `/Data`), `PlcfBteChpx -> ChpxFkp`, and `PlcfHdd` (header/footer separation) to
//! deterministically reconstruct complex variable-column merged tables (`<w:tblGrid>`, `<w:gridSpan>`,
//! `<w:vMerge>`, multi-`<w:p>` cells), paragraph alignment, run bold/italic/font-size, and separate
//! `word/header1.xml` / `word/footer1.xml` parts.
//!
//! Gracefully falls back to an upgraded heuristic block parser when a synthetic or stripped `.doc`
//! omits `PlcfBtePapx`.

use encoding_rs::WINDOWS_1252;
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const BAD_DOC: &str = "无法读取该文件，请用 Office / WPS 另存为 .docx 后导入。";
const XML_HEAD: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
const REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

// Standard A4 portrait page geometry in twips (1 inch = 1440 dxa).
const A4_PAGE_WIDTH_DXA: u32 = 11906;
const A4_PAGE_HEIGHT_DXA: u32 = 16838;
const A4_MARGIN_DXA: u32 = 1440;
const TABLE_CELL_MARGIN_DXA: i32 = 108;
const MIN_TABLE_COL_DXA: u32 = 1200;
const GRID_CLUSTER_TOLERANCE_DXA: i32 = 20;

/// Page size and margins in twips.
#[derive(Debug, Clone, Copy)]
struct PageSetup {
    width: u32,
    height: u32,
    /// Negative means "exactly this much" in both MS-DOC and OOXML.
    top: i32,
    bottom: i32,
    left: u32,
    right: u32,
}

impl Default for PageSetup {
    /// A4 portrait, used whenever the document's own page setup cannot be read.
    fn default() -> Self {
        Self {
            width: A4_PAGE_WIDTH_DXA,
            height: A4_PAGE_HEIGHT_DXA,
            top: A4_MARGIN_DXA as i32,
            bottom: A4_MARGIN_DXA as i32,
            left: A4_MARGIN_DXA,
            right: A4_MARGIN_DXA,
        }
    }
}

impl PageSetup {
    /// Between the page edges, left with at least 1 inch for text both ways, and at most 22 inches.
    fn is_usable(&self) -> bool {
        let fits = |size: u32, before: u32, after: u32| {
            (2880..=31680).contains(&size) && before.saturating_add(after).saturating_add(1440) <= size
        };
        fits(self.width, self.left, self.right)
            && fits(self.height, self.top.unsigned_abs(), self.bottom.unsigned_abs())
    }

    fn content_width(&self) -> u32 {
        self.width - self.left - self.right
    }
}

/// Non-OLE2 formats frequently saved with a `.doc` extension by domestic OA/ERP systems.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PseudoDocFormat {
    Rtf,
    HtmlOrMhtml,
    WordXml2003,
}

impl PseudoDocFormat {
    pub fn actionable_error(self) -> String {
        match self {
            Self::Rtf => "[PSEUDO_DOC_RTF] 该 .doc 文件实际为 RTF 富文本格式，当前未检测到可用的 Word / WPS 转换接口；请先在 WPS / Word 中打开并「另存为 .docx」后导入。".into(),
            Self::HtmlOrMhtml => "[PSEUDO_DOC_HTML] 该 .doc 文件实际为网页（HTML / MHTML）导出格式，当前未检测到可用的 Word / WPS 转换接口；请先在 WPS / Word 中打开并「另存为 .docx」后导入。".into(),
            Self::WordXml2003 => "[PSEUDO_DOC_XML] 该 .doc 文件实际为 Word 2003 XML 格式，当前未检测到可用的 Word / WPS 转换接口；请先在 WPS / Word 中打开并「另存为 .docx」后导入。".into(),
        }
    }
}

/// Detects RTF / HTML / MHTML / Word 2003 XML files disguised with a `.doc` extension.
pub fn detect_pseudo_doc_format(src: &Path) -> Option<PseudoDocFormat> {
    let mut buf = Vec::new();
    File::open(src).ok()?.take(1024).read_to_end(&mut buf).ok()?;
    let slice = buf.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&buf);
    let trimmed_start = slice
        .iter()
        .position(|&b| !b.is_ascii_whitespace())
        .unwrap_or(slice.len());
    let head = &slice[trimmed_start..];
    if head.starts_with(b"{\\rtf") {
        return Some(PseudoDocFormat::Rtf);
    }
    let lower = String::from_utf8_lossy(head).to_ascii_lowercase();
    if lower.starts_with("<?xml")
        && (lower.contains("word.document")
            || lower.contains("worddocument")
            || lower.contains("schemas.microsoft.com/office/word"))
    {
        return Some(PseudoDocFormat::WordXml2003);
    }
    if lower.starts_with("<!doctype html")
        || lower.starts_with("<html")
        || lower.starts_with("<meta")
        || lower.starts_with("<table")
        || (lower.contains("mime-version:") && lower.contains("content-type:"))
    {
        return Some(PseudoDocFormat::HtmlOrMhtml);
    }
    None
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct BuiltInDocResult {
    pub used_fkp: bool,
    pub table_count: usize,
    pub has_merged_cells: bool,
}

fn u16_at(buf: &[u8], pos: usize) -> Result<u16, String> {
    let bytes = buf.get(pos..pos + 2).ok_or(BAD_DOC)?;
    Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
}

fn u32_at(buf: &[u8], pos: usize) -> Result<usize, String> {
    let bytes = buf.get(pos..pos + 4).ok_or(BAD_DOC)?;
    Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize)
}

fn u32_raw_at(buf: &[u8], pos: usize) -> Option<u32> {
    let bytes = buf.get(pos..pos + 4)?;
    Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn i16_at(buf: &[u8], pos: usize) -> Option<i16> {
    let bytes = buf.get(pos..pos + 2)?;
    Some(i16::from_le_bytes([bytes[0], bytes[1]]))
}

fn u16_opt(buf: &[u8], pos: usize) -> Option<u16> {
    let bytes = buf.get(pos..pos + 2)?;
    Some(u16::from_le_bytes([bytes[0], bytes[1]]))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ParaAlign {
    Left,
    Center,
    Right,
    Both,
}

impl ParaAlign {
    fn from_msdoc(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::Left),
            1 => Some(Self::Center),
            2 => Some(Self::Right),
            3 => Some(Self::Both),
            _ => None,
        }
    }

    fn as_ooxml(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Center => "center",
            Self::Right => "right",
            Self::Both => "both",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VMerge {
    Restart,
    Continue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VertAlign {
    Top,
    Center,
    Bottom,
}

#[derive(Debug, Clone, Default)]
struct CellDef {
    first_merged: bool,
    merged: bool,
    v_merge: Option<VMerge>,
    vert_align: Option<VertAlign>,
}

#[derive(Debug, Clone, Default)]
struct RowDef {
    dxa_centers: Vec<i16>,
    cells: Vec<CellDef>,
}

#[derive(Debug, Clone, Default)]
struct ParaProps {
    in_table: bool,
    is_ttp: bool,
    itap: u32,
    align: Option<ParaAlign>,
    indent_left: Option<i16>,
    indent_first_line: Option<i16>,
    tdef: Option<RowDef>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct RunProps {
    bold: Option<bool>,
    italic: Option<bool>,
    half_points: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RichRun {
    text: String,
    props: RunProps,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct RichParagraph {
    align: Option<ParaAlign>,
    indent_left: Option<i16>,
    indent_first_line: Option<i16>,
    runs: Vec<RichRun>,
}

impl RichParagraph {
    fn plain(text: String) -> Self {
        let runs = if text.is_empty() {
            Vec::new()
        } else {
            vec![RichRun {
                text,
                props: RunProps::default(),
            }]
        };
        Self {
            runs,
            ..Default::default()
        }
    }

    fn is_blank(&self) -> bool {
        self.runs.iter().all(|r| r.text.trim().is_empty())
    }

    fn plain_text(&self) -> String {
        let mut out = String::new();
        for r in &self.runs {
            out.push_str(&r.text);
        }
        out
    }
}

#[derive(Debug, Clone, Default)]
struct RichTableCell {
    paragraphs: Vec<RichParagraph>,
}

#[derive(Debug, Clone, Default)]
struct RichTableRow {
    cells: Vec<RichTableCell>,
    tdef: Option<RowDef>,
}

#[derive(Debug, Clone, Default)]
struct RichTable {
    rows: Vec<RichTableRow>,
}

#[derive(Debug, Clone)]
enum DocBlock {
    Paragraph(RichParagraph),
    Table(RichTable),
}

#[derive(Debug, Clone)]
struct Piece {
    cp_start: usize,
    cp_end: usize,
    fc_base: u32,
    compressed: bool,
}

#[derive(Debug, Clone)]
struct PapxEntry {
    fc_start: u32,
    fc_end: u32,
    props: ParaProps,
}

#[derive(Debug, Clone)]
struct ChpxEntry {
    fc_start: u32,
    fc_end: u32,
    props: RunProps,
}

struct WordBinary {
    main: Vec<u8>,
    table: Vec<u8>,
    data: Vec<u8>,
}

pub fn is_word_binary_encrypted(path: &Path) -> bool {
    WordBinary::open(path).is_ok_and(|wb| wb.encrypted())
}

impl WordBinary {
    fn open(path: &Path) -> Result<Self, String> {
        let mut file = cfb::open(path).map_err(|_| BAD_DOC)?;
        let mut read = |name: &str| -> Result<Vec<u8>, String> {
            let mut buf = Vec::new();
            file.open_stream(name)
                .and_then(|mut s| s.read_to_end(&mut buf))
                .map_err(|_| BAD_DOC)?;
            Ok(buf)
        };
        let main = read("/WordDocument")?;
        let table_name = if u16_at(&main, 0x0A)? & 0x0200 != 0 {
            "/1Table"
        } else {
            "/0Table"
        };
        let table = read(table_name).unwrap_or_default();
        let data = read("/Data").unwrap_or_default();
        Ok(Self { main, table, data })
    }

    fn encrypted(&self) -> bool {
        u16_at(&self.main, 0x0A).is_ok_and(|flags| flags & 0x0100 != 0)
    }

    fn read_pieces_and_text(&self) -> Result<(Vec<u16>, Vec<Piece>), String> {
        let clx_start = u32_at(&self.main, 0x01A2)?;
        let clx_len = u32_at(&self.main, 0x01A6)?;
        let clx = self
            .table
            .get(clx_start..clx_start.saturating_add(clx_len))
            .ok_or(BAD_DOC)?;

        let mut pos = 0;
        while clx.get(pos) == Some(&0x01) {
            pos += 3 + u16_at(clx, pos + 1)? as usize;
        }
        if clx.get(pos) != Some(&0x02) {
            return Err(BAD_DOC.into());
        }
        let plc_len = u32_at(clx, pos + 1)?;
        let plc = clx
            .get(pos + 5..(pos + 5).saturating_add(plc_len))
            .ok_or(BAD_DOC)?;
        let piece_count = plc.len().saturating_sub(4) / 12;

        let mut text = Vec::new();
        let mut pieces = Vec::with_capacity(piece_count);
        for i in 0..piece_count {
            let cp_start_raw = u32_at(plc, i * 4)?;
            let cp_end_raw = u32_at(plc, (i + 1) * 4)?;
            let chars = cp_end_raw.checked_sub(cp_start_raw).ok_or(BAD_DOC)?;
            let fc = u32_at(plc, (piece_count + 1) * 4 + i * 8 + 2)?;
            let offset = fc & 0x3FFF_FFFF;
            let compressed = (fc & 0x4000_0000) != 0;
            let cp_start = text.len();
            if compressed {
                let start = offset / 2;
                let bytes = self.main.get(start..start + chars).ok_or(BAD_DOC)?;
                let decoded = WINDOWS_1252.decode_without_bom_handling(bytes).0;
                text.extend(decoded.encode_utf16());
                pieces.push(Piece {
                    cp_start,
                    cp_end: text.len(),
                    fc_base: start as u32,
                    compressed: true,
                });
            } else {
                let bytes = self.main.get(offset..offset + chars * 2).ok_or(BAD_DOC)?;
                text.extend(
                    bytes
                        .chunks_exact(2)
                        .map(|b| u16::from_le_bytes([b[0], b[1]])),
                );
                pieces.push(Piece {
                    cp_start,
                    cp_end: text.len(),
                    fc_base: offset as u32,
                    compressed: false,
                });
            }
        }
        Ok((text, pieces))
    }

    /// Page setup of the longest section; the output has a single section.
    fn page_setup(&self) -> PageSetup {
        self.read_page_setup().filter(PageSetup::is_usable).unwrap_or_default()
    }

    fn read_page_setup(&self) -> Option<PageSetup> {
        // `PlcfSed`: n + 1 character positions, then n 12-byte `Sed`s with `fcSepx` at offset 2.
        let start = u32_raw_at(&self.main, 0xCA)? as usize;
        let len = u32_raw_at(&self.main, 0xCE)? as usize;
        let plc = self.table.get(start..start.checked_add(len)?)?;
        let count = plc.len().checked_sub(4)? / 16;
        let longest = (0..count).max_by_key(|i| {
            let cp = |k: usize| u32_raw_at(plc, k * 4).unwrap_or(0);
            // On a tie, prefer the earlier section.
            (cp(i + 1).saturating_sub(cp(*i)), std::cmp::Reverse(*i))
        })?;
        let sepx = u32_raw_at(plc, (count + 1) * 4 + longest * 12 + 2)? as usize;
        let size = u16_opt(&self.main, sepx)? as usize;
        let grpprl = self.main.get(sepx.checked_add(2)?..sepx.checked_add(2 + size)?)?;
        if grpprl.is_empty() {
            return None;
        }

        // Word leaves out values equal to its own defaults, so start from those.
        let mut page = PageSetup { left: 1800, right: 1800, ..PageSetup::default() };
        let mut pos = 0;
        while let Some((sprm, operand)) = next_sprm(grpprl, &mut pos) {
            let Some(value) = u16_opt(operand, 0) else { continue };
            match sprm {
                0xB01F => page.width = value.into(),
                0xB020 => page.height = value.into(),
                0xB021 => page.left = value.into(),
                0xB022 => page.right = value.into(),
                0x9023 => page.top = (value as i16).into(),
                0x9024 => page.bottom = (value as i16).into(),
                _ => {}
            }
        }
        Some(page)
    }

    fn parse_papx_index(&self) -> Vec<PapxEntry> {
        let (Some(fc_off), Some(lcb)) = (u32_raw_at(&self.main, 0x0102), u32_raw_at(&self.main, 0x0106)) else {
            return Vec::new();
        };
        let (fc_off, lcb) = (fc_off as usize, lcb as usize);
        if lcb < 12 {
            return Vec::new();
        }
        let Some(plc) = self.table.get(fc_off..fc_off.saturating_add(lcb)) else {
            return Vec::new();
        };
        let n = (plc.len() - 4) / 8;
        let pn_base = (n + 1) * 4;
        let mut entries = Vec::new();

        for idx in 0..n {
            let Some(pn) = u32_raw_at(plc, pn_base + idx * 4) else {
                continue;
            };
            let page_start = (pn as usize).saturating_mul(512);
            let Some(fkp) = self.main.get(page_start..page_start + 512) else {
                continue;
            };
            let cpara = fkp[511] as usize;
            if cpara == 0 || (cpara + 1) * 4 + cpara * 13 > 511 {
                continue;
            }
            let bx_base = (cpara + 1) * 4;
            for i in 0..cpara {
                let (Some(fc_s), Some(fc_e)) = (u32_raw_at(fkp, i * 4), u32_raw_at(fkp, (i + 1) * 4)) else {
                    continue;
                };
                let b_off = fkp[bx_base + i * 13] as usize;
                let mut props = ParaProps::default();
                if b_off > 0 {
                    let p_off = b_off * 2;
                    if p_off < 511 {
                        let cb = fkp[p_off] as usize;
                        let grpprl = if cb == 0 {
                            if p_off + 4 <= 511 {
                                let cb2 = fkp[p_off + 1] as usize;
                                let end = (p_off + 2 + cb2 * 2).min(511);
                                fkp.get(p_off + 4..end).unwrap_or(&[])
                            } else {
                                &[]
                            }
                        } else if p_off + 3 <= 511 {
                            let end = (p_off + 1 + cb * 2 - 1).min(511);
                            fkp.get(p_off + 3..end).unwrap_or(&[])
                        } else {
                            &[]
                        };
                        decode_papx_sprms(grpprl, &self.data, &mut props, 0);
                    }
                }
                entries.push(PapxEntry {
                    fc_start: fc_s,
                    fc_end: fc_e,
                    props,
                });
            }
        }
        entries.sort_by_key(|e| e.fc_start);
        entries
    }

    fn parse_chpx_index(&self) -> Vec<ChpxEntry> {
        let (Some(fc_off), Some(lcb)) = (u32_raw_at(&self.main, 0x00FA), u32_raw_at(&self.main, 0x00FE)) else {
            return Vec::new();
        };
        let (fc_off, lcb) = (fc_off as usize, lcb as usize);
        if lcb < 12 {
            return Vec::new();
        }
        let Some(plc) = self.table.get(fc_off..fc_off.saturating_add(lcb)) else {
            return Vec::new();
        };
        let n = (plc.len() - 4) / 8;
        let pn_base = (n + 1) * 4;
        let mut entries = Vec::new();

        for idx in 0..n {
            let Some(pn) = u32_raw_at(plc, pn_base + idx * 4) else {
                continue;
            };
            let page_start = (pn as usize).saturating_mul(512);
            let Some(fkp) = self.main.get(page_start..page_start + 512) else {
                continue;
            };
            let crun = fkp[511] as usize;
            if crun == 0 || (crun + 1) * 4 + crun > 511 {
                continue;
            }
            let rgb_base = (crun + 1) * 4;
            for i in 0..crun {
                let (Some(fc_s), Some(fc_e)) = (u32_raw_at(fkp, i * 4), u32_raw_at(fkp, (i + 1) * 4)) else {
                    continue;
                };
                let b_off = fkp[rgb_base + i] as usize;
                let mut props = RunProps::default();
                if b_off > 0 {
                    let p_off = b_off * 2;
                    if p_off < 511 {
                        let cb = fkp[p_off] as usize;
                        let end = (p_off + 1 + cb).min(511);
                        if let Some(grpprl) = fkp.get(p_off + 1..end) {
                            decode_chpx_sprms(grpprl, &mut props);
                        }
                    }
                }
                entries.push(ChpxEntry {
                    fc_start: fc_s,
                    fc_end: fc_e,
                    props,
                });
            }
        }
        entries.sort_by_key(|e| e.fc_start);
        entries
    }

    fn parse_plcf_hdd(&self) -> Vec<usize> {
        let (Some(fc_off), Some(lcb)) = (u32_raw_at(&self.main, 0x00F2), u32_raw_at(&self.main, 0x00F6)) else {
            return Vec::new();
        };
        let (fc_off, lcb) = (fc_off as usize, lcb as usize);
        if lcb < 8 || lcb % 4 != 0 {
            return Vec::new();
        }
        let Some(slice) = self.table.get(fc_off..fc_off.saturating_add(lcb)) else {
            return Vec::new();
        };
        slice
            .chunks_exact(4)
            .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]) as usize)
            .collect()
    }
}

fn next_sprm<'a>(buf: &'a [u8], pos: &mut usize) -> Option<(u16, &'a [u8])> {
    if *pos + 2 > buf.len() {
        return None;
    }
    let op = u16::from_le_bytes([buf[*pos], buf[*pos + 1]]);
    *pos += 2;
    let spra = (op >> 13) & 0x7;
    let operand_len = match spra {
        0 | 1 => 1usize,
        2 | 4 | 5 => 2usize,
        3 => 4usize,
        7 => 3usize,
        6 => {
            if op == 0xD608 || op == 0xD606 {
                // sprmTDefTable / sprmTDefTable10 use a 2-byte size where cb = operand_len + 1
                let cb = u16_opt(buf, *pos)? as usize;
                *pos += 2;
                cb.saturating_sub(1)
            } else if op == 0xC615 {
                // sprmPChgTabs: 1-byte size, or extended form when byte == 255
                let b = *buf.get(*pos)? as usize;
                *pos += 1;
                if b == 255 {
                    let del = *buf.get(*pos)? as usize;
                    let after_del = *pos + 1 + del * 4;
                    let add = *buf.get(after_del)? as usize;
                    let total = 1 + del * 4 + 1 + add * 3;
                    let end = (*pos + total).min(buf.len());
                    let slice = &buf[*pos..end];
                    *pos = end;
                    return Some((op, slice));
                }
                b
            } else {
                let cb = *buf.get(*pos)? as usize;
                *pos += 1;
                cb
            }
        }
        _ => return None,
    };
    if *pos + operand_len > buf.len() {
        *pos = buf.len();
        return None;
    }
    let slice = &buf[*pos..*pos + operand_len];
    *pos += operand_len;
    Some((op, slice))
}

fn decode_papx_sprms(grpprl: &[u8], data_stream: &[u8], props: &mut ParaProps, depth: u8) {
    let mut pos = 0usize;
    while let Some((op, val)) = next_sprm(grpprl, &mut pos) {
        match op {
            0x2416 => {
                // sprmPFInTable
                props.in_table = val.first().copied().unwrap_or(0) != 0;
            }
            0x2417 => {
                // sprmPFTtp
                props.is_ttp = val.first().copied().unwrap_or(0) != 0;
            }
            0x6649 => {
                // sprmPItap (table nesting depth)
                if let Some(v) = u32_raw_at(val, 0) {
                    props.itap = v;
                    if v >= 1 {
                        props.in_table = true;
                    }
                }
            }
            0x2461 | 0x2403 => {
                // sprmPJc / sprmPJc80
                if let Some(&v) = val.first() {
                    props.align = ParaAlign::from_msdoc(v);
                }
            }
            0x845E | 0x840F => {
                // sprmPDxaLeft / sprmPDxaLeft80
                props.indent_left = i16_at(val, 0);
            }
            0x8460 | 0x8411 => {
                // sprmPDxaLeft1 / sprmPDxaLeft180
                props.indent_first_line = i16_at(val, 0);
            }
            0xD608 => {
                // sprmTDefTable
                if let Some(tdef) = decode_tdef_table(val) {
                    props.tdef = Some(tdef);
                }
            }
            0x6646 | 0x6645 => {
                // sprmPHugePapx: 4-byte offset into /Data stream pointing to u16 cb + grpprl
                if depth < 2 {
                    if let Some(off) = u32_raw_at(val, 0) {
                        let off = off as usize;
                        if let Some(cb) = u16_opt(data_stream, off) {
                            let start = off + 2;
                            let end = start.saturating_add(cb as usize).min(data_stream.len());
                            if let Some(overflow) = data_stream.get(start..end) {
                                decode_papx_sprms(overflow, data_stream, props, depth + 1);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if props.in_table && props.itap == 0 {
        props.itap = 1;
    }
}

fn decode_tdef_table(operand: &[u8]) -> Option<RowDef> {
    let itc_mac = *operand.first()? as usize;
    if itc_mac == 0 || itc_mac > 64 {
        return None;
    }
    let centers_end = 1 + (itc_mac + 1) * 2;
    if operand.len() < centers_end {
        return None;
    }
    let mut dxa_centers = Vec::with_capacity(itc_mac + 1);
    for i in 0..=itc_mac {
        dxa_centers.push(i16_at(operand, 1 + i * 2)?);
    }
    let mut cells = Vec::with_capacity(itc_mac);
    for i in 0..itc_mac {
        let tc_off = centers_end + i * 20;
        let def = if let Some(grf) = u16_opt(operand, tc_off) {
            let first_merged = (grf & 0x0001) != 0;
            let merged = (grf & 0x0002) != 0;
            let v_merge = if (grf & 0x0040) != 0 {
                Some(VMerge::Restart)
            } else if (grf & 0x0020) != 0 {
                Some(VMerge::Continue)
            } else {
                None
            };
            let vert_align = match (grf >> 7) & 0x0003 {
                1 => Some(VertAlign::Center),
                2 => Some(VertAlign::Bottom),
                _ => Some(VertAlign::Top),
            };
            CellDef {
                first_merged,
                merged,
                v_merge,
                vert_align,
            }
        } else {
            CellDef::default()
        };
        cells.push(def);
    }
    Some(RowDef { dxa_centers, cells })
}

fn decode_chpx_sprms(grpprl: &[u8], props: &mut RunProps) {
    let mut pos = 0usize;
    while let Some((op, val)) = next_sprm(grpprl, &mut pos) {
        match op {
            0x0835 | 0x085C => {
                // sprmCFBold / sprmCFBoldBi
                if let Some(&b) = val.first() {
                    if b == 0 {
                        props.bold = Some(false);
                    } else if b == 1 {
                        props.bold = Some(true);
                    }
                }
            }
            0x0836 | 0x085D => {
                // sprmCFItalic / sprmCFItalicBi
                if let Some(&b) = val.first() {
                    if b == 0 {
                        props.italic = Some(false);
                    } else if b == 1 {
                        props.italic = Some(true);
                    }
                }
            }
            0x4A43 | 0x4A61 => {
                // sprmCHps / sprmCHpsBi (half-points, e.g. 36 = 18pt)
                if let Some(hps) = u16_opt(val, 0) {
                    if (10..=144).contains(&hps) {
                        props.half_points = Some(hps);
                    }
                }
            }
            _ => {}
        }
    }
}

fn cp_to_fc(pieces: &[Piece], cp: usize) -> Option<u32> {
    let idx = pieces.partition_point(|p| p.cp_end <= cp);
    let p = pieces.get(idx)?;
    if cp < p.cp_start || cp >= p.cp_end {
        return None;
    }
    let delta = cp - p.cp_start;
    if p.compressed {
        Some(p.fc_base + delta as u32)
    } else {
        Some(p.fc_base + (delta * 2) as u32)
    }
}

fn papx_at_fc(entries: &[PapxEntry], fc: u32) -> Option<&ParaProps> {
    let idx = entries.partition_point(|e| e.fc_end <= fc);
    let entry = entries.get(idx)?;
    if fc >= entry.fc_start && fc < entry.fc_end {
        Some(&entry.props)
    } else {
        None
    }
}

fn chpx_at_fc(entries: &[ChpxEntry], fc: u32) -> RunProps {
    let idx = entries.partition_point(|e| e.fc_end <= fc);
    if let Some(entry) = entries.get(idx) {
        if fc >= entry.fc_start && fc < entry.fc_end {
            return entry.props;
        }
    }
    RunProps::default()
}

fn decode_utf16_with_cps(units: &[u16], base_cp: usize) -> Vec<(usize, char)> {
    let mut out = Vec::with_capacity(units.len());
    let mut i = 0usize;
    while i < units.len() {
        let u = units[i];
        let cp = base_cp + i;
        if (0xD800..=0xDBFF).contains(&u) {
            if let Some(&low) = units.get(i + 1) {
                if (0xDC00..=0xDFFF).contains(&low) {
                    let combined =
                        0x10000 + (((u as u32 - 0xD800) << 10) | (low as u32 - 0xDC00));
                    out.push((cp, char::from_u32(combined).unwrap_or(char::REPLACEMENT_CHARACTER)));
                    i += 2;
                    continue;
                }
            }
            out.push((cp, char::REPLACEMENT_CHARACTER));
            i += 1;
        } else if (0xDC00..=0xDFFF).contains(&u) {
            out.push((cp, char::REPLACEMENT_CHARACTER));
            i += 1;
        } else {
            out.push((cp, char::from_u32(u as u32).unwrap_or(char::REPLACEMENT_CHARACTER)));
            i += 1;
        }
    }
    out
}

fn push_run_char(runs: &mut Vec<RichRun>, ch: char, props: RunProps) {
    if let Some(last) = runs.last_mut() {
        if last.props == props {
            last.text.push(ch);
            return;
        }
    }
    let mut text = String::new();
    text.push(ch);
    runs.push(RichRun { text, props });
}

/// Deterministic FKP-driven parser for a CP range `[base_cp .. base_cp + units.len())`.
fn parse_blocks_with_fkp(
    units: &[u16],
    base_cp: usize,
    pieces: &[Piece],
    papx: &[PapxEntry],
    chpx: &[ChpxEntry],
) -> Vec<DocBlock> {
    let chars = decode_utf16_with_cps(units, base_cp);
    let mut blocks: Vec<DocBlock> = Vec::new();
    let mut pending_rows: Vec<RichTableRow> = Vec::new();
    let mut current_row_cells: Vec<RichTableCell> = Vec::new();
    let mut current_cell_paras: Vec<RichParagraph> = Vec::new();
    let mut current_runs: Vec<RichRun> = Vec::new();
    let mut fields: Vec<bool> = Vec::new();

    let flush_table = |pending_rows: &mut Vec<RichTableRow>,
                       current_row_cells: &mut Vec<RichTableCell>,
                       current_cell_paras: &mut Vec<RichParagraph>,
                       blocks: &mut Vec<DocBlock>| {
        if !current_cell_paras.is_empty() {
            current_row_cells.push(RichTableCell {
                paragraphs: std::mem::take(current_cell_paras),
            });
        }
        if !current_row_cells.is_empty() {
            pending_rows.push(RichTableRow {
                cells: std::mem::take(current_row_cells),
                tdef: None,
            });
        }
        if !pending_rows.is_empty() {
            blocks.push(DocBlock::Table(RichTable {
                rows: std::mem::take(pending_rows),
            }));
        }
    };

    for (cp, c) in chars {
        match c {
            '\u{13}' => fields.push(true),
            '\u{14}' => {
                if let Some(last) = fields.last_mut() {
                    *last = false;
                }
            }
            '\u{15}' => {
                fields.pop();
            }
            _ if fields.contains(&true) => {}
            '\r' | '\u{0C}' | '\u{07}' => {
                let props = cp_to_fc(pieces, cp)
                    .and_then(|fc| papx_at_fc(papx, fc))
                    .cloned()
                    .unwrap_or_default();

                let runs = std::mem::take(&mut current_runs);
                let para = RichParagraph {
                    align: props.align,
                    indent_left: props.indent_left,
                    indent_first_line: props.indent_first_line,
                    runs,
                };

                if props.in_table && props.is_ttp {
                    // Row-end TTP mark (`\u{07}` with sprmPFTtp=1)
                    if !current_cell_paras.is_empty() || !para.is_blank() {
                        if !para.is_blank() {
                            current_cell_paras.push(para);
                        }
                        if !current_cell_paras.is_empty() {
                            current_row_cells.push(RichTableCell {
                                paragraphs: std::mem::take(&mut current_cell_paras),
                            });
                        }
                    }
                    pending_rows.push(RichTableRow {
                        cells: std::mem::take(&mut current_row_cells),
                        tdef: props.tdef,
                    });
                } else if props.in_table || c == '\u{07}' {
                    // Inside a table cell (`sprmPFInTable=1` and NOT TTP)
                    current_cell_paras.push(para);
                    if c == '\u{07}' {
                        current_row_cells.push(RichTableCell {
                            paragraphs: std::mem::take(&mut current_cell_paras),
                        });
                    }
                } else {
                    // Normal body paragraph outside any table
                    flush_table(
                        &mut pending_rows,
                        &mut current_row_cells,
                        &mut current_cell_paras,
                        &mut blocks,
                    );
                    blocks.push(DocBlock::Paragraph(para));
                }
            }
            '\u{0B}' => {
                let rprops = cp_to_fc(pieces, cp)
                    .map(|fc| chpx_at_fc(chpx, fc))
                    .unwrap_or_default();
                push_run_char(&mut current_runs, '\n', rprops);
            }
            '\u{1E}' => {
                let rprops = cp_to_fc(pieces, cp)
                    .map(|fc| chpx_at_fc(chpx, fc))
                    .unwrap_or_default();
                push_run_char(&mut current_runs, '-', rprops);
            }
            '\t' => {
                let rprops = cp_to_fc(pieces, cp)
                    .map(|fc| chpx_at_fc(chpx, fc))
                    .unwrap_or_default();
                push_run_char(&mut current_runs, '\t', rprops);
            }
            ch if ch < ' ' => {}
            ch => {
                let rprops = cp_to_fc(pieces, cp)
                    .map(|fc| chpx_at_fc(chpx, fc))
                    .unwrap_or_default();
                push_run_char(&mut current_runs, ch, rprops);
            }
        }
    }

    if !current_runs.is_empty() {
        let para = RichParagraph {
            runs: std::mem::take(&mut current_runs),
            ..Default::default()
        };
        if !current_row_cells.is_empty() || !current_cell_paras.is_empty() {
            current_cell_paras.push(para);
        } else {
            flush_table(
                &mut pending_rows,
                &mut current_row_cells,
                &mut current_cell_paras,
                &mut blocks,
            );
            blocks.push(DocBlock::Paragraph(para));
        }
    }
    flush_table(
        &mut pending_rows,
        &mut current_row_cells,
        &mut current_cell_paras,
        &mut blocks,
    );
    blocks
}

/// Lookahead helper for no-FKP fallback: counts how many `\u{07}`-terminated cells appear before
/// the next `\u{07}\u{07}` row-end boundary (allowing multi-paragraph cells inside an active table).
fn peek_cells_until_double_bell(chars: &[char], start: usize, allow_col0_breaks: bool) -> Option<usize> {
    let mut idx = start;
    let mut cells = 0usize;
    let mut fields: Vec<bool> = Vec::new();
    let mut breaks_before_bell = 0usize;
    while idx < chars.len() {
        let c = chars[idx];
        idx += 1;
        match c {
            '\u{13}' => fields.push(true),
            '\u{14}' => {
                if let Some(last) = fields.last_mut() {
                    *last = false;
                }
            }
            '\u{15}' => {
                fields.pop();
            }
            _ if fields.contains(&true) => {}
            '\r' | '\u{0C}' => {
                if cells == 0 {
                    if !allow_col0_breaks {
                        return None;
                    }
                    breaks_before_bell += 1;
                    if breaks_before_bell > 48 {
                        return None;
                    }
                }
            }
            '\u{07}' => {
                cells += 1;
                if chars.get(idx) == Some(&'\u{07}') {
                    return Some(cells);
                }
            }
            _ => {}
        }
    }
    if cells > 0 { Some(cells) } else { None }
}

/// Upgraded heuristic fallback for minimal/synthetic `.doc` files that carry no `PlcfBtePapx`.
fn parse_doc_blocks_heuristic(units: &[u16]) -> Vec<DocBlock> {
    let chars: Vec<char> = char::decode_utf16(units.iter().copied())
        .map(|r| r.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect();
    let mut blocks: Vec<DocBlock> = Vec::new();
    let mut pending_rows: Vec<RichTableRow> = Vec::new();
    let mut expected_cols: Option<usize> = None;
    let mut current_row: Vec<RichTableCell> = Vec::new();
    let mut current_cell_paras: Vec<RichParagraph> = Vec::new();
    let mut current = String::new();
    let mut fields: Vec<bool> = Vec::new();

    let flush_table = |pending_rows: &mut Vec<RichTableRow>,
                       expected_cols: &mut Option<usize>,
                       blocks: &mut Vec<DocBlock>| {
        if !pending_rows.is_empty() {
            blocks.push(DocBlock::Table(RichTable {
                rows: std::mem::take(pending_rows),
            }));
        }
        *expected_cols = None;
    };

    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        i += 1;
        match c {
            '\u{13}' => fields.push(true),
            '\u{14}' => {
                if let Some(last) = fields.last_mut() {
                    *last = false;
                }
            }
            '\u{15}' => {
                fields.pop();
            }
            _ if fields.contains(&true) => {}
            '\r' | '\u{0C}' => {
                if !current_row.is_empty() {
                    current_cell_paras.push(RichParagraph::plain(std::mem::take(&mut current)));
                } else if !pending_rows.is_empty()
                    && expected_cols.is_some_and(|exp| {
                        peek_cells_until_double_bell(&chars, i, false) == Some(exp)
                            || (exp >= 1 && peek_cells_until_double_bell(&chars, i, true) == Some(1))
                    })
                {
                    current_cell_paras.push(RichParagraph::plain(std::mem::take(&mut current)));
                } else {
                    flush_table(&mut pending_rows, &mut expected_cols, &mut blocks);
                    blocks.push(DocBlock::Paragraph(RichParagraph::plain(std::mem::take(
                        &mut current,
                    ))));
                }
            }
            '\u{07}' => {
                let mut bell_run = 1usize;
                while chars.get(i) == Some(&'\u{07}') {
                    bell_run += 1;
                    i += 1;
                }
                current_cell_paras.push(RichParagraph::plain(std::mem::take(&mut current)));
                current_row.push(RichTableCell {
                    paragraphs: std::mem::take(&mut current_cell_paras),
                });
                let mut rem = bell_run - 1;

                while rem > 0 {
                    match expected_cols {
                        Some(exp) => {
                            if current_row.len() >= exp {
                                rem -= 1;
                                pending_rows.push(RichTableRow {
                                    cells: std::mem::take(&mut current_row),
                                    tdef: None,
                                });
                            } else if rem > 1 {
                                rem -= 1;
                                current_row.push(RichTableCell {
                                    paragraphs: vec![RichParagraph::default()],
                                });
                            } else {
                                let next_cells =
                                    peek_cells_until_double_bell(&chars, i, false).unwrap_or(0);
                                if next_cells > 0 && current_row.len() + 1 + next_cells == exp {
                                    rem -= 1;
                                    current_row.push(RichTableCell {
                                        paragraphs: vec![RichParagraph::default()],
                                    });
                                } else {
                                    rem -= 1;
                                    pending_rows.push(RichTableRow {
                                        cells: std::mem::take(&mut current_row),
                                        tdef: None,
                                    });
                                }
                            }
                        }
                        None => {
                            if rem > 1 {
                                rem -= 1;
                                current_row.push(RichTableCell {
                                    paragraphs: vec![RichParagraph::default()],
                                });
                            } else {
                                rem -= 1;
                                let finished = std::mem::take(&mut current_row);
                                expected_cols = Some(finished.len().max(1));
                                pending_rows.push(RichTableRow {
                                    cells: finished,
                                    tdef: None,
                                });
                            }
                        }
                    }
                }
            }
            '\u{0B}' => current.push('\n'),
            '\u{1E}' => current.push('-'),
            '\t' => current.push('\t'),
            c if c < ' ' => {}
            c => current.push(c),
        }
    }
    if !current_cell_paras.is_empty() || !current_row.is_empty() {
        if !current.is_empty() {
            current_cell_paras.push(RichParagraph::plain(std::mem::take(&mut current)));
        }
        if !current_cell_paras.is_empty() {
            current_row.push(RichTableCell {
                paragraphs: std::mem::take(&mut current_cell_paras),
            });
        }
        if !current_row.is_empty() {
            pending_rows.push(RichTableRow {
                cells: current_row,
                tdef: None,
            });
        }
    }
    flush_table(&mut pending_rows, &mut expected_cols, &mut blocks);
    if !current.is_empty() {
        blocks.push(DocBlock::Paragraph(RichParagraph::plain(current)));
    }
    blocks
}

fn blocks_to_plain_paragraphs(blocks: Vec<DocBlock>) -> Vec<RichParagraph> {
    let mut out = Vec::new();
    for blk in blocks {
        match blk {
            DocBlock::Paragraph(p) if !p.is_blank() => out.push(p),
            DocBlock::Table(t) => {
                for row in t.rows {
                    for cell in row.cells {
                        for p in cell.paragraphs {
                            if !p.is_blank() {
                                out.push(p);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    out
}

struct StructuredDoc {
    used_fkp: bool,
    body: Vec<DocBlock>,
    headers: Vec<RichParagraph>,
    footers: Vec<RichParagraph>,
}

impl WordBinary {
    fn parse_structured(&self) -> Result<StructuredDoc, String> {
        let (text, pieces) = self.read_pieces_and_text()?;
        let ccp_text = u32_at(&self.main, 0x4C)?.min(text.len());
        let ccp_ftn = u32_raw_at(&self.main, 0x50).unwrap_or(0) as usize;
        let ccp_hdd = u32_raw_at(&self.main, 0x54).unwrap_or(0) as usize;

        let papx = self.parse_papx_index();
        let chpx = self.parse_chpx_index();
        let used_fkp = !papx.is_empty();

        let parse_range = |start: usize, end: usize| -> Vec<DocBlock> {
            let s = start.min(text.len());
            let e = end.min(text.len());
            if s >= e {
                return Vec::new();
            }
            if used_fkp {
                parse_blocks_with_fkp(&text[s..e], s, &pieces, &papx, &chpx)
            } else {
                parse_doc_blocks_heuristic(&text[s..e])
            }
        };

        let mut body = parse_range(0, ccp_text);
        while matches!(body.last(), Some(DocBlock::Paragraph(p)) if p.is_blank()) {
            body.pop();
        }

        // Footnotes (`ccpText .. ccpText + ccpFtn`)
        let ftn_start = ccp_text;
        let ftn_end = ftn_start.saturating_add(ccp_ftn).min(text.len());
        for blk in parse_range(ftn_start, ftn_end) {
            if !is_empty_block(&blk) {
                body.push(blk);
            }
        }

        // Header / Footer subdocument (`ccpHdd`) separated into word/header1.xml & word/footer1.xml
        let hdd_start = ftn_end;
        let hdd_end = hdd_start.saturating_add(ccp_hdd).min(text.len());
        let mut headers = Vec::new();
        let mut footers = Vec::new();

        if hdd_end > hdd_start {
            let hdd_cps = self.parse_plcf_hdd();
            if hdd_cps.len() >= 13 {
                for story_idx in 6..hdd_cps.len() - 1 {
                    let s = hdd_start.saturating_add(hdd_cps[story_idx]).min(hdd_end);
                    let e = hdd_start.saturating_add(hdd_cps[story_idx + 1]).min(hdd_end);
                    if s >= e {
                        continue;
                    }
                    let paras = blocks_to_plain_paragraphs(parse_range(s, e));
                    if paras.is_empty() {
                        continue;
                    }
                    // Per [MS-DOC] PlcfHdd: stories 6..8 = headers, 9..11 = footers (repeating every 6 per section)
                    let is_header = (story_idx - 6) % 6 < 3;
                    if is_header {
                        headers.extend(paras);
                    } else {
                        footers.extend(paras);
                    }
                }
            } else {
                for p in blocks_to_plain_paragraphs(parse_range(hdd_start, hdd_end)) {
                    let t = p.plain_text();
                    let trimmed = t.trim();
                    if trimmed.chars().all(|c| c.is_ascii_digit() || c == '-' || c == ' ') {
                        footers.push(p);
                    } else {
                        headers.push(p);
                    }
                }
            }
        }

        // Remaining stories (comments, endnotes, textboxes) stay in body so no sensitive text is missed
        if hdd_end < text.len() {
            for blk in parse_range(hdd_end, text.len()) {
                if !is_empty_block(&blk) {
                    body.push(blk);
                }
            }
        }

        Ok(StructuredDoc {
            used_fkp,
            body,
            headers,
            footers,
        })
    }
}

fn is_empty_block(blk: &DocBlock) -> bool {
    match blk {
        DocBlock::Paragraph(p) => p.is_blank(),
        DocBlock::Table(t) => t.rows.is_empty(),
    }
}

fn append_rich_paragraph_xml(out: &mut String, para: &RichParagraph) {
    out.push_str("<w:p>");
    let has_ppr =
        para.align.is_some() || para.indent_left.is_some() || para.indent_first_line.is_some();
    if has_ppr {
        out.push_str("<w:pPr>");
        if let Some(align) = para.align {
            out.push_str(&format!("<w:jc w:val=\"{}\"/>", align.as_ooxml()));
        }
        if para.indent_left.is_some() || para.indent_first_line.is_some() {
            out.push_str("<w:ind");
            if let Some(left) = para.indent_left {
                if left > 0 {
                    out.push_str(&format!(" w:left=\"{left}\""));
                }
            }
            if let Some(first) = para.indent_first_line {
                if first > 0 {
                    out.push_str(&format!(" w:firstLine=\"{first}\""));
                } else if first < 0 {
                    out.push_str(&format!(" w:hanging=\"{}\"", first.unsigned_abs()));
                }
            }
            out.push_str("/>");
        }
        out.push_str("</w:pPr>");
    }

    for run in &para.runs {
        let mut rpr = String::new();
        if run.props.bold == Some(true) {
            rpr.push_str("<w:b/><w:bCs/>");
        }
        if run.props.italic == Some(true) {
            rpr.push_str("<w:i/><w:iCs/>");
        }
        if let Some(hps) = run.props.half_points {
            rpr.push_str(&format!("<w:sz w:val=\"{hps}\"/><w:szCs w:val=\"{hps}\"/>"));
        }
        let rpr_tag = if rpr.is_empty() {
            String::new()
        } else {
            format!("<w:rPr>{rpr}</w:rPr>")
        };

        for (li, line) in run.text.split('\n').enumerate() {
            if li > 0 {
                out.push_str(&format!("<w:r>{rpr_tag}<w:br/></w:r>"));
            }
            for (ti, text) in line.split('\t').enumerate() {
                if ti > 0 {
                    out.push_str(&format!("<w:r>{rpr_tag}<w:tab/></w:r>"));
                }
                if !text.is_empty() {
                    out.push_str(&format!("<w:r>{rpr_tag}<w:t xml:space=\"preserve\">"));
                    out.push_str(&quick_xml::escape::escape(text));
                    out.push_str("</w:t></w:r>");
                }
            }
        }
    }
    out.push_str("</w:p>");
}

fn visual_line_width(cell: &RichTableCell) -> usize {
    cell.paragraphs
        .iter()
        .flat_map(|p| p.plain_text().split('\n').map(str::to_string).collect::<Vec<_>>())
        .map(|line| {
            line.trim()
                .chars()
                .map(|c| if c.is_ascii() { 1 } else { 2 })
                .sum::<usize>()
        })
        .max()
        .unwrap_or(0)
}

fn compute_weighted_column_widths(rows: &[RichTableRow], max_cols: usize, total_dxa: u32) -> Vec<u32> {
    if max_cols <= 1 {
        return vec![total_dxa];
    }
    let min_col = MIN_TABLE_COL_DXA.min(total_dxa / max_cols as u32);
    let distributable = total_dxa.saturating_sub(min_col * max_cols as u32);

    let weights: Vec<f64> = (0..max_cols)
        .map(|col_idx| {
            let max_vis = rows
                .iter()
                .filter(|r| r.cells.len() == max_cols)
                .filter_map(|r| r.cells.get(col_idx))
                .map(visual_line_width)
                .max()
                .or_else(|| {
                    rows.iter()
                        .filter_map(|r| r.cells.get(col_idx))
                        .map(visual_line_width)
                        .max()
                })
                .unwrap_or(0)
                .clamp(4, 80);
            (max_vis as f64).powf(0.85)
        })
        .collect();
    let weight_sum: f64 = weights.iter().sum::<f64>().max(1.0);

    let mut widths: Vec<u32> = weights
        .iter()
        .map(|w| min_col + ((distributable as f64) * (*w / weight_sum)).round() as u32)
        .collect();

    let sum: u32 = widths.iter().sum();
    if sum != total_dxa {
        let target_idx = widths
            .iter()
            .enumerate()
            .max_by_key(|(_, &w)| w)
            .map(|(idx, _)| idx)
            .unwrap_or(0);
        if sum < total_dxa {
            widths[target_idx] += total_dxa - sum;
        } else {
            widths[target_idx] = widths[target_idx].saturating_sub(sum - total_dxa);
        }
    }
    widths
}

/// Interval-union grid reconstruction from MS-DOC `sprmTDefTable` `dxaCenter[]` across all rows.
/// Clusters X coordinates within `±20 dxa` so every row maps deterministically to `<w:tblGrid>` + `<w:gridSpan>`.
fn build_fkp_grid(rows: &[RichTableRow], content_width: u32) -> Option<(Vec<i32>, Vec<u32>, u32)> {
    let mut raw_xs: Vec<i32> = Vec::new();
    for row in rows {
        if let Some(ref tdef) = row.tdef {
            if tdef.dxa_centers.len() >= 2 {
                for &x in &tdef.dxa_centers {
                    raw_xs.push(x as i32);
                }
            }
        }
    }
    if raw_xs.len() < 2 {
        return None;
    }
    raw_xs.sort_unstable();
    let mut clustered: Vec<i32> = Vec::new();
    for x in raw_xs {
        if let Some(&last) = clustered.last() {
            if (x - last).abs() <= GRID_CLUSTER_TOLERANCE_DXA {
                continue;
            }
        }
        clustered.push(x);
    }
    if clustered.len() < 2 {
        return None;
    }

    let raw_total = (clustered.last().unwrap() - clustered[0]).max(1) as u32;
    let raw_cols: Vec<u32> = clustered
        .windows(2)
        .map(|w| (w[1] - w[0]).max(120) as u32)
        .collect();

    let (cols, total) = if raw_total > content_width * 3 / 2 || raw_total < 1200 {
        let sum_raw: u32 = raw_cols.iter().sum::<u32>().max(1);
        let mut scaled: Vec<u32> = raw_cols
            .iter()
            .map(|&w| ((w as f64 / sum_raw as f64) * content_width as f64).round().max(240.0) as u32)
            .collect();
        let s: u32 = scaled.iter().sum();
        if let Some((idx, _)) = scaled.iter().enumerate().max_by_key(|(_, &w)| w) {
            if s < content_width {
                scaled[idx] += content_width - s;
            } else if s > content_width {
                scaled[idx] = scaled[idx].saturating_sub(s - content_width);
            }
        }
        (scaled, content_width)
    } else {
        let sum_cols: u32 = raw_cols.iter().sum();
        (raw_cols, sum_cols)
    };

    Some((clustered, cols, total))
}

fn nearest_grid_index(clustered: &[i32], x: i32) -> usize {
    clustered
        .iter()
        .enumerate()
        .min_by_key(|(_, &gx)| (gx - x).abs())
        .map(|(idx, _)| idx)
        .unwrap_or(0)
}

fn append_table_xml(body: &mut String, table: &RichTable, page: &PageSetup, has_merged_cells: &mut bool) {
    if table.rows.is_empty() {
        return;
    }
    let content_width = page.content_width();
    let fkp_grid = build_fkp_grid(&table.rows, content_width);
    let (grid_cols, total_w) = match &fkp_grid {
        Some((_, cols, total)) => (cols.clone(), *total),
        None => {
            let max_cols = table
                .rows
                .iter()
                .map(|r| r.cells.len())
                .max()
                .unwrap_or(1)
                .max(1);
            (
                compute_weighted_column_widths(&table.rows, max_cols, content_width),
                content_width,
            )
        }
    };

    // Column positions are measured from the left margin to the border; `tblInd` is measured to the
    // text inside the first cell. Skip it when the table would leave the page.
    let indent = fkp_grid
        .as_ref()
        .map(|(xs, _, _)| xs[0])
        .filter(|x| *x >= -(page.left as i32) && x + total_w as i32 <= (page.width - page.left) as i32)
        .map(|x| format!("<w:tblInd w:w=\"{}\" w:type=\"dxa\"/>", x + TABLE_CELL_MARGIN_DXA))
        .unwrap_or_default();

    body.push_str(&format!(
        "<w:tbl><w:tblPr>\
         <w:tblW w:w=\"{total_w}\" w:type=\"dxa\"/>\
         {indent}\
         <w:tblBorders>\
         <w:top w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
         <w:left w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
         <w:bottom w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
         <w:right w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
         <w:insideH w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
         <w:insideV w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"595959\"/>\
         </w:tblBorders>\
         <w:tblLayout w:type=\"fixed\"/>\
         <w:tblCellMar>\
         <w:top w:w=\"80\" w:type=\"dxa\"/>\
         <w:left w:w=\"108\" w:type=\"dxa\"/>\
         <w:bottom w:w=\"80\" w:type=\"dxa\"/>\
         <w:right w:w=\"108\" w:type=\"dxa\"/>\
         </w:tblCellMar>\
         </w:tblPr><w:tblGrid>"
    ));
    for &w in &grid_cols {
        body.push_str(&format!("<w:gridCol w:w=\"{w}\"/>"));
    }
    body.push_str("</w:tblGrid>");

    let total_grid_cols = grid_cols.len();
    for row in &table.rows {
        body.push_str("<w:tr>");
        if let (Some((clustered, _, _)), Some(ref tdef)) = (&fkp_grid, &row.tdef) {
            if tdef.dxa_centers.len() >= 2 {
                let itc_mac = tdef.dxa_centers.len() - 1;
                let row_start_col = nearest_grid_index(clustered, tdef.dxa_centers[0] as i32);
                let row_end_col = nearest_grid_index(clustered, *tdef.dxa_centers.last().unwrap() as i32);
                let grid_after = total_grid_cols.saturating_sub(row_end_col);
                if row_start_col > 0 || grid_after > 0 {
                    body.push_str("<w:trPr>");
                    if row_start_col > 0 {
                        body.push_str(&format!("<w:gridBefore w:val=\"{row_start_col}\"/>"));
                    }
                    if grid_after > 0 {
                        body.push_str(&format!("<w:gridAfter w:val=\"{grid_after}\"/>"));
                    }
                    body.push_str("</w:trPr>");
                }

                let mut ci = 0usize;
                while ci < itc_mac {
                    let def = tdef.cells.get(ci);
                    // Handle legacy Word horizontal merge flags (`fFirstMerged` + following `fMerged`)
                    let mut end_ci = ci + 1;
                    if def.is_some_and(|d| d.first_merged) {
                        while end_ci < itc_mac && tdef.cells.get(end_ci).is_some_and(|d| d.merged) {
                            end_ci += 1;
                        }
                    }
                    let g_start = nearest_grid_index(clustered, tdef.dxa_centers[ci] as i32);
                    let g_end = nearest_grid_index(clustered, tdef.dxa_centers[end_ci] as i32)
                        .max(g_start + 1)
                        .min(total_grid_cols);
                    let span = (g_end - g_start).max(1);
                    let tc_w: u32 = grid_cols[g_start..g_end].iter().sum();

                    body.push_str("<w:tc><w:tcPr>");
                    body.push_str(&format!("<w:tcW w:w=\"{tc_w}\" w:type=\"dxa\"/>"));
                    if span > 1 {
                        *has_merged_cells = true;
                        body.push_str(&format!("<w:gridSpan w:val=\"{span}\"/>"));
                    }
                    if let Some(vm) = def.and_then(|d| d.v_merge) {
                        *has_merged_cells = true;
                        match vm {
                            VMerge::Restart => body.push_str("<w:vMerge w:val=\"restart\"/>"),
                            VMerge::Continue => body.push_str("<w:vMerge/>"),
                        }
                    }
                    if let Some(va) = def.and_then(|d| d.vert_align) {
                        match va {
                            VertAlign::Center => body.push_str("<w:vAlign w:val=\"center\"/>"),
                            VertAlign::Bottom => body.push_str("<w:vAlign w:val=\"bottom\"/>"),
                            VertAlign::Top => {}
                        }
                    }
                    body.push_str("</w:tcPr>");

                    let mut emitted = false;
                    for merge_idx in ci..end_ci {
                        if let Some(cell) = row.cells.get(merge_idx) {
                            for p in &cell.paragraphs {
                                append_rich_paragraph_xml(body, p);
                                emitted = true;
                            }
                        }
                    }
                    if !emitted {
                        body.push_str("<w:p/>");
                    }
                    body.push_str("</w:tc>");
                    ci = end_ci;
                }
                body.push_str("</w:tr>");
                continue;
            }
        }

        // Fallback row emission (no tdef): if row has fewer cells than grid_cols, span last cell
        // instead of emitting phantom empty columns.
        let cell_count = row.cells.len();
        if cell_count == 0 {
            let tc_w: u32 = grid_cols.iter().sum();
            body.push_str(&format!("<w:tc><w:tcPr><w:tcW w:w=\"{tc_w}\" w:type=\"dxa\"/>"));
            if total_grid_cols > 1 {
                *has_merged_cells = true;
                body.push_str(&format!("<w:gridSpan w:val=\"{total_grid_cols}\"/>"));
            }
            body.push_str("</w:tcPr><w:p/></w:tc>");
        } else {
            for (idx, cell) in row.cells.iter().enumerate() {
                if idx >= total_grid_cols {
                    break;
                }
                let is_last_and_short = idx + 1 == cell_count && cell_count < total_grid_cols;
                let span = if is_last_and_short {
                    total_grid_cols - idx
                } else {
                    1
                };
                let tc_w: u32 = grid_cols[idx..idx + span].iter().sum();
                body.push_str("<w:tc><w:tcPr>");
                body.push_str(&format!("<w:tcW w:w=\"{tc_w}\" w:type=\"dxa\"/>"));
                if span > 1 {
                    *has_merged_cells = true;
                    body.push_str(&format!("<w:gridSpan w:val=\"{span}\"/>"));
                }
                body.push_str("</w:tcPr>");
                if cell.paragraphs.is_empty() {
                    body.push_str("<w:p/>");
                } else {
                    for p in &cell.paragraphs {
                        append_rich_paragraph_xml(body, p);
                    }
                }
                body.push_str("</w:tc>");
            }
        }
        body.push_str("</w:tr>");
    }
    body.push_str("</w:tbl>");
}

fn build_hdr_ftr_xml(root_tag: &str, paras: &[RichParagraph]) -> String {
    let mut inner = String::new();
    for p in paras {
        append_rich_paragraph_xml(&mut inner, p);
    }
    format!("{XML_HEAD}<w:{root_tag} xmlns:w=\"{W_NS}\">{inner}</w:{root_tag}>")
}

fn content_types_xml(parts: &[(&str, &str)]) -> String {
    let overrides: String = parts
        .iter()
        .map(|(name, kind)| {
            format!(r#"<Override PartName="{name}" ContentType="application/vnd.openxmlformats-officedocument.{kind}+xml"/>"#)
        })
        .collect();
    format!(
        r#"{XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>{overrides}</Types>"#
    )
}

fn root_rels_xml(target: &str) -> String {
    format!(
        r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL_NS}/officeDocument" Target="{target}"/></Relationships>"#
    )
}

fn write_zip_parts(path: &Path, parts: &[(String, String)]) -> Result<(), String> {
    let err = |e: String| format!("生成转换文件失败: {e}");
    let mut zip = ZipWriter::new(File::create(path).map_err(|e| err(e.to_string()))?);
    for (name, content) in parts {
        zip.start_file(name.as_str(), SimpleFileOptions::default())
            .map_err(|e| err(e.to_string()))?;
        zip.write_all(content.as_bytes())
            .map_err(|e| err(e.to_string()))?;
    }
    zip.finish().map_err(|e| err(e.to_string()))?;
    Ok(())
}

/// Converts a Word 97-2003 binary `.doc` / `.wps` file directly into a structured `.docx` package.
pub fn convert_doc_to_structured_docx(src: &Path, out_path: &Path) -> Result<BuiltInDocResult, String> {
    if let Some(pseudo) = detect_pseudo_doc_format(src) {
        return Err(pseudo.actionable_error());
    }
    let wb = WordBinary::open(src)?;
    let doc = wb.parse_structured()?;
    let page = wb.page_setup();

    let mut body_xml = String::new();
    let mut table_count = 0usize;
    let mut has_merged_cells = false;

    for blk in &doc.body {
        match blk {
            DocBlock::Paragraph(p) => append_rich_paragraph_xml(&mut body_xml, p),
            DocBlock::Table(t) => {
                table_count += 1;
                append_table_xml(&mut body_xml, t, &page, &mut has_merged_cells);
            }
        }
    }

    let mut content_types: Vec<(&str, &str)> = vec![("/word/document.xml", "wordprocessingml.document.main")];
    let mut doc_rels = String::new();
    let mut sect_refs = String::new();
    let mut parts: Vec<(String, String)> = Vec::new();

    if !doc.headers.is_empty() {
        content_types.push(("/word/header1.xml", "wordprocessingml.header"));
        doc_rels.push_str(&format!(
            r#"<Relationship Id="rId1" Type="{REL_NS}/header" Target="header1.xml"/>"#
        ));
        sect_refs.push_str(r#"<w:headerReference w:type="default" r:id="rId1"/>"#);
        parts.push((
            "word/header1.xml".to_string(),
            build_hdr_ftr_xml("hdr", &doc.headers),
        ));
    }
    if !doc.footers.is_empty() {
        content_types.push(("/word/footer1.xml", "wordprocessingml.footer"));
        doc_rels.push_str(&format!(
            r#"<Relationship Id="rId2" Type="{REL_NS}/footer" Target="footer1.xml"/>"#
        ));
        sect_refs.push_str(r#"<w:footerReference w:type="default" r:id="rId2"/>"#);
        parts.push((
            "word/footer1.xml".to_string(),
            build_hdr_ftr_xml("ftr", &doc.footers),
        ));
    }

    if !doc_rels.is_empty() {
        parts.push((
            "word/_rels/document.xml.rels".to_string(),
            format!(
                r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{doc_rels}</Relationships>"#
            ),
        ));
    }

    let PageSetup { width, height, top, bottom, left, right } = page;
    let orient = if width > height { " w:orient=\"landscape\"" } else { "" };
    let document_xml = format!(
        "{XML_HEAD}\
<w:document xmlns:w=\"{W_NS}\" xmlns:r=\"{REL_NS}\">\
<w:body>{body_xml}\
<w:sectPr>{sect_refs}\
<w:pgSz w:w=\"{width}\" w:h=\"{height}\"{orient}/>\
<w:pgMar w:top=\"{top}\" w:right=\"{right}\" w:bottom=\"{bottom}\" w:left=\"{left}\" w:header=\"720\" w:footer=\"720\" w:gutter=\"0\"/>\
</w:sectPr>\
</w:body></w:document>"
    );

    parts.push(("[Content_Types].xml".to_string(), content_types_xml(&content_types)));
    parts.push(("_rels/.rels".to_string(), root_rels_xml("word/document.xml")));
    parts.push(("word/document.xml".to_string(), document_xml));

    write_zip_parts(out_path, &parts)?;
    Ok(BuiltInDocResult {
        used_fkp: doc.used_fkp,
        table_count,
        has_merged_cells,
    })
}

#[cfg(test)]
pub(crate) fn clean_paragraphs_heuristic(units: &[u16]) -> Vec<String> {
    let mut out = Vec::new();
    for blk in parse_doc_blocks_heuristic(units) {
        match blk {
            DocBlock::Paragraph(p) => out.push(p.plain_text()),
            DocBlock::Table(t) => {
                for row in t.rows {
                    let cells: Vec<String> = row
                        .cells
                        .into_iter()
                        .map(|c| {
                            c.paragraphs
                                .into_iter()
                                .map(|p| p.plain_text())
                                .collect::<Vec<_>>()
                                .join("\n")
                        })
                        .collect();
                    out.push(cells.join("\t"));
                }
            }
        }
    }
    out
}
