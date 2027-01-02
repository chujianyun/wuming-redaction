import { REDACTION_MODES } from "../utils/redactionModes";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type { RuleConfig, RuleKey } from "../types";
import { findAddressRanges } from "../utils/addressRules";
import { findContactExtraRanges } from "../utils/contactRules";
import { findDateRanges, splitSandwichDateRange, type DateRuleOptions } from "../utils/dateRules";
import { findRegionRanges, mergeAdjacentRegionSpans, type MergeableSpan } from "../utils/regionRules";
import { resolvePublicOrgSpans } from "../utils/publicOrgRules";
import { resolveGeneralOrgSpans } from "../utils/generalOrgRules";
import { RULE_BAR, type RuleGroup } from "../utils/ruleSwitches";
import { extractKeptEntitySuffix } from "../utils/entitySuffix";
import {
  SyntheticGenerator,
  formatDocNoPlaceholderKeepYear,
  formatPartialDatePlaceholder,
  maskEntity,
} from "../utils/synthetic";
import { findUrlAndDomainRanges } from "../utils/urlRules";

interface RuleSwitchesProps {
  rules: RuleConfig;
  onSetRules: (keys: RuleKey[], enabled: boolean) => void;
}

export const RuleSwitches: React.FC<RuleSwitchesProps> = ({ rules, onSetRules }) => (
  <div className="rule-switches">
    {RULE_BAR.map((entry) =>
      "items" in entry ? (
        <RuleGroupSwitch key={entry.id} group={entry} rules={rules} onSetRules={onSetRules} />
      ) : (
        <label key={entry.key} className="rule-chip" title={entry.hint} data-testid={`rule-${entry.key}`}>
          <input
            type="checkbox"
            aria-label={entry.label}
            checked={rules[entry.key]}
            onChange={(e) => onSetRules([entry.key], e.target.checked)}
          />
          <span>{entry.label}</span>
        </label>
      )
    )}
  </div>
);

const RuleGroupSwitch: React.FC<RuleSwitchesProps & { group: RuleGroup }> = ({
  group,
  rules,
  onSetRules,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const keys = group.items.map((i) => i.key);
  const on = keys.filter((k) => rules[k]).length;
  const all = on === keys.length;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: Event) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onWindowBlur = () => setOpen(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div className="rule-group" ref={rootRef} data-testid={`rule-group-${group.id}`}>
      <label className="rule-chip" title={group.items.map((i) => i.label).join("、")}>
        <input
          type="checkbox"
          aria-label={group.label}
          checked={all}
          ref={(el) => {
            if (el) el.indeterminate = on > 0 && !all;
          }}
          onChange={() => onSetRules(keys, !all)}
        />
        <span>{group.label}</span>
      </label>
      <button
        ref={triggerRef}
        type="button"
        className="rule-group-trigger"
        aria-expanded={open}
        aria-label={`${group.label}，已开启 ${on} 项，共 ${keys.length} 项，展开单独选择`}
        onClick={() => setOpen((v) => !v)}
      >
        {on}/{keys.length} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="rule-menu" role="group" aria-label={group.label}>
          {group.items.map((item) => {
            const dynamicHint =
              item.key === "dateYear"
                ? rules.dateYear
                  ? "脱日期和文号中的年份"
                  : "保留年份（含文号）"
                : item.key === "dateMonth"
                ? rules.dateMonth
                  ? "脱日期中的月份"
                  : "保留月份"
                : item.key === "dateDay"
                ? rules.dateDay
                  ? "脱日期中的日（号）"
                  : "保留具体日"
                : item.hint;
            return (
              <label key={item.key} className="rule-menu-item" data-testid={`rule-${item.key}`}>
                <input
                  type="checkbox"
                  aria-label={item.label}
                  checked={rules[item.key]}
                  onChange={(e) => onSetRules([item.key], e.target.checked)}
                />
                <span>{item.label}</span>
                <span className="rule-menu-hint">{dynamicHint}</span>
              </label>
            );
          })}
          {group.id === "org" && <OrgMenuPreview rules={rules} />}
          {group.id === "contact" && <ContactMenuPreview rules={rules} />}
          {group.id === "date" && <DateMenuPreview rules={rules} />}
          {group.id === "region" && <RegionMenuPreview rules={rules} />}
          {group.id === "tech" && <TechMenuPreview rules={rules} />}
        </div>
      )}
    </div>
  );
};

const ORG_PREVIEW_SAMPLE = "中共明湖市委宣传部 ｜ 青松博爱医院 ｜ 启明股份有限公司晨露分公司";

