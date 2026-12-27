import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1435);
const URL = `http://127.0.0.1:${PORT}/`;
const REPORT_DIR = path.resolve("docs/test-reports/20261215-auto-wmap-batch-bundle");
const SCREENSHOT_DIR = path.join(REPORT_DIR, "screenshots");
const CHROME_PATH =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function startVite() {
  const viteBin = path.resolve(
    "node_modules",
    ".bin",
    process.platform === "win32" ? "vite.cmd" : "vite"
  );
  const proc = spawn(viteBin, ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Vite startup timeout")), 15000);
    proc.stdout.on("data", (buf) => {
      if (buf.toString().includes(String(PORT))) {
        clearTimeout(timeout);
        resolve(proc);
      }
    });
    proc.stderr.on("data", (buf) => {
      const msg = buf.toString();
      if (msg.includes("Error")) {
        clearTimeout(timeout);
        reject(new Error(msg));
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Vite exited early with code ${code}`));
    });
  });
}

async function run() {
  const vite = await startVite();
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });
    const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    const page = await context.newPage();

    await page.addInitScript(() => {
      const key = "wuming_redaction_settings_v1";
      if (!window.localStorage.getItem(key)) {
        window.localStorage.setItem(
          key,
          JSON.stringify({
            version: 1,
            strictOfflineMode: false,
            customModelSourceUrl: null,
            offlineModelEnabled: false,
            modelSelectMode: "single",
            enabledModelIds: [],
            computePreference: "auto",
            autoCheckUpdates: false,
            acceptedDisclaimerVersion: 1,
            onboardingCompleted: true,
            appendGuardPrompt: false,
            highlightRestored: true,
            autoOpenFolder: false,
            autoAddModelTerms: false,
            themeMode: "light",
            customExportDir: null,
            scrubOfficeMetadata: true,
            globalShortcutEnabled: false,
            globalShortcut: "CommandOrControl+Shift+D",
            activeProfileId: "default",
          })
        );
      }
    });

    await page.goto(URL, { waitUntil: "networkidle" });
    await page.waitForTimeout(400);

    // Load sample docs so we have redacted documents and mappings to export
    const loadSampleBtn = page.locator('[data-testid="load-sample-docs-btn"]');
    if (await loadSampleBtn.isVisible().catch(() => false)) {
      await loadSampleBtn.click();
      await page.waitForTimeout(400);
    }

    // 1. Open batch export sheet from Redact view
    await page.locator('button:has-text("批量脱敏导出")').first().click();
    await page.locator(".sheet").waitFor({ state: "visible" });
    const batchNote = await page.locator(".sheet").innerText();
    assert.ok(
      batchNote.includes("独立批次文件夹") && batchNote.includes("脱敏稿/"),
      "ExportSheet should explain per-batch folder export"
    );
    assert.ok(
      await page.locator('.sheet [data-testid="export-batch-dir-preview"]').isVisible(),
      "ExportSheet should preview the batch folder layout"
    );

    await page.locator('.sheet input[type="password"]').fill("wmap-test-2026");
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "01-batch-export-sheet.png"),
      fullPage: false,
    });

    // 2. Confirm export -> creates per-batch folder & .wmap record
    await page.locator('[data-testid="export-confirm-btn"]').click();
    await page.locator(".sheet").waitFor({ state: "hidden" });
    await page.waitForTimeout(300);

    const mockWmaps = await page.evaluate(() => {
      const raw = window.localStorage.getItem("wuming_redaction_mock_wmaps_v1");
      return raw ? JSON.parse(raw) : [];
    });
    assert.ok(mockWmaps.length >= 1, "Mock wmap record should be persisted after batch export");
    const exportedWmap = mockWmaps[0];
    assert.equal(exportedWmap.fileName, "【勿发AI】还原钥匙.wmap");
    assert.ok(exportedWmap.batchDir, "Batch directory should be recorded");
    assert.ok(exportedWmap.tokens.length >= 2, "Should record placeholder tokens for matching");

    // v0.3.58 起标记默认带类型后缀（〔企01〕能源集团有限公司），钥匙索引里只存编号
    const sampleMarkers = exportedWmap.mappings.slice(0, 2).map((m) => m.token);
    assert.ok(sampleMarkers.some((t) => !t.endsWith("〕")), `应覆盖带后缀的标记：${sampleMarkers}`);
    assert.ok(exportedWmap.tokens.every((t) => /^[\u4e00-\u9fa5]\d{2,}[a-z]?$/.test(t)), `${exportedWmap.tokens}`);
    const aiSampleText = `AI 润色后的总结：根据甲方${sampleMarkers[0]}与${sampleMarkers[1]}的沟通纪要，项目核心条款已确认。`;

    // 3. Reload page to simulate cross-day restore with empty session passphrase, then clear session mappings
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(400);

    // Click "即刻销毁" / burn to guarantee globalMappings is empty before restore
    const burnBtn = page.locator('button:has-text("即刻销毁"), button[title*="销毁"]').first();
    if (await burnBtn.isVisible().catch(() => false)) {
      await burnBtn.click();
      await page.waitForTimeout(200);
    }

    // Switch to Restore tab
    await page.locator('button:has-text("还原")').first().click();
    await page.waitForTimeout(250);

    // Add a blank restore doc and paste AI-returned text containing the exported batch's tokens
    await page.locator('[data-testid="restore-add-blank-btn"]').click();
    await page.waitForTimeout(200);
    const textarea = page.locator("textarea").first();
    await textarea.fill(aiSampleText);

    // 4. Wait for auto-match bar to appear
    const matchBar = page.locator('[data-testid="restore-auto-wmap-bar"]');
    await matchBar.waitFor({ state: "visible", timeout: 5000 });
    const barText = await matchBar.innerText();
    assert.ok(barText.includes("自动匹配钥匙"), `Expected strong match badge, got: ${barText}`);
    assert.ok(barText.includes("【勿发AI】还原钥匙.wmap"), `Expected filename in bar, got: ${barText}`);
    assert.ok(barText.includes("命中 2/2 处标记"), `Expected 2/2 hit count, got: ${barText}`);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "02-auto-wmap-discovered.png"),
      fullPage: false,
    });

    // 5. Click unlock button -> opens PassphraseSheet targeting the discovered .wmap directly
    await page.locator('[data-testid="restore-auto-wmap-unlock-btn"]').click();
    const passSheet = page.locator('[data-testid="passphrase-sheet"]');
    await passSheet.waitFor({ state: "visible" });
    const sheetText = await passSheet.innerText();
    assert.ok(sheetText.includes("解锁已匹配的还原钥匙"), `Unexpected title: ${sheetText}`);
    assert.ok(sheetText.includes("解密载入"), `Unexpected CTA: ${sheetText}`);

    await page.locator('[data-testid="passphrase-input"]').fill("wmap-test-2026");
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "03-passphrase-unlock-sheet.png"),
      fullPage: false,
    });

    // 6. Confirm passphrase -> restores immediately without file dialog
    await page.locator('[data-testid="passphrase-confirm-btn"]').click();
    await passSheet.waitFor({ state: "hidden" });
    await page.waitForTimeout(350);

    await matchBar.waitFor({ state: "hidden", timeout: 3000 });
    const gateText = await page.locator(".gate-bar").innerText();
    assert.ok(gateText.includes("已还原 2 处"), `Expected 2 exact restores, got: ${gateText}`);

    const footerText = await page.locator(".queue-footer-stack").innerText();
    assert.ok(
      footerText.includes("已载入钥匙：【勿发AI】还原钥匙.wmap"),
      `Expected loaded key indicator in footer, got: ${footerText}`
    );

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "04-restored-after-auto-unlock.png"),
      fullPage: false,
    });

    console.log("E2E verify-auto-wmap PASSED!");
    console.log("Exported batch dir:", exportedWmap.batchDir);
    console.log("Gate status:", gateText);
  } finally {
    if (browser) await browser.close();
    vite.kill("SIGTERM");
  }
}

run().catch((err) => {
  console.error("E2E verify-auto-wmap FAILED:", err);
  process.exit(1);
});
