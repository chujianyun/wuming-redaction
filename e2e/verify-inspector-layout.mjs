// Verify Token Inspector & Suspect Inspector anchored positioning and two-row action layout.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1439);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT_DIR = path.resolve(outDir("inspector-layout"));
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

fs.mkdirSync(OUT_DIR, { recursive: true });

async function startVite() {
  const proc = spawn(
    path.resolve("node_modules/.bin/vite"),
    ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
    { stdio: "ignore" }
  );
  for (let i = 0; i < 60; i += 1) {
    if (proc.exitCode !== null) throw new Error(`Vite exited with code ${proc.exitCode}`);
    try {
      if ((await fetch(URL)).ok) return proc;
    } catch {
      // waiting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  proc.kill();
  throw new Error("Vite startup timeout");
}

const SAMPLE_TEXT = [
  "工具对应的压缩包文件为：word_format.zip",
  "先解压，得到 word_format.exe 文件（双击打开即可使用）",
  "",
  "使用环境：",
  "此小软件是针对 windows 系统开发，无需网络，本地即可运行，文档不需上传，支持杀毒软件查杀，安全可靠。",
  "项目联系单位：杭州云启科技有限公司，联系人张总，手机号 13812345678，邮箱 zhang@yunqi.com。",
  "微软在 2020年1月14日 停止更新漏洞补丁，2023年1月10日 正式停用。",
  "",
  "注意事项：",
  "1. 配合公众号发布的文章一起观看 + 附带的测试文档进行测试，了解工具的工作流程。",
  "2. 目前工具调整的文档是针对 .docx 文档，旧版本的 .doc 文档请先另存为转换成 .docx 文档。",
  "3. 场景不同，会有不同需求，如有不足之处请谅解。",
  "4. 补充说明行 A：本地脱敏不上传任何原文到外部服务器。",
  "5. 补充说明行 B：支持多文档共享映射表，确保同一实体在多份文件中编号一致。",
  "6. 补充说明行 C：支持一键还原脱敏后的文档。",
  "7. 补充说明行 D：点击占位符可核对原文并加入白名单或存入词库。",
  "8. 补充说明行 E：底部边界测试联系单位 杭州云启科技有限公司，电话 13812345678。",
].join("\n");

const vite = await startVite();
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const context = await browser.newContext({
    viewport: { width: 1320, height: 820 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  await page.addInitScript(() => {
    localStorage.setItem(
      "wuming_redaction_settings_v1",
      JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true })
    );
  });

  await page.goto(URL, { waitUntil: "networkidle" });
  await page.locator('[data-testid="load-sample-docs-btn"]').click();
  await page.waitForTimeout(350);

  // 0. Check model-source token two-row layout on the default sample doc (which has model tokens)
  const sampleModelTok = page.locator(".preview-surface .tok.source-model").first();
  if ((await sampleModelTok.count()) > 0) {
    await sampleModelTok.click();
    await page.waitForTimeout(150);
    const inspector0 = page.locator(".token-inspector");
    await inspector0.waitFor({ state: "visible" });
    const catSelect = inspector0.locator('[data-testid="inspector-cat-select"]');
    const saveBtn = inspector0.locator('[data-testid="inspector-save-dict-btn"]');
    const closeBtn0 = inspector0.locator("button", { hasText: "关闭" });
    const wlBtn0 = inspector0.locator("button", { hasText: "加入白名单" });
    const catBox = await catSelect.boundingBox();
    const saveBox = await saveBtn.boundingBox();
    const closeBox0 = await closeBtn0.boundingBox();
    const wlBox0 = await wlBtn0.boundingBox();
    assert.ok(catBox && saveBox && closeBox0 && wlBox0, "model inspector controls should be visible");
    assert.ok(Math.abs(catBox.y - saveBox.y) < 4, "分类下拉框 and 存为词库 should be on the same row");
    assert.ok(saveBox.x > catBox.x, "存为词库 should be to the right of 分类下拉框");
    assert.ok(wlBox0.y > saveBox.y + 12, "加入白名单 should be on the second row below 存为词库");
    // v0.3.32（反馈 #17/#19）定的顺序：本次忽略 → 加入白名单 → 关闭
    assert.ok(closeBox0.x > wlBox0.x, "关闭 should be to the right of 加入白名单");
    console.log("PASS 0. Model token primary/secondary two-row layout verified");
    await page.screenshot({ path: path.join(OUT_DIR, "00-model-two-row-anchored.png") });
  }

  await page.locator(".queue-item").filter({ hasText: ".txt" }).first().click();
  const editor = page.locator('[data-testid="redact-source-textarea"]');
  await editor.fill(SAMPLE_TEXT);
  await page.waitForTimeout(350);

  // 1. Click a top/mid token -> inspector anchors just below token (not fixed at bottom-right)
  const firstTok = page.locator(".preview-surface .tok").first();
  await firstTok.waitFor({ state: "visible" });
  await firstTok.click();
  await page.waitForTimeout(150);

  const inspector = page.locator(".token-inspector");
  await inspector.waitFor({ state: "visible" });
  assert.equal(await inspector.evaluate((el) => el.classList.contains("anchored")), true, "inspector should have .anchored class");

  const tokBox = await firstTok.boundingBox();
  const cardBox = await inspector.boundingBox();
  assert.ok(tokBox && cardBox, "bounding boxes should exist");

  const verticalGap = cardBox.y - (tokBox.y + tokBox.height);
  assert.ok(
    verticalGap >= 0 && verticalGap <= 20,
    `expected inspector directly below clicked token (0..20px), got ${verticalGap.toFixed(1)}px`
  );
  console.log(`PASS 1. Token inspector anchored directly below token (gap=${verticalGap.toFixed(1)}px)`);
  await page.screenshot({ path: path.join(OUT_DIR, "01-token-anchored-below.png") });

  // 2. Verify secondary row layout (加入白名单 on left of 关闭)
  const closeBtn = inspector.locator("button", { hasText: "关闭" });
  const whitelistBtn = inspector.locator("button", { hasText: "加入白名单" });
  const closeBox = await closeBtn.boundingBox();
  const wlBox = await whitelistBtn.boundingBox();
  assert.ok(closeBox && wlBox, "close and whitelist buttons should be visible");
  assert.ok(Math.abs(closeBox.y - wlBox.y) < 4, "关闭 and 加入白名单 should be on the same row");
  assert.ok(closeBox.x > wlBox.x, "关闭 should be to the right of 加入白名单");
  console.log("PASS 2. Secondary row layout verified (加入白名单 -> 关闭)");

  // 3. Test model-source token (if present in sample docs, switch to a sample or verify primary row via model token)
  // Check if any source-model token exists in current doc; if not, test clicking suspect & bottom token
  const modelTok = page.locator(".preview-surface .tok.source-model").first();
  if ((await modelTok.count()) > 0) {
    await modelTok.click();
    await page.waitForTimeout(150);
    const catSelect = inspector.locator('[data-testid="inspector-cat-select"]');
    const saveBtn = inspector.locator('[data-testid="inspector-save-dict-btn"]');
    const catBox = await catSelect.boundingBox();
    const saveBox = await saveBtn.boundingBox();
    const wlBox2 = await whitelistBtn.boundingBox();
    assert.ok(catBox && saveBox && wlBox2, "model inspector controls should be visible");
    assert.ok(Math.abs(catBox.y - saveBox.y) < 4, "分类下拉框 and 存为词库 should be on the same row");
    assert.ok(saveBox.x > catBox.x, "存为词库 should be to the right of 分类下拉框");
    assert.ok(wlBox2.y > saveBox.y + 12, "加入白名单 should be on the second row below 存为词库");
    console.log("PASS 3. Model token primary/secondary two-row layout verified");
    await page.screenshot({ path: path.join(OUT_DIR, "02-model-two-row-layout.png") });
  } else {
    console.log("INFO 3. No source-model token in web-only mode; verifying bottom-flip & suspect anchoring");
  }

  // 4. Click bottom-most token -> should flip above if bottom space is tight
  const lastTok = page.locator(".preview-surface .tok").last();
  await lastTok.scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
  await lastTok.click();
  await page.waitForTimeout(150);

  const lastTokBox = await lastTok.boundingBox();
  const lastCardBox = await inspector.boundingBox();
  const paneBox = await page.locator(".preview-surface").locator("..").locator("..").boundingBox();
  assert.ok(lastTokBox && lastCardBox && paneBox, "bottom token and card boxes should exist");
  assert.ok(
    lastCardBox.y + lastCardBox.height <= paneBox.y + paneBox.height + 2,
    "inspector should stay within preview pane bottom boundary"
  );
  console.log(
    `PASS 4. Bottom token inspector stays inside pane (cardBottom=${Math.round(
      lastCardBox.y + lastCardBox.height
    )}, paneBottom=${Math.round(paneBox.y + paneBox.height)})`
  );
  await page.screenshot({ path: path.join(OUT_DIR, "03-bottom-token-anchored.png") });

  // 5. Suspect inspector anchoring
  const suspect = page.locator('[data-testid="suspect"]').first();
  if ((await suspect.count()) > 0) {
    await suspect.scrollIntoViewIfNeeded();
    await suspect.click();
    await page.waitForTimeout(150);
    const suspectCard = page.locator('[data-testid="suspect-inspector"]');
    await suspectCard.waitFor({ state: "visible" });
    assert.equal(
      await suspectCard.evaluate((el) => el.classList.contains("anchored")),
      true,
      "suspect-inspector should also be anchored"
    );
    console.log("PASS 5. Suspect inspector anchored near clicked suspect");
    await page.screenshot({ path: path.join(OUT_DIR, "04-suspect-anchored.png") });
  }

  assert.equal(errors.length, 0, `Unexpected console/page errors: ${errors.join("; ")}`);
  console.log("ALL INSPECTOR LAYOUT CHECKS PASSED");
} finally {
  if (browser) await browser.close();
  vite.kill();
}
