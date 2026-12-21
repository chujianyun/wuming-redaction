import React, { useEffect, useRef, useState } from "react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { RedactionProfileSummary } from "../types";

interface ProfileSwitcherProps {
  profiles: RedactionProfileSummary[];
  activeProfileId: string;
  onSelectProfile: (profileId: string) => void;
  onOpenCreate: () => void;
  onOpenManage: () => void;
  testIdPrefix?: string;
}

export const ProfileSwitcher: React.FC<ProfileSwitcherProps> = ({
  profiles,
  activeProfileId,
  onSelectProfile,
  onOpenCreate,
  onOpenManage,
  testIdPrefix = "profile",
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const active =
    profiles.find((p) => p.id === activeProfileId) ??
    profiles[0] ?? {
      id: "default",
      name: "通用",
      isDefault: true,
      dictCount: 0,
      whitelistCount: 0,
      updatedAt: "",
    };

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: Event) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onWindowBlur = () => setOpen(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDocClick, true);
    window.addEventListener("mousedown", onDocClick, true);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onDocClick, true);
      window.removeEventListener("mousedown", onDocClick, true);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="profile-switcher" ref={rootRef}>
      <button
        type="button"
        className={`profile-pill ${!active.isDefault ? "is-project" : ""}`}
        data-testid={`${testIdPrefix}-switcher-trigger`}
        title={
          active.isDefault
            ? "当前使用「通用」基础词库包"
            : `当前项目词库：${active.name}（脱敏时自动叠加「通用」基础词库）`
        }
        onClick={() => setOpen((v) => !v)}
      >
        <span className="profile-pill-prefix">词库：</span>
        <span className="profile-pill-name" data-testid={`${testIdPrefix}-active-name`}>
          {active.name}
        </span>
        <span className="profile-pill-caret" aria-hidden="true">
          ▾
        </span>
      </button>

      {open && (
        <div
          className="profile-menu"
          data-testid={`${testIdPrefix}-switcher-menu`}
          role="menu"
        >
          <div className="profile-menu-list">
            {profiles.map((p) => {
              const isCurrent = p.id === active.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isCurrent}
                  data-testid={`${testIdPrefix}-option-${p.id}`}
                  className={`profile-menu-item ${isCurrent ? "active" : ""}`}
                  onClick={() => {
                    setOpen(false);
                    if (!isCurrent) {
                      onSelectProfile(p.id);
                    }
                  }}
                >
                  <span className="profile-menu-check" aria-hidden="true">
                    {isCurrent ? "✓" : ""}
                  </span>
                  <span className="profile-menu-name">
                    {p.name}
                    {p.isDefault && <span className="profile-base-tag">基础</span>}
                  </span>
                  <span className="profile-menu-count">{p.dictCount} 词</span>
                </button>
              );
            })}
          </div>

          <div className="profile-menu-note">
            项目词库包在脱敏时自动叠加「通用」基础词库
          </div>

          <div className="profile-menu-actions">
            <button
              type="button"
              className="profile-menu-action"
              data-testid={`${testIdPrefix}-create-btn`}
              onClick={() => {
                setOpen(false);
                onOpenCreate();
              }}
            >
              + 新建项目词库包
            </button>
            <button
              type="button"
              className="profile-menu-action"
              data-testid={`${testIdPrefix}-manage-btn`}
              onClick={() => {
                setOpen(false);
                onOpenManage();
              }}
            >
              管理当前词库（重命名 / 导入导出 / 删除）
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

interface ProfileModalProps {
  mode: "create" | "manage" | null;
  activeProfile: RedactionProfileSummary;
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
  onRename: (profileId: string, newName: string) => Promise<void>;
  onDelete: (profileId: string) => Promise<void>;
  onExportJson: (profileId: string) => Promise<void>;
  onImportJson: () => Promise<boolean>;
}

