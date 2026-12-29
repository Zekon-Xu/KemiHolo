import * as THREE from 'three';
import { createFourPointStarGeometry } from './kemiModel';
import { SPECTRUM_BAR_COUNT, SPECTRUM_MAX_HZ, SPECTRUM_MIN_HZ } from './audio';
import {
  applyObjectDissolveMaterialState,
  createFluorescentDissolveParticles,
  saveObjectOriginalMaterialState,
  type DissolveParticlesDiagnostics,
  type DissolvePresencePhase,
} from './dissolveVfx';

export interface StageFrustumBounds {
  centerX: number;
  centerY: number;
  halfWidth: number;
  halfHeight: number;
}

export interface AvatarAnchorSnapshot {
  headPos: THREE.Vector3;
  neckPos: THREE.Vector3;
  chestPos: THREE.Vector3;
  handsMidPos: THREE.Vector3;
  /** Normalized head scale (~0.58 for standard 2.12u avatar) */
  headScale: number;
  /** Live camera zoom factor (e.g. 1.32 full-body, 2.05+ close-up) */
  characterScale: number;
}

export interface BadgeDiagnostics {
  state: string;
  visible: boolean;
  center: { x: number; y: number; z: number };
  radius: number;
  diameter: number;
  opacity: number;
  frustum: StageFrustumBounds;
  bezelBounds: { minX: number; maxX: number; minY: number; maxY: number };
  insideBezel: boolean;
  clearOfFace: boolean;
  sweatDropVisible: boolean;
}

export interface SpectrumDiagnostics {
  enabled: boolean;
  visible: boolean;
  barCount: number;
  minFreqHz: number;
  maxFreqHz: number;
  spectrumZ: number;
  baselineY: number;
  backFloorY: number;
  railHalfSpan: number;
  backWallHalfW: number;
  firstBarLeftEdge?: number;
  lastBarRightEdge?: number;
  withinBackWall: boolean;
  maxHeightSetting: number;
  maxBarHeight: number;
  maxHeightRatio: number;
  avgEnergy: number;
  activeBarsCount: number;
  bandHeights: {
    subBass: number;
    bass: number;
    vocalMid: number;
    highTreble: number;
  };
}

export interface HoloStageEffects {
  root: THREE.Group;
  stageBoxGroup: THREE.Group;
  spectrumGroup: THREE.Group;
  plinthGroup: THREE.Group;
  pedestalRing: THREE.Mesh;
  auraRing: THREE.Mesh;
  magicCircle: THREE.Mesh;
  fireflyParticles: THREE.Points;
  questionIcon: THREE.Group;
  alertIcon: THREE.Group;
  sweatDrop: THREE.Group;
  thinkingStar: THREE.Group;
  thinkingParticles: THREE.Group;
  holoKeyboard: THREE.Group;
  codePlanes: THREE.Group;
  subagentGroup: THREE.Group;
  confettiGroup: THREE.Group;
  setCameraZ: (camZ: number) => void;
  setSubagentCount: (count: number) => void;
  setDioramaEnabled: (enabled: boolean) => void;
  setCharacterVisible: (visible: boolean) => void;
  setPedestalVisible: (visible: boolean) => void;
  setCharacterPropsSuppressed: (suppressed: boolean) => void;
  setDissolvePresence: (
    phase: DissolvePresencePhase,
    dissolveT: number,
    alpha: number,
    glowPulse: number,
    centerOffset?: { x: number; y: number; z: number }
  ) => void;
  getDissolveDiagnostics: () => DissolveParticlesDiagnostics;
  setCustomBackgroundActive: (active: boolean) => void;
  setSpectrumEnabled: (enabled: boolean) => void;
  setSpectrumMaxHeight: (ratio: number) => void;
  updateSpectrum: (dt: number, elapsed: number, bins: Float32Array | null) => void;
  getSpectrumDiagnostics: () => SpectrumDiagnostics;
  setSceneBrightness: (brightness: number) => void;
  syncStageFrame: (frame: StageFrustumBounds) => void;
  triggerConfetti: () => void;
  getBadgeDiagnostics: () => BadgeDiagnostics;
  update: (
    dt: number,
    elapsed: number,
    state: string,
    audioLevel: number,
    anchors?: AvatarAnchorSnapshot
  ) => void;
  dispose: () => void;
}

type BadgeKind = 'thinking' | 'working' | 'subagents' | 'waiting_input' | 'error' | 'celebrate';

/**
 * Soft radial glow CanvasTexture for additive particles & accent halos.
 */
function createRadialGlowTexture(
  coreRgba = 'rgba(255,255,255,1.0)',
  midRgba = 'rgba(110,231,183,0.55)',
  edgeRgba = 'rgba(16,185,129,0.0)'
): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, coreRgba);
    grad.addColorStop(0.28, midRgba);
    grad.addColorStop(0.66, midRgba.replace(/[\d.]+\)$/, '0.16)'));
    grad.addColorStop(1.0, edgeRgba);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Crisp 4-point starlight sparkle CanvasTexture for celebrate spiral motes, subagents, and badge accents.
 */
function createStarSparkleTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const c = size * 0.5;
    const bg = ctx.createRadialGradient(c, c, 0, c, c, c);
    bg.addColorStop(0.0, 'rgba(255,255,255,1.0)');
    bg.addColorStop(0.30, 'rgba(255,255,255,0.45)');
    bg.addColorStop(1.0, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = 'rgba(255,255,255,0.98)';
    ctx.beginPath();
    const outer = c * 0.86;
    const inner = c * 0.16;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const r = i % 2 === 0 ? outer : inner;
      const x = c + Math.cos(a) * r;
      const y = c + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawPolygonPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  sides: number,
  rotOffset = -Math.PI / 2
): void {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rotOffset + (i * Math.PI * 2) / sides;
    const x = cx + Math.cos(a) * radius;
    const y = cy + Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawFourPointStarPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  rotOffset = -Math.PI / 2
): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = rotOffset + (i * Math.PI) / 4;
    const r = i % 2 === 0 ? outerR : innerR;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawFivePointStarPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number
): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? outerR : innerR;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/**
 * Renders a razor-sharp 512x512 high-contrast Side Holo-Badge CanvasTexture specifically engineered
 * for 1-meter legibility on Companion 1's effective ~540P 40-view lenticular display.
 *
 * Uses a dark obsidian glass contrast medallion + thick double neon frame + bold vector glyph with
 * dark outline & neon core so it reads crystal-clear over any background without additive washout.
 */
