// 验证反馈 #11（将网址纳入脱敏规则库）与 #12/#13（词库更名为「自定义必脱词库」），并产出测试报告截图。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1439);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261218-url-rule-and-dict-rename")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEY = "wuming_redaction_settings_v1";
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

const SAMPLE_TEXT = [
  "1. 审批请访问 https://oa.chuxiong.gov.cn:8443/xxgk/2026/12/18/notice.html?id=13800138000，或登录 www.cxz.gov.cn/zwgk。",
  "2. 开源参考（详见 https://github.com/chujianyun/wuming-redaction）与百科 https://en.wikipedia.org/wiki/Data_(computing)。",
  "3. 裸域名入口：oa.chuxiong.gov.cn、portal.company.com.cn/login，内网 git.finance.corp，测试机 192.168.10.25。",
  "4. 联系人邮箱 cxysg@126.com，邮件协议 mailto:admin@example.com。",
  "5. 附件清单：汇报材料.docx、config.json、main.rs、Node.js、archive.zip，当前版本 v0.3.31，密钥 sk-demo1234567890abcdef。",
].join("\n");

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const errors = [];

async function openApp({ width = 1280, height = 820, colorScheme = "light", rules } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([key, value]) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value);
    },
    [
      KEY,
      JSON.stringify({
        version: 1,
        acceptedDisclaimerVersion: 1,
        showDisclaimerOnStartup: false,
        onboardingCompleted: true,
        ...(rules ? { rules } : {}),
      }),
    ]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

const box = (page, key) => page.locator(`[data-testid="rule-${key}"] input`);
const group = (page, id) => page.locator(`[data-testid="rule-group-${id}"]`);
const preview = async (page) => {
  await page.waitForTimeout(350);
  return page.locator(".preview-surface").innerText();
};

async function step(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
}

