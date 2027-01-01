// 反馈 #132–#139 方案 B 真实交互验收（1280×768 视口 + 红虚线数字标注截图）
// 用法：启动 Vite 于 127.0.0.1:49692，然后执行 ego-browser nodejs < e2e/verify-feedback-132-139.ego.mjs
const fs = await import("node:fs");
const shotDir = "/tmp/redaction-feedback-20270101/screenshots";
fs.mkdirSync(shotDir, { recursive: true });

const SPACE = "悟鸣脱敏反馈 132-139 实证验收";
const spaces = await listTaskSpaces();
const existing = spaces.find((s) => s.name === SPACE);
const task = existing
  ? (existing.ownership === "agentFinished" ? await claimTaskSpace(SPACE)
     : existing.ownership === "agentDelegatedToUser" ? await takeOverTaskSpace(SPACE)
     : await useTaskSpace(SPACE))
  : await createTaskSpace(SPACE);

const p = task.page("p1");
const failures = [];
const results = [];
const verify = (cond, label) => {
  results.push({ pass: Boolean(cond), label });
  console.log(cond ? "PASS" : "FAIL", label);
  if (!cond) failures.push(label);
};

const wait = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 6000 });
const id = (k) => `[data-testid="${k}"]`;

const shot = async (file, targets = []) => {
  await p.evaluate((selectors) => {
    document.querySelectorAll("[data-qa-overlay]").forEach((el) => el.remove());
    selectors.forEach((item, i) => {
      const sel = typeof item === "string" ? item : item.sel;
      const pos = typeof item === "string" ? "tl" : (item.pos || "tl");
      const el = document.querySelector(sel);
      if (!el) throw Error("截图缺少标注目标: " + sel);
      const r = el.getBoundingClientRect();
      const mark = document.createElement("div");
      mark.dataset.qaOverlay = "1";
      mark.style.cssText =
        "position:fixed;z-index:2147483647;border:2px dashed #dc2626;border-radius:10px;pointer-events:none;box-sizing:border-box";
      const left = Math.max(2, r.left - 4);
      const top = Math.max(2, r.top - 4);
      Object.assign(mark.style, {
        left: left + "px",
        top: top + "px",
        width: Math.min(window.innerWidth - left - 2, r.width + 8) + "px",
        height: Math.min(window.innerHeight - top - 2, r.height + 8) + "px",
      });
      const badge = document.createElement("div");
      badge.style.cssText =
        "position:absolute;background:#dc2626;color:#fff;width:22px;height:22px;border-radius:50%;text-align:center;font:700 13px/22px Arial,sans-serif;box-shadow:0 0 0 2px #fff;";
      if (pos === "tr") {
        badge.style.top = "-14px";
        badge.style.right = "-8px";
      } else if (pos === "bl") {
        badge.style.bottom = "-14px";
        badge.style.left = "-8px";
      } else if (pos === "br") {
        badge.style.bottom = "-14px";
        badge.style.right = "-8px";
      } else {
        badge.style.top = "-14px";
        badge.style.left = "-8px";
      }
      badge.innerText = String(i + 1);
      mark.append(badge);
      document.body.append(mark);
    });
  }, targets);
  try {
    await p.screenshot({ path: `${shotDir}/${file}` });
  } finally {
    await p.evaluate(() => document.querySelectorAll("[data-qa-overlay]").forEach((el) => el.remove()));
  }
};

await p.cdp("Emulation.setDeviceMetricsOverride", {
  width: 1280,
  height: 768,
  deviceScaleFactor: 1,
  mobile: false,
});

const resetApp = async (extraSettings = {}) => {
  await p.goto("http://127.0.0.1:49692/");
  await p.evaluate((extra) => {
    localStorage.clear();
    localStorage.setItem(
      "wuming_redaction_settings_v1",
      JSON.stringify({
        version: 1,
        acceptedDisclaimerVersion: 1,
        onboardingCompleted: true,
        autoCheckUpdates: false,
        highlightRestored: true,
        appendGuardPrompt: false,
        themeMode: "light",
        mappingHistoryStorage: "memory_only",
        ...extra,
      })
    );
    localStorage.setItem("wuming_redaction_mock_wmaps_v1", "[]");
  }, extraSettings);
  await p.reload();
  await p.evaluate(() => {
    window.__mockClipboardText = "";
    window.__copiedTexts = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => window.__mockClipboardText,
        writeText: async (s) => {
          window.__copiedTexts.push(s);
          window.__mockClipboardText = s;
        },
      },
    });
  });
};

