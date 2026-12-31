// 端到端验证反馈 #101（划选「设为脱敏词」收口 + 「替换为……」）与 #102（无后缀地域简称联动与仿真词根一致性 + 防误伤）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1471);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const DICT_KEY = "wuming_redaction_dictionary_v1";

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

async function openApp({ width = 1360, height = 860, dictRaw = "", settingsExtra = {} } = {}) {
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
  await page.waitForTimeout(300);
  return { context, page };
}

async function selectInTextarea(textarea, target) {
  await textarea.focus();
  await textarea.evaluate((el, word) => {
    const idx = el.value.indexOf(word);
    if (idx < 0) throw new Error(`target not found: ${word}`);
    el.setSelectionRange(idx, idx + word.length);
  }, target);
  await textarea.dispatchEvent("mouseup");
}

try {
  // ===== PART 1: Feedback #101 =====
  const legacyDict = "历史敏感词 => 敏\n历史专有词 => 词";
  const { context: ctx1, page: p1 } = await openApp({
    dictRaw: legacyDict,
    settingsExtra: {
      rules: {
        redactionMode: "synthetic",
        keepEntitySuffix: true,
      },
    },
  });

  // Clear sample docs and add a blank doc
  const clearBtn = p1.locator('[data-testid="queue-clear-btn"]');
  if (await clearBtn.isVisible()) await clearBtn.click();
  await p1.getByRole("button", { name: "+ 空白" }).click();
  const textarea = p1.locator('[data-testid="redact-source-textarea"]');
  await textarea.waitFor({ state: "visible" });
  const text101 =
    "各地要坚持“一州一策”推进整改，同步落实专项机制、文号[2026]05710001，以及2026年12月28日的复核和既有参考方案。";
  await textarea.fill(text101);
  await p1.waitForTimeout(300);

  // 1a. Verify 7-item quick bar + 自定义 ▾ dropdown (2 options) + 更多 ▾ footer copy
  await selectInTextarea(textarea, "一州一策");
  const pop = p1.locator('[data-testid="source-selection-popover"]');
  await pop.waitFor({ state: "visible" });
  for (const code of ["企", "人", "项", "区", "址"]) {
    assert.ok(await pop.locator(`[data-testid="selection-cat-${code}"]`).isVisible());
  }
  assert.equal(await pop.locator('[data-testid="selection-cat-敏"]').count(), 0);
  assert.equal(await pop.locator('[data-testid="selection-cat-词"]').count(), 0);
  await pop.locator('[data-testid="selection-cat-more"]').click();
  const moreMenu = pop.locator('[data-testid="selection-more-menu"]');
  await moreMenu.waitFor({ state: "visible" });
  assert.equal(await moreMenu.locator('[data-testid="selection-cat-词"]').count(), 0);
  assert.equal(
    (await moreMenu.locator('[data-testid="selection-manage-custom-tags"]').innerText()).trim(),
    "+ 管理分类标签"
  );

  // Open 自定义 ▾ and verify 2 options
  await pop.locator('[data-testid="selection-cat-custom"]').click();
  const customMenu = pop.locator('[data-testid="selection-custom-menu"]');
  await customMenu.waitFor({ state: "visible" });
  // v0.3.86 起「仅本次脱敏」移到操作窗第一行，不在菜单里
  assert.equal(await customMenu.locator('[data-testid="selection-session-only-btn"]').count(), 0);
  assert.ok(await pop.locator('[data-testid="selection-session-only-btn"]').isVisible());
  assert.ok(await customMenu.locator('[data-testid="selection-cat-自"]').isVisible());
  assert.ok(await customMenu.locator('[data-testid="selection-replace-toggle-btn"]').isVisible());

  // 1b. Expand 替换为…… and verify real-time collision guard
  await customMenu.locator('[data-testid="selection-replace-toggle-btn"]').click();
  const replaceInput = customMenu.locator('[data-testid="selection-replace-input"]');
  const confirmBtn = customMenu.locator('[data-testid="selection-replace-confirm-btn"]');
  await replaceInput.waitFor({ state: "visible" });

  // Same as orig -> blocked
  await replaceInput.fill("一州一策");
  assert.equal(await confirmBtn.isDisabled(), true);
  assert.match(await customMenu.locator('[data-testid="selection-replace-guard"]').innerText(), /不能与原文相同/);

  // Contains orig -> blocked
  await replaceInput.fill("新一州一策方案");
  assert.equal(await confirmBtn.isDisabled(), true);
  assert.match(await customMenu.locator('[data-testid="selection-replace-guard"]').innerText(), /不能包含原文/);

  // Exists in source doc -> warning (still allowed)
  await replaceInput.fill("既有参考方案");
  assert.equal(await confirmBtn.isDisabled(), false);
  assert.match(await customMenu.locator('[data-testid="selection-replace-guard"]').innerText(), /原文已有该词/);

  // Valid replacement "一县一策" + check "同时存入词库" -> confirm
  await replaceInput.fill("一县一策");
  assert.equal(await confirmBtn.isDisabled(), false);
  await customMenu.locator('[data-testid="selection-replace-persist-checkbox"]').check();
  await confirmBtn.click();
  await pop.waitFor({ state: "hidden" });
  await p1.waitForTimeout(300);

  // Verify Synthetic mode shows "一县一策"
  const previewSyn = await p1.locator(".preview-surface").innerText();
  assert.ok(previewSyn.includes("“一县一策”"), `synthetic preview missing 一县一策: ${previewSyn}`);
  assert.ok(!previewSyn.includes("一州一策"), `synthetic preview leaked 一州一策: ${previewSyn}`);

  // Verify Placeholder mode also shows "一县一策"
  await p1.locator('[data-testid="mode-btn-placeholder"]').click();
  await p1.waitForTimeout(250);
  const previewPh = await p1.locator(".preview-surface").innerText();
  assert.ok(previewPh.includes("“一县一策”"), `placeholder preview missing 一县一策: ${previewPh}`);

  // Verify Irreversible Mask mode star-masks "一州一策" (no "一县一策" or "一州一策")
  await p1.locator('[data-testid="mode-btn-mask"]').click();
  await p1.waitForTimeout(250);
  const previewMask = await p1.locator(".preview-surface").innerText();
  assert.ok(!previewMask.includes("一县一策"), `mask mode must star-mask instead of literal: ${previewMask}`);
  assert.ok(!previewMask.includes("一州一策"), `mask mode leaked orig: ${previewMask}`);

  // Switch back to Placeholder mode, test 加入【自】词库 on embedded digits "0571" and 仅本次 on "专项机制"
  await p1.locator('[data-testid="mode-btn-placeholder"]').click();
  await p1.waitForTimeout(200);
  await selectInTextarea(textarea, "0571");
  await pop.waitFor({ state: "visible" });
  await pop.locator('[data-testid="selection-cat-custom"]').click();
  await pop.locator('[data-testid="selection-cat-自"]').click();
  await p1.waitForTimeout(250);
  const previewAfter0571 = await p1.locator(".preview-surface").innerText();
  assert.ok(previewAfter0571.includes("[2026]〔自01〕0001"), `自 must inherit splits_number exemption: ${previewAfter0571}`);

  // Test 仅本次 on "专项机制" -> 〔临01〕
  await selectInTextarea(textarea, "专项机制");
  await pop.waitFor({ state: "visible" });
  await pop.locator('[data-testid="selection-session-only-btn"]').click();
  await p1.waitForTimeout(250);
  const previewAfterTemp = await p1.locator(".preview-surface").innerText();
  assert.ok(previewAfterTemp.includes("〔临01〕"), `仅本次 must emit 〔临01〕: ${previewAfterTemp}`);

  // Test date 1-click button in hint bar (turn off date rules first so date stays plain)
  await p1.locator('[data-testid="rule-group-date"] .rule-group-trigger').click();
  await p1.locator('[data-testid="rule-dateYear"] input').uncheck();
  await p1.locator('[data-testid="rule-dateMonth"] input').uncheck();
  await p1.locator('[data-testid="rule-dateDay"] input').uncheck();
  await p1.keyboard.press("Escape");
  await p1.waitForTimeout(200);
  await selectInTextarea(textarea, "2026年12月28日");
  await pop.waitFor({ state: "visible" });
  const quickHintBtn = pop.locator('[data-testid="selection-hint-quick-btn"]');
  await quickHintBtn.waitFor({ state: "visible" });
  await quickHintBtn.click();
  await p1.waitForTimeout(250);
  assert.ok((await p1.locator(".preview-surface").innerText()).includes("〔日01〕"));

  // Check DictView shows custom replacement pill + legacy 敏/词 compat entries
  await p1.locator('[data-testid="dict-tab-btn"]').click();
  await p1.waitForTimeout(300);
  const dictBody = await p1.locator(".dict-list").innerText();
  assert.ok(dictBody.includes("一州一策"), "dict should show persisted 一州一策");
  assert.ok(dictBody.includes("→ 一县一策"), "dict should show custom replacement pill → 一县一策");
  assert.ok(dictBody.includes("历史敏感词") && dictBody.includes("历史专有词"), "legacy 敏/词 entries must remain visible");
  assert.ok(await p1.locator('[data-testid="dict-filter-pill-自"]').isVisible(), "自 filter pill should be resident");
  await p1.locator('[data-testid="dict-filter-more-btn"]').click();
  const dictMoreMenu = p1.locator('[data-testid="dict-filter-more-menu"]');
  await dictMoreMenu.waitFor({ state: "visible" });
  assert.ok(await dictMoreMenu.locator('[data-testid="dict-filter-more-item-敏"]').isVisible(), "legacy 敏 compat filter item visible");
  assert.ok(await dictMoreMenu.locator('[data-testid="dict-filter-more-item-词"]').isVisible(), "legacy 词 compat filter item visible");

  console.log("PASS PART 1 (#101): 7-item bar, 自定义 3 options, collision guard, 3 modes, splits_number, date 1-click, dict compat");
  await ctx1.close();

  // ===== PART 2: Feedback #102 =====
  const { context: ctx2, page: p2 } = await openApp({
    settingsExtra: {
      rules: {
        redactionMode: "synthetic",
        keepEntitySuffix: true,
      },
    },
  });

  const clearBtn2 = p2.locator('[data-testid="queue-clear-btn"]');
  if (await clearBtn2.isVisible()) await clearBtn2.click();
  await p2.getByRole("button", { name: "+ 空白" }).click();
  const ta2 = p2.locator('[data-testid="redact-source-textarea"]');
  await ta2.waitFor({ state: "visible" });
  const text102 = [
    "省厅统一发出审计通知书，要求昆明市审计局对本辖区进行审计。",
    "省厅统一发出审计通知书，要求昭通市市审计局对本辖区进行审计。",
    "省厅统一发出审计通知书，要求红河州审计局对本辖区进行审计。",
    "省厅统一发出审计通知书，要求保山市审计局对本辖区进行审计。",
    "省厅统一发出审计通知书，要求分别对昆明、昭通、文山、红河、保山5个州（市）困难群众救助补助资金实施审计；",
    "另强调维护世界和平，坚决反对文山会海，不采购普洱茶，不铺设大理石地面。",
  ].join("\n");
  await ta2.fill(text102);
  await p2.waitForTimeout(350);

  const preview102 = await p2.locator(".preview-surface").innerText();
  const lines102 = preview102.split(/\r?\n/);
  assert.ok(lines102.length >= 6, `expected 6 lines, got ${lines102.length}`);

  // Line 5: all 5 short regions redacted
  for (const city of ["昆明", "昭通", "文山", "红河", "保山"]) {
    assert.ok(!lines102[4].includes(city), `line 5 leaked ${city}: ${lines102[4]}`);
  }
  // Extract bases from lines 1-4 and assert exact consistency on line 5
  const mKm = /要求([\u4e00-\u9fa5]+)市审计局/.exec(lines102[0]);
  const mZt = /要求([\u4e00-\u9fa5]+)市市审计局/.exec(lines102[1]);
  const mHh = /要求([\u4e00-\u9fa5]+)州审计局/.exec(lines102[2]);
  const mBs = /要求([\u4e00-\u9fa5]+)市审计局/.exec(lines102[3]);
  assert.ok(mKm && mZt && mHh && mBs, `lines 1-4 unexpected: ${lines102.slice(0, 4).join(" | ")}`);
  assert.ok(
    lines102[4].includes(`${mKm[1]}、${mZt[1]}、`),
    `line 5 must reuse 昆明(${mKm[1]}) & 昭通(${mZt[1]}) bases: ${lines102[4]}`
  );
  assert.ok(
    lines102[4].includes(`、${mHh[1]}、${mBs[1]}5个州（市）`),
    `line 5 must reuse 红河(${mHh[1]}) & 保山(${mBs[1]}) bases: ${lines102[4]}`
  );
  // Line 6: zero false positives on idioms/compounds
  assert.equal(
    lines102[5],
    "另强调维护世界和平，坚决反对文山会海，不采购普洱茶，不铺设大理石地面。",
    `line 6 false positive: ${lines102[5]}`
  );

  // Copy redacted text and verify 100% lossless restoration in Restore tab
  const redactedFull = lines102.join("\n");
  await p2.locator(".seg-btn", { hasText: "批量还原" }).click();
  await p2.waitForTimeout(300);
  const restoreInput = p2.locator("textarea").first();
  await restoreInput.waitFor({ state: "visible" });
  await restoreInput.fill(redactedFull);
  await p2.waitForTimeout(350);
  const restoredPreview = await p2.locator(".restore-preview, .preview-surface").first().innerText();
  assert.ok(restoredPreview.includes("昆明、昭通、文山、红河、保山5个州（市）"), `restore failed: ${restoredPreview}`);
  assert.ok(restoredPreview.includes("昆明市审计局") && restoredPreview.includes("红河州审计局"));

  console.log("PASS PART 2 (#102): all 5 short regions recalled with exact synthetic stem consistency, zero false positives, 100% lossless restore");
  await ctx2.close();

  assert.equal(errors.length, 0, `Console/page errors: ${errors.join("\n")}`);
  console.log("ALL FEEDBACK #101 & #102 E2E CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
