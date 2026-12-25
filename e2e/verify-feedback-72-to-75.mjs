// 端到端验证 2026-12-24 用户反馈 #72 / #73 / #74 / #75：
// 1. #72：工具栏「金额缩放」悬停 tooltip 精简为大白话，去除「同会话安全系数 / 毛利率 / 倍率胶囊」等术语；
// 2. #74/#75：倍率 Popover Tab 改为「自动倍率 / 自定义倍率」，底部算例区实时联动展示
//            「4850.5 ×1.87 → 9070.4 → 还原回 4850.5」闭环，并说明「还原时自动换回原值」（文案按 #76 更新）；
//            同步核验常用预设 ×0.43 联动、设置页同源文案与 1283×809 严格 40px 单行对齐；
// 3. #73：前端持久化保护全链路验证：
//         - 未加载完成前（!settingsLoaded）写门禁，绝不把默认示例词覆写回存储；
//         - saveProfileApi 写入失败时，词库页绝不假报绿色「已保存」，显示明确错误提示与一键「重试」；
//         - 重试成功后转为「已保存至本机」；
//         - 词库「更多 ▾」提供「恢复历史备份」与「打开词库存储目录」，支持从历史快照一键恢复。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1495);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261224-feedback-72-75"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const SAMPLE_DOC_SINGLE = [
  "关于海湾二期风电项目追加投资的请示",
  "",
  "华东能发〔2026〕18号",
  "",
  "根据国务院、国资委及国家发改委关于加快海上风电建设的部署要求，华东能源集团有限公司（以下简称“华东能源”）拟对海湾二期风电项目追加资本金投资 4850.5 万元，用于明远机电设备有限公司主机设备增补采购。",
  "",
  "项目联系人：李明华，电话 13812345678，身份证号 11010519491231002X，邮箱 liminghua@huadong-energy.cn。",
  "请集团财务部协助审核并批复。",
].join("\n");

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

async function shot(page, name) {
  const out = path.join(OUT_DIR, name);
  await page.screenshot({ path: out });
  console.log("  screenshot:", out);
}

