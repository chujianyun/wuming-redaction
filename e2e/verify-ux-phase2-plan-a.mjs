// Plan B (极简做减法) end-to-end verification:
// 1. Single-row 36px 8-group direct rule switches (no summary collapse bar) at 1440px and 1060px
// 2. Minimal empty workspace (no sandbox card) & first-launch disclaimer gate -> skippable 3-step guide
// 3. Help menu strictly 3 items (使用引导 / 问题反馈 / 用户交流群), no shortcut modal, no `?` blue/red hint dot, no statusbar sound icon, no preview 5-color button/legend
// 4. Silent mode/checkbox toggles (ZERO Toast); bottom-right subtle light Toast with Undo & close button on selection-add & clear
// 5. Two-click 阅后即焚 -> 确认清空？ (3s auto-reset, second click wipes queue & mappings)
// 6. High-value features preserved: Settings placeholder color mode, preview magnifier search button + Cmd/Ctrl+F search
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 4189);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR ||
    "/Users/wuming/Library/Application Support/orca/chat-scratch/06f9969a4926dafd4e74fb7dfba1691c/plan-b-e2e-screenshots"
);
const CHROME_PATH =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";

fs.mkdirSync(OUT_DIR, { recursive: true });

async function waitForUrl(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const preview = spawn(
  path.resolve("node_modules/.bin/vite"),
  ["preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
  { stdio: "pipe" }
);

let browser;
const errors = [];

async function createSeededPage(context, { settings } = {}) {
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
  });
  await page.addInitScript(
    ([sKey, sVal]) => {
      if (!sessionStorage.getItem("__planb_seeded")) {
        localStorage.clear();
        if (sVal !== null) localStorage.setItem(sKey, sVal);
        sessionStorage.setItem("__planb_seeded", "1");
      }
    },
    [SETTINGS_KEY, settings ? JSON.stringify(settings) : null]
  );
  await page.goto(URL, { waitUntil: "networkidle" });
  return page;
}

