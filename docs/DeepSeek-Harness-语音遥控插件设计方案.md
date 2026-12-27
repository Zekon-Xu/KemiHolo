# DeepSeek Harness 手机语音遥控与多端会话中枢插件设计方案

> **文档定位**：本文档总结了一套经过真实多机生产环境（家庭局域网 + Linux 常驻中枢 + 公司单向企业 NAT/VPN 隧道 + 火绒/Defender 严苛终端环境）实战验证的**轻量级手机语音遥控与多设备会话聚合中枢架构**。
>
> 全套方案采用 **100% Node.js 原生标准库（零外部 `npm` 依赖）** 与 **原生 PWA Web 前端** 构建，不含任何重型客户端或冗余外设模块，总核心代码量仅数百行，可直接作为开发 **DeepSeek Harness 手机语音遥控插件（Mobile Voice Remote + Multi-Device Session Hub）** 的工程蓝图。

---

## 目录

1. [背景与核心设计目标](#1-背景与核心设计目标)
2. [整体两层拓扑架构](#2-整体两层拓扑架构)
3. [DeepSeek Harness 插件层三大核心职责](#3-deepseek-harness-插件层三大核心职责)
4. [网络发现与公司单向 NAT 隧道穿透](#4-网络发现与公司单向-nat-隧道穿透)
5. [手机网页端与安全加固三大实战避坑指南](#5-手机网页端与安全加固三大实战避坑指南)
6. [最小可落地目录结构与实施路线图](#6-最小可落地目录结构与实施路线图)
7. [上线前终极避坑自检清单（Checklist）](#7-上线前终极避坑自检清单checklist)

---

## 1. 背景与核心设计目标

在使用 DeepSeek Harness 进行多机 Agent 辅助研发时，开发者经常面临以下高频痛点：

- **离开工位即失联**：家里主力机、工作室电脑、公司办公机同时跑着多个长耗时 DeepSeek Harness 任务，离开屏幕后无法随时在手机上确认任务是“仍在思考”、“正在跑测试”，还是“卡在等待人工确认（`AskUser`）”。
- **移动端输入效率低**：躺沙发上或通勤途中突然想到一个重构思路或 Bug 修复指令，用手机软键盘敲长段 Prompt 极其痛苦，亟需**掏出手机按住说话、一键派发到指定电脑开启/追加会话**。
- **公司内网单向隔离**：公司电脑可以通过 VPN / WireGuard / Tailscale / SSH 隧道访问家里的服务器或云主机，但外部无法反向直连公司电脑（单向 NAT），传统“中枢反向轮询终端”的架构在跨网场景下直接失效。
- **账号与网络门槛**：个人自托管工具不应依赖复杂的 OAuth、第三方云数据库或境外登录服务（如 Google 账号），必须在纯内网/私有隧道环境下秒开即用。

### 核心设计目标

| 维度 | 目标定义 | 关键技术选型 |
| :--- | :--- | :--- |
| **零账号免登录** | 免 OAuth / 免第三方账号体系，国内网络 0 外部依赖秒开 | 6 位 `X-Remote-Pin`（人机交互）+ 高熵 `X-Cluster-Token`（节点互信） |
| **手机一键语音遥控** | 添加到手机主屏幕即享原生 App 体验，支持流式语音转文字下发 | 标准 PWA + 自签 SAN HTTPS + `Web Speech API` / `<textarea>` 输入法听写双保险 |
| **多端实时会话总览** | 同一页面聚合家里、公司所有在线电脑的历史与活跃会话 | 中心 Hub 聚合本地与远端会话快照，按 `updateTime` 全局归并排序 |
| **毫秒级精细状态徽章** | 零大模型 Token 消耗，实时展示 `🧠 思考中` / `🛠️ 执行工具` / `❓ 等待确认` | Harness 生命周期 Hooks + 300ms 超时 Fail-Open 静默旁路推送 |
| **单向隧道天然穿透** | 无需在公司电脑装公网穿透客户端或开放入站端口，且 100% 免杀软误报 | 出站心跳推拉一体（`Push-in-Heartbeat` + `Pending-Command Pull`），零网段扫描 |

---

## 2. 整体两层拓扑架构

系统由极简的两层角色组成：**1 个 7×24 常驻中心 Hub** + **N 个随 DeepSeek Harness 插件按需运行的终端轻量探针（Node Agent）**。两者甚至可以共用同一份后端代码，仅通过环境变量 `ROLE=hub` 与 `ROLE=agent` 区分职责。

```mermaid
flowchart TB
    subgraph Mobile["📱 移动与桌面浏览器端"]
        PWA["手机 PWA / 桌面控制台 (单一收藏夹 https://hub:19541)"]
    end

    subgraph CenterHub["🏠 7x24 常驻中心 Hub (Linux systemd / 家用 NAS / 云轻量主机)"]
        Mux["单端口首字节嗅探分流器 (0x16 走 TLS HTTPS / 其他走 HTTP 301)"]
        PWAHost["PWA 静态资源托管 + X-Remote-Pin 鉴权与 IP 429 限速"]
        Registry["多节点注册表与会话快照缓存池 (nodeUid -> NodeState)"]
        CmdQueue["单向隧道指令队列与 Promise 回执等待器 (pendingCommands)"]
        Mux --> PWAHost
        PWAHost --> Registry
        PWAHost --> CmdQueue
    end

    subgraph HomePC["💻 家庭主力开发机 (同局域网双向可达)"]
        PluginA["DeepSeek Harness 插件 (/online 斜杠命令 + Hooks)"]
        AgentA["终端探针 Agent (127.0.0.1:19541, 零外部 npm 依赖)"]
        LocalApiA["本地 Harness 服务 API (127.0.0.1)"]
        JsonlA["本地会话历史目录 (~/.deepseek-harness/.../*.jsonl)"]
        PluginA -->|"POST /api/hook-event (300ms 超时 Fail-Open)"| AgentA
        AgentA <-->|"新建/追加会话与实时列表"| LocalApiA
        AgentA -.->|"离线只读回退解析"| JsonlA
    end

    subgraph OfficePC["🏢 公司办公电脑 (位于单向企业 VPN / NAT 隧道后)"]
        PluginB["DeepSeek Harness 插件 (/online 斜杠命令 + Hooks)"]
        AgentB["终端探针 Agent (仅监听 127.0.0.1:19541)"]
        LocalApiB["本地 Harness 服务 API (127.0.0.1)"]
        JsonlB["本地会话历史目录 (~/.deepseek-harness/.../*.jsonl)"]
        PluginB -->|"POST /api/hook-event (300ms 超时 Fail-Open)"| AgentB
        AgentB <-->|"无焦点指令投递与实时状态"| LocalApiB
        AgentB -.->|"离线只读回退解析"| JsonlB
    end

    PWA <-->|"HTTPS REST API (携带 X-Remote-Pin)"| Mux
    AgentA <-->|"局域网双向直连 + 4s 心跳注册 (X-Cluster-Token)"| Mux
    AgentB -->|"4s 出站心跳: 推送 sessions + commandResults / 拉取 pendingCommands"| Mux
```

### 2.1 第一层：7×24 常驻中心 Hub（Center Hub）

- **部署位置**：家里 24 小时开机的 Linux 迷你主机/NAS（如 `192.168.x.x` 配合 WireGuard/Tailscale 回家），或一台拥有公网/隧道 IP 的轻量云服务器，通过 `systemd` 守护常驻。
- **核心职责**：
  1. **单一入口托管**：在单一端口（例如 `19541`）同时提供 HTTPS 安全上下文下的手机 PWA 网页与 REST API；
  2. **多机状态与会话聚合**：接收各台开发机 Agent 的注册与心跳，维护全网在线设备清单、实时 Hook 状态徽章与会话快照；
  3. **智能路由与队列中转**：当手机向某台电脑发送语音指令时，若该电脑局域网直连可达（`directReachable: true`），Hub 直接低延迟转发；若该电脑位于公司单向 NAT 后（`directReachable: false`），Hub 将指令压入该节点的 `pendingCommands` 内存队列，并在数秒内随下一次心跳拉取与回执完成闭环。

### 2.2 第二层：终端轻量探针（Node Agent）

- **部署位置**：直接内嵌在 DeepSeek Harness 插件目录的 `scripts/` 下，**零外部 `npm` 依赖**（仅使用 `node:http`、`node:https`、`node:fs`、`node:crypto`、`node:child_process` 等内置模块），打包体积不足 30 KB。
- **核心职责**：
  1. **本地桥接（Loopback Bridge）**：默认仅绑定 `127.0.0.1:19541`（单向隧道模式下甚至无需在 Windows 防火墙开放任何入站端口！），向下对接本机 DeepSeek Harness 的本地控制 API 与本地 `.jsonl` 会话存储目录；
  2. **Hook 状态汇聚点**：接收同机插件生命周期 Hook 发来的毫秒级状态事件（`/api/hook-event`），按 `sessionId` 更新内存态活跃徽章，并在 50ms 内立即触发一次向 Hub 的增量心跳；
  3. **出站心跳引擎**：每 4~10 秒主动向中心 Hub 发起 HTTPS/HTTP 出站心跳，上报最新会话快照并取回待执行指令。

---

## 3. DeepSeek Harness 插件层三大核心职责

为了让用户在任何一台新电脑上只需拷贝/安装插件即可接入中枢（无需手工配环境变量、无需手动开终端跑后台脚本），DeepSeek Harness 插件层承担以下三大核心职责：

### 3.1 斜杠命令（`/online`）：按需自举拉起与凭证热刷新

在插件中注册一个斜杠命令（或 Skill 脚本），例如 `/online`。当用户在任意工作区的 DeepSeek Harness 对话框输入 `/online` 时，Harness 调用插件自带的 `scripts/go-online.mjs`，按顺序完成以下幂等动作：

1. **存活探测与按需静默拉起**：请求 `http://127.0.0.1:19541/api/health`（超时 700ms）。若本地 Agent 尚未运行，则使用 `child_process.spawn` 以 `detached: true` + `stdio: 'ignore'` + `windowsHide: true` + `child.unref()` 方式在后台静默拉起同目录下的 `agent-server.mjs`，完全脱离当前 CLI 子进程生命周期且不弹任何黑框。
2. **本地连接凭证热更新（Hot-Refresh）**：DeepSeek Harness 每次重启后，其本地 API 监听端口、临时鉴权 Token 或当前激活的工作区路径可能会变化。`go-online.mjs` 从当前插件运行环境变量中提取最新端口与 Token，通过 `POST http://127.0.0.1:19541/api/refresh-harness` 热注入给后台探针，无需重启探针进程。
3. **即时上线心跳（Instant Push-in-Heartbeat）**：立即抓取一次本机当前会话快照，直接向中心 Hub 发送一次 `/api/register-node`，并将上线摘要（设备名、已同步会话数、Hub 访问地址）打印回对话框，手机端刷新即刻可见。

#### 核心代码片段：`scripts/go-online.mjs`（自包含无弹窗启动器）

```javascript
#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'cluster-config.json'), 'utf8'));

const HUB_URL = (process.env.HUB_URL || cfg.hubUrl).replace(/\/+$/, '');
const CLUSTER_TOKEN = (process.env.CLUSTER_TOKEN || cfg.clusterToken).trim();
const LOCAL_PORT = Number(cfg.localAgentPort || 19541);
const LOCAL_AGENT = `http://127.0.0.1:${LOCAL_PORT}`;

async function ensureLocalAgentRunning() {
  // 1. 探测本地探针是否已驻留
  const ping = await fetchJson(`${LOCAL_AGENT}/api/health`, { timeoutMs: 600 });
  if (ping.ok) return { spawned: false };

  // 2. 纯 Node 后台分离进程拉起（无 schtasks、无注册表、无弹窗，100% 规避杀软告警）
  const dataDir = path.join(os.homedir(), '.deepseek-harness', 'remote-agent-data');
  fs.mkdirSync(dataDir, { recursive: true });

  const child = spawn(process.execPath, [path.join(__dirname, 'agent-server.mjs')], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    cwd: dataDir,
    env: {
      ...process.env,
      ROLE: 'agent',
      HOST: '127.0.0.1',
      PORT: String(LOCAL_PORT),
      HUB_URL,
      CLUSTER_TOKEN,
      DATA_DIR: dataDir,
    },
  });
  child.unref();

  // 3. 等待探针就绪（最多约 3 秒）
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if ((await fetchJson(`${LOCAL_AGENT}/api/health`, { timeoutMs: 500 })).ok) {
      return { spawned: true };
    }
  }
  throw new Error('本地探针启动超时');
}

// 热注入当前 Harness 实例端口/Token 并立即触发向中心 Hub 的首次心跳
async function refreshAndGoOnline() {
  const { spawned } = await ensureLocalAgentRunning();
  const res = await fetchJson(`${LOCAL_AGENT}/api/refresh-harness`, {
    method: 'POST',
    headers: { 'X-Cluster-Token': CLUSTER_TOKEN },
    body: {
      harnessApiUrl: process.env.DEEPSEEK_HARNESS_API_URL || '',
      harnessToken: process.env.DEEPSEEK_HARNESS_TOKEN || '',
      workspacePath: process.cwd(),
      triggerHeartbeat: true,
    },
    timeoutMs: 4000,
  });
  console.log(JSON.stringify({ ok: res.ok, spawned, ...res.data }, null, 2));
}
```

---

### 3.2 生命周期 Hooks：300ms 超时 + Fail-Open 零 Token 实时状态同步

如果完全靠轮询 `.jsonl` 文件修改时间来猜测大模型在干什么，不仅延迟高，而且根本无法区分“模型已完成输出处于空闲”与“模型正在卡住等待用户授权危险命令”。

最优雅的解法是利用 DeepSeek Harness 插件的 **生命周期 Hooks**，在关键节点挂载一个极轻量的 `hooks/push-event.mjs` 脚本：

#### 生命周期事件与前端状态徽章映射表

| DeepSeek Harness Hook | 触发时机 | 映射统一状态 `state` | 手机端实时徽章展示 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `BeforeModel` | 准备调用 DeepSeek 模型推理前 | `thinking` | `🧠 思考中...` | 标识当前轮次正在等待 LLM 首字或推理生成 |
| `BeforeTool` | 模型决定调用工具（如 `bash`, `edit_file`）前 | `working`（特殊工具映射见右） | `🛠️ 执行 bash` | 若工具名为子代理派生则映射 `🐝 子代理协同`；若为询问工具也可直接转 `waiting_input` |
| `AfterTool` | 工具执行完毕返回结果后 | `thinking` 或 `error` | `🧠 处理工具结果` / `⚠️ 工具异常` | 若 `isError === true` 短暂标记 `error` 提醒用户关注，否则回到 `thinking` |
| `OnAskUser` | Harness 请求人工确认权限或追问参数时 | `waiting_input` | `❓ 等待确认`（高亮闪烁） | **最关键的状态**：手机端可置顶高亮提示用户及时介入 |
| `OnStop` | 当前 Agent Turn 正常结束或异常中断 | `idle` / `celebrate` / `error` | `✅ 已完成` / `⚠️ 异常停止` | 正常完成展示数秒 `✅ 已完成` 后自然衰减为待机态 |

#### Hook 工程铁律：300ms 硬超时 + 100% Fail-Open 静默容错

> [!IMPORTANT]
> **Hook 脚本绝不能影响宿主 DeepSeek Harness 的稳定性与响应速度！**
> 1. **严格限时 300ms**：`stdin` 读取限时 200ms，本地 loopback HTTP POST（`127.0.0.1:19541/api/hook-event`）硬超时 300ms，超时立即 `req.destroy()` 放弃。
> 2. **100% Fail-Open**：当用户没有运行 `/online`（本地 `19541` 端口未监听 `ECONNREFUSED`）或 JSON 解析异常时，`catch` 所有错误静默吞掉，**严禁向 `stderr` 输出报错堆栈，严禁返回非 `0` 退出码**。
> 3. **纯净 `stdout`**：向 `stdout` 严格输出 `{}`（不干预、不篡改宿主任何参数与模型上下文，**零 Token 消耗**）。

#### 核心代码片段：`hooks/push-event.mjs`

```javascript
#!/usr/bin/env node
import http from 'node:http';

const AGENT_HOOK_URL = process.env.HARNESS_AGENT_HOOK_URL || 'http://127.0.0.1:19541/api/hook-event';
const REQUEST_TIMEOUT_MS = 300;

function readStdinSafely(maxWaitMs = 200) {
  return new Promise((resolve) => {
    let raw = '';
    const timer = setTimeout(() => resolve(raw), maxWaitMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { raw += chunk; });
    process.stdin.on('end', () => { clearTimeout(timer); resolve(raw); });
    process.stdin.on('error', () => { clearTimeout(timer); resolve(raw); });
  });
}

function mapHookPayload(input) {
  if (!input || typeof input !== 'object') return null;
  const event = String(input.hookEventName || input.event || '');
  const sessionId = String(input.sessionId || input.conversationId || '').trim() || undefined;
  const toolName = String(input.toolName || input.toolCall?.name || '').trim() || undefined;
  const base = { sessionId, event, toolName, timestamp: Date.now() };

  switch (event) {
    case 'BeforeModel':
      return { ...base, state: 'thinking', badge: '🧠 思考中' };
    case 'BeforeTool':
      if (toolName === 'ask_user' || toolName === 'confirm_action') {
        return { ...base, state: 'waiting_input', badge: '❓ 等待确认' };
      }
      return { ...base, state: 'working', badge: toolName ? `🛠️ 执行 ${toolName}` : '🛠️ 执行工具' };
    case 'AfterTool':
      if (input.isError || input.error) {
        return { ...base, state: 'error', badge: `⚠️ ${toolName || '工具'}执行失败` };
      }
      return { ...base, state: 'thinking', badge: '🧠 分析结果中' };
    case 'OnAskUser':
      return { ...base, state: 'waiting_input', badge: '❓ 等待人工确认' };
    case 'OnStop':
      return input.error
        ? { ...base, state: 'error', badge: '⚠️ 异常中断' }
        : { ...base, state: 'celebrate', badge: '✅ 任务完成' };
    default:
      return null;
  }
}

function postLoopbackSilently(urlStr, payload) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    try {
      const url = new URL(urlStr);
      const body = Buffer.from(JSON.stringify(payload), 'utf8');
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port || 19541,
          path: url.pathname,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': body.length },
          timeout: REQUEST_TIMEOUT_MS,
        },
        (res) => { res.resume(); res.on('end', finish); res.on('error', finish); },
      );
      const hardTimer = setTimeout(() => { try { req.destroy(); } catch {} finish(); }, REQUEST_TIMEOUT_MS);
      req.on('timeout', () => { clearTimeout(hardTimer); req.destroy(); finish(); });
      req.on('error', () => { clearTimeout(hardTimer); finish(); });
      req.on('close', () => { clearTimeout(hardTimer); finish(); });
      req.write(body);
      req.end();
    } catch {
      finish();
    }
  });
}

