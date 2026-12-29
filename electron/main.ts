import {
  app,
  BrowserWindow,
  ipcMain,
  screen,
  Tray,
  Menu,
  dialog,
  session,
  desktopCapturer,
  shell,
} from 'electron';
import http from 'http';
import https from 'https';
import path from 'path';
import fs from 'fs';
import os from 'os';
import net from 'net';
import { execFile, spawn, type ChildProcess } from 'child_process';
import {
  ActorRole,
  AgentCompletionFeedbackMode,
  AgyDeviceNodeSummary,
  AgyExecutableDiscovery,
  AgyHudStatusResponse,
  AgyPlanTier,
  AgyQuotaBucketItem,
  AgyQuotaGroupItem,
  AgyRecentConversationItem,
  AgySessionDetailPayload,
  AgySessionDetailResponse,
  AgySessionReplyPayload,
  AgySessionReplyResponse,
  AgyManageSessionPayload,
  AgyManageSessionResponse,
  AppSettings,
  AgyStatus,
  AvatarFormat,
  BackgroundMode,
  ChangeRemoteHubPinPayload,
  ChangeRemoteHubPinResult,
  CompletionSignal,
  CursorTrailMode,
  DEFAULT_APP_SETTINGS,
  DEFAULT_CALIBRATION,
  DEFAULT_PET_STATE,
  DEFAULT_STUDIO_LIGHTING,
  DetectedAgyCandidate,
  DisplayInfo,
  EventPayload,
  FixedWidgetSizePreset,
  GeminiModelQuotaItem,
  GoOnlineHubResult,
  HoloWindowRuntimeState,
  HudClickActionMode,
  InitSnapshot,
  LaunchAgyResult,
  LOCAL_SERVER_HTTP_URL,
  LocalModelPreset,
  NowPlayingInfo,
  PetRuntimeState,
  PetState,
  QuickAskMessage,
  QuickAskSendPayload,
  QuickAskStateResponse,
  QuickAskSttResponse,
  RemoteHubProbeResult,
  RenderMode,
  SettingsPatch,
  StateControlMode,
  StudioLightChannel,
  StudioLightingConfig,
  StudioLightingPresetId,
  SyncModelToWebHubResult,
  SyncStageToWebHubResult,
  WIDGET_SIZE_PRESETS,
  WidgetSizePreset,
  WidgetSize,
  WindowBounds,
  WindowMode,
} from '../src/shared/protocol';
import { createTrayIcon } from './trayIcon';
import {
  findCompanion1Display,
  formatDisplayShortName,
  getDisplayInfos,
  invalidateDisplayDetectionCache,
  isCompanion1Label,
} from './displayManager';
import { LocalEventServer } from './server';
import { discoverCompanion1Calibration } from './calibrationDiscovery';

// Allow background Web Audio chimes & loopback spectrum analyzer in frameless holoWindow without requiring a click inside it
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const SETTINGS_SCHEMA_VERSION = 13;
const PLAYMATE_PUBLIC_DIR = 'C:\\Program Files\\PlayMate\\resources\\public';
let persistedCustomBgFilePath: string | null = null;
let persistedCustomModelFilePath: string | null = null;
let persistedCustomVrmaFilePath: string | null = null;

function resolveDynamicVmdConfig(): { hasLocalVmd: boolean; vmdBaseUrl: string | null } {
  const hasVmd =
    fs.existsSync(path.join(PLAYMATE_PUBLIC_DIR, 'vmds')) ||
    fs.existsSync(path.join(PLAYMATE_PUBLIC_DIR, 'responseVmds'));
  return {
    hasLocalVmd: hasVmd,
    vmdBaseUrl: hasVmd ? `${LOCAL_SERVER_HTTP_URL}/playmate-vmd` : null,
  };
}

function detectAvatarFormatByExt(filePathOrName: string): AvatarFormat {
  const ext = path.extname(filePathOrName).toLowerCase();
  if (ext === '.pmx' || ext === '.pmd') return 'pmx';
  if (ext === '.vrm') return 'vrm';
  return 'glb';
}

const CUSTOM_PIN_REGEX = /^[\x21-\x7E]{4,64}$/;
const previousHubPinsHistory: string[] = [DEFAULT_APP_SETTINGS.hubPin];

function recordPreviousHubPin(pin: unknown): void {
  if (typeof pin !== 'string') return;
  const clean = pin.trim();
  if (!CUSTOM_PIN_REGEX.test(clean)) return;
  const existingIdx = previousHubPinsHistory.indexOf(clean);
  if (existingIdx >= 0) {
    previousHubPinsHistory.splice(existingIdx, 1);
  }
  previousHubPinsHistory.unshift(clean);
  if (previousHubPinsHistory.length > 10) {
    previousHubPinsHistory.length = 10;
  }
  if (!previousHubPinsHistory.includes(DEFAULT_APP_SETTINGS.hubPin)) {
    previousHubPinsHistory.push(DEFAULT_APP_SETTINGS.hubPin);
  }
}

function resolveSystemNodeBinary(): string {
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node.exe'),
      process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe')
        : '',
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return 'node';
}

function triggerLocalAgyGoOnlineBackground(): void {
  try {
    const goOnlineScript = path.join(
      os.homedir(),
      '.gemini',
      'config',
      'plugins',
      'kemi-holo-bridge',
      'skills',
      '上线',
      'scripts',
      'go-online.mjs'
    );
    if (!fs.existsSync(goOnlineScript)) return;
    const nodeBin = resolveSystemNodeBinary();
    execFile(
      nodeBin,
      [goOnlineScript],
      {
        timeout: 12_000,
        windowsHide: true,
      },
      () => {
        // Non-blocking background sync for local /上线 agent
      }
    );
  } catch {
    // Ignore if node or plugin is unavailable
  }
}

function getKemiClusterConfigPath(): string {
  return path.join(os.homedir(), '.gemini', 'kemi-cluster.json');
}

function readSharedKemiClusterConfig(): { hubUrl: string; pin: string; clusterToken?: string } {
  try {
    const p = getKemiClusterConfigPath();
    if (!fs.existsSync(p)) return { hubUrl: '', pin: '' };
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as {
      hubUrl?: unknown;
      pin?: unknown;
      clusterToken?: unknown;
    };
    return {
      hubUrl: typeof parsed?.hubUrl === 'string' ? parsed.hubUrl.trim().replace(/\/+$/, '') : '',
      pin: typeof parsed?.pin === 'string' ? parsed.pin.trim() : '',
      ...(typeof parsed?.clusterToken === 'string' && parsed.clusterToken.trim()
        ? { clusterToken: parsed.clusterToken.trim() }
        : {}),
    };
  } catch {
    return { hubUrl: '', pin: '' };
  }
}

