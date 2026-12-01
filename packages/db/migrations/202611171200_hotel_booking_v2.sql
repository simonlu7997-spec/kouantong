-- 住宿预订 V2：轻量价格方案（rate plan）+ 订单快照扩展。
-- 依据 docs/ARCH_SPEC-hotel-booking-v2.md §4.2 / §6.1 / §6.2 / §6.4。
--
-- 设计取舍：
--  - 库存仍按 room_type × 日期共享，rate plan 不复制库存池，避免多方案各自扣房导致超卖。
--  - 新列全部 nullable 或带默认值；历史订单按 legacy 解释，不重算金额。
--  - 每个既有房型回填一个 STANDARD 方案，行为与旧接口一致（无早、需人工确认政策、到店现付）。
--  - 不建逐日方案差价表（P2-02 再做）；P0 offer 价 = 日库存价 + price_adjustment_fen。

CREATE TABLE IF NOT EXISTS hotel_rate_plans (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id              uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  room_type_id             uuid NOT NULL REFERENCES hotel_room_types(id) ON DELETE CASCADE,
  code                     text NOT NULL CHECK (length(btrim(code)) BETWEEN 1 AND 32),
  status                   text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  meal_type                text NOT NULL DEFAULT 'none' CHECK (meal_type IN ('none', 'breakfast')),
  breakfast_count          smallint NOT NULL DEFAULT 0 CHECK (breakfast_count BETWEEN 0 AND 8),
  cancellation_policy_code text NOT NULL DEFAULT 'manual_review'
                             CHECK (cancellation_policy_code IN (
                               'non_refundable',
                               'free_before_18_local_day_before',
                               'manual_review'
                             )),
  payment_mode             text NOT NULL DEFAULT 'pay_at_hotel'
                             CHECK (payment_mode IN ('online_split', 'pay_at_hotel')),
  price_adjustment_fen     bigint NOT NULL DEFAULT 0 CHECK (price_adjustment_fen >= -1000000),
  min_nights               smallint NOT NULL DEFAULT 1 CHECK (min_nights BETWEEN 1 AND 30),
  max_nights               smallint CHECK (max_nights IS NULL OR max_nights BETWEEN 1 AND 30),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_type_id, code),
  CHECK (max_nights IS NULL OR max_nights >= min_nights)
);

CREATE INDEX IF NOT EXISTS idx_hotel_rate_plans_room_type
  ON hotel_rate_plans (room_type_id, status);
CREATE INDEX IF NOT EXISTS idx_hotel_rate_plans_merchant
  ON hotel_rate_plans (merchant_id, status);

CREATE TABLE IF NOT EXISTS hotel_rate_plan_translations (
  rate_plan_id         uuid NOT NULL REFERENCES hotel_rate_plans(id) ON DELETE CASCADE,
  locale               app_locale NOT NULL,
  name                 text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  cancellation_summary text,
  PRIMARY KEY (rate_plan_id, locale)
);

-- 房型展示字段（全部 nullable 或带默认值，不影响旧读路径）。
ALTER TABLE hotel_room_types
  ADD COLUMN IF NOT EXISTS area_sqm numeric(5, 2) CHECK (area_sqm IS NULL OR (area_sqm > 0 AND area_sqm <= 1000)),
  ADD COLUMN IF NOT EXISTS window_type text CHECK (window_type IS NULL OR window_type IN ('none', 'inner', 'outer')),
  ADD COLUMN IF NOT EXISTS smoking_policy text CHECK (smoking_policy IS NULL OR smoking_policy IN ('non_smoking', 'smoking', 'both')),
  ADD COLUMN IF NOT EXISTS image_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS profile_version integer NOT NULL DEFAULT 1 CHECK (profile_version >= 1);

-- 日库存：补商家维度（用于酒店级搜索聚合）与停售标记。
ALTER TABLE hotel_room_inventory
  ADD COLUMN IF NOT EXISTS merchant_id uuid REFERENCES merchants(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS closed boolean NOT NULL DEFAULT false;

UPDATE hotel_room_inventory i
SET merchant_id = rt.merchant_id
FROM hotel_room_types rt
WHERE i.room_type_id = rt.id
  AND i.merchant_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_hotel_inventory_merchant_date
  ON hotel_room_inventory (merchant_id, inventory_date, closed);

-- 订单：价格方案、支付方式、来源与规则快照；历史单保持 nullable / legacy。
ALTER TABLE hotel_orders
  ADD COLUMN IF NOT EXISTS rate_plan_id uuid REFERENCES hotel_rate_plans(id),
  ADD COLUMN IF NOT EXISTS payment_mode text CHECK (payment_mode IS NULL OR payment_mode IN ('online_split', 'pay_at_hotel')),
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'legacy' CHECK (source IN ('self', 'assisted', 'legacy')),
  ADD COLUMN IF NOT EXISTS offer_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS cancellation_policy_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS arrival_time text CHECK (arrival_time IS NULL OR arrival_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS checked_out_at timestamptz,
  ADD COLUMN IF NOT EXISTS merchant_confirmation_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS rejection_reason_code text,
  ADD COLUMN IF NOT EXISTS refund_reason_code text,
  ADD COLUMN IF NOT EXISTS amount_due_at_hotel_fen bigint NOT NULL DEFAULT 0 CHECK (amount_due_at_hotel_fen >= 0);

CREATE INDEX IF NOT EXISTS idx_hotel_orders_merchant_checkin
  ON hotel_orders (merchant_id, check_in_date, status);
CREATE INDEX IF NOT EXISTS idx_hotel_orders_hold_expires
  ON hotel_orders (hold_expires_at)
  WHERE status = 'pending_payment';
-- 现有 hotel_order_status 枚举没有单独的「待商家确认」值：paid 即「已支付、待确认」。
CREATE INDEX IF NOT EXISTS idx_hotel_orders_confirm_expires
  ON hotel_orders (merchant_confirmation_expires_at)
  WHERE status = 'paid';

-- 回填：每个既有房型一个 STANDARD 方案（归档房型同步归档）。
INSERT INTO hotel_rate_plans (
  merchant_id, room_type_id, code, status, meal_type, breakfast_count,
  cancellation_policy_code, payment_mode, price_adjustment_fen, min_nights
)
SELECT rt.merchant_id,
       rt.id,
       'STANDARD',
       CASE WHEN rt.status = 'archived' THEN 'archived' ELSE 'active' END,
       'none',
       0,
       'manual_review',
       'pay_at_hotel',
       0,
       1
FROM hotel_room_types rt
WHERE NOT EXISTS (
  SELECT 1 FROM hotel_rate_plans rp
  WHERE rp.room_type_id = rt.id AND rp.code = 'STANDARD'
);

-- 回填三语方案名：优先复用房型已有译文，缺 zh-CN 时退回 name_zh。
INSERT INTO hotel_rate_plan_translations (rate_plan_id, locale, name)
SELECT rp.id, t.locale, t.name
FROM hotel_rate_plans rp
JOIN hotel_room_type_translations t ON t.room_type_id = rp.room_type_id
WHERE rp.code = 'STANDARD'
ON CONFLICT (rate_plan_id, locale) DO NOTHING;

INSERT INTO hotel_rate_plan_translations (rate_plan_id, locale, name)
SELECT rp.id, 'zh-CN', rt.name_zh
FROM hotel_rate_plans rp
JOIN hotel_room_types rt ON rt.id = rp.room_type_id
WHERE rp.code = 'STANDARD'
  AND NOT EXISTS (
    SELECT 1 FROM hotel_rate_plan_translations t
    WHERE t.rate_plan_id = rp.id AND t.locale = 'zh-CN'
  );
