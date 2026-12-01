/**
 * @ktt/domain-stay —— 房型、日库存、占用与住宿订单状态机（ARCH_SPEC §4.1 #7）
 */
export const moduleName = '@ktt/domain-stay' as const;
export const moduleDescription = '房型、日库存、占用与住宿订单状态机' as const;

export type ModuleName = typeof moduleName;

export * from './ports/index.ts';
export * from './domain/dates.ts';
export * from './domain/order-status.ts';
export * from './domain/inventory-template.ts';
export * from './application/room-type-service.ts';
export * from './application/offer-service.ts';
export * from './application/rate-plan-service.ts';
export * from './application/review-service.ts';
export * from './application/inventory-service.ts';
export * from './application/hotel-order-service.ts';
export * from './jobs/hotel-order-expire.ts';
export * from './jobs/hotel-order-confirm-expire.ts';
export * from './jobs/hotel-order-auto-complete.ts';
