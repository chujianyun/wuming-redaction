<div align="center">
  <img src="website/icon.png" alt="悟鸣文档脱敏专家" width="96" height="96" />
  <h1>悟鸣文档脱敏专家（Wuming Redaction）</h1>
  <p><strong>敏感信息留在本地，文档放心交给 AI。</strong></p>
  <p>跨平台本地离线文档脱敏与无损还原桌面软件，基于 Tauri 2 + Rust + ONNX Runtime 构建。</p>
  <p>
    <a href="http://redaction.wumingai.xyz:8789/">官方网站与下载</a> ·
    <a href="https://github.com/chujianyun/wuming-redaction/releases">GitHub Releases</a> ·
    <a href="https://github.com/chujianyun/wuming-redaction/issues">反馈与建议</a> ·
    <a href="GLOSSARY.md">领域术语表</a>
  </p>
</div>

---

<div align="center">
  <img src="website/app-preview.png" alt="悟鸣文档脱敏专家主界面截图" width="100%" />
</div>

## 简介

在将合同、公文、汇报材料或业务报表交给大语言模型（AI）润色、总结或发送给外部协作方之前，**悟鸣文档脱敏专家**可以在本机自动识别其中的姓名、机构、手机号、身份证号、银行卡、统一社会信用代码、金额、公文发文字号等敏感实体，将其原位替换为可追踪占位符（如 `〔企01〕`、`〔人01〕`），并通过本地加密映射文件（`.wmap`）在外部处理完成后**一键无损还原**。

整个识别、脱敏、加密与还原过程均在本机离线完成，文档正文不上传任何云端服务。

## 核心特性

### 1. 多格式原生处理
- 支持 **Word (`.docx`)**、**Excel (`.xlsx`)**、**PDF (`.pdf`)**、**Markdown (`.md`)** 与 **纯文本 (`.txt`)** 批量导入。
- 对结构化文档在节点层面原位替换，尽量保留原有标题层级、段落与表格排版。
- 自动检测并拦截包含密级标识的文件，降低误操作风险。

### 2. 三层本地识别引擎（L1 / L2 / L3）
按优先级融合三层识别能力，并自动处理区间重叠与跨文档一致映射：
- **L1 本机词库（Aho-Corasick）**：支持必脱词库（含主词与别名组）及永不脱敏白名单；所有变更自动持久化到本地，并支持导入/导出实现团队共享。
- **L2 规则引擎（Regex）**：覆盖 **15 类常见敏感实体**——机构、人名、项目、专词、手机号、身份证号、银行卡号、统一社会信用代码、邮箱、地址、多格式金额（支持保留币种与量级单位）、公文发文字号、密级标识、IP 地址与域名；支持 `〔企01〕` 与 `【企01】` 两种占位符样式。
- **L3 离线模型补漏（ONNX Runtime）**：
  - 默认内置零权重体积的**内置启发式基线**，开箱即用。
  - 支持**一键按需下载**或**手动导入**标准 HuggingFace BIO `TokenClassification` ONNX 模型包（适用于内网与 U 盘分发）。
  - 支持 GPU 优先推理加速（macOS CoreML / Windows DirectML）并在不可用时自动回退 CPU，也支持手动切换为「仅 CPU」。

### 3. 安全与隐私边界
- **加密映射还原**：导出的 `.wmap` 映射文件使用 **Argon2 + AES-256-GCM** 本地口令加密，支持跨批次复用与无损还原。
- **严格纯离线模式**：开启后彻底禁用应用内在线模型下载与自动更新，不发起任何外网请求。
- **会话清理与合规门禁**：
  - 支持**清空队列**（仅清理待处理队列，保留会话映射，支持 5 秒内撤销）。
  - 支持不可撤销的**阅后即焚**（一次性销毁内存中的全部会话还原映射与队列，不影响磁盘原文件与本机词库）。
  - 首次启动内置**免责确认门禁**与 5 步聚光灯**新手引导**。

### 4. 三栏对照工作区
- **左侧待脱敏队列**：支持批量拖入、勾选导出、单条移除与一键清空。
- **中间原文对照**：实时查看原文上下文，支持本地编辑与快速复制。
- **右侧脱敏预览**：按实体类别分色高亮占位符；点击任意占位符即可快速放行至白名单或沉淀至必脱词库。

---

## 下载与安装

请前往 [官方网站](http://redaction.wumingai.xyz:8789/) 或 [GitHub Releases](https://github.com/chujianyun/wuming-redaction/releases) 下载对应系统的安装包：

| 平台 | 架构 | 安装包格式 | 状态 |
| :--- | :--- | :--- | :--- |
| macOS | Apple Silicon (M1 / M2 / M3 / M4) | `.dmg` | 可用 |
| macOS | Intel (x86_64) | `.dmg` | 构建中 |
| Windows | 64 位 (x64) | `.exe` (NSIS) | 可用 |
| Windows | ARM64 (Snapdragon X 等) | `.exe` (NSIS) | 可用 |

### 首次运行提示说明

当前发布的客户端为个人开发未签名版本，首次打开时按系统提示放行一次即可：

- **macOS**：将应用拖入「应用程序」目录后，若提示「无法验证开发者」或「已损坏，无法打开」，在终端执行：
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
│   ├── components/         # 批量脱敏、批量还原、词库管理、弹窗与新手引导组件
│   ├── styles/             # 样式与设计 Token
│   └── api.ts              # Tauri IPC 调用封装
├── src-tauri/              # Rust 后端与 Tauri 配置
│   └── src/
│       ├── formats/        # .docx / .xlsx / .pdf / .md / .txt 解析与原位写回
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

# 运行 E2E 验证
pnpm test:e2e

# 打包当前平台桌面安装包
pnpm tauri build
```

### 设计与架构文档
- [GLOSSARY.md](GLOSSARY.md)：核心领域术语表
- [docs/adr/](docs/adr/)：关键架构决策记录（按需模型下载、GPU 优先加速回退、ONNX TokenClassification 协议、离线边界内的签名更新）
- [docs/specs/](docs/specs/)：核心功能规格文档

---

## 交流与反馈

使用过程中遇到任何问题、希望支持更多文档格式或业务脱敏规则，欢迎通过 [GitHub Issues](https://github.com/chujianyun/wuming-redaction/issues) 提交反馈，或扫码联系交流：

<table>
  <tr>
    <td align="center">
      <img src="website/wechat-qr.jpg" alt="个人微信二维码" width="160" /><br />
      <strong>微信交流</strong><br />
      <sub>反馈使用体验与脱敏场景建议</sub>
    </td>
    <td align="center">
      <img src="website/official-account-qr.jpg" alt="微信公众号二维码" width="160" /><br />
      <strong>微信公众号</strong><br />
      <sub>获取最新工具更新与实战分享</sub>
    </td>
  </tr>
</table>
