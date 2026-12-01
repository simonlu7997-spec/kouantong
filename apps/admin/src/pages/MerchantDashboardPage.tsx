import { useEffect } from 'react';
import { Card, Col, Row, Statistic, Typography } from 'antd';
import { apiFetch } from '../lib/api.ts';
import { ADMIN_ANALYTICS_EVENT, track } from '../lib/analytics.ts';
import { todayIso } from '../lib/dates.ts';
import { useAsync } from '../lib/use-async.ts';

interface MerchantDashboard {
  views: number;
  leads: number;
  effectiveLeads: number;
  orders: number;
  conversionRate: number;
}

export function MerchantDashboardPage() {
  const to = todayIso();
  const fromDate = new Date(to + 'T00:00:00Z');
  fromDate.setUTCDate(fromDate.getUTCDate() - 6);
  const from = fromDate.toISOString().slice(0, 10);
  const { data, error, loading } = useAsync(
    () => apiFetch<MerchantDashboard>('/merchant/dashboard?from=' + from + '&to=' + to),
    [from, to],
  );

  useEffect(() => {
    track(ADMIN_ANALYTICS_EVENT.merchantDashboardViewed, { from, to });
  }, [from, to]);

  return (
    <div className="ktt-admin-page" data-testid="merchant-dashboard-page">
      <Typography.Title level={4}>经营看板（本商家）</Typography.Title>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Row gutter={16}>
        <Col span={6}>
          <Card loading={loading}>
            <Statistic title="浏览量" value={data?.views ?? 0} />
          </Card>
        </Col>
        <Col span={6}>
          <Card loading={loading}>
            <Statistic title="线索" value={data?.leads ?? 0} />
          </Card>
        </Col>
        <Col span={6}>
          <Card loading={loading}>
            <Statistic title="有效线索" value={data?.effectiveLeads ?? 0} />
          </Card>
        </Col>
        <Col span={6}>
          <Card loading={loading}>
            <Statistic title="转化率" value={(data?.conversionRate ?? 0) * 100} precision={1} suffix="%" />
          </Card>
        </Col>
      </Row>
    </div>
  );
}
