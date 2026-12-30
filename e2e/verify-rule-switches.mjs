// 顶部脱敏选项：逐项开关、分组菜单、旧设置兼容、最小窗口单行显示。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1431);
const OUT_DIR = path.resolve(process.env.SCREENSHOT_DIR || "e2e/screenshots/rule-switches");
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEY = "wuming_redaction_settings_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});

const TEXT =
  "联系人：张伟，电话 13812345678，证件 11010519491231002X，卡 6222020200012345670，邮箱 wang@example.com。\n" +
  "合同价款3200万元，依据：浙政发〔2024〕12号，签于 2026年12月15日。\n" +
  "接口 192.168.1.20，主机 db01.hz.corp，密钥 sk-abcdef1234567890。";

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const errors = [];
async function open({ rules, width = 1320, colorScheme = "light" } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([key, value]) => localStorage.getItem(key) ?? localStorage.setItem(key, value),
    [KEY, JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true, rules })]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  const ruleToggle = page.locator('[data-testid="rule-bar-toggle"]');
  if ((await ruleToggle.getAttribute("aria-expanded")) !== "true") {
    await ruleToggle.click();
  }
  await page.getByRole("button", { name: "+ 空白" }).click();
  await page.locator("textarea.editor-textarea").fill(TEXT);
  await page.waitForTimeout(400);
  return page;
}
const box = (page, key) => page.locator(`[data-testid="rule-${key}"] input`);
const group = (page, id) => page.locator(`[data-testid="rule-group-${id}"]`);
const preview = async (page) => {
  await page.waitForTimeout(300);
  return page.locator(".preview-surface").innerText();
};
async function step(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
}

