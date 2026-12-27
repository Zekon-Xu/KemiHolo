import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import { VRMAnimationLoaderPlugin, type VRMAnimation } from '@pixiv/three-vrm-animation';

/**
 * VRM 1.0 Humanoid parent tree (used to propagate normalized T-pose local deltas into world rotations
 * so 3-spine VRMA rigs `spine -> chest -> upperChest` or missing intermediate bones retarget seamlessly
 * onto 2-spine PMX rigs `上半身 -> 上半身2`!).
 */
const VRM_HUMANOID_ORDER: readonly VRMHumanBoneName[] = [
  'hips',
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftShoulder',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'leftThumbMetacarpal',
  'leftThumbProximal',
  'leftThumbDistal',
  'leftIndexProximal',
  'leftIndexIntermediate',
  'leftIndexDistal',
  'leftMiddleProximal',
  'leftMiddleIntermediate',
  'leftMiddleDistal',
  'leftRingProximal',
  'leftRingIntermediate',
  'leftRingDistal',
  'leftLittleProximal',
  'leftLittleIntermediate',
  'leftLittleDistal',
  'rightShoulder',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'rightThumbMetacarpal',
  'rightThumbProximal',
  'rightThumbDistal',
  'rightIndexProximal',
  'rightIndexIntermediate',
  'rightIndexDistal',
  'rightMiddleProximal',
  'rightMiddleIntermediate',
  'rightMiddleDistal',
  'rightRingProximal',
  'rightRingIntermediate',
  'rightRingDistal',
  'rightLittleProximal',
  'rightLittleIntermediate',
  'rightLittleDistal',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'leftToes',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
  'rightToes',
];

const VRM_PARENT_MAP: Partial<Record<VRMHumanBoneName, VRMHumanBoneName>> = {
  spine: 'hips',
  chest: 'spine',
  upperChest: 'chest',
  neck: 'upperChest',
  head: 'neck',
  leftShoulder: 'upperChest',
  leftUpperArm: 'leftShoulder',
  leftLowerArm: 'leftUpperArm',
  leftHand: 'leftLowerArm',
  leftThumbMetacarpal: 'leftHand',
  leftThumbProximal: 'leftThumbMetacarpal',
  leftThumbDistal: 'leftThumbProximal',
  leftIndexProximal: 'leftHand',
  leftIndexIntermediate: 'leftIndexProximal',
  leftIndexDistal: 'leftIndexIntermediate',
  leftMiddleProximal: 'leftHand',
  leftMiddleIntermediate: 'leftMiddleProximal',
  leftMiddleDistal: 'leftMiddleIntermediate',
  leftRingProximal: 'leftHand',
  leftRingIntermediate: 'leftRingProximal',
  leftRingDistal: 'leftRingIntermediate',
  leftLittleProximal: 'leftHand',
  leftLittleIntermediate: 'leftLittleProximal',
  leftLittleDistal: 'leftLittleIntermediate',
  rightShoulder: 'upperChest',
  rightUpperArm: 'rightShoulder',
  rightLowerArm: 'rightUpperArm',
  rightHand: 'rightLowerArm',
  rightThumbMetacarpal: 'rightHand',
  rightThumbProximal: 'rightThumbMetacarpal',
  rightThumbDistal: 'rightThumbProximal',
  rightIndexProximal: 'rightHand',
  rightIndexIntermediate: 'rightIndexProximal',
  rightIndexDistal: 'rightIndexIntermediate',
  rightMiddleProximal: 'rightHand',
  rightMiddleIntermediate: 'rightMiddleProximal',
  rightMiddleDistal: 'rightMiddleIntermediate',
  rightRingProximal: 'rightHand',
  rightRingIntermediate: 'rightRingProximal',
  rightRingDistal: 'rightRingIntermediate',
  rightLittleProximal: 'rightHand',
  rightLittleIntermediate: 'rightLittleProximal',
  rightLittleDistal: 'rightLittleIntermediate',
  leftUpperLeg: 'hips',
  leftLowerLeg: 'leftUpperLeg',
  leftFoot: 'leftLowerLeg',
  leftToes: 'leftFoot',
  rightUpperLeg: 'hips',
  rightLowerLeg: 'rightUpperLeg',
  rightFoot: 'rightLowerLeg',
  rightToes: 'rightFoot',
};

