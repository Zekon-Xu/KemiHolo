import * as THREE from 'three';
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm';
import {
  DEFAULT_STUDIO_LIGHTING,
  type PetState,
  type StudioLightChannel,
  type StudioLightingConfig,
} from '../shared/protocol';
import type { KemiRig } from './kemiModel';
import type { AvatarAnchorSnapshot, HoloStageEffects } from './icons3d';
import { VrmaMotionManager, VRM_OPEN_MOUTH_EXPRESSIONS } from './vrmaManager';
import { MmdMotionManager } from './mmdManager';
import { GazeController, type GazeDiagnostics } from './gazeController';
import {
  applyObjectDissolveMaterialState,
  easeInOutCubic,
  inspectObjectMaterialState,
  type DissolveParticlesDiagnostics,
  type DissolvePresencePhase,
  type MaterialRestorationSummary,
} from './dissolveVfx';

export interface SceneLights {
  ambient: THREE.AmbientLight;
  front: THREE.DirectionalLight;
  left: THREE.DirectionalLight;
  right: THREE.DirectionalLight;
  back: THREE.DirectionalLight;
}

export type WalkPresencePhase = DissolvePresencePhase;

export interface AnimationController {
  setState: (state: PetState, subagentCount?: number) => void;
  getState: () => PetState;
  setCelebrateAutoReturnEnabled: (enabled: boolean) => void;
  setDayNight: (auto: boolean, override: 'auto' | 'day' | 'night') => void;
  setSceneBrightness: (brightness: number) => void;
  setStudioLighting: (config: StudioLightingConfig) => void;
  setCustomVrmaUrl: (url: string | null) => void;
  setVmdSourceConfig: (hasLocalVmd: boolean, vmdBaseUrl: string | null) => void;
  triggerIdleInteraction: () => void;
  triggerRandomShowcase: () => { label: string; url: string } | null;
  setPointerGaze: (
    clientX: number,
    clientY: number,
    viewportWidth: number,
    viewportHeight: number,
    source?: 'mouse' | 'touch',
    headScreenXRatio?: number,
    headScreenYRatio?: number
  ) => void;
  clearPointerGaze: () => void;
  getGazeDiagnostics: () => GazeDiagnostics;
  walkOffStage: (offstageTargetX?: number) => void;
  walkBackToStage: (offstageStartX?: number) => void;
  resetWalkPresenceImmediate: () => void;
  getWalkPresenceState: () => {
    phase: WalkPresencePhase;
    alpha: number;
    progress: number;
    glowPulse: number;
    offsetX: number;
    rotY: number;
    gaitWeight: number;
    isOffstageHidden: boolean;
    particles: DissolveParticlesDiagnostics;
    materialState: MaterialRestorationSummary;
  };
  getMotionInfo: () => {
    activeVrmaUrl: string | null;
    isPlayingVrma: boolean;
    customVrmaActive: boolean;
    activeVmdUrl: string | null;
    isPlayingVmd: boolean;
    maxOpenMouthWeight: number;
    skirtChainsCount: number;
    maxSkirtFlareDeg: number;
  };
  update: (
    dt: number,
    elapsed: number,
    audioLevel: number,
    activeGroup: THREE.Group | null,
    activeVrm: VRM | null,
    activeMmdMesh?: THREE.SkinnedMesh | null,
    mmdBoneMap?: Map<string, THREE.Bone> | null,
    anchors?: AvatarAnchorSnapshot
  ) => void;
  dispose: () => void;
}

const _tmpEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const _tmpQuat = new THREE.Quaternion();

function slerpBone(
  vrm: VRM,
  boneName: VRMHumanBoneName,
  x: number,
  y: number,
  z: number,
  alpha: number,
  order: THREE.EulerOrder = 'XYZ'
): void {
  const node = vrm.humanoid?.getNormalizedBoneNode(boneName);
  if (!node) return;
  _tmpEuler.set(x, y, z, order);
  _tmpQuat.setFromEuler(_tmpEuler);
  node.quaternion.slerp(_tmpQuat, alpha);
}

