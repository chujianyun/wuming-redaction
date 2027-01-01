import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  findMatchingWmapsApi, importWmapFromPathApi, matchMappingHistoryApi,
  placeholderIndexKey, restoreBatchApi, wmapRevisionApi,
} from "../api";
import type { DocRestoreResult, MappingEntry, RedactionMode, RestoreDoc, WmapCandidate } from "../types";
import { canUseRedactionModeForRestore, restoreOutputAvailability, restoreStatus } from "../utils/restoreStatus";

const EMPTY: MappingEntry[] = [];
const NO_RESULTS: Record<string, DocRestoreResult> = {};

type Location = { path: string; batchDir: string | null };
type Receipt = Location & { revision: string };
/** Where the key came from. Labels are display text only, so behavior must not depend on them. */
type KeyKind = "session" | "history" | "file";
type Key = { kind: KeyKind; mappings: MappingEntry[]; label: string; receipt?: Receipt };
type Sources = { batch: MappingEntry[] };
type Binding = Sources & { key: Key; directories: Set<string> };
type Job = { docs: RestoreDoc[]; key: Key | null };
type Result = { job: Job; rows: Record<string, DocRestoreResult>; failed?: boolean };

function mappingId(m: MappingEntry) {
  return placeholderIndexKey(m.token) ?? m.token;
}

export function conflictingMappings(first: MappingEntry[], second: MappingEntry[]) {
  if (!first.length || !second.length) return false;
  const values = new Map(first.map(m => [mappingId(m), m.orig]));
  return second.some(m => {
    const original = values.get(mappingId(m));
    return original !== undefined && original !== m.orig;
  });
}

export function sameMappings(a: MappingEntry[], b: MappingEntry[]) {
  return a === b || (a.length === b.length && a.every((m, i) =>
    m.token === b[i].token && m.orig === b[i].orig && m.category === b[i].category));
}

function directories(docs: RestoreDoc[]) {
  return new Set(docs.flatMap(d => d.sourcePath ? [d.sourcePath.replace(/[\\/][^\\/]+$/, "")] : []));
}

async function readKey({ path, batchDir }: Location, password: string): Promise<Key> {
  const revision = await wmapRevisionApi(path);
  const mappings = await importWmapFromPathApi(path, password);
  if (await wmapRevisionApi(path) !== revision) throw new Error("读取时钥匙已变化，请重试。");
  return { kind: "file", label: "已载入钥匙", mappings, receipt: { path, batchDir, revision } };
}

async function checkSaved(key: Key) {
  const r = key.receipt;
  if (!r) return true;
  try {
    return r.revision === await wmapRevisionApi(r.path);
  } catch {
    return false;
  }
}

async function calculate(docs: RestoreDoc[], mappings: MappingEntry[]) {
  const list = await restoreBatchApi(docs.map(d => ({
    docId: d.id, aiText: d.aiText, mappings, fuzzyConfirmed: d.fuzzyConfirmed,
  })));
  const rows = Object.fromEntries(list.map(r => [r.docId, r]));
  if (docs.some(d => !rows[d.id])) throw new Error("结果不完整");
  return rows;
}

