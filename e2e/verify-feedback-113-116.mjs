// 反馈 113–116 与「重置演示稿」：还原页如实显示状态、掩码说明、常驻查词框、替换队列前先询问。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1531);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = path.resolve(process.env.E2E_SCREENSHOT_DIR || path.join(os.tmpdir(), "wuming-feedback-113-116"));
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
fs.mkdirSync(OUT, { recursive: true });

const KEY = [
  { token: "〔企01〕", orig: "青禾示例有限公司", category: "org", source: "dict" },
  { token: "〔人01〕", orig: "周示例", category: "person", source: "dict" },
];
const FAKE = "启明示例公司由林演示签署。";
const MODES = ["placeholder", "synthetic", "mask"];

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { stdio: "ignore" });
for (let i = 0; i < 80; i += 1) {
  try { if ((await fetch(URL)).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 250));
}

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push([true, name]); console.log(`PASS ${name}`); }
  catch (e) { results.push([false, name]); console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 3).join(" | ").slice(0, 260)}`); }
};
const errors = [];
let browser;

async function open({ width = 1283, height = 820, win = false, wmap = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, ...(win ? { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36" } : {}) });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(({ KEY, wmap, win }) => {
    // 只记录复制内容，不碰系统剪贴板。
    window.__copied = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.__copied.push(t); }, readText: async () => "" } });
    if (win) Object.defineProperty(navigator, "platform", { value: "Win32" });
    localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true, themeMode: "light", highlightRestored: true }));
    if (wmap) localStorage.setItem("wuming_redaction_mock_wmaps_v1", JSON.stringify([{ path: "/demo/A/key.wmap", fileName: "【勿发AI】还原钥匙.wmap", batchDir: "/demo/A", passphrase: "demo", mappings: KEY, tokens: ["企01", "人01"], docStems: [], modifiedAtMs: 1 }]));
  }, { KEY, wmap, win });
  await page.goto(URL, { waitUntil: "load" });
  await page.locator(".seg-btn").first().waitFor();
  const id = (t) => page.getByTestId(t);
  return {
    page, id, ctx,
    tab: (name) => page.locator(".seg-btn", { hasText: name }).click(),
    toast: async (text) => page.locator(".toast", { hasText: text }).waitFor(),
    copied: () => page.evaluate(() => window.__copied),
    clear: async () => { while (await page.locator(".queue-item .queue-remove").count()) await page.locator(".queue-item .queue-remove").first().click(); },
    // 脱敏页：只留一份指定内容的稿件。
    load: async (text) => {
      await page.locator('.queue-pane input[accept]').setInputFiles({ name: "示例.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
      await id("preview-mode-strip").waitFor();
      await page.waitForTimeout(350);
    },
    addRestore: async (name, text) => {
      await id("restore-file-input").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
      await page.locator(".queue-item", { hasText: name }).waitFor();
      await page.waitForTimeout(350);
    },
    shot: (n) => page.screenshot({ path: path.join(OUT, n) }),
  };
}

const legend = (page) => page.locator('[data-tour="restore-result"] .pane-footer').evaluate((f) => [...f.querySelectorAll(".tok-restored,.tok-fuzzy,.tok-unmatched")].map((e) => e.textContent));

async function restoreGroup() {
  const a = await open();
  await a.tab("批量还原");
  await step("116 无文件：底部没有颜色说明", async () => assert.deepEqual(await legend(a.page), []));
  await a.shot("01-restore-empty.png");
  await a.addRestore("仿真稿.txt", FAKE);
  await step("116 有文件无钥匙：底部没有颜色说明，状态条说明下一步", async () => {
    assert.deepEqual(await legend(a.page), []);
    assert.equal(await a.page.locator('[data-testid="restore-status"] > span').innerText(), "还没载入钥匙，载入后才能还原和导出。");
  });
  await a.shot("02-restore-no-key.png");
  await step("116 无钥匙的仿真稿：按钮和 Ctrl+E 都不能导出", async () => {
    await a.page.keyboard.press("Control+e");
    await a.page.waitForTimeout(400);
    assert.ok(!/已导出/.test(await a.page.locator("body").innerText()), "未还原的稿件被当成终稿导出");
    assert.equal(await a.id("restore-batch-export-btn").isDisabled(), true);
    await a.toast("还没载入钥匙");
  });
  await step("116 无钥匙的仿真稿：按钮和 Ctrl+Shift+C 都不能复制", async () => {
    await a.page.keyboard.press("Control+Shift+c");
    await a.page.waitForTimeout(200);
    assert.deepEqual(await a.copied(), []);
    assert.equal(await a.page.locator("button", { hasText: "复制当前终稿" }).isDisabled(), true);
  });
  await a.ctx.close();

  const b = await open({ wmap: true });
  await b.tab("批量还原");
  await b.addRestore("合同.txt", "甲方：〔企01〕，联系人：〔人01〕。");
  await step("116 有候选钥匙未输口令：底部没有绿色和黄色说明，不能导出", async () => {
    await b.id("restore-auto-wmap-bar").waitFor();
    assert.deepEqual(await legend(b.page), ["红色：没有匹配 2 处"]);
    assert.equal(await b.id("restore-batch-export-btn").isDisabled(), true);
  });
  await b.shot("03-restore-candidate-key.png");
  await b.id("restore-auto-wmap-unlock-btn").click();
  await b.page.locator('.sheet input[type="password"]').fill("demo");
  await b.id("passphrase-confirm-btn").click();
  await b.page.locator(".preview-surface .tok-restored").first().waitFor();
  await step("116 全部还原：说明与正文一致，导出和复制仍可用", async () => {
    assert.deepEqual(await legend(b.page), ["绿色：已还原 2 处"]);
    await b.page.keyboard.press("Control+Shift+c");
    await b.toast("已复制当前还原终稿");
    assert.deepEqual(await b.copied(), ["甲方：青禾示例有限公司，联系人：周示例。"]);
    await b.id("restore-batch-export-btn").click();
    await b.toast("已导出 1 份还原终稿");
  });
  await b.shot("04-restore-done.png");
  await step("116 关掉高亮原词：绿色说明一起消失", async () => {
    const box = b.page.locator("label", { hasText: "高亮原词" }).locator("input");
    await box.uncheck();
    assert.deepEqual(await legend(b.page), []);
    await box.check();
  });
  const ai = b.id("restore-ai-textarea");
  await step("116 部分还原：只有绿色说明", async () => {
    await ai.fill("甲方：〔企01〕，联系人待定。");
    await b.page.waitForTimeout(300);
    assert.deepEqual(await legend(b.page), ["绿色：已还原 1 处"]);
  });
  await step("116 有疑似改写：两种说明都在，复制时说明还有几处没还原", async () => {
    await ai.fill("甲方：[企01]，联系人：〔人01〕。");
    await b.page.waitForTimeout(300);
    assert.deepEqual(await legend(b.page), ["绿色：已还原 1 处", "黄色：疑似改写 1 处"]);
    await b.page.locator("button", { hasText: "复制当前终稿" }).click();
    await b.toast("已复制，其中 1 处还没还原");
  });
  await b.shot("05-restore-fuzzy.png");
  await step("116 有未匹配标记：导出提示如实说明", async () => {
    await ai.fill("甲方：〔企01〕，另有〔企88〕。");
    await b.page.waitForTimeout(300);
    await b.id("restore-batch-export-btn").click();
    await b.toast("已导出 1 份，还有 1 处标记没有还原");
  });
  await step("116 有钥匙但还原 0 处：可以导出，提示没有还原任何内容", async () => {
    await ai.fill(FAKE);
    await b.page.waitForTimeout(300);
    assert.deepEqual(await legend(b.page), []);
    await b.id("restore-batch-export-btn").click();
    await b.toast("已导出 1 份，其中 1 份没有还原任何内容");
  });
  await b.ctx.close();
}

async function demoGroup() {
  const a = await open();
  await a.load("联系人手机 13800000000。");
  await a.tab("批量还原");
  await a.clear();
  const names = () => a.page.locator(".queue-item-name").allInnerTexts();
  await step("重置演示稿：队列为空时直接载入，不询问", async () => {
    await a.id("restore-load-demo-btn").click();
    await a.page.locator(".queue-item").first().waitFor();
    assert.equal(await a.id("demo-reset-confirm").count(), 0);
  });
  await a.clear();
  await a.addRestore("我的稿件.txt", "甲方：〔企01〕。");
  const reset = () => a.page.locator("button", { hasText: "重置演示稿" }).click();
  await step("重置演示稿：队列里有稿件时先询问，取消后原样不动", async () => {
    await reset();
    await a.page.waitForTimeout(250);
    assert.deepEqual(await names(), ["我的稿件.txt"], "没有询问就替换了队列");
    await a.id("demo-reset-confirm").waitFor();
    await a.shot("06-demo-reset-confirm.png");
    await a.id("demo-reset-cancel-btn").click();
    await a.id("demo-reset-confirm").waitFor({ state: "detached" });
    assert.deepEqual(await names(), ["我的稿件.txt"]);
    assert.equal(await a.id("restore-ai-textarea").inputValue(), "甲方：〔企01〕。");
  });
  await step("重置演示稿：按 Esc 等于取消", async () => {
    await reset();
    await a.id("demo-reset-confirm").waitFor();
    await a.page.keyboard.press("Escape");
    await a.id("demo-reset-confirm").waitFor({ state: "detached" });
    assert.deepEqual(await names(), ["我的稿件.txt"]);
  });
  await step("导出弹窗的「去批量还原演示」同样先询问，取消后队列不动", async () => {
    await a.tab("批量脱敏");
    await a.page.locator("button", { hasText: "批量脱敏导出" }).click();
    await a.page.locator("button", { hasText: "去批量还原演示" }).click();
    await a.id("demo-reset-confirm").waitFor();
    await a.id("demo-reset-cancel-btn").click();
    await a.tab("批量还原");
    assert.deepEqual(await names(), ["我的稿件.txt"]);
  });
  await step("重置演示稿：确认后换成演示稿", async () => {
    await reset();
    await a.id("demo-reset-confirm-btn").click();
    await a.page.locator(".queue-item-name", { hasText: "示例" }).waitFor();
    assert.ok(!(await names()).includes("我的稿件.txt"));
  });
  await a.ctx.close();
  const b = await open();
  await b.tab("批量还原");
  await b.addRestore("我的稿件.txt", "甲方：〔企01〕。");
  await step("重置演示稿：没有可用演示稿时说明会清空，取消后不动", async () => {
    await b.page.locator("button", { hasText: "重置演示稿" }).click();
    await b.id("demo-reset-confirm").waitFor();
    assert.match(await b.id("demo-reset-confirm").innerText(), /清空/);
    await b.id("demo-reset-cancel-btn").click();
    assert.equal(await b.page.locator(".queue-item").count(), 1);
  });
  await b.ctx.close();
}

async function maskGroup() {
  const a = await open();
  await a.load("联系人手机 13800000000。");
  await a.id("mode-btn-mask").click();
  await a.page.waitForTimeout(300);
  await a.shot("07-mask-toolbar.png");
  await step("114/115 徽标去掉，意思并进按钮说明，不再举例", async () => {
    assert.ok(!(await a.id("preview-mode-strip").innerText()).includes("不生成"));
    const title = await a.id("mode-btn-mask").getAttribute("title");
    assert.match(title, /无法还原/);
    assert.match(title, /不生成还原钥匙/);
    assert.doesNotMatch(title, /张\*明|138\*|如 /);
  });
  await step("114/115 掩码模式复制后提示无法还原，其他模式不提示", async () => {
    await a.page.locator("button", { hasText: "复制当前份" }).click();
    await a.toast("已复制脱敏文本，这份内容无法还原");
    await a.id("mode-btn-placeholder").click();
    await a.page.waitForTimeout(300);
    await a.page.locator("button", { hasText: "复制当前份" }).click();
    await a.toast("已复制脱敏文本（附带防改写提示）");
    assert.ok(!(await a.page.locator(".toast").innerText()).includes("无法还原"));
    await a.id("mode-btn-mask").click();
    await a.page.waitForTimeout(300);
  });
  await step("114/115 导出前仍明确提醒无法还原", async () => {
    await a.page.locator("button", { hasText: "批量脱敏导出" }).click();
    const text = await a.id("export-mask-irreversible-notice").innerText();
    assert.match(text, /导出后无法还原/);
    assert.match(text, /请留好原文件/);
  });
  await a.shot("08-mask-export-notice.png");
  await a.ctx.close();
}

const TEXT = "联系人手机 13800000000，邮箱 demo@example.test。验收后付款，验收人另行通知。";
const layout = (page) => page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const strip = q('[data-testid="preview-mode-strip"]'), head = strip.parentElement.querySelector(".pane-header");
  const vis = (e) => Boolean(e && e.offsetParent), hr = head.getBoundingClientRect();
  const input = q('[data-testid="indoc-search-input"]');
  // 标题行里所有可见子元素都要在行内，且互不重叠。
  const boxes = [...head.querySelectorAll(".pane-title,input,button,.preview-header-right .pane-meta,.indoc-search-count")].filter(vis).map((e) => ({ t: e.textContent || e.tagName, r: e.getBoundingClientRect() })).sort((x, y) => x.r.left - y.r.left);
  const clash = [];
  boxes.forEach((b, i) => {
    if (b.r.right > hr.right + 0.5 || b.r.left < hr.left) clash.push(`${b.t} 超出标题行`);
    if (b.r.height > 34) clash.push(`${b.t} 折行`);
    if (i && b.r.left < boxes[i - 1].r.right - 1) clash.push(`${b.t} 与 ${boxes[i - 1].t} 重叠`);
  });
  return { headH: head.offsetHeight, stripH: strip.offsetHeight, stripOver: strip.scrollWidth > strip.clientWidth + 1, headOver: head.scrollWidth > head.clientWidth + 1, clash, input: vis(input), inputW: input ? Math.round(input.getBoundingClientRect().width) : 0, mag: vis(q('[data-testid="preview-search-btn"]')), extraRow: head.nextElementSibling !== strip || Boolean(strip.nextElementSibling?.matches(".indoc-search-bar")) };
});
const sane = (m, label) => {
  assert.deepEqual(m.clash, [], label);
  assert.ok(m.headH <= 41 && m.stripH <= 44 && !m.stripOver && !m.headOver && !m.extraRow, `${label} ${JSON.stringify(m)}`);
};

async function searchLayout(width, win) {
  const wide = width >= 1231, tag = `${width} ${win ? "Windows" : "Mac"}`;
  const a = await open({ width, win });
  await a.load(TEXT);
  await step(`113 ${tag} 三种模式：${wide ? "输入框常驻" : "收成放大镜"}，不折行`, async () => {
    if (win) assert.equal(await a.page.evaluate(() => document.body.dataset.os), "win");
    for (const m of MODES) {
      await a.id(`mode-btn-${m}`).click();
      if (m !== "mask" && !(await a.id("amount-scale-toggle").isChecked())) await a.id("amount-scale-toggle").check();
      await a.page.waitForTimeout(250);
      let r = await layout(a.page);
      sane(r, `${tag} ${m} 平时`);
      assert.deepEqual([r.input, r.mag], [wide, !wide], `${tag} ${m} ${JSON.stringify(r)}`);
      if (wide) assert.ok(r.inputW >= 110, `输入框太窄 ${r.inputW}`);
      if (!wide) await a.id("preview-search-btn").click();
      await a.id("indoc-search-input").fill("验收");
      await a.page.waitForTimeout(150);
      r = await layout(a.page);
      sane(r, `${tag} ${m} 查词中`);
      assert.ok(r.input && r.inputW >= 80, JSON.stringify(r));
      assert.equal(await a.id("indoc-search-count").innerText(), "1/2");
      if (!win && (width === 1060 || width === 1283)) await a.shot(`10-search-${width}-${m}-on.png`);
      await a.page.keyboard.press("Escape");
      await a.page.waitForTimeout(100);
      if (!win && (width === 1060 || width === 1283)) await a.shot(`09-search-${width}-${m}-idle.png`);
    }
  });
  const b = await open({ width, win });
  await b.id("empty-load-sample-btn").click();
  await b.page.locator(".low-conf-nav-btn").waitFor();
  await step(`113 ${tag} 有「待确认」按钮：${width >= 1283 ? "输入框仍常驻" : "不折行"}`, async () => {
    await b.page.waitForTimeout(400);
    for (const m of MODES) {
      await b.id(`mode-btn-${m}`).click();
      await b.page.waitForTimeout(250);
      const r = await layout(b.page);
      if (r.input) { sane(r, `${tag} ${m} 待确认`); assert.ok(r.inputW >= 105, `输入框太窄 ${r.inputW}`); }
      else assert.ok(r.mag && r.headH <= 41, JSON.stringify(r));
      if (width >= 1283) assert.ok(r.input, JSON.stringify(r));
    }
    if (!win && width === 1283) await b.shot("12-search-1283-pending.png");
  });
  await b.ctx.close();
  await step(`113 ${tag} 有「本次忽略」提示：不折行、不重叠，能查词`, async () => {
    await a.id("mode-btn-placeholder").click();
    await a.page.waitForTimeout(250);
    await a.page.locator(".preview-surface .tok").first().click();
    await a.page.locator(".token-inspector button", { hasText: "本次忽略" }).click();
    await a.id("session-ignored-restore-btn").waitFor();
    await a.page.waitForTimeout(250);
    let r = await layout(a.page);
    sane(r, `${tag} 本次忽略`);
    assert.ok(r.input !== r.mag, "输入框和放大镜应二选一");
    await a.page.keyboard.press("Control+f");
    await a.page.waitForFunction(() => document.activeElement?.dataset.testid === "indoc-search-input");
    await a.page.keyboard.insertText("验收");
    await a.page.waitForTimeout(150);
    r = await layout(a.page);
    sane(r, `${tag} 本次忽略 查词中`);
    assert.equal(await a.id("indoc-search-count").innerText(), "1/2");
    if (width === 1440 && !win) await a.shot("11-search-1440-ignored.png");
  });
  await a.ctx.close();
}

async function searchKeys() {
  const a = await open({ width: 1283 });
  await a.load(TEXT);
  const input = a.id("indoc-search-input"), count = a.id("indoc-search-count");
  const focused = () => a.page.evaluate(() => document.activeElement?.dataset.testid);
  await step("113 宽窗：直接输入就能查，Enter / Shift+Enter / ↑↓ / 预览原文 / Esc", async () => {
    assert.equal(await count.count(), 0, "没输入时不显示查词按钮");
    await input.click();
    await a.page.keyboard.insertText("验收");
    assert.equal(await count.innerText(), "1/2");
    assert.equal(await a.id("source-breakdown").isVisible(), false);
    await a.page.keyboard.press("Enter");
    assert.equal(await count.innerText(), "2/2");
    await a.page.keyboard.press("Shift+Enter");
    assert.equal(await count.innerText(), "1/2");
    await a.id("indoc-search-next").click();
    assert.equal(await count.innerText(), "2/2");
    await input.fill("13800000000");
    assert.equal(await count.innerText(), "0 命中");
    await a.id("indoc-search-scope-source").click();
    assert.equal(await count.innerText(), "1/1");
    await input.focus();
    await a.page.keyboard.press("Escape");
    assert.equal(await input.inputValue(), "");
    assert.equal(await count.count(), 0);
    assert.notEqual(await focused(), "indoc-search-input");
    assert.equal(await a.id("source-breakdown").isVisible(), true);
    assert.equal(await a.page.getByTestId("preview-search-hit").count(), 0);
  });
  await step("113 Ctrl+F 选中输入框；拖窄再拖宽保留已输入的词", async () => {
    await a.page.keyboard.press("Control+f");
    await a.page.waitForTimeout(80);
    assert.equal(await focused(), "indoc-search-input");
    await a.page.keyboard.insertText("验收");
    for (const w of [1060, 1283]) {
      await a.page.setViewportSize({ width: w, height: 820 });
      await a.page.waitForTimeout(250);
      assert.equal(await input.inputValue(), "验收", `${w}`);
      assert.equal(await count.innerText(), "1/2");
    }
    await a.id("indoc-search-close").click();
    assert.equal(await input.inputValue(), "");
  });
  await step("113 窄窗：放大镜展开和收起，Ctrl+F 展开，Esc 收起", async () => {
    await a.page.setViewportSize({ width: 1060, height: 820 });
    const mag = a.id("preview-search-btn");
    await mag.waitFor();
    assert.equal(await input.count(), 0);
    await mag.click();
    await a.page.waitForTimeout(80);
    assert.equal(await focused(), "indoc-search-input");
    assert.equal(await a.id("indoc-search-next").isVisible(), true, "展开就有上一个/下一个");
    await mag.click();
    assert.equal(await input.count(), 0);
    await a.page.keyboard.press("Control+f");
    await input.waitFor();
    await a.page.keyboard.press("Escape");
    await input.waitFor({ state: "detached" });
  });
  await step("113 Esc 先关弹出的小窗，再结束查词", async () => {
    await a.page.setViewportSize({ width: 1283, height: 820 });
    await input.fill("验收");
    await a.page.locator(".preview-surface .tok").first().click();
    await a.page.locator(".token-inspector").waitFor();
    await a.page.keyboard.press("Escape");
    await a.page.locator(".token-inspector").waitFor({ state: "detached" });
    assert.equal(await input.inputValue(), "验收");
    await a.page.keyboard.press("Escape");
    assert.equal(await input.inputValue(), "");
  });
  await step("113 清空队列后不留下查过的词", async () => {
    await input.fill("验收");
    await a.clear();
    await a.load(TEXT);
    assert.equal(await input.inputValue(), "");
  });
  await a.ctx.close();
}

try {
  browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  await Promise.all([restoreGroup(), demoGroup(), maskGroup(), searchKeys()].map((p) => p.catch((e) => { results.push([false, "分组中断"]); console.log("FAIL 分组中断", e.message.split("\n")[0]); })));
  const sizes = [1060, 1225, 1231, 1233, 1283, 1440];
  for (const win of [false, true]) await Promise.all(sizes.map((w) => searchLayout(w, win).catch((e) => { results.push([false, `布局 ${w}`]); console.log("FAIL 布局", w, e.message.split("\n")[0]); })));
  await step("没有页面报错", async () => assert.deepEqual(errors, []));
} finally {
  await browser?.close();
  vite.kill();
}
const bad = results.filter(([ok]) => !ok).length;
console.log(`\n通过 ${results.length - bad}，失败 ${bad}`);
process.exit(bad ? 1 : 0);
