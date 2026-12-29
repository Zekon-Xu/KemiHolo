/**
 * Shared protocol types & defaults for KemiHolo (哈基米全息桌宠).
 * Used by Electron main/preload, Control Panel UI, Three.js Holo Renderer, and AGY Plugin.
 */

export const LOCAL_SERVER_HOST = '127.0.0.1';
export const LOCAL_SERVER_PORT = 19540;
export const LOCAL_SERVER_HTTP_URL = `http://${LOCAL_SERVER_HOST}:${LOCAL_SERVER_PORT}`;
export const LOCAL_SERVER_WS_URL = `ws://${LOCAL_SERVER_HOST}:${LOCAL_SERVER_PORT}`;

export type PetState =
  | 'idle'
  | 'thinking'
  | 'working'
  | 'subagents'
  | 'waiting_input'
  | 'error'
  | 'celebrate';

export const PET_STATES: readonly PetState[] = [
  'idle',
  'thinking',
  'working',
  'subagents',
  'waiting_input',
  'error',
  'celebrate',
] as const;

export type RenderMode = 'swizzle' | 'sbs' | 'preview2d';

export type WindowMode = 'auto' | 'windowed' | 'fullscreen';

export type WidgetSizePreset = 'small' | 'medium' | 'large' | 'custom';

/** Fixed (non-custom) floating widget size presets */
export type FixedWidgetSizePreset = Exclude<WidgetSizePreset, 'custom'>;

export interface WidgetSize {
  width: number;
  height: number;
}

export interface LaunchAgyResult {
  ok: boolean;
  action?: 'focused' | 'launched';
  targetPath?: string;
  error?: string;
}

/** An Antigravity executable auto-discovered on this PC */
export interface DetectedAgyCandidate {
  path: string;
  label: string;
  source: string;
  isOfficial: boolean;
}

export interface AgyExecutableDiscovery {
  candidates: DetectedAgyCandidate[];
  /** Executable that 'Launch AGY' will actually start (configured path if valid, else first official candidate) */
  effectivePath: string | null;
  /** User-configured path ('' = auto default official native Antigravity.exe) */
  configuredPath: string;
}

export interface ChangeRemoteHubPinPayload {
  hubUrl?: string;
  currentPin?: string;
  newPin: string;
}

export interface ChangeRemoteHubPinResult {
  ok: boolean;
  message: string;
}

export interface RemoteHubProbeResult {
  ok: boolean;
  configured: boolean;
  hubReachable: boolean;
  authValid: boolean;
  hubUrl: string;
  nodeCount: number;
  sessionCount: number;
  localLsConnected: boolean;
  pluginInstalled: boolean;
  localNodeAgentRunning: boolean;
  topologyMode: 'desktop_only' | 'web_only' | 'tri_link';
  selectedWebModelSlug?: string;
  message: string;
}

export interface GoOnlineHubResult {
  ok: boolean;
  mode?: string;
  sessionCount?: number;
  hubRegistered?: boolean;
  hubUrl?: string | null;
  message: string;
}

export interface SyncStageToWebHubResult {
  ok: boolean;
  message: string;
}

export interface SyncModelToWebHubResult {
  ok: boolean;
  slug?: string;
  modelName?: string;
  message: string;
}

export type ActorRole = 'main' | 'subagent';

export type AgentCompletionFeedbackMode = 'both' | 'sound_only' | 'motion_only' | 'off';

export interface CompletionSignal {
  seq: number;
  actorRole: ActorRole;
  mode: AgentCompletionFeedbackMode;
  playSound: boolean;
  playMotion: boolean;
  timestamp: number;
}

export interface NowPlayingInfo {
  playing: boolean;
  paused?: boolean;
  source?: 'gsmtc' | 'window-title' | 'override';
  player: string;
  appId?: string;
  title: string;
  artist: string;
  updatedAt: number;
}

export type QuickAskModelFamily = 'hydrogen' | 'helium' | 'neon' | 'carbon';
export type QuickAskThinkingEffort = 'low' | 'medium' | 'high' | 'xhigh';

export interface QuickAskSendPayload {
  text: string;
  conversationId?: string | null;
  model?: string;
  useRoleCard?: boolean;
  characterName?: string | null;
}

