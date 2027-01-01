// Table labels in other cells, verb + kind of place, the export reminder and the restore status bar.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir, useSessionKey } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1496);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = path.resolve(process.env.E2E_SCREENSHOT_DIR || outDir("20261227-tables-places-restore/screenshots"));
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const tableCases = JSON.parse(fs.readFileSync("e2e/fixtures-table-fields.json", "utf8"));
fs.mkdirSync(OUT, { recursive: true });

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { stdio: "ignore" });
for (let i = 0; i < 80; i += 1) {
  try { if ((await fetch(URL)).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 250));
}

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1320, height: 840 }, deviceScaleFactor: 2 })).newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({
    version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true, themeMode: "light",
  })));
  await page.goto(URL, { waitUntil: "networkidle", timeout: 30000 });
  const step = async (name, fn, shot) => {
    await fn();
    if (shot) await page.locator(".toast").waitFor({ state: "hidden" }).catch(() => {});
    if (shot) await page.screenshot({ path: path.join(OUT, shot) });
    console.log(`PASS ${name}`);
  };
  const editor = page.locator('[data-testid="redact-source-textarea"]');
  const preview = page.locator(".preview-surface");
  const hints = page.locator('[data-testid="suspect"]');
  const load = async (text) => { await editor.fill(text); await page.waitForTimeout(250); };
  const tab = (name) => page.locator(".seg-btn", { hasText: name }).click();

  await step("网页规则与桌面版共用同一份表格用例", async () => {
    const failures = await page.evaluate(async (cases) => {
      const { fieldsInGrid, judgeField } = await import("/src/utils/tableFieldRules.ts");
      const bad = [];
      for (const [l, v, want] of cases.values) {
        const layouts = [
          [[l, v]], [[`${l}：`, v]], [[l, "", v]], [[l], [v]],
          [["部门", l, "备注"], ["采购部", v, "正常"]], [["部门", l], ["", ""], ["采购部", v]], [["姓名", "陈岚", l, v]],
        ];
        layouts.forEach((rows, i) => {
          const got = fieldsInGrid(rows).filter((f) => f.label !== "姓名");
          const certain = want === "auto" || (i === 1 && ["微信", "QQ"].includes(l));
          if (got.length !== 1 || got[0].value !== v || judgeField(got[0].label, v).certain !== certain) bad.push([l, v, i, got]);
        });
      }
      for (const rows of cases.untouched) if (fieldsInGrid(rows).length) bad.push([rows, fieldsInGrid(rows)]);
      for (const [rows, want] of cases.grids) {
        const got = fieldsInGrid(rows).map((f) => f.value).sort();
        if (JSON.stringify(got) !== JSON.stringify([...want].sort())) bad.push([rows, got]);
      }
      return bad;
    }, tableCases);
    assert.deepEqual(failures, []);
  });

  await page.locator('[data-testid="load-sample-docs-btn"]').click();
  await page.locator(".queue-item").filter({ hasText: ".txt" }).first().click();

  await step("泛称不动、歧义待确认、真名脱敏", async () => {
    for (const text of ["建成县医院", "建设市级医院", "改造乡级卫生院", "优化县级医院布局", "推动建成县医院", "筹建县中医院", "新建省级医院和市级医院", "今年计划建成县医院", "我县今年建成县中医院", "力争三年内建成县级医院"]) {
      await load(text);
      assert.equal((await preview.innerText()).trim(), text);
      assert.equal(await hints.count(), 0, text);
    }
    for (const text of ["建设镇卫生院", "建设乡政府", "计划建设镇卫生院"]) {
      await load(text);
      assert.equal((await preview.innerText()).trim(), text);
      assert.equal(await hints.count(), 1, text);
    }
    for (const [text, name] of [["前往成县医院", "成县"], ["改造云岭市医院", "云岭"], ["新建永定镇卫生院", "永定"], ["成县建设镇卫生院", "建设"], ["今年计划改造云岭市医院", "云岭"], ["云岭服务区医院", "云岭"], ["云岭市新建县医院", "云岭"], ["云岭建设镇卫生院", "云岭"]]) {
      await load(text);
      assert.ok(!(await preview.innerText()).includes(name), text);
    }
    await load("今年计划建成县医院、建设市级医院、改造乡级卫生院。\n同步改造云岭市医院，前往成县医院调研。\n建设镇卫生院的名称待核实。");
  }, "02-places.png");

  await step("标签和内容分在不同单元格", async () => {
    await load("| 部门 | 昵称 | 微信号 | 联系电话 | 账号 | 工号 |\n| --- | --- | --- | --- | --- | --- |\n| 采购部 | 山川湖海 | wx_chen8866 | 62881234 | 0048213377 | A20231 |\n| 行政部 | 无 | 未提供 | 见附件 | 停用 | 待定 |");
    const text = await preview.innerText();
    for (const v of ["山川湖海", "wx_chen8866", "62881234"]) assert.ok(!text.includes(v), v);
    for (const v of ["0048213377", "A20231", "无", "见附件"]) assert.ok(text.includes(v), v);
    assert.deepEqual(await hints.allInnerTexts(), ["0048213377", "A20231"]);
  }, "01-table.png");

  await step("两行表头、一格多个号码、占比和日期", async () => {
    await load("| 姓名 | 联系方式 | | 昵称 |\n| --- | --- | --- | --- |\n| | 微信号 | 联系电话 | |\n| 陈岚 | wx_chen8866 | 62881234、62887755 | 山川湖海 |\n| 周明 | wx_zhou7712 | 62889900（行政部） | 听雨楼主 |\n\n| 渠道 | 微信 | 抖音号 |\n| --- | --- | --- |\n| 占比 | 0.4567 | 0.5433 |\n| 上线 | 2026-03-01 | 2026-03-15 |\n\n值班电话：010-62881234");
    const text = await preview.innerText();
    for (const v of ["wx_chen8866", "wx_zhou7712", "62881234", "62887755", "山川湖海", "听雨楼主"]) assert.ok(!text.includes(v), `${v}\n${text}`);
    for (const v of ["、", "0.4567", "0.5433"]) assert.ok(text.includes(v), `${v}\n${text}`);
    assert.ok((await hints.allInnerTexts()).includes("62889900（行政部）"));
  }, "13-table-complex.png");

  await step("有待确认内容时，导出弹窗主按钮是「去确认」", async () => {
    await page.locator("button", { hasText: "导出脱敏文件" }).first().click();
    const review = page.locator('[data-testid="export-review-btn"]');
    assert.match(await review.getAttribute("class"), /btn-primary/);
    assert.equal(await page.locator('[data-testid="export-confirm-btn"]').innerText(), "保留原文并导出");
    await page.screenshot({ path: path.join(OUT, "03-export-pending.png") });
    await review.click();
    await page.locator(".export-sheet").waitFor({ state: "hidden" });
  });

  const status = page.locator('[data-testid="restore-status"]');
  const badge = page.locator('[data-testid="restore-tab-badge"]');
  const importText = async (name, text) => {
    await page.getByTestId("restore-file-input").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
    await page.waitForTimeout(400);
  };
  const clearRestore = async () => {
    while (await page.locator(".queue-item .queue-remove").count()) await page.locator(".queue-item .queue-remove").first().click();
    await page.waitForTimeout(200);
  };
  const expectStatus = async (tone, fragment) => {
    const text = await status.innerText();
    assert.ok(text.includes(fragment), text);
    assert.match(await status.getAttribute("class"), new RegExp(`\\b${tone}\\b`), text);
    for (const banned of ["零残留", "放心"]) assert.ok(!(await page.locator(".main-area").innerText()).includes(banned));
  };

  // Keep exactly one document so the key holds known entries.
  await load("甲方代表微信号：wx_chen8866，手机 13812345678。");
  const others = page.locator(".queue-item:not(.active) .queue-remove");
  while (await others.count()) await others.first().click();
  await page.waitForTimeout(400);
  const redacted = (await preview.innerText()).trim();
  const tokens = redacted.match(/〔[^〕]+〕/g);
  assert.equal(tokens.length, 2, redacted);

  await tab("文档还原");
  await clearRestore();
  // v0.3.92 起空队列不显示状态条，由导入区说明下一步。
  await step("还原：没有稿件", async () => {
    assert.match(await page.getByTestId("restore-empty-workspace-box").innerText(), /拖入 AI 返回稿即可开始还原/);
    assert.equal(await status.count(), 0);
    assert.equal(await badge.count(), 0);
  }, "04-restore-empty.png");
  await importText("full.txt", redacted);
  await useSessionKey(page);
  await step("还原：全部还原", async () => {
    assert.equal(await status.count(), 0);
    assert.match(await page.getByTestId("restore-legend").innerText(), /已还原 2/);
    assert.equal(await badge.innerText(), "已还原");
  }, "05-restore-done.png");
  await clearRestore();
  await importText("partial.txt", `甲方代表微信号：${tokens[0]}，手机请另询。`);
  await step("还原：部分内容没找到", async () => {
    await expectStatus("warn", "已还原 1 处，钥匙中另有 1 项未在稿件中出现");
    assert.match(await status.locator("span").first().getAttribute("title"), /13812345678/);
  }, "06-restore-partial.png");
  await clearRestore();
  await importText("other.txt", "启明智联科技有限公司由林致远签署。");
  await step("还原：钥匙不匹配", () => expectStatus("warn", "这把钥匙没有匹配到任何内容"), "07-restore-wrong-key.png");

  await tab("文档脱敏");
  await clearRestore();
  await page.waitForTimeout(400);
  await tab("文档还原");
  await page.reload({ waitUntil: "networkidle" });
  for (let i = 0; i < 9 && (await page.locator(".queue-item .queue-remove").count()); i += 1) await page.locator(".queue-item .queue-remove").first().click();
  await tab("文档还原");
  await clearRestore();
  await importText("fake.txt", "启明智联科技有限公司由林致远签署。");
  await step("还原：没有钥匙的仿真稿", async () => {
    await expectStatus("neutral", "还没载入钥匙，载入后才能还原和导出。");
    assert.equal(await badge.innerText(), "未载入钥匙");
  }, "08-restore-no-key.png");
  await clearRestore();
  await importText("marks.txt", "甲方：〔企99〕，联系人：〔人99〕");
  await step("还原：没有钥匙的占位稿", () => expectStatus("warn", "有 2 处标记还没还原，请导入对应的钥匙"), "09-restore-no-key-marks.png");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  vite.kill();
}
