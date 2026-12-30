import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";

// Use Vite's built-in SSR module loader so all TypeScript modules (including api.ts with type-only imports) execute cleanly.
const viteServer = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});
test.after(async () => {
  await viteServer.close();
});

const {
  ALL_RULE_ITEMS,
  DEFAULT_RULE_CONFIG,
  RULE_BAR_EXPANDED_STORAGE_KEY,
  readRuleBarExpanded,
  summarizeRuleConfig,
  writeRuleBarExpanded,
} = await viteServer.ssrLoadModule("/src/utils/ruleSwitches.ts");

const {
  SANDBOX_DEMO_TEXT,
  SANDBOX_DOC_ID,
  SANDBOX_DOC_NAME,
  SANDBOX_STEP_OPTIONS,
  buildSandboxDictRaw,
  buildSandboxRules,
  buildSandboxWhitelist,
  sandboxStepExplanation,
} = await viteServer.ssrLoadModule("/src/utils/sandboxDemo.ts");

const {
  ONBOARDING_STEPS,
  QUICK_ONBOARDING_STEPS,
  RESTORE_ONBOARDING_STEPS,
  getOnboardingSteps,
} = await viteServer.ssrLoadModule("/src/utils/onboardingSteps.ts");

// Provide minimal browser-like globals so api.ts browser fallback engine can run in Node.
const memStore = new Map();
globalThis.window = {
  localStorage: {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => memStore.set(k, String(v)),
    removeItem: (k) => memStore.delete(k),
  },
  setTimeout,
  clearTimeout,
};

const { redactBatchApi, restoreBatchApi, getSecurityStatusApi } = await viteServer.ssrLoadModule("/src/api.ts");

test("summarizeRuleConfig accurately counts all 25 rules and formats disabled summary + full tooltip", () => {
  assert.equal(ALL_RULE_ITEMS.length, 25);

  const defSummary = summarizeRuleConfig(DEFAULT_RULE_CONFIG);
  assert.equal(defSummary.totalCount, 25);
  assert.equal(defSummary.enabledCount, 24);
  assert.deepEqual(defSummary.disabledLabels, ["公网 IPv4"]);
  assert.equal(defSummary.summaryText, "已关：公网 IPv4");
  assert.match(defSummary.tooltipText, /当前已关闭 1 项：公网 IPv4/);

  const allOn = summarizeRuleConfig({ ...DEFAULT_RULE_CONFIG, publicIp: true });
  assert.equal(allOn.enabledCount, 25);
  assert.deepEqual(allOn.disabledLabels, []);
  assert.equal(allOn.summaryText, "全部已开启");
  assert.match(allOn.tooltipText, /全部 25 项/);

  const fourOff = summarizeRuleConfig({
    ...DEFAULT_RULE_CONFIG,
    url: false,
    domain: false,
    publicIp: false,
    secret: false,
  });
  assert.equal(fourOff.enabledCount, 21);
  assert.deepEqual(fourOff.disabledLabels, ["网址链接", "域名", "公网 IPv4", "密钥与凭证"]);
  assert.equal(fourOff.summaryText, "已关：网址链接、域名、公网 IPv4、密钥与凭证");
  assert.match(fourOff.tooltipText, /当前已关闭 4 项：网址链接、域名、公网 IPv4、密钥与凭证/);
});

test("rule bar expansion preference defaults to collapsed and persists cleanly", () => {
  const backing = new Map();
  const mockStorage = {
    getItem: (key) => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => backing.set(key, String(value)),
  };

  assert.equal(readRuleBarExpanded(mockStorage), false);
  writeRuleBarExpanded(true, mockStorage);
  assert.equal(backing.get(RULE_BAR_EXPANDED_STORAGE_KEY), "1");
  assert.equal(readRuleBarExpanded(mockStorage), true);

  writeRuleBarExpanded(false, mockStorage);
  assert.equal(backing.get(RULE_BAR_EXPANDED_STORAGE_KEY), "0");
  assert.equal(readRuleBarExpanded(mockStorage), false);

  const brokenStorage = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("denied");
    },
  };
  assert.equal(readRuleBarExpanded(brokenStorage), false);
  assert.doesNotThrow(() => writeRuleBarExpanded(true, brokenStorage));
});