type AlignmentChain = 'none' | 'leftUpperArm' | 'leftLowerArm' | 'leftHand' | 'rightUpperArm' | 'rightLowerArm' | 'rightHand';

interface PmxVrmMappingRule {
  pmxName: string;
  /** Primary VRM bone (and optional fallback if primary isn't present in VRMA, e.g. upperChest -> chest) */
  vrmBone: VRMHumanBoneName;
  fallbackVrmBone?: VRMHumanBoneName;
  align: AlignmentChain;
}

/**
 * Standard Japanese MMD `.pmx` bone mapping to VRM 1.0 humanoid bones.
 * Note:
 * - `センター` is mapped to `hips` (above `腰キャンセル左/右` so BOTH upper body and legs rotate cohesively!)
 *   with exact pelvis-pivot position compensation `C(t) = C0 + dT + (H0 - C0) - q_hips * (H0 - C0)`.
 * - `上半身2` takes `upperChest` world orientation (which already includes `chest * upperChest`!), falling
 *   back to `chest` when a model lacks `上半身2` or VRMA lacks `upperChest`.
 */
const PMX_TO_VRM_RULES: readonly PmxVrmMappingRule[] = [
  { pmxName: 'センター', vrmBone: 'hips', align: 'none' },
  { pmxName: '上半身', vrmBone: 'spine', align: 'none' },
  { pmxName: '上半身2', vrmBone: 'upperChest', fallbackVrmBone: 'chest', align: 'none' },
  { pmxName: '首', vrmBone: 'neck', align: 'none' },
  { pmxName: '頭', vrmBone: 'head', align: 'none' },

  { pmxName: '左肩', vrmBone: 'leftShoulder', align: 'none' },
  { pmxName: '左腕', vrmBone: 'leftUpperArm', align: 'leftUpperArm' },
  { pmxName: '左ひじ', vrmBone: 'leftLowerArm', align: 'leftLowerArm' },
  { pmxName: '左手首', vrmBone: 'leftHand', align: 'leftHand' },

  { pmxName: '左親指０', vrmBone: 'leftThumbMetacarpal', align: 'leftHand' },
  { pmxName: '左親指１', vrmBone: 'leftThumbProximal', align: 'leftHand' },
  { pmxName: '左親指２', vrmBone: 'leftThumbDistal', align: 'leftHand' },
  { pmxName: '左人指１', vrmBone: 'leftIndexProximal', align: 'leftHand' },
  { pmxName: '左人指２', vrmBone: 'leftIndexIntermediate', align: 'leftHand' },
  { pmxName: '左人指３', vrmBone: 'leftIndexDistal', align: 'leftHand' },
  { pmxName: '左中指１', vrmBone: 'leftMiddleProximal', align: 'leftHand' },
  { pmxName: '左中指２', vrmBone: 'leftMiddleIntermediate', align: 'leftHand' },
  { pmxName: '左中指３', vrmBone: 'leftMiddleDistal', align: 'leftHand' },
  { pmxName: '左薬指１', vrmBone: 'leftRingProximal', align: 'leftHand' },
  { pmxName: '左薬指２', vrmBone: 'leftRingIntermediate', align: 'leftHand' },
  { pmxName: '左薬指３', vrmBone: 'leftRingDistal', align: 'leftHand' },
  { pmxName: '左小指１', vrmBone: 'leftLittleProximal', align: 'leftHand' },
  { pmxName: '左小指２', vrmBone: 'leftLittleIntermediate', align: 'leftHand' },
  { pmxName: '左小指３', vrmBone: 'leftLittleDistal', align: 'leftHand' },

  { pmxName: '右肩', vrmBone: 'rightShoulder', align: 'none' },
  { pmxName: '右腕', vrmBone: 'rightUpperArm', align: 'rightUpperArm' },
  { pmxName: '右ひじ', vrmBone: 'rightLowerArm', align: 'rightLowerArm' },
  { pmxName: '右手首', vrmBone: 'rightHand', align: 'rightHand' },

  { pmxName: '右親指０', vrmBone: 'rightThumbMetacarpal', align: 'rightHand' },
  { pmxName: '右親指１', vrmBone: 'rightThumbProximal', align: 'rightHand' },
  { pmxName: '右親指２', vrmBone: 'rightThumbDistal', align: 'rightHand' },
  { pmxName: '右人指１', vrmBone: 'rightIndexProximal', align: 'rightHand' },
  { pmxName: '右人指２', vrmBone: 'rightIndexIntermediate', align: 'rightHand' },
  { pmxName: '右人指３', vrmBone: 'rightIndexDistal', align: 'rightHand' },
  { pmxName: '右中指１', vrmBone: 'rightMiddleProximal', align: 'rightHand' },
  { pmxName: '右中指２', vrmBone: 'rightMiddleIntermediate', align: 'rightHand' },
  { pmxName: '右中指３', vrmBone: 'rightMiddleDistal', align: 'rightHand' },
  { pmxName: '右薬指１', vrmBone: 'rightRingProximal', align: 'rightHand' },
  { pmxName: '右薬指２', vrmBone: 'rightRingIntermediate', align: 'rightHand' },
  { pmxName: '右薬指３', vrmBone: 'rightRingDistal', align: 'rightHand' },
  { pmxName: '右小指１', vrmBone: 'rightLittleProximal', align: 'rightHand' },
  { pmxName: '右小指２', vrmBone: 'rightLittleIntermediate', align: 'rightHand' },
  { pmxName: '右小指３', vrmBone: 'rightLittleDistal', align: 'rightHand' },

  { pmxName: '左足', vrmBone: 'leftUpperLeg', align: 'none' },
  { pmxName: '左ひざ', vrmBone: 'leftLowerLeg', align: 'none' },
  { pmxName: '左足首', vrmBone: 'leftFoot', align: 'none' },
  { pmxName: '左つま先', vrmBone: 'leftToes', align: 'none' },

  { pmxName: '右足', vrmBone: 'rightUpperLeg', align: 'none' },
  { pmxName: '右ひざ', vrmBone: 'rightLowerLeg', align: 'none' },
  { pmxName: '右足首', vrmBone: 'rightFoot', align: 'none' },
  { pmxName: '右つま先', vrmBone: 'rightToes', align: 'none' },
];

