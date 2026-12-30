// Phase 2 Plan A end-to-end verification & screenshot capture:
// 1. Single-line 36px rule summary bar + expand/collapse persistence + narrow 1060x680 ellipsis & tooltip
// 2. Empty-state merged 3-line whitebox interactive sandbox card (real local engine, 4 states, rule linkage, zero pollution)
// 3. Inline 0-network whitebox strip + quick actions (load 4 samples, open SecurityWhiteboxPopover)
// 4. First-launch 3-step concise onboarding + Help menu full 9-step/quick 3-step/restore 4-step entries + zero-friction empty <-> 3-pane transition
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 4189);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR ||
    "/Users/wuming/Library/Application Support/orca/chat-scratch/c606e53e6994ed91d3abe7e759778941/phase2-plan-a-screenshots"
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

async function createSeededPage(
  context,
  { settings, ruleBarExpanded } = {}
) {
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
  // 1. Light 1440x900: Empty sandbox 4 states + rule linkage + zero pollution + SecurityWhiteboxPopover + loaded collapse/expand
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

    // Rule bar must default to collapsed (~36px single row)
    await page.locator('[data-testid="empty-sandbox-card"]').waitFor({ state: "visible" });
    assert.equal(
      await page.locator('[data-testid="rule-bar-toggle"]').getAttribute("aria-expanded"),
      "false"
    );
    assert.equal(await page.locator('[data-testid="rule-bar-expanded-panel"]').count(), 0);
    const barHeight = await page.locator('[data-testid="rule-bar-summary"]').evaluate((el) => el.offsetHeight);
    assert.ok(barHeight >= 32 && barHeight <= 42, `expected compact rule bar ~36px, got ${barHeight}px`);
    assert.equal(
      (await page.locator('[data-testid="rule-bar-enabled-count"]').innerText()).trim(),
      "24/25"
    );
    assert.equal(
      (await page.locator('[data-testid="rule-bar-off-summary"]').innerText()).trim(),
      "已关：公网 IPv4"
    );

    // Default sandbox state is placeholder
    await page.locator('[data-testid="sandbox-content-placeholder"]').waitFor({ state: "visible" });
    const phText = await page.locator('[data-testid="sandbox-content-placeholder"]').innerText();
    assert.ok(!phText.includes("海湾二期风电项目") && !phText.includes("13812345678") && !phText.includes("李明华"), phText);
    assert.ok(phText.includes("财务部"), "whitelisted 财务部 remains plain");
    const initialHitLabel = (await page.locator('[data-testid="sandbox-hit-count"]').innerText()).trim();
    assert.match(initialHitLabel, /识别 [6-9] 处敏感词/, initialHitLabel);
    assert.equal(
      (await page.locator('[data-testid="sandbox-outbound-badge"]').innerText()).trim(),
      "本机执行 · 外网请求 0 次"
    );
    assert.equal(
      (await page.locator('[data-testid="sandbox-disk-bytes"]').innerText()).trim(),
      "磁盘写入 0 字节"
    );
    assert.match(
      (await page.locator('[data-testid="sandbox-elapsed-ms"]').innerText()).trim(),
      /耗时 \d+ ms/
    );
    await snap(page, "02-light-1440-empty-placeholder.png", "浅色 1440x900 空态试玩卡 · 占位符脱敏");

    // Switch to 1. 看原文
    await page.locator('[data-testid="sandbox-step-raw"]').click();
    await page.locator('[data-testid="sandbox-content-raw"]').waitFor({ state: "visible" });
    await page.waitForTimeout(180);
    const rawText = await page.locator('[data-testid="sandbox-content-raw"]').innerText();
    assert.ok(rawText.includes("海湾二期风电项目") && rawText.includes("4850.5 万元") && rawText.includes("13812345678"));
    await snap(page, "01-light-1440-empty-raw.png", "浅色 1440x900 空态试玩卡 · 看原文");

    // Switch to 仿真替换
    await page.locator('[data-testid="sandbox-step-synthetic"]').click();
    await page.locator('[data-testid="sandbox-content-synthetic"]').waitFor({ state: "visible" });
    await page.waitForTimeout(180);
    const synText = await page.locator('[data-testid="sandbox-content-synthetic"]').innerText();
    assert.ok(!synText.includes("李明华") && !synText.includes("13812345678") && !synText.includes("〔人"), synText);
    await snap(page, "03-light-1440-empty-synthetic.png", "浅色 1440x900 空态试玩卡 · 仿真替换");

    // Switch back to placeholder then 3. 一键还原
    await page.locator('[data-testid="sandbox-step-placeholder"]').click();
    await page.locator('[data-testid="sandbox-step-restored"]').click();
    await page.locator('[data-testid="sandbox-content-restored"]').waitFor({ state: "visible" });
    await page.waitForTimeout(320);
    const restoredText = await page.locator('[data-testid="sandbox-content-restored"]').innerText();
    assert.ok(restoredText.includes("海湾二期风电项目") && restoredText.includes("华东能源集团有限公司") && restoredText.includes("13812345678"));
    assert.ok((await page.locator('[data-testid="sandbox-restored-token"]').count()) >= 6);
    await snap(page, "04-light-1440-empty-restored.png", "浅色 1440x900 空态试玩卡 · 一键还原");

    // Zero-pollution checks after all 4 sandbox states
    assert.equal(await page.locator(".queue-item").count(), 0, "sandbox must not add queue docs");
    const statusText = await page.locator(".statusbar").innerText();
    assert.ok(statusText.includes("共享映射：0 条"), `expected 0 mappings in statusbar, got: ${statusText}`);
    const badgeText = await page.locator(".segmented .seg-btn.active").innerText();
    assert.ok(badgeText.includes("0 份"), `expected 0 份 badge, got: ${badgeText}`);

    // Open SecurityWhiteboxPopover via sandbox button & confirm zero business telemetry pollution
    await page.locator('[data-testid="sandbox-open-whitebox-btn"]').click();
    await page.locator('[data-testid="security-whitebox-popover"]').waitFor({ state: "visible" });
    assert.equal((await page.locator('[data-testid="security-outbound-count"]').innerText()).trim(), "0 次");
    assert.equal((await page.locator('[data-testid="security-session-mappings"]').innerText()).trim(), "0 条 · 仅驻留内存");
    assert.equal((await page.locator('[data-testid="security-duration-label"]').innerText()).trim(), "尚无记录");
    await snap(page, "12-light-1440-empty-whitebox-popover.png", "浅色 1440x900 空态点击查看安全白盒明细（零污染验证）");
    await page.keyboard.press("Escape");
    await page.locator('[data-testid="security-whitebox-popover"]').waitFor({ state: "detached" });

    // Rule linkage on sandbox + expand/collapse persistence across reload
    await page.locator('[data-testid="sandbox-step-placeholder"]').click();
    await page.locator('[data-testid="rule-bar-toggle"]').click();
    await page.locator('[data-testid="rule-bar-expanded-panel"]').waitFor({ state: "visible" });
    await page.locator('[data-testid="rule-amount"] input').uncheck();
    await page.waitForTimeout(200);
    const phAfterAmountOff = await page.locator('[data-testid="sandbox-content-placeholder"]').innerText();
    assert.ok(phAfterAmountOff.includes("4850.5"), "disabling amount rule must live-update sandbox output");
    await page.locator('[data-testid="rule-amount"] input').check();
    await page.waitForTimeout(200);

    // Reload while expanded -> must stay expanded!
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(
      await page.locator('[data-testid="rule-bar-toggle"]').getAttribute("aria-expanded"),
      "true",
      "expanded rule bar preference must persist across reload"
    );
    await page.locator('[data-testid="rule-bar-expanded-panel"]').waitFor({ state: "visible" });

    // Collapse -> reload -> must stay collapsed!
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

    // Click "载入 4 份完整示例" from sandbox -> seamless switch to 3-pane workspace
    await page.locator('[data-testid="sandbox-load-sample-btn"]').click();
    await page.locator("textarea.editor-textarea").waitFor({ state: "visible" });
    assert.equal(await page.locator('[data-testid="empty-sandbox-card"]').count(), 0);
    assert.equal(await page.locator(".queue-item").count(), 4);
    await page.waitForTimeout(300);
    await snap(page, "10-light-1440-loaded-rules-collapsed.png", "浅色 1440x900 已载入文档 · 规则栏收起态");

    // Expand rule bar in loaded state
    await page.locator('[data-testid="rule-bar-toggle"]').click();
    await page.locator('[data-testid="rule-bar-expanded-panel"]').waitFor({ state: "visible" });
    await page.waitForTimeout(200);
    await snap(page, "11-light-1440-loaded-rules-expanded.png", "浅色 1440x900 已载入文档 · 规则栏展开态");

    // Clear queue -> naturally returns to empty sandbox card
    await page.locator('[data-testid="queue-clear-btn"]').click();
    await page.locator('[data-testid="empty-sandbox-card"]').waitFor({ state: "visible" });
    assert.equal(await page.locator(".queue-item").count(), 0);

    // Import real file directly from empty sandbox -> immediately enters 3-pane workspace
    await page.locator('input[type="file"]').first().setInputFiles([
      {
        name: "真实合同测试.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("甲方：华东能源集团有限公司，联系人：李明华，电话 13812345678。\n"),
      },
    ]);
    await page.locator("textarea.editor-textarea").waitFor({ state: "visible" });
    assert.equal(await page.locator(".queue-item").count(), 1);
    assert.equal(await page.locator('[data-testid="empty-sandbox-card"]').count(), 0);

    await ctx.close();
  }

  // =========================================================================
  // 2. Dark 1440x900: Empty sandbox card (placeholder & restored)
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
    await page.locator('[data-testid="sandbox-content-placeholder"]').waitFor({ state: "visible" });
    await page.waitForTimeout(200);
    await snap(page, "05-dark-1440-empty-placeholder.png", "深色 1440x900 空态试玩卡 · 占位符脱敏");

    await page.locator('[data-testid="sandbox-step-restored"]').click();
    await page.locator('[data-testid="sandbox-content-restored"]').waitFor({ state: "visible" });
    await page.waitForTimeout(320);
    await snap(page, "06-dark-1440-empty-restored.png", "深色 1440x900 空态试玩卡 · 一键还原");
    await ctx.close();
  }

  // =========================================================================
  // 3. Light 1060x680 (minimum width): Empty sandbox + long disabled summary ellipsis & tooltip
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
    await page.locator('[data-testid="sandbox-content-placeholder"]').waitFor({ state: "visible" });
    await page.waitForTimeout(200);

    const metrics = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="rule-bar-summary"]');
      const toggle = document.querySelector('[data-testid="rule-bar-toggle"]');
      const off = document.querySelector('[data-testid="rule-bar-off-summary"]');
      const right = document.querySelector(".rule-bar-right");
      const barR = bar.getBoundingClientRect();
      const togR = toggle.getBoundingClientRect();
      const offR = off.getBoundingClientRect();
      const rightR = right.getBoundingClientRect();
      return {
        barHeight: Math.round(barR.height),
        barOverflow: bar.scrollWidth > bar.clientWidth + 1,
        toggleRight: togR.right,
        offLeft: offR.left,
        offRight: offR.right,
        rightLeft: rightR.left,
        offTruncated: off.scrollWidth > off.clientWidth,
        offTitle: off.getAttribute("title") || "",
        offText: off.textContent || "",
      };
    });

    assert.ok(metrics.barHeight <= 42, `narrow rule bar must stay single-row (~36px), got ${metrics.barHeight}px`);
    assert.equal(metrics.barOverflow, false, "narrow rule bar must not horizontally overflow");
    assert.ok(metrics.offRight <= metrics.rightLeft + 1, "disabled summary must not overlap right meta controls");
    assert.equal(metrics.offTruncated, true, "long disabled rule list must cleanly truncate with ellipsis at 1060px");
    assert.ok(
      metrics.offTitle.includes("网址链接") &&
        metrics.offTitle.includes("密钥与凭证") &&
        metrics.offTitle.includes("车牌号") &&
        metrics.offTitle.includes("银行卡 / 对公账号"),
      metrics.offTitle
    );
    assert.equal((await page.locator('[data-testid="rule-bar-enabled-count"]').innerText()).trim(), "13/25");
    await snap(page, "07-light-1060-empty-rule-summary.png", "浅色 1060x680 最小宽度 · 空态试玩卡 + 单行长省略摘要");
    await ctx.close();
  }

  // =========================================================================
  // 4. Dark 1060x680 (minimum width): Loaded docs with rule bar collapsed & expanded
  // =========================================================================
  {
    const ctx = await browser.newContext({
      viewport: { width: 1060, height: 680 },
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
    await page.locator('[data-testid="sandbox-load-sample-btn"]').click();
    await page.locator("textarea.editor-textarea").waitFor({ state: "visible" });
    await page.waitForTimeout(300);
    await snap(page, "08-dark-1060-loaded-rules-collapsed.png", "深色 1060x680 最小宽度 · 已载入文档（规则栏收起态）");

    await page.locator('[data-testid="rule-bar-toggle"]').click();
    await page.locator('[data-testid="rule-bar-expanded-panel"]').waitFor({ state: "visible" });
    await page.waitForTimeout(200);
    const expandedRows = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="rule-bar-expanded-panel"]');
      const tops = [...panel.querySelectorAll("input")].map((el) => Math.round(el.getBoundingClientRect().top));
      return new Set(tops).size;
    });
    assert.equal(expandedRows, 1, "expanded 8-group rule switches should fit cleanly on 1 row at 1060px");
    await snap(page, "09-dark-1060-loaded-rules-expanded.png", "深色 1060x680 最小宽度 · 已载入文档（规则栏展开态）");
    await ctx.close();
  }

  // =========================================================================
  // 5. Light 1440x900: First-launch 3-step concise onboarding + Help menu full 9-step tour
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

    // Queue remains empty with sandbox card visible underneath!
    assert.equal(await page.locator(".queue-item").count(), 0);
    await page.locator('[data-testid="empty-sandbox-card"]').waitFor({ state: "visible" });

    await assertOnboardingStep(page, "1 / 3");
    await snap(page, "13-light-1440-onboarding-step1-of-3.png", "浅色 1440x900 首次启动 3 步精简引导 · 第 1/3 步");

    await page.locator('[data-testid="onboarding-next"]').click();
    await assertOnboardingStep(page, "2 / 3");
    await snap(page, "14-light-1440-onboarding-step2-of-3.png", "浅色 1440x900 首次启动 3 步精简引导 · 第 2/3 步");

    await page.locator('[data-testid="onboarding-next"]').click();
    await assertOnboardingStep(page, "3 / 3");
    await snap(page, "15-light-1440-onboarding-step3-of-3.png", "浅色 1440x900 首次启动 3 步精简引导 · 第 3/3 步");

    await page.locator('[data-testid="onboarding-next"]').click();
    await page.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });

    // Open ? Help menu and verify 3-step quick + 9-step full + 4-step restore entries
    await page.locator('[data-testid="help-menu-btn"]').click();
    const menu = page.locator('[role="menu"][aria-label="帮助与反馈"]');
    await menu.waitFor({ state: "visible" });
    const menuText = await menu.innerText();
    assert.ok(menuText.includes("精简 3 步") && menuText.includes("完整 9 步") && menuText.includes("只看还原 4 步"), menuText);
    await snap(page, "16-light-1440-help-menu-tours.png", "浅色 1440x900 帮助菜单 · 保留精简 3 步与完整 9 步引导入口");

    // Clicking full tour entry opens 1 / 9
    await page.locator('[data-testid="onboarding-replay-btn"]').click();
    await assertOnboardingStep(page, "1 / 9");
    await page.keyboard.press("Escape");
    await page.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });
    await ctx.close();
  }

  assert.deepEqual(errors, [], `Console/page errors detected: ${errors.join(" | ")}`);
  console.log(`\nALL PHASE 2 PLAN A VERIFICATIONS PASSED (${shots.length} screenshots saved to ${OUT_DIR})`);
} finally {
  if (browser) await browser.close();
  preview.kill("SIGTERM");
}
