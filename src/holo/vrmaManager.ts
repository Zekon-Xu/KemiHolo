import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { VRM } from '@pixiv/three-vrm';
import {
  VRMAnimationLoaderPlugin,
  createVRMAnimationClip,
  type VRMAnimation,
} from '@pixiv/three-vrm-animation';
import type { PetState } from '../shared/protocol';

/**
 * Curated motion-capture .vrma mapping for all 7 KemiHolo states.
 */
export const STATE_VRMA_URLS: Record<PetState, string> = {
  idle: './animations/idle.vrma',
  thinking: './animations/thinking.vrma',
  working: './animations/idle_alt.vrma', // Mocap full-body sway/breathing base + procedural keyboard typing arms
  subagents: './animations/subagents.vrma',
  waiting_input: './animations/waiting_input.vrma',
  error: './animations/error.vrma',
  celebrate: './animations/celebrate.vrma',
};

/**
 * VRM open-mouth expression presets & common custom aliases that must ALWAYS stay clamped to 0
 * so avatars never stand slack-jawed / slightly open-mouthed in any state.
 */
export const VRM_OPEN_MOUTH_EXPRESSIONS: readonly string[] = [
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
];

interface CachedActionEntry {
  action: THREE.AnimationAction;
  hasExpressions: boolean;
  url: string;
}

/**
 * Manages loading, caching, retargeting, and silky cross-fading of .vrma motion-capture clips
 * onto any VRM 0.0 or VRM 1.0 humanoid avatar.
 */
export class VrmaMotionManager {
  private readonly loader: GLTFLoader;
  private readonly vrmaCache = new Map<string, Promise<VRMAnimation | null>>();

  private vrm: VRM | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actionCache = new Map<string, CachedActionEntry>();
  private currentEntry: CachedActionEntry | null = null;

  private desiredState: PetState = 'idle';
  private customVrmaUrl: string | null = null;
  private transitionToken = 0;

  constructor() {
    this.loader = new GLTFLoader();
    this.loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  }

  private loadVrmaAsset(url: string): Promise<VRMAnimation | null> {
    const existing = this.vrmaCache.get(url);
    if (existing) return existing;

    const promise = this.loader
      .loadAsync(url)
      .then((gltf) => {
        const animations = gltf.userData?.vrmAnimations as VRMAnimation[] | undefined;
        return animations && animations.length > 0 ? animations[0] : null;
      })
      .catch((err) => {
        console.warn('[KemiHolo] Failed to load .vrma clip:', url, err);
        this.vrmaCache.delete(url);
        return null;
      });

    this.vrmaCache.set(url, promise);
    return promise;
  }

  /**
   * Preload all 7 built-in state .vrma motion clips in the background for 0ms state transitions.
   */
  public preloadBuiltInClips(): void {
    const urls = new Set(Object.values(STATE_VRMA_URLS));
    for (const url of urls) {
      void this.loadVrmaAsset(url);
    }
  }

  /**
   * Bind to a newly loaded VRM avatar (or pass null when switching away from VRM).
   */
  public setVrm(vrm: VRM | null): void {
    if (this.vrm === vrm) return;

    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    this.actionCache.clear();
    this.currentEntry = null;
    this.vrm = vrm;

    if (vrm) {
      this.mixer = new THREE.AnimationMixer(vrm.scene);
      this.preloadBuiltInClips();
      void this.syncDesiredClip(true);
    }
  }

  public setState(state: PetState): void {
    if (this.desiredState === state && this.currentEntry !== null) return;
    this.desiredState = state;
    if (!this.customVrmaUrl) {
      void this.syncDesiredClip(false);
    }
  }

  public setCustomVrmaUrl(url: string | null): void {
    const normalized = url && url.trim().length > 0 ? url.trim() : null;
    if (this.customVrmaUrl === normalized) return;
    this.customVrmaUrl = normalized;
    void this.syncDesiredClip(false);
  }

  public getActiveClipUrl(): string | null {
    return this.currentEntry?.url ?? null;
  }

  public isPlayingClip(): boolean {
    return this.currentEntry !== null && this.mixer !== null;
  }

  public isCustomClipActive(): boolean {
    return this.customVrmaUrl !== null && this.currentEntry?.url === this.customVrmaUrl;
  }

  public activeClipHasExpressions(): boolean {
    return this.currentEntry?.hasExpressions ?? false;
  }

  private async syncDesiredClip(immediate: boolean): Promise<void> {
    if (!this.vrm || !this.mixer) return;

    const targetUrl = this.customVrmaUrl ?? STATE_VRMA_URLS[this.desiredState];
    if (this.currentEntry && this.currentEntry.url === targetUrl) {
      return;
    }

    const token = ++this.transitionToken;
    const vrmRef = this.vrm;
    const mixerRef = this.mixer;

    let entry = this.actionCache.get(targetUrl);
    if (!entry) {
      const vrma = await this.loadVrmaAsset(targetUrl);
      if (!vrma || token !== this.transitionToken || this.vrm !== vrmRef || this.mixer !== mixerRef) {
        // If a custom .vrma failed to load, gracefully fall back to the state's built-in .vrma
        if (!vrma && this.customVrmaUrl === targetUrl) {
          this.customVrmaUrl = null;
          void this.syncDesiredClip(immediate);
        }
        return;
      }

      const clip = createVRMAnimationClip(vrma, vrmRef);
      clip.name = targetUrl;
      const action = mixerRef.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;

      const hasExpressions =
        vrma.expressionTracks.preset.size > 0 || vrma.expressionTracks.custom.size > 0;

      entry = { action, hasExpressions, url: targetUrl };
      this.actionCache.set(targetUrl, entry);
    }

    const nextAction = entry.action;
    const prevAction = this.currentEntry?.action ?? null;

    if (prevAction === nextAction) {
      return;
    }

    nextAction.reset();
    nextAction.enabled = true;
    nextAction.setEffectiveTimeScale(1.0);
    nextAction.setEffectiveWeight(1.0);
    nextAction.play();

    if (prevAction && !immediate) {
      prevAction.crossFadeTo(nextAction, 0.42, false);
    } else if (prevAction) {
      prevAction.stop();
    }

    this.currentEntry = entry;
  }

  public update(dt: number): void {
    if (this.mixer) {
      this.mixer.update(dt);
    }
    this.clampMouthClosed();
  }

  /**
   * Forces all open-mouth VRM expression weights to 0 after AnimationMixer updates.
   */
  public clampMouthClosed(): void {
    const mgr = this.vrm?.expressionManager;
    if (!mgr) return;
    for (const exprName of VRM_OPEN_MOUTH_EXPRESSIONS) {
      try {
        if ((mgr.getValue(exprName) ?? 0) !== 0) {
          mgr.setValue(exprName, 0);
        }
      } catch {
        // Ignore absent custom expression names
      }
    }
  }

  public dispose(): void {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    this.actionCache.clear();
    this.currentEntry = null;
    this.vrm = null;
  }
}
