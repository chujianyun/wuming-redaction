// 反馈 #140 / #141 真实路径验收（1280×768，红虚线和数字标注截图）
// 用法：启动 Vite 于 127.0.0.1:49694，再执行 ego-browser nodejs < e2e/verify-feedback-140-141.ego.mjs
// 全程不读写剪贴板，并主动拒绝剪贴板权限。
const fs = await import("node:fs/promises");
const BASE = "http://127.0.0.1:49694/";
const OUT = "/tmp/redaction-feedback-140-141";
const SHOTS = `${OUT}/screenshots`;
await fs.mkdir(SHOTS, { recursive: true });
const files = [
  ["示例周报.txt", "项目周报（虚构示例）\n\n联系人：张小明，电话 13800000000。\n示例科技有限公司计划于下月完成设备采购，预算 120 万元。\n"],
  ["示例纪要.txt", "会议纪要（虚构示例）\n\n参会人：李小红。示例贸易有限公司负责提供样品。\n"],
  ["示例采购说明.txt", "采购说明（虚构示例）\n\n经办人：王小亮，采购金额 35 万元。\n"],
];
for (const [name, text] of files) await fs.writeFile(`${OUT}/${name}`, text);
const paths = files.map(([name]) => `${OUT}/${name}`);

const SPACE = "反馈140-141 开发验收";
const task = (await listTaskSpaces()).some((s) => s.name === SPACE) ? await useTaskSpace(SPACE) : await createTaskSpace(SPACE);
const p = task.page("p1");
let fail = 0;
let pass = 0;
const verify = (ok, label) => {
  ok ? (pass += 1) : (fail += 1);
  console.log(ok ? "PASS" : "FAIL", label);
};
const id = (k) => `css:[data-testid="${k}"]`;
const restoreTab = 'css:[data-tour="nav-restore"]';
const exportBtn = "css:.queue-footer-stack .btn-primary";
const fileInput = "css:input[type=file][multiple]:not([webkitdirectory])";
const wait = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 8000 });
const text = (sel) => p.evaluate((s) => document.querySelector(s)?.innerText.replace(/\s+/g, " ").trim() ?? "", sel);
const tabs = () => text(".segmented");
const toastHas = (s) => wait((t) => document.querySelector(".toast")?.textContent.includes(t), s);

await p.cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 768, deviceScaleFactor: 2, mobile: false });
await p.goto(BASE);
const { targetInfo } = await p.cdp("Target.getTargetInfo");
for (const name of ["clipboard-read", "clipboard-write"]) {
  await p.cdp("Browser.setPermission", {
    permission: { name }, setting: "denied", origin: new URL(BASE).origin, browserContextId: targetInfo.browserContextId,
  }).catch((e) => console.log("INFO", name, e.message));
}
const reset = async (theme = "light") => {
  await p.evaluate((themeMode) => {
    localStorage.clear();
    localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({
      version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true, autoCheckUpdates: false, themeMode,
    }));
  }, theme);
  await p.reload();
  await p.waitForSelector(".titlebar");
};

/** 关键文字不换行、不截断，页面不横向溢出 */
const layout = async (label) => {
  const bad = await p.evaluate(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth) out.push("页面横向溢出");
    for (const el of document.querySelectorAll(".seg-btn, .queue-footer-stack .btn, .sheet-footer .btn, .sheet-header > span, .toast, .guide-card, .empty-workspace-box")) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline") out.push(`截断：${el.textContent.trim().slice(0, 20)}`);
      if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) out.push(`出窗口：${el.textContent.trim().slice(0, 20)}`);
      if (el.matches(".btn, .seg-btn, .sheet-header > span") && r.height > 42) out.push(`换行：${el.textContent.trim()}`);
    }
    return out;
  });
  verify(bad.length === 0, `${label}：无换行、截断、溢出 ${bad.join("；")}`);
};
const shot = async (name, sels) => {
  // 等切换动画结束再截图
  await p.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
  await p.evaluate((list) => {
    // 去掉浏览器翻译插件插入的内容
    document.querySelectorAll("kiss-translator").forEach((e) => e.remove());
    list.forEach((sel, i) => {
      const el = document.querySelector(sel);
      if (!el) throw Error(`缺少标注目标 ${sel}`);
      const r = el.getBoundingClientRect();
      const m = document.createElement("div");
      m.dataset.qa = "1";
      const l = Math.max(2, r.left - 4), t = Math.max(2, r.top - 4);
      m.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:2px dashed #dc2626;border-radius:8px;left:${l}px;top:${t}px;width:${Math.min(innerWidth - 2, r.right + 4) - l}px;height:${Math.min(innerHeight - 2, r.bottom + 4) - t}px`;
      m.innerHTML = `<b style="position:absolute;right:-9px;${t < 14 ? "bottom" : "top"}:-11px;width:20px;height:20px;border-radius:50%;background:#dc2626;color:#fff;text-align:center;font:700 12px/20px Arial;box-shadow:0 0 0 2px #fff">${i + 1}</b>`;
      document.body.append(m);
    });
  }, sels);
  await p.screenshot({ path: `${SHOTS}/${name}.png` });
  await p.evaluate(() => document.querySelectorAll("[data-qa]").forEach((e) => e.remove()));
};
const openGuide = async () => {
  await p.click(id("help-menu-btn"));
  await p.click(id("onboarding-open-btn"));
  await wait(() => document.querySelector('[data-testid="onboarding-step"]')?.textContent.startsWith("1/3"));
};
const STEP1 = "把文件拖进左侧框，或点下方按钮选择。全程在本机离线处理，请放心使用。";

