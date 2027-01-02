// 反馈 #147 / #148 / #149 及 2 处隐藏问题（方案 B：结构化仿真引擎升级）前端镜像单测
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

if (typeof globalThis.window === "undefined") {
  globalThis.window = {};
}

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});
test.after(() => vite.close());

const api = await vite.ssrLoadModule("/src/api.ts");
const { DEFAULT_RULE_CONFIG } = await vite.ssrLoadModule("/src/utils/ruleSwitches.ts");
const { SyntheticGenerator, scaleAmountText } = await vite.ssrLoadModule("/src/utils/synthetic.ts");
const { CN_ADMIN_REGIONS_RAW } = await vite.ssrLoadModule("/src/utils/cnRegionsData.ts");

function makeCfg(scaleFixed = null) {
  return {
    ...DEFAULT_RULE_CONFIG,
    redactionMode: "synthetic",
    keepEntitySuffix: true,
    amountProportionalScale: scaleFixed !== null,
    amountScaleCustomFactor: scaleFixed,
  };
}

function runRedact(docs, rules) {
  return api.redactBatchApi({
    docs,
    whitelist: [],
    dictRaw: "",
    autoDictTerms: [],
    rules,
    offlineModelEnabled: false,
  });
}

test("项 1（TS镜像）：书名号法律法规不被误拆，非国家法规中的真实实体照常脱敏", async () => {
  const text =
    '上述做法不符合《中华人民共和国商业银行法》第三十五条"商业银行开展贷款业务"，同时参照《中国人民银行法》《农村商业银行管理暂行规定》，但《昆明市城市管理条例》和《招商银行内部管理办法》中的真实地名与银行照常脱敏。';
  const out = await runRedact([{ id: "d1", name: "law.docx", content: text }], makeCfg());
  const redacted = out.results[0].redactedText;
  assert.ok(redacted.includes("《中华人民共和国商业银行法》"), `corrupted: ${redacted}`);
  assert.ok(redacted.includes("《中国人民银行法》"), `corrupted: ${redacted}`);
  assert.ok(redacted.includes("《农村商业银行管理暂行规定》"), `corrupted: ${redacted}`);
  assert.ok(!redacted.includes("昆明市"), `city should be redacted: ${redacted}`);
  assert.ok(!redacted.includes("招商银行"), `real bank should be redacted: ${redacted}`);
  assert.ok(!out.globalMappings.some((m) => m.orig.includes("国商业银行")));
});

test("项 2（TS镜像）：大批量 1500+ 行政区划后仿真地名不退化为示例地区且跨文档一致", async () => {
  const vocabDoc = CN_ADMIN_REGIONS_RAW.split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 1500)
    .join("\n");
  const bizDoc =
    "要求分别对昆明、昭通、文山、红河、保山5个州（市）实施审计；要求昭通市审计局对本辖区进行审计。";
  const out = await runRedact(
    [
      { id: "v", name: "词库.xlsx", content: vocabDoc },
      { id: "b", name: "测试文稿.docx", content: bizDoc },
    ],
    makeCfg()
  );
  const redacted = out.results[1].redactedText;
  assert.ok(!redacted.includes("示例地区"), `degraded: ${redacted}`);
  const zt = out.globalMappings.find((m) => m.orig === "昭通");
  const ztOrg = out.globalMappings.find((m) => m.orig === "昭通市审计局");
  assert.ok(zt && ztOrg, "expected 昭通 and 昭通市审计局 mappings");
  assert.equal(ztOrg.token, `${zt.token}市审计局`);

  const gen = new SyntheticGenerator(42, "");
  const seen = new Set();
  for (let i = 0; i < 1500; i += 1) {
    const tok = gen.generate(`测试地${i}县`, "region", undefined, 0, true);
    assert.ok(!tok.includes("示例地区") && !/\d/.test(tok), `degraded #${i}: ${tok}`);
    assert.ok(tok.endsWith("县"));
    assert.ok(!seen.has(tok), `duplicate: ${tok}`);
    seen.add(tok);
  }
});

