// Phase 2 Plan A (minimal empty state) end-to-end verification:
// 1. Single-line 36px rule summary bar + expand/collapse persistence + narrow 1060x680 ellipsis & tooltip
// 2. Clean minimal empty workspace (no 5s sandbox card, drag-drop zone + sample loader, zero-friction empty <-> 3-pane transition)
// 3. First-launch 3-step concise onboarding auto-triggers cleanly over minimal empty state + Help menu retains quick/full/restore tours
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 4189);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR ||
    "/Users/wuming/Library/Application Support/orca/chat-scratch/06f9969a4926dafd4e74fb7dfba1691c/phase2-e2e-screenshots"
);
const CHROME_PATH =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const RULE_EXPANDED_KEY = "wuming_redaction_rule_bar_expanded_v1";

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
const shots = [];

async function snap(page, filename, label) {
  const fullPath = path.join(OUT_DIR, filename);
  await page.screenshot({ path: fullPath, fullPage: false });
  shots.push({ filename, fullPath, label });
  console.log(`SHOT ${filename} -> ${label}`);
}

async function createSeededPage(context, { settings, ruleBarExpanded } = {}) {
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
  });
  await page.addInitScript(
    ([sKey, sVal, rKey, rVal]) => {
      if (!sessionStorage.getItem("__phase2_seeded")) {
        localStorage.clear();
        if (sVal !== null) localStorage.setItem(sKey, sVal);
        if (rVal !== null) localStorage.setItem(rKey, rVal);
        sessionStorage.setItem("__phase2_seeded", "1");
      }
    },
    [
      SETTINGS_KEY,
      settings ? JSON.stringify(settings) : null,
      RULE_EXPANDED_KEY,
      ruleBarExpanded === undefined ? null : ruleBarExpanded ? "1" : "0",
    ]
  );
  await page.goto(URL, { waitUntil: "networkidle" });
  return page;
}

async function assertOnboardingStep(page, expectedIndicator) {
  const indicator = page.locator('[data-testid="onboarding-step-indicator"]');
  await indicator.waitFor({ state: "visible" });
  assert.equal((await indicator.innerText()).trim(), expectedIndicator);
  await page.waitForTimeout(260);
  const card = page.locator('[data-testid="onboarding-card"]');
  const spot = page.locator('[data-testid="onboarding-spotlight"]');
  await card.waitFor({ state: "visible" });
  await spot.waitFor({ state: "visible" });
  const vp = page.viewportSize();
  const c = await card.boundingBox();
  const s = await spot.boundingBox();
  assert.ok(c && s, `card/spotlight must exist at ${expectedIndicator}`);
  assert.ok(
    c.x >= 0 && c.y >= 0 && c.x + c.width <= vp.width + 1 && c.y + c.height <= vp.height + 1,
    `card inside viewport at ${expectedIndicator}`
  );
  const overlaps =
    c.x < s.x + s.width - 2 &&
    c.x + c.width > s.x + 2 &&
    c.y < s.y + s.height - 2 &&
    c.y + c.height > s.y + 2;
  assert.equal(overlaps, false, `card must not overlap spotlight at ${expectedIndicator}`);
}

