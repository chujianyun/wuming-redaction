// 端到端验证反馈 #14–#21 全部 7 项改造，并产出测试报告截图。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1441);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261218-feedback-14-to-21")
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
  "1. 涉事车辆：燃油蓝牌 浙A12345、新能源绿牌 粤DD12345、大型新能源 苏A12345D，教练车 沪B1234学。",
  "2. 社交记录：微信昵称：山川湖海，微信号：wx_shanchuan88；快手昵称：风起江南，快手号：ks668899；抖音昵称：“快乐小王（杭州）”，抖音号：dy_88201；用户名：张小三，登录名：admin_hz01。",
  "3. 占位词不误杀：微信昵称：无，抖音昵称：暂无，编号 ABC浙A12345，文件 浙A123456。",
  "4. 地域与域名对照：涉事地域为云南省大理州，内部入口 oa.cxz.gov.cn，网盘地址：https://pan.baidu.com/disk/main#/index?category=all。",
].join("\n");

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const errors = [];

async function openApp({
  width = 1280,
  height = 820,
  colorScheme = "light",
  settings,
} = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  if (settings) {
    await page.addInitScript(
      ([key, value]) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, value);
      },
      [KEY, JSON.stringify(settings)]
    );
  }
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

async function step(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
}

try {
  // ---------- 1. #15 免责声明含文件名条款；v0.3.33（反馈 #25）起同意过就不再随启动弹出，改为随时可查 ----------
  await step("1. (#15) 免责声明含文件名与图片条款；同意过后启动不再弹出，可在设置里随时查看", async () => {
    const { context, page } = await openApp({
      settings: {
        version: 1,
        acceptedDisclaimerVersion: 1,
        showDisclaimerOnStartup: true, // 旧版留下的设置，不应再让它自动弹出
        onboardingCompleted: true,
      },
    });
    const sheet = page.locator('[data-testid="disclaimer-sheet"]');
    await page.waitForTimeout(300);
    assert.equal(await sheet.count(), 0, "同意过后启动不应再自动弹出");

    await page.locator('[data-testid="settings-btn"]').click();
    await page.locator('[data-testid="settings-nav-general"]').click();
    assert.equal(await page.locator('[data-testid="show-disclaimer-startup-toggle"]').count(), 0);
    await page.screenshot({ path: path.join(OUT_DIR, "02-settings-disclaimer-toggle.png") });
    await page.locator('[data-testid="settings-view-disclaimer-btn"]').click();
    await sheet.waitFor({ state: "visible" });
    const clause = await page.locator('[data-testid="disclaimer-filename-clause"]').innerText();
    assert.ok(clause.includes("导出文件名可能仍保留未脱敏信息"), clause);
    assert.ok(clause.includes("图片、截图与扫描件"), clause);
    await page.screenshot({ path: path.join(OUT_DIR, "01-disclaimer-startup-light.png") });
    await page.locator('[data-testid="disclaimer-ok-btn"]').click();
    await sheet.waitFor({ state: "hidden" });
    await context.close();
  });

  // ---------- 2. #18 车牌号与社交账号/昵称 + #17/#19 本次忽略与按钮顺序 + #14 打开目录防重入 ----------
  const { context, page } = await openApp({
    settings: {
      version: 1,
      acceptedDisclaimerVersion: 1,
      showDisclaimerOnStartup: false,
      onboardingCompleted: true,
    },
  });

  // 先在词库添加「云南省」「大理州」为地域(区)，验证 #16 与域名(域) 彻底区分
  await step("2. (#16/#20/#21) 词库「地域·区」与「域名·域」分离、中文域名一键迁移、主词点击修改、白名单整块点击删除", async () => {
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.waitForTimeout(200);

    // 验证分类胶囊同时存在「地域」与「域名」
    const toolbarText = await page.locator(".dict-toolbar").innerText();
    assert.ok(toolbarText.includes("地域 ("), toolbarText);
    // v0.3.46（反馈 #44）起放不下的分类收进「更多分类 ▾」
    const showDomains = async () => {
      await page.locator('[data-testid="dict-filter-more-btn"]').click();
      await page.locator('[data-testid="dict-filter-more-item-域"]').click();
    };
    await page.locator('[data-testid="dict-filter-more-btn"]').click();
    assert.match(await page.locator('[data-testid="dict-filter-more-item-域"]').innerText(), /域名/);
    await page.keyboard.press("Escape");

    // v0.3.51（反馈 #49）起添加栏默认收起
    await page.locator('[data-testid="dict-single-add-toggle-btn"]').click();
    // 模拟历史用户误把 3 个地名放入「域名（域）」
    const select = page.locator(".dict-single-add-row select").first();
    const primaryInput = page.locator('[data-testid="dict-add-primary-input"]');
    const addBtn = page.locator('.dict-single-add-row button:has-text("添加")').first();

    await select.selectOption("域");
    for (const town of ["三街镇", "中山镇", "八角镇"]) {
      await primaryInput.fill(town);
      await addBtn.click();
    }
    // 再加两条真地域与一条真域名
    await select.selectOption("区");
    for (const region of ["云南省", "大理州"]) {
      await primaryInput.fill(region);
      await addBtn.click();
    }
    await select.selectOption("域");
    await primaryInput.fill("internal.demo.corp");
    await addBtn.click();

    // 切到「域名」筛选：应出现纯中文迁移提示条
    await showDomains();
    const migrateBar = page.locator('[data-testid="dict-migrate-region-bar"]');
    await migrateBar.waitFor({ state: "visible" });
    assert.ok((await migrateBar.innerText()).includes("3"), "应检测到 3 条纯中文地名");

    // #21 点击词条主词「三街镇」直接行内修改
    const primaryBtn = page.locator('[data-testid="dict-primary-btn"]', { hasText: "三街镇" });
    await primaryBtn.click();
    const editInput = page.locator('[data-testid="dict-primary-edit-input"]');
    await editInput.waitFor({ state: "visible" });
    await editInput.fill("三街镇政府");
    await page.screenshot({ path: path.join(OUT_DIR, "03-dict-region-migrate-and-inline-edit.png") });
    await editInput.press("Enter");
    await page.waitForTimeout(150);
    assert.ok((await page.locator(".dict-list").innerText()).includes("三街镇政府"));
    // 测试撤销修改
    await page.locator('[data-testid="dict-undo-primary-btn"]').click();
    assert.ok((await page.locator(".dict-list").innerText()).includes("三街镇"));

    // 点击「一键移至『地域（区）』」
    await page.locator('[data-testid="dict-migrate-region-btn"]').click();
    await page.waitForTimeout(150);
    // 域名下应只剩 internal.demo.corp，地域应增加到 5 条
    assert.ok((await page.locator(".dict-list").innerText()).includes("internal.demo.corp"));
    assert.ok(!(await page.locator(".dict-list").innerText()).includes("三街镇"));
    const regionPillText = await page.locator(".filter-pill", { hasText: /^地域 \(/ }).innerText();
    assert.match(regionPillText, /地域 \(5\)/);

    // #20 悬停并点击白名单胶囊文字区域（非 × 按钮）直接删除并支持撤销
    const wlBtns = page.locator('[data-testid="wl-tag-btn"]');
    const beforeWlCount = await wlBtns.count();
    assert.ok(beforeWlCount > 0, "默认白名单应有条目");
    const firstWlBtn = wlBtns.first();
    const firstTerm = (await firstWlBtn.locator("span").first().innerText()).trim();
    await firstWlBtn.hover();
    await page.screenshot({ path: path.join(OUT_DIR, "04-dict-migrated-and-wl-hover.png") });
    // 点击文字 span（而非 ×）
    await firstWlBtn.locator("span").first().click();
    assert.equal(await wlBtns.count(), beforeWlCount - 1, "点击胶囊文字区应直接移出白名单");
    const wlUndoNotice = page.locator('[data-testid="wl-undo-notice"]');
    await wlUndoNotice.waitFor({ state: "visible" });
    assert.ok((await wlUndoNotice.innerText()).includes(firstTerm));
    await page.locator('[data-testid="wl-undo-btn"]').click();
    assert.equal(await wlBtns.count(), beforeWlCount, "撤销后应恢复白名单条目");
  });

  await step("3. (#18) 证件联系 8/8 准确脱敏蓝牌/新能源车牌与社交昵称/账号，附白盒实时预览", async () => {
    await page.getByRole("button", { name: /文档脱敏/ }).click();
    await page.getByRole("button", { name: "+ 空白" }).click();
    await page.locator("textarea.editor-textarea").fill(SAMPLE_TEXT);
    await page.waitForTimeout(350);

    const contactGroup = page.locator('[data-testid="rule-group-contact"]');
    assert.match(await contactGroup.locator(".rule-group-trigger").innerText(), /8\/8/);

    const out = await page.locator(".preview-surface").innerText();
    const lines = out.split("\n");
    // 车牌号全部命中 〔车xx〕
    assert.ok(
      lines[0].includes("燃油蓝牌 〔车01〕、新能源绿牌 〔车02〕、大型新能源 〔车03〕，教练车 〔车04〕。"),
      `第1行车牌脱敏结果不符: ${lines[0]}`
    );
    // 社交昵称与账号值全部命中 〔账xx〕，且标签词保留
    for (const val of ["山川湖海", "wx_shanchuan88", "风起江南", "ks668899", "快乐小王（杭州）", "dy_88201", "张小三", "admin_hz01"]) {
      assert.ok(!out.includes(val), `应脱敏账号/昵称 ${val}: ${out}`);
    }
    assert.ok(out.includes("微信昵称：〔账"), out);
    assert.ok(out.includes("抖音号：〔账"), out);
    assert.ok(out.includes("登录名：〔账"), out);
    // 占位词与非车牌串零误杀，且不产生误报待确认黄框
    assert.ok(out.includes("微信昵称：无，抖音昵称：暂无"), out);
    assert.ok(out.includes("编号 ABC浙A12345"), out);
    assert.ok(out.includes("文件 浙A123456"), out);
    assert.equal(await page.locator('[data-testid="suspect"]').count(), 0, "不应有车牌误报待确认");
    // #16 地域(区) 与 域名(域) 彻底区分
    // v0.3.36（反馈 #32）起相邻的上下级地名合并成一个标记，v0.3.58 起保留级别「州」
    assert.ok(out.includes("涉事地域为〔区01〕州，"), `云南省大理州应生成〔区〕: ${out}`);
    assert.ok(out.includes("〔域01〕"), `oa.cxz.gov.cn 应生成〔域〕: ${out}`);

    // 展开证件联系菜单，核验实时预览并截图
    await contactGroup.locator(".rule-group-trigger").click();
    const previewBox = await page.locator('[data-testid="contact-menu-preview"]').innerText();
    assert.ok(previewBox.includes("〔车01〕") && previewBox.includes("〔账01〕"), previewBox);
    await page.screenshot({ path: path.join(OUT_DIR, "05-contact-rules-7of7-and-preview.png") });
    await page.keyboard.press("Escape");
  });

  await step("4. (#17/#19) 核对浮层补齐「本次忽略」且按钮顺序为 本次忽略 | 加入白名单 | 关闭", async () => {
    const urlTok = page.locator(".preview-surface .tok", { hasText: "〔链01〕" });
    await urlTok.click();
    await page.waitForTimeout(150);

    const ignoreBtn = page.locator('[data-testid="inspector-ignore-once-btn"]');
    const wlBtn = page.locator('[data-testid="inspector-whitelist-btn"]');
    const closeBtn = page.locator('[data-testid="inspector-close-btn"]');
    await ignoreBtn.waitFor({ state: "visible" });
    const [b1, b2, b3] = await Promise.all([
      ignoreBtn.boundingBox(),
      wlBtn.boundingBox(),
      closeBtn.boundingBox(),
    ]);
    assert.ok(b1 && b2 && b3 && b1.x < b2.x && b2.x < b3.x, "按钮顺序应从左到右：本次忽略 → 加入白名单 → 关闭");
    await page.screenshot({ path: path.join(OUT_DIR, "06-inspector-ignore-once-order.png") });

    // 点击「本次忽略」：恢复原文但不进白名单，右上角出现「本次忽略 1 处」
    await ignoreBtn.click();
    await page.waitForTimeout(300);
    const afterIgnore = await page.locator(".preview-surface").innerText();
    assert.ok(afterIgnore.includes("https://pan.baidu.com/disk/main#/index?category=all"), afterIgnore);
    const restorePill = page.locator('[data-testid="session-ignored-restore-btn"]');
    await restorePill.waitFor({ state: "visible" });
    assert.match(await restorePill.innerText(), /本次忽略 1 处/);

    // 切到词库确认未写入永久白名单
    await page.locator('[data-testid="dict-tab-btn"]').click();
    assert.ok(!(await page.locator(".whitelist-tags").innerText()).includes("pan.baidu.com"));

    // 切回脱敏页并点击「本次忽略 1 处 ↺」恢复脱敏
    await page.getByRole("button", { name: /文档脱敏/ }).click();
    await restorePill.click();
    await page.waitForTimeout(300);
    assert.ok((await page.locator(".preview-surface").innerText()).includes("〔链01〕"));
  });

  await step("5. (#14) 点击「已脱敏文件」防连点保护与反馈正常", async () => {
    const dirBtn = page.locator('[data-testid="open-redacted-dir-btn"]');
    await dirBtn.click();
    // 立即进入防连点禁用态
    assert.equal(await dirBtn.isDisabled(), true, "点击后短时应进入防连点状态");
    await page.waitForTimeout(700);
    assert.equal(await dirBtn.isDisabled(), false, "短时后应恢复可点击");
  });

  await step("6. 1060px 窄屏 + 深色模式下规则栏保持单行不折行", async () => {
    const dark = await openApp({
      width: 1060,
      height: 760,
      colorScheme: "dark",
      settings: {
        version: 1,
        acceptedDisclaimerVersion: 1,
        showDisclaimerOnStartup: false,
        onboardingCompleted: true,
      },
    });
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
    await dark.page.locator('[data-testid="rule-group-contact"] .rule-group-trigger').click();
    await dark.page.screenshot({ path: path.join(OUT_DIR, "07-dark-1060-single-row.png") });
    await dark.context.close();
  });

  await context.close();
  assert.deepEqual(errors, [], `不应产生控制台或页面异常: ${errors.join("; ")}`);
  console.log("ALL FEEDBACK #14-#21 E2E CHECKS PASSED");
} finally {
  await browser.close();
  vite.removeAllListeners("exit");
  vite.kill();
}
