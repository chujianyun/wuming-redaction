# 反馈 #71 测试报告（党政委员会机构仿真结构保真与自治州地域一致，v0.3.60）

- **关联反馈**：管理中台 `#71`（`wuming-redaction v0.3.59` → `v0.3.60`）
- **修复方案**：方案 B（Single Source of Truth）
  - 识别层与仿真层共享 5 槽位结构解析（`public_org::parse_public_org_parts` ↔ `publicOrgRules.ts:parsePublicOrgParts`）
  - 全国 30 个民族自治州全简称统一规范键（`regions::canonical_region_atom_key` ↔ `regionRules.ts:canonicalRegionAtomKey`），保证同州全简称共享同一 fake region base，且不泄露民族名
  - 保留原法定前缀（`中国共产党` → `中国共产党`，`中共` → `中共`）
  - 同步补齐 `SYNTHETIC_ORG_SUFFIXES`（296 → 499 条）与 `KEPT_ORG_SUFFIXES`（135 → 244 条），覆盖 `TIER2_BODY_ONLY_DEPTS_RAW`、`CCP_DIRECT_ORGAN_SUFFIXES`、`ELIDED_LEVEL_DIRECT_ORGAN_SUFFIXES`、`STRONG_GOV_BODIES` 及高频缺失 `TIER1`，杜绝串味跌落企业词池
  - 修复 `alias_group_id` 为 `Some` 时跳过结构拆解的隐患
- **UI 改动**：无（纯底层识别/仿真/后缀规则优化）

---

## 一、前后对比

| 原文 | 修复前（v0.3.59） | 修复后（v0.3.60 仿真替换） | 修复后（v0.3.60 占位符 + 保留后缀） |
|---|---|---|---|
| `楚雄州` | `樟溪州`（与自治州不一致） | `朗溪州` | `〔区01〕州` |
| `中国共产党楚雄彝族自治州纪律检查委员会` | `中国共产党桑渚自治州纪律检查委员会` | `中国共产党朗溪自治州纪律检查委员会` | `〔企01〕纪律检查委员会` |
| `楚雄彝族自治州监察委员会` | `桑渚自治州监察委员会` | `朗溪自治州监察委员会` | `〔企02〕监察委员会` |
| `中国共产党楚雄彝族自治州委员会办公室` | `暖阳办公室`（丢前缀/地域/主体） | `中国共产党朗溪自治州委员会办公室` | `〔企03〕办公室` |
| `中国共产党楚雄彝族自治州委员会组织部` | `泰和精密`（企业池串味） | `中国共产党朗溪自治州委员会组织部` | `〔企04〕组织部` |
| `中国共产党楚雄彝族自治州委员会宣传部` | `宏图测绘`（企业池串味） | `中国共产党朗溪自治州委员会宣传部` | `〔企05〕宣传部` |
| `中国共产党楚雄彝族自治州委员会统一战线工作部` | `苇岸统一战线工作部` | `中国共产党朗溪自治州委员会统一战线工作部` | `〔企06〕统一战线工作部` |
| `中国共产党楚雄彝族自治州委员会政法委员会` | `松涛委员会` | `中国共产党朗溪自治州委员会政法委员会` | `〔企07〕政法委员会` |
| `中国共产党楚雄彝族自治州委员会政策研究室` | `柳岸政策研究室` | `中国共产党朗溪自治州委员会政策研究室` | `〔企08〕政策研究室` |
| `中国共产党楚雄彝族自治州委员会网络安全和信息化委员会办公室` | `桂香办公室` | `中国共产党朗溪自治州委员会网络安全和信息化委员会办公室` | `〔企09〕网络安全和信息化委员会办公室` |
| `中国共产党楚雄彝族自治州委员会机构编制委员会办公室` | `秋水办公室` | `中国共产党朗溪自治州委员会机构编制委员会办公室` | `〔企10〕机构编制委员会办公室` |
| `中共楚雄州委办公室` / `中共楚雄州委组织部` | `汀兰办公室` / `泰和精密` | `中共朗溪州委办公室` / `中共朗溪州委组织部` | `〔企11〕办公室` / `〔企12〕组织部` |
| `楚雄州委网信办` / `楚雄州委编办` | `汀兰办` / `汀兰办` | `朗溪州委网信办` / `朗溪州委编办` | `〔企13〕网信办` / `〔企14〕编办` |
| `大理州` + `大理白族自治州人民政府办公室` | 两处随机不同名 | `明汀州` 与 `明汀自治州人民政府办公室` | `〔区02〕州` 与 `〔企15〕人民政府办公室` |

