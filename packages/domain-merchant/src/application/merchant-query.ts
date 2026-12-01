/**
 * @ktt/domain-merchant / application / merchant-query —— C 端商家检索与详情（ARCH_SPEC §7.3）
 * 只读投影：不锁库存，不写库。
 */
import { KttError } from '@ktt/contracts';
import { haversineMeters, pickTranslation } from '../domain/catalog.ts';
import type {
  Locale,
  MerchantCategory,
  MerchantRecord,
  MerchantRepositoryPort,
  MerchantTranslation,
  OfferingRecord,
  OfferingRepositoryPort,
  PriceBand,
  RecordStatus,
} from '../ports/index.ts';

export interface MerchantCard {
  merchantId: string;
  category: MerchantCategory;
  displayName: string;
  summary: string;
  addressText: string;
  longitude: number | null;
  latitude: number | null;
  priceBand: PriceBand | null;
  supportsKazakh: boolean;
  supportsRussian: boolean;
  halal: boolean;
  parkingTags: string[];
  featureTags: string[];
  openNow: boolean | null;
  distanceMeters: number | null;
  subscriptionPlan: string | null;
  // ── 重构 v2 §5.2：卡片增强 ──────────────────────────────
  categoryCode?: string | null;
  avgPriceFen?: number | null;
  coverUrl?: string | null;
  ratingAvg?: number | null;
  reviewCount?: number;
  distanceBasis?: 'user' | 'port' | 'unknown';
  primaryAction?: { kind: 'book' | 'search' | 'call' | 'navigate' | 'detail'; label: string };
}

/**
 * 运营后台列表卡片：在 C 端卡片基础上补状态与乐观锁版本。
 *
 * C 端卡片（MerchantCard）刻意不含 status —— 前台只该看到可见商家。
 * 但后台列表必须能判断「已归档 / 已停用」，编辑弹窗也要靠 status 与 version 预填；
 * 缺了它们会导致两个真实故障：
 *   1) 状态列恒显示「—」，归档后看不出变化；
 *   2) 编辑弹窗把状态默认为 active、版本默认为 1，
 *      保存时既会悄悄复活已归档商家，也会因版本不匹配撞乐观锁。
 */
export interface MerchantAdminCard extends MerchantCard {
  status: RecordStatus;
  verificationStatus: RecordStatus;
  version: number;
}

export interface MerchantOfferingView {
  offeringId: string;
  offeringType: OfferingRecord['offeringType'];
  name: string;
  description: string | null;
  priceFen: number | null;
  attributes: Record<string, unknown>;
  status: string;
  sortOrder: number;
}

export interface MerchantListQuery {
  category: MerchantCategory;
  locale: Locale;
  longitude?: number;
  latitude?: number;
  priceBand?: PriceBand;
  halal?: boolean;
  parkingTag?: string;
  openNow?: boolean;
  /** §4.4：可选商户名称/关键词（字面包含匹配）；缺省即保持既有全品类浏览。 */
  query?: string;
  cursor?: string | null;
  pageSize?: number;
}

export interface MerchantQueryDeps {
  merchants: MerchantRepositoryPort;
  offerings: OfferingRepositoryPort;
}

export class MerchantQueryService {
  readonly deps: MerchantQueryDeps;

  constructor(deps: MerchantQueryDeps) {
    this.deps = deps;
  }

  /**
   * GET /merchants。
   * P2-2：结构化过滤（价格带/清真/停车/营业中）下推 repository SQL 且在分页之前执行，
   * 因此每页都是过滤后的满页、nextCursor 语义正确；翻译用单条批量查询消除 N+1。
   */
  async list(input: MerchantListQuery): Promise<{ items: MerchantCard[]; nextCursor: string | null }> {
    const pageSize = Math.min(Math.max(input.pageSize ?? 20, 1), 100);
    const page = await this.deps.merchants.list({
      category: input.category,
      status: 'active',
      query: input.query,
      cursor: input.cursor ?? null,
      pageSize,
      priceBand: input.priceBand,
      halal: input.halal,
      parkingTag: input.parkingTag,
      openNow: input.openNow,
    });
    const translations = await this.deps.merchants.listTranslationsFor(page.items.map((m) => m.id));
    const cards = page.items.map((merchant) =>
      this.toCardWithTranslations(merchant, translations.get(merchant.id) ?? [], input),
    );
    return { items: cards, nextCursor: page.nextCursor };
  }

  /** GET /admin/merchants（跨商家，含非 active）。 */
  async listForAdmin(filter: {
    category?: MerchantCategory;
    categoryCode?: string;
    status?: RecordStatus;
    query?: string;
    cursor?: string | null;
    pageSize?: number;
  }): Promise<{ items: MerchantAdminCard[]; nextCursor: string | null }> {
    const page = await this.deps.merchants.list(filter);
    const translations = await this.deps.merchants.listTranslationsFor(page.items.map((m) => m.id));
    const items = page.items.map((merchant) => ({
      ...this.toCardWithTranslations(merchant, translations.get(merchant.id) ?? [], { locale: 'zh-CN' }),
      status: merchant.status,
      verificationStatus: merchant.verificationStatus,
      version: merchant.version,
    }));
    return { items, nextCursor: page.nextCursor };
  }

