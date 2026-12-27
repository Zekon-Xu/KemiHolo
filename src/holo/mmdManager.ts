import * as THREE from 'three';
import { MMDLoader, MMDAnimationHelper } from 'three-stdlib';
import type { PetState } from '../shared/protocol';
import {
  buildPmxBindRigProfile,
  buildPmxClipFromVrmAnimation,
  sharedVrmaAssetCache,
  type PmxBindRigProfile,
} from './vrmaToPmx';
import type { GazeController } from './gazeController';

const PROCEDURAL_PREFIX = '__procedural:';

/**
 * Primary 7-state motion-capture mapping for PMX desktop companions:
 * Uses the crisp 60-FPS `.vrma` motion-capture library retargeted directly onto `.pmx` skeletons!
 * - `idle`:          `idle.vrma` (Calm, poised 60fps standing breathing + periodic natural eye blinks)
 * - `thinking`:      `thinking.vrma` (`VRMA_06` composed modelPose pondering)
 * - `working`:       `idle_alt.vrma` (60fps mocap weight-shift base + layered holographic keyboard typing hands)
 * - `subagents`:     `subagents.vrma` (`VRMA_01` showFullBody multi-agent collaboration)
 * - `waiting_input`: `waiting_input.vrma` (`VRMA_03` cute peaceSign `✌️`)
 * - `error`:         `error.vrma` (`VRMA_07` troubled squat)
 * - `celebrate`:     `celebrate.vrma` (60fps idol celebration dance, auto-returning to `idle` after ~5s!)
 */
export const STATE_VMD_REL_PATHS: Record<PetState, string> = {
  idle: './animations/idle.vrma',
  thinking: './animations/thinking.vrma',
  working: './animations/idle_alt.vrma',
  subagents: './animations/subagents.vrma',
  waiting_input: './animations/waiting_input.vrma',
  error: './animations/error.vrma',
  celebrate: './animations/celebrate.vrma',
};

/**
 * Built-in fallback .vmd clips bundled inside `public/animations/vmd/`.
 */
export const BUILTIN_VMD_FALLBACK_BY_REL: Record<string, string> = {
  'vmds/greeting/standGreeting.vmd': './animations/vmd/standGreeting.vmd',
  'vmd/sad/share bad news y.vmd': './animations/vmd/share bad news y.vmd',
  'vmds/丘丘摇.vmd': './animations/vmd/丘丘摇.vmd',
};

const IDLE_INTERACT_REL_PATHS: readonly string[] = [
  './animations/waiting_input.vrma',
  './animations/bow_greeting.vrma',
  'vmds/greeting/standGreeting.vmd',
];

export interface ShowcaseMotionItem {
  label: string;
  relOrUrl: string;
}

export const RANDOM_SHOWCASE_POOL: readonly ShowcaseMotionItem[] = [
  { label: '✌️ 比耶歪头 (Peace Sign)', relOrUrl: './animations/waiting_input.vrma' },
  { label: '💫 华丽转圈展示 (360° Spin)', relOrUrl: './animations/spin.vrma' },
  { label: '✨ 全身元气展示 (Show Full Body)', relOrUrl: './animations/subagents.vrma' },
  { label: '💃 模特叉腰造型 (Model Pose)', relOrUrl: './animations/thinking.vrma' },
  { label: '🎉 60帧偶像热舞 (Idol Dance)', relOrUrl: './animations/celebrate.vrma' },
  { label: '🙇 优雅鞠躬问候 (Bow Greeting)', relOrUrl: './animations/bow_greeting.vrma' },
  { label: '👏 开心拍手鼓励 (Clapping)', relOrUrl: './animations/clapping.vrma' },
  { label: '🔥 萌系丘丘摇律动 (VMD)', relOrUrl: 'vmds/丘丘摇.vmd' },
  { label: '👋 甜美挥手打招呼 (VMD)', relOrUrl: 'vmds/greeting/standGreeting.vmd' },
];

/**
 * Open-mouth PMX morph target names (Japanese, Chinese, English) clamped strictly to 0 every frame
 * so characters NEVER stand with a slack / slightly open mouth in any state.
 * Closed-lip gentle smile morphs (`にこり`, `微笑`, `微笑み`, `口角上げ`) are intentionally preserved.
 */
const EXACT_OPEN_MOUTH_MORPH_NAMES = new Set<string>([
  'あ',
  'あ１',
  'あ２',
  'あ1',
  'あ2',
  'い',
  'い１',
  'い２',
  'い1',
  'い2',
  'う',
  'え',
  'お',
  'ん',
  'ワ',
  '▲',
  '△',
  '▽',
  '∧',
  '□',
  '○',
  '口開',
  '口開き',
  '大口',
  '叫び',
  '吼え',
  'おー',
  'にやり',
  'にやり２',
  'にやり３',
  'にやり2',
  'にやり3',
  'てへぺろ',
  'ぺろっ',
  '舌',
  '舌出し',
  '舌広げ',
  '口横広げ',
  'ω□',
  'ガーン',
  'aa',
  'ih',
  'ou',
  'ee',
  'oh',
  'a',
  'i',
  'u',
  'e',
  'o',
  'A',
  'I',
  'U',
  'E',
  'O',
  'mouth_open',
  'mouthOpen',
]);

const OPEN_MOUTH_MORPH_PATTERN =
  /^(あ|い|う|え|お|ん|ワ|▲|△|▽|∧|□|口開|口開き|大口|叫び|吼え|おー|にやり|てへぺろ|ぺろっ|舌|张嘴|張嘴|开口|開口|aa|ih|ou|ee|oh|mouth_?open)[0-9０-９]*$/i;

export function isPmxOpenMouthMorphName(rawName: string): boolean {
  const name = rawName.trim();
  if (!name) return false;
  // Never clamp closed-lip gentle smile morphs
  if (name === 'にこり' || name === '微笑' || name === '微笑み' || name === '口角上げ') {
    return false;
  }
  return EXACT_OPEN_MOUTH_MORPH_NAMES.has(name) || OPEN_MOUTH_MORPH_PATTERN.test(name);
}

/**
 * Core MMD bones normalized back to bind pose whenever a VMD clip omits tracks for them.
 * Including FK leg bones (`左足`, `左ひざ`, `左足首`, `右足`, `右ひざ`, `右足首`) ensures mixer space
 * always resets pre-IK leg seeds before `MMDAnimationHelper._saveBones` runs (CCDIKSolver runs AFTER `_saveBones`).
 */
const CORE_RESET_BONES: readonly string[] = [
  '操作中心',
  '全ての親',
  'センター',
  'グルーブ',
  '腰',
  '下半身',
  '上半身',
  '上半身2',
  '首',
  '頭',
  '左肩',
  '左腕',
  '左ひじ',
  '左手首',
  '右肩',
  '右腕',
  '右ひじ',
  '右手首',
  '左足',
  '左ひざ',
  '左足首',
  '左つま先',
  '右足',
  '右ひざ',
  '右足首',
  '右つま先',
  '左足IK親',
  '左足ＩＫ',
  '左つま先ＩＫ',
  '右足IK親',
  '右足ＩＫ',
  '右つま先ＩＫ',
  '左親指０',
  '左親指１',
  '左親指２',
  '左人指１',
  '左人指２',
  '左人指３',
  '左中指１',
  '左中指２',
  '左中指３',
  '左薬指１',
  '左薬指２',
  '左薬指３',
  '左小指１',
  '左小指２',
  '左小指３',
  '右親指０',
  '右親指１',
  '右親指２',
  '右人指１',
  '右人指２',
  '右人指３',
  '右中指１',
  '右中指２',
  '右中指３',
  '右薬指１',
  '右薬指２',
  '右薬指３',
  '右小指１',
  '右小指２',
  '右小指３',
];

const LEFT_TYPING_FINGERS: readonly string[] = [
  '左人指１',
  '左人指２',
  '左中指１',
  '左中指２',
  '左薬指１',
  '左薬指２',
  '左小指１',
  '左小指２',
];

const RIGHT_TYPING_FINGERS: readonly string[] = [
  '右人指１',
  '右人指２',
  '右中指１',
  '右中指２',
  '右薬指１',
  '右薬指２',
  '右小指１',
  '右小指２',
];

interface BindBonePose {
  index: number;
  pos: [number, number, number];
  quat: [number, number, number, number];
}

interface SkirtChainNode {
  bone: THREE.Bone;
  index: number;
  bindQuat: [number, number, number, number];
}

interface SkirtChainRig {
  /** Chain nodes from pelvis root (row 0) downward (row 1, row 2...) */
  nodes: SkirtChainNode[];
  /** Root position in `pelvisBone` local space */
  rootPelvisPos: THREE.Vector3;
  /** Outward horizontal radial unit normal `(rx, 0, rz)` in `pelvisBone` local space */
  radialX: number;
  radialZ: number;
  /** Right-hand outward flare rotation axis `(-rz, 0, +rx)` in bone local space */
  flareAxis: THREE.Vector3;
  /** Smooth left/right thigh influence weights [0..1] (overlapping across center-front & center-back) */
  leftWeight: number;
  rightWeight: number;
}

interface CachedClipMeta {
  action: THREE.AnimationAction;
  hasFootIK: boolean;
  hasMorphTracks: boolean;
  animatedBoneNames: Set<string>;
}

interface InternalMmdLoader {
  loadVMD: (
    url: string,
    onLoad: (vmd: unknown) => void,
    onProgress?: (ev: ProgressEvent) => void,
    onError?: (err: unknown) => void
  ) => void;
  animationBuilder: {
    build: (vmd: unknown, mesh: THREE.SkinnedMesh) => THREE.AnimationClip;
  };
}

