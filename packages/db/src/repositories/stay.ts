/**
 * @ktt/db / repositories / stay —— 房型、日库存、住宿订单的 Kysely 实现。
 * 本文件不导入任何领域包：以结构化类型满足 @ktt/domain-stay 的 Port（ARCH_SPEC §4.3 规则 4）。
 *
 * 并发占用（§6.3 规则 1）完全在数据库层完成：
 *   1) 事务内按 inventory_date 升序 SELECT ... FOR UPDATE 锁定全部目标行（统一加锁顺序，避免死锁）；
 *   2) 校验每行 available_rooms >= room_count 后，用带 available_rooms >= room_count 条件的 UPDATE 兜底；
 *   3) CHECK (available_rooms + held_rooms <= total_rooms) 与 available_rooms >= 0 约束兜底不可能为负。
 */
import type {
  HotelOrderCreateInput,
  HotelOrderListFilter,
  HotelOrderPage,
  HotelOrderRecord,
  HotelOrderUpdateInput,
  InventoryDayInput,
  InventoryRecord,
  RatePlanCreateInput,
  RatePlanPriceInput,
  RatePlanPriceRecord,
  RatePlanRecord,
  RatePlanTranslation,
  RatePlanUpdateInput,
  RoomTypeCreateInput,
  RoomTypeRecord,
  RoomTypeTranslation,
} from '@ktt/domain-stay';
import { sql } from 'kysely';
import { toDate, toJsonObject } from '../records.ts';
import { runTransactionally } from '../transaction.ts';
import type { DbExecutor } from './staff.ts';

export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type RecordStatus = 'draft' | 'pending_review' | 'active' | 'suspended' | 'archived';
export type HotelOrderStatus =
  | 'pending_inventory'
  | 'pending_payment'
  | 'pending_merchant_confirmation'
  | 'paid'
  | 'merchant_confirmed'
  | 'checked_in'
  | 'completed'
  | 'cancelled'
  | 'refund_pending'
  | 'refunded'
  | 'expired';

export type InventoryUpsertResult =
  | { ok: true; rows: InventoryRecord[] }
  | { ok: false; reason: 'version_conflict'; date: string; currentVersion: number }
  | { ok: false; reason: 'invalid_availability'; date: string };

export type HoldResult =
  | { ok: true; rows: InventoryRecord[] }
  | { ok: false; reason: 'insufficient' | 'missing_inventory'; dates: string[] };

export function toDateString(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function mapInventory(row: {
  room_type_id: string;
  inventory_date: Date | string;
  total_rooms: number;
  available_rooms: number;
  held_rooms: number;
  price_fen: string;
  version: number;
  updated_at: Date;
  closed?: boolean;
}): InventoryRecord {
  return {
    roomTypeId: row.room_type_id,
    inventoryDate: toDateString(row.inventory_date),
    totalRooms: row.total_rooms,
    availableRooms: row.available_rooms,
    heldRooms: row.held_rooms,
    priceFen: Number(row.price_fen),
    version: row.version,
    updatedAt: row.updated_at,
    closed: row.closed === true,
  };
}

function mapRoomType(row: {
  id: string;
  merchant_id: string;
  code: string;
  name_zh: string;
  capacity: number;
  bed_type: string | null;
  bed_count: number | null;
  base_price_fen: string;
  deposit_fen: string;
  attributes: unknown;
  status: RecordStatus;
  created_at: Date;
  updated_at: Date;
}, translations: RoomTypeTranslation[]): RoomTypeRecord {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    code: row.code,
    nameZh: row.name_zh,
    capacity: row.capacity,
    bedType: row.bed_type,
    bedCount: row.bed_count,
    basePriceFen: Number(row.base_price_fen),
    depositFen: Number(row.deposit_fen),
    attributes: toJsonObject(row.attributes),
    status: row.status,
    version: Math.floor(row.updated_at.getTime()),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    translations,
  };
}

