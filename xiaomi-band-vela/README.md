# KemiHolo 腕上中枢 (`KemiHolo-Band9Pro-1.0.0.rpk`)

专为 **小米手环 9 Pro（Xiaomi Smart Band 9 Pro · 1.74" `336 × 480` 60Hz AMOLED · Xiaomi Vela）** 打造的全设备 Antigravity (AGY) 腕上全息监控与借麦语音遥控快应用。

- **包名 (`package`)**：`com.kemiholo.companion`（与手机端伴侣 `KemiHolo-Mobile-1.0.0.apk` 严格同包名、同 RSA-2048 签名证书）
- **逻辑视口 (`designWidth`)**：`336`（点对点适配小米手环 9 Pro `336 × 480` 圆角矩形 AMOLED 屏幕）
- **纯矢量/CSS 超轻量体积**：整包生产签名 `.rpk` 约 **50 KB**（远低于 `< 350 KB` 设计预算与 `< 1 MB` 手环蓝牙传输上限），零重型位图，60fps 丝滑滑动，结合 `@system.storage` 离线快照缓存实现 `< 50ms` 瞬时冷启动。

---

## ✨ 核心功能（五大腕上 AMOLED 页面）

1. **首页 · 全息状态 & 实时额度 (`pages/index`)**
   - 顶部联机胶囊：实时显示 `🟢 手机已联机` / `🟡 等待手机网关`、在线 AGY 节点数（如 `3端在线`）及一键 `↻` 刷新。
   - Kemi 全息状态主卡：动态霓虹徽标实时同步 `✨ 待机中`、`✦ 思考中`、`⌨️ 输出执行`、`🪐 多代理 ×N`、`❓ 等待确认`、`❗ 报错自闭!`、`🎉 任务完成!`。
   - 双引擎额度看板：一眼总览 `Gemini` 与 `Claude` 的 **`5h` / `周`** 剩余额度百分比与双轨进度条（低于 35% 自动变琥珀色预警，低于 15% 变红色告警）。
   - 底部 2×2 拇指矩阵：**`🎙️ 语音快问`**、**`➕ 新开会话`**、**`💬 活跃会话 (N)`**、**`📦 已归档 (M)`**。

2. **全设备会话列表 (`pages/sessions`)**
   - 顶部分段切换 **`💬 活跃 (N)`** 与 **`📦 已归档 (M)`**，支持轻触设备胶囊循环筛选（`全部设备` → `AI196` → `性能本` → `迷你机` 及动态发现在线节点）。
   - 醒目展示**所属设备彩色角标**（青色 `[AI196]` / 翠绿 `[性能本]` / 紫罗兰 `[迷你机]`，归档视图额外叠加琥珀色 `[📦已归档]` 标签）与实时运行状态。

3. **单会话操控面板 (`pages/detail`)**
   - 实时拉取最近 3~4 条精简对话气泡（`你:` / `AI:`）。
   - **`🎙️ 腕上语音输入追问`**：一键唤醒手机/蓝牙耳机麦克风对当前会话直接语音追问。
   - **一键快捷指令胶囊**：**`继续`** | **`批准执行`** | **`/compact`** | **`/上线`** | **`/plan`** 轻触即发。
   - **生命周期安全管控**：支持 **`📦 归档会话`**（已归档会话显示 **`↩️ 恢复活跃`**）与 **3 秒两段式防误触 `🗑️ 删除`**（首次点击变红提示 `确认删除?`，3 秒内二次确认方才执行删除）。

4. **新开全息会话 (`pages/new`)**
   - 四档模型一键切换：**`氢 极速` (`hydrogen`)** / **`氦 均衡` (`helium`)** / **`氖 编码` (`neon`)** / **`碳 旗舰` (`carbon`)**。
   - 支持开关 **`🎭 角色卡（流萤口吻 / 纯净直答）`**，可通过 **`🎙️ 语音说首句`** 自由派单，或轻触内置快捷指令（`汇报当前所有任务进度`、`排查最新报错并修复`、`/上线`）一秒开单。

5. **腕上借麦实时语音面板 (`pages/voice`)**
   - **Borrowed-Mic 借麦架构**：小米手环 9 Pro 机身无内置物理麦克风，进入本页即通过 `@system.interconnect` 向手机端发送 `VOICE_PTT_START`，自动唤醒**口袋里的 Android 手机麦克风或当前佩戴的 TWS 蓝牙耳机麦克风**。
   - 手环屏幕常亮并呈现青色脉冲录音光环，实时流式上屏中文语音识别中间结果（`partial`）与最终文本（`final`），支持 **`✅ 确认发送`**、**`🔄 重新说`** 与 **`✖ 取消`**。

---

## 📲 安装与配对指南（小米手环 9 Pro）

### 第一步：在 Android 手机安装伴侣网关 APK

1. 在已连接手环的 Android 手机上安装 **`release/KemiHolo-Mobile-1.0.0.apk`**（包名同样为 `com.kemiholo.companion`，并使用同一张 RSA-2048 证书签名）。
2. 打开手机端 **KemiHolo**，点击右上角 `⚙️` 配置你的远端中枢地址（如 `https://<你的中枢域名或局域网主机>:19541`）与自定义 PIN 密钥，并授予手机端**麦克风权限**（用于腕上借麦语音识别）与通知保活权限。
3. 保持 **小米运动健康（Xiaomi Fitness）** 在手机后台正常连接小米手环 9 Pro。