const OrgMenuPreview: React.FC<{ rules: RuleConfig }> = ({ rules }) => {
  const parts = useMemo(() => {
    const baseRegions: MergeableSpan[] =
      rules.regionAdmin || rules.regionTown
        ? mergeAdjacentRegionSpans(
            ORG_PREVIEW_SAMPLE,
            findRegionRanges(
              ORG_PREVIEW_SAMPLE,
              {
                admin: rules.regionAdmin,
                town: rules.regionTown,
                mergeAdjacent: false,
              },
              EMPTY_WHITELIST
            ).map((r) => ({ ...r, source: "regex" as const }))
          )
        : [];
    const publicResolved = rules.regionMergeOrgSuffix
      ? resolvePublicOrgSpans(
          ORG_PREVIEW_SAMPLE,
          baseRegions,
          EMPTY_WHITELIST,
          !rules.regionAdmin || !rules.regionTown,
          rules.regionMergeAdjacent
        )
      : baseRegions;
    const spans = rules.orgGeneral
      ? resolveGeneralOrgSpans(ORG_PREVIEW_SAMPLE, publicResolved, EMPTY_WHITELIST)
      : publicResolved;

    const counters = new Map<string, number>();
    const origToTok = new Map<string, string>();
    const out: Array<{ key: string; text: string; isToken: boolean }> = [];
    let cursor = 0;
    for (const s of spans) {
      if (s.start > cursor) {
        out.push({
          key: `p-${cursor}`,
          text: ORG_PREVIEW_SAMPLE.slice(cursor, s.start),
          isToken: false,
        });
      }
      let token = origToTok.get(s.text);
      if (!token) {
        const code = s.category === "org" ? "企" : "区";
        const next = (counters.get(code) ?? 0) + 1;
        counters.set(code, next);
        token =
          rules.placeholderStyle === "lenticular"
            ? `【${code}${String(next).padStart(2, "0")}】`
            : `〔${code}${String(next).padStart(2, "0")}〕`;
        origToTok.set(s.text, token);
      }
      out.push({ key: `t-${s.start}`, text: token, isToken: true });
      cursor = s.end;
    }
    if (cursor < ORG_PREVIEW_SAMPLE.length) {
      out.push({
        key: `p-${cursor}`,
        text: ORG_PREVIEW_SAMPLE.slice(cursor),
        isToken: false,
      });
    }
    return out;
  }, [
    rules.regionMergeOrgSuffix,
    rules.orgGeneral,
    rules.regionAdmin,
    rules.regionTown,
    rules.regionMergeAdjacent,
    rules.placeholderStyle,
  ]);

  const hintText = !rules.regionMergeOrgSuffix
    ? "已关闭公共机构整词识别：保留机关后缀明文，便于外部 AI 识别机构角色"
    : !rules.orgGeneral
    ? "已关闭企业与常见机构自动脱敏：公司/医院/报社等将标黄待确认"
    : "关闭「地域」也不影响公共机构整词识别，且不会误脱散落裸地名";

  return (
    <>
      <div className="rule-menu-divider" />
      <div className="rule-menu-preview" data-testid="org-menu-preview">
        <div className="rule-menu-preview-label">当前效果（党政机构 / 企业与常见机构）</div>
        <div className="rule-menu-preview-text">
          {parts.map((p) =>
            p.isToken ? (
              <span key={p.key} className="rule-menu-mini-tok">
                {p.text}
              </span>
            ) : (
              <React.Fragment key={p.key}>{p.text}</React.Fragment>
            )
          )}
        </div>
        <div className="rule-menu-org-hint" data-testid="org-menu-merge-hint">
          {hintText}
        </div>
      </div>
    </>
  );
};

const CONTACT_PREVIEW_SAMPLE =
  "京A12345 ｜ 沪AD12345 ｜ 微信昵称：山川湖海 ｜ 抖音号：dy_88201";

