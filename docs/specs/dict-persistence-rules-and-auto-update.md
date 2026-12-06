# Spec: 词库持久化、文号与多格式金额规则增强、签名自动更新

> **领域文档**：术语定义见 [GLOSSARY.md](../../GLOSSARY.md)，相关决策见 [ADR-0001](../adr/0001-explicit-on-demand-model-download.md)、[ADR-0004](../adr/0004-signed-auto-update-within-offline-boundary.md)。

## 1. 背景与目标

首批实机用户反馈了三类高频使用痛点，同时提出版本迭代自动升级需求：
1. **词库与白名单无法跨重启保留**：用户在「词库与白名单」中添加的单位名称、人员与白名单仅驻留前端内存，关闭客户端后即恢复默认示例；界面也缺少 `.toml` 配置导入与重置入口。
2. **公文文号漏脱**：当前文号正则仅覆盖 `[\u4e00-\u9fa5]{2,8}发〔\d{4}〕\d+号`，导致非“发”字机关代字（如 `国办函`、`财建`、`浙政办`、`XX字`、`XX批`）或使用 `[] / 【】 / () / （）` 括号、带“第”字的真实公文号均无法识别。
3. **金额格式覆盖单一**：当前金额正则仅识别「数字 + 元/万元/亿元」，无法识别 `¥50000`、`USD 50,000`、`50000美元` 以及中文大写金额（如 `人民币伍万元整`、`壹拾贰万叁仟元`）。
4. **缺少自动检测与更新机制**：用户每次升级需手动前往官网重新下载覆盖安装。

本次迭代目标：
1. 实现 **本机词库配置** 自动原子落盘、重启自动恢复、`.toml` 处室配置导入与一键恢复默认示例；
2. 全面升级 **公文发文字号** 与 **多格式金额** L2 正则规则（Rust 引擎与前端回退引擎保持一致，严格防误杀并保持可无损还原）；
3. 接入基于 Tauri v2 `tauri-plugin-updater` + Ed25519 强制验签的 **非打断式自动更新**，严格服从 **严格纯离线模式** 总闸门，并升级 `scripts/deploy-site.sh` 自动产出签名更新包与 `latest.json`。

---

## 2. 范围与非目标

### 本次范围
- **词库与白名单持久化**：后端 `dictionary.json` 原子读写命令 + `.toml` 导入解析命令 + 前端自动加载/防抖落盘 + 浏览器预览态 `localStorage` 回退 + UI「导入配置」「恢复默认示例」按钮。
- **文号与多格式金额规则增强**：Rust `src-tauri/src/redactor/rules.rs` 与前端回退 `src/api.ts` 同步升级，覆盖全格式中文公文发文字号、三类金额（货币前缀、多币种后缀、中文大写金额），妥善处理「保留金额单位」开关与复合重叠（如 `¥50000元`、`人民币50万元`）。
- **Tauri 签名自动更新后端**：集成 `tauri-plugin-updater` 与 `tauri-plugin-process`，扩展 `AppSettings.auto_check_updates`（默认 `true`），实现严格纯离线双闸门、后台检查下载与进度事件推送。
- **自动更新前端交互**：启动静默检查与后台下载、顶部非打断「新版本 vX.Y.Z 已就绪 · 立即重启更新 / 稍后」提示条、设置页更新管理区块（当前版本、自动检查开关、手动检查按钮、进度展示）。
- **多端发布与签名流水线**：`scripts/deploy-site.sh` 支持 Ed25519 签名（通过环境变量/本机私钥，私钥严禁入库）、构建更新包并生成 `latest.json` 与 `releases.json` 同步部署至阿里云 ECS。

### 非目标
- 不纳入纯英文/数字企业合同编号（如 `HT-2026-001`、`NO.2026001`）到默认文号正则，避免误伤普通产品型号或软件版本号；
- 不实现自动强制静默重启（避免丢失未导出的内存映射与编辑内容）；
- 不改变文档解析/脱敏/还原的纯本机离线边界。

---

## 3. 详细设计

### 3.1 本机词库配置持久化与 TOML 导入
- **存储路径**：`<app_data_dir>/dictionary.json`（与 `settings.json` 同目录，沿用原子临时文件 + `sync_all` + `rename` 写入模式）。
- **数据结构**：
  ```json
  {
    "version": 1,
    "dictRaw": "...",
    "whitelist": ["国务院", "..."]
  }
  ```
- **首次启动与清空语义**：
  - 若 `dictionary.json` 不存在，后端返回 `exists: false`，前端使用内置默认示例词库与默认白名单；
  - 一旦用户进行任意增、删、改、导入或清空操作，立即写入 `dictionary.json`；下次启动即使词库为空也严格以本地文件为准，不再覆盖回默认示例；
  - 提供「恢复默认示例」按钮（带二次确认）可显式重置。
