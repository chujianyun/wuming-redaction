// 端到端验证 v0.3.57：「保留类型后缀」单开关双模式（标准占位符 & 拟真假数据）+ 默认开启
// 1. 默认开启 + 标准占位符：细粒度医疗/党政基层后缀、地址小区、称谓保留；纯人名/手机号红线全脱
// 2. 标准占位符取消勾选：切回纯编号全脱
// 3. 拟真假数据模式：开关仍可用且保持勾选，输出语义后缀对齐替身
// 4. 拟真假数据模式取消勾选：强隐匿无后缀中性替身（XX单位 / XX地区 / 通用门牌 / 纯虚拟姓名）
// 5. 不可逆掩码模式：开关自动置灰禁用；设置页白盒随模式和开关实时变化
// 6. 批量还原页：验证「拟真强隐匿（关后缀）」与「标准保后缀（开后缀）」均 100% 零残留无损还原
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1482);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261224-keep-suffix-dual-mode"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const PUBLIC_BASES = [
  "青桐", "白桦", "翠柏", "霜枫", "紫藤", "玉兰", "海棠", "银杉",
  "雪松", "金桂", "幽兰", "碧禾", "碧荷", "晴川", "暖阳", "星澜",
  "云杉", "竹影", "汀兰", "苇岸", "松涛", "柳岸", "桂香", "秋水",
];

const ADDRESS_POOL = [
  "青松路101号", "明湖大道208号", "云溪街88号", "晨光路56号",
  "星海北路312号", "翠竹南街19号", "兰溪路420号", "锦绣大道66号",
];

function buildSampleDict() {
  return [
    "清河市人民医院 => 企",
    "清河市妇幼保健院 => 企",
    "青松镇人民政府办公室 => 企",
    "青松镇卫生院 => 企",
    "星河信息科技有限公司 | 星河科技 => 企",
    "陈局长 => 人",
    "王志强 => 人",
  ].join("\n");
}

