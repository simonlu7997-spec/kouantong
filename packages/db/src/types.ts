/**
 * @ktt/db — Kysely 数据库类型（严格映射 ARCH_SPEC §6.2 DDL）
 *
 * 约定（与 migration 一一对应，不得自行发明表结构）：
 * - uuid -> string；timestamptz/date -> Date；jsonb -> Json；text[] -> string[]；bytea -> Buffer
 * - bigint / numeric -> string（node-postgres 默认不转换 int8/numeric，避免精度丢失）
 * - 带 DEFAULT 的列用 Generated<> 包裹，插入时可省略
 */
import type { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely';

export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type StaffRole = 'merchant_staff' | 'merchant_admin' | 'operator' | 'super_admin';
export type MerchantCategory = 'hotel' | 'restaurant' | 'leisure' | 'shopping_fulfiller';
export type PromotionStatus = 'draft' | 'scheduled' | 'active' | 'paused' | 'archived';
export type PromotionPlacement =
  | 'HOME_BANNER'
  | 'HOME_NEARBY_SLOT_3'
  | 'CHAT_INLINE'
  | 'STAY_LIST_SLOT_3'
  | 'SHOP_RESULTS_FOOTER'
  | 'RIDE_FOOTER';
export type PromotionTargetType = 'external_url' | 'app_target';
export type RecordStatus = 'draft' | 'pending_review' | 'active' | 'suspended' | 'archived';
export type ConversationStatus = 'active' | 'completed' | 'human_fallback' | 'expired';
export type MessageRole = 'user' | 'assistant' | 'tool' | 'system';
export type HotelOrderStatus =
  | 'pending_inventory'
  | 'pending_payment'
  | 'pending_merchant_confirmation'
  | 'paid'
  | 'merchant_confirmed'
  | 'checked_in'
  | 'completed'
  | 'cancelled'
  | 'refund_pending'
  | 'refunded'
  | 'expired';
export type ShoppingRequestStatus =
  | 'clarifying'
  | 'searching'
  | 'quoted'
  | 'selected'
  | 'dispatched'
  | 'closed'
  | 'cancelled';
export type ShoppingOrderStatus =
  | 'pending_quote'
  | 'pending_payment'
  | 'paid'
  | 'merchant_ordering'
  | 'shipped_to_merchant'
  | 'received_by_merchant'
  | 'ready_for_pickup'
  | 'delivered'
  | 'cancelled'
  | 'refund_pending'
  | 'refunded';
export type DispatchStatus =
  | 'pending'
  | 'assigned'
  | 'accepted'
  | 'rejected'
  | 'in_progress'
  | 'completed'
  | 'cancelled';
export type PaymentStatus =
  | 'created'
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'closed'
  | 'refund_pending'
  | 'refunded';
export type PaymentPurpose = 'hotel_room' | 'shopping_goods_service';
export type SplitStatus = 'pending' | 'processing' | 'succeeded' | 'failed' | 'reversed';
export type LeadType = 'phone' | 'navigation' | 'detail_view' | 'promotion_click';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'dead';
export type IdentityType = 'visitor_cookie' | 'alipay_user_id' | 'phone_cn' | 'phone_kz';
export type OfferingType = 'menu_item' | 'leisure_service' | 'hotel_service';
export type SourcePlatform = string;
export type ActorType = 'staff' | 'visitor' | 'system';
export type ConversationChannel = 'h5' | 'alipay_mini' | 'admin_assist';
export type SubscriptionPlanCode = 'basic_99' | 'priority_199' | 'premium_299';
export type SubscriptionStatus = 'pending' | 'active' | 'expired' | 'cancelled';
export type SplitRecipientType = 'merchant' | 'platform' | 'fulfiller';
export type PaymentMode = 'alipay_split' | 'merchant_direct';
export type PriceBand = 'budget' | 'mid' | 'premium';
/** 画像事实键（ARCH_SPEC §6.2 profile_memory_facts.fact_key CHECK，冻结）。 */
export type MemoryFactKey =
  | 'route'
  | 'vehicle_type'
  | 'price_band'
  | 'hotel_preference'
  | 'shopping_preference'
  | 'dining_preference'
  | 'communication_preference';
/** 画像事实来源类型（ARCH_SPEC §6.2 profile_memory_facts.source_type CHECK，冻结）。 */
export type MemoryFactSourceType =
  | 'preferences_api'
  | 'explicit_message'
  | 'completed_order'
  | 'behavior_inference'
  | 'operator_correction';
/** 画像事实状态（ARCH_SPEC §6.2 profile_memory_facts.status CHECK，冻结）。 */
export type MemoryFactStatus = 'candidate' | 'active' | 'superseded' | 'disputed' | 'deleted';

/** jsonb 列的宽松类型；领域层可在读取后用 Zod 校验。 */
export type Json = unknown;
/** 可选（NULL 允许）的 timestamp。 */
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;

export interface VisitorsTable {
  id: Generated<string>;
  preferred_locale: Generated<AppLocale>;
  profile_consent_at: NullableTimestamp;
  consent_revoked_at: NullableTimestamp;
  last_seen_at: Generated<Date>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface UserIdentitiesTable {
  id: Generated<string>;
  visitor_id: string;
  identity_type: IdentityType;
  identity_hash: string;
  identity_ciphertext: ColumnType<Buffer | null, Buffer | string | null | undefined, Buffer | string | null>;
  verified_at: NullableTimestamp;
  created_at: Generated<Date>;
}
export interface UserProfilesTable {
  visitor_id: string;
  route_text: string | null;
  vehicle_type: string | null;
  price_band: PriceBand | null;
  visit_frequency: string | null;
  preferences: Generated<Json>;
  updated_at: Generated<Date>;
}
export interface StaffUsersTable {
  id: Generated<string>;
  merchant_id: string | null;
  username: string;
  password_hash: string;
  role: StaffRole;
  display_name: string;
  totp_secret_ciphertext: ColumnType<Buffer | null, Buffer | string | null | undefined, Buffer | string | null>;
  failed_login_count: Generated<number>;
  locked_until: NullableTimestamp;
  /** 前台在线心跳（详情页 frontdeskLive）。 */
  last_seen_at: NullableTimestamp;
  status: Generated<RecordStatus>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface StaffRefreshTokensTable {
  id: Generated<string>;
  staff_user_id: string;
  token_hash: string;
  expires_at: Date | string;
  revoked_at: NullableTimestamp;
  replaced_by_id: string | null;
  created_at: Generated<Date>;
}
export interface RideVehiclesTable {
  id: Generated<string>;
  operator_company: string;
  plate_no: string;
  qualification_status: Generated<string>;
  qualification_note: string | null;
  contact_phone_ciphertext: ColumnType<Buffer, Buffer | string, Buffer | string>;
  contact_phone_hash: string;
  supports_kazakh: Generated<boolean>;
  supports_russian: Generated<boolean>;
  subscription_status: Generated<string>;
  status: Generated<string>;
  password_hash: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface RideRequestsTable {
  id: Generated<string>;
  visitor_id: string;
  locale: string;
  origin_text: string;
  origin_lat: number | null;
  origin_lng: number | null;
  destination_text: string;
  passenger_count: Generated<number>;
  luggage_note: string | null;
  contact_phone_ciphertext: ColumnType<Buffer | null, Buffer | string | null | undefined, Buffer | string | null>;
  contact_phone_hash: string | null;
  status: Generated<string>;
  contacted_by_vehicle_id: string | null;
  expires_at: Date;
  closed_at: Date | null;
  created_at: Generated<Date>;
}
export interface RideContactEventsTable {
  id: Generated<string>;
  request_id: string;
  vehicle_id: string;
  action: string;
  created_at: Generated<Date>;
}
export interface RideComplaintsTable {
  id: Generated<string>;
  request_id: string;
  reporter_type: string;
  reporter_id: string;
  category: string;
  detail: string;
  status: Generated<string>;
  handled_by: string | null;
  handled_at: Date | null;
  resolution: string | null;
  created_at: Generated<Date>;
}
export interface RideRequestPositionsTable {
  id: Generated<string>;
  request_id: string;
  vehicle_id: string;
  lat: number;
  lng: number;
  shared_at: Generated<Date>;
  expires_at: Date;
}

export interface MerchantCategoriesTable {
  code: string;
  level: number;
  parent_code: string | null;
  name_zh: string;
  name_ru: string | null;
  name_kk: string | null;
  name_en: string | null;
  sort_order: Generated<number>;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface MerchantsTable {
  id: Generated<string>;
  category: MerchantCategory;
  legal_name: string;
  display_name: string;
  contact_phone_ciphertext: ColumnType<Buffer | null, Buffer | string | null | undefined, Buffer | string | null>;
  contact_phone_hash: string | null;
  /** 对外营业电话（明文，仅商家主动公开时填写）。 */
  contact_phone_public: string | null;
  address_text: string;
  longitude: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  latitude: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  price_band: PriceBand | null;
  supports_kazakh: Generated<boolean>;
  supports_russian: Generated<boolean>;
  halal: Generated<boolean>;
  parking_tags: Generated<string[]>;
  business_hours: Generated<Json>;
  feature_tags: Generated<string[]>;
  alipay_account_ref: string | null;
  verification_status: Generated<RecordStatus>;
  status: Generated<RecordStatus>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  // ── 商家库 v2（8 组维度） ──────────────────────────────
  brand_id: string | null;
  branch_name: string | null;
  aliases: Generated<string[]>;
  name_ru: string | null;
  name_kk: string | null;
  category_code: string | null;
  province: string | null;
  city: string | null;
  district: string | null;
  business_area: string | null;
  floor: string | null;
  shop_no: string | null;
  amap_poi_id: string | null;
  distance_to_port_m: number | null;
  avg_price_fen: number | null;
  currency: Generated<string>;
  accepts_alipay: Generated<boolean>;
  accepts_wechat: Generated<boolean>;
  accepts_cash: Generated<boolean>;
  accepts_card: Generated<boolean>;
  invoice_supported: Generated<boolean>;
  reservation_supported: Generated<boolean>;
  intro_zh: string | null;
  intro_ru: string | null;
  intro_kk: string | null;
  data_source: Generated<'amap' | 'self' | 'field' | 'admin' | 'import'>;
  source_ref: string | null;
  source_updated_at: Date | null;
  confidence: Generated<number>;
  last_verified_at: Date | null;
  imported_at: Date | null;
  raw_payload: Json | null;
}
export interface MerchantTranslationsTable {
  merchant_id: string;
  locale: AppLocale;
  display_name: string;
  summary: string;
  address_text: string;
  notices: string | null;
}
export interface MerchantOfferingsTable {
  id: Generated<string>;
  merchant_id: string;
  offering_type: OfferingType;
  name_zh: string;
  price_fen: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  attributes: Generated<Json>;
  status: Generated<RecordStatus>;
  sort_order: Generated<number>;
  /** C1：所属菜单/服务分类；null 表示未分类。 */
  menu_category_id: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface MerchantMenuCategoriesTable {
  id: Generated<string>;
  merchant_id: string;
  name_zh: string;
  sort_order: Generated<number>;
  status: Generated<RecordStatus>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface MerchantOfferingTranslationsTable {
  offering_id: string;
  locale: AppLocale;
  name: string;
  description: string | null;
}
export interface MerchantSubscriptionsTable {
  id: Generated<string>;
  merchant_id: string;
  plan_code: SubscriptionPlanCode;
  starts_at: Date | string;
  ends_at: Date | string;
  amount_fen: ColumnType<string, string | number, string | number>;
  status: SubscriptionStatus;
  created_at: Generated<Date>;
}
export interface HotelRoomTypesTable {
  id: Generated<string>;
  merchant_id: string;
  code: string;
  name_zh: string;
  capacity: number;
  bed_type: string | null;
  /** Phase 2：床位数（1-8，NULL = 未录入，禁止从房型名推断）。 */
  bed_count: number | null;
  base_price_fen: ColumnType<string, string | number, string | number>;
  deposit_fen: ColumnType<string, string | number | undefined, string | number>;
  attributes: Generated<Json>;
  status: Generated<RecordStatus>;
  /** 展示字段（V2 新增，nullable）：面积、窗型、吸烟政策、图集。 */
  area_sqm: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  window_type: 'none' | 'inner' | 'outer' | null;
  smoking_policy: 'non_smoking' | 'smoking' | 'both' | null;
  image_urls: Generated<Json>;
  profile_version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface HotelRoomTypeTranslationsTable {
  room_type_id: string;
  locale: AppLocale;
  name: string;
  description: string | null;
}
export interface HotelRoomInventoryTable {
  room_type_id: string;
  inventory_date: Date | string;
  total_rooms: number;
  available_rooms: number;
  held_rooms: Generated<number>;
  price_fen: ColumnType<string, string | number, string | number>;
  version: Generated<number>;
  updated_by: string | null;
  updated_at: Generated<Date>;
  /** 商家维度冗余，用于酒店级聚合查询；历史行已回填。 */
  merchant_id: string | null;
  /** 停售：closed=true 时即使有余量也不可下单。 */
  closed: Generated<boolean>;
}
export interface HotelRatePlanPricesTable {
  rate_plan_id: string;
  inventory_date: Date | string;
  adjustment_fen: ColumnType<string, string | number | undefined, string | number>;
  closed: Generated<boolean>;
  updated_at: Generated<Date>;
}
export interface HotelInventoryBatchesTable {
  id: Generated<string>;
  merchant_id: string;
  room_type_id: string;
  from_date: Date | string;
  to_date: Date | string;
  before_rows: Json;
  after_rows: Json;
  created_by: string | null;
  created_at: Generated<Date>;
  reverted_at: Date | null;
}
export interface HotelProfilesTable {
  merchant_id: string;
  check_in_time: string;
  check_out_time: string;
  deposit_policy_code: Generated<'none' | 'cash_at_hotel' | 'card_preauth' | 'unknown'>;
  pets_policy_code: Generated<'not_allowed' | 'allowed' | 'on_request' | 'unknown'>;
  children_policy_code: Generated<'free_under_6' | 'free_under_12' | 'on_request' | 'not_allowed' | 'unknown'>;
  extra_bed_available: Generated<boolean>;
  /** ARCH_SPEC-detail-pages-v1 §2.3 详情页字段。 */
  origin_drive_minutes: number | null;
  parking_vehicle_class: Generated<'car_only' | 'van' | 'trailer' | 'unknown'>;
  russian_frontdesk_state: Generated<'yes' | 'no' | 'partial' | 'unknown'>;
  hot_water_state: Generated<'all_day' | 'limited' | 'unknown'>;
  deposit_refund_mode: Generated<'original_route'>;
  updated_by: string | null;
  updated_at: Generated<Date>;
}
export interface HotelOrderReviewsTable {
  id: Generated<string>;
  order_id: string;
  merchant_id: string;
  visitor_id: string;
  ratings: Json;
  tags: Generated<string[]>;
  /** 文字评价本期不开放写入（审核未就绪），列保留。 */
  text: string | null;
  status: Generated<'pending' | 'published' | 'hidden'>;
  /** P2-01 审核留痕。 */
  moderation_reason: string | null;
  moderated_at: Date | null;
  moderated_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface HotelRatePlansTable {
  id: Generated<string>;
  merchant_id: string;
  room_type_id: string;
  code: string;
  status: Generated<'active' | 'archived'>;
  meal_type: Generated<'none' | 'breakfast'>;
  breakfast_count: Generated<number>;
  cancellation_policy_code: Generated<'non_refundable' | 'free_before_18_local_day_before' | 'manual_review'>;
  payment_mode: Generated<'online_split' | 'pay_at_hotel'>;
  price_adjustment_fen: ColumnType<string, string | number | undefined, string | number>;
  min_nights: Generated<number>;
  max_nights: number | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface HotelRatePlanTranslationsTable {
  rate_plan_id: string;
  locale: AppLocale;
  name: string;
  cancellation_summary: string | null;
}
export interface ConversationsTable {
  id: Generated<string>;
  visitor_id: string;
  channel: ConversationChannel;
  locale: AppLocale;
  current_intent: string | null;
  state: Generated<string>;
  slot_values: Generated<Json>;
  clarification_count: Generated<number>;
  status: Generated<ConversationStatus>;
  started_at: Generated<Date>;
  ended_at: NullableTimestamp;
  /** 归档时间（P2-7 子项）：被 leads/shopping_requests 引用的过期对话不删除，仅归档。 */
  archived_at: NullableTimestamp;
  updated_at: Generated<Date>;
}
export interface ConversationMessagesTable {
  id: Generated<string>;
  conversation_id: string;
  role: MessageRole;
  locale: AppLocale;
  content_text: string;
  structured_content: Generated<Json>;
  model_name: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  latency_ms: number | null;
  confidence: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  created_at: Generated<Date>;
}
export interface IntentEventsTable {
  id: Generated<string>;
  conversation_id: string;
  message_id: string | null;
  intent: string;
  confidence: ColumnType<string, string | number, string | number>;
  slots: Generated<Json>;
  outcome: 'clarify' | 'choices' | 'fulfilled' | 'fallback' | 'no_result';
  created_at: Generated<Date>;
}
export interface ProfileMemoryFactsTable {
  id: Generated<string>;
  visitor_id: string;
  fact_key: MemoryFactKey;
  fact_value: Json;
  value_locale: AppLocale | null;
  normalized_hash: string | null;
  source_type: MemoryFactSourceType;
  source_message_id: string | null;
  source_entity_type: string | null;
  source_entity_id: string | null;
  confidence: ColumnType<string, string | number, string | number>;
  status: Generated<MemoryFactStatus>;
  observed_at: Date | string;
  confirmed_at: NullableTimestamp;
  expires_at: NullableTimestamp;
  deleted_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface ConversationMemorySummariesTable {
  id: Generated<string>;
  visitor_id: string;
  conversation_id: string;
  summary_locale: AppLocale;
  summary_text: string | null;
  summary_structured: Generated<Json>;
  intent_tags: Generated<string[]>;
  source_last_message_id: string | null;
  source_message_count: number;
  model_name: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  status: Generated<'active' | 'superseded' | 'deleted'>;
  deleted_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  expires_at: Generated<Date>;
}

export interface HotelOrdersTable {
  id: Generated<string>;
  order_no: string;
  visitor_id: string;
  merchant_id: string;
  room_type_id: string;
  check_in_date: Date | string;
  check_out_date: Date | string;
  guest_count: number;
  room_count: number;
  nightly_price_fen: ColumnType<string, string | number, string | number>;
  room_amount_fen: ColumnType<string, string | number, string | number>;
  deposit_fen: ColumnType<string, string | number | undefined, string | number>;
  commission_rate: ColumnType<string, string | number, string | number>;
  commission_fen: ColumnType<string, string | number, string | number>;
  total_payable_fen: ColumnType<string, string | number, string | number>;
  status: HotelOrderStatus;
  hold_expires_at: NullableTimestamp;
  contact_name: string | null;
  contact_phone_ciphertext: ColumnType<Buffer | null, Buffer | string | null | undefined, Buffer | string | null>;
  special_requests: string | null;
  /** 下单当刻的逐日房价快照：[{ date, priceFen }]。 */
  price_snapshot: unknown | null;
  /** V2：价格方案、支付方式、来源与规则快照；历史订单为 null / legacy。 */
  rate_plan_id: string | null;
  payment_mode: 'online_split' | 'pay_at_hotel' | null;
  source: Generated<'self' | 'assisted' | 'legacy'>;
  offer_snapshot: unknown | null;
  cancellation_policy_snapshot: unknown | null;
  arrival_time: string | null;
  confirmed_at: NullableTimestamp;
  checked_out_at: NullableTimestamp;
  merchant_confirmation_expires_at: NullableTimestamp;
  rejection_reason_code: string | null;
  refund_reason_code: string | null;
  amount_due_at_hotel_fen: ColumnType<string, string | number | undefined, string | number>;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface ProductCategoriesTable {
  id: Generated<string>;
  parent_id: string | null;
  code: string;
  name_zh: string;
  active: Generated<boolean>;
}
export interface SourcePlatformsTable {
  code: string;
  display_name: string;
  adapter_key: string;
  enabled: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface ProductsTable {
  id: Generated<string>;
  source_platform: SourcePlatform;
  source_product_id: string;
  category_id: string | null;
  title_zh: string;
  source_url: string;
  image_url: string | null;
  min_price_fen: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  max_price_fen: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  currency: Generated<string>;
  seller_name: string | null;
  attributes: Generated<Json>;
  source_updated_at: NullableTimestamp;
  last_synced_at: Generated<Date>;
  status: Generated<RecordStatus>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface ProductTranslationsTable {
  product_id: string;
  locale: AppLocale;
  title: string;
  description: string | null;
  keywords: Generated<string[]>;
  embedding: ColumnType<string | number[] | null, string | number[] | null | undefined, string | number[] | null>;
  embedding_model: string | null;
  translation_model: string | null;
  content_hash: string;
  search_document: ColumnType<string | null, never, never>;
  updated_at: Generated<Date>;
}
export interface ShoppingRequestsTable {
  id: Generated<string>;
  request_no: string;
  visitor_id: string;
  conversation_id: string | null;
  locale: AppLocale;
  original_text: string;
  normalized_zh: string | null;
  specifications: Generated<Json>;
  budget_min_fen: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  budget_max_fen: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  needed_by: Date | string | null;
  status: Generated<ShoppingRequestStatus>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface ShoppingQuotesTable {
  id: Generated<string>;
  shopping_request_id: string;
  product_id: string | null;
  source_snapshot: Json;
  item_price_fen: ColumnType<string, string | number, string | number>;
  estimated_shipping_fen: ColumnType<string, string | number | undefined, string | number>;
  service_fee_rate: ColumnType<string, string | number, string | number>;
  service_fee_fen: ColumnType<string, string | number, string | number>;
  total_fen: ColumnType<string, string | number, string | number>;
  expires_at: Date | string;
  rank: number;
  selected_at: NullableTimestamp;
  created_at: Generated<Date>;
}
export interface ShoppingOrdersTable {
  id: Generated<string>;
  order_no: string;
  shopping_request_id: string;
  shopping_quote_id: string;
  visitor_id: string;
  fulfiller_merchant_id: string | null;
  goods_amount_fen: ColumnType<string, string | number, string | number>;
  shipping_amount_fen: ColumnType<string, string | number | undefined, string | number>;
  service_fee_fen: ColumnType<string, string | number, string | number>;
  platform_fee_fen: ColumnType<string, string | number, string | number>;
  fulfiller_fee_fen: ColumnType<string, string | number, string | number>;
  total_payable_fen: ColumnType<string, string | number, string | number>;
  payment_mode: PaymentMode;
  source_url: string | null;
  source_link_used: Generated<boolean>;
  pickup_code: string | null;
  pickup_redeemed_at: NullableTimestamp;
  pickup_redeemed_by: string | null;
  external_purchase_no: string | null;
  status: ShoppingOrderStatus;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface JdUnionOrderRowsTable {
  id: Generated<string>;
  order_id: string;
  sku_id: string;
  sku_name: string | null;
  sku_num: ColumnType<number, number | string | undefined, number | string>;
  valid_code: number | null;
  order_time: NullableTimestamp;
  finish_time: NullableTimestamp;
  pay_month: string | null;
  commission_rate: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  estimate_cos_price_fen: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  estimate_fee_fen: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  actual_cos_price_fen: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  actual_fee_fen: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  raw: ColumnType<unknown, unknown | undefined, unknown>;
  synced_at: Generated<Date>;
  created_at: Generated<Date>;
  updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
}
export interface DispatchTasksTable {
  id: Generated<string>;
  shopping_order_id: string;
  assigned_merchant_id: string | null;
  assigned_staff_user_id: string | null;
  status: Generated<DispatchStatus>;
  rejection_reason: string | null;
  due_at: NullableTimestamp;
  accepted_at: NullableTimestamp;
  completed_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface PaymentTransactionsTable {
  id: Generated<string>;
  payment_no: string;
  purpose: PaymentPurpose;
  business_order_id: string;
  payer_visitor_id: string;
  payee_merchant_id: string;
  provider: 'alipay';
  provider_trade_no: string | null;
  amount_fen: ColumnType<string, string | number, string | number>;
  currency: Generated<string>;
  status: Generated<PaymentStatus>;
  idempotency_key: string;
  provider_payload: Generated<Json>;
  paid_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface PaymentSplitsTable {
  id: Generated<string>;
  payment_transaction_id: string;
  recipient_type: SplitRecipientType;
  recipient_account_ref: string;
  amount_fen: ColumnType<string, string | number, string | number>;
  status: Generated<SplitStatus>;
  provider_split_no: string | null;
  failure_reason: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface LeadsTable {
  id: Generated<string>;
  visitor_id: string;
  merchant_id: string;
  conversation_id: string | null;
  lead_type: LeadType;
  source_channel: ConversationChannel;
  effective: boolean | null;
  duration_seconds: number | null;
  metadata: Generated<Json>;
  created_at: Generated<Date>;
}
export interface AnalyticsEventsTable {
  id: Generated<string>;
  event_id: string;
  visitor_id: string | null;
  session_id: string;
  event_name: string;
  channel: string;
  locale: AppLocale | null;
  merchant_id: string | null;
  business_order_id: string | null;
  properties: Generated<Json>;
  occurred_at: Date | string;
  received_at: Generated<Date>;
}
export interface AnalyticsDailyMetricsTable {
  metric_date: Date | string;
  metric_name: string;
  dimensions: Generated<Json>;
  metric_value: ColumnType<string, string | number, string | number>;
  updated_at: Generated<Date>;
}
export interface MarketplaceSyncCursorsTable {
  source_platform: SourcePlatform;
  sync_scope: string;
  cursor_value: string | null;
  last_success_at: NullableTimestamp;
  last_error: string | null;
  updated_at: Generated<Date>;
}
export interface IdempotencyKeysTable {
  scope: string;
  idempotency_key: string;
  request_hash: string;
  response_status: number | null;
  response_body: Json | null;
  resource_id: string | null;
  expires_at: Date | string;
  created_at: Generated<Date>;
}
export interface OutboxEventsTable {
  id: Generated<string>;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: Json;
  occurred_at: Generated<Date>;
  published_at: NullableTimestamp;
  attempt_count: Generated<number>;
}
export interface JobQueueTable {
  id: Generated<string>;
  job_type: string;
  payload: Json;
  status: Generated<JobStatus>;
  priority: Generated<number>;
  run_at: Generated<Date>;
  locked_at: NullableTimestamp;
  locked_by: string | null;
  attempts: Generated<number>;
  max_attempts: Generated<number>;
  last_error: string | null;
  dedupe_key: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface AuditLogsTable {
  id: Generated<string>;
  actor_type: ActorType;
  actor_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  request_id: string | null;
  ip_hash: string | null;
  before_data: Json | null;
  after_data: Json | null;
  created_at: Generated<Date>;
}
/** 迁移账本（migrator 维护，不属于 §6.2 业务表）。 */
export interface SchemaMigrationsTable {
  name: string;
  checksum: string;
  applied_at: Generated<Date>;
  execution_ms: number;
}

export interface PromotionCampaignsTable {
  id: Generated<string>;
  campaign_code: string;
  advertiser_name: string;
  placement: PromotionPlacement;
  status: Generated<PromotionStatus>;
  target_type: PromotionTargetType;
  target_value: string;
  image_url: string | null;
  merchant_id: string | null;
  source_platform_code: string | null;
  priority: Generated<number>;
  starts_at: Date;
  ends_at: Date;
  version: Generated<number>;
  created_by: string | null;
  updated_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface PromotionTranslationsTable {
  campaign_id: string;
  locale: AppLocale;
  sponsor_label: string;
  title: string;
  subtitle: string | null;
  cta_label: string;
}
export interface ProductReviewsTable {
  id: Generated<string>;
  product_id: string;
  visitor_id: string | null;
  order_id: string | null;
  rating: number;
  content: string | null;
  tags: Generated<string[]>;
  status: Generated<'pending' | 'published' | 'hidden'>;
  original_locale: Generated<string>;
  ai_translation_status: Generated<'none' | 'machine_draft' | 'reviewed'>;
  created_at: Generated<Date>;
}

export interface DetailContactConfigsTable {
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  phone: string;
  service_hours: Generated<string>;
  enabled: Generated<boolean>;
  updated_at: Generated<Date>;
}

export interface MerchantReviewsTable {
  id: Generated<string>;
  merchant_id: string;
  order_type: 'hotel' | 'shopping';
  order_id: string;
  visitor_id: string;
  rating: number;
  content: string | null;
  tags: Generated<string[]>;
  status: Generated<'pending' | 'published' | 'hidden'>;
  /** ARCH_SPEC-detail-pages-v1：到店凭证与原文语种。 */
  visit_evidence_type: 'navigation_event' | 'staff_code' | 'order_bound' | null;
  original_locale: Generated<string>;
  ai_translation_status: Generated<'none' | 'machine_draft' | 'reviewed'>;
  created_at: Generated<Date>;
}

export interface MerchantDetailProfilesTable {
  merchant_id: string;
  halal_level: Generated<'certified' | 'self_declared' | 'pending' | 'non_halal'>;
  halal_evidence_ref: string | null;
  large_table_capacity: number | null;
  russian_menu_state: Generated<'yes' | 'no' | 'partial' | 'unknown'>;
  card_payment_state: Generated<'yes' | 'no' | 'partial' | 'unknown'>;
  origin_drive_minutes: number | null;
  checkout_mode: Generated<'pay_merchant' | 'unknown'>;
  metrics_verified_at: Date | null;
  updated_by: string | null;
  updated_at: Generated<Date>;
}

export interface MerchantDetailProfileTranslationsTable {
  merchant_id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  translated_name: string | null;
  route_hint: string | null;
  checkout_disclosure: string | null;
}

export interface HotelProfileTranslationsTable {
  merchant_id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  parking_note: string | null;
  deposit_note: string | null;
}

export interface ProductDetailProfilesTable {
  product_id: string;
  source_item_ref: string;
  source_authorization_status: Generated<'authorized' | 'pending' | 'revoked'>;
  sales_30d: number | null;
  quote_generated_at: Generated<Date>;
  quote_expires_at: Date;
  freight_fen: Generated<string>;
  service_fee_fen: Generated<string>;
  delivery_days_min: number | null;
  delivery_days_max: number | null;
  delivery_point_type: Generated<'hotel_frontdesk' | 'cooperation_zone_point' | 'unknown'>;
  updated_by: string | null;
  updated_at: Generated<Date>;
}

export interface ProductDetailTranslationsTable {
  product_id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  translated_title: string | null;
  recommendation_reason: string | null;
  delivery_note: string | null;
  translation_status: Generated<'human' | 'machine_draft' | 'fallback_zh'>;
}

export interface ProductSkusTable {
  id: Generated<string>;
  product_id: string;
  source_sku_ref: string;
  price_fen: string;
  stock_state: Generated<'available' | 'low' | 'unavailable' | 'unknown'>;
  sort_order: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ProductSkuTranslationsTable {
  sku_id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  label: string;
  plain_hint: string | null;
}

export interface ProductAttributesTable {
  id: Generated<string>;
  product_id: string;
  attribute_code: string;
  sort_order: Generated<number>;
}

export interface ProductAttributeTranslationsTable {
  attribute_id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  name: string;
  value: string;
  unit: string | null;
}

export interface ProductDisclosuresTable {
  id: Generated<string>;
  product_id: string;
  disclosure_code: string;
  required_ack: Generated<boolean>;
  sort_order: Generated<number>;
}

export interface ProductDisclosureTranslationsTable {
  disclosure_id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  text: string;
}

export interface ProductSearchLeadsTable {
  id: Generated<string>;
  product_id: string;
  visitor_id: string | null;
  selected_sku_id: string | null;
  sku_uncertain: Generated<boolean>;
  budget_fen: string | null;
  delivery_point_type: Generated<'hotel_frontdesk' | 'cooperation_zone_point' | 'unknown'>;
  hotel_ref: string | null;
  contact_phone_ciphertext: Buffer | null;
  note: string | null;
  status: Generated<'new' | 'contacted' | 'closed' | 'expired'>;
  expires_at: Date;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface MerchantConsultationLeadsTable {
  id: Generated<string>;
  merchant_id: string;
  visitor_id: string | null;
  headcount: number;
  budget_fen: string | null;
  preference_tags: Generated<string[]>;
  contact_phone_ciphertext: Buffer | null;
  note: string | null;
  status: Generated<'new' | 'contacted' | 'closed' | 'expired'>;
  expires_at: Date;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface Database {
  visitors: VisitorsTable;
  user_identities: UserIdentitiesTable;
  user_profiles: UserProfilesTable;
  staff_users: StaffUsersTable;
  staff_refresh_tokens: StaffRefreshTokensTable;
  merchants: MerchantsTable;
  merchant_categories: MerchantCategoriesTable;
  merchant_translations: MerchantTranslationsTable;
  merchant_offerings: MerchantOfferingsTable;
  merchant_menu_categories: MerchantMenuCategoriesTable;
  merchant_offering_translations: MerchantOfferingTranslationsTable;
  merchant_subscriptions: MerchantSubscriptionsTable;
  hotel_room_types: HotelRoomTypesTable;
  hotel_room_type_translations: HotelRoomTypeTranslationsTable;
  hotel_room_inventory: HotelRoomInventoryTable;
  conversations: ConversationsTable;
  conversation_messages: ConversationMessagesTable;
  intent_events: IntentEventsTable;
  profile_memory_facts: ProfileMemoryFactsTable;
  conversation_memory_summaries: ConversationMemorySummariesTable;
  hotel_orders: HotelOrdersTable;
  hotel_rate_plans: HotelRatePlansTable;
  hotel_order_reviews: HotelOrderReviewsTable;
  hotel_profiles: HotelProfilesTable;
  hotel_profile_translations: HotelProfileTranslationsTable;
  merchant_detail_profiles: MerchantDetailProfilesTable;
  merchant_detail_profile_translations: MerchantDetailProfileTranslationsTable;
  merchant_consultation_leads: MerchantConsultationLeadsTable;
  merchant_reviews: MerchantReviewsTable;
  product_reviews: ProductReviewsTable;
  detail_contact_configs: DetailContactConfigsTable;
  product_detail_profiles: ProductDetailProfilesTable;
  product_detail_translations: ProductDetailTranslationsTable;
  product_skus: ProductSkusTable;
  product_sku_translations: ProductSkuTranslationsTable;
  product_attributes: ProductAttributesTable;
  product_attribute_translations: ProductAttributeTranslationsTable;
  product_disclosures: ProductDisclosuresTable;
  product_disclosure_translations: ProductDisclosureTranslationsTable;
  product_search_leads: ProductSearchLeadsTable;
  hotel_inventory_batches: HotelInventoryBatchesTable;
  hotel_rate_plan_prices: HotelRatePlanPricesTable;
  hotel_rate_plan_translations: HotelRatePlanTranslationsTable;
  product_categories: ProductCategoriesTable;
  source_platforms: SourcePlatformsTable;
  products: ProductsTable;
  product_translations: ProductTranslationsTable;
  shopping_requests: ShoppingRequestsTable;
  shopping_quotes: ShoppingQuotesTable;
  shopping_orders: ShoppingOrdersTable;
  dispatch_tasks: DispatchTasksTable;
  payment_transactions: PaymentTransactionsTable;
  payment_splits: PaymentSplitsTable;
  leads: LeadsTable;
  analytics_events: AnalyticsEventsTable;
  analytics_daily_metrics: AnalyticsDailyMetricsTable;
  marketplace_sync_cursors: MarketplaceSyncCursorsTable;
  jd_union_order_rows: JdUnionOrderRowsTable;
  idempotency_keys: IdempotencyKeysTable;
  outbox_events: OutboxEventsTable;
  job_queue: JobQueueTable;
  audit_logs: AuditLogsTable;
  schema_migrations: SchemaMigrationsTable;
  ride_vehicles: RideVehiclesTable;
  ride_requests: RideRequestsTable;
  ride_contact_events: RideContactEventsTable;
  ride_complaints: RideComplaintsTable;
  ride_request_positions: RideRequestPositionsTable;
  promotion_campaigns: PromotionCampaignsTable;
  promotion_translations: PromotionTranslationsTable;
}

/** §6.2 DDL + 已冻结增量迁移定义的业务表（不含 schema_migrations）。 */
export const DOMAIN_TABLES = [
  'visitors',
  'user_identities',
  'user_profiles',
  'staff_users',
  'staff_refresh_tokens',
  'merchants',
  'merchant_translations',
  'merchant_offerings',
  'merchant_menu_categories',
  'merchant_offering_translations',
  'merchant_subscriptions',
  'hotel_room_types',
  'hotel_room_type_translations',
  'hotel_room_inventory',
  'conversations',
  'conversation_messages',
  'intent_events',
  'profile_memory_facts',
  'conversation_memory_summaries',
  'hotel_orders',
  'product_categories',
  'source_platforms',
  'products',
  'product_translations',
  'shopping_requests',
  'shopping_quotes',
  'shopping_orders',
  'dispatch_tasks',
  'payment_transactions',
  'payment_splits',
  'leads',
  'analytics_events',
  'analytics_daily_metrics',
  'marketplace_sync_cursors',
  'jd_union_order_rows',
  'idempotency_keys',
  'outbox_events',
  'job_queue',
  'audit_logs',
  'promotion_campaigns',
  'promotion_translations',
] as const satisfies readonly (keyof Database)[];

export type DomainTableName = (typeof DOMAIN_TABLES)[number];
export type VisitorRow = Selectable<VisitorsTable>;
export type VisitorInsert = Insertable<VisitorsTable>;
export type VisitorUpdate = Updateable<VisitorsTable>;
export type UserIdentityRow = Selectable<UserIdentitiesTable>;
export type UserIdentityInsert = Insertable<UserIdentitiesTable>;
export type UserProfileRow = Selectable<UserProfilesTable>;
export type StaffUserRow = Selectable<StaffUsersTable>;
export type StaffUserInsert = Insertable<StaffUsersTable>;
export type StaffRefreshTokenRow = Selectable<StaffRefreshTokensTable>;
export type AuditLogRow = Selectable<AuditLogsTable>;
export type AuditLogInsert = Insertable<AuditLogsTable>;
export type IdempotencyKeyRow = Selectable<IdempotencyKeysTable>;
