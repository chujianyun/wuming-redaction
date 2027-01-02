import { singlePassReplace } from "./utils/exportFilename";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import { version as appVersion } from "../package.json";
import { DEFAULT_MODELS } from "./seedData";
import { findAddressRanges, mergeAdjacentRegionAddressSpans } from "./utils/addressRules";
import { findContactExtraRanges, findSocialAccountRanges } from "./utils/contactRules";
import { isOwnFake } from "./utils/fakeNumbers";
import { PHONE_PATTERNS, phonesIn } from "./utils/phoneRules";
import { buildTableValues } from "./utils/tableFieldRules";
import { findDateRanges, splitSandwichDateRange, type DateRuleOptions } from "./utils/dateRules";
import { findDocNoRanges } from "./utils/docNoRules";
import { detectSelectionSessionHint } from "./utils/dictCategories";
import { extractKeptEntitySuffix, splitAffixedPlaceholder } from "./utils/entitySuffix";
import {
  extractAnchorRegionStemsFromSpans,
  findContextualShortRegionSpans,
  findRegionRanges,
  mergeAdjacentRegionSpans,
} from "./utils/regionRules";
import { resolvePublicOrgSpans } from "./utils/publicOrgRules";
import { findWhitelistRanges, resolveGeneralOrgSpans } from "./utils/generalOrgRules";
import { LawTitles } from "./utils/lawTitles";
import { findUrlAndDomainRanges } from "./utils/urlRules";
import {
  chooseCollisionFreeScaleFactor,
  fixedToScaleFactor,
  formatAliasSuffix,
  formatDocNoPlaceholderKeepYear,
  formatPartialDatePlaceholder,
  hasStandaloneTokenInCorpus,
  hashStringsToSeed,
  maskEntity,
  scaleAmountText,
  SyntheticGenerator,
} from "./utils/synthetic";
import {
  buildDepartmentTomlFilename,
  buildProfileExportFilename,
  buildStandaloneWmapFilename,
} from "./utils/exportFilename";
import { DEFAULT_RULE_CONFIG, dictSwitch, normalizeRules } from "./utils/ruleSwitches";
import { DEFAULT_DROP_EFFECT_STYLE, normalizeDropEffectStyle } from "./utils/dropEffects";
import {
  findOrgRemainders,
  findSuspectRanges,
  ID_CARD_RE,
  isGenericTitle,
  splitsNumber,
  validIdCard,
  validLuhn,
  validUscc,
  type SuspectRange,
} from "./utils/suspectRules";
import {
  ActiveModelBackendInfo,
  AppSettings,
  BatchLegacyConvertResult,
  BatchOperationProgress,
  BatchRedactionOutput,
  BurnSessionReport,
  CATEGORY_CODE,
  CODE_TO_CATEGORY,
  CleanupOldBatchesResult,
  isReservedCustomTagCode,
  LegacyConverterCapability,
  LegacyConvertProgress,
  MatchedMappingHistory,
  ComputePreference,
  CustomTag,
  DictBackupSummary,
  DictGroup,
  DictionaryProfile,
  DiscoveredTerm,
  DocRedactionResult,
  DocRestoreResult,
  DocumentMetadataSummary,
  EntityCategory,
  ExecutionProviderKind,
  ExportAuditSummary,
  ExportDirInfo,
  ExportStorageStats,
  FileAuditResult,
  HardwareAccelerationInfo,
  WmapCandidate,
  HiddenMetadataItem,
  ImportedDepartmentConfig,
  LoadedDictionaryProfile,
  LoadedFile,
  TableField,
  MappingEntry,
  MappingHistoryStats,
  MatchSource,
  MAX_CUSTOM_TAGS,
  OpenedFilesBatch,
  ModelDownloadProgress,
  OfflineModelInfo,
  OutboundRequestRecord,
  PlaceholderStyle,
  ProfilesBootstrapResult,
  RedactedSegment,
  ResidualFinding,
  RedactionProfile,
  RedactionProfileSummary,
  RestoreSegment,
  RuleConfig,
  FeedbackSubmission,
  InspectedFeedbackFile,
  SecurityStatus,
  ThemeMode,
  UpdateStatus,
  effectiveDictGroupCode,
  exportExt,
  isOfficeExt,
  isValidCustomTagCode,
} from "./types";

export const APP_FALLBACK_VERSION = appVersion;

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function bracketsForStyle(style: PlaceholderStyle): [string, string] {
  return style === "lenticular" ? ["【", "】"] : ["〔", "〕"];
}

export function parseDictDsl(raw: string, autoTerms: Set<string>): DictGroup[] {
  const groups: DictGroup[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const arrowIdx = trimmed.indexOf("=>");
    const left = arrowIdx >= 0 ? trimmed.slice(0, arrowIdx).trim() : trimmed;
    const rightRaw = arrowIdx >= 0 ? trimmed.slice(arrowIdx + 2).trim() : "词";
    const eqIdx = rightRaw.indexOf("=");
    const rightCode = eqIdx > 0 ? rightRaw.slice(0, eqIdx).trim() || "自" : rightRaw;
    const customReplacement =
      eqIdx > 0 ? rightRaw.slice(eqIdx + 1).trim() || undefined : undefined;
    const builtin = CODE_TO_CATEGORY[rightCode];
    const category: EntityCategory = builtin ?? "term";
    const customCode =
      !builtin && isValidCustomTagCode(rightCode) ? rightCode : undefined;
    const parts = left
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      groups.push({
        primary: parts[0],
        aliases: parts.slice(1),
        category,
        ...(customCode ? { customCode } : {}),
        ...(customReplacement ? { customReplacement } : {}),
        autoAdded: autoTerms.has(parts[0]),
      });
    }
  }
  return groups;
}

export function serializeDictDsl(groups: DictGroup[]): string {
  return groups
    .map((g) => {
      const code = effectiveDictGroupCode(g);
      const rep = g.customReplacement?.trim();
      const right = rep ? `${code}=${rep}` : code;
      return `${[g.primary, ...g.aliases].join(" | ")} => ${right}`;
    })
    .join("\n");
}

