# 单一模型包 + GPU 优先自动回退 CPU 执行后端策略

本软件面向政企普通办公本（常见无独显、内网无法安装 CUDA/Python 环境）与配备 Apple Silicon / 现代 Windows GPU 的设备。我们决定**不区分「CPU 版 / GPU 版」两套模型包**，而是统一使用同一份 `.onnx` / `.gguf` 模型包，在推理适配层通过**计算后端优先级链**自动按平台启用 GPU 加速并无感回退 CPU：

- **macOS (Apple Silicon)**：ONNX 走 `CoreML → CPU`，GGUF 走 `Metal → CPU`（系统原生支持，零驱动依赖）；
- **Windows**：ONNX 与 GGUF 统一优先 `DirectML → CPU`（兼容 NVIDIA / AMD / 核显，免装 CUDA 工具链）；
- **Linux 或无可用 GPU**：直接回退 `CPU`；
- **用户可控**：在偏好设置中提供「加速策略」（`自动（优先 GPU）` / `仅 CPU`），持久化到 `~/.wredaction/settings.json`，后续接入真实 ONNX Runtime / llama.cpp 推理引擎时直接复用该执行契约。

## Considered Options

- **仅支持纯 CPU**：无法发挥 Apple Silicon 与现代办公本核显/独显性能，批量长文档脱敏耗时较长。
- **要求用户安装 CUDA / Python 环境**：违背政企内网零依赖、开箱即用定位，且安装包体积和维护成本过高。
- **按硬件拆分为 CPU / GPU 两套独立模型包**：维护和 U 盘分发成本翻倍，而 ONNX 与 GGUF 格式本身即可跨硬件后端通用。
