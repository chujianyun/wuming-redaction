// 反馈 #123 & #124 前端单测：中栏还原着色分段、精简可点击图例、以及 RestoreView SSR 契约。
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
test.after(() => vite.close());

const { restoreSourceRuns, findRestoreSegmentOffsets } = await vite.ssrLoadModule("/src/utils/restoreMarks.ts");
const { restoreLegend, restoreStatus, restoreOutputAvailability } = await vite.ssrLoadModule("/src/utils/restoreStatus.ts");
const { RestoreView } = await vite.ssrLoadModule("/src/components/RestoreView.tsx");
const { restoreBatchApi } = await (async () => {
  globalThis.window ??= {};
  return vite.ssrLoadModule("/src/api.ts");
})();

test("restoreSourceRuns：精确/仿真/疑似/未匹配均映射到准确原段", () => {
  const aiText = "印发苍松省规定（示政发〔2020〕104号），经办[人 03]，关联〔企88〕。";
  const segments = [
    { kind: "plain", text: "印发" },
    { kind: "restored", token: "苍松省", orig: "青禾省", raw: "苍松省" },
    { kind: "plain", text: "规定（" },
    { kind: "restored", token: "示政发〔2020〕104号", orig: "青农信联〔2020〕61号", raw: "示政发〔2020〕104号" },
    { kind: "plain", text: "），经办" },
    { kind: "fuzzy", raw: "[人 03]", expectedToken: "〔人03〕", orig: "李成军", reason: "括号改写" },
    { kind: "plain", text: "，关联" },
    { kind: "unmatched", raw: "〔企88〕" },
    { kind: "plain", text: "。" },
  ];

  const runs = restoreSourceRuns(aiText, segments);
  assert.equal(runs.map((r) => r.text).join(""), aiText);
  const marked = runs.filter((r) => r.segIdx !== null).map((r) => [r.segIdx, r.text]);
  assert.deepEqual(marked, [
    [1, "苍松省"],
    [3, "示政发〔2020〕104号"],
    [5, "[人 03]"],
    [7, "〔企88〕"],
  ]);

  const offsets = findRestoreSegmentOffsets(aiText, segments);
  assert.equal(aiText.slice(offsets.get(3).start, offsets.get(3).end), "示政发〔2020〕104号");
  assert.equal(aiText.slice(offsets.get(5).start, offsets.get(5).end), "[人 03]");
  assert.equal(aiText.slice(offsets.get(7).start, offsets.get(7).end), "〔企88〕");
});

test("restoreSourceRuns：纯文本编辑防抖期间，修改区外的高亮保持稳定不漂移", () => {
  const segments = [
    { kind: "plain", text: "甲方：" },
    { kind: "restored", token: "〔企01〕", orig: "青禾公司", raw: "〔企01〕" },
    { kind: "plain", text: "，备注，联系人：" },
    { kind: "restored", token: "〔人01〕", orig: "周示例", raw: "〔人01〕" },
    { kind: "plain", text: "。" },
  ];
  // 用户在中间“备注”后插入了一段新字，后端新 segments 尚未返回
  const edited = "甲方：〔企01〕，备注新增内容，联系人：〔人01〕。";
  const runs = restoreSourceRuns(edited, segments);
  assert.equal(runs.map((r) => r.text).join(""), edited);
  const marked = runs.filter((r) => r.segIdx !== null).map((r) => [r.segIdx, r.text]);
  assert.deepEqual(marked, [
    [1, "〔企01〕"],
    [3, "〔人01〕"],
  ]);
});

