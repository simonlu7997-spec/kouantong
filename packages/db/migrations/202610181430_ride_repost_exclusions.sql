-- 202610181430_ride_repost_exclusions.sql —— 重新发布时排除已联系司机（ARCH_SPEC v1.0.27）
-- 目的：乘客与某位司机没谈拢后，可一键重新发布同一需求，并让该司机看不到新单。

BEGIN;

ALTER TABLE ride_requests
  ADD COLUMN IF NOT EXISTS excluded_vehicle_ids uuid[] NOT NULL DEFAULT '{}';

COMMIT;
