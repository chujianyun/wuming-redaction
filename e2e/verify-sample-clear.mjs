// The clear button stands out while sample documents are in the queue, and only then.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1434);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = process.env.E2E_SCREENSHOT_DIR || path.resolve("e2e/screenshots/sample-clear");
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
fs.mkdirSync(OUT_DIR, { recursive: true });

const vite = spawn(
  path.resolve("node_modules/.bin/vite"),
  ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
  { stdio: "ignore" }
);
let browser;
try {
  for (let i = 0; i < 60; i += 1) {
    if (await fetch(URL).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const page = await browser.newPage({
    viewport: { width: 1320, height: 840 },
    deviceScaleFactor: 2,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem(
      "wuming_redaction_settings_v1",
      JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true })
    );
  });
  await page.goto(URL, { waitUntil: "networkidle" });

  const clear = page.locator('[data-testid="queue-clear-btn"]');
  const toast = page.locator('[data-testid="toast"]');
  const loadSamples = page.locator('[data-testid="load-sample-docs-btn"]');
  const highlighted = async () => /btn-attention/.test(await clear.getAttribute("class"));
  const shot = (name) => page.screenshot({ path: path.join(OUT_DIR, name) });

  await loadSamples.click();
  assert.ok(await highlighted());
  assert.match(await toast.innerText(), /看完点「清空」/);
  await page.waitForTimeout(350);
  await shot("01-samples-light.png");
  // The header must still fit: no overlap between the title and the buttons, nothing cut off.
  const fits = await page.locator(".queue-pane .pane-header").evaluate((el) => {
    const title = el.querySelector(".pane-title");
    return el.scrollWidth <= el.clientWidth && title.scrollWidth <= title.clientWidth;
  });
  assert.ok(fits, "queue header overflows");
  console.log("PASS 加载示例后「清空」高亮，并有文字提示");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(200);
  await shot("02-samples-dark.png");
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  assert.equal(await clear.evaluate((el) => getComputedStyle(el).animationName), "none");
  assert.notEqual(await clear.evaluate((el) => getComputedStyle(el).boxShadow), "none");
  console.log("PASS 深色模式与减少动态效果");

  await clear.click();
  assert.equal(await page.locator(".queue-item").count(), 0);
  assert.ok(await loadSamples.isVisible());
  console.log("PASS 点「清空」后回到空队列");

  await page.locator('input[type="file"]').first().setInputFiles([
    { name: "名单.csv", mimeType: "text/csv", buffer: Buffer.from("姓名,手机\n李明华,13812345678\n") },
  ]);
  await page.locator(".queue-item").waitFor();
  assert.ok(!(await highlighted()));
  await page.waitForTimeout(300);
  await shot("03-own-documents.png");
  console.log("PASS 只有自己的文档时「清空」保持普通样式");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  vite.kill();
}