export class KyselyRoomTypeRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  private async translationsFor(roomTypeIds: string[]): Promise<Map<string, RoomTypeTranslation[]>> {
    const grouped = new Map<string, RoomTypeTranslation[]>();
    if (roomTypeIds.length === 0) return grouped;
    const rows = await this.db
      .selectFrom('hotel_room_type_translations')
      .selectAll()
      .where('room_type_id', 'in', roomTypeIds)
      .orderBy('locale')
      .execute();
    for (const row of rows) {
      const list = grouped.get(row.room_type_id) ?? [];
      list.push({ locale: row.locale, name: row.name, description: row.description });
      grouped.set(row.room_type_id, list);
    }
    return grouped;
  }

  async listByMerchant(merchantId: string, options?: { status?: RecordStatus }): Promise<RoomTypeRecord[]> {
    const status = options?.status;
    let query = this.db.selectFrom('hotel_room_types').selectAll().where('merchant_id', '=', merchantId);
    if (status !== undefined) query = query.where('status', '=', status);
    const rows = await query.orderBy('code').execute();
    const grouped = await this.translationsFor(rows.map((row) => row.id));
    return rows.map((row) => mapRoomType(row, grouped.get(row.id) ?? []));
  }

  async findById(id: string): Promise<RoomTypeRecord | null> {
    const row = await this.db.selectFrom('hotel_room_types').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) return null;
    const grouped = await this.translationsFor([row.id]);
    return mapRoomType(row, grouped.get(row.id) ?? []);
  }

  async create(input: RoomTypeCreateInput): Promise<RoomTypeRecord> {
    const at = new Date();
    const row = await this.db
      .insertInto('hotel_room_types')
      .values({
        merchant_id: input.merchantId,
        code: input.code,
        name_zh: input.nameZh,
        capacity: input.capacity,
        bed_type: input.bedType ?? null,
        bed_count: input.bedCount ?? null,
        base_price_fen: input.basePriceFen,
        deposit_fen: input.depositFen ?? 0,
        attributes: input.attributes ?? {},
        status: input.status ?? 'active',
        updated_at: at,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.upsertTranslations(row.id, input.translations);
    const grouped = await this.translationsFor([row.id]);
    return mapRoomType(row, grouped.get(row.id) ?? []);
  }

  async setStatus(id: string, status: RecordStatus, at: Date): Promise<RoomTypeRecord | null> {
    const row = await this.db
      .updateTable('hotel_room_types')
      .set({ status, updated_at: at })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    if (!row) return null;
    const grouped = await this.translationsFor([row.id]);
    return mapRoomType(row, grouped.get(row.id) ?? []);
  }

  async upsertTranslations(roomTypeId: string, translations: RoomTypeTranslation[]): Promise<void> {
    for (const translation of translations) {
      await this.db
        .insertInto('hotel_room_type_translations')
        .values({
          room_type_id: roomTypeId,
          locale: translation.locale,
          name: translation.name,
          description: translation.description,
        })
        .onConflict((oc) =>
          oc.columns(['room_type_id', 'locale']).doUpdateSet({
            name: translation.name,
            description: translation.description,
          }),
        )
        .execute();
    }
  }
}

function mapRatePlan(
  row: {
    id: string;
    merchant_id: string;
    room_type_id: string;
    code: string;
    status: 'active' | 'archived';
    meal_type: 'none' | 'breakfast';
    breakfast_count: number;
    cancellation_policy_code: 'non_refundable' | 'free_before_18_local_day_before' | 'manual_review';
    payment_mode: 'online_split' | 'pay_at_hotel';
    price_adjustment_fen: string | number;
    min_nights: number;
    max_nights: number | null;
    created_at: Date;
    updated_at: Date;
  },
  translations: RatePlanTranslation[],
): RatePlanRecord {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    roomTypeId: row.room_type_id,
    code: row.code,
    status: row.status,
    mealType: row.meal_type,
    breakfastCount: Number(row.breakfast_count),
    cancellationPolicyCode: row.cancellation_policy_code,
    paymentMode: row.payment_mode,
    priceAdjustmentFen: Number(row.price_adjustment_fen),
    minNights: Number(row.min_nights),
    maxNights: row.max_nights === null ? null : Number(row.max_nights),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    translations,
  };
}

