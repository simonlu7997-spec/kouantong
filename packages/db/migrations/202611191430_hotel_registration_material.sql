-- 酒店详情「登记材料」硬编码修复（ARCH_SPEC-detail-pages-v1 §2.3 硬条件四格）。
-- 背景：此前 /hotels/:id 把 registrationMaterialState 写死为 'unknown'，数据无处可填。
-- 取值沿用页面契约：仅护照 / 需要护照+签证 / 未知。
ALTER TABLE hotel_profiles
  ADD COLUMN IF NOT EXISTS registration_material_state text NOT NULL DEFAULT 'unknown'
    CHECK (registration_material_state IN ('passport_only', 'passport_with_visa', 'unknown'));