  /** GET /merchants/:id。 */
  async getDetail(input: { merchantId: string; locale: Locale }): Promise<{
    merchant: MerchantCard & { legalName: string; verificationStatus: RecordStatus };
    offerings: MerchantOfferingView[];
  }> {
    const merchant = await this.deps.merchants.findById(input.merchantId);
    if (!merchant || merchant.status === 'archived') throw new KttError('KTT_1003', '商家不存在');
    const [card, offerings] = await Promise.all([
      this.toCard(merchant, { locale: input.locale }),
      this.deps.offerings.listByMerchant(input.merchantId, { status: 'active' }),
    ]);
    return {
      merchant: { ...card, legalName: merchant.legalName, verificationStatus: merchant.verificationStatus },
      offerings: offerings.map((offering) => this.toOfferingView(offering, input.locale)),
    };
  }

  toOfferingView(offering: OfferingRecord, locale: Locale): MerchantOfferingView {
    const translation = pickTranslation(offering.translations, locale);
    return {
      offeringId: offering.id,
      offeringType: offering.offeringType,
      name: translation?.name ?? offering.nameZh,
      description: translation?.description ?? null,
      priceFen: offering.priceFen,
      attributes: offering.attributes,
      status: offering.status,
      sortOrder: offering.sortOrder,
    };
  }

  private async toCard(merchant: MerchantRecord, input: { locale: Locale; longitude?: number; latitude?: number }): Promise<MerchantCard> {
    const translations = await this.deps.merchants.listTranslations(merchant.id);
    return this.toCardWithTranslations(merchant, translations, input);
  }

  /** 用已批量取回的翻译构造卡片（避免逐商家查询）。 */
  private toCardWithTranslations(
    merchant: MerchantRecord,
    translations: MerchantTranslation[],
    input: { locale: Locale; longitude?: number; latitude?: number },
  ): MerchantCard {
    const translation = pickTranslation(translations, input.locale);
    const distanceMeters =
      input.longitude !== undefined &&
      input.latitude !== undefined &&
      merchant.longitude !== null &&
      merchant.latitude !== null
        ? haversineMeters(input.latitude, input.longitude, merchant.latitude, merchant.longitude)
        : null;
    return {
      merchantId: merchant.id,
      category: merchant.category,
      displayName: translation?.displayName ?? merchant.displayName,
      summary: translation?.summary ?? '',
      addressText: translation?.addressText ?? merchant.addressText,
      longitude: merchant.longitude,
      latitude: merchant.latitude,
      priceBand: merchant.priceBand,
      supportsKazakh: merchant.supportsKazakh,
      supportsRussian: merchant.supportsRussian,
      halal: merchant.halal,
      parkingTags: merchant.parkingTags,
      featureTags: merchant.featureTags,
      openNow: computeOpenNow(merchant.businessHours),
      distanceMeters,
      subscriptionPlan: null,
      // ── 重构 v2 §5.2：卡片增强字段 ──────────────────────────────
      categoryCode: merchant.categoryCode ?? null,
      avgPriceFen: merchant.avgPriceFen ?? null,
      distanceBasis:
        distanceMeters !== null ? 'user' : merchant.longitude !== null && merchant.latitude !== null ? 'port' : 'unknown',
      // 卡片增强字段：db 已从 merchant_media / merchant_rating_stats 取到，
      // 这里必须透出，否则 H5 详情页拿不到封面与评分（只有列表走 homeCardsFor 才补齐）。
      coverUrl: merchant.coverUrl ?? null,
      ratingAvg: merchant.ratingAvg ?? null,
      reviewCount: merchant.reviewCount ?? 0,
      primaryAction: primaryActionFor(merchant.category),
    };
  }
}

/** 主操作按钮（按旧枚举推导；label 为中文占位，H5 侧按 locale 覆盖）。 */
export function primaryActionFor(category: MerchantCategory): { kind: 'book' | 'search' | 'call' | 'navigate' | 'detail'; label: string } {
  if (category === 'hotel') return { kind: 'book', label: '预订' };
  if (category === 'restaurant') return { kind: 'call', label: '联系' };
  if (category === 'shopping_fulfiller') return { kind: 'search', label: '代搜' };
  return { kind: 'detail', label: '查看' };
}

/** business_hours 为结构化 JSON；无法判定时返回 null（契约允许）。 */
export function computeOpenNow(businessHours: Record<string, unknown>): boolean | null {
  const value = businessHours.openNow;
  if (typeof value === 'boolean') return value;
  return null;
}
