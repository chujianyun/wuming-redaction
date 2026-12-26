// Word 脱敏范围补齐与导出文件名脱敏 E2E 验证
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1448);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261217-word-scope-and-filename"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const BASE_SETTINGS = {
  version: 1,
  acceptedDisclaimerVersion: 1,
  onboardingCompleted: true,
  themeMode: "light",
  scrubOfficeMetadata: true,
  redactExportFilename: true,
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
  vite.stderr.on("data", (b) => {
    const s = b.toString();
    if (s.includes("Error")) reject(new Error(s));
  });
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const pageErrors = [];

try {
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.addInitScript(
    ([key, val]) => {
      localStorage.setItem(key, val);
    },
    [SETTINGS_KEY, JSON.stringify(BASE_SETTINGS)]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  const loadDemoBtn = page.getByRole("button", { name: "加载示例文档" });
  if (await loadDemoBtn.isVisible()) {
    await loadDemoBtn.click();
  }
  await page.locator(".queue-item").first().waitFor({ state: "visible" });
  // 等脱敏结果出来再打开导出弹窗，否则文件名还没算好
  await page.waitForSelector(".preview-surface .tok");

  // 1. 打开批量导出弹框，验证文件名自动脱敏、原名对照、批次目录跟随、元数据明细
  await page.getByRole("button", { name: /批量脱敏导出/ }).click();
  await page.getByTestId("filename-redact-box").waitFor({ state: "visible" });

  // 文件名后面还有一枚「纯文本 .docx」格式标签（v0.3.65，反馈 #86），这里只读文件名本身
  const fileName = (id) => page.getByTestId(`export-output-name-${id}`).locator("> span").first().textContent();
  const d1Out = (await fileName("d1"))?.trim() ?? "";
  const d1Orig = (await page.getByTestId("export-orig-name-d1").textContent())?.trim() ?? "";
  assert.match(d1Out, /^〔项\d+[a-z]?〕补充投资请示_已脱敏\.docx$/, `unexpected d1Out: ${d1Out}`);
  assert.match(d1Orig, /海湾二期补充投资请示\.docx/, `unexpected d1Orig: ${d1Orig}`);

  const d2Out = (await fileName("d2"))?.trim() ?? "";
  assert.equal(d2Out, "设备采购与供应商台账_已脱敏.xlsx");
  assert.equal(await page.getByTestId("export-orig-name-d2").count(), 0);

  const batchPreview =
    (await page.getByTestId("export-batch-dir-preview").textContent())?.trim() ?? "";
  assert.match(batchPreview, /〔项\d+[a-z]?〕补充投资请示/, `batch dir should follow redacted stem: ${batchPreview}`);

  await page.getByTestId("metadata-detail-toggle").click();
  const detailText =
    (await page.getByTestId("metadata-detail-panel").textContent())?.trim() ?? "";
  assert.match(detailText, /文档属性/);
  assert.match(detailText, /批注与修订/);

  // 2. 关闭文件名脱敏 -> 出现敏感词提醒 + 就地重命名
  await page.getByTestId("redact-filename-toggle").click();
  const warnText =
    (await page.getByTestId("filename-sensitive-warning").textContent())?.trim() ?? "";
  assert.match(warnText, /其中 1 个文件名含敏感词/);
  assert.equal(
    (await fileName("d1"))?.trim(),
    "海湾二期补充投资请示_已脱敏.docx"
  );

  await page.getByTestId("export-rename-btn-d2").click();
  await page.getByTestId("export-rename-input-d2").fill("供应商台账_对外脱敏版");
  await page.getByTestId("export-rename-save-d2").click();
  assert.match(
    (await fileName("d2")) ?? "",
    /供应商台账_对外脱敏版_已脱敏\.xlsx/
  );
  await page.getByTestId("export-rename-reset-d2").click();
  assert.equal(
    (await fileName("d2"))?.trim(),
    "设备采购与供应商台账_已脱敏.xlsx"
  );

  // 3. 重新开启文件名脱敏 -> 去批量还原演示 -> 验证还原文件名绿色预览
  await page.getByTestId("redact-filename-toggle").click();
  await page.getByRole("button", { name: "去批量还原演示" }).click();
  const restorePreview =
    (await page.getByTestId("restore-filename-preview-r_d1").textContent())?.trim() ?? "";
  assert.match(restorePreview, /还原为：海湾二期.*补充投资请示_已还原\.docx/);

  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS: word scope & filename redaction E2E verified");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
