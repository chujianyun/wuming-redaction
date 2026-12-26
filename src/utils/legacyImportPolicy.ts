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
  appLabel: string;
  /** What happens to this file, short enough for one line. */
  note: string;
  /** The same as a full sentence, for the single-file dialog. */
  detail: string;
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

/** The only source for how we describe what a legacy file loses; keep it true to the converters. */
export function describeLegacyChange(
  ext: string,
  fidelity: FormatFidelity,
  converter?: string
): { note: string; detail: string } {
  const lower = ext.toLowerCase();
  if (fidelity === "converted_full" || fidelity === "exact_xml") {
    return { note: "排版基本保留", detail: "排版基本保留。" };
  }
  if (lower === "xls" || lower === "et") {
    return {
      note: "公式、合并单元格和样式会丢失",
      detail: "只保留文字和数字，公式、合并单元格和样式会丢失。",
    };
  }
  if (lower === "ppt" || lower === "dps") {
    return {
      note: "版式、背景和图片会丢失",
      detail: "只保留文字，版式、背景和图片会丢失。",
    };
  }
  if (fidelity === "structured_builtin") {
    return {
      note: "图片会丢失，排版可能有变化",
      detail: "图片会丢失，字体或复杂排版可能有变化，需要你稍作调整。",
    };
  }
  if (converter === "textutil") {
    return { note: "表格和图片会丢失", detail: "只保留文字，表格和图片会丢失。" };
  }
  return {
    note: "图片和复杂排版会丢失",
    detail: "只保留文字和简单表格，图片和复杂排版会丢失。",
  };
}

/**
 * Status-bar text shared by the redact and restore workspaces.
 * `imagesKept`: pictures survive the conversion, and text inside them is not redacted.
 */
export function legacyBarText(
  ext: string,
  fidelity: FormatFidelity,
  converter?: string,
  imagesKept = false
): string {
  const imageNote = imagesKept ? "图片里的文字不会脱敏；" : "";
  return `${imageNote}导出为 .${exportExt(ext)}，${describeLegacyChange(ext, fidelity, converter).note}`;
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
      ? "RTF 格式"
      : pseudoKind === "html"
      ? "网页格式"
      : "Word 2003 的旧格式";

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
          appLabel: "WPS / Word",
          note: pseudo.pseudoLabel,
          detail: `它其实是${pseudo.pseudoLabel}，软件读不了。`,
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

    confirmItems.push({
      tier: isLossless ? "lossless" : "degraded",
      name: file.name,
      ext: file.ext,
      targetExt: exportExt(file.ext),
      sourcePath: file.path,
      fidelity,
      loadedFile: file,
      appLabel: officeAppLabelForExt(file.ext),
      ...describeLegacyChange(file.ext, fidelity, file.conversionDiag?.converter),
    });
  }

  return {
    immediateFiles,
    otherErrors,
    confirmItems,
    blockedItems,
  };
}
