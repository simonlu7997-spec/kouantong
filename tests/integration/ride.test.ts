/**
 * 集成测试：出行信息撮合（ARCH_SPEC v1.0.20 §7.10 / §10.4.6）。
 *
 * 覆盖：12 分钟 TTL、终态清空坐标、资质门禁、联系返回号码、临时位置生命周期、投诉工单。
 * 直接打真实 Postgres（仓储 + RideService），不经过 HTTP，聚焦业务规则。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { RideService, RIDE_REQUEST_TTL_MS } from '../../packages/domain-ride/src/index.ts';
import { createRideUseCases } from '../../apps/api/src/bootstrap/ride.ts';
import { encryptField } from '../../packages/domain-identity/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
const FIELD_KEY = env.FIELD_ENCRYPTION_KEY ?? 'integration-test-key-32-chars!!!';
const TEST_PHONE_CIPHER = encryptField('13900000000', FIELD_KEY).toString('base64');

let context: DbContext;
let repositories: Repositories;
let service: RideService;
let now: Date;
const createdVehicleIds: string[] = [];
const createdRequestIds: string[] = [];

function makeService(clockNow: Date): RideService {
  return new RideService({
    vehicles: repositories.rideVehicles,
    requests: repositories.rideRequests,
    contacts: repositories.rideContacts,
    complaints: repositories.rideComplaints,
    positions: repositories.ridePositions,
    clock: { now: () => clockNow },
    ids: { next: () => randomUUID() },
  });
}

async function createVehicle(qualification: 'pending' | 'verified'): Promise<string> {
  const vehicle = await repositories.rideVehicles.create({
    operatorCompany: '集成测试车队',
    plateNo: 'IT-' + randomUUID().slice(0, 8),
    driverName: '集成测试司机',
    qualificationStatus: qualification,
    qualificationNote: null,
    contactPhoneCiphertext: Buffer.from('13800000000').toString('base64'),
    contactPhoneHash: randomUUID(),
    supportsKazakh: false,
    supportsRussian: true,
    subscriptionStatus: 'trial',
    status: 'active',
    passwordHash: 'not-used-in-service-tests',
  });
  createdVehicleIds.push(vehicle.id);
  return vehicle.id;
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-ride' });
  repositories = createRepositories(context.db);
  now = new Date();
  service = makeService(now);
});

afterAll(async () => {
  if (createdRequestIds.length > 0) {
    await context.db.deleteFrom('ride_complaints').where('request_id', 'in', createdRequestIds).execute();
    await context.db.deleteFrom('ride_contact_events').where('request_id', 'in', createdRequestIds).execute();
    await context.db.deleteFrom('ride_request_positions').where('request_id', 'in', createdRequestIds).execute();
    await context.db.deleteFrom('ride_requests').where('id', 'in', createdRequestIds).execute();
  }
  if (createdVehicleIds.length > 0) {
    await context.db.deleteFrom('ride_vehicles').where('id', 'in', createdVehicleIds).execute();
  }
  await context.close();
});

describe('出行：叫车单生命周期', () => {
  it('创建后 12 分钟过期', async () => {
    const request = await service.createRequest({
      visitorId: randomUUID(),
      locale: 'zh-CN',
      originText: '口岸',
      originLat: 44.2,
      originLng: 80.4,
      destinationText: '可克达拉',
      passengerCount: 2,
    });
    createdRequestIds.push(request.id);
    expect(request.status).toBe('open');
    const ttl = request.expiresAt.getTime() - now.getTime();
    expect(Math.abs(ttl - RIDE_REQUEST_TTL_MS)).toBeLessThan(2000);
  });

  it('取消后清空精确位置', async () => {
    const visitorId = randomUUID();
    const request = await service.createRequest({
      visitorId,
      locale: 'zh-CN',
      originText: '口岸',
      originLat: 44.2,
      originLng: 80.4,
      destinationText: '可克达拉',
    });
    createdRequestIds.push(request.id);
    const cancelled = await service.cancel({ requestId: request.id, visitorId });
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.originLat).toBeNull();
    expect(cancelled.originLng).toBeNull();
  });

  it('超过 12 分钟后被清扫为 expired 并清空坐标', async () => {
    const visitorId = randomUUID();
    const request = await service.createRequest({
      visitorId,
      locale: 'zh-CN',
      originText: '口岸',
      originLat: 44.2,
      originLng: 80.4,
      destinationText: '可克达拉',
    });
    createdRequestIds.push(request.id);
    const later = new Date(now.getTime() + RIDE_REQUEST_TTL_MS + 60_000);
    const swept = await makeService(later).expireStale();
    expect(swept).toBeGreaterThanOrEqual(1);
    const reloaded = await repositories.rideRequests.findById(request.id);
    expect(reloaded?.status).toBe('expired');
    expect(reloaded?.originLat).toBeNull();
    expect(reloaded?.originLng).toBeNull();
  });
});

describe('出行：目的地坐标', () => {
  it('乘客确认的目的地坐标随单持久化，并出现在司机可见列表', async () => {
    const vehicleId = await createVehicle('verified');
    const request = await service.createRequest({
      visitorId: randomUUID(),
      locale: 'zh-CN',
      originText: '口岸',
      destinationText: '可克达拉',
      destinationLat: 43.68,
      destinationLng: 80.42,
    });
    createdRequestIds.push(request.id);

    expect(request.destinationLat).toBeCloseTo(43.68, 3);
    expect(request.destinationLng).toBeCloseTo(80.42, 3);

    const list = await service.listOpenForVehicle(vehicleId);
    const mine = list.find((item) => item.id === request.id);
    expect(mine?.destinationLat).toBeCloseTo(43.68, 3);
    expect(mine?.destinationLng).toBeCloseTo(80.42, 3);
  });

  it('未确认目的地坐标时保持 null，不影响下单', async () => {
    const request = await service.createRequest({
      visitorId: randomUUID(),
      locale: 'zh-CN',
      originText: '口岸',
      destinationText: '可克达拉',
    });
    createdRequestIds.push(request.id);
    expect(request.destinationLat).toBeNull();
    expect(request.destinationLng).toBeNull();
  });
});

describe('出行：列表游标分页', () => {
  it('偏移游标遍历不重不漏（主键是随机 UUID，不能用 id 大小翻页）', async () => {
    for (let index = 0; index < 3; index += 1) {
      await createVehicle('verified');
    }
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await repositories.rideVehicles.list({ limit: 2, cursor });
      expect(page.items.length).toBeLessThanOrEqual(2);
      for (const item of page.items) {
        expect(seen.has(item.id), '分页遍历出现重复行，说明游标实现有误').toBe(false);
        seen.add(item.id);
      }
      cursor = page.nextCursor;
      pages += 1;
      expect(pages, '分页未收敛，可能存在游标不前进').toBeLessThan(50);
    } while (cursor !== null);
    expect(seen.size).toBeGreaterThanOrEqual(3);
  });
});

describe('出行：重新发布与司机排除', () => {
  it('重新发布后旧单终止，已联系司机看不到新单，其他司机仍可见', async () => {
    const visitorId = randomUUID();
    const vehicleA = await createVehicle('verified');
    const vehicleB = await createVehicle('verified');

    const original = await service.createRequest({
      visitorId,
      locale: 'zh-CN',
      originText: '口岸',
      originLat: 44.2,
      originLng: 80.4,
      destinationText: '可克达拉',
    });
    createdRequestIds.push(original.id);

    await service.contact({ requestId: original.id, vehicleId: vehicleA });

    const reposted = await service.repost({ requestId: original.id, visitorId });
    createdRequestIds.push(reposted.id);

    expect(reposted.id).not.toBe(original.id);
    expect(reposted.status).toBe('open');
    expect(reposted.excludedVehicleIds).toContain(vehicleA);
    expect(reposted.originText).toBe(original.originText);
    expect(reposted.destinationText).toBe(original.destinationText);

    const oldReloaded = await repositories.rideRequests.findById(original.id);
    expect(oldReloaded?.status).toBe('cancelled');

    const listA = await service.listOpenForVehicle(vehicleA);
    expect(listA.some((item) => item.id === reposted.id)).toBe(false);

    const listB = await service.listOpenForVehicle(vehicleB);
    expect(listB.some((item) => item.id === reposted.id)).toBe(true);
  });

  it('排除名单会累计：连续换司机后两个司机都看不到', async () => {
    const visitorId = randomUUID();
    const vehicleA = await createVehicle('verified');
    const vehicleB = await createVehicle('verified');

    const first = await service.createRequest({
      visitorId,
      locale: 'zh-CN',
      originText: '口岸',
      destinationText: '可克达拉',
    });
    createdRequestIds.push(first.id);
    await service.contact({ requestId: first.id, vehicleId: vehicleA });
    const second = await service.repost({ requestId: first.id, visitorId });
    createdRequestIds.push(second.id);
    await service.contact({ requestId: second.id, vehicleId: vehicleB });
    const third = await service.repost({ requestId: second.id, visitorId });
    createdRequestIds.push(third.id);

    expect(third.excludedVehicleIds).toEqual(expect.arrayContaining([vehicleA, vehicleB]));
    const listA = await service.listOpenForVehicle(vehicleA);
    const listB = await service.listOpenForVehicle(vehicleB);
    expect(listA.some((item) => item.id === third.id)).toBe(false);
    expect(listB.some((item) => item.id === third.id)).toBe(false);
  });
});

describe('出行：终态位置兜底清理', () => {
  it('清扫作业会删除终态单残留的临时位置（模拟删除失败）', async () => {
    const visitorId = randomUUID();
    const request = await service.createRequest({
      visitorId,
      locale: 'zh-CN',
      originText: '口岸',
      destinationText: '可克达拉',
    });
    createdRequestIds.push(request.id);
    await service.cancel({ requestId: request.id, visitorId });

    const vehicleId = await createVehicle('verified');
    // 直接写入一条残留位置：单已取消、但删除曾经失败，位点仍留在库里。
    await context.db
      .insertInto('ride_request_positions')
      .values({
        request_id: request.id,
        vehicle_id: vehicleId,
        lat: 44.2,
        lng: 80.4,
        expires_at: new Date(now.getTime() + 30 * 60 * 1000),
      } as never)
      .execute();

    await makeService(new Date(now.getTime() + 1000)).expireStale();

    const rows = await context.db
      .selectFrom('ride_request_positions')
      .select('id')
      .where('request_id', '=', request.id)
      .execute();
    expect(rows).toHaveLength(0);
  });
});

describe('出行：资质门禁与联系', () => {
  it('未通过资质审核的车辆看不到单、也不能联系', async () => {
    const pendingVehicle = await createVehicle('pending');
    const request = await service.createRequest({
      visitorId: randomUUID(),
      locale: 'zh-CN',
      originText: '口岸',
      originLat: 44.2,
      originLng: 80.4,
      destinationText: '可克达拉',
    });
    createdRequestIds.push(request.id);
    await expect(service.listOpenForVehicle(pendingVehicle)).rejects.toThrow();
    await expect(service.contact({ requestId: request.id, vehicleId: pendingVehicle })).rejects.toThrow();
  });

  it('验证车辆联系后返回乘客号码并标记 contacted', async () => {
    const vehicleId = await createVehicle('verified');
    const request = await service.createRequest({
      visitorId: randomUUID(),
      locale: 'zh-CN',
      originText: '口岸',
      originLat: 44.2,
      originLng: 80.4,
      destinationText: '可克达拉',
      // 密文列只接受 AES-256-GCM 结果（base64），明文绝不入库。
      contactPhoneCiphertext: TEST_PHONE_CIPHER,
      contactPhoneHash: randomUUID(),
    });
    createdRequestIds.push(request.id);
    const result = await service.contact({ requestId: request.id, vehicleId });
    expect(result.passengerPhoneCiphertext).toBe(TEST_PHONE_CIPHER);
    // 隐私边界在 HTTP 视图层剥离手机号（routes/ride.ts 的视图映射）；
    // 服务层返回完整记录用于内部流转，这里断言状态与接单车辆归属。
    const list = await service.listOpenForVehicle(vehicleId);
    const mine = list.find((item) => item.id === request.id);
    expect(mine?.status).toBe('contacted');
    expect(mine?.contactedByVehicleId).toBe(vehicleId);

    // 首个联系即锁定：其他验证车辆不能再联系，也不能关闭
    const secondVehicle = await createVehicle('verified');
    await expect(service.contact({ requestId: request.id, vehicleId: secondVehicle })).rejects.toThrow();
    await expect(service.close({ requestId: request.id, vehicleId: secondVehicle })).rejects.toThrow();

    const closed = await service.close({ requestId: request.id, vehicleId });
    expect(closed.status).toBe('closed');
    expect(closed.originLat).toBeNull();
  });
});

describe('出行：运营开通车辆', () => {
  it('开通后可用车牌+密码登录，密码以哈希存储', async () => {
    const useCases = createRideUseCases({
      accessTokenSecret: 'integration-test-access-token-secret-32',
      fieldEncryptionKey: 'integration-test-field-key-32-chars!',
      repositories,
    });
    const plate = 'IT' + randomUUID().slice(0, 6).toUpperCase();
    const vehicle = await useCases.createVehicle({
      operatorCompany: '集成测试车队',
      plateNo: plate,
      contactPhone: '13800000001',
      password: 'Passw0rd!2026',
    });
    createdVehicleIds.push(vehicle.id);
    expect(vehicle.qualificationStatus).toBe('pending');
    expect(vehicle.passwordHash).not.toContain('Passw0rd');

    const session = await useCases.login({ account: plate, password: 'Passw0rd!2026' });
    expect(session.vehicleId).toBe(vehicle.id);
    expect(session.accessToken.length).toBeGreaterThan(16);

    await expect(useCases.login({ account: plate, password: 'wrong-password' })).rejects.toThrow();
    await expect(
      useCases.createVehicle({
        operatorCompany: '重复车队',
        plateNo: plate,
        contactPhone: '13800000002',
        password: 'Passw0rd!2026',
      }),
    ).rejects.toThrow();
  });
});

describe('出行：临时位置与投诉', () => {
  it('共享后仅本人可读，超过 TTL 读不到', async () => {
    const vehicleId = await createVehicle('verified');
    const visitorId = randomUUID();
    const request = await service.createRequest({
      visitorId,
      locale: 'zh-CN',
      originText: '口岸',
      originLat: 44.2,
      originLng: 80.4,
      destinationText: '可克达拉',
    });
    createdRequestIds.push(request.id);
    await service.contact({ requestId: request.id, vehicleId });
    await service.shareLocation({ requestId: request.id, vehicleId, lat: 44.21, lng: 80.41 });

    const mine = await service.getVehicleLocation({ requestId: request.id, visitorId });
    expect(mine?.lat).toBeCloseTo(44.21, 3);

    await expect(
      service.getVehicleLocation({ requestId: request.id, visitorId: randomUUID() }),
    ).rejects.toThrow();

    const later = new Date(now.getTime() + 31 * 60 * 1000);
    const expired = await makeService(later).getVehicleLocation({ requestId: request.id, visitorId });
    expect(expired).toBeNull();

    // 单关闭即停止共享：临时位置记录必须被删除，不等 30 分钟 TTL
    await service.close({ requestId: request.id, vehicleId });
    const rows = await context.db
      .selectFrom('ride_request_positions')
      .select('id')
      .where('request_id', '=', request.id)
      .execute();
    expect(rows).toHaveLength(0);
  });

  it('P0-7 未联系乘客的车辆不能写入共享位置', async () => {
    const vehicleId = await createVehicle('verified');
    const otherVehicleId = await createVehicle('verified');
    const visitorId = randomUUID();
    const request = await service.createRequest({
      visitorId,
      locale: 'zh-CN',
      originText: '口岸',
      destinationText: '可克达拉',
    });
    createdRequestIds.push(request.id);

    // 尚未有任何车辆联系该单：任何司机都不允许写入位置（旧实现会放行）。
    await expect(
      service.shareLocation({ requestId: request.id, vehicleId, lat: 44.21, lng: 80.41 }),
    ).rejects.toThrow('请先联系乘客');

    // 另一辆车联系后再由未接单车辆写入也必须被拒。
    await service.contact({ requestId: request.id, vehicleId: otherVehicleId });
    await expect(
      service.shareLocation({ requestId: request.id, vehicleId, lat: 44.22, lng: 80.42 }),
    ).rejects.toThrow('该单已由其他车辆接单');

    // 已联系车辆可以写入。
    await service.shareLocation({ requestId: request.id, vehicleId: otherVehicleId, lat: 44.23, lng: 80.43 });
    const mine = await service.getVehicleLocation({ requestId: request.id, visitorId });
    expect(mine?.lat).toBeCloseTo(44.23, 3);
  });

  it('乘客投诉可创建并流转', async () => {
    const visitorId = randomUUID();
    const request = await service.createRequest({
      visitorId,
      locale: 'zh-CN',
      originText: '口岸',
      destinationText: '可克达拉',
    });
    createdRequestIds.push(request.id);
    const complaint = await service.submitComplaint({
      requestId: request.id,
      reporterType: 'visitor',
      reporterId: visitorId,
      category: 'service',
      detail: '司机未按时到达',
    });
    expect(complaint.status).toBe('open');
    const updated = await repositories.rideComplaints.update(complaint.id, {
      status: 'resolved',
      resolution: '已与乘客沟通并补偿',
    });
    expect(updated?.status).toBe('resolved');
    expect(updated?.resolution).toContain('补偿');
  });
});
