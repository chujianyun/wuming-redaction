# v0.3.87 测试报告：反馈 #123 & #124，还原页双向同色对照、未还原清单定位与底栏防截断

日期：2026-12-31。所有样例均使用虚构名称与测试数据。

## 一、核心改动与对比截图

### 改前（v0.3.86）

1. **还原页中栏无高亮 + 右栏底栏三色徽标截断**（1280×768 Windows）：

![改前还原页](screenshots/00-before-restore-1280.png)

2. **脱敏预览顶栏查词框偏右留白沟且偏长**（1280×768 Windows）：

![改前脱敏预览](screenshots/00-before-redact-1280.png)

### 改后（v0.3.87，方案 B 统筹闭环）

#### 1. 还原页中栏同色高亮 + 中右双向点击框选（#123 ①）

![还原页仿真双向对照](screenshots/01-restore-synthetic-pair-annotated.png)

- **1**：中栏（AI 返回稿）接入零几何偏移着色层（`RestoreSourceBackdrop`），仿真假词、占位符、疑似改写与未匹配均按绿/黄/红同色高亮；同时覆盖原格式只读 Office 与可编辑纯文本模式，取消勾选「高亮原词」时中右同步去绿。
- **2**：点击右栏或中栏任一高亮词，双栏同步出现蓝色焦点框，对照更省眼。
- **3**：底栏精简为无冗余颜色前缀的可点击芯片；当钥匙里存在正文未出现的词项时，也会出现「清单 ▴」入口方便核对。

#### 2. 三色高密度（79 已还原 / 16 疑似 / 54 未匹配）全视口零截断（#124 ⑤）

![1280px 高密度底栏零截断](screenshots/02-restore-1280-hd-annotated.png)

- **1**：中栏 79 处已还原、16 处疑似改写与 54 处未匹配均同步着色。
- **2**：右栏底栏去掉「绿色：/黄色：/红色：」冗余前缀后变为 `已还原 79` / `疑似 16` / `未匹配 54` + `清单 ▴`，`复制当前终稿` 留在右栏底栏右下角，与脱敏页 `复制当前份` 保持跨页对称，1280px 下零截断。
- **3**：全局底部状态栏（`免责声明 / 阅后即焚`）结构保持不变，不混入单页局部按钮。

![1060px 窄窗高密度底栏零截断](screenshots/03-restore-1060-hd-annotated.png)

- **2**：在 1060×768 最窄窗口下，高密度三色芯片 + `清单 ▴` + `复制当前终稿` 依然完整单行、零截断。

#### 3. 点击芯片步进定位 + 上弹「未还原项清单」浮层（#123 ②）

![未还原项清单与步进定位](screenshots/04-restore-1280-drawer-annotated.png)

- **4**：点击 `疑似 16` / `未匹配 54` / `已还原 79` 直接逐处步进跳转（显示 `未匹配 1/54` 蓝框态）并双向聚焦中右两栏。
- **5**：点击 `清单 ▴` 向上展开未还原项清单，按「全部 / 疑似 / 未匹配 / 钥匙未出现」分标签总览，点任一条目直达正文对应处，并支持直接点「确认本份改写」实时更新状态；按 `Esc` 或点击外部自动关闭。

#### 4. 脱敏预览查词框左移收窄 & 模式条短名防溢出（#123 ③ ④）

![1280px 脱敏预览顶栏与模式条](screenshots/05-redact-1280-annotated.png)

- **6**：查词框左移紧邻「脱敏预览」（标题到查词框间距由 64px 缩至 8px），闲置宽度收紧至 124px（占位提示「查词，防遗漏」），输入查词时仍自动撑宽。
- **7**：模式条保持简短命名 `占位符 / 仿真替换 / 不可逆掩码`，强化悬停白盒示例说明（如 `张明远 → 〔人01〕` / `张明远 → 林致远`），避免改长名导致窄窗溢出或窄化「仿真替换」语义。

![1060px 窄窗模式条零溢出](screenshots/06-redact-1060-annotated.png)

- **7**：紧凑断点放宽至 `1240px`，在 `1060px` 和 `1230px` 临界窗下叠加「保留前后缀 + 金额缩放 + 放大镜」依然单行零溢出。

## 二、先红后绿结果

