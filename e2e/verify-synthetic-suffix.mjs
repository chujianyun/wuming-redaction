// 端到端验证方案 B：仿真脱敏模式语义保真与分池去串味（v0.3.54）
// 1. 医疗与基层机构（来自用户反馈截图）：后缀 100% 与原文语义一致，无「公司」兜底与商业行业词串味
// 2. 企业长后缀最长优先、行政区划按原级别对齐后缀、带称谓人名保留职务
// 3. 文档还原页验证所有仿真语义替换词 100% 无损还原
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1478);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261223-synthetic-semantic-suffix"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const PUBLIC_BASES = [
  "青桐", "白桦", "翠柏", "霜枫", "紫藤", "玉兰", "海棠", "银杉",
  "雪松", "金桂", "幽兰", "碧禾", "碧荷", "晴川", "暖阳", "星澜",
  "云杉", "竹影", "汀兰", "苇岸", "松涛", "柳岸", "桂香", "秋水",
];
const INDUSTRY_BAD_WORDS = ["物联", "资管", "软件", "环保", "新材", "数智"];

function buildSampleDict() {
  return [
    "楚雄州人民医院 => 企",
    "楚雄州第二人民医院 => 企",
    "楚雄州中医医院 => 企",
    "楚雄州妇幼保健院 => 企",
    "大姚县人民医院 => 企",
    "楚雄州精神病医院 => 企",
    "永定镇人民政府办公室 => 企",
    "维的乡财政所 => 企",
    "永定镇卫生院 => 企",
    "大把关村委会 => 企",
    "星河信息科技有限公司 => 企",
    "华东能源集团有限公司 | 华东能源 => 企",
    "陈局长 => 人",
    "王志强院长 => 人",
    "李明华 => 人",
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

  // ---------- 1. 医疗与基层机构（用户截图实测样例） ----------
  const medicalCases = [
    ["楚雄州人民医院", "人民医院"],
    ["楚雄州第二人民医院", "人民医院"],
    ["楚雄州中医医院", "中医医院"],
    ["楚雄州妇幼保健院", "妇幼保健院"],
    ["大姚县人民医院", "人民医院"],
    ["楚雄州精神病医院", "精神病医院"],
    ["永定镇人民政府办公室", "人民政府办公室"],
    ["维的乡财政所", "财政所"],
    ["永定镇卫生院", "卫生院"],
    ["大把关村委会", "村委会"],
  ];
  await sourceTextarea.fill(medicalCases.map(([o]) => o).join("\n"));
  await page.waitForTimeout(400);

  const preview1 = await page.locator(".preview-surface").innerText();
  const lines1 = preview1.split("\n").map((l) => l.trim()).filter(Boolean);
  assert.equal(lines1.length, medicalCases.length, `line count mismatch: ${JSON.stringify(lines1)}`);

  for (let i = 0; i < medicalCases.length; i++) {
    const [orig, expectedSuf] = medicalCases[i];
    const got = lines1[i];
    assert.ok(got.endsWith(expectedSuf), `${orig} -> ${got}, expected suffix ${expectedSuf}`);
    assert.ok(!got.endsWith("公司"), `${orig} must not become 公司: ${got}`);
    assert.ok(!got.includes("楚雄"), `${orig} leaked region: ${got}`);
    assert.ok(!got.includes("第二"), `${orig} leaked ordinal: ${got}`);
    for (const bad of INDUSTRY_BAD_WORDS) {
      assert.ok(!got.includes(bad), `${orig} leaked industry stem ${bad}: ${got}`);
    }
    const base = got.slice(0, -expectedSuf.length);
    assertPublicBase(orig, got, base);
  }
  await page.screenshot({ path: path.join(OUT_DIR, "01-synthetic-medical-grassroots.png") });
  console.log("PASS 01 medical & grassroots synthetic suffixes + neutral public pool");

  // ---------- 2. 企业长后缀、行政区划级别对齐、人名称谓保留 ----------
  const sample2 = [
    "星河信息科技有限公司",
    "华东能源集团有限公司（简称华东能源）",
    "云南省",
    "楚雄彝族自治州",
    "大姚县",
    "永定镇",
    "彝海街道小河口社区",
    "陈局长",
    "王志强院长",
    "李明华",
  ].join("\n");
  await sourceTextarea.fill(sample2);
  await page.waitForTimeout(400);

  const preview2 = await page.locator(".preview-surface").innerText();
  const lines2 = preview2.split("\n").map((l) => l.trim()).filter(Boolean);
  assert.ok(lines2[0].endsWith("信息科技有限公司"), `expected 信息科技有限公司, got: ${lines2[0]}`);
  assert.ok(lines2[1].includes("集团有限公司"), `expected 集团有限公司, got: ${lines2[1]}`);
  assert.ok(!lines2[1].includes("华东"), `org leaked orig name: ${lines2[1]}`);
  assert.ok(lines2[2].endsWith("省"), `云南省 must end with 省, got: ${lines2[2]}`);
  assert.ok(lines2[3].endsWith("自治州"), `楚雄彝族自治州 must end with 自治州, got: ${lines2[3]}`);
  assert.ok(lines2[4].endsWith("县"), `大姚县 must end with 县, got: ${lines2[4]}`);
  assert.ok(lines2[5].endsWith("镇"), `永定镇 must end with 镇, got: ${lines2[5]}`);
  assert.ok(lines2[6].endsWith("社区"), `彝海街道小河口社区 must end with 社区, got: ${lines2[6]}`);
  assert.ok(lines2[7].endsWith("局长"), `陈局长 must end with 局长, got: ${lines2[7]}`);
  assert.ok(lines2[8].endsWith("院长"), `王志强院长 must end with 院长, got: ${lines2[8]}`);
  assert.ok(!lines2[9].includes("李明华"), `李明华 must be replaced, got: ${lines2[9]}`);
  await page.screenshot({ path: path.join(OUT_DIR, "02-synthetic-corp-region-person.png") });
  console.log("PASS 02 corporate longest-first, region admin levels & person titles");

  // ---------- 3. 混合文档 + 文档还原页无损还原 ----------
  const sample3 = [
    "2026年12月1日至2026年12月5日，云南省楚雄彝族自治州大姚县召开会议。",
    "楚雄州人民医院、楚雄州中医医院、楚雄州妇幼保健院、楚雄州精神病医院参会。",
    "永定镇人民政府办公室、维的乡财政所、永定镇卫生院、大把关村委会协同配合。",
    "陈局长和王志强院长听取了星河信息科技有限公司的汇报。",
  ].join("\n");
  await sourceTextarea.fill(sample3);
  await page.waitForTimeout(400);
  const redacted3 = await page.locator(".preview-surface").innerText();
  assert.ok(redacted3.includes("妇幼保健院"), `redacted text lost 妇幼保健院: ${redacted3}`);
  assert.ok(redacted3.includes("人民政府办公室"), `redacted text lost 人民政府办公室: ${redacted3}`);
  assert.ok(!redacted3.includes("楚雄州"), `redacted text leaked 楚雄州: ${redacted3}`);
  assert.ok(!redacted3.includes("陈局长"), `redacted text leaked 陈局长: ${redacted3}`);

  await page.getByRole("button", { name: /文档还原/ }).click();
  await page.waitForTimeout(250);
  const restoreAddBtn = page.getByTestId("restore-add-blank-btn");
  if ((await restoreAddBtn.count()) > 0) await restoreAddBtn.click();
  const aiArea = page.getByTestId("restore-ai-textarea");
  await aiArea.waitFor({ state: "visible" });
  await aiArea.fill(redacted3);
  await page.waitForTimeout(350);

  await page.getByTestId("restore-synthetic-badge").waitFor({ state: "visible" });
  const restored = await page.locator(".restore-surface, .preview-surface").last().innerText();
  for (const mustRestore of [
    "云南省",
    "楚雄彝族自治州",
    "大姚县",
    "楚雄州人民医院",
    "楚雄州中医医院",
    "楚雄州妇幼保健院",
    "楚雄州精神病医院",
    "永定镇人民政府办公室",
    "维的乡财政所",
    "永定镇卫生院",
    "大把关村委会",
    "陈局长",
    "王志强院长",
    "星河信息科技有限公司",
  ]) {
    assert.ok(restored.includes(mustRestore), `restore missed "${mustRestore}":\n${restored}`);
  }
  await page.screenshot({ path: path.join(OUT_DIR, "03-synthetic-restore-lossless.png") });
  console.log("PASS 03 lossless restore of semantic synthetic tokens");

  assert.deepEqual(errors, [], `console/page errors detected: ${errors.join("; ")}`);
  console.log("ALL SYNTHETIC SEMANTIC SUFFIX E2E CHECKS PASSED!");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
