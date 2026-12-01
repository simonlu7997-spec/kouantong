-- 确认超时索引改指向新状态；旧的 paid 条件索引已无意义。
DROP INDEX IF EXISTS idx_hotel_orders_confirm_expires;

CREATE INDEX IF NOT EXISTS idx_hotel_orders_confirm_expires
  ON hotel_orders (merchant_confirmation_expires_at)
  WHERE status = 'pending_merchant_confirmation';
