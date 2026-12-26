// 专项 E2E 验收：仿真机构后缀全量补齐、住宅/楼宇地址后缀保真、双端 1:1 守卫与无损还原（v0.3.56）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1486);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR ||
    "/Users/wuming/Library/Application Support/orca/chat-scratch/b9330c01f8fc151f710da7b33da1f596/v0.3.56-screenshots"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

// ---------- 0. 静态防漂移守卫：校验 Rust 与 TS 仿真后缀表 1:1 完全一致且覆盖全部 TIER1/基层后缀 ----------
{
  const rsSrc = fs.readFileSync("src-tauri/src/redactor/synthetic.rs", "utf8");
  const tsSrc = fs.readFileSync("src/utils/synthetic.ts", "utf8");
  const poTsSrc = fs.readFileSync("src/utils/publicOrgRules.ts", "utf8");

  const extractRsOrg = (s) =>
    [...s.split("const SYNTHETIC_ORG_SUFFIXES")[1].split("];")[0].matchAll(/\("([^"]+)",\s*OrgSuffixKind::(Public|Corporate)\)/g)].map(
      (m) => `${m[1]}:${m[2].toLowerCase()}`
    );
  const extractTsOrg = (s) =>
    [...s.split("export const SYNTHETIC_ORG_SUFFIXES")[1].split("];")[0].matchAll(/\["([^"]+)",\s*"(public|corporate)"\]/g)].map(
      (m) => `${m[1]}:${m[2]}`
    );
  const extractList = (s, marker) =>
    [...s.split(marker)[1].split("];")[0].matchAll(/"([^"]+)"/g)].map((m) => m[1]);

  const rsOrg = extractRsOrg(rsSrc);
  const tsOrg = extractTsOrg(tsSrc);
  assert.deepEqual(tsOrg, rsOrg, "Rust and TS SYNTHETIC_ORG_SUFFIXES must match 1:1");

  const rsAddr = extractList(rsSrc, "const SYNTHETIC_ADDRESS_SUFFIXES");
  const tsAddr = extractList(tsSrc, "export const SYNTHETIC_ADDRESS_SUFFIXES");
  assert.deepEqual(tsAddr, rsAddr, "Rust and TS SYNTHETIC_ADDRESS_SUFFIXES must match 1:1");

  const rsAddrBases = extractList(rsSrc, "const ADDRESS_COMPOUND_BASE_POOL");
  const tsAddrBases = extractList(tsSrc, "export const ADDRESS_COMPOUND_BASE_POOL");
  assert.deepEqual(tsAddrBases, rsAddrBases, "Rust and TS ADDRESS_COMPOUND_BASE_POOL must match 1:1");

  const tier1 = extractList(poTsSrc, "export const TIER1_DIRECT_ORG_SUFFIXES_RAW");
  const grassroots = ["村民委员会", "居民委员会", "村委会", "居委会", "村党支部", "村党总支", "村卫生室"];
  const orgPairs = tsOrg.map((entry) => entry.split(":"));
  for (const suf of [...tier1, ...grassroots]) {
    const sample = `明湖市${suf}`;
    const hit = orgPairs.find(([candidate]) => {
      if (!sample.endsWith(candidate)) return false;
      const stem = sample.slice(0, -candidate.length);
      return !(Array.from(candidate).length === 1 && Array.from(stem).length < 2);
    });
    assert.ok(
      hit && hit[1] === "public",
      `Frontend public_org suffix "${suf}" must match SYNTHETIC_ORG_SUFFIXES as public, got ${JSON.stringify(hit)}`
    );
  }
  console.log(
    `PASS 00 Rust/TS 1:1 parity & anti-drift guard (${tsOrg.length} org suffixes, ${tsAddr.length} address suffixes, ${tier1.length + grassroots.length} public_org suffixes covered)`
  );
}

const PUBLIC_BASES = [
  "青桐", "白桦", "翠柏", "霜枫", "紫藤", "玉兰", "海棠", "银杉",
  "雪松", "金桂", "幽兰", "碧禾", "碧荷", "晴川", "暖阳", "星澜",
  "云杉", "竹影", "汀兰", "苇岸", "松涛", "柳岸", "桂香", "秋水",
];
const ADDR_BASES = [
  "景澜", "栖云", "望岳", "听风", "润泽", "瑞景",
  "御澜", "怡景", "书香", "翰林", "澜湾", "溪谷",
  "翠微", "梧桐", "芳华", "春晖", "映月", "临溪",
  "清韵", "逸景", "鸿禧", "熙和", "风华", "澄景",
];
const INDUSTRY_BAD_WORDS = ["物联", "资管", "软件", "环保", "新材", "数智"];

