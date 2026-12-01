-- P2-6：每访客最多一张活跃叫车单（open / contacted）。
-- 重新发布已在事务内先终止旧单，本索引是并发下的最终防线。
--
-- 部署前检查（只读）：
--   SELECT visitor_id, count(*) FROM ride_requests
--    WHERE status IN ('open','contacted') GROUP BY 1 HAVING count(*) > 1;
-- 若存在重复，先人工关闭历史单再执行本迁移。

CREATE UNIQUE INDEX IF NOT EXISTS uq_ride_requests_visitor_active
  ON ride_requests (visitor_id)
  WHERE status IN ('open', 'contacted');