/** 价格方案仓储（V2 §4.2 / §6.1）：按房型维护销售条件，不触碰库存数量。 */
export class KyselyRatePlanRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  private async translationsFor(ratePlanIds: string[]): Promise<Map<string, RatePlanTranslation[]>> {
    const grouped = new Map<string, RatePlanTranslation[]>();
    if (ratePlanIds.length === 0) return grouped;
    const rows = await this.db
      .selectFrom('hotel_rate_plan_translations')
      .selectAll()
      .where('rate_plan_id', 'in', ratePlanIds)
      .orderBy('locale')
      .execute();
    for (const row of rows) {
      const list = grouped.get(row.rate_plan_id) ?? [];
      list.push({ locale: row.locale, name: row.name, cancellationSummary: row.cancellation_summary });
      grouped.set(row.rate_plan_id, list);
    }
    return grouped;
  }

  async listByMerchant(
    merchantId: string,
    options?: { roomTypeId?: string; status?: 'active' | 'archived' },
  ): Promise<RatePlanRecord[]> {
    let query = this.db
      .selectFrom('hotel_rate_plans')
      .selectAll()
      .where('merchant_id', '=', merchantId);
    if (options?.roomTypeId) query = query.where('room_type_id', '=', options.roomTypeId);
    if (options?.status) query = query.where('status', '=', options.status);
    const rows = await query.orderBy('room_type_id').orderBy('code').execute();
    const grouped = await this.translationsFor(rows.map((row) => row.id));
    return rows.map((row) => mapRatePlan(row, grouped.get(row.id) ?? []));
  }

  async listByRoomType(
    roomTypeId: string,
    options?: { status?: 'active' | 'archived' },
  ): Promise<RatePlanRecord[]> {
    let query = this.db
      .selectFrom('hotel_rate_plans')
      .selectAll()
      .where('room_type_id', '=', roomTypeId);
    if (options?.status) query = query.where('status', '=', options.status);
    const rows = await query.orderBy('code').execute();
    const grouped = await this.translationsFor(rows.map((row) => row.id));
    return rows.map((row) => mapRatePlan(row, grouped.get(row.id) ?? []));
  }

  async findById(id: string): Promise<RatePlanRecord | null> {
    const row = await this.db
      .selectFrom('hotel_rate_plans')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) return null;
    const grouped = await this.translationsFor([row.id]);
    return mapRatePlan(row, grouped.get(row.id) ?? []);
  }

  async create(input: RatePlanCreateInput): Promise<RatePlanRecord> {
    const at = new Date();
    const row = await this.db
      .insertInto('hotel_rate_plans')
      .values({
        merchant_id: input.merchantId,
        room_type_id: input.roomTypeId,
        code: input.code,
        meal_type: input.mealType ?? 'none',
        breakfast_count: input.breakfastCount ?? 0,
        cancellation_policy_code: input.cancellationPolicyCode ?? 'manual_review',
        payment_mode: input.paymentMode ?? 'pay_at_hotel',
        price_adjustment_fen: input.priceAdjustmentFen ?? 0,
        min_nights: input.minNights ?? 1,
        max_nights: input.maxNights ?? null,
        updated_at: at,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.upsertTranslations(row.id, input.translations);
    const grouped = await this.translationsFor([row.id]);
    return mapRatePlan(row, grouped.get(row.id) ?? []);
  }

  async update(input: RatePlanUpdateInput): Promise<RatePlanRecord | null> {
    const patch: Record<string, unknown> = { updated_at: new Date() };
    if (input.mealType !== undefined) patch.meal_type = input.mealType;
    if (input.breakfastCount !== undefined) patch.breakfast_count = input.breakfastCount;
    if (input.cancellationPolicyCode !== undefined) patch.cancellation_policy_code = input.cancellationPolicyCode;
    if (input.paymentMode !== undefined) patch.payment_mode = input.paymentMode;
    if (input.priceAdjustmentFen !== undefined) patch.price_adjustment_fen = input.priceAdjustmentFen;
    if (input.minNights !== undefined) patch.min_nights = input.minNights;
    if (input.maxNights !== undefined) patch.max_nights = input.maxNights;
    if (input.status !== undefined) patch.status = input.status;

    const row = await this.db
      .updateTable('hotel_rate_plans')
      .set(patch)
      .where('id', '=', input.id)
      .returningAll()
      .executeTakeFirst();
    if (!row) return null;
    if (input.translations) await this.upsertTranslations(row.id, input.translations);
    const grouped = await this.translationsFor([row.id]);
    return mapRatePlan(row, grouped.get(row.id) ?? []);
  }

  async archiveByRoomType(roomTypeId: string, at: Date): Promise<number> {
    const result = await this.db
      .updateTable('hotel_rate_plans')
      .set({ status: 'archived', updated_at: at })
      .where('room_type_id', '=', roomTypeId)
      .where('status', '=', 'active')
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0);
  }

  async listPrices(input: { ratePlanId: string; from: string; to: string }): Promise<RatePlanPriceRecord[]> {
    const rows = await this.db
      .selectFrom('hotel_rate_plan_prices')
      .selectAll()
      .where('rate_plan_id', '=', input.ratePlanId)
      .where(sql<boolean>`inventory_date BETWEEN ${input.from}::date AND ${input.to}::date`)
      .orderBy('inventory_date')
      .execute();
    return rows.map((row) => ({
      ratePlanId: row.rate_plan_id,
      date: toDateString(row.inventory_date),
      adjustmentFen: Number(row.adjustment_fen),
      closed: row.closed,
    }));
  }

  async upsertPrices(ratePlanId: string, rows: RatePlanPriceInput[]): Promise<RatePlanPriceRecord[]> {
    const result: RatePlanPriceRecord[] = [];
    for (const row of rows) {
      const saved = await this.db
        .insertInto('hotel_rate_plan_prices')
        .values({
          rate_plan_id: ratePlanId,
          inventory_date: row.date,
          adjustment_fen: row.adjustmentFen,
          closed: row.closed ?? false,
          updated_at: new Date(),
        } as never)
        .onConflict((oc) =>
          oc.columns(['rate_plan_id', 'inventory_date']).doUpdateSet({
            adjustment_fen: row.adjustmentFen,
            closed: row.closed ?? false,
            updated_at: new Date(),
          } as never),
        )
        .returningAll()
        .executeTakeFirstOrThrow();
      result.push({
        ratePlanId: saved.rate_plan_id,
        date: toDateString(saved.inventory_date),
        adjustmentFen: Number(saved.adjustment_fen),
        closed: saved.closed,
      });
    }
    return result;
  }

  async upsertTranslations(ratePlanId: string, translations: RatePlanTranslation[]): Promise<void> {
    for (const translation of translations) {
      await this.db
        .insertInto('hotel_rate_plan_translations')
        .values({
          rate_plan_id: ratePlanId,
          locale: translation.locale,
          name: translation.name,
          cancellation_summary: translation.cancellationSummary,
        })
        .onConflict((oc) =>
          oc.columns(['rate_plan_id', 'locale']).doUpdateSet({
            name: translation.name,
            cancellation_summary: translation.cancellationSummary,
          }),
        )
        .execute();
    }
  }
}

