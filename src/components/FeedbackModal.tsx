import React, { useEffect, useRef, useState } from "react";
import { domToJpeg } from "modern-screenshot";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { FeedbackSubmission } from "../types";

const CONTACT_STORAGE_KEY = "wuming_feedback_contact";
const MAX_SCREENSHOTS = 3;

function loadSavedContact(): string {
  try {
    return localStorage.getItem(CONTACT_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function saveContact(value: string) {
  try {
    const trimmed = value.trim();
    if (trimmed) {
      localStorage.setItem(CONTACT_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(CONTACT_STORAGE_KEY);
    }
  } catch {
    // ignore storage failures
  }
}

export interface FeedbackModalProps {
  open: boolean;
  siteId: string;
  appVersion: string;
  initialScreenshots: string[];
  meta?: Record<string, unknown>;
  /** 严格纯离线模式：只显示说明，不提供提交入口。 */
  strictOfflineMode: boolean;
  onSubmit: (submission: FeedbackSubmission) => Promise<number | null>;
  onOpenSecuritySettings: () => void;
  onClose: () => void;
  onSubmitted?: (feedbackId: number | null, savedContact: boolean) => void;
}

export async function captureCurrentScreen(): Promise<string | null> {
  try {
    const scale = Math.min(window.devicePixelRatio || 1, 1.5);
    const dataUrl = await domToJpeg(document.body, {
      quality: 0.84,
      scale,
      backgroundColor: getComputedStyle(document.body).backgroundColor || "#ffffff",
      filter: (node) => {
        if (node instanceof HTMLElement && node.dataset.feedbackIgnore === "1") {
          return false;
        }
        return true;
      },
    });
    return dataUrl && dataUrl.startsWith("data:image/") ? dataUrl : null;
  } catch {
    return null;
  }
}

function detectPlatformInfo() {
  const ua = navigator.userAgent || "";
  const plat = (navigator.platform || "").toLowerCase();
  let osName = "Unknown";
  if (plat.includes("mac") || ua.includes("Mac OS X")) osName = "macOS";
  else if (plat.includes("win") || ua.includes("Windows")) osName = "Windows";
  else if (plat.includes("linux") || ua.includes("Linux")) osName = "Linux";

  let osVersion = "";
  const macMatch = ua.match(/Mac OS X ([\d_]+)/);
  const winMatch = ua.match(/Windows NT ([\d.]+)/);
  if (macMatch) osVersion = macMatch[1].replace(/_/g, ".");
  else if (winMatch) osVersion = winMatch[1];

  let arch = "";
  if (/arm64|aarch64/i.test(ua)) arch = "arm64";
  else if (/x86_64|win64|x64|wow64/i.test(ua)) arch = "x64";

  return { osName, osVersion, arch };
}

function compressImageFile(file: File | Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => {
      const src = typeof reader.result === "string" ? reader.result : "";
      if (!src) return resolve(null);
      const img = new Image();
      img.onerror = () => resolve(src.startsWith("data:image/") ? src : null);
      img.onload = () => {
        const maxSide = 1600;
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          const ratio = Math.min(maxSide / width, maxSide / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return resolve(src);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        try {
          resolve(canvas.toDataURL("image/jpeg", 0.85));
        } catch {
          resolve(src);
        }
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

export const FeedbackModal: React.FC<FeedbackModalProps> = ({
  open,
  siteId,
  appVersion,
  initialScreenshots,
  meta,
  strictOfflineMode,
  onSubmit,
  onOpenSecuritySettings,
  onClose,
  onSubmitted,
}) => {
  const [content, setContent] = useState("");
  const [contact, setContact] = useState("");
  const [hasSavedContact, setHasSavedContact] = useState(false);
  const [screenshots, setScreenshots] = useState<string[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    if (open) {
      const remembered = loadSavedContact();
      setContent("");
      setContact(remembered);
      setHasSavedContact(Boolean(remembered));
      setError("");
      setCapturing(false);
      setSubmitting(false);
      setZoomSrc(null);
      setScreenshots(initialScreenshots.slice(0, MAX_SCREENSHOTS));
      const focusTimer = window.setTimeout(() => textareaRef.current?.focus(), 60);
      return () => window.clearTimeout(focusTimer);
    }
  }, [open, initialScreenshots]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (zoomSrc) setZoomSrc(null);
        else if (!submitting) onClose();
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      if (strictOfflineMode) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        void addImageFiles(files);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    if (!strictOfflineMode) {
      window.addEventListener("paste", onPaste);
    }
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("paste", onPaste);
    };
  }, [open, zoomSrc, submitting, strictOfflineMode, onClose]);

  const addImageFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (arr.length === 0) return;
    const encoded: string[] = [];
    for (const f of arr) {
      const url = await compressImageFile(f);
      if (url) encoded.push(url);
    }
    if (encoded.length > 0) {
      setScreenshots((prev) => [...prev, ...encoded].slice(0, MAX_SCREENSHOTS));
    }
  };

  const handleCaptureWindow = async () => {
    if (capturing || submitting || screenshots.length >= MAX_SCREENSHOTS) return;
    setCapturing(true);
    setError("");
    try {
      const shot = await captureCurrentScreen();
      if (!openRef.current) return;
      if (shot) {
        setScreenshots((prev) => [...prev, shot].slice(0, MAX_SCREENSHOTS));
      } else {
        setError("截取当前窗口失败，您也可以手动粘贴或拖入图片");
      }
    } finally {
      if (openRef.current) setCapturing(false);
    }
  };

  const handleSubmit = async () => {
    const trimmed = content.trim();
    if (!trimmed) {
      setError("请填写您遇到的问题或建议");
      textareaRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const env = detectPlatformInfo();
      const trimmedContact = contact.trim();
      const feedbackId = await onSubmit({
        site: siteId,
        content: trimmed,
        contact: trimmedContact,
        appVersion,
        osName: env.osName,
        osVersion: env.osVersion,
        arch: env.arch,
        meta: {
          window: `${window.innerWidth}x${window.innerHeight}`,
          ...(meta || {}),
        },
        screenshots,
      });
      if (trimmedContact) {
        saveContact(trimmedContact);
      }
      onSubmitted?.(feedbackId, Boolean(trimmedContact));
      onClose();
    } catch (err) {
      // 后端命令失败时抛出的是字符串
      setError(
        err instanceof Error ? err.message : String(err || "网络异常，提交失败，请稍后重试")
      );
    } finally {
      setSubmitting(false);
    }
  };

  const backdropDismiss = useBackdropDismiss(onClose, submitting);
  const zoomBackdropDismiss = useBackdropDismiss(() => setZoomSrc(null));

  if (!open) return null;

  return (
    <div
      data-feedback-ignore="1"
      data-testid="feedback-backdrop"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        background: "rgba(15, 23, 42, 0.42)",
        backdropFilter: "blur(3px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
      {...backdropDismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="wuming-feedback-title"
        style={{
          width: "100%",
          maxWidth: 480,
          background: "#ffffff",
          color: "#1f2329",
          borderRadius: 16,
          boxShadow: "0 20px 60px rgba(0, 0, 0, 0.22)",
          overflow: "hidden",
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "16px 20px 12px",
            borderBottom: "1px solid #f0f1f5",
          }}
        >
          <div
            id="wuming-feedback-title"
            style={{ fontSize: 16, fontWeight: 600, color: "#111827" }}
          >
            问题反馈
          </div>
          <button
            type="button"
            aria-label="关闭"
            disabled={submitting}
            onClick={onClose}
            style={{
              width: 28,
              height: 28,
              border: "none",
              background: "transparent",
              borderRadius: 8,
              color: "#6b7280",
              fontSize: 18,
              lineHeight: 1,
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            ×
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: "14px 20px 18px", display: "flex", flexDirection: "column", gap: 14 }}>
          {strictOfflineMode ? (
            <div
              data-testid="feedback-offline-notice"
              style={{ fontSize: 13.5, lineHeight: 1.7, color: "#374151" }}
            >
              <div style={{ fontWeight: "var(--fw-semibold)", color: "#111827", marginBottom: 4 }}>
                已开启严格纯离线模式，暂时不能提交反馈
              </div>
              提交反馈需要联网，所以现在不会发送任何内容。想反馈的话，请先在「设置 →
              安全与数据」关闭该模式，提交后可以再打开。
            </div>
          ) : (
            <>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: "#6b7280" }}>
            如果您在使用过程中遇到任何问题，请随时反馈给我们，默认当天会处理。您的反馈将帮助我们不断改进和优化产品。
          </p>

          <textarea
            ref={textareaRef}
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              if (error) setError("");
            }}
            placeholder="请描述您遇到的问题、复现步骤或改进建议..."
            rows={5}
            maxLength={5000}
            style={{
              width: "100%",
              boxSizing: "border-box",
              resize: "vertical",
              minHeight: 108,
              padding: "10px 12px",
              fontSize: 13.5,
              lineHeight: 1.6,
              color: "#111827",
              background: "#ffffff",
              border: "1.5px solid #22c55e",
              borderRadius: 10,
              outline: "none",
              fontFamily: "inherit",
            }}
          />
          <div
            data-testid="feedback-example-privacy-hint"
            style={{
              marginTop: -6,
              fontSize: 11.5,
              lineHeight: 1.5,
              color: "#9a3412",
              background: "#fff7ed",
              border: "1px solid #fed7aa",
              borderRadius: 7,
              padding: "6px 10px",
            }}
          >
            反馈识别盲区时，建议用虚构或公开示例（如“某镇卫生院”“某口腔诊所”），切勿粘贴真实人名、单位或涉密原文。
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <input
              type="text"
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              placeholder="联系方式（选填，微信或邮箱，填一次后续自动记住）"
              maxLength={120}
              style={{
                width: "100%",
                boxSizing: "border-box",
                height: 36,
                padding: "0 12px",
                fontSize: 13,
                color: "#111827",
                background: "#f9fafb",
                border: "1px solid #e5e7eb",
                borderRadius: 8,
                outline: "none",
                fontFamily: "inherit",
              }}
            />
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: 11.5,
                color: "#6b7280",
                paddingLeft: 2,
              }}
            >
              <span>
                {hasSavedContact && contact.trim()
                  ? "已自动填入上次保存的联系方式，可直接修改或清空"
                  : "选填：填写一次后本机将自动记住，下次反馈无需重复填写"}
              </span>
              {contact.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    setContact("");
                    setHasSavedContact(false);
                    saveContact("");
                  }}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "#6b7280",
                    fontSize: 11.5,
                    cursor: "pointer",
                    padding: "0 2px",
                    textDecoration: "underline",
                  }}
                >
                  清空
                </button>
              )}
            </div>
          </div>

          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                marginBottom: 8,
              }}
            >
              <div style={{ fontSize: 13, fontWeight: "var(--fw-medium)", color: "#374151" }}>
                屏幕截图（选填，最多 {MAX_SCREENSHOTS} 张）：
              </div>
              <button
                type="button"
                data-testid="feedback-capture-btn"
                disabled={capturing || submitting || screenshots.length >= MAX_SCREENSHOTS}
                onClick={() => void handleCaptureWindow()}
                style={{
                  height: 28,
                  padding: "0 10px",
                  borderRadius: 7,
                  border: "1px solid #d1d5db",
                  background:
                    capturing || submitting || screenshots.length >= MAX_SCREENSHOTS
                      ? "#f3f4f6"
                      : "#ffffff",
                  color:
                    capturing || submitting || screenshots.length >= MAX_SCREENSHOTS
                      ? "#9ca3af"
                      : "#374151",
                  fontSize: 12,
                  fontWeight: "var(--fw-medium)",
                  cursor:
                    capturing || submitting || screenshots.length >= MAX_SCREENSHOTS
                      ? "not-allowed"
                      : "pointer",
                  flexShrink: 0,
                }}
              >
                {capturing ? "截图中..." : "添加当前窗口截图"}
              </button>
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {screenshots.map((src, idx) => (
                <div
                  key={idx}
                  style={{
                    position: "relative",
                    width: 112,
                    height: 88,
                    borderRadius: 10,
                    border: "1px solid #e5e7eb",
                    overflow: "hidden",
                    background: "#f8fafc",
                    flexShrink: 0,
                  }}
                >
                  <img
                    src={src}
                    alt={`截图 ${idx + 1}`}
                    onClick={() => setZoomSrc(src)}
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "cover",
                      cursor: "zoom-in",
                      display: "block",
                    }}
                  />
                  <button
                    type="button"
                    aria-label="移除截图"
                    onClick={() => setScreenshots((prev) => prev.filter((_, i) => i !== idx))}
                    style={{
                      position: "absolute",
                      top: 4,
                      right: 4,
                      width: 20,
                      height: 20,
                      borderRadius: "50%",
                      border: "none",
                      background: "rgba(17, 24, 39, 0.72)",
                      color: "#ffffff",
                      fontSize: 12,
                      lineHeight: 1,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}

              {screenshots.length < MAX_SCREENSHOTS && (
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    if (e.dataTransfer.files?.length) {
                      void addImageFiles(e.dataTransfer.files);
                    }
                  }}
                  style={{
                    width: 120,
                    height: 88,
                    borderRadius: 10,
                    border: `1.5px dashed ${dragOver ? "#22c55e" : "#d1d5db"}`,
                    background: dragOver ? "#f0fdf4" : "#fafafa",
                    color: "#9ca3af",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    textAlign: "center",
                    padding: "6px 8px",
                    boxSizing: "border-box",
                    cursor: "pointer",
                    fontSize: 11,
                    lineHeight: 1.35,
                  }}
                >
                  <span style={{ fontSize: 18, lineHeight: 1, marginBottom: 4 }}>+</span>
                  <span>点击添加，或拖拽/粘贴图片</span>
                </div>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files?.length) {
                  void addImageFiles(e.target.files);
                }
                e.target.value = "";
              }}
            />
            <div
              data-testid="feedback-privacy-hint"
              style={{ marginTop: 8, fontSize: 12, lineHeight: 1.55, color: "#b45309" }}
            >
              请勿上传包含未脱敏聊天记录的截图，避免泄露个人或他人隐私。
            </div>
            {screenshots.length > 0 && (
              <div
                data-testid="feedback-screenshot-hint"
                style={{ marginTop: 4, fontSize: 12, lineHeight: 1.55, color: "#92400e" }}
              >
                已添加的截图会随反馈一并发送，提交前请点开检查，不想发送可点 × 移除。
              </div>
            )}
          </div>

          {error && (
            <div style={{ fontSize: 12.5, color: "#dc2626", marginTop: -4 }}>{error}</div>
          )}
            </>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 10,
            padding: "12px 20px 16px",
            borderTop: "1px solid #f0f1f5",
          }}
        >
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            style={{
              height: 34,
              padding: "0 18px",
              borderRadius: 8,
              border: "none",
              background: "#f3f4f6",
              color: "#374151",
              fontSize: 13.5,
              fontWeight: "var(--fw-medium)",
              cursor: submitting ? "default" : "pointer",
            }}
          >
            取消
          </button>
          {strictOfflineMode ? (
            <button
              type="button"
              data-testid="feedback-open-security"
              onClick={onOpenSecuritySettings}
              style={{
                height: 34,
                padding: "0 18px",
                borderRadius: 8,
                border: "none",
                background: "#16a34a",
                color: "#ffffff",
                fontSize: 13.5,
                fontWeight: "var(--fw-medium)",
                cursor: "pointer",
              }}
            >
              去设置
            </button>
          ) : (
          <button
            type="button"
            disabled={submitting || !content.trim()}
            onClick={() => void handleSubmit()}
            style={{
              height: 34,
              padding: "0 18px",
              borderRadius: 8,
              border: "none",
              background: submitting || !content.trim() ? "#e5e7eb" : "#16a34a",
              color: submitting || !content.trim() ? "#9ca3af" : "#ffffff",
              fontSize: 13.5,
              fontWeight: "var(--fw-medium)",
              cursor: submitting || !content.trim() ? "not-allowed" : "pointer",
            }}
          >
            {submitting ? "提交中..." : "提交"}
          </button>
          )}
        </div>
      </div>

      {zoomSrc && (
        <div
          {...zoomBackdropDismiss}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 10000,
            background: "rgba(0, 0, 0, 0.85)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
            cursor: "zoom-out",
          }}
        >
          <img
            src={zoomSrc}
            alt="截图大图预览"
            style={{
              maxWidth: "94vw",
              maxHeight: "90vh",
              borderRadius: 8,
              boxShadow: "0 12px 40px rgba(0,0,0,0.5)",
            }}
          />
        </div>
      )}
    </div>
  );
};
