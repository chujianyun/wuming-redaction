## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues for `chujianyun/wuming-redaction` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root, created lazily). See `docs/agents/domain.md`.

### 偏好

- 任何功能开发完成以后，都需要自动测试，并且撰写带有截图的测试报告
- 任何完整的功能研发完毕以后，自动打包安装
- 打包使用的时候，每次版本号增加，需要同时打 Mac OS 包括 M 系列芯片、Intel 芯片，Windows 需要打 x64 版本和 arm 版本。
- 做产品设计，新增功能或修改功能时，需要参考 yetone 的技能，尽量符合 yetone 的设计原则

### 官网发布与部署更新链路

当新功能迭代完成并需要“部署更新 / 发布官网”时，自动按以下标准链路执行（无需重复询问）：

1. **版本同步**：确认并同步版本号（`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 保持一致）。
2. **多端打包 + 官网部署**：执行一键脚本 `./scripts/deploy-site.sh --build-all`（若本机已刚构建好全部安装包，可直接执行 `./scripts/deploy-site.sh`）：
   - 构建 `macOS Apple Silicon (aarch64-apple-darwin)` DMG
   - 尝试构建 `macOS Intel (x86_64-apple-darwin)` DMG（当前若因 `ort-sys` 上游缺少 Intel 预编译库跳过，官网自动保留卡片并标注「暂未提供（构建中）」；一旦上游或自定义 `libonnxruntime` 可用，脚本会自动纳入发布清单）
   - 通过 `cargo-xwin` + `llvm`/`lld` + `makensis` 交叉编译 `Windows x64 (x86_64-pc-windows-msvc)` 与 `Windows ARM64 (aarch64-pc-windows-msvc)` NSIS 安装包
   - 自动计算所有产物大小与 SHA-256，生成 `website/releases.json` 与 `website/latest.json`，并将静态官网与 `downloads/v<version>/` 同步至腾讯云轻量应用服务器
3. **部署目标（腾讯云轻量应用服务器 新加坡，固定端口 `8789`，域名 `redaction.wumingai.xyz`）**：
   - 实例：`lhins-lmcv9jf1`（公网 IP：`43.156.59.156`，区域：`ap-singapore`）
   - 登录方式：用户 `root`，连接凭据从本机 `~/.config/my-servers/inventory.json` 的 `tencent-lighthouse` 条目读取（严禁将密码写入仓库或日志）
   - 域名解析：Cloudflare 托管 `wumingai.xyz`，二级域名 `redaction.wumingai.xyz` 配置为 `A` 记录指向 `43.156.59.156`（`DNS only` 灰色云朵，流量直连源站，不走 Cloudflare 代理）
   - 远端目录：`/var/www/wuming-redaction`
   - Nginx 配置：`/etc/nginx/conf.d/wuming-redaction.conf`（监听 TCP `8789`，腾讯云轻量防火墙已放行 TCP `8789`）
   - 访问入口：`http://redaction.wumingai.xyz:8789/`（`SITE_BASE_URL=http://redaction.wumingai.xyz:8789`）
4. **上线验收**：校验 `http://redaction.wumingai.xyz:8789/`、`releases.json`、`latest.json` 及各安装包下载链接均返回 `HTTP 200`。
