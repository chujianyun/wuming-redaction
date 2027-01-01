// 硬件配置自动检测与离线模型动态推荐 E2E 验证
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { outDir } from "./helpers.mjs";

const PORT = Number(process.env.E2E_PORT || 1441);
const OUT_DIR = path.resolve(
  process.env.SCREENSHOT_DIR || outDir("20261217-hardware-model-recommendation")
);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SETTINGS_KEY = "wuming_redaction_settings_v1";
const MODELS_KEY = "wuming_redaction_models_v1";
const BASE_SETTINGS = { version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true };
fs.mkdirSync(OUT_DIR, { recursive: true });

const vite = spawn("node_modules/.bin/vite", [
  "--host",
  "127.0.0.1",
  "--port",
  String(PORT),
  "--strictPort",
]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.stderr.on("data", (b) => {
    const s = b.toString();
    if (s.includes("Error")) reject(new Error(s));
  });
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});

const browser = await chromium.launch({ executablePath: CHROME_PATH });
const pageErrors = [];

async function openSettingsWithHardware(mockHardware, extraSettings = {}, modelsOverride = null) {
  const context = await browser.newContext({ viewport: { width: 1320, height: 840 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.addInitScript(
    ([settingsKey, settingsVal, modelsKey, modelsVal, hw]) => {
      localStorage.setItem(settingsKey, settingsVal);
      if (modelsVal) {
        localStorage.setItem(modelsKey, modelsVal);
      } else {
        localStorage.removeItem(modelsKey);
      }
      window.__WREDACTION_MOCK_HARDWARE__ = hw;
    },
    [
      SETTINGS_KEY,
      JSON.stringify({ ...BASE_SETTINGS, ...extraSettings }),
      MODELS_KEY,
      modelsOverride ? JSON.stringify(modelsOverride) : null,
      mockHardware,
    ]
  );

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  await page.locator(".titlebar-right button", { hasText: "设置" }).click();
  await page.getByTestId("device-profile-summary").waitFor({ state: "visible" });
  await page.waitForTimeout(150);
  return { context, page };
}

const shot = (page, file) => page.screenshot({ path: path.join(OUT_DIR, file) });

try {
  // 1. 16 GB 主流电脑（8 核，50 GB 磁盘）
  {
    const { context, page } = await openSettingsWithHardware({
      os: "macos",
      arch: "aarch64",
      gpuAvailable: true,
      gpuName: "Apple M2",
      activeSummary: "Apple M2 · Metal / CoreML 优先（自动回退 CPU）",
      totalRamMb: 16384,
      availableRamMb: 8192,
      cpuCores: 8,
      availableDiskMb: 51200,
    });
    const summary = await page.getByTestId("device-profile-summary").innerText();
    assert.ok(summary.includes("16 GB 内存"), `expected 16 GB in summary, got: ${summary}`);
    assert.ok(summary.includes("8 核"), `expected 8 核 in summary, got: ${summary}`);
    assert.ok(summary.includes("50 GB"), `expected 50 GB in summary, got: ${summary}`);

    assert.equal(await page.getByTestId("model-fit-badge-uie").innerText(), "推荐本机");
    assert.equal(await page.getByTestId("model-fit-badge-lfm25").innerText(), "推荐本机");
    assert.equal(await page.getByTestId("model-fit-hint-uie").count(), 0);
    await page.getByTestId("model-card-lfm25").scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    await shot(page, "01-mainstream-16gb-recommended.png");
    await context.close();
  }

  // 2. 8 GB 办公本（4 核，3 GB 可用内存，20 GB 磁盘）+ 二次确认
  {
    const { context, page } = await openSettingsWithHardware({
      os: "windows",
      arch: "x86_64",
      gpuAvailable: true,
      gpuName: "DirectML",
      onnxProviderChain: ["directml", "cpu"],
      ggufProviderChain: ["directml", "cpu"],
      activeSummary: "DirectML 优先（实际以显卡/核显为准，自动回退 CPU）",
      totalRamMb: 8192,
      availableRamMb: 3072,
      cpuCores: 4,
      availableDiskMb: 20480,
    });
    const summary = await page.getByTestId("device-profile-summary").innerText();
    assert.ok(summary.includes("8.0 GB 内存"), `expected 8.0 GB in summary, got: ${summary}`);

    assert.equal(await page.getByTestId("model-fit-badge-uie").innerText(), "可用 · 略慢");
    assert.equal(await page.getByTestId("model-fit-badge-lfm25").innerText(), "暂不推荐");
    assert.ok(await page.getByTestId("model-fit-hint-lfm25").isVisible());

    // 点击「暂不推荐」模型的下载按钮应展开二次确认，而非立即开始下载
    await page.getByTestId("model-download-btn-lfm25").click();
    await page.getByTestId("model-download-confirm-lfm25").waitFor({ state: "visible" });
    assert.equal(await page.getByTestId("model-progress-lfm25").count(), 0);
    await page.getByTestId("model-download-confirm-lfm25").scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    await shot(page, "02-office-8gb-confirm-download.png");
    await context.close();
  }

  // 3. 磁盘空间不足（16 GB 内存，仅 120 MB 磁盘）
  {
    const { context, page } = await openSettingsWithHardware({
      os: "macos",
      arch: "aarch64",
      gpuAvailable: true,
      gpuName: "Apple M2",
      totalRamMb: 16384,
      availableRamMb: 8192,
      cpuCores: 8,
      availableDiskMb: 120,
    });
    assert.equal(await page.getByTestId("model-fit-badge-uie").innerText(), "空间不足");
    assert.equal(await page.getByTestId("model-fit-badge-lfm25").innerText(), "空间不足");
    assert.equal(await page.getByTestId("model-download-btn-uie").isDisabled(), true);
    assert.equal(await page.getByTestId("model-download-btn-lfm25").isDisabled(), true);
    assert.equal((await page.getByTestId("model-download-btn-uie").innerText()).trim(), "空间不足");
    await page.getByTestId("model-card-lfm25").scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    await shot(page, "03-insufficient-disk-blocked.png");
    await context.close();
  }

  // 4. 多选融合开启 2 个神经网络模型 -> 内存叠加提醒
  {
    const { context, page } = await openSettingsWithHardware(
      {
        os: "macos",
        arch: "aarch64",
        gpuAvailable: true,
        gpuName: "Apple M2",
        totalRamMb: 16384,
        availableRamMb: 8192,
        cpuCores: 8,
        availableDiskMb: 51200,
      },
      {
        modelSelectMode: "multi",
        enabledModelIds: ["astrlink", "uie", "lfm25"],
      }
    );
    await page.getByTestId("model-download-btn-uie").click();
    await page.getByTestId("model-verify-badge-uie").waitFor({ state: "visible", timeout: 8000 });
    await page.getByTestId("model-download-btn-lfm25").click();
    await page.getByTestId("model-verify-badge-lfm25").waitFor({ state: "visible", timeout: 8000 });
    await page.getByTestId("model-enable-uie").check();
    await page.getByTestId("model-enable-lfm25").check();
    const warn = await page.getByTestId("memory-budget-warning").innerText();
    assert.ok(warn.includes("同时开启多个"), `expected multi-model warning, got: ${warn}`);
    await page.getByTestId("memory-budget-warning").scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    await shot(page, "04-multi-model-memory-warning.png");
    await context.close();
  }

  assert.equal(pageErrors.length, 0, `unexpected page errors: ${pageErrors.join("\n")}`);
  console.log("PASS: verify-model-fit (4 scenarios)");
} finally {
  await browser.close();
  vite.kill();
}
