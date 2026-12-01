-- ARCH_SPEC-detail-pages-v1 补齐：商品评价来源与详情页客服配置。
--
-- 背景：GET /products/:id/reviews 与 GET /detail-contact-config 已在契约登记，
-- 但此前没有对应数据来源。本迁移补两张最小表，不改变既有表结构。
--
-- 约束：
--  - 商品评价只允许履约后写入，评分 1–5，正文可空；不存证件或联系方式。
--  - 客服配置按 locale 一行，号码属于平台业务联系方式，非用户 PII。

CREATE TABLE IF NOT EXISTS product_reviews (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id           uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  visitor_id           uuid REFERENCES visitors(id) ON DELETE SET NULL,
  order_id             uuid REFERENCES shopping_orders(id) ON DELETE SET NULL,
  rating               smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  content              text,
  tags                 text[] NOT NULL DEFAULT '{}',
  status               text NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'published', 'hidden')),
  original_locale      text NOT NULL DEFAULT 'zh-CN',
  ai_translation_status text NOT NULL DEFAULT 'none'
                         CHECK (ai_translation_status IN ('none', 'machine_draft', 'reviewed')),
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_product_reviews_product
  ON product_reviews (product_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS detail_contact_configs (
  locale        app_locale PRIMARY KEY,
  phone         varchar(32) NOT NULL CHECK (length(btrim(phone)) BETWEEN 5 AND 32),
  service_hours varchar(80) NOT NULL DEFAULT '',
  enabled       boolean NOT NULL DEFAULT true,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
