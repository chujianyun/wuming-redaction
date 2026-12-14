# 脱敏官网「更多工具」模块验收

2026-12-14 在[脱敏官网](https://redaction.wumingai.xyz/#more-tools)首页的「常见问题」和「联系我」之间新增「更多工具」模块，用两张卡片介绍 [WPaste 剪贴板](https://paste.wumingai.xyz/)和[轻压 LiteZip](https://zip.wumingai.xyz/)。页脚原有链接保留。

## 检查结果

- 使用 ego 浏览器检查 320、390、768、1024 和 1280 像素宽度，浅色和深色主题各一遍，共 10 组。页面没有横向溢出，卡片内容没有超出边框，图标均正常加载。
- 点击两张卡片，分别在新标签页打开对应官网，新页面的 `window.opener` 均为空。
- 运行 `node e2e/verify-website.mjs`，图片、布局和手机菜单检查通过，最后一项「控制台无报错」未通过：本地静态服务没有 `/api/` 统计接口，产生 4 条 404。改动前的版本在同一环境下报同样的 4 条，与本次改动无关。

## 桌面视口（1280 × 800）

![桌面浅色](desktop-light.png)

![桌面深色](desktop-dark.png)

## 手机模拟视口（390 × 844）

![手机浅色](mobile-light.png)

![手机深色](mobile-dark.png)
