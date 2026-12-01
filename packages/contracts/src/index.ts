/**
 * @ktt/contracts — 共享 Zod 契约、错误码与 OpenAPI 生成（ARCH_SPEC §7）
 */
export const moduleName = '@ktt/contracts' as const;
export const moduleDescription = '共享 Zod 契约、错误码与 OpenAPI 生成（ARCH_SPEC §7）' as const;
export type ModuleName = typeof moduleName;

export * from './common/index.ts';
export * from './need/index.ts';
export * from './speech/index.ts';
import * as publicApi from './public/index.ts';
import * as merchantApi from './merchant/index.ts';
import * as adminApi from './admin/index.ts';
import * as webhookApi from './webhooks/index.ts';
import * as rideApi from './ride/index.ts';
export { publicApi, merchantApi, adminApi, webhookApi, rideApi };
export * from './registry.ts';
export * from './openapi.ts';
