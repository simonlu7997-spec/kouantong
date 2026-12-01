-- P2-01：文字评价的审核留痕（评价表已存在 text 列）。
ALTER TABLE hotel_order_reviews
  ADD COLUMN IF NOT EXISTS moderation_reason text,
  ADD COLUMN IF NOT EXISTS moderated_at timestamptz,
  ADD COLUMN IF NOT EXISTS moderated_by uuid REFERENCES staff_users(id);