(async () => {
  try {
    const raw = await readStdinSafely();
    if (raw.trim()) {
      const mapped = mapHookPayload(JSON.parse(raw));
      if (mapped) await postLoopbackSilently(AGENT_HOOK_URL, mapped);
    }
  } catch {
    // Fail-Open: 任何异常绝对静默忽略
  }
  process.stdout.write('{}\n');
  process.exit(0);
})();
```

---

### 3.3 会话读取与指令投递“双通道兜底”机制

为了保证**无论 DeepSeek Harness 主进程是正在前台活跃运行、挂在后台，还是已经暂时关闭**，手机端都能稳定看历史、发指令且绝不丢消息，Agent 内部对“读”和“写”均实现了双通道自动降级：

#### 1. 会话读取双通道（Read Path）

- **主通道（本地 Harness API 优先）**：若本地 DeepSeek Harness 暴露了 `127.0.0.1` 的 HTTP/RPC 会话管理接口，优先调用接口获取实时会话列表、标题、工作区路径以及正在流式生成的最新消息，并叠加内存中的 `liveHookStates.get(sessionId)` 实时状态徽章。
- **兜底通道（本地 `.jsonl` 会话历史只读解析）**：当本地 API 未启动或连接失败时，Agent 自动扫描本地会话落盘目录（如 `~/.deepseek-harness/sessions/<uuid>/transcript.jsonl`）：
  - 列表视图只读取文件 `mtime` 与首尾若干行（提取首条 User Prompt 作为摘要标题、末条 Assistant 回复作为最新预览），单次扫描数十个会话耗时 `< 15ms`；
  - 点开详情时按需解析指定 `<uuid>` 的 `.jsonl` 消息流（过滤掉冗长工具大块二进制输出，仅保留人类可读的对话轮次与关键工具调用摘要）。

#### 2. 指令投递双通道（Write / Dispatch Path）

- **主通道（无焦点后台新建 / 追加会话）**：当手机下发语音文本时，优先调用本地 DeepSeek Harness 的会话创建或追加接口（或通过 `child_process.spawn('deepseek-harness', ['run', '--headless', ...])` 非交互式后台拉起），**全程不移动鼠标、不抢占电脑当前活动窗口焦点**（哪怕家里电脑正在全屏看电影或锁屏，也能在后台安静执行代码任务）。
- **兜底通道（本地收件箱队列 + 系统剪贴板回退）**：若本地 Harness 处于纯 GUI/TUI 封闭态无法直接注入 API，Agent 自动将指令持久化写入 `~/.deepseek-harness/remote-agent-data/inbox.json`（供插件侧斜杠命令 `/inbox` 或下次 Hook 唤醒消费），并同步写入系统剪贴板（Windows 通过 `stdin` 管道喂给 `clip.exe`，macOS 喂给 `pbcopy`，Linux 喂给 `xclip`），同时在手机端明确提示 `"已写入目标电脑收件箱与剪贴板，Ctrl+V 即可粘贴"`，做到 **100% 零丢包**。

---

## 4. 网络发现与公司单向 NAT 隧道穿透

### 4.1 为什么严禁 `/24` 网段端口扫描与 `schtasks`/注册表自启？

在开发跨设备局域网工具时，很多开发者第一反应是在后台写一个循环去 `fetch('http://192.168.1.1..254:19541/api/ping')` 自动扫网段发现设备，或者用 `schtasks /create`、注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`、`.vbs` 脚本实现开机隐藏自启。

