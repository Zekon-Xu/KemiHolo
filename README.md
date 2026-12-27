# KemiHolo (哈基米全息桌宠)

[![Release](https://img.shields.io/badge/release-v1.0.0-38bdf8?style=flat-square)](https://github.com/Zekon-Xu/KemiHolo/releases/tag/v1.0.0)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64%20%7C%20WebGL2%20PWA-8b5cf6?style=flat-square)](https://github.com/Zekon-Xu/KemiHolo)
[![3D Display](https://img.shields.io/badge/3D%20Light--Field-Companion%201%20(OPC--0157--25)-14b8a6?style=flat-square)](./docs/companion1-render-spec.md)
[![Avatar Formats](https://img.shields.io/badge/models-PMX%20%2B%20VRM%20%2B%2060FPS%20VRMA-ec4899?style=flat-square)](https://github.com/Zekon-Xu/KemiHolo)
[![License](https://img.shields.io/badge/license-MIT-4ade80?style=flat-square)](./package.json)

**KemiHolo** 是一款专为 **OpenstageAI Companion 1 (`OPC-0157-25`) 裸眼 3D 光场显示器** 与 **常规 2D 高清桌面显示器** 双模自适应打造的全息 AI 桌宠与 **Antigravity (AGY) 多端手机语音遥控 & 实时会话中枢**。

支持 **40 视点光场斜排交织裸眼 3D 全屏展柜** 与 **2D 桌面无边框透明悬浮手办小窗** 智能无感热切换，开箱内置 **流萤 3.0 (`流萤3.0.pmx`)** 高精角色模型与 60FPS `.vrma` 光学动捕动作库，统一支持 **PMX / VRM** 模型上传与角标切换、**当前响应项目活跃 Subagents 实时自动统计**、20Hz–20kHz 系统内录激光频谱、开机自启、自动识别本机官方 `Antigravity.exe` 一键唤起，以及单端口 HTTPS/HTTP 手机/网页多端语音遥控中枢。

---

## 🏗️ 三端实时联动架构

```mermaid
flowchart LR
  subgraph PC["💻 本地开发机 / 多工作站节点"]
    AGY["🚀 Antigravity IDE / LS"]
    PLG["⚡ kemi-holo-bridge 插件<br/>(Hooks · MCP · /上线)"]
    HOLO["💎 KemiHolo.exe 桌面端<br/>(Companion 1 裸眼3D / 2D手办小窗)"]
    CFG["🔐 ~/.gemini/kemi-cluster.json<br/>(共享 Hub URL & 自定义 PIN)"]
    AGY <-->|"ListConversations<br/>实时统计活跃 Subagents"| HOLO
    AGY -->|"350ms 静默 Hook"| PLG
    PLG -->|"127.0.0.1:19540"| HOLO
    HOLO <--> CFG
    PLG <--> CFG
  end

  subgraph HUB["🌐 远端语音中枢 (mobile-remote / Linux / NAS)"]
    SRV["🛡️ 单端口 0x16 HTTPS+HTTP 分流服务<br/>(默认端口 19541 · hub-auth.json)"]
  end

  subgraph MOBILE["📱 手机 PWA / 异地浏览器"]
    WEB["✨ WebGL2 3D 全息舞台<br/>(实时额度 · 多端会话追问 · 语音派单 · PMX/VRM切换)"]
  end

  PLG <-->|"出向心跳同步会话 & 拉取指令<br/>(单向 NAT / 办公网穿透就绪)"| SRV
  HOLO <-->|"跨设备会话查看 & 一键改 PIN"| SRV
  WEB <-->|"X-Remote-Pin (英文+数字+符号)"| SRV
```

---

## ✨ 核心功能亮点

### 1. 裸眼 3D 光场展柜 & 2D 桌面悬浮手办双模自适应
- **Companion 1 (`OPC-0157-25`) 40 视点裸眼 3D 模式**：自动发现 OpenstageAI / CubeVi 硬件光学标定参数（`pitch`、`slope`、`center`），通过 WebGL2 多视点 Quilt 渲染与子像素斜排交织着色器（Subpixel Lenticular Swizzle），呈现立体全息透视展柜（Diorama Box）与破屏悬浮特效；全屏展柜模式下自动防误触锁定（屏蔽点击消散与浮层弹出）。
- **2D 高清桌面悬浮小窗模式**：未连接裸眼 3D 屏或热拔出时，自动切换为无边框高帧率 2D 桌面手办小窗；支持小/中/大预设尺寸及**鼠标拖拽任意自定义宽高（自动对齐高分屏物理像素网格，跨重启零漂移记忆）**。
- **二次元柔光摄影棚渲染管线**：内置球面面部法线平滑（彻底消除二次元角色鼻梁折痕黑影）、暖蜜桃肤色 SSS 阶调贴图与 5 通道全方位摄影棚灯光工作台（星铁手办柔光 / 蜜桃暖肤 / 冷暖摄影棚 / 深空轮廓光）。

### 2. 统一 PMX / VRM 角色模型切换库（支持自定义上传 + 醒目格式角标）
- **唯一默认内置精模**：仓库仅内置 **`流萤 3.0 (流萤3.0.pmx)`** 作为唯一默认高精模，配套 15 组 60FPS `.vrma` 光学动捕动作库与 `.vmd` 兼容支持。
- **桌面端与网页端统一支持上传 `.pmx` / `.vrm` 模型**：
  - 在桌面控制台或手机/网页设置抽屉中点击 **`📂 上传 / 导入模型 (.pmx / .vrm)`**，即可导入任意 MMD `.pmx` 或 VRM 0.0/1.0 `.vrm` 模型（桌面端亦兼容 `.glb` / `.gltf`）；
  - 所有导入模型统一展示在同一角色切换页面，右上角带有高辨识度 **`PMX`（蓝紫流光角标）** 与 **`VRM`（青粉流光角标）**，自动持久化记忆并完整支持 60FPS VRMA 动作、眼神头部跟随与荧光粒子消散特效。

### 3. 当前响应项目活跃 Subagents 实时同步统计
- **零固定假数据**：废除手动设定固定 Subagents 数量输入框，直接与本地 Antigravity Language Server (`ConversationService/ListConversations` `parentConversationId` 树) + 生命周期 Hook 实时对账；
- **动态环绕星灵与 `×N` 全息徽章**：精准统计**当前正在响应项目**中处于 `RUN_STATE_RUNNING` 的子智能体（Subagents / Swarm Workers）实时总数（`0 ~ 12+`），3D 舞台环绕星灵数量、侧翼全息 `×N` 徽章、控制台实时计数胶囊与手机网页端 `🐝 N 个子代理协作` 状态徽标毫秒级同步增减，全部子代理结束时自动平稳回落待机。

### 4. 128 段 20Hz–20kHz 系统声卡内录激光频谱 & 实时音乐胶囊
- 零延迟捕获 Windows 默认播放声卡 Loopback 音频流，驱动舞台背墙 128 段对数分布全息激光频谱与底部实时播放曲目胶囊（支持网易云音乐、QQ 音乐、Spotify 等媒体会话识别）。

### 5. Antigravity (AGY) 一键唤起、实时额度看板与 `/上线` 纯中文插件
- **跨盘自动发现官方原生 `Antigravity.exe`**：自动扫描运行进程、注册表、标准目录与所有固定磁盘定位官方原生 `Antigravity.exe`（支持控制台下拉切换或手动指定 `.exe`），悬浮窗顶栏、系统托盘与控制台均提供 **`🚀 启动 / 唤起 Antigravity`** 按钮，并支持 **`🚀 开机自动启动 KemiHolo`**。
- **实时用量看板与跨端对话**：单击角色舞台即可展开 AGY `Gemini` 与 `Claude / GPT` 周线（Weekly）+ 5 小时线（5h）剩余额度条、开启角色卡快问小窗（集成 `Win+H` 语音输入）或在任意多设备历史会话内直接追问。
- **`kemi-holo-bridge` 纯中文插件**：零外部依赖、100% 火绒/EDR 安全友好（零网段端口扫描、零计划任务、零 VBS 脚本），任意工作区输入 **`/上线`** 秒级连接远端中枢。

### 6. 自定义高强度 PIN 密钥（英文大小写 + 数字 + 符号）与单端口 HTTPS 语音中枢
- **单端口 `0x16` TLS/HTTP 首字节智能分流**：在单一端口（默认 `19541`）同时处理 HTTPS 与 HTTP（明文 HTTP 访问网页自动 `301` 跳转至同端口 HTTPS，原生解锁 iOS Safari / Android Chrome 网页麦克风）。
- **开箱默认 PIN 与一键双端改密**：
  - 开源模板提供开箱即用默认初始 PIN **`123456`**；
  - 支持在 **桌面控制台（「🌐 远端语音中枢与自定义 PIN 密钥」）** 或 **网页端设置抽屉（「🔐 修改中枢 PIN 密钥」）** 一键修改为 **4~64 位英文大小写 + 数字 + 可见符号**（如 `Kemi@2026#Holo!`）；
  - 修改后自动同步更新远端服务器 `hub-auth.json`（`0600` 权限）、本机配置与 `~/.gemini/kemi-cluster.json`，AGY `/上线` 插件无需重启即刻生效。

---

## 📦 Release 发行包快速上手

前往 [**GitHub Releases (v1.0.0)**](https://github.com/Zekon-Xu/KemiHolo/releases/tag/v1.0.0) 下载开箱即用发行件：

| 发行文件 | 说明 |
| :--- | :--- |
| **`KemiHolo-1.0.0-portable.exe`** | Windows 免安装单文件便携版全息桌宠与控制台（双击即运行，托盘常驻） |
| **`AGY-Holo-Hub-Plugin.zip`** | Antigravity 纯中文桥接插件包（含生命周期 Hooks、MCP 服务与 `/上线` 斜杠技能） |
| **`KemiHolo-Web-Hub-v1.0.0.zip`** | 网页端 WebGL2 3D 全息语音中枢独立一键部署包（内置流萤 3.0 PMX + 15 组 60FPS VRMA 动捕 + Windows/Linux/Docker 一键脚本，零 npm 依赖） |

安装 AGY 插件（二选一）：
1. 打开 `KemiHolo-1.0.0-portable.exe` 控制台 -> 点击 **「🚀 一键安装 AGY 插件」**；
2. 或解压 `AGY-Holo-Hub-Plugin.zip` 后执行：
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-plugin.ps1
   ```

### 🔗 三种灵活部署拓扑（按需任选 · 互相解耦又无缝协同）

1. **模式 A · 纯桌面端直连 (`AGY 客户端 ↔ KemiHolo.exe`)**：无需部署任何远端服务器（0 远端请求），本机安装 `KemiHolo` 与 `AGY 插件` 即可享受裸眼 3D / 2D 手办伴侣、实时活跃 Subagents 星灵环绕、剩余额度看板与快问语音对话。
2. **模式 B · 纯网页中枢直连 (`AGY 客户端 ↔ WebGL2 3D 网页中枢`)**：无需打开桌面端 `.exe`（例如无显卡办公机、远程开发机或 Mac/Linux 节点），任意电脑 AGY 输入 **`/上线`** 即可接入网页中枢，在手机 PWA 或浏览器享受完整 3D 流萤舞台、多设备会话监控与语音派单。
3. **模式 C · 三端全联动 (`AGY 客户端 ↔ KemiHolo.exe ↔ WebGL2 3D 网页中枢`)**：三者同时启用时，AGY 同时与本机桌面端及远端网页中枢保持稳定双向连接；**桌面端控制台还支持实时联动控制网页端**（一键测试/打开网页中枢、一键将本机 AGY 上线、调整桌面灯光/频谱/背景/粒子拖尾时自动同步到网页端舞台，以及一键将桌面当前 3D 角色同步至网页端）。

---

## 🌐 网页端 3D 全息语音中枢 · 一键本地部署指南

[`mobile-remote/`](./mobile-remote/README.md) 采用 **100% 零外部 npm 依赖**纯原生 Node.js 架构，开箱内置 **流萤 3.0 (`.pmx`)** 与 **15 组 60FPS `.vrma` / `.vmd` 动作库**，单一端口 `19541` 自动完成 HTTPS/HTTP 智能分流（默认初始 PIN：**`123456`**，网页与桌面端均可一键热修改并持久化于 `data/hub-auth.json`）。

### 方式一：Linux / Debian / Ubuntu 一行命令自动部署（`systemd` 开机自启 · 推荐）

在任意 Debian / Ubuntu / Rocky / CentOS 服务器或迷你主机终端执行以下**一行命令**（自动检测并安装 Node.js 20 LTS 与 OpenSSL、自动拉取最新 Release 独立包、注册 `kemi-holo-hub.service` 开机自启并保留 `/opt/kemi-holo-hub/data` 持久化数据）：

```bash
curl -fsSL https://raw.githubusercontent.com/Zekon-Xu/KemiHolo/main/mobile-remote/deploy-linux-hub.sh | sudo bash
```

> 支持自定义端口、初始 PIN 或安装目录：
> ```bash
> curl -fsSL https://raw.githubusercontent.com/Zekon-Xu/KemiHolo/main/mobile-remote/deploy-linux-hub.sh | sudo bash -s -- --port 19541 --pin 123456 --dir /opt/kemi-holo-hub
> ```
> 若已离线下载并解压 `KemiHolo-Web-Hub-v1.0.0.zip`，也可直接进入解压目录执行 `sudo bash deploy-linux-hub.sh`（自动离线复制，无需重复下载）。

### 方式二：Windows 免安装压缩包双击一键启动

1. 确保电脑已安装 [Node.js 18+ (推荐 22 LTS)](https://nodejs.org/)；
2. 下载并解压 Release 中的 [**`KemiHolo-Web-Hub-v1.0.0.zip`**](https://github.com/Zekon-Xu/KemiHolo/releases/download/v1.0.0/KemiHolo-Web-Hub-v1.0.0.zip)；
3. 直接双击运行文件夹内的 **`一键启动网页中枢.bat`** —— 自动生成自签 HTTPS 证书、创建 `data/` 持久化目录、打印所有局域网手机访问地址 `https://<LAN-IP>:19541` 并自动在浏览器打开 3D 舞台！

### 方式三：群晖 Synology / 飞牛 fnOS / Unraid / Docker 一键部署

解压 `KemiHolo-Web-Hub-v1.0.0.zip`（或进入仓库 `mobile-remote/` 目录），一行命令后台常驻启动：

```bash
cd mobile-remote   # 若使用独立压缩包则为 cd KemiHolo-Web-Hub-v1.0.0
docker compose up -d
```

- 容器内持久化卷自动映射至当前目录 `./data:/app/data`（自定义 PIN `hub-auth.json`、上传的 `.pmx`/`.vrm` 模型、自定义壁纸与 HTTPS 证书重启/升级永不丢失）。

### 📱 手机接入与三端联动步骤

1. **手机或浏览器访问**：打开终端输出的 `https://<中枢局域网IP>:19541`（首次自签证书点「高级 -> 继续前往」，可添加到手机主屏幕作为全屏 PWA 使用），输入初始默认 PIN **`123456`** 解锁 3D 舞台；
2. **桌面端联动绑定与一键改 PIN**：打开 `KemiHolo` 控制台 -> **「🌐 远端语音中枢与三端联动配置」**：
   - 在「远端中枢地址」填入 `https://<中枢局域网IP>:19541`，输入「当前连接 PIN 密钥」并点击 **「💾 保存本机连接配置」**；
   - 如需升级专属强口令，在下方「修改远端服务器新 PIN」输入 **4~64 位英文+数字+符号密钥**，点击 **「🔐 一键修改服务器与本机 PIN」** 即可同时更新服务器、本机桌宠与 AGY 插件；
   - 开启 **「🔗 调整桌面灯光 / 频谱 / 背景 / 拖尾时自动同步联动网页端舞台」** 或点击 **「🎭 将当前角色同步至网页端」**，即可直接从桌面端实时遥控网页端 3D 舞台效果！
3. **多设备 AGY 一键上线**：点击桌面控制台 **「⚡ 一键将本机 AGY 上线至网页中枢」**，或在任意电脑的 Antigravity 对话框输入 **`/上线`**，即可在手机与网页端实时监控多台电脑会话、活跃 Subagents 进度并随时语音派单。

---

## 🛠️ 从源码开发与构建

环境要求：**Node.js 20+**（推荐 Node.js 22 LTS）、Windows 10/11 x64（打包 Windows `.exe`）。

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/Zekon-Xu/KemiHolo.git
cd KemiHolo
npm install

# 2. 编译 Electron 主进程与桌面渲染包 (TypeScript + Vite)
npm run build

# 3. 本地启动运行
npm start

# 4. 重新打包网页端 WebGL2 3D 全息舞台 Bundle (修改了 src/holo 或 mobile-remote/src-web3d 时执行)
npx vite build --config mobile-remote/vite.web.config.ts

# 5. 构建 Windows 免安装版与单文件 Portable .exe (输出至 release/)
npm run package:win
```

---

## 📂 目录结构与技术文档

```text
KemiHolo/
├── electron/                  # Electron 主进程、Companion 1 识别与硬件标定、活跃 Subagents 实时对账、本地服务与托盘
├── src/
│   ├── shared/protocol.ts     # 跨进程状态协议、设置项与 IPC 类型契约
│   ├── holo/                  # Three.js 40视点光场交织渲染器、PMX/VRM 加载器、60FPS VRMA 动捕、视线跟随与粒子消散
│   └── control/               # 全息控制台 UI（多屏切换、5通道灯光、统一 PMX/VRM 角色库、自定义 PIN 中枢管理）
├── public/
│   ├── animations/            # 内置 60FPS .vrma 动捕动作库与 .vmd 演出动作
│   └── models/                # 唯一默认内置精模「流萤 3.0」(default-firefly-pmx)
├── agy-plugin/                # Antigravity 纯中文桥接插件源码与安装脚本 (kemi-holo-bridge)
├── mobile-remote/             # 零依赖单端口 HTTPS/HTTP 手机 PWA 语音中枢 + WebGL2 3D 全息舞台
└── docs/
    ├── companion1-render-spec.md                # Companion 1 (OPC-0157-25) 40视点光场渲染技术规范
    └── DeepSeek-Harness-语音遥控插件设计方案.md  # 单端口 TLS 分流、单向 NAT 心跳穿透与安全鉴权架构设计
```

## 📄 License

[MIT License](./package.json)