try {
  const { context, page } = await openApp();

  await step("1. 网址技术分组展示 4/5（公网 IPv4 默认关闭）且默认开启网址链接与域名", async () => {
    const tech = group(page, "tech");
    assert.ok((await tech.innerText()).includes("网址技术"), "分组名应为网址技术");
    // v0.3.37 新增的「公网 IPv4」按需开启，默认关闭
    await tech.locator(".rule-group-trigger").click();
    for (const key of ["url", "domain", "ip", "secret"]) assert.equal(await box(page, key).isChecked(), true, key);
    assert.equal(await box(page, "publicIp").isChecked(), false, "公网 IPv4 默认关闭");
    await page.keyboard.press("Escape");
    assert.match(await tech.locator(".rule-group-trigger").innerText(), /4\/5/);
  });

  await step("2. 全量网址、裸域名脱敏准确，且文件名/版本号零误报", async () => {
    await page.getByRole("button", { name: "+ 空白" }).click();
    await page.locator("textarea.editor-textarea").fill(SAMPLE_TEXT);
    const out = await preview(page);

    // 完整 URL、www.、裸域+路径全部命中 〔链〕，不碎裂
    assert.ok(out.includes("〔链01〕"), out);
    assert.ok(!out.includes("https://oa.chuxiong.gov.cn"), out);
    assert.ok(!out.includes("www.cxz.gov.cn"), out);
    assert.ok(!out.includes("https://github.com/chujianyun/wuming-redaction"), out);
    assert.ok(!out.includes("portal.company.com.cn/login"), out);
    // 括号与标点未被吞掉
    assert.ok(out.includes("（详见 〔链03〕）"), out);
    // 裸域名命中 〔域〕
    assert.ok(!out.includes("oa.chuxiong.gov.cn"), out);
    assert.ok(!out.includes("git.finance.corp"), out);
    assert.ok(out.includes("〔域01〕"), out);
    // 邮箱命中 〔邮〕
    assert.ok(out.includes("〔邮01〕"), out);
    assert.ok(!out.includes("cxysg@126.com"), out);
    // 文件名与版本号 0 误杀
    for (const safe of ["汇报材料.docx", "config.json", "main.rs", "Node.js", "archive.zip", "v0.3.31"]) {
      assert.ok(out.includes(safe), `不应误脱 ${safe}: ${out}`);
    }

    // 展开「网址技术」菜单并截图（含当前效果白盒预览）
    await group(page, "tech").locator(".rule-group-trigger").click();
    const menuPreview = await page.locator('[data-testid="tech-menu-preview"]').innerText();
    assert.ok(menuPreview.includes("〔链01〕") && menuPreview.includes("〔域01〕"), menuPreview);
    await page.screenshot({ path: path.join(OUT_DIR, "01-url-rule-menu-and-preview.png") });
  });

  await step("3. 关闭「网址链接」时不破坏公网 URL 结构，但保留裸域名与内网域名脱敏", async () => {
    await box(page, "url").uncheck();
    const out = await preview(page);
    // 公网完整 URL 完整保留，不被剥成 https://〔域xx〕/...
    assert.ok(out.includes("https://github.com/chujianyun/wuming-redaction"), out);
    assert.ok(out.includes("www.cxz.gov.cn/zwgk"), out);
    assert.ok(!out.includes("https://〔域"), out);
    // 独立裸域名与内网域名仍被脱敏
    assert.ok(!out.includes("git.finance.corp"), out);
    assert.match(await group(page, "tech").locator(".rule-group-trigger").innerText(), /3\/5/);

    const menuPreview = await page.locator('[data-testid="tech-menu-preview"]').innerText();
    assert.ok(menuPreview.includes("https://oa.example.cn/a"), menuPreview);
    assert.ok(menuPreview.includes("〔域01〕"), menuPreview);
    await page.screenshot({ path: path.join(OUT_DIR, "02-url-off-domain-on.png") });

    // 恢复勾选并关闭菜单
    await box(page, "url").check();
    await page.keyboard.press("Escape");
  });

  await step("4. 关闭「邮箱」时，邮箱域名 126.com 不被域名规则误脱", async () => {
    await group(page, "contact").locator(".rule-group-trigger").click();
    await box(page, "email").uncheck();
    const out = await preview(page);
    assert.ok(out.includes("cxysg@126.com"), `关闭邮箱后应完整保留 cxysg@126.com: ${out}`);
    assert.ok(out.includes("admin@example.com"), `关闭邮箱后应完整保留 admin@example.com: ${out}`);
    await box(page, "email").check();
    await page.keyboard.press("Escape");
  });

  await step("5. 词库页标题已更名为「自定义必脱词库」且不再出现「本单位」", async () => {
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.waitForTimeout(300);
    const bodyText = await page.locator("body").innerText();
    assert.ok(bodyText.includes("自定义必脱词库"), "词库主标题应为自定义必脱词库");
    assert.ok(!bodyText.includes("本单位必脱词库"), "不应再残留本单位必脱词库");
    await page.screenshot({ path: path.join(OUT_DIR, "03-dict-renamed.png") });
  });

  await step("6. 1060px 窄窗口与深色模式下规则栏保持单行不折行", async () => {
    const dark = await openApp({ width: 1060, height: 760, colorScheme: "dark" });
    await dark.page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await dark.page.waitForTimeout(200);
    const layout = await dark.page.evaluate(() => {
      const bar = document.querySelector(".rule-bar");
      const tops = [...bar.querySelectorAll("input")].map((el) =>
        Math.round(el.getBoundingClientRect().top)
      );
      return { rows: new Set(tops).size, height: bar.offsetHeight };
    });
    assert.equal(layout.rows, 1, `1060px 下规则栏应保持单行: ${JSON.stringify(layout)}`);
    assert.ok(layout.height < 50, `规则栏高度应 < 50px: ${layout.height}`);
    await group(dark.page, "tech").locator(".rule-group-trigger").click();
    await dark.page.screenshot({ path: path.join(OUT_DIR, "04-dark-1060-single-row.png") });
    await dark.context.close();
  });

  await context.close();
  assert.deepEqual(errors, []);
  console.log("ALL URL RULE & DICT RENAME E2E CHECKS PASSED");
} finally {
  await browser.close();
  vite.removeAllListeners("exit");
  vite.kill();
}
