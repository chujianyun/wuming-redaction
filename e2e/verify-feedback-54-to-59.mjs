// 端到端验证反馈 #54–#59：
// 1. #54：移除词库页顶栏常驻「✓ 已自动保存」绿标，改动词条后淡入无底色轻提示「已保存」并在 ~2s 后淡出
// 2. #55：「更多 ▾」下拉菜单首项为「查看词库」（附「纯文本」副标），点击可切入纯文本视图并返回列表模式
// 3. #56：词库页左右两栏第二行实测高度均为 48px，底边 Y 坐标差 <= 1px
// 4. #57：「批量添词」面板标签为「添加为」、主按钮为「确认添加」，提交后提示「已批量添加」
// 5. #58：原文侧临时脱敏标记 `.src-tok.source-session` 不设置 border 宽度（0px），改用 1px dashed outline，消除粗边框与光标漂移
// 6. #59：用户截图 6 行楚雄文本全部被标黄识别（含楚雄万和医院、楚雄日报社），且反例（渠道和银行、地方日报社、省级电视台）不误报
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1476);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261222-feedback-54-to-59")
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
    "云南省 => 区",
    "昆明市 => 区",
    "内部评审材料 => 敏",
    "楚政办发〔2026〕12号 => 文",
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
            whitelist: ["国资委", "发改委", "财政部", "党中央"],
            updatedAt: ts,
          },
        })
      );
    },
    [SETTINGS_KEY, PROFILES_KEY, buildSampleDict(), now]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  const shot = (name) => page.screenshot({ path: path.join(OUT_DIR, name) });

  // ==================== 1. #54 & #56：默认态无常驻绿标 + 48px 水平齐平 ====================
  await page.locator('[data-testid="dict-tab-btn"]').click();
  await page.waitForSelector(".dict-grid");
  await page.waitForTimeout(200);

  assert.equal(
    await page.locator('[data-testid="dict-autosave-badge"]').count(),
    0,
    "#54: 常驻「✓ 已自动保存」绿标应已移除"
  );
  const flashEl = page.locator('[data-testid="dict-autosave-flash"]');
  const initialFlashClass = await flashEl.getAttribute("class");
  assert.ok(
    !initialFlashClass?.includes("is-visible"),
    "#54: 首次打开词库页不应误显示「已保存」提示"
  );

  const alignMetrics = await page.evaluate(() => {
    const left = document.querySelector(".dict-toolbar")?.getBoundingClientRect();
    const right = document.querySelector('[data-testid="dict-wl-add-row"]')?.getBoundingClientRect();
    if (!left || !right) return null;
    return {
      leftH: Math.round(left.height * 10) / 10,
      rightH: Math.round(right.height * 10) / 10,
      leftBottom: Math.round(left.bottom * 10) / 10,
      rightBottom: Math.round(right.bottom * 10) / 10,
      diff: Math.round(Math.abs(left.bottom - right.bottom) * 10) / 10,
    };
  });
  assert.ok(alignMetrics, "未能读取词库两栏第二行尺寸");
  assert.equal(alignMetrics.leftH, 48, `#56: 左侧分类栏高度应为 48px，实际 ${alignMetrics.leftH}px`);
  assert.equal(alignMetrics.rightH, 48, `#56: 右侧白名单栏高度应为 48px，实际 ${alignMetrics.rightH}px`);
  assert.ok(
    alignMetrics.diff <= 1,
    `#56: 左右两栏底边 Y 坐标差应 <= 1px，实际 ${alignMetrics.diff}px (${alignMetrics.leftBottom} vs ${alignMetrics.rightBottom})`
  );
  await shot("01-dict-clean-aligned.png");
  console.log("PASS #54-1 & #56: 无常驻绿标，且左右第二行严格 48px 齐平", alignMetrics);

  // ==================== 2. #54：修改词条瞬时显示「已保存」并在 2s 后淡出 ====================
  await page.locator('[data-testid="dict-single-add-toggle-btn"]').click();
  await page.locator('[data-testid="dict-add-primary-input"]').fill("杭州测试有限公司");
  await page.locator('[data-testid="dict-single-add-row"] button', { hasText: "添加" }).click();
  // v0.3.61（反馈 #73）起写入成功后才提示，文字改为「已保存至本机」，停留 2.6 秒
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="dict-autosave-flash"]');
      return el.textContent.trim() === "已保存至本机" && Number(getComputedStyle(el).opacity) > 0.9;
    },
    null,
    { timeout: 1000 }
  );
  await shot("02-dict-autosave-flash.png");
  await page.waitForTimeout(3000);
  assert.equal(
    Number(await flashEl.evaluate((el) => getComputedStyle(el).opacity)),
    0,
    "#54: 约 3 秒内「已保存」轻提示应自动淡出"
  );
  await page.locator('[data-testid="dict-single-add-row"] button', { hasText: "收起" }).click();
  console.log("PASS #54-2: 改动后瞬时显示「已保存」，2s 后自动淡出");

  // ==================== 3. #55：「更多 ▾」首项为「查看词库 · 纯文本」 ====================
  await page.locator('[data-testid="dict-more-menu-btn"]').click();
  const menuItems = page.locator('.dropdown-menu[aria-label="词库更多操作"] [role="menuitem"]');
  const firstText = (await menuItems.first().innerText()).replace(/\s+/g, " ").trim();
  assert.ok(
    firstText.includes("查看词库") && firstText.includes("纯文本"),
    `#55: 更多菜单首项应含「查看词库」与「纯文本」副标，实际为: ${firstText}`
  );
  await shot("03-dict-more-menu-view-dict.png");

  await page.locator('[data-testid="dict-text-mode-btn"]').click();
  await page.locator('[data-testid="dict-return-visual-btn"]').waitFor({ state: "visible" });
  await page.locator('[data-testid="dict-return-visual-btn"]').click();
  await page.waitForSelector(".dict-toolbar");
  console.log("PASS #55: 「查看词库（纯文本）」置顶且可正常往返切换");

  // ==================== 4. #57：「批量添词」统一为「添加为 / 确认添加 / 已批量添加」 ====================
  await page.locator('[data-testid="dict-batch-paste-toggle-btn"]').click();
  await page.locator(".batch-paste-box").waitFor({ state: "visible" });
  assert.equal(
    (await page.locator('[data-testid="dict-batch-paste-cat-label"]').innerText()).trim(),
    "添加为",
    "#57: 标签应为「添加为」"
  );
  assert.equal(
    (await page.locator('[data-testid="dict-batch-paste-confirm-btn"]').innerText()).trim(),
    "确认添加",
    "#57: 按钮文案应为「确认添加」"
  );
  await page.locator('[data-testid="dict-batch-paste-textarea"]').fill("昆明样例科技公司\n大理样例科技公司");
  await shot("04-dict-batch-add-wording.png");
  await page.locator('[data-testid="dict-batch-paste-confirm-btn"]').click();
  await page.waitForSelector('[data-testid="dict-large-notice"]');
  const noticeText = await page.locator('[data-testid="dict-large-notice"]').innerText();
  assert.ok(
    noticeText.includes("已批量添加 2 条词条"),
    `#57: 提示应为「已批量添加 2 条词条」，实际为: ${noticeText}`
  );
  console.log("PASS #57: 批量添词文案与提示已统一为「添加」");

  // ==================== 5. #58：原文侧临时脱敏虚线框为 0px border + 1px dashed outline ====================
  await page.getByRole("button", { name: /文档脱敏/ }).first().click();
  await page.locator('[data-testid="load-sample-docs-btn"]').click();
  await page.locator(".queue-item").filter({ hasText: ".txt" }).first().click();
  const editor = page.locator('[data-testid="redact-source-textarea"]');
  const sampleText = [
    "注：1. 此表根据楚办字〔2019〕28号文件整理。",
    "2. 文件中，涉及领导职务时使用单位规范全称，例：×××州林业和草原局副局长。",
  ].join("\n");
  await editor.fill(sampleText);
  await page.waitForTimeout(250);

  // 在预览区划选「使用单位规范全称」并点击「仅本次」
  const targetSpan = "使用单位规范全称";
  const selectedOk = await page.evaluate((phrase) => {
    const surface = document.querySelector(".preview-surface");
    if (!surface) return false;
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const idx = node.textContent.indexOf(phrase);
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + phrase.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        surface.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return true;
      }
    }
    return false;
  }, targetSpan);
  assert.equal(selectedOk, true, "未能在预览区找到并划选「使用单位规范全称」");

  await page.locator('[data-testid="preview-selection-popover"]').waitFor({ state: "visible" });
  await page.locator('[data-testid="selection-session-only-btn"]').click();
  await page.waitForTimeout(250);

  const srcSessionStyles = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="source-backdrop"] .src-tok.source-session');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      text: el.textContent,
      borderTopWidth: cs.borderTopWidth,
      borderRightWidth: cs.borderRightWidth,
      borderBottomWidth: cs.borderBottomWidth,
      borderLeftWidth: cs.borderLeftWidth,
      outlineStyle: cs.outlineStyle,
      outlineWidth: cs.outlineWidth,
    };
  });
  assert.ok(srcSessionStyles, "#58: 原文侧应存在 .src-tok.source-session 标记");
  assert.equal(srcSessionStyles.borderTopWidth, "0px", `#58: 原文侧 borderTopWidth 应为 0px，实际 ${srcSessionStyles.borderTopWidth}`);
  assert.equal(srcSessionStyles.borderLeftWidth, "0px", `#58: 原文侧 borderLeftWidth 应为 0px，实际 ${srcSessionStyles.borderLeftWidth}`);
  assert.equal(srcSessionStyles.outlineStyle, "dashed", `#58: 原文侧 outlineStyle 应为 dashed，实际 ${srcSessionStyles.outlineStyle}`);
  assert.equal(srcSessionStyles.outlineWidth, "1px", `#58: 原文侧 outlineWidth 应为 1px，实际 ${srcSessionStyles.outlineWidth}`);
  await shot("05-redact-session-thin-outline.png");
  console.log("PASS #58: 原文侧临时脱敏虚线框为 0px border + 1px dashed outline", srcSessionStyles);

  // ==================== 6. #59：楚雄 6 行文本全部识别且反例不误报 ====================
  const chuxiongText = [
    "可以坐24路公交车到楚雄万和医院",
    "楚雄复明眼科医院",
    "楚雄长生肾脏病医院",
    "楚雄民康医院",
    "我在楚雄日报社上班",
    "到了中国人民健康保险股份有限公司云南分公司附近",
    "反例检查：渠道和银行对接，合同和银行账户，个人和医院沟通，各大银行和地方日报社，省级电视台报道。",
  ].join("\n");
  await editor.fill(chuxiongText);
  await page.waitForTimeout(250);

  const expectedAll = [
    "楚雄万和医院",
    "楚雄复明眼科医院",
    "楚雄长生肾脏病医院",
    "楚雄民康医院",
    "楚雄日报社",
    "中国人民健康保险股份有限公司云南分公司",
  ];
  const forbidden = ["渠道和银行", "合同和银行", "个人和医院", "各大银行", "地方日报社", "省级电视台"];

  // v0.3.63（反馈 #78）起默认直接脱敏，反例仍须原样保留
  const redacted = await page.locator(".preview-surface").innerText();
  for (const want of expectedAll) assert.ok(!redacted.includes(want), `#59: 默认应脱敏「${want}」：${redacted}`);
  for (const bad of forbidden) assert.ok(redacted.includes(bad), `#59: 不应误脱反例「${bad}」：${redacted}`);

  // 关掉「企业与常见机构」后回到标黄待确认
  await page.locator('[data-testid="rule-group-org"] .rule-group-trigger').click();
  await page.locator('[data-testid="rule-orgGeneral"] input').uncheck();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  const suspectTexts = await page.locator('[data-testid="suspect"]').allInnerTexts();
  for (const want of expectedAll) {
    assert.ok(
      suspectTexts.includes(want),
      `#59: 应识别疑似单位「${want}」，实际识别列表: ${suspectTexts.join("、")}`
    );
  }
  for (const bad of forbidden) {
    assert.ok(
      !suspectTexts.some((t) => t.includes(bad)),
      `#59: 不应误报反例「${bad}」，实际识别列表: ${suspectTexts.join("、")}`
    );
  }
  await shot("06-redact-suspect-orgs.png");
  console.log("PASS #59: 楚雄 6 处机构全部精准识别，且 6 处反例零误报", suspectTexts);

  assert.deepEqual(errors, [], `控制台或页面存在错误: ${errors.join("\n")}`);
  console.log("ALL FEEDBACK #54-#59 CHECKS PASSED!");
} finally {
  await browser?.close();
  vite.kill();
}
