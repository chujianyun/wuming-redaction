// TDD E2E verification script for Plan B: Legacy Office Import Confirmation & Plain-Language Whitebox UX.
// Covers:
// 1. Single degraded .doc (structured_builtin): triggers LegacyImportSheet with plain-language copy
//    (zero tech jargon in title/lead/buttons), explicit "original untouched" guarantee, open-source-file
//    action (cmd_open_source_document), continue action -> 40px status bar + ConversionDiagPopover open/reveal buttons.
// 2. Mixed batch (3 modern .docx/.xlsx + 2 legacy .doc/.xls): 3 modern files enter queue immediately;
//    only 1 aggregated LegacyImportSheet opens for the 2 legacy files.
// 3. Lossless COM .doc (converted_full) under default `ask_on_degraded`: zero modal interruption,
//    green 40px bar confirming original file untouched and full formatting preserved.
// 4. OA pseudo .doc ([PSEUDO_DOC_HTML|...]): always opens Tier 3 LegacyImportSheet (even under `never` mode)
//    instead of vanishing 6s toast, with direct open-source-file & reveal-in-folder actions.
// 5. Remember-my-choice checkbox persists `legacyImportPromptMode: "never"`, skips subsequent Tier 2 modal,
//    and SettingsSheet ("脱敏与还原") allows switching back to `ask_on_degraded` to restore prompts.
// 6. RestoreView mounts ConversionDiagPopover for legacy docs and does not falsely claim "原格式保真" on degraded docs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1493);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const vite = spawn(path.resolve("node_modules/.bin/vite"), [
  "--host",
  "127.0.0.1",
  "--port",
  String(PORT),
  "--strictPort",
]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const errors = [];

const DOC_LEGACY_FKP = {
  name: "审计整改情况说明_2025.doc",
  ext: "doc",
  path: "C:\\Users\\审计组\\Desktop\\审计整改情况说明_2025.doc",
  content: "审计工作底稿\n单位：杭州星河建设集团有限公司\n经办人：张明远，金额 4850.5万元。",
  warning:
    ".doc 将通过内置 MS-DOC 结构引擎导出为 .docx（保留合并表格、对齐与页眉页脚）；如需 100% 保留内嵌图片请先另存为 .docx。",
  formatFidelity: "structured_builtin",
  conversionDiag: {
    sourceExt: "doc",
    targetExt: "docx",
    converter: "builtin_fkp",
    fidelityTier: "structured_builtin",
    attempts: [
      { engine: "libreoffice", status: "skipped", code: "NOT_INSTALLED" },
      { engine: "ms_office_com", arch: "x64", status: "skipped", code: "COM_NOT_REGISTERED" },
      { engine: "wps_com", arch: "x86_wow64", status: "failed", code: "COM_NOT_REGISTERED" },
      { engine: "builtin_fkp", status: "ok" },
    ],
    tableCount: 3,
    hasMergedCells: true,
  },
};

const XLS_LEGACY_FALLBACK = {
  name: "往来款明细台账_2025.xls",
  ext: "xls",
  path: "C:\\Users\\审计组\\Desktop\\往来款明细台账_2025.xls",
  content: "客户单位\t联系人\t金额\n杭州星河建设集团有限公司\t张明远\t3200万元",
  warning: ".xls 将导出为 .xlsx，只保留内容，不含公式和样式；需要完整排版请先另存为 .xlsx。",
  formatFidelity: "degraded_table_only",
  conversionDiag: {
    sourceExt: "xls",
    targetExt: "xlsx",
    converter: "builtin_fallback",
    fidelityTier: "fallback_builtin",
    attempts: [
      { engine: "libreoffice", status: "skipped", code: "NOT_INSTALLED" },
      { engine: "ms_office_com", arch: "x64", status: "skipped", code: "COM_NOT_REGISTERED" },
      { engine: "builtin_fallback", status: "ok" },
    ],
    tableCount: 1,
    hasMergedCells: false,
  },
};

const DOC_COM_FULL = {
  name: "年度内控评价底稿_2025.doc",
  ext: "doc",
  path: "C:\\Users\\审计组\\Desktop\\年度内控评价底稿_2025.doc",
  content: "年度内部控制评价底稿\n单位：杭州星河建设集团有限公司\n负责人：陈静秋。",
  warning: ".doc 已通过本机 Word 转换，脱敏后将导出为 .docx（完整保留表格与样式）。",
  formatFidelity: "converted_full",
  conversionDiag: {
    sourceExt: "doc",
    targetExt: "docx",
    converter: "ms_office_com",
    fidelityTier: "native_com",
    attempts: [
      { engine: "libreoffice", status: "skipped", code: "NOT_INSTALLED" },
      { engine: "ms_office_com", arch: "x64", status: "ok" },
    ],
    tableCount: 2,
    hasMergedCells: true,
  },
};

