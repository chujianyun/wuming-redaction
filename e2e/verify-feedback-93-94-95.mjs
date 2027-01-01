// Feedback 94 / 95 (browser side).
// 94: the preview generator returns the same fake mobile numbers as Rust (`fixtures-fake-number-cases.json`).
// 95: every legacy-import dialog is short, keeps the facts that affect the user's files, and fits
//     1283x809 in light and dark. Also covers the status bar, its details and the settings row.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.E2E_PORT || 1499);
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const phoneCases = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures-fake-number-cases.json"), "utf8")).filter((c) => c.category === "phone");

const DIR = "C:\\Users\\demo\\Desktop\\";
const legacy = (name, fidelity, converter = "builtin_fallback") => {
  const ext = name.split(".").pop();
  return {
    Ok: {
      name, ext, path: DIR + name, content: `示例内容 ${name}`, warning: null, formatFidelity: fidelity,
      conversionDiag: {
        sourceExt: ext, targetExt: `${ext}x`, converter, fidelityTier: fidelity, tableCount: 1, hasMergedCells: true,
        attempts: [
          { engine: "ms_office_com", arch: "x64", status: "skipped", code: "COM_NOT_REGISTERED" },
          { engine: converter, status: "ok" },
        ],
      },
    },
  };
};
const LONG = "2025年度审计工作底稿E03--不良贷款核销审计及其他有关情况专项审计调查最终修订版.doc";
const FKP = legacy(LONG, "structured_builtin", "builtin_fkp");
const FKP2 = legacy("会议纪要.doc", "structured_builtin", "builtin_fkp");
const PLAIN_DOC = legacy("旧通知.doc", "degraded_table_only");
const TEXTUTIL = legacy("旧函件.doc", "degraded_table_only", "textutil");
const XLS = legacy("收支明细.xls", "degraded_table_only");
const PPT = legacy("培训课件.ppt", "degraded_table_only");
const FULL = legacy("内控底稿.doc", "converted_full", "ms_office_com");
const modern = (name) => ({ Ok: { name, ext: "docx", path: DIR + name, content: "新版文件", warning: null, formatFidelity: "exact_xml", conversionDiag: null } });
const pseudo = (code, name, label) => ({ Err: `[${code}|${DIR}${name}] ${name}：该 .doc 文件${label}` });
const HTML = pseudo("PSEUDO_DOC_HTML", "OA导出-请示.doc", "实际为网页（HTML / MHTML）导出格式");
const RTF = pseudo("PSEUDO_DOC_RTF", "OA导出-批复.doc", "实际为 RTF 富文本格式");

const SAFE = "原文件不会改动";
const SCENES = [
  { id: "single-doc", files: [FKP], title: "这是老版 .doc 文件，排版可能有变化", has: ["另存为 .docx", "图片会丢失", SAFE, "以后遇到老版文件直接继续，不再提醒"], button: "直接继续脱敏", card: false },
  { id: "single-plain-doc", files: [PLAIN_DOC], title: "这是老版 .doc 文件，排版可能有变化", has: ["只保留文字和简单表格", SAFE], button: "直接继续脱敏", card: false },
  { id: "single-textutil-doc", files: [TEXTUTIL], title: "这是老版 .doc 文件，排版可能有变化", has: ["表格和图片会丢失", SAFE], button: "直接继续脱敏", card: false },
  { id: "single-xls", files: [XLS], title: "这是老版 .xls 文件，排版可能有变化", has: ["另存为 .xlsx", "只保留文字和数字", "公式、合并单元格和样式会丢失", SAFE], button: "直接继续脱敏", card: false },
  { id: "single-ppt", files: [PPT], title: "这是老版 .ppt 文件，排版可能有变化", has: ["另存为 .pptx", "只保留文字", "图片会丢失", SAFE], button: "直接继续脱敏", card: false },
  { id: "batch", files: [FKP, FKP2, XLS, modern("a.docx"), modern("b.docx")], title: "3 份老版文件，排版可能有变化", has: [LONG, "会议纪要.doc", "收支明细.xls", "公式、合并单元格和样式会丢失", SAFE, "另外 2 份已导入"], button: "直接继续脱敏", rows: 3 },
  { id: "unreadable", files: [HTML], title: "这份 .doc 要先另存一下", has: ["网页格式", "读不了", "另存为 .docx", SAFE], button: null, card: false },
  { id: "unreadable-many", files: [HTML, RTF], title: "2 份 .doc 要先另存一下", has: ["OA导出-请示.doc", "OA导出-批复.doc", "网页格式", "RTF 格式", SAFE], button: null, rows: 2 },
  { id: "mixed", files: [HTML, FKP, XLS], title: "1 份要先另存，2 份排版可能有变化", has: ["读不了，请另存为 .docx 再拖进来", "可以直接继续", "OA导出-请示.doc", LONG, "收支明细.xls", SAFE], button: "继续导入另外 2 份", rows: 3 },
  { id: "always-ask-full", mode: "always_ask", files: [FULL], title: "这是老版 .doc 文件，脱敏稿会存成 .docx", has: [SAFE], button: "直接继续脱敏", card: false },
];
const JARGON = ["100%", "COM", "FKP", "OOXML", "MS-DOC", "XML", "引擎", "绝不", "请放心", "能保住", "2 步"];

