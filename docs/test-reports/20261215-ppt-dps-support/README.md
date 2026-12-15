# PPT / WPS 演示稿文字脱敏与图片文字不打码高亮说明 — 测试报告

- **日期**：2026-12-15
- **分支**：`feat/ppt-dps-support`（发布版本 `v0.3.9`）
- **测试范围**：
  1. `.pptx` 原生 XML 解析、跨 `<a:t>` run 保留样式脱敏、演讲者备注、批注、图表/SmartArt、超链接地址及核心元数据净化与无损还原；
  2. `.ppt` 与 WPS 演示稿 `.dps` 的本机转换（OOXML 直接读取 / LibreOffice 保留排版 / 内置 CFB 解析兜底）与 `.pptx` 导出；
  3. 前端文件导入入口、左侧队列高亮提示及原文顶栏高亮说明（明暗双模式）。

## 1. 自动化测试结果

| 测试套件 | 命令 | 结果 |
| :--- | :--- | :--- |
| Rust 单元测试（含 `pptx` 与 `legacy` `.ppt`/`.dps`） | `cargo test --lib formats::` | **4 / 4 通过** |
| Rust 集成测试（`pptx_and_dps_load_warning_redact_export_and_restore`） | `cargo test --test format_adapters pptx_and_dps` | **1 / 1 通过** |
| Rust 全量测试 | `cargo test` | **全部通过** |
| 前端 TypeScript 与生产构建 | `pnpm build` | **通过** |
| Playwright 端到端测试（浅色 + 深色） | `node e2e/verify-ppt-support.mjs` | **2 / 2 通过，0 控制台错误** |

## 2. 视觉与交互验收截图

### 2.1 浅色模式：`.pptx` 导入与高亮说明
左侧队列 `.pptx` / `.dps` 文件项下方均出现琥珀色高亮说明「幻灯片里图片/截图内的文字不会做打码处理」，中间原文区顶部同步高亮提示，右侧正文与演讲者备注准确脱敏。

![浅色模式 PPTX 高亮说明](01-ppt-notice-light-pptx.png)

### 2.2 深色模式：`.pptx` 导入与高亮说明
深色模式下琥珀色提示条、徽章与脱敏占位符对比度清晰、无裁切或重叠。

![深色模式 PPTX 高亮说明](02-ppt-notice-dark-pptx.png)

### 2.3 浅色模式：WPS 演示稿 `.dps` 切换验证
选中 `.dps` 文件后，原文区顶栏同时提示「幻灯片里图片/截图内的文字不会做打码处理」与「`.dps` 脱敏后将导出为 `.pptx`」。

![浅色模式 DPS 高亮说明](03-dps-notice-light.png)
