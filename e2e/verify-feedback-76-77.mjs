// 端到端验证 2026-12-25 用户反馈 #76 / #77：
// 1. #77：只要前端监听了 onCloseRequested，Tauri 就会在回调后调用 destroy()，权限清单必须放行；
//         并在模拟的 Tauri 环境里点 ✕，核对保存正常、保存卡死两种情况都会发出 destroy；
// 2. #76：倍率浮层与设置页使用新文案，算例仍然正确。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1496);
const OUT_DIR = path.resolve(process.env.SCREENSHOT_DIR || outDir("20261225-feedback-76-77"));
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const COPY = "脱敏文中的金额均显示为乘以倍率后的值，还原时自动换回原值。";
fs.mkdirSync(OUT_DIR, { recursive: true });

const appSource = fs.readFileSync("src/App.tsx", "utf8");
const { permissions } = JSON.parse(fs.readFileSync("src-tauri/capabilities/default.json", "utf8"));
if (appSource.includes("onCloseRequested")) {
  assert.ok(permissions.includes("core:window:allow-destroy"), "#77 missing core:window:allow-destroy");
}
console.log("  [#77] allow-destroy granted");

const vite = spawn(path.resolve("node_modules/.bin/vite"), [
  "--host", "127.0.0.1", "--port", String(PORT), "--strictPort",
]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});
const browser = await chromium.launch({ executablePath: CHROME_PATH });

try {
  const context = await browser.newContext({
    viewport: { width: 1283, height: 809 }, colorScheme: "light", deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({
      version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true,
      rules: { redactionMode: "synthetic", keepEntitySuffix: true, amountProportionalScale: true, amountScaleCustomFactor: 18700 },
    }));
  });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "+ 空白" }).click();
  await page.getByTestId("redact-source-textarea").fill("海湾二期风电项目追加资本金投资 4850.5 万元。");
  await page.waitForTimeout(450);
  await page.getByTestId("amount-scale-badge").click();
  const box = (await page.getByTestId("amount-scale-whitebox").innerText()).replace(/\s+/g, " ");
  console.log("  [#76 popover]", box);
  assert.ok(box.includes(COPY) && box.includes("9070.4") && !box.includes("除法"));
  await page.screenshot({ path: path.join(OUT_DIR, "01-fb76-popover.png") });
  await page.keyboard.press("Escape");
  await page.getByTestId("settings-btn").click();
  await page.getByTestId("settings-nav-rules").click();
  const setting = page.getByTestId("amount-scale-setting");
  await setting.scrollIntoViewIfNeeded();
  const text = await setting.innerText();
  assert.ok(text.includes(COPY) && text.includes("修改倍率不影响旧 .wmap 还原") && !text.includes("除法"));
  await page.screenshot({ path: path.join(OUT_DIR, "02-fb76-settings.png") });
  assert.deepEqual(errors, []);
  await context.close();

  // 模拟 Windows 版 Tauri：记录 IPC 调用，把 close 转成 close-requested 事件，与真实运行时一致。
  for (const hang of [false, true]) {
    const winContext = await browser.newContext({
      viewport: { width: 1283, height: 809 },
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
    });
    const win = await winContext.newPage();
    await win.addInitScript((hangSave) => {
      Object.defineProperty(navigator, "platform", { get: () => "Win32" });
      const callbacks = new Map();
      const listeners = [];
      let id = 0;
      window.__calls = [];
      window.__hang = false;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
        transformCallback(cb) { callbacks.set(++id, cb); return id; },
        unregisterCallback(i) { callbacks.delete(i); },
        convertFileSrc: (p) => p,
        async invoke(cmd, args) {
          window.__calls.push({ cmd, t: performance.now() });
          if (cmd === "plugin:event|listen") { listeners.push(args); return id; }
          if (cmd === "plugin:window|close") {
            for (const l of listeners.filter((x) => x.event === "tauri://close-requested")) {
              callbacks.get(l.handler)?.({ event: l.event, id: 1, payload: null });
            }
            return null;
          }
          if (cmd === "plugin:window|is_maximized") return false;
          if (hangSave && window.__hang && /save/.test(cmd)) return new Promise(() => {});
          throw new Error(`mock: ${cmd}`);
        },
      };
    }, hang);
    await win.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
    await win.waitForFunction(() => window.__calls.filter((c) => c.cmd === "plugin:event|listen").length > 1);
    await win.waitForTimeout(500);
    if (hang) {
      // 让设置保存队列里留下一个永不返回的写入
      await win.evaluate(() => { window.__hang = true; });
      await win.getByTestId("disclaimer-accept-checkbox").click();
      await win.getByTestId("disclaimer-accept-btn").click();
      await win.waitForFunction(() => window.__calls.some((c) => c.cmd === "cmd_save_settings"));
    }
    const start = await win.evaluate(() => {
      const t = performance.now();
      document.querySelector('[data-testid="win-close-btn"]').click();
      return t;
    });
    await win.waitForFunction(() => window.__calls.some((c) => c.cmd === "plugin:window|destroy"), undefined, { timeout: 5000 });
    const ms = await win.evaluate((t) => window.__calls.find((c) => c.cmd === "plugin:window|destroy").t - t, start);
    const saves = await win.evaluate(() => window.__calls.filter((c) => /save/.test(c.cmd)).map((c) => c.cmd));
    console.log(`  [#77] hang=${hang} destroy after ${Math.round(ms)}ms saves=${saves}`);
    if (hang) assert.ok(ms > 2500 && ms < 4500, `stuck save should close at ~3s, got ${ms}`);
    else assert.ok(ms < 1000, `normal close too slow: ${ms}`);
    await winContext.close();
  }
  console.log("ALL FEEDBACK 76/77 E2E CHECKS PASSED.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
