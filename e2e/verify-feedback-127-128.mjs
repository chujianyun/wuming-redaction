// 反馈 127：划词后的「更多」「自定义」菜单始终在栏内，每一项都能点到。
// 反馈 128：操作条收窄到 36px，按钮仍为 28px，说明和按钮在最窄窗口不截断。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1571);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = path.resolve(process.env.E2E_SCREENSHOT_DIR || path.join(os.tmpdir(), "wuming-feedback-127-128"));
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
fs.mkdirSync(OUT, { recursive: true });

const TERM = "青禾示例七号";
const TEXT = Array.from({ length: 40 }, (_, i) =>
  i === 1 || i === 20 || i === 39 ? `代号${TERM}` : `第${i + 1}条 各部门按计划提交申请材料。`
).join("\n");
const ROW = { top: 0, mid: 1, bottom: 2 };
const TAGS = Array.from("甲乙丙丁戊己庚辛壬癸", (code, i) => ({ code, label: `自建标签${i + 1}` }));
const MORE_COUNT = 13; // 12 个分类 + 管理分类标签
const MENU = { more: '[data-testid="selection-more-menu"]', custom: '[data-testid="selection-custom-menu"]' };

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { stdio: "ignore" });
for (let i = 0; i < 80; i += 1) {
  try { if ((await fetch(URL)).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 250));
}

