// 端到端验证反馈 #34（地域 + 紧随的机关单位后缀可开关合并为单位）：
// 1. 默认关闭态：1:1 复现反馈 #34 全部 6 行（含大理白族自治州/大理州别名组），保持 〔区02a〕人民政府、〔区04〕人民政府
// 2. 偏好设置（浅色）：核对新增开关、说明与动态白盒示例（开启后切为 〔企01〕）
// 3. 偏好设置（深色 + 顶部「单位」规则关闭）：核对暂停生效提示条
// 4. 开启态主界面预览：大理州人民政府 → 〔企01〕，云南省楚雄彝族自治州永仁县莲池乡人民政府 → 〔企02〕，第 5 行保持 〔区03〕
// 5. 边界矩阵：职能部门+办公厅/办公室延伸、弱后缀防误杀、顿号隔断、自定义标签、词库已有单位、泛地域
// 6. 规则栏「地域 2/2 ▾」下拉菜单底部轻量联动提示
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1454);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261219-feedback-34-region-org-merge")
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
};

async function openApp({
  width = 1280,
  height = 820,
  colorScheme = "light",
  settings = BASE_SETTINGS,
  dictRaw = "",
  whitelist = [],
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
  await page.waitForTimeout(320);
}

async function step(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
}

try {
  const FB34_DICT = [
    "昆明市 => 区",
    "大理白族自治州 | 大理州 => 区",
    "云南省 => 区",
    "楚雄彝族自治州 => 区",
    "永仁县 => 区",
    "莲池乡 => 区",
  ].join("\n");

  const FB34_TEXT = [
    "莫停之科技有限公司",
    "昆明市官渡区",
    "大理州人民政府",
    "昆明市关度区",
    "云南省楚雄彝族自治州永仁县莲池乡",
    "云南省楚雄彝族自治州永仁县莲池乡人民政府",
  ].join("\n");

  await step("1. 显式关闭态复现拆分行为 + 设置页开启态 + 开启态预览 + 地域下拉解耦提示", async () => {
    const { context, page } = await openApp({
      dictRaw: FB34_DICT,
      settings: {
        ...BASE_SETTINGS,
        rules: { keepEntitySuffix: false, orgGeneral: false, regionMergeOrgSuffix: false },
      },
    });
    await createDocWithText(page, FB34_TEXT);

    const defaultPreview = await page.locator(".preview-surface").innerText();
    const defaultLines = defaultPreview.split("\n").map((l) => l.trim());
    assert.equal(defaultLines[1], "〔区01〕", `昆明市官渡区：${defaultLines[1]}`);
    assert.equal(defaultLines[2], "〔区02a〕人民政府", `默认关闭态保留别名：${defaultLines[2]}`);
    assert.equal(defaultLines[3], "〔区03〕关度区", `错字保留：${defaultLines[3]}`);
    assert.equal(defaultLines[4], "〔区04〕", `四级地域：${defaultLines[4]}`);
    assert.equal(defaultLines[5], "〔区04〕人民政府", `默认关闭态保留后缀：${defaultLines[5]}`);
    await page.screenshot({ path: path.join(OUT_DIR, "01-feedback-34-default-off.png") });

    // 打开设置页 -> 脱敏策略（浅色），开启开关并核对白盒示例
    await page.locator('[data-testid="settings-btn"]').click();
    await page.locator('[data-testid="settings-nav-rules"]').click();
    const row = page.locator('[data-testid="region-merge-org-suffix-setting"]');
    await row.scrollIntoViewIfNeeded();
    await row.waitFor({ state: "visible" });

    const exOff = await page.locator('[data-testid="region-merge-org-whitebox-example"]').innerText();
    assert.ok(exOff.includes("〔区01〕") && exOff.includes("人民政府"), `关闭态白盒示例错误：${exOff}`);

    await page.locator('[data-testid="region-merge-org-suffix-toggle"]').click();
    await page.waitForTimeout(220);
    const exOn = await page.locator('[data-testid="region-merge-org-whitebox-example"]').innerText();
    assert.ok(exOn.includes("〔企01〕") && exOn.includes("整词升级为单位标记"), `开启态白盒示例错误：${exOn}`);
    await page.screenshot({ path: path.join(OUT_DIR, "02-settings-org-merge-light.png") });

    // 回到主预览验证开启态合并结果
    await page.getByRole("button", { name: "完成" }).click();
    await page.waitForTimeout(280);
    const onPreview = await page.locator(".preview-surface").innerText();
    const onLines = onPreview.split("\n").map((l) => l.trim());
    assert.equal(onLines[1], "〔区01〕", `昆明市官渡区应保持为地域：${onLines[1]}`);
    assert.equal(onLines[2], "〔企01〕", `大理州人民政府应升级为单位：${onLines[2]}`);
    assert.equal(onLines[3], "〔区02〕关度区", `错字保留：${onLines[3]}`);
    assert.equal(onLines[4], "〔区03〕", `第 5 行纯地域保留：${onLines[4]}`);
    assert.equal(onLines[5], "〔企02〕", `第 6 行应升级为单位：${onLines[5]}`);
    await page.screenshot({ path: path.join(OUT_DIR, "04-feedback-34-merged-on.png") });

    // 展开「地域 2/2 ▾」下拉菜单检查解耦提示，再在深色设置页确认开关状态
    await page.locator('[data-testid="rule-group-region"] .rule-group-trigger').click();
    const menuHint = page.locator('[data-testid="region-menu-org-merge-hint"]');
    await menuHint.waitFor({ state: "visible" });
    const hintText = await menuHint.innerText();
    assert.ok(hintText.includes("裸地名") && hintText.includes("单位"), hintText);
    await page.screenshot({ path: path.join(OUT_DIR, "06-region-dropdown-hint.png") });

    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    await page.locator('[data-testid="settings-btn"]').click();
    await page.locator('[data-testid="settings-nav-general"]').click();
    await page.locator('[data-testid="theme-mode-dark"]').click();
    await page.locator('[data-testid="settings-nav-rules"]').click();
    const darkRow = page.locator('[data-testid="region-merge-org-suffix-setting"]');
    await darkRow.scrollIntoViewIfNeeded();
    await darkRow.waitFor({ state: "visible" });
    await page.screenshot({ path: path.join(OUT_DIR, "03-settings-org-merge-dark-paused.png") });

    await context.close();
  });

  await step("2. 边界矩阵验证（部门/延伸/弱后缀/顿号/自定义码/词库单位/泛地域）", async () => {
    const B_DICT = ["昆明市 => 城", "昆明市人民政府 => 企", "华东 => 区"].join("\n");
    const B_TEXT = [
      "A: 云南省人民政府办公厅",
      "B: 永仁县财政局办公室",
      "C: 昆明市官渡区人民法院",
      "D: 楚雄彝族自治州疾控中心",
      "E: 昆明市企业代表",
      "F: 云南省银行从业协会",
      "G: 永仁县党委、政府",
      "H: 云南省昆明市人民政府",
      "I: 华东人民政府",
      "J: 北京市人民政府",
    ].join("\n");

    const { context, page } = await openApp({
      dictRaw: B_DICT,
      settings: {
        ...BASE_SETTINGS,
        rules: {
          keepEntitySuffix: false, orgGeneral: false,
          regionMergeOrgSuffix: true,
        },
      },
    });
    await createDocWithText(page, B_TEXT);

    const preview = await page.locator(".preview-surface").innerText();
    const lines = preview.split("\n").map((l) => l.trim());
    assert.equal(lines[0], "A: 〔企01〕", lines[0]);
    assert.equal(lines[1], "B: 〔企02〕", lines[1]);
    assert.equal(lines[2], "C: 〔城01〕〔企03〕", lines[2]);
    assert.equal(lines[3], "D: 〔企04〕", lines[3]);
    assert.equal(lines[4], "E: 〔城01〕企业代表", lines[4]);
    assert.equal(lines[5], "F: 〔区01〕银行从业协会", lines[5]);
    assert.equal(lines[6], "G: 〔企05〕、政府", lines[6]);
    assert.equal(lines[7], "H: 〔区01〕〔企06〕", lines[7]);
    assert.equal(lines[8], "I: 〔区02〕人民政府", lines[8]);
    assert.equal(lines[9], "J: 〔企07〕", lines[9]);

    await page.screenshot({ path: path.join(OUT_DIR, "05-boundary-matrix-on.png") });
    await context.close();
  });

  await step("3. 白名单精准作用域验证（完整机构名拦截，泛化后缀仅保护单独出现）", async () => {
    const { context, page } = await openApp({
      whitelist: ["北京市人民政府"],
      settings: {
        ...BASE_SETTINGS,
        rules: { keepEntitySuffix: false, orgGeneral: false, regionMergeOrgSuffix: true },
      },
    });
    await createDocWithText(page, "北京市人民政府");
    const preview = (await page.locator(".preview-surface").innerText()).trim();
    assert.equal(preview, "北京市人民政府", `完整机构白名单应保留原文：${preview}`);
    await context.close();

    const { context: ctx2, page: page2 } = await openApp({
      whitelist: ["人民政府"],
      settings: {
        ...BASE_SETTINGS,
        rules: { keepEntitySuffix: false, orgGeneral: false, regionMergeOrgSuffix: true },
      },
    });
    await createDocWithText(page2, "北京市人民政府\n请人民政府研究");
    const lines = (await page2.locator(".preview-surface").innerText())
      .split("\n")
      .map((l) => l.trim());
    assert.equal(lines[0], "〔企01〕", `泛化后缀白名单不阻断完整地域+机关合并：${lines[0]}`);
    assert.equal(lines[1], "请人民政府研究", `单独出现的白名单后缀仍受保护：${lines[1]}`);
    await ctx2.close();
  });

  assert.equal(errors.length, 0, `页面存在控制台/运行时错误：${errors.join("; ")}`);
  console.log("ALL FEEDBACK #34 E2E CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
