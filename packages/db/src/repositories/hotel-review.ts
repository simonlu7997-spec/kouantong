/**
 * @ktt/db / repositories / hotel-review —— 住宿评价的 Kysely 实现（P1-08）。
 * 一张订单只能评一次：order_id 唯一约束 + onConflict 返回已有记录。
 */
import type {
  HotelOrderReviewRecord,
  HotelOrderReviewCreateInput,
  HotelOrderReviewSummary,
} from '@ktt/domain-stay';
import { sql } from 'kysely';
import { toDate, toJsonObject } from '../records.ts';
import type { DbExecutor } from './staff.ts';

function mapReview(row: {
  id: string;
  order_id: string;
  merchant_id: string;
  visitor_id: string;
  ratings: unknown;
  tags: string[];
  text: string | null;
  status: 'pending' | 'published' | 'hidden';
  created_at: Date;
  updated_at: Date;
}): HotelOrderReviewRecord {
  return {
    id: row.id,
    orderId: row.order_id,
    merchantId: row.merchant_id,
    visitorId: row.visitor_id,
    ratings: toJsonObject(row.ratings),
    tags: row.tags,
    text: row.text,
    status: row.status,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

export class KyselyHotelOrderReviewRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: HotelOrderReviewCreateInput): Promise<HotelOrderReviewRecord> {
    const row = await this.db
      .insertInto('hotel_order_reviews')
      .values({
        order_id: input.orderId,
        merchant_id: input.merchantId,
        visitor_id: input.visitorId,
        ratings: JSON.stringify(input.ratings),
        tags: input.tags,
        text: input.text ?? null,
        // 有文字 → 先待审；纯标签评分可直接发布。
        status: input.text ? 'pending' : 'published',
      })
      .onConflict((oc) => oc.column('order_id').doNothing())
      .returningAll()
      .executeTakeFirst();
    if (row) return mapReview(row);
    const existing = await this.findByOrderId(input.orderId);
    if (!existing) throw new Error('评价写入失败且未找到已有记录');
    return existing;
  }

  async findByOrderId(orderId: string): Promise<HotelOrderReviewRecord | null> {
    const row = await this.db
      .selectFrom('hotel_order_reviews')
      .selectAll()
      .where('order_id', '=', orderId)
      .executeTakeFirst();
    return row ? mapReview(row) : null;
  }

  async findById(id: string): Promise<HotelOrderReviewRecord | null> {
    const row = await this.db
      .selectFrom('hotel_order_reviews')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? mapReview(row) : null;
  }

  async listByStatus(input: {
    status: 'pending' | 'published' | 'hidden';
    limit: number;
  }): Promise<HotelOrderReviewRecord[]> {
    const rows = await this.db
      .selectFrom('hotel_order_reviews')
      .selectAll()
      .where('status', '=', input.status)
      .orderBy('created_at', 'desc')
      .limit(input.limit)
      .execute();
    return rows.map(mapReview);
  }

  async moderate(input: {
    id: string;
    status: 'published' | 'hidden';
    reason: string | null;
    staffUserId: string;
  }): Promise<HotelOrderReviewRecord | null> {
    const row = await this.db
      .updateTable('hotel_order_reviews')
      .set({
        status: input.status,
        moderation_reason: input.reason,
        moderated_at: new Date(),
        moderated_by: input.staffUserId,
        updated_at: new Date(),
      })
      .where('id', '=', input.id)
      .returningAll()
      .executeTakeFirst();
    return row ? mapReview(row) : null;
  }

  async listByMerchant(input: { merchantId: string; limit: number }): Promise<HotelOrderReviewRecord[]> {
    const rows = await this.db
      .selectFrom('hotel_order_reviews')
      .selectAll()
      .where('merchant_id', '=', input.merchantId)
      .where('status', '=', 'published')
      .orderBy('created_at', 'desc')
      .limit(input.limit)
      .execute();
    return rows.map(mapReview);
  }

  async summary(merchantId: string): Promise<HotelOrderReviewSummary> {
    const rows = await this.db
      .selectFrom('hotel_order_reviews')
      .select((eb) => [eb.fn.countAll<string>().as('count')])
      .where('merchant_id', '=', merchantId)
      .where('status', '=', 'published')
      .executeTakeFirst();
    const count = Number(rows?.count ?? 0);
    if (count === 0) return { reviewCount: 0, ratingAvg: null };
    const avg = await this.db
      .selectFrom('hotel_order_reviews')
      .select(sql<string>`avg((ratings ->> 'overall')::numeric)`.as('avg'))
      .where('merchant_id', '=', merchantId)
      .where('status', '=', 'published')
      .executeTakeFirst();
    const value = avg?.avg === null || avg?.avg === undefined ? null : Number(avg.avg);
    return { reviewCount: count, ratingAvg: value };
  }
}
