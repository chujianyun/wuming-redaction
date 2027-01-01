import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const CHROME_PATH =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const REPORT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261215-docs-and-onboarding")
);
const WEBSITE_DIR = path.resolve("website");
fs.mkdirSync(REPORT_DIR, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
};

function startWebsiteServer() {
  const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || "/").split("?")[0];
    if (cleanUrl.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end("{}");
      return;
    }
    let rel = cleanUrl === "/" ? "index.html" : cleanUrl.replace(/^\/+/, "");
    if (rel.endsWith("/")) rel += "index.html";
    let fullPath = path.resolve(WEBSITE_DIR, rel);
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
      fullPath = path.join(fullPath, "index.html");
    }
    if (!fullPath.startsWith(WEBSITE_DIR) || !fs.existsSync(fullPath)) {
      console.error("404:", cleanUrl);
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    fs.createReadStream(fullPath).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function waitForUrl(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function assertStepLayout(page, expectedIndicator, expectedTextFragments) {
  const indicator = page.locator('[data-testid="onboarding-step"]');
  await indicator.waitFor({ state: "visible" });
  assert.equal((await indicator.innerText()).trim(), expectedIndicator);
  await page.waitForTimeout(240);

  const card = page.locator('[data-testid="onboarding-card"]');
  const spotlight = page.locator('[data-testid="onboarding-spotlight"]');
  await card.waitFor({ state: "visible" });
  await spotlight.waitFor({ state: "visible" });

  const cardText = await card.innerText();
  for (const frag of expectedTextFragments) {
    assert.ok(cardText.includes(frag), `Step ${expectedIndicator} missing "${frag}" in:\n${cardText}`);
  }

  const vp = page.viewportSize();
  const sBox = await spotlight.boundingBox();
  const cBox = await card.boundingBox();
  assert.ok(sBox && cBox, "spotlight and card must have bounding boxes");
  assert.ok(cBox.x >= 0 && cBox.y >= 0 && cBox.x + cBox.width <= vp.width + 1 && cBox.y + cBox.height <= vp.height + 1, "card must stay in viewport");
  const overlaps =
    cBox.x < sBox.x + sBox.width - 2 &&
    cBox.x + cBox.width > sBox.x + 2 &&
    cBox.y < sBox.y + sBox.height - 2 &&
    cBox.y + cBox.height > sBox.y + 2;
  assert.equal(overlaps, false, `card must not overlap spotlight at ${expectedIndicator}`);

  const btnBoxes = await card.locator("button").evaluateAll((els) =>
    els.map((el) => ({ text: el.textContent?.trim() || "", rect: el.getBoundingClientRect().toJSON() }))
  );
  for (const b of btnBoxes) {
    assert.ok(
      b.rect.left >= cBox.x - 1 &&
        b.rect.right <= cBox.x + cBox.width + 1 &&
        b.rect.top >= cBox.y - 1 &&
        b.rect.bottom <= cBox.y + cBox.height + 1,
      `button "${b.text}" overflows onboarding card at ${expectedIndicator}: btn=${JSON.stringify(b.rect)}, card=${JSON.stringify(cBox)}`
    );
  }
}

async function run() {
  const port = Number(process.env.E2E_PORT || 4179);
  const appUrl = `http://127.0.0.1:${port}/`;
  const previewProc = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    stdio: "pipe",
  });
  const { server: siteServer, url: siteUrl } = await startWebsiteServer();
  let browser;
  const errors = [];

  try {
    await waitForUrl(appUrl);
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });

    // 1. First run: 3-step guide after the disclaimer (Light)
    const ctx = await browser.newContext({ viewport: { width: 1320, height: 840 }, colorScheme: "light" });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`app pageerror: ${e}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`app console.error: ${m.text()}`);
    });

    await page.goto(appUrl, { waitUntil: "networkidle" });
    await page.locator('[data-testid="disclaimer-accept-checkbox"]').check();
    await page.locator('[data-testid="disclaimer-accept-btn"]').click();

    await assertStepLayout(page, "1/3", ["拖入或导入文件", "全程在本机离线处理，请放心使用。", "跳过"]);
    await page.screenshot({ path: path.join(REPORT_DIR, "01-onboarding-step1-light.png") });

    // Forward, back, forward again
    const next = page.locator('[data-testid="onboarding-next"]');
    await next.click();
    await assertStepLayout(page, "2/3", ["看一遍，再导出", "原文件不动", "口令要记住"]);
    await page.locator('[data-testid="onboarding-prev"]').click();
    await assertStepLayout(page, "1/3", ["全程在本机离线处理，请放心使用。"]);
    await next.click();
    await next.click();
    await assertStepLayout(page, "3/3", ["文档还原", "开始使用"]);
    await page.screenshot({ path: path.join(REPORT_DIR, "03-onboarding-step3-light.png") });
    await next.click();
    await page.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });

    // Reopen from the dictionary page; Esc closes it and returns there
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.locator('[data-testid="help-menu-btn"]').click();
    await page.locator('[data-testid="onboarding-open-btn"]').click();
    await assertStepLayout(page, "1/3", ["全程在本机离线处理，请放心使用。"]);
    await page.keyboard.press("Escape");
    await page.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });
    assert.equal(await page.locator('[data-testid="dict-tab-btn"]').getAttribute("aria-pressed"), "true");
    await ctx.close();

    // 2. Dark mode, last step (centered nav tabs)
    const darkCtx = await browser.newContext({ viewport: { width: 1320, height: 840 }, colorScheme: "dark" });
    const darkPage = await darkCtx.newPage();
    await darkPage.addInitScript(() => {
      localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true, themeMode: "dark" }));
    });
    await darkPage.goto(appUrl, { waitUntil: "networkidle" });
    await darkPage.locator('[data-testid="help-menu-btn"]').click();
    await darkPage.locator('[data-testid="onboarding-open-btn"]').click();
    for (let i = 0; i < 2; i++) await darkPage.locator('[data-testid="onboarding-next"]').click();
    await assertStepLayout(darkPage, "3/3", ["文档还原"]);
    await darkPage.screenshot({ path: path.join(REPORT_DIR, "04-onboarding-step3-dark.png") });
    await darkCtx.close();

    // 3. Verify all website docs pages
    const siteCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    const sitePage = await siteCtx.newPage();
    sitePage.on("pageerror", (e) => errors.push(`site pageerror: ${e}`));
    sitePage.on("console", (m) => {
      if (m.type() === "error") errors.push(`site console.error: ${m.text()}`);
    });

    const pagesToCheck = [
      { path: "/docs/", mustHave: ["使用引导", "底部状态栏", "同色标记", "待确认", "已脱敏文件", "词库与白名单"] },
      { path: "/docs/features/", mustHave: ["已删除的修订：", "文本框：", "文档脱敏和文档还原都能双向滚动", "点任一侧的彩色词，另一侧就会框出对应位置", "重复的词也能逐处核对", "黄底「待确认」提示", "已脱敏文件"], shot: "05-docs-features.png" },
      { path: "/docs/privacy/", mustHave: ["WPS", "底部状态栏"] },
      { path: "/docs/faq/", mustHave: ["已删除的修订：", "文本框：", "待确认", "已脱敏文件", "词库与白名单"], shot: "06-docs-faq.png" },
      { path: "/releases/", mustHave: ["v0.3.8", "同步最新功能的 5 步新手引导与全站使用文档"] },
    ];

    for (const item of pagesToCheck) {
      const resp = await sitePage.goto(`${siteUrl}${item.path}`, { waitUntil: "networkidle" });
      assert.equal(resp.status(), 200, `Expected 200 for ${item.path}`);
      if (item.path === "/docs/faq/") {
        await sitePage.evaluate(() => {
          document.querySelectorAll("details.faq-item").forEach((d) => {
            d.open = true;
          });
        });
      }
      const text = await sitePage.locator("body").innerText();
      for (const kw of item.mustHave) {
        assert.ok(text.includes(kw), `${item.path} missing "${kw}"`);
      }
      const overflow = await sitePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(overflow, false, `${item.path} has horizontal overflow`);
      if (item.shot) {
        await sitePage.screenshot({ path: path.join(REPORT_DIR, item.shot), fullPage: false });
      }
    }
    await siteCtx.close();

    assert.deepEqual(errors, [], `Console/page errors: ${errors.join("; ")}`);
    console.log("PASS: All onboarding tour & docs verifications passed!");
  } finally {
    if (browser) await browser.close();
    siteServer.close();
    previewProc.kill("SIGTERM");
  }
}

run().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
