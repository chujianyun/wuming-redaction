import type { DropEffectStyle } from "../types";

export interface DropEffectOption {
  id: DropEffectStyle;
  name: string;
  mood: string;
  duration: string;
  desc: string;
  recommended?: boolean;
  featured?: boolean;
}

export const DEFAULT_DROP_EFFECT_STYLE: DropEffectStyle = "redact-swipe";

/** Curated top-4 redaction-themed styles displayed prominently in Settings. */
export const FEATURED_DROP_EFFECT_IDS: readonly DropEffectStyle[] = [
  "redact-swipe",
  "ink-stamp",
  "vault-shield",
  "mechanical-caps",
] as const;

/** Ordered from most domain-fitting (redaction & local security) to universal tactile/playful styles. */
export const DROP_EFFECT_OPTIONS: readonly DropEffectOption[] = [
  {
    id: "redact-swipe",
    name: "脱敏划抹",
    mood: "推荐默认",
    duration: "800ms",
    desc: "三条墨条左→右滑抹，浮现〔人〕〔单〕〔金〕占位符，原件无损",
    recommended: true,
    featured: true,
  },
  {
    id: "ink-stamp",
    name: "墨迹盖章",
    mood: "受理仪式",
    duration: "780ms",
    desc: "回弹落印「已受理」印章 + 微墨点扩散，契合脱敏仪式感",
    featured: true,
  },
  {
    id: "vault-shield",
    name: "护盾落锁",
    mood: "安全落锁",
    duration: "840ms",
    desc: "双层精密圆环反向旋转落锁，点亮对勾护盾与安心光圈",
    featured: true,
  },
  {
    id: "mechanical-caps",
    name: "机械键帽",
    mood: "极客彩蛋",
    duration: "900ms",
    desc: "纸墨键帽（人/单/金/密/⌘）抛物线弹跳落地",
    featured: true,
  },
  {
    id: "privacy-scan",
    name: "激光扫描",
    mood: "科技安心",
    duration: "820ms",
    desc: "扫描光束自上而下掠过，命中点亮起靶环与翠绿确认点",
  },
  {
    id: "ink-ripple",
    name: "墨韵涟漪",
    mood: "治愈耐看",
    duration: "860ms",
    desc: "墨滴轻落弹起微水珠，荡开 3 圈自然阻尼同心涟漪",
  },
  {
    id: "magnetic-vortex",
    name: "磁吸引力波",
    mood: "物理丝滑",
    duration: "760ms",
    desc: "粒子旋入投放区中心，激起克制扩散波纹",
  },
  {
    id: "bubble-pop",
    name: "捏泡泡纸",
    mood: "经典解压",
    duration: "800ms",
    desc: "悬停鼓起气泡格，松手连锁啵啵爆裂圈",
  },
  {
    id: "paper-confetti",
    name: "折纸轻礼花",
    mood: "轻盈欢快",
    duration: "880ms",
    desc: "低饱和度品牌色折纸片翻面飘散，克制不花哨",
  },
] as const;

export const FEATURED_DROP_EFFECT_OPTIONS: readonly DropEffectOption[] =
  DROP_EFFECT_OPTIONS.filter((o) => o.featured);

export const MORE_DROP_EFFECT_OPTIONS: readonly DropEffectOption[] =
  DROP_EFFECT_OPTIONS.filter((o) => !o.featured);

export function isMoreDropEffectStyle(style: DropEffectStyle): boolean {
  return MORE_DROP_EFFECT_OPTIONS.some((o) => o.id === style);
}

const VALID_STYLE_IDS = new Set<string>(DROP_EFFECT_OPTIONS.map((o) => o.id));

export function normalizeDropEffectStyle(val: unknown): DropEffectStyle {
  if (typeof val === "string" && VALID_STYLE_IDS.has(val)) {
    return val as DropEffectStyle;
  }
  return DEFAULT_DROP_EFFECT_STYLE;
}

