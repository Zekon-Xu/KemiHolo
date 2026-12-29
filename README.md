# KemiHolo (哈基米全息桌宠 · 六端全场景生态)

[![Release](https://img.shields.io/badge/release-v1.0.0-38bdf8?style=flat-square)](https://github.com/Zekon-Xu/KemiHolo/releases/tag/v1.0.0)
[![Ecosystem](https://img.shields.io/badge/6--Surface-Windows%203D%2F2D%20%7C%20AGY%20Plugin%20%7C%20Web%20Hub%20%7C%20Android%20%7C%20Android%20TV%20%7C%20Xiaomi%20Vela-8b5cf6?style=flat-square)](https://github.com/Zekon-Xu/KemiHolo/releases/tag/v1.0.0)
[![3D Display](https://img.shields.io/badge/3D%20Light--Field-Companion%201%20(OPC--0157--25)-14b8a6?style=flat-square)](./docs/companion1-render-spec.md)
[![Avatar Formats](https://img.shields.io/badge/models-PMX%20%2B%20VRM%20%2B%2060FPS%20VRMA-ec4899?style=flat-square)](https://github.com/Zekon-Xu/KemiHolo)
[![License](https://img.shields.io/badge/license-MIT-4ade80?style=flat-square)](./package.json)

**KemiHolo** 是一套围绕 **OpenstageAI Companion 1 (`OPC-0157-25`) 裸眼 3D 光场显示器** 与 **Antigravity (AGY) 多工作站智能体集群** 打造的 **六端全场景全息 AI 桌宠、语音遥控与可穿戴/大屏协同中枢**。

生态覆盖 **Windows 裸眼 3D/2D 桌面端**、**AGY 纯中文桥接插件**、**24/7 WebGL2 网页中枢**、**Android 手机端满血版 APK**、**REDMI TV / Android TV 4K 大屏版 APK** 与 **小米手环 9 Pro 极轻 Vela 快应用 RPK** 六大终端：开箱内置 **流萤 3.0 (`流萤3.0.pmx`)** 高精角色模型与 15 组 60FPS `.vrma` 光学动捕动作库，支持 **所有正在运行会话的活跃 Subagents 自动实时汇总**、20Hz–20kHz 128 段系统内录激光频谱、单端口 HTTPS/HTTP 智能分流与单向 NAT 穿透语音派单。

---

## 🏗️ 六端全场景实时协同架构

```mermaid
flowchart LR
  subgraph PC["💻 1-2. 开发机 / 多工作站节点"]
    AGY["🚀 Antigravity IDE / CLI LS"]
    PLG["⚡ 2. kemi-holo-bridge 纯中文插件<br/>(Hooks · MCP · /上线)"]
    HOLO["💎 1. KemiHolo.exe 桌面端<br/>(Companion 1 裸眼3D / 2D手办小窗)"]
    CFG["🔐 ~/.gemini/kemi-cluster.json<br/>(共享中枢地址 & 自定义 PIN)"]
    AGY <-->|"ListConversations 多会话树<br/>实时汇总全部活跃 Subagents"| HOLO
    AGY -->|"350ms 静默 Hook"| PLG
    PLG -->|"127.0.0.1:19540"| HOLO
    HOLO <--> CFG
    PLG <--> CFG
  end

  subgraph HUB["🌐 3. 24/7 WebGL2 网页中枢 (mobile-remote)"]
    SRV["🛡️ 单端口 0x16 HTTPS+HTTP 分流服务<br/>(端口 19541 · <4KB 穿戴快同步 API)"]
    WEB["✨ WebGL2 3D 全息浏览器 / PWA 舞台"]
    SRV <--> WEB
  end

  subgraph CLIENTS["📱📺⌚ 4-6. 移动 · 4K 电视 · 腕上穿戴生态"]
    APK_M["📱 4. Android 手机端满血版 APK<br/>(离线3D包 · 128段内录FFT · Vela 网关)"]
    APK_TV["📺 5. REDMI TV / Android TV 4K 大屏版 APK<br/>(蓝牙遥控器近场语音直输 · D-Pad 分屏 HUD)"]
    RPK["⌚ 6. 小米手环 9 Pro 极简额度版 / 手表完全体 RPK<br/>(18KB 单页零卡顿 · 零乱码 · 与小米运动健康官方共存)"]
    APK_M <-->|"小米运动健康 XMS 官方共存通道<br/>同源 RSA-2048 证书鉴权"| RPK
  end

  PLG <-->|"出向心跳同步会话 & 拉取指令<br/>(单向 NAT / 办公网穿透就绪)"| SRV
  HOLO <-->|"舞台光影/角色同步 & 一键改 PIN"| SRV
  SRV <-->|"X-Remote-Pin + 自签 TLS TOFU"| APK_M
  SRV <-->|"X-Remote-Pin + 自签 TLS TOFU"| APK_TV
```

---

## 🌟 六大终端全景矩阵

### 1. 💻 Windows 裸眼 3D / 2D 桌面端 (`KemiHolo-1.0.0-portable.exe`)
- **Companion 1 (`OPC-0157-25`) 40 视点裸眼 3D & 2D 悬浮手办双模热切换**：自动发现硬件光学标定参数（`pitch`、`slope`、`center`），呈现 WebGL2 多视点 Quilt 子像素斜排交织全息展柜；未接 3D 屏或热拔出时无感切回无边框高刷 2D 悬浮手办小窗（支持预设与任意鼠标拖拽缩放，跨重启物理像素对齐记忆）。
- **二次元柔光摄影棚与统一 PMX / VRM 角色库**：内置球面面部法线平滑、暖蜜桃 SSS 阶调与 5 通道摄影棚灯光；开箱内置唯一默认精模 **流萤 3.0 (`流萤3.0.pmx`)**，支持一键上传导入 `.pmx` / `.vrm`（带蓝紫 `PMX` / 青粉 `VRM` 角标）。
- **所有运行会话活跃 Subagents 实时汇总 & 单次提示音防抖**：并行扫描所有正在运行会话的 `parentConversationId` 子代理树（含后台长耗时构建任务等待中的 Subagents），毫秒级驱动环绕星灵与 `×N` 徽章；针对 `ask_question` 提问内置粘性 `waiting_input` 守护与音效冷却，确保每次提问仅清脆提示一次。
- **128 段 20Hz–20kHz 系统内录激光频谱 & 一键唤起 AGY**：实时捕获 Windows WASAPI Loopback 音频驱动背墙 128 段激光频谱与媒体曲目胶囊；跨盘自动定位官方原生 `Antigravity.exe` 一键唤起，支持额度看板与 `Win+H` 语音快问。

### 2. ⚡ AGY 纯中文桥接插件 (`AGY-Holo-Hub-Plugin.zip` · `kemi-holo-bridge`)
- **零外部依赖 · 100% 火绒/EDR 安全友好**：纯原生 Node.js `.mjs` 实现（零网段扫描、零计划任务、零 VBS 脚本），集成生命周期 Hooks、MCP 工具与 **`/上线`** 斜杠技能。
- **单向 NAT / 办公网出向穿透**：开发机只需能出向访问远端中枢 `19541` 端口，输入 `/上线` 即可双向同步所有会话树、后台构建型 Subagents 计数、模型额度与远程追问指令。

### 3. 🌐 24/7 WebGL2 网页中枢 (`KemiHolo-Web-Hub-v1.0.0.zip` · `mobile-remote/`)
- **零 npm 依赖 · 单端口 `0x16` HTTPS/HTTP 智能分流**：单一端口（默认 `19541`）自动识别 TLS 握手与明文 HTTP（浏览器明文访问自动 `301` 升级同端口 HTTPS，解锁移动端网页麦克风）。
- **多机多会话 Subagents 全局汇总 & `< 4KB` 穿戴快同步接口**：汇总所有在线设备全部活跃会话的 Subagents 总数，并提供专为蓝牙穿戴与电视大屏优化的 `/api/wear/compact-snapshot`（严格 `< 4KB`）与 `/api/wear/thread` 毫秒级快照接口。
- **自定义高强度 PIN 一键双端热修改**：默认初始 PIN 为 **`123456`**，支持在桌面控制台或网页设置抽屉一键热修改为 4~64 位大小写字母+数字+符号强口令（`0600` 权限持久化于 `data/hub-auth.json`）。

### 4. 📱 Android 手机端满血版 (`KemiHolo-Mobile-1.0.0.apk` · [`android-clients/`](./android-clients/README.md))
- **内置双穿戴 `.rpk` 固件选择 + 一键取 Key 蓝牙直装 + 《小米运动健康》100% 官方共存**：APK 内同时内置同源签名的 **`KemiHolo-Band9Pro-1.0.0.rpk`（手环极简额度版 · `~18 KB` · 默认推荐）** 与 **`KemiHolo-Watch-Full-1.0.0.rpk`（智能手表完全体版 · `~57 KB`）**。**《小米运动健康》绝对无需卸载**——仅刷包这 2 秒临时借用蓝牙并在 `100%` 刷完后自动归还蓝牙，日常双向同步 100% 走《小米运动健康》官方 `XMS_WEARABLE_SERVICE` 共存通道（内置一键「授权并重连小米运动健康」）。
- **智能手表借麦语音提问 + 离线 WebGL2 3D 舞台 + 桌面支架 `👁️ 常亮` 时钟**：内置完整离线流萤 3.0 `.pmx` 与 15 组 60FPS `.vrma` 资产、自签局域网 TLS TOFU 直连与澎湃 OS 原生语音快问（同时支持智能手表完全体版借麦语音联动）。
- **Android 10+ 48kHz 8192-FFT 128 段系统内录频谱 & 状态震动提醒**：基于 `AudioPlaybackCaptureConfiguration` 零分配纯 Kotlin Radix-2 8192 点 FFT 驱动 20Hz–20kHz 128 段真音频律动，集成主会话完成/等待确认/报错腕上震动提醒。

### 5. 📺 REDMI TV / Android TV 4K 大屏版 (`KemiHolo-TV-1.0.0.apk` · [`android-clients/`](./android-clients/README.md))
- **32/64 位全架构通用兼容 (`minSdk 26`)**：纯通用 DEX 零 ABI 壁垒，完美适配 **REDMI TV X 65 2026**（32 位澎湃 OS TV `armeabi-v7a`）及各类 64 位 Android TV / 电视盒子，内置 `LEANBACK_LAUNCHER` 高清横幅。
- **零 Root 蓝牙语音遥控器近场语音直输 + 3 米高对比 D-Pad 分屏 HUD**：底部原生输入框自动获焦承接电视遥控器语音键输入法听写，按一次遥控器 **`OK` 键**即刻发送（可选 `1.5s` 自动发送）+ `/` 快捷指令胶囊；右侧 3 米视距青色焦点光晕卡片支持多设备会话切换、`5h/周` 额度监控、归档恢复与两步防误触删除。

### 6. ⌚ 小米手环 9 Pro 单页极简额度版 & 智能手表完全体版 (`KemiHolo-Band9Pro-1.0.0.rpk` / `KemiHolo-Watch-Full-1.0.0.rpk`)
- **`~18 KB` 手环极简额度版 (`xiaomi-band-vela/` · Band 9 Pro 真机专属调优)**：专为手环小 MCU 与 LVGL 引擎打造**单页面零滚动（`448px < 480px`）、纯 `<div>` 确定性盒模型与超长续航无语音**极简架构，全量净除 Emoji 与生僻 Unicode 符号（真机 100% 零 `□` 豆腐块乱码）！一屏完整呈现实时时间 `HH:MM`、双源精准电量/日期（`NodeApi` 联动，零 `--%`）、`常亮:关/开`、**醒目会话运行状态大卡（含 `[设备] 活跃会话标题`）**，以及 **`Gemini` & `Claude` 的 `5h` / `周额度` 剩余百分比与双轨进度条**，底部配备一键 **`刷新状态与额度`**（`< 240B` 超薄报文秒回）。
- **`~59 KB` 智能手表完全体版 (`xiaomi-watch-vela-full/` · 未来换高性能智能手表可用)**：完整保留五页面腕上操控台（表盘看板、多设备会话列表、对话气泡预览、四档模型新开会话、腕上借麦语音面板），同样全量净除特殊符号确保零 `□` 乱码，与手机端 APK 共用同源 RSA-2048 签名证书。

---

## 📦 Release 六大发行包一览与快速安装

前往 [**GitHub Releases (v1.0.0)**](https://github.com/Zekon-Xu/KemiHolo/releases/tag/v1.0.0) 下载开箱即用发行件：

| 发行文件 | 适用平台 | 说明 |
| :--- | :--- | :--- |
| **`KemiHolo-1.0.0-portable.exe`** | Windows 10/11 x64 | 免安装单文件便携版裸眼 3D / 2D 全息桌宠与控制台（双击即运行，托盘常驻） |
| **`AGY-Holo-Hub-Plugin.zip`** | Windows / macOS / Linux | Antigravity 纯中文桥接插件包（含生命周期 Hooks、MCP 服务与 `/上线` 斜杠技能） |
| **`KemiHolo-Web-Hub-v1.0.0.zip`** | Linux / Windows / Docker | 24/7 WebGL2 3D 全息语音中枢独立部署包（内置流萤 3.0 PMX + 15 组 60FPS VRMA + 一键脚本，零 npm 依赖） |
| **`KemiHolo-Mobile-1.0.0.apk`** | Android 10+ (`API 29+`) | 手机端满血版（同时内置手环极简版与手表完全体双 `.rpk` 一键直装 + 与《小米运动健康》官方共存网关 + 离线 3D 舞台 + 128 段内录频谱） |
| **`KemiHolo-TV-1.0.0.apk`** | Android TV 8.0+ (`API 26+`) | REDMI TV X 65 2026 / Android TV 4K 大屏版（蓝牙语音遥控器直输 + D-Pad 分屏 HUD，32/64 位通用） |
| **`KemiHolo-Band9Pro-1.0.0.rpk`** | 小米手环 9 Pro (Xiaomi Vela) | `~18 KB` 手环极简额度版（单页一屏完整呈现 · 零豆腐块乱码 · 醒目会话运行状态 + Gemini/Claude 额度 + 纯净长续航，已内置于手机 APK 默认项） |
| **`KemiHolo-Watch-Full-1.0.0.rpk`** | 小米 Vela 智能手表 | `~59 KB` 智能手表五页完全体版（完整会话列表/对话预览/快捷开单/腕上语音，零乱码，已内置于手机 APK 可随时切换刷入） |

### 快速接入指南
- **安装 AGY 插件（二选一）**：
  1. 打开 `KemiHolo-1.0.0-portable.exe` 控制台 -> 点击 **「🚀 一键安装 AGY 插件」**；
  2. 或解压 `AGY-Holo-Hub-Plugin.zip` 后运行 `powershell -ExecutionPolicy Bypass -File .\install-plugin.ps1`（macOS/Linux 运行 `bash ./install-plugin.sh`）。
- **Android 手机 + 小米手环 9 Pro 一键直装与配对**：详见 [`android-clients/README.md`](./android-clients/README.md) 与 [`xiaomi-band-vela/README.md`](./xiaomi-band-vela/README.md)（手机安装 `KemiHolo-Mobile-1.0.0.apk` 后，直接点击顶栏 **`⌚ 手环直装`** 即可在应用内一键拉取手环 `AuthKey` 并蓝牙直装内置的 `KemiHolo-Band9Pro-1.0.0.rpk`，无需电脑、无需 Root、无需 AstroBox！）。
- **REDMI TV X 65 / Android TV 安装**：U 盘或 `adb install -r KemiHolo-TV-1.0.0.apk` 安装后打开，按遥控器菜单键/`⚙ 中枢配置` 填入 `https://<中枢IP>:19541` 与 PIN；日常按住蓝牙遥控器**语音键**说话松手、再按 **`OK` 键**即可在客厅 4K 大屏直接向开发机派单。

---

## 🌐 网页端 3D 全息语音中枢 · 一键部署指南

[`mobile-remote/`](./mobile-remote/README.md) 采用 **100% 零外部 npm 依赖**纯原生 Node.js 架构，单一端口 `19541` 自动完成 HTTPS/HTTP 智能分流（默认初始 PIN：**`123456`**，支持桌面端与网页端一键热修改）。

### 方式一：Linux / Debian / Ubuntu 一行命令自动部署（`systemd` 开机自启 · 推荐）

```bash
curl -fsSL https://raw.githubusercontent.com/Zekon-Xu/KemiHolo/main/mobile-remote/deploy-linux-hub.sh | sudo bash
```

> 支持自定义端口、初始 PIN 或安装目录：
> ```bash
> curl -fsSL https://raw.githubusercontent.com/Zekon-Xu/KemiHolo/main/mobile-remote/deploy-linux-hub.sh | sudo bash -s -- --port 19541 --pin 123456 --dir /opt/kemi-holo-hub
> ```

### 方式二：Windows 免安装压缩包双击一键启动

1. 安装 [Node.js 18+ (推荐 22 LTS)](https://nodejs.org/)；
2. 解压 [**`KemiHolo-Web-Hub-v1.0.0.zip`**](https://github.com/Zekon-Xu/KemiHolo/releases/download/v1.0.0/KemiHolo-Web-Hub-v1.0.0.zip)，双击 **`一键启动网页中枢.bat`** 即可自动生成自签 HTTPS 证书并打开 3D 舞台。

### 方式三：群晖 Synology / 飞牛 fnOS / Unraid / Docker 一键部署

```bash
cd mobile-remote   # 若使用独立压缩包则为 cd KemiHolo-Web-Hub-v1.0.0
docker compose up -d
```

---

## 🛠️ 从源码开发与全端构建

```bash
# 1. 安装根目录依赖并构建 Windows 桌面端 (TypeScript + Vite + Electron Builder)
npm install
npm run typecheck
npm run build
npm run package:win          # 输出 release/KemiHolo-1.0.0-portable.exe

# 2. 重新打包网页端 WebGL2 3D 全息舞台 Bundle
npm run build:web3d

# 3. 构建 Android 手机版与 Android TV 4K 大屏版 APK (详见 android-clients/README.md)
cd android-clients
./gradlew.bat assembleRelease

# 4. 构建小米手环 9 Pro Vela 快应用 RPK (详见 xiaomi-band-vela/README.md)
cd ../xiaomi-band-vela
npm install
npx aiot release
```

---

## 📂 目录结构与技术文档

```text
KemiHolo/
├── electron/                  # Electron 主进程、Companion 1 硬件标定、多会话 Subagents 实时汇总、本地服务与托盘
├── src/
│   ├── shared/protocol.ts     # 跨进程状态协议、设置项与 IPC 类型契约
│   ├── holo/                  # Three.js 40视点光场交织渲染器、PMX/VRM 加载器、60FPS VRMA 动捕与 128 段内录频谱
│   └── control/               # 全息控制台 UI（多屏切换、5通道灯光、统一 PMX/VRM 角色库、自定义 PIN 中枢管理）
├── public/                    # 内置 60FPS .vrma / .vmd 动作库与唯一默认精模「流萤 3.0」
├── agy-plugin/                # Antigravity 纯中文桥接插件源码与跨平台安装脚本 (kemi-holo-bridge)
├── mobile-remote/             # 零依赖单端口 HTTPS/HTTP 24/7 WebGL2 网页中枢 + <4KB 穿戴快同步 API
├── android-clients/           # Kotlin 多模块 Android 手机满血版 (:mobile) 与 REDMI TV 4K 大屏版 (:tv) 工程
├── xiaomi-band-vela/          # 小米手环 9 Pro 单页极简额度版 Vela 快应用工程 (<20 DOM 节点 · ~18KB · 零乱码)
├── xiaomi-watch-vela-full/    # 小米 Vela 智能手表五页完全体快应用归档工程 (~57KB · 零乱码)
└── docs/
    ├── companion1-render-spec.md                # Companion 1 (OPC-0157-25) 40视点光场渲染技术规范
    └── DeepSeek-Harness-语音遥控插件设计方案.md  # 单端口 TLS 分流、单向 NAT 心跳穿透与安全鉴权架构设计
```

## 📄 License

[MIT License](./package.json)
