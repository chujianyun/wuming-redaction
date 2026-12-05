# Spec: 接入真实本地 ONNX Runtime 推理引擎（CoreML / DirectML / CPU）

> **领域文档**：术语定义见 [GLOSSARY.md](../../GLOSSARY.md)，相关决策见 [ADR-0001](../adr/0001-explicit-on-demand-model-download.md)、[ADR-0002](../adr/0002-gpu-first-execution-provider-with-cpu-fallback.md)、[ADR-0003](../adr/0003-onnx-runtime-token-classification-first.md)。

## 1. 背景与目标

当前软件已完成离线模型双通道（一键在线下载 + 手动导入）及 GPU/CPU 加速策略配置闭环，但 L3 离线模型层仍仅运行 `BaselineLocalDetector` 启发式规则，尚未真正加载 `.onnx` 权重执行神经网络推理；且现有目录中 `AstrLink Guard` 虚标为 `39 MB ONNX`，其余模型均无真实可下载的公开直链。

本次改造目标：
1. 在 Rust 后端内嵌 **ONNX Runtime（`ort` 2.0）** 与 **`tokenizers`**，按 [ADR-0002](../adr/0002-gpu-first-execution-provider-with-cpu-fallback.md) 执行链启用 **macOS CoreML / Windows DirectML → CPU 自动回退**；
2. 打通标准 **Token 分类模型包**（`model.onnx` + `tokenizer.json` + `config.json`）的真实中文 NER 推理流水线（长文档滑窗切片、offset 还原、BIO 解码、标签映射到 `EntityCategory`、置信度过滤、多模型融合与白名单豁免）；
3. 诚实重构目录：将 `astrlink` 更名为零体积 **内置启发式基线**，接入至少 1–2 款国内可达（HF-Mirror / ModelScope 主源 + HuggingFace 备用源）的真实公开中文 NER ONNX 模型，支持多文件一键下载与 `.zip` 手动导入即装即用；
4. 实现 **推理会话缓存**（按需懒加载、自动释放）与**分级降级告警**（GPU 回退 CPU 提示、模型异常降级告警）。

## 2. 范围与非目标

### 本次范围
- Rust `ort` 2.0（平台条件启用 `coreml` / `directml` / `download-binaries`）+ `tokenizers` + `ndarray` 集成；
- `OnnxTokenClassifier` 真实推理引擎：加载 `model.onnx` + `tokenizer.json` + `config.json`，支持长文本重叠滑窗、精确 UTF-8 字节偏移还原、BIO/BIOES 实体聚合、多标签表映射（CLUENER / MSRA / WikiNEuRAL / 通用 PER-ORG-LOC-ADDR）及置信度阈值；
- 线程安全 **推理会话缓存**（`ModelSessionRegistry`）：按 `(model_id, compute_preference)` 懒加载与复用，在模型卸载、重新导入或切换加速策略时自动失效释放；
- `redact_batch` 接线：传入当前启用的模型 ID 列表与 `ComputePreference`，融合启发式基线与所有已启用的真实 ONNX 模型结果，返回每次推理的实际生效后端（`activeProvider`）与降级告警（`modelWarnings`）；
- 多文件模型包下载与目录升级：支持单模型清单声明多个文件（`model.onnx` + `tokenizer.json` + `config.json`）连续下载与校验，接入真实公开中文 NER ONNX 模型（如 `onnx-community/bert-base-multilingual-cased-ner-hrl-ONNX` 及中文 CLUENER INT8 ONNX）；GGUF 槽位（`aiguard`）诚实标示「GGUF 引擎即将支持」；
- 前端状态展示升级：展示当前实际生效的推理后端（含 GPU 回退 CPU 提示）、模型推理异常告警条，并更新「内置启发式基线」与 GGUF 槽位说明。

### 非目标（后续独立迭代）
- 接入 `llama.cpp`（GGUF + Metal）生成式模型推理引擎；
- 百度 `UIE-nano` 专用 Prompt + Start/End 指针网络推理协议；
- 用户自定义新建任意模型槽位 UI（但已有 ONNX 槽位均支持手动导入任意标准 `TokenClassification` `.zip` 包）。

---

## 3. 模型包规范与目录升级

