-- 出行：车辆型号与最近位置（用于乘客端地图展示「附近已认证车辆」）
-- 只做增量列，不改既有列；位置为空表示该车未上报位置，乘客端不展示。
ALTER TABLE ride_vehicles
  ADD COLUMN IF NOT EXISTS vehicle_model text,
  ADD COLUMN IF NOT EXISTS last_latitude numeric(9,6),
  ADD COLUMN IF NOT EXISTS last_longitude numeric(9,6),
  ADD COLUMN IF NOT EXISTS location_updated_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_ride_vehicles_last_location
  ON ride_vehicles(last_latitude, last_longitude, location_updated_at)
  WHERE qualification_status = 'verified' AND status = 'active';
