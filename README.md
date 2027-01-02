<div align="center">
  <img src="website/icon.png" alt="悟鸣文档脱敏专家" width="96" height="96" />
  <h1>悟鸣文档脱敏专家（Wuming Redaction）</h1>
  <p><strong>敏感信息留在本地，文档放心交给 AI。</strong></p>
  <p>纯本机离线文档脱敏与加密无损还原桌面软件，基于 Tauri 2 + Rust + ONNX Runtime 构建。</p>
  <p>
    <a href="https://redaction.wumingai.xyz">
      <img src="https://img.shields.io/badge/官方网站-redaction.wumingai.xyz-2563eb?style=flat-square" alt="官方网站" />
    </a>
    <a href="https://github.com/chujianyun/wuming-redaction/releases/latest">
      <img src="https://img.shields.io/github/v/release/chujianyun/wuming-redaction?style=flat-square&label=Release&color=16a34a" alt="Latest Release" />
    </a>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-475569?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Privacy-100%25%20本地离线-0f766e?style=flat-square" alt="100% Offline" />
  </p>
  <p>
    <a href="https://redaction.wumingai.xyz">官方网站与下载</a> ·
    <a href="https://redaction.wumingai.xyz/docs/">使用文档</a> ·
    <a href="https://redaction.wumingai.xyz/releases/">版本发布记录</a> ·
    <a href="https://github.com/chujianyun/wuming-redaction/releases">GitHub Releases</a> ·
    <a href="https://github.com/chujianyun/wuming-redaction/issues">反馈与建议</a> ·
    <a href="GLOSSARY.md">领域术语表</a>
  </p>
</div>

---

## 极简功能地图

| 要做什么 | 在哪里操作 |
| --- | --- |
| 润色前换成虚构信息 | 文档脱敏 → 仿真替换（推荐） |
| 按编号逐项核对 | 文档脱敏 → 编号替换（原占位符，首次默认） |
| 公示时遮住原文 | 文档脱敏 → 不可逆掩码，不生成还原钥匙 |
| 从剪贴板快速脱敏 | 文档脱敏左侧「从剪贴板新建」或全局快捷键 `Alt/Option + Shift + R`，直接进入全功能主工作区 |
| 补上漏掉的词 | 文档脱敏 → 在原文或预览里划选 → 仅本次脱敏，或加入词库（其余分类点「更多」） |
| 还原 AI 返回稿 | 文档还原 → 拖入文件或粘贴文本 → 匹配后输入口令（空态自动隐藏「选择钥匙」） |
| 保存还原终稿 | 文档还原 → 右栏底栏「另存为…」选保存位置，或左栏「导出还原终稿」确认路径后「立即保存」 |
| 保留下次还原需要的钥匙 | 文档还原 → 队列底部「保存钥匙」，已保存的可从「更多」另存 |
| 核对未还原处 | 仿真全命中直接显示钥匙全部命中提示；有未出现项或残留时点顶部「查看未出现项」或右下清单定位；旧版编号假名（如「示例地区350」）后面紧跟数字时列为待确认 |
| 保留或替换法律名 | 国家法律名称（如《中华人民共和国商业银行法》）默认保留；要替换就加入词库 |
| 还原粘贴过的文字 | 点过「复制当前份」的粘贴文本 → 文档还原里「用历史记录」；默认退出就清除，可在偏好设置 → 安全与数据改为加密保存 7 天或清空 |
| 加自己的分类、备份和恢复词库 | 偏好设置 → 词库管理（划词菜单「管理分类标签」也到这里）；支持从 `.toml` 文件合并/覆盖恢复或退回本机历史备份，词条增删在顶部「词库」 |
| 改导出目录、老版文件提醒 | 偏好设置 → 文件与导出 |
| 打开离线模型目录 | 偏好设置 → 离线模型 |
| 全局快捷键、外观、更新 | 偏好设置 → 通用与关于 |
| 找到同一个词的这一次出现 | 文档脱敏或文档还原 → 滚动任一栏，点任一侧彩色词对照 |

偏好设置 → 脱敏与还原也能切换模式。两处共用上次选择，从剪贴板新建的文本同样沿用该选择。

