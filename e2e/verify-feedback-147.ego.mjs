// 反馈 #147 真实路径验收（1280×768，红虚线和数字标注截图）
// 用法：启动 Vite 于 127.0.0.1:49697，再执行 ego-browser nodejs < e2e/verify-feedback-147.ego.mjs
// 全程不读写剪贴板，并主动拒绝剪贴板权限。
const fs = await import("node:fs/promises");
const BASE = "http://127.0.0.1:49697/";
const OUT = "/tmp/redaction-feedback-147";
const SHOTS = `${OUT}/screenshots`;
await fs.mkdir(SHOTS, { recursive: true });

const places = [..."甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉"].flatMap((a) => [..."阳平陵川沙林"].map((b) => `${a}${b}县`));
const notice = [
  "省厅统一发出审计通知书，要求分别对昆明、昭通、文山、红河、保山5个州（市）困难群众救助补助资金实施审计；",
  "要求昆明市审计局对本辖区进行审计。",
  "要求昭通市审计局对本辖区进行审计。",
  "要求保山市审计局对本辖区进行审计。",
].join("\n");
const law = [
  "上述做法不符合《中华人民共和国商业银行法》第三十五条，也不符合中国人民银行法。",
  "根据《招商银行内部管理办法》，招商银行已整改。",
  "依据《昆明市城市管理条例》第三条处理。",
  "会后请张总确认。",
].join("\n");
const files = [["地名清单.txt", places.join("\n")], ["审计通知.txt", notice], ["法律引用.txt", law]];
for (const [name, text] of files) await fs.writeFile(`${OUT}/${name}`, text);

const SPACE = "反馈147 开发验收";
const task = (await listTaskSpaces()).some((s) => s.name === SPACE) ? await useTaskSpace(SPACE) : await createTaskSpace(SPACE);
const p = task.page("p1");
let fail = 0;
let pass = 0;
const verify = (ok, label) => {
  ok ? (pass += 1) : (fail += 1);
  console.log(ok ? "PASS" : "FAIL", label);
};
const id = (k) => `css:[data-testid="${k}"]`;
const wait = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 8000 });
const preview = () => p.evaluate(() => document.querySelector(".preview-surface")?.innerText ?? "");
const openDoc = async (name) => {
  await p.evaluate((n) => [...document.querySelectorAll(".queue-item")].find((e) => e.innerText.includes(n)).click(), name);
  await wait((n) => document.querySelector(".queue-item.active")?.innerText.includes(n), name);
};
/** targets：选择器，或 [选择器, 文字]，圈出第一个含该文字的元素 */
const shot = async (name, targets) => {
  await p.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
  await p.evaluate((list) => {
    document.querySelectorAll("kiss-translator").forEach((e) => e.remove());
    list.forEach((target, i) => {
      const [sel, text] = [target].flat();
      const el = [...document.querySelectorAll(sel)].find((e) => !text || e.textContent.includes(text));
      if (!el) throw Error(`缺少标注目标 ${target}`);
      let r = el.getBoundingClientRect();
      if (text && el.matches(".preview-surface")) {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode()); ) {
          const at = node.data.indexOf(text);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + text.length);
          r = range.getBoundingClientRect();
          break;
        }
      }
      const m = document.createElement("div");
      m.dataset.qa = "1";
      const l = Math.max(2, r.left - 4), t = Math.max(2, r.top - 4);
      m.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:2px dashed #dc2626;border-radius:8px;left:${l}px;top:${t}px;width:${Math.min(innerWidth - 2, r.right + 4) - l}px;height:${Math.min(innerHeight - 2, r.bottom + 4) - t}px`;
      m.innerHTML = `<b style="position:absolute;right:-9px;${t < 14 ? "bottom" : "top"}:-11px;width:20px;height:20px;border-radius:50%;background:#dc2626;color:#fff;text-align:center;font:700 12px/20px Arial;box-shadow:0 0 0 2px #fff">${i + 1}</b>`;
      document.body.append(m);
    });
  }, targets);
  await p.screenshot({ path: `${SHOTS}/${name}.png` });
  await p.evaluate(() => document.querySelectorAll("[data-qa]").forEach((e) => e.remove()));
};