export interface QuickAskMessage {
  role: 'user' | 'assistant';
  text: string;
  timestamp?: string;
}

export interface QuickAskStateResponse {
  ok: boolean;
  conversationId: string | null;
  model: string;
  useRoleCard?: boolean;
  personaName?: string | null;
  runState: string;
  messages: QuickAskMessage[];
  answerText?: string;
  error?: string;
}

export interface QuickAskSttResponse {
  ok: boolean;
  text: string;
  elapsedMs?: number;
  error?: string;
}

export interface AgySessionDetailPayload {
  conversationId: string;
  deviceId?: string | null;
  isLocal?: boolean;
}

export interface AgySessionDetailResponse {
  ok: boolean;
  conversationId: string;
  title?: string;
  deviceId?: string;
  deviceName?: string;
  isLocal: boolean;
  runState: string;
  messages: QuickAskMessage[];
  error?: string;
}

export interface AgySessionReplyPayload {
  conversationId: string;
  deviceId?: string | null;
  isLocal?: boolean;
  text: string;
}

export interface AgySessionReplyResponse {
  ok: boolean;
  conversationId: string;
  runState: string;
  messages?: QuickAskMessage[];
  error?: string;
}

export interface GeminiModelQuotaItem {
  family: 'hydrogen' | 'helium' | 'neon' | 'carbon' | 'orchestrator';
  label: string;
  effortsLabel: string;
  remainingFraction: number;
  remainingPercent: number;
  tier: 'high' | 'medium' | 'low';
  resetTime: string | null;
  resetText: string;
}

export interface AgyQuotaBucketItem {
  bucketId: string;
  window: 'weekly' | '5h' | string;
  shortLabel: string;
  zhLabel: string;
  remainingFraction: number;
  remainingPercent: number;
  tier: 'high' | 'medium' | 'low';
  resetTime: string | null;
  resetText: string;
  resetEnText: string;
}

export interface AgyQuotaGroupItem {
  groupId: 'gemini' | 'claude_gpt' | string;
  title: string;
  zhSubtitle: string;
  buckets: AgyQuotaBucketItem[];
}

export type AgyManageSessionAction = 'archive' | 'unarchive' | 'delete';

export interface AgyManageSessionPayload {
  action: AgyManageSessionAction;
  conversationId: string;
  deviceId?: string | null;
  isLocal?: boolean;
}

export interface AgyManageSessionResponse {
  ok: boolean;
  message: string;
  action?: AgyManageSessionAction;
  conversationId?: string;
  archived?: boolean;
  deleted?: boolean;
}

export interface AgyDeviceNodeSummary {
  id: string;
  name: string;
  online: boolean;
  isLocal: boolean;
  totalCount: number;
  activeCount: number;
  archivedCount?: number;
}

export interface AgyRecentConversationItem {
  id: string;
  title: string;
  summary: string;
  runState: string;
  isActive: boolean;
  archived?: boolean;
  statusText: string;
  updatedAtMs: number;
  relativeTimeText: string;
  isQuickAsk?: boolean;
  deviceId?: string;
  deviceName?: string;
  isLocalDevice?: boolean;
}

export type AgyPlanTier = 'ultra' | 'teams' | 'pro' | 'free' | 'standard';

export interface AgyHudStatusResponse {
  ok: boolean;
  lsConnected: boolean;
  planName?: string | null;
  planTier?: AgyPlanTier | null;
  quotaGroups?: AgyQuotaGroupItem[];
  quotas: GeminiModelQuotaItem[];
  devices?: AgyDeviceNodeSummary[];
  conversations: AgyRecentConversationItem[];
  updatedAt: number;
  error?: string;
}

export type HudClickActionMode = 'walk_away' | 'random_motion' | 'none';

export type StateControlMode = 'auto' | 'manual';

export type BackgroundMode = 'default' | 'color' | 'image' | 'video';

export type CursorTrailMode = 'fluorescence' | 'flame' | 'bubble' | 'off';

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const WIDGET_SIZE_PRESETS: Record<
  FixedWidgetSizePreset,
  { width: number; height: number; label: string }
