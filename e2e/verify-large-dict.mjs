// Verifies that importing 20,000+ administrative-division dictionary entries stays responsive,
// paginates DOM rows, guards text mode, and supports batch deletion by category.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1435);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = process.env.E2E_SCREENSHOT_DIR || path.resolve(outDir("large-dict"));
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
    viewport: { width: 1320, height: 871 },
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

  const shot = (name) => page.screenshot({ path: path.join(OUT_DIR, name) });

  // 1. Open Dict tab and batch-paste 20,000 administrative division entries (+ 5 duplicates)
  await page.locator('[data-testid="dict-tab-btn"]').click();
  await page.locator('[data-testid="dict-batch-paste-toggle-btn"]').click();

  // Select "地址（址）"
  await page.locator(".batch-paste-box select").selectOption("址");
  const lines = [];
  for (let i = 1; i <= 20000; i += 1) {
    lines.push(`山东省临沂市兰山区测试村${String(i).padStart(5, "0")}`);
  }
  for (let i = 1; i <= 5; i += 1) {
    lines.push(`山东省临沂市兰山区测试村${String(i).padStart(5, "0")}`);
  }
  const bulkText = lines.join("\n");
  await page.locator(".batch-paste-box textarea").evaluate((el, text) => {
    el.value = text;
  }, bulkText);

  const tImportStart = Date.now();
  await page.getByRole("button", { name: "确认添加" }).click();
  await page.locator('[data-testid="dict-pagination"]').waitFor({ timeout: 5000 });
  const importMs = Date.now() - tImportStart;

  const renderedRows = await page.locator(".dict-row").count();
  assert.equal(renderedRows, 100, `expected 100 paginated rows, got ${renderedRows}`);
  const noticeText = await page.locator('[data-testid="dict-large-notice"]').innerText();
  assert.match(noticeText, /20000 条词条/);
  assert.match(noticeText, /跳过 5 条重复项/);
  await shot("01-20k-imported-paginated.png");
  console.log(`PASS 批量导入 20,000 条行政区划去重成功 (${importMs}ms)，DOM 稳定为 ${renderedRows} 行`);

  // 2. Switch away to Redact tab and back to Dict tab; must open immediately without freezing
  await page.getByRole("button", { name: /文档脱敏/ }).click();
  await page.waitForTimeout(150);
  const tReopenStart = Date.now();
  await page.locator('[data-testid="dict-tab-btn"]').click();
  await page.locator('[data-testid="dict-pagination"]').waitFor({ timeout: 5000 });
  const reopenMs = Date.now() - tReopenStart;
  assert.ok(reopenMs < 2000, `reopening dict tab took too long: ${reopenMs}ms`);
  console.log(`PASS 切出再点开「词库」耗时 ${reopenMs}ms，无卡死`);

  // 3. Pagination & search work smoothly
  await page.getByRole("button", { name: "下一页" }).click();
  const pageIndicator = await page.locator(".dict-page-indicator").innerText();
  assert.match(pageIndicator, /^2 \//);

  await page.locator('input[placeholder="搜索词条..."]').fill("测试村19999");
  await page.waitForTimeout(250);
  assert.equal(await page.locator(".dict-row").count(), 1);
  assert.match(await page.locator(".dict-row").first().innerText(), /测试村19999/);
  console.log("PASS 分页翻页与 20,000 条中即时搜索均正常");

  // Clear search
  await page.locator('input[placeholder="搜索词条..."]').fill("");
  await page.waitForTimeout(250);

  // 4. Text mode guard prevents freezing textarea for huge dicts (via 「更多 ▾」 menu)
  await page.locator('[data-testid="dict-more-menu-btn"]').click();
  await page.locator('[data-testid="dict-text-mode-btn"]').click();
  await page.locator('[data-testid="dict-text-guard"]').waitFor({ timeout: 3000 });
  await shot("02-text-mode-guard.png");
  await page.locator('[data-testid="dict-return-visual-btn"]').click();
  console.log("PASS 超大词库切入「文本模式」触发防卡死保护卡片");

  // 5. Filter by "地址" and batch-delete all 20,000 imported address entries via 「更多 ▾」
  await page.getByRole("button", { name: /^地址 \(20000\)/ }).click();
  await page.locator('[data-testid="dict-more-menu-btn"]').click();
  await page.locator('[data-testid="dict-clear-filtered-btn"]').click();
  await page.locator('[data-testid="dict-batch-delete-confirm-btn"]').click();
  await page.waitForTimeout(250);
  const addrPillText = await page.getByRole("button", { name: /^地址 \(/ }).innerText();
  assert.match(addrPillText, /地址 \(0\)/);
  await shot("03-after-batch-delete.png");
  console.log("PASS 按分类通过「更多 ▾」一键清空 20,000 条行政区划成功");

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);
} finally {
  await browser?.close();
  vite.kill();
}