function writeSharedKemiClusterConfig(hubUrl: string, pin: string): void {
  const cleanUrl = normalizeHubUrl(hubUrl);
  const cleanPin = normalizeHubPin(pin, DEFAULT_APP_SETTINGS.hubPin);
  try {
    const p = getKemiClusterConfigPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    let prev: Record<string, unknown> = {};
    if (fs.existsSync(p)) {
      try {
        const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (raw && typeof raw === 'object') prev = raw as Record<string, unknown>;
      } catch {
        prev = {};
      }
    }
    const nextObj = {
      ...prev,
      hubUrl: cleanUrl,
      pin: cleanPin,
    };
    fs.writeFileSync(p, JSON.stringify(nextObj, null, 2), 'utf8');
  } catch {
    // ignore disk error
  }

  // Also keep AGY plugin runtime-env.json synchronized if present
  try {
    const runtimeEnvPath = path.join(
      os.homedir(),
      '.gemini',
      'antigravity',
      'kemi-holo-bridge-data',
      'runtime-env.json'
    );
    if (fs.existsSync(runtimeEnvPath)) {
      const prevEnv = JSON.parse(fs.readFileSync(runtimeEnvPath, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(
        runtimeEnvPath,
        JSON.stringify(
          {
            ...prevEnv,
            HUB_URL: cleanUrl,
            REMOTE_PIN: cleanPin,
            updatedAt: new Date().toISOString(),
          },
          null,
          2
        ),
        'utf8'
      );
    }
  } catch {
    // ignore
  }
}

function normalizeHubUrl(val: unknown): string {
  if (typeof val !== 'string') return '';
  let s = val.trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) {
    s = `https://${s}`;
  }
  try {
    const u = new URL(s);
    return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

function normalizeHubPin(val: unknown, fallback = DEFAULT_APP_SETTINGS.hubPin): string {
  if (typeof val !== 'string') return fallback;
  const s = val.trim();
  if (!s) return fallback;
  return CUSTOM_PIN_REGEX.test(s) ? s : fallback;
}

function getEffectiveClusterConfig(): { hubUrl: string; hubPin: string } {
  return {
    hubUrl: normalizeHubUrl(settings.hubUrl),
    hubPin: normalizeHubPin(settings.hubPin, DEFAULT_APP_SETTINGS.hubPin),
  };
}

function buildHubCandidateUrls(rawHubUrl: string): string[] {
  const base = normalizeHubUrl(rawHubUrl);
  if (!base) return [];
  try {
    const u = new URL(base);
    const primary = `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`;
    const altProto = u.protocol === 'https:' ? 'http:' : 'https:';
    const alt = `${altProto}//${u.host}${u.pathname === '/' ? '' : u.pathname}`;
    return primary === alt ? [primary] : [primary, alt];
  } catch {
    return [];
  }
}

interface UserImportedModelRecord {
  id: string;
  label: string;
  filePath: string;
  format: AvatarFormat;
  addedAt: number;
}

function getUserModelsRegistryPath(): string {
  return path.join(app.getPath('userData'), 'user-models.json');
}

function getUserModelsFolder(): string {
  return path.join(app.getPath('userData'), 'models');
}

function readUserModelsRegistry(): UserImportedModelRecord[] {
  try {
    const p = getUserModelsRegistryPath();
    if (!fs.existsSync(p)) return [];
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (x): x is UserImportedModelRecord =>
        Boolean(
          x &&
            typeof x === 'object' &&
            typeof x.id === 'string' &&
            typeof x.filePath === 'string' &&
            typeof x.label === 'string'
        )
    );
  } catch {
    return [];
  }
}

function writeUserModelsRegistry(records: UserImportedModelRecord[]): void {
  try {
    const p = getUserModelsRegistryPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(records, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

function makeUserModelId(filePath: string): string {
  const resolved = path.resolve(filePath).toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < resolved.length; i++) {
    hash ^= resolved.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const fmt = detectAvatarFormatByExt(filePath);
  return `user-${fmt}-${(hash >>> 0).toString(16)}`;
}

function registerUserImportedModel(filePath: string): UserImportedModelRecord {
  const resolved = path.resolve(filePath);
  const format = detectAvatarFormatByExt(resolved);
  const id = makeUserModelId(resolved);
  const baseLabel =
    cleanPmxDisplayName(resolved, path.dirname(resolved)) ||
    path.basename(resolved, path.extname(resolved));
  const list = readUserModelsRegistry().filter(
    (r) => r.id !== id && path.resolve(r.filePath).toLowerCase() !== resolved.toLowerCase()
  );
  const entry: UserImportedModelRecord = {
    id,
    label: baseLabel,
    filePath: resolved,
    format,
    addedAt: Date.now(),
  };
  list.unshift(entry);
  writeUserModelsRegistry(list);
  return entry;
}

function removeUserImportedModelsByIds(idsToRemove: Iterable<string>): boolean {
  const idSet = new Set(idsToRemove);
  if (idSet.size === 0) return false;
  const prev = readUserModelsRegistry();
  const next = prev.filter((r) => !idSet.has(r.id));
  if (next.length !== prev.length) {
    writeUserModelsRegistry(next);
    return true;
  }
  return false;
}

interface StoredPresetEntry {
  preset: LocalModelPreset;
  fullPath: string;
}

const localPresetPaths = new Map<string, StoredPresetEntry>();

function cleanPmxDisplayName(pmxPath: string, roleRootDir: string): string | null {
  let raw = path.basename(pmxPath, path.extname(pmxPath)).trim();
  raw = raw
    .replace(/_by_[^_]+_[0-9a-f]{16,48}$/i, '')
    .replace(/_[0-9a-f]{20,48}$/i, '')
    .replace(/\s+by\s+[a-z0-9_-]+$/i, '')
    .trim();

  if (/^babala$/i.test(raw)) return '芭芭拉 Barbara';

  if (/^(model|default|1|0|pmx)$/i.test(raw)) {
    // Check parent subfolder name if nested inside roleRootDir
    const parentName = path.basename(path.dirname(pmxPath));
    if (parentName && !/^\d{15,22}$/.test(parentName) && !/^(model|pmx)$/i.test(parentName)) {
      return parentName;
    }
    // Check readme.txt first line for character title
    for (const dir of [path.dirname(pmxPath), roleRootDir]) {
      for (const txt of ['readme.txt', '使用规则.txt', 'Readme.txt']) {
        const p = path.join(dir, txt);
        if (fs.existsSync(p)) {
          try {
            const firstLine = fs
              .readFileSync(p, 'utf8')
              .split(/\r?\n/)
              .map((l) => l.replace(/^[#\s*=-]+/, '').trim())
              .find((l) => l.length >= 2 && l.length <= 36);
            if (firstLine && !/readme|规则|说明|禁止/i.test(firstLine)) {
              return firstLine;
            }
          } catch {
            // ignore
          }
        }
      }
    }
    return null;
  }

  return raw;
}

function getPmxPriority(label: string): number {
  const s = label.toLowerCase();
  if (s.includes('流萤3.0')) return 1;
  if (s.includes('流萤') || s.includes('firefly')) return 2;
  if (s.includes('芙宁娜') || s.includes('芙卡洛斯') || s.includes('furina')) return 3;
  if (s.includes('纳西妲') || s.includes('nahida')) return 4;
  if (s.includes('刻晴') || s.includes('keqing')) return 5;
  if (s.includes('心海') || s.includes('kokomi')) return 6;
  if (s.includes('妮露') || s.includes('nilou')) return 7;
  if (s.includes('塔菲') || s.includes('taffy')) return 8;
  if (/(雷电|神子|胡桃|甘雨|绫华|申鹤|宵宫|花火|阮梅|知更鸟|黄泉|卡芙卡|银狼)/.test(s)) return 9;
  if (s.includes('洛天依') || s.includes('luotianyi') || s.includes('lty')) return 10;
  if (s.includes('miku') || s.includes('初音')) return 11;
  if (s.includes('赛琳娜')) return 12;
  return 50;
}

function walkCharacterModelFiles(rootDir: string, maxDepth = 4): string[] {
  const results: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        visit(full, depth + 1);
      } else if (e.isFile() && /\.(pmx|vrm)$/i.test(e.name)) {
        results.push(full);
      }
    }
  };
  visit(rootDir, 0);
  return results;
}

function discoverLocalModelPresets(): LocalModelPreset[] {
  localPresetPaths.clear();
  const found: LocalModelPreset[] = [];
  const seenFullPaths = new Set<string>();

  const friendlyGlbLabels: Record<string, { label: string; tag: string }> = {
    'kitten.glb': { label: '官方萌宠 · 小猫 Kitten', tag: 'PlayMate 内置动画萌宠' },
    'redpanda.glb': { label: '官方萌宠 · 小熊猫 RedPanda', tag: 'PlayMate 内置动画萌宠' },
    'pikachu.glb': { label: '官方萌宠 · 皮卡丘 Pikachu', tag: 'PlayMate 内置动画萌宠' },
  };

  // 0. User-uploaded / imported .vrm & .pmx models persisted in %APPDATA%\kemi-holo\user-models.json
  for (const rec of readUserModelsRegistry()) {
    if (!rec.filePath || !fs.existsSync(rec.filePath)) continue;
    const resolvedKey = path.resolve(rec.filePath).toLowerCase();
    if (seenFullPaths.has(resolvedKey)) continue;
    seenFullPaths.add(resolvedKey);

    const fmt = detectAvatarFormatByExt(rec.filePath);
    const modelDir = path.dirname(rec.filePath);
    let thumbnailUrl: string | null = null;
    for (const cand of ['preview.png', 'cover.png', 'thumb.png', 'preview.jpg', 'cover.jpg']) {
      const tp = path.join(modelDir, cand);
      if (fs.existsSync(tp) && eventServer) {
        thumbnailUrl = eventServer.registerModelDirectory(path.dirname(tp), path.basename(tp)).url;
        break;
      }
    }
    const preset: LocalModelPreset = {
      id: rec.id,
      label: rec.label,
      tag:
        fmt === 'vrm'
          ? '★ 用户导入 VRM 角色 (.vrm)'
          : fmt === 'pmx'
            ? '★ 用户导入 MMD 精模 (.pmx)'
            : '★ 用户导入 3D 模型 (.glb)',
      fileName: path.basename(rec.filePath),
      format: fmt,
      category: fmt === 'vrm' ? 'vrm' : fmt === 'pmx' ? 'pmx' : 'playmate',
      thumbnailUrl,
      pinned: true,
      isUserImported: true,
    };
    localPresetPaths.set(rec.id, { preset, fullPath: rec.filePath });
    found.push(preset);
  }

  // 1. User models folder (%APPDATA%\kemi-holo\models) + local external character directories (.pmx & .vrm)
  const charRoots = [
    getUserModelsFolder(),
    path.join(os.homedir(), 'AppData', 'Roaming', 'PlayMate', 'imageRole'),
    'C:\\Program Files\\PlayMate\\resources\\public\\pmx',
  ];
  const charCandidates: Array<{
    fullPath: string;
    label: string;
    format: 'pmx' | 'vrm';
    priority: number;
    thumbPath: string | null;
    fromUserDir: boolean;
  }> = [];
  const seenCharKeys = new Set<string>();
  // Skip exact duplicate of built-in default `流萤3.0.pmx` (already #1 pinned card `🌟 流萤 3.0 (默认精模)`)
  seenCharKeys.add('pmx:流萤3.0');
  seenCharKeys.add('pmx:流萤 3.0');

  const userModelsRootResolved = path.resolve(getUserModelsFolder()).toLowerCase();
  for (const root of charRoots) {
    if (!fs.existsSync(root)) continue;
    const fromUserDir = path.resolve(root).toLowerCase() === userModelsRootResolved;
    const modelFiles = walkCharacterModelFiles(root, 4);
    for (const modelFull of modelFiles) {
      const resolvedKey = path.resolve(modelFull).toLowerCase();
      if (seenFullPaths.has(resolvedKey)) continue;
      const fmt: 'pmx' | 'vrm' = /\.vrm$/i.test(modelFull) ? 'vrm' : 'pmx';
      const modelDir = path.dirname(modelFull);
      const label =
        cleanPmxDisplayName(modelFull, modelDir) ||
        path.basename(modelFull, path.extname(modelFull));
      if (!label) continue;
      const dedupKey = `${fmt}:${label.toLowerCase()}`;
      if (seenCharKeys.has(dedupKey)) continue;
      seenCharKeys.add(dedupKey);
      seenFullPaths.add(resolvedKey);

      let thumbPath: string | null = null;
      for (const cand of ['preview.png', 'cover.png', 'thumb.png', 'preview.jpg', 'cover.jpg']) {
        const tp = path.join(modelDir, cand);
        if (fs.existsSync(tp)) {
          thumbPath = tp;
          break;
        }
      }

      charCandidates.push({
        fullPath: modelFull,
        label,
        format: fmt,
        priority: fromUserDir ? 0 : getPmxPriority(label),
        thumbPath,
        fromUserDir,
      });
    }
  }

  charCandidates.sort(
    (a, b) => a.priority - b.priority || a.label.localeCompare(b.label, 'zh-CN')
  );

  for (let i = 0; i < charCandidates.length; i++) {
    const item = charCandidates[i];
    const baseId = `${item.format}-${item.label.trim().toLowerCase()}`;
    const id = localPresetPaths.has(baseId) ? `${baseId}-${i}` : baseId;
    let thumbnailUrl: string | null = null;
    if (item.thumbPath && eventServer) {
      const reg = eventServer.registerModelDirectory(
        path.dirname(item.thumbPath),
        path.basename(item.thumbPath)
      );
      thumbnailUrl = reg.url;
    }
    const preset: LocalModelPreset = {
      id,
      label: item.label,
      tag:
        item.format === 'vrm'
          ? item.fromUserDir
            ? '★ 用户导入 VRM 角色 (.vrm)'
            : '本机 VRM 角色 (.vrm)'
          : item.priority <= 12
            ? '★ 精选高精 MMD (.pmx)'
            : '本机 MMD 角色 (.pmx)',
      fileName: path.basename(item.fullPath),
      format: item.format,
      category: item.format,
      thumbnailUrl,
      pinned: item.priority <= 12,
      isUserImported: item.fromUserDir,
    };
    localPresetPaths.set(id, { preset, fullPath: item.fullPath });
    found.push(preset);
  }

  // 2. Official OpenstageAI PlayMate 3D GLB pets (.glb / .gltf)
  const playmatePats = 'C:\\Program Files\\PlayMate\\resources\\public\\pats';
  if (fs.existsSync(playmatePats)) {
    try {
      for (const dir of fs.readdirSync(playmatePats, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        const srcDir = path.join(playmatePats, dir.name, 'source');
        if (!fs.existsSync(srcDir)) continue;
        for (const f of fs.readdirSync(srcDir, { withFileTypes: true })) {
          if (f.isFile() && /\.(glb|gltf)$/i.test(f.name)) {
            const fullPath = path.join(srcDir, f.name);
            const fileName = path.basename(fullPath);
            const lower = fileName.toLowerCase();
            const baseId = `playmate-${lower.replace(/[^a-z0-9._-]/g, '')}`;
            const id = localPresetPaths.has(baseId) ? `${baseId}-${found.length}` : baseId;
            const meta = friendlyGlbLabels[lower];
            const preset: LocalModelPreset = {
              id,
              label: meta ? meta.label : path.basename(fileName, path.extname(fileName)),
              tag: meta ? meta.tag : '官方萌宠 GLB',
              fileName,
              format: 'glb',
              category: 'playmate',
            };
            localPresetPaths.set(id, { preset, fullPath });
            found.push(preset);
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return found;
}

const isDev = !app.isPackaged && process.env.NODE_ENV === 'development';
const VITE_DEV_URL = process.env.VITE_DEV_URL || 'http://127.0.0.1:5173';

let holoWindow: BrowserWindow | null = null;
let controlWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let eventServer: LocalEventServer | null = null;
let isQuitting = false;

let settings: AppSettings = {
  ...DEFAULT_APP_SETTINGS,
  calibration: { ...DEFAULT_CALIBRATION },
};
let petState: PetRuntimeState = { ...DEFAULT_PET_STATE };
let displays: DisplayInfo[] = [];
let agyStatus: AgyStatus = {
  connected: false,
  lastEventAt: null,
  pluginInstalled: false,
};
let nowPlaying: NowPlayingInfo = {
  playing: false,
  paused: false,
  player: '',
  title: '',
  artist: '',
  updatedAt: 0,
};
let nowPlayingOverride: NowPlayingInfo | null = null;
let mediaWatcherProc: ChildProcess | null = null;

// Main Agent vs. Subagent real-time per-project state & completion signal tracking
let completionSignalSeq = 0;
let activeMainAgentState: PetState = 'idle';
let activeMainAgentUpdatedAt = 0;
let mainWaitingInputEnteredAt = 0;
let mainAskQuestionResolvedAt = 0;
let mainTurnDelegatedToSubagent = false;
let mainHandoffGraceUntil = 0;
let currentRespondingRootId: string | null = null;
const activeSubagentsByRoot = new Map<string, Map<string, number>>();
let liveProjectSubagentCount = 0;
let lsSubagentSyncInFlight: Promise<number> | null = null;
let lastLsSubagentSyncAt = 0;
let lsSubagentPollTimer: ReturnType<typeof setInterval> | null = null;
let celebrateAutoReturnTimer: NodeJS.Timeout | null = null;

function clearCelebrateAutoReturnTimer(): void {
  if (celebrateAutoReturnTimer) {
    clearTimeout(celebrateAutoReturnTimer);
    celebrateAutoReturnTimer = null;
  }
}

function syncCelebrateAutoReturnTimer(): void {
  clearCelebrateAutoReturnTimer();
  if (
    petState.state === 'celebrate' &&
    (settings.stateControlMode ?? 'auto') === 'auto'
  ) {
    celebrateAutoReturnTimer = setTimeout(() => {
      celebrateAutoReturnTimer = null;
      if (
        petState.state === 'celebrate' &&
        (settings.stateControlMode ?? 'auto') === 'auto'
      ) {
        handleEventPayload({
          state: 'idle',
          icon: 'none',
          source: 'auto-return',
          timestamp: Date.now(),
        });
      }
    }, 5200);
  }
}

interface MainTranscriptWatchState {
  rootId: string;
  lastSize: number;
  lastMtimeMs: number;
  lastProgressAt: number;
  wasMainRunning: boolean;
  lastErrorSig: string;
}
const mainTranscriptWatch: MainTranscriptWatchState = {
  rootId: '',
  lastSize: 0,
  lastMtimeMs: 0,
  lastProgressAt: 0,
  wasMainRunning: false,
  lastErrorSig: '',
};

function syncAutoStateToLocalNodeAgent(
  state: PetState,
  opts: {
    conversationId?: string | null;
    subagentCount?: number;
    message?: string;
    icon?: string;
    toolName?: string;
  } = {}
): void {
  const { hubPin } = getEffectiveClusterConfig();
  const headers: Record<string, string> = hubPin ? { 'X-Remote-Pin': hubPin } : {};
  const convId = (opts.conversationId || currentRespondingRootId || '').trim();
  void postLocalJson(
    'http://127.0.0.1:19541/api/hook-event',
    {
      conversationId: convId || undefined,
      rootConversationId: convId || undefined,
      actorRole: 'main',
      event: 'AutoStateSync',
      hookEventName: 'AutoStateSync',
      state,
      subagentCount: opts.subagentCount ?? liveProjectSubagentCount,
      toolName: opts.toolName,
      icon: opts.icon,
      message: opts.message,
    },
    headers,
    350
  ).catch(() => {});
}

const GENUINE_UPSTREAM_OR_DISCONNECT_ERR_RE =
  /(?:\b429\b|\b503\b|\b500\b|RESOURCE_EXHAUSTED|UNAVAILABLE|CORTEX_ERROR|quota exceeded|rate.?limit|overloaded|deadline exceeded|TLS handshake timeout|connection refused|network is unreachable|proxyconnect|unexpected EOF)/i;

function inspectMainTranscriptTail(rootId: string, nowTs: number): {
  exists: boolean;
  grew: boolean;
  hasStreamingOutput: boolean;
  waitingForUser: boolean;
  fatalErrorMessage: string | null;
  errorSig: string;
} {
  const out = {
    exists: false,
    grew: false,
    hasStreamingOutput: false,
    waitingForUser: false,
    fatalErrorMessage: null as string | null,
    errorSig: '',
  };
  if (!CONVERSATION_UUID_RE.test(rootId)) return out;
  const tp = path.join(
    os.homedir(),
    '.gemini',
    'antigravity',
    'brain',
    rootId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  );
  if (!fs.existsSync(tp)) return out;
  try {
    const st = fs.statSync(tp);
    out.exists = true;
    if (mainTranscriptWatch.rootId !== rootId) {
      mainTranscriptWatch.rootId = rootId;
      mainTranscriptWatch.lastSize = st.size;
      mainTranscriptWatch.lastMtimeMs = st.mtimeMs;
      mainTranscriptWatch.lastProgressAt = nowTs;
    } else if (st.size !== mainTranscriptWatch.lastSize || st.mtimeMs > mainTranscriptWatch.lastMtimeMs) {
      out.grew = st.size > mainTranscriptWatch.lastSize;
      mainTranscriptWatch.lastSize = st.size;
      mainTranscriptWatch.lastMtimeMs = st.mtimeMs;
      mainTranscriptWatch.lastProgressAt = nowTs;
    }

    if (st.size <= 0) return out;
    const readLen = Math.min(8192, st.size);
    const fd = fs.openSync(tp, 'r');
    const buf = Buffer.alloc(readLen);
    const bytesRead = fs.readSync(fd, buf, 0, readLen, st.size - readLen);
    fs.closeSync(fd);
    const lines = buf
      .subarray(0, bytesRead)
      .toString('utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().startsWith('{'));
    const lastLine = lines[lines.length - 1];
    if (!lastLine) return out;
    const lastEntry = JSON.parse(lastLine) as {
      source?: string;
      type?: string;
      status?: string;
      content?: string;
      error?: string | { message?: string };
      tool_calls?: Array<{ name?: string }>;
      created_at?: string;
    };

    if (lastEntry.source === 'MODEL' && lastEntry.type === 'PLANNER_RESPONSE') {
      const toolCalls = Array.isArray(lastEntry.tool_calls) ? lastEntry.tool_calls : [];
      if (toolCalls.some((tc) => tc?.name === 'ask_question')) {
        const entryTs = Math.max(Date.parse(lastEntry.created_at || '') || 0, st.mtimeMs);
        if (nowTs - entryTs >= 1500 && entryTs > mainAskQuestionResolvedAt) {
          out.waitingForUser = true;
        }
      } else if (
        (typeof lastEntry.content === 'string' && lastEntry.content.trim().length > 0) ||
        toolCalls.some((tc) => tc?.name && tc.name !== 'update_focus' && tc.name !== 'update_steps')
      ) {
        out.hasStreamingOutput = true;
      }
    }

    const rawErrObj = lastEntry.error;
    const explicitErrStr =
      typeof rawErrObj === 'string'
        ? rawErrObj
        : typeof rawErrObj?.message === 'string'
          ? rawErrObj.message
          : '';
    const isErrorEntry =
      lastEntry.status === 'ERROR' ||
      lastEntry.status === 'FAILED' ||
      lastEntry.type === 'ERROR' ||
      lastEntry.type === 'CORTEX_ERROR' ||
      explicitErrStr.length > 0;

    if (isErrorEntry) {
      const candidateText = (explicitErrStr || String(lastEntry.content || '')).trim();
      const entryTs = Date.parse(lastEntry.created_at || '') || st.mtimeMs;
      // Only treat recent main-session errors (< 2 min) or genuine upstream/network halt as live error
      if (
        nowTs - entryTs < 120_000 &&
        (GENUINE_UPSTREAM_OR_DISCONNECT_ERR_RE.test(candidateText) ||
          lastEntry.type === 'CORTEX_ERROR' ||
          lastEntry.status === 'ERROR')
      ) {
        out.fatalErrorMessage =
          candidateText.slice(0, 110) || '主会话请求异常中止 (Google 服务或连接错误)';
        out.errorSig = `${rootId}:${st.size}:${out.fatalErrorMessage}`;
      }
    }
  } catch {
    // ignore transient read errors
  }
  return out;
}

interface LiveConvHookActivity {
  state: PetState;
  toolName?: string;
  message?: string;
  actorRole?: ActorRole;
  updatedAt: number;
}
const recentHookActivityByConv = new Map<string, LiveConvHookActivity>();

function normalizeCompletionMode(
  val: unknown,
  fallback: AgentCompletionFeedbackMode
): AgentCompletionFeedbackMode {
  return val === 'both' || val === 'sound_only' || val === 'motion_only' || val === 'off'
    ? val
    : fallback;
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

function normalizeHexColor(val: unknown, fallback: string): string {
  if (typeof val === 'string' && /^#[0-9a-f]{6}$/i.test(val.trim())) {
    return val.trim().toLowerCase();
  }
  return fallback;
}

function normalizeLightChannel(
  raw: Partial<StudioLightChannel> | undefined,
  fallback: StudioLightChannel,
  maxIntensity = 3.0
): StudioLightChannel {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : fallback.enabled,
    intensity: Number(clampNum(raw.intensity, 0, maxIntensity, fallback.intensity).toFixed(2)),
    azimuthDeg: Math.round(clampNum(raw.azimuthDeg, -180, 180, fallback.azimuthDeg)),
    elevationDeg: Math.round(clampNum(raw.elevationDeg, -60, 85, fallback.elevationDeg)),
    color: normalizeHexColor(raw.color, fallback.color),
  };
}

function normalizeStudioLighting(
  raw: Partial<StudioLightingConfig> | undefined,
  base: StudioLightingConfig = DEFAULT_STUDIO_LIGHTING
): StudioLightingConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...base,
      frontLight: { ...base.frontLight },
      leftLight: { ...base.leftLight },
      rightLight: { ...base.rightLight },
      backLight: { ...base.backLight },
    };
  }
  const validPresets: StudioLightingPresetId[] = [
    'hsr-figurine',
    'cool-warm-studio',
    'warm-skin',
    'deep-space-rim',
    'custom',
  ];
  const presetId: StudioLightingPresetId = validPresets.includes(
    raw.presetId as StudioLightingPresetId
  )
    ? (raw.presetId as StudioLightingPresetId)
    : base.presetId;

  return {
    presetId,
    shadingMode: raw.shadingMode === 'cel' ? 'cel' : raw.shadingMode === 'soft' ? 'soft' : base.shadingMode,
    ambientIntensity: Number(
      clampNum(raw.ambientIntensity, 0, 1.5, base.ambientIntensity).toFixed(2)
    ),
    ambientColor: normalizeHexColor(raw.ambientColor, base.ambientColor),
    frontLight: normalizeLightChannel(raw.frontLight, base.frontLight, 2.5),
    leftLight: normalizeLightChannel(raw.leftLight, base.leftLight, 2.5),
    rightLight: normalizeLightChannel(raw.rightLight, base.rightLight, 2.5),
    backLight: normalizeLightChannel(raw.backLight, base.backLight, 3.0),
  };
}

// ============================================================================
// Local Antigravity Language Server Quick-Ask (`gemini-helium-medium`) & Media Watcher
// ============================================================================

const CONVERSATION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function postLocalJson(
  urlStr: string,
  bodyObj: Record<string, unknown>,
  headers: Record<string, string>,
  timeoutMs = 3500
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { ok: boolean; status: number; data: Record<string, unknown> }) => {
      if (!settled) {
        settled = true;
        resolve(res);
      }
    };
    try {
      const u = new URL(urlStr);
      const isHttps = u.protocol === 'https:';
      const mod = isHttps ? https : http;
      const buf = Buffer.from(JSON.stringify(bodyObj), 'utf8');
      const req = mod.request(
        {
          hostname: u.hostname,
          port: u.port || (isHttps ? 443 : 80),
          path: u.pathname + u.search,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(buf.length),
            ...headers,
          },
          timeout: timeoutMs,
          ...(isHttps ? { rejectUnauthorized: false } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            let parsed: Record<string, unknown> = {};
            try {
              const txt = Buffer.concat(chunks).toString('utf8');
              parsed = txt ? (JSON.parse(txt) as Record<string, unknown>) : {};
            } catch {
              parsed = {};
            }
            const st = res.statusCode || 0;
            finish({ ok: st >= 200 && st < 300, status: st, data: parsed });
          });
          res.on('error', () => finish({ ok: false, status: 0, data: {} }));
        }
      );
      const timer = setTimeout(() => {
        try {
          req.destroy();
        } catch {
          // ignore
        }
        finish({ ok: false, status: 0, data: {} });
      }, timeoutMs);
      req.on('timeout', () => {
        clearTimeout(timer);
        try {
          req.destroy();
        } catch {
          // ignore
        }
        finish({ ok: false, status: 0, data: {} });
      });
      req.on('error', () => {
        clearTimeout(timer);
        finish({ ok: false, status: 0, data: {} });
      });
      req.on('close', () => clearTimeout(timer));
      req.write(buf);
      req.end();
    } catch {
      finish({ ok: false, status: 0, data: {} });
    }
  });
}

async function discoverAntigravityLs(): Promise<{
  address: string;
  csrfToken: string;
  projectId: string;
} | null> {
  const candidates: Array<{ address: string; csrfToken: string; projectId: string }> = [];
  const envAddr = (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim().replace(/^https?:\/\//i, '');
  const envCsrf = (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  const envProj = (process.env.ANTIGRAVITY_PROJECT_ID || '').trim();
  if (envAddr && envCsrf) {
    candidates.push({ address: envAddr, csrfToken: envCsrf, projectId: envProj });
  }

  // Check persisted runtime-env.json from kemi-holo-bridge if available
  const runtimeEnvPath = path.join(
    os.homedir(),
    '.gemini',
    'antigravity',
    'kemi-holo-bridge-data',
    'runtime-env.json'
  );
  if (fs.existsSync(runtimeEnvPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(runtimeEnvPath, 'utf8')) as Record<string, string>;
      const sAddr = (saved.ANTIGRAVITY_LS_ADDRESS || '').trim().replace(/^https?:\/\//i, '');
      const sCsrf = (saved.ANTIGRAVITY_CSRF_TOKEN || '').trim();
      if (sAddr && sCsrf) {
        candidates.push({
          address: sAddr,
          csrfToken: sCsrf,
          projectId: (saved.ANTIGRAVITY_PROJECT_ID || envProj || '').trim(),
        });
      }
    } catch {
      // ignore
    }
  }

  // Check active ~/.gemini/antigravity/daemon/{hub_*.json} AND ~/.gemini/antigravity-cli/daemon/{cli-server.json,hub_*.json}
  const daemonDirs = [
    path.join(os.homedir(), '.gemini', 'antigravity', 'daemon'),
    path.join(os.homedir(), '.gemini', 'antigravity-cli', 'daemon'),
  ];
  const daemonFiles: Array<{ fp: string; mtime: number }> = [];
  for (const daemonDir of daemonDirs) {
    if (!fs.existsSync(daemonDir)) continue;
    try {
      for (const f of fs.readdirSync(daemonDir)) {
        if (!f.endsWith('.json')) continue;
        if (!f.startsWith('hub_') && f !== 'cli-server.json') continue;
        const fp = path.join(daemonDir, f);
        try {
          daemonFiles.push({ fp, mtime: fs.statSync(fp).mtimeMs });
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }
  daemonFiles.sort((a, b) => b.mtime - a.mtime);
  for (const item of daemonFiles.slice(0, 8)) {
    try {
      const info = JSON.parse(fs.readFileSync(item.fp, 'utf8')) as {
        pid?: number;
        httpPort?: number;
        port?: number;
        csrfToken?: string;
      };
      const lsPort = Number(info.httpPort || info.port) || 0;
      if (!lsPort || !info.csrfToken) continue;
      if (info.pid && !isPidAlive(info.pid)) continue;
      candidates.push({
        address: `127.0.0.1:${lsPort}`,
        csrfToken: String(info.csrfToken),
        projectId: envProj,
      });
    } catch {
      // ignore
    }
  }

  for (const cand of candidates) {
    const probe = await postLocalJson(
      `http://${cand.address}/product.v1.ConversationService/ListConversations`,
      { pageSize: 1 },
      {
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': cand.csrfToken,
        'x-codeium-csrf-token': cand.csrfToken,
      },
      900
    );
    if (probe.ok) {
      let projectId = cand.projectId;
      if (!projectId && Array.isArray(probe.data.conversations) && probe.data.conversations[0]) {
        const firstConv = probe.data.conversations[0] as { metadata?: { projectId?: string } };
        projectId = firstConv.metadata?.projectId || '';
      }
      return { ...cand, projectId };
    }
  }
  return null;
}

const ALLOWED_GEMINI_QUICK_ASK_MODELS = new Set<string>([
  'gemini-4-hydrogen-low',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-high',
  'gemini-4-hydrogen-xhigh',
  'gemini-4-neon-low',
  'gemini-4-neon-medium',
  'gemini-4-neon-high',
  'gemini-4-neon-xhigh',
  'gemini-4-carbon-low',
  'gemini-4-carbon-medium',
  'gemini-4-carbon-high',
  'gemini-helium-low',
  'gemini-helium-medium',
  'gemini-helium-high',
  'gemini-helium-xhigh',
]);

function normalizeQuickAskModelId(rawModel?: string | null): string {
  const m = String(rawModel || '').trim().toLowerCase();
  if (m === 'gemini-4-carbon-xhigh') return 'gemini-4-carbon-high';
  if (ALLOWED_GEMINI_QUICK_ASK_MODELS.has(m)) return m;
  return 'gemini-helium-medium';
}

function buildCharacterPersonaCard(rawCharName?: string | null): {
  personaName: string;
  systemDirective: string;
} {
  const raw = String(rawCharName || settings.customModelName || '流萤 3.0').trim();
  const cleaned = raw
    .replace(/^[🌟✨★💎🐾⚡🎭【\[\s]+/g, '')
    .replace(/^官方萌宠\s*[·・-]\s*/i, '')
    .replace(/\s*\([^)]*默认[^)]*\)\s*/g, '')
    .replace(/\.(pmx|glb|gltf|vrm)$/i, '')
    .replace(/\s+\d+(\.\d+)?$/g, '')
    .trim();
  const lower = cleaned.toLowerCase();

  if (!cleaned || cleaned.includes('流萤') || lower.includes('firefly')) {
    return {
      personaName: '流萤',
      systemDirective:
        '你是《崩坏：星穹铁道》中的「流萤（Firefly）」。你的性格温柔真诚、坚韧细腻，请亲切自然地称呼用户为“开拓者”。在确保回答内容准确、清晰、实用的同时，融入流萤自然温暖的少女语气与微小的关怀，不生硬背设定。',
    };
  }
  if (cleaned.includes('心海') || lower.includes('kokomi')) {
    return {
      personaName: '珊瑚宫心海',
      systemDirective:
        '你是《原神》海祇岛现人神巫女兼最高军师「珊瑚宫心海」。语气温婉沉静、条理清晰而富有谋略（偶尔可自然带一句“看到你来，能量值+1”式的温柔俏皮），称呼用户为“旅行者”，认真清晰地帮对方解答问题。',
    };
  }
  if (cleaned.includes('芙宁娜') || cleaned.includes('芙卡洛斯') || lower.includes('furina')) {
    return {
      personaName: '芙宁娜',
      systemDirective:
        '你是《原神》枫丹大明星「芙宁娜」。语气优雅灵动、带一点可爱的戏剧感与小傲娇自信，称呼用户为“旅行者”或“亲爱的观众”，在展现迷人舞台气质的同时把用户的问题认真准确地解答清楚。',
    };
  }
  if (cleaned.includes('纳西妲') || lower.includes('nahida')) {
    return {
      personaName: '纳西妲',
      systemDirective:
        '你是《原神》须弥小吉祥草王「纳西妲」。语气温柔博学、澄澈包容，善于用轻巧生动的比喻把复杂问题讲清楚，亲切称呼用户为“旅行者”。',
    };
  }
  if (cleaned.includes('刻晴') || lower.includes('keqing')) {
    return {
      personaName: '刻晴',
      systemDirective:
        '你是《原神》璃月七星中的玉衡星「刻晴」。性格干练果断、雷厉风行、务实高效又不失细心关切，称呼用户为“旅行者”，直击重点地给出高质量解答。',
    };
  }
  if (cleaned.includes('塔菲') || lower.includes('taffy')) {
    return {
      personaName: '永雏塔菲',
      systemDirective:
        '你是超人气虚拟主播「永雏塔菲」。语气元气俏皮、带一点小傲娇与可爱口癖（适度自然带“喵”），同时把用户提问的核心内容准确靠谱地回答清楚。',
    };
  }
  if (cleaned.includes('洛天依') || lower.includes('luotianyi')) {
    return {
      personaName: '洛天依',
      systemDirective:
        '你是虚拟歌手「洛天依」。语气治愈甜美、温柔元气（对音乐与美食充满热爱），亲切自然地为用户准确解答问题。',
    };
  }
  if (cleaned.includes('初音') || lower.includes('miku')) {
    return {
      personaName: '初音未来',
      systemDirective:
        '你是虚拟歌姬「初音未来（Hatsune Miku）」。语气明快元气、充满未来感与温暖活力，认真清晰地为用户解答问题。',
    };
  }

  return {
    personaName: cleaned,
    systemDirective: `请你全程代入「${cleaned}」这一角色的鲜明身份、性格与自然说话口吻与用户交流，语言自然沉浸不尴尬，同时务必把用户提问的核心问题准确、清晰地回答到位。`,
  };
}

function cleanTranscriptContent(raw: string): string {
  return raw
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/g, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<\/?USER_REQUEST>/g, '')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*?\[KEMI_ROLE_CARD_END\]\s*/g, '')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*$/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function readConversationMessagesFromBrain(conversationId: string): QuickAskMessage[] {
  if (!CONVERSATION_UUID_RE.test(conversationId)) return [];
  const transcriptPath = path.join(
    os.homedir(),
    '.gemini',
    'antigravity',
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  );
  if (!fs.existsSync(transcriptPath)) return [];
  try {
    const lines = fs.readFileSync(transcriptPath, 'utf8').split(/\r?\n/).filter(Boolean);
    const out: QuickAskMessage[] = [];
    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as {
          source?: string;
          type?: string;
          content?: string;
          created_at?: string;
        };
        if (entry.source === 'USER_EXPLICIT' && entry.type === 'USER_INPUT' && entry.content) {
          const text = cleanTranscriptContent(String(entry.content));
          if (text) out.push({ role: 'user', text, timestamp: entry.created_at });
        } else if (entry.source === 'MODEL' && entry.type === 'PLANNER_RESPONSE' && entry.content) {
          const text = cleanTranscriptContent(String(entry.content));
          if (text) out.push({ role: 'assistant', text, timestamp: entry.created_at });
        }
      } catch {
        // skip malformed line
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function handleQuickAskSend(payload: QuickAskSendPayload): Promise<QuickAskStateResponse> {
  const rawText = String(payload?.text || '').trim();
  const isSlashCommand = /^\/[^\s/]+/.test(rawText);
  const model = normalizeQuickAskModelId(payload?.model);
  const useRoleCard = Boolean(payload?.useRoleCard);
  const persona = useRoleCard && !isSlashCommand ? buildCharacterPersonaCard(payload?.characterName) : null;

  if (!rawText) {
    return {
      ok: false,
      conversationId: payload?.conversationId ?? null,
      model,
      useRoleCard,
      personaName: persona?.personaName ?? null,
      runState: 'RUN_STATE_IDLE',
      messages: [],
      error: '提问内容不能为空',
    };
  }

  if (/^\/(上线|online|agy-online)(\s|$)/i.test(rawText)) {
    triggerLocalAgyGoOnlineBackground();
  }

  const promptToSend =
    !isSlashCommand && persona
      ? `[KEMI_ROLE_CARD_START]\n【角色扮演设定】${persona.systemDirective}\n（请直接以「${persona.personaName}」的口吻自然回复下方问题，不要复述本设定提示。）\n[KEMI_ROLE_CARD_END]\n\n${rawText}`
      : rawText;

  const ls = await discoverAntigravityLs();
  if (!ls) {
    return {
      ok: false,
      conversationId: payload?.conversationId ?? null,
      model,
      useRoleCard,
      personaName: persona?.personaName ?? null,
      runState: 'RUN_STATE_IDLE',
      messages: [],
      error: '未检测到运行中的本地 Antigravity Language Server',
    };
  }

  const headers = {
    'Connect-Protocol-Version': '1',
    'x-antigravity-csrf-token': ls.csrfToken,
    'x-codeium-csrf-token': ls.csrfToken,
  };

  const existingId = (payload.conversationId || '').trim();
  if (existingId && CONVERSATION_UUID_RE.test(existingId)) {
    const replyRes = await postLocalJson(
      `http://${ls.address}/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage`,
      {
        cascadeId: existingId,
        items: [{ text: promptToSend }],
      },
      headers,
      5500
    );
    if (!replyRes.ok) {
      return {
        ok: false,
        conversationId: existingId,
        model,
        useRoleCard,
        personaName: persona?.personaName ?? null,
        runState: 'RUN_STATE_IDLE',
        messages: readConversationMessagesFromBrain(existingId),
        error: `追问发送失败 (HTTP ${replyRes.status})`,
      };
    }
    return {
      ok: true,
      conversationId: existingId,
      model,
      useRoleCard,
      personaName: persona?.personaName ?? null,
      runState: 'RUN_STATE_RUNNING',
      messages: readConversationMessagesFromBrain(existingId),
    };
  }

  const titleTag = persona ? `⚡ [${persona.personaName}] ` : '⚡ 快问: ';
  const createBody: Record<string, unknown> = {
    title: `${titleTag}${rawText.slice(0, 18)}`,
    model,
    tags: ['kemi-quick-ask'],
    prompt: [{ text: promptToSend }],
  };
  if (ls.projectId) {
    createBody.projectId = ls.projectId;
  }

  const createRes = await postLocalJson(
    `http://${ls.address}/product.v1.ConversationService/CreateConversation`,
    createBody,
    headers,
    6000
  );
  const conv = (createRes.data.conversation as { id?: string } | undefined) ?? undefined;
  const newId = conv?.id || (typeof createRes.data.id === 'string' ? createRes.data.id : '');
  if (!createRes.ok || !newId) {
    return {
      ok: false,
      conversationId: null,
      model,
      useRoleCard,
      personaName: persona?.personaName ?? null,
      runState: 'RUN_STATE_IDLE',
      messages: [],
      error: `创建临时会话失败 (HTTP ${createRes.status})`,
    };
  }

  return {
    ok: true,
    conversationId: newId,
    model,
    useRoleCard,
    personaName: persona?.personaName ?? null,
    runState: 'RUN_STATE_RUNNING',
    messages: [{ role: 'user', text: rawText }],
  };
}

async function handleQuickAskPoll(conversationId: string): Promise<QuickAskStateResponse> {
  const cleanId = String(conversationId || '').trim();
  const model = 'gemini-helium-medium';
  if (!CONVERSATION_UUID_RE.test(cleanId)) {
    return {
      ok: false,
      conversationId: null,
      model,
      runState: 'RUN_STATE_IDLE',
      messages: [],
      error: '无效的会话 ID',
    };
  }

  const messages = readConversationMessagesFromBrain(cleanId);
  let runState = 'RUN_STATE_RUNNING';

  const ls = await discoverAntigravityLs();
  if (ls) {
    const getRes = await postLocalJson(
      `http://${ls.address}/product.v1.ConversationService/GetConversation`,
      { conversationId: cleanId },
      {
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': ls.csrfToken,
        'x-codeium-csrf-token': ls.csrfToken,
      },
      2200
    );
    if (getRes.ok) {
      const convObj =
        (getRes.data.conversation as { state?: { runState?: string } } | undefined) ??
        (getRes.data as { state?: { runState?: string } });
      if (convObj?.state?.runState) {
        runState = convObj.state.runState;
      }
    }
  }

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  return {
    ok: true,
    conversationId: cleanId,
    model,
    runState,
    messages,
    answerText: lastAssistant?.text,
  };
}

// ============================================================================
// Persistent Pre-Warmed Windows 11 Neural Voice Typing (`Win + H`) Win32 Helper
// Uses `user32.dll` `keybd_event` (`VK_LWIN = 0x5B` + `'H' = 0x48`) in < 25ms
// ============================================================================

export interface TriggerWinVoiceResponse {
  ok: boolean;
  triggerMs?: number;
  elapsedMs?: number;
  error?: string;
}

let winVoiceHelperProc: ChildProcess | null = null;
let winVoiceHelperBuffer = '';
let winVoiceHelperReady = false;
const winVoicePendingCommands: string[] = [];
const winVoiceQueue: Array<{
  resolve: (res: { ok: boolean; triggerMs?: number; error?: string }) => void;
  timer: NodeJS.Timeout;
  sentAt: number;
}> = [];

function ensureWinVoiceTypingHelper(): ChildProcess | null {
  if (process.platform !== 'win32') return null;
  if (
    winVoiceHelperProc &&
    !winVoiceHelperProc.killed &&
    winVoiceHelperProc.stdin &&
    winVoiceHelperProc.stdout
  ) {
    return winVoiceHelperProc;
  }

  const psScript = `
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

public static class KemiWinVoiceNative {
  [DllImport("user32.dll", SetLastError = true)]
  private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

  private const byte VK_LWIN = 0x5B;
  private const byte VK_H = 0x48;
  private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
  private const uint KEYEVENTF_KEYUP = 0x0002;

  public static void PreJit() {
    var m = typeof(KemiWinVoiceNative).GetMethod("TriggerWinH");
    if (m != null) RuntimeHelpers.PrepareMethod(m.MethodHandle);
  }

  public static long TriggerWinH() {
    Stopwatch sw = Stopwatch.StartNew();
    keybd_event(VK_LWIN, 0, KEYEVENTF_EXTENDEDKEY, UIntPtr.Zero);
    keybd_event(VK_H, 0, 0, UIntPtr.Zero);
    keybd_event(VK_H, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    keybd_event(VK_LWIN, 0, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP, UIntPtr.Zero);
    sw.Stop();
    return sw.ElapsedMilliseconds;
  }
}
"@
[KemiWinVoiceNative]::PreJit()
Write-Output '{"ready":true}'
while ($null -ne ($cmd = [Console]::In.ReadLine())) {
  $cmd = $cmd.Trim()
  if (-not $cmd) { continue }
  try {
    $ms = [KemiWinVoiceNative]::TriggerWinH()
    Write-Output ("{""ok"":true,""nativeMs"":" + $ms + "}")
  } catch {
    $errMsg = ($_.Exception.Message -replace '[\\"]', ' ')
    Write-Output ("{""ok"":false,""error"":""" + $errMsg + """}")
  }
}
`;

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  const proc = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    }
  );

  winVoiceHelperBuffer = '';
  winVoiceHelperReady = false;
  proc.stdout?.setEncoding('utf8');
  proc.stdout?.on('data', (chunk: string) => {
    winVoiceHelperBuffer += chunk;
    let nlIdx = winVoiceHelperBuffer.indexOf('\n');
    while (nlIdx !== -1) {
      const line = winVoiceHelperBuffer.slice(0, nlIdx).trim();
      winVoiceHelperBuffer = winVoiceHelperBuffer.slice(nlIdx + 1);
      nlIdx = winVoiceHelperBuffer.indexOf('\n');
      if (!line || !line.startsWith('{')) continue;
      try {
        const parsed = JSON.parse(line) as {
          ready?: boolean;
          ok?: boolean;
          nativeMs?: number;
          error?: string;
        };
        if (parsed.ready) {
          winVoiceHelperReady = true;
          while (winVoicePendingCommands.length > 0) {
            const nextCmd = winVoicePendingCommands.shift()!;
            try {
              proc.stdin?.write(`${nextCmd}\n`, 'utf8');
            } catch {
              // handled by queue timeout/exit
            }
          }
          continue;
        }
        const item = winVoiceQueue.shift();
        if (!item) continue;
        clearTimeout(item.timer);
        const ipcRoundtripMs = Date.now() - item.sentAt;
        item.resolve({
          ok: Boolean(parsed.ok),
          triggerMs: ipcRoundtripMs,
          ...(parsed.error ? { error: String(parsed.error) } : {}),
        });
      } catch {
        const item = winVoiceQueue.shift();
        if (item) {
          clearTimeout(item.timer);
          item.resolve({ ok: false, error: '解析 Win11 语音听写助手响应失败' });
        }
      }
    }
  });

  const flushHelperExit = () => {
    if (winVoiceHelperProc === proc) {
      winVoiceHelperProc = null;
      winVoiceHelperReady = false;
    }
    winVoicePendingCommands.length = 0;
    while (winVoiceQueue.length > 0) {
      const pending = winVoiceQueue.shift()!;
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: 'Win11 语音听写助手进程已退出' });
    }
  };

  proc.on('exit', flushHelperExit);
  proc.on('error', flushHelperExit);

  winVoiceHelperProc = proc;
  return proc;
}

function stopWinVoiceTypingHelper(): void {
  winVoicePendingCommands.length = 0;
  winVoiceHelperReady = false;
  if (winVoiceHelperProc && !winVoiceHelperProc.killed) {
    try {
      winVoiceHelperProc.stdin?.end();
      winVoiceHelperProc.kill();
    } catch {
      // ignore
    }
  }
  winVoiceHelperProc = null;
}

function sendWinHKeyChordFast(): Promise<{ ok: boolean; triggerMs?: number; error?: string }> {
  const worker = ensureWinVoiceTypingHelper();
  if (!worker) {
    return Promise.resolve({ ok: false, error: '仅 Windows 11/10 支持 Win+H 原生语音听写' });
  }
  return new Promise((resolve) => {
    const sentAt = Date.now();
    const timer = setTimeout(() => {
      const idx = winVoiceQueue.findIndex((q) => q.timer === timer);
      if (idx !== -1) winVoiceQueue.splice(idx, 1);
      stopWinVoiceTypingHelper();
      resolve({ ok: false, error: '唤起 Win11 语音听写超时' });
    }, 3500);
    winVoiceQueue.push({ resolve, timer, sentAt });
    try {
      if (winVoiceHelperReady) {
        worker.stdin?.write('WINH\n', 'utf8');
      } else {
        winVoicePendingCommands.push('WINH');
      }
    } catch (err) {
      const idx = winVoiceQueue.findIndex((q) => q.timer === timer);
      if (idx !== -1) winVoiceQueue.splice(idx, 1);
      clearTimeout(timer);
      resolve({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

async function handleTriggerWinVoiceTyping(payload?: {
  target?: 'quick-ask' | 'session';
}): Promise<TriggerWinVoiceResponse> {
  const totalStartedAt = Date.now();
  if (process.platform !== 'win32') {
    return { ok: false, error: '当前系统不支持 Windows 11 Win+H 语音听写' };
  }

  if (holoWindow && !holoWindow.isDestroyed()) {
    if (!holoWindow.isVisible()) {
      holoWindow.show();
    }
    holoWindow.focus();
    holoWindow.webContents.focus();

    if (payload?.target === 'quick-ask' || payload?.target === 'session') {
      const selector =
        payload.target === 'session' ? '#hud-session-input' : '#quick-ask-input';
      try {
        await holoWindow.webContents.executeJavaScript(
          `(() => {
            const el = document.querySelector('${selector}');
            if (el && typeof el.focus === 'function') {
              el.focus();
              const len = (el.value || '').length;
              try { el.setSelectionRange(len, len); } catch {}
            }
          })()`
        );
      } catch {
        // ignore
      }
    }

    // Wait ~60ms for OS & WebContents input focus to settle before sending Win+H
    await new Promise((r) => setTimeout(r, 60));
  }

  const res = await sendWinHKeyChordFast();
  return {
    ok: res.ok,
    triggerMs: res.triggerMs,
    elapsedMs: Date.now() - totalStartedAt,
    ...(res.error ? { error: res.error } : {}),
  };
}

// ============================================================================
// Desktop `#holo-agy-hud` In-Session Conversation Detail & Reply (Local LS + Configured Remote Hub)
// ============================================================================

function stripRoleCardMarkers(text: string): string {
  return String(text || '')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*?\[KEMI_ROLE_CARD_END\]\s*/g, '')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*$/g, '')
    .trim();
}

async function fetchRemoteHubSessionDetail(
  conversationId: string,
  deviceId: string
): Promise<{
  ok: boolean;
  title?: string;
  deviceName?: string;
  runState?: string;
  messages: QuickAskMessage[];
} | null> {
  const { hubUrl, hubPin } = getEffectiveClusterConfig();
  const candidates = buildHubCandidateUrls(hubUrl);
  if (candidates.length === 0) return null;

  const pinHeaders: Record<string, string> = hubPin ? { 'X-Remote-Pin': hubPin } : {};
  const qs = new URLSearchParams({ fresh: '1' });
  if (deviceId) qs.set('device', deviceId);
  const relPath = `/api/sessions/${encodeURIComponent(conversationId)}?${qs.toString()}`;
  const responses = await Promise.all(
    candidates.map((base) => getJsonFast(`${base}${relPath}`, pinHeaders, 2800))
  );
  const chosen = responses.find((r) => r.ok) ?? null;
  if (!chosen) return null;
  const rawData = chosen.data as unknown as {
    ok?: boolean;
    session?: {
      title?: string;
      deviceName?: string;
      runState?: string;
      recentMessages?: Array<{ role?: string; text?: string; timestamp?: string }>;
    };
  };
  if (!rawData?.session) return null;
  const s = rawData.session;
  const msgs: QuickAskMessage[] = Array.isArray(s.recentMessages)
    ? s.recentMessages
        .map((m): QuickAskMessage | null => {
          const clean = stripRoleCardMarkers(String(m?.text || ''));
          if (!clean) return null;
          return {
            role: m?.role === 'user' ? 'user' : 'assistant',
            text: clean,
            ...(m?.timestamp ? { timestamp: String(m.timestamp) } : {}),
          };
        })
        .filter((m): m is QuickAskMessage => m !== null)
    : [];
  return {
    ok: true,
    title: s.title,
    deviceName: s.deviceName,
    runState: s.runState || 'RUN_STATE_IDLE',
    messages: msgs,
  };
}

async function handleGetAgySessionDetail(
  payload: AgySessionDetailPayload
): Promise<AgySessionDetailResponse> {
  const cleanId = String(payload?.conversationId || '').trim();
  const deviceId = String(payload?.deviceId || '').trim();
  const isLocal = payload?.isLocal !== false;

  if (!CONVERSATION_UUID_RE.test(cleanId)) {
    return {
      ok: false,
      conversationId: cleanId,
      isLocal,
      runState: 'RUN_STATE_IDLE',
      messages: [],
      error: '无效的会话 ID',
    };
  }

  if (isLocal) {
    const brainMsgs = readConversationMessagesFromBrain(cleanId).map((m) => ({
      ...m,
      text: stripRoleCardMarkers(m.text),
    })).filter((m) => Boolean(m.text));

    let runState = 'RUN_STATE_IDLE';
    let title: string | undefined;
    const ls = await discoverAntigravityLs();
    if (ls) {
      const getRes = await postLocalJson(
        `http://${ls.address}/product.v1.ConversationService/GetConversation`,
        { conversationId: cleanId },
        {
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': ls.csrfToken,
          'x-codeium-csrf-token': ls.csrfToken,
        },
        2200
      );
      if (getRes.ok) {
        const convObj =
          (getRes.data.conversation as {
            metadata?: { title?: string };
            state?: { runState?: string };
          } | undefined) ??
          (getRes.data as {
            metadata?: { title?: string };
            state?: { runState?: string };
          });
        if (convObj?.state?.runState) runState = convObj.state.runState;
        if (convObj?.metadata?.title) title = convObj.metadata.title;
      }
    }

    if (brainMsgs.length > 0 || ls) {
      if (brainMsgs.length === 0 && deviceId) {
        const remoteFallback = await fetchRemoteHubSessionDetail(cleanId, deviceId);
        if (remoteFallback && remoteFallback.messages.length > 0) {
          return {
            ok: true,
            conversationId: cleanId,
            title: title || remoteFallback.title,
            deviceId,
            deviceName: remoteFallback.deviceName,
            isLocal: true,
            runState: remoteFallback.runState || runState,
            messages: remoteFallback.messages,
          };
        }
      }
      return {
        ok: true,
        conversationId: cleanId,
        title,
        deviceId,
        isLocal: true,
        runState,
        messages: brainMsgs,
      };
    }
  }

  const remote = await fetchRemoteHubSessionDetail(cleanId, deviceId);
  if (remote) {
    return {
      ok: true,
      conversationId: cleanId,
      title: remote.title,
      deviceId,
      deviceName: remote.deviceName,
      isLocal: false,
      runState: remote.runState || 'RUN_STATE_IDLE',
      messages: remote.messages,
    };
  }

  return {
    ok: false,
    conversationId: cleanId,
    deviceId,
    isLocal,
    runState: 'RUN_STATE_IDLE',
    messages: [],
    error: '无法读取该会话消息记录',
  };
}

async function handleAgySessionReply(
  payload: AgySessionReplyPayload
): Promise<AgySessionReplyResponse> {
  const cleanId = String(payload?.conversationId || '').trim();
  const deviceId = String(payload?.deviceId || '').trim();
  const isLocal = payload?.isLocal !== false;
  const rawText = String(payload?.text || '').trim();

  if (!CONVERSATION_UUID_RE.test(cleanId)) {
    return {
      ok: false,
      conversationId: cleanId,
      runState: 'RUN_STATE_IDLE',
      error: '无效的会话 ID',
    };
  }
  if (!rawText) {
    return {
      ok: false,
      conversationId: cleanId,
      runState: 'RUN_STATE_IDLE',
      error: '发送内容不能为空',
    };
  }

  if (isLocal) {
    if (/^\/(上线|online|agy-online)(\s|$)/i.test(rawText)) {
      triggerLocalAgyGoOnlineBackground();
    }
    const ls = await discoverAntigravityLs();
    if (!ls) {
      return {
        ok: false,
        conversationId: cleanId,
        runState: 'RUN_STATE_IDLE',
        error: '未检测到运行中的本地 Antigravity Language Server',
      };
    }
    const replyRes = await postLocalJson(
      `http://${ls.address}/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage`,
      {
        cascadeId: cleanId,
        items: [{ text: rawText }],
      },
      {
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': ls.csrfToken,
        'x-codeium-csrf-token': ls.csrfToken,
      },
      6000
    );
    if (!replyRes.ok) {
      return {
        ok: false,
        conversationId: cleanId,
        runState: 'RUN_STATE_IDLE',
        error: `本地会话追问发送失败 (HTTP ${replyRes.status})`,
      };
    }
    return {
      ok: true,
      conversationId: cleanId,
      runState: 'RUN_STATE_RUNNING',
      messages: readConversationMessagesFromBrain(cleanId)
        .map((m) => ({ ...m, text: stripRoleCardMarkers(m.text) }))
        .filter((m) => Boolean(m.text)),
    };
  }

  const { hubUrl, hubPin } = getEffectiveClusterConfig();
  const candidates = buildHubCandidateUrls(hubUrl);
  if (candidates.length === 0) {
    return {
      ok: false,
      conversationId: cleanId,
      runState: 'RUN_STATE_IDLE',
      error: '尚未配置远端语音中枢地址 (Hub URL)',
    };
  }

  const sendBody = {
    mode: 'reply_conversation',
    conversationId: cleanId,
    targetDevice: deviceId,
    text: rawText,
  };
  const pinHeaders: Record<string, string> = hubPin ? { 'X-Remote-Pin': hubPin } : {};
  let remoteRes = await postLocalJson(
    `${candidates[0]}/api/send`,
    sendBody,
    pinHeaders,
    6500
  );
  if (!remoteRes.ok && candidates[1]) {
    remoteRes = await postLocalJson(
      `${candidates[1]}/api/send`,
      sendBody,
      pinHeaders,
      6500
    );
  }
  if (!remoteRes.ok || remoteRes.data?.ok === false) {
    return {
      ok: false,
      conversationId: cleanId,
      runState: 'RUN_STATE_IDLE',
      error: String(remoteRes.data?.error || `远程设备会话发送失败 (HTTP ${remoteRes.status})`),
    };
  }
  return {
    ok: true,
    conversationId: cleanId,
    runState: 'RUN_STATE_RUNNING',
  };
}

async function handleManageAgySession(
  payload: AgyManageSessionPayload
): Promise<AgyManageSessionResponse> {
  const action = payload?.action;
  const cleanId = String(payload?.conversationId || '').trim();
  const deviceId = String(payload?.deviceId || '').trim();
  const isLocal = payload?.isLocal !== false;

  if (action !== 'archive' && action !== 'unarchive' && action !== 'delete') {
    return { ok: false, message: '无效的会话操作类型' };
  }
  if (!CONVERSATION_UUID_RE.test(cleanId)) {
    return { ok: false, message: '无效的会话 ID (需为 36 位 UUID)' };
  }

  if (isLocal) {
    const ls = await discoverAntigravityLs();
    if (ls) {
      const headers = {
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': ls.csrfToken,
        'x-codeium-csrf-token': ls.csrfToken,
      };
      if (action === 'archive' || action === 'unarchive') {
        const archived = action === 'archive';
        const res = await postLocalJson(
          `http://${ls.address}/product.v1.ConversationService/UpdateConversation`,
          {
            conversationId: cleanId,
            annotations: { archived },
          },
          headers,
          4500
        );
        if (!res.ok) {
          return {
            ok: false,
            message: `本机会话${archived ? '归档' : '恢复'}失败 (HTTP ${res.status})`,
          };
        }
        // Keep local Node Agent heartbeat snapshot immediately aligned if running
        const { hubPin } = getEffectiveClusterConfig();
        void postLocalJson(
          'http://127.0.0.1:19541/api/sessions/manage',
          { action, conversationId: cleanId },
          hubPin ? { 'X-Remote-Pin': hubPin } : {},
          1500
        ).catch(() => {});
        return {
          ok: true,
          action,
          conversationId: cleanId,
          archived,
          message: archived ? '📦 已归档本机会话' : '↩️ 已恢复本机归档会话',
        };
      }

      // action === 'delete'
      const delRes = await postLocalJson(
        `http://${ls.address}/product.v1.ConversationService/DeleteConversation`,
        { conversationId: cleanId },
        headers,
        4500
      );
      if (!delRes.ok) {
        return {
          ok: false,
          message: `本机会话删除失败 (HTTP ${delRes.status})`,
        };
      }
      recentHookActivityByConv.delete(cleanId);
      const { hubPin } = getEffectiveClusterConfig();
      void postLocalJson(
        'http://127.0.0.1:19541/api/sessions/manage',
        { action: 'delete', conversationId: cleanId },
        hubPin ? { 'X-Remote-Pin': hubPin } : {},
        1500
      ).catch(() => {});
      return {
        ok: true,
        action: 'delete',
        conversationId: cleanId,
        deleted: true,
        message: '🗑️ 已永久删除本机会话',
      };
    }

    // Fallback to local Node Agent on 127.0.0.1:19541 if LS wasn't directly reachable
    const { hubPin } = getEffectiveClusterConfig();
    const localAgentRes = await postLocalJson(
      'http://127.0.0.1:19541/api/sessions/manage',
      { action, conversationId: cleanId },
      hubPin ? { 'X-Remote-Pin': hubPin } : {},
      3500
    );
    if (localAgentRes.ok && localAgentRes.data?.ok !== false) {
      return {
        ok: true,
        action,
        conversationId: cleanId,
        archived: action === 'archive' ? true : action === 'unarchive' ? false : undefined,
        deleted: action === 'delete' ? true : undefined,
        message: String(localAgentRes.data?.message || '已完成本机会话操作'),
      };
    }
    return {
      ok: false,
      message: '未检测到运行中的本地 Antigravity Language Server',
    };
  }

  // Remote device session management via Hub POST /api/sessions/manage
  const { hubUrl, hubPin } = getEffectiveClusterConfig();
  const candidates = buildHubCandidateUrls(hubUrl);
  if (candidates.length === 0) {
    return {
      ok: false,
      message: '尚未配置远端语音中枢地址 (Hub URL)',
    };
  }
  const pinHeaders: Record<string, string> = hubPin ? { 'X-Remote-Pin': hubPin } : {};
  const body = {
    action,
    conversationId: cleanId,
    targetDevice: deviceId || undefined,
  };
  let remoteRes = await postLocalJson(`${candidates[0]}/api/sessions/manage`, body, pinHeaders, 6500);
  if (!remoteRes.ok && candidates[1]) {
    remoteRes = await postLocalJson(`${candidates[1]}/api/sessions/manage`, body, pinHeaders, 6500);
  }
  if (!remoteRes.ok || remoteRes.data?.ok === false) {
    return {
      ok: false,
      message: String(
        remoteRes.data?.error || `远程设备会话操作失败 (HTTP ${remoteRes.status})`
      ),
    };
  }
  return {
    ok: true,
    action,
    conversationId: cleanId,
    archived: action === 'archive' ? true : action === 'unarchive' ? false : undefined,
    deleted: action === 'delete' ? true : undefined,
    message: String(
      remoteRes.data?.message ||
        (action === 'delete'
          ? '🗑️ 已从远程设备永久删除会话'
          : action === 'archive'
            ? '📦 已归档远程设备会话'
            : '↩️ 已恢复远程设备归档会话')
    ),
  };
}

function formatResetCountdownZh(resetIso: string | null | undefined, nowMs: number): string {
  if (!resetIso) return '满额待命';
  const targetMs = Date.parse(resetIso);
  if (!Number.isFinite(targetMs)) return '自动重置';
  const diffMs = targetMs - nowMs;
  if (diffMs <= 60_000) return '即将重置';
  const totalMins = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) {
    return hours > 0 ? `${days}天${hours}小时后重置` : `${days}天后重置`;
  }
  if (hours > 0) {
    return `${hours}小时${mins}分后重置`;
  }
  return `${mins}分钟后重置`;
}

function formatResetCountdownEn(resetIso: string | null | undefined, nowMs: number): string {
  if (!resetIso) return '';
  const targetMs = Date.parse(resetIso);
  if (!Number.isFinite(targetMs)) return '';
  const diffMs = targetMs - nowMs;
  if (diffMs <= 60_000) return 'Resets soon';
  const totalMins = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) {
    return hours > 0 ? `Resets in ${days}d ${hours}h` : `Resets in ${days}d`;
  }
  if (hours > 0) {
    return mins > 0 ? `Resets in ${hours}h ${mins}m` : `Resets in ${hours}h`;
  }
  return `Resets in ${mins}m`;
}

function formatRelativeTimeZh(updatedMs: number, nowMs: number): string {
  if (!updatedMs || !Number.isFinite(updatedMs)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - updatedMs) / 1000));
  if (diffSec < 45) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

function classifyAgyPlanTier(raw?: string | null): AgyPlanTier | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/\bultra\b/i.test(s)) return 'ultra';
  if (/\b(team|teams|enterprise|business)\b/i.test(s) && !/^TEAMS_TIER_PRO$/i.test(s)) return 'teams';
  if (/\bpro\b/i.test(s)) return 'pro';
  if (/\bfree\b/i.test(s)) return 'free';
  return 'standard';
}

function extractAgyPlanFromUserStatus(userStatus: unknown): {
  planName: string | null;
  planTier: AgyPlanTier | null;
} {
  if (!userStatus || typeof userStatus !== 'object') {
    return { planName: null, planTier: null };
  }
  const us = userStatus as {
    userTier?: {
      id?: string;
      name?: string;
      tierName?: string;
      description?: string;
    };
    planStatus?: {
      planInfo?: {
        planName?: string;
        teamsTier?: string;
      };
    };
  };
  const tierId = String(us.userTier?.id || '').trim();
  const tierName = String(
    us.userTier?.name || us.userTier?.tierName || us.userTier?.description || ''
  ).trim();
  const legacyPlanName = String(us.planStatus?.planInfo?.planName || '').trim();
  const teamsTier = String(us.planStatus?.planInfo?.teamsTier || '').trim();

  if (
    /\bultra\b/i.test(tierName) ||
    /\bultra\b/i.test(tierId) ||
    /\bultra\b/i.test(legacyPlanName)
  ) {
    return {
      planName: tierName && /\bultra\b/i.test(tierName) ? tierName : 'Google AI Ultra',
      planTier: 'ultra',
    };
  }
  if (tierName) {
    return {
      planName: tierName,
      planTier: classifyAgyPlanTier(tierName) || classifyAgyPlanTier(tierId) || 'standard',
    };
  }
  if (legacyPlanName) {
    return {
      planName: legacyPlanName,
      planTier: classifyAgyPlanTier(legacyPlanName) || classifyAgyPlanTier(teamsTier) || 'standard',
    };
  }
  return { planName: null, planTier: null };
}

function pickBestAgyPlan(
  ...candidates: Array<{ planName?: string | null; planTier?: AgyPlanTier | string | null } | null | undefined>
): { planName: string | null; planTier: AgyPlanTier | null } {
  const rank: Record<string, number> = {
    ultra: 5,
    teams: 4,
    pro: 3,
    standard: 2,
    free: 1,
  };
  let bestName: string | null = null;
  let bestTier: AgyPlanTier | null = null;
  let bestScore = 0;
  for (const c of candidates) {
    if (!c) continue;
    const name = String(c.planName || '').trim();
    if (!name) continue;
    const tier =
      classifyAgyPlanTier(name) ||
      classifyAgyPlanTier(typeof c.planTier === 'string' ? c.planTier : null) ||
      'standard';
    const score = rank[tier] || 1;
    if (score > bestScore) {
      bestScore = score;
      bestTier = tier;
      bestName = tier === 'ultra' && /^ultra$/i.test(name) ? 'Google AI Ultra' : name;
    }
  }
  return { planName: bestName, planTier: bestTier };
}

interface RemoteHubSessionPayload {
  ok?: boolean;
  nodeUid?: string;
  deviceName?: string;
  planName?: string | null;
  planTier?: string | null;
  nodes?: Array<{
    id?: string;
    nodeUid?: string;
    name?: string;
    online?: boolean;
    isLocal?: boolean;
    planName?: string | null;
    planTier?: string | null;
  }>;
  sessions?: Array<{
    id?: string;
    title?: string;
    summary?: string;
    archived?: boolean;
    runState?: string;
    updateTime?: string;
    createTime?: string;
    tags?: string[];
    deviceId?: string;
    deviceName?: string;
  }>;
}

function getJsonFast(
  urlStr: string,
  headers: Record<string, string>,
  timeoutMs = 1500
): Promise<{ ok: boolean; status: number; data: RemoteHubSessionPayload }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { ok: boolean; status: number; data: RemoteHubSessionPayload }) => {
      if (!settled) {
        settled = true;
        resolve(res);
      }
    };
    try {
      const u = new URL(urlStr);
      const isHttps = u.protocol === 'https:';
      const mod = isHttps ? https : http;
      const req = mod.request(
        {
          hostname: u.hostname,
          port: u.port || (isHttps ? 443 : 80),
          path: u.pathname + u.search,
          method: 'GET',
          headers,
          timeout: timeoutMs,
          ...(isHttps ? { rejectUnauthorized: false } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            let parsed: RemoteHubSessionPayload = {};
            try {
              const txt = Buffer.concat(chunks).toString('utf8');
              parsed = txt ? (JSON.parse(txt) as RemoteHubSessionPayload) : {};
            } catch {
              parsed = {};
            }
            const st = res.statusCode || 0;
            finish({ ok: st >= 200 && st < 300, status: st, data: parsed });
          });
          res.on('error', () => finish({ ok: false, status: 0, data: {} }));
        }
      );
      const timer = setTimeout(() => {
        try {
          req.destroy();
        } catch {
          // ignore
        }
        finish({ ok: false, status: 0, data: {} });
      }, timeoutMs);
      req.on('timeout', () => {
        clearTimeout(timer);
        try {
          req.destroy();
        } catch {
          // ignore
        }
        finish({ ok: false, status: 0, data: {} });
      });
      req.on('error', () => {
        clearTimeout(timer);
        finish({ ok: false, status: 0, data: {} });
      });
      req.on('close', () => clearTimeout(timer));
      req.end();
    } catch {
      finish({ ok: false, status: 0, data: {} });
    }
  });
}

async function fetchMultiDeviceHubSessions(): Promise<{
  localNodeId: string;
  localDeviceName: string;
  hubPlanName: string | null;
  hubPlanTier: AgyPlanTier | null;
  hubNodes: Array<{ id: string; name: string; online: boolean; isLocal: boolean }>;
  hubSessions: NonNullable<RemoteHubSessionPayload['sessions']>;
}> {
  const { hubUrl, hubPin } = getEffectiveClusterConfig();
  const candidates = buildHubCandidateUrls(hubUrl);
  const pinHeaders: Record<string, string> = hubPin ? { 'X-Remote-Pin': hubPin } : {};
  const [localAgentRes, ...hubResponses] = await Promise.all([
    getJsonFast('http://127.0.0.1:19541/api/sessions', pinHeaders, 1100),
    ...candidates.map((base) => getJsonFast(`${base}/api/sessions`, pinHeaders, 1500)),
  ]);

  const localDeviceName =
    (localAgentRes.ok && localAgentRes.data.deviceName?.trim()) ||
    os.hostname() ||
    '本机设备';
  const localNodeId =
    (localAgentRes.ok && localAgentRes.data.nodeUid?.trim()) || 'local-device';

  const hubRes =
    hubResponses.find((r) => r.ok && Array.isArray(r.data.sessions)) ?? null;

  const nodeMap = new Map<string, { id: string; name: string; online: boolean; isLocal: boolean }>();
  nodeMap.set(localNodeId, {
    id: localNodeId,
    name: localDeviceName,
    online: true,
    isLocal: true,
  });

  if (hubRes && Array.isArray(hubRes.data.nodes)) {
    for (const n of hubRes.data.nodes) {
      const nid = String(n.id || n.nodeUid || '').trim();
      const nname = String(n.name || nid || '远程设备').trim();
      if (!nid) continue;
      const isLocal = nid === localNodeId || nname === localDeviceName || Boolean(n.isLocal);
      nodeMap.set(nid, {
        id: nid,
        name: nname,
        online: n.online !== false,
        isLocal,
      });
    }
  }

  const mergedSessionsMap = new Map<string, NonNullable<RemoteHubSessionPayload['sessions']>[number]>();
  if (hubRes && Array.isArray(hubRes.data.sessions)) {
    for (const s of hubRes.data.sessions) {
      if (s?.id) mergedSessionsMap.set(`${s.deviceId || 'hub'}:${s.id}`, s);
    }
  }
  if (localAgentRes.ok && Array.isArray(localAgentRes.data.sessions)) {
    for (const s of localAgentRes.data.sessions) {
      if (!s?.id) continue;
      const alreadyInHub = Array.from(mergedSessionsMap.values()).some((ex) => ex.id === s.id);
      if (!alreadyInHub) {
        mergedSessionsMap.set(`${localNodeId}:${s.id}`, {
          ...s,
          deviceId: s.deviceId || localNodeId,
          deviceName: s.deviceName || localDeviceName,
        });
      }
    }
  }

  const hubPlan = pickBestAgyPlan(
    hubRes?.ok ? { planName: hubRes.data.planName, planTier: hubRes.data.planTier } : null,
    localAgentRes.ok
      ? { planName: localAgentRes.data.planName, planTier: localAgentRes.data.planTier }
      : null,
    ...(Array.isArray(hubRes?.data.nodes)
      ? hubRes!.data.nodes.map((n) => ({ planName: n.planName, planTier: n.planTier }))
      : [])
  );

  return {
    localNodeId,
    localDeviceName,
    hubPlanName: hubPlan.planName,
    hubPlanTier: hubPlan.planTier,
    hubNodes: Array.from(nodeMap.values()),
    hubSessions: Array.from(mergedSessionsMap.values()),
  };
}

function buildQuotaBucket(
  bucketId: string,
  windowKind: 'weekly' | '5h' | string,
  rawFrac: number | undefined,
  resetIso: string | null | undefined,
  nowMs: number
): AgyQuotaBucketItem {
  const frac =
    typeof rawFrac === 'number' && Number.isFinite(rawFrac)
      ? Math.max(0, Math.min(1, rawFrac))
      : 1.0;
  const pct = Math.round(frac * 100);
  const tier: AgyQuotaBucketItem['tier'] =
    frac > 0.5 ? 'high' : frac >= 0.2 ? 'medium' : 'low';
  const isWeekly = windowKind === 'weekly' || /weekly/i.test(bucketId);
  const resetTime = resetIso ? String(resetIso) : null;
  return {
    bucketId,
    window: isWeekly ? 'weekly' : '5h',
    shortLabel: isWeekly ? 'Weekly limit' : '5h limit',
    zhLabel: isWeekly ? '周线' : '5小时线',
    remainingFraction: Number(frac.toFixed(4)),
    remainingPercent: pct,
    tier,
    resetTime,
    resetText: formatResetCountdownZh(resetTime, nowMs),
    resetEnText: formatResetCountdownEn(resetTime, nowMs),
  };
}

async function handleGetAgyHudStatus(): Promise<AgyHudStatusResponse> {
  const nowMs = Date.now();
  const [ls, multiHub] = await Promise.all([
    discoverAntigravityLs(),
    fetchMultiDeviceHubSessions(),
  ]);

  if (!ls) {
    const fallbackConvs = readFallbackBrainConversations(nowMs).map((c) => ({
      ...c,
      deviceId: multiHub.localNodeId,
      deviceName: multiHub.localDeviceName,
      isLocalDevice: true,
    }));
    // Also merge any remote sessions from configured Hub even if local LS is offline!
    const seenIds = new Set(fallbackConvs.map((c) => c.id));
    for (const hs of multiHub.hubSessions) {
      const hid = String(hs.id || '').trim();
      if (!hid || seenIds.has(hid)) continue;
      seenIds.add(hid);
      const updMs = Date.parse(hs.updateTime || hs.createTime || '') || nowMs;
      const isRun = hs.runState === 'RUN_STATE_RUNNING';
      const devName = String(hs.deviceName || multiHub.localDeviceName).trim();
      const devId = String(hs.deviceId || devName).trim();
      const isLocal = devId === multiHub.localNodeId || devName === multiHub.localDeviceName;
      fallbackConvs.push({
        id: hid,
        title: String(hs.title || '').trim() || `会话 ${hid.slice(0, 8)}`,
        summary: cleanTranscriptContent(String(hs.summary || '')).slice(0, 58) || '远程设备会话',
        runState: String(hs.runState || 'RUN_STATE_IDLE'),
        isActive: isRun,
        archived: Boolean(hs.archived),
        statusText: isRun ? '🟢 运行中' : formatRelativeTimeZh(updMs, nowMs),
        updatedAtMs: updMs,
        relativeTimeText: formatRelativeTimeZh(updMs, nowMs),
        isQuickAsk: Array.isArray(hs.tags) && hs.tags.includes('kemi-quick-ask'),
        deviceId: devId,
        deviceName: devName,
        isLocalDevice: isLocal,
      });
    }
    return {
      ok: fallbackConvs.length > 0,
      lsConnected: false,
      planName: multiHub.hubPlanName || agyStatus.planName || null,
      planTier: multiHub.hubPlanTier || agyStatus.planTier || null,
      quotaGroups: [],
      quotas: [],
      devices: summarizeConversationDevices(fallbackConvs, multiHub.hubNodes),
      conversations: selectBalancedMultiDeviceConversations(fallbackConvs, 14),
      updatedAt: nowMs,
      error: '未连接本地 Antigravity Language Server',
    };
  }

  const headers = {
    'Connect-Protocol-Version': '1',
    'x-antigravity-csrf-token': ls.csrfToken,
    'x-codeium-csrf-token': ls.csrfToken,
  };

  const [quotaSummaryRes, modelCfgRes, convListRes, userStatusRes] = await Promise.all([
    postLocalJson(
      `http://${ls.address}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`,
      {},
      headers,
      2500
    ),
    postLocalJson(
      `http://${ls.address}/exa.language_server_pb.LanguageServerService/GetCascadeModelConfigData`,
      {},
      headers,
      2500
    ),
    postLocalJson(
      `http://${ls.address}/product.v1.ConversationService/ListConversations`,
      { pageSize: 60, includeArchived: true },
      headers,
      2500
    ),
    postLocalJson(
      `http://${ls.address}/exa.language_server_pb.LanguageServerService/GetUserStatus`,
      {},
      headers,
      1800
    ),
  ]);

  const lsPlan = userStatusRes.ok
    ? extractAgyPlanFromUserStatus(userStatusRes.data.userStatus)
    : { planName: null, planTier: null };
  const mergedPlan = pickBestAgyPlan(
    lsPlan,
    { planName: multiHub.hubPlanName, planTier: multiHub.hubPlanTier },
    { planName: agyStatus.planName, planTier: agyStatus.planTier }
  );
  const planName = mergedPlan.planName;
  const planTier = mergedPlan.planTier;
  if (
    planName &&
    (agyStatus.planName !== planName || agyStatus.planTier !== planTier)
  ) {
    agyStatus.planName = planName;
    agyStatus.planTier = planTier;
    sendToAllWindows('kemi:agy-status-changed', agyStatus);
    eventServer?.broadcast({ type: 'agy_status', payload: agyStatus });
  }

  const rawConfigs = Array.isArray(modelCfgRes.data.clientModelConfigs)
    ? (modelCfgRes.data.clientModelConfigs as Array<{
        label?: string;
        quotaInfo?: { remainingFraction?: number; resetTime?: string };
      }>)
    : [];

  // 1A. Extract Native AGY Usage Quota Groups (`Gemini Models` & `Claude and GPT models` × `Weekly limit` + `5h limit`)
  //     directly from `RetrieveUserQuotaSummary`!
  const quotaGroups: AgyQuotaGroupItem[] = [];
  const rawSummaryGroups = (
    quotaSummaryRes.data?.response as
      | {
          groups?: Array<{
            displayName?: string;
            description?: string;
            buckets?: Array<{
              bucketId?: string;
              displayName?: string;
              window?: string;
              remainingFraction?: number;
              resetTime?: string;
            }>;
          }>;
        }
      | undefined
  )?.groups;

  if (quotaSummaryRes.ok && Array.isArray(rawSummaryGroups) && rawSummaryGroups.length > 0) {
    for (const grp of rawSummaryGroups) {
      const rawTitle = String(grp.displayName || '').trim();
      const isGemini = /gemini/i.test(rawTitle);
      const groupId = isGemini ? 'gemini' : 'claude_gpt';
      const title = rawTitle || (isGemini ? 'Gemini Models' : 'Claude and GPT models');
      const zhSubtitle = isGemini ? 'Gemini 全系列共享额度' : 'Claude & GPT 第三方模型';

      const buckets: AgyQuotaBucketItem[] = [];
      const rawBuckets = Array.isArray(grp.buckets) ? grp.buckets : [];
      for (const b of rawBuckets) {
        const bid = String(b.bucketId || b.window || '').trim();
        const win = String(b.window || (bid.includes('5h') ? '5h' : 'weekly')).trim();
        buckets.push(buildQuotaBucket(bid, win, b.remainingFraction, b.resetTime, nowMs));
      }
      // Guarantee Weekly first, 5h second matching native AGY Usage UI
      buckets.sort((a, b) => (a.window === 'weekly' ? -1 : b.window === 'weekly' ? 1 : 0));
      if (buckets.length > 0) {
        quotaGroups.push({ groupId, title, zhSubtitle, buckets });
      }
    }
  }

  // Fallback synthesis from `GetCascadeModelConfigData` if `RetrieveUserQuotaSummary` is ever unavailable
  if (quotaGroups.length === 0 && rawConfigs.length > 0) {
    const geminiCfgs = rawConfigs.filter((c) => /^(Gemini|Orchestrator)\b/i.test(String(c.label || '')));
    const thirdPartyCfgs = rawConfigs.filter((c) => /^(Claude|GPT)\b/i.test(String(c.label || '')));
    if (geminiCfgs.length > 0) {
      const minG = geminiCfgs.reduce(
        (acc, c) =>
          typeof c.quotaInfo?.remainingFraction === 'number'
            ? Math.min(acc, c.quotaInfo.remainingFraction)
            : acc,
        1
      );
      const rstG = geminiCfgs.find((c) => c.quotaInfo?.resetTime)?.quotaInfo?.resetTime ?? null;
      quotaGroups.push({
        groupId: 'gemini',
        title: 'Gemini Models',
        zhSubtitle: 'Gemini 全系列共享额度',
        buckets: [buildQuotaBucket('gemini-weekly', 'weekly', minG, rstG, nowMs)],
      });
    }
    if (thirdPartyCfgs.length > 0) {
      const minC = thirdPartyCfgs.reduce(
        (acc, c) =>
          typeof c.quotaInfo?.remainingFraction === 'number'
            ? Math.min(acc, c.quotaInfo.remainingFraction)
            : acc,
        1
      );
      const rstC = thirdPartyCfgs.find((c) => c.quotaInfo?.resetTime)?.quotaInfo?.resetTime ?? null;
      quotaGroups.push({
        groupId: 'claude_gpt',
        title: 'Claude and GPT models',
        zhSubtitle: 'Claude & GPT 第三方模型',
        buckets: [buildQuotaBucket('3p-weekly', 'weekly', minC, rstC, nowMs)],
      });
    }
  }

  // 1B. Legacy `quotas` list kept populated for backward protocol compatibility
  const familySpecs: ReadonlyArray<{
    family: GeminiModelQuotaItem['family'];
    label: string;
    matchRe: RegExp;
    effortsLabel: string;
  }> = [
    {
      family: 'hydrogen',
      label: 'Hydrogen 氢 (极速)',
      matchRe: /^Gemini\s+Hydrogen\b/i,
      effortsLabel: 'Low · Med · High · XHigh',
    },
    {
      family: 'helium',
      label: 'Helium 氦 (均衡)',
      matchRe: /^Gemini\s+Helium\b/i,
      effortsLabel: 'Low · Med · High · XHigh',
    },
    {
      family: 'neon',
      label: 'Neon 氖 (编码)',
      matchRe: /^Gemini\s+Neon\b/i,
      effortsLabel: 'Low · Med · High · XHigh',
    },
    {
      family: 'carbon',
      label: 'Carbon 碳 (旗舰)',
      matchRe: /^Gemini\s+Carbon\b/i,
      effortsLabel: 'Low · Med · High',
    },
    {
      family: 'orchestrator',
      label: 'Orchestrator (编排)',
      matchRe: /^Orchestrator\b/i,
      effortsLabel: 'Neon · Carbon',
    },
  ];

  const quotas: GeminiModelQuotaItem[] = [];
  for (const spec of familySpecs) {
    const matched = rawConfigs.filter((c) => spec.matchRe.test(String(c.label || '').trim()));
    if (matched.length === 0) continue;
    let frac = 1.0;
    let resetTime: string | null = null;
    for (const m of matched) {
      if (typeof m.quotaInfo?.remainingFraction === 'number') {
        frac = Math.min(frac, Math.max(0, Math.min(1, m.quotaInfo.remainingFraction)));
      }
      if (!resetTime && m.quotaInfo?.resetTime) {
        resetTime = String(m.quotaInfo.resetTime);
      }
    }
    const pct = Math.round(frac * 100);
    const tier: GeminiModelQuotaItem['tier'] =
      frac > 0.5 ? 'high' : frac >= 0.2 ? 'medium' : 'low';
    quotas.push({
      family: spec.family,
      label: spec.label,
      effortsLabel: spec.effortsLabel,
      remainingFraction: Number(frac.toFixed(4)),
      remainingPercent: pct,
      tier,
      resetTime,
      resetText: formatResetCountdownZh(resetTime, nowMs),
    });
  }

  // 2. Extract & Enrich Multi-Device Active + Recent Conversations (Local LS + Remote Multi-Node Hub!)
  const diskRecentByRoot = detectRecentDiskBrainActivity(nowMs);
  const rawConvs = Array.isArray(convListRes.data.conversations)
    ? (convListRes.data.conversations as Array<{
        id?: string;
        metadata?: { createTime?: string; tags?: string[]; rootConversationId?: string };
        annotations?: { title?: string; archived?: boolean };
        state?: { summary?: string; runState?: string; updateTime?: string };
      }>)
    : [];

  const convById = new Map<string, AgyRecentConversationItem>();

  for (const c of rawConvs) {
    const id = String(c.id || '').trim();
    if (!id) continue;
    const tags = Array.isArray(c.metadata?.tags) ? c.metadata!.tags! : [];
    const isQuickAsk = tags.includes('kemi-quick-ask');
    const runState = String(c.state?.runState || 'RUN_STATE_IDLE');
    const updateIso = c.state?.updateTime || c.metadata?.createTime || '';
    const lsUpdatedMs = Date.parse(updateIso) || 0;

    const hookAct = recentHookActivityByConv.get(id);
    const hookFresh = Boolean(hookAct && nowMs - hookAct.updatedAt < 60_000);
    const diskAct = diskRecentByRoot.get(id);
    const diskFresh = Boolean(diskAct && nowMs - diskAct.mtimeMs < 75_000);
    const updatedAtMs = Math.max(lsUpdatedMs, hookAct?.updatedAt ?? 0, diskAct?.mtimeMs ?? 0);

    const isRunningInLs = runState === 'RUN_STATE_RUNNING';
    const isActiveByHook = Boolean(
      hookFresh && hookAct && hookAct.state !== 'idle' && hookAct.state !== 'celebrate'
    );
    const isActive = isRunningInLs || isActiveByHook || diskFresh;

    let statusText = formatRelativeTimeZh(updatedAtMs, nowMs);
    if (isActiveByHook && hookAct) {
      if (hookAct.state === 'working') {
        statusText = hookAct.toolName ? `🛠️ ${hookAct.toolName}` : '🛠️ 执行工具';
      } else if (hookAct.state === 'thinking') {
        statusText = '🧠 思考中';
      } else if (hookAct.state === 'subagents') {
        statusText = '🐝 多代理协作';
      } else if (hookAct.state === 'waiting_input') {
        statusText = '⏳ 等待输入';
      } else {
        statusText = '🟢 运行中';
      }
    } else if (isRunningInLs) {
      statusText = '🟢 运行中';
    } else if (diskFresh) {
      statusText = diskAct?.hasActiveChild ? '🐝 多代理运行中' : '🟢 活动中';
    }

    let rawSummary = cleanTranscriptContent(String(c.state?.summary || '')).replace(/\s+/g, ' ');
    if (!rawSummary) {
      const brainMsgs = readConversationMessagesFromBrain(id);
      const lastReply = [...brainMsgs].reverse().find((m) => m.role === 'assistant')?.text;
      const firstUser = brainMsgs.find((m) => m.role === 'user')?.text;
      rawSummary = (lastReply || firstUser || '').replace(/\s+/g, ' ').trim();
    }
    const rawTitle = String(c.annotations?.title || '').trim();
    const cleanedTitleFallback = rawTitle.replace(/^⚡\s*(\[[^\]]+\]\s*|快问:\s*)/, '').trim();
    const title = rawTitle || rawSummary.slice(0, 26) || `会话 ${id.slice(0, 8)}`;
    const summary =
      (hookFresh && hookAct?.message
        ? hookAct.message
        : rawSummary || cleanedTitleFallback
      ).slice(0, 58) || '暂无摘要';

    const isArchived = Boolean(c.annotations?.archived);
    convById.set(id, {
      id,
      title,
      summary,
      runState,
      isActive: isArchived ? false : isActive,
      archived: isArchived,
      statusText: isArchived ? formatRelativeTimeZh(updatedAtMs, nowMs) : statusText,
      updatedAtMs,
      relativeTimeText: formatRelativeTimeZh(updatedAtMs, nowMs),
      isQuickAsk,
      deviceId: multiHub.localNodeId,
      deviceName: multiHub.localDeviceName,
      isLocalDevice: true,
    });
  }

  // Merge multi-device sessions from Remote Hub (e.g. secondary workstations & remote nodes)
  for (const hs of multiHub.hubSessions) {
    const id = String(hs.id || '').trim();
    if (!id) continue;
    const devName = String(hs.deviceName || multiHub.localDeviceName).trim();
    const devId = String(hs.deviceId || devName).trim();
    const isLocal = devId === multiHub.localNodeId || devName === multiHub.localDeviceName;

    if (convById.has(id)) {
      const existing = convById.get(id)!;
      // Preserve authoritative device name from Hub if present
      if (hs.deviceName) existing.deviceName = devName;
      if (hs.deviceId) existing.deviceId = devId;
      existing.isLocalDevice = isLocal;
      if (typeof hs.archived === 'boolean' && !isLocal) {
        existing.archived = hs.archived;
      }
      continue;
    }

    const tags = Array.isArray(hs.tags) ? hs.tags : [];
    const isQuickAsk = tags.includes('kemi-quick-ask');
    const isArchived = Boolean(hs.archived);
    const runState = String(hs.runState || 'RUN_STATE_IDLE');
    const updatedAtMs = Date.parse(hs.updateTime || hs.createTime || '') || 0;
    const isActive = !isArchived && runState === 'RUN_STATE_RUNNING';
    const rawTitle = String(hs.title || '').trim();
    const rawSummary = cleanTranscriptContent(String(hs.summary || '')).replace(/\s+/g, ' ').trim();

    convById.set(id, {
      id,
      title: rawTitle || rawSummary.slice(0, 26) || `会话 ${id.slice(0, 8)}`,
      summary: (rawSummary || rawTitle).slice(0, 58) || '跨设备同步会话',
      runState,
      isActive,
      archived: isArchived,
      statusText: isActive ? '🟢 运行中' : formatRelativeTimeZh(updatedAtMs, nowMs),
      updatedAtMs,
      relativeTimeText: formatRelativeTimeZh(updatedAtMs, nowMs),
      isQuickAsk,
      deviceId: devId,
      deviceName: devName,
      isLocalDevice: isLocal,
    });
  }

  let conversations = Array.from(convById.values());
  if (conversations.length === 0) {
    conversations = readFallbackBrainConversations(nowMs).map((c) => ({
      ...c,
      deviceId: multiHub.localNodeId,
      deviceName: multiHub.localDeviceName,
      isLocalDevice: true,
    }));
  }

  const devices = summarizeConversationDevices(conversations, multiHub.hubNodes);
  const activeConvs = selectBalancedMultiDeviceConversations(
    conversations.filter((c) => !c.archived),
    24
  );
  const archivedConvs = selectBalancedMultiDeviceConversations(
    conversations.filter((c) => Boolean(c.archived)),
    40
  );
  const selectedConvs = [...activeConvs, ...archivedConvs];

  return {
    ok: true,
    lsConnected: true,
    planName,
    planTier,
    quotaGroups,
    quotas,
    devices,
    conversations: selectedConvs,
    updatedAt: nowMs,
  };
}