function applyTypingFingers(
  vrm: VRM,
  side: 'left' | 'right',
  curlScale: number,
  alpha: number,
  fingerWave: number
): void {
  const vrmSign = vrm.meta?.metaVersion === '0' ? 1 : -1;
  const sign = (side === 'left' ? 1 : -1) * vrmSign;
  const fingers: Array<{
    prox: VRMHumanBoneName;
    inter: VRMHumanBoneName;
    base: number;
    phase: number;
  }> =
    side === 'left'
      ? [
          { prox: 'leftIndexProximal', inter: 'leftIndexIntermediate', base: 0.18, phase: 0.0 },
          { prox: 'leftMiddleProximal', inter: 'leftMiddleIntermediate', base: 0.28, phase: 1.2 },
          { prox: 'leftRingProximal', inter: 'leftRingIntermediate', base: 0.38, phase: 2.4 },
          { prox: 'leftLittleProximal', inter: 'leftLittleIntermediate', base: 0.46, phase: 3.6 },
        ]
      : [
          { prox: 'rightIndexProximal', inter: 'rightIndexIntermediate', base: 0.18, phase: 0.6 },
          { prox: 'rightMiddleProximal', inter: 'rightMiddleIntermediate', base: 0.28, phase: 1.8 },
          { prox: 'rightRingProximal', inter: 'rightRingIntermediate', base: 0.38, phase: 3.0 },
          { prox: 'rightLittleProximal', inter: 'rightLittleIntermediate', base: 0.46, phase: 4.2 },
        ];

  for (const f of fingers) {
    const waveOffset = Math.sin(fingerWave + f.phase) * 0.16;
    const proxZ = sign * Math.max(0.04, f.base * curlScale + waveOffset);
    const interZ = sign * Math.max(0.04, f.base * 1.15 * curlScale + waveOffset * 0.8);
    slerpBone(vrm, f.prox, 0, 0, proxZ, alpha);
    slerpBone(vrm, f.inter, 0, 0, interZ, alpha);
  }
}

/**
 * Full 7-state animation controller powered by:
 * 1. Real motion-capture .vrma clips (VrmaMotionManager with 0.42s crossFadeTo blending)
 * 2. Layered upper-body holographic keyboard typing in 'working' state (when no custom .vrma overrides it)
 * 3. Smooth damped VRM facial expressions & natural single/double blinking + SpringBone hair/skirt physics
 * 4. Procedural Kemi fallback rig if no VRM is loaded
 */
