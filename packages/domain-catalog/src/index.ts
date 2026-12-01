/**
 * @ktt/domain-catalog — 商品池同步、去重、翻译、向量化与分层检索
 * （ARCH_SPEC §4.1 #9 / Task 12-13）
 */
export const moduleName = '@ktt/domain-catalog' as const;
export const moduleDescription = '商品池同步、去重、翻译、向量化与分层检索' as const;

export type ModuleName = typeof moduleName;

export * from './ports/index.ts';
export * from './domain/content-hash.ts';
export * from './application/catalog-sync-service.ts';
export * from './application/translation-service.ts';
export * from './application/embedding-index-service.ts';
export * from './application/catalog-search-service.ts';
export * from './jobs/catalog-translation.ts';
export * from './jobs/catalog-jobs.ts';
