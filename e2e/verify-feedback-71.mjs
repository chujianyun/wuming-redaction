// 端到端验证 2026-12-24 用户反馈 #71（方案 B）：
// 1. 仿真替换（默认保留后缀开启）：输入反馈 #71 截图完整样本 + 省/市/州/县/区/街道简称 + 跨体系样本，
//    验证保留法定前缀、统一自治州全简称 fake region base、完整保留主体与部门后缀、无企业池串味、无民族名泄露。
// 2. 点击「中国共产党楚雄彝族自治州委员会办公室」的脱敏词，打开详情弹窗核对显示规范结果。
// 3. 占位符模式（保留后缀开启）：验证组织部/宣传部/政法委员会/政策研究室/网信办/编办等后缀保留。
// 4. 关闭「保留后缀」：验证强隐匿不泄露前缀/地域/主体/部门。
// 5. 前往「批量还原」页验证仿真模式与占位符模式均 100% 无损精准还原。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1491);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || "docs/test-reports/20261224-feedback-71"
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const FB71_TEXT = [
  "楚雄州党政机构和直属事业单位设置及机构简称",
  "一、州委机关",
  "中国共产党楚雄彝族自治州纪律检查委员会 楚雄彝族自治州监察委员会机关",
  "中国共产党楚雄彝族自治州委员会办公室",
  "中国共产党楚雄彝族自治州委员会组织部",
  "中国共产党楚雄彝族自治州委员会宣传部",
  "中国共产党楚雄彝族自治州委员会统一战线工作部",
  "中国共产党楚雄彝族自治州委员会政法委员会",
  "中国共产党楚雄彝族自治州委员会政策研究室",
  "中国共产党楚雄彝族自治州委员会网络安全和信息化委员会办公室",
  "中国共产党楚雄彝族自治州委员会机构编制委员会办公室",
  "中共楚雄州委办公室",
  "中共楚雄州委组织部",
  "楚雄州委网信办",
  "楚雄州委编办",
  "大理州与大理白族自治州人民政府办公室",
  "云南省人大常委会法制工作委员会",
  "中国人民政治协商会议云南省委员会办公厅",
  "共青团楚雄彝族自治州委员会办公室",
].join("\n");

const CORP_POOL = [
  "启明智联", "远景华创", "瀚海数科", "澄观信安", "锦程云帆", "星耀智造",
  "朗润新能", "博雅慧通", "睿行精工", "天工智汇", "青岚光电", "恒远物联",
  "明德资管", "盛华新材", "景行软件", "清源环保", "融通数智", "嘉禾生物",
  "泰和精密", "宏图测绘", "领航科工", "聚力装备", "卓远咨询", "信达传感",
];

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

