// 反馈 147：法律名称不被当成单位；大量实体也用自然的假名，并能完整还原。样例与 Rust 共用。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "vite";

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
test.after(() => vite.close());
globalThis.window ??= {};
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { redactBatchApi, restoreBatchApi } = await vite.ssrLoadModule("/src/api.ts");
const { DEFAULT_RULE_CONFIG } = await vite.ssrLoadModule("/src/utils/ruleSwitches.ts");
const { CN_ADMIN_REGIONS_RAW } = await vite.ssrLoadModule("/src/utils/cnRegionsData.ts");
const { isAdminRegionStem } = await vite.ssrLoadModule("/src/utils/regionRules.ts");
const { handwrittenNames } = await vite.ssrLoadModule("/src/utils/synthetic.ts");
const fixture = JSON.parse(fs.readFileSync("e2e/fixtures-feedback-147.json", "utf8"));
const CODE = { person: "人", org: "企", address: "址", project: "项", region: "区" };

const redact = (texts, { dictRaw = "", rules = {} } = {}) =>
  redactBatchApi({
    docs: texts.map((content, i) => ({ id: `d${i}`, name: `d${i}.txt`, content })),
    whitelist: [], dictRaw, autoDictTerms: [], offlineModelEnabled: false, sessionTerms: [],
    rules: { ...DEFAULT_RULE_CONFIG, redactionMode: "synthetic", dateYear: true, dateMonth: true, dateDay: true, ...rules },
  });
const restore = async (aiText, mappings, fuzzyConfirmed = false) =>
  (await restoreBatchApi([{ docId: "x", aiText, mappings, fuzzyConfirmed }]))[0];
const origs = (out) => out.results[0].mappings.map((m) => m.orig);
const confirmList = (out) => out.results[0].segments.filter((s) => s.kind === "suspect").map((s) => s.text);
const assertNatural = (token) => assert.doesNotMatch(token, /示例|林某|User |-\d+$/, `编号式假名：${token}`);
const assertRestores = async (texts, out) => {
  for (const [i, r] of out.results.entries()) {
    const back = await restore(r.redactedText, out.globalMappings);
    assert.equal(back.restoredText, texts[i]);
    assert.equal(back.fuzzyCount, 0);
  }
};

for (const c of fixture.laws) {
  test(`法律名保留：${c.text}`, async () => {
    for (const orgGeneral of [true, false]) {
      const out = await redact([c.text], { rules: { orgGeneral } });
      assert.deepEqual(origs(out), c.redacted);
      assert.deepEqual(confirmList(out), c.confirm);
    }
  });
}

for (const c of fixture.realNames) {
  test(`真实名称照常替换：${c.text}`, async () => {
    const out = await redact([c.text]);
    assert.deepEqual(origs(out), c.redacted);
    await assertRestores([c.text], out);
  });
}

test("词库里的词优先于法律名", async () => {
  const out = await redact(["依据《中华人民共和国商业银行法》执行"], { dictRaw: "商业银行 => 企" });
  assert.deepEqual(origs(out), ["商业银行"]);
});

for (const c of fixture.crowds) {
  test(`大量${c.name}：自然、不重复、后面紧跟数字也能还原`, async () => {
    const words = [..."赵李张刘王吴胡朱高林何马"].flatMap((x) =>
      [..."狐狮虎象熊狼鹰鲸豹獭貂鹏"].map((y) => (c.short ? `${y}${x}${c.suffix}` : `${x}${y}甲${c.suffix}`)));
    const text = words.map((w) => `${w}5个，${w}2024份，${w}。\n`).join("");
    for (const keepEntitySuffix of [true, false]) {
      const out = await redact([text], { dictRaw: words.map((w) => `${w} => ${CODE[c.category]}`).join("\n"), rules: { keepEntitySuffix } });
      const fakes = out.globalMappings.filter((m) => m.category === c.category).map((m) => m.token);
      assert.ok(fakes.length >= words.length);
      assert.equal(new Set(fakes).size, fakes.length, "假名重复");
      fakes.forEach((f) => { assertNatural(f); assert.ok(!text.includes(f)); });
      await assertRestores([text], out);
    }
  });
}

test("一批 1434 个地名共用映射：自然、前后一致、完整还原", async () => {
  const places = CN_ADMIN_REGIONS_RAW.split("\n").map((s) => s.trim()).filter((s) => s.length > 2);
  const texts = [places.slice(0, 1434).join("\n"), "分别对昆明、昭通、保山5个州（市）实施审计；昭通市市审计局，红河州审计局，保山市2024年完成。"];
  const out = await redact(texts);
  const fake = (orig) => out.globalMappings.find((m) => m.orig === orig)?.token;
  out.globalMappings.filter((m) => m.category === "region").forEach((m) => { assertNatural(m.token); assert.ok(!places.includes(m.token)); });
  assert.equal(fake("昭通市"), `${fake("昭通")}市`);
  await assertRestores(texts, out);
});

test("旧钥匙里的编号假名后面紧跟数字：先待确认，确认后还原", async () => {
  const entry = (token, orig, category) => ({ token, orig, category, source: "regex" });
  const key = [entry("示例地区350", "保山", "region"), entry("林某45", "王建国", "person"), entry("云帆智算项目-2", "蓝鲸工程", "project")];
  const text = "示例地区3505个州，林某451.5次，云帆智算项目-23期，示例地区350。";
  const asked = await restore(text, key);
  assert.deepEqual(asked.segments.filter((s) => s.kind === "fuzzy").map((s) => s.reason), Array(3).fill("后面紧跟数字"));
  assert.equal(asked.exactCount, 1);
  assert.equal((await restore(text, key, true)).restoredText, "保山5个州，王建国1.5次，蓝鲸工程3期，保山。");
});

test("原有假名不与县级以上地名同名，简称也不同名", () => {
  const forms = (name) => [...Array.from({ length: name.length - 1 }, (_, i) => name.slice(0, i + 2)), name.slice(1)];
  assert.deepEqual(handwrittenNames().filter((name) => forms(name).some(isAdminRegionStem)), []);
});

test("原有假名与桌面端一致", () => {
  const pools = (file) => Object.fromEntries(
    [...fs.readFileSync(file, "utf8").matchAll(/const (\w+_POOL)(?:: &\[&str\])? = &?\[([^\]]*)\]/g)].map(([, name, body]) => [name, body.match(/"[^"]+"/g)]));
  const desktop = pools("src-tauri/src/redactor/synthetic.rs");
  assert.equal(Object.keys(desktop).length, 10);
  assert.deepEqual(pools("src/utils/synthetic.ts"), desktop);
});

test("旧钥匙里换掉的假名仍能还原", async () => {
  const names = "清河 云溪 南溪 兰溪 北辰 兴业 广安 向阳 宁远 裕民 永兴 嘉禾 泰和 海棠 傅临川".split(" ");
  const key = names.map((token, i) => ({ token, orig: `原名${"甲乙丙丁戊己庚辛壬癸子丑寅卯辰"[i]}`, category: "region", source: "regex" }));
  const back = await restore(names.map((n) => `${n}5个`).join("，"), key);
  assert.equal(back.restoredText, key.map((m) => `${m.orig}5个`).join("，"));
  assert.equal(back.fuzzyCount, 0);
});
