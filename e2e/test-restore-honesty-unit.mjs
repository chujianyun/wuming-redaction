// 反馈 114/115/116：直接渲染真实组件，检查还原页颜色说明、导出/复制按钮与掩码说明。
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
test.after(() => vite.close());
const { RestoreView } = await vite.ssrLoadModule("/src/components/RestoreView.tsx");
const { restoreStatus } = await vite.ssrLoadModule("/src/utils/restoreStatus.ts");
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
      restoreDocs: docs, activeRestoreId: docs[active]?.id ?? null, restoreResultsMap: results,
      status: restoreStatus(docs, results, mappings), mappings, globalMappingCount: mappings.length, highlightRestored: highlight,
      onSelectRestoreDoc: noop, onAddRestoreFiles: noop, onAddRestoreFolder: noop, onDropRestoreLocalFiles: noop,
      onAddBlankRestoreDoc: noop, onRemoveRestoreDoc: noop, onUpdateAiText: noop, onConfirmCurrentFuzzy: noop,
      onConfirmAllFuzzy: noop, onResetDemoDocs: noop, onImportKey: noop, onExportKey: noop,
      onToggleHighlightRestored: noop, onCopyRestored: noop, onBatchRestoreExport: noop,
    })
  );
  const footer = html.slice(html.lastIndexOf('class="pane-footer"'));
  const button = (text) => html.match(new RegExp(`<button[^>]*>${text}`))[0];
  return {
    html,
    legend: [...footer.matchAll(/class="(tok-restored|tok-fuzzy|tok-unmatched)"[^>]*>([^<]*)/g)].map((m) => [m[1], m[2]]),
    exportOff: / disabled=""/.test(button("批量导出还原终稿")),
    copyOff: / disabled=""/.test(button("复制当前终稿")),
  };
}
const kinds = (r) => r.legend.map(([k]) => k);

test("116：正文没有的颜色，底部不出现", async () => {
  assert.deepEqual(kinds(await render([])), [], "无文件");
  assert.deepEqual(kinds(await render([FAKE], { mappings: [] })), [], "有文件无钥匙");
  assert.deepEqual(kinds(await render([FAKE])), [], "钥匙已载入但还原 0 处");
});

test("116：颜色说明写明数量，并与正文一致", async () => {
  assert.deepEqual((await render(["甲方：〔企01〕，联系人待定。"])).legend, [["tok-restored", "绿色：已还原 1 处"]], "部分还原");
  assert.deepEqual((await render(["甲方：〔企01〕，联系人：〔人01〕。"])).legend, [["tok-restored", "绿色：已还原 2 处"]], "全部还原");
  assert.deepEqual((await render(["甲方：[企01]，联系人：〔人01〕，另有〔企88〕。"])).legend, [
    ["tok-restored", "绿色：已还原 1 处"], ["tok-fuzzy", "黄色：疑似改写 1 处"], ["tok-unmatched", "红色：没有匹配 1 处"],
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

test("116：没有钥匙不能导出和复制，有钥匙可以", async () => {
  for (const text of [FAKE, "甲方：〔企01〕。"]) {
    const r = await render([text], { mappings: [] });
    assert.deepEqual([r.exportOff, r.copyOff], [true, true], text);
  }
  for (const text of [FAKE, "甲方：〔企01〕。"]) {
    const r = await render([text]);
    assert.deepEqual([r.exportOff, r.copyOff], [false, false], text);
  }
});
