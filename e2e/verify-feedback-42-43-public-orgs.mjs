// 端到端验证反馈 #42 / #43（通用 5 槽位公共机构构词引擎 + 顶栏「单位 2/2 ▾」下拉白盒开关）：
// 1. 1283x809 视口：顶栏无溢出/截断，「单位 2/2 ▾」下拉双子开关 + 白盒预览 + 与偏好设置双向同步
// 2. 1:1 复现反馈 #42 全部 3 组 8 例（关地域 0/2 + 词库含碎片词 `中国共产党`/`委员会宣传部`/地名别名组）
// 3. 反馈 #43 全量 19 项党委后缀 + 8 大公共机构体系 + 关地域 0/2 空词库下散落裸地名不误脱
// 4. 误杀护栏矩阵 + 对称白名单守卫
// 5. 「地域 2/2 ▾」纯净解耦文案 + 完整脱敏→还原闭环（100% 无损）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1462);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261221-feedback-42-43-public-orgs"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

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

// v0.3.58 起默认保留类型后缀（〔企01〕宣传部）；这里核对整词识别范围，关掉后每个词应只剩一个标记。
const BASE_SETTINGS = {
  version: 1,
  acceptedDisclaimerVersion: 1,
  onboardingCompleted: true,
  rules: { keepEntitySuffix: false },
};

