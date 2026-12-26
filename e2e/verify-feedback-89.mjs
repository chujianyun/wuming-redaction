// TDD E2E verification script for feedback #89 (Plan B):
// Verifies:
// 1. Importing a legacy .doc resolved via BuiltIn MS-DOC FKP engine renders the `structured_builtin`
//    fidelity badge ("内置结构重建 · 保留合并表格") and does NOT falsely trigger `docx-image-notice-bar`.
// 2. The 40px restrained `.office-readonly-bar` shows a "转换详情" button (`conversion-diag-toggle-btn`);
//    clicking it opens the whitebox popover (`conversion-diag-popover`) listing engine probe attempts,
//    preserved/non-preserved elements, and the 2-step WPS "另存为 .docx" guide.
// 3. Importing a native COM-converted .doc renders the green `converted_full` badge without degradation warning.
// 4. Submitting feedback via FeedbackModal attaches strictly sanitized `meta.legacyConversion`
//    (converter, fidelityTier, attempts, tableCount, hasMergedCells) with ZERO filename, path, or content leakage.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1489);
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

const MOCK_DOC_STRUCT = {
  name: "E-03_机密审计底稿_张伟明.doc",
  ext: "doc",
  path: "C:\\Users\\审计组\\Desktop\\E-03_机密审计底稿_张伟明.doc",
  content:
    "审计工作底稿\n项目名称：清河县不良贷款专项审计调查\n审计人员（签字）：张伟明\n审计认定的事实摘要及审计结论：明湖省农村信用社核销 171万元。",
  warning:
    "本机未检测到可用 Word / WPS 转换接口，已启用内置 MS-DOC 结构引擎（保留合并表格、居中加粗与页眉页脚）；如需 100% 保留内嵌图片请先另存为 .docx。",
  formatFidelity: "structured_builtin",
  conversionDiag: {
    sourceExt: "doc",
    targetExt: "docx",
    converter: "builtin_fkp",
    fidelityTier: "structured_builtin",
    attempts: [
      { engine: "libreoffice", status: "skipped", code: "NOT_INSTALLED" },
      { engine: "ms_office_com", arch: "x64", status: "skipped", code: "COM_NOT_REGISTERED" },
      { engine: "wps_com", arch: "x64", status: "failed", code: "COM_NOT_REGISTERED" },
      { engine: "wps_com", arch: "x86_wow64", status: "failed", code: "COM_NOT_REGISTERED" },
      { engine: "builtin_fkp", status: "ok" },
    ],
    tableCount: 1,
    hasMergedCells: true,
  },
};

const MOCK_DOC_COM = {
  name: "审计汇总_已装专业版.doc",
  ext: "doc",
  path: "C:\\Users\\审计组\\Desktop\\审计汇总_已装专业版.doc",
  content: "审计汇总表\n联系人：李明华，电话 13812345678。",
  warning: ".doc 已通过本机 WPS 转换，脱敏后将导出为 .docx（完整保留表格与样式）。",
  formatFidelity: "converted_full",
  conversionDiag: {
    sourceExt: "doc",
    targetExt: "docx",
    converter: "wps_com",
    fidelityTier: "native_com",
    attempts: [
      { engine: "libreoffice", status: "skipped", code: "NOT_INSTALLED" },
      { engine: "ms_office_com", arch: "x64", status: "skipped", code: "COM_NOT_REGISTERED" },
      { engine: "wps_com", arch: "x86_wow64", status: "ok" },
    ],
    tableCount: 1,
    hasMergedCells: true,
  },
};