> = {
  small: { width: 320, height: 560, label: '小窗 320×560' },
  medium: { width: 420, height: 740, label: '中窗 420×740' },
  large: { width: 540, height: 940, label: '大窗 540×940' },
};

export type OrientationMode = 'auto' | 'portrait' | 'landscape';

export type ToonShadingMode = 'soft' | 'cel';

export type StudioLightingPresetId =
  | 'hsr-figurine'
  | 'cool-warm-studio'
  | 'warm-skin'
  | 'deep-space-rim'
  | 'custom';

export interface StudioLightChannel {
  enabled: boolean;
  /** Light intensity (0.0 .. 3.0) */
  intensity: number;
  /** Horizontal orbit angle in degrees (-180..180: 0° = +Z front, -90° = -X left, +90° = +X right, ±180° = -Z back) */
  azimuthDeg: number;
  /** Vertical elevation angle in degrees (-60..85) */
  elevationDeg: number;
  /** Hex color '#rrggbb' */
  color: string;
}

export interface StudioLightingConfig {
  presetId: StudioLightingPresetId;
  shadingMode: ToonShadingMode;
  ambientIntensity: number;
  ambientColor: string;
  frontLight: StudioLightChannel;
  leftLight: StudioLightChannel;
  rightLight: StudioLightChannel;
  backLight: StudioLightChannel;
}

export interface CalibrationConfig {
  /** Lenticular lens pitch (lenses per screen width or shader pitch parameter) */
  pitch: number;
  /** Lenticular slant slope (dy/dx or subpixel slant) */
  slope: number;
  /** Phase center offset [0..1] */
  center: number;
  /** Number of quilt views (e.g. 8, 12, 16, 24, 32, 45) */
  viewCount: number;
  /** 3D camera baseline / depth pop strength (0..2.5) */
  depthStrength: number;
  /** Focal plane Z-offset (zero-parallax plane) */
  focalPlane: number;
  /** Invert view order left-to-right */
  invertViews: boolean;
  /** Display orientation adaptation */
  orientation: OrientationMode;
}

export interface DisplayInfo {
  id: number;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  workArea?: { x: number; y: number; width: number; height: number };
  size: { width: number; height: number };
  physicalSize?: { width: number; height: number };
  scaleFactor: number;
  rotation: number;
  isPrimary: boolean;
  isCompanion1: boolean;
}

export interface HoloWindowRuntimeState {
  bounds: WindowBounds | null;
  isFullScreen: boolean;
  isResizable: boolean;
  isAlwaysOnTop: boolean;
  isVisible: boolean;
  effectiveWindowMode: 'windowed' | 'fullscreen';
  effectiveRenderMode: RenderMode;
  activeDisplayId: number | null;
  activeDisplayLabel: string | null;
  activeDisplayIsCompanion1: boolean;
  simulatedC1Unplugged: boolean;
}

