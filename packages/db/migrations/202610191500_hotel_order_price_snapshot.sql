-- 202610191500_hotel_order_price_snapshot.sql —— 住宿订单逐日价格快照（ARCH_SPEC v1.0.29）
-- 目的：订单保存下单当刻的逐日房价，避免后续改价导致展示/对账丢失明细。

BEGIN;

ALTER TABLE hotel_orders
  ADD COLUMN IF NOT EXISTS price_snapshot jsonb;

COMMIT;
