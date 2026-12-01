/**
 * @ktt/domain-ride / application / ride-service —— 出行信息撮合用例（ARCH_SPEC v1.0.20 §7.10）。
 *
 * 硬边界：不派单、不排序分配、不报价、不设计价规则、不经手车费。
 * 隐私：乘客精确位置仅在单有效期内存在；进入终态立即清空；司机临时共享仅该单乘客可见。
 */
import { KttError } from '@ktt/contracts';
import {
  RIDE_POSITION_TTL_MS,
  RIDE_REQUEST_TTL_MS,
  canTransition,
  canVehicleSeeRequests,
  computeExpiresAt,
  computePositionExpiresAt,
  isRequestActive,
  validateNewRequest,
} from '../domain/ride.ts';
import type {
  RideClock,
  RideComplaintRecord,
  RideComplaintRepository,
  RideContactRepository,
  RidePositionRecord,
  RidePositionRepository,
  RideRequestRecord,
  RideRequestRepository,
  RideVehicleRecord,
  RideVehicleRepository,
} from '../ports/index.ts';

/**
 * 出行事务边界（P2-6）：重新发布必须「终止旧单 + 清位置 + 建新单」原子完成，
 * 否则并发或中途失败会同时存在两张活跃单，或旧单取消而新单没建出来。
 */
export interface RideUnitOfWorkPort {
  run<T>(fn: (scope: { requests: RideRequestRepository; positions: RidePositionRepository }) => Promise<T>): Promise<T>;
}

export interface RideServiceDeps {
  vehicles: RideVehicleRepository;
  requests: RideRequestRepository;
  contacts: RideContactRepository;
  complaints: RideComplaintRepository;
  positions: RidePositionRepository;
  clock: RideClock;
  ids: { next(): string };
  requestTtlMs?: number;
  positionTtlMs?: number;
  /** 缺省就地执行（保持既有单元测试兼容）。 */
  uow?: RideUnitOfWorkPort;
}

export interface CreateRideRequestInput {
  visitorId: string;
  locale: string;
  originText: string;
  originLat?: number | null;
  originLng?: number | null;
  destinationText: string;
  destinationLat?: number | null;
  destinationLng?: number | null;
  passengerCount?: number;
  luggageNote?: string | null;
  contactPhoneCiphertext?: string | null;
  contactPhoneHash?: string | null;
}

export class RideService {
  private readonly deps: RideServiceDeps;

  constructor(deps: RideServiceDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.clock.now();
  }

  private ttlMs(): number {
    return this.deps.requestTtlMs ?? RIDE_REQUEST_TTL_MS;
  }

  private positionTtlMs(): number {
    return this.deps.positionTtlMs ?? RIDE_POSITION_TTL_MS;
  }

  /** 资质门禁：未验证/停用的车辆一律 403。 */
  private async requireVerifiedVehicle(vehicleId: string): Promise<RideVehicleRecord> {
    const vehicle = await this.deps.vehicles.findById(vehicleId);
    if (!vehicle) throw new KttError('KTT_1003', '车辆不存在');
    if (!canVehicleSeeRequests(vehicle)) {
      throw new KttError('KTT_1002', '车辆未通过资质审核或已停用');
    }
    return vehicle;
  }

  private async requireOwnRequest(requestId: string, visitorId: string): Promise<RideRequestRecord> {
    const request = await this.deps.requests.findById(requestId);
    if (!request) throw new KttError('KTT_1003', '叫车单不存在');
    if (request.visitorId !== visitorId) throw new KttError('KTT_1002', '无权访问该叫车单');
    return request;
  }

  async createRequest(input: CreateRideRequestInput): Promise<RideRequestRecord> {
    const check = validateNewRequest({
      originText: input.originText,
      destinationText: input.destinationText,
      passengerCount: input.passengerCount,
    });
    if (!check.ok) throw new KttError('KTT_1000', '叫车单参数不合法：' + check.reason);

    const now = this.now();
    return this.deps.requests.create({
      visitorId: input.visitorId,
      locale: input.locale,
      originText: input.originText.trim(),
      originLat: input.originLat ?? null,
      originLng: input.originLng ?? null,
      destinationText: input.destinationText.trim(),
      excludedVehicleIds: [],
      destinationLat: input.destinationLat ?? null,
      destinationLng: input.destinationLng ?? null,
      passengerCount: input.passengerCount ?? 1,
      luggageNote: input.luggageNote ?? null,
      contactPhoneCiphertext: input.contactPhoneCiphertext ?? null,
      contactPhoneHash: input.contactPhoneHash ?? null,
      status: 'open',
      expiresAt: computeExpiresAt(now, this.ttlMs()),
    });
  }

