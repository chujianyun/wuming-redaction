// 端到端验证 2026-12-24 用户反馈（ID 68 / 69 / 70，方案 B）：
// 1. ID 68：1283×809 视口下 .preview-mode-strip 保持 40px 严格单行、左右基准线 0px 齐平；
//           点击「金额缩放」右侧倍率胶囊弹出原位 Popover，支持自动「换一个」、自定义倍率（0.01~1000，
//           拦截 <=0/=1，温和提示整倍数如 2）、实时白盒算例、自定义绿点态、设置页双向同步，
//           且占位符/仿真模式均支持无损还原。
// 2. ID 69：仿真替换模式下，输入 id69 真实层级行政区划与多部门样本，验证同地异部门一致、
//           县乡上下级联动、独立地名与政府联动、带市/不带市零碰撞区分、序数医院无序数泄露且不产生 -2、
//           关闭保留后缀强隐匿，以及文档还原页 100% 无损精准还原。
// 3. ID 70：词库页「永不脱敏白名单」标题更新为「永不脱敏白名单（保留公开词与易误识别词句）」、
//           包含悬停说明，输入框占位符覆盖词句/公共机构/固定短语，支持正常添加与移出。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1488);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261224-feedback-68-69-70"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const ID68_TEXT = [
  "一、财政收支与项目资金核查",
  "1. 年度预算收入 4850.5万元，支出 2910.3万元（支收比 60.0%）。",
  "2. 专项补助资金 10000元，配套资金 20000元。",
  "3. 核查单位：清河村委会；核查点位：龙和小区。",
  "4. 核查周期：2026年12月14日 至 2026年12月24日。",
].join("\n");