const MODERN_DOCS = [
  {
    name: "专项审计报告初稿_v2.docx",
    ext: "docx",
    path: "C:\\Users\\审计组\\Desktop\\专项审计报告初稿_v2.docx",
    content: "专项审计报告初稿\n委托单位：杭州星河建设集团有限公司。",
    warning: null,
    formatFidelity: "exact_xml",
    conversionDiag: null,
  },
  {
    name: "抽样凭证汇总表.xlsx",
    ext: "xlsx",
    path: "C:\\Users\\审计组\\Desktop\\抽样凭证汇总表.xlsx",
    content: "凭证号\t金额\nPZ-001\t100万元",
    warning: null,
    formatFidelity: "exact_xml",
    conversionDiag: null,
  },
  {
    name: "管理层访谈纪要.docx",
    ext: "docx",
    path: "C:\\Users\\审计组\\Desktop\\管理层访谈纪要.docx",
    content: "访谈对象：陈静秋。",
    warning: null,
    formatFidelity: "exact_xml",
    conversionDiag: null,
  },
];

const PSEUDO_DOC_PATH = "C:\\Users\\审计组\\Desktop\\OA导出的立项审批单.doc";
const PSEUDO_DOC_ERR = `[PSEUDO_DOC_HTML|${PSEUDO_DOC_PATH}] OA导出的立项审批单.doc：该 .doc 文件实际为网页（HTML / MHTML）导出格式，当前未检测到可用的 Word / WPS 转换接口；请先在 WPS / Word 中打开并「另存为 .docx」后导入。`;

const FORBIDDEN_JARGON = ["COM", "FKP", "OOXML", "内置结构重建", "降级", "兼容模式", "版式差异"];

