// Suspect hints: rules mirrored from Rust, deciding per term, and reminders before text leaves the app.
// ENGINE=webkit runs the engine family used by the macOS app; default is Chrome.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright-core";
import { newFromClipboard } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1433);
const URL = `http://127.0.0.1:${PORT}/`;
const ENGINE = process.env.ENGINE || "chromium";
const OUT_DIR = process.env.E2E_SCREENSHOT_DIR || path.resolve("e2e/screenshots/suspects", ENGINE);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const { flagged, untouched, promotedToAutoRedacted = [], flaggedWhenGeneralOrgOff = [] } = JSON.parse(
  fs.readFileSync(path.resolve("e2e/fixtures-suspect-cases.json"), "utf8")
);
fs.mkdirSync(OUT_DIR, { recursive: true });

const CONTRACT = `设备采购补充协议

合同编号：HT-2026-0012
甲方委托杭州云启科技有限公司负责实施，设备报价3200万，另行结算。
现场负责人张总，座机 010-88886666，手机 13812345678。
交货地址：杭州市西湖区文三路388号3号楼。
杭州云启科技有限公司应在收到 3200万 后安排发货，由高级经理审批。`;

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
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  proc.kill();
  throw new Error("Vite startup timeout");
}

const vite = await startVite();
let browser;
try {
  browser =
    ENGINE === "webkit"
      ? await webkit.launch({ executablePath: process.env.WEBKIT_PATH })
      : await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const context = await browser.newContext({
    viewport: { width: 1320, height: 840 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.setItem(
      "wuming_redaction_settings_v1",
      JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true })
    );
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (t) => { window.__clip = t; },
        readText: async () => window.__clip ?? "",
      },
    });
  });
  await page.goto(URL, { waitUntil: "networkidle" });

  const step = async (name, fn, shot) => {
    await fn();
    if (shot) await page.screenshot({ path: path.join(OUT_DIR, shot) });
    console.log(`PASS ${name}`);
  };
  const editor = page.locator('[data-testid="redact-source-textarea"]');
  const preview = page.locator(".preview-surface");
  const hints = page.locator('[data-testid="suspect"]');
  const nav = page.locator('[data-testid="next-low-conf-btn"]');
  const panel = page.locator('[data-testid="suspect-inspector"]');
  const panelTerm = panel.locator(".inspector-orig");
  const settle = () => page.waitForTimeout(200);
  const load = async (text) => {
    await editor.fill(text);
    await settle();
  };

  await page.locator('[data-testid="load-sample-docs-btn"]').click();
  await page.locator(".queue-item").filter({ hasText: ".txt" }).first().click();
  assert.ok(await editor.isEditable());

  await step(`共享用例 ${flagged.length} 条提示、${promotedToAutoRedacted.length} 条升格自动脱敏、${untouched.length} 条不提示`, async () => {
    for (const [text, want] of flagged) {
      await load(text);
      assert.deepEqual(await hints.allInnerTexts(), [want], `${text} / ${await preview.innerText()}`);
    }
    for (const [text, want] of promotedToAutoRedacted) {
      await load(text);
      assert.deepEqual(await hints.allInnerTexts(), [], `promoted should not stay suspect: ${text}`);
      assert.ok(!(await preview.innerText()).includes(want), `promoted should be redacted: ${text}`);
    }
    for (const text of untouched) {
      await load(text);
      assert.deepEqual(await hints.allInnerTexts(), [], text);
    }
    if (flaggedWhenGeneralOrgOff.length > 0) {
      await page.locator('[data-testid="rule-group-org"] .rule-group-trigger').click();
      await page.locator('[data-testid="rule-orgGeneral"] input').uncheck();
      await page.keyboard.press("Escape");
      await settle();
      for (const [text, want] of flaggedWhenGeneralOrgOff) {
        await load(text);
        assert.deepEqual(await hints.allInnerTexts(), [want], `general-org-off fallback: ${text}`);
      }
      await page.locator('[data-testid="rule-group-org"] .rule-group-trigger').click();
      await page.locator('[data-testid="rule-orgGeneral"] input').check();
      await page.keyboard.press("Escape");
      await settle();
    }
  });

  await step("公司名和写明「座机」的号码默认直接脱敏", async () => {
    // 反馈 #41（v0.3.44）与 #78（v0.3.63）
    await load("甲方委托杭州云启科技有限公司负责实施，座机 010-88886666。");
    const text = await preview.innerText();
    assert.ok(!text.includes("云启科技") && !text.includes("010-88886666"), text);
    assert.equal(await hints.count(), 0);
  });

  // 以下核对逐条确认流程：关掉「企业与常见机构」，让公司名回到待确认
  await page.locator('[data-testid="rule-group-org"] .rule-group-trigger').click();
  await page.locator('[data-testid="rule-orgGeneral"] input').uncheck();
  await page.keyboard.press("Escape");

  await step("疑似内容保留原文并高亮，确定的照常脱敏", async () => {
    await load(CONTRACT);
    const text = await preview.innerText();
    // 座机和门牌地址都已改为默认直接脱敏
    for (const v of ["13812345678", "010-88886666", "文三路388号"]) assert.ok(!text.includes(v), v);
    // 7 highlights, 5 distinct terms: repeated ones need one decision.
    assert.deepEqual(await hints.allInnerTexts(), [
      "HT-2026-0012", "杭州云启科技有限公司", "3200万", "张总", "杭州云启科技有限公司", "3200万", "高级经理",
    ]);
    assert.match(await nav.innerText(), /下一处待确认 \(\d+\)/);
  }, "01-hints.png");

  let total;
  await step("逐条确认：脱敏后自动到下一处，同一内容一次处理完", async () => {
    total = Number((await nav.innerText()).match(/(\d+)\)/)[1]);
    await nav.click();
    assert.equal(await panelTerm.innerText(), "HT-2026-0012");
    await page.screenshot({ path: path.join(OUT_DIR, "02-decide.png") });
    await page.locator('[data-testid="suspect-ignore-btn"]').click();
    await settle();
    assert.equal(await panelTerm.innerText(), "杭州云启科技有限公司");
    await page.locator('[data-testid="suspect-redact-btn"]').click();
    await settle();
    const text = await preview.innerText();
    assert.ok(text.includes("HT-2026-0012") && !text.includes("云启科技"));
    assert.equal(await panelTerm.innerText(), "3200万");
    await page.locator('[data-testid="suspect-redact-btn"]').click();
    await settle();
    assert.ok(!(await preview.innerText()).includes("3200万"));
    assert.match(await nav.innerText(), new RegExp(`/${total - 3}\\)|\\(${total - 3}\\)`));
  }, "03-after-decisions.png");

  await step("撤销恢复原文和提示", async () => {
    await page.locator(".toast-action", { hasText: "撤销" }).click();
    await settle();
    assert.ok((await preview.innerText()).includes("3200万"));
    assert.ok((await hints.allInnerTexts()).includes("3200万"));
  });

  await step("永不脱敏写入白名单", async () => {
    if (await panel.isVisible()) {
      await panel.locator('button[aria-label="关闭"]').click();
      await settle();
    }
    await hints.filter({ hasText: "高级经理" }).click();
    assert.match(await panel.innerText(), /可能只是职位/);
    await page.locator('[data-testid="suspect-whitelist-btn"]').click();
    await settle();
    assert.equal(await hints.filter({ hasText: "高级经理" }).count(), 0);
    assert.ok(!(await panel.isVisible()), "直接点开的不会自动跳走");
  });

  await step("关闭「人名」「单位」后，已确认的词仍然脱敏", async () => {
    await hints.filter({ hasText: "3200万" }).first().click();
    await page.locator('[data-testid="suspect-redact-btn"]').click();
    // 「单位」v0.3.45 起是一组选项，点组名整组开关
    const org = page.locator('[data-testid="rule-group-org"] .rule-chip input');
    await page.locator('[data-testid="rule-person"] input').uncheck();
    if (!(await org.isChecked())) await org.click(); // 部分开启时先全开
    await org.uncheck();
    await settle();
    const text = await preview.innerText();
    assert.ok(!text.includes("3200万") && !text.includes("云启科技"), text);
    await page.locator('[data-testid="rule-person"] input').check();
    await org.check();
    await page.locator('[data-testid="rule-group-org"] .rule-group-trigger').click();
    await page.locator('[data-testid="rule-orgGeneral"] input').uncheck();
    await page.keyboard.press("Escape");
    await settle();
  });

  await step("划选疑似内容仍可直接入词库", async () => {
    await hints.filter({ hasText: "张总" }).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await page.locator('[data-testid="preview-selection-popover"]').waitFor();
    await page.evaluate(() => getSelection().removeAllRanges());
  });

  await step("复制时提醒还有几处没脱敏", async () => {
    await page.getByRole("button", { name: "复制当前份" }).click();
    const toast = page.locator(".toast");
    assert.match(await toast.innerText(), /\d+ 处待确认内容未脱敏/);
    assert.ok((await page.evaluate(() => window.__clip)).includes("张总"));
    await page.locator(".toast-action", { hasText: "去确认" }).click();
    await panel.waitFor();
  }, "04-copy-reminder.png");

  await step("导出前提醒并可跳回确认，不拦截导出", async () => {
    await page.getByRole("button", { name: /导出脱敏文件/ }).click();
    const notice = page.locator('[data-testid="export-suspect-notice"]');
    assert.match(await notice.innerText(), /还有 \d+ 处待确认，直接导出会保留原文/);
    await page.screenshot({ path: path.join(OUT_DIR, "05-export-reminder.png") });
    await page.locator('[data-testid="export-review-btn"]').click();
    await panel.waitFor();
    assert.equal(await notice.count(), 0);
  });

  await step("全部处理完后提示消失", async () => {
    // 示例队列还有一份未勾选的文档。疑似原文和已替换的低置信词分别使用自己的检查器。
    assert.equal(await panelTerm.innerText(), "张总");
    assert.match(await page.locator(".queue-item.active").innerText(), /排障记录\.txt/);
    await panel.getByTestId("suspect-ignore-btn").click();
    const token = page.getByTestId("token-inspector");
    await token.waitFor();
    assert.match(await page.locator(".queue-item.active").innerText(), /工程纪要\.docx/);
    assert.equal(await token.locator(".inspector-orig").innerText(), "陈经理");
    assert.equal(await nav.innerText(), "下一处待确认 (1/1)");
    assert.ok(!(await preview.innerText()).includes("陈经理"));
    await token.getByTestId("inspector-ignore-once-btn").click();
    await nav.waitFor({ state: "detached" });
    assert.ok((await preview.innerText()).includes("陈经理"));
    await page.locator(".queue-item").filter({ hasText: "排障记录.txt" }).click();
    await preview.getByText("现场负责人张总", { exact: false }).first().waitFor();
    assert.ok((await preview.innerText()).includes("张总"));
    assert.equal(await hints.count(), 0);
    assert.equal(await nav.count(), 0);
  });

  // 「剪贴板速脱」弹窗在 v0.3.92 并入左侧「从剪贴板新建」，同样的检查改在主工作区做。
  await step("从剪贴板新建：点黄色文字即可脱敏", async () => {
    const burn = page.getByTestId("burn-session-btn");
    await burn.click();
    await burn.click();
    await page.getByTestId("empty-workspace-pane").waitFor();
    await newFromClipboard(page, "合同编号：HT-2026-0077，热线 400-123-4567，手机 13812345678");
    await settle();
    const quick = preview;
    assert.ok(!(await quick.innerText()).includes("400-123-4567"), "热线号码默认直接脱敏");
    assert.ok((await quick.innerText()).includes("HT-2026-0077"));
    assert.deepEqual(await quick.locator(".suspect").allInnerTexts(), ["HT-2026-0077"]);
    assert.equal(await quick.innerText(), "合同编号：HT-2026-0077，热线 〔号01〕，手机 〔号02〕");
    await quick.locator(".suspect").click();
    await page.getByTestId("suspect-redact-btn").click();
    await settle();
    assert.ok(!(await quick.innerText()).includes("HT-2026-0077"));
    const result = await quick.innerText();
    assert.equal(result, "合同编号：〔词01〕，热线 〔号01〕，手机 〔号02〕");
    assert.ok(!result.includes("13812345678") && !result.includes("400-123-4567"));
    await page.getByRole("button", { name: "复制当前份" }).click();
    await page.locator(".toast", { hasText: "已复制脱敏文本" }).waitFor();
    const clip = await page.evaluate(() => window.__clip);
    assert.ok(clip.startsWith(result));
    for (const secret of ["HT-2026-0077", "13812345678", "400-123-4567"]) assert.ok(!clip.includes(secret));
  });

  await step("暗色模式", async () => {
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await load(`${CONTRACT}\n项目编号：XM20260099，联系李晓梅女士。`);
    await hints.filter({ hasText: "XM20260099" }).click();
  }, "06-dark.png");

  assert.deepEqual(errors, []);
  console.log(`ALL SUSPECT CHECKS PASSED (${ENGINE})`);
} finally {
  await browser?.close();
  vite.kill();
}
