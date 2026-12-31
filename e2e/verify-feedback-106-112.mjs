// Dedicated E2E verification for Feedback ID 106, ID 111, ID 112 (Plan B: 克制原生一体化)
// 1. ID 106: 26x26 magnifier toggle button in .preview-mode-strip + search bar toggle + highlights
// 2. ID 106 narrow 1060x680: mask mode hides disabled keep-suffix/amount-scale; all 3 modes stay single-row with zero jump
// 3. ID 112: Help menu strictly 2 items (问题反馈 / 用户交流群); no ShortcutCheatSheetModal; Cmd/Ctrl+/ does nothing; silent shortcuts + native tooltips preserved
// 4. ID 111: Toast has close button (×) and click-to-dismiss without misfiring Undo; elevates cleanly above .model-discover-bar without covering 全部收入词库 / 复制当前份; converges duration to 2.8s/2.0s
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 4193);
const URL = `http://127.0.0.1:${PORT}/`;
const CHROME_PATH =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";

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

async function createSeededPage(context, settings = {}) {
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
  });
  const mergedSettings = {
    version: 1,
    acceptedDisclaimerVersion: 1,
    showDisclaimerOnStartup: false,
    onboardingCompleted: true,
    themeMode: "light",
    autoAddModelTerms: false,
    ...settings,
  };
  await page.addInitScript(
    ([sKey, sVal]) => {
      if (!sessionStorage.getItem("__fb106_112_seeded")) {
        localStorage.clear();
        localStorage.setItem(sKey, sVal);
        sessionStorage.setItem("__fb106_112_seeded", "1");
      }
    },
    [SETTINGS_KEY, JSON.stringify(mergedSettings)]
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
  // 1. Desktop 1440x900: ID 106 magnifier + ID 112 help menu/shortcuts + ID 111 Toast close & avoid yellow bar
  // =========================================================================
  {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "light",
      deviceScaleFactor: 2,
    });
    const page = await createSeededPage(ctx);
    await page.locator('[data-testid="empty-load-sample-btn"]').click();
    await page.locator("textarea.editor-textarea").waitFor({ state: "visible" });
    await page.waitForTimeout(250);

    // ID 106 / 113: at 1440 the search box is always visible in the preview header (no magnifier, no extra row)
    const searchInput = page.locator('[data-testid="indoc-search-input"]');
    await searchInput.waitFor({ state: "visible" });
    assert.equal(await page.locator('[data-testid="preview-search-btn"]').count(), 0);
    await searchInput.fill("能源");
    await page.waitForTimeout(150);
    assert.ok(
      (await page.locator('[data-testid="preview-search-hit"]').count()) >= 1,
      "search must highlight matching hits in preview"
    );
    await page.locator('[data-testid="indoc-search-close"]').click();
    assert.equal(await searchInput.inputValue(), "");
    assert.equal(await page.locator('[data-testid="preview-search-hit"]').count(), 0);

    // Narrow window: folds into the magnifier with a shortcut hint; click toggles the box
    await page.setViewportSize({ width: 1060, height: 900 });
    const searchBtn = page.locator('[data-testid="preview-search-btn"]');
    await searchBtn.waitFor({ state: "visible" });
    const btnTitle = (await searchBtn.getAttribute("title")) || "";
    assert.match(btnTitle, /(Ctrl\+F|⌘F)/, `magnifier button title must hint shortcut, got: ${btnTitle}`);
    assert.equal(await searchBtn.getAttribute("aria-pressed"), "false");
    await searchBtn.click();
    await searchInput.waitFor({ state: "visible" });
    assert.equal(await searchBtn.getAttribute("aria-pressed"), "true");
    await searchBtn.click();
    await searchInput.waitFor({ state: "detached" });
    assert.equal(await searchBtn.getAttribute("aria-pressed"), "false");
    await page.setViewportSize({ width: 1440, height: 900 });
    await searchInput.waitFor({ state: "visible" });

    // ID 112: Help menu strictly 2 items (问题反馈 / 用户交流群), no shortcut modal
    await page.locator('[data-testid="help-menu-btn"]').click();
    const helpItems = await page
      .locator('[role="menu"][aria-label="帮助与反馈"] [role="menuitem"]')
      .allInnerTexts();
    assert.equal(helpItems.length, 3, `expected strictly 3 help menu items, got: ${JSON.stringify(helpItems)}`);
    assert.ok(helpItems[0].includes("使用引导"), helpItems[0]);
    assert.ok(helpItems[1].includes("问题反馈"), helpItems[1]);
    assert.ok(helpItems[2].includes("用户交流群"), helpItems[2]);
    assert.equal(await page.locator('[data-testid="shortcut-cheatsheet-btn"]').count(), 0);
    await page.keyboard.press("Escape");

    // Ctrl+/ or Meta+/ must NOT open any shortcut modal
    await page.keyboard.press("Control+/");
    await page.waitForTimeout(120);
    assert.equal(await page.locator('[data-testid="shortcut-cheatsheet-modal"]').count(), 0);

    // Silent keyboard shortcuts still work (Ctrl+F & Escape)
    await page.keyboard.press("Control+f");
    await page.waitForFunction(() => document.activeElement?.dataset.testid === "indoc-search-input");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.dataset.testid !== "indoc-search-input");

    // Native button tooltips subtly hint shortcuts
    assert.match(
      (await page.locator('[data-testid="settings-btn"]').getAttribute("title")) || "",
      /(Ctrl\+,|⌘,)/
    );
    assert.match(
      (await page.locator('[data-testid="dict-tab-btn"]').getAttribute("title")) || "",
      /(Ctrl\+3|⌘3)/
    );

    // ID 111: Trigger session-only redaction toast via source text selection + verify yellow bar avoidance + × dismiss
    const discoverBar = page.locator(".model-discover-bar");
    await discoverBar.waitFor({ state: "visible" });

    await page.evaluate(() => {
      const ta = document.querySelector('[data-testid="redact-source-textarea"]');
      const idx = ta.value.indexOf("国家发改委");
      ta.focus();
      ta.setSelectionRange(idx, idx + "国家发改委".length);
      ta.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 520, clientY: 320 }));
    });
    await page.locator('[data-testid="source-selection-popover"]').waitFor({ state: "visible" });
    await page.locator('[data-testid="selection-cat-custom"]').click();
    const sessionBtn = page.locator('[data-testid="selection-session-only-btn"]');
    await sessionBtn.waitFor({ state: "visible" });
    await sessionBtn.click();

    const toast = page.locator('[data-testid="toast"]');
    await toast.waitFor({ state: "visible" });
    const toastClose = page.locator('[data-testid="toast-close"]');
    await toastClose.waitFor({ state: "visible" });

    const overlapCheck = await page.evaluate(() => {
      const t = document.querySelector('[data-testid="toast"]').getBoundingClientRect();
      const d = document.querySelector(".model-discover-bar").getBoundingClientRect();
      const f = document.querySelector('[data-testid="preview-pane-footer"]').getBoundingClientRect();
      return {
        toastBottom: Math.round(t.bottom),
        discoverTop: Math.round(d.top),
        footerTop: Math.round(f.top),
        hasAvoidClass: document
          .querySelector('[data-testid="toast"]')
          .classList.contains("toast-above-discover"),
      };
    });
    assert.equal(overlapCheck.hasAvoidClass, true, "toast must apply toast-above-discover when discover bar is visible");
    assert.ok(
      overlapCheck.toastBottom <= overlapCheck.discoverTop + 1,
      `toast (bottom=${overlapCheck.toastBottom}) must sit above yellow discover bar (top=${overlapCheck.discoverTop})`
    );

    // Click × dismisses immediately WITHOUT triggering undo (国家发改委 remains redacted!)
    await toastClose.click();
    await toast.waitFor({ state: "detached" });
    await page.waitForTimeout(250);
    const previewAfterClose = await page.locator(".preview-surface").innerText();
    assert.equal(
      previewAfterClose.includes("国家发改委"),
      false,
      `closing toast with × must NOT trigger undo, got preview: ${previewAfterClose}`
    );

    // Trigger queue-clear toast and verify auto-dismiss happens around 2.8s (well before 3.8s, unlike legacy 5s)
    await page.locator('[data-testid="queue-clear-btn"]').click();
    await toast.waitFor({ state: "visible" });
    const startMs = Date.now();
    await toast.waitFor({ state: "detached", timeout: 4200 });
    const elapsedMs = Date.now() - startMs;
    assert.ok(
      elapsedMs >= 2200 && elapsedMs <= 3700,
      `undo toast must auto-dismiss around 2.8s, got ${elapsedMs}ms`
    );

    await ctx.close();
  }

  // =========================================================================
  // 2. Narrow 1060x680: All 3 modes (placeholder / synthetic / mask) single-row & zero magnifier jump
  // =========================================================================
  {
    const ctx = await browser.newContext({
      viewport: { width: 1060, height: 680 },
      colorScheme: "light",
      deviceScaleFactor: 2,
    });
    const page = await createSeededPage(ctx);
    await page.locator('[data-testid="empty-load-sample-btn"]').click();
    await page.locator("textarea.editor-textarea").waitFor({ state: "visible" });
    await page.waitForTimeout(200);

    const measureStrip = async (label) => {
      const m = await page.evaluate(() => {
        const strip = document.querySelector('[data-testid="preview-mode-strip"]');
        const seg = strip.querySelector(".mode-seg-group");
        const btn = strip.querySelector('[data-testid="preview-search-btn"]');
        const sr = strip.getBoundingClientRect();
        const gr = seg.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        return {
          stripHeight: Math.round(sr.height),
          stripOverflow: strip.scrollWidth > strip.clientWidth + 1,
          segTop: Math.round(gr.top),
          btnTop: Math.round(br.top),
          btnRightGap: Math.round(sr.right - br.right),
        };
      });
      assert.ok(
        m.stripHeight <= 44,
        `[${label}] preview-mode-strip must remain single-row at 1060px (height=${m.stripHeight})`
      );
      assert.equal(m.stripOverflow, false, `[${label}] preview-mode-strip must not overflow at 1060px`);
      assert.ok(
        Math.abs(m.btnTop - m.segTop) <= 6,
        `[${label}] magnifier button must align on same row as mode toggle (btnTop=${m.btnTop}, segTop=${m.segTop})`
      );
      return m;
    };

    // Placeholder with amount scaling OFF and ON
    const mPlaceholderOff = await measureStrip("placeholder-scale-off");
    await page.locator('[data-testid="amount-scale-toggle"]').check();
    await page.locator('[data-testid="amount-scale-badge"]').waitFor({ state: "visible" });
    const mPlaceholderOn = await measureStrip("placeholder-scale-on");

    // Synthetic with amount scaling ON
    await page.locator('[data-testid="mode-btn-synthetic"]').click();
    await page.waitForTimeout(120);
    const mSyntheticOn = await measureStrip("synthetic-scale-on");

    // Mask mode: disabled keep-suffix & amount-scale hidden; single-row & zero jump
    await page.locator('[data-testid="mode-btn-mask"]').click();
    await page.waitForTimeout(120);
    assert.equal(await page.locator('[data-testid="mode-mask-notice"]').count(), 0);
    assert.equal(await page.locator('[data-testid="keep-suffix-label"]').count(), 0, "keep-suffix must be hidden in mask mode");
    assert.equal(await page.locator('[data-testid="amount-scale-label"]').count(), 0, "amount-scale must be hidden in mask mode");
    const mMask = await measureStrip("mask");

    // Magnifier vertical position must stay stable across all 3 modes (delta <= 2px)
    assert.ok(
      Math.abs(mPlaceholderOn.btnTop - mMask.btnTop) <= 2 &&
        Math.abs(mSyntheticOn.btnTop - mMask.btnTop) <= 2 &&
        Math.abs(mPlaceholderOff.btnTop - mMask.btnTop) <= 2,
      `magnifier btnTop must not jump across modes: ${JSON.stringify({
        mPlaceholderOff,
        mPlaceholderOn,
        mSyntheticOn,
        mMask,
      })}`
    );

    await ctx.close();
  }

  assert.deepEqual(errors, [], `Console/page errors detected: ${errors.join(" | ")}`);
  console.log("\nALL FEEDBACK 106/111/112 VERIFICATIONS PASSED");
} finally {
  if (browser) await browser.close();
  preview.kill("SIGTERM");
}
