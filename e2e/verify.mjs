import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1425);
const URL = `http://127.0.0.1:${PORT}/`;
const PKG_VERSION = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")).version;
const OUT_DIR = process.env.E2E_SCREENSHOT_DIR || path.resolve("e2e/screenshots");
const CHROME_PATH =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

fs.mkdirSync(OUT_DIR, { recursive: true });

function startVite() {
  const viteBin = path.resolve(
    "node_modules",
    ".bin",
    process.platform === "win32" ? "vite.cmd" : "vite"
  );
  const proc = spawn(viteBin, ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Vite startup timeout")), 15000);
    proc.stdout.on("data", (buf) => {
      if (buf.toString().includes(String(PORT))) {
        clearTimeout(timeout);
        resolve(proc);
      }
    });
    proc.stderr.on("data", (buf) => {
      const msg = buf.toString();
      if (msg.includes("Error")) {
        clearTimeout(timeout);
        reject(new Error(msg));
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Vite exited early with code ${code}`));
    });
  });
}

async function run() {
  const results = [];
  const consoleErrors = [];
  const pageErrors = [];

  const vite = await startVite();
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });
    const context = await browser.newContext({
      viewport: { width: 1320, height: 840 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    async function check(id, name, screenshotFile, fn) {
      const t0 = Date.now();
      await fn();
      const shotPath = path.join(OUT_DIR, screenshotFile);
      await page.screenshot({ path: shotPath, fullPage: false });
      const ms = Date.now() - t0;
      results.push({ id, name, status: "PASS", ms, screenshot: shotPath });
      console.log(`PASS [${id}] ${name} (${ms}ms) -> ${screenshotFile}`);
    }

    // Pre-seed accepted disclaimer & completed onboarding for baseline regression checks (E2E-01..14)
    await page.goto(URL, { waitUntil: "networkidle" });
    await page.evaluate(() => {
      window.localStorage.setItem(
        "wuming_redaction_settings_v1",
        JSON.stringify({
          version: 1,
          acceptedDisclaimerVersion: 1,
          onboardingCompleted: true,
        })
      );
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="queue-empty-actions"]');
    assert.equal(await page.locator(".queue-item").count(), 0, "returning user cold start must open a clean empty workbench");
    assert.ok(await page.locator('[data-testid="quick-paste-redact-btn"]').isVisible(), "empty workbench must show quick paste button");
    await page.locator('[data-testid="load-sample-docs-btn"]').click();
    await page.waitForSelector(".tok");

    await check("E2E-01", "批量脱敏首屏、白名单豁免与金额量词保留", "01-redact-initial.png", async () => {
      const queueCount = await page.locator(".queue-item").count();
      assert.equal(queueCount, 4, "expected 4 seeded docs in queue");
      const previewText = await page.locator(".preview-surface").innerText();
      assert.ok(previewText.includes("国务院"), "whitelisted 国务院 must remain visible");
      assert.ok(previewText.includes("国资委"), "whitelisted 国资委 must remain visible");
      assert.ok(previewText.includes("〔企01〕"), "dict entity must be redacted");
      assert.ok(previewText.includes("〔金01〕 万元") || previewText.includes("〔金01〕万元"), "amount unit must be preserved");
      assert.ok(!previewText.includes("华东能源集团有限公司"), "org name must be redacted");
      assert.ok(await page.locator('[data-testid="disclaimer-trigger-btn"]').isVisible(), "status bar disclaimer entry must be visible");
      assert.ok(await page.locator(".trust-trigger").isVisible(), "offline trust badge must be visible");
    });

    await check("E2E-02", "点击脱敏标记弹出核对气泡 (Token Inspector)", "02-token-inspector.png", async () => {
      await page.locator(".preview-surface .tok", { hasText: "〔企01〕" }).first().click();
      const inspector = page.locator(".token-inspector");
      await inspector.waitFor({ state: "visible" });
      const text = await inspector.innerText();
      assert.ok(text.includes("华东能源集团有限公司"), "inspector should reveal original text");
      assert.ok(text.includes("自定义词库"), "inspector should show source label");
      assert.ok(text.includes("修改词库"), "custom-dict hit should offer in-place dictionary edit");
      assert.ok(text.includes("本次忽略"), "inspector should provide ignore-once action");
    });

    await check("E2E-03", "密级红线拦截提示与默认移出勾选", "03-secret-redline.png", async () => {
      const secretItem = page.locator(".queue-item", { hasText: "2026一季度重点工程纪要.docx" });
      await secretItem.click();
      const banner = page.locator(".secret-banner");
      await banner.waitFor({ state: "visible" });
      const bannerText = await banner.innerText();
      assert.ok(bannerText.includes("内部资料"), "banner should list secret hit");
      assert.ok(bannerText.includes("工作秘密"), "banner should list secret hit");
      const isChecked = await secretItem.locator('input[type="checkbox"]').isChecked();
      assert.equal(isChecked, false, "classified doc must default to unchecked");
    });

    await check("E2E-04", "批量还原受控模糊召回与残留拦截条", "04-restore-fuzzy-gate.png", async () => {
      await page.locator(".seg-btn", { hasText: "批量还原" }).click();
      await page.waitForSelector(".gate-bar");
      const gateText = await page.locator(".gate-bar").innerText();
      assert.ok(gateText.includes("疑似被 AI 改写"), "gate bar must warn on fuzzy token");
      const fuzzyCount = await page.locator(".preview-surface .tok-fuzzy").count();
      assert.equal(fuzzyCount, 1, "expected 1 amber fuzzy token in preview");
      const restoredCount = await page.locator(".preview-surface .tok-restored").count();
      assert.ok(restoredCount >= 5, "expected multiple green restored tokens in preview");
    });

    await check("E2E-05", "人工确认疑似项后不再提示改写", "05-restore-zero-residual.png", async () => {
      await page.locator(".gate-bar button", { hasText: "全部文档一键确认" }).click();
      await page.locator(".gate-bar", { hasText: "已还原" }).waitFor();
      const gateText = await page.locator(".gate-bar").innerText();
      assert.ok(!gateText.includes("疑似"), `gate bar must stop warning: ${gateText}`);
      assert.equal(await page.locator(".preview-surface .tok-fuzzy").count(), 0, "fuzzy tokens in preview must drop to 0");
    });

    await check("E2E-06", "词库可视化列表、快速添加与白名单管理", "06-dict-whitelist.png", async () => {
      const segTexts = await page.locator(".segmented .seg-btn").allInnerTexts();
      assert.equal(segTexts.length, 2, `segmented nav should only have 2 tabs, got: ${JSON.stringify(segTexts)}`);
      assert.ok(
        segTexts[0].includes("批量脱敏") && segTexts[1].includes("批量还原"),
        `unexpected segmented order: ${JSON.stringify(segTexts)}`
      );
      const quickBox = await page.locator('[data-testid="quick-clipboard-btn"]').boundingBox();
      const redactedBox = await page.locator('[data-testid="open-redacted-dir-btn"]').boundingBox();
      const dictBtn = page.locator('[data-testid="dict-tab-btn"]');
      const dictBox = await dictBtn.boundingBox();
      assert.ok(quickBox && redactedBox && dictBox, "titlebar action buttons must be visible");
      assert.ok(
        quickBox.x + quickBox.width <= redactedBox.x + 1 && redactedBox.x + redactedBox.width <= dictBox.x + 1,
        "titlebar action buttons must be ordered: 剪贴板速脱 -> 已脱敏文件 -> 词库"
      );
      await dictBtn.click();
      await page.waitForSelector(".dict-list");
      assert.equal(await dictBtn.getAttribute("aria-pressed"), "true", "dict button should be marked active");
      const beforeRows = await page.locator(".dict-row").count();
      await page.locator('[data-testid="dict-single-add-toggle-btn"]').click();
      await page.fill('input[placeholder*="输入单位全称"]', "华南新能源有限公司");
      await page.fill('input[placeholder*="简称/别称"]', "华南新能");
      await page.locator('[data-testid="dict-single-add-row"] button', { hasText: "添加" }).click();
      const afterRows = await page.locator(".dict-row").count();
      assert.equal(afterRows, beforeRows + 1, "new dictionary group should be added");
      assert.ok((await page.locator(".dict-list").innerText()).includes("华南新能"));
    });

    await check("E2E-07", "偏好设置与离线模型目录诚实展示", "07-settings-models.png", async () => {
      await page.locator(".titlebar-right button", { hasText: "设置" }).click();
      await page.waitForSelector(".settings-sheet");
      const sheetText = await page.locator(".settings-sheet").innerText();
      for (const modelName of [
        "内置启发式基线",
        "中文 RoBERTa-CLUENER NER (INT8)",
        "多语言 BERT-NER (INT8)",
      ]) {
        assert.ok(sheetText.includes(modelName), `settings should list ${modelName}`);
      }
      assert.ok(
        !sheetText.includes("浙大 AIguard-0.6B-PII-Chinese"),
        "unready GGUF placeholder model must be hidden from settings UI"
      );
      assert.ok(!sheetText.includes("39 MB"), "settings must not contain misleading 39 MB ONNX text");
      assert.ok(!sheetText.includes("AstrLink Guard"), "settings must use honest 内置启发式基线 name");
    });

    await check("E2E-08", "完整安全合规与免责声明弹窗", "08-disclaimer-modal.png", async () => {
      await page.locator(".settings-sheet button", { hasText: "完成" }).click();
      await page.locator('[data-testid="disclaimer-trigger-btn"]').click();
      await page.waitForSelector(".sheet");
      const modalText = await page.locator(".sheet").innerText();
      assert.ok(modalText.includes("安全合规与免责声明"));
      assert.ok(modalText.includes("不推荐使用本工具"));
      await page.locator(".sheet button", { hasText: "我已知晓" }).click();
    });

    await check("E2E-09", "状态栏与信任卡片文案及严格纯离线模式持久化", "09-strict-offline-mode.png", async () => {
      const trustBtn = page.locator(".trust-trigger");
      assert.ok(
        (await trustBtn.innerText()).includes("文档处理纯本机离线 · 仅按需联网"),
        "default status bar should show on-demand model download wording"
      );
      await trustBtn.click();
      const trustCard = page.locator(".trust-card");
      await trustCard.waitFor({ state: "visible" });
      assert.ok(
        (await trustCard.innerText()).includes("按需联网"),
        "default trust card should clarify on-demand model download"
      );
      await page.locator(".titlebar-right button", { hasText: "设置" }).click();
      await page.waitForSelector(".settings-sheet");
      await page.locator(".settings-nav-btn", { hasText: "安全与数据" }).click();
      const strictToggle = page.locator('[data-testid="strict-offline-toggle"]');
      await strictToggle.waitFor({ state: "visible" });
      assert.equal(await strictToggle.isChecked(), false, "strict offline mode should default to off");
      await strictToggle.check();
      await page.locator(".settings-sheet button", { hasText: "完成" }).click();

      assert.ok(
        (await trustBtn.innerText()).includes("严格纯离线模式 · 零网络请求"),
        "status bar should switch to strict offline mode wording"
      );
      await trustBtn.click();
      await trustCard.waitFor({ state: "visible" });
      assert.ok(
        (await trustCard.innerText()).includes("严格纯离线模式"),
        "trust card should reflect strict offline mode"
      );

      // Reload page to verify persistence in browser fallback
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".titlebar");
      assert.ok(
        (await page.locator(".trust-trigger").innerText()).includes("严格纯离线模式 · 零网络请求"),
        "strict offline mode should persist after reload"
      );

      // Turn strict offline mode back off for subsequent checks
      await page.locator(".titlebar-right button", { hasText: "设置" }).click();
      await page.waitForSelector(".settings-sheet");
      await page.locator(".settings-nav-btn", { hasText: "安全与数据" }).click();
      await page.locator('[data-testid="strict-offline-toggle"]').uncheck();
      await page.locator(".settings-sheet button", { hasText: "完成" }).click();
      assert.ok(
        (await page.locator(".trust-trigger").innerText()).includes("文档处理纯本机离线 · 仅按需联网"),
        "status bar should restore default wording after turning off strict offline mode"
      );
    });

    await check("E2E-10", "离线模型双通道按钮、自定义源与严格纯离线联动", "10-models-dual-channel.png", async () => {
      await page.locator(".titlebar-right button", { hasText: "设置" }).click();
      await page.waitForSelector(".settings-sheet");
      assert.ok(await page.locator('[data-testid="rescan-models-btn"]').isVisible(), "rescan button must be visible");
      assert.ok(await page.locator('[data-testid="toggle-source-panel-btn"]').isVisible(), "source settings toggle must be visible");

      const uieDownloadBtn = page.locator('[data-testid="model-download-btn-uie"]');
      const uieImportBtn = page.locator('[data-testid="model-import-btn-uie"]');
      const lfmDownloadBtn = page.locator('[data-testid="model-download-btn-lfm25"]');
      assert.ok(await uieDownloadBtn.isVisible(), "uninstalled ONNX model must show download button");
      assert.equal(await uieDownloadBtn.isDisabled(), false, "ONNX model with downloadAvailable=true must allow one-click download");
      assert.ok(await uieImportBtn.isVisible(), "uninstalled model must show manual import button");
      assert.ok(await lfmDownloadBtn.isVisible(), "uninstalled lfm25 ONNX model must show download button");
      assert.equal(
        await page.locator('[data-testid="model-card-aiguard"]').count(),
        0,
        "unready aiguard GGUF placeholder card must be hidden from UI"
      );

      // Turn on strict offline mode and verify download + source settings are hidden
      await page.locator(".settings-nav-btn", { hasText: "安全与数据" }).click();
      await page.locator('[data-testid="strict-offline-toggle"]').check();
      await page.locator(".settings-nav-btn", { hasText: "离线模型" }).click();
      assert.equal(await uieDownloadBtn.count(), 0, "download button must be hidden in strict offline mode");
      assert.equal(await lfmDownloadBtn.count(), 0, "lfm25 download button must be hidden in strict offline mode");
      assert.equal(await page.locator('[data-testid="toggle-source-panel-btn"]').count(), 0, "source settings toggle must be hidden in strict offline mode");
      assert.ok(await uieImportBtn.isVisible(), "manual import must remain available in strict offline mode");
      assert.ok(
        await page.locator('[data-testid="strict-offline-model-guide"]').isVisible(),
        "strict offline model guide banner must be visible"
      );
      assert.ok(
        await page.locator('[data-testid="open-offline-models-page-btn"]').isVisible(),
        "open offline models page button must be visible in strict offline mode"
      );
      assert.ok(
        await page.locator('[data-testid="copy-offline-models-url-btn"]').isVisible(),
        "copy offline models URL button must be visible in strict offline mode"
      );
      assert.ok(
        await page.locator('[data-testid="model-offline-page-btn-uie"]').isVisible(),
        "per-model offline package guide button must be visible in strict offline mode"
      );

      // Turn strict offline mode back off and configure custom source URL
      await page.locator(".settings-nav-btn", { hasText: "安全与数据" }).click();
      await page.locator('[data-testid="strict-offline-toggle"]').uncheck();
      await page.locator(".settings-nav-btn", { hasText: "离线模型" }).click();

      await page.locator('[data-testid="toggle-source-panel-btn"]').click();
      await page.waitForSelector('[data-testid="source-config-panel"]');
      await page.fill('[data-testid="custom-source-url-input"]', "https://models.internal.corp/wredaction");
      await page.locator('[data-testid="save-source-url-btn"]').click();
      assert.equal(await lfmDownloadBtn.isDisabled(), false, "custom source URL should keep download button enabled");

      await page.locator('[data-testid="rescan-models-btn"]').click();
      await page.waitForSelector(".toast");
      assert.ok((await page.locator(".toast").innerText()).includes("已刷新本地离线模型目录"));
    });

    await check("E2E-11", "在线下载进度、取消、失败重试及安装后不自动切换", "11-models-download-progress.png", async () => {
      // 1) Start download and cancel mid-flight
      await page.locator('[data-testid="model-download-btn-lfm25"]').click();
      const lfmProgress = page.locator('[data-testid="model-progress-lfm25"]');
      await lfmProgress.waitFor({ state: "visible" });
      const progText = await lfmProgress.innerText();
      assert.ok(progText.includes("%"), "progress bar should display percentage");
      await page.locator('[data-testid="model-cancel-btn-lfm25"]').click();
      await lfmProgress.waitFor({ state: "detached" });
      assert.ok(await page.locator('[data-testid="model-download-btn-lfm25"]').isVisible(), "cancelled model should return to uninstalled state");

      // 2) Trigger failure then retry to completion
      await page.fill('[data-testid="custom-source-url-input"]', "https://fail-once.internal.corp/models");
      await page.locator('[data-testid="save-source-url-btn"]').click();
      await page.locator('[data-testid="model-download-btn-uie"]').click();

      const errorBox = page.locator('[data-testid="model-error-uie"]');
      await errorBox.waitFor({ state: "visible" });
      assert.ok((await errorBox.innerText()).includes("重试") || (await page.locator('[data-testid="model-retry-btn-uie"]').isVisible()));

      await page.locator('[data-testid="model-retry-btn-uie"]').click();
      const uieBadge = page.locator('[data-testid="model-verify-badge-uie"]');
      await uieBadge.waitFor({ state: "visible", timeout: 5000 });
      assert.ok((await uieBadge.innerText()).includes("已验证"), "downloaded model should show verified badge");

      // Verify newly installed model is NOT auto-enabled and astrlink remains enabled
      assert.equal(await page.locator('[data-testid="model-enable-astrlink"]').isChecked(), true, "astrlink must remain enabled");
      assert.equal(await page.locator('[data-testid="model-enable-uie"]').isChecked(), false, "newly downloaded model must not auto-enable");
    });

    await check("E2E-12", "手动导入未验证徽标、重新导入替换与二次确认卸载", "12-models-import-uninstall.png", async () => {
      // Manual import lfm25 -> unverified_custom badge, stays unchecked
      await page.locator('[data-testid="model-import-btn-lfm25"]').click();
      const lfmBadge = page.locator('[data-testid="model-verify-badge-lfm25"]');
      await lfmBadge.waitFor({ state: "visible" });
      assert.ok((await lfmBadge.innerText()).includes("自定义导入·未验证"), "manual import should show unverified custom badge");
      assert.equal(await page.locator('[data-testid="model-enable-lfm25"]').isChecked(), false, "manually imported model must not auto-enable");

      // Re-import uie -> switches badge to unverified_custom
      await page.locator('[data-testid="model-reimport-btn-uie"]').click();
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="model-verify-badge-uie"]');
        return el && el.textContent && el.textContent.includes("自定义导入·未验证");
      });

      // astrlink must not have uninstall button
      assert.equal(await page.locator('[data-testid="model-uninstall-btn-astrlink"]').count(), 0, "astrlink must not be uninstallable");

      // Uninstall lfm25 with two-step confirmation
      await page.locator('[data-testid="model-uninstall-btn-lfm25"]').click();
      const confirmBox = page.locator('[data-testid="model-uninstall-confirm-lfm25"]');
      await confirmBox.waitFor({ state: "visible" });
      await page.locator('[data-testid="model-uninstall-confirm-btn-lfm25"]').click();
      await confirmBox.waitFor({ state: "detached" });
      assert.ok(await page.locator('[data-testid="model-import-btn-lfm25"]').isVisible(), "uninstalled model should return to uninstalled state");
    });

    await check("E2E-13", "GPU/CPU 推理加速策略展示、切换与持久化", "13-gpu-acceleration.png", async () => {
      const hwRow = page.locator('[data-testid="gpu-acceleration-row"]');
      await hwRow.waitFor({ state: "visible" });
      const summary = await page.locator('[data-testid="hardware-summary"]').textContent();
      assert.ok(summary.includes("CPU"), "hardware summary should include CPU fallback");
      assert.ok(
        summary.includes("Metal") || summary.includes("CoreML") || summary.includes("DirectML"),
        "hardware summary should show GPU provider on macOS/Windows"
      );

      // Switch to CPU-only mode
      await page.locator('[data-testid="compute-cpu-radio"]').check();
      await page.waitForTimeout(100);
      const cpuSummary = await page.locator('[data-testid="hardware-summary"]').textContent();
      assert.ok(cpuSummary.includes("仅 CPU"), "should reflect CPU-only mode immediately");

      // Reload and verify persistence
      await page.reload({ waitUntil: "networkidle" });
      await page.locator('[data-testid="load-sample-docs-btn"]').click();
      await page.waitForSelector(".tok");
      await page.locator(".titlebar-right button", { hasText: "设置" }).click();
      await page.locator('[data-testid="gpu-acceleration-row"]').waitFor({ state: "visible" });
      assert.ok(await page.locator('[data-testid="compute-cpu-radio"]').isChecked(), "cpu_only should persist across reload");

      // Switch back to Auto (GPU-first) for clean screenshot
      await page.locator('[data-testid="compute-auto-radio"]').check();
      await page.waitForTimeout(100);
      const autoSummary = await page.locator('[data-testid="hardware-summary"]').textContent();
      assert.ok(
        autoSummary.includes("Metal") || autoSummary.includes("CoreML") || autoSummary.includes("DirectML"),
        "should switch back to GPU-first auto mode"
      );
    });

    await check("E2E-14", "真实 ONNX 推理后端状态、GGUF 待支持徽标与降级告警横幅", "14-real-onnx-inference-ui.png", async () => {
      // 1) Verify honest Built-in Heuristic Baseline wording on astrlink
      const astrlinkCardText = await page.locator('[data-testid="model-card-astrlink"]').innerText();
      assert.ok(astrlinkCardText.includes("内置启发式基线"), "astrlink card must show 内置启发式基线");
      assert.ok(
        astrlinkCardText.includes("0 MB · 本地启发式规则 · 即开即用"),
        "astrlink card must show zero-size heuristic runtime"
      );
      assert.ok(!astrlinkCardText.includes("39 MB"), "astrlink card must not mention 39 MB");

      // 2) Verify unready aiguard GGUF placeholder remains hidden in UI
      assert.equal(
        await page.locator('[data-testid="model-card-aiguard"]').count(),
        0,
        "unready aiguard GGUF placeholder must remain hidden in settings UI"
      );

      // 3) Reset custom source URL, one-click download lfm25, enable it, verify active backend badge
      await page.locator('[data-testid="toggle-source-panel-btn"]').click();
      await page.locator('[data-testid="reset-source-url-btn"]').click();
      await page.locator('[data-testid="model-download-btn-lfm25"]').click();
      await page.locator('[data-testid="model-verify-badge-lfm25"]').waitFor({ state: "visible", timeout: 5000 });
      await page.locator('[data-testid="model-enable-lfm25"]').check();

      const backendBadge = page.locator('[data-testid="model-backend-badge-lfm25"]');
      await backendBadge.waitFor({ state: "visible" });
      const autoBackendText = await backendBadge.innerText();
      assert.ok(
        autoBackendText.includes("CoreML") || autoBackendText.includes("DirectML") || autoBackendText.includes("CPU"),
        `expected active backend badge to show CoreML/DirectML/CPU, got: ${autoBackendText}`
      );

      // Switch to CPU-only and confirm active backend badge updates to CPU
      await page.locator('[data-testid="compute-cpu-radio"]').check();
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="model-backend-badge-lfm25"]');
        return el && el.textContent && el.textContent.includes("CPU");
      });
      await page.locator('[data-testid="compute-auto-radio"]').check();

      // Close settings, go to redact tab, verify preview header neural backend indicator
      await page.locator(".settings-sheet button", { hasText: "完成" }).click();
      await page.locator(".seg-btn", { hasText: "批量脱敏" }).click();
      const previewNeural = page.locator('[data-testid="preview-neural-backend"]');
      await previewNeural.waitFor({ state: "visible" });
      const previewNeuralText = await previewNeural.innerText();
      assert.ok(
        previewNeuralText.includes("ONNX") &&
          (previewNeuralText.includes("CoreML") || previewNeuralText.includes("DirectML") || previewNeuralText.includes("CPU")),
        `expected preview neural backend indicator, got: ${previewNeuralText}`
      );

      // 4) Trigger simulated degraded ONNX model and verify non-blocking degradation warning banner
      await page.evaluate(() => {
        const modelsRaw = window.localStorage.getItem("wuming_redaction_models_v1");
        const models = modelsRaw ? JSON.parse(modelsRaw) : [];
        const updatedModels = models.map((m) =>
          m.id === "uie"
            ? {
                ...m,
                installed: true,
                localPath: "~/.wredaction/models/uie/corrupt-missing-tokenizer.onnx",
                installOrigin: "manual_import",
                verificationStatus: "unverified_custom",
              }
            : m
        );
        window.localStorage.setItem("wuming_redaction_models_v1", JSON.stringify(updatedModels));

        const settingsRaw = window.localStorage.getItem("wuming_redaction_settings_v1");
        const settings = settingsRaw ? JSON.parse(settingsRaw) : {};
        settings.modelSelectMode = "multi";
        settings.enabledModelIds = ["lfm25", "uie"];
        window.localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify(settings));
      });

      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector('[data-testid="load-sample-docs-btn"]');
      await page.locator('[data-testid="load-sample-docs-btn"]').click();
      await page.waitForSelector(".tok");

      const warnBanner = page.locator('[data-testid="model-warning-banner"]');
      await warnBanner.waitFor({ state: "visible" });
      const warnText = await warnBanner.innerText();
      assert.ok(warnText.includes("中文 RoBERTa-CLUENER NER (INT8)"), "warning banner must name the degraded model");
      assert.ok(warnText.includes("人工复核"), "warning banner must remind user to review manually");
      assert.ok(warnText.includes("前往设置检查模型"), "warning banner must include settings shortcut");

      // Verify one-click shortcut opens Settings -> 离线模型 (after screenshot? no, screenshot captures banner)
      // We verify the shortcut works and then close settings? Wait: check() takes screenshot at the end of fn!
      // So let's test the shortcut, verify Settings opens, then close Settings so screenshot captures the banner cleanly!
      await page.locator('[data-testid="model-warning-open-settings"]').click();
      await page.waitForSelector(".settings-sheet");
      assert.ok(await page.locator('[data-testid="model-card-uie"]').isVisible(), "shortcut must open Settings on 离线模型 tab");
      await page.locator(".settings-sheet button", { hasText: "完成" }).click();
      await warnBanner.waitFor({ state: "visible" });
    });

    await check("E2E-15", "设置页软件更新管理、自动检测持久化与严格纯离线禁用联动", "15-settings-updater.png", async () => {
      await page.locator(".titlebar button", { hasText: "设置" }).click();
      await page.waitForSelector(".settings-sheet");
      await page.locator(".settings-nav-btn", { hasText: "通用与关于" }).click();

      const updateSection = page.locator('[data-testid="software-update-section"]');
      await updateSection.waitFor({ state: "visible" });
      const versionText = await page.locator('[data-testid="app-version-label"]').innerText();
      assert.ok(versionText.includes(PKG_VERSION), `expected version ${PKG_VERSION}, got: ${versionText}`);

      // 1) autoCheckUpdates toggle defaults to true, persists OFF across reload
      const autoCheckToggle = page.locator('[data-testid="auto-check-updates-toggle"]');
      assert.equal(await autoCheckToggle.isChecked(), true, "autoCheckUpdates should default to ON");
      await autoCheckToggle.uncheck();
      assert.equal(await autoCheckToggle.isChecked(), false, "autoCheckUpdates should be unchecked");

      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".titlebar");
      await page.locator(".titlebar button", { hasText: "设置" }).click();
      await page.waitForSelector(".settings-sheet");
      await page.locator(".settings-nav-btn", { hasText: "通用与关于" }).click();
      await page.locator('[data-testid="software-update-section"]').waitFor({ state: "visible" });
      assert.equal(
        await page.locator('[data-testid="auto-check-updates-toggle"]').isChecked(),
        false,
        "autoCheckUpdates=false must persist across reload"
      );

      // Restore to ON
      await page.locator('[data-testid="auto-check-updates-toggle"]').check();
      assert.equal(
        await page.locator('[data-testid="auto-check-updates-toggle"]').isChecked(),
        true,
        "autoCheckUpdates should be re-enabled"
      );

      // 2) Strict offline mode disables autoCheckUpdates toggle & check-update button with clear hint
      // strict offline toggle lives under 安全与数据; update controls under 通用与关于
      const securityNav = page.locator(".settings-nav-btn", { hasText: "安全与数据" });
      const generalNav = page.locator(".settings-nav-btn", { hasText: "通用与关于" });
      const strictToggle = page.locator('[data-testid="strict-offline-toggle"]');
      await securityNav.click();
      await strictToggle.check();
      await generalNav.click();
      assert.equal(
        await page.locator('[data-testid="auto-check-updates-toggle"]').isDisabled(),
        true,
        "autoCheckUpdates toggle must be disabled in strict offline mode"
      );
      assert.equal(
        await page.locator('[data-testid="check-update-btn"]').isDisabled(),
        true,
        "check-update button must be disabled in strict offline mode"
      );
      await page.locator('[data-testid="update-offline-hint"]').waitFor({ state: "visible" });

      // Turn strict offline mode back OFF and verify controls re-enable
      await securityNav.click();
      await strictToggle.uncheck();
      await generalNav.click();
      assert.equal(
        await page.locator('[data-testid="auto-check-updates-toggle"]').isDisabled(),
        false,
        "autoCheckUpdates toggle must re-enable after leaving strict offline mode"
      );
      assert.equal(
        await page.locator('[data-testid="check-update-btn"]').isDisabled(),
        false,
        "check-update button must re-enable after leaving strict offline mode"
      );

      // 3) Manual check -> up_to_date
      await page.locator('[data-testid="check-update-btn"]').click();
      await page.locator('[data-testid="update-status-uptodate"]').waitFor({ state: "visible", timeout: 3000 });

      // 4) Downloading progress bar
      await page.evaluate(() => {
        window.__WUMING_UPDATER_MOCK__?.emitStatus({
          kind: "downloading",
          version: "0.3.0",
          downloadedBytes: 12_500_000,
          totalBytes: 25_000_000,
        });
      });
      const progressBox = page.locator('[data-testid="update-progress-box"]');
      await progressBox.waitFor({ state: "visible" });
      assert.ok((await progressBox.innerText()).includes("50%"), "downloading progress should show 50%");

      // 5) Ready to install state with release notes
      await page.evaluate(() => {
        window.__WUMING_UPDATER_MOCK__?.emitStatus({
          kind: "ready_to_install",
          version: "0.3.0",
          notes: "1. 新增词库自动持久化与 TOML 导入\n2. 增强公文文号与多格式金额识别",
        });
      });
      await page.locator('[data-testid="update-ready-box"]').waitFor({ state: "visible" });
      const notesText = await page.locator('[data-testid="update-release-notes"]').innerText();
      assert.ok(notesText.includes("词库自动持久化"), "release notes should be displayed");
      await page.locator('[data-testid="settings-install-update-btn"]').waitFor({ state: "visible" });
    });

    await check("E2E-16", "新版本就绪顶部非打断提示条与稍后隐藏交互", "16-update-ready-banner.png", async () => {
      await page.locator(".settings-sheet button", { hasText: "完成" }).click();

      const banner = page.locator('[data-testid="update-ready-banner"]');
      await banner.waitFor({ state: "visible" });
      const bannerText = await banner.innerText();
      assert.ok(
        bannerText.includes("发现新版本 v0.3.0 并已下载就绪"),
        `banner text mismatch: ${bannerText}`
      );
      assert.ok(bannerText.includes("查看发行说明"), "banner must have release notes link");
      assert.ok(bannerText.includes("立即重启更新"), "banner must have install button");
      assert.ok(bannerText.includes("稍后"), "banner must have dismiss button");

      const notesBtn = page.locator('[data-testid="update-banner-release-notes-btn"]');
      assert.equal(
        await notesBtn.getAttribute("data-release-url"),
        "https://redaction.wumingai.xyz/releases/#v0.3.0",
        "release notes button must target matching version anchor"
      );

      // Click 立即重启更新 and verify API invocation
      await page.locator('[data-testid="update-banner-install-btn"]').click();
      await page.waitForTimeout(100);
      const installCount = await page.evaluate(
        () => window.__WUMING_UPDATER_MOCK__?.getInstallCount() ?? 0
      );
      assert.equal(installCount, 1, "clicking 立即重启更新 must invoke installReadyUpdateApi");

      // Re-emit a fresh ready state isn't needed; banner is still visible for screenshot first,
      // then verify 稍后 hides banner without disrupting workspace
      await banner.waitFor({ state: "visible" });
    });

    await check("E2E-17", "点击稍后隐藏顶部提示条且设置页仍可安装", "17-update-banner-dismissed.png", async () => {
      await page.locator('[data-testid="update-banner-dismiss-btn"]').click();
      assert.equal(
        await page.locator('[data-testid="update-ready-banner"]').count(),
        0,
        "clicking 稍后 must hide top update banner"
      );
      assert.ok(
        await page.locator('.preview-surface, [data-testid="empty-workspace-pane"]').first().isVisible(),
        "main workspace must remain undisturbed"
      );

      // Re-open Settings -> 通用与关于 to confirm ready_to_install button is still accessible
      await page.locator(".titlebar button", { hasText: "设置" }).click();
      await page.waitForSelector(".settings-sheet");
      await page.locator(".settings-nav-btn", { hasText: "通用与关于" }).click();
      await page.locator('[data-testid="settings-install-update-btn"]').waitFor({ state: "visible" });
      await page.locator(".settings-sheet button", { hasText: "完成" }).click();
    });

    await check("E2E-18", "词库与白名单跨刷新自动持久化与导入/恢复入口", "18-dict-persistence.png", async () => {
      await page.locator('[data-testid="dict-tab-btn"]').click();
      await page.waitForSelector(".dict-grid");

      // Verify 导入自定义词库 (.toml), 导出自定义词库 (.toml), 查看词库 (首项) & 默认无常驻已自动保存绿标
      assert.equal(
        await page.locator('[data-testid="dict-autosave-badge"]').count(),
        0,
        "常驻「已自动保存」绿标应已移除（反馈 #54）"
      );
      assert.equal(
        await page.locator('[data-testid="dict-autosave-flash"]').count(),
        1,
        "瞬时「已保存」轻提示节点应存在"
      );
      // import/export/text-mode live in the 「更多 ▾」 dropdown (查看词库置顶；恢复默认示例已移除)
      const moreMenuBtn = page.locator('[data-testid="dict-more-menu-btn"]');
      await moreMenuBtn.click();
      const firstMoreItem = page.locator('.dropdown-menu[aria-label="词库更多操作"] [role="menuitem"]').first();
      const firstMoreText = await firstMoreItem.innerText();
      assert.ok(
        firstMoreText.includes("查看词库"),
        `「更多 ▾」首项应为「查看词库」，实际为: ${firstMoreText}`
      );
      assert.ok(
        await page.locator(".dict-grid button", { hasText: "导入自定义词库" }).isVisible(),
        "导入自定义词库 button must be visible"
      );
      assert.ok(
        await page.locator('[data-testid="dict-export-toml-btn"]').isVisible(),
        "导出自定义词库 button must be visible"
      );
      assert.ok(
        await page.locator('[data-testid="dict-text-mode-btn"]').isVisible(),
        "查看词库 menu item must be visible inside 更多 menu"
      );
      assert.equal(
        await page.locator(".dict-grid button", { hasText: "恢复默认示例" }).count(),
        0,
        "恢复默认示例 button must be removed"
      );
      await moreMenuBtn.click();

      // Add a new organization via collapsible 逐条添词 row and a new whitelist entry
      await page.locator('[data-testid="dict-single-add-toggle-btn"]').click();
      const primaryInput = page.locator('input[placeholder*="输入单位全称"]');
      await primaryInput.fill("杭州云澜科技有限公司");
      const aliasInput = page.locator('input[placeholder*="简称/别称"]');
      await aliasInput.fill("云澜科技");
      await page.locator('[data-testid="dict-single-add-row"] button', { hasText: "添加" }).click();

      const wlInput = page.locator('input[placeholder*="输入无需脱敏的词句"]');
      await wlInput.fill("国家能源局");
      await page.locator(".dict-add-row button", { hasText: "添加" }).last().click();

      await page.waitForTimeout(200);
      await page.reload({ waitUntil: "networkidle" });
      await page.locator('[data-testid="dict-tab-btn"]').click();
      await page.waitForSelector(".dict-grid");

      const dictText = await page.locator(".dict-list").innerText();
      assert.ok(dictText.includes("杭州云澜科技有限公司"), "newly added org must persist across reload");
      assert.ok(dictText.includes("云澜科技"), "newly added alias must persist across reload");
      const wlText = await page.locator(".whitelist-tags").innerText();
      assert.ok(wlText.includes("国家能源局"), "newly added whitelist entry must persist across reload");
    });

    await check("E2E-19", "全格式公文文号与多格式金额（符号/外币/中文大写）实时脱敏", "19-rules-docno-amounts.png", async () => {
      await page.locator(".segmented .seg-btn", { hasText: "批量脱敏" }).click();
      await page.waitForSelector(".queue-pane");

      // Create a blank doc and paste test content with diverse doc numbers & amounts
      await page.locator(".queue-pane").getByRole("button", { name: "+ 空白" }).click();
      const editor = page.locator(".editor-textarea");
      const sampleText = [
        "发文号：国办函[2025]第102号、浙政办（2026）3号、财建【2024】45号。",
        "预算金额：¥50000，外币报价 50000美元 及 USD 12,345.67。",
        "合同大写金额：人民币伍万元整，合计壹拾贰万叁仟元整。",
      ].join("\n");
      await editor.fill(sampleText);
      await page.waitForTimeout(250);

      const previewText = await page.locator(".preview-surface").innerText();
      assert.ok(!previewText.includes("国办函[2025]第102号"), "国办函[2025]第102号 must be redacted");
      assert.ok(!previewText.includes("浙政办（2026）3号"), "浙政办（2026）3号 must be redacted");
      assert.ok(!previewText.includes("财建【2024】45号"), "财建【2024】45号 must be redacted");
      assert.ok(!previewText.includes("50000"), "¥50000 and 50000美元 numbers must be redacted");
      assert.ok(!previewText.includes("12,345.67"), "USD 12,345.67 must be redacted");
      assert.ok(!previewText.includes("伍万元整"), "人民币伍万元整 must be redacted");
      assert.ok(!previewText.includes("壹拾贰万叁仟元整"), "壹拾贰万叁仟元整 must be redacted");
      assert.ok(previewText.includes("¥〔金"), "currency symbol ¥ should be preserved with keepAmountUnit");
      assert.ok(previewText.includes("美元"), "currency unit 美元 should be preserved with keepAmountUnit");
      assert.ok(previewText.includes("人民币〔金"), "人民币 prefix should be preserved for Chinese uppercase amount");
    });

    // Dedicated clean context for Issue #20: Disclaimer Gate & Version Persistence
    const gateContext = await browser.newContext({
      viewport: { width: 1320, height: 840 },
      deviceScaleFactor: 2,
    });
    const gatePage = await gateContext.newPage();
    gatePage.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    gatePage.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    async function checkGate(id, name, screenshotFile, fn) {
      const t0 = Date.now();
      await fn();
      const shotPath = path.join(OUT_DIR, screenshotFile);
      await gatePage.screenshot({ path: shotPath, fullPage: false });
      const ms = Date.now() - t0;
      results.push({ id, name, status: "PASS", ms, screenshot: shotPath });
      console.log(`PASS [${id}] ${name} (${ms}ms) -> ${screenshotFile}`);
    }

    await checkGate("E2E-20", "首次启动强制免责确认门禁拦截与不同意锁定", "20-disclaimer-gate-blocking.png", async () => {
      await gatePage.goto(URL, { waitUntil: "networkidle" });
      const sheet = gatePage.locator('[data-testid="disclaimer-sheet"][data-mode="gate"]');
      await sheet.waitFor({ state: "visible" });

      // Close (X) button must be hidden in gate mode
      assert.equal(
        await gatePage.locator('[data-testid="disclaimer-close-btn"]').count(),
        0,
        "close button must not exist in gate mode"
      );

      // Core compliance copy + local offline notice must be present
      const sheetText = await sheet.innerText();
      assert.ok(sheetText.includes("辅助脱敏定位"), "must include clause 1");
      assert.ok(sheetText.includes("人工复核义务"), "must include clause 2");
      assert.ok(sheetText.includes("涉密红线禁区"), "must include clause 3");

      const warning = sheet.locator(".sheet-body > ol + .disclaimer-final-warning:has(+ .disclaimer-checkbox-row)");
      assert.ok(await warning.isVisible(), "final warning must appear immediately before the agreement checkbox");
      assert.match(await warning.locator("strong").innerText(), /任何文件.*使用者自行逐项核对并确认/);
      assert.match(await warning.innerText(), /任何问题及后果.*使用者自行承担.*软件开发者不承担任何责任/);

      // Primary accept button must be disabled until checkbox is ticked
      const acceptBtn = gatePage.locator('[data-testid="disclaimer-accept-btn"]');
      assert.equal(await acceptBtn.isDisabled(), true, "accept button must be disabled initially");

      // Backdrop click must NOT close gate
      await gatePage.locator(".sheet-backdrop").click({ position: { x: 10, y: 10 } });
      assert.equal(await sheet.isVisible(), true, "backdrop click must not dismiss disclaimer gate");

      // Escape key must NOT close gate
      await gatePage.keyboard.press("Escape");
      assert.equal(await sheet.isVisible(), true, "Escape key must not dismiss disclaimer gate");

      // Keyboard Tab / Shift+Tab must stay trapped inside the gate dialog
      for (let i = 0; i < 4; i++) {
        await gatePage.keyboard.press("Tab");
        const insideOnTab = await gatePage.evaluate(() => {
          const dialog = document.querySelector('[data-testid="disclaimer-sheet"]');
          return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
        });
        assert.equal(insideOnTab, true, "Tab focus must remain trapped inside disclaimer gate");
      }
      await gatePage.keyboard.press("Shift+Tab");
      const insideOnShiftTab = await gatePage.evaluate(() => {
        const dialog = document.querySelector('[data-testid="disclaimer-sheet"]');
        return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
      });
      assert.equal(insideOnShiftTab, true, "Shift+Tab focus must remain trapped inside disclaimer gate");

      // Clicking "不同意并退出" in browser fallback must stay locked and show inline notice
      await gatePage.locator('[data-testid="disclaimer-disagree-btn"]').click();
      const notice = gatePage.locator('[data-testid="disclaimer-disagree-notice"]');
      await notice.waitFor({ state: "visible" });
      assert.equal(await sheet.isVisible(), true, "disagree in browser preview must keep gate locked");
    });

    await checkGate("E2E-21", "勾选同意免责确认门禁并持久化（刷新不重弹）", "21-disclaimer-gate-accepted.png", async () => {
      const sheet = gatePage.locator('[data-testid="disclaimer-sheet"][data-mode="gate"]');
      const checkbox = gatePage.locator('[data-testid="disclaimer-accept-checkbox"]');
      const acceptBtn = gatePage.locator('[data-testid="disclaimer-accept-btn"]');

      await checkbox.check();
      assert.equal(await acceptBtn.isDisabled(), false, "accept button must enable once checked");
      await acceptBtn.click();
      await sheet.waitFor({ state: "detached" });

      // Verify persisted acceptedDisclaimerVersion in localStorage
      const saved = await gatePage.evaluate(() => {
        const raw = window.localStorage.getItem("wuming_redaction_settings_v1");
        return raw ? JSON.parse(raw) : null;
      });
      assert.ok(saved && saved.acceptedDisclaimerVersion >= 1, "acceptedDisclaimerVersion must be persisted");

      // Reload and verify gate does not re-appear
      await gatePage.reload({ waitUntil: "networkidle" });
      await gatePage.waitForSelector(".titlebar");
      assert.equal(
        await gatePage.locator('[data-testid="disclaimer-sheet"][data-mode="gate"]').count(),
        0,
        "gate must not re-appear after reload"
      );
    });

    await checkGate("E2E-22", "声明版本升级后自动重新弹出免责确认门禁", "22-disclaimer-version-bump.png", async () => {
      await gatePage.evaluate(() => {
        const raw = window.localStorage.getItem("wuming_redaction_settings_v1");
        const parsed = raw ? JSON.parse(raw) : {};
        parsed.acceptedDisclaimerVersion = 0;
        parsed.onboardingCompleted = true;
        window.localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify(parsed));
      });
      await gatePage.reload({ waitUntil: "networkidle" });
      const sheet = gatePage.locator('[data-testid="disclaimer-sheet"][data-mode="gate"]');
      await sheet.waitFor({ state: "visible" });
      assert.equal(
        await gatePage.locator('[data-testid="disclaimer-accept-btn"]').isDisabled(),
        true,
        "re-triggered gate must require explicit checkbox confirmation again"
      );
    });

    await checkGate("E2E-23", "日常回看模式查看完整声明可自由关闭", "23-disclaimer-view-mode.png", async () => {
      // Accept the re-triggered gate first
      await gatePage.locator('[data-testid="disclaimer-accept-checkbox"]').check();
      await gatePage.locator('[data-testid="disclaimer-accept-btn"]').click();
      await gatePage.locator('[data-testid="disclaimer-sheet"][data-mode="gate"]').waitFor({ state: "detached" });

      // Open view mode from the status bar disclaimer entry
      const openViewBtn = gatePage.locator('[data-testid="disclaimer-trigger-btn"]');
      const viewSheet = gatePage.locator('[data-testid="disclaimer-sheet"][data-mode="view"]');

      // 1) Dismiss via "我已知晓" button
      await openViewBtn.click();
      await viewSheet.waitFor({ state: "visible" });
      assert.equal(
        await gatePage.locator('[data-testid="disclaimer-close-btn"]').isVisible(),
        true,
        "close button must be visible in view mode"
      );
      const ackBtn = viewSheet.locator("button", { hasText: "我已知晓" });
      assert.ok(await ackBtn.isVisible(), "view mode must show 我已知晓 button");
      await ackBtn.click();
      await viewSheet.waitFor({ state: "detached" });

      // 2) Dismiss via ✕ close button
      await openViewBtn.click();
      await viewSheet.waitFor({ state: "visible" });
      await gatePage.locator('[data-testid="disclaimer-close-btn"]').click();
      await viewSheet.waitFor({ state: "detached" });

      // 3) Dismiss via Escape key
      await openViewBtn.click();
      await viewSheet.waitFor({ state: "visible" });
      await gatePage.keyboard.press("Escape");
      await viewSheet.waitFor({ state: "detached" });

      // 4) Dismiss via backdrop click
      await openViewBtn.click();
      await viewSheet.waitFor({ state: "visible" });
      await gatePage.locator(".sheet-backdrop").click({ position: { x: 10, y: 10 } });
      await viewSheet.waitFor({ state: "detached" });

      // Re-open so screenshot captures view mode cleanly
      await openViewBtn.click();
      await viewSheet.waitFor({ state: "visible" });
    });

    await gateContext.close();

    // --- Onboarding Tour E2E Suite (Issue #21) ---
    const tourContext = await browser.newContext({
      viewport: { width: 1320, height: 840 },
      deviceScaleFactor: 2,
    });
    const tourPage = await tourContext.newPage();
    tourPage.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    tourPage.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    async function checkTour(id, name, screenshotFile, fn) {
      const t0 = Date.now();
      await fn();
      const shotPath = path.join(OUT_DIR, screenshotFile);
      await tourPage.screenshot({ path: shotPath, fullPage: false });
      const ms = Date.now() - t0;
      results.push({ id, name, status: "PASS", ms, screenshot: shotPath });
      console.log(`PASS [${id}] ${name} (${ms}ms) -> ${screenshotFile}`);
    }

    async function assertSpotlightAndCardInViewport(p, expectedStepText) {
      const indicator = p.locator('[data-testid="onboarding-step-indicator"]');
      await indicator.waitFor({ state: "visible" });
      assert.equal((await indicator.innerText()).trim(), expectedStepText, `expected step ${expectedStepText}`);

      // Wait for spotlight & card CSS transition (180ms) to settle before measuring
      await p.waitForTimeout(240);

      const spotlight = p.locator('[data-testid="onboarding-spotlight"]');
      const card = p.locator('[data-testid="onboarding-card"]');
      await spotlight.waitFor({ state: "visible" });
      await card.waitFor({ state: "visible" });

      const sBox = await spotlight.boundingBox();
      const cBox = await card.boundingBox();
      const vp = p.viewportSize();
      assert.ok(sBox && sBox.width > 20 && sBox.height > 20, `spotlight must have valid dimensions at ${expectedStepText}`);
      assert.ok(cBox && cBox.width > 150 && cBox.height > 80, `card must have valid dimensions at ${expectedStepText}`);

      // Card must be fully inside viewport
      assert.ok(cBox.x >= 0 && cBox.y >= 0, `card top-left out of viewport at ${expectedStepText}: ${JSON.stringify(cBox)}`);
      assert.ok(
        cBox.x + cBox.width <= vp.width + 1 && cBox.y + cBox.height <= vp.height + 1,
        `card bottom-right clipped at ${expectedStepText}: ${JSON.stringify(cBox)} vs ${JSON.stringify(vp)}`
      );

      // Card must not overlap spotlight
      const overlaps =
        cBox.x < sBox.x + sBox.width - 2 &&
        cBox.x + cBox.width > sBox.x + 2 &&
        cBox.y < sBox.y + sBox.height - 2 &&
        cBox.y + cBox.height > sBox.y + 2;
      assert.equal(overlaps, false, `card must not overlap spotlight at ${expectedStepText}: card=${JSON.stringify(cBox)} spotlight=${JSON.stringify(sBox)}`);
    }

    await checkTour("E2E-24", "首次同意免责门禁后自动启动 3 步精简新手引导并完整走完", "24d-onboarding-completed.png", async () => {
      await tourPage.goto(URL, { waitUntil: "networkidle" });
      // Accept disclaimer gate on fresh launch
      const gateSheet = tourPage.locator('[data-testid="disclaimer-sheet"][data-mode="gate"]');
      await gateSheet.waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="disclaimer-accept-checkbox"]').check();
      await tourPage.locator('[data-testid="disclaimer-accept-btn"]').click();
      await gateSheet.waitFor({ state: "detached" });

      // Tour must auto-start at 1 / 3 (Phase 2 Plan A concise first-launch tour)
      await assertSpotlightAndCardInViewport(tourPage, "1 / 3");
      assert.equal(
        await tourPage.locator('[data-testid="onboarding-prev"]').count(),
        0,
        "prev button should not be shown on step 1"
      );
      await tourPage.screenshot({ path: path.join(OUT_DIR, "24-onboarding-step1.png"), fullPage: false });

      // Step 2 / 3
      await tourPage.locator('[data-testid="onboarding-next"]').click();
      await assertSpotlightAndCardInViewport(tourPage, "2 / 3");
      assert.ok(await tourPage.locator('[data-testid="onboarding-prev"]').isVisible(), "prev button visible on step 2");

      // Verify "上一步" goes back to 1 / 3, then forward to 2 / 3 again
      await tourPage.locator('[data-testid="onboarding-prev"]').click();
      await assertSpotlightAndCardInViewport(tourPage, "1 / 3");
      await tourPage.locator('[data-testid="onboarding-next"]').click();
      await assertSpotlightAndCardInViewport(tourPage, "2 / 3");
      await tourPage.screenshot({ path: path.join(OUT_DIR, "24a-onboarding-step2.png"), fullPage: false });

      // Step 3 / 3
      await tourPage.locator('[data-testid="onboarding-next"]').click();
      await assertSpotlightAndCardInViewport(tourPage, "3 / 3");
      await tourPage.screenshot({ path: path.join(OUT_DIR, "24b-onboarding-step3.png"), fullPage: false });
      assert.ok(
        (await tourPage.locator('[data-testid="onboarding-next"]').innerText()).includes("完成体验"),
        "last step primary button should say 完成体验"
      );
      await tourPage.screenshot({ path: path.join(OUT_DIR, "24c-onboarding-step5.png"), fullPage: false });

      // Complete tour
      await tourPage.locator('[data-testid="onboarding-next"]').click();
      await tourPage.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });

      // Verify onboardingCompleted persisted in localStorage
      const saved = await tourPage.evaluate(() => {
        const raw = window.localStorage.getItem("wuming_redaction_settings_v1");
        return raw ? JSON.parse(raw) : null;
      });
      assert.equal(saved?.onboardingCompleted, true, "onboardingCompleted must be persisted as true");

      // Reload and verify neither disclaimer nor tour re-appears
      await tourPage.reload({ waitUntil: "networkidle" });
      await tourPage.waitForSelector(".titlebar");
      assert.equal(await tourPage.locator('[data-testid="onboarding-tour"]').count(), 0, "tour must not re-appear after reload");
      assert.equal(await tourPage.locator('[data-testid="disclaimer-sheet"][data-mode="gate"]').count(), 0, "disclaimer gate must not re-appear after reload");
    });

    await checkTour("E2E-25", "跨 Tab 重看新手引导、窗口缩放自适应与 Esc/跳过退出", "25-onboarding-replay.png", async () => {
      // Switch to 批量还原 and replay tour
      await tourPage.locator(".seg-btn", { hasText: "批量还原" }).click();
      await tourPage.waitForSelector(".restore-shell, .gate-bar, .pane");
      // 新手引导 replay entry lives in the titlebar help menu
      const helpMenuBtn = tourPage.locator('[data-testid="help-menu-btn"]');
      const replayBtn = tourPage.locator('[data-testid="onboarding-replay-btn"]');
      await helpMenuBtn.click();
      await replayBtn.waitFor({ state: "visible" });
      await replayBtn.click();

      // Must switch back to 批量脱敏 and open step 1 / 9
      assert.ok(
        (await tourPage.locator(".seg-btn.active").innerText()).includes("批量脱敏"),
        "replay must switch active tab back to 批量脱敏"
      );
      await assertSpotlightAndCardInViewport(tourPage, "1 / 9");

      // Resize viewport and verify spotlight/card stay clamped and non-overlapping
      await tourPage.setViewportSize({ width: 1060, height: 700 });
      await tourPage.waitForTimeout(250);
      await assertSpotlightAndCardInViewport(tourPage, "1 / 9");
      await tourPage.setViewportSize({ width: 1320, height: 840 });
      await tourPage.waitForTimeout(250);
      await assertSpotlightAndCardInViewport(tourPage, "1 / 9");

      // Escape key dismisses tour
      await tourPage.keyboard.press("Escape");
      await tourPage.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });

      // Switch to 词库与白名单 and replay again, then dismiss via 跳过引导
      await tourPage.locator('[data-testid="dict-tab-btn"]').click();
      await tourPage.waitForSelector(".dict-list");
      await helpMenuBtn.click();
      await replayBtn.click();
      assert.ok(
        (await tourPage.locator(".seg-btn.active").innerText()).includes("批量脱敏"),
        "replay from 词库与白名单 must switch active tab back to 批量脱敏"
      );
      await assertSpotlightAndCardInViewport(tourPage, "1 / 9");
      await tourPage.screenshot({ path: path.join(OUT_DIR, "25-onboarding-replay.png"), fullPage: false });

      await tourPage.locator('[data-testid="onboarding-skip"]').click();
      await tourPage.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });

      // acceptedDisclaimerVersion must remain intact
      const saved = await tourPage.evaluate(() => {
        const raw = window.localStorage.getItem("wuming_redaction_settings_v1");
        return raw ? JSON.parse(raw) : null;
      });
      assert.ok(saved && saved.acceptedDisclaimerVersion >= 1, "replay must not reset acceptedDisclaimerVersion");
    });

    await checkTour("E2E-26", "首次跳过新手引导同样持久化，且版本升级重签门禁不复弹引导", "26-version-bump-no-tour.png", async () => {
      // 1) Fresh state -> accept disclaimer -> click 跳过引导 -> reload does not re-show tour
      await tourPage.evaluate(() => {
        window.localStorage.removeItem("wuming_redaction_settings_v1");
      });
      await tourPage.reload({ waitUntil: "networkidle" });
      const gateSheet = tourPage.locator('[data-testid="disclaimer-sheet"][data-mode="gate"]');
      await gateSheet.waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="disclaimer-accept-checkbox"]').check();
      await tourPage.locator('[data-testid="disclaimer-accept-btn"]').click();
      await gateSheet.waitFor({ state: "detached" });

      await assertSpotlightAndCardInViewport(tourPage, "1 / 3");
      await tourPage.locator('[data-testid="onboarding-skip"]').click();
      await tourPage.locator('[data-testid="onboarding-tour"]').waitFor({ state: "detached" });

      const afterSkip = await tourPage.evaluate(() => {
        const raw = window.localStorage.getItem("wuming_redaction_settings_v1");
        return raw ? JSON.parse(raw) : null;
      });
      assert.equal(afterSkip?.onboardingCompleted, true, "skipping tour must persist onboardingCompleted=true");

      await tourPage.reload({ waitUntil: "networkidle" });
      await tourPage.waitForSelector(".titlebar");
      assert.equal(await tourPage.locator('[data-testid="onboarding-tour"]').count(), 0, "skipped tour must not re-appear after reload");

      // 2) Simulate disclaimer version bump while onboardingCompleted=true
      await tourPage.evaluate(() => {
        const raw = window.localStorage.getItem("wuming_redaction_settings_v1");
        const parsed = raw ? JSON.parse(raw) : {};
        parsed.acceptedDisclaimerVersion = 0;
        parsed.onboardingCompleted = true;
        window.localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify(parsed));
      });
      await tourPage.reload({ waitUntil: "networkidle" });
      await gateSheet.waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="disclaimer-accept-checkbox"]').check();
      await tourPage.locator('[data-testid="disclaimer-accept-btn"]').click();
      await gateSheet.waitFor({ state: "detached" });
      await tourPage.waitForTimeout(300);

      assert.equal(
        await tourPage.locator('[data-testid="onboarding-tour"]').count(),
        0,
        "re-accepting disclaimer after version bump must NOT auto-start tour when onboardingCompleted is true"
      );
    });

    await checkTour("E2E-27", "顶部「用户群 / 联系我们」合并入口与三码合一弹窗（群码 + 个人微信 + 公众号）", "27-contact-us-modal.png", async () => {
      // Must NOT have a separate user-group-btn anymore
      assert.equal(
        await tourPage.locator('[data-testid="user-group-btn"]').count(),
        0,
        "separate user-group-btn must be merged into unified contact-us-btn"
      );

      // 用户交流群 entry lives in the titlebar help menu
      await tourPage.locator('[data-testid="help-menu-btn"]').click();
      const contactBtn = tourPage.locator('[data-testid="contact-us-btn"]');
      await contactBtn.waitFor({ state: "visible" });
      assert.ok((await contactBtn.innerText()).includes("用户交流群"), "help menu should expose 用户交流群 entry");
      await contactBtn.click();

      const sheet = tourPage.locator('[data-testid="contact-sheet"]');
      await sheet.waitFor({ state: "visible" });

      // 官网链接：始终可见，点击后在新窗口打开官网
      await sheet.getByText("redaction.wumingai.xyz").waitFor({ state: "visible" });
      const [site] = await Promise.all([
        tourPage.context().waitForEvent("page"),
        sheet.locator('[data-testid="contact-website-btn"]').click(),
      ]);
      await site.waitForURL(/redaction\.wumingai\.xyz/, { waitUntil: "commit" });
      await site.close();

      const groupCard = sheet.locator('[data-testid="user-group-qr-card"]');
      const wechatCard = sheet.locator('[data-testid="contact-wechat-card"]');
      const officialCard = sheet.locator('[data-testid="contact-official-card"]');
      await groupCard.waitFor({ state: "visible" });
      await wechatCard.waitFor({ state: "visible" });
      await officialCard.waitFor({ state: "visible" });
      assert.ok(
        (await officialCard.innerText()).includes("获取最新 AI 资讯、工具和实战经验"),
        "Official Account card should show updated description"
      );

      const groupBox = await groupCard.boundingBox();
      const wechatBox = await wechatCard.boundingBox();
      const officialBox = await officialCard.boundingBox();
      assert.ok(groupBox && wechatBox && officialBox, "all 3 QR cards must have layout bounds");
      assert.ok(
        groupBox.x + groupBox.width <= wechatBox.x + 1 &&
          wechatBox.x + wechatBox.width <= officialBox.x + 1,
        `QR cards should be ordered left-to-right: group -> wechat -> official (group.x=${groupBox.x}, wechat.x=${wechatBox.x}, official.x=${officialBox.x})`
      );

      await tourPage.waitForFunction(() => {
        const imgs = Array.from(document.querySelectorAll('[data-testid="contact-sheet"] img.contact-qr-img'));
        return imgs.length === 3 && imgs.every((img) => img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
      });

      const qrStatus = await sheet.evaluate((el) => {
        const imgs = Array.from(el.querySelectorAll("img.contact-qr-img"));
        return imgs.map((img) => ({
          alt: img.alt,
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
        }));
      });
      assert.equal(qrStatus.length, 3, "expected 3 QR images in unified contact/user-group modal");
      for (const img of qrStatus) {
        assert.ok(
          img.complete && img.naturalWidth > 0 && img.naturalHeight > 0,
          `QR image failed to load: ${JSON.stringify(img)}`
        );
      }

      // Take a clean open-modal screenshot right before testing close interactions
      await tourPage.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });

      await tourPage.locator('[data-testid="help-menu-btn"]').click();
      await contactBtn.click();
      await sheet.waitFor({ state: "visible" });
      await sheet.locator('[data-testid="contact-close-btn"]').click();
      await sheet.waitFor({ state: "detached" });

      // Leave open for the checkTour screenshot
      await tourPage.locator('[data-testid="help-menu-btn"]').click();
      await contactBtn.click();
      await sheet.waitFor({ state: "visible" });
    });

    await checkTour("E2E-28", "待脱敏队列头部一键清空、保留会话还原映射与 5 秒撤销恢复", "28b-clear-queue-undo-restored.png", async () => {
      // Close contact sheet if open
      const contactSheet = tourPage.locator('[data-testid="contact-sheet"]');
      if (await contactSheet.isVisible()) {
        await tourPage.keyboard.press("Escape");
        await contactSheet.waitFor({ state: "detached" });
      }

      // Load sample docs on clean empty workbench before testing queue clear + undo
      if ((await tourPage.locator(".queue-item").count()) === 0) {
        await tourPage.locator('[data-testid="load-sample-docs-btn"]').click();
        await tourPage.waitForSelector(".preview-surface .tok");
      }

      const clearBtn = tourPage.locator('[data-testid="queue-clear-btn"]');
      await clearBtn.waitFor({ state: "visible" });
      const titleTruncated = await tourPage
        .locator(".queue-pane .pane-title")
        .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      assert.equal(titleTruncated, false, "queue pane title must not truncate when clear button is visible");
      const initialCount = await tourPage.locator(".queue-item").count();
      assert.ok(initialCount >= 4, `expected at least 4 initial docs, got ${initialCount}`);

      // Add a blank doc with custom text so undo verifies edited content recovery
      await tourPage.getByRole("button", { name: "+ 空白" }).click();
      const editor = tourPage.locator("textarea.editor-textarea");
      const sentinelText = "紧急核对：联系人王小明，手机号 13800138000";
      await editor.fill(sentinelText);
      await tourPage.waitForTimeout(300);

      const countBeforeClear = await tourPage.locator(".queue-item").count();
      assert.equal(countBeforeClear, initialCount + 1);

      // Record mapping count before clearing queue
      const statusTextBefore = await tourPage.locator(".statusbar").innerText();
      const mapMatchBefore = statusTextBefore.match(/(?:共享映射|独立映射)：(\d+)\s*条/);
      assert.ok(mapMatchBefore && Number(mapMatchBefore[1]) > 0, `expected >0 mappings before clear, got: ${statusTextBefore}`);
      const mappingCountBefore = Number(mapMatchBefore[1]);

      // Click Clear Queue
      await clearBtn.click();
      await clearBtn.waitFor({ state: "detached" });

      assert.equal(await tourPage.locator(".queue-item").count(), 0, "queue should be empty after clear");
      assert.ok(
        await tourPage.getByRole("button", { name: /批量脱敏导出/ }).isDisabled(),
        "batch export button must be disabled when queue is empty"
      );

      // Verify session restoration mappings are preserved
      const statusTextAfter = await tourPage.locator(".statusbar").innerText();
      const mapMatchAfter = statusTextAfter.match(/(?:共享映射|独立映射)：(\d+)\s*条/);
      assert.ok(
        mapMatchAfter && Number(mapMatchAfter[1]) === mappingCountBefore,
        `expected session mappings (${mappingCountBefore}) to remain preserved after clear, got: ${statusTextAfter}`
      );

      // Verify toast with Undo action is visible
      const toast = tourPage.locator('[data-testid="toast"]');
      const toastAction = tourPage.locator('[data-testid="toast-action"]');
      await toast.waitFor({ state: "visible" });
      await toastAction.waitFor({ state: "visible" });
      assert.equal((await toastAction.innerText()).trim(), "撤销");

      // Capture screenshot of empty queue + preserved mappings + undo toast
      await tourPage.screenshot({ path: path.join(OUT_DIR, "28a-clear-queue-empty-with-undo.png"), fullPage: false });

      // Click Undo and verify full restoration
      await toastAction.click();
      await clearBtn.waitFor({ state: "visible" });
      assert.equal(await tourPage.locator(".queue-item").count(), countBeforeClear, "undo should restore all docs");
      assert.equal(await editor.inputValue(), sentinelText, "undo should restore edited document content");
    });

    await checkTour("E2E-29", "批量脱敏导出成功 Toast 一键清空队列、重新上传与阅后即焚边界", "29c-burn-session-boundary.png", async () => {
      // Open Batch Export modal and confirm export (without wmap passphrase)
      await tourPage.getByRole("button", { name: /批量脱敏导出/ }).click();
      const exportSheet = tourPage.locator(".sheet").filter({ hasText: "批量脱敏导出" });
      await exportSheet.waitFor({ state: "visible" });

      // Ensure modal does NOT add an extra auto-clear checkbox
      assert.ok(!(await exportSheet.innerText()).includes("导出后清空"), "export sheet should stay minimal without auto-clear toggle");

      // Uncheck .wmap so we can click export immediately
      const wmapCheckbox = exportSheet.locator("label", { hasText: ".wmap" }).locator('input[type="checkbox"]');
      if (await wmapCheckbox.isChecked()) {
        await wmapCheckbox.uncheck();
      }
      await exportSheet.getByTestId("export-confirm-btn").click();
      await exportSheet.waitFor({ state: "detached" });

      // Toast should show export summary (with "查看自检详情" when audit passes, or "清空队列")
      const toast = tourPage.locator('[data-testid="toast"]');
      const toastAction = tourPage.locator('[data-testid="toast-action"]');
      await toast.waitFor({ state: "visible" });
      await toastAction.waitFor({ state: "visible" });
      assert.ok(/(已导出|已按批次导出)/.test(await toast.innerText()), `expected export toast, got: ${await toast.innerText()}`);
      const toastActionText = (await toastAction.innerText()).trim();
      assert.ok(
        toastActionText === "查看自检详情" || toastActionText === "清空队列",
        `unexpected export toast action: ${toastActionText}`
      );

      await tourPage.screenshot({ path: path.join(OUT_DIR, "29a-export-toast-clear-btn.png"), fullPage: false });

      // Clear queue (from toast if "清空队列", otherwise via queue header clear button)
      const clearBtn = tourPage.locator('[data-testid="queue-clear-btn"]');
      if (toastActionText === "清空队列") {
        await toastAction.click();
      } else {
        await clearBtn.click();
      }
      await clearBtn.waitFor({ state: "detached" });
      assert.equal(await tourPage.locator(".queue-item").count(), 0);

      // Re-upload a new file directly via file input
      await tourPage.locator('input[type="file"]').first().setInputFiles({
        name: "下一批合同评审.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("新项目联系人：李华，联系电话 13912345678，合同金额 88万元。", "utf8"),
      });

      await clearBtn.waitFor({ state: "visible" });
      assert.equal(await tourPage.locator(".queue-item").count(), 1, "re-uploaded file should populate the cleared queue");
      await tourPage.waitForTimeout(300);
      const reuploadPreview = await tourPage.locator(".preview-surface").innerText();
      assert.ok((await tourPage.locator(".preview-surface .tok").count()) > 0, "re-uploaded file should render redacted tokens");
      assert.ok(!reuploadPreview.includes("13912345678"), "re-uploaded file phone number must be redacted immediately");

      // Capture screenshot of fresh batch after clear + re-upload
      await tourPage.screenshot({ path: path.join(OUT_DIR, "29b-reupload-after-export-clear.png"), fullPage: false });

      // Finally verify "按住即焚" (0.8s press-and-hold): short click must NOT burn, 0.8s hold wipes queue + session mappings
      const burnBtn = tourPage.locator('[data-testid="burn-hold-btn"]');
      await burnBtn.click();
      await tourPage.waitForTimeout(120);
      assert.equal(await tourPage.locator(".queue-item").count(), 1, "short click on burn button must not clear queue");
      const burnBox = await burnBtn.boundingBox();
      assert.ok(burnBox, "burn-hold-btn must be visible");
      await tourPage.mouse.move(burnBox.x + burnBox.width / 2, burnBox.y + burnBox.height / 2);
      await tourPage.mouse.down();
      await tourPage.waitForTimeout(950);
      await tourPage.mouse.up();
      await clearBtn.waitFor({ state: "detached" });
      assert.equal(await tourPage.locator(".queue-item").count(), 0);
      const statusBurn = await tourPage.locator(".statusbar").innerText();
      assert.ok(/(?:共享映射|独立映射)：0\s*条/.test(statusBurn), `expected 0 mappings after burn, got: ${statusBurn}`);
    });

    await checkTour("E2E-30", "批量还原页空态直接粘贴、文件导入与加密口令弹窗 (PassphraseSheet)", "30-restore-import-passphrase.png", async () => {
      // Load sample docs from empty-state quick action so we have active mappings
      await tourPage.locator('[data-testid="load-sample-docs-btn"]').click();
      await tourPage.waitForSelector(".preview-surface .tok");

      // Switch to Restore tab, clear existing restore items to test empty-queue direct paste
      await tourPage.locator(".segmented .seg-btn", { hasText: "批量还原" }).click();
      await tourPage.waitForSelector('[data-testid="restore-dropzone"]');

      // Remove existing demo items until empty
      while ((await tourPage.locator(".queue-item .queue-remove").count()) > 0) {
        await tourPage.locator(".queue-item .queue-remove").first().click({ force: true });
      }
      assert.equal(await tourPage.locator(".queue-item").count(), 0, "restore queue should be empty");
      assert.ok(
        await tourPage.locator('[data-testid="restore-import-files-btn"]').isVisible(),
        "restore queue must expose 导入 AI 返回稿 button"
      );
      assert.ok(
        await tourPage.locator('[data-testid="restore-add-blank-btn"]').isVisible(),
        "restore queue must expose + 粘贴文本 button"
      );
      assert.ok(
        await tourPage.locator('[data-testid="restore-load-demo-btn"]').isVisible(),
        "empty restore queue must expose secondary 加载演示稿 button"
      );

      // Direct paste/type into empty restore textarea must auto-create a restore doc and restore tokens
      const aiArea = tourPage.locator('[data-testid="restore-ai-textarea"]');
      assert.equal(await aiArea.isDisabled(), false, "empty restore textarea must NOT be disabled");
      await aiArea.fill("外部 AI 润色回复：请 〔企01〕能源集团有限公司 安排推进 〔项01〕。");
      await tourPage.waitForTimeout(250);
      assert.equal(await tourPage.locator(".queue-item").count(), 1, "typing into empty restore area should create a restore doc");
      const restoredPreview = await tourPage.locator(".preview-surface").innerText();
      assert.ok(restoredPreview.includes("请 华东能源集团有限公司 安排"), "token should restore to original org");

      // AI dropped the kept suffix (v0.3.58 keeps it by default): flagged first, restored once confirmed
      await aiArea.fill("外部 AI 润色回复：请 〔企01〕 安排推进 〔项01〕。");
      const dropped = tourPage.locator('[data-testid="restore-fuzzy-chip"]', { hasText: "省略类型后缀" });
      await dropped.first().waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="restore-fuzzy-summary-confirm-btn"]').click();
      await tourPage.waitForFunction(() =>
        document.querySelector(".preview-surface").innerText.includes("请 华东能源集团有限公司 安排")
      );

      // File import into restore queue
      await tourPage.locator('[data-testid="restore-file-input"]').setInputFiles({
        name: "AI修改回传.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("补充说明：〔企01〕已确认 [项01] 预算。", "utf8"),
      });
      await tourPage.waitForTimeout(200);
      assert.equal(await tourPage.locator(".queue-item").count(), 2, "importing file should append to restore queue");

      // Verify .wmap export uses PassphraseSheet (masked password) instead of window.prompt and closes on Esc
      await tourPage.getByRole("button", { name: /单独备份还原钥匙/ }).click();
      const passSheet = tourPage.locator('[data-testid="passphrase-sheet"]');
      await passSheet.waitFor({ state: "visible" });
      assert.equal(
        await tourPage.locator('[data-testid="passphrase-input"]').getAttribute("type"),
        "password",
        "passphrase input must be masked password field"
      );
      await tourPage.keyboard.press("Escape");
      await passSheet.waitFor({ state: "detached" });
    });

    async function selectPreviewPlainText(page, targetText) {
      const ok = await page.evaluate((needle) => {
        const surface = document.querySelector(".preview-surface");
        if (!surface) return false;
        const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node) {
          if (!node.parentElement?.closest(".tok")) {
            const idx = node.textContent?.indexOf(needle) ?? -1;
            if (idx >= 0) {
              const range = document.createRange();
              range.setStart(node, idx);
              range.setEnd(node, idx + needle.length);
              const sel = window.getSelection();
              sel.removeAllRanges();
              sel.addRange(range);
              return true;
            }
          }
          node = walker.nextNode();
        }
        return false;
      }, targetText);
      assert.ok(ok, `failed to find plain text "${targetText}" in preview-surface`);
      await page.locator(".preview-surface").dispatchEvent("mouseup");
    }

    await checkTour("E2E-31", "预览划词入库、原文编辑态免打扰、来源筛选与规则持久化", "31-selection-quick-dict-and-persist.png", async () => {
      await tourPage.locator(".segmented .seg-btn", { hasText: "批量脱敏" }).click();
      await tourPage.waitForSelector(".preview-surface .tok");

      // Verify source breakdown chips exist and filter works
      const breakdown = tourPage.locator('[data-testid="source-breakdown"]');
      await breakdown.waitFor({ state: "visible" });
      const firstChip = breakdown.locator(".source-count-chip").first();
      await firstChip.click();
      assert.ok((await firstChip.getAttribute("class")).includes("active"), "source chip should toggle active");
      await firstChip.click();

      // Add a doc with an unrecognized entity
      await tourPage.getByRole("button", { name: "+ 空白" }).click();
      const editor = tourPage.locator("textarea.editor-textarea");
      await editor.fill("关于天枢智造实验室联合研发的说明");
      await tourPage.waitForTimeout(200);

      // Q2: Selecting text inside left editor textarea MUST NOT show preview popover
      await editor.evaluate((el) => {
        el.focus();
        el.setSelectionRange(2, 9); // "天枢智造实验室"
      });
      await editor.dispatchEvent("mouseup");
      await tourPage.waitForTimeout(120);
      const popover = tourPage.locator('[data-testid="preview-selection-popover"]');
      assert.equal(await popover.isVisible(), false, "left editor textarea selection must not trigger popover");

      // Select plain text inside right preview-surface -> popover appears
      await selectPreviewPlainText(tourPage, "天枢智造实验室");
      await popover.waitFor({ state: "visible" });
      await tourPage.screenshot({ path: path.join(OUT_DIR, "31a-preview-selection-popover.png"), fullPage: false });

      // Click primary category "企" -> immediately redacted + toast with Undo
      await tourPage.locator('[data-testid="selection-cat-企"]').click();
      await tourPage.waitForTimeout(250);
      const afterPreview = await tourPage.locator(".preview-surface").innerText();
      assert.ok(!afterPreview.includes("天枢智造实验室"), "selected entity must be redacted immediately after quick-add");
      assert.ok(await tourPage.locator(".toast").innerText().then((t) => t.includes("天枢智造实验室") && t.includes("撤销")));

      // Toggle a rule switch and verify persistence across reload
      // (single-key 文号 chip: the 网址技术 group is partially on by default because 公网 IPv4 is opt-in)
      const ruleBarToggle = tourPage.locator('[data-testid="rule-bar-toggle"]');
      if ((await ruleBarToggle.getAttribute("aria-expanded")) !== "true") {
        await ruleBarToggle.click();
      }
      const docNoCheckbox = tourPage.locator('[data-testid="rule-docNo"] input[type="checkbox"]');
      assert.equal(await docNoCheckbox.isChecked(), true);
      await docNoCheckbox.uncheck();
      await tourPage.waitForTimeout(150);

      await tourPage.reload({ waitUntil: "networkidle" });
      await tourPage.waitForSelector(".titlebar");
      const docNoAfterReload = tourPage.locator('[data-testid="rule-docNo"] input[type="checkbox"]');
      assert.equal(await docNoAfterReload.isChecked(), false, "rule switch state must persist across reload");
      // Restore 文号 switch to checked for clean baseline
      await docNoAfterReload.check();
      await tourPage.waitForTimeout(150);
    });

    await checkTour("E2E-33", "预览划词全边界：更多分类、选区屏蔽、白名单冲突移出与开关自动开启及撤销", "33-preview-selection-edge-cases.png", async () => {
      await tourPage.locator(".segmented .seg-btn", { hasText: "批量脱敏" }).click();
      await tourPage.getByRole("button", { name: "+ 空白" }).click();
      const editor = tourPage.locator("textarea.editor-textarea");
      const longChunk = "这是一段超过四十个字符的超长说明文本用于验证预览区划选超过上限时不会误弹出脱敏词浮层";
      await editor.fill(
        `华东能源与国务院在云栖能源港召开星辰计划会议。\n第二行内容用于测试跨行选区。\n${longChunk}`
      );
      await tourPage.waitForTimeout(250);
      const popover = tourPage.locator('[data-testid="preview-selection-popover"]');

      // 1) Boundary: cross-token selection must NOT trigger popover
      await tourPage.evaluate(() => {
        const surface = document.querySelector(".preview-surface");
        const firstTok = surface.querySelector(".tok");
        const range = document.createRange();
        range.setStartBefore(firstTok);
        range.setEndAfter(firstTok.nextSibling);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      });
      await tourPage.locator(".preview-surface").dispatchEvent("mouseup");
      await tourPage.waitForTimeout(100);
      assert.equal(await popover.isVisible(), false, "selection crossing a redacted token must not open popover");

      // 2) Boundary: multi-line selection must NOT trigger popover
      await tourPage.evaluate(() => {
        const surface = document.querySelector(".preview-surface");
        const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node) {
          if (node.textContent?.includes("\n第二行")) {
            const idx = node.textContent.indexOf("会议。\n第二行");
            const range = document.createRange();
            range.setStart(node, idx);
            range.setEnd(node, idx + 7);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            break;
          }
          node = walker.nextNode();
        }
      });
      await tourPage.locator(".preview-surface").dispatchEvent("mouseup");
      await tourPage.waitForTimeout(100);
      assert.equal(await popover.isVisible(), false, "multi-line selection must not open popover");

      // 3) Boundary: >40 chars selection must NOT trigger popover
      await selectPreviewPlainText(tourPage, longChunk);
      await tourPage.waitForTimeout(100);
      assert.equal(await popover.isVisible(), false, "selection > 40 chars must not open popover");

      // (address sample avoids 区/县/市 suffixes, which the 地域 rule now redacts automatically)
      // 4) Q3 + Feedback #101: Quick bar has 5 direct cats (企/人/项/区/址) + 自定义 ▾ + 更多 ▾
      await selectPreviewPlainText(tourPage, "云栖能源港");
      await popover.waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="selection-cat-区"]').waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="selection-cat-址"]').waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="selection-cat-custom"]').waitFor({ state: "visible" });
      assert.equal(
        await tourPage.locator('[data-testid="selection-cat-敏"]').count(),
        0,
        "敏 should be merged into 自定义 ▾"
      );
      assert.equal(
        await tourPage.locator('[data-testid="selection-cat-词"]').count(),
        0,
        "词 should be merged into 自定义 ▾"
      );
      await tourPage.locator('[data-testid="selection-cat-custom"]').click();
      await tourPage.locator('[data-testid="selection-custom-menu"]').waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="selection-session-only-btn"]').waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="selection-cat-自"]').waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="selection-replace-toggle-btn"]').waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="selection-cat-more"]').click();
      await tourPage.locator('[data-testid="selection-more-menu"]').waitFor({ state: "visible" });
      await tourPage
        .locator('[data-testid="selection-more-menu"] [data-testid="selection-cat-域"]')
        .waitFor({ state: "visible" });
      await tourPage.screenshot({ path: path.join(OUT_DIR, "33a-preview-selection-more-menu.png"), fullPage: false });
      // Click promoted 址 directly on the primary quick bar
      await tourPage.locator('[data-testid="selection-cat-址"]').click();
      await tourPage.waitForTimeout(250);
      const afterAddrPreview = await tourPage.locator(".preview-surface").innerText();
      assert.ok(!afterAddrPreview.includes("云栖能源港"), "address term should be redacted via quick bar");
      assert.ok(afterAddrPreview.includes("〔址"), "address token should use 址 prefix");

      // 5) Q4: Whitelist conflict ("国务院") auto-removal + Undo restores whitelist
      await selectPreviewPlainText(tourPage, "国务院");
      await popover.waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="selection-cat-企"]').click();
      await tourPage.waitForTimeout(250);
      const afterWhitelistConflict = await tourPage.locator(".preview-surface").innerText();
      assert.ok(!afterWhitelistConflict.includes("国务院"), "whitelisted term must be redacted after auto-removing from whitelist");
      const conflictToastText = await tourPage.locator(".toast").innerText();
      assert.ok(conflictToastText.includes("从白名单移出"), `expected whitelist conflict message, got: ${conflictToastText}`);
      await tourPage.screenshot({ path: path.join(OUT_DIR, "33b-preview-selection-whitelist-undo.png"), fullPage: false });

      // Click Undo on toast -> restores whitelist & un-redacts 国务院
      await tourPage.locator(".toast .toast-action").click();
      await tourPage.waitForTimeout(250);
      const afterWhitelistUndo = await tourPage.locator(".preview-surface").innerText();
      assert.ok(afterWhitelistUndo.includes("国务院"), "undo must restore 国务院 back to whitelist and plain text");

      // 6) 关闭「单位 → 词库与模型单位」后划选单位入库 -> 自动开启，撤销后恢复关闭；「人名」不受影响
      const ruleToggle = tourPage.locator('[data-testid="rule-bar-toggle"]');
      if ((await ruleToggle.getAttribute("aria-expanded")) !== "true") {
        await ruleToggle.click();
      }
      const orgGroupTrigger = tourPage.locator('[data-testid="rule-group-org"] .rule-group-trigger');
      const personSwitch = tourPage.locator('[data-testid="rule-person"] input');
      await orgGroupTrigger.click();
      await tourPage.locator('[data-testid="rule-org"] input').uncheck();
      await tourPage.keyboard.press("Escape");
      await tourPage.waitForTimeout(200);
      assert.equal(await personSwitch.isChecked(), true);
      assert.ok((await orgGroupTrigger.innerText()).trim().startsWith("2/3"), "org group should show 2/3 after turning off dict/model org");

      // 项目名没有开关，入库后直接脱敏，不改动其他开关
      await selectPreviewPlainText(tourPage, "星辰计划");
      await popover.waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="selection-cat-项"]').click();
      await tourPage.waitForTimeout(250);
      assert.ok(!(await tourPage.locator(".preview-surface").innerText()).includes("星辰计划"), "project terms are always redacted");
      assert.ok((await orgGroupTrigger.innerText()).trim().startsWith("2/3"), "adding a project must not touch the org switch");
      await tourPage.locator(".toast .toast-action").click();
      await tourPage.waitForTimeout(250);

      await selectPreviewPlainText(tourPage, "星辰计划");
      await popover.waitFor({ state: "visible" });
      await tourPage.locator('[data-testid="selection-cat-企"]').click();
      await tourPage.waitForTimeout(250);
      assert.ok((await orgGroupTrigger.innerText()).trim().startsWith("3/3"), "org switch must re-enable to 3/3 when an org is added");
      assert.ok(!(await tourPage.locator(".preview-surface").innerText()).includes("星辰计划"));
      const autoEnableToast = await tourPage.locator(".toast").innerText();
      assert.ok(autoEnableToast.includes("已自动开启「单位」"), `expected auto-enable hint in toast, got: ${autoEnableToast}`);

      await tourPage.locator(".toast .toast-action").click();
      await tourPage.waitForTimeout(250);
      assert.ok((await orgGroupTrigger.innerText()).trim().startsWith("2/3"), "undo must restore the org switch");
      await orgGroupTrigger.click();
      await tourPage.locator('[data-testid="rule-org"] input').check();
      await tourPage.keyboard.press("Escape");
      await tourPage.waitForTimeout(150);
    });

    await checkTour("E2E-32", "原生暗黑模式切换、无闪烁持久化与双版官网预览图采集", "32-dark-mode-workspace.png", async () => {
      await tourPage.locator(".titlebar-right button", { hasText: "设置" }).click();
      await tourPage.waitForSelector(".settings-sheet");
      await tourPage.locator(".settings-nav-btn", { hasText: "安全与数据" }).click();

      // Verify dead placebo burnOnClose checkbox is replaced by honest mapping-history storage choice (memory-only option)
      const settingsText = await tourPage.locator(".settings-sheet").innerText();
      assert.ok(
        await tourPage.locator('[data-testid="history-mode-memory-only"]').isVisible(),
        "settings should offer honest memory-only mapping history option"
      );
      assert.ok(!settingsText.includes("关闭窗口时自动阅后即焚"), "placebo burnOnClose toggle must be removed");

      await tourPage.locator(".settings-nav-btn", { hasText: "通用与关于" }).click();
      await tourPage.locator('[data-testid="theme-mode-light"]').check();
      await tourPage.keyboard.press("Escape"); // Verify SettingsSheet closes via Esc
      await tourPage.locator(".settings-sheet").waitFor({ state: "detached" });
      await tourPage.waitForTimeout(150);
      assert.equal(await tourPage.evaluate(() => document.documentElement.dataset.theme), "light");

      // Switch to Dark Mode via Settings and verify persistence across reload
      await tourPage.locator(".titlebar-right button", { hasText: "设置" }).click();
      await tourPage.waitForSelector(".settings-sheet");
      await tourPage.locator(".settings-nav-btn", { hasText: "通用与关于" }).click();
      await tourPage.locator('[data-testid="theme-mode-dark"]').check();
      await tourPage.keyboard.press("Escape");
      await tourPage.locator(".settings-sheet").waitFor({ state: "detached" });
      await tourPage.waitForTimeout(150);
      assert.equal(await tourPage.evaluate(() => document.documentElement.dataset.theme), "dark");

      await tourPage.reload({ waitUntil: "networkidle" });
      await tourPage.waitForSelector(".titlebar");
      assert.equal(
        await tourPage.evaluate(() => document.documentElement.dataset.theme),
        "dark",
        "dark theme must persist across reload without reverting"
      );

      // 官网预览图：在干净页面里加载示例文档，不带测试数据和提示条
      for (const [theme, file] of [["light", "app-preview.png"], ["dark", "app-preview-dark.png"]]) {
        const context = await tourPage.context().browser().newContext({
          viewport: { width: 1320, height: 840 },
          deviceScaleFactor: 2,
          colorScheme: theme,
        });
        const clean = await context.newPage();
        await clean.addInitScript(() =>
          localStorage.setItem(
            "wuming_redaction_settings_v1",
            JSON.stringify({ version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true })
          )
        );
        await clean.goto(tourPage.url(), { waitUntil: "networkidle" });
        await clean.locator('[data-testid="load-sample-docs-btn"]').click();
        await clean.waitForSelector(".preview-surface .tok");
        await clean.locator(".toast").waitFor({ state: "detached", timeout: 15000 });
        await clean.screenshot({ path: path.resolve("website", file) });
        await context.close();
      }
    });

    await checkTour("E2E-34", "第一批增量：剪贴板速脱速还、仅本次划词补脱、低置信度核对与元数据净化明细", "34-batch1-incremental.png", async () => {
      // Load sample docs so we have Office files (.docx/.xlsx) + model hits
      await tourPage.locator('[data-testid="load-sample-docs-btn"]').click();
      await tourPage.waitForSelector(".preview-surface .tok");

      // 1) Low-confidence review navigation button & ArrowDown jump
      const lowConfBtn = tourPage.locator('[data-testid="next-low-conf-btn"]');
      if ((await lowConfBtn.count()) > 0) {
        await lowConfBtn.click();
        await tourPage.locator(".token-inspector").waitFor({ state: "visible" });
        await tourPage.locator(".token-inspector button", { hasText: "关闭" }).click();
      }

      // 2) ExportSheet Office metadata inspection summary & scrub toggle persistence
      await tourPage.getByRole("button", { name: /批量脱敏导出/ }).click();
      const scrubToggle = tourPage.locator('[data-testid="scrub-metadata-toggle"]');
      await scrubToggle.waitFor({ state: "visible" });
      assert.equal(await scrubToggle.isChecked(), true, "scrubOfficeMetadata must default to true");
      const metaSummary = await tourPage.locator('[data-testid="metadata-summary-bar"]').innerText();
      assert.ok(metaSummary.includes("已发现"), `expected metadata summary, got: ${metaSummary}`);
      await tourPage.keyboard.press("Escape");
      await scrubToggle.waitFor({ state: "detached" });

      // 3) Settings global shortcut toggle
      await tourPage.locator(".titlebar-right button", { hasText: "设置" }).click();
      await tourPage.locator(".settings-nav-btn", { hasText: "脱敏与还原" }).click();
      const gsToggle = tourPage.locator('[data-testid="global-shortcut-toggle"]');
      await gsToggle.waitFor({ state: "visible" });
      assert.equal(await gsToggle.isChecked(), true, "global shortcut should default to enabled");
      await tourPage.keyboard.press("Escape");
      await tourPage.locator(".settings-sheet").waitFor({ state: "detached" });

      // 4) Quick Clipboard Redact -> Restore micro-interaction
      await tourPage.locator('[data-testid="quick-clipboard-btn"]').click();
      const quickSheet = tourPage.locator('[data-testid="quick-clipboard-sheet"]');
      await quickSheet.waitFor({ state: "visible" });
      const quickInput = tourPage.locator('[data-testid="quick-clip-input"]');
      await quickInput.fill("请华东能源集团有限公司王经理核对手机号 13800138000。");
      await tourPage.waitForTimeout(250);
      const quickPreviewText = await tourPage.locator('[data-testid="quick-clip-preview"]').innerText();
      assert.ok(quickPreviewText.includes("〔企01〕"), "quick redact must redact org");
      assert.ok(!quickPreviewText.includes("13800138000"), "quick redact must redact phone");

      // Switch to Quick Restore tab and verify restore preview works
      await tourPage.locator('[data-testid="quick-mode-restore"]').click();
      await quickInput.fill("AI润色回复：已通知 〔企01〕 核实。");
      await tourPage.waitForTimeout(250);
      const quickRestoreText = await tourPage.locator('[data-testid="quick-clip-preview"]').innerText();
      assert.ok(quickRestoreText.includes("华东能源集团有限公司"), "quick restore must restore org token");
      await tourPage.keyboard.press("Escape");
      await quickSheet.waitFor({ state: "detached" });
    });

    await checkTour("E2E-35", "本地安全白盒浮层观测指标与 10 秒可交互原理演练（零队列污染）", "35-security-whitebox-walkthrough.png", async () => {
      const queueCountBefore = await tourPage.locator(".queue-item").count();
      assert.ok(queueCountBefore > 0, "sample queue should already be loaded");

      // Open Local Security White-box Popover
      await tourPage.locator('[data-testid="security-whitebox-trigger"]').click();
      const popover = tourPage.locator('[data-testid="security-whitebox-popover"]');
      await popover.waitFor({ state: "visible" });

      const outboundText = await tourPage.locator('[data-testid="security-outbound-count"]').innerText();
      assert.equal(outboundText.trim(), "0 次", `expected 0 outbound requests, got: ${outboundText}`);

      const durationText = await tourPage.locator('[data-testid="security-duration-label"]').innerText();
      assert.ok(durationText.includes("ms"), `expected redaction duration in ms, got: ${durationText}`);

      const dictHits = Number((await tourPage.locator('[data-testid="security-layer-dict"]').innerText()).trim());
      const regexHits = Number((await tourPage.locator('[data-testid="security-layer-regex"]').innerText()).trim());
      const modelHits = Number((await tourPage.locator('[data-testid="security-layer-model"]').innerText()).trim());
      assert.ok(dictHits + regexHits + modelHits > 0, "3-layer hit counts should be > 0 after redaction");

      // Open 10-second interactive walkthrough from popover
      await tourPage.locator('[data-testid="open-walkthrough-btn"]').click();
      const wtModal = tourPage.locator('[data-testid="walkthrough-modal"]');
      await wtModal.waitFor({ state: "visible" });

      // Step 1: 原文在本地
      await tourPage.locator('[data-testid="walkthrough-stage-1"]').waitFor({ state: "visible" });
      const stage1Text = await tourPage.locator('[data-testid="walkthrough-stage-1"]').innerText();
      assert.ok(stage1Text.includes("星辰智造科技有限公司"), "step 1 should show local original text");

      // Step 2: 本地确定性替换 + .wmap key boundary statement
      await tourPage.locator('[data-testid="walkthrough-next"]').click();
      await tourPage.locator('[data-testid="walkthrough-stage-2"]').waitFor({ state: "visible" });
      const boundary2 = await tourPage.locator('[data-testid="walkthrough-boundary-tag"]').innerText();
      assert.ok(boundary2.includes("原文与钥匙均未离开本机"), `expected boundary tag, got: ${boundary2}`);
      const stage2Text = await tourPage.locator('[data-testid="walkthrough-stage-2"]').innerText();
      assert.ok(stage2Text.includes("〔企01〕") && stage2Text.includes("〔人01〕") && stage2Text.includes("〔金01〕"));

      // Step 3: 外部 AI 仅见占位符
      await tourPage.locator('[data-testid="walkthrough-next"]').click();
      await tourPage.locator('[data-testid="walkthrough-stage-3"]').waitFor({ state: "visible" });

      // Step 4: 本地单遍无损还原
      await tourPage.locator('[data-testid="walkthrough-next"]').click();
      await tourPage.locator('[data-testid="walkthrough-stage-4"]').waitFor({ state: "visible" });
      const stage4Text = await tourPage.locator('[data-testid="walkthrough-stage-4"]').innerText();
      assert.ok(stage4Text.includes("星辰智造科技有限公司") && stage4Text.includes("380"), "step 4 should show restored entities");

      // Close via Finish button and verify main queue is untouched
      await tourPage.locator('[data-testid="walkthrough-finish"]').click();
      await wtModal.waitFor({ state: "detached" });
      const queueCountAfter = await tourPage.locator(".queue-item").count();
      assert.equal(queueCountAfter, queueCountBefore, "walkthrough must not pollute main document queue");
    });

    await checkTour("E2E-36", "项目/客户级本地脱敏 Profile 增删改查与切换实时重脱生效", "36-profile-switcher-live-reredact.png", async () => {
      // Add a blank doc with a project-specific entity not in default dict
      await tourPage.locator(".queue-header-actions button", { hasText: "+ 空白" }).click();
      await tourPage.waitForTimeout(150);
      const editor = tourPage.locator(".editor-textarea");
      await editor.fill("本项目由量子星图科技承建，接口人联系邮箱 dev@example.com。");
      await tourPage.waitForTimeout(250);

      // Under default profile "通用", 量子星图科技 should NOT be redacted yet
      const previewDefault = await tourPage.locator(".preview-surface").innerText();
      assert.ok(previewDefault.includes("量子星图科技"), "under default profile, project-specific term should remain plain");

      // Create new project profile "星辰审计项目"
      await tourPage.locator('[data-testid="profile-switcher-trigger"]').click();
      await tourPage.locator('[data-testid="profile-create-btn"]').click();
      await tourPage.locator('[data-testid="profile-create-input"]').fill("星辰审计项目");
      await tourPage.locator('[data-testid="profile-create-confirm-btn"]').click();
      await tourPage.locator('[data-testid="profile-modal"]').waitFor({ state: "detached" });
      assert.equal(
        (await tourPage.locator('[data-testid="profile-active-name"]').innerText()).trim(),
        "星辰审计项目"
      );

      // Go to 词库与白名单 tab and add project-specific term "量子星图科技"
      await tourPage.locator('[data-testid="dict-tab-btn"]').click();
      const hintText = await tourPage.locator('[data-testid="dict-profile-hint"]').innerText();
      assert.ok(hintText.includes("星辰审计项目") && hintText.includes("叠加"), `expected overlay hint, got: ${hintText}`);

      await tourPage.locator('[data-testid="dict-single-add-toggle-btn"]').click();
      await tourPage.locator('input[placeholder*="输入单位全称"]').fill("量子星图科技");
      await tourPage.locator('[data-testid="dict-single-add-row"] button', { hasText: "添加" }).click();
      await tourPage.waitForTimeout(200);

      // Switch back to 批量脱敏 and verify 量子星图科技 is immediately redacted
      await tourPage.locator(".seg-btn", { hasText: "批量脱敏" }).click();
      await tourPage.waitForTimeout(250);
      const previewProject = await tourPage.locator(".preview-surface").innerText();
      assert.ok(!previewProject.includes("量子星图科技"), "project profile must redact 量子星图科技");
      assert.ok(previewProject.includes("〔企01〕"), "project profile must replace 量子星图科技 with 〔企01〕");

      // Switch back to 通用 -> live re-redaction restores 量子星图科技 to plain text
      await tourPage.locator('[data-testid="profile-switcher-trigger"]').click();
      await tourPage.locator('[data-testid="profile-option-default"]').click();
      await tourPage.waitForTimeout(250);
      const previewBackDefault = await tourPage.locator(".preview-surface").innerText();
      assert.ok(previewBackDefault.includes("量子星图科技"), "switching back to default must immediately re-redact without project terms");

      // Switch back to 星辰审计项目 -> rename to 星辰审计二期 -> delete -> auto switch to 通用
      await tourPage.locator('[data-testid="profile-switcher-trigger"]').click();
      await tourPage.locator(".profile-menu-item", { hasText: "星辰审计项目" }).click();
      await tourPage.waitForTimeout(250);
      assert.ok(!(await tourPage.locator(".preview-surface").innerText()).includes("量子星图科技"));

      await tourPage.locator('[data-testid="profile-switcher-trigger"]').click();
      await tourPage.locator('[data-testid="profile-manage-btn"]').click();
      await tourPage.locator('[data-testid="profile-rename-input"]').fill("星辰审计二期");
      await tourPage.locator('[data-testid="profile-rename-confirm-btn"]').click();
      await tourPage.locator('[data-testid="profile-modal"]').waitFor({ state: "detached" });
      assert.equal(
        (await tourPage.locator('[data-testid="profile-active-name"]').innerText()).trim(),
        "星辰审计二期"
      );

      // Delete 星辰审计二期 and verify automatic fallback to 通用 + live re-redaction
      await tourPage.locator('[data-testid="profile-switcher-trigger"]').click();
      await tourPage.locator('[data-testid="profile-manage-btn"]').click();
      await tourPage.locator('[data-testid="profile-delete-btn"]').click();
      await tourPage.locator('[data-testid="profile-delete-confirm-btn"]').click();
      await tourPage.locator('[data-testid="profile-modal"]').waitFor({ state: "detached" });
      await tourPage.waitForTimeout(250);
      assert.equal(
        (await tourPage.locator('[data-testid="profile-active-name"]').innerText()).trim(),
        "通用"
      );
      assert.ok(
        (await tourPage.locator(".preview-surface").innerText()).includes("量子星图科技"),
        "after deleting project profile, preview must revert to default dictionary"
      );
    });

    await checkTour("E2E-37", "合并后「用户群 / 联系我们」弹窗（过期提示、遮罩关闭与浅色/暗色主题截图）", "37-user-group-modal.png", async () => {
      assert.equal(
        await tourPage.locator('[data-testid="user-group-btn"]').count(),
        0,
        "must not render separate user-group-btn"
      );

      // Verify titlebar right controls do not overflow horizontally
      const titlebarOverflow = await tourPage.evaluate(() => {
        const tb = document.querySelector(".titlebar");
        return tb ? tb.scrollWidth > tb.clientWidth + 1 : true;
      });
      assert.equal(titlebarOverflow, false, "titlebar must not overflow horizontally");

      // 用户交流群 entry lives in the titlebar help menu
      await tourPage.locator('[data-testid="help-menu-btn"]').click();
      const contactBtn = tourPage.locator('[data-testid="contact-us-btn"]');
      await contactBtn.waitFor({ state: "visible" });
      assert.ok((await contactBtn.innerText()).includes("用户交流群"), "help menu should expose 用户交流群 entry");
      await contactBtn.click();
      const sheet = tourPage.locator('[data-testid="contact-sheet"]');
      await sheet.waitFor({ state: "visible" });

      const expireNote = await sheet.locator('[data-testid="user-group-expire-note"]').innerText();
      assert.ok(
        expireNote.includes("如果群二维码已过期") && expireNote.includes("拉你进入脱敏用户交流群"),
        `expected expire hint text, got: ${expireNote}`
      );

      // Verify backdrop click closes modal
      await tourPage.locator('[data-testid="contact-backdrop"]').click({ position: { x: 10, y: 10 } });
      await sheet.waitFor({ state: "detached" });

      // Reopen for dark-mode and light-mode verification screenshots
      await tourPage.locator('[data-testid="help-menu-btn"]').click();
      await contactBtn.click();
      await sheet.waitFor({ state: "visible" });
      await tourPage.evaluate(() => {
        document.documentElement.dataset.theme = "dark";
      });
      await tourPage.waitForTimeout(100);
      await tourPage.screenshot({ path: path.join(OUT_DIR, "37b-user-group-modal-dark.png") });
      await tourPage.evaluate(() => {
        document.documentElement.dataset.theme = "light";
      });
      await tourPage.waitForTimeout(100);
      await tourPage.locator('[data-testid="contact-backdrop"]').click({ position: { x: 10, y: 10 } });
      await sheet.waitFor({ state: "detached" });
    });

    await checkTour("E2E-38", "词库自动保存标识、共用词库导出与旧任务清理入口", "38-shared-dict-and-cleanup.png", async () => {
      // Seed mock storage stats with 5 task batches, 2 older than 30 days
      await tourPage.evaluate(() => {
        window.localStorage.setItem(
          "wuming_redaction_mock_storage_stats_v1",
          JSON.stringify({
            batchCount: 5,
            totalBytes: 4 * 1024 * 1024,
            oldBatchCount: 2,
            oldBatchBytes: 1.5 * 1024 * 1024,
            olderThanDays: 30,
          })
        );
      });

      // Verify DictView clean header (no permanent green badge) & flash indicator on edit + shared export toast
      await tourPage.locator('[data-testid="dict-tab-btn"]').click();
      // 没有改动时提示为空（v0.3.61 起只在真正写入后才出现文字）
      const flash = tourPage.locator('[data-testid="dict-autosave-flash"]');
      await flash.waitFor({ state: "attached" });
      assert.equal((await flash.innerText()).trim(), "", "没有改动时不应显示已保存");
      assert.equal(
        await tourPage.locator('[data-testid="dict-autosave-badge"]').count(),
        0,
        "常驻已自动保存绿标应已移除"
      );
      await tourPage.locator('[data-testid="dict-more-menu-btn"]').click(); // export lives in 「更多 ▾」
      await tourPage.locator('[data-testid="dict-export-toml-btn"]').click();
      const toastText = await tourPage.locator(".toast").innerText();
      assert.ok(
        toastText.includes("自定义词库") && toastText.includes("不影响本机词库"),
        `expected reassuring export toast, got: ${toastText}`
      );
      await tourPage.screenshot({ path: path.join(OUT_DIR, "38a-dict-autosave.png") });

      // Open Settings -> 安全与数据 tab and verify two-bucket explanation + cleanup button
      await tourPage.locator(".titlebar-right button", { hasText: "设置" }).click();
      await tourPage.waitForSelector(".settings-sheet");
      await tourPage.locator(".settings-nav button", { hasText: "安全与数据" }).click();
      const subdirsText = await tourPage.locator(".export-dir-subdirs").innerText();
      assert.ok(
        subdirsText.includes("独立任务文件夹") && subdirsText.includes("自定义词库自动保存在软件内"),
        `expected clean export dir explanation, got: ${subdirsText}`
      );
      const storageRow = tourPage.locator('[data-testid="export-storage-row"]');
      await storageRow.waitFor({ state: "visible" });
      assert.ok(
        (await storageRow.innerText()).includes("5 个任务文件夹"),
        "expected seeded 5 task batch folders in storage stats"
      );

      // Click cleanup button and verify old batches are moved & stats update to 3 remaining
      await tourPage.locator('[data-testid="cleanup-old-batches-btn"]').click();
      await tourPage.waitForTimeout(150);
      const afterText = await storageRow.innerText();
      assert.ok(
        afterText.includes("3 个任务文件夹") && afterText.includes("暂无 30 天前旧任务"),
        `expected updated storage stats after cleanup, got: ${afterText}`
      );
    });

    await tourContext.close();
    assert.equal(consoleErrors.length, 0, `unexpected console errors: ${consoleErrors.join("; ")}`);
    assert.equal(pageErrors.length, 0, `unexpected page errors: ${pageErrors.join("; ")}`);

    fs.writeFileSync(
      path.join(OUT_DIR, "results.json"),
      JSON.stringify({ passed: results.length, failed: 0, consoleErrors, pageErrors, results }, null, 2)
    );
    console.log(`\nALL ${results.length} E2E CHECKS PASSED (0 console errors, 0 page errors).`);
  } finally {
    if (browser) await browser.close();
    vite.kill("SIGTERM");
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
