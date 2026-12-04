import React, { useState } from "react";
import {
  DiscoveredTerm,
  DocRedactionResult,
  OfflineModelInfo,
  PlaceholderStyle,
  QueueDoc,
} from "../types";

interface SettingsSheetProps {
  open: boolean;
  initialTab?: "models" | "rules" | "security";
  offlineModelEnabled: boolean;
  modelSelectMode: "single" | "multi";
  models: OfflineModelInfo[];
  placeholderStyle: PlaceholderStyle;
  autoAddModelTerms: boolean;
  appendGuardPrompt: boolean;
  burnOnClose: boolean;
  autoOpenFolder: boolean;
  onClose: () => void;
  onToggleOfflineModel: (enabled: boolean) => void;
  onChangeModelSelectMode: (mode: "single" | "multi") => void;
  onToggleModelEnabled: (id: string) => void;
  onInstallModelOffline: (id: string) => void;
  onUninstallModel: (id: string) => void;
  onChangePlaceholderStyle: (style: PlaceholderStyle) => void;
  onToggleAutoAddModelTerms: (enabled: boolean) => void;
  onToggleAppendGuard: (enabled: boolean) => void;
  onToggleBurnOnClose: (enabled: boolean) => void;
  onToggleAutoOpenFolder: (enabled: boolean) => void;
  onOpenModelsDir: () => void;
  onExportDepartmentToml: () => void;
}

