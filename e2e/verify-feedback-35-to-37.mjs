// 端到端验证反馈 #35 / #36 / #37：
// 1. 白名单包含裸后缀（默认发改委/国资委 + 用户添加审计局/财政局）时，地域+机关后缀仍正常合并为单位，独立后缀仍受保护，企业不误合并
// 2. 词库页添加必脱词（审计局 => 企）遇同名白名单冲突时，自动移出白名单并明确 Toast 提示
// 3. 完整具体机构白名单（大理州审计局）仍严格阻断合并，而其他县市审计局正常合并
// 4. 左侧原文区跨已标蓝文本划选「丽江市宁蒗彝族自治县财政局」弹出 source-selection-popover
// 5. 点击浮层「企」后立即入库、右侧预览同步更新并出现带「撤销」的 Toast
// 6. 设置页「合并地域与紧随的机关单位后缀」补充白名单作用域说明
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1457);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261220-feedback-35-to-37")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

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

// v0.3.58 起默认保留类型后缀（〔企01〕宣传部）；这里核对整词识别范围，关掉后每个词应只剩一个标记。
const BASE_SETTINGS = {
  version: 1,
  acceptedDisclaimerVersion: 1,
  onboardingCompleted: true,
  rules: {
    keepEntitySuffix: false,
    regionMergeAdjacent: true,
    regionMergeOrgSuffix: true,
  },
};