const ContactMenuPreview: React.FC<{ rules: RuleConfig }> = ({ rules }) => {
  const parts = useMemo(() => {
    const hits = findContactExtraRanges(
      CONTACT_PREVIEW_SAMPLE,
      {
        licensePlate: rules.licensePlate,
        socialAccount: rules.socialAccount,
      },
      EMPTY_WHITELIST,
      rules.email
    )
      .map((r) => ({
        start: r.start,
        end: r.end,
        code: r.category === "license_plate" ? "车" : "账",
      }))
      .sort((a, b) => a.start - b.start);

    const counters = new Map<string, number>();
    const out: Array<{ key: string; text: string; isToken: boolean }> = [];
    let cursor = 0;
    for (const r of hits) {
      if (r.start > cursor) {
        out.push({
          key: `p-${cursor}`,
          text: CONTACT_PREVIEW_SAMPLE.slice(cursor, r.start),
          isToken: false,
        });
      }
      const next = (counters.get(r.code) ?? 0) + 1;
      counters.set(r.code, next);
      const token =
        rules.placeholderStyle === "lenticular"
          ? `【${r.code}${String(next).padStart(2, "0")}】`
          : `〔${r.code}${String(next).padStart(2, "0")}〕`;
      out.push({ key: `t-${r.start}`, text: token, isToken: true });
      cursor = r.end;
    }
    if (cursor < CONTACT_PREVIEW_SAMPLE.length) {
      out.push({
        key: `p-${cursor}`,
        text: CONTACT_PREVIEW_SAMPLE.slice(cursor),
        isToken: false,
      });
    }
    return out;
  }, [rules.licensePlate, rules.socialAccount, rules.email, rules.placeholderStyle]);

  return (
    <>
      <div className="rule-menu-divider" />
      <div className="rule-menu-preview" data-testid="contact-menu-preview">
        <div className="rule-menu-preview-label">当前效果（车牌 / 账号昵称）</div>
        <div className="rule-menu-preview-text">
          {parts.map((p) =>
            p.isToken ? (
              <span key={p.key} className="rule-menu-mini-tok">
                {p.text}
              </span>
            ) : (
              <React.Fragment key={p.key}>{p.text}</React.Fragment>
            )
          )}
        </div>
      </div>
    </>
  );
};

const DATE_PREVIEW_SAMPLE = "2025年 ｜ 2021年9月 ｜ 2018年12月27日 ｜ 3月15日";
const DOC_NO_PREVIEW_SAMPLE = "明政发〔2024〕12号";
const EMPTY_WHITELIST = new Set<string>();