- **TOML 导入**：
  - 复用 `export_department_toml` 产出的 `处室共享词库.toml` 结构，新增 `import_department_toml` 命令解析 `whitelist` 与 `dictionary`（`primary` / `aliases` / `category`）；
  - 导入时采用**去重合并**（保留现有词条并合入新词条），导入后立即触发自动落盘。
- **模型自动词条**：仅由用户显式点击「收入必脱词库」或开启自动收纳进入 `dictRaw` 的词条随 `dictRaw` 持久化；清理自动词条后同步落盘。

### 3.2 公文发文字号规则增强
- **目标正则**（Rust `rules.rs` & 前端 `api.ts` 同步）：
  - 机关代字：`[\u4e00-\u9fa5]{1,10}`（不限于“发”字，覆盖 `国办函`、`财建`、`浙政办`、`沪经信`、`XX字`、`XX批`、`XX通`、`XX纪`、`华东能发` 等）
  - 年份括号：允许可选空格 + 常见成对括号包裹 4 位年份（`〔\d{4}〕`、`\[\d{4}\]`、`【\d{4}】`、`（\d{4}）`、`\(\d{4}\)`、`﹝\d{4}﹞`）
  - 序号：允许可选空格 + 可选 `第` + `\d{1,6}` + `号`
  - 示例覆盖：`华东能发〔2026〕18号`、`国办函[2025]第102号`、`浙政办（2026）3号`、`财建【2024】45号`、`京发改(2026)第9号`。
- **防误杀约束**：
  - 要求括号成对匹配且年份限定 4 位数字（如 `19\d{2}|20\d{2}`），防止误匹配普通括号数字；
  - 保持在 `rules.amount` 开关控制下，并受白名单豁免与 L1 词库优先原则约束。

### 3.3 多格式金额规则增强
在 `rules.amount` 开启时，按以下三类顺序匹配并交由 `resolve_overlaps` 去重防重叠：

1. **货币符号/代码前缀金额**：
   - 匹配前缀：`(?:¥|￥|\$|€|£|(?:RMB|CNY|USD|EUR|HKD|GBP|JPY)\s*)`（货币代码要求左侧非字母，避免单词内部误命中）
   - 数值部分：`(\d+(?:,\d{3})*(?:\.\d+)?)`
   - 可选量级/币种尾缀：`(?:\s*(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)?)`
   - `keep_amount_unit == true`：仅替换数值主体（如 `¥50000` → `¥〔金01〕`、`USD 50,000.00` → `USD 〔金01〕`、`¥50万元` → `¥〔金01〕万元`）；
   - `keep_amount_unit == false`：整段替换为 `〔金01〕`。
2. **多币种后缀金额**：
   - 匹配数值：`(\d+(?:,\d{3})*(?:\.\d+)?)`
   - 必选单位：`\s*(?:(?:万|亿)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万元|亿元)`
   - `keep_amount_unit == true`：仅替换数值主体（如 `50000美元` → `〔金01〕美元`、`4850.5 万元` → `〔金01〕 万元`）；
   - `keep_amount_unit == false`：整段替换为 `〔金01〕`。
3. **中文大写金额**：
   - 大写字符集：`[壹贰叁肆伍陆柒捌玖零拾佰仟万亿]+`
   - 触发锚点（二选一，防误伤普通词语如“统一”“万一”）：
     - 带显式金额单位尾缀：`(?:(?:万|亿)?(?:元|圆)(?:[零壹贰叁肆伍陆柒捌玖角分]*[整正]?)?|(?:万元|亿元)[整正]?)`
     - 或前接 `人民币\s*` 前缀（后跟至少 2 位大写金额字，含至少一个 `壹-玖`）
   - 替换策略：整体替换大写金额部分（如 `人民币伍万元整` → `人民币〔金01〕`、`壹拾贰万叁仟肆佰伍拾陆元柒角捌分` → `〔金01〕`），保证中文语序自然且可 100% 无损还原。
4. **重叠消歧**：
   - 对 `¥50000元`、`RMB 50万元` 等同时带前缀和后缀的写法，优先保留单次完整匹配，避免被前缀和后缀两条规则重复替换或切碎。

### 3.4 Tauri 签名自动更新与严格纯离线双闸门
- **依赖与配置**：
  - 引入 `tauri-plugin-updater`（Rust + `@tauri-apps/plugin-updater` 或纯 Rust 命令封装）与 `tauri-plugin-process`。
  - `src-tauri/tauri.conf.json`：
    - `bundle.createUpdaterArtifacts: true`
    - `plugins.updater.pubkey`: 写入发布用 Ed25519 公钥
    - `plugins.updater.endpoints`: `["http://118.31.4.112:8789/latest.json"]`
    - `plugins.updater.dangerousInsecureTransportProtocol: true`（仅因当前阿里云 ECS 未绑 HTTPS 域名，安全性由强制 Ed25519 签名校验保障）
