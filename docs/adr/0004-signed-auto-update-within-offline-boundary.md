# 签名自动更新与严格纯离线网络边界修订

本决策修订 [ADR-0001](./0001-explicit-on-demand-model-download.md) 中的网络边界：在保持「文档处理全程纯本机离线」与「**严格纯离线模式**绝对零外网请求」不变的前提下，为普通外网办公用户引入**非打断式自动更新**，消除每次迭代需手工前往官网下载覆盖安装的摩擦。

## Decision

1. **网络边界调整为三层**：
   - **文档处理层（绝对离线）**：文档解析、脱敏、还原与词库读写永不触网。
   - **默认外网模式**：启动时静默向官方更新清单检查新版本，检测到新版本后在后台下载并校验签名，就绪后以顶部轻量提示条通知用户自主选择「立即重启更新」或「稍后」，绝不强行打断当前脱敏会话；设置页提供「启动时自动检查更新」独立开关与手动检查入口。
   - **严格纯离线模式（总闸门）**：开启后在前端 UI 与后端命令层双重拦截一切更新检查、更新下载与模型在线下载，保持零外网请求合规承诺。
2. **接入 Tauri v2 原生更新器 + Ed25519 强制验签**：
   - 接入 `tauri-plugin-updater` 与 `tauri-plugin-process`，实现 macOS 与 Windows 应用内覆盖安装与重启。
   - 鉴于当前官方静态站点部署于阿里云 ECS HTTP 端口（尚未绑定备案 HTTPS 域名），启用 HTTP 传输兼容的同时**强制校验内置 Ed25519 公钥签名**（私钥仅保存在本机发布环境，绝不入库），防止传输链路篡改更新包。
   - 发布脚本 `scripts/deploy-site.sh` 在构建安装包时同步产出各平台签名更新包与 `latest.json` 清单，并与官网 `releases.json` 一并部署校验。

## Considered Options

- **仅复用 `releases.json` + SHA-256，后台下载 DMG/EXE 后拉起安装器**：无需维护签名密钥，但 macOS 仍需用户手动拖拽到 Applications、Windows 需手工点下一步，达不到真正的自动更新体验，且纯 HTTP 下 SHA-256 与清单同源无法抵御中间人同时篡改清单与安装包。
- **检测到新版本后静默强制重启安装**：用户内存中的临时脱敏映射表与未导出文档可能丢失，风险不可接受。
- **等待域名备案并上 HTTPS 后再做更新器**：阻塞当前用户升级体验；借助 Ed25519 离线非对称验签，即使在 HTTP 传输下也能保证更新包真实性与完整性，未来迁移至 HTTPS 时仅需切换 endpoint URL。

## Consequences

- `AppSettings` 新增 `autoCheckUpdates: bool`（默认 `true`），且受 `strictOfflineMode` 一票否决。
- 发布机器需持有 Ed25519 私钥（通过 `TAURI_SIGNING_PRIVATE_KEY` 或本地密钥文件注入，严禁提交到 Git 仓库），公钥写入 `src-tauri/tauri.conf.json`。
- `deploy-site.sh` 需同时维护 `releases.json`（官网手工下载卡片）与 `latest.json`（客户端自动更新清单）。
