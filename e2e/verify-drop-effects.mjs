// 端到端验证：文件拖入解压特效（9 款无损样式、偏好设置实时试播、深浅双主题、文档脱敏/还原投放区触发、关闭状态持久化）
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1471);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261222-drop-effects")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";

const EXPECTED_FEATURED_ORDER = [
  "redact-swipe",
  "ink-stamp",
  "vault-shield",
  "mechanical-caps",
  "off",
];

const EXPECTED_MORE_ORDER = [
  "privacy-scan",
  "ink-ripple",
  "magnetic-vortex",
  "bubble-pop",
  "paper-confetti",
];

fs.mkdirSync(OUT_DIR, { recursive: true });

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

async function openApp({ width = 1280, height = 840, colorScheme = "light" } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(
    ([sKey]) => {
      if (!localStorage.getItem(sKey)) {
        localStorage.setItem(
          sKey,
          JSON.stringify({
            version: 1,
            acceptedDisclaimerVersion: 1,
            onboardingCompleted: true,
          })
        );
      }
    },
    [SETTINGS_KEY]
  );
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  return { context, page };
}

async function openGeneralSettings(page) {
  await page.click('[data-testid="settings-btn"]');
  await page.waitForSelector('[data-testid="settings-nav-general"]');
  await page.click('[data-testid="settings-nav-general"]');
  await page.waitForSelector('[data-testid="drop-effect-settings"]');
}

async function simulateFileDrop(page, targetSelector, filename, content = "联系人：林志远，预算286.5万元。") {
  await page.evaluate(
    ({ sel, name, text }) => {
      const target = document.querySelector(sel);
      if (!target) throw new Error(`Missing drop target: ${sel}`);
      const rect = target.getBoundingClientRect();
      const dt = new DataTransfer();
      dt.items.add(new File([text], name, { type: "text/plain" }));
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      window.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: cx, clientY: cy }));
      window.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: cx, clientY: cy }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: cx, clientY: cy }));
    },
    { sel: targetSelector, name: filename, text: content }
  );
}

