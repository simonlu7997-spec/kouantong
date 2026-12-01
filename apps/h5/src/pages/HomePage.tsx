/**
 * @ktt/h5 / pages / HomePage —— 首页（ARCH_SPEC_redesign_v2 §3.1）
 *
 * Hero + 语言胶囊 + 四业务宫格 + 进行中事项 + AD-01/AD-02 + 附近精选 + 通知。
 * 数据来自 GET /home 与 GET /promotions；不显示任何硬编码演示数据。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LocaleSwitcher } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { SUPPORTED_LOCALES } from '../index.ts';
import { apiFetch, ensureAnonymousSession } from '../lib/api.ts';
import { projectTaskPhase, type TaskDomain } from '@ktt/contracts';
import {
  isVoiceSecureContext,
  primeRealtimeAudio,
  probeRealtimeVoiceSupport,
  RealtimeVoiceSession,
} from '../lib/voice-realtime.ts';
import { useAsync } from '../lib/use-async.ts';
import { Icon } from '../components/Icon.tsx';
import { AppShell } from '../components/AppShell.tsx';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { PromotionCard, type PromotionCardData } from '../components/PromotionCard.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { SkeletonActiveRow, SkeletonMiniCards } from '../components/Skeleton.tsx';
import { track, H5_ANALYTICS_EVENT } from '../lib/analytics.ts';

interface HomeData {
  location: { label: string; source: string };
  notifications: { unreadCount: number; items: Array<{ id: string; type: string; title: string; occurredAt: string; target?: { screen: string; query?: Record<string, string> } }> };
  activeItems: Array<{ id: string; type: string; status: string; title: string; subtitle: string; target: { screen: string; query?: Record<string, string> } }>;
  nearby: Array<{ merchantId: string; categoryCode: string; displayName: string; distanceBasis: string; distanceMeters?: number; imageUrl?: string; rating?: number; priceSummary?: string; target: { screen: string; query?: Record<string, string> } }>;
}

interface PromoList { items: PromotionCardData[] }

function targetPath(target: { screen: string; query?: Record<string, string> }): string {
  // 进行中的住宿/代搜订单直接进订单详情，而不是回到业务首页。
  if (target.screen === 'order') {
    const orderId = target.query?.orderId ?? '';
    const type = target.query?.type === 'shopping' ? 'shopping' : 'hotel';
    return '/orders/' + orderId + '?type=' + type;
  }
  const route: Record<string, string> = { home: '/', chat: '/chat', stay: '/stay', shop: '/shop', ride: '/ride' };
  const base = route[target.screen] ?? '/';
  const qs = target.query ? '?' + new URLSearchParams(target.query).toString() : '';
  return base + qs;
}

/** 通知时间：手机上一屏内要能读懂，不直接展示 ISO 原文。 */
function formatNoticeTime(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return time;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return time;
  return date.toLocaleDateString(locale, { month: 'numeric', day: 'numeric' }) + ' ' + time;
}

const NOTICE_ICON: Record<string, 'bed' | 'bag' | 'car' | 'bell' | 'msg'> = {
  hotel: 'bed',
  stay: 'bed',
  shopping: 'bag',
  shop: 'bag',
  ride: 'car',
  order: 'bag',
  system: 'bell',
};

const TILES = [
  { testId: 'card-hotel', icon: 'bed' as const, labelKey: 'home.service.stay', latin: 'ОТЕЛЬ', to: '/stay' },
  { testId: 'card-shopping', icon: 'bag' as const, labelKey: 'home.service.shop', latin: 'ПОИСК', to: '/shop' },
  { testId: 'card-food', icon: 'bowl' as const, labelKey: 'home.service.foodLeisure', latin: 'ЕДА', to: '/stay?segment=food' },
  { testId: 'card-ride', icon: 'car' as const, labelKey: 'home.service.ride', latin: 'ТАКСИ', to: '/ride' },
];

