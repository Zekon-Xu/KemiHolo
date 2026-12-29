#!/usr/bin/env node
/**
 * KemiHolo Bridge — Bundled Self-Contained Huorong-Safe AGY Node Agent (v2.2.0)
 * - Zero external npm dependencies
 * - Zero subnet TCP port-scanning, zero schtasks/Registry/Startup/VBS modifications
 * - Supports WMI Win32_Process.Create runtime-env.json hydration + --daemon mode
 * - Supports Full In-Session Conversation Reply via exa.language_server_pb.LanguageServerService/SendUserCascadeMessage
 * - Supports Push-in-Heartbeat (sessions + rich chat bubbles + live hook badges) + Pending-Command Pull for one-way NAT
 */
import http from 'node:http';
import https from 'node:https';
import dgram from 'node:dgram';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseCliArgs(argv) {
  const out = { daemon: false, dataDir: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--daemon') out.daemon = true;
    else if (a === '--data-dir' && argv[i + 1]) {
      out.dataDir = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

const CLI_ARGS = parseCliArgs(process.argv.slice(2));

function loadBundledClusterConfig() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'cluster-config.json'), 'utf8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

const CLUSTER_CFG = loadBundledClusterConfig();

const DEFAULT_DATA_DIR =
  CLI_ARGS.dataDir ||
  process.env.DATA_DIR ||
  process.env.PLUGIN_DATA ||
  path.join(os.homedir(), '.gemini', 'antigravity', 'kemi-holo-bridge-data');
const DATA_DIR = path.resolve(DEFAULT_DATA_DIR);
const RUNTIME_ENV_FILE = path.join(DATA_DIR, 'runtime-env.json');
const INBOX_FILE = path.join(DATA_DIR, 'inbox.json');
const PREFS_FILE = path.join(DATA_DIR, 'web-preferences.json');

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

let cachedWebPrefs = null;

async function loadWebPreferences() {
  if (cachedWebPrefs) return cachedWebPrefs;
  try {
    const raw = await fsp.readFile(PREFS_FILE, 'utf8');
    const parsed = JSON.parse(raw) || {};
    if (typeof parsed.pedestalVisible !== 'boolean') parsed.pedestalVisible = true;
    if (typeof parsed.characterVisible !== 'boolean') parsed.characterVisible = true;
    cachedWebPrefs = { ...DEFAULT_WEB_PREFERENCES, ...parsed };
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
      if (
        k === 'pedestalVisible' ||
        k === 'characterVisible' ||
        k === 'spectrumEnabled' ||
        k === 'dioramaEnabled' ||
        k === 'quickAskUseRoleCard'
      ) {
        if (typeof patch[k] === 'boolean') next[k] = patch[k];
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

function loadPersistedRuntimeEnv() {
  try {
    return JSON.parse(fs.readFileSync(RUNTIME_ENV_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function savePersistedRuntimeEnv(patch = {}) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const prev = loadPersistedRuntimeEnv();
    fs.writeFileSync(
      RUNTIME_ENV_FILE,
      JSON.stringify({ ...prev, ...patch, updatedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
  } catch {}
}

const SAVED_ENV = loadPersistedRuntimeEnv();

const PORT =
  Number.parseInt(process.env.PORT || SAVED_ENV.PORT || String(CLUSTER_CFG.localAgentPort || 19541), 10) ||
  19541;
const HOST = (process.env.HOST || '0.0.0.0').trim();
const DEVICE_NAME = (process.env.DEVICE_NAME || SAVED_ENV.DEVICE_NAME || os.hostname() || 'AGY-PC').trim();
const ROLE = 'agent';

const HOLO_BASE_URL = (
  process.env.KEMI_HOLO_BASE_URL || `http://127.0.0.1:${CLUSTER_CFG.holoPort || 19540}`
).replace(/\/+$/, '');
const KEMI_EVENT_URL = process.env.KEMI_EVENT_URL || `${HOLO_BASE_URL}/event`;
const KEMI_HEALTH_URL = `${HOLO_BASE_URL}/health`;

const SHARED_CLUSTER_FILE = path.join(os.homedir(), '.gemini', 'kemi-cluster.json');

function loadSharedClusterConfig() {
  try {
    if (fs.existsSync(SHARED_CLUSTER_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SHARED_CLUSTER_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

function getDynamicClusterAuth() {
  const shared = loadSharedClusterConfig();
  const saved = loadPersistedRuntimeEnv();
  const pin = String(
    shared.pin ||
      saved.REMOTE_PIN ||
      process.env.REMOTE_PIN ||
      process.env.PIN ||
      CLUSTER_CFG.pin ||
      '123456'
  ).trim();
  const clusterToken = String(
    shared.clusterToken ||
      saved.CLUSTER_TOKEN ||
      process.env.CLUSTER_TOKEN ||
      CLUSTER_CFG.clusterToken ||
      ''
  ).trim();
  const hubUrls = String(
    shared.hubUrl || saved.HUB_URL || process.env.HUB_URL || CLUSTER_CFG.hubUrl || ''
  )
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return { pin, clusterToken, hubUrls };
}

const INITIAL_AUTH = getDynamicClusterAuth();
let CLUSTER_TOKEN = INITIAL_AUTH.clusterToken;
let REMOTE_PIN = INITIAL_AUTH.pin;
const HUB_URLS = INITIAL_AUTH.hubUrls;

const DISCOVERY_ENABLED = process.env.DISCOVERY !== '0';
const DISCOVERY_UDP_PORT = Number.parseInt(process.env.DISCOVERY_UDP_PORT || String(PORT), 10) || PORT;

const NODE_UID =
  (process.env.NODE_UID || '').trim() ||
  `node_${crypto.createHash('sha256').update(`${os.hostname()}:${PORT}`).digest('hex').slice(0, 12)}`;

const APP_DATA_DIR =
  process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
const CLI_APP_DATA_DIR =
  process.env.ANTIGRAVITY_CLI_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity-cli');
const BRAIN_DIR = path.resolve(process.env.BRAIN_DIR || path.join(APP_DATA_DIR, 'brain'));
const DAEMON_DIR = path.resolve(path.join(APP_DATA_DIR, 'daemon'));
const DAEMON_DIRS = Array.from(
  new Set([DAEMON_DIR, path.resolve(path.join(CLI_APP_DATA_DIR, 'daemon'))])
);
const ARCHIVED_SIDECAR_FILE = path.join(DATA_DIR, 'archived-sessions.json');
const DELETED_SIDECAR_FILE = path.join(DATA_DIR, 'deleted-sessions.json');

function loadIdSetSync(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      const arr = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(arr)) return new Set(arr.map((x) => String(x)));
    }
  } catch {}
  return new Set();
}

function saveIdSetSync(filePath, idSet) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const list = Array.from(idSet).slice(-500);
    fs.writeFileSync(filePath, JSON.stringify(list, null, 2), 'utf8');
  } catch {}
}

const localArchivedFallbackSet = loadIdSetSync(ARCHIVED_SIDECAR_FILE);
const localDeletedSet = loadIdSetSync(DELETED_SIDECAR_FILE);

const CONVERSATION_ID_RE = /^[0-9a-f-]{36}$/i;
const HOOK_TTL_MS = 10 * 60 * 1000;

// Live granular AGY hook activity per conversationId + latest global state
const conversationHookMap = new Map();
const mainTurnDelegatedMap = new Map();
let latestGlobalHook = null;

// Queued command execution results to report back to Remote Hub on next heartbeat
const pendingCommandResults = [];
const processedCommandIds = new Set();

// Mutable runtime LS override (hydrated from env or runtime-env.json, updated via POST /api/refresh-ls)
let runtimeLsOverride = {
  address: (process.env.ANTIGRAVITY_LS_ADDRESS || SAVED_ENV.ANTIGRAVITY_LS_ADDRESS || '').trim(),
  csrfToken: (process.env.ANTIGRAVITY_CSRF_TOKEN || SAVED_ENV.ANTIGRAVITY_CSRF_TOKEN || '').trim(),
  projectId: (process.env.ANTIGRAVITY_PROJECT_ID || SAVED_ENV.ANTIGRAVITY_PROJECT_ID || '').trim(),
};

let cachedLsConfig = null;
let cachedLsCheckedAt = 0;
let lastHubRegistered = false;
let lastHubSyncAt = null;
let heartbeatTimerDebounce = null;
let heartbeatInFlight = false;

// ============================================================================
// Zero-Dep HTTP/HTTPS Client (supports self-signed TLS certs cleanly)
// ============================================================================

function requestJson(targetUrl, { method = 'GET', headers = {}, body = null, timeoutMs = 2500 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    try {
      const parsed = new URL(targetUrl);
      const isHttps = parsed.protocol === 'https:';
      const transport = isHttps ? https : http;
      const payloadBuf =
        body === null || body === undefined
          ? null
          : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');

      const reqHeaders = { ...headers };
      if (payloadBuf) {
        if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
        reqHeaders['Content-Length'] = String(payloadBuf.length);
      }

      const req = transport.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || (isHttps ? 443 : 80),
          path: parsed.pathname + parsed.search,
          method,
          headers: reqHeaders,
          rejectUnauthorized: false,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let data = {};
            try {
              data = raw ? JSON.parse(raw) : {};
            } catch {
              data = { raw };
            }
            const status = res.statusCode || 0;
            finish({ ok: status >= 200 && status < 300, status, data });
          });
          res.on('error', (err) => finish({ ok: false, status: 0, error: err.message }));
        }
      );

      const hardTimer = setTimeout(() => {
        try {
          req.destroy();
        } catch {}
        finish({ ok: false, status: 0, error: 'timeout' });
      }, timeoutMs);

      req.on('timeout', () => {
        clearTimeout(hardTimer);
        try {
          req.destroy();
        } catch {}
        finish({ ok: false, status: 0, error: 'timeout' });
      });

      req.on('error', (err) => {
        clearTimeout(hardTimer);
        finish({ ok: false, status: 0, error: err.code || err.message });
      });

      req.on('close', () => clearTimeout(hardTimer));

      if (payloadBuf) req.write(payloadBuf);
      req.end();
    } catch (err) {
      finish({ ok: false, status: 0, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

// ============================================================================
// Network, Auth & Badge Helpers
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
      const bcast = ipParts.map((octet, idx) => octet | (~maskParts[idx] & 255)).join('.');
      if (bcast !== item.address) targets.add(bcast);
    }
  }
  return Array.from(targets);
}

function normalizeRemoteIp(rawIp) {
  const ip = String(rawIp || '').trim();
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

function isLoopbackRequest(req) {
  const ip = normalizeRemoteIp(req.socket?.remoteAddress || '');
  return ip === '127.0.0.1' || ip === '::1';
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function checkRequestAuth(req, allowLoopbackBypass = false) {
  if (allowLoopbackBypass && isLoopbackRequest(req) && !req.headers.origin) {
    return true;
  }
  const live = getDynamicClusterAuth();
  CLUSTER_TOKEN = live.clusterToken;
  REMOTE_PIN = live.pin;
  if (CLUSTER_TOKEN) {
    const tokenHeader = req.headers['x-cluster-token'];
    const provided = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader || '';
    if (provided && safeEqual(provided.trim(), CLUSTER_TOKEN)) return true;
  }
  if (!REMOTE_PIN) return true;
  const pinHeader = req.headers['x-remote-pin'];
  const providedPin = Array.isArray(pinHeader) ? pinHeader[0] : pinHeader || '';
  if (providedPin && safeEqual(providedPin.trim(), REMOTE_PIN)) return true;
  return false;
}

function buildClusterHeaders(extra = {}) {
  const live = getDynamicClusterAuth();
  CLUSTER_TOKEN = live.clusterToken;
  REMOTE_PIN = live.pin;
  const headers = { ...extra };
  if (REMOTE_PIN) headers['X-Remote-Pin'] = REMOTE_PIN;
  if (CLUSTER_TOKEN) headers['X-Cluster-Token'] = CLUSTER_TOKEN;
  return headers;
}

function formatActivityParts(hookInfo) {
  if (!hookInfo || !hookInfo.state) return null;
  const ttl =
    hookInfo.state === 'waiting_input' || hookInfo.state === 'error'
      ? HOOK_TTL_MS
      : hookInfo.state === 'celebrate'
        ? 5500
        : 120_000;
  if (Date.now() - (hookInfo.updatedAt || 0) > ttl) return null;
  const tool = hookInfo.toolName ? ` ${hookInfo.toolName}` : '';
  switch (hookInfo.state) {
    case 'thinking':
      return { icon: '🧠', label: '思考中', badge: '🧠 思考中' };
    case 'working':
      return {
        icon: '🛠️',
        label: `执行${tool || '工具'}`,
        badge: `🛠️ 执行${tool || '工具'}`,
      };
    case 'subagents':
      return { icon: '🐝', label: '子智能体协作', badge: '🐝 子智能体协作' };
    case 'waiting_input':
      return { icon: '❓', label: '等待你确认!', badge: '❓ 等待你确认!' };
    case 'error':
      return { icon: '⚠️', label: `异常${tool}`, badge: `⚠️ 异常${tool}` };
    case 'celebrate':
      return { icon: '✨', label: '已完成', badge: '✨ 已完成' };
    default:
      return null;
  }
}

function formatActivityBadge(hookInfo) {
  return formatActivityParts(hookInfo)?.badge || null;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        req.resume();
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

// ============================================================================
// Optional KemiHolo.exe 3D Figurine Probe (Silent <80ms Web-Hub-Only Fallback)
// ============================================================================

async function probeHoloStatus() {
  const res = await requestJson(KEMI_HEALTH_URL, { timeoutMs: 80 });
  if (res.ok && res.data) {
    let desktopAudio = null;
    try {
      const [stRes, winRes] = await Promise.all([
        requestJson(`${HOLO_BASE_URL}/state`, { timeoutMs: 90 }),
        requestJson(`${HOLO_BASE_URL}/window-state`, { timeoutMs: 110 }),
      ]);
      const nowPlaying = stRes.ok && stRes.data?.nowPlaying ? stRes.data.nowPlaying : null;
      const specDiag = winRes.ok ? winRes.data?.rendererDiagnostics?.spectrumDiagnostics : null;
      const audDiag = winRes.ok ? winRes.data?.rendererDiagnostics?.audioDiagnostics : null;
      const audioActive = Boolean(audDiag?.isAudioActive && specDiag?.activeBarsCount > 0);
      let bands32 = null;
      if (audioActive && specDiag?.bandHeights) {
        const bh = specDiag.bandHeights;
        const maxRef = Math.max(0.4, Number(specDiag.maxHeightSetting) || 0.68) * 2.1;
        const sb = Math.min(1, (Number(bh.subBass) || 0) / maxRef);
        const bs = Math.min(1, (Number(bh.bass) || 0) / maxRef);
        const vm = Math.min(1, (Number(bh.vocalMid) || 0) / maxRef);
        const ht = Math.min(1, (Number(bh.highTreble) || 0) / maxRef);
        const anchors = [sb, bs, vm, ht];
        bands32 = Array.from({ length: 32 }, (_, i) => {
          const u = (i / 31) * 3;
          const idx = Math.min(2, Math.floor(u));
          const f = u - idx;
          const base = anchors[idx] * (1 - f) + anchors[idx + 1] * f;
          const ripple = 0.84 + 0.16 * Math.sin(Date.now() * 0.012 + i * 0.9);
          return Number(Math.min(1, Math.max(0, base * ripple)).toFixed(3));
        });
      }
      desktopAudio = {
        nowPlaying,
        audioActive,
        bands32,
        updatedAt: Date.now(),
      };
    } catch {}

    return {
      holoOnline: true,
      holoState: res.data.state || res.data.petState?.state || 'idle',
      desktopAudio,
    };
  }
  return {
    holoOnline: false,
    holoState: null,
    desktopAudio: null,
  };
}

async function notifyKemiHolo(payload) {
  const res = await requestJson(KEMI_EVENT_URL, {
    method: 'POST',
    body: payload,
    timeoutMs: 80,
  });
  return res.ok;
}

// ============================================================================
// Antigravity Language Server Auto-Discovery, In-Session RPC & Transcript Reader
// ============================================================================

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

async function probeLsEndpoint(address, csrfToken, timeoutMs = 1000) {
  if (!address || !csrfToken) return false;
  const cleanAddr = address.replace(/^https?:\/\//i, '');
  const res = await requestJson(
    `http://${cleanAddr}/product.v1.ConversationService/ListConversations`,
    {
      method: 'POST',
      headers: {
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrfToken,
        'x-codeium-csrf-token': csrfToken,
      },
      body: { pageSize: 1 },
      timeoutMs,
    }
  );
  return res.ok;
}

async function discoverLocalLsConfig(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedLsConfig && now - cachedLsCheckedAt < 15_000) {
    if (!cachedLsConfig.pid || isPidAlive(cachedLsConfig.pid)) {
      return cachedLsConfig;
    }
  }

  const projectId = runtimeLsOverride.projectId || '';

  if (runtimeLsOverride.address && runtimeLsOverride.csrfToken) {
    const cleanAddr = runtimeLsOverride.address.replace(/^https?:\/\//i, '');
    if (await probeLsEndpoint(cleanAddr, runtimeLsOverride.csrfToken, 1000)) {
      cachedLsConfig = {
        available: true,
        address: cleanAddr,
        csrfToken: runtimeLsOverride.csrfToken,
        projectId,
        pid: 0,
        source: 'env_or_refresh',
      };
      cachedLsCheckedAt = now;
      return cachedLsConfig;
    }
  }

  try {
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
        const info = JSON.parse(await fsp.readFile(item.fp, 'utf8'));
        const lsPort = Number(info.httpPort || info.port) || 0;
        if (!lsPort || !info.csrfToken) continue;
        if (info.pid && !isPidAlive(info.pid)) continue;
        const candidateAddr = `127.0.0.1:${lsPort}`;
        if (await probeLsEndpoint(candidateAddr, info.csrfToken, 1000)) {
          cachedLsConfig = {
            available: true,
            address: candidateAddr,
            csrfToken: String(info.csrfToken),
            projectId,
            pid: Number(info.pid) || 0,
            source: item.isCli ? 'cli_daemon_json' : 'daemon_json',
          };
          cachedLsCheckedAt = now;
          return cachedLsConfig;
        }
      } catch {}
    }
  } catch {}

  cachedLsConfig = {
    available: false,
    address: '',
    csrfToken: '',
    projectId,
    pid: 0,
    source: 'none',
  };
  cachedLsCheckedAt = now;
  return cachedLsConfig;
}

async function callLsRpc(rpcPath, body = {}, timeoutMs = 4000) {
  let ls = await discoverLocalLsConfig(false);
  if (!ls.available) return { ok: false, reason: 'ls_unavailable' };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await requestJson(`http://${ls.address}${rpcPath}`, {
      method: 'POST',
      headers: {
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': ls.csrfToken,
        'x-codeium-csrf-token': ls.csrfToken,
      },
      body,
      timeoutMs,
    });
    if (res.ok) return { ok: true, data: res.data, lsSource: ls.source };
    if (attempt === 0) {
      ls = await discoverLocalLsConfig(true);
      if (!ls.available) return { ok: false, reason: `http_${res.status}`, error: res.data };
    } else {
      return { ok: false, reason: `http_${res.status}`, error: res.data };
    }
  }
  return { ok: false, reason: 'unreachable' };
}

async function callConversationService(method, body = {}, timeoutMs = 3500) {
  return callLsRpc(`/product.v1.ConversationService/${method}`, body, timeoutMs);
}

async function sendReplyToConversation(conversationId, text, timeoutMs = 6000) {
  return callLsRpc(
    '/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
    {
      cascadeId: conversationId,
      items: [{ text }],
    },
    timeoutMs
  );
}

function isValidConversationId(id) {
  if (typeof id !== 'string' || !CONVERSATION_ID_RE.test(id)) return false;
  if (id.includes('..')) return false;
  const resolved = path.resolve(BRAIN_DIR, id);
  return resolved.startsWith(BRAIN_DIR + path.sep);
}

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

// ============================================================================
// Live AGY Quota Summary (`RetrieveUserQuotaSummary` -> Gemini & Claude/GPT Weekly + 5h)
// ============================================================================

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
      ''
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

let cachedQuotaSnapshot = { planName: null, planTier: null, quotaGroups: [], fetchedAt: 0 };

function formatResetCountdownZh(resetIso, nowMs) {
  if (!resetIso) return '满额待命';
  const targetMs = Date.parse(resetIso);
  if (!Number.isFinite(targetMs)) return '自动重置';
  const diffMs = targetMs - nowMs;
  if (diffMs <= 60_000) return '即将重置';
  const totalMins = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return hours > 0 ? `${days}天${hours}小时后重置` : `${days}天后重置`;
  if (hours > 0) return `${hours}小时${mins}分后重置`;
  return `${mins}分钟后重置`;
}

function formatResetCountdownEn(resetIso, nowMs) {
  if (!resetIso) return '';
  const targetMs = Date.parse(resetIso);
  if (!Number.isFinite(targetMs)) return '';
  const diffMs = targetMs - nowMs;
  if (diffMs <= 60_000) return 'Resets soon';
  const totalMins = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return hours > 0 ? `Resets in ${days}d ${hours}h` : `Resets in ${days}d`;
  if (hours > 0) return mins > 0 ? `Resets in ${hours}h ${mins}m` : `Resets in ${hours}h`;
  return `Resets in ${mins}m`;
}

function buildQuotaBucket(bucketId, windowKind, rawFrac, resetIso, nowMs) {
  const frac =
    typeof rawFrac === 'number' && Number.isFinite(rawFrac)
      ? Math.max(0, Math.min(1, rawFrac))
      : 1.0;
  const pct = Math.round(frac * 100);
  const tier = frac > 0.5 ? 'high' : frac >= 0.2 ? 'medium' : 'low';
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

async function getLocalQuotaSummary(force = false) {
  const nowMs = Date.now();
  if (!force && cachedQuotaSnapshot.fetchedAt > 0 && nowMs - cachedQuotaSnapshot.fetchedAt < 15_000) {
    return cachedQuotaSnapshot;
  }
  const ls = await discoverLocalLsConfig(false);
  if (!ls.available) {
    return cachedQuotaSnapshot;
  }

  const [quotaRes, modelCfgRes, userRes] = await Promise.all([
    callLsRpc('/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary', {}, 2200),
    callLsRpc('/exa.language_server_pb.LanguageServerService/GetCascadeModelConfigData', {}, 2200),
    callLsRpc('/exa.language_server_pb.LanguageServerService/GetUserStatus', {}, 1600),
  ]);

  let planName = cachedQuotaSnapshot.planName;
  let planTier = cachedQuotaSnapshot.planTier;
  if (userRes.ok) {
    const resolved = resolvePlanFromUserStatus(userRes.data?.userStatus);
    if (resolved.planName) {
      planName = resolved.planName;
      planTier = resolved.planTier;
    }
  }

  const quotaGroups = [];
  const rawGroups = quotaRes.data?.response?.groups;
  if (quotaRes.ok && Array.isArray(rawGroups) && rawGroups.length > 0) {
    for (const grp of rawGroups) {
      const rawTitle = String(grp.displayName || '').trim();
      const isGemini = /gemini/i.test(rawTitle);
      const groupId = isGemini ? 'gemini' : 'claude_gpt';
      const title = rawTitle || (isGemini ? 'Gemini Models' : 'Claude and GPT models');
      const zhSubtitle = isGemini ? 'Gemini 全系列共享额度' : 'Claude & GPT 第三方模型';
      const buckets = [];
      for (const b of Array.isArray(grp.buckets) ? grp.buckets : []) {
        const bid = String(b.bucketId || b.window || '').trim();
        const win = String(b.window || (bid.includes('5h') ? '5h' : 'weekly')).trim();
        buckets.push(buildQuotaBucket(bid, win, b.remainingFraction, b.resetTime, nowMs));
      }
      buckets.sort((a, b) => (a.window === 'weekly' ? -1 : b.window === 'weekly' ? 1 : 0));
      if (buckets.length > 0) {
        quotaGroups.push({ groupId, title, zhSubtitle, buckets });
      }
    }
  }

  const rawConfigs = Array.isArray(modelCfgRes.data?.clientModelConfigs)
    ? modelCfgRes.data.clientModelConfigs
    : [];
  if (quotaGroups.length === 0 && rawConfigs.length > 0) {
    const gem = rawConfigs.filter((c) => /^(Gemini|Orchestrator)\b/i.test(String(c.label || '')));
    const third = rawConfigs.filter((c) => /^(Claude|GPT)\b/i.test(String(c.label || '')));
    if (gem.length > 0) {
      const minG = gem.reduce(
        (acc, c) =>
          typeof c.quotaInfo?.remainingFraction === 'number'
            ? Math.min(acc, c.quotaInfo.remainingFraction)
            : acc,
        1
      );
      const rstG = gem.find((c) => c.quotaInfo?.resetTime)?.quotaInfo?.resetTime ?? null;
      quotaGroups.push({
        groupId: 'gemini',
        title: 'Gemini Models',
        zhSubtitle: 'Gemini 全系列共享额度',
        buckets: [buildQuotaBucket('gemini-weekly', 'weekly', minG, rstG, nowMs)],
      });
    }
    if (third.length > 0) {
      const minC = third.reduce(
        (acc, c) =>
          typeof c.quotaInfo?.remainingFraction === 'number'
            ? Math.min(acc, c.quotaInfo.remainingFraction)
            : acc,
        1
      );
      const rstC = third.find((c) => c.quotaInfo?.resetTime)?.quotaInfo?.resetTime ?? null;
      quotaGroups.push({
        groupId: 'claude_gpt',
        title: 'Claude and GPT models',
        zhSubtitle: 'Claude & GPT 第三方模型',
        buckets: [buildQuotaBucket('3p-weekly', 'weekly', minC, rstC, nowMs)],
      });
    }
  }

  if (quotaGroups.length > 0 || planName) {
    cachedQuotaSnapshot = { planName, planTier, quotaGroups, fetchedAt: nowMs };
  }
  return cachedQuotaSnapshot;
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
    personaName: cleaned,
    systemDirective: `请你全程代入「${cleaned}」这一角色的鲜明身份、性格与自然说话口吻与用户交流，语言自然沉浸，同时务必把用户提问的核心问题准确、清晰地回答到位。`,
  };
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
    const headLines = headBuf.subarray(0, hRead).toString('utf8').split('\n');
    headLines.pop();
    const tailLines = tailBuf.subarray(0, tRead).toString('utf8').split('\n');
    tailLines.shift();
    return [...headLines, ...tailLines].filter(Boolean);
  } finally {
    await fh.close();
  }
}

async function inspectBrainConversation(conversationId, maxMessages = 14, maxMsgChars = 1600) {
  if (!isValidConversationId(conversationId)) return { exists: false, recentMessages: [] };
  const transcriptPath = path.join(
    BRAIN_DIR,
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  );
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
      if (entry.status) lastStatus = entry.status;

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
      } else if (
        entry.source === 'SYSTEM' &&
        entry.type === 'SYSTEM_MESSAGE' &&
        entry.content &&
        !firstUserText
      ) {
        const match = String(entry.content).match(/Your assignment[^:]*:\s*([^\n]+)/i);
        if (match) firstUserText = match[1].trim();
      }
    }

    const recentMessages = messages.slice(-maxMessages);
    const lastMsg = recentMessages[recentMessages.length - 1];
    const inferredRunning = lastStatus !== 'DONE' && Date.now() - stat.mtimeMs < 90_000;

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

function attachHookActivityToSession(session, inferredTool = '') {
  const hook = conversationHookMap.get(session.id);
  const parts = hook ? formatActivityParts(hook) : null;
  const isStaleLsIdleHook =
    Boolean(parts) &&
    session.source === 'ls' &&
    session.runState !== 'RUN_STATE_RUNNING' &&
    (Number(session.subagentCount) || 0) <= 0 &&
    (hook.state === 'thinking' || hook.state === 'working' || hook.state === 'subagents') &&
    Date.now() - (hook.updatedAt || 0) > 25_000;
  if (parts && !isStaleLsIdleHook) {
    const isActiveState =
      hook.state === 'thinking' ||
      hook.state === 'working' ||
      hook.state === 'subagents' ||
      hook.state === 'waiting_input';
    return {
      ...session,
      runState: isActiveState ? 'RUN_STATE_RUNNING' : session.runState,
      hookState: hook.state,
      hookToolName: hook.toolName || null,
      hookMessage: hook.message || null,
      hookUpdatedAt: new Date(hook.updatedAt).toISOString(),
      activityBadge: parts.badge,
      liveActivity: {
        state: hook.state,
        icon: parts.icon,
        label: parts.label,
        badge: parts.badge,
        toolName: hook.toolName || null,
        message: hook.message || null,
        updatedAt: hook.updatedAt,
      },
    };
  }

  // Fallback inferred live activity when LS reports RUN_STATE_RUNNING
  if (session.runState === 'RUN_STATE_RUNNING') {
    const state = inferredTool ? 'working' : 'thinking';
    const icon = inferredTool ? '🛠️' : '🧠';
    const label = inferredTool ? `执行 ${inferredTool}` : '思考中';
    return {
      ...session,
      activityBadge: `${icon} ${label}`,
      liveActivity: {
        state,
        icon,
        label,
        badge: `${icon} ${label}`,
        toolName: inferredTool || null,
        updatedAt: Date.now(),
      },
    };
  }

  return session;
}

async function scanBrainSessions(limit = 25) {
  try {
    const entries = await fsp.readdir(BRAIN_DIR, { withFileTypes: true });
    const dirs = [];
    for (const ent of entries) {
      if (!ent.isDirectory() || !isValidConversationId(ent.name)) continue;
      if (localDeletedSet.has(ent.name)) continue;
      try {
        const tp = path.join(BRAIN_DIR, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
        const st = await fsp.stat(tp);
        dirs.push({ id: ent.name, mtimeMs: st.mtimeMs });
      } catch {}
    }
    dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const sessions = [];
    for (const d of dirs.slice(0, limit)) {
      const info = await inspectBrainConversation(d.id, 14, 1500);
      if (!info.exists) continue;
      sessions.push(
        attachHookActivityToSession(
          {
            id: d.id,
            title: info.title,
            summary: info.summary || (info.isSystemOnly ? '后台代理会话' : '暂无消息摘要'),
            runState: info.runState,
            updateTime: info.updateTime,
            createTime: info.createTime,
            archived: localArchivedFallbackSet.has(d.id),
            pinned: false,
            starred: false,
            tags: info.isSystemOnly ? ['agent'] : [],
            source: 'brain_fs',
            deviceId: NODE_UID,
            deviceName: DEVICE_NAME,
            recentMessages: info.recentMessages,
          },
          info.inferredTool
        )
      );
    }
    return sessions;
  } catch {
    return [];
  }
}

const SWARM_DAEMON_RE =
  /swarm_monitor|swarm_narrator|You are this swarm's stall monitor|You are this swarm's narrator/;
const swarmDaemonCache = new Map();

function isSystemSwarmDaemonConversation(convId) {
  if (!convId || !CONVERSATION_ID_RE.test(convId)) return false;
  if (swarmDaemonCache.has(convId)) return swarmDaemonCache.get(convId);
  const candidates = [
    path.join(BRAIN_DIR, convId, '.system_generated', 'logs', 'transcript.jsonl'),
    path.join(CLI_APP_DATA_DIR, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl'),
  ];
  for (const fp of candidates) {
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
  const candidates = [
    path.join(BRAIN_DIR, subId, '.system_generated', 'logs', 'transcript.jsonl'),
    path.join(CLI_APP_DATA_DIR, 'brain', subId, '.system_generated', 'logs', 'transcript.jsonl'),
  ];
  for (const fp of candidates) {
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
          })
        )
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
  const lsRes = await callConversationService('ListConversations', {
    pageSize: 60,
    includeArchived: true,
  });

  if (lsRes.ok && Array.isArray(lsRes.data?.conversations)) {
    const visibleConvs = lsRes.data.conversations.filter(
      (conv) => conv?.id && !localDeletedSet.has(conv.id)
    );
    const enriched = await Promise.all(
      visibleConvs.map(async (conv, idx) => {
        const isArchived = Boolean(conv.annotations?.archived);
        const isCandidateActive =
          !isArchived &&
          (idx < 8 ||
            conv.state?.runState === 'RUN_STATE_RUNNING' ||
            conversationHookMap.has(conv.id));
        const [brainInfo, activeSubCount] = await Promise.all([
          inspectBrainConversation(conv.id, 14, 1500),
          isCandidateActive ? countRunningChildSubagents(conv.id) : Promise.resolve(0),
        ]);
        const title =
          (conv.annotations?.title || '').trim() ||
          cleanSnippet(conv.state?.summary || '', 48) ||
          brainInfo.title ||
          `会话 ${conv.id.slice(0, 8)}`;
        const summary = cleanSnippet(brainInfo.summary || conv.state?.summary || '', 140);
        const attached = attachHookActivityToSession(
          {
            id: conv.id,
            title,
            summary,
            archived: isArchived,
            runState: activeSubCount > 0 ? 'RUN_STATE_RUNNING' : (conv.state?.runState || 'RUN_STATE_IDLE'),
            subagentCount: activeSubCount,
            updateTime:
              conv.state?.updateTime ||
              conv.metadata?.createTime ||
              brainInfo.updateTime ||
              new Date().toISOString(),
            createTime: conv.metadata?.createTime || brainInfo.createTime || '',
            pinned: Boolean(conv.annotations?.pinned),
            starred: Boolean(conv.annotations?.starred),
            tags: Array.from(
              new Set([...(conv.metadata?.tags || []), ...(conv.annotations?.tags || [])])
            ),
            projectId: conv.metadata?.projectId || '',
            source: 'ls',
            deviceId: NODE_UID,
            deviceName: DEVICE_NAME,
            recentMessages: brainInfo.recentMessages || [],
          },
          brainInfo.inferredTool
        );
        const isMainRunning = conv.state?.runState === 'RUN_STATE_RUNNING';
        if (activeSubCount > 0) {
          attached.subagentCount = activeSubCount;
          // Whenever activeSubCount > 0, never report session state as idle or celebrate regardless of hook TTL!
          const curLiveSt = attached.liveActivity?.state;
          if (
            !curLiveSt ||
            curLiveSt === 'idle' ||
            curLiveSt === 'celebrate' ||
            (!isMainRunning && curLiveSt !== 'waiting_input' && curLiveSt !== 'error')
          ) {
            const badge = `🐝 ${activeSubCount} 个子代理协作`;
            attached.hookState = 'subagents';
            attached.activityBadge = badge;
            attached.liveActivity = {
              ...(attached.liveActivity || {}),
              state: 'subagents',
              icon: '🐝',
              label: `${activeSubCount} 个子代理协作`,
              badge,
              subagentCount: activeSubCount,
              updatedAt: Date.now(),
            };
          } else if (attached.liveActivity) {
            attached.liveActivity.subagentCount = activeSubCount;
          }
        } else if (attached.liveActivity && attached.liveActivity.event === 'AutoStateSync') {
          attached.liveActivity.subagentCount = 0;
        }
        return attached;
      })
    );
    return { lsConnected: true, hasLocalAgy: true, sessions: enriched };
  }

  const fallbackSessions = await scanBrainSessions(25);
  const hasLocalAgy =
    fallbackSessions.length > 0 || fs.existsSync(BRAIN_DIR) || fs.existsSync(APP_DATA_DIR);
  return { lsConnected: false, hasLocalAgy, sessions: fallbackSessions };
}

async function getLocalSessionDetail(conversationId) {
  if (!isValidConversationId(conversationId)) return null;
  const [lsRes, brainInfo] = await Promise.all([
    callConversationService('GetConversation', { conversationId }),
    inspectBrainConversation(conversationId, 50, 4000),
  ]);
  if (lsRes.ok && lsRes.data?.id) {
    const conv = lsRes.data;
    return attachHookActivityToSession(
      {
        id: conv.id,
        title:
          (conv.annotations?.title || '').trim() ||
          cleanSnippet(conv.state?.summary || '', 48) ||
          brainInfo.title,
        summary: cleanSnippet(brainInfo.summary || conv.state?.summary || '', 180),
        runState: conv.state?.runState || 'RUN_STATE_IDLE',
        updateTime: conv.state?.updateTime || brainInfo.updateTime || '',
        createTime: conv.metadata?.createTime || brainInfo.createTime || '',
        archived: Boolean(conv.annotations?.archived),
        pinned: Boolean(conv.annotations?.pinned),
        starred: Boolean(conv.annotations?.starred),
        source: 'ls',
        deviceId: NODE_UID,
        deviceName: DEVICE_NAME,
        recentMessages: brainInfo.recentMessages || [],
      },
      brainInfo.inferredTool
    );
  }
  if (brainInfo.exists) {
    return attachHookActivityToSession(
      {
        id: conversationId,
        title: brainInfo.title,
        summary: brainInfo.summary,
        runState: brainInfo.runState,
        updateTime: brainInfo.updateTime,
        createTime: brainInfo.createTime,
        archived: localArchivedFallbackSet.has(conversationId),
        pinned: false,
        starred: false,
        source: 'brain_fs',
        deviceId: NODE_UID,
        deviceName: DEVICE_NAME,
        recentMessages: brainInfo.recentMessages,
      },
      brainInfo.inferredTool
    );
  }
  return null;
}

// ============================================================================
// Prompt Dispatch (In-Session Reply + New Conversation + Clipboard) & Holo Actions
// ============================================================================

function copyToClipboard(text) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const child = execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $input | Out-String -Stream | Set-Clipboard',
        ],
        { timeout: 3000, windowsHide: true },
        (err) => resolve(!err)
      );
      if (child.stdin) {
        child.stdin.write(text, 'utf8');
        child.stdin.end();
      }
    } else if (process.platform === 'darwin') {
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
    const parsed = JSON.parse(await fsp.readFile(INBOX_FILE, 'utf8'));
    if (Array.isArray(parsed)) list = parsed;
  } catch {}
  list.unshift(item);
  if (list.length > 50) list = list.slice(0, 50);
  await fsp.mkdir(path.dirname(INBOX_FILE), { recursive: true });
  await fsp.writeFile(INBOX_FILE, JSON.stringify(list, null, 2), 'utf8');
}

function scheduleFollowUpBurstHeartbeats() {
  for (const delay of [250, 1500, 3200, 5500]) {
    setTimeout(() => {
      sendHeartbeatToHubs().catch(() => {});
    }, delay).unref?.();
  }
}

async function executeLocalSendPrompt(body = {}) {
  const rawText = String(body.text || '').trim();
  if (!rawText) return { ok: false, statusCode: 400, error: '发送内容不能为空' };

  const conversationId = String(body.conversationId || '').trim();
  let mode = 'new_conversation';
  if (body.mode === 'clipboard_paste') {
    mode = 'clipboard_paste';
  } else if (body.mode === 'reply_conversation' || (conversationId && body.mode !== 'new_conversation')) {
    mode = 'reply_conversation';
  }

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

  const customTags = Array.isArray(body.tags)
    ? body.tags.map((t) => String(t).trim()).filter(Boolean)
    : ['mobile-remote'];
  const rawTitle = String(body.title || '').trim();
  const title = rawTitle || (persona ? `⚡ [${persona.personaName}] ${rawText.slice(0, 20)}` : '');
  const model = String(body.model || 'gemini-helium-medium').trim();

  const kemiNotified = await notifyKemiHolo({
    state: 'thinking',
    icon: 'star',
    message: cleanSnippet(rawText, 48),
    source: 'mobile-hub',
    timestamp: Date.now(),
  });

  // Mode 1: Direct In-Session Follow-Up Reply into an existing conversationId!
  if (mode === 'reply_conversation') {
    if (!CONVERSATION_ID_RE.test(conversationId)) {
      return { ok: false, statusCode: 400, error: '无效的会话 ID (conversationId)' };
    }
    const replyRes = await sendReplyToConversation(conversationId, promptToSend, 6500);
    if (replyRes.ok) {
      conversationHookMap.set(conversationId, {
        conversationId,
        state: 'thinking',
        message: cleanSnippet(rawText, 60),
        updatedAt: Date.now(),
      });
      setTimeout(() => {
        const cur = conversationHookMap.get(conversationId);
        if (cur && cur.message === cleanSnippet(rawText, 60) && Date.now() - cur.updatedAt >= 11_000) {
          conversationHookMap.delete(conversationId);
        }
      }, 12_000).unref?.();
      scheduleFollowUpBurstHeartbeats();
      return {
        ok: true,
        statusCode: 200,
        delivered: 'cascade_reply',
        mode: 'reply_conversation',
        lsConnected: true,
        deviceName: DEVICE_NAME,
        conversationId,
        personaName: persona?.personaName || null,
        kemiNotified,
        message: `已发送至当前会话 (${DEVICE_NAME})，AGY 正在回复`,
      };
    }
    return {
      ok: false,
      statusCode: 502,
      error: `无法向 ${DEVICE_NAME} 的会话发送追问 (${replyRes.reason || 'LS 未连接'})`,
    };
  }

  // Mode 2: Create a brand-new conversation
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
      conversationHookMap.set(conv.id, {
        conversationId: conv.id,
        state: 'thinking',
        message: cleanSnippet(rawText, 60),
        updatedAt: Date.now(),
      });
      scheduleFollowUpBurstHeartbeats();
      return {
        ok: true,
        statusCode: 200,
        delivered: 'conversation_service',
        mode: 'new_conversation',
        lsConnected: true,
        deviceName: DEVICE_NAME,
        conversationId: conv.id,
        model,
        personaName: persona?.personaName || null,
        kemiNotified,
        message: `已直接创建 AGY 会话并派发任务 (${DEVICE_NAME})`,
      };
    }
  }

  // Mode 3 / Fallback: Clipboard + Inbox Queue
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

  return {
    ok: true,
    statusCode: 200,
    delivered: mode === 'clipboard_paste' ? 'clipboard_paste' : 'fallback_clipboard_and_queue',
    lsConnected: false,
    deviceName: DEVICE_NAME,
    clipboardCopied,
    kemiNotified,
    inboxId: inboxItem.id,
    message: clipboardCopied
      ? `已复制到 ${DEVICE_NAME} 剪贴板并写入待办队列`
      : `已写入 ${DEVICE_NAME} 待办队列 (inbox.json)`,
  };
}

async function executeLocalManageSession(body = {}) {
  const action = String(body.action || '').trim().toLowerCase();
  const conversationId = String(body.conversationId || '').trim();
  if (!['archive', 'unarchive', 'delete'].includes(action)) {
    return {
      ok: false,
      statusCode: 400,
      error: '无效的 action（仅支持 archive | unarchive | delete）',
    };
  }
  if (!isValidConversationId(conversationId)) {
    return {
      ok: false,
      statusCode: 400,
      error: '无效的会话 ID (需为 36 位 UUID)',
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
      4500
    );
    if (archived) localArchivedFallbackSet.add(conversationId);
    else localArchivedFallbackSet.delete(conversationId);
    saveIdSetSync(ARCHIVED_SIDECAR_FILE, localArchivedFallbackSet);

    if (rpcRes.ok) {
      scheduleFollowUpBurstHeartbeats();
      return {
        ok: true,
        statusCode: 200,
        action,
        archived,
        conversationId,
        deviceId: NODE_UID,
        deviceName: DEVICE_NAME,
        via: 'conversation_service',
        message: archived
          ? `📦 已归档 ${DEVICE_NAME} 上的会话`
          : `↩️ 已恢复 ${DEVICE_NAME} 上的归档会话`,
      };
    }

    // Sidecar fallback only if LS is currently closed
    const brainPath = path.resolve(BRAIN_DIR, conversationId);
    if (brainPath.startsWith(BRAIN_DIR + path.sep) && fs.existsSync(brainPath)) {
      scheduleFollowUpBurstHeartbeats();
      return {
        ok: true,
        statusCode: 200,
        action,
        archived,
        conversationId,
        deviceId: NODE_UID,
        deviceName: DEVICE_NAME,
        via: 'sidecar_fallback',
        message: archived
          ? `📦 已归档 ${DEVICE_NAME} 上的本地会话`
          : `↩️ 已恢复 ${DEVICE_NAME} 上的本地会话`,
      };
    }

    return {
      ok: false,
      statusCode: 502,
      error: `无法在 ${DEVICE_NAME} 上${archived ? '归档' : '恢复'}会话 (${rpcRes.reason || 'LS 未连接'})`,
    };
  }

  // action === 'delete'
  const delRes = await callConversationService('DeleteConversation', { conversationId }, 4500);
  conversationHookMap.delete(conversationId);
  localArchivedFallbackSet.delete(conversationId);
  saveIdSetSync(ARCHIVED_SIDECAR_FILE, localArchivedFallbackSet);

  const brainPath = path.resolve(BRAIN_DIR, conversationId);
  const hadBrainDir = brainPath.startsWith(BRAIN_DIR + path.sep) && fs.existsSync(brainPath);
  if (delRes.ok || hadBrainDir) {
    localDeletedSet.add(conversationId);
    saveIdSetSync(DELETED_SIDECAR_FILE, localDeletedSet);
    if (hadBrainDir) {
      await fsp.rm(brainPath, { recursive: true, force: true }).catch(() => {});
    }
    scheduleFollowUpBurstHeartbeats();
    return {
      ok: true,
      statusCode: 200,
      action: 'delete',
      deleted: true,
      conversationId,
      deviceId: NODE_UID,
      deviceName: DEVICE_NAME,
      via: delRes.ok ? 'conversation_service' : 'brain_fs_fallback',
      message: `🗑️ 已从 ${DEVICE_NAME} 永久删除该会话`,
    };
  }

  return {
    ok: false,
    statusCode: 502,
    error: `无法在 ${DEVICE_NAME} 上删除该会话 (${delRes.reason || 'LS 未连接'})`,
  };
}

async function executeLocalHoloAction(body = {}) {
  const state = String(body.state || body.action || 'celebrate').trim();
  const message = typeof body.message === 'string' ? body.message : `Remote action: ${state}`;
  const icon = typeof body.icon === 'string' ? body.icon : undefined;
  const delivered = await notifyKemiHolo({
    state,
    message,
    icon,
    source: 'mobile-hub',
    timestamp: Date.now(),
  });
  return {
    ok: delivered,
    holoOnline: delivered,
    state,
    deviceName: DEVICE_NAME,
    message: delivered
      ? `已向 ${DEVICE_NAME} 3D 桌宠发送动作: ${state}`
      : `${DEVICE_NAME} 当前未运行 KemiHolo.exe (Web-Hub-Only 模式)`,
  };
}

// ============================================================================
// Push-in-Heartbeat + Pending-Command Pull to Remote Hub (One-Way NAT Ready)
// ============================================================================

const dynamicHubUrls = new Set(HUB_URLS);

function syncDynamicHubUrls() {
  const live = getDynamicClusterAuth();
  CLUSTER_TOKEN = live.clusterToken;
  REMOTE_PIN = live.pin;
  if (live.hubUrls.length > 0) {
    dynamicHubUrls.clear();
    for (const u of live.hubUrls) dynamicHubUrls.add(u);
  }
}

async function processPendingCommandsFromHub(commands) {
  if (!Array.isArray(commands) || commands.length === 0) return false;
  let executedAny = false;

  for (const cmd of commands) {
    if (!cmd || typeof cmd !== 'object') continue;
    const cmdId = String(cmd.id || cmd.commandId || '').trim();
    if (cmdId && processedCommandIds.has(cmdId)) continue;
    if (cmdId) {
      processedCommandIds.add(cmdId);
      if (processedCommandIds.size > 200) {
        const first = processedCommandIds.values().next().value;
        processedCommandIds.delete(first);
      }
    }

    const type = String(cmd.type || cmd.action || 'send').toLowerCase();
    const payload = cmd.payload && typeof cmd.payload === 'object' ? cmd.payload : cmd;
    let result;
    let statusCode = 200;
    if (type === 'holo-action' || type === 'holo_action' || type === 'holo') {
      result = await executeLocalHoloAction(payload);
    } else if (type === 'manage-session' || type === 'manage_session') {
      result = await executeLocalManageSession(payload);
      statusCode = result.statusCode || (result.ok ? 200 : 502);
    } else if (type === 'get-session' || type === 'get_session') {
      const detail = await getLocalSessionDetail(String(payload.conversationId || ''));
      statusCode = detail ? 200 : 404;
      result = detail ? { ok: true, session: detail } : { ok: false, error: '未找到该会话' };
    } else {
      result = await executeLocalSendPrompt(payload);
      statusCode = result.statusCode || 200;
    }

    if (cmdId) {
      pendingCommandResults.push({
        id: cmdId,
        commandId: cmdId,
        ok: Boolean(result.ok),
        statusCode,
        result,
        completedAt: new Date().toISOString(),
      });
    }
    executedAny = true;
  }
  return executedAny;
}

async function sendHeartbeatToHubs() {
  syncDynamicHubUrls();
  if (dynamicHubUrls.size === 0 || heartbeatInFlight) return lastHubRegistered;
  heartbeatInFlight = true;
  try {
    const [local, holo, quotaInfo] = await Promise.all([
      getLocalSessions(),
      probeHoloStatus(),
      getLocalQuotaSummary(false),
    ]);
    const ls = await discoverLocalLsConfig(false);

    const hookSnapshot = {};
    for (const [cid, h] of conversationHookMap.entries()) {
      const parts = formatActivityParts(h);
      if (parts) {
        hookSnapshot[cid] = {
          ...h,
          icon: parts.icon,
          label: parts.label,
          badge: parts.badge,
        };
      } else {
        conversationHookMap.delete(cid);
      }
    }

    const resultsToFlush = pendingCommandResults.splice(0, pendingCommandResults.length);

    const payload = {
      nodeUid: NODE_UID,
      deviceName: DEVICE_NAME,
      role: ROLE,
      port: PORT,
      httpsPort: null,
      addresses: getLanAddresses().map((a) => a.address),
      hasLocalAgy: local.hasLocalAgy,
      agyRunning: Boolean(ls.available),
      lsConnected: Boolean(ls.available),
      lsSource: ls.source,
      holoOnline: holo.holoOnline,
      holoState: holo.holoState,
      desktopAudio: holo.desktopAudio || null,
      planName: quotaInfo.planName || null,
      planTier: quotaInfo.planTier || classifyPlanTier(quotaInfo.planName) || null,
      quotaGroups: quotaInfo.quotaGroups || [],
      activeActivity:
        latestGlobalHook && formatActivityParts(latestGlobalHook)
          ? { ...latestGlobalHook, ...formatActivityParts(latestGlobalHook) }
          : null,
      hookStates: hookSnapshot,
      sessions: local.sessions,
      commandResults: resultsToFlush.length > 0 ? resultsToFlush : undefined,
    };

    const headers = buildClusterHeaders({ 'Content-Type': 'application/json' });
    let anyOk = false;
    let shouldFollowUp = false;

    await Promise.all(
      Array.from(dynamicHubUrls).map(async (hubUrl) => {
        let res = await requestJson(`${hubUrl}/api/register-node`, {
          method: 'POST',
          headers,
          body: payload,
          timeoutMs: 3500,
        });
        if (!res.ok && hubUrl.startsWith('https://')) {
          const httpFallback = hubUrl.replace(/^https:\/\//i, 'http://');
          const fb = await requestJson(`${httpFallback}/api/register-node`, {
            method: 'POST',
            headers,
            body: payload,
            timeoutMs: 2500,
          });
          if (fb.ok) res = fb;
        }
        if (res.ok) {
          anyOk = true;
          lastHubSyncAt = new Date().toISOString();
          const cmds = res.data?.pendingCommands || res.data?.commands;
          if (Array.isArray(cmds) && cmds.length > 0) {
            const ran = await processPendingCommandsFromHub(cmds);
            if (ran) shouldFollowUp = true;
          }
        }
      })
    );

    lastHubRegistered = anyOk;
    if (shouldFollowUp) {
      setTimeout(() => {
        sendHeartbeatToHubs().catch(() => {});
      }, 120).unref();
    }
    return anyOk;
  } finally {
    heartbeatInFlight = false;
  }
}

function scheduleDebouncedHeartbeat(delayMs = 200) {
  if (heartbeatTimerDebounce) clearTimeout(heartbeatTimerDebounce);
  heartbeatTimerDebounce = setTimeout(() => {
    heartbeatTimerDebounce = null;
    sendHeartbeatToHubs().catch(() => {});
  }, delayMs);
  heartbeatTimerDebounce.unref?.();
}

// ============================================================================
// Gentle Single-Packet UDP Announcement + 2.5s Tunnel Heartbeat Loop
// ============================================================================

let udpSocket = null;

function startBackgroundSync() {
  if (DISCOVERY_ENABLED) {
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', () => {
        try {
          sock.close();
        } catch {}
        udpSocket = null;
      });
      sock.bind(DISCOVERY_UDP_PORT, '0.0.0.0', () => {
        try {
          sock.setBroadcast(true);
          udpSocket = sock;
        } catch {}
      });
    } catch {}

    setInterval(async () => {
      if (!udpSocket) return;
      const ls = await discoverLocalLsConfig(false);
      const pkt = Buffer.from(
        JSON.stringify({
          service: 'agy-mobile-remote',
          type: 'node_announce',
          nodeUid: NODE_UID,
          deviceName: DEVICE_NAME,
          port: PORT,
          hasLocalAgy: true,
          lsConnected: Boolean(ls.available),
          ts: Date.now(),
        }),
        'utf8'
      );
      for (const bcast of getDirectedBroadcastAddresses()) {
        try {
          udpSocket.send(pkt, 0, pkt.length, DISCOVERY_UDP_PORT, bcast);
        } catch {}
      }
    }, 15_000).unref();
  }

  // Immediate registration + 2.5s Push-in-Heartbeat / Pending-Command Pull loop for live in-session chat!
  setTimeout(() => {
    sendHeartbeatToHubs().catch(() => {});
  }, 150).unref();
  setInterval(() => {
    sendHeartbeatToHubs().catch(() => {});
  }, 2500).unref();
}

