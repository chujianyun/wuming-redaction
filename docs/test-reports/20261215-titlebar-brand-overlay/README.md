# 顶部栏品牌回归与原生标题栏去重测试报告

- **日期**：2026-12-15
- **分支**：`feat/titlebar-brand-overlay`（未合并到 `main`）
- **变更内容**：
  1. **macOS 原生标题栏融合去重**：在 `src-tauri/tauri.conf.json` 中启用 `titleBarStyle: "Overlay"`、`hiddenTitle: true` 与 `trafficLightPosition`，去除窗口最顶部重复的原生标题文字，同时在 `src-tauri/capabilities/default.json` 补充 `core:window:allow-start-dragging` 以支持顶部栏拖动。
  2. **品牌标识回归工具栏左侧**：在 `<header className="titlebar">` 左侧恢复 22px 应用图标与「悟鸣文档脱敏专家」标题；在 macOS Tauri 环境下自动预留左侧 80px 红绿灯安全区。
  3. **右侧功能区重新分组**：将「剪贴板速脱」「已脱敏文件」移回顶部栏右侧，并用发丝线分隔符与「引导 / 用户群 / 设置」区分；默认宽度（1320px）下主功能切换严格居中，窄窗（≤1240px 至最小宽度 1060px）下自动切换弹性间距避免拥挤或裁切。
  4. **新手引导文案同步**：更新第 4、5 步引导中的按钮位置描述（左上角 → 右上角）。

## 自动化验证结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 前端编译 | `pnpm build` | PASS |
| 顶部栏布局与居中对称验收（1320px 浅/深色、1060px 最小宽） | `node e2e/verify-titlebar-layout.mjs` | PASS（1320px 居中误差 `0.0px`，无碰撞裁切） |
| 导出目录与「已脱敏文件」入口验收 | `node e2e/verify-export-dir.mjs` | PASS |
| 新手引导与文档校验 | `node e2e/verify-docs-and-onboarding.mjs` | PASS |

## 截图预览

### 1. 默认宽度 1320×800（浅色模式）
![浅色模式](./01-layout-light.png)

### 2. 默认宽度 1320×800（深色模式）
![深色模式](./02-layout-dark.png)

### 3. 最小宽度 1060×680（浅色模式）
![最小宽度](./03-layout-min-width.png)

### 4. macOS 原生融合标题栏实机截图（Overlay + hiddenTitle）
![macOS 原生窗口](./04-macos-native-window.png)
