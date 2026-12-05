# 悟鸣文档脱敏专家（Wuming Redaction）

本机离线文档脱敏与无损还原桌面软件，涵盖文档脱敏、还原映射与本地离线模型管理。

## Language

### 离线模型管理

**离线模型 (Offline Model)**:
运行在本机、用于脱敏补漏（L3）的本地隐私实体识别模型；文档识别与脱敏全程不向外部发送任何文本。
_Avoid_: 在线模型、云端模型

**模型包 (Model Package)**:
单个**离线模型**在本地磁盘上的标准文件集合，是安装、完整性校验、卸载与后续推理加载的最小单位。
_Avoid_: 权重文件、单个模型文件

**一键在线下载 (One-Click Model Download)**:
由用户显式点击触发、软件按需联网自动拉取**模型包**并完成校验与安装的方式；绝不在启动或后台静默发起请求。
_Avoid_: 静默下载、后台自动下载

**手动导入 (Manual Model Import)**:
用户通过本地文件选择器导入单文件或离线压缩包，或直接将文件放入本地模型目录后扫描识别的安装方式，面向内网与 U 盘分发场景。
_Avoid_: 离线同步

**严格纯离线模式 (Strict Offline Mode)**:
彻底禁用应用内**一键在线下载**的安全开关；开启后软件不发起任何外网请求，仅允许通过**手动导入**安装**模型包**。
_Avoid_: 断网模式、飞行模式

**模型下载源 (Model Source)**:
托管**模型包**的远端下载地址，包含内置的国内优先主源、回退备用源以及用户可配置的自定义镜像或内网源。
_Avoid_: 模型仓库、CDN

**内置启发式基线 (Built-in Heuristic Baseline)**:
随软件默认可用、零权重体积、不可卸载的本地上下文规则补漏器（原 `AstrLink Guard` 槽位），保证用户在未下载任何神经网络**模型包**时仍具备基础 L3 识别能力。
_Avoid_: 默认内置 ONNX 模型、兜底正则

**Token 分类模型包 (TokenClassification Model Package)**:
遵循标准 HuggingFace BIO 序列标注协议的 ONNX **模型包**，包含推理权重（`.onnx`）、分词器（`tokenizer.json`）与标签映射配置（`config.json` 中的 `id2label`）。
_Avoid_: 裸权重、Prompt 模型

**推理会话缓存 (Inference Session Cache)**:
按需懒加载并常驻内存的本地 ONNX Runtime 推理会话实例，跨文档复用以消除重复冷启动开销，并在模型卸载或**加速策略**切换时自动释放。
_Avoid_: 全局模型单例

**校验状态 (Verification Status)**:
标识本地已安装**模型包**的完整性来源，区分通过官方校验值核验的「已验证」与用户自备且未登记官方哈希的「未验证（自定义导入）」。
_Avoid_: 信任等级、签名状态

**计算后端 (Execution Backend)**:
执行**离线模型**本地推理的硬件加速运行时通道（如 macOS 上的 CoreML / Metal、Windows 上的 DirectML，以及跨平台兜底的 CPU）。
_Avoid_: 显卡驱动、推理框架

**加速策略 (Acceleration Policy)**:
用户选择**离线模型**运行设备的方式：默认「自动（优先 GPU，不可用时回退 CPU）」，也可切换为「仅 CPU」用于兼容或省电场景。
_Avoid_: 硬件开关、CUDA 模式
