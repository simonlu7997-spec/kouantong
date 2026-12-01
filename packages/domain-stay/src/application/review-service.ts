/**
 * @ktt/domain-stay / application / review-service —— 住宿评价（P1-08）。
 *
 * 规则：
 *  - 只有 completed 订单可评，且一张订单只能评一次（重复提交返回原评价）；
 *  - 本期只收标签与分项评分（1–5），文字评价列保留但不开放；
 *  - 评价不改订单金额与状态，只影响商家展示聚合。
 */
import { KttError } from '@ktt/contracts';
import type {
  ClockPort,
  HotelOrderRepositoryPort,
  HotelOrderReviewRecord,
  HotelOrderReviewRepositoryPort,
  HotelOrderReviewSummary,
} from '../ports/index.ts';

export interface ReviewDeps {
  reviews: HotelOrderReviewRepositoryPort;
  orders: HotelOrderRepositoryPort;
  clock: ClockPort;
}

const ALLOWED_TAGS = new Set([
  'clean',
  'quiet',
  'good_location',
  'friendly_staff',
  'good_value',
  'good_breakfast',
  'spacious',
  'late_checkin',
]);

const RATING_KEYS = ['overall', 'cleanliness', 'service', 'location', 'value'] as const;

export class ReviewService {
  readonly deps: ReviewDeps;

  constructor(deps: ReviewDeps) {
    this.deps = deps;
  }

  async submit(input: {
    visitorId: string;
    orderId: string;
    ratings: Record<string, number>;
    tags: string[];
    /** 文字评价（P2-01）：有文字先落 pending，纯标签直接 published。 */
    text?: string | null;
  }): Promise<HotelOrderReviewRecord> {
    const order = await this.deps.orders.findById(input.orderId);
    if (!order || order.visitorId !== input.visitorId) throw new KttError('KTT_1003', '订单不存在');
    if (order.status !== 'completed') {
      throw new KttError('KTT_2003', '仅已完成订单可评价', { status: order.status });
    }

    const ratings: Record<string, number> = {};
    for (const key of RATING_KEYS) {
      const value = input.ratings[key];
      if (value === undefined) continue;
      if (!Number.isInteger(value) || value < 1 || value > 5) {
        throw new KttError('KTT_1000', '评分必须为 1–5 的整数', { key, value });
      }
      ratings[key] = value;
    }
    if (ratings.overall === undefined) throw new KttError('KTT_1000', '缺少总体评分');

    const tags = [...new Set(input.tags)];
    if (tags.length > 8) throw new KttError('KTT_1000', '标签最多 8 个');
    for (const tag of tags) {
      if (!ALLOWED_TAGS.has(tag)) throw new KttError('KTT_1000', '未知评价标签', { tag });
    }

    const text = input.text?.trim() ?? '';
    if (text.length > 500) throw new KttError('KTT_1000', '文字评价最多 500 字');

    const existing = await this.deps.reviews.findByOrderId(input.orderId);
    if (existing) return existing;

    return this.deps.reviews.create({
      orderId: order.id,
      merchantId: order.merchantId,
      visitorId: input.visitorId,
      ratings,
      tags,
      text: text.length > 0 ? text : null,
    });
  }

  async findByOrder(orderId: string): Promise<HotelOrderReviewRecord | null> {
    return this.deps.reviews.findByOrderId(orderId);
  }

  /** 运营审核列表（P2-01）。 */
  async listForModeration(input: {
    status: 'pending' | 'published' | 'hidden';
    limit?: number;
  }): Promise<HotelOrderReviewRecord[]> {
    return this.deps.reviews.listByStatus({ status: input.status, limit: Math.min(input.limit ?? 50, 100) });
  }

  /** 审核处置：发布/隐藏；隐藏必须填原因。 */
  async moderate(input: {
    reviewId: string;
    action: 'publish' | 'hide';
    reason?: string | null;
    staffUserId: string;
  }): Promise<HotelOrderReviewRecord> {
    const review = await this.deps.reviews.findById(input.reviewId);
    if (!review) throw new KttError('KTT_1003', '评价不存在');
    const reason = input.reason?.trim() ?? '';
    if (input.action === 'hide' && reason.length === 0) {
      throw new KttError('KTT_1000', '隐藏评价必须填写原因');
    }
    const updated = await this.deps.reviews.moderate({
      id: input.reviewId,
      status: input.action === 'publish' ? 'published' : 'hidden',
      reason: reason.length > 0 ? reason : null,
      staffUserId: input.staffUserId,
    });
    if (!updated) throw new KttError('KTT_1003', '评价不存在');
    return updated;
  }

  async listForMerchant(input: { merchantId: string; limit?: number }): Promise<HotelOrderReviewRecord[]> {
    return this.deps.reviews.listByMerchant({ merchantId: input.merchantId, limit: Math.min(input.limit ?? 20, 50) });
  }

  async summary(merchantId: string): Promise<HotelOrderReviewSummary> {
    return this.deps.reviews.summary(merchantId);
  }
}
