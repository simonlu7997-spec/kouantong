#!/usr/bin/env bash
# scripts/verify.sh —— 一键聚合验收（ARCH_SPEC §9 Task 24 / §10.1 / §10.8）
# 等价于 pnpm verify：lint + typecheck + 全部测试（unit/contract/integration/conversation）。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
WITH_REAL_SPEECH=0
for arg in "$@"; do
  case "$arg" in
    --with-real-speech) WITH_REAL_SPEECH=1 ;;
    *) echo "[verify] 未知参数: $arg" >&2; exit 2 ;;
  esac
done
echo "[verify] root=$ROOT"
pnpm verify
if [ "$WITH_REAL_SPEECH" = "1" ]; then
  # 真实语音统一验收入口（P1-9）：真实上游 smoke + 公网浏览器链路；无依赖时内部跳过。
  pnpm verify:real-speech
fi
echo "[verify] ALL GREEN"
