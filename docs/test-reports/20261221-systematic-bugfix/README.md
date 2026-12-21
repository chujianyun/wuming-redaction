# 悟鸣文档脱敏专家 — 系统代码审查与自动修复测试报告（2026-12-21）

## 1. 审查范围

对 `wuming-redaction` 全仓 5 个子系统进行了并行深度代码审查、自动验证与修复：

1. **Rust 脱敏核心引擎 / 规则 / 还原 / 加密**：`engine.rs`、`rules.rs`、`dictionary.rs`、`synthetic.rs`、`contacts.rs`、`restore.rs`、`crypto.rs`、`wmap_discovery.rs`
2. **Rust 文档格式适配与零残留自检**：`links.rs`、`audit.rs`、`docx.rs`、`xlsx.rs`、`pptx.rs`、`legacy.rs`、`pdf.rs`、`txt.rs`
3. **Rust Tauri 后端 / 安全 / 词库包 / 更新器 / ONNX 推理**：`commands.rs`、`profiles.rs`、`opened_files.rs`、`updater.rs`、`onnx_engine.rs`、`model_sources.rs`、`model_import.rs`、`model_adapter.rs`、`model_downloader.rs`、`tauri.conf.json`、`capabilities/default.json`
4. **前端 React / TypeScript / IPC 契约**：`App.tsx`、`api.ts`、`types.ts`、`Modals.tsx`、`DictView.tsx`、`ProfileSwitcher.tsx`、`FeedbackModal.tsx`、`exportFilename.ts`、`linkedPieces.ts`
5. **官网统计后端 / 前端 JS / 部署脚本**：`site-server/server.py`、`website/app.js`、`site-server/nginx/wuming-redaction.conf`、`scripts/deploy-site.sh`、`scripts/sync-site-version.py`、`scripts/prepare-win-runtime.py`

---

## 2. 核心修复清单

### Batch 1：Rust 脱敏核心引擎、规则、还原与加密
- **[Critical] 全角数字 UTF-8 切片 Panic**：`rules.rs` 中 ASCII 数字规则统一将 `\d` 改为 `[0-9]`，并在 `is_valid_cn_province_prefix` 增加 `is_char_boundary(2)` 保护；`synthetic.rs` 中日期正则改用 `[0-9]` 并改用正则捕获组替代 `&orig[..4]`。
- **[High] 等比金额缩放碰撞 / `0` / `inf` / 千分位还原损坏**：`scale_amount_text` 拒绝非有限值与 `0`；`TokenAllocator` 在启用等比缩放时构建 `corpus_haystack` 防止缩放值与原文冲突；`restore.rs::has_clean_token_boundary` 增加 `,` + 数字边界保护。
- **[High] 重复占位符还原策略不一致**：`restore.rs` 中 `exact_map` 由覆盖写改为 `entry(...).or_insert(...)`，与 `canonical_map` / `bare_needles` 统一为 first-wins。
- **[High] `AhoCorasick` 后过滤漏掉重叠有效匹配**：`dictionary.rs::find_spans` 与 `engine.rs::apply_mappings_safely` 改为逐字符游标推进重试，避免前一个匹配被边界过滤拒绝后跳过后续重叠命中。
- **[High] `.wmap` v2 明文 `meta.tokens` 泄漏部分隐私信息**：仅记录标准方括号占位符（绝不写入掩码隐私或等比缩放金额），同时精准区分 `is_scaled_amount_token` 与 `Synthetic` 模式。
- **[Medium] 联系账号尾部连字符修剪失效、紧邻货币金额漏检、拟真企业基名碰撞**：修复 `contacts.rs` 死条件、`rules.rs` `amount_prefix_code` 边界消耗以及 `SyntheticGenerator::used_org_bases` 去重集合。

