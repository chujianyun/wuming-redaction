# 测试报告：2026-12-17 管理中台反馈 #7 与 #8 修复验收（v0.3.27）

- **测试日期**：2026-12-17
- **目标版本**：`v0.3.27`
- **对应变更**：
  1. **反馈 #8**：导出共用词库包 (`.json`)、共用词库 (`.toml`)、单独备份还原钥匙 (`.wmap`) 统一自动追加本地日期时间 `_YYYYMMDD_HHMMSS` 并清洗 Windows/macOS 非法文件名与保留名；批次随导出自动生成的 `【勿发AI】还原钥匙.wmap` 保持原名不动。
  2. **反馈 #7**：
     - 拆分脱敏与还原对话框标题与过滤器：批量还原「导入文件夹」标题修正为 `选择包含 AI 返回稿的文件夹（列表不显示文件属正常，直接点「选择文件夹」）`；「导入文件」过滤器默认同时展示办公文档与 `.wmap` 并提供「所有文件 (`*`)」；
     - 批量还原「导入文件」与拖拽支持文档 + `.wmap` 混合导入自动分流（自动入队文档并直接定位该 `.wmap` 弹出解锁口令框）；「导入文件夹」遇到仅含 `.wmap` 的目录时亦自动识别并引导解锁；
     - 修复 `loadFilesByPathsApi` 目录展开时因 `paths[i]` 索引越界导致的崩溃 Bug，改为 Rust 侧 `cmd_load_files` 精确附带失败文件名；
     - 修复 `ingestLoadedFilesToRestore` 错误 toast 被后续消息覆盖的问题；
     - 批量还原递归扫描文件夹时自动跳过嵌套 `已还原/` 子目录（直接选中 `已还原/` 本身仍正常加载）；
     - 为还原导入文件/文件夹/钥匙对话框自动补齐 `defaultPath`（直达当前或最近脱敏批次目录）；更新还原页 Dropzone 文案与按钮 tooltip。

---

## 一、自动化测试汇总

| 测试项 | 命令 | 结果 | 详情 |
| --- | --- | --- | --- |
| TypeScript 类型检查 & 前端生产构建 | `pnpm typecheck && pnpm build` | ✅ PASS | 0 错误，产物构建正常 |
| 导出文件名工具边界断言 | `node --experimental-strip-types ...` | ✅ PASS | 9/9 通过（非法字符清洗、Windows 保留名 `CON`、空名兜底、时间戳防重叠加） |
| Rust 全量单元与集成测试 | `cargo test --manifest-path src-tauri/Cargo.toml` | ✅ PASS | **178 passed, 0 failed**（含新增 `cmd_load_files` 失败文件名前缀、跳过 `已还原/`、`cmd_find_wmaps_in_dirs`、`find_latest_batch_dir`、`format_timestamp_with_seconds` 测试） |
| 专项端到端测试（含截图） | `node e2e/verify-feedback-20261217.mjs` | ✅ PASS | 6/6 场景通过，0 pageerror |
| UI 减负回归测试（浅/深色） | `node e2e/verify-ui-declutter.mjs` | ✅ PASS | 浅色 5 项 + 深色回归通过 |

---

## 二、端到端验收截图记录

### 1. 导出共用词库包 (`.json`) 自动附带本地日期时间（反馈 #8）
- 导出文件名实测：`词库包_通用_20261217_204513.json`，且重新导入该带时间戳文件后词库完整无损。

![导出词库包 JSON 带时间戳](./screenshots/01-profile-json-export-timestamp.png)

### 2. 导出共用词库 (`.toml`) 自动附带本地日期时间（同源修复）
- 导出文件名实测：`共用词库_20261217_204514.toml`。

![导出共用词库 TOML 带时间戳](./screenshots/02-dict-toml-export-timestamp.png)

### 3. 批量还原页导入文案、支持格式提示与按钮说明（反馈 #7）
- Dropzone 清晰说明支持 Word / Excel / PPT / .csv / .md / .txt 及自动匹配钥匙 / 一并选入 `.wmap`；「导入文件夹」tooltip 明确说明 Windows 选文件夹时不显示文件、直接点「选择文件夹」即可。

![批量还原页导入区域优化](./screenshots/03-restore-import-ux.png)

### 4. 批量还原同时导入 AI 返回稿 + `.wmap` 还原钥匙自动分流解锁（反馈 #7）
- 同时选入 `项目方案_AI润色.txt` 与 `【勿发AI】还原钥匙.wmap` 后，文档入队且不再对 `.wmap` 报格式错误，直接弹出「解锁已匹配的还原钥匙」口令框并锁定该钥匙文件。

![文档与 wmap 混合导入自动分流解锁](./screenshots/04-restore-mixed-doc-and-wmap-unlock.png)

### 5. 输入口令解锁后精准无损还原（反馈 #7）
- 输入口令后立即精准还原 2 处标记且全部零残留。

![混合导入解锁后精准还原](./screenshots/05-restore-completed-after-mixed-import.png)

### 6. 单独备份还原钥匙 (`.wmap`) 自动附带日期时间（同源修复）
- 导出文件名实测：`还原钥匙_24条_20261217_204519.wmap`（批量导出随批次生成的 `【勿发AI】还原钥匙.wmap` 保持原名不变）。

![单独备份还原钥匙带时间戳](./screenshots/06-standalone-wmap-export-timestamp.png)