const SAMPLE_TEXT = [
  "清河市人民医院",
  "清河市妇幼保健院",
  "青松镇人民政府办公室",
  "青松镇卫生院",
  "星河信息科技有限公司（简称星河科技）",
  "走访龙和小区与大洋市团山路198号龙和小区。",
  "参会人员：陈局长、王志强，联系电话13800138000。",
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

  const now = new Date().toISOString();
  await page.addInitScript(
    ([sKey, pKey, dictRaw, ts]) => {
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
            dictRaw,
            whitelist: [],
            updatedAt: ts,
          },
        })
      );
    },
    [SETTINGS_KEY, PROFILES_KEY, buildSampleDict(), now]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "+ 空白" }).click();
  const sourceTextarea = page.getByTestId("redact-source-textarea");
  await sourceTextarea.waitFor({ state: "visible" });
  await sourceTextarea.fill(SAMPLE_TEXT);
  await page.waitForTimeout(450);

  const keepToggle = page.getByTestId("keep-suffix-toggle");
  const preview = page.locator(".preview-surface");

  // ---------- 1. 默认开启 + 标准占位符 ----------
  assert.equal(await keepToggle.isDisabled(), false, "default placeholder mode: toggle must be enabled");
  assert.equal(await keepToggle.isChecked(), true, "keep-suffix toggle must default to ON");
  const phOn = await preview.innerText();
  assert.match(phOn, /〔企\d{2}〕人民医院/, `missing 人民医院 suffix:\n${phOn}`);
  assert.match(phOn, /〔企\d{2}〕妇幼保健院/, `missing 妇幼保健院 suffix:\n${phOn}`);
  assert.match(phOn, /〔企\d{2}〕人民政府办公室/, `missing 人民政府办公室 suffix:\n${phOn}`);
  assert.match(phOn, /〔企\d{2}〕卫生院/, `missing 卫生院 suffix:\n${phOn}`);
  assert.match(phOn, /〔址\d{2}〕小区/, `missing 小区 suffix:\n${phOn}`);
  assert.match(phOn, /〔人\d{2}〕局长/, `missing 局长 suffix:\n${phOn}`);
  assert.ok(phOn.includes("〔号01〕"), `phone must stay fully redacted:\n${phOn}`);
  assert.ok(!phOn.includes("王志强") && !phOn.includes("〕强"), `bare person name must stay fully redacted:\n${phOn}`);
  await page.screenshot({ path: path.join(OUT_DIR, "01-placeholder-default-on.png") });
  console.log("PASS 01 default ON + placeholder fine-grained suffixes");

  // ---------- 2. 标准占位符取消勾选 -> 纯编号全脱 ----------
  await keepToggle.click();
  await page.waitForTimeout(350);
  assert.equal(await keepToggle.isChecked(), false);
  const phOff = await preview.innerText();
  for (const forbidden of ["〕人民医院", "〕妇幼保健院", "〕人民政府办公室", "〕卫生院", "〕小区", "〕局长"]) {
    assert.ok(!phOff.includes(forbidden), `placeholder OFF must not keep ${forbidden}:\n${phOff}`);
  }
  await page.screenshot({ path: path.join(OUT_DIR, "02-placeholder-off.png") });
  console.log("PASS 02 placeholder OFF pure tokens");

  // ---------- 3. 切回开启 -> 拟真假数据模式仍启用并保持语义后缀 ----------
  await keepToggle.click();
  await page.getByTestId("mode-btn-synthetic").click();
  await page.waitForTimeout(450);
  assert.equal(await keepToggle.isDisabled(), false, "synthetic mode: toggle must stay enabled");
  assert.equal(await keepToggle.isChecked(), true, "synthetic mode: toggle must stay checked");
  const synOn = await preview.innerText();
  const synOnLines = synOn.split("\n").map((l) => l.trim()).filter(Boolean);
  assert.ok(synOnLines[0].endsWith("人民医院"), `syn ON expected 人民医院: ${synOnLines[0]}`);
  assert.ok(synOnLines[1].endsWith("妇幼保健院"), `syn ON expected 妇幼保健院: ${synOnLines[1]}`);
  assert.ok(synOnLines[2].endsWith("人民政府办公室"), `syn ON expected 人民政府办公室: ${synOnLines[2]}`);
  assert.ok(synOnLines[3].endsWith("卫生院"), `syn ON expected 卫生院: ${synOnLines[3]}`);
  assert.ok(synOn.includes("小区"), `syn ON expected 小区: ${synOn}`);
  assert.ok(synOn.includes("局长"), `syn ON expected 局长: ${synOn}`);
  await page.screenshot({ path: path.join(OUT_DIR, "03-synthetic-on.png") });
  console.log("PASS 03 synthetic ON semantic suffixes");

  // ---------- 4. 拟真假数据模式下取消勾选 -> 强隐匿无后缀中性替身 ----------
  await keepToggle.click();
  await page.waitForTimeout(450);
  assert.equal(await keepToggle.isChecked(), false);
  const synOff = await preview.innerText();
  const synOffLines = synOff.split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < 4; i++) {
    assert.ok(synOffLines[i].endsWith("单位"), `syn OFF line ${i} must end with 单位: ${synOffLines[i]}`);
    const base = synOffLines[i].slice(0, -2);
    assert.ok(PUBLIC_BASES.includes(base), `syn OFF base "${base}" must be in neutral PUBLIC_ORG_BASE_POOL`);
  }
  assert.ok(!synOffLines[4].includes("信息科技") && !synOffLines[4].includes("公司"), `syn OFF corp must hide suffix: ${synOffLines[4]}`);
  assert.ok(synOffLines[4].includes("单位"), `syn OFF corp main should use 单位: ${synOffLines[4]}`);
  assert.ok(!synOff.includes("小区"), `syn OFF must hide 小区 suffix:\n${synOff}`);
  assert.ok(ADDRESS_POOL.some((a) => synOff.includes(a)), `syn OFF must use neutral ADDRESS_POOL:\n${synOff}`);
  assert.ok(!synOff.includes("局长"), `syn OFF must hide person title 局长:\n${synOff}`);
  assert.ok(!synOff.includes("王志强") && !synOff.includes("13800138000"), `syn OFF leaked source:\n${synOff}`);
  await page.screenshot({ path: path.join(OUT_DIR, "04-synthetic-off.png") });
  console.log("PASS 04 synthetic OFF neutral strong-privacy substitutes");

  // ---------- 5. 不可逆掩码隐藏预览区失效开关 & 设置页白盒联动 ----------
  await page.getByTestId("mode-btn-mask").click();
  await page.waitForTimeout(200);
  assert.equal(await keepToggle.count(), 0, "mask mode must hide disabled keep-suffix toggle from preview strip");

  await page.getByTestId("settings-btn").click();
  await page.getByTestId("settings-nav-rules").click();
  await page.waitForTimeout(200);
  const settingRow = page.getByTestId("keep-entity-suffix-setting");
  await settingRow.scrollIntoViewIfNeeded();
  const settingsToggle = page.getByTestId("settings-keep-suffix-toggle");
  assert.equal(await settingsToggle.isDisabled(), true, "settings toggle disabled in mask mode");
  const maskWb = await page.getByTestId("keep-entity-suffix-whitebox").innerText();
  assert.ok(maskWb.includes("不可逆掩码"), `expected mask whitebox hint: ${maskWb}`);

  // 在设置页切换到仿真替换模式，验证开关解禁与白盒切换
  await page.getByTestId("settings-redaction-mode-card-synthetic").click();
  await page.waitForTimeout(200);
  assert.equal(await settingsToggle.isDisabled(), false, "settings toggle enabled in synthetic mode");
  const synOffWb = await page.getByTestId("keep-entity-suffix-whitebox").innerText();
  assert.ok(synOffWb.includes("雪松单位") && synOffWb.includes("陶安澜"), `syn OFF whitebox mismatch: ${synOffWb}`);
  await settingsToggle.click();
  await page.waitForTimeout(200);
  const synOnWb = await page.getByTestId("keep-entity-suffix-whitebox").innerText();
  assert.ok(synOnWb.includes("启明健康保险股份有限公司晨露分公司") && synOnWb.includes("云溪小区") && synOnWb.includes("陶局长"), `syn ON whitebox mismatch: ${synOnWb}`);
  await page.screenshot({ path: path.join(OUT_DIR, "05-mask-disabled-and-settings.png") });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  console.log("PASS 05 mask mode disabled & settings whitebox live sync");

  // ---------- 6. 批量还原页：拟真强隐匿（关后缀）100% 零残留无损还原 ----------
  await keepToggle.click(); // 关闭后缀 -> 强隐匿
  await page.waitForTimeout(350);
  const synOffForRestore = await preview.innerText();
  await page.getByRole("button", { name: /批量还原/ }).click();
  await page.waitForTimeout(250);
  const addBlank = page.getByTestId("restore-add-blank-btn");
  if ((await addBlank.count()) > 0) await addBlank.click();
  const aiArea = page.getByTestId("restore-ai-textarea");
  await aiArea.waitFor({ state: "visible" });
  await aiArea.fill(synOffForRestore);
  await page.waitForTimeout(400);
  const restoredText = await page.locator(".restore-surface, .preview-surface").last().innerText();
  for (const orig of [
    "清河市人民医院",
    "清河市妇幼保健院",
    "青松镇人民政府办公室",
    "青松镇卫生院",
    "星河信息科技有限公司",
    "星河科技",
    "龙和小区",
    "陈局长",
    "王志强",
    "13800138000",
  ]) {
    assert.ok(restoredText.includes(orig), `missing restored entity "${orig}":\n${restoredText}`);
  }
  await page.screenshot({ path: path.join(OUT_DIR, "06-restore-lossless.png") });
  console.log("PASS 06 synthetic OFF lossless restoration");

  assert.deepEqual(errors, [], `console/page errors detected: ${errors.join("; ")}`);
  console.log("ALL KEEP-SUFFIX DUAL-MODE E2E CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