function browserFallbackRedactBatch(
  docs: Array<{ id: string; name: string; content: string; tableFields?: TableField[] }>,
  whitelist: string[],
  dictRaw: string,
  autoDictTerms: string[],
  rules: RuleConfig,
  offlineModelEnabled: boolean,
  enabledModelIds?: string[],
  computePreference?: ComputePreference,
  sessionTerms?: DictGroup[]
): BatchRedactionOutput {
  const wl = new Set(whitelist.map((s) => s.trim()).filter(Boolean));
  // Terms confirmed one by one in this session apply whatever the rule switches say.
  const groups = [
    ...(sessionTerms ?? []),
    ...parseDictDsl(dictRaw, new Set(autoDictTerms)).filter((g) => {
      const key = dictSwitch(g.category);
      return key === null || rules[key];
    }),
  ];
  const dictEntries: Array<{ term: string; category: EntityCategory; customCode?: string }> = [];
  const dictTermSet = new Set<string>();
  const customReplacementLookup = new Map<string, string>();
  for (const g of groups) {
    const rep = g.customReplacement?.trim();
    for (const term of [g.primary, ...g.aliases]) {
      if (term && !wl.has(term) && !dictTermSet.has(term)) {
        dictTermSet.add(term);
        dictEntries.push({
          term,
          category: g.category,
          ...(g.customCode ? { customCode: g.customCode } : {}),
        });
        if (rep && !customReplacementLookup.has(term)) {
          customReplacementLookup.set(term, rep);
        }
      }
    }
  }
  dictEntries.sort((a, b) => b.term.length - a.term.length);

  const [lb, rb] = bracketsForStyle(rules.placeholderStyle);
  const aliasLookup = new Map<string, { groupId: number; aliasSlot: number; code: string }>();
  groups.forEach((g, gid) => {
    const code =
      g.customCode && isValidCustomTagCode(g.customCode)
        ? g.customCode.trim()
        : CATEGORY_CODE[g.category];
    const activeTerms: string[] = [];
    for (const t of [g.primary, ...g.aliases]) {
      const trimmed = t.trim();
      if (trimmed && !wl.has(trimmed) && !activeTerms.includes(trimmed)) {
        activeTerms.push(trimmed);
      }
    }
    activeTerms.forEach((term, slot) => {
      if (!aliasLookup.has(term)) {
        aliasLookup.set(term, { groupId: gid, aliasSlot: slot, code });
      }
    });
  });

  const batchSeed = hashStringsToSeed(docs.map((d) => d.content));
  let activeScaleFactor: number | null = null;
  const needHaystack =
    rules.redactionMode === "synthetic" ||
    (rules.amountProportionalScale && rules.redactionMode !== "mask");
  const corpusHaystack = needHaystack ? docs.map((d) => d.content).join("\n") : "";

  type AllocState = {
    counters: Map<string, number>;
    groupBaseIndex: Map<string, number>;
    origMap: Map<string, MappingEntry>;
    usedTokens: Set<string>;
    ordered: MappingEntry[];
    synthetic: SyntheticGenerator;
    corpusHaystack: string;
  };
  const dateOpts: DateRuleOptions = {
    year: rules.dateYear,
    month: rules.dateMonth,
    day: rules.dateDay,
  };
  const allDateComponents = dateOpts.year && dateOpts.month && dateOpts.day;
  const makeAllocState = (haystack: string): AllocState => ({
    counters: new Map(),
    groupBaseIndex: new Map(),
    origMap: new Map(),
    usedTokens: new Set(),
    ordered: [],
    synthetic: new SyntheticGenerator(batchSeed, haystack, dateOpts),
    corpusHaystack: haystack,
  });
  const sharedState = makeAllocState(corpusHaystack);
  const globalDiscovered: DiscoveredTerm[] = [];
  const globalDiscoveredSet = new Set<string>();

  const allocate = (
    text: string,
    category: EntityCategory,
    source: MatchSource,
    confidence: number | undefined,
    state: AllocState,
    customCode?: string
  ): MappingEntry => {
    const existing = state.origMap.get(text);
    if (existing) return existing;
    const code =
      customCode && isValidCustomTagCode(customCode)
        ? customCode.trim()
        : CATEGORY_CODE[category];
    const aliasInfo =
      rules.linkAliasTokens && aliasLookup.get(text)?.code === code
        ? aliasLookup.get(text)
        : undefined;

    let token = "";
    const explicitRep = source === "dict" ? customReplacementLookup.get(text) : undefined;
    if (rules.redactionMode === "mask") {
      token = maskEntity(text, category, dateOpts);
    } else if (explicitRep) {
      token = explicitRep;
      state.synthetic.markUsed(token);
    } else if (rules.redactionMode === "synthetic") {
      if (category === "amount") {
        token = state.synthetic.nextSyntheticAmount(text, activeScaleFactor);
      } else {
        token = state.synthetic.generate(
          text,
          category,
          aliasInfo?.groupId,
          aliasInfo?.aliasSlot ?? 0,
          rules.keepEntitySuffix
        );
      }
    } else {
      if (category === "amount" && activeScaleFactor !== null) {
        const scaled = scaleAmountText(text, activeScaleFactor);
        if (
          scaled &&
          scaled !== text &&
          !state.usedTokens.has(scaled) &&
          !hasStandaloneTokenInCorpus(state.corpusHaystack, scaled)
        ) {
          token = scaled;
        }
      }
      if (!token) {
        if (category === "date" && source === "regex" && !allDateComponents) {
          const partial = formatPartialDatePlaceholder(
            text,
            dateOpts,
            rules.keepEntitySuffix,
            (subCode) => {
              const next = (state.counters.get(subCode) ?? 0) + 1;
              state.counters.set(subCode, next);
              return `${lb}${subCode}${String(next).padStart(2, "0")}${rb}`;
            }
          );
          if (partial) token = partial;
        }
      }
      if (!token) {
        if (aliasInfo) {
          const gKey = `${code}:${aliasInfo.groupId}`;
          let baseIdx = state.groupBaseIndex.get(gKey);
          if (baseIdx === undefined) {
            baseIdx = (state.counters.get(code) ?? 0) + 1;
            state.counters.set(code, baseIdx);
            state.groupBaseIndex.set(gKey, baseIdx);
          }
          token = `${lb}${code}${String(baseIdx).padStart(2, "0")}${formatAliasSuffix(aliasInfo.aliasSlot)}${rb}`;
        } else {
          const next = (state.counters.get(code) ?? 0) + 1;
          state.counters.set(code, next);
          token = `${lb}${code}${String(next).padStart(2, "0")}${rb}`;
        }
        if (category === "doc_no" && !rules.dateYear) {
          const keptDoc = formatDocNoPlaceholderKeepYear(text, token, rules.keepEntitySuffix);
          if (keptDoc) {
            token = keptDoc;
          } else if (rules.keepEntitySuffix) {
            const kept = extractKeptEntitySuffix(text, category);
            if (kept) token += kept;
          }
        } else if (rules.keepEntitySuffix) {
          const kept = extractKeptEntitySuffix(text, category);
          if (kept) token += kept;
        }
      }
    }

    state.usedTokens.add(token);
    state.synthetic.markUsed(token);
    const entry: MappingEntry = {
      token,
      orig: text,
      category,
      source,
      ...(confidence !== undefined ? { confidence } : {}),
    };
    state.origMap.set(text, entry);
    state.ordered.push(entry);
    return entry;
  };

  const tableValuesIn = buildTableValues(docs, rules, wl, isOwnFake, (text) =>
    findSocialAccountRanges(text, wl, rules.email).map((r) => r.text),
    (text) => (rules.phone ? phonesIn(text, wl) : [])
  );

  type Cand = {
    start: number;
    end: number;
    text: string;
    category: EntityCategory;
    customCode?: string;
    source: MatchSource;
    confidence?: number;
  };
  const prio: Record<MatchSource, number> = { dict: 3, regex: 2, model: 1 };

  const pass1Docs = docs.map((doc) => {
    const cands: Cand[] = [];

    const tableValues = tableValuesIn(doc);
    for (const r of tableValues.redact) cands.push({ ...r, source: "regex" });
    const suspects = [...findSuspectRanges(doc.content, rules, wl), ...tableValues.suspects];

    for (const { term, category, customCode } of dictEntries) {
      let pos = 0;
      while ((pos = doc.content.indexOf(term, pos)) !== -1) {
        if (!splitsNumber(doc.content, pos, pos + term.length, category)) {
          cands.push({
            start: pos,
            end: pos + term.length,
            text: term,
            category,
            ...(customCode ? { customCode } : {}),
            source: "dict",
          });
        }
        pos += term.length;
      }
    }

    if (rules.person) {
      if (offlineModelEnabled) {
        const baijiaxing =
          "赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳酆鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚程嵇邢滑裴陆荣翁荀羊於惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴郁胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍却璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓公肖付闫覃涂牟岳芦丛麦冼邝区苟敬漆帅鄢谌粟闭商迟仝佟隋";
        const compound =
          "欧阳|司马|诸葛|上官|皇甫|慕容|端木|东方|独孤|南宫|夏侯|公孙|宇文|长孙|司徒|司空|令狐|轩辕|百里|呼延|西门|东郭|南门|公羊|赫连|澹台|太史|闻人|尉迟|宗政|濮阳|申屠|钟离|鲜于|拓跋|仲孙|左丘|谷梁";
        const reLabel = new RegExp(
          `(?:联系人|负责人|经办人|签发人|审核人|汇报人|主讲人|参会人员|对接人|审批人|拟稿人|姓名|持卡人|收件人|户名)[：:]\\s*((?:(?:${compound})|[${baijiaxing}])[\\u4e00-\\u9fa5]{1,2})`,
          "g"
        );
        const reTitle = new RegExp(
          `((?:(?:${compound})|[王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤])[\\u4e00-\\u9fa5]{0,2}(?:经理|主任|部长|处长|局长|科长|院长|书记|总工|总监))`,
          "g"
        );
        const REN_VERB_PREV_CHARS =
          "担拟现兼新原出接继留续转改升调挂委聘选曾历连卸离前代暂复再后并已将欲";
        const isRenVerbTitle = (text: string, start: number, hit: string): boolean => {
          const prefix = hit.replace(/(?:经理|主任|部长|处长|局长|科长|院长|书记|总工|总监)$/, "");
          if (prefix === "任") {
            return start > 0 && REN_VERB_PREV_CHARS.includes(text.charAt(start - 1));
          }
          return prefix.length === 2 && prefix[1] === "任" && REN_VERB_PREV_CHARS.includes(prefix[0]);
        };
        const wlRangesForModel = findWhitelistRanges(doc.content, wl);
        for (const [re, conf, isTitleRe] of [
          [reLabel, 0.92, false],
          [reTitle, 0.78, true],
        ] as Array<[RegExp, number, boolean]>) {
          let m: RegExpExecArray | null;
          while ((m = re.exec(doc.content)) !== null) {
            const val = m[1];
            const start = m.index + m[0].length - val.length;
            const end = start + val.length;
            if (
              !wl.has(val) &&
              !wlRangesForModel.some(([ws, we]) => ws <= start && end <= we) &&
              !(isTitleRe && isRenVerbTitle(doc.content, start, val))
            ) {
              const range = { start, end, text: val, category: "person" as const };
              if (isGenericTitle(val)) {
                suspects.push({ ...range, reason: "可能只是职位，不是人名" });
              } else {
                const effConf =
                  isTitleRe && /^[任向于]/.test(val) ? 0.6 : conf;
                cands.push({ ...range, source: "model", confidence: effConf });
              }
            }
          }
        }
      }
    }

    const addRegex = (
      re: RegExp,
      category: EntityCategory,
      group = 0,
      valid: (val: string) => boolean = () => true,
      confidence: (val: string) => number | undefined = () => undefined
    ) => {
      let m: RegExpExecArray | null;
      while ((m = re.exec(doc.content)) !== null) {
        const val = m[group];
        if (!val || wl.has(val) || !valid(val)) continue;
        const start = group === 0 ? m.index : m.index + m[0].indexOf(val);
        cands.push({ start, end: start + val.length, text: val, category, source: "regex", confidence: confidence(val) });
      }
    };

    const isValidCnProvincePrefix = (id: string) => {
      const code = Number(id.slice(0, 2));
      return (
        (code >= 11 && code <= 15) ||
        (code >= 21 && code <= 23) ||
        (code >= 31 && code <= 37) ||
        (code >= 41 && code <= 46) ||
        (code >= 50 && code <= 54) ||
        (code >= 61 && code <= 65) ||
        code === 71 ||
        code === 81 ||
        code === 82
      );
    };

    if (rules.phone) {
      for (const re of PHONE_PATTERNS) addRegex(re, "phone", 1);
    }
    if (rules.idCard) {
      addRegex(/(?:^|[^0-9A-Za-z])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?=[^0-9A-Za-z]|$)/g, "id_card", 1, undefined, (v) => (validIdCard(v) ? undefined : 0.8));
      addRegex(
        /(?:^|[^0-9A-Za-z])([1-9]\d{5}\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3})(?=[^0-9A-Za-z]|$)/g,
        "id_card",
        1,
        isValidCnProvincePrefix
      );
    }
    if (rules.passport) {
      addRegex(
        /(?:^|[^0-9A-Za-z_-])((?:[EG]\d{8}|E[A-HJ-NP-Z]\d{7}|[HM]\d{8}(?:\d{2})?))(?=[^0-9A-Za-z_-]|$)/g,
        "id_card",
        1
      );
      addRegex(
        /(?:护照号?|护照编号|台胞证号?|港澳通行证号?|通行证号?|台湾居民来往大陆通行证)[ \t]*[：:=为]?[ \t]*([A-Za-z]{0,2}\d{7,10})(?=[^0-9A-Za-z]|$)/g,
        "id_card",
        1
      );
    }
    const codes = cands.length;
    if (rules.bankCard) {
      const bankCardRe = /(?:^|[^0-9])(\d{16,19})(?=[^0-9]|$)/g;
      const joins = (c: string) => /^[A-Za-z0-9_/=#&?-]$/.test(c);
      let m: RegExpExecArray | null;
      while ((m = bankCardRe.exec(doc.content)) !== null) {
        const val = m[1];
        if (!val || wl.has(val)) continue;
        const start = m.index + m[0].indexOf(val);
        const end = start + val.length;
        if (validLuhn(val)) {
          cands.push({ start, end, text: val, category: "bank_card", source: "regex" });
        } else if (/^(62|4|5[1-5])/.test(val)) {
          const prev = doc.content.charAt(start - 1);
          const next = doc.content.charAt(end);
          const clean =
            !joins(prev) &&
            prev !== "." &&
            !joins(next) &&
            !(next === "." && /^[A-Za-z0-9]$/.test(doc.content.charAt(end + 1)));
          if (clean) {
            cands.push({ start, end, text: val, category: "bank_card", source: "regex", confidence: 0.8 });
          }
        }
      }
      addRegex(
        /(?:对公账号|对公账户|开户行账号|银行账号|收款账号|基本户账号|结算账号|公司账号|汇款账号)[ \t]*[：:=为]?[ \t]*(\d{12,25})(?=[^0-9]|$)/g,
        "bank_card",
        1
      );
    }
    if (rules.creditCode) {
      addRegex(/(?:^|[^0-9A-Z])([0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10})(?=[^0-9A-Z]|$)/g, "credit_code", 1, validUscc);
    }
    if (!rules.idCard) {
      // Some ID numbers also match card prefixes or checksums. They are still ID numbers, which the user chose to keep.
      const ids = [...doc.content.matchAll(ID_CARD_RE)];
      const kept = cands
        .splice(codes)
        .filter((c) => !ids.some((m) => c.start < m.index + m[0].length && m.index < c.end));
      cands.push(...kept);
    }
    if (rules.email) {
      addRegex(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "email", 0);
    }
    if (rules.licensePlate || rules.socialAccount) {
      for (const r of findContactExtraRanges(
        doc.content,
        {
          licensePlate: rules.licensePlate,
          socialAccount: rules.socialAccount,
        },
        wl,
        rules.email
      )) {
        cands.push({ ...r, source: "regex" });
      }
    }
    if (rules.amount) {
      const claimedAmountRanges: Array<[number, number]> = [];
      const overlapsClaimed = (start: number, end: number) =>
        claimedAmountRanges.some(([s, e]) => !(end <= s || start >= e));

      const addAmountRegex = (
        re: RegExp,
        targetGroup: number,
        predicate: (val: string) => boolean = () => true
      ) => {
        let m: RegExpExecArray | null;
        while ((m = re.exec(doc.content)) !== null) {
          const fullVal = m[0];
          const targetVal = m[targetGroup];
          if (!fullVal || !targetVal) continue;
          const fullStart = m.index;
          const fullEnd = fullStart + fullVal.length;
          if (overlapsClaimed(fullStart, fullEnd)) continue;
          if (!predicate(targetVal)) continue;
          claimedAmountRanges.push([fullStart, fullEnd]);
          if (wl.has(fullVal) || wl.has(targetVal)) continue;
          const start = targetGroup === 0 ? fullStart : fullStart + fullVal.indexOf(targetVal);
          cands.push({
            start,
            end: start + targetVal.length,
            text: targetVal,
            category: "amount",
            source: "regex",
          });
        }
      };

      const prefixTarget = rules.keepAmountUnit ? 1 : 0;
      addAmountRegex(
        /(?:¥|￥|\$|€|£)[ \t]*(\d+(?:,\d{3})*(?:\.\d+)?)(?:[ \t]*(?:(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万|亿))?/g,
        prefixTarget
      );
      addAmountRegex(
        /(?:¥|￥|\$|€|£)[ \t]*[\[【（(〔][ \t]*(\d+(?:,\d{3})*(?:\.\d+)?)(?:[ \t]*[\]】）)〕])?(?:[ \t]*(?:(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万|亿))?/g,
        prefixTarget
      );
      addAmountRegex(
        /(?<![A-Za-z])(?:RMB|CNY|USD|EUR|HKD|GBP|JPY)[ \t]*(\d+(?:,\d{3})*(?:\.\d+)?)(?:[ \t]*(?:(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万|亿))?/g,
        prefixTarget
      );
      addAmountRegex(
        /(?<![A-Za-z])(?:RMB|CNY|USD|EUR|HKD|GBP|JPY)[ \t]*[\[【（(〔][ \t]*(\d+(?:,\d{3})*(?:\.\d+)?)(?:[ \t]*[\]】）)〕])?(?:[ \t]*(?:(?:万|亿|千|百)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)|万|亿))?/g,
        prefixTarget
      );

      const suffixTarget = rules.keepAmountUnit ? 1 : 0;
      addAmountRegex(
        /(\d+(?:,\d{3})*(?:\.\d+)?)[ \t]*(?:万|亿)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)/g,
        suffixTarget
      );
      addAmountRegex(
        /[\[【（(〔][ \t]*(\d+(?:,\d{3})*(?:\.\d+)?)[ \t]*[\]】）)〕][ \t]*(?:万|亿)?(?:元|人民币|美元|美金|欧元|港元|港币|英镑|日元)/g,
        suffixTarget
      );

      addAmountRegex(
        /(?:人民币[ \t]*)?([壹贰叁肆伍陆柒捌玖零拾佰仟万亿]*[壹贰叁肆伍陆柒捌玖][壹贰叁肆伍陆柒捌玖零拾佰仟万亿]*(?:元|圆)(?:[零壹贰叁肆伍陆柒捌玖角分]*[整正]?)?)/g,
        1
      );
      addAmountRegex(
        /(?:人民币[ \t]*)?[\[【（(〔][ \t]*([壹贰叁肆伍陆柒捌玖零拾佰仟万亿]*[壹贰叁肆伍陆柒捌玖][壹贰叁肆伍陆柒捌玖零拾佰仟万亿]*)[ \t]*[\]】）)〕][ \t]*(?:元|圆)(?:[零壹贰叁肆伍陆柒捌玖角分]*[整正]?)?/g,
        1
      );
      addAmountRegex(
        /人民币[ \t]*([壹贰叁肆伍陆柒捌玖零拾佰仟万亿]{2,}[整正]?)/g,
        1,
        (val) => /[壹贰叁肆伍陆柒捌玖]/.test(val)
      );
      addAmountRegex(
        /人民币[ \t]*[\[【（(〔][ \t]*([壹贰叁肆伍陆柒捌玖零拾佰仟万亿]{2,}[整正]?)[ \t]*[\]】）)〕]/g,
        1,
        (val) => /[壹贰叁肆伍陆柒捌玖]/.test(val)
      );
    }
    if (rules.docNo) {
      for (const r of findDocNoRanges(doc.content, wl)) {
        cands.push({ ...r, category: "doc_no", source: "regex" });
      }
    }
    if (rules.dateYear || rules.dateMonth || rules.dateDay) {
      for (const r of findDateRanges(doc.content, wl, dateOpts)) {
        if (rules.redactionMode === "placeholder" && rules.dateYear && !rules.dateMonth && rules.dateDay) {
          const split = splitSandwichDateRange(r);
          if (split) {
            cands.push({ ...split[0], category: "date", source: "regex" });
            cands.push({ ...split[1], category: "date", source: "regex" });
            continue;
          }
        }
        cands.push({ ...r, category: "date", source: "regex" });
      }
    }
    if (rules.regionAdmin || rules.regionTown) {
      for (const r of findRegionRanges(
        doc.content,
        {
          admin: rules.regionAdmin,
          town: rules.regionTown,
          mergeAdjacent: false,
        },
        wl
      )) {
        cands.push({ ...r, source: "regex" });
      }
    }
    if (rules.regionAddress) {
      for (const r of findAddressRanges(doc.content, wl)) {
        cands.push({ ...r, source: "regex" });
      }
    }
    if (rules.secret) {
      addRegex(
        /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g,
        "secret",
        0
      );
      addRegex(
        /((?:mysql|postgres|postgresql|redis|rediss|mongodb(?:\+srv)?|amqp|amqps):\/\/[^/\s:@"'<>]+:[^/\s@"'<>]+@[^\s"'<>，。；、）)】〕]+)/gi,
        "secret",
        1
      );
      addRegex(
        /(https?:\/\/(?:qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?[^\s"'<>，。；、）)】〕]+|open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9-]+|oapi\.dingtalk\.com\/robot\/send\?[^\s"'<>，。；、）)】〕]+|hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+))/gi,
        "secret",
        1
      );
      addRegex(
        /(?:^|[^0-9A-Za-z_.-])(eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})(?=[^0-9A-Za-z_.-]|$)/g,
        "secret",
        1
      );
      addRegex(
        /(?:^|[^0-9A-Za-z_-])(sk-[a-zA-Z0-9_-]{12,}|AKIA[0-9A-Z]{16}|LTAI[0-9A-Za-z]{16,24}|AKID[0-9A-Za-z]{30,36}|github_pat_[A-Za-z0-9_]{22,}|gh[pousr]_[a-zA-Z0-9]{20,})(?=[^0-9A-Za-z_-]|$)/g,
        "secret",
        1
      );
    }
    if (rules.ip) {
      addRegex(/(?:^|[^0-9.])((?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3})(?=[^0-9.]|$)/g, "ip", 1);
      addRegex(
        /(?:^|[^0-9A-Fa-f:])((?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{1,4}){0,5}|::(?:[0-9A-Fa-f]{1,4}:){0,5}[0-9A-Fa-f]{1,4})(?=[^0-9A-Fa-f:]|$)/g,
        "ip",
        1,
        (v) => v !== "::1" && v !== "::" && (v.includes("::") || v.split(":").length === 8)
      );
    }
    if (rules.publicIp) {
      const ipv4Re = /(?:^|[^0-9.])(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?=[^0-9.]|$)/g;
      let m: RegExpExecArray | null;
      while ((m = ipv4Re.exec(doc.content)) !== null) {
        const val = m[1];
        if (!val || wl.has(val)) continue;
        const octets = val.split(".").map(Number);
        if (octets.some((o) => Number.isNaN(o) || o > 255)) continue;
        const [a, b] = octets;
        if (
          a === 0 ||
          a === 10 ||
          a === 127 ||
          (a === 172 && b >= 16 && b <= 31) ||
          (a === 192 && b === 168) ||
          (a === 169 && b === 254) ||
          a >= 224
        ) {
          continue;
        }
        const start = m.index + m[0].indexOf(val);
        const before = doc.content.slice(0, start).trimEnd();
        const prevChar = doc.content.charAt(start - 1);
        if (
          /[A-Za-z]/.test(prevChar) ||
          /(?:v\.?|ver|version|release|版本号?)$/i.test(before)
        ) {
          continue;
        }
        cands.push({ start, end: start + val.length, text: val, category: "ip", source: "regex" });
      }
    }
    if (rules.url || rules.domain) {
      for (const r of findUrlAndDomainRanges(doc.content, wl, {
        url: rules.url,
        domain: rules.domain,
      })) {
        cands.push({ ...r, source: "regex" });
      }
    }

    // Redacting an already redacted text again must not change it.
    const detected = cands.filter((c) => c.source !== "regex" || !isOwnFake(c.category, c.text));
    const orgRanges = detected
      .filter((c) => c.category === "org")
      .map((c) => [c.start, c.end] as const);
    const filteredCands =
      orgRanges.length === 0
        ? detected
        : detected.filter(
            (c) =>
              !(
                (c.category === "region" || c.category === "address") &&
                c.source === "regex" &&
                orgRanges.some(
                  ([os, oe]) => os <= c.start && c.end <= oe && oe - os > c.end - c.start
                )
              )
          );

    filteredCands.sort(
      (a, b) => prio[b.source] - prio[a.source] || b.text.length - a.text.length || a.start - b.start
    );
    const accepted: Cand[] = [];
    for (const c of filteredCands) {
      if (!accepted.some((s) => !(c.end <= s.start || c.start >= s.end))) {
        accepted.push(c);
      }
    }
    accepted.sort((a, b) => a.start - b.start);
    const mergedRegionAccepted = rules.regionMergeAdjacent
      ? mergeAdjacentRegionSpans(doc.content, accepted)
      : accepted;
    const orgResolvedAccepted = rules.regionMergeOrgSuffix
      ? resolvePublicOrgSpans(
          doc.content,
          mergedRegionAccepted,
          wl,
          !rules.regionAdmin || !rules.regionTown,
          rules.regionMergeAdjacent
        )
      : mergedRegionAccepted;
    const generalOrgResolvedAccepted = rules.orgGeneral
      ? resolveGeneralOrgSpans(doc.content, orgResolvedAccepted, wl)
      : orgResolvedAccepted;
    const primaryAccepted = rules.regionMergeAdjacent
      ? mergeAdjacentRegionAddressSpans(doc.content, generalOrgResolvedAccepted)
      : generalOrgResolvedAccepted;

    return { doc, primaryAccepted, suspects };
  });

  const batchAnchorStems = new Set<string>();
  if (rules.regionAdmin && rules.sharedMapping) {
    for (const item of pass1Docs) {
      for (const s of extractAnchorRegionStemsFromSpans(item.primaryAccepted)) {
        batchAnchorStems.add(s);
      }
    }
  }

  if (rules.amountProportionalScale && rules.redactionMode !== "mask") {
    const batchAmountTexts = pass1Docs.flatMap((item) =>
      item.primaryAccepted.filter((s) => s.category === "amount").map((s) => s.text)
    );
    activeScaleFactor =
      fixedToScaleFactor(rules.amountScaleCustomFactor) ??
      chooseCollisionFreeScaleFactor(
        batchSeed,
        rules.amountScaleSeedOffset ?? 0,
        batchAmountTexts,
        corpusHaystack
      );
  }

  const results: DocRedactionResult[] = pass1Docs.map(({ doc, primaryAccepted, suspects: found }) => {
    let finalAccepted = primaryAccepted;
    let docAnchorStems = batchAnchorStems;
    if (rules.regionAdmin) {
      if (!rules.sharedMapping) {
        docAnchorStems = extractAnchorRegionStemsFromSpans(primaryAccepted);
      }
      const existingClaimed: Array<[number, number]> = primaryAccepted.map((s) => [s.start, s.end]);
      const shortRegions = findContextualShortRegionSpans(
        doc.content,
        docAnchorStems,
        existingClaimed,
        wl
      );
      if (shortRegions.length > 0) {
        finalAccepted = [
          ...primaryAccepted,
          ...shortRegions.map((r) => ({ ...r, source: "regex" as const })),
        ].sort((a, b) => a.start - b.start);
      }
    }

    const lawTitles = new LawTitles(doc.content);
    finalAccepted = lawTitles.dropSpans(finalAccepted);

    const suspects = [...found, ...findOrgRemainders(doc.content, rules, finalAccepted)];
    // Confirming a term replaces it everywhere, so every other occurrence is marked too.
    const wlRanges = findWhitelistRanges(doc.content, wl);
    const touchesWl = (start: number, end: number) =>
      wlRanges.some(([ws, we]) => start < we && ws < end);
    const repeats: SuspectRange[] = [];
    for (const s of new Map(suspects.map((x) => [x.text, x])).values()) {
      let at = -1;
      while ((at = doc.content.indexOf(s.text, at + 1)) !== -1) {
        const end = at + s.text.length;
        if (!splitsNumber(doc.content, at, end, s.category) && !touchesWl(at, end)) {
          repeats.push({ ...s, start: at, end });
        }
      }
    }
    const openSuspects: SuspectRange[] = [];
    for (const rawS of [...suspects, ...repeats]) {
      let s = rawS;
      if (s.category === "address") {
        let start = s.start;
        while (true) {
          const hit = finalAccepted.find(
            (a) => a.category === "region" && a.start <= start && a.end > start && a.end < s.end
          );
          if (!hit) break;
          start = hit.end;
        }
        if (start !== s.start) {
          const tail = doc.content.slice(start, s.end);
          if (tail.length < 4) continue;
          s = { ...s, start, text: tail };
        }
      }
      if (
        !wl.has(s.text) &&
        !touchesWl(s.start, s.end) &&
        !lawTitles.covers(s) &&
        ![...finalAccepted, ...openSuspects].some((o) => s.start < o.end && o.start < s.end)
      ) {
        openSuspects.push(s);
      }
    }
    openSuspects.sort((a, b) => a.start - b.start);
    const pushUnredacted = (from: number, to: number) => {
      let at = from;
      for (const s of openSuspects) {
        if (s.start < from || s.end > to) continue;
        if (s.start > at) segments.push({ kind: "plain", text: doc.content.slice(at, s.start) });
        segments.push({ kind: "suspect", text: s.text, category: s.category, reason: s.reason });
        at = s.end;
      }
      if (at < to) segments.push({ kind: "plain", text: doc.content.slice(at, to) });
    };

    const localState = makeAllocState(needHaystack ? doc.content : "");
    const allocState = rules.sharedMapping ? sharedState : localState;

    const segments: RedactedSegment[] = [];
    let redactedText = "";
    const docMappings: MappingEntry[] = [];
    const docOrigSet = new Set<string>();
    const docDiscovered: DiscoveredTerm[] = [];
    const docDiscoveredSet = new Set<string>();

    const layerStats = { dictCount: 0, regexCount: 0, modelCount: 0, lowConfidenceCount: 0 };
    let cursor = 0;
    for (const span of finalAccepted) {
      if (span.start > cursor) {
        redactedText += doc.content.slice(cursor, span.start);
        pushUnredacted(cursor, span.start);
      }
      const entry = allocate(
        span.text,
        span.category,
        span.source,
        span.confidence,
        allocState,
        span.customCode
      );
      const segConf = span.confidence ?? entry.confidence;
      if (entry.source === "dict") layerStats.dictCount += 1;
      else if (entry.source === "regex") layerStats.regexCount += 1;
      else if (entry.source === "model") {
        layerStats.modelCount += 1;
        if (typeof segConf === "number" && segConf < 0.85) {
          layerStats.lowConfidenceCount += 1;
        }
      }
      redactedText += entry.token;
      segments.push({
        kind: "token",
        token: entry.token,
        orig: entry.orig,
        category: entry.category,
        source: entry.source,
        ...(segConf !== undefined ? { confidence: segConf } : {}),
      });
      if (!docOrigSet.has(entry.orig)) {
        docOrigSet.add(entry.orig);
        docMappings.push(entry);
      }
      if (
        span.source === "model" &&
        span.category !== "amount" &&
        span.category !== "date" &&
        detectSelectionSessionHint(span.text) === null &&
        !dictTermSet.has(span.text) &&
        !wl.has(span.text)
      ) {
        if (!docDiscoveredSet.has(span.text)) {
          docDiscoveredSet.add(span.text);
          docDiscovered.push({ text: span.text, category: span.category });
        }
        if (!globalDiscoveredSet.has(span.text)) {
          globalDiscoveredSet.add(span.text);
          globalDiscovered.push({ text: span.text, category: span.category });
        }
      }
      cursor = span.end;
    }
    if (cursor < doc.content.length) {
      redactedText += doc.content.slice(cursor);
      pushUnredacted(cursor, doc.content.length);
    }

    const secretHits = Array.from(
      new Set(doc.content.match(/(绝密|机密|秘密|内部资料|工作秘密)/g) ?? [])
    );

    const trimmedName = doc.name.trim();
    const dotIdx = trimmedName.lastIndexOf(".");
    const origStem = dotIdx > 0 && dotIdx < trimmedName.length - 1 ? trimmedName.slice(0, dotIdx) : trimmedName;
    let redactedNameStem = origStem;
    if (origStem) {
      const stemCands: Cand[] = [];
      for (const { term, category, customCode } of dictEntries) {
        let pos = 0;
        while ((pos = origStem.indexOf(term, pos)) !== -1) {
          if (!splitsNumber(origStem, pos, pos + term.length, category)) {
            stemCands.push({
              start: pos,
              end: pos + term.length,
              text: term,
              category,
              ...(customCode ? { customCode } : {}),
              source: "dict",
            });
          }
          pos += term.length;
        }
      }
      const addStemRegex = (
        re: RegExp,
        category: EntityCategory,
        group = 0,
        valid: (val: string) => boolean = () => true
      ) => {
        let m: RegExpExecArray | null;
        while ((m = re.exec(origStem)) !== null) {
          const val = m[group];
          if (!val || wl.has(val) || !valid(val)) continue;
          const start = group === 0 ? m.index : m.index + m[0].indexOf(val);
          stemCands.push({ start, end: start + val.length, text: val, category, source: "regex" });
        }
      };
      if (rules.phone) {
        addStemRegex(/(?:^|[^0-9])(?:(?:\+|00)86)?(1[3-9]\d{9})(?=[^0-9]|$)/g, "phone", 1);
      }
      if (rules.idCard) {
        addStemRegex(/(?:^|[^0-9A-Za-z])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?=[^0-9A-Za-z]|$)/g, "id_card", 1);
      }
      if (rules.email) {
        addStemRegex(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "email", 0);
      }
      if (rules.creditCode) {
        addStemRegex(/(?:^|[^0-9A-Z])([0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10})(?=[^0-9A-Z]|$)/g, "credit_code", 1, validUscc);
      }
      if (rules.dateYear || rules.dateMonth || rules.dateDay) {
        for (const d of findDateRanges(origStem, wl, dateOpts)) {
          if (rules.redactionMode === "placeholder" && rules.dateYear && !rules.dateMonth && rules.dateDay) {
            const split = splitSandwichDateRange(d);
            if (split) {
              stemCands.push({ ...split[0], category: "date", source: "regex" });
              stemCands.push({ ...split[1], category: "date", source: "regex" });
              continue;
            }
          }
          stemCands.push({ start: d.start, end: d.end, text: d.text, customCode: d.customCode, category: "date", source: "regex" });
        }
      }
      if (rules.regionAdmin || rules.regionTown) {
        for (const r of findRegionRanges(
          origStem,
          {
            admin: rules.regionAdmin,
            town: rules.regionTown,
            mergeAdjacent: false,
          },
          wl
        )) {
          stemCands.push({ start: r.start, end: r.end, text: r.text, category: "region", source: "regex" });
        }
      }
      if (rules.regionAddress) {
        for (const r of findAddressRanges(origStem, wl)) {
          stemCands.push({ start: r.start, end: r.end, text: r.text, category: "address", source: "regex" });
        }
      }
      if (rules.person && offlineModelEnabled) {
        const reTitle =
          /((?:(?:欧阳|司马|诸葛|上官|皇甫|慕容|端木|东方|独孤|南宫|夏侯|公孙|宇文|长孙|司徒|司空|令狐|轩辕)|[王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤])[\u4e00-\u9fa5]{0,2}(?:经理|主任|部长|处长|局长|科长|院长|书记|总工|总监))/g;
        let m: RegExpExecArray | null;
        while ((m = reTitle.exec(origStem)) !== null) {
          const val = m[1];
          if (!wl.has(val) && !isGenericTitle(val)) {
            stemCands.push({ start: m.index, end: m.index + val.length, text: val, category: "person", source: "model", confidence: 0.78 });
          }
        }
      }
      // Also reuse already-allocated body mappings (e.g. model-detected person names) inside filename stem
      for (const [origVal, entry] of allocState.origMap.entries()) {
        if (!origVal || wl.has(origVal)) continue;
        let pos = 0;
        while ((pos = origStem.indexOf(origVal, pos)) !== -1) {
          stemCands.push({
            start: pos,
            end: pos + origVal.length,
            text: origVal,
            category: entry.category,
            source: entry.source,
            confidence: entry.confidence,
          });
          pos += origVal.length;
        }
      }
      stemCands.sort(
        (a, b) => prio[b.source] - prio[a.source] || b.text.length - a.text.length || a.start - b.start
      );
      const stemAccepted: Cand[] = [];
      for (const c of stemCands) {
        if (!stemAccepted.some((s) => !(c.end <= s.start || c.start >= s.end))) {
          stemAccepted.push(c);
        }
      }
      stemAccepted.sort((a, b) => a.start - b.start);
      const mergedStemAccepted = rules.regionMergeAdjacent
        ? mergeAdjacentRegionSpans(origStem, stemAccepted)
        : stemAccepted;
      const orgResolvedStemAccepted = rules.regionMergeOrgSuffix
        ? resolvePublicOrgSpans(
            origStem,
            mergedStemAccepted,
            wl,
            !rules.regionAdmin || !rules.regionTown,
            rules.regionMergeAdjacent
          )
        : mergedStemAccepted;
      const generalOrgResolvedStemAccepted = rules.orgGeneral
        ? resolveGeneralOrgSpans(origStem, orgResolvedStemAccepted, wl)
        : orgResolvedStemAccepted;
      let finalStemAccepted = rules.regionMergeAdjacent
        ? mergeAdjacentRegionAddressSpans(origStem, generalOrgResolvedStemAccepted)
        : generalOrgResolvedStemAccepted;
      if (rules.regionAdmin) {
        const stemAnchors = new Set<string>(docAnchorStems);
        for (const s of extractAnchorRegionStemsFromSpans(finalStemAccepted)) {
          stemAnchors.add(s);
        }
        const stemClaimed: Array<[number, number]> = finalStemAccepted.map((s) => [s.start, s.end]);
        const shortStemRegions = findContextualShortRegionSpans(
          origStem,
          stemAnchors,
          stemClaimed,
          wl
        );
        if (shortStemRegions.length > 0) {
          finalStemAccepted = [
            ...finalStemAccepted,
            ...shortStemRegions.map((r) => ({ ...r, source: "regex" as const })),
          ].sort((a, b) => a.start - b.start);
        }
      }
      finalStemAccepted = new LawTitles(origStem).dropSpans(finalStemAccepted);
      if (finalStemAccepted.length > 0) {
        let outStem = "";
        let stemCursor = 0;
        for (const span of finalStemAccepted) {
          if (span.start > stemCursor) outStem += origStem.slice(stemCursor, span.start);
          const entry = allocate(
            span.text,
            span.category,
            span.source,
            span.confidence,
            allocState,
            span.customCode
          );
          outStem += entry.token;
          if (!docOrigSet.has(entry.orig)) {
            docOrigSet.add(entry.orig);
            docMappings.push(entry);
          }
          stemCursor = span.end;
        }
        if (stemCursor < origStem.length) outStem += origStem.slice(stemCursor);
        redactedNameStem = outStem;
      }
    }

    return {
      docId: doc.id,
      redactedText,
      redactedNameStem,
      segments,
      mappings: docMappings,
      secretHits,
      discoveredTerms: docDiscovered,
      layerStats,
    };
  });

  const activeInferenceBackends: ActiveModelBackendInfo[] = [];
  const modelWarnings: string[] = [];

  if (offlineModelEnabled && (rules.person || rules.org)) {
    const settings = loadBrowserSettings();
    const models = loadBrowserModels();
    const effectiveIds = enabledModelIds ?? settings.enabledModelIds;
    const effectivePref: ComputePreference = computePreference ?? settings.computePreference;

    const ua = typeof navigator !== "undefined" ? navigator.userAgent.toLowerCase() : "";
    const isWin = ua.includes("windows");
    const isMac = !isWin && ua.includes("mac");
    const defaultProvider: ExecutionProviderKind =
      effectivePref === "cpu_only"
        ? "cpu"
        : isMac
        ? "coreml"
        : isWin
        ? "directml"
        : "cpu";

    const seen = new Set<string>();
    for (const rawId of effectiveIds) {
      const modelId = rawId.trim();
      if (!modelId || seen.has(modelId)) continue;
      seen.add(modelId);
      if (modelId === "astrlink") continue;

      const model = models.find((m) => m.id === modelId);
      if (!model) continue;

      if (!model.engineReady) {
        modelWarnings.push(
          `离线模型「${model.name}」当前引擎尚未就绪，已自动降级为词库 + 正则 + 内置启发式基线，请检查模型包文件并人工复核。`
        );
        continue;
      }
      if (!model.installed) continue;

      if (model.localPath && /broken|corrupt|degraded|missing/i.test(model.localPath)) {
        modelWarnings.push(
          `离线模型「${model.name}」加载失败（模型包文件不完整，缺少 tokenizer.json 或 config.json），已自动降级为词库 + 正则 + 内置启发式基线，请检查模型包文件并人工复核。`
        );
        continue;
      }

      if (effectivePref === "auto" && model.localPath && /fallback-cpu/i.test(model.localPath)) {
        activeInferenceBackends.push({
          modelId: model.id,
          activeProvider: "cpu",
          fellBackToCpu: true,
          fallbackReason: "GPU 加速提供程序初始化失败，已自动回退 CPU",
        });
        continue;
      }

      activeInferenceBackends.push({
        modelId: model.id,
        activeProvider: defaultProvider,
        fellBackToCpu: false,
        fallbackReason: null,
      });
    }
  }

  return {
    results,
    globalMappings: rules.sharedMapping
      ? sharedState.ordered
      : results.flatMap((r) => r.mappings),
    discoveredTerms: globalDiscovered,
    activeInferenceBackends,
    modelWarnings,
    ...(activeScaleFactor !== null ? { amountScaleFactor: activeScaleFactor } : {}),
  };
}

