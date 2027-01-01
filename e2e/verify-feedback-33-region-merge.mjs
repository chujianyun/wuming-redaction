// 端到端验证反馈 #33：
// 1. 复现用户「通用」词库含云南多级地名（昆明市/大理州/云南省/楚雄彝族自治州/永仁县/莲池乡），
//    但「官渡区」仅靠内置正则命中时的混合场景：
//    - 昆明市官渡区 跨层合并为单个〔区01〕，彻底消除 v0.3.36 的「官渡区」漏脱回归
//    - 云南省楚雄彝族自治州永仁县莲池乡 合并为单个〔区04〕，解决用户反馈的 4 段未合并问题
// 2. 边界矩阵：复合词库续接、五级村/社区、不同自定义代号、泛地域词、同级并列、标点隔断
// 3. 设置弹窗「合并连续多级地域名」更新后的文案与白盒示例（浅色开启 + 深色关闭）
// 4. 关闭合并开关后：拆分为独立编号，且「官渡区」依然正常脱敏不漏脱
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1453);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261219-feedback-33-region-merge")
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
// 本例只看地域合并，「党政机构整词识别」（v0.3.45 起默认开启）由 #34 / #42 的用例覆盖。
const BASE_SETTINGS = {
  version: 1,
  acceptedDisclaimerVersion: 1,
  onboardingCompleted: true,
  rules: { keepEntitySuffix: false, regionMergeOrgSuffix: false },
};

