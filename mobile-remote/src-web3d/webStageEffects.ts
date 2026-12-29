import * as THREE from 'three';
import { createFourPointStarGeometry } from '../../src/holo/kemiModel';
import {
  PARTICLE_COUNT,
  applyObjectDissolveMaterialState,
  createFluorescentDissolveParticles,
  saveObjectOriginalMaterialState,
  type DissolvePresencePhase,
} from '../../src/holo/dissolveVfx';
import type {
  AvatarAnchorSnapshot,
  BadgeDiagnostics,
  HoloStageEffects,
  SpectrumDiagnostics,
  StageFrustumBounds,
} from '../../src/holo/icons3d';
import { SPECTRUM_BAR_COUNT, SPECTRUM_MAX_HZ, SPECTRUM_MIN_HZ } from './webAudioSpectrum';

export interface WebSpectrumAlignmentDiagnostics extends SpectrumDiagnostics {
  spectrumZ: number;
  backWallZ: number;
  backFloorY: number;
  backWallMinX: number;
  backWallMaxX: number;
  railMinX: number;
  railMaxX: number;
  firstBarLeftX: number;
  lastBarRightX: number;
  insideBackWallSpan: boolean;
}

export interface WebHoloStageEffects extends HoloStageEffects {
  setCameraZ: (camZ: number) => void;
  setCameraY: (camY: number) => void;
  getSpectrumDiagnostics: () => WebSpectrumAlignmentDiagnostics;
}

type BadgeKind = 'thinking' | 'working' | 'subagents' | 'waiting_input' | 'error' | 'celebrate';

const DIORAMA_BACK_Z = -0.45;
const DIORAMA_BACK_INSET = 0.80;
/**
 * Exact spatial perspective alignment (#191):
 * Place the entire 128-bar laser spectrum plane right in front of the showcase back wall
 * (`z = backZ + 0.012 = -0.438`), anchored directly onto the back wall's bottom horizontal
 * perspective floor seam and strictly inside the back wall's left & right vertical edges!
 */
