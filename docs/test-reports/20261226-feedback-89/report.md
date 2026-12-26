# 悟鸣文档脱敏专家 v0.3.68（反馈 #89）方案 B 测试验收报告

- **版本升级**：`v0.3.67` → `v0.3.68`（基于 `origin/main` `v0.3.67` 融合反馈文档上传能力顺延发版）
- **日期**：`2026-12-26`
- **实施方案**：主人拍板的 **方案 B**（纯 Rust MS-DOC 原生二进制 FKP 结构引擎 + Windows COM 64/32 位双位宽加固与注册表预检 + 前端 40px 克制白盒转换详情 Popover 与脱敏反馈诊断透传）
- **测试工具链**：
  - `cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1`（Rust 22 套 **317 项**单测与集成测试，**317 passed / 0 failed**，含 `legacy_office` 17/17 通过）
  - `pnpm typecheck`（`tsc --noEmit` 零错误）& `pnpm build`（Vite 生产构建零错误）
  - `node e2e/verify-feedback-89.mjs` & `node e2e/verify-feedback-87-88.mjs` & `node e2e/verify-feedback-66-67.mjs`（全部 PASS，0 console/page errors）
  - **ego-browser v2.3.1** 实机多视口（`1283×809` 浅色与 `1440×900` 深色）真机 E2E 截图验收
  - **macOS QuickLook + LibreOffice Writer** 双引擎真实渲染导出 `.docx` 核验

---

## 一、需求与反馈对应交付清单

| 反馈 ID | 用户诉求 / 根因现象 | 实施方案 B 落地项 | 验收结果 |
|---|---|---|---|
| **#89** | Windows 10 x64 + WPS 环境下《审计工作底稿》旧版 `.doc` 脱敏导出后，仍存在顶部居中加粗丢失、第 3 行 4 列签名栏拆行、第 4–6 行跨列合并单格（含 20+ 跨页段落）整块破出外框、页脚页码 `1` 掉入正文底部、且无降级原因透明说明 | 1. **纯 Rust MS-DOC 原生二进制结构引擎**（新增深模块 `src-tauri/src/formats/doc_binary.rs`，零新依赖、0 KB 膨胀）：解析 `FIB → PlcPcd`（CP→FC 映射）、`PlcfBtePapx → PapxFkp`（含 `sprmPHugePapx` 溢出 `/Data` 流）、`PlcfBteChpx → ChpxFkp`、`PlcfHdd`；以 `sprmPFInTable`/`sprmPFTtp` 确定性判定单元格与行尾（20+ 跨页段落稳居单 `<w:tc>` 内多 `<w:p>`）；以 `sprmTDefTable` `dxaCenter[]` 区间并集算法（±20 dxa 容差）重建统一 `<w:tblGrid>` + `<w:gridSpan>` + `<w:vMerge>` + `<w:tcW>`；还原 `sprmPJc`/`sprmPJc80` 对齐与 `sprmCFBold`/`sprmCHps` 加粗字号；按 `ccpHdd`/`PlcfHdd` 独立输出 `word/header1.xml` 与 `word/footer1.xml`（兼容 `docx.rs` 脱敏替换且页脚不再污染正文）；新增 RTF / HTML / MHTML / Word 2003 XML 伪 `.doc` 魔数识别与清晰提示。<br>2. **Windows COM / 外部转换层双位宽加固**（`src-tauri/src/formats/legacy.rs`）：新增 `advapi32` 注册表 `HKCR` 64/32 位预检免除无 COM 机器无效双冷启动；64 位 PowerShell 遇位宽/类未注册错误自动回退 32 位 `SysWOW64\WindowsPowerShell\v1.0\powershell.exe`；统一 `-EncodedCommand`（UTF-16LE Base64）+ UTF-8 输出编码；`Documents.Open`/`Workbooks.Open`/`Presentations.Open` 3 级参数回退 + `$hadOpen` 单实例防误关保护；扩展 `find_soffice()` 探测 `PATH` 与 Windows 注册表 `UNO\InstallPath`；结构化 `ConversionDiagnostics` 透传至 `LoadedFile`。<br>3. **前端克制白盒诊断交互**（`src/types.ts`、`src/components/ConversionDiagPopover.tsx`、`src/components/RedactView.tsx`、`src/App.tsx`、`src/styles/app.css`）：修复 `.office-readonly-bar` 靠 `warning.includes("图片")` 误挂图片条的语义错位；新增 `structured_builtin` 蓝标（`内置结构重建 · 保留合并表格`）；在 40px 单行条内提供「转换详情」触发克制白盒 Popover（探测链路 + 已保留/未保留要素 + 2 步 WPS 另存 `.docx` 指引）；`FeedbackModal` 自动附带严格脱敏的 `meta.legacyConversion`（零文件名、零路径、零正文）。 | **PASS** |

