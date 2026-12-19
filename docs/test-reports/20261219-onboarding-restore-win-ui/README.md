# 新手引导补充还原 + Windows 界面统一测试报告

- **日期**：2026-12-19
- **版本**：`v0.3.40`
- **需求来源**：用户「净业了凡」微信建议（2026-12-19 17:30）：①新手引导增加还原等方面的内容；②Windows 版界面统一成 Mac 版的样子
- **方案原型**：[`docs/prototypes/onboarding-restore-and-win-ui-prototype.html`](../../prototypes/onboarding-restore-and-win-ui-prototype.html)（已确认；Windows 字体按确认结果改为「不内置字体，只改字重」）
- **自动化验证**：
  - 前端 TypeScript 检查 + Vite 打包（`pnpm typecheck` / `pnpm build`）：**0 错误**
  - 新增 E2E `node e2e/verify-onboarding-restore-win-ui.mjs`：**全部通过，14 张截图，0 控制台报错**
  - 回归 E2E：`verify-docs-and-onboarding`（已同步改为 9 步）、`verify-titlebar-layout`、`verify-ui-declutter`、`verify-feedback-34-region-org-merge`、`verify-ai-collab-enhancement`：**全部通过**
  - Rust 测试（`cargo test`）：**21 个测试套，228/228 通过**

## 一、实现要点

### 1. 新手引导：5 步 → 9 步，分三章

| 章节 | 步骤 | 状态 |
| --- | --- | --- |
| 脱敏 1–3 | 导入文档 / 逐项规则与离线模型 / 同色对照与待确认 | 不变 |
| 脱敏 4 | 导出脱敏稿时说明同目录自动生成 `.wmap` 还原钥匙与口令 | 修改 |
| 还原 1 | 「AI 改完了？切到批量还原」，自动切换到还原页 | 新增 |
| 还原 2 | 导入 AI 返回稿与还原钥匙（当天直接还原 / 跨天输入口令） | 新增 |
| 还原 3 | 核对还原终稿：绿色回填、AI 改写智能召回 | 新增 |
| 还原 4 | 导出还原终稿，零残留校验后再发 | 新增 |
| 更多 | 剪贴板速脱 / 速还、词库与帮助 | 修改 |

- 引导卡片新增章节标签（脱敏蓝 / 还原绿 / 更多灰），进度点按章节用竖线分组；左右方向键翻步时自动切换「批量脱敏 / 批量还原」页。
- 进入还原章节时若还原队列为空且有勾选文档，复用现有切页逻辑自动生成演示稿，保证高亮区域有内容。
- 右上角「?」菜单：「新手引导 · 完整 9 步」+ 新增「还原引导 · 只看还原 4 步」。
- 老用户升级后「?」右上角显示一次性小红点，点开帮助菜单即消失（标记存本机 localStorage，不改设置文件结构）；新用户走完完整引导后不显示。
- 官网使用文档首次启动说明同步为 9 步与「还原引导」。

### 2. Windows 界面统一（不内置字体）

- **字重**：样式中 32 处 `500`、56 处 `600` 改为 `--fw-medium` / `--fw-semibold` 变量。macOS 保持 500/600；Windows 设为 400，避免微软雅黑没有中粗档而全部渲染成粗体。弹窗大标题（偏好设置、引导标题、更新提示等）在 Windows 上保留粗体，维持层级。
- **占位符**：Windows 等宽字体改为 `Cascadia Mono` → `Consolas` 兜底，内边距 5px → 4px，并开启 `halt` 半角标点特性收紧〔〕括号留白。
- **窗口按钮**：去掉最小化按钮前的竖分割线，按钮宽 42px → 46px（与 Win11 一致），图标线宽 1px，关闭键悬停色 `#c42b1c`。
- macOS 界面不受影响（E2E 已断言字重、等宽字体、占位符内边距保持不变）。

## 二、实测截图

### 新手引导（完整 9 步）

第 1 步：脱敏章节起点，章节标签「脱敏 1/4」，进度点按章节分组

![第 1 步](./01-full-step1.png)

第 4 步：导出时说明 .wmap 还原钥匙与口令

![第 4 步](./02-full-step4-export.png)

第 5 步：自动切到「批量还原」，章节标签变为绿色「还原 1/4」

![第 5 步](./03-full-step5-switch-restore.png)

第 6 步：高亮待还原队列，讲导入 AI 返回稿与钥匙

![第 6 步](./04-full-step6-restore-queue.png)

第 7 步：高亮还原终稿，讲绿色回填与 AI 改写召回

![第 7 步](./05-full-step7-restore-result.png)

第 8 步：高亮「批量导出还原终稿」，讲零残留校验

![第 8 步](./06-full-step8-restore-export.png)

第 9 步：回到脱敏页，高亮右上角剪贴板速脱 / 词库 / 帮助

![第 9 步](./07-full-step9-more.png)

### 帮助菜单与还原引导

![帮助菜单](./08-help-menu.png)

深色模式：还原引导第 3 步（还原 3/4）

![还原引导深色](./09-restore-tour-dark.png)

老用户升级后「?」右上角一次性小红点

![小红点](./10-hint-dot.png)

### Windows 界面（`?os=win` 模拟）

浅色主界面：中粗统一为常规，窗口按钮无分割线

![Windows 浅色](./11-win-light.png)

偏好设置：弹窗大标题保留粗体，正文与导航为常规

![Windows 设置](./12-win-settings.png)

深色：完整引导第 6 步（还原 2/4）

![Windows 深色引导](./13-win-dark-restore-step.png)

macOS 对照：字重与占位符保持不变

![macOS](./14-mac-light.png)

## 三、已知情况

1. **Windows 真机效果未在本机验证**：本机为 macOS，以上 Windows 截图是浏览器 `?os=win` 模拟渲染（字体仍为苹方），E2E 通过读取计算后样式断言字重 400、等宽字体、占位符内边距与窗口按钮规格。微软雅黑下的实际观感需在 Windows 安装包上确认。
2. **已有用例与本次无关的失败**：`e2e/verify.mjs`（断言旧的 `.disclaimer-bar` 可见）与 `e2e/verify-auto-wmap.mjs`（断言导出弹窗旧文案「per-batch subfolder」）在 `main` 分支上同样失败，属于此前 UI 调整后未同步的过期断言，本次未改动。
