export interface CustomReplaceGuardContext {
  /** Full text of active/batch documents, used to detect whether the replacement already exists in source text. */
  corpusText?: string;
  /** Map from allocated token -> original text (or set of used tokens for other entities). */
  usedTokensMap?: ReadonlyMap<string, string>;
}

export interface CustomReplaceValidation {
  ok: boolean;
  error?: string;
  warning?: string;
}

/**
 * Real-time collision & leak guard for user-specified custom replacement text (Feedback #101).
 * Blocks non-injective or leaking replacements; warns when the replacement text already appears in source text.
 */
export function validateCustomReplacement(
  rawOrig: string,
  rawReplacement: string,
  ctx: CustomReplaceGuardContext = {}
): CustomReplaceValidation {
  const orig = rawOrig.trim();
  const replacement = rawReplacement.trim();

  if (!replacement) {
    return { ok: false, error: "请输入替换内容" };
  }
  if (/[\r\n]/.test(replacement)) {
    return { ok: false, error: "替换内容不能包含换行" };
  }
  if (orig && replacement === orig) {
    return { ok: false, error: "不能与原文相同" };
  }
  if (orig && replacement.includes(orig)) {
    return { ok: false, error: "不能包含原文，以免导出残留" };
  }
  if (ctx.usedTokensMap) {
    const existingOrig = ctx.usedTokensMap.get(replacement);
    if (existingOrig && existingOrig !== orig) {
      return {
        ok: false,
        error: `已被「${existingOrig}」占用，请换一个词`,
      };
    }
  }
  if (ctx.corpusText && ctx.corpusText.includes(replacement)) {
    return {
      ok: true,
      warning: "原文已有该词，还原时会一并换回",
    };
  }
  return { ok: true };
}
