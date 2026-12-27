# v0.3.74 研发测试与发版报告（用户反馈 #96 / #97 / #98）

- **版本号**：`v0.3.74`
- **日期**：2026-12-27
- **涵盖反馈**：`#96`（96a 老版文件一键批量转副本 + 96b 老版文件导入提速与引擎链路重构）、`#97`（仿真替换日期去 `-2`）、`#98`（未写“元”金额白盒缩放 + 裸数字划词修复 + 只读保护）

---

## 一、TDD 先红后绿证据

### 1. 反馈 #97：仿真日期替换彻底去 `-2`（Rust + TS 1:1 同步）
- **新增用例**：`src-tauri/tests/synthetic_dates.rs` + `e2e/fixtures-synthetic-date-cases.json`
- **Red（修复前失败记录）**：
  - `feedback_97_audit_report_consecutive_years_never_emit_dash_two_and_preserve_interval` 复现用户原图：`2026年-2州本级城镇职工基本医疗保险参保 72853 人，上年（2025年-2）结转 ...`
  - `consecutive_months_and_dense_calendar_dates_never_emit_dash_two` 失败：`2025年1月 -> 2025年2月-2`
  - `spaced_year_range_chinese_numeral_compact_and_month_day_preserve_format` 失败：`2025 年 -> 2026年09月01日`
  - `shared_fixture_cases_never_collide_or_emit_dash_suffix` 失败：`2024年 -> 2025年-2`
- **Green（修复后全绿）**：
  - 在 `src-tauri/src/redactor/synthetic.rs` 与 `src/utils/synthetic.ts` 同步实现批次安全年份偏移 `ΔY`（满足 `(S + ΔY) ∩ S = ∅`），覆盖 `YYYY年`、`YYYY 年`、`YYYY-YYYY年`、`二〇二五年`、`YYYY年M月`、`YYYY-MM`、`YYYY年M月D日`、`YYYY-MM-DD`、`YYYYMMDD`、`M月D日` 及内嵌年份复合日期，冲突消解仅在合法日历内自然递进，彻底禁止落入 `-2` 后缀循环。
  - `cargo test --test synthetic_dates`：**4 passed, 0 failed**；TS 同步校验：**PASS**；`rules_dates` **9 passed**；`ai_collab_enhancement` **9 passed**。

### 2. 反馈 #98：未写“元”金额白盒预览、左右联动与裸数字划词修复
- **新增用例**：`src-tauri/tests/suspects.rs` (`feedback_98_bare_amount_suspect_scales_proportionally_and_restores_losslessly`) + Vite SSR 单元检查 (`detectSelectionSessionHint`)
- **Red（修复前失败记录）**：
  - `detectSelectionSessionHint("39062.65")` 返回 `null`（期望 `"amount"`）
  - `detectSelectionSessionHint("12800.50")` 返回 `null`（期望 `"amount"`）
  - `detectSelectionSessionHint("39,062.65")` 返回 `null`（期望 `"amount"`）
  - `detectSelectionSessionHint("39062")` 返回 `null`（期望 `"amount"`）
- **Green（修复后全绿）**：
  - `src/utils/dictCategories.ts` 新增 `isBareNumberAmountCandidate`，正确识别小数/千分位/裸数字金额，排除 4 位年份、8 位紧凑日期及 11 位以上长号码。
  - `src/components/RedactView.tsx` 与 `src/App.tsx`：绝不开放左侧原格式 `.docx` 编辑与改写原稿；更新待确认悬浮提示为「点一下即可按金额脱敏」；待确认卡片展示白盒缩放预览（`39062.65 ×0.43 → 16796.94`）和主按钮「按金额脱敏」；点击左侧只读黄线词联动打开右侧确认卡片；左侧只读区误打字时弹出温和轻提示及一键「用 Word / WPS 打开」。
  - `cargo test --test suspects`：**8 passed, 0 failed**；`e2e/verify-suspects.mjs` **ALL PASSED**；`e2e/verify-feedback-39.mjs` **ALL PASSED (0 errors)**。

### 3. 反馈 #96a & #96b：老格式导入提速、负缓存熔断、保扩展名与 3 选 1 批量转副本
- **新增用例**：`src-tauri/tests/legacy_office.rs` 新增 4 条测试：
  - `feedback_96b_com_temp_input_preserves_original_wps_et_dps_extensions`
  - `feedback_96b_engine_circuit_breaker_trips_and_resets_cleanly`
  - `feedback_96b_fast_load_is_instant_and_never_modifies_source`
  - `feedback_96a_batch_convert_copies_preserves_originals_and_supports_cancellation`
