// 端到端验证反馈 #40 & #41（v0.3.44）：
// 1. 划选常规词（临时术语）点「仅本次」→ 产出〔临01〕且带虚线样式 source-session，与永久词库〔词01〕独立编号；点〔临01〕检视器显示「仅本次会话」，点「加入词库…」默认分类回落为「自」
// 2. 日期/金额划词点「仅本次」保留〔日01〕/〔金01〕语义且带 source-session；`楚雄州医疗保障局 电话号码 08883152688` 自动识别为〔号01〕，而 `合同编号 08883152688` 不误杀
// 3. 设置 → 规则 → 自定义标签输入「临」被拦截并提示保留代号说明
// 4. 词库页「批量粘贴导入」展开态含完整 18 项分组（可见「电话号码（号）」），导入前筛选栏保持克制（7 个常驻胶囊与已用旧类）
// 5. 批量导入 4 条电话号码为「电话号码（号）」后，筛选栏动态浮现「电话号码 (4)」，点击筛选可见 `号` 词条，行内改类浮层弹出完整 18 类分组菜单
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1460);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261221-feedback-40-41")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const DICT_KEY = "wuming_redaction_dictionary_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const EXPECTED_18_CODES = [
  "自", "企", "人", "项", "区", "址",
  "域", "链", "车", "账", "文", "密", "号", "证", "卡", "码", "邮", "网",
];

