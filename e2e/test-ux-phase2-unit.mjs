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

const { DEFAULT_RULE_CONFIG, RULE_BAR, normalizeRules } =
  await viteServer.ssrLoadModule("/src/utils/ruleSwitches.ts");

const { DEFAULT_APP_SETTINGS } = await viteServer.ssrLoadModule("/src/api.ts");

test("direct single-row rule switches keep 8 top-level entries and accurate default counts", () => {
  assert.equal(RULE_BAR.length, 8);
  const groups = RULE_BAR.filter((entry) => "items" in entry);
  assert.equal(groups.length, 5);
  const totalItems = RULE_BAR.reduce(
    (sum, entry) => sum + ("items" in entry ? entry.items.length : 1),
    0
  );
  assert.equal(totalItems, 25);

  assert.equal(DEFAULT_RULE_CONFIG.publicIp, false);
  assert.equal(DEFAULT_RULE_CONFIG.person, true);

  const normalized = normalizeRules({ orgPerson: false, tech: false });
  assert.equal(normalized.org, false);
  assert.equal(normalized.person, false);
  assert.equal(normalized.url, false);
  assert.equal(normalized.publicIp, false);
});

test("Plan B removes sandbox card, the old 9-step onboarding tour, 10s walkthrough, and press-and-hold burn files", () => {
  const removedFiles = [
    "../src/components/EmptySandboxCard.tsx",
    "../src/utils/sandboxDemo.ts",
    "../src/components/OnboardingTour.tsx",
    "../src/utils/onboardingSteps.ts",
    "../src/components/WalkthroughModal.tsx",
    "../src/components/BurnHoldButton.tsx",
    "../src/components/ShortcutCheatSheetModal.tsx",
  ];
  for (const rel of removedFiles) {
    assert.equal(
      fs.existsSync(new URL(rel, import.meta.url)),
      false,
      `${rel} must be removed in Plan B`
    );
  }
});

test("Plan B sets drop effects default to false and placeholder color mode default to source", () => {
  assert.equal(DEFAULT_APP_SETTINGS.dropEffectEnabled, false);
  assert.equal(DEFAULT_APP_SETTINGS.dropEffectSoundEnabled, false);
  assert.equal(DEFAULT_APP_SETTINGS.placeholderColorMode, "source");
});

test("Plan B CSS restores single-row rule-bar, bottom-right subtle light toast, and cleans up removed UI styles", () => {
  const css = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  assert.match(css, /\.rule-bar\s*\{[^}]*min-height:\s*36px;[^}]*flex-wrap:\s*nowrap;/s);
  assert.match(css, /\.empty-workspace-pane\s*\{/);
  assert.match(
    css,
    /\.batch-shell\.batch-shell-empty-merged\s*\{[^}]*grid-template-columns:\s*272px\s+1fr;/s
  );
  assert.match(
    css,
    /\.toast\s*\{[^}]*bottom:\s*78px;[^}]*right:\s*18px;[^}]*background:\s*var\(--bg-surface\);/s,
    "toast must be downgraded to bottom-right subtle light surface bar above pane footer"
  );
  assert.match(css, /\.toast-close\s*\{/, "toast must provide a subtle close button style");
  assert.match(css, /\.toast\.toast-above-discover\s*\{/, "toast must elevate when model-discover-bar is visible");
  assert.match(css, /\.preview-search-btn\s*\{/, "preview mode strip must style the 26x26 magnifier search button");
  assert.match(css, /\.btn-danger-confirm\s*\{/, "two-click burn confirmation style must exist");

  const removedSelectors = [
    /\.sandbox-card\s*\{/,
    /\.rule-bar-wrap\s*\{/,
    /\.rule-expanded-panel\s*\{/,
    /\.onboarding-overlay\s*\{/,
    /\.walkthrough-sheet\s*\{/,
    /\.burn-hold-btn\s*\{/,
    /\.audit-pass-seal\s*\{/,
    /\.status-sound-btn\s*\{/,
    /\.tok-restored-reveal\s*\{/,
    /\.titlebar-hint-dot\s*\{/,
    /\.btn-attention\s*\{/,
    /\.shortcut-sheet\s*\{/,
    /\.shortcut-kbd\s*\{/,
  ];
  for (const re of removedSelectors) {
    assert.doesNotMatch(css, re, `removed selector ${re} must not remain in app.css`);
  }
});

test("Feedback 106/111/112 source invariants: magnifier toggle, shortcut modal removed, toast durations converged", () => {
  const appSrc = fs.readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const redactSrc = fs.readFileSync(new URL("../src/components/RedactView.tsx", import.meta.url), "utf8");

  // ID 106: magnifier button in preview mode strip
  assert.match(redactSrc, /data-testid="preview-search-btn"/);
  assert.match(redactSrc, /onToggleInDocSearch/);

  // ID 112: shortcut cheatsheet modal & menu item completely removed, underlying shortcuts kept
  assert.doesNotMatch(appSrc, /ShortcutCheatSheetModal/);
  assert.doesNotMatch(appSrc, /shortcut-cheatsheet-btn/);
  assert.match(appSrc, /if \(key === "f"\)/);

  // ID 111: toast durations converged to 2800ms (with action) / 2000ms (plain), no 5000ms left on dict undo toasts
  assert.match(appSrc, /options\?\.actionLabel \? 2800 : 2000/);
  assert.match(appSrc, /data-testid="toast-close"/);
  assert.doesNotMatch(
    appSrc,
    /handleAddEntryToDict[\s\S]*?actionLabel:\s*"撤销",\s*\n\s*durationMs:\s*5000/,
    "handleAddEntryToDict undo toast must not remain 5000ms"
  );
  assert.doesNotMatch(
    appSrc,
    /handleEditEntryInDict[\s\S]*?actionLabel:\s*"撤销",\s*\n\s*durationMs:\s*5000/,
    "handleEditEntryInDict undo toast must not remain 5000ms"
  );
  assert.doesNotMatch(
    appSrc,
    /handleRemoveEntryFromDict[\s\S]*?actionLabel:\s*"撤销",\s*\n\s*durationMs:\s*5000/,
    "handleRemoveEntryFromDict undo toast must not remain 5000ms"
  );
});
