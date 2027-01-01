// 端到端验证反馈 #38（已按反馈 #39 / v0.3.43 最新行为更新）：
// 1. 「修改词库词条」弹窗默认展示 18 项常规固定词库分类（不含「日期（日）」「金额（金）」）
// 2. 编辑历史 `=> 日` 词条时，弹窗按需在末尾动态回显「日期（日）」（19 项）并展示非阻塞「仅本次」提示
// 3. 正文划词浮层「更多 ▾」仅保留 12 项常规分类，不再包含底部「较少入固定词库」提示与「日 / 金」
// 4. 从「仅本次」点击「加入词库…」打开弹窗时，同样为精简的 18 项常规分类
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1458);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261220-feedback-38")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const EXPECTED_REGULAR_CODES = [
  "自", "企", "人", "项", "区", "址",
  "域", "链", "车", "账", "文", "密", "号", "证", "卡", "码", "邮", "网",
];
const EXPECTED_MORE_CODES = [
  "域", "链", "车", "账", "文", "密", "号", "证", "卡", "码", "邮", "网",
];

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

const BASE_SETTINGS = {
  version: 1,
  acceptedDisclaimerVersion: 1,
  onboardingCompleted: true,
};

async function openApp({ width = 1280, height = 820, dictRaw = "" } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([sKey, sVal, customDict]) => {
      if (!localStorage.getItem(sKey)) localStorage.setItem(sKey, sVal);
      const dictKey = "wuming_redaction_dictionary_v1";
      if (!localStorage.getItem(dictKey)) {
        localStorage.setItem(
          dictKey,
          JSON.stringify({
            version: 1,
            dictRaw: customDict,
            whitelist: [],
          })
        );
      }
    },
    [SETTINGS_KEY, JSON.stringify(BASE_SETTINGS), dictRaw]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

try {
  const { context, page } = await openApp({
    dictRaw: "昆明市官渡区 => 区\n2025年3月 => 日\n",
  });

  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.locator('[data-testid="redact-source-textarea"]');
  await textarea.waitFor({ state: "visible" });
  await textarea.fill("昆明市官渡区采购测试项目名称，参考周期为2025年3月。");
  await page.waitForTimeout(350);

  // 1. 常规词条弹窗：严格 18 项常规分类，无提示条
  const regionToken = page.locator('.preview-surface .tok', { hasText: /区0?1/ }).first();
  await regionToken.waitFor({ state: "visible" });
  await regionToken.click();
  await page.locator('[data-testid="inspector-edit-dict-btn"]').click();
  const modal = page.locator('[data-testid="add-to-dict-modal"]');
  await modal.waitFor({ state: "visible" });

  const catSelect = modal.locator('[data-testid="add-dict-cat-select"]');
  const optionValues = await catSelect.locator("option").evaluateAll((els) =>
    els.map((el) => el.value)
  );
  assert.deepEqual(optionValues, EXPECTED_REGULAR_CODES);
  assert.equal(await modal.locator('[data-testid="add-dict-rare-cat-tip"]').count(), 0);
  await modal.locator('[data-testid="add-dict-cancel-btn"]').click();
  await modal.waitFor({ state: "hidden" });
  console.log("PASS 01: regular edit dict modal shows 18 regular categories without 日/金");

  // 2. 历史 => 日 词条弹窗：按需回显「日」（19 项）且展示非阻塞提示
  const legacyDateToken = page.locator('.preview-surface .tok', { hasText: /日0?1/ }).first();
  await legacyDateToken.waitFor({ state: "visible" });
  await legacyDateToken.click();
  await page.locator('[data-testid="inspector-edit-dict-btn"]').click();
  await modal.waitFor({ state: "visible" });
  const legacyOptionValues = await catSelect.locator("option").evaluateAll((els) =>
    els.map((el) => el.value)
  );
  assert.deepEqual(legacyOptionValues, [...EXPECTED_REGULAR_CODES, "日"]);
  assert.equal(await catSelect.inputValue(), "日");
  const tip = modal.locator('[data-testid="add-dict-rare-cat-tip"]');
  await tip.waitFor({ state: "visible" });
  assert.match(await tip.innerText(), /仅本次/);
  assert.equal(await modal.locator('[data-testid="add-dict-confirm-btn"]').isDisabled(), false);
  await modal.locator('[data-testid="add-dict-cancel-btn"]').click();
  await modal.waitFor({ state: "hidden" });
  console.log("PASS 02: legacy => 日 entry echoes compat option & non-blocking tip");

  // 3. 划词浮层「更多 ▾」：仅 12 项常规分类，无底部提示与 日/金
  const targetTerm = "测试项目名称";
  await textarea.evaluate((el, term) => {
    const idx = el.value.indexOf(term);
    if (idx < 0) throw new Error("term not found");
    el.focus();
    el.setSelectionRange(idx, idx + term.length);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, targetTerm);

  const popover = page.locator('[data-testid="source-selection-popover"]');
  await popover.waitFor({ state: "visible" });
  await popover.getByTestId("selection-cat-custom").click();
  assert.ok(await popover.getByTestId("selection-cat-自").isVisible());
  await popover.locator('[data-testid="selection-cat-more"]').click();
  const moreMenu = popover.locator('[data-testid="selection-more-menu"]');
  await moreMenu.waitFor({ state: "visible" });

  const moreCodes = await moreMenu
    .locator(".selection-more-item")
    .evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-testid")?.replace("selection-cat-", ""))
    );
  assert.deepEqual(moreCodes, EXPECTED_MORE_CODES);
  assert.equal(await moreMenu.locator('[data-testid="selection-more-rare-caption"]').count(), 0);
  assert.equal(await moreMenu.locator('[data-testid="selection-cat-日"]').count(), 0);
  assert.equal(await moreMenu.locator('[data-testid="selection-cat-金"]').count(), 0);
  console.log("PASS 03: selection more menu cleanly contains 12 regular categories");

  // 4. 点「仅本次」-> 点击占位符 -> 点「加入词库…」校验仍为 18 项常规分类
  await popover.locator('[data-testid="selection-session-only-btn"]').click();
  await popover.waitFor({ state: "hidden" });
  await page.waitForTimeout(250);

  const sessionToken = page.locator('.preview-surface .tok', { hasText: /临0?1/ }).first();
  await sessionToken.waitFor({ state: "visible" });
  await sessionToken.click();
  await page.locator('[data-testid="inspector-upgrade-dict-btn"]').click();
  await modal.waitFor({ state: "visible" });
  const upgradeOptionValues = await modal
    .locator('[data-testid="add-dict-cat-select"] option')
    .evaluateAll((els) => els.map((el) => el.value));
  assert.deepEqual(upgradeOptionValues, EXPECTED_REGULAR_CODES);
  console.log("PASS 04: session upgrade modal synced to 18 regular categories");

  await context.close();
  assert.deepEqual(errors, [], `Console/Page errors: ${errors.join("\n")}`);
  console.log("ALL FEEDBACK #38 (UPDATED FOR #39) E2E CHECKS PASSED (0 errors)");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
