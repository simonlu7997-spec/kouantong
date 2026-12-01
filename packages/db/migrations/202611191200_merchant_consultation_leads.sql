-- ARCH_SPEC-detail-pages-v1 §3.2：商户咨询留资。
--
-- 与既有 leads 表分开：leads 记录电话/导航等交互事件（lead_type 受 CHECK 约束），
-- 咨询留资需要人数、预算、偏好与加密联系方式，语义不同，复用会把两类数据混在一起。
-- 联系方式只存 AES-256-GCM 密文，禁止索引与明文导出。
CREATE TABLE IF NOT EXISTS merchant_consultation_leads (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id              uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  visitor_id               uuid REFERENCES visitors(id) ON DELETE SET NULL,
  headcount                smallint NOT NULL CHECK (headcount BETWEEN 1 AND 50),
  budget_fen               bigint CHECK (budget_fen IS NULL OR budget_fen >= 0),
  preference_tags          text[] NOT NULL DEFAULT '{}',
  contact_phone_ciphertext bytea,
  note                     varchar(300),
  status                   text NOT NULL DEFAULT 'new'
                             CHECK (status IN ('new', 'contacted', 'closed', 'expired')),
  expires_at               timestamptz NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_merchant_consultation_leads_merchant
  ON merchant_consultation_leads (merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_merchant_consultation_leads_status
  ON merchant_consultation_leads (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_merchant_consultation_leads_expiry
  ON merchant_consultation_leads (expires_at);
