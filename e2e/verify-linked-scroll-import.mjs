// 左右两栏同步滚动，走真实路径：软件打开时队列为空，导入文件后不切页直接滚。
// 脱敏页：空队列导入、清空后再导入；还原页：空队列导入。每次两个方向都滚。
// ENGINE=webkit runs the engine family used by the macOS app; default is Chrome.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1507);
const URL = `http://127.0.0.1:${PORT}/`;
const ENGINE = process.env.ENGINE || "chromium";
const OUT_DIR = path.resolve(process.env.SCREENSHOT_DIR || path.join(os.tmpdir(), "wuming-linked-scroll-import"));
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
fs.mkdirSync(OUT_DIR, { recursive: true });

const doc = Array.from({ length: 60 }, (_, i) => `第${i + 1}条 联系人电话 139000${String(10000 + i)}，${"双方按约定推进现场勘察与联合调试，".repeat((i % 4) + 1)}`).join("\n\n");
// ONLY=restore skips the redaction page checks.
const ONLY = process.env.ONLY;
const file = (name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(doc) });

const server = spawn(path.resolve("node_modules/.bin/vite"), ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { stdio: "ignore" });
let browser;
try {
  for (let i = 0; ; i += 1) {
    if (server.exitCode !== null || i > 60) throw new Error("vite did not start");
    if (await fetch(URL).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = ENGINE === "webkit"
    ? await webkit.launch(process.env.WEBKIT_PATH ? { executablePath: process.env.WEBKIT_PATH } : {})
    : await chromium.launch({ executablePath: CHROME_PATH });
  const page = await browser.newPage({ viewport: { width: 1320, height: 840 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() =>
    localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true }))
  );
  await page.goto(URL, { waitUntil: "networkidle" });

  // Sets one side and reports how far down (0-1) each side ends up.
  const scroll = (editorId, side, ratio) =>
    page.evaluate(async ({ editorId, side, ratio }) => {
      const left = document.querySelector(`[data-testid="${editorId}"]`);
      const right = document.querySelector(".preview-surface").parentElement;
      const max = (el) => el.scrollHeight - el.clientHeight;
      const driver = side === "left" ? left : right;
      driver.scrollTop = ratio * max(driver);
      for (let i = 0; i < 4; i += 1) await new Promise(requestAnimationFrame);
      return { left: left.scrollTop / max(left), right: right.scrollTop / max(right), room: Math.min(max(left), max(right)) };
    }, { editorId, side, ratio });
  const bothWays = async (label, editorId) => {
    for (const [side, ratio] of [["left", 0.5], ["right", 0.9], ["left", 0.2], ["right", 0], ["left", 1]]) {
      const at = await scroll(editorId, side, ratio);
      assert.ok(at.room > 500, `${label}: document must be scrollable`);
      assert.ok(Math.abs(at.left - at.right) < 0.05, `${label}: scrolling ${side} to ${ratio} left the sides at ${JSON.stringify(at)}`);
    }
    await scroll(editorId, "left", 0.5);
    console.log(`PASS ${label}`);
  };

  const clearQueue = async () => {
    await page.locator(".queue-pane").getByRole("button", { name: "清空", exact: true }).click();
    await page.getByTestId("empty-workspace-pane").waitFor();
  };

  await page.getByTestId("empty-workspace-pane").waitFor();
  assert.equal(await page.getByTestId("redact-source-textarea").count(), 0, "the queue starts empty, without an editor");
  const redactInput = page.locator(".queue-pane input[accept]");
  const ready = (selector) => page.waitForFunction((s) => document.querySelectorAll(s).length > 40, `.preview-surface ${selector}`);
  await redactInput.setInputFiles(file("合同.txt"));
  await ready(".tok");
  if (ONLY !== "restore") await bothWays("脱敏页：空队列导入后两个方向都同步", "redact-source-textarea");
  await page.screenshot({ path: path.join(OUT_DIR, "01-redact-after-import.png") });

  await clearQueue();
  await redactInput.setInputFiles(file("合同二.txt"));
  await ready(".tok");
  if (ONLY !== "restore") await bothWays("脱敏页：清空后再导入仍然同步", "redact-source-textarea");

  const redacted = await page.locator(".preview-surface").evaluate((el) => el.textContent);
  // With documents in the redaction queue the restore page fills itself with a demo.
  await clearQueue();
  await page.locator(".seg-btn", { hasText: "批量还原" }).click();
  await page.getByTestId("restore-empty-actions").waitFor();
  await page.getByTestId("restore-file-input").setInputFiles({ name: "AI稿.txt", mimeType: "text/plain", buffer: Buffer.from(redacted) });
  await page.getByRole("button", { name: /用本次脱敏/ }).click();
  await ready(".tok-restored");
  await bothWays("还原页：空队列导入后两个方向都同步", "restore-ai-textarea");
  await page.screenshot({ path: path.join(OUT_DIR, "02-restore-after-import.png") });

  // With results already available, backdrop and textarea mount in the same commit.
  // A working scrollbar alone does not prove the user is seeing the right words.
  if (ONLY !== "restore") {
    // Start with fresh queues so the auto-generated return draft does not
    // contaminate the empty-restore import scenario above.
    await page.reload();
    await page.getByTestId("empty-workspace-pane").waitFor();
    await redactInput.setInputFiles(file("重复核对.txt"));
    await ready(".tok");
    for (let round = 1; round <= 3; round++) {
      for (const [tab, editorId, marks, tokens] of [
        ["批量还原", "restore-ai-textarea", ".src-restore-tok", ".tok-restored, .tok-fuzzy"],
        ["批量脱敏", "redact-source-textarea", ".src-tok", ".tok"],
      ]) {
        await page.locator(".seg-btn", { hasText: tab }).click();
        await page.waitForFunction((s) => document.querySelectorAll(s).length >= 60, marks);
        for (const [side, ratio] of [["left", 0.5], ["right", 0.75]]) {
          await scroll(editorId, side, ratio);
          const seen = await page.evaluate(({ marks, tokens }) => {
            const source = document.querySelector(".editor-textarea");
            const painted = document.querySelector(".editor-backdrop-text");
            const preview = document.querySelector(".preview-surface");
            const area = preview.parentElement.getBoundingClientRect();
            const mid = (area.top + area.bottom) / 2;
            const center = (el) => {
              const r = el.getClientRects()[0];
              return (r.top + r.bottom) / 2;
            };
            const left = [...painted.querySelectorAll(marks)];
            const right = [...preview.querySelectorAll(tokens)];
            const index = right.reduce((best, el, i) =>
              Math.abs(center(el) - mid) < Math.abs(center(right[best]) - mid) ? i : best, 0);
            return {
              offset: painted.getBoundingClientRect().top - source.getBoundingClientRect().top + source.scrollTop,
              drift: Math.abs(center(left[index]) - center(right[index])),
              index,
            };
          }, { marks, tokens });
          const label = [round, tab, side, JSON.stringify(seen)].join(" ");
          assert.ok(Math.abs(seen.offset) < 1 && seen.drift < 36, label);
          console.log("PASS", label);
        }
      }
    }
  }

  if (ONLY !== "restore") {
    const address = "delivery." + "abcdefgh".repeat(3) + "@example.org";
    const dense = Array.from({ length: 30 }, (_, i) =>
      `第${i + 1}段 ` + Array(6).fill(address).join("、")).join("\r\n");
    await clearQueue();
    await redactInput.setInputFiles({ ...file("长短混排.txt"), buffer: Buffer.from(dense) });
    const right = page.locator(".preview-surface .tok");
    const left = page.locator(".editor-backdrop-text .src-tok");
    await right.nth(179).waitFor({ state: "attached" });
    await scroll("redact-source-textarea", "right", 0.5);
    const assertPair = async (idx) => {
      await page.waitForFunction(() => document.querySelector(".token-inspector"));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.locator(".src-tok.selected").count(), 1);
      assert.equal(await page.locator(".tok.selected").count(), 1);
      assert.match(await left.nth(idx).getAttribute("class"), /selected/);
      assert.match(await right.nth(idx).getAttribute("class"), /selected/);
      const center = (el) => {
        const rect = el.getClientRects()[0];
        return rect.top + rect.height / 2;
      };
      const dy = Math.abs(await left.nth(idx).evaluate(center) - await right.nth(idx).evaluate(center));
      assert.ok(dy < 2, `occurrence ${idx}: ${dy}px`);
    };
    await right.nth(90).click();
    await assertPair(90);
    await page.keyboard.press("Escape");
    const hit = await left.nth(91).evaluate(el => {
      const rect = el.getClientRects()[0];
      return [rect.left + 8, rect.top + rect.height / 2];
    });
    await page.mouse.click(...hit);
    await assertPair(91);
    console.log("PASS 同一邮箱出现 180 次，双向点词只定位所点的那一次");
  }

  assert.deepEqual(errors, [], "no console or page errors");
} finally {
  await browser?.close();
  server.kill();
}
