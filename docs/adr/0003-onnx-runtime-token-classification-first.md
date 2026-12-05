# 优先接入 ONNX Runtime（TokenClassification BIO 协议）并诚实拆分内置启发式基线

此前离线模型目录虽标有 `ONNX` 与 `GGUF` 两类格式，但底层仅运行零体积启发式规则（`BaselineLocalDetector`）。为在政企办公电脑上以最小安装包体积和最高跨平台构建稳定性落地真实神经网络脱敏，我们决定：

1. **先接入 ONNX Runtime（Rust `ort` 2.0 + `tokenizers`）**：通过 Cargo 平台条件依赖内嵌预编译运行时，在 macOS 启用 `CoreML → CPU`、在 Windows 启用 `DirectML → CPU`，专注支持标准 HuggingFace `TokenClassification`（BIO 标注：`model.onnx` + `tokenizer.json` + `config.json`）协议；GGUF（`llama.cpp` + Metal）保留执行契约至下一阶段，UI 诚实标示「引擎即将支持」。
2. **诚实拆分内置启发式基线与真实神经网络模型**：将原 `AstrLink Guard`（虚标 `39 MB ONNX`）更名为零体积「内置启发式基线」，不把大体积权重塞进基础安装包；真实中文 NER ONNX 模型通过多文件一键下载或 `.zip` 手动导入按需获取。
3. **分级降级与醒目告警**：GPU 后端初始化失败时自动无感回退 CPU 并上报实际生效后端；ONNX 模型加载或推理失败时不阻塞文档脱敏，自动降级为 L1 词库 + L2 正则 + 内置启发式基线，同时向前端返回明确告警提示人工复核。

## Considered Options

- **同时引入 ONNX Runtime 与 `llama.cpp`（GGUF）**：C++ 编译链重、跨平台 CI 脆弱、安装包膨胀明显，且生成式小模型在 NER 任务上速度与确定性不如编码器模型。
- **把 ~40–100 MB ONNX 权重直接打进桌面安装包**：会令基础安装包从 20 MB 暴涨至 80–130 MB，违背轻量分发目标。
- **推理失败时硬中断整批脱敏**：会阻塞用户正常办公；采用「降级放行 + 醒目告警」兼顾可用性与合规透明度。
