# KemiHolo Xiaomi Vela 共享签名证书目录 (`sign/`)

> **安全铁律**：**切勿**将任何私钥文件 (`private.pem`) 或自有发行证书 (`certificate.pem`) 提交到公开 Git 仓库！根目录 `.gitignore` 已默认忽略 `xiaomi-band-vela/sign/private.pem` 与 `xiaomi-band-vela/sign/certificate.pem`。

## 为什么手环端 `.rpk` 必须与手机端 `.apk` 共用同一张证书？

小米 Vela 快应用跨端通信模块 `@system.interconnect` 在建立 BLE 加密通道时，由小米运动健康（Xiaomi Fitness）底层执行**双向身份核验**：

1. **包名严格一致**：手环端 `src/manifest.json` 的 `"package"` 与 Android 手机伴侣 `KemiHolo-Mobile-1.0.0.apk` 的 `applicationId` 必须同为 **`com.kemiholo.companion`**；
2. **证书指纹严格一致**：打包 `.rpk` 所使用的 `sign/certificate.pem`（X.509 PEM）与签名 Android `.apk` 所使用的 PKCS#12 密钥库（`kemiholo-shared.p12`）必须源自**同一对 RSA-2048 密钥**（拥有完全相同的 SHA-256 证书指纹）。

## 如何生成并填充 `sign/*.pem`（`generate-shared-cert` 流程）

在本地构建前，在仓库外部安全目录（如 `~/.gemini/kemiholo-signing/`）生成共享签名密钥对，并将导出的 PEM 证书放入本目录：

```bash
# 1. 在仓库外安全目录生成 RSA-2048 私钥 (PKCS#8) 与 10 年期 X.509 证书
mkdir -p ~/.gemini/kemiholo-signing
openssl req -newkey rsa:2048 -nodes \
  -keyout ~/.gemini/kemiholo-signing/private.pem \
  -x509 -days 3650 \
  -subj "/C=CN/O=KemiHolo/CN=KemiHolo" \
  -out ~/.gemini/kemiholo-signing/certificate.pem

# 2. 导出供 Android Gradle (:mobile / :tv) 使用的同源 PKCS#12 密钥库
openssl pkcs12 -export \
  -inkey ~/.gemini/kemiholo-signing/private.pem \
  -in ~/.gemini/kemiholo-signing/certificate.pem \
  -name kemiholo \
  -passout pass:kemiholo2026 \
  -out ~/.gemini/kemiholo-signing/kemiholo-shared.p12

# 3. 将 PEM 私钥与证书复制至当前未跟踪目录，用于 npx aiot release 签名
cp ~/.gemini/kemiholo-signing/private.pem ./private.pem
cp ~/.gemini/kemiholo-signing/certificate.pem ./certificate.pem
```

放置完成后，在 `xiaomi-band-vela/` 目录执行：

```bash
npx aiot release
```

构建器将自动读取 `sign/private.pem` 与 `sign/certificate.pem` 输出生产签名版 `.rpk`（`dist/com.kemiholo.companion.release.1.0.0.rpk`）。