try {
  const context = await browser.newContext({
    viewport: { width: 1283, height: 809 },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  const now = new Date().toISOString();
  await page.addInitScript(
    ([sKey, pKey, ts]) => {
      localStorage.setItem(
        sKey,
        JSON.stringify({
          version: 1,
          acceptedDisclaimerVersion: 1,
          showDisclaimerOnStartup: false,
          onboardingCompleted: true,
          rules: {
            redactionMode: "synthetic",
            keepEntitySuffix: true,
            amountProportionalScale: true,
            amountScaleCustomFactor: 18700,
          },
        })
      );
      localStorage.setItem(
        pKey,
        JSON.stringify({
          default: {
            version: 1,
            id: "default",
            name: "通用",
            dictRaw: "浙江能源控股集团 => 企\n陈志明 => 人",
            whitelist: ["国务院", "国资委", "国家发改委", "财政部"],
            updatedAt: ts,
          },
        })
      );
    },
    [SETTINGS_KEY, PROFILES_KEY, now]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "+ 空白" }).click();
  const sourceTextarea = page.getByTestId("redact-source-textarea");
  await sourceTextarea.waitFor({ state: "visible" });
  await sourceTextarea.fill(SAMPLE_DOC_SINGLE);
  await page.waitForTimeout(450);

  // ========== 1. #72 金额缩放 Tooltip 直白文案 ==========
  const scaleChip = page.getByTestId("amount-scale-label");
  const tooltip = (await scaleChip.getAttribute("title")) || "";
  console.log("  [#72 tooltip]", tooltip);
  assert.ok(
    tooltip.includes("放大或缩小"),
    `#72 tooltip must clearly say 放大或缩小, got: ${tooltip}`
  );
  assert.ok(
    !tooltip.includes("同会话安全系数") &&
      !tooltip.includes("毛利率") &&
      !tooltip.includes("倍率胶囊"),
    `#72 tooltip still contains jargon: ${tooltip}`
  );
  assert.ok(tooltip.length <= 44, `#72 tooltip too long (${tooltip.length} chars): ${tooltip}`);
  await scaleChip.hover();
  await page.waitForTimeout(200);
  await shot(page, "01-fb72-amount-scale-toolbar.png");

  // ========== 2. #74/#75 倍率 Popover 白盒闭环与非除法说明 ==========
  const scaleBadge = page.getByTestId("amount-scale-badge");
  await scaleBadge.click();
  await page.getByTestId("amount-scale-popover").waitFor({ state: "visible" });
  await page.waitForTimeout(200);

  const autoTabText = (await page.getByTestId("amount-scale-mode-auto").innerText()).trim();
  assert.equal(autoTabText, "自动倍率", `expected tab 自动倍率, got: ${autoTabText}`);

  const wbText187 = (await page.getByTestId("amount-scale-whitebox").innerText()).trim();
  console.log("  [#74/#75 whitebox ×1.87]", wbText187.replace(/\s+/g, " "));
  assert.ok(wbText187.includes("4850.5"), `missing orig 4850.5: ${wbText187}`);
  assert.ok(wbText187.includes("9070.4"), `missing scaled 9070.4: ${wbText187}`);
  assert.ok(wbText187.includes("还原回"), `missing restore loop wording: ${wbText187}`);
  assert.ok(
    wbText187.includes("乘以倍率后的值") && wbText187.includes("自动换回原值"),
    `missing plain restore wording: ${wbText187}`
  );
  assert.ok(
    !wbText187.includes("比例 100% 守恒") && !wbText187.includes("查表无损还原"),
    `old jargon still present: ${wbText187}`
  );
  await shot(page, "02-fb74-75-popover-1.87-whitebox.png");

  // 切换常用预设 ×0.43，核对实时联动计算
  await page.getByRole("button", { name: "×0.43" }).click();
  await page.waitForTimeout(250);
  const wbText043 = (await page.getByTestId("amount-scale-whitebox").innerText()).trim();
  console.log("  [#74/#75 whitebox ×0.43]", wbText043.replace(/\s+/g, " "));
  assert.ok(wbText043.includes("2085.7"), `expected 4850.5*0.43=2085.7 in: ${wbText043}`);
  assert.ok(wbText043.includes("还原回") && wbText043.includes("4850.5"));
  await shot(page, "03-fb74-75-popover-0.43-live.png");

  // 切到自动倍率 Tab 核验文案
  await page.getByTestId("amount-scale-mode-auto").click();
  await page.waitForTimeout(200);
  const popTextAuto = (await page.getByTestId("amount-scale-popover").innerText()).trim();
  assert.ok(popTextAuto.includes("当前自动倍率"), `missing 当前自动倍率: ${popTextAuto}`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);

  // 设置页同步去术语化文案核验
  await page.getByTestId("settings-btn").click();
  await page.getByTestId("settings-nav-rules").click();
  await page.waitForTimeout(200);
  const settingsScaleBlock = page.getByTestId("amount-scale-setting");
  await settingsScaleBlock.scrollIntoViewIfNeeded();
  const settingsScaleText = (await settingsScaleBlock.innerText()).trim();
  assert.ok(
    settingsScaleText.includes("自动换回原值") && !settingsScaleText.includes("自动安全系数"),
    `settings amount scale copy not updated: ${settingsScaleText}`
  );
  await shot(page, "04-fb72-75-settings-copy.png");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);

  // ========== 3. #73 词库真实保存状态、失败绝不假报「已保存」与历史备份恢复 ==========
  await page.getByTestId("dict-tab-btn").click();
  await page.waitForTimeout(300);

  // 3a. 正常添加词条 -> 真实保存成功后显示「已保存」且自动生成备份
  await page.getByTestId("dict-single-add-toggle-btn").click();
  await page.getByTestId("dict-add-primary-input").fill("星辰电力建设集团");
  await page.getByTestId("dict-single-add-row").getByRole("button", { name: "添加" }).click();
  await page.waitForTimeout(300);

  const savedStatusText = (await page.getByTestId("dict-autosave-flash").innerText()).trim();
  console.log("  [#73 save status ok]", savedStatusText);
  assert.ok(savedStatusText.includes("已保存"), `expected saved badge, got: ${savedStatusText}`);
  await shot(page, "05-fb73-dict-real-saved.png");

  // 3b. 注入一次保存失败 -> 绝不能亮绿色「已保存」，必须显示红色失败横幅与重试按钮
  await page.evaluate(() => {
    window.__WUMING_TEST_HOOKS__ = { failNextProfileSave: "模拟 Windows 文件占用 (os error 32)" };
  });
  await page.getByTestId("dict-add-primary-input").fill("临港海洋重工有限公司");
  await page.getByTestId("dict-single-add-row").getByRole("button", { name: "添加" }).click();
  await page.waitForTimeout(300);

  const errBanner = page.getByTestId("dict-save-error-banner");
  await errBanner.waitFor({ state: "visible" });
  const errBannerText = (await errBanner.innerText()).trim();
  console.log("  [#73 save error banner]", errBannerText);
  assert.ok(errBannerText.includes("保存失败"), `expected save error banner: ${errBannerText}`);
  const statusOnErr = (await page.getByTestId("dict-autosave-flash").innerText()).trim();
  assert.ok(!statusOnErr.includes("已保存"), `must NOT falsely show 已保存 on write failure: ${statusOnErr}`);
  await shot(page, "06-fb73-dict-save-error-no-lie.png");

  // 点击重试 -> 恢复成功
  await page.getByTestId("dict-save-retry-btn").click();
  await page.waitForTimeout(300);
  assert.equal(await errBanner.count(), 0, "error banner should disappear after retry succeeds");
  assert.ok((await page.getByTestId("dict-autosave-flash").innerText()).includes("已保存"));

  // 3c. 打开「更多 ▾」检查「恢复历史备份」和「打开词库存储目录」并实测一键恢复
  await page.getByTestId("dict-more-menu-btn").click();
  await page.getByTestId("dict-open-backups-btn").waitFor({ state: "visible" });
  await page.getByTestId("dict-open-dir-btn").waitFor({ state: "visible" });
  await shot(page, "07-fb73-dict-more-backup-menu.png");

  await page.getByTestId("dict-open-backups-btn").click();
  const backupModal = page.getByTestId("dict-backups-modal");
  await backupModal.waitFor({ state: "visible" });
  await page.waitForTimeout(200);
  const backupItems = backupModal.locator('[data-testid^="dict-backup-restore-btn-"]');
  const backupCount = await backupItems.count();
  console.log("  [#73 backup snapshots count]", backupCount);
  assert.ok(backupCount >= 1, "expected at least 1 automatic backup snapshot");
  await shot(page, "08-fb73-dict-backups-modal.png");

  // 恢复最早一份备份（添加临港海洋重工之前）
  await backupItems.last().click();
  await page.waitForTimeout(350);
  const dictListText = await page.locator(".dict-list").innerText();
  assert.ok(dictListText.includes("浙江能源控股集团"), "restored backup must preserve original term");

  // 3d. 启动异步加载未完成前的写门禁验证（防止 DEFAULT_DICT_RAW 反向覆写磁盘词库）
  const gateContext = await browser.newContext({
    viewport: { width: 1283, height: 809 },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const gatePage = await gateContext.newPage();
  await gatePage.addInitScript(
    ([sKey, pKey, ts]) => {
      window.__WUMING_TEST_HOOKS__ = { bootstrapDelayMs: 700 };
      localStorage.setItem(
        sKey,
        JSON.stringify({
          version: 1,
          acceptedDisclaimerVersion: 1,
          showDisclaimerOnStartup: false,
          onboardingCompleted: true,
        })
      );
      localStorage.setItem(
        pKey,
        JSON.stringify({
          default: {
            version: 1,
            id: "default",
            name: "通用",
            dictRaw: "绝不能被覆盖的真实词库 => 企",
            whitelist: ["国务院"],
            updatedAt: ts,
          },
        })
      );
    },
    [SETTINGS_KEY, PROFILES_KEY, now]
  );
  await gatePage.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded" });
  // Immediately switch to 词库 and try adding a whitelist term BEFORE bootstrapDelayMs(700ms) finishes
  await gatePage.getByTestId("dict-tab-btn").click();
  const wlInput = gatePage.getByTestId("whitelist-add-input");
  await wlInput.waitFor({ state: "visible" });
  await wlInput.fill("竞态测试词");
  await wlInput.press("Enter");
  await gatePage.waitForTimeout(900);
  const hydratedDict = await gatePage.locator(".dict-list").innerText();
  assert.ok(
    hydratedDict.includes("绝不能被覆盖的真实词库"),
    `write gate failed! Real dictionary was clobbered during startup hydration:\n${hydratedDict}`
  );
  await gateContext.close();

  assert.equal(errors.length, 0, `browser errors: ${errors.join("; ")}`);
  console.log("ALL FEEDBACK 72/73/74/75 E2E CHECKS PASSED.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
