# 测试报告：反馈 #40 & #41（v0.3.44）

- **日期**：2026-12-21
- **分支**：`feat/feedback-40-41`（发布版本 `v0.3.44`）
- **关联反馈**：
  - `#40`（v0.3.43，`cxysg@126.com`，`redact` 页）：划词选中 `10000` 点「仅本次」后生成 `〔词01〕`，希望改为 `{临01}` 与自定义词区分开；且截图底行 `楚雄州医疗保障局 电话号码 08883152688` 中的无连字符固话未自动脱敏。
  - `#41`（v0.3.43，`cxysg@126.com`，`dict` 页）：词库页「批量粘贴导入」下拉里只有旧 8 项，没有「电话号码」选项。

## 一、核心改动验证

1. **「仅本次」临时占位符 `〔临01〕` 与视觉区分（#40）**
   - 保持全软件统一的 `〔〕 / 【】` 括号体系（未引入 `{}` 第三套括号），将通用划词「仅本次」改用 `〔临01〕` / `【临01】`；命中日期/金额或待确认项时保留 `〔日〕 / 〔金〕 / 〔企〕` 语义。
   - 新增系统保留代号校验 `RESERVED_SYSTEM_TAG_CODES`（含 `临`、`年`），在设置 → 脱敏与还原 → 自定义脱敏标签与 `normalizeCustomTags` 中同步拦截冲突。
   - 预览区、原文底色与 Token Inspector 对所有仅本次会话胶囊统一叠加虚线边框样式 `.source-session`（兼容浅色 / 深色模式），一眼区分永久词库实线蓝底 `〔词01〕`。
   - 点击 `〔临01〕` →「加入词库…」默认分类自动回落为 `词`（专词/其他）；还原引擎 `restore.rs` 同步支持 `〔临01〕` / `【临01】` / `〔临1〕` / `[Temp 01]` 精确与模糊还原。
2. **标签引导的无连字符/空格分隔固话自动识别（#40 附带根因）**
   - 在 Rust 引擎 `src-tauri/src/redactor/rules.rs` 与前端预览镜像 `src/api.ts` 中新增 `cn_phone_labelled` / `cn_phone_en_labelled` 规则。
   - 仅当紧跟 `电话号码 / 联系电话 / 办公电话 / 座机 / 固话 / 传真 / 热线 / Tel / Phone / Fax` 等明确标签后，才匹配无连字符或空格分隔的固话与 400/800 热线（如 `电话号码 08883152688` → `〔号01〕`）；无标签编号（如 `合同编号 08883152688`）及超长数字串均不误杀。
3. **词库 19 类统一同步与克制筛选栏（#41）**
   - 移除 `src/components/DictView.tsx` 硬编码的旧 8 项 `BUILTIN_CAT_OPTIONS`，单条添加下拉、批量粘贴「导入为」下拉与行内改类浮层全部统一接入 `ADD_DICT_CAT_OPTIONS`（19 项常规分类）+ 自定义标签分组（并兼容历史 `日 / 金` 回显），输入 placeholder 随所选分类联动。
   - 顶部 `.filter-pills` 采用「核心常驻 + 动态浮现」策略：常驻 `全部` + 6 个高频核心类 + `专词/其他`（共 8 项）；其余 12 个扩展分类（如 `电话号码`、`域名`、`邮箱`）与自定义标签仅在词条数 > 0 或当前选中时自动浮现。
   - 补齐 `.cat-phone` 等分类徽章样式与分组标题 `.dict-cat-menu-group-label`。

## 二、自动化测试结果

| 测试项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript 类型检查 + Vite 生产构建 | `pnpm typecheck && pnpm build` | PASS |
| Rust 单元测试（含 `〔临01〕` 独立编号/还原、标签引导固话正反例） | `cargo test` | PASS（lib 75/75；集成测试全过；`model_downloader` 取消用例并发偶发超时单跑 PASS） |
| 反馈 #40 & #41 专项 E2E（5 场景截图） | `node e2e/verify-feedback-40-41.mjs` | PASS（5/5，0 console/page errors） |
| 反馈 #38 / #39 兼容回归 E2E | `node e2e/verify-feedback-38.mjs && node e2e/verify-feedback-39.mjs` | PASS（4/4 + 5/5，0 console/page errors） |
| 词库行内改类 E2E（已同步联动 placeholder） | `node e2e/verify-dict-category-edit.mjs` | PASS（4/4，0 console/page errors） |
| 主回归 E2E | `pnpm test:e2e` | PASS（38/38，0 console/page errors） |

## 三、测试截图

### 1. `〔临01〕` 虚线边框与永久词库 `〔词01〕` 实线独立编号，检视器显示「仅本次会话」
![临01与词01视觉区分及检视器](01-session-temp-lin01-vs-dict-term.png)

### 2. 日期/金额保留 `〔日01〕` / `〔金01〕` + 虚线边框；`电话号码 08883152688` 自动识别，裸编号不误杀
![语义保留与标签引导固话自动识别](02-session-semantic-and-labelled-phone.png)

### 3. 设置 → 自定义脱敏标签拦截保留代号「临」并给出明确提示
![自定义标签拦截临代号](03-custom-tag-reserved-lin.png)

### 4. 词库批量粘贴导入补齐「电话号码（号）」等 19 类分组，导入前筛选栏保持克制（8 项）
![批量导入19类与克制筛选栏](04-dict-batch-paste-19-cats.png)

### 5. 批量导入 4 条电话号码后动态浮现 `电话号码 (4)`，行内改类浮层弹出 19 类分组菜单
![导入电话号码后动态浮现与改类菜单](05-dict-batch-import-phone-dynamic-pill.png)
