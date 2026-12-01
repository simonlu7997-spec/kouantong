/**
 * @ktt/db / repositories / catalog —— 商品池、商品翻译、类目与同步游标的 Kysely 实现。
 * 本文件不导入任何领域包：以结构化类型满足 @ktt/domain-catalog 的 Port（ARCH_SPEC §4.3 规则 4）。
 *
 * 去重（§6.3 规则 3）：products 依赖 (source_platform, source_product_id) 唯一键；
 * 插入用 RETURNING (xmax = 0) 判定 created / updated，无需额外查询。
 */
import type {
  ProductCategoryRecord,
  ProductListFilter,
  ProductPage,
  ProductPatchInput,
  ProductRecord,
  ProductTranslationRecord,
  ProductTranslationUpsertInput,
  ProductUpsertInput,
  ProductUpsertResult,
  SourcePlatformRecord,
  SyncCursorRecord,
} from '@ktt/domain-catalog';
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import type {
  MarketplaceSyncCursorsTable,
  ProductCategoriesTable,
  ProductsTable,
  ProductTranslationsTable,
  SourcePlatformsTable,
} from '../types.ts';
import { toDate, toJsonObject } from '../records.ts';
import type { DbExecutor } from './staff.ts';

export type SourcePlatform = string;
export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type RecordStatus = 'draft' | 'pending_review' | 'active' | 'suspended' | 'archived';

