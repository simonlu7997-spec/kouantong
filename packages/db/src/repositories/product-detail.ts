/**
 * @ktt/db / repositories / product-detail —— 代搜商品详情读模型（ARCH_SPEC-detail-pages-v1 §2.4）。
 *
 * 只读聚合：商品主表 + 报价快照 + 三语译文 + SKU + 参数 + 风险披露。
 * 不返回来源平台的购买链接参数；金额以分整数返回（库内 bigint 为字符串）。
 */
import type { DbExecutor } from './staff.ts';

export type AppLocaleCode = 'zh-CN' | 'ru-RU' | 'kk-KZ';

export interface ProductDetailTranslation {
  locale: AppLocaleCode;
  translatedTitle: string | null;
  recommendationReason: string | null;
  deliveryNote: string | null;
  translationStatus: 'human' | 'machine_draft' | 'fallback_zh';
}

export interface ProductSkuRecord {
  skuId: string;
  sourceSkuRef: string;
  priceFen: number;
  stockState: 'available' | 'low' | 'unavailable' | 'unknown';
  sortOrder: number;
  labels: Array<{ locale: AppLocaleCode; label: string; plainHint: string | null }>;
}

export interface ProductAttributeRecord {
  attributeId: string;
  attributeCode: string;
  sortOrder: number;
  values: Array<{ locale: AppLocaleCode; name: string; value: string; unit: string | null }>;
}

export interface ProductDisclosureRecord {
  disclosureId: string;
  disclosureCode: string;
  requiredAck: boolean;
  sortOrder: number;
  texts: Array<{ locale: AppLocaleCode; text: string }>;
}

export interface ProductDetailRecord {
  productId: string;
  sourcePlatform: string;
  sourceProductId: string;
  /** 官方源链接（目录商品 fallback 详情用）。 */
  sourceUrl: string;
  titleZh: string;
  imageUrl: string | null;
  /** 商品图集（来自 products.attributes.gallery，用于详情页轮播）。 */
  galleryUrls: string[];
  sellerName: string | null;
  minPriceFen: number | null;
  maxPriceFen: number | null;
  profile: {
    sourceItemRef: string;
    sourceAuthorizationStatus: 'authorized' | 'pending' | 'revoked';
    sales30d: number | null;
    quoteGeneratedAt: Date | null;
    quoteExpiresAt: Date;
    freightFen: number;
    serviceFeeFen: number;
    deliveryDaysMin: number | null;
    deliveryDaysMax: number | null;
    deliveryPointType: 'hotel_frontdesk' | 'cooperation_zone_point' | 'unknown';
  } | null;
  translations: ProductDetailTranslation[];
  skus: ProductSkuRecord[];
  attributes: ProductAttributeRecord[];
  /** products.attributes 原始 JSON（图集、评价数、好评率、品牌等同步字段）。 */
  catalogAttributes: Record<string, unknown>;
  /** 商品级三语文案（product_translations）：标题翻译等。 */
  titleTranslations: Array<{ locale: 'zh-CN' | 'ru-RU' | 'kk-KZ'; title: string; translationModel: string | null }>;
  disclosures: ProductDisclosureRecord[];
}

function toFen(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return Number(value);
}