test("项 3（TS镜像）：企业四段结构拆解保留招投标/工程/监理/测绘等行业词且不跨界", async () => {
  const text =
    "由楚雄竭诚招标代理有限责任公司、元谋建筑安装有限责任公司、云南楚雄联盛工程监理有限公司、楚雄智群工程建设监理有限公司、楚雄腾达市政工程有限公司、云南亚太会计师事务所、楚雄兴达建筑公司、楚雄兴盛工厂及楚雄星光有限责任公司共同实施。";
  const out = await runRedact([{ id: "c", name: "corp.docx", content: text }], makeCfg());
  const byOrig = (orig) => {
    const hit = out.globalMappings.find((m) => m.orig === orig);
    assert.ok(hit, `missing mapping for ${orig}`);
    return hit.token;
  };
  const checks = [
    ["楚雄竭诚招标代理有限责任公司", "招标代理有限责任公司", ["楚雄", "竭诚"]],
    ["元谋建筑安装有限责任公司", "建筑安装有限责任公司", ["元谋"]],
    ["云南楚雄联盛工程监理有限公司", "工程监理有限公司", ["云南", "楚雄", "联盛"]],
    ["楚雄智群工程建设监理有限公司", "工程建设监理有限公司", ["楚雄", "智群"]],
    ["楚雄腾达市政工程有限公司", "市政工程有限公司", ["楚雄", "腾达"]],
    ["云南亚太会计师事务所", "会计师事务所", ["云南", "亚太"]],
    ["楚雄兴达建筑公司", "建筑公司", ["楚雄", "兴达"]],
    ["楚雄兴盛工厂", "工厂", ["楚雄", "兴盛"]],
    ["楚雄星光有限责任公司", "有限责任公司", ["楚雄", "星光"]],
  ];
  for (const [orig, suffix, leaks] of checks) {
    const tok = byOrig(orig);
    assert.ok(tok.endsWith(suffix), `${orig} -> ${tok} should end with ${suffix}`);
    for (const leak of leaks) assert.ok(!tok.includes(leak), `${orig} -> ${tok} leaked ${leak}`);
    const stem = tok.slice(0, -suffix.length);
    for (const bad of ["生物", "精密", "测绘", "科工", "光电", "物联"]) {
      assert.ok(!stem.includes(bad), `${orig} -> ${tok} cross-bled ${bad}`);
    }
  }
});

test("项 4（TS镜像）：空格千分位金额整体识别与准确缩放，不遗留高位数字", async () => {
  const text =
    "由云南楚雄锦华建工集团有限公司以3 832.25万元中标承建；由元谋建筑安装有限责任公司以1 016.03万元中标承建；不换行空格2\u00A0500.00万元；年份相邻2025 832.25万元。";
  const out = await runRedact([{ id: "a", name: "amt.docx", content: text }], makeCfg(4300));
  const redacted = out.results[0].redactedText;
  assert.ok(redacted.includes("以1 647.87万元"), `expected 以1 647.87万元: ${redacted}`);
  assert.ok(redacted.includes("以436.89万元"), `expected 以436.89万元: ${redacted}`);
  assert.ok(redacted.includes("1\u00A0075.00万元"), `expected NBSP scaled amount: ${redacted}`);
  assert.ok(!redacted.includes("以3 357.87") && !redacted.includes("以1 6.89"), `split amount leaked: ${redacted}`);
  assert.ok(redacted.includes("2025 357.87万元"), `year swallowed: ${redacted}`);
  const m1 = out.globalMappings.find((m) => m.orig === "3 832.25");
  const m2 = out.globalMappings.find((m) => m.orig === "1 016.03");
  const m3 = out.globalMappings.find((m) => m.orig === "2\u00A0500.00");
  assert.ok(m1 && m2 && m3, `missing space-grouped mappings: ${JSON.stringify(out.globalMappings)}`);
  assert.equal(m1.token.replace(/[ \u00A0]/g, ""), "1647.87");
  assert.equal(m2.token, "436.89");
  assert.equal(m3.token.replace(/[ \u00A0]/g, ""), "1075.00");
  assert.equal(scaleAmountText("3 832.25万元", 0.43), "1 647.87万元");
});

test("项 5（TS镜像）：企业简写与个体经营部完整脱敏商号，且不误伤泛指短语", async () => {
  const text =
    "家具中标人为楚雄宏城家具公司，合同价44.02万元，窗帘中标人为楚雄市鹿城霓缦之恋家纺经营部，合同价35.24万元。另含昆明顺达五金商行和星辰设计工作室。";
  const out = await runRedact([{ id: "s", name: "sp.docx", content: text }], makeCfg(4300));
  const redacted = out.results[0].redactedText;
  for (const leak of ["楚雄", "宏城", "鹿城", "霓缦之恋", "昆明", "顺达", "星辰"]) {
    assert.ok(!redacted.includes(leak), `leaked ${leak}: ${redacted}`);
  }
  const byOrig = (orig) => out.globalMappings.find((m) => m.orig === orig)?.token;
  assert.ok(byOrig("楚雄宏城家具公司")?.endsWith("家具公司"));
  assert.ok(byOrig("楚雄市鹿城霓缦之恋家纺经营部")?.endsWith("家纺经营部"));
  assert.ok(byOrig("昆明顺达五金商行")?.endsWith("五金商行"));
  assert.ok(byOrig("星辰设计工作室")?.endsWith("设计工作室"));

  const genericText =
    "该公司、本公司、上市公司、母公司、全资子公司、建筑公司、家具公司、国有建筑公司、专业招标代理公司、个体经营部、本地商行、名师工作室、智能工厂均不脱敏。";
  const fp = await runRedact([{ id: "fp", name: "fp.txt", content: genericText }], makeCfg());
  assert.equal(fp.results[0].redactedText, genericText);
});
