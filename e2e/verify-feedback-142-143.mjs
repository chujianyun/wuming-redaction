// 反馈 #142 / #143：偏好设置 6 类归位、标签跳转、粘贴文本的还原记录（留存 / 过期 / 清空 / 还原提示）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import { newFromClipboard, openTab } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1542);
const SETTINGS = "wuming_redaction_settings_v1";
const HISTORY = "wuming_redaction_mapping_history_v1";
const DAY = 86_400_000;
const TEXT = "甲方：星河科技有限公司，电话13812345678。";

const vite = spawn("node_modules/.bin/vite", ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});

async function open(settings = {}, history) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(([s, h, settings, history]) => {
    if (localStorage.getItem(s)) return;
    localStorage.setItem(s, JSON.stringify(settings));
    if (history) localStorage.setItem(h, history);
  }, [SETTINGS, HISTORY, { version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true, ...settings }, history]);
  await page.goto(`http://127.0.0.1:${PORT}/`, { timeout: 30_000 });
  return page;
}
const settings = async (page, tab) => {
  await page.getByTestId("settings-btn").click();
  await page.getByTestId(`settings-nav-${tab}`).click();
};
const closeSettings = (page) => page.getByRole("button", { name: "完成", exact: true }).click();
const titles = async (page) => (await page.locator(".settings-content .setting-title").allInnerTexts()).map((t) => t.trim());
const copy = (page) => page.getByRole("button", { name: "复制当前份" }).click();
const stored = (page) => page.evaluate((k) => localStorage.getItem(k), HISTORY);
const status = (page) => page.getByTestId("mapping-history-status-row").innerText();
const entry = (id, orig, ageDays) => ({
  id, createdAtMs: Date.now() - ageDays * DAY, source: "剪贴板速脱",
  mappings: [{ token: id, orig, category: "org", source: "dict" }],
});