const EN_LABEL_TO_CN_CODE: Record<string, string> = {
  company: "企", org: "企", organization: "企", enterprise: "企", firm: "企", corp: "企",
  person: "人", people: "人", name: "人", user: "人",
  project: "项", term: "词", temp: "临", temporary: "临",
  phone: "号", mobile: "号", tel: "号",
  id: "证", idcard: "证", id_card: "证",
  card: "卡", bankcard: "卡", bank_card: "卡", bank: "卡",
  creditcode: "码", credit_code: "码",
  email: "邮", mail: "邮",
  address: "址", addr: "址",
  region: "区", location: "区", area: "区",
  plate: "车", car: "车",
  account: "账",
  amount: "金", money: "金", price: "金",
  doc: "文", docno: "文", doc_no: "文",
  date: "日", time: "日",
  secret: "密", key: "密", token: "密",
  ip: "网", domain: "域", url: "链", link: "链", sensitive: "敏", custom: "自",
};

function parseCanonicalPlaceholder(inner: string): string | null {
  const m = /^([\u4e00-\u9fa5])(\d{1,7})([a-zA-Z]{0,2})$/.exec(inner.replace(/\s+/g, ""));
  if (!m) return null;
  return `${m[1]}:${Number(m[2])}:${m[3].toLowerCase()}`;
}

function isStandardPlaceholderToken(token: string): boolean {
  const t = token.trim();
  const hasStd = (t.startsWith("〔") && t.endsWith("〕")) || (t.startsWith("【") && t.endsWith("】"));
  if (!hasStd) return false;
  return parseCanonicalPlaceholder(t.slice(1, -1)) !== null;
}

function hasCleanRestoreBoundary(text: string, start: number, end: number, token: string): boolean {
  const first = token[0] ?? "";
  const last = token[token.length - 1] ?? "";
  const prev = text.charAt(start - 1);
  const next = text.charAt(end);
  if (/[A-Za-z0-9]/.test(first)) {
    if (/[A-Za-z0-9]/.test(prev)) return false;
    if (/\d/.test(first) && /[.,]/.test(prev) && /\d/.test(text.charAt(start - 2))) return false;
  }
  if (/[A-Za-z0-9]/.test(last)) {
    if (/[A-Za-z0-9]/.test(next)) return false;
    if (/\d/.test(last) && /[.,]/.test(next) && /\d/.test(text.charAt(end + 1))) return false;
  }
  return true;
}

/**
 * Older versions numbered a fake name once they ran out of them (`示例地区350`, `林某45`, `启航数智工程-2`).
 * A digit right behind it (`示例地区350|5个州`) leaves open where the number ends, so the user decides.
 */
function isNumberedNameBeforeDigit(entry: MappingEntry, text: string, end: number): boolean {
  return (
    ["person", "org", "region", "address", "project"].includes(entry.category) &&
    /^[^\x00-\x7f].*\d$/.test(entry.token) &&
    /^[.,]?\d/.test(text.slice(end, end + 2))
  );
}

/** `Alice Meng3次`: a name made of letters ends where the digits start. */
function isEnglishNameBeforeDigit(entry: MappingEntry, text: string, start: number, end: number): boolean {
  return (
    entry.category === "person" &&
    / .*[A-Za-z]$/.test(entry.token) &&
    /\d/.test(text.charAt(end)) &&
    !/[A-Za-z0-9]/.test(text.charAt(start - 1))
  );
}

function browserFallbackRestoreBatch(
  docs: Array<{ docId: string; aiText: string; mappings: MappingEntry[]; fuzzyConfirmed: boolean }>
): DocRestoreResult[] {
  const cnRe = /([〔【\[\(（])\s*([*_`~]{1,3})?\s*([\u4e00-\u9fa5])\s*(\d{1,7})\s*([a-zA-Z]{0,2})\s*([*_`~]{1,3})?\s*([〕】\]\)）])/g;
  const enRe =
    /([〔【\[\(（])\s*([*_`~]{1,3})?\s*(company|org|organization|enterprise|firm|corp|person|people|name|user|project|term|temp|temporary|phone|mobile|tel|idcard|id_card|id|bankcard|bank_card|bank|card|creditcode|credit_code|email|mail|address|addr|region|location|area|plate|car|account|amount|money|price|docno|doc_no|doc|date|time|secret|key|token|ip|domain|url|link|sensitive|custom)\s*[-_# ]?\s*(\d{1,7})\s*([a-zA-Z]{0,2})\s*([*_`~]{1,3})?\s*([〕】\]\)）])/gi;

  return docs.map((d) => {
    const exactMap = new Map<string, MappingEntry>();
    const canonicalMap = new Map<string, { entry: MappingEntry; keptPrefix: string; keptSuffix: string }>();
    const bareEntries: Array<{ needle: string; entry: MappingEntry; keptPrefix: string; keptSuffix: string }> = [];
    const literalEntries: Array<{ needle: string; entry: MappingEntry }> = [];

    for (const m of d.mappings) {
      if (isStandardPlaceholderToken(m.token)) {
        exactMap.set(m.token, m);
        const stripped = m.token.replace(/[〔〕【】\[\]\(\)（）\s]/g, "");
        const canon = parseCanonicalPlaceholder(stripped);
        if (canon && !canonicalMap.has(canon)) canonicalMap.set(canon, { entry: m, keptPrefix: "", keptSuffix: "" });
        if (stripped && !bareEntries.some((b) => b.needle === stripped)) {
          bareEntries.push({ needle: stripped, entry: m, keptPrefix: "", keptSuffix: "" });
        }
      } else {
        const affixed = splitAffixedPlaceholder(m.token);
        if (affixed) {
          const [keptPrefix, core, keptSuffix] = affixed;
          exactMap.set(core, m);
          const stripped = core.replace(/[〔〕【】\[\]\(\)（）\s]/g, "");
          const canon = parseCanonicalPlaceholder(stripped);
          if (canon && !canonicalMap.has(canon)) canonicalMap.set(canon, { entry: m, keptPrefix, keptSuffix });
          if (stripped && !bareEntries.some((b) => b.needle === stripped)) {
            bareEntries.push({ needle: stripped, entry: m, keptPrefix, keptSuffix });
          }
        } else if (m.token.trim()) {
          if (!literalEntries.some((l) => l.needle === m.token)) {
            literalEntries.push({ needle: m.token, entry: m });
          }
        }
      }
    }
    bareEntries.sort((a, b) => b.needle.length - a.needle.length);
    literalEntries.sort((a, b) => b.needle.length - a.needle.length);

    const syntheticMode =
      literalEntries.length > 0 &&
      literalEntries.some((l) => !/^[0-9.,¥￥$]+$/.test(l.needle));

    type Cand = {
      start: number;
      end: number;
      priority: number;
      kind: "exact" | "fuzzy" | "unmatched" | "literal";
      entry?: MappingEntry;
      reason?: string;
    };
    const cands: Cand[] = [];

    cnRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = cnRe.exec(d.aiText)) !== null) {
      const raw = m[0];
      const lb = m[1];
      const mdOpen = Boolean(m[2]);
      const code = m[3];
      const numStr = m[4];
      const suffixRaw = m[5] ?? "";
      const mdClose = Boolean(m[6]);
      const rb = m[7];
      const num = Number(numStr);
      const canon = `${code}:${num}:${suffixRaw.toLowerCase()}`;
      const matchObj = canonicalMap.get(canon);
      if (matchObj) {
        const { entry: fuzzy, keptPrefix, keptSuffix } = matchObj;
        const splitTok = splitAffixedPlaceholder(fuzzy.token);
        const expectedCore = splitTok ? splitTok[1] : fuzzy.token;
        const expectedLb = expectedCore.startsWith("〔") ? "〔" : "【";
        const expectedRb = expectedCore.startsWith("〔") ? "〕" : "】";
        const isExactCore = raw === expectedCore;
        const bracketsChanged = lb !== expectedLb || rb !== expectedRb;
        const zeroStripped = num < 10 && numStr.length < 2;
        const mdWrapped = mdOpen || mdClose;
        const suffixChanged = suffixRaw.length > 0 && /[A-Z]/.test(suffixRaw);
        const baseReason = mdWrapped
          ? "Markdown 样式包裹"
          : bracketsChanged && zeroStripped
          ? "括号变化 + 去前导零"
          : zeroStripped
          ? "去掉前导零"
          : suffixChanged
          ? "别名后缀格式变化"
          : bracketsChanged
          ? "括号变化"
          : "空格或格式变化";
        const coreEnd = m.index + raw.length;
        const before = d.aiText.slice(0, m.index);
        const after = d.aiText.slice(coreEnd);
        if (keptPrefix || keptSuffix) {
          const outerMd = ["**", "__", "~~", "*", "_", "`"].find(
            (w) =>
              before.endsWith(w) &&
              after.startsWith(w) &&
              (!keptPrefix || before.slice(0, before.length - w.length).endsWith(keptPrefix)) &&
              (!keptSuffix || after.slice(w.length).startsWith(keptSuffix))
          );
          if (outerMd) {
            cands.push({
              start: m.index - outerMd.length - keptPrefix.length,
              end: coreEnd + outerMd.length + keptSuffix.length,
              priority: 3,
              kind: "fuzzy",
              entry: fuzzy,
              reason: "Markdown 样式包裹",
            });
          } else {
            const prefixOk = !keptPrefix || before.endsWith(keptPrefix);
            const suffixOk = !keptSuffix || after.startsWith(keptSuffix);
            const spanStart = prefixOk ? m.index - keptPrefix.length : m.index;
            const spanEnd = suffixOk ? coreEnd + keptSuffix.length : coreEnd;
            if (prefixOk && suffixOk) {
              cands.push({
                start: spanStart,
                end: spanEnd,
                priority: isExactCore ? 4 : 3,
                kind: isExactCore ? "exact" : "fuzzy",
                entry: fuzzy,
                ...(isExactCore ? {} : { reason: baseReason }),
              });
            } else {
              cands.push({
                start: spanStart,
                end: spanEnd,
                priority: 2,
                kind: "fuzzy",
                entry: fuzzy,
                reason: !suffixOk ? "AI 省略类型后缀" : "AI 省略固定前缀",
              });
            }
          }
        } else if (isExactCore) {
          cands.push({ start: m.index, end: coreEnd, priority: 4, kind: "exact", entry: fuzzy });
        } else {
          cands.push({ start: m.index, end: coreEnd, priority: 3, kind: "fuzzy", entry: fuzzy, reason: baseReason });
        }
      } else if (((lb === "〔" && rb === "〕") || (lb === "【" && rb === "】")) && numStr.length >= 2) {
        cands.push({ start: m.index, end: m.index + raw.length, priority: 2, kind: "unmatched" });
      }
    }

    if (canonicalMap.size > 0) {
      enRe.lastIndex = 0;
      while ((m = enRe.exec(d.aiText)) !== null) {
        const code = EN_LABEL_TO_CN_CODE[m[3].toLowerCase()];
        const num = Number(m[4]);
        const suffixRaw = (m[5] ?? "").toLowerCase();
        const matchObj = code ? canonicalMap.get(`${code}:${num}:${suffixRaw}`) : undefined;
        if (matchObj) {
          let start = m.index;
          let end = m.index + m[0].length;
          if (matchObj.keptPrefix && d.aiText.slice(0, start).endsWith(matchObj.keptPrefix)) {
            start -= matchObj.keptPrefix.length;
          }
          if (matchObj.keptSuffix && d.aiText.slice(end).startsWith(matchObj.keptSuffix)) {
            end += matchObj.keptSuffix.length;
          }
          cands.push({
            start,
            end,
            priority: 3,
            kind: "fuzzy",
            entry: matchObj.entry,
            reason: "AI 翻译为英文",
          });
        }
      }
    }

    for (const { needle, entry, keptPrefix, keptSuffix } of bareEntries) {
      let pos = 0;
      while ((pos = d.aiText.indexOf(needle, pos)) !== -1) {
        let start = pos;
        let end = pos + needle.length;
        if (hasCleanRestoreBoundary(d.aiText, pos, end, needle)) {
          if (keptPrefix && d.aiText.slice(0, start).endsWith(keptPrefix)) {
            start -= keptPrefix.length;
          }
          if (keptSuffix && d.aiText.slice(end).startsWith(keptSuffix)) {
            end += keptSuffix.length;
          }
          cands.push({ start, end, priority: 1, kind: "fuzzy", entry, reason: "括号被剥离" });
        }
        pos += needle.length;
      }
    }

    for (const { needle, entry } of literalEntries) {
      const allowEmbeddedDigits =
        entry.category === "sensitive" || entry.category === "custom";
      let pos = 0;
      while ((pos = d.aiText.indexOf(needle, pos)) !== -1) {
        const end = pos + needle.length;
        if (
          allowEmbeddedDigits ||
          hasCleanRestoreBoundary(d.aiText, pos, end, needle) ||
          isEnglishNameBeforeDigit(entry, d.aiText, pos, end)
        ) {
          cands.push({ start: pos, end, priority: 4, kind: "literal", entry });
        } else if (isNumberedNameBeforeDigit(entry, d.aiText, end)) {
          cands.push({ start: pos, end, priority: 1, kind: "fuzzy", entry, reason: "后面紧跟数字" });
        }
        pos += needle.length;
      }
    }

    cands.sort(
      (a, b) =>
        b.priority - a.priority ||
        (b.end - b.start) - (a.end - a.start) ||
        a.start - b.start
    );
    const accepted: Cand[] = [];
    for (const c of cands) {
      if (!accepted.some((a) => c.start < a.end && a.start < c.end)) {
        accepted.push(c);
      }
    }
    accepted.sort((a, b) => a.start - b.start);

    const segments: RestoreSegment[] = [];
    let restoredText = "";
    let exactCount = 0;
    let fuzzyCount = 0;
    let unmatchedCount = 0;
    let cursor = 0;
    for (const hit of accepted) {
      if (hit.start > cursor) {
        const plain = d.aiText.slice(cursor, hit.start);
        restoredText += plain;
        segments.push({ kind: "plain", text: plain });
      }
      const raw = d.aiText.slice(hit.start, hit.end);
      if ((hit.kind === "exact" || hit.kind === "literal") && hit.entry) {
        exactCount++;
        restoredText += hit.entry.orig;
        segments.push({ kind: "restored", token: hit.entry.token, orig: hit.entry.orig, raw });
      } else if (hit.kind === "fuzzy" && hit.entry) {
        if (d.fuzzyConfirmed) {
          exactCount++;
          restoredText += hit.entry.orig;
          segments.push({ kind: "restored", token: hit.entry.token, orig: hit.entry.orig, raw });
        } else {
          fuzzyCount++;
          restoredText += raw;
          segments.push({
            kind: "fuzzy",
            raw,
            expectedToken: hit.entry.token,
            orig: hit.entry.orig,
            ...(hit.reason ? { reason: hit.reason } : {}),
          });
        }
      } else {
        unmatchedCount++;
        restoredText += raw;
        segments.push({ kind: "unmatched", raw });
      }
      cursor = hit.end;
    }
    if (cursor < d.aiText.length) {
      const tail = d.aiText.slice(cursor);
      restoredText += tail;
      segments.push({ kind: "plain", text: tail });
    }
    return {
      docId: d.docId,
      restoredText,
      segments,
      exactCount,
      fuzzyCount,
      unmatchedCount,
      syntheticMode,
    };
  });
}

export async function redactBatchApi(params: {
  docs: Array<{ id: string; name: string; content: string; tableFields?: TableField[] }>;
  whitelist: string[];
  dictRaw: string;
  autoDictTerms: string[];
  rules: RuleConfig;
  offlineModelEnabled: boolean;
  enabledModelIds?: string[];
  computePreference?: ComputePreference;
  sessionTerms?: DictGroup[];
}): Promise<BatchRedactionOutput> {
  if (isTauriRuntime()) {
    return invoke<BatchRedactionOutput>("cmd_redact_batch", { req: params });
  }
  const mockDelayMs = Number(
    (window as unknown as { __WUMING_MOCK_REDACT_DELAY_MS__?: number })
      .__WUMING_MOCK_REDACT_DELAY_MS__ ?? 0
  );
  if (mockDelayMs > 0) {
    await new Promise((r) => window.setTimeout(r, mockDelayMs));
  }
  const started = typeof performance !== "undefined" ? performance.now() : Date.now();
  const output = browserFallbackRedactBatch(
    params.docs,
    params.whitelist,
    params.dictRaw,
    params.autoDictTerms,
    params.rules,
    params.offlineModelEnabled,
    params.enabledModelIds,
    params.computePreference,
    params.sessionTerms
  );
  const elapsedMs = Math.max(
    1,
    Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - started)
  );
  const totalLayers = output.results.reduce(
    (acc, r) => ({
      dictCount: acc.dictCount + (r.layerStats?.dictCount ?? 0),
      regexCount: acc.regexCount + (r.layerStats?.regexCount ?? 0),
      modelCount: acc.modelCount + (r.layerStats?.modelCount ?? 0),
      lowConfidenceCount: acc.lowConfidenceCount + (r.layerStats?.lowConfidenceCount ?? 0),
    }),
    { dictCount: 0, regexCount: 0, modelCount: 0, lowConfidenceCount: 0 }
  );
  recordBrowserRedactionTelemetry(
    elapsedMs,
    totalLayers,
    params.offlineModelEnabled,
    params.enabledModelIds,
    output.activeInferenceBackends
  );
  return output;
}

