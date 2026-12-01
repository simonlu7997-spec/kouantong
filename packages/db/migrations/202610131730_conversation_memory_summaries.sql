-- 口岸通 migration 202610131730_conversation_memory_summaries —— 任务 30 / Memory Gate 3（ARCH_SPEC v1.0.10 §6 第 689–712 行）
--
-- 内容为冻结基线 DDL 的逐字落地：conversation_memory_summaries 表 + 3 个索引
-- （idx_conversation_memory_summary_conversation 唯一 / idx_conversation_memory_summary_lookup /
--   idx_conversation_memory_summary_tags GIN）。不改动任何既有表；§6 紧随其后的 intent_events、
-- hotel_orders 等表属其它任务，不在本迁移范围内。
-- 可逆性（§6.4）：本迁移只新增表与索引，回滚时先关闭读写与作业（MEMORY_SUMMARY_STAGE3_ENABLED=false），
-- 再回滚应用，表结构保留至下一冻结版本清理。
BEGIN;

CREATE TABLE conversation_memory_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  summary_locale app_locale NOT NULL,
  summary_text text,
  summary_structured jsonb NOT NULL DEFAULT '{}'::jsonb,
  intent_tags text[] NOT NULL DEFAULT ARRAY[]::text[],
  source_last_message_id uuid REFERENCES conversation_messages(id) ON DELETE SET NULL,
  source_message_count integer NOT NULL CHECK (source_message_count > 0),
  model_name text,
  prompt_tokens integer CHECK (prompt_tokens IS NULL OR prompt_tokens >= 0),
  completion_tokens integer CHECK (completion_tokens IS NULL OR completion_tokens >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'superseded', 'deleted')
  ),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '180 days'),
  CHECK ((status = 'deleted' AND summary_text IS NULL
      AND summary_structured = '{}'::jsonb AND cardinality(intent_tags) = 0
      AND source_last_message_id IS NULL AND deleted_at IS NOT NULL)
    OR (status <> 'deleted' AND summary_text IS NOT NULL AND deleted_at IS NULL)),
  CHECK (expires_at = created_at + interval '180 days')
);
CREATE UNIQUE INDEX idx_conversation_memory_summary_conversation
  ON conversation_memory_summaries(conversation_id);
CREATE INDEX idx_conversation_memory_summary_lookup
  ON conversation_memory_summaries(visitor_id, status, expires_at DESC);
CREATE INDEX idx_conversation_memory_summary_tags
  ON conversation_memory_summaries USING gin(intent_tags);

COMMIT;