// ========== 1. #132 新手引导 1/3、2/3、3/3 ==========
await resetApp();
await p.click(id("help-menu-btn"));
await p.click(id("onboarding-open-btn"));
await wait(() => document.querySelector('[data-testid="onboarding-step"]')?.textContent === "1/3");
const step1Text = await p.evaluate(() => document.querySelector('[data-testid="onboarding-card"]')?.textContent || "");
verify(step1Text.includes("左侧框") && step1Text.includes("离线"), "132-1：步骤 1/3 指向左侧框并保留离线说明");
await shot("01-onboarding-step1.png", [
  { sel: '[data-tour="import"]', pos: "tl" },
  { sel: '[data-testid="onboarding-card"]', pos: "tr" },
]);

await p.click(id("onboarding-next"));
await wait(() => document.querySelector('[data-testid="onboarding-step"]')?.textContent === "2/3");
const step2Text = await p.evaluate(() => document.querySelector('[data-testid="onboarding-card"]')?.textContent || "");
verify(
  step2Text.includes("左侧导出") && step2Text.includes("原文件不动") && step2Text.includes("可能有漏") && step2Text.includes("口令要记住"),
  "132-2：步骤 2/3 包含左侧导出且保留关键安全事实"
);
await shot("02-onboarding-step2.png", [
  { sel: '[data-tour="export"]', pos: "tl" },
  { sel: '[data-testid="onboarding-card"]', pos: "tr" },
]);

await p.click(id("onboarding-next"));
await wait(() => document.querySelector('[data-testid="onboarding-step"]')?.textContent === "3/3");
const step3Geometry = await p.evaluate(() => {
  const spot = document.querySelector('[data-testid="onboarding-spotlight"]')?.getBoundingClientRect();
  const restoreBtn = document.querySelector('[data-tour="nav-restore"]')?.getBoundingClientRect();
  const navTabs = document.querySelector('[data-tour="nav-tabs"]')?.getBoundingClientRect();
  if (!spot || !restoreBtn || !navTabs) return null;
  return {
    spotWidth: Math.round(spot.width),
    restoreWidth: Math.round(restoreBtn.width),
    navWidth: Math.round(navTabs.width),
    coversOnlyRestore: spot.left >= restoreBtn.left - 12 && spot.width < navTabs.width - 40,
  };
});
verify(Boolean(step3Geometry?.coversOnlyRestore), `132-3：步骤 3/3 精准仅框住「文档还原」(${JSON.stringify(step3Geometry)})`);
await shot("03-onboarding-step3.png", [
  { sel: '[data-tour="nav-restore"]', pos: "tr" },
  { sel: '[data-testid="onboarding-card"]', pos: "br" },
]);
await p.click(id("onboarding-next"));

// ========== 2. #134 文档还原空态页 ==========
await p.click('[data-tour="nav-restore"]');
await wait(() => Boolean(document.querySelector('[data-testid="restore-empty-workspace-box"]')));
const emptyCheck = await p.evaluate(() => ({
  hasEmptyBox: Boolean(document.querySelector('[data-testid="restore-empty-workspace-box"]')),
  hasKeyBtn: Boolean(document.querySelector('[data-testid="restore-import-key-btn"]')),
  hasPasteBtn: Boolean(document.querySelector('[data-testid="restore-empty-paste-btn"]')),
  hasMerged: Boolean(document.querySelector(".batch-shell-empty-merged")),
}));
verify(
  emptyCheck.hasEmptyBox && !emptyCheck.hasKeyBtn && emptyCheck.hasPasteBtn && emptyCheck.hasMerged,
  "134：文档还原空态使用居中导入卡且隐藏顶栏「选择钥匙」"
);
await shot("04-restore-empty.png", [
  { sel: '[data-testid="restore-empty-workspace-box"]', pos: "tl" },
  { sel: '[data-testid="restore-empty-add-files-btn"]', pos: "bl" },
  { sel: '[data-testid="restore-empty-paste-btn"]', pos: "br" },
]);

// ========== 3. #135 仿真模式全命中 + 缺失项提示 + #133 导出保存闭环 ==========
await resetApp();
await p.click('role:button[name="+ 空白"]');
await p.click(id("mode-btn-synthetic"));
await p.fill(
  id("redact-source-textarea"),
  "甲方：华东能源集团有限公司，联系人：李明华，电话：13812345678，邮箱：liminghua@huadong-energy.cn。"
);
await wait(() => {
  const txt = document.querySelector(".preview-surface")?.textContent || "";
  return (
    txt.includes("甲方：") &&
    !txt.includes("华东能源集团有限公司") &&
    !txt.includes("李明华") &&
    !txt.includes("13812345678")
  );
});
const synthRedactedText = await p.evaluate(() => document.querySelector(".preview-surface")?.textContent || "");

