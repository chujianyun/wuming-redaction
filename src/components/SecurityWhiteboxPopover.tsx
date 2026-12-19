import React, { useEffect } from "react";
import { MappingHistoryStorage, SecurityStatus } from "../types";

interface SecurityWhiteboxPopoverProps {
  open: boolean;
  strictOfflineMode: boolean;
  mappingHistoryStorage: MappingHistoryStorage;
  securityStatus: SecurityStatus;
  globalMappingCount: number;
  onClose: () => void;
  onOpenWalkthrough: () => void;
  onOpenLastAudit?: () => void;
}

function formatRecordTime(iso: string): string {
  if (!iso) return "";
  const idx = iso.indexOf("T");
  if (idx >= 0) {
    return iso.slice(idx + 1, idx + 9);
  }
  return iso;
}

export const SecurityWhiteboxPopover: React.FC<SecurityWhiteboxPopoverProps> = ({
  open,
  strictOfflineMode,
  mappingHistoryStorage,
  securityStatus,
  globalMappingCount,
  onClose,
  onOpenWalkthrough,
  onOpenLastAudit,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const { dictCount, regexCount, modelCount } = securityStatus.lastLayerCounts;
  const totalHits = dictCount + regexCount + modelCount;
  const dictPct = totalHits > 0 ? Math.round((dictCount / totalHits) * 100) : 0;
  const regexPct = totalHits > 0 ? Math.round((regexCount / totalHits) * 100) : 0;
  const modelPct = totalHits > 0 ? Math.max(0, 100 - dictPct - regexPct) : 0;

  const outboundCount = strictOfflineMode ? 0 : securityStatus.outboundRequestCount;
  const recentRequests = strictOfflineMode ? [] : securityStatus.recentOutboundRequests;

  const engineDisplay =
    securityStatus.activeModelName && securityStatus.activeModelName !== "未启用模型"
      ? `${securityStatus.activeModelName} · ${securityStatus.activeBackend || "CPU"}`
      : "未启用模型（仅词库 + 正则）";

  return (
    <div
      className="trust-card security-whitebox"
      data-testid="security-whitebox-popover"
      role="dialog"
      aria-label="本地安全白盒"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wb-header">
        <div className="wb-title-row">
          <span className="wb-title">本地安全白盒</span>
          <span className={`wb-mode-badge ${strictOfflineMode ? "strict" : ""}`}>
            {strictOfflineMode ? "纯离线" : "标准本地"}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm btn-ghost wb-close-btn"
          aria-label="关闭本地安全白盒"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <div className="wb-grid">
        <div className="wb-row">
          <span className="wb-label">本次会话外网请求</span>
          <span
            className="wb-value wb-mono"
            data-testid="security-outbound-count"
          >
            {outboundCount} 次
          </span>
        </div>
        <div className="wb-row">
          <span className="wb-label">当前运行模式</span>
          <span className="wb-value" data-testid="security-mode-label">
            {strictOfflineMode
              ? "严格纯离线模式（已阻断一切联网）"
              : "标准本地（文档在本机处理 · 仅按需联网）"}
          </span>
        </div>
        <div className="wb-row">
          <span className="wb-label">本地引擎与后端</span>
          <span className="wb-value wb-ellipsis" title={engineDisplay} data-testid="security-engine-label">
            {engineDisplay}
          </span>
        </div>
        <div className="wb-row">
          <span className="wb-label">最近一次脱敏耗时</span>
          <span className="wb-value wb-mono" data-testid="security-duration-label">
            {securityStatus.lastRedactDurationMs !== null
              ? `${securityStatus.lastRedactDurationMs} ms`
              : "尚无记录"}
          </span>
        </div>
        <div className="wb-row">
          <span className="wb-label">会话映射钥匙</span>
          <span className="wb-value wb-mono" data-testid="security-session-mappings">
            {globalMappingCount} 条 · 仅驻留内存
          </span>
        </div>
        <div className="wb-row">
          <span className="wb-label">磁盘明文历史</span>
          <span
            className="wb-value wb-mono"
            data-testid="security-disk-history-status"
            style={{ color: "var(--green-ink)" }}
          >
            {mappingHistoryStorage === "encrypted_local"
              ? `0 明文 · 加密留存 ${securityStatus.encryptedDiskHistoryEntries ?? 0} 条`
              : "0 条（已禁用明文落盘）"}
          </span>
        </div>
        <div className="wb-row">
          <span className="wb-label">ONNX 推理缓存</span>
          <span className="wb-value wb-mono" data-testid="security-onnx-cache-count">
            {securityStatus.onnxCacheEntries ?? 0} 篇（内存中）
          </span>
        </div>
        <div className="wb-row">
          <span className="wb-label">最近导出自检</span>
          <span className="wb-value" data-testid="security-last-audit-status">
            {securityStatus.lastExportAudit ? (
              <button
                type="button"
                className="export-link-btn"
                data-testid="security-open-audit-btn"
                style={{
                  color: securityStatus.lastExportAudit.passed
                    ? "var(--green-ink)"
                    : "var(--red-ink)",
                  fontWeight: "var(--fw-semibold)",
                }}
                onClick={() => {
                  onClose();
                  onOpenLastAudit?.();
                }}
              >
                {securityStatus.lastExportAudit.passed
                  ? `0 残留（${securityStatus.lastExportAudit.totalScannedParts} 部件）· 查看`
                  : `检出 ${securityStatus.lastExportAudit.totalResidualHits} 处残留 · 查看`}
              </button>
            ) : (
              "尚无记录"
            )}
          </span>
        </div>
      </div>

      {outboundCount > 0 && recentRequests.length > 0 && (
        <div className="wb-outbound-box" data-testid="security-outbound-list">
          <div className="wb-section-title">外网请求明细（不会自动发送文档内容）</div>
          <ul className="wb-outbound-list">
            {recentRequests.map((item, idx) => (
              <li key={`${item.timestamp}-${idx}`} className="wb-outbound-item">
                <span className="wb-outbound-purpose">{item.purpose}</span>
                <span className="wb-outbound-domain wb-mono">{item.targetDomain}</span>
                <span className="wb-outbound-time wb-mono">{formatRecordTime(item.timestamp)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="wb-layer-section" data-testid="security-layer-bar">
        <div className="wb-layer-head">
          <span className="wb-section-title">最近一次三层命中占比</span>
          <span className="wb-mono wb-layer-total">共 {totalHits} 处</span>
        </div>
        <div className="wb-bar-track" aria-hidden="true">
          {totalHits === 0 ? (
            <div className="wb-bar-empty" />
          ) : (
            <>
              {dictCount > 0 && (
                <div
                  className="wb-bar-seg wb-bar-dict"
                  style={{ width: `${Math.max(4, dictPct)}%` }}
                />
              )}
              {regexCount > 0 && (
                <div
                  className="wb-bar-seg wb-bar-regex"
                  style={{ width: `${Math.max(4, regexPct)}%` }}
                />
              )}
              {modelCount > 0 && (
                <div
                  className="wb-bar-seg wb-bar-model"
                  style={{ width: `${Math.max(4, modelPct)}%` }}
                />
              )}
            </>
          )}
        </div>
        <div className="wb-layer-legend">
          <span className="wb-legend-item">
            <span className="wb-swatch wb-bar-dict" />
            <span>词库</span>
            <span className="wb-mono" data-testid="security-layer-dict">
              {dictCount}
            </span>
          </span>
          <span className="wb-legend-item">
            <span className="wb-swatch wb-bar-regex" />
            <span>正则</span>
            <span className="wb-mono" data-testid="security-layer-regex">
              {regexCount}
            </span>
          </span>
          <span className="wb-legend-item">
            <span className="wb-swatch wb-bar-model" />
            <span>模型</span>
            <span className="wb-mono" data-testid="security-layer-model">
              {modelCount}
            </span>
          </span>
        </div>
      </div>

      <div className="wb-footer">
        <span className="wb-footnote">文档内容全程仅在本地处理</span>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="open-walkthrough-btn"
          onClick={() => {
            onClose();
            onOpenWalkthrough();
          }}
        >
          查看 10 秒原理演练
        </button>
      </div>
    </div>
  );
};