// ============================================================================
// HTTP API Server
// ============================================================================

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname === '/api/ping' && req.method === 'GET') {
    const [ls, holo] = await Promise.all([discoverLocalLsConfig(false), probeHoloStatus()]);
    return sendJson(res, 200, {
      ok: true,
      service: 'agy-mobile-remote',
      version: '2.2.0',
      pid: process.pid,
      nodeUid: NODE_UID,
      deviceName: DEVICE_NAME,
      role: ROLE,
      port: PORT,
      authRequired: Boolean(REMOTE_PIN),
      hasLocalAgy: true,
      agyRunning: Boolean(ls.available),
      lsConnected: Boolean(ls.available),
      lsSource: ls.source,
      holoOnline: holo.holoOnline,
      holoState: holo.holoState,
    });
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    const [ls, holo] = await Promise.all([discoverLocalLsConfig(false), probeHoloStatus()]);
    return sendJson(res, 200, {
      ok: true,
      version: '2.2.0',
      pid: process.pid,
      bundledPluginAgent: true,
      nodeUid: NODE_UID,
      deviceName: DEVICE_NAME,
      role: ROLE,
      port: PORT,
      authRequired: Boolean(REMOTE_PIN),
      lsConfigured: Boolean(ls.available),
      lsConnected: Boolean(ls.available),
      lsSource: ls.source,
      lsAddress: ls.address || null,
      hasLocalAgy: true,
      agyRunning: Boolean(ls.available),
      holoOnline: holo.holoOnline,
      holoState: holo.holoState,
      hubUrls: Array.from(dynamicHubUrls),
      hubRegistered: lastHubRegistered,
      lastHubSyncAt,
      lanAddresses: getLanAddresses(),
      timestamp: new Date().toISOString(),
    });
  }

  const allowLoopback = pathname === '/api/hook-event' || pathname === '/api/refresh-ls';
  if (!checkRequestAuth(req, allowLoopback)) {
    return sendJson(res, 401, {
      ok: false,
      authRequired: true,
      error: 'Unauthorized: valid X-Remote-Pin or X-Cluster-Token required',
    });
  }

  if (pathname === '/api/hook-event' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }

    let state = String(body.state || 'working').trim();
    const actorRole = body.actorRole === 'subagent' ? 'subagent' : 'main';
    const convId = String(body.conversationId || body.rootConversationId || '').trim();
    if (convId && isSystemSwarmDaemonConversation(convId)) {
      return sendJson(res, 200, { ok: true, ignored: 'system_swarm_daemon' });
    }
    const evName = String(body.event || body.hookEventName || '');
    const rawToolName = String(body.toolName || '').trim();
    if (rawToolName === 'update_focus' || rawToolName === 'update_steps') {
      return sendJson(res, 200, { ok: true, ignored: 'metadata_tool' });
    }
    const nowHookTs = Date.now();
    const prevHookRec = convId ? conversationHookMap.get(convId) : null;
    if (actorRole === 'main' && prevHookRec) {
      if (
        (evName === 'PostToolUse' && rawToolName === 'ask_question') ||
        evName === 'PreInvocation' ||
        evName === 'Stop'
      ) {
        prevHookRec.waitingEnteredAt = 0;
      } else if (
        prevHookRec.state === 'waiting_input' &&
        nowHookTs - (prevHookRec.waitingEnteredAt || prevHookRec.updatedAt || 0) < 2500 &&
        (evName === 'PreToolUse' || evName === 'PostToolUse') &&
        rawToolName !== 'ask_question' &&
        (state === 'thinking' || state === 'working')
      ) {
        return sendJson(res, 200, {
          ok: true,
          badge: formatActivityBadge(prevHookRec),
          state: prevHookRec.state,
          stickyWaiting: true,
        });
      }
    }
    if (actorRole === 'main' && convId) {
      if (evName === 'PreInvocation') {
        mainTurnDelegatedMap.delete(convId);
      } else if (
        body.delegatedToSubagent === true ||
        body.toolName === 'invoke_subagent' ||
        body.toolName === 'send_message' ||
        body.toolName === 'run_workflow'
      ) {
        mainTurnDelegatedMap.set(convId, Date.now());
      }
    }
    let effectiveSubCount =
      typeof body.subagentCount === 'number' ? body.subagentCount : undefined;
    let effectiveMsg = body.message ? String(body.message) : null;
    if (actorRole === 'main' && state === 'celebrate') {
      const liveSubs = convId ? await countRunningChildSubagents(convId) : 0;
      const recentDelTs = convId ? mainTurnDelegatedMap.get(convId) || 0 : 0;
      const handedOff =
        liveSubs > 0 ||
        body.handoffToSubagents === true ||
        (recentDelTs > 0 && Date.now() - recentDelTs <= 120_000) ||
        (typeof effectiveSubCount === 'number' && effectiveSubCount > 0);
      if (convId) mainTurnDelegatedMap.delete(convId);
      if (handedOff) {
        state = 'subagents';
        effectiveSubCount = Math.max(1, liveSubs, effectiveSubCount || 1);
        effectiveMsg = '主会话已完成交接，子智能体继续执行中…';
      }
    }
    const record = {
      conversationId: convId || null,
      actorRole,
      event: evName,
      state,
      toolName: body.toolName ? String(body.toolName) : null,
      subagentCount: effectiveSubCount,
      icon: state === 'subagents' ? '🐝' : body.icon ? String(body.icon) : null,
      message: effectiveMsg,
      waitingEnteredAt:
        state === 'waiting_input'
          ? prevHookRec?.state === 'waiting_input' && prevHookRec.waitingEnteredAt
            ? prevHookRec.waitingEnteredAt
            : nowHookTs
          : 0,
      updatedAt: nowHookTs,
    };

    if (!(actorRole === 'subagent' && state === 'celebrate')) {
      latestGlobalHook = record;
    }
    if (convId) {
      conversationHookMap.set(convId, record);
    }
    if (
      body.rootConversationId &&
      body.rootConversationId !== convId &&
      !(actorRole === 'subagent' && (state === 'celebrate' || state === 'idle'))
    ) {
      const rootKey = String(body.rootConversationId);
      const existingRoot = conversationHookMap.get(rootKey);
      const mainActivelyRunning =
        existingRoot &&
        existingRoot.actorRole === 'main' &&
        ['thinking', 'working', 'waiting_input', 'error'].includes(existingRoot.state) &&
        Date.now() - existingRoot.updatedAt < 45_000;
      if (!mainActivelyRunning) {
        conversationHookMap.set(rootKey, {
          ...record,
          state: state === 'error' || state === 'waiting_input' ? state : 'subagents',
        });
      }
    }

    scheduleDebouncedHeartbeat(180);
    return sendJson(res, 200, {
      ok: true,
      badge: formatActivityBadge(record),
      state: record.state,
    });
  }

  if (pathname === '/api/refresh-ls' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }

    const patch = {};
    if (typeof body.lsAddress === 'string' && body.lsAddress.trim()) {
      runtimeLsOverride.address = body.lsAddress.trim();
      patch.ANTIGRAVITY_LS_ADDRESS = runtimeLsOverride.address;
    }
    if (typeof body.csrfToken === 'string' && body.csrfToken.trim()) {
      runtimeLsOverride.csrfToken = body.csrfToken.trim();
      patch.ANTIGRAVITY_CSRF_TOKEN = runtimeLsOverride.csrfToken;
    }
    if (typeof body.projectId === 'string' && body.projectId.trim()) {
      runtimeLsOverride.projectId = body.projectId.trim();
      patch.ANTIGRAVITY_PROJECT_ID = runtimeLsOverride.projectId;
    }
    if (Object.keys(patch).length > 0) {
      savePersistedRuntimeEnv(patch);
    }

    const ls = await discoverLocalLsConfig(true);
    const [local, holo, hubOk] = await Promise.all([
      getLocalSessions(),
      probeHoloStatus(),
      sendHeartbeatToHubs(),
    ]);

    return sendJson(res, 200, {
      ok: true,
      deviceName: DEVICE_NAME,
      nodeUid: NODE_UID,
      lsConnected: Boolean(ls.available),
      lsSource: ls.source,
      lsAddress: ls.address || null,
      sessionCount: local.sessions.length,
      holoOnline: holo.holoOnline,
      holoState: holo.holoState,
      hubRegistered: hubOk,
      hubUrl: Array.from(dynamicHubUrls)[0] || null,
      pinConfigured: Boolean(REMOTE_PIN),
    });
  }

  if (pathname === '/api/preferences' && req.method === 'GET') {
    const preferences = await loadWebPreferences();
    return sendJson(res, 200, { ok: true, preferences });
  }

  if (pathname === '/api/preferences' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const patch =
      body && typeof body.preferences === 'object' && body.preferences
        ? body.preferences
        : body || {};
    const preferences = await saveWebPreferences(patch);
    return sendJson(res, 200, { ok: true, preferences });
  }

  if (pathname === '/api/quota' && req.method === 'GET') {
    const quota = await getLocalQuotaSummary(urlObj.searchParams.get('fresh') === '1');
    return sendJson(res, 200, {
      ok: true,
      deviceName: DEVICE_NAME,
      planName: quota.planName || null,
      planTier: quota.planTier || classifyPlanTier(quota.planName) || null,
      quotaGroups: quota.quotaGroups || [],
      fetchedAt: quota.fetchedAt || Date.now(),
    });
  }

  if (pathname === '/api/wear/compact-snapshot' && req.method === 'GET') {
    const rawActiveLim = Number.parseInt(urlObj.searchParams.get('activeLimit') ?? '12', 10);
    const activeLimit = Number.isFinite(rawActiveLim) ? Math.min(25, Math.max(0, rawActiveLim)) : 12;
    const rawArchivedLim = Number.parseInt(urlObj.searchParams.get('archivedLimit') ?? '10', 10);
    const archivedLimit = Number.isFinite(rawArchivedLim) ? Math.min(20, Math.max(0, rawArchivedLim)) : 10;

    const [local, quota] = await Promise.all([getLocalSessions(), getLocalQuotaSummary(false)]);
    const shortDev = String(DEVICE_NAME || 'AGY').replace(/^[^の]{1,10}の/, '').trim().slice(0, 12) || 'AGY';
    const activeAll = [];
    const archivedAll = [];
    for (const s of local.sessions) {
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
    let petState = 'idle';
    let bestPriority = 0;
    let totalSubagents = 0;
    const activeStates = activeAll.map((s) => {
      const act = s.liveActivity;
      let freshAct = null;
      if (act && act.state && act.state !== 'idle') {
        const updMs = typeof act.updatedAt === 'number' ? act.updatedAt : Date.parse(String(act.updatedAt || ''));
        const ageMs = Number.isFinite(updMs) ? Date.now() - updMs : 0;
        const expired =
          (act.state === 'celebrate' && ageMs > 5500) ||
          ((act.state === 'thinking' || act.state === 'working' || act.state === 'subagents') &&
            s.runState !== 'RUN_STATE_RUNNING' &&
            ageMs > 25_000);
        if (!expired) freshAct = act;
      }
      const rawSub = Math.max(0, Math.round(Number(freshAct?.subagentCount ?? s.subagentCount ?? 0)));
      let st = 'idle';
      if (freshAct) {
        const rawSt = String(freshAct.state || '').trim().toLowerCase();
        if (rawSt === 'error' || rawSt === 'waiting_input' || rawSt === 'celebrate') st = rawSt;
        else if (rawSub > 0) st = 'subagents';
        else st = rawSt || 'working';
      } else if (s.runState === 'RUN_STATE_RUNNING') {
        st = rawSub > 0 ? 'subagents' : 'thinking';
      }
      const sub = st === 'idle' || st === 'celebrate' ? 0 : rawSub;
      const prio = STATE_PRIORITY[st] ?? 0;
      if (prio > bestPriority) {
        bestPriority = prio;
        petState = st;
      }
      totalSubagents += sub;
      return { session: s, st, sub };
    });
    if (totalSubagents > 0 && (petState === 'thinking' || petState === 'working' || petState === 'idle')) {
      petState = 'subagents';
    }

    const toPct = (b) => {
      if (!b) return 100;
      const raw = b.remainingPercent !== undefined ? Number(b.remainingPercent) : Math.round(Number(b.remainingFraction ?? 1) * 100);
      return Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : 100;
    };
    const quotas = (Array.isArray(quota.quotaGroups) ? quota.quotaGroups : []).map((grp) => {
      const title = String(grp?.title || '');
      const isGemini = grp?.groupId === 'gemini' || /gemini/i.test(title);
      const isClaude = !isGemini && (grp?.groupId === 'claude_gpt' || /claude|gpt/i.test(title));
      const buckets = Array.isArray(grp?.buckets) ? grp.buckets : [];
      const weeklyBucket = buckets.find((b) => b?.window === 'weekly' || /week/i.test(String(b?.bucketId || b?.shortLabel || '')));
      const h5Bucket = buckets.find((b) => b?.window === '5h' || /5h|hour/i.test(String(b?.bucketId || b?.shortLabel || '')));
      return {
        name: isGemini ? 'Gemini' : isClaude ? 'Claude' : title.slice(0, 10) || 'Model',
        w: toPct(weeklyBucket),
        h5: toPct(h5Bucket),
        wResetTime: weeklyBucket?.resetTime || null,
        h5ResetTime: h5Bucket?.resetTime || null,
        wResetText: weeklyBucket?.resetText || '',
        h5ResetText: h5Bucket?.resetText || '',
      };
    });

    return sendJson(res, 200, {
      ok: true,
      ts: Date.now(),
      planName: quota.planName || null,
      planTier: quota.planTier || classifyPlanTier(quota.planName) || null,
      onlineDevicesCount: 1,
      devices: [{ id: shortDev, name: shortDev, online: true }],
      petState,
      subagents: totalSubagents,
      quotas,
      activeCount: activeAll.length,
      archivedCount: archivedAll.length,
      active: activeStates.slice(0, activeLimit).map(({ session, st, sub }) => ({
        id: session.id,
        title: String(session.title || session.summary || `会话 ${session.id.slice(0, 8)}`).slice(0, 28),
        dev: shortDev,
        st,
        sub,
      })),
      archived: archivedAll.slice(0, archivedLimit).map((session) => ({
        id: session.id,
        title: String(session.title || session.summary || `会话 ${session.id.slice(0, 8)}`).slice(0, 28),
        dev: shortDev,
      })),
    });
  }

  if (pathname === '/api/sessions' && req.method === 'GET') {
    const [local, holo, quota] = await Promise.all([
      getLocalSessions(),
      probeHoloStatus(),
      getLocalQuotaSummary(false),
    ]);
    const localNode = {
      id: NODE_UID,
      nodeUid: NODE_UID,
      name: DEVICE_NAME,
      url: `http://127.0.0.1:${PORT}`,
      isLocal: true,
      online: true,
      hasLocalAgy: local.hasLocalAgy,
      lsConnected: local.lsConnected,
      holoOnline: holo.holoOnline,
      holoState: holo.holoState,
      desktopAudio: holo.desktopAudio || null,
      planName: quota.planName || null,
      planTier: quota.planTier || classifyPlanTier(quota.planName) || null,
      quotaGroups: quota.quotaGroups || [],
    };
    return sendJson(res, 200, {
      ok: true,
      nodeUid: NODE_UID,
      deviceName: DEVICE_NAME,
      role: ROLE,
      hasLocalAgy: local.hasLocalAgy,
      lsConnected: local.lsConnected,
      holoOnline: holo.holoOnline,
      holoState: holo.holoState,
      desktopAudio: holo.desktopAudio || null,
      planName: quota.planName || null,
      planTier: quota.planTier || classifyPlanTier(quota.planName) || null,
      quotaGroups: quota.quotaGroups || [],
      nodes: [localNode],
      sessions: local.sessions,
      timestamp: new Date().toISOString(),
    });
  }

  if (pathname === '/api/sessions/manage' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const result = await executeLocalManageSession(body);
    return sendJson(res, result.statusCode || (result.ok ? 200 : 502), result);
  }

  const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (sessionMatch && req.method === 'GET') {
    let sessionId;
    try {
      sessionId = decodeURIComponent(sessionMatch[1]);
    } catch {
      return sendJson(res, 400, { ok: false, error: '无效会话 ID' });
    }
    const detail = await getLocalSessionDetail(sessionId);
    if (!detail) return sendJson(res, 404, { ok: false, error: '未找到该会话' });
    return sendJson(res, 200, { ok: true, session: detail });
  }

  if (pathname === '/api/nodes' && req.method === 'GET') {
    const [ls, holo] = await Promise.all([discoverLocalLsConfig(false), probeHoloStatus()]);
    return sendJson(res, 200, {
      ok: true,
      role: ROLE,
      hubName: DEVICE_NAME,
      nodes: [
        {
          id: 'local',
          nodeUid: NODE_UID,
          name: DEVICE_NAME,
          url: `http://127.0.0.1:${PORT}`,
          isLocal: true,
          online: true,
          hasLocalAgy: true,
          agyRunning: Boolean(ls.available),
          lsConnected: Boolean(ls.available),
          holoOnline: holo.holoOnline,
          holoState: holo.holoState,
          lanAddresses: getLanAddresses(),
        },
      ],
    });
  }

  if (pathname === '/api/inbox' && req.method === 'GET') {
    let items = [];
    try {
      const parsed = JSON.parse(await fsp.readFile(INBOX_FILE, 'utf8'));
      if (Array.isArray(parsed)) items = parsed;
    } catch {}
    return sendJson(res, 200, { ok: true, items: items.slice(0, 20) });
  }

  if (pathname === '/api/send' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const result = await executeLocalSendPrompt(body);
    return sendJson(res, result.statusCode || 200, result);
  }

  if (pathname === '/api/holo-action' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const result = await executeLocalHoloAction(body);
    return sendJson(res, 200, result);
  }

  return sendJson(res, 404, { ok: false, error: 'Not Found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
      return;
    }
    if (urlObj.pathname === '/') {
      syncDynamicHubUrls();
      const hub = Array.from(dynamicHubUrls)[0] || '';
      if (hub) {
        res.writeHead(302, { Location: hub });
        res.end();
        return;
      }
      return sendJson(res, 200, { ok: true, service: 'kemi-holo-bridge-agent', hubConfigured: false });
    }
    sendJson(res, 404, { ok: false, error: 'Node Agent API Only' });
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : 'Internal error' });
    }
  }
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    process.exit(0);
  }
});

server.listen(PORT, HOST, () => {
  startBackgroundSync();
});

function shutdown() {
  if (udpSocket) {
    try {
      udpSocket.close();
    } catch {}
  }
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