await p.cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 768, deviceScaleFactor: 2, mobile: false });
await p.goto(BASE);
const { targetInfo } = await p.cdp("Target.getTargetInfo");
for (const name of ["clipboard-read", "clipboard-write"]) {
  await p.cdp("Browser.setPermission", {
    permission: { name }, setting: "denied", origin: new URL(BASE).origin, browserContextId: targetInfo.browserContextId,
  }).catch((e) => console.log("INFO", name, e.message));
}
await p.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({
    version: 1, acceptedDisclaimerVersion: 1, onboardingCompleted: true, autoCheckUpdates: false, themeMode: "light",
  }));
});
await p.reload();
await p.waitForSelector(".titlebar");

// 1. 仿真替换，放入大量地名和两份文稿，共用映射
await p.setInputFiles("css:input[type=file][multiple]:not([webkitdirectory])", files.map(([name]) => `${OUT}/${name}`));
await wait(() => document.querySelector(".queue-footer-stack .btn-primary")?.textContent.includes("(3 份)"));
await p.click('css:[data-testid="preview-mode-strip"] button:has-text("仿真替换")');
await openDoc("审计通知");
await wait(() => /要求.+审计局/.test(document.querySelector(".preview-surface")?.innerText ?? ""));
const noticeOut = await preview();
verify(!/示例|昆明|昭通|保山/.test(noticeOut), "审计通知：地名全部换成自然的假名，没有编号");
verify(/[一-龥]5个州/.test(noticeOut), "审计通知：地名后面的「5个州」原样保留");
await shot("01-审计通知", [[".preview-surface", "5个州"], [".preview-surface span", "市审计局"]]);

await openDoc("地名清单");
await wait(() => (document.querySelector(".preview-surface")?.innerText.match(/县/g) ?? []).length > 50);
const listOut = (await preview()).split("\n").map((s) => s.trim()).filter((s) => s.endsWith("县"));
verify(listOut.every((s) => !/示例|\d/.test(s)) && new Set(listOut).size === listOut.length, `地名清单：${listOut.length} 个假名不重复、不带编号`);
// 手写的假名用完后，末尾这些是组合出来的
await p.evaluate((last) => [...document.querySelectorAll(".preview-surface span")].findLast((e) => e.textContent.includes(last)).scrollIntoView({ block: "end" }), listOut.at(-1));
await shot("02-地名清单-末尾", [[".preview-surface", listOut.at(-1).slice(0, -1)], [".preview-surface", listOut.at(-9).slice(0, -1)]]);

// 2. 法律名保留，真实单位照常替换，待确认里也没有法律名
await openDoc("法律引用");
await wait(() => document.querySelector(".preview-surface")?.innerText.includes("第三十五条"));
const lawOut = await preview();
verify(lawOut.includes("《中华人民共和国商业银行法》第三十五条，也不符合中国人民银行法。"), "法律引用：两部法律名都保留");
verify(!lawOut.includes("招商银行") && !lawOut.includes("昆明市"), "法律引用：招商银行、昆明市已替换");
const asked = await p.evaluate(() => [...document.querySelectorAll('[data-testid="suspect"]')].map((e) => e.textContent));
verify(asked.join() === "张总", `法律引用：待确认里只有「张总」，没有法律名（${asked.join("、")}）`);
await shot("03-法律引用", [[".preview-surface", "《中华人民共和国商业银行法》"], [".preview-surface", "中国人民银行法"], [".preview-surface", "内部管理办法"], [".preview-surface", "城市管理条例"], '[data-testid="suspect"]']);

