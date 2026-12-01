/**
 * 集成测试：商家库、三语内容、Offering、订阅（ARCH_SPEC Task 8 / §7.4 / §7.5）
 * 使用真实 PostgreSQL（docker compose up -d postgres）；测试数据在结束后清理。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildMerchantUseCases, type MerchantUseCases } from '../../apps/api/src/bootstrap/merchant.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';
import { decryptField, hashPassword, type Locale } from '../../packages/domain-identity/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
let repositories: Repositories;
let useCases: MerchantUseCases;
const createdMerchantIds: string[] = [];
const createdStaffIds: string[] = [];

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-merchant' });
  repositories = createRepositories(context.db);
  useCases = buildMerchantUseCases({ env, repositories });
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdStaffIds.length > 0) {
    await context.pool.query('DELETE FROM staff_refresh_tokens WHERE staff_user_id = ANY($1::uuid[])', [createdStaffIds]);
    await context.pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [createdStaffIds]);
    await context.pool.query('DELETE FROM staff_users WHERE id = ANY($1::uuid[])', [createdStaffIds]);
  }
  if (createdMerchantIds.length > 0) {
    await context.pool.query('DELETE FROM audit_logs WHERE resource_id = ANY($1::uuid[])', [createdMerchantIds]);
    await context.pool.query('DELETE FROM merchants WHERE id = ANY($1::uuid[])', [createdMerchantIds]);
  }
  await context.close();
});

const ACTOR = { actorId: randomUUID(), requestId: null, ipHash: null };

function translations(prefix: string) {
  return [
    { locale: 'zh-CN' as Locale, displayName: prefix + '中文名', summary: '中文简介', addressText: '霍尔果斯友谊路 1 号', notices: null },
    { locale: 'ru-RU' as Locale, displayName: prefix + 'Рус', summary: 'Описание', addressText: 'Хоргос 1', notices: null },
    { locale: 'kk-KZ' as Locale, displayName: prefix + 'Қаз', summary: 'Сипаттама', addressText: 'Қорғас 1', notices: null },
  ];
}

async function createMerchant(prefix: string, extra: Partial<Parameters<MerchantUseCases['merchantService']['createMerchant']>[0]['data']> = {}) {
  const result = await useCases.merchantService.createMerchant({
    ...ACTOR,
    data: {
      category: 'restaurant',
      legalName: prefix + '责任有限公司',
      displayName: prefix + '门店',
      addressText: '霍尔果斯合作中心',
      priceBand: 'mid',
      halal: true,
      translations: translations(prefix),
      ...extra,
    },
  });
  createdMerchantIds.push(result.merchant.id);
  if (result.staffUser) createdStaffIds.push(result.staffUser.staffUserId);
  return result;
}

describe('商家库集成（真实 PostgreSQL）', () => {
  it('运营创建商家：写入三语内容并开通初始账号', async () => {
    const prefix = 'itm' + randomUUID().slice(0, 6);
    const result = await createMerchant(prefix, {
      initialStaff: { username: 'itm-' + randomUUID().slice(0, 10), password: 'ItMerchant!2026', displayName: '初始管理员', role: 'merchant_admin' },
    });
    expect(result.merchant.status).toBe('draft');
    expect(result.merchant.version).toBeGreaterThan(0);
    expect(result.staffUser?.username).toMatch(/^itm-/);

    const stored = await repositories.staffUsers.findById(result.staffUser?.staffUserId ?? '');
    expect(stored?.merchantId).toBe(result.merchant.id);
    expect(stored?.role).toBe('merchant_admin');

    const translationsStored = await repositories.merchants.listTranslations(result.merchant.id);
    expect(translationsStored.map((t) => t.locale).sort()).toEqual(['kk-KZ', 'ru-RU', 'zh-CN']);
  });

  it('重复语言内容被拒绝（KTT_1000）', async () => {
    await expect(
      useCases.merchantService.createMerchant({
        ...ACTOR,
        data: {
          category: 'leisure',
          legalName: 'dup',
          displayName: 'dup',
          addressText: 'dup',
          translations: [
            { locale: 'zh-CN', displayName: 'a', summary: '', addressText: 'a', notices: null },
            { locale: 'zh-CN', displayName: 'b', summary: '', addressText: 'b', notices: null },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'KTT_1000' });
  });

  it('GET /merchant/profile 返回商家 + 三语 + 订阅（乐观锁 version）', async () => {
    const { merchant } = await createMerchant('itmprof' + randomUUID().slice(0, 4));
    const view = await useCases.merchantService.getProfile({ merchantId: merchant.id });
    expect(view.merchant.id).toBe(merchant.id);
    expect(view.translations).toHaveLength(3);
    expect(view.subscription).toBeNull();
  });

  it('PATCH /merchant/profile：错误版本 KTT_1005，正确版本生效并保留未提交语言', async () => {
    const { merchant } = await createMerchant('itmpatch' + randomUUID().slice(0, 4));
    await expect(
      useCases.merchantService.updateProfile({
        ...ACTOR,
        merchantId: merchant.id,
        patch: { version: merchant.version + 999, halal: false },
      }),
    ).rejects.toMatchObject({ code: 'KTT_1005' });

    const updated = await useCases.merchantService.updateProfile({
      ...ACTOR,
      merchantId: merchant.id,
      patch: {
        version: merchant.version,
        halal: false,
        supportsKazakh: true,
        translations: [{ locale: 'ru-RU', displayName: 'Обновлено', summary: 'S', addressText: 'A', notices: 'N' }],
      },
    });
    expect(updated.halal).toBe(false);
    expect(updated.supportsKazakh).toBe(true);
    expect(updated.version).toBeGreaterThan(merchant.version);

    const translations = await repositories.merchants.listTranslations(merchant.id);
    expect(translations).toHaveLength(3);
    expect(translations.find((t) => t.locale === 'ru-RU')?.displayName).toBe('Обновлено');
    expect(translations.find((t) => t.locale === 'zh-CN')?.displayName).toContain('中文名');
  });

  it('联系方式只以密文与哈希落库（§6.3 规则 8）', async () => {
    const { merchant } = await createMerchant('itmphone' + randomUUID().slice(0, 4), { contactPhone: '+8613800138000', category: 'hotel' });
    const stored = await repositories.merchants.findById(merchant.id);
    expect(stored?.contactPhoneCiphertext).toBeTruthy();
    expect(stored?.contactPhoneHash).toHaveLength(64);
    expect(Buffer.from(stored?.contactPhoneCiphertext ?? Buffer.alloc(0)).toString('utf8')).not.toContain('13800138000');
    const key = env.FIELD_ENCRYPTION_KEY ?? '';
    if (key.length >= 32) {
      expect(decryptField(stored?.contactPhoneCiphertext ?? Buffer.alloc(0), key)).toBe('+8613800138000');
    }
  });

  it('Offering CRUD：创建、乐观锁更新、按语言投影、跨商家拒绝', async () => {
    const first = await createMerchant('itmoff1' + randomUUID().slice(0, 4));
    const second = await createMerchant('itmoff2' + randomUUID().slice(0, 4));

    const offering = await useCases.offeringService.create({
      ...ACTOR,
      merchantId: first.merchant.id,
      data: {
        type: 'menu_item',
        nameZh: '大盘鸡',
        priceFen: 6800,
        translations: [
          { locale: 'zh-CN', name: '大盘鸡', description: '招牌' },
          { locale: 'ru-RU', name: 'Дапаньцзи', description: null },
          { locale: 'kk-KZ', name: 'Дапаньцзи', description: null },
        ],
      },
    });
    expect(offering.priceFen).toBe(6800);
    expect(offering.translations).toHaveLength(3);

    await expect(
      useCases.offeringService.update({
        ...ACTOR,
        merchantId: first.merchant.id,
        offeringId: offering.id,
        data: { type: 'menu_item', nameZh: '大盘鸡', version: offering.version + 5, translations: [] },
      }),
    ).rejects.toMatchObject({ code: 'KTT_1005' });

    const updated = await useCases.offeringService.update({
      ...ACTOR,
      merchantId: first.merchant.id,
      offeringId: offering.id,
      data: { type: 'menu_item', nameZh: '大盘鸡（大份）', priceFen: 8800, version: offering.version, translations: [] },
    });
    expect(updated.nameZh).toBe('大盘鸡（大份）');
    expect(updated.priceFen).toBe(8800);

    await expect(
      useCases.offeringService.update({
        ...ACTOR,
        merchantId: second.merchant.id,
        offeringId: offering.id,
        data: { type: 'menu_item', nameZh: 'x', translations: [] },
      }),
    ).rejects.toMatchObject({ code: 'KTT_1002' });

    const listed = await useCases.offeringService.list({ merchantId: first.merchant.id });
    expect(listed.map((item) => item.id)).toContain(offering.id);
  });

  it('订阅 CRUD：按套餐定价、查活跃、幂等取消', async () => {
    const { merchant } = await createMerchant('itmsub' + randomUUID().slice(0, 4));
    const subscription = await useCases.subscriptionService.create({ merchantId: merchant.id, planCode: 'priority_199' });
    expect(subscription.amountFen).toBe(19900);
    expect(subscription.status).toBe('active');
    expect(subscription.endsAt.getTime()).toBeGreaterThan(subscription.startsAt.getTime());

    const active = await useCases.subscriptionService.getActive({ merchantId: merchant.id });
    expect(active?.id).toBe(subscription.id);

    const cancelled = await useCases.subscriptionService.cancel({ merchantId: merchant.id, subscriptionId: subscription.id });
    expect(cancelled.status).toBe('cancelled');
    expect(await useCases.subscriptionService.getActive({ merchantId: merchant.id })).toBeNull();
    expect((await useCases.subscriptionService.cancel({ merchantId: merchant.id, subscriptionId: subscription.id })).status).toBe('cancelled');
  });

  it('软删除：归档后重复删除成功，修改被拒绝（KTT_2003）', async () => {
    const { merchant } = await createMerchant('itmarch' + randomUUID().slice(0, 4));
    const archived = await useCases.merchantService.archiveMerchant({ ...ACTOR, merchantId: merchant.id, reason: '测试归档' });
    expect(archived.status).toBe('archived');
    const again = await useCases.merchantService.archiveMerchant({ ...ACTOR, merchantId: merchant.id, reason: '重复' });
    expect(again.status).toBe('archived');
    await expect(
      useCases.merchantService.patchMerchant({ ...ACTOR, merchantId: merchant.id, patch: { version: archived.version, displayName: 'x' } }),
    ).rejects.toMatchObject({ code: 'KTT_2003' });
  });

  it('C 端检索与详情：只返回 active 商家，详情含本地化 Offering', async () => {
    const prefix = 'itmpub' + randomUUID().slice(0, 4);
    const { merchant } = await createMerchant(prefix, { category: 'leisure' });
    await useCases.merchantService.patchMerchant({
      ...ACTOR,
      merchantId: merchant.id,
      patch: { version: merchant.version, status: 'active' },
    });
    await useCases.offeringService.create({
      ...ACTOR,
      merchantId: merchant.id,
      data: {
        type: 'leisure_service',
        nameZh: '桑拿',
        translations: [
          { locale: 'zh-CN', name: '桑拿', description: null },
          { locale: 'ru-RU', name: 'Сауна', description: null },
          { locale: 'kk-KZ', name: 'Сауна', description: null },
        ],
      },
    });

    const list = await useCases.queryService.list({ category: 'leisure', locale: 'ru-RU', pageSize: 100 });
    expect(list.items.map((item) => item.merchantId)).toContain(merchant.id);
    const card = list.items.find((item) => item.merchantId === merchant.id);
    expect(card?.displayName).toContain('Рус');

    const detail = await useCases.queryService.getDetail({ merchantId: merchant.id, locale: 'ru-RU' });
    expect(detail.merchant.legalName).toContain('责任有限公司');
    expect(detail.offerings[0]?.name).toBe('Сауна');
  });
});

describe('商家后台路由（Fastify inject + 真实 PostgreSQL）', () => {
  let httpContext: DbContext;
  let httpRepositories: Repositories;
  let httpUseCases: MerchantUseCases;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    httpContext = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-merchant-http' });
    httpRepositories = createRepositories(httpContext.db);
    httpUseCases = buildMerchantUseCases({ env, repositories: httpRepositories });
    const identity = buildIdentityUseCases({ env, repositories: httpRepositories });
    app = await buildServer({
      env,
      context: httpContext,
      identity,
      merchant: httpUseCases,
      idempotency: httpRepositories.idempotency,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  async function login(username: string, password: string): Promise<string> {
    const response = await app.inject({ method: 'POST', url: '/api/v1/staff/auth/login', payload: { username, password } });
    expect(response.statusCode).toBe(200);
    return response.json().data.accessToken as string;
  }

  it('GET /merchant/profile 需 Bearer；返回三语与订阅占位', async () => {
    const prefix = 'itmhttp' + randomUUID().slice(0, 4);
    const username = 'itm-h-' + randomUUID().slice(0, 10);
    const { merchant } = await createMerchant(prefix, {
      category: 'hotel',
      initialStaff: { username, password: 'ItMerchant!2026', displayName: 'HTTP 测试管理员', role: 'merchant_admin' },
    });
    const token = await login(username, 'ItMerchant!2026');

    const unauthorized = await app.inject({ method: 'GET', url: '/api/v1/merchant/profile' });
    expect(unauthorized.statusCode).toBe(401);

    const response = await app.inject({ method: 'GET', url: '/api/v1/merchant/profile', headers: { authorization: 'Bearer ' + token } });
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.merchant.merchantId).toBe(merchant.id);
    expect(data.translations).toHaveLength(3);
    expect(data.subscription).toBeNull();
  });

  it('PATCH /merchant/profile：幂等键必填、乐观锁冲突、重复键复用原响应', async () => {
    const username = 'itm-p-' + randomUUID().slice(0, 10);
    const { merchant } = await createMerchant('itmhttp' + randomUUID().slice(0, 4), {
      initialStaff: { username, password: 'ItMerchant!2026', displayName: 'HTTP 测试管理员', role: 'merchant_admin' },
    });
    const token = await login(username, 'ItMerchant!2026');
    const auth = { authorization: 'Bearer ' + token };

    const missingKey = await app.inject({
      method: 'PATCH',
      url: '/api/v1/merchant/profile',
      headers: auth,
      payload: { version: merchant.version, halal: false },
    });
    expect(missingKey.statusCode).toBe(400);
    expect(missingKey.json().error.code).toBe('KTT_1000');

    const key = randomUUID();
    const ok = await app.inject({
      method: 'PATCH',
      url: '/api/v1/merchant/profile',
      headers: { ...auth, 'idempotency-key': key },
      payload: { version: merchant.version, halal: false, featureTags: ['wifi'] },
    });
    expect(ok.statusCode).toBe(200);
    const updatedVersion = ok.json().data.merchant.version as number;
    expect(updatedVersion).toBeGreaterThan(merchant.version);

    const replay = await app.inject({
      method: 'PATCH',
      url: '/api/v1/merchant/profile',
      headers: { ...auth, 'idempotency-key': key },
      payload: { version: merchant.version, halal: false, featureTags: ['wifi'] },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data.merchant.version).toBe(updatedVersion);

    const conflictBody = await app.inject({
      method: 'PATCH',
      url: '/api/v1/merchant/profile',
      headers: { ...auth, 'idempotency-key': key },
      payload: { version: merchant.version, halal: true },
    });
    expect(conflictBody.statusCode).toBe(409);
    expect(conflictBody.json().error.code).toBe('KTT_1004');

    const stale = await app.inject({
      method: 'PATCH',
      url: '/api/v1/merchant/profile',
      headers: { ...auth, 'idempotency-key': randomUUID() },
      payload: { version: merchant.version, halal: true },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('KTT_1005');
  });

  it('POST /merchant/offerings 写入服务项并要求幂等键', async () => {
    const username = 'itm-o-' + randomUUID().slice(0, 10);
    await createMerchant('itmhttp' + randomUUID().slice(0, 4), {
      initialStaff: { username, password: 'ItMerchant!2026', displayName: 'HTTP 测试管理员', role: 'merchant_admin' },
    });
    const token = await login(username, 'ItMerchant!2026');
    const auth = { authorization: 'Bearer ' + token };

    const noKey = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/offerings',
      headers: auth,
      payload: { type: 'menu_item', nameZh: '抓饭', translations: [{ locale: 'zh-CN', name: '抓饭' }] },
    });
    expect(noKey.statusCode).toBe(400);

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/offerings',
      headers: { ...auth, 'idempotency-key': randomUUID() },
      payload: {
        type: 'menu_item',
        nameZh: '抓饭',
        priceFen: 4200,
        translations: [{ locale: 'zh-CN', name: '抓饭', description: '羊肉' }],
      },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().data.offering.priceFen).toBe(4200);
    expect(created.json().data.offering.offeringType).toBe('menu_item');
  });

  it('运营后台：跨商家列表、创建、归档；商家账号被拒绝（KTT_1002）', async () => {
    const operatorUsername = 'itm-op-' + randomUUID().slice(0, 10);
    const operator = await httpRepositories.staffUsers.create({
      username: operatorUsername,
      passwordHash: hashPassword('ItOperator!2026'),
      role: 'operator',
      displayName: '运营测试',
      merchantId: null,
    });
    createdStaffIds.push(operator.id);
    const operatorToken = await login(operatorUsername, 'ItOperator!2026');
    const operatorAuth = { authorization: 'Bearer ' + operatorToken };

    const legalName = 'ITM 运营创建 ' + randomUUID().slice(0, 6);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/merchants',
      headers: { ...operatorAuth, 'idempotency-key': randomUUID() },
      payload: {
        category: 'restaurant',
        legalName,
        displayName: legalName,
        addressText: '霍尔果斯合作中心',
        translations: [
          { locale: 'zh-CN', displayName: legalName, summary: 's', addressText: 'a', notices: null },
        ],
      },
    });
    expect(created.statusCode).toBe(200);
    const merchantId = created.json().data.merchant.merchantId as string;
    createdMerchantIds.push(merchantId);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/merchants?query=' + encodeURIComponent('ITM 运营创建'),
      headers: operatorAuth,
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().data.items.map((item: { merchantId: string }) => item.merchantId)).toContain(merchantId);

    const merchantUsername = 'itm-d-' + randomUUID().slice(0, 10);
    await httpRepositories.staffUsers.create({
      username: merchantUsername,
      passwordHash: hashPassword('ItMerchant!2026'),
      role: 'merchant_admin',
      displayName: '商家管理员',
      merchantId,
    });
    const merchantToken = await login(merchantUsername, 'ItMerchant!2026');
    createdStaffIds.push(
      (await httpRepositories.staffUsers.findByUsername(merchantUsername))?.id ?? randomUUID(),
    );
    const forbidden = await app.inject({ method: 'GET', url: '/api/v1/admin/merchants', headers: { authorization: 'Bearer ' + merchantToken } });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('KTT_1002');

    const archived = await app.inject({
      method: 'DELETE',
      url: '/api/v1/admin/merchants/' + merchantId,
      headers: operatorAuth,
      payload: { reason: '测试归档' },
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json().data.status).toBe('archived');

    const repeated = await app.inject({
      method: 'DELETE',
      url: '/api/v1/admin/merchants/' + merchantId,
      headers: operatorAuth,
      payload: { reason: '重复归档' },
    });
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json().data.status).toBe('archived');
  });

  it('公共接口：GET /merchants 无需鉴权', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/merchants?category=leisure&locale=ru-RU' });
    expect(response.statusCode).toBe(200);
    expect(Array.isArray(response.json().data.items)).toBe(true);
  });
});
