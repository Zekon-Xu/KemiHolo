---
name: 上线
description: >-
  将当前 Antigravity 终端上线至手机语音与多端会话中枢，并联动本地裸眼 3D / 2D 全息桌宠。触发词：上线、中枢上线、连接语音中枢、同步到手机端、查看远程连接状态。
---

# 上线

将当前 Antigravity 工作站从**任意工作区**一键上线至 **手机语音与多端会话中枢**（通过 `~/.gemini/kemi-cluster.json` 或 `KemiHolo` 控制台配置中枢地址与自定义 PIN 密钥），热同步当前活跃的 Language Server 会话凭据（支持手机端远程新建会话与当前对话内实时追问回复），并在本地 `KemiHolo.exe` 全息桌宠运行时触发联动庆祝动作。

全程采用纯 Node.js 出向 HTTPS 心跳与 Windows WMI 独立守护进程机制（脱离 `run_command` 临时作业对象，命令结束后节点依然常驻在线；零计划任务、零注册表改动、零 `.vbs` 脚本、零局域网端口扫描，对火绒等安全软件完全友好）。未安装或未启动 `KemiHolo.exe` 的设备会自动以**纯语音中枢模式**无感运行。

## 工作流

1. **执行一键上线启动器**：使用 `run_command` 运行本技能目录下的 [go-online.mjs](./scripts/go-online.mjs)（路径始终相对于本 `SKILL.md` 所在目录解析，即 `<本SKILL所在目录>/scripts/go-online.mjs`）：

   **Windows PowerShell**：
   ```powershell
   node "$env:USERPROFILE\.gemini\config\plugins\kemi-holo-bridge\skills\上线\scripts\go-online.mjs"
   ```

   **macOS / Linux**（若从自定义插件路径加载，请替换为 `<本SKILL所在目录>/scripts/go-online.mjs`）：
   ```bash
   node "$HOME/.gemini/config/plugins/kemi-holo-bridge/skills/上线/scripts/go-online.mjs"
   ```

2. **常驻守护兜底（仅当返回的 `localAgent.running` 为 `false` 或当前环境限制了 WMI 时执行）**：
   通过 `run_command` 直接启动 [server.mjs](./scripts/server.mjs)，并显式传入 **`IsDaemon: true`** 与 `WaitMsBeforeAsync: 2000`，由 Antigravity 在后台持久托管本地节点代理：
   ```powershell
   node "$env:USERPROFILE\.gemini\config\plugins\kemi-holo-bridge\skills\上线\scripts\server.mjs" --daemon
   ```

3. **汇报上线状态摘要**：解析 `go-online.mjs` 输出的 JSON 结果，向用户简洁汇报以下三项核心状态：
   - **本机节点与会话凭据**：设备名称（`deviceName`）、本地代理（`http://127.0.0.1:19541`）常驻状态（`spawnMethod`）、Language Server 连接状态（`lsConnected`）以及当前已同步的活跃会话数（`activeSessionCount`）；
   - **远端手机语音中枢**：中枢注册结果（`remoteHub.registered`）及配置的访问地址（`remoteHub.url`），方便手机或异地桌面浏览器随时查看进度并进行语音/文字对话；
   - **本地全息桌宠**：`KemiHolo.exe`（`127.0.0.1:19540`）是否在线及是否已触发上线庆祝反馈（未启动时说明当前为纯语音中枢模式即可）。