interface InternalMmdHelper {
  _restoreBones?: (mesh: THREE.SkinnedMesh) => void;
  _saveBones?: (mesh: THREE.SkinnedMesh) => void;
  objects: WeakMap<
    THREE.SkinnedMesh,
    {
      mixer?: THREE.AnimationMixer;
      backupBones?: Float32Array;
      ikSolver?: { update: () => void };
      grantSolver?: { update: () => void };
    }
  >;
}

const _bindQuat = new THREE.Quaternion();
const _deltaQuat = new THREE.Quaternion();
const _deltaQuat2 = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
const _zForward = new THREE.Vector3(0, 0, 1);

/**
 * Drives calm procedural bind-pose state motions + curated .vmd motion-capture playback,
 * CCDIK leg/ankle solving, Grant constraints, natural morph blinking, and strict every-frame
 * closed-mouth morph clamping on MMD .pmx SkinnedMeshes (physics: false, zero Ammo WASM dependency!).
 */
export class MmdMotionManager {
  private readonly loader: MMDLoader;
  private helper: MMDAnimationHelper | null = null;
  private mesh: THREE.SkinnedMesh | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private bindPoseMap = new Map<string, BindBonePose>();
  private bindPoseArray: Float32Array | null = null;
  private rigProfile: PmxBindRigProfile | null = null;
  private grantBoneIndices: number[] = [];
  private skirtPelvisBone: THREE.Bone | null = null;
  private skirtChains: SkirtChainRig[] = [];
  private currentSkirtFlares: Float32Array = new Float32Array(0);
  private bindLeftThighDir = new THREE.Vector3(0, -1, 0);
  private bindRightThighDir = new THREE.Vector3(0, -1, 0);
  private bindLeftHipPelvisPos = new THREE.Vector3(0.88, -0.9, 0);
  private bindRightHipPelvisPos = new THREE.Vector3(-0.88, -0.9, 0);
  private lastMaxSkirtFlareDeg = 0;
  private actionCache = new Map<string, CachedClipMeta>();
  private loadingClips = new Map<string, Promise<THREE.AnimationClip | null>>();
  private currentAction: THREE.AnimationAction | null = null;
  private currentUrl: string | null = null;
  private currentMeta: CachedClipMeta | null = null;

  // Adaptive per-mesh bind-pose arm geometry (works seamlessly on both 38° A-pose and 0° T-pose PMX rigs!)
  private armDropLeftRad = 0.56;
  private armDropRightRad = 0.56;
  private leftElbowForwardAxis = new THREE.Vector3(-0.62, -0.78, 0).normalize();
  private rightElbowForwardAxis = new THREE.Vector3(-0.62, 0.78, 0).normalize();
  private typingOverlayWeight = 0;

  private desiredState: PetState = 'idle';
  private oneShotRelPath: string | null = null;
  private showcaseRelPath: string | null = null;
  private showcaseTimer: number | null = null;
  private lastShowcaseIdx = -1;
  private idleInteractCursor = 0;
  private vmdBaseUrl: string | null = 'http://127.0.0.1:19540/playmate-vmd';
  private hasLocalVmd = true;
  private customVmdUrl: string | null = null;
  private transitionToken = 0;
  private blinkMorphIndex = -1;
  private eyeConflictMorphIndices: number[] = [];
  private openMouthMorphIndices: number[] = [];

  private readonly onMixerFinished = (event: { action?: THREE.AnimationAction }) => {
    if (event.action && event.action === this.currentAction && this.oneShotRelPath !== null) {
      this.oneShotRelPath = null;
      void this.syncDesiredClip(false);
    }
  };

  constructor() {
    this.loader = new MMDLoader();
    this.preloadBuiltInVrmas();
  }

  private preloadBuiltInVrmas(): void {
    const urls = new Set<string>(Object.values(STATE_VMD_REL_PATHS));
    for (const url of urls) {
      if (/\.vrma(\?|$)/i.test(url)) {
        void sharedVrmaAssetCache.load(url);
      }
    }
  }

  public setVmdSourceConfig(hasLocalVmd: boolean, vmdBaseUrl: string | null): void {
    const prevHas = this.hasLocalVmd;
    const prevUrl = this.vmdBaseUrl;
    this.hasLocalVmd = hasLocalVmd;
    if (vmdBaseUrl) {
      this.vmdBaseUrl = vmdBaseUrl.replace(/\/+$/, '');
    }
    if (
      this.mesh &&
      (!this.currentAction || prevHas !== this.hasLocalVmd || prevUrl !== this.vmdBaseUrl)
    ) {
      void this.syncDesiredClip(this.currentAction === null);
    }
  }

  public setMesh(mesh: THREE.SkinnedMesh | null): void {
    if (this.mesh === mesh) return;

    this.clearCurrentMesh();
    this.mesh = mesh;

    if (mesh) {
      // 1. Capture pristine bind-pose bone transforms BEFORE any VMD, IK, or Grant solver runs
      mesh.pose();
      this.bindPoseMap.clear();
      const bones = mesh.skeleton?.bones ?? [];
      this.bindPoseArray = new Float32Array(bones.length * 7);
      for (let i = 0; i < bones.length; i++) {
        const b = bones[i];
        b.position.toArray(this.bindPoseArray, i * 7);
        b.quaternion.toArray(this.bindPoseArray, i * 7 + 3);
        if (!this.bindPoseMap.has(b.name)) {
          this.bindPoseMap.set(b.name, {
            index: i,
            pos: [b.position.x, b.position.y, b.position.z],
            quat: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
          });
        }
      }

      // Compute adaptive arm-drop angles, full VRMA->PMX A-pose-to-T-pose rig profile, & universal skirt anti-clip chains
      this.computeAdaptiveArmRig();
      this.rigProfile = buildPmxBindRigProfile(mesh);
      this.discoverSkirtChains(mesh);

      // 2. Record Grant target bone indices (e.g. 左足D, 右足D, 左ひざD, 右ひざD, 左肩P)
      this.grantBoneIndices = [];
      const mmdData = (
        mesh.geometry?.userData as { MMD?: { grants?: Array<{ index: number }> } } | undefined
      )?.MMD;
      if (mmdData?.grants) {
        const seen = new Set<number>();
        for (const g of mmdData.grants) {
          if (
            typeof g.index === 'number' &&
            g.index >= 0 &&
            g.index < bones.length &&
            !seen.has(g.index)
          ) {
            seen.add(g.index);
            this.grantBoneIndices.push(g.index);
          }
        }
      }

      // 3. Locate natural blink morph target (`まばたき` / `眨眼`), eye-smile morphs, and ALL open-mouth morphs
      this.blinkMorphIndex = -1;
      this.eyeConflictMorphIndices = [];
      this.openMouthMorphIndices = [];
      const dict = mesh.morphTargetDictionary;
      if (dict) {
        for (const candidate of ['まばたき', '眨眼', 'Blink', 'blink']) {
          if (typeof dict[candidate] === 'number') {
            this.blinkMorphIndex = dict[candidate];
            break;
          }
        }
        for (const eyeName of ['笑い', 'ウィンク', 'ウィンク右', 'ウィンク２', 'ウィンク２右', 'なごみ']) {
          if (typeof dict[eyeName] === 'number') {
            this.eyeConflictMorphIndices.push(dict[eyeName]);
          }
        }
        const seenMouth = new Set<number>();
        for (const [morphName, idx] of Object.entries(dict)) {
          if (typeof idx === 'number' && idx >= 0 && !seenMouth.has(idx)) {
            if (isPmxOpenMouthMorphName(morphName)) {
              seenMouth.add(idx);
              this.openMouthMorphIndices.push(idx);
            }
          }
        }
      }

      // 4. Initialize MMDAnimationHelper + AnimationMixer and seed `backupBones` with pristine bind pose
      this.helper = new MMDAnimationHelper({ sync: false });
      this.helper.add(mesh, { physics: false });
      // Keep IK off until a clip with real non-zero Foot-IK tracks becomes active!
      this.helper.enable('ik', false);

      const internalHelper = this.helper as unknown as InternalMmdHelper;
      const helperObj = internalHelper.objects.get(mesh);
      const mixer = new THREE.AnimationMixer(mesh);
      mixer.addEventListener('finished', this.onMixerFinished);
      if (helperObj) {
        helperObj.mixer = mixer;
        helperObj.backupBones = new Float32Array(this.bindPoseArray);
      }
      this.mixer = mixer;

      // Immediately enter the calm runtime state (NO unsolicited dance or wave loop on character switch!)
      this.oneShotRelPath = null;
      void this.syncDesiredClip(true);
    }
  }

