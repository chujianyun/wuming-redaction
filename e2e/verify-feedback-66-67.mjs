// 端到端验证反馈 #66 / #67（v0.3.57）：
// 1. #66：1283×809 视口下，右侧预览栏模式条文案精简为「仿真替换 / 编号替换 / 不可逆掩码 / 保留后缀 / 金额缩放」；
//         默认状态、同时开启「保留后缀 + 金额缩放（×系数）」状态、以及「不可逆掩码（不生成 .wmap）」状态下
//         均严格单行（高度 <= 42px、无横向溢出），并与左侧 .office-readonly-bar（min-height: 40px）高度对齐（偏差 <= 1px）。
// 2. #67：「拟真假数据」全面更名为「仿真替换」，覆盖模式栏按钮、Toast 提示、设置页下拉与说明、
//         导出弹窗与批量还原页「仿真还原模式」徽标。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1479);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261224-feedback-66-67"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

function buildSampleDict() {
  return [
    "清河县永安镇星河村委会 => 企",
    "海湾二期风电项目 | 海湾二期 => 项",
    "陈明远 => 人",
  ].join("\n");
}

const SAMPLE_TEXT = [
  "关于开展2026年12月基层调研的通知",
  "",
  "1. 调研单位：清河县永安镇星河村委会",
  "2. 联系地址：海阳市明湖街道云山路198号翠庭小区",
  "3. 时间安排：2026年12月1日至2026年12月5日",
  "4. 预算金额：营收 4850万元、成本 2910万元",
  "5. 联系人：陈明远（13800138000）",
].join("\n");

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
const metrics = {};

async function shot(page, name) {
  const out = path.join(OUT_DIR, name);
  await page.screenshot({ path: out });
  console.log("  screenshot:", out);
}

async function measureStrip(page, label) {
  const info = await page.evaluate(() => {
    const strip = document.querySelector('[data-testid="preview-mode-strip"]');
    const stripRect = strip.getBoundingClientRect();
    const overflow = strip.scrollWidth > strip.clientWidth + 1;

    // 临时测量同栏真实的 .office-readonly-bar 样式高度（与原格式 DOCX 打开时完全一致）
    const leftPane = document.querySelector('[data-testid="redact-source-textarea"]').closest(".pane");
    let leftBar = leftPane.querySelector(".office-readonly-bar");
    let injected = false;
    if (!leftBar) {
      leftBar = document.createElement("div");
      leftBar.className = "office-readonly-bar";
      leftBar.innerHTML =
        '<span>原格式文件默认只读，导出时直接按原 XML 结构安全替换</span>' +
        '<button type="button" class="btn btn-sm">转为纯文本副本编辑</button>';
      leftPane.insertBefore(leftBar, leftPane.querySelector(".pane-body"));
      injected = true;
    }
    const leftRect = leftBar.getBoundingClientRect();
    const result = {
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
      rightStripW: Math.round(stripRect.width),
      rightStripH: Math.round(stripRect.height),
      leftBarH: Math.round(leftRect.height),
      diffPx: Math.round(Math.abs(stripRect.height - leftRect.height)),
      overflow,
      childrenTops: [...strip.children].map((el) => ({
        text: el.textContent.trim().replace(/\s+/g, " "),
        top: Math.round(el.getBoundingClientRect().top),
      })),
    };
    if (injected) leftBar.remove();
    return result;
  });

  metrics[label] = info;
  console.log(`  [${label}]`, JSON.stringify(info));
  assert.ok(info.rightStripH <= 42, `${label}: strip height ${info.rightStripH}px > 42px (wrapped!)`);
  assert.ok(info.diffPx <= 1, `${label}: left/right bar height diff ${info.diffPx}px > 1px`);
  assert.equal(info.overflow, false, `${label}: horizontal overflow detected`);
  const tops = info.childrenTops.map((c) => c.top);
  assert.ok(
    Math.max(...tops) - Math.min(...tops) <= 6,
    `${label}: children wrapped onto multiple rows: ${JSON.stringify(info.childrenTops)}`
  );
  return info;
}

