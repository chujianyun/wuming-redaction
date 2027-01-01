// 端到端验证反馈 #49–#53：
// 1. 反馈 #49：词库页默认收起「逐条添词」与「批量添词」、互斥展开并自动聚焦、文本模式移入「更多 ▾」、移除「恢复默认示例」、切换词库包自动重置筛选回「全部」
// 2. 反馈 #50/#51：「更多分类 ▾」弹窗宽度收敛至 <= 284px 消除大片空白；批量添词「导入为」外置为左侧静态标签且下拉选项不含「导入为：」前缀
// 3. 反馈 #52：公文文号精准边界识别（「此表根据楚办字〔2019〕28号」不误吞前缀，合法机关代字完整保留）
// 4. 反馈 #53：待确认金额主按钮为「按金额脱敏」并附仅本次提示；正则金额/日期 Token 浮层明示「不写入永久词库」；词库不含自动识别金额/日期
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1473);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261222-feedback-49-to-53")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

function buildSampleDict() {
  return [
    "楚雄日报社 => 企",
    "华东能源集团有限公司 | 华东能源 => 企",
    "海湾二期风电项目 | 海湾二期 => 项",
    "张明远 => 人",
    "云南省 => 区",
    "昆明市 => 区",
    "内部评审材料 => 敏",
    "楚政办发〔2026〕12号 => 文",
    "08883152688 => 号",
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
            whitelist: ["国家发改委", "财政部"],
            updatedAt: ts,
          },
          proj_a: {
            version: 1,
            id: "proj_a",
            name: "项目A",
            dictRaw: "专属内部代号X => 敏",
            whitelist: [],
            updatedAt: ts,
          },
        })
      );
    },
    [SETTINGS_KEY, PROFILES_KEY, buildSampleDict(), now]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  const shot = (name) => page.screenshot({ path: path.join(OUT_DIR, name) });

  // ==================== 1. 反馈 #49：词库页清爽默认态 ====================
  await page.locator('[data-testid="dict-tab-btn"]').click();
  await page.waitForSelector(".dict-grid");
  await page.waitForTimeout(200);

  assert.equal(
    await page.locator('[data-testid="dict-single-add-row"]').count(),
    0,
    "默认状态下「逐条添词」输入行必须收起"
  );
  assert.equal(
    await page.locator(".batch-paste-box").count(),
    0,
    "默认状态下「批量添词」粘贴区必须收起"
  );
  assert.ok(
    await page.locator('[data-testid="dict-single-add-toggle-btn"]').isVisible(),
    "顶部应显示「逐条添词」按钮"
  );
  assert.ok(
    await page.locator('[data-testid="dict-batch-paste-toggle-btn"]').isVisible(),
    "顶部应显示「批量添词」按钮"
  );
  assert.equal(
    await page.getByRole("button", { name: "文本模式", exact: true }).count(),
    0,
    "主工具栏不应再直接暴露「文本模式」按钮"
  );
  const allPillClass = await page.locator('[data-testid="dict-filter-pill-all"]').getAttribute("class");
  assert.ok(allPillClass?.includes("active"), "默认筛选应选中「全部」");
  await shot("01-dict-clean-default.png");
  console.log("PASS #49-1: 词库页默认收起添词区并选中「全部」");

  // ==================== 2. 逐条添词展开 + 自动聚焦 + 添加词条 ====================
  await page.locator('[data-testid="dict-single-add-toggle-btn"]').click();
  await page.locator('[data-testid="dict-single-add-row"]').waitFor({ state: "visible" });
  await page.waitForTimeout(100);
  const singleFocused = await page.evaluate(
    () => document.activeElement?.getAttribute("data-testid") === "dict-add-primary-input"
  );
  assert.equal(singleFocused, true, "展开「逐条添词」后应自动聚焦主词输入框");
  await shot("02-dict-single-add-expanded.png");

  await page.locator('[data-testid="dict-add-primary-input"]').fill("杭州测试科技有限公司");
  await page.locator('[data-testid="dict-single-add-row"] button', { hasText: "添加" }).click();
  await page.waitForTimeout(150);
  assert.ok(
    await page.locator(".dict-row", { hasText: "杭州测试科技有限公司" }).isVisible(),
    "新增词条应立即出现在列表顶部"
  );
  console.log("PASS #49-2: 「逐条添词」展开聚焦与添加词条正常");

  // ==================== 3. 反馈 #50/#51/#57：批量添词互斥展开 + 外置「添加为」标签 ====================
  await page.locator('[data-testid="dict-batch-paste-toggle-btn"]').click();
  await page.locator(".batch-paste-box").waitFor({ state: "visible" });
  assert.equal(
    await page.locator('[data-testid="dict-single-add-row"]').count(),
    0,
    "展开「批量添词」后应互斥收起「逐条添词」"
  );
  const importLabel = await page.locator('[data-testid="dict-batch-paste-cat-label"]').innerText();
  assert.equal(importLabel.trim(), "添加为", "左侧应有独立静态标签「添加为」");
  const batchOptions = await page
    .locator('[data-testid="dict-batch-paste-cat-select"] option')
    .allInnerTexts();
  assert.deepEqual(
    await page.getByTestId("dict-batch-paste-cat-select").locator("option").evaluateAll((els) => els.map((el) => el.value)),
    [..."自企人项区址域链车账文密号证卡码邮网"]
  );
  assert.ok(
    batchOptions.every((t) => !t.startsWith("导入为") && !t.startsWith("添加为")),
    `下拉选项不应再重复前缀: ${batchOptions.slice(0, 5).join(", ")}`
  );
  await shot("03-dict-batch-add-clean-label.png");
  await page.getByRole("button", { name: "取消" }).click();
  console.log("PASS #50/#51/#57-1: 「批量添词」互斥展开，且「添加为」已外置为静态标签");

  // ==================== 4. 更多菜单：查看词库置顶 + 移除恢复默认示例 + 切词库包重置全部 ====================
  await page.locator('[data-testid="dict-more-menu-btn"]').click();
  await page.locator('[data-testid="dict-text-mode-btn"]').waitFor({ state: "visible" });
  const textModeLabel = await page.locator('[data-testid="dict-text-mode-btn"]').innerText();
  assert.ok(textModeLabel.includes("查看词库"), `应显示「查看词库」，实际为: ${textModeLabel}`);
  assert.equal(
    await page.getByRole("menuitem", { name: "恢复默认示例" }).count(),
    0,
    "「更多 ▾」菜单中不应再保留「恢复默认示例」"
  );
  await shot("04-dict-more-menu.png");

  await page.locator('[data-testid="dict-text-mode-btn"]').click();
  await page.locator('[data-testid="dict-return-visual-btn"]').waitFor({ state: "visible" });
  await page.locator('[data-testid="dict-return-visual-btn"]').click();
  await page.waitForSelector(".dict-toolbar");

  // 先切到「单位」，再切换词库包 -> 自动重置回「全部」
  await page.locator('[data-testid="dict-filter-pill-企"]').click();
  await page.locator('[data-testid="dict-profile-switcher-trigger"]').click();
  await page.locator('[data-testid="dict-profile-option-proj_a"]').click();
  await page.waitForTimeout(200);
  const resetAllClass = await page.locator('[data-testid="dict-filter-pill-all"]').getAttribute("class");
  assert.ok(resetAllClass?.includes("active"), "切换词库包后应自动重置筛选回「全部」");

  // 切回通用词库包
  await page.locator('[data-testid="dict-profile-switcher-trigger"]').click();
  await page.locator('[data-testid="dict-profile-option-default"]').click();
  await page.waitForTimeout(200);
  console.log("PASS #49-3: 「文本模式」移入更多菜单、已移除「恢复默认示例」、切换词库包重置「全部」");

  // ==================== 5. 反馈 #50/#51：更多分类弹窗收窄 ====================
  await page.locator('[data-testid="dict-filter-more-btn"]').click();
  const moreMenu = page.locator('[data-testid="dict-filter-more-menu"]');
  await moreMenu.waitFor({ state: "visible" });
  const moreBox = await moreMenu.boundingBox();
  assert.ok(moreBox && moreBox.width <= 284, `「更多分类 ▾」弹窗宽度应收敛至 <= 284px，实际 ${moreBox?.width}`);
  await shot("05-dict-more-cats-compact.png");
  await page.keyboard.press("Escape");
  console.log(`PASS #50/#51-2: 「更多分类 ▾」弹窗紧凑宽度 ${Math.round(moreBox.width)}px`);

  // ==================== 6. 反馈 #52：公文文号精准边界识别 ====================
  await page.getByRole("button", { name: /文档脱敏/ }).click();
  await page.locator('[data-testid="load-sample-docs-btn"]').waitFor({ state: "visible" });

  // 加载示例文稿并填入公文文号与金额日期测试文本
  const docNoSample =
    "注：1.此表根据楚办字〔2019〕28号文件整理。\n请严格按照国办发〔2025〕8号、详见自然资规〔2024〕1号执行。\n经信委发〔2024〕2号、本政发〔2024〕1号、如政发〔2024〕3号。\n金额：3200万元，另需核查3,200万（未带元），设备报价3100万，另行结算。签约日期：2026年12月22日。";

  await page.locator('[data-testid="load-sample-docs-btn"]').click();
  await page.locator(".queue-item").filter({ hasText: ".txt" }).first().click();
  const editor = page.locator('[data-testid="redact-source-textarea"]');
  await editor.fill(docNoSample);
  await page.waitForTimeout(450);

  const previewText = await page.locator(".preview-surface").innerText();
  const sourceMarks = await editor.inputValue();
  console.log("Preview text:", previewText);
  assert.ok(previewText.includes("此表根据〔文"), `「此表根据」不应被文号吞并，实际: ${previewText}`);
  assert.ok(previewText.includes("请严格按照〔文"), `「请严格按照」不应被文号吞并，实际: ${previewText}`);
  assert.ok(previewText.includes("详见〔文"), `「详见」不应被文号吞并，实际: ${previewText}`);
  // 确认 6 个文号均被精确脱敏（前一份示例文稿可能已占 〔文01〕）
  const docNoTokens = previewText.match(/〔文\d+〕/g) ?? [];
  assert.equal(docNoTokens.length, 6, `应精准命中 6 个文号，实际: ${JSON.stringify(docNoTokens)} in ${previewText}`);
  for (const rawDocNo of [
    "楚办字〔2019〕28号",
    "国办发〔2025〕8号",
    "自然资规〔2024〕1号",
    "经信委发〔2024〕2号",
    "本政发〔2024〕1号",
    "如政发〔2024〕3号",
  ]) {
    assert.ok(!previewText.includes(rawDocNo), `文号 ${rawDocNo} 应被脱敏，实际: ${previewText}`);
  }
  // 验证原始文本仍完整保留
  assert.ok(sourceMarks.includes("楚办字〔2019〕28号"));
  await shot("06-docno-precise-redaction.png");
  console.log("PASS #52: 公文文号精准剥离前置引导词，合法机关代字全部保留");

  // ==================== 7. 反馈 #53：金额/日期不写入词库防护 ====================
  // 7.1 点击正则金额 Token，验证白盒提示「不写入永久词库」
  const moneyTok = page.locator(".preview-surface .tok", { hasText: /〔金\d+〕/ }).first();
  await moneyTok.click();
  const noDictNote = page.locator('[data-testid="inspector-no-dict-note"]');
  await noDictNote.waitFor({ state: "visible" });
  const noteText = await noDictNote.innerText();
  assert.ok(noteText.includes("不写入永久词库"), `正则金额浮层应提示不写入永久词库，实际: ${noteText}`);
  await page.locator('[data-testid="inspector-close-btn"]').click();

  // 7.2 日期与待确认金额都要实际检查，不允许一个分支替代另一个。
  await page.locator(".preview-surface .tok", { hasText: /〔日\d+〕/ }).first().click();
  assert.match(await noDictNote.innerText(), /不写入永久词库/);
  await page.getByTestId("inspector-close-btn").click();

  const pending = page.getByTestId("suspect").filter({ hasText: "3100万" });
  await pending.click();
  assert.match(await page.getByTestId("suspect-session-tip").innerText(), /仅本次按金额脱敏，不写入固定词库/);
  const primary = page.getByTestId("suspect-primary-row").locator("button.btn-primary");
  assert.equal(await primary.innerText(), "按金额脱敏");
  assert.equal(await page.getByTestId("suspect-add-dict-btn").innerText(), "加入词库…");
  await shot("07-amount-date-no-dict.png");
  await primary.click();
  await pending.waitFor({ state: "detached" });
  assert.match(await page.locator(".preview-surface").innerText(), /设备报价〔金\d+〕，另行结算/);
  console.log("PASS #53: 正则金额和日期不写入永久词库，待确认金额仅本次脱敏");

  // 7.3 回到词库确认自动识别金额/日期均未写入永久词库
  await page.locator('[data-testid="dict-tab-btn"]').click();
  await page.waitForSelector(".dict-grid");
  const allDictText = await page.locator(".dict-list").innerText();
  assert.ok(!allDictText.includes("3200万元"), "自动识别金额不得写入永久词库");
  assert.ok(!allDictText.includes("2026年12月22日"), "自动识别日期不得写入永久词库");
  assert.ok(!allDictText.includes("3100万"), "仅本次处理的金额不得入库");
  assert.ok(!allDictText.includes("3,200万"), "待确认金额不得写入永久词库");

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);
  console.log("ALL FEEDBACK #49–#53 E2E CHECKS PASSED");
} finally {
  await browser?.close();
  vite.kill();
}
