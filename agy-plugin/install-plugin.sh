#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
SOURCE_DIR="$SCRIPT_DIR/kemi-holo-bridge"
TARGET_DIR="${TARGET_DIR:-$HOME/.gemini/config/plugins/kemi-holo-bridge}"
ACTION="install"
GO_ONLINE=0

for arg in "$@"; do
  case "$arg" in
    --uninstall|-u)
      ACTION="uninstall"
      ;;
    --go-online)
      GO_ONLINE=1
      ;;
  esac
done

if [ "$ACTION" = "uninstall" ]; then
  if [ -d "$TARGET_DIR" ]; then
    rm -rf "$TARGET_DIR"
    echo "[全息桥接] 已从以下路径卸载插件: $TARGET_DIR"
  else
    echo "[全息桥接] 未检测到已安装插件: $TARGET_DIR"
  fi
  exit 0
fi

if [ ! -d "$SOURCE_DIR" ]; then
  echo "[全息桥接] 错误：未找到插件源目录: $SOURCE_DIR" >&2
  exit 1
fi

mkdir -p "$(dirname "$TARGET_DIR")"
rm -rf "$TARGET_DIR"
cp -R "$SOURCE_DIR" "$TARGET_DIR"
chmod +x "$TARGET_DIR/hooks/push-event.mjs" \
         "$TARGET_DIR/mcp/server.mjs" \
         "$TARGET_DIR/skills/上线/scripts/go-online.mjs" \
         "$TARGET_DIR/skills/上线/scripts/server.mjs" 2>/dev/null || true

echo "[全息桥接] 已成功安装「全息桌宠与语音中枢桥接」(kemi-holo-bridge v2.3 纯中文版) 至: $TARGET_DIR"
echo "[全息桥接] 纯中文斜杠命令 '/上线'、双目标生命周期钩子与 MCP 工具集已就绪。"
echo "[全息桥接] 可在 KemiHolo 控制台或 ~/.gemini/kemi-cluster.json 中配置远端中枢地址与自定义 PIN（默认 PIN: 123456）。"

if [ "$GO_ONLINE" = "1" ]; then
  node "$TARGET_DIR/skills/上线/scripts/go-online.mjs"
fi