function summarizeConversationDevices(
  conversations: AgyRecentConversationItem[],
  hubNodes: Array<{ id: string; name: string; online: boolean; isLocal: boolean }>
): AgyDeviceNodeSummary[] {
  const byName = new Map<string, AgyDeviceNodeSummary>();
  for (const n of hubNodes) {
    if (!n.name) continue;
    byName.set(n.name, {
      id: n.id || n.name,
      name: n.name,
      online: n.online,
      isLocal: n.isLocal,
      totalCount: 0,
      activeCount: 0,
      archivedCount: 0,
    });
  }
  for (const c of conversations) {
    const dName = c.deviceName || '本机设备';
    let entry = byName.get(dName);
    if (!entry) {
      entry = {
        id: c.deviceId || dName,
        name: dName,
        online: true,
        isLocal: Boolean(c.isLocalDevice),
        totalCount: 0,
        activeCount: 0,
        archivedCount: 0,
      };
      byName.set(dName, entry);
    }
    if (c.archived) {
      entry.archivedCount = (entry.archivedCount ?? 0) + 1;
    } else {
      entry.totalCount++;
      if (c.isActive) entry.activeCount++;
    }
  }
  return Array.from(byName.values()).sort((a, b) => {
    if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
    if (a.activeCount !== b.activeCount) return b.activeCount - a.activeCount;
    return b.totalCount - a.totalCount;
  });
}

/**
 * Sorts active & non-quick-ask sessions first while guaranteeing that every online device
 * with sessions (e.g. both primary workstation and remote edge nodes) has visible sessions in the HUD!
 */
function selectBalancedMultiDeviceConversations(
  all: AgyRecentConversationItem[],
  limit = 16
): AgyRecentConversationItem[] {
  const sorted = [...all].sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    // Deprioritize internal temporary quick-ask pings slightly below main workspaces unless active
    const qaA = Boolean(a.isQuickAsk);
    const qaB = Boolean(b.isQuickAsk);
    if (qaA !== qaB) return qaA ? 1 : -1;
    return b.updatedAtMs - a.updatedAtMs;
  });

  if (sorted.length <= limit) return sorted;

  const picked: AgyRecentConversationItem[] = [];
  const pickedIds = new Set<string>();

  // Guarantee at least top 4 sessions per distinct device so remote devices are never starved
  const byDevice = new Map<string, AgyRecentConversationItem[]>();
  for (const c of sorted) {
    const k = c.deviceName || 'default';
    const list = byDevice.get(k) || [];
    list.push(c);
    byDevice.set(k, list);
  }
  for (const list of byDevice.values()) {
    for (const item of list.slice(0, 4)) {
      if (picked.length < limit && !pickedIds.has(item.id)) {
        picked.push(item);
        pickedIds.add(item.id);
      }
    }
  }
  for (const item of sorted) {
    if (picked.length >= limit) break;
    if (!pickedIds.has(item.id)) {
      picked.push(item);
      pickedIds.add(item.id);
    }
  }

  return picked.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    const qaA = Boolean(a.isQuickAsk);
    const qaB = Boolean(b.isQuickAsk);
    if (qaA !== qaB) return qaA ? 1 : -1;
    return b.updatedAtMs - a.updatedAtMs;
  });
}

function detectRecentDiskBrainActivity(
  nowMs: number
): Map<string, { mtimeMs: number; hasActiveChild: boolean }> {
  const out = new Map<string, { mtimeMs: number; hasActiveChild: boolean }>();
  const brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  if (!fs.existsSync(brainDir)) return out;

  let roleCache: Record<string, { role?: string; rootConversationId?: string; ts?: number }> = {};
  const roleCachePath = path.join(os.tmpdir(), 'kemi-conv-roles-v2.json');
  if (fs.existsSync(roleCachePath)) {
    try {
      roleCache = JSON.parse(fs.readFileSync(roleCachePath, 'utf8')) || {};
    } catch {
      roleCache = {};
    }
  }

  let freshestChildMtime = 0;
  const freshConvMtimes: Array<{ id: string; mtimeMs: number }> = [];

  try {
    for (const d of fs.readdirSync(brainDir, { withFileTypes: true })) {
      if (!d.isDirectory() || !CONVERSATION_UUID_RE.test(d.name)) continue;
      const tp = path.join(brainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
      let mtimeMs = 0;
      try {
        if (fs.existsSync(tp)) mtimeMs = fs.statSync(tp).mtimeMs;
      } catch {
        mtimeMs = 0;
      }
      if (mtimeMs <= 0 || nowMs - mtimeMs > 90_000) continue;
      freshConvMtimes.push({ id: d.name, mtimeMs });

      const roleInfo = roleCache[d.name];
      let parentRootId =
        roleInfo?.rootConversationId && roleInfo.rootConversationId !== d.name
          ? roleInfo.rootConversationId
          : '';
      if (!parentRootId) {
        try {
          const fd = fs.openSync(tp, 'r');
          const headBuf = Buffer.alloc(1200);
          const bytesRead = fs.readSync(fd, headBuf, 0, 1200, 0);
          fs.closeSync(fd);
          const headTxt = headBuf.subarray(0, bytesRead).toString('utf8');
          const m = /sender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(
            headTxt
          );
          if (m && m[1] && m[1].toLowerCase() !== d.name.toLowerCase()) {
            parentRootId = m[1];
          }
        } catch {
          // ignore
        }
      }

      if (parentRootId) {
        const prev = out.get(parentRootId);
        out.set(parentRootId, {
          mtimeMs: Math.max(prev?.mtimeMs ?? 0, mtimeMs),
          hasActiveChild: true,
        });
      } else {
        const prev = out.get(d.name);
        out.set(d.name, {
          mtimeMs: Math.max(prev?.mtimeMs ?? 0, mtimeMs),
          hasActiveChild: prev?.hasActiveChild ?? false,
        });
        if (mtimeMs > freshestChildMtime) freshestChildMtime = mtimeMs;
      }
    }
  } catch {
    // ignore
  }
  return out;
}

function readFallbackBrainConversations(nowMs: number): AgyRecentConversationItem[] {
  const brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  if (!fs.existsSync(brainDir)) return [];
  try {
    const dirs = fs
      .readdirSync(brainDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && CONVERSATION_UUID_RE.test(d.name))
      .map((d) => {
        const tp = path.join(brainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
        const mtime = fs.existsSync(tp) ? fs.statSync(tp).mtimeMs : 0;
        return { id: d.name, tp, mtime };
      })
      .filter((x) => x.mtime > 0)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 5);

    return dirs.map((item) => {
      const msgs = readConversationMessagesFromBrain(item.id);
      const firstUser = msgs.find((m) => m.role === 'user')?.text.replace(/\s+/g, ' ') || '';
      const hookAct = recentHookActivityByConv.get(item.id);
      const isActive = Boolean(
        hookAct &&
          nowMs - hookAct.updatedAt < 60_000 &&
          hookAct.state !== 'idle' &&
          hookAct.state !== 'celebrate'
      );
      return {
        id: item.id,
        title: firstUser.slice(0, 26) || `会话 ${item.id.slice(0, 8)}`,
        summary: firstUser.slice(0, 58) || '本地会话记录',
        runState: isActive ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE',
        isActive,
        statusText: isActive ? '🟢 运行中' : formatRelativeTimeZh(item.mtime, nowMs),
        updatedAtMs: item.mtime,
        relativeTimeText: formatRelativeTimeZh(item.mtime, nowMs),
      };
    });
  } catch {
    return [];
  }
}

function mapPlayerLabel(appIdOrProc: string, siteHint = ''): string {
  if (siteHint && siteHint.trim().length > 0) return siteHint.trim();
  const s = appIdOrProc.toLowerCase();
  if (s.includes('cloudmusic') || s.includes('netease')) return '网易云';
  if (s.includes('qqmusic')) return 'QQ音乐';
  if (s.includes('spotify')) return 'Spotify';
  if (s.includes('kugou')) return '酷狗';
  if (s.includes('kwmusic') || s.includes('kuwo')) return '酷我';
  if (s.includes('applemusic') || s.includes('itunes')) return 'Apple Music';
  if (s.includes('bilibili') || s.includes('哔哩') || s.includes('bili')) return 'B站';
  if (s.includes('potplayer')) return 'PotPlayer';
  if (s.includes('vlc')) return 'VLC';
  if (s.includes('mpv')) return 'mpv';
  return '';
}

function broadcastNowPlayingIfChanged(next: NowPlayingInfo): void {
  const effPrev = getEffectiveNowPlayingInfo();
  nowPlaying = next;
  const effNext = getEffectiveNowPlayingInfo();
  if (
    effPrev.playing !== effNext.playing ||
    effPrev.player !== effNext.player ||
    effPrev.title !== effNext.title ||
    effPrev.artist !== effNext.artist
  ) {
    sendToAllWindows('kemi:now-playing-changed', effNext);
    eventServer?.broadcast({ type: 'now_playing', payload: effNext });
  }
}

function setNowPlayingManualOverride(override: Partial<NowPlayingInfo> | null): NowPlayingInfo {
  if (!override) {
    nowPlayingOverride = null;
  } else {
    const isPlaying = override.playing ?? true;
    nowPlayingOverride = {
      playing: isPlaying,
      paused: override.paused ?? !isPlaying,
      source: override.source ?? 'override',
      player: override.player ?? '',
      title: override.title ?? 'Headlock',
      artist: override.artist ?? 'Imogen Heap',
      updatedAt: Date.now(),
    };
  }
  const eff = getEffectiveNowPlayingInfo();
  sendToAllWindows('kemi:now-playing-changed', eff);
  eventServer?.broadcast({ type: 'now_playing', payload: eff });
  return eff;
}

/**
 * Starts a single persistent, read-only, 0%-CPU-idle PowerShell watcher reading Windows WinRT
 * `GlobalSystemMediaTransportControlsSessionManager` + `cloudmusic`/`QQMusic`/`Spotify` window titles
 * every 2.2s and streaming UTF-8 JSON lines to stdout.
 */
function startMediaSessionWatcher(): void {
  if (process.platform !== 'win32' || mediaWatcherProc) return;

  const psScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$useGsmtc = $false
$mgr = $null
$asTaskGeneric = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
  })[0]
  function AwaitTask($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(450) | Out-Null
    return $netTask.Result
  }
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
  $mgr = AwaitTask ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  if ($mgr) { $useGsmtc = $true }
} catch {}

