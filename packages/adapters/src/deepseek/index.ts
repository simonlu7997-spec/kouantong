/**
 * @ktt/adapters / deepseek —— DeepSeek 适配器（批量翻译 + 意图分类，协议实现 + stub/real 可插拔 Provider）
 * 领域层只依赖 @ktt/domain-catalog 的 TranslationPort 与 @ktt/domain-conversation 的 IntentClassifierPort。
 */
export * from './errors.ts';
export * from './protocol.ts';
export * from './intent-protocol.ts';
export * from './stub-translator.ts';
export * from './real-translator.ts';
export * from './factory.ts';
export * from './stub-classifier.ts';
export * from './real-classifier.ts';
export * from './classifier-factory.ts';
export * from './composer-protocol.ts';
export * from './stub-composer.ts';
export * from './real-composer.ts';
export * from './composer-factory.ts';
export * from './stub-summary-generator.ts';
export * from './real-summary-generator.ts';
export * from './summary-factory.ts';