export class KyselyProductDetailRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  /** 后台写入商品详情档案：主档 upsert，子表整组替换（管理员编辑语义）。 */
  async upsertDetail(input: {
    productId: string;
    sourceItemRef?: string;
    sourceAuthorizationStatus?: 'authorized' | 'pending' | 'revoked';
    sales30d?: number | null;
    quoteExpiresAt?: Date;
    freightFen?: number;
    serviceFeeFen?: number;
    deliveryDaysMin?: number | null;
    deliveryDaysMax?: number | null;
    deliveryPointType?: 'hotel_frontdesk' | 'cooperation_zone_point' | 'unknown';
    translations?: Array<{
      locale: AppLocaleCode;
      translatedTitle?: string | null;
      recommendationReason?: string | null;
      deliveryNote?: string | null;
      translationStatus?: 'human' | 'machine_draft' | 'fallback_zh';
    }>;
    skus?: Array<{
      sourceSkuRef: string;
      priceFen: number;
      stockState: 'available' | 'low' | 'unavailable' | 'unknown';
      sortOrder?: number;
      translations?: Array<{ locale: AppLocaleCode; label: string; plainHint?: string | null }>;
    }>;
    attributes?: Array<{
      attributeCode: string;
      sortOrder?: number;
      values: Array<{ locale: AppLocaleCode; name: string; value: string; unit?: string | null }>;
    }>;
    disclosures?: Array<{
      disclosureCode: string;
      requiredAck: boolean;
      sortOrder?: number;
      texts: Array<{ locale: AppLocaleCode; text: string }>;
    }>;
    updatedBy: string | null;
  }): Promise<ProductDetailRecord | null> {
    const profilePatch = {
      ...(input.sourceItemRef !== undefined ? { source_item_ref: input.sourceItemRef } : {}),
      ...(input.sourceAuthorizationStatus !== undefined
        ? { source_authorization_status: input.sourceAuthorizationStatus }
        : {}),
      ...(input.sales30d !== undefined ? { sales_30d: input.sales30d } : {}),
      ...(input.quoteExpiresAt !== undefined ? { quote_expires_at: input.quoteExpiresAt } : {}),
      ...(input.freightFen !== undefined ? { freight_fen: String(input.freightFen) } : {}),
      ...(input.serviceFeeFen !== undefined ? { service_fee_fen: String(input.serviceFeeFen) } : {}),
      ...(input.deliveryDaysMin !== undefined ? { delivery_days_min: input.deliveryDaysMin } : {}),
      ...(input.deliveryDaysMax !== undefined ? { delivery_days_max: input.deliveryDaysMax } : {}),
      ...(input.deliveryPointType !== undefined ? { delivery_point_type: input.deliveryPointType } : {}),
      updated_by: input.updatedBy,
      updated_at: new Date(),
    };
    await this.db
      .insertInto('product_detail_profiles')
      .values({
        product_id: input.productId,
        source_item_ref: input.sourceItemRef ?? input.productId,
        ...profilePatch,
      } as never)
      .onConflict((oc) => oc.column('product_id').doUpdateSet(profilePatch as never))
      .execute();

    for (const entry of input.translations ?? []) {
      const patch = {
        ...(entry.translatedTitle !== undefined ? { translated_title: entry.translatedTitle } : {}),
        ...(entry.recommendationReason !== undefined
          ? { recommendation_reason: entry.recommendationReason }
          : {}),
        ...(entry.deliveryNote !== undefined ? { delivery_note: entry.deliveryNote } : {}),
        ...(entry.translationStatus !== undefined ? { translation_status: entry.translationStatus } : {}),
      };
      await this.db
        .insertInto('product_detail_translations')
        .values({ product_id: input.productId, locale: entry.locale, ...patch } as never)
        .onConflict((oc) => oc.columns(['product_id', 'locale']).doUpdateSet(patch as never))
        .execute();
    }

    if (input.skus) {
      await this.db.deleteFrom('product_skus').where('product_id', '=', input.productId).execute();
      for (const [index, sku] of input.skus.entries()) {
        const inserted = await this.db
          .insertInto('product_skus')
          .values({
            product_id: input.productId,
            source_sku_ref: sku.sourceSkuRef,
            price_fen: String(sku.priceFen),
            stock_state: sku.stockState,
            sort_order: sku.sortOrder ?? index,
          } as never)
          .returning('id')
          .executeTakeFirstOrThrow();
        for (const translation of sku.translations ?? []) {
          await this.db
            .insertInto('product_sku_translations')
            .values({
              sku_id: inserted.id,
              locale: translation.locale,
              label: translation.label,
              plain_hint: translation.plainHint ?? null,
            } as never)
            .execute();
        }
      }
    }

    if (input.attributes) {
      await this.db.deleteFrom('product_attributes').where('product_id', '=', input.productId).execute();
      for (const [index, attribute] of input.attributes.entries()) {
        const inserted = await this.db
          .insertInto('product_attributes')
          .values({
            product_id: input.productId,
            attribute_code: attribute.attributeCode,
            sort_order: attribute.sortOrder ?? index,
          } as never)
          .returning('id')
          .executeTakeFirstOrThrow();
        for (const value of attribute.values) {
          await this.db
            .insertInto('product_attribute_translations')
            .values({
              attribute_id: inserted.id,
              locale: value.locale,
              name: value.name,
              value: value.value,
              unit: value.unit ?? null,
            } as never)
            .execute();
        }
      }
    }

    if (input.disclosures) {
      await this.db.deleteFrom('product_disclosures').where('product_id', '=', input.productId).execute();
      for (const [index, disclosure] of input.disclosures.entries()) {
        const inserted = await this.db
          .insertInto('product_disclosures')
          .values({
            product_id: input.productId,
            disclosure_code: disclosure.disclosureCode,
            required_ack: disclosure.requiredAck,
            sort_order: disclosure.sortOrder ?? index,
          } as never)
          .returning('id')
          .executeTakeFirstOrThrow();
        for (const text of disclosure.texts) {
          await this.db
            .insertInto('product_disclosure_translations')
            .values({ disclosure_id: inserted.id, locale: text.locale, text: text.text } as never)
            .execute();
        }
      }
    }

    return this.getDetail(input.productId);
  }

  /** 代搜留资：只建线索，不生成订单、不收款。 */
  async createSearchLead(input: {
    productId: string;
    visitorId: string | null;
    selectedSkuId: string | null;
    skuUncertain: boolean;
    budgetFen: number | null;
    deliveryPointType: 'hotel_frontdesk' | 'cooperation_zone_point' | 'unknown';
    hotelRef: string | null;
    /** 已加密的联系方式；明文永不进入仓储层。 */
    contactPhoneCiphertext: Buffer | null;
    note: string | null;
    expiresAt: Date;
  }): Promise<{ leadId: string; status: 'new'; expiresAt: Date }> {
    const row = await this.db
      .insertInto('product_search_leads')
      .values({
        product_id: input.productId,
        visitor_id: input.visitorId,
        selected_sku_id: input.selectedSkuId,
        sku_uncertain: input.skuUncertain,
        budget_fen: input.budgetFen === null ? null : String(input.budgetFen),
        delivery_point_type: input.deliveryPointType,
        hotel_ref: input.hotelRef,
        contact_phone_ciphertext: input.contactPhoneCiphertext,
        note: input.note,
        expires_at: input.expiresAt,
      } as never)
      .returning(['id', 'expires_at'])
      .executeTakeFirstOrThrow();
    return {
      leadId: String(row.id),
      status: 'new',
      expiresAt: row.expires_at as Date,
    };
  }

  /** 详情读模型；商品不存在返回 null，其余子表缺失返回空数组由路由降级。 */
  async getDetail(productId: string): Promise<ProductDetailRecord | null> {
    const product = await this.db
      .selectFrom('products')
      .selectAll()
      .where('id', '=', productId)
      .executeTakeFirst();
    if (!product) return null;

    const [profileRow, translations, skuRows, skuTranslations, attributeRows, attributeTranslations, disclosureRows, disclosureTranslations] =
      await Promise.all([
        this.db
          .selectFrom('product_detail_profiles')
          .selectAll()
          .where('product_id', '=', productId)
          .executeTakeFirst(),
        this.db
          .selectFrom('product_detail_translations')
          .selectAll()
          .where('product_id', '=', productId)
          .execute(),
        this.db
          .selectFrom('product_skus')
          .selectAll()
          .where('product_id', '=', productId)
          .orderBy('sort_order')
          .execute(),
        this.db
          .selectFrom('product_sku_translations')
          .selectAll()
          .where(
            'sku_id',
            'in',
            this.db.selectFrom('product_skus').select('id').where('product_id', '=', productId),
          )
          .execute(),
        this.db
          .selectFrom('product_attributes')
          .selectAll()
          .where('product_id', '=', productId)
          .orderBy('sort_order')
          .execute(),
        this.db
          .selectFrom('product_attribute_translations')
          .selectAll()
          .where(
            'attribute_id',
            'in',
            this.db.selectFrom('product_attributes').select('id').where('product_id', '=', productId),
          )
          .execute(),
        this.db
          .selectFrom('product_disclosures')
          .selectAll()
          .where('product_id', '=', productId)
          .orderBy('sort_order')
          .execute(),
        this.db
          .selectFrom('product_disclosure_translations')
          .selectAll()
          .where(
            'disclosure_id',
            'in',
            this.db
              .selectFrom('product_disclosures')
              .select('id')
              .where('product_id', '=', productId),
          )
          .execute(),
      ]);

    const skuLabelMap = new Map<string, ProductSkuRecord['labels']>();
    for (const row of skuTranslations) {
      const list = skuLabelMap.get(row.sku_id) ?? [];
      list.push({
        locale: row.locale as AppLocaleCode,
        label: row.label,
        plainHint: row.plain_hint ?? null,
      });
      skuLabelMap.set(row.sku_id, list);
    }

    const attributeValueMap = new Map<string, ProductAttributeRecord['values']>();
    for (const row of attributeTranslations) {
      const list = attributeValueMap.get(row.attribute_id) ?? [];
      list.push({
        locale: row.locale as AppLocaleCode,
        name: row.name,
        value: row.value,
        unit: row.unit ?? null,
      });
      attributeValueMap.set(row.attribute_id, list);
    }

    const disclosureTextMap = new Map<string, ProductDisclosureRecord['texts']>();
    for (const row of disclosureTranslations) {
      const list = disclosureTextMap.get(row.disclosure_id) ?? [];
      list.push({ locale: row.locale as AppLocaleCode, text: row.text });
      disclosureTextMap.set(row.disclosure_id, list);
    }

    const titleTranslationRows = await this.db
      .selectFrom('product_translations')
      .select(['locale', 'title', 'translation_model'])
      .where('product_id', '=', productId)
      .execute();

    return {
      productId: product.id,
      sourcePlatform: product.source_platform,
      sourceProductId: product.source_product_id,
      sourceUrl: product.source_url,
      titleZh: product.title_zh,
      imageUrl: product.image_url ?? null,
      galleryUrls: (() => {
        const raw = (product as Record<string, unknown>).attributes;
        if (raw === null || typeof raw !== 'object') return [];
        const gallery = (raw as Record<string, unknown>).gallery;
        if (!Array.isArray(gallery)) return [];
        return gallery.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, 8);
      })(),
      catalogAttributes: (() => {
        const raw = (product as Record<string, unknown>).attributes;
        return raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      })(),
      titleTranslations: titleTranslationRows.map((row) => ({
        locale: row.locale,
        title: row.title,
        translationModel: row.translation_model ?? null,
      })),
      sellerName: product.seller_name ?? null,
      minPriceFen: product.min_price_fen === null ? null : toFen(product.min_price_fen),
      maxPriceFen: product.max_price_fen === null ? null : toFen(product.max_price_fen),
      profile: profileRow
        ? {
            sourceItemRef: profileRow.source_item_ref,
            sourceAuthorizationStatus: profileRow.source_authorization_status,
            sales30d: profileRow.sales_30d ?? null,
            quoteGeneratedAt: profileRow.quote_generated_at ?? null,
            quoteExpiresAt: profileRow.quote_expires_at,
            freightFen: toFen(profileRow.freight_fen),
            serviceFeeFen: toFen(profileRow.service_fee_fen),
            deliveryDaysMin: profileRow.delivery_days_min ?? null,
            deliveryDaysMax: profileRow.delivery_days_max ?? null,
            deliveryPointType: profileRow.delivery_point_type,
          }
        : null,
      translations: translations.map((row) => ({
        locale: row.locale as AppLocaleCode,
        translatedTitle: row.translated_title ?? null,
        recommendationReason: row.recommendation_reason ?? null,
        deliveryNote: row.delivery_note ?? null,
        translationStatus: row.translation_status,
      })),
      skus: skuRows.map((row) => ({
        skuId: row.id,
        sourceSkuRef: row.source_sku_ref,
        priceFen: toFen(row.price_fen),
        stockState: row.stock_state,
        sortOrder: row.sort_order,
        labels: skuLabelMap.get(row.id) ?? [],
      })),
      attributes: attributeRows.map((row) => ({
        attributeId: row.id,
        attributeCode: row.attribute_code,
        sortOrder: row.sort_order,
        values: attributeValueMap.get(row.id) ?? [],
      })),
      disclosures: disclosureRows.map((row) => ({
        disclosureId: row.id,
        disclosureCode: row.disclosure_code,
        requiredAck: row.required_ack,
        sortOrder: row.sort_order,
        texts: disclosureTextMap.get(row.id) ?? [],
      })),
    };
  }
}