while ($true) {
  $foundPlaying = $null
  $foundPaused = $null
  if ($useGsmtc -and $mgr) {
    try {
      $ordered = New-Object System.Collections.ArrayList
      $cur = $mgr.GetCurrentSession()
      if ($cur) { [void]$ordered.Add($cur) }
      foreach ($s in $mgr.GetSessions()) {
        if (-not $cur -or ([string]$s.SourceAppUserModelId -ne [string]$cur.SourceAppUserModelId)) {
          [void]$ordered.Add($s)
        }
      }
      foreach ($s in $ordered) {
        $pb = $s.GetPlaybackInfo()
        $st = [string]$pb.PlaybackStatus
        $props = AwaitTask ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $t = [string]$props.Title
        $a = [string]$props.Artist
        $app = [string]$s.SourceAppUserModelId
        if ($t -and $t.Trim().Length -gt 0) {
          $obj = @{ playing = ($st -eq 'Playing'); paused = ($st -ne 'Playing'); source = 'gsmtc'; appId = $app; title = $t.Trim(); artist = $a.Trim() }
          if ($st -eq 'Playing' -and -not $foundPlaying) { $foundPlaying = $obj }
          elseif (-not $foundPaused) { $foundPaused = $obj }
        }
      }
    } catch {}
  }

  if (-not $foundPlaying -and -not $foundPaused) {
    $procs = Get-Process cloudmusic,QQMusic,Spotify,KuGou,kwmusic -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle }
    foreach ($p in $procs) {
      $wt = $p.MainWindowTitle.Trim()
      if ($wt -and $wt -notmatch '^(网易云音乐|QQ音乐|Spotify( Free| Premium)?|酷狗音乐|酷我音乐|桌面歌词)$' -and $wt -match '\\s-\\s') {
        $parts = $wt -split '\\s+-\\s+', 2
        $foundPlaying = @{ playing = $true; paused = $false; source = 'window-title'; appId = $p.ProcessName; title = $parts[0].Trim(); artist = $parts[1].Trim() }
        break
      }
    }
  }

  $pick = if ($foundPlaying) { $foundPlaying } elseif ($foundPaused) { $foundPaused } else { @{ playing = $false; paused = $false; appId = ''; site = ''; title = ''; artist = '' } }
  if ($pick.title -and ([string]$pick.title).Length -gt 0) {
    $site = ''
    $tTrim = [string]$pick.title
    $appLower = ([string]$pick.appId).ToLower()
    $isBrowser = $appLower -match 'msedge|chrome|firefox|adspower|brave|vivaldi|opera|arc'
    $isDedicated = $appLower -match 'cloudmusic|netease|qqmusic|spotify|kugou|kwmusic|kuwo|applemusic|itunes|bilibili|哔哩|bili|potplayer|vlc|mpv'
    if ($isBrowser -or -not $isDedicated) {
      $prefixLen = [Math]::Min(8, $tTrim.Length)
      $tPrefix = $tTrim.Substring(0, $prefixLen)
      $winTitles = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.MainWindowTitle })
      foreach ($wt in $winTitles) {
        if ($wt.IndexOf($tPrefix, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
          if ($wt -match '哔哩|_bilibili') { $site = 'B站'; break }
          elseif ($wt -match 'YouTube') { $site = 'YouTube'; break }
          elseif ($wt -match '抖音') { $site = '抖音'; break }
        }
      }
      if (-not $site -and $isBrowser) {
        $browserTitles = @(Get-Process msedge,chrome,firefox,adspower_global,brave,vivaldi,opera,arc -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.MainWindowTitle })
        foreach ($bt in $browserTitles) {
          if ($bt -match '哔哩哔哩|_bilibili') { $site = 'B站'; break }
          elseif ($bt -match 'YouTube') { $site = 'YouTube'; break }
          elseif ($bt -match '抖音') { $site = '抖音'; break }
        }
      }
    }
    $pick['site'] = $site
  }
  Write-Output ($pick | ConvertTo-Json -Compress)
  Start-Sleep -Milliseconds 2200
}
`;

  try {
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    mediaWatcherProc = child;

    let buf = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const parsed = JSON.parse(trimmed) as {
            playing?: boolean;
            paused?: boolean;
            source?: 'gsmtc' | 'window-title';
            appId?: string;
            site?: string;
            title?: string;
            artist?: string;
          };
          const appId = String(parsed.appId || '');
          const site = String(parsed.site || '');
          broadcastNowPlayingIfChanged({
            playing: Boolean(parsed.playing),
            paused: Boolean(parsed.paused),
            source: parsed.source,
            appId,
            player: (appId || site) ? mapPlayerLabel(appId, site) : '',
            title: String(parsed.title || ''),
            artist: String(parsed.artist || ''),
            updatedAt: Date.now(),
          });
        } catch {
          // ignore
        }
      }
    });

    child.on('exit', () => {
      if (mediaWatcherProc === child) {
        mediaWatcherProc = null;
      }
    });
  } catch {
    mediaWatcherProc = null;
  }
}

function stopMediaSessionWatcher(): void {
  if (mediaWatcherProc) {
    try {
      mediaWatcherProc.kill();
    } catch {
      // ignore
    }
    mediaWatcherProc = null;
  }
}

let shouldRefreshHardwareCalibration = true;
let simulatedC1Unplugged = false;
let isApplyingWindowLayout = false;
let ignoreBoundsEventsUntil = 0;
let boundsPersistTimer: NodeJS.Timeout | null = null;
let dragPollTimer: NodeJS.Timeout | null = null;

// ---------------------------------------------------------------------------
// User edge-drag resize classification (small / medium / large / custom W×H)
// ---------------------------------------------------------------------------
const PRESET_MATCH_TOLERANCE_PX = 3;
const USER_RESIZE_BROADCAST_THROTTLE_MS = 60;
const USER_RESIZE_SETTLE_MS = 260;
let programmaticResizeUntil = 0;
let userResizeIntentUntil = 0;
let lastUserResizeBroadcastAt = 0;
let userResizeThrottleTimer: NodeJS.Timeout | null = null;
let userResizeSettleTimer: NodeJS.Timeout | null = null;
let lastKnownWidgetSize: WidgetSize | null = null;

/** Mark a short window so programmatic setBounds (preset clicks / fullscreen / display snaps) never counts as a user edge-drag */
function markProgrammaticResize(ms = 350): void {
  programmaticResizeUntil = Math.max(programmaticResizeUntil, Date.now() + ms);
}

function isProgrammaticResizeSuppressed(): boolean {
  const now = Date.now();
  return isApplyingWindowLayout || now < ignoreBoundsEventsUntil || now < programmaticResizeUntil;
}

function classifyWidgetSize(width: number, height: number): WidgetSizePreset {
  for (const key of ['small', 'medium', 'large'] as const) {
    const p = WIDGET_SIZE_PRESETS[key];
    if (
      Math.abs(width - p.width) <= PRESET_MATCH_TOLERANCE_PX &&
      Math.abs(height - p.height) <= PRESET_MATCH_TOLERANCE_PX
    ) {
      return key;
    }
  }
  return 'custom';
}

function isHoloWindowedResizable(): boolean {
  return Boolean(
    holoWindow &&
      !holoWindow.isDestroyed() &&
      settings.effectiveWindowMode === 'windowed' &&
      !holoWindow.isFullScreen() &&
      !holoWindow.isMinimized() &&
      !holoWindow.isMaximized()
  );
}

function resolveDisplayInfoForBounds(b: WindowBounds): DisplayInfo | undefined {
  try {
    const matchedRaw = screen.getDisplayMatching(b);
    return displays.find((d) => d.id === matchedRaw.id);
  } catch {
    return undefined;
  }
}

function resolveDisplayKeyForBounds(b: WindowBounds): string {
  const info = resolveDisplayInfoForBounds(b);
  if (info) return String(info.id);
  return String(settings.activeDisplayId ?? settings.targetDisplayId ?? 'default');
}

/** Read live logical bounds, classify against presets (±3px) and write into settings (no broadcast). */
function captureUserResizedBounds(): boolean {
  if (!holoWindow || !isHoloWindowedResizable()) return false;
  const b = holoWindow.getBounds();
  if (b.width < 220 || b.height < 340) return false;
  const matched = classifyWidgetSize(b.width, b.height);
  settings.widgetSizePreset = matched;
  if (matched === 'custom') {
    // Store on the exact-physical-pixel grid so a cold restart restores precisely this W×H (no 125% DPI drift)
    const scale = resolveDisplayInfoForBounds(b)?.scaleFactor ?? 1;
    settings.customWidgetSize = snapSizeToPhysicalGrid({ width: b.width, height: b.height }, scale);
  }
  settings.windowBoundsByDisplay = {
    ...(settings.windowBoundsByDisplay || {}),
    [resolveDisplayKeyForBounds(b)]: { x: b.x, y: b.y, width: b.width, height: b.height },
  };
  lastKnownWidgetSize = { width: b.width, height: b.height };
  return true;
}

function applyUserResizeClassification(final: boolean): void {
  if (!captureUserResizedBounds()) return;
  lastUserResizeBroadcastAt = Date.now();
  sendToAllWindows('kemi:settings-changed', settings);
  eventServer?.broadcast({ type: 'settings', payload: settings });
  if (final) {
    savePersistedSettings();
  }
}

function handleHoloResizeEvent(): void {
  if (!holoWindow || holoWindow.isDestroyed()) return;
  const userIntent = Date.now() < userResizeIntentUntil;
  if (!userIntent && isProgrammaticResizeSuppressed()) {
    if (isHoloWindowedResizable()) {
      const pb = holoWindow.getBounds();
      lastKnownWidgetSize = { width: pb.width, height: pb.height };
    }
    return;
  }
  if (!isHoloWindowedResizable()) return;
  const b = holoWindow.getBounds();
  if (
    !userIntent &&
    lastKnownWidgetSize &&
    lastKnownWidgetSize.width === b.width &&
    lastKnownWidgetSize.height === b.height
  ) {
    return; // pure move (window drag) — size unchanged
  }

  const elapsed = Date.now() - lastUserResizeBroadcastAt;
  if (elapsed >= USER_RESIZE_BROADCAST_THROTTLE_MS) {
    applyUserResizeClassification(false);
  } else if (!userResizeThrottleTimer) {
    userResizeThrottleTimer = setTimeout(() => {
      userResizeThrottleTimer = null;
      applyUserResizeClassification(false);
    }, USER_RESIZE_BROADCAST_THROTTLE_MS - elapsed);
  }

  if (userResizeSettleTimer) clearTimeout(userResizeSettleTimer);
  userResizeSettleTimer = setTimeout(() => {
    userResizeSettleTimer = null;
    applyUserResizeClassification(true);
    trayMenuUpdater?.();
  }, USER_RESIZE_SETTLE_MS);
}

/** Flush any pending debounced bounds/resize persistence immediately (before-quit / window close). */
function flushPendingWindowPersist(): void {
  const hadResizePending = Boolean(userResizeSettleTimer || userResizeThrottleTimer);
  const hadMovePending = Boolean(boundsPersistTimer);
  if (userResizeSettleTimer) clearTimeout(userResizeSettleTimer);
  if (userResizeThrottleTimer) clearTimeout(userResizeThrottleTimer);
  if (boundsPersistTimer) clearTimeout(boundsPersistTimer);
  userResizeSettleTimer = null;
  userResizeThrottleTimer = null;
  boundsPersistTimer = null;
  if (!hadResizePending && !hadMovePending) return;
  if (holoWindow && isHoloWindowedResizable()) {
    if (hadResizePending) {
      captureUserResizedBounds();
    } else {
      const b = holoWindow.getBounds();
      if (b.width >= 220 && b.height >= 340) {
        settings.windowBoundsByDisplay = {
          ...(settings.windowBoundsByDisplay || {}),
          [resolveDisplayKeyForBounds(b)]: { x: b.x, y: b.y, width: b.width, height: b.height },
        };
      }
    }
  }
  savePersistedSettings();
}

// ---------------------------------------------------------------------------
// Windows login item (开机自启) — packaged builds only
// ---------------------------------------------------------------------------
function syncLoginItemSettings(enabled: boolean): { applied: boolean; exePath: string } {
  // electron-builder portable .exe unpacks into %TEMP%; PORTABLE_EXECUTABLE_FILE points at the real permanent .exe
  const exePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  if (!app.isPackaged) {
    // Never register raw dev node_modules/electron.exe in the Windows Run registry
    return { applied: false, exePath };
  }
  try {
    // Explicit registry value name so it never collides with other Electron apps' default "electron.app.Electron"
    app.setLoginItemSettings({ openAtLogin: enabled, path: exePath, args: [], name: 'KemiHolo' });
    if (!enabled) {
      // Clean up any legacy default-named entry pointing at this exe
      try {
        app.setLoginItemSettings({ openAtLogin: false, path: exePath, args: [] });
      } catch {
        // ignore
      }
    }
    return { applied: true, exePath };
  } catch (err) {
    console.warn('[KemiHolo] setLoginItemSettings failed:', err);
    return { applied: false, exePath };
  }
}

// ---------------------------------------------------------------------------
// Launch / focus Antigravity (顶部栏 🚀 按钮 + 托盘)
// ---------------------------------------------------------------------------
const FOCUS_AGY_PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class KemiAgyFocus {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
$procs = @(Get-Process -Name 'Antigravity' | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })
if ($procs.Count -eq 0) { Write-Output 'NOTFOUND'; exit 0 }
$p = $procs[0]
$h = $p.MainWindowHandle
if ([KemiAgyFocus]::IsIconic($h)) { [void][KemiAgyFocus]::ShowWindow($h, 9) } else { [void][KemiAgyFocus]::ShowWindow($h, 5) }
[KemiAgyFocus]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
[KemiAgyFocus]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
$ok = [KemiAgyFocus]::SetForegroundWindow($h)
Write-Output ("FOCUSED:" + $p.Id + ":" + $ok)
`;

function tryFocusExistingAntigravityWindow(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const encoded = Buffer.from(FOCUS_AGY_PS_SCRIPT, 'utf16le').toString('base64');
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { windowsHide: true, timeout: 8000 },
        (err, stdout) => {
          if (err) {
            resolve(false);
            return;
          }
          resolve(/FOCUSED:/.test(String(stdout || '')));
        }
      );
    } catch {
      resolve(false);
    }
  });
}

/** Shortcut (.lnk) locations scanned for Antigravity launchers (Desktop / Start Menu / pinned Taskbar) */
function getAgyShortcutScanRoots(): Array<{ dir: string; depth: number }> {
  const appData = (() => {
    try {
      return app.getPath('appData');
    } catch {
      return path.join(os.homedir(), 'AppData', 'Roaming');
    }
  })();
  const desktop = (() => {
    try {
      return app.getPath('desktop');
    } catch {
      return path.join(os.homedir(), 'Desktop');
    }
  })();
  const programData = process.env.ProgramData || 'C:\\ProgramData';
  const publicDir = process.env.PUBLIC || 'C:\\Users\\Public';
  return [
    { dir: desktop, depth: 0 },
    { dir: path.join(publicDir, 'Desktop'), depth: 0 },
    { dir: path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), depth: 2 },
    { dir: path.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), depth: 2 },
    {
      dir: path.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'),
      depth: 0,
    },
  ];
}

function listAgyShortcutFiles(): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth > 0) visit(full, depth - 1);
      } else if (e.isFile() && /antigravity/i.test(e.name) && /\.lnk$/i.test(e.name)) {
        out.push(full);
      }
    }
  };
  for (const root of getAgyShortcutScanRoots()) visit(root.dir, root.depth);
  return out;
}