> [!CAUTION]
> **实战血泪教训：上述做法在装有火绒（Huorong）、Windows Defender 或公司办公机 EDR 的环境下 100% 会翻车！**
> - **横向端口扫描拦截**：短时间内对 `/24` 子网发起上百个 TCP `SYN` 连接，会被火绒的“网络入侵拦截/横向渗透防护”以及企业安全软件直接判定为**内网端口扫描攻击**，不仅连接被阻断，还会弹出高危红框警告（在公司电脑上甚至可能触发安全合规工单！）。
> - **持久化启动项拦截**：通过脚本调用 `schtasks.exe`、`reg.exe` 修改自启动项或调用 `wscript.exe` 运行 `.vbs`，属于木马最典型的驻留特征，杀毒软件会直接弹窗拦截进程。

**正确的“100% 火绒/EDR 友好”工程实践**：

1. **彻底禁用网段扫描**：绝不主动探测未知 IP。同局域网即插即用如需自动发现，仅允许发送**单包轻量 UDP 广播信标**（或直接配置唯一中心 `HUB_URL`）。
2. **纯 `node` 按需分离驻留**：完全依托用户在 DeepSeek Harness 中执行一次 `/online`（或插件 `SessionStart` Hook），使用标准 `spawn(process.execPath, [agentScript], { detached: true, windowsHide: true })` 拉起纯 Node.js 进程，不碰任何系统启动项、注册表、计划任务或第三方 `.exe`。

