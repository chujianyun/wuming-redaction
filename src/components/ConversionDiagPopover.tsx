import React, { useEffect, useRef } from "react";
import {
  ConversionAttempt,
  ConversionDiagnostics,
  FormatFidelity,
  exportExt,
  formatFidelityBadgeInfo,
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
  const badge = formatFidelityBadgeInfo(fidelity, outExt);
  const attempts = diag?.attempts ?? [];
  const isFullFidelity = fidelity === "converted_full" || fidelity === "exact_xml";

  const preservedSummary = isFullFidelity
    ? "完整表格网格、合并单元格、字体样式、页眉页脚与内嵌图片"
    : fidelity === "structured_builtin"
    ? "正文文字、合并单元格表格、跨页多段、段落对齐、标题加粗字号与独立页眉页脚"
    : ext === "xls" || ext === "et"
    ? "所有工作表里的文字与数字内容"
    : ext === "ppt" || ext === "dps"
    ? "每页幻灯片里的正文文字"
    : "正文文字与基础表格内容";

  const omittedSummary = isFullFidelity
    ? "无（已走完整原生转换链路）"
    : fidelity === "structured_builtin"
    ? "内嵌图片、特殊字体、浮动文本框与部分复杂页边距细节"
    : ext === "xls" || ext === "et"
    ? "公式、合并单元格、列宽颜色与表格样式"
    : ext === "ppt" || ext === "dps"
    ? "页面版式、背景样式、动画与图片"
    : "复杂合并网格、字体字号样式与内嵌图片";

  return (
    <div className="conversion-diag-anchor">
      <div
        ref={cardRef}
        className="conversion-diag-popover"
        data-testid="conversion-diag-popover"
        role="dialog"
        aria-label="旧版文档转换路径与保真说明"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="conv-diag-header">
          <div className="conv-diag-title-row">
            <span className="conv-diag-title">旧版 .{ext} 转换详情</span>
            <span className={`fidelity-badge fidelity-${badge.tone}`}>{badge.label}</span>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost wb-close-btn"
            aria-label="关闭转换详情"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        {attempts.length > 0 && (
          <div className="conv-diag-section">
            <div className="wb-section-title">本机转换引擎探测链路</div>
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
          </div>
        )}

        <div className="conv-diag-grid">
          <div className="conv-diag-row">
            <span className="conv-diag-label">原文件保护</span>
            <span className="conv-diag-value">
              原 .{ext} 文件绝不改动，导出时会另外保存为新的 .{outExt} 文件
            </span>
          </div>
          <div className="conv-diag-row">
            <span className="conv-diag-label">已保留要素</span>
            <span className="conv-diag-value">{preservedSummary}</span>
          </div>
          <div className="conv-diag-row">
            <span className="conv-diag-label">未保留要素</span>
            <span className="conv-diag-value">{omittedSummary}</span>
          </div>
          {diag && diag.tableCount > 0 && (
            <div className="conv-diag-row">
              <span className="conv-diag-label">表格结构</span>
              <span className="conv-diag-value wb-mono">
                {diag.tableCount} 个表格{diag.hasMergedCells ? " · 含合并单元格" : ""}
              </span>
            </div>
          )}
        </div>

        {!isFullFidelity && (
          <div className="conv-saveas-guide" data-testid="conversion-diag-saveas-guide">
            <div className="conv-saveas-title">
              如需 100% 保持原样（含图片、字体与复杂排版，仅需 2 步）：
            </div>
            <div className="conv-saveas-steps">
              1. 在 {appLabel} 中打开原文档 → 点左上角「文件 → 另存为 → .{outExt}」；
              2. 将另存后的 .{outExt} 拖回本软件即可原样脱敏。
            </div>
            {sourcePath && (onOpenSourceFile || onRevealSourceFile) && (
              <div className="conv-saveas-actions">
                {onOpenSourceFile && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid="conversion-diag-open-source-btn"
                    onClick={() => onOpenSourceFile(sourcePath)}
                  >
                    用 {appLabel} 打开原文件
                  </button>
                )}
                {onRevealSourceFile && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="conversion-diag-reveal-source-btn"
                    onClick={() => onRevealSourceFile(sourcePath)}
                  >
                    在文件夹中定位
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