async function openApp({
  width = 1280,
  height = 820,
  settings = BASE_SETTINGS,
  dictRaw = "",
  whitelist = [],
} = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([sKey, sVal, customDict, wl]) => {
      if (!localStorage.getItem(sKey)) localStorage.setItem(sKey, sVal);
      const dictKey = "wuming_redaction_dictionary_v1";
      if (!localStorage.getItem(dictKey)) {
        localStorage.setItem(
          dictKey,
          JSON.stringify({
            version: 1,
            dictRaw: customDict,
            whitelist: wl,
          })
        );
      }
    },
    [SETTINGS_KEY, JSON.stringify(settings), dictRaw, whitelist]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

async function createDocWithText(page, text) {
  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.locator('[data-testid="redact-source-textarea"]');
  await textarea.waitFor({ state: "visible" });
  await textarea.fill(text);
  await page.waitForTimeout(350);
  return textarea;
}

const SAMPLE_DOC = [
  "莫停之科技有限公司",
  "昆明市官渡区",
  "大理州人民政府",
  "昆明市关度区",
  "云南省楚雄彝族自治州永仁县莲池乡",
  "云南省楚雄彝族自治州永仁县莲池乡人民政府",
  "丽江市宁蒗彝族自治县宁利乡人民政府",
  "丽江市宁蒗彝族自治县审计局",
  "丽江市宁蒗彝族自治县财政局",
  "大理州审计局",
  "云南省发改委",
  "昆明市国资委",
  "请财政局、审计局协助复核",
  "赴云南省华东能源集团有限公司调研",
].join("\n");

try {
  // 1. Bare suffix whitelist (default 发改委/国资委 + user 审计局/财政局)
  {
    const { context, page } = await openApp({
      dictRaw: "大理白族自治州 | 大理州 => 区\n华东能源集团有限公司 => 企",
      whitelist: ["发改委", "国资委", "审计局", "财政局"],
    });
    await createDocWithText(page, SAMPLE_DOC);
    const previewText = (await page.locator(".preview-surface").textContent()) || "";
    const lines = previewText.split("\n").map((l) => l.trim());
    assert.match(lines[2], /^〔企\d+〕$/, `大理州人民政府 should merge: ${lines[2]}`);
    assert.match(lines[5], /^〔企\d+〕$/, `莲池乡人民政府 should merge: ${lines[5]}`);
    assert.match(lines[6], /^〔企\d+〕$/, `宁利乡人民政府 should merge: ${lines[6]}`);
    assert.match(lines[7], /^〔企\d+〕$/, `宁蒗审计局 should merge: ${lines[7]}`);
    assert.match(lines[8], /^〔企\d+〕$/, `宁蒗财政局 should merge: ${lines[8]}`);
    assert.match(lines[9], /^〔企\d+〕$/, `大理州审计局 should merge: ${lines[9]}`);
    assert.match(lines[10], /^〔企\d+〕$/, `云南省发改委 should merge: ${lines[10]}`);
    assert.match(lines[11], /^〔企\d+〕$/, `昆明市国资委 should merge: ${lines[11]}`);
    assert.equal(lines[12], "请财政局、审计局协助复核", `standalone suffixes protected: ${lines[12]}`);
    assert.match(lines[13], /^赴〔区\d+〕〔企\d+〕调研$/, `company not merged: ${lines[13]}`);
    const hintText = (await page.locator('[data-testid="source-selection-hint"]').textContent()) || "";
    assert.equal(hintText, `${SAMPLE_DOC.length} 字`);
    await page.screenshot({ path: path.join(OUT_DIR, "01-feedback-35-36-merged-with-whitelist.png") });
    await context.close();
  }

  // 2. DictView auto-removes conflicting whitelist term and shows toast
  {
    const { context, page } = await openApp({
      dictRaw: "大理白族自治州 | 大理州 => 区\n华东能源集团有限公司 => 企",
      whitelist: ["发改委", "国资委", "审计局", "财政局"],
    });
    await page.locator('[data-testid="dict-tab-btn"]').click();
    // v0.3.51（反馈 #49）起添加栏默认收起
    await page.locator('[data-testid="dict-single-add-toggle-btn"]').click();
    const addRow = page.locator('[data-testid="dict-single-add-row"]');
    await addRow.locator('[data-testid="dict-add-cat-select"]').selectOption("企");
    await addRow.locator('[data-testid="dict-add-primary-input"]').fill("审计局");
    await addRow.locator("button", { hasText: "添加" }).click();
    await page.waitForTimeout(300);
    const toastText = (await page.locator(".toast").textContent()) || "";
    assert.match(toastText, /审计局/, `toast should mention 审计局: ${toastText}`);
    assert.match(toastText, /白名单/, `toast should mention whitelist removal: ${toastText}`);
    const wlText = (await page.locator('[data-testid="wl-tag-btn"]').allTextContents()).join(" ");
    assert.ok(!wlText.includes("审计局"), `审计局 should be removed from whitelist: ${wlText}`);
    await page.screenshot({ path: path.join(OUT_DIR, "02-feedback-35-dict-conflict-auto-resolve.png") });
    await context.close();
  }

  // 3. Full org whitelist entry still protects specific org
  {
    const { context, page } = await openApp({
      dictRaw: "大理白族自治州 | 大理州 => 区",
      whitelist: ["大理州审计局", "发改委", "国资委"],
    });
    await createDocWithText(page, "丽江市宁蒗彝族自治县审计局\n大理州审计局\n云南省发改委");
    const previewText = (await page.locator(".preview-surface").textContent()) || "";
    const lines = previewText.split("\n").map((l) => l.trim());
    assert.match(lines[0], /^〔企\d+〕$/, `宁蒗审计局 merges: ${lines[0]}`);
    assert.match(lines[1], /^〔区\d+a?〕审计局$/, `大理州审计局 blocked by full-org whitelist: ${lines[1]}`);
    assert.match(lines[2], /^〔企\d+〕$/, `云南省发改委 merges: ${lines[2]}`);
    await page.screenshot({ path: path.join(OUT_DIR, "03-feedback-36-full-org-whitelist-guard.png") });
    await context.close();
  }

  // 4 & 5. Left source pane selection popover (#37) across highlighted region text
  {
    const { context, page } = await openApp({
      settings: {
        version: 1,
        acceptedDisclaimerVersion: 1,
        onboardingCompleted: true,
        rules: {
          keepEntitySuffix: false,
          regionMergeAdjacent: true,
          regionMergeOrgSuffix: false,
        },
      },
      whitelist: ["发改委", "国资委"],
    });
    const textarea = await createDocWithText(page, SAMPLE_DOC);
    const targetPhrase = "丽江市宁蒗彝族自治县财政局";
    const start = SAMPLE_DOC.indexOf(targetPhrase);
    const end = start + targetPhrase.length;

    await textarea.focus();
    await textarea.evaluate(
      (el, [s, e]) => {
        el.setSelectionRange(s, e);
        el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      },
      [start, end]
    );
    const popover = page.locator('[data-testid="source-selection-popover"]');
    await popover.waitFor({ state: "visible" });
    assert.match(await popover.innerText(), /加入词库/);
    assert.match(await popover.getByTestId("selection-scope-text").innerText(), /丽江市宁蒗彝族自治县财政局/);
    await page.screenshot({ path: path.join(OUT_DIR, "04-feedback-37-left-selection-popover.png") });

    await popover.locator('[data-testid="selection-cat-企"]').click();
    await page.waitForTimeout(350);
    const previewText = (await page.locator(".preview-surface").textContent()) || "";
    const lines = previewText.split("\n").map((l) => l.trim());
    assert.match(lines[8], /^〔企\d+〕$/, `left selection quick-add should redact full phrase: ${lines[8]}`);
    const toastText = (await page.locator(".toast").textContent()) || "";
    assert.match(toastText, /丽江市宁蒗彝族自治县财政局/);
    assert.match(toastText, /已加入词库.+共 1 处/);
    await page.screenshot({ path: path.join(OUT_DIR, "05-feedback-37-left-selection-added.png") });
    await page.getByTestId("dict-tab-btn").click();
    const added = page.locator(".dict-row", { hasText: targetPhrase });
    assert.equal(await added.getByTestId("dict-cat-badge-btn").locator("span:not([aria-hidden])").innerText(), "企");
    await context.close();
  }

  // 6. Settings copy update
  {
    const { context, page } = await openApp();
    await page.locator('button[title*="设置"], button[aria-label*="设置"]').first().click();
    await page.getByRole("button", { name: "脱敏与还原" }).click();
    const settingRow = page.locator('[data-testid="region-merge-org-suffix-setting"]');
    await settingRow.waitFor({ state: "visible" });
    await settingRow.scrollIntoViewIfNeeded();
    const desc = (await settingRow.textContent()) || "";
    assert.match(desc, /泛化后缀/);
    assert.match(desc, /完整名称加入白名单/);
    await page.screenshot({ path: path.join(OUT_DIR, "06-settings-org-merge-updated-copy.png") });
    await context.close();
  }

  assert.deepEqual(errors, [], `Browser errors: ${errors.join("\n")}`);
  console.log("PASS: verify-feedback-35-to-37 completed with 6 screenshots.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