---

### 4.2 出站心跳推拉一体（Push-in-Heartbeat + Pending-Command Pull）

当公司办公电脑通过企业 VPN、WireGuard 或 SSH 隧道连接到家里/云端的中心 Hub 时，网络拓扑通常是**严格单向的**：
- **公司 Agent $\rightarrow$ 中心 Hub**：HTTPS/HTTP 出站请求 **畅通**；
- **中心 Hub $\rightarrow$ 公司 Agent**：反向入站连接 **被 NAT / 防火墙丢弃（Timeout / Unreachable）**。

如果无需引入笨重的 WebSocket 长连接重连状态机或第三方内网穿透软件，最稳健、代码量最少且穿透力最强的协议设计是 **4~10 秒出站心跳推拉一体（Push-in-Heartbeat + Pending-Command Pull）**。

#### 端到端单向 NAT 穿透时序图

```mermaid
sequenceDiagram
    autonumber
    participant Phone as "📱 手机 PWA"
    participant Hub as "🏠 中心 Hub (systemd)"
    participant Agent as "🏢 公司电脑 Agent (NAT 后)"
    participant Harness as "🤖 本地 DeepSeek Harness"

    Note over Agent,Hub: 常态保活：每 4~8 秒单向出站 POST (或 Hook 触发后 50ms 立即推送)
    Agent->>Harness: 读取实时会话列表 + 合并本地 Hook 状态徽章
    Agent->>Hub: POST /api/register-node (携带 sessions 快照)
    Hub-->>Agent: 200 OK { directReachable: false, pendingCommands: [] }

    Note over Phone,Hub: 用户在手机上查看会话（即使 Hub 无法反连公司电脑，直接读缓存快照秒开！）
    Phone->>Hub: GET /api/sessions (X-Remote-Pin)
    Hub-->>Phone: 返回聚合会话列表 (含公司电脑会话及 🧠/🛠️ 徽章)

    Note over Phone,Harness: 用户按住说话下发语音指令到“公司电脑”
    Phone->>Hub: POST /api/send { targetDevice: "node_office", text: "帮我跑一下单元测试并修复失败用例" }
    Hub->>Hub: 发现 directReachable == false，生成 cmd_9f8a 压入队列并挂起 Promise (等待 6.5s)

    Agent->>Hub: POST /api/register-node (例行 4s 心跳)
    Hub-->>Agent: 200 OK { pendingCommands: [{ commandId: "cmd_9f8a", type: "send", payload: {...} }] }

    Agent->>Harness: 调用本地 API 无焦点新建/追加会话执行指令
    Harness-->>Agent: 返回新会话 sessionId: "7b3e..."

    Note over Agent,Hub: 指令执行完毕立即触发即时回执心跳（无需等下一个 4s！）
    Agent->>Hub: POST /api/register-node (携带 commandResults: [{ commandId: "cmd_9f8a", ok: true, sessionId: "7b3e..." }] + 最新 sessions)
    Hub->>Hub: 唤醒 cmd_9f8a 的 Promise Waiter！
    Hub-->>Agent: 200 OK { pendingCommands: [] }
    Hub-->>Phone: 200 OK { ok: true, via: "heartbeat_pull", sessionId: "7b3e..." }
```