export async function restoreBatchApi(
  docs: Array<{ docId: string; aiText: string; mappings: MappingEntry[]; fuzzyConfirmed: boolean }>
): Promise<DocRestoreResult[]> {
  if (isTauriRuntime()) {
    return invoke<DocRestoreResult[]>("cmd_restore_batch", { docs });
  }
  return browserFallbackRestoreBatch(docs);
}

const SUPPORTED_DOC_EXTENSIONS = [
  "docx",
  "doc",
  "wps",
  "xlsx",
  "xls",
  "et",
  "pptx",
  "ppt",
  "dps",
  "csv",
  "pdf",
  "md",
  "markdown",
  "txt",
];

export function isWmapFilePath(filePath: string): boolean {
  return /\.wmap$/i.test(filePath.trim());
}

export interface LoadFilesBatchResult {
  items: Array<{ ok?: LoadedFile; err?: string }>;
  cancelled: boolean;
}

const browserFileLoadProgressListeners = new Set<(progress: BatchOperationProgress) => void>();
const browserExportProgressListeners = new Set<(progress: BatchOperationProgress) => void>();
let browserExportCancelled = false;
let browserFileLoadCancelled = false;

export function emitBrowserFileLoadProgress(progress: BatchOperationProgress): void {
  for (const listener of browserFileLoadProgressListeners) {
    listener(progress);
  }
}

export function isBrowserFileLoadCancelled(): boolean {
  return browserFileLoadCancelled;
}

export function resetBrowserFileLoadCancel(): void {
  browserFileLoadCancelled = false;
}

function emitBrowserExportProgress(progress: BatchOperationProgress): void {
  for (const listener of browserExportProgressListeners) {
    listener(progress);
  }
}

export async function listenFileLoadProgress(
  handler: (progress: BatchOperationProgress) => void
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<BatchOperationProgress>("file-load-progress", (event) => {
      handler(event.payload);
    });
  }
  browserFileLoadProgressListeners.add(handler);
  return () => {
    browserFileLoadProgressListeners.delete(handler);
  };
}

export async function listenExportProgress(
  handler: (progress: BatchOperationProgress) => void
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<BatchOperationProgress>("export-progress", (event) => {
      handler(event.payload);
    });
  }
  browserExportProgressListeners.add(handler);
  return () => {
    browserExportProgressListeners.delete(handler);
  };
}

export async function cancelLoadFilesApi(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>("cmd_cancel_load_files");
    return;
  }
  browserFileLoadCancelled = true;
}

export async function cancelExportApi(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>("cmd_cancel_export");
    return;
  }
  browserExportCancelled = true;
}

export async function loadFilesByPathsApi(
  paths: string[],
  options?: { skipRestoredSubdir?: boolean }
): Promise<LoadFilesBatchResult> {
  if (!isTauriRuntime() || paths.length === 0) {
    return { items: [], cancelled: false };
  }
  const raw = await invoke<
    | { items: Array<{ Ok?: LoadedFile; Err?: string }>; cancelled: boolean }
    | Array<{ Ok?: LoadedFile; Err?: string }>
  >("cmd_load_files", {
    paths,
    skipRestoredSubdir: options?.skipRestoredSubdir ?? false,
  });
  if (Array.isArray(raw)) {
    return {
      items: raw.map((item) => ({ ok: item.Ok, err: item.Err })),
      cancelled: false,
    };
  }
  return {
    items: (raw.items ?? []).map((item) => ({ ok: item.Ok, err: item.Err })),
    cancelled: Boolean(raw.cancelled),
  };
}

export async function findWmapsInDirsApi(paths: string[]): Promise<string[]> {
  if (!isTauriRuntime() || paths.length === 0) {
    return [];
  }
  return invoke<string[]>("cmd_find_wmaps_in_dirs", { paths });
}

/** Files sent from the system context menu or "Open with", including the ones that started the app. */
export async function listenOpenedFiles(
  handler: (batches: OpenedFilesBatch[]) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    const onBrowserBatches = (ev: Event) => {
      const detail = (ev as CustomEvent<OpenedFilesBatch[]>).detail;
      if (Array.isArray(detail) && detail.length > 0) {
        handler(detail);
      }
    };
    window.addEventListener("wuming-opened-batches", onBrowserBatches);
    return () => {
      window.removeEventListener("wuming-opened-batches", onBrowserBatches);
    };
  }
  let timer: number | undefined;
  const collect = async () => {
    const batches = await invoke<OpenedFilesBatch[]>("cmd_take_opened_batches");
    if (batches.length > 0) handler(batches);
  };
  const unlisten = await listen("files-opened", () => {
    // Windows starts one process per selected file; wait briefly so they arrive as one batch.
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void collect(), 250);
  });
  void collect();
  return () => {
    window.clearTimeout(timer);
    unlisten();
  };
}

export async function listenTauriFileDrop(
  handler: (event: {
    type: "over" | "drop" | "leave";
    paths: string[];
    position?: { x: number; y: number };
  }) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const toLogical = (pos?: { x: number; y: number }) => {
    if (!pos || typeof pos.x !== "number" || typeof pos.y !== "number") return undefined;
    const dpr = window.devicePixelRatio || 1;
    return { x: pos.x / dpr, y: pos.y / dpr };
  };
  return getCurrentWebview().onDragDropEvent((event) => {
    const payload = event.payload;
    if (payload.type === "over" || payload.type === "enter") {
      handler({
        type: "over",
        paths: "paths" in payload ? payload.paths : [],
        position: toLogical(payload.position),
      });
    } else if (payload.type === "drop") {
      handler({
        type: "drop",
        paths: payload.paths,
        position: toLogical(payload.position),
      });
    } else {
      handler({ type: "leave", paths: [] });
    }
  });
}

export interface PickDialogOptions {
  mode?: "redact" | "restore";
  defaultPath?: string;
}

