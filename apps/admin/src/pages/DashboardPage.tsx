import { useEffect } from 'react';
import { Card, Col, Progress, Row, Statistic, Table, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch } from '../lib/api.ts';
import { formatFen, formatDateTime } from '../lib/format.ts';
import { useAsync } from '../lib/use-async.ts';
import { todayIso, enumerateDates } from '../lib/dates.ts';
import { ADMIN_ANALYTICS_EVENT, track } from '../lib/analytics.ts';

interface FunnelStep {
  step: string;
  count: number;
  rate: number;
}

interface ShadowSummary {
  from: string;
  to: string;
  total: number;
  byAct: Array<{ key: string; count: number }>;
  byDecisionCode: Array<{ key: string; count: number }>;
  byLocale: Array<{ key: string; count: number }>;
  actSourceModelRate: number;
  codeSourceModelRate: number;
  codeAgreementRate: number | null;
  lowConfidenceRate: number;
  averageConfidence: number | null;
  missingCountHistogram: Array<{ key: number; count: number }>;
  metricsSample: number;
  taskCompletionRate: number;
  averageTurnsToDecision: number | null;
  repeatedClarificationRate: number;
  slotCorrectionRate: number;
  handoffRate: number;
  handoffsOpened: number;
  handoffsFailed: number;
  errorHandoffRate: number | null;
}

interface Overview {
  traffic: { visitors: number; sessions: number };
  funnels: FunnelStep[];
  intents: Array<{ intent: string; count: number }>;
  orders: { hotel: number; shopping: number };
  revenue: { gmvFen: number; commissionFen: number; serviceFeeFen: number };
  topMerchants: Array<{ merchantId: string; displayName: string; leads: number }>;
  aggregatedAt: string;
  /** 智能层 v1 §7.6：影子决策聚合（仅含结构与比率，不含原文/PII）。 */
  xiaoerShadow?: ShadowSummary;
}

const FUNNEL_LABEL: Record<string, string> = {
  conversation: '进入对话',
  candidates: '查看候选',
  order: '下单',
  payment: '支付',
};

const columns: TableColumnsType<Overview['topMerchants'][number]> = [
  { title: '商家', dataIndex: 'displayName' },
  { title: '线索数', dataIndex: 'leads', width: 120 },
];