#### 性能优化关键细节：60 秒低频反向直连探测

在 Hub 处理 `POST /api/register-node` 时，为了区分该节点到底是“同局域网可直连设备”还是“单向 NAT 隧道设备”，Hub 可以尝试 `GET` 探测一次节点的 `/api/ping`（超时 650ms）。
**切记不要在每次 4 秒心跳里都做反向探测！** 否则单向 NAT 节点每次心跳都会白白卡满 650ms 超时。正确做法是：**仅在节点首次注册或距离上次探测超过 60 秒时才探测一次 `directReachable`**，其余每 4 秒的心跳在 Hub 内存中纯异步读写，响应耗时 **`< 3ms`**。

---

### 4.3 核心 JSON 协议契约示例

#### 1. `POST /api/register-node`（Agent $\rightarrow$ Hub 推拉一体心跳）

**请求头**：
```http
POST /api/register-node HTTP/1.1
Host: <your-hub-host>:19541
Content-Type: application/json
X-Cluster-Token: 8f4e9c2a1b7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f
```

**请求体（Request JSON）**：
```json
{
  "nodeUid": "node_a94c2e18f03b",
  "deviceName": "公司办公机-Workstation",
  "role": "agent",
  "port": 19541,
  "tlsEnabled": false,
  "addresses": ["10.24.8.53"],
  "harnessConnected": true,
  "latestActivity": {
    "sessionId": "550e8400-e29b-41d4-a716-446655440000",
    "state": "working",
    "toolName": "bash",
    "badge": "🛠️ 执行 bash",
    "timestamp": 1735204812400
  },
  "sessions": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "title": "重构订单支付模块的幂等锁与单元测试",
      "workspace": "D:/projects/payment-service",
      "updateTime": "2026-12-26T09:20:12.400Z",
      "status": "running",
      "liveActivity": {
        "state": "working",
        "toolName": "bash",
        "badge": "🛠️ 执行 bash"
      },
      "lastMessagePreview": "正在运行 npm test 验证并发扣款边界用例..."
    }
  ],
  "commandResults": [
    {
      "commandId": "cmd_9f8a12c4",
      "ok": true,
      "statusCode": 200,
      "result": {
        "ok": true,
        "delivered": "harness_api",
        "sessionId": "550e8400-e29b-41d4-a716-446655440000",
        "message": "已在 公司办公机-Workstation 后台启动新会话"
      }
    }
  ]
}
```

**响应体（Response JSON）**：
```json
{
  "ok": true,
  "registered": true,
  "directReachable": false,
  "discoveryMethod": "tunnel_push",
  "hubName": "Home-Linux-Hub",
  "pendingCommands": [
    {
      "commandId": "cmd_c3d701e9",
      "type": "send",
      "createdAt": 1735204815000,
      "payload": {
        "mode": "new_session",
        "sessionId": null,
        "text": "检查一下昨天提交的数据库迁移脚本有没有漏加索引",
        "model": "deepseek-reasoner"
      }
    }
  ]
}
```

#### 2. Hub 侧挂起指令并等待心跳回执的核心实现（约 30 行）

利用 Promise Waiter 机制，即使公司电脑在单向 NAT 背后，当手机端点击“发送”时，如果 Agent 在 6.5 秒内（心跳周期为 4 秒，通常平均 2 秒即可命中）取走指令并回传 `commandResults`，手机端就能**像直连一样同步收到真实的会话创建结果**；即便偶发网络抖动超过 6.5 秒，也会优雅降级返回 `queued: true` 告知已入队。

```javascript
// Map<nodeUid, Array<Command>>
const pendingCommandQueues = new Map();
// Map<commandId, (ackItem) => void>
const pendingCommandWaiters = new Map();

function enqueueNodeCommand(nodeUid, type, payload, waitTimeoutMs = 6500) {
  const commandId = `cmd_${crypto.randomBytes(6).toString('hex')}`;
  const cmd = { commandId, type, payload, createdAt: Date.now() };

  const queue = pendingCommandQueues.get(nodeUid) || [];
  queue.push(cmd);
  pendingCommandQueues.set(nodeUid, queue);

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingCommandWaiters.delete(commandId);
      resolve({ timedOut: true, commandId });
    }, waitTimeoutMs);

    pendingCommandWaiters.set(commandId, (ack) => {
      clearTimeout(timer);
      pendingCommandWaiters.delete(commandId);
      resolve({ timedOut: false, commandId, ack });
    });
  });
}
```