try {
  const context = await browser.newContext({
    viewport: { width: 1283, height: 809 },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  const now = new Date().toISOString();
  await page.addInitScript(
    ([sKey, pKey, dictRaw, ts]) => {
      localStorage.setItem(
        sKey,
        JSON.stringify({
          version: 1,
          acceptedDisclaimerVersion: 1,
          showDisclaimerOnStartup: false,
          onboardingCompleted: true,
        })
      );
      localStorage.setItem(
        pKey,
        JSON.stringify({
          default: {
            version: 1,
            id: "default",
            name: "通用",
            dictRaw,
            whitelist: [],
            updatedAt: ts,
          },
        })
      );
    },
    [SETTINGS_KEY, PROFILES_KEY, buildSampleDict(), now]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });

  // 加载示例文档并替换为虚构测试文本
  await page.getByTestId("load-sample-docs-btn").click();
  await page.waitForTimeout(250);
  const srcArea = page.getByTestId("redact-source-textarea");
  await srcArea.fill(SAMPLE_TEXT);
  await page.waitForTimeout(350);

  // 断言精简后的文案（#66 & #67）
  assert.equal((await page.getByTestId("mode-btn-placeholder").innerText()).trim(), "编号替换");
  assert.equal((await page.getByTestId("mode-btn-synthetic").innerText()).trim(), "仿真替换");
  assert.equal((await page.getByTestId("mode-btn-mask").innerText()).trim(), "不可逆掩码");
  assert.equal((await page.getByTestId("keep-suffix-label").innerText()).trim(), "保留前后缀");
  assert.ok(
    (await page.getByTestId("amount-scale-label").innerText()).trim().startsWith("金额缩放"),
    "amount scale chip must start with 金额缩放"
  );

  // 场景 1：默认占位符 + 保留后缀（开启）
  await page.getByTestId("keep-suffix-toggle").check();
  await page.waitForTimeout(250);
  await measureStrip(page, "01_placeholder_with_suffix");
  await shot(page, "01-1283-placeholder-aligned.png");

  // 场景 2：占位符 + 保留后缀 + 金额缩放（带 ×系数 徽标）
  await page.getByTestId("amount-scale-toggle").check();
  await page.waitForTimeout(300);
  const badgeText = (await page.getByTestId("amount-scale-badge").innerText()).trim();
  assert.match(badgeText, /^×\d/, `unexpected scale badge text: ${badgeText}`);
  await measureStrip(page, "02_placeholder_suffix_and_scale");
  await shot(page, "02-1283-scale-badge-single-row.png");

  // 场景 3：切换「仿真替换」并验证选中状态与正文仿真替换
  await page.getByTestId("mode-btn-synthetic").click();
  await page.waitForTimeout(300);
  const synPreview = await page.locator(".preview-surface").innerText();
  assert.ok(!synPreview.includes("陈明远"), "person must be replaced in synthetic mode");
  assert.ok(!synPreview.includes("清河县永安镇星河村委会"), "org must be replaced in synthetic mode");
  assert.ok(!synPreview.includes("〔"), "synthetic mode must not emit placeholder brackets");
  // d521720 起切换模式不再弹提示，改看按钮的选中状态。
  assert.match((await page.getByTestId("mode-btn-synthetic").getAttribute("class")) || "", /active/);
  await measureStrip(page, "03_synthetic_replace");
  await shot(page, "03-1283-synthetic-replace.png");

  // 场景 4：切换「不可逆掩码」：没有旧徽标，按钮说明写清无法还原，单行不折行
  await page.getByTestId("mode-btn-mask").click();
  await page.waitForTimeout(250);
  assert.equal(await page.getByTestId("mode-mask-notice").count(), 0);
  const maskTitle = (await page.getByTestId("mode-btn-mask").getAttribute("title")) || "";
  assert.match(maskTitle, /导出后无法还原，也不生成还原钥匙/, `unexpected mask title: ${maskTitle}`);
  await measureStrip(page, "04_mask_with_notice");
  await shot(page, "04-1283-mask-single-row.png");

  // 场景 5：设置页下拉选项与批量还原页「仿真还原模式」徽标
  await page.getByTestId("mode-btn-synthetic").click();
  await page.waitForTimeout(250);
  await page.getByTestId("settings-btn").click();
  await page.getByTestId("settings-nav-rules").click();
  await page.waitForTimeout(200);
  const cards = page.getByTestId("settings-redaction-mode-cards");
  const cardLabels = await cards.locator(".redaction-mode-card").allInnerTexts();
  assert.deepEqual(await cards.locator(".redaction-mode-card-title span").allTextContents(),
    ["仿真替换", "编号替换", "不可逆掩码"]);
  assert.equal(await cards.locator(".mode-synthetic input").isChecked(), true);
  assert.ok(cardLabels[0].includes("仿真替换") && cardLabels[0].includes("推荐"), `unexpected synthetic card: ${cardLabels[0]}`);
  assert.ok(cardLabels[1].includes("编号替换") && cardLabels[1].includes("逐项核对"), `unexpected placeholder card: ${cardLabels[1]}`);
  assert.ok(cardLabels[2].includes("不可逆掩码") && cardLabels[2].includes("对外公示"), `unexpected mask card: ${cardLabels[2]}`);
  await shot(page, "05-settings-dropdown.png");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);

  // 验证批量还原页显示「仿真还原模式」徽标
  await page.getByRole("button", { name: "批量还原" }).click();
  await page.waitForTimeout(250);
  await page.getByTestId("restore-ai-textarea").fill(synPreview);
  await page.waitForTimeout(300);
  const restoreBadge = (await page.getByTestId("restore-synthetic-badge").innerText()).trim();
  assert.equal(restoreBadge, "仿真还原模式", `unexpected restore badge: ${restoreBadge}`);
  await shot(page, "06-restore-synthetic-badge.png");

  assert.equal(errors.length, 0, `unexpected console/page errors: ${errors.join(" | ")}`);
  fs.writeFileSync(
    path.join(OUT_DIR, "metrics.json"),
    JSON.stringify(metrics, null, 2) + "\n"
  );
  console.log("PASS: feedback #66 / #67 E2E verification completed with 0 errors.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