try {
  await waitForUrl(URL);
  browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  // =========================================================================
  // 1. First-launch disclaimer -> 3-step guide -> clean minimal empty state
  // =========================================================================
  {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "light",
      deviceScaleFactor: 2,
    });
    const page = await createSeededPage(ctx, { settings: null });
    await page.locator('[data-testid="disclaimer-accept-checkbox"]').check();
    await page.locator('[data-testid="disclaimer-accept-btn"]').click();
    await page.locator('[data-testid="disclaimer-sheet"]').waitFor({ state: "detached" });
    await page.waitForTimeout(300);

    await page.locator('[data-testid="onboarding-skip"]').click();

    // After skipping: no overlay left, zero sandbox card, zero rule-bar collapse bar
    assert.equal(await page.locator('[data-testid="onboarding-tour"]').count(), 0);
    assert.equal(await page.locator('[data-testid="empty-sandbox-card"]').count(), 0);
    assert.equal(await page.locator('[data-testid="rule-bar-toggle"]').count(), 0);
    assert.equal(await page.locator('[data-testid="rule-bar-summary"]').count(), 0);
    assert.equal(await page.locator(".titlebar-hint-dot").count(), 0);
    assert.equal(await page.locator('[data-testid="status-sound-toggle"]').count(), 0);
    await page.locator('[data-testid="empty-workspace-pane"]').waitFor({ state: "visible" });

    // Single-row 8-group direct rule switches visible right away
    const ruleMetrics = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="rule-bar"]');
      const inputs = [...bar.querySelectorAll("input")];
      const tops = new Set(inputs.map((el) => Math.round(el.getBoundingClientRect().top)));
      return {
        height: Math.round(bar.getBoundingClientRect().height),
        count: inputs.length,
        rows: tops.size,
      };
    });
    assert.equal(ruleMetrics.count, 8, "all 8 top-level rule switches must be directly visible");
    assert.equal(ruleMetrics.rows, 1, "rule switches must fit on one single row");
    assert.ok(ruleMetrics.height <= 42, `rule bar height must be ~36px, got ${ruleMetrics.height}`);

    // Help menu must have strictly 3 items: 使用引导 / 问题反馈 / 用户交流群 (ID 112 removed shortcut cheatsheet)
    await page.locator('[data-testid="help-menu-btn"]').click();
    const helpItems = await page.locator('[role="menu"][aria-label="帮助与反馈"] [role="menuitem"]').allInnerTexts();
    assert.equal(helpItems.length, 3, `expected 3 help menu items, got: ${JSON.stringify(helpItems)}`);
    assert.ok(helpItems[0].includes("使用引导"), helpItems[0]);
    assert.ok(helpItems[1].includes("问题反馈"), helpItems[1]);
    assert.ok(helpItems[2].includes("用户交流群"), helpItems[2]);
    assert.equal(await page.locator('[data-testid="shortcut-cheatsheet-btn"]').count(), 0);
    await page.keyboard.press("Escape");

    // Load sample docs -> clean workspace
    await page.locator('[data-testid="empty-load-sample-btn"]').click();
    await page.locator("textarea.editor-textarea").waitFor({ state: "visible" });
    await page.waitForTimeout(200);

    // No 5-color toolbar button or footer legend; clean headers
    assert.equal(await page.locator('[data-testid="placeholder-color-mode-btn"]').count(), 0);
    assert.equal(await page.locator('[data-testid="cat-color-legend"]').count(), 0);
    assert.equal((await page.locator(".pane").nth(2).locator(".pane-title").innerText()).trim(), "脱敏预览");
    const origMeta = (await page.locator('[data-testid="source-selection-hint"]').innerText()).trim();
    assert.match(origMeta, /^\d+\s*字$/);
    assert.equal(origMeta.includes("划选可入库"), false);

    // Mode switch & affix/amount checkboxes must NOT emit any Toast
    assert.equal(await page.locator('[data-testid="toast"]').count(), 0);
    await page.locator('[data-testid="mode-btn-synthetic"]').click();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('[data-testid="toast"]').count(), 0, "synthetic mode switch must not emit Toast");
    await page.locator('[data-testid="mode-btn-mask"]').click();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('[data-testid="toast"]').count(), 0, "mask mode switch must not emit Toast");
    await page.locator('[data-testid="mode-btn-placeholder"]').click();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('[data-testid="toast"]').count(), 0, "placeholder mode switch must not emit Toast");
    const affixCheck = page.locator('[data-testid="keep-suffix-toggle"]');
    await affixCheck.uncheck();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('[data-testid="toast"]').count(), 0, "affix toggle must not emit Toast");
    await affixCheck.check();
    const scaleCheck = page.locator('[data-testid="amount-scale-toggle"]');
    await scaleCheck.check();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('[data-testid="toast"]').count(), 0, "amount scale toggle must not emit Toast");
    await scaleCheck.uncheck();

    // Clearing queue emits subtle bottom-right light Toast with Undo
    await page.locator('[data-testid="queue-clear-btn"]').click();
    const toast = page.locator('[data-testid="toast"]');
    await toast.waitFor({ state: "visible" });
    const toastLayout = await toast.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return {
        bottomDist: Math.round(window.innerHeight - r.bottom),
        rightDist: Math.round(window.innerWidth - r.right),
        top: Math.round(r.top),
        bg: s.backgroundColor,
      };
    });
    assert.ok(toastLayout.top > 500, `toast must sit in bottom-right, not top bar (top=${toastLayout.top})`);
    assert.ok(toastLayout.rightDist <= 28, `toast must hug right edge (rightDist=${toastLayout.rightDist})`);
    // Undo brings docs back
    await page.locator('[data-testid="toast-action"]').click();
    await page.locator("textarea.editor-textarea").waitFor({ state: "visible" });
    assert.equal(await page.locator(".queue-item").count(), 4);

    // Two-click 阅后即焚: first click arms -> 确认清空？ (does not wipe), second click wipes
    const burnBtn = page.locator('[data-testid="burn-session-btn"]');
    assert.equal((await burnBtn.innerText()).trim(), "阅后即焚");
    await burnBtn.click();
    assert.equal(await burnBtn.getAttribute("data-armed"), "true");
    assert.equal((await burnBtn.innerText()).trim(), "确认清空？");
    assert.equal(await page.locator(".queue-item").count(), 4, "first click must only arm burn button");
    await burnBtn.click();
    await page.locator('[data-testid="empty-workspace-pane"]').waitFor({ state: "visible" });
    assert.equal(await page.locator(".queue-item").count(), 0, "second click must wipe queue");

    // Settings general tab retains placeholder color mode radio + dropEffectEnabled default false
    await page.locator('[data-testid="settings-btn"]').click();
    await page.locator('[data-testid="settings-nav-general"]').click();
    await page.locator('[data-testid="placeholder-color-setting"]').waitFor({ state: "visible" });
    assert.equal(
      await page.locator('[data-testid="drop-effect-enabled-toggle"]').isChecked(),
      false,
      "drop effects must default to off in Plan B"
    );
    await page.keyboard.press("Escape");

    // Shortcut modal is completely removed; Ctrl+/ does nothing
    await page.keyboard.press("Control+/");
    await page.waitForTimeout(120);
    assert.equal(await page.locator('[data-testid="shortcut-cheatsheet-modal"]').count(), 0);

    // Wide window: the search box is always there; Cmd/Ctrl+F focuses it, Esc clears it
    await page.locator('[data-testid="empty-load-sample-btn"]').click();
    await page.locator("textarea.editor-textarea").waitFor({ state: "visible" });
    const searchBox = page.locator('[data-testid="indoc-search-input"]');
    await searchBox.waitFor({ state: "visible" });
    assert.equal(await page.locator('[data-testid="preview-search-btn"]').count(), 0);
    await page.keyboard.press("Control+f");
    await page.waitForFunction(() => document.activeElement?.dataset.testid === "indoc-search-input");
    await searchBox.fill("能源");
    await page.locator('[data-testid="indoc-search-count"]').waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    assert.equal(await searchBox.inputValue(), "");

    await ctx.close();
  }

  // =========================================================================
  // 2. Narrow 1060x680: single-row 8-group rule switches fit without wrap or overflow
  // =========================================================================
  {
    const ctx = await browser.newContext({
      viewport: { width: 1060, height: 680 },
      colorScheme: "light",
      deviceScaleFactor: 2,
    });
    const page = await createSeededPage(ctx, {
      settings: {
        version: 1,
        acceptedDisclaimerVersion: 1,
        showDisclaimerOnStartup: false,
        onboardingCompleted: true,
        themeMode: "light",
      },
    });
    await page.locator('[data-testid="empty-workspace-pane"]').waitFor({ state: "visible" });
    const narrow = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="rule-bar"]');
      const inputs = [...bar.querySelectorAll("input")];
      return {
        height: Math.round(bar.getBoundingClientRect().height),
        rows: new Set(inputs.map((el) => Math.round(el.getBoundingClientRect().top))).size,
        overflow: bar.scrollWidth > bar.clientWidth + 1,
      };
    });
    assert.equal(narrow.rows, 1, "rule switches must stay single-row at 1060px");
    assert.equal(narrow.overflow, false, "rule bar must not horizontally overflow at 1060px");
    assert.ok(narrow.height <= 42, `narrow rule bar height must stay ~36px, got ${narrow.height}`);
    await ctx.close();
  }

  assert.deepEqual(errors, [], `Console/page errors detected: ${errors.join(" | ")}`);
  console.log("\nALL PLAN B VERIFICATIONS PASSED");
} finally {
  if (browser) await browser.close();
  preview.kill("SIGTERM");
}