export const ProfileModal: React.FC<ProfileModalProps> = ({
  mode,
  activeProfile,
  onClose,
  onCreate,
  onRename,
  onDelete,
  onExportJson,
  onImportJson,
}) => {
  const [nameInput, setNameInput] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!mode) return;
    setErrorMsg(null);
    setConfirmDelete(false);
    setBusy(false);
    if (mode === "create") {
      setNameInput("");
    } else {
      setNameInput(activeProfile.name);
    }
  }, [mode, activeProfile.id, activeProfile.name]);

  useEffect(() => {
    if (!mode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, onClose]);

  const backdropDismiss = useBackdropDismiss(onClose);

  if (!mode) return null;

  const handleCreateSubmit = async () => {
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setErrorMsg("请输入项目或客户名称");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await onCreate(trimmed);
      onClose();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRenameSubmit = async () => {
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setErrorMsg("名称不能为空");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await onRename(activeProfile.id, trimmed);
      onClose();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteConfirm = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await onDelete(activeProfile.id);
      onClose();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="sheet-backdrop"
      data-testid="profile-modal"
      {...backdropDismiss}
    >
      <div
        className="sheet profile-modal-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={mode === "create" ? "新建项目词库包" : "管理当前词库包"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <span>
            {mode === "create"
              ? "新建项目 / 客户词库包"
              : `管理词库包：${activeProfile.name}`}
          </span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="sheet-body">
          {mode === "create" ? (
            <div className="profile-form">
              <div className="setting-desc" style={{ marginBottom: 10 }}>
                为特定客户或项目维护专属必脱词与白名单；脱敏时自动叠加「通用」基础词库，全量数据仅保存在本机。
              </div>
              <label className="profile-field-label" htmlFor="profile-create-input">
                项目 / 客户名称
              </label>
              <input
                id="profile-create-input"
                data-testid="profile-create-input"
                className="input"
                autoFocus
                maxLength={60}
                placeholder="例如：某央企能源二期、华东审计客户"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleCreateSubmit();
                }}
              />
              {errorMsg && <div className="profile-error">{errorMsg}</div>}
            </div>
          ) : (
            <div className="profile-form">
              <div className="profile-manage-meta">
                <span>专属必脱词：{activeProfile.dictCount} 条</span>
                <span>专属白名单：{activeProfile.whitelistCount} 条</span>
              </div>

              {!activeProfile.isDefault ? (
                <div className="profile-manage-section">
                  <label className="profile-field-label" htmlFor="profile-rename-input">
                    重命名词库包
                  </label>
                  <div className="profile-rename-row">
                    <input
                      id="profile-rename-input"
                      data-testid="profile-rename-input"
                      className="input"
                      maxLength={60}
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleRenameSubmit();
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-testid="profile-rename-confirm-btn"
                      disabled={busy}
                      onClick={() => void handleRenameSubmit()}
                    >
                      保存名称
                    </button>
                  </div>
                </div>
              ) : (
                <div className="setting-desc" style={{ marginBottom: 12 }}>
                  「通用」为内置基础词库包，不可重命名或删除；所有项目词库包在脱敏时均自动叠加「通用」词库。
                </div>
              )}

              <div className="profile-manage-section">
                <div className="profile-field-label">本地文件迁移（单文件 .json · 不上云）</div>
                <div className="profile-io-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="profile-export-btn"
                    disabled={busy}
                    onClick={() => {
                      setBusy(true);
                      setErrorMsg(null);
                      void onExportJson(activeProfile.id)
                        .catch((e) =>
                          setErrorMsg(e instanceof Error ? e.message : String(e))
                        )
                        .finally(() => setBusy(false));
                    }}
                  >
                    导出当前词库包 (.json)
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="profile-import-btn"
                    disabled={busy}
                    onClick={() => {
                      setBusy(true);
                      setErrorMsg(null);
                      void onImportJson()
                        .then((imported) => {
                          if (imported) onClose();
                        })
                        .catch((e) =>
                          setErrorMsg(e instanceof Error ? e.message : String(e))
                        )
                        .finally(() => setBusy(false));
                    }}
                  >
                    导入词库包 (.json)
                  </button>
                </div>
              </div>

              {!activeProfile.isDefault && (
                <div className="profile-manage-section profile-danger-zone">
                  {!confirmDelete ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost"
                      data-testid="profile-delete-btn"
                      disabled={busy}
                      onClick={() => setConfirmDelete(true)}
                    >
                      删除「{activeProfile.name}」词库包
                    </button>
                  ) : (
                    <div className="profile-delete-confirm">
                      <span>确认永久删除「{activeProfile.name}」？删除后将自动切回「通用」。</span>
                      <div className="profile-delete-confirm-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setConfirmDelete(false)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          data-testid="profile-delete-confirm-btn"
                          disabled={busy}
                          onClick={() => void handleDeleteConfirm()}
                        >
                          确认删除
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {errorMsg && <div className="profile-error">{errorMsg}</div>}
            </div>
          )}
        </div>

        {mode === "create" && (
          <div className="sheet-footer">
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="profile-create-confirm-btn"
              disabled={busy}
              onClick={() => void handleCreateSubmit()}
            >
              创建并切换
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
