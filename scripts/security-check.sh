#!/usr/bin/env bash
# scripts/security-check.sh —— 安全静态规则检查 + 生产依赖审计（ARCH_SPEC §10.7 / 审查 P2-5）
#
# 归属分层：PR gate（无需数据库/网络服务；依赖审计需要 npm registry）。
# 覆盖（ARCH_SPEC §10.7 命令的固化）：
#   1) pnpm audit --prod --audit-level=high            —— 无高危生产依赖漏洞
#   2) git grep 密钥特征扫描                            —— 无真实密钥入库
#   3) docker compose config                            —— 编排文件可解析
#   4) 被跟踪文件不得包含 .env 等运行期密钥文件          —— 密钥只经环境注入
#
# 用法：bash scripts/security-check.sh   （退出码 0=全绿）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

FAIL=0
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

step() { printf '\n[security] %s\n' "$*"; }
fail() { printf '[security] FAIL: %s\n' "$*" >&2; FAIL=1; }
pass() { printf '[security] OK: %s\n' "$*"; }

step "1/4 依赖审计（pnpm audit --prod --audit-level=high）"
if pnpm audit --prod --audit-level=high; then
  pass "无高危生产依赖漏洞"
else
  fail "存在高危生产依赖漏洞（见上方 audit 输出）"
fi

step "2/4 密钥入库扫描（ARCH_SPEC §10.7 特征）"
if git grep -nE '(sk-[A-Za-z0-9]{20,}|BEGIN (RSA|PRIVATE) KEY|ALIPAY_PRIVATE_KEY=.+)' \
  -- ':!ARCH_SPEC.md' ':!docs/source-*' ':!scripts/security-check.sh' > "$TMP" 2>/dev/null; then
  fail "命中疑似真实密钥："
  cat "$TMP" >&2
else
  pass "未发现入库的真实密钥/私钥"
fi

step "3/4 编排文件可解析（docker compose config）"
if docker compose config > /dev/null; then
  pass "docker-compose.yml 可解析"
else
  fail "docker compose config 解析失败"
fi

step "4/4 运行期密钥文件不得被跟踪"
# 说明：config/.env.example 是 ARCH_SPEC §2.4 唯一允许入库的配置样例（不含真实密钥），予以豁免。
if git ls-files | grep -E '(^|/)\.env$|(^|/)\.env\.[^/]+$|(^|/)credentials\.json$|(^|/)[^/]*\.pem$' | grep -vE '(^|/)\.env\.example$' > "$TMP"; then
  fail "以下密钥/凭据文件被 git 跟踪："
  cat "$TMP" >&2
else
  pass "无被跟踪的 .env / credentials / pem 文件"
fi

if [ "$FAIL" -ne 0 ]; then
  printf '\n[security] SECURITY_CHECK_FAILED\n' >&2
  exit 1
fi
printf '\n[security] SECURITY_CHECK_OK\n'
