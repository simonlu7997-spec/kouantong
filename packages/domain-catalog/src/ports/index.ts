/**
 * @ktt/domain-catalog / ports —— 商品池领域 Port 与仓储契约
 * （ARCH_SPEC §6 数据模型 / §7.8 外部 Port / §4.3 规则 4-5）
 *
 * 领域包不导入任何外部 SDK、Kysely 或 pg：
 * - 1688/淘宝官方 API 协议实现位于 packages/adapters/src/marketplace；
 * - DeepSeek 批量翻译实现位于 packages/adapters/src/deepseek；
 * - 仓储实现位于 packages/db/src/repositories/catalog.ts。
 */

export const SOURCE_PLATFORM_CODE_PATTERN = /^[a-z0-9][a-z0-9_-]{1,31}$/;
export type SourcePlatform = string;
export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type RecordStatus = 'draft' | 'pending_review' | 'active' | 'suspended' | 'archived';

/** 商品池面向 C 端检索的目标语言（源语言固定为中文）。 */
export const CATALOG_SOURCE_LOCALE: AppLocale = 'zh-CN';
export const CATALOG_TARGET_LOCALES: readonly AppLocale[] = ['ru-RU', 'kk-KZ'];

export interface ClockPort {
  now(): Date;
}

export const systemClock: ClockPort = { now: () => new Date() };

export function isSourcePlatformCode(value: string): boolean {
  return SOURCE_PLATFORM_CODE_PATTERN.test(value);
}

export interface SourcePlatformRecord {
  code: SourcePlatform;
  displayName: string;
  adapterKey: string;
  enabled: boolean;
}

export interface SourcePlatformRepositoryPort {
  findByCode(code: SourcePlatform): Promise<SourcePlatformRecord | null>;
}

/**
 * 官方 API 归一化后的商品（ARCH_SPEC §7.8 MarketplaceProduct）。
 * 金额统一为「分」（bigint 在 JS 侧按安全整数处理）。
 */
export interface MarketplaceProduct {
  sourcePlatform: SourcePlatform;
  sourceProductId: string;
  titleZh: string;
  sourceUrl: string;
  imageUrl?: string | null;
  minPriceFen?: number | null;
  maxPriceFen?: number | null;
  currency?: string | null;
  sellerName?: string | null;
  categoryCode?: string | null;
  attributes?: Record<string, unknown>;
  /** 官方来源侧更新时间（ISO 8601 字符串），用于同步水位比较。 */
  sourceUpdatedAt?: string | null;
}

/**
 * §7.8 MarketplacePort（逐方法冻结）。
 * Provider 实例按 sourcePlatform 绑定由 packages/adapters/src/marketplace 的工厂完成。
 */
export interface MarketplacePort {
  search(input: {
    queryZh: string;
    categoryCode?: string;
    pageToken?: string;
    limit: number;
  }): Promise<{ items: MarketplaceProduct[]; nextPageToken?: string }>;
  fetchChanged(input: {
    cursor?: string;
    limit: number;
  }): Promise<{ items: MarketplaceProduct[]; cursor?: string }>;
}

/**
 * §7.8 LLMPort.translateBatch 的翻译子集（Task 13 范围）。
 * 对话编排所需的 classifyIntent 在 Task 18 扩展为完整 LLMPort。
 * translations 仅需覆盖请求的 targets（Partial 是 Record 的宽化写法，语义一致）。
 */
/** 单个待翻译条目：标题必填，描述可选（有源描述时一并翻译）。 */
export interface TranslationItem {
  id: string;
  text: string;
  description?: string | null;
}

/** 单个翻译结果：标题译文必有，描述译文仅在源条目带描述时给出。 */
export interface TranslationItemResult {
  id: string;
  translations: Partial<Record<AppLocale, string>>;
  descriptions?: Partial<Record<AppLocale, string>>;
}