## 界面预览

<div align="center">
  <img src="website/app-preview.png" alt="悟鸣文档脱敏专家主界面截图" width="100%" />
  <p><sub>三栏对照工作区：左侧批量队列 · 中间原文对照 · 右侧实体分色脱敏预览与一键核对</sub></p>
</div>

---

## 为什么做这款工具？

在将合同、公文、汇报材料或业务报表交给大语言模型（AI）润色、总结，或发给外部协作方审阅之前，直接上传原文往往会泄露姓名、公司名称、手机号、身份证号、银行卡、金额与内部文号等敏感数据。

**悟鸣文档脱敏专家**在你的电脑本机完成全部处理：

1. **自动识别并原位替换**：将文档中的敏感实体替换为可追踪的占位符（如 `〔企01〕`、`〔人01〕`、`〔金01〕`），跨文档自动保持统一编号。
2. **放心交给 AI / 外部处理**：把脱敏后的文档交给大模型改写、翻译或分析，敏感原文始终留在本地。
3. **加密映射一键无损还原**：导出经 **Argon2 + AES-256-GCM** 本地口令加密的映射文件（`.wmap`），外部处理完成后导入映射即可一键还原原始信息。

> 文档正文识别、脱敏、加密与还原全程在本机离线完成，不上传任何云端服务。

---

## 核心优势

### 1. 多格式原生处理与隐藏文字净化
- 支持 **Word (`.docx` / `.doc`)**、**Excel (`.xlsx` / `.xls`)**、**PowerPoint (`.pptx` / `.ppt`)**、**WPS (`.wps` / `.et` / `.dps`)**、**CSV (`.csv`)**、**文字版 PDF (`.pdf`)**、**Markdown (`.md`)** 与 **纯文本 (`.txt`)** 批量处理；WPS 文件与旧版 `.doc` / `.xls` / `.ppt` 在本机转换，导出为 `.docx` / `.xlsx` / `.pptx`（装有 LibreOffice 时保留完整排版）。演示稿导入时会高亮提示「幻灯片里图片/截图内的文字不会做打码处理」。
- 支持拖入窗口，或在访达 / 资源管理器中多选文件或文件夹，右键直达「加入脱敏队列 / 加入还原队列」。
- 在 XML 文档节点层面原位替换，保留标题层级、段落、表格样式与 Excel 原有公式；同步处理 **Excel 以数字存储的手机号/身份证/银行卡号及公式结果**、**Word/Excel 超链接目标地址**、**Excel 文本框/形状文字**、**Word 已删除未接受修订文字**，以及作者属性、批注、脚注/尾注与隐藏工作表名净化，导出无残留且支持无损还原。
- 自动检测并拦截含密级标识的文件，降低误操作风险。
- 导出目录按「已脱敏 / 已还原 / 映射与词库」自动分类隔离并防同名覆盖，支持在设置页自定义默认导出路径；点左上角「已脱敏文件」直接打开保存文件夹。

### 2. 三层本地识别引擎（L1 / L2 / L3）
按优先级融合三层识别能力，自动处理区间重叠与跨文档一致映射：
- **L1 本机词库（Aho-Corasick）**：支持必脱词库（含主词与别名组）及永不脱敏白名单；所有变更自动持久化到本地，支持导入/导出实现团队共享。
- **L2 规则引擎（Regex）**：内置 **16 类常见敏感实体**识别——机构、人名、项目、专词、手机号、身份证号、银行卡号、统一社会信用代码、邮箱、地址、多格式金额（保留币种与量级单位）、日期（年月日、年月与起止日期）、公文发文字号、密级标识、IP 地址与域名；支持 `〔企01〕` 与 `【企01】` 两种占位符样式。顶部可逐项开关人名、单位、金额、文号、日期，以及证件联系、技术内网中的每一项。
- **L3 离线模型补漏（ONNX Runtime）**：
  - 默认内置零额外体积的**内置启发式基线**，开箱即用。
  - 支持**一键按需下载**或**手动导入**标准 HuggingFace BIO `TokenClassification` ONNX 模型包（适合内网与 U 盘分发）。
  - 支持 GPU 优先推理加速（macOS CoreML / Windows DirectML）并在不可用时自动回退 CPU，也可手动切换为「仅 CPU」。

