// AI 协作增强包（阶段二）E2E 自动化验证与截图脚本：
// 1. 标准占位符 + 词库别名组语义关联编号（〔企01〕/〔企01a〕）+ 金额保比例缩放（×系数）
// 2. 拟真假数据（可逆）模式实时预览与一键无损还原
// 3. 不可逆掩码模式实时预览 + 导出弹窗自动关闭 .wmap 并提示不可逆
// 4. 批量还原 · 5 类 AI 改写智能容错（去前导零 / Markdown 包裹 / 括号被剥离 / 英文翻译 / 括号变化）与一键确认通过门禁
// 5. 词库别名关联预览 & 偏好设置「脱敏与还原」新增配置项
// 6. L2 规则深度补全（15 位身份证/护照/港澳台通行证/带分隔符手机与固话/对公账号/阿里云与腾讯云 AK/JWT/DB 连接串/Webhook/IPv6/可选公网 IPv4）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1442);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261219-ai-collab-enhancement"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const BASE_SETTINGS = {
  version: 1,
  acceptedDisclaimerVersion: 1,
  onboardingCompleted: true,
};

fs.mkdirSync(OUT_DIR, { recursive: true });

const vite = spawn("node_modules/.bin/vite", [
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
const pageErrors = [];
const shot = (page, file) => page.screenshot({ path: path.join(OUT_DIR, file) });

try {
  const context = await browser.newContext({ viewport: { width: 1380, height: 860 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.addInitScript(
    ([key, value]) => {
      if (!localStorage.getItem(key)) {
        localStorage.setItem(key, value);
      }
    },
    [SETTINGS_KEY, JSON.stringify(BASE_SETTINGS)]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });

  // 1. 加载示例文档，校验别名组关联（华东能源集团有限公司 -> 〔企01〕，华东能源 -> 〔企01a〕）+ 开启金额保比例缩放
  await page.getByTestId("empty-load-sample-btn").click();
  await page.locator(".queue-item").first().waitFor({ state: "visible" });
  await page.waitForTimeout(300);

  let previewText = await page.locator(".preview-surface").innerText();
  assert.ok(previewText.includes("〔企01〕"), `expected 〔企01〕 in preview, got:\n${previewText}`);
  assert.ok(previewText.includes("〔企01a〕"), `expected linked alias 〔企01a〕 in preview, got:\n${previewText}`);

  await page.getByTestId("amount-scale-toggle").check();
  await page.getByTestId("amount-scale-badge").waitFor({ state: "visible" });
  await page.waitForTimeout(250);
  const scaleBadge = await page.getByTestId("amount-scale-badge").innerText();
  assert.match(scaleBadge, /^×\d+\.\d+$/, `unexpected scale badge: ${scaleBadge}`);
  previewText = await page.locator(".preview-surface").innerText();
  assert.ok(!previewText.includes("4850.5"), "original amount must be scaled away");
  assert.ok(previewText.includes("万元"), "amount unit must stay intact");
  await shot(page, "01-placeholder-alias-and-proportional-scale.png");

  // 2. 切换至「拟真假数据（可逆）」模式并截图验证
  await page.getByTestId("mode-btn-synthetic").click();
  await page.waitForTimeout(300);
  const synPreview = await page.locator(".preview-surface").innerText();
  assert.ok(!synPreview.includes("华东能源"), "org must be replaced in synthetic mode");
  assert.ok(!synPreview.includes("李明华"), "person must be replaced in synthetic mode");
  assert.ok(!synPreview.includes("〔企01〕"), "synthetic mode must not emit placeholder brackets");
  await shot(page, "02-synthetic-mode-preview.png");

  // 验证拟真假数据在批量还原页可一键无损还原并显示「拟真还原模式」徽标
  await page.getByRole("button", { name: "批量还原" }).click();
  await page.waitForTimeout(250);
  const aiArea = page.getByTestId("restore-ai-textarea");
  await aiArea.fill(synPreview);
  await page.waitForTimeout(250);
  await page.getByTestId("restore-synthetic-badge").waitFor({ state: "visible" });
  const synRestored = await page.locator(".preview-surface").innerText();
  assert.ok(synRestored.includes("华东能源集团有限公司"), "synthetic org must restore losslessly");
  assert.ok(synRestored.includes("4850.5"), "scaled amount must restore to exact original 4850.5");

  // 3. 切回批量脱敏 → 切换到「不可逆掩码」模式并打开导出弹窗校验不可逆保护
  await page.getByRole("button", { name: "批量脱敏" }).click();
  await page.getByTestId("mode-btn-mask").click();
  await page.waitForTimeout(250);
  assert.match((await page.getByTestId("mode-btn-mask").getAttribute("title")) || "", /无法还原/);
  assert.equal(await page.getByTestId("amount-scale-toggle").count(), 0);
  const maskPreview = await page.locator(".preview-surface").innerText();
  assert.ok(maskPreview.includes("138****5678"), `expected masked phone, got:\n${maskPreview}`);
  assert.ok(maskPreview.includes("****"), "expected masked amount");

  await page.getByRole("button", { name: /批量脱敏导出/ }).click();
  await page.getByTestId("export-mask-irreversible-notice").waitFor({ state: "visible" });
  await shot(page, "03-mask-mode-and-export-guard.png");
  await page.keyboard.press("Escape");

  // 4. 切回标准占位符（关闭缩放与保留类型后缀）→ 切至批量还原，测试 5 类 AI 改写智能容错 + 一键确认
  await page.getByTestId("mode-btn-placeholder").click();
  if (await page.getByTestId("amount-scale-toggle").isChecked()) {
    await page.getByTestId("amount-scale-toggle").uncheck();
  }
  if (await page.getByTestId("keep-suffix-toggle").isChecked()) {
    await page.getByTestId("keep-suffix-toggle").uncheck();
  }
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: "批量还原" }).click();
  await page.waitForTimeout(200);
  // Switching redaction modes does not silently replace the first batch's key.
  await page.getByRole("button", {name:"换钥匙"}).click();
  await page.getByRole("button", {name:"保存钥匙"}).click();
  await page.getByTestId("passphrase-input").fill("test-synthetic");
  await page.getByTestId("passphrase-confirm-btn").click();
  await aiArea.fill(
    "外部 AI 润色回复：经审核，甲方 〔企1〕（简称 企01a）与 [Company 02] 拟推进 〔**项01**〕，由 [Person 01] 确认追加 【金1】 万元投资。"
  );
  await page.waitForTimeout(300);
  await page.getByRole("button", {name:/用本次脱敏/}).click();
  await page.getByTestId("restore-fuzzy-summary").waitFor({ state: "visible" });
  const summaryText = await page.getByTestId("restore-fuzzy-summary").innerText();
  assert.ok(summaryText.includes("去掉前导零"), `missing stripped-zero reason: ${summaryText}`);
  assert.ok(summaryText.includes("括号被剥离"), `missing stripped-brackets reason: ${summaryText}`);
  assert.ok(summaryText.includes("AI 翻译为英文"), `missing english-translation reason: ${summaryText}`);
  assert.ok(summaryText.includes("Markdown 样式包裹"), `missing markdown reason: ${summaryText}`);
  await shot(page, "04-restore-ai-rewrite-tolerance.png");

  await page.getByTestId("restore-fuzzy-summary-confirm-btn").click();
  await page.waitForTimeout(250);
  const confirmedText = await page.locator(".preview-surface").innerText();
  assert.ok(confirmedText.includes("华东能源集团有限公司"), "〔企1〕 must restore");
  assert.ok(confirmedText.includes("华东能源"), "bare 企01a must restore");
  assert.ok(confirmedText.includes("明远机电设备有限公司"), "[Company 02] must restore");
  assert.ok(confirmedText.includes("海湾二期风电项目"), "〔**项01**〕 must restore");
  assert.ok(confirmedText.includes("4850.5"), "【金1】 must restore");

  // 5. 词库别名关联预览 + 偏好设置「脱敏与还原」新配置项
  await page.getByRole("button", { name: "词库" }).click();
  await page.getByTestId("dict-alias-link-preview").first().waitFor({ state: "visible" });
  const aliasPreviewText = await page.getByTestId("dict-alias-link-preview").first().innerText();
  assert.ok(aliasPreviewText.includes("〔企01〕 / 〔企01a〕"), `unexpected dict alias preview: ${aliasPreviewText}`);

  await page.getByRole("button", { name: "设置" }).click();
  await page.getByTestId("settings-nav-rules").click();
  await page.getByTestId("redaction-mode-setting").waitFor({ state: "visible" });
  await page.getByTestId("amount-scale-setting").waitFor({ state: "visible" });
  await page.getByTestId("link-alias-tokens-setting").waitFor({ state: "visible" });
  await shot(page, "05-dict-alias-link-and-settings.png");
  await page.keyboard.press("Escape");

  // 6. L2 规则深度补全验证：新建纯文本输入覆盖全部新规则 + 展开「网址技术」菜单开启公网 IPv4
  await page.getByRole("button", { name: "批量脱敏" }).click();
  await page.getByRole("button", { name: "+ 空白" }).click();
  await page.waitForTimeout(150);
  const fakeAliyun = ["LTAI", "5t9xK8mN2pQ4rS6vW8yZ"].join("");
  const fakeTencent = ["AKID", "00001111222233334444555566667777"].join("");
  const srcArea = page.getByTestId("redact-source-textarea");
  await srcArea.fill(
    [
      "联系手机：138-1234-5678，座机：0571-88886666，热线：400-800-1234",
      "老身份证：330106850615211，护照：E45821903，港澳通行证：H12345678，台胞证：12345678",
      "对公账号：33001616735053012899（普通编号 2026081500012349 不误伤）",
      `阿里云：${fakeAliyun}，腾讯云：${fakeTencent}`,
      "数据库：postgres://admin:S3cr3tPass!@10.0.1.15:5432/prod_db",
      "飞书机器人：https://open.feishu.cn/open-apis/bot/v2/hook/9a8b7c6d-1234-4321-abcd-ef0123456789",
      "JWT：eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOjEwMDg2fQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6y",
      "IPv6：2408:8207:1a2b::1（时间 12:30:00 保留），公网 IP：43.156.59.156（版本号 v2.1.0.3 保留）",
    ].join("\n")
  );
  await page.waitForTimeout(300);

  // 打开「网址技术」下拉菜单并勾选「公网 IPv4」
  await page.getByTestId("rule-group-tech").locator(".rule-group-trigger").click();
  await page.getByTestId("rule-publicIp").locator('input[type="checkbox"]').check();
  await page.waitForTimeout(300);

  const l2Preview = await page.locator(".preview-surface").innerText();
  for (const hidden of [
    "138-1234-5678",
    "0571-88886666",
    "400-800-1234",
    "330106850615211",
    "E45821903",
    "H12345678",
    "33001616735053012899",
    fakeAliyun,
    fakeTencent,
    "S3cr3tPass!",
    "9a8b7c6d-1234-4321-abcd-ef0123456789",
    "eyJhbGciOiJIUzI1NiJ9",
    "2408:8207:1a2b::1",
    "43.156.59.156",
  ]) {
    assert.ok(!l2Preview.includes(hidden), `L2 must redact ${hidden}, got:\n${l2Preview}`);
  }
  assert.ok(l2Preview.includes("2026081500012349"), "plain order id must not be redacted");
  assert.ok(l2Preview.includes("12:30:00"), "time must not be redacted as IPv6");
  assert.ok(l2Preview.includes("v2.1.0.3"), "version number must not be redacted as public IP");
  await shot(page, "06-l2-deep-rules-dropdown-and-hits.png");

  assert.equal(pageErrors.length, 0, `unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("ALL 6 AI-COLLAB ENHANCEMENT E2E CHECKS PASSED.");
} finally {
  await browser.close();
  vite.kill();
}
