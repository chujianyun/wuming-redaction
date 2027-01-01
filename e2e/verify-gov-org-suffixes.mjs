// 端到端验证：政府工作部门 / 挂牌机构 / 直属事业单位后缀补全、半词截断修复、强主体办公室构词、括号合署识别与防误报护栏
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1468);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261221-gov-org-suffixes")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const PROFILES_KEY = "wuming_redaction_profiles_v1";
fs.mkdirSync(OUT_DIR, { recursive: true });

const ALL_66_POSITIVE_CASES = [
  // 三、州委机关挂牌机构
  "楚雄彝族自治州档案局",
  "楚雄彝族自治州公务员局",
  "楚雄彝族自治州人民政府新闻办公室",
  "楚雄彝族自治州新闻出版（版权）局",
  "楚雄彝族自治州人民政府侨务办公室",
  "楚雄彝族自治州互联网信息办公室",
  "楚雄彝族自治州国家保密局",
  "楚雄彝族自治州国家密码管理局",
  // 四、州政府工作部门
  "楚雄彝族自治州人民政府办公室",
  "楚雄彝族自治州发展和改革委员会",
  "楚雄彝族自治州工业和信息化局",
  "楚雄彝族自治州教育体育局",
  "楚雄彝族自治州科学技术局",
  "楚雄彝族自治州民族宗教事务委员会",
  "楚雄彝族自治州公安局",
  "楚雄彝族自治州民政局",
  "楚雄彝族自治州司法局",
  "楚雄彝族自治州财政局",
  "楚雄彝族自治州人力资源和社会保障局",
  "楚雄彝族自治州自然资源和规划局",
  "楚雄彝族自治州生态环境局",
  "楚雄彝族自治州住房和城乡建设局",
  "楚雄彝族自治州交通运输局",
  "楚雄彝族自治州农业农村局",
  "楚雄彝族自治州水务局",
  "楚雄彝族自治州商务局",
  "楚雄彝族自治州文化和旅游局",
  "楚雄彝族自治州卫生健康委员会",
  "楚雄彝族自治州退役军人事务局",
  "楚雄彝族自治州应急管理局",
  "楚雄彝族自治州审计局",
  "楚雄彝族自治州人民政府外事办公室",
  "楚雄彝族自治州人民政府研究室",
  "楚雄彝族自治州市场监督管理局",
  "楚雄彝族自治州广播电视局",
  "楚雄彝族自治州林业和草原局",
  "楚雄彝族自治州统计局",
  "楚雄彝族自治州人民政府扶贫开发办公室",
  "楚雄彝族自治州机关事务管理局",
  "楚雄彝族自治州信访局",
  "楚雄彝族自治州医疗保障局",
  "楚雄彝族自治州政务服务管理局",
  // 五、州政府工作部门挂牌机构
  "楚雄彝族自治州粮食和物资储备局",
  "楚雄彝族自治州能源局",
  "楚雄彝族自治州无线电管理办公室",
  "楚雄彝族自治州中小企业局",
  "楚雄彝族自治州外国专家局",
  "楚雄彝族自治州人民政府国有资产监督管理委员会",
  "楚雄彝族自治州人民政府金融办公室",
  "楚雄彝族自治州人民防空办公室",
  "楚雄彝族自治州地方民航发展局",
  "楚雄彝族自治州地方铁路发展局",
  "楚雄彝族自治州畜牧兽医局",
  "楚雄彝族自治州文物局",
  "楚雄彝族自治州中（彝）医药管理局",
  "楚雄彝族自治州防治艾滋病局",
  "楚雄彝族自治州人民政府食品安全委员会办公室",
  "楚雄彝族自治州知识产权局",
  "楚雄彝族自治州公共资源交易管理局",
  // 六、州委直属事业单位（接待处仅限强主体后）
  "楚雄彝族自治州行政管理干部学校",
  // 七、州政府直属事业单位
  "楚雄彝族自治州广播电视台",
  "楚雄彝族自治州投资促进局",
  "楚雄彝族自治州搬迁安置办公室",
  "楚雄彝族自治州地方志办公室",
  "楚雄彝族自治州地震局",
  "楚雄彝族自治州住房公积金管理中心",
];

const EXTRA_POSITIVE_CASES = [
  "昆明市网信办公室",
  "永仁县人防办公室",
  "楚雄彝族自治州新闻出版(版权)局",
  "拉萨市中（藏）医药管理局",
  "楚雄彝族自治州人民政府接待处",
  "中共楚雄州委接待处",
  "云南省人民政府法制办公室",
  "永仁县委外事办公室",
];

const NEGATIVE_GUARD_CASES = [
  "楚雄彝族自治州接待处",
  "北京办公室",
  "上海销售办公室",
  "北京接待处",
  "上海购物中心",
  "昆明研发中心",
  "云南省多处",
  "云南省深处",
  "云南省布局",
  "昆明新格局",
  "云南省委托第三方办公室",
  "永仁县委派工作组办公室",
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

async function openApp() {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    colorScheme: "light",
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
  });
  await page.addInitScript(
    ({ settingsKey, profilesKey }) => {
      if (!localStorage.getItem(settingsKey)) {
        localStorage.setItem(
          settingsKey,
          JSON.stringify({
            version: 1,
            acceptedDisclaimerVersion: 1,
            onboardingCompleted: true,
            // v0.3.58 起默认保留类型后缀（〔企01〕宣传部）；这里核对整词识别范围，关掉后每个词应只剩一个标记。
            rules: { keepEntitySuffix: false },
          })
        );
      }
      if (!localStorage.getItem(profilesKey)) {
        const now = new Date().toISOString();
        localStorage.setItem(
          profilesKey,
          JSON.stringify({
            default: {
              version: 1,
              id: "default",
              name: "通用",
              dictRaw: "",
              whitelist: [],
              updatedAt: now,
            },
          })
        );
      }
    },
    { settingsKey: SETTINGS_KEY, profilesKey: PROFILES_KEY }
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.waitForSelector(".queue-pane");
  // 关闭地域开关（0/2），仅保留「党政与公共机构整词识别」验证零误报与整词识别
  await page.locator('[data-testid="rule-group-region"] .rule-group-trigger').click();
  for (const tid of ["rule-regionAdmin", "rule-regionTown"]) {
    const cb = page.locator(`[data-testid="${tid}"] input[type="checkbox"]`);
    await cb.waitFor({ state: "visible" });
    if (await cb.isChecked()) await cb.uncheck();
  }
  await page.keyboard.press("Escape");
  return { context, page };
}

