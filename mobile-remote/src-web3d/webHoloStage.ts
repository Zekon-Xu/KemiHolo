import * as THREE from 'three';
import {
  DEFAULT_STUDIO_LIGHTING,
  STUDIO_LIGHTING_PRESETS,
  type AvatarFormat,
  type PetState,
  type StudioLightingConfig,
  type StudioLightingPresetId,
  type ToonShadingMode,
} from '../../src/shared/protocol';
import { createKemiModel } from '../../src/holo/kemiModel';
import { createAnimationController, type SceneLights } from '../../src/holo/animations';
import type { GazeDiagnostics } from '../../src/holo/gazeController';
import {
  CURSOR_TRAIL_PRESET_SWATCHES,
  createCursorTrailOverlay,
  installGlobalTactileButtons,
  type CursorTrailDiagnostics,
  type CursorTrailOverlayController,
} from '../../src/holo/interactivePolish';
import { loadAvatarModel, type LoadedAvatarModel } from '../../src/holo/externalModelLoader';
import type { AvatarAnchorSnapshot } from '../../src/holo/icons3d';
import { createWebHoloStageEffects } from './webStageEffects';
import { WebAudioSpectrumEngine } from './webAudioSpectrum';

export interface WebHoloStageConfig {
  modelUrl?: string;
  modelSlug?: string;
  characterVisible?: boolean;
  spectrumEnabled?: boolean;
  dioramaEnabled?: boolean;
  lightingPreset?: Exclude<StudioLightingPresetId, 'custom'>;
  shadingMode?: ToonShadingMode;
  sceneBrightness?: number;
  characterScale?: number;
  characterOffsetX?: number;
  characterOffsetY?: number;
  customBackgroundActive?: boolean;
  walkAwayEnabled?: boolean;
  walkDelaySec?: number;
}

export {
  CURSOR_TRAIL_PRESET_SWATCHES,
  createCursorTrailOverlay,
  installGlobalTactileButtons,
  type CursorTrailDiagnostics,
  type CursorTrailOverlayController,
};

export interface WebHoloStageController {
  loadCharacterModel: (url: string, slug?: string, formatHint?: AvatarFormat) => Promise<boolean>;
  setPetState: (state: PetState, subagentCount?: number) => void;
  getPetState: () => PetState;
  triggerRandomShowcase: () => { label: string; url: string } | null;
  setPointerGaze: (
    clientX: number,
    clientY: number,
    viewportWidth: number,
    viewportHeight: number,
    source?: 'mouse' | 'touch'
  ) => void;
  clearPointerGaze: () => void;
  getGazeDiagnostics: () => GazeDiagnostics;
  getMmdBoneDiagnostics: () => Record<
    string,
    { pos: [number, number, number]; rotDeg: [number, number, number]; worldPos: [number, number, number] }
  > | null;
  setOverlayOpen: (open: boolean) => void;
  applyConfig: (patch: Partial<WebHoloStageConfig>) => void;
  getAudioEngine: () => WebAudioSpectrumEngine;
  ingestDesktopAudioRelay: (bands32: number[] | null | undefined, active: boolean) => void;
  getDiagnostics: () => Record<string, unknown>;
  dispose: () => void;
}

declare global {
  interface Window {
    __webHoloStage?: WebHoloStageController;
    mountWebHoloStage?: (
      container: HTMLElement,
      initial?: WebHoloStageConfig
    ) => WebHoloStageController;
  }
}

const DEFAULT_WEB_PMX_URL = '/models/firefly-3-0/流萤3.0.pmx';

