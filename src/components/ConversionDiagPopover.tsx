import React, { useEffect, useRef } from "react";
import {
  ConversionAttempt,
  ConversionDiagnostics,
  FormatFidelity,
  exportExt,
} from "../types";
import { officeAppLabelForExt } from "../utils/legacyImportPolicy";

interface ConversionDiagPopoverProps {
  open: boolean;
  ext: string;
  fidelity: FormatFidelity;
  diag?: ConversionDiagnostics;
  sourcePath?: string;
  onOpenSourceFile?: (path: string) => void;
  onRevealSourceFile?: (path: string) => void;
  onClose: () => void;
}

function formatEngineLabel(attempt: ConversionAttempt): string {
  const archTag =
    attempt.arch === "x86_wow64"
      ? "（32 位 WOW64）"
      : attempt.arch === "x64"
      ? "（64 位）"
      : "";
  switch (attempt.engine) {
    case "libreoffice":
      return "LibreOffice 无头引擎";
    case "ms_office_com":
      return `Microsoft Office COM${archTag}`;
    case "wps_com":
      return `WPS Office COM${archTag}`;
    case "textutil":
      return "macOS TextUtil 转换";
    case "builtin_fkp":
      return "内置 MS-DOC 结构引擎（FKP）";
    case "builtin_fallback":
      return "内置基础兼容解析器";
    case "already_modern":
      return "原生 OOXML 直读";
    default:
      return attempt.engine;
  }
}

function formatAttemptBadge(attempt: ConversionAttempt): {
  label: string;
  tone: "ok" | "warn" | "muted";
} {
  if (attempt.status === "ok") {
    return { label: "已命中", tone: "ok" };
  }
  switch (attempt.code) {
    case "NOT_INSTALLED":
      return { label: "未安装", tone: "muted" };
    case "COM_NOT_REGISTERED":
      return { label: "未开放 COM 接口", tone: "warn" };
    case "WOW64_RETRY_FAILED":
      return { label: "32 位重试未命中", tone: "warn" };
    case "COM_OPEN_FAILED":
      return { label: "打开失败", tone: "warn" };
    case "COM_SAVE_FAILED":
      return { label: "导出失败", tone: "warn" };
    case "COM_TIMEOUT":
      return { label: "响应超时", tone: "warn" };
    default:
      return {
        label: attempt.status === "skipped" ? "已跳过" : "未命中",
        tone: "muted",
      };
  }
}

export const ConversionDiagPopover: React.FC<ConversionDiagPopoverProps> = ({
  open,
  ext,
  fidelity,
  diag,
  sourcePath,
  onOpenSourceFile,
  onRevealSourceFile,
  onClose,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        cardRef.current &&
        !cardRef.current.contains(target) &&
        !(
          target instanceof HTMLElement &&
          (target.closest('[data-testid="conversion-diag-toggle-btn"]') ||
            target.closest('[data-testid="restore-conversion-diag-toggle-btn"]'))
        )
      ) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const outExt = exportExt(ext);
  const appLabel = officeAppLabelForExt(ext);
  const attempts = diag?.attempts ?? [];
  const isFullFidelity = fidelity === "converted_full" || fidelity === "exact_xml";

  return (
    <div className="conversion-diag-anchor">
      <div
        ref={cardRef}
        className="conversion-diag-popover"
        data-testid="conversion-diag-popover"
        role="dialog"
        aria-label={`老版 .${ext} 文件说明`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="conv-diag-header">
          <span className="conv-diag-title">老版 .{ext} 文件</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost wb-close-btn"
            aria-label="关闭"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        {isFullFidelity ? (
          <p className="conv-diag-text">导出时会存成 .{outExt}，原文件不会改动。</p>
        ) : (
          <div data-testid="conversion-diag-saveas-guide">
            <p className="conv-diag-text">
              想保留更多排版，请用 {appLabel} 另存为 .{outExt} 再导入。原文件不会改动。
            </p>
            {sourcePath && (
              <div className="conv-saveas-actions">
                {onOpenSourceFile && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid="conversion-diag-open-source-btn"
                    onClick={() => onOpenSourceFile(sourcePath)}
                  >
                    用 {appLabel} 打开
                  </button>
                )}
                {onRevealSourceFile && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="conversion-diag-reveal-source-btn"
                    onClick={() => onRevealSourceFile(sourcePath)}
                  >
                    在文件夹中显示
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {attempts.length > 0 && (
          <details className="conv-diag-tech">
            <summary>技术信息（反馈问题时用）</summary>
            <ul className="conv-probe-list" data-testid="conversion-diag-attempts">
              {attempts.map((a, idx) => {
                const st = formatAttemptBadge(a);
                return (
                  <li key={`${a.engine}-${a.arch ?? "any"}-${idx}`} className="conv-probe-item">
                    <span className="conv-probe-name">
                      {idx + 1}. {formatEngineLabel(a)}
                    </span>
                    <span className="conv-probe-right">
                      {a.code && a.status !== "ok" && (
                        <span className="wb-mono conv-probe-code">{a.code}</span>
                      )}
                      <span className={`conv-status-pill is-${st.tone}`}>{st.label}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
            {diag && diag.tableCount > 0 && (
              <div className="conv-diag-tables">
                表格：{diag.tableCount} 个{diag.hasMergedCells ? "，含合并单元格" : ""}
              </div>
            )}
          </details>
        )}
      </div>
    </div>
  );
};
