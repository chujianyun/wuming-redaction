# 文件拖入解压特效测试报告（v0.3.50）

- **日期**：2026-12-22
- **分支**：`feat/drop-effects`
- **设计原则**：传递「原件无损 + 敏感词隐身 / 受保护」的安全心智（已移除易引发误解的碎纸机样式），纯 Canvas 2D 顶层绘制（`pointer-events: none`）、待机零占用、松手即止不阻塞操作、自动遵循系统 `prefers-reduced-motion`。

## 改动摘要

1. **后端设置持久化（`src-tauri/src/domain.rs`、`src-tauri/src/settings.rs`）**
   - 新增 `DropEffectStyle` 枚举（`kebab-case` 序列化），按贴合度排序共 9 款：`redact-swipe`（默认）、`vault-shield`、`privacy-scan`、`ink-stamp`、`ink-ripple`、`magnetic-vortex`、`bubble-pop`、`mechanical-caps`、`paper-confetti`。
   - `AppSettings` 新增 `drop_effect_enabled`（默认 `true`）、`drop_effect_style`（默认 `redact-swipe`）、`drop_effect_sound_enabled`（默认 `false`），兼容旧版 `settings.json` 缺省值。
   - 补齐旧版默认反序列化与原子保存往返单元测试。
2. **前端引擎与顶层画布（`src/utils/dropEffects.ts`、`src/components/DropEffectOverlay.tsx`）**
   - 零依赖纯 Canvas 2D 高分屏（`dpr <= 2`）动画引擎，覆盖 9 款样式的悬停态（Hover）与松手态（Drop），无动画时自动停止 `requestAnimationFrame`。
   - 懒加载 Web Audio API 轻量合成微音效（默认关闭）。
   - `DropEffectOverlay` 通过 `pointer-events: none` 挂载于窗口顶层，自动触发 `.dropzone` 轻回弹反馈，并遵循系统「减弱动态效果」。
3. **拖拽坐标与多端接线（`src/api.ts`、`src/App.tsx`、`src/components/RedactView.tsx`、`src/components/RestoreView.tsx`）**
   - 升级 `listenTauriFileDrop` 透出 `payload.position` 并按 `devicePixelRatio` 换算为逻辑坐标；浏览器预览模式同步监听 HTML5 `dragenter/dragover/dragleave/drop`，在「批量脱敏」与「批量还原」投放区均支持真实落点触发。
4. **偏好设置 UI（`src/components/Modals.tsx`、`src/styles/app.css`）**
   - 在「偏好设置 → 通用与关于」的「外观主题」下方新增「文件拖入特效」区块：总开关、3×3 样式选择器（按贴合度排序，首位「脱敏划抹」标 `推荐`）、内嵌实时预览条（支持「试播当前样式」「批量 5 份」）及「微音效反馈」可选开关（默认关闭）。
   - 完整适配浅色 / 深色双主题，无溢出、无裁切。

## 自动化验证结果

| 命令 / 用例 | 结果 | 说明 |
| --- | --- | --- |
| `pnpm typecheck && pnpm build` | PASS | 零 TypeScript / Vite 错误，产物构建正常（`index-ByC_45Id.js` 789.48 kB） |
| `cd src-tauri && cargo test --lib` | PASS | 80 passed, 0 failed（含新增 `drop_effect_*` 默认值与原子读写往返测试） |
| `node e2e/verify-drop-effects.mjs` | PASS | 覆盖 5 大场景与 6 张截图（默认 9 项顺序校验、无碎纸机残留、浅/深双主题试播与持久化、脱敏/还原投放区触发、关闭态拦截与持久化），零控制台/页面错误 |
| `node e2e/verify-feedback-47-48.mjs` | PASS | 回归通过 #47/#48 全部视口与断言 |

## 实测截图

### 1. 偏好设置 → 通用与关于（浅色模式 + 默认「脱敏划抹」实时试播）
![偏好设置浅色模式与脱敏划抹试播](01-settings-general-light.png)

### 2. 偏好设置 → 通用与关于（深色模式 + 「护盾落锁」实时试播）
![偏好设置深色模式与护盾落锁试播](02-settings-dark-preview.png)

### 3. 批量脱敏投放区拖入触发「脱敏划抹」
![批量脱敏脱敏划抹](03-redact-drop-swipe.png)

### 4. 批量脱敏投放区拖入触发「护盾落锁」
![批量脱敏护盾落锁](04-redact-drop-shield.png)

### 5. 批量还原投放区拖入触发「护盾落锁」
![批量还原护盾落锁](05-restore-drop-effect.png)

### 6. 关闭「文件拖入特效」后界面置灰且拖入不再触发画布动效
![关闭特效态](06-settings-disabled-state.png)
