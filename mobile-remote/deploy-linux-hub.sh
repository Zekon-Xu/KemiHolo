#!/usr/bin/env bash
# ==============================================================================
# KemiHolo WebGL2 3D Holo Stage & AGY Voice Hub — Linux 1-Command Installer
# Supports Debian / Ubuntu (apt) & RHEL / Fedora / Rocky / Alma / CentOS (dnf/yum)
#
# 1-Line Remote Deploy:
#   curl -fsSL https://raw.githubusercontent.com/Zekon-Xu/KemiHolo/main/mobile-remote/deploy-linux-hub.sh | sudo bash
#
# Custom Port / PIN / Directory:
#   curl -fsSL https://raw.githubusercontent.com/Zekon-Xu/KemiHolo/main/mobile-remote/deploy-linux-hub.sh | sudo bash -s -- --port 19541 --pin 123456 --dir /opt/kemi-holo-hub
#
# Local Deploy (from extracted KemiHolo-Web-Hub-v1.0.0.zip or git clone):
#   sudo bash deploy-linux-hub.sh
#
# Uninstall:
#   sudo bash deploy-linux-hub.sh --uninstall
# ==============================================================================
set -euo pipefail

SERVICE_NAME="kemi-holo-hub"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
INSTALL_DIR="/opt/kemi-holo-hub"
PORT="19541"
PIN="123456"
PIN_EXPLICIT="0"
UNINSTALL="0"
RELEASE_ZIP_URL="https://github.com/Zekon-Xu/KemiHolo/releases/download/v1.0.0/KemiHolo-Web-Hub-v1.0.0.zip"
REPO_TARBALL_URL="https://codeload.github.com/Zekon-Xu/KemiHolo/tar.gz/refs/heads/main"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port)
      PORT="${2:-19541}"
      shift 2
      ;;
    --pin)
      PIN="${2:-123456}"
      PIN_EXPLICIT="1"
      shift 2
      ;;
    --dir)
      INSTALL_DIR="${2:-/opt/kemi-holo-hub}"
      shift 2
      ;;
    --uninstall)
      UNINSTALL="1"
      shift
      ;;
    -h|--help)
      echo "用法: sudo bash deploy-linux-hub.sh [--port 19541] [--pin 123456] [--dir /opt/kemi-holo-hub] [--uninstall]"
      exit 0
      ;;
    *)
      echo "[警告] 忽略未知参数: $1"
      shift
      ;;
  esac
done

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "[错误] 请使用 root 权限或 sudo 运行此一键部署脚本！"
  echo "示例: sudo bash deploy-linux-hub.sh"
  exit 1
fi

if [[ "$UNINSTALL" == "1" ]]; then
  echo ">>> 正在卸载 ${SERVICE_NAME} 服务..."
  if command -v systemctl >/dev/null 2>&1; then
    systemctl stop "${SERVICE_NAME}.service" 2>/dev/null || true
    systemctl disable "${SERVICE_NAME}.service" 2>/dev/null || true
    rm -f "$SERVICE_FILE"
    systemctl daemon-reload || true
  fi
  if [[ -d "$INSTALL_DIR" ]]; then
    rm -rf "${INSTALL_DIR}/public" "${INSTALL_DIR}/server.mjs" "${INSTALL_DIR}/README.md" "${INSTALL_DIR}/deploy-linux-hub.sh"
    echo ">>> 已移除程序文件，持久化数据目录已保留: ${INSTALL_DIR}/data"
    echo "    如需彻底删除已上传模型与 PIN 配置，可执行: sudo rm -rf ${INSTALL_DIR}"
  fi
  echo "✅ ${SERVICE_NAME} 已卸载完成。"
  exit 0
fi

if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  echo "[错误] 无效端口号: $PORT (需为 1~65535)"
  exit 1
fi

echo ""
echo "=============================================================="
echo "  KemiHolo WebGL2 3D 全息语音中枢 · Linux 一键自动部署"
echo "=============================================================="

install_base_packages() {
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq ca-certificates curl unzip tar openssl gnupg
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q ca-certificates curl unzip tar openssl
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q ca-certificates curl unzip tar openssl
  fi
}

