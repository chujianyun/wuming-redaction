// 反馈 114/115/116：直接渲染真实组件，检查还原页颜色说明、导出/复制按钮与掩码说明。
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
test.after(() => vite.close());
const { RestoreView } = await vite.ssrLoadModule("/src/components/RestoreView.tsx");
const { restoreStatus, restoreOutputAvailability } = await vite.ssrLoadModule("/src/utils/restoreStatus.ts");
const { restoreBatchApi } = await (async () => {
  globalThis.window ??= {};
  return vite.ssrLoadModule("/src/api.ts");
})();

const KEY = [
  { token: "〔企01〕", orig: "青禾示例有限公司", category: "org", source: "dict" },
  { token: "〔人01〕", orig: "周示例", category: "person", source: "dict" },
];
const FAKE = "启明示例公司由林演示签署。";
const noop = () => {};

async function render(texts, { mappings = KEY, highlight = true, active = 0 } = {}) {
  const docs = texts.map((aiText, i) => ({ id: `d${i}`, name: `稿${i}.txt`, ext: "txt", aiText, fuzzyConfirmed: false }));
  const list = await restoreBatchApi(docs.map((d) => ({ docId: d.id, aiText: d.aiText, mappings, fuzzyConfirmed: false })));
  const results = Object.fromEntries(list.map((r) => [r.docId, r]));
  const html = renderToStaticMarkup(
    React.createElement(RestoreView, {
      restoreDocs: docs, activeRestoreId: docs[active]?.id ?? null, highlightRestored: highlight,
      batch: {
        key: mappings.length ? { label: "示例", mappings } : null, rows: results, mappings,
        status: restoreStatus(docs, results, mappings), files: [], options: [],
        ...restoreOutputAvailability(docs, docs[active]?.id, results, mappings, false),
      },
      onSelectRestoreDoc: noop, onAddRestoreFiles: noop, onAddRestoreFolder: noop, onDropRestoreLocalFiles: noop,
      onAddBlankRestoreDoc: noop, onRemoveRestoreDoc: noop, onUpdateAiText: noop, onConfirmCurrentFuzzy: noop,
      onConfirmAllFuzzy: noop, onLoadDemo: noop, onImportKey: noop, onExportKey: noop,
      onToggleHighlightRestored: noop, onCopyRestored: noop, onBatchRestoreExport: noop,
    })
  );
  const footerIdx = html.lastIndexOf('class="pane-footer"');
  const footer = footerIdx >= 0 ? html.slice(footerIdx) : "";
  const button = (pattern) => html.match(new RegExp(`<button[^>]*>${pattern}`))?.[0] ?? null;
  const exportBtn = button("(?:批量)?导出还原终稿");
  const copyBtn = button("复制当前终稿");
  return {
    html,
    legend: [...footer.matchAll(/class="[^"]*\b(tok-restored|tok-fuzzy|tok-unmatched)\b[^"]*"[^>]*>([^<]*)/g)].map((m) => [m[1], m[2]]),
    exportOff: exportBtn ? / disabled=""/.test(exportBtn) : true,
    copyOff: copyBtn ? / disabled=""/.test(copyBtn) : true,
  };
}
const kinds = (r) => r.legend.map(([k]) => k);

test("116：正文没有的颜色，底部不出现", async () => {
  assert.deepEqual(kinds(await render([])), [], "无文件");
  assert.deepEqual(kinds(await render([FAKE], { mappings: [] })), [], "有文件无钥匙");
  assert.deepEqual(kinds(await render([FAKE])), [], "钥匙已载入但还原 0 处");
});