function paintSideHoloBadgeCanvas(
  canvas: HTMLCanvasElement,
  kind: BadgeKind,
  subagentCount = 0
): void {
  const size = 512;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, size, size);
  const c = size * 0.5; // 256

  const themes: Record<
    BadgeKind,
    {
      primary: string;
      secondary: string;
      glowRgba: string;
      bgInner: string;
      bgOuter: string;
    }
  > = {
    thinking: {
      primary: '#a78bfa',
      secondary: '#38bdf8',
      glowRgba: 'rgba(167, 139, 250, 0.46)',
      bgInner: 'rgba(20, 16, 48, 0.90)',
      bgOuter: 'rgba(8, 10, 26, 0.88)',
    },
    working: {
      primary: '#34d399',
      secondary: '#67e8f9',
      glowRgba: 'rgba(52, 211, 153, 0.46)',
      bgInner: 'rgba(7, 36, 30, 0.90)',
      bgOuter: 'rgba(4, 16, 18, 0.88)',
    },
    subagents: {
      primary: '#38bdf8',
      secondary: '#facc15',
      glowRgba: 'rgba(56, 189, 248, 0.46)',
      bgInner: 'rgba(10, 26, 48, 0.90)',
      bgOuter: 'rgba(6, 12, 28, 0.88)',
    },
    waiting_input: {
      primary: '#fbbf24',
      secondary: '#fef08a',
      glowRgba: 'rgba(251, 191, 36, 0.50)',
      bgInner: 'rgba(42, 24, 6, 0.90)',
      bgOuter: 'rgba(18, 10, 4, 0.88)',
    },
    error: {
      primary: '#ff5a36',
      secondary: '#fdba74',
      glowRgba: 'rgba(255, 90, 54, 0.54)',
      bgInner: 'rgba(48, 10, 12, 0.92)',
      bgOuter: 'rgba(22, 5, 8, 0.90)',
    },
    celebrate: {
      primary: '#fde047',
      secondary: '#34d399',
      glowRgba: 'rgba(253, 224, 71, 0.50)',
      bgInner: 'rgba(34, 32, 10, 0.90)',
      bgOuter: 'rgba(12, 20, 14, 0.88)',
    },
  };

  const th = themes[kind];

  // 1. Soft outer neon aura bloom
  const outerGlow = ctx.createRadialGradient(c, c, 140, c, c, 250);
  outerGlow.addColorStop(0.0, th.glowRgba);
  outerGlow.addColorStop(0.65, th.glowRgba.replace(/[\d.]+\)$/, '0.16)'));
  outerGlow.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = outerGlow;
  ctx.fillRect(0, 0, size, size);

  // 2. Dark high-contrast obsidian-glass backing medallion (hexagonal for working, circular for others)
  const discR = 204;
  const bgGrad = ctx.createRadialGradient(c, c - 24, 18, c, c, discR);
  bgGrad.addColorStop(0.0, th.bgInner);
  bgGrad.addColorStop(1.0, th.bgOuter);
  ctx.fillStyle = bgGrad;

  if (kind === 'working') {
    drawPolygonPath(ctx, c, c, discR + 6, 6, -Math.PI / 2);
  } else {
    ctx.beginPath();
    ctx.arc(c, c, discR, 0, Math.PI * 2);
  }
  ctx.fill();

  // 3. Thick double glowing holographic border + cardinal tech accents
  ctx.save();
  ctx.shadowColor = th.primary;
  ctx.shadowBlur = 24;
  ctx.strokeStyle = th.primary;
  ctx.lineWidth = 14;

  if (kind === 'working') {
    drawPolygonPath(ctx, c, c, discR + 2, 6, -Math.PI / 2);
    ctx.stroke();
    ctx.shadowBlur = 8;
    ctx.strokeStyle = th.secondary;
    ctx.lineWidth = 4.5;
    drawPolygonPath(ctx, c, c, discR - 18, 6, -Math.PI / 2);
    ctx.stroke();
  } else {
    // Segmented outer holo-ring (4 bold arcs)
    ctx.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      const start = (i * Math.PI) / 2 + 0.13;
      const end = ((i + 1) * Math.PI) / 2 - 0.13;
      ctx.beginPath();
      ctx.arc(c, c, discR, start, end);
      ctx.stroke();
    }

    // Crisp inner continuous accent ring
    ctx.shadowBlur = 8;
    ctx.strokeStyle = th.secondary;
    ctx.globalAlpha = 0.86;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(c, c, discR - 20, 0, Math.PI * 2);
    ctx.stroke();

    // 4 cardinal glowing diamond pips in the arc gaps
    ctx.globalAlpha = 1.0;
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const px = c + Math.cos(a) * discR;
      const py = c + Math.sin(a) * discR;
      drawFourPointStarPath(ctx, px, py, 13, 5, 0);
      ctx.fill();
    }
  }
  ctx.restore();

  // 4. Bold, state-specific center emblem with dark contrast outline + bright white-neon fill
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (kind === 'thinking') {
    // Astrolabe inner dashed orbit + large 4-point Thought Star `✦` + 3 bold `• • •` dots
    ctx.save();
    ctx.strokeStyle = th.secondary;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 4;
    ctx.setLineDash([12, 10]);
    ctx.beginPath();
    ctx.arc(c, c - 16, 118, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Main bold 4-point star `✦`
    drawFourPointStarPath(ctx, c, c - 26, 98, 28, -Math.PI / 2);
    ctx.strokeStyle = 'rgba(5, 6, 20, 0.85)';
    ctx.lineWidth = 16;
    ctx.stroke();
    ctx.shadowColor = th.primary;
    ctx.shadowBlur = 24;
    const starGrad = ctx.createLinearGradient(c - 70, c - 110, c + 70, c + 50);
    starGrad.addColorStop(0.0, '#ffffff');
    starGrad.addColorStop(0.55, '#e9d5ff');
    starGrad.addColorStop(1.0, '#67e8f9');
    ctx.fillStyle = starGrad;
    ctx.fill();

    // Secondary mini sparkle at upper-right
    drawFourPointStarPath(ctx, c + 82, c - 86, 30, 9, -Math.PI / 2);
    ctx.fillStyle = '#67e8f9';
    ctx.fill();

    // Bold 3 pulsing thought dots `• • •` at bottom of medallion
    const dotXs = [c - 54, c, c + 54];
    dotXs.forEach((dx, idx) => {
      ctx.beginPath();
      ctx.arc(dx, c + 108, 16, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(5, 6, 20, 0.85)';
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.fillStyle = idx === 1 ? '#ffffff' : '#67e8f9';
      ctx.fill();
    });
  } else if (kind === 'working') {
    // Bold crisp vector `</>` code emblem inside hexagonal emerald holo-badge
    const drawCodeStroke = (color: string, width: number, blur: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.shadowColor = th.primary;
      ctx.shadowBlur = blur;

      // Left `<`
      ctx.beginPath();
      ctx.moveTo(c - 58, c - 54);
      ctx.lineTo(c - 114, c);
      ctx.lineTo(c - 58, c + 54);
      ctx.stroke();

      // Right `>`
      ctx.beginPath();
      ctx.moveTo(c + 58, c - 54);
      ctx.lineTo(c + 114, c);
      ctx.lineTo(c + 58, c + 54);
      ctx.stroke();

      // Center `/`
      ctx.beginPath();
      ctx.moveTo(c + 24, c - 74);
      ctx.lineTo(c - 24, c + 74);
      ctx.stroke();
    };

    drawCodeStroke('rgba(2, 12, 10, 0.90)', 36, 0);
    drawCodeStroke(th.primary, 25, 22);
    drawCodeStroke('#ffffff', 15, 6);

    // Sleek terminal status bar underneath
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#6ee7b7';
    ctx.fillRect(c - 64, c + 106, 84, 10);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(c + 30, c + 106, 34, 10);
  } else if (kind === 'subagents') {
    // Bold Lightning + Star Swarm Emblem (`⚡` + `✦×N`)
    // Upper-left lightning bolt `⚡`
    ctx.beginPath();
    ctx.moveTo(c - 10, c - 116);
    ctx.lineTo(c - 78, c - 12);
    ctx.lineTo(c - 22, c - 12);
    ctx.lineTo(c - 46, c + 72);
    ctx.lineTo(c + 34, c - 36);
    ctx.lineTo(c - 22, c - 36);
    ctx.closePath();
    ctx.strokeStyle = 'rgba(4, 10, 24, 0.92)';
    ctx.lineWidth = 16;
    ctx.stroke();
    ctx.shadowColor = '#38bdf8';
    ctx.shadowBlur = 22;
    const boltGrad = ctx.createLinearGradient(c - 70, c - 116, c + 30, c + 72);
    boltGrad.addColorStop(0.0, '#ffffff');
    boltGrad.addColorStop(0.5, '#fde047');
    boltGrad.addColorStop(1.0, '#38bdf8');
    ctx.fillStyle = boltGrad;
    ctx.fill();

    // Accent 4-point swarm star `✦` at upper-right
    drawFourPointStarPath(ctx, c + 68, c - 62, 42, 13, -Math.PI / 2);
    ctx.strokeStyle = 'rgba(4, 10, 24, 0.90)';
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // Bold `×N` swarm count badge at lower-right / bottom (exact live active subagent count)
    const safeSubCount = Math.max(0, Math.min(99, Math.round(Number.isFinite(subagentCount) ? subagentCount : 0)));
    const countLabel = `×${safeSubCount}`;
    ctx.font = '900 92px "Segoe UI", "Arial Black", "Microsoft YaHei UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(4, 10, 24, 0.95)';
    ctx.lineWidth = 18;
    ctx.strokeText(countLabel, c + 44, c + 74);
    ctx.shadowColor = '#38bdf8';
    ctx.shadowBlur = 16;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(countLabel, c + 44, c + 74);
  } else if (kind === 'waiting_input') {
    // Massive, unmistakable bold Warm-Gold `?` glyph
    ctx.font = '900 268px "Segoe UI", "Arial Black", "Microsoft YaHei UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(20, 10, 0, 0.92)';
    ctx.lineWidth = 26;
    ctx.strokeText('?', c, c + 12);

    ctx.shadowColor = '#fbbf24';
    ctx.shadowBlur = 28;
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 10;
    ctx.strokeText('?', c, c + 12);

    ctx.fillStyle = '#ffffff';
    ctx.fillText('?', c, c + 12);
  } else if (kind === 'error') {
    // Bold inner rounded warning triangle + huge Coral-Orange-Red `!` glyph (NO sweatdrop!)
    ctx.save();
    ctx.strokeStyle = 'rgba(253, 186, 116, 0.55)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(c, c - 134);
    ctx.lineTo(c + 122, c + 92);
    ctx.lineTo(c - 122, c + 92);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    ctx.font = '900 264px "Segoe UI", "Arial Black", "Microsoft YaHei UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(24, 4, 6, 0.94)';
    ctx.lineWidth = 26;
    ctx.strokeText('!', c, c + 14);

    ctx.shadowColor = '#ff5a36';
    ctx.shadowBlur = 30;
    ctx.strokeStyle = '#ff5a36';
    ctx.lineWidth = 11;
    ctx.strokeText('!', c, c + 14);

    ctx.fillStyle = '#ffffff';
    ctx.fillText('!', c, c + 14);
  } else if (kind === 'celebrate') {
    // Large gleaming 5-point Gold-Emerald Victory Star `★` + crisp `✔` sparkle check
    drawFivePointStarPath(ctx, c, c - 8, 118, 50);
    ctx.strokeStyle = 'rgba(14, 18, 6, 0.92)';
    ctx.lineWidth = 18;
    ctx.stroke();

    ctx.shadowColor = '#fde047';
    ctx.shadowBlur = 28;
    const vicGrad = ctx.createLinearGradient(c - 90, c - 118, c + 90, c + 100);
    vicGrad.addColorStop(0.0, '#ffffff');
    vicGrad.addColorStop(0.48, '#fde047');
    vicGrad.addColorStop(1.0, '#34d399');
    ctx.fillStyle = vicGrad;
    ctx.fill();

    // Bold emerald-white victory checkmark `✔` badge inside/over lower-right of star
    ctx.shadowColor = '#10b981';
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.moveTo(c - 34, c + 4);
    ctx.lineTo(c - 6, c + 34);
    ctx.lineTo(c + 46, c - 26);
    ctx.strokeStyle = 'rgba(8, 24, 16, 0.92)';
    ctx.lineWidth = 22;
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 12;
    ctx.stroke();
  }

  ctx.restore();
}

function createSideHoloBadgeTexture(
  kind: BadgeKind,
  subagentCount = 0
): { texture: THREE.CanvasTexture; canvas: HTMLCanvasElement } {
  const canvas = document.createElement('canvas');
  paintSideHoloBadgeCanvas(canvas, kind, subagentCount);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, canvas };
}

interface SideBadgeRig {
  group: THREE.Group;
  emblemSprite: THREE.Sprite;
  auraSprite: THREE.Sprite;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  motes: THREE.Sprite[];
}

function buildSideBadgeRig(
  badgeTex: THREE.Texture,
  glowTex: THREE.Texture,
  sparkleTex: THREE.Texture,
  accentHex: number,
  secondaryHex: number
): SideBadgeRig {
  const group = new THREE.Group();

  // High-contrast NormalBlending emblem core with toneMapped: false so ACESFilmic never dims neon colors on 540P!
  const emblemMat = new THREE.SpriteMaterial({
    map: badgeTex,
    color: 0xffffff,
    transparent: true,
    opacity: 0.98,
    blending: THREE.NormalBlending,
    toneMapped: false,
    depthTest: false,
    depthWrite: false,
  });
  const emblemSprite = new THREE.Sprite(emblemMat);
  emblemSprite.renderOrder = 18;
  group.add(emblemSprite);

  // Subtle soft neon back-aura behind the obsidian medallion
  const auraSprite = makeGlowSprite(glowTex, accentHex, 1.32, 0.36);
  auraSprite.position.z = -0.015;
  auraSprite.material.depthTest = false;
  auraSprite.renderOrder = 16;
  group.add(auraSprite);

  // 3D volumetric tilted holographic orbit ring around the badge
  const ringMat = new THREE.MeshBasicMaterial({
    color: secondaryHex,
    transparent: true,
    opacity: 0.68,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
  });
  const ringMesh = new THREE.Mesh(
    new THREE.TorusGeometry(0.49, 0.014, 10, 56, Math.PI * 1.55),
    ringMat
  );
  ringMesh.rotation.x = 0.42;
  ringMesh.rotation.y = -0.28;
  ringMesh.renderOrder = 19;
  group.add(ringMesh);

  // 3 bright orbiting starlight motes around the emblem perimeter
  const motes: THREE.Sprite[] = [];
  for (let i = 0; i < 3; i++) {
    const m = makeGlowSprite(
      sparkleTex,
      i % 2 === 0 ? accentHex : secondaryHex,
      0.16,
      0.88
    );
    m.material.depthTest = false;
    m.renderOrder = 20;
    group.add(m);
    motes.push(m);
  }

  group.visible = false;
  return { group, emblemSprite, auraSprite, ringMesh, ringMat, motes };
}

/**
 * High-contrast holographic touch-keyboard projection grid texture (visible on 540P!).
 */
function createHoloTouchGridTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 224;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 10, w * 0.5, h * 0.5, w * 0.52);
    bg.addColorStop(0.0, 'rgba(16, 185, 129, 0.32)');
    bg.addColorStop(0.75, 'rgba(45, 212, 191, 0.14)');
    bg.addColorStop(1.0, 'rgba(94, 234, 212, 0.0)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Bold glowing outer frame
    ctx.strokeStyle = 'rgba(167, 243, 208, 0.88)';
    ctx.lineWidth = 4.0;
    ctx.strokeRect(12, 12, w - 24, h - 24);

    // Crisp keycap outlines (3 rows x 10 cols + spacebar)
    ctx.strokeStyle = 'rgba(110, 231, 183, 0.72)';
    ctx.lineWidth = 2.6;
    const cols = 10;
    const padX = 26;
    const keyW = (w - padX * 2 - (cols - 1) * 6) / cols;
    const keyH = 38;
    for (let r = 0; r < 3; r++) {
      const y = 26 + r * (keyH + 8);
      const rowOffset = r === 1 ? 8 : r === 2 ? 16 : 0;
      const count = r === 2 ? 8 : cols;
      for (let c = 0; c < count; c++) {
        const x = padX + rowOffset + c * (keyW + 6);
        ctx.fillStyle = 'rgba(52, 211, 153, 0.16)';
        ctx.fillRect(x, y, keyW, keyH);
        ctx.strokeRect(x, y, keyW, keyH);
      }
    }
    ctx.fillStyle = 'rgba(103, 232, 249, 0.22)';
    ctx.fillRect(w * 0.26, 170, w * 0.48, 28);
    ctx.strokeRect(w * 0.26, 170, w * 0.48, 28);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Airy mint-cyan holographic code-stream card texture.
 */
function createAiryCodeStreamTexture(seed: number): THREE.CanvasTexture {
  const w = 256;
  const h = 176;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const bg = ctx.createLinearGradient(0, 0, w, 0);
    bg.addColorStop(0.0, 'rgba(16, 185, 129, 0.04)');
    bg.addColorStop(0.5, 'rgba(45, 212, 191, 0.18)');
    bg.addColorStop(1.0, 'rgba(16, 185, 129, 0.04)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = 'rgba(153, 246, 228, 0.62)';
    ctx.fillRect(18, 14, w - 36, 3);

    const lineColors = [
      'rgba(167, 243, 208, 0.78)',
      'rgba(103, 232, 249, 0.70)',
      'rgba(253, 230, 138, 0.65)',
      'rgba(110, 231, 183, 0.62)',
    ];
    for (let row = 0; row < 6; row++) {
      const y = 34 + row * 21;
      const indent = ((row + seed) % 3) * 18;
      const seg1 = 36 + ((row * 29 + seed * 17) % 64);
      const seg2 = 24 + ((row * 19 + seed * 31) % 52);
      ctx.fillStyle = lineColors[(row + seed) % lineColors.length];
      ctx.fillRect(22 + indent, y, seg1, 6);
      if (22 + indent + seg1 + 10 + seg2 < w - 20) {
        ctx.globalAlpha = 0.75;
        ctx.fillRect(22 + indent + seg1 + 10, y, seg2, 6);
        ctx.globalAlpha = 1.0;
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeGlowSprite(
  texture: THREE.Texture,
  colorHex: number,
  scale: number,
  opacity = 0.55
): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({
    map: texture,
    color: colorHex,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(scale, scale, 1);
  return sprite;
}

function createDioramaBackdropTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 768;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.44, 20, w * 0.5, h * 0.5, h * 0.62);
    bg.addColorStop(0.0, '#070f1a');
    bg.addColorStop(0.52, '#03070d');
    bg.addColorStop(1.0, '#010204');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(94, 234, 212, 0.062)';
    ctx.lineWidth = 1.1;
    const cols = 8;
    const rows = 12;
    for (let c = 1; c < cols; c++) {
      const x = (c / cols) * w;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let r = 1; r < rows; r++) {
      const y = (r / rows) * h;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(147, 197, 253, 0.105)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.34, w * 0.34, Math.PI, 0, false);
    ctx.lineTo(w * 0.84, h * 0.88);
    ctx.lineTo(w * 0.16, h * 0.88);
    ctx.closePath();
    ctx.stroke();

    for (let i = 0; i < 38; i++) {
      const sx = ((i * 137 + 43) % 460) + 26;
      const sy = ((i * 251 + 79) % 700) + 34;
      const sr = i % 3 === 0 ? 1.8 : 1.1;
      ctx.fillStyle = i % 4 === 0 ? 'rgba(253, 224, 71, 0.32)' : 'rgba(167, 243, 208, 0.27)';
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildHolographicStageBox(
  backdropTex: THREE.Texture,
  glowTex: THREE.Texture
): {
  group: THREE.Group;
  backWall: THREE.Mesh;
  frontBorderMat: THREE.LineBasicMaterial;
  cornerMat: THREE.MeshBasicMaterial;
  depthRailMat: THREE.LineBasicMaterial;
  syncFrame: (cx: number, cy: number, halfW: number, halfH: number) => void;
} {
  const group = new THREE.Group();
  group.name = 'HoloDioramaBox';

  const scaleRoot = new THREE.Group();
  group.add(scaleRoot);

  const zFront = 0.0;
  const zBack = -0.45;
  const frontInset = 0.93;
  const backInset = 0.80;

  const backWall = new THREE.Mesh(
    new THREE.PlaneGeometry(backInset * 2, backInset * 2),
    new THREE.MeshBasicMaterial({
      map: backdropTex,
      transparent: true,
      opacity: 0.66,
      depthWrite: false,
    })
  );
  backWall.position.set(0, 0, zBack);
  scaleRoot.add(backWall);

  const backPts = [
    new THREE.Vector3(-backInset, -backInset, zBack + 0.002),
    new THREE.Vector3(backInset, -backInset, zBack + 0.002),
    new THREE.Vector3(backInset, backInset, zBack + 0.002),
    new THREE.Vector3(-backInset, backInset, zBack + 0.002),
  ];
  const depthRailMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.19,
  });
  scaleRoot.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(backPts), depthRailMat));

  const railCoords: number[] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      railCoords.push(
        sx * frontInset, sy * frontInset, zFront,
        sx * backInset, sy * backInset, zBack
      );
    }
  }
  const railGeo = new THREE.BufferGeometry();
  railGeo.setAttribute('position', new THREE.Float32BufferAttribute(railCoords, 3));
  scaleRoot.add(new THREE.LineSegments(railGeo, depthRailMat));

  const floorGridPts: number[] = [];
  for (let i = -3; i <= 3; i++) {
    const t = i / 4;
    floorGridPts.push(
      t * frontInset, -frontInset, zFront,
      t * backInset, -backInset, zBack
    );
  }
  const floorGeo = new THREE.BufferGeometry();
  floorGeo.setAttribute('position', new THREE.Float32BufferAttribute(floorGridPts, 3));
  scaleRoot.add(new THREE.LineSegments(floorGeo, depthRailMat));

  const frontPts = [
    new THREE.Vector3(-frontInset, -frontInset, zFront),
    new THREE.Vector3(frontInset, -frontInset, zFront),
    new THREE.Vector3(frontInset, frontInset, zFront),
    new THREE.Vector3(-frontInset, frontInset, zFront),
  ];
  const frontBorderMat = new THREE.LineBasicMaterial({
    color: 0x5eead4,
    transparent: true,
    opacity: 0.20,
  });
  scaleRoot.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(frontPts), frontBorderMat));

  const cornerMat = new THREE.MeshBasicMaterial({
    color: 0x99f6e4,
    transparent: true,
    opacity: 0.28,
  });
  const armLen = 0.11;
  const armThick = 0.011;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const hBar = new THREE.Mesh(new THREE.PlaneGeometry(armLen, armThick), cornerMat);
      hBar.position.set(sx * (frontInset - armLen * 0.5), sy * frontInset, zFront + 0.005);
      scaleRoot.add(hBar);

      const vBar = new THREE.Mesh(new THREE.PlaneGeometry(armThick, armLen), cornerMat);
      vBar.position.set(sx * frontInset, sy * (frontInset - armLen * 0.5), zFront + 0.005);
      scaleRoot.add(vBar);
    }
  }

  const fgOffsets = [
    [-0.78, 0.72, 0.22],
    [0.80, 0.64, 0.24],
    [-0.82, -0.58, 0.20],
    [0.76, -0.68, 0.23],
  ];
  for (let i = 0; i < fgOffsets.length; i++) {
    const [fx, fy, fz] = fgOffsets[i];
    const bokeh = makeGlowSprite(glowTex, i % 2 === 0 ? 0x6ee7b7 : 0xfde68a, 0.09, 0.22);
    bokeh.position.set(fx, fy, fz);
    scaleRoot.add(bokeh);
  }

  function syncFrame(cx: number, cy: number, halfW: number, halfH: number): void {
    group.position.set(cx, cy, 0);
    scaleRoot.scale.set(Math.max(0.2, halfW), Math.max(0.2, halfH), 1.0);
  }

  return { group, backWall, frontBorderMat, cornerMat, depthRailMat, syncFrame };
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.78)');
    grad.addColorStop(0.45, 'rgba(0, 0, 0, 0.42)');
    grad.addColorStop(0.78, 'rgba(0, 0, 0, 0.10)');
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return new THREE.CanvasTexture(canvas);
}

