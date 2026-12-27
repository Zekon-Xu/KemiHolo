import * as THREE from 'three';

export type DissolvePresencePhase = 'center' | 'dissolving_out' | 'hidden' | 'materializing_in';

export interface SavedOrigMatState {
  transparent: boolean;
  opacity: number;
  depthWrite: boolean;
  alphaTest: number;
  hasEmissive: boolean;
  emissiveR: number;
  emissiveG: number;
  emissiveB: number;
  emissiveIntensity: number;
}

export interface MaterialRestorationSummary {
  totalSubMaterials: number;
  origOpaqueCount: number;
  currentOpaqueCount: number;
  transparentCount: number;
  depthWriteCount: number;
  minOpacity: number;
  maxOpacity: number;
  allOriginalStatesRestored: boolean;
}

export interface DissolveParticlesDiagnostics {
  visible: boolean;
  totalCount: number;
  activeCount: number;
  maxOpacity: number;
}

export function easeInOutCubic(t: number): number {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function ensureMaterialOrigState(mat: THREE.Material): SavedOrigMatState {
  if (!mat.userData) {
    mat.userData = {};
  }
  const existing = mat.userData.__origMatState as SavedOrigMatState | undefined;
  if (existing) {
    return existing;
  }

  const anyMat = mat as unknown as {
    emissive?: THREE.Color;
    emissiveIntensity?: number;
  };
  const hasEmissive = anyMat.emissive instanceof THREE.Color;
  const saved: SavedOrigMatState = {
    transparent: Boolean(mat.transparent),
    opacity: typeof mat.opacity === 'number' ? mat.opacity : 1.0,
    depthWrite: mat.depthWrite !== false,
    alphaTest: typeof mat.alphaTest === 'number' ? mat.alphaTest : 0,
    hasEmissive,
    emissiveR: hasEmissive && anyMat.emissive ? anyMat.emissive.r : 0,
    emissiveG: hasEmissive && anyMat.emissive ? anyMat.emissive.g : 0,
    emissiveB: hasEmissive && anyMat.emissive ? anyMat.emissive.b : 0,
    emissiveIntensity:
      typeof anyMat.emissiveIntensity === 'number' ? anyMat.emissiveIntensity : 1.0,
  };
  mat.userData.__origMatState = saved;
  return saved;
}

/**
 * Saves every sub-material's original `{ transparent, opacity, depthWrite, alphaTest, emissive }`
 * once on `mat.userData.__origMatState` right after PMX / VRM / GLB model load.
 */
export function saveObjectOriginalMaterialState(root: THREE.Object3D | null): void {
  if (!root) return;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (mat) ensureMaterialOrigState(mat);
    }
  });
}

/**
 * Applies smooth dissolve / materialize alpha & subtle Firefly emerald-cyan / emerald-gold
 * bioluminescent emissive shimmer while `alpha < 0.995`, and enforces the CRITICAL Material
 * Restoration Guard the instant `alpha >= 0.995` so opaque anime hair, face, and dress meshes
 * NEVER suffer semi-transparent depth-sorting artifacts while standing on stage.
 */
