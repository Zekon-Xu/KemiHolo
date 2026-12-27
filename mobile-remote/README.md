# AGY Voice & 3D Holo Web Hub (v3.0 Single-URL · 3-Way Linkage)

零外部 npm 依赖、**免 Google 登录**、**手机 PWA 与电脑桌面双端自适应**的 Antigravity 语音派单 + 多设备会话监控 + WebGL2 3D 全息舞台（统一支持 **PMX / VRM** 模型上传与角标切换）+ `KemiHolo.exe` 裸眼 3D 全息桌宠三方实时联动中枢。

## 唯一访问入口（手机 & 电脑通用）

- **单端口统一地址**：`https://<your-hub-host>:19541`（单端口 `0x16` TLS/HTTP 智能分流：浏览器即使输入 `http://<your-hub-host>:19541` 也会自动 `301` 跳转至 `https://<your-hub-host>:19541`，原生解锁手机网页麦克风，无任何备用端口干扰）
- **自定义 PIN 密钥**：初始默认 PIN 为 **`123456`**，支持在桌面端 `KemiHolo` 控制台或网页「👗 换角色/设置」抽屉内一键修改为 **4~64 位英文大小写 + 数字 + 符号**（持久化保存于 `hub-auth.json`）
- **一键上线指令**：在任意电脑的 Antigravity 对话框中直接输入斜杠指令 **`/上线`**（或运行 `mobile-remote\start-mobile-remote.ps1`），即可零杀软弹窗秒级自动上线至远端中枢！

## 三方实时联动架构 (`AGY Plugin <-> KemiHolo.exe <-> WebGL2 Holo Hub`)

1. **AGY 插件 Hook → 裸眼 3D 桌宠 + 网页端细粒度状态同步 (`POST /api/hook-event`)**：
   - AGY 执行任务时，`kemi-holo-bridge` 插件同时驱动本机 `KemiHolo.exe` 3D 角色动作与本机节点代理，实时推送到网页端展示 **`🧠 思考规划中`**、**`🛠️ 执行 run_command`**、**`🐝 多代理并行中`**、**`❓ 等待你确认!`**、**`✨ 任务已完成`** 等动态徽章。
2. **手机/网页语音派单 → AGY 免聚焦直连 + 裸眼 3D 桌宠同步响应 (`POST /api/send`)**：
   - 网页端发送语音指令后，目标电脑直接通过本地 `ConversationService/CreateConversation` 或 `SendUserCascadeMessage` 后台执行，同时通知本机 `KemiHolo.exe` (`127.0.0.1:19540/event`) 切换至 `thinking` 专注思考姿态。
3. **统一 3D 角色模型切换与上传 (`GET /api/web-models`, `POST /api/models/upload`)**：
   - 默认内置 `流萤 3.0` 高精 `.pmx` 模型，同时支持在网页直接上传自定义 `.vrm` 或 `.pmx` 角色模型（保存在运行时 `user-models/` 目录，带醒目 `PMX` / `VRM` 角标区分）。

## 核心 API

- `GET /api/ping` / `GET /api/health`：公开轻量发现信标与健康状态
- `POST /api/admin/change-pin`：在线热修改中枢 PIN 密钥（支持 4~64 位英文+数字+符号）
- `GET /api/web-models` / `POST /api/models/upload` / `DELETE /api/models/:slug`：统一 `PMX` / `VRM` 角色列表、模型上传与管理
- `POST /api/hook-event`：接收 AGY 插件生命周期细粒度状态
- `POST /api/refresh-ls`：供 `/上线` 热更新 LS 凭据并立即向远端中枢触发心跳上线
- `GET /api/sessions` / `GET /api/sessions/:id`：多设备实时会话与消息记录
- `POST /api/send`：向指定在线电脑新建会话或会话内追问回复
