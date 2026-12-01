#!/usr/bin/env bash
# scripts/run-tunnel.sh —— Cloudflare Tunnel 启动包装（审查 P2-10）
#
# 令牌不落库：优先读环境变量 CLOUDFLARE_TUNNEL_TOKEN，其次读 $CLOUDFLARE_TUNNEL_TOKEN_FILE
# （默认 $ROOT/.secrets/cloudflare-tunnel-token，建议 0600，已被 .gitignore 忽略）。
# 通过 TUNNEL_TOKEN 环境变量传给 cloudflared，避免出现在进程参数（ps）中。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-/opt/homebrew/bin/cloudflared}"
TOKEN_FILE="${CLOUDFLARE_TUNNEL_TOKEN_FILE:-$ROOT/.secrets/cloudflare-tunnel-token}"

if [ ! -x "$CLOUDFLARED_BIN" ]; then
  echo "[tunnel] 未找到 cloudflared：$CLOUDFLARED_BIN（可设 CLOUDFLARED_BIN 覆盖）" >&2
  exit 78
fi

TOKEN="${CLOUDFLARE_TUNNEL_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -f "$TOKEN_FILE" ]; then
  TOKEN="$(tr -d '\r\n' < "$TOKEN_FILE")"
fi
if [ -z "$TOKEN" ]; then
  echo "[tunnel] 缺少隧道令牌：设置 CLOUDFLARE_TUNNEL_TOKEN 或写入 $TOKEN_FILE（0600）" >&2
  exit 78
fi

echo "[tunnel] starting cloudflared（$CLOUDFLARED_BIN）"
exec env TUNNEL_TOKEN="$TOKEN" "$CLOUDFLARED_BIN" tunnel --no-autoupdate run
