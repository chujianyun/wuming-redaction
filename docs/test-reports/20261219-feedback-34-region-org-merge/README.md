# 反馈 #34 地域 + 紧随机关单位后缀可开关合并测试报告

- **日期**：2026-12-19
- **版本**：`v0.3.39`
- **关联反馈**：Admin Feedback `#34`（`v0.3.38` 截图反馈：`云南省楚雄彝族自治州永仁县莲池乡人民政府` 是否应合并为单位）
- **自动化验证**：
  - Rust 全量单测与集成测试（`cargo test`）：**228/228 全部通过**（21 个测试套，0 失败；含新增 `regions::tests::merges_region_org_suffixes_longest_first_and_respects_guards` 与 `feedback_34_region_org_suffix_merge_and_boundaries`）
  - 前端 TypeScript 编译与 Vite 打包（`pnpm build`）：**0 错误通过**
  - Playwright 端到端验证（`node e2e/verify-feedback-34-region-org-merge.mjs`）：**3/3 全部通过，0 控制台/运行时报错**

## 一、实现要点

1. **新增可开关跨层后置合并策略（默认关闭，向后兼容）**：
   - Rust 端（`domain.rs` / `regions.rs` / `engine.rs`）与前端镜像端（`types.ts` / `ruleSwitches.ts` / `regionRules.ts` / `api.ts`）同步新增 `region_merge_org_suffix` / `regionMergeOrgSuffix`，默认 `false`。
   - 紧接 `merge_adjacent_region_spans` 后置管线执行，覆盖正文与文件名脱敏；旧版 `settings.json` 缺省该字段时自动回退为 `false`。
2. **三组 119 项高置信度后缀白名单 + 可选尾部延伸**：
   - 内置核心党政与政权机关（23 项）、标准政府职能部门与基层机构（77 项）、群团与公共事业单位（19 项），按长度降序最长优先匹配，命中后允许继续延伸「办公厅 / 办公室」。
   - 刻意排除「公司 / 银行 / 医院 / 大学 / 中心」等宽泛词，防止误吞通用文本。
3. **严格守卫与全链路一致性**：
   - 仅在顶部「单位」规则开启时生效；跳过自定义标签代号（如 `〔城〕`）、无行政层级泛地域词（如 `华东`）、与后续已接受 span 重叠（如词库已单独收录 `昆明市人民政府 => 企`），并严格拦截白名单整词或后缀。
   - 升级为 `EntityCategory::Org` 时保留原 `MatchSource::Dict` 优先级，确保 `apply_mappings_safely` 导出 DOCX/XLSX/PPTX 时按最长匹配完整替换，且 `restore_document` 100% 无损还原。
4. **UI 变动**：
   - 「偏好设置 → 脱敏策略」紧挨「合并连续多级地域名」下方新增开关与动态白盒示例（含「单位」规则关闭时的暂停生效提示条）。
   - 规则栏「地域 2/2 ▾」下拉菜单底部新增轻量联动状态提示。

## 二、实测截图

### 1. 默认关闭态复现反馈 #34 全部 6 行（零回归）

`大理州人民政府` → `〔区02a〕人民政府`（保留词库别名关联），`云南省楚雄彝族自治州永仁县莲池乡人民政府` → `〔区04〕人民政府`（保留机构角色与同地域指代）。

![默认关闭态复现](./01-feedback-34-default-off.png)

### 2. 偏好设置 → 脱敏策略（浅色开启态 + 动态白盒示例）

![偏好设置浅色开启态](./02-settings-org-merge-light.png)

### 3. 偏好设置 → 脱敏策略（深色 + 「单位」规则关闭时的暂停生效提示）

![偏好设置深色暂停提示](./03-settings-org-merge-dark-paused.png)

### 4. 开启开关后的主界面预览

`大理州人民政府` → `〔企01〕`，第 5 行纯地域保持 `〔区03〕`，第 6 行 `云南省楚雄彝族自治州永仁县莲池乡人民政府` → `〔企02〕`。

![开启态主界面预览](./04-feedback-34-merged-on.png)

### 5. 边界矩阵验证（部门/延伸/弱后缀/顿号/自定义码/词库单位/泛地域）

![边界矩阵验证](./05-boundary-matrix-on.png)

### 6. 规则栏「地域 2/2 ▾」下拉菜单底部轻量联动提示

![地域下拉菜单轻量提示](./06-region-dropdown-hint.png)
