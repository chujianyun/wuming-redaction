// Fake numbers in the browser: the preview generator matches Rust (`fixtures-fake-number-cases.json`),
// and in the real UI redacting twice changes nothing, real values are still redacted, and the
// restore page brings every original back.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1502);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const cases = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures-fake-number-cases.json"), "utf8"));

// [label, real-looking value, what it must become, number of that kind (phones share a counter)]
const LINES = [
  ["联系电话", "18987803259", "10900139001"],
  ["座机", "0871-65123456", "012-00001002"],
  ["服务热线", "400-820-8820", "400-200-1003"],
  ["车牌", "云A12345", "京AX0001X"],
  ["车牌", "粤BD12345", "京AX0002X"],
  ["身份证号", "11010519491231002X", "11010119901301001X"],
  ["护照号", "E12345678", "E0001002X"],
  ["港澳通行证号", "C12345678", "C0001003X"],
  ["银行账号", "6222020200012345670", "6222000000001001"],
  ["统一社会信用代码", "91330106MA2CFMKX17", "91310000MA0001001V"],
  ["微信号", "zhangsan_88", "示例账号01"],
];
const SOURCE = LINES.map(([l, v]) => `${l}：${v}`).join("\n");
const EXPECTED = LINES.map(([l, , f]) => `${l}：${f}`).join("\n");
const REAL = [
  "银行账号：6222000000001007", "银行账号：6222000000123456", "银行账号：6222000000001001000",
  "服务热线：400-201-1001", "服务热线：4002001001", "微信号：demo_user_01", "微信号：示例账号A1", "微信号：示例账号01a",
];

const vite = spawn(path.resolve("node_modules/.bin/vite"), ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});
const browser = await chromium.launch({ executablePath: CHROME_PATH });
const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`FAIL ${name}: ${String(e.message).split("\n").slice(0, 8).join(" ")}`);
  }
};

try {
  const page = await (await browser.newContext({ viewport: { width: 1283, height: 809 } })).newPage();
  page.on("pageerror", (e) => failures.push(`page error: ${e}`));
  await page.addInitScript(() => {
    localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({
      version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true, strictOfflineMode: false,
    }));
  });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });

  for (const c of cases) {
    const got = await page.evaluate(async (c) => {
      const { SyntheticGenerator } = await import("/src/utils/synthetic.ts");
      const gen = new SyntheticGenerator(7, c.corpus);
      return c.inputs.map((v) => gen.generate(v, c.category, undefined, 0));
    }, c);
    await check(`same as Rust: ${c.name}`, () => assert.deepEqual(got, c.expected));
  }
  const bulk = await page.evaluate(async (cases) => {
    const { SyntheticGenerator } = await import("/src/utils/synthetic.ts");
    return cases.map((c) => {
      const gen = new SyntheticGenerator(7, "");
      const values = Array.from({ length: 20000 }, () => gen.generate(c.inputs[0], c.category, undefined, 0));
      return { name: c.name, account: c.category === "account", unique: new Set(values).size, lengths: new Set(values.map((v) => v.length)).size };
    });
  }, cases);
  for (const b of bulk) {
    await check(`20000 个不重复、位数不变: ${b.name}`, () => {
      assert.equal(b.unique, 20000);
      if (!b.account) assert.equal(b.lengths, 1);
    });
  }

  await page.getByRole("button", { name: "+ 空白" }).click();
  const source = page.getByTestId("redact-source-textarea");
  const preview = page.locator(".preview-surface").first();
  /** Types `text`, then returns the preview once it has settled on this text's result. */
  const redact = async (text) => {
    await source.fill(text);
    let last = "";
    for (let same = 0; same < 4; ) {
      await page.waitForTimeout(150);
      const now = (await preview.innerText()).trim();
      same = now === last ? same + 1 : 0;
      last = now;
    }
    return last;
  };
  await source.waitFor({ state: "visible" });
  await page.getByTestId("mode-btn-synthetic").click();

  await check("界面脱敏结果正确", async () => assert.equal(await redact(SOURCE), EXPECTED));
  await check("再脱敏一次不变", async () => assert.equal(await redact(EXPECTED), EXPECTED));
  for (const v of REAL) {
    await check(`相近的值仍会脱敏: ${v}`, async () => {
      const out = await redact(v);
      assert.ok(out && !out.includes(v.split("：")[1]), out);
    });
  }
  await check("还原页换回全部原文", async () => {
    assert.equal(await redact(SOURCE), EXPECTED);
    await page.getByRole("button", { name: /批量还原/ }).click();
    const add = page.getByTestId("restore-add-blank-btn");
    if (await add.count()) await add.click();
    await page.getByTestId("restore-ai-textarea").fill(EXPECTED);
    const result = page.locator(".restore-surface, .preview-surface").last();
    await page.waitForFunction(
      (v) => [...document.querySelectorAll(".restore-surface, .preview-surface")].pop()?.textContent?.includes(v),
      LINES[0][1], { timeout: 8000 }
    );
    assert.equal((await result.innerText()).trim(), SOURCE);
  });
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, "restore-page.png") });
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
assert.deepEqual(failures, []);
console.log("ALL FAKE NUMBER CHECKS PASSED");
