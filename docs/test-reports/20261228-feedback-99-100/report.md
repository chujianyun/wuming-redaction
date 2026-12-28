# 悟鸣文档脱敏专家 v0.3.75 测试与验收报告（反馈 #99 & #100）

- **版本**：`v0.3.75`
- **日期**：2026-12-28
- **对应反馈**：
  - **#99**：老版 `.doc/.xls/.ppt` 提醒弹窗正文与底部按钮顺序对齐、按钮主次与复选框归属优化（方案 B）
  - **#100**：日期改为正交「年 / 月 / 日」三勾选、联动公文文号年份（修复仿真文号硬编码 `2026`）、三模式一致、下拉「当前效果」随模式同步预览（新方案 A）

## 1. TDD 先红后绿与全量自动化测试结果

- **TDD 红灯复现**：
  - Rust：`cargo test --test feedback_99_100` → **0 passed, 5 failed**（精准复现关闭年份后 `2018年12月27日` 偏移跨年、`银监发〔2004〕51号` 硬编码成 `示政发〔2026〕101号`、8 组合、带前后缀/夹心占位符还原及旧配置迁移缺失）。
  - E2E：`node e2e/verify-feedback-99-100.mjs` → **FAILED**（复现老版文件弹窗第 2 条为「直接继续」而非「转成副本并导入」）。
- **TDD 绿灯全量验证**：
  - 前端类型检查与生产构建：`pnpm typecheck && pnpm build` → **0 errors，构建成功**。
  - Rust 全量测试：`cargo test --manifest-path src-tauri/Cargo.toml` → **28 个测试集，373 passed / 0 failed / 1 ignored**。
  - Playwright E2E 回归（5 套）：
    - `e2e/verify-feedback-99-100.mjs` → **PASS**
    - `e2e/verify-legacy-import-confirm.mjs` → **PASS**
    - `e2e/verify-date-and-scroll.mjs` → **PASS**
    - `e2e/verify-rule-switches.mjs` → **PASS**
    - `e2e/verify-keep-suffix-dual-mode.mjs` → **PASS**

## 2. 实机与线上验收截图

### 2.1 #99 老版 `.doc` 弹窗（有 Office / WPS 转换引擎）
- 正文按「1. 用 WPS / Word 打开 → 2. 转成副本并导入 → 3. 直接继续脱敏」排列，「暂不导入」独立靠左，右侧按钮与正文 ①②③ 一一对应，主按钮高亮「转成副本并导入」，两个复选框归属清晰。

![老版弹窗-有转换引擎](screenshots/verify-99-with-office.png)

### 2.2 #99 老版 `.doc` 弹窗（无转换引擎，如 WPS 个人版）
- 灰色提示移出编号列表，隐藏无效禁用按钮，「直接继续脱敏」自动回归主按钮。

![老版弹窗-无转换引擎](screenshots/verify-99-no-office.png)

### 2.3 #100 仿真替换模式：取消「年」，勾选「月 / 日」
- 下拉「当前效果（仿真替换）」与右侧正文同步保留 `2025年度`、`2021年`、`2018年`、`2015年`、`2020年` 与文号 `〔2004〕`，「宽限期3个月」「第5日」零误报。

![仿真替换-保留年份](screenshots/verify-100-synthetic-keep-year.png)

### 2.4 #100 占位符模式：保年月仅脱日（`年✗ 月✗ 日✓`）
- `2025年度`、`2021年9月` 原样保留，完整日期仅脱具体日（`2018年12月〔日01〕日`、`2018-12-〔日02〕`），文号保留年份（`〔文01〕〔2004〕号`），全部支持模糊容错与无损还原。

![占位符-保年月仅脱日](screenshots/verify-100-placeholder-keep-ym.png)

### 2.5 #100 不可逆掩码模式（`年✗ 月✓ 日✓`）
- 严格跟随「年 / 月 / 日」分别遮蔽，`2018年**月**日`、`2018-**-**`、文号 `银****〔2004〕**号`，下拉预览同步一致。

![不可逆掩码](screenshots/verify-100-mask.png)

### 2.6 官网线上部署验收（`https://redaction.wumingai.xyz/`）
- 官网版本号已更新至 `v0.3.75`，全端下载链接指向阿里云 OSS 公开地址并校验 HTTP 200。

![官网线上验收](screenshots/verify-website-live.png)
