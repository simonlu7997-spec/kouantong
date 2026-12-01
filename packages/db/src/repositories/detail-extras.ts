/**
 * @ktt/db / repositories / detail-extras —— 详情页剩余读模型。
 *
 * 覆盖：商品评价分页、候选替代品、详情页客服配置。
 * 只读；金额以分整数返回；不返回来源平台购买参数。
 */
import type { DbExecutor } from './staff.ts';

export type DetailLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';

export interface ProductReviewItem {
  reviewId: string;
  rating: number;
  content: string;
  tags: string[];
  originalLocale: string;
  createdAt: Date;
}

export interface ProductReviewPage {
  items: ProductReviewItem[];
  nextCursor: string | null;
}

export interface ProductAlternativeItem {
  productId: string;
  titleZh: string;
  minPriceFen: number | null;
  maxPriceFen: number | null;
  stockState: 'available' | 'low' | 'unavailable' | 'unknown';
}

export interface DetailContactConfig {
  locale: DetailLocale;
  phone: string;
  serviceHours: string;
}

export class KyselyDetailExtrasRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  /** 商品评价：只返回 published，游标按创建时间倒序。 */
  async listProductReviews(input: {
    productId: string;
    cursor?: string | null;
    limit: number;
  }): Promise<ProductReviewPage> {
    let query = this.db
      .selectFrom('product_reviews')
      .select(['id', 'rating', 'content', 'tags', 'original_locale', 'created_at'])
      .where('product_id', '=', input.productId)
      .where('status', '=', 'published')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(input.limit + 1);

    if (input.cursor) {
      const cursorDate = new Date(input.cursor);
      if (!Number.isNaN(cursorDate.getTime())) {
        query = query.where('created_at', '<', cursorDate);
      }
    }

    const rows = await query.execute();
    const page = rows.slice(0, input.limit);
    return {
      items: page.map((row) => ({
        reviewId: String(row.id),
        rating: Number(row.rating),
        content: row.content ?? '',
        tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
        originalLocale: String(row.original_locale ?? 'zh-CN'),
        createdAt: row.created_at as Date,
      })),
      nextCursor:
        rows.length > input.limit && page.length > 0
          ? (page[page.length - 1]!.created_at as Date).toISOString()
          : null,
    };
  }

  /** 候选替代品：同分类、在售、排除自身，按最低价升序。 */
  async listAlternatives(input: { productId: string; limit: number }): Promise<ProductAlternativeItem[]> {
    const self = await this.db
      .selectFrom('products')
      .select(['category_id'])
      .where('id', '=', input.productId)
      .executeTakeFirst();
    if (!self?.category_id) return [];

    const rows = await this.db
      .selectFrom('products')
      .select(['id', 'title_zh', 'min_price_fen', 'max_price_fen'])
      .where('category_id', '=', self.category_id)
      .where('id', '!=', input.productId)
      .where('status', '=', 'active')
      .orderBy('min_price_fen', 'asc')
      .limit(input.limit)
      .execute();

    return rows.map((row) => ({
      productId: String(row.id),
      titleZh: String(row.title_zh),
      minPriceFen: row.min_price_fen === null ? null : Number(row.min_price_fen),
      maxPriceFen: row.max_price_fen === null ? null : Number(row.max_price_fen),
      // 库存状态由详情档案决定；列表层不编造，统一 unknown。
      stockState: 'unknown' as const,
    }));
  }

  /** 详情页客服配置：按 locale 取，缺失回退 zh-CN；未配置返回 null。 */
  async getContactConfig(locale: DetailLocale): Promise<DetailContactConfig | null> {
    const row =
      (await this.db
        .selectFrom('detail_contact_configs')
        .selectAll()
        .where('locale', '=', locale)
        .where('enabled', '=', true)
        .executeTakeFirst()) ??
      (await this.db
        .selectFrom('detail_contact_configs')
        .selectAll()
        .where('locale', '=', 'zh-CN')
        .where('enabled', '=', true)
        .executeTakeFirst());
    if (!row) return null;
    return {
      locale: row.locale as DetailLocale,
      phone: String(row.phone),
      serviceHours: String(row.service_hours ?? ''),
    };
  }
}
