// Verifies dictionary batch-delete safety, clear-all relocation into "更多 ▾",
// unambiguous confirmation copy, in-modal backup button, and undo recovery.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1437);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR =
  process.env.E2E_SCREENSHOT_DIR || path.resolve("docs/test-reports/20261217-dict-delete-safety");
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

  const readPillCount = async (label) => {
    const text = await page.getByRole("button", { name: new RegExp(`^${label} \\(`) }).innerText();
    const m = text.match(/\((\d+)\)/);
    assert.ok(m, `could not parse count from "${text}"`);
    return Number(m[1]);
  };

  // 1. Open Dict tab & import 60 address entries so total >= 50
  await page.locator('[data-testid="dict-tab-btn"]').click();
  const baseTotal = await readPillCount("全部");

  await page.getByRole("button", { name: "批量粘贴导入" }).click();
  await page.locator(".batch-paste-box select").selectOption("址");
  const lines = Array.from({ length: 60 }, (_, i) => `示例街道${i + 1}号`).join("\n");
  await page.locator(".batch-paste-box textarea").fill(lines);
  await page.getByRole("button", { name: "确认导入" }).click();
  await page.waitForTimeout(200);

  const afterImportTotal = await readPillCount("全部");
  assert.equal(afterImportTotal, baseTotal + 60);

  // 2. Unfiltered toolbar must NOT show 清空词库 even when total >= 50
  assert.equal(
    await page.locator('[data-testid="dict-batch-delete-btn"]').count(),
    0,
    "toolbar batch-delete button must stay hidden when unfiltered"
  );
  await shot("01-unfiltered-no-clear-btn.png");
  console.log("PASS 未筛选时工具栏不暴露「清空词库」（即使词条数 >= 50）");

  // 3. Open "更多 ▾" menu -> verify "清空全部词库" is tucked inside (and no filtered clear item yet)
  await page.getByRole("button", { name: "更多 ▾" }).click();
  const clearAllBtn = page.locator('[data-testid="dict-clear-all-btn"]');
  assert.ok(await clearAllBtn.isVisible(), "clear-all button must be visible inside 更多 menu");
  assert.match(await clearAllBtn.innerText(), new RegExp(`清空全部词库 \\(${afterImportTotal}\\)`));
  assert.equal(
    await page.locator('[data-testid="dict-clear-filtered-btn"]').count(),
    0,
    "filtered clear item must stay hidden when unfiltered"
  );
  await shot("02-more-menu-clear-all.png");
  console.log("PASS 「清空全部词库」已收进「更多 ▾」菜单危险区");

  // 4. Close menu, filter by 地址 -> toolbar stays single-line with NO batch-delete button;
  //    open 「更多 ▾」 -> shows dynamic 「清空「地址」词库 (N)」
  await page.getByRole("button", { name: /^地址 \(/ }).click();
  const addrCount = await readPillCount("地址");
  assert.equal(
    await page.locator('[data-testid="dict-batch-delete-btn"]').count(),
    0,
    "inline batch-delete button must be removed from .dict-toolbar even when filtered"
  );
  await page.getByRole("button", { name: "更多 ▾" }).click();
  const clearFilteredBtn = page.locator('[data-testid="dict-clear-filtered-btn"]');
  assert.ok(await clearFilteredBtn.isVisible(), "dynamic category clear item must appear in 更多 menu");
  assert.match(await clearFilteredBtn.innerText(), new RegExp(`清空「地址」词库 \\(${addrCount}\\)`));

  await clearFilteredBtn.click();
  const dialog = page.getByRole("dialog");
  const dialogText = await dialog.innerText();
  assert.ok(!dialogText.includes("立即保存到本机"), "ambiguous phrase 立即保存到本机 must be removed");
  assert.ok(dialogText.includes("其余分类词条不受影响"), "dialog should clarify remaining categories are untouched");
  assert.ok(dialogText.includes("撤销"), "dialog should mention undo");
  assert.ok(
    await page.locator('[data-testid="dict-batch-delete-backup-btn"]').isVisible(),
    "in-modal backup button must be visible"
  );
  await shot("03-filtered-delete-modal.png");
  console.log("PASS 分类清空入口已迁入「更多 ▾」，弹窗文案清晰、无歧义，且提供「先导出备份」");

  // 5. Confirm filtered delete -> undo restores all deleted entries
  await page.locator('[data-testid="dict-batch-delete-confirm-btn"]').click();
  await page.waitForTimeout(200);
  assert.equal(await readPillCount("地址"), 0);
  const undoBtn = page.locator('[data-testid="dict-undo-delete-btn"]');
  assert.ok(await undoBtn.isVisible(), "undo button must appear after batch delete");
  await shot("04-after-delete-with-undo.png");

  await undoBtn.click();
  await page.waitForTimeout(200);
  assert.equal(await readPillCount("地址"), addrCount);
  assert.equal(await readPillCount("全部"), afterImportTotal);
  console.log("PASS 筛选删除后可一键「撤销」完整恢复");

  // 6. Test clear-all modal & undo
  await page.getByRole("button", { name: "更多 ▾" }).click();
  await clearAllBtn.click();
  const clearDialogText = await page.getByRole("dialog").innerText();
  assert.ok(!clearDialogText.includes("立即保存到本机"));
  assert.match(clearDialogText, /确认清空全部词库/);
  await shot("05-clear-all-modal.png");

  await page.locator('[data-testid="dict-batch-delete-confirm-btn"]').click();
  await page.waitForTimeout(200);
  assert.equal(await readPillCount("全部"), 0);
  await page.locator('[data-testid="dict-undo-delete-btn"]').click();
  await page.waitForTimeout(200);
  assert.equal(await readPillCount("全部"), afterImportTotal);
  console.log("PASS 「清空当前词库」确认与一键「撤销」完整恢复");

  // 7. Verify reset-default modal copy
  await page.getByRole("button", { name: "更多 ▾" }).click();
  await page.getByRole("menuitem", { name: "恢复默认示例" }).click();
  const resetText = await page.getByRole("dialog").innerText();
  assert.ok(!resetText.includes("立即保存到本机"));
  assert.ok(resetText.includes("先导出备份"));
  await page.getByRole("button", { name: "取消" }).click();
  console.log("PASS 「恢复默认示例」弹窗文案已同步更新");

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);
} finally {
  await browser?.close();
  vite.kill();
}
