#!/usr/bin/env node
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import readline from 'node:readline';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const GO_ONLINE_SCRIPT = path.join(
  PLUGIN_ROOT,
  'skills',
  '上线',
  'scripts',
  'go-online.mjs'
);
const BUNDLED_CLUSTER_CFG_PATH = path.join(
  PLUGIN_ROOT,
  'skills',
  '上线',
  'scripts',
  'cluster-config.json'
);

function readJsonFileSafe(fp) {
  try {
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

function getEffectiveClusterConfig() {
  const shared = readJsonFileSafe(path.join(os.homedir(), '.gemini', 'kemi-cluster.json'));
  const bundled = readJsonFileSafe(BUNDLED_CLUSTER_CFG_PATH);
  const hubUrl = String(process.env.HUB_URL || shared.hubUrl || bundled.hubUrl || '')
    .trim()
    .replace(/\/+$/, '');
  const pin = String(process.env.REMOTE_PIN || shared.pin || bundled.pin || '123456').trim();
  const clusterToken = String(
    process.env.CLUSTER_TOKEN || shared.clusterToken || bundled.clusterToken || ''
  ).trim();
  return { hubUrl, pin, clusterToken };
}

const HOLO_EVENT_URL = process.env.KEMI_HOLO_URL || 'http://127.0.0.1:19540/event';
const HOLO_HEALTH_URL = 'http://127.0.0.1:19540/health';
const LOCAL_AGENT_URL = process.env.AGY_LOCAL_AGENT_URL || 'http://127.0.0.1:19541';

const VALID_STATES = [
  'idle',
  'thinking',
  'working',
  'subagents',
  'waiting_input',
  'error',
  'celebrate',
];

const SERVER_INFO = {
  name: 'kemi-holo-bridge',
  version: '2.3.0',
};

const TOOLS = [
  {
    name: 'set_kemi_state',
    description:
      '设置本地全息桌宠状态（若 KemiHolo.exe 正在运行），并将当前会话实时进度状态同步至手机语音多端中枢。',
    inputSchema: {
      type: 'object',
      properties: {
        state: {
          type: 'string',
          enum: VALID_STATES,
          description:
            '目标状态：idle（待机）、thinking（思考中）、working（执行中）、subagents（子智能体协同）、waiting_input（等待用户输入）、error（异常告警）或 celebrate（庆祝完成）。',
        },
        message: {
          type: 'string',
          description: '可选的简短中文状态提示语（将展示在桌宠状态气泡与手机中枢会话卡片上）。',
        },
        subagentCount: {
          type: 'integer',
          minimum: 0,
          maximum: 12,
          description:
            '当状态为 subagents 时，环绕展示的子智能体星灵数量（0–12）。',
        },
      },
      required: ['state'],
      additionalProperties: false,
    },
  },
  {
    name: 'kemi_celebrate',
    description:
      '触发全息桌宠庆祝动作与 3D 星光彩带特效，并在手机语音多端中枢标记任务完成状态。',
    inputSchema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description: '可选的简短庆祝提示语（如“任务圆满完成！”）。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'kemi_alert',
    description:
      '在全息桌宠上触发醒目 3D 提醒标记（“?”表示等待输入确认，“!”表示错误告警），并在手机语音多端中枢高亮提醒徽标。',
    inputSchema: {
      type: 'object',
      properties: {
        icon: {
          type: 'string',
          enum: ['?', '!', 'question', 'alert', 'warning', 'star'],
          description:
            '提醒图标类型：使用 "?" 或 "question"（默认）表示等待输入确认；使用 "!"、"alert" 或 "warning" 表示异常告警；也可使用 "star"。',
        },
        message: {
          type: 'string',
          description: '可选的简短提醒说明文本。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'agy_hub_status',
    description:
      '查询本地 Antigravity 节点代理（127.0.0.1:19541）、远端手机语音多端中枢在线设备列表、远程语音收件箱与本地全息桌宠（KemiHolo.exe）的三端实时联动状态。将 goOnline 设为 true 可立即启动或热刷新本地节点代理并上线。',
    inputSchema: {
      type: 'object',
      properties: {
        goOnline: {
          type: 'boolean',
          description:
            '设为 true 时，立即将当前 Antigravity 终端上线至远端手机语音中枢（启动或热刷新本地节点代理并立即发送注册心跳）。',
        },
        includeInbox: {
          type: 'boolean',
          description: '设为 true（默认）时，附带返回最近的手机端远程语音/文字收件箱消息。',
        },
      },
      additionalProperties: false,
    },
  },
];

function sendJsonRpc(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function requestJson(targetUrl, { method = 'GET', headers = {}, body = null, timeoutMs = 1500 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    try {
      const url = new URL(targetUrl);
      const isHttps = url.protocol === 'https:';
      const transport = isHttps ? https : http;
      const bodyBuf =
        body === null || body === undefined
          ? null
          : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');

      const reqHeaders = { ...headers };
      if (bodyBuf) {
        if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
        reqHeaders['Content-Length'] = String(bodyBuf.length);
      }

      const req = transport.request(
        {
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: url.pathname + url.search,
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

      if (bodyBuf) req.write(bodyBuf);
      req.end();
    } catch (err) {
      finish({ ok: false, status: 0, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

function runGoOnlineLauncher() {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [GO_ONLINE_SCRIPT],
      { timeout: 8000, env: process.env },
      (err, stdout) => {
        if (err) {
          resolve({ ok: false, error: err.message });
          return;
        }
        try {
          resolve(JSON.parse(stdout.trim()));
        } catch {
          resolve({ ok: true, raw: stdout.trim() });
        }
      }
    );
  });
}

async function dispatchDualStateEvent(payload) {
  const { hubUrl, pin, clusterToken } = getEffectiveClusterConfig();
  const authHeaders = {};
  if (clusterToken) authHeaders['X-Cluster-Token'] = clusterToken;
  if (pin) authHeaders['X-Remote-Pin'] = pin;

  // 本地回环快速探测（<120ms），确保未启动 KemiHolo.exe 的机器绝不卡顿
  const [holoRes, agentRes] = await Promise.all([
    requestJson(HOLO_EVENT_URL, { method: 'POST', body: payload, timeoutMs: 120 }),
    requestJson(`${LOCAL_AGENT_URL}/api/hook-event`, {
      method: 'POST',
      headers: authHeaders,
      body: payload,
      timeoutMs: 250,
    }),
  ]);

  const details = [
    `状态=${payload.state}`,
    payload.icon ? `图标=${payload.icon}` : null,
    payload.subagentCount !== undefined ? `子智能体数=${payload.subagentCount}` : null,
    payload.message ? `提示="${payload.message}"` : null,
  ]
    .filter(Boolean)
    .join('，');

  const targets = [];
  if (holoRes.ok) targets.push('本地全息桌宠（127.0.0.1:19540）');
  if (agentRes.ok) targets.push('语音中枢本地代理（127.0.0.1:19541）');

  if (targets.length > 0) {
    return {
      content: [
        {
          type: 'text',
          text: `状态已同步（${details}）-> ${targets.join(' + ')}。`,
        },
      ],
    };
  }

  return {
    content: [
      {
        type: 'text',
        text: `状态已记录（${details}）。提示：本地全息桌宠（19540）与本地中枢代理（19541）当前未运行——请执行 /上线 或调用 agy_hub_status(goOnline=true)${hubUrl ? ` 连接至 ${hubUrl}` : ''}。`,
      },
    ],
  };
}

async function handleHubStatus(args = {}) {
  let goOnlineSummary = null;
  if (args.goOnline === true) {
    goOnlineSummary = await runGoOnlineLauncher();
  }

  const { hubUrl, pin, clusterToken } = getEffectiveClusterConfig();
  const authHeaders = {};
  if (clusterToken) authHeaders['X-Cluster-Token'] = clusterToken;
  if (pin) authHeaders['X-Remote-Pin'] = pin;

  const includeInbox = args.includeInbox !== false;
  const [localHealth, holoHealth, hubNodes, hubInbox] = await Promise.all([
    requestJson(`${LOCAL_AGENT_URL}/api/health`, { timeoutMs: 800 }),
    requestJson(HOLO_HEALTH_URL, { timeoutMs: 80 }),
    hubUrl
      ? requestJson(`${hubUrl}/api/nodes`, { headers: authHeaders, timeoutMs: 2500 })
      : Promise.resolve({ ok: false, data: {} }),
    includeInbox
      ? requestJson(`${LOCAL_AGENT_URL}/api/inbox`, { headers: authHeaders, timeoutMs: 800 })
      : Promise.resolve({ ok: false, data: {} }),
  ]);

  const nodes = Array.isArray(hubNodes.data?.nodes)
    ? hubNodes.data.nodes.map((n) => ({
        name: n.name,
        online: Boolean(n.online),
        lsConnected: Boolean(n.lsConnected),
        holoOnline: Boolean(n.holoOnline),
      }))
    : [];

  const modeLabel = holoHealth.ok
    ? '三端全联动（Antigravity + 远端语音中枢 + 全息桌宠）'
    : '纯语音中枢模式（Antigravity + 远端语音中枢）';

  const report = {
    statusSummary: localHealth.ok
      ? `本地代理在线（设备：${localHealth.data?.deviceName || '本机'}），远端语音中枢${
          !hubUrl
            ? '未配置地址'
            : hubNodes.ok
              ? `可达（当前在线设备 ${nodes.filter((n) => n.online).length} 台）`
              : '暂不可达'
        }，本地全息桌宠${holoHealth.ok ? '在线' : '未启动（纯中枢模式）'}。`
      : '本地节点代理尚未启动，可执行 /上线 或传入 goOnline=true 一键上线。',
    hubUrl: hubUrl || null,
    pinConfigured: Boolean(pin),
    mode: modeLabel,
    localAgent: localHealth.ok
      ? {
          online: true,
          deviceName: localHealth.data?.deviceName,
          lsConnected: Boolean(localHealth.data?.lsConnected),
        }
      : { online: false },
    kemiHolo3D: { online: Boolean(holoHealth.ok) },
    remoteHub: {
      configured: Boolean(hubUrl),
      reachable: Boolean(hubNodes.ok),
      onlineDevices: nodes,
    },
    ...(includeInbox
      ? { localVoiceInbox: Array.isArray(hubInbox.data?.items) ? hubInbox.data.items.slice(0, 5) : [] }
      : {}),
    ...(goOnlineSummary ? { goOnlineResult: goOnlineSummary } : {}),
  };

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(report, null, 2),
      },
    ],
  };
}

async function handleToolCall(name, args = {}) {
  if (name === 'agy_hub_status') {
    return handleHubStatus(args);
  }

  if (name === 'set_kemi_state') {
    const state = String(args.state || '');
    if (!VALID_STATES.includes(state)) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `无效的全息桌宠状态 "${state}"，合法取值为：${VALID_STATES.join('、')}。`,
          },
        ],
      };
    }
    return dispatchDualStateEvent({
      state,
      message: typeof args.message === 'string' ? args.message : undefined,
      subagentCount:
        typeof args.subagentCount === 'number' && Number.isFinite(args.subagentCount)
          ? Math.max(0, Math.min(12, Math.round(args.subagentCount)))
          : undefined,
      source: 'agy-mcp',
      timestamp: Date.now(),
    });
  }

  if (name === 'kemi_celebrate') {
    return dispatchDualStateEvent({
      state: 'celebrate',
      icon: 'confetti',
      message: typeof args.message === 'string' ? args.message : '任务完成！',
      source: 'agy-mcp',
      timestamp: Date.now(),
    });
  }

  if (name === 'kemi_alert') {
    const rawIcon = typeof args.icon === 'string' ? args.icon : '?';
    const isErrorIcon = rawIcon === '!' || rawIcon === 'alert' || rawIcon === 'warning';
    const normalizedIcon = isErrorIcon
      ? 'alert'
      : rawIcon === '?' || rawIcon === 'question'
        ? 'question'
        : rawIcon;
    return dispatchDualStateEvent({
      state: isErrorIcon ? 'error' : 'waiting_input',
      icon: normalizedIcon,
      message:
        typeof args.message === 'string'
          ? args.message
          : isErrorIcon
            ? '需要关注处理！'
            : '等待你的确认与输入',
      source: 'agy-mcp',
      timestamp: Date.now(),
    });
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `未知工具：${name}` }],
  };
}

async function handleRequest(req) {
  if (!req || typeof req !== 'object') return;
  const { id, method, params } = req;
  const isNotification = id === undefined || id === null;

  if (method === 'initialize') {
    if (isNotification) return;
    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion:
          typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    });
    return;
  }

  if (method === 'notifications/initialized' || method === 'initialized') {
    return;
  }

  if (method === 'ping') {
    if (isNotification) return;
    sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    if (isNotification) return;
    sendJsonRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name || '');
    const toolArgs =
      params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const result = await handleToolCall(toolName, toolArgs);
    if (!isNotification) {
      sendJsonRpc({ jsonrpc: '2.0', id, result });
    }
    return;
  }

  if (!isNotification) {
    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `未找到方法：${method}` },
    });
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    sendJsonRpc({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: '解析错误：无效的 JSON' },
    });
    return;
  }

  try {
    await handleRequest(parsed);
  } catch (err) {
    if (parsed && parsed.id !== undefined && parsed.id !== null) {
      sendJsonRpc({
        jsonrpc: '2.0',
        id: parsed.id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : '内部执行错误',
        },
      });
    }
  }
});
