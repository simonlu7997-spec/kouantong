/**
 * @ktt/adapters — 外部 Port 适配器：DeepSeek / 支付宝 / 1688·淘宝 / BGE-M3 / 语音
 *
 * 业务实现遵循 ARCH_SPEC 的模块接口契约；真实网络调用一律经可注入 Transport，
 * 无外部凭证时提供 stub Provider（环境变量切换），缺配置直接报错、不伪造接通。
 */
export const moduleName = '@ktt/adapters' as const;
export const moduleDescription = '外部 Port 适配器：DeepSeek / 支付宝 / 1688·淘宝 / BGE-M3 / 语音' as const;

export type ModuleName = typeof moduleName;

export * from './alipay/index.ts';
export * from './marketplace/index.ts';
export * from './deepseek/index.ts';
export * from './embedding/index.ts';
export * from './speech/index.ts';