---

## 5. 手机网页端与安全加固三大实战避坑指南

### 5.1 手机浏览器非 `localhost` 必须 HTTPS 才能开麦克风（语音输入双保险）

这是做手机局域网/私有部署语音工具时**最容易踩的第一个大坑**：

- 在电脑开发机上访问 `http://localhost:19541` 时，浏览器的麦克风与 `Web Speech API`（`window.SpeechRecognition || window.webkitSpeechRecognition`）一切正常；
- **一旦换到手机浏览器访问 `http://<your-hub-host>:19541` 或隧道 IP**，由于非 `localhost` 的明文 `http://` 不属于浏览器 **Secure Context（安全上下文）**，iOS Safari 与 Android Chrome 会**直接禁用 `navigator.mediaDevices.getUserMedia` 和 `SpeechRecognition`**（调用即抛 `not-allowed` / `network` 错误，甚至整个 API 对象直接 `undefined`）！

#### 实战双保险方案

1. **后端零配置自动签发带 SAN 的自签名 TLS 证书**：
   - Hub 首次启动时检查 `certs/` 目录，若无证书则自动调用系统 `openssl req -x509` 生成一张有效期 10 年的自签名证书；
   - **关键细节**：现代浏览器校验自签证书或添加信任时，必须包含 **`subjectAltName`（SAN 扩展）**，把本机所有局域网 IPv4 地址（如 `IP:192.168.1.100`）、隧道虚拟网卡 IP（如 `IP:100.64.x.x`）及 `DNS:localhost` 一并写入 SAN。手机首次打开点一次“高级 -> 继续前往”，再点“添加到主屏幕”安装为 PWA 后，即可畅通用上网页麦克风。
2. **前端 `<textarea>` 原生兼容手机输入法语音听写（100% 兜底）**：
   - 部分国内安卓定制系统浏览器或微信内置 WebView 阉割了内置的 `Web Speech API`（或默认指向连不上的 Google 语音识别服务）。
   - 因此前端输入区**必须使用标准的多行 `<textarea enterkeyhint="send">`**（不要用自绘 `div` 拦截焦点）。当浏览器支持 `Web Speech API` 时，点击大号“🎙️ 按住/点击语音”按钮直接流式上屏；当环境不支持 `Web Speech API` 时，点击按钮自动 `textarea.focus()` 唤起手机键盘并气泡提示：**“可直接点击手机键盘右上角的麦克风（iOS 系统听写 / 微信输入法 / 豆包输入法）高速语音输入”**。实测手机输入法自带语音识别在中文技术词汇（中英混杂如 `TypeScript`、`Docker`、`重构 API`）上的准确率甚至高于浏览器原生接口！

---

### 5.2 强迫症友好的“单端口 TLS (`0x16`) / HTTP 首字节嗅探分流”

传统做法往往同时监听两个端口，例如 `19541` 跑 HTTP、`19542` 跑 HTTPS。这在实际使用中非常别扭：
- 手机收藏夹和桌面快捷方式要记两个端口号；
- 用户随手在浏览器地址栏输入 `<your-hub-host>:19542`（浏览器默认补全 `http://`），直连纯 `https.createServer` 会直接吐出丑陋的客户端 TLS 握手失败乱码；
- 输入 `<your-hub-host>:19541` 虽然能打开网页，却因为是 HTTP 导致语音按钮报废。

**终极解法：单端口首字节嗅探复用（Single-Port First-Byte Multiplexer）**。
在**唯一端口（如 `19541`）**最外层用 `net.createServer` 接管原始 TCP Socket，窥探客户端发来的**第 1 个字节**：
- 根据 RFC 5246 / RFC 8446，所有 TLS 握手（ClientHello）的首字节固定为 **`0x16`（十进制 22，ContentType: Handshake）**；
- 而明文 HTTP 请求的首字节必定是 ASCII 大写字母（如 `'G'` `0x47`、`'P'` `0x50`、`'H'` `0x48`、`'O'` `0x4F`）。
- 读出 1 字节判断后，通过 `socket.unshift(firstByte)` 原封不动塞回流头部，再转交给内部不对外 `listen` 的 `httpsServer` 或 `httpServer`；若浏览器用明文 `http://` 访问网页路径，直接返回 **`301 Moved Permanently` 跳转到同端口 `https://`**！

#### 核心代码片段：不到 45 行实现单端口 HTTPS + HTTP 自动 `301` 分流

```javascript
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';

const PORT = Number(process.env.PORT || 19541);
const HOST = process.env.HOST || '0.0.0.0';

function appRequestHandler(req, res) {
  const isEncrypted = Boolean(req.socket?.encrypted);
  const hostHeader = req.headers.host || `localhost:${PORT}`;
  const urlObj = new URL(req.url || '/', `${isEncrypted ? 'https' : 'http'}://${hostHeader}`);

  // 浏览器明文 HTTP 访问同端口网页时，无缝 301 升级到同端口 HTTPS！
  if (!isEncrypted && !urlObj.pathname.startsWith('/api/')) {
    res.writeHead(301, {
      Location: `https://${hostHeader}${req.url || '/'}`,
      'Cache-Control': 'no-store',
    });
    res.end();
    return;
  }

  if (urlObj.pathname.startsWith('/api/')) {
    return handleApi(req, res, urlObj);
  }
  return handleStaticPwa(req, res, urlObj);
}

// 内部 HTTP 与 HTTPS 实例均不直接调用 .listen()，统一由外层 TCP 分流器喂入 Socket
const internalHttpServer = http.createServer(appRequestHandler);
const internalHttpsServer = https.createServer(loadOrGenerateSanTlsCert(), appRequestHandler);
internalHttpsServer.on('tlsClientError', () => {}); // 忽略自签证书首次握手前的浏览器试探断开

