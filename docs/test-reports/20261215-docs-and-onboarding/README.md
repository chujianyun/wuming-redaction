# 文档与新手引导同步更新测试报告（v0.3.8）

- **日期**：2026-12-15
- **目标版本**：`v0.3.8`
- **范围**：应用内 5 步聚光灯新手引导（`src/App.tsx`、`src/components/OnboardingTour.tsx`）、10 秒原理演练（`src/components/WalkthroughModal.tsx`）、仓库 `README.md`、官网首页与 4 篇使用文档（`/docs/`、`/docs/features/`、`/docs/privacy/`、`/docs/faq/`）及版本发布页（`/releases/`）。

## 自动化测试结果

| 测试项 | 命令 | 结果 |
| :--- | :--- | :--- |
| 前端类型检查与生产构建 | `pnpm typecheck && pnpm build` | PASS |
| Rust 后端单测与集成测试 | `cargo test --manifest-path src-tauri/Cargo.toml` | PASS（全部通过） |
| 全量 E2E 回归（37 项） | `pnpm test:e2e` | PASS（37/37，0 console/page error） |
| 新手引导与文档专项验证 | `node e2e/verify-docs-and-onboarding.mjs` | PASS（0 console/page error） |

## 验证要点

1. **5 步聚光灯新手引导**：
   - 覆盖最新格式（Word `.docx/.doc`、WPS `.wps/.et`、Excel `.xlsx/.xls`、文字版 PDF、右键加入队列）、逐项规则与项目 Profile、左右同步滚动与原文同色标记、黄底「待确认」提示、超链接/文本框/Word 修订文字导出与「已脱敏文件」、批量还原与「剪贴板速脱」。
   - 新增键盘 `ArrowRight` / `ArrowLeft` 翻步，与 `Escape` 退出配合流畅；`WalkthroughModal` 同步支持 `ArrowRight` / `ArrowLeft` 翻步。
   - 重看引导时自动收起所有其他弹窗并切回「批量脱敏」页；深浅色主题下聚光灯与卡片均不重叠、不溢出视口。
2. **官网文档与 README**：
   - `/docs/`、`/docs/features/`、`/docs/privacy/`、`/docs/faq/`、`/releases/` 均返回 200、无横向溢出、无控制台错误。
   - 修正安全白盒入口位置（顶部状态栏 → 底部状态栏）及工作区名称（「词库管理」→「词库与白名单」），补齐隐藏文字净化、同步滚动、同色标记、待确认提示与「已脱敏文件」说明。

## 验收截图

### 1. 新手引导第 1 步（浅色模式）
![新手引导第 1 步](01-onboarding-step1-light.png)

### 2. 新手引导第 3 步（浅色模式）
![新手引导第 3 步](02-onboarding-step3-light.png)

### 3. 新手引导第 5 步（浅色与深色居中顶栏）
![新手引导第 5 步浅色](03-onboarding-step5-light.png)
![新手引导第 5 步深色](04-onboarding-step5-dark.png)

### 4. 官网文档（核心功能指南 & 常见问题）
![核心功能指南](05-docs-features.png)
![常见问题](06-docs-faq.png)
