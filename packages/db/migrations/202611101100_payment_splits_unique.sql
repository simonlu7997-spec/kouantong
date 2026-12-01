-- P0-2：分账业务唯一约束。
-- 背景：executeSplit 采用「先查、为空再批量插入」，表上没有业务唯一键；
-- 任务重跑、人工重复执行或多 worker 并发会创建重复分账行，并对支付宝重复调用分账。
-- 约束维度：同一支付单 + 同一收款方类型 + 同一收款账号 至多一行。
--
-- 部署前检查（只读）：
--   SELECT payment_transaction_id, recipient_type, recipient_account_ref, count(*)
--     FROM payment_splits
--    GROUP BY 1,2,3 HAVING count(*) > 1;
-- 若存在重复行，需先人工归并（保留已成功的行）再执行本迁移。

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_splits_recipient
  ON payment_splits (payment_transaction_id, recipient_type, recipient_account_ref);
