// 顶部栏布局验收：左侧展示应用图标与名称，默认宽度下主切换居中，最小宽度下无重叠或裁切。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1433);
const OUT_DIR = path.resolve(process.env.SCREENSHOT_DIR || outDir("20261215-titlebar-brand-overlay"));
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEY = "wuming_redaction_settings_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const errors = [];

try {
  for (const [width, height, colorScheme, file, expectCentered] of [
    [1320, 800, "light", "01-layout-light.png", true],
    [1320, 800, "dark", "02-layout-dark.png", true],
    [1060, 680, "light", "03-layout-min-width.png", false],
  ]) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.addInitScript(
      ([key, value]) => localStorage.getItem(key) ?? localStorage.setItem(key, value),
      [KEY, JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true })]
    );
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "+ 空白" }).click();
    await page
      .locator("textarea.editor-textarea")
      .fill("联系人：李四，邮箱 new@example.com\n文本框：联系人：张伟，电话 13800000001\n已删除的修订：原电话 13900000002");
    await page.waitForTimeout(400);

    const metrics = await page.evaluate(() => {
      const header = document.querySelector(".titlebar")?.getBoundingClientRect();
      const left = document.querySelector(".titlebar-left")?.getBoundingClientRect();
      const brandMark = document.querySelector(".titlebar-left .brand-mark")?.getBoundingClientRect();
      const appTitle = document.querySelector(".titlebar-left .app-title");
      const nav = document.querySelector(".segmented")?.getBoundingClientRect();
      const right = document.querySelector(".titlebar-right")?.getBoundingClientRect();
      const rightBtns = Array.from(document.querySelectorAll(".titlebar-right button")).map((b) => ({
        text: b.textContent?.trim(),
        rect: b.getBoundingClientRect().toJSON(),
      }));
      return {
        header: header?.toJSON(),
        left: left?.toJSON(),
        brandMark: brandMark?.toJSON(),
        appTitleText: appTitle?.textContent?.trim(),
        appTitleRect: appTitle?.getBoundingClientRect().toJSON(),
        nav: nav?.toJSON(),
        right: right?.toJSON(),
        rightBtns,
      };
    });

    assert.ok(metrics.header && metrics.left && metrics.nav && metrics.right, "titlebar sections must exist");
    assert.ok(metrics.brandMark && metrics.brandMark.width >= 20, "brand mark must be visible");
    assert.equal(metrics.appTitleText, "悟鸣文档脱敏专家", "app title must be rendered in titlebar-left");
    assert.ok(metrics.appTitleRect.right < metrics.nav.left - 8, "brand title must not collide with nav");

    const headerCenter = metrics.header.left + metrics.header.width / 2;
    const navCenter = metrics.nav.left + metrics.nav.width / 2;
    if (expectCentered) {
      assert.ok(
        Math.abs(headerCenter - navCenter) <= 2,
        `segmented nav not centered at ${width}px: headerCenter=${headerCenter}, navCenter=${navCenter}`
      );
    }

    const firstRightBtn = metrics.rightBtns[0];
    const lastRightBtn = metrics.rightBtns[metrics.rightBtns.length - 1];
    assert.ok(firstRightBtn.rect.left > metrics.nav.right + 8, "right buttons must not collide with nav");
    assert.ok(lastRightBtn.rect.right <= metrics.header.right, "right buttons must not overflow header");

    for (const b of metrics.rightBtns) {
      assert.ok(b.rect.top >= metrics.header.top && b.rect.bottom <= metrics.header.bottom, `button clipped: ${b.text}`);
    }

    await page.screenshot({ path: path.join(OUT_DIR, file) });
    console.log(`PASS ${width}x${height} ${colorScheme} (center delta=${Math.abs(headerCenter - navCenter).toFixed(1)}px)`);
    await context.close();
  }

  assert.equal(errors.length, 0, `unexpected console/page errors: ${errors.join("; ")}`);
} finally {
  await browser.close();
  vite.kill();
}
