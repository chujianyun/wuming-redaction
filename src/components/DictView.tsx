import React, { useState } from "react";
import { bracketsForStyle, parseDictDsl, serializeDictDsl } from "../api";
import {
  CODE_TO_CATEGORY,
  CustomTag,
  PlaceholderStyle,
  RedactionProfileSummary,
  effectiveDictGroupCode,
} from "../types";
import { ProfileSwitcher } from "./ProfileSwitcher";

interface DictViewProps {
  dictRaw: string;
  autoDictTerms: Set<string>;
  whitelist: string[];
  placeholderStyle: PlaceholderStyle;
  customTags: CustomTag[];
  profiles: RedactionProfileSummary[];
  activeProfileId: string;
  onSelectProfile: (profileId: string) => void;
  onOpenCreateProfile: () => void;
  onOpenManageProfile: () => void;
  onChangeDictRaw: (nextRaw: string, debounced?: boolean) => void;
  onClearAutoDictTerms: () => void;
  onExportToml: () => void;
  onImportToml: () => void;
  onResetDefault: () => void;
  onAddWhitelist: (term: string) => void;
  onRemoveWhitelist: (term: string) => void;
}

const BUILTIN_CAT_OPTIONS: Array<{ code: string; label: string }> = [
  { code: "企", label: "单位" },
  { code: "人", label: "人员" },
  { code: "项", label: "项目" },
  { code: "址", label: "地址" },
  { code: "域", label: "域名" },
  { code: "敏", label: "敏感词" },
  { code: "词", label: "专词/其他" },
];