try {
  let page = await open();
  await step("金额与文号分开控制", async () => {
    await box(page, "amount").uncheck();
    let text = await preview(page);
    assert.ok(text.includes("3200万元") && !text.includes("浙政发"), text);
    await box(page, "amount").check();
    await box(page, "docNo").uncheck();
    text = await preview(page);
    assert.ok(!text.includes("3200") && text.includes("浙政发〔2024〕12号"), text);
    await box(page, "docNo").check();
  });

  await step("分组菜单：单独关闭一项，显示部分开启", async () => {
    const contact = group(page, "contact");
    const trigger = contact.locator(".rule-group-trigger");
    await trigger.click();
    await box(page, "idCard").uncheck();
    const text = await preview(page);
    assert.ok(text.includes("11010519491231002X") && !text.includes("13812345678") && !text.includes("wang@"), text);
    assert.match(await trigger.innerText(), /7\/8/);
    assert.equal(await contact.locator(".rule-chip input").evaluate((el) => el.indeterminate), true);
    await page.screenshot({ path: path.join(OUT_DIR, "01-group-menu.png") });
    await page.keyboard.press("Escape");
    assert.equal(await contact.locator(".rule-menu").count(), 0, "Esc 关闭菜单");
    await trigger.click();
    // 菜单比预览区中心更低，点它左边的空白处，确保点到的是菜单外面
    const surface = await page.locator(".preview-surface").boundingBox();
    const menu = await contact.locator(".rule-menu").boundingBox();
    const outside = { x: surface.x + surface.width - 20, y: surface.y + surface.height - 20 };
    assert.ok(outside.x > menu.x + menu.width || outside.y > menu.y + menu.height, "点击位置应在菜单外");
    await page.mouse.click(outside.x, outside.y);
    assert.equal(await contact.locator(".rule-menu").count(), 0, "点其他地方关闭菜单");
  });

  await step("空队列状态：点禁用编辑区或禁用按钮也能关闭下拉", async () => {
    const emptyCtx = await browser.newContext({ viewport: { width: 1320, height: 800 }, colorScheme: "light" });
    const emptyPage = await emptyCtx.newPage();
    await emptyPage.addInitScript(
      ([key, value]) => localStorage.setItem(key, value),
      [KEY, JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true })]
    );
    await emptyPage.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
    await emptyPage.locator('[data-testid="rule-bar-toggle"]').click();

    const contact = group(emptyPage, "contact");
    const tech = group(emptyPage, "tech");
    await contact.locator(".rule-group-trigger").click();
    assert.equal(await contact.locator(".rule-menu").count(), 1);
    const sandboxBox = await emptyPage.locator('[data-testid="empty-sandbox-pane"]').boundingBox();
    const menuBox = await contact.locator(".rule-menu").boundingBox();
    // 菜单盖住了试玩区上方，点试玩区右下角，确保点到的是菜单外面
    const spot = { x: sandboxBox.x + sandboxBox.width - 24, y: sandboxBox.y + sandboxBox.height - 24 };
    assert.ok(spot.x > menuBox.x + menuBox.width || spot.y > menuBox.y + menuBox.height, "点击位置应在菜单外");
    await emptyPage.mouse.click(spot.x, spot.y);
    assert.equal(await contact.locator(".rule-menu").count(), 0, "点空态试玩区应关闭证件联系下拉");

    await tech.locator(".rule-group-trigger").click();
    assert.equal(await tech.locator(".rule-menu").count(), 1);
    const disabledBtnBox = await emptyPage.locator("button:disabled").first().boundingBox();
    await emptyPage.mouse.click(disabledBtnBox.x + disabledBtnBox.width / 2, disabledBtnBox.y + disabledBtnBox.height / 2);
    assert.equal(await tech.locator(".rule-menu").count(), 0, "点禁用按钮应关闭技术内网下拉");

    await contact.locator(".rule-group-trigger").click();
    await tech.locator(".rule-group-trigger").click();
    assert.equal(await contact.locator(".rule-menu").count(), 0, "切到技术内网时应关闭证件联系");
    assert.equal(await tech.locator(".rule-menu").count(), 1, "单次点击直接展开技术内网");
    await emptyCtx.close();
  });

  await step("点分组名：部分开启时全开，全开时全关", async () => {
    const contact = group(page, "contact");
    const chip = contact.locator(".rule-chip input");
    await chip.click();
    assert.match(await contact.innerText(), /8\/8/);
    await chip.click();
    assert.match(await contact.innerText(), /0\/8/);
    const text = await preview(page);
    for (const v of ["13812345678", "11010519491231002X", "6222020200012345670", "wang@example.com"]) {
      assert.ok(text.includes(v), v);
    }
    await chip.click();
  });

  await step("刷新后保留选择", async () => {
    await group(page, "tech").locator(".rule-group-trigger").click();
    await box(page, "ip").uncheck();
    await box(page, "person").uncheck();
    await page.waitForTimeout(200);
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await box(page, "person").isChecked(), false);
    assert.match(await group(page, "org").innerText(), /3\/3/);
    assert.match(await group(page, "tech").innerText(), /3\/5/);
  });

  await step("旧版设置：关掉的大类，拆分后全部关闭", async () => {
    page = await open({ rules: { orgPerson: false, contact: false, amount: false, date: true, tech: true } });
    for (const key of ["person", "amount", "docNo"]) assert.equal(await box(page, key).isChecked(), false, key);
    // 「单位」v0.3.45 起是一组选项，词库与模型单位在菜单里
    await group(page, "org").locator(".rule-group-trigger").click();
    assert.equal(await box(page, "org").isChecked(), false, "org");
    await page.keyboard.press("Escape");
    assert.match(await group(page, "date").innerText(), /3\/3/);
    assert.match(await group(page, "contact").innerText(), /0\/8/);
    assert.match(await group(page, "tech").innerText(), /4\/5/);
  });

  await step("最小窗口选项只占一行，软件内不再重复显示名称", async () => {
    for (const [width, colorScheme] of [[1060, "light"], [1060, "dark"], [1320, "dark"]]) {
      page = await open({ width, colorScheme });
      const layout = await page.evaluate(() => {
        const bar = document.querySelector(".rule-bar");
        const panel = document.querySelector('[data-testid="rule-bar-expanded-panel"]');
        const header = document.querySelector(".titlebar");
        const tops = [...panel.querySelectorAll("input")].map((el) => Math.round(el.getBoundingClientRect().top));
        return { rows: new Set(tops).size, height: bar.offsetHeight, overflow: header.scrollWidth > header.clientWidth };
      });
      assert.deepEqual([layout.rows, layout.overflow], [1, false], `${width}`);
      assert.ok(layout.height < 50, `${layout.height}`);
      // v0.3.9 起名称放回软件内顶栏左侧，同时隐藏系统标题，所以仍只出现一次
      assert.equal((await page.locator(".titlebar").innerText()).split("悟鸣文档脱敏专家").length - 1, 1);
      const conf = JSON.parse(fs.readFileSync("src-tauri/tauri.conf.json", "utf8"));
      assert.equal(conf.app.windows[0].hiddenTitle, true, "系统标题应隐藏，避免重复显示");
      await page.screenshot({ path: path.join(OUT_DIR, `02-${width}-${colorScheme}.png`) });
    }
  });

  await step("联系弹窗在最小窗口也能看到官网链接", async () => {
    await page.setViewportSize({ width: 1060, height: 652 });
    await page.locator('[data-testid="help-menu-btn"]').click();
    await page.locator('[data-testid="contact-us-btn"]').click();
    const link = page.locator('[data-testid="contact-website-btn"]');
    const inView = await link.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
    });
    assert.ok(inView);
    await page.screenshot({ path: path.join(OUT_DIR, "03-contact-website.png") });
  });

  await step("系统深色、软件设为浅色时，勾选框也是浅色", async () => {
    page = await open({ colorScheme: "dark" });
    await page.evaluate(() => localStorage.setItem("wuming_theme_mode", "light"));
    await page.reload({ waitUntil: "networkidle" });
    await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
    const scheme = await box(page, "amount").evaluate((el) => getComputedStyle(el).colorScheme);
    assert.equal(scheme, "light");
  });

  assert.deepEqual(errors, []);
  console.log("ALL RULE SWITCH CHECKS PASSED");
} finally {
  await browser.close();
  vite.removeAllListeners("exit");
  vite.kill();
}
