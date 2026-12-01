-- 住宿政策档案（P2 前置）：入住/退房时间、押金、宠物、儿童、加床。
-- 与 merchants 分表：政策只对住宿类目有意义，避免给餐饮/休闲加空列。
CREATE TABLE IF NOT EXISTS hotel_profiles (
  merchant_id           uuid PRIMARY KEY REFERENCES merchants(id) ON DELETE CASCADE,
  check_in_time         time NOT NULL DEFAULT '14:00',
  check_out_time        time NOT NULL DEFAULT '12:00',
  deposit_policy_code   text NOT NULL DEFAULT 'unknown'
                          CHECK (deposit_policy_code IN ('none', 'cash_at_hotel', 'card_preauth', 'unknown')),
  pets_policy_code      text NOT NULL DEFAULT 'unknown'
                          CHECK (pets_policy_code IN ('not_allowed', 'allowed', 'on_request', 'unknown')),
  children_policy_code  text NOT NULL DEFAULT 'unknown'
                          CHECK (children_policy_code IN ('free_under_6', 'free_under_12', 'on_request', 'not_allowed', 'unknown')),
  extra_bed_available   boolean NOT NULL DEFAULT false,
  updated_by            uuid REFERENCES staff_users(id),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
