import React, { useEffect } from "react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";

interface ShortcutCheatSheetModalProps {
  open: boolean;
  isMac: boolean;
  globalShortcutEnabled: boolean;
  globalShortcut: string;
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  label: string;
  note?: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

export const ShortcutCheatSheetModal: React.FC<ShortcutCheatSheetModalProps> = ({
  open,
  isMac,
  globalShortcutEnabled,
  globalShortcut,
  onClose,
}) => {
  const backdropDismiss = useBackdropDismiss(onClose);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key === "/")) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const mod = isMac ? "⌘" : "Ctrl";
  const globalKeys = globalShortcut
    .split("+")
    .map((s) => s.trim())
    .filter(Boolean);

  const groups: ShortcutGroup[] = [
    {
      title: "视图与导航",
      items: [
        { keys: [mod, "1"], label: "切换到「批量脱敏」" },
        { keys: [mod, "2"], label: "切换到「批量还原」" },
        { keys: [mod, "3"], label: "切换到「词库管理」" },
        { keys: [mod, ","], label: "打开偏好设置" },
        { keys: [mod, "/"], label: "打开或关闭快捷键速查" },
      ],
    },
    {
      title: "文件、复制与导出",
      items: [
        { keys: [mod, "O"], label: "导入文档（当前视图）" },
        { keys: [mod, "E"], label: "批量导出脱敏稿 / 还原终稿" },
        { keys: [mod, "Shift", "C"], label: "复制当前脱敏预览或还原终稿" },
        {
          keys: globalKeys.length > 0 ? globalKeys : ["Alt", "Shift", "R"],
          label: "全局唤醒剪贴板速脱 / 速还",
          note: globalShortcutEnabled ? "已开启" : "设置中已关闭",
        },
      ],
    },
    {
      title: "复核与文内查词",
      items: [
        { keys: ["↓ / ↑"], label: "跨文档跳转下一处 / 上一处待确认项" },
        { keys: [mod, "F"], label: "文内快速查词（核对原文或脱敏预览）" },
        { keys: ["Enter"], label: "查词时跳到下一处命中（Shift+Enter 上一处）" },
        { keys: ["Esc"], label: "关闭查词条、浮层或取消当前弹窗" },
      ],
    },
    {
      title: "隐私与安全",
      items: [
        {
          keys: ["按住 0.8s"],
          label: "底部「按住即焚」清空会话队列、内存映射、缓存与口令",
          note: "聚焦后可按住 Space / Enter",
        },
      ],
    },
  ];

  return (
    <div className="sheet-backdrop" {...backdropDismiss}>
      <div
        className="sheet shortcut-sheet"
        data-testid="shortcut-cheatsheet-modal"
        role="dialog"
        aria-modal="true"
        aria-label="快捷键速查"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <span>快捷键速查</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="关闭快捷键速查"
            data-testid="shortcut-cheatsheet-close-btn"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <div className="sheet-body shortcut-sheet-body">
          {groups.map((group) => (
            <div key={group.title} className="shortcut-group">
              <div className="shortcut-group-title">{group.title}</div>
              <div className="shortcut-list">
                {group.items.map((item) => (
                  <div key={item.label} className="shortcut-row">
                    <div className="shortcut-desc">
                      <span>{item.label}</span>
                      {item.note && <span className="shortcut-note">{item.note}</span>}
                    </div>
                    <div className="shortcut-keys">
                      {item.keys.map((k, idx) => (
                        <React.Fragment key={`${k}-${idx}`}>
                          {idx > 0 && <span className="shortcut-plus">+</span>}
                          <kbd className="shortcut-kbd">{k}</kbd>
                        </React.Fragment>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