- **Red（修复前失败记录）**：缺失 `com_temp_input_filename`、负缓存熔断 API、`load_document_fast`、`build_windows_batch_com_script` 及 `batch_convert_legacy_copies`，编译失败（4 个未解析符号）。
- **Green（修复后全绿）**：
  - `src-tauri/src/formats/legacy.rs`、`src-tauri/src/formats/mod.rs`、`src-tauri/src/commands.rs`、`src-tauri/src/lib.rs`：
    - 导入阶段走 `load_document_fast` / `convert_legacy_fast`（纯 Rust 快检与读取，零 PowerShell/COM 冷启动阻塞）；
    - 新增会话级负缓存熔断器 `FAILED_ENGINES`（失败一次同会话跳过，`clear_used_converters` 重置）；
    - 保留 `.et` / `.wps` / `.dps` 原始扩展名传给 COM（修复 `input.xls` 改名缺陷）；
    - 新增单实例批量 COM 转换脚本与 `batch_convert_legacy_copies`（实时进度事件、随时取消、绝不改动原文件、可选保存新格式副本到「已转新格式」子文件夹）及 `<5ms` 轻量转换能力探测 `cmd_probe_legacy_converters`。
  - `src/components/LegacyImportSheet.tsx`、`src/App.tsx`、`src/api.ts`、`src/types.ts`：弹窗升级为通俗精简的 3 选 1，无可用转换接口（如 WPS 个人版）时诚实置灰提示。
  - `cargo test --test legacy_office`：**26 passed, 0 failed**；`e2e/verify-feedback-93-94-95.mjs` **PASS**；`e2e/verify-legacy-import-confirm.mjs` **PASS**。

---

## 二、全量自动化验证结果

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| Rust 全量单元与集成测试 | `cargo test --manifest-path src-tauri/Cargo.toml` | **全绿通过**（129 unit tests + 全部 integration tests，0 failed） |
| 前端类型检查与生产构建 | `npm run typecheck && npm run build` | **通过（0 errors）** |
| 老版弹窗与精简文案回归 | `node e2e/verify-feedback-93-94-95.mjs` | **PASS**（light/dark 全场景通过） |
| 老版导入确认流回归 | `node e2e/verify-legacy-import-confirm.mjs` | **PASS** |
| 待确认提示交互回归 | `node e2e/verify-suspects.mjs` | **ALL SUSPECT CHECKS PASSED** |
| 划词浮层精简分类回归 | `node e2e/verify-feedback-39.mjs` | **ALL PASSED (0 errors)** |
| 日期规则与双栏同步滚动 | `node e2e/verify-date-and-scroll.mjs` | **PASS (no console errors)** |

---

## 三、ego-browser 实机验收与截图

1. **#96a 老版文件 3 选 1 导入弹窗**（含「帮我转成新格式副本并导入」、可选保留副本到「已转新格式」与「批量转副本并导入 (2)」按钮，以及无可用接口时诚实置灰提示）：
   ![01-legacy-dialog-3-options](./01-legacy-dialog-3-options.png)
2. **#96a/b 批量转新格式副本实时进度与取消态**（转换完成后自动导入 `.xlsx` 副本到队列，原文件零改动）：
   ![02-legacy-batch-progress-or-fallback](./02-legacy-batch-progress-or-fallback.png)
3. **#97 仿真替换日期去 `-2` 实机验收**（审计报告 `2024年`/`2025年`/`2026年` 统一平移为 `2029年`/`2030年`/`2031年`，含空格年份、跨年区间、中文年份、紧凑日期与月日全部保格式无 `-2`）：
   ![03-date-synthetic-no-suffix](./03-date-synthetic-no-suffix.png)
4. **#98 待确认金额白盒缩放与左右联动**（点击左侧黄线 `39062.65` 联动弹出右侧确认卡片，白盒展示 `39062.65 ×0.43 → 16796.94` 及主按钮「按金额脱敏」）：
   ![04-amount-suspect-whitebox](./04-amount-suspect-whitebox.png)
5. **#98 划选裸数字按金额脱敏**（划选 `12800.50` 高亮「仅本次」并提示 `按金额脱敏 · ×0.43 → 5504.22`，点击后正确缩放而非变为 `示例专词01`）：
   ![05-bare-number-selection-amount](./05-bare-number-selection-amount.png)
6. **线上官网 v0.3.74 实机验收**（`https://redaction.wumingai.xyz/` 及 `/releases/` 展示 `v0.3.74` 更新说明与三端 OSS 下载链接）：
   ![06-website-v0.3.74-live](./06-website-v0.3.74-live.png)

---

## 四、v0.3.74 多端产物与发布清单

| 平台 | 文件名 | 大小 | SHA-256 | 阿里云 OSS 公开下载链接 |
| --- | --- | --- | --- | --- |
| macOS Apple Silicon | `wuming-redaction_0.3.74_macos-arm64.dmg` | 20.29 MB | `4c8cf5c44684741fa8cf56005500de2c2337600de4b73af4d4a320652341648b` | https://mingmingruyue-hz.oss-cn-hangzhou.aliyuncs.com/2025/wuming-redaction_0.3.74_macos-arm64.dmg |
| macOS Intel | `wuming-redaction_0.3.74_macos-x64.dmg` | -- | -- | 暂未提供（`ort-sys` 上游暂无 Intel 预编译库，官网已自动保留说明） |
| Windows x64 | `wuming-redaction_0.3.74_windows-x64-setup.exe` | 21.13 MB | `9efb697a5f342b0c28f9f7b9407134f0b5be45c21d2ad6423ae454ff4fdf9bed` | https://mingmingruyue-hz.oss-cn-hangzhou.aliyuncs.com/2025/wuming-redaction_0.3.74_windows-x64-setup.exe |
| Windows ARM64 | `wuming-redaction_0.3.74_windows-arm64-setup.exe` | 19.91 MB | `c433aed840a5bd734c4b49e73ae0f36243abef64fba47ea34d526d554701e7ad` | https://mingmingruyue-hz.oss-cn-hangzhou.aliyuncs.com/2025/wuming-redaction_0.3.74_windows-arm64-setup.exe |
