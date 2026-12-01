-- 商户语义检索 Phase 2：房型床数（expand-only）。
-- 依据 docs/OPENCLAW_AI_NATIVE_MERCHANT_SEARCH_IMPLEMENTATION_TASK.md §7.1
--
-- 设计取舍：
--  - 只加 nullable 列；不修改历史迁移、不给旧数据按房型名猜床数；
--  - 「三床房」是高频硬条件，房型名推断不可靠（三人间/家庭房语义不一），必须显式录入；
--  - 回填必须另行审批，只接受运营明确资料（单人床/双床/三床）。

ALTER TABLE hotel_room_types
  ADD COLUMN IF NOT EXISTS bed_count smallint
    CHECK (bed_count IS NULL OR bed_count BETWEEN 1 AND 8);

COMMENT ON COLUMN hotel_room_types.bed_count IS '床位数（1-8）；NULL = 未录入，禁止推断';
