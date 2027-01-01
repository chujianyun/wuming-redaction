// 反馈 #140 / #141：入口改名「文档脱敏 / 文档还原」，引导第 1 步补充离线说明
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "vite";

const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
test.after(() => vite.close());
const { GUIDE_STEPS } = await vite.ssrLoadModule("/src/utils/onboardingGuide.ts");

const read = (file) => fs.readFileSync(file, "utf8");
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const file = path.join(dir, e.name);
    return e.isDirectory() ? walk(file) : /\.(tsx?|rs|html|md)$/.test(e.name) ? [file] : [];
  });

test("#140：引导第 1 步保留前半句，末句说明全程离线", () => {
  assert.equal(
    GUIDE_STEPS[0].description,
    "把文件拖进左侧框，或点下方按钮选择。全程在本机离线处理，请放心使用。"
  );
  const empty = read("src/components/RedactView.tsx");
  assert.match(empty, /^\s*全程在本机离线处理\s*$/m, "空队列页说法要和引导一致");
  assert.doesNotMatch(empty, /全部在本机离线处理/);
});

test("#141：顶部入口和提到入口的地方都用新名称", () => {
  const app = read("src/App.tsx");
  const modals = read("src/components/Modals.tsx");
  assert.match(app, /<span>文档脱敏<\/span>/);
  assert.match(app, /<span>文档还原<\/span>/);
  assert.match(app, /请先在「文档脱敏」里勾选文件，再加载演示稿/);
  assert.equal(GUIDE_STEPS[2].description, "切到「文档还原」，放入 AI 改好的文件即可。");
  assert.match(modals, /去文档还原演示/);
  assert.match(modals, /导出脱敏文件 \(\{selected\.length\} 份\)/);
  assert.match(read("src/components/RedactView.tsx"), /导出脱敏文件 \(\{selectedCount\} 份\)/);
});

test("#141：取消提示不再写「批量」", () => {
  const app = read("src/App.tsx");
  assert.equal(app.match(/已取消导入，已保持当前队列不变/g)?.length, 7);
  assert.match(app, /已取消导出，未保留/);
  assert.match(app, /已取消还原导出，未保留/);
  assert.doesNotMatch(app, /已取消批量/);
});

test("#141：软件、帮助和说明里没有残留旧入口名", () => {
  // 版本发布页记录的是当时的名称，不改历史；「选择要批量脱敏的文件夹」说的是多文件处理，保留
  const files = ["README.md", "GLOSSARY.md", "website/index.html"]
    .concat(walk("src"), walk("src-tauri/src"), walk("website/docs"));
  assert.ok(files.length > 40, "扫描范围不能为空");
  const left = files.flatMap((file) =>
    read(file).split("\n").flatMap((line, i) =>
      /批量脱敏|批量还原/.test(line.replace("选择要批量脱敏的文件夹", "")) ? [`${file}:${i + 1}`] : []
    )
  );
  assert.deepEqual(left, []);
});

test("多份才出现的「批量导出还原终稿」保留", () => {
  assert.match(read("src/components/RestoreView.tsx"), /批量导出还原终稿 \(\$\{restoreDocs\.length\} 份\)/);
});