### 第二步：使用 AstroBox 一键侧载 `.rpk` 到小米手环 9 Pro

1. 在手机或电脑上打开 **AstroBox**（或支持 Xiaomi Vela 快应用蓝牙/ADB 侧载的腕上安装工具，如 MiWear 快应用调试工具），确保已绑定并连接你的 **小米手环 9 Pro**。
2. 选择 **「安装本地快应用 (`.rpk`)」**，导入发行包：
   ```text
   release/KemiHolo-Band9Pro-1.0.0.rpk
   ```
3. 点击一键推送安装（整包仅约 50 KB，蓝牙传输通常 2~4 秒即可完成）。
4. 在小米手环 9 Pro 应用列表中打开 **「KemiHolo 腕上中枢」**：
   - 顶栏显示 **`🟢 手机已联机 · N端在线`** 即代表 `@system.interconnect` 跨端加密通道握手成功！
   - 若显示 **`🟡 等待手机网关`**，请打开一次手机端 `KemiHolo` 应用确认其与小米运动健康服务处于活跃连接状态，再点击手环右上角 `↻` 即可瞬时同步。

> **关于跨端签名校验说明**：小米运动健康在转发 `@system.interconnect` 消息时，会校验手环端 `.rpk` 与手机端 `.apk` 的 **包名 (`com.kemiholo.companion`)** 及 **签名证书指纹** 是否完全一致。请务必成对安装同一批次构建的 `KemiHolo-Mobile-1.0.0.apk` 与 `KemiHolo-Band9Pro-1.0.0.rpk`（切勿使用第三方重签名工具单独重签其中一端）。

---

## 🔌 `@system.interconnect` 双向 JSON 通信协议

### 手环 → 手机 (`conn.send`)

| 指令 (`cmd`) | JSON 载荷结构 | 用途 |
| :--- | :--- | :--- |
| `PING` | `{"cmd":"PING","ts":1798500000000}` | 蓝牙链路探活与延迟检测 |
| `GET_SNAPSHOT` | `{"cmd":"GET_SNAPSHOT","includeArchived":true}` | 拉取在线设备数、Kemi 状态、双模型额度及活跃/归档会话摘要 |
| `GET_THREAD` | `{"cmd":"GET_THREAD","convId":"...","device":"..."}` | 拉取指定设备会话最近 3~4 条对话气泡 |
| `NEW_SESSION` | `{"cmd":"NEW_SESSION","family":"helium","effort":"medium","useRoleCard":true,"text":"..."}` | 按选定模型档位与角色卡开关发起新会话 |
| `REPLY_SESSION` | `{"cmd":"REPLY_SESSION","convId":"...","device":"...","text":"..."}` | 对指定会话发送语音追问或 `/compact`、`/上线`、`/plan`、`继续`、`批准执行` |
| `MANAGE_SESSION` | `{"cmd":"MANAGE_SESSION","action":"archive"\|"unarchive"\|"delete","convId":"...","device":"..."}` | 归档、恢复活跃或彻底删除会话 |
| `VOICE_PTT_START` | `{"cmd":"VOICE_PTT_START","mode":"new"\|"reply","convId":"...","device":"...","family":"...","useRoleCard":true}` | 唤醒手机/蓝牙耳机 `SpeechRecognizer` 开始借麦流式听写 |
| `VOICE_PTT_STOP` | `{"cmd":"VOICE_PTT_STOP"}` | 停止录音并锁定最终识别文本 |
| `VOICE_PTT_CANCEL` | `{"cmd":"VOICE_PTT_CANCEL"}` | 取消当前语音听写并释放手机麦克风 |

### 手机 → 手环 (`conn.onmessage`)

| 消息类型 (`type`) | JSON 载荷结构 | 手环端响应行为 |
| :--- | :--- | :--- |
| `SNAPSHOT` | `{ type: "SNAPSHOT", online, hubConnected, petState, subagents, quotas: [{name, w, h5}], devices, active: [...], archived: [...] }` | 刷新首页与会话列表，并写入 `@system.storage` 离线缓存 |
| `THREAD` | `{ type: "THREAD", convId, title, dev, runState, msgs: [{role, text}] }` | 刷新单会话详情页最新消息气泡 |
| `VOICE_STATE` | `{ type: "VOICE_STATE", listening, partial, final, error }` | 实时驱动 `pages/voice` 录音脉冲环与识别中文字幕 |
| `HAPTIC_ALERT` | `{ type: "HAPTIC_ALERT", event: "celebrate"\|"error"\|"waiting_input", title, vibe }` | 触发手环长震提醒（`error` 自动双连震）并弹出腕上 Toast |

---

## 🛠️ 本地源码构建指南

1. 按 [`sign/README.md`](./sign/README.md) 说明将与 Android 端共享的 `private.pem` 与 `certificate.pem` 放入未跟踪的 `xiaomi-band-vela/sign/` 目录（**严禁提交私钥到 Git**）。
2. 安装官方 Xiaomi Vela 快应用构建工具链并编译生产签名包：
   ```bash
   cd xiaomi-band-vela
   npm install
   npx aiot release
   ```
3. 编译产物位于 `xiaomi-band-vela/dist/com.kemiholo.companion.release.1.0.0.rpk`，将其复制为 `release/KemiHolo-Band9Pro-1.0.0.rpk` 即可分发侧载。
