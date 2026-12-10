import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../types.ts';
import { KyselyVisitorRepository } from './visitor.ts';
import { KyselyIdentityRepository, KyselyProfileRepository } from './identity.ts';
import { KyselyStaffUserRepository, KyselyRefreshTokenRepository } from './staff.ts';
import {
  KyselyAuditLogRepository,
  KyselyIdempotencyRepository,
  KyselyOutboxRepository,
} from './misc.ts';
import {
  KyselyMenuCategoryRepository,
  KyselyMerchantRepository,
  KyselyOfferingRepository,
  KyselySubscriptionRepository,
} from './merchant.ts';
import {
  KyselyHotelOrderRepository,
  KyselyInventoryRepository,
  KyselyJobQueueRepository,
  KyselyRatePlanRepository,
  KyselyRoomTypeRepository,
} from './stay.ts';
import { KyselyHotelOrderReviewRepository } from './hotel-review.ts';
import { KyselyHotelProfileRepository } from './hotel-profile.ts';
import { KyselyMerchantDetailProfileRepository } from './merchant-detail-profile.ts';
import { KyselyProductDetailRepository } from './product-detail.ts';
import { KyselyDetailLeadRetentionRepository } from './detail-lead-retention.ts';
import { KyselyDetailExtrasRepository } from './detail-extras.ts';
import { KyselyHotelInventoryBatchRepository } from './hotel-inventory-batch.ts';
import { KyselyPaymentSplitRepository, KyselyPaymentTransactionRepository } from './payment.ts';
import { KyselyCatalogSearchRepository } from './catalog-search.ts';
import { KyselyJdUnionOrderRepository } from './jd-union-order.ts';
import { KyselyAdminReadRepository } from './admin.ts';
import {
  KyselyDispatchTaskRepository,
  KyselyShoppingOrderRepository,
  KyselyShoppingQuoteRepository,
  KyselyShoppingRequestRepository,
} from './shopping.ts';
import { KyselyLeadRepository, KyselyMerchantDashboardRepository } from './lead.ts';
import {
  KyselyConversationMessageRepository,
  KyselyConversationRepository,
  KyselyIntentEventRepository,
} from './conversation.ts';
import {
  KyselyConversationMemorySummaryRepository,
  KyselyProfileMemoryFactRepository,
} from './memory.ts';
import {
  KyselyAnalyticsDailyMetricsRepository,
  KyselyAnalyticsEventRepository,
} from './analytics.ts';
import {
  KyselyMarketplaceSyncCursorRepository,
  KyselyProductCategoryRepository,
  KyselyProductRepository,
  KyselyProductTranslationRepository,
  KyselySourcePlatformRepository,
} from './catalog.ts';
import { KyselyRetentionRepository } from './retention.ts';
import { KyselyXiaoerShadowRepository } from './xiaoer-shadow.ts';
import { KyselyMerchantSearchShadowRepository } from './merchant-search-shadow.ts';
import { KyselyPromotionRepository } from './promotion.ts';
import {
  KyselyRideComplaintRepository,
  KyselyRideContactRepository,
  KyselyRidePositionRepository,
  KyselyRideRequestRepository,
  KyselyRideVehicleRepository,
} from './ride.ts';

export type DbExecutor = Kysely<Database> | Transaction<Database>;

export interface Repositories {
  /** 构造这些仓储的执行器（根连接或事务）；供领域服务建立事务边界（P1-1）。 */
  executor: DbExecutor;
  visitors: KyselyVisitorRepository;
  identities: KyselyIdentityRepository;
  profiles: KyselyProfileRepository;
  staffUsers: KyselyStaffUserRepository;
  refreshTokens: KyselyRefreshTokenRepository;
  auditLogs: KyselyAuditLogRepository;
  idempotency: KyselyIdempotencyRepository;
  outbox: KyselyOutboxRepository;
  merchants: KyselyMerchantRepository;
  offerings: KyselyOfferingRepository;
  menuCategories: KyselyMenuCategoryRepository;
  subscriptions: KyselySubscriptionRepository;
  roomTypes: KyselyRoomTypeRepository;
  ratePlans: KyselyRatePlanRepository;
  inventory: KyselyInventoryRepository;
  hotelOrders: KyselyHotelOrderRepository;
  hotelOrderReviews: KyselyHotelOrderReviewRepository;
  hotelProfiles: KyselyHotelProfileRepository;
  merchantDetailProfiles: KyselyMerchantDetailProfileRepository;
  productDetails: KyselyProductDetailRepository;
  detailLeadRetention: KyselyDetailLeadRetentionRepository;
  detailExtras: KyselyDetailExtrasRepository;
  hotelInventoryBatches: KyselyHotelInventoryBatchRepository;
  jobs: KyselyJobQueueRepository;
  paymentTransactions: KyselyPaymentTransactionRepository;
  paymentSplits: KyselyPaymentSplitRepository;
  products: KyselyProductRepository;
  productTranslations: KyselyProductTranslationRepository;
  productCategories: KyselyProductCategoryRepository;
  sourcePlatforms: KyselySourcePlatformRepository;
  marketplaceSyncCursors: KyselyMarketplaceSyncCursorRepository;
  catalogSearch: KyselyCatalogSearchRepository;
  jdUnionOrders: KyselyJdUnionOrderRepository;
  shoppingRequests: KyselyShoppingRequestRepository;
  shoppingQuotes: KyselyShoppingQuoteRepository;
  shoppingOrders: KyselyShoppingOrderRepository;
  dispatchTasks: KyselyDispatchTaskRepository;
  leads: KyselyLeadRepository;
  merchantDashboard: KyselyMerchantDashboardRepository;
  conversations: KyselyConversationRepository;
  conversationMessages: KyselyConversationMessageRepository;
  intentEvents: KyselyIntentEventRepository;
  /** 任务 28 阶段 1：L2 摘要检索（表未迁移前恒返回空集合；任务 30 落地真实查询）。 */
  conversationMemorySummaries: KyselyConversationMemorySummaryRepository;
  /** 任务 29 阶段 2：画像事实（profile_memory_facts；写/查/纠正/删除/撤回清理）。 */
  profileMemoryFacts: KyselyProfileMemoryFactRepository;
  adminRead: KyselyAdminReadRepository;
  analyticsEvents: KyselyAnalyticsEventRepository;
  analyticsDailyMetrics: KyselyAnalyticsDailyMetricsRepository;
  /** 智能层 v1 §7.6：影子决策聚合（只读，比率口径）。 */
  xiaoerShadow: KyselyXiaoerShadowRepository;
  merchantSearchShadow: KyselyMerchantSearchShadowRepository;
  retention: KyselyRetentionRepository;
  rideVehicles: KyselyRideVehicleRepository;
  rideRequests: KyselyRideRequestRepository;
  rideContacts: KyselyRideContactRepository;
  rideComplaints: KyselyRideComplaintRepository;
  ridePositions: KyselyRidePositionRepository;
  promotions: KyselyPromotionRepository;
}