export async function pickDocumentPaths(options?: PickDialogOptions): Promise<string[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  const isRestore = options?.mode === "restore";
  const selected = await open({
    multiple: true,
    title: isRestore ? "选择 AI 返回稿（可同时选 .wmap 钥匙）" : "选择要脱敏的文档",
    defaultPath: options?.defaultPath || undefined,
    filters: isRestore
      ? [
          {
            name: "AI 返回稿与还原钥匙",
            extensions: [...SUPPORTED_DOC_EXTENSIONS, "wmap"],
          },
          {
            name: "办公文档",
            extensions: [...SUPPORTED_DOC_EXTENSIONS],
          },
          {
            name: "悟鸣还原钥匙 (.wmap)",
            extensions: ["wmap"],
          },
          {
            name: "所有文件",
            extensions: ["*"],
          },
        ]
      : [
          {
            name: "办公文档",
            extensions: [...SUPPORTED_DOC_EXTENSIONS],
          },
          {
            name: "所有文件",
            extensions: ["*"],
          },
        ],
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickFolderPaths(options?: PickDialogOptions): Promise<string[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  const isRestore = options?.mode === "restore";
  const selected = await open({
    directory: true,
    multiple: true,
    defaultPath: options?.defaultPath || undefined,
    title: isRestore
      ? "选择包含 AI 返回稿的文件夹（列表不显示文件属正常，直接点「选择文件夹」）"
      : "选择要批量脱敏的文件夹",
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickAndLoadDocuments(
  options?: PickDialogOptions
): Promise<LoadFilesBatchResult> {
  const paths = await pickDocumentPaths(options);
  if (paths.length === 0) return { items: [], cancelled: false };
  return loadFilesByPathsApi(paths, { skipRestoredSubdir: options?.mode === "restore" });
}

export async function pickAndLoadFolders(
  options?: PickDialogOptions
): Promise<LoadFilesBatchResult> {
  const paths = await pickFolderPaths(options);
  if (paths.length === 0) return { items: [], cancelled: false };
  return loadFilesByPathsApi(paths, { skipRestoredSubdir: options?.mode === "restore" });
}

const DEFAULT_BROWSER_EXPORT_DIR = "~/Documents/悟鸣文档脱敏专家/导出";
const DEFAULT_BROWSER_SAVE_AS_DIR = "~/Desktop";

function resolveBrowserExportRootDir(): string {
  const custom = loadBrowserSettings().customExportDir?.trim();
  return custom ? custom : DEFAULT_BROWSER_EXPORT_DIR;
}

const BROWSER_MOCK_WMAPS_KEY = "wuming_redaction_mock_wmaps_v1";

interface BrowserMockWmapRecord {
  path: string;
  fileName: string;
  batchDir: string | null;
  passphrase: string;
  tokens: string[];
  docStems: string[];
  mappings: MappingEntry[];
  modifiedAtMs: number;
}

/** Mirrors `extract_normalized_tokens` in `restore.rs` for Chinese placeholders. */
function extractBrowserDocTokens(text: string): string[] {
  const re =
    /[〔【[(（]\s*[*_`~]{0,3}\s*([\u4e00-\u9fa5])\s*(\d{1,7})\s*([a-zA-Z]{0,2})\s*[*_`~]{0,3}\s*[〕】\])）]/g;
  return Array.from(
    new Set(
      Array.from(
        text.matchAll(re),
        (m) => `${m[1]}${String(Number(m[2])).padStart(2, "0")}${m[3].toLowerCase()}`
      )
    )
  );
}

/** Mirrors `placeholder_index_key`: `〔企01〕能源集团有限公司` and `〔企01〕` both give `企01`. */
export function placeholderIndexKey(token: string): string | null {
  const core = splitAffixedPlaceholder(token)?.[1] ?? token.trim();
  if (!/^(?:〔[^〔〕]+〕|【[^【】]+】)$/.test(core)) return null;
  return extractBrowserDocTokens(core)[0] ?? null;
}

function placeholderIndexKeys(mappings: MappingEntry[]): string[] {
  const keys = mappings.map((m) => placeholderIndexKey(m.token));
  return Array.from(new Set(keys.filter((k): k is string => k !== null)));
}

function loadBrowserMockWmaps(): BrowserMockWmapRecord[] {
  try {
    const raw = localStorage.getItem(BROWSER_MOCK_WMAPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveBrowserMockWmap(record: BrowserMockWmapRecord): void {
  try {
    const existing = loadBrowserMockWmaps().filter((r) => r.path !== record.path);
    existing.unshift(record);
    localStorage.setItem(BROWSER_MOCK_WMAPS_KEY, JSON.stringify(existing.slice(0, 30)));
  } catch {
    throw new Error("钥匙未保存，请检查本机可用空间后重试。");
  }
}

function buildBrowserBatchDirName(names: string[]): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(
    now.getHours()
  )}${pad(now.getMinutes())}`;
  const firstStem = (names[0] ?? "批量任务").replace(/\.[^.]+$/, "").slice(0, 28) || "批量任务";
  return names.length <= 1 ? `${ts}_${firstStem}` : `${ts}_${firstStem}等${names.length}份`;
}

export async function exportRedactedApi(params: {
  items: Array<{
    name: string;
    ext: string;
    sourcePath?: string;
    redactedText: string;
    customOutputStem?: string;
  }>;
  mappings: MappingEntry[];
  autoOpenFolder: boolean;
  rules?: RuleConfig;
  whitelist?: string[];
  scrubOfficeMetadata?: boolean;
  redactExportFilename?: boolean;
  runPostExportAudit?: boolean;
}): Promise<{
  outputDir: string;
  exportedPaths: string[];
  batchDir?: string;
  audit?: ExportAuditSummary | null;
  cancelled?: boolean;
}> {
  if (isTauriRuntime()) {
    return invoke("cmd_export_redacted", { req: params });
  }
  browserExportCancelled = false;
  const settings = loadBrowserSettings();
  const redactFilename = params.redactExportFilename ?? true;
  const runAudit = params.runPostExportAudit ?? settings.postExportAuditEnabled;
  const sortedMappings = [...params.mappings].sort((a, b) => b.orig.length - a.orig.length);
  const effectiveStems = params.items.map((item) => {
    const custom = item.customOutputStem?.trim();
    if (custom) return custom.replace(/[/\\:*?"<>|]/g, "_");
    const origStem = item.name.replace(/\.[^.]+$/, "");
    if (!redactFilename) return origStem;
    return singlePassReplace(
      origStem,
      sortedMappings.map((m) => ({ from: m.orig, to: m.token }))
    );
  });
  const batchName = buildBrowserBatchDirName(effectiveStems);
  const batchDir = `${resolveBrowserExportRootDir()}/${batchName}`;
  const outputDir = `${batchDir}/脱敏稿`;
  const exportedPaths: string[] = [];
  const files: FileAuditResult[] = [];
  const wl = new Set((params.whitelist ?? []).map((s) => s.trim()).filter(Boolean));
  const total = params.items.length;
  const stepDelayMs = Number(
    (window as unknown as { __WUMING_MOCK_EXPORT_STEP_MS__?: number })
      .__WUMING_MOCK_EXPORT_STEP_MS__ ?? 0
  );

  for (let idx = 0; idx < total; idx += 1) {
    const item = params.items[idx];
    const fileName = `${effectiveStems[idx]}_已脱敏.${exportExt(item.ext)}`;
    if (browserExportCancelled) {
      emitBrowserExportProgress({
        op: "export_redacted",
        current: idx,
        total,
        fileName,
        stage: "cancelled",
        done: true,
        cancelled: true,
      });
      return { outputDir, exportedPaths: [], cancelled: true };
    }
    emitBrowserExportProgress({
      op: "export_redacted",
      current: idx + 1,
      total,
      fileName,
      stage: "writing",
      done: false,
      cancelled: false,
    });
    if (stepDelayMs > 0) {
      await new Promise((r) => window.setTimeout(r, stepDelayMs));
    }
    if (browserExportCancelled) {
      emitBrowserExportProgress({
        op: "export_redacted",
        current: idx + 1,
        total,
        fileName,
        stage: "cancelled",
        done: true,
        cancelled: true,
      });
      return { outputDir, exportedPaths: [], cancelled: true };
    }
    const outPath = `${outputDir}/${fileName}`;
    exportedPaths.push(outPath);

    if (runAudit) {
      emitBrowserExportProgress({
        op: "export_redacted",
        current: idx + 1,
        total,
        fileName,
        stage: "auditing",
        done: false,
        cancelled: false,
      });
      if (stepDelayMs > 0) {
        await new Promise((r) => window.setTimeout(r, Math.max(40, Math.floor(stepDelayMs / 2))));
      }
      if (browserExportCancelled) {
        emitBrowserExportProgress({
          op: "export_redacted",
          current: idx + 1,
          total,
          fileName,
          stage: "cancelled",
          done: true,
          cancelled: true,
        });
        return { outputDir, exportedPaths: [], cancelled: true };
      }
      const residuals: ResidualFinding[] = [];
      for (const m of sortedMappings) {
        const orig = m.orig.trim();
        if (orig.length < 2 || wl.has(orig)) continue;
        if ((m.category === "amount" || m.category === "date") && /^[0-9.,/-]{1,5}$/.test(orig)) {
          continue;
        }
        const parts = item.redactedText.split(orig);
        if (parts.length > 1) {
          residuals.push({
            fileName,
            partPath: "正文",
            token: m.token,
            orig,
            count: parts.length - 1,
          });
        }
      }
      const isOffice = ["docx", "xlsx", "pptx", "doc", "xls", "ppt", "wps", "et", "dps"].includes(
        item.ext.toLowerCase()
      );
      files.push({
        fileName,
        outputPath: outPath,
        scannedParts: isOffice ? 8 : 1,
        scrubbedMetadataCount: isOffice && (params.scrubOfficeMetadata ?? true) ? 3 : 0,
        strippedExifCount: 0,
        unhandledImageCount: 0,
        residuals,
      });
    }
  }

  let audit: ExportAuditSummary | null = null;
  if (runAudit) {
    const totalResidualHits = files.reduce(
      (sum, f) => sum + f.residuals.reduce((s, r) => s + r.count, 0),
      0
    );
    audit = {
      passed: totalResidualHits === 0,
      totalFiles: files.length,
      totalScannedParts: files.reduce((s, f) => s + f.scannedParts, 0),
      totalScrubbedMetadata: files.reduce((s, f) => s + f.scrubbedMetadataCount, 0),
      totalStrippedExif: files.reduce((s, f) => s + f.strippedExifCount, 0),
      totalUnhandledImages: files.reduce((s, f) => s + f.unhandledImageCount, 0),
      totalResidualHits,
      files,
      auditedAt: new Date().toISOString(),
    };
    browserTelemetry.lastExportAudit = audit;
  }

  emitBrowserExportProgress({
    op: "export_redacted",
    current: total,
    total,
    fileName: "",
    stage: "done",
    done: true,
    cancelled: false,
  });

  return {
    outputDir,
    batchDir,
    exportedPaths,
    audit,
    cancelled: false,
  };
}

export async function pickRestoredSavePathApi(
  defaultFileName: string,
  ext: string,
  defaultDir?: string
): Promise<string | null> {
  const cleanExt = ext.replace(/^\./, "").toLowerCase() || "txt";
  if (isTauriRuntime()) {
    const baseDir = (defaultDir?.trim() || "")
      || (await getExportDirInfoApi().then((i) => i.effectiveDir).catch(() => ""));
    const sep = baseDir.includes("\\") ? "\\" : "/";
    const defaultPath = baseDir
      ? `${baseDir.replace(/[\\/]+$/, "")}${sep}${defaultFileName}`
      : defaultFileName;
    const chosen = await save({
      title: "保存还原终稿",
      defaultPath,
      filters: [{ name: `${cleanExt.toUpperCase()} 文件`, extensions: [cleanExt] }],
    });
    return chosen ? chosen.trim() || null : null;
  }
  const baseDir = defaultDir?.trim() || `${resolveBrowserExportRootDir()}/已还原`;
  return `${baseDir.replace(/[\\/]+$/, "")}/${defaultFileName}`;
}

export async function pickRestoredOutputDirApi(currentDir?: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await open({
      directory: true,
      multiple: false,
      defaultPath: currentDir || undefined,
      title: "选择还原终稿保存文件夹",
    });
    if (!selected || Array.isArray(selected)) return null;
    return selected.trim() || null;
  }
  const input = window.prompt("请输入保存文件夹路径（留空取消）：", currentDir ?? "");
  if (input === null) return null;
  const trimmed = input.trim();
  return trimmed ? trimmed : null;
}

export async function exportRestoredApi(params: {
  items: Array<{
    docId: string;
    name: string;
    ext: string;
    sourcePath?: string;
    aiText: string;
    fuzzyConfirmed: boolean;
  }>;
  mappings: MappingEntry[];
  autoOpenFolder: boolean;
  targetBatchDir?: string;
  targetDir?: string;
  targetPath?: string;
}): Promise<{ outputDir: string; exportedPaths: string[]; batchDir?: string; cancelled?: boolean }> {
  if (isTauriRuntime()) {
    return invoke("cmd_export_restored", { req: params });
  }
  browserExportCancelled = false;
  const outputDir = params.targetPath
    ? params.targetPath.replace(/[\\/][^\\/]+$/, "") || resolveBrowserExportRootDir()
    : params.targetDir?.trim()
    ? params.targetDir.trim()
    : params.targetBatchDir
    ? `${params.targetBatchDir}/已还原`
    : `${resolveBrowserExportRootDir()}/已还原`;
  const sortedMappings = [...params.mappings].sort((a, b) => b.token.length - a.token.length);
  const exportedPaths: string[] = [];
  const total = params.items.length;
  const stepDelayMs = Number(
    (window as unknown as { __WUMING_MOCK_EXPORT_STEP_MS__?: number })
      .__WUMING_MOCK_EXPORT_STEP_MS__ ?? 0
  );

  for (let idx = 0; idx < total; idx += 1) {
    const i = params.items[idx];
    const origStem = i.name.replace(/\.[^.]+$/, "");
    const baseStem = origStem.endsWith("_已脱敏") ? origStem.slice(0, -"_已脱敏".length) : origStem;
    const stem = singlePassReplace(
      baseStem,
      sortedMappings.map((m) => ({ from: m.token, to: m.orig }))
    );
    const outPath =
      total === 1 && params.targetPath
        ? params.targetPath
        : `${outputDir}/${stem}_已还原.${exportExt(i.ext)}`;
    const fileName = outPath.split(/[\\/]/).pop() || `${stem}_已还原.${exportExt(i.ext)}`;
    if (browserExportCancelled) {
      emitBrowserExportProgress({
        op: "export_restored",
        current: idx,
        total,
        fileName,
        stage: "cancelled",
        done: true,
        cancelled: true,
      });
      return { outputDir, batchDir: params.targetBatchDir, exportedPaths: [], cancelled: true };
    }
    emitBrowserExportProgress({
      op: "export_restored",
      current: idx + 1,
      total,
      fileName,
      stage: "writing",
      done: false,
      cancelled: false,
    });
    if (stepDelayMs > 0) {
      await new Promise((r) => window.setTimeout(r, stepDelayMs));
    }
    if (browserExportCancelled) {
      emitBrowserExportProgress({
        op: "export_restored",
        current: idx + 1,
        total,
        fileName,
        stage: "cancelled",
        done: true,
        cancelled: true,
      });
      return { outputDir, batchDir: params.targetBatchDir, exportedPaths: [], cancelled: true };
    }
    exportedPaths.push(outPath);
  }

  emitBrowserExportProgress({
    op: "export_restored",
    current: total,
    total,
    fileName: "",
    stage: "done",
    done: true,
    cancelled: false,
  });

  return {
    outputDir,
    batchDir: params.targetBatchDir,
    exportedPaths,
    cancelled: false,
  };
}

export async function exportWmapApi(
  mappings: MappingEntry[],
  passphrase: string,
  autoOpenFolder: boolean,
  options?: { targetDir?: string; targetPath?: string; docStems?: string[]; promptSaveAs?: boolean }
): Promise<string | null> {
  if (isTauriRuntime()) {
    let resolvedTargetPath = options?.targetPath?.trim() || null;
    const resolvedTargetDir = options?.targetDir?.trim() || null;
    if (!resolvedTargetPath && (!resolvedTargetDir || options?.promptSaveAs)) {
      const baseDir = await getExportDirInfoApi()
        .then((info) => info.sharedDir)
        .catch(() => "");
      const sep = baseDir.includes("\\") ? "\\" : "/";
      const defaultName = buildStandaloneWmapFilename(mappings.length);
      const defaultPath = baseDir
        ? `${baseDir.replace(/[\\/]+$/, "")}${sep}${defaultName}`
        : defaultName;
      const chosen = await save({
        title: "另存为还原钥匙 (.wmap)",
        defaultPath,
        filters: [{ name: "悟鸣还原钥匙", extensions: ["wmap"] }],
      });
      if (!chosen) return null;
      resolvedTargetPath = chosen;
    }
    return invoke<string>("cmd_export_wmap", {
      mappings,
      passphrase,
      autoOpenFolder,
      targetDir: resolvedTargetPath ? null : resolvedTargetDir,
      targetPath: resolvedTargetPath,
      docStems: options?.docStems ?? null,
    });
  }
  const targetDir = options?.targetDir?.trim() || null;
  const fileName = targetDir
    ? "【勿发AI】还原钥匙.wmap"
    : buildStandaloneWmapFilename(mappings.length);
  const path = targetDir
    ? `${targetDir}/${fileName}`
    : `${DEFAULT_BROWSER_SAVE_AS_DIR}/${fileName}`;
  const tokens = placeholderIndexKeys(mappings);
  saveBrowserMockWmap({
    path,
    fileName,
    batchDir: targetDir,
    passphrase,
    tokens,
    docStems: options?.docStems ?? [],
    mappings,
    modifiedAtMs: Date.now(),
  });
  return path;
}

export async function pickWmapPathApi(defaultPath?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    title: "选择还原钥匙 (.wmap)",
    defaultPath: defaultPath || undefined,
    filters: [{ name: "悟鸣还原钥匙", extensions: ["wmap"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export function browserWmapPaths(name: string): string[] {
  const paths = loadBrowserMockWmaps().filter((r) => r.fileName === name).map((r) => r.path);
  return paths.length ? paths : [name];
}

export async function wmapRevisionApi(path: string): Promise<string> {
  if (isTauriRuntime()) return JSON.stringify(await invoke<number[]>("cmd_wmap_revision", { path }));
  const record = loadBrowserMockWmaps().find(r => r.path === path);
  if (!record) throw new Error("未找到对应的 .wmap 还原钥匙");
  const bytes = new TextEncoder().encode(JSON.stringify(record));
  return JSON.stringify([...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]);
}

export async function importWmapFromPathApi(
  path: string,
  passphrase: string
): Promise<MappingEntry[]> {
  if (isTauriRuntime()) {
    return invoke<MappingEntry[]>("cmd_import_wmap", { path, passphrase });
  }
  const found = loadBrowserMockWmaps().find((r) => r.path === path);
  if (!found) {
    throw new Error("未找到对应的 .wmap 还原钥匙");
  }
  if (found.passphrase !== passphrase) {
    throw new Error("解密失败：口令错误或文件已损坏");
  }
  return found.mappings;
}

export async function findMatchingWmapsApi(params: {
  sourcePath?: string;
  docName: string;
  aiText: string;
}): Promise<WmapCandidate[]> {
  if (isTauriRuntime()) {
    return invoke<WmapCandidate[]>("cmd_find_matching_wmaps", {
      sourcePath: params.sourcePath ?? null,
      docName: params.docName,
      aiText: params.aiText,
    });
  }
  const docTokens = extractBrowserDocTokens(params.aiText);
  const records = loadBrowserMockWmaps();
  const candidates: WmapCandidate[] = [];
  for (const rec of records) {
    const wmapSet = new Set(rec.tokens);
    const matchedTokens = docTokens.filter((t) => wmapSet.has(t)).length;
    const totalDocTokens = docTokens.length;
    const coverage = totalDocTokens > 0 ? matchedTokens / totalDocTokens : 0;
    const isParentMatch =
      Boolean(params.sourcePath && rec.batchDir) &&
      params.sourcePath!.startsWith(`${rec.batchDir}/`);
    if (!isParentMatch && totalDocTokens > 0 && matchedTokens === 0) continue;
    if (!isParentMatch && totalDocTokens === 0) continue;
    const relation = isParentMatch
      ? "parent_dir"
      : rec.batchDir
      ? "export_root_batch"
      : "export_root_legacy";
    const relationLabel =
      relation === "parent_dir"
        ? "所属批次目录"
        : relation === "export_root_batch"
        ? "历史导出批次"
        : "默认映射目录";
    const score = Math.min(
      100,
      Math.round(((isParentMatch ? 42 : 10) + coverage * 50) * 10) / 10
    );
    const isStrongMatch =
      (coverage >= 0.8 && matchedTokens >= 1) ||
      (isParentMatch && matchedTokens >= 1 && coverage >= 0.5);
    candidates.push({
      path: rec.path,
      fileName: rec.fileName,
      batchDir: rec.batchDir,
      relation,
      relationLabel,
      version: 2,
      matchedTokens,
      totalDocTokens,
      coverage,
      score,
      totalWmapTokens: rec.tokens.length,
      modifiedAtMs: rec.modifiedAtMs,
      isStrongMatch,
    });
  }
  candidates.sort((a, b) => {
    if (a.isStrongMatch !== b.isStrongMatch) return a.isStrongMatch ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    return b.modifiedAtMs - a.modifiedAtMs;
  });
  return candidates.slice(0, 5);
}

const LAST_SHARED_DIR_STORAGE_KEY = "wuming_redaction_last_shared_dir_v1";

function extractParentDir(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, "");
  const idx = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  if (idx <= 0) return "";
  const parent = normalized.slice(0, idx);
  return parent.endsWith(":") ? `${parent}\\` : parent;
}

function rememberSharedDir(filePath: string): void {
  const dir = extractParentDir(filePath);
  if (!dir) return;
  try {
    window.localStorage.setItem(LAST_SHARED_DIR_STORAGE_KEY, dir);
  } catch {
    // ignore storage errors
  }
}

async function resolveSharedTransferDir(fallbackDir?: string): Promise<string> {
  try {
    const remembered = window.localStorage.getItem(LAST_SHARED_DIR_STORAGE_KEY)?.trim();
    if (remembered) return remembered;
  } catch {
    // ignore storage errors
  }
  if (fallbackDir?.trim()) return fallbackDir.trim();
  return getExportDirInfoApi().then((info) => info.sharedDir).catch(() => "");
}

function escapeTomlString(value: string): string {
  return JSON.stringify(value);
}

export function serializeDepartmentTomlBrowser(params: {
  whitelist: string[];
  dictRaw: string;
  autoDictTerms: string[];
  customTags?: CustomTag[];
}): string {
  const autoSet = new Set(params.autoDictTerms);
  const groups = parseDictDsl(params.dictRaw, autoSet);
  const cleanWhitelist = Array.from(
    new Set(params.whitelist.map((s) => s.trim()).filter(Boolean))
  );
  const cleanTags = normalizeCustomTags(params.customTags);

  const lines: string[] = [
    "version = 1",
    `whitelist = [${cleanWhitelist.map(escapeTomlString).join(", ")}]`,
  ];

  for (const tag of cleanTags) {
    lines.push("", "[[custom_tags]]");
    lines.push(`code = ${escapeTomlString(tag.code)}`);
    lines.push(`label = ${escapeTomlString(tag.label)}`);
  }

  for (const g of groups) {
    lines.push("", "[[dictionary]]");
    lines.push(`primary = ${escapeTomlString(g.primary)}`);
    lines.push(`aliases = [${g.aliases.map(escapeTomlString).join(", ")}]`);
    lines.push(`category = ${escapeTomlString(g.category)}`);
    if (g.customCode) {
      lines.push(`customCode = ${escapeTomlString(g.customCode)}`);
    }
    if (g.customReplacement) {
      lines.push(`customReplacement = ${escapeTomlString(g.customReplacement)}`);
    }
    lines.push(`autoAdded = ${g.autoAdded ? "true" : "false"}`);
  }

  return `${lines.join("\n")}\n`;
}

export async function exportDepartmentTomlApi(params: {
  whitelist: string[];
  dictRaw: string;
  autoDictTerms: string[];
  customTags?: CustomTag[];
  filename?: string;
  defaultDir?: string;
  autoOpenFolder: boolean;
}): Promise<string | null> {
  const filename = buildDepartmentTomlFilename(params.filename);
  const cleanCustomTags = normalizeCustomTags(params.customTags);
  if (isTauriRuntime()) {
    const baseDir = await resolveSharedTransferDir(params.defaultDir);
    const sep = baseDir.includes("\\") ? "\\" : "/";
    const defaultPath = baseDir ? `${baseDir.replace(/[\\/]+$/, "")}${sep}${filename}` : filename;
    const chosen = await save({
      title: "导出自定义词库 (.toml)",
      defaultPath,
      filters: [{ name: "悟鸣自定义词库配置", extensions: ["toml"] }],
    });
    if (!chosen) return null;
    rememberSharedDir(chosen);
    return invoke<string>("cmd_export_department_toml", {
      whitelist: params.whitelist,
      dictRaw: params.dictRaw,
      autoDictTerms: params.autoDictTerms,
      customTags: cleanCustomTags,
      filename,
      targetPath: chosen,
      autoOpenFolder: params.autoOpenFolder,
    });
  }
  const tomlPayload = serializeDepartmentTomlBrowser({
    whitelist: params.whitelist,
    dictRaw: params.dictRaw,
    autoDictTerms: params.autoDictTerms,
    customTags: cleanCustomTags,
  });
  const hooks = getWumingTestHooks();
  if (hooks) {
    hooks.lastExportedDepartmentToml = { filename, content: tomlPayload };
  }
  if (typeof document !== "undefined" && typeof URL.createObjectURL === "function") {
    const blob = new Blob([tomlPayload], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  return `${DEFAULT_BROWSER_SAVE_AS_DIR}/${filename}`;
}

const SETTINGS_STORAGE_KEY = "wuming_redaction_settings_v1";
const MODELS_STORAGE_KEY = "wuming_redaction_models_v1";
const DICTIONARY_STORAGE_KEY = "wuming_redaction_dictionary_v1";
export const MODEL_DOWNLOAD_PROGRESS_EVENT = "model-download-progress";
export const APP_UPDATE_STATUS_EVENT = "app-update-status";

function loadBrowserDictionaryProfile(): LoadedDictionaryProfile {
  try {
    const raw = window.localStorage.getItem(DICTIONARY_STORAGE_KEY);
    if (raw === null) {
      return { exists: false, version: 1, dictRaw: "", whitelist: [] };
    }
    const parsed = JSON.parse(raw) as Partial<DictionaryProfile>;
    if (!parsed || typeof parsed !== "object") {
      return { exists: false, version: 1, dictRaw: "", whitelist: [] };
    }
    if (typeof parsed.dictRaw !== "string" || !Array.isArray(parsed.whitelist)) {
      return { exists: false, version: 1, dictRaw: "", whitelist: [] };
    }
    return {
      exists: true,
      version: typeof parsed.version === "number" ? parsed.version : 1,
      dictRaw: parsed.dictRaw,
      whitelist: parsed.whitelist.filter((item): item is string => typeof item === "string"),
    };
  } catch {
    return { exists: false, version: 1, dictRaw: "", whitelist: [] };
  }
}

function saveBrowserDictionaryProfile(profile: DictionaryProfile): void {
  try {
    window.localStorage.setItem(
      DICTIONARY_STORAGE_KEY,
      JSON.stringify({
        version: profile.version || 1,
        dictRaw: profile.dictRaw,
        whitelist: profile.whitelist,
      })
    );
  } catch {
    // Ignore storage quota errors in restricted browser environments.
  }
}

export async function loadDictionaryProfileApi(): Promise<LoadedDictionaryProfile> {
  if (isTauriRuntime()) {
    return invoke<LoadedDictionaryProfile>("cmd_load_dictionary_profile");
  }
  return loadBrowserDictionaryProfile();
}

export async function saveDictionaryProfileApi(profile: DictionaryProfile): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("cmd_save_dictionary_profile", { profile });
  }
  saveBrowserDictionaryProfile(profile);
}

const VALID_ENTITY_CATEGORIES = new Set<EntityCategory>(
  Object.keys(CATEGORY_CODE) as EntityCategory[]
);

function parseTomlStringLiteral(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseTomlStringArray(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, "").replace(/\]$/, "");
  const results: string[] = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    if (m[1] !== undefined) {
      results.push(parseTomlStringLiteral(`"${m[1]}"`));
    } else if (m[2] !== undefined) {
      results.push(m[2]);
    }
  }
  return results;
}

function stripUtf8Bom(raw: string): string {
  return raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
}

function decodeUtf8Strict(buffer: ArrayBuffer): string {
  try {
    return stripUtf8Bom(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
  } catch {
    throw new Error("文件编码不是 UTF-8，请确认选择的是软件导出的词库备份文件");
  }
}

function extractFileBasename(filePath: string): string {
  const cleaned = filePath.replace(/[\\/]+$/, "");
  const idx = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function parseDepartmentTomlBrowser(raw: string): ImportedDepartmentConfig {
  const lines = stripUtf8Bom(raw).split(/\r?\n/);
  let version = 1;
  let whitelist: string[] = [];
  const dictionary: DictGroup[] = [];
  const rawCustomTags: CustomTag[] = [];
  let section: "root" | "dictionary" | "custom_tags" = "root";
  let currentGroup: Partial<DictGroup> | null = null;
  let currentTag: Partial<CustomTag> | null = null;
  let pendingKey: string | null = null;
  let pendingValue = "";

  const flushCurrentGroup = () => {
    if (!currentGroup) return;
    const primary = (currentGroup.primary ?? "").trim();
    if (primary) {
      const cat =
        currentGroup.category && VALID_ENTITY_CATEGORIES.has(currentGroup.category)
          ? currentGroup.category
          : "term";
      const aliases = (currentGroup.aliases ?? [])
        .map((a) => a.trim())
        .filter((a) => a && a !== primary);
      const customReplacement = currentGroup.customReplacement?.trim();
      dictionary.push({
        primary,
        aliases,
        category: cat,
        ...(currentGroup.customCode ? { customCode: currentGroup.customCode } : {}),
        ...(customReplacement ? { customReplacement } : {}),
        autoAdded: Boolean(currentGroup.autoAdded),
      });
    }
    currentGroup = null;
  };

  const flushCurrentTag = () => {
    if (!currentTag) return;
    const code = (currentTag.code ?? "").trim();
    const label = (currentTag.label ?? "").trim();
    if (code && label) {
      rawCustomTags.push({ code, label });
    }
    currentTag = null;
  };

  const applyKeyValue = (key: string, val: string) => {
    const trimmedVal = val.trim();
    if (section === "root") {
      if (key === "version") {
        const parsed = Number(trimmedVal);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw new Error("词库文件格式无效：version 字段异常");
        }
        version = parsed;
      } else if (key === "whitelist") {
        whitelist = parseTomlStringArray(trimmedVal)
          .map((s) => s.trim())
          .filter(Boolean);
      }
      return;
    }

    if (section === "custom_tags" && currentTag) {
      if (key === "code") {
        currentTag.code = parseTomlStringLiteral(trimmedVal).trim();
      } else if (key === "label") {
        currentTag.label = parseTomlStringLiteral(trimmedVal).trim();
      }
      return;
    }

    if (!currentGroup) return;

    if (key === "primary") {
      currentGroup.primary = parseTomlStringLiteral(trimmedVal);
    } else if (key === "aliases") {
      currentGroup.aliases = parseTomlStringArray(trimmedVal);
    } else if (key === "category") {
      const cat = parseTomlStringLiteral(trimmedVal) as EntityCategory;
      currentGroup.category = VALID_ENTITY_CATEGORIES.has(cat) ? cat : "term";
    } else if (key === "customCode" || key === "custom_code") {
      const code = parseTomlStringLiteral(trimmedVal).trim();
      if (code) currentGroup.customCode = code;
    } else if (key === "customReplacement" || key === "custom_replacement") {
      const repl = parseTomlStringLiteral(trimmedVal).trim();
      if (repl) currentGroup.customReplacement = repl;
    } else if (key === "autoAdded" || key === "auto_added") {
      currentGroup.autoAdded = trimmedVal === "true";
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (pendingKey) {
      pendingValue += " " + trimmed;
      if (trimmed.includes("]")) {
        applyKeyValue(pendingKey, pendingValue);
        pendingKey = null;
        pendingValue = "";
      }
      continue;
    }

    if (trimmed === "[[dictionary]]") {
      flushCurrentGroup();
      flushCurrentTag();
      section = "dictionary";
      currentGroup = { aliases: [], category: "term", autoAdded: false };
      continue;
    }

    if (trimmed === "[[custom_tags]]" || trimmed === "[[customTags]]") {
      flushCurrentGroup();
      flushCurrentTag();
      section = "custom_tags";
      currentTag = {};
      continue;
    }

    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) {
      throw new Error("文件格式无效，不是有效的词库备份（.toml）");
    }
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (val.startsWith("[") && !val.includes("]")) {
      pendingKey = key;
      pendingValue = val;
    } else {
      applyKeyValue(key, val);
    }
  }

  if (pendingKey) {
    throw new Error("文件格式无效，不是有效的词库备份（.toml）");
  }
  flushCurrentGroup();
  flushCurrentTag();

  const customTags = normalizeCustomTags(rawCustomTags);

  return {
    version,
    whitelist,
    dictionary,
    dictRaw: serializeDictDsl(dictionary),
    customTags,
  };
}

export async function importDepartmentTomlApi(): Promise<ImportedDepartmentConfig | null> {
  if (isTauriRuntime()) {
    const defaultPath = (await resolveSharedTransferDir()) || undefined;
    const selected = await open({
      multiple: false,
      title: "选择词库备份文件 (.toml)",
      defaultPath,
      filters: [{ name: "悟鸣自定义词库配置", extensions: ["toml"] }],
    });
    if (!selected || Array.isArray(selected)) return null;
    rememberSharedDir(selected);
    const imported = await invoke<ImportedDepartmentConfig>("cmd_import_department_toml", {
      path: selected,
    });
    return {
      ...imported,
      customTags: normalizeCustomTags(imported.customTags),
      fileName: extractFileBasename(selected),
    };
  }

  return new Promise<ImportedDepartmentConfig | null>((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".toml,text/plain";
    let settled = false;

    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      input.remove();
      cb();
    };

    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) {
        finish(() => resolve(null));
        return;
      }
      try {
        const buffer = await file.arrayBuffer();
        const text = decodeUtf8Strict(buffer);
        const parsed = parseDepartmentTomlBrowser(text);
        finish(() => resolve({ ...parsed, fileName: file.name }));
      } catch (err) {
        finish(() => reject(err));
      }
    });

    input.addEventListener("cancel", () => {
      finish(() => resolve(null));
    });

    input.click();
  });
}

export function mergeImportedCustomTags(
  currentTags: CustomTag[],
  importedTags?: CustomTag[]
): { customTags: CustomTag[]; addedTags: number } {
  const existing = normalizeCustomTags(currentTags);
  const incoming = normalizeCustomTags(importedTags);
  const seen = new Set(existing.map((t) => t.code));
  const merged = [...existing];
  let addedTags = 0;

  for (const tag of incoming) {
    if (seen.has(tag.code)) continue;
    if (merged.length >= MAX_CUSTOM_TAGS) break;
    seen.add(tag.code);
    merged.push(tag);
    addedTags += 1;
  }

  return { customTags: merged, addedTags };
}

export function mergeImportedDepartmentConfig(
  currentDictRaw: string,
  currentWhitelist: string[],
  autoDictTerms: Set<string>,
  imported: ImportedDepartmentConfig
): {
  dictRaw: string;
  whitelist: string[];
  addedGroups: number;
  addedAliases: number;
  addedWhitelist: number;
} {
  const existingGroups = parseDictDsl(currentDictRaw, autoDictTerms);
  const mergedGroups: DictGroup[] = existingGroups.map((g) => ({
    ...g,
    aliases: [...g.aliases],
  }));
  const groupIndexByPrimary = new Map<string, number>();
  mergedGroups.forEach((g, idx) => {
    groupIndexByPrimary.set(g.primary.trim(), idx);
  });

  let addedGroups = 0;
  let addedAliases = 0;

  for (const imp of imported.dictionary) {
    const primary = imp.primary.trim();
    if (!primary) continue;
    const cleanAliases = Array.from(
      new Set(imp.aliases.map((a) => a.trim()).filter((a) => a && a !== primary))
    );
    const cleanCustomReplacement = imp.customReplacement?.trim() || undefined;
    const existingIdx = groupIndexByPrimary.get(primary);
    if (existingIdx !== undefined) {
      const target = mergedGroups[existingIdx];
      const aliasSet = new Set(target.aliases);
      for (const alias of cleanAliases) {
        if (!aliasSet.has(alias)) {
          aliasSet.add(alias);
          target.aliases.push(alias);
          addedAliases += 1;
        }
      }
      if (!target.customReplacement && cleanCustomReplacement) {
        target.customReplacement = cleanCustomReplacement;
      }
    } else {
      groupIndexByPrimary.set(primary, mergedGroups.length);
      mergedGroups.push({
        primary,
        aliases: cleanAliases,
        category: imp.category,
        ...(imp.customCode ? { customCode: imp.customCode } : {}),
        ...(cleanCustomReplacement ? { customReplacement: cleanCustomReplacement } : {}),
        autoAdded: false,
      });
      addedGroups += 1;
    }
  }

  const mergedWhitelist = [...currentWhitelist];
  const wlSet = new Set(currentWhitelist.map((s) => s.trim()).filter(Boolean));
  let addedWhitelist = 0;
  for (const rawTerm of imported.whitelist) {
    const term = rawTerm.trim();
    if (term && !wlSet.has(term)) {
      wlSet.add(term);
      mergedWhitelist.push(term);
      addedWhitelist += 1;
    }
  }

  return {
    dictRaw: serializeDictDsl(mergedGroups),
    whitelist: mergedWhitelist,
    addedGroups,
    addedAliases,
    addedWhitelist,
  };
}

/** Mirror of `WEBSITE_URL` in `src-tauri/src/commands.rs`. */
export const WEBSITE_URL = "https://redaction.wumingai.xyz/";

/** Mirror of `OFFLINE_MODELS_PAGE_URL` in `src-tauri/src/commands.rs`. */
export const OFFLINE_MODELS_PAGE_URL = "https://redaction.wumingai.xyz/docs/models/";

/** Mirror of `RELEASES_PAGE_URL` in `src-tauri/src/commands.rs`. */
export const RELEASES_PAGE_URL = "https://redaction.wumingai.xyz/releases/";

const SEMVER_ANCHOR_RE = /^\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/;

/** Builds the official releases URL anchored to `#v<version>` when valid, or falls back to `/releases/`. */
export function buildReleaseNotesUrl(version?: string | null): string {
  const trimmed = (version ?? "").trim();
  const clean = trimmed.replace(/^[vV]/, "");
  if (!clean || clean.length > 32 || !SEMVER_ANCHOR_RE.test(clean)) {
    return RELEASES_PAGE_URL;
  }
  return `${RELEASES_PAGE_URL}#v${clean}`;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  version: 1,
  strictOfflineMode: false,
  customModelSourceUrl: null,
  offlineModelEnabled: true,
  modelSelectMode: "single",
  enabledModelIds: ["astrlink"],
  computePreference: "auto",
  autoCheckUpdates: true,
  acceptedDisclaimerVersion: 0,
  showDisclaimerOnStartup: false,
  onboardingCompleted: false,
  rules: { ...DEFAULT_RULE_CONFIG },
  appendGuardPrompt: true,
  highlightRestored: true,
  autoOpenFolder: true,
  autoAddModelTerms: false,
  themeMode: "system",
  dropEffectEnabled: false,
  dropEffectStyle: DEFAULT_DROP_EFFECT_STYLE,
  dropEffectSoundEnabled: false,
  customExportDir: null,
  scrubOfficeMetadata: true,
  redactExportFilename: true,
  globalShortcutEnabled: true,
  globalShortcut: "Alt+Shift+R",
  activeProfileId: "default",
  customTags: [],
  mappingHistoryStorage: "memory_only",
  postExportAuditEnabled: true,
  legacyImportPromptMode: "ask_on_degraded",
  placeholderColorMode: "source",
  windowsContextMenuEnabled: true,
};

const browserProgressListeners = new Set<(progress: ModelDownloadProgress) => void>();
const browserActiveDownloads = new Map<
  string,
  { timers: number[]; reject: (reason?: unknown) => void; cancelled: boolean }
>();
const browserFailOnceAttempted = new Set<string>();

function emitBrowserDownloadProgress(progress: ModelDownloadProgress) {
  for (const listener of browserProgressListeners) {
    listener(progress);
  }
}

function normalizeThemeMode(raw?: unknown): ThemeMode {
  return raw === "light" || raw === "dark" ? raw : "system";
}

export function normalizeCustomTags(raw?: unknown): CustomTag[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(Object.keys(CODE_TO_CATEGORY));
  const out: CustomTag[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { code?: unknown; label?: unknown };
    const code = typeof rec.code === "string" ? rec.code.trim() : "";
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    if (!isValidCustomTagCode(code) || !label || seen.has(code) || isReservedCustomTagCode(code)) continue;
    seen.add(code);
    out.push({ code, label: label.slice(0, 10) });
    if (out.length >= MAX_CUSTOM_TAGS) break;
  }
  return out;
}

function loadBrowserSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APP_SETTINGS, rules: { ...DEFAULT_RULE_CONFIG } };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      version: parsed.version ?? 1,
      strictOfflineMode: Boolean(parsed.strictOfflineMode),
      customModelSourceUrl:
        typeof parsed.customModelSourceUrl === "string" && parsed.customModelSourceUrl.trim()
          ? parsed.customModelSourceUrl.trim()
          : null,
      offlineModelEnabled: parsed.offlineModelEnabled ?? true,
      modelSelectMode: parsed.modelSelectMode === "multi" ? "multi" : "single",
      enabledModelIds: Array.isArray(parsed.enabledModelIds)
        ? parsed.enabledModelIds.filter((v): v is string => typeof v === "string")
        : ["astrlink"],
      computePreference: parsed.computePreference === "cpu_only" ? "cpu_only" : "auto",
      autoCheckUpdates: parsed.autoCheckUpdates ?? true,
      acceptedDisclaimerVersion:
        typeof parsed.acceptedDisclaimerVersion === "number" &&
        Number.isFinite(parsed.acceptedDisclaimerVersion) &&
        parsed.acceptedDisclaimerVersion >= 0
          ? Math.floor(parsed.acceptedDisclaimerVersion)
          : 0,
      showDisclaimerOnStartup: Boolean(parsed.showDisclaimerOnStartup),
      onboardingCompleted: Boolean(parsed.onboardingCompleted),
      rules: normalizeRules(parsed.rules),
      appendGuardPrompt: parsed.appendGuardPrompt ?? true,
      highlightRestored: parsed.highlightRestored ?? true,
      autoOpenFolder: parsed.autoOpenFolder ?? true,
      autoAddModelTerms: Boolean(parsed.autoAddModelTerms),
      themeMode: normalizeThemeMode(parsed.themeMode),
      dropEffectEnabled: parsed.dropEffectEnabled ?? false,
      dropEffectStyle: normalizeDropEffectStyle(parsed.dropEffectStyle),
      dropEffectSoundEnabled: Boolean(parsed.dropEffectSoundEnabled),
      customExportDir:
        typeof parsed.customExportDir === "string" && parsed.customExportDir.trim()
          ? parsed.customExportDir.trim()
          : null,
      scrubOfficeMetadata: parsed.scrubOfficeMetadata ?? true,
      redactExportFilename: parsed.redactExportFilename ?? true,
      globalShortcutEnabled: parsed.globalShortcutEnabled ?? true,
      globalShortcut:
        typeof parsed.globalShortcut === "string" && parsed.globalShortcut.trim()
          ? parsed.globalShortcut.trim()
          : "Alt+Shift+R",
      activeProfileId:
        typeof parsed.activeProfileId === "string" && parsed.activeProfileId.trim()
          ? parsed.activeProfileId.trim()
          : "default",
      customTags: normalizeCustomTags(parsed.customTags),
      mappingHistoryStorage:
        parsed.mappingHistoryStorage === "encrypted_local" ? "encrypted_local" : "memory_only",
      postExportAuditEnabled: parsed.postExportAuditEnabled ?? true,
      legacyImportPromptMode:
        parsed.legacyImportPromptMode === "always_ask" ||
        parsed.legacyImportPromptMode === "never"
          ? parsed.legacyImportPromptMode
          : "ask_on_degraded",
      placeholderColorMode:
        parsed.placeholderColorMode === "category" ? "category" : "source",
      windowsContextMenuEnabled: parsed.windowsContextMenuEnabled ?? true,
    };
  } catch {
    return { ...DEFAULT_APP_SETTINGS, rules: { ...DEFAULT_RULE_CONFIG } };
  }
}

function saveBrowserSettings(settings: AppSettings) {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors in restricted browser environments.
  }
}

function loadBrowserModels(): OfflineModelInfo[] {
  try {
    const raw = window.localStorage.getItem(MODELS_STORAGE_KEY);
    if (!raw) return DEFAULT_MODELS.map((m) => ({ ...m }));
    const saved = JSON.parse(raw) as OfflineModelInfo[];
    if (!Array.isArray(saved) || saved.length === 0) {
      return DEFAULT_MODELS.map((m) => ({ ...m }));
    }
    const byId = new Map(saved.map((m) => [m.id, m]));
    return DEFAULT_MODELS.map((base) => {
      const stored = byId.get(base.id);
      if (!stored) return { ...base };
      if (base.id === "astrlink") {
        return {
          ...base,
          installed: true,
          installOrigin: "builtin",
          verificationStatus: "builtin",
        };
      }
      return {
        ...base,
        installed: Boolean(stored.installed),
        localPath: stored.localPath ?? null,
        installOrigin: stored.installOrigin ?? null,
        verificationStatus: stored.verificationStatus ?? null,
        installedAt: stored.installedAt ?? null,
      };
    });
  } catch {
    return DEFAULT_MODELS.map((m) => ({ ...m }));
  }
}

function saveBrowserModels(models: OfflineModelInfo[]) {
  try {
    window.localStorage.setItem(MODELS_STORAGE_KEY, JSON.stringify(models));
  } catch {
    // Ignore storage quota errors in restricted browser environments.
  }
}

function parseSizeToBytes(sizeLabel: string): number {
  const m = sizeLabel.match(/([\d.]+)\s*(GB|MB|KB)/i);
  if (!m) return 75 * 1024 * 1024;
  const val = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  if (unit === "GB") return Math.round(val * 1024 * 1024 * 1024);
  if (unit === "KB") return Math.round(val * 1024);
  return Math.round(val * 1024 * 1024);
}

export async function getSettingsApi(): Promise<AppSettings> {
  if (isTauriRuntime()) {
    return invoke<AppSettings>("cmd_get_settings");
  }
  return loadBrowserSettings();
}

export async function saveSettingsApi(settings: AppSettings): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("cmd_save_settings", { settings });
  }
  if (settings.strictOfflineMode) {
    for (const modelId of Array.from(browserActiveDownloads.keys())) {
      await cancelModelDownloadApi(modelId);
    }
    if (browserUpdateStatus.kind !== "ready_to_install") {
      setBrowserUpdateStatus({ kind: "blocked_by_offline_mode" });
    }
  } else if (browserUpdateStatus.kind === "blocked_by_offline_mode") {
    setBrowserUpdateStatus({ kind: "idle" });
  }
  saveBrowserSettings(settings);
  if (settings.mappingHistoryStorage === "memory_only") {
    window.localStorage.removeItem(BROWSER_MAPPING_HISTORY_KEY);
  }
}

export async function exitAppApi(): Promise<boolean> {
  if (isTauriRuntime()) {
    await invoke<void>("cmd_exit_app");
    return true;
  }
  return false;
}

export async function getHardwareInfoApi(
  computePreference?: ComputePreference
): Promise<HardwareAccelerationInfo> {
  if (isTauriRuntime()) {
    return invoke<HardwareAccelerationInfo>("cmd_get_hardware_info", {
      computePreference: computePreference ?? null,
    });
  }
  const pref: ComputePreference = computePreference ?? loadBrowserSettings().computePreference;
  const ua = typeof navigator !== "undefined" ? navigator.userAgent.toLowerCase() : "";
  const isWin = ua.includes("windows");
  const isMac = !isWin && ua.includes("mac");
  const mockOverride =
    typeof window !== "undefined"
      ? ((window as unknown as { __WREDACTION_MOCK_HARDWARE__?: Partial<HardwareAccelerationInfo> })
          .__WREDACTION_MOCK_HARDWARE__ ?? null)
      : null;
  const defaultResources = {
    totalRamMb: 16384,
    availableRamMb: 8192,
    cpuCores: 8,
    availableDiskMb: 51200,
  };
  let base: HardwareAccelerationInfo;
  if (pref === "cpu_only") {
    base = {
      os: isWin ? "windows" : isMac ? "macos" : "linux",
      arch: isMac ? "aarch64" : "x86_64",
      gpuAvailable: isMac || isWin,
      gpuName: isMac ? "Apple Silicon" : isWin ? "DirectML" : null,
      computePreference: "cpu_only",
      onnxProviderChain: ["cpu"],
      ggufProviderChain: ["cpu"],
      activeSummary: "仅 CPU 模式（已禁用 GPU 加速）",
      ...defaultResources,
    };
  } else if (isMac) {
    base = {
      os: "macos",
      arch: "aarch64",
      gpuAvailable: true,
      gpuName: "Apple Silicon",
      computePreference: "auto",
      onnxProviderChain: ["coreml", "cpu"],
      ggufProviderChain: ["metal", "cpu"],
      activeSummary: "Apple Silicon · Metal / CoreML 优先（自动回退 CPU）",
      ...defaultResources,
    };
  } else if (isWin) {
    base = {
      os: "windows",
      arch: "x86_64",
      gpuAvailable: true,
      gpuName: "DirectML",
      computePreference: "auto",
      onnxProviderChain: ["directml", "cpu"],
      ggufProviderChain: ["directml", "cpu"],
      activeSummary: "DirectML 优先（实际以显卡/核显为准，自动回退 CPU）",
      ...defaultResources,
    };
  } else {
    base = {
      os: "linux",
      arch: "x86_64",
      gpuAvailable: false,
      gpuName: null,
      computePreference: "auto",
      onnxProviderChain: ["cpu"],
      ggufProviderChain: ["cpu"],
      activeSummary: "未检测到可用 GPU 加速后端，已自动回退 CPU",
      ...defaultResources,
    };
  }
  return mockOverride ? { ...base, ...mockOverride, computePreference: pref } : base;
}

export async function listModelsApi(): Promise<OfflineModelInfo[]> {
  if (isTauriRuntime()) {
    return invoke<OfflineModelInfo[]>("cmd_list_models");
  }
  return loadBrowserModels();
}

export async function rescanModelsApi(): Promise<OfflineModelInfo[]> {
  if (isTauriRuntime()) {
    return invoke<OfflineModelInfo[]>("cmd_rescan_models");
  }
  return loadBrowserModels();
}

export async function openModelsDirApi(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_open_models_dir");
  }
  return "~/.wredaction/models";
}

