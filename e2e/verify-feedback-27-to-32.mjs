// 端到端验证反馈 #27-#32：
// #27 偏好设置 4 栏导航（新增「通用与关于」，纯化「安全与数据」）
// #28 待确认浮层 2x2 垂直对齐网格（左列永久 / 右列本次）
// #29/#30/#31 核对浮层按来源分流（自定义词库移除「加入白名单」、新增「修改词库…」与「移出词库」闭环；内置正则保留「加入白名单」）
// #32 连续多级地域名严格层级递降合并 + 偏好设置白盒开关切换 + 深色模式验证
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1448);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261219-feedback-27-to-32")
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
  rules: { orgGeneral: false, keepEntitySuffix: false, regionMergeOrgSuffix: false },
};

async function openApp({
  width = 1280,
  height = 820,
  colorScheme = "light",
  settings = BASE_SETTINGS,
  dictRaw = null,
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
    ([sKey, sVal, customDict]) => {
      if (!localStorage.getItem(sKey)) localStorage.setItem(sKey, sVal);
      if (customDict !== null) {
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
      }
    },
    [SETTINGS_KEY, JSON.stringify(settings), dictRaw]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

async function createDocWithText(page, text) {
  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.locator('[data-testid="redact-source-textarea"]');
  await textarea.waitFor({ state: "visible" });
  await textarea.fill(text);
  await page.waitForTimeout(280);
}

async function step(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
}

try {
  // ---------- 1. #27 偏好设置 4 栏分类纯化 ----------
  await step("1. #27 偏好设置新增「通用与关于」并纯化「安全与数据」", async () => {
    const { context, page } = await openApp();
    await page.locator('[data-testid="settings-btn"]').click();
    await page.waitForSelector(".settings-sheet");

    const navLabels = await page.locator(".settings-nav-btn").allInnerTexts();
    assert.deepEqual(
      navLabels.map((s) => s.trim()),
      ["离线模型", "脱敏与还原", "安全与数据", "通用与关于"],
      `导航应为 4 栏，实际：${JSON.stringify(navLabels)}`
    );

    // 切到「通用与关于」，应包含外观主题、软件更新、安全合规与免责声明
    await page.locator('[data-testid="settings-nav-general"]').click();
    await page.locator('[data-testid="theme-mode-setting"]').waitFor({ state: "visible" });
    await page.locator('[data-testid="software-update-section"]').waitFor({ state: "visible" });
    await page.locator('[data-testid="settings-disclaimer-row"]').waitFor({ state: "visible" });
    await page.screenshot({ path: path.join(OUT_DIR, "01-settings-general-tab.png") });

    // 切到「安全与数据」，不应再包含外观主题、软件更新、免责声明
    await page.locator('[data-testid="settings-nav-security"]').click();
    await page.locator('[data-testid="strict-offline-toggle"]').waitFor({ state: "visible" });
    assert.equal(await page.locator('[data-testid="theme-mode-setting"]').count(), 0);
    assert.equal(await page.locator('[data-testid="software-update-section"]').count(), 0);
    assert.equal(await page.locator('[data-testid="settings-disclaimer-row"]').count(), 0);
    const secText = await page.locator(".settings-content").innerText();
    assert.ok(secText.includes("严格纯离线模式"));
    // v0.3.37 安全加固后，「内存零落盘保障」改为可选的存储方式，默认仍是不写磁盘
    assert.ok(secText.includes("纯内存模式（推荐 · 默认）"));
    assert.ok(secText.includes("纯内存 · 零落盘"), "默认应处于不写磁盘的状态");
    assert.ok(secText.includes("导出自定义词库 (.toml)"));
    await page.screenshot({ path: path.join(OUT_DIR, "02-settings-security-purified.png") });

    await context.close();
  });

  // ---------- 2. #28 待确认浮层 2x2 对齐验证 ----------
  await step("2. #28 待确认浮层按钮 2x2 垂直对齐（左列永久 / 右列本次）", async () => {
    const { context, page } = await openApp();
    await createDocWithText(page, "甲方为莫停之科技有限公司，联系人周总。");

    const suspect = page.locator('[data-testid="suspect"]', { hasText: "莫停之科技有限公司" }).first();
    await suspect.waitFor({ state: "visible" });
    await suspect.click();

    const inspector = page.locator('[data-testid="suspect-inspector"]');
    await inspector.waitFor({ state: "visible" });

    const addDictBox = await inspector.locator('[data-testid="suspect-add-dict-btn"]').boundingBox();
    const sessionBox = await inspector.locator('[data-testid="suspect-redact-btn"]').boundingBox();
    const wlBox = await inspector.locator('[data-testid="suspect-whitelist-btn"]').boundingBox();
    const ignoreBox = await inspector.locator('[data-testid="suspect-ignore-btn"]').boundingBox();

    assert.ok(addDictBox && sessionBox && wlBox && ignoreBox, "四个按钮均应可见");
    // 左列：永不脱敏在脱敏并加入词库正下方
    assert.ok(Math.abs(addDictBox.x - wlBox.x) <= 2, `左列未对齐：${addDictBox.x} vs ${wlBox.x}`);
    assert.ok(wlBox.y > addDictBox.y + addDictBox.height, "永不脱敏应在第二行");
    // 右列：本次忽略在仅本次脱敏正下方
    assert.ok(Math.abs(sessionBox.x - ignoreBox.x) <= 2, `右列未对齐：${sessionBox.x} vs ${ignoreBox.x}`);
    assert.ok(ignoreBox.y > sessionBox.y + sessionBox.height, "本次忽略应在第二行");
    // 永不脱敏在左侧，本次忽略在右侧
    assert.ok(wlBox.x < ignoreBox.x, "永不脱敏应在左列，本次忽略应在右列");

    await page.screenshot({ path: path.join(OUT_DIR, "03-suspect-inspector-2x2.png") });
    await context.close();
  });

  // ---------- 3. #29/#30/#31 自定义词库浮层移除白名单 + 修改词库 + 移出词库 ----------
  await step("3. #29/#30/#31 核对浮层按来源分流：自定义词库支持修改与移出，内置正则保留白名单", async () => {
    const { context, page } = await openApp({
      dictRaw: "昆明市关度区 => 区\n昆明市官渡区 => 区",
    });
    await createDocWithText(page, "莫停之科技有限公司\n昆明市官渡区\n大理州人民政府\n昆明市关度区");

    // 3a. 点击自定义词库错词「昆明市关度区」的标记
    const dictTokens = page.locator(".preview-surface .tok.source-dict");
    const dictCount = await dictTokens.count();
    assert.equal(dictCount, 2, `自定义词库应命中 2 处，实际 ${dictCount}`);
    await dictTokens.nth(1).click();

    const inspector = page.locator('[data-testid="token-inspector"]');
    await inspector.waitFor({ state: "visible" });
    assert.ok((await inspector.innerText()).includes("昆明市关度区"));
    assert.equal(
      await inspector.locator('[data-testid="inspector-whitelist-btn"]').count(),
      0,
      "自定义词库命中不应显示「加入白名单」"
    );
    await inspector.locator('[data-testid="inspector-edit-dict-btn"]').waitFor({ state: "visible" });
    await inspector.locator('[data-testid="inspector-ignore-once-btn"]').waitFor({ state: "visible" });
    await page.screenshot({ path: path.join(OUT_DIR, "04-custom-dict-inspector-no-whitelist.png") });

    // 3b. 点击「修改词库…」，验证预填并修改为「昆明市五华区」
    await inspector.locator('[data-testid="inspector-edit-dict-btn"]').click();
    const modal = page.locator('[data-testid="add-to-dict-modal"]');
    await modal.waitFor({ state: "visible" });
    assert.equal(await page.locator('[data-testid="add-dict-primary-input"]').inputValue(), "昆明市关度区");
    assert.equal(await page.locator('[data-testid="add-dict-cat-select"]').inputValue(), "区");
    await page.locator('[data-testid="edit-dict-remove-btn"]').waitFor({ state: "visible" });
    await page.screenshot({ path: path.join(OUT_DIR, "05-edit-dict-modal.png") });

    // 修改主词并保存
    await page.locator('[data-testid="add-dict-primary-input"]').fill("昆明市五华区");
    await page.locator('[data-testid="add-dict-confirm-btn"]').click();
    await modal.waitFor({ state: "hidden" });
    await page.waitForTimeout(260);

    // 修改后原文「昆明市关度区」不再被自定义词库整词命中，仅剩「昆明市」由正则命中
    const previewAfterEdit = await page.locator(".preview-surface").innerText();
    assert.ok(previewAfterEdit.includes("关度区"), `修正词库后错字「关度区」不应再被误脱：${previewAfterEdit}`);

    // 点击撤销恢复「昆明市关度区」再测「移出词库」
    await page.locator(".toast-action").click();
    await page.waitForTimeout(260);
    assert.equal(await page.locator(".preview-surface .tok.source-dict").count(), 2, "撤销后应恢复 2 处自定义词库命中");

    // 重新打开编辑并点击「移出词库」
    await page.locator(".preview-surface .tok.source-dict").nth(1).click();
    await page.locator('[data-testid="inspector-edit-dict-btn"]').click();
    await page.locator('[data-testid="edit-dict-remove-btn"]').click();
    await page.waitForTimeout(260);
    assert.equal(await page.locator(".preview-surface .tok.source-dict").count(), 1, "移出词库后应仅剩 1 处自定义词库命中");

    // 3c. 点击内置正则地域（大理州），应保留「加入白名单」且无「修改词库…」
    const regexTok = page.locator(".preview-surface .tok.source-regex").first();
    await regexTok.click();
    await inspector.waitFor({ state: "visible" });
    await inspector.locator('[data-testid="inspector-whitelist-btn"]').waitFor({ state: "visible" });
    assert.equal(
      await inspector.locator('[data-testid="inspector-edit-dict-btn"]').count(),
      0,
      "内置正则命中不应显示「修改词库…」"
    );

    await context.close();
  });

  // ---------- 4. #32 连续多级地域名智能合并 + 设置白盒开关 + 深色模式 ----------
  await step("4. #32 连续多级地域名默认合并，并可在设置中切换回拆分与深色模式正常渲染", async () => {
    const { context, page } = await openApp({ dictRaw: "" });
    const sample = [
      "永仁县莲池乡",
      "昆明市官渡区",
      "云南省楚雄彝族自治州永仁县莲池乡",
      "江苏省苏州市昆山市花桥镇",
      "永仁县南华县",
      "昆明市、官渡区",
    ].join("\n");
    await createDocWithText(page, sample);

    const previewTextMerged = await page.locator(".preview-surface").innerText();
    const mergedLines = previewTextMerged.split("\n").map((l) => l.trim());
    // 前 4 行均为严格递降多级地域，各合并为 1 个标记
    assert.equal(mergedLines[0], "〔区01〕", `永仁县莲池乡应合并：${mergedLines[0]}`);
    assert.equal(mergedLines[1], "〔区02〕", `昆明市官渡区应合并：${mergedLines[1]}`);
    assert.equal(mergedLines[2], "〔区03〕", `四级地名应合并：${mergedLines[2]}`);
    assert.equal(mergedLines[3], "〔区04〕", `地级市+县级市+镇应合并：${mergedLines[3]}`);
    // 第 5 行同级并列不合并
    assert.equal(mergedLines[4], "〔区05〕〔区06〕", `永仁县南华县不应合并：${mergedLines[4]}`);
    // 第 6 行顿号分隔不合并
    assert.equal(mergedLines[5], "〔区07〕、〔区08〕", `昆明市、官渡区不应合并：${mergedLines[5]}`);

    await page.screenshot({ path: path.join(OUT_DIR, "06-region-merge-enabled.png") });

    // 打开设置 -> 脱敏与还原，核验白盒开关并关闭合并
    await page.locator('[data-testid="settings-btn"]').click();
    await page.locator('[data-testid="settings-nav-rules"]').click();
    const mergeRow = page.locator('[data-testid="region-merge-adjacent-setting"]');
    await mergeRow.scrollIntoViewIfNeeded();
    await mergeRow.waitFor({ state: "visible" });
    assert.ok((await page.locator('[data-testid="region-merge-whitebox-example"]').innerText()).includes("合并为完整地名"));

    // 切换为深色并关闭合并开关截图
    await page.locator('[data-testid="settings-nav-general"]').click();
    await page.locator('[data-testid="theme-mode-dark"]').click();
    await page.locator('[data-testid="settings-nav-rules"]').click();
    await page.locator('[data-testid="region-merge-adjacent-toggle"]').click();
    await page.waitForTimeout(200);
    assert.ok((await page.locator('[data-testid="region-merge-whitebox-example"]').innerText()).includes("按层级独立编号"));
    await page.screenshot({ path: path.join(OUT_DIR, "07-settings-region-merge-dark.png") });

    // 关闭设置回到主界面验证拆分生效
    await page.getByRole("button", { name: "完成" }).click();
    await page.waitForTimeout(260);
    const previewTextSplit = await page.locator(".preview-surface").innerText();
    const splitLines = previewTextSplit.split("\n").map((l) => l.trim());
    assert.equal(splitLines[0], "〔区01〕〔区02〕", `关闭合并后永仁县莲池乡应拆分：${splitLines[0]}`);
    assert.equal(splitLines[1], "〔区03〕〔区04〕", `关闭合并后昆明市官渡区应拆分：${splitLines[1]}`);

    await context.close();
  });

  assert.equal(errors.length, 0, `页面存在控制台/运行时错误：${errors.join("; ")}`);
  console.log("ALL FEEDBACK #27-#32 E2E CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
