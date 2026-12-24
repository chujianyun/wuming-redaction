# 反馈 #72 / #73 / #74 / #75 测试报告（升级词库持久化自愈 + 金额缩放白盒直白说明，v0.3.61）

- **关联反馈**：管理中台 `#72`、`#73`、`#74`、`#75`（`wuming-redaction v0.3.59` → `v0.3.61`）
- **采用方案**：
  - **`#73`（每次升级，前面的词库就不在了）— 方案 B（全链路止血 + OS 标准目录自动双写镜像 + 升级前自动快照自愈 + 真实落盘状态与恢复入口）**
    - Windows NTFS 原子写冲突重试：`atomic_write_bytes_with_retry` 对 `PermissionDenied` / `WouldBlock` / Windows `os error 5 (ERROR_ACCESS_DENIED)` & `os error 32 (ERROR_SHARING_VIOLATION)` 执行 6 次指数退避重试（15ms → 480ms），且移除 `dictionary.json` 同步静默吞错 `let _ =`。
    - 损坏隔离 + 禁默重置：`profiles/default.json`、`dictionary.json`、`settings.json` 出现截断/损坏时自动转存为 `.corrupt.<ts>.bak` 并标记保护态，绝不静默退回 `DEFAULT_DICT_RAW` 后在下一次编辑时覆写磁盘。
    - 路径安全兜底 + 双写镜像：`resolve_app_data_dir_with` 杜绝退化为相对路径 `.`；保持 `~/.wredaction/` 为主库 100% 向下兼容，同时自动双写镜像到系统标准应用目录（Windows `%APPDATA%\com.wuming.redaction\dict-mirror\`，macOS `~/Library/Application Support/com.wuming.redaction/dict-mirror/`）。
    - 版本变更与更新前自动快照自愈：启动通过 `cmd_bootstrap_profiles` 检测 `.app_version` 变更或执行 `cmd_install_ready_update` 安装更新前自动生成 `pre-upgrade-v<old>` 快照；`backups/` 目录滚动保留最近 10 份快照；主库丢失或损坏时按「主库 → 旧版 `dictionary.json` → 镜像目录 → 历史快照」自动无损自愈。
    - 前端水合写门禁与真实落盘状态：`!dictHydratedRef` 未完成加载前禁止任何默认词库回写；更新安装、窗口关闭与 `beforeunload` 前主动 `flush` 待写队列；`DictView` 移除乐观假「已保存」，仅落盘成功后显示「已保存至本机」，失败时展示红色错误横幅（含「重试保存」与「导出备份」）；`更多 ▾` 新增「恢复历史备份」弹窗与「打开词库存储目录」。
  - **`#72 / #74 / #75`（金额缩放提示过长、算例难懂及除法还原误解）— 方案 2（白盒闭环直白版）**
    - `#72` 工具栏悬停提示精简为：`将原文中的金额按设定比例统一放大或缩小（还原时自动换回原值，点右侧倍率可修改）`。
    - `#74 / #75` 倍率浮层 Tab 精简为「自动倍率 / 自定义倍率」；底部实时闭环示例改为 `本文示例：4850.5 ×1.87 → 9070.4 → 还原回 4850.5`，并配通俗副注 `文中金额同乘该倍率，大小比例不变；还原时按记录直接换回原数（非做除法，无小数误差）。`（忠实反映 `restore.rs` 精确查表还原机制，纠正“除以同一系数”会产生四舍五入误差的误解）。
    - 设置页金额缩放卡片、预览标记悬停提示与切换 Toast 同步去术语化。

---

## 一、前后对比

| 反馈 | 修复前（v0.3.59 / v0.3.60） | 修复后（v0.3.61） |
|---|---|---|
| `#73` 升级后词库丢失 | 单次 `fs::rename` 无 Windows 文件锁重试；`dictionary.json` 同步 `let _ =` 吞错；损坏文件静默返回 `exists=false` 被默认词库覆写；无 `%APPDATA%` 镜像与升级前快照；`DictView` 编辑即显示乐观绿色「已保存」掩盖写盘失败；更新安装前未 flush 队列 | 6 次指数退避重试 + 错误透传；损坏自动转存 `.corrupt.<ts>.bak` 并按「主库 → 旧库 → 镜像 → 快照」自愈；自动双写 `%APPDATA%\com.wuming.redaction\dict-mirror\` 与最近 10 份滚动快照（含 `pre-upgrade-v<old>`）；水合写门禁 + 关窗/更新前 flush；真实落盘态（失败红条 + 重试）+ `更多 ▾` 历史备份恢复弹窗 |
| `#72` 金额缩放 Tooltip | `所有金额数字乘以同会话安全系数，保留毛利率与同比增速供 AI 验算，还原时精确回填原值；点击右侧倍率胶囊可自定义倍率`（偏长、技术术语重） | `将原文中的金额按设定比例统一放大或缩小（还原时自动换回原值，点右侧倍率可修改）`（直白精准） |
| `#74 / #75` 倍率浮层算例 | `本文算例：4850.5 → 9070.4（比例 100% 守恒 · 精确查表无损还原）`（用户难以理解，并误以为还原是靠除以系数） | `本文示例：4850.5 ×1.87 → 9070.4 → 还原回 4850.5` + `文中金额同乘该倍率，大小比例不变；还原时按记录直接换回原数（非做除法，无小数误差）。`（切换 `×0.43` 时实时联动 `4850.5 ×0.43 → 2085.7 → 还原回 4850.5`） |
| 同源设置页与 Toast | `金额安全系数缩放` / `保留毛利率与同比增速，还原时无损回填` / `自动安全系数` | `金额缩放` / `将原文中的金额按设定比例统一放大或缩小，大小比例不变，还原时直接换回原数（非做除法）` / `自动倍率` |

