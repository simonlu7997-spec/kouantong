/**
 * 集成测试：隐私同意撤回后停止写入并去标识化既有画像（审查 P1-5 / ARCH_SPEC §2.4）。
 * 真实 PostgreSQL；测试数据结束清理。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { PreferencesService } from '../../packages/domain-identity/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
let repositories: Repositories;
const visitorIds: string[] = [];

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 3, applicationName: 'ktt-it-consent' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (visitorIds.length > 0) {
    await context.pool.query('DELETE FROM audit_logs WHERE resource_id = ANY($1::uuid[])', [visitorIds]);
    await context.pool.query('DELETE FROM user_profiles WHERE visitor_id = ANY($1::uuid[])', [visitorIds]);
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [visitorIds]);
  }
  await context.close();
});

function service(now: () => Date) {
  return new PreferencesService({
    visitors: repositories.visitors,
    profiles: repositories.profiles,
    clock: { now },
    audit: repositories.auditLogs,
  });
}

describe('同意撤回（真实 PostgreSQL）', () => {
  it('撤回前写入画像；撤回后拒绝写入、去标识化既有画像并留审计；重新同意后恢复', async () => {
    const visitor = await repositories.visitors.create({ locale: 'ru-RU' });
    visitorIds.push(visitor.id);
    const clockAt = () => new Date();
    const preferences = service(clockAt);

    // 1) 同意生效：正常写入画像（未撤回行为不变）。
    const granted = await preferences.update({
      visitorId: visitor.id,
      routeText: '霍尔果斯 -> 阿拉木图',
      vehicleType: 'SUV',
      priceBand: 'mid',
      profileConsent: true,
    });
    expect(granted.profileConsent).toBe(true);
    expect(granted.routeText).toBe('霍尔果斯 -> 阿拉木图');
    const stored = await repositories.profiles.get(visitor.id);
    expect(stored?.vehicleType).toBe('SUV');
    expect(stored?.priceBand).toBe('mid');

    // 2) 撤回：不得再写入新字段，既有画像去标识化。
    const revoked = await preferences.update({
      visitorId: visitor.id,
      routeText: '不该被写入的路线',
      vehicleType: '不该被写入的车型',
      priceBand: 'premium',
      profileConsent: false,
      requestId: randomUUID(),
      ipHash: 'a'.repeat(64),
    });
    expect(revoked.profileConsent).toBe(false);
    expect(revoked.routeText).toBeNull();
    expect(revoked.vehicleType).toBeNull();
    expect(revoked.priceBand).toBeNull();
    const afterRevoke = await repositories.profiles.get(visitor.id);
    expect(afterRevoke?.routeText).toBeNull();
    expect(afterRevoke?.vehicleType).toBeNull();
    expect(afterRevoke?.priceBand).toBeNull();
    expect(afterRevoke?.preferences).toEqual({});

    // 3) 审计留痕（不可变）。
    const audits = await context.pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit_logs WHERE resource_id = $1 AND action = 'profile.consent.revoked'",
      [visitor.id],
    );
    expect(Number(audits.rows[0]?.n ?? '0')).toBeGreaterThanOrEqual(1);

    // 4) 未重新同意前再次尝试写入：仍被忽略（画像保持空）。
    await preferences.update({
      visitorId: visitor.id,
      routeText: '再次尝试',
      vehicleType: 'MPV',
      priceBand: 'budget',
      profileConsent: false,
    });
    const stillEmpty = await repositories.profiles.get(visitor.id);
    expect(stillEmpty?.routeText).toBeNull();

    // 5) 重新同意：恢复写入（身份延续、可重新授权）。
    const regranted = await preferences.update({
      visitorId: visitor.id,
      routeText: '恢复后的路线',
      profileConsent: true,
    });
    expect(regranted.routeText).toBe('恢复后的路线');
  });
});