  /**
   * 一键重新发布：终止当前单，并按累积的排除名单创建同参数新单。
   * 排除名单会累计：之前谈不拢的司机不会再次看到这张单。
   */
  async repost(input: { requestId: string; visitorId: string }): Promise<RideRequestRecord> {
    const request = await this.requireOwnRequest(input.requestId, input.visitorId);
    const excluded = new Set(request.excludedVehicleIds);
    if (request.contactedByVehicleId !== null) excluded.add(request.contactedByVehicleId);
    const now = this.now();

    // P2-6：终止旧单 + 清位置 + 建新单必须同一事务。
    return this.unitOfWork().run(async (scope) => {
      if (isRequestActive(request.status, request.expiresAt, now)) {
        const cancelled = await scope.requests.updateStatus(
          request.id,
          { status: 'cancelled', closedAt: now, clearLocation: true },
          ['open', 'contacted'],
        );
        if (!cancelled) throw new KttError('KTT_1004', '旧单状态已变化，请重试');
        await scope.positions.deleteByRequest(request.id);
      }
      return scope.requests.create({
      visitorId: request.visitorId,
      locale: request.locale,
      originText: request.originText,
      originLat: request.originLat,
      originLng: request.originLng,
      destinationText: request.destinationText,
      excludedVehicleIds: [...excluded],
      destinationLat: request.destinationLat,
      destinationLng: request.destinationLng,
      passengerCount: request.passengerCount,
      luggageNote: request.luggageNote,
      contactPhoneCiphertext: request.contactPhoneCiphertext,
      contactPhoneHash: request.contactPhoneHash,
        status: 'open',
        expiresAt: computeExpiresAt(now, this.ttlMs()),
      });
    });
  }

  /** 事务边界；缺省就地执行。 */
  private unitOfWork(): RideUnitOfWorkPort {
    return (
      this.deps.uow ?? {
        run: (fn) => fn({ requests: this.deps.requests, positions: this.deps.positions }),
      }
    );
  }

  async getForVisitor(input: { requestId: string; visitorId: string }): Promise<RideRequestRecord> {
    return this.requireOwnRequest(input.requestId, input.visitorId);
  }

  /** 乘客取消：进入终态并清空精确位置。 */
  async cancel(input: { requestId: string; visitorId: string }): Promise<RideRequestRecord> {
    const request = await this.requireOwnRequest(input.requestId, input.visitorId);
    if (!canTransition(request.status, 'cancelled')) {
      throw new KttError('KTT_1004', '当前状态不可取消');
    }
    const updated = await this.deps.requests.updateStatus(
      request.id,
      { status: 'cancelled', closedAt: this.now(), clearLocation: true },
      ['open', 'contacted'],
    );
    if (!updated) throw new KttError('KTT_1004', '当前状态不可取消');
    // 单关闭即停止共享：临时位置立即删除，不等 30 分钟 TTL。
    await this.deps.positions.deleteByRequest(request.id);
    return updated;
  }

  /** 司机端可见列表：仅 open 且未过期；不返回乘客手机号。 */
  async listOpenForVehicle(vehicleId: string, limit = 20): Promise<RideRequestRecord[]> {
    await this.requireVerifiedVehicle(vehicleId);
    return this.deps.requests.listOpen(this.now(), limit, vehicleId);
  }

  /**
   * 司机联系乘客：标记已联系并返回乘客号码（仅此一次响应）。
   * 同一单被其他车辆联系后，仍允许其他车辆查看，但 contactedByVehicleId 记录首个联系者。
   */
  async contact(input: { requestId: string; vehicleId: string }): Promise<{
    request: RideRequestRecord;
    passengerPhoneCiphertext: string | null;
  }> {
    await this.requireVerifiedVehicle(input.vehicleId);
    const request = await this.deps.requests.findById(input.requestId);
    if (!request) throw new KttError('KTT_1003', '叫车单不存在');

    // 原子抢占：首个联系即锁定该单；并发时只有一辆车能成功。
    const claimed = await this.deps.requests.claimForContact({
      requestId: request.id,
      vehicleId: input.vehicleId,
      now: this.now(),
    });
    // 抢占失败但单已归属自己：上次可能在写审计时中断。此时幂等续做，
    // 而不是把司机永久挡在「当前不可联系」外面。
    const alreadyMine =
      claimed === null &&
      request.contactedByVehicleId === input.vehicleId &&
      isRequestActive(request.status, request.expiresAt, this.now());
    const target = claimed ?? (alreadyMine ? request : null);
    if (!target) {
      if (request.contactedByVehicleId !== null && request.contactedByVehicleId !== input.vehicleId) {
        throw new KttError('KTT_1004', '该单已被其他司机联系');
      }
      if (!isRequestActive(request.status, request.expiresAt, this.now())) {
        throw new KttError('KTT_1004', '叫车单已结束或已过期');
      }
      throw new KttError('KTT_1004', '该单当前不可联系');
    }
    await this.deps.contacts.create({
      requestId: target.id,
      vehicleId: input.vehicleId,
      action: 'called',
    });
    // 返回号码前重读一次：抢占之后乘客可能已取消、或单刚好过期。
    // 这种情况绝不把乘客号码交出去。
    const current = await this.deps.requests.findById(target.id);
    if (!current || !isRequestActive(current.status, current.expiresAt, this.now())) {
      return { request: current ?? target, passengerPhoneCiphertext: null };
    }
    return {
      request: current,
      passengerPhoneCiphertext: current.contactPhoneCiphertext,
    };
  }