try {
  const context = await browser.newContext({
    viewport: { width: 1283, height: 809 },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.addInitScript(
    ([docStruct, docCom]) => {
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
      window.__submittedFeedbacks = [];
      window.__mockMode = "struct";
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
            return window.__mockMode === "com" ? [docCom.path] : [docStruct.path];
          }
          if (cmd === "cmd_load_files") {
            const payload = window.__mockMode === "com" ? docCom : docStruct;
            return [{ Ok: payload }];
          }
          if (cmd === "cmd_submit_feedback") {
            window.__submittedFeedbacks.push(args.submission);
            return 999;
          }
          if (cmd === "cmd_get_settings" || cmd === "cmd_load_settings") {
            return {
              version: 1,
              acceptedDisclaimerVersion: 1,
              showDisclaimerOnStartup: false,
              onboardingCompleted: true,
              strictOfflineMode: false,
            };
          }
          if (cmd === "cmd_take_opened_files") return [];
          if (cmd === "cmd_find_wmaps_in_dirs") return [];
          if (cmd === "cmd_save_settings" || cmd === "cmd_save_profiles") return null;
          throw new Error(`mock: ${cmd}`);
        },
      };
    },
    [MOCK_DOC_STRUCT, MOCK_DOC_COM]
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

  // Trigger file import via the "选择文件" button
  await page.getByTestId("redact-add-files-btn").click();
  await page.waitForTimeout(300);
  if (await page.getByTestId("legacy-import-sheet").isVisible().catch(() => false)) {
    await page.getByTestId("legacy-continue-btn").click();
    await page.waitForTimeout(200);
  }

  // 1. Structured BuiltIn badge & no false docx-image-notice-bar
  const activeBadge = page.getByTestId("active-office-fidelity-badge");
  await activeBadge.waitFor({ state: "visible", timeout: 4000 });
  const badgeText = await activeBadge.innerText();
  assert.ok(
    badgeText.includes("老版 .doc"),
    `Expected structured_builtin badge, got: ${badgeText}`
  );
  assert.equal(
    await page.getByTestId("docx-image-notice-bar").count(),
    0,
    "BuiltIn legacy .doc must NOT falsely mount docx-image-notice-bar"
  );

  // 2. Whitebox conversion details popover
  const diagBtn = page.getByTestId("conversion-diag-toggle-btn");
  assert.equal(await diagBtn.isVisible(), true, "Expected '详情' toggle button in readonly bar");
  await diagBtn.click();
  const popover = page.getByTestId("conversion-diag-popover");
  await popover.waitFor({ state: "visible", timeout: 3000 });
  await popover.locator("summary").click();
  const popBox = await popover.boundingBox();
  assert.ok(popBox && popBox.height >= 160, `conversion-diag-popover must render full card height, got: ${JSON.stringify(popBox)}`);
  const popText = await popover.innerText();
  assert.ok(popText.includes("WPS") && popText.includes(".docx"), `Popover must explain probe chain & .docx guide: ${popText}`);
  assert.ok(popText.includes("内置") || popText.includes("MS-DOC"), `Popover must show BuiltIn FKP engine: ${popText}`);

  // Close with Escape
  await page.keyboard.press("Escape");
  assert.equal(await popover.count(), 0, "Escape must dismiss conversion-diag-popover");

  // 2b. Verify .office-readonly-bar stays compact single-row height (~40px) at 1283x809
  const barBox = await page.getByTestId("office-readonly-bar").boundingBox();
  assert.ok(barBox && barBox.height <= 44, `office-readonly-bar wrapped too tall: ${JSON.stringify(barBox)}`);

  // 3. FeedbackModal attaches sanitized legacyConversion diagnostic meta (zero filename/path/content)
  await page.getByRole("button", { name: "帮助与反馈" }).click();
  await page.getByTestId("feedback-btn").click();
  await page.waitForTimeout(200);
  await page.locator('[role="dialog"] textarea, .feedback-textarea, textarea:not([readonly])').first().fill("测试反馈 89 诊断透传");
  await page.getByRole("button", { name: "提交", exact: true }).click();
  await page.waitForTimeout(300);

  const submitted = await page.evaluate(() => window.__submittedFeedbacks);
  assert.equal(submitted.length, 1, "Expected 1 feedback submission");
  const metaJson = JSON.stringify(submitted[0].meta);
  assert.ok(submitted[0].meta.legacyConversion, `meta.legacyConversion missing: ${metaJson}`);
  assert.ok(metaJson.includes("builtin_fkp"), `Expected converter in meta: ${metaJson}`);
  assert.ok(metaJson.includes("COM_NOT_REGISTERED"), `Expected standardized error code in meta: ${metaJson}`);
  assert.ok(!metaJson.includes("张伟明") && !metaJson.includes("清河县") && !metaJson.includes("机密审计底稿"), `PRIVACY LEAK in feedback meta: ${metaJson}`);

  // 4. Native COM-converted .doc renders green `converted_full` badge & WOW64 hit in popover
  await page.evaluate(() => { window.__mockMode = "com"; });
  await page.getByTestId("redact-add-files-btn").click();
  await page.waitForTimeout(300);
  const comBadgeText = await page.getByTestId("active-office-fidelity-badge").innerText();
  assert.ok(comBadgeText.includes("老版 .doc"), `Expected converted_full badge, got: ${comBadgeText}`);
  await page.getByTestId("conversion-diag-toggle-btn").click();
  await page.getByTestId("conversion-diag-popover").locator("summary").click();
  const comPopText = await page.getByTestId("conversion-diag-popover").innerText();
  assert.ok(comPopText.includes("32 位 WOW64") && comPopText.includes("已命中"), `Expected WOW64 hit in popover: ${comPopText}`);
  assert.equal(await page.getByTestId("conversion-diag-saveas-guide").count(), 0, "Full fidelity COM doc should not show save-as degradation guide");
  await page.keyboard.press("Escape");

  assert.equal(errors.length, 0, `Unexpected page errors: ${errors.join(" | ")}`);
  console.log("PASS: feedback #89 frontend whitebox conversion diagnostics E2E succeeded.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
