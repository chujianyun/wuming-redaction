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

### 官网发布与部署更新链路

当新功能迭代完成并需要“部署更新 / 发布官网”时，自动按以下标准链路执行（无需重复询问）：

1. **版本同步**：确认并同步版本号（`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 保持一致）。
2. **多端打包 + 官网部署**：执行一键脚本 `./scripts/deploy-site.sh --build-all`（若本机已刚构建好全部安装包，可直接执行 `./scripts/deploy-site.sh`）：
   - 构建 `macOS Apple Silicon (aarch64-apple-darwin)` DMG
   - 尝试构建 `macOS Intel (x86_64-apple-darwin)` DMG（当前若因 `ort-sys` 上游缺少 Intel 预编译库跳过，官网自动保留卡片并标注「暂未提供（构建中）」；一旦上游或自定义 `libonnxruntime` 可用，脚本会自动纳入发布清单）
   - 通过 `cargo-xwin` + `llvm`/`lld` + `makensis` 交叉编译 `Windows x64 (x86_64-pc-windows-msvc)` 与 `Windows ARM64 (aarch64-pc-windows-msvc)` NSIS 安装包
   - 自动计算所有产物大小与 SHA-256，生成 `website/releases.json`，并将静态官网与 `downloads/v<version>/` 同步至阿里云 ECS
3. **部署目标（阿里云 ECS 杭州，暂以 IP + 端口直连，不绑定国内未备案域名）**：
   - 实例：`i-bp16jrdqo3nlcjd1fpso`（公网 IP：`118.31.4.112`，区域：`cn-hangzhou`）
   - SSH 密钥：`~/.ssh/aliyun_ecs_hangzhou_ed25519`（用户：`root`）
   - 远端目录：`/var/www/wuming-redaction`
   - Nginx 配置：`/etc/nginx/sites-available/wuming-redaction.conf`（已软链至 `sites-enabled`，监听 TCP `8789`，安全组 `sg-bp1gu493evaieffr7njj` 已放行）
   - 访问入口：`http://118.31.4.112:8789/`
4. **上线验收**：校验 `http://118.31.4.112:8789/`、`releases.json` 及各安装包下载链接均返回 `HTTP 200`。
