import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import dgram from 'node:dgram';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const DEFAULT_DATA_SUBDIR = path.join(__dirname, 'data');
const DATA_DIR = path.resolve(
  process.env.DATA_DIR ||
    (!fs.existsSync(path.join(__dirname, 'hub-auth.json')) &&
    (fs.existsSync(DEFAULT_DATA_SUBDIR) ||
      (process.env.ROLE || '').trim().toLowerCase() === 'hub')
      ? DEFAULT_DATA_SUBDIR
      : __dirname),
);
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch {}
const NODES_FILE = path.join(DATA_DIR, 'nodes.json');
const INBOX_FILE = path.join(DATA_DIR, 'inbox.json');
const PREFS_FILE = path.join(DATA_DIR, 'web-preferences.json');
const HUB_AUTH_FILE = path.join(DATA_DIR, 'hub-auth.json');
const USER_MODELS_DIR = path.join(DATA_DIR, 'user-models');
const WALLPAPER_DIR = path.join(DATA_DIR, 'wallpapers');
const CERTS_DIR = path.resolve(process.env.CERTS_DIR || path.join(DATA_DIR, 'certs'));
const ARCHIVED_SIDECAR_FILE = path.join(DATA_DIR, 'archived-sessions.json');
const DELETED_SIDECAR_FILE = path.join(DATA_DIR, 'deleted-sessions.json');

function loadPersistedIdSetSync(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(parsed)) return new Set(parsed.map((x) => String(x)));
    }
  } catch {}
  return new Set();
}

function savePersistedIdSetSync(filePath, idSet) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(Array.from(idSet).slice(-500), null, 2), 'utf8');
  } catch {}
}

const localArchivedSidecarIds = loadPersistedIdSetSync(ARCHIVED_SIDECAR_FILE);
const localDeletedSidecarIds = loadPersistedIdSetSync(DELETED_SIDECAR_FILE);

const PORT = Number.parseInt(process.env.PORT || '19541', 10) || 19541;
const HOST = (process.env.HOST || '0.0.0.0').trim();
const DEVICE_NAME = (process.env.DEVICE_NAME || os.hostname() || 'AGY-PC').trim();
const ROLE = (process.env.ROLE || 'auto').trim().toLowerCase(); // 'hub' | 'agent' | 'auto'
const ENABLE_TLS = process.env.ENABLE_TLS !== undefined
  ? process.env.ENABLE_TLS !== '0'
  : ROLE !== 'agent';

const KEMI_BASE_URL = (process.env.KEMI_BASE_URL || 'http://127.0.0.1:19540').replace(/\/+$/, '');
const KEMI_EVENT_URL = process.env.KEMI_EVENT_URL || `${KEMI_BASE_URL}/event`;

// Cluster / Zero-Port-Scan Discovery configuration
const CLUSTER_TOKEN = (process.env.CLUSTER_TOKEN || '').trim();
const HUB_URLS = (process.env.HUB_URL || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const DISCOVERY_ENABLED = process.env.DISCOVERY !== '0';
const DISCOVERY_UDP_PORT = Number.parseInt(process.env.DISCOVERY_UDP_PORT || String(PORT), 10) || PORT;

const NODE_UID = (process.env.NODE_UID || '').trim()
  || `node_${crypto.createHash('sha256').update(`${os.hostname()}:${PORT}`).digest('hex').slice(0, 12)}`;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const IS_LOOPBACK_HOST = LOOPBACK_HOSTS.has(HOST.toLowerCase());
const ALLOW_NO_PIN = process.env.ALLOW_NO_PIN === '1' || process.env.ALLOW_NO_PIN === 'true';
const CUSTOM_PIN_RE = /^[\x21-\x7E]{4,64}$/;

function loadPersistedHubPinSync() {
  try {
    if (fs.existsSync(HUB_AUTH_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(HUB_AUTH_FILE, 'utf8'));
      if (typeof parsed?.pin === 'string' && CUSTOM_PIN_RE.test(parsed.pin.trim())) {
        return parsed.pin.trim();
      }
    }
  } catch {}
  return '';
}

const PERSISTED_PIN = loadPersistedHubPinSync();
const CONFIGURED_PIN = (PERSISTED_PIN || process.env.REMOTE_PIN || process.env.PIN || '').trim();
const PIN_DEFAULT_SEEDED = !CONFIGURED_PIN && !IS_LOOPBACK_HOST && !ALLOW_NO_PIN;
let currentRemotePin = CONFIGURED_PIN || (PIN_DEFAULT_SEEDED ? '123456' : '');

const APP_DATA_DIR = process.env.ANTIGRAVITY_APP_DATA_DIR
  || path.join(os.homedir(), '.gemini', 'antigravity');
const CLI_APP_DATA_DIR = process.env.ANTIGRAVITY_CLI_APP_DATA_DIR
  || path.join(os.homedir(), '.gemini', 'antigravity-cli');
const APP_DATA_DIRS = Array.from(
  new Set([APP_DATA_DIR, CLI_APP_DATA_DIR].map((d) => path.resolve(d))),
);
const BRAIN_DIR = path.resolve(process.env.BRAIN_DIR || path.join(APP_DATA_DIR, 'brain'));
const BRAIN_DIRS = Array.from(
  new Set([BRAIN_DIR, ...APP_DATA_DIRS.map((d) => path.resolve(d, 'brain'))]),
);
const DAEMON_DIR = path.resolve(path.join(APP_DATA_DIR, 'daemon'));
const DAEMON_DIRS = Array.from(
  new Set([DAEMON_DIR, ...APP_DATA_DIRS.map((d) => path.resolve(d, 'daemon'))]),
);

let cachedAgyCliBin = undefined;
function resolveAgyCliBinary() {
  if (cachedAgyCliBin !== undefined) return cachedAgyCliBin;
  const candidates = [
    (process.env.AGY_BIN || '').trim(),
    '/usr/local/bin/agy',
    '/usr/bin/agy',
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    path.join(CLI_APP_DATA_DIR, 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy'),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        cachedAgyCliBin = c;
        return cachedAgyCliBin;
      }
    } catch {}
  }
  try {
    const out = execFileSync(
      process.platform === 'win32' ? 'where.exe' : 'which',
      ['agy'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 },
    )
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (out && fs.existsSync(out)) {
      cachedAgyCliBin = out;
      return cachedAgyCliBin;
    }
  } catch {}
  cachedAgyCliBin = null;
  return null;
}

const CONVERSATION_ID_RE = /^[0-9a-f-]{36}$/i;
const VALID_HOLO_STATES = new Set(['idle', 'thinking', 'working', 'subagents', 'waiting_input', 'error', 'celebrate']);
const PIN_RATE_WINDOW_MS = 5 * 60 * 1000;
const PIN_MAX_FAILURES = 10;
const failedPinAttempts = new Map();
const failedAdminPinAttempts = new Map();

// Live auto-discovered peer nodes: Map<nodeUid, DiscoveredNode>
const discoveredNodes = new Map();
// Pending commands for one-way NAT tunnel nodes: Map<nodeUid, Command[]>
const pendingCommandQueues = new Map();
// In-flight waiters for command execution acks: Map<commandId, (result) => void>
const pendingCommandWaiters = new Map();

// Live AGY Hook granular states: Map<conversationId, LiveActivity>
const liveHookStates = new Map();
const hubMainDelegatedTurns = new Map();
let latestNodeHookActivity = null;
let runtimeLsOverride = null;
let tlsMuxActive = false;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.spa': 'image/png',
  '.sph': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.vrma': 'model/gltf-binary',
  '.vrm': 'model/gltf-binary',
  '.glb': 'model/gltf-binary',
  '.pmx': 'application/octet-stream',
  '.pmd': 'application/octet-stream',
  '.vmd': 'application/octet-stream',
  '.tga': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
};

const MODEL_IMAGE_FALLBACK_EXTS = new Set([
  '.bmp',
  '.png',
  '.jpg',
  '.jpeg',
  '.spa',
  '.sph',
  '.tga',
  '.webp',
]);

function crc32Buf(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32Buf(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const ONE_BY_ONE_WHITE_PNG = (() => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(Buffer.from([0, 255, 255, 255, 255]));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
})();

const CURATED_WEB_MODELS_META = {
  'firefly-3-0': {
    order: 1,
    name: '流萤 3.0',
    fullName: '流萤 3.0 (Firefly)',
    personaName: '流萤',
    tag: '★ 默认高精模 · 星穹铁道',
    accent: '#34d399',
  },
  'default-firefly-pmx': {
    order: 1,
    name: '流萤 3.0',
    fullName: '流萤 3.0 (Firefly)',
    personaName: '流萤',
    tag: '★ 默认高精模 · 星穹铁道',
    accent: '#34d399',
  },
  kokomi: {
    order: 2,
    name: '珊瑚宫心海',
    fullName: '珊瑚宫心海 (Kokomi)',
    personaName: '珊瑚宫心海',
    tag: '★ 海祇岛现人神巫女 · 原神',
    accent: '#38bdf8',
  },
  furina: {
    order: 3,
    name: '小礼帽 芙宁娜',
    fullName: '小礼帽 芙宁娜 1.0',
    personaName: '芙宁娜',
    tag: '★ 枫丹水神大明星 · 原神',
    accent: '#60a5fa',
  },
  reine: {
    order: 4,
    name: '兰音Reine',
    fullName: '兰音Reine · 蝴蝶晚礼服',
    personaName: '兰音Reine',
    tag: '★ 虚拟歌姬 · 华丽蝴蝶晚礼服',
    accent: '#c084fc',
  },
  nahida: {
    order: 5,
    name: '纳西妲',
    fullName: '纳西妲 (Nahida)',
    personaName: '纳西妲',
    tag: '★ 须弥小吉祥草王 · 原神',
    accent: '#a3e635',
  },
  keqing: {
    order: 6,
    name: '刻晴',
    fullName: '刻晴 (Keqing)',
    personaName: '刻晴',
    tag: '★ 璃月七星玉衡星 · 原神',
    accent: '#a78bfa',
  },
  'yae-miko': {
    order: 7,
    name: '八重神子',
    fullName: '八重神子 (Yae Miko)',
    personaName: '八重神子',
    accent: '#f472b6',
    tag: '★ 鸣神大社宫司 · 原神',
  },
  nilou: {
    order: 8,
    name: '妮露',
    fullName: '妮露 (Nilou)',
    personaName: '妮露',
    tag: '★ 祖拜尔剧场之星 · 原神',
    accent: '#22d3ee',
  },
};

const DEFAULT_WEB_PREFERENCES = {
  prefsSchemaVersion: 3,
  selectedModelSlug: 'firefly-3-0',
  hiddenModelSlugs: [],
  characterVisible: true,
  pedestalVisible: true,
  spectrumEnabled: true,
  dioramaEnabled: true,
  lightingPreset: 'hsr-figurine',
  shadingMode: 'soft',
  sceneBrightness: 0.76,
  characterScale: 1.12,
  characterOffsetY: 0.0,
  backgroundMode: 'default',
  backgroundColor: '#070b19',
  backgroundGradientEnd: '#161b33',
  customWallpaperUrl: null,
  quickAskFamily: 'helium',
  quickAskEffort: 'medium',
  quickAskUseRoleCard: true,
  hudClickAction: 'walk_away',
  hudWalkDelaySec: 0.75,
  cursorTrailMode: 'fluorescence',
  cursorTrailColor: '#4fd1c5',
  updatedAt: null,
};

function clampWebWalkDelaySec(val, fallback = 0.75) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(5.0, Math.max(0.25, Number((Math.round(num * 20) / 20).toFixed(2))));
}

function clampWebCharacterOffsetY(val, fallback = 0.0) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(0.75, Math.max(-0.65, Number((Math.round(num * 50) / 50).toFixed(2))));
}

let cachedWebPrefs = null;

async function loadWebPreferences() {
  if (cachedWebPrefs) return cachedWebPrefs;
  try {
    const raw = await fsp.readFile(PREFS_FILE, 'utf8');
    const parsed = JSON.parse(raw) || {};
    const ver = Number(parsed.prefsSchemaVersion) || 0;
    let migrated = false;
    if (ver < 2) {
      const sc = Number(parsed.characterScale);
      if (!Number.isFinite(sc) || (sc >= 1.26 && sc <= 1.38)) {
        parsed.characterScale = 1.12;
      }
      migrated = true;
    }
    if (ver < 3) {
      if (parsed.hudWalkDelaySec === undefined || Number(parsed.hudWalkDelaySec) === 3) {
        parsed.hudWalkDelaySec = 0.75;
      } else {
        parsed.hudWalkDelaySec = clampWebWalkDelaySec(parsed.hudWalkDelaySec, 0.75);
      }
      parsed.prefsSchemaVersion = 3;
      migrated = true;
    } else {
      parsed.hudWalkDelaySec = clampWebWalkDelaySec(parsed.hudWalkDelaySec, 0.75);
    }
    if (parsed.characterOffsetY !== undefined) {
      parsed.characterOffsetY = clampWebCharacterOffsetY(parsed.characterOffsetY, 0.0);
    }
    if (typeof parsed.pedestalVisible !== 'boolean') {
      parsed.pedestalVisible = true;
    }
    if (typeof parsed.characterVisible !== 'boolean') {
      parsed.characterVisible = true;
    }
    cachedWebPrefs = { ...DEFAULT_WEB_PREFERENCES, ...parsed };
    if (migrated) {
      await fsp.writeFile(PREFS_FILE, JSON.stringify(cachedWebPrefs, null, 2), 'utf8').catch(() => {});
    }
    return cachedWebPrefs;
  } catch {
    cachedWebPrefs = { ...DEFAULT_WEB_PREFERENCES };
    return cachedWebPrefs;
  }
}

async function saveWebPreferences(patch = {}) {
  const prev = await loadWebPreferences();
  const allowedKeys = Object.keys(DEFAULT_WEB_PREFERENCES);
  const next = { ...prev };
  for (const k of allowedKeys) {
    if (patch[k] !== undefined && k !== 'updatedAt') {
      if (k === 'hudWalkDelaySec') {
        next[k] = clampWebWalkDelaySec(patch[k], prev.hudWalkDelaySec ?? 0.75);
      } else if (k === 'characterOffsetY') {
        next[k] = clampWebCharacterOffsetY(patch[k], prev.characterOffsetY ?? 0.0);
      } else if (
        k === 'pedestalVisible' ||
        k === 'characterVisible' ||
        k === 'spectrumEnabled' ||
        k === 'dioramaEnabled' ||
        k === 'quickAskUseRoleCard'
      ) {
        if (typeof patch[k] === 'boolean') {
          next[k] = patch[k];
        }
      } else {
        next[k] = patch[k];
      }
    }
  }
  if (!Array.isArray(next.hiddenModelSlugs)) next.hiddenModelSlugs = [];
  next.updatedAt = new Date().toISOString();
  cachedWebPrefs = next;
  await fsp.mkdir(path.dirname(PREFS_FILE), { recursive: true });
  await fsp.writeFile(PREFS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

async function scanModelSubfolders(rootDir, urlPrefix, isUserUploaded = false) {
  const out = [];
  try {
    const dirs = await fsp.readdir(rootDir, { withFileTypes: true });
    for (const ent of dirs) {
      if (!ent.isDirectory()) continue;
      const slug = ent.name;
      const dirPath = path.join(rootDir, slug);
      let files = [];
      try {
        files = await fsp.readdir(dirPath);
      } catch {
        continue;
      }
      const modelFile = files.find((f) => /\.(pmx|vrm)$/i.test(f));
      if (!modelFile) continue;
      const ext = path.extname(modelFile).toLowerCase();
      const format = ext === '.vrm' ? 'vrm' : 'pmx';
      const baseName = path.basename(modelFile, ext);
      let customMeta = null;
      if (files.includes('meta.json')) {
        try {
          customMeta = JSON.parse(await fsp.readFile(path.join(dirPath, 'meta.json'), 'utf8'));
        } catch {}
      }
      const meta = CURATED_WEB_MODELS_META[slug] || {
        order: isUserUploaded ? 2 : 50,
        name: customMeta?.name || baseName,
        fullName: customMeta?.fullName || baseName,
        personaName: customMeta?.personaName || baseName,
        tag:
          customMeta?.tag ||
          (isUserUploaded
            ? `★ 用户上传 ${format.toUpperCase()} 模型 (.${format})`
            : format === 'vrm'
              ? '3D VRM 角色 (.vrm)'
              : '高精 MMD 角色 (.pmx)'),
        accent: format === 'vrm' ? '#ec4899' : '#38bdf8',
      };
      const modelUrl = `${urlPrefix}/${encodeURIComponent(slug)}/${encodeURIComponent(modelFile)}`;
      out.push({
        slug,
        order: meta.order,
        name: meta.name,
        fullName: meta.fullName,
        personaName: meta.personaName,
        tag: meta.tag,
        accent: meta.accent,
        format,
        isUserUploaded,
        modelFile,
        modelUrl,
        pmxFile: modelFile,
        pmxUrl: modelUrl,
      });
    }
  } catch {}
  return out;
}

async function discoverHostedWebModels() {
  const [publicModels, bundleFallbackModels, userModels] = await Promise.all([
    scanModelSubfolders(path.join(PUBLIC_DIR, 'models'), '/models', false),
    scanModelSubfolders(path.join(PUBLIC_DIR, 'holo-bundle', 'models'), '/holo-bundle/models', false),
    scanModelSubfolders(USER_MODELS_DIR, '/user-models', true),
  ]);

  const bySlug = new Map();
  for (const m of publicModels) bySlug.set(m.slug, m);
  // If public/models has neither firefly-3-0 nor default-firefly-pmx (fresh Git clone), include bundled Firefly 3.0!
  if (!bySlug.has('firefly-3-0') && !bySlug.has('default-firefly-pmx')) {
    for (const m of bundleFallbackModels) {
      const normalizedSlug = m.slug === 'default-firefly-pmx' ? 'firefly-3-0' : m.slug;
      bySlug.set(normalizedSlug, { ...m, slug: normalizedSlug });
    }
  }
  for (const m of userModels) {
    bySlug.set(m.slug, m);
  }

  const results = Array.from(bySlug.values());
  const hasFireflySlug = results.some((m) => m.slug === 'firefly-3-0');
  const filtered = hasFireflySlug
    ? results.filter((m) => m.slug !== 'default-firefly-pmx')
    : results;
  filtered.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'zh-CN'));
  return filtered;
}

// ============================================================================
// Network, HTTP/HTTPS Client (Self-Signed TLS Safe & Proxy-Free) & Security
// ============================================================================

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const addrs = [];
  for (const [iface, infos] of Object.entries(nets)) {
    if (!infos) continue;
    for (const info of infos) {
      if (info.family === 'IPv4' && !info.internal) {
        addrs.push({
          interface: iface,
          address: info.address,
          netmask: info.netmask || '255.255.255.0',
          cidr: info.cidr || `${info.address}/24`,
        });
      }
    }
  }
  return addrs;
}

function getDirectedBroadcastAddresses() {
  const targets = new Set(['255.255.255.255']);
  for (const item of getLanAddresses()) {
    const ipParts = item.address.split('.').map(Number);
    const maskParts = (item.netmask || '255.255.255.0').split('.').map(Number);
    if (ipParts.length === 4 && maskParts.length === 4) {
      const bcast = ipParts.map((octet, idx) => (octet | (~maskParts[idx] & 255))).join('.');
      if (bcast !== item.address) targets.add(bcast);
    }
  }
  return Array.from(targets);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function checkClusterTokenAuth(req) {
  if (!CLUSTER_TOKEN) return false;
  const headerToken = req.headers['x-cluster-token'];
  const provided = Array.isArray(headerToken) ? headerToken[0] : (headerToken || '');
  if (!provided) return false;
  return safeEqual(provided.trim(), CLUSTER_TOKEN);
}

function checkPinAuth(req) {
  if (checkClusterTokenAuth(req)) return true;
  if (!currentRemotePin) return true;
  const headerPin = req.headers['x-remote-pin'];
  const provided = Array.isArray(headerPin) ? headerPin[0] : (headerPin || '');
  if (!provided) return false;
  return safeEqual(provided.trim(), currentRemotePin);
}

function normalizeRemoteIp(rawIp) {
  const ip = String(rawIp || '').trim();
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

function getClientIp(req) {
  return normalizeRemoteIp(req.socket?.remoteAddress || 'unknown');
}

function isTrustedLocalLoopbackCli(req) {
  if (req.headers.origin) return false; // Never bypass PIN for browser requests carrying Origin
  const ip = getClientIp(req);
  return ip === '127.0.0.1' || ip === '::1';
}

function checkRateLimit(ip, attemptMap = failedPinAttempts) {
  const entry = attemptMap.get(ip);
  if (!entry) return { limited: false };
  const now = Date.now();
  if (now >= entry.resetAt) {
    attemptMap.delete(ip);
    return { limited: false };
  }
  if (entry.count >= PIN_MAX_FAILURES) {
    return {
      limited: true,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { limited: false };
}

function recordPinFailure(ip, attemptMap = failedPinAttempts) {
  const now = Date.now();
  const existing = attemptMap.get(ip);
  if (!existing || now >= existing.resetAt) {
    const next = { count: 1, resetAt: now + PIN_RATE_WINDOW_MS };
    attemptMap.set(ip, next);
    return next;
  }
  existing.count += 1;
  return existing;
}

function isSameOriginRequest(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = (req.headers.host || '').trim().toLowerCase();
  if (!host) return false;
  try {
    const originHost = new URL(String(origin)).host.toLowerCase();
    return originHost === host;
  } catch {
    return false;
  }
}

function isValidConversationId(id) {
  if (typeof id !== 'string' || !CONVERSATION_ID_RE.test(id)) return false;
  if (id.includes('..')) return false;
  return BRAIN_DIRS.every((dir) => path.resolve(dir, id).startsWith(dir + path.sep));
}

function resolveBrainConversationDir(id) {
  if (!isValidConversationId(id)) return null;
  for (const dir of BRAIN_DIRS) {
    const candidate = path.resolve(dir, id);
    if (!candidate.startsWith(dir + path.sep)) continue;
    if (fs.existsSync(path.join(candidate, '.system_generated', 'logs', 'transcript.jsonl'))) {
      return candidate;
    }
  }
  for (const dir of BRAIN_DIRS) {
    const candidate = path.resolve(dir, id);
    if (candidate.startsWith(dir + path.sep) && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.resolve(BRAIN_DIRS[0], id);
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

async function readRawBody(req, maxBytes = 85 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        req.resume();
        const err = new Error('上传文件体积超出限制 (最大 85MB)');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        req.resume();
        const err = new Error('Request body too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

// Direct http/https request helper (bypasses system HTTP_PROXY for LAN & accepts self-signed cluster TLS)
function fetchJsonWithTimeout(urlStr, options = {}, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const bodyBuf = options.body !== undefined
      ? (Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body), 'utf8'))
      : null;

    const headers = { ...(options.headers || {}) };
    if (bodyBuf && headers['Content-Length'] === undefined) {
      headers['Content-Length'] = bodyBuf.length;
    }

    const reqOpts = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: options.method || 'GET',
      headers,
      ...(isHttps ? { rejectUnauthorized: false } : {}),
    };

    let settled = false;
    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const text = Buffer.concat(chunks).toString('utf8');
        let data = {};
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          data = { raw: text };
        }
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode || 0,
          data,
        });
      });
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error('Request timed out');
      err.name = 'AbortError';
      req.destroy();
      reject(err);
    }, timeoutMs);

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

