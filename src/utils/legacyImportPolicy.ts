import {
  FormatFidelity,
  LegacyImportPromptMode,
  LoadedFile,
  exportExt,
  isLegacyOfficeExt,
  resolveDocFormatFidelity,
} from "../types";

export type LegacyDecisionTier = "lossless" | "degraded" | "pseudo_doc_blocked";

export type PseudoDocKind = "rtf" | "html" | "word_xml_2003";

export interface LegacyDecisionItem {
  tier: LegacyDecisionTier;
  name: string;
  ext: string;
  targetExt: string;
  sourcePath: string;
  fidelity?: FormatFidelity;
  loadedFile?: LoadedFile;
  pseudoKind?: PseudoDocKind;
  pseudoLabel?: string;
  preservedSummary: string;
  changedSummary: string;
  appLabel: string;
  rowSubtitle: string;
}

export interface LegacyBatchPartition {
  /** Native modern docs, lossless COM docs (unless always_ask), or legacy docs when mode === 'never'. */
  immediateFiles: LoadedFile[];
  /** Non-pseudo load errors to keep surfacing via normal toast. */
  otherErrors: string[];
  /** Legacy items requiring user confirmation (Tier 2 degraded, or Tier 1 under always_ask). */
  confirmItems: LegacyDecisionItem[];
  /** OA pseudo-.doc files that cannot be parsed directly without Save As .docx (Tier 3, always shown). */
  blockedItems: LegacyDecisionItem[];
}

export function officeAppLabelForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case "xls":
    case "et":
      return "WPS / Excel";
    case "ppt":
    case "dps":
      return "WPS / PowerPoint";
    default:
      return "WPS / Word";
  }
}

export function describeLegacyFidelityPlain(
  ext: string,
  fidelity: FormatFidelity
): { preserved: string; changed: string; rowSubtitle: string } {
  const lower = ext.toLowerCase();
  const target = exportExt(lower);
  if (fidelity === "converted_full" || fidelity === "exact_xml") {
    return {
      preserved: "正文文字、表格、图片、字体和原有排版样式",
      changed: "无明显变化（脱敏后会另存为新版格式）",
      rowSubtitle: `脱敏后另存为 .${target}，排版和图片完整保留`,
    };
  }
  if (lower === "xls" || lower === "et") {
    return {
      preserved: "所有工作表里的文字和数字内容",
      changed: "公式、合并单元格、列宽颜色和表格样式",
      rowSubtitle: `另存为 .${target} · 保住文字和数字，公式与样式可能会变`,
    };
  }
  if (lower === "ppt" || lower === "dps") {
    return {
      preserved: "每页幻灯片里的正文文字",
      changed: "页面版式、背景样式、动画和图片",
      rowSubtitle: `另存为 .${target} · 仅保住文字，页面排版和图片可能会变`,
    };
  }
  if (fidelity === "structured_builtin") {
    return {
      preserved: "正文文字、常规表格与合并单元格、基本对齐和页眉页脚",
      changed: "文档里的图片、特殊字体、页边距或复杂排版细节",
      rowSubtitle: `另存为 .${target} · 保住文字和合并表格，图片或复杂排版可能微调`,
    };
  }
  return {
    preserved: "正文文字与基础表格内容",
    changed: "文档里的图片、特殊字体、复杂合并格与排版细节",
    rowSubtitle: `另存为 .${target} · 保住基础文字和表格，复杂排版和图片可能会变`,
  };
}