export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  open,
  initialTab = "models",
  offlineModelEnabled,
  modelSelectMode,
  models,
  placeholderStyle,
  autoAddModelTerms,
  appendGuardPrompt,
  burnOnClose,
  autoOpenFolder,
  onClose,
  onToggleOfflineModel,
  onChangeModelSelectMode,
  onToggleModelEnabled,
  onInstallModelOffline,
  onUninstallModel,
  onChangePlaceholderStyle,
  onToggleAutoAddModelTerms,
  onToggleAppendGuard,
  onToggleBurnOnClose,
  onToggleAutoOpenFolder,
  onOpenModelsDir,
  onExportDepartmentToml,
}) => {
  const [tab, setTab] = useState<"models" | "rules" | "security">(initialTab);
  if (!open) return null;

  const activeRamMb = offlineModelEnabled
    ? models.filter((m) => m.installed && m.enabled).reduce((acc, m) => acc + m.ramMb, 0)
    : 0;

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet settings-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <span>偏好设置</span>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-nav">
            <button
              className={`settings-nav-btn ${tab === "models" ? "active" : ""}`}
              onClick={() => setTab("models")}
            >
              离线模型
            </button>
            <button
              className={`settings-nav-btn ${tab === "rules" ? "active" : ""}`}
              onClick={() => setTab("rules")}
            >
              脱敏与还原
            </button>
            <button
              className={`settings-nav-btn ${tab === "security" ? "active" : ""}`}
              onClick={() => setTab("security")}
            >
              安全与数据
            </button>
          </nav>

          <div className="settings-content">
            {tab === "models" && (
              <>
                <div className="setting-row">
                  <div>
                    <div className="setting-title">启用本地离线模型补漏（L3）</div>
                    <div className="setting-desc">
                      关闭后退化为纯词库 + 确定性正则 0 延迟模式，不占用额外内存。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={offlineModelEnabled}
                    onChange={(e) => onToggleOfflineModel(e.target.checked)}
                  />
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">运行策略与内存预算</div>
                    <div className="setting-desc">
                      当前预计模型内存占用：{activeRamMb} MB（全部纯 CPU 运行，零 Python 依赖）
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 10, fontSize: 13.5 }}>
                    <label className="checkbox-row">
                      <input
                        type="radio"
                        checked={modelSelectMode === "single"}
                        onChange={() => onChangeModelSelectMode("single")}
                      />
                      <span>单选（省内存）</span>
                    </label>
                    <label className="checkbox-row">
                      <input
                        type="radio"
                        checked={modelSelectMode === "multi"}
                        onChange={() => onChangeModelSelectMode("multi")}
                      />
                      <span>多选融合（高召回）</span>
                    </label>
                  </div>
                </div>

                {models.map((m) => (
                  <div key={m.id} className={`model-card ${m.enabled && m.installed ? "enabled" : ""}`}>
                    <div className="model-card-head">
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <input
                          type={modelSelectMode === "single" ? "radio" : "checkbox"}
                          disabled={!offlineModelEnabled || !m.installed}
                          checked={m.installed && m.enabled}
                          onChange={() => onToggleModelEnabled(m.id)}
                        />
                        <strong style={{ fontSize: 14.5 }}>{m.name}</strong>
                        <span className={`pill-${m.badgeRec ? "ok" : "secret"}`}>{m.badge}</span>
                      </div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <span className="pane-meta">
                          {m.size} · {m.runtime}
                        </span>
                        {!m.installed ? (
                          <button
                            className="btn btn-sm"
                            onClick={() => onInstallModelOffline(m.id)}
                          >
                            导入离线包
                          </button>
                        ) : (
                          m.id !== "astrlink" && (
                            <button
                              className="btn btn-sm btn-danger-ghost"
                              onClick={() => onUninstallModel(m.id)}
                            >
                              卸载
                            </button>
                          )
                        )}
                      </div>
                    </div>
                    <div className="setting-desc">{m.desc}</div>
                  </div>
                ))}
              </>
            )}

            {tab === "rules" && (
              <>
                <div className="setting-row">
                  <div>
                    <div className="setting-title">占位符括号样式</div>
                    <div className="setting-desc">
                      默认六角括号抗 AI 改写能力更强，可按处室习惯切换方头括号。
                    </div>
                  </div>
                  <select
                    className="select"
                    value={placeholderStyle}
                    onChange={(e) => onChangePlaceholderStyle(e.target.value as PlaceholderStyle)}
                  >
                    <option value="hex">〔企01〕（推荐）</option>
                    <option value="lenticular">【企01】</option>
                  </select>
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">金额仅脱数字、保留“万元/亿元”量词</div>
                    <div className="setting-desc">
                      防止 AI 改写后还原出现“4850万元万元”叠词，默认强制开启。
                    </div>
                  </div>
                  <input type="checkbox" checked disabled />
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">将本地模型新发现词自动加入词库</div>
                    <div className="setting-desc">
                      默认关闭（推荐在预览区底部人工勾选收纳）。开启后自动词条将带“模型自动”标签。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoAddModelTerms}
                    onChange={(e) => onToggleAutoAddModelTerms(e.target.checked)}
                  />
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">复制时默认附带防改写提示</div>
                    <div className="setting-desc">
                      在复制脱敏文本末尾追加一行提示，告知外部 AI 原样保留占位标记。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={appendGuardPrompt}
                    onChange={(e) => onToggleAppendGuard(e.target.checked)}
                  />
                </div>
              </>
            )}

            {tab === "security" && (
              <>
                <div className="setting-row">
                  <div>
                    <div className="setting-title">关闭窗口时自动阅后即焚</div>
                    <div className="setting-desc">
                      退出软件即清空内存队列与映射表，不在磁盘留存明文历史库。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={burnOnClose}
                    onChange={(e) => onToggleBurnOnClose(e.target.checked)}
                  />
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">本地离线模型目录</div>
                    <div className="setting-desc">
                      ~/.wredaction/models（可将内网 U 盘离线包放入该目录）
                    </div>
                  </div>
                  <button className="btn btn-sm" onClick={onOpenModelsDir}>
                    打开目录
                  </button>
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">导出后自动打开所在文件夹</div>
                    <div className="setting-desc">
                      在 macOS Finder 或 Windows 资源管理器中高亮选中导出文件，方便直接拖拽分享。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoOpenFolder}
                    onChange={(e) => onToggleAutoOpenFolder(e.target.checked)}
                  />
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">导出处室共享配置包 (.toml)</div>
                    <div className="setting-desc">
                      包含当前白名单与本单位必脱词库，不含任何业务文档或映射明细。
                    </div>
                  </div>
                  <button className="btn btn-sm" onClick={onExportDepartmentToml}>
                    导出配置包 (.toml)
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="sheet-footer">
          <button className="btn btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
};

interface ExportSheetProps {
  open: boolean;
  docs: QueueDoc[];
  resultsMap: Record<string, DocRedactionResult>;
  onClose: () => void;
  onConfirmExport: (alsoExportWmap: boolean, passphrase: string) => void;
  onGoToRestoreDemo: () => void;
}