// ============================================================================
// 3-Way Linkage: KemiHolo.exe (127.0.0.1:19540) + Live AGY Hook Activity
// ============================================================================

let cachedHoloStatus = { holoOnline: false, holoState: null, checkedAt: 0 };

async function getKemiHoloStatus(force = false) {
  const now = Date.now();
  if (!force && now - cachedHoloStatus.checkedAt < 4000) {
    return cachedHoloStatus;
  }
  try {
    const res = await fetchJsonWithTimeout(`${KEMI_BASE_URL}/health`, {}, 550);
    if (res.ok) {
      let holoState = res.data?.state || res.data?.currentState || null;
      if (!holoState) {
        try {
          const stRes = await fetchJsonWithTimeout(`${KEMI_BASE_URL}/state`, {}, 450);
          if (stRes.ok) holoState = stRes.data?.state || stRes.data?.currentState || 'idle';
        } catch {}
      }
      cachedHoloStatus = { holoOnline: true, holoState: holoState || 'idle', checkedAt: now };
      return cachedHoloStatus;
    }
  } catch {}
  cachedHoloStatus = { holoOnline: false, holoState: null, checkedAt: now };
  return cachedHoloStatus;
}

async function notifyKemiHolo(payload) {
  try {
    const res = await fetchJsonWithTimeout(KEMI_EVENT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }, 800);
    if (res.ok) {
      cachedHoloStatus = {
        holoOnline: true,
        holoState: payload.state || cachedHoloStatus.holoState || 'idle',
        checkedAt: Date.now(),
      };
    }
    return res.ok;
  } catch {
    return false;
  }
}

function formatHookActivityLabel(state, toolName, subagentCount, message) {
  const custom = cleanSnippet(message || '', 36);
  switch (state) {
    case 'thinking':
      return { icon: '🧠', label: custom || '思考规划中' };
    case 'working':
      return { icon: '🛠️', label: toolName ? `执行 ${toolName}` : (custom || '调用工具中') };
    case 'subagents':
      return { icon: '🐝', label: subagentCount ? `${subagentCount} 个子代理协作` : (custom || '多代理并行中') };
    case 'waiting_input':
      return { icon: '❓', label: custom || '等待你确认!' };
    case 'error':
      return { icon: '⚠️', label: custom || '执行异常' };
    case 'celebrate':
      return { icon: '✨', label: custom || '任务已完成' };
    default:
      return { icon: '😌', label: custom || '空闲待机' };
  }
}

function getFreshActivity(activity) {
  if (!activity) return null;
  const ageMs = Date.now() - activity.updatedAtMs;
  const ttlMs = activity.state === 'waiting_input' || activity.state === 'error'
    ? 15 * 60 * 1000
    : (activity.state === 'celebrate' ? 5500 : 120 * 1000);
  if (ageMs > ttlMs) return null;
  if (activity.state === 'idle') return null;
  return {
    state: activity.state,
    icon: activity.icon,
    label: activity.label,
    toolName: activity.toolName || '',
    subagentCount: Number(activity.subagentCount) || 0,
    hookEventName: activity.hookEventName || '',
    updatedAt: activity.updatedAt,
  };
}

function recordHookActivity(body) {
  const actorRole = body.actorRole === 'subagent' ? 'subagent' : 'main';
  const rawState = String(body.state || 'working').trim().toLowerCase();
  let state = VALID_HOLO_STATES.has(rawState) ? rawState : 'working';
  const toolName = String(body.toolName || '').trim().slice(0, 48);
  let subagentCount = Number(body.subagentCount) || 0;
  const hookEventName = String(body.hookEventName || body.event || '').trim().slice(0, 40);
  const convId = String(body.conversationId || '').trim();
  const rootConvId = String(body.rootConversationId || '').trim();
  if (toolName === 'update_focus' || toolName === 'update_steps') {
    return (
      (convId && liveHookStates.get(convId)) ||
      (rootConvId && liveHookStates.get(rootConvId)) ||
      latestNodeHookActivity
    );
  }
  const nowMs = Date.now();
  const prevEntry =
    (convId && liveHookStates.get(convId)) ||
    (rootConvId && liveHookStates.get(rootConvId)) ||
    null;
  if (actorRole === 'main' && prevEntry) {
    if (
      (hookEventName === 'PostToolUse' && toolName === 'ask_question') ||
      hookEventName === 'PreInvocation' ||
      hookEventName === 'Stop'
    ) {
      prevEntry.waitingEnteredAtMs = 0;
    } else if (
      prevEntry.state === 'waiting_input' &&
      nowMs - (prevEntry.waitingEnteredAtMs || prevEntry.updatedAtMs || 0) < 2500 &&
      (hookEventName === 'PreToolUse' || hookEventName === 'PostToolUse') &&
      toolName !== 'ask_question' &&
      (state === 'thinking' || state === 'working')
    ) {
      return prevEntry;
    }
  }
  if (actorRole === 'main' && convId) {
    if (hookEventName === 'PreInvocation') {
      hubMainDelegatedTurns.delete(convId);
    } else if (
      body.delegatedToSubagent === true ||
      toolName === 'invoke_subagent' ||
      toolName === 'send_message' ||
      toolName === 'run_workflow'
    ) {
      hubMainDelegatedTurns.set(convId, Date.now());
    }
  }
  let rawMessage = body.message;
  if (actorRole === 'main' && state === 'celebrate') {
    const delTs = convId ? hubMainDelegatedTurns.get(convId) || 0 : 0;
    if (
      body.handoffToSubagents === true ||
      (delTs > 0 && Date.now() - delTs <= 120_000) ||
      subagentCount > 0
    ) {
      state = 'subagents';
      subagentCount = Math.max(1, subagentCount);
      rawMessage = '主会话已完成交接，子智能体继续执行中…';
    }
    if (convId) hubMainDelegatedTurns.delete(convId);
  }
  const { icon, label } = formatHookActivityLabel(state, toolName, subagentCount, rawMessage);

  const entry = {
    conversationId: convId,
    rootConversationId: rootConvId,
    state,
    icon: String(body.icon || icon).slice(0, 8),
    label,
    toolName,
    subagentCount,
    hookEventName,
    waitingEnteredAtMs:
      state === 'waiting_input'
        ? prevEntry?.state === 'waiting_input' && prevEntry.waitingEnteredAtMs
          ? prevEntry.waitingEnteredAtMs
          : nowMs
        : 0,
    updatedAtMs: nowMs,
    updatedAt: new Date(nowMs).toISOString(),
  };

  if (convId) liveHookStates.set(convId, entry);
  if (rootConvId) liveHookStates.set(rootConvId, entry);
  latestNodeHookActivity = entry;

  // Prune old hook entries
  if (liveHookStates.size > 100) {
    for (const [k, v] of liveHookStates.entries()) {
      if (Date.now() - v.updatedAtMs > 20 * 60 * 1000) liveHookStates.delete(k);
    }
  }
  return entry;
}

// ============================================================================
// Live Antigravity Process & Daemon Port Auto-Discovery
// ============================================================================

let cachedLsConfig = null;
let cachedLsCheckedAt = 0;

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

async function probeLsEndpoint(address, csrfToken, timeoutMs = 1200) {
  if (!address || !csrfToken) return false;
  try {
    const res = await fetchJsonWithTimeout(
      `http://${address}/product.v1.ConversationService/ListConversations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrfToken,
          'x-codeium-csrf-token': csrfToken,
        },
        body: JSON.stringify({ pageSize: 1 }),
      },
      timeoutMs,
    );
    return res.ok;
  } catch {
    return false;
  }
}

async function discoverLocalLsConfig(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedLsConfig && now - cachedLsCheckedAt < 18_000) {
    if (!cachedLsConfig.pid || isPidAlive(cachedLsConfig.pid)) {
      return cachedLsConfig;
    }
  }

  const defaultProjectId = (runtimeLsOverride?.projectId || process.env.ANTIGRAVITY_PROJECT_ID || '').trim();

  // 0. Try hot-refreshed credentials from /agy-online (`POST /api/refresh-ls`)
  if (runtimeLsOverride?.address && runtimeLsOverride?.csrfToken) {
    if (await probeLsEndpoint(runtimeLsOverride.address, runtimeLsOverride.csrfToken, 1000)) {
      cachedLsConfig = {
        available: true,
        address: runtimeLsOverride.address,
        csrfToken: runtimeLsOverride.csrfToken,
        projectId: defaultProjectId,
        pid: 0,
        source: 'plugin_refresh',
      };
      cachedLsCheckedAt = now;
      return cachedLsConfig;
    }
  }

  // 1. Try inherited environment variables
  const envAddr = (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const envCsrf = (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (envAddr && envCsrf && await probeLsEndpoint(envAddr, envCsrf, 1000)) {
    cachedLsConfig = {
      available: true,
      address: envAddr,
      csrfToken: envCsrf,
      projectId: defaultProjectId,
      pid: 0,
      source: 'env',
    };
    cachedLsCheckedAt = now;
    return cachedLsConfig;
  }

  // 2. Auto-discover from ~/.gemini/antigravity/daemon/{hub_*.json} AND ~/.gemini/antigravity-cli/daemon/{cli-server.json,hub_*.json}
  const scanDaemonJsonCandidates = async () => {
    const hubFiles = [];
    for (const dDir of DAEMON_DIRS) {
      let files = [];
      try {
        files = await fsp.readdir(dDir);
      } catch {
        continue;
      }
      for (const f of files) {
        if (!f.endsWith('.json')) continue;
        if (!f.startsWith('hub_') && f !== 'cli-server.json') continue;
        const fp = path.join(dDir, f);
        try {
          const st = await fsp.stat(fp);
          hubFiles.push({ fp, mtimeMs: st.mtimeMs, isCli: f === 'cli-server.json' });
        } catch {}
      }
    }
    hubFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const item of hubFiles.slice(0, 10)) {
      try {
        const raw = await fsp.readFile(item.fp, 'utf8');
        const info = JSON.parse(raw);
        const lsPort = Number(info.httpPort || info.port) || 0;
        if (!lsPort || !info.csrfToken) continue;
        if (info.pid && !isPidAlive(info.pid)) continue;
        const candidateAddr = `127.0.0.1:${lsPort}`;
        if (await probeLsEndpoint(candidateAddr, info.csrfToken, 1000)) {
          return {
            available: true,
            address: candidateAddr,
            csrfToken: String(info.csrfToken),
            projectId: defaultProjectId,
            pid: Number(info.pid) || 0,
            lsVersion: info.lsVersion || info.version || '',
            source: item.isCli ? 'cli_daemon_json' : 'daemon_json',
          };
        }
      } catch {}
    }
    return null;
  };

  try {
    const foundDaemon = await scanDaemonJsonCandidates();
    if (foundDaemon) {
      cachedLsConfig = foundDaemon;
      cachedLsCheckedAt = now;
      return cachedLsConfig;
    }
  } catch {}

  // 3. Linux /proc + ss fallback for running language_server / agy server processes
  if (process.platform === 'linux') {
    try {
      const procEntries = await fsp.readdir('/proc');
      for (const ent of procEntries) {
        if (!/^\d+$/.test(ent)) continue;
        let cmdline = '';
        try {
          cmdline = (await fsp.readFile(`/proc/${ent}/cmdline`, 'utf8')).replace(/\0/g, ' ');
        } catch {
          continue;
        }
        if (!cmdline.includes('language_server') && !cmdline.includes('csrf_token')) continue;
        const csrfMatch = /--csrf_token[=\s]+([0-9a-fA-F-]{16,64})/.exec(cmdline);
        if (!csrfMatch) continue;
        const csrf = csrfMatch[1];
        let ssOut = '';
        try {
          ssOut = execFileSync('ss', ['-tlnp'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 1200,
          });
        } catch {}
        const portMatches = Array.from(
          ssOut.matchAll(new RegExp(`127\\.0\\.0\\.1:(\\d+)[^\\n]*pid=${ent}\\b`, 'g'))
        );
        for (const pm of portMatches) {
          const addr = `127.0.0.1:${pm[1]}`;
          if (await probeLsEndpoint(addr, csrf, 900)) {
            cachedLsConfig = {
              available: true,
              address: addr,
              csrfToken: csrf,
              projectId: defaultProjectId,
              pid: Number(ent),
              source: 'linux_proc_ss',
            };
            cachedLsCheckedAt = now;
            return cachedLsConfig;
          }
        }
      }
    } catch {}
  }

  // 4. Auto-start shared Antigravity CLI server (`agy server start`) if `agy` binary exists and server is stopped
  const agyBin = resolveAgyCliBinary();
  if (agyBin && (!discoverLocalLsConfig._lastCliStartAttempt || now - discoverLocalLsConfig._lastCliStartAttempt > 30_000)) {
    discoverLocalLsConfig._lastCliStartAttempt = now;
    try {
      execFileSync(agyBin, ['server', 'start'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 4500,
      });
      const startedDaemon = await scanDaemonJsonCandidates();
      if (startedDaemon) {
        cachedLsConfig = startedDaemon;
        cachedLsCheckedAt = Date.now();
        return cachedLsConfig;
      }
    } catch {}
  }

  cachedLsConfig = {
    available: false,
    address: '',
    csrfToken: '',
    projectId: defaultProjectId,
    pid: 0,
    source: 'none',
  };
  cachedLsCheckedAt = now;
  return cachedLsConfig;
}

async function callLsRpc(rpcPath, body = {}, timeoutMs = 4000) {
  let ls = await discoverLocalLsConfig(false);
  if (!ls.available) {
    return { ok: false, reason: 'ls_unavailable' };
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const endpoint = `http://${ls.address}${rpcPath}`;
    try {
      const res = await fetchJsonWithTimeout(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': ls.csrfToken,
          'x-codeium-csrf-token': ls.csrfToken,
        },
        body: JSON.stringify(body),
      }, timeoutMs);
      if (res.ok) {
        return { ok: true, data: res.data, lsSource: ls.source };
      }
      if (attempt === 0 && (res.status === 401 || res.status === 403 || res.status >= 500)) {
        ls = await discoverLocalLsConfig(true);
        if (!ls.available) return { ok: false, reason: `http_${res.status}`, error: res.data };
        continue;
      }
      return { ok: false, reason: `http_${res.status}`, error: res.data };
    } catch (err) {
      if (attempt === 0) {
        ls = await discoverLocalLsConfig(true);
        if (!ls.available) return { ok: false, reason: 'unreachable', error: err.message };
        continue;
      }
      return { ok: false, reason: 'unreachable', error: err.message };
    }
  }
  return { ok: false, reason: 'unreachable' };
}

async function callConversationService(method, body = {}, timeoutMs = 3500) {
  return callLsRpc(`/product.v1.ConversationService/${method}`, body, timeoutMs);
}

async function sendReplyToConversation(conversationId, text, timeoutMs = 6500) {
  return callLsRpc(
    '/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
    {
      cascadeId: conversationId,
      items: [{ text }],
    },
    timeoutMs,
  );
}

async function getLocalAgyPresence(forceHolo = false) {
  const [ls, holo] = await Promise.all([
    discoverLocalLsConfig(false),
    ROLE === 'hub' ? Promise.resolve({ holoOnline: false, holoState: null }) : getKemiHoloStatus(forceHolo),
  ]);
  const agyCliBin = resolveAgyCliBinary();
  const hasAnyBrainDir = BRAIN_DIRS.some((d) => fs.existsSync(d));
  const hasAnyAppData = APP_DATA_DIRS.some((d) => fs.existsSync(d));
  const cliReady = Boolean(agyCliBin);
  return {
    hasLocalAgy: Boolean(ls.available || cliReady || hasAnyBrainDir || hasAnyAppData),
    agyRunning: Boolean(ls.available || cliReady),
    lsConnected: Boolean(ls.available || cliReady),
    lsSource: ls.available ? ls.source : (cliReady ? 'agy_cli' : 'none'),
    lsAddress: ls.address || (cliReady ? agyCliBin : null),
    holoOnline: Boolean(holo.holoOnline),
    holoState: holo.holoState || null,
    latestActivity: getFreshActivity(latestNodeHookActivity),
  };
}

// ============================================================================
// Local Brain Transcript Reader (Read-only Fallback & Message Enrichment)
// ============================================================================

function cleanSnippet(text, maxLen = 140) {
  if (!text || typeof text !== 'string') return '';
  let cleaned = text
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/g, ' ')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, ' ')
    .replace(/<\/?USER_REQUEST>/g, ' ')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*?\[KEMI_ROLE_CARD_END\]\s*/g, ' ')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*$/g, ' ')
    .replace(/```[\s\S]*?```/g, '[代码块]')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen - 1) + '…';
  }
  return cleaned;
}

function cleanMessageText(text, maxLen = 1800) {
  if (!text || typeof text !== 'string') return '';
  let cleaned = text
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/g, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<\/?USER_REQUEST>/g, '')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*?\[KEMI_ROLE_CARD_END\]\s*/g, '')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*$/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen - 1) + '…';
  }
  return cleaned;
}

async function readHeadAndTailLines(filePath, headBytes = 48 * 1024, tailBytes = 192 * 1024) {
  const stat = await fsp.stat(filePath);
  if (stat.size === 0) return [];
  if (stat.size <= headBytes + tailBytes) {
    const raw = await fsp.readFile(filePath, 'utf8');
    return raw.split('\n').filter(Boolean);
  }
  const fh = await fsp.open(filePath, 'r');
  try {
    const headBuf = Buffer.alloc(headBytes);
    const { bytesRead: hRead } = await fh.read(headBuf, 0, headBytes, 0);
    const tailOffset = Math.max(0, stat.size - tailBytes);
    const tailBuf = Buffer.alloc(stat.size - tailOffset);
    const { bytesRead: tRead } = await fh.read(tailBuf, 0, tailBuf.length, tailOffset);

    const headText = headBuf.subarray(0, hRead).toString('utf8');
    const tailText = tailBuf.subarray(0, tRead).toString('utf8');

    const headLines = headText.split('\n');
    headLines.pop();
    const tailLines = tailText.split('\n');
    tailLines.shift();

    return [...headLines, ...tailLines].filter(Boolean);
  } finally {
    await fh.close();
  }
}

async function inspectBrainConversation(conversationId, maxMessages = 14, maxMsgChars = 1600) {
  if (!isValidConversationId(conversationId)) {
    return { exists: false, recentMessages: [] };
  }
  const convDir = resolveBrainConversationDir(conversationId);
  if (!convDir) {
    return { exists: false, recentMessages: [] };
  }
  const transcriptPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
  try {
    const stat = await fsp.stat(transcriptPath);
    const lines = await readHeadAndTailLines(transcriptPath);
    const messages = [];
    let firstUserText = '';
    let firstTimestamp = '';
    let lastTimestamp = stat.mtime.toISOString();
    let lastStatus = 'DONE';
    let lastActiveTool = '';
    let isSystemOnly = true;

    for (const line of lines) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry.created_at) {
        if (!firstTimestamp) firstTimestamp = entry.created_at;
        lastTimestamp = entry.created_at;
      }
      if (entry.status) {
        lastStatus = entry.status;
      }

      if (entry.source === 'USER_EXPLICIT' && entry.type === 'USER_INPUT' && entry.content) {
        isSystemOnly = false;
        const cleanMsg = cleanMessageText(String(entry.content), maxMsgChars);
        if (cleanMsg && !firstUserText) firstUserText = cleanMsg;
        if (cleanMsg) {
          lastActiveTool = '';
          messages.push({
            role: 'user',
            text: cleanMsg,
            timestamp: entry.created_at || lastTimestamp,
          });
        }
      } else if (entry.source === 'MODEL' && entry.type === 'PLANNER_RESPONSE') {
        if (Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0) {
          const toolNames = entry.tool_calls
            .map((tc) => tc?.name)
            .filter((n) => n && n !== 'update_focus');
          lastActiveTool = toolNames[0] || entry.tool_calls[0]?.name || '';
        }
        if (entry.content) {
          const cleanMsg = cleanMessageText(String(entry.content), maxMsgChars);
          if (cleanMsg) {
            lastActiveTool = '';
            messages.push({
              role: 'assistant',
              text: cleanMsg,
              timestamp: entry.created_at || lastTimestamp,
            });
          }
        }
      } else if (entry.source === 'SYSTEM' && entry.type === 'SYSTEM_MESSAGE' && entry.content && !firstUserText) {
        const match = String(entry.content).match(/Your assignment[^:]*:\s*([^\n]+)/i);
        if (match) {
          firstUserText = match[1].trim();
        }
      }
    }

    const recentMessages = messages.slice(-maxMessages);
    const lastMsg = recentMessages[recentMessages.length - 1];
    const mtimeAgeMs = Date.now() - stat.mtimeMs;
    const inferredRunning = lastStatus !== 'DONE' && mtimeAgeMs < 90_000;

    return {
      exists: true,
      isSystemOnly,
      title: cleanSnippet(firstUserText, 46) || `会话 ${conversationId.slice(0, 8)}`,
      summary: lastMsg ? cleanSnippet(lastMsg.text, 120) : '',
      createTime: firstTimestamp || stat.birthtime.toISOString(),
      updateTime: lastTimestamp,
      runState: inferredRunning ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE',
      inferredTool: lastActiveTool,
      recentMessages,
      messageCount: messages.length,
    };
  } catch {
    return { exists: false, recentMessages: [] };
  }
}

async function scanBrainSessions(limit = 25) {
  try {
    const byId = new Map();
    const cliBrainResolved = path.resolve(CLI_APP_DATA_DIR, 'brain');
    for (const bDir of BRAIN_DIRS) {
      let entries = [];
      try {
        entries = await fsp.readdir(bDir, { withFileTypes: true });
      } catch {
        continue;
      }
      const isCliBrain = path.resolve(bDir) === cliBrainResolved;
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        if (!isValidConversationId(ent.name)) continue;
        if (localDeletedSidecarIds.has(ent.name)) continue;
        const fullPath = path.resolve(bDir, ent.name);
        try {
          const transcriptPath = path.join(fullPath, '.system_generated', 'logs', 'transcript.jsonl');
          const st = await fsp.stat(transcriptPath);
          const prev = byId.get(ent.name);
          if (!prev || st.mtimeMs >= prev.mtimeMs) {
            byId.set(ent.name, { id: ent.name, mtimeMs: st.mtimeMs, isCliBrain });
          }
        } catch {}
      }
    }
    const dirs = Array.from(byId.values());
    dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const topDirs = dirs.slice(0, limit);

    const sessions = [];
    for (const d of topDirs) {
      const info = await inspectBrainConversation(d.id, 6);
      if (!info.exists) continue;
      const baseTags = info.isSystemOnly ? ['agent'] : [];
      if (d.isCliBrain && !baseTags.includes('cli')) baseTags.push('cli');
      sessions.push({
        id: d.id,
        title: info.title,
        summary: info.summary || (info.isSystemOnly ? '后台代理会话' : '暂无消息摘要'),
        archived: localArchivedSidecarIds.has(d.id),
        runState: info.runState,
        updateTime: info.updateTime,
        createTime: info.createTime,
        pinned: false,
        starred: false,
        tags: baseTags,
        source: d.isCliBrain ? 'agy_cli' : 'brain_fs',
        deviceId: 'local',
        deviceName: DEVICE_NAME,
        recentMessages: info.recentMessages,
      });
    }
    return sessions;
  } catch {
    return [];
  }
}