const DateMenuPreview: React.FC<{ rules: RuleConfig }> = ({ rules }) => {
  const { parts, docNoToken } = useMemo(() => {
    const dateOpts: DateRuleOptions = {
      year: rules.dateYear,
      month: rules.dateMonth,
      day: rules.dateDay,
    };
    const allComp = dateOpts.year && dateOpts.month && dateOpts.day;
    const lb = rules.placeholderStyle === "lenticular" ? "【" : "〔";
    const rb = rules.placeholderStyle === "lenticular" ? "】" : "〕";
    const rawRanges = findDateRanges(DATE_PREVIEW_SAMPLE, EMPTY_WHITELIST, dateOpts).sort(
      (a, b) => a.start - b.start
    );
    const ranges =
      rules.redactionMode === "placeholder" && rules.dateYear && !rules.dateMonth && rules.dateDay
        ? rawRanges.flatMap((r) => splitSandwichDateRange(r) ?? [r])
        : rawRanges;

    const counters = new Map<string, number>();
    const nextCore = (code: string) => {
      const next = (counters.get(code) ?? 0) + 1;
      counters.set(code, next);
      return `${lb}${code}${String(next).padStart(2, "0")}${rb}`;
    };
    const synthetic =
      rules.redactionMode === "synthetic"
        ? new SyntheticGenerator(20261228, `${DATE_PREVIEW_SAMPLE}\n${DOC_NO_PREVIEW_SAMPLE}`, dateOpts)
        : null;

    const out: Array<{ key: string; text: string; isToken: boolean }> = [];
    let cursor = 0;
    for (const r of ranges) {
      if (r.start > cursor) {
        out.push({ key: `p-${cursor}`, text: DATE_PREVIEW_SAMPLE.slice(cursor, r.start), isToken: false });
      }
      let token = "";
      if (rules.redactionMode === "mask") {
        token = maskEntity(r.text, "date", dateOpts);
      } else if (synthetic) {
        token = synthetic.generate(r.text, "date", undefined, 0, rules.keepEntitySuffix);
      } else if (!allComp) {
        token =
          formatPartialDatePlaceholder(r.text, dateOpts, rules.keepEntitySuffix, nextCore) ??
          (() => {
            const core = nextCore(r.customCode ?? "日");
            const suf = rules.keepEntitySuffix ? extractKeptEntitySuffix(r.text, "date") : null;
            return suf ? `${core}${suf}` : core;
          })();
      } else {
        const core = nextCore(r.customCode ?? "日");
        const suf = rules.keepEntitySuffix ? extractKeptEntitySuffix(r.text, "date") : null;
        token = suf ? `${core}${suf}` : core;
      }
      out.push({ key: `t-${r.start}`, text: token, isToken: true });
      cursor = r.end;
    }
    if (cursor < DATE_PREVIEW_SAMPLE.length) {
      out.push({ key: `p-${cursor}`, text: DATE_PREVIEW_SAMPLE.slice(cursor), isToken: false });
    }

    let docTok: string | null = null;
    if (rules.docNo) {
      if (rules.redactionMode === "mask") {
        docTok = maskEntity(DOC_NO_PREVIEW_SAMPLE, "doc_no", dateOpts);
      } else if (synthetic) {
        docTok = synthetic.generate(DOC_NO_PREVIEW_SAMPLE, "doc_no", undefined, 0, rules.keepEntitySuffix);
      } else {
        const core = `${lb}文01${rb}`;
        if (!rules.dateYear) {
          docTok =
            formatDocNoPlaceholderKeepYear(DOC_NO_PREVIEW_SAMPLE, core, rules.keepEntitySuffix) ??
            (rules.keepEntitySuffix ? `${core}号` : core);
        } else {
          docTok = rules.keepEntitySuffix ? `${core}号` : core;
        }
      }
    }
    return { parts: out, docNoToken: docTok };
  }, [
    rules.dateYear,
    rules.dateMonth,
    rules.dateDay,
    rules.docNo,
    rules.redactionMode,
    rules.keepEntitySuffix,
    rules.placeholderStyle,
  ]);

  const modeLabel = REDACTION_MODES.find(({ id }) => id === rules.redactionMode)?.label;

  return (
    <>
      <div className="rule-menu-divider" />
      <div className="rule-menu-preview" data-testid="date-menu-preview">
        <div className="rule-menu-preview-label">当前效果（{modeLabel}）</div>
        <div className="rule-menu-preview-text">
          {parts.map((p) =>
            p.isToken ? (
              <span key={p.key} className="rule-menu-mini-tok">
                {p.text}
              </span>
            ) : (
              <React.Fragment key={p.key}>{p.text}</React.Fragment>
            )
          )}
        </div>
        {docNoToken && (
          <div className="rule-menu-org-hint" data-testid="date-menu-docno-hint">
            文号同步：{DOC_NO_PREVIEW_SAMPLE} →{" "}
            <span className="rule-menu-mini-tok">{docNoToken}</span>
          </div>
        )}
      </div>
    </>
  );
};

const REGION_PREVIEW_SAMPLE = "明湖市 ｜ 青松县 ｜ 晨曦镇 ｜ 翠竹街道 ｜ 星海小区";

const RegionMenuPreview: React.FC<{ rules: RuleConfig }> = ({ rules }) => {
  const parts = useMemo(() => {
    const hits: Array<{ start: number; end: number; code: string }> = [];
    for (const r of findRegionRanges(
      REGION_PREVIEW_SAMPLE,
      {
        admin: rules.regionAdmin,
        town: rules.regionTown,
        mergeAdjacent: rules.regionMergeAdjacent,
      },
      EMPTY_WHITELIST
    )) {
      hits.push({ start: r.start, end: r.end, code: "区" });
    }
    if (rules.regionAddress) {
      for (const a of findAddressRanges(REGION_PREVIEW_SAMPLE, EMPTY_WHITELIST)) {
        hits.push({ start: a.start, end: a.end, code: "址" });
      }
    }
    hits.sort((a, b) => a.start - b.start);
    const out: Array<{ key: string; text: string; isToken: boolean }> = [];
    const counters = new Map<string, number>();
    let cursor = 0;
    for (const r of hits) {
      if (r.start < cursor) continue;
      if (r.start > cursor) {
        out.push({
          key: `p-${cursor}`,
          text: REGION_PREVIEW_SAMPLE.slice(cursor, r.start),
          isToken: false,
        });
      }
      const next = (counters.get(r.code) ?? 0) + 1;
      counters.set(r.code, next);
      const token =
        rules.placeholderStyle === "lenticular"
          ? `【${r.code}${String(next).padStart(2, "0")}】`
          : `〔${r.code}${String(next).padStart(2, "0")}〕`;
      out.push({ key: `t-${r.start}`, text: token, isToken: true });
      cursor = r.end;
    }
    if (cursor < REGION_PREVIEW_SAMPLE.length) {
      out.push({
        key: `p-${cursor}`,
        text: REGION_PREVIEW_SAMPLE.slice(cursor),
        isToken: false,
      });
    }
    return out;
  }, [
    rules.regionAdmin,
    rules.regionTown,
    rules.regionAddress,
    rules.regionMergeAdjacent,
    rules.placeholderStyle,
  ]);

  return (
    <>
      <div className="rule-menu-divider" />
      <div className="rule-menu-preview" data-testid="region-menu-preview">
        <div className="rule-menu-preview-label">当前效果（行政区划 / 乡镇街道 / 小区地址）</div>
        <div className="rule-menu-preview-text">
          {parts.map((p) =>
            p.isToken ? (
              <span key={p.key} className="rule-menu-mini-tok">
                {p.text}
              </span>
            ) : (
              <React.Fragment key={p.key}>{p.text}</React.Fragment>
            )
          )}
        </div>
        <div className="rule-menu-org-hint" data-testid="region-menu-org-merge-hint">
          仅控制正文散落裸地名脱敏；党委/政府等公共机构整词识别请在顶部「单位」下拉调整
        </div>
      </div>
    </>
  );
};

