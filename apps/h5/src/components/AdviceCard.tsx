/**
 * @ktt/h5 / components / AdviceCard —— 详情页「小二哥建议」卡（三页共用）。
 *
 * 结构固定为：1–3 条建议正文（不显示头像与署名）。
 * 只展示调用方给的真实内容，不在这里编造价格/库存/时效。
 */
import type { ReactElement } from 'react';

export function AdviceCard({ lines, testId }: { lines: string[]; testId: string }): ReactElement | null {
  const visible = lines.filter((line) => line.trim().length > 0).slice(0, 4);
  if (visible.length === 0) return null;
  return (
    <div className="advice-card" data-testid={testId}>
      {visible.map((line, index) => (
        <p className="advice-text" key={index}>
          {line}
        </p>
      ))}
    </div>
  );
}