export function applyObjectDissolveMaterialState(
  root: THREE.Object3D | null,
  alpha: number,
  glowPulse = 0,
  tintMode: 'emerald_cyan' | 'emerald_gold' = 'emerald_cyan'
): void {
  if (!root) return;

  const isFullyMaterialized = alpha >= 0.995;
  const clampedAlpha = THREE.MathUtils.clamp(alpha, 0, 1);
  const pulse = THREE.MathUtils.clamp(glowPulse, 0, 1);

  // Gentle, understated bioluminescent tint in linear RGB (Firefly emerald-cyan on dissolve, warm emerald-gold on materialize)
  const addR = tintMode === 'emerald_gold' ? 0.055 : 0.032;
  const addG = tintMode === 'emerald_gold' ? 0.105 : 0.105;
  const addB = tintMode === 'emerald_gold' ? 0.055 : 0.088;

  const seen = new Set<THREE.Material>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);

      const orig = ensureMaterialOrigState(mat);
      const anyMat = mat as unknown as {
        emissive?: THREE.Color;
        emissiveIntensity?: number;
      };

      if (isFullyMaterialized) {
        const needsRestore =
          Boolean(mat.userData.__dissolveFading) ||
          mat.transparent !== orig.transparent ||
          Math.abs(mat.opacity - orig.opacity) > 1e-4 ||
          mat.depthWrite !== orig.depthWrite ||
          Math.abs(mat.alphaTest - orig.alphaTest) > 1e-4;

        if (needsRestore) {
          mat.transparent = orig.transparent;
          mat.opacity = orig.opacity;
          mat.depthWrite = orig.depthWrite;
          mat.alphaTest = orig.alphaTest;
          if (orig.hasEmissive && anyMat.emissive instanceof THREE.Color) {
            anyMat.emissive.setRGB(orig.emissiveR, orig.emissiveG, orig.emissiveB);
            if (typeof anyMat.emissiveIntensity === 'number') {
              anyMat.emissiveIntensity = orig.emissiveIntensity;
            }
          }
          mat.userData.__dissolveFading = false;
          mat.needsUpdate = true;
        }
      } else {
        const enteringFade = !mat.userData.__dissolveFading || !mat.transparent;
        mat.transparent = true;
        mat.opacity = orig.opacity * clampedAlpha;
        mat.depthWrite = orig.depthWrite;
        // Scale alphaTest proportionally so alpha-cutout face textures fade smoothly all the way to 0
        if (orig.alphaTest > 0) {
          mat.alphaTest = Math.max(0.004, orig.alphaTest * Math.max(0.01, clampedAlpha));
        }
        if (orig.hasEmissive && anyMat.emissive instanceof THREE.Color) {
          anyMat.emissive.setRGB(
            Math.min(1, orig.emissiveR + addR * pulse),
            Math.min(1, orig.emissiveG + addG * pulse),
            Math.min(1, orig.emissiveB + addB * pulse)
          );
          if (typeof anyMat.emissiveIntensity === 'number') {
            anyMat.emissiveIntensity = Math.max(orig.emissiveIntensity, 1.0);
          }
        }
        if (enteringFade) {
          mat.userData.__dissolveFading = true;
          mat.needsUpdate = true;
        }
      }
    }
  });
}

export function inspectObjectMaterialState(
  root: THREE.Object3D | null
): MaterialRestorationSummary {
  if (!root) {
    return {
      totalSubMaterials: 0,
      origOpaqueCount: 0,
      currentOpaqueCount: 0,
      transparentCount: 0,
      depthWriteCount: 0,
      minOpacity: 0,
      maxOpacity: 0,
      allOriginalStatesRestored: true,
    };
  }

  const seen = new Set<THREE.Material>();
  let origOpaqueCount = 0;
  let currentOpaqueCount = 0;
  let transparentCount = 0;
  let depthWriteCount = 0;
  let minOpacity = Infinity;
  let maxOpacity = -Infinity;
  let allRestored = true;

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);
      const orig = ensureMaterialOrigState(mat);
      if (!orig.transparent) origOpaqueCount += 1;
      if (!mat.transparent) currentOpaqueCount += 1;
      else transparentCount += 1;
      if (mat.depthWrite) depthWriteCount += 1;
      if (mat.opacity < minOpacity) minOpacity = mat.opacity;
      if (mat.opacity > maxOpacity) maxOpacity = mat.opacity;

      if (
        mat.transparent !== orig.transparent ||
        Math.abs(mat.opacity - orig.opacity) > 1e-3 ||
        mat.depthWrite !== orig.depthWrite ||
        Math.abs(mat.alphaTest - orig.alphaTest) > 1e-3
      ) {
        allRestored = false;
      }
    }
  });

  if (seen.size === 0) {
    minOpacity = 0;
    maxOpacity = 0;
  }

  return {
    totalSubMaterials: seen.size,
    origOpaqueCount,
    currentOpaqueCount,
    transparentCount,
    depthWriteCount,
    minOpacity: Number(minOpacity.toFixed(3)),
    maxOpacity: Number(maxOpacity.toFixed(3)),
    allOriginalStatesRestored: allRestored,
  };
}

function createFireflySoftOrbTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const c = size * 0.5;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0.0, 'rgba(255, 255, 255, 0.95)');
    g.addColorStop(0.16, 'rgba(255, 255, 255, 0.72)');
    g.addColorStop(0.42, 'rgba(255, 255, 255, 0.30)');
    g.addColorStop(0.74, 'rgba(255, 255, 255, 0.08)');
    g.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createFireflyStarlightTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const c = size * 0.5;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    g.addColorStop(0.22, 'rgba(255, 255, 255, 0.65)');
    g.addColorStop(0.62, 'rgba(255, 255, 255, 0.16)');
    g.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.beginPath();
    const outer = c * 0.84;
    const inner = c * 0.15;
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

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface FireflyMote {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  anchorX: number;
  anchorY: number;
  anchorZ: number;
  baseAngle: number;
  baseRadiusXZ: number;
  swirlDir: 1 | -1;
  swirlRadians: number;
  driftOutR: number;
  riseY: number;
  driftZ: number;
  baseScale: number;
  peakOpacity: number;
  twinkleSpeed: number;
  twinklePhase: number;
  flutterPhase: number;
  stagger: number;
}

export interface FluorescentDissolveParticleSystem {
  group: THREE.Group;
  update: (
    elapsed: number,
    phase: DissolvePresencePhase,
    dissolveT: number,
    centerOffset?: { x: number; y: number; z: number },
    brightnessFactor?: number
  ) => void;
  hideImmediate: () => void;
  getDiagnostics: () => DissolveParticlesDiagnostics;
  dispose: () => void;
}

export const PARTICLE_COUNT = 26;

/**
 * 26-Particle Delicate Fluorescent Firefly Dissolve & Materialize VFX:
 * - Palette: Firefly emerald `#6ee7b7`, cyan-ice `#38bdf8`, warm starlight gold `#fde68a`
 * - Distributed along character's vertical silhouette volume:
 *   `x ∈ [-0.28, +0.28]`, `y ∈ [-0.95, +0.82]`, `z ∈ [-0.12, +0.16]`
 * - Airy, understated World-space `THREE.Sprite` motes (soft max opacity ~0.52, refined ~38% smaller scale)
 */