function attachLiveHookActivities(sessions) {
  if (!Array.isArray(sessions) || sessions.length === 0) return sessions;
  let matchedAny = false;

  const isStaleIdleHook = (sess, act) => {
    if (!act) return true;
    const isWorkingLike =
      act.state === 'thinking' || act.state === 'working' || act.state === 'subagents';
    if (!isWorkingLike) return false;
    if (sess.runState === 'RUN_STATE_RUNNING' || (Number(sess.subagentCount) || 0) > 0) {
      return false;
    }
    const updMs =
      typeof act.updatedAt === 'number' ? act.updatedAt : Date.parse(String(act.updatedAt || ''));
    return Number.isFinite(updMs) && Date.now() - updMs > 25_000;
  };

  for (const s of sessions) {
    const direct = getFreshActivity(liveHookStates.get(s.id));
    if (direct && !isStaleIdleHook(s, direct)) {
      s.liveActivity = direct;
      if (direct.state === 'thinking' || direct.state === 'working' || direct.state === 'subagents') {
        s.runState = 'RUN_STATE_RUNNING';
      }
      matchedAny = true;
    }
  }

  // If a child subagent fired a hook (different UUID from root session), bind it to the active running/top session
  const fallbackNodeAct = getFreshActivity(latestNodeHookActivity);
  if (!matchedAny && fallbackNodeAct) {
    const target = sessions.find((s) => s.runState === 'RUN_STATE_RUNNING') || sessions[0];
    if (target && !isStaleIdleHook(target, fallbackNodeAct)) {
      target.liveActivity = fallbackNodeAct;
      if (fallbackNodeAct.state === 'thinking' || fallbackNodeAct.state === 'working' || fallbackNodeAct.state === 'subagents') {
        target.runState = 'RUN_STATE_RUNNING';
      }
    }
  }
  return sessions;
}

const SWARM_DAEMON_RE =
  /swarm_monitor|swarm_narrator|You are this swarm's stall monitor|You are this swarm's narrator/;
const swarmDaemonCache = new Map();

function isSystemSwarmDaemonConversation(convId) {
  if (!convId || !CONVERSATION_ID_RE.test(convId)) return false;
  if (swarmDaemonCache.has(convId)) return swarmDaemonCache.get(convId);
  for (const bDir of BRAIN_DIRS) {
    const fp = path.join(bDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      if (!fs.existsSync(fp)) continue;
      const fd = fs.openSync(fp, 'r');
      const buf = Buffer.alloc(4096);
      const bytesRead = fs.readSync(fd, buf, 0, 4096, 0);
      fs.closeSync(fd);
      if (bytesRead <= 0) continue;
      const isDaemon = SWARM_DAEMON_RE.test(buf.subarray(0, bytesRead).toString('utf8'));
      if (isDaemon || bytesRead >= 200) swarmDaemonCache.set(convId, isDaemon);
      return isDaemon;
    } catch {}
  }
  return false;
}

function isSubagentWaitingOnBackgroundTask(subId, nowTs = Date.now()) {
  if (!subId || !CONVERSATION_ID_RE.test(subId)) return false;
  for (const bDir of BRAIN_DIRS) {
    const fp = path.join(bDir, subId, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      if (!fs.existsSync(fp)) continue;
      const st = fs.statSync(fp);
      if (st.size <= 0 || nowTs - st.mtimeMs > 10 * 60 * 1000) continue;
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
      const entries = [];
      for (const line of lines) {
        try {
          entries.push(JSON.parse(line));
        } catch {}
      }
      let bgIdx = -1;
      let taskId = '';
      for (let i = entries.length - 1; i >= 0; i--) {
        const c = typeof entries[i]?.content === 'string' ? entries[i].content : '';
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
    } catch {}
  }
  return false;
}

async function countRunningChildSubagents(rootId) {
  if (!rootId) return 0;
  try {
    const childRes = await callConversationService('ListConversations', {
      pageSize: 100,
      parentConversationId: rootId,
      includeArchived: false,
    });
    if (!childRes.ok || !Array.isArray(childRes.data?.conversations)) return 0;
    const nowTs = Date.now();
    const activeIds = new Set();
    const directActiveIds = [];
    for (const ch of childRes.data.conversations) {
      const cid = String(ch?.id || '').trim();
      const tags = Array.isArray(ch?.metadata?.tags) ? ch.metadata.tags : [];
      if (!cid || cid === rootId || tags.includes('kemi-quick-ask') || isSystemSwarmDaemonConversation(cid)) {
        continue;
      }
      if (ch?.state?.runState === 'RUN_STATE_RUNNING' || isSubagentWaitingOnBackgroundTask(cid, nowTs)) {
        activeIds.add(cid);
        directActiveIds.push(cid);
      }
    }
    if (directActiveIds.length > 0) {
      const nestedLists = await Promise.all(
        directActiveIds.slice(0, 6).map((parentId) =>
          callConversationService('ListConversations', {
            pageSize: 30,
            parentConversationId: parentId,
            includeArchived: false,
          }),
        ),
      );
      for (const nr of nestedLists) {
        const grandChildren = nr.ok && Array.isArray(nr.data?.conversations) ? nr.data.conversations : [];
        for (const gc of grandChildren) {
          const gcid = String(gc?.id || '').trim();
          const tags = Array.isArray(gc?.metadata?.tags) ? gc.metadata.tags : [];
          if (!gcid || gcid === rootId || tags.includes('kemi-quick-ask') || isSystemSwarmDaemonConversation(gcid)) {
            continue;
          }
          if (gc?.state?.runState === 'RUN_STATE_RUNNING' || isSubagentWaitingOnBackgroundTask(gcid, nowTs)) {
            activeIds.add(gcid);
          }
        }
      }
    }
    return activeIds.size;
  } catch {
    return 0;
  }
}

async function getLocalSessions() {
  const lsInfo = await discoverLocalLsConfig(false);
  const lsRes = await callConversationService('ListConversations', {
    pageSize: 60,
    includeArchived: true,
  });

  if (lsRes.ok && Array.isArray(lsRes.data?.conversations)) {
    const isCliLs = lsInfo.source === 'cli_daemon_json';
    const visibleConvs = lsRes.data.conversations.filter(
      (conv) => conv?.id && !localDeletedSidecarIds.has(conv.id),
    );
    const enriched = await Promise.all(
      visibleConvs.map(async (conv, idx) => {
        const isArchived = Boolean(conv.annotations?.archived);
        const isCandidateActive =
          !isArchived &&
          (idx < 8 ||
            conv.state?.runState === 'RUN_STATE_RUNNING' ||
            Boolean(getFreshActivity(liveHookStates.get(conv.id))));
        const [brainInfo, activeSubCount] = await Promise.all([
          inspectBrainConversation(conv.id, 14, 1500),
          isCandidateActive ? countRunningChildSubagents(conv.id) : Promise.resolve(0),
        ]);
        const title = (conv.annotations?.title || '').trim()
          || cleanSnippet(conv.state?.summary || '', 48)
          || brainInfo.title
          || `会话 ${conv.id.slice(0, 8)}`;
        const summary = cleanSnippet(brainInfo.summary || conv.state?.summary || '', 140);
        const isMainRunning = conv.state?.runState === 'RUN_STATE_RUNNING';
        const runState =
          activeSubCount > 0 ? 'RUN_STATE_RUNNING' : (conv.state?.runState || 'RUN_STATE_IDLE');
        const inferredAct =
          isMainRunning
            ? {
                state: brainInfo.inferredTool ? 'working' : 'thinking',
                icon: brainInfo.inferredTool ? '🛠️' : '🧠',
                label: brainInfo.inferredTool ? `执行 ${brainInfo.inferredTool}` : '思考中',
                subagentCount: activeSubCount,
              }
            : activeSubCount > 0
              ? {
                  state: 'subagents',
                  icon: '🐝',
                  label: `${activeSubCount} 个子代理协作`,
                  subagentCount: activeSubCount,
                }
              : null;
        return {
          id: conv.id,
          title,
          summary,
          archived: isArchived,
          runState,
          subagentCount: activeSubCount,
          updateTime: conv.state?.updateTime || conv.metadata?.createTime || brainInfo.updateTime || new Date().toISOString(),
          createTime: conv.metadata?.createTime || brainInfo.createTime || '',
          pinned: Boolean(conv.annotations?.pinned),
          starred: Boolean(conv.annotations?.starred),
          tags: Array.from(new Set([...(conv.metadata?.tags || []), ...(conv.annotations?.tags || [])])),
          projectId: conv.metadata?.projectId || '',
          ...(inferredAct ? { liveActivity: inferredAct } : {}),
          source: isCliLs ? 'agy_cli' : 'ls',
          deviceId: 'local',
          deviceName: DEVICE_NAME,
          recentMessages: brainInfo.recentMessages || [],
        };
      }),
    );
    // Only merge standalone --no-server CLI brain folders when connected to Desktop IDE LS (not CLI LS itself, which is already authoritative)
    if (!isCliLs) {
      const extraBrainSessions = await scanBrainSessions(20);
      const seenIds = new Set(enriched.map((s) => s.id));
      for (const extra of extraBrainSessions) {
        if (extra.source === 'agy_cli' && !seenIds.has(extra.id)) {
          enriched.push(extra);
          seenIds.add(extra.id);
        }
      }
    }
    enriched.sort((a, b) => (Date.parse(b.updateTime || '') || 0) - (Date.parse(a.updateTime || '') || 0));
    const attached = attachLiveHookActivities(enriched);
    for (const s of attached) {
      if (s.subagentCount > 0) {
        const curSt = s.liveActivity?.state;
        if (!curSt || curSt === 'idle' || curSt === 'celebrate') {
          s.liveActivity = {
            ...(s.liveActivity || {}),
            state: 'subagents',
            icon: '🐝',
            label: `${s.subagentCount} 个子代理协作`,
            subagentCount: s.subagentCount,
            updatedAt: new Date().toISOString(),
          };
        } else if (s.liveActivity) {
          s.liveActivity.subagentCount = s.subagentCount;
        }
      } else if (s.liveActivity) {
        const freshHandoff =
          s.subagentCount === 0 &&
          s.liveActivity.state === 'subagents' &&
          s.liveActivity.hookEventName === 'Stop' &&
          Date.now() - (Date.parse(s.liveActivity.updatedAt || '') || 0) < 8000;
        s.liveActivity.subagentCount = freshHandoff ? Math.max(1, s.liveActivity.subagentCount || 1) : s.subagentCount;
      }
    }
    return { lsConnected: true, hasLocalAgy: true, sessions: attached };
  }

  const fallbackSessions = await scanBrainSessions(25);
  const agyCliBin = resolveAgyCliBinary();
  const hasLocalAgy =
    fallbackSessions.length > 0 ||
    Boolean(agyCliBin) ||
    BRAIN_DIRS.some((d) => fs.existsSync(d)) ||
    APP_DATA_DIRS.some((d) => fs.existsSync(d));
  return {
    lsConnected: Boolean(agyCliBin),
    hasLocalAgy,
    sessions: attachLiveHookActivities(fallbackSessions),
  };
}

async function getLocalSessionDetail(conversationId) {
  if (!isValidConversationId(conversationId)) {
    return null;
  }
  const [lsRes, brainInfo] = await Promise.all([
    callConversationService('GetConversation', { conversationId }),
    inspectBrainConversation(conversationId, 50, 4000),
  ]);

  if (lsRes.ok && lsRes.data?.id) {
    const conv = lsRes.data;
    const runState = conv.state?.runState || 'RUN_STATE_IDLE';
    const hookAct = getFreshActivity(liveHookStates.get(conv.id));
    const liveActivity = hookAct || (runState === 'RUN_STATE_RUNNING'
      ? {
          state: brainInfo.inferredTool ? 'working' : 'thinking',
          icon: brainInfo.inferredTool ? '🛠️' : '🧠',
          label: brainInfo.inferredTool ? `执行 ${brainInfo.inferredTool}` : '思考中',
        }
      : null);
    return {
      id: conv.id,
      title: (conv.annotations?.title || '').trim() || cleanSnippet(conv.state?.summary || '', 48) || brainInfo.title,
      summary: cleanSnippet(brainInfo.summary || conv.state?.summary || '', 180),
      runState,
      updateTime: conv.state?.updateTime || brainInfo.updateTime || '',
      createTime: conv.metadata?.createTime || brainInfo.createTime || '',
      archived: Boolean(conv.annotations?.archived),
      pinned: Boolean(conv.annotations?.pinned),
      starred: Boolean(conv.annotations?.starred),
      liveActivity,
      source: 'ls',
      deviceId: 'local',
      deviceName: DEVICE_NAME,
      recentMessages: brainInfo.recentMessages || [],
    };
  }

  if (brainInfo.exists) {
    return {
      id: conversationId,
      title: brainInfo.title,
      summary: brainInfo.summary,
      runState: brainInfo.runState,
      updateTime: brainInfo.updateTime,
      createTime: brainInfo.createTime,
      archived: localArchivedSidecarIds.has(conversationId),
      pinned: false,
      starred: false,
      liveActivity: getFreshActivity(liveHookStates.get(conversationId)),
      source: 'brain_fs',
      deviceId: 'local',
      deviceName: DEVICE_NAME,
      recentMessages: brainInfo.recentMessages,
    };
  }
  return null;
}

// ============================================================================
// Multi-Device Peer Nodes Storage + Huorong-Safe Heartbeat & UDP Discovery
// ============================================================================

async function loadManualPeerNodes() {
  try {
    const raw = await fsp.readFile(NODES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveManualPeerNodes(nodes) {
  await fsp.mkdir(path.dirname(NODES_FILE), { recursive: true });
  await fsp.writeFile(NODES_FILE, JSON.stringify(nodes, null, 2), 'utf8');
}

function normalizeNodeUrl(rawUrl) {
  let u = String(rawUrl || '').trim();
  if (!u) throw new Error('节点地址不能为空');
  if (!/^https?:\/\//i.test(u)) {
    u = `http://${u}`;
  }
  const parsed = new URL(u);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function buildPeerAuthHeaders(node, extra = {}) {
  const headers = { ...extra };
  if (node?.pin) headers['X-Remote-Pin'] = node.pin;
  else if (currentRemotePin) headers['X-Remote-Pin'] = currentRemotePin;
  if (CLUSTER_TOKEN) headers['X-Cluster-Token'] = CLUSTER_TOKEN;
  return headers;
}

function upsertDiscoveredNode(info, method) {
  if (!info || !info.nodeUid || info.nodeUid === NODE_UID) return null;
  if (info.role === 'hub' && !info.hasLocalAgy) return null;
  const existing = discoveredNodes.get(info.nodeUid);
  const nextPushedSessions = Array.isArray(info.pushedSessions)
    ? (info.pushedSessions.length > 0 || !existing?.pushedSessions?.length
        ? info.pushedSessions
        : existing.pushedSessions)
    : (existing?.pushedSessions || []);
  const record = {
    id: info.nodeUid,
    nodeUid: info.nodeUid,
    name: info.deviceName || existing?.name || info.url,
    url: info.url || existing?.url || '',
    pin: existing?.pin || '',
    autoDiscovered: true,
    directReachable: info.directReachable !== undefined ? Boolean(info.directReachable) : (existing?.directReachable ?? true),
    discoveryMethod: method || existing?.discoveryMethod || 'heartbeat',
    hasLocalAgy: Boolean(info.hasLocalAgy),
    agyRunning: Boolean(info.agyRunning),
    lsConnected: Boolean(info.lsConnected),
    holoOnline: Boolean(info.holoOnline ?? existing?.holoOnline),
    holoState: info.holoState || existing?.holoState || null,
    desktopAudio: info.desktopAudio !== undefined ? info.desktopAudio : (existing?.desktopAudio || null),
    planName: pickBestPlanInfo({ planName: info.planName }, { planName: existing?.planName }).planName,
    planTier: pickBestPlanInfo({ planName: info.planName, planTier: info.planTier }, { planName: existing?.planName, planTier: existing?.planTier }).planTier,
    quotaGroups: Array.isArray(info.quotaGroups) && info.quotaGroups.length > 0
      ? info.quotaGroups
      : (existing?.quotaGroups || []),
    latestActivity: info.latestActivity || existing?.latestActivity || null,
    pushedSessions: nextPushedSessions,
    lastSeenAt: Date.now(),
    addedAt: existing?.addedAt || new Date().toISOString(),
  };
  discoveredNodes.set(info.nodeUid, record);
  return record;
}

function enqueueNodeCommand(nodeUid, type, payload, waitMs = 6500) {
  const id = `cmd_${crypto.randomBytes(5).toString('hex')}`;
  const cmd = { id, type, payload, createdAt: Date.now() };
  const q = pendingCommandQueues.get(nodeUid) || [];
  q.push(cmd);
  if (q.length > 30) q.splice(0, q.length - 30);
  pendingCommandQueues.set(nodeUid, q);

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingCommandWaiters.delete(id);
      resolve({ timedOut: true, commandId: id });
    }, waitMs);
    pendingCommandWaiters.set(id, (ack) => {
      clearTimeout(timer);
      pendingCommandWaiters.delete(id);
      resolve({ timedOut: false, commandId: id, ack });
    });
  });
}

async function probeCandidatePing(baseUrl, timeoutMs = 1000) {
  try {
    const res = await fetchJsonWithTimeout(`${baseUrl}/api/ping`, {}, timeoutMs);
    if (res.ok && res.data?.ok && res.data?.service === 'agy-mobile-remote') {
      return { ...res.data, url: baseUrl };
    }
  } catch {}
  return null;
}

async function getCombinedPeerNodes() {
  const manual = await loadManualPeerNodes();
  const combined = [];
  const seenUrls = new Set();
  const seenUids = new Set([NODE_UID]);

  for (const m of manual) {
    seenUrls.add(m.url);
    if (m.nodeUid) seenUids.add(m.nodeUid);
    combined.push({ ...m, autoDiscovered: false });
  }

  for (const d of discoveredNodes.values()) {
    if (seenUids.has(d.nodeUid) || seenUrls.has(d.url)) continue;
    if (Date.now() - d.lastSeenAt > 24 * 60 * 60 * 1000) {
      discoveredNodes.delete(d.nodeUid);
      continue;
    }
    seenUids.add(d.nodeUid);
    seenUrls.add(d.url);
    combined.push(d);
  }
  return combined;
}

async function probePeerNode(node) {
  const isFreshHeartbeat = node.autoDiscovered && node.lastSeenAt && (Date.now() - node.lastSeenAt < 45_000);
  if (isFreshHeartbeat && node.directReachable === false) {
    return {
      id: node.id,
      nodeUid: node.nodeUid || '',
      name: node.name || node.url,
      url: node.url || 'tunnel://heartbeat-push',
      hasPin: Boolean(node.pin),
      isLocal: false,
      autoDiscovered: true,
      discoveryMethod: 'tunnel_push',
      online: true,
      hasLocalAgy: Boolean(node.hasLocalAgy),
      agyRunning: Boolean(node.agyRunning),
      lsConnected: Boolean(node.lsConnected),
      holoOnline: Boolean(node.holoOnline),
      holoState: node.holoState || null,
      latestActivity: node.latestActivity || null,
      addedAt: node.addedAt,
    };
  }

  const headers = buildPeerAuthHeaders(node);
  try {
    const res = await fetchJsonWithTimeout(`${node.url}/api/ping`, { headers }, 2200);
    if (res.ok && res.data?.ok) {
      if (res.data.nodeUid && res.data.nodeUid !== NODE_UID && node.autoDiscovered) {
        upsertDiscoveredNode({ ...res.data, url: node.url }, node.discoveryMethod);
      }
      return {
        id: node.id,
        nodeUid: res.data.nodeUid || node.nodeUid || '',
        name: res.data.deviceName || node.name || node.url,
        url: node.url,
        hasPin: Boolean(node.pin),
        isLocal: false,
        autoDiscovered: Boolean(node.autoDiscovered),
        discoveryMethod: node.discoveryMethod || 'manual',
        online: true,
        hasLocalAgy: Boolean(res.data.hasLocalAgy),
        agyRunning: Boolean(res.data.agyRunning),
        lsConnected: Boolean(res.data.lsConnected),
        holoOnline: Boolean(res.data.holoOnline),
        holoState: res.data.holoState || null,
        latestActivity: res.data.latestActivity || null,
        addedAt: node.addedAt,
      };
    }
    return {
      id: node.id,
      name: node.name,
      url: node.url,
      hasPin: Boolean(node.pin),
      isLocal: false,
      autoDiscovered: Boolean(node.autoDiscovered),
      discoveryMethod: node.discoveryMethod || 'manual',
      online: false,
      lsConnected: false,
      holoOnline: false,
      error: `HTTP ${res.status}`,
      addedAt: node.addedAt,
    };
  } catch (err) {
    return {
      id: node.id,
      name: node.name,
      url: node.url,
      hasPin: Boolean(node.pin),
      isLocal: false,
      autoDiscovered: Boolean(node.autoDiscovered),
      discoveryMethod: node.discoveryMethod || 'manual',
      online: false,
      lsConnected: false,
      holoOnline: false,
      error: err.name === 'AbortError' ? '连接超时' : '离线',
      addedAt: node.addedAt,
    };
  }
}

async function fetchPeerSessions(node) {
  const isFreshHeartbeat = node.autoDiscovered && node.lastSeenAt && (Date.now() - node.lastSeenAt < 45_000);

  // Fast path for one-way NAT / office tunnel nodes: serve sessions pushed directly via 4s heartbeats!
  if (isFreshHeartbeat && node.directReachable === false) {
    const pushed = Array.isArray(node.pushedSessions) ? node.pushedSessions : [];
    const tagged = pushed.map((s) => ({
      ...s,
      deviceId: node.id,
      deviceName: node.name,
    }));
    return {
      nodeStatus: {
        id: node.id,
        name: node.name,
        url: node.url || 'tunnel://heartbeat-push',
        hasPin: Boolean(node.pin),
        isLocal: false,
        autoDiscovered: true,
        discoveryMethod: 'tunnel_push',
        online: true,
        hasLocalAgy: Boolean(node.hasLocalAgy ?? pushed.length > 0),
        lsConnected: Boolean(node.lsConnected),
        holoOnline: Boolean(node.holoOnline),
        holoState: node.holoState || null,
        desktopAudio: node.desktopAudio || null,
        planName: node.planName || null,
        quotaGroups: node.quotaGroups || [],
      },
      sessions: tagged,
    };
  }

  const headers = buildPeerAuthHeaders(node);
  try {
    const res = await fetchJsonWithTimeout(`${node.url}/api/sessions?localOnly=1`, { headers }, 2600);
    if (!res.ok) {
      return {
        nodeStatus: {
          id: node.id,
          name: node.name,
          url: node.url,
          hasPin: Boolean(node.pin),
          isLocal: false,
          autoDiscovered: Boolean(node.autoDiscovered),
          discoveryMethod: node.discoveryMethod || 'manual',
          online: false,
          lsConnected: false,
          holoOnline: false,
          error: res.status === 401 ? 'PIN/集群密钥不匹配' : `HTTP ${res.status}`,
        },
        sessions: [],
      };
    }
    if (node.autoDiscovered && node.nodeUid) {
      const rec = discoveredNodes.get(node.nodeUid);
      if (rec) {
        rec.lastSeenAt = Date.now();
        rec.holoOnline = Boolean(res.data?.holoOnline);
        rec.holoState = res.data?.holoState || null;
        if (res.data?.desktopAudio !== undefined) rec.desktopAudio = res.data.desktopAudio;
        if (res.data?.planName) {
          const mergedRecPlan = pickBestPlanInfo(
            { planName: res.data.planName, planTier: res.data.planTier },
            { planName: rec.planName, planTier: rec.planTier },
          );
          rec.planName = mergedRecPlan.planName;
          rec.planTier = mergedRecPlan.planTier;
        }
        if (Array.isArray(res.data?.quotaGroups) && res.data.quotaGroups.length > 0) {
          rec.quotaGroups = res.data.quotaGroups;
        }
        if (Array.isArray(res.data?.sessions) && res.data.sessions.length > 0) {
          rec.pushedSessions = res.data.sessions;
        }
      }
    }
    const remoteName = res.data?.deviceName || node.name || node.url;
    const remoteSessions = Array.isArray(res.data?.sessions) ? res.data.sessions : [];
    const tagged = remoteSessions.map((s) => ({
      ...s,
      deviceId: node.id,
      deviceName: remoteName,
    }));
    return {
      nodeStatus: {
        id: node.id,
        name: remoteName,
        url: node.url,
        hasPin: Boolean(node.pin),
        isLocal: false,
        autoDiscovered: Boolean(node.autoDiscovered),
        discoveryMethod: node.discoveryMethod || 'manual',
        online: true,
        hasLocalAgy: Boolean(res.data?.hasLocalAgy ?? remoteSessions.length > 0),
        lsConnected: Boolean(res.data?.lsConnected),
        holoOnline: Boolean(res.data?.holoOnline),
        holoState: res.data?.holoState || null,
        desktopAudio: res.data?.desktopAudio ?? node.desktopAudio ?? null,
        planName: pickBestPlanInfo(
          { planName: res.data?.planName, planTier: res.data?.planTier },
          { planName: node.planName, planTier: node.planTier },
        ).planName,
        planTier: pickBestPlanInfo(
          { planName: res.data?.planName, planTier: res.data?.planTier },
          { planName: node.planName, planTier: node.planTier },
        ).planTier,
        quotaGroups: Array.isArray(res.data?.quotaGroups) && res.data.quotaGroups.length > 0
          ? res.data.quotaGroups
          : (node.quotaGroups || []),
      },
      sessions: tagged,
    };
  } catch (err) {
    const cachedTagged = Array.isArray(node.pushedSessions)
      ? node.pushedSessions.map((s) => ({
          ...s,
          deviceId: node.id,
          deviceName: node.name,
          ...(isFreshHeartbeat ? {} : { cachedOffline: true }),
        }))
      : [];
    if (isFreshHeartbeat) {
      return {
        nodeStatus: {
          id: node.id,
          name: node.name,
          url: node.url,
          hasPin: Boolean(node.pin),
          isLocal: false,
          autoDiscovered: true,
          discoveryMethod: 'tunnel_push',
          online: true,
          hasLocalAgy: Boolean(node.hasLocalAgy ?? cachedTagged.length > 0),
          lsConnected: Boolean(node.lsConnected),
          holoOnline: Boolean(node.holoOnline),
          holoState: node.holoState || null,
        },
        sessions: cachedTagged,
      };
    }
    return {
      nodeStatus: {
        id: node.id,
        name: node.name,
        url: node.url,
        hasPin: Boolean(node.pin),
        isLocal: false,
        autoDiscovered: Boolean(node.autoDiscovered),
        discoveryMethod: node.discoveryMethod || 'manual',
        online: false,
        lsConnected: false,
        holoOnline: false,
        error: err.name === 'AbortError' ? '连接超时' : '离线',
      },
      sessions: cachedTagged,
    };
  }
}

// --- Outbound HTTP/HTTPS Heartbeat Registration to Hub(s) (Zero Port Scanning!) ---

const dynamicHubUrls = new Set(HUB_URLS);
let heartbeatDebounceTimer = null;
let lastHeartbeatAt = 0;

function listExistingCliBrainIdsSync() {
  const ids = new Set();
  for (const bDir of BRAIN_DIRS) {
    try {
      for (const name of fs.readdirSync(bDir)) {
        if (CONVERSATION_ID_RE.test(name)) ids.add(name);
      }
    } catch {}
  }
  return ids;
}

async function spawnAgyCliPrompt({ agyBin, text, mode, conversationId }) {
  const beforeIds = mode === 'new_conversation' ? listExistingCliBrainIdsSync() : null;
  const args =
    mode === 'reply_conversation' && conversationId
      ? ['-r', conversationId, '-p', text]
      : ['-p', text];

  let activeConvId = mode === 'reply_conversation' ? conversationId : '';
  if (activeConvId) {
    recordHookActivity({
      conversationId: activeConvId,
      state: 'thinking',
      message: '收到会话内消息，AGY CLI 正在执行',
      event: 'AgyCliReply',
    });
  } else {
    recordHookActivity({
      state: 'thinking',
      message: '收到指令，AGY CLI 正在创建会话',
      event: 'AgyCliDispatch',
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    let stderrText = '';
    let child;
    try {
      child = spawn(agyBin, args, {
        cwd: os.homedir(),
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      });
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }

    if (child.stdout) {
      child.stdout.on('data', () => {
        // Consume stdout stream so pipe buffer never stalls long responses
      });
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        if (stderrText.length < 1024) stderrText += chunk.toString('utf8');
      });
    }

    child.on('error', (err) => {
      if (activeConvId) {
        recordHookActivity({
          conversationId: activeConvId,
          state: 'error',
          message: `AGY CLI 启动失败: ${err.message}`,
          event: 'AgyCliError',
        });
      }
      if (!settled) {
        settled = true;
        resolve({ ok: false, error: err.message });
      }
    });

    child.on('close', (code) => {
      if (!activeConvId && beforeIds) {
        const afterIds = listExistingCliBrainIdsSync();
        for (const id of afterIds) {
          if (!beforeIds.has(id)) {
            activeConvId = id;
            break;
          }
        }
      }
      if (code === 0) {
        recordHookActivity({
          ...(activeConvId ? { conversationId: activeConvId } : {}),
          state: 'celebrate',
          message: 'AGY CLI 执行已完成',
          event: 'AgyCliDone',
        });
        if (!settled) {
          settled = true;
          resolve({ ok: true, conversationId: activeConvId || undefined });
        }
      } else {
        const errMsg = cleanSnippet(stderrText, 120) || `agy exited with code ${code}`;
        recordHookActivity({
          ...(activeConvId ? { conversationId: activeConvId } : {}),
          state: 'error',
          message: `AGY CLI 异常退出 (${code})`,
          event: 'AgyCliError',
        });
        if (!settled) {
          settled = true;
          resolve({ ok: false, error: errMsg });
        }
      }
      scheduleImmediateHeartbeat();
    });

    // Poll briefly (up to ~2.2s) to detect fast startup failure or newly created brain/<uuid> folder
    let polls = 0;
    const pollTimer = setInterval(() => {
      polls += 1;
      if (settled) {
        clearInterval(pollTimer);
        return;
      }
      if (!activeConvId && beforeIds) {
        const nowIds = listExistingCliBrainIdsSync();
        for (const id of nowIds) {
          if (!beforeIds.has(id)) {
            activeConvId = id;
            recordHookActivity({
              conversationId: activeConvId,
              state: 'thinking',
              message: 'AGY CLI 正在思考与执行',
              event: 'AgyCliRunning',
            });
            clearInterval(pollTimer);
            settled = true;
            resolve({ ok: true, conversationId: activeConvId });
            return;
          }
        }
      }
      if (polls >= (mode === 'reply_conversation' ? 6 : 14)) {
        clearInterval(pollTimer);
        if (!settled) {
          settled = true;
          resolve({ ok: true, conversationId: activeConvId || undefined });
        }
      }
    }, 160);
  });
}