export const DictView: React.FC<DictViewProps> = ({
  dictRaw,
  autoDictTerms,
  whitelist,
  placeholderStyle,
  customTags,
  profiles,
  activeProfileId,
  onSelectProfile,
  onOpenCreateProfile,
  onOpenManageProfile,
  onChangeDictRaw,
  onClearAutoDictTerms,
  onExportToml,
  onImportToml,
  onResetDefault,
  onAddWhitelist,
  onRemoveWhitelist,
}) => {
  const [mode, setMode] = useState<"visual" | "text">("visual");
  const [filterCode, setFilterCode] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [newCode, setNewCode] = useState<string>("企");
  const [newPrimary, setNewPrimary] = useState("");
  const [newAliases, setNewAliases] = useState("");
  const [showBatchPaste, setShowBatchPaste] = useState(false);
  const [batchPasteText, setBatchPasteText] = useState("");
  const [batchPasteCode, setBatchPasteCode] = useState<string>("企");
  const [addingAliasIdx, setAddingAliasIdx] = useState<number | null>(null);
  const [inlineAliasVal, setInlineAliasVal] = useState("");
  const [wlInput, setWlInput] = useState("");
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

  const catOptions = [
    ...BUILTIN_CAT_OPTIONS,
    ...customTags.map((t) => ({ code: t.code, label: t.label })),
  ];

  const buildGroupForCode = (primary: string, aliases: string[], code: string) => {
    const builtin = CODE_TO_CATEGORY[code];
    return {
      primary,
      aliases,
      category: builtin ?? ("term" as const),
      ...(builtin ? {} : { customCode: code }),
      autoAdded: false,
    };
  };

  const groups = parseDictDsl(dictRaw, autoDictTerms);
  const [lb, rb] = bracketsForStyle(placeholderStyle);

  const filtered = groups
    .map((g, idx) => ({ ...g, idx, code: effectiveDictGroupCode(g) }))
    .filter((g) => (filterCode === "all" ? true : g.code === filterCode))
    .filter((g) => {
      if (!search.trim()) return true;
      const q = search.trim().toLowerCase();
      return (
        g.primary.toLowerCase().includes(q) ||
        g.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });

  const handleQuickAdd = () => {
    const primary = newPrimary.trim();
    if (!primary) return;
    const aliases = newAliases
      .split(/[,，|、]/)
      .map((s) => s.trim())
      .filter((s) => s && s !== primary);
    const nextGroups = [buildGroupForCode(primary, aliases, newCode), ...groups];
    onChangeDictRaw(serializeDictDsl(nextGroups));
    setNewPrimary("");
    setNewAliases("");
  };

  const handleBatchPaste = () => {
    const lines = batchPasteText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    const additions = lines
      .map((line) => {
        const cols = line
          .split(/[\t,，|]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        return cols.length > 0
          ? buildGroupForCode(cols[0], cols.slice(1), batchPasteCode)
          : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    onChangeDictRaw(serializeDictDsl([...additions, ...groups]));
    setBatchPasteText("");
    setShowBatchPaste(false);
  };

  const handleAddInlineAlias = (groupIdx: number) => {
    const alias = inlineAliasVal.trim();
    if (alias) {
      const next = groups.map((g, i) =>
        i === groupIdx && !g.aliases.includes(alias) && g.primary !== alias
          ? { ...g, aliases: [...g.aliases, alias] }
          : g
      );
      onChangeDictRaw(serializeDictDsl(next));
    }
    setAddingAliasIdx(null);
    setInlineAliasVal("");
  };

  const handleRemoveAlias = (groupIdx: number, alias: string) => {
    const next = groups.map((g, i) =>
      i === groupIdx ? { ...g, aliases: g.aliases.filter((a) => a !== alias) } : g
    );
    onChangeDictRaw(serializeDictDsl(next));
  };

  const handleDeleteGroup = (groupIdx: number) => {
    onChangeDictRaw(serializeDictDsl(groups.filter((_, i) => i !== groupIdx)));
  };

  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) ??
    profiles[0] ?? {
      id: "default",
      name: "通用",
      isDefault: true,
      dictCount: groups.length,
      whitelistCount: whitelist.length,
      updatedAt: "",
    };

  return (
    <div className="main-area">
      <div className="dict-profile-bar">
        <div className="dict-profile-bar-left">
          <ProfileSwitcher
            profiles={profiles}
            activeProfileId={activeProfileId}
            onSelectProfile={onSelectProfile}
            onOpenCreate={onOpenCreateProfile}
            onOpenManage={onOpenManageProfile}
            testIdPrefix="dict-profile"
          />
          <span className="dict-profile-hint" data-testid="dict-profile-hint">
            {activeProfile.isDefault
              ? "当前为「通用」基础词库（所有项目场景默认叠加生效）"
              : `正在编辑「${activeProfile.name}」专属词库（脱敏时自动叠加「通用」基础词库）`}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={onOpenManageProfile}
        >
          管理词库包
        </button>
      </div>
      <div className="dict-grid">
        <section className="pane">
          <div className="pane-header">
            <div className="pane-title-group">
              <span
                className="pane-title"
                title="最高优先级，修改后对全队列实时生效"
              >
                本单位必脱词库
              </span>
              <span
                className="dict-autosave-badge"
                data-testid="dict-autosave-badge"
                title="词库与白名单修改已实时保存在本机，无需手动导出"
              >
                ✓ 已自动保存
              </span>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {mode === "visual" && (
                <button
                  className="btn btn-sm"
                  onClick={() => setShowBatchPaste((v) => !v)}
                >
                  批量粘贴导入
                </button>
              )}
              <button
                className="btn btn-sm"
                onClick={() => setMode((m) => (m === "visual" ? "text" : "visual"))}
              >
                {mode === "visual" ? "文本模式" : "返回列表模式"}
              </button>
              <button className="btn btn-sm" onClick={onImportToml}>
                导入共用词库
              </button>
              <button
                className="btn btn-sm"
                onClick={onExportToml}
                data-testid="dict-export-toml-btn"
                title="仅用于备份或分享给同事；日常修改已自动保存至本机"
              >
                导出共用词库
              </button>
              <button
                className="btn btn-sm btn-danger-ghost"
                onClick={() => setResetConfirmOpen(true)}
              >
                恢复默认示例
              </button>
            </div>
          </div>

          {mode === "visual" ? (
            <>
              <div className="dict-add-row">
                <select
                  className="select"
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value)}
                >
                  {catOptions.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}（{c.code}）
                    </option>
                  ))}
                </select>
                <input
                  className="input"
                  style={{ flex: 1.4 }}
                  placeholder="输入全称或姓名（如：华东能源集团有限公司）"
                  value={newPrimary}
                  onChange={(e) => setNewPrimary(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleQuickAdd()}
                />
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="简称/别称（选填，逗号隔开）"
                  value={newAliases}
                  onChange={(e) => setNewAliases(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleQuickAdd()}
                />
                <button className="btn btn-primary" onClick={handleQuickAdd}>
                  添加
                </button>
              </div>

              {showBatchPaste && (
                <div className="batch-paste-box">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="pane-meta">
                      每行一条，支持直接粘贴 Excel 多列（第一列为全称，后续列为简称）
                    </span>
                    <select
                      className="select"
                      value={batchPasteCode}
                      onChange={(e) => setBatchPasteCode(e.target.value)}
                    >
                      {catOptions.map((c) => (
                        <option key={c.code} value={c.code}>
                          导入为：{c.label}（{c.code}）
                        </option>
                      ))}
                    </select>
                  </div>
                  <textarea
                    className="input"
                    rows={4}
                    placeholder={"示例：\n华南电网建设公司\t华南电网\n李四\t李总"}
                    value={batchPasteText}
                    onChange={(e) => setBatchPasteText(e.target.value)}
                  />
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                    <button className="btn btn-sm" onClick={() => setShowBatchPaste(false)}>
                      取消
                    </button>
                    <button className="btn btn-sm btn-primary" onClick={handleBatchPaste}>
                      确认导入
                    </button>
                  </div>
                </div>
              )}

              <div className="dict-toolbar">
                <div className="filter-pills">
                  <button
                    className={`filter-pill ${filterCode === "all" ? "active" : ""}`}
                    onClick={() => setFilterCode("all")}
                  >
                    全部 ({groups.length})
                  </button>
                  {catOptions.map((c) => {
                    const count = groups.filter((g) => effectiveDictGroupCode(g) === c.code).length;
                    return (
                      <button
                        key={c.code}
                        className={`filter-pill ${filterCode === c.code ? "active" : ""}`}
                        onClick={() => setFilterCode(c.code)}
                      >
                        {c.label} ({count})
                      </button>
                    );
                  })}
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  {autoDictTerms.size > 0 && (
                    <button className="btn btn-sm btn-danger-ghost" onClick={onClearAutoDictTerms}>
                      清理自动词条 ({autoDictTerms.size})
                    </button>
                  )}
                  <input
                    className="input"
                    style={{ width: 170 }}
                    placeholder="搜索词条..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
              </div>

              <div className="pane-body">
                <div className="dict-list">
                  {filtered.map((g) => (
                    <div key={g.idx} className="dict-row">
                      <div className="dict-row-left">
                        <span className={`cat-tag ${g.customCode ? "cat-custom" : `cat-${g.category}`}`}>
                          {g.code}
                        </span>
                        <strong style={{ fontSize: 14 }}>{g.primary}</strong>
                        {g.autoAdded && <span className="auto-tag">模型自动</span>}
                        {g.aliases.map((a) => (
                          <span key={a} className="alias-chip">
                            {a}
                            <button onClick={() => handleRemoveAlias(g.idx, a)}>×</button>
                          </span>
                        ))}
                        {addingAliasIdx === g.idx ? (
                          <input
                            autoFocus
                            className="input"
                            style={{ width: 110, padding: "2px 6px", fontSize: 12.5 }}
                            placeholder="输入简称回车"
                            value={inlineAliasVal}
                            onChange={(e) => setInlineAliasVal(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleAddInlineAlias(g.idx);
                              if (e.key === "Escape") {
                                setAddingAliasIdx(null);
                                setInlineAliasVal("");
                              }
                            }}
                            onBlur={() => {
                              setAddingAliasIdx(null);
                              setInlineAliasVal("");
                            }}
                          />
                        ) : (
                          <button
                            className="btn btn-sm btn-ghost"
                            onClick={() => {
                              setAddingAliasIdx(g.idx);
                              setInlineAliasVal("");
                            }}
                          >
                            + 简称
                          </button>
                        )}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span className="pane-meta" style={{ fontFamily: "var(--font-mono)" }}>
                          → {lb}
                          {g.code}
                          {rb}
                        </span>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => handleDeleteGroup(g.idx)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <div className="pane-body">
              <textarea
                className="editor-textarea"
                style={{ fontFamily: "var(--font-mono)", fontSize: 14 }}
                value={dictRaw}
                onChange={(e) => onChangeDictRaw(e.target.value, true)}
              />
            </div>
          )}
        </section>

        <section className="pane">
          <div className="pane-header">
            <span className="pane-title">永不脱敏白名单（防止误杀公共机构）</span>
            <span className="pane-meta">{whitelist.length} 条</span>
          </div>
          <div className="dict-add-row">
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder="输入机构或专有名词，回车添加..."
              value={wlInput}
              onChange={(e) => setWlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && wlInput.trim()) {
                  onAddWhitelist(wlInput.trim());
                  setWlInput("");
                }
              }}
            />
            <button
              className="btn btn-primary"
              onClick={() => {
                if (wlInput.trim()) {
                  onAddWhitelist(wlInput.trim());
                  setWlInput("");
                }
              }}
            >
              添加
            </button>
          </div>
          <div className="pane-body">
            <div className="whitelist-tags">
              {whitelist.map((term) => (
                <span key={term} className="wl-tag">
                  <span>{term}</span>
                  <button onClick={() => onRemoveWhitelist(term)}>×</button>
                </span>
              ))}
            </div>
          </div>
        </section>
      </div>

      {resetConfirmOpen && (
        <div
          className="sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="恢复默认示例确认"
          onClick={() => setResetConfirmOpen(false)}
        >
          <div className="sheet" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <span className="sheet-title">确认恢复默认示例？</span>
              <button
                className="btn btn-sm btn-ghost"
                onClick={() => setResetConfirmOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="sheet-body">
              <p className="setting-desc" style={{ margin: 0, lineHeight: 1.6 }}>
                此操作将用内置示例词库与默认白名单覆盖当前的本机词库配置，并立即保存到本机。建议先点击「导出配置」备份当前词库。
              </p>
            </div>
            <div className="sheet-footer">
              <button className="btn" onClick={() => setResetConfirmOpen(false)}>
                取消
              </button>
              <button
                className="btn btn-danger"
                onClick={() => {
                  setResetConfirmOpen(false);
                  onResetDefault();
                }}
              >
                确认恢复默认
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