let passed = 0, failed = 0;
const step = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`PASS ${name}`); }
  catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 3).join(" | ").slice(0, 320)}`); }
};
const errors = [];
let browser;

async function open({ width, height, tags = 0, win = true, dark = false, docs = [["示例.txt", TEXT]], wmaps = [], office = false }) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    ...(win ? { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36" } : {}),
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(({ win, dark, tags, wmaps }) => {
    if (win) Object.defineProperty(navigator, "platform", { value: "Win32" });
    localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({
      version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true,
      themeMode: dark ? "dark" : "light", customTags: tags,
    }));
    if (wmaps.length) localStorage.setItem("wuming_redaction_mock_wmaps_v1", JSON.stringify(wmaps));
  }, { win, dark, tags: TAGS.slice(0, tags), wmaps });
  if (office) {
    await page.addInitScript((doc) => {
      const settings = JSON.parse(localStorage.getItem("wuming_redaction_settings_v1"));
      let cid = 0;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
        transformCallback: () => ++cid,
        unregisterCallback() {},
        convertFileSrc: (p) => p,
        async invoke(cmd) {
          if (cmd === "cmd_get_settings" || cmd === "cmd_load_settings") return settings;
          if (cmd === "plugin:dialog|open") return [doc.path];
          if (cmd === "cmd_load_files") return [{ Ok: doc }];
          if (cmd === "cmd_take_opened_files" || cmd === "cmd_find_wmaps_in_dirs") return [];
          if (cmd === "plugin:event|listen") return cid;
          if (cmd === "plugin:window|is_maximized") return false;
          if (["plugin:event|unlisten", "cmd_save_settings", "cmd_save_profiles"].includes(cmd)) return null;
          throw new Error(`mock: ${cmd}`);
        },
      };
    }, { name: "示例.docx", ext: "docx", path: "/demo/示例.docx", content: TEXT, warning: null, formatFidelity: "exact_xml", conversionDiag: null });
  }
  await page.goto(URL, { waitUntil: "load", timeout: 30000 });
  await page.locator(".seg-btn").first().waitFor();
  const id = (t) => page.getByTestId(t);
  if (docs.length) {
    await page.locator(".queue-pane input[accept]").setInputFiles(
      docs.map(([name, t]) => ({ name, mimeType: "text/plain", buffer: Buffer.from(t) }))
    );
    await id("preview-mode-strip").waitFor();
    // 识别完成后预览会重新渲染并关掉操作窗，等它完成再划词。
    await page.locator(".preview-surface", { hasText: TERM }).waitFor();
    // 导入提示条会短暂盖住右下角，关掉后再检查每一项能否点到。
    await page.locator(".toast button").last().click().catch(() => {});
    await page.locator(".toast").waitFor({ state: "detached" });
  }

  /** 真实鼠标划选指定位置的词；返回词的位置。 */
  const select = async (pane, at) => {
    await page.keyboard.press("Escape");
    const point = () => page.evaluate(({ pane, n, term }) => {
      // 原文栏的着色层与输入框逐字对齐，用它定位词的坐标。
      const root = document.querySelector(pane === "preview" ? ".preview-surface" : '[data-testid="source-backdrop"]');
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const found = [];
      for (let t; (t = walker.nextNode()); ) for (let i = t.data.indexOf(term); i >= 0; i = t.data.indexOf(term, i + 1)) found.push([t, i]);
      const range = document.createRange();
      range.setStart(found[n][0], found[n][1]);
      range.setEnd(found[n][0], found[n][1] + term.length);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
    }, { pane, n: ROW[at], term: TERM });
    await page.evaluate(({ pane, at }) => {
      const el = pane === "preview" ? document.querySelector(".preview-surface").closest(".pane-body") : document.querySelector(".editor-textarea");
      const max = el.scrollHeight - el.clientHeight;
      el.scrollTop = at === "top" ? 0 : at === "bottom" ? max : max / 2;
    }, { pane, at });
    await page.waitForTimeout(350);
    const r = await point();
    await page.mouse.move(r.x + 1, r.y + r.h / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + r.w - 1, r.y + r.h / 2, { steps: 6 });
    await page.mouse.up();
    await id(`${pane}-selection-popover`).waitFor();
    assert.match(await id("selection-scope-text").innerText(), new RegExp(TERM));
    return r;
  };
  return { ctx, page, id, select, shot: (n) => page.screenshot({ path: path.join(OUT, n) }) };
}

/** 菜单在栏内、不挡选中的词，滚动后每一项的中心都能点到。 */
async function checkMenu(a, sel, word, count) {
  const m = await a.page.evaluate(({ sel, word }) => {
    const menu = document.querySelector(sel);
    const pane = menu.closest(".pane");
    const r = menu.getBoundingClientRect();
    const p = pane.getBoundingClientRect();
    const head = pane.querySelector(".pane-header").getBoundingClientRect().bottom;
    const items = [...menu.querySelectorAll("button")];
    const lost = items.filter((b) => {
      b.scrollIntoView({ block: "nearest" });
      const q = b.getBoundingClientRect();
      const box = menu.getBoundingClientRect();
      const hit = document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2);
      return q.top < box.top - 1 || q.bottom > box.bottom + 1 || !hit || !b.contains(hit);
    }).map((b) => b.innerText.replace(/\s+/g, " "));
    menu.scrollTop = 0;
    return {
      over: [head - r.top, r.bottom - Math.min(p.bottom, innerHeight), p.left - r.left, r.right - p.right].map((v) => Math.max(0, Math.round(v))),
      covers: r.bottom > word.y + 1 && r.top < word.y + word.h - 1 && r.left < word.x + word.w && r.right > word.x,
      upward: menu.classList.contains("open-upward"),
      items: items.length, lost, height: Math.round(r.height), scrolls: menu.scrollHeight > menu.clientHeight,
    };
  }, { sel, word });
  assert.deepEqual(m.over, [0, 0, 0, 0], `越界 [上,下,左,右] ${JSON.stringify(m)}`);
  assert.deepEqual(m.lost, [], `点不到 ${JSON.stringify(m)}`);
  if (count) assert.equal(m.items, count);
  return m;
}

async function menus(width, height, tags, opts = {}) {
  const a = await open({ width, height, tags, ...opts });
  const tag = `${width}×${height}${tags ? ` ${tags} 个自建标签` : ""}${opts.dark ? " 深色" : ""}${opts.win === false ? " Mac" : ""}`;
  for (const pane of ["preview", "source"]) {
    for (const at of ["bottom", "mid", "top"]) {
      await step(`${tag} ${pane === "preview" ? "右侧预览" : "左侧原文"} ${at}：两个菜单不越界、每项可点`, async () => {
        const word = await a.select(pane, at);
        await a.id("selection-cat-more").click();
        const more = await checkMenu(a, MENU.more, word, MORE_COUNT + tags);
        // 弹层在词上方时，向上展开的菜单不应挡住选中的词。
        if (more.upward) assert.equal(more.covers, false, JSON.stringify(more));
        if (at === "bottom") {
          assert.equal(more.upward, true, "靠底应向上展开");
          await a.shot(`more-${pane}-${width}-${tags}${opts.dark ? "-dark" : ""}.png`);
        }
        if (at === "top") assert.equal(more.upward, false, "靠顶应向下展开");
        await a.id("selection-cat-custom").click();
        await checkMenu(a, MENU.custom, word, 2);
        await a.id("selection-replace-toggle-btn").click();
        await a.id("selection-replace-input").fill("替代名称");
        await checkMenu(a, MENU.custom, word);
        await a.page.keyboard.press("Escape");
      });
    }
  }
  await a.ctx.close();
}

async function picking() {
  const a = await open({ width: 1280, height: 768 });
  await step("靠底划词：用鼠标点「证件号」，按该分类脱敏", async () => {
    await a.select("preview", "bottom");
    await a.id("selection-cat-more").click();
    await a.id("selection-cat-证").click();
    await a.page.locator(".preview-surface .tok", { hasText: "证" }).first().waitFor();
    assert.ok(!(await a.page.locator(".preview-surface").innerText()).includes(TERM));
  });
  await a.ctx.close();

  const b = await open({ width: 1280, height: 768 });
  await step("查词命中靠底：操作窗的「更多」同样不越界", async () => {
    await b.id("indoc-search-input").fill(TERM);
    const hit = b.id("preview-search-hit").nth(2);
    await hit.scrollIntoViewIfNeeded();
    await b.page.waitForTimeout(300);
    await hit.click();
    await b.id("preview-selection-popover").waitFor();
    await b.id("selection-cat-more").click();
    const r = await hit.boundingBox();
    const m = await checkMenu(b, MENU.more, { x: r.x, y: r.y, w: r.width, h: r.height }, MORE_COUNT);
    assert.equal(m.covers, false);
    await b.page.keyboard.press("Escape");
  });
  await step("键盘：方向键能走到菜单每一项，焦点始终可见", async () => {
    await b.select("preview", "bottom");
    await b.id("selection-cat-more").click();
    await b.id("selection-cat-more").focus();
    const seen = [];
    for (let i = 0; i < MORE_COUNT; i += 1) {
      await b.page.keyboard.press("ArrowDown");
      const f = await b.page.evaluate((sel) => {
        const e = document.activeElement, r = e.getBoundingClientRect(), m = document.querySelector(sel).getBoundingClientRect();
        return { t: e.dataset.testid, ok: r.top >= m.top - 1 && r.bottom <= m.bottom + 1 && r.bottom <= innerHeight };
      }, MENU.more);
      assert.ok(f.ok, JSON.stringify(f));
      seen.push(f.t);
    }
    assert.equal(new Set(seen).size, MORE_COUNT);
    assert.equal(seen.at(-1), "selection-manage-custom-tags");
    await b.page.keyboard.press("Escape");
  });
  await b.ctx.close();

  const c = await open({ width: 1280, height: 768, tags: 10 });
  await step("菜单打开时缩小、放大窗口：重新计算方向和高度", async () => {
    const word = await c.select("preview", "mid");
    await c.id("selection-cat-more").click();
    const heights = [];
    for (const [width, height] of [[1280, 680], [1060, 680], [1280, 900], [1280, 768]]) {
      await c.page.setViewportSize({ width, height });
      await c.page.waitForTimeout(200);
      heights.push((await checkMenu(c, MENU.more, word, MORE_COUNT + 10)).height);
    }
    assert.ok(heights[2] > heights[0], `高度应随窗口变化 ${heights}`);
  });
  await c.ctx.close();
}

const bars = (page) => page.evaluate(() => {
  const h = (e) => Math.round(e.getBoundingClientRect().height * 10) / 10;
  return {
    status: h(document.querySelector(".statusbar")),
    // 左栏导出按钮与右栏复制按钮的中心高度差
    skew: (() => {
      const mid = (e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
      const visible = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.offsetParent);
      return Math.abs(mid(visible(".queue-footer-stack .btn-primary").at(-1)) - mid(visible(".pane-footer .btn-primary").at(-1)));
    })(),
    foots: [...document.querySelectorAll(".pane-footer")].filter((e) => e.offsetParent).map((f) => ({
      h: h(f),
      buttons: [...f.querySelectorAll(".btn")].map((b) => ({ h: h(b), cut: b.scrollWidth > b.clientWidth + 1, out: b.getBoundingClientRect().right > f.getBoundingClientRect().right })),
      cut: [f, ...f.querySelectorAll(".pane-meta, .checkbox-row, .restore-legend, .preview-footer-left")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className),
      text: f.querySelector(".pane-meta")?.innerText,
      title: f.querySelector(".pane-meta")?.title,
    })),
  };
});
function checkBars(m, count) {
  assert.equal(m.status, 34, "状态栏不变");
  assert.equal(m.foots.length, count);
  assert.ok(m.skew <= 4, `左右主按钮错位 ${m.skew}px`);
  for (const f of m.foots) {
    assert.equal(f.h, 36, JSON.stringify(f));
    assert.deepEqual(f.cut, [], JSON.stringify(f));
    assert.ok(f.buttons.length && f.buttons.every((b) => b.h >= 28 && !b.cut && !b.out), JSON.stringify(f));
  }
}

const KEY = [{ token: "〔企01〕", orig: "青禾示例公司", category: "org", source: "dict" }, { token: "〔人01〕", orig: "周示例", category: "person", source: "dict" }];
const RESTORE = [
  ...Array(79).fill("单位〔企01〕已复核。"),
  ...Array(16).fill("负责人 [人 01] 签字。"),
  ...Array.from({ length: 54 }, (_, i) => `外部关联方〔企${21 + i}〕。`),
].join("\n");

async function footers(width, height, win) {
  const tag = `${width}×${height} ${win ? "Windows" : "Mac"}`;
  const a = await open({ width, height, win });
  await step(`${tag} 脱敏页：操作条 36、按钮 28、说明完整`, async () => {
    const m = await bars(a.page);
    checkBars(m, 2);
    assert.equal(m.foots[0].text, "导出以当前编辑内容为准");
    assert.equal(m.foots[0].title, "纯文本 / Markdown 导出将输出您当前编辑后的脱敏文本");
    await a.shot(`bar-redact-${width}-${win ? "win" : "mac"}.png`);
  });
  await a.ctx.close();

  // Office 只读稿只能由桌面端导入，这里用桌面端接口的替身。
  const o = await open({ width, height, win, docs: [], office: true });
  await step(`${tag} 脱敏页 Office：短说明完整，悬停可看全文`, async () => {
    await o.id("redact-add-files-btn").click();
    await o.id("office-readonly-bar").waitFor();
    const m = await bars(o.page);
    checkBars(m, 2);
    assert.equal(m.foots[0].text, "保留原格式，并清理作者等文件信息");
    assert.equal(m.foots[0].title, "导出按原文件 XML 安全替换（含页眉页脚、文本框、批注修订，并清理作者与文档属性）");
  });
  await o.ctx.close();

  const r = await open({ width, height, win, docs: [], wmaps: [{ path: "/demo/key.wmap", fileName: "【勿发AI】还原钥匙.wmap", batchDir: "/demo", passphrase: "demo", mappings: KEY, tokens: ["企01", "人01"], docStems: [], modifiedAtMs: 1 }] });
  await step(`${tag} 还原页 79/16/54：不截断，清单紧贴操作条上方`, async () => {
    await r.page.locator(".seg-btn", { hasText: "还原" }).click();
    await r.id("restore-file-input").setInputFiles({ name: "示例_已脱敏.txt", mimeType: "text/plain", buffer: Buffer.from(RESTORE) });
    await r.page.locator(".queue-item", { hasText: "示例_已脱敏" }).waitFor();
    await r.page.getByLabel("选择候选钥匙").selectOption("0");
    await r.id("restore-auto-wmap-bar").waitFor();
    await r.id("passphrase-input").fill("demo");
    await r.id("passphrase-confirm-btn").click();
    await r.page.locator(".preview-surface .tok-restored").first().waitFor();
    await r.page.waitForTimeout(250);
    checkBars(await bars(r.page), 1);
    const legend = (await r.id("restore-legend").innerText()).replace(/\s+/g, " ");
    assert.match(legend, /已还原 79.*疑似 16.*未匹配 54.*清单/);
    await r.id("restore-unrestored-list-btn").click();
    const gap = await r.page.evaluate(() => {
      const d = document.querySelector(".restore-unrestored-popover");
      return Math.round(d.closest(".pane").querySelector(".pane-footer").getBoundingClientRect().top - d.getBoundingClientRect().bottom);
    });
    assert.ok(gap >= 4 && gap <= 8, `清单与操作条间距 ${gap}`);
    await r.shot(`bar-restore-${width}-${win ? "win" : "mac"}.png`);
  });
  await r.ctx.close();
}

try {
  browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const run = (p) => p.catch((e) => { failed += 1; console.log("FAIL 分组中断", e.message.split("\n")[0]); });
  await Promise.all([menus(1280, 768, 0), menus(1280, 768, 10), menus(1060, 680, 0), menus(1060, 680, 10)].map(run));
  await Promise.all([menus(1280, 768, 0, { dark: true }), menus(1060, 680, 0, { win: false }), picking()].map(run));
  await Promise.all([footers(1280, 768, true), footers(1060, 680, true), footers(1060, 680, false)].map(run));
  await step("没有页面报错", async () => assert.deepEqual(errors, []));
} finally {
  await browser?.close();
  vite.kill();
}
console.log(`\n通过 ${passed}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