export function getDropEffectOption(style: DropEffectStyle): DropEffectOption {
  return DROP_EFFECT_OPTIONS.find((o) => o.id === style) ?? DROP_EFFECT_OPTIONS[0];
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function resolveIsDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

interface Palette {
  dark: boolean;
  accent: string;
  ink: string;
  inkSub: string;
  paper: string;
  paperBorder: string;
  green: string;
  amber: string;
  red: string;
  stamp: string;
  bubbleStroke: string;
  bubbleFill: string;
  bubbleShine: string;
}

function getPalette(): Palette {
  const dark = resolveIsDarkTheme();
  return dark
    ? {
        dark,
        accent: "#5b8ef5",
        ink: "#ededf1",
        inkSub: "#9ca3af",
        paper: "#23232a",
        paperBorder: "#454754",
        green: "#5ec486",
        amber: "#f0b45a",
        red: "#f07167",
        stamp: "#5b8ef5",
        bubbleStroke: "rgba(156, 188, 255, 0.65)",
        bubbleFill: "rgba(91, 142, 245, 0.18)",
        bubbleShine: "rgba(255, 255, 255, 0.55)",
      }
    : {
        dark,
        accent: "#1f5fd6",
        ink: "#181a1f",
        inkSub: "#6b7280",
        paper: "#ffffff",
        paperBorder: "#cbd2df",
        green: "#156f44",
        amber: "#c98a00",
        red: "#b42318",
        stamp: "#1f5fd6",
        bubbleStroke: "rgba(31, 95, 214, 0.55)",
        bubbleFill: "rgba(31, 95, 214, 0.10)",
        bubbleShine: "rgba(255, 255, 255, 0.85)",
      };
}

// Lazy Web Audio API synthesizer for subtle optional feedback (default OFF).
let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(enabled: boolean): AudioContext | null {
  if (!enabled || prefersReducedMotion() || typeof window === "undefined") {
    return null;
  }
  try {
    if (!sharedAudioCtx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      sharedAudioCtx = new AC();
    }
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume().catch(() => undefined);
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function playDropEffectSound(style: DropEffectStyle, count: number, enabled: boolean): void {
  const ctx = getAudioContext(enabled);
  if (!ctx) return;
  const now = ctx.currentTime;
  try {
    if (style === "redact-swipe") {
      const len = Math.floor(ctx.sampleRate * 0.14);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i += 1) {
        const env = Math.sin((i / len) * Math.PI);
        data[i] = (Math.random() * 2 - 1) * env * 0.45;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(900, now);
      filter.frequency.exponentialRampToValueAtTime(2400, now + 0.13);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      src.connect(filter).connect(gain).connect(ctx.destination);
      src.start(now);
    } else if (style === "vault-shield") {
      [0, 0.085].forEach((offset, idx) => {
        const t = now + offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(idx === 0 ? 320 : 210, t);
        osc.frequency.exponentialRampToValueAtTime(idx === 0 ? 110 : 72, t + 0.045);
        gain.gain.setValueAtTime(idx === 0 ? 0.14 : 0.18, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.06);
      });
    } else if (style === "privacy-scan") {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(480, now);
      osc.frequency.exponentialRampToValueAtTime(960, now + 0.18);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.07, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.24);
      const ping = ctx.createOscillator();
      const pg = ctx.createGain();
      ping.type = "triangle";
      ping.frequency.setValueAtTime(1174.66, now + 0.16);
      pg.gain.setValueAtTime(0.06, now + 0.16);
      pg.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      ping.connect(pg).connect(ctx.destination);
      ping.start(now + 0.16);
      ping.stop(now + 0.36);
    } else if (style === "ink-stamp") {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(175, now);
      osc.frequency.exponentialRampToValueAtTime(52, now + 0.095);
      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.13);
    } else if (style === "ink-ripple") {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(690, now + 0.12);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.25);
    } else if (style === "magnetic-vortex") {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(520, now + 0.16);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.09, now + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.24);
    } else if (style === "bubble-pop") {
      const pops = Math.min(4, Math.max(2, count > 1 ? 4 : 2));
      for (let i = 0; i < pops; i += 1) {
        const t = now + i * 0.055;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        const base = 360 + i * 85 + Math.random() * 40;
        osc.frequency.setValueAtTime(base, t);
        osc.frequency.exponentialRampToValueAtTime(base * 2.1, t + 0.042);
        gain.gain.setValueAtTime(0.11, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.055);
      }
    } else if (style === "mechanical-caps") {
      const clicks = Math.min(3, count > 1 ? 3 : 2);
      for (let i = 0; i < clicks; i += 1) {
        const t = now + i * 0.065;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "square";
        osc.frequency.setValueAtTime(280 + i * 45, t);
        osc.frequency.exponentialRampToValueAtTime(85, t + 0.025);
        gain.gain.setValueAtTime(0.06, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.032);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.035);
      }
    } else if (style === "paper-confetti") {
      [523.25, 659.25, 783.99].forEach((freq, i) => {
        const t = now + i * 0.04;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.055, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.18);
      });
    }
  } catch {
    // Ignore audio context limitations.
  }
}

/** Subtle local lock-click sound when 0-residual export audit passes (never played on residual alerts). */
export function playAuditPassSound(enabled: boolean): void {
  const ctx = getAudioContext(enabled);
  if (!ctx) return;
  const now = ctx.currentTime;
  try {
    [
      { offset: 0, startFreq: 260, endFreq: 115, gainPeak: 0.11, dur: 0.048 },
      { offset: 0.072, startFreq: 520, endFreq: 780, gainPeak: 0.065, dur: 0.085 },
    ].forEach((step) => {
      const t = now + step.offset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(step.startFreq, t);
      osc.frequency.exponentialRampToValueAtTime(step.endFreq, t + step.dur * 0.75);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(step.gainPeak, t + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, t + step.dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + step.dur + 0.01);
    });
  } catch {
    // Ignore audio context limitations.
  }
}

/** Subtle crisp paper-shred + latch sound when 0.8s hold-to-burn completes. */
export function playBurnSound(enabled: boolean): void {
  const ctx = getAudioContext(enabled);
  if (!ctx) return;
  const now = ctx.currentTime;
  try {
    const len = Math.floor(ctx.sampleRate * 0.15);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      const env = Math.pow(1 - i / len, 1.4);
      data[i] = (Math.random() * 2 - 1) * env * 0.42;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1600, now);
    filter.frequency.exponentialRampToValueAtTime(520, now + 0.14);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.11, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    noise.connect(filter).connect(ng).connect(ctx.destination);
    noise.start(now);

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(185, now + 0.06);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.16);
    og.gain.setValueAtTime(0.14, now + 0.06);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.175);
    osc.connect(og).connect(ctx.destination);
    osc.start(now + 0.06);
    osc.stop(now + 0.185);
  } catch {
    // Ignore audio context limitations.
  }
}

