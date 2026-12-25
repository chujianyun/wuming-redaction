// 端到端验证 2026-12-25 用户反馈 #79 / #80 / #81 / #82（方案 B）：
// 1. #79 / #81：脱敏页金额缩放浮层严格仅展示 1 条示例，且不出现冗余第 2 行与异常折行；
// 2. #80：设置页「金额缩放」与脱敏页浮层共用 AmountScaleControl（分段切换自动/自定义，
//         先选倍率再看实时单条示例，自动模式下绝不出现 ×0.63 与 ×1.5 数值矛盾，双向同步）；
// 3. #82：仿真替换 + 保留后缀下多级复合地址与基层村社完整逐级保真（含同文档共指、楼栋单元室号、
//         关闭保留后缀强隐匿、无损还原与 #78/#71/日期/金额零退化）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1498);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261225-feedback-79-80-81-82"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const MULTI_AMOUNT_AND_ADDR_TEXT = [
  "2026年12月25日项目预算 4850.5万元，配套资金 2910.3万元。",
  "永仁县永定镇电子村委会",
  "大洋市彝海街道团山路198号龙和小区",
  "另据永仁县与大洋市通报，居住在龙和小区，龙和小区居委会协助登记。",
  "云南省楚雄彝族自治州永仁县莲池乡大把关村民委员会",
  "浙江省杭州市西湖区文三路388号翠湖花园3栋2单元501室",
  "翠湖花园3栋2单元501室",
  "中国人民健康保险股份有限公司云南分公司、招商银行杭州西湖支行与浙江大学联合签署协议。",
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

