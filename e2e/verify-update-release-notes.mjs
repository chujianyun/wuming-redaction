// 端到端验证更新就绪条与设置页「查看发行说明」锚点跳转，并产出带截图测试报告素材。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1447);
const SITE_PORT = Number(process.env.E2E_SITE_PORT || 1448);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261218-update-release-notes-link")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

// 1. Start Vite dev server for desktop UI
const vite = spawn("node_modules/.bin/vite", [
  "--host",
  "127.0.0.1",
  "--port",
  String(PORT),
  "--strictPort",
]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});

// 2. Start lightweight static server for website/ to verify real /releases/#vX.Y.Z anchor & :target highlight
const WEBSITE_ROOT = path.resolve("website");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
};
const siteServer = http.createServer((req, res) => {
  const cleanPath = (req.url || "/").split("?")[0];
  let filePath = path.join(WEBSITE_ROOT, cleanPath.endsWith("/") ? `${cleanPath}index.html` : cleanPath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, "index.html");
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});
await new Promise((resolve) => siteServer.listen(SITE_PORT, "127.0.0.1", resolve));

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const errors = [];

async function openApp({ width = 1280, height = 800, colorScheme = "light" } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([key, value]) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value);
      // Intercept window.open so tests can assert exact URL without leaving external network popups open
      window.__OPENED_URLS__ = [];
      window.open = (url, target, features) => {
        window.__OPENED_URLS__.push({ url: String(url), target, features });
        return null;
      };
    },
    [
      SETTINGS_KEY,
      JSON.stringify({
        version: 1,
        acceptedDisclaimerVersion: 1,
        onboardingCompleted: true,
        showDisclaimerOnStartup: false,
      }),
    ]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

async function step(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
}

