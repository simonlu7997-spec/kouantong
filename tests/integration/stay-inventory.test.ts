/**
 * 集成测试：住宿房型、房态批量维护、库存并发占用（ARCH_SPEC Task 9 / §6.3 规则 1–2 / §10.5）
 * 并发占用必须由数据库层的行锁 + 条件更新保证；本测试用 100 并发争抢 1 间房做验证。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildMerchantUseCases, type MerchantUseCases } from '../../apps/api/src/bootstrap/merchant.ts';
import { buildStayUseCases, type StayUseCases } from '../../apps/api/src/bootstrap/stay.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
let repositories: Repositories;
let merchantUseCases: MerchantUseCases;
let stayUseCases: StayUseCases;
const createdMerchantIds: string[] = [];
const createdStaffIds: string[] = [];

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 24, applicationName: 'ktt-it-stay-inventory' });
  repositories = createRepositories(context.db);
  merchantUseCases = buildMerchantUseCases({ env, repositories });
  stayUseCases = buildStayUseCases({ env, repositories });
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  // 先删商家（级联房型/房态），再解除 updated_by 引用，最后删员工账号。
  if (createdMerchantIds.length > 0) {
    await context.pool.query('DELETE FROM hotel_orders WHERE merchant_id = ANY($1::uuid[])', [createdMerchantIds]);
    await context.pool.query('DELETE FROM audit_logs WHERE resource_id = ANY($1::uuid[])', [createdMerchantIds]);
    await context.pool.query('DELETE FROM merchants WHERE id = ANY($1::uuid[])', [createdMerchantIds]);
  }
  if (createdStaffIds.length > 0) {
    await context.pool.query('DELETE FROM staff_refresh_tokens WHERE staff_user_id = ANY($1::uuid[])', [createdStaffIds]);
    await context.pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [createdStaffIds]);
    await context.pool.query('UPDATE hotel_room_inventory SET updated_by = NULL WHERE updated_by = ANY($1::uuid[])', [createdStaffIds]);
    await context.pool.query('DELETE FROM staff_users WHERE id = ANY($1::uuid[])', [createdStaffIds]);
  }
  await context.close();
});

const ACTOR = { actorId: randomUUID(), requestId: null, ipHash: null };

async function createHotelMerchant(prefix: string, initialStaff?: { username: string; password: string; displayName: string; role: 'merchant_admin' }) {
  const result = await merchantUseCases.merchantService.createMerchant({
    ...ACTOR,
    data: {
      category: 'hotel',
      legalName: prefix + '宾馆有限公司',
      displayName: prefix + '宾馆',
      addressText: '霍尔果斯市友谊路 1 号',
      translations: [
        { locale: 'zh-CN', displayName: prefix + '宾馆', summary: '距口岸 5 分钟', addressText: '霍尔果斯市友谊路 1 号', notices: null },
      ],
      initialStaff,
    },
  });
  createdMerchantIds.push(result.merchant.id);
  if (result.staffUser) createdStaffIds.push(result.staffUser.staffUserId);
  return result.merchant;
}

async function createRoomType(merchantId: string, code: string) {
  return stayUseCases.roomTypes.create({
    merchantId,
    data: {
      code,
      nameZh: '标准双床房',
      capacity: 2,
      bedType: 'twin',
      basePriceFen: 22800,
      depositFen: 10000,
      translations: [
        { locale: 'zh-CN', name: '标准双床房', description: '含早' },
        { locale: 'ru-RU', name: 'Стандарт двухместный', description: null },
        { locale: 'kk-KZ', name: 'Стандарт қос орынды', description: null },
      ],
    },
  });
}

function futureDates(count: number): string[] {
  const base = Date.now();
  return Array.from({ length: count }, (_, index) => new Date(base + (index + 1) * 86400000).toISOString().slice(0, 10));
}

describe('住宿房态与库存并发（真实 PostgreSQL）', () => {
  it('房型创建含三语内容', async () => {
    const merchant = await createHotelMerchant('itstay' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id, 'STD-' + randomUUID().slice(0, 4));
    expect(roomType.capacity).toBe(2);
    expect(roomType.translations.map((t) => t.locale).sort()).toEqual(['kk-KZ', 'ru-RU', 'zh-CN']);

    const listed = await stayUseCases.roomTypes.list({ merchantId: merchant.id });
    expect(listed.map((item) => item.id)).toContain(roomType.id);
  });

  it('房态批量维护：逐日版本检查与非法数值', async () => {
    const merchant = await createHotelMerchant('itstay' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id, 'STD-' + randomUUID().slice(0, 4));
    const [day1, day2] = futureDates(2) as [string, string];

    const first = await stayUseCases.inventory.updateBatch({
      merchantId: merchant.id,
      staffUserId: null,
      roomTypeId: roomType.id,
      dates: [
        { date: day1, totalRooms: 10, availableRooms: 10, priceFen: 22800 },
        { date: day2, totalRooms: 8, availableRooms: 6, priceFen: 25800 },
      ],
    });
    expect(first).toHaveLength(2);
    expect(first[0]?.version).toBe(1);

    await expect(
      stayUseCases.inventory.updateBatch({
        merchantId: merchant.id,
        staffUserId: null,
        roomTypeId: roomType.id,
        dates: [{ date: day1, totalRooms: 10, availableRooms: 9, priceFen: 22800, version: 999 }],
      }),
    ).rejects.toMatchObject({ code: 'KTT_1005' });

    const second = await stayUseCases.inventory.updateBatch({
      merchantId: merchant.id,
      staffUserId: null,
      roomTypeId: roomType.id,
      dates: [{ date: day1, totalRooms: 10, availableRooms: 9, priceFen: 22800, version: first[0]?.version }],
    });
    expect(second[0]?.version).toBe(2);

    await expect(
      stayUseCases.inventory.updateBatch({
        merchantId: merchant.id,
        staffUserId: null,
        roomTypeId: roomType.id,
        dates: [{ date: day2, totalRooms: 1, availableRooms: 2, priceFen: 25800 }],
      }),
    ).rejects.toMatchObject({ code: 'KTT_1000' });

    const other = await createHotelMerchant('itstay' + randomUUID().slice(0, 4));
    await expect(
      stayUseCases.inventory.updateBatch({
        merchantId: other.id,
        staffUserId: null,
        roomTypeId: roomType.id,
        dates: [{ date: day1, totalRooms: 10, availableRooms: 10, priceFen: 22800 }],
      }),
    ).rejects.toMatchObject({ code: 'KTT_1002' });
  });

  it('并发占用：100 并发争抢 1 间房只允许 1 单成功，库存与占用不为负', async () => {
    const merchant = await createHotelMerchant('itstay' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id, 'STD-' + randomUUID().slice(0, 4));
    const [date] = futureDates(1) as [string];
    await stayUseCases.inventory.updateBatch({
      merchantId: merchant.id,
      staffUserId: null,
      roomTypeId: roomType.id,
      dates: [{ date, totalRooms: 1, availableRooms: 1, priceFen: 22800 }],
    });

    const attempts = Array.from({ length: 100 }, () =>
      stayUseCases.inventory.hold({ roomTypeId: roomType.id, dates: [date], roomCount: 1 }),
    );
    const results = await Promise.allSettled(attempts);
    const fulfilled = results.filter((result) => result.status === 'fulfilled').length;
    const rejected = results.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toBe(1);
    expect(rejected.length).toBe(99);
    for (const result of rejected) {
      expect((result.reason as { code?: string }).code).toBe('KTT_2001');
    }

    const rows = await stayUseCases.inventory.listRange({ merchantId: merchant.id, roomTypeId: roomType.id, from: date, to: date });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.availableRooms).toBe(0);
    expect(rows[0]?.heldRooms).toBe(1);
    expect(rows[0]?.totalRooms).toBe(1);

    const negative = await context.pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM hotel_room_inventory WHERE available_rooms < 0 OR held_rooms < 0',
    );
    expect(negative.rows[0]?.count).toBe('0');
  });

  it('多晚占用全有或全无：任一晚不足则整体不生效', async () => {
    const merchant = await createHotelMerchant('itstay' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id, 'STD-' + randomUUID().slice(0, 4));
    const [day1, day2] = futureDates(2) as [string, string];
    await stayUseCases.inventory.updateBatch({
      merchantId: merchant.id,
      staffUserId: null,
      roomTypeId: roomType.id,
      dates: [
        { date: day1, totalRooms: 5, availableRooms: 5, priceFen: 22800 },
        { date: day2, totalRooms: 5, availableRooms: 0, priceFen: 22800 },
      ],
    });

    await expect(
      stayUseCases.inventory.hold({ roomTypeId: roomType.id, dates: [day1, day2], roomCount: 1 }),
    ).rejects.toMatchObject({ code: 'KTT_2001' });

    const rows = await stayUseCases.inventory.listRange({ merchantId: merchant.id, roomTypeId: roomType.id, from: day1, to: day2 });
    expect(rows.find((row) => row.inventoryDate === day1)?.availableRooms).toBe(5);
    expect(rows.find((row) => row.inventoryDate === day2)?.availableRooms).toBe(0);
  });

  it('释放与支付确认：held 归还 / 转已售', async () => {
    const merchant = await createHotelMerchant('itstay' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id, 'STD-' + randomUUID().slice(0, 4));
    const [date] = futureDates(1) as [string];
    await stayUseCases.inventory.updateBatch({
      merchantId: merchant.id,
      staffUserId: null,
      roomTypeId: roomType.id,
      dates: [{ date, totalRooms: 4, availableRooms: 4, priceFen: 22800 }],
    });

    await stayUseCases.inventory.hold({ roomTypeId: roomType.id, dates: [date], roomCount: 2 });
    await stayUseCases.inventory.release({ roomTypeId: roomType.id, dates: [date], roomCount: 2 });
    let rows = await stayUseCases.inventory.listRange({ merchantId: merchant.id, roomTypeId: roomType.id, from: date, to: date });
    expect(rows[0]?.availableRooms).toBe(4);
    expect(rows[0]?.heldRooms).toBe(0);

    await stayUseCases.inventory.hold({ roomTypeId: roomType.id, dates: [date], roomCount: 1 });
    await stayUseCases.inventory.confirmSale({ roomTypeId: roomType.id, dates: [date], roomCount: 1 });
    rows = await stayUseCases.inventory.listRange({ merchantId: merchant.id, roomTypeId: roomType.id, from: date, to: date });
    expect(rows[0]?.availableRooms).toBe(3);
    expect(rows[0]?.heldRooms).toBe(0);
  });

  it('PUT /merchant/hotel/inventory：幂等键与版本冲突（HTTP）', async () => {
    const httpContext = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-stay-http' });
    const httpRepositories = createRepositories(httpContext.db);
    const httpMerchant = buildMerchantUseCases({ env, repositories: httpRepositories });
    const httpStay = buildStayUseCases({ env, repositories: httpRepositories });
    const identity = buildIdentityUseCases({ env, repositories: httpRepositories });
    const app = await buildServer({
      env,
      context: httpContext,
      identity,
      merchant: httpMerchant,
      stay: httpStay,
      idempotency: httpRepositories.idempotency,
    });
    await app.ready();
    try {
      const username = 'itstay-h-' + randomUUID().slice(0, 8);
      const merchant = await createHotelMerchant('itstay' + randomUUID().slice(0, 4), {
        username,
        password: 'ItStay!2026',
        displayName: '房态管理员',
        role: 'merchant_admin',
      });
      const roomType = await createRoomType(merchant.id, 'STD-' + randomUUID().slice(0, 4));
      const [date] = futureDates(1) as [string];

      const login = await app.inject({ method: 'POST', url: '/api/v1/staff/auth/login', payload: { username, password: 'ItStay!2026' } });
      expect(login.statusCode).toBe(200);
      const token = login.json().data.accessToken as string;

      const created = await app.inject({
        method: 'PUT',
        url: '/api/v1/merchant/hotel/inventory',
        headers: { authorization: 'Bearer ' + token, 'idempotency-key': randomUUID() },
        payload: { roomTypeId: roomType.id, dates: [{ date, totalRooms: 6, availableRooms: 6, priceFen: 22800 }] },
      });
      expect(created.statusCode).toBe(200);
      const version = created.json().data.updated[0].version as number;
      expect(version).toBe(1);

      const conflict = await app.inject({
        method: 'PUT',
        url: '/api/v1/merchant/hotel/inventory',
        headers: { authorization: 'Bearer ' + token, 'idempotency-key': randomUUID() },
        payload: { roomTypeId: roomType.id, dates: [{ date, totalRooms: 6, availableRooms: 5, priceFen: 22800, version: 99 }] },
      });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().error.code).toBe('KTT_1005');

      const replayKey = randomUUID();
      const first = await app.inject({
        method: 'PUT',
        url: '/api/v1/merchant/hotel/inventory',
        headers: { authorization: 'Bearer ' + token, 'idempotency-key': replayKey },
        payload: { roomTypeId: roomType.id, dates: [{ date, totalRooms: 6, availableRooms: 4, priceFen: 22800, version }] },
      });
      expect(first.statusCode).toBe(200);
      const replay = await app.inject({
        method: 'PUT',
        url: '/api/v1/merchant/hotel/inventory',
        headers: { authorization: 'Bearer ' + token, 'idempotency-key': replayKey },
        payload: { roomTypeId: roomType.id, dates: [{ date, totalRooms: 6, availableRooms: 4, priceFen: 22800, version }] },
      });
      expect(replay.statusCode).toBe(200);
      expect(replay.json().data.updated[0].version).toBe(first.json().data.updated[0].version);
    } finally {
      await app.close();
    }
  });
});