export function mountWebHoloStage(
  container: HTMLElement,
  initial: WebHoloStageConfig = {}
): WebHoloStageController {
  const cfg: Required<WebHoloStageConfig> = {
    modelUrl: initial.modelUrl || DEFAULT_WEB_PMX_URL,
    modelSlug: initial.modelSlug || 'firefly-3-0',
    characterVisible: initial.characterVisible !== false,
    spectrumEnabled: initial.spectrumEnabled !== false,
    dioramaEnabled: initial.dioramaEnabled !== false,
    lightingPreset: initial.lightingPreset || 'hsr-figurine',
    shadingMode: initial.shadingMode || 'soft',
    sceneBrightness: initial.sceneBrightness ?? 0.76,
    characterScale: initial.characterScale ?? 1.12,
    characterOffsetX: initial.characterOffsetX ?? 0.0,
    characterOffsetY: initial.characterOffsetY ?? 0.30,
    customBackgroundActive: Boolean(initial.customBackgroundActive),
    walkAwayEnabled: initial.walkAwayEnabled !== false,
    walkDelaySec: THREE.MathUtils.clamp(initial.walkDelaySec ?? 0.75, 0.25, 5.0),
  };

  // 1. Mobile GPU Friendly WebGL2 Renderer (capped cleanly at DPR <= 2)
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true,
  });
  const resolveCappedDpr = () => Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(resolveCappedDpr());
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = THREE.MathUtils.clamp(0.84 + cfg.sceneBrightness * 0.14, 0.78, 1.04);
  renderer.setClearColor(0x000000, cfg.customBackgroundActive ? 0 : 1);
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.style.display = 'block';
  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = cfg.customBackgroundActive ? null : new THREE.Color(0x03060c);

  // 2. 5-Channel Studio Lighting Rig
  const studioTarget = new THREE.Object3D();
  studioTarget.position.set(0, 0.2, 0);
  scene.add(studioTarget);

  const ambient = new THREE.AmbientLight(0xfff6f0, 0.56);
  const front = new THREE.DirectionalLight(0xfffaf5, 0.92);
  front.position.set(2.05, 2.64, 5.06);
  front.target = studioTarget;
  const left = new THREE.DirectionalLight(0xbae6fd, 0.42);
  left.position.set(-5.7, 2.05, 0.2);
  left.target = studioTarget;
  const right = new THREE.DirectionalLight(0xa7f3d0, 0.38);
  right.position.set(5.7, 2.05, 0.2);
  right.target = studioTarget;
  const back = new THREE.DirectionalLight(0x93c5fd, 0.85);
  back.position.set(0, 3.38, -5.09);
  back.target = studioTarget;
  scene.add(ambient, front, left, right, back);

  const lights: SceneLights = { ambient, front, left, right, back };

  // 3. Telephoto Zero-Z-Fighting Camera Rig
  const baseFovDeg = 18;
  const baseAnchorY = 0.14;
  const baseCameraPos = new THREE.Vector3(0, 0.02, 11.4);
  const cameraTarget = new THREE.Vector3(0, 0.02, 0);
  let viewportW = Math.max(1, container.clientWidth || window.innerWidth || 1280);
  let viewportH = Math.max(1, container.clientHeight || window.innerHeight || 800);

  const camera = new THREE.PerspectiveCamera(
    baseFovDeg / cfg.characterScale,
    viewportW / viewportH,
    5.2,
    18.5
  );

  // 4. Holographic Stage Effects (with #191 Back-Wall Spectrum Alignment) & Animation Controller
  const kemi = createKemiModel();
  kemi.root.visible = false; // Legacy procedural doll permanently disabled

  const stageEffects = createWebHoloStageEffects();
  stageEffects.setDioramaEnabled(cfg.dioramaEnabled);
  stageEffects.setCharacterVisible(cfg.characterVisible);
  stageEffects.setSpectrumEnabled(cfg.spectrumEnabled);
  stageEffects.setSceneBrightness(cfg.sceneBrightness);
  stageEffects.setCustomBackgroundActive(cfg.customBackgroundActive);
  scene.add(stageEffects.root);

  let currentPetState: PetState = 'idle';
  const animController = createAnimationController(kemi, stageEffects, lights, (autoNext) => {
    currentPetState = autoNext;
  });
  // Force web-hosted .vrma + built-in /animations/vmd/* fallback (never query 127.0.0.1:19540 from browser!)
  animController.setVmdSourceConfig(false, null);
  animController.setSceneBrightness(cfg.sceneBrightness);

  function buildLightingConfig(): StudioLightingConfig {
    const base = STUDIO_LIGHTING_PRESETS[cfg.lightingPreset] || DEFAULT_STUDIO_LIGHTING;
    return {
      ...base,
      shadingMode: cfg.shadingMode,
      frontLight: { ...base.frontLight },
      leftLight: { ...base.leftLight },
      rightLight: { ...base.rightLight },
      backLight: { ...base.backLight },
    };
  }
  animController.setStudioLighting(buildLightingConfig());
  animController.setState('idle', 0);

  const audioEngine = new WebAudioSpectrumEngine();

  function getStageFrustumAtZero() {
    const aspect = viewportW / Math.max(1, viewportH);
    const safeScale = THREE.MathUtils.clamp(cfg.characterScale || 1.12, 0.5, 3.2);
    const effectiveFov = THREE.MathUtils.clamp(baseFovDeg / safeScale, 4.5, 36.0);
    const halfHeight = baseCameraPos.z * Math.tan(THREE.MathUtils.degToRad(effectiveFov * 0.5));
    // On wide 16:9 desktop viewports, keep diorama box comfortably framed around the figurine instead of stretching 3.5m wide!
    const rawHalfW = halfHeight * aspect;
    const dioramaHalfW = Math.min(rawHalfW, halfHeight * 0.92);
    return {
      centerX: cameraTarget.x,
      centerY: cameraTarget.y,
      halfWidth: dioramaHalfW,
      viewportHalfWidth: rawHalfW,
      halfHeight,
      effectiveFov,
      aspect,
    };
  }

  function syncCameraAndResize(): void {
    viewportW = Math.max(1, Math.floor(container.clientWidth || window.innerWidth || 1280));
    viewportH = Math.max(1, Math.floor(container.clientHeight || window.innerHeight || 800));
    renderer.setPixelRatio(resolveCappedDpr());
    renderer.setSize(viewportW, viewportH, false);

    // Keep consistent vertical framing distance across both portrait & landscape viewports so tall headwear/ears and plinth always retain ~1-finger breathing margin
    baseCameraPos.z = 11.4;
    const panX = -cfg.characterOffsetX;
    const panY = baseAnchorY - cfg.characterOffsetY;
    baseCameraPos.x = panX;
    baseCameraPos.y = panY;
    cameraTarget.x = panX;
    cameraTarget.y = panY;

    const frustum = getStageFrustumAtZero();
    camera.fov = frustum.effectiveFov;
    camera.aspect = frustum.aspect;
    camera.near = Math.max(0.8, baseCameraPos.z - 4.2);
    camera.far = baseCameraPos.z + 7.5;
    camera.position.copy(baseCameraPos);
    camera.lookAt(cameraTarget);
    camera.updateProjectionMatrix();

    stageEffects.setCameraZ(baseCameraPos.z);
    stageEffects.syncStageFrame({
      centerX: frustum.centerX,
      centerY: frustum.centerY,
      halfWidth: frustum.halfWidth,
      halfHeight: frustum.halfHeight,
    });
  }

  syncCameraAndResize();
  const onWindowResize = () => syncCameraAndResize();
  window.addEventListener('resize', onWindowResize);

  // 5. PMX Model Loader (with concurrent load guard & fallback to default Firefly 3.0)
  let activeAvatar: LoadedAvatarModel | null = null;
  let loadingToken = 0;
  let activeModelSlug = cfg.modelSlug;
  let modelLoading = false;
  let lastLoadError: string | null = null;

  async function loadCharacterModel(
    url: string,
    slug?: string,
    formatHint: AvatarFormat = 'pmx'
  ): Promise<boolean> {
    const targetUrl = url || DEFAULT_WEB_PMX_URL;
    if (activeAvatar && activeAvatar.url === targetUrl) {
      if (slug) activeModelSlug = slug;
      activeAvatar.group.visible =
        cfg.characterVisible && !animController.getWalkPresenceState().isOffstageHidden;
      return true;
    }

    const token = ++loadingToken;
    modelLoading = true;
    lastLoadError = null;

    try {
      const loaded = await loadAvatarModel(targetUrl, formatHint);
      if (token !== loadingToken) {
        loaded.dispose();
        return false;
      }
      if (activeAvatar) {
        scene.remove(activeAvatar.group);
        activeAvatar.dispose();
      }
      activeAvatar = loaded;
      if (slug) activeModelSlug = slug;
      cfg.modelUrl = targetUrl;
      cfg.modelSlug = activeModelSlug;
      activeAvatar.setShadingMode?.(cfg.shadingMode);
      activeAvatar.group.visible =
        cfg.characterVisible && !animController.getWalkPresenceState().isOffstageHidden;
      scene.add(activeAvatar.group);
      modelLoading = false;
      return true;
    } catch (err) {
      console.error('[WebHoloStage] Failed to load model:', targetUrl, err);
      lastLoadError = err instanceof Error ? err.message : String(err);
      modelLoading = false;
      if (targetUrl !== DEFAULT_WEB_PMX_URL && token === loadingToken) {
        return loadCharacterModel(DEFAULT_WEB_PMX_URL, 'firefly-3-0', 'pmx');
      }
      return false;
    }
  }

  void loadCharacterModel(cfg.modelUrl, cfg.modelSlug, 'pmx');

  // 6. 3-Second Anti-Spam Debounced Fluorescent Firefly Particle Dissolve & Materialize Controller
  let overlayOpen = false;
  let walkDebounceTimer: number | null = null;
  let pendingWalkTarget: 'walk_out' | 'walk_in' | null = null;

  function syncWalkPresence(): void {
    if (walkDebounceTimer !== null) {
      window.clearTimeout(walkDebounceTimer);
      walkDebounceTimer = null;
    }
    pendingWalkTarget = null;

    if (!cfg.characterVisible) {
      animController.resetWalkPresenceImmediate();
      return;
    }
    if (!cfg.walkAwayEnabled) {
      const curPhase = animController.getWalkPresenceState().phase;
      if (curPhase === 'hidden' || curPhase === 'dissolving_out') {
        animController.walkBackToStage();
      }
      return;
    }

    const delayMs = Math.round(THREE.MathUtils.clamp(cfg.walkDelaySec, 0.25, 5.0) * 1000);
    const curPhase = animController.getWalkPresenceState().phase;

    if (overlayOpen) {
      if (curPhase === 'center' || curPhase === 'materializing_in') {
        pendingWalkTarget = 'walk_out';
        walkDebounceTimer = window.setTimeout(() => {
          walkDebounceTimer = null;
          pendingWalkTarget = null;
          if (overlayOpen && cfg.walkAwayEnabled && cfg.characterVisible) {
            animController.walkOffStage();
          }
        }, delayMs);
      }
    } else {
      if (curPhase === 'hidden' || curPhase === 'dissolving_out') {
        pendingWalkTarget = 'walk_in';
        walkDebounceTimer = window.setTimeout(() => {
          walkDebounceTimer = null;
          pendingWalkTarget = null;
          if (!overlayOpen && cfg.characterVisible) {
            animController.walkBackToStage();
          }
        }, delayMs);
      }
    }
  }

  // 7. Live 60-FPS Render Loop & Bone Anchor Tracking
  const headPos = new THREE.Vector3(0, 0.72, 0);
  const neckPos = new THREE.Vector3(0, 0.56, 0);
  const chestPos = new THREE.Vector3(0, 0.32, 0);
  const leftHandPos = new THREE.Vector3(-0.18, 0.14, 0.22);
  const rightHandPos = new THREE.Vector3(0.18, 0.14, 0.22);
  const handsMidPos = new THREE.Vector3(0, 0.14, 0.22);

  function extractAvatarAnchors(): AvatarAnchorSnapshot {
    if (activeAvatar?.boneMap) {
      const bm = activeAvatar.boneMap;
      const bHead = bm.get('頭');
      const bNeck = bm.get('首');
      const bChest = bm.get('上半身2') || bm.get('上半身');
      const bLHand = bm.get('左手首');
      const bRHand = bm.get('右手首');

      if (bHead) bHead.getWorldPosition(headPos);
      if (bNeck) bNeck.getWorldPosition(neckPos);
      if (bChest) bChest.getWorldPosition(chestPos);
      if (bLHand && bRHand) {
        bLHand.getWorldPosition(leftHandPos);
        bRHand.getWorldPosition(rightHandPos);
        handsMidPos.addVectors(leftHandPos, rightHandPos).multiplyScalar(0.5);
      }
    } else if (activeAvatar?.vrm?.humanoid) {
      const h = activeAvatar.vrm.humanoid;
      const bHead = h.getNormalizedBoneNode('head');
      const bNeck = h.getNormalizedBoneNode('neck');
      const bChest = h.getNormalizedBoneNode('upperChest') || h.getNormalizedBoneNode('chest');
      const bLHand = h.getNormalizedBoneNode('leftHand');
      const bRHand = h.getNormalizedBoneNode('rightHand');

      if (bHead) bHead.getWorldPosition(headPos);
      if (bNeck) bNeck.getWorldPosition(neckPos);
      if (bChest) bChest.getWorldPosition(chestPos);
      if (bLHand && bRHand) {
        bLHand.getWorldPosition(leftHandPos);
        bRHand.getWorldPosition(rightHandPos);
        handsMidPos.addVectors(leftHandPos, rightHandPos).multiplyScalar(0.5);
      }
    }
    return {
      headPos,
      neckPos,
      chestPos,
      handsMidPos,
      headScale: 0.58,
      characterScale: cfg.characterScale,
    };
  }

  let rafId = 0;
  let disposed = false;
  const clock = new THREE.Clock();
  let elapsed = 0;
  let frameCount = 0;
  let lastFpsSampleAt = performance.now();
  let measuredFps = 60;

  function animate(): void {
    if (disposed) return;
    rafId = window.requestAnimationFrame(animate);

    const rawDt = clock.getDelta();
    const dt = Math.min(0.05, Math.max(0.0001, rawDt));
    elapsed += dt;

    frameCount += 1;
    const now = performance.now();
    if (now - lastFpsSampleAt >= 1000) {
      measuredFps = Math.round((frameCount * 1000) / (now - lastFpsSampleAt));
      frameCount = 0;
      lastFpsSampleAt = now;
    }

    const { bins, audioLevel } = audioEngine.sampleSpectrumBins(dt);
    stageEffects.updateSpectrum(dt, elapsed, bins);

    const anchors = extractAvatarAnchors();
    animController.update(
      dt,
      elapsed,
      audioLevel,
      activeAvatar?.group ?? null,
      activeAvatar?.vrm ?? null,
      activeAvatar?.mmdMesh ?? null,
      activeAvatar?.boneMap ?? null,
      anchors
    );

    if (activeAvatar) {
      const walkState = animController.getWalkPresenceState();
      const shouldShow = cfg.characterVisible && !walkState.isOffstageHidden;
      activeAvatar.group.visible = shouldShow;
      stageEffects.setCharacterPropsSuppressed(walkState.phase !== 'center');
    }

    renderer.render(scene, camera);
  }

  rafId = window.requestAnimationFrame(animate);

  const controller: WebHoloStageController = {
    loadCharacterModel,
    setPetState: (state: PetState, subagentCount?: number) => {
      currentPetState = state;
      animController.setState(state, subagentCount);
    },
    getPetState: () => currentPetState,
    triggerRandomShowcase: () => animController.triggerRandomShowcase(),
    setPointerGaze: (clientX, clientY, vw, vh, source = 'mouse') => {
      const headXRatio = THREE.MathUtils.clamp(0.5 + (cfg.characterOffsetX || 0) * 0.24, 0.15, 0.85);
      const headYRatio = THREE.MathUtils.clamp(0.36 - (cfg.characterOffsetY || 0) * 0.22, 0.15, 0.78);
      animController.setPointerGaze(clientX, clientY, vw, vh, source, headXRatio, headYRatio);
    },
    clearPointerGaze: () => {
      animController.clearPointerGaze();
    },
    getGazeDiagnostics: () => animController.getGazeDiagnostics(),
    getMmdBoneDiagnostics: () => {
      if (!activeAvatar?.mmdMesh || !activeAvatar.boneMap) return null;
      activeAvatar.group.updateMatrixWorld(true);
      const watch = ['首', '頭', '両目', '左目', '右目', '上半身', '上半身2'];
      const out: Record<
        string,
        { pos: [number, number, number]; rotDeg: [number, number, number]; worldPos: [number, number, number] }
      > = {};
      const wp = new THREE.Vector3();
      const rad2deg = 180 / Math.PI;
      for (const name of watch) {
        const b = activeAvatar.boneMap.get(name);
        if (!b) continue;
        b.getWorldPosition(wp);
        out[name] = {
          pos: [Number(b.position.x.toFixed(3)), Number(b.position.y.toFixed(3)), Number(b.position.z.toFixed(3))],
          rotDeg: [
            Number((b.rotation.x * rad2deg).toFixed(1)),
            Number((b.rotation.y * rad2deg).toFixed(1)),
            Number((b.rotation.z * rad2deg).toFixed(1)),
          ],
          worldPos: [Number(wp.x.toFixed(3)), Number(wp.y.toFixed(3)), Number(wp.z.toFixed(3))],
        };
      }
      return out;
    },
    setOverlayOpen: (open: boolean) => {
      const next = Boolean(open);
      if (overlayOpen !== next) {
        overlayOpen = next;
        syncWalkPresence();
      }
    },
    applyConfig: (patch: Partial<WebHoloStageConfig>) => {
      Object.assign(cfg, patch);
      cfg.walkDelaySec = THREE.MathUtils.clamp(Number(cfg.walkDelaySec) || 0.75, 0.25, 5.0);
      stageEffects.setCharacterVisible(cfg.characterVisible);
      stageEffects.setSpectrumEnabled(cfg.spectrumEnabled);
      stageEffects.setDioramaEnabled(cfg.dioramaEnabled);
      stageEffects.setSceneBrightness(cfg.sceneBrightness);
      stageEffects.setCustomBackgroundActive(cfg.customBackgroundActive);

      renderer.toneMappingExposure = THREE.MathUtils.clamp(
        0.84 + cfg.sceneBrightness * 0.14,
        0.78,
        1.04
      );
      renderer.setClearColor(0x000000, cfg.customBackgroundActive ? 0 : 1);
      scene.background = cfg.customBackgroundActive ? null : new THREE.Color(0x03060c);

      animController.setSceneBrightness(cfg.sceneBrightness);
      animController.setStudioLighting(buildLightingConfig());
      activeAvatar?.setShadingMode?.(cfg.shadingMode);

      syncCameraAndResize();
      syncWalkPresence();
    },
    getAudioEngine: () => audioEngine,
    ingestDesktopAudioRelay: (bands32, active) => {
      audioEngine.ingestDesktopRelayBands(bands32, active);
    },
    getDiagnostics: () => {
      const drawSize = new THREE.Vector2();
      renderer.getDrawingBufferSize(drawSize);
      const walk = animController.getWalkPresenceState();
      const rawMotion = animController.getMotionInfo();
      const activeMotionUrl = rawMotion.activeVrmaUrl || rawMotion.activeVmdUrl || null;
      const isPlayingVrmaClip =
        rawMotion.isPlayingVrma ||
        Boolean(rawMotion.isPlayingVmd && activeMotionUrl && /\.vrma(\?|#|$)/i.test(activeMotionUrl));
      const motion = {
        ...rawMotion,
        activeMotionUrl,
        activeVrmaUrl: activeMotionUrl,
        isPlayingVrma: isPlayingVrmaClip,
      };
      return {
        fps: measuredFps,
        width: viewportW,
        height: viewportH,
        drawingBufferWidth: drawSize.x,
        drawingBufferHeight: drawSize.y,
        pixelRatio: renderer.getPixelRatio(),
        activeModelSlug,
        activeModelUrl: activeAvatar?.url ?? null,
        avatarFormat: activeAvatar?.format ?? null,
        pmxLoaded: Boolean(activeAvatar?.mmdMesh),
        vrmLoaded: Boolean(activeAvatar?.vrm),
        modelLoading,
        lastLoadError,
        faceSmoothingInfo: activeAvatar?.faceSmoothingInfo ?? null,
        petState: currentPetState,
        characterVisible: cfg.characterVisible,
        avatarMeshVisible: Boolean(activeAvatar?.group.visible),
        dioramaEnabled: cfg.dioramaEnabled,
        lightingPreset: cfg.lightingPreset,
        shadingMode: cfg.shadingMode,
        characterScale: cfg.characterScale,
        nearPlane: camera.near,
        farPlane: camera.far,
        motion,
        walkAway: {
          overlayOpen,
          pendingWalkTarget,
          walkAwayEnabled: cfg.walkAwayEnabled,
          walkDelaySec: cfg.walkDelaySec,
          ...walk,
        },
        gaze: animController.getGazeDiagnostics(),
        spectrum: stageEffects.getSpectrumDiagnostics(),
        audio: audioEngine.getDiagnostics(),
        badge: stageEffects.getBadgeDiagnostics(),
      };
    },
    dispose: () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onWindowResize);
      if (walkDebounceTimer !== null) window.clearTimeout(walkDebounceTimer);
      audioEngine.dispose();
      animController.dispose();
      stageEffects.dispose();
      activeAvatar?.dispose();
      renderer.dispose();
    },
  };

  window.__webHoloStage = controller;
  return controller;
}

if (typeof window !== 'undefined') {
  window.mountWebHoloStage = mountWebHoloStage;
}
