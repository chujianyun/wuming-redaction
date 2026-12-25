# 悟鸣文档脱敏专家 v0.3.64 测试报告（反馈 #79 / #80 / #81 / #82）

- **测试日期**：2026-12-26
- **分支 / 版本**：`chujianyun/redaction-feedback-20261225` → `v0.3.64`
- **对应反馈**：
  - `#79` / `#81`：批量脱敏页「金额缩放」浮层示例区展示 2 条导致冗余和异常折行
  - `#80`：设置页「金额缩放」在自动倍率模式下同时露出自定义倍率输入框（如上方 ×0.63 与下方 ×1.5 冲突），与主界面浮层心智不统一
  - `#82`：仿真替换 + 保留后缀模式下，基层村社（如 `永仁县永定镇电子村委会`）与多级复合地址（如 `大洋市彝海街道团山路198号龙和小区`）丢失区划层级、道路后缀或未逐级保真
- **实测环境**：ego-browser Chromium（独立任务空间 `redaction-feedback-79-80-81-82-e2e` 全量交互断言） + `1283×809` @ `2x DPR` 高清视觉截图归档

---

## 一、功能点交付清单（方案 B 全量实现）

| 编号 | 反馈问题 | 核心改动文件 | 交付效果 |
| --- | --- | --- | --- |
| `#79` / `#81` | 脱敏页金额缩放浮层 2 条示例冗余且折行 | `src/components/AmountScaleControl.tsx`、`src/components/RedactView.tsx`、`src/styles/app.css` | 统一抽象 `AmountScaleControl`，浮层严格只展示 1 条示例（`本文示例：4850.5 ×1.33 → 6451.2`），启用 `flex-wrap: nowrap; white-space: nowrap;` 实测单行高 `17px` 零折行，附简洁还原说明 |
| `#80` | 设置页与浮层交互割裂、自动模式下出现上下倍率矛盾 | `src/components/AmountScaleControl.tsx`、`src/components/Modals.tsx` | 设置 →「脱敏与还原」→「金额缩放」与主界面浮层共用同一分段组件（`自动倍率` / `自定义倍率`）；自动模式仅展示当前自动倍率与「换一个」，不渲染自定义输入框；切自定义并应用（如 `×1.37`）后主界面角标实时双向同步 |
| `#82` | 仿真替换 + 保留后缀下多级复合地址与基层村社逐级保真 | `src-tauri/src/redactor/synthetic.rs`、`src/utils/synthetic.ts`、`src-tauri/src/redactor/public_org.rs`、`src/utils/publicOrgRules.ts`、`src-tauri/src/redactor/regions.rs`、`src/utils/regionRules.ts` | Rust 与 TS 1:1 实现通用 4 段式地址/基层村社分解器（行政区划链 + 道路/门牌 + 住宅/楼宇 + 栋/单元/室），保障同文档区划与小区共指一致；修复 `public_org.rs` 中 `collect_grassroots_proposals` 锚点边界与 `trim_grassroots_lead` 防御性切片守卫；修复 `regions.rs` / `regionRules.ts` 避免将 `杭州`+`市` 等地名误切；关闭「保留后缀」走强隐匿，仿真还原 100% 无损 |
| 回归保护 | `#78` 企业/分公司/银行/高校、`#71` 党政机构、日期与金额 | `src-tauri/tests/core_engine.rs`、`e2e/verify-feedback-79-80-81-82.mjs` | 全量 Rust 单测/集成测试与近期反馈 E2E 回归全部零失败 |

---

## 二、自动化测试与构建验证摘要

| 测试 / 检查项 | 执行命令 | 结果 |
| --- | --- | --- |
| Rust 单元测试（库单测） | `cd src-tauri && cargo test` | **PASS**（`120 passed; 0 failed`，含原 panic 用例 `covers_feedback_64_compound_addresses_residential_suffix_and_lossless_restore`） |
| Rust 全量集成测试 | `cd src-tauri && cargo test` | **PASS**（共 `186 passed; 0 failed`，含 `core_engine` 24/24 新增 `feedback_82_multilevel_address_and_grassroots_synthetic_fidelity`、`suspects` 6/6、`rule_switches` 5/5、`rules_dates` 9/9、`rules_doc_no_and_amount` 9/9、`ai_collab_enhancement` 9/9、`systematic_bugfixes` 12/12、`security_hardening` 5/5、`updater` 9/9 等，总计 **306/306** 全绿） |
| TypeScript 类型检查 | `pnpm typecheck` | **PASS**（0 错误） |
| Vite 生产构建 | `pnpm build` | **PASS**（514ms，0 错误） |
| 本次需求端到端校验 | `node e2e/verify-feedback-79-80-81-82.mjs` | **PASS**（全部断言通过，console/pageerror 为空） |
| 近期核心回归 E2E | `verify-feedback-76-77.mjs` / `verify-feedback-71.mjs` / `verify-feedback-68-69-70.mjs` / `verify-feedback-63-64.mjs` / `verify-suspects.mjs` 共享用例段 | **PASS**（全部通过，共享用例 14 提示 / 38 自动脱敏 / 40 不提示全通过） |
| ego-browser 实测验收 | 任务空间 `redaction-feedback-79-80-81-82-e2e` | **PASS**（全部 6 项交互断言与还原校验通过） |