  /**
   * Universal topological skirt-chain detector & anti-clip rig builder:
   * Automatically discovers radial skirt physics bone chains parented under `下半身` / `腰`
   * regardless of naming convention (`qz_0_*` on 流萤3.0, `HB_0_*` on 心海, `Q_0_*` on 纳西妲, `スカート_0_*` on 刻晴, `Skirt_*`, `裙*`).
   */
  private discoverSkirtChains(mesh: THREE.SkinnedMesh): void {
    this.skirtPelvisBone = null;
    this.skirtChains = [];
    this.currentSkirtFlares = new Float32Array(0);
    this.lastMaxSkirtFlareDeg = 0;
    if (!this.rigProfile) return;

    const bones = mesh.skeleton?.bones ?? [];
    const prof = this.rigProfile;
    const lowerIdx = prof.nameToIndex.get('下半身') ?? prof.nameToIndex.get('腰') ?? -1;
    const lHipIdx = prof.nameToIndex.get('左足') ?? -1;
    const lKneeIdx = prof.nameToIndex.get('左ひざ') ?? -1;
    const rHipIdx = prof.nameToIndex.get('右足') ?? -1;
    const rKneeIdx = prof.nameToIndex.get('右ひざ') ?? -1;
    if (lowerIdx < 0 || lHipIdx < 0 || lKneeIdx < 0 || rHipIdx < 0 || rKneeIdx < 0) return;

    const pelvisBone = bones[lowerIdx];
    this.skirtPelvisBone = pelvisBone;

    const pelvisWorldPos = prof.bindWorldPos[lowerIdx];
    const pelvisWorldQuatInv = prof.bindWorldQuat[lowerIdx].clone().invert();
    const toPelvisLocal = (worldPt: THREE.Vector3): THREE.Vector3 =>
      worldPt.clone().sub(pelvisWorldPos).applyQuaternion(pelvisWorldQuatInv);

    this.bindLeftHipPelvisPos = toPelvisLocal(prof.bindWorldPos[lHipIdx]);
    const lKneePelvis = toPelvisLocal(prof.bindWorldPos[lKneeIdx]);
    this.bindLeftThighDir.copy(lKneePelvis).sub(this.bindLeftHipPelvisPos).normalize();

    this.bindRightHipPelvisPos = toPelvisLocal(prof.bindWorldPos[rHipIdx]);
    const rKneePelvis = toPelvisLocal(prof.bindWorldPos[rKneeIdx]);
    this.bindRightThighDir.copy(rKneePelvis).sub(this.bindRightHipPelvisPos).normalize();

    // Pelvis radial center in pelvis-local XZ (midpoint of left & right hips)
    const centerXZ_X = (this.bindLeftHipPelvisPos.x + this.bindRightHipPelvisPos.x) * 0.5;
    const centerXZ_Z = (this.bindLeftHipPelvisPos.z + this.bindRightHipPelvisPos.z) * 0.5;

    // Build child adjacency list
    const childrenOf = new Map<number, number[]>();
    for (let i = 0; i < bones.length; i++) {
      const p = prof.parentIndices[i];
      if (p >= 0) {
        let arr = childrenOf.get(p);
        if (!arr) {
          arr = [];
          childrenOf.set(p, arr);
        }
        arr.push(i);
      }
    }

    const EXCLUDED_CORE_RE =
      /^(上半身|下半身|腰|センター|グルーブ|左足|右足|左ひざ|右ひざ|左足首|右足首)/i;
    const EXPLICIT_SKIRT_RE = /(skirt|スカート|裙|^qz_\d|^q_\d|^hb_\d|后摆|前摆|侧摆)/i;

    const candidateRoots: number[] = [];
    const directKids = childrenOf.get(lowerIdx) ?? [];
    for (const kIdx of directKids) {
      const bName = bones[kIdx].name;
      if (EXCLUDED_CORE_RE.test(bName) || bName.includes('足') || bName.includes('キャンセル')) {
        continue;
      }
      const grandKids = childrenOf.get(kIdx) ?? [];
      if (grandKids.length === 0 && !EXPLICIT_SKIRT_RE.test(bName)) continue;

      const rootPos = prof.bindWorldPos[kIdx];
      // Check if it has a downward-hanging child bone (drape chain) or explicit skirt name
      const hasDownwardChild = grandKids.some(
        (gk) => prof.bindWorldPos[gk].y < rootPos.y - 0.08
      );
      if (!hasDownwardChild && !EXPLICIT_SKIRT_RE.test(bName)) continue;

      const relLocal = toPelvisLocal(rootPos);
      const radDist = Math.hypot(relLocal.x - centerXZ_X, relLocal.z - centerXZ_Z);
      if (radDist < 0.18) continue;

      candidateRoots.push(kIdx);
    }

    for (const rootIdx of candidateRoots) {
      const chainNodes: SkirtChainNode[] = [];
      let curIdx: number | undefined = rootIdx;
      const visited = new Set<number>();
      while (curIdx !== undefined && !visited.has(curIdx) && chainNodes.length < 5) {
        visited.add(curIdx);
        const b = bones[curIdx];
        chainNodes.push({
          bone: b,
          index: curIdx,
          bindQuat: [
            prof.bindLocalQuat[curIdx * 4],
            prof.bindLocalQuat[curIdx * 4 + 1],
            prof.bindLocalQuat[curIdx * 4 + 2],
            prof.bindLocalQuat[curIdx * 4 + 3],
          ],
        });
        const kids: number[] = childrenOf.get(curIdx) ?? [];
        const curY: number = prof.bindWorldPos[curIdx].y;
        curIdx = kids.find((gk: number) => prof.bindWorldPos[gk].y < curY - 0.05);
      }

      const rootLocal = toPelvisLocal(prof.bindWorldPos[rootIdx]);
      const dx = rootLocal.x - centerXZ_X;
      const dz = rootLocal.z - centerXZ_Z;
      const len = Math.hypot(dx, dz) || 1;
      const rx = dx / len;
      const rz = dz / len;

      // Convert world/pelvis-local outward flare axis `(-rz, 0, +rx)` into the root bone's local space
      const worldFlareAxis = new THREE.Vector3(-rz, 0, rx)
        .applyQuaternion(prof.bindWorldQuat[lowerIdx])
        .normalize();
      const boneLocalFlareAxis = worldFlareAxis
        .clone()
        .applyQuaternion(prof.bindWorldQuat[rootIdx].clone().invert())
        .normalize();

      // Smooth overlapping left/right thigh sector weights so center-front/back pleats lift cohesively with either leg!
      const leftWeight = THREE.MathUtils.clamp((rx + 0.62) / 1.15, 0, 1);
      const rightWeight = THREE.MathUtils.clamp((-rx + 0.62) / 1.15, 0, 1);

      this.skirtChains.push({
        nodes: chainNodes,
        rootPelvisPos: rootLocal,
        radialX: rx,
        radialZ: rz,
        flareAxis: boneLocalFlareAxis,
        leftWeight,
        rightWeight,
      });
    }

    this.currentSkirtFlares = new Float32Array(this.skirtChains.length);
  }

  public getSkirtDiagnostics(): { skirtChainsCount: number; maxSkirtFlareDeg: number } {
    return {
      skirtChainsCount: this.skirtChains.length,
      maxSkirtFlareDeg: Number(this.lastMaxSkirtFlareDeg.toFixed(1)),
    };
  }

  /**
   * Per-frame Kinematic Skirt Anti-Clip Solver (`physics: false` safe):
   * Measures live 3D left & right thigh swing (`左足 -> 左ひざ`, `右足 -> 右ひざ`) in `下半身` space
   * and flares the corresponding radial skirt chains (`qz_0..3`, `スカート_0..3`, `HB_0..3`, `Q_0..3`)
   * smoothly outward over the thigh capsule so bare thighs NEVER poke through the skirt!
   */
  private applyKinematicSkirtAntiClip(dt: number, boneMap: Map<string, THREE.Bone> | null): void {
    if (!this.mesh || !this.skirtPelvisBone || this.skirtChains.length === 0 || !boneMap) return;

    const lHip = boneMap.get('左足');
    const lKnee = boneMap.get('左ひざ');
    const rHip = boneMap.get('右足');
    const rKnee = boneMap.get('右ひざ');
    if (!lHip || !lKnee || !rHip || !rKnee) return;

    this.mesh.updateMatrixWorld(true);
    const pelvis = this.skirtPelvisBone;

    const pHipL = pelvis.worldToLocal(lHip.getWorldPosition(new THREE.Vector3()));
    const pKneeL = pelvis.worldToLocal(lKnee.getWorldPosition(new THREE.Vector3()));
    const liveDirL = pKneeL.sub(pHipL).normalize();

    const pHipR = pelvis.worldToLocal(rHip.getWorldPosition(new THREE.Vector3()));
    const pKneeR = pelvis.worldToLocal(rKnee.getWorldPosition(new THREE.Vector3()));
    const liveDirR = pKneeR.sub(pHipR).normalize();

    // Horizontal swing vectors `(dx, dz)` relative to bind-pose thigh directions in pelvis space
    const dLx = liveDirL.x - this.bindLeftThighDir.x;
    const dLz = liveDirL.z - this.bindLeftThighDir.z;
    const dRx = liveDirR.x - this.bindRightThighDir.x;
    const dRz = liveDirR.z - this.bindRightThighDir.z;

    // Also detect deep knee/hip lift (`liveDir.y > bindDir.y + 0.04`, e.g. squat / high kick)
    const liftL = Math.max(0, liveDirL.y - this.bindLeftThighDir.y);
    const liftR = Math.max(0, liveDirR.y - this.bindRightThighDir.y);

    const smoothAlpha = 1 - Math.exp(-dt * 22.0);
    let maxDeg = 0;

    for (let ci = 0; ci < this.skirtChains.length; ci++) {
      const chain = this.skirtChains[ci];
      const { radialX: rx, radialZ: rz, leftWeight: wL, rightWeight: wR } = chain;

      const projL = Math.max(0, dLx * rx + dLz * rz) + liftL * Math.max(0, rz) * 0.35;
      const projR = Math.max(0, dRx * rx + dRz * rz) + liftR * Math.max(0, rz) * 0.35;
      const effProj = Math.max(wL * projL, wR * projR);

      // Convert horizontal directional swing `sin(alpha)` to angle `alpha`, capped modestly at ~35° root (~39° hem)
      // so thighs NEVER poke through the skirt AND wide dance stances NEVER flip the skirt upward!
      let targetFlareRad = 0;
      if (effProj > 0.035) {
        const swingAngle = Math.asin(Math.min(0.92, effProj));
        targetFlareRad = Math.min(0.62, (swingAngle - 0.035) * 1.18 + 0.07);
      }

      // Instant push-out when thigh swings outward (never lag behind the thigh!), smooth settle when returning
      const cur = this.currentSkirtFlares[ci];
      const nextFlare =
        targetFlareRad >= cur
          ? THREE.MathUtils.lerp(cur, targetFlareRad, Math.min(1, smoothAlpha * 1.8))
          : THREE.MathUtils.lerp(cur, targetFlareRad, smoothAlpha);
      this.currentSkirtFlares[ci] = nextFlare;

      const deg = (nextFlare * 180) / Math.PI;
      if (deg > maxDeg) maxDeg = deg;

      // Apply root flare + modest cloth-drape cascade (row 0: 84%, row 1: 22%, row 2: 8% -> max ~39° total)
      const rowWeights = [0.84, 0.22, 0.08, 0.0, 0.0];
      for (let ni = 0; ni < chain.nodes.length; ni++) {
        const node = chain.nodes[ni];
        const wRow = rowWeights[ni] ?? 0;
        _bindQuat.fromArray(node.bindQuat);
        if (nextFlare > 0.002 && wRow > 0) {
          _deltaQuat.setFromAxisAngle(chain.flareAxis, nextFlare * wRow);
          _bindQuat.multiply(_deltaQuat);
        }
        node.bone.quaternion.copy(_bindQuat);
      }
    }

    this.lastMaxSkirtFlareDeg = maxDeg;
  }