try {
  const context = await browser.newContext({
    viewport: { width: 1283, height: 809 },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  await page.addInitScript((sKey) => {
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
          amountScaleCustomFactor: null,
          orgGeneral: true,
          date: true,
        },
      })
    );
  }, SETTINGS_KEY);

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.getByTestId("redact-source-textarea");
  await textarea.fill(MULTI_AMOUNT_AND_ADDR_TEXT);
  await page.waitForTimeout(450);

  // ========== 1. #79 / #81: 浮层仅渲染 1 条单行示例 + 换一个 + 自定义 ==========
  await page.getByTestId("amount-scale-badge").click();
  await page.getByTestId("amount-scale-popover").waitFor({ state: "visible" });
  const popFlowCount = await page
    .locator('[data-testid="amount-scale-whitebox"] .scale-popover-whitebox-flow')
    .count();
  assert.equal(popFlowCount, 1, `#79/#81 expected exactly 1 whitebox flow row, got ${popFlowCount}`);
  const popFlowHeight = await page
    .locator('[data-testid="amount-scale-whitebox"] .scale-popover-whitebox-flow')
    .first()
    .evaluate((el) => Math.round(el.getBoundingClientRect().height));
  assert.ok(popFlowHeight <= 26, `#79/#81 single flow row wrapped unexpectedly: ${popFlowHeight}px`);
  const popWhiteboxText = await page.getByTestId("amount-scale-whitebox").innerText();
  assert.ok(!popWhiteboxText.includes("2910.3"), `#79/#81 second sample leaked: ${popWhiteboxText}`);
  assert.ok(
    popWhiteboxText.includes("脱敏文中的金额均显示为乘以倍率后的值，还原时自动换回原值。"),
    `missing plain-language note: ${popWhiteboxText}`
  );
  await page.screenshot({ path: path.join(OUT_DIR, "01-amount-scale-popover-auto.png") });

  const badgeBefore = (await page.getByTestId("amount-scale-badge").innerText()).trim();
  await page.getByTestId("amount-scale-reroll-btn").click();
  await page.waitForTimeout(200);
  const badgeAfter = (await page.getByTestId("amount-scale-badge").innerText()).trim();
  assert.notEqual(badgeAfter, badgeBefore, "reroll should update auto scale factor");
  await page.keyboard.press("Escape");

  // ========== 2. #80: 设置页统一组件，无 ×0.xx vs ×1.5 冲突，双向同步 ==========
  await page.getByTestId("settings-btn").click();
  await page.getByTestId("settings-nav-rules").click();
  await page.waitForTimeout(200);
  const settingCard = page.getByTestId("amount-scale-setting");
  await settingCard.scrollIntoViewIfNeeded();
  const settingText = await settingCard.innerText();
  assert.ok(!settingText.includes("2910"), `#80 setting still shows dual slash amounts: ${settingText}`);
  assert.ok(!settingText.includes("设为自定义"), `#80 setting still uses old flat button: ${settingText}`);
  assert.equal(
    await page.getByTestId("settings-scale-custom-input").count(),
    0,
    "#80 auto mode must NOT simultaneously show custom ×1.5 input"
  );
  await page.screenshot({ path: path.join(OUT_DIR, "02-settings-amount-scale-auto.png") });

  await page.getByTestId("settings-scale-custom-btn").click();
  await page.getByTestId("settings-scale-custom-input").fill("1.37");
  await page.getByTestId("settings-scale-apply-btn").click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(OUT_DIR, "03-settings-amount-scale-custom.png") });

  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  assert.equal((await page.getByTestId("amount-scale-badge").innerText()).trim(), "×1.37");

  // ========== 3. #82 + #78 + 日期 + 金额: TS 侧仿真多级地址 + 基层村社保真 ==========
  const preview = (await page.locator(".preview-surface").innerText()).trim();
  const lines = preview.split("\n").map((l) => l.trim()).filter(Boolean);
  assert.equal(lines.length, 8, `expected 8 lines, got ${lines.length}:\n${preview}`);

  const [lDateAmt, lVillage, lAddr, lCoref, lFive, lFullUnit, lStandUnit, lReg78] = lines;
  assert.ok(
    !lDateAmt.includes("2026年12月25日") && !lDateAmt.includes("4850.5") && !lDateAmt.includes("2910.3") && lDateAmt.includes("万元"),
    `date/amount regression: ${lDateAmt}`
  );
  assert.ok(
    lVillage.includes("县") && lVillage.includes("镇") && lVillage.endsWith("村委会"),
    `#82 village lost hierarchy: ${lVillage}`
  );
  assert.ok(
    lAddr.includes("市") && lAddr.includes("街道") && lAddr.includes("路") && lAddr.includes("号") && lAddr.endsWith("小区"),
    `#82 addr lost hierarchy/road suffix: ${lAddr}`
  );
  assert.ok(!lAddr.includes("198") && !lAddr.includes("大洋") && !lAddr.includes("彝海"), `leaked in ${lAddr}`);

  // Co-reference across lines
  const countyPrefix = lVillage.slice(0, lVillage.indexOf("县") + 1);
  const cityPrefix = lAddr.slice(0, lAddr.indexOf("市") + 1);
  assert.ok(lCoref.includes(countyPrefix) && lCoref.includes(cityPrefix), `co-ref mismatch: ${lCoref}`);
  assert.ok(
    lFive.includes("省") && lFive.includes("自治州") && lFive.includes(countyPrefix) && lFive.includes("乡") && lFive.endsWith("村民委员会"),
    `5-level village mismatch: ${lFive}`
  );
  for (const mk of ["省", "市", "区", "路", "号", "花园", "栋", "单元", "室"]) {
    assert.ok(lFullUnit.includes(mk), `full unit addr missing ${mk}: ${lFullUnit}`);
  }
  assert.ok(lFullUnit.endsWith(lStandUnit), `unit co-ref mismatch: ${lFullUnit} vs ${lStandUnit}`);
  assert.ok(
    lReg78.includes("股份有限公司") && lReg78.includes("分公司") && lReg78.includes("支行") && lReg78.includes("大学"),
    `#78 regression: ${lReg78}`
  );
  await page.screenshot({ path: path.join(OUT_DIR, "04-synthetic-address-and-regression.png") });

  // ========== 4. 关闭「保留后缀」走强隐匿 ==========
  await page.getByTestId("keep-suffix-label").click();
  await page.waitForTimeout(350);
  const strictLines = (await page.locator(".preview-surface").innerText())
    .trim()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  assert.ok(!strictLines[1].includes("县") && !strictLines[1].includes("村委会"), `strict leak: ${strictLines[1]}`);
  assert.ok(!strictLines[2].includes("街道") && !strictLines[2].includes("小区"), `strict leak: ${strictLines[2]}`);
  await page.screenshot({ path: path.join(OUT_DIR, "05-keep-suffix-off-strict.png") });

  // Re-enable keepSuffix=ON before lossless restore
  await page.getByTestId("keep-suffix-label").click();
  await page.waitForTimeout(350);
  const previewForRestore = (await page.locator(".preview-surface").innerText()).trim();

  // ========== 5. Lossless restore round-trip ==========
  await page.getByRole("button", { name: "批量还原" }).click();
  await page.waitForTimeout(200);
  await page.locator(".pane textarea").first().fill(previewForRestore);
  await page.waitForTimeout(450);
  const restored = (await page.locator(".preview-surface").innerText()).trim();
  assert.equal(restored, MULTI_AMOUNT_AND_ADDR_TEXT, "TS synthetic round-trip restore mismatch");
  await page.screenshot({ path: path.join(OUT_DIR, "06-lossless-restore.png") });

  assert.deepEqual(errors, []);
  console.log("ALL FEEDBACK 79/80/81/82 E2E CHECKS PASSED.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
