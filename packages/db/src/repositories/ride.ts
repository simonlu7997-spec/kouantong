/**
 * @ktt/db / repositories / ride —— 出行信息撮合的 Kysely 实现（ARCH_SPEC v1.0.20 §7.10）。
 *
 * 本文件不导入任何领域包：以结构化类型满足 @ktt/domain-ride 的 Port（§4.3 规则 4）。
 * 隐私约束在 SQL 层落实：终态清空坐标；只保留最新一条临时共享位置。
 */
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../types.ts';

export type DbExecutor = Kysely<Database> | Transaction<Database>;

export type RideStatus = 'open' | 'contacted' | 'closed' | 'cancelled' | 'expired';
export type RideQualification = 'pending' | 'verified' | 'revoked';
export type RideVehicleStatus = 'active' | 'disabled';
export type RideSubscriptionStatus = 'trial' | 'active' | 'inactive';
export type RideComplaintStatus = 'open' | 'handling' | 'resolved' | 'rejected';
export type RideReporterType = 'visitor' | 'vehicle';
export type RideContactAction = 'viewed' | 'called' | 'closed';

/**
 * 游标即下一页偏移量。出行表主键是随机 UUID（gen_random_uuid），
 * 按 id 大小翻页会漏行/重复，因此与 admin 仓储保持一致使用偏移分页。
 */
function parseOffset(cursor?: string | null): number {
  if (!cursor) return 0;
  const parsed = Number(cursor);
  if (!Number.isInteger(parsed) || parsed < 0) return 0;
  return parsed;
}

export interface RideVehicleRecord {
  id: string;
  operatorCompany: string;
  plateNo: string;
  /** 实际驾驶员姓名（运营录入，可空）。 */
  driverName: string | null;
  /** 车辆型号（运营录入，可空）。 */
  vehicleModel: string | null;
  /** 最近一次上报位置（乘客端地图用）；为空表示未上报。 */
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

function encodeCipher(value: Buffer | null): string | null {
  return value === null ? null : Buffer.from(value).toString('base64');
}

function decodeCipher(value: string | null | undefined): Buffer | string | null {
  if (value === null || value === undefined) return null;
  return Buffer.from(value, 'base64');
}

function mapVehicle(row: Database['ride_vehicles'] extends never ? never : Record<string, unknown>): RideVehicleRecord {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id),
    operatorCompany: String(r.operator_company),
    plateNo: String(r.plate_no),
    driverName: (r.driver_name as string | null) ?? null,
    vehicleModel: (r.vehicle_model as string | null) ?? null,
    lastLatitude: r.last_latitude === null || r.last_latitude === undefined ? null : Number(r.last_latitude),
    lastLongitude: r.last_longitude === null || r.last_longitude === undefined ? null : Number(r.last_longitude),
    locationUpdatedAt: (r.location_updated_at as Date | null) ?? null,
    qualificationStatus: String(r.qualification_status) as RideQualification,
    qualificationNote: (r.qualification_note as string | null) ?? null,
    contactPhoneCiphertext: encodeCipher(r.contact_phone_ciphertext as Buffer) ?? '',
    contactPhoneHash: String(r.contact_phone_hash),
    supportsKazakh: Boolean(r.supports_kazakh),
    supportsRussian: Boolean(r.supports_russian),
    subscriptionStatus: String(r.subscription_status) as RideSubscriptionStatus,
    status: String(r.status) as RideVehicleStatus,
    passwordHash: String(r.password_hash),
    createdAt: r.created_at as Date,
    updatedAt: r.updated_at as Date,
  };
}

function mapRequest(row: Record<string, unknown>): RideRequestRecord {
  return {
    id: String(row.id),
    visitorId: String(row.visitor_id),
    locale: String(row.locale),
    originText: String(row.origin_text),
    originLat: row.origin_lat === null || row.origin_lat === undefined ? null : Number(row.origin_lat),
    originLng: row.origin_lng === null || row.origin_lng === undefined ? null : Number(row.origin_lng),
    destinationText: String(row.destination_text),
    excludedVehicleIds: Array.isArray(row.excluded_vehicle_ids)
      ? (row.excluded_vehicle_ids as string[])
      : [],
    destinationLat:
      row.destination_lat === null || row.destination_lat === undefined ? null : Number(row.destination_lat),
    destinationLng:
      row.destination_lng === null || row.destination_lng === undefined ? null : Number(row.destination_lng),
    passengerCount: Number(row.passenger_count),
    luggageNote: (row.luggage_note as string | null) ?? null,
    contactPhoneCiphertext: encodeCipher(row.contact_phone_ciphertext as Buffer | null),
    contactPhoneHash: (row.contact_phone_hash as string | null) ?? null,
    status: String(row.status) as RideStatus,
    contactedByVehicleId: (row.contacted_by_vehicle_id as string | null) ?? null,
    expiresAt: row.expires_at as Date,
    closedAt: (row.closed_at as Date | null) ?? null,
    createdAt: row.created_at as Date,
  };
}

