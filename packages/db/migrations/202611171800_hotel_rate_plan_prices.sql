-- P2-02：价格方案的逐日覆盖（节假日差价 / 关闭售卖），不拆库存池。
CREATE TABLE IF NOT EXISTS hotel_rate_plan_prices (
  rate_plan_id    uuid NOT NULL REFERENCES hotel_rate_plans(id) ON DELETE CASCADE,
  inventory_date  date NOT NULL,
  adjustment_fen  bigint NOT NULL DEFAULT 0 CHECK (adjustment_fen >= -1000000),
  closed          boolean NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rate_plan_id, inventory_date)
);
CREATE INDEX IF NOT EXISTS idx_hotel_rate_plan_prices_date
  ON hotel_rate_plan_prices (inventory_date, closed);