---

## 二、TDD 红绿阶段与全量测试结果

### 2.1 修复前失败测试记录（TDD Red Phase）
1. **Rust 后端（`src-tauri/tests/dictionary_persistence.rs`）**：先新增 8 个 `#73` 持久化/自愈/备份/重试/路径兜底集成测试并修正旧损坏文件静默覆写断言，首次运行 `cargo test --manifest-path src-tauri/Cargo.toml --test dictionary_persistence` 按预期编译失败（`E0432` 未定义 `bootstrap_profiles_in_dirs` / `list_dict_backups_in_dirs` / `restore_dict_backup_in_dirs` / `atomic_write_bytes_with_retry` / `resolve_app_data_dir_with` / `load_settings_resilient`）。
2. **Playwright E2E（`e2e/verify-feedback-72-to-75.mjs`）**：先按目标契约编写端到端断言并运行，首次运行按预期在 `#72` 断言失败：`AssertionError: #72 tooltip must clearly say 放大或缩小`。

### 2.2 修复后全量自动化验证（Green Phase，v0.3.61）
- `cargo test --manifest-path src-tauri/Cargo.toml`：**302 passed, 0 failed, 0 ignored**（22 个测试套件全绿）
  - `wuming_redaction_lib` 单元测试：118 passed
  - `tests/dictionary_persistence.rs` 集成测试：**13 passed**（涵盖损坏文件 `.corrupt.<ts>.bak` 隔离且不覆写、主库缺失从镜像目录自愈、主库损坏从历史快照自愈、版本变更自动生成 `pre-upgrade-v<old>` 快照、10 份滚动淘汰、Windows 瞬时锁冲突重试、非相对路径 `.` 兜底、`settings.json` 损坏隔离保护、自定义词库包镜像自愈与恢复前自动留安全快照）
  - 其余 19 个集成测试套件（`core_engine` 22、`format_adapters` 19、`model_downloader` 13、`systematic_bugfixes` 12、`legacy_office` 10、`model_sources` 10、`onnx_engine` 10、`ai_collab_enhancement` 9、`rules_dates` 9、`rules_doc_no_and_amount` 9、`updater` 9、`hardware_acceleration` 8、`model_storage` 6、`suspects` 6、`model_import` 5、`rule_switches` 5、`security_hardening` 5、`opened_files` 4 等）全部通过
- `npm run typecheck`（`tsc --noEmit`）：**PASS**
- `npm run build`（`tsc && vite build`）：**PASS**
- `node e2e/verify-feedback-72-to-75.mjs`（Chrome `1283×809@2x`）：**PASS**（输出 8 张验收截图）
- 回归 `node e2e/verify-feedback-68-69-70.mjs`：**PASS**（单行工具栏严格 `40px` / `diffPx: 0`、金额缩放自定义倍率、地域层级一致性、白名单文案无退化）
- 回归 `node e2e/verify-feedback-71.mjs`：**PASS**（党政委员会结构保真、30 个自治州全简称统一与 100% 无损还原无退化）

---

## 三、截图验收（Chrome `1283×809@2x`）

1. **反馈 #72：工具栏「金额缩放」直白悬停提示与严格 40px 单行对齐**
   ![金额缩放工具栏与直白提示](01-fb72-amount-scale-toolbar.png)
2. **反馈 #74 / #75：倍率浮层（×1.87）白盒闭环示例与“非做除法”说明**
   ![倍率浮层 1.87 白盒闭环算例](02-fb74-75-popover-1.87-whitebox.png)
3. **反馈 #74 / #75：切换常用倍率 ×0.43 实时联动闭环（`4850.5 ×0.43 → 2085.7 → 还原回 4850.5`）**
   ![倍率浮层 0.43 实时联动](03-fb74-75-popover-0.43-live.png)
4. **设置页金额缩放同源直白文案**
   ![设置页金额缩放文案](04-fb72-75-settings-copy.png)
5. **反馈 #73：词库页真实落盘状态（写入磁盘成功后才显示「已保存至本机」）**
   ![词库页真实保存态](05-fb73-dict-real-saved.png)
6. **反馈 #73：模拟 Windows 文件占用 (`os error 32`) 写入失败时不假报「已保存」，展示红色错误横幅与「重试保存 / 导出备份」**
   ![词库写入失败不假报已保存](06-fb73-dict-save-error-no-lie.png)
7. **反馈 #73：词库页「更多 ▾」菜单新增「恢复历史备份」与「打开词库存储目录」**
   ![词库更多菜单历史备份入口](07-fb73-dict-more-backup-menu.png)
8. **反馈 #73：「词库本机历史备份（最近 10 份）」弹窗，显示快照时间、类型、版本号（`v0.3.61`）及一键恢复入口**
   ![词库本机历史备份弹窗](08-fb73-dict-backups-modal.png)