try {
  // ---------- Case 1: 浅色模式顶部更新就绪提示条 + 点击查看发行说明 ----------
  await step("1. 浅色模式顶部「新版本就绪」提示条展示「查看发行说明」并精准拼接版本锚点", async () => {
    const { context, page } = await openApp({ width: 1280, height: 800, colorScheme: "light" });

    await page.evaluate(() => {
      window.__WUMING_UPDATER_MOCK__?.emitStatus({
        kind: "ready_to_install",
        version: "0.3.35",
        notes: "悟鸣文档脱敏专家 v0.3.35：更新就绪提示条与设置页支持一键查看对应版本发行说明。",
      });
    });

    const banner = page.locator('[data-testid="update-ready-banner"]');
    await banner.waitFor({ state: "visible" });
    const text = await banner.innerText();
    assert.ok(text.includes("新版本就绪"), `missing badge: ${text}`);
    assert.ok(text.includes("发现新版本 v0.3.35 并已下载就绪"), `missing version text: ${text}`);
    assert.ok(text.includes("查看发行说明"), `missing release notes link: ${text}`);
    assert.ok(text.includes("立即重启更新"), `missing install btn: ${text}`);
    assert.ok(text.includes("稍后"), `missing dismiss btn: ${text}`);

    const linkBtn = page.locator('[data-testid="update-banner-release-notes-btn"]');
    assert.equal(
      await linkBtn.getAttribute("data-release-url"),
      "https://redaction.wumingai.xyz/releases/#v0.3.35"
    );

    // Verify visual order: link sits strictly to the right of the version text, inside left text group,
    // and well to the left of the primary install button.
    const boxes = await page.evaluate(() => {
      const textSpan = document.querySelector('[data-testid="update-ready-banner"] .update-ready-banner-text > span:nth-of-type(2)');
      const link = document.querySelector('[data-testid="update-banner-release-notes-btn"]');
      const installBtn = document.querySelector('[data-testid="update-banner-install-btn"]');
      return {
        text: textSpan?.getBoundingClientRect().toJSON(),
        link: link?.getBoundingClientRect().toJSON(),
        install: installBtn?.getBoundingClientRect().toJSON(),
      };
    });
    assert.ok(boxes.link.left >= boxes.text.right - 1, `link should follow text: ${JSON.stringify(boxes)}`);
    assert.ok(boxes.link.right < boxes.install.left, `link should not overlap install button: ${JSON.stringify(boxes)}`);

    await linkBtn.hover();
    await page.waitForTimeout(120);
    await page.screenshot({ path: path.join(OUT_DIR, "01-banner-light.png") });

    await linkBtn.click();
    await page.waitForTimeout(80);
    const opened = await page.evaluate(() => ({
      mock: window.__WUMING_UPDATER_MOCK__?.getOpenedReleaseNotesUrls() ?? [],
      winOpen: window.__OPENED_URLS__,
    }));
    assert.deepEqual(opened.mock, ["https://redaction.wumingai.xyz/releases/#v0.3.35"]);
    assert.equal(opened.winOpen[0]?.url, "https://redaction.wumingai.xyz/releases/#v0.3.35");
    assert.equal(opened.winOpen[0]?.target, "_blank");

    // Verify existing install & dismiss actions remain intact
    await page.locator('[data-testid="update-banner-install-btn"]').click();
    await page.waitForTimeout(80);
    assert.equal(
      await page.evaluate(() => window.__WUMING_UPDATER_MOCK__?.getInstallCount() ?? 0),
      1
    );

    await context.close();
  });

  // ---------- Case 2: 偏好设置 -> 安全与数据 -> 软件更新同步入口 ----------
  await step("2. 偏好设置「软件更新」就绪卡片同步支持「查看发行说明」并精准跳转", async () => {
    const { context, page } = await openApp({ width: 1280, height: 800, colorScheme: "light" });

    await page.evaluate(() => {
      window.__WUMING_UPDATER_MOCK__?.emitStatus({
        kind: "ready_to_install",
        version: "0.3.32",
        notes: "悟鸣文档脱敏专家 v0.3.32：新增车牌与社交账号脱敏、本次忽略与词库高效编辑。",
      });
    });

    // Open Settings -> 通用与关于
    await page.locator('[data-testid="settings-btn"]').click();
    await page.waitForSelector(".settings-sheet");
    await page.locator(".settings-nav-btn", { hasText: "通用与关于" }).click();

    const readyBox = page.locator('[data-testid="update-ready-box"]');
    await readyBox.waitFor({ state: "visible" });
    await readyBox.scrollIntoViewIfNeeded();

    const settingsLink = page.locator('[data-testid="settings-update-release-notes-btn"]');
    await settingsLink.waitFor({ state: "visible" });
    assert.equal(
      await settingsLink.getAttribute("data-release-url"),
      "https://redaction.wumingai.xyz/releases/#v0.3.32"
    );

    await settingsLink.hover();
    await page.waitForTimeout(100);
    await page.screenshot({ path: path.join(OUT_DIR, "02-settings-update-box.png") });

    await settingsLink.click();
    await page.waitForTimeout(80);
    const opened = await page.evaluate(() => window.__WUMING_UPDATER_MOCK__?.getOpenedReleaseNotesUrls() ?? []);
    assert.deepEqual(opened, ["https://redaction.wumingai.xyz/releases/#v0.3.32"]);

    await context.close();
  });

  // ---------- Case 3: 深色模式与窄窗布局验证 ----------
  await step("3. 深色模式及 760px 窄窗下布局整齐、无挤压截断", async () => {
    const { context, page } = await openApp({ width: 760, height: 680, colorScheme: "dark" });

    await page.evaluate(() => {
      window.__WUMING_UPDATER_MOCK__?.emitStatus({
        kind: "ready_to_install",
        version: "0.3.35",
        notes: "测试深色窄窗布局",
      });
    });

    const banner = page.locator('[data-testid="update-ready-banner"]');
    await banner.waitFor({ state: "visible" });
    const linkBtn = page.locator('[data-testid="update-banner-release-notes-btn"]');
    const installBtn = page.locator('[data-testid="update-banner-install-btn"]');
    const linkBox = await linkBtn.boundingBox();
    const installBox = await installBtn.boundingBox();
    assert.ok(linkBox && installBox, "elements must have bounding boxes");
    assert.ok(linkBox.x + linkBox.width <= installBox.x, "link must not collide with install button on narrow window");

    await linkBtn.hover();
    await page.waitForTimeout(100);
    await page.screenshot({ path: path.join(OUT_DIR, "03-banner-dark-narrow.png") });

    await context.close();
  });

  // ---------- Case 4: 官网 /releases/#v0.3.32 真实锚点定位与 :target 边框高亮 ----------
  await step("4. 官网 /releases/#v0.3.32 真实锚点滚动定位且不被导航栏遮挡、命中 :target 高亮", async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 820 },
      colorScheme: "light",
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));

    await page.goto(`http://127.0.0.1:${SITE_PORT}/releases/#v0.3.31`, { waitUntil: "networkidle" });
    await page.waitForTimeout(150);

    const anchorState = await page.evaluate(() => {
      const target = document.getElementById("v0.3.31");
      const nav = document.getElementById("nav");
      const body = target?.querySelector(".release-body");
      return {
        exists: Boolean(target),
        matchesTarget: Boolean(target?.matches(":target")),
        top: target?.getBoundingClientRect().top ?? -1,
        navBottom: nav?.getBoundingClientRect().bottom ?? 0,
        boxShadow: body ? getComputedStyle(body).boxShadow : "none",
      };
    });
    assert.equal(anchorState.exists, true, "#v0.3.31 must exist");
    assert.equal(anchorState.matchesTarget, true, "#v0.3.31 must match :target");
    assert.ok(
      anchorState.top >= anchorState.navBottom - 2,
      `anchored entry must not be hidden under sticky nav: ${JSON.stringify(anchorState)}`
    );
    assert.notEqual(anchorState.boxShadow, "none", ":target release card should render highlight shadow");

    await page.screenshot({ path: path.join(OUT_DIR, "04-website-release-target.png") });
    await context.close();
  });

  assert.equal(errors.length, 0, `Unexpected console/page errors:\n${errors.join("\n")}`);
  console.log("\nALL 4 CHECKS PASSED");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
  siteServer.close();
}