export interface AppSettings {
  renderMode: RenderMode;
  calibration: CalibrationConfig;
  soundEnabled: boolean;
  audioReactive: boolean;
  /** Saved audioReactive preference before pedestalVisible was turned OFF (restored when pedestalVisible turns back ON, default true) */
  audioReactiveBeforePedestalOff?: boolean;
  dayNightAuto: boolean;
  dayNightOverride: 'auto' | 'day' | 'night';
  customModelUrl: string | null;
  customModelName: string | null;
  customModelFormat?: AvatarFormat | null;
  customVrmaUrl?: string | null;
  customVrmaName?: string | null;
  hasLocalVmd?: boolean;
  vmdBaseUrl?: string | null;
  calibrationSource?: 'openstage-pipe' | 'cubevi-log' | 'default' | 'manual';
  calibrationDeviceId?: string | null;
  calibrationOriginCenter?: number | null;
  calibrationPlatformCenter?: number | null;
  /** Render 3D holographic showcase box / reference bezel + recessed back wall (stronger 3D depth pop) */
  dioramaEnabled: boolean;
  /** Alias for 3D holographic showcase box toggle (kept in sync with dioramaEnabled, default true) */
  showStageBox?: boolean;
  /** Camera zoom factor (0.6..2.8, default 1.12). Implemented via effectiveFov = baseFov / characterScale */
  characterScale: number;
  /** Horizontal screen offset (-1.5..1.5). + moves character RIGHT on screen (camera X = -characterOffsetX) */
  characterOffsetX: number;
  /** Vertical screen offset (-1.8..1.8). + moves character UP on screen (camera Y = baseY - characterOffsetY) */
  characterOffsetY: number;
  targetDisplayId: number | null;
  /** Smart window mode: 'auto' = fullscreen 3D on Companion 1, floating 2D widget on 2D monitors / when C1 unplugged */
  windowMode: WindowMode;
  /** Floating 2D desktop widget size preset ('small' 320x560 | 'medium' 420x740 | 'large' 540x940 | 'custom' user-dragged W×H) */
  widgetSizePreset?: WidgetSizePreset;
  /** Last user edge-dragged non-preset floating widget size (restored on cold start when widgetSizePreset === 'custom') */
  customWidgetSize: WidgetSize;
  /** Register KemiHolo in Windows login items (packaged builds only) */
  launchAtStartup: boolean;
  /** Antigravity executable launched by 🚀 ('' = auto: first discovered official native Antigravity.exe) */
  agyExecutablePath: string;
  /** Remote Voice & Multi-Device Hub URL (e.g. 'https://<hub-host>:19541', '' = unconfigured / local-only) */
  hubUrl: string;
  /** Custom PIN key for Remote Hub & Node Agent auth (4..64 printable ASCII chars, default '123456') */
  hubPin: string;
  /** Automatically push Desktop stage lighting/spectrum/background/trail adjustments to configured Web Hub (default true) */
  syncStageToWebHub?: boolean;
  /** Persisted custom dragged/resized floating window bounds keyed by display ID */
  windowBoundsByDisplay?: Record<string, WindowBounds>;
  /** Preferred 3D render mode when displayed fullscreen on Companion 1 (default 'swizzle') */
  preferred3dRenderMode?: RenderMode;
  /** Optional explicit manual debug render mode override on a non-3D 2D display (reset on display switch) */
  force2dDisplayRenderMode?: RenderMode | null;
  /** Automatically snap back to Companion 1 when C1 is connected / hot-plugged */
  autoFollowCompanion1?: boolean;
  /** Resolved runtime window form factor ('windowed' floating widget vs 'fullscreen' showcase) */
  effectiveWindowMode?: 'windowed' | 'fullscreen';
  /** Resolved runtime render output ('preview2d' automatically on 2D monitors / windowed widget) */
  effectiveRenderMode?: RenderMode;
  /** Resolved display ID where the holo window currently resides */
  activeDisplayId?: number | null;
  /** Friendly human-readable name of the active display */
  activeDisplayLabel?: string | null;
  /** Whether the active display is an OpenstageAI Companion 1 3D panel */
  activeDisplayIsCompanion1?: boolean;
  /** Model preset IDs removed/hidden by the user from the Control Panel character gallery */
  hiddenModelIds?: string[];
  /** Scene & character global exposure multiplier (0.40..1.30, default 0.78) */
  sceneBrightness?: number;
  /** Full 5-channel omnidirectional studio lighting rig (Front / Left / Right / Back / Ambient) */
  studioLighting: StudioLightingConfig;
  /** Main agent completion feedback ('both' default: victory chime + celebrate dance & star badge) */
  mainAgentDoneMode: AgentCompletionFeedbackMode;
  /** Subagent progress completion feedback ('sound_only' default: gentle ping only, NO celebrate dance) */
  subagentDoneMode: AgentCompletionFeedbackMode;
  /** Prominent 128-bar Hi-Fi laser holographic background audio spectrum visualizer (default true) */
  spectrumEnabled: boolean;
  /** Spectrum bounce sensitivity multiplier (0.20..2.20, default 1.00 balanced calibrated curve) */
  spectrumSensitivity: number;
  /** Spectrum max height ceiling as fraction of stage height (0.30..1.00, default 0.68) */
  spectrumMaxHeight?: number;
  /** Bottom Now-Playing music capsule showing NetEase Cloud Music / QQMusic / Spotify track (default true) */
  musicBarEnabled: boolean;
  /** Toggle 3D character + pedestal + particles visibility (false = pure background + optional spectrum) */
  characterVisible?: boolean;
  /** Toggle 3D obsidian pedestal / stage platform under character's feet (default true) */
  pedestalVisible?: boolean;
  /** Left-click HUD open/close character interaction ('walk_away' debounced walk off/back | 'random_motion' | 'none') */
  hudClickAction?: HudClickActionMode;
  /** Anti-spam debounce delay in seconds before character dissolves off-stage or materializes back (0.25..5.0, default 0.75) */
  hudWalkDelaySec?: number;
  /** Stage background mode ('default' deep space | 'color' custom gradient | 'image' | 'video') */
  backgroundMode?: BackgroundMode;
  /** Custom background primary color '#rrggbb' */
  backgroundColor?: string;
  /** Custom background secondary gradient color '#rrggbb' */
  backgroundGradientEnd?: string;
  /** Local HTTP URL for custom background image/GIF/video */
  customBackgroundUrl?: string | null;
  /** Display filename for custom background image/GIF/video */
  customBackgroundName?: string | null;
  /** Dimming overlay over custom background (0.00..0.85, default 0.18) */
  backgroundDim?: number;
  /** Pointer / fingertip particle trail mode ('fluorescence' | 'flame' | 'bubble' | 'off', default 'fluorescence') */
  cursorTrailMode?: CursorTrailMode;
  /** Pointer / fingertip particle trail tint hex color '#rrggbb' (default '#4fd1c5' Firefly emerald-cyan) */
  cursorTrailColor?: string;
  /** Hologram state control mode ('auto' real-time main+subagent state machine by default | 'manual' locked performance test) */
  stateControlMode?: StateControlMode;
  alwaysOnTop: boolean;
  holoVisible: boolean;
}