const TECH_PREVIEW_SAMPLE = "https://oa.example.cn/a ｜ oa.example.cn ｜ 192.168.1.5 ｜ sk-abc1234567890";

const TechMenuPreview: React.FC<{ rules: RuleConfig }> = ({ rules }) => {
  const parts = useMemo(() => {
    const hits: Array<{ start: number; end: number; code: string }> = [];
    for (const r of findUrlAndDomainRanges(TECH_PREVIEW_SAMPLE, EMPTY_WHITELIST, {
      url: rules.url,
      domain: rules.domain,
    })) {
      hits.push({ start: r.start, end: r.end, code: r.category === "url" ? "链" : "域" });
    }
    if (rules.ip) {
      const m = /(?:^|[^0-9.])((?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3})(?=[^0-9.]|$)/.exec(
        TECH_PREVIEW_SAMPLE
      );
      if (m && m[1]) {
        const start = m.index + m[0].indexOf(m[1]);
        hits.push({ start, end: start + m[1].length, code: "网" });
      }
    }
    if (rules.secret) {
      const m = /(?:^|[^0-9A-Za-z_-])(sk-[a-zA-Z0-9_-]{12,})(?=[^0-9A-Za-z_-]|$)/.exec(TECH_PREVIEW_SAMPLE);
      if (m && m[1]) {
        const start = m.index + m[0].indexOf(m[1]);
        hits.push({ start, end: start + m[1].length, code: "密" });
      }
    }
    hits.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
    const accepted: typeof hits = [];
    for (const h of hits) {
      if (!accepted.some((s) => !(h.end <= s.start || h.start >= s.end))) {
        accepted.push(h);
      }
    }
    accepted.sort((a, b) => a.start - b.start);

    const counters = new Map<string, number>();
    const out: Array<{ key: string; text: string; isToken: boolean }> = [];
    let cursor = 0;
    for (const r of accepted) {
      if (r.start > cursor) {
        out.push({ key: `p-${cursor}`, text: TECH_PREVIEW_SAMPLE.slice(cursor, r.start), isToken: false });
      }
      const next = (counters.get(r.code) ?? 0) + 1;
      counters.set(r.code, next);
      const token =
        rules.placeholderStyle === "lenticular"
          ? `【${r.code}${String(next).padStart(2, "0")}】`
          : `〔${r.code}${String(next).padStart(2, "0")}〕`;
      out.push({ key: `t-${r.start}`, text: token, isToken: true });
      cursor = r.end;
    }
    if (cursor < TECH_PREVIEW_SAMPLE.length) {
      out.push({ key: `p-${cursor}`, text: TECH_PREVIEW_SAMPLE.slice(cursor), isToken: false });
    }
    return out;
  }, [rules.url, rules.domain, rules.ip, rules.secret, rules.placeholderStyle]);

  return (
    <>
      <div className="rule-menu-divider" />
      <div className="rule-menu-preview" data-testid="tech-menu-preview">
        <div className="rule-menu-preview-label">当前效果</div>
        <div className="rule-menu-preview-text">
          {parts.map((p) =>
            p.isToken ? (
              <span key={p.key} className="rule-menu-mini-tok">
                {p.text}
              </span>
            ) : (
              <React.Fragment key={p.key}>{p.text}</React.Fragment>
            )
          )}
        </div>
      </div>
    </>
  );
};