// 切到文档还原（确认不再偷塞演示稿）
await p.click('[data-tour="nav-restore"]');
await wait(() => Boolean(document.querySelector('[data-testid="restore-empty-workspace-box"]')));
verify(true, "134/137：切到文档还原时保持干净空态，不再静默偷塞演示稿");

// 点击空态「粘贴文本」直接用脱敏稿模拟 AI 返回稿（全部钥匙项命中）
await p.evaluate((t) => { window.__mockClipboardText = t; }, synthRedactedText);
await p.click(id("restore-empty-paste-btn"));
await wait(() => Boolean(document.querySelector('button[data-testid="restore-import-key-btn"]')));
// 点「用本次脱敏」载入钥匙
await p.click('role:button[name*="用本次脱敏"]');
await wait(() => (document.querySelector(".preview-surface")?.textContent || "").includes("华东能源集团有限公司"));

const synthFullState = await p.evaluate(() => {
  const bar = document.querySelector('[data-testid="restore-status"]');
  const legend = document.querySelector('[data-testid="restore-legend"]')?.textContent || "";
  const exportBtn = document.querySelector('[data-testid="restore-batch-export-btn"]');
  const saveAsBtn = document.querySelector('[data-testid="restore-save-as-btn"]');
  return {
    barClass: bar?.className || "",
    barText: bar?.textContent || "",
    legend,
    exportLabel: exportBtn?.textContent?.trim() || "",
    exportDisabled: exportBtn?.disabled ?? true,
    hasSaveAs: Boolean(saveAsBtn && !saveAsBtn.disabled),
  };
});
verify(
  synthFullState.barClass.includes("info") &&
    synthFullState.barText.includes("钥匙中全部") &&
    synthFullState.barText.includes("均已命中") &&
    !synthFullState.barText.includes("未还原处数未知") &&
    !synthFullState.legend.includes("未还原处数未知"),
  `135-1：仿真全命中显示平和 info 定心提示且无「未还原处数未知」(${synthFullState.barText})`
);
verify(
  synthFullState.exportLabel === "导出还原终稿" && !synthFullState.exportDisabled && synthFullState.hasSaveAs,
  `133-1：单份显示「导出还原终稿」且右栏提供可用「另存为…」(${synthFullState.exportLabel})`
);
await shot("05-restore-synthetic-full.png", [
  { sel: '[data-testid="restore-status"]', pos: "tl" },
  { sel: '[data-testid="restore-batch-export-btn"]', pos: "tl" },
  { sel: '[data-testid="restore-legend"]', pos: "tl" },
  { sel: '[data-testid="restore-save-as-btn"]', pos: "tr" },
]);

// #133-2：点击左栏「导出还原终稿」弹出 RestoreExportSheet，校验 1280x768 吸底「立即保存」完全可见并能保存成功
await p.click(id("restore-batch-export-btn"));
await wait(() => Boolean(document.querySelector('[data-testid="restore-export-sheet"]')));
const exportSheetBounds = await p.evaluate(() => {
  const sheet = document.querySelector('[data-testid="restore-export-sheet"]')?.getBoundingClientRect();
  const confirmBtn = document.querySelector('[data-testid="restore-export-confirm-btn"]')?.getBoundingClientRect();
  const dirBox = document.querySelector('[data-testid="restore-export-dir-box"]')?.getBoundingClientRect();
  return sheet && confirmBtn && dirBox
    ? {
        sheetBottom: Math.round(sheet.bottom),
        confirmBottom: Math.round(confirmBtn.bottom),
        confirmVisible: confirmBtn.top >= 0 && confirmBtn.bottom <= window.innerHeight && confirmBtn.width > 60,
        confirmText: document.querySelector('[data-testid="restore-export-confirm-btn"]')?.textContent?.trim(),
      }
    : null;
});
verify(
  Boolean(exportSheetBounds?.confirmVisible && exportSheetBounds.confirmText === "立即保存"),
  `133-2：1280x768 下还原导出确认窗吸底「立即保存」按钮清晰可见 (${JSON.stringify(exportSheetBounds)})`
);
await shot("06-restore-export-sheet-1280x768.png", [
  { sel: '[data-testid="restore-export-status-banner"]', pos: "tl" },
  { sel: '[data-testid="restore-export-dir-box"]', pos: "tl" },
  { sel: '[data-testid="restore-export-confirm-btn"]', pos: "tr" },
]);
await p.click(id("restore-export-confirm-btn"));
await wait(() => !document.querySelector('[data-testid="restore-export-sheet"]'));
await wait(() => (document.querySelector(".toast")?.textContent || "").includes("已导出"));
verify(true, "133-3：点击「立即保存」成功导出并关闭弹窗");