export interface EventPayload {
  state?: PetState;
  actorRole?: ActorRole;
  conversationId?: string;
  rootConversationId?: string;
  hookEventName?: string;
  toolName?: string;
  subagentCount?: number;
  delegatedToSubagent?: boolean;
  handoffToSubagents?: boolean;
  message?: string;
  icon?: 'none' | 'question' | 'alert' | 'star' | 'keyboard' | 'confetti' | string;
  source?: 'agy-hook' | 'agy-mcp' | 'control' | 'system' | string;
  timestamp?: number;
  soundEnabled?: boolean;
  audioReactive?: boolean;
  dayNightAuto?: boolean;
  customModelUrl?: string | null;
  customVrmaUrl?: string | null;
}

export interface PetRuntimeState {
  state: PetState;
  actorRole?: ActorRole;
  completionSignal?: CompletionSignal;
  toolName?: string;
  subagentCount: number;
  message?: string;
  icon?: string;
  source?: string;
  updatedAt: number;
}

export interface AgyStatus {
  connected: boolean;
  lastEventAt: number | null;
  pluginInstalled: boolean;
  planName?: string | null;
  planTier?: AgyPlanTier | null;
}

export interface InitSnapshot {
  petState: PetRuntimeState;
  settings: AppSettings;
  displays: DisplayInfo[];
  agyStatus: AgyStatus;
  nowPlaying?: NowPlayingInfo;
}

export type WsServerMessage =
  | { type: 'init'; payload: InitSnapshot }
  | { type: 'event'; payload: PetRuntimeState }
  | { type: 'settings'; payload: AppSettings }
  | { type: 'displays'; payload: DisplayInfo[] }
  | { type: 'agy_status'; payload: AgyStatus }
  | { type: 'now_playing'; payload: NowPlayingInfo };

export type SettingsPatch = Partial<Omit<AppSettings, 'calibration' | 'studioLighting'>> & {
  calibration?: Partial<CalibrationConfig>;
  studioLighting?: Partial<Omit<StudioLightingConfig, 'frontLight' | 'leftLight' | 'rightLight' | 'backLight'>> & {
    frontLight?: Partial<StudioLightChannel>;
    leftLight?: Partial<StudioLightChannel>;
    rightLight?: Partial<StudioLightChannel>;
    backLight?: Partial<StudioLightChannel>;
  };
};

export type WsClientMessage =
  | { type: 'update_settings'; payload: SettingsPatch }
  | { type: 'trigger_event'; payload: EventPayload }
  | { type: 'ping' };

