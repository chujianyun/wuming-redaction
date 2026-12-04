import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = 1425;
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = process.env.E2E_SCREENSHOT_DIR || path.resolve("e2e/screenshots");
const CHROME_PATH =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

fs.mkdirSync(OUT_DIR, { recursive: true });

function startVite() {
  const proc = spawn("pnpm", ["vite", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], {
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
  const results = [];
  const consoleErrors = [];
  const pageErrors = [];

  const vite = await startVite();
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });
    const context = await browser.newContext({
      viewport: { width: 1320, height: 840 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    async function check(id, name, screenshotFile, fn) {
      const t0 = Date.now();
      await fn();
      const shotPath = path.join(OUT_DIR, screenshotFile);
      await page.screenshot({ path: shotPath, fullPage: false });
      const ms = Date.now() - t0;
      results.push({ id, name, status: "PASS", ms, screenshot: shotPath });
      console.log(`PASS [${id}] ${name} (${ms}ms) -> ${screenshotFile}`);
    }

    await page.goto(URL, { waitUntil: "networkidle" });
    await page.waitForSelector(".tok");

    await check("E2E-01", "批量脱敏首屏、白名单豁免与金额量词保留", "01-redact-initial.png", async () => {
      const queueCount = await page.locator(".queue-item").count();
      assert.equal(queueCount, 4, "expected 4 seeded docs in queue");
      const previewText = await page.locator(".preview-surface").innerText();
      assert.ok(previewText.includes("国务院"), "whitelisted 国务院 must remain visible");
      assert.ok(previewText.includes("国资委"), "whitelisted 国资委 must remain visible");
      assert.ok(previewText.includes("〔企01〕"), "dict entity must be redacted");
      assert.ok(previewText.includes("〔金01〕 万元") || previewText.includes("〔金01〕万元"), "amount unit must be preserved");
      assert.ok(!previewText.includes("华东能源集团有限公司"), "org name must be redacted");
      assert.ok(await page.locator(".disclaimer-bar").isVisible(), "disclaimer bar must be visible");
      assert.ok(await page.locator(".trust-trigger").isVisible(), "offline trust badge must be visible");
    });

    await check("E2E-02", "点击脱敏标记弹出核对气泡 (Token Inspector)", "02-token-inspector.png", async () => {
      await page.locator(".preview-surface .tok", { hasText: "〔企01〕" }).first().click();
      const inspector = page.locator(".token-inspector");
      await inspector.waitFor({ state: "visible" });
      const text = await inspector.innerText();
      assert.ok(text.includes("华东能源集团有限公司"), "inspector should reveal original text");
      assert.ok(text.includes("自定义词库"), "inspector should show source label");
      assert.ok(text.includes("加入白名单"), "inspector should provide whitelist action");
    });

    await check("E2E-03", "密级红线拦截提示与默认移出勾选", "03-secret-redline.png", async () => {
      const secretItem = page.locator(".queue-item", { hasText: "2026一季度重点工程纪要.docx" });
      await secretItem.click();
      const banner = page.locator(".secret-banner");
      await banner.waitFor({ state: "visible" });
      const bannerText = await banner.innerText();
      assert.ok(bannerText.includes("内部资料"), "banner should list secret hit");
      assert.ok(bannerText.includes("工作秘密"), "banner should list secret hit");
      const isChecked = await secretItem.locator('input[type="checkbox"]').isChecked();
      assert.equal(isChecked, false, "classified doc must default to unchecked");
    });

    await check("E2E-04", "批量还原受控模糊召回与残留拦截条", "04-restore-fuzzy-gate.png", async () => {
      await page.locator(".seg-btn", { hasText: "批量还原" }).click();
      await page.waitForSelector(".gate-bar");
      const gateText = await page.locator(".gate-bar").innerText();
      assert.ok(gateText.includes("疑似被 AI 改写标记"), "gate bar must warn on fuzzy token");
      const fuzzyCount = await page.locator(".preview-surface .tok-fuzzy").count();
      assert.equal(fuzzyCount, 1, "expected 1 amber fuzzy token in preview");
      const restoredCount = await page.locator(".preview-surface .tok-restored").count();
      assert.ok(restoredCount >= 5, "expected multiple green restored tokens in preview");
    });

    await check("E2E-05", "人工确认疑似项后进入全部零残留绿灯状态", "05-restore-zero-residual.png", async () => {
      await page.locator(".gate-bar button", { hasText: "全部文档一键确认" }).click();
      await page.waitForSelector(".gate-bar.ok");
      const gateText = await page.locator(".gate-bar.ok").innerText();
      assert.ok(gateText.includes("全部零残留"), "gate bar must turn green with zero residual");
      assert.equal(await page.locator(".preview-surface .tok-fuzzy").count(), 0, "fuzzy tokens in preview must drop to 0");
    });

    await check("E2E-06", "词库可视化列表、快速添加与白名单管理", "06-dict-whitelist.png", async () => {
      await page.locator(".seg-btn", { hasText: "词库与白名单" }).click();
      await page.waitForSelector(".dict-list");
      const beforeRows = await page.locator(".dict-row").count();
      await page.fill('input[placeholder*="输入全称或姓名"]', "华南新能源有限公司");
      await page.fill('input[placeholder*="简称/别称"]', "华南新能");
      await page.locator(".dict-add-row button", { hasText: "添加" }).first().click();
      const afterRows = await page.locator(".dict-row").count();
      assert.equal(afterRows, beforeRows + 1, "new dictionary group should be added");
      assert.ok((await page.locator(".dict-list").innerText()).includes("华南新能"));
    });

    await check("E2E-07", "偏好设置与 4 款纯 CPU 中文离线模型管理", "07-settings-models.png", async () => {
      await page.locator(".titlebar-right button", { hasText: "设置" }).click();
      await page.waitForSelector(".settings-sheet");
      const sheetText = await page.locator(".settings-sheet").innerText();
      for (const modelName of [
        "AstrLink Guard",
        "百度 PaddleNLP UIE-nano",
        "浙大 AIguard-0.6B-PII-Chinese",
        "Liquid AI LFM2.5-Encoder-350M",
      ]) {
        assert.ok(sheetText.includes(modelName), `settings should list ${modelName}`);
      }
    });

    await check("E2E-08", "完整安全合规与免责声明弹窗", "08-disclaimer-modal.png", async () => {
      await page.locator(".settings-sheet button", { hasText: "完成" }).click();
      await page.locator(".disclaimer-bar button", { hasText: "查看完整声明" }).click();
      await page.waitForSelector(".sheet");
      const modalText = await page.locator(".sheet").innerText();
      assert.ok(modalText.includes("安全合规与免责声明"));
      assert.ok(modalText.includes("不推荐使用本工具"));
    });

    assert.equal(consoleErrors.length, 0, `unexpected console errors: ${consoleErrors.join("; ")}`);
    assert.equal(pageErrors.length, 0, `unexpected page errors: ${pageErrors.join("; ")}`);

    fs.writeFileSync(
      path.join(OUT_DIR, "results.json"),
      JSON.stringify({ passed: results.length, failed: 0, consoleErrors, pageErrors, results }, null, 2)
    );
    console.log(`\nALL ${results.length} E2E CHECKS PASSED (0 console errors, 0 page errors).`);
  } finally {
    if (browser) await browser.close();
    vite.kill("SIGTERM");
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
