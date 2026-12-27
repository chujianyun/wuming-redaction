// 端到端验证「新手引导补充还原 + Windows 界面统一」（v0.3.40）：
// 1. 新用户 9 步引导：脱敏 4 / 还原 4 / 更多 1，章节标签、步骤计数、自动切页、高亮框与卡片不越界不遮挡
// 2. 帮助菜单「还原引导」：只走还原 4 步，结束后回到完整引导模式
// 3. 老用户一次性小红点：首次出现，点开帮助菜单后消失，刷新后不再出现
// 4. Windows 界面（?os=win）：中粗字重渲染为常规、弹窗大标题保留粗体、等宽字体、占位符内边距、窗口按钮
// 5. macOS 界面字重保持不变（500/600）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1461);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261219-onboarding-restore-win-ui"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const HINT_KEY = "wuming_redaction_restore_tour_seen_v1";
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
  hintSeen = true,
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
    ([sKey, sVal, hKey, seen]) => {
      if (!sessionStorage.getItem("__seeded")) {
        localStorage.setItem(sKey, sVal);
        if (seen) localStorage.setItem(hKey, "1");
        else localStorage.removeItem(hKey);
        sessionStorage.setItem("__seeded", "1");
      }
    },
    [SETTINGS_KEY, JSON.stringify(settings), HINT_KEY, hintSeen]
  );
  await page.goto(`http://127.0.0.1:${PORT}/${query}`, { waitUntil: "networkidle" });
  return { context, page };
}

async function shot(page, name, caption) {
  const file = path.join(OUT_DIR, name);
  await page.screenshot({ path: file });
  shots.push({ name, caption });
}

