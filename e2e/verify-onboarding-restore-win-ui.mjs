// 端到端验证「使用引导 + Windows 界面统一」：
// 1. 新用户 3 步引导：步骤计数、始终停在脱敏页、高亮框与卡片不越界不遮挡
// 2. 帮助菜单只有一个引导入口，浅色和深色都能重看
// 3. 老用户没有小红点，也不自动弹引导
// 4. Windows 界面（?os=win）：中粗字重渲染为常规、弹窗大标题保留粗体、等宽字体、占位符内边距、窗口按钮
// 5. macOS 界面字重保持不变（500/600）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1461);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261219-onboarding-restore-win-ui")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const vite = spawn(path.resolve("node_modules/.bin/vite"), [
  "--host",
  "127.0.0.1",
  "--port",
  String(PORT),
  "--strictPort",
]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const errors = [];
const shots = [];

async function openApp({
  query = "",
  colorScheme = "light",
  settings = { version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true },
  width = 1320,
  height = 840,
} = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([sKey, sVal]) => {
      if (!sessionStorage.getItem("__seeded")) {
        localStorage.setItem(sKey, sVal);
        sessionStorage.setItem("__seeded", "1");
      }
    },
    [SETTINGS_KEY, JSON.stringify(settings)]
  );
  await page.goto(`http://127.0.0.1:${PORT}/${query}`, { waitUntil: "networkidle" });
  return { context, page };
}

async function shot(page, name, caption) {
  const file = path.join(OUT_DIR, name);
  await page.screenshot({ path: file });
  shots.push({ name, caption });
}

async function assertStep(page, { indicator, fragments }) {
  const ind = page.locator('[data-testid="onboarding-step"]');
  await ind.waitFor({ state: "visible" });
  assert.equal((await ind.innerText()).trim(), indicator);
  await page.waitForTimeout(260);
  const activeTab = (await page.locator(".segmented .seg-btn.active span").first().innerText()).trim();
  assert.equal(activeTab, "文档脱敏", `active tab at ${indicator}`);

  const card = page.locator('[data-testid="onboarding-card"]');
  const spot = page.locator('[data-testid="onboarding-spotlight"]');
  await spot.waitFor({ state: "visible" });
  const text = await card.innerText();
  for (const f of fragments) assert.ok(text.includes(f), `${indicator} missing "${f}":\n${text}`);

  const vp = page.viewportSize();
  const c = await card.boundingBox();
  const s = await spot.boundingBox();
  assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.width <= vp.width + 1 && c.y + c.height <= vp.height + 1, `card in viewport at ${indicator}`);
  const overlap =
    c.x < s.x + s.width - 2 && c.x + c.width > s.x + 2 && c.y < s.y + s.height - 2 && c.y + c.height > s.y + 2;
  assert.equal(overlap, false, `card must not cover spotlight at ${indicator}`);
  const btns = await card.locator("button").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
  for (const b of btns) {
    assert.ok(b.left >= c.x - 1 && b.right <= c.x + c.width + 1, `button overflow at ${indicator}`);
  }
}

const STEPS = [
  { indicator: "1/3", fragments: ["全程在本机离线处理，请放心使用。"] },
  { indicator: "2/3", fragments: ["原文件不动", "口令要记住"] },
  { indicator: "3/3", fragments: ["文档还原", "换回原词"] },
];

