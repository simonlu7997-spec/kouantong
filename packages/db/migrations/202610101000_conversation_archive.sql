-- 口岸通 migration 202610101000_conversation_archive —— 对话归档态（审查 P2-7 子项，用户决策：归档）
--
-- 背景：conversations 被 leads / shopping_requests 以非级联外键引用。这些过期对话
--       既不能级联删除、也不能置空外键（会破坏业务线索与代搜请求的可追溯性），
--       因此引入归档态 archived_at：保留期清理任务把「已过期且被引用」的对话标记归档，
--       仅删除「已过期且无任何引用」的对话。
--
-- 说明：不改动 conversations.status 枚举（冻结基线），归档态由独立可空列表达；
--       不改动任何外键约束，DELETE 语句仍受原外键保护。
BEGIN;

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS archived_at timestamptz;

-- 保留期扫描（未归档的过期对话，供批量归档/删除定位）。
CREATE INDEX IF NOT EXISTS idx_conversations_retention
  ON conversations(started_at)
  WHERE archived_at IS NULL;

COMMIT;