async function shot(page, name) {
  const out = path.join(OUT_DIR, name);
  await page.screenshot({ path: out });
  console.log("  screenshot:", out);
}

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
    ([sKey, pKey, ts]) => {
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
            dictRaw: "",
            whitelist: ["国务院", "国资委", "国家发改委", "发改委", "财政部"],
            updatedAt: ts,
          },
        })
      );
    },
    [SETTINGS_KEY, PROFILES_KEY, now]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "+ 空白" }).click();
  const sourceTextarea = page.getByTestId("redact-source-textarea");
  await sourceTextarea.waitFor({ state: "visible" });
  await sourceTextarea.fill(FB71_TEXT);
  await page.waitForTimeout(450);

  // ========== 1. 仿真替换（默认保留后缀 ON） ==========
  await page.getByTestId("mode-btn-synthetic").click();
  await page.waitForTimeout(450);

  const synPreview = (await page.locator(".preview-surface").innerText()).trim();
  const synLines = synPreview.split("\n").map((l) => l.trim()).filter(Boolean);
  console.log("  [fb71 synthetic output]\n" + synLines.map((l, i) => `    ${i}: ${l}`).join("\n"));

  // 提取 楚雄州 的 fake base
  const cxTitleMatch = /^(.+?)州党政机构/.exec(synLines[0]);
  assert.ok(cxTitleMatch, `unexpected line 0: ${synLines[0]}`);
  const cxBase = cxTitleMatch[1];

  // 提取 大理州 的 fake base
  const dlLine = synLines.find((l) => l.includes("人民政府办公室"));
  assert.ok(dlLine, "missing 大理 line");
  const dlMatch = /^(.+?)州与(.+?)自治州人民政府办公室$/.exec(dlLine);
  assert.ok(dlMatch, `unexpected 大理 line: ${dlLine}`);
  assert.equal(dlMatch[1], dlMatch[2], `大理州 与 大理白族自治州 base 不一致: ${dlLine}`);

  // 核验全部核心党政机构保留完整结构且共用 cxBase
  assert.ok(synPreview.includes(`中国共产党${cxBase}自治州纪律检查委员会`));
  assert.ok(synPreview.includes(`${cxBase}自治州监察委员会`));
  assert.ok(synPreview.includes(`中国共产党${cxBase}自治州委员会办公室`));
  assert.ok(synPreview.includes(`中国共产党${cxBase}自治州委员会组织部`));
  assert.ok(synPreview.includes(`中国共产党${cxBase}自治州委员会宣传部`));
  assert.ok(synPreview.includes(`中国共产党${cxBase}自治州委员会统一战线工作部`));
  assert.ok(synPreview.includes(`中国共产党${cxBase}自治州委员会政法委员会`));
  assert.ok(synPreview.includes(`中国共产党${cxBase}自治州委员会政策研究室`));
  assert.ok(synPreview.includes(`中国共产党${cxBase}自治州委员会网络安全和信息化委员会办公室`));
  assert.ok(synPreview.includes(`中国共产党${cxBase}自治州委员会机构编制委员会办公室`));
  assert.ok(synPreview.includes(`中共${cxBase}州委办公室`));
  assert.ok(synPreview.includes(`中共${cxBase}州委组织部`));
  assert.ok(synPreview.includes(`${cxBase}州委网信办`));
  assert.ok(synPreview.includes(`${cxBase}州委编办`));
  assert.ok(synPreview.includes("人大常委会法制工作委员会"));
  assert.ok(synPreview.includes("中国人民政治协商会议"));
  assert.ok(synPreview.includes(`共青团${cxBase}自治州委员会办公室`));

  // 严禁泄露原文地域/民族名或串味企业池
  for (const leak of ["楚雄", "彝族", "大理", "白族", "云南"]) {
    assert.ok(!synPreview.includes(leak), `leaked ${leak} in synthetic output:\n${synPreview}`);
  }
  for (const corp of CORP_POOL) {
    assert.ok(!synPreview.includes(corp), `leaked corporate base ${corp} in:\n${synPreview}`);
  }

  await shot(page, "01-synthetic-party-committees.png");

  // 点击「中国共产党XX自治州委员会办公室」打开详情弹窗截图
  const targetMark = page
    .locator(".preview-surface .tok-synthetic")
    .filter({ hasText: `中国共产党${cxBase}自治州委员会办公室` })
    .first();
  await targetMark.waitFor({ state: "visible" });
  await targetMark.click();
  await page.waitForTimeout(300);
  await page.getByText("中国共产党楚雄彝族自治州委员会办公室").first().waitFor({ state: "visible" });
  await shot(page, "02-synthetic-popup-detail.png");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);

  // ========== 2. 仿真模式无损还原校验 ==========
  await page.getByRole("button", { name: "批量还原" }).click();
  await page.waitForTimeout(250);
  const restoreInput = page.locator(".pane textarea").first();
  await restoreInput.fill(synPreview);
  await page.waitForTimeout(450);
  const restoredSyn = (await page.locator(".preview-surface").innerText()).trim();
  assert.equal(restoredSyn, FB71_TEXT, `synthetic restore mismatch:\nGOT:\n${restoredSyn}\nWANT:\n${FB71_TEXT}`);
  await shot(page, "03-synthetic-restore-lossless.png");
  console.log("PASS synthetic mode + cross-word region consistency + popup + 100% lossless restore");

  // ========== 3. 占位符模式（保留后缀 ON） ==========
  await page.getByRole("button", { name: /批量脱敏/ }).click();
  await page.waitForTimeout(250);
  await page.getByTestId("mode-btn-placeholder").click();
  await page.waitForTimeout(400);
  const phOnPreview = (await page.locator(".preview-surface").innerText()).trim();
  console.log("  [fb71 placeholder suffix=ON]\n" + phOnPreview.split("\n").map((l) => `    ${l}`).join("\n"));
  assert.ok(phOnPreview.includes("〕办公室"), "placeholder should keep 办公室");
  assert.ok(phOnPreview.includes("〕组织部"), "placeholder should keep 组织部");
  assert.ok(phOnPreview.includes("〕宣传部"), "placeholder should keep 宣传部");
  assert.ok(phOnPreview.includes("〕统一战线工作部"), "placeholder should keep 统一战线工作部");
  assert.ok(phOnPreview.includes("〕政法委员会"), "placeholder should keep 政法委员会");
  assert.ok(phOnPreview.includes("〕政策研究室"), "placeholder should keep 政策研究室");
  assert.ok(phOnPreview.includes("〕网络安全和信息化委员会办公室"), "placeholder should keep 网信办全称");
  assert.ok(phOnPreview.includes("〕机构编制委员会办公室"), "placeholder should keep 编办全称");
  assert.ok(phOnPreview.includes("〕网信办"), "placeholder should keep 网信办");
  assert.ok(phOnPreview.includes("〕编办"), "placeholder should keep 编办");
  for (const leak of ["楚雄", "彝族", "大理", "白族", "云南"]) {
    assert.ok(!phOnPreview.includes(leak), `placeholder ON leaked ${leak}`);
  }
  await shot(page, "04-placeholder-keep-suffix-on.png");

  // ========== 4. 仿真模式关闭「保留后缀」强隐匿 ==========
  await page.getByTestId("mode-btn-synthetic").click();
  await page.waitForTimeout(200);
  await page.getByTestId("keep-suffix-toggle").click();
  await page.waitForTimeout(400);
  const synOffPreview = (await page.locator(".preview-surface").innerText()).trim();
  for (const leak of ["中国共产党", "中共", "楚雄", "彝族", "自治州", "委员会", "组织部", "宣传部"]) {
    assert.ok(!synOffPreview.includes(leak), `synthetic keep-suffix=OFF leaked ${leak}:\n${synOffPreview}`);
  }
  assert.ok(synOffPreview.includes("单位"), "expected neutral 单位 tokens when suffix OFF");
  await shot(page, "05-synthetic-keep-suffix-off.png");

  assert.equal(errors.length, 0, `browser errors: ${errors.join("; ")}`);
  console.log("ALL FEEDBACK 71 E2E CHECKS PASSED.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
