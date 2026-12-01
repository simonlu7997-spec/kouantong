-- 202610181300_ride_driver_name.sql —— 车辆驾驶员姓名（ARCH_SPEC v1.0.26）
-- 目的：运营开通车辆时记录实际驾驶员，便于线下核对与投诉追责。
-- 说明：仅新增可空列，不改既有数据。

BEGIN;

ALTER TABLE ride_vehicles
  ADD COLUMN IF NOT EXISTS driver_name text;

COMMIT;