function buildMinimalistPlinth(
  glowTex: THREE.Texture,
  shadowTex: THREE.Texture
): {
  plinthGroup: THREE.Group;
  plinthBaseGroup: THREE.Group;
  ledRing: THREE.Mesh;
  ambientPool: THREE.Mesh;
} {
  const plinthGroup = new THREE.Group();
  const plinthBaseGroup = new THREE.Group();
  plinthGroup.add(plinthBaseGroup);

  const profile = [
    new THREE.Vector2(0.0, -1.208),
    new THREE.Vector2(0.695, -1.208),
    new THREE.Vector2(0.680, -1.162),
    new THREE.Vector2(0.640, -1.152),
    new THREE.Vector2(0.640, -1.142),
    new THREE.Vector2(0.652, -1.132),
    new THREE.Vector2(0.622, -1.122),
    new THREE.Vector2(0.0, -1.122),
  ];
  const plinthGeo = new THREE.LatheGeometry(profile, 64);
  plinthGeo.computeVertexNormals();

  const obsidianMat = new THREE.MeshStandardMaterial({
    color: 0x070a10,
    roughness: 0.34,
    metalness: 0.46,
  });
  plinthBaseGroup.add(new THREE.Mesh(plinthGeo, obsidianMat));

  const topPlate = new THREE.Mesh(
    new THREE.CylinderGeometry(0.605, 0.605, 0.004, 64),
    new THREE.MeshStandardMaterial({
      color: 0x0b1018,
      roughness: 0.42,
      metalness: 0.32,
    })
  );
  topPlate.position.set(0, -1.121, 0);
  plinthBaseGroup.add(topPlate);

  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.76, 0.68),
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    })
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.set(0, -1.118, 0.02);
  plinthBaseGroup.add(contactShadow);
  saveObjectOriginalMaterialState(plinthBaseGroup);

  const ledRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.646, 0.0055, 12, 72),
    new THREE.MeshBasicMaterial({
      color: 0x4fd1c5,
      transparent: true,
      opacity: 0.34,
    })
  );
  ledRing.rotation.x = Math.PI / 2;
  ledRing.position.set(0, -1.147, 0);
  plinthGroup.add(ledRing);

  const ambientPool = new THREE.Mesh(
    new THREE.PlaneGeometry(2.2, 1.4),
    new THREE.MeshBasicMaterial({
      map: glowTex,
      color: 0x2dd4bf,
      transparent: true,
      opacity: 0.05,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  ambientPool.rotation.x = -Math.PI / 2;
  ambientPool.position.set(0, -1.212, 0);
  plinthGroup.add(ambientPool);

  plinthGroup.scale.set(1.0, 1.0, 0.46);
  return { plinthGroup, plinthBaseGroup, ledRing, ambientPool };
}

/**
 * Computes the dedicated Side Holo-Badge slot BESIDE the character at shoulder-to-cheek height:
 * - Large, high-contrast badge diameter (~45% of frustum halfWidth, capped cleanly in landscape)
 * - Positioned cleanly outside the character's face & shoulder silhouette
 * - Strictly clamped inside the 3D showcase bezel (`0.93 * halfWidth/halfHeight`) with safe margin
 *   at BOTH 1.32x full-body and 2.12x close-up zoom!
 */
function computeSideBadgeSlot(
  outPos: THREE.Vector3,
  frustum: StageFrustumBounds,
  headPos: THREE.Vector3,
  chestPos: THREE.Vector3,
  hs: number,
  elapsed: number
): { diameter: number; radius: number; sideSign: number } {
  const bezelHalfW = frustum.halfWidth * 0.93;
  const bezelHalfH = frustum.halfHeight * 0.93;

  // Oversized 540P-legible diameter: ~0.37u at 1.32x full-body, ~0.225u at 2.12x close-up (~24% of screen width!)
  const diameter = THREE.MathUtils.clamp(
    Math.min(frustum.halfWidth * 0.48, frustum.halfHeight * 0.35),
    0.20,
    0.45
  );
  // Visual medallion occupies ~84% of the 512x512 canvas quad
  const visualRadius = diameter * 0.44;

  const padX = Math.max(0.012, frustum.halfWidth * 0.026);
  const padY = Math.max(0.018, frustum.halfHeight * 0.032);
  const minSafeX = frustum.centerX - bezelHalfW + padX + visualRadius;
  const maxSafeX = frustum.centerX + bezelHalfW - padX - visualRadius;
  const minSafeY = frustum.centerY - bezelHalfH + padY + visualRadius;
  const maxSafeY = frustum.centerY + bezelHalfH - padY - visualRadius;

  const charX = THREE.MathUtils.lerp(chestPos.x, headPos.x, 0.65);
  const roomRight = frustum.centerX + bezelHalfW - charX;
  const roomLeft = charX - (frustum.centerX - bezelHalfW);
  // Prefer screen-right (+1), flipping to screen-left (-1) only if user panned character far right
  const sideSign = roomRight >= roomLeft * 0.68 ? 1 : -1;

  // Sit cleanly outside shoulder/hair silhouette (~63% toward bezel), clamped strictly inside bezel
  const clearanceFromBody = Math.max(0.35 * hs + visualRadius * 0.90, frustum.halfWidth * 0.63);
  let x = charX + sideSign * clearanceFromBody;
  if (minSafeX < maxSafeX) {
    x = THREE.MathUtils.clamp(x, minSafeX, maxSafeX);
  }

  // At 1.32x full-body, sit at shoulder-to-cheek level (0.64); at 2.05x+ close-up, glide slightly higher (0.82)
  // above her puffy shoulder ruffle where the head/hair silhouette is narrower!
  const closeUpT = THREE.MathUtils.clamp((0.68 - frustum.halfWidth) / 0.22, 0, 1);
  const verticalMix = THREE.MathUtils.lerp(0.64, 0.84, closeUpT);
  const bob = Math.sin(elapsed * 2.2) * (0.016 * (diameter / 0.36));
  let y = THREE.MathUtils.lerp(chestPos.y, headPos.y, verticalMix) + bob;
  if (minSafeY < maxSafeY) {
    y = THREE.MathUtils.clamp(y, minSafeY, maxSafeY);
  }

  // Extra face-oval guard so even at extreme close-up zoom the badge never overlaps her face
  const faceClearX = 0.24 * hs + visualRadius * 0.92;
  if (Math.abs(x - headPos.x) < faceClearX && Math.abs(y - headPos.y) < 0.26 * hs + visualRadius) {
    x = headPos.x + sideSign * faceClearX;
    if (minSafeX < maxSafeX) {
      x = THREE.MathUtils.clamp(x, minSafeX, maxSafeX);
    }
  }

  // Anchor just +0.07 in front of chest zero-parallax focal plane for crisp 40-view lenticular sharpness
  const z = THREE.MathUtils.clamp(chestPos.z + 0.07, -0.12, 0.22);
  outPos.set(x, y, z);

  return { diameter, radius: visualRadius, sideSign };
}

/**
 * Clamp secondary world XY particles/cards inside the showcase bezel and outside the face oval.
 */
function clampToSafeViewportAndExcludeFace(
  pos: THREE.Vector2,
  radius: number,
  frustum: StageFrustumBounds,
  headPos: THREE.Vector3,
  hs: number,
  preferSide = 1
): void {
  const margin = 0.085 * Math.min(frustum.halfWidth, frustum.halfHeight);
  const minX = frustum.centerX - frustum.halfWidth + margin + radius;
  const maxX = frustum.centerX + frustum.halfWidth - margin - radius;
  const minY = frustum.centerY - frustum.halfHeight + margin + radius;
  const maxY = frustum.centerY + frustum.halfHeight - margin - radius;

  if (minX < maxX) pos.x = THREE.MathUtils.clamp(pos.x, minX, maxX);
  if (minY < maxY) pos.y = THREE.MathUtils.clamp(pos.y, minY, maxY);

  const dx = pos.x - headPos.x;
  const dy = pos.y - headPos.y;
  const faceHalfW = 0.28 * hs + radius * 0.4;
  const faceBot = -0.15 * hs - radius * 0.3;
  const faceTop = 0.22 * hs + radius * 0.3;
  if (Math.abs(dx) < faceHalfW && dy > faceBot && dy < faceTop) {
    const dir = dx === 0 ? preferSide : Math.sign(dx);
    pos.x = headPos.x + dir * faceHalfW;
    if (minX < maxX) pos.x = THREE.MathUtils.clamp(pos.x, minX, maxX);
  }
}

/**
 * Create all 540P-optimized oversized Side Holo-Badges + cohesive 3D stage effects.
 */
export function createHoloStageEffects(): HoloStageEffects {
  const root = new THREE.Group();
  root.name = 'HoloStageEffects';

  const glowTexture = createRadialGlowTexture(
    'rgba(255,255,255,1.0)',
    'rgba(110,231,183,0.55)',
    'rgba(16,185,129,0.0)'
  );
  const starSparkleTex = createStarSparkleTexture();
  const touchGridTex = createHoloTouchGridTexture();
  const codeStreamTexL = createAiryCodeStreamTexture(1);
  const codeStreamTexR = createAiryCodeStreamTexture(3);
  const contactShadowTexture = createContactShadowTexture();
  const dioramaBackdropTexture = createDioramaBackdropTexture();

  // 6 high-contrast 512x512 Side Holo-Badge CanvasTextures
  const thinkingBadgeTex = createSideHoloBadgeTexture('thinking');
  const workingBadgeTex = createSideHoloBadgeTexture('working');
  const subagentsBadgeTex = createSideHoloBadgeTexture('subagents', 3);
  const waitingBadgeTex = createSideHoloBadgeTexture('waiting_input');
  const errorBadgeTex = createSideHoloBadgeTexture('error');
  const celebrateBadgeTex = createSideHoloBadgeTexture('celebrate');

  // Live frustum cache (updated every frame via syncStageFrame)
  let currentFrustum: StageFrustumBounds = {
    centerX: 0,
    centerY: 0.02,
    halfWidth: 0.77,
    halfHeight: 1.36,
  };
  let currentCamZ = 11.4;

  // 3-Plane Holographic Showcase Box (dimmed ~40% for deep restful obsidian contrast)
  let stageBrightnessFactor = 1.0;
  let dioramaSettingEnabled = true;
  let characterStageVisible = true;
  let pedestalSettingEnabled = true;
  let characterPropsSuppressed = false;
  let customBgActive = false;

  const stageBox = buildHolographicStageBox(dioramaBackdropTexture, glowTexture);
  const stageBoxGroup = stageBox.group;
  root.add(stageBoxGroup);

  const backdropAura = makeGlowSprite(glowTexture, 0x2dd4bf, 2.1, 0.036);
  backdropAura.position.set(0, 0.18, -0.34);
  root.add(backdropAura);

  // -------------------------------------------------------------------------
  // 128-BAR HI-FI ULTRA-FINE LASER HOLOGRAPHIC SPECTRUM (THREE.InstancedMesh, z = -0.438)
  // Placed physically flush right in front of the showcase back wall (zBack = -0.45),
  // bottom baseline anchored directly on the back wall's bottom horizontal perspective line
  // (`backFloorY = centerY - halfHeight * 0.80`), and horizontal span strictly clamped inside
  // `[-backWallHalfW, +backWallHalfW]` (`halfWidth * 0.80`) so it NEVER exceeds the inner back-wall line!
  // -------------------------------------------------------------------------
  const STAGE_BACK_Z = -0.45;
  const STAGE_BACK_INSET = 0.80;
  const SPECTRUM_INIT_BASE_Y = -1.068;
  const SPECTRUM_Z = -0.438;
  let spectrumEnabled = true;
  let spectrumMaxHeightRatio = 0.68;
  let lastSpectrumBaseY = SPECTRUM_INIT_BASE_Y;
  let lastBackFloorY = SPECTRUM_INIT_BASE_Y;
  let lastRailHalfSpan = 0.616;
  let lastBackWallHalfW = 0.616;
  let lastFirstBarLeftEdge = -0.616;
  let lastBarRightEdge = 0.616;
  let lastSpectrumMaxH = 0;
  let lastSpectrumMaxRatio = 0;
  let lastSpectrumAvg = 0;
  let lastActiveBarsCount = 0;
  let lastBandHeights = { subBass: 0, bass: 0, vocalMid: 0, highTreble: 0 };

  // Crisp vertical laser bar gradient texture (translucent base -> vibrant core -> luminous tip)
  const barGradCanvas = document.createElement('canvas');
  barGradCanvas.width = 16;
  barGradCanvas.height = 128;
  const barGradCtx = barGradCanvas.getContext('2d');
  if (barGradCtx) {
    const g = barGradCtx.createLinearGradient(0, 128, 0, 0);
    g.addColorStop(0.0, 'rgba(255, 255, 255, 0.30)');
    g.addColorStop(0.32, 'rgba(255, 255, 255, 0.72)');
    g.addColorStop(0.84, 'rgba(255, 255, 255, 0.95)');
    g.addColorStop(1.0, 'rgba(255, 255, 255, 1.0)');
    barGradCtx.fillStyle = g;
    barGradCtx.fillRect(0, 0, 16, 128);
  }
  const barGradTex = new THREE.CanvasTexture(barGradCanvas);
  barGradTex.colorSpace = THREE.SRGBColorSpace;

  const spectrumGroup = new THREE.Group();
  spectrumGroup.name = 'HoloBackgroundSpectrum';
  spectrumGroup.position.set(0, 0, SPECTRUM_Z);
  root.add(spectrumGroup);

  // Crisp glowing baseline laser rail behind plinth (fades cleanly to 0 when silent!)
  const baseRailMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    depthWrite: false,
  });
  const baseRailMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.006), baseRailMat);
  baseRailMesh.position.set(0, SPECTRUM_INIT_BASE_Y, 0);
  spectrumGroup.add(baseRailMesh);

  // Soft ambient neon back-glow behind the equalizer bars (0 opacity when silent!)
  const spectrumBackGlow = makeGlowSprite(glowTexture, 0x38bdf8, 1.85, 0.0);
  spectrumBackGlow.position.set(0, SPECTRUM_INIT_BASE_Y + 0.42, -0.006);
  spectrumGroup.add(spectrumBackGlow);

  // Unit-height geometries for 1-draw-call InstancedMesh rendering
  const unitBarGeo = new THREE.PlaneGeometry(1, 1);
  unitBarGeo.translate(0, 0.5, 0);
  const reflBarGeo = new THREE.PlaneGeometry(1, 1);
  reflBarGeo.translate(0, -0.5, 0);
  const capGeo = new THREE.PlaneGeometry(1, 1);

  const barInstMat = new THREE.MeshBasicMaterial({
    map: barGradTex,
    color: 0xffffff,
    transparent: true,
    opacity: 0.88,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const capInstMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.96,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const reflInstMat = new THREE.MeshBasicMaterial({
    map: barGradTex,
    color: 0xffffff,
    transparent: true,
    opacity: 0.24,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const barsInstancedMesh = new THREE.InstancedMesh(unitBarGeo, barInstMat, SPECTRUM_BAR_COUNT);
  const capsInstancedMesh = new THREE.InstancedMesh(capGeo, capInstMat, SPECTRUM_BAR_COUNT);
  const reflsInstancedMesh = new THREE.InstancedMesh(reflBarGeo, reflInstMat, SPECTRUM_BAR_COUNT);
  barsInstancedMesh.frustumCulled = false;
  capsInstancedMesh.frustumCulled = false;
  reflsInstancedMesh.frustumCulled = false;
  spectrumGroup.add(barsInstancedMesh, capsInstancedMesh, reflsInstancedMesh);

  const peakHeights = new Float32Array(SPECTRUM_BAR_COUNT);
  const peakVelocities = new Float32Array(SPECTRUM_BAR_COUNT);
  const baseBarColors: THREE.Color[] = [];
  const baseCapColors: THREE.Color[] = [];

  const colorStops = [
    new THREE.Color('#06b6d4'), // Deep Cyber Cyan (20 Hz Sub-bass)
    new THREE.Color('#22d3ee'), // Electric Cyan (Bass)
    new THREE.Color('#34d399'), // Firefly Emerald Mint (Low-mids)
    new THREE.Color('#60a5fa'), // Starlight Sky Neon (Vocals 1-3 kHz)
    new THREE.Color('#a855f7'), // Astral Neon Violet (Presence 4-9 kHz)
    new THREE.Color('#f472b6'), // Sakura Rose Magenta (Air 10-20 kHz)
  ];

  const whiteCol = new THREE.Color('#ffffff');
  const tmpInstMatrix = new THREE.Matrix4();
  const tmpInstPos = new THREE.Vector3();
  const tmpInstQuat = new THREE.Quaternion();
  const tmpInstScale = new THREE.Vector3();
  const tmpInstColor = new THREE.Color();
  let smoothedRailPresence = 0;

  for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
    const u = i / (SPECTRUM_BAR_COUNT - 1);
    const scaledU = u * (colorStops.length - 1);
    const cIdx = Math.min(colorStops.length - 2, Math.floor(scaledU));
    const cFrac = scaledU - cIdx;
    const barColor = colorStops[cIdx].clone().lerp(colorStops[cIdx + 1], cFrac);
    const capColor = barColor.clone().lerp(whiteCol, 0.65);
    baseBarColors.push(barColor);
    baseCapColors.push(capColor);

    // Initialize all instances cleanly collapsed at 0 scale (zero fake wave on boot!)
    tmpInstScale.set(0, 0, 0);
    tmpInstPos.set(0, SPECTRUM_INIT_BASE_Y, 0);
    tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
    barsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
    capsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
    reflsInstancedMesh.setMatrixAt(i, tmpInstMatrix);

    barsInstancedMesh.setColorAt(i, barColor);
    capsInstancedMesh.setColorAt(i, capColor);
    reflsInstancedMesh.setColorAt(i, barColor);
    peakHeights[i] = 0;
    peakVelocities[i] = 0;
  }
  barsInstancedMesh.instanceMatrix.needsUpdate = true;
  capsInstancedMesh.instanceMatrix.needsUpdate = true;
  reflsInstancedMesh.instanceMatrix.needsUpdate = true;
  if (barsInstancedMesh.instanceColor) barsInstancedMesh.instanceColor.needsUpdate = true;
  if (capsInstancedMesh.instanceColor) capsInstancedMesh.instanceColor.needsUpdate = true;
  if (reflsInstancedMesh.instanceColor) reflsInstancedMesh.instanceColor.needsUpdate = true;

  function updateSpectrum(dt: number, elapsed: number, bins: Float32Array | null): void {
    spectrumGroup.visible = spectrumEnabled;
    if (!spectrumEnabled) {
      lastSpectrumMaxH = 0;
      lastSpectrumMaxRatio = 0;
      lastSpectrumAvg = 0;
      lastActiveBarsCount = 0;
      lastBandHeights = { subBass: 0, bass: 0, vocalMid: 0, highTreble: 0 };
      return;
    }

    // Exact perspective projection of the showcase back wall (zBack = -0.45, STAGE_BACK_INSET = 0.80)
    // onto z = SPECTRUM_Z (-0.438) using live camera Z (`safeCamZ`), with ZERO shrinkage so the baseline
    // rail & outer edges of bar 0 and bar 127 align 100.0% flush corner-to-corner with the back wall!
    const safeCamZ = Math.max(4.0, currentCamZ);
    const projRatio = (safeCamZ - SPECTRUM_Z) / (safeCamZ - STAGE_BACK_Z);
    const effHalfW = Math.max(0.20, currentFrustum.halfWidth);
    const effHalfH = Math.max(0.20, currentFrustum.halfHeight);
    const projectedBackHalfW = effHalfW * STAGE_BACK_INSET * projRatio;
    const projectedBackHalfH = effHalfH * STAGE_BACK_INSET * projRatio;
    const projectedBackFloorY = currentFrustum.centerY - projectedBackHalfH;
    const backCeilingY = currentFrustum.centerY + projectedBackHalfH;

    const totalHalfSpan = projectedBackHalfW;
    const totalWidth = totalHalfSpan * 2;
    const pitchRatio = 0.64;
    const stepX = totalWidth / (SPECTRUM_BAR_COUNT - 1 + pitchRatio);
    const barWidth = stepX * pitchRatio;
    const capHeight = Math.max(0.008, barWidth * 1.15);
    const startX = currentFrustum.centerX - totalHalfSpan + barWidth * 0.5;
    const spectrumBaseY = projectedBackFloorY;

    lastSpectrumBaseY = Number(spectrumBaseY.toFixed(4));
    lastBackFloorY = Number(projectedBackFloorY.toFixed(4));
    lastRailHalfSpan = Number(totalHalfSpan.toFixed(4));
    lastBackWallHalfW = Number(projectedBackHalfW.toFixed(4));
    lastFirstBarLeftEdge = Number((startX - barWidth * 0.5).toFixed(4));
    lastBarRightEdge = Number((startX + (SPECTRUM_BAR_COUNT - 1) * stepX + barWidth * 0.5).toFixed(4));

    baseRailMesh.position.set(currentFrustum.centerX, spectrumBaseY, 0);
    baseRailMesh.scale.x = totalWidth;
    spectrumBackGlow.position.set(currentFrustum.centerX, spectrumBaseY + 0.42, -0.006);

    // Dynamic max world height scaled by user's `spectrumMaxHeightRatio` (0.30..1.00, default 0.68):
    // When stageBox is visible, ceiling reaches up to the back-wall top horizontal edge (`backCeilingY`);
    // when character/stageBox is hidden in pure music-visualizer mode, reaches up to 95% of full window top!
    const stageTopY = stageBoxGroup.visible
      ? backCeilingY * 0.985
      : currentFrustum.centerY + currentFrustum.halfHeight * 0.95;
    const maxAvailableH = Math.max(0.80, stageTopY - spectrumBaseY);
    const dynamicMaxH = Math.min(maxAvailableH, maxAvailableH * spectrumMaxHeightRatio * 1.22);

    let maxH = 0;
    let maxPeak = 0;
    let sumEnergy = 0;
    let activeCount = 0;
    let maxSubBass = 0;
    let maxBass = 0;
    let maxVocalMid = 0;
    let maxHighTreble = 0;

    for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
      const rawBin = bins && i < bins.length ? bins[i] : 0;
      const energy = rawBin > 0.001 ? THREE.MathUtils.clamp(rawBin, 0, 1.0) : 0;
      sumEnergy += energy;

      const targetH = energy > 0 ? energy * dynamicMaxH : 0;
      if (targetH > maxH) maxH = targetH;
      if (targetH > 0.005) activeCount++;

      if (i < 22) {
        if (targetH > maxSubBass) maxSubBass = targetH;
      } else if (i < 52) {
        if (targetH > maxBass) maxBass = targetH;
      } else if (i < 92) {
        if (targetH > maxVocalMid) maxVocalMid = targetH;
      } else {
        if (targetH > maxHighTreble) maxHighTreble = targetH;
      }

      const x = startX + i * stepX;

      // 1. Main Laser Bar Instance (strictly 0 height when silent!)
      if (targetH > 0.0008) {
        tmpInstPos.set(x, spectrumBaseY, 0);
        tmpInstScale.set(barWidth, targetH, 1);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        barsInstancedMesh.setMatrixAt(i, tmpInstMatrix);

        const lum = THREE.MathUtils.clamp((0.56 + energy * 0.56) * stageBrightnessFactor, 0.35, 1.25);
        tmpInstColor.copy(baseBarColors[i]).multiplyScalar(lum);
        barsInstancedMesh.setColorAt(i, tmpInstColor);
      } else {
        tmpInstPos.set(x, spectrumBaseY, 0);
        tmpInstScale.set(0, 0, 0);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        barsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
      }

      // 2. Peak-hold Micro-Dot Instance with smooth gravity decay to exact 0
      if (targetH > 0.0008 && targetH >= peakHeights[i]) {
        peakHeights[i] = targetH + 0.011;
        peakVelocities[i] = 0;
      } else if (peakHeights[i] > 0) {
        const grav = targetH <= 0.0008 ? 2.6 : 1.35;
        peakVelocities[i] += dt * grav;
        peakHeights[i] = Math.max(targetH, peakHeights[i] - peakVelocities[i] * dt);
        if (targetH <= 0.0008 && peakHeights[i] < 0.003) {
          peakHeights[i] = 0;
          peakVelocities[i] = 0;
        }
      }

      if (peakHeights[i] > maxPeak) maxPeak = peakHeights[i];

      if (peakHeights[i] > 0.002) {
        tmpInstPos.set(x, spectrumBaseY + peakHeights[i], 0.003);
        tmpInstScale.set(barWidth, capHeight, 1);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        capsInstancedMesh.setMatrixAt(i, tmpInstMatrix);

        const capLum = THREE.MathUtils.clamp(
          (0.68 + Math.min(1, peakHeights[i] / Math.max(0.2, dynamicMaxH)) * 0.42) *
            stageBrightnessFactor,
          0.35,
          1.25
        );
        tmpInstColor.copy(baseCapColors[i]).multiplyScalar(capLum);
        capsInstancedMesh.setColorAt(i, tmpInstColor);
      } else {
        tmpInstPos.set(x, spectrumBaseY, 0.003);
        tmpInstScale.set(0, 0, 0);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        capsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
      }

      // 3. Soft Mirrored Floor Reflection Instance along showcase floor deck (strictly 0 when silent!)
      if (targetH > 0.0008) {
        tmpInstPos.set(x, spectrumBaseY - 0.004, 0);
        tmpInstScale.set(barWidth, Math.min(0.22, targetH * 0.20), 1);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        reflsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
      } else {
        tmpInstPos.set(x, spectrumBaseY - 0.004, 0);
        tmpInstScale.set(0, 0, 0);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        reflsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
      }
    }

    barsInstancedMesh.instanceMatrix.needsUpdate = true;
    capsInstancedMesh.instanceMatrix.needsUpdate = true;
    reflsInstancedMesh.instanceMatrix.needsUpdate = true;
    if (barsInstancedMesh.instanceColor) barsInstancedMesh.instanceColor.needsUpdate = true;
    if (capsInstancedMesh.instanceColor) capsInstancedMesh.instanceColor.needsUpdate = true;

    const stageFullH = Math.max(0.5, currentFrustum.halfHeight * 2);
    lastSpectrumMaxH = Number(maxH.toFixed(4));
    lastSpectrumMaxRatio = Number((maxH / stageFullH).toFixed(4));
    lastSpectrumAvg = Number((sumEnergy / SPECTRUM_BAR_COUNT).toFixed(4));
    lastActiveBarsCount = activeCount;
    lastBandHeights = {
      subBass: Number(maxSubBass.toFixed(4)),
      bass: Number(maxBass.toFixed(4)),
      vocalMid: Number(maxVocalMid.toFixed(4)),
      highTreble: Number(maxHighTreble.toFixed(4)),
    };

    // Smoothly fade baseline rail & back-glow to 0 when silent so paused state has an invisible baseline!
    const hasVisualActivity = maxH > 0.001 || maxPeak > 0.002 ? 1 : 0;
    const railAlpha = hasVisualActivity > smoothedRailPresence ? 1 - Math.exp(-dt * 14) : 1 - Math.exp(-dt * 7);
    smoothedRailPresence += (hasVisualActivity - smoothedRailPresence) * railAlpha;
    if (smoothedRailPresence < 0.003) smoothedRailPresence = 0;

    spectrumBackGlow.material.opacity = customBgActive
      ? 0
      : smoothedRailPresence *
        THREE.MathUtils.clamp((0.06 + lastSpectrumAvg * 0.28) * stageBrightnessFactor, 0, 0.34);
    baseRailMat.opacity =
      smoothedRailPresence *
      THREE.MathUtils.clamp(
        (0.28 + Math.sin(elapsed * 3.2) * 0.05 + lastSpectrumAvg * 0.32) * stageBrightnessFactor,
        0,
        0.72
      );
  }

  // Minimalist obsidian display plinth + 108-particle Fluorescent Firefly Dissolve VFX
  const plinth = buildMinimalistPlinth(glowTexture, contactShadowTexture);
  root.add(plinth.plinthGroup);
  const pedestalRing = plinth.ledRing;
  const auraRing = plinth.ambientPool;
  const magicCircle = plinth.ambientPool;

  const dissolveParticles = createFluorescentDissolveParticles(108);
  root.add(dissolveParticles.group);
  let dissolvePhase: DissolvePresencePhase = 'center';
  let dissolveT = 0;
  let dissolveAlpha = 1.0;
  let dissolveGlowPulse = 0;
  const dissolveCenterOffset = { x: 0, y: 0, z: 0 };

  // Airy drifting Firefly motes
  const ffCount = 22;
  const ffPositions = new Float32Array(ffCount * 3);
  const ffColors = new Float32Array(ffCount * 3);
  const ffBaseAngle = new Float32Array(ffCount);
  const ffRadius = new Float32Array(ffCount);
  const ffSpeed = new Float32Array(ffCount);
  const ffPhase = new Float32Array(ffCount);
  const palette = [
    new THREE.Color(0x6ee7b7),
    new THREE.Color(0xfde68a),
    new THREE.Color(0x7dd3fc),
  ];

  for (let i = 0; i < ffCount; i++) {
    ffBaseAngle[i] = Math.random() * Math.PI * 2;
    ffRadius[i] = 0.52 + Math.random() * 0.72;
    ffSpeed[i] = 0.12 + Math.random() * 0.16;
    ffPhase[i] = Math.random() * Math.PI * 2;
    const y = -0.95 + Math.random() * 2.15;
    ffPositions[i * 3] = Math.cos(ffBaseAngle[i]) * ffRadius[i];
    ffPositions[i * 3 + 1] = y;
    ffPositions[i * 3 + 2] = Math.sin(ffBaseAngle[i]) * (ffRadius[i] * 0.24);
    const c = palette[i % palette.length];
    ffColors[i * 3] = c.r;
    ffColors[i * 3 + 1] = c.g;
    ffColors[i * 3 + 2] = c.b;
  }
  const ffGeo = new THREE.BufferGeometry();
  ffGeo.setAttribute('position', new THREE.BufferAttribute(ffPositions, 3));
  ffGeo.setAttribute('color', new THREE.BufferAttribute(ffColors, 3));
  const fireflyParticles = new THREE.Points(
    ffGeo,
    new THREE.PointsMaterial({
      map: glowTexture,
      size: 0.075,
      vertexColors: true,
      transparent: true,
      opacity: 0.46,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  root.add(fireflyParticles);

  // -------------------------------------------------------------------------
  // DEDICATED OVERSIZED SIDE HOLO-BADGES FOR ALL 6 NON-IDLE STATES
  // -------------------------------------------------------------------------
  const thinkingBadge = buildSideBadgeRig(
    thinkingBadgeTex.texture,
    glowTexture,
    starSparkleTex,
    0xa78bfa,
    0x38bdf8
  );
  const thinkingStar = thinkingBadge.group;
  root.add(thinkingStar);

  const workingBadge = buildSideBadgeRig(
    workingBadgeTex.texture,
    glowTexture,
    starSparkleTex,
    0x34d399,
    0x67e8f9
  );
  root.add(workingBadge.group);

  const subagentsBadge = buildSideBadgeRig(
    subagentsBadgeTex.texture,
    glowTexture,
    starSparkleTex,
    0x38bdf8,
    0xfacc15
  );
  root.add(subagentsBadge.group);

  const waitingBadge = buildSideBadgeRig(
    waitingBadgeTex.texture,
    glowTexture,
    starSparkleTex,
    0xfbbf24,
    0xfef08a
  );
  const questionIcon = waitingBadge.group;
  root.add(questionIcon);

  const errorBadge = buildSideBadgeRig(
    errorBadgeTex.texture,
    glowTexture,
    starSparkleTex,
    0xff5a36,
    0xfdba74
  );
  const alertIcon = errorBadge.group;
  root.add(alertIcon);

  const celebrateBadge = buildSideBadgeRig(
    celebrateBadgeTex.texture,
    glowTexture,
    starSparkleTex,
    0xfde047,
    0x34d399
  );
  root.add(celebrateBadge.group);

  // Sweat teardrop intentionally kept permanently empty & hidden (`不用水滴` per user requirement!)
  const sweatDrop = new THREE.Group();
  sweatDrop.visible = false;
  root.add(sweatDrop);

  // -------------------------------------------------------------------------
  // SECONDARY STATE ACCENTS (THOUGHT TRAIL, HOLO KEYBOARD, ORBITS, SPARKLES)
  // -------------------------------------------------------------------------
  // Error subtle chest-height coral glitch ring
  const errorOrbitGroup = new THREE.Group();
  const errArc1 = new THREE.Mesh(
    new THREE.TorusGeometry(0.46, 0.0045, 8, 48, Math.PI * 1.15),
    new THREE.MeshBasicMaterial({
      color: 0xff5a36,
      transparent: true,
      opacity: 0.44,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  errArc1.rotation.x = Math.PI * 0.46;
  errorOrbitGroup.add(errArc1);

  const errArc2 = new THREE.Mesh(
    new THREE.TorusGeometry(0.48, 0.004, 8, 36, Math.PI * 0.55),
    new THREE.MeshBasicMaterial({
      color: 0xfdba74,
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  errArc2.rotation.x = Math.PI * 0.52;
  errorOrbitGroup.add(errArc2);
  errorOrbitGroup.scale.set(1.0, 1.0, 0.48);
  errorOrbitGroup.visible = false;
  root.add(errorOrbitGroup);

  // Thinking rising thought-sparkle stream toward the Side Thought Badge
  const thinkingParticles = new THREE.Group();
  const thoughtDots: THREE.Sprite[] = [];
  for (let i = 0; i < 5; i++) {
    const dot = makeGlowSprite(
      i % 2 === 0 ? starSparkleTex : glowTexture,
      i % 2 === 0 ? 0xc4b5fd : 0x38bdf8,
      0.075,
      0.75
    );
    dot.material.depthTest = false;
    dot.renderOrder = 14;
    thinkingParticles.add(dot);
    thoughtDots.push(dot);
  }
  thinkingParticles.visible = false;
  root.add(thinkingParticles);

  // Working clearer holographic touch keyboard at hands + subtle opposite-shoulder code stream
  const holoKeyboard = new THREE.Group();
  const touchGridMat = new THREE.MeshBasicMaterial({
    map: touchGridTex,
    transparent: true,
    opacity: 0.68,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const touchGridPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.24), touchGridMat);
  touchGridPlane.rotation.x = -Math.PI * 0.34;
  holoKeyboard.add(touchGridPlane);

  const keyRipples: THREE.Sprite[] = [];
  for (let i = 0; i < 8; i++) {
    const rp = makeGlowSprite(glowTexture, i % 3 === 0 ? 0xfef08a : 0x34d399, 0.075, 0.0);
    rp.position.set(-0.20 + i * 0.057, i % 2 === 0 ? 0.025 : -0.025, 0.012);
    holoKeyboard.add(rp);
    keyRipples.push(rp);
  }
  holoKeyboard.visible = false;
  root.add(holoKeyboard);

  const codePlanes = new THREE.Group();
  const leftCodeMat = new THREE.MeshBasicMaterial({
    map: codeStreamTexL,
    transparent: true,
    opacity: 0.44,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const rightCodeMat = new THREE.MeshBasicMaterial({
    map: codeStreamTexR,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const leftCodeCard = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.18), leftCodeMat);
  leftCodeCard.rotation.y = 0.36;
  const rightCodeCard = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.18), rightCodeMat);
  rightCodeCard.rotation.y = -0.36;
  codePlanes.add(leftCodeCard, rightCodeCard);
  codePlanes.visible = false;
  root.add(codePlanes);

  // Subagents brighter orbiting star-bullets around her body (1..6)
  const subagentGroup = new THREE.Group();
  subagentGroup.visible = false;
  root.add(subagentGroup);

  const subagentSprites: THREE.Group[] = [];
  const subagentColors = [0x38bdf8, 0xfde047, 0x6ee7b7, 0xc084fc, 0x7dd3fc, 0x34d399];
  const miniStarGeo = createFourPointStarGeometry(0.095, 0.030, 0.024);

  for (let i = 0; i < 12; i++) {
    const orbGroup = new THREE.Group();
    const color = subagentColors[i % subagentColors.length];
    const star = new THREE.Mesh(
      miniStarGeo,
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: color,
        emissiveIntensity: 1.15,
        roughness: 0.15,
        transparent: true,
        opacity: 0.96,
      })
    );
    orbGroup.add(star);
    const orbGlow = makeGlowSprite(glowTexture, color, 0.42, 0.72);
    orbGroup.add(orbGlow);
    orbGroup.visible = false;
    subagentGroup.add(orbGroup);
    subagentSprites.push(orbGroup);
  }

  let activeSubagentCount = 0;
  function setSubagentCount(count: number): void {
    const numeric = Number.isFinite(count) ? Math.round(count) : 0;
    const clamped = THREE.MathUtils.clamp(numeric, 0, 12);
    const changed = clamped !== activeSubagentCount;
    activeSubagentCount = clamped;
    subagentSprites.forEach((sprite, idx) => {
      sprite.visible = idx < activeSubagentCount;
    });
    if (changed) {
      paintSideHoloBadgeCanvas(subagentsBadgeTex.canvas, 'subagents', Math.max(0, numeric));
      subagentsBadgeTex.texture.needsUpdate = true;
    }
  }

  // Celebrate richer rising starlight & sparkle flares (44 particles)
  const confettiGroup = new THREE.Group();
  confettiGroup.visible = false;
  root.add(confettiGroup);

  interface SpiralSparkle {
    sprite: THREE.Sprite;
    angle: number;
    radius: number;
    angVel: number;
    life: number;
    maxLife: number;
    baseScale: number;
  }
  const spiralSparkles: SpiralSparkle[] = [];
  const sparklePalette = [0xfde047, 0x6ee7b7, 0x7dd3fc, 0xfef08a, 0x34d399];

  for (let i = 0; i < 44; i++) {
    const sp = makeGlowSprite(
      i % 3 !== 2 ? starSparkleTex : glowTexture,
      sparklePalette[i % sparklePalette.length],
      0.11,
      0.0
    );
    confettiGroup.add(sp);
    const maxLife = 1.75 + (i % 5) * 0.22;
    spiralSparkles.push({
      sprite: sp,
      angle: (i / 44) * Math.PI * 2,
      radius: 0.34 + (i % 4) * 0.085,
      angVel: (i % 2 === 0 ? 1 : -1) * (1.25 + (i % 3) * 0.35),
      life: (i / 44) * maxLife,
      maxLife,
      baseScale: 0.085 + (i % 3) * 0.028,
    });
  }

  function triggerConfetti(): void {
    confettiGroup.visible = true;
    spiralSparkles.forEach((s, idx) => {
      s.life = (idx / spiralSparkles.length) * s.maxLife;
    });
  }

  // -------------------------------------------------------------------------
  // SMOOTH 0.24s INTRO/OUTRO STATE WEIGHTS & LIVE DIAGNOSTICS CACHE
  // -------------------------------------------------------------------------
  const weights: Record<BadgeKind, number> = {
    thinking: 0,
    working: 0,
    subagents: 0,
    waiting_input: 0,
    error: 0,
    celebrate: 0,
  };

  const smoothHead = new THREE.Vector3(0, 0.72, 0);
  const smoothChest = new THREE.Vector3(0, 0.32, 0);
  const smoothHands = new THREE.Vector3(0, 0.16, 0.24);
  let smoothHs = 0.58;
  let anchorsInitialized = false;

  const badgeSlotPos = new THREE.Vector3(0.46, 0.55, 0.07);
  const tmpXY = new THREE.Vector2();
  let lastActiveState = 'idle';
  let lastBadgeDiameter = 0.34;
  let lastBadgeRadius = 0.146;
  let lastBadgeOpacity = 0;
  let lastBadgeVisible = false;

  function animateSideBadgeRig(
    rig: SideBadgeRig,
    weight: number,
    slotPos: THREE.Vector3,
    diameter: number,
    elapsed: number,
    pulseRate = 3.0,
    jitterX = 0
  ): void {
    rig.group.visible = weight > 0.005;
    if (!rig.group.visible) return;

    const popScale = 0.76 + 0.24 * weight;
    const pulse = 1.0 + Math.sin(elapsed * pulseRate) * 0.045;
    const d = diameter * popScale * pulse;

    rig.group.position.set(slotPos.x + jitterX, slotPos.y, slotPos.z);
    rig.emblemSprite.scale.set(d, d, 1);
    rig.emblemSprite.material.opacity = 0.98 * weight;

    rig.auraSprite.scale.set(d * 1.38, d * 1.38, 1);
    rig.auraSprite.material.opacity = (0.36 + 0.10 * Math.sin(elapsed * 3.4)) * weight;

    rig.ringMesh.scale.setScalar(d);
    rig.ringMesh.rotation.z = elapsed * 1.35;
    rig.ringMat.opacity = 0.72 * weight;

    const orbitR = d * 0.49;
    rig.motes.forEach((m, idx) => {
      const a = elapsed * 2.1 + (idx * Math.PI * 2) / rig.motes.length;
      m.position.set(
        Math.cos(a) * orbitR,
        Math.sin(a) * (orbitR * 0.86),
        Math.sin(a) * 0.02
      );
      m.scale.setScalar(d * 0.20);
      m.material.opacity = (0.74 + 0.22 * Math.sin(elapsed * 4.5 + idx)) * weight;
    });
  }

  function syncStageElementVisibilities(): void {
    // When characterVisible === false: hide plinth, firefly motes, backdrop aura, AND stageBox wireframe
    // so `characterVisible: false` + `spectrumEnabled: true` = ONLY background + spectrum,
    // and `characterVisible: false` + `spectrumEnabled: false` = ONLY pure clean background!
    const showPedestal =
      characterStageVisible && pedestalSettingEnabled && dissolveAlpha > 0.01;
    plinth.plinthGroup.visible = showPedestal;
    plinth.plinthBaseGroup.visible = showPedestal;
    pedestalRing.visible = showPedestal;
    auraRing.visible = showPedestal;
    fireflyParticles.visible = characterStageVisible;
    backdropAura.visible = characterStageVisible && !customBgActive;
    stageBox.backWall.visible = !customBgActive;
    stageBoxGroup.visible = characterStageVisible && dioramaSettingEnabled;
    if (!characterStageVisible) {
      dissolveParticles.hideImmediate();
    }
  }

  function hideAllCharacterBadgesAndProps(): void {
    thinkingBadge.group.visible = false;
    workingBadge.group.visible = false;
    subagentsBadge.group.visible = false;
    waitingBadge.group.visible = false;
    errorBadge.group.visible = false;
    celebrateBadge.group.visible = false;
    sweatDrop.visible = false;
    errorOrbitGroup.visible = false;
    thinkingParticles.visible = false;
    holoKeyboard.visible = false;
    codePlanes.visible = false;
    subagentGroup.visible = false;
    confettiGroup.visible = false;
    lastBadgeVisible = false;
    lastBadgeOpacity = 0;
  }

  function update(
    dt: number,
    elapsed: number,
    state: string,
    audioLevel: number,
    anchors?: AvatarAnchorSnapshot
  ): void {
    lastActiveState = state;
    syncStageElementVisibilities();
    if (!characterStageVisible) {
      hideAllCharacterBadgesAndProps();
      return;
    }

    // 1. Smoothly track live avatar bone anchors
    const anchorAlpha = anchorsInitialized ? 1 - Math.exp(-dt * 12.0) : 1.0;
    if (anchors) {
      smoothHead.lerp(anchors.headPos, anchorAlpha);
      smoothChest.lerp(anchors.chestPos, anchorAlpha);
      smoothHands.lerp(anchors.handsMidPos, anchorAlpha);
      smoothHs = THREE.MathUtils.lerp(smoothHs, anchors.headScale, anchorAlpha);
      anchorsInitialized = true;
    }
    const zoom = anchors?.characterScale ?? 1.32;
    const propZoomScale = THREE.MathUtils.clamp(0.95 / zoom, 0.48, 1.0);
    const hs = smoothHs;

    // 2. Crisp 0.14s scale-and-fade transitions
    const fadeSpeed = dt / 0.14;
    const stepWeight = (cur: number, active: boolean) =>
      active ? Math.min(1, cur + fadeSpeed) : Math.max(0, cur - fadeSpeed);

    weights.thinking = stepWeight(weights.thinking, state === 'thinking');
    weights.working = stepWeight(weights.working, state === 'working');
    weights.subagents = stepWeight(weights.subagents, state === 'subagents');
    weights.waiting_input = stepWeight(weights.waiting_input, state === 'waiting_input');
    weights.error = stepWeight(weights.error, state === 'error');
    weights.celebrate = stepWeight(weights.celebrate, state === 'celebrate');

    // 3. Stage frame & plinth tint
    const ledMat = pedestalRing.material as THREE.MeshBasicMaterial;
    const poolMat = auraRing.material as THREE.MeshBasicMaterial;
    let plinthHex = 0x4fd1c5;
    if (state === 'error') {
      plinthHex = 0xf97316;
    } else if (state === 'celebrate') {
      plinthHex = 0x6ee7b7;
    } else if (state === 'waiting_input') {
      plinthHex = 0xfbbf24;
    }
    ledMat.color.setHex(plinthHex);
    poolMat.color.setHex(plinthHex);
    backdropAura.material.color.setHex(state === 'error' ? 0xc26d5d : 0x2dd4bf);
    stageBox.frontBorderMat.color.setHex(state === 'error' ? 0x94a3b8 : 0x5eead4);
    stageBox.cornerMat.color.setHex(state === 'error' ? 0xcbd5e1 : 0x99f6e4);

    const showPedestal = plinth.plinthGroup.visible;
    const effectiveAudioLevel = showPedestal ? audioLevel : 0;
    const softBreath = Math.sin(elapsed * 1.8) * 0.025;
    if (showPedestal) {
      applyObjectDissolveMaterialState(
        plinth.plinthBaseGroup,
        dissolveAlpha,
        dissolveGlowPulse * 0.42,
        dissolvePhase === 'materializing_in' ? 'emerald_gold' : 'emerald_cyan'
      );
      ledMat.opacity =
        (0.33 + softBreath + effectiveAudioLevel * 0.14) * stageBrightnessFactor * dissolveAlpha;
      poolMat.opacity =
        (0.048 + softBreath * 0.15 + effectiveAudioLevel * 0.04) *
        stageBrightnessFactor *
        dissolveAlpha;
    } else {
      ledMat.opacity = 0;
      poolMat.opacity = 0;
    }
    backdropAura.material.opacity =
      (0.034 + softBreath * 0.10 + effectiveAudioLevel * 0.03) *
      stageBrightnessFactor *
      (0.35 + 0.65 * dissolveAlpha);
    stageBox.frontBorderMat.opacity = 0.20 * stageBrightnessFactor;
    stageBox.depthRailMat.opacity = 0.19 * stageBrightnessFactor;
    stageBox.cornerMat.opacity = 0.28 * stageBrightnessFactor;

    // Advance 108-particle Fluorescent Firefly Dissolve & Materialize VFX
    dissolveParticles.update(
      elapsed,
      dissolvePhase,
      dissolveT,
      dissolveCenterOffset,
      stageBrightnessFactor
    );

    // 4. Ambient Firefly depth motes
    const ffAttr = fireflyParticles.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < ffCount; i++) {
      ffBaseAngle[i] += dt * ffSpeed[i] * (i % 2 === 0 ? 1 : -0.8);
      let y = ffAttr.getY(i) + dt * (0.09 + (i % 4) * 0.025);
      if (y > 1.32) y = -1.02;
      const swayR = ffRadius[i] + Math.sin(elapsed * 1.2 + ffPhase[i]) * 0.08;
      ffAttr.setXYZ(
        i,
        Math.cos(ffBaseAngle[i]) * swayR,
        y,
        Math.sin(ffBaseAngle[i]) * (swayR * 0.24)
      );
    }
    ffAttr.needsUpdate = true;
    (fireflyParticles.material as THREE.PointsMaterial).opacity =
      (0.25 + Math.sin(elapsed * 2.2) * 0.05) * stageBrightnessFactor;

    // 5. Compute unified Side Holo-Badge Slot BESIDE the character
    const slot = computeSideBadgeSlot(
      badgeSlotPos,
      currentFrustum,
      smoothHead,
      smoothChest,
      hs,
      elapsed
    );
    lastBadgeDiameter = slot.diameter;
    lastBadgeRadius = slot.radius;

    // Ensure sweatDrop stays 100% hidden (`不用水滴`)
    sweatDrop.visible = false;

    if (characterPropsSuppressed) {
      hideAllCharacterBadgesAndProps();
      return;
    }

    // Drive all 6 oversized Side Holo-Badges
    animateSideBadgeRig(thinkingBadge, weights.thinking, badgeSlotPos, slot.diameter, elapsed, 2.4);
    animateSideBadgeRig(workingBadge, weights.working, badgeSlotPos, slot.diameter, elapsed, 3.2);
    animateSideBadgeRig(subagentsBadge, weights.subagents, badgeSlotPos, slot.diameter, elapsed, 3.0);
    animateSideBadgeRig(waitingBadge, weights.waiting_input, badgeSlotPos, slot.diameter, elapsed, 3.8);
    const errJitter =
      weights.error > 0.01 && Math.sin(elapsed * 34.0) > 0.86 ? 0.008 * slot.sideSign : 0;
    animateSideBadgeRig(
      errorBadge,
      weights.error,
      badgeSlotPos,
      slot.diameter,
      elapsed,
      4.4,
      errJitter
    );
    animateSideBadgeRig(celebrateBadge, weights.celebrate, badgeSlotPos, slot.diameter, elapsed, 3.6);

    const activeKind = (
      ['thinking', 'working', 'subagents', 'waiting_input', 'error', 'celebrate'] as BadgeKind[]
    ).find((k) => k === state);
    lastBadgeVisible = activeKind ? weights[activeKind] > 0.005 : false;
    lastBadgeOpacity = activeKind ? 0.98 * weights[activeKind] : 0;

    // -----------------------------------------------------------------------
    // SECONDARY ACCENT 1: ERROR CHEST GLITCH ORBIT (CLEAN, NO SWEATDROP!)
    // -----------------------------------------------------------------------
    const wErr = weights.error;
    errorOrbitGroup.visible = wErr > 0.005;
    if (errorOrbitGroup.visible) {
      errorOrbitGroup.position.set(smoothChest.x, smoothChest.y - 0.04 * hs, smoothChest.z);
      const ringScale = (0.85 + 0.15 * wErr) * THREE.MathUtils.clamp(hs / 0.58, 0.75, 1.25);
      errorOrbitGroup.scale.set(ringScale, ringScale, ringScale * 0.48);
      errArc1.rotation.z = elapsed * 0.95 + errJitter * 3.0;
      errArc2.rotation.z = -elapsed * 1.25;
      (errArc1.material as THREE.MeshBasicMaterial).opacity = 0.44 * wErr;
      (errArc2.material as THREE.MeshBasicMaterial).opacity = 0.34 * wErr;
    }

    // -----------------------------------------------------------------------
    // SECONDARY ACCENT 2: THINKING SPARKLE TRAIL CURVING INTO SIDE BADGE
    // -----------------------------------------------------------------------
    const wThink = weights.thinking;
    thinkingParticles.visible = wThink > 0.005;
    if (thinkingParticles.visible) {
      const startX = smoothHead.x + slot.sideSign * (0.24 * hs);
      const startY = smoothHead.y - 0.04 * hs;
      thoughtDots.forEach((dot, idx) => {
        const t = (elapsed * 0.52 + idx / thoughtDots.length) % 1.0;
        const dx = THREE.MathUtils.lerp(startX, badgeSlotPos.x, t);
        const dy =
          THREE.MathUtils.lerp(startY, badgeSlotPos.y, t) +
          Math.sin(t * Math.PI) * (0.08 * hs);
        tmpXY.set(dx, dy);
        clampToSafeViewportAndExcludeFace(
          tmpXY,
          0.035,
          currentFrustum,
          smoothHead,
          hs,
          slot.sideSign
        );
        dot.position.set(tmpXY.x, tmpXY.y, badgeSlotPos.z - 0.01);
        const env = Math.sin(t * Math.PI);
        dot.scale.setScalar((0.048 + 0.048 * env) * propZoomScale * 1.6);
        dot.material.opacity = 0.82 * env * wThink;
      });
    }

    // -----------------------------------------------------------------------
    // SECONDARY ACCENT 3: WORKING HOLOGRAPHIC TOUCH KEYBOARD + OPPOSITE CODE CARD
    // -----------------------------------------------------------------------
    const wWork = weights.working;
    holoKeyboard.visible = wWork > 0.005;
    codePlanes.visible = wWork > 0.005;
    if (wWork > 0.005) {
      tmpXY.set(smoothHands.x, smoothHands.y - 0.025);
      const kbHalfW = 0.28 * propZoomScale;
      const margin = 0.08 * Math.min(currentFrustum.halfWidth, currentFrustum.halfHeight);
      tmpXY.x = THREE.MathUtils.clamp(
        tmpXY.x,
        currentFrustum.centerX - currentFrustum.halfWidth + margin + kbHalfW,
        currentFrustum.centerX + currentFrustum.halfWidth - margin - kbHalfW
      );
      tmpXY.y = THREE.MathUtils.clamp(
        tmpXY.y,
        currentFrustum.centerY - currentFrustum.halfHeight + margin + 0.06,
        currentFrustum.centerY + currentFrustum.halfHeight - margin - 0.06
      );
      const kbZ = THREE.MathUtils.clamp(smoothHands.z + 0.02, 0.14, 0.28);
      holoKeyboard.position.set(tmpXY.x, tmpXY.y, kbZ);
      holoKeyboard.scale.setScalar(
        (0.82 + 0.18 * wWork) * THREE.MathUtils.clamp(propZoomScale * 1.12, 0.68, 1.05)
      );
      touchGridMat.opacity = 0.68 * wWork;

      keyRipples.forEach((rp, idx) => {
        const pulse = Math.max(0, Math.sin(elapsed * 15.0 + idx * 1.7) - 0.35) / 0.65;
        rp.material.opacity = pulse * 0.78 * wWork;
        rp.scale.setScalar(0.055 + pulse * 0.045);
      });

      // Keep code stream card on the opposite shoulder from the `</>` Side Holo-Badge so they never collide!
      const oppSign = -slot.sideSign;
      const cardScale = THREE.MathUtils.clamp(propZoomScale * 1.05, 0.55, 1.0);
      const cardHalfW = 0.15 * cardScale;
      const cardY = smoothChest.y + 0.12 * hs + Math.sin(elapsed * 1.8) * 0.015;
      const cardZ = smoothChest.z - 0.08;

      tmpXY.set(smoothChest.x + oppSign * (0.52 * hs), cardY);
      clampToSafeViewportAndExcludeFace(tmpXY, cardHalfW, currentFrustum, smoothHead, hs, oppSign);
      leftCodeCard.position.set(tmpXY.x, tmpXY.y, cardZ);
      leftCodeCard.scale.setScalar(cardScale);
      leftCodeCard.rotation.y = oppSign < 0 ? 0.34 : -0.34;
      leftCodeMat.opacity = 0.48 * wWork;
      rightCodeCard.visible = false;
    }

    // -----------------------------------------------------------------------
    // SECONDARY ACCENT 4: SUBAGENTS BRIGHT ORBITING STAR-BULLETS
    // -----------------------------------------------------------------------
    const wSub = weights.subagents;
    subagentGroup.visible = wSub > 0.005;
    if (subagentGroup.visible) {
      const maxOrbitX = Math.max(0.24, currentFrustum.halfWidth * 0.76);
      for (let i = 0; i < activeSubagentCount; i++) {
        const sprite = subagentSprites[i];
        const baseAngle =
          (i / activeSubagentCount) * Math.PI * 2 + elapsed * (1.35 + (i % 2) * 0.25);
        const radiusX = Math.min(maxOrbitX, (0.54 + (i % 3) * 0.09) * (hs / 0.58));
        const radiusZ = 0.20 + ((i + 1) % 3) * 0.06;
        sprite.position.set(
          smoothChest.x + Math.cos(baseAngle) * radiusX,
          smoothChest.y - 0.05 + Math.sin(elapsed * 2.4 + i * 1.3) * 0.20,
          smoothChest.z + Math.sin(baseAngle) * radiusZ
        );
        sprite.scale.setScalar(propZoomScale * (0.78 + 0.32 * wSub));
        sprite.rotation.y = elapsed * 2.8 + i;
        sprite.rotation.x = elapsed * 1.6;
      }
    }

    // -----------------------------------------------------------------------
    // SECONDARY ACCENT 5: CELEBRATE RICHER RISING STARLIGHT PARTICLES
    // -----------------------------------------------------------------------
    const wCel = weights.celebrate;
    confettiGroup.visible = wCel > 0.005;
    if (confettiGroup.visible) {
      const margin = 0.085 * Math.min(currentFrustum.halfWidth, currentFrustum.halfHeight);
      const yBottom = Math.max(-1.08, currentFrustum.centerY - currentFrustum.halfHeight + margin);
      const yTop = currentFrustum.centerY + currentFrustum.halfHeight - margin;
      const spanY = Math.max(0.4, yTop - yBottom);
      const maxSpiralR = Math.min(0.64, currentFrustum.halfWidth * 0.80);

      for (const s of spiralSparkles) {
        s.life += dt;
        if (s.life >= s.maxLife) {
          s.life -= s.maxLife;
        }
        const t = s.life / s.maxLife;
        s.angle += s.angVel * dt;
        const r = Math.min(maxSpiralR, s.radius * (0.85 + 0.25 * Math.sin(t * Math.PI)));
        const x = smoothChest.x + Math.cos(s.angle) * r;
        const y = yBottom + t * spanY;
        const z = smoothChest.z + Math.sin(s.angle) * (r * 0.36);

        s.sprite.position.set(x, y, z);
        const env =
          THREE.MathUtils.smoothstep(t, 0.0, 0.15) *
          (1.0 - THREE.MathUtils.smoothstep(t, 0.78, 1.0));
        s.sprite.scale.setScalar(s.baseScale * propZoomScale * (0.85 + 0.65 * env) * 1.55);
        s.sprite.material.opacity = 0.84 * env * wCel;
      }
    }
  }

  function getBadgeDiagnostics(): BadgeDiagnostics {
    const bezelHalfW = currentFrustum.halfWidth * 0.93;
    const bezelHalfH = currentFrustum.halfHeight * 0.93;
    const bezelBounds = {
      minX: currentFrustum.centerX - bezelHalfW,
      maxX: currentFrustum.centerX + bezelHalfW,
      minY: currentFrustum.centerY - bezelHalfH,
      maxY: currentFrustum.centerY + bezelHalfH,
    };
    const r = lastBadgeRadius;
    const insideBezel =
      badgeSlotPos.x - r >= bezelBounds.minX - 0.005 &&
      badgeSlotPos.x + r <= bezelBounds.maxX + 0.005 &&
      badgeSlotPos.y - r >= bezelBounds.minY - 0.005 &&
      badgeSlotPos.y + r <= bezelBounds.maxY + 0.005;
    const clearOfFace =
      Math.abs(badgeSlotPos.x - smoothHead.x) >= r + 0.14 * smoothHs ||
      Math.abs(badgeSlotPos.y - smoothHead.y) >= r + 0.22 * smoothHs;

    return {
      state: lastActiveState,
      visible: lastBadgeVisible,
      center: { x: badgeSlotPos.x, y: badgeSlotPos.y, z: badgeSlotPos.z },
      radius: r,
      diameter: lastBadgeDiameter,
      opacity: lastBadgeOpacity,
      frustum: { ...currentFrustum },
      bezelBounds,
      insideBezel,
      clearOfFace,
      sweatDropVisible: sweatDrop.visible,
    };
  }

  function dispose(): void {
    dissolveParticles.dispose();
    glowTexture.dispose();
    starSparkleTex.dispose();
    thinkingBadgeTex.texture.dispose();
    workingBadgeTex.texture.dispose();
    subagentsBadgeTex.texture.dispose();
    waitingBadgeTex.texture.dispose();
    errorBadgeTex.texture.dispose();
    celebrateBadgeTex.texture.dispose();
    touchGridTex.dispose();
    codeStreamTexL.dispose();
    codeStreamTexR.dispose();
    contactShadowTexture.dispose();
    dioramaBackdropTexture.dispose();
    barGradTex.dispose();
    root.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh ||
        obj instanceof THREE.Points ||
        obj instanceof THREE.LineSegments ||
        obj instanceof THREE.LineLoop
      ) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      } else if (obj instanceof THREE.Sprite) {
        obj.material.dispose();
      }
    });
  }

  return {
    root,
    stageBoxGroup,
    spectrumGroup,
    plinthGroup: plinth.plinthGroup,
    pedestalRing,
    auraRing,
    magicCircle,
    fireflyParticles,
    questionIcon,
    alertIcon,
    sweatDrop,
    thinkingStar,
    thinkingParticles,
    holoKeyboard,
    codePlanes,
    subagentGroup,
    confettiGroup,
    setCameraZ: (camZ: number) => {
      if (Number.isFinite(camZ) && camZ > 1) {
        currentCamZ = camZ;
      }
    },
    setSubagentCount,
    setDioramaEnabled: (enabled: boolean) => {
      dioramaSettingEnabled = Boolean(enabled);
      syncStageElementVisibilities();
    },
    setCharacterVisible: (visible: boolean) => {
      characterStageVisible = Boolean(visible);
      syncStageElementVisibilities();
      if (!characterStageVisible) {
        hideAllCharacterBadgesAndProps();
      }
    },
    setPedestalVisible: (visible: boolean) => {
      pedestalSettingEnabled = Boolean(visible);
      syncStageElementVisibilities();
    },
    setCharacterPropsSuppressed: (suppressed: boolean) => {
      characterPropsSuppressed = Boolean(suppressed);
      if (characterPropsSuppressed) {
        hideAllCharacterBadgesAndProps();
      }
    },
    setDissolvePresence: (phase, nextT, alpha, glowPulse, centerOffset) => {
      dissolvePhase = phase;
      dissolveT = nextT;
      dissolveAlpha = THREE.MathUtils.clamp(alpha, 0, 1);
      dissolveGlowPulse = THREE.MathUtils.clamp(glowPulse, 0, 1);
      if (centerOffset) {
        dissolveCenterOffset.x = centerOffset.x;
        dissolveCenterOffset.y = centerOffset.y;
        dissolveCenterOffset.z = centerOffset.z;
      }
      syncStageElementVisibilities();
    },
    getDissolveDiagnostics: () => dissolveParticles.getDiagnostics(),
    setCustomBackgroundActive: (active: boolean) => {
      customBgActive = Boolean(active);
      syncStageElementVisibilities();
    },
    setSpectrumEnabled: (enabled: boolean) => {
      spectrumEnabled = Boolean(enabled);
      spectrumGroup.visible = spectrumEnabled;
    },
    setSpectrumMaxHeight: (ratio: number) => {
      if (Number.isFinite(ratio)) {
        spectrumMaxHeightRatio = THREE.MathUtils.clamp(ratio, 0.3, 1.0);
      }
    },
    updateSpectrum,
    getSpectrumDiagnostics: (): SpectrumDiagnostics => ({
      enabled: spectrumEnabled,
      visible: spectrumGroup.visible,
      barCount: SPECTRUM_BAR_COUNT,
      minFreqHz: SPECTRUM_MIN_HZ,
      maxFreqHz: SPECTRUM_MAX_HZ,
      spectrumZ: SPECTRUM_Z,
      baselineY: lastSpectrumBaseY,
      backFloorY: lastBackFloorY,
      railHalfSpan: lastRailHalfSpan,
      backWallHalfW: lastBackWallHalfW,
      firstBarLeftEdge: lastFirstBarLeftEdge,
      lastBarRightEdge: lastBarRightEdge,
      withinBackWall: lastRailHalfSpan <= lastBackWallHalfW + 0.0001,
      maxHeightSetting: spectrumMaxHeightRatio,
      maxBarHeight: lastSpectrumMaxH,
      maxHeightRatio: lastSpectrumMaxRatio,
      avgEnergy: lastSpectrumAvg,
      activeBarsCount: lastActiveBarsCount,
      bandHeights: { ...lastBandHeights },
    }),
    setSceneBrightness: (brightness: number) => {
      const b = THREE.MathUtils.clamp(Number.isFinite(brightness) ? brightness : 0.72, 0.35, 1.40);
      // Normalized to 1.0 at default 0.72 brightness so dimmed ~40% showcase stage scales smoothly with slider
      stageBrightnessFactor = THREE.MathUtils.clamp(b / 0.72, 0.52, 1.45);
    },
    syncStageFrame: (frame: StageFrustumBounds) => {
      currentFrustum = { ...frame };
      stageBox.syncFrame(frame.centerX, frame.centerY, frame.halfWidth, frame.halfHeight);
    },
    triggerConfetti,
    getBadgeDiagnostics,
    update,
    dispose,
  };
}
