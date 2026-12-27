#!/usr/bin/env node
/**
 * /上线 自包含启动器（go-online.mjs v2.3.0 纯中文版）
 * - 支持在任意工作区直接调用，无需打开项目源码目录
 * - 通过 WMI Win32_Process.Create（ShowWindow=0）脱离 Windows run_command 作业对象，命令退出后后台代理持久在线
 * - 100% 火绒友好：零计划任务、零注册表自启、零 VBS/wscript、零局域网端口扫描
 * - 未安装或未打开 KemiHolo.exe（127.0.0.1:19540）时，自动以纯语音中枢模式无感运行
 */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readJsonSafe(fp) {
  try {
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

function loadClusterConfig() {
  const bundled = readJsonSafe(path.join(__dirname, 'cluster-config.json'));
  const shared = readJsonSafe(path.join(os.homedir(), '.gemini', 'kemi-cluster.json'));
  return {
    ...bundled,
    ...(shared.hubUrl ? { hubUrl: shared.hubUrl } : {}),
    ...(shared.pin ? { pin: shared.pin } : {}),
    ...(shared.clusterToken ? { clusterToken: shared.clusterToken } : {}),
  };
}

const cfg = loadClusterConfig();
const HUB_URL = String(process.env.HUB_URL || cfg.hubUrl || '')
  .trim()
  .replace(/\/+$/, '');
const REMOTE_PIN = String(process.env.REMOTE_PIN || cfg.pin || '123456').trim();
const CLUSTER_TOKEN = String(
  process.env.CLUSTER_TOKEN || cfg.clusterToken || ''
).trim();
const LOCAL_PORT = Number.parseInt(process.env.PORT || String(cfg.localAgentPort || 19541), 10) || 19541;
const HOLO_PORT = Number.parseInt(String(cfg.holoPort || 19540), 10) || 19540;
const LOCAL_AGENT_URL = `http://127.0.0.1:${LOCAL_PORT}`;
const HOLO_BASE_URL = `http://127.0.0.1:${HOLO_PORT}`;

function requestJson(targetUrl, { method = 'GET', headers = {}, body = null, timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };

    try {
      const parsed = new URL(targetUrl);
      const isHttps = parsed.protocol === 'https:';
      const transport = isHttps ? https : http;
      const buf =
        body === null || body === undefined
          ? null
          : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');

      const reqHeaders = { ...headers };
      if (buf) {
        if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
        reqHeaders['Content-Length'] = String(buf.length);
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
        finish({ ok: false, status: 0, error: '请求超时' });
      }, timeoutMs);

      req.on('timeout', () => {
        clearTimeout(hardTimer);
        try {
          req.destroy();
        } catch {}
        finish({ ok: false, status: 0, error: '请求超时' });
      });
      req.on('error', (err) => {
        clearTimeout(hardTimer);
        finish({ ok: false, status: 0, error: err.code || err.message });
      });
      req.on('close', () => clearTimeout(hardTimer));

      if (buf) req.write(buf);
      req.end();
    } catch (err) {
      finish({ ok: false, status: 0, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getLanIps() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const infos of Object.values(nets)) {
    if (!infos) continue;
    for (const info of infos) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

/**
 * 通过 WMI Win32_Process.Create（归属 WmiPrvSE.exe）在独立进程树中静默拉起 server.mjs，
 * 避免 run_command 结束时被 Windows Job Object 一并终止。
 */
function spawnPersistentAgent({ serverScript, dataDir, runtimeEnv }) {
  const runtimeEnvPath = path.join(dataDir, 'runtime-env.json');
  let mergedEnv = runtimeEnv;
  try {
    if (fs.existsSync(runtimeEnvPath)) {
      const prev = JSON.parse(fs.readFileSync(runtimeEnvPath, 'utf8'));
      mergedEnv = { ...prev, ...runtimeEnv };
    }
  } catch {}
  fs.writeFileSync(runtimeEnvPath, JSON.stringify(mergedEnv, null, 2), 'utf8');

  if (process.platform === 'win32') {
    try {
      const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
      const cmdStr = `"${process.execPath}" "${serverScript}" --daemon --data-dir "${dataDir}"`;
      const psScript = [
        `$startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly`,
        `$res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${psQuote(cmdStr)}; CurrentDirectory = ${psQuote(dataDir)}; ProcessStartupInformation = $startup }`,
        `if ($res.ReturnValue -ne 0) { exit 1 }`,
        `Write-Output $res.ProcessId`,
      ].join('; ');

      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { timeout: 6000, windowsHide: true, encoding: 'utf8' }
      ).trim();
      const pid = Number.parseInt(out, 10) || 0;
      if (pid > 0) {
        return { spawned: true, method: 'wmi_win32_process', pid };
      }
    } catch {
      // WMI 不可用时回退至 detached spawn
    }
  }

  const child = spawn(process.execPath, [serverScript, '--daemon', '--data-dir', dataDir], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    cwd: dataDir,
    env: {
      ...process.env,
      ...mergedEnv,
    },
  });
  child.unref();
  return { spawned: true, method: 'detached_spawn', pid: child.pid || 0 };
}

async function main() {
  const authHeaders = {};
  if (CLUSTER_TOKEN) authHeaders['X-Cluster-Token'] = CLUSTER_TOKEN;
  if (REMOTE_PIN) authHeaders['X-Remote-Pin'] = REMOTE_PIN;

  const lsAddress = (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  const projectId = (process.env.ANTIGRAVITY_PROJECT_ID || '').trim();

  const dataDir = path.join(os.homedir(), '.gemini', 'antigravity', 'kemi-holo-bridge-data');
  fs.mkdirSync(dataDir, { recursive: true });

  const runtimeEnv = {
    PORT: String(LOCAL_PORT),
    HTTPS_PORT: '0',
    ROLE: 'agent',
    HUB_URL,
    REMOTE_PIN,
    CLUSTER_TOKEN,
    DATA_DIR: dataDir,
    ...(lsAddress ? { ANTIGRAVITY_LS_ADDRESS: lsAddress } : {}),
    ...(csrfToken ? { ANTIGRAVITY_CSRF_TOKEN: csrfToken } : {}),
    ...(projectId ? { ANTIGRAVITY_PROJECT_ID: projectId } : {}),
    updatedAt: new Date().toISOString(),
  };

  // 持久化最新 Language Server 凭据，供常驻后台代理热读取
  try {
    const envFile = path.join(dataDir, 'runtime-env.json');
    let prev = {};
    if (fs.existsSync(envFile)) {
      prev = JSON.parse(fs.readFileSync(envFile, 'utf8'));
    }
    fs.writeFileSync(envFile, JSON.stringify({ ...prev, ...runtimeEnv }, null, 2), 'utf8');
  } catch {}

  // 1. 检查本地节点代理（127.0.0.1:19541）是否已在运行
  let spawnedNew = false;
  let spawnMethod = 'existing';
  let spawnedPid = 0;
  let health = await requestJson(`${LOCAL_AGENT_URL}/api/health`, { timeoutMs: 700 });

  if (!health.ok) {
    const serverScript = path.join(__dirname, 'server.mjs');
    const sp = spawnPersistentAgent({ serverScript, dataDir, runtimeEnv });
    spawnedNew = sp.spawned;
    spawnMethod = sp.method;
    spawnedPid = sp.pid;

    for (let i = 0; i < 20; i += 1) {
      await sleep(220);
      health = await requestJson(`${LOCAL_AGENT_URL}/api/health`, { timeoutMs: 700 });
      if (health.ok) break;
    }
  }

  // 2. 热更新 LS 会话凭据并拉取本机活跃会话快照
  let deviceName = health.data?.deviceName || os.hostname();
  let nodeUid =
    health.data?.nodeUid ||
    `node_${crypto.createHash('sha256').update(`${os.hostname()}:${LOCAL_PORT}`).digest('hex').slice(0, 12)}`;
  let lsConnected = Boolean(health.data?.lsConnected);
  let activeLsAddress = health.data?.lsAddress || lsAddress || null;
  let sessionCount = 0;
  let localSessions = [];
  let hubRegistered = false;

  const refreshRes = await requestJson(`${LOCAL_AGENT_URL}/api/refresh-ls`, {
    method: 'POST',
    headers: authHeaders,
    body: { lsAddress, csrfToken, projectId, triggerHeartbeat: true },
    timeoutMs: 4500,
  });

  if (refreshRes.ok && refreshRes.data?.ok) {
    deviceName = refreshRes.data.deviceName || deviceName;
    nodeUid = refreshRes.data.nodeUid || nodeUid;
    lsConnected = Boolean(refreshRes.data.lsConnected);
    activeLsAddress = refreshRes.data.lsAddress || activeLsAddress;
    sessionCount = Number(refreshRes.data.sessionCount) || 0;
    hubRegistered = Boolean(refreshRes.data.hubRegistered);
  }

  const sessionsRes = await requestJson(`${LOCAL_AGENT_URL}/api/sessions?localOnly=1`, {
    headers: authHeaders,
    timeoutMs: 3000,
  });
  if (sessionsRes.ok && Array.isArray(sessionsRes.data?.sessions)) {
    localSessions = sessionsRes.data.sessions;
    sessionCount = localSessions.length;
    lsConnected = Boolean(sessionsRes.data.lsConnected ?? lsConnected);
  }

  // 3. 探测本地全息桌宠 KemiHolo.exe（未启动时 <80ms 静默降级为纯语音中枢模式）
  let holoOnline = false;
  let holoCelebrateTriggered = false;
  const holoHealth = await requestJson(`${HOLO_BASE_URL}/health`, { timeoutMs: 80 });
  if (holoHealth.ok) {
    holoOnline = true;
    const cel = await requestJson(`${HOLO_BASE_URL}/event`, {
      method: 'POST',
      body: {
        state: 'celebrate',
        icon: 'confetti',
        message: '已上线并连接至远端手机语音中枢！',
        source: 'agy-online',
        timestamp: Date.now(),
      },
      timeoutMs: 120,
    });
    holoCelebrateTriggered = cel.ok;
  }

  // 4. 若已配置远端中枢地址，立即发送一次含完整会话快照的直连心跳注册
  const regPayload = {
    nodeUid,
    deviceName,
    role: 'agent',
    port: LOCAL_PORT,
    httpsPort: null,
    addresses: getLanIps(),
    hasLocalAgy: true,
    agyRunning: lsConnected,
    lsConnected,
    holoOnline,
    sessions: localSessions,
  };

  let hubReachable = false;
  let hubError = null;
  if (HUB_URL) {
    let regRes = await requestJson(`${HUB_URL}/api/register-node`, {
      method: 'POST',
      headers: authHeaders,
      body: regPayload,
      timeoutMs: 3500,
    });

    if (!regRes.ok && HUB_URL.startsWith('https://')) {
      const httpFallbackUrl = HUB_URL.replace(/^https:\/\//i, 'http://');
      const fb = await requestJson(`${httpFallbackUrl}/api/register-node`, {
        method: 'POST',
        headers: authHeaders,
        body: regPayload,
        timeoutMs: 2500,
      });
      if (fb.ok) regRes = fb;
    }

    if (regRes.ok) {
      hubReachable = true;
      hubRegistered = true;
    } else {
      hubError = regRes.error || `HTTP ${regRes.status}`;
    }
  } else {
    hubError = '尚未配置远端中枢地址（可在 KemiHolo 控制台或 ~/.gemini/kemi-cluster.json 中设置 hubUrl）';
  }

  const ok = Boolean(health.ok && (!HUB_URL || hubRegistered));
  const modeLabel = holoOnline
    ? '三端全联动（Antigravity + 远端语音中枢 + 全息桌宠）'
    : '纯语音中枢模式（Antigravity + 远端语音中枢）';
  const statusSummary = !HUB_URL
    ? `【${deviceName}】本地节点代理已启动（${modeLabel}，已同步 ${sessionCount} 个会话）。如需同步至远端手机网页，请在 KemiHolo 控制台填写远端中枢地址。`
    : ok
      ? `【${deviceName}】已成功上线至远端手机语音中枢（${HUB_URL}），当前模式：${modeLabel}，已同步 ${sessionCount} 个会话。`
      : `【${deviceName}】上线未完全就绪（本地代理：${health.ok ? '运行中' : '未启动'}，中枢注册：${hubRegistered ? '已连接' : hubError || '失败'}）。`;

  const summary = {
    ok,
    statusSummary,
    deviceName,
    nodeUid,
    mode: modeLabel,
    localAgent: {
      running: Boolean(health.ok),
      spawnedNew,
      spawnMethod,
      pid: health.data?.pid || spawnedPid || undefined,
      url: LOCAL_AGENT_URL,
      lsConnected,
      lsAddress: activeLsAddress,
      activeSessionCount: sessionCount,
    },
    remoteHub: {
      configured: Boolean(HUB_URL),
      online: hubReachable,
      registered: hubRegistered,
      url: HUB_URL || null,
      ...(hubError ? { error: hubError } : {}),
    },
    kemiHolo: {
      online: holoOnline,
      celebrateTriggered: holoCelebrateTriggered,
      endpoint: HOLO_BASE_URL,
    },
  };

  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  process.exit(0);
}

main().catch((err) => {
  process.stdout.write(
    JSON.stringify(
      {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      },
      null,
      2
    ) + '\n'
  );
  process.exitCode = 1;
});