| 测试套件 | 改代码前（Red） | 改代码后（Green） | 日志文件 |
| :--- | :--- | :--- | :--- |
| 前端单测 `e2e/test-restore-marks-unit.mjs` | 模块不存在，1 失败 | 4/4 通过（全量前端单测 **74/74 通过**） | `logs/red-unit.txt` / `logs/green-unit.txt` |
| 新增 E2E `e2e/verify-feedback-123-124.mjs` | **1 过 / 17 失败**（实测 1280 底栏 `need=390 > avail=371`、1060 `need=390 > avail=261` 截断） | **18/18 通过，0 失败** | `logs/red-e2e.txt` / `logs/green-e2e.txt` |

## 三、全量回归校验

- **TypeScript 类型检查**（`pnpm typecheck`）：通过，0 错误。
- **前端单元测试**（`node --test e2e/test-*-unit.mjs`）：**74 通过 / 0 失败**（含更新后的 `test-restore-honesty-unit.mjs` 与新增 `test-restore-marks-unit.mjs`）。
- **Rust 后端测试**（`cargo test`）：**388 通过 / 0 失败 / 1 原本跳过**（`logs/green-rust.txt`）。
- **历史 E2E 回归**（全部 0 失败）：
  - `e2e/verify-feedback-113-116.mjs`：通过（已按精简芯片文案同步更新断言）
  - `e2e/verify-feedback-117-121.mjs`：通过（已按精简芯片文案同步更新断言）
  - `e2e/verify-feedback-66-67.mjs`：通过
  - `e2e/verify-feedback-122.mjs`：33/33 通过
  - `e2e/verify.mjs`：E2E-01 至 E2E-38 全量通过
  - `e2e/verify-linked-scroll-import.mjs`、`e2e/verify-source-colors.mjs`、`e2e/verify-tables-places-restore.mjs`、`e2e/verify-auto-wmap.mjs`：全量通过

## 四、未验证项与遗留说明

- 本次未在 Windows 真机运行安装包，已在 Chromium 中以 `?os=win` / Windows UA 对 1060 / 1230 / 1280 / 1440 视口完成布局与交互验证。
- `scripts/check-ui-no-real-samples.mjs` 中仍存在 4 条早于本次的历史更新日志文案告警（`website/releases/index.html:815, 816, 1812`），本次新增代码与文档均零告警。
- macOS Intel 包继续沿用既有状态（上游 `ort-sys` 无 Intel 预编译库），官网保留卡片标注。

## 五、发布核实

- **GitHub Release**：https://github.com/chujianyun/wuming-redaction/releases/tag/v0.3.87 （非草稿，先创建并核实全部 4 个安装包与更新包产物齐全，再上线官网）。
- **官网核验**：`https://redaction.wumingai.xyz/`、`/docs/`、`/docs/features/`、`/docs/privacy/`、`/docs/faq/`、`/releases/`、`/admin/`、`/api/health`、`/releases.json`、`/latest.json` 全部返回 `HTTP 200`，清单版本均为 `0.3.87`。
- **OSS 独立重下载核验**（全部 4 个文件大小与 SHA-256 与 GitHub Release 逐字节一致）：
  - `wuming-redaction_0.3.87_macos-arm64.dmg`：`21,339,401 B` / `9372c38131ea71e45d195bf4ab8496cf0fc2440c6cd9c1a38c2eb8946908bbf4`
  - `wuming-redaction_0.3.87_macos-arm64.app.tar.gz`：`20,969,503 B` / `eb977b82c40ef84c7254682cd7fd9114cec987fb7a43b450de0bcdca949cf871`
  - `wuming-redaction_0.3.87_windows-x64-setup.exe`：`22,224,869 B` / `8503dd38128435195d4f05b2b7c7a6ed60678b23c6e277fa203cfb2a6adba1ff`
  - `wuming-redaction_0.3.87_windows-arm64-setup.exe`：`20,961,942 B` / `d69fd07f342fc2d554a465c6c4b5f66b19f0f4bf8940d154dacf7ef57f942607`
- **本机安装核实**：`/Applications/悟鸣文档脱敏专家.app` 已更新至 `v0.3.87`，可执行文件 SHA-256（`06dc3231dd10a8aa096ee8544e4c0c7f8589f254254b5ff3fa14a1f8c078a76e`）与发布包一致，已正常启动，`~/Library/Application Support/com.wuming.redaction` 个人设置未改动。
- **管理中台回写**：仅将 **#123** 与 **#124** 标注为 `resolved`，并已回读确认。
