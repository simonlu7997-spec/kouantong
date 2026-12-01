/**
 * @ktt/api / routes / ride —— 出行信息撮合（ARCH_SPEC v1.0.20 §7.10）。
 *
 * 三类角色：乘客（访客 Cookie）、司机（独立 Bearer 令牌 role='driver'）、运营（员工）。
 * 隐私：司机列表不返回乘客号码；号码只在「联系」响应中出现一次；位置仅单内可见。
 */
import { z } from 'zod';
import { KttError, rideApi } from '@ktt/contracts';
import type { KyselyIdempotencyRepository } from '@ktt/db';
import type { RideUseCases } from '../bootstrap/ride.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { aggregateFleetIntoGridCells } from '@ktt/domain-ride';
import { requireVisitor } from '../plugins/auth.ts';
import { envelope } from '../plugins/errors.ts';
import { idempotencyKeyOf, requirePermission } from '../plugins/guards.ts';
import { runIdempotent, sendIdempotentOutcome } from '../plugins/idempotency.ts';

export interface RideRouteDeps {
  ride: RideUseCases;
  idempotency: KyselyIdempotencyRepository;
}

function toRequestView(record: {
  id: string;
  status: string;
  originText: string;
  originLat: number | null;
  originLng: number | null;
  destinationText: string;
  destinationLat: number | null;
  destinationLng: number | null;
  passengerCount: number;
  contactedByVehicleId: string | null;
  expiresAt: Date;
  createdAt: Date;
}): Record<string, unknown> {
  return {
    rideRequestId: record.id,
    status: record.status,
    originText: record.originText,
    originLat: record.originLat,
    originLng: record.originLng,
    destinationText: record.destinationText,
    destinationLat: record.destinationLat,
    destinationLng: record.destinationLng,
    passengerCount: record.passengerCount,
    contacted: record.status === 'contacted' || record.contactedByVehicleId !== null,
    expiresAt: record.expiresAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
    // 重构 v2 §5.2：以后端 expiresAt 为准（当前冻结 TTL 12 分钟）。
    remainingSeconds: Math.max(0, Math.floor((record.expiresAt.getTime() - Date.now()) / 1000)),
    contactedVehicle: undefined,
    driverLocationAvailable: undefined,
  };
}

/** 幂等键必须由客户端显式提供：缺失时不能退回请求体哈希，否则合法重复操作会被合并。 */
function requireIdempotencyKey(request: Parameters<typeof idempotencyKeyOf>[0], action: string): string {
  const key = idempotencyKeyOf(request);
  if (!key) throw new KttError('KTT_1000', '缺少 Idempotency-Key', { action });
  return key;
}

function requireDriver(request: { headers: Record<string, unknown> }, deps: RideRouteDeps): string {
  const header = String(request.headers.authorization ?? '');
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const session = token.length > 0 ? deps.ride.verifyDriverToken(token) : null;
  if (!session) throw new KttError('KTT_1001', '司机未认证或令牌已过期');
  return session.vehicleId;
}