---

## 二、TDD 先红后绿复现与修复记录

### 2.1 RED（修复前实测失败证据）
1. **Rust 集成测试 RED**（`cargo test --manifest-path src-tauri/Cargo.toml --test legacy_office`）：
   - `error[E0432]: unresolved imports classify_com_error, encode_powershell_utf16le_base64, should_retry_wow64_powershell`
   - 新增《审计工作底稿》真实 FKP 二进制 `.doc` 夹具测试（含 2 列 → 4 列 → 跨 4 列 25 段长正文 → 4 列签名栏 + 居中加粗标题 + `ccpHdd` 页脚 `1`）与伪 `.doc` 魔数测试在修复前无法通过旧版纯文本启发式解析。
2. **前端 E2E RED**（`node e2e/verify-feedback-89.mjs`）：
   - `AssertionError [ERR_ASSERTION]: Expected structured_builtin badge, got: 纯文本 .docx`（旧版 `formatFidelityBadgeInfo` 未支持 `structured_builtin`，且无 `conversion-diag-toggle-btn` / `conversion-diag-popover` 与 `meta.legacyConversion`）。
3. **实机截图阶段发现并修复的视觉 Defect**：
   - 首轮 ego-browser 截图暴露 `.conversion-diag-popover` 复用 `.trust-card` 导致 `bottom: 34px` 冲突压缩背景盒；移除冲突类并补齐 `popBox.height >= 160` E2E 断言后复拍 100% 清晰无重叠。

### 2.2 GREEN（修复后全量测试通过明细）
- `cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1`：**22 套共 317 项全部通过，0 失败**（`legacy_office` 17/17 含 FKP 审计底稿、`/Data` 溢出 `sprmPHugePapx`、伪 `.doc` 魔数、COM 双位宽与 `Open` 回退、脱敏 `conversion_diag` 校验）。
- `pnpm typecheck` (`tsc --noEmit`)：**0 错误**。
- `pnpm build` (`tsc && vite build`)：**构建成功**（0 错误）。
- `node e2e/verify-feedback-89.mjs`：**PASS**（验证 `structured_builtin` 徽章、无误挂图片条、40px 单行高度、`conversion-diag-popover` 完整盒模型与 Escape 关闭、`meta.legacyConversion` 零隐私泄露、原生 COM 32 位 WOW64 绿标场景）。
- `node e2e/verify-feedback-87-88.mjs`：**PASS**。
- `node e2e/verify-feedback-66-67.mjs`：**PASS**（1283×809 预览条与只读条 40px 零偏差对齐）。

---

## 三、真实导出 `.docx` OOXML 几何与双引擎渲染实测

基于反馈 #89 还原的《审计工作底稿》真实 MS-DOC FKP 二进制夹具，经 `Converter::BuiltIn`（纯 Rust `doc_binary` 引擎）导出并执行脱敏 → 还原往返后实测如下：

