import React, { useEffect, useState } from "react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import {
  DictBackupSummary,
  DictRestoreMode,
  ImportedDepartmentConfig,
} from "../types";

interface DictRestoreModalProps {
  open: boolean;
  imported: ImportedDepartmentConfig | null;
  activeProfileName: string;
  currentDictCount: number;
  restoring: boolean;
  onClose: () => void;
  onConfirm: (mode: DictRestoreMode) => void;
}

export const DictRestoreModal: React.FC<DictRestoreModalProps> = ({
  open,
  imported,
  activeProfileName,
  currentDictCount,
  restoring,
  onClose,
  onConfirm,
}) => {
  const [mode, setMode] = useState<DictRestoreMode>("merge");

  useEffect(() => {
    if (open) {
      setMode("merge");
    }
  }, [open, imported]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!restoring) onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, restoring, onClose]);

  const backdropDismiss = useBackdropDismiss(() => {
    if (!restoring) onClose();
  });

  if (!open || !imported) return null;

  const dictCount = imported.dictionary.length;
  const whitelistCount = imported.whitelist.length;
  const customTagCount = imported.customTags?.length ?? 0;
  const displayName = imported.fileName?.trim() || "自定义词库.toml";

  return (
    <div
      className="sheet-backdrop sheet-backdrop-elevated"
      role="dialog"
      aria-modal="true"
      aria-label="恢复词库"
      data-testid="dict-restore-modal"
      {...backdropDismiss}
    >
      <div
        className="sheet dict-restore-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <span>恢复词库</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={restoring}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="sheet-body">
          <div className="dict-restore-file-card" data-testid="dict-restore-file-summary">
            <div className="dict-restore-file-name" title={displayName}>
              {displayName}
            </div>
            <div className="dict-restore-stats">
              <span className="dict-restore-stat-pill" data-testid="dict-restore-stat-dict">
                {dictCount} 条必脱词
              </span>
              <span className="dict-restore-stat-pill" data-testid="dict-restore-stat-wl">
                {whitelistCount} 条白名单
              </span>
              {customTagCount > 0 && (
                <span className="dict-restore-stat-pill" data-testid="dict-restore-stat-tags">
                  {customTagCount} 个自定义标签
                </span>
              )}
            </div>
          </div>

          <div
            className="security-mode-grid dict-restore-mode-grid"
            role="radiogroup"
            aria-label="恢复方式"
          >
            <label
              className={`security-mode-card ${mode === "merge" ? "selected" : ""}`}
              data-testid="dict-restore-mode-merge"
            >
              <div className="security-mode-card-head">
                <input
                  type="radio"
                  name="dictRestoreMode"
                  checked={mode === "merge"}
                  disabled={restoring}
                  onChange={() => setMode("merge")}
                />
                <span>合并到当前词库（推荐）</span>
              </div>
              <div className="security-mode-card-desc">
                保留「{activeProfileName}」现有的 {currentDictCount} 条词，把文件里新增的内容加进来。
              </div>
            </label>

            <label
              className={`security-mode-card is-replace ${mode === "replace" ? "selected" : ""}`}
              data-testid="dict-restore-mode-replace"
            >
              <div className="security-mode-card-head">
                <input
                  type="radio"
                  name="dictRestoreMode"
                  checked={mode === "replace"}
                  disabled={restoring}
                  onChange={() => setMode("replace")}
                />
                <span>覆盖当前词库</span>
              </div>
              <div className="security-mode-card-desc">
                用这份文件完整替换「{activeProfileName}」词库中的词条与白名单。
              </div>
            </label>
          </div>

          {mode === "replace" ? (
            <div className="dict-restore-safety-note" data-testid="dict-restore-safety-note">
              覆盖前会自动留存一份当前词库的本机备份，随时可在「历史备份」退回。
            </div>
          ) : (
            <div className="setting-desc" style={{ fontSize: 12.5 }}>
              不会删除已有词条；文件中新增的自定义分类标签也会一并补齐。
            </div>
          )}
        </div>

        <div className="sheet-footer">
          <button
            type="button"
            className="btn"
            disabled={restoring}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="dict-restore-confirm-btn"
            disabled={restoring}
            onClick={() => onConfirm(mode)}
          >
            {restoring ? "恢复中…" : "确认恢复"}
          </button>
        </div>
      </div>
    </div>
  );
};

