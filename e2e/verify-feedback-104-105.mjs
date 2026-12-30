// 端到端验证反馈 #104（自定义替换为智能备选词）、#105（泛称银行/集团防误判 + 白名单防穿透）与 任+职务 误判修复
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1474);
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
  rules: {
    redactionMode: "placeholder",
    keepEntitySuffix: true,
  },
};

async function openApp({ width = 1283, height = 809, dictRaw = "", whitelist = [], rulesExtra = {} } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([sKey, sVal, dKey, dVal]) => {
      localStorage.setItem(sKey, sVal);
      localStorage.setItem(dKey, dVal);
    },
    [
      SETTINGS_KEY,
      JSON.stringify({
        ...BASE_SETTINGS,
        rules: { ...BASE_SETTINGS.rules, ...rulesExtra },
      }),
      DICT_KEY,
      JSON.stringify({ version: 1, dictRaw, whitelist }),
    ]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  return { context, page };
}

async function setDocText(page, text) {
  const clearBtn = page.locator('[data-testid="queue-clear-btn"]');
  if (await clearBtn.isVisible()) await clearBtn.click();
  await page.getByRole("button", { name: "+ 空白" }).click();
  const textarea = page.locator('[data-testid="redact-source-textarea"]');
  await textarea.waitFor({ state: "visible" });
  await textarea.fill(text);
  await page.waitForTimeout(350);
  return textarea;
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

async function openReplaceFormFor(page, target) {
  await selectInPreview(page, target);
  const pop = page.locator('[data-testid="preview-selection-popover"]');
  await pop.waitFor({ state: "visible" });
  await pop.locator('[data-testid="selection-cat-custom"]').click();
  await pop.locator('[data-testid="selection-replace-toggle-btn"]').click();
  await page.waitForTimeout(100);
  return pop;
}

try {
  // ===== PART 1: Feedback #104 Smart Replacement Suggestions =====
  console.log("[#104] Verifying smart replacement suggestions...");
  const { context: ctx104, page: p104 } = await openApp({
    rulesExtra: { redactionMode: "synthetic" },
  });
  const text104 = [
    "(2) 州级4家公立医院未严格执行医疗服务价格政策，并对照县级标准整改。",
    "同步落实“一州一策”机制，统筹全州第一季度、上半年、一期工程的甲方与A类核查。",
  ].join("\n");
  await setDocText(p104, text104);

  // 1a. `州级` -> suggestions include 省级, 市级, 县级; since 县级 appears in corpus, it must be deprioritized & marked `.in-corpus`.
  const popZhou = await openReplaceFormFor(p104, "州级");
  const sugBox = popZhou.locator('[data-testid="selection-replace-suggestions"]');
  await sugBox.waitFor({ state: "visible" });
  const chips = await sugBox.locator('[data-testid="selection-replace-suggestion-chip"]').evaluateAll((els) =>
    els.map((el) => ({
      text: el.textContent?.trim(),
      inCorpus: el.classList.contains("in-corpus"),
    }))
  );
  assert.ok(chips.length >= 2 && chips.length <= 3, `expected 2-3 chips for 州级, got ${JSON.stringify(chips)}`);
  assert.equal(chips[0].inCorpus, false, "first candidate must not be in-corpus");
  assert.ok(chips.some((c) => c.text === "省级"), `expected 省级 in ${JSON.stringify(chips)}`);
  const xianjiChip = chips.find((c) => c.text === "县级");
  assert.ok(xianjiChip && xianjiChip.inCorpus, `expected 县级 marked in-corpus: ${JSON.stringify(chips)}`);
  assert.equal(chips[chips.length - 1].text, "县级", "in-corpus candidate 县级 should be placed last");

  // Placeholder dynamically reflects top candidate
  const ph = await popZhou.locator('[data-testid="selection-replace-input"]').getAttribute("placeholder");
  assert.ok(ph && ph.includes(chips[0].text), `expected dynamic placeholder with ${chips[0].text}, got: ${ph}`);

  // Clicking chip fills input WITHOUT auto-submitting, enables Confirm button
  await sugBox.locator('[data-testid="selection-replace-suggestion-chip"]').first().click();
  const filled = await popZhou.locator('[data-testid="selection-replace-input"]').inputValue();
  assert.equal(filled, chips[0].text);
  assert.ok(await popZhou.isVisible(), "clicking chip must not auto-submit or close popover");
  assert.equal(await popZhou.locator('[data-testid="selection-replace-confirm-btn"]').isDisabled(), false);

  // Confirm replacement -> `州级` replaced in preview
  await popZhou.locator('[data-testid="selection-replace-confirm-btn"]').click();
  await p104.waitForTimeout(250);
  const afterZhou = await p104.locator(".preview-surface").textContent();
  assert.ok(afterZhou.includes(`${chips[0].text}4家公立医院`), `expected replaced text, got: ${afterZhou}`);

  // 1b. Other deterministic families: 一州一策, 全州, 第一季度, 上半年, 一期, 甲方, A类
  for (const [term, expectOne] of [
    ["一州一策", "一县一策"],
    ["全州", "全县"],
    ["第一季度", "第二季度"],
    ["上半年", "下半年"],
    ["一期", "二期"],
    ["甲方", "乙方"],
    ["A类", "B类"],
  ]) {
    const pop = await openReplaceFormFor(p104, term);
    const list = await pop
      .locator('[data-testid="selection-replace-suggestion-chip"]')
      .allTextContents();
    assert.ok(
      list.map((s) => s.trim()).includes(expectOne),
      `for ${term} expected ${expectOne} in ${JSON.stringify(list)}`
    );
    await p104.keyboard.press("Escape");
    await p104.locator(".preview-surface").click({ position: { x: 4, y: 4 } });
  }

  // 1c. Occupied replacement token is excluded from suggestions (省级 already used by 州级)
  await setDocText(
    p104,
    "(2) 市级医院与州级医院同步落实医疗服务价格改革。"
  );
  const popShi = await openReplaceFormFor(p104, "市级");
  const shiChips = await popShi
    .locator('[data-testid="selection-replace-suggestion-chip"]')
    .allTextContents();
  assert.ok(
    !shiChips.map((s) => s.trim()).includes(chips[0].text),
    `occupied replacement ${chips[0].text} must be filtered out: ${JSON.stringify(shiChips)}`
  );
  await p104.keyboard.press("Escape");
  await p104.locator(".preview-surface").click({ position: { x: 4, y: 4 } });

  // 1d. Plain term without family -> zero noise (no suggestion row)
  const popPlain = await openReplaceFormFor(p104, "医疗服务价格");
  assert.equal(
    await popPlain.locator('[data-testid="selection-replace-suggestions"]').count(),
    0,
    "plain term must render zero suggestion UI"
  );
  await ctx104.close();
  console.log("PASS [#104] smart replacement suggestions, collision filtering & zero-noise plain term");

  // ===== PART 2: Feedback #105 Generic Bank/Group + Whitelist Anti-Bypass =====
  console.log("[#105] Verifying generic bank/group guards & whitelist anti-bypass...");
  const text105 = [
    "1. 该笔资金来源于银行贷款。",
    "2. 来源于银行的理财产品。",
    "3. 定期存款银行不得随意变更。",
    "4. 各单位应加强定期存款银行管理。",
    "5. 严格规范资金存放银行选择程序。",
    "6. 充分评估资金存放银行资质与风险。",
    "7. 资金存放银行选择应公开透明，选择定期存款银行须经审批。",
    "8. 本纪要涉及工作秘密，仅限集团党组及处室内部传阅。",
    "9. 相关制度仅限集团内部执行。",
    "10. 严厉打击利益集团、犯罪集团和大型企业集团垄断。",
    "11. 开户行是光大银行昆明分行，通过招商银行转账，由中国工商银行发放，由建设银行代发，经农业发展银行审批，在农村商业银行和村镇银行开户，由楚雄农村商业银行和富滇银行结算，并委托华东能源集团有限公司和华为集团审核。",
  ].join("\n");

  const { context: ctx105, page: p105 } = await openApp({
    whitelist: ["国务院", "财政部", "集团党组"],
    rulesExtra: { keepEntitySuffix: false },
  });
  await setDocText(p105, text105);
  const res105 = await p105.evaluate(() => {
    const surface = document.querySelector(".preview-surface");
    const lines = (surface?.textContent ?? "").split("\n");
    const suspects = [...(surface?.querySelectorAll(".suspect") ?? [])].map((el) => el.textContent?.trim());
    return { lines, suspects };
  });
  // Lines 1-10 must have ZERO redactions and ZERO org suspects
  for (let i = 0; i < 10; i += 1) {
    assert.ok(
      !res105.lines[i].includes("〔企"),
      `Line ${i + 1} falsely redacted as org: ${res105.lines[i]}`
    );
  }
  for (const badSus of ["来源于银行", "仅限集团", "定期存款银行", "资金存放银行", "利益集团", "犯罪集团"]) {
    assert.ok(
      !res105.suspects.includes(badSus),
      `Falsely flagged suspect "${badSus}": ${JSON.stringify(res105.suspects)}`
    );
  }
  // Line 11 true positives MUST be redacted / suspected
  const line11 = res105.lines[10];
  for (const mustRedact of [
    "光大银行昆明分行",
    "招商银行",
    "中国工商银行",
    "建设银行",
    "农业发展银行",
    "农村商业银行",
    "村镇银行",
    "楚雄农村商业银行",
    "富滇银行",
    "华东能源集团有限公司",
  ]) {
    assert.ok(!line11.includes(mustRedact), `Missed true positive "${mustRedact}" in: ${line11}`);
  }
  assert.ok(res105.suspects.includes("华为集团"), `Missed suspect 华为集团: ${JSON.stringify(res105.suspects)}`);

  // Whitelist anti-bypass checks
  await setDocText(
    p105,
    [
      "推动联动星河银行协同。",
      "关于星辰集团专项考核与华为集团审核，其中华为集团不参与星辰集团专项内部评审。",
      "报送中国人民银行云南省分行备案，并抄送人民银行。",
    ].join("\n")
  );
  // Add whitelist terms via Dict tab
  await p105.locator('[data-testid="dict-tab-btn"]').click();
  await p105.waitForTimeout(200);
  // Also verify DictView whitelist tooltip no longer mentions 定期存款银行
  const wlTitle = await p105.locator('[data-testid="whitelist-pane-title"]').getAttribute("title");
  assert.ok(wlTitle && !wlTitle.includes("定期存款银行"), `stale tooltip still mentions 定期存款银行: ${wlTitle}`);

  const wlInput = p105.locator('[data-testid="whitelist-add-input"]');
  for (const term of ["星河银行", "星辰集团专项", "人民银行"]) {
    await wlInput.fill(term);
    await wlInput.press("Enter");
  }
  await p105.locator(".seg-btn", { hasText: "批量脱敏" }).click();
  await p105.waitForTimeout(350);
  const wlRes = await p105.evaluate(() => {
    const surface = document.querySelector(".preview-surface");
    return {
      text: surface?.textContent ?? "",
      suspects: [...(surface?.querySelectorAll(".suspect") ?? [])].map((el) => el.textContent?.trim()),
    };
  });
  assert.ok(wlRes.text.includes("推动联动星河银行协同"), `weak suffix wrapped whitelisted tail: ${wlRes.text}`);
  assert.ok(!wlRes.suspects.includes("星辰集团"), `open_suspects leaked into whitelisted phrase: ${JSON.stringify(wlRes.suspects)}`);
  assert.ok(!wlRes.text.includes("中国人民银行云南省分行"), `symmetric public_org broken: ${wlRes.text}`);
  assert.ok(wlRes.text.includes("抄送人民银行"), `standalone whitelisted 人民银行 redacted: ${wlRes.text}`);
  await ctx105.close();
  console.log("PASS [#105] generic bank/group guards & whitelist anti-bypass");

  // ===== PART 3: 任+职务 verb-prefix fix =====
  console.log("[任院长] Verifying 任+职务 verb-prefix vs real surname...");
  const { context: ctxRen, page: pRen } = await openApp({
    rulesExtra: { keepEntitySuffix: false },
  });
  await setDocText(
    pRen,
    [
      "他担任院长期间，拟任院长、现任院长、兼任院长、新任院长、原任院长、出任院长均需备案。",
      "任院长主持会议，请任院长审批，张某此前担任院长。",
    ].join("\n")
  );
  const renLines = await pRen.evaluate(() => (document.querySelector(".preview-surface")?.textContent ?? "").split("\n"));
  assert.ok(!renLines[0].includes("〔人"), `verb+任+院长 falsely redacted: ${renLines[0]}`);
  assert.ok(renLines[1].includes("〔人01〕主持会议，请〔人01〕审批"), `real 任院长 missed: ${renLines[1]}`);
  assert.ok(renLines[1].includes("此前担任院长"), `任院长 leaked into 担任院长: ${renLines[1]}`);
  await ctxRen.close();
  console.log("PASS [任院长] verb-prefix vs real surname");

  assert.equal(errors.length, 0, `unexpected console/page errors: ${errors.join("; ")}`);
  console.log("ALL #104 / #105 / 任院长 E2E CHECKS PASSED");
} finally {
  await browser.close();
  vite.kill();
}
