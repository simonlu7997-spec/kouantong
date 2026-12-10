/**
 * @ktt/adapters / marketplace —— 1688/淘宝/拼多多/京东官方商品适配器（协议实现 + stub/real 可插拔 Provider）
 * 领域层只依赖 @ktt/domain-catalog 的 MarketplacePort；本目录是唯一允许出现官方 API 协议代码的位置。
 */
export * from './errors.ts';
export * from './protocol.ts';
export * from './stub-provider.ts';
export * from './real-provider.ts';
export * from './pdd-protocol.ts';
export * from './jd-protocol.ts';
export * from './jd-order.ts';
export * from './jd-bigfield.ts';
export * from './platform-providers.ts';
export * from './factory.ts';
