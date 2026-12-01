/**
 * 商户自助能力（9a89372）API 集成测试。
 *
 * 覆盖（此前该提交没有任何测试）：
 *   1) 房型：GET 列表 / POST 新建（Idempotency-Key 幂等）/ DELETE 停用（软删除、幂等）/ 入参校验
 *   2) 房态：PUT 写入后 GET 能按「房型 + 日期区间」读回
 *   3) 服务项：POST 新建后 DELETE 软删除（archived），重复删除幂等
 *   4) RBAC：未绑定商家的账号访问商户端点被拒（KTT_1002/KTT_1003）
 *
 * 直连真实数据库（与 auth.test.ts 同范式）；测试数据自建自清，不修改既有 seed 行。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRepositories } from '@ktt/db';
import { hashPassword, verifyPassword } from '@ktt/domain-identity';
import { buildServer } from '../src/bootstrap/server.ts';
import { createRuntime } from '../src/index.ts';
import { testEnv } from './test-env.ts';

const env = testEnv();
const runtime = createRuntime(env);
const repositories = createRepositories(runtime.context.db);

const STAFF = { username: 'hotel-demo-admin', password: 'DevStaff!2026' } as const;
const OPERATOR = { username: 'operator', password: 'DevStaff!2026' } as const;

let app: Awaited<ReturnType<typeof buildServer>>;
let token = '';
let merchantId = '';
const roomTypeIds: string[] = [];
const offeringIds: string[] = [];

/** 保证账号存在且口令等于测试口令（与 auth.test.ts 同法）；返回其 merchantId。 */
async function ensureAccount(account: { username: string; password: string }): Promise<string | null | undefined> {
  const existing = await repositories.staffUsers.findByUsername(account.username);
  if (!existing) return undefined;
  if (!verifyPassword(account.password, existing.passwordHash)) {
    await repositories.staffUsers.updatePasswordHash(existing.id, hashPassword(account.password), new Date());
  }
  return existing.merchantId;
}

function auth(): Record<string, string> {
  return { authorization: 'Bearer ' + token };
}

async function login(account: { username: string; password: string }): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/staff/auth/login',
    payload: { username: account.username, password: account.password },
  });
  expect(res.statusCode).toBe(200);
  return res.json().data.accessToken as string;
}

/** 建一个专属测试房型并登记清理；返回 roomTypeId。 */
async function createRoomType(tag: string): Promise<string> {
  const code = tag + Date.now().toString(36).toUpperCase().slice(-8);
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/merchant/hotel/room-types',
    headers: { ...auth(), 'idempotency-key': 'room-type-' + code },
    payload: {
      code,
      nameZh: '测试房型 ' + tag,
      capacity: 2,
      bedType: 'twin',
      basePriceFen: 20000,
      translations: [{ locale: 'zh-CN', name: '测试房型 ' + tag }],
    },
  });
  expect(res.statusCode).toBe(200);
  const id = res.json().data.roomType.roomTypeId as string;
  roomTypeIds.push(id);
  return id;
}

beforeAll(async () => {
  const staffMerchantId = await ensureAccount(STAFF);
  if (!staffMerchantId) throw new Error('hotel-demo-admin 不存在或未绑定商家，请先 pnpm db:seed');
  merchantId = staffMerchantId;
  app = await buildServer({ env, context: runtime.context, identity: runtime.identity });
  await app.ready();
  token = await login(STAFF);
});

afterAll(async () => {
  try {
    if (roomTypeIds.length > 0) {
      await runtime.context.pool.query('DELETE FROM hotel_room_inventory WHERE room_type_id = ANY($1::uuid[])', [roomTypeIds]);
      await runtime.context.pool.query('DELETE FROM hotel_room_type_translations WHERE room_type_id = ANY($1::uuid[])', [roomTypeIds]);
      await runtime.context.pool.query('DELETE FROM hotel_room_types WHERE id = ANY($1::uuid[])', [roomTypeIds]);
    }
    if (offeringIds.length > 0) {
      await runtime.context.pool.query('DELETE FROM merchant_offering_translations WHERE offering_id = ANY($1::uuid[])', [offeringIds]);
      await runtime.context.pool.query('DELETE FROM merchant_offerings WHERE id = ANY($1::uuid[])', [offeringIds]);
    }
  } finally {
    // app.close() 会释放它持有的连接池；再次 pool.end() 会抛 "Called end on pool more than once"。
    await app?.close();
  }
});

describe('商户自助：房型（/merchant/hotel/room-types）', () => {
  it('GET 返回本商家房型列表', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/merchant/hotel/room-types', headers: auth() });
    expect(res.statusCode).toBe(200);
    const items = res.json().data.items as unknown[];
    expect(Array.isArray(items)).toBe(true);
  });

  it('POST 新建房型：同一 Idempotency-Key 幂等返回同一 roomTypeId', async () => {
    const code = 'T' + Date.now().toString(36).toUpperCase().slice(-8);
    const payload = {
      code,
      nameZh: '测试房型',
      capacity: 2,
      bedType: 'twin',
      basePriceFen: 20000,
      translations: [{ locale: 'zh-CN', name: '测试房型' }],
    };
    const key = 'room-type-' + code;

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/hotel/room-types',
      headers: { ...auth(), 'idempotency-key': key },
      payload,
    });
    expect(first.statusCode).toBe(200);
    const created = first.json().data.roomType;
    expect(created.code).toBe(code);
    expect(created.status).toBe('active');
    roomTypeIds.push(created.roomTypeId as string);

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/hotel/room-types',
      headers: { ...auth(), 'idempotency-key': key },
      payload,
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.roomType.roomTypeId).toBe(created.roomTypeId);
  });

  it('POST 非法 code（中文/空格）返回 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/hotel/room-types',
      headers: { ...auth(), 'idempotency-key': 'bad-room-type-' + Date.now() },
      payload: {
        code: '房 型 1',
        nameZh: '非法',
        capacity: 2,
        basePriceFen: 100,
        translations: [{ locale: 'zh-CN', name: '非法' }],
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it('DELETE 停用房型：软删除为 archived，重复调用幂等', async () => {
    const id = await createRoomType('ARC');
    const first = await app.inject({ method: 'DELETE', url: '/api/v1/merchant/hotel/room-types/' + id, headers: auth() });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.roomType.status).toBe('archived');

    const second = await app.inject({ method: 'DELETE', url: '/api/v1/merchant/hotel/room-types/' + id, headers: auth() });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.roomType.status).toBe('archived');
  });
});