export interface PmxBindRigProfile {
  boneCount: number;
  parentIndices: Int32Array;
  bindLocalPos: Float32Array;
  bindLocalQuat: Float32Array;
  bindWorldPos: THREE.Vector3[];
  bindWorldQuat: THREE.Quaternion[];
  nameToIndex: Map<string, number>;
  /** `Q_t2a^-1 * R_bind_world` precomputed for each mapped PMX bone index */
  alignRestQuatByBoneIdx: Map<number, THREE.Quaternion>;
  mappedRuleByBoneIdx: Map<number, PmxVrmMappingRule>;
  centerBoneIdx: number;
  centerBindLocalPos: THREE.Vector3;
  centerParentWorldQuatInv: THREE.Quaternion;
  /** `H_0 - C_0` in skeleton world space (pelvis joint height offset above `センター`) */
  pelvisOffsetFromCenter: THREE.Vector3;
  /** Pelvis height above floor in PMX skeleton units (~12.15 on standard TDA/miHoYo rigs) */
  pmxPelvisHeight: number;
}

const POS_X = new THREE.Vector3(1, 0, 0);
const NEG_X = new THREE.Vector3(-1, 0, 0);

/**
 * Shared `.vrma` loader & cache so switching states or switching PMX characters reuses parsed `VRMAnimation`s in <2ms.
 */
class VrmaAssetCache {
  private loader: GLTFLoader | null = null;
  private cache = new Map<string, Promise<VRMAnimation | null>>();

  private getLoader(): GLTFLoader {
    if (!this.loader) {
      this.loader = new GLTFLoader();
      this.loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
    }
    return this.loader;
  }

  public load(url: string): Promise<VRMAnimation | null> {
    const existing = this.cache.get(url);
    if (existing) return existing;

    const p = this.getLoader()
      .loadAsync(url)
      .then((gltf) => {
        const anims = gltf.userData?.vrmAnimations as VRMAnimation[] | undefined;
        return anims && anims.length > 0 ? anims[0] : null;
      })
      .catch((err) => {
        console.warn('[KemiHolo] Failed to load .vrma for PMX retargeting:', url, err);
        this.cache.delete(url);
        return null;
      });

    this.cache.set(url, p);
    return p;
  }
}