const vite = spawn(path.resolve("node_modules/.bin/vite"), ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"]);
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (b) => b.toString().includes(String(PORT)) && resolve());
  vite.on("exit", (code) => reject(new Error(`vite exited: ${code}`)));
});
const browser = await chromium.launch({ executablePath: CHROME_PATH });
const failures = [];
/** Runs independent jobs, four at a time. */
const pool = async (jobs) => {
  const queue = [...jobs];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) await queue.shift()();
  }));
};
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`FAIL ${name}: ${String(e.message).split("\n").slice(0, 6).join(" ")}`);
  }
};

async function openApp(theme, scene, workspace = "redact") {
  const context = await browser.newContext({ viewport: { width: 1283, height: 809 }, colorScheme: theme });
  const page = await context.newPage();
  page.on("pageerror", (e) => failures.push(`page error: ${e}`));
  await page.addInitScript(({ files, mode, theme }) => {
    const settings = { version: 1, acceptedDisclaimerVersion: 1, showDisclaimerOnStartup: false, onboardingCompleted: true, strictOfflineMode: false, theme, legacyImportPromptMode: mode };
    localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify(settings));
    let cid = 0;
    window.__opened = [];
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      transformCallback: () => ++cid,
      unregisterCallback() {},
      convertFileSrc: (p) => p,
      async invoke(cmd, args) {
        if (cmd === "plugin:event|listen") return cid;
        if (cmd === "plugin:window|is_maximized") return false;
        if (cmd === "plugin:dialog|open") return files.map((_, i) => `f${i}`);
        if (cmd === "cmd_load_files") return files;
        if (cmd === "cmd_open_source_document") return void window.__opened.push(args.path);
        if (cmd === "cmd_get_settings" || cmd === "cmd_load_settings") return settings;
        if (cmd === "cmd_take_opened_files" || cmd === "cmd_find_wmaps_in_dirs") return [];
        if (/^cmd_save_|^cmd_reveal_|unlisten$/.test(cmd)) return null;
        throw new Error(`mock: ${cmd}`);
      },
    };
  }, { files: scene.files, mode: scene.mode ?? "ask_on_degraded", theme });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });
  if (workspace === "restore") await page.getByRole("button", { name: /文档还原/ }).click();
  await page.getByTestId(workspace === "restore" ? "restore-import-files-btn" : "redact-add-files-btn").click();
  return { context, page };
}

