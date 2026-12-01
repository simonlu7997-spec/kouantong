/**
 * @ktt/db / repositories / merchant —— 商家、三语内容、Offering、订阅的 Kysely 实现。
 * 本文件不导入任何领域包：以结构化类型满足 @ktt/domain-merchant 的 Port（ARCH_SPEC §4.3 规则 4），
 * 与 records.ts 的既有约定一致。
 *
 * 乐观锁说明（架构缺口）：§6.2 DDL 的 merchants / merchant_offerings 没有 version 列，而 §7.4 契约要求乐观锁 version。
 * 为不改动冻结 DDL，这里以 updated_at 的毫秒时间戳作为版本令牌：读取 version = floor(updated_at*1000)；
 * 更新时在同一条 UPDATE 的 WHERE 中比较该表达式，条件不满足即 0 行受影响（并发冲突），仍是真正的乐观并发控制。
 */
import { sql, type Updateable } from 'kysely';
// 新建商家的输入形状直接取领域定义，避免 db 与领域各维护一份（本次会话已三次因副本漂移踩坑）。
import type {
  MenuCategoryRecord,
  MerchantRecord,
  MerchantCreateInput,
  MerchantListFilter,
  MerchantPage,
  MerchantPatchInput,
  MerchantTranslation,
  OfferingCreateInput,
  OfferingPatchInput,
  OfferingRecord,
  OfferingTranslation,
  SubscriptionCreateInput,
  SubscriptionRecord,
} from '@ktt/domain-merchant';
import type {
  MerchantMenuCategoriesTable,
  MerchantOfferingsTable,
  MerchantsTable,
} from '../types.ts';
import { toDate, toJsonObject } from '../records.ts';
import type { DbExecutor } from './staff.ts';

export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type RecordStatus = 'draft' | 'pending_review' | 'active' | 'suspended' | 'archived';
export type MerchantCategory = 'hotel' | 'restaurant' | 'leisure' | 'shopping_fulfiller';
export type PriceBand = 'budget' | 'mid' | 'premium';
export type OfferingType = 'menu_item' | 'leisure_service' | 'hotel_service';
export type SubscriptionPlanCode = 'basic_99' | 'priority_199' | 'premium_299';
export type SubscriptionStatus = 'pending' | 'active' | 'expired' | 'cancelled';

/** C1：商家菜单/服务分类（结构化满足 @ktt/domain-merchant 的 MenuCategoryRepositoryPort）。 */
/**
 * 旧 4 值枚举 → 三级类目一级前缀。
 * 旧枚举是冻结 DDL，transport/services 当时只能塞进 leisure；查询时必须再用
 * category_code 前缀收窄，否则「休闲」会把停车场、物流、维修全都带出来。
 */
export const LEGACY_CATEGORY_PREFIX: Record<MerchantCategory, string> = {
  hotel: 'lodging',
  restaurant: 'food',
  leisure: 'leisure',
  shopping_fulfiller: 'retail',
};

function versionOf(updatedAt: Date): number {
  return Math.floor(updatedAt.getTime());
}

