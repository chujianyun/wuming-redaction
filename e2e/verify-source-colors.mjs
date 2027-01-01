// Redacted words in the original text carry the colours of their markers, without moving the text.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1437);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = process.env.E2E_SCREENSHOT_DIR || path.resolve(outDir("source-colors"));
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const useWebkit = process.env.E2E_BROWSER === "webkit";
fs.mkdirSync(OUT_DIR, { recursive: true });

const LINES = [
  "项目联系人：李明华，电话 13812345678，邮箱 liminghua@example.com。",
  "身份证号 11010519491231002X，备用证号 110105194912310021（待核对）。",
  "合同金额 4850.5 万元，签约日期 2026年12月14日；English words wrap here, AVATAR To. 「引号」（括号）。",
  "请张总确认，座机 010-88886666，文号 华东能发〔2026〕18号。\t制表符\t对齐",
];
const PHONES = Array.from({ length: 12 }, (_, i) => `138000000${10 + i}`);
const LONG = [...PHONES, ...Array.from({ length: 40 }, (_, i) => `${i + 1}. ${LINES[i % 4]}`)].join("\n");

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
  browser = useWebkit
    ? await webkit.launch({ headless: true, executablePath: process.env.WEBKIT_PATH })
    : await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const page = await browser.newPage({ viewport: { width: 1320, height: 840 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem(
      "wuming_redaction_settings_v1",
      JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true })
    );
  });
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.locator("button", { hasText: "+ 空白" }).click();
  const editor = page.locator('[data-testid="redact-source-textarea"]');
  const shot = (name) => page.screenshot({ path: path.join(OUT_DIR, name) });
  await editor.fill(LONG);
  await page.waitForFunction(() => document.querySelectorAll(".preview-surface .tok").length > 50);

  const pairs = () =>
    page.evaluate(() => {
      const style = (el) => {
        const s = getComputedStyle(el);
        return `${s.color}|${s.backgroundColor}`;
      };
      // v0.3.53（反馈 #62）起标记可带类型后缀（〔日01〕日）：颜色在编号部分，后缀另用虚线框区分。
      const core = (el) => el.querySelector(".tok-core") ?? el;
      const read = (sel) =>
        [...document.querySelectorAll(sel)].map((el) => ({ text: el.textContent, style: style(core(el)) }));
      return {
        left: read(".src-tok, .src-suspect"),
        right: read(".preview-surface .tok, .preview-surface .suspect"),
      };
    });
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    const { left, right } = await pairs();
    assert.equal(left.length, right.length);
    left.forEach((l, i) => assert.equal(l.style, right[i].style, `${l.text} / ${right[i].text}`));
    for (const p of PHONES) assert.ok(left.some((l) => l.text === p), `${p} not redacted`);
    await shot(`01-colors-${scheme}.png`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  console.log("PASS 左右两栏同一处内容颜色一致，连续 12 个手机号全部识别");

  // The coloured text and the editor must lay out identically, or caret and text drift apart.
  const geometry = () =>
    page.evaluate(() => {
      const ta = document.querySelector('[data-testid="redact-source-textarea"]');
      const inner = document.querySelector('[data-testid="source-backdrop"]');
      const copy = inner.cloneNode(false);
      copy.style.transform = "";
      copy.style.position = "absolute";
      copy.textContent = ta.value;
      inner.parentElement.append(copy);
      const tops = (root, offsets) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const base = root.getBoundingClientRect();
        let node = walker.nextNode();
        let start = 0;
        return offsets.map((o) => {
          while (o >= start + node.length) {
            start += node.length;
            node = walker.nextNode();
          }
          range.setStart(node, o - start);
          range.setEnd(node, o - start + 1);
          const r = range.getClientRects()[0];
          return r ? [r.left - base.left, r.top - base.top] : [0, 0];
        });
      };
      const offsets = [...ta.value].map((c, i) => [c, i]).filter(([c]) => c !== "\n").map(([, i]) => i);
      const a = tops(inner, offsets);
      const b = tops(copy, offsets);
      const drift = Math.max(...a.map((p, i) => Math.max(Math.abs(p[0] - b[i][0]), Math.abs(p[1] - b[i][1]))));
      const out = {
        same: inner.textContent === ta.value,
        heights: [ta.scrollHeight, Math.round(inner.getBoundingClientRect().height)],
        offset: inner.getBoundingClientRect().top - ta.getBoundingClientRect().top + ta.scrollTop,
        drift,
      };
      copy.remove();
      return out;
    });
  for (const width of [1320, 1180, 1503, 1677]) {
    await page.setViewportSize({ width, height: 840 });
    await page.waitForTimeout(150);
    const g = await geometry();
    assert.ok(g.same && g.drift < 1.5, `${width}: ${JSON.stringify(g)}`);
    assert.ok(Math.abs(g.heights[0] - g.heights[1]) <= 1, `${width}: ${JSON.stringify(g)}`);
  }
  await page.setViewportSize({ width: 1320, height: 840 });
  await editor.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  await page.waitForTimeout(200);
  assert.ok(Math.abs((await geometry()).offset) < 1, "coloured text must follow scrolling");
  await shot("02-scrolled.png");
  console.log("PASS 不同宽度下文字位置一致，滚动同步");

  // Clicking a marker points out the same word on the left.
  await editor.evaluate((el) => (el.scrollTop = 0));
  await page.waitForTimeout(150);
  await page.locator(".preview-surface .tok").nth(2).click();
  assert.equal(await page.locator(".src-tok.selected").first().textContent(), PHONES[2]);
  await shot("03-selected.png");
  console.log("PASS 点右侧标记，左侧对应文字同时框出");

  // While typing, the text shows at once and existing colours stay.
  await editor.evaluate((el) => {
    el.focus();
    el.setSelectionRange(0, 0);
  });
  await page.keyboard.type("新增一行 ");
  const typed = await page.evaluate(() => ({
    text: document.querySelector('[data-testid="source-backdrop"]').textContent,
    value: document.querySelector('[data-testid="redact-source-textarea"]').value,
    marks: document.querySelectorAll(".src-tok").length,
  }));
  assert.equal(typed.text, typed.value);
  assert.ok(typed.marks > 50);
  console.log("PASS 输入时文字立即显示，已有颜色不消失");

  await editor.fill("");
  await page.waitForTimeout(150);
  const placeholder = await editor.evaluate((el) => getComputedStyle(el, "::placeholder").color);
  assert.ok(!/, 0\)$/.test(placeholder), `placeholder is invisible: ${placeholder}`);
  console.log("PASS 空文档的提示文字可见");
  assert.deepEqual(errors, []);
  console.log("ALL SOURCE COLOR CHECKS PASSED");
} finally {
  await browser?.close();
  vite.kill();
}
