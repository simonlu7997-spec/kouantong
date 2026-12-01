/**
 * @ktt/domain-lead / application / lead-search-service —— 餐饮休闲结构化检索（ARCH_SPEC Task 17 / §7.3）。
 * 三语卡片：按 locale 取译文，缺失回退 zh-CN（§2.6）；结构化过滤：品类/价格带/清真/停车/营业中/距离。
 * 首个版本不加载任何地图 SDK；距离由经纬度本地计算。
 */
import { haversineMeters, computeOpenNow } from '../domain/lead.ts';
import type {
  AppLocale,
  MerchantCategory,
  MerchantDirectoryPort,
  MerchantRecord,
  MerchantTranslation,
  PriceBand,
} from '../ports/index.ts';

export interface LeadSearchServiceDeps {
  merchants: MerchantDirectoryPort;
}

export interface LeadSearchQuery {
  category: MerchantCategory;
  locale: AppLocale;
  latitude?: number;
  longitude?: number;
  priceBand?: PriceBand;
  halal?: boolean;
  parkingTag?: string;
  openNow?: boolean;
  maxDistanceMeters?: number;
  pageSize?: number;
  /** v1.0.19：语言属性过滤；ru → supports_russian，kk → supports_kazakh，zh 不施加过滤。 */
  language?: 'zh' | 'ru' | 'kk';
  /** §4.4：可选商户名称/关键词（字面包含匹配）；缺省即保持既有全品类浏览。 */
  query?: string;
  // ── Phase 2（商户语义检索）：结构化条件下推，全部可选且向后兼容 ──────────
  /** 明确指名商户（名称优先裁决）。 */
  merchantName?: string;
  /** 类目前缀代码（含后代）。 */
  categoryCodes?: string[];
  /** feature_tags 任一命中（休闲品类等）。 */
  featureTagsAny?: string[];
  /** 菜品/服务项目词；按 merchant_offerings 反查商户。 */
  offeringTerms?: string[];
  /** 项目类型，避免「牛肉面」命中酒店服务项。 */
  offeringType?: 'menu_item' | 'leisure_service' | 'hotel_service';
  /** 就餐人数硬条件。 */
  partySize?: number;
  /** 需要包间。 */
  privateRoom?: boolean;
  /** 原话实体（用于证据回填与命名匹配来源）。 */
  requestedEntityTypes?: Array<'merchant_name' | 'category' | 'offering' | 'attribute'>;
}

/** 可核验的命中证据（§6.5）：编排层与表达层只能引用这里的事实。 */
export interface LeadMatchEvidence {
  matchedBy: Array<'merchant_name' | 'category' | 'offering' | 'attribute'>;
  matchedCategoryCodes: string[];
  matchedOfferingTerms: string[];
  verifiedAttributes: Array<{
    code: string;
    value: string | number | boolean;
    source: 'merchant' | 'detail_profile' | 'offering' | 'inventory';
  }>;
}

export interface LeadSearchCard {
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
  /** Phase 2：可核验命中理由。 */
  matchEvidence: LeadMatchEvidence;
}

export interface LeadSearchResult {
  items: LeadSearchCard[];
  total: number;
  locale: AppLocale;
}

function pickTranslation(translations: MerchantTranslation[], locale: AppLocale): MerchantTranslation | null {
  return (
    translations.find((item) => item.locale === locale) ??
    translations.find((item) => item.locale === 'zh-CN') ??
    translations[0] ??
    null
  );
}

export class LeadSearchService {
  readonly deps: LeadSearchServiceDeps;

  constructor(deps: LeadSearchServiceDeps) {
    this.deps = deps;
  }

  async search(query: LeadSearchQuery): Promise<LeadSearchResult> {
    const pageSize = Math.min(Math.max(query.pageSize ?? 20, 1), 50);
    const page = await this.deps.merchants.list({
      category: query.category,
      status: 'active',
      pageSize: 100,
      ...(query.query !== undefined ? { query: query.query } : {}),
      // Phase 2：结构化硬条件在 SQL 内完成，不在这里做分页后过滤。
      ...(query.merchantName !== undefined ? { merchantName: query.merchantName } : {}),
      ...(query.categoryCodes !== undefined && query.categoryCodes.length > 0
        ? { categoryCodes: query.categoryCodes }
        : {}),
      ...(query.featureTagsAny !== undefined && query.featureTagsAny.length > 0
        ? { featureTagsAny: query.featureTagsAny }
        : {}),
      ...(query.offeringTerms !== undefined && query.offeringTerms.length > 0
        ? { offeringTerms: query.offeringTerms }
        : {}),
      ...(query.offeringType !== undefined ? { offeringType: query.offeringType } : {}),
      ...(query.partySize !== undefined ? { partySize: query.partySize } : {}),
      ...(query.privateRoom === true ? { privateRoom: true } : {}),
    });
    const cards: LeadSearchCard[] = [];
    for (const merchant of page.items) {
      const card = await this.toCard(merchant, query);
      if (card === null) continue;
      cards.push(card);
    }
    cards.sort((left, right) => {
      if (left.distanceMeters !== null && right.distanceMeters !== null) {
        return left.distanceMeters - right.distanceMeters;
      }
      return left.merchantId.localeCompare(right.merchantId);
    });
    return { items: cards.slice(0, pageSize), total: cards.length, locale: query.locale };
  }

