// Verifies:
// 1. Feedback #9: Dict search box relocated into .dict-pane-header without overlap,
//    single-line .dict-toolbar at resting state, clear button / Esc, text-mode hide, narrow viewport fit.
// 2. Feedback #10: Dragging mouse from inside modals (quick clipboard, feedback description & contact,
//    contact sheet, settings sheet, security whitebox popover) out onto the backdrop and releasing
//    does NOT dismiss the modal, while direct clicks on the backdrop still dismiss normally.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { openRestoreDemo, openTab } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1439);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR =
  process.env.E2E_SCREENSHOT_DIR ||
  path.resolve("docs/test-reports/20261217-dict-search-and-modal-drag");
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

  // ==================== PART 1: Feedback #9 (Dict Header Search) ====================
  await page.locator('[data-testid="dict-tab-btn"]').click();
  await page.waitForTimeout(200);

  const layout1320 = await page.evaluate(() => {
    const header = document.querySelector(".dict-pane-header");
    const title = header?.querySelector(".pane-title-group")?.getBoundingClientRect();
    const search = header?.querySelector('[data-testid="dict-search-input"]')?.getBoundingClientRect();
    const actions = header?.querySelector(".dict-pane-actions")?.getBoundingClientRect();
    const toolbar = document.querySelector(".dict-toolbar");
    const toolbarRect = toolbar?.getBoundingClientRect();
    const toolbarInputCount = toolbar?.querySelectorAll("input").length ?? -1;
    const pillTops = Array.from(document.querySelectorAll(".dict-toolbar .filter-pill")).map((el) =>
      Math.round(el.getBoundingClientRect().top)
    );
    return {
      headerHeight: Math.round(header?.getBoundingClientRect().height ?? 0),
      searchInHeader: Boolean(search),
      noOverlapLeft: Boolean(title && search && title.right <= search.left + 1),
      noOverlapRight: Boolean(search && actions && search.right <= actions.left + 1),
      searchWidth: Math.round(search?.width ?? 0),
      toolbarInputCount,
      toolbarHeight: Math.round(toolbarRect?.height ?? 0),
      toolbarLines: new Set(pillTops).size,
    };
  });
  console.log("Dict layout (1320px):", JSON.stringify(layout1320));
  assert.equal(layout1320.searchInHeader, true, "search input must live in .dict-pane-header");
  assert.equal(layout1320.noOverlapLeft, true, "search input must not overlap title group");
  assert.equal(layout1320.noOverlapRight, true, "search input must not overlap right actions");
  assert.ok(layout1320.searchWidth >= 140, `expected search width >= 140, got ${layout1320.searchWidth}`);
  assert.equal(layout1320.toolbarInputCount, 0, "no search input should remain in .dict-toolbar");
  assert.equal(layout1320.toolbarLines, 1, "filter pills must stay strictly single-line at 1320px");
  assert.ok(layout1320.toolbarHeight <= 48, `toolbar should stay single-line (<=48px), got ${layout1320.toolbarHeight}`);
  await shot("01-dict-header-search-1320.png");
  console.log("PASS #9: 搜索框位于顶栏空白处、无重叠，下方筛选栏收紧为严格单行");

  // Search filter + clear button + Esc clear
  const searchInput = page.locator('[data-testid="dict-search-input"]');
  const initialRowCount = await page.locator(".dict-row").count();
  assert.ok(initialRowCount > 0, "seed dict should have rows");
  await searchInput.fill("华东");
  await page.waitForTimeout(150);
  assert.ok(
    await page.locator('[data-testid="dict-search-clear-btn"]').isVisible(),
    "clear × button must appear when search has text"
  );
  await shot("02-dict-header-search-filtered.png");

  await page.locator('[data-testid="dict-search-clear-btn"]').click();
  await page.waitForTimeout(150);
  assert.equal(await searchInput.inputValue(), "");
  assert.equal(await page.locator(".dict-row").count(), initialRowCount);

  await searchInput.fill("测试Esc");
  await searchInput.press("Escape");
  assert.equal(await searchInput.inputValue(), "", "Escape should clear search input");

  // Text mode hides search input cleanly (moved into 「更多 ▾」 menu per feedback #49)
  await page.locator('[data-testid="dict-more-menu-btn"]').click();
  await page.locator('[data-testid="dict-text-mode-btn"]').click();
  assert.equal(await searchInput.count(), 0, "search input should hide in text mode");
  await page.locator('[data-testid="dict-return-visual-btn"]').click();
  assert.equal(await searchInput.count(), 1, "search input should return in visual mode");
  console.log("PASS #9: 搜索实时过滤、×/Esc 一键清空与文本模式自动隐藏均正常");

  // Narrow viewport 1040px fit check
  await page.setViewportSize({ width: 1040, height: 760 });
  await page.waitForTimeout(200);
  const layout1040 = await page.evaluate(() => {
    const header = document.querySelector(".dict-pane-header");
    const title = header?.querySelector(".pane-title-group")?.getBoundingClientRect();
    const search = header?.querySelector('[data-testid="dict-search-input"]')?.getBoundingClientRect();
    const actions = header?.querySelector(".dict-pane-actions")?.getBoundingClientRect();
    const headerRect = header?.getBoundingClientRect();
    return {
      headerHeight: Math.round(headerRect?.height ?? 0),
      noOverlapLeft: Boolean(title && search && title.right <= search.left + 1),
      noOverlapRight: Boolean(search && actions && search.right <= actions.left + 1),
      fitsInHeader: Boolean(headerRect && actions && actions.right <= headerRect.right + 1),
      searchWidth: Math.round(search?.width ?? 0),
    };
  });
  console.log("Dict layout (1040px):", JSON.stringify(layout1040));
  assert.equal(layout1040.noOverlapLeft, true, "1040px: search must not overlap title");
  assert.equal(layout1040.noOverlapRight, true, "1040px: search must not overlap actions");
  assert.equal(layout1040.fitsInHeader, true, "1040px: actions must not overflow header");
  assert.ok(layout1040.searchWidth >= 100, `1040px: searchWidth too small: ${layout1040.searchWidth}`);
  await shot("03-dict-header-search-narrow-1040.png");
  console.log("PASS #9: 1040px 窄窗下顶栏三段自适应收缩、无重叠无溢出");

  // ==================== PART 2: Feedback #10 (Modal Drag-Select Safe Dismiss) ====================
  await page.setViewportSize({ width: 1320, height: 871 });
  await page.waitForTimeout(150);

  const dragOutLeft = async (locator) => {
    const box = await locator.boundingBox();
    assert.ok(box, "target element must have boundingBox");
    const startX = box.x + Math.min(box.width - 14, Math.max(24, box.width * 0.78));
    const startY = box.y + Math.min(box.height - 10, Math.max(12, box.height * 0.45));
    await page.mouse.move(startX, startY);
    await page.mouse.down({ button: "left" });
    await page.mouse.move(12, startY, { steps: 10 });
    await page.mouse.up({ button: "left" });
    await page.waitForTimeout(150);
  };

  // 2.1 Restore export modal (the quick clipboard modal tested here was removed in v0.3.92, 9538764)
  await openTab(page, "文档脱敏");
  await page.getByTestId("load-sample-docs-btn").click();
  await page.locator(".preview-surface .tok").first().waitFor();
  await openRestoreDemo(page);
  await page.getByRole("button", { name: "全部文档一键确认" }).click();
  await page.locator('[data-testid="restore-batch-export-btn"]:enabled').click();
  const exportSheet = page.getByTestId("restore-export-sheet");
  await exportSheet.waitFor({ state: "visible" });
  await dragOutLeft(page.getByTestId("restore-export-status-banner"));
  assert.ok(await exportSheet.isVisible(), "RestoreExportSheet must stay open after dragging left onto backdrop");
  await shot("04-restore-export-after-drag-out.png");

  // Direct backdrop click still dismisses
  await page.getByTestId("restore-export-backdrop").click({ position: { x: 14, y: 14 } });
  await exportSheet.waitFor({ state: "hidden" });
  console.log("PASS #10: 导出还原终稿弹窗拖选滑出左边界不消失，直接轻点遮罩空白仍可关闭");

  // 2.2 Feedback Modal (both description textarea and contact input!)
  await page.locator('[data-testid="help-menu-btn"]').click();
  await page.locator('[data-testid="feedback-btn"]').click();
  const feedbackBackdrop = page.locator('[data-testid="feedback-backdrop"]');
  await feedbackBackdrop.waitFor({ state: "visible" });
  const fbTextarea = feedbackBackdrop.locator("textarea");
  const fbContactInput = feedbackBackdrop.locator('input[type="text"]');
  await fbTextarea.fill("测试从右往左拖选问题描述文字并滑出左边界松手");
  await fbContactInput.fill("820");

  await dragOutLeft(fbTextarea);
  assert.ok(await feedbackBackdrop.isVisible(), "FeedbackModal must stay open after dragging from description textarea");
  assert.equal(await fbTextarea.inputValue(), "测试从右往左拖选问题描述文字并滑出左边界松手", "textarea content must be preserved");

  await dragOutLeft(fbContactInput);
  assert.ok(await feedbackBackdrop.isVisible(), "FeedbackModal must stay open after dragging from contact input");
  assert.equal(await fbContactInput.inputValue(), "820");
  await shot("05-feedback-modal-after-drag-out.png");

  await feedbackBackdrop.click({ position: { x: 14, y: 14 } });
  await feedbackBackdrop.waitFor({ state: "hidden" });
  console.log("PASS #10: 问题反馈弹窗（问题描述框 + 联系方式框）拖选滑出不消失，轻点遮罩仍可关闭");

  // 2.3 Contact Modal
  await page.locator('[data-testid="help-menu-btn"]').click();
  await page.locator('[data-testid="contact-us-btn"]').click();
  const contactSheet = page.locator('[data-testid="contact-sheet"]');
  await contactSheet.waitFor({ state: "visible" });
  await dragOutLeft(contactSheet.locator(".contact-intro"));
  assert.ok(await contactSheet.isVisible(), "ContactSheet must stay open after dragging text out onto backdrop");
  await shot("06-contact-modal-after-drag-out.png");

  await page.locator('[data-testid="contact-backdrop"]').click({ position: { x: 14, y: 14 } });
  await contactSheet.waitFor({ state: "hidden" });
  console.log("PASS #10: 联系我们弹窗拖选滑出不消失，轻点遮罩仍可关闭");

  // 2.4 Settings Modal & Security Whitebox Popover
  await page.locator('[data-testid="settings-btn"]').click();
  const settingsSheet = page.locator(".settings-sheet");
  await settingsSheet.waitFor({ state: "visible" });
  await dragOutLeft(settingsSheet.locator(".sheet-header"));
  assert.ok(await settingsSheet.isVisible(), "SettingsSheet must stay open after dragging out onto backdrop");
  await page.locator(".sheet-backdrop").click({ position: { x: 14, y: 14 } });
  await settingsSheet.waitFor({ state: "hidden" });

  await page.locator('[data-testid="security-whitebox-trigger"]').click();
  const wbPopover = page.locator('[data-testid="security-whitebox-popover"]');
  await wbPopover.waitFor({ state: "visible" });
  await dragOutLeft(wbPopover.locator(".wb-title"));
  assert.ok(await wbPopover.isVisible(), "SecurityWhiteboxPopover must stay open after dragging out");
  await page.mouse.click(20, 120);
  await wbPopover.waitFor({ state: "hidden" });
  console.log("PASS #10: 偏好设置弹窗与底部安全白盒浮层均防拖出误关且外部轻点正常关闭");

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);
  console.log("ALL CHECKS PASSED!");
} finally {
  await browser?.close();
  vite.kill();
}