export interface TranslationPort {
  translateBatch(input: {
    sourceLocale: AppLocale;
    targets: AppLocale[];
    items: TranslationItem[];
  }): Promise<TranslationItemResult[]>;
}

// ── 商品仓储记录 ──────────────────────────────────────────────────────────

export interface ProductRecord {
  id: string;
  sourcePlatform: SourcePlatform;
  sourceProductId: string;
  categoryId: string | null;
  titleZh: string;
  sourceUrl: string;
  imageUrl: string | null;
  minPriceFen: number | null;
  maxPriceFen: number | null;
  currency: string;
  sellerName: string | null;
  attributes: Record<string, unknown>;
  sourceUpdatedAt: Date | null;
  lastSyncedAt: Date;
  status: RecordStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductUpsertInput {
  sourcePlatform: SourcePlatform;
  sourceProductId: string;
  titleZh: string;
  sourceUrl: string;
  imageUrl?: string | null;
  minPriceFen?: number | null;
  maxPriceFen?: number | null;
  currency?: string | null;
  sellerName?: string | null;
  /** 已解析的类目 id（由用例通过 ProductCategoryRepositoryPort 解析 code 后传入）。 */
  categoryId?: string | null;
  attributes?: Record<string, unknown>;
  sourceUpdatedAt?: string | Date | null;
}

export interface ProductUpsertResult {
  record: ProductRecord;
  /** true = 本次插入新行；false = 命中 (source_platform, source_product_id) 唯一键后更新。 */
  created: boolean;
}

export interface ProductListFilter {
  sourcePlatform?: SourcePlatform;
  status?: RecordStatus;
  categoryId?: string;
  query?: string;
  ids?: string[];
  cursor?: string | null;
  pageSize?: number;
}

export interface ProductPage {
  items: ProductRecord[];
  nextCursor: string | null;
}

export interface ProductPatchInput {
  categoryId?: string | null;
  status?: RecordStatus;
  attributesPatch?: Record<string, unknown>;
}

/** 商品池仓储 Port（ARCH_SPEC §6.3 规则 3：官方数据以 (source_platform, source_product_id) 去重）。 */
export interface ProductRepositoryPort {
  upsert(input: ProductUpsertInput): Promise<ProductUpsertResult>;
  findById(id: string): Promise<ProductRecord | null>;
  list(filter: ProductListFilter): Promise<ProductPage>;
  listByIds(ids: string[]): Promise<ProductRecord[]>;
  patch(id: string, patch: ProductPatchInput): Promise<ProductRecord | null>;
}

// ── 商品翻译仓储记录 ──────────────────────────────────────────────────────

export interface ProductTranslationRecord {
  productId: string;
  locale: AppLocale;
  title: string;
  description: string | null;
  keywords: string[];
  embeddingModel: string | null;
  translationModel: string | null;
  contentHash: string;
  updatedAt: Date;
}

export interface ProductTranslationUpsertInput {
  productId: string;
  locale: AppLocale;
  title: string;
  description?: string | null;
  keywords?: string[];
  translationModel?: string | null;
  contentHash: string;
}

export interface ProductTranslationRepositoryPort {
  get(productId: string, locale: AppLocale): Promise<ProductTranslationRecord | null>;
  upsert(input: ProductTranslationUpsertInput): Promise<ProductTranslationRecord>;
  listByProduct(productId: string): Promise<ProductTranslationRecord[]>;
  /**
   * 待补向量的译文行（默认仅 embedding IS NULL，force=true 时返回全部行）。
   * 实现位于 packages/db/src/repositories/catalog.ts（KyselyProductTranslationRepository）。
   */
  listPendingEmbedding(input: {
    locales: AppLocale[];
    productIds?: string[];
    limit: number;
    force?: boolean;
    /** 键集分页：仅返回 product_id 大于该值的行（按 product_id 升序）。 */
    afterProductId?: string;
  }): Promise<PendingEmbeddingRow[]>;
  /** 写入 1024 维向量与模型标识（仅在 content_hash 对应的译文行上更新）。 */
  saveEmbedding(input: {
    productId: string;
    locale: AppLocale;
    embedding: number[];
    embeddingModel: string;
  }): Promise<void>;
  /** 已有向量的行数（三语索引验收与索引报告用）。 */
  countEmbeddings(locales: AppLocale[]): Promise<number>;
}

// ── 商品类目 ──────────────────────────────────────────────────────────────

export interface ProductCategoryRecord {
  id: string;
  parentId: string | null;
  code: string;
  nameZh: string;
  active: boolean;
}

export interface ProductCategoryRepositoryPort {
  findByCode(code: string): Promise<ProductCategoryRecord | null>;
  ensure(input: { code: string; nameZh: string; parentId?: string | null }): Promise<ProductCategoryRecord>;
}

// ── 同步游标 ──────────────────────────────────────────────────────────────

export interface SyncCursorRecord {
  sourcePlatform: SourcePlatform;
  syncScope: string;
  cursorValue: string | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
  updatedAt: Date;
}

export interface MarketplaceSyncCursorRepositoryPort {
  get(sourcePlatform: SourcePlatform, syncScope: string): Promise<SyncCursorRecord | null>;
  saveSuccess(input: {
    sourcePlatform: SourcePlatform;
    syncScope: string;
    cursorValue: string | null;
    at: Date;
  }): Promise<SyncCursorRecord>;
  saveError(input: {
    sourcePlatform: SourcePlatform;
    syncScope: string;
    error: string;
    at: Date;
  }): Promise<SyncCursorRecord>;
}

// ── 向量嵌入（ARCH_SPEC §7.8 EmbeddingPort / §3 向量选型 / §6 product_translations.embedding）──

/** BGE-M3 dense 维度（§3 冻结：1024 维）。 */
export const EMBEDDING_DIMENSIONS = 1024 as const;
export const EMBEDDING_MODEL_NAME = 'BAAI/bge-m3' as const;
/** 参与向量检索的三语（§6 三个 HNSW 部分索引）。 */
export const CATALOG_INDEX_LOCALES: readonly AppLocale[] = ['zh-CN', 'ru-RU', 'kk-KZ'];

/**
 * §7.8 EmbeddingPort（逐方法冻结）。
 * embed 返回与 texts 一一对应的向量，每项必须为 1024 维且已 L2 归一化。
 */
export interface EmbeddingPort {
  embed(input: { locale: AppLocale; texts: string[] }): Promise<number[][]>;
  health(): Promise<{ model: 'BAAI/bge-m3'; dimensions: 1024; ready: boolean }>;
}

/** 待补向量的译文行（embedding IS NULL，或 force 时的全部行）。 */
export interface PendingEmbeddingRow {
  productId: string;
  locale: AppLocale;
  title: string;
  description: string | null;
  keywords: string[];
  contentHash: string;
}

/** 单条检索命中（向量层或关键词层）。 */
export interface CatalogSearchHit {
  productId: string;
  locale: AppLocale;
  title: string;
  /** 0..1：向量层为余弦相似度，关键词层为规则相关度。 */
  score: number;
  source: 'vector' | 'keyword';
}

/**
 * 向量 / 关键词检索仓储 Port（实现位于 packages/db/src/repositories/catalog-search.ts）。
 * 领域层不出现 SQL：三语分区（locale 过滤）由实现保证，以命中 §6 的 HNSW 部分索引。
 */
export interface CatalogSearchRepositoryPort {
  searchByVector(input: {
    embedding: number[];
    locale: AppLocale;
    limit: number;
    categoryId?: string | null;
    excludeProductIds?: string[];
  }): Promise<CatalogSearchHit[]>;
  searchByKeyword(input: {
    query: string;
    locale: AppLocale;
    limit: number;
    categoryId?: string | null;
    excludeProductIds?: string[];
  }): Promise<CatalogSearchHit[]>;
}