### Batch 2：文档格式适配与零残留自检
- **[Critical] Excel 非 `HYPERLINK()` 公式与 `<definedName>` 字面量未脱敏**：`links.rs::transform_formula` 处理全部公式中的字符串字面量（正确转义 `""`）；`xlsx.rs` 按去重策略提取非 `HYPERLINK` 公式字面量。
- **[Critical] `audit.rs` 跨 run 盲区与损坏文件假通过**：在容器节点内拼接 `Event::Text`（不再每节点插入 `\n`），补充百分号解码审计、OLE 二进制奇偶双偏移 UTF-16LE 扫描，以及文件无法打开/解析时标记失败（`passed: false`）。
- **[High] DOCX `<w:del>` 误拆可见 run、DrawingML `<a:t>` 非法 `xml:space`、`app.xml` `<HLinks>` 漏擦除**。
- **[High] XLSX `[$-804]` 区域标签误判美元 `$`、线程批注漏读、富文本批注未分组、工作表重命名后缀冲突与重名、图表 `<c:f>` 与内部 `<hyperlink location>` 泄漏、超大列号溢出/OOM**。
- **[High] PPTX 现代批注 `modernComment` 漏读、母版/版式文本漏读、备注纯数字过滤误删手机号/身份证号、带属性 `<a:br>` 漏识别**。
- **[Medium] `legacy.rs` 加密识别兼容与 XML 1.0 非法控制字符清洗、`pdf.rs` `catch_unwind` 防 Panic、`txt.rs` UTF-16LE/BE BOM 解码**。

### Batch 3：Tauri 后端安全、词库包、更新器与 ONNX
- **[Critical] Windows PowerShell 回收站命令注入**：`commands.rs::move_path_to_system_trash` 改用环境变量 `$env:WUMING_TRASH_PATH` 传参，消除命令注入与中文引号语法错误。
- **[Critical] 生产更新器关闭 HTTPS 校验 & WebView 直调更新插件绕过纯离线**：移除 `tauri.conf.json` 中的 `dangerousInsecureTransportProtocol: true`，移除 `capabilities/default.json` 中的 `updater:default`。
- **[High] 纯离线 fail-open 与切换词库包误覆盖配置**：`cmd_check_for_update`、`cmd_install_ready_update`、`cmd_switch_profile` 全部改为 `load_settings()?`。
- **[High] `updater.rs` 在途更新与严格离线竞态 + `install_ready_update_tauri` 缺互斥**：增加单调 `generation` 与 `try_begin_install` / `InFlightGuard`，阻塞安装放入 `spawn_blocking`。
- **[High] `profiles.rs` 默认词库包大小写/空格绕过与 60 字重名截断失败**。
- **[High] `cmd_cleanup_old_task_batches` 目录范围误删与符号链接环栈溢出**：限定 `YYYYMMDD_HHMM_` 前缀或已知批目录标记，使用 `file_type()` 跳过符号链接并限制最大深度 16。
- **[High] `opened_files.rs` 空参 `""`/`"."` 扫全盘与锁内阻塞**：过滤空参数/选项，将目录遍历移出 `Mutex` 并恢复中毒锁。
- **[High] ONNX 推理 BMES `M-` 标签支持、超 `max_sequence_length` 递归切分、span 级平均置信度防中间打洞**。
- **[High] 模型校验与下载可靠性**：按引擎实际加载的 `.onnx` 主文件校验 SHA-256（杜绝多权重 ZIP `any()` 绕过）、校验 HTTP 206 `Content-Range` 起始偏移、验证失败回退下一源、ZIP 解压条目数与解压总体积上限、禁止 HTTPS→HTTP 重定向降级与云元数据/未授权回环 SSRF、模型变更后清理 `ONNX_DOC_CACHE`。（保留用户自配内网 `manifest.json` 携带 SHA-256 标记 `Verified` 的既有契约，符合 [offline-model-dual-channel.md](../../specs/offline-model-dual-channel.md) §4.3。）

### Batch 4：前端 React / TypeScript / IPC 契约
- **[High] `RestoreSegment` Tauri IPC 字段名不匹配**：Rust 端补齐 `rename_all_fields = "camelCase"` 与 `Restored.raw`，前端 `linkedPieces.ts` 优先使用 `seg.raw` 保证模糊确认后滚动联动精确同步。
- **[High] 全局快捷键闭包陈旧 & 模态框拦截缺口**：使用 Ref 调用最新 `handleCopyRedacted` / `handleBatchRestoreExport`，补全 `anyModalOpen`。
- **[High] 顶栏「批量还原」角标在有未匹配标记时误显绿色「零残留」**：增加 `totalUnmatchedCount` 与加载态判断，准确显示 `N 未匹配` / `N 待处理`。
- **[High] `ExportSheet` 关闭后残留 `.wmap` 口令**：关闭时清空 `passphrase`。
- **[High] `QuickClipboardSheet` 掩码模式误附占位符提示、焦点在按钮按 Enter 误触发写回、重开残留旧剪贴板与异步旧结果**。
- **[High] 词库防抖未 flush、切换词库包竞态、Toast 撤销跨词库包误覆盖**、快速添加漏删 `defaultWhitelist`、启动时 `INITIAL_DOCS` 覆盖系统「打开方式」文件。
- **[Medium] `.toml` 导入保留 `customCode`、`DictView` 统一清理旧撤销态并去重主词、`ProfileModal` 取消导入不误关窗、`FeedbackModal` 定时器/离线粘贴/卸载保护、`exportFilename.ts` 单遍最长匹配替换、`api.ts` 多处规则与资源清理修正**。

