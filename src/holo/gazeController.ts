import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import type { PetState } from '../shared/protocol';

export type GazeInputSource = 'mouse' | 'touch' | 'none';

export interface GazeDiagnostics {
  active: boolean;
  source: GazeInputSource;
  pointerClientX: number | null;
  pointerClientY: number | null;
  targetYawNorm: number;
  targetPitchNorm: number;
  smoothYawNorm: number;
  smoothPitchNorm: number;
  neckYawDeg: number;
  neckPitchDeg: number;
  headYawDeg: number;
  headPitchDeg: number;
  eyeYawDeg: number;
  eyePitchDeg: number;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

// Comfortable anatomical gaze limits (total combined neck+head: ±24° yaw, ±16° pitch; eyes: ±8° yaw, ±5° pitch)
const MAX_TOTAL_YAW_DEG = 24.0;
const MAX_TOTAL_PITCH_DEG = 16.0;
const NECK_SHARE = 0.31; // ~30%
const HEAD_SHARE = 0.66; // ~65%
const MAX_EYE_YAW_DEG = 8.0;
const MAX_EYE_PITCH_DEG = 5.0;

const _gazeEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _gazeQuat = new THREE.Quaternion();

/**
 * Smooth additive post-animation Eye + Neck + Head Gaze Controller.
 *
 * Coordinate convention verification (Three.js right-handed stage, camera at +Z looking toward -Z,
 * character at origin facing +Z):
 * - Screen LEFT (`clientX < width / 2`) is world `-X`:
 *   Rotating around `+Y` by `ry < 0` turns nose `(0, 0, +1)` to `(sin(ry), 0, cos(ry))` with `x < 0` (toward `-X`, AT the cursor!).
 * - Screen RIGHT (`clientX > width / 2`) is world `+X`:
 *   `ry > 0` turns nose toward `+X` (AT the cursor!).
 * - Screen TOP (`clientY < headRefY`) is world `+Y`:
 *   Rotating around `+X` by `rx < 0` tilts nose `(0, 0, +1)` to `(0, -sin(rx), cos(rx))` with `y > 0` (pitching UP toward `+Y`, AT the cursor!).
 * - Screen BOTTOM (`clientY > headRefY`) is world `-Y`:
 *   `rx > 0` pitches nose DOWN toward `-Y` (AT the cursor!).
 */
export class GazeController {
  private active = false;
  private source: GazeInputSource = 'none';
  private lastClientX: number | null = null;
  private lastClientY: number | null = null;

  private targetYawNorm = 0; // [-1..+1], -1 = look screen-left (-X), +1 = look screen-right (+X)
  private targetPitchNorm = 0; // [-1..+1], -1 = look screen-top (+Y), +1 = look screen-bottom (-Y)

  private smoothHeadYawNorm = 0;
  private smoothHeadPitchNorm = 0;
  private smoothEyeYawNorm = 0;
  private smoothEyePitchNorm = 0;

  private lastNeckYawDeg = 0;
  private lastNeckPitchDeg = 0;
  private lastHeadYawDeg = 0;
  private lastHeadPitchDeg = 0;
  private lastEyeYawDeg = 0;
  private lastEyePitchDeg = 0;

  /**
   * Updates target gaze from pointer/finger coordinates in viewport CSS pixels.
   * `headScreenXRatio` defaults to `0.50` (center), `headScreenYRatio` defaults to `0.36` (upper-middle face level).
   */
  public setPointerTarget(
    clientX: number,
    clientY: number,
    viewportWidth: number,
    viewportHeight: number,
    source: 'mouse' | 'touch' = 'mouse',
    headScreenXRatio = 0.5,
    headScreenYRatio = 0.36
  ): void {
    const w = Math.max(1, viewportWidth);
    const h = Math.max(1, viewportHeight);
    this.active = true;
    this.source = source;
    this.lastClientX = Math.round(clientX);
    this.lastClientY = Math.round(clientY);

    const rawX = (clientX / w - headScreenXRatio) / 0.46;
    const rawY = (clientY / h - headScreenYRatio) / 0.52;

    // Smooth soft-knee saturation so center tracking feels natural and edges clamp gently to [-1, +1]
    this.targetYawNorm = THREE.MathUtils.clamp(Math.tanh(rawX * 1.15) * 1.08, -1, 1);
    this.targetPitchNorm = THREE.MathUtils.clamp(Math.tanh(rawY * 1.15) * 1.08, -1, 1);
  }