export function parsePseudoDocLoadError(rawErr: string): {
  code: "PSEUDO_DOC_RTF" | "PSEUDO_DOC_HTML" | "PSEUDO_DOC_XML";
  pseudoKind: PseudoDocKind;
  pseudoLabel: string;
  sourcePath: string;
  name: string;
} | null {
  const structuredMatch = /^\[(PSEUDO_DOC_(?:RTF|HTML|XML))(?:\|([^\]]+))?\]\s*(.+)$/.exec(
    rawErr.trim()
  );
  let code: "PSEUDO_DOC_RTF" | "PSEUDO_DOC_HTML" | "PSEUDO_DOC_XML" | null = null;
  let sourcePath = "";
  let rest = rawErr.trim();

  if (structuredMatch) {
    code = structuredMatch[1] as "PSEUDO_DOC_RTF" | "PSEUDO_DOC_HTML" | "PSEUDO_DOC_XML";
    sourcePath = (structuredMatch[2] ?? "").trim();
    rest = structuredMatch[3].trim();
  } else if (rawErr.includes("实际为 RTF 富文本格式")) {
    code = "PSEUDO_DOC_RTF";
  } else if (rawErr.includes("实际为网页（HTML / MHTML）导出格式")) {
    code = "PSEUDO_DOC_HTML";
  } else if (rawErr.includes("实际为 Word 2003 XML 格式")) {
    code = "PSEUDO_DOC_XML";
  }

  if (!code) return null;

  const pseudoKind: PseudoDocKind =
    code === "PSEUDO_DOC_RTF"
      ? "rtf"
      : code === "PSEUDO_DOC_HTML"
      ? "html"
      : "word_xml_2003";

  const pseudoLabel =
    pseudoKind === "rtf"
      ? "富文本（RTF）格式"
      : pseudoKind === "html"
      ? "网页（HTML）格式"
      : "早期 XML 格式";

  const colonIdx = rest.indexOf("：");
  let name = colonIdx > 0 ? rest.slice(0, colonIdx).trim() : "";
  if (!name && sourcePath) {
    name = sourcePath.split(/[\\/]/).pop() || "未命名文档.doc";
  }
  if (!name) {
    name = "未命名文档.doc";
  }

  return {
    code,
    pseudoKind,
    pseudoLabel,
    sourcePath,
    name,
  };
}

export function partitionLoadedLegacyBatch(
  loaded: Array<{ ok?: LoadedFile; err?: string }>,
  mode: LegacyImportPromptMode = "ask_on_degraded"
): LegacyBatchPartition {
  const immediateFiles: LoadedFile[] = [];
  const otherErrors: string[] = [];
  const confirmItems: LegacyDecisionItem[] = [];
  const blockedItems: LegacyDecisionItem[] = [];

  for (const entry of loaded) {
    if (entry.err) {
      const pseudo = parsePseudoDocLoadError(entry.err);
      if (pseudo) {
        blockedItems.push({
          tier: "pseudo_doc_blocked",
          name: pseudo.name,
          ext: "doc",
          targetExt: "docx",
          sourcePath: pseudo.sourcePath,
          pseudoKind: pseudo.pseudoKind,
          pseudoLabel: pseudo.pseudoLabel,
          preservedSummary: "另存为 .docx 后可 100% 保留原有表格与排版",
          changedSummary: "当前格式无法直接读取，需先另存为 .docx",
          appLabel: "WPS / Word",
          rowSubtitle: `实际为系统导出的${pseudo.pseudoLabel}，需先另存为 .docx`,
        });
      } else {
        otherErrors.push(entry.err);
      }
      continue;
    }

    const file = entry.ok;
    if (!file) continue;

    if (!isLegacyOfficeExt(file.ext)) {
      immediateFiles.push(file);
      continue;
    }

    const fidelity = resolveDocFormatFidelity({
      ext: file.ext,
      sourcePath: file.path,
      formatFidelity: file.formatFidelity ?? undefined,
      warning: file.warning ?? undefined,
      conversionDiag: file.conversionDiag ?? undefined,
    });

    const isLossless = fidelity === "converted_full" || fidelity === "exact_xml";

    if (mode === "never") {
      immediateFiles.push(file);
      continue;
    }

    if (isLossless && mode === "ask_on_degraded") {
      immediateFiles.push(file);
      continue;
    }

    const desc = describeLegacyFidelityPlain(file.ext, fidelity);
    confirmItems.push({
      tier: isLossless ? "lossless" : "degraded",
      name: file.name,
      ext: file.ext,
      targetExt: exportExt(file.ext),
      sourcePath: file.path,
      fidelity,
      loadedFile: file,
      preservedSummary: desc.preserved,
      changedSummary: desc.changed,
      appLabel: officeAppLabelForExt(file.ext),
      rowSubtitle: desc.rowSubtitle,
    });
  }

  return {
    immediateFiles,
    otherErrors,
    confirmItems,
    blockedItems,
  };
}
