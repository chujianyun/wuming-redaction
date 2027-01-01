// 问题反馈与严格纯离线模式：开启时不发出任何请求，关闭时可提交并计入安全白盒。
// 反馈地址在浏览器层全部拦截，不会提交到真实服务。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1437);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261215-feedback-strict-offline")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEY = "wuming_redaction_settings_v1";
const BASE = { version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true };
fs.mkdirSync(OUT_DIR, { recursive: true });

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const pageErrors = [];

async function openApp(settings, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1320, height: 800 }, ...options });
  const page = await context.newPage();
  const external = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await context.route(
    (url) => url.hostname !== "127.0.0.1" && url.protocol.startsWith("http"),
    async (route) => {
      external.push({ url: route.request().url(), body: route.request().postData() });
      await route.fulfill({
        status: 200,
        headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" },
        json: { ok: true, id: 42 },
      });
    }
  );
  await page.addInitScript(
    ([key, value]) => localStorage.getItem(key) ?? localStorage.setItem(key, value),
    [KEY, JSON.stringify({ ...BASE, ...settings })]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page, external };
}

const shot = (page, file) => page.screenshot({ path: path.join(OUT_DIR, file) });

try {
  // 1. 开启纯离线：只有说明，没有输入框、截图和提交按钮，也没有请求
  {
    const { context, page, external } = await openApp({ strictOfflineMode: true });
    await page.getByTestId("help-menu-btn").click();
    await page.getByTestId("feedback-btn").click();
    const dialog = page.getByRole("dialog", { name: "问题反馈" });
    await dialog.getByTestId("feedback-offline-notice").waitFor();
    assert.equal(await dialog.locator("textarea").count(), 0);
    assert.equal(await dialog.locator("img").count(), 0);
    assert.equal(await dialog.getByRole("button", { name: "提交", exact: true }).count(), 0);
    await shot(page, "01-strict-offline-blocked.png");

    // 2. 去设置关闭该模式后，可以正常提交
    await dialog.getByTestId("feedback-open-security").click();
    const toggle = page.getByTestId("strict-offline-toggle");
    await toggle.waitFor();
    assert.equal(await toggle.isChecked(), true);
    await shot(page, "02-security-settings.png");
    assert.equal(external.length, 0, "纯离线模式下不应有任何外部请求");
    await toggle.uncheck();
    await page.keyboard.press("Escape");
    await page.getByTestId("help-menu-btn").click();
    await page.getByTestId("feedback-btn").click();
    await dialog.locator("textarea").waitFor();
    console.log("PASS 纯离线模式拦截，关闭后恢复");
    await context.close();
  }

  // 3. 标准模式：默认不自动截屏、展示隐私提示，支持手动截取当前窗口并移除后提交，计入安全白盒
  {
    const { context, page, external } = await openApp({});
    await page.getByTestId("help-menu-btn").click();
    await page.getByTestId("feedback-btn").click();
    const dialog = page.getByRole("dialog", { name: "问题反馈" });
    await dialog.getByText("默认当天会处理").waitFor();
    const privacyHint = dialog.getByTestId("feedback-privacy-hint");
    await privacyHint.waitFor();
    assert.ok((await privacyHint.innerText()).includes("请勿上传包含未脱敏文档原文或真实隐私的截图"));
    assert.equal(await dialog.locator("img").count(), 0, "默认打开反馈弹窗不应自动截屏");
    assert.equal(await dialog.getByTestId("feedback-screenshot-hint").count(), 0);
    await dialog.locator("textarea").fill("自动化测试反馈");
    await shot(page, "03-standard-mode-form.png");
    await dialog.getByTestId("feedback-capture-btn").click();
    await dialog.getByTestId("feedback-screenshot-hint").waitFor();
    assert.equal(await dialog.locator("img").count(), 1, "点击手动截屏按钮后应添加 1 张当前窗口截图");
    await dialog.getByRole("button", { name: "移除截图" }).click();
    assert.equal(await dialog.locator("img").count(), 0);
    assert.equal(await dialog.getByTestId("feedback-screenshot-hint").count(), 0);
    await dialog.getByRole("button", { name: "提交", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(external.length, 1);
    const body = JSON.parse(external[0].body);
    assert.equal(body.content, "自动化测试反馈");
    assert.deepEqual(body.screenshots, []);

    await page.getByTestId("security-whitebox-trigger").click();
    await page.getByTestId("security-outbound-list").waitFor();
    assert.equal((await page.getByTestId("security-outbound-count").innerText()).trim(), "1 次");
    const list = await page.getByTestId("security-outbound-list").innerText();
    assert.ok(list.includes("问题反馈") && list.includes("admin.wumingai.xyz"), list);
    await shot(page, "04-whitebox-record.png");
    console.log("PASS 标准模式默认不截屏、手动截屏可添加移除并计入安全白盒");
    await context.close();
  }

  // 4. 窗口已打开、提交前模式才生效：发送那一刻仍会拦住
  {
    const { context, page, external } = await openApp({});
    await page.getByTestId("help-menu-btn").click();
    await page.getByTestId("feedback-btn").click();
    const dialog = page.getByRole("dialog", { name: "问题反馈" });
    await dialog.locator("textarea").fill("不应发出");
    await page.evaluate(([key, base]) => {
      localStorage.setItem(key, JSON.stringify({ ...base, strictOfflineMode: true }));
    }, [KEY, BASE]);
    await dialog.getByRole("button", { name: "提交", exact: true }).click();
    await dialog.getByText("反馈没有发送").waitFor();
    assert.equal(external.length, 0);
    await shot(page, "05-blocked-at-submit.png");
    console.log("PASS 提交瞬间再次检查并拦截");
    await context.close();
  }

  // 5. 最小窗口 + 深色外观：窗口完整显示，没有裁切
  for (const strictOfflineMode of [true, false]) {
    const viewport = { width: 1060, height: 680 };
    const { context, page } = await openApp({ strictOfflineMode }, { viewport, colorScheme: "dark" });
    await page.getByTestId("help-menu-btn").click();
    await page.getByTestId("feedback-btn").click();
    const dialog = page.getByRole("dialog", { name: "问题反馈" });
    await dialog.waitFor();
    if (!strictOfflineMode) {
      await dialog.getByTestId("feedback-privacy-hint").waitFor();
      await dialog.getByTestId("feedback-capture-btn").click();
      await dialog.getByTestId("feedback-screenshot-hint").waitFor();
    }
    const box = await dialog.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= viewport.height, `窗口被裁切: ${JSON.stringify(box)}`);
    await shot(page, strictOfflineMode ? "09-min-dark-blocked.png" : "10-min-dark-standard.png");
    await context.close();
  }
  console.log("PASS 最小窗口与深色外观无裁切");

  assert.deepEqual(pageErrors, []);
} finally {
  await browser.close();
  vite.kill();
}
