// Verifies inline category editing in DictView via both the left category badge
// and right placeholder preview, including alias preservation, filter-move notice
// with undo, keyboard Esc dismissal, viewport boundary flip, and DSL persistence.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1436);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR =
  process.env.E2E_SCREENSHOT_DIR || path.resolve(outDir("dict-category-edit"));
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
      JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true })
    );
  });
  await page.goto(URL, { waitUntil: "networkidle" });

  const shot = (name) => page.screenshot({ path: path.join(OUT_DIR, name) });
  const readPillCount = async (label) => {
    const text = await page.getByRole("button", { name: new RegExp(`^${label} \\(`) }).innerText();
    const m = text.match(/\((\d+)\)/);
    assert.ok(m, `could not parse count from "${text}"`);
    return Number(m[1]);
  };

  // 1. Open Dict tab and add entry misclassified as 自定义（自） with an alias
  await page.locator('[data-testid="dict-tab-btn"]').click();
  const initialOrgCount = await readPillCount("单位");
  const initialSensCount = await readPillCount("自定义");

  // v0.3.51（反馈 #49）起添加栏默认收起
  await page.locator('[data-testid="dict-single-add-toggle-btn"]').click();
  await page.locator(".dict-single-add-row select").first().selectOption("自");
  await page.getByTestId("dict-add-primary-input").fill("云南省人民政府办公厅");
  await page.locator('input[placeholder*="简称/别称"]').fill("云南省政府办公厅");
  await page.locator(".dict-single-add-row button", { hasText: "添加" }).first().click();

  assert.equal(await readPillCount("自定义"), initialSensCount + 1);

  // 2. Filter to 自定义 and open category menu from left badge
  await page.getByRole("button", { name: new RegExp(`^自定义 \\(`) }).click();
  const row = page.locator(".dict-row", { hasText: "云南省人民政府办公厅" });
  await row.waitFor({ timeout: 3000 });
  assert.match(await row.innerText(), /云南省政府办公厅/);

  const badgeBtn = row.locator('[data-testid="dict-cat-badge-btn"]');
  await badgeBtn.click();
  const menu = page.locator('[data-testid="dict-cat-menu"]');
  await menu.waitFor({ timeout: 2000 });
  assert.equal(
    await menu.locator('[data-testid="dict-cat-option-自"]').getAttribute("aria-checked"),
    "true"
  );
  await page.waitForTimeout(160);
  const badgeMenuBox = await menu.boundingBox();
  assert.ok(badgeMenuBox && badgeMenuBox.width <= 220, `menu too wide: ${JSON.stringify(badgeMenuBox)}`);
  await shot("01-badge-menu-open.png");

  // 3. Esc closes menu cleanly
  await page.keyboard.press("Escape");
  assert.equal(await menu.count(), 0);

  // 4. Re-open from left badge and switch to 单位（企）
  await badgeBtn.click();
  await menu.locator('[data-testid="dict-cat-option-企"]').click();
  assert.equal(await menu.count(), 0);
  assert.equal(await row.count(), 0, "row should leave 自定义 filter after recategorizing");
  assert.equal(await readPillCount("自定义"), initialSensCount);
  assert.equal(await readPillCount("单位"), initialOrgCount + 1);

  const notice = page.locator('[data-testid="dict-large-notice"]');
  await notice.waitFor({ timeout: 2000 });
  assert.match(await notice.innerText(), /已将「云南省人民政府办公厅」移至「单位（企）」/);
  await shot("02-moved-with-undo.png");
  console.log("PASS 点击左侧徽章改类成功，筛选列表移出并显示撤销提示");

  // 5. Undo restores category and alias
  await page.locator('[data-testid="dict-undo-category-btn"]').click();
  await row.waitFor({ timeout: 2000 });
  assert.equal(await readPillCount("自定义"), initialSensCount + 1);
  assert.equal(await readPillCount("单位"), initialOrgCount);
  assert.match(await row.innerText(), /云南省政府办公厅/);
  console.log("PASS 撤销改类成功，恢复原分类且保留简称");

  // 6. Open category menu from right placeholder preview → 〔自〕
  const previewBtn = row.locator('[data-testid="dict-cat-preview-btn"]');
  await previewBtn.click();
  await menu.waitFor({ timeout: 2000 });
  const menuBox = await menu.boundingBox();
  assert.ok(menuBox && menuBox.width <= 220, `preview menu too wide: ${JSON.stringify(menuBox)}`);
  assert.ok(menuBox.x >= 0 && menuBox.x + menuBox.width <= 1320, "menu should stay within viewport horizontally");
  await page.waitForTimeout(160);
  await shot("03-preview-menu-open.png");

  // Switch to 单位（企） via right preview menu
  await menu.locator('[data-testid="dict-cat-option-企"]').click();
  await page.getByRole("button", { name: new RegExp(`^单位 \\(`) }).click();
  const movedRow = page.locator(".dict-row", { hasText: "云南省人民政府办公厅" });
  await movedRow.waitFor({ timeout: 2000 });
  assert.match(await movedRow.locator('[data-testid="dict-cat-badge-btn"]').innerText(), /企/);
  assert.match(await movedRow.innerText(), /云南省政府办公厅/);
  await shot("04-moved-to-org-tab.png");

  // 7. Verify DSL text mode persisted properly (via 「更多 ▾」 menu)
  await page.locator('[data-testid="dict-more-menu-btn"]').click();
  await page.locator('[data-testid="dict-text-mode-btn"]').click();
  const dsl = await page.locator("textarea.editor-textarea").inputValue();
  assert.ok(
    dsl.includes("云南省人民政府办公厅 | 云南省政府办公厅 => 企"),
    `expected DSL line with alias and 企, got:\n${dsl}`
  );
  await page.locator('[data-testid="dict-return-visual-btn"]').click();
  console.log("PASS 点击右侧占位预览改类成功，简称与 DSL 文本模式均正确保存");

  // 8. Verify bottom-row menu stays inside viewport (flips upward when near bottom)
  await page.getByRole("button", { name: /^全部 \(/ }).click();
  await page.locator('[data-testid="dict-batch-paste-toggle-btn"]').click();
  const filler = Array.from({ length: 25 }, (_, i) => `测试边界机构${String(i + 1).padStart(2, "0")}`).join("\n");
  await page.locator(".batch-paste-box textarea").evaluate((el, text) => {
    el.value = text;
  }, filler);
  await page.getByRole("button", { name: "确认添加" }).click();
  await page.waitForTimeout(150);

  const paneBody = page.locator(".dict-grid > .pane").first().locator(".pane-body");
  await paneBody.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(100);
  const lastBadge = page.locator(".dict-row").last().locator('[data-testid="dict-cat-badge-btn"]');
  await lastBadge.click();
  await menu.waitFor({ timeout: 2000 });
  const bottomMenuBox = await menu.boundingBox();
  assert.ok(bottomMenuBox, "bottom menu should have bounding box");
  assert.ok(
    bottomMenuBox.y >= 0 && bottomMenuBox.y + bottomMenuBox.height <= 871,
    `bottom menu clipped viewport: ${JSON.stringify(bottomMenuBox)}`
  );
  await page.waitForTimeout(160);
  await shot("05-bottom-row-menu-flip-up.png");
  console.log("PASS 底部行弹出菜单自动向上翻转，未被视口或滚动容器裁切");

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);
} finally {
  await browser?.close();
  vite.kill("SIGTERM");
}