function mapComplaint(row: Record<string, unknown>): RideComplaintRecord {
  return {
    id: String(row.id),
    requestId: String(row.request_id),
    reporterType: String(row.reporter_type) as RideReporterType,
    reporterId: String(row.reporter_id),
    category: String(row.category),
    detail: String(row.detail),
    status: String(row.status) as RideComplaintStatus,
    handledBy: (row.handled_by as string | null) ?? null,
    handledAt: (row.handled_at as Date | null) ?? null,
    resolution: (row.resolution as string | null) ?? null,
    createdAt: row.created_at as Date,
  };
}

export class KyselyRideVehicleRepository {
  private readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async findById(id: string): Promise<RideVehicleRecord | null> {
    const row = await this.db.selectFrom('ride_vehicles').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapVehicle(row as unknown as Record<string, unknown>) : null;
  }

  async findByPhoneHash(hash: string): Promise<RideVehicleRecord | null> {
    const row = await this.db
      .selectFrom('ride_vehicles')
      .selectAll()
      .where('contact_phone_hash', '=', hash)
      .executeTakeFirst();
    return row ? mapVehicle(row as unknown as Record<string, unknown>) : null;
  }

  /**
   * 附近已认证车辆（乘客端地图）：只返回 verified + active 且 10 分钟内有位置上报的车辆，
   * 按球面距离升序，最多 30 辆。位置为空/过期的车不参与，避免地图上出现"幽灵车"。
   */
  async listNearby(input: {
    latitude: number;
    longitude: number;
    radiusMeters: number;
    maxAgeMinutes?: number;
  }): Promise<Array<RideVehicleRecord & { distanceMeters: number }>> {
    const maxAgeMinutes = input.maxAgeMinutes ?? 10;
    const rows = await sql<Record<string, unknown>>`
      select * from (
        select rv.*,
          (6371000 * acos(least(1, greatest(-1,
            cos(radians(${input.latitude})) * cos(radians(rv.last_latitude)) *
            cos(radians(rv.last_longitude) - radians(${input.longitude})) +
            sin(radians(${input.latitude})) * sin(radians(rv.last_latitude))
          )))) as distance_meters
        from ride_vehicles rv
        where rv.qualification_status = 'verified'
          and rv.status = 'active'
          and rv.last_latitude is not null
          and rv.last_longitude is not null
          and rv.location_updated_at > now() - (interval '1 minute' * ${maxAgeMinutes})
      ) t
      where t.distance_meters <= ${input.radiusMeters}
      order by t.distance_meters asc
      limit 30
    `.execute(this.db);
    return rows.rows.map((row) => ({
      ...mapVehicle(row as Record<string, unknown>),
      distanceMeters: Math.round(Number(row.distance_meters)),
    }));
  }

  async create(
    input: Omit<RideVehicleRecord, 'id' | 'createdAt' | 'updatedAt' | 'vehicleModel' | 'lastLatitude' | 'lastLongitude' | 'locationUpdatedAt'> &
      Partial<Pick<RideVehicleRecord, 'vehicleModel' | 'lastLatitude' | 'lastLongitude' | 'locationUpdatedAt'>>,
  ): Promise<RideVehicleRecord> {
    const row = await this.db
      .insertInto('ride_vehicles')
      .values({
        operator_company: input.operatorCompany,
        plate_no: input.plateNo,
        driver_name: input.driverName,
        vehicle_model: input.vehicleModel ?? null,
        last_latitude: input.lastLatitude ?? null,
        last_longitude: input.lastLongitude ?? null,
        location_updated_at: input.locationUpdatedAt ?? null,
        qualification_status: input.qualificationStatus,
        qualification_note: input.qualificationNote,
        contact_phone_ciphertext: decodeCipher(input.contactPhoneCiphertext) ?? Buffer.alloc(0),
        contact_phone_hash: input.contactPhoneHash,
        supports_kazakh: input.supportsKazakh,
        supports_russian: input.supportsRussian,
        subscription_status: input.subscriptionStatus,
        status: input.status,
        password_hash: input.passwordHash,
      } as never)
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapVehicle(row as unknown as Record<string, unknown>);
  }