  /** 司机标记送达：进入 closed 并清空位置、停止共享。 */
  async close(input: { requestId: string; vehicleId: string }): Promise<RideRequestRecord> {
    await this.requireVerifiedVehicle(input.vehicleId);
    // 仅接单车辆可关闭：归属校验与状态更新在同一条 SQL 里完成。
    const updated = await this.deps.requests.closeByVehicle({
      requestId: input.requestId,
      vehicleId: input.vehicleId,
      now: this.now(),
    });
    if (!updated) {
      const request = await this.deps.requests.findById(input.requestId);
      if (!request) throw new KttError('KTT_1003', '叫车单不存在');
      if (request.contactedByVehicleId !== null && request.contactedByVehicleId !== input.vehicleId) {
        throw new KttError('KTT_1002', '只有接单车辆可以关闭该单');
      }
      // 已由自己关闭：上次可能在写审计或清位置时中断，这里幂等补齐而不是报错。
      if (request.status === 'closed' && request.contactedByVehicleId === input.vehicleId) {
        await this.deps.positions.deleteByRequest(request.id);
        await this.deps.contacts.create({
          requestId: request.id,
          vehicleId: input.vehicleId,
          action: 'closed',
        });
        return request;
      }
      throw new KttError('KTT_1004', '当前状态不可关闭');
    }
    await this.deps.positions.deleteByRequest(updated.id);
    await this.deps.contacts.create({
      requestId: updated.id,
      vehicleId: input.vehicleId,
      action: 'closed',
    });
    return updated;
  }

  /** 接单后临时共享位置：只对该单乘客可见，TTL 30 分钟。 */
  async shareLocation(input: {
    requestId: string;
    vehicleId: string;
    lat: number;
    lng: number;
  }): Promise<{ expiresAt: Date }> {
    await this.requireVerifiedVehicle(input.vehicleId);
    const request = await this.deps.requests.findById(input.requestId);
    if (!request) throw new KttError('KTT_1003', '叫车单不存在');
    if (!isRequestActive(request.status, request.expiresAt, this.now())) {
      throw new KttError('KTT_1004', '叫车单已结束或已过期');
    }
    // P0-7：只有已联系该单的车辆才能写共享位置。
    // 旧实现允许 contactedByVehicleId === null 时任意已认证车辆写入，
    // 恶意司机拿到订单 UUID 就能给乘客展示虚假位置。
    if (request.contactedByVehicleId === null) {
      throw new KttError('KTT_1002', '请先联系乘客后再共享位置');
    }
    if (request.contactedByVehicleId !== input.vehicleId) {
      throw new KttError('KTT_1002', '该单已由其他车辆接单');
    }
    const now = this.now();
    const expiresAt = computePositionExpiresAt(now, this.positionTtlMs());
    await this.deps.positions.upsertShared({
      requestId: request.id,
      vehicleId: input.vehicleId,
      lat: input.lat,
      lng: input.lng,
      expiresAt,
    });
    return { expiresAt };
  }

  /** 乘客读取临时位置：仅本人、仅单有效期内、仅未过期共享。 */
  async getVehicleLocation(input: {
    requestId: string;
    visitorId: string;
  }): Promise<RidePositionRecord | null> {
    const request = await this.requireOwnRequest(input.requestId, input.visitorId);
    if (!isRequestActive(request.status, request.expiresAt, this.now())) return null;
    return this.deps.positions.findActive(request.id, this.now());
  }

  /** 投诉：乘客与司机均可提交。 */
  async submitComplaint(input: {
    requestId: string;
    reporterType: 'visitor' | 'vehicle';
    reporterId: string;
    category: string;
    detail: string;
  }): Promise<RideComplaintRecord> {
    const request = await this.deps.requests.findById(input.requestId);
    if (!request) throw new KttError('KTT_1003', '叫车单不存在');
    if (input.reporterType === 'visitor' && request.visitorId !== input.reporterId) {
      throw new KttError('KTT_1002', '无权对该叫车单投诉');
    }
    if (input.reporterType === 'vehicle') {
      await this.requireVerifiedVehicle(input.reporterId);
    }
    return this.deps.complaints.create({
      requestId: input.requestId,
      reporterType: input.reporterType,
      reporterId: input.reporterId,
      category: input.category,
      detail: input.detail,
    });
  }

  /** 过期清扫（定时作业调用）：返回本次过期的单数。 */
  async expireStale(): Promise<number> {
    return this.deps.requests.expireStale(this.now());
  }

  /** 供管理端：资质审核 / 停用 / 订阅状态。 */
  async reviewVehicle(
    id: string,
    patch: Parameters<RideVehicleRepository['updateQualification']>[1],
  ): Promise<RideVehicleRecord> {
    const updated = await this.deps.vehicles.updateQualification(id, patch);
    if (!updated) throw new KttError('KTT_1003', '车辆不存在');
    return updated;
  }
}
