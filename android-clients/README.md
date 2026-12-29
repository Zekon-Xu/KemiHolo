# KemiHolo Android & Android TV Clients (`android-clients/`)

Native Kotlin Android companion and 4K living-room TV command center for the **KemiHolo 3D Holographic Figurine & Multi-Device Antigravity (AGY) Hub** ecosystem:

- **`KemiHolo-Mobile-1.0.0.apk` (`:mobile`, `com.kemiholo.companion`)** — Android 10+ (`minSdk = 29`) phone companion featuring an offline-bundled 60fps WebGL2 3D PMX/VRM stage, real 48kHz 8192-point Radix-2 FFT **Mobile Internal Music Loopback** (`AudioPlaybackCapture`), native Chinese `SpeechRecognizer` dictation, Desk-Stand Keep-Screen-On Clock Mode (`👁️ 常亮`), background session completion/error push notifications, **Built-in Dual Wearable `.rpk` Selector (`KemiHolo-Band9Pro-1.0.0.rpk` 18KB Lite Default + `KemiHolo-Watch-Full-1.0.0.rpk` 57KB Full) & 1-Click Bluetooth `.rpk` Push-Installer**, and **100% Official 《小米运动健康》 (`com.mi.health` `XMS_WEARABLE_SERVICE`) Daily Coexistence Gateway** (never requires uninstalling Mi Fitness!).
- **`KemiHolo-TV-1.0.0.apk` (`:tv`, `com.kemiholo.tv`)** — Universal 32-bit (`armeabi-v7a`) & 64-bit (`arm64-v8a`) pure DEX Android TV client (`minSdk = 26`, optimized specifically for **REDMI TV X 65 2026 · Xiaomi HyperOS TV**) featuring a 4K 16:9 WebGL2 3D stage, **Zero-Root Bluetooth Voice Remote Near-Field Dictation Bar**, TV app internal audio loopback spectrum (B站TV / QQ音乐TV / 网易云TV), and a 3-meter D-Pad Split HUD.

---

## 1. Module Architecture

| Module | Package / Namespace | Responsibility |
| --- | --- | --- |
| `:mobile` | `com.kemiholo.companion` | Android phone app, `XiaomiAuthKeyFetcher` (Cloud WebView / Bonded BT + Mi Fitness Log SAF / Smart Paste), `XiaomiBandDirectClient` + `XiaomiWearProtoCodec` (Direct Bluetooth `.rpk` OTA & `THIRDPARTY_APP` Type 20 interconnect), `BandInstallerDialog`, `HoloAudioCaptureService`, `HoloCompanionService`, `VelaInterconnectGateway` (`XMS_WEARABLE_SERVICE` + Direct Protobuf + localhost `127.0.0.1:19549` E2E test bridge) |
| `:tv` | `com.kemiholo.tv` | Android TV / Xiaomi HyperOS TV app (`LEANBACK_LAUNCHER` + `LAUNCHER`, `320×180` TV banner, resident auto-focused Bluetooth Voice Remote `<EditText>`, D-Pad Split HUD) |
| `:shared-core` | `com.kemiholo.core` | Host-pinned TOFU self-signed LAN TLS `OkHttpClient` + `WebView` SSL verifier, zero-GC 8192-point Radix-2 FFT -> 128-band (`20 Hz – 20 kHz`) DSP engine, `AudioPlaybackCapture` engine (`ENCODING_PCM_16BIT`), `NativeSpeechHelper`, and virtual HTTPS WebGL2 asset host |
| `:wearable-sdk` | `com.xiaomi.xms.wearable` | Xiaomi Mi Fitness `XMS_WEARABLE_SERVICE` AIDL & Java interoperability layer for `@system.interconnect` messaging and wearable notifications |

> **Server-Dependency & Standalone Offline Figurine Mode**: Neither the phone nor the TV runs an AGY workstation engine locally. When no Hub server is configured (or when offline), both apps run cleanly in **Standalone Offline Figurine Mode** — keeping 60fps 3D Firefly rendering, gaze/particle interaction, and internal device music 128-band laser spectrum 100% active. Connecting a backend Hub unlocks cross-device live quotas (`5h` & `Weekly`) and multi-device session control.

---

## 2. Shared RSA-2048 Signing Certificate (Required for Xiaomi Band 9 Pro Interconnect)

Xiaomi Vela's `@system.interconnect` enforces that the Android companion APK (`com.kemiholo.companion`) and the Band QuickApp (`KemiHolo-Band9Pro-1.0.0.rpk`, `com.kemiholo.companion`) share **both** the exact same package name and the exact same RSA X.509 signing certificate.

Keep signing keys **outside Git** (for example at `~/.gemini/kemiholo-signing/`):

