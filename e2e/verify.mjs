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

    await page.goto(URL, { waitUntil: "networkidle" });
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
      assert.ok(await page.locator(".disclaimer-bar").isVisible(), "disclaimer bar must be visible");
      assert.ok(await page.locator(".trust-trigger").isVisible(), "offline trust badge must be visible");
    });

    await check("E2E-02", "点击脱敏标记弹出核对气泡 (Token Inspector)", "02-token-inspector.png", async () => {
      await page.locator(".preview-surface .tok", { hasText: "〔企01〕" }).first().click();
      const inspector = page.locator(".token-inspector");
      await inspector.waitFor({ state: "visible" });
      const text = await inspector.innerText();
      assert.ok(text.includes("华东能源集团有限公司"), "inspector should reveal original text");
      assert.ok(text.includes("自定义词库"), "inspector should show source label");
      assert.ok(text.includes("加入白名单"), "inspector should provide whitelist action");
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
      assert.ok(gateText.includes("疑似被 AI 改写标记"), "gate bar must warn on fuzzy token");
      const fuzzyCount = await page.locator(".preview-surface .tok-fuzzy").count();
      assert.equal(fuzzyCount, 1, "expected 1 amber fuzzy token in preview");
      const restoredCount = await page.locator(".preview-surface .tok-restored").count();
      assert.ok(restoredCount >= 5, "expected multiple green restored tokens in preview");
    });

    await check("E2E-05", "人工确认疑似项后进入全部零残留绿灯状态", "05-restore-zero-residual.png", async () => {
      await page.locator(".gate-bar button", { hasText: "全部文档一键确认" }).click();
      await page.waitForSelector(".gate-bar.ok");
      const gateText = await page.locator(".gate-bar.ok").innerText();
      assert.ok(gateText.includes("全部零残留"), "gate bar must turn green with zero residual");
      assert.equal(await page.locator(".preview-surface .tok-fuzzy").count(), 0, "fuzzy tokens in preview must drop to 0");
    });

    await check("E2E-06", "词库可视化列表、快速添加与白名单管理", "06-dict-whitelist.png", async () => {
      await page.locator(".seg-btn", { hasText: "词库与白名单" }).click();
      await page.waitForSelector(".dict-list");
      const beforeRows = await page.locator(".dict-row").count();
      await page.fill('input[placeholder*="输入全称或姓名"]', "华南新能源有限公司");
      await page.fill('input[placeholder*="简称/别称"]', "华南新能");
      await page.locator(".dict-add-row button", { hasText: "添加" }).first().click();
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
        "浙大 AIguard-0.6B-PII-Chinese",
        "多语言 BERT-NER (INT8)",
      ]) {
        assert.ok(sheetText.includes(modelName), `settings should list ${modelName}`);
      }
      assert.ok(!sheetText.includes("39 MB"), "settings must not contain misleading 39 MB ONNX text");
      assert.ok(!sheetText.includes("AstrLink Guard"), "settings must use honest 内置启发式基线 name");
    });

    await check("E2E-08", "完整安全合规与免责声明弹窗", "08-disclaimer-modal.png", async () => {
      await page.locator(".settings-sheet button", { hasText: "完成" }).click();
      await page.locator(".disclaimer-bar button", { hasText: "查看完整声明" }).click();
      await page.waitForSelector(".sheet");
      const modalText = await page.locator(".sheet").innerText();
      assert.ok(modalText.includes("安全合规与免责声明"));
      assert.ok(modalText.includes("不推荐使用本工具"));
      await page.locator(".sheet button", { hasText: "我已知晓" }).click();
    });

    await check("E2E-09", "状态栏与信任卡片文案及严格纯离线模式持久化", "09-strict-offline-mode.png", async () => {
      const trustBtn = page.locator(".trust-trigger");
      assert.ok(
        (await trustBtn.innerText()).includes("文档处理纯本机离线 · 仅模型按需下载"),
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
      await page.waitForSelector(".tok");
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
        (await page.locator(".trust-trigger").innerText()).includes("文档处理纯本机离线 · 仅模型按需下载"),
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
      const aiguardDownloadBtn = page.locator('[data-testid="model-download-btn-aiguard"]');
      const aiguardImportBtn = page.locator('[data-testid="model-import-btn-aiguard"]');
      assert.ok(await uieDownloadBtn.isVisible(), "uninstalled ONNX model must show download button");
      assert.equal(await uieDownloadBtn.isDisabled(), false, "ONNX model with downloadAvailable=true must allow one-click download");
      assert.ok(await uieImportBtn.isVisible(), "uninstalled model must show manual import button");
      assert.ok(await aiguardDownloadBtn.isVisible(), "uninstalled GGUF model must show download button");
      assert.ok(await aiguardDownloadBtn.isDisabled(), "download button must be disabled when downloadAvailable=false and no custom source");
      assert.ok(await aiguardImportBtn.isVisible(), "uninstalled GGUF model must show manual import button");
      assert.ok(await page.locator('[data-testid="model-unavailable-hint-aiguard"]').isVisible(), "hint must explain why download is disabled");

      // Turn on strict offline mode and verify download + source settings are hidden
      await page.locator(".settings-nav-btn", { hasText: "安全与数据" }).click();
      await page.locator('[data-testid="strict-offline-toggle"]').check();
      await page.locator(".settings-nav-btn", { hasText: "离线模型" }).click();
      assert.equal(await uieDownloadBtn.count(), 0, "download button must be hidden in strict offline mode");
      assert.equal(await aiguardDownloadBtn.count(), 0, "GGUF download button must be hidden in strict offline mode");
      assert.equal(await page.locator('[data-testid="toggle-source-panel-btn"]').count(), 0, "source settings toggle must be hidden in strict offline mode");
      assert.ok(await uieImportBtn.isVisible(), "manual import must remain available in strict offline mode");

      // Turn strict offline mode back off and configure custom source URL
      await page.locator(".settings-nav-btn", { hasText: "安全与数据" }).click();
      await page.locator('[data-testid="strict-offline-toggle"]').uncheck();
      await page.locator(".settings-nav-btn", { hasText: "离线模型" }).click();

      await page.locator('[data-testid="toggle-source-panel-btn"]').click();
      await page.waitForSelector('[data-testid="source-config-panel"]');
      await page.fill('[data-testid="custom-source-url-input"]', "https://models.internal.corp/wredaction");
      await page.locator('[data-testid="save-source-url-btn"]').click();
      assert.equal(await aiguardDownloadBtn.isDisabled(), false, "custom source URL should enable download button");

      await page.locator('[data-testid="rescan-models-btn"]').click();
      await page.waitForSelector(".toast");
      assert.ok((await page.locator(".toast").innerText()).includes("已刷新本地离线模型目录"));
    });

    await check("E2E-11", "在线下载进度、取消、失败重试及安装后不自动切换", "11-models-download-progress.png", async () => {
      // 1) Start download and cancel mid-flight
      await page.locator('[data-testid="model-download-btn-aiguard"]').click();
      const aiguardProgress = page.locator('[data-testid="model-progress-aiguard"]');
      await aiguardProgress.waitFor({ state: "visible" });
      const progText = await aiguardProgress.innerText();
      assert.ok(progText.includes("%"), "progress bar should display percentage");
      await page.locator('[data-testid="model-cancel-btn-aiguard"]').click();
      await aiguardProgress.waitFor({ state: "detached" });
      assert.ok(await page.locator('[data-testid="model-download-btn-aiguard"]').isVisible(), "cancelled model should return to uninstalled state");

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

      // 2) Verify GGUF engine pending badge & disabled enable input even after manual import
      const ggufBadge = page.locator('[data-testid="model-engine-pending-aiguard"]');
      await ggufBadge.waitFor({ state: "visible" });
      assert.ok((await ggufBadge.innerText()).includes("GGUF 引擎即将支持"), "aiguard must show GGUF engine pending badge");
      await page.locator('[data-testid="model-import-btn-aiguard"]').click();
      await page.locator('[data-testid="model-verify-badge-aiguard"]').waitFor({ state: "visible" });
      assert.equal(
        await page.locator('[data-testid="model-enable-aiguard"]').isDisabled(),
        true,
        "GGUF model enable control must remain disabled while engineReady=false"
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
      await page.locator(".settings-nav-btn", { hasText: "安全与数据" }).click();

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
      await page.waitForSelector(".tok");
      await page.locator(".titlebar button", { hasText: "设置" }).click();
      await page.waitForSelector(".settings-sheet");
      await page.locator(".settings-nav-btn", { hasText: "安全与数据" }).click();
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
      const strictToggle = page.locator('[data-testid="strict-offline-toggle"]');
      await strictToggle.check();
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
      await strictToggle.uncheck();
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
      assert.ok(bannerText.includes("立即重启更新"), "banner must have install button");
      assert.ok(bannerText.includes("稍后"), "banner must have dismiss button");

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
      assert.ok(await page.locator(".preview-surface").isVisible(), "main workspace must remain undisturbed");

      // Re-open Settings -> 安全与数据 to confirm ready_to_install button is still accessible
      await page.locator(".titlebar button", { hasText: "设置" }).click();
      await page.waitForSelector(".settings-sheet");
      await page.locator(".settings-nav-btn", { hasText: "安全与数据" }).click();
      await page.locator('[data-testid="settings-install-update-btn"]').waitFor({ state: "visible" });
      await page.locator(".settings-sheet button", { hasText: "完成" }).click();
    });

    await check("E2E-18", "词库与白名单跨刷新自动持久化与导入/恢复入口", "18-dict-persistence.png", async () => {
      await page.locator(".segmented .seg-btn", { hasText: "词库与白名单" }).click();
      await page.waitForSelector(".dict-grid");

      // Verify 导入配置 & 恢复默认示例 buttons exist
      assert.ok(
        await page.locator(".dict-grid button", { hasText: "导入配置" }).isVisible(),
        "导入配置 button must be visible"
      );
      assert.ok(
        await page.locator(".dict-grid button", { hasText: "恢复默认示例" }).isVisible(),
        "恢复默认示例 button must be visible"
      );

      // Add a new organization and a new whitelist entry
      const primaryInput = page.locator('input[placeholder*="输入全称或姓名"]');
      await primaryInput.fill("杭州云澜科技有限公司");
      const aliasInput = page.locator('input[placeholder*="简称/别称"]');
      await aliasInput.fill("云澜科技");
      await page.locator(".dict-add-row button", { hasText: "添加" }).first().click();

      const wlInput = page.locator('input[placeholder*="输入机构或专有名词"]');
      await wlInput.fill("国家能源局");
      await page.locator(".dict-add-row button", { hasText: "添加" }).nth(1).click();

      await page.waitForTimeout(200);
      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".segmented .seg-btn", { hasText: "词库与白名单" }).click();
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
      await page.locator(".queue-pane button").first().click();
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
