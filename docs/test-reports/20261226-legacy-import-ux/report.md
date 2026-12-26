# 老版 Office 文档导入提醒与确认交互（方案 B · v0.3.69）测试验收报告

- **验收日期**：2026-12-26
- **目标版本**：`v0.3.69`（基于 `v0.3.68` `ecbbfe5`）
- **实施策略**：方案 B（按保真档位分层的白盒确认 + 非阻断分流）+ 面向办公用户的大白话引导文案
- **验收浏览器**：ego browser（`1283×809` 浅色 7 场景 + `1440×900` 深色 1 场景）+ Playwright Chromium 自动化回归

---

## 一、TDD 先红后绿执行记录

### 1. RED 阶段（编写测试 → 确认失败）
- **后端 Rust RED**：
  - 在 `src-tauri/src/settings.rs` 新增 `legacy_import_prompt_mode_roundtrips_all_variants` 并在 `legacy_settings_json_deserializes_with_safe_defaults` 新增默认策略断言；
  - 在 `src-tauri/src/commands.rs` 新增 `open_source_document_validates_legacy_whitelist_strictly` 与 `load_pseudo_doc_emits_structured_error_code_and_path`；
  - 执行 `cargo test --manifest-path src-tauri/Cargo.toml --lib legacy_import_prompt_mode` → 编译报错 10 项（`LegacyImportPromptMode`、`legacy_import_prompt_mode`、`validate_legacy_source_document_path`、`format_load_error_with_path` 均未定义），符合预期 RED。
- **前端 E2E RED**：
  - 新增 `e2e/verify-legacy-import-confirm.mjs`，覆盖单文件老版 `.doc` 大白话弹窗（含禁技术黑话断言）、打开原文件调用、40px 条 + Popover 按钮、批量 5 份混入 2 份旧版、COM 无损零弹窗、记住选择与伪 `.doc` 承接、偏好设置恢复提醒与 `RestoreView` 白盒补齐；
  - 执行 `node e2e/verify-legacy-import-confirm.mjs` → `TimeoutError: waiting for getByTestId('legacy-import-sheet') to be visible`，符合预期 RED。

### 2. GREEN 阶段（全量实现 → 100% 通过）
| 验证项 | 命令 | 结果 |
|---|---|---|
| Rust 全量单元与集成测试 | `cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1` | **322 passed, 0 failed**（127 lib 单测 + 195 集成测试，含 4 项新增核心测试） |
| TypeScript 静态类型检查 | `pnpm typecheck` | **0 errors** |
| 前端生产构建 | `pnpm build` | **通过**（`dist/` 打包无报错） |
| 新增方案 B 全链路 E2E | `node e2e/verify-legacy-import-confirm.mjs` | **PASS**（6 大场景 + 禁技术术语校验 + 0 pageerror） |
| 历史回归 E2E（反馈 #89） | `node e2e/verify-feedback-89.mjs` | **PASS** |
| 历史回归 E2E（文档上传） | `node e2e/verify-feedback-doc-upload.mjs` | **PASS** |
| 历史回归 E2E（反馈 #87/#88） | `node e2e/verify-feedback-87-88.mjs` | **PASS** |
| 历史回归 E2E（反馈 #66/#67） | `node e2e/verify-feedback-66-67.mjs` | **PASS** |

---

## 二、ego 浏览器 8 场景实机截图验收

### 场景 1：`1283×809` 免费 WPS 导入单 `.doc` 触发大白话确认弹窗
- 验证要点：标题通俗直白（「这是老版 .doc 文件，直接脱敏可能会有一点排版走样」），无任何 `COM`/`FKP`/`OOXML`/`降级`/`兼容模式` 黑话；绿色定心丸明确承诺「软件绝不会改动你的原文件」；两栏清晰对照「直接继续能保住」与「直接继续可能会变」；提供「用 WPS / Word 打开原文件（去另存为 .docx）」与「没关系，直接继续脱敏」双路径及左下角「不再提醒」复选框。

![场景1-单文件老版doc确认](./01-single-doc-confirm-1283x809.png)

### 场景 2：`1283×809` 批量拖入 5 份文档（含 3 份原生 + 2 份老版 `.doc`/`.xls`）
- 验证要点：同批 3 份原生 `.docx`/`.xlsx` **立即静默入队不阻断**；仅 2 份老版文档聚合弹出 **1 次** `LegacyImportSheet`，逐行展示「打开原文件」按钮与底部「在文件夹中打开原文件」，绝不连续弹窗轰炸。

![场景2-批量混入老版聚合确认](./02-batch-mixed-confirm-1283x809.png)

### 场景 3：`1283×809` 确认继续后顶部 40px 白盒条 +「转换详情」一键打开原文件
- 验证要点：入队后顶部 40px 状态条保持紧凑单行不换行；点开「转换详情」Popover 后，明确展示原文件保护承诺、本机引擎探测链路、已保留/未保留要素，以及 2 步指南下方新增的「用 WPS / Word 打开原文件」与「在文件夹中定位」按钮。

![场景3-工作区状态条与转换详情](./03-workspace-bar-and-popover-1283x809.png)

### 场景 4：`1283×809` 本机 Word / WPS COM 无损转换命中（Tier 1 零弹窗）
- 验证要点：默认策略下**零弹窗阻断**直接入队；顶部 40px 绿色状态条清晰写明「原 .doc 文件不改动 · 已自动转为 .docx 脱敏，版式完整保留」。

![场景4-COM无损命中零弹窗](./04-com-lossless-direct-1283x809.png)

### 场景 5：`1283×809` OA 导出伪 `.doc`（HTML/RTF）触发 Tier 3 引导弹窗
- 验证要点：不再被一闪而过的 6 秒 Toast 吞掉，即便关闭了降级提醒仍稳定弹出 Tier 3 引导 Sheet，直白解释“实际是系统导出的网页（HTML）格式”，提供一键「用 WPS / Word 打开原文件（去另存为 .docx）」与「在文件夹中定位」。

![场景5-OA伪doc引导弹窗](./05-pseudo-doc-tier3-1283x809.png)

### 场景 6：`1283×809` 偏好设置 → 脱敏与还原三档配置与恢复提醒
- 验证要点：在「偏好设置 → 脱敏与还原」新增「老版 Office 文档（.doc / .xls / .ppt / .wps）导入提醒」三档单选卡片（`可能排版走样时提醒我（推荐）` / `每次导入老版文档都提醒` / `不再弹窗，直接继续处理`），与 `settings.json` 原子持久化实时同步。

![场景6-偏好设置三档配置](./06-settings-legacy-policy-1283x809.png)

### 场景 7：`1283×809` 还原工作区（`RestoreView`）白盒状态条与「转换详情」补齐
- 验证要点：`RestoreView` 同步挂载 `ConversionDiagPopover`（含打开原文件与定位按钮），左下角摘要如实显示 `含老版文档 · 1 份老版文档将另存为新版格式，图片或复杂排版可能微调`，不再对降级老文档误标“原格式保真”。

![场景7-还原工作区白盒状态条](./07-restore-view-whitebox-1283x809.png)

### 场景 8：`1440×900` 深色主题视觉核验
- 验证要点：深色主题下 `LegacyImportSheet` 绿色定心丸、琥珀差异卡、按钮对比度与边框层次清晰克制，无刺眼发光或溢出。

![场景8-深色主题视觉核验](./08-dark-mode-sheet-1440x900.png)