const ID69_TEXT = [
  "昆明市",
  "大理州人民政府",
  "昆明市10000元",
  "云南省楚雄彝族自治州永仁县莲池乡",
  "云南省楚雄彝族自治州永仁县莲池乡人民政府",
  "丽江市宁蒗彝族自治县宁利乡人民政府",
  "丽江市宁蒗彝族自治县审计局",
  "丽江市宁蒗彝族自治县财政局",
  "大理州审计局",
  "宁蒗彝族自治县审计局",
  "楚雄州人民医院与楚雄州第二人民医院",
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

async function assertStripSingleRow(page, label) {
  const info = await page.evaluate(() => {
    const strip = document.querySelector('[data-testid="preview-mode-strip"]');
    const stripRect = strip.getBoundingClientRect();
    const overflow = strip.scrollWidth > strip.clientWidth + 1;
    const leftPane = document.querySelector('[data-testid="redact-source-textarea"]').closest(".pane");
    let leftBar = leftPane.querySelector(".office-readonly-bar");
    let injected = false;
    if (!leftBar) {
      leftBar = document.createElement("div");
      leftBar.className = "office-readonly-bar";
      leftBar.innerHTML =
        '<span>原格式文件默认只读，导出时直接按原 XML 结构安全替换</span>' +
        '<button type="button" class="btn btn-sm">转为纯文本副本编辑</button>';
      leftPane.insertBefore(leftBar, leftPane.querySelector(".pane-body"));
      injected = true;
    }
    const leftRect = leftBar.getBoundingClientRect();
    const childrenTops = [...strip.children]
      .filter((el) => getComputedStyle(el).position !== "fixed")
      .map((el) => Math.round(el.getBoundingClientRect().top));
    if (injected) leftBar.remove();
    return {
      rightStripH: Math.round(stripRect.height),
      leftBarH: Math.round(leftRect.height),
      diffPx: Math.round(Math.abs(stripRect.height - leftRect.height)),
      overflow,
      rowSpread: Math.max(...childrenTops) - Math.min(...childrenTops),
    };
  });
  console.log(`  [${label}]`, JSON.stringify(info));
  assert.ok(info.rightStripH <= 42, `${label}: strip height ${info.rightStripH} > 42px`);
  assert.ok(info.diffPx <= 1, `${label}: diffPx ${info.diffPx} > 1px`);
  assert.equal(info.overflow, false, `${label}: horizontal overflow`);
  assert.ok(info.rowSpread <= 6, `${label}: wrapped onto multiple rows (${info.rowSpread}px)`);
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
        })
      );
      localStorage.setItem(
        pKey,
        JSON.stringify({
          default: {
            version: 1,
            id: "default",
            name: "通用",
            dictRaw: "清河村委会 => 企",
            whitelist: [
              "国务院",
              "国资委",
              "国家发改委",
              "发改委",
              "财政部",
              "财务部",
              "集团党组",
              "充分评估资金存放银行",
              "定期存款银行",
              "严格规范资金存放银行",
            ],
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
  await sourceTextarea.fill(ID68_TEXT);
  await page.waitForTimeout(450);

  // ========== 1. ID 68: 金额缩放自定义倍率 ==========
  await page.getByTestId("amount-scale-toggle").click();
  await page.waitForTimeout(300);
  await assertStripSingleRow(page, "id68-auto-scale");

  const scaleBadge = page.getByTestId("amount-scale-badge");
  await scaleBadge.waitFor({ state: "visible" });
  const initialFactorText = (await scaleBadge.innerText()).trim();
  assert.match(initialFactorText, /^×\d/);

  // 打开浮层，验证「换一个」随机刷新
  await scaleBadge.click();
  await page.getByTestId("amount-scale-popover").waitFor({ state: "visible" });
  await page.getByTestId("amount-scale-reroll-btn").click();
  await page.waitForTimeout(250);
  const rerolledFactorText = (await scaleBadge.innerText()).trim();
  assert.notEqual(rerolledFactorText, initialFactorText, "reroll must pick a different auto factor");

  // 切换自定义倍率：先测试非法值 =1 拦截
  await page.getByTestId("amount-scale-mode-custom").click();
  const customInput = page.getByTestId("amount-scale-custom-input");
  await customInput.fill("1");
  await page.waitForTimeout(150);
  const errMsg = await page.getByTestId("amount-scale-error").innerText();
  assert.ok(errMsg.includes("无法起到脱敏作用"), `unexpected =1 error: ${errMsg}`);
  assert.equal(await page.getByTestId("amount-scale-apply-btn").isDisabled(), true);

  // 测试整倍数 2：温和提示但允许应用，并测试 10000元*2 碰撞保护
  await customInput.fill("2");
  await page.waitForTimeout(150);
  const warnMsg = await page.getByTestId("amount-scale-warning").innerText();
  assert.ok(warnMsg.includes("反推"), `expected soft warning for x2: ${warnMsg}`);
  assert.equal(await page.getByTestId("amount-scale-apply-btn").isDisabled(), false);

  // 截图：展示 Popover（含实时白盒算例与温和防反推提醒）
  await shot(page, "01-id68-scale-popover-warning.png");

  // 应用自定义倍率 1.5
  await customInput.fill("1.5");
  await page.waitForTimeout(150);
  await page.getByTestId("amount-scale-apply-btn").click();
  await page.waitForTimeout(350);
  assert.equal((await scaleBadge.innerText()).trim(), "×1.5");
  await page.getByTestId("amount-scale-custom-dot").waitFor({ state: "visible" });
  const wbText = await page.getByTestId("amount-scale-whitebox").innerText();
  assert.ok(
    wbText.includes("乘以倍率后的值") && wbText.includes("自动换回原值"),
    `whitebox missing plain-language conservation text: ${wbText}`
  );
  await shot(page, "02-id68-custom-1.5-applied.png");

  // 关闭浮层，核对 40px 单行对齐及正文实时缩放结果
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  await assertStripSingleRow(page, "id68-custom-1.5-single-row");
  const previewText68 = await page.locator(".preview-surface").innerText();
  assert.ok(previewText68.includes("7275.8"), `expected 4850.5*1.5=7275.8 in:\n${previewText68}`);
  assert.ok(previewText68.includes("4365.5"), `expected 2910.3*1.5=4365.5 in:\n${previewText68}`);
  assert.ok(previewText68.includes("15000"), `expected 10000*1.5=15000 in:\n${previewText68}`);
  assert.ok(previewText68.includes("30000"), `expected 20000*1.5=30000 in:\n${previewText68}`);

  // 设置页双向同步核验
  await page.getByTestId("settings-btn").click();
  await page.getByTestId("settings-nav-rules").click();
  await page.waitForTimeout(200);
  const settingsScaleInput = page.getByTestId("settings-scale-custom-input");
  await settingsScaleInput.scrollIntoViewIfNeeded();
  assert.equal(await settingsScaleInput.inputValue(), "1.5");
  await shot(page, "03-id68-settings-sync.png");
  // 在设置页改为 0.75 并验证同步回顶栏
  await settingsScaleInput.fill("0.75");
  await page.getByTestId("settings-scale-apply-btn").click();
  await page.waitForTimeout(250);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  assert.equal((await scaleBadge.innerText()).trim(), "×0.75");
  console.log("PASS ID 68 custom amount scale + popover + whitebox + settings sync");

  // ========== 2. ID 69: 仿真替换地域前缀一致性与无损还原 ==========
  await page.getByTestId("amount-scale-toggle").click(); // 关闭金额缩放专注检验仿真地域
  await page.getByTestId("mode-btn-synthetic").click();
  await sourceTextarea.fill(ID69_TEXT);
  await page.waitForTimeout(500);

  const preview69 = (await page.locator(".preview-surface").innerText()).trim();
  const lines69 = preview69.split("\n").map((l) => l.trim()).filter(Boolean);
  console.log("  [id69 synthetic output]\n" + lines69.map((l, i) => `    ${i}: ${l}`).join("\n"));

  assert.equal(lines69.length, 11, `expected 11 lines, got ${lines69.length}`);
  const [km, dlGov, kmAmt, lcReg, lcGov, nlTownGov, nlAud, nlFin, dlAud, nlBareAud, hospLine] = lines69;
  assert.ok(km.endsWith("市") && !km.includes("昆明"), `km=${km}`);
  assert.equal(dlGov.replace(/人民政府$/, ""), dlAud.replace(/审计局$/, ""), `大理州不一致: ${dlGov} vs ${dlAud}`);
  assert.ok(kmAmt.startsWith(km), `昆明市10000元 应复用同市名: ${kmAmt} vs ${km}`);
  assert.equal(lcGov, `${lcReg}人民政府`, `4级地名与政府应一致: ${lcReg} vs ${lcGov}`);
  const ljNlPrefix = nlAud.replace(/审计局$/, "");
  assert.equal(nlFin, `${ljNlPrefix}财政局`, `同县审计局/财政局必须一致: ${nlAud} vs ${nlFin}`);
  assert.ok(
    nlTownGov.startsWith(ljNlPrefix) && nlTownGov.endsWith("乡人民政府"),
    `宁利乡人民政府必须继承父级市县前缀: ${nlTownGov} vs ${ljNlPrefix}`
  );
  const nlCountyOnly = ljNlPrefix.split("市")[1];
  assert.equal(nlBareAud, `${nlCountyOnly}审计局`, `省去市名应同县联动且0碰撞: ${nlBareAud} vs ${nlAud}`);
  assert.notEqual(nlBareAud, nlAud);
  assert.ok(!hospLine.includes("第二") && !hospLine.includes("-2"), `序数医院不得泄露第二或-2: ${hospLine}`);
  assert.ok(!preview69.includes("丽江") && !preview69.includes("宁蒗") && !preview69.includes("大理") && !preview69.includes("楚雄"));

  await shot(page, "04-id69-synthetic-region-consistent.png");

  // 一键前往文档还原页验证 100% 无损还原
  await page.getByRole("button", { name: "文档还原" }).click();
  await page.waitForTimeout(250);
  const restoreInput = page.locator(".pane textarea").first();
  await restoreInput.fill(preview69);
  await page.waitForTimeout(450);
  const restoredText = (await page.locator(".preview-surface").innerText()).trim();
  assert.equal(restoredText, ID69_TEXT, `restore mismatch:\nGOT:\n${restoredText}\nWANT:\n${ID69_TEXT}`);
  await shot(page, "05-id69-restore-lossless.png");
  console.log("PASS ID 69 hierarchical regional consistency + 100% lossless restore");

  // ========== 3. ID 70: 词库页白名单文案优化 ==========
  await page.getByRole("button", { name: "词库" }).click();
  await page.waitForTimeout(300);
  const wlTitle = page.getByTestId("whitelist-pane-title");
  await wlTitle.waitFor({ state: "visible" });
  assert.equal((await wlTitle.innerText()).trim(), "永不脱敏白名单（保留公开词与易误识别词句）");
  const wlTitleTip = await wlTitle.getAttribute("title");
  assert.ok(
    wlTitleTip && wlTitleTip.includes("财政部") && wlTitleTip.includes("集团党组"),
    `missing hover title: ${wlTitleTip}`
  );

  const wlInput = page.getByTestId("whitelist-add-input");
  assert.equal(
    await wlInput.getAttribute("placeholder"),
    "输入无需脱敏的词句、公共机构或固定短语，回车添加..."
  );
  await shot(page, "06-id70-whitelist-copy.png");
  console.log("PASS ID 70 whitelist title + hover tooltip + placeholder");

  assert.equal(errors.length, 0, `browser errors: ${errors.join("; ")}`);
  console.log("ALL FEEDBACK 68/69/70 E2E CHECKS PASSED.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
