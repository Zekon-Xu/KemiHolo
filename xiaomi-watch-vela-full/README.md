# KemiHolo 完全体 · 小米 Vela 智能手表五页完整版 (`KemiHolo-Watch-Full-1.0.0.rpk`)

本工程完整归档保留了 **KemiHolo 五页面腕上控制台**，适用于算力更充裕的 **小米 Vela 智能手表（Xiaomi Watch S 系列等）**。同时已与手环极简版一样**全量净除所有 Emoji 与特殊 Unicode 符号**，确保在任何 Vela 穿戴固件字库上 **零 `□` 豆腐块乱码**。

- **包名 (`package`)**：`com.kemiholo.companion`（与 `KemiHolo-Mobile-1.0.0.apk` 共用同一张 RSA-2048 签名证书，支持与《小米运动健康》官方 `XMS_WEARABLE_SERVICE` 无缝共存互联）
- **内置双选支持**：本固件已随 `KemiHolo-Band9Pro-1.0.0.rpk` 一起打包内置于 `KemiHolo-Mobile-1.0.0.apk` 的 `assets/wear/` 目录中；未来更换智能手表后，在手机端点击 **`⌚ 手环直装`** 切换选中 **「智能手表完全体版 (未来换表可用)」** 即可一键蓝牙刷入！

## 五大页面一览

1. **`pages/index`**：表盘常亮看板、在线设备循环切换、实时多代理状态与 `Gemini` / `Claude` 双轨额度进度条、2x2 快捷入口。
2. **`pages/sessions`**：按设备筛选活跃会话与已归档会话列表。
3. **`pages/detail`**：单会话最近 3~4 条对话预览、腕上借麦语音追问、快捷指令胶囊（`继续` / `批准执行` / `/compact` / `/上线` / `/plan`）、归档/恢复与两段式安全删除。
4. **`pages/new`**：四档模型（氢/氦/氖/碳）与角色卡开关、语音说首句及一键预设指令开单。
5. **`pages/voice`**：腕上借麦流式语音听写与确认发送面板。

## 本地构建

```bash
cd xiaomi-watch-vela-full
npm install
npx aiot release
```
产物 `dist/com.kemiholo.companion.release.1.0.0.rpk` 复制为 `../release/KemiHolo-Watch-Full-1.0.0.rpk`。
