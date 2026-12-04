import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  BatchRedactionOutput,
  CATEGORY_CODE,
  CODE_TO_CATEGORY,
  DictGroup,
  DiscoveredTerm,
  DocRedactionResult,
  DocRestoreResult,
  EntityCategory,
  LoadedFile,
  MappingEntry,
  MatchSource,
  OfflineModelInfo,
  PlaceholderStyle,
  RedactedSegment,
  RestoreSegment,
  RuleConfig,
} from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function bracketsForStyle(style: PlaceholderStyle): [string, string] {
  return style === "lenticular" ? ["【", "】"] : ["〔", "〕"];
}

export function parseDictDsl(raw: string, autoTerms: Set<string>): DictGroup[] {
  const groups: DictGroup[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const arrowIdx = trimmed.indexOf("=>");
    const left = arrowIdx >= 0 ? trimmed.slice(0, arrowIdx).trim() : trimmed;
    const right = arrowIdx >= 0 ? trimmed.slice(arrowIdx + 2).trim() : "词";
    const category: EntityCategory = CODE_TO_CATEGORY[right] ?? "term";
    const parts = left
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      groups.push({
        primary: parts[0],
        aliases: parts.slice(1),
        category,
        autoAdded: autoTerms.has(parts[0]),
      });
    }
  }
  return groups;
}

export function serializeDictDsl(groups: DictGroup[]): string {
  return groups
    .map((g) => `${[g.primary, ...g.aliases].join(" | ")} => ${CATEGORY_CODE[g.category]}`)
    .join("\n");
}