// 1. 0 份
await reset();
verify((await tabs()) === "文档脱敏 0 份 文档还原", `0 份：顶部为「${await tabs()}」`);
verify((await text(exportBtn.slice(4))) === "导出脱敏文件 (0 份)", "0 份：导出按钮为「导出脱敏文件 (0 份)」");
verify((await text(".empty-workspace-desc")).endsWith("全程在本机离线处理"), "0 份：空队列页写「全程在本机离线处理」");
await layout("0 份");
await shot("01-0份", [".segmented", ".empty-workspace-desc", ".queue-footer-stack .btn-primary"]);
await openGuide();
verify((await text(".guide-desc")) === STEP1, "0 份：引导第 1 步文案正确");
await layout("0 份引导第 1 步");
await shot("02-引导第1步-0份", [".guide-desc", ".empty-workspace-desc"]);
await p.click(id("onboarding-skip"));

// 2. 还原页空态，以及没勾选文件时的提示
await p.click(restoreTab);
await p.click(id("restore-empty-load-demo-btn"));
await toastHas("请先在「文档脱敏」里勾选文件，再加载演示稿");
verify(true, "还原页：提示写「文档脱敏」");
await layout("还原页 0 份");
await shot("03-还原页-提示", [".segmented", ".toast"]);

// 3. 1 份
await reset();
await p.setInputFiles(fileInput, [paths[0]]);
await wait(() => document.querySelector(".queue-footer-stack .btn-primary")?.textContent.includes("(1 份)"));
verify((await tabs()) === "文档脱敏 1 份 文档还原", `1 份：顶部为「${await tabs()}」`);
verify((await text(exportBtn.slice(4))) === "导出脱敏文件 (1 份)", "1 份：导出按钮为「导出脱敏文件 (1 份)」");
await layout("1 份");
await shot("04-1份", [".segmented", ".queue-footer-stack .btn-primary"]);
await openGuide();
verify((await text(".guide-desc")) === STEP1, "1 份：引导第 1 步文案正确");
await layout("1 份引导第 1 步");
await shot("05-引导第1步-1份", [".guide-desc"]);
await p.click(id("onboarding-next"));
await wait(() => document.querySelector('[data-testid="onboarding-step"]')?.textContent.startsWith("2/3"));
await layout("引导第 2 步");
await p.click(id("onboarding-next"));
await wait(() => document.querySelector('[data-testid="onboarding-step"]')?.textContent.startsWith("3/3"));
verify((await text(".guide-desc")) === "切到「文档还原」，放入 AI 改好的文件即可。", "引导第 3 步写「文档还原」");
await layout("引导第 3 步");
await shot("06-引导第3步", ['[data-tour="nav-restore"]', ".guide-desc"]);
await p.click(id("onboarding-next"));

// 4. 取消导入
await p.evaluate(() => { window.__WUMING_MOCK_LOAD_STEP_MS__ = 1500; });
await p.setInputFiles(fileInput, paths.slice(1));
await p.click(id("batch-load-cancel-btn"));
await toastHas("已取消导入，已保持当前队列不变");
verify((await tabs()).startsWith("文档脱敏 1 份"), "取消导入：提示正确，队列仍是 1 份");
await layout("取消导入");
await shot("07-取消导入", [".toast", ".segmented"]);

