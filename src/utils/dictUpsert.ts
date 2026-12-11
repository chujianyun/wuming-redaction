export interface DictUpsertResult {
  nextDictRaw: string;
  action: "added" | "updated" | "unchanged";
}

export const PREVIEW_SELECTION_MAX_CHARS = 40;

export function validatePreviewSelectionText(rawText: string): string | null {
  if (!rawText || /[\r\n]/.test(rawText)) {
    return null;
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    return null;
  }
  const charLen = Array.from(trimmed).length;
  if (charLen < 1 || charLen > PREVIEW_SELECTION_MAX_CHARS) {
    return null;
  }
  return trimmed;
}

export function upsertDictRawTerm(
  dictRaw: string,
  rawTerm: string,
  catCode: string
): DictUpsertResult {
  const term = rawTerm.trim();
  if (!term) {
    return { nextDictRaw: dictRaw, action: "unchanged" };
  }

  const lines = dictRaw ? dictRaw.split(/\r?\n/) : [];
  const nextLines: string[] = [];
  let matchedSameCategory = false;
  let updatedExisting = false;
  let needsPrepend = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      nextLines.push(line);
      continue;
    }

    const arrowIdx = trimmed.indexOf("=>");
    const leftPart = arrowIdx >= 0 ? trimmed.slice(0, arrowIdx).trim() : trimmed;
    const rightPart = arrowIdx >= 0 ? trimmed.slice(arrowIdx + 2).trim() : "词";
    const aliases = leftPart
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);

    if (!aliases.includes(term)) {
      nextLines.push(line);
      continue;
    }

    if (aliases.length === 1) {
      if (rightPart === catCode) {
        if (!matchedSameCategory && !updatedExisting) {
          nextLines.push(line);
          matchedSameCategory = true;
        }
      } else {
        if (!updatedExisting && !matchedSameCategory) {
          nextLines.push(`${term} => ${catCode}`);
          updatedExisting = true;
        }
      }
    } else {
      if (rightPart === catCode && !updatedExisting && !matchedSameCategory) {
        nextLines.push(line);
        matchedSameCategory = true;
      } else {
        const remaining = aliases.filter((a) => a !== term);
        if (remaining.length > 0) {
          nextLines.push(`${remaining.join(" | ")} => ${rightPart}`);
        }
        if (!updatedExisting && !matchedSameCategory) {
          needsPrepend = true;
          updatedExisting = true;
        }
      }
    }
  }

  if (matchedSameCategory && !updatedExisting) {
    return { nextDictRaw: nextLines.join("\n"), action: "unchanged" };
  }

  if (needsPrepend) {
    const body = nextLines.join("\n").replace(/^\n+/, "");
    return {
      nextDictRaw: body ? `${term} => ${catCode}\n${body}` : `${term} => ${catCode}`,
      action: "updated",
    };
  }

  if (updatedExisting) {
    return { nextDictRaw: nextLines.join("\n"), action: "updated" };
  }

  const body = dictRaw.trim() ? dictRaw : "";
  return {
    nextDictRaw: body ? `${term} => ${catCode}\n${body}` : `${term} => ${catCode}`,
    action: "added",
  };
}