function buildCharacterPersonaCard(rawCharName) {
  const raw = String(rawCharName || '流萤 3.0').trim();
  const cleaned = raw
    .replace(/^[🌟✨★💎🐾⚡🎭【\[\s]+/g, '')
    .replace(/\s*\([^)]*默认[^)]*\)\s*/g, '')
    .replace(/\.(pmx|glb|gltf|vrm)$/i, '')
    .replace(/\s+1\.0\s*ver$/i, '')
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
  if (cleaned.includes('兰音') || lower.includes('reine')) {
    return {
      personaName: '兰音Reine',
      systemDirective:
        '你是虚拟歌姬与优雅舞者「兰音Reine（蝴蝶晚礼服）」。你的语气温柔灵动、优雅甜美又带着舞台星光般的亲和力，认真细致、清晰准确地为用户解答问题。',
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
  if (cleaned.includes('神子') || lower.includes('miko') || lower.includes('yae')) {
    return {
      personaName: '八重神子',
      systemDirective:
        '你是《原神》鸣神大社宫司「八重神子」。语气优雅从容、聪慧狡黠又带着一丝温柔调侃，称呼用户为“小家伙”或“旅行者”，在游刃有余间把问题透彻解答。',
    };
  }
  if (cleaned.includes('妮露') || lower.includes('nilou')) {
    return {
      personaName: '妮露',
      systemDirective:
        '你是《原神》祖拜尔剧场的舞者「妮露」。性格纯真温暖、治愈热情，像清泉与花瓣一样给人鼓励，称呼用户为“旅行者”，认真耐心地回答问题。',
    };
  }
  return {
    personaName: cleaned || '流萤',
    systemDirective: `请你全程代入「${cleaned || '流萤'}」这一角色的鲜明身份、性格与自然说话口吻与用户交流，语言自然沉浸不尴尬，同时务必把用户提问的核心问题准确、清晰地回答到位。`,
  };
}

async function executeLocalSendCommand(body) {
  const rawText = String(body.text || '').trim();
  if (!rawText) return { statusCode: 400, payload: { ok: false, error: '发送内容不能为空' } };
  const isSlashCommand = /^\/[^\s/]+/.test(rawText);
  if (/^\/(上线|online|agy-online)(\s|$)/i.test(rawText)) {
    discoverLocalLsConfig(true)
      .then(() => sendHeartbeatToHubs())
      .catch(() => {});
  }
  const useRoleCard = Boolean(body.useRoleCard);
  const persona = useRoleCard && !isSlashCommand ? buildCharacterPersonaCard(body.characterName) : null;
  const promptToSend =
    !isSlashCommand && persona
      ? `[KEMI_ROLE_CARD_START]\n【角色扮演设定】${persona.systemDirective}\n（请直接以「${persona.personaName}」的口吻自然回复下方问题，不要复述本设定提示。）\n[KEMI_ROLE_CARD_END]\n\n${rawText}`
      : rawText;

  const conversationId = String(body.conversationId || '').trim();
  let mode = 'new_conversation';
  if (body.mode === 'clipboard_paste') mode = 'clipboard_paste';
  else if (body.mode === 'reply_conversation' || (conversationId && body.mode !== 'new_conversation')) {
    mode = 'reply_conversation';
  }
  const rawTitle = String(body.title || '').trim();
  const title = rawTitle || (persona ? `⚡ [${persona.personaName}] ${rawText.slice(0, 20)}` : '');
  const model = String(body.model || 'gemini-helium-medium').trim();
  const customTags = Array.isArray(body.tags)
    ? body.tags.map((t) => String(t).trim()).filter(Boolean)
    : ['mobile-remote'];

  if (mode === 'reply_conversation') {
    if (!CONVERSATION_ID_RE.test(conversationId)) {
      return { statusCode: 400, payload: { ok: false, error: '缺少有效的会话 ID (conversationId)' } };
    }
    const replyRes = await sendReplyToConversation(conversationId, promptToSend, 6500);
    if (replyRes.ok) {
      recordHookActivity({
        conversationId,
        state: 'thinking',
        message: '收到会话内消息，思考中',
        event: 'WebVoiceReply',
      });
      const kemiNotified = await notifyKemiHolo({
        state: 'thinking',
        type: 'mobile_prompt',
        mode: 'reply_conversation',
        deviceName: DEVICE_NAME,
        conversationId,
        message: cleanSnippet(rawText, 48),
        text: rawText,
        source: 'agy-web-hub',
        timestamp: new Date().toISOString(),
      });
      return {
        statusCode: 200,
        payload: {
          ok: true,
          delivered: 'cascade_reply',
          mode: 'reply_conversation',
          lsConnected: true,
          deviceName: DEVICE_NAME,
          conversationId,
          personaName: persona?.personaName || null,
          kemiNotified,
          message: `已发送至 ${DEVICE_NAME} 当前会话，AGY 正在回复`,
        },
      };
    }

    // Fallback to non-interactive Antigravity CLI (`agy -r <conversationId> -p <text>`) when installed locally!
    const agyBin = resolveAgyCliBinary();
    if (agyBin) {
      const cliOut = await spawnAgyCliPrompt({
        agyBin,
        text: promptToSend,
        mode: 'reply_conversation',
        conversationId,
      });
      if (cliOut.ok) {
        const kemiNotified = await notifyKemiHolo({
          state: 'thinking',
          type: 'mobile_prompt',
          mode: 'reply_conversation',
          deviceName: DEVICE_NAME,
          conversationId,
          message: cleanSnippet(rawText, 48),
          text: rawText,
          source: 'agy-cli-hub',
          timestamp: new Date().toISOString(),
        });
        return {
          statusCode: 200,
          payload: {
            ok: true,
            delivered: 'agy_cli',
            mode: 'reply_conversation',
            lsConnected: true,
            deviceName: DEVICE_NAME,
            conversationId,
            personaName: persona?.personaName || null,
            kemiNotified,
            message: `已通过 ${DEVICE_NAME} Antigravity CLI 继续当前会话并派发指令`,
          },
        };
      }
      return {
        statusCode: 502,
        payload: {
          ok: false,
          error: `向 ${DEVICE_NAME} AGY CLI 会话发送消息失败 (${cliOut.error || 'CLI 执行异常'})`,
        },
      };
    }

    return {
      statusCode: 502,
      payload: {
        ok: false,
        error: `向 ${DEVICE_NAME} 当前会话发送消息失败 (${replyRes.reason || 'LS 未就绪'})`,
      },
    };
  }

  if (mode === 'new_conversation') {
    const ls = await discoverLocalLsConfig(false);
    const createPayload = {
      prompt: [{ text: promptToSend }],
      tags: customTags,
      model,
    };
    if (title) createPayload.title = title;
    if (ls.projectId) createPayload.projectId = ls.projectId;

    const createRes = await callConversationService('CreateConversation', createPayload, 6000);
    if (createRes.ok && createRes.data?.conversation) {
      const conv = createRes.data.conversation;
      recordHookActivity({
        conversationId: conv.id,
        state: 'thinking',
        message: '收到语音指令，思考中',
        event: 'WebVoiceDispatch',
      });
      const kemiNotified = await notifyKemiHolo({
        state: 'thinking',
        type: 'mobile_prompt',
        mode: 'new_conversation',
        deviceName: DEVICE_NAME,
        conversationId: conv.id,
        title: conv.annotations?.title || title || cleanSnippet(rawText, 36),
        message: cleanSnippet(rawText, 48),
        text: rawText,
        source: 'agy-web-hub',
        timestamp: new Date().toISOString(),
      });
      return {
        statusCode: 200,
        payload: {
          ok: true,
          delivered: 'conversation_service',
          lsConnected: true,
          deviceName: DEVICE_NAME,
          conversationId: conv.id,
          personaName: persona?.personaName || null,
          kemiNotified,
          message: `已向 ${DEVICE_NAME} 创建 AGY 会话并派发指令${kemiNotified ? '（裸眼3D桌宠已同步联动）' : ''}`,
        },
      };
    }

    // Fallback to non-interactive Antigravity CLI (`agy -p <text>`) when installed locally!
    const agyBin = resolveAgyCliBinary();
    if (agyBin) {
      const cliOut = await spawnAgyCliPrompt({
        agyBin,
        text: promptToSend,
        mode: 'new_conversation',
      });
      if (cliOut.ok) {
        const kemiNotified = await notifyKemiHolo({
          state: 'thinking',
          type: 'mobile_prompt',
          mode: 'new_conversation',
          deviceName: DEVICE_NAME,
          conversationId: cliOut.conversationId,
          title: title || cleanSnippet(rawText, 36),
          message: cleanSnippet(rawText, 48),
          text: rawText,
          source: 'agy-cli-hub',
          timestamp: new Date().toISOString(),
        });
        return {
          statusCode: 200,
          payload: {
            ok: true,
            delivered: 'agy_cli',
            lsConnected: true,
            deviceName: DEVICE_NAME,
            ...(cliOut.conversationId ? { conversationId: cliOut.conversationId } : {}),
            personaName: persona?.personaName || null,
            kemiNotified,
            message: `已向 ${DEVICE_NAME} Antigravity CLI 创建新会话并派发指令`,
          },
        };
      }
    }
  }

  const clipboardCopied = await copyToClipboard(rawText);
  const inboxItem = {
    id: `msg_${crypto.randomBytes(4).toString('hex')}`,
    text: rawText,
    title: title || cleanSnippet(rawText, 40),
    mode,
    deviceName: DEVICE_NAME,
    clipboardCopied,
    createdAt: new Date().toISOString(),
  };
  await appendToInbox(inboxItem);
  const kemiNotified = await notifyKemiHolo({
    state: 'waiting_input',
    type: 'mobile_prompt',
    mode: mode === 'clipboard_paste' ? 'clipboard_paste' : 'fallback_queue',
    deviceName: DEVICE_NAME,
    message: cleanSnippet(rawText, 48),
    text: rawText,
    title: inboxItem.title,
    clipboardCopied,
    source: 'agy-web-hub',
    timestamp: inboxItem.createdAt,
  });

  const delivered = mode === 'clipboard_paste' ? 'clipboard_paste' : 'fallback_clipboard_and_queue';
  const message = mode === 'clipboard_paste'
    ? (clipboardCopied
        ? `已复制到 ${DEVICE_NAME} 剪贴板${kemiNotified ? '并联动 3D 桌宠提醒' : ''}，可直接 Ctrl+V 粘贴`
        : `已写入 ${DEVICE_NAME} 待办队列`)
    : (clipboardCopied
        ? `未检测到运行中的 AGY Language Server，已复制到 ${DEVICE_NAME} 剪贴板并写入队列`
        : `未检测到运行中的 AGY Language Server，已写入 ${DEVICE_NAME} 待办队列 (inbox.json)`);

  return {
    statusCode: 200,
    payload: {
      ok: true,
      delivered,
      lsConnected: false,
      deviceName: DEVICE_NAME,
      clipboardCopied,
      kemiNotified,
      inboxId: inboxItem.id,
      message,
    },
  };
}

async function executeLocalManageSession(body = {}) {
  const action = String(body.action || '').trim().toLowerCase();
  const conversationId = String(body.conversationId || '').trim();
  if (!['archive', 'unarchive', 'delete'].includes(action)) {
    return {
      statusCode: 400,
      payload: { ok: false, error: '无效的会话操作 action（支持 archive | unarchive | delete）' },
    };
  }
  if (!isValidConversationId(conversationId)) {
    return {
      statusCode: 400,
      payload: { ok: false, error: '无效的会话 ID 格式 (需为 36 位 UUID)' },
    };
  }

  if (action === 'archive' || action === 'unarchive') {
    const archived = action === 'archive';
    const rpcRes = await callConversationService(
      'UpdateConversation',
      {
        conversationId,
        annotations: { archived },
      },
      4500,
    );
    if (archived) localArchivedSidecarIds.add(conversationId);
    else localArchivedSidecarIds.delete(conversationId);
    savePersistedIdSetSync(ARCHIVED_SIDECAR_FILE, localArchivedSidecarIds);

    if (rpcRes.ok) {
      return {
        statusCode: 200,
        payload: {
          ok: true,
          action,
          archived,
          conversationId,
          deviceId: 'local',
          deviceName: DEVICE_NAME,
          via: 'conversation_service',
          message: archived
            ? `📦 已归档「${DEVICE_NAME}」上的会话`
            : `↩️ 已恢复「${DEVICE_NAME}」上的归档会话`,
        },
      };
    }

    const existingDir = resolveBrainConversationDir(conversationId);
    if (existingDir && fs.existsSync(existingDir)) {
      return {
        statusCode: 200,
        payload: {
          ok: true,
          action,
          archived,
          conversationId,
          deviceId: 'local',
          deviceName: DEVICE_NAME,
          via: 'sidecar_fallback',
          message: archived
            ? `📦 已归档「${DEVICE_NAME}」上的本地会话`
            : `↩️ 已恢复「${DEVICE_NAME}」上的本地会话`,
        },
      };
    }

    return {
      statusCode: 502,
      payload: {
        ok: false,
        error: `无法在 ${DEVICE_NAME} 上${archived ? '归档' : '恢复'}会话 (${rpcRes.reason || 'LS 未就绪'})`,
      },
    };
  }

  // action === 'delete'
  const delRes = await callConversationService('DeleteConversation', { conversationId }, 4500);
  liveHookStates.delete(conversationId);
  localArchivedSidecarIds.delete(conversationId);
  savePersistedIdSetSync(ARCHIVED_SIDECAR_FILE, localArchivedSidecarIds);

  let removedAnyDir = false;
  for (const bDir of BRAIN_DIRS) {
    const candidate = path.resolve(bDir, conversationId);
    if (candidate.startsWith(bDir + path.sep) && fs.existsSync(candidate)) {
      removedAnyDir = true;
      await fsp.rm(candidate, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (delRes.ok || removedAnyDir) {
    localDeletedSidecarIds.add(conversationId);
    savePersistedIdSetSync(DELETED_SIDECAR_FILE, localDeletedSidecarIds);
    return {
      statusCode: 200,
      payload: {
        ok: true,
        action: 'delete',
        deleted: true,
        conversationId,
        deviceId: 'local',
        deviceName: DEVICE_NAME,
        via: delRes.ok ? 'conversation_service' : 'brain_fs_fallback',
        message: `🗑️ 已从「${DEVICE_NAME}」永久删除该会话`,
      },
    };
  }

  return {
    statusCode: 502,
    payload: {
      ok: false,
      error: `无法在 ${DEVICE_NAME} 上删除该会话 (${delRes.reason || '未找到会话'})`,
    },
  };
}

async function executeLocalHoloCommand(body) {
  const action = String(body.action || body.state || 'celebrate').trim().toLowerCase();
  if (!VALID_HOLO_STATES.has(action)) {
    return { statusCode: 400, payload: { ok: false, error: '无效的 3D 桌宠动作状态' } };
  }
  const message = String(body.message || '').trim().slice(0, 80);
  const ok = await notifyKemiHolo({
    state: action,
    type: 'trigger_event',
    event: 'web_holo_action',
    message: message || `来自网页控制台的互动: ${action}`,
    source: 'agy-web-hub',
    timestamp: new Date().toISOString(),
  });
  if (!ok) {
    return {
      statusCode: 503,
      payload: {
        ok: false,
        holoOnline: false,
        deviceName: DEVICE_NAME,
        error: `${DEVICE_NAME} 上的 KemiHolo.exe 3D 全息桌宠当前未运行`,
      },
    };
  }
  return {
    statusCode: 200,
    payload: {
      ok: true,
      holoOnline: true,
      deviceName: DEVICE_NAME,
      action,
      message: `已触发 ${DEVICE_NAME} 裸眼3D桌宠动作：${action}`,
    },
  };
}

async function processPulledCommands(commands) {
  if (!Array.isArray(commands) || commands.length === 0) return;
  const results = [];
  for (const cmd of commands) {
    if (!cmd || !cmd.id) continue;
    try {
      if (cmd.type === 'send') {
        const out = await executeLocalSendCommand(cmd.payload || {});
        results.push({ commandId: cmd.id, ok: Boolean(out.payload?.ok), statusCode: out.statusCode, result: out.payload });
      } else if (cmd.type === 'holo-action') {
        const out = await executeLocalHoloCommand(cmd.payload || {});
        results.push({ commandId: cmd.id, ok: Boolean(out.payload?.ok), statusCode: out.statusCode, result: out.payload });
      } else if (cmd.type === 'manage-session' || cmd.type === 'manage_session') {
        const out = await executeLocalManageSession(cmd.payload || {});
        results.push({ commandId: cmd.id, ok: Boolean(out.payload?.ok), statusCode: out.statusCode, result: out.payload });
      } else if (cmd.type === 'get-session') {
        const detail = await getLocalSessionDetail(String(cmd.payload?.conversationId || ''));
        results.push({
          commandId: cmd.id,
          ok: Boolean(detail),
          statusCode: detail ? 200 : 404,
          result: detail ? { ok: true, session: detail } : { ok: false, error: '未找到该会话' },
        });
      }
    } catch (err) {
      results.push({ commandId: cmd.id, ok: false, statusCode: 500, result: { ok: false, error: err.message } });
    }
  }
  if (results.length > 0) {
    await sendHeartbeatToHubs(results);
  }
}

async function sendHeartbeatToHubs(commandResults = undefined) {
  if (dynamicHubUrls.size === 0) return false;
  lastHeartbeatAt = Date.now();
  const [presence, localSess] = await Promise.all([
    getLocalAgyPresence(false),
    ROLE === 'hub' ? Promise.resolve({ sessions: [] }) : getLocalSessions(),
  ]);
  const payload = {
    nodeUid: NODE_UID,
    deviceName: DEVICE_NAME,
    role: ROLE,
    port: PORT,
    tlsEnabled: tlsMuxActive,
    addresses: getLanAddresses().map((a) => a.address),
    ...presence,
    sessions: localSess.sessions,
    ...(Array.isArray(commandResults) && commandResults.length > 0 ? { commandResults } : {}),
  };
  const headers = buildPeerAuthHeaders(null, { 'Content-Type': 'application/json' });

  let anyOk = false;
  const pulled = [];
  await Promise.all(
    Array.from(dynamicHubUrls).map(async (hubUrl) => {
      try {
        const res = await fetchJsonWithTimeout(`${hubUrl}/api/register-node`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        }, 3000);
        if (res.ok) {
          anyOk = true;
          if (Array.isArray(res.data?.pendingCommands) && res.data.pendingCommands.length > 0) {
            pulled.push(...res.data.pendingCommands);
          }
        }
      } catch {}
    }),
  );

  if (pulled.length > 0 && !commandResults) {
    processPulledCommands(pulled).catch(() => {});
  }
  return anyOk;
}

function scheduleImmediateHeartbeat() {
  if (dynamicHubUrls.size === 0) return;
  const elapsed = Date.now() - lastHeartbeatAt;
  if (elapsed > 1200) {
    sendHeartbeatToHubs().catch(() => {});
    return;
  }
  if (heartbeatDebounceTimer) return;
  heartbeatDebounceTimer = setTimeout(() => {
    heartbeatDebounceTimer = null;
    sendHeartbeatToHubs().catch(() => {});
  }, 350);
}

// --- Gentle Single-Packet UDP LAN Broadcast Announcement ---

let udpSocket = null;

function broadcastUdpPacket(payload) {
  if (!udpSocket) return;
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  for (const bcast of getDirectedBroadcastAddresses()) {
    try {
      udpSocket.send(buf, 0, buf.length, DISCOVERY_UDP_PORT, bcast);
    } catch {}
  }
}

function startDiscoveryEngine() {
  if (!DISCOVERY_ENABLED) return;

  try {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', (err) => {
      console.warn(`[discovery] UDP port ${DISCOVERY_UDP_PORT} unavailable (${err.code || err.message}); HTTP heartbeats remain active.`);
      try { sock.close(); } catch {}
      udpSocket = null;
    });

    sock.on('message', async (msg, rinfo) => {
      let data;
      try {
        data = JSON.parse(msg.toString('utf8'));
      } catch {
        return;
      }
      if (!data || data.service !== 'agy-mobile-remote' || data.nodeUid === NODE_UID) return;

      const senderIp = normalizeRemoteIp(rinfo.address);
      const senderPort = Number(data.port) || PORT;
      const scheme = data.tlsEnabled ? 'https' : 'http';

      if (data.type === 'hub_whois' && ROLE !== 'hub') {
        dynamicHubUrls.add(`${scheme}://${senderIp}:${senderPort}`);
        sendHeartbeatToHubs().catch(() => {});
      } else if (data.type === 'node_announce' && ROLE !== 'agent') {
        const ping = await probeCandidatePing(`${scheme}://${senderIp}:${senderPort}`, 1000)
          || await probeCandidatePing(`http://${senderIp}:${senderPort}`, 1000);
        if (ping) {
          upsertDiscoveredNode(ping, 'udp_lan');
        }
      }
    });

    sock.bind(DISCOVERY_UDP_PORT, '0.0.0.0', () => {
      try {
        sock.setBroadcast(true);
        udpSocket = sock;
        emitUdpBeacon().catch(() => {});
      } catch {}
    });
  } catch {}

  async function emitUdpBeacon() {
    if (!udpSocket) return;
    const presence = await getLocalAgyPresence(false);
    if (ROLE === 'hub') {
      broadcastUdpPacket({
        service: 'agy-mobile-remote',
        type: 'hub_whois',
        nodeUid: NODE_UID,
        deviceName: DEVICE_NAME,
        port: PORT,
        tlsEnabled: tlsMuxActive,
        ts: Date.now(),
      });
    } else {
      broadcastUdpPacket({
        service: 'agy-mobile-remote',
        type: 'node_announce',
        nodeUid: NODE_UID,
        deviceName: DEVICE_NAME,
        port: PORT,
        tlsEnabled: tlsMuxActive,
        hasLocalAgy: presence.hasLocalAgy,
        lsConnected: presence.lsConnected,
        ts: Date.now(),
      });
    }
  }

  setInterval(() => { emitUdpBeacon().catch(() => {}); }, 15_000).unref();
  setTimeout(() => { sendHeartbeatToHubs().catch(() => {}); }, 400).unref();
  setInterval(() => { sendHeartbeatToHubs().catch(() => {}); }, 4_000).unref();
}

// ============================================================================
// Self-Signed HTTPS Certificate Auto-Generator (Single-Port TLS Mux on 19541)
// ============================================================================

function derLen(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, contentBuf) {
  return Buffer.concat([Buffer.from([tag]), derLen(contentBuf.length), contentBuf]);
}

function derSeq(...items) {
  return derTag(0x30, Buffer.concat(items));
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const out = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i];
    if (val === 0) {
      out.push(0);
      continue;
    }
    const stack = [];
    while (val > 0) {
      stack.unshift(val & 0x7f);
      val >>>= 7;
    }
    for (let j = 0; j < stack.length - 1; j += 1) stack[j] |= 0x80;
    out.push(...stack);
  }
  return derTag(0x06, Buffer.from(out));
}

