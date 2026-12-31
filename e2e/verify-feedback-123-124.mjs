// 反馈 #123 & #124 端到端验证（方案 B：统筹闭环）：
// 1. #124 ⑤：三色高密度（79 已还原 / 16 疑似改写 / 54 未匹配）在 1280×768 与 1060×768（Mac & Windows）下
//            底栏不截断、不折行，「复制当前终稿」留在右栏底栏右下角，全局底栏 .statusbar 保持不变。
// 2. #123 ①：还原页中栏（AI 返回稿）在只读 Office 与可编辑纯文本两种模式下均同步绿/黄/红着色，
//            取消/勾选「高亮原词」同步控制中右两栏绿色高亮，且支持中右双向点击聚焦框选。
// 3. #123 ②：点击底栏「已还原 / 疑似 / 未匹配」芯片步进跳转并双向框选；点击「清单」弹出未还原项清单
//            （覆盖疑似改写、未匹配与钥匙未出现项），点击清单条目精准定位并支持确认改写。
// 4. #123 ③：脱敏预览顶栏查词框左移紧邻「脱敏预览」且闲置宽度收紧至 110~132px（1060px 仍收起为放大镜）。
// 5. #123 ④：模式条保持短名「仿真替换 / 编号替换 / 不可逆掩码」+ 白盒示例悬停说明，1060/1230/1280 单行零溢出。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1535);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = path.resolve(process.env.E2E_SCREENSHOT_DIR || path.join(os.tmpdir(), "wuming-feedback-123-124"));
const CHROME_PATH = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
fs.mkdirSync(OUT, { recursive: true });

// 全部虚构审计样例（零真实单位/人名），构造 79 已还原 + 16 疑似改写 + 54 未匹配的高密度长文档
const HIGH_DENSITY_KEY = [
  { token: "〔企01〕", orig: "青禾省农村信用社联合社", category: "org", source: "dict" },
  { token: "〔人01〕", orig: "周示例", category: "person", source: "dict" },
  { token: "〔文01〕", orig: "青农信联〔2020〕61号", category: "doc_no", source: "dict" },
  { token: "〔企09〕", orig: "星河审计事务所", category: "org", source: "dict" },
];

const SYNTHETIC_KEY = [
  { token: "苍松省", orig: "青禾省", category: "region", source: "regex" },
  { token: "示政发〔2020〕104号", orig: "青农信联〔2020〕61号", category: "doc_no", source: "regex" },
  { token: "林致远", orig: "周示例", category: "person", source: "dict" },
];

function buildHighDensityText() {
  const lines = [
    "一、审计检查记录（虚构高密度压测稿）",
    "依据《青禾省内控管理办法》（〔文01〕），由〔企01〕经办人〔人01〕开展专项核查。",
  ];
  // 76 more exact => total 79 exact
  for (let i = 1; i <= 76; i++) {
    lines.push(`第 ${i} 条核查记录：单位〔企01〕已完成底稿复核。`);
  }
  // 16 fuzzy markers (AI altered brackets/spaces)
  for (let i = 1; i <= 16; i++) {
    lines.push(`疑似改写样例 ${i}：相关负责人 [人 01] 签字确认。`);
  }
  // 54 unmatched markers
  for (let i = 1; i <= 54; i++) {
    const code = String(20 + i).padStart(2, "0");
    lines.push(`未匹配样例 ${i}：涉及外部关联方〔企${code}〕。`);
  }
  return lines.join("\n");
}

const HIGH_DENSITY_TEXT = buildHighDensityText();
const SYNTHETIC_TEXT =
  "打印出《苍松省农村信用社个人客户贷款贷后检查表》及时存档。\n" +
  "上述做法不符合《省联社关于印发苍松省农村信用社员工违规行为处理规定的通知》（示政发〔2020〕104号）第九十六条等规定。\n" +
  "复核人：林致远。";

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], {
  stdio: "ignore",
});
for (let i = 0; i < 80; i += 1) {
  try {
    if ((await fetch(URL)).ok) break;
  } catch {
    /* wait for vite */
  }
  await new Promise((r) => setTimeout(r, 250));
}

