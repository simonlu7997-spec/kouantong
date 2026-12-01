BEGIN;

ALTER TABLE source_platforms
  ADD CONSTRAINT uq_source_platforms_adapter_key UNIQUE (adapter_key);

COMMIT;
