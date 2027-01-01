// 端到端验证反馈 #44 / #45 / #46（方案 A1 + 方案 B1）：
// 1. 1283×809 复现 212 条词库（含公文文号/电话号码等 10 个分类胶囊）：.dict-toolbar 严格单行 (<=48px)，
//    溢出分类自动收入「更多分类 ▾」，选中折叠项后回显蓝底激活态「{分类名} ({count}) ▾」且仍单行不溢出；
// 2. 顶栏「更多 ▾」独立危险区完整覆盖 4 种清空态（全部 / 单分类 / 仅搜索 / 分类+搜索交集）+ 专属词库包名提示 + 撤销闭环，
//    且 .dict-toolbar 中彻底移除「删除当前筛选」与「清理自动词条」；
// 3. 1040×760 窄窗同样严格单行且下拉不裁切；1320×871 宽度充足时不显示「更多分类 ▾」；
// 4. 反馈 #45：前端 publicOrgRules.ts 1:1 覆盖 5 级全称、工委简称、无主体直连与中共左前缀、合音省字式、通用兜底及无地名误杀护栏。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1466);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261221-feedback-44-45-46")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

function build212EntriesDict() {
  const lines = [];
  for (let i = 1; i <= 58; i += 1) lines.push(`示例单位${i} => 企`);
  for (let i = 1; i <= 5; i += 1) lines.push(`示例人员${i} => 人`);
  const specialTowns = [
    "景哈哈尼族乡",
    "永兴傈僳族乡",
    "芒宽彝族傣族乡",
    "杨柳白族彝族乡",
    "瓦房彝族苗族乡",
  ];
  for (const t of specialTowns) lines.push(`${t} => 区`);
  for (let i = 1; i <= 140; i += 1) lines.push(`示例村镇${i} => 区`);
  lines.push("一州一策 => 敏");
  lines.push("彝族年 => 敏");
  lines.push("云财预〔2026〕12号 => 文");
  lines.push("08883152688 => 号");
  return lines.join("\n");
}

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