ensure_nodejs_18_plus() {
  local need_node="0"
  if ! command -v node >/dev/null 2>&1; then
    need_node="1"
  else
    local major
    major="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
    if [[ -z "$major" || "$major" -lt 18 ]]; then
      need_node="1"
    fi
  fi

  if [[ "$need_node" == "1" ]]; then
    echo ">>> 正在安装 Node.js 20 LTS 运行环境..."
    if command -v apt-get >/dev/null 2>&1; then
      curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
      apt-get install -y -qq nodejs
    elif command -v dnf >/dev/null 2>&1; then
      curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -
      dnf install -y -q nodejs
    elif command -v yum >/dev/null 2>&1; then
      curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -
      yum install -y -q nodejs
    else
      echo "[错误] 未检测到 apt-get / dnf / yum，请先手动安装 Node.js 18+ 后重试。"
      exit 1
    fi
  fi
  echo ">>> Node.js 就绪: $(node -v) ($(command -v node))"
}

echo ">>> [1/4] 检查并安装基础依赖 (Node.js 18+ / OpenSSL / curl / unzip)..."
for cmd in curl unzip tar openssl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    install_base_packages
    break
  fi
done
ensure_nodejs_18_plus

SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

TMP_STAGE="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_STAGE"
}
trap cleanup EXIT

SRC_DIR=""
if [[ -n "$SCRIPT_DIR" && -f "${SCRIPT_DIR}/server.mjs" && -d "${SCRIPT_DIR}/public" ]]; then
  if [[ "$SCRIPT_DIR" == "$INSTALL_DIR" ]]; then
    echo ">>> [2/4] 检测到当前已在目标目录 ${INSTALL_DIR} 内运行，直接复用本地文件..."
    SRC_DIR="$INSTALL_DIR"
  else
    echo ">>> [2/4] 检测到本地离线安装包 (${SCRIPT_DIR})，直接复制无需联网下载..."
    SRC_DIR="$SCRIPT_DIR"
  fi
else
  echo ">>> [2/4] 正在从 GitHub Release 下载独立部署包 KemiHolo-Web-Hub-v1.0.0.zip..."
  ZIP_FILE="${TMP_STAGE}/webhub.zip"
  if curl -fL --retry 3 --connect-timeout 15 -o "$ZIP_FILE" "$RELEASE_ZIP_URL"; then
    unzip -q "$ZIP_FILE" -d "${TMP_STAGE}/extracted"
    FOUND_SERVER="$(find "${TMP_STAGE}/extracted" -maxdepth 3 -type f -name "server.mjs" | head -n 1 || true)"
    if [[ -n "$FOUND_SERVER" ]]; then
      SRC_DIR="$(dirname "$FOUND_SERVER")"
    fi
  fi

  if [[ -z "$SRC_DIR" ]]; then
    echo ">>> Release 压缩包下载受限，自动回退拉取 GitHub main 源码归档..."
    TAR_FILE="${TMP_STAGE}/repo.tar.gz"
    curl -fL --retry 3 --connect-timeout 15 -o "$TAR_FILE" "$REPO_TARBALL_URL"
    mkdir -p "${TMP_STAGE}/repo"
    tar -xzf "$TAR_FILE" -C "${TMP_STAGE}/repo" --strip-components=1
    SRC_DIR="${TMP_STAGE}/repo/mobile-remote"
  fi
fi

if [[ ! -f "${SRC_DIR}/server.mjs" || ! -d "${SRC_DIR}/public" ]]; then
  echo "[错误] 安装源不完整，未找到 server.mjs 或 public/ 目录！"
  exit 1
fi

echo ">>> [3/4] 部署程序至 ${INSTALL_DIR} (自动保留 ${INSTALL_DIR}/data 持久化数据)..."
mkdir -p "${INSTALL_DIR}/data"

# Migrate any legacy flat files into data/ if upgrading from an older manual layout
for legacy_item in hub-auth.json web-preferences.json nodes.json inbox.json user-models wallpapers certs; do
  if [[ -e "${INSTALL_DIR}/${legacy_item}" && ! -e "${INSTALL_DIR}/data/${legacy_item}" ]]; then
    mv "${INSTALL_DIR}/${legacy_item}" "${INSTALL_DIR}/data/${legacy_item}" || true
  fi
done