### 3. 安全与隐私边界
- **加密映射还原**：`.wmap` 映射文件采用 **Argon2 + AES-256-GCM** 本地口令加密，支持跨批次复用与无损还原。
- **严格纯离线模式**：开启后彻底禁用在线模型下载与自动更新检查，不发起任何外网请求。
- **会话清理与合规门禁**：
  - **清空队列**：仅清理待处理队列并保留当前映射，支持 5 秒内撤销。
  - **阅后即焚**：一次性销毁内存中的全部会话还原映射与队列，不影响磁盘原文件与本机词库。
  - 首次启动先确认**免责声明**，再出现 3 步**使用引导**（可跳过，右上角「?」可重看）。

### 4. 高效三栏对照工作区与快捷闭环
- **左侧待处理队列**：批量拖入、勾选导出、跨文档统一编号、单条移除与一键清空。加载示例后，悬停「清空」可见「清空示例文档」提示。
- **中间原文对照**：实时展示原文上下文与隐藏来源（如 `链接地址`、`文本框：`、`已删除的修订：`），被脱敏文字与右侧占位符**同色标记**，点击右侧占位符自动框出左侧对应原文，且支持**左右两栏同步滚动**。
- **右侧脱敏预览**：按实体类别分色高亮占位符；点击任意占位符可一键放行至白名单或存为词库；直接划选 1–40 字漏词可就地选类补脱或入库（支持 5 秒撤销）；复制时可自动附带「防改写占位符」提示词。
- **待确认提示**：软件拿不准的内容保留原文并以黄底标出，逐条选择脱敏、本次忽略或永不脱敏；复制和导出前会提醒还有几处未处理。
- **项目 / 客户级 Profile**：在规则栏右侧为不同客户或项目建立独立的词库、白名单与规则配置，切换立即重脱，支持 JSON 导入导出。
- **从剪贴板新建与本地安全白盒**：左侧队列入口、系统托盘与全局快捷键（`Option/Alt + Shift + R`）统一把剪贴板文本直接新建到全功能主工作区脱敏，共享同一套规则开关与会话映射；点底部状态栏可展开「本地安全白盒」查看三层引擎命中与零外网记录。

---

## 下载与安装