export const STUDIO_LIGHTING_PRESETS: Record<
  Exclude<StudioLightingPresetId, 'custom'>,
  StudioLightingConfig
> = {
  'hsr-figurine': {
    presetId: 'hsr-figurine',
    shadingMode: 'soft',
    ambientIntensity: 0.54,
    ambientColor: '#fff1eb',
    frontLight: {
      enabled: true,
      intensity: 0.88,
      azimuthDeg: 14,
      elevationDeg: 20,
      color: '#fff5ee',
    },
    leftLight: {
      enabled: true,
      intensity: 0.32,
      azimuthDeg: -85,
      elevationDeg: 16,
      color: '#e0f2fe',
    },
    rightLight: {
      enabled: true,
      intensity: 0.30,
      azimuthDeg: 85,
      elevationDeg: 16,
      color: '#fde8e8',
    },
    backLight: {
      enabled: true,
      intensity: 0.76,
      azimuthDeg: 180,
      elevationDeg: 32,
      color: '#c4b5fd',
    },
  },
  'cool-warm-studio': {
    presetId: 'cool-warm-studio',
    shadingMode: 'soft',
    ambientIntensity: 0.46,
    ambientColor: '#f3effb',
    frontLight: {
      enabled: true,
      intensity: 0.78,
      azimuthDeg: 16,
      elevationDeg: 26,
      color: '#fff8f0',
    },
    leftLight: {
      enabled: true,
      intensity: 0.88,
      azimuthDeg: -95,
      elevationDeg: 22,
      color: '#38bdf8',
    },
    rightLight: {
      enabled: true,
      intensity: 0.82,
      azimuthDeg: 92,
      elevationDeg: 20,
      color: '#fbbf24',
    },
    backLight: {
      enabled: true,
      intensity: 1.05,
      azimuthDeg: 175,
      elevationDeg: 36,
      color: '#c084fc',
    },
  },
  'warm-skin': {
    presetId: 'warm-skin',
    shadingMode: 'soft',
    ambientIntensity: 0.68,
    ambientColor: '#fff3ec',
    frontLight: {
      enabled: true,
      intensity: 0.96,
      azimuthDeg: 14,
      elevationDeg: 20,
      color: '#fff9f2',
    },
    leftLight: {
      enabled: true,
      intensity: 0.48,
      azimuthDeg: -72,
      elevationDeg: 15,
      color: '#ffe4e6',
    },
    rightLight: {
      enabled: true,
      intensity: 0.45,
      azimuthDeg: 72,
      elevationDeg: 15,
      color: '#fef3c7',
    },
    backLight: {
      enabled: true,
      intensity: 0.65,
      azimuthDeg: 180,
      elevationDeg: 28,
      color: '#fbcfe8',
    },
  },
  'deep-space-rim': {
    presetId: 'deep-space-rim',
    shadingMode: 'soft',
    ambientIntensity: 0.36,
    ambientColor: '#dfe7ff',
    frontLight: {
      enabled: true,
      intensity: 0.62,
      azimuthDeg: 28,
      elevationDeg: 28,
      color: '#eef6ff',
    },
    leftLight: {
      enabled: true,
      intensity: 0.76,
      azimuthDeg: -108,
      elevationDeg: 24,
      color: '#2dd4bf',
    },
    rightLight: {
      enabled: true,
      intensity: 0.74,
      azimuthDeg: 108,
      elevationDeg: 24,
      color: '#818cf8',
    },
    backLight: {
      enabled: true,
      intensity: 1.45,
      azimuthDeg: 180,
      elevationDeg: 38,
      color: '#5eead4',
    },
  },
};

export const DEFAULT_STUDIO_LIGHTING: StudioLightingConfig = {
  ...STUDIO_LIGHTING_PRESETS['hsr-figurine'],
  frontLight: { ...STUDIO_LIGHTING_PRESETS['hsr-figurine'].frontLight },
  leftLight: { ...STUDIO_LIGHTING_PRESETS['hsr-figurine'].leftLight },
  rightLight: { ...STUDIO_LIGHTING_PRESETS['hsr-figurine'].rightLight },
  backLight: { ...STUDIO_LIGHTING_PRESETS['hsr-figurine'].backLight },
};

