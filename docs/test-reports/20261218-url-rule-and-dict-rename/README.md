# 测试报告：网址纳入脱敏规则库与自定义必脱词库更名（v0.3.31）

- **日期**：2026-12-18
- **关联反馈**：管理中台 #11（将网址纳入脱敏规则库）、#12 / #13（「本单位必脱词库」更名为「自定义必脱词库」）
- **交互原型**：[url-rule-and-dict-rename-prototype.html](../../prototypes/url-rule-and-dict-rename-prototype.html)

## 一、核心变更范围

1. **网址与域名脱敏规则（双引擎同步）**
   - Rust 新增 `src-tauri/src/redactor/urls.rs`，前端镜像 `src/utils/urlRules.ts`。
   - 新增 `EntityCategory::Url`（占位符 `〔链01〕` / `【链01】`）与规则开关 `url`（默认开启），匹配 `https?://` / `ftps?://`、`www.` 网址及带端口/路径的受控域名，自动剥离尾部中英文标点与未配对括号（同时保留维基百科类配对括号）。
   - 升级 `domain`（占位符 `〔域01〕`）在保留 `.corp / .local / .internal` 内网域名的基础上覆盖受控公网常用 TLD 裸域名，主动排除代码与文档文件扩展名（`.json`、`.rs`、`.js`、`.py`、`.md`、`.zip`、`.docx` 等）及版本号（`v0.3.31`）。
   - 跨规则隔离：关闭 `email` 时邮箱主机不被裸域名规则误拆；关闭 `url` 时公网完整 URL 不被裸域名规则剥成半截残废链接；Office 文档（`.docx` / `.xlsx` / `.pptx`）隐藏外部超链接同步脱敏与无损还原。
   - 规则栏第 7 组「技术内网 3/3」升级为 **「网址技术 4/4」**，并增加菜单内「当前效果」实时白盒预览。
2. **词库名称统一更名**
   - 词库页面主标题、收纳 Toast、官网功能介绍及 `GLOSSARY.md` 统一由「本单位必脱词库」更名为 **「自定义必脱词库」**。

## 二、自动化测试结果

| 测试套件 | 命令 | 结果 |
|---|---|---|
| Rust 单元与集成测试（含 `urls.rs`、`core_engine.rs`、`format_adapters.rs` 等全量 137 项） | `cargo test -- --test-threads=1` | **137 passed / 0 failed** |
| TypeScript 类型检查与生产构建 | `pnpm build` | **通过（0 错误）** |
| 本次专项 Playwright E2E（网址/域名/防误报/防串台/词库更名/1060px 深色单行） | `node e2e/verify-url-rule-and-dict-rename.mjs` | **6/6 PASS** |
| 词库顶栏搜索与全弹窗防拖出回归 | `node e2e/verify-dict-search-and-modal-drag.mjs` | **ALL PASSED** |

## 三、真实界面验收截图

### 1. 「网址技术 4/4」菜单、白盒实时预览与全量网址/域名脱敏效果

- 完整 `https://`、`www.`、带路径裸域名整条脱敏为 `〔链01〕`～`〔链05〕`（含日期/长数字不碎裂，外层括号与句号不吞）。
- 裸域名 `oa.chuxiong.gov.cn` 与内网 `git.finance.corp` 脱敏为 `〔域01〕`、`〔域02〕`。
- 附件名 `汇报材料.docx`、`config.json`、`main.rs`、`Node.js`、`archive.zip` 与版本 `v0.3.31` **0 误报**。

![网址技术 4/4 菜单与预览效果](./01-url-rule-menu-and-preview.png)

### 2. 关闭「网址链接」但保持「域名」开启时的防破坏验证

- 取消勾选「网址链接」后，分组指示器同步变为 `3/4`（半选态），菜单底部「当前效果」实时更新为 `https://oa.cxz.gov.cn/a ｜ 〔域01〕 ｜ 〔网01〕 ｜ 〔密01〕`。
- 公网 URL `https://github.com/chujianyun/wuming-redaction`、`www.cxz.gov.cn/zwgk` 完整保留，未被域名规则拆成残废链接；独立裸域名与内网域名仍正常脱敏。

![关闭网址链接保留域名脱敏](./02-url-off-domain-on.png)

### 3. 词库页更名为「自定义必脱词库」

- 标题已更新为「自定义必脱词库」（与原 7 字等宽），与「✓ 已自动保存」、顶栏搜索框及右侧「永不脱敏白名单」对齐无位移。

![自定义必脱词库页面](./03-dict-renamed.png)

### 4. 1060px 最小窗口与深色模式下规则栏严格单行

- 在 `1060x760` 深色模式下，规则栏保持 1 行（`rows=1, height < 50px`），菜单与白盒预览在深色主题下清晰可读。

![1060px 深色模式单行规则栏](./04-dark-1060-single-row.png)