function priceOrNull(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function mapProductRow(row: Selectable<ProductsTable>): ProductRecord {
  return {
    id: row.id,
    sourcePlatform: row.source_platform,
    sourceProductId: row.source_product_id,
    categoryId: row.category_id,
    titleZh: row.title_zh,
    sourceUrl: row.source_url,
    imageUrl: row.image_url,
    minPriceFen: priceOrNull(row.min_price_fen),
    maxPriceFen: priceOrNull(row.max_price_fen),
    currency: row.currency,
    sellerName: row.seller_name,
    attributes: toJsonObject(row.attributes),
    sourceUpdatedAt: toDate(row.source_updated_at),
    lastSyncedAt: toDate(row.last_synced_at) ?? new Date(),
    status: row.status,
    createdAt: toDate(row.created_at) ?? new Date(),
    updatedAt: toDate(row.updated_at) ?? new Date(),
  };
}

function mapTranslationRow(row: Selectable<ProductTranslationsTable>): ProductTranslationRecord {
  return {
    productId: row.product_id,
    locale: row.locale,
    title: row.title,
    description: row.description,
    keywords: row.keywords ?? [],
    embeddingModel: row.embedding_model,
    translationModel: row.translation_model,
    contentHash: row.content_hash.trim(),
    updatedAt: toDate(row.updated_at) ?? new Date(),
  };
}

function mapCategoryRow(row: Selectable<ProductCategoriesTable>): ProductCategoryRecord {
  return {
    id: row.id,
    parentId: row.parent_id,
    code: row.code,
    nameZh: row.name_zh,
    active: row.active,
  };
}

function mapSourcePlatformRow(row: Selectable<SourcePlatformsTable>): SourcePlatformRecord {
  return {
    code: row.code,
    displayName: row.display_name,
    adapterKey: row.adapter_key,
    enabled: row.enabled,
  };
}

function mapCursorRow(row: Selectable<MarketplaceSyncCursorsTable>): SyncCursorRecord {
  return {
    sourcePlatform: row.source_platform,
    syncScope: row.sync_scope,
    cursorValue: row.cursor_value,
    lastSuccessAt: toDate(row.last_success_at),
    lastError: row.last_error,
    updatedAt: toDate(row.updated_at) ?? new Date(),
  };
}

export class KyselyProductRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async upsert(input: ProductUpsertInput): Promise<ProductUpsertResult> {
    const now = new Date();
    const sourceUpdatedAt = input.sourceUpdatedAt ? new Date(input.sourceUpdatedAt) : null;
    const values = {
      source_platform: input.sourcePlatform,
      source_product_id: input.sourceProductId,
      category_id: input.categoryId ?? null,
      title_zh: input.titleZh,
      source_url: input.sourceUrl,
      image_url: input.imageUrl ?? null,
      min_price_fen: input.minPriceFen ?? null,
      max_price_fen: input.maxPriceFen ?? null,
      currency: input.currency ?? 'CNY',
      seller_name: input.sellerName ?? null,
      attributes: input.attributes ?? {},
      source_updated_at: sourceUpdatedAt,
      last_synced_at: now,
      updated_at: now,
    };
    const outcome = await this.db
      .insertInto('products')
      .values(values)
      .onConflict((oc) =>
        oc.columns(['source_platform', 'source_product_id']).doUpdateSet({
          category_id: values.category_id,
          title_zh: values.title_zh,
          source_url: values.source_url,
          image_url: values.image_url,
          min_price_fen: values.min_price_fen,
          max_price_fen: values.max_price_fen,
          currency: values.currency,
          seller_name: values.seller_name,
          attributes: values.attributes,
          source_updated_at: values.source_updated_at,
          last_synced_at: values.last_synced_at,
          updated_at: values.updated_at,
        }),
      )
      .returning(['id', sql<boolean>`(xmax = 0)`.as('inserted')])
      .executeTakeFirst();
    if (!outcome) throw new Error('products upsert 未返回行');
    const record = await this.findById(outcome.id);
    if (!record) throw new Error('products upsert 后读取失败');
    return { record, created: outcome.inserted === true };
  }

  async findById(id: string): Promise<ProductRecord | null> {
    const row = await this.db.selectFrom('products').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapProductRow(row) : null;
  }

  async list(filter: ProductListFilter): Promise<ProductPage> {
    const pageSize = Math.min(Math.max(filter.pageSize ?? 20, 1), 100);
    const offset = parseOffsetCursor(filter.cursor);
    let query = this.db.selectFrom('products').selectAll();
    if (filter.sourcePlatform) query = query.where('source_platform', '=', filter.sourcePlatform);
    if (filter.status) query = query.where('status', '=', filter.status);
    if (filter.categoryId) query = query.where('category_id', '=', filter.categoryId);
    if (filter.ids && filter.ids.length > 0) query = query.where('id', 'in', filter.ids);
    if (filter.query) query = query.where('title_zh', 'ilike', '%' + filter.query + '%');
    const rows = await query
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(pageSize + 1)
      .offset(offset)
      .execute();
    const hasMore = rows.length > pageSize;
    const items = rows.slice(0, pageSize).map(mapProductRow);
    return { items, nextCursor: hasMore ? String(offset + pageSize) : null };
  }

  async listByIds(ids: string[]): Promise<ProductRecord[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.selectFrom('products').selectAll().where('id', 'in', ids).execute();
    return rows.map(mapProductRow);
  }

  async patch(id: string, patch: ProductPatchInput): Promise<ProductRecord | null> {
    const existing = await this.findById(id);
    if (!existing) return null;
    const update: { category_id?: string | null; status?: RecordStatus; attributes?: Record<string, unknown>; updated_at: Date } = {
      updated_at: new Date(),
    };
    if (patch.categoryId !== undefined) update.category_id = patch.categoryId;
    if (patch.status !== undefined) update.status = patch.status;
    if (patch.attributesPatch !== undefined) {
      update.attributes = { ...existing.attributes, ...patch.attributesPatch };
    }
    await this.db.updateTable('products').set(update).where('id', '=', id).execute();
    return this.findById(id);
  }
}

function parseOffsetCursor(cursor?: string | null): number {
  if (!cursor) return 0;
  const parsed = Number(cursor);
  if (!Number.isInteger(parsed) || parsed < 0) return 0;
  return parsed;
}

