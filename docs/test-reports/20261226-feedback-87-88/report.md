# 悟鸣文档脱敏专家 v0.3.66（反馈 #87 / #88）方案 B 测试验收报告

- **版本升级**：`v0.3.65` → `v0.3.66`
- **日期**：`2026-12-26`
- **实施方案**：主人拍板的 **方案 B**（全链路 Windows COM 加固与套件扩展 + BuiltIn 智能加权列宽 OOXML 重建与空单元格/首列多段修复 + 偏好设置三联单选模式卡片与实时白盒示例）
- **测试工具链**：
  - `cargo test --manifest-path src-tauri/Cargo.toml`（Rust 22 套 313 项单测与集成测试，**313 passed / 0 failed**）
  - `pnpm typecheck`（`tsc --noEmit` 零错误）& `pnpm build`（Vite 生产包零报错）
  - `node e2e/verify-feedback-87-88.mjs` & `node e2e/verify-feedback-66-67.mjs`（全部 PASS）
  - **ego-browser v2.3.1** 实机多视口（`1283×809` 与 `1440×900` 浅/深色）真机截图验收
  - LibreOffice + macOS QuickLook 真实渲染 `BuiltIn` 导出 `.docx` 版式核验

---

## 一、需求与反馈对应功能点清单

| 反馈 ID | 用户诉求 / 问题现象 | 实施方案 B 落地项 | 验收结果 |
|---|---|---|---|
| **#87** | 导出脱敏/还原 Word 文档表格列宽塌陷为单字竖条，格式不能还原 | 1. 抽离跨平台 `build_windows_com_script` & `windows_com_prog_ids`，彻底修复 PowerShell 只读自动变量 `$pid` → `$progId`；临时副本防文件占用锁死、直传+`[ref]` 双兼容 `SaveAs`/`SaveAs2`、`Close(0)/Quit(0)` + `ReleaseComObject`、`run_with_timeout` 捕获 `stderr`、扩展 Windows COM 至 `.xls/.et` 与 `.ppt/.dps`，并新增内存级会话转换缓存（消除导入/导出二次冷启动，drop 仍实时清理临时文件）。<br>2. 升级 `BuiltIn` 通道 `write_structured_docx` 补齐 ECMA-376 A4 页面（`11906×16838 dxa`）、总宽 `9026 dxa`、`fixed` 布局、`<w:tblGrid>` 加权 `<w:gridCol>`（单列 ≥ `1200 dxa`）、单元格 `<w:tcW>`、`<w:tblCellMar>` 与深灰边框（`#595959`）。<br>3. 修复 `parse_doc_blocks` 空单元格连续 `\u{07}\u{07}` 提前断行与首列多段落 `\r` 误拆表格 Bug。 | **PASS** |
| **#88** | 偏好设置 → 脱敏与还原 → 脱敏输出模式右侧大片空白黑洞、左侧长文挤压且含错别字「防 AI 改标」，引发「不可逆掩码」缺失误解 | 1. 改为全宽 `.setting-row-stacked`，头部展示标题与实时可逆性状态胶囊（`支持 100% 无损还原` / `不可逆 · 不生成 .wmap`）。<br>2. 复刻「安全与数据」单选卡片文法，同屏并排 3 列等宽卡片（`仿真替换` / `占位符` / `不可逆掩码`，1283×809 下实测全部 `173×102px` 严格同行对齐），彻底消除右侧 245×130px 空白黑洞。<br>3. 下方新增实时联动 `.setting-whitebox-example` 白盒输入/输出示例。<br>4. 修正错别字 `防 AI 改标` → `防 AI 改写`，精简冗余文案。<br>5. 清理合并 `app.css` 重复定义 `.setting-row-stack` → `.setting-row-stacked`。<br>6. 为「占位符括号样式」补齐非占位符模式下的「仅占位符模式生效」轻提示。 | **PASS** |

---

## 二、TDD 先红后绿复现与修复记录

### 2.1 原有单测漏测原因
1. `convert_doc_with_windows_com` 受 `#[cfg(target_os = "windows")]` 门控，macOS 开发环境执行 `cargo test` 从未编译或检查其中的 PowerShell 脚本，导致 `foreach($pid in ...)` 写入 PowerShell 只读内置变量 `$PID` 的致命 Bug 逃逸。
2. `legacy_office.rs` 原有 `builtin_doc_converter_preserves_table_structure_as_w_tbl` 仅做 3 个子串检查（`<w:tbl>` / `<w:tr>` / `<w:tc>`），未校验 OOXML 几何契约（`tblGrid`/`gridCol`/`tcW`/`tblW`/`pgSz`），也未覆盖空单元格与首列多段落样本。
3. #88 偏好设置缺少针对模式展示结构、错别字守卫及实时白盒联动的端到端断言。

### 2.2 RED（修复前实测失败日志摘要）
1. `cargo test --manifest-path src-tauri/Cargo.toml --test legacy_office`：
   - `windows_com_script_source_avoids_readonly_pid_and_covers_all_office_kinds` **FAILED**：`PowerShell $pid is a read-only automatic variable ($PID); assigning to it crashes Windows COM 100% of the time`
   - `audit_doc_builtin_table_preserves_ooxml_geometry_weighted_widths_and_empty_cells` **FAILED**：`BuiltIn table must not use w:tblW=0 auto`，且实测输出 XML 暴露空单元格导致 Row 5 注入第 3 列、Table 2 Row 2 被拦腰拆成两行。
