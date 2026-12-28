export interface DictUpsertResult {
  nextDictRaw: string;
  action: "added" | "updated" | "unchanged";
}

export interface DictTermMatch {
  primary: string;
  aliases: string[];
  catCode: string;
  customReplacement?: string;
}

export function parseDictRightSide(rawRight: string): {
  catCode: string;
  customReplacement?: string;
} {
  const trimmed = rawRight.trim();
  const eqIdx = trimmed.indexOf("=");
  if (eqIdx > 0) {
    const code = trimmed.slice(0, eqIdx).trim() || "自";
    const rep = trimmed.slice(eqIdx + 1).trim();
    return rep ? { catCode: code, customReplacement: rep } : { catCode: code };
  }
  return { catCode: trimmed || "词" };
}

export function formatDictRightSide(catCode: string, customReplacement?: string): string {
  const rep = customReplacement?.trim();
  return rep ? `${catCode}=${rep}` : catCode;
}

export const PREVIEW_SELECTION_MAX_CHARS = 40;

export function parseAliasesInput(rawAliases: string, primary: string): string[] {
  const cleanPrimary = primary.trim();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of rawAliases.split(/[,，|、\r\n]+/)) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === cleanPrimary || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function findDictTermMatch(dictRaw: string, rawTerm: string): DictTermMatch | null {
  const term = rawTerm.trim();
  if (!term || !dictRaw) return null;
  for (const line of dictRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const arrowIdx = trimmed.indexOf("=>");
    const leftPart = arrowIdx >= 0 ? trimmed.slice(0, arrowIdx).trim() : trimmed;
    const rightPart = arrowIdx >= 0 ? trimmed.slice(arrowIdx + 2).trim() : "词";
    const parsedRight = parseDictRightSide(rightPart);
    const terms = leftPart
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
    if (terms.includes(term)) {
      return {
        primary: terms[0],
        aliases: terms.slice(1),
        catCode: parsedRight.catCode,
        ...(parsedRight.customReplacement ? { customReplacement: parsedRight.customReplacement } : {}),
      };
    }
  }
  return null;
}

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
  catCode: string,
  rawAliases: string[] = [],
  customReplacement?: string
): DictUpsertResult {
  const term = rawTerm.trim();
  if (!term) {
    return { nextDictRaw: dictRaw, action: "unchanged" };
  }

  const cleanAliases: string[] = [];
  const aliasSeen = new Set<string>([term]);
  for (const raw of rawAliases) {
    const a = raw.trim();
    if (!a || aliasSeen.has(a)) continue;
    aliasSeen.add(a);
    cleanAliases.push(a);
  }

  const cleanRep = customReplacement?.trim() || undefined;
  const targetRight = formatDictRightSide(catCode, cleanRep);
  const formatEntry = (terms: string[], right: string) => `${terms.join(" | ")} => ${right}`;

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
    const existingTerms = leftPart
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);

    if (!existingTerms.includes(term)) {
      nextLines.push(line);
      continue;
    }

    const extraAliases = cleanAliases.filter((a) => !existingTerms.includes(a));

    if (existingTerms.length === 1) {
      if (rightPart === targetRight && extraAliases.length === 0) {
        if (!matchedSameCategory && !updatedExisting) {
          nextLines.push(line);
          matchedSameCategory = true;
        }
      } else {
        if (!updatedExisting && !matchedSameCategory) {
          nextLines.push(formatEntry([term, ...extraAliases], targetRight));
          updatedExisting = true;
        }
      }
    } else if (existingTerms[0] === term) {
      if (rightPart === targetRight && extraAliases.length === 0) {
        if (!matchedSameCategory && !updatedExisting) {
          nextLines.push(line);
          matchedSameCategory = true;
        }
      } else {
        if (!updatedExisting && !matchedSameCategory) {
          nextLines.push(formatEntry([...existingTerms, ...extraAliases], targetRight));
          updatedExisting = true;
        }
      }
    } else {
      if (rightPart === targetRight && !updatedExisting && !matchedSameCategory) {
        if (extraAliases.length === 0) {
          nextLines.push(line);
          matchedSameCategory = true;
        } else {
          nextLines.push(formatEntry([...existingTerms, ...extraAliases], targetRight));
          updatedExisting = true;
        }
      } else {
        const remaining = existingTerms.filter((a) => a !== term);
        if (remaining.length > 0) {
          nextLines.push(formatEntry(remaining, rightPart));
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

  const newEntryLine = formatEntry([term, ...cleanAliases], targetRight);

  if (needsPrepend) {
    const body = nextLines.join("\n").replace(/^\n+/, "");
    return {
      nextDictRaw: body ? `${newEntryLine}\n${body}` : newEntryLine,
      action: "updated",
    };
  }

  if (updatedExisting) {
    return { nextDictRaw: nextLines.join("\n"), action: "updated" };
  }

  const body = dictRaw.trim() ? dictRaw : "";
  return {
    nextDictRaw: body ? `${newEntryLine}\n${body}` : newEntryLine,
    action: "added",
  };
}

export interface DictReplaceResult {
  nextDictRaw: string;
  changed: boolean;
}

export function replaceDictRawEntry(
  dictRaw: string,
  originalTerm: string,
  rawNextPrimary: string,
  nextCatCode: string,
  rawNextAliases: string[] = [],
  nextCustomReplacement?: string
): DictReplaceResult {
  const orig = originalTerm.trim();
  const nextPrimary = rawNextPrimary.trim();
  if (!orig || !nextPrimary) {
    return { nextDictRaw: dictRaw, changed: false };
  }

  const cleanAliases: string[] = [];
  const seen = new Set<string>([nextPrimary]);
  for (const raw of rawNextAliases) {
    const a = raw.trim();
    if (!a || seen.has(a)) continue;
    seen.add(a);
    cleanAliases.push(a);
  }
  const formatted = `${[nextPrimary, ...cleanAliases].join(" | ")} => ${formatDictRightSide(
    nextCatCode,
    nextCustomReplacement
  )}`;

  const lines = dictRaw ? dictRaw.split(/\r?\n/) : [];
  const nextLines: string[] = [];
  let replaced = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      nextLines.push(line);
      continue;
    }
    const arrowIdx = trimmed.indexOf("=>");
    const leftPart = arrowIdx >= 0 ? trimmed.slice(0, arrowIdx).trim() : trimmed;
    const existingTerms = leftPart
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);

    if (existingTerms.includes(orig)) {
      if (!replaced) {
        nextLines.push(formatted);
        replaced = true;
      }
      continue;
    }
    nextLines.push(line);
  }

  if (!replaced) {
    const upserted = upsertDictRawTerm(
      dictRaw,
      nextPrimary,
      nextCatCode,
      cleanAliases,
      nextCustomReplacement
    );
    return { nextDictRaw: upserted.nextDictRaw, changed: upserted.action !== "unchanged" };
  }

  const nextDictRaw = nextLines.join("\n");
  return { nextDictRaw, changed: nextDictRaw !== dictRaw };
}

export interface DictRemoveResult {
  nextDictRaw: string;
  removed: boolean;
  removedPrimary: string | null;
}

export function removeDictRawEntry(dictRaw: string, originalTerm: string): DictRemoveResult {
  const orig = originalTerm.trim();
  if (!orig || !dictRaw) {
    return { nextDictRaw: dictRaw, removed: false, removedPrimary: null };
  }

  const lines = dictRaw.split(/\r?\n/);
  const nextLines: string[] = [];
  let removed = false;
  let removedPrimary: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      nextLines.push(line);
      continue;
    }
    const arrowIdx = trimmed.indexOf("=>");
    const leftPart = arrowIdx >= 0 ? trimmed.slice(0, arrowIdx).trim() : trimmed;
    const existingTerms = leftPart
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);

    if (existingTerms.includes(orig)) {
      removed = true;
      if (!removedPrimary) {
        removedPrimary = existingTerms[0] ?? orig;
      }
      continue;
    }
    nextLines.push(line);
  }

  if (!removed) {
    return { nextDictRaw: dictRaw, removed: false, removedPrimary: null };
  }
  return {
    nextDictRaw: nextLines.join("\n"),
    removed: true,
    removedPrimary,
  };
}
