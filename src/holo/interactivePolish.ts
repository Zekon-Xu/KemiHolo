import type { CursorTrailMode } from '../shared/protocol';

export interface ParsedColor {
  hex: string;
  r: number;
  g: number;
  b: number;
  h: number; // 0..360
  s: number; // 0..100
  l: number; // 0..100
}

export interface CursorTrailDiagnostics {
  mode: CursorTrailMode;
  color: string;
  activeParticleCount: number;
  activeRibbonPoints: number;
  totalEmittedCount: number;
  rafRunning: boolean;
  canvasWidth: number;
  canvasHeight: number;
}

export interface CursorTrailOverlayController {
  setConfig: (patch: { mode?: CursorTrailMode; color?: string }) => void;
  getConfig: () => { mode: CursorTrailMode; color: string };
  pushPoint: (clientX: number, clientY: number, source?: 'mouse' | 'touch') => void;
  emitDemoBurst: (clientX: number, clientY: number) => void;
  endStroke: () => void;
  getDiagnostics: () => CursorTrailDiagnostics;
  dispose: () => void;
}

export const CURSOR_TRAIL_PRESET_SWATCHES: ReadonlyArray<{ hex: string; label: string }> = [
  { hex: '#4fd1c5', label: '流萤青绿' },
  { hex: '#38bdf8', label: '冰晶天蓝' },
  { hex: '#fde047', label: '星芒暖金' },
  { hex: '#ff6b4a', label: '烈焰炽橙' },
  { hex: '#c084fc', label: '星穹幻紫' },
  { hex: '#f472b6', label: '樱粉流光' },
];

