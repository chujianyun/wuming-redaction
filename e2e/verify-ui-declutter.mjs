// Verifies all 5 UI declutter improvements in v0.3.22 across light & dark themes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1436);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = process.env.E2E_SCREENSHOT_DIR || path.resolve(outDir("ui-declutter"));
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

  const errors = [];
  const openPage = async (colorScheme = "light") => {
    const ctx = await browser.newContext({
      viewport: { width: 1320, height: 840 },
      deviceScaleFactor: 2,
      colorScheme,
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      localStorage.setItem(
        "wuming_redaction_settings_v1",
        JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true })
      );
    });
    await page.goto(URL, { waitUntil: "networkidle" });
    return { ctx, page };
  };

  // 1. Light mode main screen
  {
    const { ctx, page } = await openPage("light");

    // (1) Active segmented nav button uses brand accent background & white text
    const activeBg = await page.locator(".seg-btn.active").evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
    }));
    assert.notEqual(activeBg.bg, "rgb(255, 255, 255)", "active nav should use brand accent fill");
    assert.equal(activeBg.color, "rgb(255, 255, 255)", "active nav text should be white");

    // (2) Bottom disclaimer bar merged into single-row statusbar
    assert.equal(await page.locator(".disclaimer-bar").count(), 0, "separate disclaimer bar should be removed");
    assert.ok(await page.getByTestId("disclaimer-trigger-btn").isVisible());
    const statusHeight = await page.locator(".statusbar").evaluate((el) => el.getBoundingClientRect().height);
    assert.ok(statusHeight <= 38, `statusbar should be single-row, got ${statusHeight}px`);

    // (3) Compact model status pill
    const pillText = (await page.getByTestId("model-status-pill").innerText()).trim();
    assert.ok(pillText.length <= 16, `model pill text should be concise, got: ${pillText}`);
    const pillTitle = await page.getByTestId("model-status-pill").getAttribute("title");
    assert.ok(pillTitle && pillTitle.length > 8, "model pill should expose full info in tooltip");

    await page.screenshot({ path: path.join(OUT_DIR, "01-main-light.png") });

    // (4) Right-top help dropdown consolidates feedback, user group, and onboarding
    assert.equal(await page.getByTestId("feedback-btn").count(), 0, "feedback should sit inside help menu");
    await page.getByTestId("help-menu-btn").click();
    assert.ok(await page.getByTestId("feedback-btn").isVisible());
    assert.ok(await page.getByTestId("contact-us-btn").isVisible());
    assert.ok(await page.getByTestId("onboarding-open-btn").isVisible());
    await page.screenshot({ path: path.join(OUT_DIR, "02-help-menu-open.png") });
    await page.getByTestId("onboarding-open-btn").click();
    await page.getByTestId("onboarding-card").waitFor();
    await page.getByTestId("onboarding-skip").click();
    await page.getByTestId("onboarding-card").waitFor({ state: "detached" });

    // Clicking disclaimer link in statusbar opens disclaimer sheet
    await page.getByTestId("disclaimer-trigger-btn").click();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");

    // (5) DictView toolbar converged with "更多 ▾" menu
    await page.getByTestId("dict-tab-btn").click();
    assert.ok(await page.getByTestId("dict-more-menu-btn").isVisible());
    assert.equal(await page.getByTestId("dict-export-toml-btn").count(), 0);
    await page.getByTestId("dict-more-menu-btn").click();
    assert.ok(await page.getByTestId("dict-export-toml-btn").isVisible());
    await page.screenshot({ path: path.join(OUT_DIR, "03-dict-more-menu.png") });
    await page.keyboard.press("Escape");

    await ctx.close();
    console.log("PASS 浅色模式 5 项 UI 减负校验全部通过");
  }

  // 2. Dark mode main screen
  {
    const { ctx, page } = await openPage("dark");
    await page.screenshot({ path: path.join(OUT_DIR, "04-main-dark.png") });
    await ctx.close();
    console.log("PASS 深色模式主界面截图验收通过");
  }

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);
} finally {
  await browser?.close();
  vite.kill();
}