async function assertStep(page, { indicator, chapter, tab, fragments }) {
  const ind = page.locator('[data-testid="onboarding-step-indicator"]');
  await ind.waitFor({ state: "visible" });
  assert.equal((await ind.innerText()).trim(), indicator);
  await page.waitForTimeout(260);
  const chip = page.locator('[data-testid="onboarding-chapter"]');
  assert.equal((await chip.innerText()).trim(), chapter, `chapter chip at ${indicator}`);

  const activeTab = (await page.locator(".segmented .seg-btn.active span").first().innerText()).trim();
  assert.equal(activeTab, tab === "restore" ? "批量还原" : "批量脱敏", `active tab at ${indicator}`);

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

const FULL = [
  { indicator: "1 / 9", chapter: "脱敏 1/4", tab: "redact", fragments: ["导入待脱敏文档"] },
  { indicator: "2 / 9", chapter: "脱敏 2/4", tab: "redact", fragments: ["逐项规则"] },
  { indicator: "3 / 9", chapter: "脱敏 3/4", tab: "redact", fragments: ["划词补脱"] },
  { indicator: "4 / 9", chapter: "脱敏 4/4", tab: "redact", fragments: [".wmap", "口令"] },
  { indicator: "5 / 9", chapter: "还原 1/4", tab: "restore", fragments: ["批量还原", "原词不会离开电脑"] },
  { indicator: "6 / 9", chapter: "还原 2/4", tab: "restore", fragments: ["导入 AI 返回稿", "口令"] },
  { indicator: "7 / 9", chapter: "还原 3/4", tab: "restore", fragments: ["智能召回"] },
  { indicator: "8 / 9", chapter: "还原 4/4", tab: "restore", fragments: ["还有哪些没找到"] },
  { indicator: "9 / 9", chapter: "更多", tab: "redact", fragments: ["速还", "还原部分"] },
];

try {
  // ---------- 1. new-user full tour (light) ----------
  {
    const { context, page } = await openApp({
      settings: { version: 1, acceptedDisclaimerVersion: 0, onboardingCompleted: false },
      hintSeen: false,
    });
    await page.locator('[data-testid="disclaimer-accept-checkbox"]').check();
    await page.locator('[data-testid="disclaimer-accept-btn"]').click();
    const shotAt = { 0: ["01-full-step1.png", "第 1 步：脱敏章节起点（章节标签「脱敏 1/4」，进度点按章节分组）"],
      3: ["02-full-step4-export.png", "第 4 步：导出时说明 .wmap 还原钥匙与口令"],
      4: ["03-full-step5-switch-restore.png", "第 5 步：自动切到「批量还原」，章节标签变为绿色「还原 1/4」"],
      5: ["04-full-step6-restore-queue.png", "第 6 步：高亮待还原队列，讲导入 AI 返回稿与钥匙"],
      6: ["05-full-step7-restore-result.png", "第 7 步：高亮还原终稿，讲绿色回填与 AI 改写召回"],
      7: ["06-full-step8-restore-export.png", "第 8 步：高亮「批量导出还原终稿」，讲还原结果提示"],
      8: ["07-full-step9-more.png", "第 9 步：回到脱敏页，高亮右上角剪贴板速脱 / 词库 / 帮助"] };
    for (let i = 0; i < FULL.length; i++) {
      await assertStep(page, FULL[i]);
      if (shotAt[i]) await shot(page, ...shotAt[i]);
      if (i === 4) {
        // ArrowLeft returns to the redact chapter and the redact tab
        await page.keyboard.press("ArrowLeft");
        await assertStep(page, FULL[3]);
        await page.keyboard.press("ArrowRight");
        await assertStep(page, FULL[4]);
      }
      if (i < FULL.length - 1) await page.locator('[data-testid="onboarding-next"]').click();
    }
    assert.equal(await page.locator('[data-testid="onboarding-skip"]').count(), 0, "last step hides skip");
    await page.locator('[data-testid="onboarding-next"]').click();
    await page.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });
    // new users saw the whole tour, so no hint dot afterwards
    assert.equal(await page.locator('[data-testid="restore-tour-hint-dot"]').count(), 0, "no dot after full tour");
    await context.close();
  }

  // ---------- 2. restore-only tour from help menu (light + dark) ----------
  for (const scheme of ["light", "dark"]) {
    const { context, page } = await openApp({ colorScheme: scheme });
    await page.locator('[data-testid="help-menu-btn"]').click();
    const menuText = await page.locator('[role="menu"][aria-label="帮助与反馈"]').innerText();
    assert.ok(menuText.includes("完整 9 步") && menuText.includes("只看还原 4 步"), menuText);
    if (scheme === "light") await shot(page, "08-help-menu.png", "帮助菜单：新手引导「完整 9 步」+ 新增「还原引导 · 只看还原 4 步」");
    await page.locator('[data-testid="onboarding-restore-btn"]').click();
    const R = FULL.slice(4, 8).map((s, i) => ({ ...s, indicator: `${i + 1} / 4` }));
    for (let i = 0; i < R.length; i++) {
      await assertStep(page, R[i]);
      if (scheme === "dark" && i === 2) await shot(page, "09-restore-tour-dark.png", "深色模式：还原引导第 3 步（还原 3/4）");
      if (i < R.length - 1) await page.keyboard.press("ArrowRight");
    }
    await page.keyboard.press("ArrowRight");
    await page.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });
    // replaying the full tour afterwards goes back to 9 steps
    await page.locator('[data-testid="help-menu-btn"]').click();
    await page.locator('[data-testid="onboarding-replay-btn"]').click();
    await assertStep(page, FULL[0]);
    await page.keyboard.press("Escape");
    await context.close();
  }

  // ---------- 3. existing-user hint dot ----------
  {
    const { context, page } = await openApp({ hintSeen: false });
    const dot = page.locator('[data-testid="restore-tour-hint-dot"]');
    await dot.waitFor({ state: "visible" });
    assert.ok((await page.locator('[data-testid="help-menu-btn"]').getAttribute("aria-label")).includes("新增还原引导"));
    await page.locator(".titlebar-right").screenshot({ path: path.join(OUT_DIR, "10-hint-dot.png") });
    shots.push({ name: "10-hint-dot.png", caption: "老用户升级后：「?」右上角一次性小红点" });
    await page.locator('[data-testid="help-menu-btn"]').click();
    assert.equal(await dot.count(), 0, "dot disappears after opening help");
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator('[data-testid="restore-tour-hint-dot"]').count(), 0, "dot stays gone after reload");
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
    await page.locator('[data-testid="onboarding-replay-btn"]').click();
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
    await assertStep(page, FULL[5]);
    await shot(page, "13-win-dark-restore-step.png", "Windows 深色：完整引导第 6 步（还原 2/4）");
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
  console.log(`PASS: onboarding restore + Windows UI verified (${shots.length} screenshots in ${OUT_DIR})`);
} finally {
  await browser.close();
  vite.kill();
}