function browserFallbackRedactBatch(
  docs: Array<{ id: string; name: string; content: string }>,
  whitelist: string[],
  dictRaw: string,
  autoDictTerms: string[],
  rules: RuleConfig,
  offlineModelEnabled: boolean
): BatchRedactionOutput {
  const wl = new Set(whitelist.map((s) => s.trim()).filter(Boolean));
  const groups = parseDictDsl(dictRaw, new Set(autoDictTerms));
  const dictEntries: Array<{ term: string; category: EntityCategory }> = [];
  const dictTermSet = new Set<string>();
  for (const g of groups) {
    for (const term of [g.primary, ...g.aliases]) {
      if (term && !wl.has(term) && !dictTermSet.has(term)) {
        dictTermSet.add(term);
        dictEntries.push({ term, category: g.category });
      }
    }
  }
  dictEntries.sort((a, b) => b.term.length - a.term.length);

  const [lb, rb] = bracketsForStyle(rules.placeholderStyle);
  const sharedCounters = new Map<EntityCategory, number>();
  const sharedOrigMap = new Map<string, MappingEntry>();
  const sharedOrdered: MappingEntry[] = [];
  const globalDiscovered: DiscoveredTerm[] = [];
  const globalDiscoveredSet = new Set<string>();

  const allocate = (
    text: string,
    category: EntityCategory,
    source: MatchSource,
    counters: Map<EntityCategory, number>,
    origMap: Map<string, MappingEntry>,
    ordered: MappingEntry[]
  ): MappingEntry => {
    const existing = origMap.get(text);
    if (existing) return existing;
    const next = (counters.get(category) ?? 0) + 1;
    counters.set(category, next);
    const token = `${lb}${CATEGORY_CODE[category]}${String(next).padStart(2, "0")}${rb}`;
    const entry: MappingEntry = { token, orig: text, category, source };
    origMap.set(text, entry);
    ordered.push(entry);
    return entry;
  };

  const results: DocRedactionResult[] = docs.map((doc) => {
    type Cand = { start: number; end: number; text: string; category: EntityCategory; source: MatchSource };
    const cands: Cand[] = [];

    if (rules.orgPerson) {
      for (const { term, category } of dictEntries) {
        let pos = 0;
        while ((pos = doc.content.indexOf(term, pos)) !== -1) {
          cands.push({ start: pos, end: pos + term.length, text: term, category, source: "dict" });
          pos += term.length;
        }
      }
      if (offlineModelEnabled) {
        const reLabel =
          /(?:联系人|负责人|经办人|签发人|审核人|汇报人|对接人|姓名)[：:]\s*([王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤][\u4e00-\u9fa5]{1,2})/g;
        const reTitle =
          /([王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤][\u4e00-\u9fa5]{0,2}(?:经理|主任|部长|处长|局长|科长|院长|书记|总工|总监))/g;
        for (const re of [reLabel, reTitle]) {
          let m: RegExpExecArray | null;
          while ((m = re.exec(doc.content)) !== null) {
            const val = m[1];
            if (!wl.has(val)) {
              const start = m.index + m[0].indexOf(val);
              cands.push({ start, end: start + val.length, text: val, category: "person", source: "model" });
            }
          }
        }
      }
    }

    const addRegex = (re: RegExp, category: EntityCategory, group = 0) => {
      let m: RegExpExecArray | null;
      while ((m = re.exec(doc.content)) !== null) {
        const val = m[group];
        if (!val || wl.has(val)) continue;
        const start = group === 0 ? m.index : m.index + m[0].indexOf(val);
        cands.push({ start, end: start + val.length, text: val, category, source: "regex" });
      }
    };

    if (rules.contact) {
      addRegex(/(?:^|[^0-9])(1[3-9]\d{9})(?=[^0-9]|$)/g, "phone", 1);
      addRegex(/(?:^|[^0-9A-Za-z])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?=[^0-9A-Za-z]|$)/g, "id_card", 1);
      addRegex(/(?:^|[^0-9])(\d{16,19})(?=[^0-9]|$)/g, "bank_card", 1);
      addRegex(/(?:^|[^0-9A-Z])([0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10})(?=[^0-9A-Z]|$)/g, "credit_code", 1);
      addRegex(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "email", 0);
    }
    if (rules.amount) {
      addRegex(/(\d+(?:,\d{3})*(?:\.\d+)?)(?=\s*(?:万元|亿元|元))/g, "amount", 1);
      addRegex(/[\u4e00-\u9fa5]{2,8}发〔\d{4}〕\d+号/g, "doc_no", 0);
    }
    if (rules.tech) {
      addRegex(/(?:^|[^0-9A-Za-z_-])(sk-[a-zA-Z0-9_-]{12,}|AKIA[0-9A-Z]{16}|ghp_[a-zA-Z0-9]{20,})(?=[^0-9A-Za-z_-]|$)/g, "secret", 1);
      addRegex(/(?:^|[^0-9.])((?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3})(?=[^0-9.]|$)/g, "ip", 1);
      addRegex(/(?:^|[^0-9A-Za-z.-])([a-zA-Z0-9-]+\.[a-zA-Z0-9-]+\.(?:corp|local|internal))(?=[^0-9A-Za-z.-]|$)/g, "domain", 1);
    }

    const prio: Record<MatchSource, number> = { dict: 3, regex: 2, model: 1 };
    cands.sort(
      (a, b) => prio[b.source] - prio[a.source] || b.text.length - a.text.length || a.start - b.start
    );
    const accepted: Cand[] = [];
    for (const c of cands) {
      if (!accepted.some((s) => !(c.end <= s.start || c.start >= s.end))) {
        accepted.push(c);
      }
    }
    accepted.sort((a, b) => a.start - b.start);

    const localCounters = new Map<EntityCategory, number>();
    const localOrigMap = new Map<string, MappingEntry>();
    const localOrdered: MappingEntry[] = [];
    const counters = rules.sharedMapping ? sharedCounters : localCounters;
    const origMap = rules.sharedMapping ? sharedOrigMap : localOrigMap;
    const ordered = rules.sharedMapping ? sharedOrdered : localOrdered;

    const segments: RedactedSegment[] = [];
    let redactedText = "";
    const docMappings: MappingEntry[] = [];
    const docTokenSet = new Set<string>();
    const docDiscovered: DiscoveredTerm[] = [];
    const docDiscoveredSet = new Set<string>();

    let cursor = 0;
    for (const span of accepted) {
      if (span.start > cursor) {
        const plain = doc.content.slice(cursor, span.start);
        redactedText += plain;
        segments.push({ kind: "plain", text: plain });
      }
      const entry = allocate(span.text, span.category, span.source, counters, origMap, ordered);
      redactedText += entry.token;
      segments.push({
        kind: "token",
        token: entry.token,
        orig: entry.orig,
        category: entry.category,
        source: entry.source,
      });
      if (!docTokenSet.has(entry.token)) {
        docTokenSet.add(entry.token);
        docMappings.push(entry);
      }
      if (span.source === "model" && !dictTermSet.has(span.text) && !wl.has(span.text)) {
        if (!docDiscoveredSet.has(span.text)) {
          docDiscoveredSet.add(span.text);
          docDiscovered.push({ text: span.text, category: span.category });
        }
        if (!globalDiscoveredSet.has(span.text)) {
          globalDiscoveredSet.add(span.text);
          globalDiscovered.push({ text: span.text, category: span.category });
        }
      }
      cursor = span.end;
    }
    if (cursor < doc.content.length) {
      const tail = doc.content.slice(cursor);
      redactedText += tail;
      segments.push({ kind: "plain", text: tail });
    }

    const secretHits = Array.from(
      new Set(doc.content.match(/(绝密|机密|秘密|内部资料|工作秘密)/g) ?? [])
    );

    return {
      docId: doc.id,
      redactedText,
      segments,
      mappings: docMappings,
      secretHits,
      discoveredTerms: docDiscovered,
    };
  });

  return {
    results,
    globalMappings: rules.sharedMapping
      ? sharedOrdered
      : results.flatMap((r) => r.mappings),
    discoveredTerms: globalDiscovered,
  };
}

