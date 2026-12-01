/**
 * @ktt/db / repositories / hotel-inventory-batch —— 房态批量模板批次（P2-05）。
 * 保存 before/after 全量快照，撤销时按 before 写回。
 */
import { toDate } from '../records.ts';
import type { DbExecutor } from './staff.ts';

export interface InventoryBatchRow {
  date: string;
  totalRooms: number;
  availableRooms: number;
  priceFen: number;
  version: number;
}

export interface InventoryBatchRecord {
  id: string;
  merchantId: string;
  roomTypeId: string;
  fromDate: string;
  toDate: string;
  beforeRows: InventoryBatchRow[];
  afterRows: InventoryBatchRow[];
  createdAt: Date | null;
  revertedAt: Date | null;
}

function toDateString(value: Date | string): string {
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

function mapBatch(row: {
  id: string;
  merchant_id: string;
  room_type_id: string;
  from_date: Date | string;
  to_date: Date | string;
  before_rows: unknown;
  after_rows: unknown;
  created_at: Date | null;
  reverted_at: Date | null;
}): InventoryBatchRecord {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    roomTypeId: row.room_type_id,
    fromDate: toDateString(row.from_date),
    toDate: toDateString(row.to_date),
    beforeRows: Array.isArray(row.before_rows) ? (row.before_rows as InventoryBatchRow[]) : [],
    afterRows: Array.isArray(row.after_rows) ? (row.after_rows as InventoryBatchRow[]) : [],
    createdAt: toDate(row.created_at),
    revertedAt: toDate(row.reverted_at),
  };
}

export class KyselyHotelInventoryBatchRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: {
    merchantId: string;
    roomTypeId: string;
    fromDate: string;
    toDate: string;
    beforeRows: InventoryBatchRow[];
    afterRows: InventoryBatchRow[];
    createdBy: string | null;
  }): Promise<InventoryBatchRecord> {
    const row = await this.db
      .insertInto('hotel_inventory_batches')
      .values({
        merchant_id: input.merchantId,
        room_type_id: input.roomTypeId,
        from_date: input.fromDate,
        to_date: input.toDate,
        before_rows: JSON.stringify(input.beforeRows),
        after_rows: JSON.stringify(input.afterRows),
        created_by: input.createdBy,
      } as never)
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapBatch(row);
  }

  async findById(id: string): Promise<InventoryBatchRecord | null> {
    const row = await this.db
      .selectFrom('hotel_inventory_batches')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? mapBatch(row) : null;
  }

  async markReverted(id: string, at: Date): Promise<void> {
    await this.db
      .updateTable('hotel_inventory_batches')
      .set({ reverted_at: at })
      .where('id', '=', id)
      .execute();
  }

  async listRecent(merchantId: string, limit: number): Promise<InventoryBatchRecord[]> {
    const rows = await this.db
      .selectFrom('hotel_inventory_batches')
      .selectAll()
      .where('merchant_id', '=', merchantId)
      .orderBy('created_at', 'desc')
      .limit(limit)
      .execute();
    return rows.map(mapBatch);
  }
}