class InventoryAbort extends Error {
  readonly result: InventoryUpsertResult;

  // 不使用 TS 参数属性：Node 26 的类型剥离模式（strip-only）不支持该语法。
  constructor(result: InventoryUpsertResult) {
    super('inventory-upsert-abort');
    this.result = result;
  }
}

export class KyselyInventoryRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async listRange(roomTypeId: string, fromDate: string, toDate: string): Promise<InventoryRecord[]> {
    const rows = await this.db
      .selectFrom('hotel_room_inventory')
      .selectAll()
      .where('room_type_id', '=', roomTypeId)
      .where('inventory_date', '>=', fromDate)
      .where('inventory_date', '<=', toDate)
      .orderBy('inventory_date')
      .execute();
    return rows.map(mapInventory);
  }

  async upsertDays(
    roomTypeId: string,
    days: InventoryDayInput[],
    staffUserId: string | null,
    at: Date,
  ): Promise<InventoryUpsertResult> {
    try {
      return await runTransactionally(this.db, async (trx) => {
        const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
        const rows: InventoryRecord[] = [];
        for (const day of ordered) {
          const existing = await trx
            .selectFrom('hotel_room_inventory')
            .selectAll()
            .where('room_type_id', '=', roomTypeId)
            .where('inventory_date', '=', day.date)
            .forUpdate()
            .executeTakeFirst();
          if (existing) {
            if (day.version !== undefined && existing.version !== day.version) {
              throw new InventoryAbort({
                ok: false,
                reason: 'version_conflict',
                date: day.date,
                currentVersion: existing.version,
              });
            }
            if (day.availableRooms + existing.held_rooms > day.totalRooms) {
              throw new InventoryAbort({ ok: false, reason: 'invalid_availability', date: day.date });
            }
          }
          const row = await trx
            .insertInto('hotel_room_inventory')
            .values({
              room_type_id: roomTypeId,
              inventory_date: day.date,
              total_rooms: day.totalRooms,
              available_rooms: day.availableRooms,
              held_rooms: 0,
              price_fen: day.priceFen,
              updated_by: staffUserId,
              updated_at: at,
            })
            .onConflict((oc) =>
              oc.columns(['room_type_id', 'inventory_date']).doUpdateSet({
                total_rooms: day.totalRooms,
                available_rooms: day.availableRooms,
                price_fen: day.priceFen,
                version: sql<number>`hotel_room_inventory.version + 1`,
                updated_by: staffUserId,
                updated_at: at,
              }),
            )
            .returningAll()
            .executeTakeFirstOrThrow();
          rows.push(mapInventory(row));
        }
        return { ok: true, rows };
      });
    } catch (error) {
      if (error instanceof InventoryAbort) return error.result;
      throw error;
    }
  }

  async hold(roomTypeId: string, dates: string[], roomCount: number, at: Date): Promise<HoldResult> {
    const ordered = [...dates].sort();
    return runTransactionally(this.db, async (trx) => {
      const locked = await trx
        .selectFrom('hotel_room_inventory')
        .selectAll()
        .where('room_type_id', '=', roomTypeId)
        .where('inventory_date', 'in', ordered)
        .orderBy('inventory_date')
        .forUpdate()
        .execute();
      if (locked.length !== ordered.length) {
        const present = new Set(locked.map((row) => toDateString(row.inventory_date)));
        return { ok: false, reason: 'missing_inventory', dates: ordered.filter((date) => !present.has(date)) };
      }
      const insufficient = locked
        .filter((row) => row.available_rooms < roomCount)
        .map((row) => toDateString(row.inventory_date));
      if (insufficient.length > 0) {
        return { ok: false, reason: 'insufficient', dates: insufficient };
      }
      const updated = await trx
        .updateTable('hotel_room_inventory')
        .set({
          available_rooms: sql<number>`available_rooms - ${roomCount}`,
          held_rooms: sql<number>`held_rooms + ${roomCount}`,
          version: sql<number>`version + 1`,
          updated_at: at,
        })
        .where('room_type_id', '=', roomTypeId)
        .where('inventory_date', 'in', ordered)
        .where('available_rooms', '>=', roomCount)
        .returningAll()
        .execute();
      if (updated.length !== ordered.length) {
        return { ok: false, reason: 'insufficient', dates: ordered };
      }
      return { ok: true, rows: updated.map(mapInventory) };
    });
  }

  async release(roomTypeId: string, dates: string[], roomCount: number, at: Date): Promise<number> {
    const result = await this.db
      .updateTable('hotel_room_inventory')
      .set({
        available_rooms: sql<number>`available_rooms + ${roomCount}`,
        held_rooms: sql<number>`held_rooms - ${roomCount}`,
        version: sql<number>`version + 1`,
        updated_at: at,
      })
      .where('room_type_id', '=', roomTypeId)
      .where('inventory_date', 'in', dates)
      .where('held_rooms', '>=', roomCount)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }

  async confirmSale(roomTypeId: string, dates: string[], roomCount: number, at: Date): Promise<number> {
    const result = await this.db
      .updateTable('hotel_room_inventory')
      .set({
        held_rooms: sql<number>`held_rooms - ${roomCount}`,
        version: sql<number>`version + 1`,
        updated_at: at,
      })
      .where('room_type_id', '=', roomTypeId)
      .where('inventory_date', 'in', dates)
      .where('held_rooms', '>=', roomCount)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }
}