try {
  await waitForUrl(URL);
  browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  // =========================================================================
  // 1. Light 1440x900: Minimal empty workspace + rule summary collapse/expand persistence + sample/file transitions
  // =========================================================================
  {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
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
        placeholderColorMode: "category",
      },
    });

    // Empty state must show clean empty-workspace-pane and ZERO sandbox card elements
    await page.locator('[data-testid="empty-workspace-pane"]').waitFor({ state: "visible" });
    await page.locator('[data-testid="empty-workspace-box"]').waitFor({ state: "visible" });
    assert.equal(await page.locator('[data-testid="empty-sandbox-card"]').count(), 0);
    assert.equal(await page.locator('[data-testid="sandbox-step-placeholder"]').count(), 0);
    const emptyText = await page.locator('[data-testid="empty-workspace-box"]').innerText();
    assert.ok(emptyText.includes("拖入文档即可开始脱敏"), emptyText);
    assert.ok(emptyText.includes("加载示例文档"), emptyText);

    // Rule bar must default to collapsed (~36px single row)
    assert.equal(
      await page.locator('[data-testid="rule-bar-toggle"]').getAttribute("aria-expanded"),
      "false"
    );
    assert.equal(await page.locator('[data-testid="rule-bar-expanded-panel"]').count(), 0);
    const barHeight = await page
      .locator('[data-testid="rule-bar-summary"]')
      .evaluate((el) => el.offsetHeight);
    assert.ok(barHeight >= 32 && barHeight <= 42, `expected compact rule bar ~36px, got ${barHeight}px`);
    assert.equal(
      (await page.locator('[data-testid="rule-bar-enabled-count"]').innerText()).trim(),
      "24/25"
    );
    assert.equal(
      (await page.locator('[data-testid="rule-bar-off-summary"]').innerText()).trim(),
      "已关：公网 IPv4"
    );
    await snap(page, "01-light-1440-minimal-empty.png", "浅色 1440x900 极简空态首屏");

    // Expand rule bar -> reload -> stays expanded; collapse -> reload -> stays collapsed
    await page.locator('[data-testid="rule-bar-toggle"]').click();
    await page.locator('[data-testid="rule-bar-expanded-panel"]').waitFor({ state: "visible" });
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(
      await page.locator('[data-testid="rule-bar-toggle"]').getAttribute("aria-expanded"),
      "true",
      "expanded rule bar preference must persist across reload"
    );
    await page.locator('[data-testid="rule-bar-toggle"]').click();
    assert.equal(
      await page.locator('[data-testid="rule-bar-toggle"]').getAttribute("aria-expanded"),
      "false"
    );
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(
      await page.locator('[data-testid="rule-bar-toggle"]').getAttribute("aria-expanded"),
      "false",
      "collapsed rule bar preference must persist across reload"
    );

    // Click "加载示例文档" in minimal empty state -> seamless switch to 3-pane workspace
    await page.locator('[data-testid="empty-load-sample-btn"]').click();
    await page.locator("textarea.editor-textarea").waitFor({ state: "visible" });
    assert.equal(await page.locator('[data-testid="empty-workspace-pane"]').count(), 0);
    assert.equal(await page.locator(".queue-item").count(), 4);
    await page.waitForTimeout(250);
    await snap(page, "02-light-1440-loaded-workspace.png", "浅色 1440x900 载入示例文档主工作区");

    // Clear queue -> returns to minimal empty state
    await page.locator('[data-testid="queue-clear-btn"]').click();
    await page.locator('[data-testid="empty-workspace-pane"]').waitFor({ state: "visible" });
    assert.equal(await page.locator(".queue-item").count(), 0);

    // Import real file -> enters 3-pane workspace
    await page.locator('input[type="file"]').first().setInputFiles([
      {
        name: "真实合同测试.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("甲方：华东能源集团有限公司，联系人：李明华，电话 13812345678。\n"),
      },
    ]);
    await page.locator("textarea.editor-textarea").waitFor({ state: "visible" });
    assert.equal(await page.locator(".queue-item").count(), 1);
    assert.equal(await page.locator('[data-testid="empty-workspace-pane"]').count(), 0);

    await ctx.close();
  }

  // =========================================================================
  // 2. Dark 1440x900: Minimal empty workspace
  // =========================================================================
  {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "dark",
      deviceScaleFactor: 2,
    });
    const page = await createSeededPage(ctx, {
      settings: {
        version: 1,
        acceptedDisclaimerVersion: 1,
        showDisclaimerOnStartup: false,
        onboardingCompleted: true,
        themeMode: "dark",
        placeholderColorMode: "category",
      },
    });
    await page.locator('[data-testid="empty-workspace-pane"]').waitFor({ state: "visible" });
    assert.equal(await page.locator('[data-testid="empty-sandbox-card"]').count(), 0);
    await snap(page, "03-dark-1440-minimal-empty.png", "深色 1440x900 极简空态首屏");
    await ctx.close();
  }

  // =========================================================================
  // 3. Light 1060x680 (minimum width): Minimal empty state + long disabled summary ellipsis & tooltip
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
        placeholderColorMode: "category",
        rules: {
          url: false,
          domain: false,
          ip: false,
          publicIp: false,
          secret: false,
          licensePlate: false,
          socialAccount: false,
          regionTown: false,
          regionAddress: false,
          passport: false,
          bankCard: false,
          creditCode: false,
        },
      },
    });
    await page.locator('[data-testid="empty-workspace-pane"]').waitFor({ state: "visible" });
    await page.waitForTimeout(150);

    const metrics = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="rule-bar-summary"]');
      const off = document.querySelector('[data-testid="rule-bar-off-summary"]');
      const right = document.querySelector(".rule-bar-right");
      const barR = bar.getBoundingClientRect();
      const offR = off.getBoundingClientRect();
      const rightR = right.getBoundingClientRect();
      return {
        barHeight: Math.round(barR.height),
        barOverflow: bar.scrollWidth > bar.clientWidth + 1,
        offRight: offR.right,
        rightLeft: rightR.left,
        offTruncated: off.scrollWidth > off.clientWidth,
        offTitle: off.getAttribute("title") || "",
      };
    });

    assert.ok(metrics.barHeight <= 42, `narrow rule bar must stay single-row (~36px), got ${metrics.barHeight}px`);
    assert.equal(metrics.barOverflow, false, "narrow rule bar must not horizontally overflow");
    assert.ok(metrics.offRight <= metrics.rightLeft + 1, "disabled summary must not overlap right meta controls");
    assert.equal(metrics.offTruncated, true, "long disabled rule list must cleanly truncate with ellipsis at 1060px");
    assert.ok(metrics.offTitle.includes("网址链接") && metrics.offTitle.includes("密钥与凭证"), metrics.offTitle);
    assert.equal((await page.locator('[data-testid="rule-bar-enabled-count"]').innerText()).trim(), "13/25");
    await ctx.close();
  }

  // =========================================================================
  // 4. Light 1440x900: First-launch 3-step concise onboarding + Help menu full 9-step tour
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

    // Queue remains empty with clean empty workspace pane underneath (no sandbox card)
    assert.equal(await page.locator(".queue-item").count(), 0);
    await page.locator('[data-testid="empty-workspace-pane"]').waitFor({ state: "visible" });
    assert.equal(await page.locator('[data-testid="empty-sandbox-card"]').count(), 0);

    await assertOnboardingStep(page, "1 / 3");
    await snap(page, "04-light-1440-onboarding-step1.png", "浅色 1440x900 首次启动 3 步引导 · 第 1/3 步");

    await page.locator('[data-testid="onboarding-next"]').click();
    await assertOnboardingStep(page, "2 / 3");

    await page.locator('[data-testid="onboarding-next"]').click();
    await assertOnboardingStep(page, "3 / 3");

    await page.locator('[data-testid="onboarding-next"]').click();
    await page.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });

    // Open ? Help menu and verify 3-step quick + 9-step full + 4-step restore entries
    await page.locator('[data-testid="help-menu-btn"]').click();
    const menu = page.locator('[role="menu"][aria-label="帮助与反馈"]');
    await menu.waitFor({ state: "visible" });
    const menuText = await menu.innerText();
    assert.ok(
      menuText.includes("精简 3 步") && menuText.includes("完整 9 步") && menuText.includes("只看还原 4 步"),
      menuText
    );

    // Clicking full tour entry opens 1 / 9 and step 3 highlights [data-tour="preview"] cleanly on empty state
    await page.locator('[data-testid="onboarding-replay-btn"]').click();
    await assertOnboardingStep(page, "1 / 9");
    await page.locator('[data-testid="onboarding-next"]').click();
    await assertOnboardingStep(page, "2 / 9");
    await page.locator('[data-testid="onboarding-next"]').click();
    await assertOnboardingStep(page, "3 / 9");
    await page.keyboard.press("Escape");
    await page.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });
    await ctx.close();
  }

  assert.deepEqual(errors, [], `Console/page errors detected: ${errors.join(" | ")}`);
  console.log(`\nALL MINIMAL EMPTY + ONBOARDING + RULE BAR VERIFICATIONS PASSED (${shots.length} screenshots)`);
} finally {
  if (browser) await browser.close();
  preview.kill("SIGTERM");
}
