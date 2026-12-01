/**
 * @ktt/adapters / alipay —— 支付宝适配器（协议实现 + stub/real 可插拔 Provider）
 * 领域层只依赖 @ktt/domain-payment 的 PaymentPort；本目录是唯一允许出现支付宝协议代码的位置。
 */
export * from './errors.ts';
export * from './rsa2.ts';
export * from './notification.ts';
export * from './real-provider.ts';
export * from './auth-provider.ts';
export * from './stub-provider.ts';
export * from './factory.ts';