function formatAsn1UtcTime(date) {
  const pad = (v) => String(v).padStart(2, '0');
  const yy = pad(date.getUTCFullYear() % 100);
  return derTag(
    0x17,
    Buffer.from(
      `${yy}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`,
      'ascii',
    ),
  );
}

function generateSelfSignedCertPureNode(commonName, dnsNames, ipv4List) {
  const { publicKey: spkiDer, privateKey: privateKeyPem } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const serialRaw = crypto.randomBytes(16);
  serialRaw[0] = (serialRaw[0] & 0x7f) | 0x01;
  const serialDer = derTag(0x02, serialRaw);
  const sha256RsaAlg = derSeq(derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));
  const nameDer = derSeq(
    derTag(0x31, derSeq(derOid('2.5.4.3'), derTag(0x0c, Buffer.from(commonName, 'utf8')))),
  );

  const now = new Date(Date.now() - 60_000);
  const exp = new Date(now.getTime() + 3650 * 24 * 3600 * 1000);
  const validityDer = derSeq(formatAsn1UtcTime(now), formatAsn1UtcTime(exp));

  const sanItems = [];
  for (const d of dnsNames) {
    if (/^[A-Za-z0-9.-]+$/.test(d)) {
      sanItems.push(derTag(0x82, Buffer.from(d, 'ascii')));
    }
  }
  for (const ip of ipv4List) {
    const octets = ip.split('.').map(Number);
    if (octets.length === 4 && octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      sanItems.push(derTag(0x87, Buffer.from(octets)));
    }
  }

  const basicConstraintsExt = derSeq(derOid('2.5.29.19'), derTag(0x04, derSeq()));
  const extKeyUsageExt = derSeq(
    derOid('2.5.29.37'),
    derTag(0x04, derSeq(derOid('1.3.6.1.5.5.7.3.1'))),
  );
  const sanExt = derSeq(derOid('2.5.29.17'), derTag(0x04, derSeq(...sanItems)));
  const extensionsDer = derTag(0xa3, derSeq(basicConstraintsExt, extKeyUsageExt, sanExt));

  const tbsDer = derSeq(
    derTag(0xa0, Buffer.from([0x02, 0x01, 0x02])),
    serialDer,
    sha256RsaAlg,
    nameDer,
    validityDer,
    nameDer,
    spkiDer,
    extensionsDer,
  );

  const signature = crypto.sign('sha256', tbsDer, privateKeyPem);
  const sigBitString = derTag(0x03, Buffer.concat([Buffer.from([0x00]), signature]));
  const certDer = derSeq(tbsDer, sha256RsaAlg, sigBitString);
  const b64Lines = (certDer.toString('base64').match(/.{1,64}/g) || []).join('\n');
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64Lines}\n-----END CERTIFICATE-----\n`;
  return { certPem, keyPem: privateKeyPem };
}

function resolveOpenSslBinary() {
  if (process.platform !== 'win32') return 'openssl';
  const winCandidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'openssl.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'usr', 'bin', 'openssl.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'OpenSSL-Win64', 'bin', 'openssl.exe'),
  ];
  for (const candidate of winCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'openssl';
}

function ensureSelfSignedTlsCert() {
  if (!ENABLE_TLS) return null;
  const certPath = path.join(CERTS_DIR, 'cert.pem');
  const keyPath = path.join(CERTS_DIR, 'key.pem');

  try {
    if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
      return {
        cert: fs.readFileSync(certPath),
        key: fs.readFileSync(keyPath),
      };
    }

    fs.mkdirSync(CERTS_DIR, { recursive: true });
    const cleanCn = DEVICE_NAME.replace(/[^a-zA-Z0-9._-]/g, '') || 'KemiHolo-Web-Hub';
    const cleanHost = os.hostname().replace(/[^a-zA-Z0-9.-]/g, '');
    const dnsList = Array.from(new Set(['localhost', ...(cleanHost ? [cleanHost] : [])]));
    const ipList = Array.from(new Set(['127.0.0.1', ...getLanAddresses().map((a) => a.address)]));
    const sanEntries = [
      ...dnsList.map((d) => `DNS:${d}`),
      ...ipList.map((ip) => `IP:${ip}`),
    ];
    const sanValue = sanEntries.join(',');

    let generated = false;
    try {
      execFileSync(
        resolveOpenSslBinary(),
        [
          'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256',
          '-days', '3650',
          '-keyout', keyPath,
          '-out', certPath,
          '-subj', `/CN=${cleanCn}`,
          '-addext', `subjectAltName=${sanValue}`,
        ],
        { stdio: 'ignore', timeout: 8000 },
      );
      generated = fs.existsSync(certPath) && fs.existsSync(keyPath);
    } catch {
      generated = false;
    }

    // Zero-dependency pure node:crypto X.509v3 fallback (e.g. bare Windows PC without Git/OpenSSL installed)
    if (!generated) {
      const pure = generateSelfSignedCertPureNode(cleanCn, dnsList, ipList);
      fs.writeFileSync(keyPath, pure.keyPem, { encoding: 'utf8', mode: 0o600 });
      fs.writeFileSync(certPath, pure.certPem, { encoding: 'utf8' });
    }

    if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
      return {
        cert: fs.readFileSync(certPath),
        key: fs.readFileSync(keyPath),
      };
    }
  } catch (err) {
    console.warn(`[tls] Self-signed TLS cert skipped (${err.message})`);
  }
  return null;
}

// ============================================================================
// Local Dispatch Helpers (Clipboard & Inbox Queue)
// ============================================================================

function copyToClipboard(text) {
  return new Promise((resolve) => {
    const platform = process.platform;
    if (platform === 'win32') {
      const child = execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $input | Out-String -Stream | Set-Clipboard'],
        { timeout: 3000 },
        (err) => resolve(!err),
      );
      if (child.stdin) {
        child.stdin.write(text, 'utf8');
        child.stdin.end();
      }
    } else if (platform === 'darwin') {
      const child = execFile('pbcopy', [], { timeout: 3000 }, (err) => resolve(!err));
      if (child.stdin) {
        child.stdin.write(text, 'utf8');
        child.stdin.end();
      }
    } else {
      resolve(false);
    }
  });
}

async function appendToInbox(item) {
  let list = [];
  try {
    const raw = await fsp.readFile(INBOX_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    list = [];
  }
  list.unshift(item);
  if (list.length > 50) list = list.slice(0, 50);
  await fsp.mkdir(path.dirname(INBOX_FILE), { recursive: true });
  await fsp.writeFile(INBOX_FILE, JSON.stringify(list, null, 2), 'utf8');
}

// ============================================================================
// Multi-Device Snapshot, Wearable/TV Compact Formatter & Device Alias Helpers
// ============================================================================

function truncateWearSafe(rawText, maxLen = 28) {
  const cleaned = String(rawText || '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/g, ' ')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, ' ')
    .replace(/<\/?USER_REQUEST>/g, ' ')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*?\[KEMI_ROLE_CARD_END\]\s*/g, ' ')
    .replace(/\[KEMI_ROLE_CARD_START\][\s\S]*$/g, ' ')
    .replace(/```[\s\S]*?```/g, '[代码]')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  let acc = '';
  for (const ch of cleaned) {
    if (acc.length + ch.length + 1 > maxLen) break;
    acc += ch;
  }
  return `${acc}…`;
}

function compactWearDeviceName(rawName) {
  let s = String(rawName || '').trim();
  if (!s) return 'AGY';
  const strippedParen = s.replace(/\s*(?:（[^）]*）|\([^)]*\))\s*$/g, '').trim();
  if (strippedParen) s = strippedParen;
  const possMatch = /^[^の]{1,10}の(.+)$/.exec(s);
  if (possMatch && possMatch[1].trim()) {
    s = possMatch[1].trim();
  }
  return truncateWearSafe(s, 12) || 'AGY';
}

function matchesLocalDeviceAlias(rawTarget) {
  const t = String(rawTarget || '').trim();
  if (!t) return false;
  if (t === 'local' || t === NODE_UID) return true;
  const tLow = t.toLowerCase();
  return (
    tLow === DEVICE_NAME.toLowerCase() ||
    tLow === compactWearDeviceName(DEVICE_NAME).toLowerCase()
  );
}

function findPeerByTarget(peers, rawTarget, fallbackConvId = '') {
  if (!Array.isArray(peers) || peers.length === 0) return null;
  const t = String(rawTarget || '').trim();
  if (t) {
    const tLow = t.toLowerCase();
    const matched = peers.find(
      (p) =>
        p.id === t ||
        p.nodeUid === t ||
        String(p.name || '').trim().toLowerCase() === tLow ||
        compactWearDeviceName(p.name || '').toLowerCase() === tLow,
    );
    if (matched) return matched;
  }
  if (fallbackConvId) {
    const owner = peers.find(
      (p) =>
        Array.isArray(p.pushedSessions) &&
        p.pushedSessions.some((s) => s.id === fallbackConvId),
    );
    if (owner) return owner;
  }
  return null;
}

function resolveTierModelId(rawModel, rawFamily, rawEffort) {
  const explicit = String(rawModel || '').trim();
  if (explicit) return explicit;
  const fam = String(rawFamily || '').trim().toLowerCase();
  const rawEff = String(rawEffort || 'medium').trim().toLowerCase();
  const eff = ['low', 'medium', 'high', 'xhigh'].includes(rawEff) ? rawEff : 'medium';
  if (fam === 'carbon') return `gemini-4-carbon-${eff === 'xhigh' ? 'high' : eff}`;
  if (fam === 'hydrogen') return `gemini-4-hydrogen-${eff}`;
  if (fam === 'neon') return `gemini-4-neon-${eff}`;
  return `gemini-helium-${eff}`;
}

function classifyPlanTier(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/\bultra\b/i.test(s)) return 'ultra';
  if (/\b(team|teams|enterprise|business)\b/i.test(s) && !/^TEAMS_TIER_PRO$/i.test(s)) return 'teams';
  if (/\bpro\b/i.test(s)) return 'pro';
  if (/\bfree\b/i.test(s)) return 'free';
  return 'standard';
}

function resolvePlanFromUserStatus(userStatus) {
  if (!userStatus || typeof userStatus !== 'object') {
    return { planName: null, planTier: null };
  }
  const tierId = String(userStatus.userTier?.id || '').trim();
  const tierName = String(
    userStatus.userTier?.name ||
      userStatus.userTier?.tierName ||
      userStatus.userTier?.description ||
      '',
  ).trim();
  const legacyPlanName = String(userStatus.planStatus?.planInfo?.planName || '').trim();
  const teamsTier = String(userStatus.planStatus?.planInfo?.teamsTier || '').trim();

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
      planTier: classifyPlanTier(tierName) || classifyPlanTier(tierId) || 'standard',
    };
  }
  if (legacyPlanName) {
    return {
      planName: legacyPlanName,
      planTier: classifyPlanTier(legacyPlanName) || classifyPlanTier(teamsTier) || 'standard',
    };
  }
  return { planName: null, planTier: null };
}

function pickBestPlanInfo(...candidates) {
  const rank = { ultra: 5, teams: 4, pro: 3, standard: 2, free: 1 };
  let bestName = null;
  let bestTier = null;
  let bestScore = 0;
  for (const c of candidates) {
    if (!c) continue;
    const name = String(c.planName || '').trim();
    if (!name) continue;
    const tier =
      classifyPlanTier(name) ||
      classifyPlanTier(typeof c.planTier === 'string' ? c.planTier : '') ||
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

let cachedLocalQuotaFallback = { quotaGroups: [], planName: null, planTier: null, fetchedAt: 0 };

async function getLocalQuotaGroupsFallback() {
  const now = Date.now();
  if (now - cachedLocalQuotaFallback.fetchedAt < 30_000) {
    return cachedLocalQuotaFallback;
  }
  try {
    const [qRes, uRes] = await Promise.all([
      callLsRpc('/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary', {}, 1600),
      callLsRpc('/exa.language_server_pb.LanguageServerService/GetUserStatus', {}, 1400),
    ]);
    const rawGroups = qRes.data?.response?.groups || qRes.data?.groups;
    const quotaGroups = [];
    if (qRes.ok && Array.isArray(rawGroups)) {
      for (const grp of rawGroups) {
        const rawTitle = String(grp?.displayName || '').trim();
        const isGemini = /gemini/i.test(rawTitle);
        const groupId = isGemini ? 'gemini' : 'claude_gpt';
        const buckets = (Array.isArray(grp?.buckets) ? grp.buckets : []).map((b) => {
          const bid = String(b?.bucketId || b?.window || '').trim();
          const win = String(b?.window || (bid.includes('5h') ? '5h' : 'weekly')).trim();
          const frac = typeof b?.remainingFraction === 'number' ? b.remainingFraction : 1;
          const pct = Math.max(0, Math.min(100, Math.round(frac * 100)));
          return {
            bucketId: bid || `${groupId}-${win}`,
            window: win,
            shortLabel: win === '5h' ? '5h limit' : 'Weekly limit',
            zhLabel: win === '5h' ? '5小时线' : '周线',
            remainingFraction: frac,
            remainingPercent: pct,
            tier: pct > 50 ? 'high' : pct >= 20 ? 'medium' : 'low',
            resetTime: b?.resetTime || null,
          };
        });
        buckets.sort((a, b) => (a.window === 'weekly' ? -1 : b.window === 'weekly' ? 1 : 0));
        if (buckets.length > 0) {
          quotaGroups.push({
            groupId,
            title: rawTitle || (isGemini ? 'Gemini Models' : 'Claude and GPT models'),
            zhSubtitle: isGemini ? 'Gemini 全系列共享额度' : 'Claude & GPT 第三方模型',
            buckets,
          });
        }
      }
    }
    const resolvedPlan = uRes.ok
      ? resolvePlanFromUserStatus(uRes.data?.userStatus)
      : { planName: null, planTier: null };
    const mergedPlan = pickBestPlanInfo(resolvedPlan, cachedLocalQuotaFallback);
    cachedLocalQuotaFallback = {
      quotaGroups,
      planName: mergedPlan.planName,
      planTier: mergedPlan.planTier,
      fetchedAt: now,
    };
  } catch {
    cachedLocalQuotaFallback = { ...cachedLocalQuotaFallback, fetchedAt: now };
  }
  return cachedLocalQuotaFallback;
}

function buildWearCompactQuotas(quotaGroups) {
  if (!Array.isArray(quotaGroups) || quotaGroups.length === 0) return [];
  const toPct = (bucket) => {
    if (!bucket) return 100;
    const raw =
      bucket.remainingPercent !== undefined
        ? Number(bucket.remainingPercent)
        : typeof bucket.remainingFraction === 'number'
          ? Math.round(bucket.remainingFraction * 100)
          : 100;
    return Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : 100;
  };

  return quotaGroups.map((grp) => {
    const title = String(grp?.title || '');
    const isGemini = grp?.groupId === 'gemini' || /gemini/i.test(title);
    const isClaude = !isGemini && (grp?.groupId === 'claude_gpt' || /claude|gpt/i.test(title));
    const name = isGemini
      ? 'Gemini'
      : isClaude
        ? 'Claude'
        : truncateWearSafe(title || grp?.groupId || 'Model', 10);
    const buckets = Array.isArray(grp?.buckets) ? grp.buckets : [];
    const weeklyBucket = buckets.find(
      (b) => b?.window === 'weekly' || /week/i.test(String(b?.bucketId || b?.shortLabel || '')),
    );
    const h5Bucket = buckets.find(
      (b) => b?.window === '5h' || /5h|hour/i.test(String(b?.bucketId || b?.shortLabel || '')),
    );
    return {
      name,
      w: toPct(weeklyBucket),
      h5: toPct(h5Bucket),
      wResetTime: weeklyBucket?.resetTime || null,
      h5ResetTime: h5Bucket?.resetTime || null,
      wResetText: weeklyBucket?.resetText || '',
      h5ResetText: h5Bucket?.resetText || '',
    };
  });
}

function resolveWearSessionState(session) {
  if (!session || session.cachedOffline) {
    return { st: 'idle', sub: 0 };
  }
  const act = session.liveActivity;
  let freshAct = null;
  if (act && act.state && act.state !== 'idle') {
    const updMs =
      typeof act.updatedAt === 'number' ? act.updatedAt : Date.parse(String(act.updatedAt || ''));
    const ageMs = Number.isFinite(updMs) ? Date.now() - updMs : 0;
    const expired =
      (act.state === 'celebrate' && ageMs > 5500) ||
      ((act.state === 'thinking' || act.state === 'working' || act.state === 'subagents') &&
        session.runState !== 'RUN_STATE_RUNNING' &&
        ageMs > 25_000);
    if (!expired) freshAct = act;
  }

  const rawSub = Math.max(
    0,
    Math.round(Number(freshAct?.subagentCount ?? session.subagentCount ?? 0)),
  );

  let st = 'idle';
  if (freshAct) {
    const rawSt = String(freshAct.state || '').trim().toLowerCase();
    if (rawSt === 'error' || rawSt === 'waiting_input' || rawSt === 'celebrate') {
      st = rawSt;
    } else if (rawSub > 0) {
      st = 'subagents';
    } else if (VALID_HOLO_STATES.has(rawSt)) {
      st = rawSt;
    } else {
      st = 'working';
    }
  } else if (session.runState === 'RUN_STATE_RUNNING') {
    st = rawSub > 0 ? 'subagents' : 'thinking';
  }

  const sub = st === 'idle' || st === 'celebrate' ? 0 : rawSub;
  return { st, sub };
}

async function collectMultiDeviceSnapshot({ localOnly = false } = {}) {
  const [local, holo] = await Promise.all([
    getLocalSessions(),
    ROLE === 'hub' ? Promise.resolve({ holoOnline: false, holoState: null }) : getKemiHoloStatus(false),
  ]);
  const includeLocalWorkstation = ROLE !== 'hub' || local.hasLocalAgy;
  const localActiveCount = local.sessions.filter((s) => !s.archived).length;
  const localArchivedCount = local.sessions.filter((s) => Boolean(s.archived)).length;
  const localNodeStatus = {
    id: 'local',
    nodeUid: NODE_UID,
    name: DEVICE_NAME,
    url: `http://127.0.0.1:${PORT}`,
    isLocal: true,
    isHubServer: ROLE === 'hub',
    autoDiscovered: false,
    discoveryMethod: 'local',
    online: true,
    hasLocalAgy: local.hasLocalAgy,
    lsConnected: local.lsConnected,
    holoOnline: holo.holoOnline,
    holoState: holo.holoState,
    activeSessionCount: localActiveCount,
    archivedCount: localArchivedCount,
  };

  if (localOnly) {
    const localQuota = local.lsConnected ? await getLocalQuotaGroupsFallback() : null;
    return {
      local,
      holo,
      includeLocalWorkstation,
      localActiveCount,
      localArchivedCount,
      localNodeStatus: {
        ...localNodeStatus,
        planName: localQuota?.planName || null,
        planTier: localQuota?.planTier || null,
      },
      planName: localQuota?.planName || null,
      planTier: localQuota?.planTier || null,
      quotaGroups: localQuota?.quotaGroups || [],
    };
  }

  const peerNodes = await getCombinedPeerNodes();
  const peerResults = await Promise.all(peerNodes.map((node) => fetchPeerSessions(node)));
  const allNodes = [
    ...(includeLocalWorkstation ? [localNodeStatus] : []),
    ...peerResults.map((r) => ({
      ...r.nodeStatus,
      activeSessionCount: r.sessions.filter((s) => !s.archived).length,
      archivedCount: r.sessions.filter((s) => Boolean(s.archived)).length,
    })),
  ];
  const allSessions = [
    ...(includeLocalWorkstation ? local.sessions : []),
    ...peerResults.flatMap((r) => r.sessions),
  ].map((s) => ({
    ...s,
    archived: Boolean(s.archived),
    deviceId: s.deviceId || 'local',
    deviceName: s.deviceName || DEVICE_NAME,
  }));

  allSessions.sort((a, b) => {
    const ta = Date.parse(a.updateTime || '') || 0;
    const tb = Date.parse(b.updateTime || '') || 0;
    return tb - ta;
  });

  const anyLsConnected = local.lsConnected || peerResults.some((r) => r.nodeStatus.lsConnected);
  const anyHoloOnline = holo.holoOnline || peerResults.some((r) => r.nodeStatus.holoOnline);

  const quotaDonor =
    peerResults.find(
      (r) =>
        r.nodeStatus.online &&
        r.nodeStatus.lsConnected &&
        Array.isArray(r.nodeStatus.quotaGroups) &&
        r.nodeStatus.quotaGroups.length > 0,
    )?.nodeStatus ||
    peerResults.find(
      (r) => Array.isArray(r.nodeStatus.quotaGroups) && r.nodeStatus.quotaGroups.length > 0,
    )?.nodeStatus ||
    null;

  let quotaGroups = quotaDonor?.quotaGroups || [];
  let quotaSourceDevice = quotaDonor?.name || null;
  const localQuota = local.lsConnected ? await getLocalQuotaGroupsFallback() : null;

  if (quotaGroups.length === 0 && localQuota && localQuota.quotaGroups.length > 0) {
    quotaGroups = localQuota.quotaGroups;
    quotaSourceDevice = DEVICE_NAME;
  }

  const bestPlan = pickBestPlanInfo(
    quotaDonor ? { planName: quotaDonor.planName, planTier: quotaDonor.planTier } : null,
    ...peerResults
      .filter((r) => r.nodeStatus.online)
      .map((r) => ({ planName: r.nodeStatus.planName, planTier: r.nodeStatus.planTier })),
    ...peerResults.map((r) => ({ planName: r.nodeStatus.planName, planTier: r.nodeStatus.planTier })),
    localQuota ? { planName: localQuota.planName, planTier: localQuota.planTier } : null,
  );
  const planName = bestPlan.planName;
  const planTier = bestPlan.planTier;

  const audioDonor =
    peerResults.find(
      (r) =>
        r.nodeStatus.online &&
        r.nodeStatus.desktopAudio &&
        (r.nodeStatus.desktopAudio.audioActive || r.nodeStatus.desktopAudio.nowPlaying?.playing),
    )?.nodeStatus ||
    peerResults.find((r) => r.nodeStatus.online && r.nodeStatus.desktopAudio)?.nodeStatus ||
    null;

  return {
    local,
    holo,
    includeLocalWorkstation,
    localActiveCount,
    localArchivedCount,
    localNodeStatus,
    allNodes,
    allSessions,
    anyLsConnected,
    anyHoloOnline,
    planName,
    planTier,
    quotaSourceDevice,
    quotaGroups,
    desktopAudio: audioDonor?.desktopAudio
      ? { ...audioDonor.desktopAudio, deviceName: audioDonor.name }
      : null,
    activeSessionCount: allSessions.filter((s) => !s.archived).length,
    archivedCount: allSessions.filter((s) => Boolean(s.archived)).length,
  };
}

