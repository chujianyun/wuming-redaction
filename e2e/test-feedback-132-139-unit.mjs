// 反馈 #132–#139 方案 B 行为与边界单元测试（TDD）
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
test.after(() => vite.close());

const { GUIDE_STEPS } = await vite.ssrLoadModule("/src/utils/onboardingGuide.ts");
const { restoreStatus, restoreOutputAvailability, canUseRedactionModeForRestore } =
  await vite.ssrLoadModule("/src/utils/restoreStatus.ts");
const { RestoreView } = await vite.ssrLoadModule("/src/components/RestoreView.tsx");
const Modals = await vite.ssrLoadModule("/src/components/Modals.tsx");
const { restoreBatchApi } = await (async () => {
  globalThis.window ??= {};
  return vite.ssrLoadModule("/src/api.ts");
})();

const noop = () => {};

async function renderRestore(docs, { mappings = [], active = 0, ambiguous = false } = {}) {
  const list = docs.length
    ? await restoreBatchApi(docs.map((d) => ({ docId: d.id, aiText: d.aiText, mappings, fuzzyConfirmed: d.fuzzyConfirmed ?? false })))
    : [];
  const results = Object.fromEntries(list.map((r) => [r.docId, r]));
  const blocked = ambiguous;
  const avail = restoreOutputAvailability(docs, docs[active]?.id ?? null, results, mappings, blocked);
  return renderToStaticMarkup(
    React.createElement(RestoreView, {
      restoreDocs: docs,
      activeRestoreId: docs[active]?.id ?? null,
      highlightRestored: true,
      batch: {
        key: mappings.length ? { label: "已载入钥匙", mappings } : null,
        rows: results,
        mappings,
        status: restoreStatus(docs, results, mappings),
        files: [],
        options: [],
        ambiguous,
        conflict: ambiguous,
        lost: false,
        changing: false,
        busy: false,
        blocked,
        error: "",
        choosing: false,
        target: null,
        saved: undefined,
        failed: false,
        ...avail,
        unlock: noop,
        cancel: noop,
        offer: noop,
        verify: async () => true,
        remember: async () => {},
        clear: noop,
        choose: noop,
        ignore: noop,
        accept: noop,
        retry: noop,
        useBatch: noop,
        current: () => true,
      },
      onSelectRestoreDoc: noop,
      onAddRestoreFiles: noop,
      onAddRestoreFolder: noop,
      onDropRestoreLocalFiles: noop,
      onAddBlankRestoreDoc: noop,
      onRemoveRestoreDoc: noop,
      onClearRestoreDocs: noop,
      onUpdateAiText: noop,
      onConfirmCurrentFuzzy: noop,
      onConfirmAllFuzzy: noop,
      onLoadDemo: noop,
      onImportKey: noop,
      onExportKey: noop,
      onToggleHighlightRestored: noop,
      onCopyRestored: noop,
      onSaveCurrentRestored: noop,
      onBatchRestoreExport: noop,
    })
  );
}

test("#132：第 3 步精准指向批量还原单按钮，1/2 步含空间指向且保留关键事实", () => {
  assert.equal(GUIDE_STEPS[2].target, '[data-tour="nav-restore"]');
  assert.match(GUIDE_STEPS[0].description, /左侧/);
  assert.match(GUIDE_STEPS[0].description, /离线/);
  assert.match(GUIDE_STEPS[1].description, /左侧导出/);
  assert.match(GUIDE_STEPS[1].description, /原文件不动/);
  assert.match(GUIDE_STEPS[1].description, /可能有漏/);
  assert.match(GUIDE_STEPS[1].description, /口令要记住/);
});

test("#134：批量还原空态页使用居中导入卡，且不提前出现「选择钥匙」按钮", async () => {
  const html = await renderRestore([]);
  assert.ok(html.includes("batch-shell-empty-merged"), "空态应合并中右两栏");
  assert.ok(html.includes('data-testid="restore-empty-workspace-box"'), "空态应显示居中引导导入卡片");
  assert.ok(!html.includes('data-testid="restore-import-key-btn"'), "空态不应显示顶栏「选择钥匙」按钮");
  assert.ok(html.includes('data-testid="restore-empty-add-files-btn"'), "空态卡应提供选择返回稿主按钮");
  assert.ok(html.includes('data-testid="restore-empty-paste-btn"'), "空态卡应提供粘贴文本入口");
});

test("#135：仿真模式钥匙全部命中时不再报黄色警报和「未还原处数未知」", async () => {
  const synthKey = [
    { token: "启明智联科技有限公司", orig: "青禾能源集团有限公司", category: "org", source: "dict" },
    { token: "林致远", orig: "周示例", category: "person", source: "dict" },
  ];
  const docs = [{ id: "s1", name: "报告.docx", ext: "docx", aiText: "启明智联科技有限公司由林致远负责，林致远已审定。" }];
  const [res] = await restoreBatchApi([{ docId: "s1", aiText: docs[0].aiText, mappings: synthKey, fuzzyConfirmed: false }]);
  const st = restoreStatus(docs, { s1: res }, synthKey);

  assert.equal(st.tone, "info", "全命中应为平和 info 提示而非 warn 黄警");
  assert.equal(st.badge, "已还原");
  assert.match(st.text, /已还原 3 处/);
  assert.match(st.text, /钥匙中全部 2 项均已命中/);
  assert.doesNotMatch(st.text, /未还原处数未知/);

  const html = await renderRestore(docs, { mappings: synthKey });
  assert.ok(!html.includes("未还原处数未知"), "全命中时右下统计也不应出现「未还原处数未知」");
  assert.ok(html.includes("钥匙 2/2 项全命中"), "右下统计应明确显示全命中覆盖率");
});

