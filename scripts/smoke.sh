#!/usr/bin/env bash
# scripts/smoke.sh —— 全链路冒烟（ARCH_SPEC §9 Task 24 / §10.8）
# 覆盖：API 健康探针、H5 静态可访问、匿名登录（会话）、一次真实对话、埋点接收
#
# 用法：
#   bash scripts/smoke.sh
#   bash scripts/smoke.sh --base-url http://127.0.0.1:3100 --h5-url http://127.0.0.1:3401
#   bash scripts/smoke.sh --public-url https://kouantong.pect-dapp.io
#
# 依赖：jq、uuidgen、curl。退出码：0 全通过；1 存在失败。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BASE_URL="http://127.0.0.1:3100"
H5_URL="http://127.0.0.1:3401"
PUBLIC_URL=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --base-url) BASE_URL="$2"; shift ;;
    --h5-url) H5_URL="$2"; shift ;;
    --public-url) PUBLIC_URL="$2"; shift ;;
    -h|--help) echo "usage: smoke.sh [--base-url URL] [--h5-url URL] [--public-url URL]"; exit 0 ;;
    *) echo "[smoke] 未知参数: $1" >&2; exit 2 ;;
  esac
  shift
done

API="$BASE_URL/api/v1"
PASS=0
FAIL=0
JAR="$(mktemp)"
trap 'rm -f "$JAR"' EXIT

ok()  { echo "  ok    $1 ($2)"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL  $1 (expected=$2 got=$3)"; FAIL=$((FAIL + 1)); }
code() { curl -s -o /dev/null -w '%{http_code}' -m 20 "$@"; }
uuid() { uuidgen | tr 'A-Z' 'a-z'; }

echo "== 1. API 健康探针 =="
c="$(code "$BASE_URL/health/live")";  [ "$c" = "200" ] && ok "GET /health/live" "$c"  || bad "GET /health/live" 200 "$c"
c="$(code "$BASE_URL/health/ready")"; [ "$c" = "200" ] && ok "GET /health/ready" "$c" || bad "GET /health/ready" 200 "$c"

echo "== 2. H5 静态可访问 =="
c="$(code "$H5_URL/")"; [ "$c" = "200" ] && ok "GET $H5_URL/" "$c" || bad "GET $H5_URL/" 200 "$c"
H5BODY="$(curl -s -m 20 "$H5_URL/" | head -c 200)"
case "$H5BODY" in *"<div id=\"root\""*|*"<!doctype html"*|*"<!DOCTYPE html"*) ok "H5 返回 HTML 文档" "yes" ;; *) bad "H5 返回 HTML 文档" "html" "no" ;; esac

echo "== 3. 匿名登录（创建访客会话）=="
RESP="$(curl -s -m 20 -c "$JAR" -H 'content-type: application/json' -d '{"locale":"zh-CN","channel":"h5"}' "$API/sessions/anonymous")"
VID="$(printf '%s' "$RESP" | jq -r '.data.visitorId // empty')"
[ -n "$VID" ] && ok "POST /sessions/anonymous" "visitorId=${VID:0:8}" || bad "POST /sessions/anonymous" "visitorId" "$RESP"

echo "== 4. 真实对话（创建会话 + 一轮消息）=="
CKEY="$(uuid)"
CRESP="$(curl -s -m 30 -b "$JAR" -H 'content-type: application/json' -H "Idempotency-Key: $CKEY" -d '{"locale":"zh-CN","channel":"h5"}' "$API/conversations")"
CID="$(printf '%s' "$CRESP" | jq -r '.data.conversationId // empty')"
[ -n "$CID" ] && ok "POST /conversations" "conversationId=${CID:0:8}" || bad "POST /conversations" "conversationId" "$CRESP"
if [ -n "$CID" ]; then
  MID="$(uuid)"
  MRESP="$(curl -s -m 30 -b "$JAR" -H 'content-type: application/json' -d "{\"clientMessageId\":\"$MID\",\"text\":\"找一家霍尔果斯的宾馆\"}" "$API/conversations/$CID/messages")"
  if printf '%s' "$MRESP" | jq -e '.data' >/dev/null 2>&1; then
    ok "POST /conversations/:id/messages" "$(printf '%s' "$MRESP" | jq -r '.data.state // .data.intent // "data"')"
  else
    bad "POST /conversations/:id/messages" "data" "$MRESP"
  fi
fi

echo "== 5. 埋点批量接收 =="
EID="$(uuid)"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
EV="$(jq -n --arg eid "$EID" --arg sid "$VID" --arg t "$NOW" '{events:[{eventId:$eid,sessionId:$sid,eventName:"conversation_started",occurredAt:$t,locale:"zh-CN",properties:{source:"smoke"}}]}')"
ARESP="$(curl -s -m 20 -b "$JAR" -H 'content-type: application/json' -d "$EV" "$API/events/batch")"
ACC="$(printf '%s' "$ARESP" | jq -r '.data.accepted // 0')"
[ "$ACC" -ge 1 ] 2>/dev/null && ok "POST /events/batch" "accepted=$ACC" || bad "POST /events/batch" "accepted>=1" "$ARESP"

if [ -n "$PUBLIC_URL" ]; then
  echo "== 6. 公网入口 =="
  c="$(code "$PUBLIC_URL")"; [ "$c" = "200" ] && ok "GET $PUBLIC_URL" "$c" || bad "GET $PUBLIC_URL" 200 "$c"
fi

echo "== smoke summary: pass=$PASS fail=$FAIL =="
[ "$FAIL" -eq 0 ] || exit 1
echo "[smoke] ALL PASS"
