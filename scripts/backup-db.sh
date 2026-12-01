#!/usr/bin/env bash
# scripts/backup-db.sh —— PostgreSQL 逻辑备份 + 完整性校验 + 保留策略 + 恢复演练（ARCH_SPEC §2.3 / §10.8 / 审查 P2-9）
#
# 目录与保留（方案 A：daily / weekly 分层）：
#   $BACKUP_DIR/daily/kouantong-<ts>.sql.gz              保留最近 BACKUP_RETAIN_DAILY（默认 7）份
#   $BACKUP_DIR/weekly/kouantong-weekly-<ts>.sql.gz      保留最近 BACKUP_RETAIN_WEEKLY（默认 4）份
#   $BACKUP_DIR/restore-drills/restore-drill-<ts>.json   恢复演练产物（耗时/表数/vector 扩展/业务校验）
#
# 用法：
#   bash scripts/backup-db.sh                  # 日备 + 完整性校验；每周备份日同时写 weekly 并自动恢复演练
#   bash scripts/backup-db.sh --weekly         # 强制写 weekly 快照
#   bash scripts/backup-db.sh --drill          # 强制恢复演练（旧参数 --verify-restore 同义）
#   bash scripts/backup-db.sh --no-drill       # 跳过自动恢复演练
#   BACKUP_DIR=/path bash scripts/backup-db.sh
#
# 告警：设置 BACKUP_ALERT_CMD 时，任一步失败会执行该命令并传入错误摘要（退出码仍为非 0）。
# 依赖：Docker Compose 中的 postgres 服务（127.0.0.1:5432 回环）。退出码：0 成功；非 0 失败。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PG_SERVICE="${PG_SERVICE:-postgres}"
PG_USER="${PG_USER:-kouantong}"
PG_DB="${PG_DB:-kouantong}"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/artifacts/backup}"
DAILY_DIR="$BACKUP_DIR/daily"
WEEKLY_DIR="$BACKUP_DIR/weekly"
DRILL_DIR="$BACKUP_DIR/restore-drills"
RETAIN_DAILY="${BACKUP_RETAIN_DAILY:-7}"
RETAIN_WEEKLY="${BACKUP_RETAIN_WEEKLY:-4}"
WEEKLY_DOW="${BACKUP_WEEKLY_DOW:-7}"          # 1=周一 … 7=周日
VERIFY_DB="${VERIFY_DB:-kouantong_restore_test}"
ALERT_CMD="${BACKUP_ALERT_CMD:-}"
FORCE_WEEKLY=0
FORCE_DRILL=0
NO_DRILL=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --weekly) FORCE_WEEKLY=1 ;;
    --drill|--verify-restore) FORCE_DRILL=1 ;;
    --no-drill) NO_DRILL=1 ;;
    --out) BACKUP_DIR="$2"; DAILY_DIR="$BACKUP_DIR/daily"; WEEKLY_DIR="$BACKUP_DIR/weekly"; DRILL_DIR="$BACKUP_DIR/restore-drills"; shift ;;
    -h|--help) echo "usage: backup-db.sh [--weekly] [--drill] [--no-drill] [--out DIR]"; exit 0 ;;
    *) echo "[backup] 未知参数: $1" >&2; exit 2 ;;
  esac
  shift
done

sql() { docker compose exec -T "$PG_SERVICE" psql -U "$PG_USER" -d "$1" -v ON_ERROR_STOP=1 -tAc "$2"; }
now_ms() { node -e 'process.stdout.write(String(Date.now()))'; }
alert() {
  local message="$1"
  echo "[backup] ALERT: $message" >&2
  if [ -n "$ALERT_CMD" ]; then
    echo "[backup] 执行告警命令: $ALERT_CMD"
    BACKUP_ALERT_MESSAGE="$message" bash -c "$ALERT_CMD" || echo "[backup] 告警命令自身失败（忽略）" >&2
  fi
}
fail() { alert "$1"; exit 1; }

mkdir -p "$DAILY_DIR" "$WEEKLY_DIR" "$DRILL_DIR"

echo "[backup] service=$PG_SERVICE db=$PG_DB dir=$BACKUP_DIR"
TS="$(date +%Y%m%d-%H%M%S)"
DAILY_FILE="$DAILY_DIR/kouantong-$TS.sql.gz"
TMP="${DAILY_FILE%.gz}.tmp"

echo "[backup] dumping -> $DAILY_FILE"
if ! docker compose exec -T "$PG_SERVICE" pg_dump -U "$PG_USER" -d "$PG_DB" --no-owner --no-privileges > "$TMP"; then
  rm -f "$TMP"
  fail "pg_dump 执行失败"
fi
if [ ! -s "$TMP" ]; then
  rm -f "$TMP"
  fail "pg_dump 输出为空，备份失败"
fi
gzip -9 -c "$TMP" > "$DAILY_FILE"
rm -f "$TMP"

SIZE="$(stat -f%z "$DAILY_FILE")"
SUM="$(shasum -a 256 "$DAILY_FILE" | awk '{print $1}')"
printf '%s  %s\n' "$SUM" "$(basename "$DAILY_FILE")" > "$DAILY_FILE.sha256"
echo "[backup] file=$DAILY_FILE size=${SIZE}B sha256=${SUM:0:16}..."