async function fetchPeerSessionDetail(peer, sessionId, wantFresh = false) {
  if (!peer) {
    return { ok: false, statusCode: 404, error: '未找到目标设备节点' };
  }
  if (peer.directReachable !== false && peer.url) {
    const headers = buildPeerAuthHeaders(peer);
    try {
      const peerRes = await fetchJsonWithTimeout(
        `${peer.url}/api/sessions/${encodeURIComponent(sessionId)}?device=local`,
        { headers },
        2400,
      );
      if (peerRes.ok && peerRes.data?.session) {
        const enrichedSession = {
          ...peerRes.data.session,
          deviceId: peer.id,
          deviceName: peer.name || peerRes.data.session?.deviceName,
        };
        const rec = peer.nodeUid ? discoveredNodes.get(peer.nodeUid) : null;
        if (rec && Array.isArray(rec.pushedSessions)) {
          const idx = rec.pushedSessions.findIndex((s) => s.id === sessionId);
          if (idx >= 0) rec.pushedSessions[idx] = enrichedSession;
        }
        return { ok: true, statusCode: 200, session: enrichedSession };
      }
    } catch {}
  }

  const cached = Array.isArray(peer.pushedSessions)
    ? peer.pushedSessions.find((s) => s.id === sessionId)
    : null;
  const cachedHasMessages = Array.isArray(cached?.recentMessages) && cached.recentMessages.length > 0;

  // One-way NAT tunnel_push node: pull full thread when fresh=1 or cached messages are not hydrated yet
  if (
    (wantFresh || !cachedHasMessages) &&
    peer.nodeUid &&
    peer.lastSeenAt &&
    Date.now() - peer.lastSeenAt < 35_000
  ) {
    const pullRes = await enqueueNodeCommand(
      peer.nodeUid,
      'get-session',
      { conversationId: sessionId },
      3500,
    );
    if (!pullRes.timedOut && pullRes.ack?.result?.session) {
      const pulledSession = {
        ...pullRes.ack.result.session,
        deviceId: peer.id,
        deviceName: peer.name,
      };
      const rec = discoveredNodes.get(peer.nodeUid);
      if (rec && Array.isArray(rec.pushedSessions)) {
        const idx = rec.pushedSessions.findIndex((s) => s.id === sessionId);
        if (idx >= 0) rec.pushedSessions[idx] = pulledSession;
        else rec.pushedSessions.unshift(pulledSession);
      }
      return { ok: true, statusCode: 200, session: pulledSession, via: 'heartbeat_pull' };
    }
  }

  if (cached) {
    return {
      ok: true,
      statusCode: 200,
      session: { ...cached, deviceId: peer.id, deviceName: peer.name },
    };
  }
  return { ok: false, statusCode: 502, error: '无法从远端节点获取会话详情' };
}

async function fetchClusterSessionDetail(sessionId, rawTargetDevice = '', wantFresh = false) {
  const rawTarget = String(rawTargetDevice || '').trim();
  const isExplicitLocal = matchesLocalDeviceAlias(rawTarget);
  const peers = await getCombinedPeerNodes();

  if (rawTarget && !isExplicitLocal) {
    const peer = findPeerByTarget(peers, rawTarget, sessionId);
    if (!peer) {
      return { ok: false, statusCode: 404, error: '未找到目标设备节点' };
    }
    return fetchPeerSessionDetail(peer, sessionId, wantFresh);
  }

  const localDetail = await getLocalSessionDetail(sessionId);
  if (localDetail) {
    return { ok: true, statusCode: 200, session: localDetail };
  }

  // Auto-fallback to peer owner when targetDevice was omitted or 'local' was defaulted on Hub
  const ownerPeer = findPeerByTarget(peers, '', sessionId);
  if (ownerPeer) {
    return fetchPeerSessionDetail(ownerPeer, sessionId, wantFresh);
  }

  return { ok: false, statusCode: 404, error: '未找到该会话' };
}

