import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const WEBSITE_DIR = path.resolve("website");
const OUT_DIR = process.env.WEBSITE_SCREENSHOT_DIR
  ? path.resolve(process.env.WEBSITE_SCREENSHOT_DIR)
  : path.resolve(outDir("website"));
const CHROME_PATH =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

fs.mkdirSync(OUT_DIR, { recursive: true });

// 线上由统计服务提供的接口；本地静态服务器按同样的约定应答，否则页面会报 404。
const API = {
  "/api/visit": () => "{}",
  "/api/releases": () => fs.readFileSync(path.join(WEBSITE_DIR, "releases.json")),
};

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

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || "/").split("?")[0];
    if (API[cleanUrl]) {
      res.writeHead(200, { "Content-Type": MIME[".json"] });
      res.end(API[cleanUrl]());
      return;
    }
    const rel = cleanUrl === "/" ? "index.html" : cleanUrl.replace(/^\/+/, "");
    const fullPath = path.resolve(WEBSITE_DIR, rel);
    if (!fullPath.startsWith(WEBSITE_DIR) || !fs.existsSync(fullPath)) {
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
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function run() {
  const { server, url } = await startStaticServer();
  const consoleErrors = [];
  const pageErrors = [];
  let browser;

  try {
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });

    // 1. Desktop Light Mode
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "light",
    });
    const page = await context.newPage();
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));

    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForSelector("#download-grid .dl-card");

    // Verify all visible images loaded cleanly
    const brokenImages = await page.evaluate(() => {
      return Array.from(document.querySelectorAll("img"))
        .filter((img) => {
          const style = getComputedStyle(img);
          const inHidden = Boolean(img.closest("[hidden]"));
          return !inHidden && style.display !== "none" && (!img.complete || img.naturalWidth === 0);
        })
        .map((img) => img.getAttribute("src"));
    });
    assert.deepEqual(brokenImages, [], `Broken images found: ${brokenImages.join(", ")}`);

    // Verify no horizontal overflow on desktop
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    assert.equal(desktopOverflow, false, "Desktop layout should not overflow horizontally");

    // Verify GitHub links present
    const githubCount = await page.locator('a[href="https://github.com/chujianyun/wuming-redaction"]').count();
    assert.ok(githubCount >= 4, `Expected >=4 GitHub repo links, got ${githubCount}`);

    // Verify Contact cards preserved
    await page.locator('[data-testid="site-contact-wechat-card"]').waitFor({ state: "visible" });
    await page.locator('[data-testid="site-contact-official-card"]').waitFor({ state: "visible" });
    await page.locator('[data-testid="site-contact-github-card"]').waitFor({ state: "visible" });

    // Capture full-page desktop light screenshot
    await page.screenshot({
      path: path.join(OUT_DIR, "website-desktop-light-hero.png"),
      fullPage: false,
    });
    await page.screenshot({
      path: path.join(OUT_DIR, "website-desktop-light-full.png"),
      fullPage: true,
    });

    // Test interactive redaction preview toggle (aligned with real 〔企01〕 placeholder)
    const firstEntity = page.locator("#demo-doc .entity").first();
    assert.equal((await firstEntity.textContent()).trim(), "〔企01〕");
    await page.click("#btn-mode-original");
    assert.equal((await firstEntity.textContent()).trim(), "星河智能科技有限公司");
    await page.click("#btn-mode-redacted");
    assert.equal((await firstEntity.textContent()).trim(), "〔企01〕");

    // Verify no fake Mac window dots and FAQ + JSON-LD exist
    assert.equal(await page.locator(".window-dots").count(), 0, "fake Mac window dots must be removed");
    assert.ok((await page.locator("#faq details.faq-item").count()) >= 4, "native <details> FAQ items must exist");
    const hasJsonLd = await page.locator('script[type="application/ld+json"]').count();
    assert.ok(hasJsonLd >= 1, "JSON-LD structured data must be present");

    // Test downloads rendered, Magpie-style logo above heading & SHA-256 toggle
    const dlLogo = page.locator("#downloads .downloads-logo");
    await dlLogo.waitFor({ state: "visible" });
    const dlHeading = page.locator("#downloads h2");
    const dlLayout = await page.evaluate(() => {
      const logo = document.querySelector("#downloads .downloads-logo");
      const h2 = document.querySelector("#downloads h2");
      const logoRect = logo.getBoundingClientRect();
      const h2Rect = h2.getBoundingClientRect();
      return {
        naturalWidth: logo.naturalWidth,
        width: Math.round(logoRect.width),
        height: Math.round(logoRect.height),
        logoAboveHeading: logoRect.bottom <= h2Rect.top,
        headingText: (h2.textContent || "").trim(),
      };
    });
    assert.ok(dlLayout.naturalWidth > 0, "Downloads logo should load cleanly");
    assert.equal(dlLayout.width, 88, `Expected 88px downloads logo width, got ${dlLayout.width}`);
    assert.equal(dlLayout.height, 88, `Expected 88px downloads logo height, got ${dlLayout.height}`);
    assert.equal(dlLayout.logoAboveHeading, true, "Downloads logo should sit above heading");
    assert.equal(dlLayout.headingText, "选你的系统，装好即用。");

    await page.locator("#downloads").scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({
      path: path.join(OUT_DIR, "website-desktop-light-downloads.png"),
      fullPage: false,
    });

    const dlCards = await page.locator("#download-grid .dl-card").count();
    assert.equal(dlCards, 4, `Expected 4 download cards, got ${dlCards}`);
    const firstShaBtn = page.locator(".sha-toggle").first();
    await firstShaBtn.click();
    assert.equal(await page.locator(".sha-box.is-open").count(), 1);
    await firstShaBtn.click();
    assert.equal(await page.locator(".sha-box.is-open").count(), 0);

    // Test Contact Modal open & screenshot
    await page.locator("[data-open-contact]").first().click();
    await page.locator("#contact-modal").waitFor({ state: "visible" });
    await page.screenshot({
      path: path.join(OUT_DIR, "website-contact-modal.png"),
      fullPage: false,
    });
    await page.click("#contact-modal-close");
    await page.locator("#contact-modal").waitFor({ state: "hidden" });

    // Test Preview Lightbox open & close
    await page.click("#open-preview-lightbox");
    await page.locator("#preview-lightbox").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.locator("#preview-lightbox").waitFor({ state: "hidden" });

    // Test Theme Switcher -> Dark Mode
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await page.click("#theme-toggle"); // system -> light
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
    await page.click("#theme-toggle"); // light -> dark
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
    const darkPreviewReady = await page.evaluate(() => {
      const darkImg = document.querySelector(".app-preview-img.for-dark");
      return Boolean(darkImg && darkImg.complete && darkImg.naturalWidth > 0 && getComputedStyle(darkImg).display !== "none");
    });
    assert.equal(darkPreviewReady, true, "dark mode preview screenshot must load and display in dark mode");
    await page.screenshot({
      path: path.join(OUT_DIR, "website-desktop-dark-hero.png"),
      fullPage: false,
    });
    await page.locator("#downloads").scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await page.screenshot({
      path: path.join(OUT_DIR, "website-desktop-dark-downloads.png"),
      fullPage: false,
    });
    await page.locator("#contact").scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await page.screenshot({
      path: path.join(OUT_DIR, "website-desktop-dark-contact.png"),
      fullPage: false,
    });

    await context.close();

    // 2. Mobile Viewport
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      colorScheme: "light",
    });
    const mPage = await mobileCtx.newPage();
    mPage.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    mPage.on("pageerror", (err) => pageErrors.push(String(err)));

    await mPage.goto(url, { waitUntil: "networkidle" });
    await mPage.waitForSelector("#download-grid .dl-card");

    const mobileOverflow = await mPage.evaluate(() => {
      const sw = document.documentElement.scrollWidth;
      const iw = window.innerWidth;
      if (sw <= iw) return { overflow: false };
      const offenders = Array.from(document.querySelectorAll("*"))
        .filter((el) => el.getBoundingClientRect().right > iw + 1)
        .slice(0, 10)
        .map((el) => `${el.tagName}.${el.className}(right=${Math.round(el.getBoundingClientRect().right)})`);
      return { overflow: true, sw, iw, offenders };
    });
    assert.equal(
      mobileOverflow.overflow,
      false,
      `Mobile layout overflow: ${JSON.stringify(mobileOverflow)}`
    );

    await mPage.screenshot({
      path: path.join(OUT_DIR, "website-mobile-light.png"),
      fullPage: false,
    });
    await mPage.evaluate(() => {
      const el = document.querySelector("#downloads");
      if (el) {
        const top = el.getBoundingClientRect().top + window.scrollY - 24;
        window.scrollTo({ top: Math.max(0, top), behavior: "instant" });
      }
    });
    await mPage.waitForTimeout(150);
    await mPage.screenshot({
      path: path.join(OUT_DIR, "website-mobile-light-downloads.png"),
      fullPage: false,
    });

    // Test mobile menu toggle
    await mPage.click("#nav-menu-btn");
    assert.equal(await mPage.locator("#nav.open").count(), 1);
    await mPage.click("#nav-menu-btn");
    assert.equal(await mPage.locator("#nav.open").count(), 0);

    await mobileCtx.close();

    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join("; ")}`);
    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join("; ")}`);

    console.log("ALL WEBSITE E2E CHECKS PASSED!");
    console.log("Screenshots saved to:", OUT_DIR);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error("WEBSITE E2E FAILED:", err);
  process.exit(1);
});
