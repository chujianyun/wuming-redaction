// 方案 B 专项验证：反馈支持上传相关文档（按需展开、条件必选隐私确认、.wmap/超限/格式拦截、Multipart 提交、拖放防透传）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1438);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEY = "wuming_redaction_settings_v1";
const BASE = { version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true };

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wuming-fb-doc-e2e-"));
const docxFile = path.join(tmpDir, "合同表格复现_已脱敏.docx");
const txtFile = path.join(tmpDir, "脱敏排查说明.txt");
const pdfFile = path.join(tmpDir, "第三份文档.pdf");
const wmapFile = path.join(tmpDir, "还原钥匙.wmap");
const htmlFile = path.join(tmpDir, "malicious.html");
const bigFile = path.join(tmpDir, "超大样例.pdf");

fs.writeFileSync(docxFile, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("mock-docx")]));
fs.writeFileSync(txtFile, "脱敏排查样例文本", "utf-8");
fs.writeFileSync(pdfFile, "%PDF-1.7\n%%EOF\n", "utf-8");
fs.writeFileSync(wmapFile, '{"version":2}', "utf-8");
fs.writeFileSync(htmlFile, "<script>alert(1)</script>", "utf-8");
fs.writeFileSync(bigFile, Buffer.alloc(10 * 1024 * 1024 + 64, 0x41));

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const pageErrors = [];

try {
  const context = await browser.newContext({ viewport: { width: 1320, height: 800 } });
  const page = await context.newPage();
  const captured = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await context.route(
    (url) => url.hostname !== "127.0.0.1" && url.protocol.startsWith("http"),
    async (route) => {
      const req = route.request();
      captured.push({
        url: req.url(),
        contentType: req.headers()["content-type"] || "",
        siteId: req.headers()["x-site-id"] || "",
        bodyText: req.postDataBuffer()?.toString("utf-8") || "",
      });
      await route.fulfill({
        status: 201,
        headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" },
        json: { ok: true, id: 108, screenshots: 0, attachments: 2 },
      });
    }
  );

  await page.addInitScript(
    ([key, value]) => localStorage.getItem(key) ?? localStorage.setItem(key, value),
    [KEY, JSON.stringify(BASE)]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });

  // 记录打开反馈弹窗前脱敏队列文档数，用于验证拖放防透传
  const docsBefore = await page.locator(".queue-item").count();

  await page.getByTestId("help-menu-btn").click();
  await page.getByTestId("feedback-btn").click();
  const dialog = page.getByRole("dialog", { name: "问题反馈" });
  await dialog.waitFor();

  // 1. 初始态：未选文档时折叠为单行入口，无隐私确认卡片，文案已修正为文档脱敏语境
  await dialog.getByTestId("feedback-doc-add-bar").waitFor();
  assert.equal(await dialog.getByTestId("feedback-doc-privacy-card").count(), 0);
  const shotHint = await dialog.getByTestId("feedback-privacy-hint").innerText();
  assert.ok(shotHint.includes("未脱敏文档原文"), shotHint);
  assert.ok(!shotHint.includes("聊天记录"), shotHint);

  // 2. 拦截测试：.wmap / .html / 超 10MB 均不加入列表并给出清晰提示
  const docInput = dialog.getByTestId("feedback-doc-input");
  await docInput.setInputFiles(wmapFile);
  assert.ok((await dialog.getByTestId("feedback-error").innerText()).includes(".wmap"));
  assert.equal(await dialog.getByTestId("feedback-doc-item").count(), 0);

  await docInput.setInputFiles(htmlFile);
  assert.ok((await dialog.getByTestId("feedback-error").innerText()).includes("暂不支持"));
  assert.equal(await dialog.getByTestId("feedback-doc-item").count(), 0);

  await docInput.setInputFiles(bigFile);
  assert.ok((await dialog.getByTestId("feedback-error").innerText()).includes("10MB"));
  assert.equal(await dialog.getByTestId("feedback-doc-item").count(), 0);

  // 3. 拖放防透传测试：向弹窗内派发 drop 文件，文件应进入反馈文档区且背后脱敏队列不变
  await dialog.evaluate(() => {
    const dt = new DataTransfer();
    const f = new File(["脱敏样例"], "拖拽复现样例.txt", { type: "text/plain" });
    dt.items.add(f);
    const bar = document.querySelector('[data-testid="feedback-doc-add-bar"]');
    bar.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await dialog.getByTestId("feedback-doc-list").waitFor();
  assert.equal(await dialog.getByTestId("feedback-doc-item").count(), 1);
  assert.equal(await page.locator(".queue-item").count(), docsBefore, "拖入反馈弹窗的文件不得透传进脱敏队列");

  // 4. 移除全部文档后，自动收回隐私确认卡片并恢复单行轻入口
  await dialog.getByRole("button", { name: /移除文档/ }).click();
  await dialog.getByTestId("feedback-doc-add-bar").waitFor();
  assert.equal(await dialog.getByTestId("feedback-doc-privacy-card").count(), 0);

  // 5. 添加 2 份合法文档，再尝试第 3 份被拦截；未勾选隐私确认禁止提交，勾选后以 multipart/form-data 提交
  await dialog.locator("textarea").fill("请排查表格列宽转换问题，附带已脱敏复现样例。");
  await docInput.setInputFiles([docxFile, txtFile]);
  await dialog.getByTestId("feedback-doc-privacy-card").waitFor();
  assert.equal(await dialog.getByTestId("feedback-doc-item").count(), 2);

  const submitBtn = dialog.getByRole("button", { name: "提交", exact: true });
  assert.equal(await submitBtn.isDisabled(), true, "未勾选隐私确认前应禁用提交按钮");
  await dialog.getByTestId("feedback-privacy-gate-hint").waitFor();

  await docInput.setInputFiles(pdfFile);
  assert.ok((await dialog.getByTestId("feedback-error").innerText()).includes("最多附带 2 个"));

  await dialog.getByTestId("feedback-doc-privacy-checkbox").check();
  assert.equal(await submitBtn.isDisabled(), false, "勾选隐私确认后应允许提交");

  await submitBtn.click();
  await dialog.waitFor({ state: "detached" });

  assert.equal(captured.length, 1);
  assert.ok(captured[0].contentType.includes("multipart/form-data"), captured[0].contentType);
  assert.equal(captured[0].siteId, "redaction");
  assert.ok(captured[0].bodyText.includes('name="payload"'));
  assert.ok(captured[0].bodyText.includes('name="attachments"'));
  assert.ok(captured[0].bodyText.includes("合同表格复现_已脱敏.docx"));
  assert.ok(captured[0].bodyText.includes("脱敏排查说明.txt"));

  assert.deepEqual(pageErrors, []);
  console.log("PASS 方案 B 全链路 E2E 验证通过（含拖放防透传、格式/大小/wmap拦截、条件隐私确认、Multipart 提交）");
  await context.close();
} finally {
  await browser.close();
  vite.kill();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
