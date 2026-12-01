-- P1-08：住宿真实入住评价（标签 + 分项评分）。
--
-- 约束：
--  - 一张订单只能评一次（order_id UNIQUE）；仅 completed 订单可写（应用层校验）。
--  - 文字评价列保留但本期不开放写入（审核能力未就绪），只存标签与分值。
--  - 评价不改变订单金额与状态，只影响商家展示聚合。
CREATE TABLE IF NOT EXISTS hotel_order_reviews (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL UNIQUE REFERENCES hotel_orders(id) ON DELETE CASCADE,
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  visitor_id  uuid NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  ratings     jsonb NOT NULL,
  tags        text[] NOT NULL DEFAULT '{}',
  text        text,
  status      text NOT NULL DEFAULT 'published' CHECK (status IN ('pending', 'published', 'hidden')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hotel_order_reviews_merchant
  ON hotel_order_reviews (merchant_id, status, created_at DESC);