export async function getExportDirInfoApi(): Promise<ExportDirInfo> {
  if (isTauriRuntime()) {
    return invoke<ExportDirInfo>("cmd_get_export_dir_info");
  }
  const custom = loadBrowserSettings().customExportDir?.trim() || null;
  const effectiveDir = custom ?? DEFAULT_BROWSER_EXPORT_DIR;
  return {
    defaultDir: DEFAULT_BROWSER_EXPORT_DIR,
    effectiveDir,
    sharedDir: DEFAULT_BROWSER_SAVE_AS_DIR,
    isCustom: Boolean(custom),
  };
}

/** Reads the export folder, so macOS may show a permission prompt: never call it during startup. */
export async function getLatestBatchDirApi(): Promise<string | null> {
  return isTauriRuntime() ? invoke<string | null>("cmd_get_latest_batch_dir") : null;
}

const BROWSER_MOCK_STORAGE_STATS_KEY = "wuming_redaction_mock_storage_stats_v1";
const BROWSER_MAPPING_HISTORY_KEY = "wuming_redaction_mapping_history_v1";

interface BrowserHistoryEntry {
  id: string;
  createdAtMs: number;
  source: string;
  mappings: MappingEntry[];
}

let browserMemoryHistory: BrowserHistoryEntry[] = [];

const MAPPING_HISTORY_MAX_AGE_MS = 7 * 86_400_000;
/** Written into existing history files, so the value stays although the UI no longer uses the name. */
const PASTED_TEXT_SOURCE = "剪贴板速脱";

function dropExpired(list: BrowserHistoryEntry[]): BrowserHistoryEntry[] {
  return list.filter(
    (e) => e.mappings.length > 0 && Date.now() - e.createdAtMs <= MAPPING_HISTORY_MAX_AGE_MS
  );
}

/** Saved history without expired entries, which are removed from storage too. Throws when unreadable. */
function loadStoredBrowserHistory(): BrowserHistoryEntry[] {
  const raw = window.localStorage.getItem(BROWSER_MAPPING_HISTORY_KEY);
  if (!raw) return [];
  const stored = JSON.parse(raw) as BrowserHistoryEntry[];
  const valid = dropExpired(stored);
  if (valid.length !== stored.length) storeBrowserHistory(valid);
  return valid;
}

function storeBrowserHistory(list: BrowserHistoryEntry[]) {
  if (list.length) window.localStorage.setItem(BROWSER_MAPPING_HISTORY_KEY, JSON.stringify(list));
  else window.localStorage.removeItem(BROWSER_MAPPING_HISTORY_KEY);
}

function browserHistoryStats(): MappingHistoryStats {
  browserMemoryHistory = dropExpired(browserMemoryHistory);
  const stats = {
    memoryEntries: browserMemoryHistory.length,
    encryptedDiskEntries: 0,
    legacyPlaintextExists: false,
    encryptedUnreadable: false,
  };
  try {
    stats.encryptedDiskEntries = loadStoredBrowserHistory().length;
  } catch {
    stats.encryptedUnreadable = true;
  }
  return stats;
}

/** Keeps the mappings of pasted text so the AI's reply can be restored later. */
export async function recordMappingHistoryApi(mappings: MappingEntry[]): Promise<number> {
  if (mappings.length === 0) return 0;
  if (isTauriRuntime()) {
    return invoke<number>("cmd_record_mapping_history", { mappings, source: PASTED_TEXT_SOURCE });
  }
  const now = Date.now();
  const entry = { id: `hist_${now}`, createdAtMs: now, source: PASTED_TEXT_SOURCE, mappings };
  browserMemoryHistory = [entry, ...dropExpired(browserMemoryHistory)].slice(0, 30);
  if (loadBrowserSettings().mappingHistoryStorage === "encrypted_local") {
    storeBrowserHistory([entry, ...loadStoredBrowserHistory()].slice(0, 30));
  }
  return browserMemoryHistory.length;
}

export async function matchMappingHistoryApi(
  aiText: string
): Promise<MatchedMappingHistory | null> {
  if (!aiText.trim()) return null;
  if (isTauriRuntime()) {
    return invoke<MatchedMappingHistory | null>("cmd_match_mapping_history", { aiText });
  }
  try {
    const settings = loadBrowserSettings();
    let list = dropExpired(browserMemoryHistory);
    if (settings.mappingHistoryStorage === "encrypted_local") {
      list = [...list, ...loadStoredBrowserHistory()];
    }
    const docTokens = new Set(extractBrowserDocTokens(aiText));
    if (docTokens.size === 0) return null;
    let best: MatchedMappingHistory | null = null;
    for (const entry of list) {
      const entryTokens = new Set(placeholderIndexKeys(entry.mappings));
      let matched = 0;
      for (const tok of docTokens) {
        if (entryTokens.has(tok)) matched += 1;
      }
      if (matched === 0) continue;
      if (
        !best ||
        matched > best.matchedTokens ||
        (matched === best.matchedTokens && entry.createdAtMs > best.createdAtMs)
      ) {
        best = {
          entryId: entry.id,
          source: entry.source,
          createdAtMs: entry.createdAtMs,
          matchedTokens: matched,
          totalDocTokens: docTokens.size,
          mappings: entry.mappings,
        };
      }
    }
    return best;
  } catch {
    return null;
  }
}

export async function clearMappingHistoryApi(): Promise<MappingHistoryStats> {
  if (isTauriRuntime()) {
    return invoke<MappingHistoryStats>("cmd_clear_mapping_history");
  }
  browserMemoryHistory = [];
  try {
    window.localStorage.removeItem(BROWSER_MAPPING_HISTORY_KEY);
  } catch {
    // ignore
  }
  return browserHistoryStats();
}

export async function getMappingHistoryStatsApi(): Promise<MappingHistoryStats> {
  if (isTauriRuntime()) {
    return invoke<MappingHistoryStats>("cmd_get_mapping_history_stats");
  }
  return browserHistoryStats();
}

export async function burnSessionApi(): Promise<BurnSessionReport> {
  if (isTauriRuntime()) {
    return invoke<BurnSessionReport>("cmd_burn_session");
  }
  const memCount = browserMemoryHistory.length;
  browserMemoryHistory = [];
  let removedDisk = false;
  try {
    if (window.localStorage.getItem(BROWSER_MAPPING_HISTORY_KEY)) {
      removedDisk = true;
    }
    window.localStorage.removeItem(BROWSER_MAPPING_HISTORY_KEY);
  } catch {
    // ignore
  }
  browserTelemetry.lastExportAudit = null;
  browserTelemetry.lastRedactDurationMs = null;
  browserTelemetry.lastLayerCounts = {
    dictCount: 0,
    regexCount: 0,
    modelCount: 0,
    lowConfidenceCount: 0,
  };
  return {
    clearedOnnxCacheEntries: 0,
    clearedMemoryHistoryEntries: memCount,
    removedDiskHistory: removedDisk,
    clearedLegacyConverters: 0,
    clearedOnnxSessions: 0,
  };
}

