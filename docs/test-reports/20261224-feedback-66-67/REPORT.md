# 悟鸣文档脱敏专家 — 反馈 #66 / #67 测试报告（v0.3.57）

- **测试日期**：2026-12-24
- **测试视口**：`1283×809`（完全复现反馈用户 Windows 10 x64 原窗宽，右侧预览栏实测 `506px`）
- **验证脚本**：`e2e/verify-feedback-66-67.mjs`
- **回归脚本**：`e2e/verify-ai-collab-enhancement.mjs`、`e2e/verify-feedback-60-to-62.mjs`

## 一、变更摘要

1. **反馈 #66（脱敏模式栏文案精简与左右单行对齐）**：
   - 模式栏按钮/芯片精简为：`占位符`、`仿真替换`、`不可逆掩码`、`保留后缀`、`金额缩放`。
   - 掩码模式提示精简为：`不生成 .wmap`（完整不可逆警示保留在 hover `title` 与导出弹窗中）。
   - `.office-readonly-bar` 与 `.preview-mode-strip` 统一 `min-height: 40px; box-sizing: border-box;`，紧凑间距确保 `1283×809` 全状态下严格单行且左右基准线 `0px` 齐平。
2. **反馈 #67（「拟真假数据」更名为「仿真替换」，方案 A）**：
   - 全端术语统一：`RedactView.tsx` 模式栏与 tooltip、`Modals.tsx` 设置页说明/下拉选项与导出弹窗、`RestoreView.tsx` 还原页提示与「仿真还原模式」徽标、`App.tsx` Toast 提示。

## 二、实测像素数据（`1283×809`）

| 场景 | 右栏宽 | 右侧模式条高 | 左侧只读栏高 | 高度差 | 横向溢出 | 结论 |
|---|---:|---:|---:|---:|---|---|
| 占位符 + 保留后缀 | 506px | 40px | 40px | **0px** | false | PASS |
| 占位符 + 保留后缀 + 金额缩放（`×0.43`） | 506px | 40px | 40px | **0px** | false | PASS |
| 仿真替换 + 金额缩放（`×0.43`） | 506px | 40px | 40px | **0px** | false | PASS |
| 不可逆掩码 + `不生成 .wmap` | 506px | 40px | 40px | **0px** | false | PASS |

## 三、截图验收

- 占位符 + 保留后缀单行对齐：![占位符单行对齐](./01-1283-placeholder-aligned.png)
- 同时开启保留后缀与金额缩放（含 `×0.43` 徽标）单行对齐：![金额缩放单行对齐](./02-1283-scale-badge-single-row.png)
- 切换「仿真替换」模式与 Toast 提示：![仿真替换模式](./03-1283-synthetic-replace.png)
- 切换「不可逆掩码」模式（含 `不生成 .wmap`）单行对齐：![不可逆掩码单行对齐](./04-1283-mask-single-row.png)
- 设置页「规则设置」下拉选项与说明同步：![设置页下拉选项](./05-settings-dropdown.png)
- 批量还原页「仿真还原模式」徽标：![还原页仿真徽标](./06-restore-synthetic-badge.png)

## 四、自动化检查结果

- `npm run typecheck && npm run build`：通过（0 错误）
- `node scripts/check-ui-no-real-samples.mjs`：通过（`0 real-entity sample leaks`）
- `node e2e/verify-feedback-66-67.mjs`：PASS（0 console/page errors）
- `node e2e/verify-ai-collab-enhancement.mjs`：`ALL 6 AI-COLLAB ENHANCEMENT E2E CHECKS PASSED.`
- `node e2e/verify-feedback-60-to-62.mjs`：`ALL FEEDBACK #60-#62 E2E CHECKS PASSED!`