  private computeAdaptiveArmRig(): void {
    const lElbow = this.bindPoseMap.get('左ひじ');
    const rElbow = this.bindPoseMap.get('右ひじ');
    const lWrist = this.bindPoseMap.get('左手首');
    const rWrist = this.bindPoseMap.get('右手首');

    // Target relaxed natural rest angle ~70.5° (1.23 rad) below horizontal
    const targetRestBelowHoriz = 1.23;
    if (lElbow) {
      const bindAngle = Math.atan2(
        Math.max(0, -lElbow.pos[1]),
        Math.max(0.05, Math.abs(lElbow.pos[0]))
      );
      this.armDropLeftRad = THREE.MathUtils.clamp(targetRestBelowHoriz - bindAngle, 0.20, 1.25);
    } else {
      this.armDropLeftRad = 0.56;
    }

    if (rElbow) {
      const bindAngle = Math.atan2(
        Math.max(0, -rElbow.pos[1]),
        Math.max(0.05, Math.abs(rElbow.pos[0]))
      );
      this.armDropRightRad = THREE.MathUtils.clamp(targetRestBelowHoriz - bindAngle, 0.20, 1.25);
    } else {
      this.armDropRightRad = 0.56;
    }

    if (lWrist) {
      const dir = new THREE.Vector3(lWrist.pos[0], lWrist.pos[1], lWrist.pos[2]);
      if (dir.lengthSq() > 1e-4) {
        dir.normalize();
        const axis = new THREE.Vector3().crossVectors(dir, _zForward);
        if (axis.lengthSq() > 1e-4) {
          this.leftElbowForwardAxis.copy(axis.normalize());
        }
      }
    } else {
      this.leftElbowForwardAxis.set(-0.62, -0.78, 0).normalize();
    }

    if (rWrist) {
      const dir = new THREE.Vector3(rWrist.pos[0], rWrist.pos[1], rWrist.pos[2]);
      if (dir.lengthSq() > 1e-4) {
        dir.normalize();
        const axis = new THREE.Vector3().crossVectors(dir, _zForward);
        if (axis.lengthSq() > 1e-4) {
          this.rightElbowForwardAxis.copy(axis.normalize());
        }
      }
    } else {
      this.rightElbowForwardAxis.set(-0.62, 0.78, 0).normalize();
    }
  }

  public setState(state: PetState): void {
    const sameState = this.desiredState === state;
    this.desiredState = state;
    const hadOneShot = this.oneShotRelPath !== null || this.showcaseRelPath !== null;
    this.oneShotRelPath = null;
    this.clearShowcaseTimer();

    if (this.customVmdUrl) return;

    if (sameState && !hadOneShot && this.currentAction !== null) {
      if (state === 'celebrate' || state === 'waiting_input') {
        this.currentAction.time = 0;
      }
      return;
    }

    void this.syncDesiredClip(false);
  }

  private clearShowcaseTimer(): void {
    this.showcaseRelPath = null;
    if (this.showcaseTimer !== null) {
      window.clearTimeout(this.showcaseTimer);
      this.showcaseTimer = null;
    }
  }

  public triggerIdleInteraction(): void {
    if (!this.mesh || this.customVmdUrl || this.desiredState !== 'idle') return;
    this.clearShowcaseTimer();
    const rel = IDLE_INTERACT_REL_PATHS[this.idleInteractCursor % IDLE_INTERACT_REL_PATHS.length];
    this.idleInteractCursor++;
    this.oneShotRelPath = rel;
    void this.syncDesiredClip(false, true);
  }

  /**
   * Triggers a ~6s random motion showcase from the `.vrma` + `.vmd` pool (guaranteed different
   * from the previous pick), then smoothly returns to calm `idle`.
   */
  public triggerRandomShowcase(): { label: string; url: string } | null {
    if (!this.mesh) return null;
    this.clearShowcaseTimer();
    this.oneShotRelPath = null;

    let idx = Math.floor(Math.random() * RANDOM_SHOWCASE_POOL.length);
    if (RANDOM_SHOWCASE_POOL.length > 1 && idx === this.lastShowcaseIdx) {
      idx = (idx + 1 + Math.floor(Math.random() * (RANDOM_SHOWCASE_POOL.length - 1))) % RANDOM_SHOWCASE_POOL.length;
    }
    this.lastShowcaseIdx = idx;

    const chosen = RANDOM_SHOWCASE_POOL[idx];
    this.showcaseRelPath = chosen.relOrUrl;
    void this.syncDesiredClip(false, true);

    this.showcaseTimer = window.setTimeout(() => {
      this.showcaseTimer = null;
      this.showcaseRelPath = null;
      void this.syncDesiredClip(false);
    }, 6000);

    return {
      label: chosen.label,
      url: this.encodeVmdUrl(chosen.relOrUrl) ?? chosen.relOrUrl,
    };
  }

