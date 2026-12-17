# 词库删除防误触、文案消歧与导入目录统一测试报告

2026-12-17，基于 v0.3.26，macOS（Apple Silicon）。

## 改动摘要

1. **消除确认弹窗文案歧义**：移除「立即保存到本机」这类易被误解为“锁死为永久不可改词库”的表述，明确说明删除仅作用于当前筛选/当前词库、立即生效、支持顶部提示栏「撤销」恢复，且软件内词库随时可增删改；同步更新「恢复默认示例」弹窗文案。
2. **「清空当前词库」防误触**：未筛选时工具栏不再直接暴露 `清空词库`（即使词条数 ≥ 50），将其收进右上角「更多 ▾」菜单底部；仅在筛选或搜索后于工具栏显示 `删除当前筛选 (N)`。确认弹窗内新增「先导出备份」按钮，删除/清空后在顶部提示栏提供一键「撤销」。
3. **统一导入/导出默认目录**：`importDepartmentTomlApi`（`.toml`）与 `importProfileJsonApi`（`.json`）调用系统文件选择器时补传 `defaultPath`，并与对应导出接口共用上次选择的目录记忆（`localStorage` 键 `wuming_redaction_last_shared_dir_v1`，无记录时回落到桌面 `sharedDir`）。

## 测试结果

| 检查项 | 方式 | 结果 |
| --- | --- | --- |
| TypeScript 类型检查与前端构建 | `pnpm run typecheck && pnpm run build` | 通过 |
| 词库安全删除、菜单收纳、文案消歧、弹窗备份与撤销恢复 | `node e2e/verify-dict-safety.mjs` | 通过（6/6） |
| 超大词库（20,000 条）导入、分页与筛选删除回归 | `node e2e/verify-large-dict.mjs` | 通过 |
| 词库就地改类与撤销回归 | `node e2e/verify-dict-category-edit.mjs` | 通过 |
| 浅/深色 UI 减负与「更多 ▾」菜单回归 | `node e2e/verify-ui-declutter.mjs` | 通过 |
| 旧版全量脚本 `e2e/verify.mjs` | `node e2e/verify.mjs` | 失败于 `E2E-01`（`.disclaimer-bar` 已在历史版本移除，与本次改动无关） |

> 说明：系统原生文件选择对话框的 `defaultPath` 与目录记忆仅在 Tauri 桌面端运行时生效，浏览器模式下未触发原生对话框；路径解析（含 Windows 盘符根目录 `C:\`）已按代码逻辑核对。

## 截图

### 1. 未筛选时工具栏不暴露「清空词库」（64 条词条）
![未筛选无清空按钮](01-unfiltered-no-clear-btn.png)

### 2. 「清空当前词库」收进「更多 ▾」菜单底部
![更多菜单内清空词库](02-more-menu-clear-all.png)

### 3. 筛选删除确认弹窗（消歧文案 + 先导出备份）
![筛选删除弹窗](03-filtered-delete-modal.png)

### 4. 删除后顶部提示栏提供一键「撤销」
![删除后撤销提示](04-after-delete-with-undo.png)

### 5. 「清空当前词库」确认弹窗
![清空词库弹窗](05-clear-all-modal.png)
