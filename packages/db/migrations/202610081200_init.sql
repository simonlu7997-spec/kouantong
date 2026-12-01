-- 口岸通 migration 202610081200_init —— 内容为 ARCH_SPEC v1.0 §6.2 DDL 的逐字落地，
-- 仅含一处已登记的偏差（阻塞性缺陷修复，待 ARCH_SPEC 回填为 v1.0.1）：
--
--   偏差 1：PostgreSQL 16 中 array_to_string(anyarray, text) 的 provolatile = stable，
--           不能用于 GENERATED ALWAYS AS (...) STORED（报 42P17 generation expression is not immutable）。
--           因此新增 IMMUTABLE 包装函数 ktt_array_to_string_immutable(text[], text)，
--           并在 product_translations.search_document 的生成表达式中改用它。
--           列定义、GIN 索引、检索语义与 §6.2 完全一致。
--
-- 除上述偏差外，其余语句与 §6.2 DDL 逐字一致（由 migrator 单测校验）。
BEGIN;

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE app_locale AS ENUM ('zh-CN', 'ru-RU', 'kk-KZ');
CREATE TYPE staff_role AS ENUM ('merchant_staff', 'merchant_admin', 'operator', 'super_admin');
CREATE TYPE merchant_category AS ENUM ('hotel', 'restaurant', 'leisure', 'shopping_fulfiller');
CREATE TYPE record_status AS ENUM ('draft', 'pending_review', 'active', 'suspended', 'archived');
CREATE TYPE conversation_status AS ENUM ('active', 'completed', 'human_fallback', 'expired');
CREATE TYPE message_role AS ENUM ('user', 'assistant', 'tool', 'system');
CREATE TYPE hotel_order_status AS ENUM ('pending_inventory', 'pending_payment', 'paid', 'merchant_confirmed', 'checked_in', 'completed', 'cancelled', 'refund_pending', 'refunded', 'expired');
CREATE TYPE shopping_request_status AS ENUM ('clarifying', 'searching', 'quoted', 'selected', 'dispatched', 'closed', 'cancelled');
CREATE TYPE shopping_order_status AS ENUM ('pending_quote', 'pending_payment', 'paid', 'merchant_ordering', 'shipped_to_merchant', 'received_by_merchant', 'ready_for_pickup', 'delivered', 'cancelled', 'refund_pending', 'refunded');
CREATE TYPE dispatch_status AS ENUM ('pending', 'assigned', 'accepted', 'rejected', 'in_progress', 'completed', 'cancelled');
CREATE TYPE payment_status AS ENUM ('created', 'pending', 'succeeded', 'failed', 'closed', 'refund_pending', 'refunded');
CREATE TYPE payment_purpose AS ENUM ('hotel_room', 'shopping_goods_service');
CREATE TYPE split_status AS ENUM ('pending', 'processing', 'succeeded', 'failed', 'reversed');
CREATE TYPE lead_type AS ENUM ('phone', 'navigation', 'booking_interest', 'product_interest');
CREATE TYPE job_status AS ENUM ('queued', 'running', 'succeeded', 'failed', 'dead');

CREATE TABLE visitors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  preferred_locale app_locale NOT NULL DEFAULT 'ru-RU',
  profile_consent_at timestamptz,
  consent_revoked_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  identity_type text NOT NULL CHECK (identity_type IN ('visitor_cookie', 'alipay_user_id', 'phone_cn', 'phone_kz')),
  identity_hash char(64) NOT NULL,
  identity_ciphertext bytea,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (identity_type, identity_hash)
);
CREATE INDEX idx_user_identities_visitor ON user_identities(visitor_id);

