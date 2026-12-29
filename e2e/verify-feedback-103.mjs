// 端到端验证反馈 #103（方案 A：全端统一前置「自定义」+ 划词下拉 left: 0 防左裁切 + 保持添词默认「单位」）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1473);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const DICT_KEY = "wuming_redaction_dictionary_v1";

const EXPECTED_QUICK_CODES = ["自", "企", "人", "项", "区", "址"];
const EXPECTED_MORE_CODES = ["域", "链", "车", "账", "文", "密", "号", "证", "卡", "码", "邮", "网"];
const EXPECTED_ALL_18 = [...EXPECTED_QUICK_CODES, ...EXPECTED_MORE_CODES];
const EXPECTED_POPOVER_ORDER = [
  "selection-cat-custom",
  "selection-cat-企",
  "selection-cat-人",
  "selection-cat-项",
  "selection-cat-区",
  "selection-cat-址",
  "selection-cat-more",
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
  rules: {
    redactionMode: "synthetic",
    keepEntitySuffix: true,
  },
};

const SEED_DICT = [
  "公立医院 => 企",
  "李成军 => 人",
  "智慧医疗二期 => 项",
  "楚雄 => 区",
  "一州一策 => 自 = 一县一策",
  "专项通知 => 自",
  "决定 => 文",
].join("\n");

async function openApp({ width = 1283, height = 809, dictRaw = SEED_DICT } = {}) {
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
    [SETTINGS_KEY, JSON.stringify(BASE_SETTINGS), DICT_KEY, dictRaw]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  return { context, page };
}

async function selectInTextarea(textarea, target) {
  await textarea.focus();
  await textarea.evaluate((el, word) => {
    const idx = el.value.indexOf(word);
    if (idx < 0) throw new Error(`target not found in textarea: ${word}`);
    el.setSelectionRange(idx, idx + word.length);
  }, target);
  await textarea.dispatchEvent("mouseup");
}

async function selectInPreview(page, target) {
  const ok = await page.evaluate((word) => {
    const surface = document.querySelector(".preview-surface");
    if (!surface) return false;
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest(".tok")) continue;
      const idx = node.nodeValue.indexOf(word);
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + word.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        surface.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return true;
      }
    }
    return false;
  }, target);
  assert.ok(ok, `failed to select "${target}" in preview`);
}

