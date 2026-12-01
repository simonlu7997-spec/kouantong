-- 口岸通 (Kouantong) 首次初始化脚本 —— ARCH_SPEC §6.2
-- 仅在数据目录为空时由 postgres 官方 entrypoint 执行一次。
-- 扩展清单与 ARCH_SPEC §6.2 的 DDL 第 403-405 行保持一致。

CREATE EXTENSION IF NOT EXISTS vector;   -- pgvector 0.8.x：三语向量索引（hnsw / vector_cosine_ops）
CREATE EXTENSION IF NOT EXISTS pgcrypto; -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;   -- 大小写不敏感文本（邮箱等）
