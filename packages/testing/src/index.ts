/**
 * @ktt/testing — 测试工具与夹具（contract / integration / e2e 共用）
 *
 * Task 1 阶段仅提供可编译、可测试的最小骨架；业务实现遵循 ARCH_SPEC 的模块接口契约。
 */
export const moduleName = '@ktt/testing' as const;
export const moduleDescription = '测试工具与夹具（contract / integration / e2e 共用）' as const;

export type ModuleName = typeof moduleName;
