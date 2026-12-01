#!/usr/bin/env bash
# scripts/restore-db.sh —— 从备份恢复 PostgreSQL（默认恢复到临时库，避免误覆盖生产库）
# 依据：ARCH_SPEC §2.3（RPO ≤24h / RTO ≤4h）、§5、§10.8
#
# 用法：
#   bash scripts/restore-db.sh --latest --target-db kouantong_restore_test
#   bash scripts/restore-db.sh --file artifacts/backup/kouantong-YYYYmmdd-HHMMSS.sql.gz
#
# 安全默认：TARGET_DB 默认 kouantong_restore_test；恢复生产库请显式 --target-db kouantong。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PG_SERVICE="${PG_SERVICE:-postgres}"
PG_USER="${PG_USER:-kouantong}"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/artifacts/backup}"
TARGET_DB="${TARGET_DB:-kouantong_restore_test}"
LATEST=0
FILE=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --latest) LATEST=1 ;;
    --target-db) TARGET_DB="$2"; shift ;;
    --file) FILE="$2"; shift ;;
    -h|--help) echo "usage: restore-db.sh [--latest | --file F] [--target-db NAME]"; exit 0 ;;
    *) FILE="$1" ;;
  esac
  shift
done

# 备份目录分层（P2-9）：优先 daily/，其次 weekly/，最后兼容旧的扁平布局。
if [ -z "$FILE" ] || [ "$LATEST" = "1" ]; then
  FILE="$(ls -1t "$BACKUP_DIR"/daily/kouantong-*.sql.gz "$BACKUP_DIR"/weekly/kouantong-weekly-*.sql.gz "$BACKUP_DIR"/kouantong-*.sql.gz 2>/dev/null | head -1 || true)"
fi
if [ -z "$FILE" ] || [ ! -f "$FILE" ]; then
  echo "[restore] ERROR: 找不到备份文件（$BACKUP_DIR）" >&2
  exit 1
fi

echo "[restore] file=$FILE"
echo "[restore] target-db=$TARGET_DB"
if [ -f "$FILE.sha256" ]; then
  ( cd "$(dirname "$FILE")" && shasum -a 256 -c "$(basename "$FILE").sha256" ) && echo "[restore] sha256 OK"
else
  echo "[restore] warn: 缺少 .sha256 校验文件，跳过"
fi

echo "[restore] recreate target db ..."
docker compose exec -T "$PG_SERVICE" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS $TARGET_DB;"
docker compose exec -T "$PG_SERVICE" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE $TARGET_DB;"
gzip -dc "$FILE" | docker compose exec -T "$PG_SERVICE" psql -U "$PG_USER" -d "$TARGET_DB" -v ON_ERROR_STOP=1 -q >/dev/null

TABLES="$(docker compose exec -T "$PG_SERVICE" psql -U "$PG_USER" -d "$TARGET_DB" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE';")"
echo "[restore] OK tables=$TABLES"
echo "[restore] done"
