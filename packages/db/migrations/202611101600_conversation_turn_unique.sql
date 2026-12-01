-- P2-4：同一会话内 clientMessageId 唯一（客户端重试的最终防线）。
-- 对话轮次此前是「先写用户消息 → LLM/工具 → 分别写助手消息/意图事件/会话状态」，
-- 中途失败或客户端换幂等键重试会留下重复用户消息，甚至重复执行写工具。
--
-- 部署前检查（只读）：
--   SELECT conversation_id, structured_content->>'clientMessageId', count(*)
--     FROM conversation_messages
--    WHERE role = 'user' AND structured_content->>'clientMessageId' IS NOT NULL
--    GROUP BY 1,2 HAVING count(*) > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_conversation_messages_client_id
  ON conversation_messages (conversation_id, (structured_content->>'clientMessageId'))
  WHERE role = 'user' AND structured_content->>'clientMessageId' IS NOT NULL;
