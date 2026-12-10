-- 提货码（expand-only）：
--   pickup_code         8 位提货码（服务端生成，唯一索引保证不重复）
--   pickup_redeemed_at  核销时间
--   pickup_redeemed_by  核销操作人（员工 id）

ALTER TABLE shopping_orders
  ADD COLUMN IF NOT EXISTS pickup_code varchar(8),
  ADD COLUMN IF NOT EXISTS pickup_redeemed_at timestamptz,
  ADD COLUMN IF NOT EXISTS pickup_redeemed_by uuid;

CREATE UNIQUE INDEX IF NOT EXISTS uq_shopping_orders_pickup_code
  ON shopping_orders (pickup_code)
  WHERE pickup_code IS NOT NULL;

COMMENT ON COLUMN shopping_orders.pickup_code IS '提货码（8 位，服务端生成，唯一）';
COMMENT ON COLUMN shopping_orders.pickup_redeemed_at IS '核销时间；NULL = 未核销';
