/**
 * @ktt/h5 / components / DetailSection —— 详情页统一模块壳（商品 / 商户 / 酒店共用）。
 *
 * 结构：编号徽标 + 标题 + 内容；内容为空时由调用方给空态，模块本身不消失。
 */
import type { ReactNode } from 'react';

export function DetailSection(props: {
  no: string;
  title: string;
  testId?: string;
  children: ReactNode;
}): React.ReactElement {
  return (
    <section className="pd-card" {...(props.testId ? { 'data-testid': props.testId } : {})}>
      <div className="pd-head">
        <span className="pd-num">{props.no}</span>
        <span className="pd-title">{props.title}</span>
      </div>
      {props.children}
    </section>
  );
}
