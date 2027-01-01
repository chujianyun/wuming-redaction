// 端到端验证反馈 #47 与 #48：
// 1. 反馈 #47：全站分类文案统一去掉多余“实体”二字（新增下拉、批量导入下拉、单条改分类菜单、划词浮层提示、加入词库弹窗）；
// 2. 反馈 #48：词库页「更多分类 ▾」常驻显示，打开为与左侧 1:1 严格对应的双列分组全量总览（含 0 条分类与词条数），
//    零滚动一屏全览、窄窗/宽屏严格单行不裁切、选中 0 条分类蓝底回显、支持自定义标签第 3 分组。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1468);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261221-feedback-47-48")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

function build215EntriesDict() {
  const lines = [];
  for (let i = 1; i <= 62; i += 1) lines.push(`楚雄示例单位${i} => 企`);
  for (let i = 1; i <= 5; i += 1) lines.push(`示例人员${i} => 人`);
  for (let i = 1; i <= 145; i += 1) lines.push(`示例地域${i} => 区`);
  lines.push("内部评审材料 => 自");
  lines.push("核心报价表 => 自");
  lines.push("楚政办发〔2026〕12号 => 文");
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

async function openApp({
  width = 1283,
  height = 809,
  dictRaw = "",
  customTags = [],
} = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([sKey, dKey, raw, tags]) => {
      if (!localStorage.getItem(sKey)) {
        localStorage.setItem(
          sKey,
          JSON.stringify({
            version: 1,
            acceptedDisclaimerVersion: 1,
            onboardingCompleted: true,
            customTags: tags,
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
          })
        );
      }
    },
    [SETTINGS_KEY, PROFILES_KEY, dictRaw, customTags]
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
    };
  });
}