CREATE TABLE user_profiles (
  visitor_id uuid PRIMARY KEY REFERENCES visitors(id) ON DELETE CASCADE,
  route_text text,
  vehicle_type text,
  price_band text CHECK (price_band IS NULL OR price_band IN ('budget', 'mid', 'premium')),
  visit_frequency text,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid,
  username citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role staff_role NOT NULL,
  display_name text NOT NULL,
  totp_secret_ciphertext bytea,
  failed_login_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  status record_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_user_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  token_hash char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  replaced_by_id uuid REFERENCES staff_refresh_tokens(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE merchants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category merchant_category NOT NULL,
  legal_name text NOT NULL,
  display_name text NOT NULL,
  contact_phone_ciphertext bytea,
  contact_phone_hash char(64),
  address_text text NOT NULL,
  longitude numeric(10,7),
  latitude numeric(10,7),
  price_band text CHECK (price_band IS NULL OR price_band IN ('budget', 'mid', 'premium')),
  supports_kazakh boolean NOT NULL DEFAULT false,
  supports_russian boolean NOT NULL DEFAULT false,
  halal boolean NOT NULL DEFAULT false,
  parking_tags text[] NOT NULL DEFAULT '{}',
  business_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  feature_tags text[] NOT NULL DEFAULT '{}',
  alipay_account_ref text,
  verification_status record_status NOT NULL DEFAULT 'pending_review',
  status record_status NOT NULL DEFAULT 'draft',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((longitude IS NULL AND latitude IS NULL) OR (longitude BETWEEN -180 AND 180 AND latitude BETWEEN -90 AND 90))
);
ALTER TABLE staff_users ADD CONSTRAINT fk_staff_merchant FOREIGN KEY (merchant_id) REFERENCES merchants(id) ON DELETE SET NULL;
CREATE INDEX idx_merchants_category_status ON merchants(category, status);
CREATE INDEX idx_merchants_tags ON merchants USING gin(feature_tags);

CREATE TABLE merchant_translations (
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  locale app_locale NOT NULL,
  display_name text NOT NULL,
  summary text NOT NULL,
  address_text text NOT NULL,
  notices text,
  PRIMARY KEY (merchant_id, locale)
);

CREATE TABLE merchant_offerings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  offering_type text NOT NULL CHECK (offering_type IN ('menu_item', 'leisure_service', 'hotel_service')),
  name_zh text NOT NULL,
  price_fen bigint CHECK (price_fen IS NULL OR price_fen >= 0),
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  status record_status NOT NULL DEFAULT 'active',
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_merchant_offerings_merchant ON merchant_offerings(merchant_id, status);

CREATE TABLE merchant_offering_translations (
  offering_id uuid NOT NULL REFERENCES merchant_offerings(id) ON DELETE CASCADE,
  locale app_locale NOT NULL,
  name text NOT NULL,
  description text,
  PRIMARY KEY (offering_id, locale)
);

CREATE TABLE merchant_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  plan_code text NOT NULL CHECK (plan_code IN ('basic_99', 'priority_199', 'premium_299')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  amount_fen bigint NOT NULL CHECK (amount_fen >= 0),
  status text NOT NULL CHECK (status IN ('pending', 'active', 'expired', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX idx_merchant_subscriptions_active ON merchant_subscriptions(merchant_id, ends_at DESC);

CREATE TABLE hotel_room_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  code text NOT NULL,
  name_zh text NOT NULL,
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 20),
  bed_type text,
  base_price_fen bigint NOT NULL CHECK (base_price_fen >= 0),
  deposit_fen bigint NOT NULL DEFAULT 0 CHECK (deposit_fen >= 0),
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  status record_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, code)
);

CREATE TABLE hotel_room_type_translations (
  room_type_id uuid NOT NULL REFERENCES hotel_room_types(id) ON DELETE CASCADE,
  locale app_locale NOT NULL,
  name text NOT NULL,
  description text,
  PRIMARY KEY (room_type_id, locale)
);

CREATE TABLE hotel_room_inventory (
  room_type_id uuid NOT NULL REFERENCES hotel_room_types(id) ON DELETE CASCADE,
  inventory_date date NOT NULL,
  total_rooms integer NOT NULL CHECK (total_rooms >= 0),
  available_rooms integer NOT NULL CHECK (available_rooms >= 0),
  held_rooms integer NOT NULL DEFAULT 0 CHECK (held_rooms >= 0),
  price_fen bigint NOT NULL CHECK (price_fen >= 0),
  version integer NOT NULL DEFAULT 1,
  updated_by uuid REFERENCES staff_users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_type_id, inventory_date),
  CHECK (available_rooms + held_rooms <= total_rooms)
);
CREATE INDEX idx_inventory_date_available ON hotel_room_inventory(inventory_date, available_rooms);

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('h5', 'alipay_mini', 'admin_assist')),
  locale app_locale NOT NULL,
  current_intent text,
  state text NOT NULL DEFAULT 'listening',
  slot_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  clarification_count integer NOT NULL DEFAULT 0,
  status conversation_status NOT NULL DEFAULT 'active',
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_conversations_visitor ON conversations(visitor_id, started_at DESC);

