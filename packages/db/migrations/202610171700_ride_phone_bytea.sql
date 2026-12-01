-- 202610171700_ride_phone_bytea.sql —— 修正出行手机号密文列类型
-- 背景：v1.0.20 初版把 contact_phone_ciphertext 建成 text，但实现按 AES-256-GCM 的 bytea 写入，
-- 导致 Postgres 报 invalid byte sequence for encoding "UTF8"。密文本就必须是二进制。
-- 说明：ride_* 表当前仅含开发期测试数据，故先清空再改类型，不做有损转换。

BEGIN;

DELETE FROM ride_request_positions;
DELETE FROM ride_complaints;
DELETE FROM ride_contact_events;
DELETE FROM ride_requests;
DELETE FROM ride_vehicles;

ALTER TABLE ride_vehicles ALTER COLUMN contact_phone_ciphertext DROP NOT NULL;
ALTER TABLE ride_vehicles ALTER COLUMN contact_phone_ciphertext TYPE bytea USING NULL;
ALTER TABLE ride_vehicles ALTER COLUMN contact_phone_ciphertext SET NOT NULL;

ALTER TABLE ride_requests ALTER COLUMN contact_phone_ciphertext TYPE bytea USING NULL;

COMMIT;