const vite = spawn(path.resolve("node_modules/.bin/vite"), [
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

const BASE_SETTINGS = {
  version: 1,
  acceptedDisclaimerVersion: 1,
  onboardingCompleted: true,
};

async function openApp({ width = 1280, height = 820, dictRaw = "", settingsExtra = {} } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([sKey, sVal, dKey, customDict]) => {
      if (!localStorage.getItem(sKey)) localStorage.setItem(sKey, sVal);
      if (!localStorage.getItem(dKey)) {
        localStorage.setItem(
          dKey,
          JSON.stringify({
            version: 1,
            dictRaw: customDict,
            whitelist: [],
          })
        );
      }
    },
    [
      SETTINGS_KEY,
      JSON.stringify({ ...BASE_SETTINGS, ...settingsExtra }),
      DICT_KEY,
      dictRaw,
    ]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

async function selectInTextarea(textarea, term) {
  await textarea.evaluate((el, target) => {
    const idx = el.value.indexOf(target);
    if (idx < 0) throw new Error(`term not found in textarea: ${target}`);
    el.focus();
    el.setSelectionRange(idx, idx + target.length);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, term);
}

try {
  // ── 场景 1 & 2：〔临01〕 vs 〔词01〕、日期/金额保留语义、标签引导固话自动识别 ──
  const { context, page } = await openApp({
    dictRaw: "永久术语 => 词\n",
    settingsExtra: {
      rules: {
        person: false,
        org: false,
        phone: true,
        idCard: false,
        passport: false,
        bankCard: false,
        creditCode: false,
        email: false,
        licensePlate: false,
        socialAccount: false,
        amount: false,
        docNo: false,
        dateYear: false,
        dateYearMonth: false,
        dateFull: false,
        regionAdmin: true,
        regionTown: false,
        regionMergeAdjacent: true,
        regionMergeOrgSuffix: false,
        secret: false,
        ip: false,
        publicIp: false,
        domain: false,
        url: false,
        sharedMapping: true,
        placeholderStyle: "hex",
        keepAmountUnit: true,
        redactionMode: "placeholder",
        amountProportionalScale: false,
        linkAliasTokens: true,
      },
    },
  });

  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.locator('[data-testid="redact-source-textarea"]');
  const sampleText = [
    "昆明市10000元，涉及永久术语和临时术语。",
    "付款金额：380万元，签署日期：2026年12月20日。",
    "楚雄州医疗保障局 电话号码 08883152688",
    "合同编号 08883152688（不应被误脱敏）",
  ].join("\n");
  await textarea.fill(sampleText);

  const preview = page.locator(".preview-surface");
  await preview.locator(".tok", { hasText: "〔词01〕" }).waitFor({ timeout: 5000 });
  await preview.locator(".tok", { hasText: "〔号01〕" }).waitFor({ timeout: 5000 });
  const previewTextInit = await preview.innerText();
  assert.ok(previewTextInit.includes("合同编号 08883152688"), "裸编号 08883152688 不应被误杀");
  assert.ok(!previewTextInit.includes("电话号码 08883152688"), "电话号码后的 08883152688 应自动脱敏");

  // 划选临时术语点「仅本次」→ 〔临01〕
  await selectInTextarea(textarea, "临时术语");
  const pop = page.locator('[data-testid="source-selection-popover"]');
  await pop.waitFor({ timeout: 5000 });
  await pop.locator('[data-testid="selection-session-only-btn"]').click();

  const linTok = preview.locator(".tok", { hasText: "〔临01〕" });
  await linTok.waitFor({ timeout: 5000 });
  const linCls = await linTok.getAttribute("class");
  assert.ok(linCls && linCls.includes("source-session"), `〔临01〕应包含 source-session 样式类，实际为: ${linCls}`);
  const linBorderStyle = await linTok.evaluate((el) => getComputedStyle(el).borderTopStyle);
  assert.equal(linBorderStyle, "dashed", "〔临01〕应为虚线边框");

  // 永久词库〔词01〕仍为实线、无 source-session
  const ciTok = preview.locator(".tok", { hasText: "〔词01〕" });
  const ciCls = await ciTok.getAttribute("class");
  assert.ok(ciCls && !ciCls.includes("source-session"), "永久词库〔词01〕不应包含 source-session");
  const ciBorderStyle = await ciTok.evaluate((el) => getComputedStyle(el).borderTopStyle);
  assert.equal(ciBorderStyle, "solid", "永久词库〔词01〕应为实线边框");

  // 点击〔临01〕打开 Inspector → 点「加入词库…」验证默认分类回落为「自」
  await linTok.click();
  const inspector = page.locator('[data-testid="token-inspector"]');
  await inspector.waitFor({ timeout: 5000 });
  assert.ok((await inspector.innerText()).includes("仅本次会话"), "Inspector 应标明仅本次会话");
  const inspTokCls = await inspector.locator(".tok").getAttribute("class");
  assert.ok(inspTokCls && inspTokCls.includes("source-session"), "Inspector 内胶囊应带 source-session");
  await page.screenshot({ path: path.join(OUT_DIR, "01-session-temp-lin01-vs-dict-term.png") });

  await inspector.locator('[data-testid="inspector-upgrade-dict-btn"]').click();
  const modal = page.locator('[data-testid="add-to-dict-modal"]');
  await modal.waitFor({ timeout: 5000 });
  assert.equal(
    await modal.locator('[data-testid="add-dict-cat-select"]').inputValue(),
    "自",
    "〔临01〕加入词库默认分类应回落为「自」"
  );
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden", timeout: 3000 });

  // 金额、日期和裸数字各走专用入口，仍只在本次生效。
  for (const [term, kind, token] of [
    ["2026年12月20日", "日期", "〔日01〕"],
    ["380万元", "金额", "〔金01〕"],
    ["10000", "金额", "〔金02〕"],
  ]) {
    await selectInTextarea(textarea, term);
    await pop.waitFor({ timeout: 5000 });
    const quick = pop.getByTestId("selection-hint-quick-btn");
    assert.equal(await quick.innerText(), `仅本次按${kind}脱敏`);
    assert.equal(await pop.getByTestId("selection-session-only-btn").count(), 0);
    await quick.click();
    const marked = preview.locator(".tok", { hasText: token });
    await marked.waitFor({ timeout: 5000 });
    assert.match(await marked.getAttribute("class"), /source-session/);
    assert.ok(!(await preview.innerText()).includes(term), `${term} 应被替换`);
  }
  await page.screenshot({ path: path.join(OUT_DIR, "02-session-semantic-and-labelled-phone.png") });

  // ── 场景 3：设置中自定义标签拦截保留代号「临」 ──
  await page.locator('[data-testid="settings-btn"]').click();
  const settingsNavRules = page.locator('[data-testid="settings-nav-rules"]');
  await settingsNavRules.waitFor({ timeout: 5000 });
  await settingsNavRules.click();
  const tagCodeInput = page.locator('[data-testid="custom-tag-code-input"]');
  const tagLabelInput = page.locator('[data-testid="custom-tag-label-input"]');
  await tagCodeInput.waitFor({ timeout: 5000 });
  await tagCodeInput.fill("临");
  await tagLabelInput.fill("测试临时");
  await page.locator('[data-testid="custom-tag-add-btn"]').click();
  const errEl = page.locator('[data-testid="custom-tag-error"]');
  await errEl.waitFor({ timeout: 5000 });
  await errEl.scrollIntoViewIfNeeded();
  assert.ok((await errEl.innerText()).includes("「临」为「仅本次」临时脱敏保留代号"), "应拦截保留代号「临」");
  await page.screenshot({ path: path.join(OUT_DIR, "03-custom-tag-reserved-lin.png") });
  await page.keyboard.press("Escape");

  // ── 场景 4 & 5：词库页 18 类同步 + 克制筛选栏 + 动态浮现「电话号码 (4)」 ──
  await page.locator('[data-testid="dict-tab-btn"]').click();
  await page.locator('[data-testid="dict-single-add-toggle-btn"]').click();
  const addSelectValues = await page
    .locator('[data-testid="dict-add-cat-select"] option')
    .evaluateAll((els) => els.map((e) => e.value));
  assert.deepEqual(addSelectValues, EXPECTED_18_CODES, "单条添加下拉应含完整 18 个常规分类");

  await page.locator('[data-testid="dict-batch-paste-toggle-btn"]').click();
  const batchSelect = page.locator('[data-testid="dict-batch-paste-cat-select"]');
  await batchSelect.waitFor({ timeout: 5000 });

  const batchOptValues = await batchSelect
    .locator("option")
    .evaluateAll((els) => els.map((e) => e.value));
  assert.deepEqual(batchOptValues, EXPECTED_18_CODES, "批量导入下拉应含完整 18 个常规分类");

  // 末尾的「更多分类 ▾」是 v0.3.46（反馈 #44）加的折叠菜单，不算分类
  // 导入前筛选栏应保持克制（全部 + 自/企/人/项/区/址 + 历史词条，无 0 计数「电话号码」）
  const pillsBefore = await page.locator(".dict-toolbar .filter-pill:not(.filter-pill-more)").allInnerTexts();
  assert.deepEqual(pillsBefore, ["全部 (1)", "自定义 (0)", "单位 (0)", "人名 (0)", "项目 (0)", "地域 (0)", "地址 (0)", "专词（旧） (1)"]);
  assert.ok(!pillsBefore.some((t) => t.startsWith("电话号码")), "导入前不应显示 0 计数的电话号码胶囊");

  await batchSelect.selectOption("号");
  const batchTa = page.locator('[data-testid="dict-batch-paste-textarea"]');
  const phonePlaceholder = await batchTa.getAttribute("placeholder");
  assert.ok(phonePlaceholder && phonePlaceholder.includes("010-55501234"), "placeholder 应随电话号码分类联动");
  await batchTa.fill("08883152688\n0878-3012345\n0871 63123456\n13800138000");
  await page.screenshot({ path: path.join(OUT_DIR, "04-dict-batch-paste-18-cats.png") });

  await page.locator('[data-testid="dict-batch-paste-confirm-btn"]').click();
  const phonePill = page.locator('[data-testid="dict-filter-pill-号"]');
  await phonePill.waitFor({ timeout: 5000 });
  assert.equal((await phonePill.innerText()).trim(), "电话号码 (4)");
  await phonePill.click();

  const rows = page.locator(".dict-row");
  assert.equal(await rows.count(), 4, "筛选「电话号码」后应显示 4 条词条");
  await rows.first().locator('[data-testid="dict-cat-badge-btn"]').click();
  const catMenu = page.locator('[data-testid="dict-cat-menu"]');
  await catMenu.waitFor({ timeout: 5000 });
  const menuOptCount = await catMenu.locator('[role="menuitemradio"]').count();
  assert.equal(menuOptCount, 18, "行内改类菜单应含完整 18 项常规分类");
  await page.screenshot({ path: path.join(OUT_DIR, "05-dict-batch-import-phone-dynamic-pill.png") });

  await context.close();
  assert.equal(errors.length, 0, `页面存在运行时错误:\n${errors.join("\n")}`);
  console.log("ALL FEEDBACK #40 & #41 CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