export const sharedVrmaAssetCache = new VrmaAssetCache();

/**
 * Captures the pristine bind-pose skeleton topology, skeleton-space world transforms, pelvis pivot offset,
 * and exact A-Pose -> T-Pose arm/hand alignment quaternions for a `.pmx` `SkinnedMesh`.
 * Must be called while `mesh` bones are in pure bind pose (`mesh.pose()`).
 */
export function buildPmxBindRigProfile(mesh: THREE.SkinnedMesh): PmxBindRigProfile {
  const bones = mesh.skeleton?.bones ?? [];
  const n = bones.length;
  const boneToIdx = new Map<THREE.Object3D, number>();
  const nameToIndex = new Map<string, number>();

  for (let i = 0; i < n; i++) {
    boneToIdx.set(bones[i], i);
    if (!nameToIndex.has(bones[i].name)) {
      nameToIndex.set(bones[i].name, i);
    }
  }

  const parentIndices = new Int32Array(n);
  const bindLocalPos = new Float32Array(n * 3);
  const bindLocalQuat = new Float32Array(n * 4);
  const bindWorldPos: THREE.Vector3[] = new Array(n);
  const bindWorldQuat: THREE.Quaternion[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const b = bones[i];
    const pIdx = b.parent ? (boneToIdx.get(b.parent) ?? -1) : -1;
    parentIndices[i] = pIdx;
    b.position.toArray(bindLocalPos, i * 3);
    b.quaternion.toArray(bindLocalQuat, i * 4);

    if (pIdx >= 0 && pIdx < i) {
      const wp = b.position.clone().applyQuaternion(bindWorldQuat[pIdx]).add(bindWorldPos[pIdx]);
      const wq = bindWorldQuat[pIdx].clone().multiply(b.quaternion);
      bindWorldPos[i] = wp;
      bindWorldQuat[i] = wq;
    } else if (pIdx >= 0) {
      // Non-topological parent fallback via matrix chain
      const wp = new THREE.Vector3();
      const wq = new THREE.Quaternion();
      let cur: THREE.Object3D | null = b;
      const chain: THREE.Object3D[] = [];
      while (cur && boneToIdx.has(cur)) {
        chain.push(cur);
        cur = cur.parent;
      }
      chain.reverse();
      for (const node of chain) {
        wp.add(node.position.clone().applyQuaternion(wq));
        wq.multiply(node.quaternion);
      }
      bindWorldPos[i] = wp;
      bindWorldQuat[i] = wq;
    } else {
      bindWorldPos[i] = b.position.clone();
      bindWorldQuat[i] = b.quaternion.clone();
    }
  }

  const getBonePos = (name: string): THREE.Vector3 | null => {
    const idx = nameToIndex.get(name);
    return idx !== undefined ? bindWorldPos[idx] : null;
  };

  const computeSegmentT2A = (
    fromName: string,
    toName: string,
    tPoseAxis: THREE.Vector3,
    fallback: THREE.Quaternion
  ): THREE.Quaternion => {
    const a = getBonePos(fromName);
    const b = getBonePos(toName);
    if (!a || !b) return fallback.clone();
    const dir = b.clone().sub(a);
    // Keep alignment primarily in the frontal XY plane (+ tiny Z tolerance) so A-pose drop is cleanly undone without wrist roll twist
    if (dir.lengthSq() < 1e-5) return fallback.clone();
    dir.normalize();
    return new THREE.Quaternion().setFromUnitVectors(tPoseAxis, dir);
  };

  const identityQ = new THREE.Quaternion();
  const qLeftUpperT2A = computeSegmentT2A('左腕', '左ひじ', POS_X, identityQ);
  const qLeftLowerT2A = computeSegmentT2A('左ひじ', '左手首', POS_X, qLeftUpperT2A);
  const qLeftHandT2A = computeSegmentT2A('左手首', '左中指１', POS_X, qLeftLowerT2A);

  const qRightUpperT2A = computeSegmentT2A('右腕', '右ひじ', NEG_X, identityQ);
  const qRightLowerT2A = computeSegmentT2A('右ひじ', '右手首', NEG_X, qRightUpperT2A);
  const qRightHandT2A = computeSegmentT2A('右手首', '右中指１', NEG_X, qRightLowerT2A);

  const t2aByChain: Record<AlignmentChain, THREE.Quaternion> = {
    none: identityQ,
    leftUpperArm: qLeftUpperT2A,
    leftLowerArm: qLeftLowerT2A,
    leftHand: qLeftHandT2A,
    rightUpperArm: qRightUpperT2A,
    rightLowerArm: qRightLowerT2A,
    rightHand: qRightHandT2A,
  };

  const hasUpperChestBone = nameToIndex.has('上半身2');
  const mappedRuleByBoneIdx = new Map<number, PmxVrmMappingRule>();
  const alignRestQuatByBoneIdx = new Map<number, THREE.Quaternion>();

  for (const rule of PMX_TO_VRM_RULES) {
    const idx = nameToIndex.get(rule.pmxName);
    if (idx === undefined) continue;

    // If a simpler PMX lacks `上半身2`, let `上半身` absorb full `upperChest` (`spine * chest * upperChest`)!
    const effectiveRule: PmxVrmMappingRule =
      rule.pmxName === '上半身' && !hasUpperChestBone
        ? { ...rule, vrmBone: 'upperChest', fallbackVrmBone: 'spine' }
        : rule;

    mappedRuleByBoneIdx.set(idx, effectiveRule);
    // Precompute `Q_t2a(B)^-1 * R_bind_world(B)`
    const alignInv = t2aByChain[effectiveRule.align].clone().invert();
    alignInv.multiply(bindWorldQuat[idx]);
    alignRestQuatByBoneIdx.set(idx, alignInv);
  }

  const centerBoneIdx = nameToIndex.get('センター') ?? -1;
  const centerBindLocalPos =
    centerBoneIdx >= 0
      ? new THREE.Vector3().fromArray(bindLocalPos, centerBoneIdx * 3)
      : new THREE.Vector3();
  const centerBindWorldPos =
    centerBoneIdx >= 0 ? bindWorldPos[centerBoneIdx].clone() : new THREE.Vector3(0, 8, 0);
  const centerParentIdx = centerBoneIdx >= 0 ? parentIndices[centerBoneIdx] : -1;
  const centerParentWorldQuatInv =
    centerParentIdx >= 0
      ? bindWorldQuat[centerParentIdx].clone().invert()
      : new THREE.Quaternion();

  // Compute pelvis joint world position H_0 (midpoint of `左足` & `右足`, or `下半身` / `腰`)
  const lHip = getBonePos('左足');
  const rHip = getBonePos('右足');
  const lowerBody = getBonePos('下半身') ?? getBonePos('腰');
  let pelvisWorldPos: THREE.Vector3;
  if (lHip && rHip) {
    pelvisWorldPos = lHip.clone().add(rHip).multiplyScalar(0.5);
  } else if (lowerBody) {
    pelvisWorldPos = lowerBody.clone();
  } else {
    pelvisWorldPos = centerBindWorldPos.clone();
  }

  const pelvisOffsetFromCenter = pelvisWorldPos.clone().sub(centerBindWorldPos);
  // Floor in PMX skeleton space is y = 0 (ankles are around y = 1.4, toes/soles at y = 0)
  const pmxPelvisHeight = Math.max(4.0, pelvisWorldPos.y);

  return {
    boneCount: n,
    parentIndices,
    bindLocalPos,
    bindLocalQuat,
    bindWorldPos,
    bindWorldQuat,
    nameToIndex,
    alignRestQuatByBoneIdx,
    mappedRuleByBoneIdx,
    centerBoneIdx,
    centerBindLocalPos,
    centerParentWorldQuatInv,
    pelvisOffsetFromCenter,
    pmxPelvisHeight,
  };
}