// 5. 多份、导出窗口、取消导出
await p.evaluate(() => { window.__WUMING_MOCK_LOAD_STEP_MS__ = 0; });
await p.setInputFiles(fileInput, paths.slice(1));
await wait(() => document.querySelector(".queue-footer-stack .btn-primary")?.textContent.includes("(3 份)"));
verify((await tabs()) === "文档脱敏 3 份 文档还原", `多份：顶部为「${await tabs()}」`);
await layout("多份");
await shot("08-多份", [".segmented", ".queue-footer-stack .btn-primary"]);
await p.click(exportBtn);
await p.waitForSelector("css:.export-sheet");
verify((await text(".export-sheet .sheet-header > span")) === "导出脱敏文件 (3 份)", "导出窗口标题正确");
verify((await text(".export-sheet .sheet-footer .btn")) === "去文档还原演示", "导出窗口按钮为「去文档还原演示」");
await layout("导出窗口");
await shot("09-导出窗口", [".export-sheet .sheet-header > span", ".export-sheet .sheet-footer .btn"]);
await p.fill("css:.export-sheet input[type=password]", "demo-123456");
await p.evaluate(() => { window.__WUMING_MOCK_EXPORT_STEP_MS__ = 1500; });
await p.click(id("export-confirm-btn"));
await p.click(id("export-cancel-btn"));
await toastHas("已取消导出，未保留未完成的临时产物");
verify(true, "取消导出：提示正确");
await layout("取消导出");
await shot("10-取消导出", [".toast"]);

// 6. 去还原演示，取消还原导出
if (!(await p.evaluate(() => Boolean(document.querySelector(".export-sheet"))))) await p.click(exportBtn);
await p.click('role:button[name="去文档还原演示"]');
await wait(() => document.querySelector('[data-tour="nav-restore"]')?.classList.contains("active"));
await wait(() => document.querySelectorAll(".queue-item").length > 0);
verify((await tabs()).includes("文档还原"), `还原页有稿件：顶部为「${await tabs()}」`);
await layout("还原页有稿件");
await shot("11-还原页-有稿件", [".segmented"]);
// 演示稿里有一处疑似改写，先确认再导出
await p.click('role:button[name="全部文档一键确认"]');
await wait(() => !document.querySelector('[data-testid="restore-batch-export-btn"]').disabled);
verify((await text('[data-testid="restore-batch-export-btn"]')) === "批量导出还原终稿 (3 份)", "多份还原稿仍写「批量导出还原终稿 (3 份)」");
await p.click(id("restore-batch-export-btn"));
await p.click(id("restore-export-confirm-btn"));
await p.click('css:[data-testid="restore-export-sheet"] .btn:has-text("取消") >> nth=0');
await toastHas("已取消还原导出，未保留未完成的临时产物");
verify(true, "取消还原导出：提示正确");
await layout("取消还原导出");
await shot("12-取消还原导出", [".toast"]);

// 7. 设置说明
await reset();
await p.click(id("settings-btn"));
await p.click(id("settings-nav-security"));
await p.evaluate(() => document.querySelector('[data-testid="mapping-history-storage-setting"]').scrollIntoView());
verify((await text('[data-testid="mapping-history-storage-setting"] .setting-desc')).startsWith("粘贴的文字点「复制当前份」后"), "设置：还原记录说明正确");
verify((await text('[data-testid="post-export-audit-setting"] .setting-desc')).startsWith("脱敏文件导出后"), "设置：自检说明正确");
await shot("13-设置", ['[data-testid="mapping-history-storage-setting"] .setting-desc', '[data-testid="post-export-audit-setting"] .setting-desc']);

// 8. 深色和窄窗口
await p.cdp("Emulation.setDeviceMetricsOverride", { width: 1060, height: 680, deviceScaleFactor: 2, mobile: false });
await reset("dark");
await openGuide();
await layout("1060×680 深色，引导第 1 步");
await shot("14-深色窄窗-引导", [".guide-desc", ".segmented"]);
await p.click(id("onboarding-skip"));

// 9. 整页没有旧入口名
const old = await p.evaluate(() => document.body.innerText.match(/批量脱敏|批量还原/g));
verify(!old, "页面没有旧入口名");
console.log(`通过 ${pass}，失败 ${fail}`);
if (fail) throw Error(`有 ${fail} 项失败`);
