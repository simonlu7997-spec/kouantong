-- 代购服务商下单链接追踪（expand-only）：
--   source_url        商品联盟推广链接（代购商应按此链接下单才可能返点）
--   source_link_used  代购商是否已通过该链接成交（人工确认，用于返点对账）

ALTER TABLE shopping_orders
  ADD COLUMN IF NOT EXISTS source_url text,
  ADD COLUMN IF NOT EXISTS source_link_used boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN shopping_orders.source_url IS '商品联盟推广链接（用于代购商按链接下单）';
COMMENT ON COLUMN shopping_orders.source_link_used IS '代购商是否已通过该链接下单（人工确认，用于返点对账）';
