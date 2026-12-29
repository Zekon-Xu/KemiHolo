#!/usr/bin/env node
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const KEMI_HOLO_URL = process.env.KEMI_HOLO_URL || 'http://127.0.0.1:19540/event';
const NODE_AGENT_HOOK_URL =
  process.env.AGY_AGENT_HOOK_URL || 'http://127.0.0.1:19541/api/hook-event';

function loadSharedClusterConfig() {
  try {
    const sharedFile = path.join(os.homedir(), '.gemini', 'kemi-cluster.json');
    if (fs.existsSync(sharedFile)) {
      const parsed = JSON.parse(fs.readFileSync(sharedFile, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

const SHARED_CLUSTER = loadSharedClusterConfig();
const CLUSTER_TOKEN = String(
  process.env.CLUSTER_TOKEN || SHARED_CLUSTER.clusterToken || ''
).trim();
const REMOTE_PIN = String(
  process.env.REMOTE_PIN || SHARED_CLUSTER.pin || '123456'
).trim();
const REQUEST_TIMEOUT_MS = 350;
const LS_QUERY_TIMEOUT_MS = 260;
const ROLE_CACHE_PATH = path.join(os.tmpdir(), 'kemi-conv-roles-v2.json');
const MAX_CACHE_ENTRIES = 300;
const SWARM_DAEMON_RE =
  /swarm_monitor|swarm_narrator|You are this swarm's stall monitor|You are this swarm's narrator/;
const swarmDaemonCache = new Map();

function isSystemSwarmDaemonConversation(conversationId, transcriptPathHint) {
  if (!conversationId || !/^[0-9a-f-]{36}$/i.test(conversationId)) return false;
  if (swarmDaemonCache.has(conversationId)) return swarmDaemonCache.get(conversationId);
  const candidates = [];
  if (typeof transcriptPathHint === 'string' && transcriptPathHint.trim()) {
    candidates.push(transcriptPathHint.trim());
  }
  const appDataDir =
    process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
  candidates.push(
    path.join(appDataDir, 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl'),
    path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl')
  );
  for (const fp of candidates) {
    try {
      if (!fs.existsSync(fp)) continue;
      const fd = fs.openSync(fp, 'r');
      const buf = Buffer.alloc(4096);
      const bytesRead = fs.readSync(fd, buf, 0, 4096, 0);
      fs.closeSync(fd);
      if (bytesRead <= 0) continue;
      const head = buf.subarray(0, bytesRead).toString('utf8');
      const isDaemon = SWARM_DAEMON_RE.test(head);
      if (isDaemon || bytesRead >= 200) {
        swarmDaemonCache.set(conversationId, isDaemon);
      }
      return isDaemon;
    } catch {}
  }
  return false;
}

/**
 * 安全读取 stdin，设置 250ms 超时保护，绝不阻塞 Antigravity 主流程。
 * @returns {Promise<string>}
 */
function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    const timer = setTimeout(() => {
      resolve(data);
    }, 250);

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      clearTimeout(timer);
      resolve(data);
    });
    process.stdin.on('error', () => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function readRoleCache() {
  try {
    if (!fs.existsSync(ROLE_CACHE_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(ROLE_CACHE_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeRoleCache(convId, role, rootConversationId, extra = {}) {
  if (!convId) return;
  try {
    const cache = readRoleCache();
    const prev = cache[convId] && typeof cache[convId] === 'object' ? cache[convId] : {};
    cache[convId] = {
      ...prev,
      ...(role ? { role } : {}),
      ...(rootConversationId ? { rootConversationId } : {}),
      ...extra,
      ts: Date.now(),
    };
    const keys = Object.keys(cache);
    if (keys.length > MAX_CACHE_ENTRIES) {
      keys
        .sort((a, b) => (cache[a]?.ts || 0) - (cache[b]?.ts || 0))
        .slice(0, keys.length - MAX_CACHE_ENTRIES)
        .forEach((k) => delete cache[k]);
    }
    fs.writeFileSync(ROLE_CACHE_PATH, JSON.stringify(cache), 'utf8');
  } catch {
    // ignore cache write failure
  }
}

function parseToolArguments(input) {
  const raw =
    input?.toolCall?.args ??
    input?.toolCall?.arguments ??
    input?.toolInput ??
    input?.tool_input ??
    input?.arguments ??
    {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === 'object' ? raw : {};
}

function isSubagentDelegationToolCall(toolName, argsObj) {
  if (
    toolName === 'invoke_subagent' ||
    toolName === 'send_message' ||
    toolName === 'run_workflow'
  ) {
    return true;
  }
  if (toolName === 'swarm') {
    const act = String(argsObj?.action || '').trim().toLowerCase();
    return act === 'add';
  }
  if (toolName === 'post_message') {
    const txt = String(argsObj?.text || '').trim();
    if (!txt || !txt.includes('@')) return false;
    if (/^\[done\]/i.test(txt) || /^@\S+\s+\[done\]/i.test(txt)) return false;
    return true;
  }
  return false;
}

function discoverLsCandidates() {
  const list = [];
  const seen = new Set();
  const push = (address, csrfToken) => {
    if (!address || !csrfToken) return;
    const clean = String(address).trim().replace(/^https?:\/\//i, '');
    const key = `${clean}|${csrfToken}`;
    if (!clean || seen.has(key)) return;
    seen.add(key);
    list.push({ address: clean, csrfToken: String(csrfToken).trim() });
  };

  if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
    push(process.env.ANTIGRAVITY_LS_ADDRESS, process.env.ANTIGRAVITY_CSRF_TOKEN);
  }

  const appDataDir =
    process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');

  const runtimeEnvFile = path.join(appDataDir, 'kemi-holo-bridge-data', 'runtime-env.json');
  if (fs.existsSync(runtimeEnvFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(runtimeEnvFile, 'utf8'));
      push(saved.ANTIGRAVITY_LS_ADDRESS, saved.ANTIGRAVITY_CSRF_TOKEN);
    } catch {
      // ignore
    }
  }

  const daemonDirs = [
    path.join(appDataDir, 'daemon'),
    path.join(os.homedir(), '.gemini', 'antigravity-cli', 'daemon'),
  ];
  const hubCandidates = [];
  for (const daemonDir of daemonDirs) {
    if (!fs.existsSync(daemonDir)) continue;
    try {
      for (const f of fs.readdirSync(daemonDir)) {
        if (!f.endsWith('.json')) continue;
        if (!f.startsWith('hub_') && f !== 'cli-server.json') continue;
        const fp = path.join(daemonDir, f);
        try {
          hubCandidates.push({ fp, mtimeMs: fs.statSync(fp).mtimeMs });
        } catch {}
      }
    } catch {}
  }
  hubCandidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const h of hubCandidates.slice(0, 6)) {
    try {
      const info = JSON.parse(fs.readFileSync(h.fp, 'utf8'));
      const lsPort = Number(info.httpPort || info.port) || 0;
      if (!lsPort || !info.csrfToken) continue;
      if (info.pid && !isPidAlive(info.pid)) continue;
      push(`127.0.0.1:${lsPort}`, info.csrfToken);
    } catch {
      // ignore
    }
  }

  return list.slice(0, 3);
}

function queryGetConversationOnEndpoint(endpoint, conversationId) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };

    try {
      const [host, portStr] = endpoint.address.split(':');
      const body = Buffer.from(JSON.stringify({ conversationId }), 'utf8');
      const req = http.request(
        {
          hostname: host || '127.0.0.1',
          port: Number(portStr) || 80,
          path: '/product.v1.ConversationService/GetConversation',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(body.length),
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': endpoint.csrfToken,
            'x-codeium-csrf-token': endpoint.csrfToken,
          },
          timeout: LS_QUERY_TIMEOUT_MS,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            if (res.statusCode !== 200) {
              finish(null);
              return;
            }
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              const conv = data?.conversation || data;
              if (conv && (conv.id || conv.metadata)) {
                finish(conv);
                return;
              }
            } catch {
              // ignore
            }
            finish(null);
          });
          res.on('error', () => finish(null));
        }
      );

      const hardTimer = setTimeout(() => {
        try {
          req.destroy();
        } catch {
          // ignore
        }
        finish(null);
      }, LS_QUERY_TIMEOUT_MS);

      req.on('timeout', () => {
        clearTimeout(hardTimer);
        try {
          req.destroy();
        } catch {
          // ignore
        }
        finish(null);
      });
      req.on('error', () => {
        clearTimeout(hardTimer);
        finish(null);
      });
      req.on('close', () => clearTimeout(hardTimer));

      req.write(body);
      req.end();
    } catch {
      finish(null);
    }
  });
}

function detectRoleFromTranscript(conversationId, transcriptPathHint) {
  const candidates = [];
  if (typeof transcriptPathHint === 'string' && transcriptPathHint.trim()) {
    candidates.push(transcriptPathHint.trim());
  }
  if (conversationId && /^[0-9a-f-]{36}$/i.test(conversationId)) {
    const appDataDir =
      process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
    candidates.push(
      path.join(appDataDir, 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl'),
      path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl')
    );
  }

  for (const fp of candidates) {
    try {
      if (!fs.existsSync(fp)) continue;
      const fd = fs.openSync(fp, 'r');
      const buf = Buffer.alloc(6144);
      const bytesRead = fs.readSync(fd, buf, 0, 6144, 0);
      fs.closeSync(fd);
      if (bytesRead <= 0) continue;

      const headStr = buf.subarray(0, bytesRead).toString('utf8');
      const firstLine = headStr.split(/\r?\n/)[0] || '';
      if (firstLine.startsWith('{')) {
        try {
          const step0 = JSON.parse(firstLine);
          if (
            step0.source === 'USER_EXPLICIT' ||
            (typeof step0.content === 'string' && step0.content.includes('<USER_REQUEST>'))
          ) {
            return 'main';
          }
          if (step0.source === 'SYSTEM' && step0.type === 'SYSTEM_MESSAGE') {
            return 'subagent';
          }
        } catch {
          // firstLine exceeded 6KB before newline; inspect step-0 prefix only (never later lines where SKILL.md tool outputs appear)
          if (
            firstLine.includes('"source":"USER_EXPLICIT"') ||
            firstLine.includes('<USER_REQUEST>')
          ) {
            return 'main';
          }
          if (
            firstLine.includes('"source":"SYSTEM"') &&
            (firstLine.includes('"type":"SYSTEM_MESSAGE"') || firstLine.includes('<swarm_worker>'))
          ) {
            return 'subagent';
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * 精准识别当前钩子所属会话角色：'main'（主会话） vs 'subagent'（子代理 / swarm worker）。
 * 结果按 conversationId 持久化缓存于 os.tmpdir()/kemi-conv-roles.json，后续调用 <1ms。
 * @param {Record<string, any>} input
 * @returns {Promise<{ actorRole: 'main' | 'subagent', rootConversationId?: string }>}
 */
async function resolveConversationActorRole(input) {
  const rawRootIn = input?.rootConversationId || input?.root_conversation_id;
  if (input?.actorRole === 'subagent' || input?.actorRole === 'main') {
    return {
      actorRole: input.actorRole,
      rootConversationId:
        typeof rawRootIn === 'string' && rawRootIn.trim() ? rawRootIn.trim() : undefined,
    };
  }

  const rawConvIn = input?.conversationId || input?.conversation_id;
  const rawParentIn = input?.parentConversationId || input?.parent_conversation_id;
  const convId =
    typeof rawConvIn === 'string' && rawConvIn.trim() ? rawConvIn.trim() : '';
  const parentFromInput =
    typeof rawParentIn === 'string' && rawParentIn.trim() ? rawParentIn.trim() : '';
  const rootFromInput =
    typeof rawRootIn === 'string' && rawRootIn.trim() ? rawRootIn.trim() : '';

  if (parentFromInput || (rootFromInput && convId && rootFromInput !== convId)) {
    writeRoleCache(convId, 'subagent', rootFromInput || parentFromInput);
    return { actorRole: 'subagent', rootConversationId: rootFromInput || parentFromInput };
  }

  if (!convId) {
    return { actorRole: 'main' };
  }

  const transcriptHint = input?.transcriptPath || input?.transcript_path;
  if (isSystemSwarmDaemonConversation(convId, transcriptHint)) {
    return { actorRole: 'system_daemon', rootConversationId: rootFromInput || undefined };
  }

  // 1. Fast step-0 transcript verification + disk cache lookup (<1ms)
  const step0Role = detectRoleFromTranscript(convId, transcriptHint);
  if (step0Role === 'main') {
    writeRoleCache(convId, 'main', convId);
    return { actorRole: 'main', rootConversationId: convId };
  }

  const cache = readRoleCache();
  const cached = cache[convId];
  if (cached && (cached.role === 'main' || cached.role === 'subagent')) {
    return {
      actorRole: cached.role,
      rootConversationId: cached.rootConversationId || rootFromInput || undefined,
    };
  }

  // 2. Query active local Antigravity Language Server `GetConversation` (<=180ms)
  const endpoints = discoverLsCandidates();
  if (endpoints.length > 0) {
    const results = await Promise.all(
      endpoints.map((ep) => queryGetConversationOnEndpoint(ep, convId))
    );
    const conv = results.find(Boolean);
    if (conv && conv.metadata) {
      const meta = conv.metadata;
      const pId = typeof meta.parentConversationId === 'string' ? meta.parentConversationId.trim() : '';
      const rId = typeof meta.rootConversationId === 'string' ? meta.rootConversationId.trim() : '';
      const tags = Array.isArray(meta.tags) ? meta.tags : [];
      const isQuickAsk = tags.includes('kemi-quick-ask');
      const isSub = Boolean(pId) || Boolean(rId && rId !== convId) || isQuickAsk;
      const role = isSub ? 'subagent' : 'main';
      writeRoleCache(convId, role, rId || pId || undefined);
      return {
        actorRole: role,
        rootConversationId: rId || pId || rootFromInput || undefined,
      };
    }
  }

  // 3. Offline transcript step-0 fallback
  const transcriptRole = detectRoleFromTranscript(convId, input?.transcriptPath);
  if (transcriptRole) {
    writeRoleCache(convId, transcriptRole, rootFromInput || undefined);
    return {
      actorRole: transcriptRole,
      rootConversationId: rootFromInput || undefined,
    };
  }

  return { actorRole: 'main', rootConversationId: rootFromInput || undefined };
}

/**
 * 将 Antigravity 生命周期钩子事件映射为全息桌宠与手机语音多端中枢统一状态载荷。
 * @param {Record<string, any>} input
 * @param {{ actorRole: 'main' | 'subagent', rootConversationId?: string }} roleInfo
 * @returns {Record<string, any> | null}
 */
function mapHookToUnifiedEvent(input, roleInfo) {
  if (!input || typeof input !== 'object') {
    return null;
  }
  if (roleInfo?.actorRole === 'system_daemon') {
    return null;
  }

  const hookEventName = String(input.hookEventName || input.hook_event_name || '');
  const toolName = String(input.toolCall?.name || input.toolName || input.tool_name || '');
  const rawConv = input.conversationId || input.conversation_id;
  const rawRoot = input.rootConversationId || input.root_conversation_id;
  const conversationId =
    typeof rawConv === 'string' && rawConv.trim()
      ? rawConv.trim()
      : undefined;
  if (conversationId && isSystemSwarmDaemonConversation(conversationId, input.transcriptPath || input.transcript_path)) {
    return null;
  }
  const actorRole = roleInfo.actorRole || 'main';
  const isSub = actorRole === 'subagent';
  const rootConversationId =
    roleInfo.rootConversationId ||
    (typeof rawRoot === 'string' && rawRoot.trim()
      ? rawRoot.trim()
      : !isSub && conversationId
        ? conversationId
        : undefined);
  const now = Date.now();

  const base = {
    conversationId,
    rootConversationId,
    actorRole,
    event: hookEventName,
    hookEventName,
    source: 'agy-hook',
    timestamp: now,
  };

  switch (hookEventName) {
    case 'SessionStart':
      return {
        ...base,
        state: 'idle',
        message: isSub ? '子智能体已就绪' : '全息桌宠已就绪',
        icon: 'star',
      };

    case 'PreInvocation':
      if (!isSub && conversationId) {
        writeRoleCache(conversationId, 'main', rootConversationId, {
          lastPreInvocationTs: now,
          lastDelegatedTs: 0,
        });
      }
      return {
        ...base,
        state: isSub ? 'subagents' : 'thinking',
        message: isSub ? '子智能体协同思考中…' : '正在思考…',
        icon: 'star',
      };

    case 'PreToolUse': {
      if (toolName === 'update_focus' || toolName === 'update_steps') {
        return null;
      }
      if (toolName === 'ask_question') {
        return {
          ...base,
          state: 'waiting_input',
          toolName,
          icon: 'question',
          message: '等待你的确认与输入',
        };
      }
      const argsObj = parseToolArguments(input);
      const delegated = !isSub && isSubagentDelegationToolCall(toolName, argsObj);
      if (delegated && conversationId) {
        writeRoleCache(conversationId, 'main', rootConversationId, {
          lastDelegatedTs: now,
        });
      }
      return {
        ...base,
        state: isSub ? 'subagents' : 'working',
        toolName: toolName || undefined,
        ...(delegated ? { delegatedToSubagent: true } : {}),
        message: isSub
          ? toolName
            ? `子代理正在执行 ${toolName}`
            : '子代理协同执行中…'
          : delegated
            ? `正在派发子智能体任务 (${toolName})…`
            : toolName
              ? `正在执行 ${toolName}`
              : '正在执行操作…',
        icon: isSub ? 'star' : 'keyboard',
      };
    }

    case 'PostToolUse': {
      if (toolName === 'update_focus' || toolName === 'update_steps') {
        return null;
      }
      const rawErr =
        typeof input.error === 'string' && input.error.trim().length > 0
          ? input.error.trim()
          : typeof input.toolResult?.error === 'string'
            ? input.toolResult.error.trim()
            : '';
      // Only trigger `报错自闭 (error)` on genuine upstream API / quota / disconnect failures, NOT minor self-healed tool exit codes
      const isUpstreamOrFatalDisconnect =
        rawErr.length > 0 &&
        /(?:\b429\b|\b503\b|\b500\b|RESOURCE_EXHAUSTED|UNAVAILABLE|CORTEX_ERROR|quota exceeded|rate.?limit|overloaded|TLS handshake timeout|connection refused|network is unreachable|proxyconnect)/i.test(
          rawErr
        );
      if (isUpstreamOrFatalDisconnect && !isSub) {
        return {
          ...base,
          state: 'error',
          toolName: toolName || undefined,
          icon: 'alert',
          message: rawErr.slice(0, 120),
        };
      }
      return {
        ...base,
        state: isSub ? 'subagents' : 'thinking',
        toolName: toolName || undefined,
        message: isSub
          ? toolName
            ? `子代理已完成 ${toolName}`
            : '子代理整理结果中…'
          : toolName
            ? `已完成 ${toolName}`
            : '正在整理结果…',
        icon: 'star',
      };
    }

    case 'Stop': {
      const stoppedOnError =
        input.terminationReason === 'ERROR' ||
        (typeof input.error === 'string' && input.error.trim().length > 0);
      if (stoppedOnError) {
        return {
          ...base,
          state: 'error',
          icon: 'alert',
          message:
            typeof input.error === 'string' && input.error.trim().length > 0
              ? input.error.trim().slice(0, 120)
              : '执行异常中止',
        };
      }
      let handoffToSubagents = false;
      if (!isSub && conversationId) {
        const cache = readRoleCache();
        const entry = cache[conversationId];
        const lastDel = Number(entry?.lastDelegatedTs || 0);
        const lastPre = Number(entry?.lastPreInvocationTs || 0);
        if (
          lastDel > 0 &&
          (now - lastDel <= 25_000 || (lastPre > 0 && lastDel >= lastPre && now - lastDel <= 120_000))
        ) {
          handoffToSubagents = true;
          writeRoleCache(conversationId, 'main', rootConversationId, { lastDelegatedTs: 0 });
        }
      }
      return {
        ...base,
        state: 'celebrate',
        ...(handoffToSubagents ? { handoffToSubagents: true } : {}),
        icon: handoffToSubagents ? 'star' : 'confetti',
        message: handoffToSubagents
          ? '主会话已完成交接，子智能体继续执行中…'
          : isSub
            ? '子代理完成阶段进度'
            : '任务完成！',
      };
    }

    default:
      return null;
  }
}

/**
 * 静默发送 HTTP(S) POST（严格 350ms 超时，失败静默放行）。
 */
function postJsonSilently(targetUrl, payload, extraHeaders = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    try {
      const url = new URL(targetUrl);
      const isHttps = url.protocol === 'https:';
      const transport = isHttps ? https : http;
      const body = Buffer.from(JSON.stringify(payload), 'utf8');

      const req = transport.request(
        {
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: url.pathname + url.search,
          method: 'POST',
          rejectUnauthorized: false,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(body.length),
            ...extraHeaders,
          },
          timeout: REQUEST_TIMEOUT_MS,
        },
        (res) => {
          res.resume();
          res.on('end', finish);
          res.on('error', finish);
        }
      );

      const hardTimer = setTimeout(() => {
        try {
          req.destroy();
        } catch {
          // ignore
        }
        finish();
      }, REQUEST_TIMEOUT_MS);

      req.on('timeout', () => {
        clearTimeout(hardTimer);
        req.destroy();
        finish();
      });

      req.on('error', () => {
        clearTimeout(hardTimer);
        finish();
      });

      req.on('close', () => {
        clearTimeout(hardTimer);
        finish();
      });

      req.write(body);
      req.end();
    } catch {
      finish();
    }
  });
}

async function main() {
  try {
    const raw = await readStdin();
    if (raw && raw.trim().length > 0) {
      const parsed = JSON.parse(raw);
      const roleInfo = await resolveConversationActorRole(parsed);
      const event = mapHookToUnifiedEvent(parsed, roleInfo);
      if (event) {
        const agentHeaders = {};
        if (CLUSTER_TOKEN) agentHeaders['X-Cluster-Token'] = CLUSTER_TOKEN;
        if (REMOTE_PIN) agentHeaders['X-Remote-Pin'] = REMOTE_PIN;
        await Promise.allSettled([
          postJsonSilently(KEMI_HOLO_URL, event),
          postJsonSilently(NODE_AGENT_HOOK_URL, event, agentHeaders),
        ]);
      }
    }
  } catch {
    // 端点离线或输入异常时静默放行，绝不阻塞 Antigravity
  } finally {
    process.stdout.write('{}\n');
  }
}

main();
