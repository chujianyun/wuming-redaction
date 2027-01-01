// 端到端验证反馈 #39（v0.3.43）：
// 1. 划常规词时浮层保持单行零打扰，展开「更多 ▾」仅含 12 项常规分类，无「较少入固定词库」说明及「日 / 金」
// 2. 划日期（2026年12月20日）时浮层高亮「仅本次」并展示紧凑提示条，点击后生成精准〔日01〕占位符且不写入固定词库
// 3. 划金额（380万元）时浮层高亮「仅本次」并展示紧凑提示条，点击后生成精准〔金01〕占位符且不写入固定词库
// 4. 常规词库词条「修改词库词条」弹窗仅列 18 项常规分类（无 日/金），无冗余提示
// 5. 历史 `=> 日` 词条「修改词库词条」弹窗按需在末尾回显「日」（共 20 项）并保留非阻塞提示条
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1459);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261221-feedback-39")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const DICT_KEY = "wuming_redaction_dictionary_v1";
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

async function openApp({ width = 1280, height = 820, dictRaw = "", settingsExtra = {} } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([sKey, sVal, dKey, customDict]) => {
      if (!localStorage.getItem(sKey)) localStorage.setItem(sKey, sVal);
      if (!localStorage.getItem(dKey)) {
        localStorage.setItem(
          dKey,
          JSON.stringify({
            version: 1,
            dictRaw: customDict,
            whitelist: [],
          })
        );
      }
    },
    [
      SETTINGS_KEY,
      JSON.stringify({ ...BASE_SETTINGS, ...settingsExtra }),
      DICT_KEY,
      dictRaw,
    ]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

async function selectInTextarea(textarea, term) {
  await textarea.evaluate((el, target) => {
    const idx = el.value.indexOf(target);
    if (idx < 0) throw new Error(`term not found in textarea: ${target}`);
    el.focus();
    el.setSelectionRange(idx, idx + target.length);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, term);
}

try {
  // ── 场景 1-3：划词浮层精简菜单 + 日期/金额按需引导并生成精准〔日〕/〔金〕 ──
  const { context, page } = await openApp({
    dictRaw: "昆明市官渡区 => 区\n",
    settingsExtra: {
      rules: {
        person: true,
        org: true,
        phone: true,
        idCard: true,
        passport: true,
        bankCard: true,
        creditCode: true,
        email: true,
        licensePlate: true,
        socialAccount: true,
        amount: false,
        docNo: true,
        dateYear: false,
        dateYearMonth: false,
        dateFull: false,
        regionAdmin: true,
        regionTown: true,
        secret: true,
        ip: true,
        publicIp: true,
        domain: true,
        url: true,
        sharedMapping: true,
        linkAliasTokens: true,
        keepAmountUnit: false,
        amountProportionalScale: false,
        redactionMode: "placeholder",
      },
    },
  });

  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.locator('[data-testid="redact-source-textarea"]');
  await textarea.waitFor({ state: "visible" });
  await textarea.fill(
    "昆明市官渡区测试项目名称于2026年12月20日签署协议，合同总金额为380万元。"
  );
  await page.waitForTimeout(350);

  // 1. 常规词划选：零打扰单行 + 精简「更多 ▾」菜单
  await selectInTextarea(textarea, "测试项目名称");
  const popover = page.locator('[data-testid="source-selection-popover"]');
  await popover.waitFor({ state: "visible" });
  assert.equal(await popover.locator('[data-testid="selection-session-hint"]').count(), 0);
  const regularSessionClasses = await popover
    .locator('[data-testid="selection-session-only-btn"]')
    .getAttribute("class");
  assert.equal(regularSessionClasses?.includes("recommended"), false);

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
  assert.equal(await moreMenu.locator('[data-testid="selection-more-rare-caption"]').count(), 0);
  assert.equal(await moreMenu.locator('[data-testid="selection-cat-日"]').count(), 0);
  assert.equal(await moreMenu.locator('[data-testid="selection-cat-金"]').count(), 0);

  await page.screenshot({
    path: path.join(OUT_DIR, "01-selection-more-menu-clean.png"),
    fullPage: false,
  });
  console.log("PASS 01: regular selection has no hint and more menu has 12 regular items only");

  // 关闭菜单
  await page.mouse.click(20, 20);
  await popover.waitFor({ state: "hidden" });

  // 2. 划日期：显示提示条 + 高亮「仅本次」-> 点击生成〔日01〕
  await selectInTextarea(textarea, "2026年12月20日");
  await popover.waitFor({ state: "visible" });
  const dateHint = popover.locator('[data-testid="selection-session-hint"]');
  await dateHint.waitFor({ state: "visible" });
  assert.match(await dateHint.innerText(), /日期/);
  assert.match(await dateHint.innerText(), /仅本次/);
  // 日期、金额的「仅本次」入口在提示条里，且只有这一个
  assert.equal(await popover.locator('[data-testid="selection-session-only-btn"]').count(), 0);
  assert.equal(
    (await popover.locator('[data-testid="selection-hint-quick-btn"]').innerText()).trim(),
    "仅本次按日期脱敏"
  );

  await page.screenshot({
    path: path.join(OUT_DIR, "02-selection-date-hint-and-session.png"),
    fullPage: false,
  });

  await popover.locator('[data-testid="selection-hint-quick-btn"]').click();
  await popover.waitFor({ state: "hidden" });
  await page.waitForTimeout(300);
  await page.locator('.preview-surface .tok', { hasText: /〔日0?1〕/ }).first().waitFor({
    state: "visible",
  });
  const dictAfterDate = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || "{}").dictRaw || "", DICT_KEY);
  assert.equal(dictAfterDate.includes("2026年12月20日"), false);
  console.log("PASS 02: date selection shows hint, highlights 仅本次, generates 〔日01〕 without persisting");

  // 3. 划金额：显示提示条 + 高亮「仅本次」-> 点击生成〔金01〕
  await selectInTextarea(textarea, "380万元");
  await popover.waitFor({ state: "visible" });
  const amountHint = popover.locator('[data-testid="selection-session-hint"]');
  await amountHint.waitFor({ state: "visible" });
  assert.match(await amountHint.innerText(), /金额/);
  assert.match(await amountHint.innerText(), /仅本次/);
  // 日期、金额的「仅本次」入口在提示条里，且只有这一个
  assert.equal(await popover.locator('[data-testid="selection-session-only-btn"]').count(), 0);
  assert.equal(
    (await popover.locator('[data-testid="selection-hint-quick-btn"]').innerText()).trim(),
    "仅本次按金额脱敏"
  );

  await page.screenshot({
    path: path.join(OUT_DIR, "03-selection-amount-hint-and-session.png"),
    fullPage: false,
  });

  await popover.locator('[data-testid="selection-hint-quick-btn"]').click();
  await popover.waitFor({ state: "hidden" });
  await page.waitForTimeout(300);
  await page.locator('.preview-surface .tok', { hasText: /〔金0?1〕/ }).first().waitFor({
    state: "visible",
  });
  const dictAfterAmt = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || "{}").dictRaw || "", DICT_KEY);
  assert.equal(dictAfterAmt.includes("380万元"), false);
  console.log("PASS 03: amount selection shows hint, highlights 仅本次, generates 〔金01〕 without persisting");

  // 4. 常规词库词条「修改词库词条」弹窗：严格 18 项常规分类，无提示条
  const regionToken = page.locator('.preview-surface .tok', { hasText: /〔区0?1〕/ }).first();
  await regionToken.click();
  await page.locator('[data-testid="inspector-edit-dict-btn"]').click();
  const modal = page.locator('[data-testid="add-to-dict-modal"]');
  await modal.waitFor({ state: "visible" });

  const regularOptionValues = await modal
    .locator('[data-testid="add-dict-cat-select"] option')
    .evaluateAll((els) => els.map((el) => el.value));
  assert.deepEqual(
    regularOptionValues,
    EXPECTED_REGULAR_CODES,
    `Expected 18 regular categories, got: ${JSON.stringify(regularOptionValues)}`
  );
  assert.equal(await modal.locator('[data-testid="add-dict-rare-cat-tip"]').count(), 0);

  await page.screenshot({
    path: path.join(OUT_DIR, "04-edit-dict-modal-regular-19.png"),
    fullPage: false,
  });
  console.log("PASS 04: edit dict modal for regular term shows strictly 18 categories");

  await context.close();

  // ── 场景 5：历史 => 日 词条打开弹窗按需回显兼容 ──
  const ctxLegacy = await openApp({
    dictRaw: "2025年3月 => 日\n",
  });
  const legacyPage = ctxLegacy.page;
  await legacyPage.getByRole("button", { name: "+ 空白" }).click();
  const legacyTextarea = legacyPage.locator('[data-testid="redact-source-textarea"]');
  await legacyTextarea.waitFor({ state: "visible" });
  await legacyTextarea.fill("本项目历史基准周期为2025年3月。");
  await legacyPage.waitForTimeout(350);

  const legacyToken = legacyPage.locator('.preview-surface .tok', { hasText: /〔日0?1〕/ }).first();
  await legacyToken.waitFor({ state: "visible" });
  await legacyToken.click();
  await legacyPage.locator('[data-testid="inspector-edit-dict-btn"]').click();
  const legacyModal = legacyPage.locator('[data-testid="add-to-dict-modal"]');
  await legacyModal.waitFor({ state: "visible" });

  const legacySelect = legacyModal.locator('[data-testid="add-dict-cat-select"]');
  const legacyOptionValues = await legacySelect
    .locator("option")
    .evaluateAll((els) => els.map((el) => el.value));
  assert.deepEqual(legacyOptionValues, [...EXPECTED_REGULAR_CODES, "日"]);
  assert.equal(await legacySelect.inputValue(), "日");
  const legacyTip = legacyModal.locator('[data-testid="add-dict-rare-cat-tip"]');
  await legacyTip.waitFor({ state: "visible" });
  assert.match(await legacyTip.innerText(), /仅本次/);

  await legacyPage.screenshot({
    path: path.join(OUT_DIR, "05-edit-dict-modal-legacy-compat.png"),
    fullPage: false,
  });
  console.log("PASS 05: legacy => 日 entry echoes 日 at end (19 options) with non-blocking tip");

  await ctxLegacy.context.close();
  assert.deepEqual(errors, [], `Console/Page errors: ${errors.join("\n")}`);
  console.log("ALL FEEDBACK #39 E2E CHECKS PASSED (0 errors)");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
