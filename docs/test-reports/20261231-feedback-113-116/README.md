# v0.3.84 测试报告：反馈 113–116 与重置演示稿

日期：2026-12-31。全部使用虚构数据和内置示例。

## 功能点与改前改后

| 项目 | 改前 | 改后 |
|---|---|---|
| 116 还原页颜色说明 | 没还原也显示「已精准还原」 | 正文里有才显示，并写明几处 |
| 116 没有钥匙 | 仿真稿可以当终稿导出、复制 | 按钮和快捷键都不能导出、复制，后端也会拒绝 |
| 116 有内容没还原 | 提示「已导出」「已复制」 | 写明还有几处没还原 |
| 114 / 115 掩码说明 | 工具栏显示「不生成 .wmap」 | 去掉；按钮说明、导出前、复制后都写明无法还原 |
| 113 查词 | 只有放大镜，展开后多占一行 | 输入框一直在标题行；窄窗收成放大镜，不多占一行 |
| 重置演示稿 | 直接替换队列 | 队列非空先询问，取消则不动；队列为空不问 |

| 改前（v0.3.83） | 改后（v0.3.84） |
|---|---|
| ![](screenshots/31-ego-restore-before.png) | ![](screenshots/31-ego-restore-after.png) |
| ![](screenshots/30-ego-mask-before.png) | ![](screenshots/30-ego-mask-after.png) |

以上四张用 ego 浏览器截取。「TXT TXT」是浏览器翻译插件加的字，不是应用显示的。

### 查词框

预览栏 480px 以上（窗口约 1231px）显示输入框。右侧有「待确认」「本次忽略」按钮时，先收起「本份识别 N 处」这个合计，仍放不下才收成放大镜。

![1283 平时](screenshots/09-search-1283-placeholder-idle.png)
![1283 查词中](screenshots/10-search-1283-placeholder-on.png)
![1283 有待确认按钮](screenshots/12-search-1283-pending.png)
![1060 平时](screenshots/09-search-1060-placeholder-idle.png)
![1060 查词中](screenshots/10-search-1060-placeholder-on.png)

## 先红后绿

| 测试 | 改代码前 | 改代码后 |
|---|---|---|
| `test-restore-honesty-unit` | 0 过 / 5 失败 | 5 过 / 0 失败 |
| Rust `export_restored` | 2 过 / 1 失败 | 全过 |
| `verify-feedback-113-116` | 3 过 / 43 失败 | 62 过 / 0 失败 |

改代码后又补了 1225 宽度和「待确认」按钮的用例，所以总数从 46 变为 62。另有两处用例写得不准，已改正：1231 宽时预览栏刚好 480px，应显示输入框；按 Ctrl+F 后要等输入框获得焦点再打字。

输出见 `logs/red-*.txt` 与 `logs/green-*.txt`。

## 测试结果

- 类型检查：通过。
- 前端单测 4 个文件：19 过 / 0 失败。
- Rust 全量：387 过 / 0 失败 / 1 个原本就跳过。
- 本次 e2e：62 过 / 0 失败。覆盖 1060、1225、1231、1233、1283、1440 六档宽度，三种模式，Mac 与 Windows 样式，「本次忽略」和「待确认」按钮。
- 仓库其余 71 个 e2e 脚本：57 过 / 14 失败（`logs/regression-e2e.txt`）。

**这 14 个在未改动的 v0.3.83 上同样失败，首个报错一致**，断言的是更早版本已改掉的界面，本次没有改动：
`dict-category-edit`、`feedback-35-to-37`、`feedback-38`、`feedback-39`、`feedback-40-41`、`feedback-44-45-46`、`feedback-49-to-53`、`feedback-54-to-59`、`feedback-93-94-95`、`sample-clear`、`security-hardening`、`suspects`、`ui-declutter`、`word-scope-and-filename`。脚本在首个报错处停止，之后的步骤没有跑到。

更新了 5 个旧用例，都因界面行为确实改变：`66-67`、`106-112`、`ai-collab-enhancement`、`tables-places-restore`、`ux-phase2-plan-a`。其中 `66-67` 还在等早已取消的模式切换提示，改为检查按钮选中状态。

## 打包后的 Mac 桌面版实测

用临时用户目录运行，没有读写本机真实设置和词库。

- 没有钥匙的仿真稿：两个按钮不可点；⌘E 弹出说明，没有生成文件；⌘⇧C 后系统剪贴板没有变化。
- 重置演示稿：没有可用示例时询问是否清空，有示例时询问是否替换；取消按钮和 Esc 都保持队列不变；确认后替换。
- 查词框：输入、回车到下一处、Esc 清空、⌘F 后直接输入，均正常。
- 正常还原：有疑似改写时先拦截；确认后还原 31 处，导出 3 份，文件已生成。

![没有钥匙](screenshots/20-desktop-no-key.png)
![询问清空](screenshots/21-desktop-demo-clear-ask.png)
![询问替换](screenshots/22-desktop-demo-replace-ask.png)
![查词](screenshots/23-desktop-search.png)
![还原并导出](screenshots/24-desktop-restored-export.png)

## 未验证

- **没有 Windows 真机**：只在浏览器里检查了 Windows 样式，安装包没有实际安装运行。
- 桌面版里「有钥匙时复制成功」没有实测，避免覆盖主人的剪贴板；浏览器 e2e 已覆盖。
- 桌面版导入文件走系统选择框，本次用内置示例和直接输入代替。
- Mac 包没有 Apple 公证：本机没有对应的开发者证书，与以往版本一致。应用内更新包有签名。
- Intel Mac 沿用惯例，暂不提供。

## 发现但没有改的问题

- 文件状态为「待核对」时，单行仍可能显示绿色「已还原」。
- 掩码模式下，同一会话仍能还原和备份钥匙；导出弹窗里仍有「去批量还原演示」。
- 掩码模式下「剪贴板速脱」的提示文字没有调整。
- 队列为空且没有勾选文件时，点「加载演示稿」仍提示已重置。
- 内置示例名为 .docx / .xlsx，内容是纯文本，导出后自检会误报「残留」。自检读不了非 Office 格式的内容才会这样，真实 Office 文件应不受影响（本次没有单独验证）。

## 发布核实

- GitHub Release：https://github.com/chujianyun/wuming-redaction/releases/tag/v0.3.84
- 官网 `releases.json`、`latest.json` 均为 0.3.84；首页、使用说明、更新日志、管理端、健康检查都返回 200。
- 4 个安装包重新从 OSS 下载，大小和 SHA-256 与 GitHub Release 一致，其中 3 个安装包也与官网清单一致。
- 本机应用为 0.3.84，与发布包逐文件一致；启动正常，没有再弹首次声明，原设置未变。
- 反馈 113、114、115、116 已回读为 resolved。

![官网更新日志](screenshots/40-website-releases.png)
