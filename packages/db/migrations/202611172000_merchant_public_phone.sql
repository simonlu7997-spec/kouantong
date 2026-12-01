-- 餐饮/休闲详情页展示商家公开电话（Q1：展示）。
-- 与 contact_phone_ciphertext 区分：后者是下单联系人密文，不对外；
-- 本列是商家对外营业电话，明文、可空，由商家/运营维护。
ALTER TABLE merchants
  ADD COLUMN IF NOT EXISTS contact_phone_public text
    CHECK (contact_phone_public IS NULL OR length(btrim(contact_phone_public)) BETWEEN 5 AND 32);
