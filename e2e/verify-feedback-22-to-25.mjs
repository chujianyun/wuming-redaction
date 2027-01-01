// 端到端验证反馈 #22–#25 全部改造（词库改名、行政区划词表+正则、免责声明方案B与措辞调整），并产出测试报告截图。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1443);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261218-feedback-22-to-25")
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
  // ---------- 1. #25 方案 B：首次使用必弹门禁 + 新措辞「软件开发者不承担任何责任」+ 刷新不再自动弹出 ----------
  await step("1. (#25) 首次使用弹出免责声明含新措辞，同意后刷新不再自动弹出，设置页与右下角随时可查", async () => {
    const { context, page } = await openApp({
      settings: {
        version: 1,
        acceptedDisclaimerVersion: 0,
        onboardingCompleted: true,
      },
    });

    const sheet = page.locator('[data-testid="disclaimer-sheet"]');
    await sheet.waitFor({ state: "visible" });
    assert.equal(await sheet.getAttribute("data-mode"), "gate");

    const warningText = await sheet.locator(".disclaimer-final-warning").innerText();
    assert.ok(
      warningText.includes("软件开发者不承担任何责任"),
      `免责声明应包含「软件开发者不承担任何责任」，实际：${warningText}`
    );
    assert.ok(
      !warningText.includes("法律允许的范围内") && !warningText.includes("软件提供者"),
      `免责声明不应残留旧措辞，实际：${warningText}`
    );
    assert.equal(
      await page.locator('[data-testid="disclaimer-startup-auto-open-checkbox"]').count(),
      0,
      "方案 B 不应再出现「随软件启动自动打开」复选框"
    );
    await page.screenshot({ path: path.join(OUT_DIR, "01-disclaimer-gate-new-wording.png") });

    // 同意并进入工作区
    await page.locator('[data-testid="disclaimer-accept-checkbox"]').check();
    await page.locator('[data-testid="disclaimer-accept-btn"]').click();
    await sheet.waitFor({ state: "hidden" });

    // 刷新页面：模拟日常重启或常规版本更新，不应再自动弹出免责声明
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(300);
    assert.equal(await sheet.count(), 0, "已同意后日常启动不应自动弹出免责声明");

    // 即使旧版 settings.json 里残留 showDisclaimerOnStartup: true，也不应自动弹出
    await page.evaluate((k) => {
      const cur = JSON.parse(localStorage.getItem(k) || "{}");
      cur.showDisclaimerOnStartup = true;
      localStorage.setItem(k, JSON.stringify(cur));
    }, KEY);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(300);
    assert.equal(await sheet.count(), 0, "历史配置含 showDisclaimerOnStartup=true 也不应自动弹出");

    // 打开偏好设置 → 安全与数据：核对 #23 自定义词库文案
    await page.locator('[data-testid="settings-btn"]').click();
    await page.getByRole("button", { name: "安全与数据" }).click();
    const settingsText = await page.locator(".settings-sheet").innerText();
    assert.ok(settingsText.includes("导出自定义词库 (.toml)"), "设置页应显示导出自定义词库 (.toml)");
    assert.ok(settingsText.includes("另存为自定义词库 (.toml)"), "设置页应显示另存为自定义词库 (.toml)");
    assert.ok(!settingsText.includes("共用词库"), `设置页不应残留「共用词库」：${settingsText}`);
    await page.screenshot({ path: path.join(OUT_DIR, "02-settings-security-custom-dict-and-disclaimer.png") });
    await page.getByRole("button", { name: /另存为自定义词库/ }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(OUT_DIR, "02b-settings-custom-dict-export.png") });

    // v0.3.36（反馈 #27）起免责声明移到「通用与关于」
    await page.locator('[data-testid="settings-nav-general"]').click();
    await page.locator('[data-testid="settings-disclaimer-row"]').waitFor({ state: "visible" });
    assert.equal(
      await page.locator('[data-testid="show-disclaimer-startup-toggle"]').count(),
      0,
      "设置页不应再存在启动自动显示开关"
    );
    // 点击设置页「查看免责声明」可直接查看
    await page.locator('[data-testid="settings-view-disclaimer-btn"]').click();
    await sheet.waitFor({ state: "visible" });
    assert.equal(await sheet.getAttribute("data-mode"), "view");
    assert.equal(
      await page.locator('[data-testid="disclaimer-startup-auto-open-checkbox"]').count(),
      0,
      "查看态弹窗不应有启动自动打开复选框"
    );
    await page.locator('[data-testid="disclaimer-ok-btn"]').click();
    await sheet.waitFor({ state: "hidden" });

    await context.close();
  });

  // ---------- 2. #22 词库页「更多 ▾」文案统一为「自定义词库 (.toml)」 ----------
  const { context, page } = await openApp({
    settings: {
      version: 1,
      acceptedDisclaimerVersion: 1,
      onboardingCompleted: true,
    },
  });

  await step("2. (#22) 词库页更多菜单统一为导入/导出自定义词库 (.toml) 且导出 Toast 一致", async () => {
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.waitForSelector(".dict-grid");
    await page.locator('[data-testid="dict-more-menu-btn"]').click();

    const menuText = await page.locator('.dropdown-menu[aria-label="词库更多操作"]').innerText();
    assert.ok(menuText.includes("导入自定义词库 (.toml)"), `缺少导入自定义词库：${menuText}`);
    assert.ok(menuText.includes("导出自定义词库 (.toml)"), `缺少导出自定义词库：${menuText}`);
    assert.ok(!menuText.includes("共用词库"), `菜单不应残留共用词库：${menuText}`);
    await page.screenshot({ path: path.join(OUT_DIR, "03-dict-custom-menu.png") });

    await page.locator('[data-testid="dict-export-toml-btn"]').click();
    const toastText = await page.locator(".toast").innerText();
    assert.ok(
      toastText.includes("已导出自定义词库") && /自定义词库_\d{8}_\d{6}\.toml/.test(toastText),
      `导出 Toast 与文件名不符合预期：${toastText}`
    );
  });

  // ---------- 3. #24 反馈原文档 8/8 行政区划全部命中 + 规则栏「地域 2/2 ▾」实时预览 ----------
  await step("3. (#24) 反馈原文档 8 项行政区划 8/8 命中并展示地域规则组下拉预览", async () => {
    await page.getByRole("button", { name: /文档脱敏/ }).click();
    await page.waitForSelector(".rule-switches");

    // 确认规则栏有「地域 3/3 ▾」
    const regionGroup = page.locator('[data-testid="rule-group-region"]');
    await regionGroup.waitFor({ state: "visible" });
    assert.ok((await regionGroup.innerText()).includes("3/3"));

    // 加载示例文档并切换到文本编辑区（或新建空白文本），输入用户 #24 截图原文
    const loadSampleBtn = page.locator('[data-testid="load-sample-docs-btn"]');
    if (await loadSampleBtn.isVisible()) {
      await loadSampleBtn.click();
      await page.locator(".queue-item").filter({ hasText: ".txt" }).first().click();
    }
    const editor = page.locator('[data-testid="redact-source-textarea"]');
    await editor.waitFor({ state: "visible" });
    await editor.fill(
      ["攀枝花市", "楚雄彝族自治州", "楚雄市", "禄丰市", "南华县", "栋川镇", "团结乡", "彝海街道"].join("\n")
    );
    await page.waitForTimeout(300);

    const previewText = await page.locator(".preview-surface").innerText();
    for (let i = 1; i <= 8; i++) {
      const tok = `〔区0${i}〕`;
      assert.ok(previewText.includes(tok), `应包含占位符 ${tok}，实际预览：${previewText}`);
    }
    for (const raw of ["攀枝花市", "楚雄彝族自治州", "楚雄市", "禄丰市", "南华县", "栋川镇", "团结乡", "彝海街道"]) {
      assert.ok(!previewText.includes(raw), `不应漏检 ${raw}，实际预览：${previewText}`);
    }

    // 展开「地域 2/2 ▾」下拉查看实时效果预览并截图
    await regionGroup.locator(".rule-group-trigger").click();
    const regionPreview = page.locator('[data-testid="region-menu-preview"]');
    await regionPreview.waitFor({ state: "visible" });
    const miniPreview = await regionPreview.innerText();
    assert.ok(miniPreview.includes("〔区01〕") && miniPreview.includes("〔区04〕"), miniPreview);
    await page.screenshot({ path: path.join(OUT_DIR, "04-region-feedback24-all8-and-menu.png") });

    // 关闭「乡镇街道」子开关，验证省市县仍脱敏而乡镇街道恢复原文
    await page.locator('[data-testid="rule-regionTown"] input').uncheck();
    await page.waitForTimeout(250);
    const adminOnlyPreview = await page.locator(".preview-surface").innerText();
    assert.ok(!adminOnlyPreview.includes("攀枝花市") && !adminOnlyPreview.includes("禄丰市"), adminOnlyPreview);
    assert.ok(
      adminOnlyPreview.includes("栋川镇") &&
        adminOnlyPreview.includes("团结乡") &&
        adminOnlyPreview.includes("彝海街道"),
      `关闭乡镇街道后基层区划应保留原文：${adminOnlyPreview}`
    );

    // 恢复勾选「乡镇街道」并收起菜单
    await page.locator('[data-testid="rule-regionTown"] input').check();
    await page.keyboard.press("Escape");
  });

  // ---------- 4. #24 新变化正则 + 前置虚词裁切 + 通用词零误杀 ----------
  await step("4. (#24) 撤县设市/新区/民族乡新变化命中且前置动词裁切、常见通用词零误杀", async () => {
    const editor = page.locator('[data-testid="redact-source-textarea"]');
    await editor.fill(
      [
        "一、新变化与基层区划：",
        "调研组赴雄安新区、新设云岭市及天府新区考察，随后前往南华县栋川镇、白族民族乡、东川街道办事处调研。",
        "",
        "二、通用词防误杀校验：",
        "会议围绕全市经济形势、金融市场、公司市值、股市楼市、大型超市、评论区、工作区与战略联盟展开，推进乡村振兴并留住故乡和家乡记忆，提高县域经济质量，建成县级医院，支持国家级高新区发展。",
      ].join("\n")
    );
    await page.waitForTimeout(300);

    const previewText = await page.locator(".preview-surface").innerText();
    // 确认新变化地名全部脱敏
    for (const shouldRedact of ["雄安新区", "云岭市", "天府新区", "南华县", "栋川镇", "白族民族乡", "东川街道办事处"]) {
      assert.ok(!previewText.includes(shouldRedact), `应脱敏 ${shouldRedact}，实际：${previewText}`);
    }
    // 确认前置动词「赴」「新设」「前往」未被吞掉
    assert.ok(previewText.includes("调研组赴〔区"), `前置动词「赴」不应被吞掉：${previewText}`);
    assert.ok(previewText.includes("新设〔区"), `前置动词「新设」不应被吞掉：${previewText}`);
    assert.ok(previewText.includes("前往〔区"), `前置动词「前往」不应被吞掉：${previewText}`);

    // 确认通用词全部保留原文（零误杀）
    for (const mustKeep of [
      "全市经济形势",
      "金融市场",
      "公司市值",
      "股市楼市",
      "大型超市",
      "评论区",
      "工作区",
      "战略联盟",
      "乡村振兴",
      "故乡",
      "家乡",
      "提高县域经济质量",
      "建成县级医院",
      "国家级高新区",
    ]) {
      assert.ok(previewText.includes(mustKeep), `不应误杀「${mustKeep}」，实际：${previewText}`);
    }
    await page.screenshot({ path: path.join(OUT_DIR, "05-region-newchanges-and-antifp.png") });
  });

  await context.close();

  // ---------- 5. 深色主题 + 1060px 窄宽单行排版回归 ----------
  await step("5. 深色主题 1060px 下含地域规则组无溢出、零控制台报错", async () => {
    const dark = await openApp({
      width: 1060,
      height: 760,
      colorScheme: "dark",
      settings: {
        version: 1,
        acceptedDisclaimerVersion: 1,
        onboardingCompleted: true,
        themeMode: "dark",
      },
    });
    await dark.page.waitForSelector('[data-testid="rule-group-region"]');
    const overflow = await dark.page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    assert.equal(overflow, false, "1060px 宽度下不应出现横向滚动溢出");
    await dark.page.screenshot({ path: path.join(OUT_DIR, "06-dark-mode-1060px.png") });
    await dark.context.close();
  });

  assert.equal(errors.length, 0, `存在控制台/页面报错：${errors.join("; ")}`);
  console.log("ALL 5 E2E CHECKS PASSED WITH 0 ERRORS.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
