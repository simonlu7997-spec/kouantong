/**
 * @ktt/domain-promotion —— 推广投放领域（ARCH_SPEC_redesign_v2 §5.1.3 / §6.1）
 */
export const moduleName = '@ktt/domain-promotion' as const;
export const moduleDescription = '推广投放（三语校验 / allowlist / 时间窗 / 审计）' as const;
export type ModuleName = typeof moduleName;

export * from './ports/index.ts';
export * from './domain/validation.ts';
export * from './application/promotion-service.ts';