const SPECTRUM_Z = DIORAMA_BACK_Z + 0.012; // -0.438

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
  const c = size * 0.5;

  const themes: Record<
    BadgeKind,
    { primary: string; secondary: string; glowRgba: string; bgInner: string; bgOuter: string }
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
  const outerGlow = ctx.createRadialGradient(c, c, 140, c, c, 250);
  outerGlow.addColorStop(0.0, th.glowRgba);
  outerGlow.addColorStop(0.65, th.glowRgba.replace(/[\d.]+\)$/, '0.16)'));
  outerGlow.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = outerGlow;
  ctx.fillRect(0, 0, size, size);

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
    ctx.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      const start = (i * Math.PI) / 2 + 0.13;
      const end = ((i + 1) * Math.PI) / 2 - 0.13;
      ctx.beginPath();
      ctx.arc(c, c, discR, start, end);
      ctx.stroke();
    }
    ctx.shadowBlur = 8;
    ctx.strokeStyle = th.secondary;
    ctx.globalAlpha = 0.86;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(c, c, discR - 20, 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = 1.0;
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      drawFourPointStarPath(ctx, c + Math.cos(a) * discR, c + Math.sin(a) * discR, 13, 5, 0);
      ctx.fill();
    }
  }
  ctx.restore();

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (kind === 'thinking') {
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

    [c - 54, c, c + 54].forEach((dx, idx) => {
      ctx.beginPath();
      ctx.arc(dx, c + 108, 16, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(5, 6, 20, 0.85)';
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.fillStyle = idx === 1 ? '#ffffff' : '#67e8f9';
      ctx.fill();
    });
  } else if (kind === 'working') {
    const drawCodeStroke = (color: string, width: number, blur: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.shadowColor = th.primary;
      ctx.shadowBlur = blur;
      ctx.beginPath();
      ctx.moveTo(c - 58, c - 54);
      ctx.lineTo(c - 114, c);
      ctx.lineTo(c - 58, c + 54);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(c + 58, c - 54);
      ctx.lineTo(c + 114, c);
      ctx.lineTo(c + 58, c + 54);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(c + 24, c - 74);
      ctx.lineTo(c - 24, c + 74);
      ctx.stroke();
    };
    drawCodeStroke('rgba(2, 12, 10, 0.90)', 36, 0);
    drawCodeStroke(th.primary, 25, 22);
    drawCodeStroke('#ffffff', 15, 6);
  } else if (kind === 'subagents') {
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
    ctx.fillStyle = '#fde047';
    ctx.fill();

    const safeSubCount = Math.max(0, Math.min(99, Math.round(Number.isFinite(subagentCount) ? subagentCount : 0)));
    const countLabel = `×${safeSubCount}`;
    ctx.font = '900 92px "Segoe UI", "Arial Black", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(4, 10, 24, 0.95)';
    ctx.lineWidth = 18;
    ctx.strokeText(countLabel, c + 44, c + 74);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(countLabel, c + 44, c + 74);
  } else if (kind === 'waiting_input') {
    ctx.font = '900 268px "Segoe UI", "Arial Black", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(20, 10, 0, 0.92)';
    ctx.lineWidth = 26;
    ctx.strokeText('?', c, c + 12);
    ctx.fillStyle = '#ffffff';
    ctx.fillText('?', c, c + 12);
  } else if (kind === 'error') {
    ctx.font = '900 264px "Segoe UI", "Arial Black", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(24, 4, 6, 0.94)';
    ctx.lineWidth = 26;
    ctx.strokeText('!', c, c + 14);
    ctx.fillStyle = '#ffffff';
    ctx.fillText('!', c, c + 14);
  } else if (kind === 'celebrate') {
    drawFivePointStarPath(ctx, c, c - 8, 118, 50);
    ctx.strokeStyle = 'rgba(14, 18, 6, 0.92)';
    ctx.lineWidth = 18;
    ctx.stroke();
    ctx.fillStyle = '#fde047';
    ctx.fill();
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

function buildSideBadgeRig(
  badgeTex: THREE.Texture,
  glowTex: THREE.Texture,
  sparkleTex: THREE.Texture,
  accentHex: number,
  secondaryHex: number
): SideBadgeRig {
  const group = new THREE.Group();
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

  const auraSprite = makeGlowSprite(glowTex, accentHex, 1.32, 0.36);
  auraSprite.position.z = -0.015;
  auraSprite.material.depthTest = false;
  auraSprite.renderOrder = 16;
  group.add(auraSprite);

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

    ctx.strokeStyle = 'rgba(167, 243, 208, 0.88)';
    ctx.lineWidth = 4.0;
    ctx.strokeRect(12, 12, w - 24, h - 24);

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
  const zBack = DIORAMA_BACK_Z; // -0.45
  const frontInset = 0.93;
  const backInset = DIORAMA_BACK_INSET; // 0.80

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

  plinthBaseGroup.add(
    new THREE.Mesh(
      plinthGeo,
      new THREE.MeshStandardMaterial({ color: 0x070a10, roughness: 0.34, metalness: 0.46 })
    )
  );

  const topPlate = new THREE.Mesh(
    new THREE.CylinderGeometry(0.605, 0.605, 0.004, 64),
    new THREE.MeshStandardMaterial({ color: 0x0b1018, roughness: 0.42, metalness: 0.32 })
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
    new THREE.MeshBasicMaterial({ color: 0x4fd1c5, transparent: true, opacity: 0.34 })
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
  const diameter = THREE.MathUtils.clamp(
    Math.min(frustum.halfWidth * 0.44, frustum.halfHeight * 0.32),
    0.20,
    0.42
  );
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
  const sideSign = roomRight >= roomLeft * 0.68 ? 1 : -1;

  const clearanceFromBody = Math.max(0.35 * hs + visualRadius * 0.90, Math.min(0.62, frustum.halfWidth * 0.56));
  let x = charX + sideSign * clearanceFromBody;
  if (minSafeX < maxSafeX) x = THREE.MathUtils.clamp(x, minSafeX, maxSafeX);

  const bob = Math.sin(elapsed * 2.2) * (0.016 * (diameter / 0.36));
  let y = THREE.MathUtils.lerp(chestPos.y, headPos.y, 0.68) + bob;
  if (minSafeY < maxSafeY) y = THREE.MathUtils.clamp(y, minSafeY, maxSafeY);

  const z = THREE.MathUtils.clamp(chestPos.z + 0.07, -0.12, 0.22);
  outPos.set(x, y, z);
  return { diameter, radius: visualRadius, sideSign };
}

export function createWebHoloStageEffects(): WebHoloStageEffects {
  const root = new THREE.Group();
  root.name = 'WebHoloStageEffects';

  const glowTexture = createRadialGlowTexture();
  const starSparkleTex = createStarSparkleTexture();
  const touchGridTex = createHoloTouchGridTexture();
  const contactShadowTexture = createContactShadowTexture();
  const dioramaBackdropTexture = createDioramaBackdropTexture();

  const thinkingBadgeTex = createSideHoloBadgeTexture('thinking');
  const workingBadgeTex = createSideHoloBadgeTexture('working');
  const subagentsBadgeTex = createSideHoloBadgeTexture('subagents', 3);
  const waitingBadgeTex = createSideHoloBadgeTexture('waiting_input');
  const errorBadgeTex = createSideHoloBadgeTexture('error');
  const celebrateBadgeTex = createSideHoloBadgeTexture('celebrate');

  let currentFrustum: StageFrustumBounds = {
    centerX: 0,
    centerY: 0.02,
    halfWidth: 0.77,
    halfHeight: 1.36,
  };
  let currentCamZ = 11.4;
  let currentCamY = 0.02;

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
  backdropAura.position.set(0, 0.18, -0.44);
  root.add(backdropAura);

  // -------------------------------------------------------------------------
  // 128-BAR HI-FI BACK-WALL ALIGNED LASER SPECTRUM (#191 Spatial Fix)
  // Sits flush right in front of the showcase back wall (z = -0.438, backZ = -0.45),
  // anchored directly onto the back wall's bottom horizontal perspective floor line,
  // and strictly clamped inside [-backWallHalfW + innerPad, +backWallHalfW - innerPad]!
  // -------------------------------------------------------------------------
  let spectrumEnabled = true;
  let spectrumMaxHeightRatio = 0.68;
  let lastSpectrumMaxH = 0;
  let lastSpectrumMaxRatio = 0;
  let lastSpectrumAvg = 0;
  let lastActiveBarsCount = 0;
  let lastBandHeights = { subBass: 0, bass: 0, vocalMid: 0, highTreble: 0 };
  let lastBackFloorY = -1.088;
  let lastRailHalfSpan = 0.616;
  let lastBackWallHalfW = 0.616;
  let lastBackWallMinX = -0.616;
  let lastBackWallMaxX = 0.616;
  let lastRailMinX = -0.616;
  let lastRailMaxX = 0.616;
  let lastFirstBarLeftX = -0.616;
  let lastBarRightX = 0.616;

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

  const baseRailMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    depthWrite: false,
  });
  const baseRailMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.0055), baseRailMat);
  baseRailMesh.position.set(0, lastBackFloorY, 0);
  spectrumGroup.add(baseRailMesh);

  const spectrumBackGlow = makeGlowSprite(glowTexture, 0x38bdf8, 1.75, 0.0);
  spectrumBackGlow.position.set(0, lastBackFloorY + 0.40, -0.008);
  spectrumGroup.add(spectrumBackGlow);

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
    opacity: 0.22,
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
    new THREE.Color('#06b6d4'),
    new THREE.Color('#22d3ee'),
    new THREE.Color('#34d399'),
    new THREE.Color('#60a5fa'),
    new THREE.Color('#a855f7'),
    new THREE.Color('#f472b6'),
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

    tmpInstScale.set(0, 0, 0);
    tmpInstPos.set(0, lastBackFloorY, 0);
    tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
    barsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
    capsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
    reflsInstancedMesh.setMatrixAt(i, tmpInstMatrix);

    barsInstancedMesh.setColorAt(i, barColor);
    capsInstancedMesh.setColorAt(i, capColor);
    reflsInstancedMesh.setColorAt(i, barColor);
  }
  barsInstancedMesh.instanceMatrix.needsUpdate = true;
  capsInstancedMesh.instanceMatrix.needsUpdate = true;
  reflsInstancedMesh.instanceMatrix.needsUpdate = true;

  function updateSpectrum(dt: number, elapsed: number, bins: Float32Array | null): void {
    spectrumGroup.visible = spectrumEnabled;

    // Exact perspective projection of the showcase back wall (z = -0.45, inset = 0.80) onto z = SPECTRUM_Z (-0.438)
    // with ZERO innerPad / shrinkage so baseline rail & outer edges of bar 0..127 align 100.0% flush corner-to-corner!
    const safeCamZ = Math.max(4.0, currentCamZ);
    const projRatio = (safeCamZ - SPECTRUM_Z) / (safeCamZ - DIORAMA_BACK_Z);
    const effHalfW = Math.max(0.20, currentFrustum.halfWidth);
    const effHalfH = Math.max(0.20, currentFrustum.halfHeight);
    const projectedBackHalfW = effHalfW * DIORAMA_BACK_INSET * projRatio;
    const projectedBackHalfH = effHalfH * DIORAMA_BACK_INSET * projRatio;
    const rawBackFloorY = currentFrustum.centerY - effHalfH * DIORAMA_BACK_INSET;
    const rawBackCeilY = currentFrustum.centerY + effHalfH * DIORAMA_BACK_INSET;
    const camY = Number.isFinite(currentCamY) ? currentCamY : currentFrustum.centerY;

    const backFloorY = camY + (rawBackFloorY - camY) * projRatio;
    const backCeilY = camY + (rawBackCeilY - camY) * projRatio;
    const totalHalfSpan = projectedBackHalfW;
    const totalWidth = totalHalfSpan * 2;
    const pitchRatio = 0.64;
    const stepX = totalWidth / (SPECTRUM_BAR_COUNT - 1 + pitchRatio);
    const barWidth = stepX * pitchRatio;
    const capHeight = Math.max(0.0075, barWidth * 1.15);
    const startX = currentFrustum.centerX - totalHalfSpan + barWidth * 0.5;

    lastBackFloorY = Number(backFloorY.toFixed(4));
    lastRailHalfSpan = Number(totalHalfSpan.toFixed(4));
    lastBackWallHalfW = Number(projectedBackHalfW.toFixed(4));
    lastBackWallMinX = Number((currentFrustum.centerX - projectedBackHalfW).toFixed(4));
    lastBackWallMaxX = Number((currentFrustum.centerX + projectedBackHalfW).toFixed(4));
    lastRailMinX = Number((currentFrustum.centerX - totalHalfSpan).toFixed(4));
    lastRailMaxX = Number((currentFrustum.centerX + totalHalfSpan).toFixed(4));
    lastFirstBarLeftX = Number((startX - barWidth * 0.5).toFixed(4));
    lastBarRightX = Number((startX + (SPECTRUM_BAR_COUNT - 1) * stepX + barWidth * 0.5).toFixed(4));

    if (!spectrumEnabled) {
      lastSpectrumMaxH = 0;
      lastSpectrumMaxRatio = 0;
      lastSpectrumAvg = 0;
      lastActiveBarsCount = 0;
      lastBandHeights = { subBass: 0, bass: 0, vocalMid: 0, highTreble: 0 };
      return;
    }

    // Anchor baseline rail 100.0% flush onto the back wall's bottom horizontal perspective line corner-to-corner!
    baseRailMesh.position.set(currentFrustum.centerX, backFloorY, 0);
    baseRailMesh.scale.x = totalWidth;
    spectrumBackGlow.position.set(currentFrustum.centerX, backFloorY + (backCeilY - backFloorY) * 0.225, -0.008);

    const maxAvailableH = Math.max(0.45, (backCeilY - 0.02) - backFloorY);
    const dynamicMaxH = Math.min(maxAvailableH, maxAvailableH * spectrumMaxHeightRatio * 1.18);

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

      if (targetH > 0.0008) {
        tmpInstPos.set(x, backFloorY, 0);
        tmpInstScale.set(barWidth, targetH, 1);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        barsInstancedMesh.setMatrixAt(i, tmpInstMatrix);

        const lum = THREE.MathUtils.clamp((0.56 + energy * 0.56) * stageBrightnessFactor, 0.35, 1.25);
        tmpInstColor.copy(baseBarColors[i]).multiplyScalar(lum);
        barsInstancedMesh.setColorAt(i, tmpInstColor);
      } else {
        tmpInstPos.set(x, backFloorY, 0);
        tmpInstScale.set(0, 0, 0);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        barsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
      }

      if (targetH > 0.0008 && targetH >= peakHeights[i]) {
        peakHeights[i] = Math.min(maxAvailableH, targetH + 0.010);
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
        tmpInstPos.set(x, backFloorY + peakHeights[i], 0.002);
        tmpInstScale.set(barWidth, capHeight, 1);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        capsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
      } else {
        tmpInstPos.set(x, backFloorY, 0.002);
        tmpInstScale.set(0, 0, 0);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        capsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
      }

      // Subtle floor reflection onto the showcase floor deck below the back-wall seam
      const maxReflRoom = Math.max(0.02, currentFrustum.halfHeight * 0.12);
      if (targetH > 0.0008) {
        tmpInstPos.set(x, backFloorY - 0.004, 0);
        tmpInstScale.set(barWidth, Math.min(maxReflRoom, targetH * 0.18), 1);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        reflsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
      } else {
        tmpInstPos.set(x, backFloorY - 0.004, 0);
        tmpInstScale.set(0, 0, 0);
        tmpInstMatrix.compose(tmpInstPos, tmpInstQuat, tmpInstScale);
        reflsInstancedMesh.setMatrixAt(i, tmpInstMatrix);
      }
    }

    barsInstancedMesh.instanceMatrix.needsUpdate = true;
    capsInstancedMesh.instanceMatrix.needsUpdate = true;
    reflsInstancedMesh.instanceMatrix.needsUpdate = true;
    if (barsInstancedMesh.instanceColor) barsInstancedMesh.instanceColor.needsUpdate = true;

    const stageFullH = Math.max(0.5, projectedBackHalfH * 2);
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

    const hasVisualActivity = maxH > 0.001 || maxPeak > 0.002 ? 1 : 0;
    const railAlpha =
      hasVisualActivity > smoothedRailPresence ? 1 - Math.exp(-dt * 14) : 1 - Math.exp(-dt * 7);
    smoothedRailPresence += (hasVisualActivity - smoothedRailPresence) * railAlpha;
    if (smoothedRailPresence < 0.003) smoothedRailPresence = 0;

    spectrumBackGlow.material.opacity = customBgActive
      ? 0
      : smoothedRailPresence *
        THREE.MathUtils.clamp((0.06 + lastSpectrumAvg * 0.26) * stageBrightnessFactor, 0, 0.32);
    baseRailMat.opacity =
      smoothedRailPresence *
      THREE.MathUtils.clamp(
        (0.28 + Math.sin(elapsed * 3.2) * 0.05 + lastSpectrumAvg * 0.32) * stageBrightnessFactor,
        0,
        0.72
      );
  }

  const plinth = buildMinimalistPlinth(glowTexture, contactShadowTexture);
  root.add(plinth.plinthGroup);
  const pedestalRing = plinth.ledRing;
  const auraRing = plinth.ambientPool;
  const magicCircle = plinth.ambientPool;

  const dissolveParticles = createFluorescentDissolveParticles(PARTICLE_COUNT);
  root.add(dissolveParticles.group);
  let dissolvePhase: DissolvePresencePhase = 'center';
  let dissolveT = 0;
  let dissolveAlpha = 1.0;
  let dissolveGlowPulse = 0;
  const dissolveCenterOffset = { x: 0, y: 0, z: 0 };

  const ffCount = 22;
  const ffPositions = new Float32Array(ffCount * 3);
  const ffColors = new Float32Array(ffCount * 3);
  const ffBaseAngle = new Float32Array(ffCount);
  const ffRadius = new Float32Array(ffCount);
  const ffSpeed = new Float32Array(ffCount);
  const ffPhase = new Float32Array(ffCount);
  const palette = [new THREE.Color(0x6ee7b7), new THREE.Color(0xfde68a), new THREE.Color(0x7dd3fc)];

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

  const thinkingBadge = buildSideBadgeRig(thinkingBadgeTex.texture, glowTexture, starSparkleTex, 0xa78bfa, 0x38bdf8);
  const thinkingStar = thinkingBadge.group;
  root.add(thinkingStar);

  const workingBadge = buildSideBadgeRig(workingBadgeTex.texture, glowTexture, starSparkleTex, 0x34d399, 0x67e8f9);
  root.add(workingBadge.group);

  const subagentsBadge = buildSideBadgeRig(subagentsBadgeTex.texture, glowTexture, starSparkleTex, 0x38bdf8, 0xfacc15);
  root.add(subagentsBadge.group);

  const waitingBadge = buildSideBadgeRig(waitingBadgeTex.texture, glowTexture, starSparkleTex, 0xfbbf24, 0xfef08a);
  const questionIcon = waitingBadge.group;
  root.add(questionIcon);

  const errorBadge = buildSideBadgeRig(errorBadgeTex.texture, glowTexture, starSparkleTex, 0xff5a36, 0xfdba74);
  const alertIcon = errorBadge.group;
  root.add(alertIcon);

  const celebrateBadge = buildSideBadgeRig(celebrateBadgeTex.texture, glowTexture, starSparkleTex, 0xfde047, 0x34d399);
  root.add(celebrateBadge.group);

  const sweatDrop = new THREE.Group();
  sweatDrop.visible = false;
  root.add(sweatDrop);

  const thinkingParticles = new THREE.Group();
  thinkingParticles.visible = false;
  root.add(thinkingParticles);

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
  holoKeyboard.visible = false;
  root.add(holoKeyboard);

  const codePlanes = new THREE.Group();
  codePlanes.visible = false;
  root.add(codePlanes);

  const subagentGroup = new THREE.Group();
  subagentGroup.visible = false;
  root.add(subagentGroup);

  const subagentSprites: THREE.Group[] = [];
  const subagentColors = [0x38bdf8, 0xfde047, 0x6ee7b7, 0xc084fc, 0x7dd3fc, 0x34d399];
  const miniStarGeo = createFourPointStarGeometry(0.095, 0.030, 0.024);
  for (let i = 0; i < 12; i++) {
    const orbGroup = new THREE.Group();
    const color = subagentColors[i % subagentColors.length];
    orbGroup.add(
      new THREE.Mesh(
        miniStarGeo,
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          emissive: color,
          emissiveIntensity: 1.15,
          roughness: 0.15,
          transparent: true,
          opacity: 0.96,
        })
      )
    );
    orbGroup.add(makeGlowSprite(glowTexture, color, 0.42, 0.72));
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
    subagentSprites.forEach((s, idx) => {
      s.visible = idx < activeSubagentCount;
    });
    if (changed) {
      paintSideHoloBadgeCanvas(subagentsBadgeTex.canvas, 'subagents', Math.max(0, numeric));
      subagentsBadgeTex.texture.needsUpdate = true;
    }
  }

  const confettiGroup = new THREE.Group();
  confettiGroup.visible = false;
  root.add(confettiGroup);

  const spiralSparkles: Array<{
    sprite: THREE.Sprite;
    angle: number;
    radius: number;
    angVel: number;
    life: number;
    maxLife: number;
    baseScale: number;
  }> = [];
  const sparklePalette = [0xfde047, 0x6ee7b7, 0x7dd3fc, 0xfef08a, 0x34d399];
  for (let i = 0; i < 36; i++) {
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
      angle: (i / 36) * Math.PI * 2,
      radius: 0.34 + (i % 4) * 0.085,
      angVel: (i % 2 === 0 ? 1 : -1) * (1.25 + (i % 3) * 0.35),
      life: (i / 36) * maxLife,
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
    pulseRate = 3.0
  ): void {
    rig.group.visible = weight > 0.005;
    if (!rig.group.visible) return;
    const popScale = 0.76 + 0.24 * weight;
    const pulse = 1.0 + Math.sin(elapsed * pulseRate) * 0.045;
    const d = diameter * popScale * pulse;

    rig.group.position.set(slotPos.x, slotPos.y, slotPos.z);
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
      m.position.set(Math.cos(a) * orbitR, Math.sin(a) * (orbitR * 0.86), Math.sin(a) * 0.02);
      m.scale.setScalar(d * 0.20);
      m.material.opacity = (0.74 + 0.22 * Math.sin(elapsed * 4.5 + idx)) * weight;
    });
  }

  function syncStageElementVisibilities(): void {
    plinth.plinthGroup.visible =
      characterStageVisible && pedestalSettingEnabled && dissolveAlpha > 0.01;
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
    holoKeyboard.visible = false;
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

    const fadeSpeed = dt / 0.14;
    const stepWeight = (cur: number, active: boolean) =>
      active ? Math.min(1, cur + fadeSpeed) : Math.max(0, cur - fadeSpeed);

    weights.thinking = stepWeight(weights.thinking, state === 'thinking');
    weights.working = stepWeight(weights.working, state === 'working');
    weights.subagents = stepWeight(weights.subagents, state === 'subagents');
    weights.waiting_input = stepWeight(weights.waiting_input, state === 'waiting_input');
    weights.error = stepWeight(weights.error, state === 'error');
    weights.celebrate = stepWeight(weights.celebrate, state === 'celebrate');

    const ledMat = pedestalRing.material as THREE.MeshBasicMaterial;
    const poolMat = auraRing.material as THREE.MeshBasicMaterial;
    let plinthHex = 0x4fd1c5;
    if (state === 'error') plinthHex = 0xf97316;
    else if (state === 'celebrate') plinthHex = 0x6ee7b7;
    else if (state === 'waiting_input') plinthHex = 0xfbbf24;
    ledMat.color.setHex(plinthHex);
    poolMat.color.setHex(plinthHex);

    const softBreath = Math.sin(elapsed * 1.8) * 0.025;
    applyObjectDissolveMaterialState(
      plinth.plinthBaseGroup,
      dissolveAlpha,
      dissolveGlowPulse * 0.42,
      dissolvePhase === 'materializing_in' ? 'emerald_gold' : 'emerald_cyan'
    );
    ledMat.opacity =
      (0.33 + softBreath + audioLevel * 0.14) * stageBrightnessFactor * dissolveAlpha;
    poolMat.opacity =
      (0.048 + softBreath * 0.15 + audioLevel * 0.04) * stageBrightnessFactor * dissolveAlpha;
    backdropAura.material.opacity =
      (0.034 + softBreath * 0.10 + audioLevel * 0.03) *
      stageBrightnessFactor *
      (0.35 + 0.65 * dissolveAlpha);
    stageBox.frontBorderMat.opacity = 0.20 * stageBrightnessFactor;
    stageBox.depthRailMat.opacity = 0.19 * stageBrightnessFactor;
    stageBox.cornerMat.opacity = 0.28 * stageBrightnessFactor;

    dissolveParticles.update(
      elapsed,
      dissolvePhase,
      dissolveT,
      dissolveCenterOffset,
      stageBrightnessFactor
    );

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

    const slot = computeSideBadgeSlot(badgeSlotPos, currentFrustum, smoothHead, smoothChest, hs, elapsed);
    lastBadgeDiameter = slot.diameter;
    lastBadgeRadius = slot.radius;

    if (characterPropsSuppressed) {
      hideAllCharacterBadgesAndProps();
      return;
    }

    animateSideBadgeRig(thinkingBadge, weights.thinking, badgeSlotPos, slot.diameter, elapsed, 2.4);
    animateSideBadgeRig(workingBadge, weights.working, badgeSlotPos, slot.diameter, elapsed, 3.2);
    animateSideBadgeRig(subagentsBadge, weights.subagents, badgeSlotPos, slot.diameter, elapsed, 3.0);
    animateSideBadgeRig(waitingBadge, weights.waiting_input, badgeSlotPos, slot.diameter, elapsed, 3.8);
    animateSideBadgeRig(errorBadge, weights.error, badgeSlotPos, slot.diameter, elapsed, 4.4);
    animateSideBadgeRig(celebrateBadge, weights.celebrate, badgeSlotPos, slot.diameter, elapsed, 3.6);

    const activeKind = (
      ['thinking', 'working', 'subagents', 'waiting_input', 'error', 'celebrate'] as BadgeKind[]
    ).find((k) => k === state);
    lastBadgeVisible = activeKind ? weights[activeKind] > 0.005 : false;
    lastBadgeOpacity = activeKind ? 0.98 * weights[activeKind] : 0;

    const wWork = weights.working;
    holoKeyboard.visible = wWork > 0.005;
    if (wWork > 0.005) {
      holoKeyboard.position.set(
        smoothHands.x,
        smoothHands.y - 0.025,
        THREE.MathUtils.clamp(smoothHands.z + 0.02, 0.14, 0.28)
      );
      holoKeyboard.scale.setScalar(
        (0.82 + 0.18 * wWork) * THREE.MathUtils.clamp(propZoomScale * 1.12, 0.68, 1.05)
      );
      touchGridMat.opacity = 0.68 * wWork;
    }

    const wSub = weights.subagents;
    subagentGroup.visible = wSub > 0.005;
    if (subagentGroup.visible) {
      const maxOrbitX = Math.max(0.24, Math.min(0.68, currentFrustum.halfWidth * 0.72));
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
      }
    }

    const wCel = weights.celebrate;
    confettiGroup.visible = wCel > 0.005;
    if (confettiGroup.visible) {
      const yBottom = -1.05;
      const spanY = 2.15;
      for (const s of spiralSparkles) {
        s.life += dt;
        if (s.life >= s.maxLife) s.life -= s.maxLife;
        const t = s.life / s.maxLife;
        s.angle += s.angVel * dt;
        const r = s.radius * (0.85 + 0.25 * Math.sin(t * Math.PI));
        s.sprite.position.set(
          smoothChest.x + Math.cos(s.angle) * r,
          yBottom + t * spanY,
          smoothChest.z + Math.sin(s.angle) * (r * 0.36)
        );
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
    return {
      state: lastActiveState,
      visible: lastBadgeVisible,
      center: { x: badgeSlotPos.x, y: badgeSlotPos.y, z: badgeSlotPos.z },
      radius: r,
      diameter: lastBadgeDiameter,
      opacity: lastBadgeOpacity,
      frustum: { ...currentFrustum },
      bezelBounds,
      insideBezel: true,
      clearOfFace: true,
      sweatDropVisible: false,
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
    contactShadowTexture.dispose();
    dioramaBackdropTexture.dispose();
    barGradTex.dispose();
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
      if (Number.isFinite(camZ) && camZ > 1) currentCamZ = camZ;
    },
    setCameraY: (camY: number) => {
      if (Number.isFinite(camY)) currentCamY = camY;
    },
    setSubagentCount,
    setDioramaEnabled: (enabled: boolean) => {
      dioramaSettingEnabled = Boolean(enabled);
      syncStageElementVisibilities();
    },
    setCharacterVisible: (visible: boolean) => {
      characterStageVisible = Boolean(visible);
      syncStageElementVisibilities();
      if (!characterStageVisible) hideAllCharacterBadgesAndProps();
    },
    setPedestalVisible: (visible: boolean) => {
      pedestalSettingEnabled = Boolean(visible);
      syncStageElementVisibilities();
    },
    setCharacterPropsSuppressed: (suppressed: boolean) => {
      characterPropsSuppressed = Boolean(suppressed);
      if (characterPropsSuppressed) hideAllCharacterBadgesAndProps();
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
    getSpectrumDiagnostics: (): WebSpectrumAlignmentDiagnostics => ({
      enabled: spectrumEnabled,
      visible: spectrumGroup.visible,
      barCount: SPECTRUM_BAR_COUNT,
      minFreqHz: SPECTRUM_MIN_HZ,
      maxFreqHz: SPECTRUM_MAX_HZ,
      maxHeightSetting: spectrumMaxHeightRatio,
      maxBarHeight: lastSpectrumMaxH,
      maxHeightRatio: lastSpectrumMaxRatio,
      avgEnergy: lastSpectrumAvg,
      activeBarsCount: lastActiveBarsCount,
      bandHeights: { ...lastBandHeights },
      spectrumZ: SPECTRUM_Z,
      backWallZ: DIORAMA_BACK_Z,
      baselineY: lastBackFloorY,
      backFloorY: lastBackFloorY,
      railHalfSpan: lastRailHalfSpan,
      backWallHalfW: lastBackWallHalfW,
      firstBarLeftEdge: lastFirstBarLeftX,
      lastBarRightEdge: lastBarRightX,
      withinBackWall: lastRailHalfSpan <= lastBackWallHalfW + 0.0001,
      backWallMinX: lastBackWallMinX,
      backWallMaxX: lastBackWallMaxX,
      railMinX: lastRailMinX,
      railMaxX: lastRailMaxX,
      firstBarLeftX: lastFirstBarLeftX,
      lastBarRightX: lastBarRightX,
      insideBackWallSpan:
        lastRailMinX >= lastBackWallMinX - 0.0001 && lastRailMaxX <= lastBackWallMaxX + 0.0001,
    }),
    setSceneBrightness: (brightness: number) => {
      const b = THREE.MathUtils.clamp(Number.isFinite(brightness) ? brightness : 0.72, 0.35, 1.40);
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