---

## 二、TDD 红绿阶段与全量测试结果

### 2.1 修复前失败单测（TDD Red Phase）
1. `redactor::synthetic::tests::feedback_71_party_committee_depts_cross_sector_and_autonomous_consistency` — **FAILED**（`楚雄州(樟溪州)` vs `楚雄彝族自治州(桑渚自治州)`）
2. `redactor::synthetic::tests::feedback_71_all_public_org_suffix_families_never_leak_to_corporate_pool` — **FAILED**（`党的建设工作领导小组办公室` → `竹影办公室`）
3. `redactor::synthetic::tests::feedback_71_alias_group_and_keep_suffix_false_behavior` — **FAILED**（`alias_group full lost structure: 银杉办公室`）
4. `redactor::suffix::tests::extracts_allowed_suffixes_and_protects_bare_names_and_secrets` — **FAILED**（`组织部` 返回 `None`）
5. `core_engine::feedback_71_synthetic_party_committee_pipeline_and_lossless_restore` — **FAILED**（`中国共产党曦谷自治州纪律检查委员会` ≠ `月潭自治州`）

### 2.2 修复后全量自动化验证（Green Phase）
- `cargo test`（`src-tauri`）：**284 passed, 0 failed, 0 ignored**
  - `wuming_redaction_lib` 单元测试：118 passed
  - `core_engine` 集成测试：22 passed（含 `feedback_71_synthetic_party_committee_pipeline_and_lossless_restore`）
  - 其余 18 个集成测试套件全部通过（`ai_collab_enhancement`、`format_adapters`、`legacy_office`、`systematic_bugfixes` 等）
- `npm run typecheck`（`tsc --noEmit`）：**PASS**
- `npm run build`（`tsc && vite build`）：**PASS**
- `node e2e/verify-feedback-71.mjs`（Chrome 1283×809@2x）：**PASS**
- 回归 `node e2e/verify-feedback-68-69-70.mjs`：**PASS**（单行工具栏 40px / 0px 对齐、金额缩放、地域一致性与白名单文案无退化）

---

## 三、截图验收

1. **仿真替换（保留后缀开启）**：保留法定前缀、主体与部门后缀，且 `楚雄州`/`楚雄彝族自治州`/`共青团楚雄彝族自治州委员会办公室` 共用 `朗溪`，`大理州`/`大理白族自治州` 共用 `明汀`，无民族名泄露、无企业词池串味。
   ![仿真替换党政委员会结构保真](01-synthetic-party-committees.png)
2. **弹窗详情核对**：点击 `中国共产党朗溪自治州委员会办公室` 核对原文 `中国共产党楚雄彝族自治州委员会办公室`，规则来源「确定性正则」，作用域「跨文档共享映射」。
   ![弹窗详情核对](02-synthetic-popup-detail.png)
3. **仿真模式 100% 无损还原**：切至批量还原页回填，显示 `已精准还原 20 处 · 全部零残留`。
   ![仿真模式无损还原](03-synthetic-restore-lossless.png)
4. **占位符模式（保留后缀开启）**：`办公室`/`组织部`/`宣传部`/`统一战线工作部`/`政法委员会`/`政策研究室`/`网络安全和信息化委员会办公室`/`机构编制委员会办公室`/`网信办`/`编办` 全部精准保留。
   ![占位符模式保留后缀](04-placeholder-keep-suffix-on.png)
5. **关闭保留后缀（强隐匿模式）**：全部隐藏为 `朗溪地区` / `明汀地区` / `星澜单位` / `竹影单位` 等中性词，不泄露任何前缀、地域、主体或后缀。
   ![关闭保留后缀强隐匿](05-synthetic-keep-suffix-off.png)
