#!/usr/bin/env bash
# scripts/install-launchd.sh —— 渲染并安装版本化 launchd 服务单元（审查 P2-10）
#
# 模板：infra/launchd/templates/*.plist.tmpl（占位符 {{ROOT}} {{NODE}} {{LOG_DIR}} {{CLOUDFLARED_BIN}}）
# 启动顺序（也是安装顺序）：api -> h5 -> admin -> worker -> tunnel -> backup
#
# 用法：
#   bash scripts/install-launchd.sh                # 渲染到 ~/Library/LaunchAgents（不加载）
#   bash scripts/install-launchd.sh --load         # 渲染 + launchctl bootstrap/enable（按序）
#   bash scripts/install-launchd.sh --print        # 仅打印渲染结果（校验占位符替换）
#   bash scripts/install-launchd.sh --out DIR      # 指定输出目录
#   bash scripts/install-launchd.sh --only worker  # 仅处理单个单元
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
TMPL_DIR="$ROOT/infra/launchd/templates"
LOG_DIR="${KTT_LOG_DIR:-$ROOT/logs}"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-$(command -v cloudflared || echo /opt/homebrew/bin/cloudflared)}"
OUT_DIR="${KTT_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
UNITS="api h5 admin worker tunnel backup"
ORDER="api h5 admin worker tunnel backup"

PRINT=0
LOAD=0
ONLY=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --print) PRINT=1 ;;
    --load) LOAD=1 ;;
    --out) OUT_DIR="$2"; shift ;;
    --only) ONLY="$2"; shift ;;
    -h|--help) echo "usage: install-launchd.sh [--print] [--load] [--out DIR] [--only UNIT]"; exit 0 ;;
    *) echo "[install-launchd] 未知参数: $1" >&2; exit 2 ;;
  esac
  shift
done

if [ -z "$NODE_BIN" ]; then
  echo "[install-launchd] 未找到 node（可设 NODE_BIN 覆盖）" >&2
  exit 1
fi

render() {
  local template="$1"
  sed \
    -e "s|{{ROOT}}|$ROOT|g" \
    -e "s|{{NODE}}|$NODE_BIN|g" \
    -e "s|{{LOG_DIR}}|$LOG_DIR|g" \
    -e "s|{{CLOUDFLARED_BIN}}|$CLOUDFLARED_BIN|g" \
    "$template"
}

mkdir -p "$LOG_DIR"
if [ "$PRINT" != "1" ]; then
  mkdir -p "$OUT_DIR"
fi

for unit in $ORDER; do
  case " $UNITS " in *" $unit "*) ;; *) continue ;; esac
  if [ -n "$ONLY" ] && [ "$unit" != "$ONLY" ]; then continue; fi
  template="$TMPL_DIR/com.kouantong.$unit.plist.tmpl"
  if [ ! -f "$template" ]; then
    echo "[install-launchd] 缺少模板：$template" >&2
    exit 1
  fi
  rendered="$(render "$template")"
  if printf '%s' "$rendered" | grep -q '{{'; then
    echo "[install-launchd] 渲染后仍残留占位符：$template" >&2
    exit 1
  fi
  if [ "$PRINT" = "1" ]; then
    echo "===== com.kouantong.$unit ====="
    printf '%s\n' "$rendered"
    continue
  fi
  target="$OUT_DIR/com.kouantong.$unit.plist"
  printf '%s\n' "$rendered" > "$target"
  plutil -lint "$target" > /dev/null
  echo "[install-launchd] 已安装 $target"
  if [ "$LOAD" = "1" ]; then
    launchctl bootout "gui/$(id -u)/com.kouantong.$unit" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$target"
    launchctl enable "gui/$(id -u)/com.kouantong.$unit"
    echo "[install-launchd] 已加载 com.kouantong.$unit"
  fi
done

if [ "$PRINT" = "1" ]; then
  exit 0
fi
echo "[install-launchd] 完成（顺序：$ORDER）"
if [ "$LOAD" != "1" ]; then
  echo "[install-launchd] 提示：--load 可加载；或为单个单元执行 launchctl bootstrap gui/$(id -u) <plist>"
fi
