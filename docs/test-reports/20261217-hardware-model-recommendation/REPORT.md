# 硬件配置自动检测与离线模型动态推荐测试报告

- **日期**：2026-12-17
- **分支**：`feat/hardware-model-recommendation`
- **关联变更**：
  - 零新增依赖扩展 Rust 跨平台硬件探测（`src-tauri/src/redactor/hardware.rs`、`src-tauri/src/domain.rs`）：新增物理总内存、当前可用内存、CPU 逻辑核数与模型目录剩余磁盘空间探测（macOS `sysctl`/`vm_stat`/`df -k`，Windows `kernel32` `GlobalMemoryStatusEx`/`GetDiskFreeSpaceExW`，Linux `/proc/meminfo`/`df -k`）；静态信息缓存，可用内存与磁盘空间每次打开设置或刷新目录时实时刷新；修正 Windows DirectML 提示文案，避免误导为“已检测到独显”。
  - 实现四级模型适配评估（`evaluate_model_fit` 与前端同构 `src/modelFit.ts`）：`recommended`（推荐本机）、`compatible`（可用 · 略慢）、`not_recommended`（暂不推荐）、`insufficient_disk`（空间不足，按 `1.5×` 下载体积预留缓冲）；默认预留 1.5 GB 系统与办公软件可用内存。
  - 更新「偏好设置 → 离线模型」UI（`src/components/Modals.tsx`、`src/styles/app.css`、`src/App.tsx`）：新增单行本机配置摘要、按适配度动态排序（内置基线固定置顶）、动态适配徽标与原因说明、多模型叠加内存温和提醒；「空间不足」禁用下载，「暂不推荐」点击下载弹出「仍要下载」二次确认（不硬拦）。

## 自动化测试结果

| 检查项 | 命令 | 结果 |
| :--- | :--- | :--- |
| 前端类型检查与构建 | `pnpm build` (`tsc && vite build`) | 通过（394 ms） |
| Rust 全量单元测试与集成测试 | `cargo test --manifest-path src-tauri/Cargo.toml` | 通过（**180 passed, 0 failed**，含 `hardware_acceleration` 8 项新增/更新用例及本机真实探测） |
| 离线模型动态推荐 E2E | `node e2e/verify-model-fit.mjs` | 通过（**4/4 场景**，0 `pageerror`） |

## E2E 场景与截图验证

### 1. 16 GB 主流电脑（8 核，可用内存 8.0 GB，磁盘 50 GB）
- 顶部展示单行设备配置摘要。
- 中文 RoBERTa-CLUENER NER 与多语言 BERT-NER 均标记绿色 `推荐本机`，无额外告警提示。

![16 GB 主流电脑推荐状态](./01-mainstream-16gb-recommended.png)

### 2. 8 GB 办公本（4 核，可用内存 3.0 GB，磁盘 20 GB）+ 二次确认
- `RoBERTa-CLUENER NER`（260 MB 内存）标记 `可用 · 略慢`；`多语言 BERT-NER`（420 MB 内存）标记琥珀色 `暂不推荐` 并说明原因。
- 点击「暂不推荐」模型的「下载」按钮后，在卡片内展开温和的「仍要下载 / 取消」二次确认，不直接开始下载，也不硬性禁用。

![8 GB 办公本分级与二次确认](./02-office-8gb-confirm-download.png)

### 3. 磁盘空间不足（16 GB 内存，剩余磁盘 120 MB）
- 按 `1.5×` 下载体积计算（CLUENER 需约 148 MB、mBERT 需约 260 MB），两款未安装模型均标记红色 `空间不足`，下载按钮禁用并显示明确提示。

![磁盘空间不足禁用下载](./03-insufficient-disk-blocked.png)

### 4. 多选融合开启多个神经网络模型
- 同时启用 2 个神经网络模型（预计占用 680 MB）时，「运行策略与内存预算」下方展示琥珀色温和提醒，建议普通办公电脑只保留 1 个主力模型。

![多选融合内存叠加提醒](./04-multi-model-memory-warning.png)

## 已知边界
- Windows 侧 `GlobalMemoryStatusEx` / `GetDiskFreeSpaceExW` 使用标准 `kernel32` ABI 零依赖声明，尚未在真实 Windows 机器上实机运行（待下次多端打包 `cargo-xwin` 构建时顺带验证）。