CREATE TABLE conversation_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role message_role NOT NULL,
  locale app_locale NOT NULL,
  content_text text NOT NULL,
  structured_content jsonb NOT NULL DEFAULT '{}'::jsonb,
  model_name text,
  prompt_tokens integer,
  completion_tokens integer,
  latency_ms integer,
  confidence numeric(5,4),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_messages_conversation ON conversation_messages(conversation_id, created_at);

CREATE TABLE intent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id uuid REFERENCES conversation_messages(id) ON DELETE SET NULL,
  intent text NOT NULL,
  confidence numeric(5,4) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  slots jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome text NOT NULL CHECK (outcome IN ('clarify', 'choices', 'fulfilled', 'fallback', 'no_result')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hotel_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no text NOT NULL UNIQUE,
  visitor_id uuid NOT NULL REFERENCES visitors(id),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  room_type_id uuid NOT NULL REFERENCES hotel_room_types(id),
  check_in_date date NOT NULL,
  check_out_date date NOT NULL,
  guest_count integer NOT NULL CHECK (guest_count BETWEEN 1 AND 20),
  room_count integer NOT NULL CHECK (room_count BETWEEN 1 AND 10),
  nightly_price_fen bigint NOT NULL CHECK (nightly_price_fen >= 0),
  room_amount_fen bigint NOT NULL CHECK (room_amount_fen >= 0),
  deposit_fen bigint NOT NULL DEFAULT 0 CHECK (deposit_fen >= 0),
  commission_rate numeric(6,5) NOT NULL CHECK (commission_rate BETWEEN 0 AND 1),
  commission_fen bigint NOT NULL CHECK (commission_fen >= 0),
  total_payable_fen bigint NOT NULL CHECK (total_payable_fen >= 0),
  status hotel_order_status NOT NULL,
  hold_expires_at timestamptz,
  contact_name text,
  contact_phone_ciphertext bytea,
  special_requests text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (check_out_date > check_in_date)
);
CREATE INDEX idx_hotel_orders_visitor ON hotel_orders(visitor_id, created_at DESC);
CREATE INDEX idx_hotel_orders_merchant ON hotel_orders(merchant_id, status, created_at DESC);

CREATE TABLE product_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES product_categories(id),
  code text NOT NULL UNIQUE,
  name_zh text NOT NULL,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_platform text NOT NULL CHECK (source_platform IN ('1688', 'taobao')),
  source_product_id text NOT NULL,
  category_id uuid REFERENCES product_categories(id),
  title_zh text NOT NULL,
  source_url text NOT NULL,
  image_url text,
  min_price_fen bigint CHECK (min_price_fen IS NULL OR min_price_fen >= 0),
  max_price_fen bigint CHECK (max_price_fen IS NULL OR max_price_fen >= min_price_fen),
  currency char(3) NOT NULL DEFAULT 'CNY',
  seller_name text,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_updated_at timestamptz,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  status record_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_platform, source_product_id)
);
CREATE INDEX idx_products_category_status ON products(category_id, status);

