-- 202610171900_ride_destination_coords.sql —— 出行单目的地坐标（ARCH_SPEC v1.0.25 阶段二）
-- 目的：让司机能直接导航到乘客确认过的目的地；坐标按 GCJ-02 解释，与上车点一致。
-- 说明：仅新增可空列，不改既有数据；目的地不是乘客实时位置，终态不强制清空。

BEGIN;

ALTER TABLE ride_requests
  ADD COLUMN IF NOT EXISTS destination_lat double precision,
  ADD COLUMN IF NOT EXISTS destination_lng double precision;

COMMIT;
