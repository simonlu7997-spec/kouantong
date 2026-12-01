/**
 * @ktt/h5 / components / EmptyState —— 空态占位。
 */
export function EmptyState(props: { message: string; testId?: string }) {
  return (
    <div className="bx-empty" data-testid={props.testId}>
      <span className="bx-empty__icon" aria-hidden="true">
        ✦
      </span>
      <span className="bx-empty__text">{props.message}</span>
    </div>
  );
}
