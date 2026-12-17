# Word 脱敏范围补齐与导出文件名脱敏 · 测试报告（2026-12-17）

## 一、本次交付内容

1. **Word（`.docx` / `.doc` / `.wps`）脱敏范围补齐（零新增繁琐复选框）**
   - **文本框提取修复**：`extract_xml_paragraphs` 改用段落栈处理嵌套 `<w:p>`（`<w:txbxContent>`），修复文本框后方外层段落文本被截断的问题。
   - **批注与修订作者清理**：当开启「同步脱敏批注、修订与脚注尾注，并清空作者及文档属性」时，清空 `<w:comment>`、`<w:ins>`、`<w:del>` 等元素的 `w:author` / `w:initials` 属性，并清理 `word/people.xml`。
   - **自定义属性与缩略图清理**：清理 `docProps/custom.xml` 中所有自定义属性，移除 `docProps/thumbnail.*` 并同步剥离 `_rels/.rels` 里的缩略图关系，确保 Word 打开不报修复提示。
   - **零耗时嵌入图片诚实提示**：通过扫描 ZIP 目录项统计 `word/media/*` 数量（不解压、不做 OCR）；当文档含图片时，在主工作区原文顶栏复用 PPTX 琥珀色提示条，并在批量导出弹框显示「未处理项：共含 N 张嵌入图片」。纯文字 Word 文档零额外噪音。
2. **导出文件名脱敏与还原回环**
   - **单开关收口**：批量导出弹框新增「同步脱敏导出文件名」（默认开启并持久化至 `AppSettings.redactExportFilename`），与正文共用同一套词库/正则/模型规则及编号分配器。
   - **仅文件名含敏感词补漏**：`redact_batch` 在处理每份文档时同步扫描 `stem`，确保仅出现在文件名中的敏感词也能生成映射并写入 `.wmap`。
   - **原名对照与就地重命名**：导出列表展示高亮标记与 `原名：` 删除线对照，点击「重命名」可直接在行内改名（`Enter` 确认、`Esc` 取消、可「恢复」），并给出手改非标记名不自动还原的诚实提示。
   - **批次目录名跟随脱敏**：`build_batch_dir_name` 采用首份有效导出名，避免本地批次目录暴露敏感项目名。
   - **还原自动复原**：`cmd_export_restored` 自动剥离末尾 `_已脱敏` 并对文件名执行 `restore_fn`；待还原队列中文件名含可还原标记时，自动展示绿色 `还原为：…` 预览行。

---

## 二、自动化测试结果

### 1. Rust 单元测试与集成测试（`cargo test`）

| 测试套件 | 覆盖重点 | 结果 |
|---|---|---|
| `format_adapters::docx_nested_textbox_extraction_preserves_outer_and_inner_paragraphs` | 嵌套文本框外层前文、文本框内文、外层后文完整提取；纯文字 docx 不弹图片提示 | PASS |
| `format_adapters::docx_scrubs_authors_custom_props_people_thumbnail_and_reports_images` | 修订/批注作者、`word/people.xml`、`docProps/custom.xml`、缩略图及 `_rels/.rels` 清理与保留对比；`image_count == 2` 与加载提示 | PASS |
| `commands::tests::filename_only_entity_redacts_and_restores_roundtrip` | 仅文件名含敏感词的独立识别、映射入表、开关切换、自定义重命名净化与还原回环 | PASS |
| 全量 `cargo test`（含历史 175 项回归） | 178 项全部通过，0 失败、0 警告 | PASS |

### 2. 前端构建与 E2E 自动化验证

| 验证项 | 命令 | 结果 |
|---|---|---|
| TypeScript 类型检查 + Vite 生产构建 | `pnpm build` | PASS |
| 本次新功能 E2E | `node e2e/verify-word-scope-and-filename.mjs` | PASS |
| 已有 PPT 与近期反馈回归 | `node e2e/verify-ppt-support.mjs && node e2e/verify-feedback-20261217.mjs` | PASS |

---

## 三、界面实测截图（ego 浏览器）

### 1. 批量导出弹框：文件名脱敏开启 + 原名对照 + 隐形内容明细展开（浅色模式）

验证点：`海湾二期补充投资请示.docx` 自动转为 `〔项02〕补充投资请示_已脱敏.docx` 并显示原名对照；无敏感词的 `设备采购与供应商台账.xlsx` 保持原名；可展开查看按分类聚合的隐形内容明细。

![批量导出弹框浅色模式](./01-export-filename-on.png)

### 2. 关闭文件名脱敏提示 + 行内就地重命名

验证点：取消勾选「同步脱敏导出文件名」后，紧邻开关出现琥珀色提醒「已保留原文件名：其中 1 个文件名含敏感词，发送外部 AI 前请留意」；点击「重命名」将第二份文档改名为 `供应商台账_对外脱敏版_已脱敏.xlsx`，显示「已手动改名」标签、「恢复」按钮与诚实说明。

![关闭文件名脱敏与行内重命名](./02-export-filename-off-and-rename.png)

### 3. 批量还原回环：脱敏文件名自动复原预览

验证点：进入批量还原页后，`〔项02〕补充投资请示_已脱敏.docx` 下方自动展示绿色还原预览 `还原为：海湾二期补充投资请示_已还原.docx`；无标记文件名不显示多余提示。

![批量还原文件名自动复原](./03-restore-filename-roundtrip.png)

### 4. 深色模式验收

验证点：深色主题下文件名标记高亮、原名删除线、隐形内容明细面板与按钮对比度清晰，无视觉错位或遮挡。

![批量导出弹框深色模式](./04-export-dark.png)