  /**
   * Clears pointer gaze on mouseleave / window blur / touchend so character smoothly returns to (0, 0).
   */
  public clearTarget(): void {
    this.active = false;
    this.source = 'none';
    this.targetYawNorm = 0;
    this.targetPitchNorm = 0;
  }

  /**
   * Advances exponential smoothing (`1 - Math.exp(-9 * dt)` for head/neck, faster saccade lead for eyes).
   */
  public step(dt: number, currentState: PetState): void {
    const stateAtten = currentState === 'celebrate' ? 0.25 : 1.0;
    const goalX = (this.active ? this.targetYawNorm : 0) * stateAtten;
    const goalY = (this.active ? this.targetPitchNorm : 0) * stateAtten;

    const headAlpha = 1 - Math.exp(-9.0 * dt);
    const eyeAlpha = 1 - Math.exp(-15.0 * dt);

    this.smoothHeadYawNorm = THREE.MathUtils.lerp(this.smoothHeadYawNorm, goalX, headAlpha);
    this.smoothHeadPitchNorm = THREE.MathUtils.lerp(this.smoothHeadPitchNorm, goalY, headAlpha);
    this.smoothEyeYawNorm = THREE.MathUtils.lerp(this.smoothEyeYawNorm, goalX, eyeAlpha);
    this.smoothEyePitchNorm = THREE.MathUtils.lerp(this.smoothEyePitchNorm, goalY, eyeAlpha);

    if (!this.active && Math.abs(this.smoothHeadYawNorm) < 1e-4 && Math.abs(this.smoothHeadPitchNorm) < 1e-4) {
      this.smoothHeadYawNorm = 0;
      this.smoothHeadPitchNorm = 0;
      this.smoothEyeYawNorm = 0;
      this.smoothEyePitchNorm = 0;
    }

    this.lastNeckYawDeg = this.smoothHeadYawNorm * MAX_TOTAL_YAW_DEG * NECK_SHARE;
    this.lastNeckPitchDeg = this.smoothHeadPitchNorm * MAX_TOTAL_PITCH_DEG * NECK_SHARE;
    this.lastHeadYawDeg = this.smoothHeadYawNorm * MAX_TOTAL_YAW_DEG * HEAD_SHARE;
    this.lastHeadPitchDeg = this.smoothHeadPitchNorm * MAX_TOTAL_PITCH_DEG * HEAD_SHARE;
    this.lastEyeYawDeg = this.smoothEyeYawNorm * MAX_EYE_YAW_DEG;
    this.lastEyePitchDeg = this.smoothEyePitchNorm * MAX_EYE_PITCH_DEG;
  }

  /**
   * Layers additive gaze rotation onto PMX `首` (neck), `頭` (head), and `両目` / `左目` & `右目` (eyes)
   * AFTER `MMDAnimationHelper.update(dt)` has evaluated the base `.vrma`/`.vmd` pose and GrantSolver.
   */
  public applyToPmxBones(boneMap: Map<string, THREE.Bone> | null | undefined): void {
    if (!boneMap) return;
    const mag =
      Math.abs(this.smoothHeadYawNorm) +
      Math.abs(this.smoothHeadPitchNorm) +
      Math.abs(this.smoothEyeYawNorm) +
      Math.abs(this.smoothEyePitchNorm);
    if (mag < 1e-4) return;

    const neckBone = boneMap.get('首');
    if (neckBone) {
      const rx = this.lastNeckPitchDeg * DEG2RAD;
      const ry = this.lastNeckYawDeg * DEG2RAD;
      const rz = -this.smoothHeadYawNorm * 1.6 * DEG2RAD;
      _gazeEuler.set(rx, ry, rz, 'YXZ');
      _gazeQuat.setFromEuler(_gazeEuler);
      neckBone.quaternion.multiply(_gazeQuat);
    }

    const headBone = boneMap.get('頭');
    if (headBone) {
      const rx = this.lastHeadPitchDeg * DEG2RAD;
      const ry = this.lastHeadYawDeg * DEG2RAD;
      const rz = -this.smoothHeadYawNorm * 2.8 * DEG2RAD;
      _gazeEuler.set(rx, ry, rz, 'YXZ');
      _gazeQuat.setFromEuler(_gazeEuler);
      headBone.quaternion.multiply(_gazeQuat);
    }

    const eyeRx = this.lastEyePitchDeg * DEG2RAD;
    const eyeRy = this.lastEyeYawDeg * DEG2RAD;
    _gazeEuler.set(eyeRx, eyeRy, 0, 'YXZ');
    _gazeQuat.setFromEuler(_gazeEuler);

    const leftEye = boneMap.get('左目');
    const rightEye = boneMap.get('右目');
    const bothEyes = boneMap.get('両目');
    // Post-helper.update, GrantSolver has already run for this frame, so applying to 左目, 右目, and 両目
    // rotates the rendered eyeballs once without double-granting and keeps 両目 diagnostic rotation accurate.
    if (leftEye) leftEye.quaternion.multiply(_gazeQuat);
    if (rightEye) rightEye.quaternion.multiply(_gazeQuat);
    if (bothEyes) bothEyes.quaternion.multiply(_gazeQuat);
  }