async function openApp({ width = 1283, height = 809, dictRaw = "" } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([sKey, dKey, raw]) => {
      if (!localStorage.getItem(sKey)) {
        localStorage.setItem(
          sKey,
          JSON.stringify({
            version: 1,
            acceptedDisclaimerVersion: 1,
            onboardingCompleted: true,
            // v0.3.58 起默认保留类型后缀（〔企01〕宣传部）；这里核对整词识别范围，关掉后每个词应只剩一个标记。
            rules: { keepEntitySuffix: false },
          })
        );
      }
      if (!localStorage.getItem(dKey) && raw !== null) {
        const now = new Date().toISOString();
        localStorage.setItem(
          dKey,
          JSON.stringify({
            default: {
              version: 1,
              id: "default",
              name: "通用",
              dictRaw: raw,
              whitelist: ["国家发改委", "财政部", "国务院"],
              updatedAt: now,
            },
            proj_demo: {
              version: 1,
              id: "proj_demo",
              name: "永仁巡察专包",
              dictRaw: "专项测试单位A => 企\n专项测试人员B => 人",
              whitelist: [],
              updatedAt: now,
            },
          })
        );
      }
    },
    [SETTINGS_KEY, PROFILES_KEY, dictRaw]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

async function inspectToolbarLayout(page) {
  return page.evaluate(() => {
    const toolbar = document.querySelector(".dict-toolbar");
    const row = toolbar?.querySelector(".filter-pills-row");
    const pills = Array.from(toolbar?.querySelectorAll(".filter-pill") ?? []);
    const rowRect = row?.getBoundingClientRect();
    const tops = pills.map((el) => Math.round(el.getBoundingClientRect().top));
    const maxRight = pills.reduce(
      (max, el) => Math.max(max, Math.round(el.getBoundingClientRect().right)),
      0
    );
    return {
      toolbarHeight: Math.round(toolbar?.getBoundingClientRect().height ?? 0),
      toolbarLines: new Set(tops).size,
      pillCount: pills.length,
      pillTexts: pills.map((el) => el.textContent?.trim() ?? ""),
      overflowsRow: Boolean(rowRect && maxRight > Math.ceil(rowRect.right) + 2),
      hasInlineDelete: Boolean(toolbar?.querySelector('[data-testid="dict-batch-delete-btn"]')),
      hasInlineClearAuto: Boolean(toolbar?.innerText.includes("清理自动词条")),
    };
  });
}

try {
  // ==================== 1. 1283×809 复现 + 动态溢出折叠 + 4 态清空 ====================
  {
    const { context, page } = await openApp({
      width: 1283,
      height: 809,
      dictRaw: build212EntriesDict(),
    });
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.waitForSelector(".dict-toolbar");
    await page.waitForTimeout(200);

    const layout1283 = await inspectToolbarLayout(page);
    console.log("1283x809 dict toolbar:", JSON.stringify(layout1283));
    assert.equal(layout1283.toolbarLines, 1, "1283x809 筛选栏必须严格单行");
    assert.ok(layout1283.toolbarHeight <= 48, `1283x809 筛选栏高度异常: ${layout1283.toolbarHeight}`);
    assert.equal(layout1283.overflowsRow, false, "1283x809 胶囊不得超出容器右边界");
    assert.equal(layout1283.hasInlineDelete, false, "筛选栏不得残留删除当前筛选按钮");
    assert.equal(layout1283.hasInlineClearAuto, false, "筛选栏不得残留清理自动词条按钮");

    const moreFilterBtn = page.locator('[data-testid="dict-filter-more-btn"]');
    assert.ok(await moreFilterBtn.isVisible(), "10 分类在 1283x809 下应出现行尾「更多分类 ▾」");
    assert.equal((await moreFilterBtn.innerText()).trim(), "更多分类 ▾");
    await page.screenshot({ path: path.join(OUT_DIR, "01-dict-1283-single-line-overflow.png") });

    // 打开「更多分类 ▾」并选中折叠的「网址链接 (0)」
    await moreFilterBtn.click();
    const moreFilterMenu = page.locator('[data-testid="dict-filter-more-menu"]');
    await moreFilterMenu.waitFor({ state: "visible" });
    const termItem = page.locator('[data-testid="dict-filter-more-item-链"]');
    assert.ok(await termItem.isVisible(), "折叠菜单应包含溢出的「网址链接」");
    await page.screenshot({ path: path.join(OUT_DIR, "02-dict-1283-overflow-menu-open.png") });

    await termItem.click();
    await page.waitForTimeout(150);
    assert.equal(
      (await moreFilterBtn.innerText()).trim(),
      "网址链接 (0) ▾",
      "选中折叠项后行尾按钮应回显「网址链接 (0) ▾」"
    );
    assert.ok(
      await moreFilterBtn.evaluate((el) => el.classList.contains("active")),
      "选中折叠项后行尾按钮应呈蓝底激活态"
    );
    const layoutAfterActiveOverflow = await inspectToolbarLayout(page);
    assert.equal(layoutAfterActiveOverflow.toolbarLines, 1, "回显折叠分类后仍必须严格单行");
    assert.equal(layoutAfterActiveOverflow.overflowsRow, false, "回显折叠分类后不得溢出右边界");
    await page.screenshot({ path: path.join(OUT_DIR, "03-dict-1283-overflow-selected-active.png") });

    // 切回「全部」，校验 4 种清空态
    await page.locator('[data-testid="dict-filter-pill-all"]').click();
    await page.locator('[data-testid="dict-more-menu-btn"]').click();
    assert.equal(
      (await page.locator('[data-testid="dict-clear-all-btn"]').innerText()).trim(),
      "清空全部词库 (212)"
    );
    assert.equal(
      await page.locator('[data-testid="dict-clear-filtered-btn"]').count(),
      0,
      "全部且无搜索时不应显示第二项上下文清空"
    );
    await page.keyboard.press("Escape");

    // 态 ②：仅选中「敏感词（旧）」
    await moreFilterBtn.click();
    const legacy = moreFilterMenu.getByTestId("dict-filter-more-item-敏");
    assert.match(await legacy.innerText(), /敏感词（旧）/);
    await legacy.click();
    assert.equal(await page.locator(".dict-row").count(), 2);
    await page.waitForTimeout(100);
    const layoutFiltered = await inspectToolbarLayout(page);
    assert.equal(layoutFiltered.toolbarLines, 1, "选中分类后筛选栏仍严格单行");
    assert.equal(layoutFiltered.hasInlineDelete, false, "选中分类后筛选栏不得跳出删除按钮");
    await page.locator('[data-testid="dict-more-menu-btn"]').click();
    const clearSensBtn = page.locator('[data-testid="dict-clear-filtered-btn"]');
    assert.equal((await clearSensBtn.innerText()).trim(), "清空「敏感词（旧）」词库 (2)");
    await page.screenshot({ path: path.join(OUT_DIR, "04-dict-1283-more-menu-category-clear.png") });

    await clearSensBtn.click();
    const sensModalText = await page.getByRole("dialog").innerText();
    assert.ok(sensModalText.includes("确认清空「敏感词（旧）」词库的 2 条词条"));
    assert.ok(sensModalText.includes("其余分类词条不受影响"));
    await page.locator('[data-testid="dict-batch-delete-confirm-btn"]').click();
    await page.waitForTimeout(150);
    assert.equal(
      (await page.locator('[data-testid="dict-filter-pill-all"]').innerText()).trim(),
      "全部 (210)"
    );
    await page.locator('[data-testid="dict-undo-delete-btn"]').click();
    await page.waitForTimeout(150);
    assert.equal(
      (await page.locator('[data-testid="dict-filter-pill-all"]').innerText()).trim(),
      "全部 (212)"
    );

    // 态 ③：全部 + 搜索词
    await page.locator('[data-testid="dict-filter-pill-all"]').click();
    await page.locator('[data-testid="dict-search-input"]').fill("景哈");
    await page.waitForTimeout(200);
    await page.locator('[data-testid="dict-more-menu-btn"]').click();
    assert.equal(
      (await page.locator('[data-testid="dict-clear-filtered-btn"]').innerText()).trim(),
      "清空当前搜索结果 (1)"
    );
    await page.keyboard.press("Escape");

    // 态 ④：分类「地域」+ 搜索词「族乡」（5 条），严格只删这 5 条，其余 140 条地域不动
    await page.locator('[data-testid="dict-filter-pill-区"]').click();
    await page.locator('[data-testid="dict-search-input"]').fill("族乡");
    await page.waitForTimeout(200);
    await page.locator('[data-testid="dict-more-menu-btn"]').click();
    const clearCatSearchBtn = page.locator('[data-testid="dict-clear-filtered-btn"]');
    assert.equal((await clearCatSearchBtn.innerText()).trim(), "清空「地域」搜索结果 (5)");
    await page.screenshot({ path: path.join(OUT_DIR, "05-dict-1283-more-menu-cat-search-clear.png") });

    await clearCatSearchBtn.click();
    const catSearchModalText = await page.getByRole("dialog").innerText();
    assert.ok(catSearchModalText.includes("确认清空「地域」搜索结果的 5 条词条"));
    assert.ok(catSearchModalText.includes("该分类下其余词条及其他分类均不受影响"));
    await page.locator('[data-testid="dict-batch-delete-confirm-btn"]').click();
    await page.waitForTimeout(150);
    assert.equal(
      (await page.locator('[data-testid="dict-filter-pill-区"]').innerText()).trim(),
      "地域 (140)"
    );
    assert.equal(
      (await page.locator('[data-testid="dict-filter-pill-all"]').innerText()).trim(),
      "全部 (207)"
    );
    await page.locator('[data-testid="dict-undo-delete-btn"]').click();
    await page.waitForTimeout(150);
    assert.equal(
      (await page.locator('[data-testid="dict-filter-pill-all"]').innerText()).trim(),
      "全部 (212)"
    );
    await page.locator('[data-testid="dict-search-clear-btn"]').click();

    // 专属词库包弹窗明确提示包名
    await page.locator('[data-testid="dict-profile-switcher-trigger"]').click();
    await page.getByRole("menuitemradio", { name: /永仁巡察专包/ }).click();
    await page.waitForTimeout(150);
    await page.locator('[data-testid="dict-more-menu-btn"]').click();
    await page.locator('[data-testid="dict-clear-all-btn"]').click();
    const profileModalText = await page.getByRole("dialog").innerText();
    assert.ok(
      profileModalText.includes("永仁巡察专包"),
      `专属词库包清空弹窗应明确提示包名，实际: ${profileModalText}`
    );
    await page.getByRole("button", { name: "取消" }).click();

    // 切回通用包并测试 1040×760 窄窗
    await page.locator('[data-testid="dict-profile-switcher-trigger"]').click();
    await page.getByRole("menuitemradio", { name: /通用/ }).click();
    await page.setViewportSize({ width: 1040, height: 760 });
    await page.waitForTimeout(250);
    const layout1040 = await inspectToolbarLayout(page);
    console.log("1040x760 dict toolbar:", JSON.stringify(layout1040));
    assert.equal(layout1040.toolbarLines, 1, "1040x760 窄窗下筛选栏必须严格单行");
    assert.ok(layout1040.toolbarHeight <= 48, `1040x760 筛选栏高度异常: ${layout1040.toolbarHeight}`);
    assert.equal(layout1040.overflowsRow, false, "1040x760 胶囊不得溢出");
    await moreFilterBtn.click();
    await page.waitForTimeout(120);
    const menuBox1040 = await moreFilterMenu.boundingBox();
    assert.ok(
      menuBox1040 && menuBox1040.x >= 0 && menuBox1040.x + menuBox1040.width <= 1040,
      `1040px 折叠菜单不得被裁切: ${JSON.stringify(menuBox1040)}`
    );
    await page.screenshot({ path: path.join(OUT_DIR, "06-dict-1040-narrow-overflow.png") });

    await context.close();
    console.log("PASS #44 & #46: 1283/1040 单行溢出折叠、选中回显、4 态清空与包名确认全通过");
  }

  // ==================== 2. 1320×871 宽度充足时仍常驻「更多分类 ▾」（与左侧 1:1 全量对应，反馈 #48） ====================
  {
    const { context, page } = await openApp({
      width: 1320,
      height: 871,
      dictRaw: "华东能源集团有限公司 => 企\n张明远 => 人",
    });
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.waitForSelector(".dict-toolbar");
    await page.waitForTimeout(200);
    const layout1320 = await inspectToolbarLayout(page);
    assert.equal(layout1320.toolbarLines, 1);
    const moreBtn1320 = page.locator('[data-testid="dict-filter-more-btn"]');
    assert.ok(
      await moreBtn1320.isVisible(),
      "1320x871 下「更多分类 ▾」应常驻显示以便总览和维护全部分类"
    );
    await moreBtn1320.click();
    const menu1320 = page.locator('[data-testid="dict-filter-more-menu"]');
    await menu1320.waitFor({ state: "visible" });
    assert.equal(
      await menu1320.locator('[role="menuitemradio"]').count(),
      18,
      "「更多分类 ▾」展开后应包含全部 18 项内置分类"
    );
    await context.close();
    console.log("PASS #46/#48: 1320×871 宽度充足时常驻「更多分类 ▾」且展开含全量 18 项分类");
  }

  // ==================== 3. 反馈 #45 前端 1:1 实时预览验收 ====================
  {
    const { context, page } = await openApp({
      width: 1283,
      height: 809,
      dictRaw: "",
    });
    // 关闭地域 0/2，仅靠党政与公共机构整词识别验证 ID 45
    await page.locator('[data-testid="rule-group-region"] .rule-group-trigger').click();
    for (const tid of ["rule-regionAdmin", "rule-regionTown"]) {
      const cb = page.locator(`[data-testid="${tid}"] input[type="checkbox"]`);
      await cb.waitFor({ state: "visible" });
      if (await cb.isChecked()) await cb.uncheck();
    }
    await page.keyboard.press("Escape");

    await page.locator(".queue-pane").getByRole("button", { name: "+ 空白" }).click();
    const fb45Cases = [
      "中国共产党云南省委员会省直机关工作委员会",
      "中国共产党昆明市委员会市直机关工作委员会",
      "中国共产党楚雄彝族自治州委员会州直机关工作委员会",
      "中国共产党永仁县委员会县直机关工作委员会",
      "中国共产党五华区委员会区直机关工作委员会",
      "中共云南省委省直机关工委",
      "中共楚雄州委州直机关工委",
      "中共永仁县委县直机关工委",
      "云南省省直机关工作委员会",
      "中共云南省省直机关工作委员会",
      "中共云南省直属机关工作委员会",
      "云南省直机关工作委员会",
      "中共云南省直机关工作委员会",
      "楚雄州直机关工作委员会",
      "永仁县直机关工作委员会",
      "云南省直机关工委",
      "永仁县直机关工委",
      "中国共产党永仁县委员会机关工作委员会",
    ];
    const standaloneGuardLine =
      "抄送：省直机关工作委员会、州直机关工作委员会、县直机关工作委员会（无地名泛称不误脱）。";
    await page
      .locator(".editor-textarea")
      .fill([...fb45Cases, standaloneGuardLine].join("\n"));
    await page.waitForTimeout(300);

    const previewLines = (await page.locator(".preview-surface").innerText())
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    assert.equal(previewLines.length, fb45Cases.length + 1, `行数不符: ${previewLines.length}`);
    for (let i = 0; i < fb45Cases.length; i += 1) {
      assert.match(
        previewLines[i],
        /^〔企\d+〕$/,
        `第 ${i + 1} 行「${fb45Cases[i]}」应整体脱敏为单个〔企XX〕，实际: ${previewLines[i]}`
      );
    }
    assert.equal(
      previewLines[fb45Cases.length],
      standaloneGuardLine,
      `孤立无地名泛称不得误脱，实际: ${previewLines[fb45Cases.length]}`
    );
    await page.screenshot({ path: path.join(OUT_DIR, "07-feedback-45-organ-committee-preview.png") });
    await context.close();
    console.log("PASS #45: 18 种机关工作委员会全/简/合音/直连/兜底 + 孤立泛称护栏前端 1:1 验收通过");
  }

  assert.deepEqual(errors, [], `unexpected page/console errors: ${errors.join("; ")}`);
  console.log("ALL FEEDBACK #44 / #45 / #46 CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