export function useRestoreBatch(
  docs: RestoreDoc[], activeId: string | null, visible: boolean,
  batch: MappingEntry[], redactionMode: RedactionMode, setDocs: (docs: RestoreDoc[]) => void,
) {
  const [binding, setBinding] = useState<Binding | null>(null);
  const [batchSaved, setBatchSaved] = useState<Key | null>(null);
  const [invalid, setInvalid] = useState<Key | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [retry, setRetry] = useState(0);
  const [manual, setManual] = useState<WmapCandidate[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ignored, setIgnored] = useState<RestoreDoc | null>(null);
  const [found, setFound] = useState<{ doc: RestoreDoc; files: WmapCandidate[]; history?: Key }>();
  const active = docs.find(d => d.id === activeId);
  const key = binding?.key ?? null;
  const saved = key?.receipt;
  const mappings = key?.mappings ?? EMPTY;
  const sessionReversible = canUseRedactionModeForRestore(redactionMode) && !conflictingMappings(batch, batch);
  const sessionKey: Key | null = !sessionReversible || !batch.length ? null
    : batchSaved && sameMappings(batchSaved.mappings, batch)
      ? batchSaved : { kind: "session", mappings: batch, label: "本次脱敏" };
  const ambiguous = useMemo(() => conflictingMappings(mappings, mappings), [mappings]);
  const newDirectory = useMemo(() => !!binding && [...directories(docs)].some(dir =>
    !binding.directories.has(dir) && (!saved?.batchDir ||
      (dir !== saved.batchDir && !dir.startsWith(saved.batchDir + "/") && !dir.startsWith(saved.batchDir + "\\")))),
    [binding, docs, saved]);
  const conflict = useMemo(() => ambiguous || newDirectory || !!binding && (
    sessionReversible && batch !== binding.batch && conflictingMappings(mappings, batch)
  ), [ambiguous, newDirectory, sessionReversible, batch, binding, mappings]);
  const lost = !!key && invalid === key;
  const job = useMemo<Job>(() => ({ docs, key }), [docs, key, retry]);
  const prepared = useRef<(Job & { rows: Result["rows"] }) | null>(null);
  const current = useRef(job);
  current.current = job;
  const context = useMemo(() => ({ job, activeId, visible, batch, redactionMode, lost, conflict }),
    [job, activeId, visible, batch, redactionMode, lost, conflict]);
  const latestContext = useRef(context);
  latestContext.current = context;
  const operation = useRef(0);
  const session = useRef(0);
  const latest = useRef({ batch, redactionMode, docs });
  latest.current = { batch, redactionMode, docs };
  const changing = manual.length > 0 || choosing;
  const blocked = conflict || lost || changing || busy;
  const rows = result?.job === job && !conflict && !lost ? result.rows : NO_RESULTS;
  const failed = result?.job === job && result.failed;
  const status = useMemo(() => restoreStatus(docs, rows, mappings), [docs, rows, mappings]);

  useEffect(() => {
    if (!docs.length || conflict || lost) {
      setResult(null);
      return;
    }
    const checked = prepared.current;
    prepared.current = null;
    if (checked && checked.docs === docs && checked.key === key) {
      setResult({ job, rows: checked.rows });
      return;
    }
    let cancelled = false;
    void calculate(docs, mappings).then(next => {
      if (!cancelled && current.current === job) setResult({job, rows: next});
    }).catch(() => {
      if (!cancelled && current.current === job) setResult({job, rows: NO_RESULTS, failed:true});
    });
    return () => { cancelled = true; };
  }, [job, conflict, lost]);

  // An import and a later focus/output check must refer to the same file contents.
  const verify = useCallback(async () => {
    if (!key || latestContext.current !== context) return false;
    const valid = await checkSaved(key);
    if (latestContext.current !== context) return false;
    if (!valid) setInvalid(key);
    return valid;
  }, [key, context]);
  useEffect(() => {
    if (!visible || !key || !saved || lost) return;
    let cancelled = false;
    const check = () => {
      void checkSaved(key).then(valid => {
        if (!cancelled && !valid) setInvalid(key);
      });
    };
    check();
    window.addEventListener("focus", check);
    return () => { cancelled = true; window.removeEventListener("focus", check); };
  }, [visible, key, saved, lost]);

  useEffect(() => {
    if (!visible || !active?.aiText.trim() || (key && !choosing) || active === ignored) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const [files, history] = await Promise.all([
        findMatchingWmapsApi({ sourcePath: active.sourcePath, docName: active.name, aiText: active.aiText }).catch(() => []),
        matchMappingHistoryApi(active.aiText).catch(() => null),
      ]);
      if (!cancelled) setFound({doc: active, files, history: history?.mappings.length
        ? { kind: "history", mappings: history.mappings, label: "历史记录" } : undefined});
    }, 220);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [visible, active, key, choosing, ignored]);

  const discovered = active && found?.doc === active && ignored !== active ? found : undefined;
  const files = manual.length ? manual : discovered?.files ?? [];
  const history = discovered?.history;
  const options = [sessionKey, history].filter((item, i, all): item is Key =>
    !!item?.mappings.length && !all.slice(0, i).some(k => k && sameMappings(k.mappings, item.mappings))
    && !sameMappings(item.mappings, mappings));
  const target = manual.length === 1 ? manual[0] :
    !choosing && !key && files.length === 1 && files[0].isStrongMatch &&
    files[0].matchedTokens > 0 && !options.length ? files[0] : null;

  const cancel = useCallback(() => {
    operation.current++;
    setBusy(false);
    setManual([]);
    setChoosing(false);
    setError("");
  }, []);
  const bind = useCallback((next: Key | null, included = latest.current.docs) => {
    cancel();
    setInvalid(null);
    setFound(undefined);
    setIgnored(null);
    const { batch } = latest.current;
    setBinding(next?.mappings.length ? { key: next, batch, directories: directories(included) } : null);
  }, [cancel]);
  const offer = useCallback((items: WmapCandidate[]) => {
    cancel();
    setManual(items);
    setChoosing(items.length !== 1);
  }, [cancel]);
  const resetConfirmations = () => docs.some(d => d.fuzzyConfirmed)
    ? docs.map(d => ({ ...d, fuzzyConfirmed: false })) : docs;
  const unlock = async (password: string, local?: Key) => {
    const file = target;
    if (busy || (!file && !local)) return;
    const id = ++operation.current;
    setBusy(true);
    setError("");
    try {
      const next = local ?? await readKey(file!, password);
      if (operation.current !== id || latestContext.current !== context) return;

      if (lost && !sameMappings(next.mappings, mappings))
        throw new Error("这把钥匙与原对照表不同，请先保存原钥匙。");
      if (!next.mappings.length || conflictingMappings(next.mappings, next.mappings))
        throw new Error("钥匙为空或存在重复标记对应多个原词，请换钥匙。");
      const nextDocs = resetConfirmations();
      const checked = await calculate(nextDocs, next.mappings);
      const valid = await checkSaved(next);
      if (operation.current !== id || latestContext.current !== context) return;
      if (!valid && (!local || key)) throw new Error("钥匙文件已变化，请重新选择。");
      const requested = active?.aiText.trim() ? [active] : docs;
      if (requested.some(d => d.aiText.trim()) && !requested.some(d =>
        checked[d.id].exactCount || checked[d.id].fuzzyCount || next.mappings.some(m => d.name.includes(m.token))
      )) throw new Error("这把钥匙没有匹配到稿件，请换钥匙。");
      // Commit exactly the rows that passed preflight. A second restore can fail or race.
      prepared.current = { key: next, docs: nextDocs, rows: checked };
      setDocs(nextDocs);
      bind(next, nextDocs);
      if (!valid) setInvalid(next);
    } catch (e) {
      if (operation.current === id && latestContext.current === context)
        setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (operation.current === id) setBusy(false);
    }
  };

  const remember = async (entries: MappingEntry[], receipt: Location & { password: string }, batchExport: boolean) => {
    const stamp = session.current;
    const next = await readKey(receipt, receipt.password);
    if (!sameMappings(entries, next.mappings)) throw new Error("钥匙写入后未能核对，请重新保存。");
    if (session.current !== stamp) return;
    if (batchExport) setBatchSaved(next);
    setBinding(prev => prev && sameMappings(prev.key.mappings, entries) &&
      (!batchExport || !prev.key.receipt) ? {...prev, key:next} : prev);
  };
  const clear = () => {
    session.current++;
    prepared.current = null;
    bind(null);
    setBatchSaved(null);
    setResult(null);
  };
  const generation = operation.current;
  const { canCopy, canSaveCurrent, canExport, exportBlockedReason } =
    restoreOutputAvailability(docs, activeId, rows, mappings, blocked);
  return {
    key, mappings, rows, status, saved, lost, failed, conflict, ambiguous, newDirectory, blocked,
    canCopy, canSaveCurrent, canExport, exportBlockedReason,
    files, target, options, changing, busy, error, choosing, unlock, cancel, offer, verify, remember, clear,
    choose: () => { cancel(); setIgnored(null); setChoosing(true); },
    ignore: () => { cancel(); if (active) setIgnored(active); },
    accept: () => { setDocs(resetConfirmations()); bind(key); },
    retry: () => setRetry(n => n + 1),
    useBatch: useCallback((included: RestoreDoc[]) => {
      if (!canUseRedactionModeForRestore(latest.current.redactionMode) || conflictingMappings(batch, batch)) return;
      bind(batchSaved && sameMappings(batchSaved.mappings, batch)
        ? batchSaved : { kind: "session", mappings: batch, label: "本次脱敏" }, included);
    }, [batchSaved, batch, bind]),
    current: () => latestContext.current === context && operation.current === generation,
  };
}
export type RestoreBatch = ReturnType<typeof useRestoreBatch>;
