BEGIN;

CREATE TABLE source_platforms (
  code text PRIMARY KEY CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,31}$'),
  display_name text NOT NULL,
  adapter_key text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO source_platforms (code, display_name, adapter_key, enabled) VALUES
  ('1688', '1688', '1688', true),
  ('taobao', '淘宝', 'taobao', true),
  ('pdd', '拼多多', 'pdd', false),
  ('jd', '京东', 'jd', false);

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_source_platform_check;
ALTER TABLE marketplace_sync_cursors DROP CONSTRAINT IF EXISTS marketplace_sync_cursors_source_platform_check;

ALTER TABLE products
  ADD CONSTRAINT fk_products_source_platform
  FOREIGN KEY (source_platform) REFERENCES source_platforms(code);

ALTER TABLE marketplace_sync_cursors
  ADD CONSTRAINT fk_marketplace_sync_cursors_source_platform
  FOREIGN KEY (source_platform) REFERENCES source_platforms(code);

COMMIT;
