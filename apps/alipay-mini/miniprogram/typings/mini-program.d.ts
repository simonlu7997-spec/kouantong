/**
 * 原生支付宝小程序全局注册函数声明（仅类型层；node 单测下不会执行）。
 * 业务代码通过 services/host.ts 的 MiniHost 抽象访问 my.*，不直接依赖这些全局。
 *
 * Page 的 ThisType 让页面方法内的 `this` 推断出 data 与 setData（无需在配置对象里显式实现 setData）。
 */
declare function App(config: Record<string, unknown>): void;
declare function Page<C extends { data: object }>(
  config: C & ThisType<C & { setData(patch: Partial<C['data']>): void }>,
): void;
declare function Component<C extends object>(config: C & ThisType<C>): void;
declare function getApp<T = Record<string, unknown>>(): T;
declare function getCurrentPages(): Array<{ route?: string; options?: Record<string, string> }>;
