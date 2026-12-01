/**
 * tests/a11y/axe-allowlist.ts —— 无障碍扫描唯一豁免白名单（可审计）。
 *
 * 纪律：axe 扫出的真实缺陷必须修掉；确需豁免的条目集中在此文件，逐条写明理由与影响级别。
 * 禁止在测试内散落 ignore。空数组 = 当前无任何豁免（目标态）。
 *
 * 字段：
 *   rule   —— axe 规则 id（如 color-contrast / image-alt）；
 *   page   —— 扫描页标签，与 a11y.spec.ts 中的 pageLabel 完全一致；
 *   impact —— axe 影响级别（critical/serious/moderate/minor）；
 *   reason —— 豁免理由（必须具体、可复核，含跟进计划）。
 *
 * 约定：同一第三方根因若影响多个页面，按受影响页面**逐条**登记并复用同一个 reason 常量 ——
 * 这样每个页面都能独立移除，不会因为一条宽泛豁免悄悄放行其它页面。
 */
export interface AxeAllowEntry {
  rule: string;
  page: string;
  impact: string;
  reason: string;
}

/**
 * 根因：**第三方库行为，非本项目代码**。
 *
 * antd 5.29.3 的 Form.Item 对含 required 规则的字段注入 aria-required
 * （node_modules/antd/es/form/FormItem/index.js:245）；rc-select 14.16.8 把同一批 aria-*
 * 同时摊到两个节点上：
 *   ① 无角色的 `.ant-select` 容器 —— BaseSelect/index.js 的 domProps 全量展开；
 *   ② 真正的 `<input role="combobox">` —— Selector/Input.js 的 attrs 展开。
 * 于是输入框上的 required 语义**正确且保留**，容器上那条是重复且非法项（critical）。
 *
 * 应用层无法只清容器：rc-select 在 Select.js:505 硬编码 `omitDomProps: OMIT_DOM_PROPS`，
 * 该赋值位于 restProps 展开之后、会覆盖外部传值；且 aria-required 只允许落在
 * combobox / textbox 等角色上，容器没有可用角色可挂（强行补 role 会引入嵌套交互角色）。
 *
 * 影响：仅该重复属性被浏览器忽略；读屏所需的 required 语义仍由输入框提供。
 * 跟进：升级 antd / rc-select 后复扫；上游若不再把 aria-* 摊到容器，即删除下列条目并回归空白名单。
 */
const RC_SELECT_CONTAINER_ARIA_REQUIRED =
  '第三方库根因（见本文件顶部常量注释）：required 字段经 antd Form.Item 注入 aria-required，' +
  '被 rc-select 同时摊到无角色的 .ant-select 容器上；输入框 role="combobox" 的 required 语义正确且保留，' +
  '应用层因 rc-select 硬编码 omitDomProps 无法只清容器。跟进：升级 antd/rc-select 后复扫并移除本条。';

export const AXE_ALLOWLIST: readonly AxeAllowEntry[] = [
  {
    rule: 'aria-allowed-attr',
    page: 'admin:/merchant/inventory',
    impact: 'critical',
    reason: RC_SELECT_CONTAINER_ARIA_REQUIRED,
  },
  {
    rule: 'aria-allowed-attr',
    page: 'admin:/merchants#新建商家',
    impact: 'critical',
    reason: RC_SELECT_CONTAINER_ARIA_REQUIRED,
  },
  {
    rule: 'aria-allowed-attr',
    page: 'admin:/merchant/profile#新建 Offering',
    impact: 'critical',
    reason: RC_SELECT_CONTAINER_ARIA_REQUIRED,
  },
  {
    rule: 'aria-allowed-attr',
    page: 'admin:/merchants#校验报错态',
    impact: 'critical',
    reason: RC_SELECT_CONTAINER_ARIA_REQUIRED,
  },
];