const cases = {
  async "分类和每一项的位置"() {
    const page = await open();
    await page.getByTestId("settings-btn").click();
    assert.deepEqual(await page.locator(".settings-nav-btn").allInnerTexts(),
      ["离线模型", "脱敏与还原", "词库管理", "文件与导出", "安全与数据", "通用与关于"]);
    const want = {
      rules: ["脱敏输出模式", "金额缩放", "词库别名组语义关联编号", "保留前后缀（通用前后缀不脱）", "编号括号样式",
        "合并连续多级地域名", "党政与公共机构整词识别", "复制时默认附带防改写提示"],
      dict: ["词条和白名单", "自定义分类标签", "模型找到的新词自动加入词库", "备份词库", "恢复词库"],
      files: ["导出目录", "导出后打开所在文件夹", "导入老版文件（.doc / .xls / .ppt 等）"],
      security: ["严格纯离线模式", "粘贴文本的还原记录", "导出后自动执行「零残留反向自检」"],
    };
    for (const [tab, list] of Object.entries(want)) {
      await page.getByTestId(`settings-nav-${tab}`).click();
      const got = await titles(page);
      assert.equal(got.length, list.length, `${tab}: ${got}`);
      list.forEach((t, i) => assert.ok(got[i].startsWith(t), `${tab} 第 ${i + 1} 项应为「${t}」，实际「${got[i]}」`));
    }
    await page.getByTestId("settings-nav-general").click();
    assert.ok((await titles(page)).some((t) => t.startsWith("全局快捷键")));
    await page.getByTestId("settings-nav-models").click();
    assert.equal(await page.getByText("本地离线模型目录", { exact: true }).count(), 1);
    await page.getByTestId("open-models-dir-btn").waitFor();
  },

  async "搬家后开关照常保存，旧设置不丢"() {
    const page = await open({ autoAddModelTerms: true, autoOpenFolder: false, customTags: [{ code: "合", label: "合同号" }], legacyImportPromptMode: "never" });
    await settings(page, "dict");
    assert.equal(await page.getByTestId("auto-add-model-terms-toggle").isChecked(), true);
    await page.getByTestId("custom-tag-chip-合").waitFor();
    await page.getByTestId("auto-add-model-terms-toggle").uncheck();
    await page.getByTestId("settings-nav-files").click();
    assert.equal(await page.getByTestId("auto-open-folder-toggle").isChecked(), false);
    assert.equal(await page.getByTestId("legacy-prompt-mode-never").locator("input").isChecked(), true);
    await page.getByTestId("auto-open-folder-toggle").check();
    await page.reload();
    const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), SETTINGS);
    assert.equal(saved.autoAddModelTerms, false);
    assert.equal(saved.autoOpenFolder, true);
    assert.deepEqual(saved.customTags, [{ code: "合", label: "合同号" }]);
    assert.equal(saved.legacyImportPromptMode, "never");
  },

  async "跳转：管理分类标签到词库管理，打开词库到词库页"() {
    const page = await open();
    await newFromClipboard(page, TEXT);
    await page.getByTestId("redact-source-textarea").evaluate((el) => {
      el.focus();
      el.setSelectionRange(3, 7);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 420, clientY: 200 }));
    });
    await page.getByTestId("selection-cat-more").click();
    await page.getByTestId("selection-manage-custom-tags").click();
    assert.match(await page.getByTestId("settings-nav-dict").getAttribute("class"), /active/);
    await page.getByTestId("custom-tags-section").waitFor();
    await page.getByTestId("settings-open-dict-btn").click();
    await page.locator(".settings-sheet").waitFor({ state: "detached" });
    assert.equal(await page.getByTestId("dict-tab-btn").getAttribute("aria-pressed"), "true");
  },

  async "纯内存：只在内存，重开后没有"() {
    const page = await open();
    await newFromClipboard(page, TEXT);
    await settings(page, "security");
    assert.match(await status(page), /现在没有记录/);
    await closeSettings(page);
    await copy(page);
    await settings(page, "security");
    assert.match(await status(page), /现在有 1 条，退出后清除/);
    const text = await page.locator(".settings-content").innerText();
    assert.doesNotMatch(text, /磁盘明文|零落盘|剪贴板速脱|彻底/);
    assert.match(text, /密钥和记录都在这台电脑上/);
    assert.equal(await page.getByTestId("clear-mapping-history-btn").innerText(), "清空记录");
    assert.equal(await stored(page), null);
  },

  async "加密保存：重开后能还原，提示会过期，能清空"() {
    const page = await open({ mappingHistoryStorage: "encrypted_local" });
    await newFromClipboard(page, TEXT);
    await copy(page);
    const copied = await page.evaluate(() => window.__clip);
    assert.doesNotMatch(copied, /13812345678/);
    await page.reload();
    await openTab(page, "文档还原");
    await page.getByTestId("restore-add-blank-btn").click();
    await page.getByTestId("restore-ai-textarea").fill(copied);
    await page.getByRole("button", { name: /^用历史记录/ }).click();
    await page.locator(".preview-surface .tok-restored").first().waitFor();
    assert.ok((await page.locator(".preview-surface").innerText()).includes(TEXT));
    const hint = await page.getByTestId("restore-key-note").innerText();
    assert.match(hint, /历史记录会过期/);
    assert.doesNotMatch(hint, /退出前/);
    await settings(page, "security");
    assert.match(await status(page), /已加密保存 1 条/);
    await page.getByTestId("clear-mapping-history-btn").click();
    await page.getByText("已清空还原记录").waitFor();
    assert.match(await status(page), /现在没有记录/);
    assert.equal(await stored(page), null);
  },

  async "本次脱敏的钥匙仍提示退出前保存"() {
    const page = await open();
    await newFromClipboard(page, TEXT);
    await copy(page);
    const copied = await page.evaluate(() => window.__clip);
    await openTab(page, "文档还原");
    await page.getByTestId("restore-add-blank-btn").click();
    await page.getByTestId("restore-ai-textarea").fill(copied);
    await page.getByRole("button", { name: /^用本次脱敏/ }).click();
    assert.match(await page.getByTestId("restore-key-note").innerText(), /退出前请保存钥匙/);
  },

  async "过期的清掉，7 天内的留下，底部浮层显示真实条数"() {
    const page = await open({ mappingHistoryStorage: "encrypted_local" },
      JSON.stringify([entry("〔企01〕", "新公司", 6), entry("〔企02〕", "旧公司", 8)]));
    await settings(page, "security");
    await page.getByText(/已加密保存 1 条/).waitFor();
    assert.deepEqual(JSON.parse(await stored(page)).map((e) => e.mappings[0].orig), ["新公司"]);
    await closeSettings(page);
    await page.getByTestId("security-whitebox-trigger").click();
    const row = page.getByTestId("security-disk-history-status");
    await row.filter({ hasText: "加密保存 1 条" }).waitFor();
    assert.doesNotMatch(await page.getByTestId("security-whitebox-popover").innerText(), /明文/);
  },

  async "记录读不出来：如实显示，不覆盖"() {
    const page = await open({ mappingHistoryStorage: "encrypted_local" }, "{broken");
    await newFromClipboard(page, TEXT);
    await copy(page);
    await page.getByText("还原记录没有保存成功").waitFor();
    assert.equal(await stored(page), "{broken");
    await settings(page, "security");
    await page.getByText("已保存的记录暂时读不出来").waitFor();
  },
};

let failed = 0;
try {
  await Promise.all(Object.entries(cases).map(async ([name, run]) => {
    try { await run(); console.log("PASS", name); }
    catch (e) { failed++; console.log("FAIL", name, "-", String(e.message).split("\n")[0]); }
  }));
} finally {
  await browser.close();
  vite.kill();
}
console.log(`共 ${Object.keys(cases).length}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
