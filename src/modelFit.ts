import { HardwareAccelerationInfo, ModelFitAssessment, ModelFitLevel, OfflineModelInfo } from "./types";

/** Mirrors `MIN_SYSTEM_HEADROOM_MB` in `src-tauri/src/redactor/hardware.rs`. */
export const MIN_SYSTEM_HEADROOM_MB = 1536;

export function formatRamGb(mb: number): string {
  const gb = mb / 1024;
  if (gb >= 10) {
    return Number.isInteger(gb) || Math.abs(gb - Math.round(gb)) < 0.08
      ? `${Math.round(gb)} GB`
      : `${gb.toFixed(1)} GB`;
  }
  return `${gb.toFixed(1)} GB`;
}

export function formatDiskSpace(mb: number): string {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB`;
  }
  return `${Math.max(0, Math.round(mb))} MB`;
}

export function formatDeviceProfileSummary(hw: HardwareAccelerationInfo | null): string | null {
  if (!hw) return null;
  const parts: string[] = [];
  if (typeof hw.totalRamMb === "number" && hw.totalRamMb > 0) {
    const avail =
      typeof hw.availableRamMb === "number" && hw.availableRamMb >= 0
        ? `（可用 ${formatRamGb(hw.availableRamMb)}）`
        : "";
    parts.push(`${formatRamGb(hw.totalRamMb)} 内存${avail}`);
  }
  if (typeof hw.cpuCores === "number" && hw.cpuCores > 0) {
    parts.push(`${hw.cpuCores} 核`);
  }
  if (typeof hw.availableDiskMb === "number" && hw.availableDiskMb >= 0) {
    parts.push(`磁盘可用 ${formatDiskSpace(hw.availableDiskMb)}`);
  }
  if (parts.length === 0) return null;
  return `本机：${parts.join(" · ")} · 已按配置标记推荐`;
}

export function modelFitRank(level: ModelFitLevel): number {
  switch (level) {
    case "recommended":
      return 0;
    case "compatible":
      return 1;
    case "not_recommended":
      return 2;
    case "insufficient_disk":
      return 3;
  }
}

/**
 * Evaluate how well a model fits the host's hardware, considering other concurrently enabled models.
 * Mirrors `evaluate_model_fit` in `src-tauri/src/redactor/hardware.rs`.
 */
export function evaluateModelFit(
  hw: HardwareAccelerationInfo | null,
  model: OfflineModelInfo,
  activeOtherRamMb: number
): ModelFitAssessment {
  if (model.id === "astrlink" || model.ramMb <= 0) {
    return {
      level: "recommended",
      label: "始终流畅",
      reason: "零额外内存占用，任何电脑均可即开即用",
    };
  }

  if (!hw) {
    return {
      level: "compatible",
      label: "可用",
      reason: "正在检测本机配置，请按实际运行体验选用",
    };
  }

  if (!model.installed && typeof model.expectedBytes === "number" && model.expectedBytes > 0) {
    if (typeof hw.availableDiskMb === "number" && hw.availableDiskMb >= 0) {
      const requiredMb = Math.max(1, Math.ceil((model.expectedBytes * 1.5) / (1024 * 1024)));
      if (hw.availableDiskMb < requiredMb) {
        return {
          level: "insufficient_disk",
          label: "空间不足",
          reason: `模型目录剩余磁盘约 ${Math.round(hw.availableDiskMb)} MB，下载与解压至少需要约 ${requiredMb} MB`,
        };
      }
    }
  }

  const totalRam = typeof hw.totalRamMb === "number" && hw.totalRamMb > 0 ? hw.totalRamMb : null;
  if (totalRam === null) {
    return {
      level: "compatible",
      label: "可用",
      reason: "未能获取本机内存容量，请按实际运行体验选用",
    };
  }

  const projectedRam = model.ramMb + Math.max(0, activeOtherRamMb);
  const isRamTight =
    typeof hw.availableRamMb === "number" &&
    hw.availableRamMb >= 0 &&
    hw.availableRamMb < projectedRam + MIN_SYSTEM_HEADROOM_MB;
  const isAppleSilicon = hw.os === "macos" && hw.arch === "aarch64";
  const isLowCores = typeof hw.cpuCores === "number" && hw.cpuCores > 0 && hw.cpuCores <= 4 && !isAppleSilicon;

  if (totalRam <= 8192) {
    if (model.ramMb >= 350) {
      return {
        level: "not_recommended",
        label: "暂不推荐",
        reason: "8 GB 及以下内存运行该模型易卡顿，建议优先选择更轻的型号",
      };
    }
    if (isRamTight) {
      return {
        level: "not_recommended",
        label: "暂不推荐",
        reason: "当前可用内存偏紧，启用后可能影响其他办公软件流畅度",
      };
    }
    if (model.ramMb >= 180) {
      return {
        level: "compatible",
        label: "可用 · 略慢",
        reason: "可在 8 GB 内存下运行，处理长文档时耗时可能略长",
      };
    }
    return {
      level: "recommended",
      label: "推荐本机",
      reason: "体积与内存占用适中，适合当前电脑日常使用",
    };
  }

  if (totalRam <= 16384) {
    if (isRamTight) {
      return {
        level: "not_recommended",
        label: "暂不推荐",
        reason: "当前可用内存偏紧，建议关闭部分后台程序后再启用",
      };
    }
    if (model.ramMb >= 500) {
      return {
        level: "compatible",
        label: "可用 · 略慢",
        reason: "16 GB 内存可运行，但占用偏高，建议单独启用",
      };
    }
    if (isLowCores && model.ramMb >= 200) {
      return {
        level: "compatible",
        label: "可用 · 略慢",
        reason: "CPU 核心数较少，批量处理长文档时耗时可能稍长",
      };
    }
    return {
      level: "recommended",
      label: "推荐本机",
      reason: "适合本机配置，推荐优先使用",
    };
  }

  if (isRamTight) {
    return {
      level: "not_recommended",
      label: "暂不推荐",
      reason: "当前可用内存偏紧，建议先释放部分内存后再启用",
    };
  }

  return {
    level: "recommended",
    label: "推荐本机",
    reason: "本机配置充裕，可流畅运行",
  };
}
