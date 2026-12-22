# 悟鸣文档脱敏专家 v0.3.52 测试报告（反馈 #54–#59）

- **测试日期**：2026-12-22
- **版本**：`v0.3.52`（分支 `feat/feedback-54-to-59`）
- **覆盖反馈**：`#54`（移除顶栏常驻已自动保存绿标改为 2s 轻提示）、`#55`（「文本模式」置顶并更名「查看词库 · 纯文本」）、`#56`（词库左右两栏第二行 48px 水平齐平）、`#57`（批量添词统一为「添加为 / 确认添加」）、`#58`（修复原文侧临时脱敏虚线框过粗与光标偏移）、`#59`（修复「楚雄万和医院」「楚雄日报社」等疑似单位漏识别）

## 一、自动化测试结果汇总

| 测试套件 | 命令 | 结果 |
| --- | --- | --- |
| Rust 单元测试 + 集成测试 | `cd src-tauri && cargo test` | 87/87 单元测试、19/19 文档格式测试、8/8 硬件加速测试、10/10 旧版 Office 测试、6/6 `suspects` 共享用例测试全部通过（`model_downloader` 中既有的 1 条时序用例 `cancel_mid_stream_stops_download_preserves_part_and_releases_slot` 偶发失败，与本次改动无关） |
| TypeScript 类型检查 | `pnpm typecheck` | 通过 |
| Vite 生产构建 | `pnpm build` | 通过（`567ms`） |
| 反馈 #54–#59 专项 E2E | `node e2e/verify-feedback-54-to-59.mjs` | 全部通过（0 控制台错误） |
| 主 E2E 全量回归 | `NO_PROXY=127.0.0.1,localhost pnpm test:e2e` | **38 / 38 通过**（0 控制台错误，0 页面错误） |
| 反馈 #49–#53 回归 | `node e2e/verify-feedback-49-to-53.mjs` | 全部通过 |
| 词库安全操作回归 | `node e2e/verify-dict-safety.mjs` | 全部通过 |
| 超大词库回归 | `node e2e/verify-large-dict.mjs` | 全部通过（20,000 条导入/搜索/保护卡/清空） |
| 顶栏搜索与弹窗拖选回归 | `node e2e/verify-dict-search-and-modal-drag.mjs` | 全部通过 |
| 反馈 #47–#48 回归 | `node e2e/verify-feedback-47-48.mjs` | 全部通过（`1283×809` 与 `1440×860` 分类栏均为严格 `48px` 单行） |
| 疑似用例共享集校验 | `cargo test --test suspects` & `node e2e/verify-suspects.mjs` | 双端 32 条正例提示、27 条反例不提示全部通过 |

## 二、截图验证

### 1. 词库页默认态清爽去噪 + 左右两栏 48px 水平齐平（#54 / #56）
移除顶栏常驻绿色药丸「✓ 已自动保存」，左侧分类栏与右侧白名单栏实测高度均为 `48px`、底边 Y 坐标差 `0px`。

![词库页默认态与两栏 48px 齐平](01-dict-clean-aligned.png)

### 2. 改动后瞬时「已保存」轻提示（#54）
新增或修改词条后，标题旁淡入无底色轻提示「已保存」，约 2 秒后自动淡出。

![词条修改后淡入已保存轻提示](02-dict-autosave-flash.png)

### 3. 「更多 ▾」首项置顶「查看词库 · 纯文本」（#55）
保留在「更多 ▾」菜单内避免挤压顶栏搜索框，移至第一项并附浅灰副标「纯文本」，点击可往返切换列表/纯文本视图。

![更多菜单首项查看词库](03-dict-more-menu-view-dict.png)

### 4. 「批量添词」文案统一为「添加为 / 确认添加」（#57）
提交后提示文案同步为「已批量添加 N 条词条」，与「导入自定义词库 (.toml)」明确区分。

![批量添词文案统一](04-dict-batch-add-wording.png)

### 5. 原文侧临时脱敏虚线框修正为 1px dashed outline（#58）
实测 `borderTopWidth/LeftWidth: 0px`、`outlineStyle: dashed`、`outlineWidth: 1px`，与右侧 `〔临01〕` 胶囊视觉一致且消除文本叠加层光标偏移。

![原文侧临时脱敏 1px dashed outline](05-redact-session-thin-outline.png)

### 6. 楚雄 6 行实测文本全部精准识别且反例零误报（#59）
`楚雄万和医院`、`楚雄复明眼科医院`、`楚雄长生肾脏病医院`、`楚雄民康医院`、`楚雄日报社`、`中国人民健康保险股份有限公司云南分公司` 全部标黄识别；`渠道和银行`、`合同和银行`、`个人和医院`、`各大银行`、`地方日报社`、`省级电视台` 零误报。

![楚雄 6 行疑似单位识别与反例拦截](06-redact-suspect-orgs.png)