/** 一次性构造全部仓储；executor 可为根连接或事务（仓储方法均可组合进事务）。 */
export function createRepositories(executor: DbExecutor): Repositories {
  return {
    executor,
    visitors: new KyselyVisitorRepository(executor),
    identities: new KyselyIdentityRepository(executor),
    profiles: new KyselyProfileRepository(executor),
    staffUsers: new KyselyStaffUserRepository(executor),
    refreshTokens: new KyselyRefreshTokenRepository(executor),
    auditLogs: new KyselyAuditLogRepository(executor),
    idempotency: new KyselyIdempotencyRepository(executor),
    outbox: new KyselyOutboxRepository(executor),
    merchants: new KyselyMerchantRepository(executor),
    offerings: new KyselyOfferingRepository(executor),
    menuCategories: new KyselyMenuCategoryRepository(executor),
    subscriptions: new KyselySubscriptionRepository(executor),
    roomTypes: new KyselyRoomTypeRepository(executor),
    ratePlans: new KyselyRatePlanRepository(executor),
    inventory: new KyselyInventoryRepository(executor),
    hotelOrders: new KyselyHotelOrderRepository(executor),
    hotelOrderReviews: new KyselyHotelOrderReviewRepository(executor),
    hotelProfiles: new KyselyHotelProfileRepository(executor),
    merchantDetailProfiles: new KyselyMerchantDetailProfileRepository(executor),
    productDetails: new KyselyProductDetailRepository(executor),
    detailLeadRetention: new KyselyDetailLeadRetentionRepository(executor),
    detailExtras: new KyselyDetailExtrasRepository(executor),
    hotelInventoryBatches: new KyselyHotelInventoryBatchRepository(executor),
    jobs: new KyselyJobQueueRepository(executor),
    paymentTransactions: new KyselyPaymentTransactionRepository(executor),
    paymentSplits: new KyselyPaymentSplitRepository(executor),
    products: new KyselyProductRepository(executor),
    productTranslations: new KyselyProductTranslationRepository(executor),
    productCategories: new KyselyProductCategoryRepository(executor),
    sourcePlatforms: new KyselySourcePlatformRepository(executor),
    marketplaceSyncCursors: new KyselyMarketplaceSyncCursorRepository(executor),
    catalogSearch: new KyselyCatalogSearchRepository(executor),
    jdUnionOrders: new KyselyJdUnionOrderRepository(executor),
    shoppingRequests: new KyselyShoppingRequestRepository(executor),
    shoppingQuotes: new KyselyShoppingQuoteRepository(executor),
    shoppingOrders: new KyselyShoppingOrderRepository(executor),
    dispatchTasks: new KyselyDispatchTaskRepository(executor),
    leads: new KyselyLeadRepository(executor),
    merchantDashboard: new KyselyMerchantDashboardRepository(executor),
    conversations: new KyselyConversationRepository(executor),
    conversationMessages: new KyselyConversationMessageRepository(executor),
    intentEvents: new KyselyIntentEventRepository(executor),
    conversationMemorySummaries: new KyselyConversationMemorySummaryRepository(executor),
    profileMemoryFacts: new KyselyProfileMemoryFactRepository(executor),
    adminRead: new KyselyAdminReadRepository(executor),
    analyticsEvents: new KyselyAnalyticsEventRepository(executor),
    analyticsDailyMetrics: new KyselyAnalyticsDailyMetricsRepository(executor),
    xiaoerShadow: new KyselyXiaoerShadowRepository(executor),
    merchantSearchShadow: new KyselyMerchantSearchShadowRepository(executor),
    retention: new KyselyRetentionRepository(executor),
    rideVehicles: new KyselyRideVehicleRepository(executor),
    rideRequests: new KyselyRideRequestRepository(executor),
    rideContacts: new KyselyRideContactRepository(executor),
    rideComplaints: new KyselyRideComplaintRepository(executor),
    ridePositions: new KyselyRidePositionRepository(executor),
    promotions: new KyselyPromotionRepository(executor),
  };
}