test("empty-state sandbox runs real local engine for all 4 states, reflects rule toggles, and causes zero telemetry pollution", async () => {
  assert.equal(SANDBOX_DEMO_TEXT.split("\n").length, 3);
  assert.deepEqual(
    SANDBOX_STEP_OPTIONS.map((s) => s.id),
    ["raw", "placeholder", "synthetic", "restored"]
  );
  for (const s of SANDBOX_STEP_OPTIONS) {
    assert.ok(sandboxStepExplanation(s.id).length > 6);
  }

  const dictRaw = buildSandboxDictRaw("");
  const whitelist = buildSandboxWhitelist([]);
  const beforeSec = await getSecurityStatusApi();
  assert.equal(beforeSec.lastRedactDurationMs, null);
  assert.equal(beforeSec.lastLayerCounts.dictCount, 0);
  assert.equal(beforeSec.lastLayerCounts.regexCount, 0);

  // 1. Placeholder mode via real local engine with skipTelemetry: true
  const phOut = await redactBatchApi({
    docs: [{ id: SANDBOX_DOC_ID, name: SANDBOX_DOC_NAME, content: SANDBOX_DEMO_TEXT }],
    whitelist,
    dictRaw,
    autoDictTerms: [],
    rules: buildSandboxRules(DEFAULT_RULE_CONFIG, "placeholder"),
    offlineModelEnabled: true,
    enabledModelIds: ["astrlink"],
    skipTelemetry: true,
  });
  const phRes = phOut.results[0];
  assert.ok(phRes.mappings.length >= 6, `expected >= 6 sensitive hits, got ${phRes.mappings.length}`);
  assert.ok(!phRes.redactedText.includes("海湾二期风电项目"));
  assert.ok(!phRes.redactedText.includes("华东能发〔2026〕18号"));
  assert.ok(!phRes.redactedText.includes("华东能源集团有限公司"));
  assert.ok(!phRes.redactedText.includes("4850.5"));
  assert.ok(!phRes.redactedText.includes("李明华"));
  assert.ok(!phRes.redactedText.includes("13812345678"));
  assert.ok(phRes.redactedText.includes("财务部"), "whitelisted 财务部 must remain plain");

  // 2. Synthetic mode via real local engine with skipTelemetry: true
  const synOut = await redactBatchApi({
    docs: [{ id: SANDBOX_DOC_ID, name: SANDBOX_DOC_NAME, content: SANDBOX_DEMO_TEXT }],
    whitelist,
    dictRaw,
    autoDictTerms: [],
    rules: buildSandboxRules(DEFAULT_RULE_CONFIG, "synthetic"),
    offlineModelEnabled: true,
    enabledModelIds: ["astrlink"],
    skipTelemetry: true,
  });
  const synRes = synOut.results[0];
  assert.ok(synRes.mappings.length >= 6);
  assert.ok(!synRes.redactedText.includes("李明华"));
  assert.ok(!synRes.redactedText.includes("13812345678"));
  assert.ok(!synRes.redactedText.includes("〔人"));

  // 3. Real single-pass restore round-trip for both placeholder and synthetic outputs
  const [restoredPh, restoredSyn] = await restoreBatchApi([
    { docId: "ph", aiText: phRes.redactedText, mappings: phRes.mappings, fuzzyConfirmed: false },
    { docId: "syn", aiText: synRes.redactedText, mappings: synRes.mappings, fuzzyConfirmed: false },
  ]);
  assert.equal(restoredPh.restoredText, SANDBOX_DEMO_TEXT);
  assert.equal(restoredPh.unmatchedCount, 0);
  assert.ok(restoredPh.exactCount >= 6);
  assert.equal(restoredSyn.restoredText, SANDBOX_DEMO_TEXT);
  assert.equal(restoredSyn.unmatchedCount, 0);

  // 4. Rule toggle linkage: disabling phone & amount leaves them untouched in real sandbox output
  const reducedOut = await redactBatchApi({
    docs: [{ id: SANDBOX_DOC_ID, name: SANDBOX_DOC_NAME, content: SANDBOX_DEMO_TEXT }],
    whitelist,
    dictRaw,
    autoDictTerms: [],
    rules: buildSandboxRules({ ...DEFAULT_RULE_CONFIG, phone: false, amount: false }, "placeholder"),
    offlineModelEnabled: true,
    enabledModelIds: ["astrlink"],
    skipTelemetry: true,
  });
  const reducedRes = reducedOut.results[0];
  assert.ok(reducedRes.redactedText.includes("13812345678"));
  assert.ok(reducedRes.redactedText.includes("4850.5"));
  assert.equal(reducedRes.mappings.length, phRes.mappings.length - 2);

  // 5. Strict zero pollution of whitebox security telemetry
  const afterSec = await getSecurityStatusApi();
  assert.equal(afterSec.lastRedactDurationMs, null, "sandbox must not overwrite lastRedactDurationMs");
  assert.equal(afterSec.lastLayerCounts.dictCount, 0, "sandbox must not pollute dictCount");
  assert.equal(afterSec.lastLayerCounts.regexCount, 0, "sandbox must not pollute regexCount");
  assert.equal(afterSec.lastLayerCounts.modelCount, 0, "sandbox must not pollute modelCount");
  assert.equal(afterSec.outboundRequestCount, 0, "sandbox must make 0 outbound requests");
});

test("first-launch onboarding converges to 3 concise steps while preserving full 9-step and 4-step restore tours", () => {
  assert.equal(QUICK_ONBOARDING_STEPS.length, 3);
  assert.equal(ONBOARDING_STEPS.length, 9);
  assert.equal(RESTORE_ONBOARDING_STEPS.length, 4);
  assert.deepEqual(
    QUICK_ONBOARDING_STEPS.map((s) => s.targetSelector),
    ['[data-tour="import"]', '[data-tour="export"]', '[data-tour="nav-tabs"]']
  );
  assert.equal(getOnboardingSteps("quick"), QUICK_ONBOARDING_STEPS);
  assert.equal(getOnboardingSteps("full"), ONBOARDING_STEPS);
  assert.equal(getOnboardingSteps("restore"), RESTORE_ONBOARDING_STEPS);
});

test("Phase 2 Plan A CSS maintains single-line ellipsis summary bar, merged empty grid, and reduced-motion guard", () => {
  const css = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  assert.match(css, /\.rule-bar\s*\{[^}]*min-height:\s*36px;[^}]*flex-wrap:\s*nowrap;/s);
  assert.match(
    css,
    /\.rule-bar-off-summary\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s
  );
  assert.match(
    css,
    /\.batch-shell\.batch-shell-empty-merged\s*\{[^}]*grid-template-columns:\s*272px\s+1fr;/s
  );
  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.rule-expanded-panel\s*\{[^}]*animation:\s*none;/s
  );
});