  public setCustomMotionUrl(url: string | null): void {
    const clean =
      url && /\.(vmd|vrma)(\?|#|$)/i.test(url.trim()) ? url.trim() : null;
    if (this.customVmdUrl === clean) return;
    this.customVmdUrl = clean;
    this.oneShotRelPath = null;
    this.clearShowcaseTimer();
    if (this.mesh) {
      void this.syncDesiredClip(false);
    }
  }

  public getActiveVmdUrl(): string | null {
    return this.currentUrl;
  }

  public isPlayingVmd(): boolean {
    return this.currentAction !== null && this.mixer !== null;
  }

  public getMaxOpenMouthWeight(): number {
    const influences = this.mesh?.morphTargetInfluences;
    if (!influences || this.openMouthMorphIndices.length === 0) return 0;
    let maxW = 0;
    for (let i = 0; i < this.openMouthMorphIndices.length; i++) {
      const w = influences[this.openMouthMorphIndices[i]] ?? 0;
      if (w > maxW) maxW = w;
    }
    return maxW;
  }

  private encodeVmdUrl(relPath: string): string | null {
    if (relPath.startsWith(PROCEDURAL_PREFIX)) {
      return relPath;
    }
    if (
      relPath.startsWith('./') ||
      relPath.startsWith('/') ||
      /^https?:\/\//i.test(relPath) ||
      /^file:\/\//i.test(relPath)
    ) {
      return relPath;
    }
    if (!this.hasLocalVmd || !this.vmdBaseUrl) {
      const builtinUrl = BUILTIN_VMD_FALLBACK_BY_REL[relPath];
      if (builtinUrl) {
        return encodeURI(builtinUrl);
      }
      return `${PROCEDURAL_PREFIX}${this.desiredState}`;
    }
    const encodedRel = relPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${this.vmdBaseUrl}/${encodedRel}`;
  }

  private resolveTargetVmd(): { url: string | null; oneShot: boolean } {
    if (this.customVmdUrl) {
      return { url: this.customVmdUrl, oneShot: false };
    }
    if (this.showcaseRelPath) {
      return { url: this.encodeVmdUrl(this.showcaseRelPath), oneShot: false };
    }
    if (this.oneShotRelPath && this.desiredState === 'idle') {
      const encoded = this.encodeVmdUrl(this.oneShotRelPath);
      if (encoded && !encoded.startsWith(PROCEDURAL_PREFIX)) {
        return { url: encoded, oneShot: true };
      }
    }
    return { url: this.encodeVmdUrl(STATE_VMD_REL_PATHS[this.desiredState]), oneShot: false };
  }

  /**
   * Builds a seamless, grounded, pure-bind-pose procedural `THREE.AnimationClip` for PMX states
   * so `idle`, `thinking`, `working`, and `subagents` (plus VMD fallbacks) cross-fade silkily
   * through `this.mixer` with ZERO dancing, ZERO hip-swaying, and 100% planted feet.
   */
  private buildProceduralStateClip(stateName: string): THREE.AnimationClip {
    const state = (stateName.replace(PROCEDURAL_PREFIX, '') || 'idle') as PetState;
    const duration =
      state === 'working'
        ? 3.2
        : state === 'thinking'
          ? 4.8
          : state === 'subagents'
            ? 5.2
            : state === 'celebrate'
              ? 2.4
              : state === 'waiting_input'
                ? 2.8
                : 5.6;
    const steps = 32;
    const times: number[] = [];
    for (let s = 0; s <= steps; s++) {
      times.push((s / steps) * duration);
    }

    const quatTracks = new Map<string, number[]>();
    const ensureQuatArr = (boneName: string): number[] | null => {
      if (!this.bindPoseMap.has(boneName)) return null;
      let arr = quatTracks.get(boneName);
      if (!arr) {
        arr = [];
        quatTracks.set(boneName, arr);
      }
      return arr;
    };

    const pushEulerBone = (boneName: string, rx: number, ry: number, rz: number) => {
      const bind = this.bindPoseMap.get(boneName);
      const arr = ensureQuatArr(boneName);
      if (!bind || !arr) return;
      _bindQuat.fromArray(bind.quat);
      _euler.set(rx, ry, rz, 'XYZ');
      _deltaQuat.setFromEuler(_euler);
      _bindQuat.multiply(_deltaQuat);
      arr.push(_bindQuat.x, _bindQuat.y, _bindQuat.z, _bindQuat.w);
    };

    const pushAxisBone = (
      boneName: string,
      axis: THREE.Vector3,
      angleRad: number,
      extraRx = 0,
      extraRy = 0,
      extraRz = 0
    ) => {
      const bind = this.bindPoseMap.get(boneName);
      const arr = ensureQuatArr(boneName);
      if (!bind || !arr) return;
      _bindQuat.fromArray(bind.quat);
      _deltaQuat.setFromAxisAngle(axis, angleRad);
      if (extraRx !== 0 || extraRy !== 0 || extraRz !== 0) {
        _euler.set(extraRx, extraRy, extraRz, 'XYZ');
        _deltaQuat2.setFromEuler(_euler);
        _deltaQuat.multiply(_deltaQuat2);
      }
      _bindQuat.multiply(_deltaQuat);
      arr.push(_bindQuat.x, _bindQuat.y, _bindQuat.z, _bindQuat.w);
    };

    const dropL = this.armDropLeftRad;
    const dropR = this.armDropRightRad;

    for (let s = 0; s <= steps; s++) {
      // Exact periodic phase [0 .. 2π] so frame 0 and frame `steps` match identically (zero seam!)
      const p = (s / steps) * Math.PI * 2;
      const sin1 = Math.sin(p);
      const cos1 = Math.cos(p);
      const sin2 = Math.sin(p * 2);
      const sin4 = Math.sin(p * 4);
      const sin6 = Math.sin(p * 6);

      if (state === 'idle') {
        // Calm, poised, quiet standing breathing stance:
        // Arms gently lowered to relaxed rest at her sides, soft chest/neck breathing, zero dancing!
        pushEulerBone('上半身', 0.012 + sin1 * 0.014, sin1 * 0.006, 0);
        pushEulerBone('上半身2', 0.008 + sin1 * 0.012, 0, 0);
        pushEulerBone('首', -0.008 - sin1 * 0.008, sin1 * 0.012, cos1 * 0.008);
        pushEulerBone('頭', -0.006 - sin1 * 0.010, sin1 * 0.016, cos1 * 0.014);

        pushEulerBone('左肩', 0, 0, -0.04 + sin1 * 0.008);
        pushEulerBone('右肩', 0, 0, 0.04 - sin1 * 0.008);
        pushEulerBone('左腕', 0.045 + sin1 * 0.010, -0.04, -dropL + sin1 * 0.012);
        pushEulerBone('右腕', 0.045 + sin1 * 0.010, 0.04, dropR - sin1 * 0.012);
        pushAxisBone('左ひじ', this.leftElbowForwardAxis, 0.18 + sin1 * 0.015);
        pushAxisBone('右ひじ', this.rightElbowForwardAxis, 0.18 + sin1 * 0.015);
        pushEulerBone('左手首', 0, 0, -0.05);
        pushEulerBone('右手首', 0, 0, 0.05);
      } else if (state === 'thinking') {
        // Calm, composed head-tilt + right hand gently poised in quiet pondering (no sleeve clipping!)
        pushEulerBone('上半身', 0.018 + sin1 * 0.010, 0.022, 0.018);
        pushEulerBone('上半身2', 0.014 + sin1 * 0.010, 0.018, 0.018);
        pushEulerBone('首', 0.032, -0.042 + sin1 * 0.018, 0.068 + cos1 * 0.012);
        pushEulerBone('頭', 0.042 + sin2 * 0.012, -0.048 + sin1 * 0.022, 0.115 + cos1 * 0.016);

        // Left arm calm at side
        pushEulerBone('左肩', 0, 0, -0.04);
        pushEulerBone('左腕', 0.05, -0.04, -dropL + sin1 * 0.010);
        pushAxisBone('左ひじ', this.leftElbowForwardAxis, 0.20);

        // Right forearm raised gently & tidily in front of upper chest/chin without crossing sleeve awkwardly
        pushEulerBone('右肩', 0.02, 0, 0.03);
        pushEulerBone('右腕', 0.10 + sin1 * 0.012, 0.22, dropR * 0.98);
        pushAxisBone('右ひじ', this.rightElbowForwardAxis, 1.48 + sin2 * 0.022);
        pushEulerBone('右手首', -0.08, 0.10, 0.08 + sin2 * 0.020);
      } else if (state === 'working') {
        // Composed focused downward gaze + gentle symmetric typing hand motion over the translucent holo grid
        pushEulerBone('上半身', 0.048 + sin2 * 0.008, 0, 0);
        pushEulerBone('上半身2', 0.042 + sin2 * 0.008, sin1 * 0.012, 0);
        pushEulerBone('首', 0.078, sin1 * 0.038, 0);
        pushEulerBone('頭', 0.110 + cos1 * 0.015, sin1 * 0.055, 0);

        pushEulerBone('左肩', 0.02, 0, -0.04);
        pushEulerBone('右肩', 0.02, 0, 0.04);
        pushEulerBone('左腕', 0.14, -0.18, -dropL * 1.02);
        pushEulerBone('右腕', 0.14, 0.18, dropR * 1.02);

        const tapL = Math.sin(p * 6);
        const tapR = Math.sin(p * 6 + Math.PI);
        pushAxisBone('左ひじ', this.leftElbowForwardAxis, 1.18 + tapL * 0.035);
        pushAxisBone('右ひじ', this.rightElbowForwardAxis, 1.18 + tapR * 0.035);
        pushEulerBone('左手首', 0.08 + tapL * 0.065, -0.10, -0.06);
        pushEulerBone('右手首', 0.08 + tapR * 0.065, 0.10, 0.06);

        for (let fi = 0; fi < LEFT_TYPING_FINGERS.length; fi++) {
          const wave = Math.sin(p * 6 + fi * 0.9) * 0.12;
          pushEulerBone(LEFT_TYPING_FINGERS[fi], 0, 0, -0.22 - wave);
        }
        for (let fi = 0; fi < RIGHT_TYPING_FINGERS.length; fi++) {
          const wave = Math.sin(p * 6 + fi * 0.9 + 1.6) * 0.12;
          pushEulerBone(RIGHT_TYPING_FINGERS[fi], 0, 0, 0.22 + wave);
        }
      } else if (state === 'subagents') {
        // Composed gentle look-around tracking the orbiting star-bullets
        pushEulerBone('上半身', 0.014 + sin2 * 0.010, sin1 * 0.045, 0);
        pushEulerBone('上半身2', 0.012 + sin2 * 0.010, sin1 * 0.055, cos1 * 0.012);
        pushEulerBone('首', -0.020 + sin2 * 0.022, sin1 * 0.11, cos1 * 0.025);
        pushEulerBone('頭', -0.025 + sin2 * 0.028, sin1 * 0.16, cos1 * 0.035);

        pushEulerBone('左肩', 0, 0, -0.03);
        pushEulerBone('右肩', 0, 0, 0.03);
        pushEulerBone('左腕', 0.08 + sin2 * 0.015, -0.08, -dropL * 0.95);
        pushEulerBone('右腕', 0.08 + sin2 * 0.015, 0.08, dropR * 0.95);
        pushAxisBone('左ひじ', this.leftElbowForwardAxis, 0.32 + sin2 * 0.025);
        pushAxisBone('右ひじ', this.rightElbowForwardAxis, 0.32 - sin2 * 0.025);
      } else if (state === 'waiting_input') {
        // Polite standing right-hand greeting wave (procedural fallback when local VMD absent)
        pushEulerBone('上半身', 0.025, -0.03, -0.02);
        pushEulerBone('首', -0.02, 0.03, 0.04 + sin2 * 0.02);
        pushEulerBone('頭', -0.03, 0.04, 0.06 + sin2 * 0.025);

        pushEulerBone('左腕', 0.05, -0.04, -dropL);
        pushAxisBone('左ひじ', this.leftElbowForwardAxis, 0.20);

        pushEulerBone('右肩', 0.04, 0, -0.05);
        pushEulerBone('右腕', -0.32, 0.18, dropR * 0.45);
        pushAxisBone('右ひじ', this.rightElbowForwardAxis, 1.92, 0, 0, sin4 * 0.22);
        pushEulerBone('右手首', 0, 0, sin4 * 0.14);
      } else if (state === 'error') {
        // Subdued sad/troubled head-drop (procedural fallback when local VMD absent)
        pushEulerBone('上半身', 0.085 + sin1 * 0.012, 0, 0);
        pushEulerBone('上半身2', 0.075 + sin1 * 0.012, 0, 0);
        pushEulerBone('首', 0.12, sin1 * 0.025, 0.03);
        pushEulerBone('頭', 0.16 + sin2 * 0.015, sin1 * 0.035, 0.04);

        pushEulerBone('左肩', 0.05, 0, -0.06);
        pushEulerBone('右肩', 0.05, 0, 0.06);
        pushEulerBone('左腕', 0.10, -0.10, -dropL * 1.04);
        pushEulerBone('右腕', 0.10, 0.10, dropR * 1.04);
        pushAxisBone('左ひじ', this.leftElbowForwardAxis, 0.34);
        pushAxisBone('右ひじ', this.rightElbowForwardAxis, 0.34);
      } else {
        // Joyful celebration double-hand wave (procedural fallback when local VMD absent)
        pushEulerBone('上半身', -0.02 + Math.abs(sin2) * 0.02, sin2 * 0.04, sin2 * 0.03);
        pushEulerBone('首', -0.04, sin2 * 0.04, sin2 * 0.05);
        pushEulerBone('頭', -0.05, sin2 * 0.05, sin2 * 0.07);

        pushEulerBone('左腕', -0.28, -0.15, -dropL * 0.38);
        pushEulerBone('右腕', -0.28, 0.15, dropR * 0.38);
        pushAxisBone('左ひじ', this.leftElbowForwardAxis, 1.85, 0, 0, -sin6 * 0.18);
        pushAxisBone('右ひじ', this.rightElbowForwardAxis, 1.85, 0, 0, sin6 * 0.18);
      }
    }

    const tracks: THREE.KeyframeTrack[] = [];
    for (const [boneName, values] of quatTracks.entries()) {
      tracks.push(
        new THREE.QuaternionKeyframeTrack(`.bones[${boneName}].quaternion`, times, values)
      );
    }

    return new THREE.AnimationClip(stateName, duration, tracks);
  }

  /**
   * Restores all skeleton bones on `mesh` to pure bind pose, executes `fn()`,
   * and restores the previous live skeleton transforms afterward.
   *
   * CRITICAL FIX for `three-stdlib` MMDLoader.js:891 (`AnimationBuilder.buildSkeletalAnimation`),
   * which reads `mesh.skeleton.getBoneByName(key).position` at build time as `basePosition` —
   * without this guard, loading a VMD asynchronously while another VMD is playing permanently
   * bakes live `センター` / `左足ＩＫ` / `右足ＩＫ` offsets into the built clip!
   */
  private withPristineBindPose<T>(mesh: THREE.SkinnedMesh, fn: () => T): T {
    const bones = mesh.skeleton?.bones ?? [];
    const saved = new Float32Array(bones.length * 7);
    for (let i = 0; i < bones.length; i++) {
      bones[i].position.toArray(saved, i * 7);
      bones[i].quaternion.toArray(saved, i * 7 + 3);
      if (this.bindPoseArray && this.bindPoseArray.length === bones.length * 7) {
        bones[i].position.fromArray(this.bindPoseArray, i * 7);
        bones[i].quaternion.fromArray(this.bindPoseArray, i * 7 + 3);
      }
    }
    try {
      return fn();
    } finally {
      for (let i = 0; i < bones.length; i++) {
        bones[i].position.fromArray(saved, i * 7);
        bones[i].quaternion.fromArray(saved, i * 7 + 3);
      }
    }
  }

  private loadClipForMesh(url: string, mesh: THREE.SkinnedMesh): Promise<THREE.AnimationClip | null> {
    if (url.startsWith(PROCEDURAL_PREFIX)) {
      return Promise.resolve(this.buildProceduralStateClip(url));
    }

    // Retarget 60-FPS `.vrma` motion-capture clip directly onto this `.pmx` skeleton!
    if (/\.vrma(\?|#|$)/i.test(url)) {
      const profile = this.rigProfile;
      if (!profile) return Promise.resolve(null);
      return sharedVrmaAssetCache.load(url).then((vrma) => {
        if (!vrma || this.mesh !== mesh || !this.rigProfile) return null;
        return buildPmxClipFromVrmAnimation(vrma, this.rigProfile, url);
      });
    }

    const existing = this.loadingClips.get(url);
    if (existing) return existing;

    const internalLoader = this.loader as unknown as InternalMmdLoader;

    const promise = new Promise<THREE.AnimationClip | null>((resolve) => {
      let settled = false;
      const finish = (val: THREE.AnimationClip | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (!val) {
          this.loadingClips.delete(url);
        }
        resolve(val);
      };
      const timer = window.setTimeout(() => {
        console.warn('[KemiHolo] Timed out loading .vmd clip, using procedural fallback:', url);
        finish(null);
      }, 1100);

      internalLoader.loadVMD(
        url,
        (vmd) => {
          try {
            if (this.mesh !== mesh) {
              finish(null);
              return;
            }
            const clip = this.withPristineBindPose(mesh, () =>
              internalLoader.animationBuilder.build(vmd, mesh)
            );
            finish(clip instanceof THREE.AnimationClip ? clip : null);
          } catch (buildErr) {
            console.warn('[KemiHolo] Failed to build .vmd clip:', url, buildErr);
            finish(null);
          }
        },
        undefined,
        (err) => {
          console.warn('[KemiHolo] Failed to load .vmd clip:', url, err);
          finish(null);
        }
      );
    });

    this.loadingClips.set(url, promise);
    return promise;
  }

  /**
   * 1. Accurately distinguishes true Foot-IK VMDs (`ikPosDelta > 0.015` or `ikQuatDelta > 0.002`)
   *    from FK-leg / procedural clips that omit active `左足ＩＫ`/`右足ＩＫ` motion.
   * 2. Strips any embedded open-mouth `.morphTargetInfluences[idx]` tracks at clip build time
   *    in addition to our mandatory every-frame post-update mouth clamp!
   * 3. Appends bind-pose rest tracks for any core bone (including FK leg seeds) omitted by the clip
   *    so cross-fades never leave stale hip, waist, thigh, or finger twists.
   */
  private normalizeClipForMesh(
    rawClip: THREE.AnimationClip,
    url: string
  ): {
    clip: THREE.AnimationClip;
    hasFootIK: boolean;
    hasMorphTracks: boolean;
    animatedBoneNames: Set<string>;
  } {
    const posBones = new Set<string>();
    const quatBones = new Set<string>();
    const animatedBoneNames = new Set<string>();
    const openMouthIdxSet = new Set<number>(this.openMouthMorphIndices);
    const openMouthNameSet = new Set<string>();
    if (this.mesh?.morphTargetDictionary) {
      for (const [mName, mIdx] of Object.entries(this.mesh.morphTargetDictionary)) {
        if (openMouthIdxSet.has(mIdx)) {
          openMouthNameSet.add(mName);
        }
      }
    }

    let hasMorphTracks = false;
    let maxIkPosDelta = 0;
    let maxIkQuatDelta = 0;
    let maxFkLegQuatDelta = 0;
    const filteredTracks: THREE.KeyframeTrack[] = [];

    for (const track of rawClip.tracks) {
      if (track.name.startsWith('.morphTargetInfluences[')) {
        const morphMatch = /^\.morphTargetInfluences\[([^\]]+)\]$/.exec(track.name);
        const key = morphMatch ? morphMatch[1] : '';
        const asNum = Number(key);
        if (
          (Number.isInteger(asNum) && openMouthIdxSet.has(asNum)) ||
          openMouthNameSet.has(key) ||
          isPmxOpenMouthMorphName(key)
        ) {
          // Drop open-mouth morph tracks completely!
          continue;
        }
        hasMorphTracks = true;
        filteredTracks.push(track);
        continue;
      }

      filteredTracks.push(track);
      const m = /^\.bones\[([^\]]+)\]\.(position|quaternion)$/.exec(track.name);
      if (!m) continue;
      const boneName = m[1];
      const prop = m[2];
      animatedBoneNames.add(boneName);
      if (prop === 'position') posBones.add(boneName);
      else quatBones.add(boneName);

      const bind = this.bindPoseMap.get(boneName);
      if (!bind) continue;

      if ((boneName === '左足ＩＫ' || boneName === '右足ＩＫ') && prop === 'position') {
        const vals = track.values;
        for (let i = 0; i < vals.length; i += 3) {
          const d = Math.hypot(
            vals[i] - bind.pos[0],
            vals[i + 1] - bind.pos[1],
            vals[i + 2] - bind.pos[2]
          );
          if (d > maxIkPosDelta) maxIkPosDelta = d;
        }
      } else if ((boneName === '左足ＩＫ' || boneName === '右足ＩＫ') && prop === 'quaternion') {
        const vals = track.values;
        for (let i = 0; i < vals.length; i += 4) {
          const dot = Math.abs(
            vals[i] * bind.quat[0] +
              vals[i + 1] * bind.quat[1] +
              vals[i + 2] * bind.quat[2] +
              vals[i + 3] * bind.quat[3]
          );
          const d = 1 - Math.min(1, dot);
          if (d > maxIkQuatDelta) maxIkQuatDelta = d;
        }
      } else if (
        (boneName === '左足' || boneName === '右足' || boneName === '左ひざ' || boneName === '右ひざ') &&
        prop === 'quaternion'
      ) {
        const vals = track.values;
        for (let i = 0; i < vals.length; i += 4) {
          const dot = Math.abs(
            vals[i] * bind.quat[0] +
              vals[i + 1] * bind.quat[1] +
              vals[i + 2] * bind.quat[2] +
              vals[i + 3] * bind.quat[3]
          );
          const d = 1 - Math.min(1, dot);
          if (d > maxFkLegQuatDelta) maxFkLegQuatDelta = d;
        }
      }
    }

    const isVrmaClip = /\.vrma(\?|#|$)/i.test(url);
    const hasIkTracks =
      posBones.has('左足ＩＫ') ||
      quatBones.has('左足ＩＫ') ||
      posBones.has('右足ＩＫ') ||
      quatBones.has('右足ＩＫ');
    const ikActuallyMoves = maxIkPosDelta > 0.015 || maxIkQuatDelta > 0.002;
    const fkLegsMove = maxFkLegQuatDelta > 0.015;
    const hasFootIK = !isVrmaClip && (ikActuallyMoves || (hasIkTracks && !fkLegsMove));

    const dur = Math.max(0.1, rawClip.duration > 0 ? rawClip.duration : 1.0);
    const times = [0, dur];
    const extraTracks: THREE.KeyframeTrack[] = [];

    for (const boneName of CORE_RESET_BONES) {
      const bind = this.bindPoseMap.get(boneName);
      if (!bind) continue;
      if (!posBones.has(boneName)) {
        const [px, py, pz] = bind.pos;
        extraTracks.push(
          new THREE.VectorKeyframeTrack(
            `.bones[${boneName}].position`,
            times,
            [px, py, pz, px, py, pz]
          )
        );
      }
      if (!quatBones.has(boneName)) {
        const [qx, qy, qz, qw] = bind.quat;
        extraTracks.push(
          new THREE.QuaternionKeyframeTrack(
            `.bones[${boneName}].quaternion`,
            times,
            [qx, qy, qz, qw, qx, qy, qz, qw]
          )
        );
      }
    }

    const normalized = new THREE.AnimationClip(
      url,
      dur,
      extraTracks.length > 0 ? [...filteredTracks, ...extraTracks] : filteredTracks
    );
    return { clip: normalized, hasFootIK, hasMorphTracks, animatedBoneNames };
  }

  /**
   * Restores pre-IK, pre-Grant mixer bone state and pins non-animated Grant target bones
   * (`左足D`, `右足D`, `左ひざD`, `右ひざD`, etc.) back to bind pose so `PropertyMixer` and
   * `GrantSolver` (`bone.quaternion.multiply`) never compound across frames or state switches!
   */
  private scrubGrantBonesToBind(mesh: THREE.SkinnedMesh, animatedBones?: Set<string>): void {
    if (!this.bindPoseArray || !this.helper) return;
    const bones = mesh.skeleton?.bones ?? [];
    if (this.bindPoseArray.length !== bones.length * 7) return;

    const internalHelper = this.helper as unknown as InternalMmdHelper;
    const helperObj = internalHelper.objects.get(mesh);
    const backup = helperObj?.backupBones;

    for (const idx of this.grantBoneIndices) {
      const bone = bones[idx];
      if (!bone || animatedBones?.has(bone.name)) continue;
      const base = idx * 7;
      bone.position.fromArray(this.bindPoseArray, base);
      bone.quaternion.fromArray(this.bindPoseArray, base + 3);
      if (backup && backup.length === this.bindPoseArray.length) {
        for (let k = 0; k < 7; k++) {
          backup[base + k] = this.bindPoseArray[base + k];
        }
      }
    }
  }

  private async syncDesiredClip(immediate: boolean, forceReplay = false): Promise<void> {
    if (!this.mesh || !this.mixer) return;
    const { url: targetUrl, oneShot } = this.resolveTargetVmd();
    if (!targetUrl) return;
    if (!forceReplay && this.currentUrl === targetUrl && this.currentAction) {
      this.currentAction.setLoop(
        oneShot ? THREE.LoopOnce : THREE.LoopRepeat,
        oneShot ? 1 : Infinity
      );
      this.currentAction.clampWhenFinished = oneShot;
      return;
    }

    const token = ++this.transitionToken;
    const meshRef = this.mesh;
    const mixerRef = this.mixer;

    let cached = this.actionCache.get(targetUrl);
    if (!cached) {
      let rawClip = await this.loadClipForMesh(targetUrl, meshRef);
      let effectiveUrl = targetUrl;
      // 1st fallback: if a local PlayMate .vmd failed to load, try bundled built-in .vmd in ./animations/vmd/!
      if (!rawClip && !targetUrl.startsWith(PROCEDURAL_PREFIX) && !this.customVmdUrl) {
        const activeRel =
          this.oneShotRelPath && this.desiredState === 'idle'
            ? this.oneShotRelPath
            : STATE_VMD_REL_PATHS[this.desiredState];
        const builtinFallback = BUILTIN_VMD_FALLBACK_BY_REL[activeRel];
        if (builtinFallback) {
          const encodedBuiltin = encodeURI(builtinFallback);
          if (encodedBuiltin !== targetUrl) {
            effectiveUrl = encodedBuiltin;
            rawClip = await this.loadClipForMesh(effectiveUrl, meshRef);
          }
        }
      }
      // 2nd fallback: seamless procedural state clip
      if (!rawClip && !targetUrl.startsWith(PROCEDURAL_PREFIX) && !this.customVmdUrl) {
        effectiveUrl = `${PROCEDURAL_PREFIX}${this.desiredState}`;
        rawClip = await this.loadClipForMesh(effectiveUrl, meshRef);
      }

      if (
        !rawClip ||
        token !== this.transitionToken ||
        this.mesh !== meshRef ||
        this.mixer !== mixerRef
      ) {
        if (!rawClip && this.customVmdUrl === targetUrl) {
          this.customVmdUrl = null;
          void this.syncDesiredClip(immediate);
        } else if (!rawClip && this.oneShotRelPath !== null) {
          this.oneShotRelPath = null;
          void this.syncDesiredClip(immediate);
        }
        return;
      }

      const norm = this.normalizeClipForMesh(rawClip, effectiveUrl);
      // Bind PropertyMixer tracks strictly while mesh bones are in pure bind pose!
      const action = this.withPristineBindPose(meshRef, () => mixerRef.clipAction(norm.clip));
      cached = {
        action,
        hasFootIK: norm.hasFootIK,
        hasMorphTracks: norm.hasMorphTracks,
        animatedBoneNames: norm.animatedBoneNames,
      };
      this.actionCache.set(targetUrl, cached);
    }

    const nextAction = cached.action;
    const prevAction = this.currentAction;
    const internalHelper = this.helper as unknown as InternalMmdHelper | null;

    // 1. Enter pre-IK, pre-Grant mixer space BEFORE mutating AnimationMixer actions!
    internalHelper?._restoreBones?.(meshRef);
    this.scrubGrantBonesToBind(meshRef, cached.animatedBoneNames);

    // 2. Stop any lingering third actions from earlier rapid clicks
    for (const entry of this.actionCache.values()) {
      if (entry.action !== prevAction && entry.action !== nextAction) {
        entry.action.stop();
      }
    }

    if (this.helper) {
      this.helper.enable('ik', cached.hasFootIK);
    }

    nextAction.setLoop(oneShot ? THREE.LoopOnce : THREE.LoopRepeat, oneShot ? 1 : Infinity);
    nextAction.clampWhenFinished = oneShot;

    if (prevAction === nextAction) {
      if (forceReplay) {
        nextAction.reset();
        nextAction.play();
      }
    } else {
      nextAction.reset();
      nextAction.enabled = true;
      nextAction.setEffectiveTimeScale(1.0);
      nextAction.setEffectiveWeight(1.0);
      nextAction.play();

      if (prevAction && !immediate) {
        prevAction.crossFadeTo(nextAction, 0.36, false);
      } else if (prevAction) {
        prevAction.stop();
      }
    }

    this.currentAction = nextAction;
    this.currentUrl = targetUrl;
    this.currentMeta = cached;

    // 3. Re-save clean pre-IK, pre-Grant mixer state and re-apply IK/Grant so current rendered frame stays seamless
    this.scrubGrantBonesToBind(meshRef, cached.animatedBoneNames);
    internalHelper?._saveBones?.(meshRef);
    const helperObj = internalHelper?.objects.get(meshRef);
    if (cached.hasFootIK && helperObj?.ikSolver) {
      meshRef.updateMatrixWorld(true);
      helperObj.ikSolver.update();
    }
    if (helperObj?.grantSolver) {
      helperObj.grantSolver.update();
    }
  }

  public update(
    dt: number,
    elapsed: number,
    boneMap: Map<string, THREE.Bone> | null,
    blinkAmt = 0,
    walkGaitWeight = 0,
    walkGaitPhase = 0,
    gazeController?: GazeController | null
  ): void {
    if (this.helper && this.mesh) {
      // Pin non-animated Grant target bones (`左足D`, `右足D`, `左ひざD`, `右ひざD`) in `backupBones`
      // to bind pose right before `_restoreBones` + `mixer.update` + `grantSolver.update`!
      this.scrubGrantBonesToBind(this.mesh, this.currentMeta?.animatedBoneNames);

      this.helper.update(dt);

      const influences = this.mesh.morphTargetInfluences;
      if (influences) {
        if (!this.currentMeta?.hasMorphTracks) {
          // Smoothly clear residual morph weights when switching from a VMD with morph tracks to a procedural state,
          // and drive natural periodic anime blinking on `まばたき`!
          const decay = Math.exp(-dt * 10.0);
          for (let i = 0; i < influences.length; i++) {
            if (i === this.blinkMorphIndex) {
              influences[i] = THREE.MathUtils.lerp(influences[i], blinkAmt, 0.52);
            } else if (influences[i] > 0.001) {
              influences[i] *= decay;
            } else {
              influences[i] = 0;
            }
          }
        } else if (this.blinkMorphIndex >= 0 && blinkAmt > 0.01) {
          // Layer natural periodic blinks on VMD clips unless an eye-smile/wink morph is currently active
          let eyeOccupied = false;
          for (let k = 0; k < this.eyeConflictMorphIndices.length; k++) {
            if ((influences[this.eyeConflictMorphIndices[k]] ?? 0) > 0.25) {
              eyeOccupied = true;
              break;
            }
          }
          if (!eyeOccupied) {
            influences[this.blinkMorphIndex] = Math.max(
              influences[this.blinkMorphIndex] ?? 0,
              blinkAmt
            );
          }
        }

        // MANDATORY EVERY-FRAME POST-ANIMATION CLAMP:
        // Zero out ALL open-mouth morph targets so no state or .vmd ever leaves the mouth open!
        for (let k = 0; k < this.openMouthMorphIndices.length; k++) {
          influences[this.openMouthMorphIndices[k]] = 0;
        }
      }

      // Layer dual-hand holographic keyboard typing smoothly over the 60fps `idle_alt.vrma` base during `working`!
      const wantTypingOverlay =
        this.desiredState === 'working' &&
        !this.customVmdUrl &&
        !this.showcaseRelPath &&
        walkGaitWeight < 0.15;
      this.typingOverlayWeight = THREE.MathUtils.lerp(
        this.typingOverlayWeight,
        wantTypingOverlay ? 1.0 : 0.0,
        1 - Math.exp(-dt * 8.0)
      );
      if (this.typingOverlayWeight > 0.01 && boneMap) {
        this.applyWorkingTypingOverlay(elapsed, boneMap, this.typingOverlayWeight);
      }

      // Layer natural procedural walking stride when character walks off-stage / walks back on HUD open/close!
      if (walkGaitWeight > 0.01 && boneMap) {
        this.applyWalkingGaitOverlay(walkGaitPhase, boneMap, walkGaitWeight);
      }

      // Additive post-animation Eye + Neck + Head Gaze Tracking (`両目`/`左目`/`右目`, `首`, `頭`)
      if (gazeController && boneMap) {
        gazeController.applyToPmxBones(boneMap);
      }

      // Per-frame Kinematic Skirt Anti-Clip Solver: flare skirt drape chains over forward/side-stepping thighs!
      this.applyKinematicSkirtAntiClip(dt, boneMap);

      // Gentle procedural breathing fallback if mixer has not yet attached an action
      if (!this.currentAction && boneMap) {
        const upper = boneMap.get('上半身');
        const head = boneMap.get('頭');
        if (upper) upper.rotation.x = Math.sin(elapsed * 1.6) * 0.018;
        if (head) head.rotation.z = Math.sin(elapsed * 1.1) * 0.024;
      }
    }
  }

  private slerpPmxBoneFromBind(
    boneMap: Map<string, THREE.Bone>,
    boneName: string,
    rx: number,
    ry: number,
    rz: number,
    alpha: number
  ): void {
    const bone = boneMap.get(boneName);
    const bind = this.bindPoseMap.get(boneName);
    if (!bone || !bind) return;
    _bindQuat.fromArray(bind.quat);
    _euler.set(rx, ry, rz, 'XYZ');
    _deltaQuat.setFromEuler(_euler);
    _bindQuat.multiply(_deltaQuat);
    bone.quaternion.slerp(_bindQuat, alpha);
  }

  private slerpPmxAxisBoneFromBind(
    boneMap: Map<string, THREE.Bone>,
    boneName: string,
    axis: THREE.Vector3,
    angleRad: number,
    alpha: number
  ): void {
    const bone = boneMap.get(boneName);
    const bind = this.bindPoseMap.get(boneName);
    if (!bone || !bind) return;
    _bindQuat.fromArray(bind.quat);
    _deltaQuat.setFromAxisAngle(axis, angleRad);
    _bindQuat.multiply(_deltaQuat);
    bone.quaternion.slerp(_bindQuat, alpha);
  }

  private applyWorkingTypingOverlay(
    elapsed: number,
    boneMap: Map<string, THREE.Bone>,
    w: number
  ): void {
    const dropL = this.armDropLeftRad;
    const dropR = this.armDropRightRad;
    const tapL = Math.sin(elapsed * 15.0);
    const tapR = Math.sin(elapsed * 15.0 + Math.PI);

    this.slerpPmxBoneFromBind(boneMap, '首', 0.075, Math.sin(elapsed * 2.4) * 0.035, 0, w * 0.65);
    this.slerpPmxBoneFromBind(boneMap, '頭', 0.105, Math.sin(elapsed * 2.4) * 0.05, 0, w * 0.65);

    this.slerpPmxBoneFromBind(boneMap, '左腕', 0.14, -0.18, -dropL * 1.02, w);
    this.slerpPmxBoneFromBind(boneMap, '右腕', 0.14, 0.18, dropR * 1.02, w);
    this.slerpPmxAxisBoneFromBind(
      boneMap,
      '左ひじ',
      this.leftElbowForwardAxis,
      1.18 + tapL * 0.04,
      w
    );
    this.slerpPmxAxisBoneFromBind(
      boneMap,
      '右ひじ',
      this.rightElbowForwardAxis,
      1.18 + tapR * 0.04,
      w
    );
    this.slerpPmxBoneFromBind(boneMap, '左手首', 0.08 + tapL * 0.07, -0.1, -0.06, w);
    this.slerpPmxBoneFromBind(boneMap, '右手首', 0.08 + tapR * 0.07, 0.1, 0.06, w);

    for (let fi = 0; fi < LEFT_TYPING_FINGERS.length; fi++) {
      const wave = Math.sin(elapsed * 17.0 + fi * 0.9) * 0.13;
      this.slerpPmxBoneFromBind(boneMap, LEFT_TYPING_FINGERS[fi], 0, 0, -0.22 - wave, w);
    }
    for (let fi = 0; fi < RIGHT_TYPING_FINGERS.length; fi++) {
      const wave = Math.sin(elapsed * 17.0 + fi * 0.9 + 1.6) * 0.13;
      this.slerpPmxBoneFromBind(boneMap, RIGHT_TYPING_FINGERS[fi], 0, 0, 0.22 + wave, w);
    }
  }

  /**
   * Smooth anatomical walking gait overlay for HUD walk-off / walk-back:
   * - `rx < 0` on `左足`/`右足` (+ `左足D`/`右足D`) swings thigh FORWARD (+Z)
   * - `rx > 0` on `左ひざ`/`右ひざ` (+ `左ひざD`/`右ひざD`) bends knee BACKWARD (-Z)
   * - Opposite arm counter-swing + relaxed lowered arms (`dropL` / `dropR`)
   */
  private applyWalkingGaitOverlay(
    phase: number,
    boneMap: Map<string, THREE.Bone>,
    w: number
  ): void {
    const stride = Math.sin(phase);
    const lThighRx = -stride * 0.42;
    const rThighRx = stride * 0.42;
    const lKneeRx = Math.max(0.05, -Math.cos(phase) * 0.56 + 0.16);
    const rKneeRx = Math.max(0.05, Math.cos(phase) * 0.56 + 0.16);
    const lAnkleRx = stride * 0.14 - 0.06;
    const rAnkleRx = -stride * 0.14 - 0.06;

    for (const n of ['左足', '左足D']) {
      this.slerpPmxBoneFromBind(boneMap, n, lThighRx, 0, 0, w);
    }
    for (const n of ['右足', '右足D']) {
      this.slerpPmxBoneFromBind(boneMap, n, rThighRx, 0, 0, w);
    }
    for (const n of ['左ひざ', '左ひざD']) {
      this.slerpPmxBoneFromBind(boneMap, n, lKneeRx, 0, 0, w);
    }
    for (const n of ['右ひざ', '右ひざD']) {
      this.slerpPmxBoneFromBind(boneMap, n, rKneeRx, 0, 0, w);
    }
    for (const n of ['左足首', '左足首D']) {
      this.slerpPmxBoneFromBind(boneMap, n, lAnkleRx, 0, 0, w * 0.85);
    }
    for (const n of ['右足首', '右足首D']) {
      this.slerpPmxBoneFromBind(boneMap, n, rAnkleRx, 0, 0, w * 0.85);
    }

    // Subtle counter-rotation on pelvis/torso & relaxed arm swing
    this.slerpPmxBoneFromBind(boneMap, '上半身', 0.035, stride * 0.065, 0, w * 0.75);
    this.slerpPmxBoneFromBind(boneMap, '上半身2', 0.02, stride * 0.055, 0, w * 0.75);
    this.slerpPmxBoneFromBind(boneMap, '頭', 0.01, -stride * 0.04, 0, w * 0.6);

    const dropL = this.armDropLeftRad;
    const dropR = this.armDropRightRad;
    this.slerpPmxBoneFromBind(boneMap, '左腕', stride * 0.24, -0.04, -dropL * 0.96, w * 0.9);
    this.slerpPmxBoneFromBind(boneMap, '右腕', -stride * 0.24, 0.04, dropR * 0.96, w * 0.9);
    this.slerpPmxAxisBoneFromBind(boneMap, '左ひじ', this.leftElbowForwardAxis, 0.26 + Math.max(0, -stride) * 0.16, w * 0.85);
    this.slerpPmxAxisBoneFromBind(boneMap, '右ひじ', this.rightElbowForwardAxis, 0.26 + Math.max(0, stride) * 0.16, w * 0.85);
  }

  private clearCurrentMesh(): void {
    this.clearShowcaseTimer();
    if (this.mixer) {
      this.mixer.removeEventListener('finished', this.onMixerFinished);
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    if (this.helper && this.mesh) {
      try {
        this.helper.remove(this.mesh);
      } catch {
        // Ignore if already removed
      }
    }
    this.helper = null;
    this.bindPoseMap.clear();
    this.bindPoseArray = null;
    this.rigProfile = null;
    this.skirtPelvisBone = null;
    this.skirtChains = [];
    this.currentSkirtFlares = new Float32Array(0);
    this.lastMaxSkirtFlareDeg = 0;
    this.typingOverlayWeight = 0;
    this.grantBoneIndices = [];
    this.actionCache.clear();
    this.loadingClips.clear();
    this.currentAction = null;
    this.currentUrl = null;
    this.currentMeta = null;
    this.oneShotRelPath = null;
    this.blinkMorphIndex = -1;
    this.eyeConflictMorphIndices = [];
    this.openMouthMorphIndices = [];
  }

  public dispose(): void {
    this.clearCurrentMesh();
    this.mesh = null;
  }
}