try {
  // ---------- 1. new-user guide (light) ----------
  {
    const { context, page } = await openApp({
      settings: { version: 1, acceptedDisclaimerVersion: 0, onboardingCompleted: false },
    });
    await page.locator('[data-testid="disclaimer-accept-checkbox"]').check();
    await page.locator('[data-testid="disclaimer-accept-btn"]').click();
    for (let i = 0; i < STEPS.length; i++) {
      await assertStep(page, STEPS[i]);
      await shot(page, `0${i + 1}-guide-step${i + 1}.png`, `首次引导第 ${i + 1} 步`);
      await page.locator('[data-testid="onboarding-next"]').click();
    }
    await page.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });
    await context.close();
  }

  // ---------- 2. single guide entry in help menu (light + dark) ----------
  for (const scheme of ["light", "dark"]) {
    const { context, page } = await openApp({ colorScheme: scheme });
    await page.locator('[data-testid="help-menu-btn"]').click();
    const menuText = await page.locator('[role="menu"][aria-label="帮助与反馈"]').innerText();
    assert.equal(menuText.match(/引导/g)?.length, 1, `exactly one guide entry: ${menuText}`);
    if (scheme === "light") await shot(page, "08-help-menu.png", "帮助菜单：使用引导");
    await page.locator('[data-testid="onboarding-open-btn"]').click();
    for (let i = 0; i < STEPS.length; i++) {
      await assertStep(page, STEPS[i]);
      if (scheme === "dark" && i === 2) await shot(page, "09-guide-dark.png", "深色模式：引导第 3 步");
      await page.locator('[data-testid="onboarding-next"]').click();
    }
    await page.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });
    await context.close();
  }

  // ---------- 3. existing user: no dot, no automatic guide ----------
  {
    const { context, page } = await openApp();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-testid="onboarding-tour"]').count(), 0);
    assert.equal(await page.locator('[data-testid="restore-tour-hint-dot"], .titlebar-hint-dot').count(), 0);
    await context.close();
  }

  // ---------- 4/5. Windows vs macOS typography & chrome ----------
  const probe = async (page) =>
    page.evaluate(() => {
      const w = (sel) => {
        const el = document.querySelector(sel);
        return el ? getComputedStyle(el).fontWeight : null;
      };
      const ctrl = document.querySelector(".win-window-controls");
      const btn = document.querySelector(".win-ctrl-btn");
      const tok = document.createElement("span");
      tok.className = "tok";
      tok.textContent = "〔区01〕";
      document.querySelector(".app-shell").appendChild(tok);
      return {
        paneTitle: w(".pane-title"),
        segActive: w(".seg-btn.active"),
        appTitle: w(".app-title"),
        mono: getComputedStyle(document.body).getPropertyValue("--font-mono").trim(),
        tokPadding: getComputedStyle(tok).paddingLeft,
        ctrlBorder: ctrl ? getComputedStyle(ctrl).borderLeftWidth : null,
        ctrlWidth: btn ? btn.getBoundingClientRect().width : null,
        _cleanup: tok.remove(),
      };
    });

  {
    const { context, page } = await openApp({ query: "?os=win" });
    const p = await probe(page);
    assert.equal(p.paneTitle, "400", "win pane title regular");
    assert.equal(p.segActive, "400", "win active tab regular");
    assert.equal(p.appTitle, "400", "win app title regular");
    assert.ok(p.mono.startsWith('"Cascadia Mono"'), `win mono: ${p.mono}`);
    assert.equal(p.tokPadding, "4px", "win tok padding");
    assert.equal(p.ctrlBorder, "0px", "no separator before window controls");
    assert.equal(Math.round(p.ctrlWidth), 46, "window control width");
    await page.locator('[data-testid="win-close-btn"], .win-ctrl-close').first().hover();
    await page.waitForTimeout(250);
    const closeBg = await page.locator(".win-ctrl-close").evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.equal(closeBg, "rgb(196, 43, 28)", "close hover red");
    await page.mouse.move(600, 400);
    await page.waitForTimeout(300);
    await shot(page, "11-win-light.png", "Windows 界面（?os=win，浅色）：中粗统一为常规，窗口按钮无分割线");
    // settings sheet heading keeps bold on Windows
    await page.locator('[data-testid="settings-btn"]').click();
    const sheetWeight = await page.locator(".sheet-header").first().evaluate((el) => getComputedStyle(el).fontWeight);
    assert.equal(sheetWeight, "700", "win sheet header bold");
    await shot(page, "12-win-settings.png", "Windows 偏好设置：弹窗大标题保留粗体，正文与导航为常规");
    await context.close();
  }
  {
    const { context, page } = await openApp({ query: "?os=win", colorScheme: "dark" });
    await page.locator('[data-testid="help-menu-btn"]').click();
    await page.locator('[data-testid="onboarding-open-btn"]').click();
    for (let i = 0; i < 2; i++) await page.locator('[data-testid="onboarding-next"]').click();
    await assertStep(page, STEPS[2]);
    await shot(page, "13-win-dark-guide.png", "Windows 深色：引导第 3 步");
    await context.close();
  }
  {
    const { context, page } = await openApp();
    const p = await probe(page);
    assert.equal(p.paneTitle, "600", "mac pane title stays semibold");
    assert.equal(p.segActive, "600", "mac active tab stays semibold");
    assert.ok(p.mono.startsWith('"SF Mono"'), `mac mono: ${p.mono}`);
    assert.equal(p.tokPadding, "5px", "mac tok padding unchanged");
    await shot(page, "14-mac-light.png", "macOS 界面：字重与占位符保持不变");
    await context.close();
  }

  assert.deepEqual(errors, [], `console/page errors: ${errors.join("; ")}`);
  fs.writeFileSync(path.join(OUT_DIR, "shots.json"), JSON.stringify(shots, null, 2));
  console.log(`PASS: onboarding guide + Windows UI verified (${shots.length} screenshots in ${OUT_DIR})`);
} finally {
  await browser.close();
  vite.kill();
}
