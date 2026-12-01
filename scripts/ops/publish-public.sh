#!/usr/bin/env bash
#
# publish-public.sh —— 把开发仓库当前 HEAD 发布到公开快照仓库。
#
# 背景：公开仓库只保留单提交快照（历史里曾有凭据，不能直接推全量历史）。
# 用法：
#   scripts/ops/publish-public.sh            # 同步并推送
#   scripts/ops/publish-public.sh --dry-run  # 只做导出与安全检查，不提交不推送
#
# 可覆盖的环境变量：
#   PUBLIC_REPO_URL  公开仓库地址（默认 simonlu7997-spec/kouantong）
#   PUBLIC_WORKDIR   公开快照工作目录（默认 ~/kouantong-public）
#
set -euo pipefail

DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PUB_URL="${PUBLIC_REPO_URL:-https://github.com/simonlu7997-spec/kouantong.git}"
PUB_DIR="${PUBLIC_WORKDIR:-$HOME/kouantong-public}"
BRANCH="${PUBLIC_BRANCH:-main}"

log() { printf '%s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ -d "$SRC/.git" ] || die "$SRC 不是 git 仓库"
git -C "$SRC" rev-parse --verify HEAD >/dev/null 2>&1 || die "开发仓库没有提交"

SRC_SHA=$(git -C "$SRC" rev-parse --short HEAD)
SRC_SUBJECT=$(git -C "$SRC" log -1 --pretty=%s)
log "source: $SRC_SHA  $SRC_SUBJECT"

if ! git -C "$SRC" diff --quiet || ! git -C "$SRC" diff --cached --quiet; then
  log "WARN: 开发仓库有未提交改动，本次只发布已提交的 HEAD"
fi

# 1) 导出 HEAD 到临时目录
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
git -C "$SRC" archive HEAD | tar -x -C "$TMP"
log "exported files: $(find "$TMP" -type f | wc -l | tr -d ' ')"

# 2) 安全闸门：任何一条命中就中止
fail=0
while IFS= read -r f; do
  case "$f" in
    */.env.example) continue ;;
  esac
  log "SECRET: 发现环境文件 $f"; fail=1
done < <(find "$TMP" -type f \( -name '.env' -o -name '.env.*' \) -print)

if grep -rIlE 'BEGIN [A-Z ]*PRIVATE KEY' "$TMP" >/dev/null 2>&1; then
  log "SECRET: 发现私钥块"; grep -rIlE 'BEGIN [A-Z ]*PRIVATE KEY' "$TMP" | head -5; fail=1
fi

if grep -rIlE 'postgres(ql)?://[^:@/[:space:]"'"'"']+:[^@/[:space:]"'"'"']+@' "$TMP" >/dev/null 2>&1; then
  log "SECRET: 发现带密码的数据库连接串"
  grep -rIlE 'postgres(ql)?://[^:@/[:space:]"'"'"']+:[^@/[:space:]"'"'"']+@' "$TMP" | head -5
  fail=1
fi

if grep -rIlE 'sk-[A-Za-z0-9]{20,}' "$TMP" >/dev/null 2>&1; then
  log "SECRET: 发现疑似 API Key"; grep -rIlE 'sk-[A-Za-z0-9]{20,}' "$TMP" | head -5; fail=1
fi

[ "$fail" -eq 0 ] || die "安全检查未通过，已中止（未提交、未推送）"
log "security check: OK"

if [ "$DRY_RUN" -eq 1 ]; then
  log "dry-run: 跳过提交与推送"
  exit 0
fi

# 3) 准备公开快照工作目录
if [ ! -d "$PUB_DIR/.git" ]; then
  log "clone: $PUB_URL -> $PUB_DIR"
  git clone "$PUB_URL" "$PUB_DIR"
fi
git -C "$PUB_DIR" fetch origin "$BRANCH" --quiet || true
git -C "$PUB_DIR" checkout "$BRANCH" --quiet 2>/dev/null || git -C "$PUB_DIR" checkout -b "$BRANCH"
git -C "$PUB_DIR" reset --hard "origin/$BRANCH" --quiet 2>/dev/null || true

# 4) 用导出内容覆盖工作区（保留 .git）
find "$PUB_DIR" -mindepth 1 -maxdepth 1 ! -name '.git' -exec rm -rf {} +
cp -a "$TMP"/. "$PUB_DIR"/

# 5) 无变化则不提交
if git -C "$PUB_DIR" diff --quiet && [ -z "$(git -C "$PUB_DIR" status --porcelain)" ]; then
  log "no changes: 公开仓库已是最新（$SRC_SHA）"
  exit 0
fi

git -C "$PUB_DIR" add -A
git -C "$PUB_DIR" -c user.name="publish-bot" -c user.email="publish-bot@users.noreply.github.com" \
  commit -q -m "Sync public snapshot: $SRC_SHA $SRC_SUBJECT"
log "committed: $(git -C "$PUB_DIR" rev-parse --short HEAD)"

git -C "$PUB_DIR" push origin "$BRANCH" 2>&1 | tail -3
log "published: $SRC_SHA -> $(git -C "$PUB_DIR" rev-parse --short HEAD) on $PUB_URL ($BRANCH)"
