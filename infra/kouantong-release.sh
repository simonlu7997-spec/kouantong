#!/bin/bash
#
# kouantong-release.sh —— 腾讯云发布/回滚（原子软链 + 健康检查 + 静态同步）
#
# 用法：
#   kouantong-release.sh list
#   kouantong-release.sh current
#   kouantong-release.sh deploy <src-dir> [tag]   # 切软链 + 重启 API + 同步静态
#   kouantong-release.sh rollback [release]       # 回滚到上一版/指定版本（含静态同步）
#   kouantong-release.sh sync-static              # 仅按当前软链重同步静态（幂等）
#
# 同步静态时必须修属主与权限：本地构建产物常见目录 700，
# rsync -a 会原样保留导致 nginx(www-data) 读不到 → 403。
set -euo pipefail
ROOT=/opt/releases/kouantong
LINK=/opt/kouantong
SERVICE=kouantong-api
HEALTH=http://127.0.0.1:3100/health/ready
H5_WWW=/var/www/kouantong-h5
ADMIN_WWW=/var/www/kouantong-admin
KEEP=3

current() { readlink -f "$LINK"; }

health_ok() {
  for _ in $(seq 1 15); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$HEALTH" || true)
    [ "$code" = "200" ] && return 0
    sleep 2
  done
  return 1
}

# 静态产物同步：rsync + 属主/权限修复（幂等，可单独执行）
sync_static_to() {
  local src="$1"
  [ -d "$src/apps/h5/dist" ] || { echo "missing h5 dist: $src/apps/h5/dist"; return 1; }
  [ -d "$src/apps/admin/dist-admin" ] || { echo "missing admin dist: $src/apps/admin/dist-admin"; return 1; }
  sudo rsync -a --delete "$src/apps/h5/dist/" "$H5_WWW/"
  sudo rsync -a --delete "$src/apps/admin/dist-admin/" "$ADMIN_WWW/"
  # 关键：nginx 以 www-data 运行；构建产物常带 700/600，必须放开读权限。
  sudo chown -R www-data:www-data "$H5_WWW" "$ADMIN_WWW"
  sudo chmod -R a+rX "$H5_WWW" "$ADMIN_WWW"
  echo "static synced <- $src"
}

switch_to() {
  local target="$1" prev
  prev="$(current)"
  sudo ln -sfn "$target" "$LINK.new"
  sudo mv -Tf "$LINK.new" "$LINK"
  sudo systemctl restart "$SERVICE"
  if health_ok; then
    echo "OK: $LINK -> $target"
    # 先确认软链已指向新版本，再同步静态，避免把旧 dist 推到 /var/www
    sync_static_to "$target" || echo "WARN: static sync failed (release switched)"
    return 0
  fi
  echo "HEALTH CHECK FAILED: $target"
  return 1
}

cmd_list() {
  echo 'releases:'
  ls -1dt "$ROOT"/*/ 2>/dev/null | sed 's|/$||' | while read -r d; do
    mark=''; [ "$d" = "$(current)" ] && mark=' *current'
    echo "  $(basename "$d")$mark"
  done
}

cmd_deploy() {
  local src="${1:-}" tag="${2:-$(date +%Y%m%d-%H%M%S)}"
  [ -n "$src" ] && [ -d "$src" ] || { echo "usage: $0 deploy <src-dir> [tag]"; exit 1; }
  local dst="$ROOT/$tag" prev; prev="$(current)"
  [ -e "$dst" ] && { echo "release exists: $dst"; exit 1; }
  echo "creating $dst"
  sudo install -d -m 755 -o ubuntu -g ubuntu "$dst"
  sudo rsync -a --delete --exclude '.git' "$src"/ "$dst"/
  sudo cp "$prev/.env" "$dst/.env"
  sudo chown -R ubuntu:ubuntu "$dst"
  sudo chmod 600 "$dst/.env"
  if ! switch_to "$dst"; then echo "auto rollback -> $prev"; switch_to "$prev" || true; exit 1; fi
  ls -1dt "$ROOT"/*/ | sed 's|/$||' | tail -n +$((KEEP+1)) | while read -r old; do
    [ "$old" = "$(current)" ] && continue
    echo "prune $old"; sudo rm -rf "$old"
  done
}

cmd_rollback() {
  local target="${1:-}"
  if [ -z "$target" ]; then
    target=$(ls -1dt "$ROOT"/*/ | sed 's|/$||' | grep -v "^$(current)$" | head -1)
  fi
  [ -n "$target" ] && [ -d "$target" ] || { echo 'no previous release'; exit 1; }
  switch_to "$target"
}

case "${1:-list}" in
  list) cmd_list ;;
  deploy) shift; cmd_deploy "$@" ;;
  rollback) shift; cmd_rollback "$@" ;;
  current) current ;;
  sync-static) sync_static_to "$(current)" ;;
  *) echo "usage: $0 {list|current|deploy <src> [tag]|rollback [release]|sync-static}"; exit 1 ;;
esac