function browserFallbackRestoreBatch(
  docs: Array<{ docId: string; aiText: string; mappings: MappingEntry[]; fuzzyConfirmed: boolean }>
): DocRestoreResult[] {
  const re = /([〔【\[\(（])\s*([\u4e00-\u9fa5]\s*\d{2,})\s*([〕】\]\)）])/g;
  return docs.map((d) => {
    const exactMap = new Map<string, MappingEntry>();
    const innerMap = new Map<string, MappingEntry>();
    for (const m of d.mappings) {
      exactMap.set(m.token, m);
      innerMap.set(m.token.replace(/[〔〕【】\[\]\(\)（）\s]/g, ""), m);
    }
    const segments: RestoreSegment[] = [];
    let restoredText = "";
    let exactCount = 0;
    let fuzzyCount = 0;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(d.aiText)) !== null) {
      if (match.index > cursor) {
        const plain = d.aiText.slice(cursor, match.index);
        restoredText += plain;
        segments.push({ kind: "plain", text: plain });
      }
      const raw = match[0];
      const normInner = match[2].replace(/\s+/g, "");
      const exact = exactMap.get(raw);
      if (exact) {
        exactCount++;
        restoredText += exact.orig;
        segments.push({ kind: "restored", token: exact.token, orig: exact.orig });
      } else {
        const fuzzy = innerMap.get(normInner);
        if (fuzzy) {
          if (d.fuzzyConfirmed) {
            exactCount++;
            restoredText += fuzzy.orig;
            segments.push({ kind: "restored", token: fuzzy.token, orig: fuzzy.orig });
          } else {
            fuzzyCount++;
            restoredText += raw;
            segments.push({ kind: "fuzzy", raw, expectedToken: fuzzy.token, orig: fuzzy.orig });
          }
        } else {
          restoredText += raw;
          segments.push({ kind: "plain", text: raw });
        }
      }
      cursor = match.index + raw.length;
    }
    if (cursor < d.aiText.length) {
      const tail = d.aiText.slice(cursor);
      restoredText += tail;
      segments.push({ kind: "plain", text: tail });
    }
    return { docId: d.docId, restoredText, segments, exactCount, fuzzyCount };
  });
}

export async function redactBatchApi(params: {
  docs: Array<{ id: string; name: string; content: string }>;
  whitelist: string[];
  dictRaw: string;
  autoDictTerms: string[];
  rules: RuleConfig;
  offlineModelEnabled: boolean;
}): Promise<BatchRedactionOutput> {
  if (isTauriRuntime()) {
    return invoke<BatchRedactionOutput>("cmd_redact_batch", { req: params });
  }
  return browserFallbackRedactBatch(
    params.docs,
    params.whitelist,
    params.dictRaw,
    params.autoDictTerms,
    params.rules,
    params.offlineModelEnabled
  );
}