export const ExportSheet: React.FC<ExportSheetProps> = ({
  open,
  docs,
  resultsMap,
  onClose,
  onConfirmExport,
  onGoToRestoreDemo,
}) => {
  const [alsoWmap, setAlsoWmap] = useState(true);
  const [passphrase, setPassphrase] = useState("");
  if (!open) return null;

  const selected = docs.filter((d) => d.selected);
  const skippedSecret = docs.filter(
    (d) => !d.selected && (resultsMap[d.id]?.secretHits.length ?? 0) > 0
  );

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <span>批量脱敏导出 ({selected.length} 份)</span>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="sheet-body">
          {skippedSecret.length > 0 && (
            <div className="secret-banner" style={{ borderRadius: 6, marginBottom: 12 }}>
              已自动跳过 {skippedSecret.length} 份含密级标识文档（
              {skippedSecret.map((d) => d.name).join("、")}）。
            </div>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
            {selected.map((d) => (
              <div key={d.id} className="dict-row">
                <span>
                  {d.name.replace(/\.[^.]+$/, "")}_已脱敏.{d.ext === "pdf" ? "md" : d.ext}
                </span>
                <span className="pane-meta">{resultsMap[d.id]?.mappings.length ?? 0} 处脱敏</span>
              </div>
            ))}
          </div>
          <label className="checkbox-row" style={{ marginBottom: 8 }}>
            <input
              type="checkbox"
              checked={alsoWmap}
              onChange={(e) => setAlsoWmap(e.target.checked)}
            />
            <span>同时导出 AES-256-GCM 加密统一还原钥匙 (.wmap)</span>
          </label>
          {alsoWmap && (
            <input
              className="input"
              type="password"
              style={{ width: "100%" }}
              placeholder="设置 .wmap 还原口令（跨天还原时需输入此口令）"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
            />
          )}
        </div>
        <div className="sheet-footer">
          <button className="btn" onClick={onGoToRestoreDemo}>
            去批量还原演示
          </button>
          <button
            className="btn btn-primary"
            disabled={alsoWmap && passphrase.trim().length === 0}
            onClick={() => onConfirmExport(alsoWmap, passphrase.trim())}
          >
            立即导出
          </button>
        </div>
      </div>
    </div>
  );
};

interface DiscoverSheetProps {
  open: boolean;
  terms: DiscoveredTerm[];
  onClose: () => void;
  onConfirmAdd: (selected: DiscoveredTerm[]) => void;
}

export const DiscoverSheet: React.FC<DiscoverSheetProps> = ({
  open,
  terms,
  onClose,
  onConfirmAdd,
}) => {
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  if (!open) return null;

  const isSelected = (text: string) => checked[text] ?? true;

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <span>收纳本地模型新发现词 ({terms.length})</span>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="sheet-body">
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {terms.map((t) => (
              <label key={t.text} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={isSelected(t.text)}
                  onChange={(e) => setChecked((prev) => ({ ...prev, [t.text]: e.target.checked }))}
                />
                <span>{t.text}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="sheet-footer">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            onClick={() => onConfirmAdd(terms.filter((t) => isSelected(t.text)))}
          >
            收入词库
          </button>
        </div>
      </div>
    </div>
  );
};

export const DisclaimerSheet: React.FC<{ open: boolean; onClose: () => void }> = ({
  open,
  onClose,
}) => {
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <span>安全合规与免责声明</span>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="sheet-body">
          <ol style={{ paddingLeft: 18, margin: 0, display: "flex", flexDirection: "column", gap: 10 }}>
            <li>
              <strong>辅助脱敏定位：</strong>
              本软件为纯本机离线运行的辅助脱敏工具，受自然语言歧义、文档排版及复杂上下文影响，无法保证 100% 识别所有敏感信息。
            </li>
            <li>
              <strong>人工复核义务：</strong>
              用户在将脱敏结果外发或提交至外部 AI 平台前，必须逐项人工复核确认，并对最终外发内容承担全部安全与合规责任。
            </li>
            <li>
              <strong>涉密红线禁区：</strong>
              凡涉及国家秘密（绝密、机密、秘密）、工作秘密、内部资料及单位规定禁止出网的敏感文件，<strong>不推荐使用本工具</strong>，严禁上传至任何外部网络或第三方 AI 服务。
            </li>
          </ol>
        </div>
        <div className="sheet-footer">
          <button className="btn btn-primary" onClick={onClose}>
            我已知晓
          </button>
        </div>
      </div>
    </div>
  );
};