```powershell
# 1. Generate PKCS#12 keystore for Gradle v1/v2/v3 APK signing
keytool -genkeypair `
  -keystore "$HOME\.gemini\kemiholo-signing\kemiholo-shared.p12" `
  -storetype PKCS12 -keyalg RSA -keysize 2048 -sigalg SHA256withRSA -validity 3650 `
  -alias kemiholo -storepass kemiholo2026 -keypass kemiholo2026 `
  -dname "CN=KemiHolo, O=KemiHolo, C=CN"

# 2. Export certificate.pem (and PKCS#8 private.pem) for Xiaomi Vela aiot-toolkit RPK signing
keytool -exportcert -rfc `
  -keystore "$HOME\.gemini\kemiholo-signing\kemiholo-shared.p12" `
  -alias kemiholo -storepass kemiholo2026 `
  -file "$HOME\.gemini\kemiholo-signing\certificate.pem"
```

You can override the keystore location or password at build time via `KEMIHOLO_KEYSTORE_PATH` and `KEMIHOLO_KEYSTORE_PASS`.

---

## 3. Building Release APKs

Prerequisites:
- **JDK 17** (`JAVA_HOME`)
- **Android SDK** (`platforms;android-36` and `build-tools;36.1.0`, configured via `ANDROID_HOME` or untracked `android-clients/local.properties`)

```powershell
cd android-clients
.\gradlew.bat assembleRelease
```

During `preBuild`:
- `syncWebHubAssets` performs a read-only sync of `../mobile-remote/public/` into untracked `src/main/assets/webhub/`, bundling the Three.js WebGL2 engine, default Firefly 3.0 `.pmx` textures, and 60fps `.vrma` motion clips directly inside both APKs for `<50ms` offline loading.
- `syncWearRpkAsset` copies both shared-cert signed `../release/KemiHolo-Band9Pro-1.0.0.rpk` (Single-Page Band 9 Pro Quota Lite, ~18 KB) and `../release/KemiHolo-Watch-Full-1.0.0.rpk` (5-Page Smartwatch Full, ~57 KB) into `:mobile`'s untracked `src/main/assets/wear/` for 1-click offline Bluetooth push-installation.

Signed outputs:
- `mobile/build/outputs/apk/release/mobile-release.apk` -> copied to `../release/KemiHolo-Mobile-1.0.0.apk`
- `tv/build/outputs/apk/release/tv-release.apk` -> copied to `../release/KemiHolo-TV-1.0.0.apk`

Verify v1/v2/v3 signatures and certificate SHA-256 fingerprint:

```powershell
apksigner verify --print-certs ..\release\KemiHolo-Mobile-1.0.0.apk
apksigner verify --print-certs ..\release\KemiHolo-TV-1.0.0.apk
```

---

## 4. Android Phone Installation & Xiaomi Band 9 Pro Pairing

1. Install `KemiHolo-Mobile-1.0.0.apk` on your Android 10+ phone.
2. Tap **`⚙️ 服务器`** in the top HUD (or tap the offline mode pill) to open **`⚙️ 服务器连接与离线手办模式`**:
   - Enter your Hub URL (e.g. `https://hub.example.lan:19541`) and access PIN (`X-Remote-Pin`).
   - Tap **`🔍 测试连接并启用全设备中枢操控`**. Self-signed LAN TLS certificates are automatically verified and pinned on first use (TOFU); use **`🔄 重置证书信任`** if you later rotate server certificates.
3. **Mobile Internal Music Loopback (`📱 手机音乐真内录`)**:
   - Tap **`🎵 律动`** -> **`📱 手机音乐真内录 (48kHz 8192-FFT)`** and grant Android's system audio capture prompt.
   - Play music in QQ音乐, 网易云音乐, Apple Music, or Spotify — the 128-band (`20 Hz – 20 kHz`) back-wall laser spectrum reacts at 60fps and drops strictly to `0.000` when paused.