export const DEFAULT_CALIBRATION: CalibrationConfig = {
  pitch: 19.6145,
  slope: 0.1066,
  center: 4.6481875,
  viewCount: 40,
  depthStrength: 1.0,
  focalPlane: 0.0,
  invertViews: false,
  orientation: 'auto',
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  renderMode: 'swizzle',
  calibration: { ...DEFAULT_CALIBRATION },
  soundEnabled: true,
  audioReactive: true,
  audioReactiveBeforePedestalOff: true,
  dayNightAuto: true,
  dayNightOverride: 'auto',
  dioramaEnabled: true,
  showStageBox: true,
  customModelUrl: null,
  customModelName: null,
  customModelFormat: null,
  customVrmaUrl: null,
  customVrmaName: null,
  hasLocalVmd: false,
  vmdBaseUrl: null,
  calibrationSource: 'default',
  calibrationDeviceId: null,
  calibrationOriginCenter: 4.6481875,
  calibrationPlatformCenter: -0.6477275,
  characterScale: 1.12,
  characterOffsetX: 0.0,
  characterOffsetY: 0.30,
  targetDisplayId: null,
  windowMode: 'auto',
  widgetSizePreset: 'medium',
  customWidgetSize: { width: 460, height: 780 },
  launchAtStartup: false,
  agyExecutablePath: '',
  hubUrl: '',
  hubPin: '123456',
  syncStageToWebHub: true,
  windowBoundsByDisplay: {},
  preferred3dRenderMode: 'swizzle',
  force2dDisplayRenderMode: null,
  autoFollowCompanion1: true,
  effectiveWindowMode: 'windowed',
  effectiveRenderMode: 'preview2d',
  activeDisplayId: null,
  activeDisplayLabel: null,
  activeDisplayIsCompanion1: false,
  hiddenModelIds: [],
  sceneBrightness: 0.76,
  studioLighting: {
    ...DEFAULT_STUDIO_LIGHTING,
    frontLight: { ...DEFAULT_STUDIO_LIGHTING.frontLight },
    leftLight: { ...DEFAULT_STUDIO_LIGHTING.leftLight },
    rightLight: { ...DEFAULT_STUDIO_LIGHTING.rightLight },
    backLight: { ...DEFAULT_STUDIO_LIGHTING.backLight },
  },
  mainAgentDoneMode: 'both',
  subagentDoneMode: 'sound_only',
  spectrumEnabled: true,
  spectrumSensitivity: 1.0,
  spectrumMaxHeight: 0.68,
  musicBarEnabled: true,
  characterVisible: true,
  pedestalVisible: true,
  hudClickAction: 'walk_away',
  hudWalkDelaySec: 0.75,
  backgroundMode: 'default',
  backgroundColor: '#070b19',
  backgroundGradientEnd: '#161b33',
  customBackgroundUrl: null,
  customBackgroundName: null,
  backgroundDim: 0.18,
  cursorTrailMode: 'fluorescence',
  cursorTrailColor: '#4fd1c5',
  stateControlMode: 'auto',
  alwaysOnTop: true,
  holoVisible: true,
};

export const DEFAULT_PET_STATE: PetRuntimeState = {
  state: 'idle',
  subagentCount: 0,
  message: 'Kemi ready',
  icon: 'none',
  source: 'system',
  updatedAt: Date.now(),
};

export type ModelCategory = 'builtin' | 'pmx' | 'vrm' | 'playmate';
export type AvatarFormat = 'pmx' | 'glb' | 'vrm';

export interface LocalModelPreset {
  id: string;
  label: string;
  tag?: string;
  fileName: string;
  format: AvatarFormat;
  category: ModelCategory;
  thumbnailUrl?: string | null;
  pinned?: boolean;
  isUserImported?: boolean;
}

/**
 * IPC API exposed to renderer/control windows via electron/preload.ts
 */
