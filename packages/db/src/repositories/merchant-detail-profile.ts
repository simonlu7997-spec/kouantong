/**
 * @ktt/db / repositories / merchant-detail-profile —— 商户详情档案（ARCH_SPEC-detail-pages-v1 §2.2）。
 *
 * 只承载详情页专用的硬条件与三语文案，不重复 merchants 主表字段。
 * 读模型同时返回三语翻译行，由路由按请求 locale 投影并标记回退状态。
 */
import { toDate } from '../records.ts';
import type { DbExecutor } from './staff.ts';

export type HalalLevel = 'certified' | 'self_declared' | 'pending' | 'non_halal';
export type CapabilityState = 'yes' | 'no' | 'partial' | 'unknown';

export interface MerchantDetailProfileTranslation {
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  translatedName: string | null;
  routeHint: string | null;
  checkoutDisclosure: string | null;
}

export interface MerchantDetailProfileRecord {
  merchantId: string;
  halalLevel: HalalLevel;
  halalEvidenceRef: string | null;
  largeTableCapacity: number | null;
  russianMenuState: CapabilityState;
  cardPaymentState: CapabilityState;
  originDriveMinutes: number | null;
  checkoutMode: 'pay_merchant' | 'unknown';
  metricsVerifiedAt: Date | null;
  updatedAt: Date | null;
  translations: MerchantDetailProfileTranslation[];
}

function mapRow(row: Record<string, unknown>): Omit<MerchantDetailProfileRecord, 'translations'> {
  const capacity = row.large_table_capacity;
  const drive = row.origin_drive_minutes;
  return {
    merchantId: String(row.merchant_id),
    halalLevel: row.halal_level as HalalLevel,
    halalEvidenceRef: row.halal_evidence_ref ? String(row.halal_evidence_ref) : null,
    largeTableCapacity: capacity === null || capacity === undefined ? null : Number(capacity),
    russianMenuState: row.russian_menu_state as CapabilityState,
    cardPaymentState: row.card_payment_state as CapabilityState,
    originDriveMinutes: drive === null || drive === undefined ? null : Number(drive),
    checkoutMode: row.checkout_mode as 'pay_merchant' | 'unknown',
    metricsVerifiedAt: toDate(row.metrics_verified_at as Date | null),
    updatedAt: toDate(row.updated_at as Date | null),
  };
}


export interface MerchantReviewItem {
  reviewId: string;
  rating: number;
  content: string;
  originalLocale: string;
  tags: string[];
  visitEvidenceType: string | null;
  aiTranslationStatus: string;
  createdAt: Date;
}

export interface MerchantReviewPage {
  items: MerchantReviewItem[];
  nextCursor: string | null;
}

export interface ConsultationLeadInput {
  merchantId: string;
  visitorId: string | null;
  headcount: number;
  budgetFen: number | null;
  preferenceTags: string[];
  /** 已加密的联系方式；明文永不进入仓储层。 */
  contactPhoneCiphertext: Buffer | null;
  note: string | null;
  expiresAt: Date;
}

export interface ConsultationLeadCreated {
  leadId: string;
  status: 'new';
  expiresAt: Date;
}

export class KyselyMerchantDetailProfileRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  /** 详情读模型：档案 + 三语翻译；无档案时返回 null，由路由降级为空态。 */
  async get(merchantId: string): Promise<MerchantDetailProfileRecord | null> {
    const row = await this.db
      .selectFrom('merchant_detail_profiles')
      .selectAll()
      .where('merchant_id', '=', merchantId)
      .executeTakeFirst();
    if (!row) return null;

    const translations = await this.db
      .selectFrom('merchant_detail_profile_translations')
      .selectAll()
      .where('merchant_id', '=', merchantId)
      .execute();

    return {
      ...mapRow(row as unknown as Record<string, unknown>),
      translations: translations.map((entry) => ({
        locale: entry.locale as MerchantDetailProfileTranslation['locale'],
        translatedName: entry.translated_name ?? null,
        routeHint: entry.route_hint ?? null,
        checkoutDisclosure: entry.checkout_disclosure ?? null,
      })),
    };
  }

  /**
   * 商户司机评价（只读）。
   * 只返回 published；无评价返回空列表，不构造评分。
   * 原文与译文分离：译文缺失时 translationStatus 由路由标记，仓储层不猜测。
   */
  async listReviews(input: {
    merchantId: string;
    cursor?: string | null;
    limit: number;
  }): Promise<MerchantReviewPage> {
    let query = this.db
      .selectFrom('merchant_reviews')
      .select([
        'id',
        'rating',
        'content',
        'tags',
        'original_locale',
        'visit_evidence_type',
        'ai_translation_status',
        'created_at',
      ])
      .where('merchant_id', '=', input.merchantId)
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
        originalLocale: String(row.original_locale ?? 'zh-CN'),
        tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
        visitEvidenceType: row.visit_evidence_type ? String(row.visit_evidence_type) : null,
        aiTranslationStatus: String(row.ai_translation_status ?? 'none'),
        createdAt: toDate(row.created_at as Date) ?? new Date(),
      })),
      nextCursor:
        rows.length > input.limit && page.length > 0
          ? (toDate(page[page.length - 1]!.created_at as Date) ?? new Date()).toISOString()
          : null,
    };
  }

  /** 商户咨询留资；只建线索，不生成订单、不收款。 */
  async createConsultationLead(input: ConsultationLeadInput): Promise<ConsultationLeadCreated> {
    const row = await this.db
      .insertInto('merchant_consultation_leads')
      .values({
        merchant_id: input.merchantId,
        visitor_id: input.visitorId,
        headcount: input.headcount,
        budget_fen: input.budgetFen,
        preference_tags: input.preferenceTags,
        contact_phone_ciphertext: input.contactPhoneCiphertext,
        note: input.note,
        expires_at: input.expiresAt,
      } as never)
      .returning(['id', 'status', 'expires_at'])
      .executeTakeFirstOrThrow();
    return {
      leadId: String(row.id),
      status: 'new',
      expiresAt: toDate(row.expires_at as Date) ?? input.expiresAt,
    };
  }

  /** 后台写入：主表 upsert + 三语翻译逐行 upsert。只落业务字段，不落证件内容。 */
  async upsert(input: {
    merchantId: string;
    updatedBy: string | null;
    halalLevel?: HalalLevel;
    halalEvidenceRef?: string | null;
    largeTableCapacity?: number | null;
    russianMenuState?: CapabilityState;
    cardPaymentState?: CapabilityState;
    originDriveMinutes?: number | null;
    metricsVerifiedAt?: Date | null;
    translations?: Array<{
      locale: MerchantDetailProfileTranslation['locale'];
      translatedName?: string | null;
      routeHint?: string | null;
      checkoutDisclosure?: string | null;
    }>;
  }): Promise<MerchantDetailProfileRecord> {
    const patch = {
      ...(input.halalLevel !== undefined ? { halal_level: input.halalLevel } : {}),
      ...(input.halalEvidenceRef !== undefined ? { halal_evidence_ref: input.halalEvidenceRef } : {}),
      ...(input.largeTableCapacity !== undefined ? { large_table_capacity: input.largeTableCapacity } : {}),
      ...(input.russianMenuState !== undefined ? { russian_menu_state: input.russianMenuState } : {}),
      ...(input.cardPaymentState !== undefined ? { card_payment_state: input.cardPaymentState } : {}),
      ...(input.originDriveMinutes !== undefined ? { origin_drive_minutes: input.originDriveMinutes } : {}),
      ...(input.metricsVerifiedAt !== undefined ? { metrics_verified_at: input.metricsVerifiedAt } : {}),
      updated_by: input.updatedBy,
      updated_at: new Date(),
    };

    await this.db
      .insertInto('merchant_detail_profiles')
      .values({ merchant_id: input.merchantId, ...patch } as never)
      .onConflict((oc) => oc.column('merchant_id').doUpdateSet(patch as never))
      .execute();

    for (const entry of input.translations ?? []) {
      const translationPatch = {
        ...(entry.translatedName !== undefined ? { translated_name: entry.translatedName } : {}),
        ...(entry.routeHint !== undefined ? { route_hint: entry.routeHint } : {}),
        ...(entry.checkoutDisclosure !== undefined
          ? { checkout_disclosure: entry.checkoutDisclosure }
          : {}),
      };
      await this.db
        .insertInto('merchant_detail_profile_translations')
        .values({ merchant_id: input.merchantId, locale: entry.locale, ...translationPatch } as never)
        .onConflict((oc) => oc.columns(['merchant_id', 'locale']).doUpdateSet(translationPatch as never))
        .execute();
    }

    const result = await this.get(input.merchantId);
    if (!result) throw new Error('详情档案写入后读取失败');
    return result;
  }
}