  /**
   * Layers additive gaze rotation onto VRM humanoid `neck`, `head`, `leftEye`, `rightEye` before `vrm.update(dt)`.
   */
  public applyToVrm(vrm: VRM | null | undefined): void {
    if (!vrm?.humanoid) return;
    const mag =
      Math.abs(this.smoothHeadYawNorm) +
      Math.abs(this.smoothHeadPitchNorm) +
      Math.abs(this.smoothEyeYawNorm) +
      Math.abs(this.smoothEyePitchNorm);
    if (mag < 1e-4) return;

    // VRM 0.0 normalized humanoid faces -Z locally before rotateVRM0 (`vrmSign = +1` flips X/Z), VRM 1.0 faces +Z (`vrmSign = -1` for Z roll)
    const isVrm0 = vrm.meta?.metaVersion === '0';
    const pitchSign = isVrm0 ? -1 : 1;
    const yawSign = 1;

    const neckNode = vrm.humanoid.getNormalizedBoneNode('neck');
    if (neckNode) {
      _gazeEuler.set(
        this.lastNeckPitchDeg * DEG2RAD * pitchSign,
        this.lastNeckYawDeg * DEG2RAD * yawSign,
        0,
        'YXZ'
      );
      _gazeQuat.setFromEuler(_gazeEuler);
      neckNode.quaternion.multiply(_gazeQuat);
    }

    const headNode = vrm.humanoid.getNormalizedBoneNode('head');
    if (headNode) {
      _gazeEuler.set(
        this.lastHeadPitchDeg * DEG2RAD * pitchSign,
        this.lastHeadYawDeg * DEG2RAD * yawSign,
        0,
        'YXZ'
      );
      _gazeQuat.setFromEuler(_gazeEuler);
      headNode.quaternion.multiply(_gazeQuat);
    }

    const eyeRx = this.lastEyePitchDeg * DEG2RAD * pitchSign;
    const eyeRy = this.lastEyeYawDeg * DEG2RAD * yawSign;
    _gazeEuler.set(eyeRx, eyeRy, 0, 'YXZ');
    _gazeQuat.setFromEuler(_gazeEuler);
    vrm.humanoid.getNormalizedBoneNode('leftEye')?.quaternion.multiply(_gazeQuat);
    vrm.humanoid.getNormalizedBoneNode('rightEye')?.quaternion.multiply(_gazeQuat);
  }

  public getDiagnostics(): GazeDiagnostics {
    return {
      active: this.active,
      source: this.source,
      pointerClientX: this.lastClientX,
      pointerClientY: this.lastClientY,
      targetYawNorm: Number(this.targetYawNorm.toFixed(3)),
      targetPitchNorm: Number(this.targetPitchNorm.toFixed(3)),
      smoothYawNorm: Number(this.smoothHeadYawNorm.toFixed(3)),
      smoothPitchNorm: Number(this.smoothHeadPitchNorm.toFixed(3)),
      neckYawDeg: Number(this.lastNeckYawDeg.toFixed(2)),
      neckPitchDeg: Number(this.lastNeckPitchDeg.toFixed(2)),
      headYawDeg: Number(this.lastHeadYawDeg.toFixed(2)),
      headPitchDeg: Number(this.lastHeadPitchDeg.toFixed(2)),
      eyeYawDeg: Number(this.lastEyeYawDeg.toFixed(2)),
      eyePitchDeg: Number(this.lastEyePitchDeg.toFixed(2)),
    };
  }
}

export const RAD_TO_DEG = RAD2DEG;