### 3.1 标准 TokenClassification ONNX 模型包结构
落盘于 `~/.wredaction/models/<model_id>/`，必须包含以下 3 个文件（支持单层子目录兼容）：
- `model.onnx`（或任意单个 `*.onnx` 模型包文件，如 `model_quantized.onnx`）；
- `tokenizer.json`（HuggingFace Fast Tokenizer 格式，支持偏移映射 `offsets`）；
- `config.json`（至少包含 `id2label: { "0": "O", "1": "B-PER", ... }`）。

> **兼容性**：`scan_catalog_in_dir` 与手动导入对 ONNX 模型包需同时校验 `.onnx` 存在，并在运行时检测是否齐全 `tokenizer.json` 与 `config.json`（缺失时给出清晰修复提示而非崩溃）。

### 3.2 目录模型对齐
| Model ID | 名称 | 类型与定位 | 引擎状态 |
| :--- | :--- | :--- | :--- |
| `astrlink` | **内置启发式基线** | 零体积上下文规则（原 AstrLink Guard 槽位），不可卸载 | 已就绪（启发式） |
| `cluener_ner`（或复用 `uie` 槽位升级） | **中文 RoBERTa-CLUENER NER (INT8)** | 中文通用命名实体（人名/公司/组织/地址/政府机构），标准 TokenClassification ONNX | **ONNX 真实推理 + 一键下载** |
| `mbert_ner`（或复用 `lfm25` 槽位升级） | **多语言 BERT-NER (INT8)** | `onnx-community/bert-base-multilingual-cased-ner-hrl-ONNX`（中英多语言 PER/ORG/LOC） | **ONNX 真实推理 + 一键下载** |
| `aiguard` | **浙大 AIguard-0.6B-PII-Chinese** | GGUF Q4 隐私小模型（保留槽位） | `engineReady: false`（GGUF 引擎即将支持） |

*(注：若保留 `uie` / `lfm25` ID 或新增明确 ID，需确保 `settings.json` 旧配置向后兼容，未知 ID 自动忽略。)*

### 3.3 多文件模型包下载协议
- 扩展 `ModelDownloadSpec` 支持 `files: Vec<ModelArtifactFile>`（每个文件含 `relative_path`、`sources`、`expected_bytes`、`expected_sha256`），同时向后兼容单文件/单 `.zip` 离线包。
- 下载器依次拉取全部文件到 `.downloads/<model_id>/`，汇总总字节数上报统一进度条，全部校验通过后原子提交到 `~/.wredaction/models/<model_id>/` 并写入 `.installed.json`。

---

## 4. 真实 ONNX 推理引擎设计

### 4.1 ExecutionProvider 初始化与回退
读取 `HardwareAccelerationInfo`（来自 `hardware.rs`）：
- `Auto` + macOS：尝试注册 `ort::ep::CoreML::default().build()` + `CPU` 兜底；若 CoreML Session 创建失败，自动重试纯 CPU Session，并记录 `fallbackReason`。
- `Auto` + Windows：尝试注册 `ort::ep::DirectML::default().build()` + `CPU` 兜底；失败自动重试纯 CPU 并记录 `fallbackReason`。
- `CpuOnly` 或 Linux：直接使用 CPU ExecutionProvider。

### 4.2 长文本滑窗切片与 UTF-8 偏移还原
- BERT / RoBERTa 最大序列长度通常为 `512` token（扣掉 `[CLS]`/`[SEP]` 为 `510`）。
- 对超过单窗长度的文档按字符/段落边界切分为重叠窗口（如 `chunk_chars = 380`，`overlap_chars = 60`），每窗调用 `tokenizer.encode(chunk, true)` 获取 `input_ids`、`attention_mask`、`token_type_ids`（按模型输入签名动态匹配）以及每个 token 的字符/字节偏移 `offsets`。
- 将窗口内解码出的 `Span` 偏移加上窗口起始字节偏移，映射到原文精确 UTF-8 字节范围，并通过 `is_char_boundary` 断言防非法切片，最后对重叠区域去重合并。

### 4.3 BIO / BIOES 解码与实体类别映射
- 对 logits 做 softmax，取每 token 最大概率标签与置信度（默认阈值 `>= 0.55`，过滤单字噪声人名/误报）。
- 支持 `B-` / `I-` / `E-` / `S-` 前缀聚合为连续实体片段，并将常见中文/多语言 NER 标签统一映射至 `EntityCategory`：
  - `PER` / `PERSON` / `NAME` → `EntityCategory::Person`
  - `ORG` / `ORGANIZATION` / `COMPANY` / `GOVERNMENT` → `EntityCategory::Org`
  - `LOC` / `LOCATION` / `ADDRESS` / `GPE` → `EntityCategory::Address`
  - `PROJECT` / `PRODUCT` → `EntityCategory::Project`
  - 其余不相关标签（如 `game`、`movie`、`book`）直接忽略，避免误脱非敏感词。

