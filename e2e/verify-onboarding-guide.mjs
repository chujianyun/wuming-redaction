// 首次使用引导（3 步高亮讲解）端到端验证：
// 1. 新用户：先免责声明，同意后出引导；走完、跳过、中途关软件后重启都不再弹
// 2. 老用户升级、重新确认声明：不弹
// 3. 问号菜单第一项重看；已有文件、还原稿和设置不变；从别的页面打开，结束后回到原页面
// 4. 键盘：Esc 退出、Tab 不跑出卡片、焦点归还、引导期间快捷键不生效
// 5. 高亮框对准目标：1320×840、1060×680、拖动缩放、深色、Windows 外观、队列很长
// 6. 其他弹窗出现时引导让位，关掉后继续
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1506);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = path.resolve(process.env.SCREENSHOT_DIR || path.join(os.tmpdir(), "wuming-onboarding-guide"));
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEY = "wuming_redaction_settings_v1";
const SEEN = { version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true };
fs.mkdirSync(OUT_DIR, { recursive: true });

const server = spawn(path.resolve("node_modules/.bin/vite"), ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { stdio: "ignore" });
const errors = [];
let browser;
let passed = 0;

async function open({ settings = null, width = 1320, height = 840, theme = "light", query = "" } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(URL + query, { waitUntil: "load" });
  await page.evaluate(([k, v]) => { localStorage.clear(); if (v) localStorage.setItem(k, JSON.stringify(v)); }, [KEY, settings]);
  await page.reload({ waitUntil: "networkidle" });
  await page.locator(".titlebar").waitFor();
  return { ctx, page };
}
const id = (page, t) => page.locator(`[data-testid="${t}"]`);
const saved = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || "null"), KEY);
const shot = (page, name) => page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
const step = async (page, n) => {
  await page.locator(`[data-testid="onboarding-step"]:text-is("${n}/3")`).waitFor({ timeout: 4000 });
};
const next = (page) => id(page, "onboarding-next").click();
async function accept(page) {
  await id(page, "disclaimer-accept-checkbox").check();
  await id(page, "disclaimer-accept-btn").click();
  await id(page, "disclaimer-sheet").waitFor({ state: "detached" });
}
async function reopen(page) {
  await id(page, "help-menu-btn").click();
  await id(page, "onboarding-open-btn").click();
  await step(page, 1);
}
async function aligned(page, label) {
  await page.waitForTimeout(120);
  const r = await page.evaluate(() => {
    const box = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
    const n = document.querySelector('[data-testid="onboarding-step"]').textContent[0];
    const sel = { 1: '[data-tour="import"]', 2: '[data-tour="export"]', 3: '[data-tour="nav-restore"]' }[n];
    return {
      t: box(document.querySelector(sel)),
      s: box(document.querySelector('[data-testid="onboarding-spotlight"]')),
      c: box(document.querySelector('[data-testid="onboarding-card"]')),
      w: innerWidth, h: innerHeight,
    };
  });
  const { t, s, c, w, h } = r;
  for (const k of ["l", "t", "r", "b"]) assert.ok(Math.abs(s[k] - t[k]) <= 8, `${label}: spotlight off target ${JSON.stringify(r)}`);
  assert.ok(s.l >= 0 && s.t >= 0 && s.r <= w && s.b <= h, `${label}: spotlight outside window ${JSON.stringify(r)}`);
  assert.ok(c.l >= 0 && c.t >= 0 && c.r <= w && c.b <= h, `${label}: card outside window ${JSON.stringify(r)}`);
  assert.ok(c.r <= t.l || c.l >= t.r || c.b <= t.t || c.t >= t.b, `${label}: card covers target ${JSON.stringify(r)}`);
}
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  for (let i = 0; i < 75; i++) { try { if ((await fetch(URL)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
  browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });

  await check("新用户：先免责声明，后引导；走完后重启不再弹", async () => {
    const { ctx, page } = await open();
    await id(page, "disclaimer-sheet").waitFor();
    assert.equal(await id(page, "onboarding-tour").count(), 0, "guide must wait for the disclaimer");
    assert.notEqual((await saved(page))?.onboardingCompleted, true);
    await shot(page, "01-先出免责声明");
    await accept(page);
    for (let n = 1; n <= 3; n++) {
      await step(page, n);
      await aligned(page, `first run step ${n}`);
      await shot(page, `0${n + 1}-首次引导-第${n}步`);
      await next(page);
    }
    await id(page, "onboarding-tour").waitFor({ state: "detached" });
    const s = await saved(page);
    assert.equal(s.onboardingCompleted, true);
    assert.equal(s.acceptedDisclaimerVersion, 1);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(300);
    assert.equal(await id(page, "onboarding-tour").count(), 0);
    assert.equal(await id(page, "disclaimer-sheet").count(), 0);
    await ctx.close();
  });

  for (const [name, leave] of [
    ["点「跳过」", (p) => id(p, "onboarding-skip").click()],
    ["按 Esc", (p) => p.keyboard.press("Escape")],
    ["中途直接关软件", async () => {}],
  ]) {
    await check(`新用户${name}，重启不再弹`, async () => {
      const { ctx, page } = await open();
      await accept(page);
      await step(page, 1);
      await next(page);
      await step(page, 2);
      await leave(page);
      await page.waitForTimeout(100);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForTimeout(300);
      assert.equal(await id(page, "onboarding-tour").count(), 0);
      await ctx.close();
    });
  }

  await check("老用户升级不弹；重新确认声明也不弹", async () => {
    for (const settings of [SEEN, { ...SEEN, onboardingCompleted: false }]) {
      const { ctx, page } = await open({ settings });
      await page.waitForTimeout(300);
      assert.equal(await id(page, "onboarding-tour").count(), 0);
      assert.equal(await page.locator(".titlebar-hint-dot").count(), 0);
      await ctx.close();
    }
    const { ctx, page } = await open({ settings: { ...SEEN, acceptedDisclaimerVersion: 0 } });
    await accept(page);
    await page.waitForTimeout(300);
    assert.equal(await id(page, "onboarding-tour").count(), 0);
    await ctx.close();
  });

  await check("问号菜单第一项重看；已有文件、还原稿、设置不变，结束后回到原页面", async () => {
    const { ctx, page } = await open({ settings: { ...SEEN, themeMode: "light", appendGuardPrompt: false } });
    await page.locator('.queue-pane input[accept]').setInputFiles({ name: "客户拜访.txt", mimeType: "text/plain", buffer: Buffer.from("联系人：周建国，电话 13900001234。") });
    await page.locator(".queue-item").waitFor();
    const source = page.locator("textarea.editor-textarea").first();
    await source.fill("联系人：周建国，电话 13900001234。补一句。");
    await page.waitForTimeout(400);
    await page.locator('.segmented button:has-text("文档还原")').click();
    await page.locator(".queue-item").first().waitFor();
    const restoreBefore = await page.locator(".queue-list").innerText();
    const before = await saved(page);

    await id(page, "help-menu-btn").click();
    const items = await page.locator('[role="menu"][aria-label="帮助与反馈"] [role="menuitem"]').allInnerTexts();
    assert.equal(items.length, 3);
    assert.match(items[0], /使用引导/);
    await shot(page, "05-问号菜单");
    await id(page, "onboarding-open-btn").click();
    for (let n = 1; n <= 3; n++) {
      await step(page, n);
      await aligned(page, `replay step ${n}`);
      if (n === 2) {
        assert.equal(await page.locator(".queue-item").count(), 1);
        await shot(page, "06-已有文件时重看");
      }
      await next(page);
    }
    await id(page, "onboarding-tour").waitFor({ state: "detached" });
    assert.equal(await page.locator(".queue-list").innerText(), restoreBefore, "must return to the restore page untouched");
    await page.locator('.segmented button:has-text("文档脱敏")').click();
    assert.equal(await source.inputValue(), "联系人：周建国，电话 13900001234。补一句。");
    assert.deepEqual(await saved(page), before, "replay must not change settings");
    await ctx.close();
  });

  await check("从词库页打开不会顺手生成还原演示稿", async () => {
    const { ctx, page } = await open({ settings: SEEN });
    await id(page, "empty-load-sample-btn").click();
    await page.locator(".queue-item").first().waitFor();
    await id(page, "dict-tab-btn").click();
    await reopen(page);
    await page.keyboard.press("Escape");
    assert.equal(await id(page, "dict-tab-btn").getAttribute("aria-pressed"), "true");
    assert.equal(await id(page, "restore-tab-badge").count(), 0);
    await ctx.close();
  });

  await check("键盘：焦点在卡片内循环，Esc 退出并归还焦点，快捷键不生效", async () => {
    const { ctx, page } = await open({ settings: SEEN });
    await reopen(page);
    const focus = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
    assert.equal(await focus(), "onboarding-next");
    await page.keyboard.press("Enter");
    await step(page, 2);
    assert.equal(await focus(), "onboarding-next");
    for (let i = 0; i < 7; i++) {
      await page.keyboard.press(i < 4 ? "Tab" : "Shift+Tab");
      assert.match((await focus()) ?? "", /^onboarding-(next|prev|skip)$/);
    }
    await id(page, "onboarding-prev").focus();
    await page.keyboard.press("Enter");
    await step(page, 1);
    assert.equal(await focus(), "onboarding-next", "focus must survive 上一步 disappearing");
    await page.keyboard.press("ControlOrMeta+2");
    await page.keyboard.press("ControlOrMeta+,");
    await step(page, 1);
    assert.equal(await page.locator(".sheet").count(), 0);
    await page.keyboard.press("Escape");
    await id(page, "onboarding-tour").waitFor({ state: "detached" });
    assert.equal(await focus(), "help-menu-btn");
    await ctx.close();
  });

  await check("高亮框跟随窗口缩放；最小窗口、深色、Windows 外观都对准", async () => {
    const { ctx, page } = await open({ settings: SEEN });
    await reopen(page);
    for (let n = 1; n <= 3; n++) {
      await step(page, n);
      for (const [width, height] of [[1700, 1000], [1060, 680], [1320, 840]]) {
        await page.setViewportSize({ width, height });
        await aligned(page, `resize ${width}x${height} step ${n}`);
      }
      if (n < 3) await next(page);
    }
    await ctx.close();
    for (const [name, o] of [["07-最小窗口", { width: 1060, height: 680 }], ["08-深色", { theme: "dark" }], ["09-Windows外观", { query: "?os=win", width: 1060, height: 680 }]]) {
      const v = await open({ settings: SEEN, ...o });
      await reopen(v.page);
      for (let n = 1; n <= 3; n++) {
        await step(v.page, n);
        await aligned(v.page, `${name} step ${n}`);
        await shot(v.page, `${name}-第${n}步`);
        if (n < 3) await next(v.page);
      }
      await v.ctx.close();
    }
  });

  await check("队列很长且滚到底时，第 1 步仍能看到导入区", async () => {
    const { ctx, page } = await open({ settings: SEEN, width: 1060, height: 680 });
    await page.locator('.queue-pane input[accept]').setInputFiles(
      Array.from({ length: 25 }, (_, i) => ({ name: `文件${i}.txt`, mimeType: "text/plain", buffer: Buffer.from("电话 13900001234") }))
    );
    await page.waitForFunction(() => document.querySelectorAll(".queue-item").length === 25);
    await page.locator(".queue-item").last().scrollIntoViewIfNeeded();
    await reopen(page);
    await aligned(page, "scrolled queue");
    assert.ok(await page.evaluate(() => document.querySelector('[data-tour="import"]').getBoundingClientRect().top > 80));
    await ctx.close();
  });

  await check("引导期间拖入文件照常导入，高亮框跟着变", async () => {
    const { ctx, page } = await open({ settings: SEEN });
    await reopen(page);
    await page.locator('.queue-pane input[accept]').setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("电话 13900001234") });
    await page.locator(".queue-item").waitFor();
    await aligned(page, "after import");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".queue-item").count(), 1);
    await ctx.close();
  });

  await check("其他弹窗出现时引导让位，关掉后从原来那步继续", async () => {
    const { ctx, page } = await open({ settings: SEEN });
    await reopen(page);
    await next(page);
    await step(page, 2);
    await id(page, "settings-btn").evaluate((b) => b.click());
    await page.locator(".sheet").waitFor();
    assert.equal(await id(page, "onboarding-tour").count(), 0);
    await page.keyboard.press("Escape");
    await step(page, 2);
    await ctx.close();
  });

  assert.deepEqual(errors, []);
  console.log(`\nALL ${passed} ONBOARDING GUIDE CHECKS PASSED -> ${OUT_DIR}`);
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
