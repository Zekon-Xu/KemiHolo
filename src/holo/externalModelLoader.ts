import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import { VRMLookAtQuaternionProxy } from '@pixiv/three-vrm-animation';
import { MMDLoader, TGALoader } from 'three-stdlib';
import type { AvatarFormat, ToonShadingMode } from '../shared/protocol';
import { saveObjectOriginalMaterialState } from './dissolveVfx';

export interface LoadedAvatarModel {
  group: THREE.Group;
  format: 'vrm' | 'pmx' | 'glb';
  vrm: VRM | null;
  mmdMesh: THREE.SkinnedMesh | null;
  boneMap: Map<string, THREE.Bone> | null;
  mixer: THREE.AnimationMixer | null;
  stageHeight: number;
  url: string;
  faceSmoothingInfo?: {
    faceMaterialNames: string[];
    smoothedVertexCount: number;
  };
  setShadingMode?: (mode: ToonShadingMode) => void;
  dispose: () => void;
}

function detectFormat(url: string, formatHint?: AvatarFormat | null): 'vrm' | 'pmx' | 'glb' {
  if (formatHint === 'pmx' || /\.(pmx|pmd)(\?|#|$)/i.test(url)) return 'pmx';
  if (formatHint === 'vrm' || /\.vrm(\?|#|$)/i.test(url)) return 'vrm';
  return 'glb';
}

/**
 * Builds a 64-texel `THREE.LinearFilter` **Soft-Edge 2D Anime Illustration Ramp** (or crisp 3-band Cel Ramp)
 * for non-skin PMX materials (hair, dress, sleeves, ribbons).
 *
 * Why this eliminates the "glossy PVC plastic / inflated 3D vinyl" look:
 * - Continuous 0..1 Phong-like grey ramps shade every curved cylinder with a continuous gradient, making cloth & hair
 *   look like molded glossy plastic.
 * - Authentic 2D anime / Honkai: Star Rail illustration shading uses **clean flat plateaus** (a wide flat lit plateau
 *   `~0.91` across the top ~60% of front `N·L`, a soft-feathered 18% transition edge, and a clean warm-tinted shadow
 *   plateau `~0.70`, with `0.0` back-light cutoff for `u <= 0.34` so back-rim lights only kiss silhouette edges!).
 */
export function createStudioToonGradientMap(mode: ToonShadingMode = 'soft'): THREE.DataTexture {
  const width = 64;
  const data = new Uint8Array(width * 4);

  for (let i = 0; i < width; i++) {
    const u = i / (width - 1); // 0..1 => dotNL in [-1..+1]
    let r = 0;
    let g = 0;
    let b = 0;

    if (mode === 'cel') {
      if (u <= 0.35) {
        r = g = b = 0;
      } else if (u < 0.44) {
        const t = (u - 0.35) / 0.09;
        const s = t * t * (3 - 2 * t);
        r = 0.66 * s;
        g = 0.65 * s;
        b = 0.71 * s;
      } else if (u < 0.62) {
        r = 0.68;
        g = 0.67;
        b = 0.72;
      } else {
        r = 0.92;
        g = 0.915;
        b = 0.92;
      }
    } else {
      // Soft-edge 2D anime matte illustration ramp:
      // 0..0.34: back-hemisphere cutoff (0)
      // 0.34..0.46: smooth rise into clean anime shadow plateau (~0.71)
      // 0.46..0.55: flat anime shadow plateau (~0.71, subtle warm-violet depth)
      // 0.55..0.72: soft-feathered 2D brush transition into lit plateau
      // 0.72..1.00: wide flat matte lit plateau (~0.91, zero plastic hotspot!)
      if (u <= 0.34) {
        r = g = b = 0;
      } else if (u < 0.46) {
        const t = (u - 0.34) / 0.12;
        const s = t * t * (3 - 2 * t);
        r = 0.72 * s;
        g = 0.705 * s;
        b = 0.74 * s;
      } else if (u < 0.55) {
        r = 0.72;
        g = 0.705;
        b = 0.74;
      } else if (u < 0.72) {
        const t = (u - 0.55) / 0.17;
        const s = t * t * (3 - 2 * t);
        r = THREE.MathUtils.lerp(0.72, 0.915, s);
        g = THREE.MathUtils.lerp(0.705, 0.91, s);
        b = THREE.MathUtils.lerp(0.74, 0.91, s);
      } else {
        r = 0.915;
        g = 0.91;
        b = 0.91;
      }
    }

    data[i * 4] = Math.max(0, Math.min(255, Math.round(r * 255)));
    data[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
    data[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
    data[i * 4 + 3] = 255;
  }

  const tex = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Full-RGB **Warm Rosy-Peach Subsurface Scattering (SSS) Anime Skin Ramp** (`isFace = true` ultra-flat
 * to erase nose creases, `isFace = false` gentle body-skin peach blush for neck/arms/hands).
 *
 * Paired with our `onBeforeCompile` `.rgb` gradientMap patch, this replaces lifeless chalky cream-white
 * greyscale shading with healthy, rosy anime peach-pink skin warmth!
 */
export function createAnimePeachSkinGradientMap(isFace: boolean): THREE.DataTexture {
  const width = 64;
  const data = new Uint8Array(width * 4);
  for (let i = 0; i < width; i++) {
    const u = i / (width - 1);
    let r = 0;
    let g = 0;
    let b = 0;

    if (u <= 0.34) {
      r = g = b = 0;
    } else if (isFace) {
      // Face skin: ultra-flat rosy-peach cushion (shadow RGB(0.92, 0.75, 0.72) -> lit RGB(0.96, 0.88, 0.85))
      if (u < 0.47) {
        const t = (u - 0.34) / 0.13;
        const s = t * t * (3 - 2 * t);
        r = 0.92 * s;
        g = 0.755 * s;
        b = 0.725 * s;
      } else {
        const t = (u - 0.47) / 0.53;
        const s = t * t * (3 - 2 * t);
        r = THREE.MathUtils.lerp(0.92, 0.965, s);
        g = THREE.MathUtils.lerp(0.755, 0.885, s);
        b = THREE.MathUtils.lerp(0.725, 0.855, s);
      }
    } else {
      // Body skin (neck, hands, legs): soft peachy-coral SSS shadow -> rosy porcelain lit plateau
      if (u < 0.46) {
        const t = (u - 0.34) / 0.12;
        const s = t * t * (3 - 2 * t);
        r = 0.88 * s;
        g = 0.69 * s;
        b = 0.66 * s;
      } else if (u < 0.66) {
        const t = (u - 0.46) / 0.20;
        const s = t * t * (3 - 2 * t);
        r = THREE.MathUtils.lerp(0.88, 0.96, s);
        g = THREE.MathUtils.lerp(0.69, 0.885, s);
        b = THREE.MathUtils.lerp(0.66, 0.855, s);
      } else {
        r = 0.96;
        g = 0.885;
        b = 0.855;
      }
    }

    data[i * 4] = Math.max(0, Math.min(255, Math.round(r * 255)));
    data[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
    data[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const FACE_SKIN_MAT_RE =
  /^(颜|顔|脸|臉|面|面部|脸部|脸皮|顔肌|头皮|face|face_?skin|head_?skin|skin_?face)[0-9_a-z+\-\s]*$/i;
const BODY_SKIN_MAT_RE =
  /^(皮肤|皮膚|肌|体|身体|身體|手|腿|skin|body_?skin)[0-9_a-z+\-\s]*$/i;
const FACE_EYE_WHITE_MAT_RE = /^(眼白|白目|eye_?white|sclera)[0-9_a-z+\-\s]*$/i;
const MOUTH_CAVITY_MAT_RE = /^(口|口腔|口内|嘴|舌|舌头|牙|牙齿|齿|齒|mouth|oral|tongue|teeth)[0-9_a-z+\-\s]*$/i;
const FACIAL_DECAL_MAT_RE =
  /(頬|腮红|脸红|照れ|青ざめ|鼻線|鼻线|線|影|表情|涙|泪|眉|睫|目光|高光|^gg$|blush|extraface|eyelight|highlight|decal|tear)/i;
const METALLIC_OR_GEM_MAT_RE = /(铁|鐵|金属|金屬|金|银|銀|铜|宝石|寶石|神之眼|水晶|镜|metal|gold|silver|gem|crystal)/i;
const NON_FACE_SKIN_EXCLUDE_RE =
  /(眉|睫|目|眼|瞳|齿|齒|牙|舌|口|唇|表情|照れ|髪|髮|发|服|衣|裙|袖|鞋|袜|eye|mouth|brow|lash|highlight|shadow|extra|trans)/i;

function isPmxFaceSkinMaterial(matName: string, texUrl?: string): boolean {
  const n = (matName || '').trim();
  if (NON_FACE_SKIN_EXCLUDE_RE.test(n)) return false;
  if (FACE_SKIN_MAT_RE.test(n)) return true;
  if (/(?:^|[_.\-\s])(face|face_?skin|head_?skin)[0-9]*$/i.test(n)) return true;
  if (/^(皮肤|肌|skin)[0-9]*$/i.test(n) && texUrl && /(脸|臉|顔|颜|面|face)\./i.test(texUrl)) {
    return true;
  }
  if ((n.includes('脸') || n.includes('顔') || n.includes('颜')) && !NON_FACE_SKIN_EXCLUDE_RE.test(n)) {
    return true;
  }
  return false;
}

function isPmxBodySkinMaterial(matName: string, texUrl?: string): boolean {
  const n = (matName || '').trim();
  if (isPmxFaceSkinMaterial(n, texUrl)) return false;
  if (NON_FACE_SKIN_EXCLUDE_RE.test(n)) return false;
  if (BODY_SKIN_MAT_RE.test(n) || /(?:^|[_.\-\s])(body|body_?skin|arm|arms|leg|legs)[0-9]*$/i.test(n)) {
    // Exclude full outfit materials named `体` that actually map to `衣.png`!
    if (/^(体|身体|body)$/i.test(n) && texUrl && /(衣|服|cloth|dress|torso|jacket)/i.test(texUrl)) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Genshin / Honkai: Star Rail style **Spherical Face Normal Smoothing**:
 * Replaces sharp 3D nose-bridge & cheek polygon crease normals on face-skin vertices
 * with a smooth front-facing head spheroid normal (`88% spheroid + 12% original normal`),
 * completely eliminating the sharp triangular "origami / Pinocchio nose" shadow under any light angle!
 */
function applySphericalFaceNormalSmoothing(
  geometry: THREE.BufferGeometry,
  faceMatIndices: Set<number>
): number {
  if (faceMatIndices.size === 0) return 0;
  const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  const normAttr = geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
  if (!posAttr || !normAttr) return 0;

  const indexAttr = geometry.getIndex();
  const groups = geometry.groups;
  if (!groups || groups.length === 0) return 0;

  const faceVertSet = new Set<number>();
  for (const grp of groups) {
    if (grp.materialIndex === undefined || !faceMatIndices.has(grp.materialIndex)) continue;
    const end = grp.start + grp.count;
    if (indexAttr) {
      const maxIdx = Math.min(end, indexAttr.count);
      for (let i = grp.start; i < maxIdx; i++) {
        faceVertSet.add(indexAttr.getX(i));
      }
    } else {
      const maxIdx = Math.min(end, posAttr.count);
      for (let i = grp.start; i < maxIdx; i++) {
        faceVertSet.add(i);
      }
    }
  }

  if (faceVertSet.size === 0) return 0;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const vi of faceVertSet) {
    const x = posAttr.getX(vi);
    const y = posAttr.getY(vi);
    const z = posAttr.getZ(vi);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const faceWidth = Math.max(0.2, maxX - minX);
  const centerX = (minX + maxX) * 0.5;
  const centerY = minY + (maxY - minY) * 0.48;
  const sphereZ = maxZ - faceWidth * 0.92;

  let smoothedCount = 0;
  const blend = 0.88;

  for (const vi of faceVertSet) {
    const nx = normAttr.getX(vi);
    const ny = normAttr.getY(vi);
    const nz = normAttr.getZ(vi);
    // Only smooth front/side face skin vertices (skip back-of-head / inner ear cavity normals pointing backward)
    if (nz < -0.35) continue;

    const px = posAttr.getX(vi);
    const py = posAttr.getY(vi);
    const pz = posAttr.getZ(vi);

    let sx = (px - centerX) * 0.26;
    let sy = (py - centerY) * 0.22;
    let sz = Math.max(faceWidth * 0.55, pz - sphereZ);
    const sLen = Math.hypot(sx, sy, sz) || 1;
    sx /= sLen;
    sy /= sLen;
    sz /= sLen;

    let bx = nx * (1 - blend) + sx * blend;
    let by = ny * (1 - blend) + sy * blend;
    let bz = nz * (1 - blend) + sz * blend;
    const bLen = Math.hypot(bx, by, bz) || 1;
    normAttr.setXYZ(vi, bx / bLen, by / bLen, bz / bLen);
    smoothedCount++;
  }

  if (smoothedCount > 0) {
    normAttr.needsUpdate = true;
  }
  return smoothedCount;
}

/**
 * Loads:
 * 1. VRM 0.0 / VRM 1.0 avatars (.vrm with MToon, humanoid bones, expressions, springBones)
 * 2. High-detail MMD characters (.pmx / .pmd with TGALoader, sphere maps, Chinese texture subpaths)
 * 3. Animated GLB / GLTF 3D pets (.glb / .gltf with embedded AnimationMixer clips)
 * Auto-centers and auto-scales every model cleanly onto the obsidian display plinth (-1.12).
 */
export async function loadAvatarModel(
  url: string,
  formatHint?: AvatarFormat | null
): Promise<LoadedAvatarModel> {
  const detected = detectFormat(url, formatHint);

  // -------------------------------------------------------------------------
  // PATH A: MMD (.pmx / .pmd) CHARACTER LOADER
  // -------------------------------------------------------------------------
  if (detected === 'pmx') {
    const manager = new THREE.LoadingManager();
    // Normalize Windows backslashes inside PMX texture paths (e.g. "tex\裤子.png" -> "tex/裤子.png")
    manager.setURLModifier((rawUrl) => rawUrl.replace(/\\/g, '/'));
    manager.addHandler(/\.tga$/i, new TGALoader(manager));
    manager.addHandler(/\.(spa|sph)$/i, new THREE.TextureLoader(manager));

    const mmdLoader = new MMDLoader(manager);
    const mmdMesh = await mmdLoader.loadAsync(url);
    mmdMesh.frustumCulled = false;
    mmdMesh.castShadow = false;
    mmdMesh.receiveShadow = false;

    // Fix MMDToonMaterial / MeshToonMaterial overexposure:
    // 1. Replace flat white/solid-BMP gradientMap with soft 3-stop cel-shaded DataTexture (0.74 -> 0.88 -> 0.95)
    // 2. Clamp pure #ffffff diffuse color luminance to max 0.94, zero emissive, tiny 0.02 specular
    // 3. Ensure sRGB colorSpace on base & sphere-map textures
    const softGradientMap = createStudioToonGradientMap('soft');
    const celGradientMap = createStudioToonGradientMap('cel');
    const faceGradientMap = createAnimePeachSkinGradientMap(true);
    const bodySkinGradientMap = createAnimePeachSkinGradientMap(false);
    let activeRamp: THREE.DataTexture = softGradientMap;
    const mats = Array.isArray(mmdMesh.material) ? mmdMesh.material : [mmdMesh.material];
    const faceMatIndices = new Set<number>();
    const skinOrEyeRampIndices = new Set<number>();
    const faceMaterialNames: string[] = [];

    for (let mi = 0; mi < mats.length; mi++) {
      const mat = mats[mi];
      const anyMat = mat as unknown as {
        name?: string;
        color?: THREE.Color;
        opacity?: number;
        alphaTest?: number;
        transparent?: boolean;
        depthWrite?: boolean;
        side?: THREE.Side;
        blending?: THREE.Blending;
        polygonOffset?: boolean;
        polygonOffsetFactor?: number;
        polygonOffsetUnits?: number;
        userData?: {
          outlineParameters?: {
            thickness?: number;
            visible?: boolean;
          };
        };
        map?: (THREE.Texture & {
          source?: { data?: { src?: string } };
          readyCallbacks?: Array<unknown>;
        }) | null;
        envMap?: THREE.Texture | null;
        combine?: THREE.Combine;
        reflectivity?: number;
        gradientMap?: THREE.Texture | null;
        specular?: THREE.Color;
        shininess?: number;
        emissive?: THREE.Color;
        onBeforeCompile?: (shader: { fragmentShader: string }) => void;
        customProgramCacheKey?: () => string;
        needsUpdate?: boolean;
      };
      const matName = (anyMat.name || '').trim();
      const mapSrc = String(anyMat.map?.source?.data?.src || anyMat.map?.name || '');
      const isFaceSkin = isPmxFaceSkinMaterial(matName, mapSrc);
      const isBodySkin = isPmxBodySkinMaterial(matName, mapSrc);
      const isEyeWhite = FACE_EYE_WHITE_MAT_RE.test(matName);
      const isMouthCavity = MOUTH_CAVITY_MAT_RE.test(matName);
      const isFacialDecal =
        !isFaceSkin &&
        !isBodySkin &&
        !isEyeWhite &&
        !isMouthCavity &&
        (FACIAL_DECAL_MAT_RE.test(matName) || /extraface|eyelight|eyeHighlight|cheek|blush/i.test(mapSrc));
      const isMetalOrGem = METALLIC_OR_GEM_MAT_RE.test(matName);

      // Disable MMD outline shell parameters so backface outline shells never bleed across thin nose/lip geometry
      if (anyMat.userData?.outlineParameters) {
        anyMat.userData.outlineParameters.visible = false;
        anyMat.userData.outlineParameters.thickness = 0;
      }

      // CRITICAL anti-Z-fighting & anti-mouth-bag-bleed fix for PMX faces (e.g. APOSS调整ok / chinaAiA):
      // 1. Face skin, body skin, sclera (`白目`), and internal mouth-bag/teeth/tongue (`口`/`舌`/`牙`)
      //    frequently share a 4K face texture atlas (`chinaAiA_face_dff_4k.png`) that has transparent eye holes.
      //    `three-stdlib` MMDLoader pushes an async `map.readyCallbacks` hook (`_checkImageTransparency`)
      //    that flips `mat.transparent = true` after image load and leaves `side = DoubleSide` + `CustomBlending`,
      //    causing back-facing inner mouth-bag & head-back triangles (`nz < 0`) to Z-fight and bleed grey lines
      //    across the nose, philtrum, and glabella!
      if ((isFaceSkin || isBodySkin || isEyeWhite || isMouthCavity) && (anyMat.opacity ?? 1) >= 0.995) {
        if (anyMat.map && Array.isArray(anyMat.map.readyCallbacks)) {
          anyMat.map.readyCallbacks.length = 0;
        }
        anyMat.transparent = false;
        anyMat.depthWrite = true;
        anyMat.blending = THREE.NormalBlending;
        // Alpha-test discards alpha=0 eye/mouth cutout holes in 4K face textures (e.g. 兰音Reine / chinaAiA)
        // while keeping 100% of skin pixels in the opaque depth-sorted pass!
        if (anyMat.map) {
          anyMat.alphaTest = 0.45;
        }
        if (isFaceSkin || isEyeWhite || isMouthCavity) {
          anyMat.side = THREE.FrontSide;
        }
      }

      // 2. Facial overlay decals (blush `頬染め`, `表情`, `鼻線`, `眉`, `睫`, `目光`, `gg`, or transparent overlays):
      //    pull forward cleanly in depth via `polygonOffset` and disable depthWrite when transparent so coplanar
      //    0.01mm facial decals NEVER Z-fight with underlying face skin!
      if (isFacialDecal || anyMat.transparent || (anyMat.opacity ?? 1) < 0.995) {
        if (isFacialDecal) {
          anyMat.polygonOffset = true;
          anyMat.polygonOffsetFactor = -1;
          anyMat.polygonOffsetUnits = -2;
        }
        if (anyMat.transparent || (anyMat.opacity ?? 1) < 0.995) {
          anyMat.depthWrite = false;
          if (!anyMat.polygonOffset) {
            anyMat.polygonOffset = true;
            anyMat.polygonOffsetFactor = -1;
            anyMat.polygonOffsetUnits = -2;
          }
        }
      }

      if (isFaceSkin) {
        faceMatIndices.add(mi);
        skinOrEyeRampIndices.add(mi);
        faceMaterialNames.push(matName);
      } else if (isBodySkin || isEyeWhite) {
        skinOrEyeRampIndices.add(mi);
      }

      // Unlock full-RGB colored gradientMap sampling in Three.js MeshToonMaterial / MMDToonMaterial!
      anyMat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          'vec3( texture2D( gradientMap, coord ).r )',
          'texture2D( gradientMap, coord ).rgb'
        );
      };
      anyMat.customProgramCacheKey = () => 'kemi-anime-matte-rgb-toon-v1';

      if (anyMat.map) {
        anyMat.map.colorSpace = THREE.SRGBColorSpace;
        if (anyMat.map.image) {
          anyMat.map.needsUpdate = true;
        }
      }

      // Eliminate glossy PVC vinyl plastic sheen: strip .spa/.sph envMap gloss on skin, face, hair, and cloth,
      // keeping only a delicate 0.14 reflection on explicit metal/gem ornaments!
      if (anyMat.envMap) {
        if (isMetalOrGem && !isFaceSkin && !isBodySkin) {
          anyMat.envMap.colorSpace = THREE.SRGBColorSpace;
          if (typeof anyMat.reflectivity === 'number') {
            anyMat.reflectivity = Math.min(anyMat.reflectivity, 0.14);
          }
        } else {
          anyMat.envMap.dispose();
          anyMat.envMap = null;
          anyMat.reflectivity = 0;
        }
      }

      if (
        anyMat.gradientMap &&
        anyMat.gradientMap !== softGradientMap &&
        anyMat.gradientMap !== celGradientMap &&
        anyMat.gradientMap !== faceGradientMap &&
        anyMat.gradientMap !== bodySkinGradientMap
      ) {
        anyMat.gradientMap.dispose();
      }
      anyMat.gradientMap = isFaceSkin || isEyeWhite
        ? faceGradientMap
        : isBodySkin
          ? bodySkinGradientMap
          : activeRamp;

      if (anyMat.color) {
        const lum =
          0.2126 * anyMat.color.r + 0.7152 * anyMat.color.g + 0.0722 * anyMat.color.b;
        const peak = Math.max(lum, anyMat.color.r, anyMat.color.g, anyMat.color.b);
        if (peak > 0.94) {
          anyMat.color.multiplyScalar(0.94 / peak);
        }
        // Infuse subtle healthy anime rosy-peach warmth into pale `#F7F5F2` face & body skin base colors
        // so even ambient shadow areas glow softly peachy-pink instead of dead chalky cream-white!
        if (isFaceSkin) {
          anyMat.color.r = Math.min(0.96, anyMat.color.r * 1.01);
          anyMat.color.g *= 0.895;
          anyMat.color.b *= 0.865;
        } else if (isBodySkin) {
          anyMat.color.r = Math.min(0.96, anyMat.color.r * 1.005);
          anyMat.color.g *= 0.915;
          anyMat.color.b *= 0.885;
        }
      }

      // Zero out Phong specular hotspots completely on non-metallic surfaces for a velvety 2D illustration finish!
      if (isMetalOrGem && !isFaceSkin && !isBodySkin) {
        anyMat.specular?.setRGB(0.03, 0.03, 0.03);
        if (typeof anyMat.shininess === 'number') anyMat.shininess = 12;
      } else {
        anyMat.specular?.setRGB(0, 0, 0);
        if (typeof anyMat.shininess === 'number') anyMat.shininess = 0;
      }
      anyMat.emissive?.setRGB(0, 0, 0);
      anyMat.needsUpdate = true;
    }

    // Smooth sharp 3D nose-bridge & cheek polygon normals on face skin groups
    const smoothedVertexCount = applySphericalFaceNormalSmoothing(mmdMesh.geometry, faceMatIndices);

    const setShadingMode = (mode: ToonShadingMode) => {
      const nextRamp = mode === 'cel' ? celGradientMap : softGradientMap;
      if (activeRamp === nextRamp) return;
      activeRamp = nextRamp;
      const matList = Array.isArray(mmdMesh.material) ? mmdMesh.material : [mmdMesh.material];
      for (let mi = 0; mi < matList.length; mi++) {
        if (skinOrEyeRampIndices.has(mi)) continue; // Keep warm peach skin ramp intact!
        const anyM = matList[mi] as unknown as {
          gradientMap?: THREE.Texture | null;
          needsUpdate?: boolean;
        };
        anyM.gradientMap = activeRamp;
        anyM.needsUpdate = true;
      }
    };

    const boneMap = new Map<string, THREE.Bone>();
    if (mmdMesh.skeleton?.bones) {
      for (const bone of mmdMesh.skeleton.bones) {
        if (!boneMap.has(bone.name)) {
          boneMap.set(bone.name, bone);
        }
      }
    }

    const wrapper = new THREE.Group();
    wrapper.name = 'PMXAvatarWrapper';

    mmdMesh.updateMatrixWorld(true);
    mmdMesh.geometry.computeBoundingBox();
    const box = new THREE.Box3().setFromObject(mmdMesh);
    if (mmdMesh.geometry.boundingBox) {
      const localGeoBox = mmdMesh.geometry.boundingBox.clone().applyMatrix4(mmdMesh.matrixWorld);
      box.union(localGeoBox);
    }
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    // Center X/Z on the character's core torso/pelvis skeleton when available so long trailing
    // evening-gown trains or capes (e.g. 兰音Reine_蝴蝶晚礼服) never push her off the plinth center!
    const coreBone =
      boneMap.get('センター') ?? boneMap.get('下半身') ?? boneMap.get('上半身') ?? boneMap.get('頭') ?? null;
    const corePos = new THREE.Vector3();
    if (coreBone) {
      coreBone.getWorldPosition(corePos);
    }
    const anchorX = coreBone ? corePos.x : center.x;
    const anchorZ = coreBone ? corePos.z : center.z;

    // Normalized full-silhouette height (including tall rabbit ears/hats) with ~1-finger top/bottom breathing margin
    const targetHeight = 1.88;
    const scale = targetHeight / Math.max(size.y, 0.001);
    mmdMesh.scale.setScalar(scale);
    mmdMesh.position.set(
      -anchorX * scale,
      -box.min.y * scale - 1.12,
      -anchorZ * scale
    );
    wrapper.add(mmdMesh);
    saveObjectOriginalMaterialState(wrapper);

    const dispose = () => {
      mmdMesh.geometry.dispose();
      softGradientMap.dispose();
      celGradientMap.dispose();
      faceGradientMap.dispose();
      bodySkinGradientMap.dispose();
      const matList = Array.isArray(mmdMesh.material) ? mmdMesh.material : [mmdMesh.material];
      for (const m of matList) {
        const tm = m as unknown as Record<string, unknown>;
        for (const key of ['map', 'envMap', 'gradientMap', 'alphaMap', 'lightMap']) {
          const tex = tm[key];
          if (
            tex instanceof THREE.Texture &&
            tex !== softGradientMap &&
            tex !== celGradientMap &&
            tex !== faceGradientMap &&
            tex !== bodySkinGradientMap
          ) {
            tex.dispose();
          }
        }
        m.dispose();
      }
    };

    return {
      group: wrapper,
      format: 'pmx',
      vrm: null,
      mmdMesh,
      boneMap,
      mixer: null,
      stageHeight: targetHeight,
      url,
      faceSmoothingInfo: {
        faceMaterialNames,
        smoothedVertexCount,
      },
      setShadingMode,
      dispose,
    };
  }

  // -------------------------------------------------------------------------
  // PATH B: VRM (.vrm) & GLB/GLTF (.glb / .gltf) LOADER
  // -------------------------------------------------------------------------
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));

  const gltf = await loader.loadAsync(url);
  const vrm = (gltf.userData?.vrm as VRM | undefined) ?? null;

  const wrapper = new THREE.Group();
  wrapper.name = vrm ? 'VRMAvatarWrapper' : 'ExternalModelWrapper';

  const modelRoot: THREE.Object3D = vrm ? vrm.scene : gltf.scene;

  if (vrm) {
    VRMUtils.rotateVRM0(vrm);
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);

    if (vrm.lookAt) {
      const lookAtProxy = new VRMLookAtQuaternionProxy(vrm.lookAt);
      lookAtProxy.name = 'VRMLookAtQuaternionProxy';
      vrm.scene.add(lookAtProxy);
    }
  }

  modelRoot.traverse((obj) => {
    obj.frustumCulled = false;
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = false;
      obj.receiveShadow = false;
    }
  });

  modelRoot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(modelRoot);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const heightDim = Math.max(size.y, 0.001);
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  const targetHeight = vrm ? 1.88 : 1.62; // Balanced scale with ~1-finger top & bottom breathing margin on plinth
  const scale = vrm ? targetHeight / heightDim : targetHeight / maxDim;

  modelRoot.scale.setScalar(scale);
  modelRoot.position.set(
    -center.x * scale,
    -box.min.y * scale - 1.12,
    -center.z * scale
  );

  wrapper.add(modelRoot);
  saveObjectOriginalMaterialState(wrapper);

  let mixer: THREE.AnimationMixer | null = null;
  if (!vrm && gltf.animations && gltf.animations.length > 0) {
    mixer = new THREE.AnimationMixer(modelRoot);
    const preferredClip =
      gltf.animations.find((c) => /idle|stand|wait|breathe|loop/i.test(c.name)) ??
      gltf.animations[0];
    const action = mixer.clipAction(preferredClip);
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.play();
  }

  function dispose(): void {
    if (mixer) {
      mixer.stopAllAction();
    }
    if (vrm) {
      VRMUtils.deepDispose(vrm.scene);
    } else {
      wrapper.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material.dispose();
          }
        }
      });
    }
  }

  return {
    group: wrapper,
    format: vrm ? 'vrm' : 'glb',
    vrm,
    mmdMesh: null,
    boneMap: null,
    mixer,
    stageHeight: size.y * scale,
    url,
    dispose,
  };
}

export const loadExternalModel = loadAvatarModel;
export type LoadedExternalModel = LoadedAvatarModel;
