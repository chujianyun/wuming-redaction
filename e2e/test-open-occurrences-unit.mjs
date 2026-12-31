// 反馈 122：操作窗里的「共 N 处」必须等于真正会被脱敏的数量。样例与 Rust 共用。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "vite";

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
test.after(() => vite.close());
globalThis.window ??= {};
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { redactBatchApi } = await vite.ssrLoadModule("/src/api.ts");
const { DEFAULT_RULE_CONFIG } = await vite.ssrLoadModule("/src/utils/ruleSwitches.ts");
const { countOpenOccurrences } = await vite.ssrLoadModule("/src/utils/openOccurrences.ts");
const cases = JSON.parse(fs.readFileSync("e2e/fixtures-open-occurrences.json", "utf8"));

for (const c of cases) {
  for (const redactionMode of ["placeholder", "synthetic", "mask"]) {
    test(`${c.name}（${redactionMode}）`, async () => {
      const rules = { ...DEFAULT_RULE_CONFIG, redactionMode };
      for (const r of c.rulesOff) rules[r] = false;
      const out = await redactBatchApi({
        docs: c.texts.map((content, i) => ({ id: `d${i}`, name: `d${i}.txt`, content })),
        whitelist: c.whitelist, dictRaw: c.dict.map((t) => `${t} => 词`).join("\n"), autoDictTerms: [], rules, offlineModelEnabled: false,
        sessionTerms: c.session.map((primary) => ({ primary, aliases: [], category: "term", autoAdded: false })),
      });
      const n = out.results.reduce((sum, r) => sum + countOpenOccurrences(r.segments, c.term, c.category), 0);
      assert.equal(n, c.expect);
    });
  }
}
