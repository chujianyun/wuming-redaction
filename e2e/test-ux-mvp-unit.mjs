import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && !specifier.endsWith(".js")) {
      const parentDir = fileURLToPath(new URL(".", context.parentURL));
      const candidate = new URL(`${specifier}.ts`, pathToFileURL(parentDir));
      if (fs.existsSync(candidate)) {
        return nextResolve(candidate.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  DROP_EFFECT_OPTIONS,
  FEATURED_DROP_EFFECT_IDS,
  FEATURED_DROP_EFFECT_OPTIONS,
  MORE_DROP_EFFECT_OPTIONS,
  isMoreDropEffectStyle,
  normalizeDropEffectStyle,
} = await import("../src/utils/dropEffects.ts");
const {
  countPreviewSearchMatches,
  findTextMatches,
  splitTextByMatches,
} = await import("../src/utils/inDocSearch.ts");
const {
  countTotalPendingAcrossDocs,
  findNextPendingDoc,
} = await import("../src/utils/crossDocReview.ts");
const { getCategoryColorGroup } = await import("../src/types.ts");

test("drop effects converge to 4 featured + 5 more while preserving all 9 legacy styles", () => {
  assert.equal(DROP_EFFECT_OPTIONS.length, 9);
  assert.equal(FEATURED_DROP_EFFECT_OPTIONS.length, 4);
  assert.equal(MORE_DROP_EFFECT_OPTIONS.length, 5);
  assert.deepEqual(
    FEATURED_DROP_EFFECT_OPTIONS.map((o) => o.id),
    ["redact-swipe", "ink-stamp", "vault-shield", "mechanical-caps"]
  );
  assert.deepEqual(FEATURED_DROP_EFFECT_IDS, [
    "redact-swipe",
    "ink-stamp",
    "vault-shield",
    "mechanical-caps",
  ]);
  for (const legacyId of [
    "privacy-scan",
    "ink-ripple",
    "magnetic-vortex",
    "bubble-pop",
    "paper-confetti",
  ]) {
    assert.equal(normalizeDropEffectStyle(legacyId), legacyId);
    assert.equal(isMoreDropEffectStyle(legacyId), true);
  }
  assert.equal(isMoreDropEffectStyle("redact-swipe"), false);
});

test("inDocSearch finds case-insensitive matches, splits highlights, and counts preview segments", () => {
  const matches = findTextMatches("星辰科技与星辰科技签署合作协议（STAR/star）", "star");
  assert.equal(matches.length, 2);
  assert.deepEqual(matches[0], { start: 16, end: 20 });
  assert.deepEqual(matches[1], { start: 21, end: 25 });

  const { chunks, nextMatchIndex } = splitTextByMatches("甲方：星辰科技，乙方：星辰科技", "星辰科技", 3);
  assert.equal(nextMatchIndex, 5);
  assert.deepEqual(
    chunks.filter((c) => c.isMatch).map((c) => ({ text: c.text, idx: c.matchIndex })),
    [
      { text: "星辰科技", idx: 3 },
      { text: "星辰科技", idx: 4 },
    ]
  );

  const segments = [
    { kind: "plain", text: "甲方为 " },
    {
      kind: "token",
      token: "〔企01〕",
      orig: "星辰科技",
      category: "org",
      source: "dict",
    },
    { kind: "plain", text: "，备注：〔企01〕" },
  ];
  assert.equal(countPreviewSearchMatches(segments, "〔企01〕"), 2);
  assert.equal(countPreviewSearchMatches(segments, "星辰科技"), 0);
});

test("crossDocReview navigates seamlessly forward and backward across documents with pending items", () => {
  const docs = [
    { id: "d1", name: "一.txt", ext: "txt", selected: true, content: "a" },
    { id: "d2", name: "二.txt", ext: "txt", selected: true, content: "b" },
    { id: "d3", name: "三.txt", ext: "txt", selected: true, content: "c" },
  ];
  const resultsMap = {
    d1: {
      docId: "d1",
      redactedText: "a",
      segments: [{ kind: "suspect", text: "疑似词1", category: "org", reason: "疑似机构" }],
      mappings: [],
      secretHits: [],
      discoveredTerms: [],
    },
    d2: {
      docId: "d2",
      redactedText: "b",
      segments: [{ kind: "plain", text: "无待确认项" }],
      mappings: [],
      secretHits: [],
      discoveredTerms: [],
    },
    d3: {
      docId: "d3",
      redactedText: "c",
      segments: [
        { kind: "suspect", text: "疑似词3A", category: "person", reason: "疑似人名" },
        { kind: "suspect", text: "疑似词3B", category: "amount", reason: "疑似金额" },
      ],
      mappings: [],
      secretHits: [],
      discoveredTerms: [],
    },
  };
  const reviewed = new Set();

  assert.equal(countTotalPendingAcrossDocs(docs, resultsMap, reviewed), 3);

  // Forward from d1 skips d2 (no pending) and lands on d3 first item
  const forwardFromD1 = findNextPendingDoc(docs, resultsMap, reviewed, "d1", 1);
  assert.deepEqual(forwardFromD1, { docId: "d3", docName: "三.txt", position: "first", count: 2 });

  // Backward from d1 wraps around to d3 last item
  const backwardFromD1 = findNextPendingDoc(docs, resultsMap, reviewed, "d1", -1);
  assert.deepEqual(backwardFromD1, { docId: "d3", docName: "三.txt", position: "last", count: 2 });

  // Forward from d3 wraps around to d1 first item
  const forwardFromD3 = findNextPendingDoc(docs, resultsMap, reviewed, "d3", 1);
  assert.deepEqual(forwardFromD3, { docId: "d1", docName: "一.txt", position: "first", count: 1 });

  // After reviewing d1's term, only d3 has pending items
  const reviewedD1 = new Set(["疑似词1"]);
  assert.equal(countTotalPendingAcrossDocs(docs, resultsMap, reviewedD1), 2);
  const fromD2 = findNextPendingDoc(docs, resultsMap, reviewedD1, "d2", 1);
  assert.equal(fromD2?.docId, "d3");
});

test("category color groups stay strictly within 5 restrained semantic groups", () => {
  const categories = [
    "org",
    "person",
    "project",
    "term",
    "phone",
    "id_card",
    "bank_card",
    "credit_code",
    "email",
    "address",
    "region",
    "license_plate",
    "account",
    "amount",
    "doc_no",
    "date",
    "secret",
    "ip",
    "domain",
    "url",
    "sensitive",
    "custom",
  ];
  const groups = new Set(categories.map((c) => getCategoryColorGroup(c)));
  assert.equal(groups.size, 5);
  assert.deepEqual(
    Array.from(groups).sort(),
    ["credential", "custom", "finance", "identity", "org"]
  );
  assert.equal(getCategoryColorGroup("person"), "identity");
  assert.equal(getCategoryColorGroup("org"), "org");
  assert.equal(getCategoryColorGroup("amount"), "finance");
  assert.equal(getCategoryColorGroup("phone"), "credential");
  assert.equal(getCategoryColorGroup("custom"), "custom");
});

test("category coloring CSS uses unified tokens across light/dark/system-dark and styles both tok-core and tok-suffix", () => {
  const css = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const groups = ["identity", "org", "finance", "credential", "custom"];

  for (const g of groups) {
    assert.match(
      css,
      new RegExp(`\\.cat-${g}\\s*\\{[^}]*--cat-bg:[^;]+;[^}]*--cat-ink:[^;]+;[^}]*--cat-border:[^;]+;`, "s"),
      `Light theme .cat-${g} must define --cat-bg, --cat-ink, --cat-border`
    );
    assert.match(
      css,
      new RegExp(`:root\\[data-theme="dark"\\]\\s*\\.cat-${g}\\s*\\{[^}]*--cat-bg:[^;]+;[^}]*--cat-ink:[^;]+;[^}]*--cat-border:[^;]+;`, "s"),
      `Dark theme .cat-${g} must define --cat-bg, --cat-ink, --cat-border`
    );
    assert.match(
      css,
      new RegExp(`:root:not\\(\\[data-theme="light"\\]\\)\\s*\\.cat-${g}\\s*\\{[^}]*--cat-bg:[^;]+;[^}]*--cat-ink:[^;]+;[^}]*--cat-border:[^;]+;`, "s"),
      `System dark theme .cat-${g} must define --cat-bg, --cat-ink, --cat-border`
    );
  }

  // Unified category token selector must beat :root[data-theme="dark"] .tok.tok-alias (specificity >= 0,5,0)
  assert.match(
    css,
    /:root\s+\.preview-surface\s+\.tok\.color-by-category\[data-cat-group\][\s\S]*?background:\s*var\(--cat-bg\);[\s\S]*?color:\s*var\(--cat-ink\);[\s\S]*?border-color:\s*var\(--cat-border\);/,
    "category token rule must beat :root[data-theme=dark] .tok.tok-alias specificity"
  );
  // Suffixed compound tokens must apply category vars to BOTH .tok-core AND .tok-suffix with higher specificity than .source-dict
  assert.match(
    css,
    /:root\s+\.preview-surface\s+\.tok\.has-suffix\.color-by-category\[data-cat-group\]\s+\.tok-core\s*\{[^}]*background:\s*var\(--cat-bg\);[^}]*color:\s*var\(--cat-ink\);[^}]*border-color:\s*var\(--cat-border\);/s,
    "tok-core inside suffixed category token must consume --cat-bg/--cat-ink/--cat-border with [data-cat-group] specificity"
  );
  assert.match(
    css,
    /:root\s+\.preview-surface\s+\.tok\.has-suffix\.color-by-category\[data-cat-group\]\s+\.tok-suffix\s*\{[^}]*color:\s*var\(--cat-ink\);[^}]*border-color:\s*var\(--cat-border\);/s,
    "tok-suffix inside suffixed category token must consume --cat-ink and --cat-border (never blue --accent-border)"
  );
  assert.match(
    css,
    /mark\.search-hit\s*\{[^}]*color:\s*inherit;/s,
    "in-doc search highlight must preserve inherited category color inside tok-core and tok-suffix"
  );
});

test("preview footer has narrow-container responsive guard preventing legend wrap/overflow at 1060x680", () => {
  const css = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.preview-pane-footer\s*\{[^}]*container-type:\s*inline-size;/s,
    "preview pane footer must declare container-type: inline-size for narrow-width adaptation"
  );
  assert.match(
    css,
    /@container\s*\(max-width:\s*540px\)\s*\{[^}]*\.cat-color-legend\s*\{[^}]*display:\s*none;/s,
    "category legend must collapse cleanly when preview footer inline width <= 540px"
  );
  assert.match(
    css,
    /\.pane-footer\s*>\s*\.pane-meta\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/s,
    "pane footer meta text must truncate cleanly on narrow windows so action buttons never clip"
  );
  assert.match(
    css,
    /\.pane-footer\s*>\s*\.btn\s*\{[^}]*flex-shrink:\s*0;[^}]*white-space:\s*nowrap;/s,
    "pane footer action buttons must never shrink or clip at 1060x680"
  );
});