export async function restoreBatchApi(
  docs: Array<{ docId: string; aiText: string; mappings: MappingEntry[]; fuzzyConfirmed: boolean }>
): Promise<DocRestoreResult[]> {
  if (isTauriRuntime()) {
    return invoke<DocRestoreResult[]>("cmd_restore_batch", { docs });
  }
  return browserFallbackRestoreBatch(docs);
}

export async function pickAndLoadDocuments(): Promise<Array<{ ok?: LoadedFile; err?: string }>> {
  if (!isTauriRuntime()) {
    return [];
  }
  const selected = await open({
    multiple: true,
    filters: [
      {
        name: "办公文档",
        extensions: ["docx", "doc", "xlsx", "xls", "csv", "pdf", "md", "markdown", "txt"],
      },
    ],
  });
  if (!selected) return [];
  const paths = Array.isArray(selected) ? selected : [selected];
  const raw = await invoke<Array<{ Ok?: LoadedFile; Err?: string }>>("cmd_load_files", { paths });
  return raw.map((item) => ({ ok: item.Ok, err: item.Err }));
}

export async function exportRedactedApi(params: {
  items: Array<{ name: string; ext: string; sourcePath?: string; redactedText: string }>;
  mappings: MappingEntry[];
  autoOpenFolder: boolean;
}): Promise<{ outputDir: string; exportedPaths: string[] }> {
  if (isTauriRuntime()) {
    return invoke("cmd_export_redacted", { req: params });
  }
  return {
    outputDir: "~/Documents/悟鸣文档脱敏专家/导出",
    exportedPaths: params.items.map((i) => `${i.name.replace(/\.[^.]+$/, "")}_已脱敏.${i.ext}`),
  };
}

export async function exportRestoredApi(params: {
  items: Array<{
    docId: string;
    name: string;
    ext: string;
    sourcePath?: string;
    aiText: string;
    fuzzyConfirmed: boolean;
  }>;
  mappings: MappingEntry[];
  autoOpenFolder: boolean;
}): Promise<{ outputDir: string; exportedPaths: string[] }> {
  if (isTauriRuntime()) {
    return invoke("cmd_export_restored", { req: params });
  }
  return {
    outputDir: "~/Documents/悟鸣文档脱敏专家/导出",
    exportedPaths: params.items.map((i) => `${i.name.replace(/\.[^.]+$/, "")}_已还原.${i.ext}`),
  };
}

export async function exportWmapApi(
  mappings: MappingEntry[],
  passphrase: string,
  autoOpenFolder: boolean
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_export_wmap", { mappings, passphrase, autoOpenFolder });
  }
  return `~/Documents/悟鸣文档脱敏专家/导出/批量任务_${mappings.length}条.wmap`;
}

export async function importWmapApi(passphrase: string): Promise<MappingEntry[] | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const selected = await open({
    multiple: false,
    filters: [{ name: "悟鸣还原钥匙", extensions: ["wmap"] }],
  });
  if (!selected || Array.isArray(selected)) return null;
  return invoke<MappingEntry[]>("cmd_import_wmap", { path: selected, passphrase });
}

export async function exportDepartmentTomlApi(params: {
  whitelist: string[];
  dictRaw: string;
  autoDictTerms: string[];
  filename?: string;
  autoOpenFolder: boolean;
}): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_export_department_toml", params);
  }
  return `~/Documents/悟鸣文档脱敏专家/导出/${params.filename ?? "处室共享词库.toml"}`;
}

export async function listModelsApi(): Promise<OfflineModelInfo[] | null> {
  if (isTauriRuntime()) {
    return invoke<OfflineModelInfo[]>("cmd_list_models");
  }
  return null;
}

export async function openModelsDirApi(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_open_models_dir");
  }
  return "~/.wredaction/models";
}

export async function importOfflineModelPackageApi(modelId: string): Promise<string | null> {
  if (!isTauriRuntime()) {
    return `~/.wredaction/models/${modelId}/model.onnx`;
  }
  const selected = await open({
    multiple: false,
    filters: [{ name: "离线模型包", extensions: ["onnx", "gguf", "zip", "bin"] }],
  });
  if (!selected || Array.isArray(selected)) return null;
  return invoke<string>("cmd_import_offline_model", { modelId, sourcePath: selected });
}