export function HomePage() {
  const { locale, t, change } = useLocale();
  const navigate = useNavigate();
  const [notifOpen, setNotifOpen] = useState(false);
  /** 本次会话内已把通知标记为已读：角标立即清零，不必等下一次 /home 刷新。 */
  const [notifSeen, setNotifSeen] = useState(false);
  const [draft, setDraft] = useState('');
  const [recording, setRecording] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const sessionRef = useRef<RealtimeVoiceSession | null>(null);
  const recordingRef = useRef(false);
  const startPromiseRef = useRef<Promise<void> | null>(null);

  /** 文字提问：带上草稿跳到小二哥对话页，由对话页接管发送。 */
  const submitDraft = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    navigate('/chat', { state: { initialText: text } });
  };

  /**
   * 按住说话（与对话页交互统一）：按下开始、松手结束。
   * 必须走实时通道 /voice/realtime —— 当前 provider=dashscope 只支持实时 ASR，
   * HTTP /voice/transcriptions 会直接返回 KTT_2601 provider_unavailable。
   * 识别到文本后跳对话页并自动发送；失败留在首页提示，不跳转。
   */
  const startVoice = (): void => {
    if (recordingRef.current || startPromiseRef.current) return;
    setVoiceNotice(null);
    if (!isVoiceSecureContext()) {
      setVoiceNotice(t('voice.needsHttps'));
      return;
    }
    const primed = primeRealtimeAudio();
    let supported = true;
    try {
      supported = probeRealtimeVoiceSupport(primed).supported;
    } catch {
      supported = true;
    }
    if (!supported) {
      setVoiceNotice(t('voice.unsupported'));
      return;
    }
    const opening = (async (): Promise<void> => {
      try {
        await ensureAnonymousSession(locale);
        const session = new RealtimeVoiceSession({
          locale,
          callbacks: { onError: () => setVoiceNotice(t('voice.failed')) },
        });
        sessionRef.current = session;
        await session.start();
        recordingRef.current = true;
        setRecording(true);
      } catch {
        sessionRef.current?.dispose();
        sessionRef.current = null;
        setVoiceNotice(t('voice.failed'));
      }
    })();
    startPromiseRef.current = opening;
    void opening.finally(() => {
      startPromiseRef.current = null;
    });
  };

  const stopVoice = (): void => {
    if (!recordingRef.current && !startPromiseRef.current) return;
    void (async () => {
      // 松手可能早于 WS 握手完成：等 start 收尾后再统一 stop，避免丢掉整句语音。
      await (startPromiseRef.current ?? Promise.resolve()).catch(() => undefined);
      const session = sessionRef.current;
      sessionRef.current = null;
      recordingRef.current = false;
      setRecording(false);
      if (!session) return;
      try {
        const outcome = await session.stop();
        const text = outcome.text.trim();
        if (!text) {
          session.dispose();
          setVoiceNotice(t('voice.failed'));
          return;
        }
        // 首页不需要 TTS：不等待播放，落地后由对话页接管。
        session.disposeAfterTts(0);
        navigate('/chat', { state: { initialText: text } });
      } catch {
        session.dispose();
        setVoiceNotice(t('voice.failed'));
      }
    })();
  };

  // /home 需要 kt_vid 访客身份：首屏必须先建立匿名会话，否则 401 → 首页「附近/进行中」恒为空。
  const home = useAsync(
    async () => {
      await ensureAnonymousSession(locale);
      return apiFetch<HomeData>('/home?' + new URLSearchParams({ locale }).toString());
    },
    [locale],
  );
  const banner = useAsync(
    () => apiFetch<PromoList>('/promotions?' + new URLSearchParams({ placement: 'HOME_BANNER', locale }).toString()),
    [locale],
  );
  const native = useAsync(
    () => apiFetch<PromoList>('/promotions?' + new URLSearchParams({ placement: 'HOME_NEARBY_SLOT_3', locale }).toString()),
    [locale],
  );

  /**
   * 广告对象必须做成引用稳定的值：每次渲染都新建 {...item} 会让 PromotionCard 的
   * 观测 effect 反复 dispose/注册，两个广告位互相抢占 → 卡片每 4s 闪一下（用户反馈的「上下跳动」）。
   */
  const bannerPromotion = useMemo<PromotionCardData | null>(() => {
    const item = banner.data?.items?.[0];
    return item ? { ...item, placement: 'HOME_BANNER' } : null;
  }, [banner.data]);
  const nearbyPromotion = useMemo<PromotionCardData | null>(() => {
    const item = native.data?.items?.[0];
    return item ? { ...item, placement: 'HOME_NEARBY_SLOT_3' } : null;
  }, [native.data]);

  const trackPromotionView = (promotion: PromotionCardData): void => {
    track(H5_ANALYTICS_EVENT.promotionViewed, {
      channel: 'h5',
      campaignId: promotion.campaignId,
      placement: promotion.placement ?? 'unknown',
    });
  };

  const openPromotion = (promotion: PromotionCardData): void => {
    track(H5_ANALYTICS_EVENT.promotionClicked, {
      channel: 'h5',
      campaignId: promotion.campaignId,
      placement: promotion.placement ?? 'unknown',
    });
    const { targetType, targetValue } = promotion;
    if (targetType === 'external_url' && targetValue.startsWith('https://')) {
      window.location.href = targetValue;
    } else if (targetType === 'app_target') {
      navigate(targetPath({ screen: targetValue.split('?')[0] ?? '/', query: undefined }));
    }
  };

  /** 距离文案：授权定位显示「距你」，否则显示「距口岸」；无坐标时隐藏，绝不编造。 */
  const distanceLabel = (item: HomeData['nearby'][number]): string => {
    if (item.distanceMeters === undefined) return '';
    const meters = Math.round(item.distanceMeters);
    const distance = meters >= 1000 ? (meters / 1000).toFixed(1) + ' km' : meters + ' m';
    const basis = item.distanceBasis === 'user' ? t('home.nearby.distanceUser') : t('home.nearby.distance');
    return distance + ' · ' + basis;
  };

  const data = home.data;
  const activeItems = data?.activeItems ?? [];
  const nearby = data?.nearby ?? [];

  // 附近精选：每屏 2 家、共 4 屏（scroll-snap 分页轮播）
  const nearbyPages = useMemo(() => {
    const pages: Array<typeof nearby> = [];
    for (let index = 0; index < nearby.length; index += 2) {
      pages.push(nearby.slice(index, index + 2));
    }
    return pages.slice(0, 4);
  }, [nearby]);
  const nearbyRef = useRef<HTMLDivElement | null>(null);
  const [nearbyPage, setNearbyPage] = useState(0);
  /**
   * 页码解析统一走「页元素的 offsetLeft」而不是 clientWidth 整数倍：
   * iOS 上 padding/border 与亚像素宽度会让 scrollLeft 与 clientWidth*n 有偏差，
   * 按最接近的页元素定位更稳。
   */
  const nearbyPageElements = (): HTMLElement[] =>
    nearbyRef.current
      ? Array.from(nearbyRef.current.querySelectorAll<HTMLElement>('[data-testid^="home-nearby-page-"]'))
      : [];
  const nearestNearbyPage = (): number => {
    const element = nearbyRef.current;
    const pages = nearbyPageElements();
    if (!element || pages.length === 0) return 0;
    let best = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    pages.forEach((page, index) => {
      const distance = Math.abs(page.offsetLeft - element.scrollLeft);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    });
    return best;
  };
  const onNearbyScroll = (): void => {
    if (!nearbyRef.current) return;
    setNearbyPage(nearestNearbyPage());
  };
  /** 滚动停稳后对齐到最近页：旧版 iOS 的 scroll-snap 可能不生效，这里做兜底吸附。 */
  const settleNearbyPage = (): void => {
    const element = nearbyRef.current;
    const pages = nearbyPageElements();
    if (!element || pages.length === 0) return;
    const index = nearestNearbyPage();
    const target = pages[index];
    if (target && Math.abs(element.scrollLeft - target.offsetLeft) > 1) {
      element.scrollTo({ left: target.offsetLeft, behavior: 'auto' });
    }
    setNearbyPage(index);
  };
  useEffect(() => {
    const element = nearbyRef.current;
    if (!element) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onScrollSettled = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(settleNearbyPage, 140);
    };
    element.addEventListener('scroll', onScrollSettled, { passive: true });
    element.addEventListener('scrollend', settleNearbyPage);
    return () => {
      element.removeEventListener('scroll', onScrollSettled);
      element.removeEventListener('scrollend', settleNearbyPage);
      if (timer) clearTimeout(timer);
    };
  }, [nearbyPages.length]);
  const goNearbyPage = (index: number): void => {
    const element = nearbyRef.current;
    const target = nearbyPageElements()[index];
    if (!element || !target) return;
    element.scrollTo({ left: target.offsetLeft, behavior: 'smooth' });
    setNearbyPage(index);
  };

  // ── 自动轮播：每 4s 自动翻页；用户触摸/拖动时暂停 8s；系统「减弱动态效果」时禁用 ──
  const [interacting, setInteracting] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(query.matches);
    const onChange = (event: MediaQueryListEvent): void => setReducedMotion(event.matches);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    const onVisibility = (): void => setInteracting(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    if (nearbyPages.length <= 1 || interacting || reducedMotion) return undefined;
    const timer = setInterval(() => {
      const element = nearbyRef.current;
      const pages = nearbyPageElements();
      if (!element || pages.length === 0) return;
      const next = (nearestNearbyPage() + 1) % pages.length;
      const target = pages[next];
      if (target) element.scrollTo({ left: target.offsetLeft, behavior: 'smooth' });
      setNearbyPage(next);
    }, 4000);
    return () => clearInterval(timer);
  }, [nearbyPages.length, interacting, reducedMotion]);

  /** 用户开始交互：暂停自动轮播，松手 8 秒后恢复。 */
  const pauseAutoplay = (): void => {
    setInteracting(true);
    if (resumeTimer.current) clearTimeout(resumeTimer.current);
    resumeTimer.current = setTimeout(() => setInteracting(false), 8000);
  };

  return (
    <AppShell active="home" testId="home-page">
      <header className="hero">
        <div className="topbar">
          <div className="brand">
            <span aria-hidden="true" style={{ color: 'var(--gold)', display: 'inline-flex' }}>
              <Icon name="star" size={22} />
            </span>
            <span className="brand-name">{t('brand.name')}</span>
            <span className="brand-div" aria-hidden="true" />
            <span className="brand-sub">{t('brand.service')}</span>
          </div>
          <div className="actions">
            <LocaleSwitcher
              locales={SUPPORTED_LOCALES.map((value) => ({ value, label: t('locale.' + value) }))}
              current={locale}
              onChange={(next) => change(next as typeof locale)}
            />
            <button
              type="button"
              className="avatar-btn"
              data-testid="home-profile"
              onClick={() => navigate('/me')}
              aria-label={t('me.title')}
            >
              <Icon name="userAlt" size={19} />
            </button>
            <button
              type="button"
              className="bell-btn"
              data-testid="home-notifications"
              onClick={() => {
                setNotifOpen(true);
                // 打开即视为已读：把水位线推到当前时刻，角标本地先清零。
                setNotifSeen(true);
                void apiFetch('/home/notifications/seen', { method: 'POST' }).catch(() => {
                  /* 标记失败不影响查看；下次打开会重试 */
                });
              }}
              aria-label={t('home.notifications')}
            >
              <Icon name="bell" size={20} />
              {data && data.notifications.unreadCount > 0 && !notifSeen ? (
                <span className="bx-badge">{data.notifications.unreadCount}</span>
              ) : null}
            </button>
          </div>
        </div>

        <div className="greeting">
          <h1 className="greet-title">{t('home.greeting')}</h1>
          <div className="loc-row">
            <Icon name="pin" size={12} />
            <span>{data?.location.label ?? t('home.location.default')}</span>
          </div>
        </div>

        <div className="search-wrap">
          <form className="askbar" data-testid="home-ask" onSubmit={submitDraft}>
            <span className="mic-circle" aria-hidden="true">
              <Icon name="mic" size={19} />
            </span>
            {/* aria-label 必须在 onChange 的箭头函数之前：静态检查按首个 ">" 截断标签 */}
            <input className="askbar__input" aria-label={t('voice.prompt')} placeholder={t('voice.prompt')} value={draft} onChange={(event) => setDraft(event.target.value)} data-testid="home-ask-input" enterKeyHint="send" autoComplete="off" />
            <button type="button" className={recording ? 'go-btn is-rec' : 'go-btn'} data-testid="home-ask-voice" aria-label={recording ? t('voice.recording') : t('voice.hold')} aria-pressed={recording} onPointerDown={(event) => { event.preventDefault(); try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ } startVoice(); }} onPointerUp={(event) => { event.preventDefault(); try { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* ignore */ } stopVoice(); }} onPointerCancel={() => stopVoice()} onPointerLeave={(event) => { if (event.pointerType === 'mouse') stopVoice(); }} onContextMenu={(event) => event.preventDefault()} onKeyDown={(event) => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); if (!recordingRef.current) startVoice(); } }} onKeyUp={(event) => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); stopVoice(); } }}>
              <Icon name="mic" size={17} />
            </button>
          </form>
          {voiceNotice ? (
            <p className="trust-note" data-testid="home-voice-notice">
              {voiceNotice}
            </p>
          ) : null}
        </div>
        <i className="kilim" aria-hidden="true" />
      </header>

      <div className="biz-grid" data-testid="business-cards">
        {TILES.map((tile) => (
          <button
            key={tile.testId}
            type="button"
            className="tile"
            data-testid={tile.testId}
            onClick={() => navigate(tile.to)}
          >
            <span className="ico-circle">
              <Icon name={tile.icon} size={19} />
            </span>
            <span className="tile-label">{t(tile.labelKey)}</span>
            <span className="tile-latin">{tile.latin}</span>
          </button>
        ))}
      </div>

      {bannerPromotion ? (
        <PromotionCard
          promotion={bannerPromotion}
          placement="HOME_BANNER"
          onOpen={openPromotion}
          onView={trackPromotionView}
          testId="ad-01"
        />
      ) : null}

      <div className="row-between section-head">
        <span className="section-title">{t('home.active.title')}</span>
      </div>
      {home.loading ? (
        <SkeletonActiveRow />
      ) : activeItems.length === 0 ? (
        <EmptyState message={t('home.active.empty')} testId="home-active-empty" />
      ) : (
        <div className="carousel scroll-x" data-testid="home-active">
          {activeItems.map((item) => {
            // 展示阶段由领域状态纯投影得出（expired 是独立阶段，不归入失败）。
            const domain: TaskDomain =
              item.type === 'hotel_order' ? 'hotel' : item.type === 'ride_request' ? 'ride' : 'shopping';
            const phase = projectTaskPhase(domain, item.status);
            return (
              <button
                key={item.id}
                type="button"
                className="mini-card"
                data-phase={phase}
                onClick={() => navigate(targetPath(item.target))}
              >
                <div className="mini-info">
                  <span className="strong-12">{item.title}</span>
                  <span className="meta-9">{item.subtitle}</span>
                  {phase === 'needs_user_action' ? (
                    <span className="chip chip-cream">{t('home.active.needsAction')}</span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <div className="row-between section-head">
        <span className="section-title">{t('home.nearby.title')}</span>
        <button type="button" className="more" onClick={() => navigate('/stay')}>
          {t('common.all')}
        </button>
      </div>
      {home.loading ? (
        <SkeletonMiniCards />
      ) : home.error ? (
        // 接口失败时不要伪装成「附近暂无商家」——明确提示并给重试入口，便于排查。
        <div className="bx-empty" data-testid="home-nearby-error">
          <span className="bx-empty__text">{t('home.loadFailed')}</span>
          <button type="button" className="qchip" onClick={home.reload}>
            {t('common.retry')}
          </button>
        </div>
      ) : nearby.length === 0 ? (
        <EmptyState message={t('home.nearby.empty')} />
      ) : (
        <>
        <div className="nearby-carousel" data-testid="home-nearby" ref={nearbyRef} onScroll={onNearbyScroll} onPointerDown={pauseAutoplay} onTouchStart={pauseAutoplay} onWheel={pauseAutoplay}>
          {nearbyPages.map((page, pageIndex) => (
            <div className="nearby-page" key={pageIndex} data-testid={'home-nearby-page-' + pageIndex}>
              {page.map((item) => (
                <button
                  key={item.merchantId}
                  type="button"
                  className="mini-card nearby-card"
                  data-testid={'home-nearby-card-' + item.merchantId}
                  onClick={() => navigate('/merchants/' + item.merchantId)}
                >
                  <span className="nc-cover" aria-hidden="true">
                    {item.imageUrl ? (
                      <img src={item.imageUrl} alt="" loading="lazy" />
                    ) : (
                      <Icon name={item.categoryCode.startsWith('food') ? 'bowl' : 'bed'} size={20} />
                    )}
                  </span>
                  <div className="mini-info">
                    <span className="strong-12">{item.displayName}</span>
                    <span className="meta-9">
                      {item.priceSummary ? item.priceSummary + ' · ' : ''}
                      {distanceLabel(item)}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          ))}
        </div>
        {nearbyPages.length > 1 ? (
          <div className="dots" data-testid="home-nearby-dots">
            {nearbyPages.map((_, index) => (
              <button
                key={index}
                type="button"
                className={index === nearbyPage ? 'dot is-active' : 'dot'}
                aria-label={t('home.nearby.page', { current: index + 1, total: nearbyPages.length })}
                data-testid={'home-nearby-dot-' + index}
                onClick={() => goNearbyPage(index)}
              />
            ))}
          </div>
        ) : null}
        {/* AD-02 原先插在横滑第 3 位；改成分页轮播后放在轮播下方，避免打断 2×4 分页。 */}
        {nearbyPromotion ? (
          <PromotionCard
            promotion={nearbyPromotion}
            placement="HOME_NEARBY_SLOT_3"
            onOpen={openPromotion}
            onView={trackPromotionView}
            testId="ad-02"
          />
        ) : null}
        </>
      )}

      <BottomSheet open={notifOpen} title={t('home.notifications')} onClose={() => setNotifOpen(false)} testId="notifications-sheet">
        {data && data.notifications.items.length === 0 ? (
          <EmptyState message={t('home.notifications.empty')} testId="notifications-empty" />
        ) : (
          <div className="notif-list" data-testid="notifications-list">
            {(data?.notifications.items ?? []).map((item) => {
              const icon = NOTICE_ICON[item.type] ?? 'bell';
              return (
                <button
                  key={item.id}
                  type="button"
                  className="notif-item"
                  data-testid={'notification-' + item.id}
                  onClick={() => {
                    setNotifOpen(false);
                    if (item.target) navigate(targetPath(item.target));
                  }}
                >
                  <span className="notif-item__icon" aria-hidden="true">
                    <Icon name={icon} size={16} />
                  </span>
                  <span className="notif-item__body">
                    <span className="notif-item__title">{item.title}</span>
                    <span className="notif-item__time">{formatNoticeTime(item.occurredAt, locale)}</span>
                  </span>
                  <span className="notif-item__chev" aria-hidden="true">
                    <Icon name="chevRight" size={13} />
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </BottomSheet>
    </AppShell>
  );
}
