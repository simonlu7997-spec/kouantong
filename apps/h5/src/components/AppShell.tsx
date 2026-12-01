/**
 * @ktt/h5 / components / AppShell —— 五屏共用容器（ARCH_SPEC_redesign_v2 §2.2）
 *
 * 结构：可滚动内容 + 固定底部五宫格；顶部安全区由各屏 Hero/页头自带。
 * 屏幕切换时滚动回顶部（路由变化重置 scrollTop）。
 */
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { TabBar, type TabKey } from './TabBar.tsx';

export function AppShell(props: {
  active?: TabKey;
  children: ReactNode;
  testId?: string;
  /** 固定在内容与 TabBar 之间的底部动作栏（详情页「帮我下单」等）。 */
  footer?: ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [props.active]);

  return (
    <div className="ktt-app bx-app" data-testid={props.testId}>
      <div className="bx-screen">
        <div className="content scroll" ref={scrollRef}>
          {props.children}
        </div>
        {props.footer ? <div className="screen-footer">{props.footer}</div> : null}
        <TabBar active={props.active ?? null} />
      </div>
    </div>
  );
}
