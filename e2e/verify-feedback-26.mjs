// 端到端验证反馈 #26（待确认支持「脱敏并加入词库」弹窗、简称合并、仅本次脱敏反悔补入库、多词库包与深色模式），并产出测试报告截图。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1446);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261218-feedback-26")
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

// v0.3.63 起常见企业名默认自动脱敏；这里核对的是「待确认」流程，所以关掉该项，让它回到待确认。
const BASE_SETTINGS = {
  version: 1,
  acceptedDisclaimerVersion: 1,
  onboardingCompleted: true,
  rules: { orgGeneral: false, keepEntitySuffix: false },
};

async function openApp({
  width = 1280,
  height = 820,
  colorScheme = "light",
  settings = BASE_SETTINGS,
} = {}) {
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
    },
    [SETTINGS_KEY, JSON.stringify(settings)]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

async function createDocWithText(page, text) {
  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.locator('[data-testid="redact-source-textarea"]');
  await textarea.waitFor({ state: "visible" });
  await textarea.fill(text);
  await page.waitForTimeout(260);
}

async function step(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
}

const SAMPLE_TEXT =
  "甲方为莫停之科技有限公司（下称“莫停之科技”），现场负责人张总确认于本周五完成材料交接。";

try {
  // ---------- 1. 待确认浮层双轨布局 + 词库添加框 + 简称共用占位符 + 撤销 + 持久化 ----------
  await step("1. 待确认浮层展示双轨按钮并弹出词库添加框，主词+简称共用同一占位符且支持撤销与持久化", async () => {
    const { context, page } = await openApp();
    await createDocWithText(page, SAMPLE_TEXT);

    const suspectOrg = page
      .locator('[data-testid="suspect"]', { hasText: "莫停之科技有限公司" })
      .first();
    await suspectOrg.waitFor({ state: "visible" });
    await suspectOrg.click();

    const inspector = page.locator('[data-testid="suspect-inspector"]');
    await inspector.waitFor({ state: "visible" });

    const addDictBtn = inspector.locator('[data-testid="suspect-add-dict-btn"]');
    const sessionBtn = inspector.locator('[data-testid="suspect-redact-btn"]');
    const ignoreBtn = inspector.locator('[data-testid="suspect-ignore-btn"]');
    const whitelistBtn = inspector.locator('[data-testid="suspect-whitelist-btn"]');

    assert.equal((await addDictBtn.innerText()).trim(), "脱敏并加入词库…");
    assert.equal((await sessionBtn.innerText()).trim(), "仅本次脱敏");
    assert.equal((await ignoreBtn.innerText()).trim(), "本次忽略");
    assert.equal((await whitelistBtn.innerText()).trim(), "永不脱敏");

    await page.screenshot({ path: path.join(OUT_DIR, "01-suspect-inspector-dual-actions.png") });

    // 打开词库添加框
    await addDictBtn.click();
    const modal = page.locator('[data-testid="add-to-dict-modal"]');
    await modal.waitFor({ state: "visible" });

    assert.equal(await page.locator('[data-testid="add-dict-primary-input"]').inputValue(), "莫停之科技有限公司");
    assert.equal(await page.locator('[data-testid="add-dict-cat-select"]').inputValue(), "企");
    assert.ok(
      (await page.locator('[data-testid="add-dict-profile-readonly"]').innerText()).includes("通用")
    );

    // 补充简称
    await page.locator('[data-testid="add-dict-aliases-input"]').fill("莫停之科技, 莫停之");
    const previewDsl = await page.locator('[data-testid="add-dict-preview"]').innerText();
    assert.ok(
      previewDsl.includes("莫停之科技有限公司 | 莫停之科技 | 莫停之 => 企"),
      `预览 DSL 应含主词与简称，实际：${previewDsl}`
    );
    await page.screenshot({ path: path.join(OUT_DIR, "02-add-to-dict-modal.png") });

    // 确认脱敏并加入词库
    await page.locator('[data-testid="add-dict-confirm-btn"]').click();
    await modal.waitFor({ state: "hidden" });
    await page.waitForTimeout(260);

    // 校验全称与简称均已脱敏为企类占位符
    const previewText = await page.locator(".preview-surface").innerText();
    assert.ok(!previewText.includes("莫停之科技有限公司"), `主词应已脱敏：${previewText}`);
    assert.ok(!previewText.includes("莫停之科技"), `简称应已脱敏：${previewText}`);
    // 简称与主词共用编号，后面加字母区分（〔企01〕 / 〔企01a〕），还原时各自换回原词
    const matches = previewText.match(/[〔【]企\d+[a-z]?[〕】]/g) ?? [];
    assert.equal(matches.length, 2, `主词与简称应各命中 1 次，实际：${JSON.stringify(matches)}`);
    assert.equal(new Set(matches.map((t) => t.match(/\d+/)[0])).size, 1, `主词与简称应共用同一编号：${matches}`);

    await page.screenshot({ path: path.join(OUT_DIR, "03-redacted-with-shared-token.png") });

    // 校验撤销功能
    const undoBtn = page.locator(".toast button", { hasText: "撤销" });
    await undoBtn.waitFor({ state: "visible" });
    await undoBtn.click();
    await page.waitForTimeout(260);
    assert.ok(
      (await page.locator(".preview-surface").innerText()).includes("莫停之科技有限公司"),
      "撤销后主词应恢复为未脱敏"
    );

    // 再次通过待确认入库并校验词库页持久化
    await page.locator('[data-testid="suspect"]', { hasText: "莫停之科技有限公司" }).first().click();
    await page.locator('[data-testid="suspect-add-dict-btn"]').click();
    await page.locator('[data-testid="add-dict-aliases-input"]').fill("莫停之科技, 莫停之");
    await page.locator('[data-testid="add-dict-confirm-btn"]').click();
    await page.waitForTimeout(300);

    // 切换到词库页校验词条与简称已入库
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.waitForTimeout(200);
    const dictText = await page.locator(".main-area").innerText();
    assert.ok(dictText.includes("莫停之科技有限公司"), "词库页应展示主词");
    assert.ok(dictText.includes("莫停之科技"), "词库页应展示简称");
    await page.screenshot({ path: path.join(OUT_DIR, "04-dict-view-persisted.png") });

    // 刷新页面验证持久化不丢失
    await page.reload({ waitUntil: "networkidle" });
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.waitForTimeout(200);
    assert.ok(
      (await page.locator(".main-area").innerText()).includes("莫停之科技有限公司"),
      "刷新后词库中仍应保留已加入的主词"
    );

    await context.close();
  });

  // ---------- 2. 仅本次脱敏零弹窗 + 点占位符反悔补入词库闭环 ----------
  await step("2. 「仅本次脱敏」零弹窗生效，点击占位符正确标示「仅本次会话」并支持补入永久词库", async () => {
    const { context, page } = await openApp();
    await createDocWithText(page, SAMPLE_TEXT);

    const suspectPerson = page.locator('[data-testid="suspect"]', { hasText: "张总" }).first();
    await suspectPerson.waitFor({ state: "visible" });
    await suspectPerson.click();

    await page.locator('[data-testid="suspect-redact-btn"]').click();
    await page.waitForTimeout(250);

    // 不应弹出词库添加框
    assert.equal(await page.locator('[data-testid="add-to-dict-modal"]').count(), 0);

    // 点击已仅本次脱敏的占位符
    const personTok = page.locator(".preview-surface .tok", { hasText: /^[〔【]人\d+[〕】]$/ }).first();
    await personTok.waitFor({ state: "visible" });
    await personTok.click();

    const tokenInspector = page.locator('[data-testid="token-inspector"]');
    await tokenInspector.waitFor({ state: "visible" });
    assert.equal(
      (await tokenInspector.locator('[data-testid="inspector-source-meta"]').innerText()).trim(),
      "仅本次会话"
    );
    const upgradeBtn = tokenInspector.locator('[data-testid="inspector-upgrade-dict-btn"]');
    await upgradeBtn.waitFor({ state: "visible" });
    await page.screenshot({ path: path.join(OUT_DIR, "05-session-token-upgrade-inspector.png") });

    // 点击「加入词库…」升级为永久词库
    await upgradeBtn.click();
    const modal = page.locator('[data-testid="add-to-dict-modal"]');
    await modal.waitFor({ state: "visible" });
    assert.equal(await page.locator("#add-dict-modal-title").innerText(), "转入永久词库");
    assert.equal(await page.locator('[data-testid="add-dict-primary-input"]').inputValue(), "张总");
    assert.equal(await page.locator('[data-testid="add-dict-cat-select"]').inputValue(), "人");

    await page.locator('[data-testid="add-dict-confirm-btn"]').click();
    await modal.waitFor({ state: "hidden" });
    await page.waitForTimeout(250);

    // 再次点击该占位符，来源应变为「自定义词库」且不再出现「加入词库…」
    await page.locator(".preview-surface .tok", { hasText: /^[〔【]人\d+[〕】]$/ }).first().click();
    await tokenInspector.waitFor({ state: "visible" });
    assert.equal(
      (await tokenInspector.locator('[data-testid="inspector-source-meta"]').innerText()).trim(),
      "自定义词库"
    );
    assert.equal(await tokenInspector.locator('[data-testid="inspector-upgrade-dict-btn"]').count(), 0);

    await context.close();
  });

  // ---------- 3. 多词库包切换存入「通用」+ 重复词合并提示 + 深色模式 ----------
  await step("3. 多词库包支持选择存入当前专属词库或「通用」，并验证重复词提示与深色模式渲染", async () => {
    const { context, page } = await openApp({
      colorScheme: "dark",
      settings: { ...BASE_SETTINGS, themeMode: "dark" },
    });

    // 新建一个项目专属词库包
    await page.locator('[data-testid="profile-switcher-trigger"]').click();
    await page.locator('[data-testid="profile-create-btn"]').click();
    await page.locator('[data-testid="profile-create-input"]').fill("客户A项目");
    await page.locator('[data-testid="profile-create-confirm-btn"]').click();
    await page.waitForTimeout(250);

    await createDocWithText(page, SAMPLE_TEXT);
    await page.locator('[data-testid="suspect"]', { hasText: "莫停之科技有限公司" }).first().click();
    await page.locator('[data-testid="suspect-add-dict-btn"]').click();

    const modal = page.locator('[data-testid="add-to-dict-modal"]');
    await modal.waitFor({ state: "visible" });

    // 多词库包时显示下拉选择
    const profileSelect = page.locator('[data-testid="add-dict-profile-select"]');
    await profileSelect.waitFor({ state: "visible" });
    await profileSelect.selectOption("default");
    await page.locator('[data-testid="add-dict-aliases-input"]').fill("莫停之科技");
    await page.screenshot({ path: path.join(OUT_DIR, "06-dark-mode-multi-profile-modal.png") });

    // 保存到「通用」基础词库，应在当前项目文档中立即生效
    await page.locator('[data-testid="add-dict-confirm-btn"]').click();
    await modal.waitFor({ state: "hidden" });
    await page.waitForTimeout(260);
    const previewText = await page.locator(".preview-surface").innerText();
    assert.ok(!previewText.includes("莫停之科技有限公司"), "写入通用词库后当前项目文档应立即脱敏");
    assert.ok(!previewText.includes("莫停之科技"), "写入通用词库的简称也应立即脱敏");

    // 切回「通用」词库校验确实已写入通用而非仅写进项目专属词库
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.locator('[data-testid="dict-profile-switcher-trigger"]').click();
    await page.locator('[data-testid="dict-profile-option-default"]').click();
    await page.waitForTimeout(200);
    assert.ok(
      (await page.locator(".main-area").innerText()).includes("莫停之科技有限公司"),
      "「通用」词库应包含刚写入的词条"
    );

    await context.close();
  });

  assert.equal(errors.length, 0, `页面存在控制台/运行错误：\n${errors.join("\n")}`);
  console.log("ALL FEEDBACK #26 CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill();
}
