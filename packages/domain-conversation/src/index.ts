/**
 * @ktt/domain-conversation —— 意图识别、槽位澄清、3 选 1、工具调用、降级与记忆（ARCH_SPEC §4.1 #11 / Task 18）
 */
export const moduleName = '@ktt/domain-conversation' as const;
export const moduleDescription = '意图识别、槽位澄清、3 选 1、工具调用、降级与记忆' as const;

export type ModuleName = typeof moduleName;

export * from './ports/index.ts';
export * from './domain/intents.ts';
export * from './domain/intent-schema.ts';
export * from './domain/slots.ts';
export * from './domain/areas.ts';
export * from './domain/leisure-kinds.ts';
export * from './domain/merchant-search-semantics.ts';
export * from './domain/merchant-search-shadow.ts';
export * from './domain/merchant-search-rollout.ts';
export * from './domain/semantic-router.ts';
export * from './domain/phrases.ts';
export * from './domain/fallback.ts';
export * from './domain/present.ts';
export * from './domain/confirmation.ts';
export * from './domain/turn-decision.ts';
export * from './domain/grounded-facts.ts';
export * from './domain/grounded-compose.ts';
export * from './application/confirmation-text.ts';
export * from './application/tool-registry.ts';
export * from './application/memory-service.ts';
export * from './application/memory-gate.ts';
export * from './application/memory-injection.ts';
export * from './application/conversation-service.ts';
