// 端到端验证反馈 #60 / #61 / #62（v0.3.53）：
// 1. #60：永定镇人民政府办公室、维的乡财政所、永定镇卫生院、大把关村委会、大把关村民委员会 整词升格 〔企〕；
//         彝海街道小河口社区 合并为 〔区〕；湾碧傣族傈僳族乡 识别；反例不误报。
// 2. #61-A：楚雄州人民医院、第二人民医院、中医医院、妇幼保健院、大姚县人民医院、精神病医院、中（彝）医医院东院区 整词 〔企〕；
//           楚雄小白兔口腔诊所 黄标疑似提示；附近口腔诊所、去医院药房拿药 不误报。
// 3. #61-B：反馈弹窗含「切勿粘贴真实人名、单位或涉密原文」温和提示语，且无自动收集上传开关。
// 4. #62：保留类型后缀默认关闭（全脱）；勾选开启后生成 〔企01〕公司 / 〔年01〕年 / 〔文01〕号 / 〔企02〕卫生院 等；
//         拟真与掩码模式自动置灰禁用；文档还原页验证精确、改写容错与省略后缀兜底三层无损还原；设置页白盒对照生效。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1477);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261223-feedback-60-to-62"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

function buildSampleDict() {
  return [
    "华东能源集团有限公司 | 华东能源 => 企",
    "海湾二期风电项目 | 海湾二期 => 项",
    "张明远 => 人",
    "王志强 => 人",
  ].join("\n");
}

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

  // 确保有可编辑文档（点 + 空白）
  await page.getByRole("button", { name: "+ 空白" }).click();
  const sourceTextarea = page.getByTestId("redact-source-textarea");
  await sourceTextarea.waitFor({ state: "visible" });

  // ---------- 1. 反馈 #60：乡镇站所、命名社区、村/居委会、多民族乡与防误杀 ----------
  // v0.3.57 起「保留类型后缀」默认开启；验证纯编号整词识别时先临时关闭
  const keepToggle = page.getByTestId("keep-suffix-toggle");
  assert.equal(await keepToggle.isChecked(), true, "keep-suffix toggle must default to ON");
  await keepToggle.click();
  await page.waitForTimeout(200);
  const sample60 = [
    "永定镇人民政府办公室",
    "维的乡财政所",
    "永定镇卫生院",
    "大把关村委会",
    "大把关村民委员会",
    "彝海街道小河口社区",
    "湾碧傣族傈僳族乡党群服务中心",
    "前往大把关村委会调研，走访小河口社区群众。",
    "反例：开源社区、城市社区、农村社区、智慧社区、本村委会、标准化村卫生室、中关村、度假村、乡镇卫生院、基层财政所。",
  ].join("\n");
  await sourceTextarea.fill(sample60);
  await page.waitForTimeout(350);

  const previewText60 = await page.locator(".preview-surface").innerText();
  const lines60 = previewText60.split("\n").map((l) => l.trim());
  assert.match(lines60[0], /^〔企\d{2}〕$/, `expected whole Org for 永定镇人民政府办公室, got: ${lines60[0]}`);
  assert.match(lines60[1], /^〔企\d{2}〕$/, `expected whole Org for 维的乡财政所, got: ${lines60[1]}`);
  assert.match(lines60[2], /^〔企\d{2}〕$/, `expected whole Org for 永定镇卫生院, got: ${lines60[2]}`);
  assert.match(lines60[3], /^〔企\d{2}〕$/, `expected whole Org for 大把关村委会, got: ${lines60[3]}`);
  assert.match(lines60[4], /^〔企\d{2}〕$/, `expected whole Org for 大把关村民委员会, got: ${lines60[4]}`);
  assert.match(lines60[5], /^〔区\d{2}〕$/, `expected merged Region for 彝海街道小河口社区, got: ${lines60[5]}`);
  assert.match(lines60[6], /^〔企\d{2}〕$/, `expected whole Org for 湾碧傣族傈僳族乡党群服务中心, got: ${lines60[6]}`);
  assert.ok(lines60[7].includes("前往〔企") && lines60[7].includes("走访〔区"), `verb trimming failed: ${lines60[7]}`);
  assert.equal(
    lines60[8],
    "反例：开源社区、城市社区、农村社区、智慧社区、本村委会、标准化村卫生室、中关村、度假村、乡镇卫生院、基层财政所。",
    `unexpected false positive in #60: ${lines60[8]}`
  );
  await page.screenshot({ path: path.join(OUT_DIR, "01-feedback-60-grassroots.png") });
  console.log("PASS #60 grassroots/community/village recognition + anti-FP");

  // ---------- 2. 反馈 #61-A：公立医疗整词脱敏 + 民营诊所黄标疑似 ----------
  const sample61 = [
    "楚雄州人民医院",
    "楚雄州第二人民医院",
    "楚雄州中医医院",
    "楚雄州妇幼保健院",
    "大姚县人民医院",
    "楚雄州精神病医院",
    "楚雄州中（彝）医医院东院区",
    "楚雄小白兔口腔诊所",
    "反例：附近口腔诊所、去医院药房拿药。",
  ].join("\n");
  await sourceTextarea.fill(sample61);
  await page.waitForTimeout(350);

  const previewText61 = await page.locator(".preview-surface").innerText();
  const lines61 = previewText61.split("\n").map((l) => l.trim());
  for (let i = 0; i <= 6; i++) {
    assert.match(lines61[i], /^〔企\d{2}〕$/, `line ${i} expected whole Org, got: ${lines61[i]}`);
  }
  // v0.3.63（反馈 #78）起民营机构默认也直接脱敏；关掉「企业与常见机构」后回到标黄待确认
  assert.match(lines61[7], /^〔企\d{2}〕$/, `clinic should be redacted by default, got: ${lines61[7]}`);
  assert.equal(lines61[8], "反例：附近口腔诊所、去医院药房拿药。");
  const orgTrigger = page.locator('[data-testid="rule-group-org"] .rule-group-trigger');
  const setGeneralOrg = async (on) => {
    await orgTrigger.click();
    await page.locator('[data-testid="rule-orgGeneral"] input').setChecked(on);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  };
  await setGeneralOrg(false);
  const suspects61 = await page.locator(".preview-surface .suspect").allInnerTexts();
  // 反馈 #102 起，同文档有「楚雄州…」时「楚雄」单独脱敏，剩下的机构名仍要标黄
  assert.deepEqual(suspects61, ["小白兔口腔诊所"], `unexpected suspects: ${JSON.stringify(suspects61)}`);
  const line61 = (await page.locator(".preview-surface").innerText()).split("\n")[7].trim();
  assert.match(line61, /^〔区\d{2}〕小白兔口腔诊所$/, `only the place may be redacted, got: ${line61}`);
  await page.screenshot({ path: path.join(OUT_DIR, "02-feedback-61-medical.png") });
  await setGeneralOrg(true);
  console.log("PASS #61-A medical double-layer recognition");

  // 与 Rust 共用的用例：地名脱敏后剩余的机构名要标黄，普通说法不标黄（浏览器这一侧）
  const placeCases = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures-suspect-cases.json"), "utf8"));
  const wrongHints = await page.evaluate(async (cases) => {
    const { redactBatchApi } = await import("/src/api.ts");
    const { DEFAULT_RULE_CONFIG } = await import("/src/utils/ruleSwitches.ts");
    const hints = async (content, orgGeneral) => {
      const out = await redactBatchApi({
        docs: [{ id: "x", name: "x", content }], whitelist: [], dictRaw: "", autoDictTerms: [],
        rules: { ...DEFAULT_RULE_CONFIG, orgGeneral }, offlineModelEnabled: false, enabledModelIds: [], computePreference: "auto",
      });
      return out.results[0].segments.filter((x) => x.kind === "suspect").map((x) => x.text);
    };
    const wrong = [];
    const check = async (text, orgGeneral, want) => {
      const got = await hints(text, orgGeneral);
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push({ text, orgGeneral, got, want });
    };
    for (const [text, want] of cases.orgNextToPlaceWhenGeneralOrgOff) await check(text, false, want);
    for (const [text, want] of cases.orgNextToPlaceByDefault) await check(text, true, want);
    for (const text of cases.noHintNextToPlace) for (const on of [false, true]) await check(text, on, []);
    return wrong;
  }, placeCases);
  assert.deepEqual(wrongHints, []);
  console.log("PASS org names next to a redacted place are hinted, generic wording is not");

  // ---------- 3. 反馈 #62：保留类型后缀默认开启 -> 切回验证全脱与开启 -> 切换拟真可用/掩码置灰 ----------
  const sample62 = [
    "华东能源集团有限公司2026年一季度重点工程调度会纪要",
    "会议由陈经理主持，通报了2026年3月项目进度及楚办字〔2019〕28号文件落实情况。",
    "会后请永定镇卫生院、楚雄州人民医院和楚雄小白兔口腔诊所同步配合，联系人王志强，电话13800138000。",
  ].join("\n");
  await sourceTextarea.fill(sample62);
  await page.waitForTimeout(350);

  // 当前处于关闭态，先验证强隐匿全脱模式
  assert.equal(await keepToggle.isChecked(), false);
  const offText = await page.locator(".preview-surface").innerText();
  assert.ok(!/〕[^〔]{0,6}公司/.test(offText), `OFF must fully redact org: ${offText}`);
  assert.ok(!offText.includes("〕年"), `OFF must fully redact year: ${offText}`);
  await page.screenshot({ path: path.join(OUT_DIR, "03-feedback-62-suffix-off.png") });

  // 勾选开启保留类型后缀
  await keepToggle.click();
  await page.waitForTimeout(350);
  const onText = await page.locator(".preview-surface").innerText();
  assert.match(onText, /〔企\d{2}〕能源集团有限公司/, `expected 〔企XX〕能源集团有限公司, got: ${onText}`);
  assert.match(onText, /〔年\d{2}〕年/, `expected 〔年XX〕年, got: ${onText}`);
  assert.match(onText, /〔日\d{2}〕月/, `expected 〔日XX〕月, got: ${onText}`);
  assert.match(onText, /〔文\d{2}〕号/, `expected 〔文XX〕号, got: ${onText}`);
  assert.match(onText, /〔企\d{2}〕卫生院/, `expected 〔企XX〕卫生院, got: ${onText}`);
  assert.match(onText, /〔企\d{2}〕人民医院/, `expected 〔企XX〕人民医院, got: ${onText}`);
  assert.ok(onText.includes("〔号01〕"), `phone must stay fully redacted: ${onText}`);
  assert.ok(!onText.includes("王志强"), `bare person name must stay fully redacted: ${onText}`);
  assert.ok(!onText.includes("〕强"), `bare person name must never keep char: ${onText}`);

  // 确认保留后缀胶囊拆为 .tok-core + .tok-suffix
  assert.ok((await page.locator(".preview-surface .tok.has-suffix .tok-suffix").count()) >= 5);
  // 确认 preview-mode-strip 在 1283px 宽度无水平溢出裁切
  const stripOverflow = await page.getByTestId("preview-mode-strip").evaluate((el) => el.scrollWidth > el.clientWidth + 2);
  assert.equal(stripOverflow, false, "preview-mode-strip must not overflow horizontally");
  await page.screenshot({ path: path.join(OUT_DIR, "04-feedback-62-suffix-on.png") });

  // 切换拟真假数据 -> 开关仍可用；不可逆掩码 -> 不显示该开关
  await page.getByTestId("mode-btn-synthetic").click();
  await page.waitForTimeout(150);
  assert.equal(await keepToggle.isDisabled(), false, "keep-suffix must stay enabled in synthetic mode");
  await page.getByTestId("mode-btn-mask").click();
  await page.waitForTimeout(150);
  assert.equal(await keepToggle.count(), 0, "keep-suffix is hidden in mask mode, where it has no effect");
  await page.getByTestId("mode-btn-placeholder").click();
  await page.waitForTimeout(200);
  assert.equal(await keepToggle.isDisabled(), false);
  console.log("PASS #62 keep-suffix toggle, rendering & mode gating");

  // ---------- 4. 文档还原页：验证带后缀占位符三层无损还原 ----------
  await page.getByRole("button", { name: /文档还原/ }).click();
  await page.waitForTimeout(200);
  const restoreAddBtn = page.getByTestId("restore-add-blank-btn");
  if ((await restoreAddBtn.count()) > 0) await restoreAddBtn.click();
  const aiArea = page.getByTestId("restore-ai-textarea");
  await aiArea.waitFor({ state: "visible" });
  const aiSample = "关于〔企01〕能源集团有限公司在[年1]年落实〔文01〕并通知**〔企02〕**卫生院的纪要。";
  await aiArea.fill(aiSample);
  await page.waitForTimeout(350);
  // 应检测到 1 处精确（〔企01〕能源集团有限公司）+ 3 处模糊/兜底（[年1]年、〔文01〕省略后缀、**〔企02〕**卫生院）
  const fuzzyConfirmBtn = page.getByTestId("restore-fuzzy-summary-confirm-btn");
  await fuzzyConfirmBtn.waitFor({ state: "visible" });
  await fuzzyConfirmBtn.click();
  await page.waitForTimeout(250);
  const restoredText = await page.locator(".restore-surface, .preview-surface").last().innerText();
  assert.ok(restoredText.includes("华东能源集团有限公司"), `missing restored org: ${restoredText}`);
  assert.ok(restoredText.includes("2026年"), `missing restored year: ${restoredText}`);
  assert.ok(restoredText.includes("楚办字〔2019〕28号"), `missing restored docNo: ${restoredText}`);
  assert.ok(restoredText.includes("永定镇卫生院"), `missing restored health center: ${restoredText}`);
  await page.screenshot({ path: path.join(OUT_DIR, "05-feedback-62-restore.png") });
  console.log("PASS #62 three-layer suffixed placeholder restoration");

  // ---------- 5. 设置页规则设置白盒预览 & 反馈弹窗隐私温和提示 ----------
  await page.getByTestId("settings-btn").click();
  await page.getByTestId("settings-nav-rules").click();
  await page.waitForTimeout(200);
  const settingRow = page.getByTestId("keep-entity-suffix-setting");
  await settingRow.scrollIntoViewIfNeeded();
  const wbText = await page.getByTestId("keep-entity-suffix-whitebox").innerText();
  assert.ok(wbText.includes("〔企01〕市委办公室") && wbText.includes("〔企02〕健康保险股份有限公司分公司") && wbText.includes("〔址01〕小区"), `settings whitebox mismatch: ${wbText}`);
  await page.screenshot({ path: path.join(OUT_DIR, "06-settings-suffix-whitebox.png") });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);

  await page.getByRole("button", { name: "帮助与反馈" }).click();
  await page.waitForTimeout(150);
  await page.getByTestId("feedback-btn").click();
  await page.waitForTimeout(250);
  const hint = await page.getByTestId("feedback-example-privacy-hint").innerText();
  assert.ok(hint.includes("切勿粘贴真实人名、单位或涉密原文"), `missing feedback privacy hint: ${hint}`);
  await page.screenshot({ path: path.join(OUT_DIR, "07-feedback-privacy-hint.png") });
  console.log("PASS settings whitebox & feedback privacy hint");

  assert.deepEqual(errors, [], `console/page errors detected: ${errors.join("; ")}`);
  console.log("ALL FEEDBACK #60-#62 E2E CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
