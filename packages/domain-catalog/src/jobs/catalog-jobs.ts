/**
 * @ktt/domain-catalog / jobs —— 商品源同步与翻译/向量重建作业类型（ARCH_SPEC §7.5）。
 * 实际执行属于 Task 12/14/15 的既有作业体系；运后台只负责入队与去重。
 */
export const CATALOG_SYNC_JOB_TYPE = 'catalog.sync' as const;
export const CATALOG_REINDEX_JOB_TYPE = 'catalog.reindex' as const;
