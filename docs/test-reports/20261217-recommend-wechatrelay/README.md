# 官网推荐软件替换：轻压 → WeChatRelay 微信转发 · 验收报告（2026-12-17）

## 改动摘要

- 首页 [index.html](../../../website/index.html)「更多工具」卡片由「轻压 LiteZip」（`https://zip.wumingai.xyz/`）替换为 **「WeChatRelay 微信转发」**（`https://relay.wumingai.xyz/`），并将两张卡片调整为 **WeChatRelay 微信转发（左）+ WPaste 剪贴板（右）**；副标题由「两款 Mac 小工具」同步修正为「两款日常效率工具」（WeChatRelay 同时支持 macOS 与 Windows）。
- 替换图标资源：移除 `website/tool-litezip.png`，新增 `website/tool-wechatrelay.png`（144×144）。
- 同步更新全部 7 个官网页面页脚链接（首页、版本发布页及 5 个文档子页）。
- 已通过 `./scripts/deploy-site.sh --site-only` 部署至 `https://redaction.wumingai.xyz/`，全部页面及 6 条 OSS 下载/更新链接验收 HTTP 200。

## 线上实测截图（ego 浏览器）

### 浅色模式

![更多工具 · 浅色模式](./desktop-light.png)

### 深色模式

![更多工具 · 深色模式](./desktop-dark.png)