export class KyselyProductTranslationRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async get(productId: string, locale: AppLocale): Promise<ProductTranslationRecord | null> {
    const row = await this.db
      .selectFrom('product_translations')
      .selectAll()
      .where('product_id', '=', productId)
      .where('locale', '=', locale)
      .executeTakeFirst();
    return row ? mapTranslationRow(row) : null;
  }

  async upsert(input: ProductTranslationUpsertInput): Promise<ProductTranslationRecord> {
    const now = new Date();
    const values = {
      product_id: input.productId,
      locale: input.locale,
      title: input.title,
      description: input.description ?? null,
      keywords: input.keywords ?? [],
      translation_model: input.translationModel ?? null,
      content_hash: input.contentHash,
      updated_at: now,
    };
    const row = await this.db
      .insertInto('product_translations')
      .values(values)
      .onConflict((oc) =>
        oc.columns(['product_id', 'locale']).doUpdateSet({
          title: values.title,
          description: values.description,
          keywords: values.keywords,
          translation_model: values.translation_model,
          content_hash: values.content_hash,
          updated_at: values.updated_at,
          // 译文内容变化即令旧向量失效，由 Task 14 按 content_hash 重算（ARCH_SPEC §6.3 规则 4）。
          embedding: null,
          embedding_model: null,
        }),
      )
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new Error('product_translations upsert 未返回行');
    return mapTranslationRow(row);
  }

  async listByProduct(productId: string): Promise<ProductTranslationRecord[]> {
    const rows = await this.db
      .selectFrom('product_translations')
      .selectAll()
      .where('product_id', '=', productId)
      .execute();
    return rows.map(mapTranslationRow);
  }

  /**
   * 待补向量行（Task 14）。默认只取 embedding IS NULL；force=true 取全部行。
   * 键集分页（afterProductId）保证失败批次不阻塞后续行。
   */
  async listPendingEmbedding(input: {
    locales: AppLocale[];
    productIds?: string[];
    limit: number;
    force?: boolean;
    afterProductId?: string;
  }): Promise<
    Array<{
      productId: string;
      locale: AppLocale;
      title: string;
      description: string | null;
      keywords: string[];
      contentHash: string;
    }>
  > {
    if (input.locales.length === 0) return [];
    const localeList = sql.join(input.locales.map((locale) => sql`${locale}::app_locale`));
    const pending = input.force === true ? sql`` : sql`AND embedding IS NULL`;
    const productFilter =
      input.productIds && input.productIds.length > 0
        ? sql`AND product_id = ANY(${input.productIds}::uuid[])`
        : sql``;
    const afterFilter = input.afterProductId ? sql`AND product_id > ${input.afterProductId}::uuid` : sql``;
    const result = await sql<{
      product_id: string;
      locale: AppLocale;
      title: string;
      description: string | null;
      keywords: string[] | null;
      content_hash: string | null;
    }>`
      SELECT product_id, locale, title, description, keywords, content_hash
      FROM product_translations
      WHERE locale IN (${localeList})
        ${pending}
        ${productFilter}
        ${afterFilter}
      ORDER BY product_id
      LIMIT ${input.limit}
    `.execute(this.db);
    return result.rows.map((row) => ({
      productId: row.product_id,
      locale: row.locale,
      title: row.title,
      description: row.description,
      keywords: row.keywords ?? [],
      contentHash: (row.content_hash ?? '').trim(),
    }));
  }

  /** 写入 1024 维向量与模型标识（Task 14；§6.3 规则 4 由调用方按 content_hash 触发）。 */
  async saveEmbedding(input: {
    productId: string;
    locale: AppLocale;
    embedding: number[];
    embeddingModel: string;
  }): Promise<void> {
    const literal = '[' + input.embedding.map((value) => (Number.isFinite(value) ? value : 0)).join(',') + ']';
    await sql`
      UPDATE product_translations
      SET embedding = ${literal}::vector,
          embedding_model = ${input.embeddingModel},
          updated_at = now()
      WHERE product_id = ${input.productId}::uuid
        AND locale = ${input.locale}::app_locale
    `.execute(this.db);
  }

  /** 已有向量的译文行数（三语索引验收用）。 */
  async countEmbeddings(locales: AppLocale[]): Promise<number> {
    if (locales.length === 0) return 0;
    const localeList = sql.join(locales.map((locale) => sql`${locale}::app_locale`));
    const result = await sql<{ n: number | string }>`
      SELECT count(*)::int AS n
      FROM product_translations
      WHERE embedding IS NOT NULL AND locale IN (${localeList})
    `.execute(this.db);
    return Number(result.rows[0]?.n ?? 0);
  }
}

