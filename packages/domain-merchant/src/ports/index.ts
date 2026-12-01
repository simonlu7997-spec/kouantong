/**
 * @ktt/domain-merchant / ports —— 领域定义的仓储与平台 Port（ARCH_SPEC §4.3 规则 4/5）
 * 领域包不导入 Kysely / pg / SQL；由 @ktt/db 提供结构化实现。
 */

export type Locale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type RecordStatus = 'draft' | 'pending_review' | 'active' | 'suspended' | 'archived';
export type MerchantCategory = 'hotel' | 'restaurant' | 'leisure' | 'shopping_fulfiller';
export type PriceBand = 'budget' | 'mid' | 'premium';
export type OfferingType = 'menu_item' | 'leisure_service' | 'hotel_service';
export type SubscriptionPlanCode = 'basic_99' | 'priority_199' | 'premium_299';
export type SubscriptionStatus = 'pending' | 'active' | 'expired' | 'cancelled';

export interface MerchantTranslation {
  locale: Locale;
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
  // ── 重构 v2 §5.2：卡片增强字段（来自 merchants 新列 / 媒体 / 评分） ──────
  categoryCode?: string | null;
  avgPriceFen?: number | null;
  coverUrl?: string | null;
  ratingAvg?: number | null;
  reviewCount?: number;
  verificationStatus: RecordStatus;
  status: RecordStatus;
  contactPhoneCiphertext: Buffer | null;
  contactPhoneHash: string | null;
  /** 支付宝账号引用（分账收款方用）；未绑定时为 null。 */
  alipayAccountRef: string | null;
  /**
   * 乐观锁版本（ARCH_SPEC §7.4）。
   * 架构缺口：§6.2 的 merchants / merchant_offerings 没有 version 列，但 §7.4 契约要求乐观锁 version。
   * 为不改动冻结 DDL，db 仓储以 updated_at 的毫秒时间戳（truncate 到毫秒）作为版本令牌；
   * 比较与更新在同一条条件 UPDATE 内完成，因此仍是真正的乐观并发控制。
   */
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface MerchantCreateInput {
  /** 旧枚举（NOT NULL）；由服务层从 categoryCode 派生或显式传入。 */
  category: MerchantCategory;
  /** 三级类目编码；新建商家应尽量写入，否则列表显示「未归类」且筛不到。 */
  categoryCode?: string;
  legalName: string;
  displayName: string;
  addressText: string;
  longitude?: number | null;
  latitude?: number | null;
  priceBand?: PriceBand | null;
  contactPhoneCiphertext?: Buffer | null;
  contactPhoneHash?: string | null;
  halal?: boolean;
  supportsKazakh?: boolean;
  supportsRussian?: boolean;
  parkingTags?: string[];
  featureTags?: string[];
  businessHours?: Record<string, unknown>;
  verificationStatus?: RecordStatus;
  status?: RecordStatus;
}

export interface MerchantPatchInput {
  legalName?: string;
  displayName?: string;
  addressText?: string;
  // ── 商家库 v2（8 组维度） ──────────────────────────────
  categoryCode?: string;
  nameRu?: string | null;
  nameKk?: string | null;
  aliases?: string[];
  branchName?: string | null;
  province?: string | null;
  city?: string | null;
  district?: string | null;
  businessArea?: string | null;
  floor?: string | null;
  shopNo?: string | null;
  avgPriceFen?: number | null;
  acceptsAlipay?: boolean;
  acceptsWechat?: boolean;
  acceptsCash?: boolean;
  acceptsCard?: boolean;
  invoiceSupported?: boolean;
  reservationSupported?: boolean;
  introZh?: string | null;
  introRu?: string | null;
  introKk?: string | null;
  confidence?: number;
  longitude?: number | null;
  latitude?: number | null;
  priceBand?: PriceBand | null;
  contactPhoneCiphertext?: Buffer | null;
  contactPhoneHash?: string | null;
  halal?: boolean;
  supportsKazakh?: boolean;
  supportsRussian?: boolean;
  parkingTags?: string[];
  featureTags?: string[];
  businessHours?: Record<string, unknown>;
  verificationStatus?: RecordStatus;
  status?: RecordStatus;
}

export interface MerchantListFilter {
  category?: MerchantCategory;
  /** 三级类目树筛选（含后代）：传 food / food.hotpot / food.hotpot.sichuan 都成立。 */
  categoryCode?: string;
  status?: RecordStatus;
  query?: string;
  cursor?: string | null;
  pageSize?: number;
  /** 结构化过滤（P2-2）：下推到 SQL，在分页之前完成，避免分页后再过滤。 */
  priceBand?: PriceBand;
  halal?: boolean;
  parkingTag?: string;
  openNow?: boolean;
  /**
   * Phase 2（商户语义检索）：明确店名的字面匹配。
   * 与 query 同语义、分开命名，便于编排层区分「用户指名了商户」与「自由关键词」。
   */
  merchantName?: string;
  /** Phase 2：类目前缀（含后代），如 food.noodles 命中 food.noodles.beef。 */
  categoryCodes?: string[];
  /** Phase 2：feature_tags 任一命中（休闲品类、非类目树表达的语言/菜系）。 */
  featureTagsAny?: string[];
  /** Phase 2：菜品/服务项目词；按 merchant_offerings（含三语译名）反查商户。 */
  offeringTerms?: string[];
  /** Phase 2：项目类型限定，避免「牛肉面」命中酒店服务项。 */
  offeringType?: 'menu_item' | 'leisure_service' | 'hotel_service';
  /** Phase 2：就餐人数硬条件（merchant_detail_profiles.large_table_capacity >= n）。 */
  partySize?: number;
  /** Phase 2：需要包间；无数据视为不满足，不用默认值伪造。 */
  privateRoom?: boolean;
}

export interface MerchantPage {
  items: MerchantRecord[];
  nextCursor: string | null;
}

export interface OfferingTranslation {
  locale: Locale;
  name: string;
  description: string | null;
}

export interface OfferingRecord {
  id: string;
  merchantId: string;
  offeringType: OfferingType;
  nameZh: string;
  priceFen: number | null;
  attributes: Record<string, unknown>;
  status: RecordStatus;
  sortOrder: number;
  /** C1：所属菜单/服务分类；null 表示未分类。 */
  menuCategoryId: string | null;
  /** 同 MerchantRecord.version（updated_at 毫秒时间戳）。 */
  version: number;
  createdAt: Date;
  updatedAt: Date;
  translations: OfferingTranslation[];
}

export interface OfferingCreateInput {
  merchantId: string;
  offeringType: OfferingType;
  nameZh: string;
  priceFen?: number | null;
  attributes?: Record<string, unknown>;
  status?: RecordStatus;
  sortOrder?: number;
  menuCategoryId?: string | null;
  translations: OfferingTranslation[];
}

export interface OfferingPatchInput {
  offeringType?: OfferingType;
  nameZh?: string;
  priceFen?: number | null;
  attributes?: Record<string, unknown>;
  status?: RecordStatus;
  sortOrder?: number;
  menuCategoryId?: string | null;
  translations?: OfferingTranslation[];
}

export interface SubscriptionRecord {
  id: string;
  merchantId: string;
  planCode: SubscriptionPlanCode;
  startsAt: Date;
  endsAt: Date;
  amountFen: number;
  status: SubscriptionStatus;
  createdAt: Date;
}

export interface SubscriptionCreateInput {
  merchantId: string;
  planCode: SubscriptionPlanCode;
  startsAt: Date;
  endsAt: Date;
  amountFen: number;
  status: SubscriptionStatus;
}

export interface AuditLogWrite {
  actorType: 'staff' | 'visitor' | 'system';
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  ipHash: string | null;
  beforeData: unknown;
  afterData: unknown;
}

export interface MerchantRepositoryPort {
  findById(id: string): Promise<MerchantRecord | null>;
  list(filter: MerchantListFilter): Promise<MerchantPage>;
  create(input: MerchantCreateInput): Promise<MerchantRecord>;
  /** 版本不匹配或不存在时返回 null（调用方再判定 1003 / 1005）。 */
  updateOptimistic(
    id: string,
    expectedVersion: number,
    patch: MerchantPatchInput,
    at: Date,
  ): Promise<MerchantRecord | null>;
  archive(id: string, at: Date): Promise<MerchantRecord | null>;
  listTranslations(merchantId: string): Promise<MerchantTranslation[]>;
  /** 批量取多商家翻译（P2-2：消除列表 N+1），返回 merchantId → 翻译数组。 */
  listTranslationsFor(merchantIds: string[]): Promise<Map<string, MerchantTranslation[]>>;
  upsertTranslations(merchantId: string, translations: MerchantTranslation[]): Promise<void>;
}

export interface OfferingRepositoryPort {
  listByMerchant(merchantId: string, options?: { status?: RecordStatus }): Promise<OfferingRecord[]>;
  findById(id: string): Promise<OfferingRecord | null>;
  create(input: OfferingCreateInput): Promise<OfferingRecord>;
  /** expectedVersion=null 表示不做版本检查（契约中 version 为可选）。 */
  updateOptimistic(
    id: string,
    expectedVersion: number | null,
    patch: OfferingPatchInput,
    at: Date,
  ): Promise<OfferingRecord | null>;
  upsertTranslations(offeringId: string, translations: OfferingTranslation[]): Promise<void>;
}

/** C1：商家菜单/服务分类记录。 */
export interface MenuCategoryRecord {
  id: string;
  merchantId: string;
  nameZh: string;
  sortOrder: number;
  status: RecordStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface MenuCategoryCreateInput {
  merchantId: string;
  nameZh: string;
  sortOrder?: number;
}

export interface MenuCategoryPatchInput {
  nameZh?: string;
  sortOrder?: number;
  status?: RecordStatus;
}

export interface MenuCategoryRepositoryPort {
  listByMerchant(merchantId: string, options?: { includeArchived?: boolean }): Promise<MenuCategoryRecord[]>;
  findById(id: string): Promise<MenuCategoryRecord | null>;
  create(input: MenuCategoryCreateInput): Promise<MenuCategoryRecord>;
  update(id: string, patch: MenuCategoryPatchInput, at: Date): Promise<MenuCategoryRecord | null>;
}

export interface SubscriptionRepositoryPort {
  findActive(merchantId: string, at: Date): Promise<SubscriptionRecord | null>;
  listByMerchant(merchantId: string): Promise<SubscriptionRecord[]>;
  create(input: SubscriptionCreateInput): Promise<SubscriptionRecord>;
  updateStatus(id: string, status: SubscriptionStatus): Promise<SubscriptionRecord | null>;
}

export interface AuditRepositoryPort {
  append(entry: AuditLogWrite): Promise<void>;
}

export interface StaffProvisionInput {
  username: string;
  password: string;
  displayName: string;
  role: 'merchant_staff' | 'merchant_admin' | 'operator' | 'super_admin';
  merchantId: string | null;
}

export interface StaffProvisioned {
  staffUserId: string;
  username: string;
  role: string;
}

/** 运营创建商家时可选的初始账号开通能力（实现位于 apps/api，复用 domain-identity 口令哈希）。 */
export interface StaffProvisionerPort {
  createStaff(input: StaffProvisionInput): Promise<StaffProvisioned>;
  /**
   * 账号名是否已被占用（A 项：建商户前预检）。
   *
   * 可选实现：老装配/测试替身没有此方法时跳过预检（仍由数据库唯一约束兜底）。
   * 预检的意义是避免「商户已建、账号建不出来」的半成品与 500。
   */
  existsByUsername?: (username: string) => Promise<boolean>;
}

/** 联系方式加密/哈希能力（实现位于 apps/api，复用 domain-identity crypto；§6.3 规则 8）。 */
export interface ContactProtectorPort {
  protect(plaintext: string): { ciphertext: Buffer; hash: string };
}

export interface ClockPort {
  now(): Date;
}

export const systemClock: ClockPort = { now: () => new Date() };
