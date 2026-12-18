# 测试报告 · 更新就绪提示条支持查看对应版本发行说明（v0.3.35）

- **测试日期**：2026-12-18
- **目标版本**：`v0.3.35`
- **原型文档**：[update-release-notes-link-prototype.html](../../prototypes/update-release-notes-link-prototype.html)

## 1. 自动化测试结果总览

| 测试套件 | 执行命令 | 结果 | 关键覆盖点 |
|---|---|---|---|
| Rust 单元测试（`lib`） | `cd src-tauri && cargo test --lib` | **60 passed, 0 failed** | 新增 `release_notes_url_normalizes_version_and_rejects_injection`：覆盖标准版本号、`v/V` 前缀归一化、预发布后缀、空值与注入串安全回退 |
| Rust 自动更新集成测试 | `cd src-tauri && cargo test --test updater` | **9 passed, 0 failed** | 状态机流转、严格离线拦截与 JSON 契约回归 |
| TypeScript 检查与构建 | `pnpm typecheck && pnpm build` | **PASS（0 错误）** | `src/api.ts`、`src/App.tsx`、`src/components/Modals.tsx` 严格类型与生产构建 |
| 更新发行说明端到端验证 | `node e2e/verify-update-release-notes.mjs` | **4/4 PASS** | 顶部提示条文案与链接顺序、点击打开 `#vX.Y.Z` 锚点、设置页就绪卡片同步入口、760px 深色窄窗布局、官网 `/releases/#vX.Y.Z` 锚点落点与 `:target` 高亮 |

## 2. 逐项功能截图验收证据

### 2.1 浅色模式主界面顶部「新版本就绪」提示条

- 保持原蓝底单行样式、高度与右侧「立即重启更新 / 稍后」按钮不变，紧跟「发现新版本 v0.3.35 并已下载就绪」后追加轻量链接按钮 **`查看发行说明 ↗`**。
- 点击触发 `openReleaseNotesApi("0.3.35")` → 打开 `https://redaction.wumingai.xyz/releases/#v0.3.35`；原有「立即重启更新」与「稍后」交互无回归。

![浅色模式顶部更新就绪提示条](01-banner-light.png)

### 2.2 偏好设置 → 安全与数据 → 软件更新就绪卡片

- 在「发现新版本 v0.3.32 并已下载就绪」标题后同步补齐 **`查看发行说明 ↗`** 入口，方便用户点过顶部「稍后」后仍可一键直达官网完整更新描述。

![设置页软件更新就绪卡片](02-settings-update-box.png)

### 2.3 深色模式与 760px 窄窗口自适应

- 深色主题下配色与悬停反馈清晰可读，760px 窄窗下链接与右侧「立即重启更新」按钮保持安全间距、无挤压截断。

![深色模式 760px 窄窗提示条](03-banner-dark-narrow.png)

### 2.4 官网 `/releases/#vX.Y.Z` 真实锚点定位与 `:target` 高亮

- 跳转至 `/releases/#v0.3.31` 时自动滚动到对应版本条目且位于固定导航栏下方（`scroll-margin-top: 84px`），`.release-entry:target .release-body` 呈现克制的单色描边高亮，一眼锁定目标版本卡片。

![官网版本发布页锚点落点高亮](04-website-release-target.png)