export function DashboardPage() {
  const dates = enumerateDates(addDays(todayIso(), -6), todayIso());
  const from = dates[0] ?? todayIso();
  const to = dates[dates.length - 1] ?? todayIso();
  const { data, error, loading } = useAsync(
    () => apiFetch<Overview>('/admin/analytics/overview?from=' + from + '&to=' + to),
    [from, to],
  );

  useEffect(() => {
    track(ADMIN_ANALYTICS_EVENT.dashboardViewed, { from, to });
  }, [from, to]);

  const maxFunnelCount = Math.max(...(data?.funnels ?? []).map((step) => step.count), 1);
  const shadow = data?.xiaoerShadow;

  return (
    <div className="ktt-admin-page" data-testid="dashboard-page">
      <Typography.Title level={4}>运营看板</Typography.Title>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Row gutter={16}>
        <Col span={6}>
          <Card loading={loading}>
            <Statistic title="访客（埋点）" value={data?.traffic.visitors ?? 0} data-testid="traffic-visitors" />
          </Card>
        </Col>
        <Col span={6}>
          <Card loading={loading}>
            <Statistic title="会话（埋点）" value={data?.traffic.sessions ?? 0} data-testid="traffic-sessions" />
          </Card>
        </Col>
        <Col span={6}>
          <Card loading={loading}>
            <Statistic title="住宿订单" value={data?.orders.hotel ?? 0} />
          </Card>
        </Col>
        <Col span={6}>
          <Card loading={loading}>
            <Statistic title="代搜订单" value={data?.orders.shopping ?? 0} />
          </Card>
        </Col>
      </Row>
      <Row gutter={16} style={{ marginTop: 16 }}>
        <Col span={8}>
          <Card loading={loading}>
            <Statistic title="GMV" value={formatFen(data?.revenue.gmvFen ?? 0)} />
          </Card>
        </Col>
        <Col span={8}>
          <Card loading={loading}>
            <Statistic title="平台佣金" value={formatFen(data?.revenue.commissionFen ?? 0)} />
          </Card>
        </Col>
        <Col span={8}>
          <Card loading={loading}>
            <Statistic title="服务费" value={formatFen(data?.revenue.serviceFeeFen ?? 0)} />
          </Card>
        </Col>
      </Row>
      <Card title="核心漏斗（对话 → 候选 → 下单 → 支付）" style={{ marginTop: 16 }} loading={loading} data-testid="funnel-card">
        {(data?.funnels ?? []).map((step) => (
          <div key={step.step} data-testid={'funnel-step-' + step.step} style={{ marginBottom: 12 }}>
            <Typography.Text>
              {FUNNEL_LABEL[step.step] ?? step.step}：{step.count}（转化 {(step.rate * 100).toFixed(1)}%）
            </Typography.Text>
            <Progress
              percent={Math.round((step.count / maxFunnelCount) * 100)}
              showInfo={false}
              strokeColor="#1677ff"
              // 进度条本身是 role="progressbar"，必须有无障碍名（axe aria-progressbar-name）。
              // 用漏斗步骤名 + 占比，便于读屏用户脱离上方文本也能听懂当前柱条含义。
              aria-label={
                (FUNNEL_LABEL[step.step] ?? step.step) +
                ' 漏斗占比 ' +
                Math.round((step.count / maxFunnelCount) * 100) +
                '%'
              }
            />
          </div>
        ))}
        {(data?.funnels ?? []).length === 0 ? <Typography.Text type="secondary">暂无埋点数据</Typography.Text> : null}
      </Card>
      <Card
        title="小二哥智能层（shadow 影子决策）"
        style={{ marginTop: 16 }}
        loading={loading}
        data-testid="xiaoer-shadow-card"
      >
        {shadow && shadow.total > 0 ? (
          <>
            <Row gutter={16}>
              <Col span={6}>
                <Statistic title="采样决策数" value={shadow.total} data-testid="shadow-total" />
              </Col>
              <Col span={6}>
                <Statistic
                  title="模型给码占比"
                  value={shadow.codeSourceModelRate * 100}
                  precision={1}
                  suffix="%"
                  data-testid="shadow-code-source"
                />
              </Col>
              <Col span={6}>
                <Statistic
                  title="模型码与推导一致"
                  value={shadow.codeAgreementRate === null ? '—' : shadow.codeAgreementRate * 100}
                  precision={shadow.codeAgreementRate === null ? 0 : 1}
                  suffix={shadow.codeAgreementRate === null ? '' : '%'}
                  data-testid="shadow-agreement"
                />
              </Col>
              <Col span={6}>
                <Statistic
                  title="低置信占比"
                  value={shadow.lowConfidenceRate * 100}
                  precision={1}
                  suffix="%"
                  data-testid="shadow-low-confidence"
                />
              </Col>
            </Row>
            <Row gutter={16} style={{ marginTop: 16 }}>
              <Col span={6}>
                <Statistic
                  title="任务达成率"
                  value={shadow.taskCompletionRate * 100}
                  precision={1}
                  suffix="%"
                  data-testid="shadow-task-completion"
                />
              </Col>
              <Col span={6}>
                <Statistic
                  title="达成平均轮次"
                  value={shadow.averageTurnsToDecision === null ? '—' : shadow.averageTurnsToDecision}
                  precision={shadow.averageTurnsToDecision === null ? 0 : 2}
                  data-testid="shadow-turns-to-task"
                />
              </Col>
              <Col span={6}>
                <Statistic
                  title="重复澄清率"
                  value={shadow.repeatedClarificationRate * 100}
                  precision={1}
                  suffix="%"
                  data-testid="shadow-repeat-clarify"
                />
              </Col>
              <Col span={6}>
                <Statistic
                  title="槽位修正率"
                  value={shadow.slotCorrectionRate * 100}
                  precision={1}
                  suffix="%"
                  data-testid="shadow-slot-correction"
                />
              </Col>
            </Row>
            <Row gutter={16} style={{ marginTop: 16 }}>
              <Col span={8}>
                <Statistic
                  title="错误 handoff 率"
                  value={shadow.errorHandoffRate === null ? '—' : shadow.errorHandoffRate * 100}
                  precision={shadow.errorHandoffRate === null ? 0 : 1}
                  suffix={shadow.errorHandoffRate === null ? '' : '%'}
                  data-testid="shadow-error-handoff"
                />
                <Typography.Text type="secondary">
                  打开 {shadow.handoffsOpened} 次 / 失败 {shadow.handoffsFailed} 次
                </Typography.Text>
              </Col>
            </Row>
            <Row gutter={16} style={{ marginTop: 16 }}>
              <Col span={8}>
                <Typography.Text strong>动作分布</Typography.Text>
                <div data-testid="shadow-by-act">
                  {shadow.byAct.map((row) => (
                    <div key={row.key}>
                      <Typography.Text>
                        {row.key}：{row.count}（{shadow.total > 0 ? ((row.count / shadow.total) * 100).toFixed(1) : '0.0'}%）
                      </Typography.Text>
                    </div>
                  ))}
                </div>
              </Col>
              <Col span={8}>
                <Typography.Text strong>决策码分布</Typography.Text>
                <div data-testid="shadow-by-code">
                  {shadow.byDecisionCode.map((row) => (
                    <div key={row.key}>
                      <Typography.Text>
                        {row.key}：{row.count}
                      </Typography.Text>
                    </div>
                  ))}
                </div>
              </Col>
              <Col span={8}>
                <Typography.Text strong>语种 / 缺失槽位数</Typography.Text>
                <div data-testid="shadow-by-locale">
                  {shadow.byLocale.map((row) => (
                    <div key={row.key}>
                      <Typography.Text>
                        {row.key}：{row.count}
                      </Typography.Text>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: 8 }} data-testid="shadow-missing-histogram">
                  {shadow.missingCountHistogram.map((row) => (
                    <Typography.Text key={row.key} type="secondary">
                      缺 {row.key} 项：{row.count} 条{' '}
                    </Typography.Text>
                  ))}
                </div>
              </Col>
            </Row>
            <Typography.Text type="secondary">
              平均置信度：{shadow.averageConfidence === null ? '—' : shadow.averageConfidence.toFixed(3)}
              （仅统计 shadow 采样，不代表线上质量）· 任务指标样本：{shadow.metricsSample} 条
            </Typography.Text>
          </>
        ) : (
          <Typography.Text type="secondary" data-testid="shadow-empty">
            当前区间没有影子决策数据。需要把 CONVERSATION_POLICY_V2_MODE 设为 shadow 才会采集（on 模式只执行、不记录）。
          </Typography.Text>
        )}
      </Card>
      <Card title="Top 商家" style={{ marginTop: 16 }} loading={loading}>
        <Table rowKey="merchantId" size="small" columns={columns} dataSource={data?.topMerchants ?? []} pagination={false} />
        <Typography.Text type="secondary">聚合时间：{formatDateTime(data?.aggregatedAt)}</Typography.Text>
      </Card>
    </div>
  );
}

function addDays(iso: string, days: number): string {
  const date = new Date(iso + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
