// Start Vite on 127.0.0.1:49684, then run ego-browser nodejs < e2e/restore-129-131.ego.mjs.
// Only the localhost browser adapter is exercised here. No system file access; the clipboard is stubbed and its permission denied.
const name = "文档还原 · 129–131 开发验收";
const t = (await listTaskSpaces()).some(s => s.name === name)
  ? await useTaskSpace(name) : await createTaskSpace(name);
const p = t.page("p1");
const verify = (condition, title) => {
  console.log(condition ? "PASS" : "FAIL", title);
  if (!condition) failures.push(title);
};
let failures = [];
const id = key => '[data-testid="' + key + '"]';
const see = async () => { await p.snapshot(); };
const click = async selector => { await see(); await p.click(selector); };
const fill = async (selector, value) => { await see(); await p.fill(selector, value); };
const wait = async fn => p.waitForFunction(fn, undefined, {timeout: 4000});
const evidenceDir = "";
const shot = async (file, ...targets) => {
  if (!evidenceDir) return;
  await p.waitForFunction(() => !document.querySelector(".toast"), undefined, {timeout:8000});
  await p.evaluate(selectors => {
    selectors.forEach((selector, i) => {
      const el = document.querySelector(selector);
      if (!el) throw Error("截图缺少目标 " + selector);
      const r = el.getBoundingClientRect();
      const mark = document.createElement("div");
      mark.dataset.qaOverlay = "1";
      mark.style.cssText = "position:fixed;z-index:2147483647;border:2px dashed #d81928;border-radius:12px;pointer-events:none;box-sizing:border-box";
      Object.assign(mark.style, {
        left: Math.max(2, r.left - 4) + "px", top: Math.max(2, r.top - 4) + "px",
        width: Math.min(innerWidth - 4, r.width + 8) + "px", height: r.height + 8 + "px"
      });
      const n = document.createElement("div");
      n.style.cssText = "position:absolute;background:#d81928;color:white;width:22px;height:22px;border-radius:50%;text-align:center;font:700 14px/22px Arial;top:-17px;left:3px;box-shadow:0 0 0 2px white";
      if (selector.includes("restore-legend")) n.style.left = "calc(100% - 20px)";
      n.innerText = String(i + 1);
      mark.append(n);
      document.body.append(mark);
    });
  }, targets);
  try { await p.screenshot({path:evidenceDir + "/" + file + ".png"}); }
  finally { await p.evaluate(() => document.querySelectorAll("[data-qa-overlay]").forEach(el=>el.remove())); }
};
const fixture = async () => p.evaluate(() => {
  document.documentElement.setAttribute("translate","no");
  window.demoClipboard = [];
  Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
    writeText:async s=>window.demoClipboard.push(s), readText:async ()=>window.demoClipText || ""
  }});
});
// v0.3.92 起还原页默认是空的，先新建一份再填返回稿。
const draft = async text => {
  await click(id("restore-add-blank-btn"));
  await fill(id("restore-ai-textarea"), text);
};
// 「剪贴板速脱」已并入左侧「从剪贴板新建」，内容进入同一批脱敏稿。
const fromClipboard = async text => {
  await click('role:button[name*="文档脱敏"]');
  await p.evaluate(value => { window.demoClipText = value; }, text);
  await click(id("quick-paste-redact-btn"));
  await p.waitForFunction(value => document.querySelector('[data-testid="redact-source-textarea"]')?.value === value &&
    document.querySelector(".preview-surface")?.textContent.includes("〔邮"), text, {timeout: 4000});
};
const unlock = async password => {
  await fill(id("passphrase-input"), password);
  await click(id("passphrase-confirm-btn"));
};
const ready = () => wait(() => document.querySelector(".preview-surface")?.textContent.includes("demo@example.invalid"));
const paused = () => wait(() => document.querySelector('[data-testid="restore-conflict"]'));
const blocked = async title => {
  const disabled = await p.evaluate(() =>
    document.querySelector('[data-testid="restore-batch-export-btn"]').disabled &&
    [...document.querySelectorAll("button")].some(b=>b.innerText.includes("复制当前终稿") && b.disabled));
  const before = await p.evaluate(() => window.demoClipboard.length);
  await p.keyboard.press("Control+Shift+c");
  await p.keyboard.press("Control+e");
  verify(disabled && await p.evaluate(n=>window.demoClipboard.length === n &&
    !document.querySelector(".toast")?.innerText?.includes("已导出"),before), title);
};
await p.cdp("Emulation.setDeviceMetricsOverride", {width:1280,height:768,deviceScaleFactor:1,mobile:false});
await p.goto("http://127.0.0.1:49684/");
const {targetInfo} = await p.cdp("Target.getTargetInfo");
for (const name of ["clipboard-read","clipboard-write"]) await p.cdp("Browser.setPermission", {
  permission:{name}, setting:"denied", origin:"http://127.0.0.1:49684", browserContextId:targetInfo.browserContextId});