export async function registerRideRoutes(app: AppFastify, deps: RideRouteDeps): Promise<void> {
  const params = rideApi.rideIdParamsSchema;
  /** 运营列表统一游标分页：cursor 是下一页的偏移量（表主键为随机 UUID，不能按 id 大小翻页）。 */
  const adminListQuery = z.object({ cursor: z.string().min(1).optional() });

  // ── 乘客 ────────────────────────────────────────────────────────────
  app.post('/rides', { schema: { body: rideApi.createRideRequestInputSchema } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const body = request.body as z.infer<typeof rideApi.createRideRequestInputSchema>;
    const key = requireIdempotencyKey(request, 'createRideRequest');
    const outcome = await runIdempotent(
      { repository: deps.idempotency, scope: 'createRideRequest:' + visitorId, key, request, body },
      async () => {
        const record = await deps.ride.service.createRequest({
          visitorId,
          locale: body.locale,
          originText: body.originText,
          originLat: body.originLat ?? null,
          originLng: body.originLng ?? null,
          destinationText: body.destinationText,
          destinationLat: body.destinationLat ?? null,
          destinationLng: body.destinationLng ?? null,
          passengerCount: body.passengerCount ?? 1,
          luggageNote: body.luggageNote ?? null,
          contactPhoneCiphertext: body.contactPhone !== undefined ? deps.ride.encryptPhone(body.contactPhone) : null,
          // P1-4：统一走规范化 + pepper 的不可逆哈希（无法解析则视为未提供）。
          contactPhoneHash: body.contactPhone !== undefined ? deps.ride.hashPhone(body.contactPhone) : null,
        });
        return {
          status: 200,
          body: envelope(request, { request: toRequestView(record) }),
          resourceId: record.id,
        };
      },
    );
    return sendIdempotentOutcome(reply, outcome);
  });

  // 乘客端地图：附近已认证车辆（只回最近 10 分钟有位置上报的 verified+active 车辆）。
  // 必须注册在 '/rides/:id' 之前：静态路径优先，避免被参数路由吃掉。
  app.get(
    '/rides/vehicles/nearby',
    { schema: { querystring: rideApi.nearbyVehiclesQuerySchema } },
    async (request, reply) => {
      requireVisitor(request);
      const query = request.query as z.infer<typeof rideApi.nearbyVehiclesQuerySchema>;
      const vehicles = await deps.ride.repositories.rideVehicles.listNearby({
        latitude: query.latitude,
        longitude: query.longitude,
        radiusMeters: query.radiusMeters ?? 5000,
        // 30 分钟内的位置视为有效：司机端尚未接入持续上报，过短会让地图长期为空。
        maxAgeMinutes: 30,
      });
      // P0-6：只返回约 1.1km 网格的车辆数量，不返回 vehicleId / 车牌 / 精确坐标。
      // 精确位置只允许经「已联系该单的司机」写入、且仅该单乘客读取。
      return reply.send(envelope(request, { cells: aggregateFleetIntoGridCells(vehicles) }));
    },
  );

  app.get('/rides/:id', { schema: { params } }, async (request) => {
    const visitorId = requireVisitor(request);
    const { id } = request.params as z.infer<typeof params>;
    const record = await deps.ride.service.getForVisitor({ requestId: id, visitorId });
    const view = toRequestView(record);
    // 重构 v2 §5.2：接单司机概要 + 司机是否已共享位置（不返回未锁定车辆列表）。
    if (record.contactedByVehicleId !== null) {
      const vehicle = await deps.ride.repositories.rideVehicles.findById(record.contactedByVehicleId);
      if (vehicle) {
        view.contactedVehicle = {
          vehicleId: vehicle.id,
          plateNo: vehicle.plateNo,
          driverName: vehicle.driverName,
          vehicleModel: vehicle.vehicleModel,
        };
      }
    }
    const position = await deps.ride.repositories.ridePositions.findActive(record.id, new Date());
    view.driverLocationAvailable = position !== null;
    return envelope(request, { request: view });
  });

  app.post('/rides/:id/cancel', { schema: { params } }, async (request) => {
    const visitorId = requireVisitor(request);
    const { id } = request.params as z.infer<typeof params>;
    const record = await deps.ride.service.cancel({ requestId: id, visitorId });
    return envelope(request, { request: toRequestView(record) });
  });

  app.post('/rides/:id/repost', { schema: { params } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const { id } = request.params as z.infer<typeof params>;
    // 同一次重发只产生一张新单：双击/超时重试复用同一个幂等键。
    const key = requireIdempotencyKey(request, 'repostRideRequest');
    const outcome = await runIdempotent(
      { repository: deps.idempotency, scope: 'repostRideRequest:' + visitorId, key, request, body: {} },
      async () => {
        const record = await deps.ride.service.repost({ requestId: id, visitorId });
        return {
          status: 200,
          body: envelope(request, { request: toRequestView(record) }),
          resourceId: record.id,
        };
      },
    );
    return sendIdempotentOutcome(reply, outcome);
  });

  app.get('/rides/:id/vehicle-location', { schema: { params } }, async (request) => {
    const visitorId = requireVisitor(request);
    const { id } = request.params as z.infer<typeof params>;
    const position = await deps.ride.service.getVehicleLocation({ requestId: id, visitorId });
    return envelope(request, {
      location: position
        ? {
            latitude: position.lat,
            longitude: position.lng,
            sharedAt: position.sharedAt.toISOString(),
            expiresAt: position.expiresAt.toISOString(),
          }
        : null,
    });
  });

  app.post(
    '/rides/:id/complaints',
    { schema: { params, body: rideApi.createComplaintInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const { id } = request.params as z.infer<typeof params>;
      const body = request.body as z.infer<typeof rideApi.createComplaintInputSchema>;
      // 契约声明 idempotency-key-required：同键重复提交只产生一张工单。
      const key = requireIdempotencyKey(request, 'createRideComplaint');
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'createRideComplaint:' + visitorId, key, request, body },
        async () => {
          const complaint = await deps.ride.service.submitComplaint({
            requestId: id,
            reporterType: 'visitor',
            reporterId: visitorId,
            category: body.category,
            detail: body.detail,
          });
          return {
            status: 200,
            body: envelope(request, {
              complaint: {
                complaintId: complaint.id,
                rideRequestId: complaint.requestId,
                reporterType: complaint.reporterType,
                category: complaint.category,
                status: complaint.status,
                createdAt: complaint.createdAt.toISOString(),
              },
            }),
            resourceId: complaint.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  // ── 司机端 ──────────────────────────────────────────────────────────
  app.post('/driver/auth/login', { schema: { body: rideApi.driverLoginInputSchema } }, async (request) => {
    const body = request.body as z.infer<typeof rideApi.driverLoginInputSchema>;
    const result = await deps.ride.login({ account: body.account, password: body.password });
    return envelope(request, {
      vehicleId: result.vehicleId,
      accessToken: result.accessToken,
      expiresAt: new Date(Date.now() + result.expiresIn * 1000).toISOString(),
    });
  });

  app.get('/driver/rides', async (request) => {
    const vehicleId = requireDriver(request, deps);
    const items = await deps.ride.service.listOpenForVehicle(vehicleId);
    return envelope(request, {
      items: items.map((item) => ({
        rideRequestId: item.id,
        originText: item.originText,
        destinationText: item.destinationText,
        passengerCount: item.passengerCount,
        locale: item.locale,
        createdAt: item.createdAt.toISOString(),
        expiresAt: item.expiresAt.toISOString(),
        contactedByMe: item.contactedByVehicleId === vehicleId,
        contactedByOther: item.contactedByVehicleId !== null && item.contactedByVehicleId !== vehicleId,
        originLat: item.originLat,
        originLng: item.originLng,
        destinationLat: item.destinationLat,
        destinationLng: item.destinationLng,
      })),
    });
  });

  app.post('/driver/rides/:id/contact', { schema: { params } }, async (request) => {
    const vehicleId = requireDriver(request, deps);
    const { id } = request.params as z.infer<typeof params>;
    const result = await deps.ride.service.contact({ requestId: id, vehicleId });
    return envelope(request, {
      rideRequestId: result.request.id,
      // 仅此响应解密返回一次；列表接口永不返回号码。
      passengerPhone:
        result.passengerPhoneCiphertext !== null
          ? deps.ride.decryptPhone(result.passengerPhoneCiphertext)
          : null,
    });
  });

  app.post('/driver/rides/:id/close', { schema: { params } }, async (request) => {
    const vehicleId = requireDriver(request, deps);
    const { id } = request.params as z.infer<typeof params>;
    const record = await deps.ride.service.close({ requestId: id, vehicleId });
    return envelope(request, { request: toRequestView(record) });
  });

  app.post(
    '/driver/rides/:id/share-location',
    { schema: { params, body: rideApi.shareLocationInputSchema } },
    async (request) => {
      const vehicleId = requireDriver(request, deps);
      const { id } = request.params as z.infer<typeof params>;
      const body = request.body as z.infer<typeof rideApi.shareLocationInputSchema>;
      const result = await deps.ride.service.shareLocation({
        requestId: id,
        vehicleId,
        lat: body.latitude,
        lng: body.longitude,
      });
      return envelope(request, { expiresAt: result.expiresAt.toISOString() });
    },
  );

  app.post(
    '/driver/rides/:id/complaints',
    { schema: { params, body: rideApi.createComplaintInputSchema } },
    async (request, reply) => {
      const vehicleId = requireDriver(request, deps);
      const { id } = request.params as z.infer<typeof params>;
      const body = request.body as z.infer<typeof rideApi.createComplaintInputSchema>;
      const key = requireIdempotencyKey(request, 'createDriverComplaint');
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'createDriverComplaint:' + vehicleId, key, request, body },
        async () => {
          const complaint = await deps.ride.service.submitComplaint({
            requestId: id,
            reporterType: 'vehicle',
            reporterId: vehicleId,
            category: body.category,
            detail: body.detail,
          });
          return {
            status: 200,
            body: envelope(request, {
              complaint: {
                complaintId: complaint.id,
                rideRequestId: complaint.requestId,
                reporterType: complaint.reporterType,
                category: complaint.category,
                status: complaint.status,
                createdAt: complaint.createdAt.toISOString(),
              },
            }),
            resourceId: complaint.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  // ── 运营 ────────────────────────────────────────────────────────────
  app.get('/admin/ride-vehicles', { schema: { querystring: adminListQuery } }, async (request) => {
    requirePermission(request, 'admin.ride.read');
    const query = request.query as z.infer<typeof adminListQuery>;
    const page = await deps.ride.repositories.rideVehicles.list({ limit: 50, cursor: query.cursor ?? null });
    return envelope(request, {
      items: page.items.map((vehicle) => toVehicleView(vehicle)),
      nextCursor: page.nextCursor,
    });
  });

  app.post(
    '/admin/ride-vehicles',
    { schema: { body: rideApi.adminCreateRideVehicleInputSchema } },
    async (request) => {
      requirePermission(request, 'admin.ride.write');
      const body = request.body as z.infer<typeof rideApi.adminCreateRideVehicleInputSchema>;
      const vehicle = await deps.ride.createVehicle({
        operatorCompany: body.operatorCompany,
        plateNo: body.plateNo,
        ...(body.driverName !== undefined ? { driverName: body.driverName } : {}),
        contactPhone: body.contactPhone,
        password: body.password,
        ...(body.supportsKazakh !== undefined ? { supportsKazakh: body.supportsKazakh } : {}),
        ...(body.supportsRussian !== undefined ? { supportsRussian: body.supportsRussian } : {}),
      });
      return envelope(request, { vehicle: toVehicleView(vehicle) });
    },
  );

  app.patch(
    '/admin/ride-vehicles/:id',
    { schema: { params, body: rideApi.adminRideVehiclePatchInputSchema } },
    async (request) => {
      requirePermission(request, 'admin.ride.write');
      const { id } = request.params as z.infer<typeof params>;
      const body = request.body as z.infer<typeof rideApi.adminRideVehiclePatchInputSchema>;
      // 审计/排障只记录状态枚举与「是否带某字段」，自由文本（备注、姓名）一律不落日志。
      request.log.info(
        {
          vehiclePatch: {
            qualificationStatus: body.qualificationStatus,
            subscriptionStatus: body.subscriptionStatus,
            status: body.status,
            hasQualificationNote: body.qualificationNote !== undefined,
            hasDriverName: body.driverName !== undefined,
          },
        },
        '车辆资质/状态变更请求',
      );
      const vehicle = await deps.ride.service.reviewVehicle(id, {
        ...(body.qualificationStatus !== undefined ? { qualificationStatus: body.qualificationStatus } : {}),
        ...(body.qualificationNote !== undefined ? { qualificationNote: body.qualificationNote } : {}),
        ...(body.subscriptionStatus !== undefined ? { subscriptionStatus: body.subscriptionStatus } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
      });
      return envelope(request, { vehicle: toVehicleView(vehicle) });
    },
  );

  app.get('/admin/ride-complaints', { schema: { querystring: adminListQuery } }, async (request) => {
    requirePermission(request, 'admin.ride.read');
    const query = request.query as z.infer<typeof adminListQuery>;
    const page = await deps.ride.repositories.rideComplaints.list({ limit: 50, cursor: query.cursor ?? null });
    return envelope(request, {
      items: page.items.map((item) => ({
        complaintId: item.id,
        rideRequestId: item.requestId,
        reporterType: item.reporterType,
        category: item.category,
        detail: item.detail,
        status: item.status,
        handledBy: item.handledBy,
        handledAt: item.handledAt ? item.handledAt.toISOString() : null,
        resolution: item.resolution,
        createdAt: item.createdAt.toISOString(),
      })),
      nextCursor: page.nextCursor,
    });
  });

  app.patch(
    '/admin/ride-complaints/:id',
    { schema: { params, body: rideApi.adminComplaintPatchInputSchema } },
    async (request) => {
      requirePermission(request, 'admin.ride.write');
      const { id } = request.params as z.infer<typeof params>;
      const body = request.body as z.infer<typeof rideApi.adminComplaintPatchInputSchema>;
      const updated = await deps.ride.repositories.rideComplaints.update(id, {
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.resolution !== undefined ? { resolution: body.resolution } : {}),
      });
      if (!updated) throw new KttError('KTT_1003', '投诉不存在');
      return envelope(request, {
        complaint: {
          complaintId: updated.id,
          rideRequestId: updated.requestId,
          reporterType: updated.reporterType,
          category: updated.category,
          detail: updated.detail,
          status: updated.status,
          handledBy: updated.handledBy,
          handledAt: updated.handledAt ? updated.handledAt.toISOString() : null,
          resolution: updated.resolution,
          createdAt: updated.createdAt.toISOString(),
        },
      });
    },
  );
}

function toVehicleView(vehicle: {
  id: string;
  operatorCompany: string;
  plateNo: string;
  driverName: string | null;
  qualificationStatus: string;
  qualificationNote: string | null;
  subscriptionStatus: string;
  status: string;
  supportsKazakh: boolean;
  supportsRussian: boolean;
  createdAt: Date;
}) {
  return {
    vehicleId: vehicle.id,
    operatorCompany: vehicle.operatorCompany,
    plateNo: vehicle.plateNo,
    driverName: vehicle.driverName,
    qualificationStatus: vehicle.qualificationStatus,
    qualificationNote: vehicle.qualificationNote,
    subscriptionStatus: vehicle.subscriptionStatus,
    status: vehicle.status,
    supportsKazakh: vehicle.supportsKazakh,
    supportsRussian: vehicle.supportsRussian,
    createdAt: vehicle.createdAt.toISOString(),
  };
}