try {
  // --- 94: same numbers as Rust ---
  {
    const { context, page } = await openApp("light", { files: [modern("a.docx")] });
    for (const c of phoneCases) {
      const got = await page.evaluate(async (c) => {
        const { SyntheticGenerator } = await import("/src/utils/synthetic.ts");
        const gen = new SyntheticGenerator(7, c.corpus);
        return c.inputs.map((p) => gen.generate(p, "phone", undefined, 0));
      }, c);
      check(`phone: ${c.name}`, () => assert.deepEqual(got, c.expected));
    }
    const many = await page.evaluate(async () => {
      const { SyntheticGenerator } = await import("/src/utils/synthetic.ts");
      const gen = new SyntheticGenerator(7, "");
      return Array.from({ length: 1200 }, (_, i) => gen.generate(String(18600000000 + i), "phone", undefined, 0));
    });
    check("phone: 1200 个仍是 11 位且不重复", () => {
      assert.equal(new Set(many).size, 1200);
      assert.deepEqual(many.filter((t) => !/^109\d{8}$/.test(t)), []);
    });
    await context.close();
  }

  // --- 95: dialogs ---
  await pool(["light", "dark"].flatMap((theme) => SCENES.map((scene) => async () => {
      const { context, page } = await openApp(theme, scene);
      const sheet = page.getByTestId("legacy-import-sheet");
      await sheet.waitFor({ state: "visible", timeout: 5000 });
      const text = await sheet.innerText();
      const geo = await sheet.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const clipped = [...el.querySelectorAll("[data-testid^=legacy-item-row-] *, button, p, li")]
          .filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== "inline").map((n) => n.textContent.slice(0, 30));
        return { top: r.top, bottom: r.bottom, x: el.scrollWidth - el.clientWidth, clipped };
      });
      check(`${theme}/${scene.id}`, () => {
        assert.equal(text.split("\n")[0], scene.title);
        for (const part of scene.has) assert.ok(text.includes(part), `missing「${part}」in ${text}`);
        for (const word of JARGON) assert.ok(!text.includes(word), `should not say「${word}」`);
        assert.equal(text.split(SAFE).length, 2, "the safety line appears once");
        assert.ok(geo.top >= 0 && geo.bottom <= 809 && geo.x <= 0, JSON.stringify(geo));
        assert.deepEqual(geo.clipped, []);
      });
      if (scene.id === "single-doc") {
        const remember = sheet.getByTestId("legacy-remember-checkbox");
        assert.equal(await remember.isChecked(), false);
        await remember.check();
        assert.ok(await remember.isChecked());
        await remember.uncheck();
      }
      const rows = await page.locator('[data-testid^="legacy-item-row-"]').count();
      check(`${theme}/${scene.id} rows`, () => assert.equal(rows, scene.card === false ? 0 : scene.rows));
      const cont = page.getByTestId("legacy-continue-btn");
      const label = (await cont.count()) ? await cont.innerText() : null;
      check(`${theme}/${scene.id} button`, () => assert.equal(label, scene.button));
      if (scene.rows && theme === "light") {
        await page.getByTestId("legacy-row-open-btn-0").click();
        const opened = await page.evaluate(() => window.__opened);
        check(`${scene.id} row opens its own file`, () => assert.equal(opened.length, 1));
      }
      await context.close();
  })));

  // --- 95: status bar, details, restore wording, settings ---
  const workspaces = [["redact", "", "脱敏"], ["restore", "restore-", "还原"]];
  await pool(["light", "dark"].flatMap((theme) => workspaces.map(([ws, prefix, verb]) => async () => {
      const { context, page } = await openApp(theme, { files: [FKP] }, ws);
      const label = await page.getByTestId("legacy-continue-btn").innerText();
      const lead = await page.getByTestId("legacy-import-sheet").innerText();
      check(`${theme}/${ws} verb`, () => {
        assert.equal(label, `直接继续${verb}`);
        assert.ok(lead.includes(`${verb}稿会存成 .docx`), lead);
      });
      await page.getByTestId("legacy-continue-btn").click();
      const bar = page.getByTestId(`${prefix}office-readonly-bar`);
      const barText = await bar.innerText();
      const box = await bar.boundingBox();
      const slack = await bar.locator(".office-readonly-bar-text").evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        // 整条状态栏还空着多少，减去文字被压掉的部分；负数就是出现了省略号
        const bar = el.closest(".office-readonly-bar"), css = getComputedStyle(bar);
        const free = bar.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) -
          [...bar.children].reduce((w, c) => w + c.getBoundingClientRect().width, 0) -
          parseFloat(css.columnGap || "0") * (bar.children.length - 1);
        return Math.round((free + el.getBoundingClientRect().width - range.getBoundingClientRect().width) * 10) / 10;
      });
      check(`${theme}/${ws} bar`, () => {
        assert.ok(barText.includes("老版 .doc") && barText.includes("存为 .docx，图片会丢失，排版可能有变化") && barText.includes("详情"), barText);
        assert.ok(box.height <= 44, String(box.height));
        assert.ok(slack >= 2, `文字会被省略号截断，余量 ${slack}px`);
        console.log(`  ${theme}/${ws} 状态栏余量 ${slack}px`);
      });
      await page.getByTestId(`${prefix}conversion-diag-toggle-btn`).click();
      const pop = page.getByTestId("conversion-diag-popover");
      const popText = await pop.innerText();
      const hidden = !(await page.getByTestId("conversion-diag-attempts").isVisible());
      check(`${theme}/${ws} details`, () => {
        assert.ok(popText.includes("请用 WPS / Word 另存为 .docx 再导入") && popText.includes(SAFE), popText);
        assert.ok(hidden, "technical info is collapsed");
        for (const word of ["100%", "COM", "FKP", "绝不"]) assert.ok(!popText.includes(word), word);
      });
      await pop.locator("summary").click();
      const open = await pop.innerText();
      check(`${theme}/${ws} technical info`, () => assert.ok(open.includes("COM_NOT_REGISTERED") && open.includes("1 个"), open));
      if (ws === "redact") {
        await page.keyboard.press("Escape");
        await page.getByTestId("settings-btn").click();
        await page.getByTestId("settings-nav-rules").click();
        const row = await page.getByTestId("legacy-import-prompt-setting").innerText();
        check(`${theme}/settings`, () => {
          for (const t of ["排版可能有变化时提醒（推荐）", "每次都提醒", "不提醒", "读不了的文件仍会提示"]) assert.ok(row.includes(t), `${t}: ${row}`);
          assert.ok(row.length < 110, `too long: ${row.length}`);
        });
      }
      await context.close();
  })));

  assert.deepEqual(failures, []);
  console.log("PASS: feedback 93/94/95 browser checks.");
} finally {
  await browser.close();
  vite.kill("SIGTERM");
}
