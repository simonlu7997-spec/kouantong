/**
 * @ktt/h5 / pages / ProfilePage —— 我的（对齐 WorkBuddy 2026-10-20 设计稿「我的」页）
 *
 * 结构：页头（返回 + 标题 + 设置）→ 账号卡 → 我的订单（四筛选 + 列表）→ 常用服务 → 设置 → 退出登录。
 * 数据来自 GET /me/profile；无数据时显示空态，不编造演示内容。
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, LocaleSwitcher } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { SUPPORTED_LOCALES } from '../index.ts';
import { apiFetch, ensureAnonymousSession } from '../lib/api.ts';
import { Icon, type IconName } from '../components/Icon.tsx';
import { AppShell } from '../components/AppShell.tsx';
import { shortAddress } from '../lib/short-address.ts';

type OrderFilter = 'all' | 'pending_payment' | 'pending_checkin' | 'pending_review';

interface ProfileOrder {
  orderId: string;
  type: 'hotel' | 'shopping' | 'ride';
  title: string;
  subtitle: string;
  status: string;
  statusLabel: string;
  amountFen: number;
  target: { screen: string; query?: Record<string, string> };
}

interface ProfileData {
  profile: {
    displayName: string;
    memberTier: string;
    phoneMasked: string | null;
    locales: string;
  };
  orders: {
    counts: Record<OrderFilter, number>;
    items: ProfileOrder[];
  };
  services: {
    coupons: number;
    favorites: number;
    addresses: number;
  };
  version: string;
}

const ROUTE: Record<string, string> = { home: '/', chat: '/chat', stay: '/stay', shop: '/shop', ride: '/ride' };

function targetPath(target: { screen: string; query?: Record<string, string> }): string {
  const base = ROUTE[target.screen] ?? '/';
  return target.query ? base + '?' + new URLSearchParams(target.query).toString() : base;
}

function yuan(fen: number): string {
  if (!fen) return '';
  const value = fen / 100;
  return '¥' + (Number.isInteger(value) ? String(value) : value.toFixed(2));
}

export function ProfilePage() {
  const navigate = useNavigate();
  const { locale, t, change } = useLocale();
  const [data, setData] = useState<ProfileData | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<OrderFilter>('all');
  const [notice, setNotice] = useState<string | null>(null);

  const load = (): void => {
    setFailed(false);
    void (async () => {
      try {
        await ensureAnonymousSession(locale);
        const body = await apiFetch<ProfileData>('/me/profile?locale=' + locale);
        setData(body);
      } catch {
        setFailed(true);
      }
    })();
  };

  useEffect(load, [locale]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const orders = useMemo(() => {
    const items = data?.orders.items ?? [];
    if (filter === 'all') return items;
    return items.filter((item) => item.status === filter);
  }, [data, filter]);

  const filters: Array<{ key: OrderFilter; icon: IconName; label: string }> = [
    { key: 'all', icon: 'order', label: t('me.orders.all') },
    { key: 'pending_payment', icon: 'wallet', label: t('me.orders.pendingPayment') },
    { key: 'pending_checkin', icon: 'bed', label: t('me.orders.pendingCheckin') },
    { key: 'pending_review', icon: 'rate', label: t('me.orders.pendingReview') },
  ];

  const services: Array<{ icon: IconName; label: string; value?: string; onClick: () => void }> = [
    { icon: 'wallet', label: t('me.service.coupons'), value: data ? String(data.services.coupons) : '', onClick: () => setNotice(t('me.service.coupons')) },
    { icon: 'invoice', label: t('me.service.invoice'), onClick: () => setNotice(t('me.service.invoice')) },
    { icon: 'user', label: t('me.service.guests'), onClick: () => setNotice(t('me.service.guests')) },
    { icon: 'addr', label: t('me.service.addresses'), onClick: () => setNotice(t('me.service.addresses')) },
    { icon: 'fav', label: t('me.service.favorites'), onClick: () => setNotice(t('me.service.favorites')) },
    { icon: 'headset', label: t('me.service.support'), onClick: () => setNotice(t('me.service.support')) },
  ];

  const statusChip = (status: string): string => {
    if (status === 'pending_payment') return 'chip chip-cream';
    if (status === 'pending_checkin') return 'chip chip-green';
    if (status === 'pending_review') return 'chip chip-solid-green';
    return 'chip chip-green';
  };

  return (
    <AppShell testId="me-page">
      <div className="page-head">
        <button type="button" className="round-btn" data-testid="me-back" aria-label={t('common.back')} onClick={() => navigate('/')}>
          <Icon name="chevLeft" size={18} />
        </button>
        <div className="col flex1">
          <h1 className="page-title">{t('me.title')}</h1>
          <span className="page-sub">{t('me.subtitle')}</span>
        </div>
        <LocaleSwitcher
          locales={SUPPORTED_LOCALES.map((value) => ({ value, label: t('locale.' + value) }))}
          current={locale}
          onChange={(next) => change(next as typeof locale)}
        />
      </div>

      {failed ? (
        <div className="card" data-testid="me-error">
          <span className="meta-9">{t('home.loadFailed')}</span>
          <Button variant="ghost" onClick={load} data-testid="me-retry">
            {t('common.retry')}
          </Button>
        </div>
      ) : null}

      <div className="card me-profile" data-testid="me-profile-card">
        <div className="me-avatar">
          <Icon name="userAlt" size={24} />
        </div>
        <div className="col flex1">
          <div className="row-gap10 align-center">
            <span className="strong-13">{data?.profile.displayName ?? t('me.visitor')}</span>
            <span className="chip chip-cream">
              {t(data?.profile.memberTier === 'vip' ? 'me.tier.vip' : 'me.tier.visitor')}
            </span>
          </div>
          <span className="meta-9">
            {data?.profile.phoneMasked ? data.profile.phoneMasked + ' · ' : ''}
            {data?.profile.locales ?? '中文 / Русский / Қазақша'}
          </span>
        </div>
        <Icon name="chevRight" size={11} />
      </div>

      <div className="card me-block">
        <div className="row-between me-block-head">
          <span className="section-title sm">{t('me.orders.title')}</span>
          <button
            type="button"
            className="more"
            data-testid="me-orders-all"
            onClick={() => navigate('/?orders=1')}
          >
            {t('me.orders.allOrders')}
          </button>
        </div>
        <div className="me-orders" data-testid="me-order-filters">
          {filters.map((item) => {
            const count = data?.orders.counts[item.key] ?? 0;
            return (
              <button
                key={item.key}
                type="button"
                className={filter === item.key ? 'mo-item is-active' : 'mo-item'}
                data-mof={item.key}
                onClick={() => setFilter(item.key)}
              >
                <span className="mo-ico">
                  <Icon name={item.icon} size={18} />
                </span>
                <span className="mo-lab">{item.label}</span>
                {count > 0 ? <span className="mo-dot">{count}</span> : null}
              </button>
            );
          })}
        </div>
        <div className="me-order-list" data-testid="me-order-list">
          {orders.length === 0 ? (
            <p className="me-empty">{t('me.orders.empty')}</p>
          ) : (
            orders.map((order) => (
              <button
                key={order.orderId}
                type="button"
                className="mo-row"
                data-order-id={order.orderId}
                onClick={() => {
                  // 住宿/代搜统一进订单详情页；ride 没有订单实体，保持原目标页。
                  if (order.type === 'hotel' || order.type === 'shopping') {
                    navigate('/orders/' + order.orderId + '?type=' + order.type);
                    return;
                  }
                  navigate(targetPath(order.target));
                }}
              >
                <div className="col flex1">
                  <span className="strong-12">{shortAddress(order.title)}</span>
                  <span className="meta-9">
                    {order.amountFen ? yuan(order.amountFen) + ' · ' : ''}
                    {order.subtitle}
                  </span>
                </div>
                <span className={statusChip(order.status)}>{order.statusLabel}</span>
              </button>
            ))
          )}
        </div>
      </div>

      <div className="card me-block">
        <div className="row-between me-block-head">
          <span className="section-title sm">{t('me.services.title')}</span>
        </div>
        <div className="me-services" data-testid="me-services">
          {services.map((item) => (
            <button key={item.label} type="button" className="ms-item" onClick={item.onClick}>
              <span className="ms-ico">
                <Icon name={item.icon} size={18} />
              </span>
              <span className="ms-lab">{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="card me-block">
        <div className="row-between me-block-head">
          <span className="section-title sm">{t('me.settings.title')}</span>
        </div>
        <div className="me-settings" data-testid="me-settings">
          <button type="button" className="ms-row" onClick={() => setNotice(t('me.settings.security'))}>
            <span className="msr-ico">
              <Icon name="shield" size={17} />
            </span>
            <span className="msr-lab">{t('me.settings.security')}</span>
            <span className="msr-chev">
              <Icon name="chevRight" size={12} />
            </span>
          </button>
          <button type="button" className="ms-row" onClick={() => setNotice(t('home.notifications'))}>
            <span className="msr-ico">
              <Icon name="msg" size={17} />
            </span>
            <span className="msr-lab">{t('me.settings.notifications')}</span>
            <span className="msr-chev">
              <Icon name="chevRight" size={12} />
            </span>
          </button>
          <button
            type="button"
            className="ms-row"
            data-testid="me-settings-language"
            onClick={() => {
              const next = locale === 'zh-CN' ? 'ru-RU' : locale === 'ru-RU' ? 'kk-KZ' : 'zh-CN';
              change(next as typeof locale);
            }}
          >
            <span className="msr-ico">
              <Icon name="globe" size={17} />
            </span>
            <span className="msr-lab">{t('me.settings.language')}</span>
            <span className="msr-val">{t('locale.' + locale)}</span>
            <span className="msr-chev">
              <Icon name="chevRight" size={12} />
            </span>
          </button>
          <button type="button" className="ms-row" onClick={() => setNotice(t('me.settings.cacheCleared'))}>
            <span className="msr-ico">
              <Icon name="trash" size={17} />
            </span>
            <span className="msr-lab">{t('me.settings.clearCache')}</span>
            <span className="msr-chev">
              <Icon name="chevRight" size={12} />
            </span>
          </button>
          <div className="ms-row" style={{ cursor: 'default' }}>
            <span className="msr-ico">
              <Icon name="info" size={17} />
            </span>
            <span className="msr-lab">{t('me.settings.about')}</span>
            <span className="msr-val">{data?.version ?? 'v2.0'}</span>
          </div>
        </div>
      </div>

      <button type="button" className="me-logout" data-testid="me-logout" onClick={() => setNotice(t('me.logout.demo'))}>
        <Icon name="logout" size={17} />
        <span>{t('me.logout')}</span>
      </button>

      {notice ? (
        <p className="me-empty" role="status" data-testid="me-notice">
          {notice}
        </p>
      ) : null}
    </AppShell>
  );
}