// 3. 导出并保存钥匙
await p.click("css:.queue-footer-stack .btn-primary");
await p.waitForSelector("css:.export-sheet");
await p.fill("css:.export-sheet input[type=password]", "demo-123456");
await shot("04-导出", [".export-sheet .sheet-header > span", '[data-testid="export-confirm-btn"]']);
await p.click(id("export-confirm-btn"));
await wait(() => JSON.parse(localStorage.getItem("wuming_redaction_mock_wmaps_v1") ?? "[]").length > 0);
verify(true, "导出完成，钥匙已保存");

/** 在还原页新建一份，填入返回稿，用口令解开钥匙 */
const restore = async (text) => {
  await p.reload();
  await p.click('css:[data-tour="nav-restore"]');
  await p.click(id("restore-add-blank-btn"));
  await p.fill(id("restore-ai-textarea"), text);
  // 仿真替换的稿件里没有编号可比对，和用户一样手动选钥匙
  await p.waitForSelector(id("restore-import-key-btn"));
  await p.evaluate(() => {
    const [saved] = JSON.parse(localStorage.getItem("wuming_redaction_mock_wmaps_v1"));
    const picked = new DataTransfer();
    picked.items.add(new File(["key"], saved.fileName));
    const input = document.querySelector('[data-testid="restore-only-key-input"]');
    input.files = picked.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await p.waitForSelector(id("passphrase-input"));
  await p.fill(id("passphrase-input"), "demo-123456");
  await p.click(id("passphrase-confirm-btn"));
};

// 4. 还原新稿：全部命中，没有疑似
await restore(noticeOut);
await wait(() => document.querySelector(".preview-surface")?.innerText.includes("要求昆明市审计局"));
const back = await preview();
verify(notice.split("\n").every((l) => back.includes(l)), "还原：与原文逐行一致");
verify(!(await p.evaluate(() => document.querySelector('[data-testid="restore-batch-export-btn"]').disabled)), "还原：不需要确认即可导出");
await shot("05-还原", [[".preview-surface", "保山5个州"], '[data-testid="restore-batch-export-btn"]']);

// 5. 旧版钥匙：编号假名后面紧跟数字，先待确认
await p.evaluate(() => {
  const key = "wuming_redaction_mock_wmaps_v1";
  const old = { 昆明: "示例地区350", 保山: "示例地区35" };
  const saved = JSON.parse(localStorage.getItem(key));
  const rename = (v) => {
    if (Array.isArray(v)) v.forEach(rename);
    else if (v && typeof v === "object") {
      if (old[v.orig]) v.token = old[v.orig];
      Object.values(v).forEach(rename);
    }
  };
  rename(saved);
  localStorage.setItem(key, JSON.stringify(saved));
});
await restore("要求分别对示例地区350、示例地区355个州（市）实施审计。示例地区350已完成。");
await wait(() => document.querySelector(".preview-surface")?.innerText.includes("昆明"));
verify((await preview()).includes("示例地区355个州"), "旧钥匙：有歧义的编号没有被悄悄改动");
verify(await p.evaluate(() => document.querySelector('[data-testid="restore-batch-export-btn"]').disabled), "旧钥匙：确认前不能导出");
verify((await p.evaluate(() => document.querySelector(".restore-fuzzy-reason")?.textContent)) === "后面紧跟数字", "旧钥匙：待确认栏写明「后面紧跟数字」");
await shot("06-旧钥匙-待确认", [".restore-fuzzy-reason", [".preview-surface", "示例地区35"], id("restore-fuzzy-summary-confirm-btn").slice(4), '[data-testid="restore-batch-export-btn"]']);
await p.click(id("restore-fuzzy-summary-confirm-btn"));
await wait(() => document.querySelector(".preview-surface")?.innerText.includes("保山5个州"));
verify(!(await p.evaluate(() => document.querySelector('[data-testid="restore-batch-export-btn"]').disabled)), "旧钥匙：确认后还原成「保山5个州」，可以导出");
await shot("07-旧钥匙-已确认", [[".preview-surface", "保山5个州"], '[data-testid="restore-batch-export-btn"]']);

console.log(`通过 ${pass}，失败 ${fail}`);
if (fail) throw Error(`有 ${fail} 项失败`);