type EffectInstance =
  | {
      kind: "redact-swipe";
      start: number;
      dur: number;
      x: number;
      y: number;
      bars: { yOffset: number; w: number; delay: number; color: string }[];
      chips: { label: string; x: number; y: number; vy: number; delay: number; color: string }[];
      paper: string;
    }
  | {
      kind: "vault-shield";
      start: number;
      dur: number;
      x: number;
      y: number;
      accent: string;
      green: string;
      dark: boolean;
    }
  | {
      kind: "privacy-scan";
      start: number;
      dur: number;
      x: number;
      y: number;
      w: number;
      h: number;
      nodes: { x: number; y: number; pingAt: number }[];
      accent: string;
      green: string;
      dark: boolean;
    }
  | {
      kind: "ink-stamp";
      start: number;
      dur: number;
      x: number;
      y: number;
      label: string;
      sub: string;
      rot: number;
      dots: { ang: number; dist: number; speed: number; size: number; alpha: number }[];
      color: string;
      dark: boolean;
    }
  | {
      kind: "ink-ripple";
      start: number;
      dur: number;
      x: number;
      y: number;
      color: string;
      green: string;
      rings: number;
      droplets: { vx: number; vy: number; r: number }[];
    }
  | {
      kind: "magnetic-vortex";
      start: number;
      dur: number;
      x: number;
      y: number;
      nodes: { baseAng: number; radius: number; size: number; spin: number; color: string }[];
      color: string;
    }
  | {
      kind: "bubble-pop";
      start: number;
      dur: number;
      bubbles: {
        x: number;
        y: number;
        r: number;
        delay: number;
        dur: number;
        drops: { ang: number; dist: number }[];
      }[];
      stroke: string;
      fill: string;
      shine: string;
    }
  | {
      kind: "mechanical-caps";
      start: number;
      dur: number;
      caps: {
        glyph: string;
        x: number;
        y: number;
        vx: number;
        vy: number;
        rot: number;
        vr: number;
        floorY: number;
        accent: boolean;
      }[];
      paper: string;
      border: string;
      ink: string;
      accent: string;
    }
  | {
      kind: "paper-confetti";
      start: number;
      dur: number;
      confetti: {
        x: number;
        y: number;
        vx: number;
        vy: number;
        w: number;
        h: number;
        rot: number;
        vr: number;
        flipPhase: number;
        flipSpeed: number;
        shape: number;
        color: string;
      }[];
    };