  private async toCard(merchant: MerchantRecord, query: LeadSearchQuery): Promise<LeadSearchCard | null> {
    if (query.priceBand && merchant.priceBand !== query.priceBand) return null;
    if (query.halal === true && !merchant.halal) return null;
    if (query.parkingTag && !merchant.parkingTags.includes(query.parkingTag)) return null;
    // 语言属性：中文为默认服务能力，不施加过滤。
    if (query.language === 'ru' && !merchant.supportsRussian) return null;
    if (query.language === 'kk' && !merchant.supportsKazakh) return null;
    const openNow = computeOpenNow(merchant.businessHours);
    if (query.openNow === true && openNow !== true) return null;
    const distanceMeters =
      query.latitude !== undefined &&
      query.longitude !== undefined &&
      merchant.latitude !== null &&
      merchant.longitude !== null
        ? haversineMeters(query.latitude, query.longitude, merchant.latitude, merchant.longitude)
        : null;
    if (
      query.maxDistanceMeters !== undefined &&
      (distanceMeters === null || distanceMeters > query.maxDistanceMeters)
    ) {
      return null;
    }
    const translations = await this.deps.merchants.listTranslations(merchant.id);
    const translation = pickTranslation(translations, query.locale);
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
      openNow,
      distanceMeters,
      matchEvidence: buildEvidence(merchant, query, openNow),
    };
  }
}

/**
 * §6.5：只回填**本次查询真实使用并满足**的证据。
 * 未使用的条件不写进证据，避免表达层把「用户提过」说成「商户具备」。
 */
function buildEvidence(
  merchant: MerchantRecord,
  query: LeadSearchQuery,
  openNow: boolean | null,
): LeadMatchEvidence {
  const matchedBy: LeadMatchEvidence['matchedBy'] = [];
  const matchedCategoryCodes: string[] = [];
  const matchedOfferingTerms: string[] = [];
  const verifiedAttributes: LeadMatchEvidence['verifiedAttributes'] = [];

  if (query.merchantName !== undefined) matchedBy.push('merchant_name');
  if (query.categoryCodes !== undefined && query.categoryCodes.length > 0) {
    matchedBy.push('category');
    // 类目前缀已由 SQL 保证命中（含后代）；这里记录命中的受控代码，不做二次推断。
    matchedCategoryCodes.push(...query.categoryCodes);
  }
  if (query.featureTagsAny !== undefined && query.featureTagsAny.length > 0) {
    if (matchedBy.length === 0) matchedBy.push('category');
    for (const tag of query.featureTagsAny) {
      if (merchant.featureTags.includes(tag)) matchedCategoryCodes.push(tag);
    }
  }
  if (query.offeringTerms !== undefined && query.offeringTerms.length > 0) {
    matchedBy.push('offering');
    matchedOfferingTerms.push(...query.offeringTerms);
  }
  if (query.halal === true) {
    matchedBy.push('attribute');
    verifiedAttributes.push({ code: 'halal', value: merchant.halal, source: 'merchant' });
  }
  if (query.parkingTag !== undefined) {
    matchedBy.push('attribute');
    verifiedAttributes.push({ code: 'parking_tag', value: query.parkingTag, source: 'merchant' });
  }
  if (query.partySize !== undefined) {
    matchedBy.push('attribute');
    verifiedAttributes.push({ code: 'party_size', value: query.partySize, source: 'detail_profile' });
  }
  if (query.privateRoom === true) {
    matchedBy.push('attribute');
    verifiedAttributes.push({ code: 'private_room', value: true, source: 'merchant' });
  }
  if (query.openNow === true && openNow !== null) {
    matchedBy.push('attribute');
    verifiedAttributes.push({ code: 'open_now', value: openNow, source: 'merchant' });
  }

  return { matchedBy, matchedCategoryCodes, matchedOfferingTerms, verifiedAttributes };
}
