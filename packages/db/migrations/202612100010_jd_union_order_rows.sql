-- 京东联盟订单行明细（返点对账，expand-only）：
--   按 hours 窗口从 jd.union.open.order.row.query 拉取（官方限制窗口 ≤ 1 小时），
--   以 (order_id, sku_id) 唯一键幂等 upsert；金额统一换算为「分」。

CREATE TABLE IF NOT EXISTS jd_union_order_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id varchar(64) NOT NULL,
  sku_id varchar(64) NOT NULL,
  sku_name varchar(500),
  sku_num integer NOT NULL DEFAULT 0,
  valid_code integer,
  order_time timestamptz,
  finish_time timestamptz,
  pay_month varchar(16),
  commission_rate numeric(10,6),
  estimate_cos_price_fen bigint,
  estimate_fee_fen bigint,
  actual_cos_price_fen bigint,
  actual_fee_fen bigint,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_jd_union_order_rows UNIQUE (order_id, sku_id)
);

CREATE INDEX IF NOT EXISTS idx_jd_union_order_rows_order_time
  ON jd_union_order_rows (order_time DESC);

COMMENT ON TABLE jd_union_order_rows IS '京东联盟订单行明细（返点对账；按 ≤1 小时窗口同步）';
COMMENT ON COLUMN jd_union_order_rows.valid_code IS '订单有效标识：15 待付款 / 16 已付款 / 17 已完成 / 18 已取消（以官方返回为准）';
COMMENT ON COLUMN jd_union_order_rows.actual_fee_fen IS '实际佣金（分）；0 表示未结算';