interface DictBackupsModalProps {
  open: boolean;
  dictDataDir: string;
  onListDictBackups: () => Promise<DictBackupSummary[]>;
  onRestoreDictBackup: (backupId: string) => Promise<void>;
  onOpenDictDir?: () => void;
  onClose: () => void;
}

function formatBackupReason(reason: string): string {
  if (reason === "pre-upgrade") return "升级前自动备份";
  if (reason === "pre-restore") return "恢复前安全快照";
  if (reason === "pre-delete") return "删除词库包前备份";
  if (reason === "profile-create" || reason === "profile-import") return "词库包变更快照";
  return "自动保存快照";
}

function formatBackupTime(iso: string): string {
  if (!iso) return "未知时间";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
}

export const DictBackupsModal: React.FC<DictBackupsModalProps> = ({
  open,
  dictDataDir,
  onListDictBackups,
  onRestoreDictBackup,
  onOpenDictDir,
  onClose,
}) => {
  const [loading, setLoading] = useState(false);
  const [list, setList] = useState<DictBackupSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    void onListDictBackups()
      .then((res) => {
        if (active) setList(res);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, onListDictBackups]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (restoringId === null) onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, restoringId, onClose]);

  const backdropDismiss = useBackdropDismiss(() => {
    if (restoringId === null) onClose();
  });

  if (!open) return null;

  return (
    <div
      className="sheet-backdrop sheet-backdrop-elevated"
      role="dialog"
      aria-modal="true"
      aria-label="恢复词库历史备份"
      data-testid="dict-backups-modal"
      {...backdropDismiss}
    >
      <div
        className="sheet"
        style={{ maxWidth: 520 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <span className="sheet-title">词库本机历史备份（最近 10 份）</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={restoringId !== null}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="sheet-body">
          <p className="setting-desc" style={{ marginTop: 0, marginBottom: 10 }}>
            每次保存与版本升级前会自动在本机留存快照（目录：<code>{dictDataDir}</code>）。恢复前会先为当前词库另存一份安全快照。
          </p>
          {loading ? (
            <div className="setting-desc">正在读取本机备份列表…</div>
          ) : error ? (
            <div className="profile-error">{error}</div>
          ) : list.length === 0 ? (
            <div className="setting-desc">
              暂无历史备份快照；添加或修改任意词条后会自动生成备份。
            </div>
          ) : (
            <div className="dict-backups-list">
              {list.map((b) => (
                <div key={b.id} className="dict-backup-row">
                  <div className="dict-backup-meta">
                    <div className="dict-backup-title">
                      <span>{formatBackupTime(b.createdAt)}</span>
                      <span
                        className={`dict-backup-tag${
                          b.reason === "pre-restore" || b.reason === "pre-upgrade"
                            ? " is-safety"
                            : ""
                        }`}
                      >
                        {formatBackupReason(b.reason)}
                      </span>
                      {b.appVersion && <span className="pane-meta">v{b.appVersion}</span>}
                    </div>
                    <div className="dict-backup-sub">
                      {b.profileCount} 个词库包 · {b.totalDictEntries} 条必脱词 ·{" "}
                      {b.totalWhitelistEntries} 条白名单
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid={`dict-backup-restore-btn-${b.id}`}
                    disabled={restoringId !== null}
                    onClick={async () => {
                      setRestoringId(b.id);
                      setError(null);
                      try {
                        await onRestoreDictBackup(b.id);
                        onClose();
                      } catch (e) {
                        setError(e instanceof Error ? e.message : String(e));
                      } finally {
                        setRestoringId(null);
                      }
                    }}
                  >
                    {restoringId === b.id ? "恢复中…" : "恢复此备份"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="sheet-footer">
          {onOpenDictDir && (
            <button type="button" className="btn btn-ghost" onClick={onOpenDictDir}>
              打开词库存储目录
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={restoringId !== null}
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
