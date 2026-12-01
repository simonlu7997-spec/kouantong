/**
 * pnpm --filter @ktt/db totp:code —— 打印演示超管当前 TOTP 动态码（仅本地演示）。
 *
 * 种子在 KTT_ENV=local 下会为 super_admin 绑定 TOTP 并打印 secret；用该 secret 计算当前验证码：
 *   KTT_SEED_TOTP_SECRET=xxxx pnpm --filter @ktt/db totp:code
 *   pnpm --filter @ktt/db totp:code -- --secret xxxx
 * 也可在 seed 时设置 KTT_SEED_TOTP_SECRET 以复现固定演示 secret。
 */
import { totpCode } from '@ktt/domain-identity';

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const secret = argValue("--secret") ?? process.env.KTT_SEED_TOTP_SECRET;
if (!secret) {
  console.error("[totp:code] 缺少 secret：请设置 KTT_SEED_TOTP_SECRET 或传 --secret");
  process.exitCode = 1;
} else {
  const now = new Date();
  const remaining = 30 - (Math.floor(now.getTime() / 1000) % 30);
  console.log("[totp:code] 当前验证码：" + totpCode(secret, now) + "（剩余 " + remaining + "s）");
}