await p.evaluate(() => {
  localStorage.setItem("wuming_redaction_settings_v1", JSON.stringify({
    version:1, acceptedDisclaimerVersion:1, onboardingCompleted:true, autoCheckUpdates:false,
    highlightRestored:true, appendGuardPrompt:false, themeMode:"light", mappingHistoryStorage:"memory_only"
  }));
  localStorage.setItem("wuming_redaction_mock_wmaps_v1", "[]");
});
await p.reload();
await fixture();
await click('role:button[name="+ 空白"]');
await fill(id("redact-source-textarea"), "甲稿：demo@example.invalid 和 lab@example.invalid，回执发 demo@example.invalid。");
await wait(() => document.querySelector(".preview-surface")?.textContent.includes("〔邮02〕"));
await click('role:button[name*="导出脱敏文件"]');
await fill(".sheet input[type=password]", "demo-129");
await click(id("export-confirm-btn"));
await wait(() => JSON.parse(localStorage.getItem("wuming_redaction_mock_wmaps_v1")).length === 1);
await p.reload();
await fixture();
await click('role:button[name*="文档还原"]');
await shot("01-choose",id("restore-import-key-btn"));
await draft("甲稿：〔邮01〕和〔邮02〕，回执发〔邮01〕。");
await wait(() => document.querySelector('[data-testid="restore-auto-wmap-bar"]'));
const inline = await p.evaluate(() => !!document.querySelector('.main-area input[type=password]'));
verify(inline && await p.evaluate(() => ![...document.querySelectorAll("button")].some(e => e.innerText === "导入钥匙")), "129 可信匹配仅保留就地口令入口");
if (!inline) await click(id("restore-auto-wmap-unlock-btn"));
if (inline) {
  await shot("02-match",".wmap-match-info",".wmap-match-actions");
  await unlock("bad-demo");
  await wait(() => document.querySelector(".wmap-match-bar [role=alert]"));
  verify(await p.evaluate(()=>document.querySelector(".wmap-match-bar input").value === ""), "错口令原位清空后可重试");
  await shot("03-error",".wmap-match-bar [role=alert]",".wmap-match-actions");
}
await fill(id("passphrase-input"), "demo-129");
await click(id("passphrase-confirm-btn"));
await wait(() => document.querySelector(".preview-surface")?.textContent.includes("demo@example.invalid"));
verify(await p.evaluate(() => !document.body.innerText.includes("单独备份") && !document.body.innerText.includes("保存钥匙")), "130 已保存钥匙收起备份");
verify(await p.evaluate(() => !document.querySelector(".gate-bar.ok") && document.querySelector(".restore-legend")?.innerText.includes("本份")), "131 单稿成功只保留本份统计");
if (inline) {
  await shot("04-done",".queue-footer-stack .gate-actions",".tok-restored",".restore-legend");
  await click('role:button[name="换钥匙"]');
  await wait(() => document.querySelector('[aria-label="选择候选钥匙"]'));
  await see();
  await p.selectOption('[aria-label="选择候选钥匙"]',"0");
  await unlock("wrong");
  await wait(() => document.querySelector(".wmap-match-bar [role=alert]"));
  await ready();
  await shot("05-switch",".wmap-match-info",".wmap-match-bar [role=alert]",".tok-restored");
  await click('.wmap-match-bar button[type=button]:last-child');
  await ready();
  verify(await p.evaluate(()=>!document.querySelector('[data-testid="restore-batch-export-btn"]').disabled),"换钥匙失败后取消保留原结果及导出能力");
}
await click('role:button[name*="文档脱敏"]');
await click('role:button[name="+ 空白"]');
await fill(id("redact-source-textarea"), "乙稿：different@example.invalid 和 second@example.invalid。");
await wait(() => document.querySelector(".preview-surface")?.textContent.includes("〔邮02〕"));
await click('role:button[name*="文档还原"]');
await wait(() => document.querySelector(".preview-surface")?.textContent.includes("@") || document.querySelector('[data-testid="restore-conflict"]'));
verify(await p.evaluate(() => {
  const text = document.querySelector(".preview-surface")?.textContent || "";
  return !text.includes("different@") && !text.includes("second@") &&
    (text.includes("demo@") || (document.querySelector('[data-testid="restore-conflict"]') &&
      document.querySelector('[data-testid="restore-batch-export-btn"]').disabled));
}), "跨页同编号不得用乙稿内容回填甲稿");
if (failures.length) throw Error(failures.join(" | "));
await paused();
await blocked("跨页冲突拦截按钮和快捷键");
await shot("06-conflict",id("restore-conflict"),id("restore-batch-export-btn"),'[data-tour="restore-result"] .pane-footer button');
await click('role:button[name*="继续用"]');
await ready();
await click('role:button[name*="复制当前终稿"]');
await wait(()=>window.demoClipboard.length === 1);
verify(await p.evaluate(()=>window.demoClipboard[0] === "甲稿：demo@example.invalid和lab@example.invalid，回执发demo@example.invalid。"),"确认原钥匙后复制的是甲稿");
await fromClipboard("丙稿：quick@example.invalid。");
await click('role:button[name*="文档还原"]');
await paused();
await blocked("剪贴板新建稿同编号暂停还原，不混入新对照表");
await shot("07-quick",id("restore-conflict"),".preview-surface span");
await click('role:button[name*="继续用"]');
await ready();
// A late response for different text must never populate the current preview.
await p.evaluate(()=>{
  window.__TAURI_INTERNALS__={invoke:(cmd,{docs}={})=>{
    if(cmd!=="cmd_restore_batch") return Promise.reject(Error("test stub"));
    return new Promise(resolve=>{ window.resolveOld=()=>resolve(docs.map(d=>({
      docId:d.docId,restoredText:"过期终稿",segments:[{kind:"plain",text:"过期终稿"}],
      exactCount:900,fuzzyCount:0,unmatchedCount:0
    }))); });
  }};
});
await fill(id("restore-ai-textarea"),"旧稿〔邮01〕");
await wait(()=>!!window.resolveOld);
await p.evaluate(()=>{delete window.__TAURI_INTERNALS__;});
await blocked("计算未完成时拦截旧结果");
await fill(id("restore-ai-textarea"),"新稿〔邮01〕〔邮02〕");
await ready();
await p.evaluate(async()=>{window.resolveOld();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
verify(await p.evaluate(()=>document.querySelector(".preview-surface").textContent.includes("新稿demo@") &&
  !document.body.innerText.includes("过期终稿")&&!document.querySelector(".restore-legend").innerText.includes("900")),"旧请求晚到不能污染新稿与计数");
await p.evaluate(()=>{window.__TAURI_INTERNALS__={invoke:async()=>{throw Error("test failure")}};});
await fill(id("restore-ai-textarea"),"重试〔邮01〕〔邮02〕");
await wait(()=>document.body.innerText.includes("暂时无法统计"));
await p.evaluate(()=>{delete window.__TAURI_INTERNALS__;});
await blocked("计算失败不显示过期结果");
await shot("08-retry",".gate-bar[role=alert]",id("restore-batch-export-btn"));
await click('role:button[name="重试"]');
await ready();
await click(id("restore-add-blank-btn"));
await fill(id("restore-ai-textarea"),"第二份〔邮01〕、[邮02]、〔邮99〕");
await wait(()=>document.querySelector(".restore-legend")?.innerText.includes("疑似 1"));
verify(await p.evaluate(()=>document.querySelector(".gate-bar").innerText.includes("整批 · 已还原 3 处") &&
  document.querySelector(".restore-legend").innerText.includes("已还原 1")), "本份与整批分开计数");
await click(id("restore-unrestored-list-btn"));
await shot("09-partial",id("restore-status"),id("restore-legend"),id("restore-unrestored-popover"));
await click(id("restore-unrestored-confirm-fuzzy-btn"));
await wait(()=>document.querySelector(".restore-legend")?.innerText.includes("已还原 2"));
await fill(id("restore-ai-textarea"),"第二份〔邮01〕");
await click(".queue-item:not(.active) .queue-remove");
await wait(()=>document.querySelector(".restore-legend")?.innerText.includes("钥匙另有 1 项未出现"));
verify(await p.evaluate(()=>!document.body.innerText.includes("未还原 0")&&document.querySelector(".gate-bar").innerText.includes("1 项")),"未见项单列，不报「未还原 0」");
await shot("10-unknown",id("restore-status"),id("restore-legend"));
await p.evaluate(()=>{
  const k="wuming_redaction_mock_wmaps_v1";
  const list=JSON.parse(localStorage.getItem(k));
  list[0].mappings[0].orig="replaced@example.invalid";
  localStorage.setItem(k,JSON.stringify(list));
});
await p.keyboard.press("Control+Shift+c");
await paused();
await blocked("同路径同条数被覆盖，复制前即时核对并拦截");
await shot("11-invalid",id("restore-conflict"),id("restore-batch-export-btn"));
await click('role:button[name="重新保存"]');
await fill(id("passphrase-input"),"save-demo");
await p.evaluate(()=>{
  window.storageSet=Storage.prototype.setItem;
  Storage.prototype.setItem=function(k,v) {
    if (k==="wuming_redaction_mock_wmaps_v1") throw Error("quota");
    window.storageSet.call(this,k,v);
  };
});
await click(id("passphrase-confirm-btn"));
await wait(()=>document.querySelector(".sheet [role=alert]"));
await shot("12-save-error",".sheet [role=alert]",id("passphrase-confirm-btn"));
await p.evaluate(()=>{Storage.prototype.setItem=window.storageSet;});
await click(id("passphrase-confirm-btn"));
await ready();
verify(await p.evaluate(()=>!document.querySelector('[data-testid="restore-conflict"]')&&!document.body.innerText.includes("重新保存")),"保存失败留在原位，可重试后恢复原对照表");
await p.reload(); await fixture();
await click('role:button[name*="文档还原"]');
await draft("〔邮01〕〔邮02〕");
await wait(()=>document.querySelector('[aria-label="选择候选钥匙"]'));
verify(await p.evaluate(()=>document.querySelector('[aria-label="选择候选钥匙"]').options.length===3 &&
  !document.querySelector(".wmap-match-bar")),"多把同编号钥匙须先核对");
await shot("13-multi",'[aria-label="选择候选钥匙"]',id("restore-import-key-btn"));
await see();
await p.selectOption('[aria-label="选择候选钥匙"]',"0");
await unlock("save-demo");
await ready();
verify(await p.evaluate(()=>!document.querySelector(".preview-surface").textContent.includes("quick@")),"保存再载入仅覆盖本批，未夹带剪贴板新建内容");
await p.reload(); await fixture();
await fromClipboard("临时稿：temporary@example.invalid");
await click('role:button[name*="文档还原"]');
await draft("返回稿〔邮01〕");
await click('role:button[name*="用本次脱敏"]');
await wait(()=>document.body.innerText.includes("退出前请保存钥匙"));
await shot("14-temp",".queue-footer-stack .pane-meta",".queue-footer-stack .gate-actions");
await click('role:button[name="换钥匙"]');
verify(await p.evaluate(()=>document.body.innerText.includes("请先保存")),"临时钥匙允许保存，换钥匙前保护唯一凭据");
await click('role:button[name="取消换钥匙"]');
// 脱敏稿再加一个新词，本批对照表就和还原页正在用的临时钥匙不同了。
await click('role:button[name*="文档脱敏"]');
await fill(id("redact-source-textarea"),"临时稿：temporary@example.invalid，另抄送 extra@example.invalid");
await wait(()=>document.querySelector(".preview-surface")?.textContent.includes("〔邮02〕"));
await click('role:button[name*="文档还原"]');
await click(".queue-item .queue-remove");
await click(id("restore-load-demo-btn"));
await wait(()=>document.querySelector(".toast")?.innerText.includes("尚未保存"));
verify(await p.evaluate(()=>!document.querySelector(".queue-item") &&
  document.body.innerText.includes("本次脱敏 · 退出前请保存钥匙")), "演示稿不能覆盖唯一的临时钥匙");
await p.reload(); await fixture();
await p.evaluate(()=>{
  const k="wuming_redaction_mock_wmaps_v1";
  const [saved]=JSON.parse(localStorage.getItem(k));
  const manual={...saved,fileName:"demo.wmap",path:"/fixtures/demo.wmap",tokens:[]};
  const wrong={...manual,fileName:"other.wmap",path:"/fixtures/other.wmap",
    mappings:[{...saved.mappings[0],token:"〔邮88〕"}]};
  localStorage.setItem(k, JSON.stringify([manual,wrong]));
});
await click('role:button[name*="文档还原"]');
await draft("手选稿〔邮01〕〔邮02〕");
await wait(()=>document.querySelector('[data-testid="restore-import-key-btn"]'));
const pick = async name => {
  await see();
  if (evidenceDir) {
    const chooser = p.waitForFileChooser({timeout:5000});
    await p.click(id("restore-import-key-btn"));
    await (await chooser).setFiles(evidenceDir + "/../" + name);
  } else {
    await p.evaluate(file=>{
      const dt=new DataTransfer();
      dt.items.add(new File(["fixture"],file));
      const input=document.querySelector('[data-testid="restore-only-key-input"]');
      input.files=dt.files;
      input.dispatchEvent(new Event("change",{bubbles:true}));
    },name);
  }
  await wait(()=>document.querySelector(".wmap-match-bar input"));
};
verify(await p.evaluate(()=>!document.querySelector(".wmap-match-bar input")),"无匹配时先选文件");
await pick("demo.wmap");
await shot("15-manual",".wmap-match-info",".wmap-match-actions");
await unlock("save-demo");
await ready();
await click('role:button[name="换钥匙"]');
await pick("other.wmap");
await unlock("save-demo");
await wait(()=>document.querySelector(".wmap-match-bar [role=alert]")?.innerText.includes("没有匹配"));
await shot("16-wrong",".wmap-match-bar [role=alert]",".tok-restored");
verify(await p.evaluate(()=>document.querySelector(".preview-surface").textContent.includes("demo@")&&
  document.querySelector('[data-testid="restore-batch-export-btn"]').disabled), "口令正确但编号不匹配，保留原值，换钥匙期间禁导出");
await click('.wmap-match-bar button[type=button]:last-child');
await ready();
await click(id("restore-add-blank-btn"));
await fill(id("restore-ai-textarea"),"第二稿〔邮01〕");
await wait(()=>document.querySelector(".queue-footer-stack")?.innerText.includes("整批 2 份"));
await shot("17-batch",".queue-footer-stack .pane-meta",id("restore-legend"));
verify(await p.evaluate(()=>document.querySelector(".queue-footer-stack").innerText.includes("已还原 3 处")&&
  document.querySelector(".restore-legend").innerText.includes("已还原 1")), "两份成功时队列展示整批，右下仅当前稿");
await p.evaluate(()=>{
  const k="wuming_redaction_mock_wmaps_v1";
  const [old]=JSON.parse(localStorage.getItem(k));
  const recovered={...old,fileName:"recovered.wmap",path:"/recover/recovered.wmap",tokens:["邮01","邮02"]};
  const alt={...recovered,fileName:"alternate.wmap",path:"/alt/alternate.wmap",modifiedAtMs:old.modifiedAtMs-1,
    mappings:old.mappings.map((m,i)=>({...m,orig:"alternate"+i+"@example.invalid"}))};
  localStorage.setItem(k,JSON.stringify([recovered,alt]));
  window.dispatchEvent(new Event("focus"));
});
await paused();
await click('role:button[name="找回原钥匙"]');
const chooseCandidate = async index => {
  await wait(()=>document.querySelector('[aria-label="选择候选钥匙"]')?.options.length===3);
  await see();
  await p.selectOption('[aria-label="选择候选钥匙"]',String(index));
  await unlock("save-demo");
};
await chooseCandidate(1);
await wait(()=>document.body.innerText.includes("与原对照表不同"));
verify(await p.evaluate(()=>document.querySelector('[data-testid="restore-batch-export-btn"]').disabled),
  "原文件失效后，拒绝用同编号的另一份对照表冒充恢复");
await click('.wmap-match-bar button[type=button]:last-child');
await click('role:button[name="找回原钥匙"]');
await chooseCandidate(0);
await ready();
verify(await p.evaluate(()=>document.body.innerText.includes("recovered.wmap") &&
  !document.querySelector('[data-testid="restore-batch-export-btn"]').disabled),"找回移动后的原钥匙，恢复本批输出");
await click('role:button[name="换钥匙"]');
await chooseCandidate(1);
await wait(()=>document.querySelector(".preview-surface").textContent.includes("alternate0@"));
await click(".queue-item:not(.active)");
verify(await p.evaluate(()=>document.querySelector(".preview-surface").textContent.includes("alternate1@") &&
  !document.querySelector(".preview-surface").textContent.includes("demo@")), "主动更换已核对的钥匙后，两稿同时重算");
await shot("18-changed",".queue-footer-stack .pane-meta:nth-child(2)",".tok-restored",id("restore-legend"));
if (failures.length) throw Error(failures.join(" | "));
await t.finish({ keep: [] });