const muxServer = net.createServer((socket) => {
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
    socket.unshift(firstByte); // 将首字节退回缓冲区，保证下游 TLS/HTTP 解析器完整读取

    if (isTlsHandshake) {
      internalHttpsServer.emit('connection', socket);
    } else {
      internalHttpServer.emit('connection', socket);
    }
  });
});

muxServer.listen(PORT, HOST, () => {
  console.log(`[Hub] Unified Single-Port HTTPS/HTTP listening on https://${HOST}:${PORT}`);
});
```

---

### 5.3 公网 / 隧道暴露的五重安全底线

一旦中心 Hub 接入跨网隧道甚至公网端口，它背后连接的是**你所有开发机的代码执行能力（向 DeepSeek Harness 派发任意 Prompt）**。绝不能因为“只是自己用”而裸奔，必须守住以下五条极低成本但极其关键的安全底线：

#### 底线 1：自定义 `X-Remote-Pin` 请求头鉴权（严禁 `?pin=` URL 常驻参数）
- 用户首次打开手机 PWA 弹出密钥框输入 PIN 口令（支持 4~64 位英文大小写 + 数字 + 符号，初始默认 `123456`），保存在手机本地 `localStorage` 中，后续每次 API 请求通过自定义请求头 `X-Remote-Pin: <your-custom-pin>` 携带。
- **严禁依赖明文 `?pin=<your-custom-pin>` URL Query 暴露**：URL 参数会残留在浏览器历史记录、服务器/网关访问日志、截图链接以及外链跳转的 `Referer` 头中。
- 服务端比对 PIN 与 Token 时统一使用 `crypto.timingSafeEqual` 定长比较，杜绝侧信道计时攻击。

#### 底线 2：人机 PIN 与机器间 `X-Cluster-Token` 分离 + 严格的 Loopback 旁路校验
- Agent 与 Hub 之间的 `/api/register-node` 等机器通信使用独立的 32 字节高熵随机串 `X-Cluster-Token`，这样即便临时修改手机访问 PIN，也无需去每台电脑重配插件。
- **高危陷阱预警**：本机 Hook 脚本（`push-event.mjs`）发往 `127.0.0.1:19541/api/hook-event` 若采用本机回环免 PIN 旁路，**服务端必须同时校验 `!req.headers.origin`**！
  ```javascript
  function isTrustedLocalLoopbackCli(req) {
    // 任何从浏览器网页发起的 fetch/XHR 跨站请求都会由浏览器强制带上 Origin 头！
    // 必须拒绝携带 Origin 的回环请求，防止恶意网页攻击本机 127.0.0.1:19541
    if (req.headers.origin) return false;
    const ip = (req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    return ip === '127.0.0.1' || ip === '::1';
  }
  ```

#### 底线 3：禁用 `Access-Control-Allow-Origin: *`，强制严格同源校验（Same-Origin）
- 由于 PWA 静态页面与 `/api/*` 由同一个单端口服务托管，前端与后端天然同源，**根本不需要开启跨域 CORS**！
- 在 API 路由入口第一行检查：凡是携带了 `Origin` 请求头的请求，必须满足 `new URL(req.headers.origin).host.toLowerCase() === req.headers.host.toLowerCase()`，否则立即返回 `403 Forbidden`。这一招直接封死任何第三方恶意网页通过浏览器对局域网 IP 或 `127.0.0.1` 发起的跨站请求伪造与探测。

#### 底线 4：每 IP 鉴权失败 `429 Too Many Requests` 滑动窗口限速
- 6 位纯数字 PIN 空间只有 $1,000,000$，若不限速，脚本每秒几千次并发几分钟就能穷举撞开。
- 内存中维护一个极简的 `Map<clientIp, { count, resetAt }>`：同一 IP 在 **5 分钟窗口内连续 `401` 失败达到 10 次**，直接锁定该 IP 并返回 `HTTP 429 Too Many Requests`（附带 `Retry-After` 头），验证成功后立即清零计数。15 行代码即可让 6 位数字 PIN 拥有媲美长密码的抗爆破强度。

#### 底线 5：会话 UUID 正则白名单 + `path.resolve` 目录边界防 `../` 路径穿越
- 在按会话 ID 读取本地 `.jsonl` 文件（`/api/sessions/:id`）以及托管 `public/` 静态资源时，**严禁直接把 URL 参数拼进 `fs.readFile`**！
- 必须执行双重校验：
  ```javascript
  const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function resolveSafeSessionDir(sessionsRootDir, rawId) {
    if (typeof rawId !== 'string' || !SESSION_UUID_RE.test(rawId)) return null;
    const resolved = path.resolve(sessionsRootDir, rawId);
    // 强制确认解析后的绝对路径严格位于根目录内部（末尾必须加 path.sep 防止同前缀兄弟目录绕过！）
    if (!resolved.startsWith(path.resolve(sessionsRootDir) + path.sep)) return null;
    return resolved;
  }
  ```

---

## 6. 最小可落地目录结构与实施路线图

整套系统无需 Webpack/Vite 构建步骤、无需 TypeScript 编译链、无需 `node_modules`，依靠现代 Node.js（v18+ / v20+ ESM `.mjs`）与现代浏览器原生 ES Modules + CSS Variables，**总计约 800~1200 行代码**即可完整交付。

### 6.1 推荐仓库目录结构

```text
deepseek-harness-voice-hub/
├── hub-server/                         # [部署在 Linux 常驻主机 / NAS] 中心 Hub + 手机 PWA
│   ├── server.mjs                      # (~450 行) 单端口 0x16 TLS/HTTP 分流 + 会话聚合 + 指令队列 + 安全限速
│   ├── certs/                          # (运行时自动生成) 自签 SAN TLS 证书 cert.pem / key.pem
│   ├── data/                           # (运行时自动生成) nodes.json / inbox.json
│   ├── deepseek-hub.service            # Linux systemd 7x24 守护进程单元配置模板
│   └── public/                         # 零构建纯原生响应式 PWA 前端（手机单栏 + 电脑宽屏双栏）
│       ├── index.html                  # (~130 行) 设备筛选栏 + 会话状态卡片流 + 底部固定语音派发坞
│       ├── styles.css                  # (~220 行) 暗色毛玻璃移动端适配 + 安全区 env(safe-area-inset-bottom)
│       ├── app.js                      # (~260 行) PIN 解锁弹窗 + 3s 轮询刷新 + Web Speech API / 输入法听写
│       ├── manifest.json               # PWA 主屏幕安装清单 (display: "standalone")
│       ├── sw.js                       # 极简离线壳缓存 Service Worker（切记 /api/* 一律直通网络不缓存）
│       └── icon.svg                    # 应用矢量图标
│
└── deepseek-harness-plugin/            # [拷贝到家里/公司每台开发机] DeepSeek Harness 插件包 (<30KB)
    ├── plugin.json                     # 插件元数据清单（注册名称、版本、/online 命令与 hooks）
    ├── hooks.json                      # 绑定 BeforeModel / BeforeTool / AfterTool / OnAskUser / OnStop
    ├── hooks/
    │   └── push-event.mjs              # (~110 行) 300ms 超时 + Fail-Open 静默状态推送器（stdout 严格 {}）
    ├── skills/
    │   └── online/
    │       ├── SKILL.md                # `/online` 斜杠命令说明与执行入口指引
    │       └── scripts/
    │           ├── cluster-config.json # 预置 hubUrl / clusterToken / localAgentPort (免环境变量开箱即用)
    │           ├── go-online.mjs       # (~130 行) 幂等探针拉起 + 本地 Harness 凭证热注入 + 即时上线心跳
    │           └── agent-server.mjs    # (~350 行) 本机 127.0.0.1 探针：双通道读写 + 4s 出站推拉心跳
    ├── install-plugin.ps1              # Windows 一键安装到 DeepSeek Harness 插件目录脚本
    └── install-plugin.sh               # macOS / Linux 一键安装脚本
```

### 6.2 Linux 中心 Hub 的 `systemd` 常驻配置模板（`deepseek-hub.service`）

放到 `/etc/systemd/system/deepseek-hub.service`，执行 `systemctl enable --now deepseek-hub` 即可实现断电自启与崩溃秒级拉起：

```ini
[Unit]
Description=DeepSeek Harness Mobile Voice Remote & Multi-Device Session Hub
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/opt/deepseek-harness-voice-hub/hub-server
Environment="ROLE=hub"
Environment="HOST=0.0.0.0"
Environment="PORT=19541"
Environment="DEVICE_NAME=Home-Center-Hub"
Environment="REMOTE_PIN=123456"
Environment="CLUSTER_TOKEN=replace_with_32_byte_random_hex_secret"
ExecStart=/usr/bin/node /opt/deepseek-harness-voice-hub/hub-server/server.mjs
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
```

### 6.3 分步实施路线（最快一个周末跑通）

1. **Step 1（跑通单端口 Hub + 手机语音 UI，约 2 小时）**：先搭好 `hub-server/server.mjs` 的 `0x16` 单端口 TLS 分流、自签 SAN 证书生成、6 位 PIN 鉴权和 `public/` 下的语音输入框，用手机连上 `https://<hub-ip>:19541` 验证麦克风录音转文字与主屏幕 PWA 安装。
2. **Step 2（跑通本机 Agent 双通道读写，约 2 小时）**：在开发机写好 `agent-server.mjs`，先实现 `.jsonl` 会话目录只读解析（立刻就能在手机上看到本机所有真实历史对话！），再对接本地 DeepSeek Harness 的无焦点新建/追加会话接口与剪贴板回退。
3. **Step 3（接通推拉一体心跳与单向隧道，约 1.5 小时）**：打通 `POST /api/register-node` 的 `sessions` 快照上报与 `pendingCommands` / `commandResults` 闭环，在公司电脑上配好 `cluster-config.json` 运行 `go-online.mjs`，验证跨网秒级会话展示与远程派发。
4. **Step 4（挂载生命周期 Hooks 点亮实时徽章，约 1 小时）**：把 `hooks/push-event.mjs` 挂入 DeepSeek Harness 的 `hooks.json`，触发一次多步工具调用，在手机上看着卡片徽章从 `🧠 思考中` 实时跳变为 `🛠️ 执行 bash` 再到 `✅ 任务完成`。

---

## 7. 上线前终极避坑自检清单（Checklist）

在把插件打包分发到主力机与公司办公机之前，逐项对照以下清单核验：

- [ ] **网络免杀软检查**：代码中是否**完全不含** `/24` 循环网段扫描、`nmap`/`arp` 调用、`schtasks`、注册表启动项写入或 `.vbs`/`.bat` 隐藏脚本？
- [ ] **代理绕过检查**：Node.js 探针与 Hub 之间的内网/隧道 HTTP(S) 请求是否使用了原生 `http.request` / `https.request`（避免受开发机全局 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量干扰导致内网 IP 走代理失败），且对集群内部自签 TLS 配置了 `rejectUnauthorized: false`？
- [ ] **Hook 绝对静默检查**：把本地探针强行杀掉（`127.0.0.1:19541` 拒绝连接）后，在 DeepSeek Harness 中正常对话和调工具，确认延迟增加 `< 50ms`、无任何报错弹窗、`push-event.mjs` 退出码恒为 `0` 且 `stdout` 严格为 `{}`？
- [ ] **单端口跳转检查**：在手机浏览器手动输入明文 `http://<hub-ip>:19541` 时，是否自动 `301` 跳转到同端口 `https://<hub-ip>:19541`，且麦克风按钮或手机输入法语音听写均可正常录入文字？
- [ ] **Service Worker 缓存隔离检查**：PWA 的 `sw.js` 是否已明确跳过所有 `/api/` 路径（且 API 响应头均带 `Cache-Control: no-store`），防止手机锁屏唤醒后读到陈旧的会话状态？
- [ ] **五重安全基线检查**：
  - [ ] 不带 `X-Remote-Pin` 请求 `/api/sessions` 是否返回 `401`？URL 拼接 `?pin=xxxxxx` 是否同样被拒绝（`401`）？
  - [ ] 连续输错 10 次 PIN 是否触发 `429 Too Many Requests` 锁定？
  - [ ] 伪造 `Origin: https://evil.example.com` 请求任意 `/api/*`（包括发往 `127.0.0.1:19541/api/hook-event`）是否直接被 `403` 拦截？
  - [ ] 请求 `/api/sessions/..%2F..%2Fetc%2Fpasswd` 是否直接返回 `400 Bad Request`？
