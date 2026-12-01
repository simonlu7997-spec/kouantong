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

# 静态产物完整性自检：index.html 引用的 assets 必须真实存在且非空。
# 缺文件时 nginx 的 SPA fallback 会把 index.html 当 JS 返回（200 但是 HTML），
# 浏览器模块加载失败 —— 前端表现为白屏，肉眼很难第一眼看出是产物缺失。
verify_static() {
  local dir="$1" label="$2" html missing=0 total=0 ref rel
  html="$dir/index.html"
  if [ ! -s "$html" ]; then
    echo "STATIC CHECK FAILED: $label 缺少 index.html"
    return 1
  fi
  while IFS= read -r ref; do
    [ -z "$ref" ] && continue
    total=$((total + 1))
    # 兼容三种引用形态：assets/x、/assets/x、/admin/assets/x
    rel="${ref#/}"
    rel="${rel#admin/}"
    if [ ! -s "$dir/$rel" ]; then
      echo "STATIC CHECK MISSING: $label -> $rel"
      missing=$((missing + 1))
    fi
  done < <(grep -oE '(src|href)="[^"]*assets/[^"]+"' "$html" 2>/dev/null | sed -E 's/.*="([^"]+)".*/\1/' | sort -u || true)
  if [ "$total" -eq 0 ]; then
    echo "STATIC CHECK FAILED: $label 的 index.html 没有任何 assets 引用"
    return 1
  fi
  if [ "$missing" -gt 0 ]; then
    echo "STATIC CHECK FAILED: $label 有 $missing 个资源缺失（检查产物是否完整上传）"
    return 1
  fi
  echo "static check OK: $label ($total 个资源)"
}

# 产物完整性校验（2026-11-20 白屏事故根治）：
# 仅判断「文件存在」无法发现截断（主包少 418KB 仍会通过）。
# 构建时生成 manifest.json（路径 + 字节数 + sha256），此处逐文件比对。
verify_manifest() {
  # 注意：local 会先声明全部变量名再赋值，不能写 local a="$1" b="$a"（set -u 下报 unbound）
  local dir="$1"
  local label="$2"
  local manifest="$dir/manifest.json"
  if [ ! -s "$manifest" ]; then
    echo "WARN: $label 缺少 manifest.json，退化为存在性检查（建议重新构建）"
    verify_static "$dir" "$label" || return 1
    return 0
  fi
  local node_bin="${NODE_BIN:-node}"
  "$node_bin" -e '
    const { readFileSync, existsSync } = require("node:fs");
    const { createHash } = require("node:crypto");
    const path = require("node:path");
    const [dir, label] = process.argv.slice(1);
    const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8"));
    let bad = 0;
    for (const entry of manifest.files) {
      const full = path.join(dir, entry.path);
      if (!existsSync(full)) { console.error("MISSING " + label + " " + entry.path); bad++; continue; }
      const buf = readFileSync(full);
      if (buf.length !== entry.bytes) {
        console.error("SIZE " + label + " " + entry.path + " " + buf.length + " != " + entry.bytes);
        bad++;
        continue;
      }
      const sha = createHash("sha256").update(buf).digest("hex");
      if (sha !== entry.sha256) { console.error("SHA " + label + " " + entry.path); bad++; }
    }
    if (bad > 0) { console.error("MANIFEST CHECK FAILED: " + label + " 有 " + bad + " 个文件不一致"); process.exit(1); }
    console.log("manifest check OK: " + label + " (" + manifest.fileCount + " 个文件, " + manifest.totalBytes + " 字节)");
  ' "$dir" "$label"
}

# 静态产物同步：rsync + 属主/权限修复（幂等，可单独执行）
sync_static_to() {
  local src="$1"
  [ -d "$src/apps/h5/dist" ] || { echo "missing h5 dist: $src/apps/h5/dist"; return 1; }
  [ -d "$src/apps/admin/dist-admin" ] || { echo "missing admin dist: $src/apps/admin/dist-admin"; return 1; }
  # 2026-11-20 事故护栏：先自检源产物，再覆盖线上。
  # 背景：发布目录里 h5 dist 只有 1 个 chunk 时，sync 会把不完整 index.html 推上线，
  # 并因 --delete 清掉旧 assets，导致白屏。自检不过直接中止，不动线上。
  verify_manifest "$src/apps/h5/dist" "h5(src)" || { echo "ABORT: 源产物校验未通过，未同步线上"; return 1; }
  verify_manifest "$src/apps/admin/dist-admin" "admin(src)" || { echo "ABORT: 源产物校验未通过，未同步线上"; return 1; }
  sudo rsync -a --delete "$src/apps/h5/dist/" "$H5_WWW/"
  sudo rsync -a --delete "$src/apps/admin/dist-admin/" "$ADMIN_WWW/"
  # 关键：nginx 以 www-data 运行；构建产物常带 700/600，必须放开读权限。
  sudo chown -R www-data:www-data "$H5_WWW" "$ADMIN_WWW"
  sudo chmod -R a+rX "$H5_WWW" "$ADMIN_WWW"
  echo "static synced <- $src"
  verify_manifest "$H5_WWW" "h5(www)" || return 1
  verify_manifest "$ADMIN_WWW" "admin(www)" || return 1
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

# 校验上传完整：远端字节数必须等于本地字节数。
# 背景：scp 返回 0 只代表命令执行完，不代表文件完整 —— 2026-11-13 的白屏
# 就是 h5 产物只传了一部分（index.html 是新的、assets 缺文件）。
cmd_verify_archive() {
  local file="${1:-}" expected="${2:-}" expected_sha="${3:-}"
  if [ -z "$file" ] || [ -z "$expected" ]; then
    echo "usage: $0 verify-archive <file> <expected-bytes> [expected-sha256]"
    return 1
  fi
  if [ ! -f "$file" ]; then
    echo "SIZE CHECK FAILED: $file 不存在"
    return 1
  fi
  local actual
  actual=$(stat -c%s "$file" 2>/dev/null || stat -f%z "$file")
  if [ "$actual" != "$expected" ]; then
    echo "SIZE CHECK FAILED: $(basename "$file") 实际 $actual 字节，预期 $expected 字节（上传不完整，请重传）"
    return 1
  fi
  echo "size check OK: $(basename "$file") ($actual bytes)"

  # 可选：内容强校验。字节数相同仍可能内容损坏（概率极低，但哈希是唯一证明）。
  # 传了第三个参数才校验，兼容既有调用。
  if [ -n "$expected_sha" ]; then
    local actual_sha
    actual_sha=$(sha256sum "$file" | awk '{print $1}')
    if [ "$actual_sha" != "$expected_sha" ]; then
      echo "SHA256 CHECK FAILED: $(basename "$file") 实际 $actual_sha，预期 $expected_sha"
      return 1
    fi
    echo "sha256 check OK: $(basename "$file") ($actual_sha)"
  fi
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
  verify-archive) shift; cmd_verify_archive "$@" ;;
  *) echo "usage: $0 {list|current|deploy <src> [tag]|rollback [release]|sync-static|verify-archive <file> <expected-bytes> [expected-sha256]}"; exit 1 ;;
esac