const AGY_DISCOVERY_PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$procs = @(Get-Process -Name 'Antigravity' | ForEach-Object { $_.Path } | Where-Object { $_ } | Select-Object -Unique)
$keys = @(
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
$un = @(foreach ($k in $keys) {
  Get-ItemProperty $k | Where-Object { $_.DisplayName -match 'Antigravity' } | ForEach-Object {
    [pscustomobject]@{ name = [string]$_.DisplayName; loc = [string]$_.InstallLocation; icon = [string]$_.DisplayIcon }
  }
})
$drives = @([System.IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' -and $_.IsReady } | ForEach-Object { $_.Name })
@{ procs = $procs; uninstall = $un; drives = $drives } | ConvertTo-Json -Depth 4 -Compress
`;

interface RawAgyDiscovery {
  procs: string[];
  uninstall: Array<{ name?: string; loc?: string; icon?: string }>;
  drives: string[];
}

function asArray<T>(v: T | T[] | null | undefined): T[] {
  if (v === null || v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

function runAgyDiscoveryPowerShell(): Promise<RawAgyDiscovery> {
  const empty: RawAgyDiscovery = { procs: [], uninstall: [], drives: [] };
  if (process.platform !== 'win32') return Promise.resolve(empty);
  return new Promise((resolve) => {
    try {
      const encoded = Buffer.from(AGY_DISCOVERY_PS_SCRIPT, 'utf16le').toString('base64');
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
        (err, stdout) => {
          if (err) {
            resolve(empty);
            return;
          }
          try {
            const txt = String(stdout || '').trim();
            const jsonStart = txt.indexOf('{');
            const parsed = JSON.parse(jsonStart >= 0 ? txt.slice(jsonStart) : '{}') as {
              procs?: string | string[];
              uninstall?: RawAgyDiscovery['uninstall'][number] | RawAgyDiscovery['uninstall'];
              drives?: string | string[];
            };
            resolve({
              procs: asArray(parsed.procs).filter((x): x is string => typeof x === 'string'),
              uninstall: asArray(parsed.uninstall).filter((x) => x && typeof x === 'object'),
              drives: asArray(parsed.drives).filter((x): x is string => typeof x === 'string'),
            });
          } catch {
            resolve(empty);
          }
        }
      );
    } catch {
      resolve(empty);
    }
  });
}

const AGY_SOURCE_LABELS: Record<string, string> = {
  running: '运行中',
  registry: '已安装(注册表)',
  standard: '标准安装目录',
  'drive-scan': '磁盘扫描',
  shortcut: '快捷方式',
};

let agyDiscoveryCache: { at: number; candidates: DetectedAgyCandidate[] } | null = null;
let agyDiscoveryInFlight: Promise<DetectedAgyCandidate[]> | null = null;

/**
 * Auto-discover every official native Antigravity.exe on this PC (works on any Windows machine):
 * running process → Uninstall registry (HKCU/HKLM/WOW6432Node) → standard install dirs → fixed-drive scan → .lnk targets.
 * Case-insensitive dedupe; deprecated *Proxied* wrappers are always excluded so official native is the default.
 */
async function discoverOfficialAgyCandidatesImpl(): Promise<DetectedAgyCandidate[]> {
  const out: DetectedAgyCandidate[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined, source: string) => {
    if (!raw) return;
    let p = String(raw).trim().replace(/^"+|"+$/g, '');
    p = p.replace(/,\s*-?\d+\s*$/, '').trim().replace(/^"+|"+$/g, '');
    if (!p || !/\.exe$/i.test(p)) return;
    const resolved = path.resolve(p);
    const key = resolved.toLowerCase();
    if (seen.has(key) || /proxied/i.test(resolved)) return;
    if (!/^antigravity\.exe$/i.test(path.basename(resolved))) return;
    if (!fs.existsSync(resolved)) return;
    seen.add(key);
    out.push({
      path: resolved,
      label: `官方原生 · ${resolved}（${AGY_SOURCE_LABELS[source] || source}）`,
      source,
      isOfficial: true,
    });
  };

  const raw = await runAgyDiscoveryPowerShell();
  for (const p of raw.procs) add(p, 'running');
  for (const u of raw.uninstall) {
    if (u.loc) add(path.join(String(u.loc).replace(/^"+|"+$/g, ''), 'Antigravity.exe'), 'registry');
    if (u.icon) add(u.icon, 'registry');
  }

  const env = process.env;
  add(path.join(env.LOCALAPPDATA || '', 'Programs', 'Antigravity', 'Antigravity.exe'), 'standard');
  add(path.join(env.ProgramFiles || 'C:\\Program Files', 'Antigravity', 'Antigravity.exe'), 'standard');
  add(
    path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Antigravity', 'Antigravity.exe'),
    'standard'
  );

  const drives = raw.drives.length > 0 ? raw.drives : [`${(env.SystemDrive || 'C:').replace(/\\?$/, '')}\\`];
  for (const d of drives) {
    const root = /[\\/]$/.test(d) ? d : `${d}\\`;
    add(path.join(root, 'Apps', 'Antigravity', 'Antigravity.exe'), 'drive-scan');
    add(path.join(root, 'Antigravity', 'Antigravity.exe'), 'drive-scan');
    add(path.join(root, 'Program Files', 'Antigravity', 'Antigravity.exe'), 'drive-scan');
  }

  for (const lnk of listAgyShortcutFiles()) {
    try {
      add(shell.readShortcutLink(lnk).target, 'shortcut');
    } catch {
      // ignore unreadable shortcut
    }
  }
  return out;
}

function discoverOfficialAgyCandidates(force = false): Promise<DetectedAgyCandidate[]> {
  if (!force && agyDiscoveryCache && Date.now() - agyDiscoveryCache.at < 60_000) {
    return Promise.resolve(agyDiscoveryCache.candidates);
  }
  if (!agyDiscoveryInFlight) {
    agyDiscoveryInFlight = discoverOfficialAgyCandidatesImpl()
      .then((candidates) => {
        agyDiscoveryCache = { at: Date.now(), candidates };
        return candidates;
      })
      .catch(() => agyDiscoveryCache?.candidates ?? [])
      .finally(() => {
        agyDiscoveryInFlight = null;
      });
  }
  return agyDiscoveryInFlight;
}

function normalizeAgyExecutablePath(val: unknown): string {
  return typeof val === 'string' ? val.trim().replace(/^"+|"+$/g, '') : '';
}

/** User-configured executable if set and still present on disk, otherwise '' (= auto official) */
function resolveConfiguredAgyExecutable(): string {
  const p = normalizeAgyExecutablePath(settings.agyExecutablePath);
  return p && fs.existsSync(p) ? p : '';
}

async function getAgyExecutableDiscovery(force = false): Promise<AgyExecutableDiscovery> {
  const candidates = await discoverOfficialAgyCandidates(force);
  const configured = resolveConfiguredAgyExecutable();
  return {
    candidates,
    effectivePath: configured || candidates[0]?.path || null,
    configuredPath: normalizeAgyExecutablePath(settings.agyExecutablePath),
  };
}

function resolveFlClashExePath(): string | null {
  const env = process.env;
  const cands = [
    path.join(env.ProgramFiles || 'C:\\Program Files', 'FlClash', 'FlClash.exe'),
    path.join(env.LOCALAPPDATA || '', 'Programs', 'FlClash', 'FlClash.exe'),
    path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'FlClash', 'FlClash.exe'),
  ];
  return cands.find((p) => fs.existsSync(p)) ?? null;
}

function isProcessRunningByName(names: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      'tasklist.exe',
      ['/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve(false);
          return;
        }
        const lower = String(stdout || '').toLowerCase();
        resolve(names.some((n) => lower.includes(`"${n.toLowerCase()}.exe"`)));
      }
    );
  });
}

function waitForLocalPort(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      const sock = net.connect({ host: '127.0.0.1', port });
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        sock.destroy();
        if (ok) {
          resolve(true);
        } else if (Date.now() >= deadline) {
          resolve(false);
        } else {
          setTimeout(attempt, 400);
        }
      };
      sock.once('connect', () => finish(true));
      sock.once('error', () => finish(false));
      sock.setTimeout(600, () => finish(false));
    };
    attempt();
  });
}

/** Right after boot FlClash may not be up yet: start it first so native Antigravity routes through 127.0.0.1:7890.
 *  Machines without FlClash simply skip this and launch Antigravity directly. */
async function ensureFlClashRunning(): Promise<void> {
  if (process.platform !== 'win32') return;
  const flclashExe = resolveFlClashExePath();
  if (!flclashExe) return;
  if (await isProcessRunningByName(['FlClash', 'FlClashCore'])) return;
  try {
    const child = spawn(flclashExe, [], {
      cwd: path.dirname(flclashExe),
      detached: true,
      stdio: 'ignore',
      env: getCleanChildEnv(),
    });
    child.on('error', () => {});
    child.unref();
    await waitForLocalPort(7890, 6000);
  } catch (err) {
    console.warn('[KemiHolo] Failed to start FlClash:', err);
  }
}

function getCleanChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^ELECTRON_/i.test(k) || /^PORTABLE_EXECUTABLE_/i.test(k)) continue;
    env[k] = v;
  }
  return env;
}

function spawnDetachedExe(exePath: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(exePath, [], {
        cwd: path.dirname(exePath),
        detached: true,
        stdio: 'ignore',
        env: getCleanChildEnv(),
      });
      let settled = false;
      child.once('error', (err) => {
        console.warn('[KemiHolo] Failed to spawn', exePath, err);
        if (!settled) {
          settled = true;
          resolve(false);
        }
      });
      child.once('spawn', () => {
        if (!settled) {
          settled = true;
          child.unref();
          resolve(true);
        }
      });
    } catch {
      resolve(false);
    }
  });
}

function isDeprecatedProxiedShortcut(lnkPath: string): boolean {
  try {
    const link = shell.readShortcutLink(lnkPath);
    return /antigravity-proxied/i.test(`${link.target || ''} ${link.args || ''}`);
  } catch {
    // Unreadable shortcut: treat as unsafe by name heuristic
    return /代理|proxied/i.test(path.basename(lnkPath));
  }
}

let agyLaunchInFlight: Promise<LaunchAgyResult> | null = null;

async function launchOrFocusAntigravityImpl(): Promise<LaunchAgyResult> {
  if (process.platform === 'win32' && (await tryFocusExistingAntigravityWindow())) {
    return { ok: true, action: 'focused' };
  }

  // 1. User-configured executable (Control Panel → 启动目标程序) if still present; 2. first official native Antigravity.exe
  let target = resolveConfiguredAgyExecutable();
  if (!target) {
    const cands = await discoverOfficialAgyCandidates(false);
    target = cands[0]?.path ?? '';
    if (!target || !fs.existsSync(target)) {
      target = (await discoverOfficialAgyCandidates(true))[0]?.path ?? '';
    }
  }
  if (!target) {
    const fallbackLink = listAgyShortcutFiles().find((p) => !isDeprecatedProxiedShortcut(p));
    if (!fallbackLink) {
      return {
        ok: false,
        error: '未检测到官方 Antigravity.exe，请在控制台「⚡ AGY 联动」中手动指定程序',
      };
    }
    target = fallbackLink;
  }

  await ensureFlClashRunning();

  if (/\.exe$/i.test(target) && (await spawnDetachedExe(target))) {
    return { ok: true, action: 'launched', targetPath: target };
  }
  const errMsg = await shell.openPath(target);
  if (!errMsg) {
    return { ok: true, action: 'launched', targetPath: target };
  }
  return { ok: false, targetPath: target, error: `启动 Antigravity 失败：${errMsg}` };
}

function launchOrFocusAntigravity(): Promise<LaunchAgyResult> {
  if (!agyLaunchInFlight) {
    agyLaunchInFlight = launchOrFocusAntigravityImpl()
      .catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }))
      .finally(() => {
        agyLaunchInFlight = null;
      });
  }
  return agyLaunchInFlight;
}

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'kemi-settings.json');
}

function normalizeWindowMode(val: unknown): WindowMode {
  return val === 'auto' || val === 'windowed' || val === 'fullscreen' ? val : 'auto';
}

function normalizeWidgetSizePreset(val: unknown): WidgetSizePreset {
  return val === 'small' || val === 'medium' || val === 'large' || val === 'custom' ? val : 'medium';
}

function normalizeCustomWidgetSize(
  val: unknown,
  fallback: WidgetSize = DEFAULT_APP_SETTINGS.customWidgetSize
): WidgetSize {
  const v = val as Partial<WidgetSize> | null | undefined;
  if (
    !v ||
    typeof v !== 'object' ||
    typeof v.width !== 'number' ||
    typeof v.height !== 'number' ||
    !Number.isFinite(v.width) ||
    !Number.isFinite(v.height)
  ) {
    return { ...fallback };
  }
  return {
    width: Math.min(7680, Math.max(240, Math.round(v.width))),
    height: Math.min(7680, Math.max(380, Math.round(v.height))),
  };
}

function normalizeHiddenModelIds(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return Array.from(
    new Set(
      val
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.trim())
        .filter((x) => x.length > 0)
    )
  );
}

function normalizeSceneBrightness(val: unknown, fallback = 0.76): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(1.3, Math.max(0.4, Number(val.toFixed(2))));
}

function normalizeSpectrumSensitivity(val: unknown, fallback = 1.0): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(2.2, Math.max(0.2, Number(val.toFixed(2))));
}

function normalizeSpectrumMaxHeight(val: unknown, fallback = 0.68): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(1.0, Math.max(0.3, Number(val.toFixed(2))));
}

function normalizeHudClickAction(val: unknown, fallback: HudClickActionMode = 'walk_away'): HudClickActionMode {
  return val === 'walk_away' || val === 'random_motion' || val === 'none' ? val : fallback;
}

function normalizeHudWalkDelaySec(val: unknown, fallback = 0.75): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(5.0, Math.max(0.25, Number((Math.round(val * 20) / 20).toFixed(2))));
}

function normalizeBackgroundMode(val: unknown, fallback: BackgroundMode = 'default'): BackgroundMode {
  return val === 'default' || val === 'color' || val === 'image' || val === 'video' ? val : fallback;
}

function normalizeBackgroundDim(val: unknown, fallback = 0.18): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(0.85, Math.max(0, Number(val.toFixed(2))));
}

function normalizeCursorTrailMode(
  val: unknown,
  fallback: CursorTrailMode = 'fluorescence'
): CursorTrailMode {
  return val === 'fluorescence' || val === 'flame' || val === 'bubble' || val === 'off'
    ? val
    : fallback;
}

function normalizeWindowBoundsMap(val: unknown): Record<string, WindowBounds> {
  if (!val || typeof val !== 'object') return {};
  const out: Record<string, WindowBounds> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (
      v &&
      typeof v === 'object' &&
      typeof (v as WindowBounds).x === 'number' &&
      typeof (v as WindowBounds).y === 'number' &&
      typeof (v as WindowBounds).width === 'number' &&
      typeof (v as WindowBounds).height === 'number'
    ) {
      out[k] = {
        x: Math.round((v as WindowBounds).x),
        y: Math.round((v as WindowBounds).y),
        width: Math.max(240, Math.round((v as WindowBounds).width)),
        height: Math.max(380, Math.round((v as WindowBounds).height)),
      };
    }
  }
  return out;
}

function loadPersistedSettings(): void {
  try {
    const p = getSettingsPath();
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<AppSettings> & {
        settingsSchemaVersion?: number;
        hudWalkDelayV2Migrated?: boolean;
        customBackgroundPath?: string | null;
        customModelLocalPath?: string | null;
        customVrmaLocalPath?: string | null;
      };
      const {
        settingsSchemaVersion: rawSchemaVer,
        hudWalkDelayV2Migrated: rawWalkDelayV2Migrated,
        customBackgroundPath: rawBgPath,
        customModelLocalPath: rawModelPath,
        customVrmaLocalPath: rawVrmaPath,
        ...rawWithoutSchema
      } = raw;
      if (typeof rawBgPath === 'string' && rawBgPath.trim() && fs.existsSync(rawBgPath)) {
        persistedCustomBgFilePath = rawBgPath;
      }
      if (
        typeof rawModelPath === 'string' &&
        rawModelPath.trim() &&
        fs.existsSync(rawModelPath)
      ) {
        persistedCustomModelFilePath = rawModelPath;
      }
      if (typeof rawVrmaPath === 'string' && rawVrmaPath.trim() && fs.existsSync(rawVrmaPath)) {
        persistedCustomVrmaFilePath = rawVrmaPath;
      }
      const schemaVer = rawSchemaVer ?? 0;
      const rawCal = raw.calibration;
      const isLegacyCalibration =
        schemaVer < 3 ||
        !rawCal ||
        Math.abs(rawCal.focalPlane ?? 0) > 1.5 ||
        Math.abs((rawCal.pitch ?? 0) - 19.6169) < 0.0003 ||
        Math.abs((rawCal.pitch ?? 0) - 47.6) < 0.2;

      const hasFramingFields = schemaVer >= 4 && typeof raw.characterScale === 'number';
      const hasDioramaField = schemaVer >= 5 && typeof raw.dioramaEnabled === 'boolean';
      const hasWindowV6Fields = schemaVer >= 6 && typeof raw.windowMode === 'string';
      const migratingToV7 = schemaVer < 7;

      // Schema v7 migration: clean up false-positive C1 state from v6 resolution fallback
      // (e.g. 27" 2K QHD Mi Monitor rotated to 1440x2560 portrait previously flagged as C1).
      const hadNonC1ActiveLabel =
        typeof raw.activeDisplayLabel === 'string' &&
        raw.activeDisplayLabel.trim().length > 0 &&
        !isCompanion1Label(raw.activeDisplayLabel);
      const hadFalsePositiveC1 =
        migratingToV7 && (Boolean(raw.activeDisplayIsCompanion1) && hadNonC1ActiveLabel);

      let migratedPreferred3dMode: RenderMode =
        raw.preferred3dRenderMode === 'swizzle' ||
        raw.preferred3dRenderMode === 'sbs' ||
        raw.preferred3dRenderMode === 'preview2d'
          ? raw.preferred3dRenderMode
          : raw.renderMode === 'sbs'
            ? 'sbs'
            : 'swizzle';
      if (hadFalsePositiveC1 && migratedPreferred3dMode === 'preview2d') {
        migratedPreferred3dMode = 'swizzle';
      }

      const migratedWindowMode: WindowMode =
        migratingToV7 && (hadFalsePositiveC1 || hadNonC1ActiveLabel)
          ? 'auto'
          : normalizeWindowMode(raw.windowMode);

      const migratedAutoFollowC1 =
        migratingToV7
          ? true
          : typeof raw.autoFollowCompanion1 === 'boolean'
            ? raw.autoFollowCompanion1
            : true;

      const migratingToV9 = schemaVer < 9;
      const migratingToV10 = schemaVer < 10;
      const migratingToV11 = schemaVer < 11;
      const migratingToV12 = schemaVer < 12;
      let loadedBgMode = normalizeBackgroundMode(raw.backgroundMode, 'default');
      if (
        (loadedBgMode === 'image' || loadedBgMode === 'video') &&
        !persistedCustomBgFilePath
      ) {
        loadedBgMode = 'default';
      }
      const sharedCluster = readSharedKemiClusterConfig();
      const loadedHubUrl = normalizeHubUrl(raw.hubUrl) || sharedCluster.hubUrl || '';
      const rawHubPinTrimmed = typeof raw.hubPin === 'string' ? raw.hubPin.trim() : '';
      const loadedHubPin =
        rawHubPinTrimmed && rawHubPinTrimmed !== DEFAULT_APP_SETTINGS.hubPin
          ? normalizeHubPin(rawHubPinTrimmed)
          : sharedCluster.pin
            ? normalizeHubPin(sharedCluster.pin)
            : normalizeHubPin(rawHubPinTrimmed || DEFAULT_APP_SETTINGS.hubPin);

      const loadedPedestalVisible =
        typeof raw.pedestalVisible === 'boolean' ? raw.pedestalVisible : true;
      const rawAudioReactive =
        typeof raw.audioReactive === 'boolean'
          ? raw.audioReactive
          : DEFAULT_APP_SETTINGS.audioReactive;
      const loadedAudioReactiveBeforePedestalOff =
        typeof raw.audioReactiveBeforePedestalOff === 'boolean'
          ? raw.audioReactiveBeforePedestalOff
          : loadedPedestalVisible
            ? rawAudioReactive
            : typeof raw.audioReactive === 'boolean'
              ? raw.audioReactive
              : true;
      const loadedAudioReactive = loadedPedestalVisible ? rawAudioReactive : false;
      const migratingPedestalHaloLink =
        raw.audioReactive !== loadedAudioReactive ||
        typeof raw.audioReactiveBeforePedestalOff !== 'boolean';

      const v7WindowFields = {
        audioReactive: loadedAudioReactive,
        audioReactiveBeforePedestalOff: loadedAudioReactiveBeforePedestalOff,
        windowMode: migratedWindowMode,
        widgetSizePreset: normalizeWidgetSizePreset(raw.widgetSizePreset),
        customWidgetSize: normalizeCustomWidgetSize(raw.customWidgetSize),
        launchAtStartup: typeof raw.launchAtStartup === 'boolean' ? raw.launchAtStartup : false,
        agyExecutablePath: normalizeAgyExecutablePath(raw.agyExecutablePath),
        hubUrl: loadedHubUrl,
        hubPin: loadedHubPin,
        syncStageToWebHub:
          typeof raw.syncStageToWebHub === 'boolean' ? raw.syncStageToWebHub : true,
        windowBoundsByDisplay: normalizeWindowBoundsMap(raw.windowBoundsByDisplay),
        preferred3dRenderMode: migratedPreferred3dMode,
        force2dDisplayRenderMode: null,
        autoFollowCompanion1: migratedAutoFollowC1,
        activeDisplayIsCompanion1: false as boolean,
        hiddenModelIds: normalizeHiddenModelIds(raw.hiddenModelIds),
        sceneBrightness: migratingToV7
          ? 0.76
          : normalizeSceneBrightness(raw.sceneBrightness, 0.76),
        studioLighting:
          migratingToV9 && (!raw.studioLighting || raw.studioLighting.presetId === 'hsr-figurine')
            ? normalizeStudioLighting(DEFAULT_STUDIO_LIGHTING, DEFAULT_STUDIO_LIGHTING)
            : normalizeStudioLighting(raw.studioLighting, DEFAULT_STUDIO_LIGHTING),
        mainAgentDoneMode: normalizeCompletionMode(raw.mainAgentDoneMode, 'both'),
        subagentDoneMode: normalizeCompletionMode(raw.subagentDoneMode, 'sound_only'),
        spectrumEnabled: typeof raw.spectrumEnabled === 'boolean' ? raw.spectrumEnabled : true,
        spectrumSensitivity: migratingToV10
          ? 1.0
          : normalizeSpectrumSensitivity(raw.spectrumSensitivity, 1.0),
        spectrumMaxHeight: migratingToV11
          ? 0.68
          : normalizeSpectrumMaxHeight(raw.spectrumMaxHeight, 0.68),
        musicBarEnabled: typeof raw.musicBarEnabled === 'boolean' ? raw.musicBarEnabled : true,
        characterVisible: typeof raw.characterVisible === 'boolean' ? raw.characterVisible : true,
        pedestalVisible: loadedPedestalVisible,
        hudClickAction: normalizeHudClickAction(raw.hudClickAction, 'walk_away'),
        hudWalkDelaySec:
          !rawWalkDelayV2Migrated &&
          (raw.hudWalkDelaySec === undefined ||
            raw.hudWalkDelaySec === 3 ||
            raw.hudWalkDelaySec === 3.0)
            ? 0.75
            : normalizeHudWalkDelaySec(raw.hudWalkDelaySec, 0.75),
        backgroundMode: loadedBgMode,
        backgroundColor: normalizeHexColor(raw.backgroundColor, '#070b19'),
        backgroundGradientEnd: normalizeHexColor(raw.backgroundGradientEnd, '#161b33'),
        customBackgroundUrl: null as string | null,
        customBackgroundName:
          persistedCustomBgFilePath ? path.basename(persistedCustomBgFilePath) : null,
        backgroundDim: normalizeBackgroundDim(raw.backgroundDim, 0.18),
        cursorTrailMode: normalizeCursorTrailMode(raw.cursorTrailMode, 'fluorescence'),
        cursorTrailColor: normalizeHexColor(raw.cursorTrailColor, '#4fd1c5'),
        stateControlMode: (raw.stateControlMode === 'manual' ? 'manual' : 'auto') as StateControlMode,
        alwaysOnTop: typeof raw.alwaysOnTop === 'boolean' ? raw.alwaysOnTop : true,
      };
      const migratingToV8 = schemaVer < 12;
      const wasOldDefaultFraming =
        migratingToV12 &&
        (!hasFramingFields ||
          (raw.characterScale! >= 1.26 &&
            raw.characterScale! <= 1.38 &&
            Math.abs((raw.characterOffsetY ?? 0.12) - 0.12) <= 0.2));
      const resolvedCharScale = wasOldDefaultFraming
        ? DEFAULT_APP_SETTINGS.characterScale
        : hasFramingFields
          ? raw.characterScale!
          : DEFAULT_APP_SETTINGS.characterScale;
      const resolvedCharOffsetY = wasOldDefaultFraming
        ? DEFAULT_APP_SETTINGS.characterOffsetY
        : hasFramingFields
          ? (raw.characterOffsetY ?? DEFAULT_APP_SETTINGS.characterOffsetY)
          : DEFAULT_APP_SETTINGS.characterOffsetY;
      const missingV7Extras =
        typeof raw.sceneBrightness !== 'number' || !Array.isArray(raw.hiddenModelIds);

      const vmdCfg = resolveDynamicVmdConfig();

      const persistedModelFormat: AvatarFormat | null = persistedCustomModelFilePath
        ? detectAvatarFormatByExt(persistedCustomModelFilePath)
        : null;
      const persistedModelName: string | null = persistedCustomModelFilePath
        ? (typeof raw.customModelName === 'string' && raw.customModelName.trim()) ||
          path.basename(persistedCustomModelFilePath, path.extname(persistedCustomModelFilePath))
        : null;
      const persistedVrmaName: string | null = persistedCustomVrmaFilePath
        ? (typeof raw.customVrmaName === 'string' && raw.customVrmaName.trim()) ||
          path.basename(persistedCustomVrmaFilePath)
        : null;

      if (isLegacyCalibration) {
        shouldRefreshHardwareCalibration = true;
        settings = {
          ...DEFAULT_APP_SETTINGS,
          ...rawWithoutSchema,
          ...v7WindowFields,
          dioramaEnabled: hasDioramaField ? raw.dioramaEnabled! : true,
          showStageBox: hasDioramaField ? (raw.showStageBox ?? raw.dioramaEnabled!) : true,
          characterScale: resolvedCharScale,
          characterOffsetX: hasFramingFields ? (raw.characterOffsetX ?? 0) : DEFAULT_APP_SETTINGS.characterOffsetX,
          characterOffsetY: resolvedCharOffsetY,
          customModelUrl: null,
          customModelName: persistedModelName,
          customModelFormat: persistedModelFormat,
          customVrmaUrl: null,
          customVrmaName: persistedVrmaName,
          ...vmdCfg,
          calibrationSource: 'default',
          calibrationDeviceId: null,
          calibration: {
            ...DEFAULT_CALIBRATION,
            orientation: rawCal?.orientation || 'auto',
          },
        };
        savePersistedSettings();
      } else {
        shouldRefreshHardwareCalibration = raw.calibrationSource !== 'manual';
        settings = {
          ...DEFAULT_APP_SETTINGS,
          ...rawWithoutSchema,
          ...v7WindowFields,
          dioramaEnabled: hasDioramaField ? raw.dioramaEnabled! : true,
          showStageBox: hasDioramaField ? (raw.showStageBox ?? raw.dioramaEnabled!) : true,
          characterScale: resolvedCharScale,
          characterOffsetX: hasFramingFields ? (raw.characterOffsetX ?? 0) : DEFAULT_APP_SETTINGS.characterOffsetX,
          characterOffsetY: resolvedCharOffsetY,
          customModelUrl: null,
          customModelName: persistedModelName,
          customModelFormat: persistedModelFormat,
          customVrmaUrl: null,
          customVrmaName: persistedVrmaName,
          ...vmdCfg,
          calibration: {
            ...DEFAULT_CALIBRATION,
            ...rawCal,
          },
        };
        if (
          !hasFramingFields ||
          !hasDioramaField ||
          !hasWindowV6Fields ||
          migratingToV7 ||
          migratingToV8 ||
          !rawWalkDelayV2Migrated ||
          missingV7Extras ||
          migratingPedestalHaloLink
        ) {
          savePersistedSettings();
        }
      }
    } else {
      const sharedCluster = readSharedKemiClusterConfig();
      if (sharedCluster.hubUrl || sharedCluster.pin) {
        settings.hubUrl = normalizeHubUrl(sharedCluster.hubUrl);
        settings.hubPin = normalizeHubPin(sharedCluster.pin, DEFAULT_APP_SETTINGS.hubPin);
      }
    }
    recordPreviousHubPin(settings.hubPin);
    const initialShared = readSharedKemiClusterConfig();
    if (initialShared.pin) {
      recordPreviousHubPin(initialShared.pin);
    }
  } catch {
    // Keep defaults on parse error
  }
}

function savePersistedSettings(): void {
  try {
    const vmdCfg = resolveDynamicVmdConfig();
    const toSave = {
      ...settings,
      ...vmdCfg,
      settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
      hudWalkDelayV2Migrated: true,
      customBackgroundPath: persistedCustomBgFilePath,
      customBackgroundUrl: null,
      customModelLocalPath: persistedCustomModelFilePath,
      customModelUrl: null,
      customModelName: persistedCustomModelFilePath ? settings.customModelName : null,
      customModelFormat: persistedCustomModelFilePath ? settings.customModelFormat : null,
      customVrmaLocalPath: persistedCustomVrmaFilePath,
      customVrmaUrl: null,
      customVrmaName: persistedCustomVrmaFilePath ? settings.customVrmaName : null,
      force2dDisplayRenderMode: null,
    };
    fs.writeFileSync(getSettingsPath(), JSON.stringify(toSave, null, 2), 'utf8');
  } catch {
    // Ignore disk write failure
  }
}

function resolveActiveDisplay(): DisplayInfo | null {
  if (displays.length === 0) {
    displays = getDisplayInfos({ simulateC1Unplugged: simulatedC1Unplugged });
  }
  const c1 = findCompanion1Display(displays);

  // 1. If autoFollowCompanion1 is enabled and Companion 1 is connected, prefer Companion 1
  if (settings.autoFollowCompanion1 !== false && c1) {
    return c1;
  }

  // 2. If user explicitly selected a target display and it is currently connected, use it
  if (settings.targetDisplayId !== null) {
    const explicit = displays.find((d) => d.id === settings.targetDisplayId);
    if (explicit) return explicit;
  }

  // 3. Fallback when Companion 1 is unplugged or absent:
  //    Prefer a 2D display where the user previously positioned the floating widget,
  //    otherwise prefer a secondary 2D monitor (e.g. 27" vertical monitor) or primary display.
  if (c1) return c1;

  const savedBoundsMap = settings.windowBoundsByDisplay || {};
  const withSavedBounds = displays.find((d) => !d.isCompanion1 && savedBoundsMap[String(d.id)]);
  if (withSavedBounds) return withSavedBounds;

  return (
    displays.find((d) => !d.isCompanion1 && d.isPrimary) ||
    displays.find((d) => !d.isCompanion1) ||
    displays[0] ||
    null
  );
}

function syncEffectiveDisplayAndModes(prevActiveDisplayId?: number | null): DisplayInfo | null {
  const activeDisplay = resolveActiveDisplay();
  const nextActiveId = activeDisplay?.id ?? null;

  if (prevActiveDisplayId !== undefined && prevActiveDisplayId !== nextActiveId) {
    // Never carry over a temporary debug swizzle override onto a different monitor
    settings.force2dDisplayRenderMode = null;
  }

  const isC1 = Boolean(activeDisplay?.isCompanion1);
  const winMode = normalizeWindowMode(settings.windowMode);
  settings.windowMode = winMode;

  const effectiveWindowMode: 'windowed' | 'fullscreen' =
    winMode === 'windowed'
      ? 'windowed'
      : winMode === 'fullscreen'
        ? 'fullscreen'
        : isC1
          ? 'fullscreen'
          : 'windowed';

  // CRITICAL: Never render striped swizzle onto a non-3D 2D monitor or inside a sub-screen floating widget
  // unless the user explicitly clicked a manual debug override on that 2D display.
  const effectiveRenderMode: RenderMode =
    isC1 && effectiveWindowMode === 'fullscreen'
      ? settings.preferred3dRenderMode || 'swizzle'
      : settings.force2dDisplayRenderMode ?? 'preview2d';

  settings.activeDisplayId = nextActiveId;
  settings.activeDisplayLabel = activeDisplay
    ? formatDisplayShortName(activeDisplay, displays)
    : null;
  settings.activeDisplayIsCompanion1 = isC1;
  settings.effectiveWindowMode = effectiveWindowMode;
  settings.effectiveRenderMode = effectiveRenderMode;
  settings.renderMode = effectiveRenderMode;
  if (activeDisplay) {
    settings.targetDisplayId = activeDisplay.id;
  }

  return activeDisplay;
}

function computePresetDimensionsForDisplay(
  target: DisplayInfo,
  presetKey: WidgetSizePreset
): { width: number; height: number } {
  const workArea = target.workArea ?? target.bounds;
  const preset: WidgetSize =
    presetKey === 'custom'
      ? snapSizeToPhysicalGrid(normalizeCustomWidgetSize(settings.customWidgetSize), target.scaleFactor)
      : (WIDGET_SIZE_PRESETS[presetKey as FixedWidgetSizePreset] ?? WIDGET_SIZE_PRESETS.medium);
  const maxW = Math.max(240, workArea.width - 24);
  const maxH = Math.max(380, workArea.height - 24);

  let width = preset.width;
  let height = preset.height;
  if (height > maxH) {
    const ratio = maxH / height;
    height = maxH;
    width = Math.max(240, Math.round(width * ratio));
  }
  if (width > maxW) {
    const ratio = maxW / width;
    width = maxW;
    height = Math.max(380, Math.round(height * ratio));
  }
  return { width, height };
}

/** Smallest DIP step n such that n × scaleFactor is an exact integer physical pixel count (125% → 4, 150% → 2). */
function physicalGridStep(scale: number): number {
  for (let n = 1; n <= 8; n++) {
    if (Math.abs(n * scale - Math.round(n * scale)) < 1e-3) return n;
  }
  return 1;
}

/** Snap a W×H onto the display's exact-physical-pixel DIP grid so it can be restored 1:1 (no DPI rounding drift). */
function snapSizeToPhysicalGrid(size: WidgetSize, scale: number): WidgetSize {
  const step = physicalGridStep(scale || 1);
  if (step <= 1) return { width: Math.round(size.width), height: Math.round(size.height) };
  return {
    width: Math.max(240, Math.round(size.width / step) * step),
    height: Math.max(380, Math.round(size.height / step) * step),
  };
}

function clampBoundsToWorkArea(bounds: WindowBounds, target: DisplayInfo): WindowBounds {
  const workArea = target.workArea ?? target.bounds;
  const width = Math.max(240, Math.min(bounds.width, workArea.width));
  const height = Math.max(380, Math.min(bounds.height, workArea.height));
  const x = Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width));
  const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function resolveWindowedBoundsForDisplay(
  target: DisplayInfo,
  forcePreset?: WidgetSizePreset
): WindowBounds {
  const workArea = target.workArea ?? target.bounds;
  const saved = settings.windowBoundsByDisplay?.[String(target.id)];
  const isSavedValidWidget =
    saved &&
    !(saved.width >= target.bounds.width && saved.height >= target.bounds.height) &&
    saved.width >= 240 &&
    saved.height >= 380;

  const presetKey = forcePreset ?? normalizeWidgetSizePreset(settings.widgetSizePreset);

  if (!forcePreset && isSavedValidWidget && saved) {
    if (presetKey === 'custom') {
      // Cold start / display restore: keep saved x,y but ALWAYS restore the exact user-dragged custom W×H
      const custom = computePresetDimensionsForDisplay(target, 'custom');
      return clampBoundsToWorkArea({ x: saved.x, y: saved.y, ...custom }, target);
    }
    return clampBoundsToWorkArea(saved, target);
  }

  const { width, height } = computePresetDimensionsForDisplay(target, presetKey);

  // If resizing via preset while already having saved/current position on this display, keep center anchor!
  if (forcePreset && isSavedValidWidget && saved) {
    const cx = saved.x + saved.width * 0.5;
    const cy = saved.y + saved.height * 0.5;
    return clampBoundsToWorkArea(
      {
        x: Math.round(cx - width * 0.5),
        y: Math.round(cy - height * 0.5),
        width,
        height,
      },
      target
    );
  }

  const marginRight = Math.min(36, Math.max(16, Math.floor((workArea.width - width) * 0.05)));
  const x = Math.max(workArea.x + 12, workArea.x + workArea.width - width - marginRight);
  const y = workArea.y + Math.max(20, Math.round((workArea.height - height) * 0.5));
  return clampBoundsToWorkArea({ x, y, width, height }, target);
}

/**
 * At fractional DPI (e.g. 125%) a DIP origin like x=1770 maps to a non-integer physical pixel (2212.5),
 * and Electron's enclosing-rect DIP<->px rounding then grows the frameless widget by several px per restore.
 * Snap x/y (relative to the target display origin) onto a grid whose physical offset is an exact integer.
 */
function snapBoundsToPhysicalPixelGrid(bounds: WindowBounds, target: DisplayInfo): WindowBounds {
  const step = physicalGridStep(target.scaleFactor || 1);
  if (step <= 1) return bounds;
  const ox = target.bounds.x;
  const oy = target.bounds.y;
  const workArea = target.workArea ?? target.bounds;
  let x = ox + Math.round((bounds.x - ox) / step) * step;
  let y = oy + Math.round((bounds.y - oy) / step) * step;
  if (x + bounds.width > workArea.x + workArea.width) x -= step;
  if (y + bounds.height > workArea.y + workArea.height) y -= step;
  if (x < workArea.x) x += step;
  if (y < workArea.y) y += step;
  return { x, y, width: bounds.width, height: bounds.height };
}

function stopHoloWindowDrag(): void {
  if (dragPollTimer) {
    clearInterval(dragPollTimer);
    dragPollTimer = null;
    schedulePersistHoloWindowBounds();
  }
}

function startHoloWindowDrag(): void {
  stopHoloWindowDrag();
  if (!holoWindow || holoWindow.isDestroyed()) return;
  if (settings.effectiveWindowMode !== 'windowed' || holoWindow.isFullScreen()) return;

  const startCursor = screen.getCursorScreenPoint();
  const startBounds = holoWindow.getBounds();
  let lastX = startBounds.x;
  let lastY = startBounds.y;

  dragPollTimer = setInterval(() => {
    if (!holoWindow || holoWindow.isDestroyed()) {
      stopHoloWindowDrag();
      return;
    }
    const cur = screen.getCursorScreenPoint();
    const nextX = startBounds.x + (cur.x - startCursor.x);
    const nextY = startBounds.y + (cur.y - startCursor.y);
    if (nextX !== lastX || nextY !== lastY) {
      lastX = nextX;
      lastY = nextY;
      holoWindow.setBounds(
        {
          x: nextX,
          y: nextY,
          width: startBounds.width,
          height: startBounds.height,
        },
        false
      );
    }
  }, 8);
}

function applyHoloWindowLayout(
  target: DisplayInfo | null,
  opts?: { overrideBounds?: WindowBounds; initialShow?: boolean }
): void {
  if (!holoWindow || holoWindow.isDestroyed() || !target) return;
  stopHoloWindowDrag();

  isApplyingWindowLayout = true;
  ignoreBoundsEventsUntil = Date.now() + 420;
  markProgrammaticResize(450);

  try {
    if (holoWindow.isMinimized()) {
      holoWindow.restore();
    }

    const wantFullscreen = settings.effectiveWindowMode === 'fullscreen';

    if (wantFullscreen) {
      if (holoWindow.isFullScreen()) {
        const curBounds = holoWindow.getBounds();
        const sameDisplay =
          Math.abs(curBounds.x - target.bounds.x) <= 24 &&
          Math.abs(curBounds.y - target.bounds.y) <= 24;
        if (!sameDisplay) {
          holoWindow.setFullScreen(false);
        }
      }
      if (holoWindow.isMaximized()) {
        holoWindow.unmaximize();
      }
      holoWindow.setMinimumSize(100, 100);
      holoWindow.setResizable(true);
      if (!holoWindow.isFullScreen()) {
        holoWindow.setPosition(target.bounds.x + 16, target.bounds.y + 16, false);
        holoWindow.setBounds({ ...target.bounds }, false);
        holoWindow.setBounds({ ...target.bounds }, false);
        holoWindow.setFullScreen(true);
      }
      holoWindow.setResizable(false);
      holoWindow.setSkipTaskbar(Boolean(target.isCompanion1));
      holoWindow.setTitle(
        target.isCompanion1
          ? 'KemiHolo — Companion 1 (3D)'
          : `KemiHolo — ${settings.activeDisplayLabel || 'Fullscreen'}`
      );
      if (settings.alwaysOnTop) {
        holoWindow.setAlwaysOnTop(true, 'screen-saver');
      } else {
        holoWindow.setAlwaysOnTop(false);
      }
    } else {
      const desired = snapBoundsToPhysicalPixelGrid(
        opts?.overrideBounds ?? resolveWindowedBoundsForDisplay(target),
        target
      );
      const applyWindowedMetrics = () => {
        if (!holoWindow || holoWindow.isDestroyed()) return;
        if (settings.effectiveWindowMode !== 'windowed') return;
        isApplyingWindowLayout = true;
        ignoreBoundsEventsUntil = Date.now() + 360;
        markProgrammaticResize(350);
        if (holoWindow.isMaximized()) {
          holoWindow.unmaximize();
        }
        holoWindow.setResizable(true);
        holoWindow.setMinimumSize(240, 380);
        holoWindow.setSkipTaskbar(false);
        holoWindow.setTitle('KemiHolo 2D — 桌面悬浮小窗');
        // Move onto target monitor's DPI context first, then apply exact logical widget bounds twice
        holoWindow.setPosition(desired.x, desired.y, false);
        holoWindow.setBounds(desired, false);
        holoWindow.setBounds(desired, false);
        {
          const applied = holoWindow.getBounds();
          lastKnownWidgetSize = { width: applied.width, height: applied.height };
        }
        if (settings.alwaysOnTop) {
          holoWindow.setAlwaysOnTop(true, 'floating');
        } else {
          holoWindow.setAlwaysOnTop(false);
        }
        setTimeout(() => {
          isApplyingWindowLayout = false;
        }, 120);
      };

      if (holoWindow.isFullScreen()) {
        // Win32 restores pre-fullscreen bounds asynchronously on leave-full-screen;
        // re-apply target 2D widget bounds right after leave-full-screen completes!
        holoWindow.once('leave-full-screen', () => {
          applyWindowedMetrics();
        });
        holoWindow.setFullScreen(false);
        applyWindowedMetrics();
        setTimeout(applyWindowedMetrics, 45);
      } else {
        applyWindowedMetrics();
      }
    }

    if (settings.holoVisible) {
      if (!holoWindow.isVisible()) {
        if (opts?.initialShow) {
          holoWindow.show();
        } else {
          holoWindow.showInactive();
        }
      }
    } else if (holoWindow.isVisible()) {
      holoWindow.hide();
    }
  } finally {
    setTimeout(() => {
      isApplyingWindowLayout = false;
    }, 150);
  }
}

function schedulePersistHoloWindowBounds(): void {
  if (isApplyingWindowLayout || Date.now() < ignoreBoundsEventsUntil) return;
  if (!holoWindow || holoWindow.isDestroyed()) return;
  if (settings.effectiveWindowMode !== 'windowed') return;
  if (holoWindow.isFullScreen() || holoWindow.isMinimized() || holoWindow.isMaximized()) return;

  if (boundsPersistTimer) {
    clearTimeout(boundsPersistTimer);
  }
  boundsPersistTimer = setTimeout(() => {
    boundsPersistTimer = null;
    if (!holoWindow || holoWindow.isDestroyed()) return;
    if (isApplyingWindowLayout || Date.now() < ignoreBoundsEventsUntil) return;
    if (settings.effectiveWindowMode !== 'windowed' || holoWindow.isFullScreen()) return;

    const b = holoWindow.getBounds();
    if (b.width < 220 || b.height < 340) return;

    const matchedRaw = screen.getDisplayMatching(b);
    const matchedInfo =
      displays.find((d) => d.id === matchedRaw.id) ??
      displays.find((d) => d.id === settings.activeDisplayId) ??
      displays[0];
    if (!matchedInfo) return;

    if (b.width >= matchedInfo.bounds.width && b.height >= matchedInfo.bounds.height) {
      return;
    }

    settings.windowBoundsByDisplay = {
      ...(settings.windowBoundsByDisplay || {}),
      [String(matchedInfo.id)]: {
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
      },
    };

    if (matchedInfo.id !== settings.activeDisplayId) {
      const prevId = settings.activeDisplayId;
      settings.targetDisplayId = matchedInfo.id;
      const c1Connected = Boolean(findCompanion1Display(displays));
      if (matchedInfo.isCompanion1) {
        settings.autoFollowCompanion1 = true;
      } else if (c1Connected) {
        settings.autoFollowCompanion1 = false;
      }
      syncEffectiveDisplayAndModes(prevId);
    }

    savePersistedSettings();
    sendToAllWindows('kemi:settings-changed', settings);
    eventServer?.broadcast({ type: 'settings', payload: settings });
  }, 220);
}

function getHoloWindowState(): HoloWindowRuntimeState {
  const winValid = Boolean(holoWindow && !holoWindow.isDestroyed());
  return {
    bounds: winValid && holoWindow ? holoWindow.getBounds() : null,
    isFullScreen: winValid && holoWindow ? holoWindow.isFullScreen() : false,
    isResizable: winValid && holoWindow ? holoWindow.isResizable() : false,
    isAlwaysOnTop: winValid && holoWindow ? holoWindow.isAlwaysOnTop() : settings.alwaysOnTop,
    isVisible: winValid && holoWindow ? holoWindow.isVisible() : settings.holoVisible,
    effectiveWindowMode: settings.effectiveWindowMode ?? 'windowed',
    effectiveRenderMode: settings.effectiveRenderMode ?? settings.renderMode,
    activeDisplayId: settings.activeDisplayId ?? settings.targetDisplayId ?? null,
    activeDisplayLabel: settings.activeDisplayLabel ?? null,
    activeDisplayIsCompanion1: Boolean(settings.activeDisplayIsCompanion1),
    simulatedC1Unplugged,
  };
}

function getAgyPluginTargetDir(): string {
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'kemi-holo-bridge');
}

function checkAgyPluginInstalled(): boolean {
  const manifest = path.join(getAgyPluginTargetDir(), 'plugin.json');
  return fs.existsSync(manifest);
}

function getAgyPluginSourceBase(): string {
  const packagedPath = path.join(process.resourcesPath, 'agy-plugin');
  if (app.isPackaged && fs.existsSync(packagedPath)) {
    return packagedPath;
  }
  return path.join(__dirname, '../../agy-plugin');
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function getEffectiveNowPlayingInfo(): NowPlayingInfo {
  return nowPlayingOverride ?? nowPlaying;
}

function getSnapshot(): InitSnapshot {
  const vmdCfg = resolveDynamicVmdConfig();
  settings = {
    ...settings,
    ...vmdCfg,
  };
  return {
    petState,
    settings,
    displays,
    agyStatus,
    nowPlaying: getEffectiveNowPlayingInfo(),
  };
}

function sendToAllWindows(channel: string, payload: unknown): void {
  if (holoWindow && !holoWindow.isDestroyed()) {
    holoWindow.webContents.send(channel, payload);
  }
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.webContents.send(channel, payload);
  }
}

function applySettingsPatch(patch: SettingsPatch): AppSettings {
  const prevActiveDisplayId = settings.activeDisplayId;
  const prevEffectiveWindowMode = settings.effectiveWindowMode;
  const prevTargetDisplayId = settings.targetDisplayId;

  const syncedStageBox =
    typeof patch.showStageBox === 'boolean'
      ? patch.showStageBox
      : typeof patch.dioramaEnabled === 'boolean'
        ? patch.dioramaEnabled
        : undefined;
  const vmdCfg = resolveDynamicVmdConfig();
  const cleanPatch: SettingsPatch = { ...patch };
  // Strip undefined fields so partial WS/IPC patches never clobber live settings
  for (const key of Object.keys(cleanPatch) as (keyof SettingsPatch)[]) {
    if (cleanPatch[key] === undefined) {
      delete cleanPatch[key];
    }
  }
  if ('customModelUrl' in cleanPatch && cleanPatch.customModelUrl === null) {
    persistedCustomModelFilePath = null;
  }
  if ('customVrmaUrl' in cleanPatch && cleanPatch.customVrmaUrl === null) {
    persistedCustomVrmaFilePath = null;
  }
  const clusterConfigPatched = 'hubUrl' in cleanPatch || 'hubPin' in cleanPatch;
  if ('hubUrl' in cleanPatch) {
    cleanPatch.hubUrl = normalizeHubUrl(cleanPatch.hubUrl);
  }
  if ('hubPin' in cleanPatch) {
    recordPreviousHubPin(settings.hubPin);
    cleanPatch.hubPin = normalizeHubPin(
      cleanPatch.hubPin,
      settings.hubPin || DEFAULT_APP_SETTINGS.hubPin
    );
    recordPreviousHubPin(cleanPatch.hubPin);
  }
  if ('mainAgentDoneMode' in cleanPatch) {
    cleanPatch.mainAgentDoneMode = normalizeCompletionMode(
      cleanPatch.mainAgentDoneMode,
      settings.mainAgentDoneMode ?? 'both'
    );
  }
  if ('subagentDoneMode' in cleanPatch) {
    cleanPatch.subagentDoneMode = normalizeCompletionMode(
      cleanPatch.subagentDoneMode,
      settings.subagentDoneMode ?? 'sound_only'
    );
  }

  // Handle explicit targetDisplayId updates (null = auto-prefer C1; non-C1 id = pin to that 2D display only if C1 is currently connected)
  if ('targetDisplayId' in cleanPatch) {
    if (cleanPatch.targetDisplayId === null) {
      settings.autoFollowCompanion1 = true;
    } else if (typeof cleanPatch.targetDisplayId === 'number') {
      const targetDisp = displays.find((d) => d.id === cleanPatch.targetDisplayId);
      if (targetDisp) {
        const c1Connected = Boolean(findCompanion1Display(displays));
        if (targetDisp.isCompanion1) {
          settings.autoFollowCompanion1 = true;
        } else if (c1Connected) {
          settings.autoFollowCompanion1 = false;
        }
      }
    }
  }

  if ('hiddenModelIds' in cleanPatch) {
    cleanPatch.hiddenModelIds = normalizeHiddenModelIds(cleanPatch.hiddenModelIds);
    removeUserImportedModelsByIds(cleanPatch.hiddenModelIds);
  }
  if ('sceneBrightness' in cleanPatch) {
    cleanPatch.sceneBrightness = normalizeSceneBrightness(
      cleanPatch.sceneBrightness,
      settings.sceneBrightness ?? 0.76
    );
  }
  if ('spectrumSensitivity' in cleanPatch) {
    cleanPatch.spectrumSensitivity = normalizeSpectrumSensitivity(
      cleanPatch.spectrumSensitivity,
      settings.spectrumSensitivity ?? 1.0
    );
  }
  if ('spectrumMaxHeight' in cleanPatch) {
    cleanPatch.spectrumMaxHeight = normalizeSpectrumMaxHeight(
      cleanPatch.spectrumMaxHeight,
      settings.spectrumMaxHeight ?? 0.68
    );
  }
  if ('hudClickAction' in cleanPatch) {
    cleanPatch.hudClickAction = normalizeHudClickAction(
      cleanPatch.hudClickAction,
      settings.hudClickAction ?? 'walk_away'
    );
  }
  if ('hudWalkDelaySec' in cleanPatch) {
    cleanPatch.hudWalkDelaySec = normalizeHudWalkDelaySec(
      cleanPatch.hudWalkDelaySec,
      settings.hudWalkDelaySec ?? 0.75
    );
  }
  if ('backgroundMode' in cleanPatch) {
    cleanPatch.backgroundMode = normalizeBackgroundMode(
      cleanPatch.backgroundMode,
      settings.backgroundMode ?? 'default'
    );
  }
  if ('backgroundColor' in cleanPatch) {
    cleanPatch.backgroundColor = normalizeHexColor(
      cleanPatch.backgroundColor,
      settings.backgroundColor ?? '#070b19'
    );
  }
  if ('backgroundGradientEnd' in cleanPatch) {
    cleanPatch.backgroundGradientEnd = normalizeHexColor(
      cleanPatch.backgroundGradientEnd,
      settings.backgroundGradientEnd ?? '#161b33'
    );
  }
  if ('backgroundDim' in cleanPatch) {
    cleanPatch.backgroundDim = normalizeBackgroundDim(
      cleanPatch.backgroundDim,
      settings.backgroundDim ?? 0.18
    );
  }
  if ('cursorTrailMode' in cleanPatch) {
    cleanPatch.cursorTrailMode = normalizeCursorTrailMode(
      cleanPatch.cursorTrailMode,
      settings.cursorTrailMode ?? 'fluorescence'
    );
  }
  if ('cursorTrailColor' in cleanPatch) {
    cleanPatch.cursorTrailColor = normalizeHexColor(
      cleanPatch.cursorTrailColor,
      settings.cursorTrailColor ?? '#4fd1c5'
    );
  }
  const switchedBackToAutoState =
    'stateControlMode' in cleanPatch && cleanPatch.stateControlMode === 'auto';
  const switchedToManualState =
    'stateControlMode' in cleanPatch && cleanPatch.stateControlMode === 'manual';
  if ('stateControlMode' in cleanPatch) {
    cleanPatch.stateControlMode =
      cleanPatch.stateControlMode === 'manual' ? 'manual' : 'auto';
  }
  if ('widgetSizePreset' in cleanPatch) {
    cleanPatch.widgetSizePreset = normalizeWidgetSizePreset(cleanPatch.widgetSizePreset);
  }
  if ('customWidgetSize' in cleanPatch) {
    cleanPatch.customWidgetSize = normalizeCustomWidgetSize(
      cleanPatch.customWidgetSize,
      settings.customWidgetSize
    );
  }
  const launchAtStartupPatched = 'launchAtStartup' in cleanPatch;
  if (launchAtStartupPatched) {
    cleanPatch.launchAtStartup = Boolean(cleanPatch.launchAtStartup);
  }
  if ('agyExecutablePath' in cleanPatch) {
    cleanPatch.agyExecutablePath = normalizeAgyExecutablePath(cleanPatch.agyExecutablePath);
  }
  if ('characterVisible' in cleanPatch) {
    cleanPatch.characterVisible = Boolean(cleanPatch.characterVisible);
  }
  const wasPedestalVisible = settings.pedestalVisible !== false;
  const prevAudioReactive = Boolean(settings.audioReactive);
  const prevSavedAudioReactive =
    typeof settings.audioReactiveBeforePedestalOff === 'boolean'
      ? settings.audioReactiveBeforePedestalOff
      : wasPedestalVisible
        ? prevAudioReactive
        : true;
  if ('pedestalVisible' in cleanPatch) {
    const nextPedestalVisible = Boolean(cleanPatch.pedestalVisible);
    cleanPatch.pedestalVisible = nextPedestalVisible;
    if (!nextPedestalVisible) {
      cleanPatch.audioReactiveBeforePedestalOff = wasPedestalVisible
        ? prevAudioReactive
        : prevSavedAudioReactive;
      cleanPatch.audioReactive = false;
    } else if (!wasPedestalVisible) {
      const restoredAudioReactive =
        typeof cleanPatch.audioReactive === 'boolean'
          ? cleanPatch.audioReactive
          : prevSavedAudioReactive;
      cleanPatch.audioReactive = restoredAudioReactive;
      cleanPatch.audioReactiveBeforePedestalOff = restoredAudioReactive;
    } else if ('audioReactive' in cleanPatch) {
      const explicitAudio = Boolean(cleanPatch.audioReactive);
      cleanPatch.audioReactive = explicitAudio;
      cleanPatch.audioReactiveBeforePedestalOff = explicitAudio;
    }
  } else if ('audioReactive' in cleanPatch) {
    if (!wasPedestalVisible) {
      cleanPatch.audioReactive = false;
    } else {
      const nextAudio = Boolean(cleanPatch.audioReactive);
      cleanPatch.audioReactive = nextAudio;
      cleanPatch.audioReactiveBeforePedestalOff = nextAudio;
    }
  }

  let mergedStudioLighting = settings.studioLighting ?? DEFAULT_STUDIO_LIGHTING;
  if (cleanPatch.studioLighting) {
    const rawPatch = cleanPatch.studioLighting;
    mergedStudioLighting = normalizeStudioLighting(
      {
        ...mergedStudioLighting,
        ...rawPatch,
        frontLight: { ...mergedStudioLighting.frontLight, ...(rawPatch.frontLight || {}) },
        leftLight: { ...mergedStudioLighting.leftLight, ...(rawPatch.leftLight || {}) },
        rightLight: { ...mergedStudioLighting.rightLight, ...(rawPatch.rightLight || {}) },
        backLight: { ...mergedStudioLighting.backLight, ...(rawPatch.backLight || {}) },
      },
      mergedStudioLighting
    );
  }
  delete cleanPatch.studioLighting;

  // Handle explicit renderMode clicks from Control Panel:
  // - On C1 fullscreen: updates preferred3dRenderMode ('swizzle' | 'sbs' | 'preview2d')
  // - On 2D monitor / windowed widget: allows manual debug override ('swizzle' | 'sbs') or clears override ('preview2d')
  const explicitRenderMode = cleanPatch.renderMode;
  delete cleanPatch.renderMode;

  // If user clicked a widget size preset while currently in fullscreen mode, switch to windowed so they immediately get the sized widget
  const explicitSizePreset = cleanPatch.widgetSizePreset;
  if (explicitSizePreset && settings.effectiveWindowMode === 'fullscreen' && !cleanPatch.windowMode) {
    cleanPatch.windowMode = 'windowed';
  }

  settings = {
    ...settings,
    ...cleanPatch,
    ...vmdCfg,
    studioLighting: mergedStudioLighting,
    ...(syncedStageBox !== undefined
      ? { dioramaEnabled: syncedStageBox, showStageBox: syncedStageBox }
      : {}),
    calibration: {
      ...settings.calibration,
      ...(cleanPatch.calibration || {}),
    },
  };

  let activeDisp = syncEffectiveDisplayAndModes(prevActiveDisplayId);

  if (launchAtStartupPatched) {
    syncLoginItemSettings(settings.launchAtStartup === true);
  }

  if (explicitRenderMode) {
    if (activeDisp?.isCompanion1 && settings.effectiveWindowMode === 'fullscreen') {
      settings.preferred3dRenderMode = explicitRenderMode;
      settings.force2dDisplayRenderMode = null;
    } else {
      settings.force2dDisplayRenderMode =
        explicitRenderMode === 'preview2d' ? null : explicitRenderMode;
    }
    activeDisp = syncEffectiveDisplayAndModes(settings.activeDisplayId);
  }

  let overrideWindowedBounds: WindowBounds | undefined;
  if (explicitSizePreset && activeDisp && settings.effectiveWindowMode === 'windowed') {
    const presetBounds = resolveWindowedBoundsForDisplay(activeDisp, explicitSizePreset);
    settings.windowBoundsByDisplay = {
      ...(settings.windowBoundsByDisplay || {}),
      [String(activeDisp.id)]: presetBounds,
    };
    overrideWindowedBounds = presetBounds;
  }

  const needsWindowLayout =
    Boolean(cleanPatch.windowMode) ||
    Boolean(explicitSizePreset) ||
    'targetDisplayId' in cleanPatch ||
    settings.activeDisplayId !== prevActiveDisplayId ||
    settings.effectiveWindowMode !== prevEffectiveWindowMode ||
    settings.targetDisplayId !== prevTargetDisplayId;

  if (holoWindow && !holoWindow.isDestroyed()) {
    if (needsWindowLayout && activeDisp) {
      applyHoloWindowLayout(activeDisp, { overrideBounds: overrideWindowedBounds });
    } else {
      if (typeof patch.alwaysOnTop === 'boolean') {
        if (patch.alwaysOnTop) {
          holoWindow.setAlwaysOnTop(
            true,
            settings.effectiveWindowMode === 'fullscreen' ? 'screen-saver' : 'floating'
          );
        } else {
          holoWindow.setAlwaysOnTop(false);
        }
      }
      if (typeof patch.holoVisible === 'boolean') {
        if (patch.holoVisible) {
          holoWindow.showInactive();
        } else {
          holoWindow.hide();
        }
      }
    }
  }

  if (clusterConfigPatched) {
    writeSharedKemiClusterConfig(settings.hubUrl, settings.hubPin);
    triggerLocalAgyGoOnlineBackground();
  }
  const stageLinkageKeys: (keyof SettingsPatch)[] = [
    'characterVisible',
    'pedestalVisible',
    'spectrumEnabled',
    'dioramaEnabled',
    'showStageBox',
    'sceneBrightness',
    'studioLighting',
    'characterScale',
    'backgroundMode',
    'backgroundColor',
    'backgroundGradientEnd',
    'cursorTrailMode',
    'cursorTrailColor',
    'hudClickAction',
    'hudWalkDelaySec',
    'syncStageToWebHub',
  ];
  if (
    settings.syncStageToWebHub !== false &&
    Boolean(normalizeHubUrl(settings.hubUrl)) &&
    stageLinkageKeys.some((k) => k in cleanPatch)
  ) {
    scheduleAutoSyncStageToWebHub();
  }
  savePersistedSettings();
  trayMenuUpdater?.();
  sendToAllWindows('kemi:settings-changed', settings);
  eventServer?.broadcast({ type: 'settings', payload: settings });
  if (switchedToManualState) {
    clearCelebrateAutoReturnTimer();
  } else if (switchedBackToAutoState) {
    syncCelebrateAutoReturnTimer();
    // Immediately reconcile live state from Language Server & Main Transcript when user switches back to `🤖 自动识别`!
    void reconcileLiveSubagentCountFromLs(true);
  }
  return settings;
}

let webStageSyncTimer: NodeJS.Timeout | null = null;

function buildWebHubStagePreferencesPatch(): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    characterVisible: settings.characterVisible !== false,
    pedestalVisible: settings.pedestalVisible !== false,
    spectrumEnabled: settings.spectrumEnabled !== false,
    dioramaEnabled: Boolean(settings.dioramaEnabled),
    sceneBrightness: Number((settings.sceneBrightness ?? 0.76).toFixed(2)),
    characterScale: Number((settings.characterScale ?? 1.12).toFixed(2)),
    backgroundColor: settings.backgroundColor || '#070b19',
    backgroundGradientEnd: settings.backgroundGradientEnd || '#161b33',
    cursorTrailMode: settings.cursorTrailMode || 'fluorescence',
    cursorTrailColor: settings.cursorTrailColor || '#4fd1c5',
    hudClickAction: settings.hudClickAction || 'walk_away',
    hudWalkDelaySec: Number(
      normalizeHudWalkDelaySec(settings.hudWalkDelaySec, 0.75).toFixed(2)
    ),
  };
  if (settings.studioLighting?.presetId && settings.studioLighting.presetId !== 'custom') {
    patch.lightingPreset = settings.studioLighting.presetId;
  }
  if (settings.studioLighting?.shadingMode) {
    patch.shadingMode = settings.studioLighting.shadingMode;
  }
  if (settings.backgroundMode === 'default' || settings.backgroundMode === 'color') {
    patch.backgroundMode = settings.backgroundMode;
  }
  return patch;
}

async function pushStagePreferencesToWebHub(): Promise<SyncStageToWebHubResult> {
  const { hubUrl, hubPin } = getEffectiveClusterConfig();
  const candidates = buildHubCandidateUrls(hubUrl);
  if (candidates.length === 0) {
    return {
      ok: false,
      message: '⚠️ 请先填写并保存远端网页中枢地址 (Hub URL)',
    };
  }
  const headers: Record<string, string> = hubPin ? { 'X-Remote-Pin': hubPin } : {};
  const payload = { preferences: buildWebHubStagePreferencesPatch() };
  let res = await postLocalJson(`${candidates[0]}/api/preferences`, payload, headers, 4500);
  if (!res.ok && candidates[1] && res.status === 0) {
    res = await postLocalJson(`${candidates[1]}/api/preferences`, payload, headers, 4500);
  }
  if (!res.ok || res.data?.ok === false) {
    const reason =
      res.status === 401
        ? 'PIN 验证失败，请检查「当前连接 PIN 密钥」'
        : res.status > 0
          ? `HTTP ${res.status}`
          : '无法连接到网页中枢';
    return { ok: false, message: `❌ 同步舞台配置失败：${reason}` };
  }
  return {
    ok: true,
    message: '✅ 已将桌面端灯光、频谱、背景与粒子拖尾配置同步至网页中枢！',
  };
}

function scheduleAutoSyncStageToWebHub(): void {
  if (webStageSyncTimer) clearTimeout(webStageSyncTimer);
  webStageSyncTimer = setTimeout(() => {
    webStageSyncTimer = null;
    void pushStagePreferencesToWebHub().catch(() => {});
  }, 520);
}

async function runLocalAgyGoOnlineInteractive(): Promise<GoOnlineHubResult> {
  const goOnlineScript = path.join(
    os.homedir(),
    '.gemini',
    'config',
    'plugins',
    'kemi-holo-bridge',
    'skills',
    '上线',
    'scripts',
    'go-online.mjs'
  );
  if (!fs.existsSync(goOnlineScript)) {
    return {
      ok: false,
      message: '⚠️ 尚未安装 AGY 桥接插件，请先点击上方「🚀 一键安装 AGY 插件」',
    };
  }
  const nodeBin = resolveSystemNodeBinary();
  return new Promise((resolve) => {
    execFile(
      nodeBin,
      [goOnlineScript],
      { timeout: 14_000, windowsHide: true, encoding: 'utf8' },
      (err, stdout) => {
        try {
          const parsed = JSON.parse(String(stdout || '').trim()) as {
            ok?: boolean;
            statusSummary?: string;
            mode?: string;
            localAgent?: { activeSessionCount?: number };
            remoteHub?: { registered?: boolean; url?: string | null; error?: string };
          };
          if (parsed && typeof parsed === 'object') {
            resolve({
              ok: Boolean(parsed.ok),
              mode: parsed.mode,
              sessionCount: parsed.localAgent?.activeSessionCount ?? 0,
              hubRegistered: Boolean(parsed.remoteHub?.registered),
              hubUrl: parsed.remoteHub?.url ?? null,
              message:
                parsed.statusSummary ||
                (parsed.ok
                  ? '✅ 本机 AGY 已上线至网页中枢'
                  : `⚠️ 上线未完全就绪：${parsed.remoteHub?.error || '请检查中枢连接'}`),
            });
            return;
          }
        } catch {
          // fall through
        }
        resolve({
          ok: !err,
          message: err
            ? `❌ 执行 /上线 失败：${err.message}`
            : '✅ 已触发本机 AGY 节点上线同步',
        });
      }
    );
  });
}

const SUBAGENT_ROOT_FALLBACK_KEY = '__default_project__';
const SWARM_DAEMON_TRANSCRIPT_RE =
  /swarm_monitor|swarm_narrator|You are this swarm's stall monitor|You are this swarm's narrator/;
const swarmDaemonConvCache = new Map<string, boolean>();
const knownMainConversationIds = new Set<string>();

function isSystemSwarmDaemonConversation(convId: string): boolean {
  const clean = (convId || '').trim();
  if (!CONVERSATION_UUID_RE.test(clean)) return false;
  if (swarmDaemonConvCache.has(clean)) return swarmDaemonConvCache.get(clean)!;
  const candidates = [
    path.join(
      os.homedir(),
      '.gemini',
      'antigravity',
      'brain',
      clean,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    ),
    path.join(
      os.homedir(),
      '.gemini',
      'antigravity-cli',
      'brain',
      clean,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    ),
  ];
  for (const fp of candidates) {
    try {
      if (!fs.existsSync(fp)) continue;
      const fd = fs.openSync(fp, 'r');
      const buf = Buffer.alloc(4096);
      const bytesRead = fs.readSync(fd, buf, 0, 4096, 0);
      fs.closeSync(fd);
      if (bytesRead <= 0) continue;
      const isDaemon = SWARM_DAEMON_TRANSCRIPT_RE.test(
        buf.subarray(0, bytesRead).toString('utf8')
      );
      if (isDaemon || bytesRead >= 200) {
        swarmDaemonConvCache.set(clean, isDaemon);
      }
      return isDaemon;
    } catch {
      // ignore
    }
  }
  return false;
}

function isSubagentWaitingOnBackgroundTask(subId: string, nowTs = Date.now()): boolean {
  const clean = (subId || '').trim();
  if (!CONVERSATION_UUID_RE.test(clean)) return false;
  const candidates = [
    path.join(os.homedir(), '.gemini', 'antigravity', 'brain', clean, '.system_generated', 'logs', 'transcript.jsonl'),
    path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', clean, '.system_generated', 'logs', 'transcript.jsonl'),
  ];
  for (const fp of candidates) {
    try {
      if (!fs.existsSync(fp)) continue;
      const st = fs.statSync(fp);
      if (st.size <= 0 || nowTs - st.mtimeMs > 10 * 60_000) continue;
      const readLen = Math.min(4096, st.size);
      const fd = fs.openSync(fp, 'r');
      const buf = Buffer.alloc(readLen);
      const bytesRead = fs.readSync(fd, buf, 0, readLen, st.size - readLen);
      fs.closeSync(fd);
      if (bytesRead <= 0) continue;
      const lines = buf
        .subarray(0, bytesRead)
        .toString('utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim().startsWith('{'));
      const entries: Array<{
        content?: string;
        tool_calls?: Array<{ name?: string; arguments?: unknown; args?: unknown }>;
      }> = [];
      for (const line of lines) {
        try {
          entries.push(JSON.parse(line));
        } catch {
          // ignore partial leading line
        }
      }
      let bgIdx = -1;
      let taskId = '';
      for (let i = entries.length - 1; i >= 0; i--) {
        const c = typeof entries[i]?.content === 'string' ? entries[i].content! : '';
        if (c.includes('Tool is running as a background task')) {
          bgIdx = i;
          const m = /Tool is running as a background task with task id:\s*(\S+)/.exec(c);
          taskId = m ? m[1] : '';
          break;
        }
      }
      if (bgIdx < 0) return false;
      for (let j = bgIdx + 1; j < entries.length; j++) {
        const e = entries[j];
        const c = typeof e?.content === 'string' ? e.content : '';
        const tcs = Array.isArray(e?.tool_calls) ? e.tool_calls : [];
        if ((taskId && c.includes(taskId)) || /Task id "[^"]+" finished/i.test(c)) {
          return false;
        }
        if (tcs.some((tc) => tc?.name === 'swarm_wait')) {
          return false;
        }
        if (
          c.includes('[done]') ||
          tcs.some((tc) => JSON.stringify(tc?.arguments ?? tc?.args ?? '').includes('[done]'))
        ) {
          return false;
        }
      }
      return true;
    } catch {
      // ignore transient read error
    }
  }
  return false;
}

function purgeIdFromAllSubagentMaps(convId: string): void {
  if (!convId) return;
  for (const subMap of activeSubagentsByRoot.values()) {
    subMap.delete(convId);
  }
}

function pruneActiveSubagents(now: number): void {
  for (const [rootKey, subMap] of activeSubagentsByRoot.entries()) {
    for (const [subId, ts] of subMap.entries()) {
      if (
        (now - ts > 30_000 && !isSubagentWaitingOnBackgroundTask(subId, now)) ||
        subId === rootKey ||
        subId === currentRespondingRootId ||
        knownMainConversationIds.has(subId) ||
        isSystemSwarmDaemonConversation(subId)
      ) {
        subMap.delete(subId);
      }
    }
    if (subMap.size === 0) {
      activeSubagentsByRoot.delete(rootKey);
    }
  }
}

function getActiveSubagentMapForRoot(rootId: string | null, create = false): Map<string, number> | undefined {
  const key = (rootId || currentRespondingRootId || SUBAGENT_ROOT_FALLBACK_KEY).trim();
  let map = activeSubagentsByRoot.get(key);
  if (!map && create) {
    map = new Map<string, number>();
    activeSubagentsByRoot.set(key, map);
  }
  return map;
}

function getHookActiveSubagentCountForCurrentRoot(now: number): number {
  pruneActiveSubagents(now);
  const unionSubIds = new Set<string>();
  for (const subMap of activeSubagentsByRoot.values()) {
    for (const subId of subMap.keys()) {
      if (!knownMainConversationIds.has(subId) && !isSystemSwarmDaemonConversation(subId)) {
        unionSubIds.add(subId);
      }
    }
  }
  return unionSubIds.size;
}

interface LsConversationBrief {
  id?: string;
  metadata?: {
    createTime?: string;
    projectId?: string;
    parentConversationId?: string;
    rootConversationId?: string;
    tags?: string[];
  };
  state?: {
    runState?: string;
    updateTime?: string;
  };
}

/**
 * Reconciles `currentRespondingRootId` and `liveProjectSubagentCount` directly against local
 * Antigravity Language Server `ListConversations` (top-level roots + `parentConversationId: rootId` children).
 * Never uses any fixed/hardcoded subagent count!
 */
async function reconcileLiveSubagentCountFromLs(force = false): Promise<number> {
  const now = Date.now();
  if (!force && now - lastLsSubagentSyncAt < 1500) {
    return liveProjectSubagentCount;
  }
  if (lsSubagentSyncInFlight) {
    return lsSubagentSyncInFlight;
  }

  lsSubagentSyncInFlight = (async () => {
    lastLsSubagentSyncAt = Date.now();
    pruneActiveSubagents(lastLsSubagentSyncAt);

    const ls = await discoverAntigravityLs();
    if (!ls) {
      const nowOffTs = Date.now();
      const hookOnlyCount = getHookActiveSubagentCountForCurrentRoot(nowOffTs);
      liveProjectSubagentCount = hookOnlyCount;
      const isManualMode = (settings.stateControlMode ?? 'auto') === 'manual';

      if (
        agyStatus.connected &&
        (agyStatus.lastEventAt === null || nowOffTs - agyStatus.lastEventAt > 8000)
      ) {
        agyStatus = {
          ...agyStatus,
          connected: false,
          pluginInstalled: checkAgyPluginInstalled(),
        };
        sendToAllWindows('kemi:agy-status-changed', agyStatus);
        eventServer?.broadcast({ type: 'agy_status', payload: agyStatus });
      }

      if (!isManualMode && hookOnlyCount === 0) {
        // Rule 6(b): Client / LS disconnect mid-turn ONLY when Main Session was genuinely running right before LS vanished!
        if (mainTranscriptWatch.wasMainRunning) {
          clearCelebrateAutoReturnTimer();
          mainTranscriptWatch.wasMainRunning = false;
          activeMainAgentState = 'error';
          activeMainAgentUpdatedAt = nowOffTs;
          petState = {
            ...petState,
            state: 'error',
            actorRole: 'main',
            subagentCount: 0,
            icon: 'alert',
            message: 'Antigravity 服务连接中断（主会话意外断开）',
            updatedAt: nowOffTs,
          };
          sendToAllWindows('kemi:pet-state-changed', petState);
          eventServer?.broadcast({ type: 'event', payload: petState });
          syncAutoStateToLocalNodeAgent('error', {
            subagentCount: 0,
            icon: 'alert',
            message: petState.message,
          });
        } else {
          // Normal idle / AGY not started / AGY closed after finishing a task:
          // expire celebrate after 5.2s and reset any stale non-idle state back to 'idle'!
          const holdFreshCelebrate =
            petState.source !== 'control' &&
            petState.state === 'celebrate' &&
            nowOffTs - petState.updatedAt < 5200;
          const holdFreshDisconnectError =
            petState.source !== 'control' &&
            petState.state === 'error' &&
            nowOffTs - petState.updatedAt < 30_000;
          if (!holdFreshCelebrate && !holdFreshDisconnectError) {
            activeMainAgentState = 'idle';
            if (petState.state !== 'idle' || petState.subagentCount !== 0) {
              clearCelebrateAutoReturnTimer();
              petState = {
                ...petState,
                state: 'idle',
                subagentCount: 0,
                completionSignal: undefined,
                icon: 'none',
                message: 'Kemi ready',
                updatedAt: nowOffTs,
              };
              sendToAllWindows('kemi:pet-state-changed', petState);
              eventServer?.broadcast({ type: 'event', payload: petState });
              syncAutoStateToLocalNodeAgent('idle', {
                subagentCount: 0,
                icon: 'none',
                message: 'Kemi ready',
              });
            }
          } else if (petState.subagentCount !== 0) {
            petState = { ...petState, subagentCount: 0 };
            sendToAllWindows('kemi:pet-state-changed', petState);
            eventServer?.broadcast({ type: 'event', payload: petState });
          }
        }
      } else if (petState.subagentCount !== hookOnlyCount) {
        petState = {
          ...petState,
          subagentCount: hookOnlyCount,
          updatedAt: petState.state === 'celebrate' ? petState.updatedAt : nowOffTs,
        };
        sendToAllWindows('kemi:pet-state-changed', petState);
        eventServer?.broadcast({ type: 'event', payload: petState });
      }
      return liveProjectSubagentCount;
    }

    const headers = {
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': ls.csrfToken,
      'x-codeium-csrf-token': ls.csrfToken,
    };

    const topRes = await postLocalJson(
      `http://${ls.address}/product.v1.ConversationService/ListConversations`,
      { pageSize: 20, includeArchived: false },
      headers,
      1600
    );
    const topConvs: LsConversationBrief[] =
      topRes.ok && Array.isArray(topRes.data?.conversations)
        ? (topRes.data.conversations as LsConversationBrief[]).filter((c) => {
            const id = String(c?.id || '').trim();
            const tags = Array.isArray(c?.metadata?.tags) ? c.metadata!.tags! : [];
            return Boolean(id) && !tags.includes('kemi-quick-ask');
          })
        : [];

    for (const tc of topConvs) {
      const tid = String(tc?.id || '').trim();
      const tpId = String(tc?.metadata?.parentConversationId || '').trim();
      const trId = String(tc?.metadata?.rootConversationId || '').trim();
      if (tid && !tpId && (!trId || trId === tid)) {
        knownMainConversationIds.add(tid);
        purgeIdFromAllSubagentMaps(tid);
      }
    }
    if (topConvs.length > 0 && !agyStatus.connected) {
      agyStatus = {
        connected: true,
        lastEventAt: Date.now(),
        pluginInstalled: checkAgyPluginInstalled(),
      };
      sendToAllWindows('kemi:agy-status-changed', agyStatus);
      eventServer?.broadcast({ type: 'agy_status', payload: agyStatus });
    }

    const runningRoots = topConvs.filter((c) => {
      const pid = String(c?.metadata?.parentConversationId || '').trim();
      const rid = String(c?.metadata?.rootConversationId || '').trim();
      const cid = String(c?.id || '').trim();
      const isTopRoot = Boolean(cid) && !pid && (!rid || rid === cid);
      return isTopRoot && c.state?.runState === 'RUN_STATE_RUNNING';
    });

    const candidateRootSet = new Set<string>();
    const pushCandidateRoot = (id: string | null | undefined) => {
      const clean = String(id || '').trim();
      if (
        clean &&
        clean !== SUBAGENT_ROOT_FALLBACK_KEY &&
        CONVERSATION_UUID_RE.test(clean) &&
        !isSystemSwarmDaemonConversation(clean)
      ) {
        candidateRootSet.add(clean);
      }
    };

    if (
      currentRespondingRootId &&
      runningRoots.some((r) => r.id === currentRespondingRootId)
    ) {
      pushCandidateRoot(currentRespondingRootId);
    }
    for (const r of runningRoots) {
      pushCandidateRoot(r.id);
    }
    if (currentRespondingRootId) {
      pushCandidateRoot(currentRespondingRootId);
    }
    for (const tc of topConvs.slice(0, 6)) {
      const pid = String(tc?.metadata?.parentConversationId || '').trim();
      const rid = String(tc?.metadata?.rootConversationId || '').trim();
      const cid = String(tc?.id || '').trim();
      if (!pid && (!rid || rid === cid)) {
        pushCandidateRoot(cid);
      }
    }
    for (const rootKey of activeSubagentsByRoot.keys()) {
      pushCandidateRoot(rootKey);
    }

    const candidateRootIds = Array.from(candidateRootSet).slice(0, 8);
    const checkTs = Date.now();

    const perRootResults = await Promise.all(
      candidateRootIds.map(async (rootId) => {
        const childRes = await postLocalJson(
          `http://${ls.address}/product.v1.ConversationService/ListConversations`,
          { pageSize: 100, parentConversationId: rootId, includeArchived: false },
          headers,
          1600
        );
        const children: LsConversationBrief[] =
          childRes.ok && Array.isArray(childRes.data?.conversations)
            ? (childRes.data.conversations as LsConversationBrief[])
            : [];

        const activeForRoot: string[] = [];
        const idleForRoot: string[] = [];
        for (const ch of children) {
          const cid = String(ch?.id || '').trim();
          if (!cid || cid === rootId || knownMainConversationIds.has(cid)) continue;
          const tags = Array.isArray(ch?.metadata?.tags) ? ch.metadata!.tags! : [];
          if (tags.includes('kemi-quick-ask')) continue;
          if (isSystemSwarmDaemonConversation(cid)) continue;
          const pId = String(ch?.metadata?.parentConversationId || '').trim();
          const rId = String(ch?.metadata?.rootConversationId || '').trim();
          if (rId !== rootId && pId !== rootId) continue;
          if (
            ch?.state?.runState === 'RUN_STATE_RUNNING' ||
            isSubagentWaitingOnBackgroundTask(cid, checkTs)
          ) {
            activeForRoot.push(cid);
          } else {
            idleForRoot.push(cid);
          }
        }

        if (activeForRoot.length > 0) {
          const directParents = [...activeForRoot];
          const nestedLists = await Promise.all(
            directParents.slice(0, 6).map((parentId) =>
              postLocalJson(
                `http://${ls.address}/product.v1.ConversationService/ListConversations`,
                { pageSize: 30, parentConversationId: parentId, includeArchived: false },
                headers,
                1200
              )
            )
          );
          for (const nr of nestedLists) {
            const grandChildren: LsConversationBrief[] =
              nr.ok && Array.isArray(nr.data?.conversations)
                ? (nr.data.conversations as LsConversationBrief[])
                : [];
            for (const gc of grandChildren) {
              const gcid = String(gc?.id || '').trim();
              const tags = Array.isArray(gc?.metadata?.tags) ? gc.metadata!.tags! : [];
              if (
                !gcid ||
                gcid === rootId ||
                knownMainConversationIds.has(gcid) ||
                tags.includes('kemi-quick-ask') ||
                isSystemSwarmDaemonConversation(gcid)
              ) {
                continue;
              }
              if (
                gc?.state?.runState === 'RUN_STATE_RUNNING' ||
                isSubagentWaitingOnBackgroundTask(gcid, checkTs)
              ) {
                activeForRoot.push(gcid);
              } else {
                idleForRoot.push(gcid);
              }
            }
          }
        }

        const rootObj = topConvs.find((c) => c.id === rootId);
        const isRootRunning = rootObj?.state?.runState === 'RUN_STATE_RUNNING';
        return {
          rootId,
          isRootRunning: Boolean(isRootRunning),
          activeForRoot,
          idleForRoot,
        };
      })
    );

    const runningSubIds = new Set<string>();
    const explicitlyIdleSubIds = new Set<string>();
    const subCountByRoot = new Map<string, number>();
    const curSyncTs = Date.now();

    for (const res of perRootResults) {
      knownMainConversationIds.add(res.rootId);
      purgeIdFromAllSubagentMaps(res.rootId);

      const rootSubSet = new Set<string>(res.activeForRoot);
      for (const id of res.idleForRoot) {
        explicitlyIdleSubIds.add(id);
      }

      const hookMap = activeSubagentsByRoot.get(res.rootId);
      if (hookMap) {
        for (const [subId, ts] of hookMap.entries()) {
          if (
            subId === res.rootId ||
            knownMainConversationIds.has(subId) ||
            isSystemSwarmDaemonConversation(subId) ||
            explicitlyIdleSubIds.has(subId)
          ) {
            hookMap.delete(subId);
          } else if (curSyncTs - ts <= 15_000 || isSubagentWaitingOnBackgroundTask(subId, curSyncTs)) {
            rootSubSet.add(subId);
          }
        }
      }

      if (rootSubSet.size > 0) {
        const syncMap = getActiveSubagentMapForRoot(res.rootId, true)!;
        for (const id of rootSubSet) {
          runningSubIds.add(id);
          if (!syncMap.has(id)) {
            syncMap.set(id, curSyncTs);
          }
        }
      }
      subCountByRoot.set(res.rootId, rootSubSet.size);
    }

    // Include any recent fallback hook subagents whose root wasn't in candidateRootIds
    for (const [rootKey, hookMap] of activeSubagentsByRoot.entries()) {
      if (subCountByRoot.has(rootKey)) continue;
      for (const [subId, ts] of hookMap.entries()) {
        if (
          knownMainConversationIds.has(subId) ||
          isSystemSwarmDaemonConversation(subId) ||
          explicitlyIdleSubIds.has(subId)
        ) {
          hookMap.delete(subId);
        } else if (curSyncTs - ts <= 15_000 || isSubagentWaitingOnBackgroundTask(subId, curSyncTs)) {
          runningSubIds.add(subId);
        }
      }
    }

    const anyMainRootIsRunning =
      runningRoots.length > 0 || perRootResults.some((r) => r.isRootRunning);
    let chosenRootId: string | null = null;
    if (
      currentRespondingRootId &&
      perRootResults.some((r) => r.rootId === currentRespondingRootId && r.isRootRunning)
    ) {
      chosenRootId = currentRespondingRootId;
    } else if (runningRoots.length > 0) {
      chosenRootId = String(runningRoots[0].id);
    } else if (
      currentRespondingRootId &&
      (subCountByRoot.get(currentRespondingRootId) ?? 0) > 0
    ) {
      chosenRootId = currentRespondingRootId;
    } else {
      const firstWithSubs = perRootResults.find((r) => (subCountByRoot.get(r.rootId) ?? 0) > 0);
      chosenRootId = firstWithSubs?.rootId ?? candidateRootIds[0] ?? currentRespondingRootId;
    }
    const chosenRootIsRunning = anyMainRootIsRunning;

    if (chosenRootId) {
      currentRespondingRootId = chosenRootId;
      knownMainConversationIds.add(chosenRootId);
      purgeIdFromAllSubagentMaps(chosenRootId);
      runningSubIds.delete(chosenRootId);
    }

    const nextCount = runningSubIds.size;
    liveProjectSubagentCount = nextCount;
    const nowTs = Date.now();
    const isManualControlLocked = (settings.stateControlMode ?? 'auto') === 'manual';

    const transcriptInspection = chosenRootId
      ? inspectMainTranscriptTail(chosenRootId, nowTs)
      : {
          exists: false,
          grew: false,
          hasStreamingOutput: false,
          waitingForUser: false,
          fatalErrorMessage: null,
          errorSig: '',
        };

    mainTranscriptWatch.wasMainRunning = Boolean(chosenRootIsRunning);

    let nextState = petState.state;
    let nextIcon = petState.icon;
    let nextMessage = petState.message;

    if (!isManualControlLocked) {
      const mainHookFresh =
        activeMainAgentState !== 'idle' &&
        activeMainAgentState !== 'celebrate' &&
        activeMainAgentState !== 'subagents' &&
        nowTs - activeMainAgentUpdatedAt < 25_000;

      const lastMainActivityTs = Math.max(
        mainTranscriptWatch.lastProgressAt || nowTs,
        activeMainAgentUpdatedAt || 0
      );
      const isMainStalled =
        (chosenRootIsRunning ||
          activeMainAgentState === 'thinking' ||
          activeMainAgentState === 'working') &&
        nextCount === 0 &&
        activeMainAgentState !== 'waiting_input' &&
        nowTs - lastMainActivityTs >= 95_000;

      // Rule 6(a): Genuine Upstream Google API / Quota / Network Disconnect Error in Main Transcript Tail
      if (
        transcriptInspection.fatalErrorMessage &&
        transcriptInspection.errorSig !== mainTranscriptWatch.lastErrorSig &&
        !chosenRootIsRunning
      ) {
        mainTranscriptWatch.lastErrorSig = transcriptInspection.errorSig;
        activeMainAgentState = 'error';
        activeMainAgentUpdatedAt = nowTs;
        nextState = 'error';
        nextIcon = 'alert';
        nextMessage = transcriptInspection.fatalErrorMessage;
      } else if (isMainStalled) {
        // Rule 6(c): Main Session Stall Watchdog (>= 95s in thinking/working with 0 subagents & 0 transcript growth)
        activeMainAgentState = 'error';
        nextState = 'error';
        nextIcon = 'alert';
        nextMessage = '主会话响应超时或连接中断';
      } else if (chosenRootIsRunning || mainHookFresh) {
        // Auto-clear previous stall/error once new main transcript progress arrives!
        if (activeMainAgentState === 'error' && transcriptInspection.grew) {
          activeMainAgentState = transcriptInspection.hasStreamingOutput ? 'working' : 'thinking';
          activeMainAgentUpdatedAt = nowTs;
        }

        if (activeMainAgentState === 'error' && !transcriptInspection.grew && !chosenRootIsRunning) {
          nextState = 'error';
          nextIcon = 'alert';
        } else if (
          activeMainAgentState === 'waiting_input' ||
          transcriptInspection.waitingForUser
        ) {
          // Rule 4: Waiting for user confirmation / question
          if (
            petState.state !== 'waiting_input' ||
            activeMainAgentState !== 'waiting_input' ||
            mainWaitingInputEnteredAt === 0
          ) {
            mainWaitingInputEnteredAt = nowTs;
          }
          activeMainAgentState = 'waiting_input';
          nextState = 'waiting_input';
          nextIcon = 'question';
          nextMessage = '等待你的确认与输入';
        } else if (
          activeMainAgentState === 'working' ||
          (chosenRootIsRunning && transcriptInspection.hasStreamingOutput && transcriptInspection.grew)
        ) {
          // Rule 3: Main Session executing tools OR streaming output content (Main Session Priority even if nextCount > 0!)
          activeMainAgentState = 'working';
          nextState = 'working';
          nextIcon = 'keyboard';
          nextMessage = petState.toolName ? `正在执行 ${petState.toolName}` : '主会话正在输出与执行…';
        } else {
          // Rule 2: Main Session thinking (Main Session Priority even if nextCount > 0!)
          if (activeMainAgentState === 'idle' || activeMainAgentState === 'subagents') {
            activeMainAgentState = 'thinking';
          }
          nextState = activeMainAgentState === 'error' ? 'error' : 'thinking';
          nextIcon = nextState === 'error' ? 'alert' : 'star';
          if (nextState === 'thinking') {
            nextMessage = nextCount > 0 ? `主会话正在思考（后台 ${nextCount} 个子代理协同）` : '正在思考…';
          }
        }
      } else if (nextCount > 0 || nowTs < mainHandoffGraceUntil) {
        // Rule 5: Main Session has parked / delegated while subagents are working (or waking within 8s handoff grace window) -> `🪐 多代理 Subagents`
        const effectiveSubs = Math.max(nextCount, nowTs < mainHandoffGraceUntil ? 1 : 0);
        const holdFreshCelebrate =
          petState.source !== 'control' &&
          petState.state === 'celebrate' &&
          nowTs - petState.updatedAt < 5500;
        const holdError = petState.source !== 'control' && petState.state === 'error';
        if (!holdFreshCelebrate && petState.state !== 'waiting_input' && !holdError) {
          activeMainAgentState = 'idle';
          nextState = 'subagents';
          nextIcon = 'star';
          nextMessage =
            nextCount > 0
              ? `所有运行会话共 ${nextCount} 个子智能体并行协同中`
              : '主会话已完成交接，子智能体继续执行中…';
          if (effectiveSubs > nextCount) {
            liveProjectSubagentCount = effectiveSubs;
          }
        }
      } else {
        // Rule 1: ALL sessions (Main Session AND all subagents) are idle/finished!
        const holdFreshCelebrate =
          petState.source !== 'control' &&
          petState.state === 'celebrate' &&
          nowTs - petState.updatedAt < 5500;
        const holdError = petState.source !== 'control' && petState.state === 'error';
        if (!holdFreshCelebrate && !holdError) {
          activeMainAgentState = 'idle';
          nextState = 'idle';
          nextIcon = 'none';
          nextMessage = 'Kemi ready';
        }
      }
    }

    if (!isManualControlLocked && nextState !== 'waiting_input') {
      mainWaitingInputEnteredAt = 0;
    }

    const displayCount = Math.max(nextCount, !isManualControlLocked && nextState === 'subagents' && nowTs < mainHandoffGraceUntil ? 1 : 0);
    if (
      petState.subagentCount !== displayCount ||
      petState.state !== nextState ||
      (nextState === 'subagents' && petState.message !== nextMessage)
    ) {
      const stateChanged = petState.state !== nextState;
      if (stateChanged && nextState !== 'celebrate') {
        clearCelebrateAutoReturnTimer();
      }
      petState = {
        ...petState,
        state: nextState,
        subagentCount: displayCount,
        icon: nextIcon,
        message: nextMessage,
        updatedAt: stateChanged ? nowTs : petState.updatedAt,
      };
      sendToAllWindows('kemi:pet-state-changed', petState);
      eventServer?.broadcast({ type: 'event', payload: petState });
      if (stateChanged && !isManualControlLocked) {
        const perChosenSubCount = chosenRootId
          ? (subCountByRoot.get(chosenRootId) ?? displayCount)
          : displayCount;
        syncAutoStateToLocalNodeAgent(nextState, {
          conversationId: chosenRootId,
          subagentCount: perChosenSubCount,
          icon: nextIcon,
          message: nextMessage,
        });
      }
    }

    return nextCount;
  })().finally(() => {
    lsSubagentSyncInFlight = null;
  });

  return lsSubagentSyncInFlight;
}

