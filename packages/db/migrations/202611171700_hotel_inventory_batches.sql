-- P2-05：房态批量模板的批次记录，支撑预览、应用与一键撤销。
-- before/after 全量行快照（日期、总房量、可售、价格、版本），撤销时按 before 写回。
CREATE TABLE IF NOT EXISTS hotel_inventory_batches (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id  uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  room_type_id uuid NOT NULL REFERENCES hotel_room_types(id) ON DELETE CASCADE,
  from_date    date NOT NULL,
  to_date      date NOT NULL,
  before_rows  jsonb NOT NULL,
  after_rows   jsonb NOT NULL,
  created_by   uuid REFERENCES staff_users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  reverted_at  timestamptz,
  CHECK (to_date >= from_date)
);
CREATE INDEX IF NOT EXISTS idx_hotel_inventory_batches_merchant
  ON hotel_inventory_batches (merchant_id, created_at DESC);
