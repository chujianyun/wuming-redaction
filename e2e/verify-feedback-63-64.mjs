// 端到端验证反馈 #63 / #64：
// 1. #63：设置页白盒示例、词库全分类 placeholder、顶部规则下拉实时预览（单位/地域/网址技术）全部虚构化且实时高亮生效，
//         不含任何真实云南地名/大理州审计局/华南电网/oa.cxz.gov.cn/08883152688。
// 2. #64：大洋市彝海街道团山路198号龙和小区 -> 〔址01〕小区（保留类型后缀）；独立龙和小区/翠湖花园/星光大厦精准脱敏；
//         永仁县永定镇电子村委会 & 龙和小区居委会 保持 〔企〕村委会/居委会；老旧小区/住宅小区/空中花园/精神家园/人才公寓/数据中心零误伤；
//         关闭「详细地址与小区」退回黄标疑似；不可逆掩码 ****小区 不泄露首字；批量还原 100% 无损闭环。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1479);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR ||
    "/Users/wuming/Library/Application Support/orca/agy-sessions/f2b5455e34e28f2db69c9354234a7a34/brain/207d11e2-61ac-491e-b55b-806e44993928/scratch/feedbacks-20261223/test-screenshots"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const BANNED_REAL_TEXTS = [
  "云南省楚雄",
  "永仁县莲池乡",
  "大理州审计局",
  "华南电网",
  "中共云南省委",
  "云南省人民政府",
  "攀枝花市",
  "禄丰市",
  "栋川镇",
  "彝海街道",
  "oa.cxz.gov.cn",
  "08883152688",
  "0878-3012345",
  "景哈哈尼族乡",
  "春城路",
  "楚办字",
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

try {
  const context = await browser.newContext({
    viewport: { width: 1320, height: 840 },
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
            dictRaw: "",
            whitelist: [],
            updatedAt: ts,
          },
        })
      );
    },
    [SETTINGS_KEY, PROFILES_KEY, now]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });

  // ---------- 1. ID 63：设置页白盒示例核查 ----------
  await page.getByTestId("settings-btn").click();
  await page.getByTestId("settings-nav-rules").click();
  await page.waitForTimeout(200);
  const settingsContent = await page.locator(".settings-content").innerText();
  for (const banned of BANNED_REAL_TEXTS) {
    assert.ok(!settingsContent.includes(banned), `settings leaked real sample "${banned}"`);
  }
  assert.ok(settingsContent.includes("清澜省明湖市青松县晨曦镇"), "missing fictional 4-level region sample");
  assert.ok(settingsContent.includes("中共明湖市委宣传部、明湖市人民政府"), "missing fictional public org sample");
  assert.ok(settingsContent.includes("星河健康保险股份有限公司东岚分公司"), "missing fictional company sample");
  assert.ok(settingsContent.includes("龙和小区"), "missing fictional address sample");

  await page.getByTestId("region-merge-adjacent-setting").scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(OUT_DIR, "01-id63-settings-fictional-samples.png") });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  console.log("PASS #63 settings whitebox fictional samples");

  // ---------- 2. ID 63：词库全分类 placeholder 核查 ----------
  await page.locator('[data-testid="dict-tab-btn"]').click();
  await page.waitForTimeout(200);
  await page.getByTestId("dict-batch-paste-toggle-btn").click();
  await page.waitForTimeout(150);
  const batchSelect = page.getByTestId("dict-batch-paste-cat-select");
  const batchTa = page.getByTestId("dict-batch-paste-textarea");

  const expectedSamples = {
    企: "明湖市审计局",
    区: "青松县晨曦镇",
    址: "明湖路 120 号翠竹花园",
    号: "010-55501234",
    文: "明政发〔2026〕12号",
    证: "11010119900101001X",
    车: "京A·00001",
  };
  for (const [code, mustContain] of Object.entries(expectedSamples)) {
    await batchSelect.selectOption(code);
    const ph = (await batchTa.getAttribute("placeholder")) || "";
    assert.ok(ph.includes(mustContain), `dict cat ${code} placeholder missing "${mustContain}": ${ph}`);
    for (const banned of BANNED_REAL_TEXTS) {
      assert.ok(!ph.includes(banned), `dict cat ${code} leaked "${banned}": ${ph}`);
    }
  }
  await batchSelect.selectOption("企");
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(OUT_DIR, "02-id63-dict-fictional-placeholders.png") });
  console.log("PASS #63 dict category placeholders");

  // ---------- 3. ID 63 & 64：顶部规则下拉实时预览（单位 / 地域 3/3 / 网址技术） ----------
  await page.getByRole("button", { name: /批量脱敏/ }).click();
  await page.waitForTimeout(200);

  // 3a. 单位下拉预览
  await page.locator('[data-testid="rule-group-org"] .rule-group-trigger').click();
  const orgPreview = await page.getByTestId("org-menu-preview").innerText();
  assert.ok(orgPreview.includes("〔企01〕") && orgPreview.includes("〔企02〕"), `org live preview failed: ${orgPreview}`);
  for (const banned of BANNED_REAL_TEXTS) assert.ok(!orgPreview.includes(banned), orgPreview);

  // 3b. 网址技术下拉预览
  await page.locator('[data-testid="rule-group-tech"] .rule-group-trigger').click();
  const techPreview = await page.getByTestId("tech-menu-preview").innerText();
  assert.ok(techPreview.includes("〔链01〕") && techPreview.includes("〔域01〕"), `tech live preview failed: ${techPreview}`);
  assert.ok(!techPreview.includes("cxz.gov.cn"), techPreview);

  // 3c. 地域 3/3 下拉预览并截图
  const regionGroup = page.locator('[data-testid="rule-group-region"]');
  assert.ok((await regionGroup.innerText()).includes("3/3"), `expected region 3/3, got: ${await regionGroup.innerText()}`);
  await regionGroup.locator(".rule-group-trigger").click();
  const regionPreview = await page.getByTestId("region-menu-preview").innerText();
  assert.ok(
    regionPreview.includes("〔区01〕") &&
      regionPreview.includes("〔区04〕") &&
      regionPreview.includes("〔址01〕"),
    `region live preview missing tokens: ${regionPreview}`
  );
  for (const banned of BANNED_REAL_TEXTS) assert.ok(!regionPreview.includes(banned), regionPreview);
  await page.screenshot({ path: path.join(OUT_DIR, "03-id63-64-region-dropdown-3of3.png") });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  console.log("PASS #63 & #64 rule dropdown live previews");

  // ---------- 4. ID 64：批量脱敏对比预览（开启「保留类型后缀」） ----------
  await page.getByRole("button", { name: "+ 空白" }).click();
  const sourceTextarea = page.getByTestId("redact-source-textarea");
  await sourceTextarea.waitFor({ state: "visible" });

  const sample64 = [
    "永仁县永定镇电子村委会",
    "大洋市彝海街道团山路198号龙和小区",
    "居住在龙和小区，步行可达翠湖花园和星光大厦，龙和小区居委会协助登记。",
    "交付至杭州市西湖区文三路388号翠湖花园3栋2单元501室。",
    "推进老旧小区改造，完善住宅小区、周边小区与本小区物业；打造空中花园、精神家园、人才公寓与数据中心。",
  ].join("\n");
  await sourceTextarea.fill(sample64);
  await page.waitForTimeout(300);

  // 确认「保留类型后缀」处于开启状态（v0.3.57 起默认开启）
  const keepToggle = page.getByTestId("keep-suffix-toggle");
  if (!(await keepToggle.isChecked())) {
    await keepToggle.click();
    await page.waitForTimeout(300);
  }

  const previewText = await page.locator(".preview-surface").innerText();
  const lines = previewText.split("\n").map((l) => l.trim());
  assert.equal(lines[0], "〔企01〕村委会", `line 0 mismatch: ${lines[0]}`);
  assert.equal(lines[1], "〔址01〕小区", `line 1 mismatch: ${lines[1]}`);
  assert.equal(
    lines[2],
    "居住在〔址02〕小区，步行可达〔址03〕花园和〔址04〕大厦，〔企02〕居委会协助登记。",
    `line 2 mismatch: ${lines[2]}`
  );
  assert.equal(lines[3], "交付至〔址05〕。", `line 3 mismatch: ${lines[3]}`);
  assert.equal(
    lines[4],
    "推进老旧小区改造，完善住宅小区、周边小区与本小区物业；打造空中花园、精神家园、人才公寓与数据中心。",
    `line 4 generic FP detected: ${lines[4]}`
  );
  assert.equal(
    await page.locator(".preview-surface .suspect").count(),
    0,
    "expected 0 yellow suspects when regionAddress is ON"
  );
  await page.screenshot({ path: path.join(OUT_DIR, "04-id64-redact-preview-with-suffix.png") });
  console.log("PASS #64 compound address + standalone compounds + anti-FP with kept suffix");

  // ---------- 5. ID 64：不可逆掩码验证 ****小区 不泄露首字 ----------
  await page.getByTestId("mode-btn-mask").click();
  await page.waitForTimeout(250);
  const maskText = await page.locator(".preview-surface").innerText();
  const maskLines = maskText.split("\n").map((l) => l.trim());
  assert.equal(maskLines[1], "****小区", `mask mode leaked prefix: ${maskLines[1]}`);
  assert.ok(
    maskLines[2].includes("居住在****小区，步行可达****花园和****大厦"),
    `mask mode standalone compounds failed: ${maskLines[2]}`
  );
  await page.screenshot({ path: path.join(OUT_DIR, "05-id64-mask-mode-safe.png") });
  await page.getByTestId("mode-btn-placeholder").click();
  await page.waitForTimeout(250);
  console.log("PASS #64 mask mode hides address prefix and keeps semantic suffix");

  // ---------- 6. ID 64：关闭「详细地址与小区」开关退回黄标疑似 ----------
  await regionGroup.locator(".rule-group-trigger").click();
  await page.locator('[data-testid="rule-regionAddress"] input').uncheck();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  assert.ok((await regionGroup.innerText()).includes("2/3"), "region group should show 2/3");
  const fallbackSuspects = await page.locator(".preview-surface .suspect").allInnerTexts();
  assert.ok(
    fallbackSuspects.includes("团山路198号龙和小区"),
    `expected road+compound fallback suspect, got: ${JSON.stringify(fallbackSuspects)}`
  );
  await page.screenshot({ path: path.join(OUT_DIR, "06-id64-address-off-suspect-fallback.png") });

  // 恢复开启「详细地址与小区」
  await regionGroup.locator(".rule-group-trigger").click();
  await page.locator('[data-testid="rule-regionAddress"] input').check();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  console.log("PASS #64 disabling regionAddress falls back to yellow suspect hints");

  // ---------- 7. ID 64：批量还原 100% 无损闭环（精确 + 省略后缀 + Markdown 包裹） ----------
  await page.getByRole("button", { name: /批量还原/ }).click();
  await page.waitForTimeout(200);
  const restoreAddBtn = page.getByTestId("restore-add-blank-btn");
  if ((await restoreAddBtn.count()) > 0) await restoreAddBtn.click();
  const aiArea = page.getByTestId("restore-ai-textarea");
  await aiArea.waitFor({ state: "visible" });
  await aiArea.fill(
    "核查报告：〔址01〕小区已完成登记，另核实〔址02〕与**〔址03〕**花园，由〔企01〕村委会配合。"
  );
  await page.waitForTimeout(300);
  const fuzzyBtn = page.getByTestId("restore-fuzzy-summary-confirm-btn");
  await fuzzyBtn.waitFor({ state: "visible" });
  await fuzzyBtn.click();
  await page.waitForTimeout(250);
  const restoredText = await page.locator(".restore-surface, .preview-surface").last().innerText();
  assert.ok(
    restoredText.includes("大洋市彝海街道团山路198号龙和小区"),
    `missing full restored address: ${restoredText}`
  );
  assert.ok(restoredText.includes("另核实龙和小区与翠湖花园"), `missing fuzzy restored compounds: ${restoredText}`);
  assert.ok(restoredText.includes("永仁县永定镇电子村委会"), `missing restored village org: ${restoredText}`);
  await page.screenshot({ path: path.join(OUT_DIR, "07-id64-lossless-restore.png") });
  console.log("PASS #64 lossless restoration across exact, dropped-suffix, and markdown layers");

  assert.deepEqual(errors, [], `console/page errors: ${errors.join("; ")}`);
  console.log("ALL FEEDBACK #63-#64 E2E CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
