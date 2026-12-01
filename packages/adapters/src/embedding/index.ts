/**
 * @ktt/adapters / embedding —— BGE-M3 向量适配器（协议 + stub/real 可插拔 Provider）
 * 领域层只依赖 @ktt/domain-catalog 的 EmbeddingPort（ARCH_SPEC §7.8）。
 */
export * from './errors.ts';
export * from './protocol.ts';
export * from './stub-embedder.ts';
export * from './real-embedder.ts';
export * from './factory.ts';
