## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues for `chujianyun/wuming-redaction` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root, created lazily). See `docs/agents/domain.md`.

### 偏好

- 任何功能开发完成以后，都需要自动测试，并且撰写带有截图的测试报告
- 任何完整的功能研发完毕以后，自动打包安装，然后发布到官网，并且代码合并到 main 分支，推送到远端
- 打包使用的时候，每次版本号增加，需要同时打 Mac OS 包括 M 系列芯片、Intel 芯片，Windows 需要打 x64 版本和 arm 版本。
- 打包产出的安装包默认通过本机 `picgo` CLI（PicGo，配置位于 `~/.picgo/config.json`，目标阿里云 OSS：`mingmingruyue-hz` / `oss-cn-hangzhou`）上传到图床 OSS，下载地址默认提供对应的阿里云 OSS 公开链接（文件命名需包含应用名与版本号，如 `wuming-redaction_<version>_<platform>.<ext>`，避免不同版本覆盖）。
- 做产品设计，新增功能或修改功能时，需要参考 yetone 的技能，尽量符合 yetone 的设计原则
- 如果需要操作浏览器，务必使用 ego 浏览器，对应的技能如下：https://github.com/citrolabs/ego-lite/blob/main/skills/ego-browser/，如果没安装自动安装
- 当功能研发完毕，需要打包部署时，部署完毕以后，github 上 release 也需要自动上传一份

#### 界面文案偏好

适用于弹窗、提示、状态条和设置说明：

- 用大白话，只写用户做决定要用的信息：发生了什么、可以怎么选、各有什么结果。
- 同一个意思只说一次，标题、正文、卡片、标签、按钮之间不重复解释。
- 一两句话能说清的，不加信息卡、对比卡或说明块；技术细节放进「详情」，默认不展开。
- 不写技术术语，不过度承诺（如「100% 保持原样」）；会影响用户文件的事实要保留，如「不会改动原文件」、格式可能有变化。
- 新增或修改文案后逐句删掉试试，不影响用户做决定的就删。
- 反例：v0.3.69 旧版 .doc 导入弹窗，反馈 95 指出「解释啰嗦」，用户划掉了文件信息卡和「能保住 / 可能会变」两张对比卡。

### 官网发布与部署更新链路

当新功能迭代完成并需要“部署更新 / 发布官网”时，自动按以下标准链路执行（无需重复询问）：

1. **版本同步**：确认并同步版本号（`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 保持一致）。
2. **多端打包 + 官网部署**：执行一键脚本 `./scripts/deploy-site.sh --build-all`（若本机已刚构建好全部安装包，可直接执行 `./scripts/deploy-site.sh`）：
   - 构建 `macOS Apple Silicon (aarch64-apple-darwin)` DMG
   - 尝试构建 `macOS Intel (x86_64-apple-darwin)` DMG（当前若因 `ort-sys` 上游缺少 Intel 预编译库跳过，官网自动保留卡片并标注「暂未提供（构建中）」；一旦上游或自定义 `libonnxruntime` 可用，脚本会自动纳入发布清单）
   - 通过 `cargo-xwin` + `llvm`/`lld` + `makensis` 交叉编译 `Windows x64 (x86_64-pc-windows-msvc)` 与 `Windows ARM64 (aarch64-pc-windows-msvc)` NSIS 安装包
   - 默认通过 `picgo upload <安装包路径>` 将各端安装包与更新包上传至阿里云 OSS（`https://mingmingruyue-hz.oss-cn-hangzhou.aliyuncs.com/...`），计算所有产物大小与 SHA-256，生成 `website/releases.json` 与 `website/latest.json`（下载地址与应用内更新地址一律使用 OSS 公开链接；官网按钮的 `href` 直接写 OSS 链接，不写 `/d/v<version>/<文件名>`，点击时由 `app.js` 在后台请求该统计入口计数），并将静态官网同步至腾讯云轻量应用服务器
3. **部署目标（腾讯云轻量应用服务器 新加坡，固定端口 `8789`，域名 `redaction.wumingai.xyz`）**：
   - 实例：`lhins-lmcv9jf1`（公网 IP：`43.156.59.156`，区域：`ap-singapore`）
   - 登录方式：用户 `root`，连接凭据从本机 `~/.config/my-servers/inventory.json` 的 `tencent-lighthouse` 条目读取（严禁将密码写入仓库或日志）
   - 域名解析：Cloudflare 托管 `wumingai.xyz`，二级域名 `redaction.wumingai.xyz` 配置为 `A` 记录指向 `43.156.59.156`（`DNS only` 灰色云朵，流量直连源站，不走 Cloudflare 代理）
   - 远端目录：`/var/www/wuming-redaction`（下载统计服务在 `/opt/wuming-redaction-stats`，SQLite 与离线 IP 库在 `/var/lib/wuming-redaction`）
   - Nginx 配置：`/etc/nginx/conf.d/wuming-redaction.conf`（由 `site-server/nginx/wuming-redaction.conf` 同步）
     - **多应用端口映射约定**：应用本体部署在独立端口 `8789`（统计后端 `wuming-redaction-stats` 监听本机 `127.0.0.1:18790`），80 端口**不直接部署应用**，仅通过 `server_name redaction.wumingai.xyz` 将 `http://redaction.wumingai.xyz` 反向代理到 `http://127.0.0.1:8789`；8789 server 块开启 `absolute_redirect off; port_in_redirect off;` 防止跳转暴露端口。后续同一服务器上的新应用沿用「独立应用端口 + 80 端口按二级域名反代」模式。
   - 访问入口：官网 `http://redaction.wumingai.xyz`，管理端 `http://redaction.wumingai.xyz/admin/`（均通过 80 端口域名反代到 `127.0.0.1:8789`，无需在 URL 中带端口）
4. **上线验收**：校验 `http://redaction.wumingai.xyz`、`/admin/`、`/api/health`、`releases.json`、`latest.json` 及各安装包下载链接均返回正常状态码且跳转不暴露 `:8789`。
