-- ARCH_SPEC-detail-pages-v1 §2：三类详情页数据模型。
--
-- 约束：
--  - 只追加，不改既有迁移。
--  - 不存证件、银行卡、验证码、精确经纬度、完整地址。
--  - 金额一律 bigint 分；三语走独立翻译表或 *_zh/_ru/_kk 列。
--  - 未授权图片不得发布到 C 端，授权状态在后台强制填写。

-- ── 商户详情 ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS merchant_detail_profiles (
  merchant_id           uuid PRIMARY KEY REFERENCES merchants(id) ON DELETE CASCADE,
  halal_level           text NOT NULL DEFAULT 'pending'
                          CHECK (halal_level IN ('certified', 'self_declared', 'pending', 'non_halal')),
  -- 证照引用编号，不存证件图片或持有人信息；公开范围受控。
  halal_evidence_ref    text,
  large_table_capacity  smallint CHECK (large_table_capacity IS NULL OR large_table_capacity BETWEEN 1 AND 99),
  russian_menu_state    text NOT NULL DEFAULT 'unknown'
                          CHECK (russian_menu_state IN ('yes', 'no', 'partial', 'unknown')),
  card_payment_state    text NOT NULL DEFAULT 'unknown'
                          CHECK (card_payment_state IN ('yes', 'no', 'partial', 'unknown')),
  origin_drive_minutes  smallint CHECK (origin_drive_minutes IS NULL OR origin_drive_minutes BETWEEN 0 AND 180),
  checkout_mode         text NOT NULL DEFAULT 'pay_merchant'
                          CHECK (checkout_mode IN ('pay_merchant', 'unknown')),
  metrics_verified_at   timestamptz,
  updated_by            uuid REFERENCES staff_users(id),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_merchant_detail_profiles_halal
  ON merchant_detail_profiles (halal_level);

CREATE TABLE IF NOT EXISTS merchant_detail_profile_translations (
  merchant_id         uuid NOT NULL REFERENCES merchant_detail_profiles(merchant_id) ON DELETE CASCADE,
  locale              app_locale NOT NULL,
  translated_name     text,
  route_hint          varchar(160),
  checkout_disclosure varchar(240),
  PRIMARY KEY (merchant_id, locale)
);

ALTER TABLE merchant_media
  ADD COLUMN IF NOT EXISTS scene_type text NOT NULL DEFAULT 'gallery'
    CHECK (scene_type IN ('storefront', 'interior', 'dish', 'route_landmark', 'room', 'bathroom', 'parking', 'gallery')),
  ADD COLUMN IF NOT EXISTS authorization_status text NOT NULL DEFAULT 'pending'
    CHECK (authorization_status IN ('authorized', 'pending', 'revoked'));

CREATE INDEX IF NOT EXISTS idx_merchant_media_scene
  ON merchant_media (merchant_id, scene_type, sort_order);

ALTER TABLE merchant_offerings
  ADD COLUMN IF NOT EXISTS portion_hint_code text,
  ADD COLUMN IF NOT EXISTS duration_minutes integer CHECK (duration_minutes IS NULL OR duration_minutes > 0);

ALTER TABLE merchant_reviews
  ADD COLUMN IF NOT EXISTS visit_evidence_type text
    CHECK (visit_evidence_type IS NULL OR visit_evidence_type IN ('navigation_event', 'staff_code', 'order_bound')),
  ADD COLUMN IF NOT EXISTS original_locale text NOT NULL DEFAULT 'zh-CN',
  ADD COLUMN IF NOT EXISTS ai_translation_status text NOT NULL DEFAULT 'none'
    CHECK (ai_translation_status IN ('none', 'machine_draft', 'reviewed'));

-- ── 酒店详情 ────────────────────────────────────────────────────────────
ALTER TABLE hotel_profiles
  ADD COLUMN IF NOT EXISTS origin_drive_minutes smallint
    CHECK (origin_drive_minutes IS NULL OR origin_drive_minutes BETWEEN 0 AND 180),
  ADD COLUMN IF NOT EXISTS parking_vehicle_class text NOT NULL DEFAULT 'unknown'
    CHECK (parking_vehicle_class IN ('car_only', 'van', 'trailer', 'unknown')),
  ADD COLUMN IF NOT EXISTS russian_frontdesk_state text NOT NULL DEFAULT 'unknown'
    CHECK (russian_frontdesk_state IN ('yes', 'no', 'partial', 'unknown')),
  ADD COLUMN IF NOT EXISTS hot_water_state text NOT NULL DEFAULT 'unknown'
    CHECK (hot_water_state IN ('all_day', 'limited', 'unknown')),
  ADD COLUMN IF NOT EXISTS deposit_refund_mode text NOT NULL DEFAULT 'original_route'
    CHECK (deposit_refund_mode = 'original_route');

CREATE TABLE IF NOT EXISTS hotel_profile_translations (
  merchant_id  uuid NOT NULL REFERENCES hotel_profiles(merchant_id) ON DELETE CASCADE,
  locale       app_locale NOT NULL,
  parking_note varchar(160),
  deposit_note varchar(240),
  PRIMARY KEY (merchant_id, locale)
);

ALTER TABLE hotel_room_types
  ADD COLUMN IF NOT EXISTS driver_room_class text
    CHECK (driver_room_class IS NULL OR driver_room_class IN ('bed', 'room', 'hourly')),
  ADD COLUMN IF NOT EXISTS floor_area_sqm numeric(6, 2) CHECK (floor_area_sqm IS NULL OR floor_area_sqm > 0),
  ADD COLUMN IF NOT EXISTS bathroom_type text
    CHECK (bathroom_type IS NULL OR bathroom_type IN ('private', 'shared', 'unknown'));

ALTER TABLE hotel_order_reviews
  ADD COLUMN IF NOT EXISTS original_locale text NOT NULL DEFAULT 'zh-CN',
  ADD COLUMN IF NOT EXISTS translated_text text,
  ADD COLUMN IF NOT EXISTS translation_provider text,
  ADD COLUMN IF NOT EXISTS translation_reviewed boolean NOT NULL DEFAULT false;

-- ── 商品详情（代搜）────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS product_detail_profiles (
  product_id               uuid PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  -- 来源引用只存平台侧标识，不存含敏感参数的查询串。
  source_item_ref          text NOT NULL,
  source_authorization_status text NOT NULL DEFAULT 'pending'
                             CHECK (source_authorization_status IN ('authorized', 'pending', 'revoked')),
  sales_30d                integer CHECK (sales_30d IS NULL OR sales_30d >= 0),
  quote_generated_at       timestamptz NOT NULL DEFAULT now(),
  quote_expires_at         timestamptz NOT NULL,
  freight_fen              bigint NOT NULL DEFAULT 0 CHECK (freight_fen >= 0),
  service_fee_fen          bigint NOT NULL DEFAULT 0 CHECK (service_fee_fen >= 0),
  delivery_days_min        smallint CHECK (delivery_days_min IS NULL OR delivery_days_min >= 0),
  delivery_days_max        smallint CHECK (delivery_days_max IS NULL OR delivery_days_max >= 0),
  delivery_point_type      text NOT NULL DEFAULT 'hotel_frontdesk'
                             CHECK (delivery_point_type IN ('hotel_frontdesk', 'cooperation_zone_point', 'unknown')),
  updated_by               uuid REFERENCES staff_users(id),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_product_detail_delivery_days
    CHECK (delivery_days_min IS NULL OR delivery_days_max IS NULL OR delivery_days_min <= delivery_days_max),
  CONSTRAINT ck_product_detail_quote_window CHECK (quote_expires_at > quote_generated_at)
);

CREATE INDEX IF NOT EXISTS idx_product_detail_profiles_quote
  ON product_detail_profiles (quote_expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_product_detail_profiles_source_ref
  ON product_detail_profiles (source_item_ref);

CREATE TABLE IF NOT EXISTS product_detail_translations (
  product_id          uuid NOT NULL REFERENCES product_detail_profiles(product_id) ON DELETE CASCADE,
  locale              app_locale NOT NULL,
  translated_title    text,
  recommendation_reason varchar(320),
  delivery_note       varchar(240),
  translation_status  text NOT NULL DEFAULT 'machine_draft'
                        CHECK (translation_status IN ('human', 'machine_draft', 'fallback_zh')),
  PRIMARY KEY (product_id, locale)
);

CREATE TABLE IF NOT EXISTS product_skus (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id      uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  source_sku_ref  text NOT NULL,
  price_fen       bigint NOT NULL CHECK (price_fen >= 0),
  stock_state     text NOT NULL DEFAULT 'unknown'
                    CHECK (stock_state IN ('available', 'low', 'unavailable', 'unknown')),
  sort_order      integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, source_sku_ref)
);

CREATE TABLE IF NOT EXISTS product_sku_translations (
  sku_id      uuid NOT NULL REFERENCES product_skus(id) ON DELETE CASCADE,
  locale      app_locale NOT NULL,
  label       text NOT NULL,
  plain_hint  varchar(160),
  PRIMARY KEY (sku_id, locale)
);

CREATE TABLE IF NOT EXISTS product_attributes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id      uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  attribute_code  text NOT NULL,
  sort_order      integer NOT NULL DEFAULT 0,
  UNIQUE (product_id, attribute_code)
);

