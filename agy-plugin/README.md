# 全息桌宠与多端手机语音中枢桥接插件（`kemi-holo-bridge` v2.3 纯中文版）

轻量、零外部依赖的 Antigravity 纯中文插件，提供 **`Antigravity <-> 手机/网页语音多端会话中枢 <-> KemiHolo 全息桌宠`** 三端实时联动能力；在未配备裸眼 3D 显示器或未运行 `KemiHolo.exe` 的机器上，自动以 **100% 纯语音中枢模式**运行。

- **自定义中枢地址与 PIN 密钥**：默认初始 PIN 为 `123456`，支持在 `KemiHolo` 控制台或网页端随时修改为 **4~64 位英文大小写 + 数字 + 符号**（自动同步至 `~/.gemini/kemi-cluster.json`）
- **零第三方依赖**：纯 Node.js 原生 ESM 实现（支持 Node.js v18+ / v22+）
- **100% 火绒安全友好**：纯出向 HTTPS 心跳与独立后台守护，零计划任务（`schtasks`）、零注册表修改、零 `.vbs` 脚本、零局域网网段端口扫描
- **单向 NAT / 办公隧道穿透就绪**：内置节点代理采用「心跳携带会话快照推送 + 每 4 秒拉取待执行远程指令」机制，办公网单向隧道设备同样实时双向对话

## 目录结构

```text
AGY-Holo-Hub-Plugin/
├── install-plugin.ps1                             # Windows PowerShell 一键安装 / 卸载脚本
├── install-plugin.sh                              # macOS / Linux POSIX sh 一键安装 / 卸载脚本
├── README.md                                      # 插件说明文档
└── kemi-holo-bridge/                              # Antigravity 插件主体目录
    ├── plugin.json                                # 插件清单（全息桌宠与语音中枢桥接）
    ├── hooks.json                                 # 生命周期钩子配置
    ├── mcp_config.json                            # Stdio MCP 服务配置
    ├── assets/logo.svg                            # 插件图标
    ├── hooks/push-event.mjs                       # 双目标生命周期状态推送器（19540 + 19541，350ms 超时静默放行）
    ├── mcp/server.mjs                             # JSON-RPC 2.0 MCP 服务（4 个纯中文工具）
    └── skills/上线/
        ├── SKILL.md                               # /上线 纯中文斜杠命令技能
        └── scripts/
            ├── cluster-config.json                # 语音中枢默认连接配置模板
            ├── go-online.mjs                      # 自包含一键上线启动器（任意工作区可用）
            └── server.mjs                         # 自包含火绒安全友好本地节点代理
```

## 快速安装（任意设备）

### Windows（PowerShell）
```powershell
powershell -ExecutionPolicy Bypass -File .\install-plugin.ps1 -GoOnline
```
*（若仅安装文件暂不启动后台代理，去掉 `-GoOnline` 参数即可。）*

### macOS / Linux
```bash
sh ./install-plugin.sh --go-online
```

默认安装至 `~/.gemini/config/plugins/kemi-holo-bridge`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\kemi-holo-bridge`），Antigravity 会在所有工作区自动发现并加载。

## 配置远端中枢与自定义 PIN

插件优先读取 `~/.gemini/kemi-cluster.json`（与 `KemiHolo.exe` 桌面端自动实时共享）：

```json
{
  "hubUrl": "https://<your-hub-host>:19541",
  "pin": "123456"
}
```

## 核心功能

1. **`/上线` 纯中文斜杠命令（`skills/上线/SKILL.md`）**
   - 在**任意** Antigravity 工作区输入 `/上线`（或触发词「上线」「连接语音中枢」「同步到手机端」），即可将本机上线至已配置的远端语音中枢（如 `https://<your-hub-host>:19541`），热同步当前 Language Server 会话凭据，并触发本地全息桌宠庆祝动作。
2. **双目标生命周期钩子（`hooks/push-event.mjs`）**
   - 并行推送 `SessionStart`、`PreInvocation`、`PreToolUse`、`PostToolUse` 与 `Stop` 事件（严格 `350ms` 超时保护，标准输出恒为 `{}`）：
     - `http://127.0.0.1:19541/api/hook-event` -> 在手机/网页中枢实时刷新细粒度执行徽标（`🧠 思考中`、`🛠️ 执行 <工具>`、`❓ 等待确认`、`✨ 已完成`）
     - `http://127.0.0.1:19540/event` -> 驱动本地 `KemiHolo.exe` 3D/2D 全息桌宠动作（未启动时 <5ms 静默跳过）
3. **MCP 工具集（`kemi-holo-bridge`）**
   - `agy_hub_status(goOnline?, includeInbox?)`：查询三端在线状态与远程语音收件箱，或一键上线
   - `set_kemi_state(state, message?, subagentCount?)`：设置桌宠状态并同步至手机中枢
   - `kemi_celebrate(message?)`：触发庆祝特效并标记任务完成
   - `kemi_alert(icon?, message?)`：触发等待输入（`?`）或异常告警（`!`）提醒

## 卸载插件

```powershell
powershell -ExecutionPolicy Bypass -File .\install-plugin.ps1 -Uninstall
```
macOS / Linux：
```bash
sh ./install-plugin.sh --uninstall
```