try {
  const { context, page } = await openApp();

  // 清空示例并新建测试文档
  const clearBtn = page.locator('[data-testid="queue-clear-btn"]');
  if (await clearBtn.isVisible()) await clearBtn.click();
  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.locator('[data-testid="redact-source-textarea"]');
  await textarea.waitFor({ state: "visible" });
  const sampleText = [
    "省厅统一发出审计通知书，要求公立医院配合检查。",
    "定于2026年12月28日核算专项经费128,500元，落实专项整改要求。",
  ].join("\n");
  await textarea.fill(sampleText);
  await page.waitForTimeout(350);

  // ===== 1. 划词浮动栏 DOM 顺序（预览区 + 左边界贴边选区） =====
  await selectInPreview(page, "省厅");
  const previewPop = page.locator('[data-testid="preview-selection-popover"]');
  await previewPop.waitFor({ state: "visible" });

  const popoverOrder = await previewPop.evaluate((pop) => {
    const cats = pop.querySelector(".selection-popover-cats");
    return Array.from(cats.children).map((el) => {
      if (el.matches("button")) return el.getAttribute("data-testid");
      return el.querySelector("button")?.getAttribute("data-testid") ?? null;
    });
  });
  assert.deepEqual(
    popoverOrder,
    EXPECTED_POPOVER_ORDER,
    `划词浮层按钮 DOM 顺序错误: ${JSON.stringify(popoverOrder)}`
  );

  // ===== 2. 贴近文档最左边界划词展开「自定义 ▾」，左对齐且零左/右裁切 =====
  await previewPop.locator('[data-testid="selection-cat-custom"]').click();
  const customMenu = previewPop.locator('[data-testid="selection-custom-menu"]');
  await customMenu.waitFor({ state: "visible" });

  const checkCustomMenuBounds = async (label) => {
    const geom = await page.evaluate(() => {
      const pane = document.querySelector(".preview-pane") || document.querySelector(".preview-surface")?.parentElement;
      const btn = document.querySelector('[data-testid="preview-selection-popover"] [data-testid="selection-cat-custom"]');
      const menu = document.querySelector('[data-testid="preview-selection-popover"] [data-testid="selection-custom-menu"]');
      const paneRect = pane.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      return {
        paneLeft: Math.round(paneRect.left),
        paneRight: Math.round(paneRect.right),
        btnLeft: Math.round(btnRect.left),
        menuLeft: Math.round(menuRect.left),
        menuRight: Math.round(menuRect.right),
      };
    });
    assert.ok(
      Math.abs(geom.menuLeft - geom.btnLeft) <= 2,
      `${label}: 下拉菜单应与「自定义 ▾」左对齐，实际 ${JSON.stringify(geom)}`
    );
    assert.ok(
      geom.menuLeft >= geom.paneLeft,
      `${label}: 下拉菜单发生左边界裁切！${JSON.stringify(geom)}`
    );
    assert.ok(
      geom.menuRight <= geom.paneRight,
      `${label}: 下拉菜单超出右边界！${JSON.stringify(geom)}`
    );
  };

  await checkCustomMenuBounds("左边界展开自定义下拉");
  // 展开「替换为……」后再次校验不越界
  await customMenu.locator('[data-testid="selection-replace-toggle-btn"]').click();
  await customMenu.locator('[data-testid="selection-replace-form"]').waitFor({ state: "visible" });
  await checkCustomMenuBounds("左边界展开替换为表单");

  // 原文区左边界划词同样校验
  await page.keyboard.press("Escape");
  await selectInTextarea(textarea, "省厅");
  const sourcePop = page.locator('[data-testid="source-selection-popover"]');
  await sourcePop.waitFor({ state: "visible" });
  await sourcePop.locator('[data-testid="selection-cat-custom"]').click();
  await sourcePop.locator('[data-testid="selection-custom-menu"]').waitFor({ state: "visible" });
  const srcGeom = await page.evaluate(() => {
    const pane = document.querySelector(".pane");
    const btn = document.querySelector('[data-testid="source-selection-popover"] [data-testid="selection-cat-custom"]');
    const menu = document.querySelector('[data-testid="source-selection-popover"] [data-testid="selection-custom-menu"]');
    return {
      paneLeft: Math.round(pane.getBoundingClientRect().left),
      paneRight: Math.round(pane.getBoundingClientRect().right),
      btnLeft: Math.round(btn.getBoundingClientRect().left),
      menuLeft: Math.round(menu.getBoundingClientRect().left),
      menuRight: Math.round(menu.getBoundingClientRect().right),
    };
  });
  assert.ok(
    Math.abs(srcGeom.menuLeft - srcGeom.btnLeft) <= 2 && srcGeom.menuLeft >= srcGeom.paneLeft,
    `原文区左边界下拉未左对齐或裁切: ${JSON.stringify(srcGeom)}`
  );
  await page.keyboard.press("Escape");

  // ===== 3. 日期与金额划词上下文：.recommended 高亮与提示条共存无重叠 =====
  // 关闭日期与金额自动规则以便划选纯文本日期/金额
  await page.locator('[data-testid="rule-group-date"] .rule-group-trigger').click();
  await page.locator('[data-testid="rule-dateYear"] input').uncheck();
  await page.locator('[data-testid="rule-dateMonth"] input').uncheck();
  await page.locator('[data-testid="rule-dateDay"] input').uncheck();
  await page.keyboard.press("Escape");
  await page.locator('[data-testid="rule-amount"] input').uncheck();
  await page.waitForTimeout(250);

  for (const [kind, phrase, expectedHint] of [
    ["日期", "2026年12月28日", "仅本次按日期脱敏"],
    ["金额", "128,500元", "仅本次按金额脱敏"],
  ]) {
    await selectInPreview(page, phrase);
    await previewPop.waitFor({ state: "visible" });
    const customBtn = previewPop.locator('[data-testid="selection-cat-custom"]');
    assert.ok(
      await customBtn.evaluate((el) => el.classList.contains("recommended")),
      `${kind}划词时「自定义 ▾」应有 .recommended 高亮`
    );
    const hintBar = previewPop.locator('[data-testid="selection-session-hint"]');
    await hintBar.waitFor({ state: "visible" });
    assert.ok(
      (await hintBar.innerText()).includes(expectedHint),
      `${kind}提示条缺少预期文案「${expectedHint}」`
    );
    const overlap = await previewPop.evaluate((pop) => {
      const rowRect = pop.querySelector(".selection-popover-row").getBoundingClientRect();
      const hintRect = pop.querySelector('[data-testid="selection-session-hint"]').getBoundingClientRect();
      return { rowBottom: Math.round(rowRect.bottom), hintTop: Math.round(hintRect.top) };
    });
    assert.ok(
      overlap.rowBottom <= overlap.hintTop + 1,
      `${kind}快捷行与提示条重叠: ${JSON.stringify(overlap)}`
    );
    await page.keyboard.press("Escape");
  }

  // ===== 4. 预览区「修改词库词条」弹窗分类下拉顺序 =====
  await page.locator(".preview-surface .tok").first().click();
  const editDictBtn = page.locator('[data-testid="inspector-edit-dict-btn"]');
  await editDictBtn.waitFor({ state: "visible" });
  await editDictBtn.click();
  const modalSelect = page.locator('[data-testid="add-dict-cat-select"]');
  await modalSelect.waitFor({ state: "visible" });
  const modalCodes = await modalSelect.evaluate((sel) =>
    Array.from(sel.querySelectorAll("option")).map((o) => o.value)
  );
  assert.deepEqual(
    modalCodes,
    EXPECTED_ALL_18,
    `修改/加入词库弹窗分类顺序应为 18 项统一序: ${JSON.stringify(modalCodes)}`
  );
  await page.keyboard.press("Escape");

  // ===== 5 & 6. 词库页：顶栏胶囊顺序 + 更多分类 + 逐条/批量添词 + 单条换类 1:1 一致 + 默认选中「企」 =====
  await page.locator('[data-testid="dict-tab-btn"]').click();
  await page.waitForSelector(".dict-toolbar");
  await page.waitForTimeout(200);

  // 5a. 顶部分类筛选胶囊前 7 项：全部 → 自定义 → 单位 → 人名 → 项目 → 地域 → 地址
  const topPillIds = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.filter-pills > button[data-testid^="dict-filter-pill-"]')).map((el) =>
      el.getAttribute("data-testid")
    )
  );
  assert.deepEqual(
    topPillIds.slice(0, 7),
    [
      "dict-filter-pill-all",
      "dict-filter-pill-自",
      "dict-filter-pill-企",
      "dict-filter-pill-人",
      "dict-filter-pill-项",
      "dict-filter-pill-区",
      "dict-filter-pill-址",
    ],
    `词库顶栏胶囊顺序错误: ${JSON.stringify(topPillIds)}`
  );

  // 5b. 「更多分类 ▾」下拉面板：常用分类首项为「自」，全量 18 项严格一致
  await page.locator('[data-testid="dict-filter-more-btn"]').click();
  const moreMenu = page.locator('[data-testid="dict-filter-more-menu"]');
  await moreMenu.waitFor({ state: "visible" });
  const moreMenuData = await moreMenu.evaluate((menu) => {
    const groups = Array.from(menu.querySelectorAll(".dict-filter-more-group")).map((g) => ({
      title: g.querySelector(".dict-filter-more-group-header span")?.textContent?.trim(),
      codes: Array.from(g.querySelectorAll('[role="menuitemradio"]')).map((el) =>
        el.getAttribute("data-testid")?.replace("dict-filter-more-item-", "")
      ),
    }));
    return groups;
  });
  assert.equal(moreMenuData[0].title, "常用分类");
  assert.deepEqual(
    moreMenuData[0].codes,
    EXPECTED_QUICK_CODES,
    `更多分类常用分类顺序错误: ${JSON.stringify(moreMenuData[0].codes)}`
  );
  assert.deepEqual(
    moreMenuData.flatMap((g) => g.codes),
    EXPECTED_ALL_18,
    `更多分类全量顺序错误: ${JSON.stringify(moreMenuData)}`
  );
  await page.keyboard.press("Escape");

  // 5c & 6a. 逐条添词下拉：顺序 1:1 一致，且默认选中值保持「企」
  await page.locator('[data-testid="dict-single-add-toggle-btn"]').click();
  const singleAddData = await page.evaluate(() => {
    const sel = document.querySelector('[data-testid="dict-add-cat-select"]');
    const groups = Array.from(sel.querySelectorAll("optgroup")).map((g) => ({
      label: g.label,
      codes: Array.from(g.querySelectorAll("option")).map((o) => o.value),
    }));
    return { value: sel.value, groups };
  });
  assert.equal(singleAddData.value, "企", `逐条添词默认分类应保持「企」，实际: ${singleAddData.value}`);
  assert.deepEqual(singleAddData.groups[0].codes, EXPECTED_QUICK_CODES);
  assert.deepEqual(singleAddData.groups.flatMap((g) => g.codes), EXPECTED_ALL_18);

  // 5d & 6b. 批量添词下拉：顺序 1:1 一致，且默认选中值保持「企」
  await page.locator('[data-testid="dict-batch-paste-toggle-btn"]').click();
  const batchAddData = await page.evaluate(() => {
    const sel = document.querySelector('[data-testid="dict-batch-paste-cat-select"]');
    const groups = Array.from(sel.querySelectorAll("optgroup")).map((g) => ({
      label: g.label,
      codes: Array.from(g.querySelectorAll("option")).map((o) => o.value),
    }));
    return { value: sel.value, groups };
  });
  assert.equal(batchAddData.value, "企", `批量添词默认分类应保持「企」，实际: ${batchAddData.value}`);
  assert.deepEqual(batchAddData.groups[0].codes, EXPECTED_QUICK_CODES);
  assert.deepEqual(batchAddData.groups.flatMap((g) => g.codes), EXPECTED_ALL_18);

  // 5e. 单条词条分类切换菜单：全量 18 项顺序 1:1 一致
  await page.locator('[data-testid="dict-cat-badge-btn"]').first().click();
  const rowCatMenu = page.locator('[data-testid="dict-cat-menu"]');
  await rowCatMenu.waitFor({ state: "visible" });
  const rowCatCodes = await rowCatMenu.evaluate((menu) =>
    Array.from(menu.querySelectorAll('[role="menuitemradio"]')).map((el) =>
      el.getAttribute("data-testid")?.replace("dict-cat-option-", "")
    )
  );
  assert.deepEqual(
    rowCatCodes,
    EXPECTED_ALL_18,
    `单条词条分类切换菜单顺序错误: ${JSON.stringify(rowCatCodes)}`
  );

  await context.close();
  assert.equal(errors.length, 0, `Console/page errors: ${errors.join("\n")}`);
  console.log("ALL FEEDBACK #103 E2E CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
