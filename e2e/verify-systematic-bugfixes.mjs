import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { openRestoreDemo, openTab, outDir } from "./helpers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT, "dist");
const REPORT_DIR = outDir("20261221-systematic-bugfix");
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
  await page.getByTestId("load-sample-docs-btn").click();
  const docItems = page.locator(".queue-item");
  await docItems.nth(1).waitFor();
  const copyActive = async (nth) => {
    await docItems.nth(nth).click();
    await page.waitForTimeout(200);
    await page.keyboard.press("Meta+Shift+c");
    await page.waitForTimeout(200);
    return page.evaluate(() => navigator.clipboard.readText());
  };
  const clipA = await copyActive(0);
  const clipB = await copyActive(1);
  assert(clipA && clipB, "Shortcut must copy the active doc");
  assert(clipA !== clipB, "Shortcut copied stale Doc A after switching to Doc B!");
  console.log("OK 02-shortcut-copy-active-doc: clipA != clipB");
  await page.screenshot({ path: path.join(REPORT_DIR, "02-shortcut-copy-active-doc.png") });

  // 3) ExportSheet passphrase must be cleared after closing/reopening.
  const exportBtn = page.getByRole("button", { name: /导出脱敏文件/ });
  const pwInput = page.locator('input[type="password"]').first();
  await exportBtn.click();
  await pwInput.fill("demo-pass-123");
  await page.keyboard.press("Escape");
  await pwInput.waitFor({ state: "detached" });
  await exportBtn.click();
  await pwInput.waitFor();
  const pwVal = await pwInput.inputValue();
  assert(pwVal === "", `ExportSheet leaked passphrase on reopen: ${pwVal}`);
  await page.screenshot({ path: path.join(REPORT_DIR, "03-export-passphrase-cleared.png") });
  await page.keyboard.press("Escape");
  await pwInput.waitFor({ state: "detached" });
  console.log("OK 03-export-passphrase-cleared");

  // 4) Enter on 「取消」 must close the dialog, never run its main action.
  // The quick clipboard dialog this guarded was removed in v0.3.92 (9538764); the restore export dialog is its successor.
  await openTab(page, "文档还原");
  await page.locator(".queue-item .queue-remove").click();
  await openRestoreDemo(page);
  await page.getByRole("button", { name: "全部文档一键确认" }).click();
  await page.locator('[data-testid="restore-batch-export-btn"]:enabled').click();
  const exportSheet = page.getByTestId("restore-export-sheet");
  await exportSheet.getByRole("button", { name: "取消", exact: true }).focus();
  await page.screenshot({ path: path.join(REPORT_DIR, "04-restore-export-safe-enter.png") });
  await page.keyboard.press("Enter");
  await exportSheet.waitFor({ state: "detached" });
  await page.waitForTimeout(400);
  assert(!/已导出/.test(await page.locator("body").innerText()), "Enter on 取消 must not export!");
  console.log("OK 04-restore-export-safe-enter");

  // 5) DictView: quick-add deduplicates same primary
  await page.getByTestId("dict-tab-btn").click();
  await page.getByTestId("dict-single-add-toggle-btn").click();
  const addTerm = async (alias) => {
    await page.fill('input[placeholder*="输入单位全称"]', "示例去重科技有限公司");
    await page.fill('input[placeholder*="简称/别称"]', alias);
    await page.locator('[data-testid="dict-single-add-row"] button', { hasText: "添加" }).click();
    await page.waitForTimeout(150);
  };
  await addTerm("示例去重");
  const rows = page.locator(".dict-row", { hasText: "示例去重科技有限公司" });
  await rows.filter({ hasText: "示例去重" }).first().waitFor();
  const total = await page.locator(".dict-row").count();
  await addTerm("去重科技");
  await rows.filter({ hasText: "去重科技" }).first().waitFor(); // 负载高时 150ms 不够
  assert((await rows.count()) === 1, "same primary must stay one row");
  assert((await page.locator(".dict-row").count()) === total, "adding the same primary must not add a row");
  const rowText = await rows.innerText();
  assert(rowText.includes("示例去重") && rowText.includes("去重科技"), `aliases must merge: ${rowText}`);
  await page.screenshot({ path: path.join(REPORT_DIR, "05-dict-dedupe.png") });
  console.log("OK 05-dict-dedupe");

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
  // The hostile text must really be on the page, or the checks below prove nothing.
  assert((await webPage.locator("#download-grid").innerText()).includes("<b>Apple</b>"), "mock release must be rendered as text");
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