export class KyselyProductCategoryRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async findByCode(code: string): Promise<ProductCategoryRecord | null> {
    const row = await this.db
      .selectFrom('product_categories')
      .selectAll()
      .where('code', '=', code)
      .executeTakeFirst();
    return row ? mapCategoryRow(row) : null;
  }

  async ensure(input: { code: string; nameZh: string; parentId?: string | null }): Promise<ProductCategoryRecord> {
    const row = await this.db
      .insertInto('product_categories')
      .values({
        code: input.code,
        name_zh: input.nameZh,
        parent_id: input.parentId ?? null,
      })
      .onConflict((oc) => oc.column('code').doUpdateSet({ name_zh: input.nameZh }))
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new Error('product_categories ensure 未返回行');
    return mapCategoryRow(row);
  }
}

export class KyselySourcePlatformRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async findByCode(code: SourcePlatform): Promise<SourcePlatformRecord | null> {
    const row = await this.db
      .selectFrom('source_platforms')
      .selectAll()
      .where('code', '=', code)
      .executeTakeFirst();
    return row ? mapSourcePlatformRow(row) : null;
  }
}

export class KyselyMarketplaceSyncCursorRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async get(sourcePlatform: SourcePlatform, syncScope: string): Promise<SyncCursorRecord | null> {
    const row = await this.db
      .selectFrom('marketplace_sync_cursors')
      .selectAll()
      .where('source_platform', '=', sourcePlatform)
      .where('sync_scope', '=', syncScope)
      .executeTakeFirst();
    return row ? mapCursorRow(row) : null;
  }

  async saveSuccess(input: {
    sourcePlatform: SourcePlatform;
    syncScope: string;
    cursorValue: string | null;
    at: Date;
  }): Promise<SyncCursorRecord> {
    const row = await this.db
      .insertInto('marketplace_sync_cursors')
      .values({
        source_platform: input.sourcePlatform,
        sync_scope: input.syncScope,
        cursor_value: input.cursorValue,
        last_success_at: input.at,
        last_error: null,
        updated_at: input.at,
      })
      .onConflict((oc) =>
        oc.columns(['source_platform', 'sync_scope']).doUpdateSet({
          cursor_value: input.cursorValue,
          last_success_at: input.at,
          last_error: null,
          updated_at: input.at,
        }),
      )
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new Error('marketplace_sync_cursors saveSuccess 未返回行');
    return mapCursorRow(row);
  }

  async saveError(input: {
    sourcePlatform: SourcePlatform;
    syncScope: string;
    error: string;
    at: Date;
  }): Promise<SyncCursorRecord> {
    const row = await this.db
      .insertInto('marketplace_sync_cursors')
      .values({
        source_platform: input.sourcePlatform,
        sync_scope: input.syncScope,
        cursor_value: null,
        last_success_at: null,
        last_error: input.error,
        updated_at: input.at,
      })
      .onConflict((oc) =>
        oc.columns(['source_platform', 'sync_scope']).doUpdateSet({
          last_error: input.error,
          updated_at: input.at,
        }),
      )
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new Error('marketplace_sync_cursors saveError 未返回行');
    return mapCursorRow(row);
  }
}