---

## 三、可视化验收截图清单

### 1. 批量脱敏页「金额缩放」浮层（自动倍率 + 换一个 + 单条单行不折行）
- 浮层仅渲染 1 条实时示例（`本文示例：4850.5 ×1.33 → 6451.2`），行高 `17px` 严格单行不折行，不再泄露第 2 条金额；
- 点击「换一个」后角标实时更新（`×1.33` → `×1.37`），切换至「自定义倍率」同样保持单行无折行。

![批量脱敏页金额缩放浮层](01-amount-scale-popover-auto.png)

### 2. 设置 →「脱敏与还原」→「金额缩放」卡片（自动倍率模式）
- 与主界面浮层复用 `AmountScaleControl` 分段控件，自动模式下仅显示「当前自动倍率：×1.37」与「换一个」，彻底消除此前自动模式同时出现自定义输入框（上下数值冲突）的问题；
- 下方白盒示例同步展示单条 `示例：4850.5万元 ×1.37 → 6645.2万元（还原回原值）`。

![设置页金额缩放自动倍率模式](02-settings-amount-scale-auto.png)

### 3. 设置页切换「自定义倍率」并应用 `×1.37`，与主界面角标实时同步
- 切换「自定义倍率」后输入 `1.37` 并点击「应用」，顶部弹出 `已设置金额缩放倍率（×1.37）`，快捷预设 `×1.37` 高亮；
- 背景主界面工具栏角标同步更新为 `•×1.37`，关闭弹窗后立即生效于全部金额。

![设置页自定义倍率应用与同步](03-settings-amount-scale-custom.png)

### 4. 脱敏预览区「仿真替换 + 保留后缀」真实展示（`#82` + `#78` + 日期 + 金额）
- 日期与金额：`2026年12月25日` → `2027年01月05日`，`4850.5万元` / `2910.3万元` 按 `×1.37` 缩放为 `6645.2万元` / `3987.1万元`；
- 基层村社：`永仁县永定镇电子村委会` → `翠竹县兰溪镇青桐村委会`（完整保留 `XX县XX镇XX村委会`）；
- 复合地址：`大洋市彝海街道团山路198号龙和小区` → `锦绣市北辰街道清风路252号景澜小区`（完整保留 `市/街道/路/号/小区` 且门牌号 `198` 已脱敏为 `252`）；
- 同文档共指与 5 级村社：`永仁县` 始终映射为 `翠竹县`、`大洋市` 映射为 `锦绣市`、`龙和小区` 映射为 `景澜小区`、`龙和小区居委会` 映射为 `景澜小区居委会`；`云南省楚雄彝族自治州永仁县莲池乡大把关村民委员会` → `枫林省碧水自治州翠竹县银杏乡白桦村民委员会`；
- 扩展 4 段地址：`浙江省杭州市西湖区文三路388号翠湖花园3栋2单元501室` → `晨露省烟波市霜林区弘文路466号栖云花园4栋3单元307室`，独立行 `翠湖花园3栋2单元501室` → `栖云花园4栋3单元307室` 完全共指一致；
- `#78` 回归：`中国人民健康保险股份有限公司云南分公司` → `启明智联股份有限公司霁月分公司`、`招商银行杭州西湖支行` → `远景华创银行岚烟支行`、`浙江大学` → `秋岚大学`。

![仿真替换多级地址与回归验证](04-synthetic-address-and-regression.png)

### 5. 关闭「保留后缀」切入强隐匿模式
- 取消勾选「保留后缀」后，顶部提示切换强隐匿，全部村社与复合地址隐去层级和具体后缀（`青桐单位`、`青松路101号`、`翠竹地区`、`兰溪地区`、`明湖大道208号`、`霜枫单位` 等）。

![关闭保留后缀强隐匿模式](05-keep-suffix-off-strict.png)

### 6. 批量还原 100% 无损验证
- 将仿真替换结果粘贴至「批量还原」页面，顶部提示「【仿真还原模式】共 1 份文档：已精准还原 15 处，全部零残留，可放心批量发稿」，还原终稿与原文字节级 100% 一致。

![批量还原无损验证](06-lossless-restore.png)
