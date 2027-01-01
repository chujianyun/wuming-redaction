// Date redaction (browser mirror of the Rust rules) and linked scrolling.
// ENGINE=webkit runs the engine family used by the macOS app; default is Chrome.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright-core";
import { openRestoreDemo } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1431);
const URL = `http://127.0.0.1:${PORT}/`;
const ENGINE = process.env.ENGINE || "chromium";
const OUT_DIR = process.env.E2E_SCREENSHOT_DIR || path.resolve("e2e/screenshots/date-and-scroll", ENGINE);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const LINE_HEIGHT = 15.5 * 1.82;
// Two keywords sharing a line on one side can wrap onto neighbouring lines on the other.
const TOLERANCE = LINE_HEIGHT * 1.25;
const { redacted, untouched } = JSON.parse(
  fs.readFileSync(path.resolve("e2e/fixtures-date-cases.json"), "utf8")
);
fs.mkdirSync(OUT_DIR, { recursive: true });

async function startVite() {
  const proc = spawn(
    path.resolve("node_modules/.bin/vite"),
    ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
    { stdio: "ignore" }
  );
  for (let i = 0; i < 60; i += 1) {
    if (proc.exitCode !== null) throw new Error(`Vite exited with code ${proc.exitCode}`);
    try {
      if ((await fetch(URL)).ok) return proc;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  proc.kill();
  throw new Error("Vite startup timeout");
}

const longDoc = Array.from({ length: 45 }, (_, i) => {
  const filler = "双方应当按照约定推进现场勘察、设备安装与联合调试工作，".repeat((i % 4) + 1);
  return i % 3 === 2
    ? `第${i + 1}条 ${filler}并及时归档。`
    : `第${i + 1}条 华东能源集团有限公司与明远机电设备有限公司于2026年${(i % 12) + 1}月${(i % 28) + 1}日确认，${filler}由星河电力工程局在2027年${(i % 12) + 1}月${(i % 27) + 2}日前完成验收。`;
}).join("\n\n");

/**
 * For each keyword on the right, compare its on-screen height with the matching text in the editor.
 * Editor positions come from a real textarea holding the text up to that keyword, so this does not
 * reuse the app's own measuring code.
 *
 * Bars above the preview (mode strip, unconfirmed rewrites) make the right pane start lower. Both
 * sides still start at their own top, so that gap is unavoidable there; it must fade out as the
 * document scrolls and be gone once the matching line is in the middle of the shared area.
 */
function measure(page, editorId, tokenSelector, editorKeywords, drivenByEditor = true) {
  return page.evaluate(
    ({ editorId, tokenSelector, editorKeywords, lineHeight, drivenByEditor }) => {
      const editor = document.querySelector(`[data-testid="${editorId}"]`);
      const surface = document.querySelector(".preview-surface");
      const scroller = surface.parentElement;
      const probe = editor.cloneNode();
      probe.removeAttribute("data-testid");
      probe.style.cssText = `position:fixed;top:0;left:0;visibility:hidden;height:10px;width:${editor.getBoundingClientRect().width}px`;
      editor.parentElement.appendChild(probe);
      const editorTop = editor.getBoundingClientRect().top;
      const view = scroller.getBoundingClientRect();
      const max = scroller.scrollHeight - scroller.clientHeight;
      const left = editor.getBoundingClientRect();
      const middle = (Math.max(left.top, view.top) + Math.min(left.bottom, view.bottom)) / 2;
      const refLine =
        scroller.scrollTop < middle - view.top
          ? view.top + scroller.scrollTop
          : Math.max(middle, view.bottom - (max - scroller.scrollTop));
      // The gap fades over the scrolling side's own distance to the matching line.
      const driver = drivenByEditor ? editor : scroller;
      const pane = drivenByEditor ? left : view;
      const rest = driver.scrollHeight - driver.clientHeight - driver.scrollTop;
      const unavoidable =
        Math.abs(view.top - left.top) * Math.max(0, 1 - driver.scrollTop / (middle - pane.top)) +
        Math.abs(view.bottom - left.bottom) * Math.max(0, 1 - rest / (pane.bottom - middle));
      let cursor = 0;
      const visible = [];
      [...surface.querySelectorAll(tokenSelector)].forEach((el, i) => {
        const keyword = editorKeywords[i];
        cursor = editor.value.indexOf(keyword, cursor);
        const rect = el.getClientRects()[0];
        const rightY = (rect.top + rect.bottom) / 2;
        if (rightY > view.top && rightY < view.bottom) {
          probe.value = editor.value.slice(0, cursor + 1);
          const leftY = editorTop + probe.scrollHeight - 16 - lineHeight / 2 - editor.scrollTop;
          visible.push({ diff: Math.max(0, Math.abs(leftY - rightY) - unavoidable), toRef: Math.abs(rightY - refLine) });
        }
        cursor += keyword.length;
      });
      probe.remove();
      visible.sort((a, b) => a.toRef - b.toRef);
      return {
        nearest: visible[0]?.diff ?? null,
        worst: Math.max(0, ...visible.map((v) => v.diff)),
        editorTop: editor.scrollTop,
        editorMax: editor.scrollHeight - editor.clientHeight,
        previewTop: scroller.scrollTop,
        previewMax: max,
      };
    },
    { editorId, tokenSelector, editorKeywords, lineHeight: LINE_HEIGHT, drivenByEditor }
  );
}

const scrollTo = (page, selector, ratio) =>
  page.evaluate(
    async ({ selector, ratio }) => {
      const el = document.querySelector(selector);
      el.scrollTop = ratio * (el.scrollHeight - el.clientHeight);
      for (let i = 0; i < 4; i += 1) await new Promise(requestAnimationFrame);
    },
    { selector, ratio }
  );

async function checkLinked(page, label, editorId, tokenSelector, keywords) {
  const editorSel = `[data-testid="${editorId}"]`;
  await page.evaluate(() => document.querySelector(".preview-surface").parentElement.setAttribute("data-e2e-scroller", ""));
  let worstNearest = 0;
  let worstVisible = 0;
  for (const driver of [editorSel, "[data-e2e-scroller]"]) {
    for (let step = 0; step <= 20; step += 1) {
      await scrollTo(page, driver, step / 20);
      const m = await measure(page, editorId, tokenSelector, keywords, driver === editorSel);
      assert.ok(m.editorMax > 500 && m.previewMax > 500, `${label}: document must be scrollable`);
      if (step === 0) assert.ok(m.editorTop < 1 && m.previewTop < 1, `${label}: both start at top`);
      if (step === 20) {
        assert.ok(m.editorMax - m.editorTop < 2 && m.previewMax - m.previewTop < 2, `${label}: both reach the end`);
      }
      if (m.nearest !== null) worstNearest = Math.max(worstNearest, m.nearest);
      worstVisible = Math.max(worstVisible, m.worst);
    }
  }
  console.log(
    `  ${label}: keyword at reading line off by <= ${worstNearest.toFixed(1)}px, any visible keyword <= ${worstVisible.toFixed(1)}px`
  );
  return { worstNearest, worstVisible };
}

const vite = await startVite();
let browser;
try {
  browser =
    ENGINE === "webkit"
      ? await webkit.launch(process.env.WEBKIT_PATH ? { executablePath: process.env.WEBKIT_PATH } : {})
      : await chromium.launch({ executablePath: CHROME_PATH });
  const page = await browser.newPage({ viewport: { width: 1320, height: 840 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const shot = (name) => page.screenshot({ path: path.join(OUT_DIR, name) });
  const pass = (msg) => console.log(`PASS ${msg}`);

  await page.goto(URL);
  // Settings as saved by v0.3.1: no `date` key.
  await page.evaluate(() =>
    localStorage.setItem(
      "wuming_redaction_settings_v1",
      JSON.stringify({
        version: 1,
        acceptedDisclaimerVersion: 1,
        onboardingCompleted: true,
        rules: { orgPerson: true, contact: true, amount: true, tech: true, sharedMapping: true, placeholderStyle: "hex", keepAmountUnit: true },
      })
    )
  );
  await page.reload();

  const mirrored = await page.evaluate(
    async ({ redacted, untouched }) => {
      const { findDateRanges } = await import("/src/utils/dateRules.ts");
      const render = (input) => {
        const seen = new Map();
        const counters = new Map();
        let out = "";
        let cursor = 0;
        for (const r of findDateRanges(input, new Set()).sort((a, b) => a.start - b.start)) {
          if (!seen.has(r.text)) {
            const code = r.customCode ?? "日";
            const next = (counters.get(code) ?? 0) + 1;
            counters.set(code, next);
            seen.set(r.text, `〔${code}${String(next).padStart(2, "0")}〕`);
          }
          out += input.slice(cursor, r.start) + seen.get(r.text);
          cursor = r.end;
        }
        return out + input.slice(cursor);
      };
      return { redacted: redacted.map(([i]) => render(i)), untouched: untouched.map(render) };
    },
    { redacted, untouched }
  );
  redacted.forEach(([input, expected], i) => assert.equal(mirrored.redacted[i], expected, input));
  untouched.forEach((input, i) => assert.equal(mirrored.untouched[i], input));
  pass(`browser date rules match the Rust cases (${redacted.length} dates, ${untouched.length} non-dates)`);

  await page.locator('[data-testid="load-sample-docs-btn"]').click();
  await page.waitForSelector(".tok");
  const dateGroup = page.locator('[data-testid="rule-group-date"]');
  const dateSwitch = dateGroup.locator(".rule-chip input");
  const dateTrigger = dateGroup.locator(".rule-group-trigger");
  assert.ok(await dateSwitch.isChecked(), "date rule defaults to on for existing users");
  await page.getByRole("button", { name: "+ 空白" }).click();
  const editor = page.locator('[data-testid="redact-source-textarea"]');
  const sample =
    "补充协议\n—— 2025年重点项目审计材料\n\n本协议于2026年12月14日签订，覆盖2020年至2021年9月，服务期为2027年1月1日至2027年12月31日。\n首付款应于3月15日前支付，尾款于2027-06-30结清。\n归档编号：合同_20261214，签署日期：二〇二六年十二月十四日。\n会议时间 14:20 不受影响。";
  await editor.fill(sample);
  const surface = page.locator(".preview-surface");
  await page.waitForFunction(() => document.querySelector(".preview-surface").textContent.includes("〔年"));
  const text = await surface.innerText();
  assert.ok(!/2025年|2020年|2021年9月|12月14日|3月15日|06-30|20261214|十二月/.test(text), text);
  assert.ok(text.includes("会议时间 14:20 不受影响"));
  await dateTrigger.click();
  await page.waitForSelector('[data-testid="date-menu-preview"]');
  await shot("01-date-redaction.png");

  // Uncheck year (2/3): `2025年` stays, full dates keep year while redacting month/day
  await page.locator('[data-testid="rule-dateYear"] input').uncheck();
  await page.waitForFunction(() => document.querySelector(".preview-surface").textContent.includes("2025年"));
  const noYearText = await surface.innerText();
  assert.ok(noYearText.includes("2025年重点项目审计材料") && !noYearText.includes("2026年12月14日"), noYearText);

  // Keep only year (1/3): `2026年12月14日` redacts year and keeps `12月14日`, `2021年9月` keeps `9月`
  await page.locator('[data-testid="rule-dateYear"] input').check();
  await page.locator('[data-testid="rule-dateMonth"] input').uncheck();
  await page.locator('[data-testid="rule-dateDay"] input').uncheck();
  await page.waitForFunction(() => document.querySelector(".preview-surface").textContent.includes("12月14日"));
  const yearOnlyText = await surface.innerText();
  assert.ok(!yearOnlyText.includes("2025年") && !yearOnlyText.includes("2026年") && yearOnlyText.includes("12月14日"), yearOnlyText);
  await shot("01b-date-year-only.png");

  // Restore all, then uncheck master and verify persistence across reload
  await dateSwitch.click();
  await page.waitForFunction(() => document.querySelector('[data-testid="rule-group-date"] .rule-group-trigger').textContent.includes("3/3"));
  await dateSwitch.uncheck();
  await page.waitForFunction(() => document.querySelector(".preview-surface").textContent.includes("2026年12月14日"));
  await page.reload();
  assert.ok(!(await dateSwitch.isChecked()), "switch state is remembered");
  await dateSwitch.check();
  pass("date rule redacts, granularities switch, toggles and persists");

  await page.getByRole("button", { name: "+ 空白" }).click();
  await editor.fill(longDoc);
  await page.waitForFunction(() => document.querySelectorAll(".preview-surface .tok").length > 100);
  const { origs, tokens } = await page.evaluate(async (content) => {
    const { redactBatchApi } = await import("/src/api.ts");
    const { DEFAULT_RULE_CONFIG } = await import("/src/utils/ruleSwitches.ts");
    const { DEFAULT_DICT_RAW } = await import("/src/seedData.ts");
    const out = await redactBatchApi({
      docs: [{ id: "x", name: "x", content }], whitelist: [], dictRaw: DEFAULT_DICT_RAW, autoDictTerms: [],
      rules: DEFAULT_RULE_CONFIG, offlineModelEnabled: false, enabledModelIds: [], computePreference: "auto",
    });
    const t = out.results[0].segments.filter((s) => s.kind === "token");
    return { origs: t.map((s) => s.orig), tokens: t.map((s) => s.token) };
  }, longDoc);
  assert.equal(await page.locator(".preview-surface .tok").count(), origs.length);

  const redact = await checkLinked(page, "redact", "redact-source-textarea", ".tok", origs);
  assert.ok(redact.worstNearest <= TOLERANCE, "redact: keyword drifts more than one line");
  await scrollTo(page, '[data-testid="redact-source-textarea"]', 0.5);
  await shot("02-redact-linked-scroll.png");
  pass("original and redaction preview scroll together");

  // A user scroll landing exactly on a position we set earlier must still be followed.
  const ed = '[data-testid="redact-source-textarea"]';
  await scrollTo(page, ed, 0.3);
  const first = await measure(page, "redact-source-textarea", ".tok", origs);
  await scrollTo(page, "[data-e2e-scroller]", 0.9);
  await scrollTo(page, "[data-e2e-scroller]", first.previewTop / first.previewMax);
  const back = await measure(page, "redact-source-textarea", ".tok", origs);
  assert.ok(Math.abs(back.editorTop - first.editorTop) < 3, "returning to a synced position re-syncs");

  // Typing at the caret must not be scrolled away after the preview was the last side scrolled.
  await scrollTo(page, "[data-e2e-scroller]", 0.5);
  await editor.evaluate((el) => {
    el.focus({ preventScroll: true });
    const at = el.value.indexOf("第23条");
    el.setSelectionRange(at, at);
  });
  await page.keyboard.type("新");
  const typedTop = await editor.evaluate((el) => el.scrollTop);
  await page.waitForTimeout(400);
  assert.ok(Math.abs((await editor.evaluate((el) => el.scrollTop)) - typedTop) < 1, "typing keeps the editor still");
  await page.setViewportSize({ width: 1120, height: 760 });
  await page.waitForTimeout(200);
  const resized = await checkLinked(page, "redact after resize", "redact-source-textarea", ".tok", origs);
  assert.ok(resized.worstNearest <= TOLERANCE);
  await page.setViewportSize({ width: 1320, height: 840 });
  pass("re-sync after return, typing and window resize");

  await page.getByRole("button", { name: "+ 空白" }).click();
  await editor.fill(`${longDoc}\n\n附件`);
  await page.waitForFunction(() => document.querySelectorAll(".preview-surface .tok").length > 100);
  await scrollTo(page, ed, 0.6);
  await page.locator(".queue-item:not(.active)").first().click();
  await page.waitForTimeout(100);
  assert.ok((await editor.evaluate((el) => el.scrollHeight - el.clientHeight)) > 500);
  assert.equal(await editor.evaluate((el) => el.scrollTop), 0, "switching documents starts at the top");

  // AI rewrote some markers; the long originals re-wrap the restored side.
  const redactedLong = await page.evaluate(({ longDoc, origs, tokens }) => {
    let cursor = 0;
    let out = "";
    origs.forEach((o, i) => {
      const at = longDoc.indexOf(o, cursor);
      out += longDoc.slice(cursor, at) + (i % 5 === 0 ? tokens[i].replace("〔", "[ ").replace("〕", " ]") : tokens[i]);
      cursor = at + o.length;
    });
    return out + longDoc.slice(cursor);
  }, { longDoc, origs, tokens });
  // Keep the demo drafts in the queue: 「全部文档一键确认」 only shows for two or more drafts.
  await openRestoreDemo(page);
  await page.getByTestId("restore-add-blank-btn").click();
  await page.getByTestId("restore-ai-textarea").fill(redactedLong);
  await page.waitForFunction(() => document.querySelectorAll(".preview-surface .tok-fuzzy").length > 10);
  const markers = redactedLong.match(/(?:〔|\[ )[一-龥]\d{2,}(?: \]|〕)/g);
  const sel = ".tok-restored, .tok-fuzzy";
  assert.equal(await page.locator(`.preview-surface :is(${sel})`).count(), markers.length);
  const fuzzy = await checkLinked(page, "restore (unconfirmed)", "restore-ai-textarea", sel, markers);
  assert.ok(fuzzy.worstNearest <= TOLERANCE);
  await scrollTo(page, '[data-testid="restore-ai-textarea"]', 0.5);
  await shot("03-restore-linked-scroll.png");

  await page.getByRole("button", { name: "全部文档一键确认" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".preview-surface .tok-fuzzy").length === 0);
  const confirmed = await checkLinked(page, "restore (confirmed)", "restore-ai-textarea", sel, markers);
  assert.ok(confirmed.worstNearest <= TOLERANCE);
  await scrollTo(page, "[data-e2e-scroller]", 0.75);
  await shot("04-restore-confirmed-linked-scroll.png");
  pass("AI draft and restored text scroll together");

  assert.deepEqual(errors, [], "no console or page errors");
  pass("no console errors");
} finally {
  await browser?.close();
  vite.kill();
}
