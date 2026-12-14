# 隐藏文字泄漏修复与顶部栏居中布局测试报告

2026-12-15，v0.3.7，macOS（Apple Silicon）。

## 改动范围

1. **Excel 文本框 / 形状文字脱敏与还原**：`src-tauri/src/formats/xlsx.rs` 支持读取并转换 `xl/drawings/*.xml` 中的 `<a:p>` / `<a:t>`，在原文末尾以「文本框：」标明来源，支持跨 run 拼接替换且不向 DrawingML `<a:t>` 添加非法 `xml:space` 属性。
2. **Word 已删除修订文字脱敏与还原**：`src-tauri/src/formats/docx.rs` 支持读取并转换 `<w:del>` 里的 `<w:delText>`，在原文末尾以「已删除的修订：」标明来源，并与相邻 `<w:t>` 严格隔离分组，不破坏原文与修订的边界和位置顺序。
3. **顶部栏居中对称布局**：`src/App.tsx`、`src/styles/app.css` 采用三栏网格（`minmax(0, 1fr) auto minmax(0, 1fr)`），将「批量脱敏」「批量还原」「词库与白名单」居中，左侧放置「剪贴板速脱」「已脱敏文件」，右侧放置「引导」「用户群 / 联系我们」「设置」。
4. **分支合入核对**：确认今晚的 `feat/open-redacted-folder`（v0.3.6）与 `feat/suspect-hints` 均已合入 `main`。

## 自动测试与验收结果

| 检查项 | 方式 | 结果 |
| --- | --- | --- |
| Rust 全量测试 | `cargo test --manifest-path src-tauri/Cargo.toml`（108 项，含新增 2 项隐藏文字往返测试） | 通过（108 passed, 0 failed） |
| 前端编译与类型检查 | `npm run build`（`tsc && vite build`） | 通过 |
| 顶部栏居中与最小窗口门禁 | `node e2e/verify-titlebar-layout.mjs`（1320×800 浅色/深色、1060×680 浅色，居中偏差 0.0px，无重叠/裁切） | 通过 |
| 规则开关回归 | `node e2e/verify-rule-switches.mjs` | 通过 |
| 多端构建与本机安装 | `./scripts/deploy-site.sh --build-all --dry-run`（macOS ARM64 19.15 MB、Windows x64 20.26 MB、Windows ARM64 19.16 MB；Intel Mac 因 `ort-sys` 无预编译库按预期跳过）；已安装至 `/Applications/悟鸣文档脱敏专家.app`（`codesign` adhoc linker-signed，与旧安装基线一致） | 通过 |
| 实机启动与界面验收 | `open "/Applications/悟鸣文档脱敏专家.app"`，进程 `/Applications/悟鸣文档脱敏专家.app/Contents/MacOS/wuming-redaction`（PID `48131`，窗口 `WID=27727`）正常运行；受终端无屏幕录制权限限制，桌面窗口直接截屏不可用，界面视觉门禁由 Playwright 真实渲染截图覆盖 | 进程与窗口通过（桌面截屏受系统权限限制） |

## 界面截图

浅色模式（1320×800，主导航居中、左右按钮对称平衡）：

![浅色模式](01-layout-light.png)

深色模式（1320×800）：

![深色模式](02-layout-dark.png)

最小窗口宽度（1060×680，无裁切、无重叠）：

![最小窗口](03-layout-min-width.png)

## 已知限制与未核实项

- Excel 中以数字存储的金额和日期仍不处理；Windows 安装包仅验证交叉编译，未在真机运行；本机未安装 Microsoft Excel。
- 其他未在本期范围内的隐藏位置线索（未实测）：图表文字 `xl/charts`、`xl/threadedComments` 与 `xl/persons`、Excel 页眉页脚、`docProps/custom.xml`、图片替代文字 `descr`、Excel 批注（导出会替换但读取阶段未展示）。