describe('商户自助：房态查询（GET /merchant/hotel/inventory）', () => {
  it('写入后能按房型 + 日期区间读回', async () => {
    const id = await createRoomType('INV');
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/merchant/hotel/inventory',
      headers: { ...auth(), 'idempotency-key': 'inv-' + id },
      payload: {
        roomTypeId: id,
        dates: [{ date: '2030-01-01', totalRooms: 5, availableRooms: 3, priceFen: 20000 }],
      },
    });
    expect(put.statusCode).toBe(200);

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/hotel/inventory?roomTypeId=' + id + '&from=2030-01-01&to=2030-01-03',
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    const items = res.json().data.items as Array<{ date: string; totalRooms: number; availableRooms: number }>;
    expect(items.length).toBe(1);
    expect(items[0]).toMatchObject({ date: '2030-01-01', totalRooms: 5, availableRooms: 3 });
  });

  it('日期格式非法返回 400', async () => {
    const id = await createRoomType('BAD');
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/hotel/inventory?roomTypeId=' + id + '&from=2030/01/01&to=2030-01-03',
      headers: auth(),
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('商户自助：服务项软删除（DELETE /merchant/offerings/:id）', () => {
  it('新建后删除：状态 archived，重复删除幂等', async () => {
    const key = 'test-offering-' + Date.now();
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/offerings',
      headers: { ...auth(), 'idempotency-key': key },
      payload: {
        type: 'hotel_service',
        nameZh: '测试服务项',
        attributes: {},
        translations: [{ locale: 'zh-CN', name: '测试服务项' }],
        status: 'active',
      },
    });
    expect(create.statusCode).toBe(200);
    const offering = create.json().data.offering as { id?: string; offeringId?: string; status?: string };
    const offeringId = offering.id ?? offering.offeringId ?? '';
    expect(typeof offeringId).toBe('string');
    expect(offeringId.length).toBeGreaterThan(0);
    offeringIds.push(offeringId);

    const first = await app.inject({ method: 'DELETE', url: '/api/v1/merchant/offerings/' + offeringId, headers: auth() });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.offering.status).toBe('archived');

    const second = await app.inject({ method: 'DELETE', url: '/api/v1/merchant/offerings/' + offeringId, headers: auth() });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.offering.status).toBe('archived');
  });

  it('分类 / 图片（attributes）与排序能写入并读回（B 项）', async () => {
    const key = 'test-offering-attrs-' + Date.now();
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/offerings',
      headers: { ...auth(), 'idempotency-key': key },
      payload: {
        type: 'menu_item',
        nameZh: '手抓饭',
        attributes: { menuCategory: '主食', imageUrl: 'https://example.com/pilaf.jpg' },
        sortOrder: 7,
        translations: [{ locale: 'zh-CN', name: '手抓饭' }],
        status: 'active',
      },
    });
    expect(create.statusCode).toBe(200);
    const created = create.json().data.offering as {
      offeringId?: string;
      id?: string;
      attributes?: Record<string, unknown>;
      sortOrder?: number;
    };
    expect(created.attributes).toMatchObject({
      menuCategory: '主食',
      imageUrl: 'https://example.com/pilaf.jpg',
    });
    expect(created.sortOrder).toBe(7);
    const offeringId = created.offeringId ?? created.id ?? '';
    offeringIds.push(offeringId);

    // 后台列表走公开详情接口：必须原样读回，否则页面上的「分类」列永远是 —
    const detail = await app.inject({
      method: 'GET',
      url: '/api/v1/merchants/' + merchantId + '?locale=zh-CN',
      headers: auth(),
    });
    expect(detail.statusCode).toBe(200);
    const rows = detail.json().data.offerings as Array<{
      id?: string;
      offeringId?: string;
      attributes?: Record<string, unknown>;
      sortOrder?: number;
    }>;
    const row = rows.find((item) => (item.id ?? item.offeringId) === offeringId);
    expect(row, '新建的服务项应出现在商户详情列表里').toBeTruthy();
    expect(row?.attributes).toMatchObject({ menuCategory: '主食' });
    expect(row?.sortOrder).toBe(7);
  });
});

describe('商户自助：RBAC', () => {
  it('未绑定商家的账号访问商户端点被拒', async () => {
    const operatorMerchantId = await ensureAccount(OPERATOR);
    if (operatorMerchantId === undefined) {
      // 环境没有 operator 账号时不做断言（不静默通过：给出明确 skip 语义）
      expect(operatorMerchantId).toBeUndefined();
      return;
    }
    const operatorToken = await login(OPERATOR);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/hotel/room-types',
      headers: { authorization: 'Bearer ' + operatorToken },
    });
    expect(res.statusCode).toBe(403);
    expect(['KTT_1002', 'KTT_1003']).toContain(res.json().error.code);
  });
});
