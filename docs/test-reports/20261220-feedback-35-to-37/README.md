# 测试报告：反馈 #35 / #36 / #37（v0.3.41）

- **日期**：2026-12-20
- **分支**：`feat/feedback-35-to-37`（发布版本 `v0.3.41`）
- **关联反馈**：
  - `#35`：在自定义词库加入审计局、财政局，但没有和地域名匹配为单位名
  - `#36`：地区 + 单位后缀，不会合并为单位（同时暴露默认白名单 `发改委`、`国资委` 阻断 `云南省发改委`、`昆明市国资委` 合并）
  - `#37`：左侧文档也能「划词入库」

## 一、核心改动验证

1. **白名单泛化后缀精准作用域（#36）**
   - 放行仅落在纯后缀内部 `[region_end..new_end]` 的白名单命中，确保默认白名单 `发改委`/`国资委` 及用户加入的 `审计局`/`财政局` 均不阻断完整地域+机关单位合并，同时独立出现的 `请财政局、审计局协助复核` 仍受保护；完整机构白名单（如 `大理州审计局`、`北京市人民政府`）、跨边界白名单及向后延伸白名单仍严格阻断合并。
2. **吸收紧邻的内置机关后缀 `Org` span 与词库冲突提示（#35）**
   - 合并器允许吸收紧邻地域、无自定义标签且完全落入内置机关后缀表的 `Org` span（任一侧为词库则保留 `MatchSource::Dict` 导出优先级），非后缀企业（如 `华东能源集团有限公司`）绝不误合并。
   - 词库页手动新增、批量粘贴及添加简称时遇同名白名单冲突，自动移出冲突项并通过 Toast 提示。
3. **左侧原文划词入库（#37）**
   - `RedactView` 左侧 `<textarea>` 接入与右侧一致的轻量划词浮层（`data-testid="source-selection-popover"`），复用 `useLinkedScroll.ts` 的 `MIRRORED_STYLES` 实现精确镜像选区定位，允许跨已标蓝复合词整词划选（单行 ≤ 40 字），支持撤销；标题栏元信息更新为 `划选可入库 · N 字`。
   - 偏好设置「合并地域与紧随的机关单位后缀」补充白名单作用域说明文案。

## 二、自动化测试结果

| 测试项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript 类型检查 + Vite 生产构建 | `pnpm typecheck && pnpm build` | PASS |
| Rust 单元 + 集成测试（含新增 #35/#36 端到端用例与 `apply_mappings_safely` 验证） | `cargo test --manifest-path src-tauri/Cargo.toml` | PASS（全部通过，0 failed） |
| 反馈 #35/#36/#37 专项 E2E（6 场景截图） | `node e2e/verify-feedback-35-to-37.mjs` | PASS |
| 反馈 #34 回归 E2E（已同步更新泛化后缀白名单断言） | `node e2e/verify-feedback-34-region-org-merge.mjs` | PASS |
| 反馈 #33 回归 E2E | `node e2e/verify-feedback-33-region-merge.mjs` | PASS |
| 主回归 E2E | `node e2e/verify.mjs` | PASS（38/38 通过，0 console/page errors） |

## 三、测试截图

### 1. 白名单含泛化后缀（`发改委`/`国资委`/`审计局`/`财政局`）时完整合并与独立保护（#35 / #36）
![白名单含泛化后缀时完整合并](01-feedback-35-36-merged-with-whitelist.png)

### 2. 词库页添加「审计局 => 企」自动移出同名白名单并弹出 Toast（#35）
![词库冲突自动移出白名单](02-feedback-35-dict-conflict-auto-resolve.png)

### 3. 完整机构名白名单「大理州审计局」仍严格阻断合并（#36）
![完整机构白名单拦截](03-feedback-36-full-org-whitelist-guard.png)

### 4. 左侧原文区跨已标蓝词条拖选弹出划词浮层（#37）
![左侧原文划词浮层](04-feedback-37-left-selection-popover.png)

### 5. 点击浮层「企」后立即入库、右侧预览同步更新并显示撤销 Toast（#37）
![左侧划词入库生效](05-feedback-37-left-selection-added.png)

### 6. 偏好设置补充白名单泛化后缀说明文案
![设置页说明文案更新](06-settings-org-merge-updated-copy.png)
