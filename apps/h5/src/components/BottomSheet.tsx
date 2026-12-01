/**
 * @ktt/h5 / components / BottomSheet —— 底部弹层（通知、详情抽屉）。
 * 低端机友好：无重阴影，遮罩可点关闭，内容区独立滚动。
 *
 * 无障碍：遮罩改为语义化按钮元素（不再给 div 绑 onClick）；弹层与遮罩为兄弟节点，
 * 因此也不需要 stopPropagation。
 */
import { useEffect } from 'react';
import type { ReactNode } from 'react';

export function BottomSheet(props: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
}) {
  useEffect(() => {
    if (!props.open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') props.onClose();
    };
    document.addEventListener('keydown', onKey);
    // 手机 H5：弹层打开时锁住背景滚动，否则手指滑列表会把首页一起带着滚。
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [props.open, props.onClose]);

  if (!props.open) return null;
  return (
    <div className="bx-sheet-root" data-testid={props.testId}>
      <button type="button" className="bx-sheet-mask" aria-label="close" onClick={props.onClose} />
      <div className="bx-sheet" role="dialog" aria-modal="true" aria-label={props.title}>
        <span className="bx-sheet__grabber" aria-hidden="true" />
        <div className="bx-sheet__head">
          <span className="bx-sheet__title">{props.title}</span>
          <button type="button" className="bx-sheet__close" onClick={props.onClose} aria-label="close">
            ✕
          </button>
        </div>
        <div className="bx-sheet__body">{props.children}</div>
      </div>
    </div>
  );
}