try {
  // ==================== 场景 1 & 2：1283×809（215 条词库）验证 #47 文案与 #48 双列全量总览 ====================
  {
    const { context, page } = await openApp({
      width: 1283,
      height: 809,
      dictRaw: build215EntriesDict(),
    });

    // --- 反馈 #47：预览页划词工具条与加入词库弹窗 ---
    await page.locator(".queue-pane").getByRole("button", { name: "+ 空白" }).click();
    await page.locator(".editor-textarea").fill("请核对示例机构名称和内部代号信息。");
    await page.waitForTimeout(250);
    await page.evaluate(() => {
      const surface = document.querySelector(".preview-surface");
      if (!surface) throw new Error("missing preview-surface");
      const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const idx = node.textContent?.indexOf("示例机构") ?? -1;
        if (idx >= 0) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + 4);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
          surface.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          break;
        }
      }
    });
    const moreSelBtn = page.locator('[data-testid="selection-cat-more"]').first();
    await moreSelBtn.waitFor({ state: "visible" });
    const moreSelTitle = await moreSelBtn.getAttribute("title");
    assert.equal(moreSelTitle, "更多分类", `划词浮层「更多」提示应为「更多分类」，实际: ${moreSelTitle}`);

    // 打开「更多分类」→ 或点「加入词库…」/直接通过「改」验证弹窗标签
    await page.locator(".selection-toolbar-btn, .selection-cat-btn").first().waitFor({ state: "visible" });
    const addModalOpenBtn = page.locator('[data-testid="selection-add-dict-detail-btn"], [data-testid="selection-edit-dict-btn"]').first();
    if ((await addModalOpenBtn.count()) > 0) {
      await addModalOpenBtn.click();
      const catLabel = await page.locator('label[for="add-dict-cat-select"]').innerText();
      assert.equal(catLabel.trim(), "所属分类", `加入词库弹窗标签应为「所属分类」，实际: ${catLabel}`);
      await page.screenshot({ path: path.join(OUT_DIR, "02-feedback-47-add-modal-and-selection.png") });
      await page.keyboard.press("Escape");
    } else {
      // 备选：验证划词工具条悬浮提示后截图
      await page.screenshot({ path: path.join(OUT_DIR, "02-feedback-47-add-modal-and-selection.png") });
    }
    await page.evaluate(() => window.getSelection()?.removeAllRanges());

    // --- 切换至词库页：验证 #47 三处下拉/菜单分组文案 ---
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.waitForSelector(".dict-toolbar");
    await page.waitForTimeout(200);

    await page.locator('[data-testid="dict-single-add-toggle-btn"]').click();
    const addOptGroups = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="dict-add-cat-select"] optgroup')).map((g) => ({
        label: g.label,
        codes: Array.from(g.querySelectorAll("option")).map((o) => o.value),
      }))
    );
    assert.deepEqual(
      addOptGroups.map((g) => g.label),
      ["常用分类", "其他分类"],
      `新增下拉分组应为「常用分类」「其他分类」，实际: ${JSON.stringify(addOptGroups)}`
    );
    const leftCodesInOrder = addOptGroups.flatMap((g) => g.codes);
    assert.equal(leftCodesInOrder.length, 18);

    // 批量添词下拉
    await page.locator('[data-testid="dict-batch-paste-toggle-btn"]').click();
    const batchOptGroups = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="dict-batch-paste-cat-select"] optgroup')).map((g) => g.label)
    );
    assert.deepEqual(batchOptGroups, ["常用分类", "其他分类"]);

    // 单条改分类菜单
    await page.locator("[data-cat-menu-trigger]").first().click();
    const catMenuLabels = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="dict-cat-menu"] .dict-cat-menu-group-label')).map((el) =>
        el.textContent?.trim()
      )
    );
    assert.deepEqual(catMenuLabels, ["常用分类", "其他分类"]);
    await page.screenshot({ path: path.join(OUT_DIR, "01-feedback-47-cat-menu-and-batch.png") });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "取消" }).click();
    await page.waitForTimeout(150);

    // --- 反馈 #48：1283×809 筛选栏严格单行 + 常驻「更多分类 ▾」双列全量总览 ---
    const layout1283 = await inspectToolbarLayout(page);
    console.log("1283x809 dict toolbar:", JSON.stringify(layout1283));
    assert.equal(layout1283.toolbarLines, 1, "1283x809 筛选栏必须严格单行");
    assert.ok(layout1283.toolbarHeight <= 48, `1283x809 筛选栏高度异常: ${layout1283.toolbarHeight}`);
    assert.equal(layout1283.overflowsRow, false, "1283x809 胶囊不得溢出容器右边界");

    const moreBtn = page.locator('[data-testid="dict-filter-more-btn"]');
    assert.ok(await moreBtn.isVisible(), "「更多分类 ▾」应常驻可见");
    assert.equal((await moreBtn.innerText()).trim(), "更多分类 ▾");

    await moreBtn.click();
    const moreMenu = page.locator('[data-testid="dict-filter-more-menu"]');
    await moreMenu.waitFor({ state: "visible" });
    const menuCheck = await page.evaluate(() => {
      const menu = document.querySelector('[data-testid="dict-filter-more-menu"]');
      const rect = menu.getBoundingClientRect();
      const headers = Array.from(menu.querySelectorAll(".dict-filter-more-group-header")).map((h) => ({
        title: h.querySelector("span")?.textContent?.trim(),
        count: h.querySelector(".dict-filter-more-group-count")?.textContent?.trim(),
      }));
      const itemCodes = Array.from(menu.querySelectorAll('[role="menuitemradio"]')).map((el) =>
        el.getAttribute("data-testid")?.replace("dict-filter-more-item-", "")
      );
      return {
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          right: Math.round(rect.right),
          bottom: Math.round(rect.bottom),
        },
        needsScroll: menu.scrollHeight > menu.clientHeight + 2,
        scrollHeight: menu.scrollHeight,
        clientHeight: menu.clientHeight,
        headers,
        itemCodes,
      };
    });
    console.log("1283x809 more menu check:", JSON.stringify(menuCheck));
    assert.deepEqual(menuCheck.headers, [
      { title: "常用分类", count: "6 项" },
      { title: "其他分类", count: "12 项" },
    ]);
    assert.deepEqual(menuCheck.itemCodes, leftCodesInOrder, "「更多分类」顺序与数量必须与左侧下拉 1:1 严格一致");
    assert.equal(menuCheck.needsScroll, false, `双列面板在 1283x809 下应一屏零滚动全览 (${menuCheck.scrollHeight}/${menuCheck.clientHeight})`);
    assert.ok(
      menuCheck.rect.x >= 0 &&
        menuCheck.rect.right <= 1283 &&
        menuCheck.rect.bottom <= 809,
      `1283x809 下菜单不得超出视口: ${JSON.stringify(menuCheck.rect)}`
    );
    await page.screenshot({ path: path.join(OUT_DIR, "03-feedback-48-1283-full-grid-menu.png") });

    // 点击 0 条分类「车牌号 (车)」→ 行尾按钮蓝底激活回显「车牌号 (0) ▾」
    await page.locator('[data-testid="dict-filter-more-item-车"]').click();
    await page.waitForTimeout(150);
    assert.equal((await moreBtn.innerText()).trim(), "车牌号 (0) ▾");
    assert.ok(await moreBtn.evaluate((el) => el.classList.contains("active")));
    const layoutZeroActive = await inspectToolbarLayout(page);
    assert.equal(layoutZeroActive.toolbarLines, 1, "回显 0 条扩展分类后仍须严格单行");
    assert.equal(layoutZeroActive.overflowsRow, false, "回显 0 条扩展分类后不得溢出右边界");
    await page.screenshot({ path: path.join(OUT_DIR, "04-feedback-48-1283-zero-cat-selected.png") });

    // 再从菜单选择主行可见分类「单位 (企)」→ 主行高亮，行尾恢复中性「更多分类 ▾」
    await moreBtn.click();
    await page.locator('[data-testid="dict-filter-more-item-企"]').click();
    await page.waitForTimeout(120);
    assert.equal((await moreBtn.innerText()).trim(), "更多分类 ▾");
    assert.equal(await moreBtn.evaluate((el) => el.classList.contains("active")), false);
    assert.ok(
      await page.locator('[data-testid="dict-filter-pill-企"]').evaluate((el) => el.classList.contains("active"))
    );

    // --- 窄窗 1040×760 ---
    await page.locator('[data-testid="dict-filter-pill-all"]').click();
    await page.setViewportSize({ width: 1040, height: 760 });
    await page.waitForTimeout(250);
    const layout1040 = await inspectToolbarLayout(page);
    assert.equal(layout1040.toolbarLines, 1);
    assert.equal(layout1040.overflowsRow, false);
    await moreBtn.click();
    await page.waitForTimeout(120);
    const box1040 = await moreMenu.boundingBox();
    console.log("1040x760 more menu box:", JSON.stringify(box1040));
    assert.ok(
      box1040 && box1040.x >= 0 && box1040.x + box1040.width <= 1040 && box1040.y + box1040.height <= 760,
      `1040x760 下双列菜单不得被裁切: ${JSON.stringify(box1040)}`
    );
    await page.screenshot({ path: path.join(OUT_DIR, "05-feedback-48-1040-narrow.png") });
    await context.close();
  }

  // ==================== 场景 3：1440×860 宽屏常驻「更多分类 ▾」 ====================
  {
    const { context, page } = await openApp({
      width: 1440,
      height: 860,
      dictRaw: "华东能源集团有限公司 => 企\n张明远 => 人",
    });
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.waitForSelector(".dict-toolbar");
    await page.waitForTimeout(200);
    const layout1440 = await inspectToolbarLayout(page);
    console.log("1440x860 dict toolbar:", JSON.stringify(layout1440));
    assert.equal(layout1440.toolbarLines, 1);
    assert.equal(
      layout1440.pillTexts.some((t) => t.startsWith("专词/其他")),
      false,
      "0 条的「专词/其他」不再硬占主行"
    );
    const moreBtn = page.locator('[data-testid="dict-filter-more-btn"]');
    assert.ok(await moreBtn.isVisible(), "1440x860 宽屏下「更多分类 ▾」仍须常驻可见");
    await moreBtn.click();
    await page.locator('[data-testid="dict-filter-more-menu"]').waitFor({ state: "visible" });
    assert.equal(
      await page.locator('[data-testid="dict-filter-more-menu"] [role="menuitemradio"]').count(),
      18
    );
    await page.screenshot({ path: path.join(OUT_DIR, "06-feedback-48-1440-wide-resident.png") });
    await context.close();
  }

  // ==================== 场景 4：自定义标签第 3 分组 ====================
  {
    const { context, page } = await openApp({
      width: 1283,
      height: 809,
      dictRaw: "HT-2026-008 => 合\n华东能源集团有限公司 => 企",
      customTags: [
        { code: "合", label: "合同号" },
        { code: "编", label: "项目编号" },
      ],
    });
    await page.locator('[data-testid="dict-tab-btn"]').click();
    await page.waitForSelector(".dict-toolbar");
    await page.waitForTimeout(200);
    const moreBtn = page.locator('[data-testid="dict-filter-more-btn"]');
    await moreBtn.click();
    const menu = page.locator('[data-testid="dict-filter-more-menu"]');
    await menu.waitFor({ state: "visible" });
    const headers = await menu.locator(".dict-filter-more-group-header span:first-child").allInnerTexts();
    assert.deepEqual(headers, ["常用分类", "其他分类", "自定义标签"]);
    assert.equal(await menu.locator('[role="menuitemradio"]').count(), 20);
    await page.screenshot({ path: path.join(OUT_DIR, "07-feedback-48-custom-tags.png") });
    await page.locator('[data-testid="dict-filter-more-item-编"]').click();
    assert.equal((await moreBtn.innerText()).trim(), "项目编号 (0) ▾");
    assert.ok(await moreBtn.evaluate((el) => el.classList.contains("active")));
    await context.close();
  }

  assert.deepEqual(errors, [], `unexpected page/console errors: ${errors.join("; ")}`);
  console.log("ALL FEEDBACK #47 / #48 CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
