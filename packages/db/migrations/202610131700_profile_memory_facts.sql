-- 口岸通 migration 202610131700_profile_memory_facts —— 任务 29 / Memory Gate 2（ARCH_SPEC v1.0.10 §6 第 643–687 行）
--
-- 内容为冻结基线 DDL 的逐字落地：profile_memory_facts 表 + 3 个索引
-- （idx_profile_memory_fact_active / idx_profile_memory_fact_lookup / idx_profile_memory_fact_source_message）。
-- 不改动任何既有表；conversation_memory_summaries 由任务 30（阶段 3）迁移。
-- 可逆性（§6.4）：本迁移只新增表与索引，回滚时先关闭读写，再回滚应用，表结构保留至下一冻结版本清理。
BEGIN;

CREATE TABLE profile_memory_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  fact_key text NOT NULL CHECK (fact_key IN (
    'route', 'vehicle_type', 'price_band', 'hotel_preference',
    'shopping_preference', 'dining_preference', 'communication_preference'
  )),
  fact_value jsonb,
  value_locale app_locale,
  normalized_hash char(64),
  source_type text NOT NULL CHECK (source_type IN (
    'preferences_api', 'explicit_message', 'completed_order',
    'behavior_inference', 'operator_correction'
  )),
  source_message_id uuid REFERENCES conversation_messages(id) ON DELETE SET NULL,
  source_entity_type text,
  source_entity_id uuid,
  confidence numeric(5,4) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('candidate', 'active', 'superseded', 'disputed', 'deleted')
  ),
  observed_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  expires_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'deleted'
    OR (source_type = 'explicit_message' AND source_message_id IS NOT NULL)
    OR source_type <> 'explicit_message'),
  CHECK ((status = 'deleted' AND fact_value IS NULL AND normalized_hash IS NULL
      AND source_message_id IS NULL AND source_entity_type IS NULL
      AND source_entity_id IS NULL AND deleted_at IS NOT NULL)
    OR (status <> 'deleted' AND fact_value IS NOT NULL AND normalized_hash IS NOT NULL
      AND deleted_at IS NULL)),
  CHECK (expires_at IS NULL OR expires_at > observed_at)
);
CREATE UNIQUE INDEX idx_profile_memory_fact_active
  ON profile_memory_facts(visitor_id, fact_key, normalized_hash)
  WHERE status IN ('candidate', 'active');
CREATE INDEX idx_profile_memory_fact_lookup
  ON profile_memory_facts(visitor_id, fact_key, status, expires_at);
CREATE INDEX idx_profile_memory_fact_source_message
  ON profile_memory_facts(source_message_id)
  WHERE source_message_id IS NOT NULL;

COMMIT;