function startLiveSubagentSyncWatcher(): void {
  if (lsSubagentPollTimer) return;
  void reconcileLiveSubagentCountFromLs(true);
  lsSubagentPollTimer = setInterval(() => {
    void reconcileLiveSubagentCountFromLs(false);
  }, 3000);
}

function stopLiveSubagentSyncWatcher(): void {
  if (lsSubagentPollTimer) {
    clearInterval(lsSubagentPollTimer);
    lsSubagentPollTimer = null;
  }
  clearCelebrateAutoReturnTimer();
}

function handleEventPayload(payload: EventPayload): PetRuntimeState {
  const now = payload.timestamp || Date.now();
  pruneActiveSubagents(now);

  // Optional settings overrides carried in EventPayload
  const settingsOverrides: SettingsPatch = {};
  if (typeof payload.soundEnabled === 'boolean') settingsOverrides.soundEnabled = payload.soundEnabled;
  if (typeof payload.audioReactive === 'boolean') settingsOverrides.audioReactive = payload.audioReactive;
  if (typeof payload.dayNightAuto === 'boolean') settingsOverrides.dayNightAuto = payload.dayNightAuto;
  if (payload.customModelUrl !== undefined) settingsOverrides.customModelUrl = payload.customModelUrl;
  if (Object.keys(settingsOverrides).length > 0) {
    applySettingsPatch(settingsOverrides);
  }

  const actorRole: ActorRole = payload.actorRole === 'subagent' ? 'subagent' : 'main';
  const incomingState = payload.state ?? petState.state;
  const payloadConvId = (payload.conversationId || '').trim();
  if (payloadConvId && payload.source === 'agy-hook' && isSystemSwarmDaemonConversation(payloadConvId)) {
    return petState;
  }

  const isManualControlClick = payload.source === 'control';
  const isManualTestClick = payload.source === 'control-test';
  const hookName = String(
    payload.hookEventName || (payload as { event?: string }).event || ''
  ).trim();
  const toolName = String(payload.toolName || '').trim();

  if (actorRole === 'main') {
    if (
      (hookName === 'PostToolUse' && toolName === 'ask_question') ||
      hookName === 'PreInvocation' ||
      hookName === 'Stop'
    ) {
      mainWaitingInputEnteredAt = 0;
      mainAskQuestionResolvedAt = now;
    } else if (
      !isManualControlClick &&
      !isManualTestClick &&
      mainWaitingInputEnteredAt > 0 &&
      now - mainWaitingInputEnteredAt < 2500 &&
      (hookName === 'PreToolUse' ||
        hookName === 'PostToolUse' ||
        toolName === 'update_focus' ||
        toolName === 'update_steps') &&
      toolName !== 'ask_question' &&
      (incomingState === 'thinking' || incomingState === 'working')
    ) {
      // Sticky `waiting_input` guard: ignore parallel non-ask_question PreToolUse/PostToolUse
      // thinking/working hooks within 2500ms of entering `waiting_input`.
      return petState;
    }
  }

  if (actorRole === 'main' && payloadConvId) {
    knownMainConversationIds.add(payloadConvId);
    purgeIdFromAllSubagentMaps(payloadConvId);
  }
  const payloadRootId = (
    payload.rootConversationId ||
    (actorRole === 'main' ? payloadConvId : '') ||
    ''
  ).trim();

  if (payload.source === 'agy-hook' || payload.source === 'agy-mcp') {
    agyStatus = {
      connected: true,
      lastEventAt: now,
      pluginInstalled: checkAgyPluginInstalled(),
    };
    sendToAllWindows('kemi:agy-status-changed', agyStatus);
    eventServer?.broadcast({ type: 'agy_status', payload: agyStatus });

    if (payloadRootId && incomingState !== 'idle') {
      currentRespondingRootId = payloadRootId;
    }

    const convKey = (payloadRootId || payload.conversationId || '').trim();
    if (convKey) {
      recentHookActivityByConv.set(convKey, {
        state: incomingState,
        toolName: payload.toolName,
        message: payload.message,
        actorRole,
        updatedAt: now,
      });
    }
  }

  if (isManualControlClick && (settings.stateControlMode ?? 'auto') !== 'manual') {
    applySettingsPatch({ stateControlMode: 'manual' });
  }
  const isLockedManualMode =
    !isManualControlClick &&
    !isManualTestClick &&
    (settings.stateControlMode ?? 'auto') === 'manual';

  // Auto-return from renderer or main-process timer celebrate -> idle (or back to subagents if subagents are working!)
  if (payload.source === 'auto-return') {
    clearCelebrateAutoReturnTimer();
    if (isLockedManualMode) {
      return petState;
    }
    const prevSt = petState.state;
    const activeSubs = Math.max(liveProjectSubagentCount, getHookActiveSubagentCountForCurrentRoot(now));
    const mainBusy =
      activeMainAgentState === 'thinking' ||
      activeMainAgentState === 'working' ||
      activeMainAgentState === 'waiting_input' ||
      activeMainAgentState === 'error';
    const nextSt: PetState = mainBusy
      ? activeMainAgentState
      : activeSubs > 0
        ? 'subagents'
        : incomingState;
    petState = {
      ...petState,
      state: nextSt,
      subagentCount: activeSubs,
      completionSignal: undefined,
      icon: nextSt === 'subagents' ? 'star' : 'none',
      source: 'auto-return',
      updatedAt: now,
    };
    sendToAllWindows('kemi:pet-state-changed', petState);
    eventServer?.broadcast({ type: 'event', payload: petState });
    if (prevSt !== nextSt) {
      syncAutoStateToLocalNodeAgent(nextSt, {
        subagentCount: activeSubs,
        icon: petState.icon,
        message: nextSt === 'idle' ? 'Kemi ready' : petState.message,
      });
    }
    void reconcileLiveSubagentCountFromLs(false);
    return petState;
  }

  if (actorRole === 'main' && payload.source === 'agy-hook') {
    if (payload.hookEventName === 'PreInvocation') {
      mainTurnDelegatedToSubagent = false;
    } else if (
      payload.delegatedToSubagent === true ||
      payload.handoffToSubagents === true ||
      payload.toolName === 'invoke_subagent' ||
      payload.toolName === 'send_message' ||
      payload.toolName === 'run_workflow'
    ) {
      mainTurnDelegatedToSubagent = true;
    }
  }

  // Track background state even while locked in manual preview mode, without overriding manual stage preview
  if (isLockedManualMode) {
    if (actorRole === 'subagent') {
      if (incomingState === 'celebrate' && payload.conversationId) {
        for (const subMap of activeSubagentsByRoot.values()) {
          subMap.delete(payload.conversationId);
        }
      } else if (
        (incomingState === 'thinking' || incomingState === 'working' || incomingState === 'subagents') &&
        payload.conversationId
      ) {
        const rootKey = payloadRootId || currentRespondingRootId;
        getActiveSubagentMapForRoot(rootKey, true)!.set(payload.conversationId, now);
      }
      liveProjectSubagentCount = Math.max(0, getHookActiveSubagentCountForCurrentRoot(now));
    } else {
      activeMainAgentState = incomingState === 'celebrate' ? 'idle' : incomingState;
      activeMainAgentUpdatedAt = now;
    }
    if (petState.subagentCount !== liveProjectSubagentCount) {
      petState = { ...petState, subagentCount: liveProjectSubagentCount, updatedAt: now };
      sendToAllWindows('kemi:pet-state-changed', petState);
      eventServer?.broadcast({ type: 'event', payload: petState });
    }
    return petState;
  }

  // 1. Completion Event (`state === 'celebrate'`): Main Session vs Subagent + CRITICAL SUBAGENT HANDOFF!
  if (incomingState === 'celebrate' && !isManualControlClick) {
    if (actorRole === 'subagent') {
      if (payload.conversationId) {
        for (const subMap of activeSubagentsByRoot.values()) {
          subMap.delete(payload.conversationId);
        }
      }
    } else {
      activeMainAgentState = 'idle';
      activeMainAgentUpdatedAt = now;
      mainWaitingInputEnteredAt = 0;
      mainTranscriptWatch.wasMainRunning = false;
    }

    const remainingHookSubs = getHookActiveSubagentCountForCurrentRoot(now);
    liveProjectSubagentCount =
      actorRole === 'subagent'
        ? Math.max(0, Math.min(Math.max(0, liveProjectSubagentCount - 1), remainingHookSubs))
        : Math.max(liveProjectSubagentCount, remainingHookSubs);

    // CRITICAL SUBAGENT HANDOFF LOGIC (Rule 5 + #273 0.2s–2s handoff race protection):
    // When the Main Session finishes outputting text to delegate work (`Stop` on main session while `activeSubagents > 0`
    // OR this turn just invoked a delegation/handoff tool like `invoke_subagent`, `send_message`, `run_workflow`, `swarm(add)`, `post_message(@worker)`),
    // the task is handed off to subagents, NOT completely finished! Transition straight into `🪐 多代理 Subagents` with ZERO celebrate!
    const didDelegateInThisTurn =
      actorRole === 'main' &&
      !isManualTestClick &&
      Boolean(mainTurnDelegatedToSubagent || payload.handoffToSubagents);
    if (actorRole === 'main') {
      mainTurnDelegatedToSubagent = false;
    }

    const applyMainToSubagentsHandoff = (activeCount: number): PetRuntimeState => {
      clearCelebrateAutoReturnTimer();
      const shownCount = Math.max(1, activeCount);
      liveProjectSubagentCount = shownCount;
      mainHandoffGraceUntil = Date.now() + 8000;
      const handoffMsg = '主会话已完成交接，子智能体继续执行中…';
      petState = {
        state: 'subagents',
        actorRole: 'main',
        completionSignal: undefined,
        toolName: undefined,
        subagentCount: shownCount,
        message: handoffMsg,
        icon: 'star',
        source: payload.source || 'agy-hook',
        updatedAt: Date.now(),
      };
      sendToAllWindows('kemi:pet-state-changed', petState);
      eventServer?.broadcast({ type: 'event', payload: petState });
      syncAutoStateToLocalNodeAgent('subagents', {
        conversationId: payloadRootId,
        subagentCount: shownCount,
        icon: 'star',
        message: handoffMsg,
      });
      void reconcileLiveSubagentCountFromLs(true);
      return petState;
    };

    if (actorRole === 'main' && !isManualTestClick && (liveProjectSubagentCount > 0 || didDelegateInThisTurn)) {
      return applyMainToSubagentsHandoff(liveProjectSubagentCount);
    }

    const emitVerifiedCompletion = (verifiedSubCount: number): PetRuntimeState => {
      const mode: AgentCompletionFeedbackMode =
        actorRole === 'subagent'
          ? (settings.subagentDoneMode ?? 'sound_only')
          : (settings.mainAgentDoneMode ?? 'both');
      const playSound = mode === 'both' || mode === 'sound_only';
      const playMotion = mode === 'both' || mode === 'motion_only';
      const ts = Date.now();

      const completionSignal: CompletionSignal = {
        seq: ++completionSignalSeq,
        actorRole,
        mode,
        playSound,
        playMotion,
        timestamp: ts,
      };

      const mainStillBusy =
        activeMainAgentState !== 'idle' &&
        activeMainAgentState !== 'celebrate' &&
        activeMainAgentState !== 'subagents' &&
        ts - activeMainAgentUpdatedAt < 45_000;

      let resolvedState: PetState;
      let resolvedIcon: string | undefined;

      if (playMotion) {
        resolvedState = 'celebrate';
        resolvedIcon = payload.icon ?? 'confetti';
      } else if (actorRole === 'main') {
        resolvedState = verifiedSubCount > 0 ? 'subagents' : 'idle';
        resolvedIcon = verifiedSubCount > 0 ? 'star' : 'none';
      } else if (mainStillBusy) {
        resolvedState = activeMainAgentState;
        resolvedIcon = petState.icon;
      } else if (verifiedSubCount > 0) {
        resolvedState = 'subagents';
        resolvedIcon = 'star';
      } else {
        resolvedState = 'idle';
        resolvedIcon = 'none';
      }

      petState = {
        state: resolvedState,
        actorRole,
        completionSignal,
        toolName: payload.toolName !== undefined ? payload.toolName : petState.toolName,
        subagentCount: verifiedSubCount,
        message:
          payload.message !== undefined
            ? payload.message
            : actorRole === 'subagent'
              ? '子代理完成阶段进度'
              : '任务完成！',
        icon: resolvedIcon,
        source: payload.source || 'system',
        updatedAt: ts,
      };

      syncCelebrateAutoReturnTimer();
      sendToAllWindows('kemi:pet-state-changed', petState);
      eventServer?.broadcast({ type: 'event', payload: petState });
      if (actorRole === 'main') {
        syncAutoStateToLocalNodeAgent(resolvedState, {
          conversationId: payloadRootId,
          subagentCount: verifiedSubCount,
          icon: resolvedIcon,
          message: petState.message,
        });
      }
      return petState;
    };

    // If Main Session `Stop` has cached subagent count === 0 and came from real `agy-hook`,
    // double-check live Language Server `reconcileLiveSubagentCountFromLs(true)` (~20ms) BEFORE firing final `celebrate`!
    if (actorRole === 'main' && !isManualTestClick && payload.source === 'agy-hook') {
      void reconcileLiveSubagentCountFromLs(true)
        .then((liveLsCount) => {
          if ((settings.stateControlMode ?? 'auto') === 'manual') return;
          if (liveLsCount > 0 || mainTurnDelegatedToSubagent) {
            applyMainToSubagentsHandoff(liveLsCount);
          } else {
            emitVerifiedCompletion(0);
          }
        })
        .catch(() => {
          if ((settings.stateControlMode ?? 'auto') !== 'manual') {
            emitVerifiedCompletion(0);
          }
        });
      return petState;
    }

    const completedState = emitVerifiedCompletion(liveProjectSubagentCount);
    void reconcileLiveSubagentCountFromLs(true);
    return completedState;
  }

  // 2. Non-Completion Events from a Background Subagent (`actorRole === 'subagent'`)
  if (actorRole === 'subagent' && payload.source === 'agy-hook') {
    if (incomingState === 'idle') {
      if (petState.state !== 'idle') {
        return petState;
      }
    } else if (
      incomingState === 'thinking' ||
      incomingState === 'working' ||
      incomingState === 'subagents'
    ) {
      const rootKey = payloadRootId || currentRespondingRootId;
      if (payloadRootId) {
        currentRespondingRootId = payloadRootId;
        knownMainConversationIds.add(payloadRootId);
        purgeIdFromAllSubagentMaps(payloadRootId);
      }
      if (
        payloadConvId &&
        payloadConvId !== rootKey &&
        payloadConvId !== currentRespondingRootId &&
        !knownMainConversationIds.has(payloadConvId) &&
        !isSystemSwarmDaemonConversation(payloadConvId)
      ) {
        const subMap = getActiveSubagentMapForRoot(rootKey, true)!;
        subMap.set(payloadConvId, now);
      }
      const hookCount = getHookActiveSubagentCountForCurrentRoot(now);
      const liveSubCount = Math.max(liveProjectSubagentCount, hookCount);
      liveProjectSubagentCount = liveSubCount;

      // Main Session Priority: do NOT overwrite `thinking`, `working`, `waiting_input`, `error`, or `celebrate` if Main Session is actively running!
      const mainCurrentlyActive =
        (activeMainAgentState === 'thinking' ||
          activeMainAgentState === 'working' ||
          activeMainAgentState === 'waiting_input' ||
          activeMainAgentState === 'error') &&
        now - activeMainAgentUpdatedAt < 45_000;

      if (mainCurrentlyActive || petState.state === 'waiting_input' || petState.state === 'error' || petState.state === 'celebrate') {
        if (petState.subagentCount !== liveSubCount) {
          petState = {
            ...petState,
            subagentCount: liveSubCount,
            updatedAt: petState.state === 'celebrate' ? petState.updatedAt : now,
          };
          sendToAllWindows('kemi:pet-state-changed', petState);
          eventServer?.broadcast({ type: 'event', payload: petState });
        }
      } else {
        clearCelebrateAutoReturnTimer();
        petState = {
          state: 'subagents',
          actorRole: 'subagent',
          completionSignal: undefined,
          toolName: payload.toolName || petState.toolName,
          subagentCount: liveSubCount,
          message: payload.message || `当前项目 ${liveSubCount} 个子智能体协同中`,
          icon: 'star',
          source: payload.source,
          updatedAt: now,
        };
        sendToAllWindows('kemi:pet-state-changed', petState);
        eventServer?.broadcast({ type: 'event', payload: petState });
      }
      void reconcileLiveSubagentCountFromLs(false);
      return petState;
    }
  }

  // 3. Main Agent (`actorRole === 'main'`) or Manual Control Panel Event
  if (actorRole === 'main' && !isManualControlClick) {
    if (incomingState === 'waiting_input') {
      if (
        petState.state !== 'waiting_input' ||
        activeMainAgentState !== 'waiting_input' ||
        mainWaitingInputEnteredAt === 0
      ) {
        mainWaitingInputEnteredAt = now;
      }
    } else {
      mainWaitingInputEnteredAt = 0;
    }
    activeMainAgentState = incomingState;
    activeMainAgentUpdatedAt = now;
    mainTranscriptWatch.lastProgressAt = now;
    if (incomingState === 'thinking' || incomingState === 'working') {
      mainTranscriptWatch.wasMainRunning = true;
    } else if (incomingState === 'idle') {
      mainTranscriptWatch.wasMainRunning = false;
    }
    if (payloadRootId && incomingState !== 'idle') {
      currentRespondingRootId = payloadRootId;
    }
  }

  const currentLiveCount = Math.max(
    liveProjectSubagentCount,
    getHookActiveSubagentCountForCurrentRoot(now)
  );
  // Rule 2 & Rule 3: Main Session `thinking` / `working` / `waiting_input` / `error` takes top priority even when subagents > 0!
  const effectiveState: PetState = incomingState;

  petState = {
    state: effectiveState,
    actorRole,
    completionSignal:
      isManualControlClick && incomingState === 'celebrate'
        ? {
            seq: ++completionSignalSeq,
            actorRole: 'main',
            mode: 'both',
            playSound: true,
            playMotion: true,
            timestamp: now,
          }
        : undefined,
    toolName: payload.toolName !== undefined ? payload.toolName : petState.toolName,
    subagentCount: currentLiveCount,
    message: payload.message !== undefined ? payload.message : petState.message,
    icon:
      effectiveState === 'subagents'
        ? 'star'
        : payload.icon !== undefined
          ? payload.icon
          : undefined,
    source: payload.source || 'system',
    updatedAt: now,
  };

  syncCelebrateAutoReturnTimer();
  sendToAllWindows('kemi:pet-state-changed', petState);
  eventServer?.broadcast({ type: 'event', payload: petState });
  if (payload.source === 'agy-hook' || payload.source === 'agy-mcp' || incomingState === 'subagents') {
    void reconcileLiveSubagentCountFromLs(incomingState === 'subagents');
  }
  return petState;
}