try {
  // 1. 完整 66 项清单 + 8 项扩展 + 12 项负例护栏校验
  {
    const { context, page } = await openApp();
    await page.locator(".queue-pane").getByRole("button", { name: "+ 空白" }).click();

    const allLines = [
      ...ALL_66_POSITIVE_CASES,
      ...EXTRA_POSITIVE_CASES,
      ...NEGATIVE_GUARD_CASES,
    ];
    await page.locator(".editor-textarea").fill(allLines.join("\n"));
    await page.waitForTimeout(450);

    const previewLines = (await page.locator(".preview-surface").innerText())
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    assert.equal(previewLines.length, allLines.length, `行数不符: ${previewLines.length}`);

    const posCount = ALL_66_POSITIVE_CASES.length + EXTRA_POSITIVE_CASES.length;
    for (let i = 0; i < posCount; i += 1) {
      assert.match(
        previewLines[i],
        /^〔企\d+〕$/,
        `正例第 ${i + 1} 行「${allLines[i]}」应整体脱敏为单个〔企XX〕，实际: ${previewLines[i]}`
      );
    }
    for (let j = 0; j < NEGATIVE_GUARD_CASES.length; j += 1) {
      const idx = posCount + j;
      assert.equal(
        previewLines[idx],
        NEGATIVE_GUARD_CASES[j],
        `负例「${NEGATIVE_GUARD_CASES[j]}」不得误脱，实际: ${previewLines[idx]}`
      );
    }

    // 2. 额外边界截断：末尾（筹）保留在单位标记外，前置括号不乱吞
    await page
      .locator(".editor-textarea")
      .fill(
        [
          "【典型修复展示：政府挂牌机构、半词修复、括号合署与强主体办公室】",
          "楚雄彝族自治州人民政府金融办公室",
          "楚雄彝族自治州人民政府新闻办公室",
          "楚雄彝族自治州人民政府侨务办公室",
          "楚雄彝族自治州人民政府扶贫开发办公室",
          "楚雄彝族自治州新闻出版（版权）局",
          "楚雄彝族自治州中（彝）医药管理局",
          "楚雄彝族自治州住房公积金管理中心",
          "楚雄彝族自治州广播电视台",
          "楚雄彝族自治州档案局",
          "楚雄彝族自治州公务员局",
          "楚雄彝族自治州教育体育局",
          "楚雄彝族自治州民族宗教事务委员会",
          "楚雄彝族自治州粮食和物资储备局",
          "楚雄彝族自治州无线电管理办公室",
          "楚雄彝族自治州人民防空办公室",
          "楚雄彝族自治州知识产权局",
          "楚雄彝族自治州公共资源交易管理局",
          "楚雄彝族自治州人民政府接待处",
          "云南省财政局（筹）",
          "",
          "【零误报护栏展示：以下均应保持原样不脱敏】",
          "楚雄彝族自治州接待处",
          "北京办公室、上海销售办公室、北京接待处、上海购物中心、昆明研发中心",
          "云南省多处、云南省深处、云南省布局、昆明新格局",
          "云南省委托第三方办公室、永仁县委派工作组办公室",
          "云南省（以下简称本省）财政局",
        ].join("\n")
      );
    await page.waitForTimeout(350);
    const showcaseText = await page.locator(".preview-surface").innerText();
    assert.ok(
      !showcaseText.includes("〕公室") && !showcaseText.includes("〕公厅"),
      `不得出现半词残留公室/公厅: ${showcaseText}`
    );
    assert.ok(showcaseText.includes("（筹）"), "末尾（筹）应保留在标记外");
    assert.ok(showcaseText.includes("北京办公室"), "北京办公室不得误脱");
    assert.ok(showcaseText.includes("云南省（以下简称本省）财政局"), "前置括号不得乱吞");

    await page.screenshot({
      path: path.join(OUT_DIR, "01-gov-org-showcase-preview.png"),
      fullPage: false,
    });

    // 3. 全量 66 项对照表截图（含列表前半/后半）
    await page
      .locator(".editor-textarea")
      .fill(ALL_66_POSITIVE_CASES.slice(0, 34).join("\n"));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(OUT_DIR, "02-gov-org-batch-part1.png") });

    await page
      .locator(".editor-textarea")
      .fill(ALL_66_POSITIVE_CASES.slice(34).join("\n"));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(OUT_DIR, "03-gov-org-batch-part2.png") });

    await context.close();
  }

  assert.deepEqual(errors, [], `unexpected errors: ${errors.join("; ")}`);
  console.log(
    `PASS: 66/67 政府及挂牌/直属机构 + ${EXTRA_POSITIVE_CASES.length} 项扩展全量整词脱敏，${NEGATIVE_GUARD_CASES.length} 项负例零误报！`
  );
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