test("#135：仿真模式若有钥匙项未出现，应标黄并给出直达查看入口", async () => {
  const synthKey = [
    { token: "启明智联科技有限公司", orig: "青禾能源集团有限公司", category: "org", source: "dict" },
    { token: "林致远", orig: "周示例", category: "person", source: "dict" },
  ];
  const docs = [{ id: "s1", name: "报告.docx", ext: "docx", aiText: "启明智联科技有限公司已确认方案。" }];
  const [res] = await restoreBatchApi([{ docId: "s1", aiText: docs[0].aiText, mappings: synthKey, fuzzyConfirmed: false }]);
  const st = restoreStatus(docs, { s1: res }, synthKey);

  assert.equal(st.tone, "warn");
  assert.deepEqual(st.missing, ["周示例"]);
  assert.match(st.text, /另有 1 项未在稿件中出现/);

  const html = await renderRestore(docs, { mappings: synthKey });
  assert.ok(html.includes('data-testid="restore-view-missing-btn"'), "缺失项时顶栏应提供直达查看按钮");
});

test("#133：右栏提供「另存为…」、左栏单双份动态文案，且导出确认窗包含固定「立即保存」按钮", async () => {
  const key = [{ token: "〔企01〕", orig: "青禾公司", category: "org", source: "dict" }];
  const oneDoc = [{ id: "d1", name: "合同_已脱敏.docx", ext: "docx", aiText: "甲方〔企01〕。" }];
  const twoDocs = [
    ...oneDoc,
    { id: "d2", name: "附件_已脱敏.txt", ext: "txt", aiText: "单位〔企01〕。" },
  ];

  const oneHtml = await renderRestore(oneDoc, { mappings: key });
  assert.ok(oneHtml.includes('data-testid="restore-save-as-btn"'), "右栏底栏应提供「另存为…」保存按钮");
  assert.ok(oneHtml.includes(">导出还原终稿</button>"), "单份稿件左栏按钮应显示「导出还原终稿」");

  const twoHtml = await renderRestore(twoDocs, { mappings: key });
  assert.ok(twoHtml.includes(">批量导出还原终稿 (2 份)</button>"), "多份稿件左栏按钮应显示「批量导出还原终稿 (2 份)」");

  assert.equal(typeof Modals.RestoreExportSheet, "function", "应提供 RestoreExportSheet 还原导出确认窗");
  const sheetHtml = renderToStaticMarkup(
    React.createElement(Modals.RestoreExportSheet, {
      open: true,
      docs: oneDoc,
      resultsMap: { d1: { docId: "d1", restoredText: "甲方青禾公司。", segments: [], exactCount: 1, fuzzyCount: 0, unmatchedCount: 0, syntheticMode: false } },
      mappings: key,
      status: { kind: "done", tone: "ok", badge: "已还原", text: "已还原 1 处，未发现残留标记。", missing: [] },
      outputDir: "/tmp/demo/已还原",
      autoOpenFolder: true,
      exporting: false,
      exportCancelling: false,
      exportProgress: null,
      onPickOutputDir: noop,
      onSaveAsSingle: noop,
      onToggleAutoOpenFolder: noop,
      onCancelExport: noop,
      onClose: noop,
      onConfirmSave: noop,
    })
  );
  assert.ok(sheetHtml.includes('data-testid="restore-export-sheet"'));
  assert.ok(sheetHtml.includes('data-testid="restore-export-confirm-btn"'));
  assert.ok(sheetHtml.includes("立即保存"), "还原导出确认窗主按钮应明确为「立即保存」");
  assert.ok(sheetHtml.includes("更改位置"), "还原导出确认窗应支持更改保存位置");
});

test("#137：不可逆掩码模式严禁用于还原演示，真实一码多词冲突提供准确说明与清空脱困按钮", async () => {
  assert.equal(typeof canUseRedactionModeForRestore, "function");
  assert.equal(canUseRedactionModeForRestore("mask"), false);
  assert.equal(canUseRedactionModeForRestore("placeholder"), true);
  assert.equal(canUseRedactionModeForRestore("synthetic"), true);

  const dupKey = [
    { token: "****", orig: "4850.5", category: "amount", source: "regex" },
    { token: "****", orig: "3200", category: "amount", source: "regex" },
  ];
  const docs = [{ id: "m1", name: "台账.txt", ext: "txt", aiText: "金额 ****" }];
  const html = await renderRestore(docs, { mappings: dupKey, ambiguous: true });
  assert.ok(!html.includes("同一编号对应多个原词"), "不应将任意重复标记误称为「编号」");
  assert.ok(html.includes("重复标记对应多个原词"), "冲突文案应准确说明原因");
  assert.ok(html.includes('data-testid="restore-conflict-clear-btn"'), "冲突死胡同时应提供「清空队列」脱困按钮");
});

test("#136/#138：撤掉顶栏重复「剪贴板速脱」按钮与残缺小弹窗，统一收口至全功能主工作区", () => {
  assert.equal(Modals.QuickClipboardSheet, undefined, "应移除独立的 QuickClipboardSheet 阉割弹窗");
  const appSrc = fs.readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(appSrc, /data-testid="quick-clipboard-btn"/, "顶栏不应再有重复的剪贴板速脱按钮");
  assert.doesNotMatch(appSrc, /lastQuickMappings/, "不应再维护独立的 lastQuickMappings 映射分裂态");
  assert.doesNotMatch(appSrc, /if\s*\(next === "restore"\s*&&\s*!restore\.key\s*&&\s*restoreDocs\.length === 0/, "切换还原 tab 不应静默偷塞演示稿");
});