if [[ "$SRC_DIR" != "$INSTALL_DIR" ]]; then
  cp -f "${SRC_DIR}/server.mjs" "${INSTALL_DIR}/server.mjs"
  rm -rf "${INSTALL_DIR}/public.new"
  cp -a "${SRC_DIR}/public" "${INSTALL_DIR}/public.new"
  rm -rf "${INSTALL_DIR}/public"
  mv "${INSTALL_DIR}/public.new" "${INSTALL_DIR}/public"
  [[ -f "${SRC_DIR}/README.md" ]] && cp -f "${SRC_DIR}/README.md" "${INSTALL_DIR}/README.md"
  [[ -f "${SRC_DIR}/deploy-linux-hub.sh" ]] && cp -f "${SRC_DIR}/deploy-linux-hub.sh" "${INSTALL_DIR}/deploy-linux-hub.sh" && chmod +x "${INSTALL_DIR}/deploy-linux-hub.sh"
fi

AUTH_JSON="${INSTALL_DIR}/data/hub-auth.json"
if [[ "$PIN_EXPLICIT" == "1" ]]; then
  NODE_PIN="$PIN" node -e '
    const fs = require("fs");
    fs.writeFileSync(process.argv[1], JSON.stringify({ pin: process.env.NODE_PIN, updatedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  ' "$AUTH_JSON"
  chmod 600 "$AUTH_JSON" 2>/dev/null || true
fi

ACTIVE_PIN="$PIN"
if [[ -f "$AUTH_JSON" ]]; then
  SAVED_PIN="$(node -e 'try { const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (j && j.pin) process.stdout.write(String(j.pin).trim()); } catch {}' "$AUTH_JSON" || true)"
  if [[ -n "$SAVED_PIN" ]]; then
    ACTIVE_PIN="$SAVED_PIN"
  fi
fi

NODE_BIN="$(command -v node)"
echo ">>> [4/4] 配置并启动 systemd 开机自启服务 (${SERVICE_NAME}.service)..."
cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=KemiHolo WebGL2 3D Holo Stage & AGY Voice Hub
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_DIR}
Environment=NODE_ENV=production
Environment=ROLE=hub
Environment=HOST=0.0.0.0
Environment=PORT=${PORT}
Environment=DATA_DIR=${INSTALL_DIR}/data
Environment=REMOTE_PIN=${ACTIVE_PIN}
ExecStart=${NODE_BIN} ${INSTALL_DIR}/server.mjs
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
chmod 600 "$SERVICE_FILE"

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}.service" >/dev/null
systemctl restart "${SERVICE_NAME}.service"

HEALTHY="0"
for _ in $(seq 1 30); do
  if curl -kfsS "https://127.0.0.1:${PORT}/api/ping" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:${PORT}/api/ping" >/dev/null 2>&1; then
    HEALTHY="1"
    break
  fi
  sleep 0.5
done

if [[ "$HEALTHY" != "1" ]]; then
  echo "[错误] 服务启动后健康检查超时，请查看日志: sudo journalctl -u ${SERVICE_NAME} -n 50 --no-pager"
  systemctl status "${SERVICE_NAME}.service" --no-pager || true
  exit 1
fi

LAN_IPS="$(hostname -I 2>/dev/null || ip -4 -o addr show scope global 2>/dev/null | awk '{split($4,a,"/"); print a[1]}' || true)"

echo ""
echo "=============================================================="
echo "  ✅ KemiHolo 3D 网页全息语音中枢已成功部署并设为主机开机自启！"
echo "=============================================================="
echo "  安装目录   : ${INSTALL_DIR}"
echo "  持久化目录 : ${INSTALL_DIR}/data (模型/壁纸/证书/自定义 PIN 永久保留)"
echo "  监听端口   : ${PORT} (单端口 HTTPS+HTTP 自动分流)"
for ip in $LAN_IPS; do
  if [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "  访问地址   : https://${ip}:${PORT}"
  fi
done
echo "  本机回环   : https://127.0.0.1:${PORT}"
echo "  当前 PIN   : ${ACTIVE_PIN}"
echo "--------------------------------------------------------------"
echo "  常用运维命令:"
echo "    查看状态 : sudo systemctl status ${SERVICE_NAME}"
echo "    实时日志 : sudo journalctl -u ${SERVICE_NAME} -f"
echo "    重启服务 : sudo systemctl restart ${SERVICE_NAME}"
echo "    一键卸载 : sudo bash ${INSTALL_DIR}/deploy-linux-hub.sh --uninstall"
echo "--------------------------------------------------------------"
echo "  下一步联动:"
echo "    1. 手机或电脑浏览器打开上方 https://<IP>:${PORT}，输入 PIN 解锁 3D 流萤舞台"
echo "    2. 在 KemiHolo 桌面端控制台填入该地址与 PIN，或在任意电脑 AGY 输入 /上线 即可联动！"
echo "=============================================================="
echo ""