-- 偏差 1 相关：IMMUTABLE 包装函数（见文件头说明）。
CREATE FUNCTION ktt_array_to_string_immutable(arr text[], sep text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $ktt$ SELECT array_to_string(arr, sep) $ktt$;
CREATE TABLE product_translations (
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  locale app_locale NOT NULL,
  title text NOT NULL,
  description text,
  keywords text[] NOT NULL DEFAULT '{}',
  embedding vector(1024),
  embedding_model text,
  translation_model text,
  content_hash char(64) NOT NULL,
  search_document tsvector GENERATED ALWAYS AS (
    to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(description, '') || ' ' || ktt_array_to_string_immutable(keywords, ' '))
  ) STORED,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, locale)
);
CREATE INDEX idx_product_translation_fts ON product_translations USING gin(search_document);
CREATE INDEX idx_product_embedding_zh ON product_translations USING hnsw (embedding vector_cosine_ops) WHERE locale = 'zh-CN' AND embedding IS NOT NULL;
CREATE INDEX idx_product_embedding_ru ON product_translations USING hnsw (embedding vector_cosine_ops) WHERE locale = 'ru-RU' AND embedding IS NOT NULL;
CREATE INDEX idx_product_embedding_kk ON product_translations USING hnsw (embedding vector_cosine_ops) WHERE locale = 'kk-KZ' AND embedding IS NOT NULL;

CREATE TABLE shopping_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no text NOT NULL UNIQUE,
  visitor_id uuid NOT NULL REFERENCES visitors(id),
  conversation_id uuid REFERENCES conversations(id),
  locale app_locale NOT NULL,
  original_text text NOT NULL,
  normalized_zh text,
  specifications jsonb NOT NULL DEFAULT '{}'::jsonb,
  budget_min_fen bigint CHECK (budget_min_fen IS NULL OR budget_min_fen >= 0),
  budget_max_fen bigint CHECK (budget_max_fen IS NULL OR budget_max_fen >= budget_min_fen),
  needed_by date,
  status shopping_request_status NOT NULL DEFAULT 'clarifying',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shopping_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shopping_request_id uuid NOT NULL REFERENCES shopping_requests(id) ON DELETE CASCADE,
  product_id uuid REFERENCES products(id),
  source_snapshot jsonb NOT NULL,
  item_price_fen bigint NOT NULL CHECK (item_price_fen >= 0),
  estimated_shipping_fen bigint NOT NULL DEFAULT 0 CHECK (estimated_shipping_fen >= 0),
  service_fee_rate numeric(6,5) NOT NULL CHECK (service_fee_rate BETWEEN 0 AND 1),
  service_fee_fen bigint NOT NULL CHECK (service_fee_fen >= 0),
  total_fen bigint NOT NULL CHECK (total_fen >= 0),
  expires_at timestamptz NOT NULL,
  rank integer NOT NULL CHECK (rank > 0),
  selected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_shopping_quotes_request ON shopping_quotes(shopping_request_id, rank);

CREATE TABLE shopping_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no text NOT NULL UNIQUE,
  shopping_request_id uuid NOT NULL UNIQUE REFERENCES shopping_requests(id),
  shopping_quote_id uuid NOT NULL REFERENCES shopping_quotes(id),
  visitor_id uuid NOT NULL REFERENCES visitors(id),
  fulfiller_merchant_id uuid REFERENCES merchants(id),
  goods_amount_fen bigint NOT NULL CHECK (goods_amount_fen >= 0),
  shipping_amount_fen bigint NOT NULL DEFAULT 0 CHECK (shipping_amount_fen >= 0),
  service_fee_fen bigint NOT NULL CHECK (service_fee_fen >= 0),
  platform_fee_fen bigint NOT NULL CHECK (platform_fee_fen >= 0),
  fulfiller_fee_fen bigint NOT NULL CHECK (fulfiller_fee_fen >= 0),
  total_payable_fen bigint NOT NULL CHECK (total_payable_fen >= 0),
  payment_mode text NOT NULL CHECK (payment_mode IN ('alipay_split', 'merchant_direct')),
  external_purchase_no text,
  status shopping_order_status NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (platform_fee_fen + fulfiller_fee_fen = service_fee_fen)
);
CREATE INDEX idx_shopping_orders_visitor ON shopping_orders(visitor_id, created_at DESC);

