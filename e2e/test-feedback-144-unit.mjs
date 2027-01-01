// 反馈 #144：偏好设置「词库管理」恢复词库（方案 B）前端逻辑与兼容性单测
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});
test.after(() => vite.close());

const api = await vite.ssrLoadModule("/src/api.ts");

test("#144：浏览器端 TOML 解析剥离 Windows UTF-8 BOM 并保留自定义标签与固定替换词", () => {
  const rawWithBom = [
    "\uFEFFversion = 1",
    'whitelist = ["公开单位"]',
    "",
    "[[custom_tags]]",
    'code = "合"',
    'label = "合同号"',
    "",
    "[[custom_tags]]",
    'code = "企"',
    'label = "应被过滤的内置标签"',
    "",
    "[[dictionary]]",
    'primary = "一州一策"',
    'aliases = ["州策"]',
    'category = "custom"',
    'customReplacement = "一县一策"',
    "autoAdded = false",
    "",
    "[[dictionary]]",
    'primary = "核心合同A"',
    "aliases = []",
    'category = "term"',
    'customCode = "合"',
    "autoAdded = false",
  ].join("\n");

  const parsed = api.parseDepartmentTomlBrowser(rawWithBom);
  assert.deepEqual(parsed.whitelist, ["公开单位"]);
  assert.equal(parsed.dictionary.length, 2);
  assert.equal(parsed.dictionary[0].customReplacement, "一县一策");
  assert.match(parsed.dictRaw, /一州一策 \| 州策 => 自=一县一策/);
  assert.deepEqual(parsed.customTags, [{ code: "合", label: "合同号" }]);
});

test("#144：合并导入保留新建词条和已有词条的固定替换词（customReplacement）", () => {
  const currentDictRaw = "一州一策 => 自\n已有单位 => 企";
  const imported = {
    version: 1,
    whitelist: ["新增白名单"],
    dictionary: [
      {
        primary: "一州一策",
        aliases: ["州策"],
        category: "custom",
        customReplacement: "一县一策",
        autoAdded: false,
      },
      {
        primary: "新增专词",
        aliases: [],
        category: "custom",
        customReplacement: "替代专词",
        autoAdded: false,
      },
    ],
    dictRaw: "",
    customTags: [{ code: "合", label: "合同号" }],
  };

  const merged = api.mergeImportedDepartmentConfig(
    currentDictRaw,
    [],
    new Set(),
    imported
  );
  assert.equal(merged.addedGroups, 1);
  assert.equal(merged.addedAliases, 1);
  assert.equal(merged.addedWhitelist, 1);
  assert.match(merged.dictRaw, /一州一策 \| 州策 => 自=一县一策/);
  assert.match(merged.dictRaw, /新增专词 => 自=替代专词/);
});

test("#144：合并自定义分类标签去重、跳过系统保留代号并遵守数量上限", () => {
  assert.equal(typeof api.mergeImportedCustomTags, "function");
  const current = [{ code: "合", label: "合同号" }];
  const incoming = [
    { code: "合", label: "重复应跳过" },
    { code: "临", label: "系统保留应跳过" },
    { code: "企", label: "内置分类应跳过" },
    { code: "标", label: "招投标编号" },
  ];
  const res = api.mergeImportedCustomTags(current, incoming);
  assert.equal(res.addedTags, 1);
  assert.deepEqual(res.customTags, [
    { code: "合", label: "合同号" },
    { code: "标", label: "招投标编号" },
  ]);
});

test("#144：浏览器端序列化与解析往返无损保留词条、固定替换词、白名单和自定义标签", () => {
  assert.equal(typeof api.serializeDepartmentTomlBrowser, "function");
  const toml = api.serializeDepartmentTomlBrowser({
    dictRaw: "核心合同A => 合\n一州一策 | 州策 => 自=一县一策",
    whitelist: ["放行示例"],
    autoDictTerms: [],
    customTags: [{ code: "合", label: "合同号" }],
  });
  assert.match(toml, /\[\[custom_tags\]\]/);
  const parsed = api.parseDepartmentTomlBrowser(toml);
  assert.deepEqual(parsed.whitelist, ["放行示例"]);
  assert.deepEqual(parsed.customTags, [{ code: "合", label: "合同号" }]);
  assert.match(parsed.dictRaw, /一州一策 \| 州策 => 自=一县一策/);
  assert.match(parsed.dictRaw, /核心合同A => 合/);
});
