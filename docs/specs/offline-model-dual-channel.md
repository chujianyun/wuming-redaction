# Spec: 离线模型支持一键在线下载与手动导入双通道

> **领域文档**：术语定义见 [GLOSSARY.md](../../GLOSSARY.md)，网络边界决策见 [ADR-0001](../adr/0001-explicit-on-demand-model-download.md)。

## 1. 背景与目标

当前软件的**离线模型**管理仅支持单文件手动复制导入（`cmd_import_offline_model`），且存在以下缺口：
1. 普通外网用户缺少直接获取模型的低门槛方式；
2. 手动导入仅复制单个文件，不支持 `.zip` 离线压缩包解压与安全校验；
3. 本地目录检测仅判断 `~/.wredaction/models/<model_id>` 是否存在，空目录会被误判为已安装；
4. 卸载仅修改前端内存状态，未清理磁盘文件；模型启用与运行策略未持久化；
5. 状态栏「零网络权限 · 纯本机离线」表述与引入应用内模型下载存在语义冲突。

本次改造目标：在**保持文档解析、脱敏与还原全程纯本机离线**的前提下，建立**一键在线下载**与**手动导入**并存的离线模型全生命周期管理闭环。

## 2. 范围与非目标

### 本次范围
- 安全边界更新与「严格纯离线模式」开关（UI + 后端双重拦截）；
- 内置目录模型的**一键在线下载**（国内优先主源 + 备用源回退 + 自定义源/内网源 + 进度/取消/断点续传 + SHA-256 校验）；
- **手动导入**增强（`.zip` 离线包自动解压防穿越 + 单文件导入 + 直接拷入目录扫描识别 + 原子覆盖替换）；
- 标准化本地**模型包**落盘结构、真实磁盘卸载与偏好持久化（`~/.wredaction/settings.json`）；
- 前端偏好设置与状态栏/信任卡片交互升级。

### 非目标（后续独立迭代）
- 接入真实 ONNX Runtime / llama.cpp GGUF 推理引擎（本阶段仍沿用 `ModelDetector` 适配层，为后续推理加载提供标准落盘包）；
- 支持用户新建任意自定义模型槽位（需待推理输入输出与标签协议定型后统一设计）。

---

## 3. 安全与网络边界

1. **文档零出网**：所有文档加载、脱敏、还原、`.wmap` 加解密与 `.toml` 导出路径均不得发起任何网络请求。
2. **显式按需下载**：严禁在应用启动、切换标签页或开启 L3 开关时静默联网；仅当用户显式点击某模型的「下载」按钮时才发起 HTTP 请求。
3. **严格纯离线模式**：
   - 在「偏好设置 → 安全与数据」中提供开关（默认关闭）；
   - 开启后：UI 隐藏/禁用所有「下载」按钮与下载源配置入口；后端 `cmd_download_model` 强制拒绝并返回明确错误；
   - 状态栏文案更新：默认展示 **「文档处理纯本机离线 · 仅模型按需下载」**，开启严格纯离线模式后展示 **「严格纯离线模式 · 零网络请求」**；同步更新信任卡片说明。

---

## 4. 磁盘结构与数据契约

### 4.1 偏好设置文件：`~/.wredaction/settings.json`
仅保存非敏感的软件配置偏好，绝不落盘任何业务文档、原文或映射明细（与「阅后即焚」完全正交）：

```json
{
  "version": 1,
  "strictOfflineMode": false,
  "customModelSourceUrl": null,
  "offlineModelEnabled": true,
  "modelSelectMode": "single",
  "enabledModelIds": ["astrlink"]
}
```

### 4.2 本地模型包目录：`~/.wredaction/models/<model_id>/`
- **有效安装判定**：
  - `astrlink`（内置基线模型）默认视为已安装、不可卸载；
  - 其余目录模型必须同时满足目录存在且包含至少一个非空有效权重文件（`.onnx` / `.gguf` / `.bin`），空目录不再判为已安装。
- **安装元数据 `.installed.json`**：
  ```json
  {
    "modelId": "uie",
    "installOrigin": "downloaded | manual_import | local_scan",
    "verificationStatus": "verified | unverified_custom",
    "sha256": "<hex or null>",
    "primaryFile": "model.onnx",
    "installedAt": "2026-12-04T15:30:00Z",
    "sourceUrl": "https://..."
  }
  ```
- **目录扫描兼容**：若用户通过 U 盘直接将权重文件拷入 `~/.wredaction/models/<model_id>/` 而无 `.installed.json`，刷新/启动扫描识别到有效权重后自动识别为已安装（`installOrigin: "local_scan"`，`verificationStatus: "unverified_custom"`，若匹配官方哈希则升级为 `"verified"`）。
- **临时文件**：下载中写入 `~/.wredaction/models/.downloads/<model_id>.part`；解压校验在 `~/.wredaction/models/.staging/<model_id>-<uuid>/` 完成，校验通过后再原子切换至目标目录。

