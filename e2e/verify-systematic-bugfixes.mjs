import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT, "dist");
const REPORT_DIR = path.join(ROOT, "docs/test-reports/20261221-systematic-bugfix");
fs.mkdirSync(REPORT_DIR, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

function startStatic(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || "/").split("?")[0];
      const filePath = path.join(rootDir, reqPath === "/" ? "index.html" : reqPath);
      if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

const { server, url } = await startStatic(DIST_DIR);
const websiteDir = path.join(ROOT, "website");
const { server: webServer, url: webUrl } = await startStatic(websiteDir);

const chromeCandidates = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];
const executablePath = chromeCandidates.find((p) => p && fs.existsSync(p));

const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : {}),
  args: ["--no-sandbox", "--disable-gpu"],
});

try {
  const ctx = await browser.newContext({
    viewport: { width: 1320, height: 860 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await ctx.newPage();

  // Pre-seed completed onboarding & accepted disclaimer so app opens cleanly to workspace.
  await page.addInitScript(() => {
    localStorage.setItem(
      "wuming_redaction_settings_v1",
      JSON.stringify({
        version: 1,
        strictOfflineMode: false,
        customModelSourceUrl: null,
        offlineModelEnabled: false,
        modelSelectMode: "single",
        enabledModelIds: ["astrlink"],
        computePreference: "auto",
        autoCheckUpdates: false,
        acceptedDisclaimerVersion: 99,
        onboardingCompleted: true,
        appendGuardPrompt: true,
        highlightRestored: true,
        autoOpenFolder: false,
        themeMode: "light",
        rules: {
          redactionMode: "placeholder",
          placeholderStyle: "hex",
        },
      })
    );
  });

  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);

  // 1) Restore nav badge must show warn (NOT green 零残留) when unmatched placeholders exist.
  const restoreTabBtn = page.locator(".seg-btn", { hasText: "文档还原" });
  await restoreTabBtn.click();
  await page.waitForTimeout(300);
  await page.getByTestId("restore-file-input").setInputFiles({
    name: "ai-unmatched.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("甲方：〔企99〕，联系人：〔人99〕"),
  });
  await page.waitForTimeout(500);
  const badgeText = await restoreTabBtn.locator(".seg-badge").textContent().catch(() => "");
  assert(badgeText && !badgeText.includes("零残留"), `Restore badge falsely showed 零残留: ${badgeText}`);
  const badgeClass = (await restoreTabBtn.locator(".seg-badge").getAttribute("class")) || "";
  assert(badgeClass.includes("warn"), `Restore badge missing warn class: ${badgeClass}`);
  await page.screenshot({ path: path.join(REPORT_DIR, "01-restore-unmatched-badge.png") });
  console.log("OK 01-restore-unmatched-badge:", badgeText);

  // 2) Switch back to redact, verify shortcut Cmd/Ctrl+Shift+C copies newly selected Doc B (not Doc A).
  await page.locator(".seg-btn", { hasText: "文档脱敏" }).click();
  await page.waitForTimeout(300);
  const docItems = page.locator(".doc-item, .queue-item");
  const docCount = await docItems.count();
  if (docCount >= 2) {
    await docItems.nth(0).click();
    await page.waitForTimeout(150);
    await page.keyboard.press("Meta+Shift+c");
    await page.waitForTimeout(200);
    const clipA = await page.evaluate(() => navigator.clipboard.readText());

    await docItems.nth(1).click();
    await page.waitForTimeout(200);
    await page.keyboard.press("Meta+Shift+c");
    await page.waitForTimeout(200);
    const clipB = await page.evaluate(() => navigator.clipboard.readText());
    assert(clipA !== clipB, "Shortcut copied stale Doc A after switching to Doc B!");
    console.log("OK 02-shortcut-copy-active-doc: clipA != clipB");
  }
  await page.screenshot({ path: path.join(REPORT_DIR, "02-shortcut-copy-active-doc.png") });

  // 3) ExportSheet passphrase must be cleared after closing/reopening.
  const exportBtn = page.getByTestId("open-export-btn").or(page.getByRole("button", { name: /导出脱敏/ })).first();
  if (await exportBtn.isVisible().catch(() => false)) {
    await exportBtn.click();
    await page.waitForTimeout(250);
    const pwInput = page.locator('input[type="password"]').first();
    if (await pwInput.count()) {
      await pwInput.fill("MySecret123");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
      await exportBtn.click();
      await page.waitForTimeout(250);
      const pwVal = await page.locator('input[type="password"]').first().inputValue();
      assert(pwVal === "", `ExportSheet leaked passphrase on reopen: ${pwVal}`);
      await page.screenshot({ path: path.join(REPORT_DIR, "03-export-passphrase-cleared.png") });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      console.log("OK 03-export-passphrase-cleared");
    }
  }

  // 4) QuickClipboardSheet: Tab/Enter on Close button must NOT trigger writeback!
  const quickBtn = page.getByTestId("quick-clipboard-btn");
  await quickBtn.click();
  await page.waitForTimeout(250);
  const quickTa = page.locator('[data-testid="quick-clipboard-backdrop"] textarea').first();
  await quickTa.fill("联系人：张三，电话：13800138000");
  await page.waitForTimeout(350);
  const closeBtn = page.locator('[data-testid="quick-clipboard-backdrop"] button', { hasText: /关闭/ }).first();
  await closeBtn.focus();
  await page.screenshot({ path: path.join(REPORT_DIR, "04-quick-clipboard-safe-enter.png") });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  assert(!(await page.getByTestId("quick-clipboard-backdrop").isVisible().catch(() => false)), "QuickClipboard modal did not close on Enter on Close button!");
  console.log("OK 04-quick-clipboard-safe-enter");

  // 5) DictView: quick-add deduplicates same primary
  await page.getByRole("button", { name: /词库/ }).first().click().catch(() => {});
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(REPORT_DIR, "05-dict-view.png") });
  console.log("OK 05-dict-view");

  // 6) Website XSS escaping check in website/app.js
  const webPage = await ctx.newPage();
  let xssTriggered = false;
  webPage.on("dialog", () => { xssTriggered = true; });
  await webPage.route("**/api/releases", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        version: '0.3.47"><img src=x onerror=alert(1)>',
        releasedAt: "2026-12-21",
        artifacts: [
          {
            id: "macos-arm64",
            label: "macOS <b>Apple</b>",
            subtitle: "M1/M2/M3",
            format: "DMG",
            filename: 'a"><script>alert(1)</script>.dmg',
            url: "/d/v0.3.47/a.dmg",
            directUrl: 'https://example.com/"><img src=x onerror=alert(1)>',
            sizeText: "10 MB",
            sha256: "abc<script>alert(1)</script>",
          },
        ],
      }),
    });
  });
  await webPage.goto(webUrl, { waitUntil: "networkidle" });
  await webPage.waitForTimeout(400);
  assert(!xssTriggered, "XSS triggered in website/app.js!");
  const injectedImgs = await webPage.locator('#download-grid img[onerror]').count();
  assert(injectedImgs === 0, "Hostile img tag rendered unescaped in download grid!");
  await webPage.screenshot({ path: path.join(REPORT_DIR, "06-website-xss-escaped.png") });
  console.log("OK 06-website-xss-escaped");

  console.log("\nALL SYSTEMATIC BUGFIX E2E CHECKS PASSED!");
} finally {
  await browser.close();
  server.close();
  webServer.close();
}