// ============================================================================
// HTTP / HTTPS API Router
// ============================================================================

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;

  if (!isSameOriginRequest(req)) {
    return sendJson(res, 403, {
      ok: false,
      error: '禁止跨源 API 请求 (Cross-Origin Request Blocked)',
    });
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Public discovery beacon (zero sensitive session data)
  if (pathname === '/api/ping' && req.method === 'GET') {
    const presence = await getLocalAgyPresence(false);
    return sendJson(res, 200, {
      ok: true,
      service: 'agy-mobile-remote',
      version: '3.0.0',
      nodeUid: NODE_UID,
      deviceName: DEVICE_NAME,
      role: ROLE,
      port: PORT,
      tlsEnabled: tlsMuxActive,
      authRequired: Boolean(currentRemotePin),
      ...presence,
    });
  }

  // Public health endpoint
  if (pathname === '/api/health' && req.method === 'GET') {
    const presence = await getLocalAgyPresence(false);
    return sendJson(res, 200, {
      ok: true,
      version: '3.0.0',
      nodeUid: NODE_UID,
      deviceName: DEVICE_NAME,
      role: ROLE,
      port: PORT,
      tlsEnabled: tlsMuxActive,
      authRequired: Boolean(currentRemotePin),
      lsConfigured: presence.lsConnected,
      lsConnected: presence.lsConnected,
      lsSource: presence.lsSource,
      hasLocalAgy: presence.hasLocalAgy,
      agyRunning: presence.agyRunning,
      holoOnline: presence.holoOnline,
      holoState: presence.holoState,
      discoveredPeers: discoveredNodes.size,
      lanAddresses: getLanAddresses(),
      timestamp: new Date().toISOString(),
    });
  }

  // POST /api/admin/change-pin (Live hot-update of custom alphanumeric+symbol PIN persisted to hub-auth.json)
  // Isolated from background /api/sessions polling rate-limit map so editing local PIN never 429-locks out change-pin!
  if (pathname === '/api/admin/change-pin' && req.method === 'POST') {
    const clientIp = getClientIp(req);
    const rate = checkRateLimit(clientIp, failedAdminPinAttempts);
    if (rate.limited) {
      return sendJson(
        res,
        429,
        {
          ok: false,
          rateLimited: true,
          retryAfterSec: rate.retryAfterSec,
          error: `修改 PIN 验证失败次数过多，请在 ${rate.retryAfterSec} 秒后重试`,
        },
        { 'Retry-After': String(rate.retryAfterSec) }
      );
    }

    let body;
    try {
      body = await readJsonBody(req, 32 * 1024);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }

    if (currentRemotePin) {
      const bodyCurrentPin = typeof body?.currentPin === 'string' ? body.currentPin.trim() : '';
      const validByHeader = checkPinAuth(req);
      const validByBody = bodyCurrentPin ? safeEqual(bodyCurrentPin, currentRemotePin) : false;
      if (!validByHeader && !validByBody) {
        const failState = recordPinFailure(clientIp, failedAdminPinAttempts);
        return sendJson(res, 401, {
          ok: false,
          authRequired: true,
          remainingAttempts: Math.max(0, PIN_MAX_FAILURES - failState.count),
          error: '当前 PIN 密钥验证失败',
        });
      }
    }

    const newPin = typeof body?.newPin === 'string' ? body.newPin.trim() : '';
    if (!CUSTOM_PIN_RE.test(newPin)) {
      return sendJson(res, 400, {
        ok: false,
        error: '新 PIN 密钥需为 4~64 位英文大小写、数字或可见符号（不含空格）',
      });
    }

    currentRemotePin = newPin;
    await fsp.mkdir(path.dirname(HUB_AUTH_FILE), { recursive: true });
    await fsp.writeFile(
      HUB_AUTH_FILE,
      JSON.stringify({ pin: newPin, updatedAt: new Date().toISOString() }, null, 2),
      { encoding: 'utf8', mode: 0o600 }
    );
    try {
      await fsp.chmod(HUB_AUTH_FILE, 0o600);
    } catch {}
    failedPinAttempts.clear();
    failedAdminPinAttempts.clear();

    return sendJson(res, 200, {
      ok: true,
      message: 'PIN updated',
    });
  }

  // Localhost CLI bypass for local AGY hook & `/上线` (strictly 127.0.0.1/::1 with NO Origin header)
  const localCliBypass = isTrustedLocalLoopbackCli(req)
    && (pathname === '/api/hook-event' || pathname === '/api/refresh-ls' || pathname === '/api/inbox');

  if (currentRemotePin && !localCliBypass) {
    const clientIp = getClientIp(req);
    const rate = checkRateLimit(clientIp);
    if (rate.limited) {
      return sendJson(
        res,
        429,
        {
          ok: false,
          rateLimited: true,
          retryAfterSec: rate.retryAfterSec,
          error: `PIN 验证失败次数过多，请在 ${rate.retryAfterSec} 秒后重试`,
        },
        { 'Retry-After': String(rate.retryAfterSec) },
      );
    }

    if (!checkPinAuth(req)) {
      const failState = recordPinFailure(clientIp);
      if (failState.count >= PIN_MAX_FAILURES) {
        const retryAfterSec = Math.max(1, Math.ceil((failState.resetAt - Date.now()) / 1000));
        return sendJson(
          res,
          429,
          {
            ok: false,
            rateLimited: true,
            retryAfterSec,
            error: `PIN 验证失败次数过多，请在 ${retryAfterSec} 秒后重试`,
          },
          { 'Retry-After': String(retryAfterSec) },
        );
      }
      return sendJson(res, 401, {
        ok: false,
        authRequired: true,
        remainingAttempts: Math.max(0, PIN_MAX_FAILURES - failState.count),
        error: '需要有效的 PIN 码 (X-Remote-Pin 请求头)',
      });
    }

    failedPinAttempts.delete(clientIp);
  }

  // POST /api/hook-event (Live granular lifecycle events from AGY Plugin Hook)
  if (pathname === '/api/hook-event' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const rawConvId = String(body.conversationId || body.rootConversationId || '').trim();
    if (rawConvId && isSystemSwarmDaemonConversation(rawConvId)) {
      return sendJson(res, 200, { ok: true, ignored: 'system_swarm_daemon' });
    }
    const rawTool = String(body.toolName || '').trim();
    if (rawTool === 'update_focus' || rawTool === 'update_steps') {
      return sendJson(res, 200, { ok: true, ignored: 'metadata_tool' });
    }
    const actorRole = body.actorRole === 'subagent' ? 'subagent' : 'main';
    const rawState = String(body.state || '').trim().toLowerCase();
    if (actorRole === 'main' && rawState === 'celebrate' && rawConvId) {
      const liveSubs = await countRunningChildSubagents(rawConvId);
      if (liveSubs > 0) {
        body.handoffToSubagents = true;
        body.subagentCount = Math.max(Number(body.subagentCount) || 0, liveSubs);
      }
    }
    const entry = recordHookActivity(body);
    scheduleImmediateHeartbeat();
    return sendJson(res, 200, { ok: true, activity: getFreshActivity(entry) });
  }

  // POST /api/refresh-ls (Hot-update LS credentials & trigger instant remote hub registration for `/上线`)
  if (pathname === '/api/refresh-ls' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const lsAddress = String(body.lsAddress || '').trim();
    const csrfToken = String(body.csrfToken || '').trim();
    const projectId = String(body.projectId || '').trim();
    if (lsAddress && csrfToken) {
      runtimeLsOverride = { address: lsAddress, csrfToken, projectId };
    }
    const ls = await discoverLocalLsConfig(true);
    const [localSess, holo, hubRegistered] = await Promise.all([
      getLocalSessions(),
      getKemiHoloStatus(true),
      body.triggerHeartbeat !== false ? sendHeartbeatToHubs() : Promise.resolve(false),
    ]);

    return sendJson(res, 200, {
      ok: true,
      deviceName: DEVICE_NAME,
      nodeUid: NODE_UID,
      lsConnected: ls.available,
      lsSource: ls.source,
      lsAddress: ls.address || null,
      sessionCount: localSess.sessions.length,
      holoOnline: holo.holoOnline,
      holoState: holo.holoState,
      hubRegistered,
      hubUrl: Array.from(dynamicHubUrls)[0] || null,
      pin: currentRemotePin || null,
    });
  }

  // POST /api/register-node (Push-in-Heartbeat + Pending-Command Pull for LAN & One-Way NAT Tunnels!)
  if (pathname === '/api/register-node' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req, 2 * 1024 * 1024);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const nodeUid = String(body.nodeUid || '').trim();
    const remotePort = Number.parseInt(body.port, 10) || PORT;
    if (!nodeUid || nodeUid === NODE_UID) {
      return sendJson(res, 400, { ok: false, error: '无效的 nodeUid' });
    }

    // Resolve any command execution acknowledgements pushed back from one-way NAT nodes
    if (Array.isArray(body.commandResults)) {
      for (const item of body.commandResults) {
        if (item?.commandId && pendingCommandWaiters.has(item.commandId)) {
          const waiter = pendingCommandWaiters.get(item.commandId);
          waiter(item);
        }
      }
    }

    const callerIp = getClientIp(req);
    const advertised = Array.isArray(body.addresses) ? body.addresses.map((ip) => String(ip).trim()) : [];
    const candidateIps = Array.from(new Set([callerIp, ...advertised])).filter(
      (ip) => ip && ip !== 'unknown' && ip !== '127.0.0.1' && ip !== '::1',
    );
    const scheme = body.tlsEnabled ? 'https' : 'http';

    // Re-probe direct reachability only on initial registration or every 60s so 4s NAT heartbeats return in <5ms!
    const existing = discoveredNodes.get(nodeUid);
    let verifiedPing = null;
    let directReachable = existing?.directReachable ?? false;
    const shouldProbeDirect = !existing || (Date.now() - (existing.lastDirectProbeAt || 0) > 60_000);

    if (shouldProbeDirect) {
      for (const ip of candidateIps.slice(0, 3)) {
        const candidateUrl = `${scheme}://${ip}:${remotePort}`;
        verifiedPing = await probeCandidatePing(candidateUrl, 650);
        if (verifiedPing && verifiedPing.nodeUid === nodeUid) break;
      }
      directReachable = Boolean(verifiedPing);
    }

    const chosenUrl = verifiedPing?.url
      || (directReachable && existing?.url ? existing.url : `${scheme}://${candidateIps[0] || callerIp}:${remotePort}`);
    const record = upsertDiscoveredNode(
      {
        nodeUid,
        deviceName: String(body.deviceName || verifiedPing?.deviceName || callerIp).trim(),
        role: body.role || verifiedPing?.role || 'agent',
        url: chosenUrl,
        directReachable,
        hasLocalAgy: Boolean(verifiedPing?.hasLocalAgy ?? body.hasLocalAgy ?? true),
        agyRunning: Boolean(verifiedPing?.agyRunning ?? body.agyRunning),
        lsConnected: Boolean(verifiedPing?.lsConnected ?? body.lsConnected),
        holoOnline: Boolean(verifiedPing?.holoOnline ?? body.holoOnline),
        holoState: verifiedPing?.holoState || body.holoState || null,
        desktopAudio: body.desktopAudio !== undefined ? body.desktopAudio : undefined,
        planName: body.planName || null,
        planTier: body.planTier || classifyPlanTier(body.planName) || null,
        quotaGroups: Array.isArray(body.quotaGroups) ? body.quotaGroups : undefined,
        latestActivity: verifiedPing?.latestActivity || body.latestActivity || null,
        pushedSessions: Array.isArray(body.sessions) ? body.sessions : undefined,
      },
      directReachable ? 'heartbeat' : 'tunnel_push',
    );
    if (record && shouldProbeDirect) {
      record.lastDirectProbeAt = Date.now();
    }

    // Drain queued pending commands for this node
    const queued = pendingCommandQueues.get(nodeUid) || [];
    if (queued.length > 0) {
      pendingCommandQueues.delete(nodeUid);
    }

    return sendJson(res, 200, {
      ok: true,
      registered: Boolean(record),
      directReachable,
      url: chosenUrl,
      hubName: DEVICE_NAME,
      pendingCommands: queued,
    });
  }

  // POST /api/discover (Gentle single-packet UDP broadcast invite; zero port scanning!)
  if (pathname === '/api/discover' && req.method === 'POST') {
    if (udpSocket) {
      broadcastUdpPacket({
        service: 'agy-mobile-remote',
        type: 'hub_whois',
        nodeUid: NODE_UID,
        deviceName: DEVICE_NAME,
        port: PORT,
        tlsEnabled: tlsMuxActive,
        ts: Date.now(),
      });
    }
  return sendJson(res, 200, {
      ok: true,
      discoveredCount: discoveredNodes.size,
    });
  }

  // GET /api/sessions
  if (pathname === '/api/sessions' && req.method === 'GET') {
    const localOnly = urlObj.searchParams.get('localOnly') === '1';
    const snap = await collectMultiDeviceSnapshot({ localOnly });
    if (localOnly) {
      return sendJson(res, 200, {
        ok: true,
        nodeUid: NODE_UID,
        deviceName: DEVICE_NAME,
        role: ROLE,
        hasLocalAgy: snap.local.hasLocalAgy,
        lsConnected: snap.local.lsConnected,
        holoOnline: snap.holo.holoOnline,
        holoState: snap.holo.holoState,
        planName: snap.planName || null,
        planTier: snap.planTier || null,
        quotaGroups: snap.quotaGroups || [],
        activeSessionCount: snap.localActiveCount,
        archivedCount: snap.localArchivedCount,
        nodes: snap.includeLocalWorkstation ? [snap.localNodeStatus] : [],
        sessions: snap.local.sessions,
      });
    }

    return sendJson(res, 200, {
      ok: true,
      deviceName: DEVICE_NAME,
      role: ROLE,
      hasLocalAgy: snap.local.hasLocalAgy,
      lsConnected: snap.anyLsConnected,
      holoOnline: snap.anyHoloOnline,
      localLsConnected: snap.local.lsConnected,
      planName: snap.planName,
      planTier: snap.planTier,
      quotaSourceDevice: snap.quotaSourceDevice,
      quotaGroups: snap.quotaGroups,
      desktopAudio: snap.desktopAudio,
      activeSessionCount: snap.activeSessionCount,
      archivedCount: snap.archivedCount,
      nodes: snap.allNodes,
      sessions: snap.allSessions,
      timestamp: new Date().toISOString(),
    });
  }

  // GET /api/quotas (Lightweight multi-device quota summary endpoint)
  if (pathname === '/api/quotas' && req.method === 'GET') {
    const snap = await collectMultiDeviceSnapshot({ localOnly: false });
    return sendJson(res, 200, {
      ok: true,
      ts: Date.now(),
      planName: snap.planName,
      planTier: snap.planTier,
      quotaSourceDevice: snap.quotaSourceDevice,
      quotaGroups: snap.quotaGroups,
      quotas: buildWearCompactQuotas(snap.quotaGroups),
    });
  }

  // GET /api/wear/compact-snapshot (< 4KB Ultra-Compact JSON for Xiaomi Band 9 Pro BLE & TV HUD)
  if (pathname === '/api/wear/compact-snapshot' && req.method === 'GET') {
    const rawActiveLim = Number.parseInt(urlObj.searchParams.get('activeLimit') ?? '12', 10);
    const activeLimit = Number.isFinite(rawActiveLim) ? Math.min(25, Math.max(0, rawActiveLim)) : 12;
    const rawArchivedLim = Number.parseInt(urlObj.searchParams.get('archivedLimit') ?? '10', 10);
    const archivedLimit = Number.isFinite(rawArchivedLim) ? Math.min(20, Math.max(0, rawArchivedLim)) : 10;

    const snap = await collectMultiDeviceSnapshot({ localOnly: false });
    const nodeShortMap = new Map();
    const usedShortNames = new Set();
    const devices = snap.allNodes.map((n) => {
      let shortName = compactWearDeviceName(n.name || n.id);
      if (usedShortNames.has(shortName)) {
        let suffix = 2;
        while (usedShortNames.has(`${shortName}#${suffix}`)) suffix += 1;
        shortName = `${shortName}#${suffix}`;
      }
      usedShortNames.add(shortName);
      nodeShortMap.set(n.id, shortName);
      return {
        id: shortName,
        name: shortName,
        online: Boolean(n.online),
      };
    });

    const resolveShortDev = (s) =>
      nodeShortMap.get(s.deviceId) || compactWearDeviceName(s.deviceName || DEVICE_NAME);

    const activeAll = [];
    const archivedAll = [];
    for (const s of snap.allSessions) {
      if (s.archived) archivedAll.push(s);
      else activeAll.push(s);
    }

    const STATE_PRIORITY = {
      error: 6,
      waiting_input: 5,
      subagents: 4,
      working: 3,
      thinking: 2,
      celebrate: 1,
      idle: 0,
    };
    const onlineNodeIdSet = new Set(snap.allNodes.filter((n) => n.online).map((n) => n.id));
    let petState = 'idle';
    let bestPriority = 0;
    let totalSubagents = 0;

    const activeStates = activeAll.map((s) => {
      const devOnline = !s.cachedOffline && (onlineNodeIdSet.size === 0 || onlineNodeIdSet.has(s.deviceId || 'local'));
      const info = devOnline ? resolveWearSessionState(s) : { st: 'idle', sub: 0 };
      const prio = STATE_PRIORITY[info.st] ?? 0;
      if (prio > bestPriority) {
        bestPriority = prio;
        petState = info.st;
      }
      totalSubagents += info.sub;
      return { session: s, ...info };
    });
    if (totalSubagents > 0 && (petState === 'thinking' || petState === 'working' || petState === 'idle')) {
      petState = 'subagents';
    }

    const active = activeStates.slice(0, activeLimit).map(({ session, st, sub }) => ({
      id: session.id,
      title: truncateWearSafe(session.title || session.summary || `会话 ${session.id.slice(0, 8)}`, 28),
      dev: resolveShortDev(session),
      st,
      sub,
    }));

    const archived = archivedAll.slice(0, archivedLimit).map((session) => ({
      id: session.id,
      title: truncateWearSafe(session.title || session.summary || `会话 ${session.id.slice(0, 8)}`, 28),
      dev: resolveShortDev(session),
    }));

    const payload = {
      ok: true,
      ts: Date.now(),
      planName: snap.planName || null,
      planTier: snap.planTier || null,
      onlineDevicesCount: devices.filter((d) => d.online).length,
      devices,
      petState,
      subagents: totalSubagents,
      quotas: buildWearCompactQuotas(snap.quotaGroups),
      activeCount: activeAll.length,
      archivedCount: archivedAll.length,
      active,
      archived,
    };

    // Strict < 4KB BLE transport ceiling guard
    while (
      Buffer.byteLength(JSON.stringify(payload), 'utf8') > 3950 &&
      (payload.archived.length > 0 || payload.active.length > 1)
    ) {
      if (payload.archived.length > 0) payload.archived.pop();
      else payload.active.pop();
    }

    return sendJson(res, 200, payload);
  }

  // GET /api/wear/thread (?conversationId=<uuid>&targetDevice=<name>&limit=4)
  if (pathname === '/api/wear/thread' && req.method === 'GET') {
    const convId = String(
      urlObj.searchParams.get('conversationId') ||
        urlObj.searchParams.get('convId') ||
        urlObj.searchParams.get('id') ||
        '',
    ).trim();
    if (!CONVERSATION_ID_RE.test(convId) || convId.includes('..')) {
      return sendJson(res, 400, { ok: false, error: '无效的会话 ID 格式 (需为 36 位 UUID)' });
    }
    const rawTarget = String(
      urlObj.searchParams.get('targetDevice') || urlObj.searchParams.get('device') || '',
    ).trim();
    const rawLim = Number.parseInt(urlObj.searchParams.get('limit') ?? '4', 10);
    const limit = Number.isFinite(rawLim) ? Math.min(10, Math.max(1, rawLim)) : 4;
    const wantFresh = urlObj.searchParams.get('fresh') === '1';

    const resolved = await fetchClusterSessionDetail(convId, rawTarget, wantFresh);
    if (!resolved.ok || !resolved.session) {
      return sendJson(res, resolved.statusCode || 404, {
        ok: false,
        error: resolved.error || '未找到该会话',
      });
    }

    const sess = resolved.session;
    const { st } = resolveWearSessionState(sess);
    const rawMsgs = Array.isArray(sess.recentMessages) ? sess.recentMessages : [];
    let msgs = rawMsgs
      .filter((m) => m && typeof m.text === 'string' && m.text.trim())
      .slice(-limit)
      .map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        text: truncateWearSafe(m.text, 160),
      }))
      .filter((m) => m.text);

    if (
      msgs.length === 0 &&
      typeof sess.summary === 'string' &&
      sess.summary.trim() &&
      sess.summary !== '暂无消息摘要' &&
      sess.summary !== '后台代理会话'
    ) {
      msgs = [{ role: 'assistant', text: truncateWearSafe(sess.summary, 160) }];
    }

    return sendJson(res, 200, {
      ok: true,
      convId: sess.id || convId,
      title: truncateWearSafe(sess.title || sess.summary || `会话 ${convId.slice(0, 8)}`, 28),
      dev: compactWearDeviceName(sess.deviceName || DEVICE_NAME),
      runState: st,
      msgs,
    });
  }

  /**
   * Unified Conversation Lifecycle Management API (Web Hub, Desktop KemiHolo, and Mobile App):
   * POST /api/sessions/manage
   * Body: { action: 'archive' | 'unarchive' | 'delete', conversationId: '<uuid>', targetDevice?: '<nodeId|local>' }
   */
  if (pathname === '/api/sessions/manage' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const action = String(body.action || '').trim().toLowerCase();
    const conversationId = String(body.conversationId || '').trim();
    if (!['archive', 'unarchive', 'delete'].includes(action)) {
      return sendJson(res, 400, {
        ok: false,
        error: '无效的 action（支持 archive | unarchive | delete）',
      });
    }
    if (!CONVERSATION_ID_RE.test(conversationId) || conversationId.includes('..')) {
      return sendJson(res, 400, {
        ok: false,
        error: '无效的会话 ID 格式 (需为 36 位 UUID)',
      });
    }

    const rawTarget = String(body.targetDevice || body.device || body.deviceId || '').trim();
    const peers = await getCombinedPeerNodes();
    let targetDevice = 'local';
    if (rawTarget) {
      if (matchesLocalDeviceAlias(rawTarget)) {
        targetDevice = 'local';
      } else {
        const matched = findPeerByTarget(peers, rawTarget, conversationId);
        targetDevice = matched ? matched.id : rawTarget;
      }
    } else {
      const peerOwner = findPeerByTarget(peers, '', conversationId);
      targetDevice = peerOwner ? peerOwner.id : 'local';
    }

    const applyPeerSessionCacheMutation = (peer) => {
      const rec = peer?.nodeUid ? discoveredNodes.get(peer.nodeUid) : null;
      if (!rec || !Array.isArray(rec.pushedSessions)) return;
      if (action === 'delete') {
        rec.pushedSessions = rec.pushedSessions.filter((s) => s.id !== conversationId);
      } else {
        const target = rec.pushedSessions.find((s) => s.id === conversationId);
        if (target) target.archived = action === 'archive';
      }
    };

    if (targetDevice !== 'local') {
      const peer = findPeerByTarget(peers, targetDevice);
      if (!peer) {
        return sendJson(res, 404, { ok: false, error: '未找到目标设备节点或设备已离线' });
      }

      if (peer.directReachable !== false && peer.url) {
        const headers = buildPeerAuthHeaders(peer, { 'Content-Type': 'application/json' });
        try {
          const peerRes = await fetchJsonWithTimeout(
            `${peer.url}/api/sessions/manage`,
            {
              method: 'POST',
              headers,
              body: JSON.stringify({ action, conversationId }),
            },
            4800,
          );
          if (peerRes.ok && peerRes.data?.ok) {
            applyPeerSessionCacheMutation(peer);
            return sendJson(res, 200, {
              ...peerRes.data,
              deviceId: peer.id,
              deviceName: peer.name,
              forwardedTo: peer.name,
            });
          }
        } catch {}
      }

      if (peer.nodeUid && peer.lastSeenAt && Date.now() - peer.lastSeenAt < 60_000) {
        const waitRes = await enqueueNodeCommand(
          peer.nodeUid,
          'manage-session',
          { action, conversationId },
          7500,
        );
        if (!waitRes.timedOut && waitRes.ack) {
          if (waitRes.ack.ok) applyPeerSessionCacheMutation(peer);
          return sendJson(res, waitRes.ack.statusCode || (waitRes.ack.ok ? 200 : 502), {
            ...(waitRes.ack.result || { ok: waitRes.ack.ok }),
            deviceId: peer.id,
            deviceName: peer.name,
            forwardedTo: peer.name,
            via: 'heartbeat_pull',
          });
        }
        applyPeerSessionCacheMutation(peer);
        return sendJson(res, 200, {
          ok: true,
          queued: true,
          action,
          conversationId,
          deviceId: peer.id,
          deviceName: peer.name,
          forwardedTo: peer.name,
          message: `已排入「${peer.name}」心跳队列，将在数秒内完成会话${
            action === 'delete' ? '删除' : action === 'archive' ? '归档' : '恢复'
          }`,
        });
      }

      return sendJson(res, 502, {
        ok: false,
        error: `目标设备「${peer.name}」当前离线，无法执行会话管理操作`,
      });
    }

    const localOut = await executeLocalManageSession({ action, conversationId });
    if (localOut.payload?.ok) scheduleImmediateHeartbeat();
    return sendJson(res, localOut.statusCode, localOut.payload);
  }

  // GET /api/web-models & /api/models (Unified 3D PMX + VRM Character Gallery hosted on Hub)
  if ((pathname === '/api/web-models' || pathname === '/api/models') && req.method === 'GET') {
    const [models, prefs] = await Promise.all([
      discoverHostedWebModels(),
      loadWebPreferences(),
    ]);
    return sendJson(res, 200, {
      ok: true,
      defaultSlug: 'firefly-3-0',
      selectedModelSlug: prefs.selectedModelSlug || 'firefly-3-0',
      hiddenModelSlugs: prefs.hiddenModelSlugs || [],
      models,
    });
  }

  // POST /api/models/upload (Upload custom .vrm or .pmx model into runtime USER_MODELS_DIR)
  if (pathname === '/api/models/upload' && req.method === 'POST') {
    let rawFileName = '';
    let fileBuf = null;
    const ct = String(req.headers['content-type'] || '').toLowerCase();

    if (ct.includes('application/json')) {
      let body;
      try {
        body = await readJsonBody(req, 90 * 1024 * 1024);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
      }
      rawFileName = String(body?.fileName || '').trim();
      const b64 = String(body?.dataBase64 || '').replace(/^data:[^;]+;base64,/i, '').trim();
      if (!b64) {
        return sendJson(res, 400, { ok: false, error: '模型数据为空' });
      }
      fileBuf = Buffer.from(b64, 'base64');
    } else {
      const hdrName = req.headers['x-model-filename'];
      const rawHdr = Array.isArray(hdrName) ? hdrName[0] : (hdrName || '');
      try {
        rawFileName = decodeURIComponent(String(rawHdr || urlObj.searchParams.get('name') || '')).trim();
      } catch {
        rawFileName = String(rawHdr || '').trim();
      }
      try {
        fileBuf = await readRawBody(req, 85 * 1024 * 1024);
      } catch (err) {
        return sendJson(res, err.statusCode || 413, { ok: false, error: err.message });
      }
    }

    const cleanBase = path.basename(rawFileName || '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
    const ext = path.extname(cleanBase).toLowerCase();
    if ((ext !== '.vrm' && ext !== '.pmx') || !fileBuf || fileBuf.length < 32) {
      return sendJson(res, 400, {
        ok: false,
        error: '仅支持上传有效的 .vrm 或 .pmx 3D 角色模型文件',
      });
    }

    const displayTitle = path.basename(cleanBase, ext).trim() || (ext === '.vrm' ? 'VRM角色' : 'PMX角色');
    const format = ext === '.vrm' ? 'vrm' : 'pmx';
    const hashSuffix = crypto.createHash('sha1').update(`${cleanBase}:${Date.now()}`).digest('hex').slice(0, 8);
    const slug = `user-${format}-${hashSuffix}`;
    const targetDir = path.join(USER_MODELS_DIR, slug);

    await fsp.mkdir(targetDir, { recursive: true });
    await fsp.writeFile(path.join(targetDir, cleanBase), fileBuf);
    await fsp.writeFile(
      path.join(targetDir, 'meta.json'),
      JSON.stringify(
        {
          name: displayTitle,
          fullName: `${displayTitle} (${format.toUpperCase()})`,
          personaName: displayTitle,
          format,
          tag: `★ 用户上传 ${format.toUpperCase()} 模型 (.${format})`,
          uploadedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );

    const models = await discoverHostedWebModels();
    const uploadedModel = models.find((m) => m.slug === slug) || null;
    const savedPrefs = await saveWebPreferences({ selectedModelSlug: slug });
    return sendJson(res, 200, {
      ok: true,
      slug,
      model: uploadedModel,
      models,
      preferences: savedPrefs,
    });
  }

  // DELETE /api/models/:slug (Remove a user-uploaded .vrm / .pmx model from USER_MODELS_DIR)
  const deleteModelMatch = pathname.match(/^\/api\/models\/([^/]+)$/);
  if (deleteModelMatch && req.method === 'DELETE') {
    let targetSlug = '';
    try {
      targetSlug = decodeURIComponent(deleteModelMatch[1]).trim();
    } catch {
      return sendJson(res, 400, { ok: false, error: '无效的模型标识' });
    }
    if (!/^user-(vrm|pmx)-[0-9a-f]{6,16}$/i.test(targetSlug)) {
      return sendJson(res, 400, { ok: false, error: '仅允许删除用户上传的自定义模型' });
    }
    const targetDir = path.resolve(USER_MODELS_DIR, targetSlug);
    if (!targetDir.startsWith(USER_MODELS_DIR + path.sep)) {
      return sendJson(res, 403, { ok: false, error: 'Forbidden' });
    }
    await fsp.rm(targetDir, { recursive: true, force: true }).catch(() => {});
    const prefs = await loadWebPreferences();
    if (prefs.selectedModelSlug === targetSlug) {
      await saveWebPreferences({ selectedModelSlug: 'firefly-3-0' });
    }
    const models = await discoverHostedWebModels();
    return sendJson(res, 200, { ok: true, deletedSlug: targetSlug, models });
  }

  // GET / POST /api/preferences (Server-side + Cross-device Model & Stage Persistence!)
  if (pathname === '/api/preferences' && req.method === 'GET') {
    const prefs = await loadWebPreferences();
    return sendJson(res, 200, { ok: true, preferences: prefs });
  }

  if (pathname === '/api/preferences' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req, 512 * 1024);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const patch = body && typeof body.preferences === 'object' ? body.preferences : body;
    const saved = await saveWebPreferences(patch || {});
    return sendJson(res, 200, { ok: true, preferences: saved });
  }

  // POST / GET /api/wallpaper (Custom uploaded stage wallpaper persisted on Hub)
  if (pathname === '/api/wallpaper' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req, 10 * 1024 * 1024);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const dataUrl = String(body.dataUrl || '').trim();
    const m = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
    if (!m) {
      return sendJson(res, 400, { ok: false, error: '请上传有效的 PNG/JPG/WebP/GIF 图片' });
    }
    const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
    const buf = Buffer.from(m[2], 'base64');
    await fsp.mkdir(WALLPAPER_DIR, { recursive: true });
    const fileName = `custom-wallpaper.${ext}`;
    await fsp.writeFile(path.join(WALLPAPER_DIR, fileName), buf);
    const wallpaperUrl = `/api/wallpaper?ext=${ext}&t=${Date.now()}`;
    const savedPrefs = await saveWebPreferences({
      backgroundMode: 'image',
      customWallpaperUrl: wallpaperUrl,
    });
    return sendJson(res, 200, { ok: true, wallpaperUrl, preferences: savedPrefs });
  }

  if (pathname === '/api/wallpaper' && req.method === 'GET') {
    const extRaw = String(urlObj.searchParams.get('ext') || 'png').toLowerCase();
    const safeExt = ['png', 'jpg', 'webp', 'gif'].includes(extRaw) ? extRaw : 'png';
    const fp = path.join(WALLPAPER_DIR, `custom-wallpaper.${safeExt}`);
    try {
      const stat = await fsp.stat(fp);
      if (!stat.isFile()) throw new Error('missing');
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[`.${safeExt}`] || 'image/png',
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=86400',
      });
      fs.createReadStream(fp).pipe(res);
      return;
    } catch {
      return sendJson(res, 404, { ok: false, error: '未找到自定义壁纸' });
    }
  }

  // GET /api/sessions/:id (or GET /api/session-messages?conversationId=...)
  const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
  const isSessionMessagesAlias = pathname === '/api/session-messages' && req.method === 'GET';
  if (
    ((sessionMatch && sessionMatch[1] !== 'manage' && sessionMatch[1] !== 'reply' && req.method === 'GET') ||
      isSessionMessagesAlias)
  ) {
    let sessionId;
    try {
      sessionId = isSessionMessagesAlias
        ? String(urlObj.searchParams.get('conversationId') || urlObj.searchParams.get('id') || '').trim()
        : decodeURIComponent(sessionMatch[1]);
    } catch {
      return sendJson(res, 400, { ok: false, error: '无效的会话 ID 编码' });
    }
    if (!CONVERSATION_ID_RE.test(sessionId) || sessionId.includes('..')) {
      return sendJson(res, 400, { ok: false, error: '无效的会话 ID 格式 (需为 36 位 UUID)' });
    }
    const rawTargetDevice = String(
      urlObj.searchParams.get('device') || urlObj.searchParams.get('targetDevice') || 'local',
    ).trim();
    const wantFresh = urlObj.searchParams.get('fresh') === '1';

    const resolved = await fetchClusterSessionDetail(sessionId, rawTargetDevice, wantFresh);
    if (!resolved.ok || !resolved.session) {
      return sendJson(res, resolved.statusCode || 404, {
        ok: false,
        error: resolved.error || '未找到该会话',
      });
    }
    return sendJson(res, 200, {
      ok: true,
      session: resolved.session,
      ...(resolved.via ? { via: resolved.via } : {}),
    });
  }

  // GET /api/nodes
  if (pathname === '/api/nodes' && req.method === 'GET') {
    const presence = await getLocalAgyPresence(false);
    const includeLocalWorkstation = ROLE !== 'hub' || presence.hasLocalAgy;
    const localNode = {
      id: 'local',
      nodeUid: NODE_UID,
      name: DEVICE_NAME,
      url: `http://127.0.0.1:${PORT}`,
      isLocal: true,
      autoDiscovered: false,
      discoveryMethod: 'local',
      online: true,
      hasLocalAgy: presence.hasLocalAgy,
      lsConnected: presence.lsConnected,
      holoOnline: presence.holoOnline,
      holoState: presence.holoState,
      lanAddresses: getLanAddresses(),
    };
    const peerNodes = await getCombinedPeerNodes();
    const probedPeers = await Promise.all(peerNodes.map((n) => probePeerNode(n)));
    return sendJson(res, 200, {
      ok: true,
      role: ROLE,
      hubName: DEVICE_NAME,
      nodes: [...(includeLocalWorkstation ? [localNode] : []), ...probedPeers],
    });
  }

  // POST /api/nodes
  if (pathname === '/api/nodes' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    let normalizedUrl;
    try {
      normalizedUrl = normalizeNodeUrl(body.url);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
    const name = String(body.name || '').trim() || new URL(normalizedUrl).hostname;
    const pin = String(body.pin || '').trim();

    const peers = await loadManualPeerNodes();
    if (peers.some((p) => p.url === normalizedUrl)) {
      return sendJson(res, 409, { ok: false, error: '该节点地址已存在' });
    }

    const ping = await probeCandidatePing(normalizedUrl, 1500);
    const newNode = {
      id: ping?.nodeUid || `node_${crypto.randomBytes(4).toString('hex')}`,
      nodeUid: ping?.nodeUid || '',
      name: String(body.name || '').trim() || ping?.deviceName || name,
      url: normalizedUrl,
      pin,
      addedAt: new Date().toISOString(),
    };
    peers.push(newNode);
    await saveManualPeerNodes(peers);

    const status = await probePeerNode(newNode);
    return sendJson(res, 201, { ok: true, node: status });
  }

  // DELETE /api/nodes/:id
  const nodeMatch = pathname.match(/^\/api\/nodes\/([^/]+)$/);
  if (nodeMatch && req.method === 'DELETE') {
    const id = decodeURIComponent(nodeMatch[1]);
    if (id === 'local') {
      return sendJson(res, 400, { ok: false, error: '不能删除本机节点' });
    }
    const peers = await loadManualPeerNodes();
    const next = peers.filter((p) => p.id !== id);
    const removedAuto = discoveredNodes.delete(id);
    if (next.length === peers.length && !removedAuto) {
      return sendJson(res, 404, { ok: false, error: '节点不存在' });
    }
    if (next.length !== peers.length) {
      await saveManualPeerNodes(next);
    }
    return sendJson(res, 200, { ok: true, deletedId: id });
  }

  // POST /api/holo-action (3-Way Linkage: Web -> KemiHolo.exe 3D Figurine Interaction)
  if (pathname === '/api/holo-action' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const action = String(body.action || body.state || 'celebrate').trim().toLowerCase();
    if (!VALID_HOLO_STATES.has(action)) {
      return sendJson(res, 400, { ok: false, error: '无效的 3D 桌宠动作状态' });
    }
    const message = String(body.message || '').trim().slice(0, 80);
    let targetDevice = String(body.targetDevice || '').trim();

    const localPresence = await getLocalAgyPresence(false);
    if ((!targetDevice || targetDevice === 'local') && ROLE === 'hub' && !localPresence.holoOnline) {
      const peers = await getCombinedPeerNodes();
      const preferred = peers.find((p) => p.holoOnline) || peers[0];
      if (!preferred) {
        return sendJson(res, 503, { ok: false, error: '当前没有在线的终端节点可联动 3D 桌宠' });
      }
      targetDevice = preferred.id;
    }
    if (!targetDevice) targetDevice = 'local';

    if (targetDevice !== 'local') {
      const peers = await getCombinedPeerNodes();
      const peer = peers.find((p) => p.id === targetDevice);
      if (!peer) {
        return sendJson(res, 404, { ok: false, error: '目标设备节点不存在或已离线' });
      }
      if (peer.directReachable !== false) {
        const headers = buildPeerAuthHeaders(peer, { 'Content-Type': 'application/json' });
        try {
          const peerRes = await fetchJsonWithTimeout(`${peer.url}/api/holo-action`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ action, message, targetDevice: 'local' }),
          }, 3000);
          return sendJson(res, peerRes.status || 200, { ...peerRes.data, forwardedTo: peer.name });
        } catch {}
      }
      if (peer.nodeUid && peer.lastSeenAt && Date.now() - peer.lastSeenAt < 60_000) {
        const waitRes = await enqueueNodeCommand(peer.nodeUid, 'holo-action', { action, state: action, message }, 6000);
        if (!waitRes.timedOut && waitRes.ack) {
          return sendJson(res, waitRes.ack.statusCode || 200, {
            ...(waitRes.ack.result || { ok: waitRes.ack.ok }),
            forwardedTo: peer.name,
            via: 'heartbeat_pull',
          });
        }
        return sendJson(res, 200, {
          ok: true,
          queued: true,
          forwardedTo: peer.name,
          message: `已排入 ${peer.name} 隧道指令队列`,
        });
      }
      return sendJson(res, 502, { ok: false, error: `无法连接 ${peer.name} 上的节点代理` });
    }

    const out = await executeLocalHoloCommand({ action, message });
    return sendJson(res, out.statusCode, out.payload);
  }

  // GET /api/inbox
  if (pathname === '/api/inbox' && req.method === 'GET') {
    let items = [];
    try {
      const raw = await fsp.readFile(INBOX_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      items = [];
    }
    return sendJson(res, 200, { ok: true, items: items.slice(0, 20) });
  }

  // POST /api/send (plus wearable/mobile companion aliases POST /api/quick-ask & POST /api/sessions/reply)
  if (
    (pathname === '/api/send' || pathname === '/api/quick-ask' || pathname === '/api/sessions/reply') &&
    req.method === 'POST'
  ) {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }

    const text = String(body.text || body.prompt || '').trim();
    if (!text) {
      return sendJson(res, 400, { ok: false, error: '发送内容不能为空' });
    }
    const conversationId = String(body.conversationId || body.convId || '').trim();
    let mode = 'new_conversation';
    if (body.mode === 'clipboard_paste') {
      mode = 'clipboard_paste';
    } else if (
      pathname === '/api/sessions/reply' ||
      body.mode === 'reply_conversation' ||
      (conversationId && body.mode !== 'new_conversation')
    ) {
      mode = 'reply_conversation';
    }
    if (mode === 'reply_conversation' && !CONVERSATION_ID_RE.test(conversationId)) {
      return sendJson(res, 400, { ok: false, error: '缺少有效的会话 ID (conversationId)' });
    }

    const isSlashCommand = /^\/[^\s/]+/.test(text);
    const title = String(body.title || '').trim();
    const model = resolveTierModelId(body.model, body.family, body.effort);
    const useRoleCard = Boolean(body.useRoleCard) && !isSlashCommand;
    const characterName = body.characterName ? String(body.characterName).trim() : '';
    const tags = Array.isArray(body.tags)
      ? body.tags
      : pathname === '/api/quick-ask'
        ? ['kemi-quick-ask', 'mobile-remote']
        : undefined;
    const rawTargetDevice = String(body.targetDevice || body.device || body.deviceId || '').trim();
    const peers = await getCombinedPeerNodes();
    let targetDevice = '';
    if (rawTargetDevice) {
      if (matchesLocalDeviceAlias(rawTargetDevice)) {
        targetDevice = 'local';
      } else {
        const matchedPeer = findPeerByTarget(peers, rawTargetDevice, conversationId);
        targetDevice = matchedPeer ? matchedPeer.id : rawTargetDevice;
      }
    }

    const localPresence = await getLocalAgyPresence(false);
    if (!targetDevice && mode === 'reply_conversation' && conversationId) {
      const localConvExists = BRAIN_DIRS.some((d) => fs.existsSync(path.resolve(d, conversationId)));
      if (!localConvExists) {
        const owner = findPeerByTarget(peers, '', conversationId);
        if (owner) targetDevice = owner.id;
      }
    }
    if ((!targetDevice || targetDevice === 'local') && ROLE === 'hub' && !localPresence.hasLocalAgy) {
      const sessionOwner = conversationId ? findPeerByTarget(peers, '', conversationId) : null;
      const preferred = sessionOwner || peers.find((p) => p.lsConnected) || peers[0];
      if (!preferred) {
        return sendJson(res, 503, {
          ok: false,
          error: '中枢 Hub 当前尚未发现任何在线的 AGY 终端节点，请确认电脑已运行节点或执行 /agy-online',
        });
      }
      targetDevice = preferred.id;
    }
    if (!targetDevice) targetDevice = 'local';

    const markPeerSessionOptimisticReply = (peer) => {
      if (mode !== 'reply_conversation' || !conversationId || !peer?.nodeUid) return;
      const rec = discoveredNodes.get(peer.nodeUid);
      if (!rec || !Array.isArray(rec.pushedSessions)) return;
      const target = rec.pushedSessions.find((s) => s.id === conversationId);
      if (!target) return;
      target.runState = 'RUN_STATE_RUNNING';
      target.updateTime = new Date().toISOString();
      target.liveActivity = { state: 'thinking', icon: '🧠', label: '思考中' };
      const msgs = Array.isArray(target.recentMessages) ? [...target.recentMessages] : [];
      const last = msgs[msgs.length - 1];
      if (!last || last.role !== 'user' || last.text !== text) {
        msgs.push({ role: 'user', text, timestamp: target.updateTime });
      }
      target.recentMessages = msgs;
    };

    // Forward to peer device (direct HTTP/HTTPS first, or Pending-Command Pull across one-way NAT tunnels!)
    if (targetDevice !== 'local') {
      const peer = findPeerByTarget(peers, targetDevice);
      if (!peer) {
        return sendJson(res, 404, { ok: false, error: '目标设备节点不存在或已离线' });
      }
      if (peer.directReachable !== false) {
        const headers = buildPeerAuthHeaders(peer, { 'Content-Type': 'application/json' });
        try {
          const peerRes = await fetchJsonWithTimeout(`${peer.url}/api/send`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              text,
              mode,
              conversationId: conversationId || undefined,
              title,
              model,
              useRoleCard,
              characterName: characterName || undefined,
              tags,
              targetDevice: 'local',
            }),
          }, 5500);
          if (peerRes.ok) markPeerSessionOptimisticReply(peer);
          return sendJson(res, peerRes.status || 200, {
            ...peerRes.data,
            forwardedTo: peer.name,
          });
        } catch {}
      }

      // Queue for one-way NAT tunnel heartbeat pull (2.5s heartbeat interval -> resolves live!)
      if (peer.nodeUid && peer.lastSeenAt && Date.now() - peer.lastSeenAt < 60_000) {
        const waitRes = await enqueueNodeCommand(
          peer.nodeUid,
          'send',
          {
            text,
            mode,
            conversationId: conversationId || undefined,
            title,
            model,
            useRoleCard,
            characterName: characterName || undefined,
            tags,
          },
          7500,
        );
        if (!waitRes.timedOut && waitRes.ack) {
          if (waitRes.ack.ok) markPeerSessionOptimisticReply(peer);
          return sendJson(res, waitRes.ack.statusCode || 200, {
            ...(waitRes.ack.result || { ok: waitRes.ack.ok }),
            forwardedTo: peer.name,
            via: 'heartbeat_pull',
          });
        }
        markPeerSessionOptimisticReply(peer);
        return sendJson(res, 200, {
          ok: true,
          queued: true,
          delivered: 'tunnel_queue',
          mode,
          conversationId: conversationId || undefined,
          forwardedTo: peer.name,
          message: mode === 'reply_conversation'
            ? `已发送至 ${peer.name} 当前会话隧道队列，AGY 即将回复`
            : `已排入 ${peer.name} 远程隧道心跳队列，将在数秒内自动拉取并创建 AGY 会话`,
        });
      }

      return sendJson(res, 502, {
        ok: false,
        error: `转发到 ${peer.name} 失败：目标设备已离线`,
      });
    }

    const localOut = await executeLocalSendCommand({
      text,
      mode,
      conversationId,
      title,
      model,
      useRoleCard,
      characterName: characterName || undefined,
      tags,
    });
    if (localOut.payload?.ok) scheduleImmediateHeartbeat();
    return sendJson(res, localOut.statusCode, localOut.payload);
  }

  return sendJson(res, 404, { ok: false, error: 'API endpoint not found' });
}