### 4.3 模型下载源与自定义内网源协议
- 每个内置目录模型声明：`artifactFilename`、`expectedBytes`、`expectedSha256`、`sources: Vec<ModelDownloadSource>`（按国内优先顺序排列的主源/备用源）以及 `downloadAvailable: bool`。
- **真实直链原则**：仅对核验可达的公开权重地址置 `downloadAvailable: true`；暂未有稳定公开单文件直链的模型诚实置 `downloadAvailable: false`（提示通过手动导入或配置自定义源获取），绝不写入 404 假链接。
- **自定义源解析**（用户填写基础目录 URL `<base>`）：
  1. 优先尝试请求 `<base>/manifest.json`（若存在且包含对应 `model_id` 条目，则使用其中指定的 URL 与 SHA-256）；
  2. 若无 `manifest.json`，自动按 `<base>/<model_id>/<artifactFilename>` 拼接下载地址；
  3. HTTP 客户端默认遵循系统代理环境变量（`HTTP_PROXY` / `HTTPS_PROXY`）。

---

## 5. 核心功能需求

### 5.1 一键在线下载
- 并发上限：最多同时进行 **2** 个模型下载任务。
- 进度事件：后端通过 Tauri Event（`model-download-progress`）推送 `modelId`、`downloadedBytes`、`totalBytes`、`speedBytesPerSec`、`stage`（`downloading | verifying | extracting | done | error | cancelled`）、`error`。
- 断点续传：若存在未完成的 `.part` 文件，发送 `Range: bytes=<len>-` 请求；服务端返回 `206` 则追加写入，返回 `200` 则自动从头覆写。
- 取消与重试：支持随时取消当前下载；某源失败时自动按序回退至下一备用源，全部失败后展示明确原因并支持一键重试。
- 强校验：下载完成后必须校验文件非空、预期大小（若已知）及 SHA-256；校验失败立即拦截并报错，不污染目标目录。

### 5.2 手动导入与原子替换
- 支持选择 `.zip` 离线包或单文件（`.onnx` / `.gguf` / `.bin`）。
- 安全校验：
  - `.zip` 解压必须严格防 Zip Slip（拒绝 `..` 或绝对路径条目），解压后必须包含至少一个非空有效权重文件；
  - 单文件必须非空并通过基础格式校验（如 `.gguf` 检查 `GGUF` 魔数，`.zip` 检查 `PK` 魔数）。
- 分级校验：计算导入包/文件 SHA-256；若与清单官方哈希一致则标记 `verified`，否则放行并标记 `unverified_custom`（卡片提示「自定义导入·未验证」）。
- 原子覆盖替换：已安装模型支持「重新导入（替换）」；新包先在 `.staging/` 解压校验，通过后再原子替换旧目录，失败时旧模型完好保留。

### 5.3 真实卸载与默认启用行为
- **卸载**：取消该模型进行中的下载（如有），递归删除 `~/.wredaction/models/<model_id>/` 与对应 `.part` 文件；禁止卸载 `astrlink`；前端卸载前二次确认。
- **安装后不自动切换**：下载或手动导入完成后，模型默认保持「已安装、未启用」，通过 Toast 提示用户按需勾选，避免静默改变单选模型或内存预算。

---

## 6. UI / UX 交互规范

1. **状态栏与信任卡片**：
   - 默认：「文档处理纯本机离线 · 仅模型按需下载」；
   - 严格纯离线开启：「严格纯离线模式 · 零网络请求」。
2. **偏好设置 → 安全与数据**：
   - 新增「严格纯离线模式」开关与清晰说明。
3. **偏好设置 → 离线模型**：
   - 顶部工具栏：提供「刷新目录」按钮与可折叠的「下载源设置」（自定义基础目录 URL 输入框 + 保存/重置）。
   - 未安装卡片：右侧并列主按钮 **「下载」** + 次按钮 **「手动导入」**；严格纯离线模式下隐藏/禁用「下载」；无公开直链且未配自定义源时置灰「下载」并显示原因提示。
   - 下载中卡片：展示实时进度条（百分比、已下载/总大小、速率）与 **「取消」** 按钮；失败时展示错误摘要与 **「重试」** 按钮。
   - 已安装卡片：展示安装来源与校验徽标（「已验证」/「自定义导入·未验证」），提供 **「重新导入」** 与 **「卸载」**（`astrlink` 除外）。

---

## 7. 测试与验收标准

- **Rust 单元测试**：目录扫描（含空目录不误判）、`.installed.json` 读写、`settings.json` 持久化、`.zip` 解压与 Zip Slip 防护、单文件格式校验、原子覆盖回滚、真实卸载与 `astrlink` 保护、自定义源 URL/manifest 解析。
- **Rust 本地 HTTP Mock 集成测试**：一键下载成功、HTTP `206` 断点续传、服务端不支持 `Range` 降级全量下载、主源失败自动切备用源、下载中取消、SHA-256 不匹配拦截、严格纯离线模式后端拒绝下载。
- **前端与 E2E 测试**：双通道按钮展示、严格纯离线模式切换对状态栏和下载按钮的联动、进度态与校验徽标渲染、浏览器回退模式不回归。
