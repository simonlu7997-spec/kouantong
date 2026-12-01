/**
 * @ktt/h5 / components / PromotionCard —— 推广卡（重构 v2 §7.7/7.8：一视口至多一条，永远标「推广」）。
 *
 * - 曝光：进入视口且可见面积 ≥50% 时报一次 promotion_view（每次挂载只报一次）；
 * - 仲裁：通过 ad-arbiter 保证同一视口只显示一条广告，第二条等第一条离开 300ms 后才显示；
 * - 隐藏采用 visibility（保留几何盒子），保证 IntersectionObserver 仍能观测到它。
 */
import { useEffect, useRef, useState } from 'react';
import { registerAdSlot } from '../lib/ad-arbiter.ts';

export interface PromotionCardData {
  campaignId: string;
  placement?: string;
  sponsorLabel: string;
  title: string;
  subtitle?: string;
  ctaLabel: string;
  imageUrl?: string;
  targetType: 'external_url' | 'app_target';
  targetValue: string;
}

export function PromotionCard(props: {
  promotion: PromotionCardData;
  placement: string;
  onOpen: (promotion: PromotionCardData) => void;
  onView?: (promotion: PromotionCardData) => void;
  testId?: string;
}) {
  const p = props.promotion;
  const ref = useRef<HTMLButtonElement | null>(null);
  const seen = useRef(false);
  const [allowed, setAllowed] = useState(true);
  const onView = props.onView;
  /**
   * 父组件每次渲染都会传入新对象（{...items[0], placement}），若直接把 p 放进
   * 观测 effect 的依赖里，每次父渲染都会 dispose + 重新注册仲裁槽位 —— 两个广告位
   * 会互相抢占、反复显示/隐藏（实测每 4s 抖动一次）。这里用 ref 持有最新值，
   * effect 只跟随 campaignId 生命周期。
   */
  const latest = useRef(p);
  latest.current = p;
  const onViewRef = useRef(onView);
  onViewRef.current = onView;

  // 一视口最多一条广告：注册仲裁槽位 + 相交观测，二者共用同一个 handle。
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      if (onViewRef.current && !seen.current) {
        seen.current = true;
        onViewRef.current(latest.current);
      }
      return undefined;
    }
    const handle = registerAdSlot(p.campaignId, setAllowed);
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          handle.setIntersecting(entry.isIntersecting && entry.intersectionRatio >= 0.5);
          if (!entry.isIntersecting || entry.intersectionRatio < 0.5) continue;
          if (!seen.current && onViewRef.current) {
            seen.current = true;
            onViewRef.current(latest.current);
          }
        }
      },
      { threshold: [0, 0.5] },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      handle.dispose();
    };
  }, [p.campaignId]);

  return (
    <button
      ref={ref}
      type="button"
      className="ad ad-banner"
      data-testid={props.testId}
      data-placement={props.placement}
      data-ad-visible={allowed ? 'true' : 'false'}
      aria-hidden={allowed ? undefined : true}
      style={allowed ? undefined : { visibility: 'hidden' }}
      onClick={() => {
        if (!allowed) return;
        props.onOpen(p);
      }}
    >
      <span className="col flex1">
        <span className="ad-tag">{p.sponsorLabel} · 推广</span>
        <span className="ad-title">{p.title}</span>
        {p.subtitle ? <span className="ad-sub">{p.subtitle}</span> : null}
      </span>
      <span className="cta-pill">{p.ctaLabel}</span>
    </button>
  );
}