  async updateQualification(
    id: string,
    patch: {
      qualificationStatus?: RideQualification;
      qualificationNote?: string | null;
      status?: RideVehicleStatus;
      subscriptionStatus?: RideSubscriptionStatus;
    },
  ): Promise<RideVehicleRecord | null> {
    const values: Record<string, unknown> = { updated_at: new Date() };
    if (patch.qualificationStatus !== undefined) values.qualification_status = patch.qualificationStatus;
    if (patch.qualificationNote !== undefined) values.qualification_note = patch.qualificationNote;
    if (patch.status !== undefined) values.status = patch.status;
    if (patch.subscriptionStatus !== undefined) values.subscription_status = patch.subscriptionStatus;
    const row = await this.db
      .updateTable('ride_vehicles')
      .set(values as never)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? mapVehicle(row as unknown as Record<string, unknown>) : null;
  }

  async list(params: { limit: number; cursor?: string | null }): Promise<{
    items: RideVehicleRecord[];
    nextCursor: string | null;
  }> {
    const limit = Math.min(Math.max(params.limit, 1), 100);
    const offset = parseOffset(params.cursor);
    const rows = await this.db
      .selectFrom('ride_vehicles')
      .selectAll()
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .offset(offset)
      .execute();
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    // 主键是随机 UUID：不能用 id 大小做游标，否则会漏行/重复。游标 = 下一页偏移量。
    const nextCursor = hasMore ? String(offset + limit) : null;
    return { items: page.map((row) => mapVehicle(row as unknown as Record<string, unknown>)), nextCursor };
  }
}