CREATE TABLE IF NOT EXISTS product_attribute_translations (
  attribute_id  uuid NOT NULL REFERENCES product_attributes(id) ON DELETE CASCADE,
  locale        app_locale NOT NULL,
  name          text NOT NULL,
  value         text NOT NULL,
  unit          varchar(16),
  PRIMARY KEY (attribute_id, locale)
);

CREATE TABLE IF NOT EXISTS product_disclosures (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id      uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  disclosure_code text NOT NULL,
  required_ack    boolean NOT NULL DEFAULT false,
  sort_order      integer NOT NULL DEFAULT 0,
  UNIQUE (product_id, disclosure_code)
);

CREATE TABLE IF NOT EXISTS product_disclosure_translations (
  disclosure_id uuid NOT NULL REFERENCES product_disclosures(id) ON DELETE CASCADE,
  locale        app_locale NOT NULL,
  text          text NOT NULL,
  PRIMARY KEY (disclosure_id, locale)
);

CREATE TABLE IF NOT EXISTS product_search_leads (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id              uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  visitor_id              uuid REFERENCES visitors(id) ON DELETE SET NULL,
  selected_sku_id         uuid REFERENCES product_skus(id) ON DELETE SET NULL,
  sku_uncertain           boolean NOT NULL DEFAULT false,
  budget_fen              bigint CHECK (budget_fen IS NULL OR budget_fen >= 0),
  -- 只引用酒店，不存完整收货地址。
  delivery_point_type     text NOT NULL DEFAULT 'unknown'
                            CHECK (delivery_point_type IN ('hotel_frontdesk', 'cooperation_zone_point', 'unknown')),
  hotel_ref               uuid REFERENCES merchants(id) ON DELETE SET NULL,
  -- 联系方式加密存储，禁止索引与明文导出。
  contact_phone_ciphertext bytea,
  note                    varchar(300),
  status                  text NOT NULL DEFAULT 'new'
                            CHECK (status IN ('new', 'contacted', 'closed', 'expired')),
  expires_at              timestamptz NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_product_lead_sku_exclusive CHECK (NOT (sku_uncertain AND selected_sku_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_product_search_leads_status
  ON product_search_leads (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_product_search_leads_visitor
  ON product_search_leads (visitor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_product_search_leads_expiry
  ON product_search_leads (expires_at);
