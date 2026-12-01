/**
 * @ktt/h5 / pages / ShoppingPage —— 购物代搜：描述 → POST /shopping/requests → /search → /select → 跳订单状态。
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { apiFetch, newClientMessageId, type ShoppingRequestListItem } from '../lib/api.ts';
import { H5_ANALYTICS_EVENT, track } from '../lib/analytics.ts';
import { Icon } from '../components/Icon.tsx';
import { TabBar } from '../components/TabBar.tsx';

interface Quote {
  quoteId: string;
  title: string;
  totalFen: number;
  itemPriceFen: number;
  estimatedShippingFen: number;
  serviceFeeFen: number;
  rank: number;
}

export function ShoppingPage() {
  const { locale, t } = useLocale();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [quotes, setQuotes] = useState<Quote[] | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requests, setRequests] = useState<ShoppingRequestListItem[] | null>(null);

  /** 只读状态入口：会话内确认后落成的代搜需求（GET /shopping/requests）。 */
  const loadRequests = useCallback(async () => {
    try {
      const page = await apiFetch<{ items: ShoppingRequestListItem[] }>('/shopping/requests');
      setRequests(page.items ?? []);
    } catch {
      setRequests([]);
    }
  }, []);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const search = async () => {
    if (text.trim().length === 0) return;
    setLoading(true);
    setError(null);
    try {
      const created = await apiFetch<{ requestId: string }>('/shopping/requests', {
        method: 'POST',
        headers: { 'Idempotency-Key': newClientMessageId() },
        body: { locale, originalText: text.trim() },
      });
      setRequestId(created.requestId);
      const searched = await apiFetch<{ quotes: Quote[] }>('/shopping/requests/' + created.requestId + '/search', {
        method: 'POST',
        body: { refresh: false },
      });
      setQuotes(searched.quotes);
      track(H5_ANALYTICS_EVENT.candidatesPresented, {
        category: 'shopping',
        candidateCount: searched.quotes.length,
      });
      await loadRequests();
    } catch {
      setError(t('chat.errorGeneric'));
    } finally {
      setLoading(false);
    }
  };

  const select = async (quoteId: string) => {
    if (!requestId) return;
    setLoading(true);
    setError(null);
    try {
      const result = await apiFetch<{ shoppingOrder: { orderId: string } }>(
        '/shopping/requests/' + requestId + '/select',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': newClientMessageId() },
          body: { quoteId },
        },
      );
      track(H5_ANALYTICS_EVENT.orderCreated, {
        category: 'shopping',
        orderId: result.shoppingOrder.orderId,
      });
      navigate('/orders/' + result.shoppingOrder.orderId + '?type=shopping');
    } catch {
      setError(t('chat.errorGeneric'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="ktt-app bx-app" data-testid="shopping-page">
      <div className="bx-screen">
        <div className="page-head">
          <div className="row-gap10 align-center">
            <button type="button" className="round-btn round-btn--back" aria-label={t('common.back')} onClick={() => navigate('/')}>
              <Icon name="back" size={17} />
            </button>
            <div className="col">
              <h1 className="page-title">{t('shopping.title')}</h1>
              <span className="page-sub">{t('cards.shopping.desc')}</span>
            </div>
          </div>
          <button type="button" className="round-btn" aria-label={t('chat.shortcutsTitle')} onClick={() => void search()}>
            <Icon name="help" size={17} />
          </button>
        </div>

        <div className="content pad0">
          <div className="search-hero">
            <div className="sfield">
              <Icon name="search" size={15} />
              <input
                data-testid="shopping-input"
                aria-label={t('shopping.describeLabel')}
                placeholder={t('shopping.describeLabel')}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void search();
                  }
                }}
              />
              <button
                type="button"
                className="sgo"
                data-testid="shopping-search"
                aria-label={t('shopping.search')}
                disabled={loading}
                onClick={() => void search()}
              >
                <Icon name="arrow" size={16} />
              </button>
            </div>
            <div className="hot-tags">
              <span className="hot-label">{t('chat.shortcutsTitle')}</span>
              <button type="button" className="htag" onClick={() => setText(t('cards.shopping.title'))}>
                {t('cards.shopping.title')}
              </button>
              <button type="button" className="htag" onClick={() => setText(t('cards.orders.title'))}>
                {t('cards.orders.title')}
              </button>
            </div>
          </div>

          <div className="steps" aria-hidden="true">
            <span className="step is-active">{t('shopping.step1')}</span>
            <span className="step">{t('shopping.step2')}</span>
            <span className="step">{t('shopping.step3')}</span>
            <span className="step">{t('shopping.step4')}</span>
          </div>

          <div className="rule-note">
            <Icon name="info" size={12} />
            <span>{t('cards.shopping.desc')}</span>
          </div>

          {error ? <p className="ktt-notice">{error}</p> : null}

          {requests && requests.length > 0 ? (
            <section className="col" style={{ gap: 8 }}>
              <p className="section-title sm">{t('cards.shopping.title')}</p>
              <ul className="ktt-list" data-testid="shopping-requests">
                {requests.map((item) => (
                  <li key={item.requestId} className="proxy-card">
                    <div className="row-between">
                      <span className="card-head" data-testid="request-no">
                        {t('confirm.requestNoLabel')}: {item.requestNo}
                      </span>
                      <span className="chip chip-green" data-testid="request-status">
                        {t('confirm.statusLabel')}: {item.status}
                      </span>
                    </div>
                    {item.budgetMaxFen !== null ? (
                      <span className="meta-9">
                        {t('confirm.budget')}: {t('confirm.budgetWithin', { amount: (item.budgetMaxFen / 100).toFixed(2) })}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {quotes && quotes.length === 0 ? <div className="ktt-notice">{t('shopping.empty')}</div> : null}

          {quotes && quotes.length > 0 ? (
            <ul className="ktt-list" data-testid="shopping-quotes">
              {quotes.map((quote) => (
                <li key={quote.quoteId} className="product-card">
                  <span className="ph ph-60" aria-hidden="true">
                    <span>{quote.rank}</span>
                  </span>
                  <div className="col flex1">
                    <span className="strong-11">{quote.title}</span>
                    <div className="price-row">
                      <span className="price sm" data-testid="quote-total">
                        {t('shopping.total')} ¥{(quote.totalFen / 100).toFixed(2)}
                      </span>
                    </div>
                    <div className="bx-card-actions">
                      <Button size="sm" disabled={loading} onClick={() => void select(quote.quoteId)}>
                        {t('choices.select')}
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <TabBar active="shop" />
      </div>
    </div>
  );
}
