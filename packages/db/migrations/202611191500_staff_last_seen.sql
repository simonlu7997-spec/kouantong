-- 详情页「前台是否在线」（frontdeskLive）的数据源。
-- 心跳由鉴权插件在员工 Bearer 请求上写入（最多每 2 分钟一次）。
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_staff_users_merchant_last_seen
  ON staff_users (merchant_id, last_seen_at DESC);
