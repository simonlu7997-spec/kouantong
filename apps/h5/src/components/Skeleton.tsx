/**
 * @ktt/h5 / components / Skeleton —— 骨架屏（重构 v2 §2.2 体验打磨）
 *
 * 纯 CSS 渐变扫光，无动画库、无图片；prefers-reduced-motion 下自动静止。
 * 用途：首屏数据未就绪时占位，避免「空态 → 内容」闪烁。
 */

export function SkeletonLines(props: { lines?: number; width?: string }) {
  const lines = props.lines ?? 2;
  return (
    <div className="col" style={{ gap: 6, width: props.width ?? '100%' }} aria-hidden="true">
      {Array.from({ length: lines }).map((_, index) => (
        <div key={index} className={'sk sk-line ' + (index === lines - 1 ? 'w60' : '')} />
      ))}
    </div>
  );
}

/** 首页「进行中」横滑骨架。 */
export function SkeletonActiveRow() {
  return (
    <div className="carousel scroll-x" aria-hidden="true" data-testid="skeleton-active">
      {[0, 1].map((index) => (
        <div key={index} className="sk-card">
          <div className="sk sk-line" style={{ height: 12, marginBottom: 8 }} />
          <div className="sk sk-line w60" />
        </div>
      ))}
    </div>
  );
}

/** 首页「附近精选」横滑骨架。 */
export function SkeletonMiniCards(props: { count?: number }) {
  const count = props.count ?? 2;
  return (
    <div className="carousel scroll-x" aria-hidden="true" data-testid="skeleton-nearby">
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="sk-card" style={{ height: 74 }}>
          <div className="sk sk-line" style={{ height: 12, marginBottom: 10 }} />
          <div className="sk sk-line w40" />
        </div>
      ))}
    </div>
  );
}

/** 列表页骨架（吃住 / 代搜 / 出行结果）。 */
export function SkeletonList(props: { count?: number }) {
  const count = props.count ?? 3;
  return (
    <div className="col" style={{ gap: 10 }} aria-hidden="true" data-testid="skeleton-list">
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="card" style={{ padding: 12, display: 'flex', gap: 10 }}>
          <div className="sk" style={{ width: 72, height: 72, borderRadius: 12, flex: 'none' }} />
          <div className="col flex1" style={{ gap: 8 }}>
            <div className="sk sk-line" style={{ height: 13, width: '72%' }} />
            <div className="sk sk-line w60" />
            <div className="sk sk-line w40" />
          </div>
        </div>
      ))}
    </div>
  );
}