| 核验维度 | 实测结果 | 结论 |
|---|---|---|
| `<w:tbl>` 数量与 `<w:tr>` 行数 | 严格 **1 个统一表格 · 7 行**（零破表碎片、零拆裂第 3 行、零第 6 行 4 列幻影空行） | PASS |
| `<w:tblGrid>` 统一列网格 | `[1800, 3600, 1500, 2126]` dxa（合计 `9026 dxa` 标准 A4 可打印宽） | PASS |
| `<w:gridSpan>` 水平合并 | 第 1–2 行右格 `<w:gridSpan w:val="3"/>`（2 处）；第 4–6 行整行合并 `<w:gridSpan w:val="4"/>`（3 处） | PASS |
| 第 5 行 25+ 段落正文 | 全部 26 个独立 `<w:p>` 稳居同一 `<w:tc>` 内，左右外框连续不断裂 | PASS |
| 对齐与字符样式 | 标题 `审计工作底稿` 还原 `<w:jc w:val="center"/>` + `<w:b/>` + `<w:sz w:val="36"/>`；`附件：页` 还原 `<w:jc w:val="right"/>` | PASS |
| 页眉页脚分离与脱敏 | `word/header1.xml` 独立存放并成功脱敏 `张伟明 → 唐叙白`；`word/footer1.xml` 独立存放页码 `1`，正文末尾零残留 | PASS |
| 脱敏 → 还原往返 | `read_docx_text` 100% 字符一致，表格与合并网格 XML 完整保留 | PASS |

---

## 四、实机 E2E 与 `.docx` 渲染验收截图清单

所有截图均存档于 `/tmp/wuming-admin/feedback-20261226-89/screenshots/`（并同步归档至仓库 `docs/test-reports/20261226-feedback-89/`）：

1. `/tmp/wuming-admin/feedback-20261226-89/screenshots/01-doc-struct-bar-1283.png` — `1283×809` 浅色：导入 `.doc` 后 40px 单行只读状态条展示蓝色 `内置结构重建 · 保留合并表格` 徽章与「转换详情」链接，与右侧预览模式条严格同行对齐。
2. `/tmp/wuming-admin/feedback-20261226-89/screenshots/02-doc-whitebox-popover-1283.png` — `1283×809` 浅色：点击「转换详情」展开克制白盒 Popover，完整呈现 5 步引擎探测链路（LibreOffice → Word COM → WPS 64 位/32 位 WOW64 → 内置 FKP 引擎命中）、已保留/未保留要素、表格结构统计及 2 步 WPS 另存 `.docx` 指引。
3. `/tmp/wuming-admin/feedback-20261226-89/screenshots/03-doc-com-full-popover-1283.png` — `1283×809` 浅色：本机 WPS 32 位 WOW64 COM 命中时展示绿色 `本机转换 .docx · 完整保真` 徽章，Popover 清晰标出 32 位 WOW64 命中且不显示降级另存提示。
4. `/tmp/wuming-admin/feedback-20261226-89/screenshots/04-feedback-diag-modal-1283.png` — `1283×809` 浅色：问题反馈弹窗保持克制无冗余 UI，提交时自动在 `meta.legacyConversion` 携带脱敏诊断摘要（零文件名/零路径/零正文，E2E 已断言）。
5. `/tmp/wuming-admin/feedback-20261226-89/screenshots/05-doc-whitebox-dark-1440.png` — `1440×900` 深色：深色主题下的 `.office-readonly-bar` 与转换详情白盒 Popover 对比度清晰、边框克制、零错位。
6. `/tmp/wuming-admin/feedback-20261226-89/screenshots/06-docx-fb89-quicklook-render.png` — macOS QuickLook 真实渲染的脱敏导出 `fb89_redacted.docx`：居中大号加粗标题「审计工作底稿」、页眉 `内部底稿 联系人唐叙白` 已脱敏、7 行 4 列变列合并表格外框完整、25+ 段落全部稳居框内、右对齐「附件：页」、独立页脚 `1`。
7. `/tmp/wuming-admin/feedback-20261226-89/screenshots/07-docx-fb89-libreoffice-grid.png` — LibreOffice Writer 真实渲染的 `fb89_redacted.pdf` 页面：验证 `<w:tblLayout w:type="fixed"/>` 与 `[1800, 3600, 1500, 2126]` dxa 4 列精确网格宽比在桌面 Office 套件下严格生效。