export class KyselyRideRequestRepository {
  private readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: Omit<RideRequestRecord, 'id' | 'createdAt' | 'closedAt' | 'contactedByVehicleId'>): Promise<RideRequestRecord> {
    const row = await this.db
      .insertInto('ride_requests')
      .values({
        visitor_id: input.visitorId,
        locale: input.locale,
        origin_text: input.originText,
        origin_lat: input.originLat,
        origin_lng: input.originLng,
        destination_text: input.destinationText,
        excluded_vehicle_ids: input.excludedVehicleIds,
        destination_lat: input.destinationLat,
        destination_lng: input.destinationLng,
        passenger_count: input.passengerCount,
        luggage_note: input.luggageNote,
        contact_phone_ciphertext: decodeCipher(input.contactPhoneCiphertext),
        contact_phone_hash: input.contactPhoneHash,
        status: input.status,
        expires_at: input.expiresAt,
      } as never)
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapRequest(row as unknown as Record<string, unknown>);
  }

  async findById(id: string): Promise<RideRequestRecord | null> {
    const row = await this.db.selectFrom('ride_requests').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapRequest(row as unknown as Record<string, unknown>) : null;
  }

  async findActiveByVisitor(visitorId: string): Promise<RideRequestRecord | null> {
    const row = await this.db
      .selectFrom('ride_requests')
      .selectAll()
      .where('visitor_id', '=', visitorId)
      .where('status', 'in', ['open', 'contacted'])
      .where('expires_at', '>', new Date())
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    return row ? mapRequest(row as unknown as Record<string, unknown>) : null;
  }

  async listOpen(now: Date, limit: number, vehicleId: string): Promise<RideRequestRecord[]> {
    const rows = await this.db
      .selectFrom('ride_requests')
      .selectAll()
      .where('status', 'in', ['open', 'contacted'])
      .where('expires_at', '>', now)
      // 被乘客排除的司机看不到新单（重新发布时累计）。
      .where(sql<boolean>`NOT (${vehicleId}::uuid = ANY(excluded_vehicle_ids))`)
      .orderBy('created_at', 'desc')
      .limit(Math.min(Math.max(limit, 1), 50))
      .execute();
    return rows.map((row) => mapRequest(row as unknown as Record<string, unknown>));
  }

  async updateStatus(
    id: string,
    patch: { status: RideStatus; contactedByVehicleId?: string | null; closedAt?: Date | null; clearLocation?: boolean },
    expectedStatuses?: readonly RideStatus[],
  ): Promise<RideRequestRecord | null> {
    const values: Record<string, unknown> = { status: patch.status };
    if (patch.contactedByVehicleId !== undefined) values.contacted_by_vehicle_id = patch.contactedByVehicleId;
    if (patch.closedAt !== undefined) values.closed_at = patch.closedAt;
    if (patch.clearLocation === true) {
      // P1-5：终态不再保留任何精确位置与联系方式。
      values.origin_lat = null;
      values.origin_lng = null;
      values.destination_lat = null;
      values.destination_lng = null;
      // destination_text 是 NOT NULL 列：终态写空串，避免约束报错又不保留原文。
      values.destination_text = '';
      values.luggage_note = null;
      values.contact_phone_ciphertext = null;
      values.contact_phone_hash = null;
    }
    let query = this.db.updateTable('ride_requests').set(values as never).where('id', '=', id);
    if (expectedStatuses !== undefined && expectedStatuses.length > 0) {
      query = query.where('status', 'in', expectedStatuses as never);
    }
    const row = await query.returningAll().executeTakeFirst();
    return row ? mapRequest(row as unknown as Record<string, unknown>) : null;
  }

  /**
   * 原子抢占：只有仍为 open 且未过期的单才能被置为 contacted。
   * 用条件更新而不是「先读后写」，避免两辆车同时联系时互相覆盖。
   */
  async claimForContact(input: { requestId: string; vehicleId: string; now: Date }): Promise<RideRequestRecord | null> {
    const row = await this.db
      .updateTable('ride_requests')
      .set({ status: 'contacted', contacted_by_vehicle_id: input.vehicleId } as never)
      .where('id', '=', input.requestId)
      .where('status', '=', 'open')
      .where('expires_at', '>', input.now)
      .returningAll()
      .executeTakeFirst();
    return row ? mapRequest(row as unknown as Record<string, unknown>) : null;
  }

  /** 仅接单车辆可关闭；状态变更与临时位置删除在同一条语句里完成。 */
  async closeByVehicle(input: {
    requestId: string;
    vehicleId: string;
    now: Date;
  }): Promise<RideRequestRecord | null> {
    // 单条 CTE：UPDATE ... RETURNING 的结果直接用于 DELETE，
    // 避免「状态已 closed 但位置删除失败」的残留窗口。
    const result = await sql<Record<string, unknown>>`
      WITH closed AS (
        UPDATE ride_requests
           SET status = 'closed',
               closed_at = ${input.now},
               origin_lat = NULL,
               origin_lng = NULL
         WHERE id = ${input.requestId}::uuid
           AND contacted_by_vehicle_id = ${input.vehicleId}::uuid
           AND status IN ('open', 'contacted')
        RETURNING *
      ), purged AS (
        DELETE FROM ride_request_positions
         WHERE request_id IN (SELECT id FROM closed)
      )
      SELECT * FROM closed
    `.execute(this.db);
    const row = result.rows[0];
    return row ? mapRequest(row) : null;
  }

  /**
   * 过期清扫：置 expired、清空坐标，并删除临时位置。
   *
   * 用单条 CTE 保证状态与位置同生共死；同时**兜底清理任何终态单**残留的位置
   * （例如 cancel/close 的删除曾经失败）。否则状态已终态的单不会再被选中，
   * 残留位置会永久留在库里。
   */
  async expireStale(now: Date): Promise<number> {
    const result = await sql<{ id: string }>`
      WITH expired AS (
        UPDATE ride_requests
           SET status = 'expired',
               closed_at = ${now},
               -- P1-5：过期终态同样清除起终点精确坐标、地址文本、行李备注与联系方式。
               origin_lat = NULL,
               origin_lng = NULL,
               destination_lat = NULL,
               destination_lng = NULL,
               destination_text = '',
               luggage_note = NULL,
               contact_phone_ciphertext = NULL,
               contact_phone_hash = NULL
         WHERE status IN ('open', 'contacted')
           AND expires_at <= ${now}
        RETURNING id
      ), purged AS (
        DELETE FROM ride_request_positions
         WHERE request_id IN (
           SELECT id FROM ride_requests WHERE status IN ('closed', 'cancelled', 'expired')
           UNION
           SELECT id FROM expired
         )
      )
      SELECT id FROM expired
    `.execute(this.db);
    return result.rows.length;
  }
}

