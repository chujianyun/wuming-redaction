# 测试报告：反馈 #38（v0.3.42）

- **日期**：2026-12-20
- **分支**：`feat/feedback-38-category-order`（发布版本 `v0.3.42`）
- **关联反馈**：
  - `#38`：修改词库词条「实体分类」下拉框中，`日期（日）` 插在第 11 位、`金额（金）` 在第 19 位，把常规固定词库分类 `内网IP（网）` / `专词/其他（词）` 挤出 Windows 19 行默认可视区；用户建议将日期移至邮箱后，并提示日期与金额通常通过「仅本次」解决。

## 一、核心改动验证

1. **单一数据源统一 21 项内置分类顺序（`src/utils/dictCategories.ts`）**
   - 抽取 `QUICK_DICT_CATS`（6 项）、`MORE_REGULAR_DICT_CATS`（13 项）、`MORE_RARE_DICT_CATS`（2 项：`日`、`金`）、`MORE_DICT_CATS`（15 项）与 `ADD_DICT_CAT_OPTIONS`（21 项）。
   - 新顺序为：前 19 项全部为常规固定词库分类（`内网IP（网）` 与 `专词/其他（词）` 提前至第 18、19 位，Windows 默认下拉一屏完整可见），末尾第 20、21 位为 `日期（日）`、`金额（金）`（沉底保留兼容，避免历史 `日`/`金` DSL 词条编辑时被静默改写为 `词`）。
   - `DictView.tsx` 仅展示 8 个核心词库分类（不含日期与金额），保持不变。
2. **弹窗内「日期 / 金额」非阻塞引导（`src/components/AddToDictModal.tsx`）**
   - 选中 `日期（日）` 或 `金额（金）` 时，分类选择行下方显示浅琥珀色提示条（`data-testid="add-dict-rare-cat-tip"`），建议使用正文划词「仅本次」脱敏；保存按钮保持可用，不阻塞少数特殊入库需求。
   - 切换回常规分类（如 `内网IP（网）`）后提示条立即消失。
3. **划词浮层「更多 ▾」与检视器同步（`src/components/RedactView.tsx`）**
   - 左右两侧划词浮层的「更多 ▾」2 列菜单同步新顺序，在常规 13 项与末尾 `日` / `金` 之间增加浅分隔线与小字说明「较少入固定词库（推荐「仅本次」）」；右侧检视器「存为词库」分类下拉同步一致。

## 二、自动化测试结果

| 测试项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript 类型检查 + Vite 生产构建 | `pnpm typecheck && pnpm build` | PASS |
| 反馈 #38 专项 E2E（4 场景截图） | `node e2e/verify-feedback-38.mjs` | PASS（4/4 通过，0 console/page errors） |
| 主回归 E2E | `node e2e/verify.mjs` | PASS（38/38 通过，0 console/page errors） |

## 三、测试截图

### 1. 修改词库词条弹窗（常规分类无多余提示，21 项顺序已沉底日期与金额）
![修改词库词条分类顺序](01-edit-dict-modal-category-order.png)

### 2. 选中「日期（日）」弹出非阻塞「仅本次」提示（保存按钮仍可用）
![选中日期展示非阻塞提示](02-edit-dict-modal-rare-category-tip.png)

### 3. 左侧划词浮层「更多 ▾」同步排序、弱分隔线与底部小字说明
![划词浮层更多菜单分隔与排序](03-selection-more-menu-divider-and-order.png)

### 4. 从「仅本次」转入永久词库弹窗同步顺序并展示「金额（金）」提示
![仅本次转入词库弹窗同步](04-session-upgrade-modal-synced.png)