export function parseTrailColor(rawHex?: string | null): ParsedColor {
  const clean = typeof rawHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawHex.trim())
    ? rawHex.trim().toLowerCase()
    : '#4fd1c5';
  const r = Number.parseInt(clean.slice(1, 3), 16);
  const g = Number.parseInt(clean.slice(3, 5), 16);
  const b = Number.parseInt(clean.slice(5, 7), 16);

  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
  }

  return {
    hex: clean,
    r,
    g,
    b,
    h: Math.round(h),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

// ============================================================================
// 1. Global Tactile Click / Press Micro-Interaction + Clipped Radial Ripple
// ============================================================================

const TACTILE_SELECTOR = [
  'button',
  '.btn',
  '.chip',
  '.pill-btn',
  '.pill-btn-sm',
  '.bg-pill',
  '.menu-item',
  '.ctx-item',
  '.ctx-menu-item',
  '.status-glass-pill',
  '.quick-glass-btn',
  '.icon-btn',
  '.hud-device-chip',
  '.qa-btn-mini',
  '.qa-role-toggle',
  '.widget-btn',
  '.toggle-card',
  '.swatch-chip',
  '.trail-swatch-btn',
  '.holo-action-btn',
  '[role="button"]',
  '[role="menuitem"]',
].join(', ');

const TACTILE_STYLE_ID = 'kemi-global-tactile-styles';

export function installGlobalTactileButtons(doc: Document = document): () => void {
  if (!doc.getElementById(TACTILE_STYLE_ID)) {
    const styleEl = doc.createElement('style');
    styleEl.id = TACTILE_STYLE_ID;
    styleEl.textContent = `
      :where(${TACTILE_SELECTOR}):not(:disabled) {
        transition:
          transform 80ms cubic-bezier(0.2, 0.8, 0.2, 1),
          box-shadow 110ms ease,
          border-color 110ms ease,
          background-color 110ms ease,
          filter 90ms ease;
        will-change: transform;
      }
      :where(${TACTILE_SELECTOR}):not(:disabled):active,
      :where(${TACTILE_SELECTOR}):not(:disabled).kemi-tactile-pressed {
        transform: scale(0.94) translateY(1px) !important;
        border-color: rgba(94, 234, 212, 0.86) !important;
        box-shadow:
          0 0 0 1px rgba(94, 234, 212, 0.36),
          inset 0 0 14px rgba(56, 189, 248, 0.32),
          0 2px 8px rgba(0, 0, 0, 0.42) !important;
        filter: brightness(1.14);
      }
      .kemi-tactile-ripple-host {
        position: fixed;
        pointer-events: none;
        overflow: hidden;
        z-index: 99999;
      }
      .kemi-tactile-ripple-wave {
        position: absolute;
        border-radius: 50%;
        transform: translate(-50%, -50%) scale(0.08);
        background: radial-gradient(
          circle,
          rgba(255, 255, 255, 0.62) 0%,
          rgba(94, 234, 212, 0.46) 44%,
          rgba(56, 189, 248, 0.16) 72%,
          rgba(56, 189, 248, 0) 100%
        );
        animation: kemiTactileRippleExpand 430ms cubic-bezier(0.18, 0.88, 0.32, 1) forwards;
      }
      @keyframes kemiTactileRippleExpand {
        0% {
          transform: translate(-50%, -50%) scale(0.08);
          opacity: 0.95;
        }
        65% {
          opacity: 0.52;
        }
        100% {
          transform: translate(-50%, -50%) scale(1);
          opacity: 0;
        }
      }
    `;
    doc.head.appendChild(styleEl);
  }

  let activePressedEl: HTMLElement | null = null;
  let releaseTimer: number | null = null;
  let pressedAt = 0;

  const clearPressed = () => {
    if (!activePressedEl) return;
    const elRef = activePressedEl;
    activePressedEl = null;
    const elapsed = performance.now() - pressedAt;
    const remain = Math.max(0, 95 - elapsed);
    if (releaseTimer !== null) window.clearTimeout(releaseTimer);
    if (remain <= 4) {
      elRef.classList.remove('kemi-tactile-pressed');
    } else {
      releaseTimer = window.setTimeout(() => {
        elRef.classList.remove('kemi-tactile-pressed');
      }, remain);
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const rawTarget = e.target as Element | null;
    if (!rawTarget || typeof rawTarget.closest !== 'function') return;
    // Ignore range sliders or text inputs inside labels
    if (rawTarget.matches('input[type="range"], input[type="text"], input[type="password"], input[type="url"], textarea, select')) {
      return;
    }
    const btn = rawTarget.closest(TACTILE_SELECTOR) as HTMLElement | null;
    if (!btn || (btn as HTMLButtonElement).disabled) return;

    if (activePressedEl && activePressedEl !== btn) {
      activePressedEl.classList.remove('kemi-tactile-pressed');
    }
    activePressedEl = btn;
    pressedAt = performance.now();
    btn.classList.add('kemi-tactile-pressed');

    // Spawn clipped radial ripple wave inside a non-intrusive fixed mirror box matching the button's exact bounds & border-radius!
    const rect = btn.getBoundingClientRect();
    if (rect.width >= 12 && rect.height >= 12 && rect.width <= 900 && rect.height <= 320) {
      const cs = window.getComputedStyle(btn);
      const host = doc.createElement('div');
      host.className = 'kemi-tactile-ripple-host';
      host.style.left = `${rect.left}px`;
      host.style.top = `${rect.top}px`;
      host.style.width = `${rect.width}px`;
      host.style.height = `${rect.height}px`;
      host.style.borderRadius = cs.borderRadius || '10px';

      const wave = doc.createElement('span');
      wave.className = 'kemi-tactile-ripple-wave';
      const localX = Number.isFinite(e.clientX) && e.clientX > 0 ? e.clientX - rect.left : rect.width * 0.5;
      const localY = Number.isFinite(e.clientY) && e.clientY > 0 ? e.clientY - rect.top : rect.height * 0.5;
      const maxDist = Math.hypot(
        Math.max(localX, rect.width - localX),
        Math.max(localY, rect.height - localY)
      );
      const diameter = Math.max(44, maxDist * 2.25);
      wave.style.left = `${localX}px`;
      wave.style.top = `${localY}px`;
      wave.style.width = `${diameter}px`;
      wave.style.height = `${diameter}px`;

      host.appendChild(wave);
      doc.body.appendChild(host);
      const cleanup = () => host.remove();
      wave.addEventListener('animationend', cleanup, { once: true });
      window.setTimeout(cleanup, 520);
    }
  };

  window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
  window.addEventListener('pointerup', clearPressed, { capture: true, passive: true });
  window.addEventListener('pointercancel', clearPressed, { capture: true, passive: true });
  window.addEventListener('blur', clearPressed);

  return () => {
    window.removeEventListener('pointerdown', onPointerDown, { capture: true });
    window.removeEventListener('pointerup', clearPressed, { capture: true });
    window.removeEventListener('pointercancel', clearPressed, { capture: true });
    window.removeEventListener('blur', clearPressed);
    if (releaseTimer !== null) window.clearTimeout(releaseTimer);
  };
}

// ============================================================================
// 2. 60-FPS Overlay Canvas Pointer / Finger Particle Trail VFX
//    Modes: 'fluorescence' | 'flame' | 'bubble' | 'off' + Custom Color Picker
// ============================================================================

interface RibbonSample {
  x: number;
  y: number;
  age: number;
  maxAge: number;
  strokeId: number;
}

interface TrailParticle {
  kind: 'star' | 'flame' | 'bubble';
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  age: number;
  maxAge: number;
  hueOffset: number;
  phase: number;
  freq: number;
  spin: number;
}

const MAX_PARTICLES = 96;
const MAX_RIBBON_POINTS = 28;
const MAX_SPAWNS_PER_FRAME = 3;

function getSpawnSpacingPx(m: CursorTrailMode): number {
  if (m === 'flame') return 14;
  if (m === 'bubble') return 26;
  return 20; // 'fluorescence': 1 tiny sparkle mote every 20px (>= 18px requirement)
}

export function createCursorTrailOverlay(
  canvas: HTMLCanvasElement,
  initial: { mode?: CursorTrailMode; color?: string } = {}
): CursorTrailOverlayController {
  let mode: CursorTrailMode = initial.mode ?? 'fluorescence';
  let parsedColor: ParsedColor = parseTrailColor(initial.color ?? '#4fd1c5');

  const ctx = canvas.getContext('2d');
  let cssWidth = 1;
  let cssHeight = 1;
  let dpr = 1;

  const ribbon: RibbonSample[] = [];
  const particles: TrailParticle[] = [];
  let lastX: number | null = null;
  let lastY: number | null = null;
  let lastSpawnX: number | null = null;
  let lastSpawnY: number | null = null;
  let accumDist = 0;
  let accumRibbonDist = 0;
  let spawnsThisFrame = 0;
  let currentStrokeId = 1;
  let totalEmitted = 0;

  let rafId = 0;
  let rafRunning = false;
  let lastFrameAt = performance.now();
  let disposed = false;

  function syncCanvasSize(): void {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cssWidth = Math.max(1, window.innerWidth || canvas.clientWidth || 1280);
    cssHeight = Math.max(1, window.innerHeight || canvas.clientHeight || 800);
    const targetW = Math.floor(cssWidth * dpr);
    const targetH = Math.floor(cssHeight * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
  }

  syncCanvasSize();
  const onResize = () => syncCanvasSize();
  window.addEventListener('resize', onResize);

  function pushRibbonSample(x: number, y: number): void {
    if (mode !== 'fluorescence') return;
    ribbon.push({ x, y, age: 0, maxAge: 0.36, strokeId: currentStrokeId });
    if (ribbon.length > MAX_RIBBON_POINTS) ribbon.shift();
  }

  function spawnParticleAt(x: number, y: number, dx: number, dy: number): void {
    if (mode === 'off') return;
    if (particles.length >= MAX_PARTICLES) particles.shift();

    if (mode === 'fluorescence') {
      // 1 tiny 2.5px-4.5px 4-point sparkle mote drifting gently outward at alpha <= 0.55
      const angle = Math.random() * Math.PI * 2;
      const speed = 7 + Math.random() * 14;
      particles.push({
        kind: 'star',
        x: x + (Math.random() - 0.5) * 3.5,
        y: y + (Math.random() - 0.5) * 3.5,
        vx: Math.cos(angle) * speed - dx * 0.03,
        vy: Math.sin(angle) * speed - (5 + Math.random() * 10),
        size: 2.5 + Math.random() * 2.0,
        age: 0,
        maxAge: 0.35 + Math.random() * 0.16,
        hueOffset: (Math.random() - 0.5) * 16,
        phase: Math.random() * Math.PI * 2,
        freq: 6 + Math.random() * 5,
        spin: (Math.random() - 0.5) * 2.4,
      });
      totalEmitted += 1;
    } else if (mode === 'flame') {
      // 1 slim, delicate ember wisp (radius 4.5px -> 1.2px, rising gently vy ~ -35px/s)
      particles.push({
        kind: 'flame',
        x: x + (Math.random() - 0.5) * 3.5,
        y: y + (Math.random() - 0.5) * 3.0,
        vx: (Math.random() - 0.5) * 12 + dx * 0.03,
        vy: -(28 + Math.random() * 14),
        size: 4.1 + Math.random() * 0.8,
        age: 0,
        maxAge: 0.34 + Math.random() * 0.17,
        hueOffset: (Math.random() - 0.5) * 14,
        phase: Math.random() * Math.PI * 2,
        freq: 8 + Math.random() * 6,
        spin: 0,
      });
      totalEmitted += 1;
    } else if (mode === 'bubble') {
      // 1 sparse, crystal-clear hollow micro-bubble (radius 4px-8.5px)
      particles.push({
        kind: 'bubble',
        x: x + (Math.random() - 0.5) * 4.5,
        y: y + (Math.random() - 0.5) * 4.5,
        vx: (Math.random() - 0.5) * 10 + dx * 0.025,
        vy: -(16 + Math.random() * 16),
        size: 4.0 + Math.random() * 4.5,
        age: 0,
        maxAge: 0.40 + Math.random() * 0.15,
        hueOffset: (Math.random() - 0.5) * 24,
        phase: Math.random() * Math.PI * 2,
        freq: 3.0 + Math.random() * 2.5,
        spin: 0,
      });
      totalEmitted += 1;
    }
  }

  function ensureLoopRunning(): void {
    if (rafRunning || disposed || mode === 'off') return;
    rafRunning = true;
    lastFrameAt = performance.now();
    rafId = window.requestAnimationFrame(tick);
  }

  function drawFourPointStar(
    c: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    outerR: number,
    innerR: number,
    rot: number
  ): void {
    c.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = rot + (i * Math.PI) / 4;
      const r = i % 2 === 0 ? outerR : innerR;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    c.closePath();
    c.fill();
  }

  function renderSilkStrokeRun(c: CanvasRenderingContext2D, run: RibbonSample[]): void {
    if (run.length < 2) return;
    // Use seamless C1 midpoint quadratic segments with 'butt' caps so joints never double-stack alpha
    for (let i = 0; i < run.length - 1; i++) {
      const pCurr = run[i];
      const pNext = run[i + 1];
      const lifeFrac = Math.max(0, Math.min(1, 1 - (pCurr.age + pNext.age) * 0.5 / pNext.maxAge));
      const alpha = 0.42 * Math.pow(lifeFrac, 1.15);
      if (alpha <= 0.012) continue;

      const startX = i === 0 ? pCurr.x : (run[i - 1].x + pCurr.x) * 0.5;
      const startY = i === 0 ? pCurr.y : (run[i - 1].y + pCurr.y) * 0.5;
      const endX = i === run.length - 2 ? pNext.x : (pCurr.x + pNext.x) * 0.5;
      const endY = i === run.length - 2 ? pNext.y : (pCurr.y + pNext.y) * 0.5;

      c.beginPath();
      c.moveTo(startX, startY);
      c.quadraticCurveTo(pCurr.x, pCurr.y, endX, endY);
      c.lineWidth = 0.4 + 1.6 * lifeFrac; // 2.0px -> 0.4px taper
      c.strokeStyle = `rgba(${parsedColor.r}, ${parsedColor.g}, ${parsedColor.b}, ${alpha.toFixed(3)})`;
      c.shadowColor = `rgba(${parsedColor.r}, ${parsedColor.g}, ${parsedColor.b}, ${(0.40 * lifeFrac).toFixed(3)})`;
      c.shadowBlur = 6;
      c.stroke();
    }
  }

  function tick(now: number): void {
    if (disposed) {
      rafRunning = false;
      return;
    }
    spawnsThisFrame = 0;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameAt) / 1000));
    lastFrameAt = now;

    if (!ctx) {
      rafRunning = false;
      return;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    // 1. Update & render whisper-thin tapered silk line (in 'fluorescence' mode)
    for (let i = ribbon.length - 1; i >= 0; i--) {
      ribbon[i].age += dt;
      if (ribbon[i].age >= ribbon[i].maxAge) {
        ribbon.splice(i, 1);
      }
    }

    if (ribbon.length >= 2 && mode === 'fluorescence') {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';

      let runStart = 0;
      for (let i = 1; i <= ribbon.length; i++) {
        if (i === ribbon.length || ribbon[i].strokeId !== ribbon[runStart].strokeId) {
          renderSilkStrokeRun(ctx, ribbon.slice(runStart, i));
          runStart = i;
        }
      }
      ctx.restore();
    }

    // 2. Update & render translucent true-hue particles across all 3 modes ('source-over', ZERO white blow-out)
    const elapsedSec = now * 0.001;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        particles.splice(i, 1);
        continue;
      }

      const t = p.age / p.maxAge; // 0..1

      if (p.kind === 'star') {
        p.x += (p.vx + Math.sin(elapsedSec * 3.2 + p.phase) * 6) * dt;
        p.y += p.vy * dt;
        p.vx *= Math.exp(-dt * 2.4);
        p.vy *= Math.exp(-dt * 1.4);

        const twinkle = 0.78 + 0.22 * Math.sin(elapsedSec * p.freq + p.phase);
        const fadeIn = Math.min(1, t / 0.14);
        const fadeOut = 1 - t;
        const alpha = Math.min(0.55, 0.52 * fadeIn * fadeOut * twinkle);
        if (alpha <= 0.01) continue;

        const outerR = Math.max(1.1, p.size * (0.55 + 0.45 * (1 - t)));
        const hue = (parsedColor.h + p.hueOffset + 360) % 360;
        const sat = Math.max(76, parsedColor.s);
        const light = Math.min(74, Math.max(58, parsedColor.l + 8));

        // Subtle soft halo in cursorTrailColor (low alpha <= 0.16)
        const haloR = outerR * 1.45;
        const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, haloR);
        grad.addColorStop(0, `hsla(${hue}, ${sat}%, ${light}%, ${(alpha * 0.30).toFixed(3)})`);
        grad.addColorStop(1, `hsla(${hue}, ${sat}%, ${light}%, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, haloR, 0, Math.PI * 2);
        ctx.fill();

        // Crisp 4-point sparkle mote in true cursorTrailColor
        ctx.fillStyle = `hsla(${hue}, ${sat}%, ${Math.min(80, light + 6)}%, ${alpha.toFixed(3)})`;
        drawFourPointStar(ctx, p.x, p.y, outerR, outerR * 0.26, p.phase + p.age * p.spin);
      } else if (p.kind === 'flame') {
        // Slim, delicate rising ember wisp (radius: 4.5px -> 1.2px, alpha: 0.44 -> 0, warm core alpha <= 0.35)
        const sway = Math.sin(elapsedSec * p.freq + p.phase) * 14;
        p.x += (p.vx + sway) * dt;
        p.y += p.vy * dt;
        p.vx *= Math.exp(-dt * 2.0);

        const fadeIn = Math.min(1, t / 0.12);
        const env = fadeIn * Math.pow(1 - t, 1.05);
        const outerAlpha = Math.min(0.44, 0.44 * env);
        if (outerAlpha <= 0.01) continue;

        const radius = 1.2 + (p.size - 1.2) * (1 - t);
        const hue = (parsedColor.h + p.hueOffset + 360) % 360;
        const sat = Math.max(82, parsedColor.s);
        const baseLight = Math.min(68, Math.max(52, parsedColor.l));

        const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius);
        grad.addColorStop(0, `hsla(${(hue + 12) % 360}, ${sat}%, ${Math.min(76, baseLight + 12)}%, ${Math.min(0.35, 0.35 * env).toFixed(3)})`);
        grad.addColorStop(0.42, `hsla(${hue}, ${sat}%, ${baseLight}%, ${outerAlpha.toFixed(3)})`);
        grad.addColorStop(1, `hsla(${hue}, ${sat}%, ${Math.max(40, baseLight - 8)}%, 0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'bubble') {
        // Sparse, crystal-clear hollow micro-bubble (radius 4px-8.5px, fill alpha 0.05, 1.1px rim alpha 0.52, tiny catchlight dot)
        const wobble = Math.sin(p.age * p.freq + p.phase) * 10;
        p.x += (p.vx + wobble) * dt;
        p.y += p.vy * dt;
        p.vx *= Math.exp(-dt * 1.6);

        const fadeIn = Math.min(1, t / 0.14);
        const fadeOut = t > 0.72 ? (1 - t) / 0.28 : 1;
        const env = Math.max(0, fadeIn * fadeOut);
        if (env <= 0.015) continue;

        const r = p.size * (0.90 + 0.10 * fadeIn);
        const hue = (parsedColor.h + p.hueOffset + 360) % 360;
        const sat = Math.max(78, parsedColor.s);
        const light = Math.min(74, Math.max(58, parsedColor.l + 6));

        // Hollow translucent interior fill (alpha: 0.05)
        ctx.fillStyle = `rgba(${parsedColor.r}, ${parsedColor.g}, ${parsedColor.b}, ${(0.05 * env).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();

        // Thin 1.1px true-color rim (alpha: 0.52)
        ctx.strokeStyle = `hsla(${hue}, ${sat}%, ${light}%, ${(0.52 * env).toFixed(3)})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.stroke();

        // Tiny upper-left catchlight dot
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.46 * env).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x - r * 0.38, p.y - r * 0.38, Math.max(0.75, r * 0.12), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    if (particles.length === 0 && ribbon.length === 0) {
      rafRunning = false;
      return;
    }

    rafId = window.requestAnimationFrame(tick);
  }

  function pushPoint(clientX: number, clientY: number): void {
    if (disposed || mode === 'off') return;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;

    if (lastX === null || lastY === null || lastSpawnX === null || lastSpawnY === null) {
      lastX = clientX;
      lastY = clientY;
      lastSpawnX = clientX;
      lastSpawnY = clientY;
      accumDist = 0;
      accumRibbonDist = 0;
      pushRibbonSample(clientX, clientY);
      ensureLoopRunning();
      return;
    }

    const dx = clientX - lastX;
    const dy = clientY - lastY;
    const segDist = Math.hypot(dx, dy);
    if (segDist < 1.5) return;

    // 1. Update silk line samples every ~7px in 'fluorescence' mode
    if (mode === 'fluorescence') {
      accumRibbonDist += segDist;
      if (accumRibbonDist >= 7) {
        const rSteps = Math.min(4, Math.max(1, Math.floor(accumRibbonDist / 7)));
        for (let s = 1; s <= rSteps; s++) {
          const u = s / rSteps;
          pushRibbonSample(lastX + dx * u, lastY + dy * u);
        }
        accumRibbonDist = accumRibbonDist % 7;
      }
    }

    // 2. Strict distance-based particle spawn throttling (20px fluorescence, 14px flame, 26px bubble), max 3 per frame
    const spacing = getSpawnSpacingPx(mode);
    accumDist += segDist;
    if (accumDist >= spacing) {
      const wantedSteps = Math.floor(accumDist / spacing);
      const remainingBudget = Math.max(0, MAX_SPAWNS_PER_FRAME - spawnsThisFrame);
      const emitSteps = Math.min(wantedSteps, remainingBudget);

      const spanDx = clientX - lastSpawnX;
      const spanDy = clientY - lastSpawnY;
      for (let s = 1; s <= emitSteps; s++) {
        const u = s / emitSteps;
        spawnParticleAt(lastSpawnX + spanDx * u, lastSpawnY + spanDy * u, spanDx, spanDy);
        spawnsThisFrame += 1;
      }

      // Consume accumulated flick distance so fast sweeps stay airy and never dump queued particles later
      accumDist = accumDist % spacing;
      lastSpawnX = clientX;
      lastSpawnY = clientY;
    }

    lastX = clientX;
    lastY = clientY;
    ensureLoopRunning();
  }

  function emitDemoBurst(clientX: number, clientY: number): void {
    if (disposed || mode === 'off') return;
    endStroke();
    spawnsThisFrame = 0;
    // Sweep a graceful short 72px curve so preview emits 2-3 airy particles + silk wisp
    const steps = 6;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const angle = -0.55 + u * 1.1;
      const nx = clientX - 34 + u * 68;
      const ny = clientY + Math.sin(angle * 2.2) * 12;
      pushPoint(nx, ny);
    }
    endStroke();
  }

  function endStroke(): void {
    lastX = null;
    lastY = null;
    lastSpawnX = null;
    lastSpawnY = null;
    accumDist = 0;
    accumRibbonDist = 0;
    currentStrokeId += 1;
  }

  return {
    setConfig: (patch) => {
      if (patch.mode !== undefined) {
        const prev = mode;
        mode = patch.mode;
        accumDist = 0;
        accumRibbonDist = 0;
        if (mode !== 'fluorescence') {
          ribbon.length = 0;
        }
        if (mode === 'off' && prev !== 'off') {
          particles.length = 0;
          ribbon.length = 0;
          endStroke();
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, cssWidth, cssHeight);
          }
        }
      }
      if (patch.color !== undefined) {
        parsedColor = parseTrailColor(patch.color);
      }
    },
    getConfig: () => ({ mode, color: parsedColor.hex }),
    pushPoint: (x, y) => pushPoint(x, y),
    emitDemoBurst,
    endStroke,
    getDiagnostics: () => ({
      mode,
      color: parsedColor.hex,
      activeParticleCount: particles.length,
      activeRibbonPoints: ribbon.length,
      totalEmittedCount: totalEmitted,
      rafRunning,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
    }),
    dispose: () => {
      disposed = true;
      if (rafRunning) window.cancelAnimationFrame(rafId);
      rafRunning = false;
      window.removeEventListener('resize', onResize);
      particles.length = 0;
      ribbon.length = 0;
    },
  };
}