echo "[backup] integrity check (gzip -t + dump complete marker)"
gzip -t "$DAILY_FILE" || fail "gzip 校验失败"
if ! gzip -dc "$DAILY_FILE" | tail -20 | grep -q "PostgreSQL database dump complete"; then
  fail "备份缺少完成标记，疑似截断"
fi
echo "[backup] integrity OK"

DOW="$(date +%u)"
WEEKLY_FILE=""
if [ "$FORCE_WEEKLY" = "1" ] || [ "$DOW" = "$WEEKLY_DOW" ]; then
  WEEKLY_FILE="$WEEKLY_DIR/kouantong-weekly-$TS.sql.gz"
  cp "$DAILY_FILE" "$WEEKLY_FILE"
  cp "$DAILY_FILE.sha256" "$WEEKLY_FILE.sha256"
  printf '%s  %s\n' "$SUM" "$(basename "$WEEKLY_FILE")" > "$WEEKLY_FILE.sha256"
  echo "[backup] weekly snapshot -> $WEEKLY_FILE"
else
  echo "[backup] 今日非每周备份日（DOW=$DOW，可 --weekly 强制）"
fi

echo "[backup] retention: daily 保留 $RETAIN_DAILY 份、weekly 保留 $RETAIN_WEEKLY 份"
{ ls -1t "$DAILY_DIR"/kouantong-*.sql.gz 2>/dev/null || true; } | tail -n "+$((RETAIN_DAILY + 1))" | while IFS= read -r old; do
  rm -f "$old" "$old.sha256"
  echo "[backup] 清理旧日备 $old"
done
{ ls -1t "$WEEKLY_DIR"/kouantong-weekly-*.sql.gz 2>/dev/null || true; } | tail -n "+$((RETAIN_WEEKLY + 1))" | while IFS= read -r old; do
  rm -f "$old" "$old.sha256"
  echo "[backup] 清理旧周备 $old"
done

run_drill() {
  local file="$1"
  local label="$2"
  local artifact="$DRILL_DIR/restore-drill-$label.json"
  echo "[drill] 恢复到临时库 $VERIFY_DB（来源 $file）"
  local started finished duration
  started="$(now_ms)"
  sql postgres "DROP DATABASE IF EXISTS $VERIFY_DB;" > /dev/null
  sql postgres "CREATE DATABASE $VERIFY_DB;" > /dev/null
  if ! gzip -dc "$file" | docker compose exec -T "$PG_SERVICE" psql -U "$PG_USER" -d "$VERIFY_DB" -v ON_ERROR_STOP=1 -q > /dev/null; then
    rm -f "$artifact"
    fail "恢复到临时库失败"
  fi
  finished="$(now_ms)"
  duration="$((finished - started))"

  local tables vec checks_ok=1
  tables="$(sql "$VERIFY_DB" "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE';")"
  vec="$(sql "$VERIFY_DB" "SELECT count(*) FROM pg_extension WHERE extname='vector';")"

  # 业务校验：迁移账本非空、外键引用无悬空、库存守恒无越界（均为“应为 0 或正数”的确定性断言）。
  local ledger orphans inventory
  ledger="$(sql "$VERIFY_DB" "SELECT count(*) FROM schema_migrations;")"
  orphans="$(sql "$VERIFY_DB" "SELECT count(*) FROM leads l WHERE l.conversation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = l.conversation_id);")"
  inventory="$(sql "$VERIFY_DB" "SELECT count(*) FROM hotel_room_inventory WHERE available_rooms < 0 OR held_rooms < 0 OR available_rooms + held_rooms > total_rooms;")"

  [ "$tables" -ge 1 ] || checks_ok=0
  [ "$vec" = "1" ] || checks_ok=0
  [ "$ledger" -ge 1 ] || checks_ok=0
  [ "$orphans" = "0" ] || checks_ok=0
  [ "$inventory" = "0" ] || checks_ok=0

  local status="ok"
  [ "$checks_ok" = "1" ] || status="failed"
  cat > "$artifact" <<JSON
{
  "status": "$status",
  "backupFile": "$(basename "$file")",
  "startedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "durationMs": $duration,
  "tables": $tables,
  "vectorExtension": $vec,
  "businessChecks": {
    "migrationLedgerRows": $ledger,
    "danglingLeadConversations": $orphans,
    "inventoryViolations": $inventory
  }
}
JSON
  echo "[drill] 恢复耗时 ${duration}ms tables=$tables vector_ext=$vec"
  echo "[drill] 业务校验：ledger=$ledger 悬空线索引用=$orphans 库存越界=$inventory"
  echo "[drill] 产物 $artifact"

  sql postgres "DROP DATABASE IF EXISTS $VERIFY_DB;" > /dev/null
  [ "$checks_ok" = "1" ] || fail "恢复演练校验失败（见 $artifact）"
}

if [ "$FORCE_DRILL" = "1" ] || { [ "$NO_DRILL" != "1" ] && [ -n "$WEEKLY_FILE" ]; }; then
  run_drill "$DAILY_FILE" "$TS"
elif [ "$NO_DRILL" != "1" ]; then
  echo "[drill] 今日非演练日（每周随 weekly 快照执行；--drill 可强制）"
fi

echo "[backup] done: $DAILY_FILE"
