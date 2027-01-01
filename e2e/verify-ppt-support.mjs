// PPT / WPS 演示稿支持与图片文字不打码高亮说明端到端验收。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1439);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261215-ppt-dps-support")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEY = "wuming_redaction_settings_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const PPT_INJECT_ITEMS = `
  {
    id: "ppt-demo-1",
    name: "2026年Q4重点项目汇报.pptx",
    ext: "pptx",
    sourcePath: "/Users/demo/2026年Q4重点项目汇报.pptx",
    selected: true,
    warning: "仅处理幻灯片可选中文字，幻灯片里图片/截图内的文字不会做打码处理；导出时按原 XML 结构安全替换。",
    content: \`【第 1 页】
华东能源集团有限公司 2026 年 Q4 重点项目汇报
汇报人：李明华，联系电话 13812345678

【第 2 页】
海湾二期风电项目追加预算 4850.5 万元，由明远机电设备有限公司供货。

【第 1 页备注】
内部备注：会后联系 liminghua@huadong-energy.cn 确认终稿。\`,
  },
  {
    id: "dps-demo-2",
    name: "客户方案宣讲稿.dps",
    ext: "dps",
    sourcePath: "/Users/demo/客户方案宣讲稿.dps",
    selected: true,
    warning: "幻灯片里图片/截图内的文字不会做打码处理；.dps 脱敏后将导出为 .pptx。",
    content: \`【第 1 页】
星河电力工程局 合作推进方案
对接人：王志强，手机 13987654321\`,
  },
`;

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
const errors = [];

try {
  for (const [colorScheme, filePrefix] of [
    ["light", "01-ppt-notice-light"],
    ["dark", "02-ppt-notice-dark"],
  ]) {
    const context = await browser.newContext({
      viewport: { width: 1360, height: 820 },
      deviceScaleFactor: 2,
      colorScheme,
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

    await page.route("**/src/seedData.ts*", async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      const patched = body.replace(
        /export const INITIAL_DOCS(?::[^=]+)?\s*=\s*\[/,
        `export const INITIAL_DOCS = [${PPT_INJECT_ITEMS}`
      );
      await route.fulfill({ response, body: patched });
    });

    await page.addInitScript(
      ([key, value]) => localStorage.getItem(key) ?? localStorage.setItem(key, value),
      [KEY, JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true })]
    );

    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });

    // Check dropzone text mentions pptx/ppt/dps
    const dropzoneText = await page.locator(".dropzone").textContent();
    assert.ok(
      dropzoneText?.includes(".pptx") && dropzoneText?.includes(".dps"),
      `dropzone should mention .pptx and .dps: ${dropzoneText}`
    );

    // Load sample docs (with injected .pptx and .dps)
    await page.locator('[data-testid="load-sample-docs-btn"]').click();
    await page.waitForSelector('[data-testid="ppt-queue-image-notice"]');
    await page.waitForSelector('[data-testid="ppt-image-notice-bar"]');
    await page.waitForTimeout(350);

    // Verify both .pptx and .dps queue items show the highlighted image-text notice
    const queueNotices = await page.locator('[data-testid="ppt-queue-image-notice"]').allTextContents();
    assert.equal(queueNotices.length, 2, `expected 2 ppt queue notices, got ${queueNotices.length}`);
    for (const text of queueNotices) {
      assert.ok(
        text.includes("幻灯片里图片/截图内的文字不会做打码处理"),
        `unexpected queue notice text: ${text}`
      );
    }

    // Verify top highlight bar for active .pptx doc
    const topNoticeText = await page.locator('[data-testid="ppt-image-notice-bar"]').textContent();
    assert.ok(
      topNoticeText?.includes("幻灯片里图片/截图内的文字不会做打码处理"),
      `unexpected top notice text: ${topNoticeText}`
    );

    // Verify redaction tokens were generated for slide body and speaker notes
    const previewText = await page.locator(".preview-surface").textContent();
    assert.ok(previewText?.includes("〔企01〕"), "company should be redacted in preview");
    assert.ok(previewText?.includes("〔人01〕"), "person should be redacted in preview");
    assert.ok(!previewText?.includes("13812345678"), "phone should be redacted in preview");
    assert.ok(!previewText?.includes("liminghua@huadong-energy.cn"), "email in speaker notes should be redacted");

    await page.screenshot({ path: path.join(OUT_DIR, `${filePrefix}-pptx.png`) });

    // Switch to .dps file and verify its notice bar as well
    await page.locator(".queue-item", { hasText: "客户方案宣讲稿.dps" }).click();
    await page.waitForTimeout(250);
    const dpsNoticeText = await page.locator('[data-testid="ppt-image-notice-bar"]').textContent();
    assert.ok(
      dpsNoticeText?.includes("图片里的文字不会脱敏") && dpsNoticeText?.includes("存为 .pptx"),
      `unexpected dps notice text: ${dpsNoticeText}`
    );
    if (colorScheme === "light") {
      await page.screenshot({ path: path.join(OUT_DIR, `03-dps-notice-light.png`) });
    }

    console.log(`PASS ${colorScheme}: .pptx & .dps queue notices, top highlight bar, and redaction verified`);
    await context.close();
  }

  assert.equal(errors.length, 0, `unexpected console/page errors: ${errors.join("; ")}`);
} finally {
  await browser.close();
  vite.kill();
}