- **设置项扩展**：
  - `AppSettings` 新增 `auto_check_updates: bool`（`#[serde(default = "default_true")]`，向后兼容旧 `settings.json`）。
- **后端命令与状态机**：
  - 状态枚举：`Idle` | `Checking` | `Downloading { version, downloaded_bytes, total_bytes }` | `ReadyToInstall { version, notes }` | `UpToDate` | `BlockedByOfflineMode` | `Error { message }`
  - `cmd_check_for_update(auto_download: bool)`：
    - 第一步读取持久化 `settings.strict_offline_mode`，若为 `true` 立即返回 `BlockedByOfflineMode`，**绝不创建 HTTP 连接**；
    - 正常模式下请求 `latest.json` 校验版本与签名；若 `auto_download == true` 且存在新版本，后台流式下载并通过事件 `app-update-status` 上报进度，下载验签完成后缓存待安装更新句柄，切为 `ReadyToInstall`。
  - `cmd_install_ready_update()`：将已下载验签完成的更新落盘替换并调用 `app.restart()` 重启应用。
  - `cmd_get_app_version()` / `cmd_get_update_status()`：供前端展示当前版本与状态。
- **前端非打断交互**：
  - 应用启动后延迟 2 秒（避免拖慢首屏）：若 `!strictOfflineMode && autoCheckUpdates`，静默调用 `checkForUpdate(true)`；
  - 状态为 `ReadyToInstall` 时，在主界面顶部展示轻量可关闭横幅：`发现新版本 vX.Y.Z 并已下载就绪 · [立即重启更新] [稍后]`；
  - 设置页新增「软件更新」区块：显示当前版本、`启动时自动检测更新` 开关（严格纯离线模式下置灰并说明已禁用）、手动「检查更新」按钮、实时下载进度条、更新日志摘要与「立即重启更新」按钮。

### 3.5 发布流水线升级（`scripts/deploy-site.sh`）
- 签名密钥约定：私钥保存在发布机本机（如 `~/.wuming-redaction/updater.key`），构建前由脚本自动读取并注入 `TAURI_SIGNING_PRIVATE_KEY`（绝不提交到仓库）。
- 构建产物：
  - macOS Apple Silicon：`*.app.tar.gz` + `*.app.tar.gz.sig`（供自动更新）+ `.dmg`（供官网首次安装）
  - macOS Intel（若构建成功）：同上
  - Windows x64 / ARM64：`*-setup.exe` + `*-setup.exe.sig`（NSIS 安装包同时服务官网与自动更新）
- 自动生成 `website/latest.json`（Tauri v2 标准格式：`version`、`notes`、`pub_date`、`platforms`），与 `website/releases.json` 同步上传至阿里云 ECS `/var/www/wuming-redaction/`，并在脚本末尾新增 `curl -fsS http://118.31.4.112:8789/latest.json` 上线验收。

---

## 4. 拆解计划（Issues）

1. **词库与白名单本机自动持久化、TOML 导入与恢复默认**（无前置依赖）
2. **文号与多格式金额识别规则增强（全格式公文号、货币符号、外币、中文大写金额）**（无前置依赖）
3. **后端接入 Tauri 自动更新器（Ed25519 强制验签 + 严格纯离线双闸门）**（无前置依赖）
4. **前端自动更新交互：启动静默检查、顶部就绪提示条与设置页更新管理**（依赖 Issue 3）
5. **发布流水线升级：deploy-site.sh 自动签名并生成 latest.json 更新清单**（依赖 Issue 3）

---

## 5. 测试与验收标准

- **Rust 单元测试与集成测试**：
  - 词库 `dictionary.json` 原子读写、空词库保留、损坏文件兜底、`.toml` 导出→导入往返一致性；
  - 文号覆盖 10+ 种真实公文格式及负例防误杀；金额覆盖前缀符号、外币后缀、中文大写、复合写法、`keep_amount_unit` 开关及还原零残留；
  - 自动更新严格纯离线拦截、`AppSettings` 向后兼容反序列化。
- **前端构建与 Playwright E2E 测试（含截图报告）**：
  - 词库/白名单新增后刷新/重启仍保留、TOML 导入与重置默认可用；
  - 新文号与三类金额在脱敏预览中正确高亮替换且还原无损；
  - 设置页更新管理、严格纯离线模式拦截态、新版本就绪顶部提示条交互完整。
- **多端打包与官网部署验收**：
  - 按 `AGENTS.md` 升级版本号，打包 macOS ARM64 (+ Intel 若支持) + Windows x64 / ARM64，同步部署官网并校验 `releases.json`、`latest.json` 及全部下载链接返回 `HTTP 200`。
