/**
 * 集成测试：住宿订单状态机、超时释放与商家确认（ARCH_SPEC Task 10 / §7.3 / §7.4 / §7.7 / §10.5）
 * 超时释放经 job_queue（FOR UPDATE SKIP LOCKED 领取）；非法状态迁移显式拒绝（KTT_2003）。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildMerchantUseCases, type MerchantUseCases } from '../../apps/api/src/bootstrap/merchant.ts';
import { buildStayUseCases, type StayUseCases } from '../../apps/api/src/bootstrap/stay.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';
import { JobWorker } from '../../packages/jobs/src/index.ts';
import {
  HOTEL_ORDER_EXPIRE_JOB_TYPE,
  HotelOrderService,
  canTransition,
  createHotelOrderExpireHandler,
  systemClock,
} from '../../packages/domain-stay/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
let repositories: Repositories;
let merchantUseCases: MerchantUseCases;
let stayUseCases: StayUseCases;
const createdMerchantIds: string[] = [];
const createdStaffIds: string[] = [];
const createdOrderIds: string[] = [];
const createdVisitorIds: string[] = [];

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 20, applicationName: 'ktt-it-hotel-order' });
  repositories = createRepositories(context.db);
  merchantUseCases = buildMerchantUseCases({ env, repositories });
  stayUseCases = buildStayUseCases({ env, repositories });
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdOrderIds.length > 0) {
    await context.pool.query('DELETE FROM job_queue WHERE dedupe_key = ANY($1::text[])', [createdOrderIds]);
    await context.pool.query('DELETE FROM audit_logs WHERE resource_id = ANY($1::uuid[])', [createdOrderIds]);
    await context.pool.query('DELETE FROM hotel_orders WHERE id = ANY($1::uuid[])', [createdOrderIds]);
  }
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
  if (createdVisitorIds.length > 0) {
    await context.pool.query('DELETE FROM user_identities WHERE visitor_id = ANY($1::uuid[])', [createdVisitorIds]);
    await context.pool.query('DELETE FROM user_profiles WHERE visitor_id = ANY($1::uuid[])', [createdVisitorIds]);
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitorIds]);
  }
  await context.close();
});

const ACTOR = { actorId: randomUUID(), requestId: null, ipHash: null };

async function createMerchant(prefix: string, initialStaff?: { username: string; password: string; displayName: string; role: 'merchant_admin' }) {
  const result = await merchantUseCases.merchantService.createMerchant({
    ...ACTOR,
    data: {
      category: 'hotel',
      legalName: prefix + '宾馆有限公司',
      displayName: prefix + '宾馆',
      addressText: '霍尔果斯市友谊路 1 号',
      translations: [{ locale: 'zh-CN', displayName: prefix + '宾馆', summary: '', addressText: 'a', notices: null }],
      initialStaff,
    },
  });
  createdMerchantIds.push(result.merchant.id);
  if (result.staffUser) createdStaffIds.push(result.staffUser.staffUserId);
  return result.merchant;
}

async function createRoomType(merchantId: string) {
  return stayUseCases.roomTypes.create({
    merchantId,
    data: {
      code: 'STD-' + randomUUID().slice(0, 4),
      nameZh: '标准双床房',
      capacity: 2,
      basePriceFen: 22800,
      depositFen: 10000,
      translations: [{ locale: 'zh-CN', name: '标准双床房', description: null }],
    },
  });
}

async function stockInventory(merchantId: string, roomTypeId: string, days: number, rooms: number): Promise<string[]> {
  const base = Date.now();
  const dates = Array.from({ length: days }, (_, index) => new Date(base + (index + 1) * 86400000).toISOString().slice(0, 10));
  await stayUseCases.inventory.updateBatch({
    merchantId,
    staffUserId: null,
    roomTypeId,
    dates: dates.map((date) => ({ date, totalRooms: rooms, availableRooms: rooms, priceFen: 22800 })),
  });
  return dates;
}

async function newVisitorId(): Promise<string> {
  const visitor = await repositories.visitors.create({ locale: 'zh-CN' });
  createdVisitorIds.push(visitor.id);
  return visitor.id;
}

async function createOrder(merchantId: string, roomTypeId: string, checkIn: string, checkOut: string, visitorId?: string) {
  const order = await stayUseCases.orders.createOrder({
    visitorId: visitorId ?? (await newVisitorId()),
    roomTypeId,
    checkIn,
    checkOut,
    guestCount: 2,
    roomCount: 1,
  });
  createdOrderIds.push(order.id);
  return order;
}

describe('住宿订单状态机与超时释放（真实 PostgreSQL）', () => {
  it('状态机非法迁移被显式拒绝', () => {
    expect(canTransition('pending_payment', 'paid')).toBe(true);
    expect(canTransition('completed', 'paid')).toBe(false);
    expect(canTransition('cancelled', 'checked_in')).toBe(false);
    expect(canTransition('refunded', 'refund_pending')).toBe(false);
  });

  it('创建订单：占用库存、生成 15 分钟支付窗口并入队超时释放任务', async () => {
    const merchant = await createMerchant('itho' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id);
    const dates = await stockInventory(merchant.id, roomType.id, 3, 3);

    const order = await createOrder(merchant.id, roomType.id, dates[0] as string, dates[2] as string);
    expect(order.status).toBe('pending_payment');
    expect(order.orderNo).toMatch(/^HT\d{8}[0-9A-F]{8}$/);
    expect(order.holdExpiresAt).toBeTruthy();
    const holdMs = (order.holdExpiresAt as Date).getTime() - order.createdAt.getTime();
    expect(holdMs).toBeGreaterThan(13 * 60000);
    expect(holdMs).toBeLessThanOrEqual(16 * 60000);
    expect(order.totalPayableFen).toBe(22800 * 2 + 10000);

    const inventory = await stayUseCases.inventory.listRange({ merchantId: merchant.id, roomTypeId: roomType.id, from: dates[0], to: dates[1] });
    for (const row of inventory) {
      expect(row.availableRooms).toBe(2);
      expect(row.heldRooms).toBe(1);
    }

    const jobs = await context.pool.query<{ status: string }>(
      'SELECT status FROM job_queue WHERE dedupe_key = $1',
      [order.id],
    );
    expect(jobs.rows[0]?.status).toBe('queued');
  });

  it('非法迁移：未支付即确认/入住均返回 KTT_2003', async () => {
    const merchant = await createMerchant('itho' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id);
    const dates = await stockInventory(merchant.id, roomType.id, 2, 2);
    const order = await createOrder(merchant.id, roomType.id, dates[0] as string, dates[1] as string);

    await expect(
      stayUseCases.orders.merchantConfirm({ merchantId: merchant.id, orderId: order.id, accepted: true, ...ACTOR }),
    ).rejects.toMatchObject({ code: 'KTT_2003' });
    await expect(
      stayUseCases.orders.merchantCheckIn({ merchantId: merchant.id, orderId: order.id, checkedInAt: new Date().toISOString(), ...ACTOR }),
    ).rejects.toMatchObject({ code: 'KTT_2003' });
  });

  it('完整状态机：paid -> merchant_confirmed -> checked_in；重复确认幂等', async () => {
    const merchant = await createMerchant('itho' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id);
    const dates = await stockInventory(merchant.id, roomType.id, 2, 2);
    const order = await createOrder(merchant.id, roomType.id, dates[0] as string, dates[1] as string);

    const paid = await stayUseCases.orders.markPaid({ orderId: order.id });
    expect(paid.status).toBe('paid');
    expect(paid.holdExpiresAt).toBeNull();

    const confirmed = await stayUseCases.orders.merchantConfirm({
      merchantId: merchant.id,
      orderId: order.id,
      accepted: true,
      ...ACTOR,
    });
    expect(confirmed.status).toBe('merchant_confirmed');
    const repeated = await stayUseCases.orders.merchantConfirm({
      merchantId: merchant.id,
      orderId: order.id,
      accepted: true,
      ...ACTOR,
    });
    expect(repeated.status).toBe('merchant_confirmed');
    expect(repeated.version).toBe(confirmed.version);

    const checkedIn = await stayUseCases.orders.merchantCheckIn({
      merchantId: merchant.id,
      orderId: order.id,
      checkedInAt: new Date().toISOString(),
      ...ACTOR,
    });
    expect(checkedIn.status).toBe('checked_in');

    // 越权：别的商家确认本订单 -> KTT_1002
    const other = await createMerchant('itho' + randomUUID().slice(0, 4));
    await expect(
      stayUseCases.orders.merchantConfirm({ merchantId: other.id, orderId: order.id, accepted: true, ...ACTOR }),
    ).rejects.toMatchObject({ code: 'KTT_1002' });
  });

  it('商家拒绝未支付订单：转为 cancelled 并释放库存', async () => {
    const merchant = await createMerchant('itho' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id);
    const dates = await stockInventory(merchant.id, roomType.id, 2, 2);
    const order = await createOrder(merchant.id, roomType.id, dates[0] as string, dates[1] as string);

    const rejected = await stayUseCases.orders.merchantConfirm({
      merchantId: merchant.id,
      orderId: order.id,
      accepted: false,
      reason: '线下满房',
      ...ACTOR,
    });
    expect(rejected.status).toBe('cancelled');
    const rows = await stayUseCases.inventory.listRange({ merchantId: merchant.id, roomTypeId: roomType.id, from: dates[0], to: dates[0] });
    expect(rows[0]?.availableRooms).toBe(2);
    expect(rows[0]?.heldRooms).toBe(0);
  });

  it('超时释放：job_queue 领取并执行业务，订单转 expired 且库存归还', async () => {
    const merchant = await createMerchant('itho' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id);
    const dates = await stockInventory(merchant.id, roomType.id, 2, 2);

    // 使用立即到期的支付窗口构造超时订单
    const expiringOrders = new HotelOrderService({
      orders: repositories.hotelOrders,
      inventory: stayUseCases.inventory,
      roomTypes: repositories.roomTypes,
      jobs: repositories.jobs,
      audit: repositories.auditLogs,
      clock: systemClock,
      ids: { next: () => randomUUID() },
      holdMinutes: -5,
    });
    const order = await expiringOrders.createOrder({
      visitorId: await newVisitorId(),
      roomTypeId: roomType.id,
      checkIn: dates[0] as string,
      checkOut: dates[1] as string,
      guestCount: 2,
      roomCount: 1,
    });
    createdOrderIds.push(order.id);
    expect(order.status).toBe('pending_payment');

    const worker = new JobWorker({
      queue: repositories.jobs,
      workerId: 'ktt-it-worker',
      handlers: { [HOTEL_ORDER_EXPIRE_JOB_TYPE]: createHotelOrderExpireHandler(expiringOrders) },
      clock: systemClock,
    });
    const summary = await worker.runOnce(5);
    expect(summary.claimed).toBeGreaterThanOrEqual(1);

    const stored = await repositories.hotelOrders.findById(order.id);
    expect(stored?.status).toBe('expired');

    const rows = await stayUseCases.inventory.listRange({ merchantId: merchant.id, roomTypeId: roomType.id, from: dates[0], to: dates[0] });
    expect(rows[0]?.availableRooms).toBe(2);
    expect(rows[0]?.heldRooms).toBe(0);

    const job = await context.pool.query<{ status: string }>('SELECT status FROM job_queue WHERE dedupe_key = $1', [order.id]);
    expect(job.rows[0]?.status).toBe('succeeded');
  });

  it('HTTP：POST /hotel-orders 幂等，商家确认/入住路由；跨用户读取被拒', async () => {
    const httpContext = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-hotel-order-http' });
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
      const username = 'itho-h-' + randomUUID().slice(0, 8);
      const merchant = await createMerchant('itho' + randomUUID().slice(0, 4), {
        username,
        password: 'ItHotel!2026',
        displayName: '订单管理员',
        role: 'merchant_admin',
      });
      const roomType = await createRoomType(merchant.id);
      const dates = await stockInventory(merchant.id, roomType.id, 2, 2);

      const session = await app.inject({ method: 'POST', url: '/api/v1/sessions/anonymous', payload: { locale: 'ru-RU', channel: 'h5' } });
      const cookie = String(session.headers['set-cookie']).split(';')[0] ?? '';
      const key = randomUUID();
      const payload = { roomTypeId: roomType.id, checkIn: dates[0] as string, checkOut: dates[1] as string, guestCount: 2, roomCount: 1 };

      const created = await app.inject({ method: 'POST', url: '/api/v1/hotel-orders', headers: { cookie, 'idempotency-key': key }, payload });
      expect(created.statusCode).toBe(200);
      const orderId = created.json().data.order.orderId as string;
      createdOrderIds.push(orderId);
      expect(created.json().data.paymentRequired).toBe(true);

      const replay = await app.inject({ method: 'POST', url: '/api/v1/hotel-orders', headers: { cookie, 'idempotency-key': key }, payload });
      expect(replay.statusCode).toBe(200);
      expect(replay.json().data.order.orderId).toBe(orderId);

      const conflict = await app.inject({
        method: 'POST',
        url: '/api/v1/hotel-orders',
        headers: { cookie, 'idempotency-key': key },
        payload: { ...payload, roomCount: 2 },
      });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().error.code).toBe('KTT_1004');

      const otherSession = await app.inject({ method: 'POST', url: '/api/v1/sessions/anonymous', payload: { locale: 'zh-CN', channel: 'h5' } });
      const otherCookie = String(otherSession.headers['set-cookie']).split(';')[0] ?? '';
      const forbidden = await app.inject({ method: 'GET', url: '/api/v1/hotel-orders/' + orderId, headers: { cookie: otherCookie } });
      expect(forbidden.statusCode).toBe(403);
      expect(forbidden.json().error.code).toBe('KTT_1002');

      await httpStay.orders.markPaid({ orderId });
      const login = await app.inject({ method: 'POST', url: '/api/v1/staff/auth/login', payload: { username, password: 'ItHotel!2026' } });
      const token = login.json().data.accessToken as string;
      const auth = { authorization: 'Bearer ' + token };

      const confirm = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/hotel/orders/' + orderId + '/confirm',
        headers: { ...auth, 'idempotency-key': randomUUID() },
        payload: { accepted: true },
      });
      expect(confirm.statusCode).toBe(200);
      expect(confirm.json().data.order.status).toBe('merchant_confirmed');

      const checkIn = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/hotel/orders/' + orderId + '/check-in',
        headers: { ...auth, 'idempotency-key': randomUUID() },
        payload: { checkedInAt: new Date().toISOString() },
      });
      expect(checkIn.statusCode).toBe(200);
      expect(checkIn.json().data.order.status).toBe('checked_in');

      const listed = await app.inject({ method: 'GET', url: '/api/v1/merchant/hotel/orders?status=checked_in', headers: auth });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().data.items.map((item: { orderId: string }) => item.orderId)).toContain(orderId);
    } finally {
      await app.close();
    }
  });
});
