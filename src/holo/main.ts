import * as THREE from 'three';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_PET_STATE,
  DEFAULT_STUDIO_LIGHTING,
  LOCAL_SERVER_HTTP_URL,
  LOCAL_SERVER_WS_URL,
  type AgyHudStatusResponse,
  type AgyManageSessionAction,
  type AgyManageSessionPayload,
  type AgyManageSessionResponse,
  type AgyQuotaBucketItem,
  type AgyRecentConversationItem,
  type AgySessionDetailPayload,
  type AgySessionDetailResponse,
  type AgySessionReplyPayload,
  type AgySessionReplyResponse,
  type AppSettings,
  type AvatarFormat,
  type CalibrationConfig,
  type HudClickActionMode,
  type KemiElectronAPI,
  type NowPlayingInfo,
  type PetRuntimeState,
  type PetState,
  type QuickAskMessage,
  type QuickAskModelFamily,
  type QuickAskSendPayload,
  type QuickAskStateResponse,
  type QuickAskThinkingEffort,
  type RenderMode,
  type SettingsPatch,
  type StudioLightingConfig,
  type WsServerMessage,
} from '../shared/protocol';
import { createKemiModel } from './kemiModel';
import {
  createHoloStageEffects,
  type AvatarAnchorSnapshot,
  type BadgeDiagnostics,
  type SpectrumDiagnostics,
} from './icons3d';
import { createAnimationController, type SceneLights } from './animations';
import type { GazeDiagnostics } from './gazeController';
import {
  createCursorTrailOverlay,
  installGlobalTactileButtons,
  type CursorTrailDiagnostics,
} from './interactivePolish';
import { HoloAudioEngine, type AudioDiagnostics, type TestToneSpec } from './audio';
import { loadAvatarModel, type LoadedAvatarModel } from './externalModelLoader';
import { LightfieldRenderer } from './lightfieldRenderer';

/** Default built-in high-detail MMD .pmx avatar (Honkai: Star Rail Firefly 3.0 / 流萤3.0.pmx) */
const DEFAULT_AVATAR_URL = './models/default-firefly-pmx/流萤3.0.pmx';

declare global {
  interface Window {
    kemiAPI?: KemiElectronAPI;
    __kemiDebug?: {
      setState: (state: PetState, subagentCount?: number) => void;
      setRenderMode: (mode: RenderMode) => void;
      setCalibration: (patch: Partial<CalibrationConfig>) => void;
      setFraming: (patch: {
        characterScale?: number;
        characterOffsetX?: number;
        characterOffsetY?: number;
      }) => void;
      setDioramaEnabled: (enabled: boolean) => void;
      setPedestalVisible: (visible: boolean) => void;
      setSpectrumEnabled: (enabled: boolean) => void;
      setMusicBarEnabled: (enabled: boolean) => void;
      setSimulatedNowPlaying: (override: Partial<NowPlayingInfo> | null) => void;
      setSceneBrightness: (brightness: number) => void;
      setStudioLighting: (cfg: StudioLightingConfig) => void;
      getLightingDiagnostics: () => {
        config: StudioLightingConfig;
        ambientIntensity: number;
        front: { pos: [number, number, number]; intensity: number; color: string };
        left: { pos: [number, number, number]; intensity: number; color: string };
        right: { pos: [number, number, number]; intensity: number; color: string };
        back: { pos: [number, number, number]; intensity: number; color: string };
      };
      setVmdSourceConfig: (hasLocalVmd: boolean, vmdBaseUrl: string | null) => void;
      setSwizzleRotation: (mode: 0 | 1 | 2 | 3 | null) => void;
      getState: () => PetRuntimeState;
      getSettings: () => AppSettings;
      loadModel: (url: string, formatHint?: AvatarFormat | null) => Promise<boolean>;
      loadVrma: (url: string | null) => void;
      resetToKemi: () => Promise<boolean>;
      useProceduralKemi: () => void;
      triggerIdleInteraction: () => void;
      triggerRandomShowcase: () => { label: string; url: string } | null;
      openContextMenuAt: (x: number, y: number) => void;
      closeContextMenu: () => void;
      openQuickAskDrawer: () => void;
      closeQuickAskDrawer: () => void;
      setQuickAskOptions: (opts: {
        family?: QuickAskModelFamily;
        effort?: QuickAskThinkingEffort;
        useRoleCard?: boolean;
      }) => void;
      sendQuickAsk: (text: string) => Promise<void>;
      triggerWinVoiceTyping: (
        target?: 'quick-ask' | 'session'
      ) => Promise<{ ok: boolean; triggerMs?: number; elapsedMs?: number; error?: string }>;
      applyVoiceTextToInput: (text: string, target?: 'quick-ask' | 'session') => void;
      getQuickAskDiagnostics: () => {
        open: boolean;
        busy: boolean;
        family: QuickAskModelFamily;
        effort: QuickAskThinkingEffort;
        resolvedModel: string;
        useRoleCard: boolean;
        activePersonaName: string;
        roleCardDisplayName: string;
        roleButtonText: string;
        roleButtonActive: boolean;
        voiceListeningTarget: 'quick-ask' | 'session' | null;
        inputValue: string;
        convId: string | null;
        messages: QuickAskMessage[];
      };
      openAgyHud: () => Promise<void>;
      closeAgyHud: () => void;
      toggleAgyHud: () => Promise<void>;
      setAgyHudDeviceFilter: (deviceName: string) => void;
      setAgyHudArchiveFilter: (view: 'active' | 'archived') => void;
      manageHudSession: (
        action: AgyManageSessionAction,
        conversationId: string
      ) => Promise<AgyManageSessionResponse>;
      openHudSession: (conversationId: string) => Promise<boolean>;
      closeHudSession: () => void;
      sendHudSessionReply: (text: string) => Promise<boolean>;
      getAgyHudDiagnostics: () => {
        open: boolean;
        loading: boolean;
        deviceFilter: string;
        archiveFilter: 'active' | 'archived';
        data: AgyHudStatusResponse | null;
        activeSession: {
          id: string;
          title: string;
          deviceId: string;
          deviceName: string;
          isLocal: boolean;
          runState: string;
          sending: boolean;
          inputValue: string;
          messagesCount: number;
          messages: QuickAskMessage[];
        } | null;
      };
      getWalkAwayDiagnostics: () => {
        mode: HudClickActionMode;
        delaySec: number;
        overlayOpen: boolean;
        pendingTarget: 'walk_out' | 'walk_in' | null;
        characterVisibleSetting: boolean;
        avatarMeshVisible: boolean;
        phase: string;
        alpha: number;
        progress: number;
        glowPulse: number;
        offsetX: number;
        rotY: number;
        gaitWeight: number;
        particles: {
          visible: boolean;
          totalCount: number;
          activeCount: number;
          maxOpacity: number;
        };
        materialState: {
          totalSubMaterials: number;
          origOpaqueCount: number;
          currentOpaqueCount: number;
          transparentCount: number;
          depthWriteCount: number;
          minOpacity: number;
          maxOpacity: number;
          allOriginalStatesRestored: boolean;
        };
      };
      getGazeDiagnostics: () => GazeDiagnostics;
      getCursorTrailDiagnostics: () => CursorTrailDiagnostics | null;
      simulatePointerMove: (
        clientX: number,
        clientY: number,
        source?: 'mouse' | 'touch'
      ) => void;
      simulatePointerLeave: () => void;
      rebindAudioLoopback: (reason?: string) => Promise<AudioDiagnostics>;
      startTestMultiTone: (tones?: TestToneSpec[], audible?: boolean) => boolean;
      stopTestMultiTone: () => void;
      getAudioContext: () => AudioContext | null;
      getAnalyserNode: () => AnalyserNode | null;
      getBadgeDiagnostics: () => BadgeDiagnostics;
      getSpectrumDiagnostics: () => SpectrumDiagnostics;
      getMusicBarDiagnostics: () => {
        enabled: boolean;
        visible: boolean;
        paused: boolean;
        audioActive: boolean;
        text: string;
        nowPlaying: NowPlayingInfo;
      };
      getContextMenuDiagnostics: () => {
        open: boolean;
        items: string[];
        quickAskOpen: boolean;
        quickAskConvId: string | null;
        quickAskMessageCount: number;
      };
      getWidgetUiDiagnostics: () => {
        isWindowed: boolean;
        isHovered: boolean;
        alwaysOnTop: boolean;
        effectiveWindowMode: 'windowed' | 'fullscreen';
        effectiveRenderMode: RenderMode;
        toolbarDisplay: string;
        toolbarOpacity: string;
        launchAgyButtonPresent: boolean;
        launchAgyOnline: boolean;
        fullscreenShowcase: boolean;
      };
      setSimulatedHover: (hovered: boolean) => void;
      getMmdBoneDiagnostics: () => Record<
        string,
        { pos: [number, number, number]; rotDeg: [number, number, number]; worldPos: [number, number, number] }
      > | null;
      getRendererInfo: () => ReturnType<LightfieldRenderer['getInfo']> & {
        wsConnected: boolean;
        externalModelUrl: string | null;
        activeAvatarUrl: string | null;
        avatarFormat: 'vrm' | 'pmx' | 'glb' | 'procedural';
        vrmLoaded: boolean;
        pmxLoaded: boolean;
        activeVrmaUrl: string | null;
        isPlayingVrma: boolean;
        customVrmaActive: boolean;
        activeVmdUrl: string | null;
        isPlayingVmd: boolean;
        maxOpenMouthWeight: number;
        skirtChainsCount: number;
        maxSkirtFlareDeg: number;
        dioramaEnabled: boolean;
        characterVisible: boolean;
        pedestalVisible: boolean;
        pedestalGroupVisible: boolean;
        pedestalRingVisible: boolean;
        auraRingVisible: boolean;
        audioReactive: boolean;
        audioReactiveBeforePedestalOff: boolean;
        backgroundMode: string;
        spectrumEnabled: boolean;
        spectrumSensitivity: number;
        spectrumMaxHeight: number;
        musicBarEnabled: boolean;
        faceSmoothingInfo: { faceMaterialNames: string[]; smoothedVertexCount: number } | null;
        audioDiagnostics: AudioDiagnostics;
        spectrumDiagnostics: SpectrumDiagnostics;
      };
    };
  }
}