export interface DropEffectEngine {
  resize: () => void;
  setHover: (active: boolean, style: DropEffectStyle, x?: number, y?: number) => void;
  trigger: (style: DropEffectStyle, x?: number, y?: number, count?: number) => void;
  getMetrics: () => { width: number; height: number; dpr: number; activeEffects: number };
  destroy: () => void;
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

export function createDropEffectEngine(
  canvasEl: HTMLCanvasElement,
  getAnchorRect?: () => DOMRect | null
): DropEffectEngine {
  const ctx = canvasEl.getContext("2d");
  let width = 0;
  let height = 0;
  let dpr = 1;
  let effects: EffectInstance[] = [];
  let rafId: number | null = null;
  let isHovering = false;
  let hoverStyle: DropEffectStyle = DEFAULT_DROP_EFFECT_STYLE;
  const hoverPoint = { x: 144, y: 150 };
  let hoverPhase = 0;
  let lastTs = 0;
  let destroyed = false;

  const resize = () => {
    if (!ctx || destroyed) return;
    const rect = canvasEl.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = rect.width;
    height = rect.height;
    canvasEl.width = Math.round(width * dpr);
    canvasEl.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const getAnchor = () => {
    const r = getAnchorRect ? getAnchorRect() : null;
    const c = canvasEl.getBoundingClientRect();
    if (r && r.width > 0 && r.height > 0 && c.width > 0) {
      return {
        x: r.left - c.left,
        y: r.top - c.top,
        w: r.width,
        h: r.height,
        cx: r.left - c.left + r.width / 2,
        cy: r.top - c.top + r.height / 2,
      };
    }
    return {
      x: 12,
      y: 12,
      w: Math.max(180, width - 24),
      h: Math.max(80, height - 24),
      cx: width / 2,
      cy: height / 2,
    };
  };

  const drawHover = (dt: number) => {
    if (!ctx || !isHovering) return;
    hoverPhase += dt;
    const p = getPalette();
    const a = getAnchor();
    ctx.save();

    if (hoverStyle === "redact-swipe") {
      const widths = [0.68, 0.54, 0.62];
      const sweep = (hoverPhase * 0.9) % 1;
      widths.forEach((ratio, i) => {
        const ly = a.cy + (i - 1) * 14;
        const lw = Math.min(180, Math.max(40, (a.w - 44) * ratio));
        const lx = a.cx - lw / 2;
        ctx.globalAlpha = 0.2;
        ctx.fillStyle = p.accent;
        roundRect(ctx, lx, ly - 3, lw, 6, 3);
        ctx.fill();
        ctx.globalAlpha = 0.45;
        roundRect(ctx, lx + sweep * Math.max(10, lw - 34), ly - 3, Math.min(34, lw), 6, 3);
        ctx.fill();
      });
    } else if (hoverStyle === "vault-shield") {
      ctx.translate(a.cx, a.cy);
      ctx.rotate(hoverPhase * 0.9);
      ctx.strokeStyle = p.green;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 6]);
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.arc(0, 0, Math.min(a.w, a.h) * 0.34, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (hoverStyle === "privacy-scan") {
      const m = 6;
      const len = 12;
      ctx.strokeStyle = p.accent;
      ctx.lineWidth = 1.8;
      ctx.globalAlpha = 0.7;
      [
        [a.x + m, a.y + m, 1, 1],
        [a.x + a.w - m, a.y + m, -1, 1],
        [a.x + m, a.y + a.h - m, 1, -1],
        [a.x + a.w - m, a.y + a.h - m, -1, -1],
      ].forEach(([cx, cy, dx, dy]) => {
        ctx.beginPath();
        ctx.moveTo(cx, cy + dy * len);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx + dx * len, cy);
        ctx.stroke();
      });
      const sy = a.y + 8 + ((Math.sin(hoverPhase * 3.2) + 1) / 2) * Math.max(10, a.h - 16);
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.moveTo(a.x + 12, sy);
      ctx.lineTo(a.x + a.w - 12, sy);
      ctx.stroke();
    } else if (hoverStyle === "ink-stamp") {
      const m = 6 + Math.sin(hoverPhase * 5) * 1.8;
      const len = 12;
      ctx.strokeStyle = p.accent;
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.72;
      [
        [a.x + m, a.y + m, 1, 1],
        [a.x + a.w - m, a.y + m, -1, 1],
        [a.x + m, a.y + a.h - m, 1, -1],
        [a.x + a.w - m, a.y + a.h - m, -1, -1],
      ].forEach(([cx, cy, dx, dy]) => {
        ctx.beginPath();
        ctx.moveTo(cx, cy + dy * len);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx + dx * len, cy);
        ctx.stroke();
      });
    } else if (hoverStyle === "ink-ripple") {
      const r = 14 + ((hoverPhase * 28) % 34);
      const alpha = Math.max(0, 1 - (r - 14) / 34) * 0.45;
      ctx.strokeStyle = p.accent;
      ctx.lineWidth = 1.4;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(hoverPoint.x, hoverPoint.y, r, 0, Math.PI * 2);
      ctx.stroke();
    } else if (hoverStyle === "magnetic-vortex") {
      for (let i = 0; i < 3; i += 1) {
        const t = 1 - ((hoverPhase * 0.9 + i / 3) % 1);
        const r = 10 + t * Math.min(a.w, a.h) * 0.56;
        ctx.strokeStyle = p.accent;
        ctx.lineWidth = 1.4;
        ctx.globalAlpha = (1 - Math.abs(t - 0.5) * 1.8) * 0.55;
        ctx.beginPath();
        ctx.arc(a.cx, a.cy, r, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (hoverStyle === "bubble-pop") {
      const step = 22;
      for (let gx = a.x + 16; gx < a.x + a.w - 10; gx += step) {
        for (let gy = a.y + 14; gy < a.y + a.h - 10; gy += step) {
          const dist = Math.hypot(gx - hoverPoint.x, gy - hoverPoint.y);
          const swell = Math.max(0, 1 - dist / 95);
          const r = 5.5 + swell * 3.8 + Math.sin(hoverPhase * 4 + gx * 0.1) * 0.6;
          ctx.beginPath();
          ctx.arc(gx, gy, r, 0, Math.PI * 2);
          ctx.fillStyle = p.bubbleFill;
          ctx.globalAlpha = 0.25 + swell * 0.48;
          ctx.fill();
          ctx.strokeStyle = p.bubbleStroke;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    } else if (hoverStyle === "mechanical-caps") {
      ctx.strokeStyle = p.accent;
      ctx.globalAlpha = 0.35 + Math.sin(hoverPhase * 5) * 0.12;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(a.x + 5, a.y + 5, Math.max(20, a.w - 10), Math.max(20, a.h - 10));
    } else if (hoverStyle === "paper-confetti") {
      for (let i = 0; i < 6; i += 1) {
        const t = (hoverPhase * 0.6 + i * 0.17) % 1;
        const fx =
          a.x + 24 + ((i * 47) % Math.max(60, a.w - 48)) + Math.sin(hoverPhase * 3 + i) * 6;
        const fy = a.y + 10 + t * Math.max(12, a.h - 20);
        ctx.fillStyle = i % 2 === 0 ? p.accent : p.amber;
        ctx.globalAlpha = Math.sin(t * Math.PI) * 0.42;
        ctx.save();
        ctx.translate(fx, fy);
        ctx.rotate(hoverPhase * 2 + i);
        ctx.fillRect(-3.5, -2.5, 7, 5);
        ctx.restore();
      }
    }

    ctx.restore();
  };

  const drawEffect = (fx: EffectInstance, t: number, elapsedSec: number, now: number) => {
    if (!ctx) return;

    if (fx.kind === "redact-swipe") {
      const fadeOut = t > 0.72 ? Math.max(0, 1 - (t - 0.72) / 0.28) : 1;
      fx.bars.forEach((b) => {
        const bt = Math.max(0, Math.min(1, (t - b.delay) / 0.28));
        if (bt <= 0) return;
        const ease = 1 - Math.pow(1 - bt, 3);
        const lx = fx.x - b.w / 2;
        const ly = fx.y + b.yOffset - 6;
        const curW = b.w * ease;
        ctx.save();
        ctx.globalAlpha = fadeOut * 0.22;
        ctx.fillStyle = b.color;
        roundRect(ctx, lx, ly, curW, 12, 5);
        ctx.fill();
        ctx.globalAlpha = fadeOut * 0.92;
        ctx.strokeStyle = b.color;
        ctx.lineWidth = 1.6;
        roundRect(ctx, lx, ly, curW, 12, 5);
        ctx.stroke();
        if (bt > 0.05 && bt < 0.95) {
          ctx.fillStyle = b.color;
          ctx.globalAlpha = 0.9;
          ctx.beginPath();
          ctx.arc(lx + curW, ly + 6, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      });
      fx.chips.forEach((c) => {
        const ct = (t - c.delay) / 0.62;
        if (ct < 0 || ct > 1) return;
        const ease = 1 - Math.pow(1 - Math.min(1, ct * 1.6), 3);
        const y = c.y + c.vy * ease * 0.85;
        const a = ct < 0.2 ? ct / 0.2 : ct > 0.65 ? Math.max(0, 1 - (ct - 0.65) / 0.35) : 1;
        ctx.save();
        ctx.translate(c.x, y);
        ctx.globalAlpha = a;
        ctx.fillStyle = fx.paper;
        ctx.strokeStyle = c.color;
        ctx.lineWidth = 1.3;
        roundRect(ctx, -20, -10, 40, 20, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = c.color;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.fillText(c.label, 0, 0.5);
        ctx.restore();
      });
    } else if (fx.kind === "vault-shield") {
      const fade = t > 0.72 ? Math.max(0, 1 - (t - 0.72) / 0.28) : 1;
      const spinT = Math.min(1, t / 0.46);
      const easeOut = 1 - Math.pow(1 - spinT, 3);
      const scale =
        t < 0.24
          ? 0.7 + 0.36 * (1 - Math.pow(1 - t / 0.24, 3))
          : t < 0.36
          ? 1.06 - 0.06 * ((t - 0.24) / 0.12)
          : 1;

      if (t > 0.34) {
        const rt = (t - 0.34) / 0.66;
        ctx.save();
        ctx.strokeStyle = fx.green;
        ctx.lineWidth = 2.2 * (1 - rt);
        ctx.globalAlpha = (1 - rt) * 0.5;
        ctx.beginPath();
        ctx.arc(fx.x, fx.y, 28 + (1 - Math.pow(1 - rt, 3)) * 58, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.translate(fx.x, fx.y);
      ctx.scale(scale, scale);
      ctx.globalAlpha = fade;

      ctx.save();
      ctx.rotate((1 - easeOut) * -Math.PI * 0.85);
      ctx.strokeStyle = t > 0.34 ? fx.green : fx.accent;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([12, 8]);
      ctx.beginPath();
      ctx.arc(0, 0, 32, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.rotate((1 - easeOut) * Math.PI * 0.65);
      ctx.fillStyle = fx.dark ? "rgba(18, 18, 21, 0.88)" : "rgba(255, 255, 255, 0.92)";
      ctx.strokeStyle = t > 0.34 ? fx.green : fx.accent;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, 24, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      const col = t > 0.34 ? fx.green : fx.accent;
      ctx.fillStyle = col;
      ctx.globalAlpha = fade * 0.14;
      ctx.beginPath();
      ctx.moveTo(0, -13);
      ctx.lineTo(11, -8.5);
      ctx.lineTo(11, 0.5);
      ctx.quadraticCurveTo(11, 9, 0, 13.5);
      ctx.quadraticCurveTo(-11, 9, -11, 0.5);
      ctx.lineTo(-11, -8.5);
      ctx.closePath();
      ctx.fill();

      ctx.globalAlpha = fade;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.stroke();

      const chkT = Math.max(0, Math.min(1, (t - 0.28) / 0.18));
      if (chkT > 0) {
        ctx.beginPath();
        ctx.lineCap = "round";
        ctx.moveTo(-4.8, 0.2);
        if (chkT < 0.45) {
          const u = chkT / 0.45;
          ctx.lineTo(-4.8 + 3.4 * u, 0.2 + 3.4 * u);
        } else {
          const u = (chkT - 0.45) / 0.55;
          ctx.lineTo(-1.4, 3.6);
          ctx.lineTo(-1.4 + 6.6 * u, 3.6 - 7 * u);
        }
        ctx.stroke();
      }
      ctx.restore();
    } else if (fx.kind === "privacy-scan") {
      const fade = t > 0.72 ? Math.max(0, 1 - (t - 0.72) / 0.28) : 1;
      const hw = fx.w / 2;
      const hh = fx.h / 2;
      ctx.save();
      ctx.globalAlpha = fade * 0.75;
      ctx.strokeStyle = fx.accent;
      ctx.lineWidth = 2;
      const l = 12;
      [
        [fx.x - hw, fx.y - hh, 1, 1],
        [fx.x + hw, fx.y - hh, -1, 1],
        [fx.x - hw, fx.y + hh, 1, -1],
        [fx.x + hw, fx.y + hh, -1, -1],
      ].forEach(([cx, cy, dx, dy]) => {
        ctx.beginPath();
        ctx.moveTo(cx, cy + dy * l);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx + dx * l, cy);
        ctx.stroke();
      });
      ctx.restore();

      const beamT = Math.min(1, t / 0.6);
      const beamY = fx.y - hh + beamT * fx.h;
      if (t < 0.7) {
        ctx.save();
        const grad = ctx.createLinearGradient(0, beamY - 26, 0, beamY);
        grad.addColorStop(0, "rgba(31, 95, 214, 0)");
        grad.addColorStop(
          1,
          fx.dark ? "rgba(91, 142, 245, 0.28)" : "rgba(31, 95, 214, 0.22)"
        );
        ctx.fillStyle = grad;
        ctx.globalAlpha = fade;
        ctx.fillRect(
          fx.x - hw + 2,
          Math.max(fx.y - hh, beamY - 26),
          fx.w - 4,
          Math.min(26, beamY - (fx.y - hh))
        );
        ctx.strokeStyle = fx.accent;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(fx.x - hw + 2, beamY);
        ctx.lineTo(fx.x + hw - 2, beamY);
        ctx.stroke();
        ctx.restore();
      }

      fx.nodes.forEach((n) => {
        const nt = (t - n.pingAt) / 0.44;
        if (nt < 0 || nt > 1) return;
        ctx.save();
        ctx.strokeStyle = fx.green;
        ctx.lineWidth = 1.6 * (1 - nt);
        ctx.globalAlpha = (1 - nt) * 0.85;
        ctx.beginPath();
        ctx.arc(n.x, n.y, 4 + nt * 18, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = fx.green;
        ctx.globalAlpha = fade * (1 - Math.max(0, (nt - 0.55) / 0.45));
        ctx.beginPath();
        ctx.arc(n.x, n.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    } else if (fx.kind === "ink-stamp") {
      let scale = 1;
      let alpha = 1;
      if (t < 0.18) {
        const u = t / 0.18;
        scale = 2.05 - 1.08 * (1 - Math.pow(1 - u, 3));
        alpha = u;
      } else if (t < 0.28) {
        const u = (t - 0.18) / 0.1;
        scale = 0.97 + 0.045 * Math.sin(u * Math.PI);
      } else if (t > 0.66) {
        alpha = Math.max(0, 1 - (t - 0.66) / 0.34);
        scale = 1 + (t - 0.66) * 0.06;
      }

      if (t > 0.14 && t < 0.56) {
        const rt = (t - 0.14) / 0.42;
        ctx.save();
        ctx.beginPath();
        ctx.arc(fx.x, fx.y, 26 + rt * 58, 0, Math.PI * 2);
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = 2.2 * (1 - rt);
        ctx.globalAlpha = (1 - rt) * 0.38;
        ctx.stroke();
        ctx.restore();
      }

      if (t > 0.14) {
        const dt = (t - 0.14) / 0.86;
        const ease = 1 - Math.pow(1 - dt, 3);
        ctx.save();
        ctx.fillStyle = fx.color;
        fx.dots.forEach((d) => {
          const r = d.dist + ease * d.speed * 0.55;
          ctx.globalAlpha = d.alpha * Math.max(0, 1 - dt * 1.15);
          ctx.beginPath();
          ctx.arc(fx.x + Math.cos(d.ang) * r, fx.y + Math.sin(d.ang) * r, d.size, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.restore();
      }

      ctx.save();
      ctx.translate(fx.x, fx.y);
      ctx.rotate(fx.rot);
      ctx.scale(scale, scale);
      ctx.globalAlpha = alpha * 0.94;
      const w = fx.label.length > 4 ? 124 : 104;
      const h = 44;
      ctx.fillStyle = fx.dark ? "rgba(18, 18, 21, 0.84)" : "rgba(255, 255, 255, 0.88)";
      roundRect(ctx, -w / 2, -h / 2, w, h, 7);
      ctx.fill();
      ctx.strokeStyle = fx.color;
      ctx.lineWidth = 2.2;
      roundRect(ctx, -w / 2, -h / 2, w, h, 7);
      ctx.stroke();
      ctx.lineWidth = 0.9;
      ctx.globalAlpha = alpha * 0.55;
      roundRect(ctx, -w / 2 + 4, -h / 2 + 4, w - 8, h - 8, 4);
      ctx.stroke();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fx.color;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '700 15px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.fillText(fx.label, 0, -4);
      ctx.font = '600 8.5px "SF Mono", ui-monospace, Menlo, monospace';
      ctx.fillText(fx.sub, 0, 12);
      ctx.restore();
    } else if (fx.kind === "ink-ripple") {
      for (let i = 0; i < fx.rings; i += 1) {
        const delay = i * 0.12;
        const rt = (t - delay) / (1 - delay);
        if (rt <= 0 || rt >= 1) continue;
        const ease = 1 - Math.pow(1 - rt, 2.6);
        const r = 6 + ease * (72 + i * 24);
        ctx.save();
        ctx.strokeStyle = i === 1 ? fx.green : fx.color;
        ctx.lineWidth = (2.6 - i * 0.45) * (1 - rt * 0.72);
        ctx.globalAlpha = Math.pow(1 - rt, 1.35) * (0.72 - i * 0.14);
        ctx.beginPath();
        ctx.ellipse(fx.x, fx.y, r, r * 0.76, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      if (t < 0.35) {
        const u = t / 0.35;
        ctx.save();
        ctx.fillStyle = fx.color;
        ctx.globalAlpha = (1 - u) * 0.85;
        ctx.beginPath();
        ctx.arc(fx.x, fx.y, 7 * (1 - u * 0.45), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      const fade = t > 0.5 ? Math.max(0, 1 - (t - 0.5) / 0.5) : 1;
      ctx.save();
      fx.droplets.forEach((d) => {
        const dx = fx.x + d.vx * elapsedSec;
        const dy = fx.y + d.vy * elapsedSec + 0.5 * 360 * elapsedSec * elapsedSec;
        ctx.globalAlpha = fade * 0.78;
        ctx.fillStyle = fx.color;
        ctx.beginPath();
        ctx.arc(dx, dy, d.r, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();
    } else if (fx.kind === "magnetic-vortex") {
      const easeInOut = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      if (t > 0.25) {
        const rt = (t - 0.25) / 0.75;
        ctx.save();
        ctx.strokeStyle = fx.color;
        ctx.beginPath();
        ctx.arc(fx.x, fx.y, 12 + (1 - Math.pow(1 - rt, 3)) * 88, 0, Math.PI * 2);
        ctx.lineWidth = 2.4 * (1 - rt);
        ctx.globalAlpha = (1 - rt) * 0.6;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(fx.x, fx.y, 6 + (1 - Math.pow(1 - rt, 2)) * 52, 0, Math.PI * 2);
        ctx.lineWidth = 1.4 * (1 - rt);
        ctx.globalAlpha = (1 - rt) * 0.45;
        ctx.stroke();
        ctx.restore();
      }
      const pT = Math.min(1, t / 0.68);
      const shrink = Math.pow(1 - pT, 2.2);
      ctx.save();
      fx.nodes.forEach((n) => {
        const r = n.radius * shrink;
        const ang = n.baseAng + easeInOut * n.spin;
        ctx.globalAlpha = (1 - Math.max(0, (pT - 0.7) / 0.3)) * 0.88;
        ctx.fillStyle = n.color;
        ctx.beginPath();
        ctx.arc(
          fx.x + Math.cos(ang) * r,
          fx.y + Math.sin(ang) * r * 0.78,
          n.size * (0.45 + 0.55 * shrink),
          0,
          Math.PI * 2
        );
        ctx.fill();
      });
      ctx.restore();
    } else if (fx.kind === "bubble-pop") {
      ctx.save();
      fx.bubbles.forEach((b) => {
        const bt = (now - fx.start - b.delay) / b.dur;
        if (bt < 0 || bt > 1) return;
        if (bt < 0.28) {
          const u = bt / 0.28;
          const r = b.r * (0.85 + 0.38 * u);
          ctx.globalAlpha = 0.85;
          ctx.fillStyle = fx.fill;
          ctx.strokeStyle = fx.stroke;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = fx.shine;
          ctx.globalAlpha = 0.75;
          ctx.beginPath();
          ctx.arc(b.x - r * 0.32, b.y - r * 0.32, r * 0.22, 0, Math.PI * 2);
          ctx.fill();
        } else {
          const u = (bt - 0.28) / 0.72;
          const r = b.r * (1.23 + u * 0.95);
          ctx.strokeStyle = fx.stroke;
          ctx.lineWidth = 2.0 * (1 - u);
          ctx.globalAlpha = (1 - u) * 0.82;
          ctx.beginPath();
          ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = fx.stroke;
          b.drops.forEach((d) => {
            ctx.globalAlpha = (1 - u) * 0.75;
            ctx.beginPath();
            ctx.arc(
              b.x + Math.cos(d.ang) * (b.r * 0.8 + u * d.dist),
              b.y + Math.sin(d.ang) * (b.r * 0.8 + u * d.dist),
              1.8 * (1 - u * 0.4),
              0,
              Math.PI * 2
            );
            ctx.fill();
          });
        }
      });
      ctx.restore();
    } else if (fx.kind === "mechanical-caps") {
      const fade = t > 0.72 ? Math.max(0, 1 - (t - 0.72) / 0.28) : 1;
      const g = 740;
      ctx.save();
      fx.caps.forEach((c) => {
        const x = c.x + c.vx * elapsedSec;
        let y = c.y + c.vy * elapsedSec + 0.5 * g * elapsedSec * elapsedSec;
        if (y > c.floorY) {
          y = c.floorY - (y - c.floorY) * 0.34;
        }
        const size = 26;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(c.rot + c.vr * Math.min(elapsedSec, 0.55));
        ctx.globalAlpha = fade;
        ctx.fillStyle = c.accent ? fx.accent : fx.border;
        roundRect(ctx, -size / 2, -size / 2 + 3, size, size, 6);
        ctx.fill();
        ctx.fillStyle = fx.paper;
        ctx.strokeStyle = c.accent ? fx.accent : fx.border;
        ctx.lineWidth = 1.4;
        roundRect(ctx, -size / 2, -size / 2, size, size - 2, 5.5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = c.accent ? fx.accent : fx.ink;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = '700 12px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.fillText(c.glyph, 0, -1);
        ctx.restore();
      });
      ctx.restore();
    } else if (fx.kind === "paper-confetti") {
      const fade = t > 0.65 ? Math.max(0, 1 - (t - 0.65) / 0.35) : 1;
      ctx.save();
      fx.confetti.forEach((p) => {
        const drag = 1 - Math.exp(-elapsedSec * 2.2);
        const x = p.x + p.vx * drag * 0.56;
        const y = p.y + p.vy * drag * 0.52 + 0.5 * 290 * elapsedSec * elapsedSec;
        const flip = Math.cos(p.flipPhase + elapsedSec * p.flipSpeed);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(p.rot + p.vr * elapsedSec);
        ctx.scale(1, Math.max(0.18, Math.abs(flip)));
        ctx.globalAlpha = fade * 0.92;
        ctx.fillStyle = p.color;
        if (p.shape === 0) {
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        } else if (p.shape === 1) {
          ctx.beginPath();
          ctx.moveTo(0, -p.w / 2);
          ctx.lineTo(p.w / 2, p.w / 2);
          ctx.lineTo(-p.w / 2, p.w / 2);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(0, -p.w / 2);
          ctx.lineTo(p.h / 2, 0);
          ctx.lineTo(0, p.w / 2);
          ctx.lineTo(-p.h / 2, 0);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      });
      ctx.restore();
    }
  };

  const tick = (ts: number) => {
    if (!ctx || destroyed) return;
    const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000));
    lastTs = ts;
    ctx.clearRect(0, 0, width, height);

    drawHover(dt);

    const alive: EffectInstance[] = [];
    for (const fx of effects) {
      const elapsedMs = ts - fx.start;
      const t = elapsedMs / fx.dur;
      if (t >= 1) continue;
      drawEffect(fx, t, elapsedMs / 1000, ts);
      alive.push(fx);
    }
    effects = alive;

    if (isHovering || effects.length > 0) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
      ctx.clearRect(0, 0, width, height);
    }
  };

  const ensureLoop = () => {
    if (rafId !== null || destroyed) return;
    lastTs = performance.now();
    rafId = requestAnimationFrame(tick);
  };

  const setHover = (active: boolean, style: DropEffectStyle, x?: number, y?: number) => {
    if (destroyed) return;
    isHovering = active;
    hoverStyle = style;
    if (typeof x === "number" && typeof y === "number") {
      hoverPoint.x = x;
      hoverPoint.y = y;
    }
    if (isHovering) {
      resize();
      ensureLoop();
    }
  };

  const trigger = (style: DropEffectStyle, x?: number, y?: number, count = 1) => {
    if (destroyed || !ctx) return;
    resize();
    const anchor = getAnchor();
    const ox = typeof x === "number" ? x : anchor.cx;
    const oy = typeof y === "number" ? y : anchor.cy;
    const now = performance.now();
    const p = getPalette();

    if (style === "redact-swipe") {
      const labels = count > 1 ? ["〔人〕", "〔单〕", "〔金〕", "〔证〕", "〔址〕"] : ["〔人〕", "〔单〕", "〔金〕"];
      const barColors = [p.accent, p.green, p.amber];
      effects.push({
        kind: "redact-swipe",
        start: now,
        dur: 840,
        x: ox,
        y: oy,
        bars: [0, 1, 2].map((i) => ({
          yOffset: (i - 1) * 20,
          w: i === 1 ? 116 : i === 0 ? 132 : 98,
          delay: i * 0.08,
          color: barColors[i % barColors.length],
        })),
        chips: labels.map((label, i) => ({
          label,
          x: ox + (i - (labels.length - 1) / 2) * 34 + (Math.random() - 0.5) * 10,
          y: oy + ((i % 3) - 1) * 16,
          vy: -(36 + Math.random() * 22),
          delay: 0.16 + i * 0.06,
          color: barColors[i % barColors.length],
        })),
        paper: p.paper,
      });
    } else if (style === "vault-shield") {
      effects.push({
        kind: "vault-shield",
        start: now,
        dur: 860,
        x: ox,
        y: oy,
        accent: p.accent,
        green: p.green,
        dark: p.dark,
      });
    } else if (style === "privacy-scan") {
      const nodeCount = count > 1 ? 7 : 5;
      effects.push({
        kind: "privacy-scan",
        start: now,
        dur: 840,
        x: ox,
        y: oy,
        w: 148,
        h: 92,
        nodes: Array.from({ length: nodeCount }, (_, i) => ({
          x: ox + (Math.random() - 0.5) * 116,
          y: oy - 36 + (i / Math.max(1, nodeCount - 1)) * 72 + (Math.random() - 0.5) * 10,
          pingAt: 0.12 + (i / nodeCount) * 0.44,
        })),
        accent: p.accent,
        green: p.green,
        dark: p.dark,
      });
    } else if (style === "ink-stamp") {
      const dotCount = count > 1 ? 26 : 16;
      effects.push({
        kind: "ink-stamp",
        start: now,
        dur: 820,
        x: ox,
        y: oy,
        label: count > 1 ? `已接收 ${count} 份` : "已受理",
        sub: "LOCAL · 待脱敏",
        rot: (Math.random() - 0.5) * 0.22 - 0.08,
        dots: Array.from({ length: dotCount }, (_, i) => ({
          ang: (Math.PI * 2 * i) / dotCount + (Math.random() - 0.5) * 0.35,
          dist: 36 + Math.random() * 14,
          speed: 55 + Math.random() * (count > 1 ? 105 : 75),
          size: 1.5 + Math.random() * 2.6,
          alpha: 0.45 + Math.random() * 0.4,
        })),
        color: p.stamp,
        dark: p.dark,
      });
    } else if (style === "ink-ripple") {
      effects.push({
        kind: "ink-ripple",
        start: now,
        dur: 880,
        x: ox,
        y: oy,
        color: p.accent,
        green: p.green,
        rings: count > 1 ? 4 : 3,
        droplets: Array.from({ length: count > 1 ? 6 : 4 }, (_, i) => {
          const ang = -Math.PI / 2 + (i - (count > 1 ? 2.5 : 1.5)) * 0.38;
          return {
            vx: Math.cos(ang) * (36 + Math.random() * 28),
            vy: Math.sin(ang) * (72 + Math.random() * 34),
            r: 2.2 + Math.random() * 1.8,
          };
        }),
      });
    } else if (style === "magnetic-vortex") {
      const total = count > 1 ? 26 : 16;
      effects.push({
        kind: "magnetic-vortex",
        start: now,
        dur: 780,
        x: ox,
        y: oy,
        nodes: Array.from({ length: total }, (_, i) => ({
          baseAng: (Math.PI * 2 * i) / total,
          radius: 56 + Math.random() * (count > 1 ? 82 : 52),
          size: 2.8 + Math.random() * 2.8,
          spin: (i % 2 === 0 ? 1 : 1.35) * (Math.PI * 1.45),
          color: i % 3 === 0 ? p.green : i % 3 === 1 ? p.accent : p.amber,
        })),
        color: p.accent,
      });
    } else if (style === "bubble-pop") {
      const total = count > 1 ? 16 : 10;
      effects.push({
        kind: "bubble-pop",
        start: now,
        dur: 840,
        bubbles: Array.from({ length: total }, (_, i) => {
          const ring = i < 4 ? 18 : i < 10 ? 48 : 82;
          const ang = Math.random() * Math.PI * 2;
          return {
            x: ox + Math.cos(ang) * (ring + (Math.random() - 0.5) * 20),
            y: oy + Math.sin(ang) * (ring * 0.78 + (Math.random() - 0.5) * 18),
            r: 9 + Math.random() * 10,
            delay: i * (count > 1 ? 30 : 38),
            dur: 340 + Math.random() * 120,
            drops: Array.from({ length: 5 }, (_, k) => ({
              ang: (Math.PI * 2 * k) / 5 + Math.random() * 0.6,
              dist: 14 + Math.random() * 16,
            })),
          };
        }),
        stroke: p.bubbleStroke,
        fill: p.bubbleFill,
        shine: p.bubbleShine,
      });
    } else if (style === "mechanical-caps") {
      const glyphs =
        count > 1 ? ["人", "单", "金", "密", "⌘", "证", "✓"] : ["人", "单", "金", "密", "⌘"];
      effects.push({
        kind: "mechanical-caps",
        start: now,
        dur: 920,
        caps: glyphs.map((glyph, i) => {
          const spread = i - (glyphs.length - 1) / 2;
          return {
            glyph,
            x: ox + spread * 14,
            y: oy + 4,
            vx: spread * (42 + Math.random() * 18) + (Math.random() - 0.5) * 24,
            vy: -(165 + Math.random() * 95),
            rot: spread * 0.12,
            vr: (Math.random() - 0.5) * 6,
            floorY: oy + 52 + (i % 2) * 14,
            accent: i === glyphs.length - 1 || glyph === "密",
          };
        }),
        paper: p.paper,
        border: p.paperBorder,
        ink: p.ink,
        accent: p.accent,
      });
    } else if (style === "paper-confetti") {
      const colors = [p.accent, p.green, p.amber, p.inkSub, p.red];
      const total = count > 1 ? 40 : 24;
      effects.push({
        kind: "paper-confetti",
        start: now,
        dur: 900,
        confetti: Array.from({ length: total }, (_, i) => {
          const ang = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.15;
          const speed = 110 + Math.random() * (count > 1 ? 210 : 155);
          return {
            x: ox + (Math.random() - 0.5) * 16,
            y: oy + (Math.random() - 0.5) * 10,
            vx: Math.cos(ang) * speed,
            vy: Math.sin(ang) * speed - 35,
            w: 6 + Math.random() * 5,
            h: 4 + Math.random() * 4,
            rot: Math.random() * Math.PI * 2,
            vr: (Math.random() - 0.5) * 10,
            flipPhase: Math.random() * Math.PI * 2,
            flipSpeed: 7 + Math.random() * 6,
            shape: i % 3,
            color: colors[i % colors.length],
          };
        }),
      });
    }

    ensureLoop();
  };

  resize();
  window.addEventListener("resize", resize);

  return {
    resize,
    setHover,
    trigger,
    getMetrics: () => ({ width, height, dpr, activeEffects: effects.length }),
    destroy: () => {
      destroyed = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener("resize", resize);
    },
  };
}