test("restoreLegend：去除冗余颜色前缀并返回结构化计数，同时延续 #116 诚实原则", () => {
  const full = {
    docId: "d1",
    restoredText: "",
    segments: [],
    exactCount: 79,
    fuzzyCount: 16,
    unmatchedCount: 54,
  };
  assert.deepEqual(restoreLegend(full, true), [
    { kind: "restored", count: 79, text: "已还原 79" },
    { kind: "fuzzy", count: 16, text: "疑似 16" },
    { kind: "unmatched", count: 54, text: "未匹配 54" },
  ]);
  assert.deepEqual(restoreLegend(full, false), [
    { kind: "fuzzy", count: 16, text: "疑似 16" },
    { kind: "unmatched", count: 54, text: "未匹配 54" },
  ]);
  assert.deepEqual(restoreLegend(undefined, true), []);
});

test("RestoreView SSR：同时为只读 Office 和纯文本渲染中栏着色层、可点击芯片与未还原清单按钮", async () => {
  const mappings = [
    { token: "〔企01〕", orig: "青禾示例有限公司", category: "org", source: "dict" },
    { token: "〔人01〕", orig: "周示例", category: "person", source: "dict" },
    { token: "〔企09〕", orig: "星河审计事务所", category: "org", source: "dict" },
  ];
  const noop = () => {};

  const renderDoc = async (doc) => {
    const [res] = await restoreBatchApi([{ docId: doc.id, aiText: doc.aiText, mappings, fuzzyConfirmed: false }]);
    const results = { [doc.id]: res };
    return renderToStaticMarkup(
      React.createElement(RestoreView, {
        restoreDocs: [doc],
        activeRestoreId: doc.id,
        batch: {
          key: { label: "示例", mappings }, rows: results, mappings,
          status: restoreStatus([doc], results, mappings), files: [], options: [],
          ...restoreOutputAvailability([doc], doc.id, results, mappings, false),
        },
        highlightRestored: true,
        onSelectRestoreDoc: noop,
        onAddRestoreFiles: noop,
        onAddRestoreFolder: noop,
        onDropRestoreLocalFiles: noop,
        onAddBlankRestoreDoc: noop,
        onRemoveRestoreDoc: noop,
        onUpdateAiText: noop,
        onConfirmCurrentFuzzy: noop,
        onConfirmAllFuzzy: noop,
        onLoadDemo: noop,
        onImportKey: noop,
        onExportKey: noop,
        onToggleHighlightRestored: noop,
        onCopyRestored: noop,
        onBatchRestoreExport: noop,
      })
    );
  };

  // 只读 Office 文档含已还原/疑似/未匹配
  const officeHtml = await renderDoc({
    id: "d1",
    name: "底稿.docx",
    ext: "docx",
    sourcePath: "/tmp/demo.docx",
    aiText: "甲方：〔企01〕，经办：[人01]，另有〔企88〕。",
    fuzzyConfirmed: false,
  });
  assert.ok(officeHtml.includes('data-testid="restore-source-backdrop"'), "只读 Office 应渲染中栏着色层");
  assert.ok(officeHtml.includes("src-restore-restored"), "中栏应含已还原高亮");
  assert.ok(officeHtml.includes("src-restore-fuzzy"), "中栏应含疑似改写高亮");
  assert.ok(officeHtml.includes("src-restore-unmatched"), "中栏应含未匹配高亮");
  assert.ok(officeHtml.includes('data-testid="restore-unrestored-list-btn"'), "有未还原项时应显示清单按钮");
  assert.ok(!officeHtml.includes("绿色："), "底栏不应再含冗余颜色前缀");

  // 纯文本全部已还原但钥匙有 missing 项时，仍提供清单按钮以便查看 missing
  const missingHtml = await renderDoc({
    id: "d2",
    name: "纯文本.txt",
    ext: "txt",
    aiText: "甲方：〔企01〕，经办：〔人01〕。",
    fuzzyConfirmed: false,
  });
  assert.ok(missingHtml.includes('data-testid="restore-source-backdrop"'), "纯文本也应渲染中栏着色层");
  assert.ok(missingHtml.includes('data-testid="restore-unrestored-list-btn"'), "钥匙有未出现项时应显示清单按钮");
});