function mapMerchant(row: {
  id: string;
  category: MerchantCategory;
  legal_name: string;
  display_name: string;
  address_text: string;
  longitude: string | number | null;
  latitude: string | number | null;
  price_band: PriceBand | null;
  supports_kazakh: boolean;
  supports_russian: boolean;
  halal: boolean;
  parking_tags: string[];
  feature_tags: string[];
  business_hours: unknown;
  verification_status: RecordStatus;
  status: RecordStatus;
  contact_phone_ciphertext: Buffer | null;
  contact_phone_hash: string | null;
  alipay_account_ref: string | null;
  created_at: Date;
  updated_at: Date;
  category_code?: string | null;
  avg_price_fen?: number | null;
}): MerchantRecord {
  return {
    id: row.id,
    category: row.category,
    legalName: row.legal_name,
    displayName: row.display_name,
    addressText: row.address_text,
    longitude: row.longitude === null ? null : Number(row.longitude),
    latitude: row.latitude === null ? null : Number(row.latitude),
    priceBand: row.price_band,
    supportsKazakh: row.supports_kazakh,
    supportsRussian: row.supports_russian,
    halal: row.halal,
    parkingTags: row.parking_tags,
    featureTags: row.feature_tags,
    businessHours: toJsonObject(row.business_hours),
    verificationStatus: row.verification_status,
    status: row.status,
    contactPhoneCiphertext: row.contact_phone_ciphertext,
    contactPhoneHash: row.contact_phone_hash,
    alipayAccountRef: row.alipay_account_ref,
    categoryCode: row.category_code ?? null,
    avgPriceFen: row.avg_price_fen ?? null,
    version: versionOf(row.updated_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 把用户输入转义为 ILIKE 字面量（§4.4 规则 2）：反斜杠本身、`%` 与 `_` 前加转义符，
 * 使用 PostgreSQL LIKE 的默认转义符 `\`，因此 `\%` / `\_` 只匹配字面字符，绝不作为 SQL 通配模式。
 */
export function escapeLikeLiteral(input: string): string {
  return input.replace(/[\\%_]/g, (char) => '\\' + char);
}

function encodeCursor(row: { created_at: Date; id: string }): string {
  return row.created_at.toISOString() + '|' + row.id;
}

function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const index = cursor.lastIndexOf('|');
  if (index <= 0) return null;
  const at = new Date(cursor.slice(0, index));
  const id = cursor.slice(index + 1);
  if (Number.isNaN(at.getTime()) || id.length === 0) return null;
  return { at, id };
}

/** merchants 仓储（含三语内容）。 */
export class KyselyMerchantRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async findById(id: string): Promise<MerchantRecord | null> {
    const row = await this.db.selectFrom('merchants').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) return null;
    const base = mapMerchant(row);
    // 详情也带上封面与评分：这两项来自关联表，领域卡片声明了它们，不能只靠列表补。
    const card = (await this.homeCardsFor([id])).get(id);
    return card
      ? { ...base, coverUrl: card.coverImageUrl, ratingAvg: card.ratingAvg, reviewCount: card.reviewCount }
      : base;
  }

  async list(filter: MerchantListFilter): Promise<MerchantPage> {
    const pageSize = Math.min(Math.max(filter.pageSize ?? 20, 1), 100);
    const category = filter.category;
    const status = filter.status;
    const text = filter.query;
    const cursor = filter.cursor ? decodeCursor(filter.cursor) : null;
    let query = this.db.selectFrom('merchants').selectAll();
    if (category !== undefined) {
      const prefix = LEGACY_CATEGORY_PREFIX[category];
      // 优先按三级类目一级前缀过滤；仅对历史遗留、category_code 为空的行回退旧枚举。
      query = query.where(sql<boolean>`(
        "merchants"."category_code" = ${prefix}
        OR "merchants"."category_code" LIKE ${prefix + '.%'}
        OR ("merchants"."category_code" IS NULL AND "merchants"."category" = ${category}::merchant_category)
      )`);
    }
    if (filter.categoryCode !== undefined) {
      const code = filter.categoryCode;
      // 传一级/二级类目时带上全部后代：food 命中 food.*；food.hotpot 命中 food.hotpot.*。
      query = query.where(
        sql<boolean>`("merchants"."category_code" = ${code} OR "merchants"."category_code" LIKE ${code + '.%'})`,
      );
    }
    if (status !== undefined) query = query.where('status', '=', status);
    if (text !== undefined && text.trim().length > 0) {
      // §4.4：非空 query 是大小写不敏感的「字面包含」匹配——用户输入的 % / _ / 转义符必须按字面量转义，
      // 禁止被解释为 SQL 通配模式。命中字段固定为 merchants.display_name / merchants.legal_name
      // 与 merchant_translations(zh-CN|ru-RU|kk-KZ).display_name；译文用 EXISTS 判定，
      // 单一商户即使多语言同时命中也只出现一次（EXISTS 不产生行放大）。
      const pattern = '%' + escapeLikeLiteral(text.trim()) + '%';
      query = query.where(sql<boolean>`(
        "merchants"."display_name" ILIKE ${pattern}
        OR "merchants"."legal_name" ILIKE ${pattern}
        OR EXISTS (
          SELECT 1 FROM "merchant_translations" AS "mt"
          WHERE "mt"."merchant_id" = "merchants"."id"
            AND "mt"."locale" IN ('zh-CN', 'ru-RU', 'kk-KZ')
            AND "mt"."display_name" ILIKE ${pattern}
        )
      )`);
    }
    // P2-2：结构化过滤下推到 SQL，在分页（limit/cursor）之前完成。
    if (filter.priceBand !== undefined) query = query.where('price_band', '=', filter.priceBand);
    if (filter.halal === true) query = query.where('halal', '=', true);
    if (filter.parkingTag !== undefined) {
      query = query.where(sql<boolean>`"merchants"."parking_tags" @> ${sql.val([filter.parkingTag])}::text[]`);
    }
    if (filter.openNow === true) {
      query = query.where(sql<boolean>`"merchants"."business_hours"->>'openNow' = 'true'`);
    }
    // ── Phase 2（商户语义检索）：结构化硬条件下推到 SQL，分页之前完成 ──────────
    // 明确店名：与 query 分开命名，便于编排层区分「用户指名」与「自由关键词」。
    if (filter.merchantName !== undefined && filter.merchantName.trim().length > 0) {
      const pattern = '%' + escapeLikeLiteral(filter.merchantName.trim()) + '%';
      query = query.where(sql<boolean>`(
        "merchants"."display_name" ILIKE ${pattern}
        OR "merchants"."legal_name" ILIKE ${pattern}
        OR EXISTS (
          SELECT 1 FROM "merchant_translations" AS "mnt"
          WHERE "mnt"."merchant_id" = "merchants"."id"
            AND "mnt"."locale" IN ('zh-CN', 'ru-RU', 'kk-KZ')
            AND "mnt"."display_name" ILIKE ${pattern}
        )
      )`);
    }
    // 类目树：一个 code 命中自身与全部后代（food.noodles → food.noodles.beef）。
    if (filter.categoryCodes !== undefined && filter.categoryCodes.length > 0) {
      const conditions = filter.categoryCodes.map(
        (code) => sql`("merchants"."category_code" = ${code} OR "merchants"."category_code" LIKE ${code + '.%'})`,
      );
      query = query.where(sql<boolean>`(${sql.join(conditions, sql` OR `)})`);
    }
    // feature_tags 任一命中：休闲品类与无类目树的菜系表达走这条确定性路径。
    if (filter.featureTagsAny !== undefined && filter.featureTagsAny.length > 0) {
      query = query.where(sql<boolean>`"merchants"."feature_tags" && ${sql.val(filter.featureTagsAny)}::text[]`);
    }
    // 菜品/服务项目反查：EXISTS + 三语译名，只认 active 商户与 active 项目。
    if (filter.offeringTerms !== undefined && filter.offeringTerms.length > 0) {
      const patterns = filter.offeringTerms.map((term) => '%' + escapeLikeLiteral(term) + '%');
      const typeClause =
        filter.offeringType !== undefined
          ? sql`AND "mo"."offering_type" = ${filter.offeringType}`
          : sql``;
      query = query.where(sql<boolean>`EXISTS (
        SELECT 1 FROM "merchant_offerings" AS "mo"
        WHERE "mo"."merchant_id" = "merchants"."id"
          AND "mo"."status" = 'active'
          ${typeClause}
          AND (
            "mo"."name_zh" ILIKE ANY(${sql.val(patterns)}::text[])
            OR EXISTS (
              SELECT 1 FROM "merchant_offering_translations" AS "mot"
              WHERE "mot"."offering_id" = "mo"."id"
                AND "mot"."name" ILIKE ANY(${sql.val(patterns)}::text[])
            )
          )
      )`);
    }
    // 就餐人数：只认已录入的大桌容量；未录入视为不满足（不用默认值伪造）。
    if (filter.partySize !== undefined) {
      query = query.where(sql<boolean>`EXISTS (
        SELECT 1 FROM "merchant_detail_profiles" AS "mdp"
        WHERE "mdp"."merchant_id" = "merchants"."id"
          AND "mdp"."large_table_capacity" >= ${filter.partySize}
      )`);
    }
    // 包间：受控能力标签；没有数据就不满足（§6.3）。
    if (filter.privateRoom === true) {
      query = query.where(sql<boolean>`"merchants"."feature_tags" @> ${sql.val(['private_room'])}::text[]`);
    }
    if (cursor) {
      query = query.where(
        sql<boolean>`("merchants"."created_at", "merchants"."id") < (${cursor.at}, ${cursor.id})`,
      );
    }
    const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(pageSize + 1).execute();
    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    const last = page[page.length - 1];
    // 卡片增强：封面与评分分别在 merchant_media / merchant_rating_stats，
    // 批量取一次（homeCardsFor），避免逐条查询造成 N+1。
    const cards = await this.homeCardsFor(page.map((row) => row.id));
    const items = page.map((row) => {
      const base = mapMerchant(row);
      const extra = cards.get(row.id);
      return extra
        ? {
            ...base,
            coverUrl: extra.coverImageUrl,
            ratingAvg: extra.ratingAvg,
            reviewCount: extra.reviewCount,
          }
        : base;
    });
    return { items, nextCursor: hasMore && last ? encodeCursor(last) : null };
  }

  /**
   * 后台商家完整档案（8 组维度聚合读模型）。
   * 只做读取聚合，不改任何写入路径；关联表用原生 SQL 读取，避免为 v2 新表引入大量 Kysely 类型定义。
   */
  async findFullById(id: string): Promise<Record<string, unknown> | null> {
    const basic = await sql<Record<string, unknown>>`select * from merchants where id = ${id} limit 1`.execute(this.db);
    const row = basic.rows[0];
    if (!row) return null;

    const [categoryPath, businessHours, specialHours, media, highlights, deals, licenses, rating, facilities, brand] =
      await Promise.all([
        sql<Record<string, unknown>>`
          with recursive c as (
            select code, parent_code, name_zh, level from merchant_categories where code = ${row.category_code ?? ''}
            union all
            select mc.code, mc.parent_code, mc.name_zh, mc.level
            from merchant_categories mc join c on mc.code = c.parent_code
          )
          select code, name_zh, level from c order by level
        `.execute(this.db),
        sql<Record<string, unknown>>`select weekday, open_time, close_time, is_closed from merchant_business_hours where merchant_id = ${id} order by weekday`.execute(this.db),
        sql<Record<string, unknown>>`select on_date, is_closed, open_time, close_time, note from merchant_special_hours where merchant_id = ${id} order by on_date`.execute(this.db),
        sql<Record<string, unknown>>`select id, kind, url, width, height, caption_zh, caption_ru, caption_kk, scene_type, authorization_status, license_type, license_ref, attribution, sort_order from merchant_media where merchant_id = ${id} order by kind, sort_order`.execute(this.db),
        sql<Record<string, unknown>>`select id, kind, name_zh, name_ru, name_kk, price_fen, sort_order from merchant_highlights where merchant_id = ${id} order by sort_order`.execute(this.db),
        sql<Record<string, unknown>>`select id, title_zh, price_fen, original_price_fen, valid_from, valid_to, status from merchant_deals where merchant_id = ${id} order by created_at desc`.execute(this.db),
        sql<Record<string, unknown>>`select id, license_type, license_no, issued_by, valid_from, valid_to, status from merchant_licenses where merchant_id = ${id} order by license_type`.execute(this.db),
        sql<Record<string, unknown>>`select review_count, rating_avg, rating_distribution, updated_at from merchant_rating_stats where merchant_id = ${id}`.execute(this.db),
        sql<Record<string, unknown>>`select facility_code from merchant_facility_links where merchant_id = ${id} order by facility_code`.execute(this.db),
        row.brand_id
          ? sql<Record<string, unknown>>`select id, name_zh, name_ru, name_kk from merchant_brands where id = ${row.brand_id}`.execute(this.db)
          : Promise.resolve({ rows: [] as Array<Record<string, unknown>> }),
      ]);

    return {
      merchant: {
        id: row.id,
        category: row.category,
        categoryCode: row.category_code,
        legalName: row.legal_name,
        displayName: row.display_name,
        contactPhonePublic: row.contact_phone_public ?? null,
        nameRu: row.name_ru,
        nameKk: row.name_kk,
        aliases: row.aliases ?? [],
        brandId: row.brand_id,
        brandName: brand.rows[0]?.name_zh ?? null,
        branchName: row.branch_name,
        addressText: row.address_text,
        province: row.province,
        city: row.city,
        district: row.district,
        businessArea: row.business_area,
        floor: row.floor,
        shopNo: row.shop_no,
        longitude: row.longitude === null ? null : Number(row.longitude),
        latitude: row.latitude === null ? null : Number(row.latitude),
        priceBand: row.price_band,
        avgPriceFen: row.avg_price_fen,
        currency: row.currency,
        acceptsAlipay: row.accepts_alipay,
        acceptsWechat: row.accepts_wechat,
        acceptsCash: row.accepts_cash,
        acceptsCard: row.accepts_card,
        invoiceSupported: row.invoice_supported,
        reservationSupported: row.reservation_supported,
        introZh: row.intro_zh,
        introRu: row.intro_ru,
        introKk: row.intro_kk,
        halal: row.halal,
        supportsKazakh: row.supports_kazakh,
        supportsRussian: row.supports_russian,
        parkingTags: row.parking_tags ?? [],
        featureTags: row.feature_tags ?? [],
        status: row.status,
        verificationStatus: row.verification_status,
        dataSource: row.data_source,
        confidence: row.confidence,
        amapPoiId: row.amap_poi_id,
        lastVerifiedAt: row.last_verified_at,
        importedAt: row.imported_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
      categoryPath: categoryPath.rows,
      businessHours: businessHours.rows,
      specialHours: specialHours.rows,
      media: media.rows,
      highlights: highlights.rows,
      deals: deals.rows,
      licenses: licenses.rows,
      rating: rating.rows[0] ?? null,
      facilities: facilities.rows.map((item) => item.facility_code),
    };
  }

  /** 批量取商家三级类目编码（后台列表展示用，避免逐条查询）。 */
  async categoryCodesFor(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await sql<{ id: string; category_code: string | null }>`
      select id, category_code from merchants where id = any(${sql.val(ids)}::uuid[])
    `.execute(this.db);
    return new Map(
      rows.rows
        .filter((row): row is { id: string; category_code: string } => Boolean(row.category_code))
        .map((row) => [row.id, row.category_code]),
    );
  }

  /**
   * 首页聚合（ARCH_SPEC_redesign_v2 §5.1.1）：批量取评分均值、评价数与封面图。
   * 无评分/无封面时对应字段为 null，由调用方决定隐藏，绝不补假数据。
   */
  async homeCardsFor(
    ids: string[],
  ): Promise<Map<string, { ratingAvg: number | null; reviewCount: number; coverImageUrl: string | null }>> {
    if (ids.length === 0) return new Map();
    const rows = await sql<{
      id: string;
      rating_avg: string | number | null;
      review_count: number | string | null;
      cover_url: string | null;
    }>`
      select m.id,
             r.rating_avg,
             r.review_count,
             (
               select mm.url from merchant_media mm
               where mm.merchant_id = m.id and mm.kind = 'cover'
               order by mm.sort_order asc
               limit 1
             ) as cover_url
      from merchants m
      left join merchant_rating_stats r on r.merchant_id = m.id
      where m.id = any(${sql.val(ids)}::uuid[])
    `.execute(this.db);
    return new Map(
      rows.rows.map((row) => [
        row.id,
        {
          ratingAvg: row.rating_avg === null ? null : Number(row.rating_avg),
          reviewCount: row.review_count === null ? 0 : Number(row.review_count),
          coverImageUrl: row.cover_url ?? null,
        },
      ]),
    );
  }

  /** 管理员类目字典：三级树全部节点（含停用，前端自行过滤）。 */
  async listCategories(): Promise<
    Array<{
      code: string;
      level: number;
      parentCode: string | null;
      nameZh: string;
      nameRu: string | null;
      nameKk: string | null;
      sortOrder: number;
      isActive: boolean;
    }>
  > {
    const rows = await this.db
      .selectFrom('merchant_categories')
      .selectAll()
      .orderBy('level')
      .orderBy('sort_order')
      .execute();
    return rows.map((row) => ({
      code: row.code,
      level: row.level,
      parentCode: row.parent_code,
      nameZh: row.name_zh,
      nameRu: row.name_ru,
      nameKk: row.name_kk,
      sortOrder: row.sort_order,
      isActive: row.is_active,
    }));
  }

  /** 代搜履约商家候选（Task 16 派单）；按创建时间稳定排序。 */
  /**
   * 可接代搜派单的商家。
   *
   * 只认能力标记 internal:dispatchable，不再把 category=shopping_fulfiller 视为默认可接单：
   * 那个枚举是「这是什么店」，不是「能不能接代搜」。历史上有 40 家挂着
   * shopping_fulfiller 的测试数据，若继续默认可接单，用户选择列表会被它们淹没。
   * 真要接单，显式打标记即可（宾馆与代搜商人都走同一套）。
   */
  async listActiveFulfillers(limit: number): Promise<MerchantRecord[]> {
    const rows = await this.db
      .selectFrom('merchants')
      .selectAll()
      .where(sql<boolean>`"merchants"."feature_tags" @> ARRAY['internal:dispatchable']::text[]`)
      .where('status', '=', 'active')
      .orderBy('created_at')
      .orderBy('id')
      .limit(Math.min(Math.max(limit, 1), 50))
      .execute();
    return rows.map(mapMerchant);
  }

  async create(input: MerchantCreateInput): Promise<MerchantRecord> {
    const at = new Date();
    const row = await this.db
      .insertInto('merchants')
      .values({
        category: input.category,
        category_code: input.categoryCode ?? null,
        legal_name: input.legalName,
        display_name: input.displayName,
        address_text: input.addressText,
        longitude: input.longitude ?? null,
        latitude: input.latitude ?? null,
        price_band: input.priceBand ?? null,
        contact_phone_ciphertext: input.contactPhoneCiphertext ?? null,
        contact_phone_hash: input.contactPhoneHash ?? null,
        halal: input.halal ?? false,
        supports_kazakh: input.supportsKazakh ?? false,
        supports_russian: input.supportsRussian ?? false,
        parking_tags: input.parkingTags ?? [],
        feature_tags: input.featureTags ?? [],
        business_hours: input.businessHours ?? {},
        verification_status: input.verificationStatus ?? 'pending_review',
        status: input.status ?? 'draft',
        updated_at: at,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapMerchant(row);
  }

  async updateOptimistic(
    id: string,
    expectedVersion: number,
    patch: MerchantPatchInput,
    at: Date,
  ): Promise<MerchantRecord | null> {
    const values: Updateable<MerchantsTable> = { updated_at: at };
    if (patch.legalName !== undefined) values.legal_name = patch.legalName;
    if (patch.displayName !== undefined) values.display_name = patch.displayName;
    if (patch.addressText !== undefined) values.address_text = patch.addressText;
    if (patch.longitude !== undefined) values.longitude = patch.longitude;
    if (patch.latitude !== undefined) values.latitude = patch.latitude;
    if (patch.priceBand !== undefined) values.price_band = patch.priceBand;
    if (patch.contactPhoneCiphertext !== undefined) values.contact_phone_ciphertext = patch.contactPhoneCiphertext;
    if (patch.contactPhoneHash !== undefined) values.contact_phone_hash = patch.contactPhoneHash;
    if (patch.halal !== undefined) values.halal = patch.halal;
    if (patch.supportsKazakh !== undefined) values.supports_kazakh = patch.supportsKazakh;
    if (patch.supportsRussian !== undefined) values.supports_russian = patch.supportsRussian;
    if (patch.parkingTags !== undefined) values.parking_tags = patch.parkingTags;
    if (patch.featureTags !== undefined) values.feature_tags = patch.featureTags;
    if (patch.businessHours !== undefined) values.business_hours = patch.businessHours;
    if (patch.verificationStatus !== undefined) values.verification_status = patch.verificationStatus;
    if (patch.status !== undefined) values.status = patch.status;
    // ── 商家库 v2 可编辑字段（8 组维度） ───────────────────────────
    if (patch.categoryCode !== undefined) values.category_code = patch.categoryCode;
    if (patch.nameRu !== undefined) values.name_ru = patch.nameRu;
    if (patch.nameKk !== undefined) values.name_kk = patch.nameKk;
    if (patch.aliases !== undefined) values.aliases = patch.aliases;
    if (patch.branchName !== undefined) values.branch_name = patch.branchName;
    if (patch.province !== undefined) values.province = patch.province;
    if (patch.city !== undefined) values.city = patch.city;
    if (patch.district !== undefined) values.district = patch.district;
    if (patch.businessArea !== undefined) values.business_area = patch.businessArea;
    if (patch.floor !== undefined) values.floor = patch.floor;
    if (patch.shopNo !== undefined) values.shop_no = patch.shopNo;
    if (patch.avgPriceFen !== undefined) values.avg_price_fen = patch.avgPriceFen;
    if (patch.acceptsAlipay !== undefined) values.accepts_alipay = patch.acceptsAlipay;
    if (patch.acceptsWechat !== undefined) values.accepts_wechat = patch.acceptsWechat;
    if (patch.acceptsCash !== undefined) values.accepts_cash = patch.acceptsCash;
    if (patch.acceptsCard !== undefined) values.accepts_card = patch.acceptsCard;
    if (patch.invoiceSupported !== undefined) values.invoice_supported = patch.invoiceSupported;
    if (patch.reservationSupported !== undefined) values.reservation_supported = patch.reservationSupported;
    if (patch.introZh !== undefined) values.intro_zh = patch.introZh;
    if (patch.introRu !== undefined) values.intro_ru = patch.introRu;
    if (patch.introKk !== undefined) values.intro_kk = patch.introKk;
    if (patch.confidence !== undefined) values.confidence = patch.confidence;
    const row = await this.db
      .updateTable('merchants')
      .set(values)
      .where('id', '=', id)
      .where(sql<boolean>`floor(extract(epoch from "merchants"."updated_at") * 1000) = ${expectedVersion}`)
      .returningAll()
      .executeTakeFirst();
    return row ? mapMerchant(row) : null;
  }

  /** 整表替换某商家的按周营业时间（先删后插，单事务内完成）。 */
  async replaceBusinessHours(
    merchantId: string,
    hours: Array<{ weekday: number; isClosed: boolean; openTime: string | null; closeTime: string | null }>,
  ): Promise<void> {
    await sql`delete from merchant_business_hours where merchant_id = ${merchantId}`.execute(this.db);
    for (const item of hours) {
      await sql`
        insert into merchant_business_hours (merchant_id, weekday, open_time, close_time, is_closed)
        values (${merchantId}, ${item.weekday}, ${item.openTime}, ${item.closeTime}, ${item.isClosed})
      `.execute(this.db);
    }
  }

  /** 整表替换某商家的设施标签。 */
  async replaceFacilities(merchantId: string, codes: string[]): Promise<void> {
    await sql`delete from merchant_facility_links where merchant_id = ${merchantId}`.execute(this.db);
    for (const code of codes) {
      await sql`
        insert into merchant_facility_links (merchant_id, facility_code)
        values (${merchantId}, ${code})
        on conflict do nothing
      `.execute(this.db);
    }
  }

  // ── 子资源增删（媒体 / 证照 / 团购券 / 推荐项） ─────────────────────────
  async createMedia(
    merchantId: string,
    input: {
      kind: string;
      url: string;
      captionZh?: string | null;
      licenseType: string;
      licenseRef?: string | null;
      attribution?: string | null;
      sortOrder?: number | null;
    },
  ): Promise<string> {
    const result = await sql<{ id: string }>`
      insert into merchant_media (merchant_id, kind, url, caption_zh, license_type, license_ref, attribution, sort_order)
      values (${merchantId}, ${input.kind}, ${input.url}, ${input.captionZh ?? null}, ${input.licenseType},
              ${input.licenseRef ?? null}, ${input.attribution ?? null}, ${input.sortOrder ?? 0})
      returning id
    `.execute(this.db);
    const inserted = result.rows[0];
    if (!inserted) throw new Error('insert failed');
    return inserted.id;
  }

  /** P1-02：更新媒体排序/类型/说明（封面与相册排序）。 */
  async updateMedia(
    merchantId: string,
    mediaId: string,
    patch: { kind?: string; sortOrder?: number | null; captionZh?: string | null },
  ): Promise<boolean> {
    const result = await sql<{ id: string }>`
      update merchant_media
      set kind = coalesce(${patch.kind ?? null}, kind),
          sort_order = coalesce(${patch.sortOrder ?? null}, sort_order),
          caption_zh = coalesce(${patch.captionZh ?? null}, caption_zh)
      where id = ${mediaId} and merchant_id = ${merchantId}
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  /** P1-01：特殊营业日列表（按日期升序）。 */
  async listSpecialHours(merchantId: string): Promise<Array<{
    id: string;
    onDate: string;
    isClosed: boolean;
    openTime: string | null;
    closeTime: string | null;
    note: string | null;
  }>> {
    const rows = await sql<{
      id: string;
      on_date: Date | string;
      is_closed: boolean;
      open_time: string | null;
      close_time: string | null;
      note: string | null;
    }>`
      select id, on_date, is_closed, open_time, close_time, note
      from merchant_special_hours
      where merchant_id = ${merchantId}
      order by on_date
    `.execute(this.db);
    return rows.rows.map((row) => ({
      id: row.id,
      onDate: typeof row.on_date === 'string' ? row.on_date.slice(0, 10) : row.on_date.toISOString().slice(0, 10),
      isClosed: row.is_closed,
      openTime: row.open_time ? String(row.open_time).slice(0, 5) : null,
      closeTime: row.close_time ? String(row.close_time).slice(0, 5) : null,
      note: row.note,
    }));
  }

  /** P1-01：按日期 upsert 特殊营业日（同日期唯一）。 */
  async upsertSpecialHour(
    merchantId: string,
    input: { date: string; isClosed: boolean; openTime?: string | null; closeTime?: string | null; note?: string | null },
  ): Promise<string> {
    const result = await sql<{ id: string }>`
      insert into merchant_special_hours (merchant_id, on_date, is_closed, open_time, close_time, note)
      values (${merchantId}, ${input.date}::date, ${input.isClosed},
              ${input.openTime ?? null}::time, ${input.closeTime ?? null}::time, ${input.note ?? null})
      on conflict (merchant_id, on_date) do update
        set is_closed = excluded.is_closed,
            open_time = excluded.open_time,
            close_time = excluded.close_time,
            note = excluded.note
      returning id
    `.execute(this.db);
    const row = result.rows[0];
    if (!row) throw new Error('special hour upsert failed');
    return row.id;
  }

  /** P1-01：删除特殊营业日（只删本商家的行）。 */
  async deleteSpecialHour(merchantId: string, id: string): Promise<boolean> {
    const result = await sql<{ id: string }>`
      delete from merchant_special_hours where id = ${id} and merchant_id = ${merchantId} returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async deleteMedia(merchantId: string, mediaId: string): Promise<boolean> {
    const result = await sql`delete from merchant_media where id = ${mediaId} and merchant_id = ${merchantId}`.execute(this.db);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async createLicense(
    merchantId: string,
    input: {
      licenseType: string;
      licenseNo?: string | null;
      issuedBy?: string | null;
      validFrom?: string | null;
      validTo?: string | null;
      fileUrl?: string | null;
      status?: string | null;
    },
  ): Promise<string> {
    const result = await sql<{ id: string }>`
      insert into merchant_licenses (merchant_id, license_type, license_no, issued_by, valid_from, valid_to, file_url, status)
      values (${merchantId}, ${input.licenseType}, ${input.licenseNo ?? null}, ${input.issuedBy ?? null},
              ${input.validFrom ?? null}, ${input.validTo ?? null}, ${input.fileUrl ?? null}, ${input.status ?? 'pending'})
      returning id
    `.execute(this.db);
    const inserted = result.rows[0];
    if (!inserted) throw new Error('insert failed');
    return inserted.id;
  }

  async deleteLicense(merchantId: string, licenseId: string): Promise<boolean> {
    const result = await sql`delete from merchant_licenses where id = ${licenseId} and merchant_id = ${merchantId}`.execute(this.db);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async createDeal(
    merchantId: string,
    input: {
      titleZh: string;
      titleRu?: string | null;
      titleKk?: string | null;
      priceFen: number;
      originalPriceFen?: number | null;
      validFrom?: string | null;
      validTo?: string | null;
      terms?: string | null;
      status?: string | null;
    },
  ): Promise<string> {
    const result = await sql<{ id: string }>`
      insert into merchant_deals (merchant_id, title_zh, title_ru, title_kk, price_fen, original_price_fen, valid_from, valid_to, terms, status)
      values (${merchantId}, ${input.titleZh}, ${input.titleRu ?? null}, ${input.titleKk ?? null}, ${input.priceFen},
              ${input.originalPriceFen ?? null}, ${input.validFrom ?? null}, ${input.validTo ?? null},
              ${input.terms ?? null}, ${input.status ?? 'draft'})
      returning id
    `.execute(this.db);
    const inserted = result.rows[0];
    if (!inserted) throw new Error('insert failed');
    return inserted.id;
  }

  async deleteDeal(merchantId: string, dealId: string): Promise<boolean> {
    const result = await sql`delete from merchant_deals where id = ${dealId} and merchant_id = ${merchantId}`.execute(this.db);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async createHighlight(
    merchantId: string,
    input: {
      kind: string;
      nameZh: string;
      nameRu?: string | null;
      nameKk?: string | null;
      priceFen?: number | null;
      sortOrder?: number | null;
    },
  ): Promise<string> {
    const result = await sql<{ id: string }>`
      insert into merchant_highlights (merchant_id, kind, name_zh, name_ru, name_kk, price_fen, sort_order)
      values (${merchantId}, ${input.kind}, ${input.nameZh}, ${input.nameRu ?? null}, ${input.nameKk ?? null},
              ${input.priceFen ?? null}, ${input.sortOrder ?? 0})
      returning id
    `.execute(this.db);
    const inserted = result.rows[0];
    if (!inserted) throw new Error('insert failed');
    return inserted.id;
  }

  async deleteHighlight(merchantId: string, highlightId: string): Promise<boolean> {
    const result = await sql`delete from merchant_highlights where id = ${highlightId} and merchant_id = ${merchantId}`.execute(this.db);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async archive(id: string, at: Date): Promise<MerchantRecord | null> {
    const row = await this.db
      .updateTable('merchants')
      .set({ status: 'archived', updated_at: at })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? mapMerchant(row) : null;
  }

  async listTranslations(merchantId: string): Promise<MerchantTranslation[]> {
    const rows = await this.db
      .selectFrom('merchant_translations')
      .selectAll()
      .where('merchant_id', '=', merchantId)
      .orderBy('locale')
      .execute();
    return rows.map((row) => ({
      locale: row.locale,
      displayName: row.display_name,
      summary: row.summary,
      addressText: row.address_text,
      notices: row.notices,
    }));
  }

  /** P2-2：批量取多商家翻译，单条 SQL 消除列表 N+1。 */
  async listTranslationsFor(merchantIds: string[]): Promise<Map<string, MerchantTranslation[]>> {
    const grouped = new Map<string, MerchantTranslation[]>();
    if (merchantIds.length === 0) return grouped;
    const rows = await this.db
      .selectFrom('merchant_translations')
      .selectAll()
      .where('merchant_id', 'in', merchantIds)
      .orderBy('locale')
      .execute();
    for (const row of rows) {
      const list = grouped.get(row.merchant_id) ?? [];
      list.push({
        locale: row.locale,
        displayName: row.display_name,
        summary: row.summary,
        addressText: row.address_text,
        notices: row.notices,
      });
      grouped.set(row.merchant_id, list);
    }
    return grouped;
  }

  async upsertTranslations(merchantId: string, translations: MerchantTranslation[]): Promise<void> {
    for (const translation of translations) {
      await this.db
        .insertInto('merchant_translations')
        .values({
          merchant_id: merchantId,
          locale: translation.locale,
          display_name: translation.displayName,
          summary: translation.summary,
          address_text: translation.addressText,
          notices: translation.notices,
        })
        .onConflict((oc) =>
          oc.columns(['merchant_id', 'locale']).doUpdateSet({
            display_name: translation.displayName,
            summary: translation.summary,
            address_text: translation.addressText,
            notices: translation.notices,
          }),
        )
        .execute();
    }
  }
}

function mapOffering(row: {
  id: string;
  merchant_id: string;
  offering_type: OfferingType;
  name_zh: string;
  price_fen: string | null;
  attributes: unknown;
  status: RecordStatus;
  sort_order: number;
  menu_category_id: string | null;
  created_at: Date;
  updated_at: Date;
}, translations: OfferingTranslation[]): OfferingRecord {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    offeringType: row.offering_type,
    nameZh: row.name_zh,
    priceFen: row.price_fen === null ? null : Number(row.price_fen),
    attributes: toJsonObject(row.attributes),
    status: row.status,
    sortOrder: row.sort_order,
    menuCategoryId: row.menu_category_id,
    version: versionOf(row.updated_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    translations,
  };
}

/** merchant_offerings 仓储（含三语内容）。 */
export class KyselyOfferingRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  private async translationsFor(offeringIds: string[]): Promise<Map<string, OfferingTranslation[]>> {
    const grouped = new Map<string, OfferingTranslation[]>();
    if (offeringIds.length === 0) return grouped;
    const rows = await this.db
      .selectFrom('merchant_offering_translations')
      .selectAll()
      .where('offering_id', 'in', offeringIds)
      .orderBy('locale')
      .execute();
    for (const row of rows) {
      const list = grouped.get(row.offering_id) ?? [];
      list.push({ locale: row.locale, name: row.name, description: row.description });
      grouped.set(row.offering_id, list);
    }
    return grouped;
  }

  async listByMerchant(merchantId: string, options?: { status?: RecordStatus }): Promise<OfferingRecord[]> {
    const status = options?.status;
    let query = this.db.selectFrom('merchant_offerings').selectAll().where('merchant_id', '=', merchantId);
    if (status !== undefined) query = query.where('status', '=', status);
    const rows = await query.orderBy('sort_order').orderBy('created_at').execute();
    const grouped = await this.translationsFor(rows.map((row) => row.id));
    return rows.map((row) => mapOffering(row, grouped.get(row.id) ?? []));
  }

  async findById(id: string): Promise<OfferingRecord | null> {
    const row = await this.db.selectFrom('merchant_offerings').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) return null;
    const grouped = await this.translationsFor([row.id]);
    return mapOffering(row, grouped.get(row.id) ?? []);
  }

  async create(input: OfferingCreateInput): Promise<OfferingRecord> {
    const at = new Date();
    const row = await this.db
      .insertInto('merchant_offerings')
      .values({
        merchant_id: input.merchantId,
        offering_type: input.offeringType,
        name_zh: input.nameZh,
        price_fen: input.priceFen ?? null,
        attributes: input.attributes ?? {},
        status: input.status ?? 'active',
        sort_order: input.sortOrder ?? 0,
        menu_category_id: input.menuCategoryId ?? null,
        updated_at: at,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.upsertTranslations(row.id, input.translations);
    const grouped = await this.translationsFor([row.id]);
    return mapOffering(row, grouped.get(row.id) ?? []);
  }

  async updateOptimistic(
    id: string,
    expectedVersion: number | null,
    patch: OfferingPatchInput,
    at: Date,
  ): Promise<OfferingRecord | null> {
    const values: Updateable<MerchantOfferingsTable> = { updated_at: at };
    if (patch.offeringType !== undefined) values.offering_type = patch.offeringType;
    if (patch.nameZh !== undefined) values.name_zh = patch.nameZh;
    if (patch.priceFen !== undefined) values.price_fen = patch.priceFen;
    if (patch.attributes !== undefined) values.attributes = patch.attributes;
    if (patch.status !== undefined) values.status = patch.status;
    if (patch.sortOrder !== undefined) values.sort_order = patch.sortOrder;
    if (patch.menuCategoryId !== undefined) values.menu_category_id = patch.menuCategoryId;

    let query = this.db.updateTable('merchant_offerings').set(values).where('id', '=', id);
    if (expectedVersion !== null) {
      query = query.where(
        sql<boolean>`floor(extract(epoch from "merchant_offerings"."updated_at") * 1000) = ${expectedVersion}`,
      );
    }
    const row = await query.returningAll().executeTakeFirst();
    if (!row) return null;
    if (patch.translations && patch.translations.length > 0) {
      await this.upsertTranslations(id, patch.translations);
    }
    const grouped = await this.translationsFor([id]);
    return mapOffering(row, grouped.get(id) ?? []);
  }

  async upsertTranslations(offeringId: string, translations: OfferingTranslation[]): Promise<void> {
    for (const translation of translations) {
      await this.db
        .insertInto('merchant_offering_translations')
        .values({
          offering_id: offeringId,
          locale: translation.locale,
          name: translation.name,
          description: translation.description,
        })
        .onConflict((oc) =>
          oc.columns(['offering_id', 'locale']).doUpdateSet({
            name: translation.name,
            description: translation.description,
          }),
        )
        .execute();
    }
  }
}

function mapSubscription(row: {
  id: string;
  merchant_id: string;
  plan_code: SubscriptionPlanCode;
  starts_at: Date | string;
  ends_at: Date | string;
  amount_fen: string;
  status: SubscriptionStatus;
  created_at: Date;
}): SubscriptionRecord {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    planCode: row.plan_code,
    startsAt: toDate(row.starts_at) ?? new Date(row.starts_at),
    endsAt: toDate(row.ends_at) ?? new Date(row.ends_at),
    amountFen: Number(row.amount_fen),
    status: row.status,
    createdAt: row.created_at,
  };
}

/** merchant_subscriptions 仓储。 */
export class KyselySubscriptionRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async findActive(merchantId: string, at: Date): Promise<SubscriptionRecord | null> {
    const row = await this.db
      .selectFrom('merchant_subscriptions')
      .selectAll()
      .where('merchant_id', '=', merchantId)
      .where('status', '=', 'active')
      .where('starts_at', '<=', at)
      .where('ends_at', '>', at)
      .orderBy('ends_at', 'desc')
      .executeTakeFirst();
    return row ? mapSubscription(row) : null;
  }

  async listByMerchant(merchantId: string): Promise<SubscriptionRecord[]> {
    const rows = await this.db
      .selectFrom('merchant_subscriptions')
      .selectAll()
      .where('merchant_id', '=', merchantId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map(mapSubscription);
  }

  async create(input: SubscriptionCreateInput): Promise<SubscriptionRecord> {
    const row = await this.db
      .insertInto('merchant_subscriptions')
      .values({
        merchant_id: input.merchantId,
        plan_code: input.planCode,
        starts_at: input.startsAt,
        ends_at: input.endsAt,
        amount_fen: input.amountFen,
        status: input.status,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapSubscription(row);
  }

  async updateStatus(id: string, status: SubscriptionStatus): Promise<SubscriptionRecord | null> {
    const row = await this.db
      .updateTable('merchant_subscriptions')
      .set({ status })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? mapSubscription(row) : null;
  }
}

function mapMenuCategory(row: {
  id: string;
  merchant_id: string;
  name_zh: string;
  sort_order: number;
  status: RecordStatus;
  created_at: Date;
  updated_at: Date;
}): MenuCategoryRecord {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    nameZh: row.name_zh,
    sortOrder: row.sort_order,
    status: row.status,
    version: versionOf(row.updated_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** C1：商家菜单/服务分类仓储（按商家隔离；软删除用 status=archived）。 */
export class KyselyMenuCategoryRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async listByMerchant(
    merchantId: string,
    options?: { includeArchived?: boolean },
  ): Promise<MenuCategoryRecord[]> {
    let query = this.db
      .selectFrom('merchant_menu_categories')
      .selectAll()
      .where('merchant_id', '=', merchantId);
    if (options?.includeArchived !== true) query = query.where('status', '<>', 'archived');
    const rows = await query.orderBy('sort_order').orderBy('created_at').execute();
    return rows.map(mapMenuCategory);
  }

  async findById(id: string): Promise<MenuCategoryRecord | null> {
    const row = await this.db
      .selectFrom('merchant_menu_categories')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? mapMenuCategory(row) : null;
  }

  async create(input: { merchantId: string; nameZh: string; sortOrder?: number }): Promise<MenuCategoryRecord> {
    const row = await this.db
      .insertInto('merchant_menu_categories')
      .values({
        merchant_id: input.merchantId,
        name_zh: input.nameZh,
        sort_order: input.sortOrder ?? 0,
        updated_at: new Date(),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapMenuCategory(row);
  }

  async update(
    id: string,
    patch: { nameZh?: string; sortOrder?: number; status?: RecordStatus },
    at: Date,
  ): Promise<MenuCategoryRecord | null> {
    const values: Updateable<MerchantMenuCategoriesTable> = { updated_at: at };
    if (patch.nameZh !== undefined) values.name_zh = patch.nameZh;
    if (patch.sortOrder !== undefined) values.sort_order = patch.sortOrder;
    if (patch.status !== undefined) values.status = patch.status;
    const row = await this.db
      .updateTable('merchant_menu_categories')
      .set(values)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? mapMenuCategory(row) : null;
  }
}

