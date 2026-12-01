-- C1：商家菜单/服务分类（餐饮/休闲/住宿通用，按商家隔离）。
--
-- 设计取舍：
--  - 新表，纯增量；不改既有列语义。
--  - 服务项用新增 nullable 外键 menu_category_id 关联分类（删分类置空，不删服务项）。
--  - 同一商家内分类名唯一（忽略大小写与首尾空白）；归档后允许重新使用同名。
--  - 命名避开既有 merchant_categories（业务一级分类）与 product_categories（商品池分类）。

CREATE TABLE IF NOT EXISTS merchant_menu_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  name_zh     text NOT NULL CHECK (length(btrim(name_zh)) BETWEEN 1 AND 40),
  sort_order  integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  status      record_status NOT NULL DEFAULT 'active',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_merchant_menu_categories_name
  ON merchant_menu_categories (merchant_id, lower(btrim(name_zh)))
  WHERE status <> 'archived';

CREATE INDEX IF NOT EXISTS idx_merchant_menu_categories_merchant
  ON merchant_menu_categories (merchant_id, status, sort_order);

ALTER TABLE merchant_offerings
  ADD COLUMN IF NOT EXISTS menu_category_id uuid REFERENCES merchant_menu_categories(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_merchant_offerings_menu_category
  ON merchant_offerings (menu_category_id);