### Batch 5：官网统计服务、前端 JS 与部署脚本
- **[High] `website/app.js` DOM XSS 与 `URL_RE` 过宽**：新增 `escHtml()` 与 `safeUrl()`；后端 `URL_RE` 改用严格安全 ASCII 字符集。
- **[High] `handle_download` 路径穿越**：`unquote` 后拒绝 `/`/`\`/`..`/控制字符并以 `os.path.realpath` 校验 containment，回退跳转 URL 做百分号编码。
- **[High] 登录限流器并发 TOCTOU、IPv6 `/64` 分桶、内存上限与 `X-Real-IP` 仅信回环代理**。
- **[High] HTTP/1.1 Keep-Alive 请求走私防护与 socket 超时**：拒绝 `Transfer-Encoding`（501）、非法/负 `Content-Length`（400）、超限请求体（413），设置 `timeout = 15`。
- **[High] `deploy-site.sh` 先校验产物与签名再原子写入清单**；修复 `curl | head` 管道 SIGPIPE、大 HTML 经 Python 直接拉取、SSH 路径安全引用与 `UPDATER_MIRROR_HOST=""` 生效；修复 `sync-site-version.py` `None` 渲染与 `data-track` 顺序问题；修复 `prepare-win-runtime.py` `DirectML.dll` 按 mtime 选取与超时清理。
- **[Medium] 补齐 `/api/releases` 的 `directUrl`、`compute_stats` `byVersion` 降序排序、`IpRegion.lookup` 空索引槽防护、Nginx `$wr_forwarded_proto` 信任边界**。

---

## 3. 自动化验证结果

| 测试套件 | 命令 | 结果 |
| --- | --- | --- |
| 新增综合回归测试 | `cargo test --manifest-path src-tauri/Cargo.toml --test systematic_bugfixes` | **12/12 通过** |
| 全量 Rust 集成测试（19 套） | `cargo test --manifest-path src-tauri/Cargo.toml --test ...` | **全部通过（0 失败）** |
| Rust 词库缓存单测 | `cargo test --lib -- --test-threads=1 redactor::dictionary::tests::caches_dictionary_matcher_for_identical_large_inputs` | **1/1 通过** |
| 前端类型检查与构建 | `pnpm typecheck && pnpm build` | **通过（0 错误）** |
| 官网统计后端单测 | `python3 -m unittest site-server/test_server.py -v` | **17/17 通过** |
| 部署脚本自检 | `bash scripts/test-deploy-site.sh` | **5/5 通过** |
| Playwright 端到端回归与截图 | `node e2e/verify-systematic-bugfixes.mjs` | **全部通过** |

---

## 4. 关键界面验证截图

### 4.1 批量还原存在未匹配标记时，顶栏准确告警「2 未匹配」（不再误显「零残留」）
![批量还原未匹配告警](./01-restore-unmatched-badge.png)

### 4.2 批量脱敏快捷键切换文档上下文正确
![批量脱敏快捷键](./02-shortcut-copy-active-doc.png)

### 4.3 剪贴板速脱弹窗：焦点在「关闭」按钮按 Enter 正常关闭，不误触发写回
![剪贴板速脱安全回车](./04-quick-clipboard-safe-enter.png)

### 4.4 词库管理视图（去重与单撤销状态一致）
![词库管理视图](./05-dict-view.png)

### 4.5 官网下载区对恶意 release 元数据严格 HTML 转义，零 XSS 触发
![官网 XSS 转义验证](./06-website-xss-escaped.png)