// ============================================================================
// Static File Server (PWA & Responsive Desktop Web App)
// ============================================================================

async function handleStatic(req, res, urlObj) {
  let reqPath = urlObj.pathname === '/' ? '/index.html' : urlObj.pathname;
  try {
    reqPath = decodeURIComponent(reqPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (reqPath.includes('\0')) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  // Normalize Windows backslashes referenced inside MMD .pmx texture paths (e.g. tex\裤子.png)
  reqPath = reqPath.replace(/\\/g, '/');

  let resolved;
  if (reqPath.startsWith('/user-models/')) {
    const relUserModel = reqPath.slice('/user-models/'.length);
    resolved = path.resolve(USER_MODELS_DIR, relUserModel);
    if (resolved !== USER_MODELS_DIR && !resolved.startsWith(USER_MODELS_DIR + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
  } else {
    resolved = path.resolve(PUBLIC_DIR, `.${reqPath.startsWith('/') ? reqPath : `/${reqPath}`}`);
    if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
  }

  let ext = path.extname(resolved).toLowerCase();
  const isModelOrMotionAsset =
    reqPath.startsWith('/models/') ||
    reqPath.startsWith('/user-models/') ||
    reqPath.startsWith('/holo-bundle/models/') ||
    reqPath.startsWith('/holo-bundle/animations/') ||
    reqPath.startsWith('/animations/');

  let stat = null;
  try {
    const st = await fsp.stat(resolved);
    if (st.isFile()) stat = st;
  } catch {
    stat = null;
  }

  // Out-of-the-box fallback for default Firefly 3.0 PMX in fresh Git clones where only public/holo-bundle/models/default-firefly-pmx exists
  if (
    !stat &&
    (reqPath.startsWith('/models/firefly-3-0/') || reqPath.startsWith('/models/default-firefly-pmx/'))
  ) {
    const subAsset = reqPath.replace(/^\/models\/(firefly-3-0|default-firefly-pmx)\//, '');
    const bundleRoot = path.join(PUBLIC_DIR, 'holo-bundle', 'models', 'default-firefly-pmx');
    const candidate = path.resolve(bundleRoot, subAsset);
    if (candidate.startsWith(bundleRoot + path.sep)) {
      try {
        const bst = await fsp.stat(candidate);
        if (bst.isFile()) {
          resolved = candidate;
          stat = bst;
        }
      } catch {}
    }
  }

  // Out-of-the-box fallback for 60FPS VRMA & VMD motions in fresh Git clones / standalone Web Hub zip where only public/holo-bundle/animations exists
  if (!stat && reqPath.startsWith('/animations/')) {
    const subMotion = reqPath.slice('/animations/'.length);
    const bundleAnimRoot = path.join(PUBLIC_DIR, 'holo-bundle', 'animations');
    const candidate = path.resolve(bundleAnimRoot, subMotion);
    if (candidate.startsWith(bundleAnimRoot + path.sep)) {
      try {
        const ast = await fsp.stat(candidate);
        if (ast.isFile()) {
          resolved = candidate;
          stat = ast;
        }
      } catch {}
    }
  }

  // Clean SVG icon fallback when browsers probe /favicon.ico
  if (!stat && reqPath === '/favicon.ico') {
    const svgIcon = path.join(PUBLIC_DIR, 'icon.svg');
    try {
      const ist = await fsp.stat(svgIcon);
      if (ist.isFile()) {
        resolved = svgIcon;
        ext = '.svg';
        stat = ist;
      }
    } catch {}
  }

  if (!stat) {
    // Automatic 1x1 white PNG fallback for missing MMD built-in toon01..10.bmp / toon_defo.bmp
    if (
      (reqPath.startsWith('/models/') ||
        reqPath.startsWith('/user-models/') ||
        reqPath.startsWith('/holo-bundle/models/')) &&
      MODEL_IMAGE_FALLBACK_EXTS.has(ext)
    ) {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': ONE_BY_ONE_WHITE_PNG.length,
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(ONE_BY_ONE_WHITE_PNG);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl = isModelOrMotionAsset
    ? 'public, max-age=86400'
    : (ext === '.html' || ext === '.css' || (ext === '.js' && !reqPath.startsWith('/holo-bundle/'))
        ? 'no-cache'
        : 'public, max-age=3600');

  const fileSize = stat.size;
  const rangeHeader = req.headers.range;
  if (rangeHeader && fileSize > 0) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
    if (m) {
      const start = m[1] ? Number.parseInt(m[1], 10) : 0;
      const end = m[2] ? Math.min(fileSize - 1, Number.parseInt(m[2], 10)) : fileSize - 1;
      if (start >= 0 && start <= end && start < fileSize) {
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Cache-Control': cacheControl,
          'X-Content-Type-Options': 'nosniff',
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(resolved, { start, end });
        stream.on('error', () => { if (!res.writableEnded) res.end(); });
        stream.pipe(res);
        return;
      }
    }
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': fileSize,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(resolved);
  stream.on('error', () => { if (!res.writableEnded) res.end(); });
  stream.pipe(res);
}

// ============================================================================
// Single-Port TLS + HTTP Multiplexer on PORT (19541 ONLY — Zero Backup Port!)
// ============================================================================

async function appRequestHandler(req, res) {
  try {
    const isEncrypted = Boolean(req.socket?.encrypted);
    const proto = isEncrypted ? 'https' : 'http';
    const hostHeader = req.headers.host || `localhost:${PORT}`;
    const urlObj = new URL(req.url || '/', `${proto}://${hostHeader}`);

    // If TLS mux is active on this port and a browser visits via plain HTTP, redirect 301 straight to HTTPS same-port!
    if (tlsMuxActive && !isEncrypted && !urlObj.pathname.startsWith('/api/')) {
      res.writeHead(301, {
        Location: `https://${hostHeader}${req.url || '/'}`,
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      await handleStatic(req, res, urlObj);
    } else {
      res.writeHead(405);
      res.end('Method Not Allowed');
    }
  } catch (err) {
    console.error('[mobile-remote] Unhandled request error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: 'Internal Server Error' });
    }
  }
}

const internalHttpServer = http.createServer(appRequestHandler);
let internalHttpsServer = null;
let mainServer = null;

const tlsCreds = ensureSelfSignedTlsCert();
if (tlsCreds) {
  tlsMuxActive = true;
  internalHttpsServer = https.createServer(tlsCreds, appRequestHandler);
  internalHttpsServer.on('tlsClientError', () => {});

  // Single-port first-byte peek multiplexer: 0x16 -> TLS (HTTPS), else -> HTTP (301 browser redirect / internal JSON API)
  mainServer = net.createServer((socket) => {
    socket.once('error', () => {});
    const peekTimer = setTimeout(() => socket.destroy(), 5000);
    socket.once('readable', () => {
      clearTimeout(peekTimer);
      const firstByte = socket.read(1);
      if (!firstByte) {
        socket.destroy();
        return;
      }
      const isTlsHandshake = firstByte[0] === 0x16;
      socket.unshift(firstByte);
      if (isTlsHandshake) {
        internalHttpsServer.emit('connection', socket);
      } else {
        internalHttpServer.emit('connection', socket);
      }
    });
  });
} else {
  mainServer = internalHttpServer;
}

mainServer.listen(PORT, HOST, async () => {
  const ls = await discoverLocalLsConfig(true);
  const addrs = getLanAddresses();
  const scheme = tlsMuxActive ? 'https' : 'http';
  console.log(`\n=======================================================`);
  console.log(`  AGY Voice Remote & 3-Way Holo Hub v3.0 (Single-URL)`);
  console.log(`=======================================================`);
  console.log(`  Device Name : ${DEVICE_NAME} (${ROLE.toUpperCase()})`);
  console.log(`  Node UID    : ${NODE_UID}`);
  console.log(`  Listen Port : ${HOST}:${PORT} (${tlsMuxActive ? 'Single-Port HTTPS+HTTP Mux' : 'HTTP'})`);
  for (const a of addrs) {
    console.log(`  Unified URL : ${scheme}://${a.address}:${PORT}  (${a.interface})`);
  }
  console.log(`  AGY LS API  : ${ls.available ? `Connected via ${ls.source} (${ls.address})` : 'Standby / Brain-FS Fallback'}`);
  if (HUB_URLS.length > 0) {
    console.log(`  Report Hub  : ${HUB_URLS.join(', ')}`);
  }
  if (currentRemotePin) {
    console.log(
      `  PIN Auth    : ENABLED (${
        PERSISTED_PIN
          ? 'Persisted custom PIN (hub-auth.json)'
          : PIN_DEFAULT_SEEDED
            ? 'Default PIN 123456'
            : 'Custom REMOTE_PIN'
      })`
    );
    console.log(`  >>> ACCESS PIN : ${currentRemotePin} <<<`);
  } else {
    console.log(`  PIN Auth    : Disabled (${IS_LOOPBACK_HOST ? 'Loopback-only host' : 'ALLOW_NO_PIN=1 opt-out'})`);
  }
  console.log(`=======================================================\n`);

  startDiscoveryEngine();
});

function shutdown() {
  if (udpSocket) {
    try { udpSocket.close(); } catch {}
  }
  setTimeout(() => process.exit(0), 350).unref();
  mainServer.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