test("116：颜色说明写明数量，并与正文一致", async () => {
  assert.deepEqual((await render(["甲方：〔企01〕，联系人待定。"])).legend, [["tok-restored", "已还原 1"]], "部分还原");
  assert.deepEqual((await render(["甲方：〔企01〕，联系人：〔人01〕。"])).legend, [["tok-restored", "已还原 2"]], "全部还原");
  assert.deepEqual((await render(["甲方：[企01]，联系人：〔人01〕，另有〔企88〕。"])).legend, [
    ["tok-restored", "已还原 1"], ["tok-fuzzy", "疑似 1"], ["tok-unmatched", "未匹配 1"],
  ], "有疑似改写和未匹配");
  assert.deepEqual(kinds(await render(["甲方：〔企01〕。"], { highlight: false })), [], "关掉高亮原词后正文没有绿色");
});

test("116：多份文件时只说明当前这份", async () => {
  assert.deepEqual(kinds(await render(["甲方：〔企01〕。", FAKE], { active: 1 })), []);
});

test("116：标题和空白页提示不误导", async () => {
  const { html } = await render([]);
  assert.ok(!html.includes("绿色为已回填原词"), "标题不能预先声称有绿色原词");
  assert.ok(!html.includes("请先在「批量脱敏」中处理文档"), "空白页提示不能和状态条矛盾");
});

test("116、129：无钥匙或未命中时不能导出和复制，有效命中可以", async () => {
  for (const text of [FAKE, "甲方：〔企01〕。"]) {
    const r = await render([text], { mappings: [] });
    assert.deepEqual([r.exportOff, r.copyOff], [true, true], text);
  }
  const wrong = await render([FAKE]);
  assert.deepEqual([wrong.exportOff, wrong.copyOff], [true, true]);
  const valid = await render(["甲方：〔企01〕。"]);
  assert.deepEqual([valid.exportOff, valid.copyOff], [false, false]);
  const mixed = await render(["甲方：〔企01〕。", FAKE]);
  assert.deepEqual([mixed.exportOff, mixed.copyOff], [true, false]);
});

test("131：疑似、未匹配与未出现项各算各的，别把待确认编号算入未出现", async () => {
  const mappings = [...KEY, { ...KEY[0], token:"〔企02〕", orig:"未出现示例" }];
  const docs = [{id:"1", name:"虚构.txt", aiText:"〔企01〕〔企01〕[人01]〔企99〕"}];
  const [r] = await restoreBatchApi([{docId:"1", aiText:docs[0].aiText,mappings,fuzzyConfirmed:false}]);
  const summary = restoreStatus(docs, {"1":r}, mappings);
  assert.deepEqual(summary.missing, ["未出现示例"]);
  assert.match(summary.text, /已还原 2 处.*2 处未还原.*1 项/);
  assert.equal(summary.tone, "warn");
});

test("131：空稿、部分无命中和异步缺结果都不能判整批成功", async () => {
  const docs = [{id:"a",name:"稿.txt",aiText:"〔企01〕〔人01〕"}, {id:"b",name:"另稿.txt",aiText:"文字被重写"}];
  const [a,b] = await restoreBatchApi(docs.map(d=>({docId:d.id,aiText:d.aiText,mappings:KEY,fuzzyConfirmed:false})));
  assert.equal(restoreStatus(docs,{a},KEY).kind, "pending");
  assert.equal(restoreStatus(docs,{a,b},KEY).tone,"warn");
  assert.equal(restoreStatus([docs[0],{...docs[1], aiText:" "}],{a},KEY).tone,"warn");
  assert.doesNotMatch(restoreStatus([docs[0]],{a},KEY).text,/没有发现遗漏|未还原 0/);
});

test("129：相同编号带不同后缀、不同原词视为冲突，完全相同可复用", async () => {
  const { conflictingMappings, sameMappings } = await vite.ssrLoadModule("/src/hooks/useRestoreBatch.ts");
  const alt = [{...KEY[0],token:"〔企01〕有限公司",orig:"另一家虚构有限公司"}];
  assert.equal(conflictingMappings(KEY,alt), true);
  assert.equal(sameMappings(KEY, structuredClone(KEY)),true);
  assert.equal(sameMappings(KEY, [KEY[0],alt[0]]),false);
});