CREATE TABLE dispatch_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shopping_order_id uuid NOT NULL REFERENCES shopping_orders(id) ON DELETE CASCADE,
  assigned_merchant_id uuid REFERENCES merchants(id),
  assigned_staff_user_id uuid REFERENCES staff_users(id),
  status dispatch_status NOT NULL DEFAULT 'pending',
  rejection_reason text,
  due_at timestamptz,
  accepted_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_dispatch_status ON dispatch_tasks(status, due_at);

CREATE TABLE payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_no text NOT NULL UNIQUE,
  purpose payment_purpose NOT NULL,
  business_order_id uuid NOT NULL,
  payer_visitor_id uuid NOT NULL REFERENCES visitors(id),
  payee_merchant_id uuid NOT NULL REFERENCES merchants(id),
  provider text NOT NULL CHECK (provider = 'alipay'),
  provider_trade_no text UNIQUE,
  amount_fen bigint NOT NULL CHECK (amount_fen >= 0),
  currency char(3) NOT NULL DEFAULT 'CNY',
  status payment_status NOT NULL DEFAULT 'created',
  idempotency_key text NOT NULL UNIQUE,
  provider_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_payment_business_order ON payment_transactions(purpose, business_order_id);

CREATE TABLE payment_splits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_transaction_id uuid NOT NULL REFERENCES payment_transactions(id) ON DELETE CASCADE,
  recipient_type text NOT NULL CHECK (recipient_type IN ('merchant', 'platform', 'fulfiller')),
  recipient_account_ref text NOT NULL,
  amount_fen bigint NOT NULL CHECK (amount_fen >= 0),
  status split_status NOT NULL DEFAULT 'pending',
  provider_split_no text UNIQUE,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL REFERENCES visitors(id),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  conversation_id uuid REFERENCES conversations(id),
  lead_type lead_type NOT NULL,
  source_channel text NOT NULL CHECK (source_channel IN ('h5', 'alipay_mini', 'admin_assist')),
  effective boolean,
  duration_seconds integer CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_leads_merchant_created ON leads(merchant_id, created_at DESC);

CREATE TABLE analytics_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL UNIQUE,
  visitor_id uuid REFERENCES visitors(id) ON DELETE SET NULL,
  session_id uuid NOT NULL,
  event_name text NOT NULL,
  channel text NOT NULL,
  locale app_locale,
  merchant_id uuid REFERENCES merchants(id) ON DELETE SET NULL,
  business_order_id uuid,
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_analytics_name_time ON analytics_events(event_name, occurred_at DESC);
CREATE INDEX idx_analytics_visitor_time ON analytics_events(visitor_id, occurred_at DESC);

CREATE TABLE analytics_daily_metrics (
  metric_date date NOT NULL,
  metric_name text NOT NULL,
  dimensions jsonb NOT NULL DEFAULT '{}'::jsonb,
  metric_value numeric(20,4) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (metric_date, metric_name, dimensions)
);

CREATE TABLE marketplace_sync_cursors (
  source_platform text NOT NULL CHECK (source_platform IN ('1688', 'taobao')),
  sync_scope text NOT NULL,
  cursor_value text,
  last_success_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_platform, sync_scope)
);

CREATE TABLE idempotency_keys (
  scope text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash char(64) NOT NULL,
  response_status integer,
  response_body jsonb,
  resource_id uuid,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, idempotency_key)
);

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0
);
CREATE INDEX idx_outbox_unpublished ON outbox_events(occurred_at) WHERE published_at IS NULL;

CREATE TABLE job_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type text NOT NULL,
  payload jsonb NOT NULL,
  status job_status NOT NULL DEFAULT 'queued',
  priority integer NOT NULL DEFAULT 100,
  run_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  last_error text,
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_job_dedupe_active ON job_queue(job_type, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'running');
CREATE INDEX idx_job_claim ON job_queue(status, run_at, priority);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type text NOT NULL CHECK (actor_type IN ('staff', 'visitor', 'system')),
  actor_id uuid,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id uuid,
  request_id uuid,
  ip_hash char(64),
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_resource ON audit_logs(resource_type, resource_id, created_at DESC);
CREATE INDEX idx_audit_actor ON audit_logs(actor_type, actor_id, created_at DESC);

COMMIT;
