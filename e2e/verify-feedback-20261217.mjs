import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1437);
const URL = `http://127.0.0.1:${PORT}/`;
const REPORT_DIR = path.resolve(outDir("20261217-feedback-7-8"));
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wuming-fb-20261217-"));
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });
    const context = await browser.newContext({
      viewport: { width: 1360, height: 860 },
      acceptDownloads: true,
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(String(err)));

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

    // =========================================================================
    // 1. Feedback #8: Profile JSON export includes YYYYMMDD_HHMMSS & roundtrips
    // =========================================================================
    await page.locator('[data-testid="profile-switcher-trigger"]').click();
    await page.locator('[data-testid="profile-manage-btn"]').click();
    await page.locator('[data-testid="profile-modal"]').waitFor({ state: "visible" });

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('[data-testid="profile-export-btn"]').click(),
    ]);
    const suggestedJsonName = download.suggestedFilename();
    assert.match(
      suggestedJsonName,
      /^词库包_通用_\d{8}_\d{6}\.json$/,
      `Expected timestamped profile JSON filename, got: ${suggestedJsonName}`
    );
    const savedJsonPath = path.join(tmpDir, suggestedJsonName);
    await download.saveAs(savedJsonPath);
    await page.waitForTimeout(250);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "01-profile-json-export-timestamp.png"),
      fullPage: false,
    });
    console.log("PASS 1: profile JSON export filename =", suggestedJsonName);

    // Verify timestamped profile JSON re-imports cleanly
    const [fileChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator('[data-testid="profile-import-btn"]').click(),
    ]);
    await fileChooser.setFiles(savedJsonPath);
    await page.locator('[data-testid="profile-modal"]').waitFor({ state: "hidden" });
    await page.waitForTimeout(250);
    const activeProfileName = (
      await page.locator('[data-testid="profile-active-name"]').textContent()
    )?.trim();
    assert.ok(
      activeProfileName && activeProfileName.startsWith("通用"),
      `Imported profile should activate cleanly, got: ${activeProfileName}`
    );
    console.log("PASS 1b: timestamped profile JSON imported cleanly as:", activeProfileName);

    // =========================================================================
    // 2. Feedback #8: Department TOML export includes YYYYMMDD_HHMMSS
    // =========================================================================
    await page.locator('button:has-text("词库")').first().click();
    await page.waitForTimeout(250);
    await page.locator('[data-testid="dict-more-menu-btn"]').click();
    await page.locator('[data-testid="dict-export-toml-btn"]').click();
    await page.waitForTimeout(300);

    const tomlToast = await page.locator(".toast").last().innerText();
    assert.match(
      tomlToast,
      /自定义词库_\d{8}_\d{6}\.toml/,
      `Expected timestamped TOML export toast, got: ${tomlToast}`
    );
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "02-dict-toml-export-timestamp.png"),
      fullPage: false,
    });
    console.log("PASS 2: department TOML export toast =", tomlToast);

    // =========================================================================
    // 3. Feedback #7: Export a real batch wmap, then test mixed doc + .wmap import
    // =========================================================================
    await page.locator('button:has-text("文档脱敏")').first().click();
    await page.waitForTimeout(250);
    const loadSampleBtn = page.locator('[data-testid="load-sample-docs-btn"]');
    if (await loadSampleBtn.isVisible().catch(() => false)) {
      await loadSampleBtn.click();
      await page.waitForTimeout(350);
    }

    await page.locator('button:has-text("导出脱敏文件")').first().click();
    await page.locator(".sheet").waitFor({ state: "visible" });
    await page.locator('.sheet input[type="password"]').fill("wmap-fb7-2026");
    await page.locator('[data-testid="export-confirm-btn"]').click();
    await page.locator(".sheet").waitFor({ state: "hidden" });
    await page.waitForTimeout(300);

    const mockWmaps = await page.evaluate(() => {
      const raw = window.localStorage.getItem("wuming_redaction_mock_wmaps_v1");
      return raw ? JSON.parse(raw) : [];
    });
    assert.ok(mockWmaps.length >= 1, "Mock wmap should be saved after batch export");
    const batchWmap = mockWmaps[0];
    assert.equal(batchWmap.fileName, "【勿发AI】还原钥匙.wmap");
    const sampleTokens = batchWmap.mappings.slice(0, 2).map((m) => m.token);

    // Simulate returning later with an empty session (clear mappings & reload)
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(350);
    const burnBtn = page.locator('button:has-text("即刻销毁"), button[title*="销毁"]').first();
    if (await burnBtn.isVisible().catch(() => false)) {
      await burnBtn.click();
      await page.waitForTimeout(250);
    }

    // Switch to Restore tab and verify improved UX cues
    await page.locator('button:has-text("文档还原")').first().click();
    await page.waitForTimeout(250);

    const dropzoneText = await page.locator('[data-testid="restore-dropzone"]').innerText();
    assert.ok(
      dropzoneText.includes("PPT") && dropzoneText.includes(".wmap") && dropzoneText.includes("自动匹配钥匙"),
      `Unexpected restore dropzone text: ${dropzoneText}`
    );
    const folderBtnTitle = await page
      .locator('[data-testid="restore-import-folder-btn"]')
      .getAttribute("title");
    assert.ok(
      folderBtnTitle?.includes("Windows 选文件夹时列表不显示文件"),
      `Expected Windows hint tooltip on folder button, got: ${folderBtnTitle}`
    );
    const fileInputAccept = await page
      .locator('[data-testid="restore-file-input"]')
      .getAttribute("accept");
    assert.ok(
      fileInputAccept?.includes(".wmap") && fileInputAccept?.includes(".pdf"),
      `Expected .wmap and .pdf in restore file input accept, got: ${fileInputAccept}`
    );

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "03-restore-import-ux.png"),
      fullPage: false,
    });
    console.log("PASS 3: restore view UX copy, tooltips & accept attribute verified");

    // Prepare mixed files: an AI-returned text file + the .wmap key file
    const aiDocPath = path.join(tmpDir, "项目方案_AI润色.txt");
    const wmapFilePath = path.join(tmpDir, "【勿发AI】还原钥匙.wmap");
    fs.writeFileSync(
      aiDocPath,
      `AI 润色稿：甲方${sampleTokens[0]}与${sampleTokens[1]}已完成签约。`,
      "utf-8"
    );
    fs.writeFileSync(wmapFilePath, '{"version":2}', "utf-8");

    // Import BOTH doc + .wmap together via restore file input
    await page.locator('[data-testid="restore-file-input"]').setInputFiles([aiDocPath, wmapFilePath]);
    let passSheet = page.getByTestId("restore-auto-wmap-bar");
    await passSheet.waitFor({ state: "visible", timeout: 5000 });
    const passSheetText = await passSheet.innerText();
    assert.ok(
      passSheetText.includes("已选择") &&
        passSheetText.includes("【勿发AI】还原钥匙.wmap"),
      `Expected passphrase sheet targeting selected .wmap, got: ${passSheetText}`
    );

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "04-restore-mixed-doc-and-wmap-unlock.png"),
      fullPage: false,
    });
    console.log("PASS 4: mixed doc + .wmap import added doc and opened key unlock sheet directly");

    // Unlock with passphrase and verify exact restoration
    await page.locator('[data-testid="passphrase-input"]').fill("wmap-fb7-2026");
    await page.locator('[data-testid="passphrase-confirm-btn"]').click();
    await passSheet.waitFor({ state: "hidden" });
    await page.waitForTimeout(350);

    const gateText = await page.getByTestId("restore-legend").innerText();
    assert.ok(
      gateText.includes("已还原 2"),
      `Expected clean restore after unlocking .wmap, got: ${gateText}`
    );
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "05-restore-completed-after-mixed-import.png"),
      fullPage: false,
    });
    console.log("PASS 5: document restored cleanly:", gateText);

    // =========================================================================
    // 4. Feedback #8: Standalone .wmap backup export includes YYYYMMDD_HHMMSS
    // =========================================================================
    await page.getByRole("button", {name:"更多 ⋯"}).click();
    await page.getByText("另存钥匙…").click();
    passSheet = page.getByTestId("passphrase-sheet");
    await passSheet.waitFor({ state: "visible" });
    await page.locator('[data-testid="passphrase-input"]').fill("backup-key-2026");
    await page.locator('[data-testid="passphrase-confirm-btn"]').click();
    await passSheet.waitFor({ state: "hidden" });
    await page.waitForTimeout(300);

    const wmapToast = await page.locator(".toast").last().innerText();
    assert.match(
      wmapToast,
      /还原钥匙_\d+条_\d{8}_\d{6}\.wmap/,
      `Expected timestamped standalone .wmap export toast, got: ${wmapToast}`
    );
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "06-standalone-wmap-export-timestamp.png"),
      fullPage: false,
    });
    console.log("PASS 6: standalone .wmap export toast =", wmapToast);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
    console.log("ALL FEEDBACK #7 & #8 E2E CHECKS PASSED!");
  } finally {
    if (browser) await browser.close();
    vite.kill("SIGTERM");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("E2E verify-feedback-20261217 FAILED:", err);
  process.exit(1);
});