function buildSampleDict() {
  return [
    "松林村党支部 => 企",
    "松林村党总支 => 企",
    "松林村卫生室 => 企",
    "晨曦镇综合行政执法队 => 企",
    "明湖市统一战线工作部 => 企",
    "明湖市统战部 => 企",
    "明湖市社会工作部 => 企",
    "明湖市政研室 => 企",
    "明湖市社科联 => 企",
    "明湖市文联 => 企",
    "远景合伙企业 => 企",
    "晨曦乡林业站 => 企",
    "晨曦镇市场监管所 => 企",
    "晨曦镇自然资源所 => 企",
    "晨曦镇供电所 => 企",
    "明湖市急救中心 => 企",
    "明湖市中心血站 => 企",
    "明湖市精神卫生中心 => 企",
    "明湖市职业病防治院 => 企",
    "明湖民族医院 => 企",
    "仁爱诊所 => 企",
    "康华口腔诊所 => 企",
  ].join("\n");
}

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

try {
  const context = await browser.newContext({
    viewport: { width: 1283, height: 809 },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  const now = new Date().toISOString();
  await page.addInitScript(
    ([sKey, pKey, dictRaw, ts]) => {
      localStorage.setItem(
        sKey,
        JSON.stringify({
          version: 1,
          acceptedDisclaimerVersion: 1,
          showDisclaimerOnStartup: false,
          onboardingCompleted: true,
        })
      );
      localStorage.setItem(
        pKey,
        JSON.stringify({
          default: {
            version: 1,
            id: "default",
            name: "通用",
            dictRaw,
            whitelist: [],
            updatedAt: ts,
          },
        })
      );
    },
    [SETTINGS_KEY, PROFILES_KEY, buildSampleDict(), now]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "+ 空白" }).click();
  const sourceTextarea = page.getByTestId("redact-source-textarea");
  await sourceTextarea.waitFor({ state: "visible" });

  const regionPool = await page.evaluate(async () => (await import("/src/utils/synthetic.ts")).REGION_BASE_POOL);
  const regionOf = new Map();
  /** v0.3.59 起，机构名里的地名换成同级别的虚构地名，同一地名前后一致；没有地名的机构用公共词池。 */
  const assertPublicBase = (orig, got, base) => {
    const level = /^.{1,3}?([州县市镇乡])/.exec(orig);
    if (!level) {
      assert.ok(PUBLIC_BASES.includes(base) || base.startsWith("示例机构"), `${orig} -> ${got} expected public base, got "${base}"`);
      return;
    }
    const fake = regionPool.map((r) => r + level[1]).find((r) => base.startsWith(r));
    assert.ok(fake, `${orig} -> ${got} expected a fictional ${level[1]}-level region, got "${base}"`);
    assert.equal(regionOf.get(level[0]) ?? fake, fake, `${level[0]} should map to one region`);
    regionOf.set(level[0], fake);
    const rest = base.slice(fake.length);
    assert.ok(rest === "" || PUBLIC_BASES.includes(rest), `${orig} -> ${got} unexpected "${rest}"`);
  };

  // 切换到拟真假数据（可逆）模式
  await page.getByTestId("mode-btn-synthetic").click();
  await page.waitForTimeout(200);

  // ---------- 1. 基层党政/站所/医疗机构 + 已确认中文诊所 + Xx诊所不误报 ----------
  const orgCases = [
    ["松林村党支部", "村党支部", "public"],
    ["松林村党总支", "村党总支", "public"],
    ["松林村卫生室", "村卫生室", "public"],
    ["晨曦镇综合行政执法队", "综合行政执法队", "public"],
    ["明湖市统一战线工作部", "统一战线工作部", "public"],
    ["明湖市统战部", "统战部", "public"],
    ["明湖市社会工作部", "社会工作部", "public"],
    ["明湖市政研室", "政研室", "public"],
    ["晨曦乡林业站", "林业站", "public"],
    ["晨曦镇市场监管所", "市场监管所", "public"],
    ["晨曦镇自然资源所", "自然资源所", "public"],
    ["晨曦镇供电所", "供电所", "public"],
    ["明湖市急救中心", "急救中心", "public"],
    ["明湖市中心血站", "中心血站", "public"],
    ["明湖市精神卫生中心", "精神卫生中心", "public"],
    ["明湖市职业病防治院", "职业病防治院", "public"],
    ["明湖民族医院", "民族医院", "public"],
    ["远景合伙企业", "合伙企业", "corporate"],
    ["仁爱诊所", "诊所", "public"],
    ["康华口腔诊所", "口腔诊所", "public"],
  ];
  await sourceTextarea.fill([...orgCases.map(([o]) => o), "Xx诊所"].join("\n"));
  await page.waitForTimeout(400);

  const preview1 = await page.locator(".preview-surface").innerText();
  const lines1 = preview1.split("\n").map((l) => l.trim()).filter(Boolean);
  assert.equal(lines1.length, orgCases.length + 1, `line count mismatch: ${JSON.stringify(lines1)}`);

  for (let i = 0; i < orgCases.length; i++) {
    const [orig, expectedSuf, kind] = orgCases[i];
    const got = lines1[i];
    assert.ok(got.endsWith(expectedSuf), `${orig} -> ${got}, expected suffix ${expectedSuf}`);
    assert.ok(!got.includes(orig), `${orig} leaked into ${got}`);
    const base = got.slice(0, -expectedSuf.length);
    if (kind === "public") {
      assertPublicBase(orig, got, base);
      for (const bad of INDUSTRY_BAD_WORDS) {
        assert.ok(!got.includes(bad), `${orig} leaked corporate stem ${bad}: ${got}`);
      }
    }
  }
  assert.equal(lines1[orgCases.length], "Xx诊所", "placeholder Xx诊所 must stay untouched");
  await page.screenshot({ path: path.join(OUT_DIR, "01-synthetic-grassroots-party-station-medical.png") });
  console.log("PASS 01 grassroots party/station/medical orgs + confirmed clinics + Xx诊所");

  // ---------- 2. 住宅/楼宇地址仿真后缀保真 + 复合完整地址 + 普通门牌 ----------
  const addrDoc = [
    "1. 龙和小区",
    "2. 翠湖花园",
    "3. 星光大厦",
    "4. 悦湾公寓",
    "5. 万象广场",
    "6. 锦绣佳苑",
    "7. 清澜省明湖市青松区团山路198号龙和小区",
    "8. 文三路388号",
    "9. 翠湖花园3栋2单元501室",
  ].join("\n");
  await sourceTextarea.fill(addrDoc);
  await page.waitForTimeout(400);

  const preview2 = await page.locator(".preview-surface").innerText();
  const lines2 = preview2.split("\n").map((l) => l.trim()).filter(Boolean);
  const checkStandalone = (line, num, suf, forbidden) => {
    const val = line.replace(new RegExp(`^${num}\\.\\s*`), "").trim();
    assert.ok(val.endsWith(suf), `#${num}: "${val}" must end with ${suf}`);
    assert.ok(!val.includes(forbidden), `#${num}: "${val}" leaked ${forbidden}`);
    const base = val.slice(0, -suf.length);
    assert.ok(ADDR_BASES.includes(base), `#${num}: base "${base}" not in ADDRESS_COMPOUND_BASE_POOL`);
  };
  checkStandalone(lines2[0], 1, "小区", "龙和");
  checkStandalone(lines2[1], 2, "花园", "翠湖");
  checkStandalone(lines2[2], 3, "大厦", "星光");
  checkStandalone(lines2[3], 4, "公寓", "悦湾");
  checkStandalone(lines2[4], 5, "广场", "万象");
  checkStandalone(lines2[5], 6, "佳苑", "锦绣");

  const compVal = lines2[6].replace(/^7\.\s*/, "").trim();
  assert.ok(compVal.endsWith("小区"), `composite address must keep 小区: ${compVal}`);
  assert.ok(/(?:路|街|大道|巷|弄|胡同)\d+号/.test(compVal), `composite must keep road structure: ${compVal}`);
  assert.ok(!compVal.includes("团山") && !compVal.includes("龙和"), `composite leaked source: ${compVal}`);

  const plainRoad = lines2[7].replace(/^8\.\s*/, "").trim();
  assert.ok(/(?:路|街|大道)\d+号$/.test(plainRoad), `plain road must keep road+number semantics: ${plainRoad}`);
  assert.ok(!plainRoad.includes("文三") && !plainRoad.includes("388"), `plain road leaked: ${plainRoad}`);

  const unitAddr = lines2[8].replace(/^9\.\s*/, "").trim();
  assert.ok(!unitAddr.includes("501") && !unitAddr.includes("翠湖"), `unit address leaked: ${unitAddr}`);

  await page.screenshot({ path: path.join(OUT_DIR, "02-synthetic-address-fidelity.png") });
  console.log("PASS 02 residential/building & composite address synthetic fidelity");

  // ---------- 3. 标准占位符（保留后缀）与打码模式兼容验证 ----------
  await page.getByTestId("mode-btn-placeholder").click();
  await page.waitForTimeout(200);
  const keepSuffixBtn = page.getByTestId("keep-suffix-toggle");
  if ((await keepSuffixBtn.count()) > 0 && !(await keepSuffixBtn.isChecked())) {
    await keepSuffixBtn.click();
    await page.waitForTimeout(200);
  }
  const phPreview = await page.locator(".preview-surface").innerText();
  assert.ok(phPreview.includes("〕小区"), `placeholder keep-suffix missing 〕小区:\n${phPreview}`);
  assert.ok(phPreview.includes("〕大厦"), `placeholder keep-suffix missing 〕大厦:\n${phPreview}`);
  await page.screenshot({ path: path.join(OUT_DIR, "03-placeholder-keep-suffix-compat.png") });

  await page.getByTestId("mode-btn-mask").click();
  await page.waitForTimeout(250);
  const maskPreview = await page.locator(".preview-surface").innerText();
  assert.ok(maskPreview.includes("****小区"), `mask mode missing ****小区:\n${maskPreview}`);
  assert.ok(maskPreview.includes("****大厦"), `mask mode missing ****大厦:\n${maskPreview}`);
  console.log("PASS 03 placeholder keep-suffix and mask mode compatibility");

  // ---------- 4. 混合文档仿真脱敏 + 批量还原页 100% 零残留无损还原 ----------
  await page.getByTestId("mode-btn-synthetic").click();
  await page.waitForTimeout(200);
  const roundtripDoc = [
    "松林村党支部、晨曦镇综合行政执法队、明湖市统战部、晨曦镇市场监管所与晨曦乡林业站联合巡查。",
    "医疗保障单位包括明湖市急救中心、明湖市中心血站、明湖市职业病防治院、明湖民族医院及仁爱诊所。",
    "重点巡查龙和小区、翠湖花园、星光大厦、文三路388号以及清澜省明湖市青松区团山路198号龙和小区。",
  ].join("\n");
  await sourceTextarea.fill(roundtripDoc);
  await page.waitForTimeout(400);
  const redacted4 = await page.locator(".preview-surface").innerText();
  assert.ok(redacted4.includes("村党支部"), `redacted4 lost 村党支部: ${redacted4}`);
  assert.ok(redacted4.includes("市场监管所"), `redacted4 lost 市场监管所: ${redacted4}`);
  assert.ok(redacted4.includes("小区") && redacted4.includes("大厦"), `redacted4 lost 小区/大厦: ${redacted4}`);
  assert.ok(!redacted4.includes("松林村") && !redacted4.includes("龙和"), `redacted4 leaked source: ${redacted4}`);

  await page.getByRole("button", { name: /批量还原/ }).click();
  await page.waitForTimeout(250);
  const restoreAddBtn = page.getByTestId("restore-add-blank-btn");
  if ((await restoreAddBtn.count()) > 0) await restoreAddBtn.click();
  const aiArea = page.getByTestId("restore-ai-textarea");
  await aiArea.waitFor({ state: "visible" });
  await aiArea.fill(redacted4);
  await page.waitForTimeout(350);

  await page.getByTestId("restore-synthetic-badge").waitFor({ state: "visible" });
  const restored = await page.locator(".restore-surface, .preview-surface").last().innerText();
  for (const mustRestore of [
    "松林村党支部",
    "晨曦镇综合行政执法队",
    "明湖市统战部",
    "晨曦镇市场监管所",
    "晨曦乡林业站",
    "明湖市急救中心",
    "明湖市中心血站",
    "明湖市职业病防治院",
    "明湖民族医院",
    "仁爱诊所",
    "龙和小区",
    "翠湖花园",
    "星光大厦",
    "文三路388号",
    "清澜省明湖市青松区团山路198号龙和小区",
  ]) {
    assert.ok(restored.includes(mustRestore), `restore missed "${mustRestore}":\n${restored}`);
  }
  await page.screenshot({ path: path.join(OUT_DIR, "04-synthetic-lossless-restore.png") });
  console.log("PASS 04 100% lossless zero-residual restore");

  assert.deepEqual(errors, [], `console/page errors detected: ${errors.join("; ")}`);
  console.log("ALL V0.3.56 SYNTHETIC SUFFIX & ADDRESS FIDELITY E2E CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
