# KemiHolo WebGL2 3D 全息舞台 & 手机语音多端中枢 (`mobile-remote`)

**100% 零外部 npm 依赖**、**免 Google 登录**、**手机 PWA 与电脑桌面双端自适应**的 Antigravity (AGY) 语音派单 + 多设备会话与额度实时看板 + WebGL2 3D 全息舞台（开箱内置 **流萤 3.0 `.pmx`** 与 **15 组 60FPS `.vrma` / `.vmd` 光学动捕动作**，统一支持 **PMX / VRM** 模型上传与角标切换）+ `KemiHolo.exe` 桌面端三方实时联动中枢。

---

## 🌐 网页端 3D 全息语音中枢 · 一键本地部署指南

### 1️⃣ Linux / Debian / Ubuntu 一行命令自动部署（`systemd` 开机自启 · 推荐）

在任意 Debian / Ubuntu / Rocky / CentOS 服务器或迷你主机上直接执行：

```bash
curl -fsSL https://raw.githubusercontent.com/Zekon-Xu/KemiHolo/main/mobile-remote/deploy-linux-hub.sh | sudo bash
```

- **全自动环境就绪**：若系统未安装 Node.js 18+ 或 OpenSSL，脚本自动通过 NodeSource / 系统包管理器安装 Node.js 20 LTS 与所需工具；
- **离线/在线双模识别**：若在已解压的 `KemiHolo-Web-Hub-v1.0.0.zip` 或 `git clone` 目录内直接运行 `sudo bash deploy-linux-hub.sh`，脚本直接离线复制当前目录文件，无需联网下载；
- **升级零丢数据**：所有持久化数据（自定义 PIN `hub-auth.json`、网页上传的 `user-models/`、自定义壁纸 `wallpapers/`、自签证书 `certs/`）统一保存在 `/opt/kemi-holo-hub/data/`，重装或升级版本永久保留；
- **支持自定义参数与一键卸载**：
  ```bash
  # 自定义端口、初始 PIN 与安装路径
  curl -fsSL https://raw.githubusercontent.com/Zekon-Xu/KemiHolo/main/mobile-remote/deploy-linux-hub.sh | sudo bash -s -- --port 19541 --pin 123456 --dir /opt/kemi-holo-hub

  # 一键卸载服务（默认保留 data/ 数据目录）
  sudo bash /opt/kemi-holo-hub/deploy-linux-hub.sh --uninstall
  ```

### 2️⃣ Windows 免安装压缩包双击一键启动

1. 安装 [Node.js 18+ (推荐 22 LTS)](https://nodejs.org/)；
2. 下载并解压 GitHub Release 中的 **`KemiHolo-Web-Hub-v1.0.0.zip`**（或直接进入仓库 `mobile-remote\` 目录）；
3. 双击运行 **`一键启动网页中枢.bat`**！
   - 脚本自动启用 `ROLE=hub` 单端口 `0x16` HTTPS+HTTP 智能分流（默认端口 `19541`，即使电脑未安装 Git/OpenSSL 也会通过内置 `node:crypto` 自动签发局域网 SAN 证书）；
   - 终端清晰列出所有局域网访问地址 `https://<LAN-IP>:19541` 与当前生效 PIN，并自动在默认浏览器打开 `https://localhost:19541`。

### 3️⃣ 群晖 Synology / 飞牛 fnOS / Unraid / Docker 一键部署

在 `mobile-remote/`（或解压后的 `KemiHolo-Web-Hub-v1.0.0/`）目录下执行：

```bash
docker compose up -d
```

- 默认映射 `19541:19541` 单端口 HTTPS+HTTP 服务与 `./data:/app/data` 持久化目录；
- 如需自定义宿主机端口或初始 PIN：`PORT=19541 REMOTE_PIN=123456 docker compose up -d`。

---

## 🔑 唯一访问入口与安全鉴权

- **单端口统一地址**：`https://<your-hub-host>:19541`（单端口 `0x16` TLS/HTTP 首字节智能分流：浏览器即使输入 `http://<your-hub-host>:19541` 也会自动 `301` 跳转至同端口 `https://`，原生解锁 iOS Safari / Android Chrome 网页麦克风，无任何备用端口干扰）。
- **自定义高强度 PIN 密钥**：初始默认 PIN 为 **`123456`**，支持在网页端「👗 换角色/设置 -> 🔐 修改中枢 PIN 密钥」或桌面端 `KemiHolo` 控制台一键热修改为 **4~64 位英文大小写 + 数字 + 符号**（自动以 `0600` 权限持久化于 `data/hub-auth.json`）。

---

## 🔗 三种灵活联动拓扑 (`AGY Client <-> KemiHolo.exe <-> WebGL2 Holo Hub`)

- **只用网页版 (`AGY ↔ Web Hub`)**：无需安装桌面端 `.exe`，任意开发机在 Antigravity 对话框输入斜杠命令 **`/上线`**，即可将本机会话、实时额度与子智能体状态双向同步至网页中枢，手机随时语音派单。
- **只用桌面端 (`AGY ↔ KemiHolo.exe`)**：不配置远端中枢时 `0` 远端请求，本机桌面端与 AGY 直连稳定运行。
- **三端同时启用 (`AGY ↔ KemiHolo.exe ↔ Web Hub`)**：
  1. AGY 插件 Hook 同时向本机 `KemiHolo.exe` 与网页中枢推送细粒度生命周期状态（`🧠 思考规划中`、`🛠️ 执行工具`、`🐝 N 个子代理协作`、`❓ 等待确认`、`✨ 任务完成`）；
  2. `KemiHolo` 桌面端控制台可直接联动控制网页端：实时查看三端连通状态、一键将本机 AGY 上线至网页中枢、**调整桌面灯光/频谱/背景/粒子拖尾时自动同步至网页端舞台**，以及**一键将桌面当前 3D 角色模型（流萤 3.0 或自定义 `.vrm`/`.pmx`）同步至网页端**！

---

## 🧩 核心 API 一览

- `GET /api/ping` / `GET /api/health`：公开轻量发现信标与容器/systemd 健康探针
- `POST /api/admin/change-pin`：在线热修改中枢 PIN 密钥（独立防爆破限流池，绝不被后台轮询阻塞）
- `GET /api/models` / `GET /api/web-models` / `POST /api/models/upload` / `DELETE /api/models/:slug`：统一 `PMX` / `VRM` 角色列表、模型上传与管理
- `GET /api/preferences` / `POST /api/preferences`：跨设备与桌面端联动的舞台灯光/频谱/背景/角色偏好同步
- `POST /api/hook-event` / `POST /api/refresh-ls` / `POST /api/register-node`：AGY 插件生命周期同步与单向 NAT 心跳穿透通道
- `GET /api/sessions` / `GET /api/sessions/:id` / `POST /api/send`：多设备实时会话监控与免聚焦语音/文字派单
