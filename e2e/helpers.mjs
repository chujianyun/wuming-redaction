// 网页回归共用的入口和截图目录。界面改名或流程变化时，先改这里。
import os from "node:os";
import path from "node:path";

/** 截图默认写到临时目录，不覆盖 docs/test-reports 里的历史报告。 */
export const outDir = (name) => path.join(os.tmpdir(), "wuming-e2e", name);

export const openTab = (page, name) => page.locator(".segmented .seg-btn", { hasText: name }).click();

/** 还原页默认是空的：点「加载演示稿」，用当前勾选的脱敏稿生成还原稿。 */
export async function openRestoreDemo(page) {
  await openTab(page, "文档还原");
  await page.getByTestId("restore-empty-load-demo-btn").click();
  await page.getByTestId("restore-ai-textarea").waitFor();
}

/** 选用「本次脱敏」产生的钥匙，并等到正文出现还原结果。 */
export async function useSessionKey(page) {
  await page.getByRole("button", { name: /^用本次脱敏/ }).click();
  await page.locator(".preview-surface :is(.tok-restored, .tok-fuzzy)").first().waitFor();
}

/** 新建一份还原稿并粘贴文本，再用本次脱敏的钥匙还原。 */
export async function pasteAndRestore(page, text) {
  await openTab(page, "文档还原");
  await page.getByTestId("restore-add-blank-btn").click();
  await page.getByTestId("restore-ai-textarea").fill(text);
  await useSessionKey(page);
}

/** 把虚构文本放进替身剪贴板（不碰系统剪贴板、不弹权限），再点「从剪贴板新建」。 */
export async function newFromClipboard(page, text) {
  await page.evaluate((text) => {
    window.__clip = text;
    // 脚本自带替身时沿用它（同样读写 window.__clip）。
    if (!Object.hasOwn(navigator, "clipboard")) Object.defineProperty(navigator, "clipboard", {
      value: { readText: async () => window.__clip, writeText: async (t) => { window.__clip = t; } },
    });
  }, text);
  await page.getByTestId("quick-paste-redact-btn").click();
  await page.waitForFunction((t) => document.querySelector('[data-testid="redact-source-textarea"]')?.value === t, text);
}

/** 点导出，在确认弹窗里保存。 */
export async function exportRestored(page) {
  await page.getByTestId("restore-batch-export-btn").click();
  await page.getByTestId("restore-export-confirm-btn").click();
}