4. **1-Click In-App Xiaomi Smart Band 9 Pro `AuthKey` Fetch & Direct Bluetooth `.rpk` Push-Install (`⌚ 手环直装` · No AstroBox / No Root Required)**:
   - Tap **`⌚ 手环直装`** in the top HUD (or open **`⚙️ 服务器`** -> **`⌚ 一键拉取手环 AuthKey & 蓝牙直装 KemiHolo`**):
     * **Way A (`🔐 登录小米账号一键拉取手环 Key`)**: Sign in via the isolated official Xiaomi `account.xiaomi.com` dialog `WebView` — `KemiHolo-Mobile` locally queries Xiaomi's official wearable cloud (`hlth.io.mi.com`) and automatically fills your Band 9 Pro's **Bluetooth MAC** and **32-hex `AuthKey`** (encrypted via Android Keystore AES-GCM).
     * **Way B (`📡 扫描已配对蓝牙` / `📂 读取运动健康日志`)**: Scan bonded Bluetooth wearables or select an exported Mi Fitness `log.zip` / `Download/wearablelog` SAF folder to extract `MAC` + `encrypt_key`.
     * **Way C (`📋 粘贴 Key`)**: Smart clipboard extraction (`0x...` stripped automatically).
   - Tap **`🚀 一键蓝牙直装 KemiHolo 到手环 (~54KB · 约3秒)`**:
     * Performs the real Xiaomi Wear Protobuf AuthKey handshake (`HMAC-SHA256` + `AES-128-CCM`), streams the bundled `KemiHolo-Band9Pro-1.0.0.rpk` via MASS chunked OTA (`0%..100%`), and automatically launches **KemiHolo 腕上中枢** on your wrist!
     * *Single-Link Tip*: If **小米运动健康 (Mi Fitness)** is currently holding the band's single Classic BT RFCOMM socket during flashing, tap the inline **`⚙️ 打开「小米运动健康」应用设置`** helper to pause Mi Fitness for 3 seconds while flashing, then re-open Mi Fitness — OR leave **`🔗 刷入后保持蓝牙 Protobuf 直连网关`** checked to talk to `@system.interconnect` directly over Bluetooth without needing Mi Fitness or AstroBox at all!
     * Includes **`📤 导出内置 .rpk / 其他工具打开`** (`FileProvider`) as an extra safety net, plus **`👁️ 常亮`** Desk-Stand Keep-Screen-On Clock Mode on the phone HUD.

---

## 5. REDMI TV X 65 2026 (Xiaomi HyperOS TV) Installation & Voice Remote Guide

> **32-Bit HyperOS TV Compatibility**: REDMI TV X 65 2026 runs a 32-bit `armeabi-v7a` Android user space on 64-bit Cortex-A73 cores. `KemiHolo-TV-1.0.0.apk` is packaged as 100% pure universal DEX bytecode (`NATIVE_LIBS=NONE`) with `v1+v2+v3` signatures, `minSdk = 26`, `android:largeHeap="true"`, and 16-bit PCM reuse buffers so it installs and runs natively on both 32-bit and 64-bit Android TV systems.

### Installation Methods
- **Method A — USB Flash Drive (U盘安装)**:
  1. Copy `KemiHolo-TV-1.0.0.apk` to a FAT32/exFAT USB drive and plug it into the TV's USB 3.0/2.0 port.
  2. Open HyperOS TV **高清播放器 / 媒体中心 (Media Player)**, select the USB drive, click `KemiHolo-TV-1.0.0.apk`, and allow installation from external sources if prompted.
- **Method B — Wireless ADB**:
  1. Enable **开发者选项 -> ADB 调试** in HyperOS TV Settings (`设置 -> 关于 -> 产品型号`连按 7 次).
  2. Run from your PC:
     ```powershell
     adb connect <tv-lan-ip>:5555
     adb install -r release/KemiHolo-TV-1.0.0.apk
     ```

### Using the Bluetooth Voice Remote (`🎙️ 零 Root 遥控器近场语音直通`)
1. On the main 4K 3D stage, the bottom input box (`tvVoicePromptEdit`) **holds native focus automatically** (indicated by the glowing teal-cyan neon ring).
2. **Hold down the Microphone / Voice key (`🎙️`) on your REDMI Bluetooth Remote** and speak naturally — Xiaomi HyperOS TV's built-in near-field voice IME streams recognized Chinese text straight into the focused input bar!
3. Press **`OK / 确定`** on the remote to dispatch immediately (or toggle **`⚡ 语音1.5s自动发: 开`** above the bar for hands-free auto-send 1.5 seconds after releasing the voice button).
4. Use the **`↑ ↓ ← →`** D-Pad keys to:
   - Cycle **`🎯 当前目标`** between new Quick-Ask tiers (`氦 Med` / `氖 编码` / `碳 旗舰`) and active workstation sessions (`[设备名] 会话标题`);
   - Trigger 1-click slash capsules (`/compact`, `/上线`, `/plan`, `/goal`, `/boost`, `继续`, `批准执行`);
   - Open **`🎵 电视内录`** to visualize B站TV / QQ音乐TV / 网易云TV audio across the 4K 128-band laser spectrum;
   - Open **`📋 会话&额度看板`** (or press the remote `MENU` button) to view `5h / Weekly` quotas, filter multi-device active/archived sessions, archive/restore, or 2-press delete (`🗑️ 删除` -> `⚠️ 确认删除? 再按OK`).