推荐直接前往 **[官方网站（https://redaction.wumingai.xyz）](https://redaction.wumingai.xyz)** 获取国内高速下载，或前往 **[GitHub Releases](https://github.com/chujianyun/wuming-redaction/releases)** 下载对应安装包（最新版本：`v0.3.9`）：

| 平台 | 架构 | 格式 | 国内高速直链（阿里云 OSS） | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| macOS | Apple Silicon (M1 / M2 / M3 / M4) | `.dmg` | [下载 DMG (19.22 MB)](https://mingmingruyue-hz.oss-cn-hangzhou.aliyuncs.com/2025/wuming-redaction_0.3.9_macos-arm64.dmg) | 可用 |
| macOS | Intel (x86_64) | `.dmg` | — | 构建中 |
| Windows | 64 位 (x64) | `.exe` (NSIS) | [下载 EXE (20.29 MB)](https://mingmingruyue-hz.oss-cn-hangzhou.aliyuncs.com/2025/wuming-redaction_0.3.9_windows-x64-setup.exe) | 可用 |
| Windows | ARM64 (Snapdragon X 等) | `.exe` (NSIS) | [下载 EXE (19.18 MB)](https://mingmingruyue-hz.oss-cn-hangzhou.aliyuncs.com/2025/wuming-redaction_0.3.9_windows-arm64-setup.exe) | 可用 |

### 首次运行提示说明

当前发布的客户端为个人开发未签名版本，首次打开时按系统提示放行一次即可：

- **macOS**：将应用拖入「应用程序」目录后，若提示「无法验证开发者」或「已损坏，无法打开」，在终端执行以下命令即可：
  ```bash
  xattr -cr "/Applications/悟鸣文档脱敏专家.app"
  ```
- **Windows**：双击安装包若弹出 SmartScreen 提示，点击「更多信息」→「仍要运行」完成安装。

---

## 技术栈与目录结构

- **前端**：React 19、TypeScript、Vite 6
- **桌面壳与后端**：Tauri 2、Rust
- **核心依赖**：`aho-corasick`、`regex`、`ort`（ONNX Runtime）、`tokenizers`、`aes-gcm`、`argon2`、`quick-xml`、`zip`、`pdf-extract`、`tauri-plugin-updater`

```text
wuming-redaction/
├── src/                    # React + TypeScript 前端界面
│   ├── components/         # 文档脱敏、文档还原、词库管理、弹窗与新手引导组件
│   ├── styles/             # 样式与设计 Token
│   └── api.ts              # Tauri IPC 调用封装
├── src-tauri/              # Rust 后端与 Tauri 配置
│   └── src/
│       ├── formats/        # 各格式解析与原位写回，WPS 与旧版 .doc / .xls 本机转换
│       ├── redactor/       # L1 词库、L2 规则、L3 ONNX 推理、模型下载与硬件检测
│       ├── crypto.rs       # Argon2 + AES-256-GCM 映射加密与解密
│       ├── restore.rs      # 文档无损还原引擎
│       ├── settings.rs     # 本机词库与偏好设置持久化
│       └── updater.rs      # 非打断式签名自动更新
├── website/                # 静态官网与发布清单（releases.json / latest.json）
├── docs/                   # 架构决策记录（ADR）与功能规格说明（Specs）
├── e2e/                    # Playwright 端到端自动化验证脚本
└── scripts/                # 多端打包与官网部署脚本
```

---

## 本地开发与构建

### 环境要求
- Node.js 20+ 与 `pnpm`
- Rust 工具链（`rustup` / `cargo`）
- [Tauri 2 系统构建依赖](https://v2.tauri.app/start/prerequisites/)

### 常用命令

```bash
# 安装前端依赖
pnpm install

# 启动 Tauri 桌面端开发模式
pnpm tauri dev

# 前端类型检查与构建
pnpm typecheck
pnpm build

# 运行 Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 运行 E2E 验证（核心 4 个脚本）
pnpm test:e2e

# 并行运行全部网页回归，也可只跑指定脚本；截图和日志写到临时目录
node e2e/run-all.mjs -j 4
node e2e/run-all.mjs suspects feedback-71

# 打包当前平台桌面安装包
pnpm tauri build
```

网页回归目前有 2 个已知失败：`verify-feedback-123-124` 和 `verify-feedback-127-128`，原因是窗口宽 1060 时，还原页底栏的「清单」按钮被「另存为…」挤出可见区域，修好后应转为通过。出现其他失败都算新问题。

### 设计与架构文档
- [GLOSSARY.md](GLOSSARY.md)：核心领域术语表
- [docs/adr/](docs/adr/)：关键架构决策记录（按需模型下载、GPU 优先加速回退、ONNX TokenClassification 协议、离线边界内的签名更新）
- [docs/specs/](docs/specs/)：核心功能规格文档

---

## 联系我与交流反馈

我是 **悟鸣**，欢迎在使用过程中通过以下方式联系我，反馈 Bug、交流脱敏场景需求或获取更多 AI 效率工具：

- **个人微信**：`rumingruyue`（添加时可备注「文档脱敏」）
- **官方网站**：[https://redaction.wumingai.xyz](https://redaction.wumingai.xyz)
- **B 站主页**：[https://space.bilibili.com/21272706](https://space.bilibili.com/21272706)
- **问题反馈**：[GitHub Issues](https://github.com/chujianyun/wuming-redaction/issues)

<table>
  <tr>
    <td align="center">
      <img src="website/wechat-qr.jpg" alt="悟鸣个人微信二维码" width="180" /><br />
      <strong>个人微信（<code>rumingruyue</code>）</strong><br />
      <sub>反馈使用体验、需求建议与场景交流</sub>
    </td>
    <td align="center">
      <img src="website/official-account-qr.jpg" alt="悟鸣微信公众号二维码" width="180" /><br />
      <strong>微信公众号</strong><br />
      <sub>获取最新 AI 工具更新、版本动态与实战分享</sub>
    </td>
  </tr>
</table>