export async function exportAuditReportApi(
  audit: ExportAuditSummary,
  targetDir?: string,
  autoOpenFolder = true
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_export_audit_report", { audit, targetDir, autoOpenFolder });
  }
  const base = targetDir?.trim() || DEFAULT_BROWSER_EXPORT_DIR;
  return `${base}/脱敏零残留自检凭证.md`;
}

export async function getExportStorageStatsApi(olderThanDays = 30): Promise<ExportStorageStats> {
  if (isTauriRuntime()) {
    return invoke<ExportStorageStats>("cmd_get_export_storage_stats", { olderThanDays });
  }
  try {
    const raw = window.localStorage.getItem(BROWSER_MOCK_STORAGE_STATS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ExportStorageStats>;
      return {
        batchCount: parsed.batchCount ?? 0,
        totalBytes: parsed.totalBytes ?? 0,
        oldBatchCount: parsed.oldBatchCount ?? 0,
        oldBatchBytes: parsed.oldBatchBytes ?? 0,
        olderThanDays,
      };
    }
  } catch {
    // Ignore malformed mock storage.
  }
  return {
    batchCount: 0,
    totalBytes: 0,
    oldBatchCount: 0,
    oldBatchBytes: 0,
    olderThanDays,
  };
}

export async function cleanupOldTaskBatchesApi(
  olderThanDays = 30
): Promise<CleanupOldBatchesResult> {
  if (isTauriRuntime()) {
    return invoke<CleanupOldBatchesResult>("cmd_cleanup_old_task_batches", { olderThanDays });
  }
  const current = await getExportStorageStatsApi(olderThanDays);
  const next: ExportStorageStats = {
    batchCount: Math.max(0, current.batchCount - current.oldBatchCount),
    totalBytes: Math.max(0, current.totalBytes - current.oldBatchBytes),
    oldBatchCount: 0,
    oldBatchBytes: 0,
    olderThanDays,
  };
  try {
    window.localStorage.setItem(BROWSER_MOCK_STORAGE_STATS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors.
  }
  return {
    movedCount: current.oldBatchCount,
    freedBytes: current.oldBatchBytes,
    failedCount: 0,
    remainingBatchCount: next.batchCount,
    remainingBytes: next.totalBytes,
  };
}

export async function openExportDirApi(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_open_export_dir");
  }
  return resolveBrowserExportRootDir();
}

export async function openRedactedDirApi(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_open_redacted_dir");
  }
  return `${resolveBrowserExportRootDir()}/已脱敏`;
}

/** Opens a validated legacy source document in the user's default Office / WPS app so they can Save As modern format. */
export async function openSourceDocumentApi(path: string): Promise<void> {
  if (!path.trim()) return;
  if (isTauriRuntime()) {
    await invoke<void>("cmd_open_source_document", { path });
  }
}

/** Reveals a local file in Finder / Windows Explorer. */
export async function revealPathApi(path: string): Promise<void> {
  if (!path.trim()) return;
  if (isTauriRuntime()) {
    await invoke<void>("cmd_reveal_path", { path });
  }
}

/** Opens the product website in the system browser. The desktop command knows the address. */
export async function openWebsiteApi(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("cmd_open_website");
    return;
  }
  window.open(WEBSITE_URL, "_blank", "noopener,noreferrer");
}

/** Opens the offline model download guide page (OSS ZIP + HF-Mirror) in the system browser. */
export async function openOfflineModelsPageApi(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("cmd_open_offline_models_page");
    return;
  }
  window.open(OFFLINE_MODELS_PAGE_URL, "_blank", "noopener,noreferrer");
}

/** Opens the official release notes page anchored to `#v<version>` in the system browser. */
export async function openReleaseNotesApi(version?: string | null): Promise<string> {
  const url = buildReleaseNotesUrl(version);
  if (isTauriRuntime()) {
    await invoke("cmd_open_release_notes", { version: version ?? null });
    return url;
  }
  browserMockOpenedReleaseNotesUrls.push(url);
  window.open(url, "_blank", "noopener,noreferrer");
  return url;
}

export async function pickExportDirApi(currentDir?: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await open({
      directory: true,
      multiple: false,
      defaultPath: currentDir || undefined,
      title: "选择默认导出文件夹",
    });
    if (!selected || Array.isArray(selected)) return null;
    return selected.trim() || null;
  }
  const input = window.prompt("请输入自定义导出目录路径（留空则取消）：", currentDir ?? "");
  if (input === null) return null;
  const trimmed = input.trim();
  return trimmed ? trimmed : null;
}

export async function importOfflineModelPackageApi(modelId: string): Promise<string | null> {
  if (!isTauriRuntime()) {
    const models = loadBrowserModels();
    const target = models.find((m) => m.id === modelId);
    if (!target) {
      throw new Error(`未知模型 ID: ${modelId}`);
    }
    const artifact = target.artifactFilename ?? "model.onnx";
    const localPath = `~/.wredaction/models/${modelId}/${artifact}`;
    const updated = models.map((m) =>
      m.id === modelId
        ? {
            ...m,
            installed: true,
            localPath,
            installOrigin: "manual_import" as const,
            verificationStatus: "unverified_custom" as const,
            installedAt: new Date().toISOString(),
          }
        : m
    );
    saveBrowserModels(updated);
    return localPath;
  }
  const selected = await open({
    multiple: false,
    filters: [{ name: "离线模型包", extensions: ["onnx", "gguf", "zip", "bin"] }],
  });
  if (!selected || Array.isArray(selected)) return null;
  return invoke<string>("cmd_import_offline_model", { modelId, sourcePath: selected });
}

export async function uninstallModelApi(modelId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("cmd_uninstall_model", { modelId });
  }
  if (modelId === "astrlink") {
    throw new Error("内置基线模型不可卸载");
  }
  await cancelModelDownloadApi(modelId);
  const models = loadBrowserModels();
  const updated = models.map((m) =>
    m.id === modelId
      ? {
          ...m,
          installed: false,
          enabled: false,
          localPath: null,
          installOrigin: null,
          verificationStatus: null,
          installedAt: null,
        }
      : m
  );
  saveBrowserModels(updated);
}

export async function downloadModelApi(modelId: string): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_download_model", { modelId });
  }
  const settings = loadBrowserSettings();
  if (settings.strictOfflineMode) {
    const err =
      "当前已开启严格纯离线模式，已禁止应用内模型下载。请先关闭严格纯离线模式，或使用「手动导入」安装模型包。";
    emitBrowserDownloadProgress({
      modelId,
      downloadedBytes: 0,
      totalBytes: null,
      speedBytesPerSec: 0,
      stage: "error",
      error: err,
    });
    throw new Error(err);
  }

  const models = loadBrowserModels();
  const target = models.find((m) => m.id === modelId);
  if (!target) {
    throw new Error(`未知模型 ID: ${modelId}`);
  }
  if (!target.downloadAvailable && !settings.customModelSourceUrl) {
    const err = "当前模型暂无内置公开直链，请配置自定义下载源或使用「手动导入」。";
    emitBrowserDownloadProgress({
      modelId,
      downloadedBytes: 0,
      totalBytes: null,
      speedBytesPerSec: 0,
      stage: "error",
      error: err,
    });
    throw new Error(err);
  }
  if (browserActiveDownloads.has(modelId)) {
    throw new Error("该模型正在下载中，请勿重复发起");
  }

  const totalBytes = target.expectedBytes ?? parseSizeToBytes(target.size);
  const artifact = target.artifactFilename ?? "model.onnx";
  const localPath = `~/.wredaction/models/${modelId}/${artifact}`;
  const customUrl = settings.customModelSourceUrl ?? "";
  const shouldFailThisAttempt =
    customUrl.includes("fail-once") && !browserFailOnceAttempted.has(`${modelId}:${customUrl}`);

  return new Promise<string>((resolve, reject) => {
    const task = { timers: [] as number[], reject, cancelled: false };
    browserActiveDownloads.set(modelId, task);

    const schedule = (ms: number, fn: () => void) => {
      const id = window.setTimeout(() => {
        if (task.cancelled) return;
        fn();
      }, ms);
      task.timers.push(id);
    };

    emitBrowserDownloadProgress({
      modelId,
      downloadedBytes: Math.round(totalBytes * 0.15),
      totalBytes,
      speedBytesPerSec: 12_800_000,
      stage: "downloading",
      error: null,
    });

    schedule(140, () => {
      emitBrowserDownloadProgress({
        modelId,
        downloadedBytes: Math.round(totalBytes * 0.48),
        totalBytes,
        speedBytesPerSec: 15_200_000,
        stage: "downloading",
        error: null,
      });
    });

    if (shouldFailThisAttempt) {
      schedule(280, () => {
        browserFailOnceAttempted.add(`${modelId}:${customUrl}`);
        browserActiveDownloads.delete(modelId);
        const err = "镜像源连接超时，请检查网络或点击「重试」";
        emitBrowserDownloadProgress({
          modelId,
          downloadedBytes: Math.round(totalBytes * 0.48),
          totalBytes,
          speedBytesPerSec: 0,
          stage: "error",
          error: err,
        });
        reject(new Error(err));
      });
      return;
    }

    schedule(300, () => {
      emitBrowserDownloadProgress({
        modelId,
        downloadedBytes: Math.round(totalBytes * 0.85),
        totalBytes,
        speedBytesPerSec: 14_600_000,
        stage: "downloading",
        error: null,
      });
    });

    schedule(440, () => {
      emitBrowserDownloadProgress({
        modelId,
        downloadedBytes: totalBytes,
        totalBytes,
        speedBytesPerSec: 0,
        stage: "verifying",
        error: null,
      });
    });

    schedule(560, () => {
      browserActiveDownloads.delete(modelId);
      const latestModels = loadBrowserModels();
      const updated = latestModels.map((m) =>
        m.id === modelId
          ? {
              ...m,
              installed: true,
              localPath,
              installOrigin: "downloaded" as const,
              verificationStatus: "verified" as const,
              installedAt: new Date().toISOString(),
            }
          : m
      );
      saveBrowserModels(updated);
      emitBrowserDownloadProgress({
        modelId,
        downloadedBytes: totalBytes,
        totalBytes,
        speedBytesPerSec: 0,
        stage: "done",
        error: null,
      });
      resolve(localPath);
    });
  });
}

export async function cancelModelDownloadApi(modelId: string): Promise<boolean> {
  if (isTauriRuntime()) {
    return invoke<boolean>("cmd_cancel_model_download", { modelId });
  }
  const task = browserActiveDownloads.get(modelId);
  if (!task) return false;
  task.cancelled = true;
  for (const t of task.timers) {
    window.clearTimeout(t);
  }
  browserActiveDownloads.delete(modelId);
  emitBrowserDownloadProgress({
    modelId,
    downloadedBytes: 0,
    totalBytes: null,
    speedBytesPerSec: 0,
    stage: "cancelled",
    error: null,
  });
  task.reject(new Error("模型下载已取消"));
  return true;
}

export async function listenModelDownloadProgress(
  handler: (progress: ModelDownloadProgress) => void
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<ModelDownloadProgress>(MODEL_DOWNLOAD_PROGRESS_EVENT, (event) => {
      handler(event.payload);
    });
  }
  browserProgressListeners.add(handler);
  return () => {
    browserProgressListeners.delete(handler);
  };
}

const browserUpdateListeners = new Set<(status: UpdateStatus) => void>();
let browserUpdateStatus: UpdateStatus = { kind: "idle" };
let browserMockCheckResult: UpdateStatus | null = null;
let browserMockInstallCount = 0;

function setBrowserUpdateStatus(status: UpdateStatus): UpdateStatus {
  browserUpdateStatus = status;
  for (const listener of browserUpdateListeners) {
    listener(status);
  }
  return status;
}

export interface BrowserUpdaterMockController {
  emitStatus: (status: UpdateStatus) => void;
  setCheckResult: (status: UpdateStatus | null) => void;
  getInstallCount: () => number;
  getOpenedReleaseNotesUrls: () => string[];
  reset: () => void;
}

const browserMockOpenedReleaseNotesUrls: string[] = [];

declare global {
  interface Window {
    __WUMING_UPDATER_MOCK__?: BrowserUpdaterMockController;
  }
}

if (typeof window !== "undefined" && !isTauriRuntime()) {
  window.__WUMING_UPDATER_MOCK__ = {
    emitStatus(status: UpdateStatus) {
      setBrowserUpdateStatus(status);
    },
    setCheckResult(status: UpdateStatus | null) {
      browserMockCheckResult = status;
    },
    getInstallCount() {
      return browserMockInstallCount;
    },
    getOpenedReleaseNotesUrls() {
      return [...browserMockOpenedReleaseNotesUrls];
    },
    reset() {
      browserMockCheckResult = null;
      browserMockInstallCount = 0;
      browserMockOpenedReleaseNotesUrls.length = 0;
      setBrowserUpdateStatus({ kind: "idle" });
    },
  };
}

export async function getAppVersionApi(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_get_app_version");
  }
  return appVersion;
}

export async function getUpdateStatusApi(): Promise<UpdateStatus> {
  if (isTauriRuntime()) {
    return invoke<UpdateStatus>("cmd_get_update_status");
  }
  return browserUpdateStatus;
}

export async function checkForUpdateApi(autoDownload = true): Promise<UpdateStatus> {
  if (isTauriRuntime()) {
    return invoke<UpdateStatus>("cmd_check_for_update", { autoDownload });
  }
  const settings = loadBrowserSettings();
  if (settings.strictOfflineMode) {
    return setBrowserUpdateStatus({ kind: "blocked_by_offline_mode" });
  }
  setBrowserUpdateStatus({ kind: "checking" });
  await new Promise((resolve) => window.setTimeout(resolve, 120));
  if (loadBrowserSettings().strictOfflineMode) {
    return setBrowserUpdateStatus({ kind: "blocked_by_offline_mode" });
  }
  if (browserMockCheckResult) {
    return setBrowserUpdateStatus(browserMockCheckResult);
  }
  return setBrowserUpdateStatus({ kind: "up_to_date" });
}

export async function installReadyUpdateApi(): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("cmd_install_ready_update");
  }
  if (browserUpdateStatus.kind !== "ready_to_install") {
    throw new Error("当前没有已就绪的更新包可安装");
  }
  browserMockInstallCount += 1;
}

export async function listenAppUpdateStatus(
  handler: (status: UpdateStatus) => void
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<UpdateStatus>(APP_UPDATE_STATUS_EVENT, (event) => {
      handler(event.payload);
    });
  }
  browserUpdateListeners.add(handler);
  return () => {
    browserUpdateListeners.delete(handler);
  };
}

export async function inspectDocumentsMetadataApi(
  docs: Array<{ name: string; ext: string; sourcePath?: string; warning?: string }>
): Promise<DocumentMetadataSummary[]> {
  if (isTauriRuntime()) {
    const paths = docs
      .filter((d) => d.sourcePath && isOfficeExt(d.ext))
      .map((d) => d.sourcePath as string);
    if (paths.length === 0) return [];
    return invoke<DocumentMetadataSummary[]>("cmd_inspect_documents_metadata", { paths });
  }
  return docs
    .filter((d) => isOfficeExt(d.ext))
    .map((d) => {
      const items: HiddenMetadataItem[] =
        d.ext === "docx" || d.ext === "doc" || d.ext === "wps"
          ? [
              { kind: "author", label: "作者", detail: "作者（文件核心属性）" },
              { kind: "last_modified_by", label: "最后修改人", detail: "最后修改人" },
              { kind: "comments", label: "批注", detail: "批注 2 条" },
              { kind: "revisions", label: "修订", detail: "修订 3 处" },
              { kind: "annotation_author", label: "批注/修订作者", detail: "批注/修订作者（审阅记录）" },
            ]
          : d.ext === "pptx" || d.ext === "ppt" || d.ext === "dps"
            ? [
                { kind: "author", label: "作者", detail: "作者（文件核心属性）" },
                { kind: "notes", label: "演讲者备注", detail: "演讲者备注" },
                { kind: "comments", label: "批注", detail: "幻灯片批注" },
              ]
            : [
                { kind: "author", label: "作者", detail: "作者（文件核心属性）" },
                { kind: "comments", label: "批注", detail: "工作表批注" },
              ];
      const imgMatch = d.warning?.match(/含\s*(\d+)\s*张图片/);
      const imageCount = imgMatch ? Number(imgMatch[1]) : 0;
      return {
        docPath: d.sourcePath ?? d.name,
        docName: d.name,
        items,
        totalCount: items.length,
        imageCount,
      };
    });
}

export async function readClipboardTextApi(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_read_clipboard_text");
  }
  try {
    return (await navigator.clipboard.readText()) ?? "";
  } catch {
    return "";
  }
}

export async function writeClipboardTextApi(text: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("cmd_write_clipboard_text", { text });
  }
  await navigator.clipboard.writeText(text);
}

export async function listenQuickClipboardAction(
  handler: (mode: "redact" | "restore") => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<string>("quick-clipboard-action", (event) => {
    handler(event.payload === "restore" ? "restore" : "redact");
  });
}

// ---------- Local Security White-box Telemetry ----------

const browserTelemetry: SecurityStatus = {
  outboundRequestCount: 0,
  recentOutboundRequests: [],
  activeModelName: "",
  activeBackend: "",
  lastRedactDurationMs: null,
  lastLayerCounts: {
    dictCount: 0,
    regexCount: 0,
    modelCount: 0,
    lowConfidenceCount: 0,
  },
};

function formatProviderLabelBrowser(kind: ExecutionProviderKind): string {
  switch (kind) {
    case "coreml":
      return "CoreML";
    case "metal":
      return "Metal";
    case "directml":
      return "DirectML";
    case "cuda":
      return "CUDA";
    default:
      return "CPU";
  }
}

function deriveBrowserEngineLabels(
  offlineModelEnabled: boolean,
  enabledModelIds?: string[],
  activeBackends?: ActiveModelBackendInfo[]
): { activeModelName: string; activeBackend: string } {
  const settings = loadBrowserSettings();
  const ids = enabledModelIds ?? settings.enabledModelIds;
  if (!offlineModelEnabled || ids.length === 0) {
    return { activeModelName: "未启用模型", activeBackend: "未启用模型" };
  }
  const models = loadBrowserModels();
  const activeNames = ids
    .map((id) => models.find((m) => m.id === id && m.installed && m.engineReady)?.name)
    .filter((n): n is string => Boolean(n));
  if (activeNames.length === 0) {
    return { activeModelName: "未启用模型", activeBackend: "未启用模型" };
  }
  const activeModelName =
    activeNames.length === 1
      ? activeNames[0]
      : `${activeNames[0]} 等 ${activeNames.length} 个模型`;

  if (activeBackends && activeBackends.length > 0) {
    const labels = Array.from(
      new Set(activeBackends.map((b) => formatProviderLabelBrowser(b.activeProvider)))
    );
    return { activeModelName, activeBackend: labels.join(" / ") };
  }

  return { activeModelName, activeBackend: "CPU" };
}

function recordBrowserRedactionTelemetry(
  durationMs: number,
  layerCounts: {
    dictCount: number;
    regexCount: number;
    modelCount: number;
    lowConfidenceCount: number;
  },
  offlineModelEnabled: boolean,
  enabledModelIds?: string[],
  activeBackends?: ActiveModelBackendInfo[]
) {
  const labels = deriveBrowserEngineLabels(offlineModelEnabled, enabledModelIds, activeBackends);
  browserTelemetry.lastRedactDurationMs = durationMs;
  browserTelemetry.lastLayerCounts = { ...layerCounts };
  browserTelemetry.activeModelName = labels.activeModelName;
  browserTelemetry.activeBackend = labels.activeBackend;
}

export async function getSecurityStatusApi(): Promise<SecurityStatus> {
  if (isTauriRuntime()) {
    return invoke<SecurityStatus>("cmd_get_security_status");
  }
  const settings = loadBrowserSettings();
  const fallbackLabels = deriveBrowserEngineLabels(
    settings.offlineModelEnabled,
    settings.enabledModelIds
  );
  const recent: OutboundRequestRecord[] = settings.strictOfflineMode
    ? []
    : browserTelemetry.recentOutboundRequests.slice(0, 10);
  const history = browserHistoryStats();
  return {
    outboundRequestCount: settings.strictOfflineMode ? 0 : browserTelemetry.outboundRequestCount,
    recentOutboundRequests: recent,
    activeModelName: browserTelemetry.activeModelName || fallbackLabels.activeModelName,
    activeBackend: browserTelemetry.activeBackend || fallbackLabels.activeBackend,
    lastRedactDurationMs: browserTelemetry.lastRedactDurationMs,
    lastLayerCounts: { ...browserTelemetry.lastLayerCounts },
    onnxCacheEntries: 0,
    memoryHistoryEntries: history.memoryEntries,
    encryptedDiskHistoryEntries: history.encryptedDiskEntries,
    plaintextDiskHistoryPresent: history.legacyPlaintextExists,
    encryptedHistoryUnreadable: history.encryptedUnreadable,
    lastExportAudit: browserTelemetry.lastExportAudit ?? null,
  };
}

// ---------- Feedback ----------

/** Mirror of the constants in `src-tauri/src/feedback.rs`. */
const FEEDBACK_ENDPOINT = "https://admin.wumingai.xyz/api/feedback";
export const STRICT_OFFLINE_FEEDBACK_ERROR =
  "当前已开启严格纯离线模式，反馈没有发送。如需提交，请先在「设置 → 安全与数据」关闭该模式。";

export const FEEDBACK_DOC_EXTENSIONS = [
  "docx",
  "doc",
  "wps",
  "xlsx",
  "xls",
  "et",
  "pptx",
  "ppt",
  "dps",
  "pdf",
  "csv",
  "txt",
  "md",
  "markdown",
] as const;