export interface KemiElectronAPI {
  getInitState(): Promise<InitSnapshot>;
  getDisplays(): Promise<DisplayInfo[]>;
  updateSettings(patch: SettingsPatch): Promise<AppSettings>;
  resetCalibration(): Promise<AppSettings>;
  autoDetectCalibration(): Promise<{
    ok: boolean;
    settings: AppSettings;
    source: string;
    deviceId?: string;
    message: string;
  }>;
  triggerEvent(payload: EventPayload): Promise<PetRuntimeState>;
  snapToCompanion1(): Promise<{ ok: boolean; display?: DisplayInfo; message: string }>;
  snapToDisplay(displayId: number): Promise<{ ok: boolean; display?: DisplayInfo; message: string }>;
  toggleHoloWindow(): Promise<{ visible: boolean }>;
  openControlPanel(): Promise<{ ok: boolean }>;
  startWindowDrag(): void;
  stopWindowDrag(): void;
  getHoloWindowState(): Promise<HoloWindowRuntimeState>;
  simulateCompanion1Unplugged(unplugged: boolean): Promise<{
    ok: boolean;
    simulatedUnplugged: boolean;
    settings: AppSettings;
    displays: DisplayInfo[];
    windowState: HoloWindowRuntimeState;
  }>;
  selectCustomModel(): Promise<{ ok: boolean; url?: string; name?: string; message?: string }>;
  getLocalModelPresets(): Promise<LocalModelPreset[]>;
  applyLocalModelPreset(presetId: string): Promise<{ ok: boolean; url?: string; name?: string; message: string }>;
  resetToKemi(): Promise<AppSettings>;
  selectCustomVrma(): Promise<{ ok: boolean; url?: string; name?: string; message?: string }>;
  resetCustomVrma(): Promise<AppSettings>;
  selectCustomBackground(): Promise<{
    ok: boolean;
    url?: string;
    name?: string;
    mode?: BackgroundMode;
    message?: string;
  }>;
  resetCustomBackground(): Promise<AppSettings>;
  rebindAudioLoopback(): Promise<{
    ok: boolean;
    sampleRate?: number;
    loopbackConnected?: boolean;
    trackLabel?: string;
    message?: string;
  }>;
  installAgyPlugin(): Promise<{ ok: boolean; message: string; targetPath?: string }>;
  checkAgyPluginStatus(): Promise<{ installed: boolean; targetPath: string }>;
  quickAskSend(payload: QuickAskSendPayload): Promise<QuickAskStateResponse>;
  quickAskPoll(conversationId: string): Promise<QuickAskStateResponse>;
  quickAskStt(wavBase64: string): Promise<QuickAskSttResponse>;
  getAgyHudStatus(): Promise<AgyHudStatusResponse>;
  getAgySessionDetail(payload: AgySessionDetailPayload): Promise<AgySessionDetailResponse>;
  sendAgySessionReply(payload: AgySessionReplyPayload): Promise<AgySessionReplyResponse>;
  manageAgySession(payload: AgyManageSessionPayload): Promise<AgyManageSessionResponse>;
  getNowPlaying(): Promise<NowPlayingInfo>;
  launchAgy(): Promise<LaunchAgyResult>;
  discoverAgyExecutables(): Promise<AgyExecutableDiscovery>;
  selectCustomAgyExecutable(): Promise<{ ok: boolean; path?: string; message?: string }>;
  changeRemoteHubPin(payload: ChangeRemoteHubPinPayload): Promise<ChangeRemoteHubPinResult>;
  probeRemoteHubStatus(payload?: { hubUrl?: string; hubPin?: string }): Promise<RemoteHubProbeResult>;
  goOnlineToWebHub(): Promise<GoOnlineHubResult>;
  openRemoteHubInBrowser(hubUrl?: string): Promise<{ ok: boolean; url?: string; message: string }>;
  syncStageToWebHubNow(): Promise<SyncStageToWebHubResult>;
  syncModelToWebHubNow(): Promise<SyncModelToWebHubResult>;
  onSettingsChanged(cb: (settings: AppSettings) => void): () => void;
  onPetStateChanged(cb: (state: PetRuntimeState) => void): () => void;
  onDisplaysChanged(cb: (displays: DisplayInfo[]) => void): () => void;
  onAgyStatusChanged(cb: (status: AgyStatus) => void): () => void;
  onNowPlayingChanged(cb: (info: NowPlayingInfo) => void): () => void;
}
