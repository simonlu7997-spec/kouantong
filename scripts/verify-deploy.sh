#!/usr/bin/env bash
# scripts/verify-deploy.sh —— 一次性部署验收（审查 P2-10）
#
# 口径：端口 / 进程 / 心跳 / 日志目录 / 重启策略。
#   * 进程与重启策略：launchctl print 的 state=运行 + installed plist 的 KeepAlive/StartCalendarInterval
#   * 端口：api(3100)/health/live、h5(3401)/
#   * 心跳：独立 worker 进程写入的 WORKER_HEARTBEAT_FILE 新鲜度
#   * 日志目录：$ROOT/logs 存在且可写
#
# 用法：bash scripts/verify-deploy.sh
# 退出码：0 全部通过；1 存在失败项。
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

AGENTS_DIR="${KTT_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
LOG_DIR="${KTT_LOG_DIR:-$ROOT/logs}"
HEARTBEAT_FILE="${WORKER_HEARTBEAT_FILE:-$LOG_DIR/worker-heartbeat.json}"
STALE_MS="${WORKER_HEARTBEAT_STALE_MS:-30000}"
RESIDENT_UNITS="api h5 worker tunnel"
UID_NUM="$(id -u)"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf '  ok    %s (%s)\n' "$1" "$2"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL  %s (%s)\n' "$1" "$2"; }

echo "== 部署验收：启动顺序 api -> h5 -> worker -> tunnel -> backup =="

echo "== 1. 日志目录 =="
if [ -d "$LOG_DIR" ] && [ -w "$LOG_DIR" ]; then
  ok "日志目录可写" "$LOG_DIR"
else
  bad "日志目录不可用" "$LOG_DIR"
fi

echo "== 2. 常驻服务单元（进程 + 重启策略）=="
for unit in $RESIDENT_UNITS; do
  plist="$AGENTS_DIR/com.kouantong.$unit.plist"
  if [ ! -f "$plist" ]; then
    bad "com.kouantong.$unit plist 未安装" "$plist"
    continue
  fi
  state="$(launchctl print "gui/$UID_NUM/com.kouantong.$unit" 2>/dev/null | awk -F'= ' '/^\tstate = /{print $2; exit}')"
  if [ "$state" = "running" ]; then
    ok "com.kouantong.$unit 运行中" "state=$state"
  else
    bad "com.kouantong.$unit 未运行" "state=${state:-not-loaded}"
  fi
  keepalive="$(plutil -extract KeepAlive raw -o - "$plist" 2>/dev/null || echo '')"
  if [ "$keepalive" = "true" ]; then
    ok "com.kouantong.$unit 重启策略" "KeepAlive=true"
  else
    bad "com.kouantong.$unit 重启策略缺失" "KeepAlive=$keepalive"
  fi
done

echo "== 3. 端口 =="
api_code="$(curl -s -o /dev/null -w '%{http_code}' -m 5 http://127.0.0.1:3100/health/live || echo 000)"
[ "$api_code" = "200" ] && ok "API /health/live" "$api_code" || bad "API /health/live" "$api_code"
h5_code="$(curl -s -o /dev/null -w '%{http_code}' -m 5 http://127.0.0.1:3401/ || echo 000)"
[ "$h5_code" = "200" ] && ok "H5 :3401/" "$h5_code" || bad "H5 :3401/" "$h5_code"

echo "== 4. 独立 worker 心跳 =="
if [ -f "$HEARTBEAT_FILE" ]; then
  age="$(node -e '
    const fs = require("node:fs");
    try {
      const snap = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (!snap.lastTickAt) { process.stdout.write("null"); process.exit(0); }
      process.stdout.write(String(Date.now() - new Date(snap.lastTickAt).getTime()));
    } catch { process.stdout.write("invalid"); }
  ' "$HEARTBEAT_FILE")"
  if [ "$age" != "null" ] && [ "$age" != "invalid" ] && [ "$age" -le "$STALE_MS" ] 2>/dev/null; then
    ok "worker 心跳新鲜" "age=${age}ms <= ${STALE_MS}ms"
  else
    bad "worker 心跳过期/不可解析" "age=$age (staleMs=$STALE_MS)"
  fi
else
  bad "worker 心跳文件缺失" "$HEARTBEAT_FILE"
fi

echo "== 5. 备份调度与产物 =="
backup_plist="$AGENTS_DIR/com.kouantong.backup.plist"
if [ -f "$backup_plist" ]; then
  minute="$(plutil -extract StartCalendarInterval.Minute raw -o - "$backup_plist" 2>/dev/null || echo '')"
  [ -n "$minute" ] && ok "com.kouantong.backup 调度已安装" "Minute=$minute" || bad "backup 调度缺失" "$backup_plist"
else
  bad "com.kouantong.backup plist 未安装" "$backup_plist"
fi
latest_daily="$(ls -1t "$ROOT"/artifacts/backup/daily/kouantong-*.sql.gz 2>/dev/null | head -1 || true)"
[ -n "$latest_daily" ] && ok "存在每日备份产物" "$(basename "$latest_daily")" || bad "无每日备份产物" "$ROOT/artifacts/backup/daily"
latest_drill="$(ls -1t "$ROOT"/artifacts/backup/restore-drills/restore-drill-*.json 2>/dev/null | head -1 || true)"
[ -n "$latest_drill" ] && ok "存在恢复演练产物" "$(basename "$latest_drill")" || bad "无恢复演练产物" "$ROOT/artifacts/backup/restore-drills"

echo "== 部署验收汇总：pass=$PASS fail=$FAIL =="
[ "$FAIL" -eq 0 ] || exit 1
echo "[verify-deploy] ALL PASS"