### 4.4 推理会话缓存（`ModelSessionRegistry`）
- 全局 `OnceLock<Mutex<HashMap<SessionCacheKey, Arc<LoadedOnnxSession>>>>`（键为 `(model_id, compute_preference, model_mtime_or_hash)`）。
- 首次脱敏时懒加载，后续批量文档直接复用，零重复冷启动。
- `cmd_uninstall_model`、`cmd_import_offline_model`、切换 `compute_preference` 时主动清理对应缓存条目，释放内存/显存。

### 4.5 多模型融合与降级告警
- `RedactBatchRequest` 新增可选字段 `enabled_model_ids: Option<Vec<String>>` 与 `compute_preference: Option<ComputePreference>`（缺省自动读取 `settings.json`）。
- 推理顺序：始终运行 L1 词库 + L2 正则；开启 L3 时，按 `enabled_model_ids` 依次运行 `BaselineLocalDetector`（若启用 `astrlink`）及每个已启用且已安装的 ONNX 模型，所有候选 `Span` 交由既有 `resolve_overlaps` 按优先级（词库 > 正则 > 模型，同级最长优先）无冲突融合。
- `BatchRedactionOutput` 新增：
  - `active_inference_backends: Vec<ActiveModelBackendInfo>`（记录本次实际参与推理的模型 ID、实际生效的 `ExecutionProviderKind`、是否从 GPU 回退至 CPU）；
  - `model_warnings: Vec<String>`（若某已启用模型加载/推理失败或文件缺失，返回明确中文告警，前端以非阻塞横幅/Toast 提醒用户检查模型并人工复核）。

---

## 5. 前端交互升级

1. **离线模型设置页**：
   - `astrlink` 展示为 **「内置启发式基线（零体积 · 即开即用）」**，消除 `39 MB ONNX` 误导；
   - 首发中文/多语言 ONNX NER 模型开放「下载」按钮（一键拉取多文件模型包）与「手动导入」；
   - `aiguard`（GGUF）展示「GGUF 引擎即将支持」徽标，避免用户误以为安装后即可运行推理；
   - 已安装的 ONNX 模型卡片展示实际运行后端状态（如「就绪 · CoreML/CPU」或「已回退 CPU」）。
2. **脱敏工作区状态与降级告警**：
   - 当某次脱敏触发真实 ONNX 模型推理时，在预览栏或状态提示中反映当前已启用真实模型补漏；
   - 当 `modelWarnings` 非空时，展示醒目的降级提醒条，明确告知已回退至词库+正则+启发式基线，并引导前往设置检查模型包。

---

## 6. 测试与验收标准

- **Rust 离线合成 ONNX 模型集成测试**（无需联网，CI 100% 可复现）：
  - 在测试中动态构造最小合法 ONNX TokenClassification 计算图（`.onnx`）+ `tokenizer.json` + `config.json`，跑通真实 `ort::Session` 加载、推理、长文本重叠滑窗、BIO 解码、标签映射、白名单豁免与多模型融合；
  - 验证 `ModelSessionRegistry` 会话缓存复用与卸载/重导入/切换策略后的自动失效释放；
  - 验证损坏 `.onnx` / 缺失 `tokenizer.json` 时优雅降级为词库+正则+启发式并返回非空 `model_warnings`；
  - 验证多文件下载器（本地 HTTP Mock）连续下载 `model.onnx` + `tokenizer.json` + `config.json` 并统一上报进度与原子落盘。
- **前端构建与 Playwright E2E 测试**：
  - `pnpm build` 零错误；
  - E2E 覆盖「内置启发式基线」诚实命名、GGUF「引擎即将支持」提示、真实 ONNX 槽位双通道交互、以及 `modelWarnings` 降级告警横幅展示。
- **macOS 实机打包验证**：
  - `pnpm tauri build --bundles app` 成功将 `ort` CoreML/CPU 运行时打入 `.app` 并安装运行无动态库缺失报错。