export function createFluorescentDissolveParticles(
  particleCount = PARTICLE_COUNT
): FluorescentDissolveParticleSystem {
  const requested = Math.round(particleCount);
  const count =
    requested === 108
      ? PARTICLE_COUNT
      : THREE.MathUtils.clamp(requested, 12, PARTICLE_COUNT);
  const group = new THREE.Group();
  group.name = 'FluorescentDissolveParticles';
  group.visible = false;

  const orbTex = createFireflySoftOrbTexture();
  const starTex = createFireflyStarlightTexture();

  // Exact Firefly fluorescent palette (#6ee7b7 emerald, #38bdf8 cyan-ice, #fde68a starlight gold)
  const paletteHex = [
    0x6ee7b7, // emerald
    0x6ee7b7, // emerald (weighted ~50% for Firefly signature aura)
    0x38bdf8, // cyan-ice (~25%)
    0xfde68a, // warm starlight gold (~25%)
  ];

  const rng = mulberry32(20261227);
  const motes: FireflyMote[] = [];

  for (let i = 0; i < count; i++) {
    // Stratified vertical silhouette distribution y ∈ [-0.95, +0.82]
    const vNorm = (i + 0.15 + rng() * 0.70) / count; // 0..1 bottom-to-top
    const anchorY = THREE.MathUtils.lerp(-0.95, 0.82, vNorm);

    // Tapered anime silhouette width envelope within [-0.28, +0.28]:
    // boots/legs narrower, skirt/torso wider, shoulders medium, head compact
    const silhouetteHalfW =
      vNorm < 0.25
        ? 0.18 // legs
        : vNorm < 0.56
          ? 0.28 // skirt & waist/hands
          : vNorm < 0.80
            ? 0.24 // chest & shoulders
            : 0.19; // head & hair
    // Mix interior volume + silhouette rim concentration so her outline glows clearly
    const signedUnitX = (rng() * 2 - 1) * (0.35 + 0.65 * Math.sqrt(rng()));
    const anchorX = THREE.MathUtils.clamp(signedUnitX * silhouetteHalfW, -0.28, 0.28);
    const anchorZ = THREE.MathUtils.lerp(-0.12, 0.16, rng());

    const isStarCore = i % 5 === 0;
    const colorHex = paletteHex[i % paletteHex.length];

    // 3 delicate, airy firefly mote size tiers (~38% smaller sprite scale for understated elegance)
    const tierRoll = rng();
    const baseScale =
      tierRoll < 0.40
        ? 0.038 + rng() * 0.020
        : tierRoll < 0.84
          ? 0.062 + rng() * 0.029
          : 0.096 + rng() * 0.037;

    const mat = new THREE.SpriteMaterial({
      map: isStarCore ? starTex : orbTex,
      color: colorHex,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      depthWrite: false,
      depthTest: true,
    });

    const sprite = new THREE.Sprite(mat);
    sprite.renderOrder = 14;
    sprite.position.set(anchorX, anchorY, anchorZ);
    sprite.scale.set(baseScale, baseScale, 1);
    group.add(sprite);

    const baseAngle = Math.atan2(anchorZ, anchorX || 0.001) + (rng() - 0.5) * 0.6;
    const baseRadiusXZ = Math.hypot(anchorX, anchorZ);
    const swirlDir: 1 | -1 = i % 2 === 0 ? 1 : -1;

    // Gentle upward-and-outward helical drift parameters
    const stagger = THREE.MathUtils.clamp((1 - vNorm) * 0.12 + rng() * 0.12, 0, 0.24);

    motes.push({
      sprite,
      mat,
      anchorX,
      anchorY,
      anchorZ,
      baseAngle,
      baseRadiusXZ,
      swirlDir,
      swirlRadians: (0.85 + rng() * 1.15) * swirlDir,
      driftOutR: 0.20 + rng() * 0.38,
      riseY: 0.24 + rng() * 0.46,
      driftZ: (rng() - 0.42) * 0.18,
      baseScale,
      peakOpacity: isStarCore ? 0.52 : 0.36 + rng() * 0.14,
      twinkleSpeed: 5.2 + rng() * 5.6,
      twinklePhase: rng() * Math.PI * 2,
      flutterPhase: rng() * Math.PI * 2,
      stagger,
    });
  }

  let lastActiveCount = 0;
  let lastMaxOpacity = 0;

  function hideImmediate(): void {
    group.visible = false;
    lastActiveCount = 0;
    lastMaxOpacity = 0;
    for (const m of motes) {
      m.mat.opacity = 0;
      m.sprite.visible = false;
    }
  }

  function update(
    elapsed: number,
    phase: DissolvePresencePhase,
    dissolveT: number,
    centerOffset = { x: 0, y: 0, z: 0 },
    brightnessFactor = 1.0
  ): void {
    if (
      (phase === 'center' && dissolveT <= 0.001) ||
      (phase === 'hidden' && dissolveT >= 0.999)
    ) {
      if (group.visible) hideImmediate();
      return;
    }

    const tGlobal = THREE.MathUtils.clamp(dissolveT, 0, 1);
    const isMaterializing = phase === 'materializing_in';
    const bMul = THREE.MathUtils.clamp(brightnessFactor, 0.72, 1.08);

    let activeCount = 0;
    let maxOp = 0;

    for (let i = 0; i < motes.length; i++) {
      const m = motes[i];
      // Local particle displacement parameter `disp` (0 = on silhouette, 1 = fully drifted outward/upward)
      const span = Math.max(0.4, 1.0 - m.stagger);
      let disp: number;
      let env: number;

      if (!isMaterializing) {
        // Exit (`dissolving_out`): `tGlobal` goes 0 -> 1.
        // Particles ignite swiftly along the silhouette, swirl upward & outward, and fade softly into the dark stage.
        const localT = THREE.MathUtils.clamp((tGlobal - m.stagger * 0.75) / span, 0, 1);
        disp = 1 - Math.pow(1 - localT, 1.85);
        const fadeIn = THREE.MathUtils.smoothstep(localT, 0.0, 0.14);
        const fadeOut = 1.0 - THREE.MathUtils.smoothstep(localT, 0.58, 1.0);
        env = fadeIn * fadeOut;
      } else {
        // Entrance (`materializing_in`): `tGlobal` goes 1 -> 0 (`inT = 1 - tGlobal` goes 0 -> 1).
        // Particles appear in surrounding air and swirl/converge inward onto the silhouette (`x = 0`).
        const inT = 1.0 - tGlobal;
        const localIn = THREE.MathUtils.clamp((inT - m.stagger * 0.75) / span, 0, 1);
        const conv = easeInOutCubic(localIn); // 0 (outer air) -> 1 (converged onto silhouette)
        disp = 1.0 - conv;
        const fadeIn = THREE.MathUtils.smoothstep(localIn, 0.0, 0.18);
        const fadeOut = 1.0 - THREE.MathUtils.smoothstep(localIn, 0.72, 1.0);
        env = fadeIn * fadeOut;
      }

      const twinkle = 0.72 + 0.28 * Math.sin(elapsed * m.twinkleSpeed + m.twinklePhase);
      const opacity = THREE.MathUtils.clamp(m.peakOpacity * env * twinkle * bMul, 0, 0.52);

      if (opacity <= 0.008) {
        m.sprite.visible = false;
        m.mat.opacity = 0;
        continue;
      }

      m.sprite.visible = true;
      m.mat.opacity = opacity;
      activeCount += 1;
      if (opacity > maxOp) maxOp = opacity;

      // Helical swirl + upward float + delicate firefly flutter around character silhouette
      const angle = m.baseAngle + m.swirlRadians * disp;
      const curR = m.baseRadiusXZ + m.driftOutR * disp;
      const flutterX = Math.sin(elapsed * 3.6 + m.flutterPhase) * 0.024 * disp;
      const flutterY = Math.cos(elapsed * 2.9 + m.flutterPhase) * 0.018 * disp;

      const x =
        centerOffset.x +
        THREE.MathUtils.lerp(m.anchorX, Math.cos(angle) * curR, disp) +
        flutterX;
      const y = centerOffset.y + m.anchorY + m.riseY * Math.pow(disp, 1.08) + flutterY;
      const z =
        centerOffset.z +
        THREE.MathUtils.lerp(m.anchorZ, Math.sin(angle) * (curR * 0.42) + m.driftZ, disp);

      m.sprite.position.set(x, y, z);

      const scalePulse = (0.68 + 0.32 * env) * (0.88 + 0.12 * twinkle);
      const s = m.baseScale * scalePulse;
      m.sprite.scale.set(s, s, 1);
    }

    group.visible = activeCount > 0;
    lastActiveCount = activeCount;
    lastMaxOpacity = Number(maxOp.toFixed(3));
  }

  function dispose(): void {
    orbTex.dispose();
    starTex.dispose();
    for (const m of motes) {
      m.mat.dispose();
    }
  }

  return {
    group,
    update,
    hideImmediate,
    getDiagnostics: () => ({
      visible: group.visible,
      totalCount: count,
      activeCount: lastActiveCount,
      maxOpacity: lastMaxOpacity,
    }),
    dispose,
  };
}