export class KyselyRideContactRepository {
  private readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: { requestId: string; vehicleId: string; action: RideContactAction }): Promise<void> {
    await this.db
      .insertInto('ride_contact_events')
      .values({ request_id: input.requestId, vehicle_id: input.vehicleId, action: input.action } as never)
      .execute();
  }

  async listByRequest(requestId: string): Promise<Array<{ vehicleId: string; action: RideContactAction; createdAt: Date }>> {
    const rows = await this.db
      .selectFrom('ride_contact_events')
      .selectAll()
      .where('request_id', '=', requestId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map((row) => {
      const r = row as unknown as Record<string, unknown>;
      return {
        vehicleId: String(r.vehicle_id),
        action: String(r.action) as RideContactAction,
        createdAt: r.created_at as Date,
      };
    });
  }
}

export class KyselyRideComplaintRepository {
  private readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: {
    requestId: string;
    reporterType: RideReporterType;
    reporterId: string;
    category: string;
    detail: string;
  }): Promise<RideComplaintRecord> {
    const row = await this.db
      .insertInto('ride_complaints')
      .values({
        request_id: input.requestId,
        reporter_type: input.reporterType,
        reporter_id: input.reporterId,
        category: input.category,
        detail: input.detail,
      } as never)
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapComplaint(row as unknown as Record<string, unknown>);
  }

  async list(params: { status?: RideComplaintStatus; limit: number; cursor?: string | null }): Promise<{
    items: RideComplaintRecord[];
    nextCursor: string | null;
  }> {
    const limit = Math.min(Math.max(params.limit, 1), 100);
    const offset = parseOffset(params.cursor);
    let query = this.db.selectFrom('ride_complaints').selectAll();
    if (params.status) query = query.where('status', '=', params.status);
    const rows = await query
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .offset(offset)
      .execute();
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    // 同车辆列表：主键为随机 UUID，游标必须用偏移量。
    const nextCursor = hasMore ? String(offset + limit) : null;
    return { items: page.map((row) => mapComplaint(row as unknown as Record<string, unknown>)), nextCursor };
  }

  async update(
    id: string,
    patch: { status?: RideComplaintStatus; handledBy?: string | null; resolution?: string | null },
  ): Promise<RideComplaintRecord | null> {
    const values: Record<string, unknown> = {};
    if (patch.status !== undefined) {
      values.status = patch.status;
      if (patch.status === 'resolved' || patch.status === 'rejected') values.handled_at = new Date();
    }
    if (patch.handledBy !== undefined) values.handled_by = patch.handledBy;
    if (patch.resolution !== undefined) values.resolution = patch.resolution;
    const row = await this.db
      .updateTable('ride_complaints')
      .set(values as never)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? mapComplaint(row as unknown as Record<string, unknown>) : null;
  }
}

export class KyselyRidePositionRepository {
  private readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  /** 同一单只保留最新一条：先删旧记录再插入，避免位置历史留存。 */
  async upsertShared(input: {
    requestId: string;
    vehicleId: string;
    lat: number;
    lng: number;
    expiresAt: Date;
  }): Promise<void> {
    await this.db.deleteFrom('ride_request_positions').where('request_id', '=', input.requestId).execute();
    await this.db
      .insertInto('ride_request_positions')
      .values({
        request_id: input.requestId,
        vehicle_id: input.vehicleId,
        lat: input.lat,
        lng: input.lng,
        expires_at: input.expiresAt,
      } as never)
      .execute();
  }

  /** 终态立即停止共享：删除该单全部临时位置。 */
  async deleteByRequest(requestId: string): Promise<void> {
    await this.db.deleteFrom('ride_request_positions').where('request_id', '=', requestId).execute();
  }

  async findActive(requestId: string, now: Date): Promise<RidePositionRecord | null> {
    const row = await this.db
      .selectFrom('ride_request_positions')
      .selectAll()
      .where('request_id', '=', requestId)
      .where('expires_at', '>', now)
      .orderBy('shared_at', 'desc')
      .executeTakeFirst();
    if (!row) return null;
    const r = row as unknown as Record<string, unknown>;
    return {
      id: String(r.id),
      requestId: String(r.request_id),
      vehicleId: String(r.vehicle_id),
      lat: Number(r.lat),
      lng: Number(r.lng),
      sharedAt: r.shared_at as Date,
      expiresAt: r.expires_at as Date,
    };
  }
}