export function createAnimationController(
  kemi: KemiRig,
  effects: HoloStageEffects,
  lights: SceneLights,
  onAutoStateChange?: (nextState: PetState) => void
): AnimationController {
  const vrmaManager = new VrmaMotionManager();
  const mmdManager = new MmdMotionManager();
  const gazeController = new GazeController();

  let currentState: PetState = 'idle';
  let stateEnteredAt = 0;
  let elapsedRef = 0;
  let celebrateAutoReturnEnabled = true;

  let dayNightAuto = true;
  let dayNightOverride: 'auto' | 'day' | 'night' = 'auto';
  let sceneBrightness = 0.76;
  let studioLighting: StudioLightingConfig = {
    ...DEFAULT_STUDIO_LIGHTING,
    frontLight: { ...DEFAULT_STUDIO_LIGHTING.frontLight },
    leftLight: { ...DEFAULT_STUDIO_LIGHTING.leftLight },
    rightLight: { ...DEFAULT_STUDIO_LIGHTING.rightLight },
    backLight: { ...DEFAULT_STUDIO_LIGHTING.backLight },
  };
  let lastVrmOpenMouthWeight = 0;

  // Natural single & occasional double-blink state (for clips without embedded blink tracks)
  let nextBlinkAt = 2.0;
  let blinkProgress = 0;
  let blinking = false;
  let pendingDoubleBlink = false;

  // Smooth expression weight cache & typing-arm blend weight
  const exprWeights = new Map<string, number>();
  let typingOverlayWeight = 0;

  // Ear twitch state (procedural fallback)
  let nextTwitchAt = 3.5;
  let twitchTimer = 0;
  let twitchSide: -1 | 1 = 1;

  // Smoothly interpolated stage root offsets (e.g. +Z pop-out lunge on waiting_input)
  const targetPos = new THREE.Vector3(0, 0, 0);
  const currentPos = new THREE.Vector3(0, 0, 0);
  let targetRotY = 0;
  let currentRotY = 0;
  let targetScale = 1.0;
  let currentScale = 1.0;

  // Debounced HUD Fluorescent Firefly Particle Dissolve & Materialize state
  // (Zero walking, zero turning, zero X-translation: character remains calmly centered at offsetX = 0, rotY = 0!)
  const DISSOLVE_DURATION_SEC = 1.05;
  let walkPhase: WalkPresencePhase = 'center';
  let dissolveT = 0.0; // 0.0 = fully materialized at center, 1.0 = fully dissolved hidden
  let dissolveAlpha = 1.0;
  let dissolveGlowPulse = 0.0;
  let lastActiveGroupRef: THREE.Object3D | null = null;
  const walkOffsetX = 0;
  const walkRotY = 0;
  const walkGaitWeight = 0;
  const walkGaitPhase = 0;

  function applyStateImmediate(state: PetState, subagentCount?: number): void {
    currentState = state;
    stateEnteredAt = elapsedRef;
    vrmaManager.setState(state);
    mmdManager.setState(state);

    if (typeof subagentCount === 'number' && subagentCount > 0) {
      effects.setSubagentCount(subagentCount);
    }

    switch (state) {
      case 'idle':
        kemi.setExpression('normal');
        kemi.setRimIntensity(0.75);
        break;
      case 'thinking':
        kemi.setExpression('thinking');
        kemi.setRimIntensity(0.95);
        break;
      case 'working':
        kemi.setExpression('normal');
        kemi.setRimIntensity(0.9);
        break;
      case 'subagents':
        kemi.setExpression('happy');
        kemi.setRimIntensity(1.0);
        if (!subagentCount || subagentCount <= 0) {
          effects.setSubagentCount(3);
        }
        break;
      case 'waiting_input':
        kemi.setExpression('wide');
        kemi.setRimIntensity(1.15);
        break;
      case 'error':
        kemi.setExpression('dizzy');
        kemi.setRimIntensity(0.85);
        break;
      case 'celebrate':
        kemi.setExpression('happy');
        kemi.setRimIntensity(1.2);
        effects.triggerConfetti();
        break;
    }
  }

  function dampVrmExpr(vrm: VRM, name: string, target: number, alpha: number): void {
    const mgr = vrm.expressionManager;
    if (!mgr) return;
    const prev = exprWeights.get(name) ?? 0;
    const next = THREE.MathUtils.lerp(prev, THREE.MathUtils.clamp(target, 0, 1), alpha);
    exprWeights.set(name, next);
    try {
      mgr.setValue(name, next);
    } catch {
      // Ignore missing preset on custom VRM
    }
  }

  function applySphericalLightChannel(
    light: THREE.DirectionalLight,
    ch: StudioLightChannel,
    exposureScale: number,
    tintHex?: number
  ): void {
    const R = 6.0;
    const az = THREE.MathUtils.degToRad(ch.azimuthDeg || 0);
    const el = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(ch.elevationDeg || 0, -60, 85));
    const cosEl = Math.cos(el);
    light.position.set(
      R * cosEl * Math.sin(az),
      0.2 + R * Math.sin(el),
      R * cosEl * Math.cos(az)
    );
    light.intensity = ch.enabled ? Math.max(0, ch.intensity) * exposureScale : 0;
    try {
      light.color.set(ch.color || '#ffffff');
    } catch {
      light.color.setHex(0xffffff);
    }
    if (tintHex !== undefined) {
      light.color.lerp(new THREE.Color(tintHex), 0.55);
    }
  }

  function updateDayNightLighting(avatarType: 'vrm' | 'pmx' | 'other'): void {
    let isNight = false;
    if (dayNightOverride === 'night') {
      isNight = true;
    } else if (dayNightOverride === 'day') {
      isNight = false;
    } else if (dayNightAuto) {
      const hour = new Date().getHours();
      isNight = hour < 6 || hour >= 19;
    }

    // Normalize global exposure slider so default 0.76 corresponds to 1.0x studio rig calibration
    const exposure = THREE.MathUtils.clamp(sceneBrightness / 0.76, 0.45, 1.85);
    const nightMul = isNight && studioLighting.presetId !== 'custom' ? 0.94 : 1.0;
    const rigScale = exposure * nightMul * (avatarType === 'other' ? 0.95 : 1.0);

    lights.ambient.intensity = Math.max(0, studioLighting.ambientIntensity) * rigScale;
    try {
      lights.ambient.color.set(studioLighting.ambientColor || '#fff6f0');
    } catch {
      lights.ambient.color.setHex(0xfff6f0);
    }

    const rimTint =
      currentState === 'error'
        ? 0xff5a3c
        : currentState === 'waiting_input'
          ? 0xffd24c
          : undefined;

    applySphericalLightChannel(lights.front, studioLighting.frontLight, rigScale);
    applySphericalLightChannel(lights.left, studioLighting.leftLight, rigScale, rimTint);
    applySphericalLightChannel(lights.right, studioLighting.rightLight, rigScale, rimTint);
    applySphericalLightChannel(lights.back, studioLighting.backLight, rigScale, rimTint);
  }

  function updateVrmMotionAndExpressions(
    vrm: VRM,
    dt: number,
    elapsed: number,
    blinkAmt: number
  ): void {
    vrmaManager.setVrm(vrm);

    // 1. Advance motion-capture .vrma AnimationMixer (retargeted 51 humanoid bones + embedded expressions)
    vrmaManager.update(dt);

    // 2. Smoothly blend dual-hand holographic keyboard typing overlay onto arms/hands during 'working'
    //    (leaves mocap legs/hips/spine/breathing intact for natural full-body weight shift!)
    const wantTypingOverlay = currentState === 'working' && !vrmaManager.isCustomClipActive();
    const targetOverlay = wantTypingOverlay ? 1.0 : 0.0;
    typingOverlayWeight = THREE.MathUtils.lerp(
      typingOverlayWeight,
      targetOverlay,
      1 - Math.exp(-dt * 8.0)
    );

    if (typingOverlayWeight > 0.01) {
      const w = typingOverlayWeight;
      const tapL = Math.sin(elapsed * 16.0);
      const tapR = Math.sin(elapsed * 16.0 + Math.PI);
      const glanceUp = Math.sin(elapsed * 0.55) > 0.86;
      // Empirically verified in stage space on firefly.vrm (VRM 0.0, vrmSign = +1) & VRM 1.0 (vrmSign = -1):
      // Elbows tucked down at y = 0.29 and hands hovering at (±0.11, +0.17, +0.27) right over holoKeyboard (y = 0.13, z = 0.29)!
      const vrmSign = vrm.meta?.metaVersion === '0' ? 1 : -1;

      slerpBone(vrm, 'spine', -0.06 * vrmSign, 0, 0, w * 0.55);
      slerpBone(
        vrm,
        'head',
        (glanceUp ? 0.04 : -0.13) * vrmSign,
        Math.sin(elapsed * 3.0) * 0.05,
        0,
        w * 0.7
      );

      // Left arm tucked down at waist, forearm reaching straight over left half of keyboard
      slerpBone(vrm, 'leftUpperArm', 0.20 * vrmSign, 0.10, 1.35 * vrmSign, w);
      slerpBone(vrm, 'leftLowerArm', -0.20 * vrmSign, -0.95 - tapL * 0.05, 0.35 * vrmSign, w);
      slerpBone(vrm, 'leftHand', (-0.12 + tapL * 0.13) * vrmSign, 0.08, 0.04 * vrmSign, w);
      applyTypingFingers(vrm, 'left', 0.78, w, elapsed * 18.0);

      // Right arm tucked down at waist, forearm reaching straight over right half of keyboard
      slerpBone(vrm, 'rightUpperArm', 0.20 * vrmSign, -0.10, -1.35 * vrmSign, w);
      slerpBone(vrm, 'rightLowerArm', -0.20 * vrmSign, 0.95 + tapR * 0.05, -0.35 * vrmSign, w);
      slerpBone(vrm, 'rightHand', (-0.12 + tapR * 0.13) * vrmSign, -0.08, -0.04 * vrmSign, w);
      applyTypingFingers(vrm, 'right', 0.78, w, elapsed * 18.0 + 1.5);
    }

    // 3. Layer walking stride on VRM humanoid if currently walking off/back
    if (walkGaitWeight > 0.01) {
      const vrmSign = vrm.meta?.metaVersion === '0' ? 1 : -1;
      const s = Math.sin(walkGaitPhase);
      const lKnee = Math.max(0.05, -Math.cos(walkGaitPhase) * 0.56 + 0.16);
      const rKnee = Math.max(0.05, Math.cos(walkGaitPhase) * 0.56 + 0.16);
      slerpBone(vrm, 'leftUpperLeg', s * 0.42 * vrmSign, 0, 0, walkGaitWeight);
      slerpBone(vrm, 'rightUpperLeg', -s * 0.42 * vrmSign, 0, 0, walkGaitWeight);
      slerpBone(vrm, 'leftLowerLeg', -lKnee * vrmSign, 0, 0, walkGaitWeight);
      slerpBone(vrm, 'rightLowerLeg', -rKnee * vrmSign, 0, 0, walkGaitWeight);
      slerpBone(vrm, 'leftUpperArm', -s * 0.22 * vrmSign, 0, 1.18 * vrmSign, walkGaitWeight * 0.85);
      slerpBone(vrm, 'rightUpperArm', s * 0.22 * vrmSign, 0, -1.18 * vrmSign, walkGaitWeight * 0.85);
    }

    // 4. Layer natural blinking & state facial expressions for .vrma clips without embedded expression tracks
    if (!vrmaManager.activeClipHasExpressions()) {
      const exprAlpha = 1 - Math.exp(-dt * 10.0);
      let happy = 0.12;
      let sad = 0;
      let angry = 0;
      let relaxed = 0.22;

      switch (currentState) {
        case 'thinking':
          happy = 0.05;
          relaxed = 0.3;
          break;
        case 'working':
          happy = 0.08;
          relaxed = 0.18;
          break;
        case 'subagents':
          happy = 0.62;
          relaxed = 0.2;
          break;
        case 'waiting_input':
          happy = 0.65;
          relaxed = 0.1;
          break;
        case 'error':
          happy = 0;
          sad = 0.85;
          angry = 0.18;
          relaxed = 0;
          break;
        case 'celebrate':
          happy = 0.92;
          relaxed = 0;
          break;
      }

      dampVrmExpr(vrm, 'happy', happy, exprAlpha);
      dampVrmExpr(vrm, 'sad', sad, exprAlpha);
      dampVrmExpr(vrm, 'angry', angry, exprAlpha);
      dampVrmExpr(vrm, 'relaxed', relaxed, exprAlpha);
      dampVrmExpr(vrm, 'blink', happy > 0.55 ? 0 : blinkAmt, 0.45);
    }

    // MANDATORY EVERY-FRAME POST-ANIMATION CLAMP:
    // Force all VRM open-mouth expressions (aa, ih, ou, ee, oh, etc.) to 0 right before vrm.update(dt)!
    const mgr = vrm.expressionManager;
    lastVrmOpenMouthWeight = 0;
    if (mgr) {
      for (const mouthExpr of VRM_OPEN_MOUTH_EXPRESSIONS) {
        exprWeights.set(mouthExpr, 0);
        try {
          mgr.setValue(mouthExpr, 0);
          const v = mgr.getValue(mouthExpr) ?? 0;
          if (v > lastVrmOpenMouthWeight) lastVrmOpenMouthWeight = v;
        } catch {
          // Ignore absent custom expression names
        }
      }
    }

    // 4. Layer additive Eye + Neck + Head Gaze Tracking before vrm.update(dt)
    gazeController.applyToVrm(vrm);

    // 5. Advance VRM humanoid constraint transfer, expressions, lookAt, and SpringBone hair/skirt physics!
    vrm.update(dt);
  }

  function update(
    dt: number,
    elapsed: number,
    audioLevel: number,
    activeGroup: THREE.Group | null,
    activeVrm: VRM | null,
    activeMmdMesh: THREE.SkinnedMesh | null = null,
    mmdBoneMap: Map<string, THREE.Bone> | null = null,
    anchors?: AvatarAnchorSnapshot
  ): void {
    elapsedRef = elapsed;
    const stateTime = Math.max(0, elapsed - stateEnteredAt);

    // Auto-return from celebrate to calm idle after ~5.0s ONLY in 'auto' mode (manual preview holds celebrate!)
    const celebrateDuration = 5.0;
    if (celebrateAutoReturnEnabled && currentState === 'celebrate' && stateTime >= celebrateDuration) {
      applyStateImmediate('idle');
      onAutoStateChange?.('idle');
    }

    const avatarType = activeVrm ? 'vrm' : activeMmdMesh ? 'pmx' : 'other';
    updateDayNightLighting(avatarType);
    gazeController.step(dt, currentState);

    // Natural single & occasional double-blink timer
    let blinkAmt = 0;
    const canBlink =
      currentState === 'idle' ||
      currentState === 'thinking' ||
      currentState === 'working' ||
      currentState === 'subagents' ||
      currentState === 'waiting_input';
    if (canBlink) {
      if (!blinking && elapsed >= nextBlinkAt) {
        blinking = true;
        blinkProgress = 0;
        pendingDoubleBlink = Math.random() < 0.25;
      }
      if (blinking) {
        blinkProgress += dt * 8.0;
        blinkAmt = blinkProgress < 1 ? blinkProgress : Math.max(0, 2 - blinkProgress);
        if (blinkProgress >= 2) {
          blinking = false;
          blinkAmt = 0;
          if (pendingDoubleBlink) {
            pendingDoubleBlink = false;
            nextBlinkAt = elapsed + 0.14;
          } else {
            nextBlinkAt = elapsed + 2.4 + Math.random() * 3.2;
          }
        }
      }
    }

    // Ear twitch timer (procedural Kemi fallback)
    if (elapsed >= nextTwitchAt) {
      twitchTimer = 0.24;
      twitchSide = Math.random() > 0.5 ? 1 : -1;
      nextTwitchAt = elapsed + 2.8 + Math.random() * 3.5;
    }
    if (twitchTimer > 0) {
      twitchTimer = Math.max(0, twitchTimer - dt);
    }
    const twitchOffset = twitchTimer > 0 ? Math.sin(twitchTimer * Math.PI * 8) * 0.28 : 0;

    // Stage root positioning (grounded for VRM so mocap foot placement looks crisp on the magic circle,
    // with +Z pop-out lunge in waiting_input!)
    const isVrm = activeVrm !== null || activeMmdMesh !== null;
    targetPos.set(0, isVrm ? 0 : Math.sin(elapsed * 2.0) * 0.045, 0);
    targetRotY = isVrm ? 0 : Math.sin(elapsed * 0.8) * 0.06;
    targetScale = 1.0 + audioLevel * 0.02;

    let headTiltZ = Math.sin(elapsed * 1.4) * 0.05;
    let headTiltX = 0;
    let headTurnY = Math.sin(elapsed * 0.85) * 0.08;
    let bodyTiltX = 0;
    let bodyY = -0.1;

    let leftArmX = 0.08;
    let leftArmZ = 0.16 + Math.sin(elapsed * 2.1) * 0.05;
    let rightArmX = 0.08;
    let rightArmZ = -0.16 - Math.sin(elapsed * 2.1) * 0.05;

    let earDroop = 0;
    let tailSpeed = 2.6;
    let tailAmp = 0.22;

    switch (currentState) {
      case 'idle':
        break;

      case 'thinking':
        if (!isVrm) targetPos.y = 0.05 + Math.sin(elapsed * 2.2) * 0.05;
        headTiltZ = 0.22 + Math.sin(elapsed * 1.8) * 0.04;
        headTiltX = -0.08;
        rightArmX = -1.15;
        rightArmZ = 0.22;
        leftArmX = 0.15;
        leftArmZ = 0.28;
        tailSpeed = 1.6;
        tailAmp = 0.14;
        break;

      case 'working':
        if (!isVrm) targetPos.y = 0.02 + Math.sin(elapsed * 3.2) * 0.025;
        bodyTiltX = 0.12;
        headTiltX = 0.14;
        headTurnY = Math.sin(elapsed * 5.0) * 0.07;
        leftArmX = -1.18 + Math.sin(elapsed * 19.0) * 0.24;
        leftArmZ = -0.22;
        rightArmX = -1.18 + Math.sin(elapsed * 19.0 + Math.PI) * 0.24;
        rightArmZ = 0.22;
        tailSpeed = 4.5;
        tailAmp = 0.26;
        break;

      case 'subagents':
        if (!isVrm) {
          targetPos.y = 0.05 + Math.sin(elapsed * 2.5) * 0.05;
          targetRotY = Math.sin(elapsed * 1.3) * 0.1;
        }
        leftArmX = -0.65 + Math.sin(elapsed * 3.2) * 0.2;
        leftArmZ = 0.65;
        rightArmX = -0.65 + Math.cos(elapsed * 3.2) * 0.2;
        rightArmZ = -0.65;
        tailSpeed = 4.2;
        tailAmp = 0.3;
        break;

      case 'waiting_input':
        // Step forward along +Z (comfortable pop-out within CubeVi [0.96*focal, 1.04*focal] comfort window)
        targetPos.set(0, isVrm ? -0.02 : -0.04 + Math.sin(elapsed * 3.6) * 0.02, 0.25);
        targetScale = 1.02;
        bodyTiltX = 0.16;
        headTiltX = -0.08;
        headTiltZ = Math.sin(elapsed * 3.5) * 0.08;
        rightArmX = -2.2;
        rightArmZ = -0.35 + Math.sin(elapsed * 9.0) * 0.38;
        leftArmX = -0.5;
        leftArmZ = 0.35;
        earDroop = -0.12;
        tailSpeed = 6.0;
        tailAmp = 0.32;
        break;

      case 'error': {
        if (!isVrm) {
          const shiverX = Math.sin(elapsed * 38.0) * 0.014;
          const shiverZ = Math.cos(elapsed * 32.0) * 0.008;
          targetPos.set(shiverX, -0.18, shiverZ);
        }
        bodyY = -0.22;
        bodyTiltX = 0.32;
        headTiltX = 0.28;
        headTiltZ = Math.sin(elapsed * 18.0) * 0.06;
        leftArmX = -2.1;
        leftArmZ = -0.38;
        rightArmX = -2.1;
        rightArmZ = 0.38;
        earDroop = 0.48;
        tailSpeed = 1.2;
        tailAmp = 0.08;
        break;
      }

      case 'celebrate': {
        if (isVrm) {
          targetPos.set(0, 0, 0.10);
        } else {
          const jumpArc = Math.abs(Math.sin(stateTime * 5.2)) * 0.3;
          targetPos.set(0, 0.03 + jumpArc, 0.10);
          targetRotY = stateTime * Math.PI * 2.1;
        }
        leftArmX = -2.55;
        leftArmZ = 0.45 + Math.sin(elapsed * 10.0) * 0.2;
        rightArmX = -2.55;
        rightArmZ = -0.45 - Math.sin(elapsed * 10.0) * 0.2;
        earDroop = -0.14;
        tailSpeed = 7.5;
        tailAmp = 0.36;
        break;
      }
    }

    const damp = 1 - Math.exp(-dt * 7.5);
    currentPos.lerp(targetPos, damp);
    currentScale = THREE.MathUtils.lerp(currentScale, targetScale, damp);

    if (!isVrm && currentState === 'celebrate') {
      currentRotY = targetRotY;
    } else {
      const normalizedCur = ((currentRotY + Math.PI) % (Math.PI * 2)) - Math.PI;
      currentRotY = THREE.MathUtils.lerp(normalizedCur, targetRotY, damp);
    }

    // Advance Centered Fluorescent Firefly Particle Dissolve & Materialize (~1.05s cubic ease-in-out)
    // Strictly zero walking, zero turning, zero X-translation (`offsetX === 0`, `rotY === 0`, `gaitWeight === 0`)!
    if (walkPhase === 'dissolving_out') {
      effects.setCharacterPropsSuppressed(true);
      dissolveT = Math.min(1.0, dissolveT + dt / DISSOLVE_DURATION_SEC);
      dissolveAlpha = 1.0 - easeInOutCubic(dissolveT);
      dissolveGlowPulse = Math.sin(Math.pow(dissolveT, 0.85) * Math.PI);
      if (dissolveT >= 1.0) {
        dissolveT = 1.0;
        dissolveAlpha = 0.0;
        dissolveGlowPulse = 0.0;
        walkPhase = 'hidden';
      }
    } else if (walkPhase === 'materializing_in') {
      effects.setCharacterPropsSuppressed(true);
      dissolveT = Math.max(0.0, dissolveT - dt / DISSOLVE_DURATION_SEC);
      dissolveAlpha = 1.0 - easeInOutCubic(dissolveT);
      dissolveGlowPulse = Math.sin(Math.pow(1.0 - dissolveT, 0.85) * Math.PI);
      if (dissolveT <= 0.0) {
        dissolveT = 0.0;
        dissolveAlpha = 1.0;
        dissolveGlowPulse = 0.0;
        walkPhase = 'center';
        effects.setCharacterPropsSuppressed(false);
      }
    } else if (walkPhase === 'hidden') {
      dissolveT = 1.0;
      dissolveAlpha = 0.0;
      dissolveGlowPulse = 0.0;
      effects.setCharacterPropsSuppressed(true);
    } else {
      dissolveT = 0.0;
      dissolveAlpha = 1.0;
      dissolveGlowPulse = 0.0;
    }

    const activeTarget = activeGroup ?? kemi.root;
    activeTarget.position.set(currentPos.x, currentPos.y, currentPos.z);
    activeTarget.rotation.y = currentRotY;
    activeTarget.scale.setScalar(currentScale);

    // Apply dissolve alpha & CRITICAL Material Restoration Guard (restores exact opaque transparent/depthWrite when alpha >= 0.995!)
    if (lastActiveGroupRef && lastActiveGroupRef !== activeGroup) {
      applyObjectDissolveMaterialState(lastActiveGroupRef, 1.0, 0);
    }
    lastActiveGroupRef = activeGroup;
    applyObjectDissolveMaterialState(
      activeGroup,
      dissolveAlpha,
      dissolveGlowPulse,
      walkPhase === 'materializing_in' ? 'emerald_gold' : 'emerald_cyan'
    );
    effects.setDissolvePresence(walkPhase, dissolveT, dissolveAlpha, dissolveGlowPulse, {
      x: activeTarget.position.x,
      y: activeTarget.position.y,
      z: activeTarget.position.z,
    });

    if (activeVrm) {
      mmdManager.setMesh(null);
      updateVrmMotionAndExpressions(activeVrm, dt, elapsed, blinkAmt);
    } else if (activeMmdMesh) {
      vrmaManager.setVrm(null);
      mmdManager.setMesh(activeMmdMesh);
      mmdManager.update(
        dt,
        elapsed,
        mmdBoneMap,
        blinkAmt,
        walkGaitWeight,
        walkGaitPhase,
        gazeController
      );
    } else {
      vrmaManager.setVrm(null);
      mmdManager.setMesh(null);
      if (!activeGroup) {
        // Procedural Kemi fallback skeletal animation
        kemi.setBlink(blinkAmt);
        kemi.bodyPivot.position.y = THREE.MathUtils.lerp(kemi.bodyPivot.position.y, bodyY, damp);
        kemi.bodyPivot.rotation.x = THREE.MathUtils.lerp(kemi.bodyPivot.rotation.x, bodyTiltX, damp);

        kemi.headGroup.rotation.x = THREE.MathUtils.lerp(kemi.headGroup.rotation.x, headTiltX, damp);
        kemi.headGroup.rotation.y = THREE.MathUtils.lerp(kemi.headGroup.rotation.y, headTurnY, damp);
        kemi.headGroup.rotation.z = THREE.MathUtils.lerp(kemi.headGroup.rotation.z, headTiltZ, damp);

        kemi.leftArm.rotation.x = THREE.MathUtils.lerp(kemi.leftArm.rotation.x, leftArmX, damp);
        kemi.leftArm.rotation.z = THREE.MathUtils.lerp(kemi.leftArm.rotation.z, leftArmZ, damp);
        kemi.rightArm.rotation.x = THREE.MathUtils.lerp(kemi.rightArm.rotation.x, rightArmX, damp);
        kemi.rightArm.rotation.z = THREE.MathUtils.lerp(kemi.rightArm.rotation.z, rightArmZ, damp);

        const legSwing =
          walkGaitWeight > 0.05
            ? Math.sin(walkGaitPhase) * 0.45
            : Math.sin(elapsed * (currentState === 'celebrate' ? 10 : 2.1)) * 0.1;
        kemi.leftLeg.rotation.x = legSwing;
        kemi.rightLeg.rotation.x = -legSwing;

        kemi.leftEar.rotation.z = 0.24 + earDroop + (twitchSide === -1 ? twitchOffset : 0);
        kemi.rightEar.rotation.z = -0.24 - earDroop + (twitchSide === 1 ? -twitchOffset : 0);

        const tailBounce = Math.sin(elapsed * 2.6) * 0.09 + (currentState === 'celebrate' ? 0.25 : 0);
        kemi.leftTwinTail.rotation.z = 0.08 + tailBounce;
        kemi.rightTwinTail.rotation.z = -0.08 - tailBounce;
        kemi.leftTwinTail.rotation.x = Math.cos(elapsed * 2.1) * 0.07;
        kemi.rightTwinTail.rotation.x = Math.sin(elapsed * 2.1) * 0.07;

        kemi.tailSegments.forEach((seg, i) => {
          seg.rotation.y = Math.sin(elapsed * tailSpeed - i * 0.55) * tailAmp;
          seg.rotation.x =
            (i === 0 ? -0.35 : 0.12) + Math.cos(elapsed * tailSpeed * 0.7 - i * 0.4) * 0.06;
        });

        kemi.haloStar.position.y = 1.18 + Math.sin(elapsed * 3.0) * 0.04;
        kemi.haloStar.rotation.y = elapsed * (currentState === 'thinking' ? 5.5 : 1.4);
        kemi.hairStar.rotation.z = -0.2 + Math.sin(elapsed * 2.5) * 0.08;
      }
    }

    // Update bone-anchored, frustum-clamped stage VFX, plinth, particles, and floating icons
    effects.update(dt, elapsed, currentState, audioLevel, anchors);
  }

  return {
    setState: applyStateImmediate,
    getState: () => currentState,
    setCelebrateAutoReturnEnabled: (enabled) => {
      celebrateAutoReturnEnabled = Boolean(enabled);
    },
    setDayNight: (auto, override) => {
      dayNightAuto = auto;
      dayNightOverride = override;
    },
    setSceneBrightness: (brightness) => {
      if (Number.isFinite(brightness)) {
        sceneBrightness = THREE.MathUtils.clamp(brightness, 0.35, 1.40);
      }
    },
    setStudioLighting: (cfg) => {
      if (!cfg) return;
      studioLighting = {
        ...cfg,
        frontLight: { ...cfg.frontLight },
        leftLight: { ...cfg.leftLight },
        rightLight: { ...cfg.rightLight },
        backLight: { ...cfg.backLight },
      };
    },
    setCustomVrmaUrl: (url) => {
      if (url && /\.(vmd|vrma)(\?|#|$)/i.test(url)) {
        mmdManager.setCustomMotionUrl(url);
        if (/\.vrma(\?|#|$)/i.test(url)) {
          vrmaManager.setCustomVrmaUrl(url);
        } else {
          vrmaManager.setCustomVrmaUrl(null);
        }
      } else {
        vrmaManager.setCustomVrmaUrl(url);
        mmdManager.setCustomMotionUrl(null);
      }
    },
    setVmdSourceConfig: (hasLocalVmd, vmdBaseUrl) => {
      mmdManager.setVmdSourceConfig(hasLocalVmd, vmdBaseUrl);
    },
    triggerIdleInteraction: () => {
      mmdManager.triggerIdleInteraction();
    },
    triggerRandomShowcase: () => {
      return mmdManager.triggerRandomShowcase();
    },
    setPointerGaze: (
      clientX,
      clientY,
      viewportWidth,
      viewportHeight,
      source = 'mouse',
      headScreenXRatio = 0.5,
      headScreenYRatio = 0.36
    ) => {
      gazeController.setPointerTarget(
        clientX,
        clientY,
        viewportWidth,
        viewportHeight,
        source,
        headScreenXRatio,
        headScreenYRatio
      );
    },
    clearPointerGaze: () => {
      gazeController.clearTarget();
    },
    getGazeDiagnostics: () => gazeController.getDiagnostics(),
    walkOffStage: () => {
      if (walkPhase === 'hidden' || walkPhase === 'dissolving_out') return;
      effects.setCharacterPropsSuppressed(true);
      walkPhase = 'dissolving_out';
    },
    walkBackToStage: () => {
      if (walkPhase === 'center' || walkPhase === 'materializing_in') return;
      effects.setCharacterPropsSuppressed(true);
      walkPhase = 'materializing_in';
    },
    resetWalkPresenceImmediate: () => {
      walkPhase = 'center';
      dissolveT = 0.0;
      dissolveAlpha = 1.0;
      dissolveGlowPulse = 0.0;
      if (lastActiveGroupRef) {
        applyObjectDissolveMaterialState(lastActiveGroupRef, 1.0, 0);
      }
      effects.setDissolvePresence('center', 0, 1.0, 0);
      effects.setCharacterPropsSuppressed(false);
    },
    getWalkPresenceState: () => ({
      phase: walkPhase,
      alpha: Number(dissolveAlpha.toFixed(4)),
      progress: Number(
        (walkPhase === 'materializing_in' ? 1.0 - dissolveT : dissolveT).toFixed(4)
      ),
      glowPulse: Number(dissolveGlowPulse.toFixed(4)),
      offsetX: 0,
      rotY: 0,
      gaitWeight: 0,
      isOffstageHidden: walkPhase === 'hidden' || dissolveAlpha <= 0.01,
      particles: effects.getDissolveDiagnostics(),
      materialState: inspectObjectMaterialState(lastActiveGroupRef),
    }),
    getMotionInfo: () => ({
      activeVrmaUrl: vrmaManager.getActiveClipUrl(),
      isPlayingVrma: vrmaManager.isPlayingClip(),
      customVrmaActive: vrmaManager.isCustomClipActive(),
      activeVmdUrl: mmdManager.getActiveVmdUrl(),
      isPlayingVmd: mmdManager.isPlayingVmd(),
      maxOpenMouthWeight: Math.max(lastVrmOpenMouthWeight, mmdManager.getMaxOpenMouthWeight()),
      ...mmdManager.getSkirtDiagnostics(),
    }),
    update,
    dispose: () => {
      vrmaManager.dispose();
      mmdManager.dispose();
    },
  };
}
