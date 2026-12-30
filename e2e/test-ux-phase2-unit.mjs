import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "vite";

// Use Vite's built-in SSR module loader so all TypeScript modules execute cleanly.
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
  ONBOARDING_STEPS,
  QUICK_ONBOARDING_STEPS,
  RESTORE_ONBOARDING_STEPS,
  getOnboardingSteps,
} = await viteServer.ssrLoadModule("/src/utils/onboardingSteps.ts");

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

test("empty-state sandbox card files are removed while minimal empty workspace styles remain", () => {
  assert.equal(
    fs.existsSync(new URL("../src/components/EmptySandboxCard.tsx", import.meta.url)),
    false,
    "EmptySandboxCard.tsx must be removed"
  );
  assert.equal(
    fs.existsSync(new URL("../src/utils/sandboxDemo.ts", import.meta.url)),
    false,
    "sandboxDemo.ts must be removed"
  );
  const css = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.sandbox-card\s*\{/, "sandbox card CSS must be cleaned up");
  assert.match(css, /\.empty-workspace-pane\s*\{/, "minimal empty workspace pane CSS must exist");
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

test("Phase 2 CSS maintains single-line ellipsis summary bar, merged empty grid, and reduced-motion guard", () => {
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
