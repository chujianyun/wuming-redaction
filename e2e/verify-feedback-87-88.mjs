// TDD verification script for feedback #88 (and #87/#88 UI checks):
// Verifies Plan B in 偏好设置 → 脱敏与还原:
// 1. 脱敏输出模式 uses stacked full-width layout with 3 radio mode cards (synthetic / placeholder / mask)
//    so all 3 modes are visible at a glance with zero right-hand blank void.
// 2. Reversibility pill updates dynamically per mode (100% 无损还原 vs 不可逆 · 不生成 .wmap).
// 3. Live whitebox example updates when switching modes, keep-suffix, or bracket style.
// 4. Typo "防 AI 改标" is completely gone from the UI.
// 5. "占位符括号样式" displays a contextual hint when not in placeholder mode.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1488);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const vite = spawn(path.resolve("node_modules/.bin/vite"), [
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

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const errors = [];

try {
  const context = await browser.newContext({
    viewport: { width: 1283, height: 809 },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.addInitScript(() => {
    localStorage.setItem(
      "wuming_redaction_settings_v1",
      JSON.stringify({
        version: 1,
        acceptedDisclaimerVersion: 1,
        showDisclaimerOnStartup: false,
        onboardingCompleted: true,
      })
    );
  });

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });

  await page.getByTestId("settings-btn").click();
  await page.getByTestId("settings-nav-rules").click();
  await page.waitForTimeout(250);

  const row = page.getByTestId("redaction-mode-setting");
  await row.waitFor({ state: "visible" });
  const rowText = await row.innerText();

  // 1. Typo must be gone
  assert.ok(!rowText.includes("防 AI 改标"), `Typo "防 AI 改标" still present: ${rowText}`);

  // 2. Three equal-width radio cards must exist & be visible
  const grid = page.getByTestId("settings-redaction-mode-cards");
  assert.equal(await grid.count(), 1, "Expected 3-column redaction mode card grid");
  const cardSyn = page.getByTestId("settings-redaction-mode-card-synthetic");
  const cardPh = page.getByTestId("settings-redaction-mode-card-placeholder");
  const cardMask = page.getByTestId("settings-redaction-mode-card-mask");
  assert.equal(await cardSyn.isVisible(), true, "Synthetic mode card must be visible");
  assert.equal(await cardPh.isVisible(), true, "Placeholder mode card must be visible");
  assert.equal(await cardMask.isVisible(), true, "Mask mode card must be visible");

  // Cards must sit on the same horizontal row (3-column equal-width layout, no right-hand void)
  const [boxSyn, boxPh, boxMask] = await Promise.all([
    cardSyn.boundingBox(),
    cardPh.boundingBox(),
    cardMask.boundingBox(),
  ]);
  assert.ok(boxSyn && boxPh && boxMask, "All 3 mode cards must have layout boxes");
  assert.ok(
    Math.abs(boxSyn.y - boxPh.y) <= 2 && Math.abs(boxPh.y - boxMask.y) <= 2,
    `Mode cards should align horizontally in 3 columns: ${JSON.stringify([boxSyn, boxPh, boxMask])}`
  );
  assert.ok(
    Math.abs(boxSyn.width - boxMask.width) <= 4,
    `Mode cards should be equal width: ${JSON.stringify([boxSyn.width, boxPh.width, boxMask.width])}`
  );

  // 3. Reversibility badge & live whitebox example must react to card selection
  const revBadge = page.getByTestId("redaction-mode-reversibility-badge");
  const whitebox = page.getByTestId("redaction-mode-whitebox-example");
  assert.equal(await revBadge.isVisible(), true, "Reversibility badge must be visible");
  assert.equal(await whitebox.isVisible(), true, "Live whitebox example must be visible");

  // Click synthetic
  await cardSyn.click();
  await page.waitForTimeout(150);
  assert.ok((await revBadge.innerText()).includes("无损还原"));
  assert.ok((await whitebox.innerText()).includes("替身") || (await whitebox.innerText()).includes("无损还原"));
  const bracketHint = page.getByTestId("placeholder-style-context-hint");
  assert.equal(await bracketHint.isVisible(), true, "Bracket style should show context hint in synthetic mode");

  // Click placeholder
  await cardPh.click();
  await page.waitForTimeout(150);
  assert.ok((await revBadge.innerText()).includes("无损还原"));
  const phWb = await whitebox.innerText();
  assert.ok(phWb.includes("〔人01〕") || phWb.includes("【人01】"), `Expected placeholder token in whitebox: ${phWb}`);
  assert.equal(await bracketHint.count(), 0, "Bracket style context hint should hide in placeholder mode");

  // Click mask
  await cardMask.click();
  await page.waitForTimeout(150);
  const maskBadgeText = await revBadge.innerText();
  assert.ok(maskBadgeText.includes("不可逆") && maskBadgeText.includes(".wmap"), `Unexpected mask badge: ${maskBadgeText}`);
  const maskWb = await whitebox.innerText();
  assert.ok(maskWb.includes("*"), `Expected masked sample in whitebox: ${maskWb}`);
  assert.equal(await bracketHint.isVisible(), true, "Bracket style should show context hint in mask mode");

  assert.equal(errors.length, 0, `Unexpected page errors: ${errors.join(" | ")}`);
  console.log("PASS: feedback #88 Plan B settings mode cards & whitebox verification succeeded.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
