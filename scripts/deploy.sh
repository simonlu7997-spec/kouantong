#!/usr/bin/env bash
#
# scripts/deploy.sh —— 口岸通统一部署
#
# 做什么：构建 H5 + 后台 → 重启 launchd 服务 → 冒烟检查
# 不做什么：不跑数据库迁移（迁移必须人工确认后执行）
#
# 用法：
#   pnpm run deploy:all                    # 构建 H5 + 后台，重启 h5/admin/api
#   DEPLOY_SKIP_API=1 pnpm run deploy:all  # 只重启前端服务（后端代码没变时）
#   DEPLOY_SKIP_PUBLIC=1 pnpm run deploy:all  # 跳过公网探活（仅本机验证）
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

UID_NUM="$(id -u)"

step() { printf '\n== %s ==\n' "$1"; }

step "1/5 构建 H5"
pnpm --filter @ktt/h5 build

step "2/5 构建后台"
pnpm --filter @ktt/admin build

step "3/5 重启服务"
launchctl kickstart -k "gui/$UID_NUM/com.kouantong.h5"
launchctl kickstart -k "gui/$UID_NUM/com.kouantong.admin"
if [ "${DEPLOY_SKIP_API:-0}" != "1" ]; then
  launchctl kickstart -k "gui/$UID_NUM/com.kouantong.api"
else
  echo "（已跳过 API 重启：DEPLOY_SKIP_API=1）"
fi

step "4/5 等待服务就绪"
sleep 3

step "5/5 冒烟检查"
check() {
  local name="$1" url="$2" code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url" || true)"
  if [ "$code" != "200" ]; then
    echo "✗ $name -> $code ($url)"
    exit 1
  fi
  echo "✓ $name -> 200"
}

check "H5 (local)"    "http://127.0.0.1:3401/"
check "Admin (local)" "http://127.0.0.1:3402/"
check "API ready"     "http://127.0.0.1:3100/health/ready"
if [ "${DEPLOY_SKIP_PUBLIC:-0}" != "1" ]; then
  check "H5 (public)" "https://kouantong.pect-dapp.io/"
else
  echo "（已跳过公网探活：DEPLOY_SKIP_PUBLIC=1）"
fi

printf '\n部署完成 ✅\n'