async function openApp({
  width = 1280,
  height = 820,
  colorScheme = "light",
  settings = BASE_SETTINGS,
  dictRaw = "",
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
  await page.waitForTimeout(300);
}

async function step(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
}

try {
  const FB33_DICT = [
    "昆明市 => 区",
    "大理州 => 区",
    "云南省 => 区",
    "楚雄彝族自治州 => 区",
    "永仁县 => 区",
    "莲池乡 => 区",
  ].join("\n");

  const FB33_TEXT = [
    "莫停之科技有限公司",
    "昆明市官渡区",
    "大理州人民政府",
    "昆明市关度区",
    "云南省楚雄彝族自治州永仁县莲池乡",
  ].join("\n");

  await step("1. 反馈 #33 原文 + 用户词库复现：四级地名合并且昆明市官渡区零漏脱", async () => {
    const { context, page } = await openApp({ dictRaw: FB33_DICT });
    await createDocWithText(page, FB33_TEXT);

    const previewText = await page.locator(".preview-surface").innerText();
    const lines = previewText.split("\n").map((l) => l.trim());
    assert.equal(lines[1], "〔区01〕", `昆明市(词库)+官渡区(正则) 应合并且不漏脱，实际：${lines[1]}`);
    assert.ok(!previewText.includes("官渡区"), `官渡区绝不能明文漏出：${previewText}`);
    assert.equal(lines[2], "〔区02〕人民政府", `大理州人民政府应保留机构尾词：${lines[2]}`);
    assert.equal(lines[3], "〔区03〕关度区", `昆明市关度区应仅脱敏昆明市：${lines[3]}`);
    assert.equal(lines[4], "〔区04〕", `云南省楚雄彝族自治州永仁县莲池乡应合并为单个标记：${lines[4]}`);

    await page.screenshot({ path: path.join(OUT_DIR, "01-feedback-33-fixed-merged.png") });

    // 验证设置弹窗文案更新（浅色开启态）
    await page.locator('[data-testid="settings-btn"]').click();
    await page.locator('[data-testid="settings-nav-rules"]').click();
    const mergeRow = page.locator('[data-testid="region-merge-adjacent-setting"]');
    await mergeRow.scrollIntoViewIfNeeded();
    await mergeRow.waitFor({ state: "visible" });
    const rowText = await mergeRow.innerText();
    assert.ok(rowText.includes("含词库与内置规则"), `设置文案应明确包含词库与内置规则：${rowText}`);
    assert.ok(rowText.includes("村/社区"), `设置文案应包含村/社区层级：${rowText}`);
    assert.ok(
      (await page.locator('[data-testid="region-merge-whitebox-example"]').innerText()).includes(
        // v0.3.55（反馈 #63）起示例一律用虚构地名
        "清澜省明湖市青松县晨曦镇"
      )
    );
    await page.screenshot({ path: path.join(OUT_DIR, "03-settings-region-merge-light.png") });

    // 切换深色模式并关闭合并开关
    await page.locator('[data-testid="settings-nav-general"]').click();
    await page.locator('[data-testid="theme-mode-dark"]').click();
    await page.locator('[data-testid="settings-nav-rules"]').click();
    await page.locator('[data-testid="region-merge-adjacent-toggle"]').click();
    await page.waitForTimeout(220);
    const exampleOff = await page.locator('[data-testid="region-merge-whitebox-example"]').innerText();
    assert.ok(exampleOff.includes("按层级独立编号"), `关闭态白盒示例应显示独立编号：${exampleOff}`);
    await page.screenshot({ path: path.join(OUT_DIR, "04-settings-region-merge-off-dark.png") });

    // 回到主预览验证关闭合并后拆分且官渡区依然不漏脱
    await page.getByRole("button", { name: "完成" }).click();
    await page.waitForTimeout(280);
    const splitPreview = await page.locator(".preview-surface").innerText();
    const splitLines = splitPreview.split("\n").map((l) => l.trim());
    assert.equal(splitLines[1], "〔区01〕〔区02〕", `关闭合并后昆明市官渡区应拆分且不漏脱：${splitLines[1]}`);
    assert.equal(
      splitLines[4],
      "〔区04〕〔区05〕〔区06〕〔区07〕",
      `关闭合并后四级地名应拆分为 4 段：${splitLines[4]}`
    );
    await page.screenshot({ path: path.join(OUT_DIR, "05-feedback-33-split-no-leak.png") });

    await context.close();
  });

  await step("2. 复合词库/五级村社区/自定义代号/泛地域/同级并列边界矩阵", async () => {
    const ADV_DICT = [
      "云南省昆明市 => 区",
      "云南省永仁县 => 区",
      "昆明市 => 城",
      "莲池村 => 区",
      "华东 => 区",
    ].join("\n");
    const ADV_TEXT = [
      "A: 云南省昆明市官渡区",
      "B: 永仁县莲池乡莲池村",
      "C: 昆明市官渡区",
      "D: 昆明市云南省永仁县",
      "E: 华东官渡区",
      "F: 永仁县南华县",
      "G: 昆明市、官渡区",
    ].join("\n");
    const { context, page } = await openApp({ dictRaw: ADV_DICT });
    await createDocWithText(page, ADV_TEXT);

    const preview = await page.locator(".preview-surface").innerText();
    const lines = preview.split("\n").map((l) => l.trim());
    assert.equal(lines[0], "A: 〔区01〕", `复合词库+下级区应合并：${lines[0]}`);
    assert.equal(lines[1], "B: 〔区02〕", `五级村社区应合并：${lines[1]}`);
    assert.equal(lines[2], "C: 〔城01〕〔区03〕", `不同自定义代号不应合并且不漏脱：${lines[2]}`);
    assert.equal(lines[3], "D: 〔城01〕〔区04〕", `倒挂复合地名不应合并：${lines[3]}`);
    assert.equal(lines[4], "E: 〔区05〕〔区03〕", `泛地域词华东不应误合：${lines[4]}`);
    assert.equal(lines[5], "F: 〔区06〕〔区07〕", `同级并列县不应合并：${lines[5]}`);
    assert.equal(lines[6], "G: 〔城01〕、〔区03〕", `标点隔断不应合并：${lines[6]}`);

    await page.screenshot({ path: path.join(OUT_DIR, "02-boundary-matrix-merged.png") });
    await context.close();
  });

  assert.equal(errors.length, 0, `页面存在控制台/运行时错误：${errors.join("; ")}`);
  console.log("ALL FEEDBACK #33 E2E CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
