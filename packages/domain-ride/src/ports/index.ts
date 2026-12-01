/** @ktt/domain-ride / ports —— 出行模块的仓储契约（§7.10）。 */
import type {
  RideComplaintStatus,
  RideContactAction,
  RideQualification,
  RideReporterType,
  RideStatus,
  RideSubscriptionStatus,
  RideVehicleStatus,
} from '../domain/ride.ts';

export interface RideVehicleRecord {
  id: string;
  operatorCompany: string;
  plateNo: string;
  /** 实际驾驶员姓名（运营录入，可空）。 */
  driverName: string | null;
  /** 车辆型号（运营录入，可空）。 */
  vehicleModel: string | null;
  /** 最近一次上报位置；为空表示未上报，乘客端不在地图上展示。 */
  lastLatitude: number | null;
  lastLongitude: number | null;
  locationUpdatedAt: Date | null;
  qualificationStatus: RideQualification;
  qualificationNote: string | null;
  contactPhoneCiphertext: string;
  contactPhoneHash: string;
  supportsKazakh: boolean;
  supportsRussian: boolean;
  subscriptionStatus: RideSubscriptionStatus;
  status: RideVehicleStatus;
  passwordHash: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RideRequestRecord {
  id: string;
  visitorId: string;
  locale: string;
  originText: string;
  originLat: number | null;
  originLng: number | null;
  destinationText: string;
  /** 重新发布时累计排除的车辆 id（谈不拢的司机不会再看到新单）。 */
  excludedVehicleIds: string[];
  /** 乘客在地图上确认的目的地坐标（GCJ-02）；未确认时为 null。 */
  destinationLat: number | null;
  destinationLng: number | null;
  passengerCount: number;
  luggageNote: string | null;
  contactPhoneCiphertext: string | null;
  contactPhoneHash: string | null;
  status: RideStatus;
  contactedByVehicleId: string | null;
  expiresAt: Date;
  closedAt: Date | null;
  createdAt: Date;
}

export interface RideComplaintRecord {
  id: string;
  requestId: string;
  reporterType: RideReporterType;
  reporterId: string;
  category: string;
  detail: string;
  status: RideComplaintStatus;
  handledBy: string | null;
  handledAt: Date | null;
  resolution: string | null;
  createdAt: Date;
}

export interface RidePositionRecord {
  id: string;
  requestId: string;
  vehicleId: string;
  lat: number;
  lng: number;
  sharedAt: Date;
  expiresAt: Date;
}

export interface RideVehicleRepository {
  findById(id: string): Promise<RideVehicleRecord | null>;
  findByPhoneHash(hash: string): Promise<RideVehicleRecord | null>;
  create(input: Omit<RideVehicleRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<RideVehicleRecord>;
  updateQualification(
    id: string,
    patch: {
      qualificationStatus?: RideQualification;
      qualificationNote?: string | null;
      status?: RideVehicleStatus;
      subscriptionStatus?: RideSubscriptionStatus;
    },
  ): Promise<RideVehicleRecord | null>;
  list(params: { limit: number; cursor?: string | null }): Promise<{ items: RideVehicleRecord[]; nextCursor: string | null }>;
}

export interface RideRequestRepository {
  create(input: Omit<RideRequestRecord, 'id' | 'createdAt' | 'closedAt' | 'contactedByVehicleId'>): Promise<RideRequestRecord>;
  findById(id: string): Promise<RideRequestRecord | null>;
  findActiveByVisitor(visitorId: string): Promise<RideRequestRecord | null>;
  /** 供司机端列表：仅 open 且未过期，并过滤掉被乘客排除的车辆。 */
  listOpen(now: Date, limit: number, vehicleId: string): Promise<RideRequestRecord[]>;
  updateStatus(
    id: string,
    patch: {
      status: RideStatus;
      contactedByVehicleId?: string | null;
      closedAt?: Date | null;
      clearLocation?: boolean;
    },
    expectedStatuses?: readonly RideStatus[],
  ): Promise<RideRequestRecord | null>;
  /**
   * 原子抢占：仅当状态仍为 open 且未过期时置为 contacted 并绑定车辆。
   * 返回 null 表示已被其他车辆抢先或已过期（调用方据此区分错误）。
   */
  claimForContact(input: { requestId: string; vehicleId: string; now: Date }): Promise<RideRequestRecord | null>;
  /** 仅接单车辆可关闭；非归属车辆返回 null。 */
  closeByVehicle(input: { requestId: string; vehicleId: string; now: Date }): Promise<RideRequestRecord | null>;
  /** 过期清扫：返回被置为 expired 的条数，并清空坐标。 */
  expireStale(now: Date): Promise<number>;
}

export interface RideContactRepository {
  create(input: {
    requestId: string;
    vehicleId: string;
    action: RideContactAction;
  }): Promise<void>;
  listByRequest(requestId: string): Promise<Array<{ vehicleId: string; action: RideContactAction; createdAt: Date }>>;
}

export interface RideComplaintRepository {
  create(input: {
    requestId: string;
    reporterType: RideReporterType;
    reporterId: string;
    category: string;
    detail: string;
  }): Promise<RideComplaintRecord>;
  list(params: { status?: RideComplaintStatus; limit: number; cursor?: string | null }): Promise<{
    items: RideComplaintRecord[];
    nextCursor: string | null;
  }>;
  update(
    id: string,
    patch: { status?: RideComplaintStatus; handledBy?: string | null; resolution?: string | null },
  ): Promise<RideComplaintRecord | null>;
}

export interface RidePositionRepository {
  /** 同一单只保留最新一条共享位置。 */
  upsertShared(input: {
    requestId: string;
    vehicleId: string;
    lat: number;
    lng: number;
    expiresAt: Date;
  }): Promise<void>;
  findActive(requestId: string, now: Date): Promise<RidePositionRecord | null>;
  /** 终态时立即删除该单的临时位置（单关闭即停止共享）。 */
  deleteByRequest(requestId: string): Promise<void>;
}

export interface RideClock {
  now(): Date;
}