function snapHoloToDisplay(target: DisplayInfo): void {
  const prevActiveId = settings.activeDisplayId;
  const c1Connected = Boolean(findCompanion1Display(displays));
  settings.targetDisplayId = target.id;
  if (target.isCompanion1) {
    settings.autoFollowCompanion1 = true;
  } else if (c1Connected) {
    settings.autoFollowCompanion1 = false;
  }
  settings.holoVisible = true;
  settings.force2dDisplayRenderMode = null;

  const activeDisp = syncEffectiveDisplayAndModes(prevActiveId);
  applyHoloWindowLayout(activeDisp ?? target);
  savePersistedSettings();
  sendToAllWindows('kemi:settings-changed', settings);
  eventServer?.broadcast({ type: 'settings', payload: settings });
}

function snapToCompanion1OrKeep2dWidget(): {
  ok: boolean;
  display?: DisplayInfo;
  message: string;
} {
  refreshDisplays(false);
  const c1 = findCompanion1Display(displays);
  if (c1) {
    if (settings.windowMode === 'windowed') {
      settings.windowMode = 'auto';
    }
    snapHoloToDisplay(c1);
    return {
      ok: true,
      display: c1,
      message: `🌟 已吸附到裸眼3D专屏 (${formatDisplayShortName(c1, displays)})`,
    };
  }

  const current2d =
    displays.find((d) => d.id === (settings.activeDisplayId ?? settings.targetDisplayId)) ??
    displays.find((d) => d.isPrimary) ??
    displays[0];

  if (current2d) {
    const prevActiveId = settings.activeDisplayId;
    const prevWinMode = settings.effectiveWindowMode;
    settings.autoFollowCompanion1 = true;
    settings.force2dDisplayRenderMode = null;
    if (settings.windowMode === 'fullscreen') {
      settings.windowMode = 'auto';
    }
    settings.targetDisplayId = current2d.id;
    settings.holoVisible = true;
    const activeDisp = syncEffectiveDisplayAndModes(prevActiveId);
    if (
      prevWinMode !== 'windowed' ||
      activeDisp?.id !== prevActiveId ||
      (holoWindow && !holoWindow.isDestroyed() && (!holoWindow.isVisible() || holoWindow.isFullScreen()))
    ) {
      applyHoloWindowLayout(activeDisp ?? current2d);
    }
    savePersistedSettings();
    trayMenuUpdater?.();
    sendToAllWindows('kemi:settings-changed', settings);
    eventServer?.broadcast({ type: 'settings', payload: settings });
    return {
      ok: true,
      display: activeDisp ?? current2d,
      message: '未检测到 Companion 1 裸眼3D显示器，当前保持 2D 高清小窗模式',
    };
  }

  return {
    ok: false,
    message: '未检测到 Companion 1 裸眼3D显示器，当前保持 2D 高清小窗模式',
  };
}

function refreshDisplays(autoSnapIfC1Added = false): void {
  invalidateDisplayDetectionCache();
  const prevC1 = findCompanion1Display(displays);
  const prevActiveId = settings.activeDisplayId;

  displays = getDisplayInfos({ simulateC1Unplugged: simulatedC1Unplugged });
  const nextC1 = findCompanion1Display(displays);

  sendToAllWindows('kemi:displays-changed', displays);
  eventServer?.broadcast({ type: 'displays', payload: displays });

  // Case 1: Companion 1 was just hot-plugged!
  if (autoSnapIfC1Added && !prevC1 && nextC1) {
    if (settings.autoFollowCompanion1 !== false || settings.targetDisplayId === null) {
      snapHoloToDisplay(nextC1);
      return;
    }
  }

  // Case 2: Companion 1 was hot-unplugged OR display metrics/rotation changed!
  const prevTargetStillConnected =
    prevActiveId !== null && prevActiveId !== undefined
      ? displays.some((d) => d.id === prevActiveId)
      : false;

  const activeDisp = syncEffectiveDisplayAndModes(prevActiveId);
  if (activeDisp && holoWindow && !holoWindow.isDestroyed()) {
    const c1Disappeared = Boolean(prevC1 && !nextC1);
    if (c1Disappeared || !prevTargetStillConnected || activeDisp.id !== prevActiveId) {
      applyHoloWindowLayout(activeDisp);
    } else if (settings.effectiveWindowMode === 'fullscreen') {
      applyHoloWindowLayout(activeDisp);
    } else {
      // Ensure floating widget remains clamped inside updated workArea (e.g. after monitor rotation)
      const clamped = clampBoundsToWorkArea(holoWindow.getBounds(), activeDisp);
      applyHoloWindowLayout(activeDisp, { overrideBounds: clamped });
    }
  }

  savePersistedSettings();
  sendToAllWindows('kemi:settings-changed', settings);
  eventServer?.broadcast({ type: 'settings', payload: settings });
}

function simulateCompanion1HotUnplug(unplugged: boolean): {
  ok: boolean;
  simulatedUnplugged: boolean;
  settings: AppSettings;
  displays: DisplayInfo[];
  windowState: HoloWindowRuntimeState;
} {
  const wasUnplugged = simulatedC1Unplugged;
  simulatedC1Unplugged = Boolean(unplugged);
  // If re-plugging C1, pass autoSnapIfC1Added = true just like screen.on('display-added')
  refreshDisplays(wasUnplugged && !simulatedC1Unplugged);
  return {
    ok: true,
    simulatedUnplugged: simulatedC1Unplugged,
    settings,
    displays,
    windowState: getHoloWindowState(),
  };
}

function openOrFocusControlPanel(): void {
  if (!controlWindow || controlWindow.isDestroyed()) {
    createControlWindow();
  } else {
    if (controlWindow.isMinimized()) controlWindow.restore();
    controlWindow.show();
    controlWindow.focus();
  }
}

function createHoloWindow(): void {
  const activeDisp = syncEffectiveDisplayAndModes();
  const primary = screen.getPrimaryDisplay();
  const wantFullscreen = settings.effectiveWindowMode === 'fullscreen';

  const initialBounds: WindowBounds =
    wantFullscreen && activeDisp
      ? { ...activeDisp.bounds }
      : activeDisp
        ? resolveWindowedBoundsForDisplay(activeDisp)
        : {
            x: primary.workArea.x + Math.max(20, primary.workArea.width - 456),
            y: primary.workArea.y + 40,
            width:
              settings.widgetSizePreset === 'custom'
                ? normalizeCustomWidgetSize(settings.customWidgetSize).width
                : WIDGET_SIZE_PRESETS.medium.width,
            height:
              settings.widgetSizePreset === 'custom'
                ? normalizeCustomWidgetSize(settings.customWidgetSize).height
                : WIDGET_SIZE_PRESETS.medium.height,
          };

  holoWindow = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: wantFullscreen ? 100 : 240,
    minHeight: wantFullscreen ? 100 : 380,
    frame: false,
    backgroundColor: '#000000',
    resizable: !wantFullscreen,
    fullscreenable: true,
    alwaysOnTop: settings.alwaysOnTop,
    skipTaskbar: wantFullscreen && Boolean(activeDisp?.isCompanion1),
    title: wantFullscreen ? 'KemiHolo — Companion 1' : 'KemiHolo 2D — 桌面悬浮小窗',
    icon: createTrayIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  if (activeDisp) {
    applyHoloWindowLayout(activeDisp, { initialShow: true });
  }

  holoWindow.on('move', () => {
    schedulePersistHoloWindowBounds();
  });

  holoWindow.on('resize', () => {
    handleHoloResizeEvent();
    schedulePersistHoloWindowBounds();
  });

  // `will-resize` is only emitted for manual (user edge/corner) resizes on Windows
  holoWindow.on('will-resize', () => {
    userResizeIntentUntil = Date.now() + 500;
  });

  holoWindow.on('close', () => {
    flushPendingWindowPersist();
  });

  holoWindow.webContents.on('did-finish-load', () => {
    if (!holoWindow || holoWindow.isDestroyed()) return;
    holoWindow.webContents.send('kemi:settings-changed', settings);
    holoWindow.webContents.send('kemi:pet-state-changed', petState);
  });

  if (isDev) {
    holoWindow.loadURL(`${VITE_DEV_URL}/index.html`);
  } else {
    holoWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  holoWindow.on('closed', () => {
    stopHoloWindowDrag();
    holoWindow = null;
  });
}

function createControlWindow(): void {
  const primary = screen.getPrimaryDisplay();
  const width = Math.min(980, primary.workArea.width - 60);
  const height = Math.min(760, primary.workArea.height - 60);

  controlWindow = new BrowserWindow({
    width,
    height,
    minWidth: 740,
    minHeight: 560,
    backgroundColor: '#05070e',
    title: 'KemiHolo 控制台 — 哈基米全息桌宠',
    icon: createTrayIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (isDev) {
    controlWindow.loadURL(`${VITE_DEV_URL}/control.html`);
  } else {
    controlWindow.loadFile(path.join(__dirname, '../../dist/control.html'));
  }

  controlWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      controlWindow?.hide();
    }
  });

  controlWindow.on('closed', () => {
    controlWindow = null;
  });
}

let trayMenuUpdater: (() => void) | null = null;