2. `node e2e/verify-feedback-87-88.mjs`：
   - **FAILED**：`AssertionError: Typo "防 AI 改标" still present`（同时缺失三联卡片、可逆性胶囊与白盒示例）。

### 2.3 GREEN（修复后全量测试通过明细）
- `cargo test --manifest-path src-tauri/Cargo.toml`：**22 套测试（20 套非空）共 313 项全部通过，0 失败**（其中 `legacy_office` 13/13 通过，含新增的审计表格几何+空单元格+往返测试、跨平台 Windows COM 全套件脚本守卫测试）。
- `pnpm typecheck` (`tsc --noEmit`)：**0 错误**。
- `pnpm build` (`tsc && vite build`)：**构建成功**（528ms）。
- `node e2e/verify-feedback-87-88.mjs`：**PASS**（验证 3 张卡片同行等宽、可逆胶囊联动、白盒示例联动、无错别字、括号样式上下文提示）。
- `node e2e/verify-feedback-66-67.mjs`：**PASS**（1283×809 预览条单行对齐与设置页回归 0 错误）。

---

## 三、导出 `.docx` 表格 OOXML 几何实测数据（反馈 #87）

针对审计工作底稿二进制 `.doc` 夹具（含短表头列「项目名称」+ 长内容列「清河农信社系统2020年至2024年专项审计项目」、行尾空单元格「备注 | 空」、首列多段落「复核意见 / 二审确认」、以及 3 列含中间空单元格附表），经修复后 `BuiltIn` 导出 `.docx`（`/tmp/wuming-admin/feedback-20261226-87-88/audit_fixed.docx`）实测 XML 几何参数如下：

| OOXML 几何项 | 实测输出值 | 校验结论 |
|---|---|---|
| `<w:pgSz>` | `w:w="11906" w:h="16838"`（标准 A4 纵向） | PASS |
| `<w:pgMar>` | `top/right/bottom/left="1440"`（1 英寸页边距） | PASS |
| `<w:tblW>` | 表 1：`w:w="9026" w:type="dxa"`；表 2：`w:w="9026" w:type="dxa"` | PASS（零 `auto`/`0` 塌陷） |
| `<w:tblLayout>` | `w:type="fixed"`（两表均显式固定） | PASS |
| 表 1 `<w:tblGrid>` | `gridCol[0] = 2759 dxa`（30.6%），`gridCol[1] = 6267 dxa`（69.4%），合计 `9026 dxa` | PASS（均 ≥ `1200 dxa`，长内容列加权占优） |
| 表 2 `<w:tblGrid>` | `[2791, 3444, 2791]` dxa，合计 `9026 dxa` | PASS（3 列完整，中间空单元格未断行） |
| `<w:tcW>` 覆盖率 | 16 / 16 单元格全部写入显式 `<w:tcW w:type="dxa"/>` | PASS |
| 脱敏 → 还原往返 | `read_docx_text` 100% 还原一致，`tblW`/`gridCol`/`tcW` 完整保留 | PASS |

---

## 四、ego-browser 实机 E2E 验收截图清单

所有截图均保存于 `/tmp/wuming-admin/feedback-20261226-87-88/screenshots/`：

1. `/tmp/wuming-admin/feedback-20261226-87-88/screenshots/01-settings-placeholder-1283.png` — `1283×809` 偏好设置 → 脱敏与还原（默认占位符选中，三张模式卡片严格 `173×102px` 同行等宽，底部场景单行零孤字折行，实时白盒示例清晰，右侧空白彻底消除）。
2. `/tmp/wuming-admin/feedback-20261226-87-88/screenshots/02-settings-synthetic-1283.png` — `1283×809` 切换「仿真替换」卡片：绿色高亮 + `支持 100% 无损还原` 胶囊 + 实时仿真白盒示例（`林致远 · 启明科技有限公司 · 13987654210`）。
3. `/tmp/wuming-admin/feedback-20261226-87-88/screenshots/03-settings-bracket-context-hint-1283.png` — `1283×809` 滚动展示下方「占位符括号样式」在非占位符模式下的柔和上下文提示徽章 `仅占位符模式生效`。
4. `/tmp/wuming-admin/feedback-20261226-87-88/screenshots/04-settings-mask-1283.png` — `1283×809` 切换「不可逆掩码」卡片：琥珀色高亮 + `不可逆 · 不生成 .wmap` 胶囊 + 实时掩码白盒示例（`张*明 · 星河****公司 · 138****5678`），下方金额缩放与保留前后缀自动禁用。
5. `/tmp/wuming-admin/feedback-20261226-87-88/screenshots/05-settings-security-consistency-1283.png` — `1283×809` 偏好设置 → 安全与数据对比截图，验证单选卡片与状态胶囊视觉体系高度统一。
6. `/tmp/wuming-admin/feedback-20261226-87-88/screenshots/06-settings-wide-dark-1440.png` — `1440×900` 宽屏深色主题下的偏好设置 → 脱敏与还原，三联模式卡片与白盒示例对比度清晰、无暗色失真。
7. `/tmp/wuming-admin/feedback-20261226-87-88/screenshots/07-main-redact-workspace-1283.png` — `1283×809` 主工作区脱敏预览回归验证（模式切换条单行对齐、功能正常）。
8. `/tmp/wuming-admin/feedback-20261226-87-88/screenshots/08-docx-audit-table-rendered.png` — 修复后 Rust `BuiltIn` 通道真实生成的 `audit_fixed.docx` 经 macOS QuickLook 原生渲染图：审计底稿双列表格与附表三列表格列宽比例匀称、边框清晰、空单元格与首列多段均完好无损。