function mapOrder(row: {
  id: string;
  order_no: string;
  visitor_id: string;
  merchant_id: string;
  room_type_id: string;
  check_in_date: Date | string;
  check_out_date: Date | string;
  guest_count: number;
  room_count: number;
  nightly_price_fen: string;
  room_amount_fen: string;
  deposit_fen: string;
  commission_rate: string;
  commission_fen: string;
  total_payable_fen: string;
  status: HotelOrderStatus;
  hold_expires_at: Date | null;
  contact_name: string | null;
  contact_phone_ciphertext: Buffer | null;
  special_requests: string | null;
  price_snapshot?: unknown;
  /** V2 新增列；历史行可能缺失（迁移前建的旧库快照）。 */
  rate_plan_id?: string | null;
  payment_mode?: 'online_split' | 'pay_at_hotel' | null;
  source?: 'self' | 'assisted' | 'legacy';
  offer_snapshot?: unknown;
  cancellation_policy_snapshot?: unknown;
  arrival_time?: string | null;
  confirmed_at?: Date | null;
  checked_out_at?: Date | null;
  merchant_confirmation_expires_at?: Date | null;
  amount_due_at_hotel_fen?: string | number;
  version: number;
  created_at: Date;
  updated_at: Date;
}): HotelOrderRecord {
  return {
    id: row.id,
    orderNo: row.order_no,
    visitorId: row.visitor_id,
    merchantId: row.merchant_id,
    roomTypeId: row.room_type_id,
    checkInDate: toDateString(row.check_in_date),
    checkOutDate: toDateString(row.check_out_date),
    guestCount: row.guest_count,
    roomCount: row.room_count,
    nightlyPriceFen: Number(row.nightly_price_fen),
    roomAmountFen: Number(row.room_amount_fen),
    depositFen: Number(row.deposit_fen),
    commissionRate: Number(row.commission_rate),
    commissionFen: Number(row.commission_fen),
    totalPayableFen: Number(row.total_payable_fen),
    status: row.status,
    holdExpiresAt: toDate(row.hold_expires_at),
    contactName: row.contact_name,
    contactPhoneCiphertext: row.contact_phone_ciphertext,
    specialRequests: row.special_requests,
    priceSnapshot: Array.isArray(row.price_snapshot)
      ? (row.price_snapshot as Array<{ date: string; priceFen: number }>)
      : null,
    ratePlanId: row.rate_plan_id ?? null,
    paymentMode: row.payment_mode ?? null,
    source: row.source ?? 'legacy',
    offerSnapshot: row.offer_snapshot ?? null,
    cancellationPolicySnapshot: row.cancellation_policy_snapshot ?? null,
    arrivalTime: row.arrival_time ?? null,
    confirmedAt: toDate(row.confirmed_at ?? null),
    checkedOutAt: toDate(row.checked_out_at ?? null),
    merchantConfirmationExpiresAt: toDate(row.merchant_confirmation_expires_at ?? null),
    amountDueAtHotelFen: Number(row.amount_due_at_hotel_fen ?? 0),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function encodeOrderCursor(row: { created_at: Date; id: string }): string {
  return row.created_at.toISOString() + '|' + row.id;
}

function decodeOrderCursor(cursor: string): { at: Date; id: string } | null {
  const index = cursor.lastIndexOf('|');
  if (index <= 0) return null;
  const at = new Date(cursor.slice(0, index));
  const id = cursor.slice(index + 1);
  if (Number.isNaN(at.getTime()) || id.length === 0) return null;
  return { at, id };
}

export class KyselyHotelOrderRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: HotelOrderCreateInput): Promise<HotelOrderRecord> {
    const row = await this.db
      .insertInto('hotel_orders')
      .values({
        order_no: input.orderNo,
        visitor_id: input.visitorId,
        merchant_id: input.merchantId,
        room_type_id: input.roomTypeId,
        check_in_date: input.checkInDate,
        check_out_date: input.checkOutDate,
        guest_count: input.guestCount,
        room_count: input.roomCount,
        nightly_price_fen: input.nightlyPriceFen,
        room_amount_fen: input.roomAmountFen,
        deposit_fen: input.depositFen,
        commission_rate: input.commissionRate,
        commission_fen: input.commissionFen,
        total_payable_fen: input.totalPayableFen,
        status: input.status,
        hold_expires_at: input.holdExpiresAt,
        contact_name: input.contactName,
        contact_phone_ciphertext: input.contactPhoneCiphertext,
        special_requests: input.specialRequests,
        // pg 会把 JS 数组序列化成 Postgres 数组字面量；jsonb 必须显式 JSON 字符串。
        price_snapshot: input.priceSnapshot ? JSON.stringify(input.priceSnapshot) : null,
        rate_plan_id: input.ratePlanId ?? null,
        payment_mode: input.paymentMode ?? null,
        source: input.source ?? 'legacy',
        offer_snapshot: input.offerSnapshot ? JSON.stringify(input.offerSnapshot) : null,
        cancellation_policy_snapshot: input.cancellationPolicySnapshot
          ? JSON.stringify(input.cancellationPolicySnapshot)
          : null,
        arrival_time: input.arrivalTime ?? null,
        merchant_confirmation_expires_at: input.merchantConfirmationExpiresAt ?? null,
        amount_due_at_hotel_fen: input.amountDueAtHotelFen ?? 0,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapOrder(row);
  }

  async findById(id: string): Promise<HotelOrderRecord | null> {
    const row = await this.db.selectFrom('hotel_orders').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapOrder(row) : null;
  }

  async findByOrderNo(orderNo: string): Promise<HotelOrderRecord | null> {
    const row = await this.db.selectFrom('hotel_orders').selectAll().where('order_no', '=', orderNo).executeTakeFirst();
    return row ? mapOrder(row) : null;
  }

  async list(filter: HotelOrderListFilter): Promise<HotelOrderPage> {
    const pageSize = Math.min(Math.max(filter.pageSize ?? 20, 1), 100);
    const visitorId = filter.visitorId;
    const merchantId = filter.merchantId;
    const statuses = filter.statuses;
    const from = filter.from;
    const to = filter.to;
    const cursor = filter.cursor ? decodeOrderCursor(filter.cursor) : null;
    let query = this.db.selectFrom('hotel_orders').selectAll();
    if (visitorId !== undefined) query = query.where('visitor_id', '=', visitorId);
    if (merchantId !== undefined) query = query.where('merchant_id', '=', merchantId);
    if (statuses && statuses.length > 0) query = query.where('status', 'in', statuses);
    if (from !== undefined) query = query.where('check_in_date', '>=', from);
    if (to !== undefined) query = query.where('check_in_date', '<=', to);
    if (cursor) {
      query = query.where(
        sql<boolean>`("hotel_orders"."created_at", "hotel_orders"."id") < (${cursor.at}, ${cursor.id})`,
      );
    }
    const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(pageSize + 1).execute();
    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    const last = page[page.length - 1];
    return { items: page.map(mapOrder), nextCursor: hasMore && last ? encodeOrderCursor(last) : null };
  }

  async updateStatusOptimistic(input: HotelOrderUpdateInput): Promise<HotelOrderRecord | null> {
    const row = await this.db
      .updateTable('hotel_orders')
      .set({
        status: input.status,
        version: sql<number>`version + 1`,
        updated_at: input.at,
        ...(input.patch?.holdExpiresAt !== undefined ? { hold_expires_at: input.patch.holdExpiresAt } : {}),
        ...(input.patch?.checkedOutAt !== undefined ? { checked_out_at: input.patch.checkedOutAt } : {}),
        ...(input.patch?.contactName !== undefined ? { contact_name: input.patch.contactName } : {}),
        ...(input.patch?.contactPhoneCiphertext !== undefined
          ? { contact_phone_ciphertext: input.patch.contactPhoneCiphertext }
          : {}),
        ...(input.patch?.specialRequests !== undefined ? { special_requests: input.patch.specialRequests } : {}),
      })
      .where('id', '=', input.id)
      .where('version', '=', input.expectedVersion)
      .where('status', 'in', input.fromStatuses)
      .returningAll()
      .executeTakeFirst();
    return row ? mapOrder(row) : null;
  }

  /** 已入住且离店日已过：自动完成候选（P2-06）。 */
  async listCheckedInPastCheckout(input: { at: Date; limit: number }): Promise<HotelOrderRecord[]> {
    const rows = await this.db
      .selectFrom('hotel_orders')
      .selectAll()
      .where('status', '=', 'checked_in')
      .where(sql<boolean>`check_out_date <= ${input.at}::date`)
      .orderBy('check_out_date')
      .limit(input.limit)
      .execute();
    return rows.map(mapOrder);
  }

  /** 待过期候选（真正的并发互斥由 updateStatusOptimistic 的版本 + 状态条件保证）。 */
  async claimExpired(input: { at: Date; limit: number }): Promise<HotelOrderRecord[]> {
    const rows = await this.db
      .selectFrom('hotel_orders')
      .selectAll()
      .where('status', '=', 'pending_payment')
      .where('hold_expires_at', 'is not', null)
      .where('hold_expires_at', '<=', input.at)
      .orderBy('hold_expires_at')
      .limit(input.limit)
      .execute();
    return rows.map(mapOrder);
  }
}

/**
 * job_queue 可观测计数（P2-7 / P3-2）。
 *
 * job_status 枚举里虽然仍有 `failed`，但失败任务的实际落点是 `queued`（等待指数退避重试）
 * 或 `dead`（超过 max_attempts 的死信），`failed` 永远不会被写入 —— 把它当指标会常年为 0，
 * 让监控无法区分「从未失败」和「失败后等待重试」。这里改为如实分桶：
 * `retrying` = 已失败至少一次、正在等待下一次重试的 queued 任务。
 */
export interface JobStatusCounts {
  queued: number;
  retrying: number;
  running: number;
  succeeded: number;
  dead: number;
}

/** job_queue 仓储（ARCH_SPEC §4.1 #15 / §7.7：FOR UPDATE SKIP LOCKED）。 */
export class KyselyJobQueueRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async enqueue(input: {
    jobType: string;
    payload: unknown;
    runAt?: Date;
    dedupeKey?: string;
    maxAttempts?: number;
    priority?: number;
  }): Promise<string> {
    const row = await this.db
      .insertInto('job_queue')
      .values({
        job_type: input.jobType,
        payload: input.payload ?? {},
        run_at: input.runAt ?? new Date(),
        dedupe_key: input.dedupeKey ?? null,
        max_attempts: input.maxAttempts ?? 5,
        priority: input.priority ?? 100,
      })
      .onConflict((oc) => oc.doNothing())
      .returning('id')
      .executeTakeFirst();
    if (row) return row.id;
    const existing = await this.db
      .selectFrom('job_queue')
      .select('id')
      .where('job_type', '=', input.jobType)
      .where('dedupe_key', '=', input.dedupeKey ?? null)
      .where('status', 'in', ['queued', 'running'])
      .executeTakeFirst();
    if (existing) return existing.id;
    const retry = await this.db
      .insertInto('job_queue')
      .values({
        job_type: input.jobType,
        payload: input.payload ?? {},
        run_at: input.runAt ?? new Date(),
        dedupe_key: null,
        max_attempts: input.maxAttempts ?? 5,
        priority: input.priority ?? 100,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return retry.id;
  }

  async claim(input: {
    workerId: string;
    limit: number;
    at: Date;
    jobTypes?: string[];
  }): Promise<Array<{ id: string; jobType: string; payload: unknown; attempts: number; maxAttempts: number }>> {
    // jobTypes 非空时只领取已注册 handler 的任务类型（避免领取无法处理的任务）。
    const jobTypes = input.jobTypes && input.jobTypes.length > 0 ? input.jobTypes : null;
    const result = await sql<{
      id: string;
      job_type: string;
      payload: unknown;
      attempts: number;
      max_attempts: number;
    }>`
      UPDATE job_queue
         SET status = 'running', locked_at = ${input.at}, locked_by = ${input.workerId}, attempts = attempts + 1, updated_at = ${input.at}
       WHERE id IN (
         SELECT id FROM job_queue
          WHERE status = 'queued' AND run_at <= ${input.at}
            AND (${jobTypes}::text[] IS NULL OR job_type = ANY(${jobTypes}::text[]))
          ORDER BY priority ASC, run_at ASC
          LIMIT ${input.limit}
          FOR UPDATE SKIP LOCKED
       )
      RETURNING id, job_type, payload, attempts, max_attempts
    `.execute(this.db as never);
    return result.rows.map((row) => ({
      id: row.id,
      jobType: row.job_type,
      payload: row.payload,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
    }));
  }

  /**
   * 完成任务（P0-3）：必须仍持有租约才生效。
   * 若租约已过期被回收（status 不再是 running，或 locked_by / attempts 已变），
   * 返回 false 且不写任何状态——旧 worker 不得覆盖新 worker 的结果。
   */
  async complete(id: string, at: Date, lease?: { workerId: string; attempts: number }): Promise<boolean> {
    const result = await sql<{ id: string }>`
      UPDATE job_queue
         SET status = 'succeeded', locked_at = NULL, locked_by = NULL, updated_at = ${at}
       WHERE id = ${id}
         AND status = 'running'
         ${lease ? sql`AND locked_by = ${lease.workerId} AND attempts = ${lease.attempts}` : sql``}
      RETURNING id
    `.execute(this.db as never);
    return result.rows.length > 0;
  }

  /** 续租（P0-3）：执行期间刷新 locked_at；仅租约持有者可续。 */
  async extendLease(input: {
    id: string;
    at: Date;
    leaseMs: number;
    lease: { workerId: string; attempts: number };
  }): Promise<boolean> {
    const result = await sql<{ id: string }>`
      UPDATE job_queue
         SET locked_at = ${input.at},
             updated_at = ${input.at}
       WHERE id = ${input.id}
         AND status = 'running'
         AND locked_by = ${input.lease.workerId}
         AND attempts = ${input.lease.attempts}
      RETURNING id
    `.execute(this.db as never);
    return result.rows.length > 0;
  }

  /**
   * 失败重试（P2-7）：按 attempts 计算指数退避 + 抖动，避免供应商故障时的同步重试风暴；
   * 达到 max_attempts 置为 dead（死信，可由 counts() 观测）。
   */
  async fail(input: {
    id: string;
    error: string;
    at: Date;
    baseDelayMs?: number;
    maxDelayMs?: number;
    lease?: { workerId: string; attempts: number };
  }): Promise<boolean> {
    const baseSecs = Math.max((input.baseDelayMs ?? 1000) / 1000, 0.001);
    const maxSecs = Math.max((input.maxDelayMs ?? 30 * 60 * 1000) / 1000, baseSecs);
    const result = await sql<{ id: string }>`
      UPDATE job_queue
         SET status = (CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END)::job_status,
             last_error = ${input.error},
             run_at = CASE
               WHEN attempts >= max_attempts THEN run_at
               ELSE (${input.at}::timestamptz + make_interval(secs =>
                 LEAST(${maxSecs}::double precision,
                       ${baseSecs}::double precision * power(2, GREATEST(attempts - 1, 0)))
                 * (0.5 + random() * 0.5)))
             END,
             locked_at = NULL,
             locked_by = NULL,
             updated_at = ${input.at}
       WHERE id = ${input.id}
         AND status = 'running'
         ${input.lease ? sql`AND locked_by = ${input.lease.workerId} AND attempts = ${input.lease.attempts}` : sql``}
      RETURNING id
    `.execute(this.db as never);
    // P0-3：租约已丢失时 rows 为空，不修改任何状态（避免覆盖新 worker）。
    return result.rows.length > 0;
  }

  /** 回收租约过期的 running 任务（P2-7）：locked_at 早于 staleBefore 的回到 queued。 */
  async reclaimStale(input: { staleBefore: Date; limit: number; at: Date; jobTypes?: string[] }): Promise<number> {
    // jobTypes 非空时只回收本消费者可处理的类型（避免跨消费者互相回收）。
    const jobTypes = input.jobTypes && input.jobTypes.length > 0 ? input.jobTypes : null;
    const result = await sql<{ id: string }>`
      UPDATE job_queue
         SET status = 'queued',
             locked_at = NULL,
             locked_by = NULL,
             updated_at = ${input.at},
             last_error = COALESCE(last_error, 'stale running reclaimed (lease expired)')
       WHERE id IN (
         SELECT id FROM job_queue
          WHERE status = 'running' AND locked_at IS NOT NULL AND locked_at < ${input.staleBefore}
            AND (${jobTypes}::text[] IS NULL OR job_type = ANY(${jobTypes}::text[]))
          ORDER BY locked_at ASC
          LIMIT ${Math.max(input.limit, 1)}
          FOR UPDATE SKIP LOCKED
       )
      RETURNING id
    `.execute(this.db as never);
    return result.rows.length;
  }

  /**
   * 可观测（P2-7 / P3-2）：按状态统计任务数（含 dead-letter）。
   *
   * 不再返回恒为 0 的 `failed`（该状态从不被写入）；失败信号改由两个桶表达：
   * `retrying`（失败后等待退避重试）与 `dead`（超过 max_attempts 的死信）。
   */
  async counts(): Promise<JobStatusCounts> {
    const rows = await sql<{
      queued: string;
      retrying: string;
      running: string;
      succeeded: string;
      dead: string;
    }>`
      SELECT
        COUNT(*) FILTER (WHERE status = 'queued' AND attempts = 0)::text AS queued,
        COUNT(*) FILTER (WHERE status = 'queued' AND attempts > 0)::text AS retrying,
        COUNT(*) FILTER (WHERE status = 'running')::text AS running,
        COUNT(*) FILTER (WHERE status = 'succeeded')::text AS succeeded,
        COUNT(*) FILTER (WHERE status = 'dead')::text AS dead
      FROM job_queue
    `.execute(this.db as never);
    const row = rows.rows[0];
    return {
      queued: Number(row?.queued ?? 0),
      retrying: Number(row?.retrying ?? 0),
      running: Number(row?.running ?? 0),
      succeeded: Number(row?.succeeded ?? 0),
      dead: Number(row?.dead ?? 0),
    };
  }
}