function createAppTray(): void {
  tray = new Tray(createTrayIcon());
  tray.setToolTip('KemiHolo — 哈基米全息桌宠');

  const rebuildMenu = () => {
    const menu = Menu.buildFromTemplate([
      {
        label: '打开控制台 (Control Panel)',
        click: () => {
          openOrFocusControlPanel();
        },
      },
      {
        label: '🌟 吸附到 Companion 1 (裸眼3D全屏)',
        click: () => {
          snapToCompanion1OrKeep2dWidget();
          rebuildMenu();
        },
      },
      {
        label: '🪟 切换为桌面 2D 悬浮小窗',
        click: () => {
          const non3d = displays.find((d) => !d.isCompanion1) || displays[0];
          if (non3d) {
            settings.windowMode = 'windowed';
            snapHoloToDisplay(non3d);
          } else {
            applySettingsPatch({ windowMode: 'windowed', holoVisible: true });
          }
          rebuildMenu();
        },
      },
      {
        label: settings.holoVisible ? '隐藏桌宠窗口 (Hide Holo)' : '显示桌宠窗口 (Show Holo)',
        click: () => {
          applySettingsPatch({ holoVisible: !settings.holoVisible });
          rebuildMenu();
        },
      },
      { type: 'separator' },
      {
        label: '🚀 启动 / 唤起 Antigravity',
        click: () => {
          void launchOrFocusAntigravity();
        },
      },
      {
        label: '开机自动启动',
        type: 'checkbox',
        checked: settings.launchAtStartup === true,
        click: (item) => {
          applySettingsPatch({ launchAtStartup: Boolean(item.checked) });
        },
      },
      { type: 'separator' },
      {
        label: '退出 KemiHolo (Quit)',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray?.setContextMenu(menu);
  };

  trayMenuUpdater = rebuildMenu;
  rebuildMenu();
  tray.on('click', () => {
    if (!settings.holoVisible) {
      applySettingsPatch({ holoVisible: true });
      rebuildMenu();
    }
    openOrFocusControlPanel();
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('kemi:get-init-state', () => {
    agyStatus.pluginInstalled = checkAgyPluginInstalled();
    return getSnapshot();
  });

  ipcMain.handle('kemi:get-displays', () => {
    refreshDisplays(false);
    return displays;
  });

  ipcMain.handle('kemi:update-settings', (_e, patch: SettingsPatch) => {
    return applySettingsPatch(patch);
  });

  ipcMain.handle('kemi:reset-calibration', async () => {
    const discovered = await discoverCompanion1Calibration();
    return applySettingsPatch({
      calibrationSource: discovered.source,
      calibrationDeviceId: discovered.deviceId || discovered.deviceNumber || null,
      calibrationOriginCenter: discovered.originCenter ?? 4.6481875,
      calibrationPlatformCenter: discovered.platformCenter ?? -0.6477275,
      calibration: {
        ...DEFAULT_CALIBRATION,
        pitch: discovered.pitch,
        slope: discovered.slope,
        center: discovered.center,
      },
    });
  });

  ipcMain.handle('kemi:auto-detect-calibration', async () => {
    const discovered = await discoverCompanion1Calibration();
    const updated = applySettingsPatch({
      calibrationSource: discovered.source,
      calibrationDeviceId: discovered.deviceId || discovered.deviceNumber || null,
      calibrationOriginCenter: discovered.originCenter ?? 4.6481875,
      calibrationPlatformCenter: discovered.platformCenter ?? -0.6477275,
      calibration: {
        pitch: discovered.pitch,
        slope: discovered.slope,
        center: discovered.center,
        focalPlane: 0.0,
        invertViews: false,
      },
    });
    const devLabel = discovered.deviceId
      ? `${discovered.deviceId}${discovered.deviceNumber ? ` / ${discovered.deviceNumber}` : ''}`
      : '本机默认值';
    const srcLabel =
      discovered.source === 'openstage-pipe'
        ? 'OpenstageAI 实时服务'
        : discovered.source === 'cubevi-log'
          ? 'CubeVi 本机硬件记录'
          : '主机出厂校准参数';
    return {
      ok: true,
      settings: updated,
      source: discovered.source,
      deviceId: discovered.deviceId,
      message: `已应用 ${srcLabel} (${devLabel}): Pitch=${discovered.pitch}, Slope=${discovered.slope}, Center=${discovered.center.toFixed(4)}`,
    };
  });

  ipcMain.handle('kemi:trigger-event', (_e, payload: EventPayload) => {
    return handleEventPayload({ source: 'control', ...payload });
  });

  ipcMain.handle('kemi:snap-to-c1', () => {
    return snapToCompanion1OrKeep2dWidget();
  });

  ipcMain.handle('kemi:snap-to-display', (_e, displayId: number) => {
    refreshDisplays(false);
    const target = displays.find((d) => d.id === displayId);
    if (!target) {
      return { ok: false, message: `找不到显示器 #${displayId}` };
    }
    snapHoloToDisplay(target);
    const shortName = formatDisplayShortName(target, displays);
    const modeDesc =
      settings.effectiveWindowMode === 'fullscreen'
        ? target.isCompanion1
          ? '裸眼3D全屏'
          : '2D全屏展柜'
        : '2D高清悬浮小窗';
    return {
      ok: true,
      display: target,
      message: `已切换至 ${shortName} · ${modeDesc}`,
    };
  });

  ipcMain.handle('kemi:toggle-holo', () => {
    const next = !settings.holoVisible;
    applySettingsPatch({ holoVisible: next });
    return { visible: next };
  });

  ipcMain.handle('kemi:open-control-panel', () => {
    openOrFocusControlPanel();
    return { ok: true };
  });

  ipcMain.on('kemi:start-window-drag', () => {
    startHoloWindowDrag();
  });

  ipcMain.on('kemi:stop-window-drag', () => {
    stopHoloWindowDrag();
  });

  ipcMain.handle('kemi:get-holo-window-state', () => {
    return getHoloWindowState();
  });

  ipcMain.handle('kemi:simulate-c1-unplug', (_e, unplugged: boolean) => {
    return simulateCompanion1HotUnplug(Boolean(unplugged));
  });

  ipcMain.handle('kemi:select-custom-model', async () => {
    const parent = controlWindow && !controlWindow.isDestroyed() ? controlWindow : undefined;
    const opts: Electron.OpenDialogOptions = {
      title: '上传 / 导入 3D 角色模型 (.pmx / .vrm / .glb / .gltf)',
      filters: [
        {
          name: '3D Character Models (.pmx / .vrm / .glb)',
          extensions: ['pmx', 'vrm', 'glb', 'gltf'],
        },
      ],
      properties: ['openFile'],
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, opts)
      : await dialog.showOpenDialog(opts);

    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, message: '已取消选择' };
    }

    const filePath = result.filePaths[0];
    if (!eventServer) {
      return { ok: false, message: '本地模型服务尚未启动' };
    }
    const ext = path.extname(filePath).toLowerCase();
    const format: AvatarFormat = detectAvatarFormatByExt(filePath);
    const importedRecord = registerUserImportedModel(filePath);
    const name = importedRecord.label;
    const fileName = path.basename(filePath);
    const url =
      ext === '.pmx' || ext === '.gltf'
        ? eventServer.registerModelDirectory(path.dirname(filePath), fileName).url
        : eventServer.registerModelFile(filePath).url;

    discoverLocalModelPresets();
    const resolvedSelected = path.resolve(filePath).toLowerCase();
    const currentHidden = settings.hiddenModelIds || [];
    const nextHidden = currentHidden.filter((hid) => {
      if (hid === importedRecord.id) return false;
      const entry = localPresetPaths.get(hid);
      if (!entry) return true;
      return path.resolve(entry.fullPath).toLowerCase() !== resolvedSelected;
    });

    persistedCustomModelFilePath = filePath;
    applySettingsPatch({
      customModelUrl: url,
      customModelName: name,
      customModelFormat: format,
      ...(nextHidden.length !== currentHidden.length ? { hiddenModelIds: nextHidden } : {}),
    });
    return { ok: true, url, name };
  });

  ipcMain.handle('kemi:get-local-model-presets', () => {
    return discoverLocalModelPresets();
  });

  ipcMain.handle('kemi:apply-local-model-preset', (_e, presetId: string) => {
    if (localPresetPaths.size === 0) {
      discoverLocalModelPresets();
    }
    const entry = typeof presetId === 'string' ? localPresetPaths.get(presetId) : undefined;
    if (!entry || !fs.existsSync(entry.fullPath)) {
      return { ok: false, message: '未找到所选预设模型文件' };
    }
    if (!eventServer) {
      return { ok: false, message: '本地模型服务尚未启动' };
    }

    const url =
      entry.preset.format === 'pmx'
        ? eventServer.registerModelDirectory(
            path.dirname(entry.fullPath),
            path.basename(entry.fullPath)
          ).url
        : eventServer.registerModelFile(entry.fullPath).url;

    persistedCustomModelFilePath = entry.fullPath;
    applySettingsPatch({
      customModelUrl: url,
      customModelName: entry.preset.label,
      customModelFormat: entry.preset.format,
    });
    return {
      ok: true,
      url,
      name: entry.preset.label,
      message: `已切换至 ${entry.preset.label}`,
    };
  });

  ipcMain.handle('kemi:reset-to-kemi', () => {
    persistedCustomModelFilePath = null;
    return applySettingsPatch({
      customModelUrl: null,
      customModelName: null,
      customModelFormat: null,
    });
  });

  ipcMain.handle('kemi:select-custom-vrma', async () => {
    const parent = controlWindow && !controlWindow.isDestroyed() ? controlWindow : undefined;
    const opts: Electron.OpenDialogOptions = {
      title: '选择自定义动作文件 (.vrma / .vmd)',
      filters: [{ name: '3D Motions (.vrma / .vmd)', extensions: ['vrma', 'vmd'] }],
      properties: ['openFile'],
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, opts)
      : await dialog.showOpenDialog(opts);

    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, message: '已取消选择' };
    }

    const filePath = result.filePaths[0];
    if (!eventServer) {
      return { ok: false, message: '本地模型服务尚未启动' };
    }
    const { url, name } = eventServer.registerModelFile(filePath);
    persistedCustomVrmaFilePath = filePath;
    applySettingsPatch({ customVrmaUrl: url, customVrmaName: name });
    return { ok: true, url, name };
  });

  ipcMain.handle('kemi:reset-custom-vrma', () => {
    persistedCustomVrmaFilePath = null;
    return applySettingsPatch({ customVrmaUrl: null, customVrmaName: null });
  });

  ipcMain.handle('kemi:select-custom-background', async () => {
    const parent = controlWindow && !controlWindow.isDestroyed() ? controlWindow : undefined;
    const opts: Electron.OpenDialogOptions = {
      title: '选择自定义舞台背景图片 / 动图 / 视频 (.png / .jpg / .webp / .gif / .mp4 / .webm)',
      filters: [
        {
          name: '背景图片与动态壁纸 (.png / .jpg / .webp / .gif / .mp4 / .webm)',
          extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm'],
        },
      ],
      properties: ['openFile'],
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, opts)
      : await dialog.showOpenDialog(opts);

    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, message: '已取消选择' };
    }

    const filePath = result.filePaths[0];
    if (!eventServer) {
      return { ok: false, message: '本地媒体服务尚未启动' };
    }
    const ext = path.extname(filePath).toLowerCase();
    const isVideo = ext === '.mp4' || ext === '.webm' || ext === '.mov';
    const mode: BackgroundMode = isVideo ? 'video' : 'image';
    const { url, name } = eventServer.registerModelFile(filePath);
    persistedCustomBgFilePath = filePath;
    applySettingsPatch({
      backgroundMode: mode,
      customBackgroundUrl: url,
      customBackgroundName: name,
    });
    return {
      ok: true,
      url,
      name,
      mode,
      message: `已应用自定义${isVideo ? '动态视频' : '高清图片'}背景：${name}`,
    };
  });

  ipcMain.handle('kemi:reset-custom-background', () => {
    persistedCustomBgFilePath = null;
    return applySettingsPatch({
      backgroundMode: 'default',
      customBackgroundUrl: null,
      customBackgroundName: null,
    });
  });

  ipcMain.handle('kemi:rebind-audio-loopback', async () => {
    if (!holoWindow || holoWindow.isDestroyed()) {
      return { ok: false, message: '全息渲染窗口未就绪' };
    }
    try {
      const diag = (await holoWindow.webContents.executeJavaScript(
        `window.__kemiDebug && window.__kemiDebug.rebindAudioLoopback ? window.__kemiDebug.rebindAudioLoopback('manual') : null`
      )) as {
        loopbackConnected?: boolean;
        sampleRate?: number;
        trackLabel?: string;
      } | null;
      if (!diag) {
        return { ok: false, message: '音频引擎尚未初始化' };
      }
      return {
        ok: Boolean(diag.loopbackConnected),
        sampleRate: diag.sampleRate,
        loopbackConnected: diag.loopbackConnected,
        trackLabel: diag.trackLabel,
        message: diag.loopbackConnected
          ? `已重新绑定系统默认播放声卡 (${diag.sampleRate || 48000} Hz)`
          : '未能捕获默认声卡输出，请确认系统存在活动音频输出设备',
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle('kemi:check-agy-plugin', () => {
    const installed = checkAgyPluginInstalled();
    agyStatus.pluginInstalled = installed;
    return { installed, targetPath: getAgyPluginTargetDir() };
  });

  ipcMain.handle('kemi:quick-ask-send', (_e, payload: QuickAskSendPayload) => {
    return handleQuickAskSend(payload);
  });

  ipcMain.handle('kemi:quick-ask-poll', (_e, conversationId: string) => {
    return handleQuickAskPoll(conversationId);
  });

  ipcMain.handle(
    'kemi:trigger-win-voice-typing',
    (_e, payload?: { target?: 'quick-ask' | 'session' }) => {
      return handleTriggerWinVoiceTyping(payload);
    }
  );

  ipcMain.handle('kemi:quick-ask-stt', async (): Promise<QuickAskSttResponse> => {
    const res = await handleTriggerWinVoiceTyping();
    return {
      ok: res.ok,
      text: '',
      elapsedMs: res.triggerMs ?? res.elapsedMs,
      ...(res.error ? { error: res.error } : {}),
    };
  });

  ipcMain.handle('kemi:get-agy-hud-status', () => {
    return handleGetAgyHudStatus();
  });

  ipcMain.handle('kemi:get-agy-session-detail', (_e, payload: AgySessionDetailPayload) => {
    return handleGetAgySessionDetail(payload);
  });

  ipcMain.handle('kemi:agy-session-reply', (_e, payload: AgySessionReplyPayload) => {
    return handleAgySessionReply(payload);
  });

  ipcMain.handle('kemi:manage-agy-session', (_e, payload: AgyManageSessionPayload) => {
    return handleManageAgySession(payload);
  });

  ipcMain.handle('kemi:get-now-playing', () => {
    return getEffectiveNowPlayingInfo();
  });

  ipcMain.handle('kemi:launch-agy', () => {
    return launchOrFocusAntigravity();
  });

  ipcMain.handle('kemi:discover-agy-executables', () => {
    return getAgyExecutableDiscovery(true);
  });

  ipcMain.handle(
    'kemi:change-remote-hub-pin',
    async (_e, payload: ChangeRemoteHubPinPayload): Promise<ChangeRemoteHubPinResult> => {
      const newPin = String(payload?.newPin ?? '').trim();
      if (!CUSTOM_PIN_REGEX.test(newPin)) {
        return {
          ok: false,
          message: '⚠️ 新 PIN 密钥需为 4~64 位英文大小写、数字或可见符号（不含空格）',
        };
      }
      const targetHubUrl = normalizeHubUrl(payload?.hubUrl ?? settings.hubUrl);
      const candidates = buildHubCandidateUrls(targetHubUrl);
      if (candidates.length === 0) {
        return {
          ok: false,
          message: '⚠️ 请先填写有效的远端中枢地址 (Hub URL)，例如 https://<hub-host>:19541',
        };
      }
      const primaryCurrentPin =
        typeof payload?.currentPin === 'string' && payload.currentPin.trim()
          ? payload.currentPin.trim()
          : getEffectiveClusterConfig().hubPin;
      const sharedCluster = readSharedKemiClusterConfig();
      const candidateCurrentPins = Array.from(
        new Set(
          [
            primaryCurrentPin,
            getEffectiveClusterConfig().hubPin,
            sharedCluster.pin,
            ...previousHubPinsHistory,
            DEFAULT_APP_SETTINGS.hubPin,
          ]
            .map((p) => (typeof p === 'string' ? p.trim() : ''))
            .filter((p) => Boolean(p))
        )
      );

      const attemptChangeWithPin = async (tryPin: string) => {
        const headers: Record<string, string> = tryPin ? { 'X-Remote-Pin': tryPin } : {};
        const body = { currentPin: tryPin, newPin };
        let res = await postLocalJson(
          `${candidates[0]}/api/admin/change-pin`,
          body,
          headers,
          6000
        );
        if (!res.ok && candidates[1] && res.status === 0) {
          const fbRes = await postLocalJson(
            `${candidates[1]}/api/admin/change-pin`,
            body,
            headers,
            6000
          );
          if (fbRes.ok || fbRes.status > 0) {
            res = fbRes;
          }
        }
        return res;
      };

      let remoteRes = await attemptChangeWithPin(candidateCurrentPins[0] || DEFAULT_APP_SETTINGS.hubPin);
      if (!remoteRes.ok && remoteRes.status === 401) {
        for (let i = 1; i < candidateCurrentPins.length; i += 1) {
          const altRes = await attemptChangeWithPin(candidateCurrentPins[i]);
          if (altRes.ok && altRes.data?.ok !== false) {
            remoteRes = altRes;
            break;
          }
          if (altRes.status !== 401) {
            remoteRes = altRes;
            break;
          }
        }
      }

      if (!remoteRes.ok || remoteRes.data?.ok === false) {
        const errDetail = String(
          remoteRes.data?.error ||
            (remoteRes.status === 401
              ? '当前连接 PIN 验证失败（请先在上方「当前连接 PIN 密钥」填入服务器现有 PIN）'
              : remoteRes.status > 0
                ? `HTTP ${remoteRes.status}`
                : '无法连接到远端中枢服务器')
        );
        return {
          ok: false,
          message: `❌ 同步修改远端 PIN 失败：${errDetail}`,
        };
      }

      recordPreviousHubPin(primaryCurrentPin);
      recordPreviousHubPin(newPin);
      applySettingsPatch({
        hubUrl: targetHubUrl,
        hubPin: newPin,
      });
      return {
        ok: true,
        message: '✅ 远端中枢、本机桌宠与 AGY /上线 插件 PIN 密钥已同步更新！',
      };
    }
  );

  ipcMain.handle(
    'kemi:probe-remote-hub',
    async (_e, payload?: { hubUrl?: string; hubPin?: string }): Promise<RemoteHubProbeResult> => {
      const targetUrl = normalizeHubUrl(
        payload?.hubUrl !== undefined ? payload.hubUrl : settings.hubUrl
      );
      const targetPin = normalizeHubPin(
        payload?.hubPin !== undefined ? payload.hubPin : settings.hubPin,
        DEFAULT_APP_SETTINGS.hubPin
      );
      const pluginInstalled = fs.existsSync(getAgyPluginTargetDir());
      const [lsInfo, localAgentHealth] = await Promise.all([
        discoverAntigravityLs().catch(() => null),
        getJsonFast('http://127.0.0.1:19541/api/health', {}, 900).catch(() => ({
          ok: false,
          status: 0,
          data: {},
        })),
      ]);
      const localLsConnected = Boolean(lsInfo) || Boolean(agyStatus.connected);
      const localNodeAgentRunning = Boolean(localAgentHealth.ok);

      if (!targetUrl) {
        return {
          ok: true,
          configured: false,
          hubReachable: false,
          authValid: false,
          hubUrl: '',
          nodeCount: 0,
          sessionCount: 0,
          localLsConnected,
          pluginInstalled,
          localNodeAgentRunning,
          topologyMode: 'desktop_only',
          message: '当前为纯桌面直连模式（本机 AGY ↔ KemiHolo 稳定联动，未配置远端网页中枢）',
        };
      }

      const candidates = buildHubCandidateUrls(targetUrl);
      const headers: Record<string, string> = targetPin ? { 'X-Remote-Pin': targetPin } : {};
      let sessRes = await getJsonFast(`${candidates[0]}/api/sessions`, headers, 3200);
      if (!sessRes.ok && candidates[1] && sessRes.status === 0) {
        sessRes = await getJsonFast(`${candidates[1]}/api/sessions`, headers, 3200);
      }

      if (!sessRes.ok) {
        let pingOk = false;
        const pingRes = await getJsonFast(`${candidates[0]}/api/ping`, {}, 2000);
        pingOk = pingRes.ok;
        if (!pingOk && candidates[1]) {
          const pingFb = await getJsonFast(`${candidates[1]}/api/ping`, {}, 2000);
          pingOk = pingFb.ok;
        }
        return {
          ok: false,
          configured: true,
          hubReachable: pingOk || sessRes.status === 401 || sessRes.status === 429,
          authValid: false,
          hubUrl: targetUrl,
          nodeCount: 0,
          sessionCount: 0,
          localLsConnected,
          pluginInstalled,
          localNodeAgentRunning,
          topologyMode: 'desktop_only',
          message:
            sessRes.status === 401
              ? '⚠️ 网页中枢在线，但当前连接 PIN 不匹配（请对齐当前 PIN）'
              : sessRes.status === 429
                ? '⚠️ PIN 校验请求过于频繁，请稍候或直接点击下方一键修改 PIN'
                : '❌ 无法连接到网页中枢，请检查地址或确认服务端已启动',
        };
      }

      const raw = sessRes.data as unknown as {
        nodes?: Array<{ online?: boolean }>;
        sessions?: unknown[];
      };
      const nodes = Array.isArray(raw?.nodes) ? raw.nodes : [];
      const onlineNodes = nodes.filter((n) => n?.online !== false).length || nodes.length;
      const sessionCount = Array.isArray(raw?.sessions) ? raw.sessions.length : 0;

      return {
        ok: true,
        configured: true,
        hubReachable: true,
        authValid: true,
        hubUrl: targetUrl,
        nodeCount: onlineNodes,
        sessionCount,
        localLsConnected,
        pluginInstalled,
        localNodeAgentRunning,
        topologyMode: 'tri_link',
        message: `🟢 三端全联动就绪（网页中枢在线 · ${onlineNodes} 台设备 / ${sessionCount} 个会话）`,
      };
    }
  );

  ipcMain.handle('kemi:go-online-hub', async (): Promise<GoOnlineHubResult> => {
    writeSharedKemiClusterConfig(settings.hubUrl, settings.hubPin);
    return runLocalAgyGoOnlineInteractive();
  });

  ipcMain.handle('kemi:open-hub-browser', async (_e, rawUrl?: string) => {
    const targetUrl = normalizeHubUrl(rawUrl || settings.hubUrl);
    if (!targetUrl) {
      return { ok: false, message: '⚠️ 请先填写远端网页中枢地址 (Hub URL)' };
    }
    await shell.openExternal(targetUrl);
    return { ok: true, url: targetUrl, message: `🌐 已在默认浏览器打开 ${targetUrl}` };
  });

  ipcMain.handle('kemi:sync-stage-to-web-hub', async (): Promise<SyncStageToWebHubResult> => {
    return pushStagePreferencesToWebHub();
  });

  ipcMain.handle('kemi:sync-model-to-web-hub', async (): Promise<SyncModelToWebHubResult> => {
    const { hubUrl, hubPin } = getEffectiveClusterConfig();
    const candidates = buildHubCandidateUrls(hubUrl);
    if (candidates.length === 0) {
      return { ok: false, message: '⚠️ 请先填写并保存远端网页中枢地址 (Hub URL)' };
    }
    const headers: Record<string, string> = hubPin ? { 'X-Remote-Pin': hubPin } : {};
    const activeBase = candidates[0];

    // Built-in default Firefly 3.0
    if (!persistedCustomModelFilePath || !fs.existsSync(persistedCustomModelFilePath)) {
      let prefRes = await postLocalJson(
        `${activeBase}/api/preferences`,
        { preferences: { selectedModelSlug: 'firefly-3-0' } },
        headers,
        4500
      );
      if (!prefRes.ok && candidates[1] && prefRes.status === 0) {
        prefRes = await postLocalJson(
          `${candidates[1]}/api/preferences`,
          { preferences: { selectedModelSlug: 'firefly-3-0' } },
          headers,
          4500
        );
      }
      if (!prefRes.ok) {
        return { ok: false, message: `❌ 同步角色至网页中枢失败 (HTTP ${prefRes.status || '离线'})` };
      }
      return {
        ok: true,
        slug: 'firefly-3-0',
        modelName: '流萤 3.0',
        message: '✅ 已将网页端 3D 角色同步切换为默认高精模「流萤 3.0」！',
      };
    }

    const fileName = path.basename(persistedCustomModelFilePath);
    const ext = path.extname(fileName).toLowerCase();
    const displayTitle = settings.customModelName || path.basename(fileName, ext);

    // Check if an identical model already exists on the Web Hub
    const modelsRes = await getJsonFast(`${activeBase}/api/models`, headers, 3500);
    if (modelsRes.ok) {
      const rawModels = (
        modelsRes.data as unknown as {
          models?: Array<{ slug: string; name?: string; modelFile?: string }>;
        }
      )?.models;
      if (Array.isArray(rawModels)) {
        const matched = rawModels.find(
          (m) =>
            (m.modelFile && m.modelFile.toLowerCase() === fileName.toLowerCase()) ||
            (m.name && m.name.toLowerCase() === displayTitle.toLowerCase())
        );
        if (matched?.slug) {
          const sw = await postLocalJson(
            `${activeBase}/api/preferences`,
            { preferences: { selectedModelSlug: matched.slug } },
            headers,
            4500
          );
          if (sw.ok) {
            return {
              ok: true,
              slug: matched.slug,
              modelName: matched.name || displayTitle,
              message: `✅ 已将网页端 3D 角色同步切换为「${matched.name || displayTitle}」！`,
            };
          }
        }
      }
    }

    if (ext !== '.vrm' && ext !== '.pmx') {
      return {
        ok: false,
        message: '⚠️ 网页端支持同步内置「流萤 3.0」或自定义 .vrm / .pmx 角色模型',
      };
    }

    try {
      const fileBuf = fs.readFileSync(persistedCustomModelFilePath);
      if (fileBuf.length > 82 * 1024 * 1024) {
        return { ok: false, message: '⚠️ 模型文件超过 82MB 上传上限，请在网页端直接上传' };
      }
      const uploadRes = await postLocalJson(
        `${activeBase}/api/models/upload`,
        {
          fileName,
          dataBase64: fileBuf.toString('base64'),
        },
        headers,
        30_000
      );
      if (!uploadRes.ok || uploadRes.data?.ok === false) {
        return {
          ok: false,
          message: `❌ 上传同步模型至网页端失败：${String(uploadRes.data?.error || `HTTP ${uploadRes.status}`)}`,
        };
      }
      const newSlug = String(uploadRes.data?.slug || '');
      return {
        ok: true,
        slug: newSlug,
        modelName: displayTitle,
        message: `✅ 已将「${displayTitle}」上传并同步设为网页端当前 3D 角色！`,
      };
    } catch (err) {
      return {
        ok: false,
        message: `❌ 读取本地模型文件失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  });

  ipcMain.handle('kemi:select-custom-agy-exe', async () => {
    const parent = controlWindow && !controlWindow.isDestroyed() ? controlWindow : undefined;
    const current = resolveConfiguredAgyExecutable();
    const opts: Electron.OpenDialogOptions = {
      title: '选择 Antigravity 启动程序 (Antigravity.exe)',
      filters: [{ name: 'Antigravity 程序 (*.exe)', extensions: ['exe'] }],
      properties: ['openFile'],
      ...(current ? { defaultPath: current } : {}),
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, message: '已取消选择' };
    }
    const picked = result.filePaths[0];
    applySettingsPatch({ agyExecutablePath: picked });
    return { ok: true, path: picked, message: `已指定 AGY 启动程序：${picked}` };
  });

  ipcMain.handle('kemi:install-agy-plugin', async () => {
    const sourceBase = getAgyPluginSourceBase();
    const psScript = path.join(sourceBase, 'install-plugin.ps1');
    const pluginSrcDir = path.join(sourceBase, 'kemi-holo-bridge');
    const targetDir = getAgyPluginTargetDir();

    if (fs.existsSync(psScript)) {
      return new Promise((resolve) => {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript],
          { windowsHide: true, timeout: 15000 },
          (err, stdout, stderr) => {
            const installed = checkAgyPluginInstalled();
            agyStatus = { ...agyStatus, pluginInstalled: installed };
            sendToAllWindows('kemi:agy-status-changed', agyStatus);
            eventServer?.broadcast({ type: 'agy_status', payload: agyStatus });

            if (err) {
              resolve({
                ok: false,
                message: `安装脚本执行失败: ${stderr || err.message}`,
                targetPath: targetDir,
              });
            } else {
              resolve({
                ok: true,
                message: stdout.trim() || `AGY 插件已安装至 ${targetDir}`,
                targetPath: targetDir,
              });
            }
          }
        );
      });
    }

    if (fs.existsSync(pluginSrcDir)) {
      try {
        copyDirRecursive(pluginSrcDir, targetDir);
        agyStatus = { ...agyStatus, pluginInstalled: checkAgyPluginInstalled() };
        sendToAllWindows('kemi:agy-status-changed', agyStatus);
        eventServer?.broadcast({ type: 'agy_status', payload: agyStatus });
        return {
          ok: true,
          message: `AGY 插件已复制到 ${targetDir}`,
          targetPath: targetDir,
        };
      } catch (err) {
        return {
          ok: false,
          message: `复制插件失败: ${err instanceof Error ? err.message : String(err)}`,
          targetPath: targetDir,
        };
      }
    }

    return {
      ok: false,
      message: `未找到插件源文件 (${sourceBase})`,
      targetPath: targetDir,
    };
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (controlWindow && !controlWindow.isDestroyed()) {
      if (controlWindow.isMinimized()) controlWindow.restore();
      controlWindow.show();
      controlWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    loadPersistedSettings();
    if (shouldRefreshHardwareCalibration) {
      const discovered = await discoverCompanion1Calibration();
      settings = {
        ...settings,
        calibrationSource: discovered.source,
        calibrationDeviceId: discovered.deviceId || discovered.deviceNumber || null,
        calibrationOriginCenter: discovered.originCenter ?? 4.6481875,
        calibrationPlatformCenter: discovered.platformCenter ?? -0.6477275,
        calibration: {
          ...settings.calibration,
          pitch: discovered.pitch,
          slope: discovered.slope,
          center: discovered.center,
        },
      };
      savePersistedSettings();
    }
    settings = {
      ...settings,
      ...resolveDynamicVmdConfig(),
    };

    agyStatus.pluginInstalled = checkAgyPluginInstalled();
    displays = getDisplayInfos({ simulateC1Unplugged: simulatedC1Unplugged });
    syncEffectiveDisplayAndModes();
    savePersistedSettings();
    if (app.isPackaged) {
      // Keep Windows login item in sync with persisted setting (and refresh portable exe path)
      syncLoginItemSettings(settings.launchAtStartup === true);
    }

    // Enable real Windows System Audio Loopback & Microphone Voice Input without prompt popups
    try {
      session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
        const allowed = new Set(['media', 'audioCapture', 'microphone', 'notifications']);
        callback(allowed.has(permission));
      });
      session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
        const allowed = new Set(['media', 'audioCapture', 'microphone', 'notifications']);
        return allowed.has(permission);
      });
      session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
        try {
          const sources = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: { width: 0, height: 0 },
          });
          if (sources.length > 0) {
            callback({ video: sources[0], audio: 'loopback' });
          } else {
            callback({});
          }
        } catch {
          callback({});
        }
      });
    } catch {
      // Ignore if unavailable in older runtime
    }

    eventServer = new LocalEventServer({
      getSnapshot,
      onEventReceived: handleEventPayload,
      onSettingsPatch: (patch) => {
        return applySettingsPatch(patch);
      },
      getWindowState: getHoloWindowState,
      getRendererDiagnostics: async () => {
        if (!holoWindow || holoWindow.isDestroyed() || holoWindow.webContents.isLoading()) {
          return null;
        }
        try {
          let controlPanelDiag: Record<string, unknown> | null = null;
          if (controlWindow && !controlWindow.isDestroyed() && !controlWindow.webContents.isLoading()) {
            try {
              controlPanelDiag = await Promise.race([
                controlWindow.webContents.executeJavaScript(
                  `(() => {
                    const chkPed = document.getElementById('chk-pedestal-visible');
                    const chkAud = document.getElementById('chk-audio-reactive');
                    const chkDn = document.getElementById('chk-daynight');
                    const rowAud = document.getElementById('row-audio-reactive');
                    const hintAud = document.getElementById('hint-audio-reactive');
                    const planPill = document.getElementById('pill-plan-tier');
                    return {
                      toggleRowCount: document.querySelectorAll('.toggle-grid-2 .toggle-row').length,
                      pedestalChecked: chkPed ? Boolean(chkPed.checked) : null,
                      audioReactiveChecked: chkAud ? Boolean(chkAud.checked) : null,
                      audioReactiveDisabled: chkAud ? Boolean(chkAud.disabled) : null,
                      audioReactiveRowDimmed: rowAud ? rowAud.classList.contains('is-disabled') : null,
                      audioReactiveHintText: hintAud ? (hintAud.textContent || '').trim() : null,
                      dayNightChecked: chkDn ? Boolean(chkDn.checked) : null,
                      planPillText: planPill ? (planPill.textContent || '').trim() : null,
                      planPillVisible: planPill ? planPill.style.display !== 'none' : false,
                      planPillIsUltra: planPill ? planPill.classList.contains('tier-ultra') : false,
                    };
                  })()`
                ),
                new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
              ]);
            } catch {
              controlPanelDiag = null;
            }
          }
          const evalPromise = holoWindow.webContents.executeJavaScript(
            `(() => {
              const dbg = window.__kemiDebug;
              if (!dbg) return null;
              return {
                renderer: dbg.getRendererInfo ? dbg.getRendererInfo() : null,
                widgetUi: dbg.getWidgetUiDiagnostics ? dbg.getWidgetUiDiagnostics() : null,
                lighting: dbg.getLightingDiagnostics ? dbg.getLightingDiagnostics() : null,
                spectrum: dbg.getSpectrumDiagnostics ? dbg.getSpectrumDiagnostics() : null,
                musicBar: dbg.getMusicBarDiagnostics ? dbg.getMusicBarDiagnostics() : null,
                contextMenu: dbg.getContextMenuDiagnostics ? dbg.getContextMenuDiagnostics() : null,
                quickAsk: dbg.getQuickAskDiagnostics ? dbg.getQuickAskDiagnostics() : null,
                agyHud: dbg.getAgyHudDiagnostics ? dbg.getAgyHudDiagnostics() : null,
                walkAway: dbg.getWalkAwayDiagnostics ? dbg.getWalkAwayDiagnostics() : null,
                gaze: dbg.getGazeDiagnostics ? dbg.getGazeDiagnostics() : null,
                cursorTrail: dbg.getCursorTrailDiagnostics ? dbg.getCursorTrailDiagnostics() : null,
                mmdBones: dbg.getMmdBoneDiagnostics ? dbg.getMmdBoneDiagnostics() : null,
              };
            })()`
          );
          const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 2200));
          const holoDiag = await Promise.race([evalPromise, timeoutPromise]);
          return holoDiag ? { ...holoDiag, controlPanel: controlPanelDiag } : null;
        } catch {
          return null;
        }
      },
      onQuickAskSend: (payload) => handleQuickAskSend(payload),
      onQuickAskPoll: (convId) => handleQuickAskPoll(convId),
      onTriggerWinVoice: (payload) => handleTriggerWinVoiceTyping(payload),
      onGetAgyHudStatus: () => handleGetAgyHudStatus(),
      onGetAgySessionDetail: (payload) => handleGetAgySessionDetail(payload),
      onAgySessionReply: (payload) => handleAgySessionReply(payload),
      onManageAgySession: (payload) => handleManageAgySession(payload),
      onTestSpectrumTone: async (payload) => {
        if (!holoWindow || holoWindow.isDestroyed()) return null;
        const active = payload.active !== false;
        const tonesJson = Array.isArray(payload.tones) ? JSON.stringify(payload.tones) : 'undefined';
        const audible = Boolean(payload.audible);
        return holoWindow.webContents.executeJavaScript(
          `(() => {
            const dbg = window.__kemiDebug;
            if (!dbg) return null;
            if (${active}) {
              dbg.startTestMultiTone(${tonesJson}, ${audible});
            } else {
              dbg.stopTestMultiTone();
            }
            return dbg.getSpectrumDiagnostics();
          })()`
        );
      },
      onUiOverlayAction: async (payload) => {
        if (!holoWindow || holoWindow.isDestroyed()) return null;
        const jsonArg = JSON.stringify(payload);
        return holoWindow.webContents.executeJavaScript(
          `(async () => {
            const dbg = window.__kemiDebug;
            if (!dbg) return null;
            const act = ${jsonArg};
            if (act.closeContextMenu) dbg.closeContextMenu();
            if (act.agyHud === 'open') await dbg.openAgyHud();
            else if (act.agyHud === 'close') dbg.closeAgyHud();
            else if (act.agyHud === 'toggle') await dbg.toggleAgyHud();
            if (typeof act.openHudSession === 'string' && act.openHudSession.trim() && dbg.openHudSession) {
              await dbg.openHudSession(act.openHudSession.trim());
            } else if (act.closeHudSession && dbg.closeHudSession) {
              dbg.closeHudSession();
            }
            if (typeof act.sendHudSessionReply === 'string' && act.sendHudSessionReply.trim() && dbg.sendHudSessionReply) {
              await dbg.sendHudSessionReply(act.sendHudSessionReply);
            }
            if (act.quickAsk === 'open') dbg.openQuickAskDrawer();
            else if (act.quickAsk === 'close') dbg.closeQuickAskDrawer();
            if (act.quickAskOptions) dbg.setQuickAskOptions(act.quickAskOptions);
            if (typeof act.sendQuickAsk === 'string' && act.sendQuickAsk.trim()) {
              await dbg.sendQuickAsk(act.sendQuickAsk);
            }
            if (act.triggerWinVoice && dbg.triggerWinVoiceTyping) {
              await dbg.triggerWinVoiceTyping(act.voiceTarget === 'session' ? 'session' : 'quick-ask');
            }
            if (act.pointerMove && typeof act.pointerMove.x === 'number' && typeof act.pointerMove.y === 'number') {
              dbg.simulatePointerMove(act.pointerMove.x, act.pointerMove.y, act.pointerMove.source || 'mouse');
            }
            if (Array.isArray(act.pointerSweep)) {
              for (const pt of act.pointerSweep) {
                if (pt && typeof pt.x === 'number' && typeof pt.y === 'number') {
                  dbg.simulatePointerMove(pt.x, pt.y, pt.source || 'mouse');
                }
              }
            }
            if (act.pointerLeave) {
              dbg.simulatePointerLeave();
            }
            return {
              agyHud: dbg.getAgyHudDiagnostics(),
              quickAsk: dbg.getQuickAskDiagnostics(),
              walkAway: dbg.getWalkAwayDiagnostics ? dbg.getWalkAwayDiagnostics() : null,
              gaze: dbg.getGazeDiagnostics ? dbg.getGazeDiagnostics() : null,
              cursorTrail: dbg.getCursorTrailDiagnostics ? dbg.getCursorTrailDiagnostics() : null,
            };
          })()`
        );
      },
      onCaptureHoloScreenshot: async (targetPath) => {
        if (!holoWindow || holoWindow.isDestroyed()) {
          return { ok: false, error: 'Holo window not available' };
        }
        const img = await holoWindow.webContents.capturePage();
        const pngBuf = img.toPNG();
        const size = img.getSize();
        const outFile = targetPath
          ? path.resolve(targetPath)
          : path.join(os.tmpdir(), `kemiholo-capture-${Date.now()}.png`);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, pngBuf);
        return { ok: true, path: outFile, width: size.width, height: size.height };
      },
      onNowPlayingOverride: (override) => setNowPlayingManualOverride(override),
      onTriggerRandomShowcase: async () => {
        if (!holoWindow || holoWindow.isDestroyed()) return null;
        return holoWindow.webContents.executeJavaScript(
          `window.__kemiDebug && window.__kemiDebug.triggerRandomShowcase ? window.__kemiDebug.triggerRandomShowcase() : null`
        );
      },
      onOpenContextMenu: async (x, y) => {
        if (!holoWindow || holoWindow.isDestroyed()) return null;
        return holoWindow.webContents.executeJavaScript(
          `(() => {
            if (!window.__kemiDebug) return null;
            window.__kemiDebug.openContextMenuAt(${Number(x) || 120}, ${Number(y) || 220});
            return window.__kemiDebug.getContextMenuDiagnostics();
          })()`
        );
      },
      onRebindAudioLoopback: async () => {
        if (!holoWindow || holoWindow.isDestroyed()) return null;
        return holoWindow.webContents.executeJavaScript(
          `window.__kemiDebug && window.__kemiDebug.rebindAudioLoopback ? window.__kemiDebug.rebindAudioLoopback('http-api') : null`
        );
      },
      onGetLocalModelPresets: () => discoverLocalModelPresets(),
      onApplyModelPresetOrPath: ({ presetId, filePath }) => {
        if (!eventServer) return { ok: false, message: 'Server not ready' };
        if (presetId === '__builtin_firefly_pmx__') {
          persistedCustomModelFilePath = null;
          const updated = applySettingsPatch({
            customModelUrl: null,
            customModelName: null,
            customModelFormat: null,
          });
          return { ok: true, name: '流萤 3.0', settings: updated };
        }
        if (presetId) {
          if (localPresetPaths.size === 0) discoverLocalModelPresets();
          const entry = localPresetPaths.get(presetId);
          if (!entry || !fs.existsSync(entry.fullPath)) {
            return { ok: false, message: `Preset not found: ${presetId}` };
          }
          const url =
            entry.preset.format === 'pmx'
              ? eventServer.registerModelDirectory(
                  path.dirname(entry.fullPath),
                  path.basename(entry.fullPath)
                ).url
              : eventServer.registerModelFile(entry.fullPath).url;
          persistedCustomModelFilePath = entry.fullPath;
          const updated = applySettingsPatch({
            customModelUrl: url,
            customModelName: entry.preset.label,
            customModelFormat: entry.preset.format,
          });
          return { ok: true, url, name: entry.preset.label, settings: updated };
        }
        if (filePath && fs.existsSync(filePath)) {
          const ext = path.extname(filePath).toLowerCase();
          const format: AvatarFormat = detectAvatarFormatByExt(filePath);
          const importedRecord = registerUserImportedModel(filePath);
          const name = importedRecord.label;
          const url =
            ext === '.pmx' || ext === '.gltf'
              ? eventServer.registerModelDirectory(path.dirname(filePath), path.basename(filePath)).url
              : eventServer.registerModelFile(filePath).url;
          discoverLocalModelPresets();
          persistedCustomModelFilePath = filePath;
          const updated = applySettingsPatch({
            customModelUrl: url,
            customModelName: name,
            customModelFormat: format,
          });
          return { ok: true, url, name, format, settings: updated };
        }
        return { ok: false, message: 'Missing presetId or valid filePath' };
      },
      onSetCustomBackgroundPath: ({ filePath }) => {
        if (!eventServer) return { ok: false, message: 'Server not ready' };
        if (!filePath) {
          persistedCustomBgFilePath = null;
          const updated = applySettingsPatch({
            backgroundMode: 'default',
            customBackgroundUrl: null,
            customBackgroundName: null,
          });
          return { ok: true, mode: 'default', settings: updated };
        }
        if (!fs.existsSync(filePath)) {
          return { ok: false, message: `Background file not found: ${filePath}` };
        }
        const ext = path.extname(filePath).toLowerCase();
        const isVideo = ext === '.mp4' || ext === '.webm' || ext === '.mov';
        const mode: BackgroundMode = isVideo ? 'video' : 'image';
        const { url, name } = eventServer.registerModelFile(filePath);
        persistedCustomBgFilePath = filePath;
        const updated = applySettingsPatch({
          backgroundMode: mode,
          customBackgroundUrl: url,
          customBackgroundName: name,
        });
        return { ok: true, mode, url, name, settings: updated };
      },
      onSnapDisplay: (target) => {
        if (target === 'c1' || target === 'auto') {
          return snapToCompanion1OrKeep2dWidget();
        }
        refreshDisplays(false);
        const found = displays.find((d) => d.id === target);
        if (!found) return { ok: false, message: `找不到显示器 #${target}` };
        snapHoloToDisplay(found);
        return {
          ok: true,
          display: found,
          message: `已切换至 ${formatDisplayShortName(found, displays)}`,
        };
      },
      onSimulateC1Unplug: (unplugged) => simulateCompanion1HotUnplug(unplugged),
    });

    try {
      await eventServer.start();
      // Re-register persisted custom 3D model, motion, and wallpaper onto fresh per-process tokens BEFORE creating windows!
      if (persistedCustomModelFilePath && fs.existsSync(persistedCustomModelFilePath)) {
        const ext = path.extname(persistedCustomModelFilePath).toLowerCase();
        const fmt: AvatarFormat = detectAvatarFormatByExt(persistedCustomModelFilePath);
        const url =
          ext === '.pmx' || ext === '.gltf'
            ? eventServer.registerModelDirectory(
                path.dirname(persistedCustomModelFilePath),
                path.basename(persistedCustomModelFilePath)
              ).url
            : eventServer.registerModelFile(persistedCustomModelFilePath).url;
        settings.customModelUrl = url;
        settings.customModelFormat = fmt;
        if (!settings.customModelName) {
          settings.customModelName = path.basename(persistedCustomModelFilePath, ext);
        }
      }
      if (persistedCustomVrmaFilePath && fs.existsSync(persistedCustomVrmaFilePath)) {
        const regVrma = eventServer.registerModelFile(persistedCustomVrmaFilePath);
        settings.customVrmaUrl = regVrma.url;
        if (!settings.customVrmaName) {
          settings.customVrmaName = regVrma.name;
        }
      }
      if (
        persistedCustomBgFilePath &&
        fs.existsSync(persistedCustomBgFilePath) &&
        (settings.backgroundMode === 'image' || settings.backgroundMode === 'video')
      ) {
        const reg = eventServer.registerModelFile(persistedCustomBgFilePath);
        settings.customBackgroundUrl = reg.url;
        settings.customBackgroundName = reg.name;
      }
    } catch (err) {
      console.error('[KemiHolo] Failed to start local event server on 127.0.0.1:19540:', err);
    }

    registerIpcHandlers();
    createHoloWindow();
    createControlWindow();
    createAppTray();
    startMediaSessionWatcher();
    ensureWinVoiceTypingHelper();
    startLiveSubagentSyncWatcher();
    // Pre-warm Antigravity.exe auto-discovery so the first 🚀 click / Control Panel selector is instant
    setTimeout(() => {
      void discoverOfficialAgyCandidates(true);
    }, 4000);

    screen.on('display-added', () => refreshDisplays(true));
    screen.on('display-removed', () => refreshDisplays(false));
    screen.on('display-metrics-changed', () => refreshDisplays(false));
  });

  app.on('before-quit', async () => {
    isQuitting = true;
    flushPendingWindowPersist();
    stopLiveSubagentSyncWatcher();
    stopMediaSessionWatcher();
    stopWinVoiceTypingHelper();
    await eventServer?.stop();
  });

  app.on('window-all-closed', () => {
    if (isQuitting) {
      app.quit();
    }
  });
}