async function openApp({
  width = 1283,
  height = 809,
  colorScheme = "light",
  settings = BASE_SETTINGS,
  dictRaw = "",
  whitelist = [],
} = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([sKey, sVal, customDict, wl]) => {
      if (!localStorage.getItem(sKey)) localStorage.setItem(sKey, sVal);
      const dictKey = "wuming_redaction_dictionary_v1";
      if (!localStorage.getItem(dictKey)) {
        localStorage.setItem(
          dictKey,
          JSON.stringify({
            version: 1,
            dictRaw: customDict,
            whitelist: wl,
          })
        );
      }
    },
    [SETTINGS_KEY, JSON.stringify(settings), dictRaw, whitelist]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

async function createDocWithText(page, text) {
  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.locator('[data-testid="redact-source-textarea"]');
  await textarea.waitFor({ state: "visible" });
  await textarea.fill(text);
  await page.waitForTimeout(340);
}

async function step(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
}

try {
  await step("1. 1283x809 顶栏「单位 2/2 ▾」布局无溢出、白盒预览与设置页双向同步", async () => {
    const { context, page } = await openApp({ width: 1283, height: 809 });

    // 核对规则栏在 1283x809 下不溢出、不横向滚动截断
    const barLayout = await page.evaluate(() => {
      const bar = document.querySelector(".rule-bar");
      const switches = document.querySelector(".rule-switches");
      if (!bar || !switches) return null;
      const barRect = bar.getBoundingClientRect();
      const swRect = switches.getBoundingClientRect();
      return {
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        barHeight: Math.round(barRect.height),
        switchesRightOverflow: swRect.right > barRect.right + 1,
      };
    });
    assert.ok(barLayout, "rule-bar must exist");
    assert.equal(barLayout.docOverflow, false, `水平溢出：${JSON.stringify(barLayout)}`);
    assert.equal(barLayout.switchesRightOverflow, false, `规则栏右侧溢出：${JSON.stringify(barLayout)}`);

    // 展开「单位 2/2 ▾」下拉检查双子开关与白盒预览
    const orgGroup = page.locator('[data-testid="rule-group-org"]');
    await orgGroup.waitFor({ state: "visible" });
    const triggerText = (await orgGroup.locator(".rule-group-trigger").innerText()).trim();
    assert.ok(triggerText.startsWith("3/3"), `默认应为 3/3，实际：${triggerText}`);

    await orgGroup.locator(".rule-group-trigger").click();
    const orgPreview = page.locator('[data-testid="org-menu-preview"]');
    await orgPreview.waitFor({ state: "visible" });
    const previewOnText = await orgPreview.innerText();
    assert.ok(
      previewOnText.includes("〔企01〕") && previewOnText.includes("〔企02〕"),
      `开启态白盒预览错误：${previewOnText}`
    );
    await page.screenshot({ path: path.join(OUT_DIR, "01-topbar-org-dropdown-1283x809.png") });

    // 关闭「党政与公共机构」子开关 -> 白盒预览切回拆分态，且与偏好设置同步
    await page.locator('[data-testid="rule-regionMergeOrgSuffix"] input').click();
    await page.waitForTimeout(200);
    const previewOffText = await orgPreview.innerText();
    assert.ok(
      previewOffText.includes("中共〔区01〕委宣传部"),
      `关闭态白盒预览错误：${previewOffText}`
    );
    const triggerAfterOff = (await orgGroup.locator(".rule-group-trigger").innerText()).trim();
    assert.ok(triggerAfterOff.startsWith("2/3"), `关闭 1 项后应为 2/3，实际：${triggerAfterOff}`);

    // 打开偏好设置核对双向同步（应已同步为未勾选），再在设置页重新开启并回主栏校验恢复 2/2
    await page.keyboard.press("Escape");
    await page.locator('[data-testid="settings-btn"]').click();
    await page.locator('[data-testid="settings-nav-rules"]').click();
    const settingToggle = page.locator('[data-testid="region-merge-org-suffix-toggle"]');
    await settingToggle.scrollIntoViewIfNeeded();
    assert.equal(await settingToggle.isChecked(), false, "偏好设置开关应与顶栏同步为关闭");

    await settingToggle.click();
    await page.waitForTimeout(200);
    assert.equal(await settingToggle.isChecked(), true);
    const settingsWhitebox = await page
      .locator('[data-testid="region-merge-org-whitebox-example"]')
      .innerText();
    assert.ok(
      settingsWhitebox.includes("〔企01〕") && settingsWhitebox.includes("〔企02〕"),
      settingsWhitebox
    );
    await page.screenshot({ path: path.join(OUT_DIR, "05-settings-public-org-sync.png") });

    await page.getByRole("button", { name: "完成" }).click();
    await page.waitForTimeout(180);
    const triggerRestored = (await orgGroup.locator(".rule-group-trigger").innerText()).trim();
    assert.ok(triggerRestored.startsWith("3/3"), `设置页开启后顶栏应同步恢复 3/3：${triggerRestored}`);

    // 检查「地域 2/2 ▾」下拉已清理旧提示并更新为纯净解耦文案
    await page.locator('[data-testid="rule-group-region"] .rule-group-trigger').click();
    const regionHint = await page.locator('[data-testid="region-menu-org-merge-hint"]').innerText();
    assert.ok(
      regionHint.includes("裸地名") && regionHint.includes("单位"),
      `地域下拉文案未更新：${regionHint}`
    );
    await page.screenshot({ path: path.join(OUT_DIR, "06-region-dropdown-decoupled.png") });

    await context.close();
  });

  await step("2. 1:1 复现反馈 #42（关地域 0/2 + 词库碎片词）及还原闭环", async () => {
    const FB42_DICT = [
      "中国共产党 => 企",
      "委员会宣传部 => 企",
      "云南省 => 区",
      "楚雄彝族自治州 | 楚雄州 => 区",
      "永仁县 => 区",
      "楚雄市 => 区",
      "龙川镇 => 区",
    ].join("\n");

    const FB42_TEXT = [
      "中国共产党云南省委员会宣传部",
      "中国共产党楚雄彝族自治州委员会宣传部",
      "中国共产党永仁县委员会宣传部",
      "中共云南省委宣传部",
      "中共楚雄州委宣传部",
      "中共永仁县委宣传部",
      "中国共产党楚雄市龙川镇委员会",
      "中共楚雄市龙川镇党委",
    ].join("\n");

    const { context, page } = await openApp({
      dictRaw: FB42_DICT,
      settings: {
        ...BASE_SETTINGS,
        rules: {
          keepEntitySuffix: false,
          regionAdmin: false,
          regionTown: false,
        },
      },
    });
    await createDocWithText(page, FB42_TEXT);

    const preview = await page.locator(".preview-surface").innerText();
    const lines = preview.split("\n").map((l) => l.trim());
    assert.deepEqual(
      lines,
      ["〔企01〕", "〔企02〕", "〔企03〕", "〔企04〕", "〔企05〕", "〔企06〕", "〔企07〕", "〔企08〕"],
      `反馈 #42 全部 8 例应整词合并为单单位占位符：${JSON.stringify(lines)}`
    );
    await page.screenshot({ path: path.join(OUT_DIR, "02-feedback-42-region-off-dict-fragments.png") });

    // 验证脱敏→还原闭环（点击顶部「文档还原」并把脱敏文本粘贴还原）
    await page.locator(".segmented .seg-btn", { hasText: "文档还原" }).click();
    await page.waitForSelector('[data-testid="restore-ai-textarea"]');
    const restoreTextarea = page.locator('[data-testid="restore-ai-textarea"]');
    await restoreTextarea.fill(lines.join("\n"));
    await page.waitForTimeout(300);
    const restoredText = (await page.locator(".preview-surface").innerText()).trim();
    assert.equal(restoredText, FB42_TEXT, `还原结果必须 100% 字节一致：\n${restoredText}`);
    await page.screenshot({ path: path.join(OUT_DIR, "07-feedback-42-restore-roundtrip.png") });

    await context.close();
  });

  await step("3. 反馈 #43 全量 19 项后缀 + 8 大公共机构体系 + 关地域空词库不误脱裸地名", async () => {
    const FB43_AND_SECTORS = [
      "中国共产党永仁县委员会办公室",
      "中国共产党永仁县委员会组织部",
      "中国共产党永仁县委员会宣传部",
      "中国共产党永仁县委员会统一战线工作部",
      "中国共产党永仁县委员会政法委员会",
      "中国共产党永仁县委员会政策研究室",
      "中国共产党永仁县委员会网络安全和信息化委员会办公室",
      "中国共产党永仁县委员会机构编制委员会办公室",
      "中国共产党永仁县委员会机关工作委员会",
      "中国共产党永仁县委员会机要和保密局",
      "中国共产党永仁县委员会巡察工作领导小组办公室",
      "中国共产党永仁县委员会老干部局",
      "中国共产党永仁县委员会全面深化改革委员会办公室",
      "中国共产党永仁县委员会国家安全委员会办公室",
      "中国共产党永仁县委员会财经委员会办公室",
      "中国共产党永仁县委员会外事工作委员会办公室",
      "中国共产党永仁县委员会审计委员会办公室",
      "中国共产党永仁县委员会教育工作领导小组秘书组",
      "中国共产党永仁县委员会巡视工作联络办公室",
      "中共楚雄州委宣传部",
      "中共永仁县莲池乡党委",
      "中共楚雄市鹿城街道党工委",
      "云南省人大常委会法制工作委员会",
      "永仁县人民政府防汛抗旱指挥部办公室",
      "政协云南省委员会办公厅",
      "民盟云南省委员会",
      "共青团永仁县委员会",
      "国家税务总局楚雄市税务局",
      "中国人民银行云南省分行",
      "散落裸地名：云南省楚雄彝族自治州永仁县莲池乡和楚雄州均不脱敏。",
    ].join("\n");

    const { context, page } = await openApp({
      dictRaw: "",
      settings: {
        ...BASE_SETTINGS,
        rules: {
          keepEntitySuffix: false,
          regionAdmin: false,
          regionTown: false,
        },
      },
    });
    await createDocWithText(page, FB43_AND_SECTORS);

    const preview = await page.locator(".preview-surface").innerText();
    const lines = preview.split("\n").map((l) => l.trim());
    assert.equal(lines.length, 30);
    for (let i = 0; i < 29; i += 1) {
      assert.ok(
        /^〔企\d+〕$/.test(lines[i]),
        `第 ${i + 1} 行应为单个 〔企XX〕，实际：${lines[i]}`
      );
    }
    assert.equal(
      lines[29],
      "散落裸地名：云南省楚雄彝族自治州永仁县莲池乡和楚雄州均不脱敏。",
      `关闭地域开关时散落裸地名不得被误脱：${lines[29]}`
    );
    await page.screenshot({ path: path.join(OUT_DIR, "03-feedback-43-19-suffixes-and-8-sectors.png") });

    await context.close();
  });

  await step("4. 商业误杀护栏矩阵 + 对称白名单守卫", async () => {
    const GUARD_TEXT = [
      "1. 北京市办公室与上海市研究室（另含北京办公室）",
      "2. 云南省委托第三方评估",
      "3. 永仁县委派工作组核查",
      "4. 昆明市委任干部，永仁县委员代表发言",
      "5. 中国共产党云南省委员会召开安全生产委员会会议",
      "6. 云南省人民政府关于成立防汛抗旱指挥部的通知",
      "7. 请办公室、宣传部、组织部、党委、委员会落实，老乡党聚会不涉密",
      "8. 中国共产党云南省委员会宣传部与中共楚雄州委宣传部（白名单放行后者）",
      "9. 中国共产党领导下请宣传部协助",
    ].join("\n");

    const { context, page } = await openApp({
      dictRaw: "",
      whitelist: ["中国共产党", "宣传部", "办公室", "中共楚雄州委宣传部"],
      settings: BASE_SETTINGS,
    });
    await createDocWithText(page, GUARD_TEXT);

    const preview = await page.locator(".preview-surface").innerText();
    const lines = preview.split("\n").map((l) => l.trim());
    assert.equal(lines[0], "1. 〔区01〕办公室与〔区02〕研究室（另含北京办公室）", lines[0]);
    assert.equal(lines[1], "2. 〔区03〕委托第三方评估", lines[1]);
    assert.equal(lines[2], "3. 〔区04〕委派工作组核查", lines[2]);
    assert.equal(lines[3], "4. 〔区05〕委任干部，〔区04〕委员代表发言", lines[3]);
    assert.equal(lines[4], "5. 〔企01〕召开安全生产委员会会议", lines[4]);
    assert.equal(lines[5], "6. 〔企02〕关于成立防汛抗旱指挥部的通知", lines[5]);
    assert.equal(lines[6], "7. 请办公室、宣传部、组织部、党委、委员会落实，老乡党聚会不涉密", lines[6]);
    assert.equal(lines[7], "8. 〔企03〕与中共楚雄州委宣传部（白名单放行后者）", lines[7]);
    assert.equal(lines[8], "9. 中国共产党领导下请宣传部协助", lines[8]);
    await page.screenshot({ path: path.join(OUT_DIR, "04-false-positive-guards-and-whitelist.png") });

    await context.close();
  });

  assert.equal(errors.length, 0, `页面控制台/运行时报错：\n${errors.join("\n")}`);
  console.log("ALL FEEDBACK #42/#43 PUBLIC-ORG E2E CHECKS PASSED (0 console/page errors)");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