function bootstrapHoloRenderer(): void {
  const container = document.getElementById('app');
  if (!container) {
    throw new Error('Missing #app container in index.html');
  }

  let currentSettings: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    calibration: { ...DEFAULT_APP_SETTINGS.calibration },
  };
  let currentPetState: PetRuntimeState = { ...DEFAULT_PET_STATE };
  let currentNowPlaying: NowPlayingInfo = {
    playing: false,
    player: '',
    title: '',
    artist: '',
    updatedAt: 0,
  };
  let simulatedNowPlayingOverride: NowPlayingInfo | null = null;
  let lastHandledCompletionSeq = 0;
  let wsConnected = false;

  const params = new URLSearchParams(window.location.search);
  const urlMode = params.get('mode') as RenderMode | null;
  if (urlMode === 'swizzle' || urlMode === 'sbs' || urlMode === 'preview2d') {
    currentSettings.renderMode = urlMode;
  }
  const urlState = params.get('state') as PetState | null;
  if (urlState) {
    currentPetState.state = urlState;
  }

  // -------------------------------------------------------------------------
  // 1. THREE.JS SCENE & 5-CHANNEL OMNIDIRECTIONAL 4080 STUDIO LIGHTING RIG
  // -------------------------------------------------------------------------
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);

  const studioTarget = new THREE.Object3D();
  studioTarget.position.set(0, 0.2, 0);
  scene.add(studioTarget);

  const ambient = new THREE.AmbientLight(0xfff6f0, 0.56);
  scene.add(ambient);

  const front = new THREE.DirectionalLight(0xfffaf5, 0.92);
  front.position.set(2.05, 2.64, 5.06);
  front.target = studioTarget;
  scene.add(front);

  const left = new THREE.DirectionalLight(0xbae6fd, 0.42);
  left.position.set(-5.7, 2.05, 0.2);
  left.target = studioTarget;
  scene.add(left);

  const right = new THREE.DirectionalLight(0xa7f3d0, 0.38);
  right.position.set(5.7, 2.05, 0.2);
  right.target = studioTarget;
  scene.add(right);

  const back = new THREE.DirectionalLight(0x93c5fd, 0.85);
  back.position.set(0, 3.38, -5.09);
  back.target = studioTarget;
  scene.add(back);

  const lights: SceneLights = { ambient, front, left, right, back };

  // -------------------------------------------------------------------------
  // 2. AVATAR STAGE (DEFAULT: FIREFLY 3.0 PMX — LEGACY PROCEDURAL DOLL PERMANENTLY DISABLED)
  // -------------------------------------------------------------------------
  const kemi = createKemiModel();
  kemi.root.visible = false;
  // CRITICAL: Never add `kemi.root` to `scene` so the legacy geometric doll can NEVER appear on cold boot or model switch!

  const stageEffects = createHoloStageEffects();
  stageEffects.setDioramaEnabled(
    currentSettings.showStageBox ?? currentSettings.dioramaEnabled ?? true
  );
  stageEffects.setCharacterVisible(currentSettings.characterVisible !== false);
  stageEffects.setPedestalVisible(currentSettings.pedestalVisible !== false);
  stageEffects.setSpectrumEnabled(currentSettings.spectrumEnabled !== false);
  stageEffects.setSpectrumMaxHeight(currentSettings.spectrumMaxHeight ?? 0.68);
  stageEffects.setSceneBrightness(currentSettings.sceneBrightness ?? 0.72);
  scene.add(stageEffects.root);

  let ws: WebSocket | null = null;

  const animController = createAnimationController(
    kemi,
    stageEffects,
    lights,
    (autoNextState) => {
      if ((currentSettings.stateControlMode ?? 'auto') !== 'auto') return;
      if (currentPetState.state === autoNextState) return;
      currentPetState = {
        ...currentPetState,
        state: autoNextState,
        icon: 'none',
        source: 'auto-return',
        updatedAt: Date.now(),
      };
      if (window.kemiAPI) {
        void window.kemiAPI.triggerEvent({
          state: autoNextState,
          icon: 'none',
          source: 'auto-return',
        });
      } else if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'trigger_event',
            payload: { state: autoNextState, icon: 'none', source: 'auto-return' },
          })
        );
      }
    }
  );
  animController.setCelebrateAutoReturnEnabled((currentSettings.stateControlMode ?? 'auto') === 'auto');
  animController.setSceneBrightness(currentSettings.sceneBrightness ?? 0.76);
  animController.setStudioLighting(currentSettings.studioLighting ?? DEFAULT_STUDIO_LIGHTING);
  animController.setState(currentPetState.state, currentPetState.subagentCount);

  const audioEngine = new HoloAudioEngine();
  audioEngine.setSoundEnabled(currentSettings.soundEnabled);
  audioEngine.setAudioReactive(
    currentSettings.pedestalVisible !== false && Boolean(currentSettings.audioReactive)
  );
  audioEngine.setSpectrumCaptureEnabled(currentSettings.spectrumEnabled !== false);
  audioEngine.setMusicMonitorEnabled(currentSettings.musicBarEnabled !== false);
  audioEngine.setSpectrumSensitivity(currentSettings.spectrumSensitivity ?? 1.0);

  let activeAvatar: LoadedAvatarModel | null = null;
  let loadingAvatarUrl: string | null = null;

  async function loadAvatarIntoStage(
    url: string | null,
    formatHint?: AvatarFormat | null
  ): Promise<boolean> {
    const resolvedUrl = url ?? DEFAULT_AVATAR_URL;
    const resolvedFormat: AvatarFormat | null | undefined = url ? formatHint : 'pmx';

    if (activeAvatar && activeAvatar.url === resolvedUrl) {
      kemi.root.visible = false;
      activeAvatar.group.visible =
        currentSettings.characterVisible !== false &&
        !animController.getWalkPresenceState().isOffstageHidden;
      return true;
    }

    loadingAvatarUrl = resolvedUrl;
    try {
      const loaded = await loadAvatarModel(resolvedUrl, resolvedFormat);
      if (loadingAvatarUrl !== resolvedUrl) {
        loaded.dispose();
        return false;
      }
      if (activeAvatar) {
        scene.remove(activeAvatar.group);
        activeAvatar.dispose();
      }
      activeAvatar = loaded;
      activeAvatar.setShadingMode?.(
        currentSettings.studioLighting?.shadingMode ?? 'soft'
      );
      activeAvatar.group.visible =
        currentSettings.characterVisible !== false &&
        !animController.getWalkPresenceState().isOffstageHidden;
      scene.add(activeAvatar.group);
      kemi.root.visible = false;
      return true;
    } catch (err) {
      console.error('[KemiHolo] Failed to load avatar model:', resolvedUrl, err);
      kemi.root.visible = false;
      if (resolvedUrl !== DEFAULT_AVATAR_URL) {
        return loadAvatarIntoStage(DEFAULT_AVATAR_URL, 'pmx');
      }
      return false;
    }
  }

  function switchToProceduralKemi(): void {
    // Legacy procedural doll permanently disabled; always load built-in Firefly 3.0 PMX instead
    kemi.root.visible = false;
    void loadAvatarIntoStage(DEFAULT_AVATAR_URL, 'pmx');
  }

  // Note: Initial avatar load is triggered right after reading persisted init settings
  // (`window.kemiAPI.getInitState()` or WS `init`, with fast 220ms fallback to DEFAULT_AVATAR_URL)
  // so a persisted non-default PMX loads directly on cold boot without double-loading Firefly first!

  // -------------------------------------------------------------------------
  // 3. MULTI-VIEW LIGHT-FIELD RENDERER
  // -------------------------------------------------------------------------
  const lfRenderer = new LightfieldRenderer(container, currentSettings.calibration);
  lfRenderer.setRenderMode(currentSettings.renderMode);
  lfRenderer.setSceneBrightness(currentSettings.sceneBrightness ?? 0.72);
  lfRenderer.setCharacterFraming(
    currentSettings.characterScale,
    currentSettings.characterOffsetX,
    currentSettings.characterOffsetY
  );

  const onResize = () => {
    lfRenderer.resize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener('resize', onResize);

  // -------------------------------------------------------------------------
  // 3B. 2D FLOATING WIDGET TOOLBAR, RIGHT-CLICK MENU, QUICK-ASK & MUSIC BAR
  // -------------------------------------------------------------------------
  const toolbarEl = document.getElementById('holo-widget-toolbar');
  const dragHandleEl = document.getElementById('widget-drag-handle');
  const titleTextEl = document.getElementById('widget-title-text');
  const pinBtnEl = document.getElementById('widget-btn-pin');
  const settingsBtnEl = document.getElementById('widget-btn-settings');
  const fullscreenBtnEl = document.getElementById('widget-btn-fullscreen');
  const hideBtnEl = document.getElementById('widget-btn-hide');
  const launchAgyBtnEl = document.getElementById('btn-toolbar-launch-agy') as HTMLButtonElement | null;
  let agyConnected = false;

  const ctxMenuEl = document.getElementById('holo-context-menu');
  const ctxQuickAskBtn = document.getElementById('ctx-item-quick-ask');
  const ctxRandomMotionBtn = document.getElementById('ctx-item-random-motion');
  const ctxToggleCharacterBtn = document.getElementById('ctx-item-toggle-character');
  const ctxCharacterLabelEl = document.getElementById('ctx-character-label');
  const ctxTogglePedestalBtn = document.getElementById('ctx-item-toggle-pedestal');
  const ctxPedestalLabelEl = document.getElementById('ctx-pedestal-label');
  const ctxToggleSpectrumBtn = document.getElementById('ctx-item-toggle-spectrum');
  const ctxSpectrumLabelEl = document.getElementById('ctx-spectrum-label');

  const customBgWrapEl = document.getElementById('holo-custom-bg');
  const customBgImgEl = document.getElementById('holo-bg-image') as HTMLImageElement | null;
  const customBgVideoEl = document.getElementById('holo-bg-video') as HTMLVideoElement | null;
  const customBgDimEl = document.getElementById('holo-bg-dim');

  const showcaseToastEl = document.getElementById('holo-showcase-toast');
  let showcaseToastTimer: number | null = null;

  const qaDrawerEl = document.getElementById('holo-quick-ask-drawer');
  const qaHeaderTitleEl = document.getElementById('qa-header-title');
  const qaSelectFamilyEl = document.getElementById('qa-select-family') as HTMLSelectElement | null;
  const qaSelectEffortEl = document.getElementById('qa-select-effort') as HTMLSelectElement | null;
  const qaOptXHighEl = document.getElementById('qa-opt-xhigh') as HTMLOptionElement | null;
  const qaBtnRoleCardEl = document.getElementById('qa-btn-role-card') as HTMLButtonElement | null;
  const qaMessagesEl = document.getElementById('quick-ask-messages');
  const qaVoiceBtnEl = document.getElementById('qa-voice-btn') as HTMLButtonElement | null;
  const qaInputEl = document.getElementById('quick-ask-input') as HTMLInputElement | null;
  const qaSlashPopupEl = document.getElementById('quick-ask-slash-popup') as HTMLElement | null;
  const qaSendBtnEl = document.getElementById('quick-ask-send') as HTMLButtonElement | null;
  const qaNewBtnEl = document.getElementById('qa-btn-new');
  const qaCloseBtnEl = document.getElementById('qa-btn-close');

  const agyHudEl = document.getElementById('holo-agy-hud');
  const agyHudPlanEl = document.getElementById('agy-hud-plan');
  const agyHudBodyEl = document.getElementById('agy-hud-body');
  const agyHudSessionViewEl = document.getElementById('agy-hud-session-view');
  const hudSessionBackBtnEl = document.getElementById('hud-session-back') as HTMLButtonElement | null;
  const hudSessionDeviceBadgeEl = document.getElementById('hud-session-device-badge');
  const hudSessionStatusBadgeEl = document.getElementById('hud-session-status-badge');
  const hudSessionTitleEl = document.getElementById('hud-session-title');
  const hudSessionMessagesEl = document.getElementById('hud-session-messages');
  const hudSessionLivebarEl = document.getElementById('hud-session-livebar');
  const hudSessionVoiceBtnEl = document.getElementById('hud-session-voice-btn') as HTMLButtonElement | null;
  const hudSessionInputEl = document.getElementById('hud-session-input') as HTMLInputElement | null;
  const hudSessionSlashPopupEl = document.getElementById('hud-session-slash-popup') as HTMLElement | null;
  const hudSessionSendBtnEl = document.getElementById('hud-session-send') as HTMLButtonElement | null;
  const agyHudRefreshBtnEl = document.getElementById('agy-hud-refresh');
  const agyHudCloseBtnEl = document.getElementById('agy-hud-close');

  const musicBarEl = document.getElementById('holo-music-bar');
  const musicTextEl = document.getElementById('holo-music-text');
  const cursorTrailCanvasEl = document.getElementById('holo-cursor-trail') as HTMLCanvasElement | null;

  const disposeTactileButtons = installGlobalTactileButtons(document);
  const cursorTrail = cursorTrailCanvasEl
    ? createCursorTrailOverlay(cursorTrailCanvasEl, {
        mode: currentSettings.cursorTrailMode ?? 'fluorescence',
        color: currentSettings.cursorTrailColor ?? '#4fd1c5',
      })
    : null;

  function handleInteractivePointerMove(
    clientX: number,
    clientY: number,
    source: 'mouse' | 'touch' = 'mouse'
  ): void {
    const headXRatio = THREE.MathUtils.clamp(
      0.5 + (currentSettings.characterOffsetX || 0) * 0.24,
      0.15,
      0.85
    );
    const headYRatio = THREE.MathUtils.clamp(
      0.36 - (currentSettings.characterOffsetY || 0) * 0.22,
      0.15,
      0.78
    );
    animController.setPointerGaze(
      clientX,
      clientY,
      window.innerWidth || 420,
      window.innerHeight || 740,
      source,
      headXRatio,
      headYRatio
    );
    if (is2dInteractiveMode()) {
      cursorTrail?.pushPoint(clientX, clientY, source);
    }
  }

  function handleInteractivePointerLeave(): void {
    animController.clearPointerGaze();
    cursorTrail?.endStroke();
  }

  const onWindowPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    handleInteractivePointerMove(e.clientX, e.clientY, 'mouse');
  };
  const onDocMouseLeave = () => handleInteractivePointerLeave();
  const onWindowBlurGaze = () => handleInteractivePointerLeave();
  window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
  document.documentElement.addEventListener('mouseleave', onDocMouseLeave);
  window.addEventListener('blur', onWindowBlurGaze);

  let isWidgetDragging = false;
  let canvasPointerDown = false;
  let canvasDragStarted = false;
  let downClientX = 0;
  let downClientY = 0;
  let suppressNextCanvasClick = false;
  let lastMusicSilentPaused = true;

  const QUICK_ASK_PREFS_KEY = 'kemi.quickAskPrefs.v1';
  let quickAskFamily: QuickAskModelFamily = 'helium';
  let quickAskEffort: QuickAskThinkingEffort = 'medium';
  let quickAskUseRoleCard = true;

  try {
    const rawPrefs = window.localStorage.getItem(QUICK_ASK_PREFS_KEY);
    if (rawPrefs) {
      const parsed = JSON.parse(rawPrefs) as {
        family?: string;
        effort?: string;
        useRoleCard?: boolean;
      };
      if (
        parsed.family === 'hydrogen' ||
        parsed.family === 'neon' ||
        parsed.family === 'carbon' ||
        parsed.family === 'helium'
      ) {
        quickAskFamily = parsed.family;
      }
      if (
        parsed.effort === 'low' ||
        parsed.effort === 'medium' ||
        parsed.effort === 'high' ||
        parsed.effort === 'xhigh'
      ) {
        quickAskEffort = parsed.effort;
      }
      if (typeof parsed.useRoleCard === 'boolean') {
        quickAskUseRoleCard = parsed.useRoleCard;
      }
    }
  } catch {
    // ignore storage errors
  }

  let quickAskConvId: string | null = null;
  let quickAskSessionSignature = '';
  let quickAskPriorMessages: QuickAskMessage[] = [];
  let quickAskActiveConvMessages: QuickAskMessage[] = [];
  let quickAskMessages: QuickAskMessage[] = [];
  let quickAskBusy = false;
  let quickAskPollTimer: number | null = null;

  let agyHudOpen = false;
  let agyHudLoading = false;
  let agyHudData: AgyHudStatusResponse | null = null;
  let agyHudRefreshTimer: number | null = null;
  let agyHudDeviceFilter = 'all';
  let agyHudArchiveFilter: 'active' | 'archived' = 'active';
  const hudDeleteConfirmTimers = new Map<string, number>();
  const hudManagingIds = new Set<string>();

  // Anti-spam debounced Walk-Off / Walk-Back controller for HUD & Quick-Ask overlays
  let hudWalkDebounceTimer: number | null = null;
  let hudWalkPendingTarget: 'walk_out' | 'walk_in' | null = null;
  let lastRandomInteractAt = 0;

  // Strictly ONLY the Left-Click Realtime Quota & Active Sessions HUD (#holo-agy-hud) triggers dissolve!
  // Opening Quick-Ask (#holo-quick-ask-drawer) or Context Menu (#holo-ctx-menu) MUST NOT dissolve the character.
  function isAnyHudOverlayOpen(): boolean {
    return agyHudOpen && Boolean(agyHudEl?.classList.contains('open'));
  }

  function getOffstageTargetX(): number {
    const f = lfRenderer.getStageFrustumAtZero();
    return Math.max(1.25, f.centerX + f.halfWidth + 0.78);
  }

  function cancelPendingWalkDebounce(): void {
    if (hudWalkDebounceTimer !== null) {
      window.clearTimeout(hudWalkDebounceTimer);
      hudWalkDebounceTimer = null;
    }
    hudWalkPendingTarget = null;
  }

  function syncOverlayWalkPresence(): void {
    cancelPendingWalkDebounce();
    const mode: HudClickActionMode = currentSettings.hudClickAction ?? 'walk_away';
    const charVis = currentSettings.characterVisible !== false;

    if (isFullscreenShowcase()) {
      // Fullscreen showcase: character must NEVER dissolve / walk off-stage
      if (animController.getWalkPresenceState().phase !== 'center') {
        animController.resetWalkPresenceImmediate();
      }
      return;
    }

    if (!charVis) {
      animController.resetWalkPresenceImmediate();
      return;
    }

    if (mode !== 'walk_away') {
      const curPhase = animController.getWalkPresenceState().phase;
      if (curPhase === 'hidden' || curPhase === 'dissolving_out') {
        animController.walkBackToStage();
      }
      return;
    }

    const overlayOpen = isAnyHudOverlayOpen();
    const delaySec = THREE.MathUtils.clamp(currentSettings.hudWalkDelaySec ?? 0.75, 0.25, 5.0);
    const delayMs = Math.round(delaySec * 1000);
    const curPhase = animController.getWalkPresenceState().phase;

    if (overlayOpen) {
      if (curPhase === 'center' || curPhase === 'materializing_in') {
        hudWalkPendingTarget = 'walk_out';
        hudWalkDebounceTimer = window.setTimeout(() => {
          hudWalkDebounceTimer = null;
          hudWalkPendingTarget = null;
          if (
            isAnyHudOverlayOpen() &&
            (currentSettings.hudClickAction ?? 'walk_away') === 'walk_away' &&
            currentSettings.characterVisible !== false
          ) {
            animController.walkOffStage();
          }
        }, delayMs);
      }
    } else {
      if (curPhase === 'hidden' || curPhase === 'dissolving_out') {
        hudWalkPendingTarget = 'walk_in';
        hudWalkDebounceTimer = window.setTimeout(() => {
          hudWalkDebounceTimer = null;
          hudWalkPendingTarget = null;
          if (!isAnyHudOverlayOpen() && currentSettings.characterVisible !== false) {
            animController.walkBackToStage();
          }
        }, delayMs);
      }
    }
  }

  function syncCustomBackgroundDOM(): void {
    const effMode = urlMode ?? currentSettings.effectiveRenderMode ?? currentSettings.renderMode;
    const bgMode = currentSettings.backgroundMode ?? 'default';
    const bgUrl = currentSettings.customBackgroundUrl ?? null;
    const hasCustomMedia = (bgMode === 'image' || bgMode === 'video') && Boolean(bgUrl);
    const useCustomLayer =
      effMode !== 'swizzle' && (bgMode === 'color' || hasCustomMedia);

    lfRenderer.setTransparentBackground(useCustomLayer);
    stageEffects.setCustomBackgroundActive(useCustomLayer);
    scene.background = useCustomLayer ? null : new THREE.Color(0x000000);

    if (!customBgWrapEl) return;
    customBgWrapEl.classList.toggle('active', useCustomLayer);

    if (!useCustomLayer) {
      if (customBgVideoEl && !customBgVideoEl.paused) {
        customBgVideoEl.pause();
      }
      return;
    }

    const c1 = currentSettings.backgroundColor || '#070b19';
    const c2 = currentSettings.backgroundGradientEnd || '#161b33';
    customBgWrapEl.style.background =
      bgMode === 'color'
        ? `linear-gradient(155deg, ${c1} 0%, ${c2} 100%)`
        : '#050814';

    if (customBgDimEl) {
      const dim = THREE.MathUtils.clamp(currentSettings.backgroundDim ?? 0.18, 0, 0.85);
      customBgDimEl.style.opacity = bgMode === 'color' ? String(dim * 0.5) : String(dim);
    }

    if (customBgImgEl) {
      const showImg = bgMode === 'image' && Boolean(bgUrl);
      customBgImgEl.classList.toggle('visible', showImg);
      if (showImg && bgUrl && customBgImgEl.getAttribute('data-src') !== bgUrl) {
        customBgImgEl.setAttribute('data-src', bgUrl);
        customBgImgEl.src = bgUrl;
      }
    }

    if (customBgVideoEl) {
      const showVid = bgMode === 'video' && Boolean(bgUrl);
      customBgVideoEl.classList.toggle('visible', showVid);
      if (showVid && bgUrl) {
        if (customBgVideoEl.getAttribute('data-src') !== bgUrl) {
          customBgVideoEl.setAttribute('data-src', bgUrl);
          customBgVideoEl.src = bgUrl;
          customBgVideoEl.load();
        }
        void customBgVideoEl.play().catch(() => {});
      } else if (!customBgVideoEl.paused) {
        customBgVideoEl.pause();
      }
    }
  }

  function isCurrentlyWindowedWidget(): boolean {
    if (currentSettings.effectiveWindowMode) {
      return currentSettings.effectiveWindowMode === 'windowed';
    }
    return currentSettings.windowMode === 'windowed';
  }

  /** Fullscreen showcase (3D C1 or 2D fullscreen): all left/right-click overlays + dissolve are disabled */
  function isFullscreenShowcase(): boolean {
    return (
      document.body.classList.contains('is-fullscreen') ||
      currentSettings?.effectiveWindowMode === 'fullscreen'
    );
  }

  /** Immediately close every interactive overlay and restore full character stage presence */
  function enforceFullscreenShowcaseState(): void {
    closeContextMenu();
    closeAgyHud();
    closeQuickAskDrawer();
    cancelPendingWalkDebounce();
    if (animController.getWalkPresenceState().phase !== 'center') {
      animController.resetWalkPresenceImmediate();
    }
  }

  function is2dInteractiveMode(): boolean {
    const effMode = urlMode ?? currentSettings.effectiveRenderMode ?? currentSettings.renderMode;
    return isCurrentlyWindowedWidget() || effMode === 'preview2d';
  }

  function getEffectiveNowPlaying(): NowPlayingInfo {
    return simulatedNowPlayingOverride ?? currentNowPlaying;
  }

  function showShowcaseToast(text: string): void {
    if (!showcaseToastEl) return;
    showcaseToastEl.textContent = text;
    showcaseToastEl.classList.add('show');
    if (showcaseToastTimer !== null) {
      window.clearTimeout(showcaseToastTimer);
    }
    showcaseToastTimer = window.setTimeout(() => {
      showcaseToastEl.classList.remove('show');
    }, 3400);
  }

  function isMusicEffectivelyPaused(np: NowPlayingInfo): boolean {
    if (!np.playing || np.paused) return true;
    // When audio analyser is active (or loopback connected) and system audio has been silent > 1.2s, pause mini-EQ & show ⏸!
    if (audioEngine.isSilentFor(1200)) {
      return true;
    }
    return false;
  }

  function syncMusicBarUI(): void {
    if (!musicBarEl || !musicTextEl) return;
    const np = getEffectiveNowPlaying();
    const effMode = urlMode ?? currentSettings.effectiveRenderMode ?? currentSettings.renderMode;
    document.body.classList.toggle('is-swizzle-3d', effMode === 'swizzle');

    const hasTrack =
      Boolean(np.title && np.title.trim().length > 0) && Boolean(np.playing || np.paused);
    const shouldShow = currentSettings.musicBarEnabled !== false && hasTrack;
    const paused = isMusicEffectivelyPaused(np);

    musicBarEl.classList.toggle('visible', shouldShow);
    musicBarEl.classList.toggle('is-paused', shouldShow && paused);
    if (shouldShow) {
      const trackPart = np.artist ? `${np.title} — ${np.artist}` : np.title;
      const cleanPlayer =
        np.player && np.player !== '音乐' && np.player !== '网页音乐' ? np.player.trim() : '';
      if (cleanPlayer) {
        musicTextEl.innerHTML = `<span class="music-player-tag">${paused ? '⏸ ' : ''}${escapeHtml(cleanPlayer)}</span> · ${escapeHtml(trackPart)}`;
      } else {
        musicTextEl.innerHTML = `${paused ? '<span class="music-player-tag">⏸</span> ' : ''}${escapeHtml(trackPart)}`;
      }
    } else {
      musicTextEl.textContent = '';
    }
  }

  function escapeHtml(s: string): string {
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function syncWidgetOverlayUI(): void {
    const windowed = isCurrentlyWindowedWidget();
    document.body.classList.toggle('is-windowed', windowed);
    document.body.classList.toggle('is-fullscreen', !windowed);
    if (!windowed) {
      document.body.classList.remove('widget-hovered', 'widget-dragging');
      closeContextMenu();
      closeAgyHud();
    }

    if (pinBtnEl) {
      pinBtnEl.classList.toggle('active', Boolean(currentSettings.alwaysOnTop));
      pinBtnEl.setAttribute(
        'title',
        currentSettings.alwaysOnTop ? '已置顶 · 点击取消始终置顶' : '未置顶 · 点击开启始终置顶'
      );
    }

    if (titleTextEl) {
      const effMode = currentSettings.effectiveRenderMode ?? currentSettings.renderMode;
      titleTextEl.textContent =
        effMode === 'preview2d'
          ? 'KemiHolo 2D'
          : effMode === 'sbs'
            ? 'KemiHolo SBS'
            : 'KemiHolo 3D';
    }

    if (ctxCharacterLabelEl) {
      ctxCharacterLabelEl.textContent =
        currentSettings.characterVisible !== false
          ? '👤 隐藏 3D 角色模型'
          : '👤 显示 3D 角色模型';
    }

    if (ctxPedestalLabelEl) {
      ctxPedestalLabelEl.textContent =
        currentSettings.pedestalVisible !== false
          ? '💿 隐藏角色脚下底座'
          : '💿 显示角色脚下底座';
    }

    if (ctxSpectrumLabelEl) {
      ctxSpectrumLabelEl.textContent =
        currentSettings.spectrumEnabled !== false
          ? '📊 关闭背景频谱特效'
          : '📊 开启背景频谱特效';
    }

    syncCustomBackgroundDOM();
    syncQuickAskOptionsUI();
    syncMusicBarUI();
  }

  function patchHoloSettings(patch: SettingsPatch): void {
    if (window.kemiAPI) {
      void window.kemiAPI.updateSettings(patch);
      return;
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'update_settings', payload: patch }));
    }
  }

  // --- Right-Click Context Menu ---
  function openContextMenuAt(clientX: number, clientY: number): void {
    if (!ctxMenuEl || !is2dInteractiveMode() || isFullscreenShowcase()) return;
    if (ctxCharacterLabelEl) {
      ctxCharacterLabelEl.textContent =
        currentSettings.characterVisible !== false
          ? '👤 隐藏 3D 角色模型'
          : '👤 显示 3D 角色模型';
    }
    if (ctxPedestalLabelEl) {
      ctxPedestalLabelEl.textContent =
        currentSettings.pedestalVisible !== false
          ? '💿 隐藏角色脚下底座'
          : '💿 显示角色脚下底座';
    }
    if (ctxSpectrumLabelEl) {
      ctxSpectrumLabelEl.textContent =
        currentSettings.spectrumEnabled !== false
          ? '📊 关闭背景频谱特效'
          : '📊 开启背景频谱特效';
    }
    ctxMenuEl.classList.add('open');
    const menuW = ctxMenuEl.offsetWidth || 218;
    const menuH = ctxMenuEl.offsetHeight || 132;
    const clampedX = Math.max(8, Math.min(clientX, window.innerWidth - menuW - 8));
    const clampedY = Math.max(8, Math.min(clientY, window.innerHeight - menuH - 8));
    ctxMenuEl.style.left = `${clampedX}px`;
    ctxMenuEl.style.top = `${clampedY}px`;
  }

  function closeContextMenu(): void {
    ctxMenuEl?.classList.remove('open');
  }

  window.addEventListener('contextmenu', (e) => {
    if (isFullscreenShowcase()) {
      e.preventDefault();
      return;
    }
    if (!is2dInteractiveMode()) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.closest('#quick-ask-input') ||
        target.closest('.qa-messages') ||
        target.closest('#holo-agy-hud'))
    ) {
      return;
    }
    e.preventDefault();
    openContextMenuAt(e.clientX, e.clientY);
  });

  window.addEventListener('pointerdown', (e) => {
    const target = e.target as HTMLElement | null;
    if (ctxMenuEl?.classList.contains('open') && (!target || !target.closest('#holo-context-menu'))) {
      closeContextMenu();
    }
  });

  // --- Shared Desktop Voice Input (`🎤`) -> Native Windows 11 Neural Voice Typing (`Win + H` / `TextInputHost`) ---
  type DesktopVoiceTarget = 'quick-ask' | 'session';
  let voiceListeningTarget: DesktopVoiceTarget | null = null;
  let voiceActiveResetTimer: number | null = null;

  async function callTriggerWinVoiceApi(
    target: DesktopVoiceTarget
  ): Promise<{ ok: boolean; triggerMs?: number; elapsedMs?: number; error?: string }> {
    const extApi = window.kemiAPI as
      | (KemiElectronAPI & {
          triggerWinVoiceTyping?: (
            t?: DesktopVoiceTarget
          ) => Promise<{ ok: boolean; triggerMs?: number; elapsedMs?: number; error?: string }>;
        })
      | undefined;
    if (extApi?.triggerWinVoiceTyping) {
      return extApi.triggerWinVoiceTyping(target);
    }
    const resp = await fetch(`${LOCAL_SERVER_HTTP_URL}/trigger-win-voice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target }),
    });
    return (await resp.json()) as {
      ok: boolean;
      triggerMs?: number;
      elapsedMs?: number;
      error?: string;
    };
  }

  function getVoiceElements(target: DesktopVoiceTarget): {
    inputEl: HTMLInputElement | null;
    btnEl: HTMLButtonElement | null;
    defaultPlaceholder: string;
  } {
    if (target === 'session') {
      return {
        inputEl: hudSessionInputEl,
        btnEl: hudSessionVoiceBtnEl,
        defaultPlaceholder: '在此会话内语音或打字追问，按 Enter 发送...',
      };
    }
    return {
      inputEl: qaInputEl,
      btnEl: qaVoiceBtnEl,
      defaultPlaceholder: '语音或打字提问，按 Enter 发送...',
    };
  }

  function clearVoiceListeningHighlight(target?: DesktopVoiceTarget): void {
    if (target && voiceListeningTarget !== target) return;
    if (voiceActiveResetTimer !== null) {
      window.clearTimeout(voiceActiveResetTimer);
      voiceActiveResetTimer = null;
    }
    voiceListeningTarget = null;
    syncVoiceButtonsUI();
  }

  function bumpVoiceListeningTimeout(): void {
    if (voiceActiveResetTimer !== null) {
      window.clearTimeout(voiceActiveResetTimer);
    }
    voiceActiveResetTimer = window.setTimeout(() => {
      voiceActiveResetTimer = null;
      voiceListeningTarget = null;
      syncVoiceButtonsUI();
    }, 18000);
  }

  function syncVoiceButtonsUI(): void {
    for (const target of ['quick-ask', 'session'] as const) {
      const { inputEl, btnEl, defaultPlaceholder } = getVoiceElements(target);
      const isListening = voiceListeningTarget === target;
      if (btnEl) {
        btnEl.classList.toggle('listening', isListening);
        btnEl.classList.remove('transcribing');
        btnEl.setAttribute('aria-pressed', isListening ? 'true' : 'false');
        btnEl.title = isListening
          ? '🎙️ Win11 神经网络语音听写已唤起，请直接说话（按 Enter 发送）'
          : '唤起 Win11 神经网络语音听写 (Win+H)';
      }
      if (inputEl) {
        inputEl.placeholder = isListening
          ? '🎙️ 请直接说话，文字将实时流入… 按 Enter 发送'
          : defaultPlaceholder;
      }
    }
  }

  function focusInputCaretAtEnd(inputEl: HTMLInputElement): void {
    inputEl.focus();
    const len = inputEl.value.length;
    try {
      inputEl.setSelectionRange(len, len);
      inputEl.scrollLeft = inputEl.scrollWidth;
    } catch {
      // ignore
    }
  }

  function applyVoiceTextToInput(text: string, target: DesktopVoiceTarget = 'quick-ask'): void {
    const clean = text.trim();
    if (!clean) return;
    const { inputEl } = getVoiceElements(target);
    if (!inputEl) return;
    const existing = inputEl.value.trim();
    inputEl.value = existing ? `${existing} ${clean}` : clean;
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    focusInputCaretAtEnd(inputEl);
  }

  async function triggerWin11VoiceTyping(
    target: DesktopVoiceTarget
  ): Promise<{ ok: boolean; triggerMs?: number; elapsedMs?: number; error?: string }> {
    const { inputEl } = getVoiceElements(target);
    if (inputEl) {
      focusInputCaretAtEnd(inputEl);
    }

    voiceListeningTarget = target;
    syncVoiceButtonsUI();
    bumpVoiceListeningTimeout();
    showShowcaseToast('🎙️ 已唤起 Win11 神经网络语音听写，请直接说话…');

    try {
      const res = await callTriggerWinVoiceApi(target);
      if (inputEl && document.activeElement !== inputEl) {
        focusInputCaretAtEnd(inputEl);
      }
      if (!res.ok) {
        clearVoiceListeningHighlight(target);
        showShowcaseToast(`⚠️ ${res.error || '未能唤起系统语音听写，请按 Win+H 试一下'}`);
      }
      return res;
    } catch (err) {
      clearVoiceListeningHighlight(target);
      const msg = err instanceof Error ? err.message : String(err);
      showShowcaseToast(`⚠️ 唤起语音听写失败 (${msg})，可按 Win+H 键入`);
      return { ok: false, error: msg };
    }
  }

  // Live streaming listener as Windows 11 Neural Voice Typing (`TextInputHost`) dictates Chinese/English + punctuation directly into the `<input>`
  qaInputEl?.addEventListener('input', () => {
    if (voiceListeningTarget === 'quick-ask') {
      bumpVoiceListeningTimeout();
    }
    if (qaSendBtnEl && !quickAskBusy) {
      qaSendBtnEl.disabled = false;
    }
    if (qaInputEl) {
      qaInputEl.scrollLeft = qaInputEl.scrollWidth;
    }
  });

  hudSessionInputEl?.addEventListener('input', () => {
    if (voiceListeningTarget === 'session') {
      bumpVoiceListeningTimeout();
    }
    if (hudSessionSendBtnEl && !activeHudSession?.sending) {
      hudSessionSendBtnEl.disabled = false;
    }
    if (hudSessionInputEl) {
      hudSessionInputEl.scrollLeft = hudSessionInputEl.scrollWidth;
    }
  });

  // Initialize updated Win11 voice button tooltips immediately
  syncVoiceButtonsUI();

  // --- Lightweight Slash Command (`/命令`) Quick-Hint & Autocomplete Popup ---
  const SLASH_COMMAND_HINTS: ReadonlyArray<{ cmd: string; desc: string }> = [
    { cmd: '/上线', desc: '刷新 AGY 连接并注册多端全息中枢' },
    { cmd: '/compact', desc: '压缩当前会话上下文，释放窗口空间' },
    { cmd: '/plan', desc: '先制定清晰方案再动手执行' },
    { cmd: '/goal', desc: '围绕目标自主推进与端到端验证' },
    { cmd: '/boost', desc: '深度强化分析与高质量实现' },
    { cmd: '/teamwork', desc: '多子智能体分工协作并行执行' },
    { cmd: '/grill-me', desc: '深度追问澄清需求边界与细节' },
    { cmd: '/learn', desc: '归纳提炼当前项目经验或新技能' },
    { cmd: '/automation', desc: '创建或诊断定时后台自动化任务' },
    { cmd: '/plugin', desc: '管理与配置 Antigravity 插件' },
    { cmd: '/theme', desc: '切换或定制界面主题风格' },
  ];

  function bindSlashCommandAutocomplete(
    inputEl: HTMLInputElement | null,
    popupEl: HTMLElement | null
  ): { close: () => void } {
    if (!inputEl || !popupEl) return { close: () => {} };
    let filtered: Array<{ cmd: string; desc: string }> = [];
    let activeIdx = 0;
    let arrowSelected = false;

    const close = () => {
      filtered = [];
      activeIdx = 0;
      arrowSelected = false;
      popupEl.classList.remove('open');
      popupEl.innerHTML = '';
    };

    const applyCmd = (cmd: string) => {
      inputEl.value = `${cmd} `;
      close();
      focusInputCaretAtEnd(inputEl);
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    };

    const render = () => {
      const raw = inputEl.value;
      const trimmedLeft = raw.replace(/^\s+/, '');
      if (!trimmedLeft.startsWith('/') || /\s/.test(trimmedLeft)) {
        close();
        return;
      }
      const q = trimmedLeft.toLowerCase();
      filtered = SLASH_COMMAND_HINTS.filter((item) => item.cmd.toLowerCase().startsWith(q));
      if (filtered.length === 0) {
        close();
        return;
      }
      if (activeIdx >= filtered.length) activeIdx = 0;
      popupEl.innerHTML =
        `<div class="slash-cmd-header">⚡ Antigravity 斜杠技能命令（点击填入，任意 /命令 均直通触发）</div>` +
        filtered
          .map(
            (item, idx) =>
              `<button type="button" class="slash-cmd-item ${idx === activeIdx ? 'active' : ''}" data-slash-cmd="${escapeHtml(item.cmd)}" role="option" aria-selected="${idx === activeIdx ? 'true' : 'false'}">` +
              `<span class="slash-cmd-token">${escapeHtml(item.cmd)}</span>` +
              `<span class="slash-cmd-desc">${escapeHtml(item.desc)}</span>` +
              `</button>`
          )
          .join('');
      popupEl.classList.add('open');
    };

    inputEl.addEventListener('input', () => {
      arrowSelected = false;
      render();
    });

    inputEl.addEventListener('focus', () => {
      render();
    });

    // Capture keydown BEFORE the Send Enter listener so Arrow/Tab/Escape work cleanly
    inputEl.addEventListener(
      'keydown',
      (e) => {
        if (!popupEl.classList.contains('open') || filtered.length === 0) return;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          activeIdx = (activeIdx + 1) % filtered.length;
          arrowSelected = true;
          render();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          activeIdx = (activeIdx - 1 + filtered.length) % filtered.length;
          arrowSelected = true;
          render();
        } else if (e.key === 'Tab') {
          e.preventDefault();
          applyCmd(filtered[activeIdx].cmd);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          close();
        } else if (e.key === 'Enter' && !e.shiftKey) {
          const val = inputEl.value.trim();
          if (val === '/' || arrowSelected) {
            e.preventDefault();
            e.stopImmediatePropagation();
            applyCmd(filtered[activeIdx].cmd);
          } else {
            close();
          }
        }
      },
      true
    );

    popupEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const btn = (e.target as HTMLElement | null)?.closest('[data-slash-cmd]') as HTMLElement | null;
      const cmd = btn?.getAttribute('data-slash-cmd');
      if (cmd) applyCmd(cmd);
    });

    window.addEventListener('pointerdown', (e) => {
      const t = e.target as Node | null;
      if (popupEl.classList.contains('open') && t && !popupEl.contains(t) && t !== inputEl) {
        close();
      }
    });

    return { close };
  }

  const qaSlashHelper = bindSlashCommandAutocomplete(qaInputEl, qaSlashPopupEl);
  const hudSlashHelper = bindSlashCommandAutocomplete(hudSessionInputEl, hudSessionSlashPopupEl);

  // --- Left-Click Firefly Live AGY Status HUD (Gemini Quotas & Active Conversations + In-Session Chat) ---
  interface ActiveHudSessionState {
    id: string;
    title: string;
    deviceId: string;
    deviceName: string;
    isLocal: boolean;
    runState: string;
    statusText: string;
    messages: QuickAskMessage[];
    optimisticMessages: QuickAskMessage[];
    loading: boolean;
    sending: boolean;
    lastRenderSig: string;
  }

  let activeHudSession: ActiveHudSessionState | null = null;
  let hudSessionPollTimer: number | null = null;

  async function fetchAgyHudStatusApi(): Promise<AgyHudStatusResponse> {
    if (window.kemiAPI) {
      return window.kemiAPI.getAgyHudStatus();
    }
    const resp = await fetch(`${LOCAL_SERVER_HTTP_URL}/agy-hud-status`);
    return (await resp.json()) as AgyHudStatusResponse;
  }

  async function fetchAgySessionDetailApi(
    payload: AgySessionDetailPayload
  ): Promise<AgySessionDetailResponse> {
    if (window.kemiAPI) {
      return window.kemiAPI.getAgySessionDetail(payload);
    }
    const qs = new URLSearchParams({
      conversationId: payload.conversationId,
      deviceId: payload.deviceId || '',
      isLocal: payload.isLocal !== false ? '1' : '0',
    });
    const resp = await fetch(`${LOCAL_SERVER_HTTP_URL}/agy-session-detail?${qs.toString()}`);
    return (await resp.json()) as AgySessionDetailResponse;
  }

  async function sendAgySessionReplyApi(
    payload: AgySessionReplyPayload
  ): Promise<AgySessionReplyResponse> {
    if (window.kemiAPI) {
      return window.kemiAPI.sendAgySessionReply(payload);
    }
    const resp = await fetch(`${LOCAL_SERVER_HTTP_URL}/agy-session-reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return (await resp.json()) as AgySessionReplyResponse;
  }

  async function manageAgySessionApi(
    payload: AgyManageSessionPayload
  ): Promise<AgyManageSessionResponse> {
    if (window.kemiAPI?.manageAgySession) {
      return window.kemiAPI.manageAgySession(payload);
    }
    const resp = await fetch(`${LOCAL_SERVER_HTTP_URL}/agy-session-manage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return (await resp.json()) as AgyManageSessionResponse;
  }

  async function handleHudSessionLifecycleClick(
    action: AgyManageSessionAction,
    conv: {
      id: string;
      title: string;
      deviceId?: string;
      isLocalDevice?: boolean;
    },
    bypassConfirm = false
  ): Promise<AgyManageSessionResponse> {
    const convKey = `${conv.deviceId || 'local'}:${conv.id}`;
    if (hudManagingIds.has(convKey)) {
      return { ok: false, message: '会话操作进行中' };
    }
    if (action === 'delete' && !bypassConfirm) {
      if (!hudDeleteConfirmTimers.has(convKey)) {
        const timer = window.setTimeout(() => {
          hudDeleteConfirmTimers.delete(convKey);
          renderAgyHud();
        }, 3000);
        hudDeleteConfirmTimers.set(convKey, timer);
        renderAgyHud();
        return { ok: true, message: '等待二次确认删除' };
      }
      const existing = hudDeleteConfirmTimers.get(convKey);
      if (existing !== undefined) window.clearTimeout(existing);
      hudDeleteConfirmTimers.delete(convKey);
    }

    hudManagingIds.add(convKey);
    renderAgyHud();
    try {
      const res = await manageAgySessionApi({
        action,
        conversationId: conv.id,
        deviceId: conv.deviceId || null,
        isLocal: conv.isLocalDevice !== false,
      });
      if (res.ok && agyHudData) {
        if (action === 'delete') {
          agyHudData.conversations = agyHudData.conversations.filter(
            (c) => `${c.deviceId || 'local'}:${c.id}` !== convKey
          );
          if (activeHudSession?.id === conv.id) closeHudSession();
        } else {
          const item = agyHudData.conversations.find(
            (c) => `${c.deviceId || 'local'}:${c.id}` === convKey
          );
          if (item) item.archived = action === 'archive';
        }
        showShowcaseToast(res.message);
        window.setTimeout(() => {
          void refreshAgyHudNow();
        }, 350);
      } else if (!res.ok) {
        showShowcaseToast(`⚠️ ${res.message || '会话操作失败'}`);
      }
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showShowcaseToast(`⚠️ 会话操作异常：${msg}`);
      return { ok: false, message: msg };
    } finally {
      hudManagingIds.delete(convKey);
      renderAgyHud();
    }
  }

  function stopHudSessionPolling(): void {
    if (hudSessionPollTimer !== null) {
      window.clearInterval(hudSessionPollTimer);
      hudSessionPollTimer = null;
    }
  }

  function syncHudViewMode(): void {
    const inSession = activeHudSession !== null;
    if (agyHudBodyEl) {
      agyHudBodyEl.style.display = inSession ? 'none' : 'flex';
    }
    if (agyHudSessionViewEl) {
      agyHudSessionViewEl.style.display = inSession ? 'flex' : 'none';
    }
  }

  function renderActiveHudSessionView(forceScrollBottom = false): void {
    syncHudViewMode();
    if (!activeHudSession) return;

    const sess = activeHudSession;
    const isRunning = sess.runState === 'RUN_STATE_RUNNING';

    if (hudSessionTitleEl) {
      hudSessionTitleEl.textContent = sess.title || `会话 ${sess.id.slice(0, 8)}`;
      hudSessionTitleEl.title = sess.title || sess.id;
    }
    if (hudSessionDeviceBadgeEl) {
      const icon = sess.isLocal ? '💻' : '🖥️';
      hudSessionDeviceBadgeEl.className = `hud-device-badge ${sess.isLocal ? 'is-local' : 'is-remote'}`;
      hudSessionDeviceBadgeEl.textContent = `${icon} ${sess.deviceName}`;
    }
    if (hudSessionStatusBadgeEl) {
      hudSessionStatusBadgeEl.className = `hud-conv-status ${isRunning ? 'active' : ''}`;
      hudSessionStatusBadgeEl.textContent = isRunning ? '🟢 运行中' : sess.statusText || '空闲';
    }
    if (hudSessionLivebarEl) {
      hudSessionLivebarEl.classList.toggle('active', isRunning || sess.sending);
    }
    if (hudSessionSendBtnEl) {
      hudSessionSendBtnEl.disabled = sess.sending;
    }

    if (!hudSessionMessagesEl) return;
    const combined = [...sess.messages, ...sess.optimisticMessages];
    const sig = `${sess.loading ? 'L' : 'R'}|${isRunning ? '1' : '0'}|${combined.length}|${combined
      .map((m) => `${m.role}:${m.text.length}:${m.text.slice(-18)}`)
      .join(';')}`;

    if (!forceScrollBottom && sig === sess.lastRenderSig) {
      return;
    }
    const wasNearBottom =
      forceScrollBottom ||
      hudSessionMessagesEl.scrollHeight -
        hudSessionMessagesEl.scrollTop -
        hudSessionMessagesEl.clientHeight <
        64;
    sess.lastRenderSig = sig;

    if (sess.loading && combined.length === 0) {
      hudSessionMessagesEl.innerHTML = '<div class="hud-empty">⚡ 正在加载该会话的实时对话记录…</div>';
      return;
    }
    if (combined.length === 0) {
      hudSessionMessagesEl.innerHTML =
        '<div class="hud-empty">暂无历史消息气泡，可直接在下方语音或打字发送追问～</div>';
      return;
    }

    hudSessionMessagesEl.innerHTML = combined
      .map(
        (m) =>
          `<div class="qa-bubble ${m.role === 'user' ? 'user' : 'assistant'}">${escapeHtml(
            stripRoleCardPrefixFromDisplay(m.text)
          )}</div>`
      )
      .join('');

    if (wasNearBottom) {
      hudSessionMessagesEl.scrollTop = hudSessionMessagesEl.scrollHeight;
    }
  }

  async function pollActiveHudSessionOnce(forceScrollBottom = false): Promise<void> {
    if (!activeHudSession) return;
    const targetId = activeHudSession.id;
    try {
      const detail = await fetchAgySessionDetailApi({
        conversationId: activeHudSession.id,
        deviceId: activeHudSession.deviceId,
        isLocal: activeHudSession.isLocal,
      });
      if (!activeHudSession || activeHudSession.id !== targetId) return;
      activeHudSession.loading = false;
      if (detail.ok) {
        if (detail.title) activeHudSession.title = detail.title;
        if (detail.deviceName) activeHudSession.deviceName = detail.deviceName;
        activeHudSession.runState = detail.runState || 'RUN_STATE_IDLE';
        activeHudSession.statusText =
          activeHudSession.runState === 'RUN_STATE_RUNNING' ? '🟢 运行中' : '已同步';
        const realMsgs = Array.isArray(detail.messages) ? detail.messages : [];
        activeHudSession.messages = realMsgs;
        if (activeHudSession.optimisticMessages.length > 0 && realMsgs.length > 0) {
          activeHudSession.optimisticMessages = activeHudSession.optimisticMessages.filter(
            (om) =>
              !realMsgs.some(
                (rm) =>
                  rm.role === 'user' &&
                  stripRoleCardPrefixFromDisplay(rm.text).trim() === om.text.trim()
              )
          );
        }
      }
      renderActiveHudSessionView(forceScrollBottom);
    } catch {
      if (activeHudSession && activeHudSession.id === targetId) {
        activeHudSession.loading = false;
        renderActiveHudSessionView(forceScrollBottom);
      }
    }
  }

  async function openHudSessionByItem(conv: {
    id: string;
    title: string;
    deviceId?: string;
    deviceName?: string;
    isLocalDevice?: boolean;
    runState?: string;
    statusText?: string;
  }): Promise<boolean> {
    if (!conv.id) return false;
    clearVoiceListeningHighlight('session');
    stopHudSessionPolling();
    activeHudSession = {
      id: conv.id,
      title: conv.title || `会话 ${conv.id.slice(0, 8)}`,
      deviceId: conv.deviceId || '',
      deviceName: conv.deviceName || '本机设备',
      isLocal: conv.isLocalDevice !== false,
      runState: conv.runState || 'RUN_STATE_IDLE',
      statusText: conv.statusText || '同步中',
      messages: [],
      optimisticMessages: [],
      loading: true,
      sending: false,
      lastRenderSig: '',
    };
    renderActiveHudSessionView(true);
    window.setTimeout(() => hudSessionInputEl?.focus(), 30);
    await pollActiveHudSessionOnce(true);
    hudSessionPollTimer = window.setInterval(() => {
      if (agyHudOpen && activeHudSession) {
        void pollActiveHudSessionOnce(false);
      }
    }, 2500);
    return true;
  }

  async function openHudSessionById(conversationId: string): Promise<boolean> {
    const cleanId = conversationId.trim();
    if (!cleanId) return false;
    if (!agyHudOpen) {
      await openAgyHud();
    } else if (!agyHudData) {
      await refreshAgyHudNow();
    }
    const found = (agyHudData?.conversations || []).find((c) => c.id === cleanId);
    if (found) {
      return openHudSessionByItem(found);
    }
    return openHudSessionByItem({
      id: cleanId,
      title: `会话 ${cleanId.slice(0, 8)}`,
      isLocalDevice: true,
    });
  }

  function closeHudSession(): void {
    clearVoiceListeningHighlight('session');
    stopHudSessionPolling();
    activeHudSession = null;
    syncHudViewMode();
    renderAgyHud();
  }

  async function sendActiveHudSessionReply(overrideText?: string): Promise<boolean> {
    if (!activeHudSession || activeHudSession.sending) return false;
    const text = (overrideText !== undefined ? overrideText : hudSessionInputEl?.value ?? '').trim();
    if (!text) return false;
    clearVoiceListeningHighlight('session');
    hudSlashHelper.close();
    if (hudSessionInputEl && overrideText === undefined) {
      hudSessionInputEl.value = '';
    }

    const sess = activeHudSession;
    sess.sending = true;
    sess.runState = 'RUN_STATE_RUNNING';
    sess.optimisticMessages.push({ role: 'user', text });
    renderActiveHudSessionView(true);

    try {
      const res = await sendAgySessionReplyApi({
        conversationId: sess.id,
        deviceId: sess.deviceId,
        isLocal: sess.isLocal,
        text,
      });
      if (!res.ok) {
        sess.optimisticMessages.pop();
        sess.sending = false;
        showShowcaseToast(`⚠️ ${res.error || '发送会话追问失败'}`);
        renderActiveHudSessionView(true);
        return false;
      }
      sess.sending = false;
      sess.runState = 'RUN_STATE_RUNNING';
      if (Array.isArray(res.messages) && res.messages.length > 0) {
        sess.messages = res.messages;
        sess.optimisticMessages = sess.optimisticMessages.filter(
          (om) =>
            !res.messages!.some(
              (rm) =>
                rm.role === 'user' &&
                stripRoleCardPrefixFromDisplay(rm.text).trim() === om.text.trim()
            )
        );
      }
      renderActiveHudSessionView(true);
      window.setTimeout(() => {
        void pollActiveHudSessionOnce(false);
      }, 900);
      return true;
    } catch (err) {
      sess.optimisticMessages.pop();
      sess.sending = false;
      showShowcaseToast(`⚠️ 发送异常：${err instanceof Error ? err.message : String(err)}`);
      renderActiveHudSessionView(true);
      return false;
    }
  }

  function renderQuotaRingSvg(bucket: AgyQuotaBucketItem): string {
    const r = 6.6;
    const circ = 2 * Math.PI * r;
    const pct = Math.max(0, Math.min(100, bucket.remainingPercent));
    const dashOffset = circ * (1 - pct / 100);
    return `
      <svg class="hud-ring-svg" viewBox="0 0 18 18" aria-hidden="true">
        <circle class="hud-ring-track" cx="9" cy="9" r="${r.toFixed(2)}"></circle>
        <circle
          class="hud-ring-fill tier-${bucket.tier}"
          cx="9"
          cy="9"
          r="${r.toFixed(2)}"
          stroke-dasharray="${circ.toFixed(2)}"
          stroke-dashoffset="${dashOffset.toFixed(2)}"
        ></circle>
      </svg>`;
  }

  function renderAgyHud(): void {
    if (!agyHudBodyEl) return;
    if (agyHudPlanEl) {
      if (agyHudData?.planName) {
        const isUltra =
          agyHudData.planTier === 'ultra' || /\bultra\b/i.test(agyHudData.planName);
        agyHudPlanEl.classList.toggle('tier-ultra', isUltra);
        agyHudPlanEl.textContent = isUltra ? '✦ ULTRA' : agyHudData.planName;
        agyHudPlanEl.title = agyHudData.planName;
        agyHudPlanEl.style.display = 'inline-flex';
      } else {
        agyHudPlanEl.classList.remove('tier-ultra');
        agyHudPlanEl.style.display = 'none';
      }
    }

    if (agyHudLoading && !agyHudData) {
      agyHudBodyEl.innerHTML = '<div class="hud-empty">⚡ 正在同步本地 AGY 用量与跨设备会话…</div>';
      return;
    }

    if (!agyHudData) {
      agyHudBodyEl.innerHTML = '<div class="hud-empty">暂无状态数据</div>';
      return;
    }

    const groups = agyHudData.quotaGroups ?? [];
    let quotasHtml = '';
    if (groups.length > 0) {
      quotasHtml = `<div class="hud-quota-list">${groups
        .map(
          (grp) => `
          <div class="hud-usage-group-card" data-quota-group="${escapeHtml(grp.groupId)}">
            <div class="hud-usage-group-head">
              <span class="hud-usage-group-title">${escapeHtml(grp.title)}</span>
              <span class="hud-usage-group-sub">${escapeHtml(grp.zhSubtitle)}</span>
            </div>
            <div class="hud-buckets-grid">
              ${grp.buckets
                .map((b) => {
                  const resetLine = b.resetEnText
                    ? `${b.resetEnText} · ${b.resetText}`
                    : b.resetText;
                  return `
                  <div class="hud-bucket-row" data-bucket-id="${escapeHtml(b.bucketId)}">
                    <div class="hud-bucket-main">
                      <div class="hud-bucket-left">
                        <span class="hud-bucket-label">
                          ${escapeHtml(b.shortLabel)}
                          <span class="hud-bucket-zh">${escapeHtml(b.zhLabel)}</span>
                        </span>
                        <span class="hud-bucket-reset">${escapeHtml(resetLine)}</span>
                      </div>
                      <div class="hud-bucket-right">
                        <span class="hud-pct-badge tier-${b.tier}">剩余 ${b.remainingPercent}%</span>
                        ${renderQuotaRingSvg(b)}
                      </div>
                    </div>
                    <div class="hud-bar-track">
                      <div class="hud-bar-fill tier-${b.tier}" style="width: ${Math.max(2, Math.min(100, b.remainingPercent))}%;"></div>
                    </div>
                  </div>`;
                })
                .join('')}
            </div>
          </div>`
        )
        .join('')}</div>`;
    } else if (agyHudData.quotas.length > 0) {
      quotasHtml = `<div class="hud-quota-list">${agyHudData.quotas
        .map(
          (q) => `
          <div class="hud-quota-card" data-family="${escapeHtml(q.family)}">
            <div class="hud-quota-top">
              <span class="hud-model-name">${escapeHtml(q.label)}</span>
              <div class="hud-quota-meta">
                <span class="hud-reset-text">${escapeHtml(q.resetText)}</span>
                <span class="hud-pct-badge tier-${q.tier}">剩余 ${q.remainingPercent}%</span>
              </div>
            </div>
            <div class="hud-bar-track">
              <div class="hud-bar-fill tier-${q.tier}" style="width: ${Math.max(2, Math.min(100, q.remainingPercent))}%;"></div>
            </div>
          </div>`
        )
        .join('')}</div>`;
    } else {
      quotasHtml = `<div class="hud-empty">${escapeHtml(agyHudData.error || '未读取到 AGY 模型额度（请确认 Antigravity 正在运行）')}</div>`;
    }

    const allConvs = agyHudData.conversations || [];
    const deviceSummaries = agyHudData.devices || [];

    // Ensure selected filter is still valid if device list changed
    if (
      agyHudDeviceFilter !== 'all' &&
      !allConvs.some((c) => (c.deviceName || '本机设备') === agyHudDeviceFilter) &&
      !deviceSummaries.some((d) => d.name === agyHudDeviceFilter)
    ) {
      agyHudDeviceFilter = 'all';
    }

    const deviceScopedConvs =
      agyHudDeviceFilter === 'all'
        ? allConvs
        : allConvs.filter((c) => (c.deviceName || '本机设备') === agyHudDeviceFilter);

    const activeScopedCount = deviceScopedConvs.filter((c) => !c.archived).length;
    const archivedScopedCount = deviceScopedConvs.filter((c) => Boolean(c.archived)).length;
    const wantArchived = agyHudArchiveFilter === 'archived';
    const filteredConvs = deviceScopedConvs.filter((c) => Boolean(c.archived) === wantArchived);

    const allActiveTotal = allConvs.filter((c) => !c.archived).length;
    const allArchivedTotal = allConvs.filter((c) => Boolean(c.archived)).length;
    const allTabCount = wantArchived ? allArchivedTotal : allActiveTotal;

    const deviceTabsHtml =
      deviceSummaries.length > 0
        ? `<div class="hud-device-tabs">
            <button type="button" class="hud-device-chip ${agyHudDeviceFilter === 'all' ? 'active' : ''}" data-device-filter="all" title="活跃 ${allActiveTotal} · 已归档 ${allArchivedTotal}">
              🌐 全部设备 (${allTabCount})
            </button>
            ${deviceSummaries
              .map((d) => {
                const icon = d.isLocal ? '💻' : '🖥️';
                const devCount = wantArchived ? (d.archivedCount ?? 0) : d.totalCount;
                return `<button type="button" class="hud-device-chip ${agyHudDeviceFilter === d.name ? 'active' : ''}" data-device-filter="${escapeHtml(d.name)}" title="活跃 ${d.totalCount} · 已归档 ${d.archivedCount ?? 0}">
                  ${icon} ${escapeHtml(d.name)} (${devCount})
                </button>`;
              })
              .join('')}
          </div>`
        : '';

    const convsHtml =
      filteredConvs.length === 0
        ? `<div class="hud-empty">${
            wantArchived ? '该设备暂无已归档会话' : '该设备暂无活跃会话记录'
          }</div>`
        : `<div class="hud-conv-list">${filteredConvs
            .map((c) => {
              const devName = c.deviceName || '本机设备';
              const isLocal = c.isLocalDevice !== false;
              const devIcon = isLocal ? '💻' : '🖥️';
              const isArchived = Boolean(c.archived);
              const convKey = `${c.deviceId || 'local'}:${c.id}`;
              const isConfirming = hudDeleteConfirmTimers.has(convKey);
              const isBusy = hudManagingIds.has(convKey);
              const archivedHeaderHtml = isArchived
                ? `<div class="hud-archived-banner">
                    <span class="hud-archived-pill">📦 已归档</span>
                    <span class="hud-owner-badge ${isLocal ? 'is-local' : 'is-remote'}" title="归属设备：${escapeHtml(devName)}">${devIcon} ${escapeHtml(devName)}</span>
                  </div>`
                : '';
              const archiveActionBtn = isArchived
                ? `<button type="button" class="hud-act-btn unarchive" data-hud-conv-action="unarchive" data-conv-id="${escapeHtml(c.id)}" data-device-id="${escapeHtml(c.deviceId || '')}" data-is-local="${isLocal ? '1' : '0'}" ${isBusy ? 'disabled' : ''} title="恢复到活跃会话列表">↩️ 恢复</button>`
                : `<button type="button" class="hud-act-btn" data-hud-conv-action="archive" data-conv-id="${escapeHtml(c.id)}" data-device-id="${escapeHtml(c.deviceId || '')}" data-is-local="${isLocal ? '1' : '0'}" ${isBusy ? 'disabled' : ''} title="归档此会话">📦 归档</button>`;
              const deleteActionBtn = `<button type="button" class="hud-act-btn danger ${isConfirming ? 'confirming' : ''}" data-hud-conv-action="delete" data-conv-id="${escapeHtml(c.id)}" data-device-id="${escapeHtml(c.deviceId || '')}" data-is-local="${isLocal ? '1' : '0'}" ${isBusy ? 'disabled' : ''} title="${isConfirming ? '再次点击永久删除' : '删除此会话（二次确认）'}">${isConfirming ? '确认?' : '🗑️ 删除'}</button>`;

              return `
            <div
              class="hud-conv-item ${c.isActive ? 'is-active' : ''} ${isArchived ? 'is-archived' : ''}"
              role="button"
              tabindex="0"
              title="点击进入该会话查看对话并语音/文字追问"
              data-conv-id="${escapeHtml(c.id)}"
              data-conv-title="${escapeHtml(c.title)}"
              data-device-id="${escapeHtml(c.deviceId || '')}"
              data-device-name="${escapeHtml(devName)}"
              data-is-local="${isLocal ? '1' : '0'}"
              data-run-state="${escapeHtml(c.runState)}"
              data-status-text="${escapeHtml(c.statusText)}"
            >
              ${archivedHeaderHtml}
              <div class="hud-conv-top">
                <span class="hud-conv-title" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</span>
                <span class="hud-conv-status ${c.isActive ? 'active' : ''}">${escapeHtml(c.statusText)}</span>
              </div>
              <div class="hud-conv-top" style="gap: 6px; margin-top: 2px;">
                ${!isArchived ? `<span class="hud-device-badge ${isLocal ? 'is-local' : 'is-remote'}">${devIcon} ${escapeHtml(devName)}</span>` : ''}
                <span class="hud-conv-summary" style="flex: 1; min-width: 0;" title="${escapeHtml(c.summary)}">${escapeHtml(c.summary)}</span>
                <div class="hud-conv-actions">
                  ${archiveActionBtn}
                  ${deleteActionBtn}
                </div>
              </div>
            </div>`;
            })
            .join('')}</div>`;

    const updatedTimeStr = new Date(agyHudData.updatedAt).toLocaleTimeString();
    agyHudBodyEl.innerHTML = `
      <div>
        <div class="hud-section-title">
          <span>📊 用量 (周线 Weekly + 5小时线 5h)</span>
          <span>${escapeHtml(updatedTimeStr)}</span>
        </div>
        ${quotasHtml}
      </div>
      <div>
        <div class="hud-section-title" style="flex-wrap: wrap; gap: 6px;">
          <span>💬 多设备会话</span>
          <div class="hud-archive-switch" role="tablist" aria-label="活跃与已归档会话筛选">
            <button type="button" class="hud-archive-tab ${!wantArchived ? 'active' : ''}" data-hud-archive="active">💬 活跃 (${activeScopedCount})</button>
            <button type="button" class="hud-archive-tab ${wantArchived ? 'active' : ''}" data-hud-archive="archived">📦 已归档 (${archivedScopedCount})</button>
          </div>
        </div>
        ${deviceTabsHtml}
        ${convsHtml}
      </div>
    `;
  }

  agyHudBodyEl?.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    const archTab = target?.closest('.hud-archive-tab[data-hud-archive]') as HTMLElement | null;
    if (archTab) {
      e.stopPropagation();
      const nextArch = archTab.getAttribute('data-hud-archive') === 'archived' ? 'archived' : 'active';
      if (agyHudArchiveFilter !== nextArch) {
        agyHudArchiveFilter = nextArch;
        renderAgyHud();
      }
      return;
    }
    const actBtn = target?.closest('.hud-act-btn[data-hud-conv-action]') as HTMLElement | null;
    if (actBtn) {
      e.preventDefault();
      e.stopPropagation();
      const action = actBtn.getAttribute('data-hud-conv-action') as AgyManageSessionAction;
      const convId = actBtn.getAttribute('data-conv-id') || '';
      const deviceId = actBtn.getAttribute('data-device-id') || '';
      const isLocal = actBtn.getAttribute('data-is-local') !== '0';
      if (convId && (action === 'archive' || action === 'unarchive' || action === 'delete')) {
        const found = (agyHudData?.conversations || []).find(
          (c) => c.id === convId && (c.deviceId || '') === deviceId
        ) || (agyHudData?.conversations || []).find((c) => c.id === convId);
        void handleHudSessionLifecycleClick(
          action,
          found || {
            id: convId,
            title: `会话 ${convId.slice(0, 8)}`,
            deviceId,
            isLocalDevice: isLocal,
          }
        );
      }
      return;
    }
    const chip = target?.closest('.hud-device-chip[data-device-filter]') as HTMLElement | null;
    if (chip) {
      e.stopPropagation();
      const nextFilter = chip.getAttribute('data-device-filter') || 'all';
      agyHudDeviceFilter = nextFilter;
      renderAgyHud();
      return;
    }
    const convRow = target?.closest('.hud-conv-item[data-conv-id]') as HTMLElement | null;
    if (convRow) {
      e.stopPropagation();
      const convId = convRow.getAttribute('data-conv-id') || '';
      if (!convId) return;
      const found = (agyHudData?.conversations || []).find((c) => c.id === convId);
      if (found) {
        void openHudSessionByItem(found);
      } else {
        void openHudSessionByItem({
          id: convId,
          title: convRow.getAttribute('data-conv-title') || `会话 ${convId.slice(0, 8)}`,
          deviceId: convRow.getAttribute('data-device-id') || '',
          deviceName: convRow.getAttribute('data-device-name') || '本机设备',
          isLocalDevice: convRow.getAttribute('data-is-local') !== '0',
          runState: convRow.getAttribute('data-run-state') || 'RUN_STATE_IDLE',
          statusText: convRow.getAttribute('data-status-text') || '',
        });
      }
    }
  });

  hudSessionBackBtnEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeHudSession();
  });

  hudSessionVoiceBtnEl?.addEventListener('pointerdown', (e) => {
    // Prevent button pointerdown from blurring the input element
    e.preventDefault();
  });
  hudSessionVoiceBtnEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    void triggerWin11VoiceTyping('session');
  });

  hudSessionSendBtnEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    void sendActiveHudSessionReply();
  });

  hudSessionInputEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendActiveHudSessionReply();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      closeHudSession();
    }
  });

  async function refreshAgyHudNow(): Promise<void> {
    if (agyHudLoading) return;
    agyHudLoading = true;
    renderAgyHud();
    try {
      agyHudData = await fetchAgyHudStatusApi();
    } catch (err) {
      agyHudData = {
        ok: false,
        lsConnected: false,
        quotas: [],
        conversations: [],
        updatedAt: Date.now(),
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      agyHudLoading = false;
      renderAgyHud();
    }
  }

  function stopAgyHudAutoRefresh(): void {
    if (agyHudRefreshTimer !== null) {
      window.clearInterval(agyHudRefreshTimer);
      agyHudRefreshTimer = null;
    }
  }

  async function openAgyHud(): Promise<void> {
    if (!agyHudEl || !is2dInteractiveMode() || isFullscreenShowcase()) return;
    closeContextMenu();
    closeQuickAskDrawer();
    agyHudOpen = true;
    agyHudEl.classList.add('open');
    syncOverlayWalkPresence();
    stopAgyHudAutoRefresh();
    await refreshAgyHudNow();
    agyHudRefreshTimer = window.setInterval(() => {
      if (agyHudOpen) {
        void refreshAgyHudNow();
      }
    }, 4000);
  }

  function closeAgyHud(): void {
    const wasOpen = agyHudOpen;
    agyHudOpen = false;
    clearVoiceListeningHighlight('session');
    stopHudSessionPolling();
    activeHudSession = null;
    syncHudViewMode();
    stopAgyHudAutoRefresh();
    agyHudEl?.classList.remove('open');
    if (wasOpen) {
      syncOverlayWalkPresence();
    }
  }

  async function toggleAgyHud(): Promise<void> {
    if (agyHudOpen) {
      closeAgyHud();
    } else {
      await openAgyHud();
    }
  }

  agyHudRefreshBtnEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (activeHudSession) {
      void pollActiveHudSessionOnce(false);
    } else {
      void refreshAgyHudNow();
    }
  });

  agyHudCloseBtnEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeAgyHud();
  });

  // --- Quick-Ask Floating Drawer (Gemini Model + Effort + Role Card) ---
  function getActiveRoleCardDisplayName(): string {
    const raw = (currentSettings.customModelName || '流萤 3.0').trim();
    const cleaned = raw
      .replace(/^[🌟✨★💎🐾⚡🎭【\[\s]+/g, '')
      .replace(/^官方萌宠\s*[·・-]\s*/i, '')
      .replace(/\s*\([^)]*默认[^)]*\)\s*/g, '')
      .replace(/\.(pmx|glb|gltf|vrm)$/i, '')
      .replace(/_/g, ' · ')
      .trim();
    return cleaned || '流萤 3.0';
  }

  function getActivePersonaShortName(): string {
    const raw = (currentSettings.customModelName || '流萤').trim();
    const cleaned = raw
      .replace(/^[🌟✨★💎🐾⚡🎭【\[\s]+/g, '')
      .replace(/^官方萌宠\s*[·・-]\s*/i, '')
      .replace(/\s*\([^)]*默认[^)]*\)\s*/g, '')
      .replace(/\.(pmx|glb|gltf|vrm)$/i, '')
      .replace(/\s+\d+(\.\d+)?$/g, '')
      .replace(/_/g, ' · ')
      .trim();
    return cleaned || '流萤';
  }

  function resolveQuickAskModelId(
    family: QuickAskModelFamily,
    effort: QuickAskThinkingEffort
  ): string {
    if (family === 'carbon') {
      const clamped = effort === 'xhigh' ? 'high' : effort;
      return `gemini-4-carbon-${clamped}`;
    }
    if (family === 'hydrogen') return `gemini-4-hydrogen-${effort}`;
    if (family === 'neon') return `gemini-4-neon-${effort}`;
    return `gemini-helium-${effort}`;
  }

  function getQuickAskFamilyDisplayName(family: QuickAskModelFamily): string {
    if (family === 'hydrogen') return 'Hydrogen 氢 (极速)';
    if (family === 'helium') return 'Helium 氦 (均衡)';
    if (family === 'neon') return 'Neon 氖 (编码)';
    return 'Carbon 碳 (旗舰)';
  }

  function getCurrentQuickAskSignature(): string {
    const modelId = resolveQuickAskModelId(quickAskFamily, quickAskEffort);
    const personaKey = quickAskUseRoleCard ? getActivePersonaShortName() : 'plain';
    return `${modelId}|${personaKey}`;
  }

  function persistQuickAskPrefs(): void {
    try {
      window.localStorage.setItem(
        QUICK_ASK_PREFS_KEY,
        JSON.stringify({
          family: quickAskFamily,
          effort: quickAskEffort,
          useRoleCard: quickAskUseRoleCard,
        })
      );
    } catch {
      // ignore
    }
  }

  function syncQuickAskOptionsUI(): void {
    if (quickAskFamily === 'carbon' && quickAskEffort === 'xhigh') {
      quickAskEffort = 'high';
    }
    if (qaOptXHighEl) {
      qaOptXHighEl.disabled = quickAskFamily === 'carbon';
      qaOptXHighEl.textContent = quickAskFamily === 'carbon' ? 'XHigh (Carbon不支持)' : 'XHigh';
    }
    if (qaSelectFamilyEl) {
      qaSelectFamilyEl.value = quickAskFamily;
    }
    if (qaSelectEffortEl) {
      qaSelectEffortEl.value = quickAskEffort;
    }
    const roleDisplayName = getActiveRoleCardDisplayName();
    if (qaBtnRoleCardEl) {
      const stateSuffix = quickAskUseRoleCard ? '（已启用）' : '（已关闭）';
      qaBtnRoleCardEl.classList.toggle('active', quickAskUseRoleCard);
      qaBtnRoleCardEl.setAttribute('aria-pressed', quickAskUseRoleCard ? 'true' : 'false');
      qaBtnRoleCardEl.innerHTML = `🎭 角色卡：${escapeHtml(roleDisplayName)}<span class="qa-role-state">${stateSuffix}</span>`;
      qaBtnRoleCardEl.title = quickAskUseRoleCard
        ? `角色卡已开启：以「${roleDisplayName}」人设口吻回答（点击关闭）`
        : `角色卡已关闭：点击开启「${roleDisplayName}」沉浸角色卡口吻`;
    }
    if (qaHeaderTitleEl) {
      const famName = getQuickAskFamilyDisplayName(quickAskFamily);
      const effCap =
        quickAskEffort === 'xhigh'
          ? 'XHigh'
          : quickAskEffort.charAt(0).toUpperCase() + quickAskEffort.slice(1);
      qaHeaderTitleEl.textContent = `⚡ 快问 · ${famName} · ${effCap}`;
    }
  }

  function stripRoleCardPrefixFromDisplay(text: string): string {
    return text
      .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*?\[KEMI_ROLE_CARD_END\]\s*/g, '')
      .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*$/g, '')
      .trim();
  }

  function renderQuickAskMessages(): void {
    if (!qaMessagesEl) return;
    const personaName = getActivePersonaShortName();
    if (quickAskMessages.length === 0 && !quickAskBusy) {
      qaMessagesEl.innerHTML = `<div class="qa-empty">向${escapeHtml(personaName)}随手提个临时问题吧～<br />支持切换 Gemini 模型、思考强度与沉浸角色卡</div>`;
      return;
    }
    const famLabel = getQuickAskFamilyDisplayName(quickAskFamily);
    let html = quickAskMessages
      .map(
        (m) =>
          `<div class="qa-bubble ${m.role === 'user' ? 'user' : 'assistant'}">${escapeHtml(stripRoleCardPrefixFromDisplay(m.text))}</div>`
      )
      .join('');
    if (quickAskBusy) {
      const actorLabel = quickAskUseRoleCard ? personaName : famLabel;
      html += `<div class="qa-bubble assistant pending">✦ ${escapeHtml(actorLabel)} 正在用 ${escapeHtml(famLabel)} 思考中…</div>`;
    }
    qaMessagesEl.innerHTML = html;
    qaMessagesEl.scrollTop = qaMessagesEl.scrollHeight;
  }

  function stopQuickAskPolling(): void {
    if (quickAskPollTimer !== null) {
      window.clearTimeout(quickAskPollTimer);
      quickAskPollTimer = null;
    }
  }

  function openQuickAskDrawer(): void {
    closeContextMenu();
    closeAgyHud();
    if (!qaDrawerEl || isFullscreenShowcase()) return;
    syncQuickAskOptionsUI();
    qaDrawerEl.classList.add('open');
    syncOverlayWalkPresence();
    renderQuickAskMessages();
    window.setTimeout(() => {
      qaInputEl?.focus();
    }, 30);
  }

  function closeQuickAskDrawer(): void {
    const wasOpen = Boolean(qaDrawerEl?.classList.contains('open'));
    clearVoiceListeningHighlight('quick-ask');
    stopQuickAskPolling();
    quickAskBusy = false;
    if (qaSendBtnEl) qaSendBtnEl.disabled = false;
    qaDrawerEl?.classList.remove('open');
    if (wasOpen) {
      syncOverlayWalkPresence();
    }
  }

  function resetQuickAskSession(): void {
    stopQuickAskPolling();
    quickAskConvId = null;
    quickAskSessionSignature = '';
    quickAskPriorMessages = [];
    quickAskActiveConvMessages = [];
    quickAskMessages = [];
    quickAskBusy = false;
    if (qaSendBtnEl) qaSendBtnEl.disabled = false;
    renderQuickAskMessages();
    qaInputEl?.focus();
  }

  function applyQuickAskOptionsChange(opts: {
    family?: QuickAskModelFamily;
    effort?: QuickAskThinkingEffort;
    useRoleCard?: boolean;
  }): void {
    if (opts.family) quickAskFamily = opts.family;
    if (opts.effort) quickAskEffort = opts.effort;
    if (typeof opts.useRoleCard === 'boolean') quickAskUseRoleCard = opts.useRoleCard;
    syncQuickAskOptionsUI();
    persistQuickAskPrefs();
    renderQuickAskMessages();
  }

  qaSelectFamilyEl?.addEventListener('change', () => {
    const val = qaSelectFamilyEl.value as QuickAskModelFamily;
    applyQuickAskOptionsChange({ family: val });
  });

  qaSelectEffortEl?.addEventListener('change', () => {
    const val = qaSelectEffortEl.value as QuickAskThinkingEffort;
    applyQuickAskOptionsChange({ effort: val });
  });

  qaBtnRoleCardEl?.addEventListener('click', () => {
    applyQuickAskOptionsChange({ useRoleCard: !quickAskUseRoleCard });
  });

  async function callQuickAskSendApi(payload: QuickAskSendPayload): Promise<QuickAskStateResponse> {
    if (window.kemiAPI) {
      return window.kemiAPI.quickAskSend(payload);
    }
    const resp = await fetch(`${LOCAL_SERVER_HTTP_URL}/quick-ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return (await resp.json()) as QuickAskStateResponse;
  }

  async function callQuickAskPollApi(conversationId: string): Promise<QuickAskStateResponse> {
    if (window.kemiAPI) {
      return window.kemiAPI.quickAskPoll(conversationId);
    }
    const resp = await fetch(
      `${LOCAL_SERVER_HTTP_URL}/quick-ask-poll?conversationId=${encodeURIComponent(conversationId)}`
    );
    return (await resp.json()) as QuickAskStateResponse;
  }

  async function sendQuickAskPrompt(rawText?: string): Promise<void> {
    const text = (rawText !== undefined ? rawText : qaInputEl?.value ?? '').trim();
    if (!text || quickAskBusy) return;
    clearVoiceListeningHighlight('quick-ask');
    qaSlashHelper.close();
    if (qaInputEl && rawText === undefined) {
      qaInputEl.value = '';
    }

    stopQuickAskPolling();
    syncQuickAskOptionsUI();

    const resolvedModel = resolveQuickAskModelId(quickAskFamily, quickAskEffort);
    const nextSignature = getCurrentQuickAskSignature();

    // If user switched Gemini model, thinking effort, role-card toggle, or 3D character mid-session,
    // roll existing bubbles into prior history and start a fresh temp conversation so the new model/persona takes immediate effect!
    if (quickAskConvId && quickAskSessionSignature !== nextSignature) {
      quickAskPriorMessages = [...quickAskMessages];
      quickAskActiveConvMessages = [];
      quickAskConvId = null;
    }
    quickAskSessionSignature = nextSignature;

    const prevAssistantCountInConv = quickAskActiveConvMessages.filter(
      (m) => m.role === 'assistant'
    ).length;
    quickAskActiveConvMessages.push({ role: 'user', text });
    quickAskMessages = [...quickAskPriorMessages, ...quickAskActiveConvMessages];
    quickAskBusy = true;
    if (qaSendBtnEl) qaSendBtnEl.disabled = true;
    renderQuickAskMessages();

    // Put Firefly into calm focused thinking pose while answering
    animController.setState('thinking', currentPetState.subagentCount);

    try {
      const sendRes = await callQuickAskSendApi({
        text,
        conversationId: quickAskConvId,
        model: resolvedModel,
        useRoleCard: quickAskUseRoleCard,
        characterName: currentSettings.customModelName || '流萤 3.0',
      });
      if (!sendRes.ok || !sendRes.conversationId) {
        quickAskBusy = false;
        if (qaSendBtnEl) qaSendBtnEl.disabled = false;
        quickAskActiveConvMessages.push({
          role: 'assistant',
          text: `⚠️ 提问发送失败：${sendRes.error || '未能连接本地 Antigravity Language Server'}`,
        });
        quickAskMessages = [...quickAskPriorMessages, ...quickAskActiveConvMessages];
        animController.setState('idle', currentPetState.subagentCount);
        renderQuickAskMessages();
        return;
      }

      const convId = sendRes.conversationId;
      quickAskConvId = convId;
      const startedAt = Date.now();

      const pollOnce = async (): Promise<void> => {
        if (!quickAskBusy || quickAskConvId !== convId) return;
        try {
          const pollRes = await callQuickAskPollApi(convId);
          if (pollRes.ok && Array.isArray(pollRes.messages) && pollRes.messages.length > 0) {
            const cleanedMsgs = pollRes.messages.map((m) => ({
              ...m,
              text: stripRoleCardPrefixFromDisplay(m.text),
            }));
            const assistantMsgs = cleanedMsgs.filter((m) => m.role === 'assistant');
            quickAskActiveConvMessages = cleanedMsgs;
            quickAskMessages = [...quickAskPriorMessages, ...quickAskActiveConvMessages];
            const hasNewAnswer = assistantMsgs.length > prevAssistantCountInConv;
            const isIdle = pollRes.runState === 'RUN_STATE_IDLE';

            if (hasNewAnswer && isIdle) {
              quickAskBusy = false;
              if (qaSendBtnEl) qaSendBtnEl.disabled = false;
              animController.setState('idle', currentPetState.subagentCount);
              renderQuickAskMessages();
              return;
            }
            renderQuickAskMessages();
          }
        } catch {
          // Keep polling until timeout
        }

        if (Date.now() - startedAt > 55000) {
          quickAskBusy = false;
          if (qaSendBtnEl) qaSendBtnEl.disabled = false;
          if (
            quickAskActiveConvMessages.filter((m) => m.role === 'assistant').length <=
            prevAssistantCountInConv
          ) {
            quickAskActiveConvMessages.push({
              role: 'assistant',
              text: '⏳ 等待响应超时，请稍后重试或在 Antigravity 侧栏查看该临时会话。',
            });
            quickAskMessages = [...quickAskPriorMessages, ...quickAskActiveConvMessages];
          }
          animController.setState('idle', currentPetState.subagentCount);
          renderQuickAskMessages();
          return;
        }

        quickAskPollTimer = window.setTimeout(() => {
          void pollOnce();
        }, 1200);
      };

      quickAskPollTimer = window.setTimeout(() => {
        void pollOnce();
      }, 1100);
    } catch (err) {
      quickAskBusy = false;
      if (qaSendBtnEl) qaSendBtnEl.disabled = false;
      quickAskActiveConvMessages.push({
        role: 'assistant',
        text: `⚠️ 请求异常：${err instanceof Error ? err.message : String(err)}`,
      });
      quickAskMessages = [...quickAskPriorMessages, ...quickAskActiveConvMessages];
      animController.setState('idle', currentPetState.subagentCount);
      renderQuickAskMessages();
    }
  }

  ctxQuickAskBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    openQuickAskDrawer();
  });

  ctxRandomMotionBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeContextMenu();
    const chosen = animController.triggerRandomShowcase();
    if (chosen) {
      showShowcaseToast(`🎲 随机演出：${chosen.label}`);
    }
  });

  ctxToggleCharacterBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeContextMenu();
    const nextVisible = !(currentSettings.characterVisible !== false);
    patchHoloSettings({ characterVisible: nextVisible });
    showShowcaseToast(nextVisible ? '👤 已显示 3D 角色模型' : '👤 已隐藏 3D 角色模型 (仅展示背景/频谱)');
  });

  ctxTogglePedestalBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeContextMenu();
    const nextVisible = !(currentSettings.pedestalVisible !== false);
    patchHoloSettings({ pedestalVisible: nextVisible });
    showShowcaseToast(
      nextVisible ? '💿 已显示角色脚下底座' : '💿 已隐藏角色脚下底座（光环已一并关闭）'
    );
  });

  ctxToggleSpectrumBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeContextMenu();
    const nextEnabled = !(currentSettings.spectrumEnabled !== false);
    patchHoloSettings({ spectrumEnabled: nextEnabled });
    showShowcaseToast(nextEnabled ? '📊 已开启背景频谱特效' : '📊 已关闭背景频谱特效');
  });

  qaVoiceBtnEl?.addEventListener('pointerdown', (e) => {
    // Prevent button pointerdown from blurring `#quick-ask-input`
    e.preventDefault();
  });
  qaVoiceBtnEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    void triggerWin11VoiceTyping('quick-ask');
  });
  qaSendBtnEl?.addEventListener('click', () => {
    void sendQuickAskPrompt();
  });
  qaInputEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendQuickAskPrompt();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      closeQuickAskDrawer();
    }
  });
  qaNewBtnEl?.addEventListener('click', () => {
    resetQuickAskSession();
  });
  qaCloseBtnEl?.addEventListener('click', () => {
    closeQuickAskDrawer();
  });

  // --- Window Drag UX ---
  function beginWindowDrag(): void {
    if (!isCurrentlyWindowedWidget() || isWidgetDragging) return;
    isWidgetDragging = true;
    document.body.classList.add('widget-dragging');
    window.kemiAPI?.startWindowDrag();
  }

  function finishWindowDrag(): void {
    canvasPointerDown = false;
    canvasDragStarted = false;
    if (!isWidgetDragging) return;
    isWidgetDragging = false;
    document.body.classList.remove('widget-dragging');
    window.kemiAPI?.stopWindowDrag();
  }

  document.documentElement.addEventListener('mouseenter', () => {
    if (isCurrentlyWindowedWidget()) {
      document.body.classList.add('widget-hovered');
    }
  });

  document.documentElement.addEventListener('mousemove', () => {
    if (isCurrentlyWindowedWidget() && !document.body.classList.contains('widget-hovered')) {
      document.body.classList.add('widget-hovered');
    }
  });

  document.documentElement.addEventListener('mouseleave', () => {
    if (!isWidgetDragging) {
      document.body.classList.remove('widget-hovered');
    }
  });

  dragHandleEl?.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !isCurrentlyWindowedWidget()) return;
    e.preventDefault();
    beginWindowDrag();
  });

  container.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !isCurrentlyWindowedWidget()) return;
    if (
      e.clientX <= 10 ||
      e.clientY <= 10 ||
      e.clientX >= window.innerWidth - 10 ||
      e.clientY >= window.innerHeight - 10
    ) {
      return;
    }
    canvasPointerDown = true;
    canvasDragStarted = false;
    downClientX = e.clientX;
    downClientY = e.clientY;
  });

  window.addEventListener('pointermove', (e) => {
    if (!canvasPointerDown || canvasDragStarted || !isCurrentlyWindowedWidget()) return;
    const dx = e.clientX - downClientX;
    const dy = e.clientY - downClientY;
    if (dx * dx + dy * dy > 25) {
      canvasDragStarted = true;
      suppressNextCanvasClick = true;
      beginWindowDrag();
    }
  });

  window.addEventListener('pointerup', () => {
    finishWindowDrag();
  });
  window.addEventListener('pointercancel', () => {
    finishWindowDrag();
  });
  window.addEventListener('blur', () => {
    finishWindowDrag();
    document.body.classList.remove('widget-hovered');
    closeContextMenu();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (ctxMenuEl?.classList.contains('open')) {
        closeContextMenu();
        return;
      }
      if (agyHudOpen) {
        closeAgyHud();
        return;
      }
      if (qaDrawerEl?.classList.contains('open')) {
        closeQuickAskDrawer();
        return;
      }
      if (!isCurrentlyWindowedWidget() && !currentSettings.activeDisplayIsCompanion1) {
        patchHoloSettings({ windowMode: 'windowed' });
      }
    }
  });

  pinBtnEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    patchHoloSettings({ alwaysOnTop: !currentSettings.alwaysOnTop });
  });

  settingsBtnEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    void window.kemiAPI?.openControlPanel();
  });

  fullscreenBtnEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    const nextMode = isCurrentlyWindowedWidget() ? 'fullscreen' : 'windowed';
    patchHoloSettings({ windowMode: nextMode });
  });

  hideBtnEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    patchHoloSettings({ holoVisible: false });
  });

  function syncLaunchAgyButtonUI(): void {
    if (!launchAgyBtnEl) return;
    launchAgyBtnEl.classList.toggle('agy-online', agyConnected);
    launchAgyBtnEl.title = agyConnected
      ? '启动 / 唤起 Antigravity · AGY 已联动'
      : '启动 / 唤起 Antigravity';
  }

  function applyAgyStatus(status: { connected: boolean } | null | undefined): void {
    agyConnected = Boolean(status?.connected);
    syncLaunchAgyButtonUI();
  }

  let launchAgyBusy = false;
  async function launchAgyFromToolbar(): Promise<void> {
    if (launchAgyBusy) return;
    if (!window.kemiAPI?.launchAgy) {
      showShowcaseToast('⚠️ 启动 Antigravity 需在 KemiHolo 桌面端运行');
      return;
    }
    launchAgyBusy = true;
    launchAgyBtnEl?.classList.add('busy');
    showShowcaseToast('🚀 正在启动 / 唤起 Antigravity…');
    try {
      const res = await window.kemiAPI.launchAgy();
      if (res.ok && res.action === 'focused') {
        showShowcaseToast('✨ 已唤起 Antigravity');
      } else if (res.ok) {
        showShowcaseToast('🚀 正在启动 Antigravity…');
      } else {
        showShowcaseToast(`⚠️ ${res.error || '未能启动 Antigravity'}`);
      }
    } catch (err) {
      showShowcaseToast(`⚠️ 启动失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      launchAgyBusy = false;
      launchAgyBtnEl?.classList.remove('busy');
    }
  }

  launchAgyBtnEl?.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
  });
  launchAgyBtnEl?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void launchAgyFromToolbar();
  });
  syncLaunchAgyButtonUI();

  const onCanvasClick = (e: MouseEvent) => {
    if (isFullscreenShowcase()) {
      // Fullscreen showcase: no HUD / dissolve / random motion on left-click
      e.preventDefault();
      suppressNextCanvasClick = false;
      return;
    }
    if (suppressNextCanvasClick) {
      suppressNextCanvasClick = false;
      return;
    }
    if (ctxMenuEl?.classList.contains('open')) {
      closeContextMenu();
      return;
    }
    const clickAction: HudClickActionMode = currentSettings.hudClickAction ?? 'walk_away';
    if (is2dInteractiveMode()) {
      void toggleAgyHud();
      if (
        clickAction === 'random_motion' &&
        currentSettings.characterVisible !== false &&
        currentPetState.state === 'idle'
      ) {
        const cooldownMs = Math.round(
          THREE.MathUtils.clamp(currentSettings.hudWalkDelaySec ?? 0.75, 0.25, 5.0) * 1000
        );
        const now = Date.now();
        if (now - lastRandomInteractAt >= cooldownMs) {
          lastRandomInteractAt = now;
          animController.triggerIdleInteraction();
        }
      }
    } else if (
      clickAction !== 'none' &&
      currentSettings.characterVisible !== false &&
      currentPetState.state === 'idle'
    ) {
      animController.triggerIdleInteraction();
    }
  };
  container.addEventListener('click', onCanvasClick);

  // -------------------------------------------------------------------------
  // 4. APPLY STATE, COMPLETION SIGNALS, NOW-PLAYING & SETTINGS UPDATES
  // -------------------------------------------------------------------------
  function applyPetState(next: PetRuntimeState, isInitSnapshot = false): void {
    const prevState = currentPetState.state;
    currentPetState = { ...next };
    animController.setState(next.state, next.subagentCount);

    if (isInitSnapshot) {
      if (next.completionSignal && next.completionSignal.seq > lastHandledCompletionSeq) {
        lastHandledCompletionSeq = next.completionSignal.seq;
      }
      return;
    }

    if (next.completionSignal) {
      if (next.completionSignal.seq > lastHandledCompletionSeq) {
        lastHandledCompletionSeq = next.completionSignal.seq;
        if (next.completionSignal.playSound) {
          if (next.completionSignal.actorRole === 'subagent') {
            audioEngine.playSubagentProgressChime();
          } else {
            audioEngine.playCelebrateChime();
          }
        }
      }
      return;
    }

    if (next.state !== prevState) {
      if (next.state === 'celebrate') {
        const mode = currentSettings.mainAgentDoneMode ?? 'both';
        if (mode === 'both' || mode === 'sound_only') {
          audioEngine.playCelebrateChime();
        }
      } else {
        audioEngine.playStateChime(next.state);
      }
    }
  }

  function applyNowPlaying(next: NowPlayingInfo): void {
    currentNowPlaying = { ...next };
    audioEngine.notifyMusicPlayingHint(Boolean(next.playing && !next.paused && next.title));
    syncQuickAskOptionsUI();
    syncMusicBarUI();
  }

  function applySettings(next: AppSettings): void {
    const studioCfg = next.studioLighting ?? DEFAULT_STUDIO_LIGHTING;
    currentSettings = {
      ...next,
      calibration: { ...next.calibration },
      studioLighting: {
        ...studioCfg,
        frontLight: { ...studioCfg.frontLight },
        leftLight: { ...studioCfg.leftLight },
        rightLight: { ...studioCfg.rightLight },
        backLight: { ...studioCfg.backLight },
      },
    };
    const effectiveRender =
      urlMode ?? currentSettings.effectiveRenderMode ?? currentSettings.renderMode;
    lfRenderer.setRenderMode(effectiveRender);
    lfRenderer.setCalibration(currentSettings.calibration);
    lfRenderer.setCharacterFraming(
      currentSettings.characterScale,
      currentSettings.characterOffsetX,
      currentSettings.characterOffsetY
    );
    const brightness = currentSettings.sceneBrightness ?? 0.76;
    lfRenderer.setSceneBrightness(brightness);
    animController.setSceneBrightness(brightness);
    animController.setStudioLighting(currentSettings.studioLighting);
    activeAvatar?.setShadingMode?.(currentSettings.studioLighting.shadingMode ?? 'soft');
    stageEffects.setSceneBrightness(brightness);
    const pedestalOn = currentSettings.pedestalVisible !== false;
    audioEngine.setSoundEnabled(currentSettings.soundEnabled);
    audioEngine.setAudioReactive(pedestalOn && Boolean(currentSettings.audioReactive));

    const specOn = currentSettings.spectrumEnabled !== false;
    stageEffects.setSpectrumEnabled(specOn);
    stageEffects.setSpectrumMaxHeight(currentSettings.spectrumMaxHeight ?? 0.68);
    audioEngine.setSpectrumCaptureEnabled(specOn);
    audioEngine.setMusicMonitorEnabled(currentSettings.musicBarEnabled !== false);
    audioEngine.setSpectrumSensitivity(currentSettings.spectrumSensitivity ?? 1.0);

    const charVis = currentSettings.characterVisible !== false;
    stageEffects.setCharacterVisible(charVis);
    stageEffects.setPedestalVisible(currentSettings.pedestalVisible !== false);
    cursorTrail?.setConfig({
      mode: currentSettings.cursorTrailMode ?? 'fluorescence',
      color: currentSettings.cursorTrailColor ?? '#4fd1c5',
    });

    animController.setCelebrateAutoReturnEnabled(
      (currentSettings.stateControlMode ?? 'auto') === 'auto'
    );
    animController.setDayNight(currentSettings.dayNightAuto, currentSettings.dayNightOverride);
    animController.setVmdSourceConfig(
      currentSettings.hasLocalVmd ?? true,
      currentSettings.vmdBaseUrl ?? 'http://127.0.0.1:19540/playmate-vmd'
    );
    animController.setCustomVrmaUrl(currentSettings.customVrmaUrl ?? null);
    stageEffects.setDioramaEnabled(
      currentSettings.showStageBox ?? currentSettings.dioramaEnabled ?? true
    );
    syncOverlayWalkPresence();
    syncWidgetOverlayUI();
    if (isFullscreenShowcase()) {
      enforceFullscreenShowcaseState();
    }

    const desiredUrl = currentSettings.customModelUrl ?? DEFAULT_AVATAR_URL;
    const desiredFmt = currentSettings.customModelUrl ? currentSettings.customModelFormat : 'pmx';
    if ((activeAvatar?.url ?? loadingAvatarUrl) !== desiredUrl) {
      void loadAvatarIntoStage(currentSettings.customModelUrl, desiredFmt);
    }
  }

  // -------------------------------------------------------------------------
  // 5. WEBSOCKET & ELECTRON IPC SYNC (ws://127.0.0.1:19540)
  // -------------------------------------------------------------------------
  let reconnectDelayMs = 600;
  let reconnectTimer: number | null = null;

  function connectWebSocket(): void {
    try {
      ws = new WebSocket(LOCAL_SERVER_WS_URL);
    } catch {
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      wsConnected = true;
      reconnectDelayMs = 600;
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsServerMessage;
        if (msg.type === 'init') {
          const initSettings = { ...msg.payload.settings };
          if (urlMode === 'swizzle' || urlMode === 'sbs' || urlMode === 'preview2d') {
            initSettings.renderMode = urlMode;
          }
          applySettings(initSettings);
          if (msg.payload.nowPlaying) {
            applyNowPlaying(msg.payload.nowPlaying);
          }
          if (!urlState) {
            applyPetState(msg.payload.petState, true);
          }
          applyAgyStatus(msg.payload.agyStatus);
          const targetDisp =
            msg.payload.displays.find((d) => d.id === initSettings.targetDisplayId) ??
            msg.payload.displays.find((d) => d.isCompanion1);
          if (targetDisp) {
            lfRenderer.setDisplayRotation(targetDisp.rotation);
          }
        } else if (msg.type === 'event') {
          applyPetState(msg.payload, false);
        } else if (msg.type === 'settings') {
          applySettings(msg.payload);
        } else if (msg.type === 'now_playing') {
          applyNowPlaying(msg.payload);
        } else if (msg.type === 'agy_status') {
          applyAgyStatus(msg.payload);
        } else if (msg.type === 'displays') {
          const targetDisp =
            msg.payload.find((d) => d.id === currentSettings.targetDisplayId) ??
            msg.payload.find((d) => d.isCompanion1);
          if (targetDisp) {
            lfRenderer.setDisplayRotation(targetDisp.rotation);
          }
        }
      } catch (err) {
        console.warn('[KemiHolo] Invalid WS message:', err);
      }
    };

    ws.onclose = () => {
      wsConnected = false;
      scheduleReconnect();
    };

    ws.onerror = () => {
      wsConnected = false;
    };
  }

  function scheduleReconnect(): void {
    if (reconnectTimer !== null) return;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      reconnectDelayMs = Math.min(5000, Math.round(reconnectDelayMs * 1.5));
      connectWebSocket();
    }, reconnectDelayMs);
  }

  connectWebSocket();

  if (window.kemiAPI) {
    void window.kemiAPI
      .getInitState()
      .then((snap) => {
        const initSettings = { ...snap.settings };
        if (urlMode === 'swizzle' || urlMode === 'sbs' || urlMode === 'preview2d') {
          initSettings.renderMode = urlMode;
        }
        applySettings(initSettings);
        if (snap.nowPlaying) {
          applyNowPlaying(snap.nowPlaying);
        }
        if (!urlState) {
          applyPetState(snap.petState, true);
        }
        applyAgyStatus(snap.agyStatus);
      })
      .catch(() => {
        if (!activeAvatar && !loadingAvatarUrl) {
          void loadAvatarIntoStage(DEFAULT_AVATAR_URL, 'pmx');
        }
      });
    window.kemiAPI.onSettingsChanged((s) => applySettings(s));
    window.kemiAPI.onPetStateChanged((st) => applyPetState(st, false));
    window.kemiAPI.onNowPlayingChanged((np) => applyNowPlaying(np));
    window.kemiAPI.onAgyStatusChanged((st) => applyAgyStatus(st));
  } else {
    window.setTimeout(() => {
      if (!activeAvatar && !loadingAvatarUrl) {
        void loadAvatarIntoStage(DEFAULT_AVATAR_URL, 'pmx');
      }
    }, 240);
  }

  // -------------------------------------------------------------------------
  // 6. EXPOSE window.__kemiDebug FOR VERIFICATION & SCREENSHOTS
  // -------------------------------------------------------------------------
  window.__kemiDebug = {
    setState: (state: PetState, subagentCount?: number) => {
      applyPetState({
        ...currentPetState,
        state,
        completionSignal: undefined,
        subagentCount: subagentCount ?? currentPetState.subagentCount,
        updatedAt: Date.now(),
      });
    },
    setRenderMode: (mode: RenderMode) => {
      currentSettings.renderMode = mode;
      lfRenderer.setRenderMode(mode);
      syncMusicBarUI();
    },
    setCalibration: (patch: Partial<CalibrationConfig>) => {
      currentSettings.calibration = {
        ...currentSettings.calibration,
        ...patch,
      };
      lfRenderer.setCalibration(currentSettings.calibration);
    },
    setFraming: (patch) => {
      if (patch.characterScale !== undefined) currentSettings.characterScale = patch.characterScale;
      if (patch.characterOffsetX !== undefined) currentSettings.characterOffsetX = patch.characterOffsetX;
      if (patch.characterOffsetY !== undefined) currentSettings.characterOffsetY = patch.characterOffsetY;
      lfRenderer.setCharacterFraming(
        currentSettings.characterScale,
        currentSettings.characterOffsetX,
        currentSettings.characterOffsetY
      );
    },
    setSwizzleRotation: (mode: 0 | 1 | 2 | 3 | null) => {
      lfRenderer.setManualSwizzleRotation(mode);
    },
    setDioramaEnabled: (enabled: boolean) => {
      currentSettings.dioramaEnabled = enabled;
      currentSettings.showStageBox = enabled;
      stageEffects.setDioramaEnabled(enabled);
    },
    setPedestalVisible: (visible: boolean) => {
      const nextVis = Boolean(visible);
      if (!nextVis && currentSettings.pedestalVisible !== false) {
        currentSettings.audioReactiveBeforePedestalOff = currentSettings.audioReactive;
        currentSettings.audioReactive = false;
      } else if (nextVis && currentSettings.pedestalVisible === false) {
        currentSettings.audioReactive = currentSettings.audioReactiveBeforePedestalOff ?? true;
      }
      currentSettings.pedestalVisible = nextVis;
      audioEngine.setAudioReactive(nextVis && Boolean(currentSettings.audioReactive));
      stageEffects.setPedestalVisible(nextVis);
      syncWidgetOverlayUI();
    },
    setSpectrumEnabled: (enabled: boolean) => {
      currentSettings.spectrumEnabled = enabled;
      stageEffects.setSpectrumEnabled(enabled);
      audioEngine.setSpectrumCaptureEnabled(enabled);
      syncWidgetOverlayUI();
    },
    setMusicBarEnabled: (enabled: boolean) => {
      currentSettings.musicBarEnabled = enabled;
      audioEngine.setMusicMonitorEnabled(enabled);
      syncMusicBarUI();
    },
    setSimulatedNowPlaying: (override: Partial<NowPlayingInfo> | null) => {
      if (!override) {
        simulatedNowPlayingOverride = null;
      } else {
        simulatedNowPlayingOverride = {
          playing: override.playing ?? true,
          player: override.player ?? '网易云音乐',
          title: override.title ?? 'Headlock',
          artist: override.artist ?? 'Imogen Heap',
          updatedAt: Date.now(),
        };
      }
      syncMusicBarUI();
    },
    setSceneBrightness: (brightness: number) => {
      currentSettings.sceneBrightness = brightness;
      lfRenderer.setSceneBrightness(brightness);
      animController.setSceneBrightness(brightness);
      stageEffects.setSceneBrightness(brightness);
    },
    setStudioLighting: (cfg: StudioLightingConfig) => {
      currentSettings.studioLighting = {
        ...cfg,
        frontLight: { ...cfg.frontLight },
        leftLight: { ...cfg.leftLight },
        rightLight: { ...cfg.rightLight },
        backLight: { ...cfg.backLight },
      };
      animController.setStudioLighting(currentSettings.studioLighting);
      activeAvatar?.setShadingMode?.(currentSettings.studioLighting.shadingMode ?? 'soft');
    },
    getLightingDiagnostics: () => {
      const fmtLight = (l: THREE.DirectionalLight) => ({
        pos: [
          Number(l.position.x.toFixed(2)),
          Number(l.position.y.toFixed(2)),
          Number(l.position.z.toFixed(2)),
        ] as [number, number, number],
        intensity: Number(l.intensity.toFixed(3)),
        color: `#${l.color.getHexString()}`,
      });
      return {
        config: {
          ...currentSettings.studioLighting,
          frontLight: { ...currentSettings.studioLighting.frontLight },
          leftLight: { ...currentSettings.studioLighting.leftLight },
          rightLight: { ...currentSettings.studioLighting.rightLight },
          backLight: { ...currentSettings.studioLighting.backLight },
        },
        ambientIntensity: Number(ambient.intensity.toFixed(3)),
        front: fmtLight(front),
        left: fmtLight(left),
        right: fmtLight(right),
        back: fmtLight(back),
      };
    },
    setVmdSourceConfig: (hasLocalVmd: boolean, vmdBaseUrl: string | null) => {
      currentSettings.hasLocalVmd = hasLocalVmd;
      currentSettings.vmdBaseUrl = vmdBaseUrl;
      animController.setVmdSourceConfig(hasLocalVmd, vmdBaseUrl);
    },
    getState: () => ({ ...currentPetState }),
    getSettings: () => ({
      ...currentSettings,
      calibration: { ...currentSettings.calibration },
    }),
    loadModel: (url: string, formatHint?: AvatarFormat | null) =>
      loadAvatarIntoStage(url, formatHint),
    loadVrma: (url: string | null) => animController.setCustomVrmaUrl(url),
    resetToKemi: () => loadAvatarIntoStage(null, 'pmx'),
    useProceduralKemi: () => switchToProceduralKemi(),
    triggerIdleInteraction: () => animController.triggerIdleInteraction(),
    triggerRandomShowcase: () => {
      const res = animController.triggerRandomShowcase();
      if (res) showShowcaseToast(`🎲 随机演出：${res.label}`);
      return res;
    },
    openContextMenuAt: (x: number, y: number) => openContextMenuAt(x, y),
    closeContextMenu: () => closeContextMenu(),
    openQuickAskDrawer: () => openQuickAskDrawer(),
    closeQuickAskDrawer: () => closeQuickAskDrawer(),
    setQuickAskOptions: (opts) => applyQuickAskOptionsChange(opts),
    sendQuickAsk: (text: string) => sendQuickAskPrompt(text),
    triggerWinVoiceTyping: (target?: 'quick-ask' | 'session') =>
      triggerWin11VoiceTyping(target ?? 'quick-ask'),
    applyVoiceTextToInput: (text: string, target?: 'quick-ask' | 'session') =>
      applyVoiceTextToInput(text, target ?? 'quick-ask'),
    getQuickAskDiagnostics: () => ({
      open: Boolean(qaDrawerEl?.classList.contains('open')),
      busy: quickAskBusy,
      family: quickAskFamily,
      effort: quickAskEffort,
      resolvedModel: resolveQuickAskModelId(quickAskFamily, quickAskEffort),
      useRoleCard: quickAskUseRoleCard,
      activePersonaName: getActivePersonaShortName(),
      roleCardDisplayName: getActiveRoleCardDisplayName(),
      roleButtonText: (qaBtnRoleCardEl?.textContent || '').trim(),
      roleButtonActive: Boolean(qaBtnRoleCardEl?.classList.contains('active')),
      voiceListeningTarget,
      inputValue: qaInputEl?.value ?? '',
      convId: quickAskConvId,
      messages: [...quickAskMessages],
    }),
    openAgyHud: () => openAgyHud(),
    closeAgyHud: () => closeAgyHud(),
    toggleAgyHud: () => toggleAgyHud(),
    setAgyHudDeviceFilter: (deviceName: string) => {
      agyHudDeviceFilter = deviceName || 'all';
      renderAgyHud();
    },
    setAgyHudArchiveFilter: (view: 'active' | 'archived') => {
      agyHudArchiveFilter = view === 'archived' ? 'archived' : 'active';
      renderAgyHud();
    },
    manageHudSession: async (action: AgyManageSessionAction, conversationId: string) => {
      if (!agyHudData) await refreshAgyHudNow();
      const found = (agyHudData?.conversations || []).find((c) => c.id === conversationId);
      return handleHudSessionLifecycleClick(
        action,
        found || {
          id: conversationId,
          title: `会话 ${conversationId.slice(0, 8)}`,
          isLocalDevice: true,
        },
        true
      );
    },
    openHudSession: (conversationId: string) => openHudSessionById(conversationId),
    closeHudSession: () => closeHudSession(),
    sendHudSessionReply: (text: string) => sendActiveHudSessionReply(text),
    getAgyHudDiagnostics: () => ({
      open: agyHudOpen,
      loading: agyHudLoading,
      deviceFilter: agyHudDeviceFilter,
      archiveFilter: agyHudArchiveFilter,
      data: agyHudData,
      activeSession: activeHudSession
        ? {
            id: activeHudSession.id,
            title: activeHudSession.title,
            deviceId: activeHudSession.deviceId,
            deviceName: activeHudSession.deviceName,
            isLocal: activeHudSession.isLocal,
            runState: activeHudSession.runState,
            sending: activeHudSession.sending,
            inputValue: hudSessionInputEl?.value ?? '',
            messagesCount:
              activeHudSession.messages.length + activeHudSession.optimisticMessages.length,
            messages: [
              ...activeHudSession.messages,
              ...activeHudSession.optimisticMessages,
            ],
          }
        : null,
    }),
    getWalkAwayDiagnostics: () => {
      const wsState = animController.getWalkPresenceState();
      return {
        mode: currentSettings.hudClickAction ?? 'walk_away',
        delaySec: currentSettings.hudWalkDelaySec ?? 0.75,
        overlayOpen: isAnyHudOverlayOpen(),
        pendingTarget: hudWalkPendingTarget,
        characterVisibleSetting: currentSettings.characterVisible !== false,
        avatarMeshVisible: Boolean(activeAvatar?.group.visible),
        proceduralKemiVisible: Boolean(kemi.root.visible && kemi.root.parent),
        phase: wsState.phase,
        alpha: wsState.alpha,
        progress: wsState.progress,
        glowPulse: wsState.glowPulse,
        offsetX: wsState.offsetX,
        rotY: wsState.rotY,
        gaitWeight: wsState.gaitWeight,
        particles: wsState.particles,
        materialState: wsState.materialState,
      };
    },
    getGazeDiagnostics: () => animController.getGazeDiagnostics(),
    getCursorTrailDiagnostics: () => (cursorTrail ? cursorTrail.getDiagnostics() : null),
    simulatePointerMove: (clientX, clientY, source = 'mouse') => {
      handleInteractivePointerMove(clientX, clientY, source);
    },
    simulatePointerLeave: () => {
      handleInteractivePointerLeave();
    },
    rebindAudioLoopback: (reason = 'debug') => audioEngine.rebindLoopback(reason),
    startTestMultiTone: (tones, audible = false) => audioEngine.startTestMultiTone(tones, audible),
    stopTestMultiTone: () => audioEngine.stopTestMultiTone(),
    getAudioContext: () => audioEngine.getContext(),
    getAnalyserNode: () => audioEngine.getAnalyser(),
    getBadgeDiagnostics: () => stageEffects.getBadgeDiagnostics(),
    getSpectrumDiagnostics: () => stageEffects.getSpectrumDiagnostics(),
    getMusicBarDiagnostics: () => {
      const np = getEffectiveNowPlaying();
      return {
        enabled: currentSettings.musicBarEnabled !== false,
        visible: Boolean(musicBarEl?.classList.contains('visible')),
        paused: Boolean(musicBarEl?.classList.contains('is-paused')),
        audioActive: audioEngine.isAudioActive(1200),
        text: musicTextEl?.textContent?.trim() ?? '',
        html: musicTextEl?.innerHTML ?? '',
        nowPlaying: { ...np },
      };
    },
    getContextMenuDiagnostics: () => ({
      open: Boolean(ctxMenuEl?.classList.contains('open')),
      items: Array.from(document.querySelectorAll('#holo-context-menu .ctx-menu-item')).map((el) =>
        (el.textContent || '').replace(/\s+/g, ' ').trim()
      ),
      quickAskOpen: Boolean(qaDrawerEl?.classList.contains('open')),
      quickAskConvId,
      quickAskMessageCount: quickAskMessages.length,
    }),
    getWidgetUiDiagnostics: () => {
      const cs = toolbarEl ? window.getComputedStyle(toolbarEl) : null;
      return {
        isWindowed: isCurrentlyWindowedWidget(),
        isHovered: document.body.classList.contains('widget-hovered'),
        alwaysOnTop: Boolean(currentSettings.alwaysOnTop),
        effectiveWindowMode: currentSettings.effectiveWindowMode ?? 'fullscreen',
        effectiveRenderMode:
          currentSettings.effectiveRenderMode ?? currentSettings.renderMode,
        toolbarDisplay: cs ? cs.display : 'none',
        toolbarOpacity: cs ? cs.opacity : '0',
        launchAgyButtonPresent: Boolean(launchAgyBtnEl && toolbarEl?.contains(launchAgyBtnEl)),
        launchAgyOnline: Boolean(launchAgyBtnEl?.classList.contains('agy-online')),
        fullscreenShowcase: isFullscreenShowcase(),
      };
    },
    setSimulatedHover: (hovered: boolean) => {
      if (hovered && isCurrentlyWindowedWidget()) {
        document.body.classList.add('widget-hovered');
      } else {
        document.body.classList.remove('widget-hovered');
      }
    },
    getMmdBoneDiagnostics: () => {
      if (!activeAvatar?.mmdMesh || !activeAvatar.boneMap) return null;
      activeAvatar.group.updateMatrixWorld(true);
      const watch = [
        'センター',
        '下半身',
        '上半身',
        '上半身2',
        '首',
        '頭',
        '両目',
        '左目',
        '右目',
        '左腕',
        '左ひじ',
        '左手首',
        '右腕',
        '右ひじ',
        '右手首',
        '左足',
        '左足D',
        '左ひざ',
        '左足首',
        '右足',
        '右足D',
        '右ひざ',
        '右足首',
      ];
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
          pos: [
            Number(b.position.x.toFixed(3)),
            Number(b.position.y.toFixed(3)),
            Number(b.position.z.toFixed(3)),
          ],
          rotDeg: [
            Number((b.rotation.x * rad2deg).toFixed(1)),
            Number((b.rotation.y * rad2deg).toFixed(1)),
            Number((b.rotation.z * rad2deg).toFixed(1)),
          ],
          worldPos: [
            Number(wp.x.toFixed(3)),
            Number(wp.y.toFixed(3)),
            Number(wp.z.toFixed(3)),
          ],
        };
      }
      return out;
    },
    getRendererInfo: () => ({
      ...lfRenderer.getInfo(),
      wsConnected,
      externalModelUrl: currentSettings.customModelUrl,
      activeAvatarUrl: activeAvatar?.url ?? null,
      avatarFormat: activeAvatar?.format ?? 'procedural',
      vrmLoaded: activeAvatar?.vrm !== null && activeAvatar?.vrm !== undefined,
      pmxLoaded: activeAvatar?.mmdMesh !== null && activeAvatar?.mmdMesh !== undefined,
      ...animController.getMotionInfo(),
      dioramaEnabled: stageEffects.stageBoxGroup.visible,
      characterVisible: currentSettings.characterVisible !== false,
      pedestalVisible: currentSettings.pedestalVisible !== false,
      pedestalGroupVisible: stageEffects.plinthGroup.visible,
      pedestalRingVisible: stageEffects.pedestalRing.visible,
      auraRingVisible: stageEffects.auraRing.visible,
      audioReactive: Boolean(currentSettings.audioReactive),
      audioReactiveBeforePedestalOff: currentSettings.audioReactiveBeforePedestalOff ?? true,
      backgroundMode: currentSettings.backgroundMode ?? 'default',
      spectrumEnabled: currentSettings.spectrumEnabled !== false,
      spectrumSensitivity: currentSettings.spectrumSensitivity ?? 1.0,
      spectrumMaxHeight: currentSettings.spectrumMaxHeight ?? 0.68,
      musicBarEnabled: currentSettings.musicBarEnabled !== false,
      faceSmoothingInfo: activeAvatar?.faceSmoothingInfo ?? null,
      audioDiagnostics: audioEngine.getDiagnostics(),
      spectrumDiagnostics: stageEffects.getSpectrumDiagnostics(),
    }),
  };

  // -------------------------------------------------------------------------
  // 7. MAIN ANIMATION LOOP
  // -------------------------------------------------------------------------
  const clock = new THREE.Clock();
  const anchorHead = new THREE.Vector3(0, 0.72, 0);
  const anchorNeck = new THREE.Vector3(0, 0.57, 0);
  const anchorChest = new THREE.Vector3(0, 0.32, 0);
  const anchorLeftHand = new THREE.Vector3(0.16, 0.16, 0.24);
  const anchorRightHand = new THREE.Vector3(-0.16, 0.16, 0.24);
  const anchorHandsMid = new THREE.Vector3(0, 0.16, 0.24);
  const liveBox = new THREE.Box3();
  const liveBoxSize = new THREE.Vector3();
  const liveBoxCenter = new THREE.Vector3();
  const anchorSnapshot: AvatarAnchorSnapshot = {
    headPos: anchorHead,
    neckPos: anchorNeck,
    chestPos: anchorChest,
    handsMidPos: anchorHandsMid,
    headScale: 0.58,
    characterScale: 1.32,
  };
  let animFrameId = 0;

  function extractLiveAnchors(): void {
    anchorSnapshot.characterScale = currentSettings.characterScale || 1.32;

    if (activeAvatar?.vrm) {
      activeAvatar.group.updateMatrixWorld(true);
      const h = activeAvatar.vrm.humanoid;
      const headNode = h?.getRawBoneNode('head') ?? h?.getNormalizedBoneNode('head');
      const neckNode = h?.getRawBoneNode('neck') ?? h?.getNormalizedBoneNode('neck');
      const chestNode =
        h?.getRawBoneNode('upperChest') ??
        h?.getRawBoneNode('chest') ??
        h?.getNormalizedBoneNode('chest');
      const lHandNode = h?.getRawBoneNode('leftHand') ?? h?.getNormalizedBoneNode('leftHand');
      const rHandNode = h?.getRawBoneNode('rightHand') ?? h?.getNormalizedBoneNode('rightHand');

      if (chestNode) chestNode.getWorldPosition(anchorChest);
      else anchorChest.set(0, 0.32, activeAvatar.group.position.z);

      if (headNode) headNode.getWorldPosition(anchorHead);
      else anchorHead.set(anchorChest.x, anchorChest.y + 0.40, anchorChest.z);

      if (neckNode) neckNode.getWorldPosition(anchorNeck);
      else anchorNeck.set(anchorHead.x, anchorHead.y - 0.145, anchorHead.z);

      if (lHandNode && rHandNode) {
        lHandNode.getWorldPosition(anchorLeftHand);
        rHandNode.getWorldPosition(anchorRightHand);
        anchorHandsMid.addVectors(anchorLeftHand, anchorRightHand).multiplyScalar(0.5);
      } else {
        anchorHandsMid.set(anchorChest.x, anchorChest.y - 0.16, anchorChest.z + 0.24);
      }

      anchorSnapshot.headScale = THREE.MathUtils.clamp(
        anchorHead.distanceTo(anchorNeck) * 4.0,
        0.44,
        0.82
      );
      return;
    }

    if (activeAvatar?.mmdMesh && activeAvatar.boneMap) {
      activeAvatar.group.updateMatrixWorld(true);
      const bm = activeAvatar.boneMap;
      const headNode = bm.get('頭');
      const neckNode = bm.get('首');
      const chestNode = bm.get('上半身2') ?? bm.get('上半身') ?? bm.get('センター');
      const lHandNode = bm.get('左手首');
      const rHandNode = bm.get('右手首');

      if (chestNode) chestNode.getWorldPosition(anchorChest);
      else anchorChest.set(0, 0.30, activeAvatar.group.position.z);

      if (headNode) headNode.getWorldPosition(anchorHead);
      else anchorHead.set(anchorChest.x, anchorChest.y + 0.40, anchorChest.z);

      if (neckNode) neckNode.getWorldPosition(anchorNeck);
      else anchorNeck.set(anchorHead.x, anchorHead.y - 0.145, anchorHead.z);

      if (lHandNode && rHandNode) {
        lHandNode.getWorldPosition(anchorLeftHand);
        rHandNode.getWorldPosition(anchorRightHand);
        anchorHandsMid.addVectors(anchorLeftHand, anchorRightHand).multiplyScalar(0.5);
      } else {
        anchorHandsMid.set(anchorChest.x, anchorChest.y - 0.16, anchorChest.z + 0.24);
      }

      anchorSnapshot.headScale = THREE.MathUtils.clamp(
        anchorHead.distanceTo(anchorNeck) * 4.0,
        0.44,
        0.82
      );
      return;
    }

    const targetObj = activeAvatar?.group ?? kemi.root;
    targetObj.updateMatrixWorld(true);
    liveBox.setFromObject(targetObj);
    if (!liveBox.isEmpty()) {
      liveBox.getSize(liveBoxSize);
      liveBox.getCenter(liveBoxCenter);
      const h = Math.max(0.4, liveBoxSize.y);
      anchorChest.set(liveBoxCenter.x, liveBox.min.y + h * 0.56, liveBoxCenter.z);
      anchorHead.set(liveBoxCenter.x, liveBox.max.y - h * 0.16, liveBoxCenter.z);
      anchorNeck.set(liveBoxCenter.x, liveBox.max.y - h * 0.28, liveBoxCenter.z);
      anchorHandsMid.set(liveBoxCenter.x, liveBox.min.y + h * 0.44, liveBoxCenter.z + 0.22);
      anchorSnapshot.headScale = THREE.MathUtils.clamp(h * 0.27, 0.38, 0.78);
    }
  }

  function animate(): void {
    animFrameId = window.requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);
    const elapsed = clock.elapsedTime;

    if (activeAvatar?.mixer) {
      activeAvatar.mixer.update(dt);
    }

    stageEffects.setCameraZ(lfRenderer.getCameraZ());
    stageEffects.syncStageFrame(lfRenderer.getStageFrustumAtZero());

    // Advance 128-bar Hi-Fi 8192-FFT Log-Frequency Laser Spectrum (strictly 100% real audio, 0 fake waves!)
    const specBins =
      currentSettings.spectrumEnabled !== false ? audioEngine.getSpectrumBins() : null;
    stageEffects.updateSpectrum(dt, elapsed, specBins);

    // Sync bottom music bar pause indicator immediately when loopback silence crosses 1.2s or audio resumes
    const silentPaused = audioEngine.isSilentFor(1200);
    if (silentPaused !== lastMusicSilentPaused) {
      lastMusicSilentPaused = silentPaused;
      syncMusicBarUI();
    }

    const audioLevel = audioEngine.getAudioLevel();
    const charSettingVis = currentSettings.characterVisible !== false;

    if (charSettingVis) {
      extractLiveAnchors();
      animController.update(
        dt,
        elapsed,
        audioLevel,
        activeAvatar?.group ?? null,
        activeAvatar?.vrm ?? null,
        activeAvatar?.mmdMesh ?? null,
        activeAvatar?.boneMap ?? null,
        anchorSnapshot
      );
      const walkSt = animController.getWalkPresenceState();
      const showMesh = !walkSt.isOffstageHidden;
      if (activeAvatar) {
        activeAvatar.group.visible = showMesh;
      }
      kemi.root.visible = false;
      extractLiveAnchors();
      lfRenderer.setTrackedCharacterZ(anchorChest.z);
    } else {
      if (activeAvatar) activeAvatar.group.visible = false;
      kemi.root.visible = false;
      stageEffects.update(dt, elapsed, currentPetState.state, audioLevel, anchorSnapshot);
    }

    lfRenderer.render(scene);
  }

  animate();

  window.addEventListener('beforeunload', () => {
    window.cancelAnimationFrame(animFrameId);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pointermove', onWindowPointerMove);
    document.documentElement.removeEventListener('mouseleave', onDocMouseLeave);
    window.removeEventListener('blur', onWindowBlurGaze);
    disposeTactileButtons();
    cursorTrail?.dispose();
    container.removeEventListener('click', onCanvasClick);
    stopQuickAskPolling();
    stopAgyHudAutoRefresh();
    clearVoiceListeningHighlight();
    cancelPendingWalkDebounce();
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    if (ws) ws.close();
    audioEngine.dispose();
    animController.dispose();
    if (activeAvatar) activeAvatar.dispose();
    kemi.dispose();
    stageEffects.dispose();
    lfRenderer.dispose();
  });
}

bootstrapHoloRenderer();
