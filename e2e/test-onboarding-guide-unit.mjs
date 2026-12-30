import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

const viteServer = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});
test.after(() => viteServer.close());

const { GUIDE_STEPS, shouldAutoStartGuide, placeGuideCard } =
  await viteServer.ssrLoadModule("/src/utils/onboardingGuide.ts");

test("only a brand-new user gets the guide automatically", () => {
  // 新用户：没同意过声明，也没看过引导
  assert.equal(shouldAutoStartGuide({ acceptedDisclaimerVersion: 0, onboardingCompleted: false }), true);
  // 老用户升级：同意过旧版声明，即使没有引导记录也不弹
  assert.equal(shouldAutoStartGuide({ acceptedDisclaimerVersion: 1, onboardingCompleted: false }), false);
  // 已看过：重新确认声明时也不弹
  assert.equal(shouldAutoStartGuide({ acceptedDisclaimerVersion: 0, onboardingCompleted: true }), false);
  assert.equal(shouldAutoStartGuide({ acceptedDisclaimerVersion: 1, onboardingCompleted: true }), false);
});

test("guide stays at 3 short steps and keeps the facts that affect user files", () => {
  assert.equal(GUIDE_STEPS.length, 3);
  for (const s of GUIDE_STEPS) {
    assert.ok(s.title.length <= 16, s.title);
    assert.ok(s.description.length <= 60, s.description);
  }
  const all = GUIDE_STEPS.map((s) => s.description).join("");
  assert.match(all, /原文件不动/);
  assert.match(all, /可能有漏/);
  assert.match(all, /口令要记住/);
});

test("card stays inside the window and never covers the highlighted target", () => {
  const card = { width: 320, height: 170 };
  for (const [vw, vh] of [[1060, 680], [1320, 840], [2560, 1400]]) {
    const targets = [
      ["right", { left: 10, top: 137, width: 250, height: 80 }],
      ["right", { left: 0, top: vh - 116, width: 271, height: 80 }],
      ["bottom", { left: vw / 2 - 107, top: 7, width: 214, height: 36 }],
    ];
    for (const [placement, t] of targets) {
      const p = placeGuideCard(t, card, { width: vw, height: vh }, placement);
      assert.ok(p.left >= 0 && p.top >= 0, JSON.stringify(p));
      assert.ok(p.left + card.width <= vw && p.top + card.height <= vh, JSON.stringify(p));
      const overlaps =
        p.left < t.left + t.width && p.left + card.width > t.left &&
        p.top < t.top + t.height && p.top + card.height > t.top;
      assert.equal(overlaps, false, `${vw}x${vh} ${JSON.stringify(p)}`);
    }
  }
});