export async function inspectFeedbackFilesApi(paths: string[]): Promise<InspectedFeedbackFile[]> {
  if (!isTauriRuntime() || paths.length === 0) {
    return [];
  }
  return invoke<InspectedFeedbackFile[]>("cmd_inspect_feedback_files", { paths });
}

export async function pickFeedbackDocumentsApi(): Promise<InspectedFeedbackFile[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  const selected = await open({
    multiple: true,
    title: "选择要随反馈附带的相关文档（选填，最多 2 个，单个 ≤ 10MB）",
    filters: [
      {
        name: "支持的文档格式",
        extensions: [...FEEDBACK_DOC_EXTENSIONS],
      },
      {
        name: "所有文件",
        extensions: ["*"],
      },
    ],
  });
  if (!selected) return [];
  const paths = Array.isArray(selected) ? selected : [selected];
  return inspectFeedbackFilesApi(paths);
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const raw = b64.includes(",") && b64.toLowerCase().startsWith("data:") ? b64.split(",", 2)[1] : b64;
  const bin = atob(raw);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/** 桌面端由后端发送；这里的 fetch 只用于浏览器预览与端到端测试。 */
export async function submitFeedbackApi(submission: FeedbackSubmission): Promise<number | null> {
  if (isTauriRuntime()) {
    return invoke<number | null>("cmd_submit_feedback", { submission });
  }
  if (loadBrowserSettings().strictOfflineMode) {
    throw new Error(STRICT_OFFLINE_FEEDBACK_ERROR);
  }
  browserTelemetry.outboundRequestCount += 1;
  browserTelemetry.recentOutboundRequests = [
    {
      purpose: "问题反馈",
      targetDomain: new URL(FEEDBACK_ENDPOINT).host,
      timestamp: new Date().toISOString(),
    },
    ...browserTelemetry.recentOutboundRequests,
  ].slice(0, 10);

  const hasAttachments = Boolean(submission.attachments && submission.attachments.length > 0);
  let res: Response;
  if (hasAttachments) {
    const form = new FormData();
    const { attachments, ...payloadRest } = submission;
    form.append("payload", JSON.stringify(payloadRest));
    for (const att of attachments || []) {
      const bytes = att.bytesBase64 ? decodeBase64ToBytes(att.bytesBase64) : new Uint8Array(0);
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "application/octet-stream" });
      form.append("attachments", blob, att.name);
    }
    res = await fetch(FEEDBACK_ENDPOINT, {
      method: "POST",
      headers: { "X-Site-Id": submission.site },
      body: form,
    });
  } else {
    res = await fetch(FEEDBACK_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Site-Id": submission.site },
      body: JSON.stringify(submission),
    });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `提交失败（HTTP ${res.status}）`);
  }
  return data.id ?? null;
}

// ---------- Local Redaction Profiles ----------

export const DEFAULT_PROFILE_ID = "default";
export const DEFAULT_PROFILE_NAME = "通用";
const PROFILES_STORAGE_KEY = "wuming_redaction_profiles_v1";
const PROFILES_BACKUPS_STORAGE_KEY = "wuming_redaction_profile_backups_v1";

interface BrowserDictBackupSnapshot {
  id: string;
  fileName: string;
  reason: string;
  appVersion: string;
  createdAt: string;
  profiles: RedactionProfile[];
}

interface WumingTestHooks {
  failNextProfileSave?: string | null;
  bootstrapDelayMs?: number;
  lastExportedDepartmentToml?: { filename: string; content: string } | null;
}

function getWumingTestHooks(): WumingTestHooks | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { __WUMING_TEST_HOOKS__?: WumingTestHooks }).__WUMING_TEST_HOOKS__;
}

function loadBrowserDictBackups(): BrowserDictBackupSnapshot[] {
  try {
    const raw = window.localStorage.getItem(PROFILES_BACKUPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BrowserDictBackupSnapshot[]) : [];
  } catch {
    return [];
  }
}

function saveBrowserDictBackups(snaps: BrowserDictBackupSnapshot[]): void {
  try {
    window.localStorage.setItem(PROFILES_BACKUPS_STORAGE_KEY, JSON.stringify(snaps.slice(0, 10)));
  } catch {
    // Ignore storage quota errors in browser mode.
  }
}

function recordBrowserBackupSnapshot(map: Record<string, RedactionProfile>, reason: string): void {
  const profiles = Object.values(map).map((p) => ({
    ...p,
    whitelist: [...p.whitelist],
  }));
  if (profiles.length === 0) return;
  const now = new Date().toISOString();
  const id = `snapshot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const snap: BrowserDictBackupSnapshot = {
    id,
    fileName: `${id}.json`,
    reason,
    appVersion: APP_FALLBACK_VERSION,
    createdAt: now,
    profiles,
  };
  const prev = loadBrowserDictBackups();
  saveBrowserDictBackups([snap, ...prev]);
}

function summarizeBrowserBackup(s: BrowserDictBackupSnapshot): DictBackupSummary {
  return {
    id: s.id,
    fileName: s.fileName,
    reason: s.reason,
    appVersion: s.appVersion,
    createdAt: s.createdAt,
    profileCount: s.profiles.length,
    totalDictEntries: s.profiles.reduce(
      (sum, p) => sum + parseDictDsl(p.dictRaw, new Set()).length,
      0
    ),
    totalWhitelistEntries: s.profiles.reduce(
      (sum, p) => sum + p.whitelist.filter((w) => w.trim().length > 0).length,
      0
    ),
  };
}

function loadBrowserProfilesMap(): Record<string, RedactionProfile> {
  try {
    const raw = window.localStorage.getItem(PROFILES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, RedactionProfile>;
      if (parsed && typeof parsed === "object") {
        if (!parsed[DEFAULT_PROFILE_ID]) {
          parsed[DEFAULT_PROFILE_ID] = {
            version: 1,
            id: DEFAULT_PROFILE_ID,
            name: DEFAULT_PROFILE_NAME,
            dictRaw: "",
            whitelist: [],
            updatedAt: "",
          };
        }
        return parsed;
      }
    }
  } catch {
    // Fall through to legacy migration.
  }

  // Smoothly migrate legacy dictionary profile in browser mode
  let legacyDictRaw = "";
  let legacyWhitelist: string[] = [];
  let hasLegacy = false;
  try {
    const rawDict = window.localStorage.getItem("wuming_redaction_dictionary_v1");
    if (rawDict) {
      const parsed = JSON.parse(rawDict) as Partial<DictionaryProfile>;
      if (typeof parsed.dictRaw === "string" || Array.isArray(parsed.whitelist)) {
        legacyDictRaw = typeof parsed.dictRaw === "string" ? parsed.dictRaw : "";
        legacyWhitelist = Array.isArray(parsed.whitelist)
          ? parsed.whitelist.filter((w): w is string => typeof w === "string")
          : [];
        hasLegacy = true;
      }
    }
  } catch {
    // Ignore parse error.
  }

  const initial: Record<string, RedactionProfile> = {
    [DEFAULT_PROFILE_ID]: {
      version: 1,
      id: DEFAULT_PROFILE_ID,
      name: DEFAULT_PROFILE_NAME,
      dictRaw: legacyDictRaw,
      whitelist: legacyWhitelist,
      updatedAt: hasLegacy ? new Date().toISOString() : "",
    },
  };
  if (hasLegacy) {
    saveBrowserProfilesMap(initial);
  }
  return initial;
}

function saveBrowserProfilesMap(map: Record<string, RedactionProfile>) {
  try {
    window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota error.
  }
}

function summarizeBrowserProfile(profile: RedactionProfile): RedactionProfileSummary {
  const isDefault = profile.id === DEFAULT_PROFILE_ID;
  return {
    id: profile.id,
    name: isDefault ? DEFAULT_PROFILE_NAME : profile.name,
    isDefault,
    dictCount: parseDictDsl(profile.dictRaw, new Set()).length,
    whitelistCount: profile.whitelist.filter((w) => w.trim().length > 0).length,
    updatedAt: profile.updatedAt,
  };
}

function deduplicateBrowserProfileName(
  existingNames: Set<string>,
  desired: string
): string {
  if (!existingNames.has(desired)) return desired;
  for (let n = 2; n <= 999; n += 1) {
    const candidate = `${desired} (${n})`;
    if (!existingNames.has(candidate)) return candidate;
  }
  return `${desired}_${Date.now().toString(36)}`;
}

export async function listProfilesApi(): Promise<RedactionProfileSummary[]> {
  if (isTauriRuntime()) {
    return invoke<RedactionProfileSummary[]>("cmd_list_profiles");
  }
  const map = loadBrowserProfilesMap();
  const def = map[DEFAULT_PROFILE_ID];
  const others = Object.values(map)
    .filter((p) => p.id !== DEFAULT_PROFILE_ID)
    .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN") || a.id.localeCompare(b.id));
  return [summarizeBrowserProfile(def), ...others.map(summarizeBrowserProfile)];
}

export async function getProfileApi(profileId: string): Promise<RedactionProfile> {
  if (isTauriRuntime()) {
    return invoke<RedactionProfile>("cmd_get_profile", { profileId });
  }
  const map = loadBrowserProfilesMap();
  const found = map[profileId];
  if (!found) {
    throw new Error(`未找到词库包：${profileId}`);
  }
  return { ...found, whitelist: [...found.whitelist] };
}

export async function createProfileApi(
  name: string,
  dictRaw?: string,
  whitelist?: string[]
): Promise<RedactionProfile> {
  const cleanName = name.trim();
  if (!cleanName) throw new Error("词库包名称不能为空");
  if (isTauriRuntime()) {
    return invoke<RedactionProfile>("cmd_create_profile", {
      name: cleanName,
      dictRaw: dictRaw ?? null,
      whitelist: whitelist ?? null,
    });
  }
  const map = loadBrowserProfilesMap();
  const existingNames = new Set(Object.values(map).map((p) => p.name));
  const finalName = deduplicateBrowserProfileName(existingNames, cleanName);
  const id = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const profile: RedactionProfile = {
    version: 1,
    id,
    name: finalName,
    dictRaw: dictRaw ?? "",
    whitelist: Array.from(new Set((whitelist ?? []).map((w) => w.trim()).filter(Boolean))),
    updatedAt: new Date().toISOString(),
  };
  map[id] = profile;
  saveBrowserProfilesMap(map);
  return { ...profile, whitelist: [...profile.whitelist] };
}

export async function saveProfileApi(profile: RedactionProfile): Promise<RedactionProfile> {
  const hooks = getWumingTestHooks();
  if (hooks?.failNextProfileSave) {
    const errMsg = hooks.failNextProfileSave;
    hooks.failNextProfileSave = null;
    throw new Error(errMsg);
  }
  if (isTauriRuntime()) {
    return invoke<RedactionProfile>("cmd_save_profile", { profile });
  }
  const map = loadBrowserProfilesMap();
  const normalized: RedactionProfile = {
    version: 1,
    id: profile.id,
    name: profile.id === DEFAULT_PROFILE_ID ? DEFAULT_PROFILE_NAME : profile.name.trim(),
    dictRaw: profile.dictRaw,
    whitelist: Array.from(new Set(profile.whitelist.map((w) => w.trim()).filter(Boolean))),
    updatedAt: new Date().toISOString(),
  };
  if (map[normalized.id]?.updatedAt) {
    recordBrowserBackupSnapshot(map, "auto-save");
  }
  map[normalized.id] = normalized;
  saveBrowserProfilesMap(map);
  if (normalized.id === DEFAULT_PROFILE_ID) {
    await saveDictionaryProfileApi({
      version: 1,
      dictRaw: normalized.dictRaw,
      whitelist: normalized.whitelist,
    });
  }
  return { ...normalized, whitelist: [...normalized.whitelist] };
}

export async function replaceProfileWithBackupApi(
  profile: RedactionProfile
): Promise<RedactionProfile> {
  if (isTauriRuntime()) {
    return invoke<RedactionProfile>("cmd_replace_profile_with_backup", { profile });
  }
  const map = loadBrowserProfilesMap();
  recordBrowserBackupSnapshot(map, "pre-restore");
  const normalized: RedactionProfile = {
    version: 1,
    id: profile.id,
    name: profile.id === DEFAULT_PROFILE_ID ? DEFAULT_PROFILE_NAME : profile.name.trim(),
    dictRaw: profile.dictRaw,
    whitelist: Array.from(new Set(profile.whitelist.map((w) => w.trim()).filter(Boolean))),
    updatedAt: new Date().toISOString(),
  };
  map[normalized.id] = normalized;
  saveBrowserProfilesMap(map);
  if (normalized.id === DEFAULT_PROFILE_ID) {
    await saveDictionaryProfileApi({
      version: 1,
      dictRaw: normalized.dictRaw,
      whitelist: normalized.whitelist,
    });
  }
  return { ...normalized, whitelist: [...normalized.whitelist] };
}

export async function renameProfileApi(
  profileId: string,
  newName: string
): Promise<RedactionProfile> {
  const cleanName = newName.trim();
  if (!cleanName) throw new Error("词库包名称不能为空");
  if (isTauriRuntime()) {
    return invoke<RedactionProfile>("cmd_rename_profile", { profileId, newName: cleanName });
  }
  if (profileId === DEFAULT_PROFILE_ID) {
    throw new Error("默认「通用」词库包不支持重命名");
  }
  const map = loadBrowserProfilesMap();
  const target = map[profileId];
  if (!target) throw new Error(`未找到词库包：${profileId}`);
  const duplicate = Object.values(map).some(
    (p) => p.id !== profileId && p.name === cleanName
  );
  if (duplicate) {
    throw new Error(`已存在名为「${cleanName}」的词库包，请换一个名称`);
  }
  const updated: RedactionProfile = {
    ...target,
    name: cleanName,
    updatedAt: new Date().toISOString(),
  };
  map[profileId] = updated;
  saveBrowserProfilesMap(map);
  return { ...updated, whitelist: [...updated.whitelist] };
}

export async function deleteProfileApi(profileId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("cmd_delete_profile", { profileId });
  }
  if (profileId === DEFAULT_PROFILE_ID) {
    throw new Error("默认「通用」词库包不可删除");
  }
  const map = loadBrowserProfilesMap();
  if (!map[profileId]) {
    throw new Error(`未找到词库包：${profileId}`);
  }
  delete map[profileId];
  saveBrowserProfilesMap(map);
  const settings = loadBrowserSettings();
  if (settings.activeProfileId === profileId) {
    saveBrowserSettings({ ...settings, activeProfileId: DEFAULT_PROFILE_ID });
  }
}

export async function switchProfileApi(profileId: string): Promise<RedactionProfile> {
  if (isTauriRuntime()) {
    return invoke<RedactionProfile>("cmd_switch_profile", { profileId });
  }
  const profile = await getProfileApi(profileId);
  const settings = loadBrowserSettings();
  saveBrowserSettings({ ...settings, activeProfileId: profile.id });
  return profile;
}

export async function exportProfileJsonApi(
  profileId: string,
  autoOpenFolder = true,
  profileName?: string
): Promise<string | null> {
  if (isTauriRuntime()) {
    const filename = buildProfileExportFilename(profileName);
    const baseDir = await resolveSharedTransferDir();
    const sep = baseDir.includes("\\") ? "\\" : "/";
    const defaultPath = baseDir ? `${baseDir.replace(/[\\/]+$/, "")}${sep}${filename}` : filename;
    const chosen = await save({
      title: "导出词库包 (.json)",
      defaultPath,
      filters: [{ name: "词库包 JSON", extensions: ["json"] }],
    });
    if (!chosen) return null;
    rememberSharedDir(chosen);
    return invoke<string>("cmd_export_profile_json", {
      profileId,
      targetPath: chosen,
      autoOpenFolder,
    });
  }
  const profile = await getProfileApi(profileId);
  const payload = JSON.stringify(profile, null, 2);
  const filename = buildProfileExportFilename(profile.name);
  const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return filename;
}

export async function importProfileJsonApi(): Promise<RedactionProfile | null> {
  if (isTauriRuntime()) {
    const defaultPath = (await resolveSharedTransferDir()) || undefined;
    const selected = await open({
      multiple: false,
      title: "选择脱敏词库包 (.json)",
      defaultPath,
      filters: [{ name: "词库包 JSON", extensions: ["json"] }],
    });
    if (!selected || Array.isArray(selected)) return null;
    rememberSharedDir(selected);
    return invoke<RedactionProfile>("cmd_import_profile_json", { path: selected });
  }

  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      try {
        const buffer = await file.arrayBuffer();
        const raw = decodeUtf8Strict(buffer);
        const parsed = JSON.parse(raw) as {
          version?: unknown;
          name?: unknown;
          dictRaw?: unknown;
          mustRedact?: unknown;
          whitelist?: unknown;
        };
        if (
          !parsed ||
          typeof parsed !== "object" ||
          typeof parsed.name !== "string" ||
          !parsed.name.trim()
        ) {
          throw new Error("词库包缺少有效的 name 字段");
        }
        const hasDict =
          typeof parsed.dictRaw === "string" || typeof parsed.mustRedact === "string";
        const hasWl = Array.isArray(parsed.whitelist);
        if (!hasDict && !hasWl) {
          throw new Error("词库包缺少 dictRaw 或 whitelist 字段");
        }
        const dictRaw =
          typeof parsed.dictRaw === "string"
            ? parsed.dictRaw
            : typeof parsed.mustRedact === "string"
            ? parsed.mustRedact
            : "";
        const whitelist = Array.isArray(parsed.whitelist)
          ? parsed.whitelist.filter((w): w is string => typeof w === "string")
          : [];
        const created = await createProfileApi(parsed.name, dictRaw, whitelist);
        resolve(created);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    };
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}

export async function bootstrapProfilesApi(): Promise<ProfilesBootstrapResult> {
  const hooks = getWumingTestHooks();
  if (hooks?.bootstrapDelayMs && hooks.bootstrapDelayMs > 0) {
    await new Promise((r) => window.setTimeout(r, hooks.bootstrapDelayMs));
  }
  if (isTauriRuntime()) {
    return invoke<ProfilesBootstrapResult>("cmd_bootstrap_profiles");
  }
  const map = loadBrowserProfilesMap();
  const def = map[DEFAULT_PROFILE_ID];
  const others = Object.values(map)
    .filter((p) => p.id !== DEFAULT_PROFILE_ID)
    .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN") || a.id.localeCompare(b.id));
  const hasStored = Boolean(def.updatedAt);
  return {
    profiles: [summarizeBrowserProfile(def), ...others.map(summarizeBrowserProfile)],
    defaultProfile: { ...def, whitelist: [...def.whitelist] },
    defaultExistsOnDisk: hasStored,
    recoveredFrom: null,
    recoveryNotice: null,
    storageError: null,
    dataDir: "~/.wredaction",
    mirrorDir: null,
  };
}

export async function listDictBackupsApi(): Promise<DictBackupSummary[]> {
  if (isTauriRuntime()) {
    return invoke<DictBackupSummary[]>("cmd_list_dict_backups");
  }
  return loadBrowserDictBackups().map(summarizeBrowserBackup);
}

export async function restoreDictBackupApi(backupId: string): Promise<ProfilesBootstrapResult> {
  if (isTauriRuntime()) {
    return invoke<ProfilesBootstrapResult>("cmd_restore_dict_backup", { backupId });
  }
  const snaps = loadBrowserDictBackups();
  const target = snaps.find((s) => s.id === backupId || s.fileName === backupId);
  if (!target) {
    throw new Error(`未找到指定的词库备份：${backupId}`);
  }
  const currentMap = loadBrowserProfilesMap();
  recordBrowserBackupSnapshot(currentMap, "pre-restore");
  const nextMap: Record<string, RedactionProfile> = {};
  for (const prof of target.profiles) {
    nextMap[prof.id] = {
      ...prof,
      whitelist: [...prof.whitelist],
      updatedAt: prof.updatedAt || new Date().toISOString(),
    };
  }
  if (!nextMap[DEFAULT_PROFILE_ID]) {
    nextMap[DEFAULT_PROFILE_ID] = {
      version: 1,
      id: DEFAULT_PROFILE_ID,
      name: DEFAULT_PROFILE_NAME,
      dictRaw: "",
      whitelist: [],
      updatedAt: new Date().toISOString(),
    };
  }
  saveBrowserProfilesMap(nextMap);
  return bootstrapProfilesApi();
}

export async function openDictDirApi(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("cmd_open_dict_dir");
  }
  return "~/.wredaction/profiles";
}

export async function probeLegacyConvertersApi(): Promise<LegacyConverterCapability | null> {
  if (isTauriRuntime()) {
    try {
      const res = await invoke<LegacyConverterCapability>("cmd_probe_legacy_converters");
      if (res && typeof res.available === "boolean") {
        return res;
      }
      return null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function batchConvertLegacyApi(
  paths: string[],
  saveCopiesToSourceSubfolder: boolean
): Promise<BatchLegacyConvertResult> {
  if (isTauriRuntime()) {
    return invoke<BatchLegacyConvertResult>("cmd_batch_convert_legacy", {
      paths,
      saveCopiesToSourceSubfolder,
    });
  }
  return {
    loadedFiles: [],
    failedFiles: paths.map((p) => ({
      sourcePath: p,
      fileName: p.split(/[\\/]/).pop() || p,
      reason: "浏览器预览模式不支持本地文件格式转换。",
    })),
    savedCopyPaths: [],
    cancelled: false,
  };
}

export async function cancelLegacyConvertApi(): Promise<void> {
  if (isTauriRuntime()) {
    try {
      await invoke("cmd_cancel_legacy_convert");
    } catch {
      // Ignore in mocked/browser environments
    }
  }
}

export async function listenLegacyConvertProgress(
  handler: (progress: LegacyConvertProgress) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => undefined;
  }
  try {
    const unlisten = await listen<LegacyConvertProgress>("legacy-convert-progress", (ev) => {
      if (ev.payload) handler(ev.payload);
    });
    return unlisten;
  } catch {
    return () => undefined;
  }
}
