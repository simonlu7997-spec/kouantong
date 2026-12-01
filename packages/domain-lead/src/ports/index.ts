/**
 * @ktt/domain-lead / ports —— 餐饮休闲与线索领域 Port（ARCH_SPEC §4.1 #10 / §4.3 规则 4/5）
 * 领域包不导入 Kysely / pg / SQL；商家目录与聚合统计由 @ktt/db 以结构化类型满足。
 */

export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type LeadType = 'phone' | 'navigation' | 'detail_view' | 'promotion_click';
export type SourceChannel = 'h5' | 'alipay_mini' | 'admin_assist';
export type MerchantCategory = 'hotel' | 'restaurant' | 'leisure' | 'shopping_fulfiller';
export type PriceBand = 'budget' | 'mid' | 'premium';
export type RecordStatus = 'draft' | 'pending_review' | 'active' | 'suspended' | 'archived';

export interface ClockPort {
  now(): Date;
}

export interface IdGeneratorPort {
  next(): string;
}

export const systemClock: ClockPort = { now: () => new Date() };

// ── 线索记录 ────────────────────────────────────────────────────────────────

export interface LeadRecord {
  id: string;
  visitorId: string;
  merchantId: string;
  conversationId: string | null;
  leadType: LeadType;
  sourceChannel: SourceChannel;
  effective: boolean | null;
  durationSeconds: number | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface LeadCreateInput {
  visitorId: string;
  merchantId: string;
  conversationId: string | null;
  leadType: LeadType;
  sourceChannel: SourceChannel;
  effective: boolean | null;
  durationSeconds: number | null;
  metadata: Record<string, unknown>;
}

export interface LeadRepositoryPort {
  create(input: LeadCreateInput): Promise<LeadRecord>;
  findById(id: string): Promise<LeadRecord | null>;
  listByMerchant(filter: {
    merchantId: string;
    from?: Date;
    to?: Date;
    cursor?: string | null;
    pageSize?: number;
  }): Promise<{ items: LeadRecord[]; nextCursor: string | null }>;
  summaryByMerchant(input: {
    merchantId: string;
    from: Date;
    to: Date;
  }): Promise<{ leads: number; effectiveLeads: number }>;
}

// ── 商家目录（结构化检索）──────────────────────────────────────────────────

export interface MerchantTranslation {
  locale: AppLocale;
  displayName: string;
  summary: string;
  addressText: string;
  notices: string | null;
}

export interface MerchantRecord {
  id: string;
  category: MerchantCategory;
  legalName: string;
  displayName: string;
  addressText: string;
  longitude: number | null;
  latitude: number | null;
  priceBand: PriceBand | null;
  supportsKazakh: boolean;
  supportsRussian: boolean;
  halal: boolean;
  parkingTags: string[];
  featureTags: string[];
  businessHours: Record<string, unknown>;
  verificationStatus: RecordStatus;
  status: RecordStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface MerchantDirectoryPort {
  findById(id: string): Promise<MerchantRecord | null>;
  list(filter: {
    category?: MerchantCategory;
    status?: RecordStatus;
    query?: string;
    cursor?: string | null;
    pageSize?: number;
  }): Promise<{ items: MerchantRecord[]; nextCursor: string | null }>;
  listTranslations(merchantId: string): Promise<MerchantTranslation[]>;
}

// ── 聚合统计（商家看板）────────────────────────────────────────────────────

export interface MerchantDashboardRepositoryPort {
  countViews(input: { merchantId: string; from: Date; to: Date }): Promise<number>;
  countOrders(input: { merchantId: string; from: Date; to: Date }): Promise<number>;
}