const results = [];
const step = async (name, fn) => {
  try {
    await fn();
    results.push([true, name]);
    console.log(`PASS ${name}`);
  } catch (e) {
    results.push([false, name]);
    console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 3).join(" | ").slice(0, 280)}`);
  }
};
const errors = [];
let browser;

async function open({ width = 1280, height = 768, win = false, wmaps = [] } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    ...(win
      ? {
          userAgent:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36",
        }
      : {}),
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(
    ({ wmaps, win }) => {
      window.__copied = [];
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (t) => {
            window.__copied.push(t);
          },
          readText: async () => "",
        },
      });
      if (win) Object.defineProperty(navigator, "platform", { value: "Win32" });
      localStorage.setItem(
        "wuming_redaction_settings_v1",
        JSON.stringify({
          version: 1,
          acceptedDisclaimerVersion: 1,
          showDisclaimerOnStartup: false,
          onboardingCompleted: true,
          themeMode: "light",
          highlightRestored: true,
          rules: { amountScaleCustomFactor: 9999999 },
        })
      );
      if (wmaps.length > 0) {
        localStorage.setItem("wuming_redaction_mock_wmaps_v1", JSON.stringify(wmaps));
      }
    },
    { wmaps, win }
  );
  await page.goto(URL, { waitUntil: "load" });
  await page.locator(".seg-btn").first().waitFor();
  const id = (t) => page.getByTestId(t);
  return {
    page,
    id,
    ctx,
    tab: (name) => page.locator(".seg-btn", { hasText: name }).click(),
    addRestore: async (name, text) => {
      await id("restore-file-input").setInputFiles({
        name,
        mimeType: "text/plain",
        buffer: Buffer.from(text),
      });
      await page.locator(".queue-item", { hasText: name }).waitFor();
      await page.waitForTimeout(350);
    },
    unlockWmap: async () => {
      await page.getByLabel("选择候选钥匙").selectOption("0");
      await id("restore-auto-wmap-bar").waitFor();
      await id("passphrase-input").fill("demo");
      await id("passphrase-confirm-btn").click();
      await page.locator(".preview-surface .tok-restored").first().waitFor();
      await page.waitForTimeout(250);
    },
    shot: (n) => page.screenshot({ path: path.join(OUT, n) }),
  };
}

async function testHighDensityFooterAndGlobalBar(width, win) {
  const tag = `${width} ${win ? "Win" : "Mac"}`;
  const a = await open({
    width,
    height: 768,
    win,
    wmaps: [
      {
        path: "/demo/hd/key.wmap",
        fileName: "【勿发AI】还原钥匙.wmap",
        batchDir: "/demo/hd",
        passphrase: "demo",
        mappings: HIGH_DENSITY_KEY,
        tokens: ["企01", "人01", "文01", "企09"],
        docStems: [],
        modifiedAtMs: 1,
      },
    ],
  });
  await a.tab("批量还原");
  await a.addRestore("高密度审计底稿.txt", HIGH_DENSITY_TEXT);
  await a.unlockWmap();

  await step(`124 ${tag} 三色高密度(79/16/54)底栏零截断，复制按钮留原位，全局底栏不变`, async () => {
    const m = await a.page.evaluate(() => {
      const rightPane = document.querySelector('[data-tour="restore-result"]');
      const footer = rightPane.querySelector(".pane-footer");
      const legend = rightPane.querySelector('[data-testid="restore-legend"]');
      const copyBtn = [...footer.querySelectorAll("button")].find((b) =>
        b.textContent.includes("复制当前终稿")
      );
      const statusRight = document.querySelector(".statusbar .status-right");
      const chips = [...legend.querySelectorAll("button")].map((b) => ({
        text: b.textContent.trim(),
        r: b.getBoundingClientRect(),
      }));
      const lr = legend.getBoundingClientRect();
      return {
        footerH: Math.round(footer.getBoundingClientRect().height),
        footerOver: footer.scrollWidth > footer.clientWidth + 1,
        legendAvail: Math.round(legend.clientWidth),
        legendNeed: Math.round(legend.scrollWidth),
        legendOver: legend.scrollWidth > legend.clientWidth + 1,
        legendText: legend.innerText.replace(/\s+/g, " ").trim(),
        hasCopyInFooter: Boolean(copyBtn),
        copyClipped: copyBtn ? copyBtn.scrollWidth > copyBtn.clientWidth + 1 : true,
        statusRightText: statusRight?.innerText.replace(/\s+/g, " ").trim() ?? "",
        chipClipped: chips.some((c) => c.r.right > lr.right + 1 || c.r.left < lr.left - 1),
        chipCount: chips.length,
      };
    });
    assert.equal(m.hasCopyInFooter, true, "复制当前终稿应留在右栏底栏");
    assert.equal(m.copyClipped, false, "复制按钮不应被裁切");
    assert.match(m.statusRightText, /免责声明/, "全局状态栏右侧保留免责声明");
    assert.match(m.statusRightText, /阅后即焚/, "全局状态栏右侧保留阅后即焚");
    assert.ok(!m.statusRightText.includes("复制当前终稿"), "全局状态栏不得塞入复制当前终稿");
    assert.ok(m.footerH <= 48, `底栏折行增高: ${m.footerH}`);
    assert.equal(m.footerOver, false, `底栏横向溢出: ${JSON.stringify(m)}`);
    assert.equal(m.legendOver, false, `底栏图例截断: avail=${m.legendAvail} need=${m.legendNeed} text=${m.legendText}`);
    assert.equal(m.chipClipped, false, `芯片超出可视区: ${JSON.stringify(m)}`);
    assert.ok(!m.legendText.includes("绿色："), `底栏不应有冗余颜色前缀: ${m.legendText}`);
    assert.ok(m.chipCount >= 4, `应包含 3 个计数芯片 + 清单按钮，实际 ${m.chipCount}`);
  });

  if (width === 1280 && win) {
    await a.shot("raw-restore-1280-hd.png");
  }
  if (width === 1060 && win) {
    await a.shot("raw-restore-1060-hd.png");
  }

  // 测试步进定位 + 双向框选 + 清单浮层（在 1280 Win 下执行完整交互）
  if (width === 1280 && win) {
    await step("123 ①② 中栏同色高亮 + 点击疑似/未匹配芯片步进 + 中右双向框选", async () => {
      const backdrop = a.id("restore-source-backdrop");
      await backdrop.waitFor();
      const midCounts = await a.page.evaluate(() => ({
        restored: document.querySelectorAll('[data-testid="restore-source-backdrop"] .src-restore-restored').length,
        fuzzy: document.querySelectorAll('[data-testid="restore-source-backdrop"] .src-restore-fuzzy').length,
        unmatched: document.querySelectorAll('[data-testid="restore-source-backdrop"] .src-restore-unmatched').length,
      }));
      assert.equal(midCounts.restored, 79, `中栏已还原数应为 79，实际 ${midCounts.restored}`);
      assert.equal(midCounts.fuzzy, 16, `中栏疑似数应为 16，实际 ${midCounts.fuzzy}`);
      assert.equal(midCounts.unmatched, 54, `中栏未匹配数应为 54，实际 ${midCounts.unmatched}`);

      // 点击底栏「疑似 16」芯片步进定位
      const fuzzyChip = a.id("restore-legend-fuzzy");
      await fuzzyChip.click();
      await a.page.waitForTimeout(200);
      assert.match(await fuzzyChip.innerText(), /1\/16/, "点击后应显示步进 1/16");

      const selectedPair = await a.page.evaluate(() => {
        const rightSel = document.querySelector(".preview-surface .selected");
        const midSel = document.querySelector('[data-testid="restore-source-backdrop"] .selected');
        return {
          rightIdx: rightSel?.getAttribute("data-seg-idx"),
          midIdx: midSel?.getAttribute("data-restore-src-seg"),
          rightKind: rightSel?.className,
        };
      });
      assert.ok(selectedPair.rightIdx !== null, "右栏应有选中项");
      assert.equal(selectedPair.midIdx, selectedPair.rightIdx, "中栏与右栏选中段索引必须严格一致");

      // 再点一次进入 2/16
      await fuzzyChip.click();
      await a.page.waitForTimeout(150);
      assert.match(await fuzzyChip.innerText(), /2\/16/, "再次点击应步进到 2/16");

      // 点击「未匹配 54」芯片
      const unmatchedChip = a.id("restore-legend-unmatched");
      await unmatchedChip.click();
      await a.page.waitForTimeout(200);
      assert.match(await unmatchedChip.innerText(), /1\/54/, "点击未匹配芯片应显示 1/54");
    });

    await step("123 ② 点击「清单」展开未还原项浮层，支持切标签、点条目跳转与确认改写", async () => {
      await a.id("restore-unrestored-list-btn").click();
      const pop = a.id("restore-unrestored-popover");
      await pop.waitFor();
      await a.shot("raw-restore-1280-drawer.png");

      // 切到「未匹配」标签并点击首条定位
      await a.id("restore-unrestored-tab-unmatched").click();
      const firstRow = pop.locator('[data-testid="restore-unrestored-row"]').first();
      await firstRow.click();
      await a.page.waitForTimeout(150);
      const selOk = await a.page.evaluate(() => {
        const r = document.querySelector(".preview-surface .tok-unmatched.selected");
        const m = document.querySelector('[data-testid="restore-source-backdrop"] .src-restore-unmatched.selected');
        return Boolean(r && m && r.getAttribute("data-seg-idx") === m.getAttribute("data-restore-src-seg"));
      });
      assert.equal(selOk, true, "点击清单未匹配条目应双向聚焦中右两栏");

      // 在清单内点「确认本份改写」
      await a.id("restore-unrestored-confirm-fuzzy-btn").click();
      await a.page.waitForTimeout(300);
      assert.equal(await a.id("restore-legend-fuzzy").count(), 0, "确认后疑似芯片应消失");
      assert.match(await a.id("restore-legend-restored").innerText(), /95/, "已还原数应由 79 增至 95");

      // Esc 关闭浮层
      await a.page.keyboard.press("Escape");
      await pop.waitFor({ state: "detached" });
    });

    await step("123 ① 关掉「高亮原词」同步隐藏中右两栏绿色高亮，保留红色未匹配", async () => {
      const box = a.page.locator("label", { hasText: "高亮原词" }).locator("input");
      await box.uncheck();
      await a.page.waitForTimeout(150);
      const counts = await a.page.evaluate(() => ({
        midGreen: document.querySelectorAll('[data-testid="restore-source-backdrop"] .src-restore-restored').length,
        midRed: document.querySelectorAll('[data-testid="restore-source-backdrop"] .src-restore-unmatched').length,
        rightGreen: document.querySelectorAll(".preview-surface .tok-restored").length,
      }));
      assert.deepEqual(counts, { midGreen: 0, midRed: 54, rightGreen: 0 });
      await box.check();
    });

    await step("123 ① 纯文本可编辑模式：中栏可直接输入，着色层同步更新不报错", async () => {
      const ta = a.id("restore-ai-textarea");
      await ta.fill("甲方：〔企01〕，测试输入一段新文字，联系人：〔人01〕。");
      await a.page.waitForTimeout(350);
      const midText = await a.id("restore-source-backdrop").innerText();
      assert.ok(midText.includes("测试输入一段新文字"), "中栏着色层应同步反映新输入文本");
      const greenCount = await a.page.locator('[data-testid="restore-source-backdrop"] .src-restore-restored').count();
      assert.equal(greenCount, 2, "编辑后两处已还原词应准确着色");
    });
  }

  await a.ctx.close();
}

async function testSyntheticMiddleHighlightAndMissingList() {
  const a = await open({ width: 1280, height: 768, win: true });
  // 先在「批量脱敏」用仿真替换生成真实内存对照表（覆盖手机号、文号、金额、日期，且删掉末尾邮箱制造「钥匙未出现」）
  await a.page.locator('.queue-pane input[accept]').setInputFiles({
    name: "审计原稿.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "打印出《青禾农村信用社个人客户贷款贷后检查表》及时存档。\n" +
        "上述做法不符合《省联社关于印发员工违规行为处理规定的通知》（青农信联〔2020〕61号）第九十六条等规定，涉案金额 129 万元。\n" +
        "复核联系电话：13800138000，抄送邮箱：audit-demo@example.test。"
    ),
  });
  await a.id("preview-mode-strip").waitFor();
  await a.id("mode-btn-synthetic").click();
  await a.page.waitForTimeout(400);
  const synTextFull = await a.page.locator(".preview-surface").innerText();
  // 删除末尾“，抄送邮箱：...”让该邮箱成为钥匙里未出现的项，同时保留文号、金额与手机号
  const synTextMissingOne = synTextFull.replace(/，抄送邮箱：.*$/, "。");

  await a.tab("批量还原");
  await a.page.waitForTimeout(300);
  await a.id("restore-ai-textarea").fill(synTextMissingOne);
  await a.page.waitForTimeout(450);

  await step("123 ①② 仿真还原模式：中栏高亮仿真文号与手机号，点击右栏双向框选，清单展示钥匙未出现项", async () => {
    const midTexts = await a.page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="restore-source-backdrop"] .src-restore-restored')].map((el) =>
        el.textContent.trim()
      )
    );
    assert.ok(midTexts.length >= 2, `中栏应高亮仿真替换词，实际: ${JSON.stringify(midTexts)}`);

    // 点击右栏首处已还原词，验证中栏同步出现蓝框 .selected
    const targetRight = a.page.locator(".preview-surface .tok-restored").first();
    await targetRight.click();
    await a.page.waitForTimeout(150);
    const synced = await a.page.evaluate(() => {
      const r = document.querySelector(".preview-surface .tok-restored.selected");
      const m = document.querySelector('[data-testid="restore-source-backdrop"] .src-restore-restored.selected');
      return {
        rightIdx: r?.getAttribute("data-seg-idx"),
        midIdx: m?.getAttribute("data-restore-src-seg"),
        midText: m?.textContent?.trim() ?? "",
        rightText: r?.textContent?.trim() ?? "",
      };
    });
    assert.ok(synced.rightIdx !== null && synced.midIdx === synced.rightIdx, `中右双向框选不一致: ${JSON.stringify(synced)}`);
    await a.shot("raw-restore-1280-synthetic-pair.png");

    // 钥匙里的未出现项 -> 清单按钮可见，展开后展示钥匙未出现页签
    await a.id("restore-unrestored-list-btn").click();
    const pop = a.id("restore-unrestored-popover");
    await pop.waitFor();
    const popText = await pop.innerText();
    assert.ok(popText.includes("钥匙未出现") && popText.includes("audit-demo@example.test"), `清单应展示钥匙未出现项，实际: ${popText}`);
  });

  await a.ctx.close();
}

async function testRedactHeaderAndModeStrip(width, win) {
  const tag = `${width} ${win ? "Win" : "Mac"}`;
  const a = await open({ width, height: 768, win });
  await a.page.locator('.queue-pane input[accept]').setInputFiles({
    name: "审计结果公告.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "2018年度部分政府投资建设项目竣工决算审计结果（第二批）\n经审定，青禾市财政局项目金额 4850 万元，联系人周示例，手机 13800000000。验收后付款，验收人另行通知。"
    ),
  });
  await a.id("preview-mode-strip").waitFor();
  await a.page.waitForTimeout(350);

  // 开启金额缩放并打开自定义倍率（验证最宽状态含绿点）
  if (!(await a.id("amount-scale-toggle").isChecked())) {
    await a.id("amount-scale-toggle").check();
    await a.page.waitForTimeout(200);
  }

  await step(`123 ③④ ${tag} 查词框左移收窄 + 模式条短名/白盒说明/单行零溢出`, async () => {
    assert.equal(await a.id("mode-btn-placeholder").getAttribute("aria-pressed"), "true");
    assert.equal((await a.id("amount-scale-badge").innerText()).trim(), "×999.9999");
    const m = await a.page.evaluate(() => {
      const strip = document.querySelector('[data-testid="preview-mode-strip"]');
      const pane = strip.parentElement;
      const head = pane.querySelector(".pane-header");
      const title = head.querySelector(".pane-title");
      const input = head.querySelector('[data-testid="indoc-search-input"]');
      const right = head.querySelector(".preview-header-right");
      const pBtn = document.querySelector('[data-testid="mode-btn-placeholder"]');
      const sBtn = document.querySelector('[data-testid="mode-btn-synthetic"]');
      const mBtn = document.querySelector('[data-testid="mode-btn-mask"]');
      const mag = document.querySelector('[data-testid="preview-search-btn"]');
      const tr = title.getBoundingClientRect();
      const ir = input ? input.getBoundingClientRect() : null;
      const rr = right.getBoundingClientRect();
      return {
        inputVisible: Boolean(input && input.offsetParent),
        magVisible: Boolean(mag && mag.offsetParent),
        titleToInputGap: ir ? Math.round(ir.left - tr.right) : null,
        inputToRightGap: ir ? Math.round(rr.left - ir.right) : null,
        inputWidth: ir ? Math.round(ir.width) : 0,
        headH: Math.round(head.getBoundingClientRect().height),
        headOver: head.scrollWidth > head.clientWidth + 1,
        stripH: Math.round(strip.getBoundingClientRect().height),
        stripOver: strip.scrollWidth > strip.clientWidth + 1,
        stripClientW: Math.round(strip.clientWidth),
        stripScrollW: Math.round(strip.scrollWidth),
        labels: [...strip.querySelectorAll(".mode-seg-btn")].map((b) => b.textContent.trim()),
        pTitle: pBtn.getAttribute("title") || "",
        sTitle: sBtn.getAttribute("title") || "",
        mTitle: mBtn.getAttribute("title") || "",
      };
    });

    assert.deepEqual(m.labels, ["仿真替换", "编号替换", "不可逆掩码"], "模式条保持简短命名");
    assert.match(m.pTitle, /→/, `占位符悬停说明应含白盒示例: ${m.pTitle}`);
    assert.match(m.sTitle, /→/, `仿真替换悬停说明应含白盒示例: ${m.sTitle}`);
    assert.match(m.mTitle, /导出后无法还原，也不生成还原钥匙/);
    assert.ok(m.headH <= 41 && !m.headOver, `预览顶栏异常: ${JSON.stringify(m)}`);
    assert.ok(m.stripH <= 42 && !m.stripOver, `模式条折行或溢出: ${JSON.stringify(m)}`);

    if (width >= 1231) {
      assert.equal(m.inputVisible, true, "宽窗查词框应常驻");
      assert.ok(m.titleToInputGap <= 20, `查词框未左移紧邻标题，间距为 ${m.titleToInputGap}px`);
      assert.ok(m.inputWidth >= 110 && m.inputWidth <= 132, `闲置查词框宽度应在 110~132px，实际 ${m.inputWidth}px`);
      if (width >= 1280) {
        assert.ok(m.inputToRightGap >= 20, `右侧统计区应靠右留出呼吸间距，实际 ${m.inputToRightGap}px`);
      }
    } else {
      assert.equal(m.inputVisible, false, "窄窗查词框应收起");
      assert.equal(m.magVisible, true, "窄窗应显示放大镜按钮");
    }
  });

  if (width === 1280 && win) {
    await a.shot("raw-redact-1280.png");
  }
  if (width === 1060 && win) {
    await a.shot("raw-redact-1060.png");
  }

  await a.ctx.close();
}

try {
  browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const run = (p) =>
    p.catch((e) => {
      results.push([false, "分组中断"]);
      console.log("FAIL 分组中断", e.message.split("\n")[0]);
    });
  await Promise.all([
    run(testHighDensityFooterAndGlobalBar(1280, true)),
    run(testHighDensityFooterAndGlobalBar(1060, true)),
    run(testHighDensityFooterAndGlobalBar(1280, false)),
    run(testHighDensityFooterAndGlobalBar(1060, false)),
    run(testSyntheticMiddleHighlightAndMissingList()),
  ]);
  for (const win of [true, false]) {
    await Promise.all([1060, 1230, 1280, 1440].map((w) => run(testRedactHeaderAndModeStrip(w, win))));
  }
  await step("全流程零页面报错", async () => assert.deepEqual(errors, []));
} finally {
  await browser?.close();
  vite.kill();
}

const bad = results.filter(([ok]) => !ok).length;
console.log(`\n通过 ${results.length - bad}，失败 ${bad}`);
process.exit(bad ? 1 : 0);
