-- 202610171600_ride_module.sql —— ARCH_SPEC v1.0.20 出行（信息撮合）模块
-- 5 张表：资质车辆、叫车单、联系审计、投诉工单、接单后临时位置共享。
-- 边界：不派单、不报价、不经手车费；乘客精确位置仅在单有效期内存在，终态清空。

BEGIN;

CREATE TABLE ride_vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_company text NOT NULL,
  plate_no text NOT NULL,
  qualification_status text NOT NULL DEFAULT 'pending'
    CHECK (qualification_status IN ('pending', 'verified', 'revoked')),
  qualification_note text,
  contact_phone_ciphertext text NOT NULL,
  contact_phone_hash text NOT NULL,
  supports_kazakh boolean NOT NULL DEFAULT false,
  supports_russian boolean NOT NULL DEFAULT false,
  subscription_status text NOT NULL DEFAULT 'trial'
    CHECK (subscription_status IN ('trial', 'active', 'inactive')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_ride_vehicles_plate ON ride_vehicles (plate_no);
CREATE UNIQUE INDEX uq_ride_vehicles_phone_hash ON ride_vehicles (contact_phone_hash);
CREATE INDEX idx_ride_vehicles_qualification ON ride_vehicles (qualification_status, status);

CREATE TABLE ride_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL,
  locale text NOT NULL,
  origin_text text NOT NULL,
  origin_lat double precision,
  origin_lng double precision,
  destination_text text NOT NULL,
  passenger_count integer NOT NULL DEFAULT 1 CHECK (passenger_count >= 1 AND passenger_count <= 6),
  luggage_note text,
  contact_phone_ciphertext text,
  contact_phone_hash text,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'contacted', 'closed', 'cancelled', 'expired')),
  contacted_by_vehicle_id uuid REFERENCES ride_vehicles (id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_ride_requests_open ON ride_requests (status, expires_at);
CREATE INDEX idx_ride_requests_visitor ON ride_requests (visitor_id, created_at DESC);

CREATE TABLE ride_contact_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES ride_requests (id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES ride_vehicles (id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('viewed', 'called', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_ride_contact_events_request ON ride_contact_events (request_id, created_at DESC);
CREATE INDEX idx_ride_contact_events_vehicle ON ride_contact_events (vehicle_id, created_at DESC);

CREATE TABLE ride_complaints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES ride_requests (id) ON DELETE CASCADE,
  reporter_type text NOT NULL CHECK (reporter_type IN ('visitor', 'vehicle')),
  reporter_id uuid NOT NULL,
  category text NOT NULL,
  detail text NOT NULL,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'handling', 'resolved', 'rejected')),
  handled_by uuid,
  handled_at timestamptz,
  resolution text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_ride_complaints_status ON ride_complaints (status, created_at DESC);
CREATE INDEX idx_ride_complaints_request ON ride_complaints (request_id);

CREATE TABLE ride_request_positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES ride_requests (id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES ride_vehicles (id) ON DELETE CASCADE,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  shared_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX idx_ride_positions_request ON ride_request_positions (request_id, expires_at DESC);

COMMIT;
