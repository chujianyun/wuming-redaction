// 反馈 117–121：还原页中栏底部不再有演示提示和「重置演示稿」，底部布局不留空白条；没有可用文件时「加载演示稿」如实提示。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { openRestoreDemo } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1533);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = path.resolve(process.env.E2E_SCREENSHOT_DIR || path.join(os.tmpdir(), "wuming-feedback-117-121"));
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
fs.mkdirSync(OUT, { recursive: true });

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { stdio: "ignore" });
for (let i = 0; i < 80; i += 1) {
  try { if ((await fetch(URL)).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 250));
}

let passed = 0, failed = 0;
const step = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`PASS ${name}`); }
  catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 3).join(" | ").slice(0, 260)}`); }
};
const errors = [];
let browser;

async function open(width, win) {
  const ctx = await browser.newContext({ viewport: { width, height: 820 }, ...(win ? { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36" } : {}) });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((win) => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {}, readText: async () => "" } });
    if (win) Object.defineProperty(navigator, "platform", { value: "Win32" });
    localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true, themeMode: "light", highlightRestored: true }));
  }, win);
  await page.goto(URL, { waitUntil: "load", timeout: 30000 });
  await page.locator(".seg-btn").first().waitFor();
  return { ctx, page, id: (t) => page.getByTestId(t), tab: (n) => page.locator(".seg-btn", { hasText: n }).click() };
}

const file = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
const clear = async (page) => { while (await page.locator(".queue-item .queue-remove").count()) await page.locator(".queue-item .queue-remove").first().click(); };

async function checkBottom(page, label) {
  await page.waitForTimeout(250);
  const m = await page.evaluate(() => {
    const right = document.querySelector('[data-tour="restore-result"]');
    const mid = right.previousElementSibling, left = mid.previousElementSibling;
    const box = (e) => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) }; };
    const foot = right.querySelector(".pane-footer");
    return {
      text: right.parentElement.innerText,
      left: box(left), mid: box(mid), right: box(right), foot: box(foot),
      leftBtn: box(left.querySelector('[data-testid="restore-batch-export-btn"]')), copyBtn: box(foot.querySelector("button")),
      midFoot: mid.querySelectorAll(".pane-footer").length,
      area: box(mid.querySelector("textarea")), last: box(mid.lastElementChild),
      heads: [mid, right].map((p) => box(p.querySelector(".pane-header"))),
      over: [mid, right, foot].some((e) => e.scrollWidth > e.clientWidth + 1),
      footClip: [...foot.querySelectorAll(".restore-legend,button")].some((e) => e.scrollWidth > e.clientWidth + 1),
    };
  });
  assert.doesNotMatch(m.text, /重置演示稿|自动召回|尝试把任意/, label);
  assert.equal(m.midFoot, 0, `${label} 中栏还留着底栏`);
  assert.equal(m.left.bottom, m.right.bottom, `${label} 左右两栏底边`);
  assert.equal(m.mid.bottom, m.right.bottom, `${label} 中右两栏底边`);
  assert.equal(m.foot.bottom, m.right.bottom, `${label} 右栏底栏`);
  assert.equal(m.last.bottom, m.mid.bottom, `${label} 中栏正文没有铺到底`);
  assert.ok(m.last.bottom - m.area.bottom <= 1, `${label} 中栏底部有空白条 ${JSON.stringify([m.last, m.area])}`);
  assert.deepEqual([m.heads[0].top, m.heads[0].h], [m.heads[1].top, m.heads[1].h], `${label} 标题行`);
  assert.ok(Math.abs((m.leftBtn.top + m.leftBtn.bottom) - (m.copyBtn.top + m.copyBtn.bottom)) <= 12, `${label} 左右按钮错位 ${JSON.stringify([m.leftBtn, m.copyBtn])}`);
  assert.ok(!m.over && !m.footClip, `${label} 内容溢出`);
}

async function layout(width, win) {
  const tag = `${width} ${win ? "Windows" : "Mac"}`;
  const a = await open(width, win);
  await a.tab("文档还原");
  const shot = (n) => a.page.screenshot({ path: path.join(OUT, `${width}-${win ? "win" : "mac"}-${n}.png`) });
  await step(`${tag} 空队列：没有提示和按钮，底部对齐`, async () => {
    if (win) assert.equal(await a.page.evaluate(() => document.body.dataset.os), "win");
    // v0.3.92 起空队列只有左栏和合并后的导入区，没有中右两栏和底栏。
    const m = await a.page.evaluate(() => {
      const pane = document.querySelector('[data-testid="restore-empty-workspace-pane"]');
      const left = document.querySelector(".queue-pane");
      return {
        text: pane.parentElement.innerText,
        foots: pane.parentElement.querySelectorAll(".pane-footer").length,
        bottoms: [left, pane].map((e) => Math.round(e.getBoundingClientRect().bottom)),
        over: pane.scrollWidth > pane.clientWidth + 1 || pane.scrollHeight > pane.clientHeight + 1,
      };
    });
    assert.doesNotMatch(m.text, /重置演示稿|自动召回|尝试把任意/);
    assert.equal(m.foots, 0, "空队列不应有底栏");
    assert.equal(m.bottoms[0], m.bottoms[1], "空队列左右底边");
    assert.ok(!m.over, "空队列内容溢出");
    assert.equal(await a.id("restore-load-demo-btn").isVisible(), true, "保留「加载演示稿」");
  });
  await shot("1-empty");
  await a.id("restore-file-input").setInputFiles(file("仿真稿.txt", "启明示例公司由林演示签署。"));
  await a.page.locator(".queue-item", { hasText: "仿真稿.txt" }).waitFor();
  await step(`${tag} 有文件、没有钥匙：底部对齐`, () => checkBottom(a.page, "有文件"));
  await shot("2-file");
  await clear(a.page);
  await a.tab("文档脱敏");
  await a.id("empty-load-sample-btn").click();
  await a.page.locator(".queue-item").first().waitFor();
  await a.page.waitForTimeout(500);
  await openRestoreDemo(a.page);
  await a.page.locator(".tok-fuzzy").first().waitFor();
  await step(`${tag} 有疑似改写：底部对齐，颜色说明不变`, async () => {
    await checkBottom(a.page, "疑似改写");
    const legend = await a.id("restore-legend").innerText();
    assert.match(legend, /已还原 \d+/);
    assert.match(legend, /疑似 \d+/);
  });
  await shot("3-fuzzy");
  await a.ctx.close();
}

async function demo() {
  const a = await open(1283, false);
  await a.tab("文档还原");
  await step("加载演示稿：没有勾选文件时说明原因，不再说已重置", async () => {
    await a.id("restore-load-demo-btn").click();
    await a.page.locator(".toast").waitFor();
    const text = await a.page.locator(".toast").innerText();
    assert.doesNotMatch(text, /已重置|已载入/);
    assert.match(text, /先在「文档脱敏」里勾选文件/);
    assert.equal(await a.page.locator(".queue-item").count(), 0);
    await a.page.screenshot({ path: path.join(OUT, "demo-none.png") });
  });
  await a.tab("文档脱敏");
  await a.page.locator('.queue-pane input[accept]').setInputFiles(file("示例.txt", "联系人手机 13800000000。"));
  await a.id("preview-mode-strip").waitFor();
  await a.page.waitForTimeout(400);
  await a.tab("文档还原");
  await step("加载演示稿：有勾选文件时载入并提示已载入", async () => {
    await a.id("restore-load-demo-btn").click();
    await a.page.locator(".toast", { hasText: "已载入演示稿" }).waitFor();
    assert.equal(await a.page.locator(".queue-item").count(), 1);
    assert.equal(await a.id("demo-reset-confirm").count(), 0);
  });
  await a.ctx.close();
}

try {
  browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const run = (p) => p.catch((e) => { failed += 1; console.log("FAIL 分组中断", e.message.split("\n")[0]); });
  await Promise.all([demo(), ...[1060, 1283].flatMap((w) => [layout(w, false), layout(w, true)])].map(run));
  await step("没有页面报错", async () => assert.deepEqual(errors, []));
} finally {
  await browser?.close();
  vite.kill();
}
console.log(`\n通过 ${passed}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