try {
  const { context, page } = await openApp();

  // ==================== 场景 1：默认状态（默认关闭特效）与 9 款样式顺序校验（浅色模式） ====================
  const initialOverlay = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="drop-effect-overlay"]');
    return {
      enabled: el?.getAttribute("data-enabled"),
      style: el?.getAttribute("data-style"),
      sound: el?.getAttribute("data-sound"),
      triggers: el?.getAttribute("data-trigger-count"),
    };
  });
  assert.equal(initialOverlay.enabled, "false", "默认应关闭文件拖入特效（极简免打扰）");
  assert.equal(initialOverlay.style, "redact-swipe", "默认样式应为脱敏划抹");
  assert.equal(initialOverlay.sound, "false", "默认应关闭微音效");
  assert.equal(initialOverlay.triggers, "0");

  await openGeneralSettings(page);

  const settingsInfo = await page.evaluate(() => {
    const opts = Array.from(document.querySelectorAll('[data-testid="drop-effect-style-grid"] [role="radio"]'));
    return {
      ids: opts.map((el) => el.getAttribute("data-testid")?.replace("drop-effect-style-", "")),
      html: document.querySelector('[data-testid="drop-effect-settings"]')?.textContent ?? "",
      enabledChecked: document.querySelector('[data-testid="drop-effect-enabled-toggle"]')?.checked,
      soundChecked: document.querySelector('[data-testid="drop-effect-sound-toggle"]')?.checked,
    };
  });
  assert.deepEqual(settingsInfo.ids, EXPECTED_FEATURED_ORDER, "主推 4+关闭 顺序必须与确认方案一致");
  await page.click('[data-testid="drop-effect-more-toggle"]');
  await page.waitForSelector('[data-testid="drop-effect-more-grid"]');
  const moreIds = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="drop-effect-more-grid"] [role="radio"]'))
      .map((el) => el.getAttribute("data-testid")?.replace("drop-effect-style-", ""))
  );
  assert.deepEqual(moreIds, EXPECTED_MORE_ORDER, "更多趣味风格 5 套顺序必须与确认方案一致");
  await page.click('[data-testid="drop-effect-more-toggle"]');
  assert.equal(settingsInfo.html.includes("碎纸机"), false, "正式设置中不得出现已移除的碎纸机");
  assert.equal(settingsInfo.html.includes("shredder"), false, "正式设置中不得出现 shredder");
  assert.equal(settingsInfo.enabledChecked, false);
  assert.equal(settingsInfo.soundChecked, false);

  // 手动开启特效后测试实时试播与文件拖入触发
  await page.click('[data-testid="drop-effect-enabled-toggle"]');
  await page.waitForTimeout(100);
  await page.click('[data-testid="drop-effect-preview-btn"]');
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(OUT_DIR, "01-settings-general-light.png") });

  // ==================== 场景 2：深色模式切换 + 护盾落锁 + 试播 + 重载持久化 ====================
  await page.click('[data-testid="theme-mode-dark"]');
  await page.click('[data-testid="drop-effect-style-vault-shield"]');
  await page.click('[data-testid="drop-effect-preview-batch-btn"]');
  await page.waitForTimeout(320);

  const previewCanvasMetrics = await page.evaluate(() => {
    const c = document.querySelector('[data-testid="drop-effect-preview-strip"] canvas');
    const r = c?.getBoundingClientRect();
    return { width: Math.round(r?.width ?? 0), height: Math.round(r?.height ?? 0) };
  });
  assert.ok(previewCanvasMetrics.width > 200 && previewCanvasMetrics.height >= 70, "预览画布尺寸应有效");
  await page.screenshot({ path: path.join(OUT_DIR, "02-settings-dark-preview.png") });

  // Close settings, reload, verify persistence
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  await page.reload({ waitUntil: "networkidle" });
  const afterReload = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="drop-effect-overlay"]');
    return {
      theme: document.documentElement.getAttribute("data-theme"),
      enabled: el?.getAttribute("data-enabled"),
      style: el?.getAttribute("data-style"),
    };
  });
  assert.equal(afterReload.theme, "dark", "深色主题应持久化");
  assert.equal(afterReload.enabled, "true", "特效开关应持久化");
  assert.equal(afterReload.style, "vault-shield", "护盾落锁样式应持久化");

  // ==================== 场景 3：切回浅色模式，在「文档脱敏」拖入触发脱敏划抹与护盾落锁 ====================
  await openGeneralSettings(page);
  await page.click('[data-testid="theme-mode-light"]');
  await page.click('[data-testid="drop-effect-style-redact-swipe"]');
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);

  await simulateFileDrop(page, '[data-tour="import"]', "2026年度合作协议.txt");
  await page.waitForTimeout(220);
  const swipeState = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="drop-effect-overlay"]');
    return {
      triggers: Number(el?.getAttribute("data-trigger-count") ?? "0"),
      lastStyle: el?.getAttribute("data-last-style"),
      lastCount: el?.getAttribute("data-last-count"),
    };
  });
  assert.equal(swipeState.triggers, 1);
  assert.equal(swipeState.lastStyle, "redact-swipe");
  assert.equal(swipeState.lastCount, "1");
  await page.screenshot({ path: path.join(OUT_DIR, "03-redact-drop-swipe.png") });

  await page.waitForTimeout(760);
  await openGeneralSettings(page);
  await page.click('[data-testid="drop-effect-style-vault-shield"]');
  await page.keyboard.press("Escape");
  await page.waitForTimeout(180);

  await simulateFileDrop(page, '[data-tour="import"]', "华东项目补充说明.txt");
  await page.waitForTimeout(340);
  const shieldState = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="drop-effect-overlay"]');
    return {
      triggers: Number(el?.getAttribute("data-trigger-count") ?? "0"),
      lastStyle: el?.getAttribute("data-last-style"),
    };
  });
  assert.equal(shieldState.triggers, 2);
  assert.equal(shieldState.lastStyle, "vault-shield");
  await page.screenshot({ path: path.join(OUT_DIR, "04-redact-drop-shield.png") });

  // ==================== 场景 4：切到「文档还原」投放区拖入触发 ====================
  await page.waitForTimeout(680);
  await page.click('.seg-btn:has-text("文档还原")');
  await page.waitForSelector('[data-testid="restore-dropzone"]');
  await simulateFileDrop(page, '[data-testid="restore-dropzone"]', "AI返回稿.txt", "甲方：〔单01〕，负责人：〔人01〕。");
  await page.waitForTimeout(340);
  const restoreState = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="drop-effect-overlay"]');
    return {
      triggers: Number(el?.getAttribute("data-trigger-count") ?? "0"),
      lastStyle: el?.getAttribute("data-last-style"),
    };
  });
  assert.equal(restoreState.triggers, 3, "文档还原投放区拖入应触发特效");
  assert.equal(restoreState.lastStyle, "vault-shield");
  await page.screenshot({ path: path.join(OUT_DIR, "05-restore-drop-effect.png") });

  // ==================== 场景 5：关闭特效 + 开启微音效开关 + 校验不触发 & 持久化 ====================
  await page.waitForTimeout(680);
  await openGeneralSettings(page);
  await page.click('[data-testid="drop-effect-sound-toggle"]');
  await page.click('[data-testid="drop-effect-enabled-toggle"]');
  await page.waitForTimeout(160);
  await page.screenshot({ path: path.join(OUT_DIR, "06-settings-disabled-state.png") });

  await page.keyboard.press("Escape");
  await page.waitForTimeout(160);
  await simulateFileDrop(page, '[data-testid="restore-dropzone"]', "关闭态测试.txt", "测试内容");
  await page.waitForTimeout(200);
  const disabledState = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="drop-effect-overlay"]');
    return {
      enabled: el?.getAttribute("data-enabled"),
      sound: el?.getAttribute("data-sound"),
      triggers: Number(el?.getAttribute("data-trigger-count") ?? "0"),
    };
  });
  assert.equal(disabledState.enabled, "false");
  assert.equal(disabledState.sound, "true");
  assert.equal(disabledState.triggers, 3, "关闭特效后拖入不应再触发 Canvas 特效");

  // Reload and confirm disabled state persists
  await page.reload({ waitUntil: "networkidle" });
  const persistedDisabled = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="drop-effect-overlay"]');
    return {
      enabled: el?.getAttribute("data-enabled"),
      sound: el?.getAttribute("data-sound"),
    };
  });
  assert.equal(persistedDisabled.enabled, "false");
  assert.equal(persistedDisabled.sound, "true");

  await context.close();
  assert.deepEqual(errors, [], `存在控制台或页面错误: ${errors.join("\n")}`);
  console.log("PASS: e2e/verify-drop-effects.mjs (all 5 scenarios, 6 screenshots)");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
