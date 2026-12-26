import React, { useCallback, useEffect, useRef, useState } from "react";
import { domToJpeg } from "modern-screenshot";
import {
  FEEDBACK_DOC_EXTENSIONS,
  inspectFeedbackFilesApi,
  isTauriRuntime,
  pickFeedbackDocumentsApi,
} from "../api";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { FeedbackAttachmentInput, FeedbackSubmission, InspectedFeedbackFile } from "../types";

const CONTACT_STORAGE_KEY = "wuming_feedback_contact";
const MAX_SCREENSHOTS = 3;
const MAX_DOCUMENTS = 2;
const MAX_DOC_BYTES = 10 * 1024 * 1024;
const MAX_DOCS_TOTAL_BYTES = 20 * 1024 * 1024;
const ALLOWED_DOC_EXT_SET = new Set<string>(FEEDBACK_DOC_EXTENSIONS);
const DOC_ACCEPT_ATTR = FEEDBACK_DOC_EXTENSIONS.map((e) => `.${e}`).join(",");

interface SelectedFeedbackDoc extends FeedbackAttachmentInput {
  id: string;
  ext: string;
}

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

function extractFileExt(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) return "";
  return name.slice(idx + 1).trim().toLowerCase();
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function extBadgeStyle(ext: string): React.CSSProperties {
  if (ext === "docx" || ext === "doc" || ext === "wps") {
    return { background: "#eff6ff", color: "#1d4ed8", border: "1px solid #bfdbfe" };
  }
  if (ext === "xlsx" || ext === "xls" || ext === "et" || ext === "csv") {
    return { background: "#ecfdf5", color: "#047857", border: "1px solid #a7f3d0" };
  }
  if (ext === "pptx" || ext === "ppt" || ext === "dps") {
    return { background: "#fff7ed", color: "#c2410c", border: "1px solid #fed7aa" };
  }
  if (ext === "pdf") {
    return { background: "#fef2f2", color: "#b91c1c", border: "1px solid #fecaca" };
  }
  return { background: "#f3f4f6", color: "#374151", border: "1px solid #d1d5db" };
}

function readFileAsBase64(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => {
      const res = typeof reader.result === "string" ? reader.result : "";
      if (!res) return resolve(null);
      const comma = res.indexOf(",");
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.readAsDataURL(file);
  });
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
  /** 注册桌面端原生拖放接收器，避免弹窗打开时文件误落入背后的脱敏队列。 */
  onRegisterNativeDrop?: (handler: ((paths: string[]) => void) | null) => void;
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

