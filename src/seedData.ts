import { OfflineModelInfo, QueueDoc } from "./types";

export const DEFAULT_WHITELIST: string[] = [
  "国务院",
  "国资委",
  "国家发改委",
  "发改委",
  "财政部",
  "财务部",
  "集团党组",
];

export const DEFAULT_DICT_RAW = `华东能源集团有限公司 | 华东能源 | 华东能源集团 => 企
海湾二期风电项目 | 海湾二期 => 项
明远机电设备有限公司 | 明远机电 => 企
星河电力工程局 => 企`;

export const INITIAL_DOCS: QueueDoc[] = [
  {
    id: "d1",
    name: "海湾二期补充投资请示.docx",
    ext: "docx",
    selected: true,
    content: `关于海湾二期风电项目追加投资的请示

华东能发〔2026〕18号

根据国务院、国资委及国家发改委关于加快海上风电建设的部署要求，华东能源集团有限公司（以下简称“华东能源”）拟对海湾二期风电项目追加资本金投资 4850.5 万元，用于明远机电设备有限公司主机设备增补采购。

项目联系人：李明华，电话 13812345678，身份证号 11010519491231002X，邮箱 liminghua@huadong-energy.cn。
请集团财务部协助审核并批复。`,
  },
  {
    id: "d2",
    name: "设备采购与供应商台账.xlsx",
    ext: "xlsx",
    selected: true,
    content: `海湾二期风电项目核心设备供应商台账

1. 明远机电设备有限公司（简称明远机电）
   统一社会信用代码：91310000MA1FL3B26F
   合同金额：3200万元
   对接人：王志强，手机 13987654321，结算卡号 6222020200012345670

2. 星河电力工程局
   合同金额：1650.5万元
   负责人：林晓梅，邮箱 linxm@xinghe.cn`,
  },
  {
    id: "d3",
    name: "OA审批接口排障记录.txt",
    ext: "txt",
    selected: true,
    content: `华东能源 OA 审批接口排障记录

2026-04-10 14:20 经办人：赵明 排查海湾二期立项审批同步超时问题。
内网网关地址：10.24.8.15，数据库备节点：192.168.12.44。
内部接口域名：oa-gateway.huadong.internal。
测试调用密钥：sk-prod-9876543210abcdef，排查后需及时轮换。`,
  },
  {
    id: "d4",
    name: "2026一季度重点工程纪要.docx",
    ext: "docx",
    selected: false,
    content: `【内部资料 · 注意保存】

华东能源集团有限公司 2026 年一季度重点工程调度会纪要

会议由陈经理主持，通报了海湾二期风电项目进度及国资委考核指标完成情况。本纪要涉及工作秘密，仅限集团党组及处室内部传阅。`,
  },
];

export const DEFAULT_MODELS: OfflineModelInfo[] = [
  {
    id: "astrlink",
    name: "AstrLink Guard",
    size: "39 MB",
    ramMb: 160,
    runtime: "INT8 ONNX · GPU/CPU",
    badge: "默认内置",
    badgeRec: false,
    desc: "轻量级隐私 NER 基线，冷启动快，适合 8G 内存普通办公本。",
    installed: true,
    enabled: true,
    localPath: null,
    installOrigin: "builtin",
    verificationStatus: "builtin",
    downloadAvailable: false,
    artifactFilename: "astrlink-guard-int8.onnx",
    expectedBytes: null,
    expectedSha256: null,
    installedAt: null,
  },
  {
    id: "uie",
    name: "百度 PaddleNLP UIE-nano",
    size: "75 MB",
    ramMb: 240,
    runtime: "ONNX INT8 · GPU/CPU",
    badge: "中文机构推荐",
    badgeRec: true,
    desc: "中文命名实体抽取表现突出，擅长识别合作单位、下属子公司与项目名称。",
    installed: false,
    enabled: false,
    localPath: null,
    installOrigin: null,
    verificationStatus: null,
    downloadAvailable: false,
    artifactFilename: "uie-nano-int8.onnx",
    expectedBytes: null,
    expectedSha256: null,
    installedAt: null,
  },
  {
    id: "aiguard",
    name: "浙大 AIguard-0.6B-PII-Chinese",
    size: "420 MB",
    ramMb: 680,
    runtime: "GGUF Q4 · GPU/CPU",
    badge: "中文证件/地址",
    badgeRec: false,
    desc: "专为中文隐私保护微调，覆盖 21 类国内证件号与详细地址。",
    installed: false,
    enabled: false,
    localPath: null,
    installOrigin: null,
    verificationStatus: null,
    downloadAvailable: false,
    artifactFilename: "aiguard-0.6b-pii-q4.gguf",
    expectedBytes: null,
    expectedSha256: null,
    installedAt: null,
  },
  {
    id: "lfm25",
    name: "Liquid AI LFM2.5-Encoder-350M",
    size: "350 MB",
    ramMb: 520,
    runtime: "ONNX · GPU/CPU",
    badge: "中英多语言",
    badgeRec: false,
    desc: "新一代轻量多语言编码器，中英混排、代码片段与 API 密钥召回均衡。",
    installed: false,
    enabled: false,
    localPath: null,
    installOrigin: null,
    verificationStatus: null,
    downloadAvailable: false,
    artifactFilename: "lfm25-encoder-350m.onnx",
    expectedBytes: null,
    expectedSha256: null,
    installedAt: null,
  },
];
