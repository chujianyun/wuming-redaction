// 端到端验证反馈 #38：
// 1. 「修改词库词条」弹窗 21 项内置分类顺序为：1-19 项常规固定词库分类，末尾 20/21 为「日期（日）」「金额（金）」
// 2. 选中「日期（日）」或「金额（金）」时展示非阻塞浅琥珀色提示（推荐「仅本次」），保存按钮仍可用；切回常规分类提示消失
// 3. 正文划词浮层「更多 ▾」菜单同步新顺序，底部增加弱分隔线与「较少入固定词库（推荐「仅本次」）」提示
// 4. 从「仅本次」点击「加入词库…」打开弹窗时，分类顺序与非阻塞提示完全同步
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1458);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261220-feedback-38"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const EXPECTED_ALL_CODES = [
  "企", "人", "项", "区", "址", "敏",
  "域", "链", "车", "账", "文", "密", "号", "证", "卡", "码", "邮", "网", "词",
  "日", "金",
];
const EXPECTED_MORE_CODES = [
  "域", "链", "车", "账", "文", "密", "号", "证", "卡", "码", "邮", "网", "词",
  "日", "金",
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
    dictRaw: "昆明市官渡区 => 区\n",
  });

  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.locator('[data-testid="redact-source-textarea"]');
  await textarea.waitFor({ state: "visible" });
  await textarea.fill("昆明市官渡区采购测试项目名称，相关说明如下。");
  await page.waitForTimeout(350);

  // 1. 点击右侧占位符打开「修改词库词条」弹窗，校验 21 项顺序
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
  assert.deepEqual(
    optionValues,
    EXPECTED_ALL_CODES,
    `Unexpected modal category order: ${JSON.stringify(optionValues)}`
  );
  assert.equal(await modal.locator('[data-testid="add-dict-rare-cat-tip"]').count(), 0);
  await page.screenshot({
    path: path.join(OUT_DIR, "01-edit-dict-modal-category-order.png"),
    fullPage: false,
  });
  console.log("PASS 01: edit dict modal category order (21 items, 日/金 at bottom)");

  // 2. 选择「日」-> 非阻塞提示可见且保存可用；切「金」仍可见；切「网」消失；再切回「日」截图
  await catSelect.selectOption("日");
  const tip = modal.locator('[data-testid="add-dict-rare-cat-tip"]');
  await tip.waitFor({ state: "visible" });
  assert.match(await tip.innerText(), /仅本次/);
  assert.match(await modal.locator('[data-testid="add-dict-preview"]').innerText(), /昆明市官渡区 => 日/);
  assert.equal(await modal.locator('[data-testid="add-dict-confirm-btn"]').isDisabled(), false);

  await catSelect.selectOption("金");
  assert.equal(await tip.isVisible(), true);
  assert.match(await modal.locator('[data-testid="add-dict-preview"]').innerText(), /昆明市官渡区 => 金/);

  await catSelect.selectOption("网");
  assert.equal(await tip.count(), 0);

  await catSelect.selectOption("日");
  await tip.waitFor({ state: "visible" });
  await page.screenshot({
    path: path.join(OUT_DIR, "02-edit-dict-modal-rare-category-tip.png"),
    fullPage: false,
  });
  console.log("PASS 02: non-blocking rare category tip toggles cleanly for 日/金 vs 网");

  await modal.locator('[data-testid="add-dict-cancel-btn"]').click();
  await modal.waitFor({ state: "hidden" });

  // 3. 在左侧原文拖选「测试项目名称」，展开「更多 ▾」，校验顺序、分隔线与小字说明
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
  await popover.locator('[data-testid="selection-cat-more"]').click();
  const moreMenu = popover.locator('[data-testid="selection-more-menu"]');
  await moreMenu.waitFor({ state: "visible" });

  const moreCodes = await moreMenu
    .locator(".selection-more-item")
    .evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-testid")?.replace("selection-cat-", ""))
    );
  assert.deepEqual(
    moreCodes,
    EXPECTED_MORE_CODES,
    `Unexpected selection more menu order: ${JSON.stringify(moreCodes)}`
  );

  const captionCheck = await moreMenu.evaluate((menu) => {
    const caption = menu.querySelector('[data-testid="selection-more-rare-caption"]');
    const dateBtn = menu.querySelector('[data-testid="selection-cat-日"]');
    if (!caption || !dateBtn) return { ok: false, reason: "missing node" };
    return {
      ok: caption.nextElementSibling === dateBtn,
      text: caption.textContent?.trim() || "",
    };
  });
  assert.equal(captionCheck.ok, true, `Caption not directly before 日: ${JSON.stringify(captionCheck)}`);
  assert.match(captionCheck.text, /仅本次/);

  await page.screenshot({
    path: path.join(OUT_DIR, "03-selection-more-menu-divider-and-order.png"),
    fullPage: false,
  });
  console.log("PASS 03: selection more menu synced order, divider & caption verified");

  // 4. 点「仅本次」-> 点击生成的占位符 -> 点「加入词库…」校验弹窗同步
  await popover.locator('[data-testid="selection-session-only-btn"]').click();
  await popover.waitFor({ state: "hidden" });
  await page.waitForTimeout(250);

  const sessionToken = page.locator('.preview-surface .tok', { hasText: /词0?1/ }).first();
  await sessionToken.waitFor({ state: "visible" });
  await sessionToken.click();
  await page.locator('[data-testid="inspector-upgrade-dict-btn"]').click();
  await modal.waitFor({ state: "visible" });

  const upgradeOptionValues = await modal
    .locator('[data-testid="add-dict-cat-select"] option')
    .evaluateAll((els) => els.map((el) => el.value));
  assert.deepEqual(upgradeOptionValues, EXPECTED_ALL_CODES);

  await modal.locator('[data-testid="add-dict-cat-select"]').selectOption("金");
  await modal.locator('[data-testid="add-dict-rare-cat-tip"]').waitFor({ state: "visible" });
  await page.screenshot({
    path: path.join(OUT_DIR, "04-session-upgrade-modal-synced.png"),
    fullPage: false,
  });
  console.log("PASS 04: session upgrade modal category order & rare tip synced");

  await context.close();
  assert.deepEqual(errors, [], `Console/Page errors: ${errors.join("\n")}`);
  console.log("ALL FEEDBACK #38 E2E CHECKS PASSED (0 errors)");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
