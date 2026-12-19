# 悟鸣文档脱敏专家 · 安全止血包测试报告

- **日期**：2026-12-19
- **分支**：`feat/security-hardening` → 合并至 `main`
- **覆盖范围**：P0 隐私止血（明文历史根除、真·阅后即焚、`.wmap` 头部零泄漏）、P1 OOXML 深度防泄漏与样式保真、图片 EXIF 无损剥离、导出后零残留反向自检闭环

---

## 一、自动化测试汇总

| 测试套件 | 命令 | 结果 |
| :--- | :--- | :---: |
| Rust 单元测试（`--lib`） | `cargo test --manifest-path src-tauri/Cargo.toml --lib` | **68 / 68 通过** |
| Rust 安全止血专项集成测试 | `cargo test --manifest-path src-tauri/Cargo.toml --test security_hardening` | **5 / 5 通过** |
| Rust 全量集成回归测试 | `cargo test --manifest-path src-tauri/Cargo.toml` | **100% 通过（0 失败）** |
| TypeScript 类型检查 + Vite 构建 | `pnpm typecheck && pnpm build` | **通过（0 错误）** |
| 安全止血包 Playwright E2E | `node e2e/verify-security-hardening.mjs` | **通过（5 张截图，0 页面报错）** |
| 严格纯离线 & 反馈回归 E2E | `node e2e/verify-feedback-offline.mjs` | **通过（4 / 4 场景）** |

---

## 二、核心改动与验证明细

### 1. P0 隐私止血：消除明文落盘 + 真·阅后即焚 + `.wmap` 头部脱敏
- `mapping_history.rs`：重构为**默认纯内存零落盘**（`MemoryOnly`），可选**仅剪贴板速脱 AES-256-GCM 加密留存**（`mapping_history.enc` + `0600` 权限，上限 30 条 / 7 天），启动时自动安全覆写删除旧版明文 `~/.wredaction/mapping_history.json`。文档批量脱敏不再写入映射历史。
- `cmd_burn_session` + `App.tsx`：点击「阅后即焚」同步清空前端队列/内存映射/口令引用、Rust `ONNX_DOC_CACHE`、内存与磁盘加密历史、`USED_CONVERTERS` 转换器缓存以及导出自检遥测态。
- `crypto.rs` + `wmap_discovery.rs`：`.wmap` v2 头部新增 `stemHashes`（SHA-256 截断指纹）并增加防泄漏守卫，绝不在明文 `docStems`/`batchDirName` 中写入任何已知敏感原文，同时保持自动钥匙匹配能力。

### 2. P1 OOXML 隐藏载体全链路净化 + EXIF 剥离 + 段内样式保真
- **DOCX**：补全 `word/charts/chart*.xml`、`word/diagrams/*.xml`、`customXml/*.xml`、`word/settings.xml`（`<w:docVar>`）、新版 `commentsExtended/Extensible.xml`、递归脱敏 `word/embeddings/*.xlsx`、`docProps/app.xml`（`Template`/`HyperlinkBase`/`TitlesOfParts`）。
- **XLSX**：真正清洗 `xl/workbook.xml` 工作表名并同步改写公式工作表引用；补全 `xl/pivotCache/*.xml`、`xl/charts/*.xml`、`xl/tables/*.xml`、页眉页脚、批注作者与线程批注、`docProps/custom.xml`、`docProps/thumbnail.*`、`docProps/app.xml` `<TitlesOfParts>`；解析 `xl/styles.xml` 将货币格式数值与日期序列号纳入预览与脱敏；补齐 `xl/media/*` 图片计数。
- **PPTX**：补全母版/版式/备注母版、新版批注与作者表、递归脱敏 `ppt/embeddings/*.xlsx`、`docProps/custom.xml`、`thumbnail.*`、`app.xml` `<TitlesOfParts>`；补齐 `ppt/media/*` 图片计数。
- **图片 EXIF 无损剥离**：新增 `formats/exif.rs`，纯 Rust 无损剥离 JPEG（`APP1`/`APP13`/`COM`）与 PNG（`eXIf`/`tEXt`/`zTXt`/`iTXt`/`tIME`）元数据块。
- **段内多实体混排样式保真**：`compute_run_preserving_replacements` 升级为 Myers 多区间字符 Diff，同段落多处脱敏时完整保留中间 Run 的加粗/标红/字号样式。
- **还原元数据解耦**：`OfficeTransformOptions::for_restoration()` 将批注/脚注转换与元数据擦除解耦。

### 3. P1 导出后「零残留反向自检」闭环
- 新增 `formats/audit.rs`：导出完成后独立解压检查最终产物全部 XML、`.rels` 及递归检查 `embeddings/*.xlsx` / 二进制 OLE 对象；通过时在 Toast、状态栏胶囊与「本地安全白盒」给出 `0 残留` 校验结果并支持导出《脱敏零残留自检凭证.md》；检出残留时自动弹出红色告警并精确定位文件与内部部件路径。

---

## 三、端到端实测截图

### 1. 偏好设置 → 安全与数据（默认纯内存零落盘 & 导出零残留自检开关）
![偏好设置安全与数据](./01-security-settings-memory-only.png)

### 2. 批量脱敏导出弹窗（隐形载体全覆盖 + 文本换行无裁切）
![批量脱敏导出弹窗](./02-export-sheet-hardened.png)

### 3. 导出完成 · 零残留反向自检报告弹窗（0 残留 · 17 部件）
![零残留反向自检报告弹窗](./03-export-audit-report-modal.png)

### 4. 本地安全白盒（0 条磁盘明文历史 · ONNX 缓存 · 最近导出自检直达）
![本地安全白盒](./04-security-whitebox-audit-status.png)

### 5. 执行「真·阅后即焚」后（队列、内存映射与自检状态全清零）
![阅后即焚后状态](./05-after-true-burn-session.png)