try {
  const context = await browser.newContext({
    viewport: { width: 1283, height: 809 },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.addInitScript(
    ([docFkp, xlsFallback, docCom, modernDocs, pseudoErr]) => {
      localStorage.setItem(
        "wuming_redaction_settings_v1",
        JSON.stringify({
          version: 1,
          acceptedDisclaimerVersion: 1,
          showDisclaimerOnStartup: false,
          onboardingCompleted: true,
        })
      );
      const callbacks = new Map();
      let cid = 0;
      window.__mockScenario = "single_fkp";
      window.__openedSourcePaths = [];
      window.__revealedPaths = [];
      window.__savedSettings = [];
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      window.__TAURI_INTERNALS__ = {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { label: "main", windowLabel: "main" },
        },
        transformCallback(cb) {
          callbacks.set(++cid, cb);
          return cid;
        },
        unregisterCallback(i) {
          callbacks.delete(i);
        },
        convertFileSrc: (p) => p,
        async invoke(cmd, args) {
          if (cmd === "plugin:event|listen") return cid;
          if (cmd === "plugin:event|unlisten") return null;
          if (cmd === "plugin:window|is_maximized") return false;
          if (cmd === "plugin:dialog|open") {
            if (window.__mockScenario === "batch_mixed") {
              return [...modernDocs.map((d) => d.path), docFkp.path, xlsFallback.path];
            }
            if (window.__mockScenario === "com_full") return [docCom.path];
            if (window.__mockScenario === "pseudo_doc") return ["C:\\Users\\审计组\\Desktop\\OA导出的立项审批单.doc"];
            return [docFkp.path];
          }
          if (cmd === "cmd_load_files") {
            if (window.__mockScenario === "batch_mixed") {
              return [
                ...modernDocs.map((d) => ({ Ok: d })),
                { Ok: docFkp },
                { Ok: xlsFallback },
              ];
            }
            if (window.__mockScenario === "com_full") return [{ Ok: docCom }];
            if (window.__mockScenario === "pseudo_doc") return [{ Err: pseudoErr }];
            return [{ Ok: docFkp }];
          }
          if (cmd === "cmd_open_source_document") {
            window.__openedSourcePaths.push(args.path);
            return null;
          }
          if (cmd === "cmd_reveal_path") {
            window.__revealedPaths.push(args.path);
            return null;
          }
          if (cmd === "cmd_get_settings" || cmd === "cmd_load_settings") {
            return {
              version: 1,
              acceptedDisclaimerVersion: 1,
              showDisclaimerOnStartup: false,
              onboardingCompleted: true,
              strictOfflineMode: false,
              legacyImportPromptMode: "ask_on_degraded",
            };
          }
          if (cmd === "cmd_save_settings") {
            window.__savedSettings.push(args.settings);
            return null;
          }
          if (cmd === "cmd_take_opened_files") return [];
          if (cmd === "cmd_find_wmaps_in_dirs") return [];
          if (cmd === "cmd_save_profiles") return null;
          throw new Error(`mock: ${cmd}`);
        },
      };
    },
    [DOC_LEGACY_FKP, XLS_LEGACY_FALLBACK, DOC_COM_FULL, MODERN_DOCS, PSEUDO_DOC_ERR]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.waitForTimeout(200);
  if (await page.getByTestId("disclaimer-accept-checkbox").isVisible().catch(() => false)) {
    await page.getByTestId("disclaimer-accept-checkbox").click();
    await page.getByTestId("disclaimer-accept-btn").click();
    await page.waitForTimeout(150);
  }
  if (await page.getByTestId("onboarding-tour").isVisible().catch(() => false)) {
    await page.getByTestId("onboarding-tour").getByRole("button", { name: /跳过|关闭/ }).first().click();
    await page.waitForTimeout(150);
  }

  // --- Scene 1: Single degraded .doc triggers LegacyImportSheet with plain-language copy ---
  await page.getByTestId("redact-add-files-btn").click();
  const sheet = page.getByTestId("legacy-import-sheet");
  await sheet.waitFor({ state: "visible", timeout: 4000 });
  const sheetText = await sheet.innerText();
  assert.ok(sheetText.includes("排版走样"), `Expected plain-language title in sheet: ${sheetText}`);
  assert.ok(sheetText.includes("绝不会改动") || sheetText.includes("不会改动"), `Expected original-file safety promise: ${sheetText}`);
  for (const jargon of FORBIDDEN_JARGON) {
    assert.ok(!sheetText.includes(jargon), `Sheet must NOT contain technical jargon "${jargon}": ${sheetText}`);
  }

  // Open original button invokes cmd_open_source_document
  await page.getByTestId("legacy-open-source-btn").click();
  await page.waitForTimeout(150);
  const openedAfterClick = await page.evaluate(() => window.__openedSourcePaths);
  assert.deepEqual(openedAfterClick, [DOC_LEGACY_FKP.path]);

  // Re-trigger and click "没关系，直接继续脱敏"
  await page.getByTestId("redact-add-files-btn").click();
  await sheet.waitFor({ state: "visible", timeout: 4000 });
  await page.getByTestId("legacy-continue-btn").click();
  await page.waitForTimeout(200);
  assert.equal(await sheet.count(), 0, "Sheet must close after clicking continue");

  // 40px status bar + ConversionDiagPopover open/reveal buttons
  const barBox = await page.getByTestId("office-readonly-bar").boundingBox();
  assert.ok(barBox && barBox.height <= 46, `office-readonly-bar too tall: ${JSON.stringify(barBox)}`);
  await page.getByTestId("conversion-diag-toggle-btn").click();
  const pop = page.getByTestId("conversion-diag-popover");
  await pop.waitFor({ state: "visible", timeout: 3000 });
  await page.getByTestId("conversion-diag-open-source-btn").click();
  await page.getByTestId("conversion-diag-reveal-source-btn").click();
  const diagCalls = await page.evaluate(() => ({
    opened: window.__openedSourcePaths.length,
    revealed: window.__revealedPaths.length,
  }));
  assert.equal(diagCalls.opened, 2, "Popover open-source button must invoke cmd_open_source_document");
  assert.equal(diagCalls.revealed, 1, "Popover reveal-source button must invoke cmd_reveal_path");
  await page.keyboard.press("Escape");

  // --- Scene 2: Mixed batch (3 modern + 2 legacy) ---
  await page.getByTestId("queue-clear-btn").click();
  await page.waitForTimeout(150);
  await page.evaluate(() => { window.__mockScenario = "batch_mixed"; });
  await page.getByTestId("redact-add-files-btn").click();
  await sheet.waitFor({ state: "visible", timeout: 4000 });
  // 3 modern files must ALREADY be in the queue before confirming the 2 legacy files
  const queueBeforeBatchConfirm = await page.locator(".queue-item").count();
  assert.equal(queueBeforeBatchConfirm, 3, `Expected 3 modern files immediately in queue, got ${queueBeforeBatchConfirm}`);
  const legacyRowsCount = await page.locator('[data-testid^="legacy-item-row-"]').count();
  assert.equal(legacyRowsCount, 2, `Expected 2 legacy items aggregated in 1 sheet, got ${legacyRowsCount}`);
  await page.getByTestId("legacy-continue-btn").click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator(".queue-item").count(), 5, "All 5 files must be in queue after batch confirmation");

  // --- Scene 3: COM full fidelity (.doc) enters directly with ZERO modal ---
  await page.evaluate(() => { window.__mockScenario = "com_full"; });
  await page.getByTestId("redact-add-files-btn").click();
  await page.waitForTimeout(250);
  assert.equal(await sheet.count(), 0, "Lossless COM doc must NOT open confirmation modal under ask_on_degraded");
  const comBarText = await page.getByTestId("office-readonly-bar").innerText();
  assert.ok(comBarText.includes("不改动") && comBarText.includes(".docx"), `COM bar must state original untouched & .docx output: ${comBarText}`);

  // --- Scene 4: Remember choice ("never") skips Tier 2, but Tier 3 pseudo .doc STILL opens sheet ---
  await page.evaluate(() => { window.__mockScenario = "single_fkp"; });
  await page.getByTestId("redact-add-files-btn").click();
  await sheet.waitFor({ state: "visible", timeout: 4000 });
  await page.getByTestId("legacy-remember-checkbox").click();
  await page.getByTestId("legacy-continue-btn").click();
  await page.waitForTimeout(200);
  const lastSaved = await page.evaluate(() => window.__savedSettings[window.__savedSettings.length - 1]);
  assert.equal(lastSaved?.legacyImportPromptMode, "never", "Remember checkbox must persist legacyImportPromptMode='never'");

  // Re-importing Tier 2 under `never` skips modal
  await page.getByTestId("redact-add-files-btn").click();
  await page.waitForTimeout(200);
  assert.equal(await sheet.count(), 0, "Tier 2 must NOT pop modal when legacyImportPromptMode='never'");

  // Importing Tier 3 pseudo .doc STILL opens LegacyImportSheet (never swallowed by 6s toast!)
  await page.evaluate(() => { window.__mockScenario = "pseudo_doc"; });
  await page.getByTestId("redact-add-files-btn").click();
  await sheet.waitFor({ state: "visible", timeout: 4000 });
  const pseudoText = await sheet.innerText();
  assert.ok(pseudoText.includes("另存") && pseudoText.includes(".docx"), `Tier 3 pseudo .doc sheet copy mismatch: ${pseudoText}`);
  await page.getByTestId("legacy-open-source-btn").click();
  await page.waitForTimeout(150);
  const openedList = await page.evaluate(() => window.__openedSourcePaths);
  assert.ok(openedList.includes(PSEUDO_DOC_PATH), "Tier 3 pseudo .doc sheet must open exact source path");
  await page.getByTestId("legacy-close-btn").click();

  // --- Scene 5: SettingsSheet restores prompt mode back to ask_on_degraded ---
  await page.getByTestId("settings-btn").click();
  await page.getByTestId("settings-nav-rules").click();
  const settingRow = page.getByTestId("legacy-import-prompt-setting");
  await settingRow.waitFor({ state: "visible", timeout: 3000 });
  await page.getByTestId("legacy-prompt-mode-ask_on_degraded").click();
  await page.waitForTimeout(150);
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await page.evaluate(() => { window.__mockScenario = "single_fkp"; });
  await page.getByTestId("redact-add-files-btn").click();
  await sheet.waitFor({ state: "visible", timeout: 4000 });
  await page.getByTestId("legacy-continue-btn").click();

  // --- Scene 6: RestoreView mounts ConversionDiagPopover & truthful summary ---
  await page.getByRole("button", { name: /批量还原/ }).click();
  await page.waitForTimeout(200);
  await page.evaluate(() => { window.__mockScenario = "single_fkp"; });
  await page.getByTestId("restore-import-files-btn").click();
  await sheet.waitFor({ state: "visible", timeout: 4000 });
  await page.getByTestId("legacy-continue-btn").click();
  await page.waitForTimeout(200);
  const restoreDiagBtn = page.getByTestId("restore-conversion-diag-toggle-btn");
  await restoreDiagBtn.waitFor({ state: "visible", timeout: 3000 });
  await restoreDiagBtn.click();
  await page.getByTestId("conversion-diag-popover").waitFor({ state: "visible", timeout: 3000 });
  await page.keyboard.press("Escape");
  const restoreSummaryText = await page.getByTestId("restore-format-summary").innerText();
  assert.ok(!restoreSummaryText.includes("按原 XML 保留表格与排版导出") || restoreSummaryText.includes("老版"), `RestoreView summary must honestly reflect legacy degraded docs: ${restoreSummaryText}`);

  assert.equal(errors.length, 0, `Unexpected page errors: ${errors.join(" | ")}`);
  console.log("PASS: Plan B legacy import confirmation & plain-language whitebox E2E succeeded.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