/**
 * Retargets a VRM 1.0 `VRMAnimation` (`.vrma`) into a grounded, seamless `THREE.AnimationClip`
 * targeting Japanese MMD `.pmx` skeleton bones (`.bones[name].quaternion` & `.bones[センター].position`).
 */
export function buildPmxClipFromVrmAnimation(
  vrma: VRMAnimation,
  profile: PmxBindRigProfile,
  clipName: string
): THREE.AnimationClip {
  const duration = Math.max(0.05, vrma.duration || 1.0);
  const sampleFps = 30;
  const steps = Math.max(2, Math.min(900, Math.ceil(duration * sampleFps)));
  const numFrames = steps + 1;
  const times = new Float32Array(numFrames);
  for (let s = 0; s <= steps; s++) {
    times[s] = (s / steps) * duration;
  }

  // Create fast Three.js interpolants for every rotation track present in `vrma`
  const rotInterpolants = new Map<
    VRMHumanBoneName,
    { evaluate: (t: number) => Float32Array | number[] }
  >();
  for (const [boneName, track] of vrma.humanoidTracks.rotation.entries()) {
    rotInterpolants.set(
      boneName,
      track.createInterpolant() as unknown as { evaluate: (t: number) => Float32Array | number[] }
    );
  }

  const hipsTransTrack = vrma.humanoidTracks.translation.get('hips');
  const hipsTransInterpolant = hipsTransTrack
    ? (hipsTransTrack.createInterpolant() as unknown as {
        evaluate: (t: number) => Float32Array | number[];
      })
    : null;
  const restHips = vrma.restHipsPosition;
  const vrmaHipsY = restHips && restHips.y > 0.1 ? restHips.y : 0.905;
  const unitsPerMeter = profile.pmxPelvisHeight / vrmaHipsY;

  // Allocate output value buffers for each mapped PMX bone
  const mappedIndices = Array.from(profile.mappedRuleByBoneIdx.keys()).sort((a, b) => a - b);
  const outQuatValues = new Map<number, Float32Array>();
  for (const idx of mappedIndices) {
    outQuatValues.set(idx, new Float32Array(numFrames * 4));
  }
  const outCenterPosValues =
    profile.centerBoneIdx >= 0 ? new Float32Array(numFrames * 3) : null;

  const vrmWorldQuats = new Map<VRMHumanBoneName, THREE.Quaternion>();
  for (const bName of VRM_HUMANOID_ORDER) {
    vrmWorldQuats.set(bName, new THREE.Quaternion());
  }

  const livePmxWorldQuats: THREE.Quaternion[] = new Array(profile.boneCount);
  for (let i = 0; i < profile.boneCount; i++) {
    livePmxWorldQuats[i] = new THREE.Quaternion();
  }

  const tmpLocalVrmQ = new THREE.Quaternion();
  const tmpTargetWorldQ = new THREE.Quaternion();
  const tmpParentInvQ = new THREE.Quaternion();
  const tmpLocalPmxQ = new THREE.Quaternion();
  const tmpBindLocalQ = new THREE.Quaternion();
  const tmpDeltaTrans = new THREE.Vector3();
  const tmpRotatedOffset = new THREE.Vector3();
  const tmpCenterWorldDelta = new THREE.Vector3();

  for (let f = 0; f < numFrames; f++) {
    const t = times[f];

    // 1. Evaluate VRM T-pose world rotations top-down across all 52 VRM humanoid bones
    for (const bName of VRM_HUMANOID_ORDER) {
      const interp = rotInterpolants.get(bName);
      if (interp) {
        const arr = interp.evaluate(t);
        tmpLocalVrmQ.set(arr[0], arr[1], arr[2], arr[3]).normalize();
      } else {
        tmpLocalVrmQ.set(0, 0, 0, 1);
      }
      const pName = VRM_PARENT_MAP[bName];
      const outW = vrmWorldQuats.get(bName)!;
      if (pName) {
        outW.copy(vrmWorldQuats.get(pName)!).multiply(tmpLocalVrmQ);
      } else {
        outW.copy(tmpLocalVrmQ);
      }
    }

    // 2. Walk PMX skeleton top-down (0 .. boneCount-1) so intermediate twist/grant/cancel bones propagate cleanly
    for (let i = 0; i < profile.boneCount; i++) {
      const pIdx = profile.parentIndices[i];
      const rule = profile.mappedRuleByBoneIdx.get(i);

      if (rule) {
        const wVrm =
          vrmWorldQuats.get(rule.vrmBone) ??
          (rule.fallbackVrmBone ? vrmWorldQuats.get(rule.fallbackVrmBone) : undefined);
        const alignRest = profile.alignRestQuatByBoneIdx.get(i)!;

        // W_pmx(i) = W_vrm * Q_t2a(i)^-1 * R_bind_world(i)
        if (wVrm) {
          tmpTargetWorldQ.copy(wVrm).multiply(alignRest);
        } else {
          tmpTargetWorldQ.copy(profile.bindWorldQuat[i]);
        }

        if (pIdx >= 0) {
          tmpParentInvQ.copy(livePmxWorldQuats[pIdx]).invert();
          tmpLocalPmxQ.copy(tmpParentInvQ).multiply(tmpTargetWorldQ);
        } else {
          tmpLocalPmxQ.copy(tmpTargetWorldQ);
        }
        tmpLocalPmxQ.normalize();
        livePmxWorldQuats[i].copy(tmpTargetWorldQ);

        const buf = outQuatValues.get(i)!;
        const base = f * 4;
        // Enforce hemisphere continuity with previous frame so linear/slerp mixer never flips sign
        if (f > 0) {
          const prevBase = (f - 1) * 4;
          const dot =
            buf[prevBase] * tmpLocalPmxQ.x +
            buf[prevBase + 1] * tmpLocalPmxQ.y +
            buf[prevBase + 2] * tmpLocalPmxQ.z +
            buf[prevBase + 3] * tmpLocalPmxQ.w;
          if (dot < 0) {
            tmpLocalPmxQ.set(
              -tmpLocalPmxQ.x,
              -tmpLocalPmxQ.y,
              -tmpLocalPmxQ.z,
              -tmpLocalPmxQ.w
            );
          }
        }
        buf[base] = tmpLocalPmxQ.x;
        buf[base + 1] = tmpLocalPmxQ.y;
        buf[base + 2] = tmpLocalPmxQ.z;
        buf[base + 3] = tmpLocalPmxQ.w;
      } else {
        tmpBindLocalQ.fromArray(profile.bindLocalQuat, i * 4);
        if (pIdx >= 0) {
          livePmxWorldQuats[i].copy(livePmxWorldQuats[pIdx]).multiply(tmpBindLocalQ);
        } else {
          livePmxWorldQuats[i].copy(tmpBindLocalQ);
        }
      }
    }

    // 3. Compute pelvis-pivot-compensated `センター.position` so squats, jumps, and 360° spins stay grounded!
    if (outCenterPosValues && profile.centerBoneIdx >= 0) {
      if (hipsTransInterpolant) {
        const tr = hipsTransInterpolant.evaluate(t);
        tmpDeltaTrans.set(
          (tr[0] - (restHips?.x ?? 0)) * unitsPerMeter,
          (tr[1] - vrmaHipsY) * unitsPerMeter,
          (tr[2] - (restHips?.z ?? 0)) * unitsPerMeter
        );
      } else {
        tmpDeltaTrans.set(0, 0, 0);
      }

      const qHips = vrmWorldQuats.get('hips')!;
      // Pivot compensation: (H_0 - C_0) - q_hips * (H_0 - C_0)
      tmpRotatedOffset.copy(profile.pelvisOffsetFromCenter).applyQuaternion(qHips);
      tmpCenterWorldDelta
        .copy(profile.pelvisOffsetFromCenter)
        .sub(tmpRotatedOffset)
        .add(tmpDeltaTrans)
        .applyQuaternion(profile.centerParentWorldQuatInv);

      const pBase = f * 3;
      outCenterPosValues[pBase] = profile.centerBindLocalPos.x + tmpCenterWorldDelta.x;
      outCenterPosValues[pBase + 1] = profile.centerBindLocalPos.y + tmpCenterWorldDelta.y;
      outCenterPosValues[pBase + 2] = profile.centerBindLocalPos.z + tmpCenterWorldDelta.z;
    }
  }

  const tracks: THREE.KeyframeTrack[] = [];
  if (outCenterPosValues && profile.centerBoneIdx >= 0) {
    tracks.push(
      new THREE.VectorKeyframeTrack('.bones[センター].position', times, outCenterPosValues)
    );
  }

  for (const idx of mappedIndices) {
    const rule = profile.mappedRuleByBoneIdx.get(idx)!;
    const vals = outQuatValues.get(idx)!;
    tracks.push(
      new THREE.QuaternionKeyframeTrack(`.bones[${rule.pmxName}].quaternion`, times, vals)
    );
  }

  return new THREE.AnimationClip(clipName, duration, tracks);
}
