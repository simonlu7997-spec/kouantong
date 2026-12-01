/**
 * @ktt/ui —— 跨端共享的轻量 UI 组件与 CSS Variables（ARCH_SPEC §4.1 #17 / §3 H5 UI）
 */
export const moduleName = '@ktt/ui' as const;
export const moduleDescription = '跨端共享的轻量 UI 组件与 CSS Variables' as const;
export type ModuleName = typeof moduleName;

export * from './tokens.ts';
export * from './styles.ts';
export * from './components.tsx';