function compressDataUrl(src: string): Promise<string | null> {
  return new Promise((resolve) => {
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
  onRegisterNativeDrop,
}) => {
  const [content, setContent] = useState("");
  const [contact, setContact] = useState("");
  const [hasSavedContact, setHasSavedContact] = useState(false);
  const [screenshots, setScreenshots] = useState<string[]>([]);
  const [documents, setDocuments] = useState<SelectedFeedbackDoc[]>([]);
  const [docPrivacyConfirmed, setDocPrivacyConfirmed] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [docDragOver, setDocDragOver] = useState(false);
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const openRef = useRef(open);
  openRef.current = open;
  const documentsRef = useRef(documents);
  documentsRef.current = documents;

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
      setDocuments([]);
      setDocPrivacyConfirmed(false);
      setDragOver(false);
      setDocDragOver(false);
      const focusTimer = window.setTimeout(() => textareaRef.current?.focus(), 60);
      return () => window.clearTimeout(focusTimer);
    }
  }, [open, initialScreenshots]);

  const addImageFiles = useCallback(async (files: FileList | File[]) => {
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
  }, []);

  const validateAndAppendDocs = useCallback((candidates: SelectedFeedbackDoc[]) => {
    if (candidates.length === 0) return;
    const next = [...documentsRef.current];
    let firstError = "";
    let totalBytes = next.reduce((sum, item) => sum + item.size, 0);

    for (const cand of candidates) {
      if (cand.ext === "wmap") {
        firstError ||= "为保护您的数据安全，反馈禁止上传 .wmap 还原钥匙文件";
        continue;
      }
      if (!cand.ext || !ALLOWED_DOC_EXT_SET.has(cand.ext)) {
        firstError ||= `暂不支持上传 .${cand.ext || "未知"} 文件，仅支持办公文档与纯文本（docx/doc/wps/xlsx/xls/et/pptx/ppt/dps/pdf/csv/txt/md）`;
        continue;
      }
      if (cand.size <= 0) {
        firstError ||= `文档「${cand.name}」内容为空，无法上传`;
        continue;
      }
      if (cand.size > MAX_DOC_BYTES) {
        firstError ||= `文档「${cand.name}」大小为 ${formatFileSize(cand.size)}，超过单文件 10MB 上限，请裁剪为最小复现样例后再上传`;
        continue;
      }
      if (next.length >= MAX_DOCUMENTS) {
        firstError ||= `最多附带 ${MAX_DOCUMENTS} 个相关文档，请先移除已有文档再添加`;
        break;
      }
      if (totalBytes + cand.size > MAX_DOCS_TOTAL_BYTES) {
        firstError ||= "相关文档总大小超过 20MB 上限，请精简后再上传";
        continue;
      }
      if (
        next.some(
          (existing) =>
            (cand.path && existing.path === cand.path) ||
            (existing.name === cand.name && existing.size === cand.size)
        )
      ) {
        firstError ||= `已添加同名文档「${cand.name}」`;
        continue;
      }
      next.push(cand);
      totalBytes += cand.size;
    }

    setDocuments(next);
    setError(firstError);
  }, []);

  const addBrowserDocFiles = useCallback(
    async (files: FileList | File[]) => {
      const arr = Array.from(files);
      if (arr.length === 0) return;
      const prepared: SelectedFeedbackDoc[] = [];
      for (const file of arr) {
        const ext = extractFileExt(file.name);
        // 先构造候选；只有合法且未超限时才读取 Base64，避免大文件卡顿
        if (ext === "wmap" || !ALLOWED_DOC_EXT_SET.has(ext) || file.size <= 0 || file.size > MAX_DOC_BYTES) {
          prepared.push({
            id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: file.name,
            ext,
            size: file.size,
          });
          continue;
        }
        const bytesBase64 = await readFileAsBase64(file);
        if (!bytesBase64) {
          setError(`读取文档「${file.name}」失败，请重试`);
          continue;
        }
        prepared.push({
          id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name: file.name,
          ext,
          size: file.size,
          bytesBase64,
        });
      }
      validateAndAppendDocs(prepared);
    },
    [validateAndAppendDocs]
  );

  const handleInspectedNativeFiles = useCallback(
    async (inspected: InspectedFeedbackFile[]) => {
      if (!openRef.current || inspected.length === 0) return;
      const imageCandidates = inspected.filter((f) => f.isImage);
      const docCandidates = inspected.filter((f) => !f.isImage);

      if (imageCandidates.length > 0) {
        const encoded: string[] = [];
        for (const img of imageCandidates) {
          if (img.imageDataUrl) {
            const compressed = await compressDataUrl(img.imageDataUrl);
            if (compressed) encoded.push(compressed);
          }
        }
        if (encoded.length > 0) {
          setScreenshots((prev) => [...prev, ...encoded].slice(0, MAX_SCREENSHOTS));
        }
      }

      if (docCandidates.length > 0) {
        validateAndAppendDocs(
          docCandidates.map((d) => ({
            id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: d.name,
            ext: d.ext,
            size: d.size,
            path: d.path,
          }))
        );
      }
    },
    [validateAndAppendDocs]
  );

  const handlePickDocuments = async () => {
    if (submitting || documents.length >= MAX_DOCUMENTS) return;
    if (isTauriRuntime()) {
      try {
        const picked = await pickFeedbackDocumentsApi();
        if (picked.length > 0) {
          await handleInspectedNativeFiles(picked);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err || "选择文档失败"));
      }
    } else {
      docInputRef.current?.click();
    }
  };

  // 注册 Tauri 原生拖放接收器，避免反馈弹窗打开时拖入文件误落入背后的脱敏队列
  useEffect(() => {
    if (!onRegisterNativeDrop) return;
    if (!open || strictOfflineMode) {
      onRegisterNativeDrop(null);
      return;
    }
    const handler = (paths: string[]) => {
      if (!openRef.current || paths.length === 0) return;
      void inspectFeedbackFilesApi(paths)
        .then((inspected) => handleInspectedNativeFiles(inspected))
        .catch(() => setError("读取拖入文件失败，请点击选择文件"));
    };
    onRegisterNativeDrop(handler);
    return () => onRegisterNativeDrop(null);
  }, [open, strictOfflineMode, onRegisterNativeDrop, handleInspectedNativeFiles]);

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
  }, [open, zoomSrc, submitting, strictOfflineMode, onClose, addImageFiles]);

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

  const handleRemoveDoc = (id: string) => {
    setDocuments((prev) => {
      const next = prev.filter((d) => d.id !== id);
      if (next.length === 0) {
        setDocPrivacyConfirmed(false);
      }
      return next;
    });
    setError("");
  };

  const handleMixedBrowserDrop = (files: FileList | File[]) => {
    const arr = Array.from(files);
    const images = arr.filter((f) => f.type.startsWith("image/"));
    const nonImages = arr.filter((f) => !f.type.startsWith("image/"));
    if (images.length > 0) {
      void addImageFiles(images);
    }
    if (nonImages.length > 0) {
      void addBrowserDocFiles(nonImages);
    }
  };

  const handleSubmit = async () => {
    const trimmed = content.trim();
    if (!trimmed) {
      setError("请填写您遇到的问题或建议");
      textareaRef.current?.focus();
      return;
    }
    if (documents.length > 0 && !docPrivacyConfirmed) {
      setError("请先勾选相关文档隐私安全确认后再提交");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const env = detectPlatformInfo();
      const trimmedContact = contact.trim();
      const attachmentsPayload: FeedbackAttachmentInput[] = documents.map((d) => ({
        name: d.name,
        size: d.size,
        ...(d.path ? { path: d.path } : {}),
        ...(d.bytesBase64 ? { bytesBase64: d.bytesBase64 } : {}),
      }));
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
        ...(attachmentsPayload.length > 0 ? { attachments: attachmentsPayload } : {}),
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

  const needsPrivacyConfirm = documents.length > 0 && !docPrivacyConfirmed;
  const submitDisabled = submitting || !content.trim() || needsPrivacyConfirm;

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
        padding: 16,
      }}
      {...backdropDismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="wuming-feedback-title"
        onDragOver={(e) => {
          if (strictOfflineMode) return;
          e.preventDefault();
          e.stopPropagation();
        }}
        onDrop={(e) => {
          if (strictOfflineMode) return;
          e.preventDefault();
          e.stopPropagation();
          setDragOver(false);
          setDocDragOver(false);
          if (e.dataTransfer.files?.length) {
            handleMixedBrowserDrop(e.dataTransfer.files);
          }
        }}
        style={{
          width: "100%",
          maxWidth: 520,
          maxHeight: "calc(100vh - 32px)",
          display: "flex",
          flexDirection: "column",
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
            padding: "14px 20px 11px",
            borderBottom: "1px solid #f0f1f5",
            flexShrink: 0,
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
        <div
          style={{
            padding: "13px 20px 16px",
            display: "flex",
            flexDirection: "column",
            gap: 12,
            overflowY: "auto",
            flex: 1,
            minHeight: 0,
          }}
        >
          {strictOfflineMode ? (
            <div
              data-testid="feedback-offline-notice"
              style={{ fontSize: 13.5, lineHeight: 1.7, color: "#374151" }}
            >
              <div style={{ fontWeight: "var(--fw-semibold)", color: "#111827", marginBottom: 4 }}>
                已开启严格纯离线模式，暂时不能提交反馈
              </div>
              提交反馈（含截图与相关文档）需要联网，所以现在不会发送任何内容。想反馈的话，请先在「设置
              → 安全与数据」关闭该模式，提交后可以再打开。
            </div>
          ) : (
            <>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: "#6b7280" }}>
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
                rows={4}
                maxLength={5000}
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  resize: "vertical",
                  minHeight: 88,
                  padding: "9px 12px",
                  fontSize: 13.5,
                  lineHeight: 1.55,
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
                  marginTop: -5,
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

              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <input
                  type="text"
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder="联系方式（选填，微信或邮箱，填一次后续自动记住）"
                  maxLength={120}
                  style={{
                    width: "100%",
                    boxSizing: "border-box",
                    height: 35,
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

              {/* 屏幕截图区 */}
              <div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    marginBottom: 7,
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
                      height: 27,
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
                        width: 108,
                        height: 80,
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
                        e.stopPropagation();
                        setDragOver(true);
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setDragOver(false);
                        if (e.dataTransfer.files?.length) {
                          handleMixedBrowserDrop(e.dataTransfer.files);
                        }
                      }}
                      style={{
                        width: 118,
                        height: 80,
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
                      <span style={{ fontSize: 17, lineHeight: 1, marginBottom: 3 }}>+</span>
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
                  style={{ marginTop: 6, fontSize: 11.5, lineHeight: 1.5, color: "#b45309" }}
                >
                  请勿上传包含未脱敏文档原文或真实隐私的截图，避免泄露个人或他人隐私。
                </div>
                {screenshots.length > 0 && (
                  <div
                    data-testid="feedback-screenshot-hint"
                    style={{ marginTop: 3, fontSize: 11.5, lineHeight: 1.5, color: "#92400e" }}
                  >
                    已添加的截图会随反馈一并发送，提交前请点开检查，不想发送可点 × 移除。
                  </div>
                )}
              </div>

              {/* 相关文档区（方案 B：未选时折为单行轻入口，选入或拖入后自动展开 + 条件必选隐私确认） */}
              <div>
                <input
                  ref={docInputRef}
                  data-testid="feedback-doc-input"
                  type="file"
                  accept={DOC_ACCEPT_ATTR}
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void addBrowserDocFiles(e.target.files);
                    }
                    e.target.value = "";
                  }}
                />

                {documents.length === 0 ? (
                  <>
                    <button
                      type="button"
                      data-testid="feedback-doc-add-bar"
                      disabled={submitting}
                      onClick={() => void handlePickDocuments()}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setDocDragOver(true);
                      }}
                      onDragLeave={() => setDocDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setDocDragOver(false);
                        if (e.dataTransfer.files?.length) {
                          handleMixedBrowserDrop(e.dataTransfer.files);
                        }
                      }}
                      style={{
                        width: "100%",
                        boxSizing: "border-box",
                        border: `1px dashed ${docDragOver ? "#22c55e" : "#d1d5db"}`,
                        borderRadius: 10,
                        background: docDragOver ? "#f0fdf4" : "#fafafa",
                        padding: "8px 12px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        cursor: submitting ? "not-allowed" : "pointer",
                        textAlign: "left",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 16,
                            fontWeight: 600,
                            color: "#16a34a",
                            lineHeight: 1,
                            flexShrink: 0,
                          }}
                        >
                          +
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: "var(--fw-medium)",
                              color: "#374151",
                            }}
                          >
                            添加相关文档（选填）
                          </div>
                          <div style={{ fontSize: 11, color: "#6b7280", lineHeight: 1.4 }}>
                            支持 Word / Excel / PPT / WPS / PDF / 文本 · 最多 {MAX_DOCUMENTS} 个 ·
                            单个 ≤ 10MB
                          </div>
                        </div>
                      </div>
                      <span
                        style={{
                          height: 25,
                          padding: "0 9px",
                          borderRadius: 6,
                          border: "1px solid #d1d5db",
                          background: "#ffffff",
                          color: "#374151",
                          fontSize: 11.5,
                          display: "inline-flex",
                          alignItems: "center",
                          flexShrink: 0,
                        }}
                      >
                        选择文件
                      </span>
                    </button>
                    <div
                      data-testid="feedback-doc-subtle-hint"
                      style={{ marginTop: 5, fontSize: 11.5, lineHeight: 1.5, color: "#6b7280" }}
                    >
                      文档仅用于本次问题排查并在处理后清理；请勿上传涉密文件、未脱敏真实隐私或{" "}
                      <code>.wmap</code> 还原钥匙。
                    </div>
                  </>
                ) : (
                  <>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginBottom: 7,
                      }}
                    >
                      <div style={{ fontSize: 13, fontWeight: "var(--fw-medium)", color: "#374151" }}>
                        相关文档（选填，已选 {documents.length}/{MAX_DOCUMENTS}）：
                      </div>
                      <button
                        type="button"
                        data-testid="feedback-doc-add-more-btn"
                        disabled={submitting || documents.length >= MAX_DOCUMENTS}
                        onClick={() => void handlePickDocuments()}
                        style={{
                          height: 26,
                          padding: "0 10px",
                          borderRadius: 7,
                          border: "1px solid #d1d5db",
                          background:
                            submitting || documents.length >= MAX_DOCUMENTS ? "#f3f4f6" : "#ffffff",
                          color:
                            submitting || documents.length >= MAX_DOCUMENTS ? "#9ca3af" : "#374151",
                          fontSize: 12,
                          cursor:
                            submitting || documents.length >= MAX_DOCUMENTS
                              ? "not-allowed"
                              : "pointer",
                          flexShrink: 0,
                        }}
                      >
                        + 继续添加
                      </button>
                    </div>

                    <div
                      data-testid="feedback-doc-list"
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setDocDragOver(true);
                      }}
                      onDragLeave={() => setDocDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setDocDragOver(false);
                        if (e.dataTransfer.files?.length) {
                          handleMixedBrowserDrop(e.dataTransfer.files);
                        }
                      }}
                      style={{
                        border: `1px solid ${docDragOver ? "#22c55e" : "#e5e7eb"}`,
                        borderRadius: 10,
                        background: docDragOver ? "#f0fdf4" : "#fafafa",
                        padding: "8px 10px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      {documents.map((doc) => (
                        <div
                          key={doc.id}
                          data-testid="feedback-doc-item"
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            padding: "6px 8px",
                            borderRadius: 8,
                            background: "#ffffff",
                            border: "1px solid #e5e7eb",
                          }}
                        >
                          <span
                            style={{
                              minWidth: 42,
                              height: 22,
                              padding: "0 6px",
                              borderRadius: 5,
                              fontSize: 10.5,
                              fontWeight: 700,
                              fontFamily: "var(--font-mono)",
                              textTransform: "uppercase",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                              ...extBadgeStyle(doc.ext),
                            }}
                          >
                            .{doc.ext}
                          </span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              title={doc.name}
                              style={{
                                fontSize: 12.5,
                                fontWeight: "var(--fw-medium)",
                                color: "#111827",
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              {doc.name}
                            </div>
                            <div style={{ fontSize: 11, color: "#6b7280" }}>
                              {formatFileSize(doc.size)} · 仅用于本次问题排查
                            </div>
                          </div>
                          <button
                            type="button"
                            aria-label={`移除文档 ${doc.name}`}
                            disabled={submitting}
                            onClick={() => handleRemoveDoc(doc.id)}
                            style={{
                              width: 22,
                              height: 22,
                              border: "none",
                              background: "transparent",
                              color: "#9ca3af",
                              borderRadius: 6,
                              fontSize: 15,
                              lineHeight: 1,
                              cursor: submitting ? "not-allowed" : "pointer",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                            }}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>

                    {/* 条件触发隐私安全确认卡片 */}
                    <div
                      data-testid="feedback-doc-privacy-card"
                      style={{
                        marginTop: 8,
                        padding: "9px 11px",
                        borderRadius: 9,
                        background: "#fffbeb",
                        border: "1px solid #fde68a",
                        color: "#78350f",
                        fontSize: 11.5,
                        lineHeight: 1.55,
                      }}
                    >
                      <div
                        style={{
                          fontWeight: 600,
                          color: "#92400e",
                          marginBottom: 4,
                        }}
                      >
                        安全与隐私提示（仅用于排查本次问题）
                      </div>
                      <ul style={{ margin: 0, paddingLeft: 16 }}>
                        <li>
                          所附文档<strong>仅用于开发者定位和修复本次问题</strong>
                          ，绝不对外分享或用于训练，处理完成后及时销毁。
                        </li>
                        <li>
                          强烈建议优先上传<strong>已脱敏文档</strong>或
                          <strong>替换真实敏感信息后的最小复现样例</strong>
                          ，切勿上传涉密资料或 <code>.wmap</code> 还原钥匙。
                        </li>
                      </ul>
                      <label
                        style={{
                          marginTop: 7,
                          paddingTop: 7,
                          borderTop: "1px dashed #fcd34d",
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 7,
                          cursor: "pointer",
                          fontWeight: 500,
                          color: "#78350f",
                          userSelect: "none",
                        }}
                      >
                        <input
                          type="checkbox"
                          data-testid="feedback-doc-privacy-checkbox"
                          checked={docPrivacyConfirmed}
                          onChange={(e) => {
                            setDocPrivacyConfirmed(e.target.checked);
                            if (e.target.checked && error) setError("");
                          }}
                          style={{
                            marginTop: 2,
                            accentColor: "#16a34a",
                            width: 14,
                            height: 14,
                            cursor: "pointer",
                            flexShrink: 0,
                          }}
                        />
                        <span>
                          我已检查所附文档，确认不含国家秘密及未授权真实隐私，同意仅用于本次问题排查
                        </span>
                      </label>
                    </div>
                  </>
                )}
              </div>

              {error && (
                <div
                  data-testid="feedback-error"
                  style={{
                    fontSize: 12,
                    color: "#b91c1c",
                    background: "#fef2f2",
                    border: "1px solid #fecaca",
                    borderRadius: 8,
                    padding: "7px 10px",
                    lineHeight: 1.5,
                  }}
                >
                  {error}
                </div>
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
            padding: "11px 20px 14px",
            borderTop: "1px solid #f0f1f5",
            flexShrink: 0,
          }}
        >
          {!strictOfflineMode && needsPrivacyConfirm && (
            <span
              data-testid="feedback-privacy-gate-hint"
              style={{ marginRight: "auto", fontSize: 11.5, color: "#b45309" }}
            >
              请先勾选上方隐私确认
            </span>
          )}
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
              disabled={submitDisabled}
              onClick={() => void handleSubmit()}
              style={{
                height: 34,
                padding: "0 18px",
                borderRadius: 8,
                border: "none",
                background: submitDisabled ? "#e5e7eb" : "#16a34a",
                color: submitDisabled ? "#9ca3af" : "#ffffff",
                fontSize: 13.5,
                fontWeight: "var(--fw-medium)",
                cursor: submitDisabled ? "not-allowed" : "pointer",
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
