-- 202610271700_promotions.sql —— 推广投放系统（ARCH_SPEC_redesign_v2 §6.1）
-- 6 个 placement、三语翻译、时间窗、HTTPS allowlist、RBAC+审计；删除为 archived（软删除）。

BEGIN;

CREATE TYPE promotion_status AS ENUM ('draft', 'scheduled', 'active', 'paused', 'archived');
CREATE TYPE promotion_placement AS ENUM (
  'HOME_BANNER',
  'HOME_NEARBY_SLOT_3',
  'CHAT_INLINE',
  'STAY_LIST_SLOT_3',
  'SHOP_RESULTS_FOOTER',
  'RIDE_FOOTER'
);
CREATE TYPE promotion_target_type AS ENUM ('external_url', 'app_target');

CREATE TABLE promotion_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_code text NOT NULL UNIQUE CHECK (campaign_code ~ '^[A-Z0-9_]{3,48}$'),
  advertiser_name text NOT NULL CHECK (char_length(advertiser_name) BETWEEN 1 AND 120),
  placement promotion_placement NOT NULL,
  status promotion_status NOT NULL DEFAULT 'draft',
  target_type promotion_target_type NOT NULL,
  target_value text NOT NULL CHECK (char_length(target_value) BETWEEN 1 AND 500),
  image_url text,
  merchant_id uuid REFERENCES merchants(id) ON DELETE SET NULL,
  source_platform_code text REFERENCES source_platforms(code) ON DELETE SET NULL,
  priority smallint NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 1000),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by uuid REFERENCES staff_users(id),
  updated_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (image_url IS NULL OR image_url ~ '^https://')
);

CREATE TABLE promotion_translations (
  campaign_id uuid NOT NULL REFERENCES promotion_campaigns(id) ON DELETE CASCADE,
  locale app_locale NOT NULL,
  sponsor_label text NOT NULL CHECK (char_length(sponsor_label) BETWEEN 1 AND 40),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  subtitle text CHECK (char_length(subtitle) <= 160),
  cta_label text NOT NULL CHECK (char_length(cta_label) BETWEEN 1 AND 24),
  PRIMARY KEY (campaign_id, locale)
);

CREATE INDEX idx_promotion_active_lookup
  ON promotion_campaigns(placement, status, starts_at, ends_at, priority, updated_at DESC)
  WHERE status IN ('scheduled', 'active');

CREATE INDEX idx_promotion_merchant ON promotion_campaigns(merchant_id)
  WHERE merchant_id IS NOT NULL;

COMMIT;
