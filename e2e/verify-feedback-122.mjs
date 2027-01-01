// 反馈 122：查到漏掉的词，点一下弹出现有操作窗，写明共几处并可直接「仅本次脱敏」。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1535);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = path.resolve(process.env.E2E_SCREENSHOT_DIR || path.join(os.tmpdir(), "wuming-feedback-122"));
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
fs.mkdirSync(OUT, { recursive: true });

const A = `关于采购的说明。
请集团行政部协助审核。行政部收到后，由行政部负责人签字。
联系人手机 13800000000，邮箱 demo@example.test。
青禾示例有限公司与OA平台、oa平台对接。
参考材料[2026]05710001，日期待定。
${"第一条 各部门按计划提交申请。\n".repeat(26)}最后请行政部归档。`;
const B = "补充通知：行政部已收到。";

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { stdio: "ignore" });
for (let i = 0; i < 80; i += 1) {
  try { if ((await fetch(URL)).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 250));
}
let passed = 0, failed = 0;
const step = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`PASS ${name}`); }
  catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 3).join(" | ").slice(0, 280)}`); }
};
const errors = [];
let browser;

async function open({ width = 1283, height = 820, win = false, dark = false, docs = [["示例一.txt", A], ["示例二.txt", B]], store = {} } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, ...(win ? { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36" } : {}) });
  const page = await ctx.newPage();
  page.setDefaultTimeout(3500);
  page.setDefaultNavigationTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(({ win, dark, store }) => {
    window.__copied = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.__copied.push(t); }, readText: async () => "" } });
    if (win) Object.defineProperty(navigator, "platform", { value: "Win32" });
    localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true, themeMode: dark ? "dark" : "light" }));
    for (const [k, v] of Object.entries(store)) localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }, { win, dark, store });
  await page.goto(URL, { waitUntil: "load", timeout: 30000 });
  await page.locator(".seg-btn").first().waitFor();
  await page.locator('.queue-pane input[accept]').setInputFiles(docs.map(([name, t]) => ({ name, mimeType: "text/plain", buffer: Buffer.from(t) })));
  await page.getByTestId("preview-mode-strip").waitFor();
  await page.waitForTimeout(400);
  const id = (t) => page.getByTestId(t);
  const a = {
    ctx, page, id,
    doc: async (n) => { await page.locator(".queue-item", { hasText: n }).click(); await page.waitForTimeout(250); },
    find: async (q) => {
      if (!(await id("indoc-search-input").count())) await id("preview-search-btn").click();
      await id("indoc-search-input").fill(q);
      await page.waitForTimeout(150);
    },
    hit: (i = 0) => id("preview-search-hit").nth(i),
    pop: id("preview-selection-popover"),
    count: () => id("indoc-search-count").innerText(),
    text: () => page.locator(".preview-surface").innerText(),
    scope: async () => (await id("selection-scope-text").textContent()).replace(/\s+/g, " ").trim(),
    settle: () => page.waitForTimeout(350),
    undo: async () => { await page.locator(".toast button", { hasText: "撤销" }).click(); await page.waitForTimeout(350); },
    shot: (n) => page.screenshot({ path: path.join(OUT, n) }),
    drag: async (loc) => {
      const r = await loc.boundingBox();
      await page.mouse.move(r.x + 1, r.y + r.height / 2); await page.mouse.down();
      await page.mouse.move(r.x + r.width - 1, r.y + r.height / 2, { steps: 6 }); await page.mouse.up();
      await page.waitForTimeout(150);
    },
  };
  await a.doc(docs[0][0].replace(/\..*/, ""));
  return a;
}
// 弹窗和下级菜单都在预览栏内，且不挡住点中的词。
const inside = async (a, sel, idx) => {
  const m = await a.page.evaluate(({ sel, idx }) => {
    const e = document.querySelector(sel), r = e.getBoundingClientRect(), p = e.closest(".pane").getBoundingClientRect();
    const h = idx === null ? null : document.querySelector(`[data-preview-match-idx="${idx}"]`).getBoundingClientRect();
    const head = e.closest(".pane").querySelector(".pane-header").getBoundingClientRect();
    return { ok: r.left >= p.left && r.right <= p.right && r.top >= head.bottom - 1 && r.bottom <= p.bottom, covers: h ? r.bottom > h.top + 1 && r.top < h.bottom - 1 && r.left < h.right && r.right > h.left : false, clip: [...e.querySelectorAll("button")].some((b) => b.scrollWidth > b.clientWidth + 1), box: [r.left - p.left, p.right - r.right, r.top - head.bottom, p.bottom - r.bottom].map(Math.round) };
  }, { sel, idx });
  assert.ok(m.ok && !m.covers && !m.clip, `${sel} ${JSON.stringify(m)}`);
};
const POP = '[data-testid="preview-selection-popover"]';

async function clicking() {
  const a = await open();
  await a.find("行政部");
  await step("命中看得出可以点：手形、提示、点线", async () => {
    const s = await a.hit().evaluate((e) => { const c = getComputedStyle(e); return [c.cursor, e.title, c.borderBottomStyle]; });
    assert.deepEqual(s, ["pointer", "点一下，设为脱敏词", "dotted"]);
  });
  await step("单击命中：弹出操作窗，写明是哪个词、共几处、本份几处", async () => {
    await a.hit(1).click();
    await a.pop.waitFor();
    assert.equal(await a.scope(), "「行政部」共 5 处 本份 4 处");
    assert.equal(await a.count(), "2/4");
    await a.settle();
    assert.equal(await a.pop.count(), 1, "弹窗不应自己消失");
    await a.shot("01-click.png");
  });
  await step("「仅本次脱敏」只有一个入口，不再藏在菜单里", async () => {
    assert.equal(await a.id("selection-session-only-btn").innerText(), "仅本次脱敏");
    await a.id("selection-cat-custom").click();
    assert.doesNotMatch(await a.id("selection-custom-menu").innerText(), /仅本次/);
    await a.shot("02-menu.png");
    await a.id("selection-cat-custom").click();
  });
  await step("单击只打开窗口，不会直接脱敏；Esc 关闭且保留查的词", async () => {
    assert.equal((await a.text()).split("行政部").length - 1, 4);
    await a.page.keyboard.press("Escape");
    assert.equal(await a.pop.count(), 0);
    assert.equal(await a.id("indoc-search-input").inputValue(), "行政部");
  });
  await step("点别处关闭", async () => {
    await a.hit().click(); await a.pop.waitFor();
    await a.page.locator(".preview-surface").click({ position: { x: 6, y: 6 } });
    await a.pop.waitFor({ state: "detached" });
  });
  await step("双击得到整个词，不是半个词", async () => {
    await a.hit().dblclick(); await a.settle();
    assert.equal(await a.pop.count(), 1);
    assert.match(await a.scope(), /^「行政部」/);
    await a.page.keyboard.press("Escape");
  });
  await step("仅本次脱敏：所有文件一起处理，数量与提示一致，撤销恢复", async () => {
    await a.hit().click();
    await a.id("selection-session-only-btn").click(); await a.settle();
    assert.equal(await a.count(), "0 命中");
    assert.match(await a.page.locator(".toast").innerText(), /已仅本次脱敏「行政部」，共 5 处/);
    assert.equal((await a.text()).split("〔临01〕").length - 1, 4);
    await a.shot("03-session-done.png");
    await a.doc("示例二");
    assert.match(await a.text(), /〔临01〕已收到/);
    await a.undo();
    assert.match(await a.text(), /行政部已收到/);
    await a.doc("示例一");
    assert.equal(await a.count(), "1/4");
  });
  await step("加入词库：提示共几处，撤销恢复", async () => {
    await a.hit().click();
    await a.id("selection-cat-企").click(); await a.settle();
    assert.equal(await a.count(), "0 命中");
    assert.match(await a.page.locator(".toast").innerText(), /已加入词库「行政部」，共 5 处/);
    await a.undo();
    assert.equal(await a.count(), "1/4");
  });
  await step("替换为：仍可用", async () => {
    await a.hit().click();
    await a.id("selection-cat-custom").click();
    await a.id("selection-replace-toggle-btn").click();
    await a.id("selection-replace-input").fill("综合部");
    await a.id("selection-replace-confirm-btn").click(); await a.settle();
    assert.equal((await a.text()).split("综合部").length - 1, 4);
    await a.undo();
  });
  await step("划词也显示同一行", async () => {
    await a.drag(a.hit());
    await a.pop.waitFor();
    assert.equal(await a.scope(), "「行政部」共 5 处 本份 4 处");
    await a.page.keyboard.press("Escape");
    await a.page.evaluate(() => getSelection().removeAllRanges());
  });
  await step("滚动预览会关闭弹窗", async () => {
    await a.hit().click(); await a.pop.waitFor();
    await a.page.locator(".preview-surface").hover({ position: { x: 20, y: 300 } });
    await a.page.mouse.wheel(0, 200);
    await a.pop.waitFor({ state: "detached" });
  });
  await a.ctx.close();
}

async function edges() {
  const a = await open();
  await step("命中在占位符里：仍弹出核对窗", async () => {
    await a.find("号01");
    assert.notEqual(await a.hit().getAttribute("title"), "点一下，设为脱敏词");
    await a.hit().click();
    await a.id("token-inspector").waitFor();
    assert.equal(await a.pop.count(), 0);
    await a.page.keyboard.press("Escape"); await a.page.keyboard.press("Escape");
  });
  await step("大小写：按点中的实际文字处理，另一种写法留下", async () => {
    await a.find("oa");
    assert.equal(await a.count(), "1/2");
    await a.hit().click();
    assert.equal(await a.scope(), "「OA」共 1 处");
    await a.id("selection-session-only-btn").click(); await a.settle();
    assert.equal(await a.count(), "1/1");
    assert.equal(await a.hit().innerText(), "oa");
    await a.undo();
  });
  await step("数字夹在长数字里：说明只能用「自定义」，「仅本次」不可点", async () => {
    await a.find("0571");
    await a.hit().click();
    assert.equal(await a.scope(), "「0571」在长数字里，请用「自定义」");
    assert.equal(await a.id("selection-session-only-btn").isDisabled(), true);
    await a.id("selection-cat-custom").click();
    await a.id("selection-cat-自").click(); await a.settle();
    assert.equal(await a.count(), "0 命中");
    assert.match(await a.page.locator(".toast").innerText(), /已加入词库「0571」，共 1 处/);
    await a.undo();
  });
  await step("原文栏：单击不弹窗，划选弹窗并写明数量", async () => {
    await a.find("行政部");
    await a.id("indoc-search-scope-source").click(); await a.page.waitForTimeout(150);
    const m = a.page.locator("[data-source-match-idx]").first();
    const r = await m.boundingBox();
    await a.page.mouse.click(r.x + r.width / 2, r.y + r.height / 2); await a.page.waitForTimeout(200);
    assert.equal(await a.id("source-selection-popover").count(), 0);
    await a.drag(m);
    await a.id("source-selection-popover").waitFor();
    assert.equal(await a.scope(), "「行政部」共 5 处 本份 4 处");
    await a.page.keyboard.press("Escape");
  });
  await step("原文栏划选已脱敏的词：说明都已脱敏，不写 0 处", async () => {
    await a.find("13800000000");
    await a.id("indoc-search-scope-source").click(); await a.page.waitForTimeout(150);
    await a.drag(a.page.locator("[data-source-match-idx]").first());
    assert.equal(await a.scope(), "「13800000000」都已脱敏");
  });
  await a.ctx.close();

  const prof = (id, name, whitelist) => ({ version: 1, id, name, dictRaw: "", whitelist, updatedAt: "2026-12-31T00:00:00.000Z" });
  const w = await open({ store: { wuming_redaction_profiles_v1: { default: prof("default", "通用", ["行政部"]), p2: prof("p2", "合同", []) } } });
  await step("换用其他词库时，词在通用词库的白名单里：仍按写的数量脱敏，撤销后恢复白名单", async () => {
    await w.page.locator('[data-testid$="-switcher-trigger"]').first().click();
    await w.page.locator('[data-testid$="-option-p2"]').click();
    await w.settle();
    await w.find("行政部"); await w.hit().click();
    assert.match(await w.scope(), /共 5 处/);
    await w.id("selection-session-only-btn").click(); await w.settle();
    assert.equal(await w.count(), "0 命中");
    await w.undo();
    assert.equal(await w.count(), "1/4");
    const saved = await w.page.evaluate(() => JSON.parse(localStorage.getItem("wuming_redaction_profiles_v1")).default.whitelist);
    assert.deepEqual(saved, ["行政部"]);
  });
  await w.ctx.close();

  const long = "关于推进示例园区综合管理平台建设与后续维护工作的若干补充说明事项";
  const b = await open({ width: 1060, docs: [["长词.txt", `${long}。款项待定。`], ["空.txt", "无。"]] });
  await step("长词：省略显示，弹窗不变宽", async () => {
    await b.find(long);
    await b.hit().click(); await b.pop.waitFor();
    await inside(b, POP, 0);
    assert.ok((await b.pop.boundingBox()).width <= 380);
    assert.match(await b.scope(), /共 1 处/);
    assert.equal(await b.id("selection-scope-text").getAttribute("title").then((t) => t.includes(long)), true);
    assert.ok(await b.id("selection-scope-count").evaluate((e) => { const r = e.getBoundingClientRect(), p = e.parentElement.getBoundingClientRect(); return r.right <= p.right + 1 && r.width > 20; }), "数量不能被省略掉");
    await b.shot("04-long-1060.png");
  });
  await b.ctx.close();

  const c = await open({ docs: [["很多.txt", "行政部通知。".repeat(300)], ["二.txt", B]] });
  await step("很多处：一次全部处理", async () => {
    await c.find("行政部"); await c.hit().click();
    assert.equal(await c.scope(), "「行政部」共 301 处 本份 300 处");
    await c.id("selection-session-only-btn").click(); await c.page.waitForTimeout(700);
    assert.equal(await c.count(), "0 命中");
  });
  await c.ctx.close();

  const d = await open({ docs: [["忽略.txt", "手机 13800000000。编号 13800000000。"], ["二.txt", "无。"]] });
  await step("本次忽略过的词：可以重新点选脱敏", async () => {
    await d.page.locator(".preview-surface .tok").first().click();
    await d.id("inspector-ignore-once-btn").click(); await d.settle();
    await d.find("13800000000"); await d.hit().click();
    assert.equal(await d.scope(), "「13800000000」共 2 处");
    await d.id("selection-session-only-btn").click(); await d.settle();
    assert.equal(await d.count(), "0 命中");
  });
  await step("取消勾选的文件也会一起处理，数量照算", async () => {
    await d.ctx.close();
    const e = await open();
    await e.page.locator(".queue-item", { hasText: "示例二" }).locator('input[type="checkbox"]').uncheck();
    await e.find("行政部"); await e.hit().click();
    assert.equal(await e.scope(), "「行政部」共 5 处 本份 4 处");
    assert.match(await e.id("selection-scope-text").getAttribute("title"), /没有勾选/);
    await e.id("selection-session-only-btn").click(); await e.settle();
    await e.doc("示例二");
    assert.match(await e.text(), /〔临01〕已收到/);
    await e.ctx.close();
  });
}

async function keyboard() {
  const a = await open();
  const input = a.id("indoc-search-input");
  const focus = () => a.page.evaluate(() => document.activeElement?.dataset.testid);
  await a.find("行政部");
  await step("回车仍是下一处；Ctrl+回车对当前命中打开操作窗", async () => {
    await input.focus();
    for (let i = 0; i < 3; i += 1) await a.page.keyboard.press("Enter");
    assert.equal(await a.count(), "4/4");
    await a.page.keyboard.press("Control+Enter");
    await a.pop.waitFor(); await a.page.waitForTimeout(700);
    assert.equal(await a.pop.count(), 1, "滚动后弹窗应仍在");
    await inside(a, POP, 3);
    assert.equal(await focus(), "selection-session-only-btn");
    // Mac 版的引擎不会给脚本移动的焦点画 :focus-visible 框，所以要有单独的样式。
    assert.ok(await a.pop.evaluate((e) => e.classList.contains("via-keyboard")));
    assert.ok(await a.page.evaluate(() => [...document.styleSheets].flatMap((s) => [...s.cssRules]).some((r) => /via-keyboard button:focus(,|$)/.test(r.selectorText ?? "") && /2px/.test(r.cssText))));
    await a.shot("05-keyboard.png");
  });
  await step("方向键在按钮间移动，Esc 回到查词框且不清空", async () => {
    await a.page.keyboard.press("ArrowRight");
    assert.equal(await focus(), "selection-cat-custom");
    await a.page.keyboard.press("ArrowLeft");
    assert.equal(await focus(), "selection-session-only-btn");
    await a.page.keyboard.press("Escape");
    assert.equal(await a.pop.count(), 0);
    assert.equal(await focus(), "indoc-search-input");
    assert.equal(await input.inputValue(), "行政部");
  });
  await step("键盘确认后回到查词框", async () => {
    await a.page.keyboard.press("Control+Enter");
    await a.pop.waitFor();
    await a.page.keyboard.press("Enter"); await a.settle();
    assert.equal(await a.count(), "0 命中");
    assert.equal(await focus(), "indoc-search-input");
    await a.undo();
  });
  await step("联动滚动晚到时弹窗跟着词走，词移出视野才关闭", async () => {
    await a.find("通知"); await a.find("行政部"); await input.focus(); // 回到第 1 处
    assert.equal(await a.count(), "1/4");
    await a.settle();
    await a.page.keyboard.press("Control+Enter"); await a.pop.waitFor(); await a.settle();
    const move = (d) => a.page.evaluate((d) => { document.querySelector(".preview-surface").parentElement.scrollTop += d; }, d);
    await move(30); await a.settle();
    assert.equal(await a.pop.count(), 1, "挪动一点不应关闭");
    await inside(a, POP, 0);
    await move(400); await a.settle();
    assert.equal(await a.pop.count(), 0, "词移出视野后应关闭");
    await move(-600); await a.settle();
  });
  await step("输入法选字时不触发", async () => {
    await input.focus();
    await input.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true, bubbles: true });
    await a.page.waitForTimeout(150);
    assert.equal(await a.pop.count(), 0);
  });
  await step("当前命中在占位符里：Ctrl+回车打开核对窗", async () => {
    await a.find("号01"); await input.focus();
    await a.page.keyboard.press("Control+Enter");
    await a.id("token-inspector").waitFor();
  });
  await a.ctx.close();
}

async function layout(width, win, dark = false) {
  const tag = `${width} ${win ? "Windows" : "Mac"}${dark ? " 深色" : ""}`;
  const a = await open({ width, win, dark });
  await step(`${tag} 三种模式：每一处的弹窗和菜单都不越界、不挡词，都能脱敏`, async () => {
    for (const m of ["placeholder", "synthetic", "mask"]) {
      await a.id(`mode-btn-${m}`).click(); await a.settle();
      await a.find("行政部");
      for (let i = 0; i < 4; i += 1) {
        await a.hit(i).scrollIntoViewIfNeeded(); await a.page.waitForTimeout(120);
        await a.hit(i).click(); await a.pop.waitFor();
        await inside(a, POP, i);
        if (m === "placeholder" && i === 0) await a.shot(`10-${width}-${win ? "win" : "mac"}${dark ? "-dark" : ""}.png`);
        await a.id("selection-cat-custom").click();
        await inside(a, '[data-testid="selection-custom-menu"]', null);
        await a.id("selection-cat-more").click();
        await inside(a, '[data-testid="selection-more-menu"]', i);
        await a.page.keyboard.press("Escape");
      }
      await a.hit(0).scrollIntoViewIfNeeded(); await a.page.waitForTimeout(120);
      await a.hit(0).click();
      await a.id("selection-session-only-btn").click(); await a.settle();
      assert.ok(!(await a.text()).includes("行政部"), m);
      await a.undo();
      assert.equal((await a.text()).split("行政部").length - 1, 4, m);
    }
  });
  await a.ctx.close();
}

try {
  browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const run = (p) => p.catch((e) => { failed += 1; console.log("FAIL 分组中断", e.message.split("\n")[0]); });
  await Promise.all([clicking(), edges(), keyboard()].map(run));
  await Promise.all([layout(1060, false), layout(1060, true), layout(1283, false), layout(1283, true), layout(1283, false, true)].map(run));
  await step("没有页面报错", async () => assert.deepEqual(errors, []));
} finally {
  await browser?.close();
  vite.kill();
}
console.log(`\n通过 ${passed}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
