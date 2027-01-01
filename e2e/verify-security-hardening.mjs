// 安全止血包 E2E 自动化验证与截图脚本：
// 1. 偏好设置 → 安全与数据：默认「纯内存模式 · 零落盘」、支持切换「本地加密留存剪贴板历史」与「立即清空历史」、支持「导出后自动执行零残留反向自检」开关
// 2. 导出脱敏文件：完成后不落盘明文历史，自动执行零残留自检，在状态栏与安全白盒展示「0 残留」并可打开完整自检报告弹窗 & 导出自检凭证
// 3. 本地安全白盒 & 真·阅后即焚：展示磁盘明文历史 0 条、ONNX 缓存与最近导出自检，点击「阅后即焚」后全链路清零
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1441);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261219-security-hardening")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const HISTORY_KEY = "wuming_redaction_mapping_history_v1";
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
  const context = await browser.newContext({ viewport: { width: 1360, height: 840 } });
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

  // Step 1: 打开偏好设置 → 安全与数据，校验默认纯内存零落盘 & 零残留自检开关
  await page.getByRole("button", { name: "设置" }).click();
  await page.getByTestId("settings-nav-security").click();
  await page.getByTestId("mapping-history-storage-setting").waitFor({ state: "visible" });

  const modeBadge = await page.getByTestId("mapping-history-mode-badge").innerText();
  assert.ok(modeBadge.includes("纯内存"), `expected memory-only badge, got: ${modeBadge}`);
  assert.equal(await page.getByTestId("post-export-audit-toggle").isChecked(), true);
  await shot(page, "01-security-settings-memory-only.png");

  // 切换到本地加密留存再切回纯内存，验证持久化与清理
  await page.getByTestId("history-mode-encrypted-local").click();
  const encBadge = await page.getByTestId("mapping-history-mode-badge").innerText();
  assert.ok(encBadge.includes("AES-256-GCM"), `expected encrypted badge, got: ${encBadge}`);
  await page.getByTestId("history-mode-memory-only").click();
  await page.getByTestId("clear-mapping-history-btn").click();
  await page.keyboard.press("Escape");

  // Step 2: 导入示例文档并触发导出脱敏文件 + 零残留自检
  await page.getByTestId("empty-load-sample-btn").click();
  await page.locator(".queue-item").first().waitFor({ state: "visible" });
  await page.locator(".preview-surface .tok").first().waitFor();
  const docCount = await page.locator(".queue-item").count();

  const selectedCount = await page.locator(".queue-item input:checked").count();
  assert.equal(selectedCount, 3);
  await page.getByRole("button", { name: /导出脱敏文件/ }).click();
  const exportSheet = page.locator(".export-sheet");
  await exportSheet.waitFor({ state: "visible" });
  await shot(page, "02-export-sheet-hardened.png");

  const wmapCb = exportSheet.locator("label", { hasText: ".wmap" }).locator('input[type="checkbox"]');
  if (await wmapCb.isChecked()) {
    await wmapCb.uncheck();
  }
  await exportSheet.getByTestId("export-confirm-btn").click();
  await exportSheet.waitFor({ state: "detached" });

  // 验证导出后不落盘明文历史（localStorage 中无 mapping_history）
  const persistedHistory = await page.evaluate((k) => localStorage.getItem(k), HISTORY_KEY);
  assert.equal(persistedHistory, null, "文档批量导出不得在本地写入历史映射");

  // 导出份数在提示中，自检结论和实际扫描部件数在状态栏。
  assert.equal(await page.getByTestId("toast").locator("> span").innerText(), `已导出 ${selectedCount} 份脱敏稿`);
  const statusAuditBtn = page.getByTestId("status-audit-btn");
  await statusAuditBtn.waitFor({ state: "visible" });
  assert.equal(await statusAuditBtn.innerText(), "零残留通过");
  assert.match(await statusAuditBtn.getAttribute("title"), /零残留反向自检通过（已扫描 [1-9]\d* 个内部部件）/);

  // Step 3: 打开零残留反向自检报告弹窗并截图
  await statusAuditBtn.click();
  const auditModal = page.getByTestId("export-audit-modal");
  await auditModal.waitFor({ state: "visible" });
  assert.equal((await page.getByTestId("audit-residual-count").innerText()).trim(), "0");
  assert.equal(await page.getByTestId("audit-file-table").locator("tbody tr").count(), selectedCount);
  await shot(page, "03-export-audit-report-modal.png");

  await page.getByTestId("audit-export-md-btn").click();
  await page.getByTestId("toast").filter({ hasText: /已导出零残留自检凭证：.+\.md/ }).waitFor();
  await page.keyboard.press("Escape");
  await auditModal.waitFor({ state: "detached" });

  // Step 4: 打开本地安全白盒，核验 0 明文历史、ONNX 缓存与最近导出自检状态
  await page.getByTestId("security-whitebox-trigger").click();
  const whitebox = page.getByTestId("security-whitebox-popover");
  await whitebox.waitFor({ state: "visible" });
  assert.ok((await page.getByTestId("security-disk-history-status").innerText()).includes("0 条"));
  assert.ok((await page.getByTestId("security-last-audit-status").innerText()).includes("0 残留"));
  assert.match(await page.getByTestId("security-session-mappings").innerText(), /^[1-9]\d* 条/);
  await shot(page, "04-security-whitebox-audit-status.png");
  await page.keyboard.press("Escape");

  // Step 5: 执行「真·阅后即焚」，核验队列、映射、自检状态全部清零
  const burn = page.getByTestId("burn-session-btn");
  assert.equal(await burn.innerText(), "阅后即焚");
  await burn.click();
  assert.equal(await burn.getAttribute("data-armed"), "true");
  assert.equal(await burn.innerText(), "确认清空？");
  assert.equal(await page.locator(".queue-item").count(), docCount);
  assert.ok(await statusAuditBtn.isVisible());
  await burn.click();
  await page.getByTestId("empty-load-sample-btn").waitFor();
  assert.equal(await page.locator(".queue-item").count(), 0);
  assert.equal(await statusAuditBtn.count(), 0);
  const burnToast = await page.getByTestId("toast").innerText();
  assert.ok(burnToast.includes("已清空会话与内存映射"), `unexpected burn toast: ${burnToast}`);

  await page.getByTestId("security-whitebox-trigger").click();
  await whitebox.waitFor({ state: "visible" });
  assert.ok((await page.getByTestId("security-session-mappings").innerText()).startsWith("0 条"));
  assert.equal((await page.getByTestId("security-last-audit-status").innerText()).trim(), "尚无记录");
  assert.equal(await page.getByTestId("security-onnx-cache-count").innerText(), "0 篇（内存中）");
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), HISTORY_KEY), null);
  await shot(page, "05-after-true-burn-session.png");

  assert.equal(pageErrors.length, 0, `unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS security-hardening E2E (5 screenshots captured)");
  await context.close();
} finally {
  await browser.close();
  vite.kill();
}
