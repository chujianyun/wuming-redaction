// TDD E2E test for Feedback #99 (Plan B LegacyImportSheet order & hierarchy)
// and Feedback #100 (New Plan A orthogonal 年 / 月 / 日 + DocNo year linkage + mode-aware DateMenuPreview).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1499);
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

const DOC_LEGACY = {
  name: "审计工作底稿E03.doc",
  ext: "doc",
  path: "C:\\Users\\审计组\\Desktop\\审计工作底稿E03.doc",
  content: "审计工作底稿",
  warning: ".doc 将导出为 .docx，图片会丢失，排版可能有变化。",
  formatFidelity: "structured_builtin",
  conversionDiag: {
    sourceExt: "doc",
    targetExt: "docx",
    converter: "builtin_fkp",
    fidelityTier: "structured_builtin",
    attempts: [{ engine: "builtin_fkp", status: "ok" }],
    tableCount: 1,
    hasMergedCells: false,
  },
};

try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));

  await page.addInitScript((doc) => {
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
      invoke: async (cmd) => {
        if (cmd === "plugin:event|listen") return cid;
        if (cmd === "plugin:event|unlisten") return null;
        if (cmd === "plugin:window|is_maximized") return false;
        if (cmd === "plugin:dialog|open") return [doc.path];
        if (cmd === "cmd_load_files") return [{ Ok: doc }];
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
        if (cmd === "cmd_save_settings") return null;
        if (cmd === "cmd_probe_legacy_converters") {
          return localStorage.getItem("__mock_no_conv") === "1"
            ? { available: false, engine: null, engineLabel: null, reason: "WPS 个人版暂不支持自动转格式" }
            : { available: true, engine: "wps_com", engineLabel: "Office / WPS", reason: null };
        }
        if (cmd === "cmd_take_opened_files") return [];
        if (cmd === "cmd_find_wmaps_in_dirs") return [];
        if (cmd === "cmd_save_profiles") return null;
        throw new Error(`mock: ${cmd}`);
      },
    };
  }, DOC_LEGACY);

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.waitForTimeout(250);
  if (await page.getByTestId("disclaimer-accept-checkbox").isVisible().catch(() => false)) {
    await page.getByTestId("disclaimer-accept-checkbox").click();
    await page.getByTestId("disclaimer-accept-btn").click();
    await page.waitForTimeout(150);
  }
  if (await page.getByTestId("onboarding-tour").isVisible().catch(() => false)) {
    await page.getByTestId("onboarding-tour").getByRole("button", { name: /跳过|关闭/ }).first().click();
    await page.waitForTimeout(150);
  }

  // ==================== PART 1: #99 Plan B (With Office/WPS) ====================
  await page.getByTestId("redact-add-files-btn").click();
  const sheet = page.getByTestId("legacy-import-sheet");
  await sheet.waitFor({ state: "visible", timeout: 4000 });

  // Body <ol> order: 1. 用 WPS / Word 打开 -> 2. 转成副本并导入 -> 3. 直接继续脱敏
  const items = await sheet.locator(".legacy-options > li").allInnerTexts();
  assert.equal(items.length, 3, `Expected 3 ordered options with converter, got: ${JSON.stringify(items)}`);
  assert.ok(items[0].includes("用 WPS / Word 打开"), `Option 1 mismatch: ${items[0]}`);
  assert.ok(items[1].includes("转成副本并导入"), `Option 2 must be convert copy: ${items[1]}`);
  assert.ok(items[2].includes("直接继续脱敏"), `Option 3 must be direct continue: ${items[2]}`);

  // Footer button visual x-order: 暂不导入 (leftmost) < 用 WPS / Word 打开 < 转成副本并导入 (primary) < 直接继续脱敏 (non-primary)
  const cancelBox = await sheet.getByTestId("legacy-cancel-btn").boundingBox();
  const openBox = await sheet.getByTestId("legacy-open-source-btn").boundingBox();
  const convBox = await sheet.getByTestId("legacy-batch-convert-btn").boundingBox();
  const contBox = await sheet.getByTestId("legacy-continue-btn").boundingBox();
  assert.ok(cancelBox.x < openBox.x && openBox.x < convBox.x && convBox.x < contBox.x,
    `Footer button order must be Cancel < Open < Convert < Continue: ${JSON.stringify({ cancelBox, openBox, convBox, contBox })}`);

  const convClass = await sheet.getByTestId("legacy-batch-convert-btn").getAttribute("class");
  const contClass = await sheet.getByTestId("legacy-continue-btn").getAttribute("class");
  assert.ok(convClass.includes("btn-primary"), `Convert button must be btn-primary when converter available: ${convClass}`);
  assert.ok(!contClass.includes("btn-primary"), `Continue button must NOT be btn-primary when converter available: ${contClass}`);

  // Checkbox ownership wording
  const sheetText = await sheet.innerText();
  assert.ok(sheetText.includes("转成副本时，同时把新格式副本保存到原文件夹的「已转新格式」"), `Keep-copies checkbox wording mismatch: ${sheetText}`);
  assert.ok(sheetText.includes("以后遇到老版文件直接继续，不再提醒"), `Remember checkbox wording mismatch: ${sheetText}`);

  await sheet.getByTestId("legacy-cancel-btn").click();
  await page.waitForTimeout(150);

  // ==================== PART 2: #99 Plan B (Without Office/WPS) ====================
  await page.evaluate(() => { localStorage.setItem("__mock_no_conv", "1"); });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(250);
  await page.getByTestId("redact-add-files-btn").click();
  await sheet.waitFor({ state: "visible", timeout: 4000 });

  const noConvItems = await sheet.locator(".legacy-options > li").allInnerTexts();
  assert.equal(noConvItems.length, 2, `Unavailable hint must NOT be numbered inside <ol>: ${JSON.stringify(noConvItems)}`);
  assert.equal(await sheet.getByTestId("legacy-batch-convert-btn").count(), 0, "Must hide disabled convert button when converter unavailable");
  const noConvContClass = await sheet.getByTestId("legacy-continue-btn").getAttribute("class");
  assert.ok(noConvContClass.includes("btn-primary"), `Continue button must revert to btn-primary when converter unavailable: ${noConvContClass}`);
  await sheet.getByTestId("legacy-cancel-btn").click();

  // ==================== PART 3: #100 New Plan A (Browser mode without Tauri mock) ====================
  const page2 = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  page2.on("pageerror", (e) => errors.push(`page2error: ${e.message}`));
  await page2.addInitScript(() => {
    localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({
      disclaimerAccepted: true,
      onboardingCompleted: true,
      offlineModelEnabled: false,
    }));
  });
  await page2.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page2.waitForTimeout(250);
  if (await page2.getByTestId("disclaimer-accept-checkbox").isVisible().catch(() => false)) {
    await page2.getByTestId("disclaimer-accept-checkbox").click();
    await page2.getByTestId("disclaimer-accept-btn").click();
    await page2.waitForTimeout(150);
  }
  if (await page2.getByTestId("onboarding-tour").isVisible().catch(() => false)) {
    await page2.getByTestId("onboarding-tour").getByRole("button", { name: /跳过|关闭/ }).first().click();
    await page2.waitForTimeout(150);
  }

  await page2.getByRole("button", { name: "+ 空白" }).click();
  await page2.locator('[data-testid="redact-source-textarea"]').fill(
    "2025年度专项：2021年9月进点，检查2018年12月27日（2018-12-27）核销记录，宽限期3个月，截止3月15日，依据银监发〔2004〕51号。"
  );

  // Switch to synthetic mode
  await page2.getByRole("button", { name: "仿真替换" }).click();
  await page2.waitForTimeout(200);

  // Open Date dropdown and verify orthogonal 年 / 月 / 日 labels
  await page2.locator('[data-testid="rule-group-date"] .rule-group-trigger').click();
  await page2.waitForSelector('[data-testid="date-menu-preview"]');
  assert.equal(await page2.locator('[data-testid="rule-dateYear"]').count(), 1);
  assert.equal(await page2.locator('[data-testid="rule-dateMonth"]').count(), 1);
  assert.equal(await page2.locator('[data-testid="rule-dateDay"]').count(), 1);

  // Uncheck 年 -> preview in dropdown must reflect Synthetic mode (NOT 【日01】!) AND keep 2018年 & 〔2004〕
  await page2.locator('[data-testid="rule-dateYear"] input').uncheck();
  await page2.waitForTimeout(200);
  const menuPreview = await page2.getByTestId("date-menu-preview").innerText();
  assert.ok(!menuPreview.includes("【日") && !menuPreview.includes("〔日"), `DateMenuPreview must follow synthetic mode, not hardcode placeholders: ${menuPreview}`);
  assert.ok(menuPreview.includes("2018年") && menuPreview.includes("2025年"), `DateMenuPreview must show kept year: ${menuPreview}`);

  const surfaceText = await page2.locator(".preview-surface").innerText();
  assert.ok(surfaceText.includes("2025年度"), `2025年 must stay: ${surfaceText}`);
  assert.ok(surfaceText.includes("2018年") && !surfaceText.includes("2018年12月27日"), `2018年12月27日 must keep 2018年: ${surfaceText}`);
  assert.ok(surfaceText.includes("〔2004〕") && !surfaceText.includes("〔2026〕"), `DocNo must keep 〔2004〕: ${surfaceText}`);
  assert.ok(surfaceText.includes("宽限期3个月"), `3个月 must not be redacted: ${surfaceText}`);

  assert.equal(errors.length, 0, `Unexpected page errors: ${errors.join(" | ")}`);
  console.log("PASS: Feedback #99 (Plan B) & #100 (New Plan A) E2E verification succeeded.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