// #135-2：删掉其中一项，验证仿真缺失项时标黄并可直达「查看未出现项」
const partialSynth = synthRedactedText.slice(0, Math.floor(synthRedactedText.length / 2));
await p.fill(id("restore-ai-textarea"), partialSynth);
await wait(() => Boolean(document.querySelector('[data-testid="restore-view-missing-btn"]')));
const synthMissingText = await p.evaluate(() => document.querySelector('[data-testid="restore-status"]')?.textContent || "");
verify(synthMissingText.includes("未在稿件中出现"), `135-2：缺失项时标黄提示并提供直达查看按钮 (${synthMissingText})`);
await shot("07-restore-synthetic-missing.png", [
  { sel: '[data-testid="restore-status"]', pos: "tl" },
  { sel: '[data-testid="restore-view-missing-btn"]', pos: "tr" },
]);

// ========== 4. #137 不可逆掩码防线（零假冲突） ==========
await resetApp();
await p.click(id("load-sample-docs-btn"));
await wait(() => document.querySelectorAll(".queue-item").length === 4);
await p.click(id("mode-btn-mask"));
await wait(() => (document.querySelector(".preview-surface")?.textContent || "").includes("*"));
await p.click('[data-tour="nav-restore"]');
await wait(() => Boolean(document.querySelector('[data-testid="restore-empty-workspace-box"]')));
const noConflictBeforeDemo = await p.evaluate(() => !document.querySelector('[data-testid="restore-conflict"]'));
await p.click(id("restore-empty-load-demo-btn"));
await wait(() => (document.querySelector(".toast")?.textContent || "").includes("不可逆掩码"));
const maskGuardState = await p.evaluate(() => ({
  toast: document.querySelector(".toast")?.textContent || "",
  hasConflict: Boolean(document.querySelector('[data-testid="restore-conflict"]')),
  queueCount: document.querySelectorAll(".queue-item").length,
}));
verify(
  noConflictBeforeDemo && !maskGuardState.hasConflict && maskGuardState.queueCount === 0 && maskGuardState.toast.includes("不可逆掩码"),
  `137：不可逆掩码模式切还原零假冲突，点演示稿给出清晰不可逆提示 (${maskGuardState.toast})`
);
await shot("08-mask-mode-guard.png", [
  { sel: '[data-testid="restore-empty-workspace-box"]', pos: "tl" },
  { sel: ".toast", pos: "tr" },
]);

// ========== 5. #136/#138 剪贴板入口统一收口至全功能主工作区 ==========
await resetApp();
await p.evaluate(() => {
  window.__mockClipboardText = "请把华东能源集团有限公司联系人李明华（13812345678）的预算 4850 万元汇总一下。";
});
const topbarHasDup = await p.evaluate(() => Boolean(document.querySelector('[data-testid="quick-clipboard-btn"]')));
verify(!topbarHasDup, "136/138-1：顶栏已移除重复「剪贴板速脱」小弹窗入口");
await p.click(id("quick-paste-redact-btn"));
await wait(() => (document.querySelector(".queue-item-name")?.textContent || "").includes("剪贴板文本_"));
await wait(() => (document.querySelector(".preview-surface")?.textContent || "").includes("〔"));
const clipUnified = await p.evaluate(() => ({
  docName: document.querySelector(".queue-item-name")?.textContent?.trim() || "",
  hasRuleBar: Boolean(document.querySelector(".rule-bar")),
  hasQuickModal: Boolean(document.querySelector('[data-testid="quick-clipboard-sheet"]')),
  preview: document.querySelector(".preview-surface")?.textContent || "",
}));
verify(
  clipUnified.docName.startsWith("剪贴板文本_") && clipUnified.hasRuleBar && !clipUnified.hasQuickModal,
  `136/138-2：点击「从剪贴板新建」直接进入全功能主工作区并实时脱敏 (${clipUnified.docName})`
);
await shot("09-clipboard-unified-workspace.png", [
  { sel: ".titlebar-right", pos: "tr" },
  { sel: '[data-testid="quick-paste-redact-btn"]', pos: "tl" },
  { sel: ".queue-item.active", pos: "bl" },
  { sel: ".rule-bar", pos: "tl" },
]);

await task.finish({ keep: [] });

console.log(JSON.stringify({ total: results.length, passed: results.filter((r) => r.pass).length, failures }, null, 2));
if (failures.length > 0) {
  throw new Error("验收失败: " + failures.join(" | "));
}
