import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1428);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = path.resolve(outDir("export-dir"));
const CHROME_PATH =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

fs.mkdirSync(OUT_DIR, { recursive: true });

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

async function openSecuritySettings(page) {
  await page.locator('button[title="设置"], button:has-text("设置")').first().click();
  await page.locator('.settings-nav button:has-text("安全与数据")').first().click();
  await page.locator('[data-testid="export-folder-setting"]').waitFor({ state: "visible" });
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

    // Seed accepted disclaimer & onboarding so we land directly in workspace
    await page.addInitScript(() => {
      const key = "wuming_redaction_settings_v1";
      if (!window.localStorage.getItem(key)) {
        window.localStorage.setItem(
          key,
          JSON.stringify({
            version: 1,
            strictOfflineMode: false,
            customModelSourceUrl: null,
            offlineModelEnabled: true,
            modelSelectMode: "single",
            enabledModelIds: ["astrlink"],
            computePreference: "auto",
            autoCheckUpdates: true,
            acceptedDisclaimerVersion: 1,
            onboardingCompleted: true,
            autoOpenFolder: true,
            customExportDir: null,
          })
        );
      }
    });

    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));

    await page.goto(URL, { waitUntil: "networkidle" });
    await openSecuritySettings(page);

    // 1. Default state verification
    const pathText = (await page.locator('[data-testid="export-dir-path"]').textContent())?.trim();
    assert.equal(pathText, "~/Documents/悟鸣文档脱敏专家/导出");
    const settingText = await page.locator('[data-testid="export-folder-setting"]').textContent();
    // v0.3.19 起每次导出放进独立任务文件夹，词库改存软件内，整包删除不影响词库
    assert.ok(settingText?.includes("脱敏稿"));
    assert.ok(settingText?.includes("已还原"));
    assert.ok(settingText?.includes("还原钥匙.wmap"));
    assert.ok(settingText?.includes("自定义词库自动保存在软件内"));
    assert.equal(await page.locator('[data-testid="export-dir-custom-badge"]').count(), 0);
    assert.equal(await page.locator('[data-testid="reset-export-dir-btn"]').count(), 0);

    await page.locator('[data-testid="export-folder-setting"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT_DIR, "01-default-export-dir.png") });
    console.log("PASS 1: default export dir & subdirs hint rendered");

    // 2. Change export dir via prompt dialog
    const customPath = "/Users/wuming/Desktop/法务脱敏归档";
    page.once("dialog", async (dialog) => {
      await dialog.accept(customPath);
    });
    await page.locator('[data-testid="change-export-dir-btn"]').click();
    await page.locator('[data-testid="export-dir-custom-badge"]').waitFor({ state: "visible" });
    const updatedPath = (await page.locator('[data-testid="export-dir-path"]').textContent())?.trim();
    assert.equal(updatedPath, customPath);
    assert.equal(await page.locator('[data-testid="reset-export-dir-btn"]').count(), 1);

    await page.screenshot({ path: path.join(OUT_DIR, "02-custom-export-dir.png") });
    console.log("PASS 2: custom export dir updated & badge shown");

    // 3. Toggle autoOpenFolder off & verify persistence across reload
    const checkbox = page.locator('[data-testid="export-folder-setting"] input[type="checkbox"]');
    assert.equal(await checkbox.isChecked(), true);
    await checkbox.uncheck();
    assert.equal(await checkbox.isChecked(), false);

    await page.reload({ waitUntil: "networkidle" });
    await openSecuritySettings(page);
    const persistedPath = (await page.locator('[data-testid="export-dir-path"]').textContent())?.trim();
    assert.equal(persistedPath, customPath);
    assert.equal(
      await page.locator('[data-testid="export-folder-setting"] input[type="checkbox"]').isChecked(),
      false
    );
    console.log("PASS 3: custom export dir & autoOpenFolder persisted across reload");

    // 4. Open export dir button feedback
    await page.locator('[data-testid="open-export-dir-btn"]').click();
    await page.waitForTimeout(200);
    const bodyTextAfterOpen = await page.locator("body").textContent();
    assert.ok(bodyTextAfterOpen?.includes(`已打开导出目录：${customPath}`));
    console.log("PASS 4: open export dir button works");

    // 4b. Toolbar button opens the redacted subfolder of the current export dir
    await page.locator('.sheet-footer button:has-text("完成")').click();
    assert.equal(await page.locator('.titlebar button:has-text("添加文档")').count(), 0);
    const redactedBtn = page.locator('[data-testid="open-redacted-dir-btn"]');
    assert.equal((await redactedBtn.textContent())?.trim(), "已脱敏文件");
    await redactedBtn.click();
    await page.getByText(`已打开脱敏文件保存位置：${customPath}/已脱敏`).waitFor({ state: "visible" });
    await page.screenshot({ path: path.join(OUT_DIR, "04-open-redacted-dir.png") });
    console.log("PASS 4b: toolbar button opens the redacted folder");
    await openSecuritySettings(page);

    // 5. Reset back to default
    await page.locator('[data-testid="reset-export-dir-btn"]').click();
    await page.locator('[data-testid="export-dir-custom-badge"]').waitFor({ state: "detached" });
    const resetPath = (await page.locator('[data-testid="export-dir-path"]').textContent())?.trim();
    assert.equal(resetPath, "~/Documents/悟鸣文档脱敏专家/导出");
    assert.equal(await page.locator('[data-testid="reset-export-dir-btn"]').count(), 0);

    await page.screenshot({ path: path.join(OUT_DIR, "03-reset-default-export-dir.png") });
    console.log("PASS 5: reset to default export dir works");

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
    console.log("ALL EXPORT DIR E2E CHECKS PASSED");
  } finally {
    if (browser) await browser.close();
    vite.kill("SIGTERM");
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
