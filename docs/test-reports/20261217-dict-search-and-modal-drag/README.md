# 词库顶栏融合搜索与弹窗拖选防误关测试报告（v0.3.30）

- **测试日期**：2026-12-17
- **对应反馈**：管理中台 `#9`（词库改进）、`#10`（剪贴板极速脱敏 / 问题反馈 / 联系方式弹窗拖选文字左滑松手消失）
- **验证脚本**：
  - 新增专项脚本：[e2e/verify-dict-search-and-modal-drag.mjs](../../../e2e/verify-dict-search-and-modal-drag.mjs)
  - 回归验证脚本：`verify-dict-safety.mjs`、`verify-large-dict.mjs`、`verify-feedback-offline.mjs`
- **构建校验**：`pnpm typecheck` 与 `pnpm build` 全部通过，页面运行零报错（`pageerror = []`）。

---

## 一、核心验证结论

| 序号 | 验收项 | 结果 | 证据截图 |
| :---: | :--- | :---: | :--- |
| 1 | 词库「搜索词条...」上移至 `.dict-pane-header` 中间空白槽位，不与标题或右侧按钮重叠；下方 `.dict-toolbar` 严格单行（高度 `40px`，零残留 `<input>`） | **PASS** | `01-dict-header-search-1320.png` |
| 2 | 顶栏搜索框实时筛选词条，输入后显示 `×` 一键清空按钮并支持 `Esc` 快捷清空；切入「文本模式」自动隐藏搜索框，返回列表模式自动恢复 | **PASS** | `02-dict-header-search-filtered.png` |
| 3 | `1040×760` 窄窗下徽章自动精简为「✓ 已保存」、搜索框弹性收缩至 `182px`，顶栏三段零重叠、零溢出 | **PASS** | `03-dict-header-search-narrow-1040.png` |
| 4 | 剪贴板速脱弹窗内从右往左按住鼠标左键拖选文字并滑出左边界松手，弹窗保持打开且文本完整保留；直接轻点遮罩空白仍正常关闭 | **PASS** | `04-quick-clipboard-after-drag-out.png` |
| 5 | 问题反馈弹窗的「问题描述」框与「联系方式」框从右往左拖选滑出左边界松手，弹窗均保持打开且内容保留；直接轻点遮罩空白正常关闭 | **PASS** | `05-feedback-modal-after-drag-out.png` |
| 6 | 联系我们弹窗、偏好设置弹窗及底部「本地安全白盒」浮层内拖选文字滑出边界松手，均保持打开不误关；直接轻点外部仍正常关闭 | **PASS** | `06-contact-modal-after-drag-out.png` |
| 7 | 既有词库安全删除、20,000 条大词库分页搜索与纯离线反馈拦截 E2E 全量回归 | **PASS** | 全绿通过 |

---

## 二、测试截图证据

### 1. 词库顶栏融合搜索（1320×871，下方筛选栏收紧为单行）
![词库顶栏融合搜索 1320px](./01-dict-header-search-1320.png)

### 2. 搜索筛选态（内嵌 × 一键清空 + 按需显示「删除当前筛选」）
![词库顶栏搜索筛选态](./02-dict-header-search-filtered.png)

### 3. 窄窗自适应（1040×760，顶栏三段零重叠无溢出）
![词库顶栏 1040px 窄窗适配](./03-dict-header-search-narrow-1040.png)

### 4. 剪贴板速脱弹窗：从右往左拖选滑出左边界松手后保持打开
![剪贴板速脱弹窗拖选不消失](./04-quick-clipboard-after-drag-out.png)

### 5. 问题反馈弹窗：问题描述框与联系方式框拖选滑出左边界松手后保持打开（可见 `"820"` 选中高亮）
![问题反馈弹窗拖选不消失](./05-feedback-modal-after-drag-out.png)

### 6. 联系我们弹窗：正文拖选滑出左边界松手后保持打开（可见说明文字选中高亮）
![联系我们弹窗拖选不消失](./06-contact-modal-after-drag-out.png)
